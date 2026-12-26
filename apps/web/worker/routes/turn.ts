import {
  extractVerifiedAccountId,
  isValidAuthorizationHeader,
  parseBearerJwtExpMs,
  sha256Hex,
  verifyBearerAccount,
} from '../auth';
import { cancelBody, isCrossSiteRequest, jsonResponse, readJsonWithByteLimit } from '../http';
import { isEdgeRateLimitAllowed, type TurnCredentialLimiter } from '../rateLimit';
import type { ProxyRegion, WorkerEnv } from '../types';

const DEFAULT_STUN_ICE_SERVERS = [{ urls: ['stun:stun.cloudflare.com:3478'] }];
const TURN_CREDENTIAL_TTL_SECONDS = 3600;
const TURN_DEGRADED_TTL_SECONDS = 300;
const TURN_DEGRADED_RETRY_AFTER_AUTH_SECONDS = 30;
const TURN_DEGRADED_RETRY_AFTER_UPSTREAM_SECONDS = 60;
const TURN_MAX_BODY_BYTES = 4 * 1024;
const TURN_MAX_UPSTREAM_RESPONSE_BYTES = 64 * 1024;
const TURN_UPSTREAM_TIMEOUT_MS = 5_000;
const CF_TURN_API_ORIGIN = 'https://rtc.live.cloudflare.com';

export type TurnDegradedReason =
  | 'auth-upstream-unavailable'
  | 'auth-missing-identity'
  | 'cf-turn-unavailable';

function degradedTurnPayload(degradedReason: TurnDegradedReason) {
  const retryAfterSeconds =
    degradedReason === 'auth-upstream-unavailable'
      ? TURN_DEGRADED_RETRY_AFTER_AUTH_SECONDS
      : TURN_DEGRADED_RETRY_AFTER_UPSTREAM_SECONDS;
  return {
    iceServers: DEFAULT_STUN_ICE_SERVERS,
    ttlSeconds: TURN_DEGRADED_TTL_SECONDS,
    retryAfterSeconds,
    turnConfigured: true,
    degraded: true,
    degradedReason,
  };
}

export async function handleTurnCredentialsRequest(
  request: Request,
  url: URL,
  env: WorkerEnv,
  upstreamFetch: typeof fetch,
  turnLimiter: TurnCredentialLimiter,
): Promise<Response> {
  if (request.method !== 'POST') {
    return jsonResponse(405, { error: 'Method not allowed' });
  }
  if (isCrossSiteRequest(request, url)) {
    return jsonResponse(403, { error: 'Cross-site TURN request rejected' });
  }
  const turnTokenId = env.CF_TURN_TOKEN_ID?.trim();
  const turnApiToken = env.CF_TURN_API_TOKEN?.trim();
  if (!turnTokenId || !turnApiToken) {
    return jsonResponse(200, {
      iceServers: DEFAULT_STUN_ICE_SERVERS,
      ttlSeconds: TURN_CREDENTIAL_TTL_SECONDS,
      turnConfigured: false,
    });
  }
  const authHeader = request.headers.get('authorization');
  if (!isValidAuthorizationHeader(authHeader) || !authHeader.startsWith('Bearer ')) {
    return jsonResponse(401, { error: 'Bearer authorization required for TURN credentials' });
  }
  const bodyRead = await readJsonWithByteLimit(request, TURN_MAX_BODY_BYTES);
  if (!bodyRead.ok) {
    if (bodyRead.reason === 'too-large') {
      return jsonResponse(413, { error: 'TURN request payload exceeds 4 KiB limit' });
    }
    return jsonResponse(400, {
      error: bodyRead.reason === 'invalid-json' ? 'Invalid JSON body' : 'Failed to read request body',
    });
  }
  const body =
    bodyRead.value && typeof bodyRead.value === 'object' && !Array.isArray(bodyRead.value)
      ? (bodyRead.value as { region?: unknown })
      : {};
  if (body.region !== 'cn' && body.region !== 'global') {
    return jsonResponse(400, { error: 'Valid region ("cn" | "global") is required' });
  }
  const region: ProxyRegion = body.region;
  const nowMs = Date.now();
  const tokenExpMs = parseBearerJwtExpMs(authHeader);
  if (tokenExpMs !== null && tokenExpMs <= nowMs) {
    return jsonResponse(401, { error: 'Expired account token' });
  }

  const tokenKey = `${region}:${await sha256Hex(authHeader)}`;
  const reqBudget = turnLimiter.checkRequest(tokenKey);
  if (!reqBudget.allowed) {
    return jsonResponse(
      429,
      { error: 'TURN credential request rate limit exceeded' },
      { 'retry-after': String(reqBudget.retryAfterSec ?? 60) },
    );
  }

  const verification = await verifyBearerAccount({
    request,
    region,
    authHeader,
    tokenKey,
    nowMs,
    limiter: turnLimiter,
    edgeLimiter: env.TURN_RATE_LIMITER,
    admissionKeyPrefix: 'turn-auth',
    timeoutMs: TURN_UPSTREAM_TIMEOUT_MS,
    extractIdentity: extractVerifiedAccountId,
    upstreamFetch,
  });
  if (!verification.ok) {
    if (verification.reason === 'expired') {
      return jsonResponse(401, { error: 'Expired account token' });
    }
    if (verification.reason === 'invalid-token') {
      return jsonResponse(401, { error: 'Invalid or expired account token' });
    }
    if (verification.reason === 'rate-limited') {
      return jsonResponse(
        429,
        { error: 'TURN authentication rate limit exceeded' },
        { 'retry-after': String(verification.retryAfterSec ?? 60) },
      );
    }
    return jsonResponse(
      200,
      degradedTurnPayload(
        verification.reason === 'missing-identity' ? 'auth-missing-identity' : 'auth-upstream-unavailable',
      ),
    );
  }

  const accountKey = `${region}:${turnTokenId}:${verification.accountId}`;
  const cached = turnLimiter.getCached(accountKey);
  if (cached) {
    return jsonResponse(200, {
      iceServers: cached.iceServers,
      ttlSeconds: cached.ttlSeconds,
      turnConfigured: true,
    });
  }

  const edgeAllowed = await isEdgeRateLimitAllowed(env.TURN_RATE_LIMITER, `turn:${accountKey}`);
  const rechecked = turnLimiter.getCached(accountKey);
  if (rechecked) {
    return jsonResponse(200, {
      iceServers: rechecked.iceServers,
      ttlSeconds: rechecked.ttlSeconds,
      turnConfigured: true,
    });
  }
  if (!edgeAllowed) {
    const retryAfterSec = turnLimiter.hasPendingMint(accountKey) ? '5' : '60';
    return jsonResponse(
      429,
      { error: 'TURN credential issuance rate limit exceeded' },
      { 'retry-after': retryAfterSec },
    );
  }
  const mintBudget = turnLimiter.tryConsumeMint(accountKey, TURN_UPSTREAM_TIMEOUT_MS);
  if (!mintBudget.allowed) {
    return jsonResponse(
      429,
      { error: 'TURN credential issuance budget exceeded' },
      { 'retry-after': String(mintBudget.retryAfterSec ?? 60) },
    );
  }
  const fallbackAfterMintFailure = () => {
    turnLimiter.refundMint(accountKey, mintBudget.reservationId);
    const cachedAfterFailure = turnLimiter.getCached(accountKey);
    if (cachedAfterFailure) {
      return jsonResponse(200, {
        iceServers: cachedAfterFailure.iceServers,
        ttlSeconds: cachedAfterFailure.ttlSeconds,
        turnConfigured: true,
      });
    }
    return jsonResponse(200, degradedTurnPayload('cf-turn-unavailable'));
  };
  try {
    const cfRes = await upstreamFetch(
      `${CF_TURN_API_ORIGIN}/v1/turn/keys/${encodeURIComponent(turnTokenId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          authorization: `Bearer ${turnApiToken}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify({ ttl: TURN_CREDENTIAL_TTL_SECONDS }),
        redirect: 'manual',
        signal: AbortSignal.timeout(TURN_UPSTREAM_TIMEOUT_MS),
      },
    );
    if (!cfRes.ok) {
      await cancelBody(cfRes.body);
      return fallbackAfterMintFailure();
    }
    const dataRead = await readJsonWithByteLimit(cfRes, TURN_MAX_UPSTREAM_RESPONSE_BYTES);
    const data = dataRead.ok && dataRead.value && typeof dataRead.value === 'object'
      ? (dataRead.value as { iceServers?: unknown })
      : null;
    if (!Array.isArray(data?.iceServers) || data.iceServers.length === 0) {
      return fallbackAfterMintFailure();
    }
    turnLimiter.completeMint(accountKey, mintBudget.reservationId);
    turnLimiter.storeCached(accountKey, data.iceServers, TURN_CREDENTIAL_TTL_SECONDS);
    return jsonResponse(200, {
      iceServers: data.iceServers,
      ttlSeconds: TURN_CREDENTIAL_TTL_SECONDS,
      turnConfigured: true,
    });
  } catch {
    return fallbackAfterMintFailure();
  }
}

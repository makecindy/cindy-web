import { PROVIDER_SHARE_LINK_TTL_MS, parseProviderShareLink } from '@cindy/device-link';
import { isDeviceMissingChannelError, readHostErrorCode } from './net/channelErrors';
import { asRecord } from './record';

export interface ShareOffer {
  owner: string;
  provider: string;
}

export type ShareReceiveRequest =
  /** `accept` joins the share in the name of the signed-in account; `preview` only reads what is offered. */
  | { operation: 'preview' | 'accept'; link: string }
  | { operation: 'status'; requestId: string };

export type ShareReceiveReply =
  | { status: 'offer'; offer: ShareOffer }
  | { status: 'pending'; code: string; requestId: string; expiresAtMs: number }
  /** `invalid` also covers a used or expired link, `unknown` an answer that does not tell how it went. */
  | { status: 'waiting' | 'joined' | 'declined' | 'invalid' | 'self' | 'unknown' };

export type ShareFailure = 'update' | 'offline' | 'failed';

const MAX_NAME_LENGTH = 128;

/** Names come from the other person: no control characters, nor any that reorder the text around them. */
export function shareName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value
    .replace(/[\p{Cc}\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u2069\ufeff]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const visible = name.replace(/[\p{Default_Ignorable_Code_Point}\p{M}\s]+/gu, '');
  return visible ? [...name].slice(0, MAX_NAME_LENGTH).join('') : null;
}

function readPairingCode(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}$/.test(value) ? value : null;
}

export function parseShareReceiveReply(raw: unknown): ShareReceiveReply {
  const reply = asRecord(raw);
  switch (reply?.status) {
    case 'preview': {
      const owner = shareName(reply.owner);
      const provider = shareName(reply.provider);
      return owner && provider ? { status: 'offer', offer: { owner, provider } } : { status: 'unknown' };
    }
    case 'pending': {
      const { requestId } = reply;
      if (reply.pairingCode === undefined && requestId === undefined) return { status: 'waiting' };
      const code = readPairingCode(reply.pairingCode);
      const expiresAtMs = typeof reply.expiresAt === 'string' ? Date.parse(reply.expiresAt) : NaN;
      return code &&
        typeof requestId === 'string' &&
        requestId.length > 0 &&
        requestId.length <= 128 &&
        Number.isFinite(expiresAtMs)
        ? { status: 'pending', code, requestId, expiresAtMs }
        : { status: 'unknown' };
    }
    case 'approved':
    case 'member':
      return { status: 'joined' };
    case 'rejected':
      return { status: 'declined' };
    case 'invalid':
    case 'expired':
    case 'withdrawn':
      return { status: 'invalid' };
    case 'self':
      return { status: 'self' };
    default:
      return { status: 'unknown' };
  }
}

export interface UnusedShareLink {
  linkId: string;
  createdAtMs: number;
  expiresAtMs: number;
}

export interface ShareMember {
  memberId: string;
  name: string;
  paused: boolean;
  /** Has not turned the share on yet. */
  waiting: boolean;
  running: number;
}

/** Someone who opened a link and may use the provider only once the owner agrees. */
export interface ShareRequest {
  requestId: string;
  /** Null when nothing of it can be shown: such a request can only be refused. */
  name: string | null;
  code: string;
}

/** What a computer shares of one provider. A link nobody opened yet still gives access to the first who does. */
export interface OwnedShare {
  shareId: string;
  provider: string;
  members: ShareMember[];
  requests: ShareRequest[];
  /** Null where an older computer does not list them. */
  links: UnusedShareLink[] | null;
}

export interface CreatedShareLink {
  linkId: string;
  link: string;
  expiresAtMs: number;
}

export type ShareChange =
  | { action: 'revoke-link'; linkId: string }
  | { action: 'approve' | 'reject'; requestId: string }
  | { action: 'set-member'; memberId: string; status: 'pause' | 'resume' | 'remove' };

export function shareChangeTarget(change: ShareChange): string {
  if (change.action === 'revoke-link') return change.linkId;
  return change.action === 'set-member' ? change.memberId : change.requestId;
}

const LINK_ID_RE = /^[a-f0-9]{64}$/;

function readId(value: unknown, maxLength = 128): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null;
}

/** The clocks of the two computers may differ, so times count from when the computer answered. */
function readTime(value: unknown, respondedAt: unknown): number | null {
  if (typeof value !== 'string' || typeof respondedAt !== 'number') return null;
  const awayMs = Date.parse(value) - respondedAt;
  return Number.isFinite(awayMs) ? Date.now() + Math.min(awayMs, PROVIDER_SHARE_LINK_TTL_MS) : null;
}

function readUnusedLinks(raw: readonly unknown[], respondedAt: unknown): UnusedShareLink[] | null {
  const links: UnusedShareLink[] = [];
  for (const item of raw) {
    const link = asRecord(item);
    const createdAtMs = readTime(link?.createdAt, respondedAt);
    const expiresAtMs = readTime(link?.expiresAt, respondedAt);
    if (typeof link?.linkId !== 'string' || !LINK_ID_RE.test(link.linkId)) return null;
    if (createdAtMs === null || expiresAtMs === null) return null;
    links.push({ linkId: link.linkId, createdAtMs, expiresAtMs });
  }
  return links.sort((a, b) => b.createdAtMs - a.createdAtMs);
}

function readMember(raw: unknown): ShareMember | null {
  const member = asRecord(raw);
  const memberId = readId(member?.memberId);
  const waiting = member?.pendingAcceptance === true;
  if (!member || !memberId || (member.status !== 'active' && member.status !== 'paused')) return null;
  return {
    memberId,
    name: shareName(member.displayName) ?? '?',
    paused: waiting ? member.ownerPaused === true : member.status === 'paused',
    waiting,
    running: typeof member.runningTasks === 'number' ? Math.max(0, Math.floor(member.runningTasks) || 0) : 0,
  };
}

function readRequest(raw: unknown): ShareRequest | null {
  const request = asRecord(raw);
  const requestId = readId(request?.requestId);
  const code = readPairingCode(request?.pairingCode);
  return requestId && code ? { requestId, name: shareName(request?.displayName), code } : null;
}

function readAll<T>(raw: unknown, read: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw)) return null;
  const items: T[] = [];
  for (const entry of raw) {
    const item = read(entry);
    if (!item) return null;
    items.push(item);
  }
  return items;
}

/** Null when the computer is not ready, and also when any of it is unreadable: no access may go unseen. */
export function parseOwnedShares(raw: unknown): OwnedShare[] | null {
  const reply = asRecord(raw);
  const result = asRecord(reply?.result);
  if (result?.ready !== true || !Array.isArray(result.shares)) return null;
  const shares: OwnedShare[] = [];
  for (const item of result.shares) {
    const share = asRecord(item);
    const shareId = readId(share?.shareId);
    const provider = shareName(share?.providerLabel);
    const members = readAll(share?.members, readMember);
    const requests = readAll(share?.requests, readRequest);
    if (!share || !shareId || !provider || !members || !requests) return null;
    const links = Array.isArray(share.links) ? readUnusedLinks(share.links, reply?.respondedAt) : null;
    if (!links && share.links !== undefined) return null;
    shares.push({ shareId, provider, members, requests, links });
  }
  return shares.sort((a, b) => a.provider.localeCompare(b.provider));
}

/** `update` when the link cannot be taken back later, null when the answer does not tell what was made. */
export function parseCreatedShareLink(raw: unknown): CreatedShareLink | 'update' | null {
  const reply = asRecord(raw);
  const result = asRecord(reply?.result);
  if (!result) return null;
  const { link, linkId } = result;
  if (typeof link === 'string' && linkId === undefined) return 'update';
  const expiresAtMs = readTime(result.expiresAt, reply?.respondedAt);
  return typeof link === 'string' &&
    parseProviderShareLink(link) !== null &&
    typeof linkId === 'string' &&
    LINK_ID_RE.test(linkId) &&
    expiresAtMs !== null
    ? { link, linkId, expiresAtMs }
    : null;
}

/** False when the answer does not say that it was done. */
export function parseShareChangeReply(raw: unknown): boolean {
  return asRecord(asRecord(raw)?.result)?.ok === true;
}

/** What is left after a change the computer confirmed, should reading the list again fail. */
export function applyShareChange(shares: readonly OwnedShare[], change: ShareChange): OwnedShare[] {
  const target = shareChangeTarget(change);
  const status = change.action === 'set-member' ? change.status : null;
  return shares.map((share) => ({
    ...share,
    links: share.links && share.links.filter((link) => link.linkId !== target),
    requests: share.requests.filter((request) => request.requestId !== target),
    members: share.members
      .filter((member) => status !== 'remove' || member.memberId !== target)
      .map((member) => (status && member.memberId === target ? { ...member, paused: status === 'pause' } : member)),
  }));
}

const NO_SHARING_CODES = new Set(['UNSUPPORTED_CAPABILITY', 'PERMISSION_DENIED']);

/** Older computers know the channel but not what is asked for, and one without a desktop app refuses it. */
export function shareFailure(error: unknown): ShareFailure {
  const { deviceAnswered, message } = (error ?? {}) as { deviceAnswered?: unknown; message?: unknown };
  if (
    isDeviceMissingChannelError(error) ||
    NO_SHARING_CODES.has(readHostErrorCode(error) ?? '') ||
    /unknown provider group action|unknown command/i.test(String(message))
  ) {
    return 'update';
  }
  return deviceAnswered === true ? 'failed' : 'offline';
}

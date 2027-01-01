import { extractErrorCode } from './channelErrors';

const UNCERTAIN_CODES = new Set(['LEADER_CHANGED', 'RPC_TIMEOUT', 'TIMEOUT', 'INVOKE_TIMEOUT']);
const LINK_OPEN_TIMEOUT_RE = /^Control link open timed out\b/i;

function readErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (
    error !== null &&
    typeof error === 'object' &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    return (error as { message: string }).message;
  }
  return '';
}

/**
 * Whether an RPC or device-link failure leaves remote delivery / outcome uncertain
 * (e.g. request timed out after leaving the browser, or leader tab failed over in flight).
 * A computer that answered (`deviceAnswered: true`), an explicit pre-dispatch marker
 * (`uncertainDelivery: false` or `inFlight: false`), or a control-link-open timeout
 * before any invoke was sent is definitively not uncertain.
 */
export function isUncertainDeliveryError(error: unknown): boolean {
  if (error !== null && typeof error === 'object') {
    const flags = error as {
      deviceAnswered?: unknown;
      uncertainDelivery?: unknown;
      inFlight?: unknown;
    };
    if (flags.deviceAnswered === true) return false;
    if (typeof flags.uncertainDelivery === 'boolean') return flags.uncertainDelivery;
    if (typeof flags.inFlight === 'boolean') return flags.inFlight;
  }
  const code = extractErrorCode(error);
  const message = readErrorMessage(error);
  if (code === 'INVOKE_TIMEOUT' && LINK_OPEN_TIMEOUT_RE.test(message)) return false;
  if (code && UNCERTAIN_CODES.has(code)) return true;
  return /\btim(?:ed?\s*out|eout)\b/i.test(message);
}

/**
 * Whether a request reached a computer whose answer never came back. A computer that answered knows
 * how it went, and a request that never left did nothing.
 */
export function isAnswerLost(error: unknown): boolean {
  return isUncertainDeliveryError(error);
}

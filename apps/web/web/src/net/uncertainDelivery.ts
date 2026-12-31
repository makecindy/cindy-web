import { extractErrorCode } from './channelErrors';

const UNCERTAIN_CODES = new Set(['LEADER_CHANGED', 'RPC_TIMEOUT', 'TIMEOUT', 'INVOKE_TIMEOUT']);

export function isUncertainDeliveryError(error: unknown): boolean {
  if (
    error !== null &&
    typeof error === 'object' &&
    (error as { uncertainDelivery?: unknown }).uncertainDelivery === true
  ) {
    return true;
  }
  const code = extractErrorCode(error);
  if (code && UNCERTAIN_CODES.has(code)) return true;
  return error instanceof Error && /\btim(?:ed? ?out|eout)\b/i.test(error.message);
}

/**
 * Whether a request reached a computer whose answer never came back. A computer that answered knows
 * how it went, and a request that never left did nothing.
 */
export function isAnswerLost(error: unknown): boolean {
  const flags = (error ?? {}) as {
    deviceAnswered?: unknown;
    inFlight?: unknown;
    uncertainDelivery?: unknown;
  };
  if (flags.deviceAnswered === true) return false;
  if (typeof flags.inFlight === 'boolean') return flags.inFlight;
  if (flags.uncertainDelivery === false) return false;
  return isUncertainDeliveryError(error);
}

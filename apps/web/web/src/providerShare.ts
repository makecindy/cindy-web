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

export function parseShareReceiveReply(raw: unknown): ShareReceiveReply {
  const reply = asRecord(raw);
  switch (reply?.status) {
    case 'preview': {
      const owner = shareName(reply.owner);
      const provider = shareName(reply.provider);
      return owner && provider ? { status: 'offer', offer: { owner, provider } } : { status: 'unknown' };
    }
    case 'pending': {
      const { pairingCode: code, requestId } = reply;
      if (code === undefined && requestId === undefined) return { status: 'waiting' };
      const expiresAtMs = typeof reply.expiresAt === 'string' ? Date.parse(reply.expiresAt) : NaN;
      return typeof code === 'string' &&
        /^\d{4}$/.test(code) &&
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

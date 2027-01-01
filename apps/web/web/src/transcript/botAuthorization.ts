import { asRecord } from '../record';
import type { InteractionRequest } from '../types';

export interface BotAuthorization {
  sessionId: string;
  request: InteractionRequest;
}

/** Reads the `botAuthorization` message metadata a computer attaches to an account connection request. */
export function readBotAuthorization(value: unknown): BotAuthorization | null {
  const card = asRecord(value);
  const snapshot = asRecord(card?.snapshot);
  if (
    card?.v !== 1 ||
    typeof card.sessionId !== 'string' ||
    snapshot?.kind !== 'plugin_setup' ||
    typeof snapshot.requestId !== 'string' ||
    !snapshot.requestId ||
    !Number.isInteger(snapshot.revision) ||
    typeof asRecord(snapshot.ghost)?.name !== 'string' ||
    !Array.isArray(snapshot.steps) ||
    !snapshot.steps.some((step) => typeof asRecord(step)?.title === 'string')
  ) {
    return null;
  }
  return {
    sessionId: card.sessionId,
    request: {
      ...snapshot,
      // The computer marks every card, but only accepts remote sign-in for plugin accounts,
      // and never remote key or connection entry.
      remoteOauth: snapshot.remoteOauth === true && asRecord(card.target)?.kind === 'plugin',
      remoteSecret: false,
      remoteConnection: false,
    } as unknown as InteractionRequest,
  };
}

import { parseProviderShareLink } from '@cindy/device-link';
import { asRecord } from '../record';
import { createDemoOwnedShares } from './demoOwnedShares';

const ANSWER_MS = 700;
const DECISION_MS = 12_000;

const OFFERS = [
  { status: 'preview', owner: 'Mia Chen', provider: 'Claude Max' },
  { status: 'preview', owner: 'Alexander Montgomery-Fitzgerald', provider: 'Research Team ChatGPT Business Workspace' },
];

/**
 * Any link with `/provider-share/join#` and 43 letters works. The first letter picks the story: `p` waits
 * for the owner who then agrees, `r` for one who refuses, `l` loses the answer of an accepted share, `n`
 * that of one that never arrived, `s` is your own, `i` is used up; the rest join at once.
 */
export function createDemoProviderShares(deps: {
  outdated: (deviceId: string) => boolean;
  refuse: (code: string, message: string) => Error;
  loseAnswer: () => Error;
}) {
  const owned = createDemoOwnedShares(deps);
  const accepted = new Set<string>();
  const requests = new Map<string, { invitation: string; decidedAtMs: number }>();

  return async (deviceId: string, args: readonly unknown[]): Promise<unknown> => {
    const request = asRecord(args[0]);
    if (deps.outdated(deviceId)) {
      throw deps.refuse('PERMISSION_DENIED', 'Share links are not accepted through provider group requests');
    }
    if (request?.action === 'manage-share') return owned.manage(deviceId, request.command);
    if (request?.action !== 'receive-share') throw deps.refuse('INVALID_PARAMS', 'unknown provider group action');
    await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));

    for (const { invitation, decidedAtMs } of requests.values()) {
      if (invitation.startsWith('p') && Date.now() >= decidedAtMs) accepted.add(invitation);
    }
    if (request.operation === 'status') {
      const found = requests.get(String(request.requestId));
      if (!found) return { status: 'unknown' };
      if (Date.now() < found.decidedAtMs) return { status: 'pending' };
      return { status: accepted.has(found.invitation) ? 'approved' : 'rejected' };
    }

    const invitation = parseProviderShareLink(String(request.link))?.invitation;
    if (!invitation || invitation.startsWith('i')) return { status: 'invalid' };
    if (invitation.startsWith('s')) return { status: 'self' };
    if (invitation.startsWith('d')) return { status: owned.works(invitation) ? 'self' : 'invalid' };
    if (accepted.has(invitation)) return { status: 'member' };
    if ([...requests.values()].some((sent) => sent.invitation === invitation)) return { status: 'invalid' };
    if (request.operation === 'preview') return OFFERS[invitation.startsWith('p') ? 1 : 0];

    if (invitation.startsWith('n')) throw deps.loseAnswer();
    if (invitation.startsWith('p') || invitation.startsWith('r')) {
      const requestId = `demo-request-${requests.size + 1}`;
      requests.set(requestId, { invitation, decidedAtMs: Date.now() + DECISION_MS });
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();
      return { status: 'pending', pairingCode: '4821', requestId, expiresAt };
    }
    accepted.add(invitation);
    if (invitation.startsWith('l')) throw deps.loseAnswer();
    return { status: 'approved' };
  };
}

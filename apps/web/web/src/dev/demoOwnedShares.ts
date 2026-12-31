import { PROVIDER_SHARE_LINK_TTL_MS } from '@cindy/device-link';
import { asRecord } from '../record';

const ANSWER_MS = 600;
const HOUR = 60 * 60_000;

interface DemoShare {
  shareId: string;
  providerId: string;
  providerLabel: string;
  members: { memberId: string; displayName: string; avatarUrl: null; status: 'active' | 'paused'; runningTasks: number }[];
  requests: { requestId: string; displayName: string; avatarUrl: null; pairingCode: string; createdAt: string }[];
  links: { linkId: string; createdAt: string; expiresAt: string }[];
}

const linkId = (n: number) => n.toString(16).padStart(64, '0');
const tokenOf = (id: string) => String(parseInt(id, 16)).padStart(43, 'd');
const link = (n: number, leftMs: number) => ({
  linkId: linkId(n),
  createdAt: new Date(Date.now() + leftMs - PROVIDER_SHARE_LINK_TTL_MS).toISOString(),
  expiresAt: new Date(Date.now() + leftMs).toISOString(),
});
const share = (providerId: string, providerLabel: string): DemoShare => ({
  shareId: `demo-share-${providerId}`,
  providerId,
  providerLabel,
  members: [],
  requests: [],
  links: [],
});
const member = (memberId: string, displayName: string, runningTasks = 0) => ({
  memberId,
  displayName,
  avatarUrl: null,
  status: 'active' as const,
  runningTasks,
});

function studioShares(): DemoShare[] {
  return [
    {
      ...share('anthropic', 'Claude'),
      members: [member('m1', 'Mia Chen', 2), member('m2', 'Alexander Montgomery-Fitzgerald')],
      links: [link(1, 5 * HOUR + 12 * 60_000)],
    },
  ];
}

/** Sharing OpenAI loses the answer although the link was made. */
export function createDemoOwnedShares(deps: {
  refuse: (code: string, message: string) => Error;
  loseAnswer: () => Error;
}) {
  const computers = new Map<string, DemoShare[]>([['runner-studio', studioShares()]]);
  let made = 1;

  /** Whether a link that was made here, whose token starts with `d`, still works. */
  const works = (invitation: string) =>
    [...computers.values()].flat().some((item) => item.links.some(({ linkId: id }) => tokenOf(id) === invitation));

  const manage = async (deviceId: string, raw: unknown): Promise<unknown> => {
    const command = asRecord(raw);
    const shares = computers.get(deviceId) ?? [];
    computers.set(deviceId, shares);
    await new Promise((resolve) => setTimeout(resolve, ANSWER_MS));
    const reply = (result: unknown) => ({ result: structuredClone(result), respondedAt: Date.now() });

    switch (command?.action) {
      case 'owned':
        return reply({ ready: true, shares });
      case 'create-link': {
        const providerId = String(command.providerId);
        let target = shares.find((item) => item.providerId === providerId);
        if (!target) shares.push((target = share(providerId, providerId === 'openai' ? 'OpenAI' : providerId)));
        made += 1;
        const created = link(made, PROVIDER_SHARE_LINK_TTL_MS);
        target.links.unshift(created);
        if (providerId === 'openai') throw deps.loseAnswer();
        return reply({ ...created, link: `https://share.example/provider-share/join#${tokenOf(created.linkId)}` });
      }
      case 'revoke-link': {
        const target = shares.find((item) => item.links.some((entry) => entry.linkId === command.linkId));
        if (!target) throw deps.refuse('NOT_FOUND', 'The share link is no longer on this computer');
        target.links = target.links.filter((entry) => entry.linkId !== command.linkId);
        return reply({ ok: true });
      }
      default:
        throw deps.refuse('INVALID_PARAMS', 'Unknown command');
    }
  };
  return { manage, works };
}

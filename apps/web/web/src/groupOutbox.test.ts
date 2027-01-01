import { beforeEach, expect, it, vi } from 'vitest';
import {
  formatBotGroupSelectionQuotes,
  type BotGroupMessageView,
} from '@cindy/maker-shared/botGroupChat';
import type { OutboxEntry } from './outbox';
import {
  groupOutboxRoute,
  groupSendMessage,
  pendingGroupSend,
  reconcileGroupSends,
} from './groupOutbox';

const invokeRemoteBotGroupAction = vi.fn(async (..._args: unknown[]) => ({ ok: true }));

vi.mock('./net/botGroups', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./net/botGroups')>();
  return {
    ...actual,
    invokeRemoteBotGroupAction: (...args: unknown[]) => invokeRemoteBotGroupAction(...args),
  };
});

beforeEach(() => {
  invokeRemoteBotGroupAction.mockClear();
});

const entry = (overrides: Partial<OutboxEntry>): OutboxEntry => ({
  clientId: 'c', state: 'waiting', createdAt: 1, text: 'hi', attachments: [], deviceId: 'host-b', reason: '',
  ...overrides,
});

function makeMessage(overrides: Partial<BotGroupMessageView>): BotGroupMessageView {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    sequence: 10,
    kind: 'message',
    authorKind: 'bot',
    authorName: 'Planner',
    authorBotId: 'bot-1',
    content: '',
    mentions: { all: false, botIds: [] },
    attachments: [],
    noticeCode: null,
    planId: null,
    files: [],
    createdAt: 1_000,
    ...overrides,
  };
}

it('keeps a message that may already be on one host with that host', () => {
  const online = new Set(['host-a', 'host-b']);
  const deviceFor = vi.fn((boundId: string | null) =>
    [boundId, 'host-a', 'host-b'].find((id) => id && online.has(id)) ?? null,
  );
  const route = groupOutboxRoute({ scope: 's', groupId: 'g', deviceFor, locale: () => 'en' });
  expect(route.ready(entry({ uncertain: true }))).toBe(true);
  expect(deviceFor).toHaveBeenLastCalledWith('host-b');
  online.delete('host-b');
  expect(route.ready(entry({ uncertain: true }))).toBe(false);
  expect(route.ready(entry({}))).toBe(true);
});

it('extracts plain text for optimistic bot quotes before clipping, leaves human quotes untouched, and only sends messageId on the wire', async () => {
  const longUiBotQuote = makeMessage({
    id: '00000000-0000-4000-8000-000000000002',
    authorKind: 'bot',
    authorName: 'Analyst',
    content: formatBotGroupSelectionQuotes(
      [{ authorName: 'Alice', text: 'Earlier quoted text' }],
      [
        '```cindy-ui',
        JSON.stringify({ version: 1, seq: 1, op: 'create', id: 'root', kind: 'column', props: { gap: 'md', padding: 'lg' } }),
        JSON.stringify({ seq: 2, op: 'create', id: 'note', parent: 'root', kind: 'text', props: { text: 'Quarter summary' } }),
        JSON.stringify({ seq: 3, op: 'create', id: 'rev', parent: 'root', kind: 'stat', props: { label: 'Revenue', value: '$10k', detail: 'Year over year growth' } }),
        '```',
      ].join('\n'),
    ),
  });
  const pendingUi = pendingGroupSend(
    's',
    entry({
      group: {
        mentions: { all: false, botIds: [] },
        trackedMentions: [],
        quote: longUiBotQuote,
        afterSequence: 10,
        placedAfter: 10,
      },
    }),
    undefined,
  );
  expect(pendingUi.message.quote?.excerpt).toContain('Quarter summary');
  expect(pendingUi.message.quote?.excerpt).toContain('Revenue: $10k');
  expect(pendingUi.message.quote?.excerpt).not.toContain('cindy-ui');
  expect(pendingUi.message.quote?.excerpt).not.toContain('"op"');
  expect(pendingUi.message.quote?.excerpt).not.toContain('Earlier quoted text');

  const draftBotQuote = makeMessage({
    id: '00000000-0000-4000-8000-000000000003',
    authorKind: 'bot',
    authorName: 'Writer',
    content: 'Here it is:\n\n```cindy-draft title="Invite" width=narrow\nHello team, see you Friday.\n```',
  });
  const optimisticDraft = groupSendMessage({
    clientId: 'c-draft',
    text: 'Looks good',
    mentions: { all: false, botIds: [] },
    quote: draftBotQuote,
    attachments: [],
    placedAfter: 11,
    createdAt: 2,
    self: undefined,
  });
  expect(optimisticDraft.quote?.excerpt).toBe('Here it is: Hello team, see you Friday.');
  expect(optimisticDraft.quote?.excerpt).not.toContain('cindy-draft');

  const humanQuote = makeMessage({
    id: '00000000-0000-4000-8000-000000000004',
    authorKind: 'user',
    authorName: 'Alice',
    authorBotId: null,
    content: formatBotGroupSelectionQuotes(
      [{ authorName: 'Planner', text: 'Quoted line' }],
      '```cindy-draft title="Invite"\nKeep literal fence\n```',
    ),
  });
  const optimisticHuman = groupSendMessage({
    clientId: 'c-human',
    text: 'Got it',
    mentions: { all: false, botIds: [] },
    quote: humanQuote,
    attachments: [],
    placedAfter: 12,
    createdAt: 3,
    self: undefined,
  });
  expect(optimisticHuman.quote?.excerpt).toBe('```cindy-draft title="Invite" Keep literal fence ```');

  const route = groupOutboxRoute({
    scope: 's',
    groupId: 'g-1',
    deviceFor: () => 'host-a',
    locale: () => 'en',
  });
  await route.send(
    entry({
      clientId: 'c-wire',
      text: 'Reply',
      group: {
        mentions: { all: false, botIds: [] },
        trackedMentions: [],
        quote: longUiBotQuote,
        afterSequence: 10,
        placedAfter: 10,
      },
    }),
    () => true,
  );
  expect(invokeRemoteBotGroupAction).toHaveBeenCalledWith('host-a', 'g-1', 'send', 'en', {
    text: 'Reply',
    mentions: { all: false, botIds: [] },
    clientId: 'c-wire',
    quote: { messageId: longUiBotQuote.id },
  });
});

it('does not take another topic with the same words for the one being sent', () => {
  const sending = entry({
    group: { mentions: { all: false, botIds: [] }, quote: null, title: 'Snacks', afterSequence: 0, placedAfter: 0 },
  });
  const left = (title?: string, acked = false) => {
    const arrived = makeMessage({ authorKind: 'user', isSelf: true, content: 'hi', title });
    const outbox = { pendingSends: [{ ...pendingGroupSend('s', sending, undefined), acked }], messageKeys: new Map() };
    return reconcileGroupSends(outbox, [arrived]).pendingSends.length;
  };
  expect(left('Drinks')).toBe(1);
  expect(left('Snacks')).toBe(0);
  expect(left()).toBe(0);
  // Renamed by somebody before the sent topic was read back.
  expect(left('Drinks', true)).toBe(0);
});

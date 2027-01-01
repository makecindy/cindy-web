// @vitest-environment jsdom
import { sharedTaskHostPeer } from '@cindy/device-link';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { api } from '../api';
import { buddyReadReports } from '../buddyReadReports';
import { I18nProvider } from '../i18n';
import { BuddyLookupContext } from '../messageLinks';
import { parseBuddyTopicHome, parseBuddyTopics, parseOpenedBuddyTopic } from '../net/buddyTopics';
import type { InternalNaraLink } from '../router';
import type { TranscriptItem } from '../transcriptModel';
import type { BuddyProfile, RawMessage, UnifiedThread } from '../types';
import { BuddyTopicLine, BuddyTopicRoot } from './BuddyTopics';
import { BuddyTopicsContext } from './buddyTopicsContext';
import { BuddyTopicMenu } from './thread/BuddyTopicMenu';
import { MessageActionBar } from './MessageActionBar';
import { NaraLinkNavigationProvider } from './NaraLink';
import { useBuddyTopics, useTopicRowKeys, type BuddyTopics } from './thread/useBuddyTopics';

const chat = {
  id: 'dev::chat',
  sessionId: 'chat',
  executorId: 'dev',
  companionId: 'bot',
  companionRole: 'canonical',
  isBuddyThread: true,
} as UnifiedThread;
const topicThread = { ...chat, id: 'dev::topic-1', sessionId: 'topic-1', companionRole: 'thread' };

const profile = {
  id: 'bot',
  canonicalSessionId: 'chat',
  dmThreadsSupported: true,
  sessions: [
    { id: 'chat', role: 'canonical' },
    {
      id: 'topic-1',
      role: 'thread',
      threadRoot: { rootSessionId: 'chat', rootClientId: 'm-1' },
      unreadCount: 3,
      lastMessageAt: 1_000,
    },
    { id: 'broken', role: 'thread', threadRoot: null },
  ],
};
const listed = {
  sessionId: 'topic-1',
  rootSessionId: 'chat',
  rootClientId: 'm-1',
  replyCount: 2,
  lastReplyAt: 1_000,
};

let container: HTMLDivElement;
let root: Root;
let topics: BuddyTopics;
const items = ['m-1', 'm-2'].flatMap((clientId) =>
  [0, 1].map((block) => ({ kind: 'assistant', key: `${clientId}-${block}`, clientId, text: 'All green.' })),
) as TranscriptItem[];
const readMarks = [{ executorId: 'dev', botId: 'bot', threadId: 'dev::chat', lastReadAt: 1 }];
const dash = { id: 'dev::bot', name: 'Dash', readMarks } as BuddyProfile;
const navigate = vi.fn<(target: InternalNaraLink) => void>();
const onToast = vi.fn();
const home = vi.fn();
const list = vi.fn();
const open = vi.fn();

function Harness({
  thread,
  scope,
  online,
  buddyId,
}: {
  thread: UnifiedThread;
  scope: string;
  online: boolean;
  buddyId: string | null;
}) {
  topics = useBuddyTopics({
    activeThread: thread,
    accountScope: scope,
    embedded: false,
    buddyId,
    online,
    acceptsInput: true,
    onToast,
  });
  const rowKeys = useTopicRowKeys(topics, items);
  return (
    <BuddyTopicsContext.Provider value={{ ...topics, rowKeys }}>
      <BuddyTopicMenu topics={topics} executorId="dev" />
      {topics.root && (
        <BuddyTopicRoot root={topics.root} />
      )}
      {['m-1', 'm-2'].map((clientId) => (
        <div key={clientId} id={clientId}>
          <BuddyTopicLine clientId={clientId} itemKey={`${clientId}-0`} />
          <BuddyTopicLine clientId={clientId} itemKey={`${clientId}-1`} />
          <MessageActionBar
            align="left"
            copyText="All green."
            executorOnline
            subject={{ clientId, author: 'agent' }}
          />
        </div>
      ))}
    </BuddyTopicsContext.Provider>
  );
}

const render = ({ thread = chat, scope = 'me', online = true, buddyId = 'dev::bot' as string | null, buddies = [dash] } = {}) =>
  act(async () =>
    root.render(
      <I18nProvider>
        <NaraLinkNavigationProvider onNavigate={navigate}>
          <BuddyLookupContext.Provider value={buddies}>
            <Harness thread={thread} scope={scope} online={online} buddyId={buddyId} />
          </BuddyLookupContext.Provider>
        </NaraLinkNavigationProvider>
      </I18nProvider>,
    ),
  );
const lineOf = (clientId: string) =>
  container.querySelector<HTMLAnchorElement>(`#${clientId} .nara-buddy-topic-line`);
const settle = () => act(async () => vi.advanceTimersByTimeAsync(0));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
  for (const mock of [navigate, onToast, home, list, open]) mock.mockReset();
  home.mockImplementation(async () => parseBuddyTopicHome(profile, 'bot'));
  list.mockImplementation(async () => parseBuddyTopics([listed], 'chat'));
  vi.spyOn(api, 'readBuddyTopicHome').mockImplementation(home);
  vi.spyOn(api, 'listBuddyTopics').mockImplementation(list);
  vi.spyOn(api, 'openBuddyTopic').mockImplementation(open);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
  window.history.replaceState(null, '', '/');
});

describe('topics of a buddy chat', () => {
  it('shows the replies under their message, keeps them current and leads to the topic', async () => {
    await render();
    expect(lineOf('m-1')?.textContent).toContain('2 replies');
    expect(lineOf('m-1')?.getAttribute('href')).toBe('/buddies/dev/bot/threads/dev/topic-1');
    expect(lineOf('m-2')).toBeNull();
    // Once for a message that takes several rows.
    expect(container.querySelectorAll('.nara-buddy-topic-line')).toHaveLength(1);

    list.mockRejectedValueOnce(new Error('timeout'));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(lineOf('m-1')?.textContent).toContain('2 replies');
    list.mockResolvedValueOnce([{ ...listed, replyCount: 3 }]);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(lineOf('m-1')?.textContent).toContain('3 replies');
  });

  it('starts one topic per message, also when the first answer is lost', async () => {
    await render();
    const startInMenu = async () => {
      await act(async () =>
        container.querySelector<HTMLButtonElement>('#m-2 [aria-haspopup="menu"]')!.click(),
      );
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (entry) => entry.textContent === 'Start thread',
      );
      await act(async () => item!.click());
    };
    // The message that has a topic already offers no second one.
    expect(container.querySelector('#m-1 [aria-haspopup="menu"]')).toBeNull();

    let fail!: (error: Error) => void;
    open.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    await startInMenu();
    expect(lineOf('m-2')?.getAttribute('role')).toBe('status');
    expect(topics.start).toBeUndefined();
    expect(open).toHaveBeenCalledExactlyOnceWith('dev', 'bot', 'chat', 'm-2');
    await act(async () => fail(new Error('RPC timed out')));
    expect(onToast).toHaveBeenCalledWith('Could not open this thread. Try again.', 'error');
    expect(navigate).not.toHaveBeenCalled();

    open.mockResolvedValueOnce('topic-2');
    await startInMenu();
    expect(navigate.mock.calls[0]![0].href).toBe('/buddies/dev/bot/threads/dev/topic-2');
  });

  it.each([
    ['another chat', { thread: { ...chat, id: 'dev::other', sessionId: 'other', companionId: 'bot-2' } }],
    ['another account', { scope: 'someone-else' }],
  ])('does not lead away from %s that was opened meanwhile', async (_what, next) => {
    await render();
    let answer!: (sessionId: string) => void;
    open.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await act(async () => topics.start!('m-2'));
    home.mockReturnValue(new Promise(() => undefined));
    await render(next);
    expect(lineOf('m-1')).toBeNull();
    expect(topics.start).toBeUndefined();
    await act(async () => answer('topic-2'));
    expect(navigate).not.toHaveBeenCalled();
    expect(onToast).not.toHaveBeenCalled();
  });

  it.each([
    ['an older computer', { ...profile, dmThreadsSupported: undefined }],
    ['a chat that is no longer the current one', { ...profile, canonicalSessionId: 'newer' }],
  ])('offers nothing for %s', async (_what, answer) => {
    home.mockImplementation(async () => parseBuddyTopicHome(answer, 'bot'));
    await render();
    expect(list).not.toHaveBeenCalled();
    expect(topics.start).toBeUndefined();
  });

  it.each(['/settings', '#msg=m-1'])('stays on %s that was opened while a topic starts', async (page) => {
    await render();
    let answer!: (sessionId: string) => void;
    open.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    await act(async () => topics.start!('m-2'));
    window.history.pushState(null, '', page);
    await act(async () => answer('topic-2'));
    expect(navigate).not.toHaveBeenCalled();
    expect(topics.startingId).toBeUndefined();
  });

  it('asks again after a lost answer, but not a computer that cannot answer', async () => {
    home.mockRejectedValueOnce(new Error('RPC timed out'));
    await render();
    expect(topics.start).toBeUndefined();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(topics.start).toBeDefined();

    home.mockClear();
    home.mockRejectedValue(Object.assign(new Error('refused'), { code: 'CHANNEL_NOT_ALLOWED' }));
    await render({ scope: 'someone-else' });
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(home).toHaveBeenCalledOnce();
  });

  it('stops when the chat is replaced by a newer one', async () => {
    await render();
    expect(topics.start).toBeDefined();
    home.mockReturnValue(new Promise(() => undefined));
    await render({ thread: { ...chat, companionRole: 'history' } });
    expect(topics.start).toBeUndefined();
  });

  it('asks nothing of a shared task, a routine or a computer that is offline', async () => {
    await render({ online: false });
    await render({ thread: { ...chat, companionRole: 'routine' } });
    const executorId = sharedTaskHostPeer('task-1', 'dev');
    await render({ thread: { ...chat, executorId, id: `${executorId}::chat` } });
    expect(home).not.toHaveBeenCalled();
    await render();
    expect(topics.start).toBeDefined();
    await render({ online: false });
    expect(topics.start).toBeUndefined();
    expect(lineOf('m-1')).not.toBeNull();
  });

  it('heads a topic with its message, which leads back to the chat', async () => {
    const around = vi
      .spyOn(api, 'getMessagesAroundClientId')
      .mockResolvedValue([
        { id: 'r0', clientId: 'm-0', role: 'user', content: 'Another message' },
        { id: 'r1', clientId: 'm-1', role: 'assistant', content: [{ type: 'text', text: 'All' }, { type: 'text', text: ' green.' }] },
      ] as RawMessage[]);
    // As from a link that does not name the buddy.
    let answer!: () => void;
    const rows = await around('dev::chat', 'm-1');
    around.mockClear();
    around.mockReturnValueOnce(new Promise((resolve) => (answer = () => resolve(rows))));
    await render({ thread: topicThread, buddyId: null });
    const head = () => container.querySelector<HTMLAnchorElement>('.nara-buddy-topic-root');
    expect(head()?.textContent).toBe('Original message');
    await act(async () => answer());
    expect(around).toHaveBeenCalledWith('dev::chat', 'm-1', 0);
    expect(head()?.textContent).toBe('DashAll green.');
    expect(head()?.getAttribute('href')).toBe('/buddies/dev/bot/threads/dev/chat#msg=m-1');
    expect(list).not.toHaveBeenCalled();
    expect(topics.start).toBeUndefined();
    expect(topics.readMark).toMatchObject({
      botId: 'bot',
      topicSessionId: 'topic-1',
      unread: { count: 3, upTo: 1_000 },
    });
    // Which computers keep read positions can become known later than the topic.
    await render({ thread: topicThread, buddies: [] });
    expect(topics.readMark).toBeUndefined();
    await render({ thread: topicThread });
    expect(topics.readMark).toBeDefined();

    around.mockResolvedValue([]);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(topics.root!.message).toBeNull();
    expect(head()?.textContent).toContain('deleted or is unavailable');
  });
});

describe('the topics of a buddy', () => {
  const topic = (id: string, unreadCount: unknown, lastMessageAt: number, status = 'active') => ({
    id,
    role: 'thread',
    status,
    threadRoot: { rootSessionId: 'chat', rootClientId: `m-${id}` },
    unreadCount,
    lastMessagePreview: `Last of ${id}`,
    lastMessageAt,
  });
  const answer = (...sessions: unknown[]) =>
    home.mockImplementation(async () => parseBuddyTopicHome({ ...profile, sessions }, 'bot'));
  const trigger = () => container.querySelector<HTMLButtonElement>('.nara-buddy-topics-btn');
  const rows = () => [...document.querySelectorAll<HTMLAnchorElement>('.nara-buddy-topics-row')];

  it('lists unread ones first, follows new replies and leads to each', async () => {
    const session = vi
      .spyOn(api, 'getThreadSession')
      .mockImplementation(async (id) =>
        id === 'dev::old-unread'
          ? { status: 'found', session: { title: 'Release plan' } }
          : { status: 'unknown' },
      );
    answer(topic('newest', 0, 3_000), topic('old-unread', 2, 1_000), topic('gone', 5, 9_000, 'archived'));
    await render();
    expect(trigger()?.getAttribute('aria-label')).toBe('Threads, 2 new replies');
    expect(session).not.toHaveBeenCalled();

    await act(async () => trigger()!.click());
    expect(rows().map((row) => row.querySelector('strong')?.textContent)).toEqual([
      'Release plan',
      'Thread',
    ]);
    expect(rows()[0]!.textContent).toContain('Last of old-unread');
    expect(rows()[0]!.getAttribute('href')).toBe('/buddies/dev/bot/threads/dev/old-unread');

    await act(async () => trigger()!.click());
    await act(async () => trigger()!.click());
    // A title that is known is not read again, one that could not be read is.
    expect(session.mock.calls.map(([id]) => id)).toEqual([
      'dev::newest',
      'dev::old-unread',
      'dev::newest',
    ]);

    answer(topic('newest', 1, 4_000), topic('old-unread', 0, 1_000));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(rows()[0]!.textContent).toContain('Last of newest');
    await act(async () => rows()[0]!.click());
    expect(navigate.mock.calls[0]![0].href).toBe('/buddies/dev/bot/threads/dev/newest');
    expect(rows()).toHaveLength(0);
  });

  describe('with their titles', () => {
    const read = vi.fn<typeof api.readBuddyTopicTasks>();
    const patchMeta = vi.fn<typeof api.patchThreadMeta>();
    const titles = () => rows().map((row) => row.querySelector('strong')?.textContent);
    const action = (label: string) =>
      document.querySelector<HTMLButtonElement>(`.nara-buddy-topics-menu [aria-label="${label}"]`)!;
    const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
    const input = () => dialog()!.querySelector('input')!;
    const write = (value: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value);
        input().dispatchEvent(new Event('input', { bubbles: true }));
      });
    const press = (key: string, init: KeyboardEventInit = {}) =>
      act(async () =>
        void input().dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init }),
        ),
      );
    const click = (element: HTMLElement) => act(async () => element.click());

    beforeEach(() => {
      read.mockReset().mockResolvedValue({
        a: { title: 'Alpha', pinnedAt: null },
        b: { title: 'Beta', pinnedAt: null },
      });
      patchMeta.mockReset().mockResolvedValue({});
      vi.spyOn(api, 'readBuddyTopicTasks').mockImplementation(read);
      vi.spyOn(api, 'patchThreadMeta').mockImplementation(patchMeta);
      answer(topic('a', 0, 3_000), topic('b', 0, 1_000));
    });

    it('pins one to the top, and puts it back when the computer refuses', async () => {
      await render();
      await click(trigger()!);
      expect(titles()).toEqual(['Alpha', 'Beta']);
      await click(action('Pin: Beta'));
      expect(patchMeta).toHaveBeenCalledExactlyOnceWith('dev::b', { pinnedAt: expect.any(String) });
      expect(titles()).toEqual(['Beta', 'Alpha']);

      patchMeta.mockRejectedValueOnce(new Error('timeout'));
      await click(action('Unpin: Beta'));
      expect(titles()).toEqual(['Beta', 'Alpha']);
      expect(onToast).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'error');
      await click(action('Unpin: Beta'));
      expect(patchMeta).toHaveBeenLastCalledWith('dev::b', { pinnedAt: null });
      expect(titles()).toEqual(['Alpha', 'Beta']);
    });

    it('keeps a pin that was set while older titles were on their way', async () => {
      await render();
      await click(trigger()!);
      await click(trigger()!);
      let late!: (found: Awaited<ReturnType<typeof read>>) => void;
      read.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
      await click(trigger()!);
      await click(action('Pin: Beta'));
      await act(async () =>
        late({ a: { title: 'Alpha 2', pinnedAt: null }, b: { title: 'Beta', pinnedAt: null } }),
      );
      expect(titles()).toEqual(['Beta', 'Alpha 2']);
    });

    it('takes the title that arrives after a pin', async () => {
      let late!: (found: Awaited<ReturnType<typeof read>>) => void;
      read.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
      await render();
      await click(trigger()!);
      await act(async () => rows()[1]!.parentElement!.querySelector('button')!.click());
      await act(async () =>
        late({ a: { title: 'Alpha', pinnedAt: null }, b: { title: 'Beta', pinnedAt: null } }),
      );
      expect(titles()).toEqual(['Beta', 'Alpha']);
      expect(action('Unpin: Beta')).not.toBeNull();
    });

    it('still looks for a title when a topic is pinned before one is found', async () => {
      read.mockRejectedValueOnce(new Error('timeout'));
      let found!: (answer: Awaited<ReturnType<typeof api.getThreadSession>>) => void;
      const session = vi
        .spyOn(api, 'getThreadSession')
        .mockReturnValueOnce(new Promise((resolve) => (found = resolve)))
        .mockResolvedValue({ status: 'unknown' });
      answer(topic('a', 0, 3_000));
      await render();
      await click(trigger()!);
      await click(action('Pin: Thread'));
      await act(async () => found({ status: 'found', session: { title: 'Alpha' } }));
      expect(titles()).toEqual(['Alpha']);
      expect(action('Unpin: Alpha')).not.toBeNull();
      expect(session).toHaveBeenCalledOnce();
    });

    it('renames one, but not with the Enter that ends a composition', async () => {
      await render();
      await click(trigger()!);
      await click(action('Rename: Alpha'));
      expect(input().value).toBe('Alpha');
      expect(input().maxLength).toBe(128);
      await write('  アルファ ');
      await press('Enter', { isComposing: true });
      await press('Escape', { isComposing: true });
      expect(patchMeta).not.toHaveBeenCalled();
      expect(dialog()).not.toBeNull();

      patchMeta.mockRejectedValueOnce(new Error('timeout'));
      await press('Enter');
      expect(dialog()!.querySelector('[role="alert"]')).not.toBeNull();
      expect(input().value).toBe('  アルファ ');
      await press('Enter');
      expect(patchMeta).toHaveBeenLastCalledWith('dev::a', { title: 'アルファ' });
      expect(dialog()).toBeNull();
      read.mockRejectedValueOnce(new Error('timeout'));
      await click(trigger()!);
      expect(titles()).toEqual(['アルファ', 'Beta']);
    });

    it('offers neither while the computer is offline', async () => {
      await render();
      await click(trigger()!);
      await render({ online: false });
      expect(action('Pin: Beta').disabled).toBe(true);
      expect(action('Rename: Beta').disabled).toBe(true);
      await render();
      expect(action('Pin: Beta').disabled).toBe(false);
    });
  });

  it('closes with its last topic', async () => {
    vi.spyOn(api, 'getThreadSession').mockResolvedValue({ status: 'unknown' });
    answer(topic('topic-1', 0, 1_000));
    await render();
    await act(async () => trigger()!.click());
    answer();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(trigger()).toBeNull();
    answer(topic('topic-2', 0, 2_000));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(trigger()).not.toBeNull();
    expect(rows()).toHaveLength(0);
  });

  it('takes a topic that was read here as read before the computer says so', async () => {
    const position = vi.spyOn(buddyReadReports, 'position').mockReturnValue(1_000);
    answer(topic('topic-1', 1, 1_000), topic('topic-2', 1, 2_000));
    await render();
    expect(trigger()?.textContent).toBe('1');
    expect(position).toHaveBeenCalledWith(
      expect.objectContaining({ botId: 'bot', topicSessionId: 'topic-1' }),
    );
  });

  it('shows nothing without topics or inside one', async () => {
    answer(profile.sessions[0]);
    await render();
    expect(trigger()).toBeNull();
    home.mockImplementation(async () => parseBuddyTopicHome(profile, 'bot'));
    await render({ thread: topicThread });
    expect(trigger()).toBeNull();
  });
});

describe('answers of the computer', () => {
  it('refuses those of another buddy and leaves out rows of another chat', () => {
    expect(() => parseBuddyTopicHome({ ...profile, id: 'bot-2' }, 'bot')).toThrow();
    expect(parseBuddyTopicHome(profile, 'bot')!.topics).toEqual([
      {
        sessionId: 'topic-1',
        rootSessionId: 'chat',
        rootClientId: 'm-1',
        active: false,
        unreadCount: 3,
        preview: '',
        lastMessageAt: 1_000,
      },
    ]);
    expect(() => parseBuddyTopics(null, 'chat')).toThrow();
    expect(
      parseBuddyTopics([{ ...listed, rootSessionId: 'other' }, { ...listed, replyCount: 'x' }, 1], 'chat'),
    ).toEqual([{ sessionId: 'topic-1', rootClientId: 'm-1', replyCount: 0, lastReplyAt: 1_000 }]);
    expect(parseOpenedBuddyTopic({ ok: true, sessionId: 's', created: false })).toBe('s');
    expect(() => parseOpenedBuddyTopic({ ok: false, errorCode: 'NO_MODEL' })).toThrow('NO_MODEL');
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { sharedTaskGuestPeer } from '@cindy/device-link';

import { I18nProvider } from '../i18n';
import { ArchivedThreadLookupContext } from '../messageLinks';
import { EMPTY_STREAMING } from '../streamingReconcile';
import type { RawMessage, UnifiedThread } from '../types';
import { ThreadView } from './ThreadView';

const FORKED_AT = Date.parse('2026-07-01T10:00:00.000Z');
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const THREAD: UnifiedThread = {
  id: 'dev-1::child',
  sessionId: 'child',
  executorId: 'dev-1',
  executorName: 'Laptop',
  executorOnline: true,
  title: 'Fork',
  preview: null,
  workingDir: '/work/cindy',
  projectDir: '/work/cindy',
  projectName: 'cindy',
  agentKind: 'cc',
  model: 'opus',
  status: 'active',
  pinned: false,
  running: false,
  needsYou: false,
  waitingOn: 'none',
  pendingInteractionCount: 0,
  forkOrigin: { sessionId: 'parent', messageClientId: 'reply 1', createdAt: FORKED_AT },
  createdAt: FORKED_AT,
  updatedAt: FORKED_AT,
};
const message = (id: string, role: string, offset: number, patch: Partial<RawMessage> = {}): RawMessage => ({
  id,
  clientId: id,
  role,
  content: id,
  createdAt: FORKED_AT + offset,
  ...patch,
});
const report = (id: string, offset: number) => [
  message(id, 'user', offset, {
    content: JSON.stringify({ orcaSource: 'worker', content: id }),
    agentMeta: { origin: { kind: 'orca', senderLabel: 'art' } },
  }),
  message(`${id}-reply`, 'assistant', offset + 1, { content: 'Silenced: noted.' }),
];
const COPIED = [message('copied question', 'user', -20), message('copied answer', 'assistant', -10)];
const MESSAGES = [...COPIED, message('new question', 'user', 5)];

let root: Root | null = null;
let container: HTMLDivElement;

afterEach(() => {
  act(() => root?.unmount());
  container.remove();
});

function mount(
  thread: UnifiedThread,
  { archived = [], messages = MESSAGES, inTurn = false }: { archived?: string[]; messages?: RawMessage[]; inTurn?: boolean } = {},
) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => {
    root!.render(
      <I18nProvider initialLocale="en">
        <ArchivedThreadLookupContext.Provider value={(id) => archived.includes(id)}>
          <ThreadView
            activeThread={thread}
            featureTabs={[]}
            activeTabId="chat"
            messages={messages}
            streaming={EMPTY_STREAMING}
            pendingInteractions={[]}
            inTurn={inTurn}
            loadingMessages={false}
            shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
            onSelectTab={() => undefined}
            onCloseTab={() => undefined}
            onSend={async () => undefined}
            onAbort={async () => undefined}
            onResolveInteraction={async () => undefined}
            onArchiveToggle={async () => undefined}
          />
        </ArchivedThreadLookupContext.Provider>
      </I18nProvider>,
    );
  });
  return [...container.querySelectorAll<HTMLAnchorElement>('a')].find(
    (link) => link.textContent === 'Created from another session',
  );
}

describe('ThreadView of a forked task', () => {
  /** Every row in order, the link among them as "fork". */
  const rows = () =>
    [...container.querySelectorAll<HTMLElement>('[data-transcript-key]')]
      .filter((node) => !node.parentElement?.closest('[data-transcript-key]'))
      .map((node) => (node.dataset.transcriptKey === 'fork-origin' ? 'fork' : node.textContent ?? ''));

  it('links to the message in the original task, between the copied and the new messages', () => {
    const link = mount(THREAD)!;
    expect(link.getAttribute('href')).toBe('/threads/dev-1/parent#msg=reply%201');
    expect(rows()).toEqual([
      expect.stringContaining('copied question'),
      expect.stringContaining('copied answer'),
      'fork',
      expect.stringContaining('new question'),
    ]);
  });

  it('shows the link last while nothing was written in the fork yet', () => {
    mount(THREAD, { messages: COPIED });
    expect(rows().indexOf('fork')).toBe(2);
    expect(rows()).toHaveLength(3);
  });

  it('keeps work the fork continues without a new message after the link', () => {
    mount(THREAD, {
      inTurn: true,
      messages: [
        message('question', 'user', -20),
        message('copied narration', 'assistant', -10),
        message('new narration', 'assistant', 10),
        message('tool', 'tool_use', 20, { content: { name: 'Bash', input: { command: 'ls' } } }),
      ],
    });
    const at = rows().indexOf('fork');
    expect(rows().slice(0, at).join()).toContain('copied narration');
    expect(rows().slice(at).join()).toContain('new narration');
    expect(rows().slice(0, at).join()).not.toContain('new narration');
  });

  it('lists a file the fork makes without a new message after the link', () => {
    mount(THREAD, {
      messages: [
        ...COPIED,
        message('write', 'tool_use', 10, {
          toolUseId: 'w',
          content: JSON.stringify({ toolName: 'Write', input: { file_path: '/work/cindy/report.md', content: '# Hi' } }),
        }),
        message('written', 'tool_result', 20, { toolUseId: 'w', content: 'ok' }),
        message('new answer', 'assistant', 30),
      ],
    });
    const file = container.querySelector('.nara-genfiles')!;
    const link = container.querySelector('[data-transcript-key="fork-origin"]')!;
    expect(file.textContent).toContain('report.md');
    expect(link.compareDocumentPosition(file) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('does not fold turns between agents across the link', () => {
    mount(THREAD, { messages: [...report('w1', -20), ...report('w2', -10), ...report('w3', 10), ...report('w4', 20)] });
    expect(rows().indexOf('fork')).toBe(1);
    expect(rows().slice(2).join()).toContain('w3');
  });

  it('opens an archived original in the archive', () => {
    expect(mount(THREAD, { archived: ['dev-1::parent'] })?.getAttribute('href')).toBe('/threads/dev-1/parent?archived=1#msg=reply%201');
  });

  it('offers nothing in a task that is not a fork', () => {
    expect(mount({ ...THREAD, forkOrigin: undefined })).toBeUndefined();
  });

  it('offers nothing in a shared task, whose original is not shared', () => {
    const peer = sharedTaskGuestPeer('task-1', 'member-1', 'dev-1');
    expect(mount({ ...THREAD, id: `${peer}::child`, executorId: peer })).toBeUndefined();
  });
});

// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../i18n';
import { EMPTY_STREAMING } from '../streamingReconcile';
import type { RawMessage, UnifiedThread } from '../types';
import { ThreadView } from './ThreadView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const THREAD = {
  id: 'dev-1::sess-1',
  sessionId: 'sess-1',
  executorId: 'dev-1',
  executorOnline: true,
  title: 'Plan',
  workingDir: '/work',
  agentKind: 'claude-code',
  status: 'active',
  createdAt: 1_000,
  updatedAt: 2_000,
} as UnifiedThread;

const say = (role: 'user' | 'assistant', id: string, createdAt: number): RawMessage => ({
  id,
  clientId: id,
  role,
  content: `text ${id}`,
  createdAt,
});
const MESSAGES = [say('user', 'u1', 1), say('assistant', 'a1', 2), say('user', 'u2', 3), say('assistant', 'a2', 4)];

let root: Root;
let container: HTMLDivElement;
const copied = vi.fn(async (_text: string) => undefined);
const onToast = vi.fn();

async function show(props: Partial<ComponentProps<typeof ThreadView>> = {}) {
  await act(async () =>
    root.render(
      <I18nProvider initialLocale="en">
        <ThreadView
          activeThread={THREAD}
          featureTabs={[]}
          activeTabId="chat"
          messages={MESSAGES}
          streaming={EMPTY_STREAMING}
          pendingInteractions={[]}
          inTurn={false}
          loadingMessages={false}
          shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
          onSelectTab={() => undefined}
          onCloseTab={() => undefined}
          onSend={async () => undefined}
          onAbort={async () => undefined}
          onToast={onToast}
          {...props}
        />
      </I18nProvider>,
    ),
  );
}

const row = (id: string) => container.querySelector<HTMLElement>(`[data-message-client-id="${id}"]`)!;
const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const click = (node: Element, init: MouseEventInit = {}) =>
  act(async () => void node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...init })));
const bar = () => container.querySelector('.nara-msg-share-bar');
const count = () => bar()?.querySelector('.nara-bulk-count [aria-hidden]')?.textContent;
const selected = () =>
  [...container.querySelectorAll('.nara-msg-pick[aria-checked="true"]')].map(
    (box) => box.closest<HTMLElement>('[data-message-client-id]')!.dataset.messageClientId,
  );

async function startWith(id: string) {
  await click(row(id).querySelector('[aria-label="More message actions"]')!);
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((node) => node.textContent === 'Select messages');
  await click(item!);
}

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copied } });
  container = document.body.appendChild(document.createElement('div'));
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe('selecting messages', () => {
  it('copies the selected messages in reading order and ends', async () => {
    await show();
    await startWith('a2');
    expect(selected()).toEqual(['a2']);
    expect(document.activeElement).toBe(row('a2').querySelector('.nara-msg-pick'));
    await click(row('u1').querySelector('.nara-msg-user-text')!);
    await click(row('u2').querySelector('.nara-msg-pick')!);
    await click(row('u2').querySelector('.nara-msg-pick')!);
    expect(count()).toBe('2');
    await click(button('Copy as Markdown'));
    expect(copied).toHaveBeenCalledWith('# Plan\n\n## You\n\ntext u1\n\n## Cindy\n\ntext a2\n');
    expect(onToast).toHaveBeenCalledWith('Copied as Markdown', 'info');
    expect(bar()).toBeNull();
  });

  it('extends with Shift, selects all and leaves with Escape', async () => {
    await show();
    await startWith('u1');
    await click(row('u2'), { shiftKey: true });
    expect(selected()).toEqual(['u1', 'a1', 'u2']);
    await click(button('Select all'));
    expect(count()).toBe('4');
    await click(button('Clear selection'));
    expect(count()).toBe('0');
    expect(button('Copy as Markdown').disabled).toBe(true);
    await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
    expect(bar()).toBeNull();
    expect(document.activeElement).toBe(row('u1').querySelector('[aria-label="More message actions"]'));
  });

  it('follows the conversation: new messages stay out, rewound ones leave, changed ones are current', async () => {
    await show();
    await startWith('u1');
    await click(button('Select all'));
    await show({
      messages: [MESSAGES[0]!, { ...MESSAGES[1]!, content: 'corrected' }, say('user', 'u3', 5), say('assistant', 'a3', 6)],
    });
    expect(count()).toBe('2');
    await click(button('Copy as Markdown'));
    expect(copied).toHaveBeenCalledWith('# Plan\n\n## You\n\ntext u1\n\n## Cindy\n\ncorrected\n');
  });

  it('says that earlier messages are not loaded and loads them', async () => {
    const onLoadOlder = vi.fn(async () => ({ loadedCount: 0, hasMoreOlder: true }));
    await show({ hasMoreOlder: true, canLoadOlderRemote: true, onLoadOlder });
    await startWith('u1');
    onLoadOlder.mockClear();
    const older = bar()!.querySelector<HTMLButtonElement>('.nara-find-older')!;
    expect(older.textContent).toBe('Earlier messages not loaded · Load');
    await click(older);
    expect(onLoadOlder).toHaveBeenCalledOnce();
    await show({ hasMoreOlder: false });
    expect(bar()!.querySelector('.nara-find-older')).toBeNull();
  });

  it('keeps the selection when copying fails', async () => {
    copied.mockRejectedValueOnce(new Error('denied'));
    await show();
    await startWith('u1');
    await click(button('Copy as Markdown'));
    expect(onToast).toHaveBeenCalledWith('Couldn\'t copy the selection', 'error');
    expect(selected()).toEqual(['u1']);
  });

  it('names the automation that sent a message', async () => {
    const scheduled = {
      ...say('user', 'job', 5),
      agentMeta: { origin: { kind: 'scheduler', scheduleId: 's1', scheduleName: 'Nightly' } },
    } as RawMessage;
    await show({ messages: [...MESSAGES, scheduled] });
    await startWith('u1');
    await click(button('Select all'));
    await click(button('Copy as Markdown'));
    expect(copied.mock.calls[0]![0]).toMatch(/## [^\n]*Nightly[^\n]*\n\ntext job\n$/);
  });

  it('is not offered while a message is being edited', async () => {
    Element.prototype.scrollIntoView ??= () => undefined;
    await show();
    await click(row('u2').querySelector('[aria-label="Edit and resend"]')!);
    expect(row('u2').querySelector('textarea, [contenteditable]')).not.toBeNull();
    await click(row('u1').querySelector('[aria-label="More message actions"]')!);
    const labels = [...document.querySelectorAll('[role="menuitem"]')].map((node) => node.textContent);
    expect(labels).not.toContain('Select messages');
    expect(labels.length).toBeGreaterThan(0);
  });

  it('downloads the same text as a Markdown file', async () => {
    let file: Blob | null = null;
    URL.createObjectURL = vi.fn((blob: Blob) => ((file = blob), 'blob:x'));
    const link = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      expect([this.href, this.download]).toEqual(['blob:x', 'Plan.md']);
    });
    await show();
    await startWith('u1');
    await click(button('Download as Markdown'));
    expect(link).toHaveBeenCalledOnce();
    expect(file!.size).toBe('# Plan\n\n## You\n\ntext u1\n'.length);
    expect(bar()).toBeNull();
    link.mockRestore();
  });

  it('opens a report to read it, and keeps it selected when it folds away', async () => {
    const report = (n: number): RawMessage[] => [
      { ...say('user', `r${n}`, n * 10), agentMeta: { origin: { kind: 'session', senderSessionTitle: 'CI' } } } as RawMessage,
      say('assistant', `ok${n}`, n * 10 + 1),
    ];
    const upTo = (n: number) => [...MESSAGES, ...Array.from({ length: n }, (_, i) => report(i + 1)).flat()];
    await show({ messages: upTo(2) });
    await startWith('ok2');
    await click(row('r1').querySelector('.nara-msg-pick')!);
    const toggle = row('r1').querySelector('[aria-expanded]')!;
    await click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(selected()).toEqual(['r1', 'ok2']);
    await click(toggle);
    await show({ messages: upTo(4) });
    expect(container.querySelector('.nara-relay-fold-head')).not.toBeNull();
    expect(count()).toBe('2');
    await click(button('Copy as Markdown'));
    expect(copied).toHaveBeenCalledWith('# Plan\n\n## CI\n\ntext r1\n\n## Cindy\n\ntext ok2\n');
  });

  it('selects a report that stays open to be read along with the rest in view', async () => {
    const report = (n: number): RawMessage[] => [
      { ...say('user', `r${n}`, n * 10), agentMeta: { origin: { kind: 'session', senderSessionTitle: 'CI' } } } as RawMessage,
      say('assistant', `ok${n}`, n * 10 + 1),
    ];
    const upTo = (n: number) => [...MESSAGES, ...Array.from({ length: n }, (_, i) => report(i + 1)).flat()];
    await show({ messages: upTo(2) });
    await startWith('ok2');
    await click(row('r1').querySelector('[aria-expanded]')!);
    await show({ messages: upTo(4) });
    expect(row('r1').closest('[inert]')).toBeNull();
    expect(row('r2').closest('[inert]')).not.toBeNull();
    for (const id of ['u1', 'a1', 'u2', 'a2', 'r3', 'ok3', 'r4', 'ok4']) await click(row(id).querySelector('.nara-msg-pick')!);
    await click(button('Select all'));
    expect(selected()).toEqual(expect.arrayContaining(['r1', 'ok1']));
    expect(button('Clear selection')).not.toBeNull();
  });

  it('keeps what was selected while the copy ran', async () => {
    let finish!: () => void;
    copied.mockReturnValueOnce(new Promise((resolve) => (finish = () => resolve(undefined))));
    await show();
    await startWith('u1');
    await click(button('Copy as Markdown'));
    await click(row('a1'));
    await act(async () => finish());
    expect(selected()).toEqual(['u1', 'a1']);
  });

  it('ends with the conversation or the account', async () => {
    await show({ accountScope: 'one' });
    await startWith('u1');
    await show({ accountScope: 'two' });
    expect(bar()).toBeNull();
    await show({ accountScope: 'one' });
    expect(bar()).toBeNull();
  });
});

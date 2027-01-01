// @vitest-environment jsdom
import { act, isValidElement, useContext, type ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NaraSerializedAttachment } from '../attachments';
import { listOutbox } from '../outbox';
import { registerOutboxRoute } from '../outboxRunner';
import type { RawMessage, UnifiedThread } from '../types';
import { MessageEditContext, type MessageEditValue } from './messageEditContext';
import { MessageToolsContext, type MessageToolsValue } from './messageTools';
import type { RewindDialog } from './RewindDialog';
import { useMessageTools } from './useMessageTools';

const commitRewind = vi.hoisted(() => vi.fn());
const runnerPathMissing = vi.hoisted(() => vi.fn());
const uploadAttachment = vi.hoisted(() => vi.fn());
const discardUploadedAttachment = vi.hoisted(() => vi.fn());
vi.mock('../api', () => ({
  api: { commitRewind, runnerPathMissing, uploadAttachment, discardUploadedAttachment },
}));

const SCOPE = 'cache::scope';
const user: RawMessage = { id: 'u1', clientId: 'u1', role: 'user', content: 'old' };
const withFiles = (id: string, content: unknown): RawMessage =>
  ({ id, clientId: id, role: 'user', content: JSON.stringify(content) }) as RawMessage;
const spec = { name: 'spec.md', path: '/repo/spec.md' };
const thread = {
  id: 'dev::s1',
  sessionId: 's1',
  executorId: 'dev',
  executorOnline: true,
  agentKind: 'claude-code',
} as UnifiedThread;

let tools: MessageToolsValue;
let edit: MessageEditValue;
let dialog: unknown;
let root: Root;
const send = vi.fn();
const applyDraft = vi.fn();
const onToast = vi.fn();
let closeRoute = () => {};

function Probe() {
  tools = useContext(MessageToolsContext);
  edit = useContext(MessageEditContext);
  return null;
}

function Harness({
  messages,
  id = thread.id,
  busy = false,
  about,
}: {
  messages: RawMessage[];
  id?: string;
  busy?: boolean;
  about?: Partial<UnifiedThread>;
}) {
  const value = useMessageTools({
    activeThread: { ...thread, id, ...about },
    accountScope: SCOPE,
    outboxScope: SCOPE,
    messages,
    busy,
    acceptsInput: true,
    composerLocked: false,
    queuedCount: 0,
    capabilities: undefined,
    applyDraft,
    insertQuote: vi.fn(),
    onStop: vi.fn(),
    onToast,
    focusComposer: vi.fn(),
    onOpenMessage: vi.fn(),
  });
  dialog = value.dialog;
  return value.wrap(<Probe />);
}

const render = (messages: RawMessage[], id?: string) =>
  act(async () => root.render(<Harness messages={messages} id={id} />));

const originals = () =>
  edit.attachmentsOf(['u1']).onDevice.map((uploaded) => ({ file: null, uploaded }));
const submit = (text = 'new', files: { file: null; uploaded: NaraSerializedAttachment }[] = []) =>
  act(async () => edit.submit({ clientId: 'u1', text, files, restoreFiles: false, batchClientIds: [] }));
const outbox = () => listOutbox(SCOPE, thread.id);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.localStorage.clear();
  root = createRoot(document.createElement('div'));
  for (const mock of [commitRewind, runnerPathMissing, uploadAttachment, send, applyDraft, onToast]) mock.mockReset();
  runnerPathMissing.mockResolvedValue(false);
  closeRoute = registerOutboxRoute(SCOPE, thread.id, { ready: () => true, send });
});
afterEach(async () => {
  closeRoute();
  await act(async () => root.unmount());
});

describe('editing the last message', () => {
  it('does not mistake its own rewind for a removal elsewhere', async () => {
    await render([user]);
    await act(async () => tools.onEdit('u1'));
    await act(async () => edit.note({ text: 'new', files: [] }));
    commitRewind.mockImplementation(async () => act(async () => root.render(<Harness messages={[]} />)));
    await submit();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: 'new' }), expect.anything());
    expect(applyDraft).not.toHaveBeenCalled();
    expect(onToast).not.toHaveBeenCalled();
  });

  it('answers a message in the own chat with a buddy, not in a routine or a task', async () => {
    const answers = async (about: Partial<UnifiedThread>) => {
      await act(async () => root.render(<Harness messages={[]} about={about} />));
      return tools.onReply !== undefined;
    };
    expect(await answers({ isBuddyThread: true })).toBe(true);
    expect(await answers({ isBuddyThread: true, companionRole: 'thread' })).toBe(true);
    expect(await answers({ isBuddyThread: true, companionRole: 'routine' })).toBe(false);
    expect(await answers({})).toBe(false);
  });

  it('keeps the quote of an edited message, sent or not', async () => {
    const replyQuote = { clientId: 'a0', role: 'assistant', excerpt: 'the answer' };
    const quoting = withFiles('u1', { text: 'old', replyQuote });
    await render([quoting]);
    await act(async () => tools.onEdit('u1'));
    await submit();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: 'new', replyQuote }), expect.anything());

    // The quote can sit on another of the messages sent together.
    await render([quoting, withFiles('u2', { text: 'and' })]);
    await act(async () => tools.onEdit('u2'));
    await act(async () => edit.note({ text: 'again', files: [], batchClientIds: ['u1', 'u2'] }));
    await render([]);
    expect(applyDraft).toHaveBeenCalledWith(expect.objectContaining({ text: 'again', replyQuote }));
  });

  it('keeps an unsent edit when the message disappears or the thread changes', async () => {
    const message = withFiles('u1', { text: 'old', files: [spec] });
    await render([message]);
    await act(async () => tools.onEdit('u1'));
    const files = originals();
    await act(async () => edit.note({ text: 'new', files }));
    await render([]);
    expect(applyDraft).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 'dev::s1', text: 'new', attachments: files }),
    );

    applyDraft.mockClear();
    await render([user]);
    await act(async () => tools.onEdit('u1'));
    await act(async () => edit.note({ text: 'again', files: [] }));
    await render([user], 'dev::s2');
    expect(applyDraft).toHaveBeenCalledWith(expect.objectContaining({ threadId: 'dev::s1', text: 'again' }));
  });

  it('keeps an edit whose upload has not finished as an unsent message of its own thread', async () => {
    const message = withFiles('u1', { text: 'old', files: [spec] });
    await render([message]);
    await act(async () => tools.onEdit('u1'));
    const added = { file: new File(['x'], 'added.txt'), uploaded: null };
    await act(async () => edit.note({ text: 'new', files: [...originals(), added] }));
    await render([withFiles('u2', { text: 'next' })]);
    expect(applyDraft).not.toHaveBeenCalled();
    expect(onToast).not.toHaveBeenCalled();
    expect(outbox()).toEqual([
      expect.objectContaining({
        state: 'failed',
        text: 'new',
        attachments: [
          expect.objectContaining({ path: '/repo/spec.md' }),
          expect.objectContaining({ name: 'added.txt' }),
        ],
      }),
    ]);
  });

  it('keeps the edit when the rewind fails after the user has moved on', async () => {
    await render([withFiles('u1', { text: 'old', files: [spec] })]);
    await act(async () => tools.onEdit('u1'));
    const files = originals();
    commitRewind.mockImplementation(async () => {
      await act(async () => root.render(<Harness messages={[user]} id="dev::s2" />));
      throw new Error('SESSION_RUNNING');
    });
    await submit('new', files);
    expect(applyDraft).toHaveBeenCalledWith(
      expect.objectContaining({ threadId: 'dev::s1', text: 'new', attachments: files }),
    );
    expect(outbox()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it('stores the message before the rewind and keeps it when sending fails', async () => {
    await render([withFiles('u1', { text: '', files: [spec] })]);
    await act(async () => tools.onEdit('u1'));
    let stored: ReturnType<typeof outbox> = [];
    commitRewind.mockImplementation(async () => {
      stored = outbox();
    });
    send.mockRejectedValue(new Error('Attachment transfer failed (source_unavailable)'));
    await submit('', originals());
    const kept = expect.objectContaining({
      text: '',
      attachments: [expect.objectContaining({ path: '/repo/spec.md' })],
    });
    expect(stored).toEqual([kept]);
    await vi.waitFor(() => expect(outbox()[0]?.reason).toContain('source_unavailable'));
    expect(outbox()).toEqual([kept]);
    expect(outbox()[0]!.state).toBe('failed');
  });

  it('keeps the stored message unsent when the computer does not confirm the rewind', async () => {
    await render([withFiles('u1', { text: 'old', files: [spec] })]);
    await act(async () => tools.onEdit('u1'));
    commitRewind.mockRejectedValue(Object.assign(new Error('timed out'), { uncertainDelivery: true }));
    await submit('new', originals());
    expect(outbox()).toEqual([
      expect.objectContaining({
        state: 'failed',
        text: 'new',
        attachments: [expect.objectContaining({ path: '/repo/spec.md' })],
        reason: expect.stringContaining('No answer'),
      }),
    ]);
    expect(outbox()[0]).not.toHaveProperty('rewinding', true);
    expect(tools.editingClientId).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect(applyDraft).not.toHaveBeenCalled();
  });

  it('does not rewind when the task started working while the files were checked', async () => {
    const message = withFiles('u1', { text: 'old', files: [spec] });
    await render([message]);
    await act(async () => tools.onEdit('u1'));
    runnerPathMissing.mockImplementation(async () => {
      flushSync(() => root.render(<Harness messages={[message]} busy />));
      return false;
    });
    await submit('new', originals());
    expect(commitRewind).not.toHaveBeenCalled();
    expect(outbox()).toEqual([]);
    expect(tools.editingClientId).toBe('u1');
  });

  it('does not rewind when the browser cannot store the message', async () => {
    await render([user]);
    await act(async () => tools.onEdit('u1'));
    const setItem = localStorage.setItem.bind(localStorage);
    const full = vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.startsWith('nara_outbox_v1::')) throw new Error('QuotaExceededError');
      setItem(key, value);
    });
    await submit();
    full.mockRestore();
    expect(commitRewind).not.toHaveBeenCalled();
    expect(outbox()).toEqual([]);
    expect(tools.editingClientId).toBe('u1');
  });

  it('does not rewind when a file is gone from the computer', async () => {
    await render([withFiles('u1', { text: 'old', files: [spec] })]);
    await act(async () => tools.onEdit('u1'));
    runnerPathMissing.mockResolvedValueOnce(true);
    let error: string | null = null;
    await act(async () => {
      error = await edit.submit({
        clientId: 'u1', text: 'new', files: originals(), restoreFiles: false, batchClientIds: [],
      });
    });
    expect(error).toContain('spec.md');
    expect(commitRewind).not.toHaveBeenCalled();
    expect(outbox()).toEqual([]);

    runnerPathMissing.mockRejectedValueOnce(new Error('timed out'));
    await submit('new', originals());
    expect(commitRewind).not.toHaveBeenCalled();

    await submit('new', originals());
    expect(commitRewind).toHaveBeenCalledOnce();
  });

  it('keeps other tabs from sending the stored message until the rewind is done', async () => {
    let locked = false;
    const request = vi.fn(async (_name: string, run: () => Promise<unknown>) => {
      locked = true;
      return run().finally(() => (locked = false));
    });
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { locks: { request } }));
    await render([user]);
    await act(async () => tools.onEdit('u1'));
    commitRewind.mockImplementation(async () => expect(locked).toBe(true));
    await submit();
    vi.unstubAllGlobals();
    expect(commitRewind).toHaveBeenCalledOnce();
    expect(request).toHaveBeenCalledWith(expect.stringContaining(thread.id), expect.any(Function));
  });

  it('refuses to edit a message whose attachment cannot be sent again', async () => {
    await render([withFiles('u1', { text: 'old', images: [{ url: 'https://example.com/a.png' }] })]);
    await act(async () => tools.onEdit('u1'));
    expect(tools.editingClientId).toBeNull();
    expect(onToast).toHaveBeenCalledOnce();
  });
});

describe('rewinding', () => {
  const rewind = async (messages: RawMessage[], batch: { clientId: string; content: string }[] = []) => {
    await render(messages);
    await act(async () => tools.onRewind({ clientId: 'u1', author: 'user', text: 'old', hasAttachments: true }));
    if (!isValidElement(dialog)) throw new Error('no dialog');
    const { props } = dialog as ReactElement<Parameters<typeof RewindDialog>[0]>;
    await act(async () => props.onCommit({ batch } as never, {}));
  };

  it('returns the attachments of every removed message to the composer', async () => {
    uploadAttachment.mockResolvedValue({ path: 'oss/inline.png' });
    await rewind(
      [
        withFiles('u1', { text: 'old', files: [spec] }),
        withFiles('u2', {
          text: 'more',
          images: [{ url: 'cindy-media://blobs/a/a.png' }, { url: `data:image/png;base64,${btoa('PNG')}` }],
        }),
      ],
      [{ clientId: 'u1', content: 'old' }, { clientId: 'u2', content: 'more' }],
    );
    expect(applyDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        text: 'old\n\nmore',
        attachments: [
          { file: null, uploaded: expect.objectContaining({ path: '/repo/spec.md' }) },
          { file: null, uploaded: expect.objectContaining({ path: 'cindy-media://blobs/a/a.png' }) },
          { file: null, uploaded: { path: 'oss/inline.png' } },
        ],
      }),
    );
    expect(onToast).not.toHaveBeenCalled();
  });

  it('keeps the files that do not fit into one message as an unsent one', async () => {
    const files = (from: string, count: number) =>
      Array.from({ length: count }, (_, index) => ({ name: `${from}${index}.md`, path: `/repo/${from}${index}.md` }));
    uploadAttachment.mockResolvedValue({
      id: 'oss/inline.png', name: 'inline.png', path: 'oss/inline.png', ext: '.png', size: 3, category: 'image', mimeType: 'image/png',
    });
    await rewind(
      [
        withFiles('u1', { text: 'old', files: files('a', 12) }),
        withFiles('u2', {
          text: 'more', files: files('b', 12), images: [{ url: `data:image/png;base64,${btoa('PNG')}` }],
        }),
      ],
      [{ clientId: 'u1', content: 'old' }, { clientId: 'u2', content: 'more' }],
    );
    expect(applyDraft.mock.calls[0]![0].attachments).toHaveLength(20);
    expect(outbox()).toMatchObject([{ state: 'failed', text: '' }]);
    expect(outbox()[0]!.attachments.map(({ path }) => path)).toEqual([
      '/repo/b8.md', '/repo/b9.md', '/repo/b10.md', '/repo/b11.md', 'oss/inline.png',
    ]);
    expect(onToast).not.toHaveBeenCalled();
  });

  it('returns the message even when the computer does not confirm its removal', async () => {
    uploadAttachment.mockResolvedValue({ path: 'oss/inline.png' });
    commitRewind.mockRejectedValue(Object.assign(new Error('timed out'), { uncertainDelivery: true }));
    const image = { url: `data:image/png;base64,${btoa('PNG')}` };
    await expect(rewind([withFiles('u1', { text: 'old', images: [image] })])).rejects.toThrow();
    expect(applyDraft).toHaveBeenCalledWith(
      expect.objectContaining({ text: 'old', attachments: [{ file: null, uploaded: { path: 'oss/inline.png' } }] }),
    );
    expect(discardUploadedAttachment).not.toHaveBeenCalled();
  });

  it.each([
    ['its upload fails', () => Promise.reject(new Error('upload timed out'))],
    [
      'the conversation moves on meanwhile',
      async () => {
        flushSync(() => root.render(<Harness messages={[user, withFiles('u2', { text: 'next' })]} />));
        return { path: 'oss/inline.png' };
      },
    ],
  ])('leaves the message alone when %s', async (_label, upload) => {
    uploadAttachment.mockImplementation(upload);
    const image = { url: `data:image/png;base64,${btoa('PNG')}` };
    await expect(rewind([withFiles('u1', { text: '', images: [image] })])).rejects.toThrow();
    expect(commitRewind).not.toHaveBeenCalled();
    expect(applyDraft).not.toHaveBeenCalled();
  });

  it('says so when an attachment cannot come back', async () => {
    await rewind([withFiles('u1', { text: 'old', files: [{ name: 'a.md' }, spec] })]);
    expect(applyDraft.mock.calls[0]![0].attachments).toHaveLength(1);
    expect(onToast).toHaveBeenCalledOnce();
  });
});

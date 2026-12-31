// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { NaraSerializedAttachment } from '../attachments';
import { I18nProvider } from '../i18n';
import type { MessageAttachments } from './messageAttachments';
import { MessageEditContext, type MessageEditValue } from './messageEditContext';
import { EditableUserMessage } from './MessageEditor';
import { MessageToolsContext, type MessageToolsValue } from './messageTools';

const previewRewind = vi.hoisted(() => vi.fn());
const uploadAttachment = vi.hoisted(() => vi.fn());
const discardUploadedAttachment = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../api', () => ({ api: { previewRewind, uploadAttachment, discardUploadedAttachment } }));

const attachment = (name: string) =>
  ({ id: name, name, originalName: name, path: `/repo/${name}`, ext: '.md', size: 0, sha256: '', category: 'text', mimeType: 'text/plain' }) as NaraSerializedAttachment;
const none: MessageAttachments = { onDevice: [], inline: [], problem: null };

let host: HTMLElement;
let root: Root;
let attached: Record<string, MessageAttachments>;
const submit = vi.fn();
const note = vi.fn();
const cancel = vi.fn();

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const send = () => host.querySelector<HTMLButtonElement>('.is-send')!;
const chips = () => [...host.querySelectorAll('.nara-attach-chip-name')].map((chip) => chip.textContent);
const sentFiles = () => submit.mock.lastCall![0].files.map(({ uploaded }: { uploaded: NaraSerializedAttachment }) => uploaded.name);

const open = (text = 'hello') =>
  act(async () => {
    const tools = { editingClientId: 'u1', threadId: 'dev::s1' } as MessageToolsValue;
    const edit: MessageEditValue = {
      submit,
      cancel,
      note,
      blocked: false,
      executorId: 'dev',
      attachmentsOf: (ids) => {
        const parts = ids.map((id) => attached[id] ?? none);
        return {
          onDevice: parts.flatMap((part) => part.onDevice),
          inline: parts.flatMap((part) => part.inline),
          problem: parts.find((part) => part.problem)?.problem ?? null,
        };
      },
    };
    root.render(
      <I18nProvider>
        <MessageToolsContext value={tools}>
          <MessageEditContext value={edit}>
            <EditableUserMessage clientId="u1" text={text}>
              {text}
            </EditableUserMessage>
          </MessageEditContext>
        </MessageToolsContext>
      </I18nProvider>,
    );
  });
const pick = (file: File) =>
  act(async () => {
    const input = host.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  Element.prototype.scrollIntoView ??= () => undefined;
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  attached = {};
  for (const mock of [previewRewind, uploadAttachment, submit, note, cancel]) mock.mockReset();
  discardUploadedAttachment.mockClear();
  previewRewind.mockResolvedValue({ canRewind: true, filesChanged: [] });
  submit.mockResolvedValue(null);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it('resends only once it knows which files would be restored', async () => {
  let fail: (error: Error) => void = () => undefined;
  previewRewind.mockReturnValueOnce(new Promise((_resolve, reject) => (fail = reject)));
  await open();
  expect(send().disabled).toBe(true);

  await act(async () => fail(new Error('timed out')));
  expect(host.querySelector('[role=alert]')).not.toBeNull();
  previewRewind.mockResolvedValueOnce({ canRewind: true, filesChanged: ['/repo/a.ts'] });
  await act(async () => send().click());
  expect(submit).not.toHaveBeenCalled();
  expect(host.querySelector('[role=switch]')).not.toBeNull();

  await act(async () => send().click());
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ restoreFiles: true }));
});

it('resends a message that has only attachments, without the removed one', async () => {
  attached.u1 = { ...none, onDevice: [attachment('a.md'), attachment('b.md')] };
  await open('');
  expect(chips()).toEqual(['a.md', 'b.md']);
  expect(note).toHaveBeenLastCalledWith(null);
  await act(async () => button('Remove a.md').click());
  expect(note).toHaveBeenLastCalledWith(
    expect.objectContaining({ text: '', files: [{ file: null, uploaded: attachment('b.md') }] }),
  );
  await act(async () => send().click());
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ text: '' }));
  expect(sentFiles()).toEqual(['b.md']);

  submit.mockClear();
  await act(async () => button('Remove b.md').click());
  expect(send().disabled).toBe(true);
  expect(note).toHaveBeenLastCalledWith(null);
});

it('can be used again after sending breaks off', async () => {
  submit.mockRejectedValue(new Error('locks are not available'));
  await open();
  await act(async () => send().click());
  expect(host.querySelector('[role=alert]')).not.toBeNull();
  expect(send().disabled).toBe(false);
});

it('waits for an added file to be uploaded before anything is rewound', async () => {
  attached.u1 = { ...none, onDevice: [attachment('a.md')] };
  let finish: (uploaded: NaraSerializedAttachment) => void = () => undefined;
  uploadAttachment.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await open();
  const file = new File(['x'], 'new.md');
  await pick(file);
  expect(chips()).toEqual(['a.md', 'new.md']);
  expect(send().disabled).toBe(true);
  expect(note.mock.lastCall![0].files[1]).toEqual({ file, uploaded: null });

  await act(async () => finish(attachment('new.md')));
  await act(async () => send().click());
  expect(sentFiles()).toEqual(['a.md', 'new.md']);
  await act(async () => root.render(null));
  expect(discardUploadedAttachment).not.toHaveBeenCalled();
});

it('brings the attachments of messages sent together, or refuses', async () => {
  attached.u1 = { ...none, onDevice: [attachment('a.md')] };
  attached.u2 = { ...none, onDevice: [attachment('b.md')] };
  const batch = {
    canRewind: true,
    queuedBatchMessages: [{ clientId: 'u1', content: 'hello' }, { clientId: 'u2', content: 'more' }],
  };
  previewRewind.mockResolvedValue(batch);
  await open();
  await act(async () => send().click());
  expect(submit).toHaveBeenCalledWith(
    expect.objectContaining({ text: 'hello\n\nmore', batchClientIds: ['u1', 'u2'] }),
  );
  expect(sentFiles()).toEqual(['a.md', 'b.md']);

  submit.mockClear();
  await act(async () => root.render(null));
  const many = Array.from({ length: 12 }, (_, index) => attachment(`${index}.md`));
  attached = { u1: { ...none, onDevice: many }, u2: { ...none, onDevice: many } };
  await open();
  await act(async () => send().click());
  expect(sentFiles()).toHaveLength(12);

  submit.mockClear();
  await act(async () => root.render(null));
  attached.u2 = { ...none, problem: 'messageTools.attachmentsUnsupported' };
  await open();
  await act(async () => send().click());
  expect(submit).not.toHaveBeenCalled();
  expect(host.querySelector('[role=alert]')).not.toBeNull();
});

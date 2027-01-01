// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api';
import type { NaraSerializedAttachment } from '../../attachments';
import { threadDraftSync } from '../../draftSync';
import { I18nProvider } from '../../i18n';
import { useComposerAttachments } from './useComposerAttachments';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let composer: ReturnType<typeof useComposerAttachments>;
let uploads: { name: string; finish: () => void; fail: () => void; signal?: AbortSignal }[];

function Composer({ account, task }: { account: string; task: string }) {
  composer = useComposerAttachments({
    executorId: 'dev-1',
    scopeKey: task,
    discardOnScopeChange: false,
    keepUnfinishedFor: account,
  });
  return null;
}

const show = (task: string | null, account = 'acct-1') =>
  act(async () =>
    root.render(
      <I18nProvider initialLocale="en">{task && <Composer account={account} task={task} />}</I18nProvider>,
    ),
  );
const add = (...names: string[]) =>
  act(async () => composer.addPickedFiles(names.map((name) => new File(['x'], name, { type: 'text/plain' }))));
const shown = () => composer.items.map(({ name, status }) => `${name}:${status}`);

beforeEach(() => {
  uploads = [];
  localStorage.clear();
  threadDraftSync.clearScope('acct-1');
  root = createRoot(document.createElement('div'));
  vi.spyOn(api, 'uploadAttachment').mockImplementation(
    (_device, { name }, opts) =>
      new Promise((resolve, reject) => {
        uploads.push({
          name,
          signal: opts?.signal,
          finish: () => resolve({ id: name, name, path: `up/${name}` } as NaraSerializedAttachment),
          fail: () => reject(new Error('link lost')),
        });
      }),
  );
});

afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
});

it('uploads an unfinished file again when its task is opened again', async () => {
  await show('task-1');
  await add('a.txt');
  expect(shown()).toEqual(['a.txt:uploading']);

  await show('task-2');
  expect(shown()).toEqual([]);
  expect(uploads[0]!.signal?.aborted).toBe(true);
  await show(null);
  await show('task-1');
  expect(shown()).toEqual(['a.txt:uploading']);
  await act(async () => uploads[1]!.finish());
  expect(shown()).toEqual(['a.txt:ready']);

  await show('task-2');
  await show('task-1');
  expect(uploads).toHaveLength(2);
});

it('keeps a failed file failed until it is retried', async () => {
  await show('task-1');
  await add('a.txt');
  await act(async () => uploads[0]!.fail());
  expect(shown()).toEqual(['a.txt:error']);
  await show('task-2');
  await show('task-1');
  expect(shown()).toEqual(['a.txt:error']);
  expect(composer.items[0]!.error).toBe('Upload failed');
  expect(uploads).toHaveLength(1);
});

it('shows the files of one account only to that account, and forgets them at sign-out', async () => {
  await show('task-1');
  await add('a.txt');
  await show('task-1', 'acct-2');
  expect(shown()).toEqual([]);
  await show('task-1');
  expect(shown()).toEqual(['a.txt:uploading']);

  threadDraftSync.clearScope('acct-1');
  await show('task-2');
  await show('task-1');
  expect(shown()).toEqual([]);

  await add('b.txt');
  await show('task-2');
  threadDraftSync.clearScope('acct-1');
  await show('task-1');
  expect(shown()).toEqual([]);
});

it('keeps nothing that was removed or sent', async () => {
  await show('task-1');
  await add('a.txt', 'b.txt');
  act(() => composer.removeItem(composer.items[0]!.localId));
  await show('task-2');
  await show('task-1');
  expect(shown()).toEqual(['b.txt:uploading']);
  act(() => composer.clearAll());
  await show('task-2');
  await show('task-1');
  expect(shown()).toEqual([]);
});

it('keeps the files of this account when another one signs out', async () => {
  await show('task-1');
  await add('a.txt');
  threadDraftSync.clearScope('acct-2');
  await show('task-2');
  await show('task-1');
  expect(shown()).toEqual(['a.txt:uploading']);
});

it('restores no more files than a message can hold', async () => {
  await show('task-1');
  await act(async () => {
    void composer.addPickedFiles(Array.from({ length: 25 }, (_, i) => new File(['x'], `${i}.txt`)));
    root.render(
      <I18nProvider initialLocale="en">
        <Composer account="acct-1" task="task-2" />
      </I18nProvider>,
    );
  });
  await show('task-1');
  expect(shown()).toHaveLength(20);
  expect(composer.notice).toBeTruthy();
});

it('checks a selection again when its task was left before the check ended', async () => {
  await show('task-1');
  const locked = new File(['x'], 'locked.txt');
  locked.slice = () => ({ arrayBuffer: () => Promise.reject(new DOMException('refused', 'NotReadableError')) }) as unknown as Blob;
  await act(async () => {
    void composer.addPickedFiles([locked, ...Array.from({ length: 20 }, (_, i) => new File(['x'], `${i}.txt`))]);
    root.render(
      <I18nProvider initialLocale="en">
        <Composer account="acct-1" task="task-2" />
      </I18nProvider>,
    );
  });
  await show('task-1');
  expect(composer.items.map(({ name }) => name)).toEqual(Array.from({ length: 20 }, (_, i) => `${i}.txt`));
  expect(composer.unreadable).toHaveLength(1);
});

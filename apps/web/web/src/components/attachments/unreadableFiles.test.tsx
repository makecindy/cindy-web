// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import type { NaraSerializedAttachment } from '../../attachments';
import { unreadableFileError } from '../../fileReadability';
import { I18nProvider } from '../../i18n';
import { UnreadableFilesNotice } from './UnreadableFilesNotice';
import { useComposerAttachments } from './useComposerAttachments';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
let host: HTMLDivElement;
let composer: ReturnType<typeof useComposerAttachments>;
let upload: ReturnType<typeof vi.spyOn>;

const MAC = { userAgent: 'Mozilla/5.0 (Macintosh) Chrome/159.0 Safari/537.36', platform: 'MacIntel' };
const WINDOWS = { userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/159.0 Safari/537.36', platform: 'Win32' };

const file = (name: string, read: () => Promise<unknown> = async () => new ArrayBuffer(1)) => {
  const made = new File(['x'], name, { type: 'text/plain' });
  made.slice = () => ({ arrayBuffer: read }) as unknown as Blob;
  return made;
};
const refusal = (name: string) => () => Promise.reject(new DOMException('refused', name));

function Page({ scope }: { scope: string }) {
  composer = useComposerAttachments({ executorId: 'dev-1', scopeKey: scope });
  return <UnreadableFilesNotice files={composer.unreadable} onDismiss={composer.dismissUnreadable} />;
}

const render = (scope = 'task') =>
  act(() =>
    root.render(
      <I18nProvider initialLocale="en">
        <Page scope={scope} />
      </I18nProvider>,
    ),
  );

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  upload = vi.spyOn(api, 'uploadAttachment').mockImplementation(
    async (_device, { name, size }) =>
      ({ id: name, name, path: `up/${name}`, size }) as NaraSerializedAttachment,
  );
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('files the page may not read', () => {
  it('attaches the readable files of a drop and explains the macOS permission for the rest', async () => {
    vi.stubGlobal('navigator', { ...MAC, language: 'en', maxTouchPoints: 0 });
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('standalone') }));
    render();
    await act(async () =>
      composer.addPickedFiles([file('notes.txt'), file('invoice.pdf', refusal('NotReadableError'))]),
    );
    expect(composer.items.map((item) => item.name)).toEqual(['notes.txt']);
    expect(upload.mock.calls.map(([, sent]) => (sent as File).name)).toEqual(['notes.txt']);
    expect(host.textContent).toContain('Can’t read invoice.pdf');
    expect(host.querySelector('.nara-unreadable-path')!.textContent).toBe(
      'System SettingsPrivacy & SecurityFiles & FoldersGoogle Chrome',
    );
    expect(host.textContent).toContain('Look for Google Chrome there, not this app.');

    act(() => host.querySelector<HTMLButtonElement>('button')!.click());
    expect(host.textContent).toBe('');
  });

  it('does not blame macOS for a folder, or on another system', async () => {
    vi.stubGlobal('navigator', { ...MAC, language: 'en', maxTouchPoints: 0 });
    render();
    await act(async () => composer.addPickedFiles([file('photos', refusal('NotFoundError'))]));
    expect(host.textContent).toContain('Folders, and files that were moved');
    expect(host.textContent).not.toContain('macOS');

    vi.stubGlobal('navigator', { ...WINDOWS, language: 'en', maxTouchPoints: 0 });
    await act(async () => composer.addPickedFiles([file('a.pdf', refusal('NotReadableError'))]));
    expect(host.textContent).toContain('Save a copy to another folder');
    expect(host.textContent).not.toContain('macOS');
    expect(host.textContent).not.toContain('photos');
    expect(upload).not.toHaveBeenCalled();
  });

  it('holds the message while a file is checked, and drops the file if the task changes', async () => {
    let finish!: (value: unknown) => void;
    render();
    await act(async () =>
      composer.addPickedFiles([file('slow.txt', () => new Promise((resolve) => (finish = resolve)))]),
    );
    expect(composer.sendable).toBe(false);
    expect(composer.outgoing()).toBeNull();
    render('another task');
    expect(composer.sendable).toBe(true);
    await act(async () => finish(new ArrayBuffer(1)));
    expect(composer.items).toEqual([]);
    expect(upload).not.toHaveBeenCalled();
  });

  it('attaches selections in the order they were made', async () => {
    let finish!: (value: unknown) => void;
    render();
    await act(async () => {
      composer.addPickedFiles([file('first.mov', () => new Promise((resolve) => (finish = resolve)))]);
      composer.addPickedFiles([file('second.txt')]);
    });
    expect(composer.items).toEqual([]);
    expect(composer.checking).toBe(true);
    await act(async () => finish(new ArrayBuffer(1)));
    await vi.waitFor(() =>
      expect(composer.items.map((item) => item.name)).toEqual(['first.mov', 'second.txt']),
    );
    expect(composer.checking).toBe(false);
  });

  it('keeps an upload that finishes together with one that fails', async () => {
    const settle: (() => void)[] = [];
    upload.mockImplementation(
      (_device: string, { name }: File) =>
        new Promise<NaraSerializedAttachment>((resolve, reject) =>
          settle.push(() =>
            name === 'bad.txt'
              ? reject(unreadableFileError('NOT_READABLE_ERROR'))
              : resolve({ id: name, name, path: `up/${name}` } as NaraSerializedAttachment),
          ),
        ),
    );
    render();
    await act(async () => composer.addPickedFiles([file('good.txt'), file('bad.txt')]));
    await act(async () => settle.forEach((run) => run()));
    expect(composer.items.map(({ name, status }) => [name, status])).toEqual([['good.txt', 'ready']]);
  });

  it('keeps an upload that finishes together with a file check', async () => {
    let uploaded!: () => void;
    upload.mockImplementationOnce(
      (_device: string, { name }: File) =>
        new Promise<NaraSerializedAttachment>((resolve) => {
          uploaded = () => resolve({ id: name, name, path: `up/${name}` } as NaraSerializedAttachment);
        }),
    );
    render();
    await act(async () => composer.addPickedFiles([file('first.txt')]));
    await act(async () => {
      composer.addPickedFiles([file('second.txt')]);
      uploaded();
    });
    expect(composer.items.map(({ name, status }) => [name, status])).toEqual([
      ['first.txt', 'ready'],
      ['second.txt', 'ready'],
    ]);
  });

  it('removes a file that stopped being readable before its upload', async () => {
    upload.mockRejectedValue(unreadableFileError('NOT_READABLE_ERROR'));
    render();
    await act(async () => composer.addPickedFiles([file('edited.txt')]));
    expect(composer.items).toEqual([]);
    expect(composer.notice).toBeNull();
    expect(host.textContent).toContain('Can’t read edited.txt');
    expect(host.textContent).toContain('moved, changed or deleted');
  });
});

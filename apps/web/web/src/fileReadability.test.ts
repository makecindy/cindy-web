import { describe, expect, it, vi } from 'vitest';
import {
  describeUnreadableFile,
  hostBrowserName,
  probeFile,
  splitReadableFiles,
  unreadableFileCode,
  unreadableFileError,
} from './fileReadability';

const refusing = (name: string, errorName: string) => {
  const file = new File(['x'], name);
  file.slice = () =>
    ({ arrayBuffer: () => Promise.reject(new DOMException(`/Users/a/${name}`, errorName)) }) as unknown as Blob;
  return file;
};

describe('file readability', () => {
  it('reads one byte and names only the refusals a file can give', async () => {
    const file = new File(['hello'], 'ok.txt');
    const slice = vi.spyOn(file, 'slice');
    expect(await probeFile(file)).toBeNull();
    expect(slice).toHaveBeenCalledWith(0, 1);
    expect(await probeFile(refusing('a', 'NotReadableError'))).toBe('NOT_READABLE_ERROR');
    expect(await probeFile(refusing('a', 'SecurityError'))).toBe('SECURITY_ERROR');
    expect(await probeFile(refusing('a', 'NotFoundError'))).toBe('NOT_FOUND_ERROR');
    expect(await probeFile(refusing('a', 'AbortError'))).toBeNull();
    const empty = new File([], 'empty.txt');
    const read = vi.spyOn(empty, 'slice');
    expect(await probeFile(empty)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps the readable files of a batch in order and tells refused from missing', async () => {
    const a = new File(['a'], 'a.txt');
    const b = new File(['b'], 'b.txt');
    const { readable, unreadable } = await splitReadableFiles([
      a,
      refusing('mail.pdf', 'NotReadableError'),
      b,
      refusing('folder', 'NotFoundError'),
    ], 20);
    expect(readable).toEqual([a, b]);
    expect(unreadable).toEqual([
      { name: 'mail.pdf', reason: 'denied' },
      { name: 'folder', reason: 'gone' },
    ]);
  });

  it('lets a file through that is too slow to check', async () => {
    const slow = new File(['x'], 'cloud.mov');
    slow.slice = () => ({ arrayBuffer: () => new Promise(() => undefined) }) as unknown as Blob;
    expect(await splitReadableFiles([slow], 20, 5)).toEqual({ readable: [slow], unreadable: [] });
  });

  it('stops reading files once the message is full', async () => {
    const files = Array.from({ length: 30 }, (_, index) => new File(['x'], `${index}.txt`));
    const reads = files.map((file) => vi.spyOn(file, 'slice'));
    const { readable } = await splitReadableFiles([refusing('a', 'NotReadableError'), ...files], 5);
    expect(readable).toEqual(files);
    expect(reads.filter((read) => read.mock.calls.length > 0)).toHaveLength(5);
  });

  it('does not let an empty file use up the last place', async () => {
    const empty = new File([], 'empty.txt');
    expect(await splitReadableFiles([empty, refusing('mail.pdf', 'NotReadableError')], 1)).toEqual({
      readable: [empty],
      unreadable: [{ name: 'mail.pdf', reason: 'denied' }],
    });
  });

  it('calls a file refused unless it could be read before', async () => {
    const file = new File(['x'], 'a.txt');
    expect(describeUnreadableFile(file, 'NOT_READABLE_ERROR').reason).toBe('denied');
    await probeFile(file);
    expect(describeUnreadableFile(file, 'NOT_READABLE_ERROR').reason).toBe('gone');
  });

  it('recognises a refusal that arrives from another tab as a plain coded error', () => {
    const error = unreadableFileError('NOT_READABLE_ERROR');
    expect(unreadableFileCode(error)).toBe('NOT_READABLE_ERROR');
    expect(error.message).toBe('NOT_READABLE_ERROR');
    expect(unreadableFileCode(new Error('offline'))).toBeNull();
    expect(unreadableFileCode('NotReadableError')).toBeNull();
  });

  it('names the browser as macOS lists it', () => {
    const chromium = 'Mozilla/5.0 (Macintosh) Chrome/159.0.0.0 Safari/537.36';
    const named = (...brands: string[]) =>
      hostBrowserName({
        userAgent: chromium,
        userAgentData: { brands: brands.map((brand) => ({ brand })) },
      });
    expect(named('Not A;Brand', 'Chromium', 'Google Chrome')).toBe('Google Chrome');
    expect(named('Chromium', 'Brave')).toBe('Brave Browser');
    expect(named('Chromium', 'Something Else')).toBeNull();
    expect(hostBrowserName({ userAgent: chromium })).toBe('Google Chrome');
    expect(hostBrowserName({ userAgent: `${chromium} Edg/159.0.0.0` })).toBe('Microsoft Edge');
    expect(hostBrowserName({ userAgent: 'Gecko/20100101 Firefox/150.0' })).toBe('Firefox');
    expect(hostBrowserName({ userAgent: 'AppleWebKit/605 Version/27.0 Safari/605' })).toBe('Safari');
  });
});

import { describe, expect, it } from 'vitest';
import type { RawMessage } from '../types';
import { readMessageAttachments } from './messageAttachments';

const message = (id: string, content: unknown): RawMessage =>
  ({ id, clientId: id, role: 'user', content: JSON.stringify(content) }) as RawMessage;

const read = (...contents: unknown[]) =>
  readMessageAttachments(
    contents.map((content, index) => message(`u${index}`, content)),
    contents.map((_, index) => `u${index}`),
  );

describe('attachments of a sent message', () => {
  it('points at the copies the computer already has', () => {
    const { onDevice, inline, problem } = read({
      text: 'look',
      images: [
        { url: 'cindy-media://blobs/ab/abc.png', originalName: 'shot.png', mimeType: 'image/png', size: 9, sha256: 'abc' },
        { url: 'xdt-image://s1/pasted', originalName: 'pasted', mimeType: 'image/jpeg' },
      ],
      files: [{ name: 'spec.md', path: '/repo/docs/spec.md' }, { name: 'win.pdf', path: 'C:\\docs\\win.pdf' }],
    });
    expect(problem).toBeNull();
    expect(inline).toEqual([]);
    expect(onDevice).toEqual([
      expect.objectContaining({
        category: 'image',
        ext: '.png',
        path: 'cindy-media://blobs/ab/abc.png',
        url: 'cindy-media://blobs/ab/abc.png',
        size: 9,
        sha256: 'abc',
        pathOrigin: 'desktop-host',
      }),
      expect.objectContaining({ category: 'image', ext: '.jpg', mimeType: 'image/jpeg' }),
      expect.objectContaining({ category: 'text', name: 'spec.md', path: '/repo/docs/spec.md' }),
      expect.objectContaining({ category: 'pdf', path: 'C:\\docs\\win.pdf' }),
    ]);
  });

  it('turns an image stored in the message into a file to upload', async () => {
    const { inline, problem } = read([
      { type: 'text', text: 'hi' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: btoa('PNG') } },
    ]);
    expect(problem).toBeNull();
    expect(inline.map(({ name, type, size }) => [name, type, size])).toEqual([['image-1.png', 'image/png', 3]]);
  });

  it.each([
    ['a web image', { images: [{ url: 'https://example.com/a.png' }] }],
    ['a relative path', { files: [{ name: 'a.md', path: 'docs/a.md' }] }],
    ['a file without a path', { files: [{ name: 'a.md' }] }],
    ['a transfer that never arrived', { files: [{ name: 'a.md', path: 'xdt-oss-attach://m/key' }] }],
    ['an image too empty to upload', { images: [{ url: 'data:image/png;base64, ' }] }],
    ['an entry the transcript cannot show', { images: [{ originalName: 'a.png' }] }],
  ])('refuses %s instead of dropping it', (_label, content) => {
    expect(read({ text: 'x', ...content }).problem).toBe('messageTools.attachmentsUnsupported');
  });

  it('does not name an unnamed image after its data', () => {
    const { inline } = read({ text: 'x', images: [{ url: `data:image/png;base64,${btoa('PNG?/a.b')}` }] });
    expect(inline.map((file) => file.name)).toEqual(['image.png']);
  });

  it('does not treat a message it cannot see as one without attachments', () => {
    expect(readMessageAttachments([message('u0', { text: 'x' })], ['u0', 'u1']).problem).not.toBeNull();
  });

  it('collects a batch once per file and refuses more than one message can hold', () => {
    const files = (from: number, count: number) =>
      Array.from({ length: count }, (_, index) => ({ name: `${from + index}.md`, path: `/r/${from + index}.md` }));
    expect(read({ files: files(0, 2) }, { files: files(1, 2) }).onDevice).toHaveLength(3);
    expect(read({ files: files(0, 12) }, { files: files(12, 12) }).problem).toBe('composer.attachErrLimit');
  });
});

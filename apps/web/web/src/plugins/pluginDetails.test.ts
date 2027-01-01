import { describe, expect, it, vi } from 'vitest';
import { findReadmePicture, loadPluginDetails, loadPluginReadme } from './pluginDetails';

vi.mock('../api', () => ({ api: {} }));

const PICTURE = 'data:image/png;base64,AAAA';
const answering = (result: unknown) => ({ locale: 'en', port: { remoteResourceInvoke: vi.fn(async () => ({ effects: [], result })) } });

describe('the introduction of a plugin', () => {
  it.each([
    ['../assets/a%20b.png', PICTURE],
    ['./shot.webp', PICTURE],
    ['shot.webp', PICTURE],
    ['assets/a%20b.png', null],
    ['https://example.com/docs/shot.webp', null],
    ['//example.com/docs/shot.webp', null],
    ['data:image/png;base64,BBBB', null],
    ['%E0%A4%A', null],
  ])('takes %s from the package or not at all', async (src, expected) => {
    const readme = await loadPluginReadme(
      'runner',
      'x',
      answering({ path: 'docs/README.md', markdown: '', images: { 'assets/a b.png': PICTURE, 'docs/shot.webp': PICTURE } }),
    );
    expect(findReadmePicture(readme!, src)).toBe(expected);
  });

  it('takes no address for a picture', async () => {
    const readme = await loadPluginReadme(
      'runner',
      'x',
      answering({ path: 'README.md', markdown: '', images: { 'a.png': 'https://example.com/a.png', 'b.svg': 'data:image/svg+xml,<svg/>' } }),
    );
    expect(readme!.images.size).toBe(0);
  });

  it('tells an unreadable answer from having none', async () => {
    await expect(loadPluginReadme('runner', 'x', answering(null))).resolves.toBeNull();
    await expect(loadPluginReadme('runner', 'x', answering({ markdown: 1 }))).rejects.toThrow();
  });
});

describe('the details of a plugin', () => {
  const read = (data: unknown) =>
    loadPluginDetails('runner', 'x', {
      locale: 'en',
      port: { remoteResourceGet: vi.fn(async () => ({ blocks: data === undefined ? [] : [{ id: 'capabilities', data }] }) as never) },
    });

  it('leaves out what it cannot read', async () => {
    await expect(
      read({ readme: 'yes', tools: [{ name: 'run' }, { description: 'x' }, null], permissions: 'all' }),
    ).resolves.toEqual({ hasReadme: false, hasTaskSettings: false, tools: [{ name: 'run', description: '' }], permissions: [] });
  });

  it('knows when an older computer does not tell', async () => {
    await expect(read(undefined)).resolves.toBeNull();
  });
});

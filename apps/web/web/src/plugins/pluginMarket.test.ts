import { describe, expect, it, vi } from 'vitest';
import { parseMarketEntry, readMarketEntry, readMarketPage, readMarketProblem } from './pluginMarket';

const ITEM = {
  pluginId: 'p1',
  ghostId: 'weather',
  name: 'Weather',
  description: 'Forecasts',
  author: 'Cindy',
  publisherKind: 'official',
  scope: 'public',
  releaseId: 'r1',
  version: '1.0.0',
  publishedAt: '2026-12-18T08:00:00.000Z',
  icon: null,
  installState: 'not-installed',
  sourceType: 'server',
  sourceMarketName: null,
};
const COMMUNITY = { ...ITEM, pluginId: 'p2', publisherKind: 'personal', author: 'Cindy' };

const portOf = (...results: unknown[]) => {
  const remoteResourceInvoke = vi.fn(async () => ({ effects: [], result: results.shift() }));
  return { port: { remoteResourceInvoke } as never, remoteResourceInvoke };
};
const pageOf = (items: unknown[], more: Record<string, unknown> = {}) => ({
  items,
  nextCursor: null,
  counts: null,
  unavailableReason: null,
  customSourceNames: [],
  unavailableCustomSourceNames: [],
  organizationAccessError: null,
  ...more,
});

describe('parseMarketEntry', () => {
  it('tells where an entry comes from by what the market says, not by what the publisher claims', () => {
    expect(parseMarketEntry(ITEM)).toMatchObject({ origins: ['official'], author: 'Cindy', publishedOn: '2026-12-18' });
    expect(parseMarketEntry(COMMUNITY)).toMatchObject({ origins: ['community'], author: null });
    expect(parseMarketEntry({ ...ITEM, publisherKind: null })).toMatchObject({ origins: [], author: null });
    expect(parseMarketEntry({ ...ITEM, scope: 'organization' })).toMatchObject({ origins: ['organization'] });
    expect(parseMarketEntry({ ...COMMUNITY, organizationAdopted: true })?.origins).toEqual(['community', 'organization']);
    // A custom market can write "official" into its entries.
    expect(parseMarketEntry({ ...ITEM, sourceType: 'git-market', sourceMarketName: 'tools' })).toMatchObject({
      origins: ['custom'],
      sourceName: 'tools',
    });
  });

  it('keeps texts from reordering or breaking what stands next to them', () => {
    const entry = parseMarketEntry({ ...ITEM, name: ' \u202Eevil\u0000name ', description: 'a\n\u2066b' });
    expect(entry).toMatchObject({ name: 'evil name', description: 'a b' });
    for (const name of ['\u202E', '\u200B\u2060', '\u200D\uFE0F', '\u3164']) {
      expect(parseMarketEntry({ ...ITEM, name })?.name).toBe('weather');
    }
    expect(parseMarketEntry({ ...ITEM, name: '\u200B👩‍💻 Pairs' })?.name).toBe('👩‍💻 Pairs');
  });

  it('only shows pictures from https addresses that still work', () => {
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    const iconUrl = (icon: unknown) => parseMarketEntry({ ...ITEM, icon })?.iconUrl;
    expect(iconUrl({ url: 'https://cdn.test/a.png', expiresAt })).toBe('https://cdn.test/a.png');
    expect(iconUrl({ url: 'https://cdn.test/a.png', thumbnailUrl: 'https://cdn.test/t.png', expiresAt })).toBe('https://cdn.test/t.png');
    expect(iconUrl({ url: 'https://cdn.test/a.png', expiresAt: '2020-01-01T00:00:00Z' })).toBeNull();
    for (const url of ['http://cdn.test/a.png', 'javascript:alert(1)', 'data:image/svg+xml,x', 'nope']) {
      expect(iconUrl({ url, expiresAt })).toBeNull();
    }
  });

  it('leaves out what cannot be understood', () => {
    expect(parseMarketEntry({ ...ITEM, installState: 'new-state' })).toBeNull();
    expect(parseMarketEntry({ ...ITEM, sourceType: 'ftp' })).toBeNull();
    expect(parseMarketEntry({ ...ITEM, releaseId: undefined })).toBeNull();
  });
});

describe('readMarketPage', () => {
  it('reads on until the chosen publisher has an entry', async () => {
    const { port, remoteResourceInvoke } = portOf(
      pageOf([COMMUNITY], { nextCursor: 'c1', counts: { organization: 2 } }),
      pageOf([ITEM], { nextCursor: 'c2' }),
    );
    const page = await readMarketPage('d', { query: 'x', filter: 'official', cursor: null }, { port });
    expect(page).toMatchObject({ entries: [{ pluginId: 'p1' }], nextCursor: 'c2', hasOrganization: true });
    expect(remoteResourceInvoke).toHaveBeenCalledTimes(2);
    const [, request] = remoteResourceInvoke.mock.calls[1] as unknown as [string, Record<string, unknown>];
    expect(request).toMatchObject({ actionId: 'management:snapshot', input: { read: 'catalog', query: { query: 'x', scope: 'public', cursor: 'c1' } } });
    expect(request).not.toHaveProperty('resourceRef');
  });

  it('asks for popular plugins first and keeps the order the market chose', async () => {
    const queriesOf = async (
      ask: { query: string; filter: 'all' | 'official' | 'custom'; cursor: string | null; sort?: string | null },
      ...answers: unknown[]
    ) => {
      const { port, remoteResourceInvoke } = portOf(...answers);
      const page = await readMarketPage('d', ask, { port });
      const calls = remoteResourceInvoke.mock.calls as unknown as [string, { input: { query: { sort?: string } } }][];
      return { sorts: calls.map(([, { input }]) => input.query.sort), sort: page?.sort };
    };
    const first = { query: '', filter: 'all' as const, cursor: null };
    await expect(queriesOf(first, pageOf([ITEM], { sort: 'trending' }))).resolves.toEqual({ sorts: ['trending'], sort: 'trending' });
    await expect(
      queriesOf({ ...first, filter: 'official' }, pageOf([COMMUNITY], { nextCursor: 'c1', sort: 'updated' }), pageOf([ITEM], { sort: 'updated' })),
    ).resolves.toEqual({ sorts: ['trending', 'updated'], sort: 'updated' });
    await expect(queriesOf(first, pageOf([ITEM]))).resolves.toEqual({ sorts: ['trending'], sort: 'default' });
    await expect(queriesOf({ ...first, cursor: 'c1', sort: 'default' }, pageOf([ITEM]))).resolves.toMatchObject({ sorts: ['default'] });
    await expect(queriesOf(first, pageOf([ITEM], { unavailableReason: 'unavailable' }))).resolves.toMatchObject({ sort: 'trending' });
    await expect(queriesOf({ ...first, query: 'x' }, pageOf([ITEM]))).resolves.toMatchObject({ sorts: [undefined] });
    await expect(queriesOf({ ...first, filter: 'custom' }, pageOf([ITEM]))).resolves.toMatchObject({ sorts: [undefined] });
  });

  it('knows the organization filter is of use even when the computer does not count', async () => {
    const read = (items: unknown[]) => readMarketPage('d', { query: '', filter: 'all', cursor: null }, portOf(pageOf(items)));
    expect((await read([ITEM]))?.hasOrganization).toBeNull();
    expect((await read([ITEM, { ...COMMUNITY, organizationAdopted: true }]))?.hasOrganization).toBe(true);
  });

  it('stops by itself when a long market has no match', async () => {
    const { port, remoteResourceInvoke } = portOf(...Array.from({ length: 9 }, (_, i) => pageOf([COMMUNITY], { nextCursor: `c${i}` })));
    const page = await readMarketPage('d', { query: '', filter: 'official', cursor: null }, { port });
    expect(page).toMatchObject({ entries: [], nextCursor: 'c3' });
    expect(remoteResourceInvoke).toHaveBeenCalledTimes(4);
    await readMarketPage('d', { query: '', filter: 'official', cursor: null }, { port, isWanted: () => false });
    expect(remoteResourceInvoke).toHaveBeenCalledTimes(5);
  });

  it('tells a computer without a market from one whose market is down', async () => {
    const read = (result: unknown) => readMarketPage('d', { query: '', filter: 'all', cursor: null }, portOf(result));
    expect(await read(null)).toBeNull();
    expect(await read(pageOf([], { unavailableReason: 'not-configured' }))).toBeNull();
    expect(await read(pageOf([], { unavailableReason: 'unavailable' }))).toMatchObject({ unavailable: true });
    await expect(read({})).rejects.toThrow();
  });
});

describe('readMarketEntry', () => {
  it('refuses the details of another entry', async () => {
    await expect(readMarketEntry('d', 'p2', portOf(ITEM))).rejects.toThrow();
    await expect(readMarketEntry('d', 'p2', portOf(undefined))).rejects.toThrow();
  });

  it('lists the tools', async () => {
    const manifest = { tools: [{ name: 'forecast', description: 'Get\u202Eit' }, { description: 'nameless' }, null] };
    const entry = await readMarketEntry('d', 'p1', portOf({ ...ITEM, manifest }));
    expect(entry.tools).toEqual([{ name: 'forecast', description: 'Get it' }]);
  });
});

it('understands why a computer refused', () => {
  const refusal = (code: string) =>
    readMarketProblem(Object.assign(new Error(`[IPC_ERROR] [${code}] no`), { code: 'IPC_ERROR', deviceAnswered: true }));
  expect(['NOT_FOUND', 'UNSUPPORTED_CAPABILITY', 'INVALID_PARAMS', 'PLUGIN_LIST_CHANGED', 'PRECONDITION_FAILED'].map(refusal)).toEqual([
    'missing',
    'none',
    'outdated',
    'moved',
    'failed',
  ]);
});

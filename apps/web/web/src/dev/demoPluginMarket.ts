export const DEMO_PUBLIC_PLUGIN_ID = 'cdiagramkit00000000000001';
export const DEMO_ORGANIZATION_PLUGIN_ID = 'cstudioassets000000000001';
const PAGE_SIZE = 6;

const entry = (
  id: string,
  name: string,
  description: string,
  from: Record<string, unknown>,
  tools: { name: string; description: string }[] = [],
  permissions: Record<string, unknown>[] = [],
) => ({
  item: {
    pluginId: `market-${id}`,
    ghostId: id,
    namespace: null,
    name,
    description,
    author: 'Cindy',
    publisherKind: 'official',
    scope: 'public',
    organizationId: null,
    defaultInstall: false,
    releaseId: `rel-${id}-1`,
    version: '1.0.0',
    publishedAt: '2026-12-18T08:00:00.000Z',
    icon: null,
    installState: 'not-installed',
    enabled: null,
    sourceType: 'server',
    sourceMarketName: null,
    ...from,
  } as Record<string, unknown>,
  tools,
  permissions,
});

const COMMUNITY = { publisherKind: 'personal', author: 'Robin Park' };
const ORGANIZATION = { publisherKind: null, scope: 'organization', organizationId: 'org-studio', namespace: 'studio', author: 'Studio' };
const CUSTOM = {
  publisherKind: null,
  scope: 'personal',
  sourceType: 'git-market',
  sourceMarketName: 'studio-tools',
  author: null,
  sourceIdentity: { kind: 'git', repository: 'https://git.example.com/studio/tools', ref: 'main', sourceId: 'src-studio' },
};

const ENTRIES = [
  entry('cindy-weather', 'Weather', 'Forecasts for planning site visits and trips.', {}, [
    { name: 'forecast', description: 'Get the forecast for a place and a day.' },
    { name: 'warnings', description: 'List official weather warnings for a region.' },
  ], [
    { key: 'network:host:api.weather.example', kind: 'network', labelKey: 'networkHost', labelArgs: { host: 'api.weather.example' } },
    { key: 'notify', kind: 'notify', labelKey: 'notify', detailKey: 'notifyDetail' },
  ]),
  entry('cindy-calendar', 'Calendar', 'Find free slots and prepare invitations.', {}, [
    { name: 'find_slots', description: 'Find times that suit everybody.' },
  ]),
  entry('release-notes', 'Release Notes', 'Writes release notes from merged pull requests.', COMMUNITY, [
    { name: 'collect_changes', description: 'Collect merged pull requests since a tag.' },
    { name: 'draft_notes', description: 'Draft notes in the style of earlier releases.' },
  ], [
    { key: 'node:execute', kind: 'node', labelKey: 'nodeRuntime', detailKey: 'nodeRuntimeDetail' },
    { key: 'network:host:api.github.com', kind: 'network', labelKey: 'networkHost', labelArgs: { host: 'api.github.com' } },
  ]),
  entry('diagram-kit', 'Diagram Kit', 'Turns descriptions into flow charts and sequence diagrams.', { ...COMMUNITY, pluginId: DEMO_PUBLIC_PLUGIN_ID }),
  entry('log-lens', 'Log Lens', 'Groups log lines and points out what is new since the last deploy.', COMMUNITY),
  entry('query-coach', 'Query Coach', 'Explains slow database queries and suggests indexes.', { ...COMMUNITY, organizationAdopted: true }),
  entry('studio-style', 'Studio Style Guide', 'Checks copy against the house style.', ORGANIZATION),
  entry('studio-assets', 'Asset Library', 'Finds approved images and logos.', { ...ORGANIZATION, pluginId: DEMO_ORGANIZATION_PLUGIN_ID }),
  entry('render-queue', 'Render Queue', 'Starts and watches renders on the studio farm.', CUSTOM),
  entry('scene-check', 'Scene Check', 'Looks for missing textures before a render.', { ...CUSTOM, installState: 'conflict' }),
];

/** What the market of a computer answers. */
export function createDemoPluginMarket(installed: (deviceId: string) => Record<string, unknown>[]) {
  const listFor = (deviceId: string) => {
    const known = installed(deviceId);
    return [...known, ...ENTRIES.map(({ item }) => item).filter(({ pluginId }) => !known.some((item) => item.pluginId === pluginId))];
  };
  return {
    /** What a computer asks before it installs an entry. */
    offer(deviceId: string, pluginId: unknown) {
      const found = ENTRIES.find(({ item }) => item.pluginId === pluginId);
      if (!found || !listFor(deviceId).includes(found.item) || found.item.installState !== 'not-installed') return undefined;
      const { item, permissions } = found;
      const isCustom = item.sourceType !== 'server';
      return {
        item,
        consent: {
          initiator: 'user',
          origin: isCustom ? 'custom-market' : 'market',
          ...(isCustom ? { originLabel: item.sourceMarketName, originSource: item.sourceIdentity } : {}),
          facts: { kind: 'install', ghostId: item.ghostId, name: item.name, version: item.version, permissions },
        },
      };
    },
    query(deviceId: string, input: Record<string, unknown>) {
      const query = String(input.query ?? '').toLowerCase();
      const scope = input.scope ?? 'all';
      const found = listFor(deviceId).filter((item) => `${item.name} ${item.description} ${item.ghostId}`.toLowerCase().includes(query));
      const scopeOf = (item: Record<string, unknown>) => (item.sourceType === 'server' ? item.scope : 'custom');
      const items = found.filter(
        (item) => scope === 'all' || scopeOf(item) === scope || (scope === 'organization' && item.organizationAdopted),
      );
      const offset = Number(input.cursor ?? 0);
      const count = (name: string) => found.filter((item) => scopeOf(item) === name).length;
      return {
        items: items.slice(offset, offset + PAGE_SIZE),
        nextCursor: items.length > offset + PAGE_SIZE ? String(offset + PAGE_SIZE) : null,
        counts: input.cursor
          ? null
          : {
              all: found.length,
              public: count('public'),
              organization: count('organization'),
              organizationAdopted: found.filter((item) => item.organizationAdopted).length,
              personal: 0,
              custom: count('custom'),
            },
        ...(typeof input.sort === 'string' ? { sort: input.sort } : {}),
        unavailableReason: null,
        customSourceNames: ['studio-tools'],
        unavailableCustomSourceNames: [],
        organizationAccessError: null,
      };
    },
    detail(deviceId: string, pluginId: unknown) {
      const item = listFor(deviceId).find((known) => known.pluginId === pluginId);
      const tools = ENTRIES.find((known) => known.item.pluginId === pluginId)?.tools;
      return (
        item && {
          ...item,
          manifest: { schemaVersion: 3, id: item.ghostId, name: item.name, version: item.version, ...(tools ? { tools } : {}) },
        }
      );
    },
  };
}

import { readHostErrorCode } from '../net/channelErrors';
import { asRecord } from '../record';
import { invokePluginAction, type PluginApiPort } from './pluginClient';
import { parsePluginSource, type PluginSourceIdentity } from './pluginConsent';

export const MARKET_QUERY_MAX = 100;
const PAGE_SIZE = 30;
const PUBLIC_PAGE_SIZE = 100;
/** Pages without a match for the filter that are read before the user has to ask for more. */
const MAX_PAGES = 4;

export type MarketFilter = 'all' | MarketOrigin;
export type MarketOrigin = 'official' | 'community' | 'organization' | 'custom';

/** A plugin that the market of a computer offers. */
export interface MarketEntry {
  pluginId: string;
  manifestId: string;
  namespace?: string | null;
  name: string;
  description: string;
  /** Only when the market vouches for it. */
  author: string | null;
  version: string;
  releaseId: string;
  /** `YYYY-MM-DD` */
  publishedOn: string | null;
  iconUrl: string | null;
  /** Who publishes it, and `organization` too when the user's organization recommends it. */
  origins: MarketOrigin[];
  sourceType: 'server' | 'git-market' | 'local-market';
  sourceName: string | null;
  source: PluginSourceIdentity | null;
  state: 'not-installed' | 'installed' | 'update-available' | 'conflict';
}

export interface MarketEntryDetail extends MarketEntry {
  tools: { name: string; description: string }[];
}

export interface MarketPage {
  entries: MarketEntry[];
  nextCursor: string | null;
  /** The order the next page has to ask for, which the market may have changed. */
  sort: string | null;
  /** The market itself could not be read; what is there comes from elsewhere. */
  unavailable: boolean;
  organizationUnavailable: boolean;
  unavailableSources: string[];
  hasCustomSources: boolean;
  /** Null when it cannot be told. */
  hasOrganization: boolean | null;
}

type Options = { locale?: string; port?: Pick<PluginApiPort, 'remoteResourceInvoke'> };

/** Publishers choose these texts, so they must not be able to reorder or hide what stands next to them. */
export function marketText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  const shown = value
    .replace(/[\p{Cc}\p{Bidi_Control}\u200b\u2060\ufeff]+/gu, ' ')
    .trim()
    .slice(0, max);
  return /[^\p{Default_Ignorable_Code_Point}\p{M}\s]/u.test(shown) ? shown : '';
}
const names = (value: unknown): string[] =>
  Array.isArray(value) ? value.map((name) => marketText(name, 128)).filter(Boolean) : [];

function readIconUrl(raw: unknown): string | null {
  const icon = asRecord(raw);
  const url = icon?.thumbnailUrl ?? icon?.url;
  if (typeof url !== 'string' || typeof icon?.expiresAt !== 'string' || !(Date.parse(icon.expiresAt) > Date.now())) return null;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

const SOURCE_TYPES = ['server', 'git-market', 'local-market'] as const;
const STATES = ['not-installed', 'installed', 'update-available', 'conflict'] as const;

export function parseMarketEntry(raw: unknown): MarketEntry | null {
  const item = asRecord(raw);
  const sourceType = SOURCE_TYPES.find((type) => type === item?.sourceType);
  const state = STATES.find((known) => known === item?.installState);
  const { pluginId, ghostId: manifestId, releaseId, version } = item ?? {};
  if (!item || !sourceType || !state) return null;
  if (typeof pluginId !== 'string' || !pluginId || typeof manifestId !== 'string' || !manifestId) return null;
  if (typeof releaseId !== 'string' || typeof version !== 'string') return null;
  const isPublic = sourceType === 'server' && item.scope === 'public';
  const publisher: MarketOrigin | null =
    sourceType !== 'server'
      ? 'custom'
      : item.scope === 'organization'
        ? 'organization'
        : isPublic && item.publisherKind === 'official'
          ? 'official'
          : isPublic && item.publisherKind === 'personal'
            ? 'community'
            : null;
  const isAdopted = item.organizationAdopted === true && publisher !== 'organization';
  const publishedAt = typeof item.publishedAt === 'string' ? Date.parse(item.publishedAt) : NaN;
  return {
    pluginId,
    manifestId,
    ...(item.namespace === null || typeof item.namespace === 'string' ? { namespace: item.namespace } : {}),
    name: marketText(item.name, 128) || manifestId,
    description: marketText(item.description, 2_000),
    author: isPublic && publisher !== 'official' ? null : marketText(item.author, 128) || null,
    version,
    releaseId,
    publishedOn: Number.isNaN(publishedAt) ? null : new Date(publishedAt).toISOString().slice(0, 10),
    iconUrl: readIconUrl(item.icon),
    origins: [publisher, isAdopted ? ('organization' as const) : null].filter((origin) => origin !== null),
    sourceType,
    sourceName: marketText(item.sourceMarketName, 128) || null,
    source: parsePluginSource(item.sourceIdentity),
    state,
  };
}

/** Null when the computer has no market. */
export async function readMarketPage(
  deviceId: string,
  { query, filter, cursor, sort = null }: { query: string; filter: MarketFilter; cursor: string | null; sort?: string | null },
  opts?: Options & { isWanted?: () => boolean },
): Promise<MarketPage | null> {
  // The market does not tell official and community plugins apart when asked for a scope.
  const isPublisher = filter === 'official' || filter === 'community';
  const page: MarketPage = {
    entries: [],
    nextCursor: cursor,
    sort,
    unavailable: false,
    organizationUnavailable: false,
    unavailableSources: [],
    hasCustomSources: false,
    hasOrganization: null,
  };
  for (let read = 0; read < MAX_PAGES; read += 1) {
    const { nextCursor } = page;
    const order = query || filter === 'custom' ? null : nextCursor ? page.sort : 'trending';
    const result = await invokePluginAction(
      deviceId,
      null,
      'management:snapshot',
      {
        read: 'catalog',
        query: {
          ...(query ? { query } : {}),
          scope: isPublisher ? 'public' : filter,
          limit: isPublisher ? PUBLIC_PAGE_SIZE : PAGE_SIZE,
          ...(nextCursor ? { cursor: nextCursor } : {}),
          ...(order ? { sort: order } : {}),
        },
      },
      opts,
    );
    if (result === null) return null;
    const raw = asRecord(result);
    if (!Array.isArray(raw?.items)) throw new Error('PLUGIN_MARKET_INVALID_RESPONSE');
    if (raw.unavailableReason === 'not-configured' || raw.unavailableReason === 'UNSUPPORTED_CAPABILITY') return null;
    page.entries.push(
      ...raw.items
        .map(parseMarketEntry)
        .filter((entry) => entry !== null)
        .filter((entry) => !isPublisher || entry.origins.includes(filter as MarketOrigin)),
    );
    page.unavailable ||= typeof raw.unavailableReason === 'string';
    page.organizationUnavailable ||= typeof raw.organizationAccessError === 'string';
    page.unavailableSources = [...new Set([...page.unavailableSources, ...names(raw.unavailableCustomSourceNames)])];
    page.hasCustomSources ||= names(raw.customSourceNames).length > 0;
    const counts = asRecord(raw.counts);
    if (counts) page.hasOrganization = Number(counts.organization) + Number(counts.organizationAdopted ?? 0) > 0;
    page.sort = typeof raw.sort === 'string' ? raw.sort : raw.unavailableReason ? order : 'default';
    page.nextCursor = typeof raw.nextCursor === 'string' && raw.nextCursor ? raw.nextCursor : null;
    if (page.entries.length > 0 || !page.nextCursor || opts?.isWanted?.() === false) break;
  }
  if (page.entries.some(({ origins }) => origins.includes('organization'))) page.hasOrganization = true;
  return page;
}

export async function readMarketEntry(deviceId: string, pluginId: string, opts?: Options): Promise<MarketEntryDetail> {
  const raw = asRecord(await invokePluginAction(deviceId, null, 'management:market-detail', { pluginId }, opts));
  const entry = parseMarketEntry(raw);
  if (entry?.pluginId !== pluginId) throw new Error('PLUGIN_MARKET_INVALID_RESPONSE');
  const tools: unknown = asRecord(raw?.manifest)?.tools;
  return {
    ...entry,
    tools: (Array.isArray(tools) ? tools : []).slice(0, 200).flatMap((item) => {
      const tool = asRecord(item);
      const name = marketText(tool?.name, 128);
      return name ? [{ name, description: marketText(tool?.description, 1_024) }] : [];
    }),
  };
}

export type MarketProblem = 'missing' | 'none' | 'outdated' | 'moved' | 'failed';

export function readMarketProblem(error: unknown): MarketProblem {
  switch (readHostErrorCode(error)) {
    case 'NOT_FOUND':
      return 'missing';
    case 'UNSUPPORTED_CAPABILITY':
      return 'none';
    // An older computer does not know this kind of question.
    case 'INVALID_PARAMS':
      return 'outdated';
    case 'PLUGIN_LIST_CHANGED':
      return 'moved';
    default:
      return 'failed';
  }
}

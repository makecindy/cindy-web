import {
  PLUGIN_COLLECTION,
  PLUGIN_PAGE_MAX_BUNDLE_BYTES,
  PLUGIN_PAGE_PRIMITIVE,
  REMOTE_RESOURCE_PROTOCOL_VERSION,
  isPluginPageSurface,
  parsePluginAccountReconnect,
  parsePluginUsageSummary,
  resolveRemoteText,
  type PluginAccountReconnect,
  type PluginPageAsset,
  type PluginPageDocument,
  type PluginPageFile,
  type PluginPageSurface,
  type RemoteCollectionItem,
  type RemoteResourceAvatar,
  type RemoteResourceClientDescriptor,
} from '@cindy/device-link';
import { api } from '../api';
import { parseComposerPlugins, type ComposerPlugin } from '../pluginCommands';
import { parsePluginSource, type PluginUpdate } from './pluginConsent';
import { base64ToUint8Array, uint8ArrayToBase64 } from '../net/browserCrypto';
import {
  isDeviceMissingChannelError,
  isTransportOrAccessRefusalError,
  readHostErrorCode,
} from '../net/channelErrors';

export type NaraPluginPageSurface = PluginPageSurface | 'taskView';

export type PluginApproval =
  | { state: 'approved'; revision: string }
  | { state: 'legacy-unapproved' }
  | { state: 'invalid'; fingerprint?: string }
  | { state: 'unknown' };

export interface NaraInstalledPlugin {
  id: string;
  manifestId: string;
  /** The organization it belongs to; undefined when the computer does not tell. */
  namespace?: string | null;
  name: string;
  description: string;
  version: string;
  author: string | null;
  enabled: boolean;
  approval: PluginApproval;
  approvalToken: string;
  iconDataUrl: string | null;
  avatar: RemoteResourceAvatar | null;
  statusLabel: string | null;
  statusTone: string | null;
  badges: Array<{ label: string | null; accessibilityLabel: string; tone: string | null }>;
  hasSettingsHtml: boolean;
  hasSettingsPage: boolean;
  hasMobileSettingsPage: boolean;
  surfaces: NaraPluginPageSurface[];
  canToggle: boolean;
  builtin: boolean;
  /** The newer release its market offers. */
  update: PluginUpdate | null;
  /** Where its account may have to be reconnected: in the plugin itself, or in the one that lends it. */
  accountReconnect?: PluginAccountReconnect;
  revision: string;
  sourceConflict: boolean;
  /** Set when the plugin is enabled and has a `$` command. */
  composer: ComposerPlugin | null;
}

export interface RunnerPluginCatalogState {
  status: 'supported' | 'unsupported' | 'error';
  supportsSettingsWebview: boolean;
  supportsPages: boolean;
  /** The computer can ask about the pages of a plugin when it updates it. */
  pageConsent?: boolean;
  /** The computer offers plugins to install. */
  hasMarket?: boolean;
  partial: boolean;
  listAvailable: boolean;
  snapshotAvailable: boolean;
  listTransientError?: boolean;
  snapshotTransientError?: boolean;
  plugins: NaraInstalledPlugin[];
  errorCode?: string;
}

export interface PluginApiPort {
  remoteResourceList: typeof api.remoteResourceList;
  remoteResourceGet: typeof api.remoteResourceGet;
  remoteResourceInvoke: typeof api.remoteResourceInvoke;
}

export function createPluginClientDescriptor(locale?: string): RemoteResourceClientDescriptor {
  return {
    protocolVersion: REMOTE_RESOURCE_PROTOCOL_VERSION,
    primitives: [PLUGIN_PAGE_PRIMITIVE, 'status', 'markdown', 'action', 'form', 'list'],
    ...(locale ? { locale } : {}),
  };
}

export function pluginApprovalToken(approval: PluginApproval): string {
  if (approval.state === 'approved') return `approved:${approval.revision}`;
  if (approval.state === 'invalid' && approval.fingerprint) {
    return `invalid:${approval.fingerprint}`;
  }
  return approval.state;
}

function readPluginErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (
    error &&
    typeof error === 'object' &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    return (error as { message: string }).message;
  }
  return String(error ?? '');
}

export function isRemotePluginsUnsupportedError(error: unknown): boolean {
  if (isTransportOrAccessRefusalError(error)) return false;
  if (isDeviceMissingChannelError(error)) return true;
  const code = readHostErrorCode(error) ?? '';
  const msg = readPluginErrorMessage(error);
  return (
    code === 'UNSUPPORTED_CAPABILITY' ||
    code === 'METHOD_NOT_FOUND' ||
    code === 'COLLECTION_NOT_FOUND' ||
    /UNSUPPORTED_CAPABILITY|METHOD_NOT_FOUND|No handler|not supported|unsupported|unknown channel|COLLECTION_NOT_FOUND|Unknown collection/i.test(
      msg,
    )
  );
}

export function isRemotePluginActionUnsupportedError(error: unknown): boolean {
  if (isTransportOrAccessRefusalError(error)) return false;
  if (isRemotePluginsUnsupportedError(error)) return true;
  const code = readHostErrorCode(error) ?? '';
  const msg = readPluginErrorMessage(error);
  return (
    code === 'ACTION_NOT_FOUND' ||
    code === 'UNSUPPORTED_ACTION' ||
    /ACTION_NOT_FOUND|UNSUPPORTED_ACTION/i.test(msg)
  );
}

export function pluginErrorCode(error: unknown): string {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code !== 'IPC_ERROR'
  ) {
    return error.code;
  }
  const msg = error instanceof Error ? error.message : String(error ?? '');
  const bracketed = /^(?:Error invoking remote method '[^']+': Error: )?\[([A-Z0-9_]+)\]/.exec(msg);
  if (bracketed?.[1]) return bracketed[1];
  return msg.trim() || 'PLUGIN_REQUEST_FAILED';
}

export function isPluginLeaseInvalidatedError(error: unknown): boolean {
  const code = pluginErrorCode(error);
  if (
    code === 'NOT_FOUND' ||
    code === 'PLUGIN_PAGE_CLOSED' ||
    code === 'PLUGIN_PAGE_EXPIRED' ||
    code === 'PLUGIN_PAGE_UNAVAILABLE' ||
    code === 'PLUGIN_SETTINGS_UNAVAILABLE' ||
    code === 'OAUTH_BRIDGE_UNAVAILABLE'
  ) {
    return true;
  }
  const msg = error instanceof Error ? error.message : String(error ?? '');
  return /no longer available|PLUGIN_PAGE_CLOSED|PLUGIN_PAGE_EXPIRED|PLUGIN_SETTINGS_UNAVAILABLE|OAUTH_BRIDGE_UNAVAILABLE/i.test(
    msg,
  );
}

export function isModelPickerResultRejected(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  const rec = raw as Record<string, unknown>;
  return rec.handled === true && rec.accepted === false;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parseApproval(raw: unknown): PluginApproval {
  const rec = asRecord(raw);
  if (rec?.state === 'approved' && typeof rec.revision === 'string' && rec.revision.trim()) {
    return { state: 'approved', revision: rec.revision.trim() };
  }
  if (rec?.state === 'invalid') {
    const fp = typeof rec.fingerprint === 'string' && rec.fingerprint.trim() ? rec.fingerprint.trim() : undefined;
    return fp ? { state: 'invalid', fingerprint: fp } : { state: 'invalid' };
  }
  return { state: 'legacy-unapproved' };
}

interface ParsedSnapshotGhost {
  id: string;
  manifestId: string;
  namespace?: string | null;
  name: string;
  description: string;
  version: string;
  author: string | null;
  enabled: boolean;
  approval: PluginApproval;
  iconDataUrl: string | null;
  hasSettingsHtml: boolean;
  builtin: boolean;
  update: PluginUpdate | null;
  accountReconnect?: PluginAccountReconnect;
  composer: ComposerPlugin | null;
}

interface ParsedManagementSnapshot {
  settingsPage: boolean;
  pageConsent: boolean;
  hasMarket: boolean;
  ghosts: ParsedSnapshotGhost[];
}

const SOURCE_TYPES = ['server', 'git-market', 'local-market'] as const;

const readNamespace = (value: unknown): string | null | undefined =>
  value === null || typeof value === 'string' ? value : undefined;

/** A plugin of the same name can come from another organization. */
export function isPluginOfMarket(
  { id, manifestId, namespace }: Pick<NaraInstalledPlugin, 'id' | 'manifestId' | 'namespace'>,
  item: { manifestId: unknown; namespace?: unknown },
): boolean {
  if (item.manifestId !== manifestId) return false;
  return item.namespace !== undefined && namespace !== undefined
    ? item.namespace === namespace
    : !item.namespace && id === manifestId;
}

function findUpdate(items: unknown, plugin: Pick<NaraInstalledPlugin, 'id' | 'manifestId' | 'namespace'>): PluginUpdate | null {
  if (!Array.isArray(items)) return null;
  for (const raw of items) {
    const item = asRecord(raw);
    if (item?.installState !== 'update-available') continue;
    if (!isPluginOfMarket(plugin, { manifestId: item.ghostId, namespace: item.namespace })) continue;
    const sourceType = SOURCE_TYPES.find((type) => type === item.sourceType);
    const { pluginId, releaseId, version } = item;
    if (!sourceType) continue;
    if (typeof pluginId !== 'string' || typeof releaseId !== 'string' || typeof version !== 'string') continue;
    return { pluginId, releaseId, version, manifestId: plugin.manifestId, sourceType, source: parsePluginSource(item.sourceIdentity) };
  }
  return null;
}

function parseManagementSnapshot(raw: unknown): ParsedManagementSnapshot | null {
  const root = asRecord(raw);
  if (!root || root.version !== 1 || !Array.isArray(root.ghosts)) return null;
  const market = asRecord(root.market);
  const ghosts: ParsedSnapshotGhost[] = [];
  for (const item of root.ghosts) {
    const rec = asRecord(item);
    const manifest = asRecord(rec?.manifest);
    if (!rec || !manifest) continue;
    const id = typeof rec.instanceKey === 'string' && rec.instanceKey.trim() ? rec.instanceKey.trim() : '';
    const manifestId = typeof manifest.id === 'string' && manifest.id.trim() ? manifest.id.trim() : id;
    if (!id || !manifestId) continue;
    const name =
      typeof manifest.name === 'string' && manifest.name.trim() ? manifest.name.trim() : manifestId;
    const description = typeof manifest.description === 'string' ? manifest.description.trim() : '';
    const version = typeof manifest.version === 'string' ? manifest.version.trim() : '';
    const author =
      typeof manifest.author === 'string' && manifest.author.trim() ? manifest.author.trim() : null;
    const hasSettingsHtml =
      typeof manifest.settingsHtml === 'string' && manifest.settingsHtml.trim().length > 0;
    const iconDataUrl =
      typeof rec.iconDataUrl === 'string' && rec.iconDataUrl.startsWith('data:image/')
        ? rec.iconDataUrl
        : null;
    const namespace = readNamespace(rec.namespace);
    ghosts.push({
      id,
      manifestId,
      namespace,
      name,
      description,
      version,
      author,
      enabled: rec.enabled === true,
      approval: parseApproval(rec.approval),
      iconDataUrl,
      hasSettingsHtml,
      builtin: rec.builtin === true,
      update: findUpdate(market?.items, { id, manifestId, namespace }),
      accountReconnect: parsePluginAccountReconnect(rec.accountReconnect),
      composer: parseComposerPlugins([rec])[0] ?? null,
    });
  }
  return {
    settingsPage: root.settingsPage === true,
    pageConsent: root.uiCapabilityApproval === true,
    hasMarket: market !== null && market.unavailableReason !== 'UNSUPPORTED_CAPABILITY' && market.unavailableReason !== 'not-configured',
    ghosts,
  };
}

function extractSurfacesFromItem(item: RemoteCollectionItem | undefined): NaraPluginPageSurface[] {
  if (!item?.actions) return [];
  const surfaces: NaraPluginPageSurface[] = [];
  for (const action of item.actions) {
    if (action.disabled) continue;
    if (action.id === 'open:mainView' && !surfaces.includes('mainView')) surfaces.push('mainView');
    if (action.id === 'open:panel' && !surfaces.includes('panel')) surfaces.push('panel');
    if (action.id === 'open:taskView' && !surfaces.includes('taskView')) surfaces.push('taskView');
  }
  return surfaces;
}

function itemHasMobileSettingsAction(item: RemoteCollectionItem | undefined): boolean {
  if (!item?.actions) return false;
  return item.actions.some((action) => action.id === 'open:settings' && !action.disabled);
}

function itemEnabledFromActions(item: RemoteCollectionItem | undefined): boolean | null {
  if (!item?.actions) return null;
  const hasDisable = item.actions.some((a) => a.id === 'disable');
  const hasEnable = item.actions.some((a) => a.id === 'enable');
  if (hasDisable && !hasEnable) return true;
  if (hasEnable && !hasDisable) return false;
  if (item.actions.some((a) => a.id === 'disable' && !a.disabled)) return true;
  if (item.actions.some((a) => a.id === 'enable' && !a.disabled)) return false;
  return null;
}

export async function listRunnerPlugins(
  deviceId: string,
  opts?: { locale?: string; port?: PluginApiPort },
): Promise<RunnerPluginCatalogState> {
  const port = opts?.port ?? api;
  const client = createPluginClientDescriptor(opts?.locale);

  const [listOutcome, snapshotOutcome] = await Promise.allSettled([
    port.remoteResourceList(deviceId, { client, collectionId: PLUGIN_COLLECTION }),
    port.remoteResourceInvoke(deviceId, {
      client,
      collectionId: PLUGIN_COLLECTION,
      actionId: 'management:snapshot',
      input: { read: 'installed' },
    }),
  ]);

  const listItems =
    listOutcome.status === 'fulfilled' && Array.isArray(listOutcome.value?.items)
      ? listOutcome.value.items
      : null;
  const snapshot =
    snapshotOutcome.status === 'fulfilled'
      ? parseManagementSnapshot(snapshotOutcome.value?.result)
      : null;

  const listErr = listOutcome.status === 'rejected' ? listOutcome.reason : null;
  const snapErr = snapshotOutcome.status === 'rejected' ? snapshotOutcome.reason : null;

  const listUnsupported = listErr !== null && isRemotePluginsUnsupportedError(listErr);
  const snapUnsupported = snapErr !== null && isRemotePluginActionUnsupportedError(snapErr);

  if (!listItems && !snapshot) {
    if (listUnsupported && (snapErr === null || snapUnsupported)) {
      return {
        status: 'unsupported',
        supportsSettingsWebview: false,
        supportsPages: false,
        partial: false,
        listAvailable: false,
        snapshotAvailable: false,
        plugins: [],
      };
    }
    return {
      status: 'error',
      supportsSettingsWebview: false,
      supportsPages: false,
      partial: false,
      listAvailable: false,
      snapshotAvailable: false,
      plugins: [],
      errorCode: pluginErrorCode(listErr ?? snapErr),
    };
  }

  const itemById = new Map<string, RemoteCollectionItem>();
  for (const item of listItems ?? []) {
    itemById.set(item.ref.id, item);
  }
  const ghostById = new Map<string, ParsedSnapshotGhost>();
  for (const ghost of snapshot?.ghosts ?? []) {
    ghostById.set(ghost.id, ghost);
  }

  const orderedIds: string[] = [];
  for (const item of listItems ?? []) {
    if (!orderedIds.includes(item.ref.id)) orderedIds.push(item.ref.id);
  }
  for (const ghost of snapshot?.ghosts ?? []) {
    if (!orderedIds.includes(ghost.id)) orderedIds.push(ghost.id);
  }

  const supportsSettingsWebview = snapshot?.settingsPage === true;
  let supportsPages = false;
  const plugins: NaraInstalledPlugin[] = [];

  for (const id of orderedIds) {
    const item = itemById.get(id);
    const ghost = ghostById.get(id);
    const surfaces = extractSurfacesFromItem(item);
    if (surfaces.length > 0) supportsPages = true;

    const listEnabled = itemEnabledFromActions(item);
    const enabled = ghost ? ghost.enabled : (listEnabled ?? true);
    const sourceConflict =
      Boolean(ghost && item && listEnabled !== null && listEnabled !== ghost.enabled) ||
      Boolean(listItems && snapshot && (!item || !ghost));

    const approval: PluginApproval = ghost ? ghost.approval : { state: 'unknown' };
    const name =
      (item ? resolveRemoteText(item.display.title, opts?.locale) : '') ||
      ghost?.name ||
      id;
    const description =
      ghost?.description ||
      (item?.display.subtitle ? resolveRemoteText(item.display.subtitle, opts?.locale) : '') ||
      (item?.display.preview ? resolveRemoteText(item.display.preview, opts?.locale) : '');
    const statusLabel = item?.display.status
      ? resolveRemoteText(item.display.status.label, opts?.locale) || null
      : null;
    const statusTone = item?.display.status?.tone ?? null;
    const badges = (item?.display.badges ?? []).map((badge) => ({
      label: badge.label ? resolveRemoteText(badge.label, opts?.locale) || null : null,
      accessibilityLabel: resolveRemoteText(badge.accessibilityLabel, opts?.locale),
      tone: badge.tone ?? null,
    }));
    const avatar = item?.display.avatar ?? null;
    const iconDataUrl =
      ghost?.iconDataUrl ??
      ((avatar?.kind === 'asset' || avatar?.kind === 'image') &&
      avatar.value.startsWith('data:image/')
        ? avatar.value
        : null);
    const hasSettingsHtml = ghost?.hasSettingsHtml ?? false;
    const hasSettingsPage = supportsSettingsWebview && hasSettingsHtml && enabled;
    const hasMobileSettingsPage = enabled && itemHasMobileSettingsAction(item);
    if (hasMobileSettingsPage) supportsPages = true;
    const expectedToggleAction = enabled ? 'disable' : 'enable';
    const canToggle = Boolean(
      !sourceConflict &&
        item?.actions?.some((a) => a.id === expectedToggleAction && !a.disabled),
    );

    plugins.push({
      id,
      manifestId: ghost?.manifestId ?? id,
      namespace: ghost?.namespace,
      name,
      description,
      version: ghost?.version ?? '',
      author: ghost?.author ?? null,
      enabled,
      approval,
      approvalToken: pluginApprovalToken(approval),
      iconDataUrl,
      avatar,
      statusLabel,
      statusTone,
      badges,
      hasSettingsHtml,
      hasSettingsPage,
      hasMobileSettingsPage,
      surfaces,
      canToggle,
      builtin: ghost?.builtin ?? false,
      update: ghost?.update ?? null,
      accountReconnect: enabled ? ghost?.accountReconnect : undefined,
      revision: item?.revision ?? '',
      sourceConflict,
      composer: ghost?.composer ?? null,
    });
  }

  const listTransientError = listItems === null && listErr !== null && !listUnsupported;
  const snapshotTransientError = snapshot === null && snapErr !== null && !snapUnsupported;

  return {
    status: 'supported',
    supportsSettingsWebview,
    supportsPages,
    pageConsent: snapshot?.pageConsent === true,
    hasMarket: snapshot?.hasMarket === true,
    partial: !listItems || !snapshot,
    listAvailable: listItems !== null,
    snapshotAvailable: snapshot !== null,
    ...(listTransientError ? { listTransientError: true } : {}),
    ...(snapshotTransientError ? { snapshotTransientError: true } : {}),
    plugins,
  };
}

/** An older computer does not tell, which counts as usable. Null when it could not be asked. */
export async function isPluginUsableInTasks(
  deviceId: string,
  pluginId: string,
  opts?: { locale?: string; port?: Pick<PluginApiPort, 'remoteResourceGet'> },
): Promise<boolean | null> {
  let resource;
  try {
    resource = await (opts?.port ?? api).remoteResourceGet(deviceId, {
      client: createPluginClientDescriptor(opts?.locale),
      ref: { collectionId: PLUGIN_COLLECTION, kind: 'plugin', id: pluginId },
    });
  } catch (error) {
    if (isRemotePluginsUnsupportedError(error)) return true;
    if (pluginErrorCode(error) === 'NOT_FOUND') return false;
    return null;
  }
  if (!resource) return false;
  const reported = asRecord(resource.blocks?.find((block) => block.id === 'capabilities')?.data)?.usage;
  if (reported === undefined) return true;
  const usage = parsePluginUsageSummary(reported);
  return Boolean(
    usage?.taskUsable && !usage.retired && !usage.approvalRequired && usage.runtimeIssue !== 'fused',
  );
}

export async function invokePluginAction<T = unknown>(
  deviceId: string,
  /** Null when the action is not about an installed plugin. */
  pluginId: string | null,
  actionId: string,
  input?: Record<string, unknown>,
  opts?: { locale?: string; port?: Pick<PluginApiPort, 'remoteResourceInvoke'> },
): Promise<T> {
  const port = opts?.port ?? api;
  const response = await port.remoteResourceInvoke(deviceId, {
    client: createPluginClientDescriptor(opts?.locale),
    collectionId: PLUGIN_COLLECTION,
    actionId,
    ...(pluginId === null
      ? {}
      : { resourceRef: { collectionId: PLUGIN_COLLECTION, kind: 'plugin', id: pluginId } }),
    ...(input ? { input } : {}),
  });
  return response?.result as T;
}

export async function setPluginEnabled(
  deviceId: string,
  pluginId: string,
  enabled: boolean,
  opts?: { locale?: string; port?: Pick<PluginApiPort, 'remoteResourceInvoke'> },
): Promise<void> {
  await invokePluginAction(deviceId, pluginId, enabled ? 'enable' : 'disable', undefined, opts);
}

export function isHostOpenableSurface(surface: string): surface is PluginPageSurface {
  return isPluginPageSurface(surface);
}

export interface LoadedPluginPageAssets {
  entryHtml: string;
  files: Map<string, Uint8Array>;
  mimeByFile: Map<string, string>;
  base64ByPath: Record<string, PluginPageAsset>;
}

const SAFE_PAGE_FILE_PATH = (path: unknown): path is string =>
  typeof path === 'string' &&
  path.length > 0 &&
  path.length <= 256 &&
  path.split('/').every((segment) => /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,63}$/.test(segment));

export function parsePluginPageDocument(raw: unknown): PluginPageDocument {
  const rec = asRecord(raw);
  if (
    !rec ||
    typeof rec.pageId !== 'string' ||
    !rec.pageId ||
    typeof rec.pluginId !== 'string' ||
    !rec.pluginId ||
    typeof rec.title !== 'string' ||
    !isPluginPageSurface(rec.surface) ||
    !SAFE_PAGE_FILE_PATH(rec.entry) ||
    !Array.isArray(rec.channels) ||
    !Array.isArray(rec.files) ||
    rec.files.length === 0 ||
    rec.files.length > 10_000
  ) {
    throw new Error('PLUGIN_PAGE_INVALID_DOCUMENT');
  }
  const files: PluginPageFile[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;
  for (const item of rec.files) {
    const file = asRecord(item);
    if (
      !file ||
      !SAFE_PAGE_FILE_PATH(file.path) ||
      seen.has(file.path) ||
      typeof file.mime !== 'string' ||
      !file.mime.trim() ||
      !Number.isSafeInteger(file.size) ||
      (file.size as number) < 0
    ) {
      throw new Error('PLUGIN_PAGE_INVALID_DOCUMENT');
    }
    seen.add(file.path);
    totalBytes += file.size as number;
    files.push({ path: file.path, mime: file.mime.trim(), size: file.size as number });
  }
  if (totalBytes > PLUGIN_PAGE_MAX_BUNDLE_BYTES || !seen.has(rec.entry)) {
    throw new Error('PLUGIN_PAGE_INVALID_DOCUMENT');
  }
  const channels = rec.channels.filter((ch): ch is string => typeof ch === 'string');
  return {
    pageId: rec.pageId,
    pluginId: rec.pluginId,
    title: rec.title,
    surface: rec.surface,
    entry: rec.entry,
    channels,
    files,
    ...(typeof rec.unreadAt === 'number' && Number.isSafeInteger(rec.unreadAt)
      ? { unreadAt: rec.unreadAt }
      : {}),
  };
}

const ASSET_LOAD_CONCURRENCY = 6;

export async function runWithBoundedConcurrency<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  let index = 0;
  let failed: unknown = null;
  let hasFailed = false;
  const slots = Math.min(Math.max(1, limit), items.length);
  const runners = Array.from({ length: slots }, async () => {
    while (!hasFailed) {
      const currentIndex = index;
      index += 1;
      if (currentIndex >= items.length) return;
      try {
        await worker(items[currentIndex]!);
      } catch (err) {
        if (!hasFailed) {
          hasFailed = true;
          failed = err;
        }
        return;
      }
    }
  });
  await Promise.all(runners);
  if (hasFailed) throw failed;
}

export async function loadPluginPageAssets(
  deviceId: string,
  pluginId: string,
  document: PluginPageDocument,
  assertCurrent: () => void,
  opts?: { locale?: string; port?: Pick<PluginApiPort, 'remoteResourceInvoke'> },
): Promise<LoadedPluginPageAssets> {
  const files = new Map<string, Uint8Array>();
  const mimeByFile = new Map<string, string>();
  const base64ByPath: Record<string, PluginPageAsset> = {};
  let totalBytes = 0;

  await runWithBoundedConcurrency(document.files, ASSET_LOAD_CONCURRENCY, async (file) => {
    assertCurrent();
    const collected = new Uint8Array(file.size);
    let offset = 0;
    let mime = file.mime;
    while (offset < file.size || (file.size === 0 && offset === 0)) {
      const chunk = await invokePluginAction<PluginPageAsset>(
        deviceId,
        pluginId,
        'asset',
        { pageId: document.pageId, path: file.path, offset },
        opts,
      );
      assertCurrent();
      if (!chunk || typeof chunk.base64 !== 'string' || typeof chunk.mime !== 'string') {
        throw new Error('PLUGIN_PAGE_ASSET_INVALID');
      }
      mime = chunk.mime;
      const bytes = base64ToUint8Array(chunk.base64);
      if (file.size === 0) {
        if (bytes.length !== 0) throw new Error('PLUGIN_PAGE_ASSET_INVALID');
        break;
      }
      if (bytes.length === 0 || offset + bytes.length > file.size) {
        throw new Error('PLUGIN_PAGE_ASSET_INVALID');
      }
      collected.set(bytes, offset);
      offset += bytes.length;
    }
    totalBytes += collected.length;
    if (totalBytes > PLUGIN_PAGE_MAX_BUNDLE_BYTES) {
      throw new Error('PLUGIN_PAGE_BUNDLE_TOO_LARGE');
    }
    const cleanMime = mime.split(';', 1)[0]?.trim().toLowerCase() || file.mime;
    files.set(file.path, collected);
    mimeByFile.set(file.path, cleanMime);
    base64ByPath[file.path] = { mime: cleanMime, base64: uint8ArrayToBase64(collected) };
  });

  assertCurrent();
  const entryBytes = files.get(document.entry);
  if (!entryBytes) throw new Error('PLUGIN_PAGE_INVALID_DOCUMENT');
  const entryHtml = new TextDecoder('utf-8').decode(entryBytes);
  return { entryHtml, files, mimeByFile, base64ByPath };
}

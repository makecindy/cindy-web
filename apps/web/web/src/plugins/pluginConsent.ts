import type { I18nContextValue } from '../i18n';
import { en, type MessageKey } from '../i18n/en';
import { asRecord } from '../record';

export type PluginSourceIdentity =
  | { kind: 'git'; repository: string; ref?: string; sourceId: string }
  | { kind: 'local'; sourceId: string };

/** What the user chose to install, over a plugin or as a new one. */
export interface PluginUpdate {
  pluginId: string;
  releaseId: string;
  version: string;
  manifestId: string;
  /** Only told apart for a plugin that is not installed yet. */
  namespace?: string | null;
  sourceType: 'server' | 'git-market' | 'local-market';
  source: PluginSourceIdentity | null;
}

export interface PluginPermission {
  key: string;
  labelKey: string;
  labelArgs?: Record<string, string>;
  detail?: string;
  detailKey?: string;
  detailArgs?: Record<string, string>;
  pageBrowserFeatures?: { uri: string; features: string[] }[];
}

/** What a computer wants to know before it goes on with an update. */
export interface PluginQuestion {
  requestId: string;
  kind: 'install' | 'update';
  manifestId: string;
  version: string;
  origin: string;
  originLabel?: string;
  source: PluginSourceIdentity | null;
  sourceChanged: boolean;
  publicIdentity: boolean;
  /** Something other than an update is asked. */
  purpose?: string;
  runningTasks: number;
  added: PluginPermission[];
  removed: PluginPermission[];
  unchanged: number;
  signInChanged: boolean;
}

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const optionalText = (value: unknown) => value === undefined || typeof value === 'string';

export function parsePluginSource(raw: unknown): PluginSourceIdentity | null {
  const source = asRecord(raw);
  if (!isText(source?.sourceId)) return null;
  if (source.kind === 'local') return { kind: 'local', sourceId: source.sourceId };
  if (source.kind !== 'git' || !isText(source.repository) || !optionalText(source.ref)) return null;
  return {
    kind: 'git',
    repository: source.repository,
    sourceId: source.sourceId,
    ...(isText(source.ref) ? { ref: source.ref } : {}),
  };
}

export function isSamePluginSource(a: PluginSourceIdentity | null, b: PluginSourceIdentity | null): boolean {
  if (!a || !b || a.kind !== b.kind || a.sourceId !== b.sourceId) return false;
  return a.kind === 'local' || (b.kind === 'git' && a.repository === b.repository && a.ref === b.ref);
}

function isPermission(raw: unknown): raw is PluginPermission {
  const item = asRecord(raw);
  const isArgs = (value: unknown) =>
    value === undefined || Object.values(asRecord(value) ?? { bad: 1 }).every((arg) => typeof arg === 'string');
  const pages = item?.pageBrowserFeatures;
  return (
    isText(item?.key) &&
    isText(item.labelKey) &&
    optionalText(item.detail) &&
    optionalText(item.detailKey) &&
    isArgs(item.labelArgs) &&
    isArgs(item.detailArgs) &&
    (pages === undefined ||
      (Array.isArray(pages) &&
        pages.every((page) => {
          const { uri, features } = asRecord(page) ?? {};
          return isText(uri) && Array.isArray(features) && features.every(isText);
        })))
  );
}

/** Null when anything is missing that the user has to know before answering. */
export function parsePluginQuestion(raw: unknown): PluginQuestion | null {
  const consent = asRecord(raw);
  const facts = asRecord(consent?.facts);
  if (!consent || !facts || !isText(consent.requestId) || !isText(consent.origin)) return null;
  if (!isText(facts.ghostId) || !isText(facts.version)) return null;
  const isUpdate = facts.kind === 'update';
  if (!isUpdate && facts.kind !== 'install') return null;
  const added: unknown = isUpdate ? facts.added : facts.permissions;
  const removed: unknown = isUpdate ? facts.removed : [];
  if (!Array.isArray(added) || !Array.isArray(removed) || ![...added, ...removed].every(isPermission)) return null;
  const running = consent.runningEngineTurnCount;
  if (running !== undefined && (typeof running !== 'number' || !(running > 0))) return null;
  if (isUpdate && (typeof facts.unchangedCount !== 'number' || typeof facts.builtinOauthClientChanged !== 'boolean')) return null;
  return {
    requestId: consent.requestId,
    kind: isUpdate ? 'update' : 'install',
    manifestId: facts.ghostId,
    version: facts.version,
    origin: consent.origin,
    ...(isText(consent.originLabel) ? { originLabel: consent.originLabel } : {}),
    source: parsePluginSource(consent.originSource),
    sourceChanged: consent.originSourceChanged === true,
    publicIdentity: consent.pluginScope === 'public',
    ...(isText(consent.purpose) ? { purpose: consent.purpose } : {}),
    runningTasks: running ?? 0,
    added,
    removed,
    unchanged: isUpdate ? (facts.unchangedCount as number) : 0,
    signInChanged: facts.builtinOauthClientChanged === true,
  };
}

const PREFIX = 'plugins.permission.';
const permissionKey = (name: string): MessageKey | null =>
  Object.hasOwn(en, PREFIX + name) ? ((PREFIX + name) as MessageKey) : null;

const HIGH_RISK =
  /^(node:|harnesses|browser-native-host:|agent:(background|errand|host-tools:(terminal|ssh|computer|browser|files|control|scheduler|settings))$)/;
export const isHighRiskPermission = ({ key }: PluginPermission): boolean => HIGH_RISK.test(key);

/** Parts of an interface that a plugin names itself; anything else of the kind needs words of its own. */
const NAMED_UI_SUBJECT = /^(view|contribution|command|setting|appearance-resource):/;

const isComplete = (key: MessageKey, args: Record<string, string> | undefined): boolean =>
  [...en[key].matchAll(/\{(\w+)\}/g)].every(([, name]) => args?.[name!]);

/** `explained` is false when the text leaves something out, as for a permission only a newer computer knows. */
export function describePermission(
  item: PluginPermission,
  publicIdentity: boolean,
  t: I18nContextValue['t'],
): { title: string; details: string[]; explained: boolean } {
  const label =
    item.labelKey === 'networkSecretOrganizationIdentity' && publicIdentity ? 'networkSecretPublicIdentity' : item.labelKey;
  const title = permissionKey(label);
  const subject = item.detailArgs?.subject;
  const hostAction = item.detailKey === 'uiHostAccess' && subject ? permissionKey(`uiHost.${subject.replace(':', '.')}`) : null;
  const detail = hostAction ?? (item.detailKey ? permissionKey(item.detailKey) : null);
  const isOpaque = item.detailKey === 'uiHostAccess' && !hostAction && !NAMED_UI_SUBJECT.test(subject ?? '');
  const pages = (item.pageBrowserFeatures ?? []).map(({ uri, features }) => ({
    uri,
    names: features.map((feature) => permissionKey(`page.${feature}`)),
  }));
  return {
    title: title ? t(title, item.labelArgs) : item.labelKey,
    details: [
      ...(detail ? [t(detail, item.detailArgs)] : []),
      ...(item.detail ? [item.detail] : []),
      ...pages.map(({ uri, names }) => `${uri}: ${names.map((name) => (name ? t(name) : '?')).join(', ')}`),
    ],
    explained: Boolean(
      title &&
        !isOpaque &&
        isComplete(title, item.labelArgs) &&
        (detail ? isComplete(detail, item.detailArgs) : !item.detailKey) &&
        pages.every(({ names }) => names.every((name) => name !== null)),
    ),
  };
}

/** Whether the question is about exactly what the user chose, and can be shown completely. */
export function canAllowUpdate(
  question: PluginQuestion,
  update: PluginUpdate,
  t: I18nContextValue['t'],
  isNew = false,
): boolean {
  return (
    question.purpose === undefined &&
    question.manifestId === update.manifestId &&
    question.version === update.version &&
    (isNew ? question.kind === 'install' && !question.sourceChanged : question.sourceChanged === (question.kind === 'install')) &&
    question.origin === (update.sourceType === 'server' ? 'market' : 'custom-market') &&
    (update.sourceType === 'server' || isSamePluginSource(question.source, update.source)) &&
    question.added.every((item) => describePermission(item, question.publicIdentity, t).explained)
  );
}

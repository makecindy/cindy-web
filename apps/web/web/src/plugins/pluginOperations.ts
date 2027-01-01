import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { api } from '../api';
import { randomUuid } from '../net/browserCrypto';
import { readHostErrorCode } from '../net/channelErrors';
import { isAnswerLost } from '../net/uncertainDelivery';
import { asRecord } from '../record';
import { createScopedStore, extractCacheScope, registerAccountStoreInvalidator } from '../scopedStorage';
import { invokePluginAction, type NaraInstalledPlugin, type PluginApiPort } from './pluginClient';
import {
  isSamePluginSource,
  parsePluginQuestion,
  parsePluginSource,
  type PluginQuestion,
  type PluginUpdate,
} from './pluginConsent';

const FIRST_LOOK_MS = 1_000;
const MAX_LOOK_MS = 5_000;
/** A request can take this long to reach a computer, connecting to it included. */
const MAX_TRAVEL_MS = 75_000;

/** A change of the plugins of a computer that it carries out under an id chosen here. */
interface OperationRequest {
  operationId: string;
  kind: 'uninstall' | 'update' | 'install';
  /** What an update or an installation installs. */
  update?: PluginUpdate;
  /** The installed plugin; for one that is not, see `installKey`. */
  pluginId: string;
  name: string;
  /** The installation it is for; the computer refuses when another one took its place. Empty for a new one. */
  approval: string;
  beganAt: number;
  /** The user's last answer was a no. */
  declined?: boolean;
}

export interface PluginOperation extends OperationRequest {
  /** `unconfirmed`: the computer knows nothing of it, and the plugin is as before. */
  phase: 'running' | 'succeeded' | 'failed' | 'unconfirmed' | 'cancelled';
  /** The computer goes on once the user has answered. */
  question?: PluginQuestion;
  /** The question that has been answered here. */
  answered?: string;
  code?: string;
  /** The request to begin may have reached the computer. */
  sent?: boolean;
  /** The computer has told about it, here or in another tab. */
  known?: boolean;
  /** It asked something that cannot be shown here. */
  unreadable?: boolean;
  /** Why the computer refused to begin, unless it turns out to know the operation. */
  refusal?: string;
  reported?: boolean;
}

/** Operation ids only mean something for one account on one computer. */
export interface OperationPlace {
  scope: string;
  runnerId: string;
}

/** Stands for a plugin of the market, and cannot be mistaken for an installed one. */
export const installKey = (marketId: string): string => `market\n${marketId}`;

/** A computer only wants to know which installed plugin a request is about. */
const targetOf = ({ kind, pluginId }: OperationRequest): string | null => (kind === 'install' ? null : pluginId);

type Port = Pick<PluginApiPort, 'remoteResourceInvoke'>;

// What this browser started, so that a page that comes back can tell how it went.
const PREFIX = 'nara_plugin_operations_v1:';
const store = createScopedStore<OperationRequest[], OperationPlace>({
  prefix: PREFIX,
  key: ({ scope, runnerId }) => (scope === 'signed-out' ? null : `${PREFIX}${scope}:${runnerId}`),
  scopeOf: ({ scope }) => extractCacheScope(scope),
  accountScoped: true,
  defaultValue: () => [],
  decode: (raw) => {
    const list: unknown = JSON.parse(raw);
    return Array.isArray(list) ? list.filter(isRequest) : [];
  },
  encode: (list) => (list.length > 0 ? JSON.stringify(list) : null),
});

const toRequest = ({ operationId, kind, update, pluginId, name, approval, beganAt }: OperationRequest): OperationRequest => ({
  operationId,
  kind,
  ...(update ? { update } : {}),
  pluginId,
  name,
  approval,
  beganAt,
});

function isRequest(value: unknown): value is OperationRequest {
  const item = asRecord(value);
  const update = asRecord(item?.update);
  return (
    (item?.kind === 'uninstall' ||
      ((item?.kind === 'update' || item?.kind === 'install') &&
        [update?.pluginId, update?.releaseId, update?.version, update?.manifestId, update?.sourceType].every(
          (part) => typeof part === 'string',
        ))) &&
    [item.operationId, item.pluginId, item.name].every((part) => typeof part === 'string' && part) &&
    typeof item.approval === 'string' &&
    Boolean(item.approval) === (item.kind !== 'install') &&
    typeof item.beganAt === 'number'
  );
}

const operations = new Map<string, readonly PluginOperation[]>();
const listeners = new Set<() => void>();
let version = 0;

const placeKey = ({ scope, runnerId }: OperationPlace) => `${scope}:${runnerId}`;

function notify(): void {
  version += 1;
  for (const listener of [...listeners]) listener();
}

function publish(place: OperationPlace, next: readonly PluginOperation[]): void {
  if (next.length > 0) operations.set(placeKey(place), next);
  else operations.delete(placeKey(place));
  notify();
}

registerAccountStoreInvalidator('memory:nara.pluginOperations', (scope, onlyIfStale) => {
  if (onlyIfStale) return;
  let removed = false;
  for (const key of [...operations.keys()]) {
    if (scope === null || key.startsWith(`${scope}:`)) {
      operations.delete(key);
      removed = true;
    }
  }
  if (removed) notify();
});

export const listPluginOperations = (place: OperationPlace): readonly PluginOperation[] =>
  operations.get(placeKey(place)) ?? [];

function find(place: OperationPlace, operationId: string): PluginOperation | undefined {
  return listPluginOperations(place).find((operation) => operation.operationId === operationId);
}

function update(place: OperationPlace, operationId: string, patch: Partial<PluginOperation>): void {
  if (!find(place, operationId)) return;
  publish(
    place,
    listPluginOperations(place).map((operation) =>
      operation.operationId === operationId ? { ...operation, ...patch } : operation,
    ),
  );
}

export function forgetPluginOperation(place: OperationPlace, operationId: string): void {
  if (!find(place, operationId)) return;
  publish(place, listPluginOperations(place).filter((operation) => operation.operationId !== operationId));
}

function finish(place: OperationPlace, operationId: string, phase: PluginOperation['phase'], code?: string): void {
  store.set(place, store.get(place, { fresh: true }).filter((request) => request.operationId !== operationId));
  if (find(place, operationId)?.phase === 'running') update(place, operationId, { phase, code, question: undefined });
}

/** Takes over what another tab, or this page before it was closed, has started. */
function adoptStored(place: OperationPlace): void {
  const mine = listPluginOperations(place);
  const missing = store.get(place).filter((request) => !mine.some((known) => known.operationId === request.operationId));
  if (missing.length === 0) return;
  publish(place, [
    ...mine.filter((known) => known.phase === 'running' || !missing.some(({ pluginId }) => pluginId === known.pluginId)),
    ...missing.map((request): PluginOperation => ({ ...request, phase: 'running', sent: true })),
  ]);
}

/** Takes over what the user or the computer has decided in another tab. */
function syncStored(place: OperationPlace): void {
  const stored = store.get(place);
  for (const { operationId, phase, sent, known, declined } of listPluginOperations(place)) {
    if (phase !== 'running' || !sent) continue;
    const request = stored.find((item) => item.operationId === operationId);
    // Another tab saw the end of it, so the computer need not be given time to begin.
    if (!request && !known) update(place, operationId, { known: true });
    if (request && request.declined !== declined) update(place, operationId, { declined: request.declined });
  }
}

/** Whether the answer tells anything about the operation. */
function accept(place: OperationPlace, { operationId }: PluginOperation, raw: unknown, port: Port): boolean {
  const receipt = asRecord(raw);
  const operation = find(place, operationId);
  if (!operation || receipt?.operationId !== operationId) return false;
  const code = typeof receipt.errorCode === 'string' ? receipt.errorCode : undefined;
  switch (receipt.phase) {
    case 'succeeded':
      finish(place, operationId, 'succeeded');
      return true;
    case 'failed':
    case 'cancelled':
      if (operation.unreadable) finish(place, operationId, 'failed', 'UNSUPPORTED_QUESTION');
      else if (receipt.phase === 'cancelled' && operation.declined) finish(place, operationId, 'cancelled');
      else finish(place, operationId, 'failed', code);
      return true;
    case 'confirmation': {
      const question = operation.update ? parsePluginQuestion(receipt.consent) : null;
      if (question) {
        const isAnswered = question.requestId === operation.answered;
        update(place, operationId, { known: true, refusal: undefined, question: isAnswered ? undefined : question });
        return true;
      }
      // The computer has taken the question back, and is about to end the operation.
      if (receipt.consent === undefined && operation.update) break;
      // Nothing here can show the question, and only the user may say yes.
      update(place, operationId, { unreadable: true });
      void withdraw(place, operation, port).catch(() => undefined);
      break;
    }
    case 'running':
      break;
    default:
      return false;
  }
  update(place, operationId, { known: true, refusal: undefined, question: undefined });
  return true;
}

const withdraw = (place: OperationPlace, operation: PluginOperation, port: Port) =>
  invokePluginAction(
    place.runnerId,
    targetOf(operation),
    'management:cancel',
    { operationId: operation.operationId },
    { port },
  );

/** Passes on what the user decided about the question. A no also takes back a yes that got lost. */
export async function answerPluginOperation(
  place: OperationPlace,
  { operationId, question }: PluginOperation,
  allowed: boolean,
  port: Port = api,
): Promise<void> {
  const operation = find(place, operationId);
  if (!question || operation?.question?.requestId !== question.requestId) return;
  update(place, operationId, { question: undefined, answered: question.requestId, declined: !allowed });
  store.set(
    place,
    store
      .get(place, { fresh: true })
      .map((request) => (request.operationId === operationId ? { ...request, declined: !allowed } : request)),
  );
  // If the computer still asks, the answer did not arrive, and the user can give it again.
  const askAgain = () => update(place, operationId, { answered: undefined });
  try {
    const receipt = allowed
      ? await invokePluginAction(
          place.runnerId,
          targetOf(operation),
          'management:answer',
          {
            operationId,
            requestId: question.requestId,
            confirmed: true,
            ...(question.runningTasks > 0 ? { interruptEngineTurns: true } : {}),
          },
          { port },
        )
      : await withdraw(place, operation, port);
    if (!accept(place, operation, receipt, port)) askAgain();
  } catch {
    askAgain();
  }
}

const answered = (error: unknown) => (error as { deviceAnswered?: unknown } | null)?.deviceAnswered === true;

type Plugin = Pick<NaraInstalledPlugin, 'id' | 'name' | 'approvalToken'>;

/** Null when something is under way for the plugin already. */
function start(
  place: OperationPlace,
  plugin: Plugin,
  kind: OperationRequest['kind'],
  change?: PluginUpdate,
): PluginOperation | null {
  adoptStored(place);
  const known = listPluginOperations(place);
  if (known.some(({ pluginId, phase }) => pluginId === plugin.id && phase === 'running')) return null;
  const request: OperationRequest = {
    operationId: randomUuid(),
    kind,
    ...(change ? { update: change } : {}),
    pluginId: plugin.id,
    name: plugin.name,
    approval: plugin.approvalToken,
    beganAt: Date.now(),
  };
  const operation: PluginOperation = { ...request, phase: 'running' };
  publish(place, [...known.filter(({ pluginId }) => pluginId !== plugin.id), operation]);
  return operation;
}

/** Sends the request once. If its answer gets lost, following it tells what became of it. */
async function begin(place: OperationPlace, operation: PluginOperation, input: Record<string, unknown>, port: Port) {
  const { operationId, approval } = operation;
  const request = { ...toRequest(operation), beganAt: Date.now() };
  store.set(place, [...store.get(place, { fresh: true }), request]);
  update(place, operationId, { beganAt: request.beganAt, sent: true });
  try {
    const receipt = await invokePluginAction(
      place.runnerId,
      targetOf(operation),
      'management:begin',
      { operationId, ...(approval ? { expectedInstalledApproval: approval } : {}), ...input },
      { port },
    );
    accept(place, operation, receipt, port);
  } catch (error) {
    if (isAnswerLost(error)) return;
    const code = readHostErrorCode(error);
    // A computer can refuse to answer although it began, when the connection changed in between.
    if (answered(error)) {
      update(place, operationId, { refusal: code });
    } else {
      finish(place, operationId, 'failed', code);
    }
  }
}

export async function uninstallPlugin(place: OperationPlace, plugin: Plugin, port: Port = api): Promise<void> {
  const operation = start(place, plugin, 'uninstall');
  if (operation) await begin(place, operation, { kind: 'uninstall' }, port);
}

type InstallOptions = { pageConsent?: boolean; port?: Port };

export const updatePlugin = (place: OperationPlace, plugin: Plugin, change: PluginUpdate, opts?: InstallOptions) =>
  installRelease(place, plugin, 'update', change, opts);

/** Installs a plugin that the computer does not have. */
export function installPlugin(
  place: OperationPlace,
  { name, pluginId, releaseId, version, manifestId, namespace, sourceType, source }: PluginUpdate & { name: string },
  opts?: InstallOptions,
): Promise<void> {
  const plugin = { id: installKey(pluginId), name, approvalToken: '' };
  const change = { pluginId, releaseId, version, manifestId, namespace, sourceType, source };
  return installRelease(place, plugin, 'install', change, opts);
}

const isRelease = (detail: Record<string, unknown>, change: PluginUpdate): boolean =>
  detail.pluginId === change.pluginId &&
  detail.releaseId === change.releaseId &&
  detail.version === change.version &&
  detail.ghostId === change.manifestId &&
  detail.sourceType === change.sourceType &&
  (change.namespace === undefined || (detail.namespace ?? null) === change.namespace) &&
  (change.sourceType === 'server' || isSamePluginSource(parsePluginSource(detail.sourceIdentity), change.source));

/** Installs exactly the release that was shown, unless the computer offers another one by now. */
async function installRelease(
  place: OperationPlace,
  plugin: Plugin,
  kind: 'update' | 'install',
  change: PluginUpdate,
  opts: InstallOptions = {},
): Promise<void> {
  const port = opts.port ?? api;
  const operation = start(place, plugin, kind, change);
  if (!operation) return;
  let detail: Record<string, unknown> | null;
  try {
    detail = asRecord(
      await invokePluginAction(
        place.runnerId,
        targetOf(operation),
        'management:market-detail',
        { pluginId: change.pluginId },
        { port },
      ),
    );
  } catch (error) {
    finish(place, operation.operationId, 'failed', readHostErrorCode(error));
    return;
  }
  if (!detail || !isRelease(detail, change)) return finish(place, operation.operationId, 'failed', 'PLUGIN_RELEASE_CHANGED');
  if (kind === 'install' && detail.installState !== 'not-installed') {
    return finish(place, operation.operationId, 'failed', 'PLUGIN_INSTALL_CHANGED');
  }
  // Signed out in the meantime.
  if (!find(place, operation.operationId)) return;
  // Another tab was faster.
  if (store.get(place, { fresh: true }).some(({ pluginId }) => pluginId === plugin.id)) {
    forgetPluginOperation(place, operation.operationId);
    return adoptStored(place);
  }
  await begin(
    place,
    operation,
    {
      kind: 'install',
      pluginId: change.pluginId,
      expectedReleaseId: change.releaseId,
      ...(detail.manifest ? { expectedManifest: detail.manifest } : {}),
      ...(opts.pageConsent ? { uiConsentVersion: 1 } : {}),
    },
    port,
  );
}

/** What is installed on a computer, or null when it does not tell. */
type ReadInstalled = () => Promise<readonly Pick<NaraInstalledPlugin, 'id' | 'version' | 'approvalToken'>[] | null>;

/** Whether exactly this release is installed, or null when the computer does not tell. */
async function isReleaseInstalled({ runnerId }: OperationPlace, change: PluginUpdate, port: Port): Promise<boolean | null> {
  try {
    const { pluginId } = change;
    const detail = asRecord(await invokePluginAction(runnerId, null, 'management:market-detail', { pluginId }, { port }));
    return detail && detail.installState === 'installed' && isRelease(detail, change);
  } catch (error) {
    const isFinal = ['NOT_FOUND', 'UNSUPPORTED_CAPABILITY', 'INVALID_PARAMS'].includes(readHostErrorCode(error) ?? '');
    return answered(error) && isFinal ? false : null;
  }
}

/** Asks the computer once how an operation is going. */
export async function lookUpPluginOperation(
  place: OperationPlace,
  operationId: string,
  readInstalled: ReadInstalled,
  port: Port = api,
): Promise<void> {
  const asked = find(place, operationId);
  if (asked?.phase !== 'running' || !asked.sent) return;
  let dropped = false;
  try {
    const receipt = await invokePluginAction(place.runnerId, targetOf(asked), 'management:operation', { operationId }, { port });
    if (accept(place, asked, receipt, port)) return;
  } catch (error) {
    const refusal = find(place, operationId)?.refusal;
    if (refusal && answered(error)) return finish(place, operationId, 'failed', refusal);
    if (!answered(error)) return;
    dropped = readHostErrorCode(error) === 'NOT_FOUND' && find(place, operationId)?.known === true;
  }
  const operation = find(place, operationId);
  if (operation?.phase !== 'running') return;
  // The request may still be on its way.
  if (!dropped && Date.now() - operation.beganAt < MAX_TRAVEL_MS) return;
  if (dropped) update(place, operationId, { question: undefined });
  // The computer keeps the outcome for a while only, so what is installed has to tell.
  if (operation.kind === 'install') {
    // The list would not tell a plugin of the same name from another source apart.
    const isInstalled = await isReleaseInstalled(place, operation.update!, port);
    if (isInstalled !== null) finish(place, operationId, isInstalled ? 'succeeded' : 'unconfirmed');
    return;
  }
  const installed = await readInstalled();
  if (!installed) return;
  const plugin = installed.find(({ id }) => id === operation.pluginId);
  const isDone = operation.update
    ? plugin?.version === operation.update.version && plugin.approvalToken !== operation.approval
    : !plugin;
  finish(place, operationId, isDone ? 'succeeded' : 'unconfirmed');
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Follows what is running on the given computers, and hands over each outcome once. */
export function usePluginOperations({
  scope,
  runnerIds,
  readInstalled,
  onEnded,
}: {
  scope: string;
  runnerIds: readonly string[];
  readInstalled: (runnerId: string) => ReturnType<ReadInstalled>;
  onEnded: (runnerId: string, operation: PluginOperation) => void;
}): (runnerId: string, pluginId: string) => PluginOperation | undefined {
  const current = useSyncExternalStore(subscribe, () => version);
  const runnersKey = runnerIds.join(',');
  const callbacks = useRef({ readInstalled, onEnded });
  callbacks.current = { readInstalled, onEnded };

  useEffect(() => {
    const places = runnersKey ? runnersKey.split(',').map((runnerId) => ({ scope, runnerId })) : [];
    const stops = places.map((place) => {
      adoptStored(place);
      return store.subscribe(place, () => {
        adoptStored(place);
        syncStored(place);
      });
    });
    return () => stops.forEach((stop) => stop());
  }, [scope, runnersKey]);

  useEffect(() => {
    for (const runnerId of runnersKey ? runnersKey.split(',') : []) {
      for (const operation of listPluginOperations({ scope, runnerId })) {
        if (operation.phase === 'running' || operation.reported) continue;
        if (operation.phase === 'succeeded' || operation.phase === 'cancelled') forgetPluginOperation({ scope, runnerId }, operation.operationId);
        else update({ scope, runnerId }, operation.operationId, { reported: true });
        callbacks.current.onEnded(runnerId, operation);
      }
    }
  }, [scope, runnersKey, current]);

  const runningKey = JSON.stringify(
    runnerIds.flatMap((runnerId) =>
      listPluginOperations({ scope, runnerId })
        .filter((operation) => operation.phase === 'running')
        .map((operation) => [runnerId, operation.operationId]),
    ),
  );
  useEffect(() => {
    const stops = (JSON.parse(runningKey) as [string, string][]).map(([runnerId, operationId]) => {
      let stopped = false;
      let timer: number;
      const look = (delay: number) => {
        timer = window.setTimeout(() => {
          void lookUpPluginOperation({ scope, runnerId }, operationId, () => callbacks.current.readInstalled(runnerId)).then(
            () => {
              if (!stopped) look(Math.min(delay * 1.5, MAX_LOOK_MS));
            },
          );
        }, delay);
      };
      look(FIRST_LOOK_MS);
      return () => {
        stopped = true;
        window.clearTimeout(timer);
      };
    });
    return () => stops.forEach((stop) => stop());
  }, [scope, runningKey]);

  return useCallback(
    (runnerId, pluginId) => {
      const all = listPluginOperations({ scope, runnerId }).filter((operation) => operation.pluginId === pluginId);
      return all.find((operation) => operation.phase === 'running') ?? all[0];
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scope, current],
  );
}

import { REMOTE_RESOURCE_PROTOCOL_VERSION } from '@cindy/device-link';
import { IMPORT_SOURCE_NAMES } from '@cindy/maker-shared/import-source-marks';
import { api } from './api';
import { isDeviceMissingChannelError, readHostErrorCode } from './net/channelErrors';
import { SESSION_IMPORT_COLLECTION } from './sessionImportContract';

const PRIMITIVE = 'session-import';
const KIND = 'import';
/** What a computer takes in one request. */
export const MAX_IMPORT_SESSIONS = 400;

export interface ImportableSession {
  key: string;
  source: string;
  title: string;
  /** Sessions of one folder belong together; those without a folder are chats. */
  group: string;
  groupName: string;
  dialogue: boolean;
  updatedAt: number;
  archived: boolean;
  sizeBytes: number;
  folder: 'ok' | 'missing' | 'unconfirmed';
  unsupported: boolean;
}

export interface SessionScan {
  /** May be more than the list, which holds the most recent ones. */
  total: number;
  sessions: ImportableSession[];
}

export interface SessionImportItem {
  key: string;
  source: string;
  title: string;
  status: 'queued' | 'running' | 'ready' | 'action' | 'failed' | 'cancelled';
  step: string | null;
  messagesWritten: number;
  /** It goes on in the tool it came from, instead of being handed over to another one. */
  native: boolean;
  harness: string;
  issue: string | null;
  sessionId: string | null;
}

export interface SessionImportJob {
  requestId: string;
  status: 'running' | 'done' | 'cancelled' | 'missing';
  items: SessionImportItem[];
}

type Rec = Record<string, unknown>;
const HARNESS_NAMES: Record<string, string> = { codex: 'Codex', pi: 'Pi' };
const ITEM_STATUSES = ['queued', 'running', 'ready', 'action', 'failed', 'cancelled'] as const;
const JOB_STATUSES = ['running', 'done', 'cancelled', 'missing'] as const;

const text = (value: unknown) => (typeof value === 'string' ? value : '');
const amount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const rows = (value: unknown) =>
  (Array.isArray(value) ? value : []).filter((row): row is Rec => typeof row?.key === 'string' && row.key !== '');

export function importSourceName(source: string): string {
  return (IMPORT_SOURCE_NAMES as Record<string, string>)[source] ?? source;
}

function parseScan(raw: unknown): SessionScan {
  const data = raw as Rec | undefined;
  if (data?.kind !== 'scan') throw new Error('Unexpected answer to a session scan');
  const sessions = rows(data.candidates).map((row): ImportableSession => ({
    key: row.key as string,
    source: text(row.source),
    title: text(row.title),
    group: text(row.group),
    groupName: text(row.groupName),
    dialogue: row.dialogue === true,
    updatedAt: amount(row.updatedAt),
    archived: row.archived === true,
    sizeBytes: amount(row.sizeBytes),
    folder: row.missingDir === true ? 'missing' : row.directoryUnconfirmed === true ? 'unconfirmed' : 'ok',
    unsupported: row.unsupported === true,
  }));
  return { total: Math.max(amount(data.total), sessions.length), sessions };
}

function parseJob(raw: unknown): SessionImportJob {
  const data = raw as Rec | undefined;
  const status = JOB_STATUSES.find((known) => known === data?.status);
  if (data?.kind !== 'job' || !status || !text(data.requestId)) throw new Error('Unexpected answer to a session import');
  return {
    requestId: text(data.requestId),
    status,
    items: rows(data.items).map((row) => ({
      key: row.key as string,
      source: text(row.source),
      title: text(row.title),
      status: ITEM_STATUSES.find((known) => known === row.status) ?? 'queued',
      step: text(row.step) || null,
      messagesWritten: amount(row.messagesWritten),
      native: row.mode === 'native',
      harness: text(row.harnessLabel) || (HARNESS_NAMES[text(row.harness)] ?? 'Claude Code'),
      issue: text(row.issue) || null,
      sessionId: text(row.sessionId) || null,
    })),
  };
}

const client = (locale: string) => ({
  protocolVersion: REMOTE_RESOURCE_PROTOCOL_VERSION,
  // The second one asks for the sessions of every tool, not only of those the first apps knew.
  primitives: [PRIMITIVE, 'session-import-sources-v2'],
  locale,
});

async function read(deviceId: string, id: string, locale: string): Promise<unknown> {
  const resource = await api.remoteResourceGet(deviceId, {
    client: client(locale),
    ref: { collectionId: SESSION_IMPORT_COLLECTION, kind: KIND, id },
  });
  return resource?.blocks?.find((block) => block.primitive === PRIMITIVE)?.data;
}

const act = (deviceId: string, actionId: string, input: Rec, locale: string) =>
  api.remoteResourceInvoke(deviceId, {
    client: client(locale),
    collectionId: SESSION_IMPORT_COLLECTION,
    actionId,
    input,
  });

/** `fresh` looks again instead of repeating what the computer found a moment ago. */
export async function scanSessions(deviceId: string, fresh: boolean, locale: string): Promise<SessionScan> {
  return parseScan(await read(deviceId, fresh ? 'scan:force' : 'scan', locale));
}

/** `latest` is the last import of the account on that computer, whichever device started it. */
export async function readSessionImport(
  deviceId: string,
  requestId: 'latest' | (string & {}),
  locale: string,
): Promise<SessionImportJob> {
  return parseJob(await read(deviceId, `job:${requestId}`, locale));
}

export async function startSessionImport(
  deviceId: string,
  keys: readonly string[],
  locale: string,
): Promise<SessionImportJob> {
  const job = parseJob((await act(deviceId, 'import', { keys: [...keys] }, locale))?.result);
  // The computer leaves out what another request is importing at this moment.
  if (job.items.length === 0) {
    throw Object.assign(new Error('Another request is importing these sessions'), { uncertainDelivery: true });
  }
  return job;
}

export async function stopSessionImport(deviceId: string, requestId: string, locale: string): Promise<void> {
  const reply = (await act(deviceId, 'cancel', { requestId }, locale))?.result as { cancelled?: unknown } | undefined;
  if (reply?.cancelled !== true) throw new Error('The import was not stopped');
}

/** The computer runs a version of the app that cannot import sessions for a remote client. */
export function isSessionImportUnsupported(error: unknown): boolean {
  const code = readHostErrorCode(error);
  return code === 'NOT_FOUND' || code === 'UNSUPPORTED_CAPABILITY' || isDeviceMissingChannelError(error);
}

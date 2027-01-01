import {
  MAKER_MEMORY_BODY_MAX_BYTES,
  MAKER_MEMORY_CHANGED,
  MAKER_MEMORY_REMOTE_ACTION,
  MAKER_MEMORY_REMOTE_COLLECTION_ID,
  MAKER_MEMORY_REMOTE_TYPES,
  parseMakerMemoryRemoteEnvelope,
  type MakerMemoryRemoteActionId,
  type MakerMemoryRemoteDetail,
  type MakerMemoryRemoteReadResult,
  type MakerMemoryRemoteTaskLocation,
} from '@cindy/maker-shared/maker-memory-remote';
import { api } from '../api';
import { minimalClient } from './buddySettings';
import { isDeviceMissingChannelError, readHostErrorCode } from './channelErrors';

export interface MemoryEntryTarget {
  filename: string;
  scope: 'user' | 'project';
  /** Where the task runs: the computer finds the project's memories by it. */
  task: MakerMemoryRemoteTaskLocation | null;
}

export interface MemoryEntry {
  scopeKey: string;
  /** The project it belongs to. After a task was moved, that is the project it runs in now. */
  projectName: string | null;
  detail: MakerMemoryRemoteDetail;
}

/** The computer's own answer about this memory. `UNSUPPORTED_CAPABILITY` means it cannot serve memories. */
export class MemoryEntryError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'MemoryEntryError';
  }

  get changed(): boolean {
    return this.code === 'PRECONDITION_FAILED' && this.message.includes(MAKER_MEMORY_CHANGED);
  }
}

/** After a write, an answer that says nothing leaves it open whether the write happened. */
function invalidResponse(): Error {
  return Object.assign(new Error('Invalid memory response'), { uncertainDelivery: true });
}

async function invoke<T>(
  deviceId: string,
  actionId: MakerMemoryRemoteActionId,
  input: Record<string, unknown>,
): Promise<T> {
  const response = await api
    .remoteResourceInvoke(deviceId, {
      client: minimalClient(),
      collectionId: MAKER_MEMORY_REMOTE_COLLECTION_ID,
      actionId,
      input,
    })
    .catch((error: unknown) => {
      // The collection itself is refused outside the envelope, so this never means a missing memory.
      const code = readHostErrorCode(error);
      if (code === 'NOT_FOUND' || code === 'UNSUPPORTED_CAPABILITY' || isDeviceMissingChannelError(error))
        throw new MemoryEntryError('UNSUPPORTED_CAPABILITY', 'This computer does not serve memories');
      throw error;
    });
  const envelope = parseMakerMemoryRemoteEnvelope<T>(response?.result);
  if (!envelope) throw invalidResponse();
  if (!envelope.ok) throw new MemoryEntryError(envelope.code, envelope.message);
  return envelope.value;
}

function checkedDetail(detail: MakerMemoryRemoteDetail | undefined, filename: string) {
  if (
    detail?.filename !== filename ||
    !MAKER_MEMORY_REMOTE_TYPES.includes(detail.type) ||
    typeof detail.title !== 'string' ||
    typeof detail.body !== 'string' ||
    typeof detail.updatedAt !== 'string'
  )
    throw invalidResponse();
  return detail;
}

async function read(deviceId: string, filename: string, where: Record<string, unknown>): Promise<MemoryEntry> {
  const { scopeKey, scope, detail } = await invoke<MakerMemoryRemoteReadResult>(
    deviceId,
    MAKER_MEMORY_REMOTE_ACTION.READ,
    { filename, ...where },
  );
  if (typeof scopeKey !== 'string' || !scopeKey) throw invalidResponse();
  return {
    scopeKey,
    projectName: scope?.kind === 'project' ? scope.name || null : null,
    detail: checkedDetail(detail, filename),
  };
}

export function openMemoryEntry(deviceId: string, { filename, scope, task }: MemoryEntryTarget) {
  return read(deviceId, filename, { scope, ...(scope === 'project' && task ? { task } : {}) });
}

export function rereadMemoryEntry(deviceId: string, { scopeKey, detail }: MemoryEntry) {
  return read(deviceId, detail.filename, { scopeKey });
}

export async function updateMemoryEntry(
  deviceId: string,
  { scopeKey, detail }: MemoryEntry,
  text: MemoryText,
): Promise<void> {
  await invoke(deviceId, MAKER_MEMORY_REMOTE_ACTION.UPDATE, {
    scopeKey,
    filename: detail.filename,
    ...text,
    expectedUpdatedAt: detail.updatedAt,
  });
}

export async function deleteMemoryEntry(deviceId: string, { scopeKey, detail }: MemoryEntry): Promise<void> {
  await invoke(deviceId, MAKER_MEMORY_REMOTE_ACTION.DELETE, {
    scopeKey,
    filename: detail.filename,
    expectedUpdatedAt: detail.updatedAt,
  });
}

export interface MemoryText {
  title: string;
  body: string;
}

/** The text as the computer stores it. */
export function memoryText({ title, body }: MemoryText): MemoryText {
  return { title: title.replace(/\s+/g, ' ').trim(), body: body.trim() };
}

export function sameMemoryText(a: MemoryText, b: MemoryText): boolean {
  const [left, right] = [memoryText(a), memoryText(b)];
  return left.title === right.title && left.body === right.body;
}

export function isMemoryBodyTooLong(body: string): boolean {
  return new TextEncoder().encode(body.trim()).byteLength > MAKER_MEMORY_BODY_MAX_BYTES;
}

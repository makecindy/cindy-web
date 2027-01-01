import { isSharedTaskPeer } from '@cindy/device-link';
import { parseMessageTimestamp, unwrapMessages } from '../messageOrder';
import { MAX_TASK_REFERENCES, type TaskReference } from '../taskLinks';
import { parseContent, parseMessageContent } from '../transcript/contentParsing';
import { flattenMessage } from '../transcript/flatten';
import type { RawMessage } from '../types';
import {
  classifyThreadSessionLookup,
  extractErrorCode,
  isDeviceMissingChannelError,
  readHostErrorCode,
} from './channelErrors';
import type { EndpointHost } from './endpoints';

const CAPABILITY_CHANNEL = 'maker:input:session-reference-capability';
const READ_TIMEOUT_MS = 15_000;
const MAX_TOKENS = 8_000;
const PAYLOAD_TOKENS = MAX_TOKENS - 128;
const MAX_TITLE_LENGTH = 128;
type Host = { readonly controller: Pick<EndpointHost['controller'], 'invoke'> };

export type TaskLinkState = 'ready' | 'offline' | 'missing' | 'unreadable' | 'outdated';

export interface TaskLinkPreview {
  title: string | null;
  state: TaskLinkState;
}

export interface TaskReferenceMessage {
  role: 'user' | 'assistant';
  content: string;
  createdAt?: number;
}

export interface TaskReferenceContext {
  sessionId: string;
  title?: string;
  source: 'device-link';
  deviceId: string;
  messageClientId: string;
  messages: TaskReferenceMessage[];
  range: 'around-anchor';
  messageCount: number;
  truncated: boolean;
}

export interface QueuedTaskReferences {
  sessionRefs?: TaskReference[];
  trustedSessionReferenceContexts?: TaskReferenceContext[];
}

class TaskLinkError extends Error {
  constructor(
    readonly state: Exclude<TaskLinkState, 'ready'>,
    readonly title: string | null = null,
  ) {
    super(`The linked task cannot be read: ${state}`);
  }
}

function failureState(error: unknown): Exclude<TaskLinkState, 'ready'> {
  if (error instanceof TaskLinkError) return error.state;
  if (isDeviceMissingChannelError(error)) return 'outdated';
  if (readHostErrorCode(error) === 'NOT_FOUND') return 'missing';
  // Only a computer that answered has refused; anything else may work once it is reached.
  return extractErrorCode(error) === 'IPC_ERROR' ? 'unreadable' : 'offline';
}

const isRow = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const isTextBlock = (block: unknown): boolean =>
  !isRow(block) || block.type === undefined || block.type === 'text';

function textBlocks(content: unknown): unknown {
  if (Array.isArray(content)) return content.filter(isTextBlock);
  return isTextBlock(content) ? content : null;
}

/** What the conversation shows of the message: no thinking, tool output or text the app wrote itself. */
function toMessage(row: Record<string, unknown>): TaskReferenceMessage | null {
  if (row.role !== 'user' && row.role !== 'assistant') return null;
  const shown = textBlocks(parseMessageContent(row.role, row.content));
  if (shown === null) return null;
  const content = flattenMessage({ ...row, content: shown } as unknown as RawMessage, 0)
    .flatMap((event) => (event.kind === 'user' || event.kind === 'assistant' ? [event.text] : []))
    .join('\n');
  if (!content.trim()) return null;
  const createdAt = parseMessageTimestamp(row.createdAt);
  return { role: row.role, content, ...(createdAt !== null ? { createdAt } : {}) };
}

/** Stored blocks that lost one end can no longer be told apart, and may hold thinking or tool output. */
function isCutStructure(content: unknown): boolean {
  const parsed = parseContent(content);
  return typeof parsed === 'string' && /^\s*[[{]|[\]}]\s*$/.test(parsed);
}

async function readSession(host: Host, deviceId: string, sessionId: string) {
  const lookup = classifyThreadSessionLookup(
    await host.controller.invoke(deviceId, 'local-db:sessions:get', [sessionId], {
      timeoutMs: READ_TIMEOUT_MS,
    }),
    sessionId,
  );
  if (lookup.status === 'unknown') throw new TaskLinkError('unreadable');
  if (lookup.status !== 'found') throw new TaskLinkError('missing');
  const { title } = lookup.session;
  return {
    title: (typeof title === 'string' && title.trim()) || null,
    clearedAt: parseMessageTimestamp(lookup.session.clearedAt),
  };
}

async function readMessage(host: Host, { deviceId, sessionId, messageClientId }: TaskReference) {
  const { title, clearedAt } = await readSession(host, deviceId, sessionId);
  try {
    const rows = await host.controller.invoke(
      deviceId,
      'local-db:messages:around-client-id',
      [sessionId, messageClientId, { radius: 0, contentCharLimit: MAX_TOKENS }],
      { timeoutMs: READ_TIMEOUT_MS },
    );
    const row = (unwrapMessages(rows) as unknown[])
      .filter(isRow)
      .find((entry) => entry.sessionId === sessionId && entry.clientId === messageClientId);
    if (!row || (clearedAt !== null && (parseMessageTimestamp(row.createdAt) ?? clearedAt) <= clearedAt)) {
      throw new TaskLinkError('missing', title);
    }
    const meta = isRow(row.agentMeta) ? row.agentMeta : {};
    const truncated = meta.remoteRowsTrimmed === true || meta.remoteContentTruncated === true;
    const message = truncated && isCutStructure(row.content) ? null : toMessage(row);
    if (!message) throw new TaskLinkError('unreadable', title);
    return { title, message, truncated };
  } catch (error) {
    throw new TaskLinkError(failureState(error), title);
  }
}

async function targetReadsReferences(host: Host, deviceId: string): Promise<boolean> {
  try {
    const answer = await host.controller.invoke(deviceId, CAPABILITY_CHANNEL, [], {
      timeoutMs: READ_TIMEOUT_MS,
    });
    return (
      isRow(answer) &&
      answer.supported === true &&
      typeof answer.version === 'number' &&
      answer.version >= 1
    );
  } catch (error) {
    // A computer that answered will not take them; one that did not may still.
    if (isDeviceMissingChannelError(error) || extractErrorCode(error) === 'IPC_ERROR') return false;
    throw error;
  }
}

export async function previewTaskLink(
  host: Host,
  targetDeviceId: string,
  link: { sessionId: string; messageClientId: string | null; deviceId: string },
): Promise<TaskLinkPreview> {
  const { sessionId, messageClientId, deviceId } = link;
  let title: string | null = null;
  try {
    ({ title } = messageClientId
      ? await readMessage(host, { sessionId, messageClientId, deviceId })
      : await readSession(host, deviceId, sessionId));
    // The message waits for a computer that is away, which says nothing about its version.
    const goesAlong =
      !messageClientId || (await targetReadsReferences(host, targetDeviceId).catch(() => true));
    return { title, state: goesAlong ? 'ready' : 'outdated' };
  } catch (error) {
    return {
      title: error instanceof TaskLinkError ? (error.title ?? title) : title,
      state: failureState(error),
    };
  }
}

export function estimateTokens(text: string): number {
  let wide = 0;
  let ascii = 0;
  for (const character of text) {
    if (character.charCodeAt(0) <= 0x7f) ascii += 1;
    else wide += 1;
  }
  return wide + Math.ceil(ascii / 4);
}

const splitsCharacter = (text: string, at: number): boolean =>
  at > 0 && at < text.length && (text.codePointAt(at - 1) ?? 0) > 0xffff;

function keepEnd(text: string, budget: number): string {
  if (budget <= 1) return '…';
  let low = 0;
  let high = text.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (estimateTokens(text.slice(text.length - middle)) <= budget - 1) low = middle;
    else high = middle - 1;
  }
  const start = text.length - low;
  return `…${text.slice(splitsCharacter(text, start) ? start + 1 : start)}`;
}

const payloadTokens = (references: readonly TaskReferenceContext[]): number =>
  estimateTokens(JSON.stringify({ version: 1, kind: 'quoted_session_references', references }));

/** The computer refuses the whole message when its references are over the budget. */
export function fitTaskReferences(contexts: TaskReferenceContext[]): TaskReferenceContext[] {
  let left = MAX_TOKENS;
  contexts.forEach((context, index) => {
    const budget = Math.max(1, Math.floor(left / (contexts.length - index)));
    for (const message of context.messages) {
      if (estimateTokens(message.content) > budget) {
        message.content = keepEnd(message.content, budget);
        context.truncated = true;
      }
      left -= Math.min(budget, estimateTokens(message.content));
    }
  });
  for (;;) {
    const excess = payloadTokens(contexts) - PAYLOAD_TOKENS;
    if (excess <= 0) return contexts;
    const longest = contexts.reduce((a, b) =>
      b.messages[0]!.content.length > a.messages[0]!.content.length ? b : a,
    );
    const message = longest.messages[0]!;
    if (message.content.length > 2) {
      const start = Math.min(message.content.length - 1, excess + 1);
      message.content = `…${message.content.slice(splitsCharacter(message.content, start) ? start + 1 : start)}`;
      longest.truncated = true;
      continue;
    }
    const titled = contexts.find((context) => context.title);
    if (!titled) return [];
    delete titled.title;
  }
}

/**
 * The messages of other tasks to send along. One that cannot be read is left out, and its link in the
 * text is all the agent gets. Throws only when the computer the message goes to cannot be reached.
 */
export async function loadTaskReferences(
  host: Host,
  targetDeviceId: string,
  references: readonly TaskReference[] | undefined,
): Promise<QueuedTaskReferences> {
  // The computer refuses a message to a shared task that names any other task.
  if (!references?.length || isSharedTaskPeer(targetDeviceId)) return {};
  if (!(await targetReadsReferences(host, targetDeviceId))) return {};
  const wanted = references.slice(0, MAX_TASK_REFERENCES);
  const read = await Promise.all(
    wanted.map(async (reference): Promise<TaskReferenceContext | null> => {
      try {
        const { title, message, truncated } = await readMessage(host, reference);
        const { sessionId, messageClientId, deviceId } = reference;
        const end = title && splitsCharacter(title, MAX_TITLE_LENGTH) ? MAX_TITLE_LENGTH - 1 : MAX_TITLE_LENGTH;
        return {
          sessionId,
          ...(title ? { title: title.slice(0, end) } : {}),
          source: 'device-link',
          deviceId,
          messageClientId,
          messages: [message],
          range: 'around-anchor',
          messageCount: 1,
          truncated,
        };
      } catch (error) {
        console.warn('[task-links] sending a link without its message', failureState(error));
        return null;
      }
    }),
  );
  const contexts = fitTaskReferences(read.filter((context) => context !== null));
  if (contexts.length === 0) return {};
  return {
    sessionRefs: contexts.map(({ sessionId, messageClientId, deviceId }) => ({
      sessionId,
      messageClientId,
      deviceId,
    })),
    trustedSessionReferenceContexts: contexts,
  };
}

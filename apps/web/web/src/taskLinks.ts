import { isSharedTaskPeer } from '@cindy/device-link';
import { buildTaskDeepLink } from '@cindy/maker-shared/brand-identity';
import { formatNaraUrl, parseNaraUrl } from './router';
import {
  encodeLinkComponent,
  isWholeLink,
  parseSessionDeepLink,
  SESSION_LINK_SOURCE,
  type SessionDeepLink,
} from './sessionDeepLink';
import { parseThreadKey } from './threadKey';

export const MAX_TASK_REFERENCES = 8;

/** A message of another task that goes along with a message, named in the composer. */
export interface TaskReference {
  sessionId: string;
  messageClientId: string;
  deviceId: string;
}

export interface TaskLink {
  key: string;
  sessionId: string;
  messageClientId: string | null;
  deviceId: string;
}

export interface TaskLinkContext {
  /** Where this page runs: links copied here start with it. */
  origin: string;
  /** The computer of a task in the list, for a link that names none. */
  deviceOf: (sessionId: string) => string | undefined;
  targetDeviceId: string;
}

// Copied web links are always percent-encoded, so one ends at a comma or where other text, such as Chinese, begins.
const LINK_RE = new RegExp(`${SESSION_LINK_SOURCE}|https?:\\/\\/[^\\s<>"'\`(),;[\\]\\u007f-\\uffff]+`, 'g');

function parseWebLink(url: string, origin: string): SessionDeepLink | null {
  if (!origin || !url.startsWith(`${origin}/`)) return null;
  try {
    const { pathname, search, hash } = new URL(url);
    const route = parseNaraUrl(pathname, search);
    // A link to a worker, a tab or a place on the page means more than its task, so it stays as it is.
    if ((route.kind !== 'threads' && route.kind !== 'buddy') || route.workerId || route.tabId) return null;
    if (hash && !hash.startsWith('#msg=')) return null;
    // The router ignores what follows in a path it knows.
    if (new URL(formatNaraUrl(route, ''), origin).pathname !== pathname) return null;
    const thread = route.threadId ? parseThreadKey(route.threadId) : null;
    if (!thread) return null;
    return {
      sessionId: thread.sessionId,
      deviceId: thread.executorId,
      messageClientId: hash.startsWith('#msg=') ? decodeURIComponent(hash.slice(5)) || null : null,
    };
  } catch {
    return null;
  }
}

const CODE_RE =
  /(`{3,})[^`][\s\S]*?(?:\1|$)|(`{1,2})(?!`)[^\n]*?[^`\n]\2(?!`)|(?:^|\n) {0,3}(~{3,})[^\n]*(?:\n(?! {0,3}\3~*[ \t]*(?:\n|$))[^\n]*)*(?:\n {0,3}\3~*[ \t]*(?=\n|$))?/g;
// The rest of a web address, which may hold a task link of its own. The next address after a comma is not part of it.
const ADDRESS_REST_RE = /(?:(?![,;][a-z-]+:\/\/)[^\s<>"'`\u007f-\uffff])*/y;

function matchLinks(source: string, origin: string) {
  // A sample or a log in code is not a link, here as in the conversation.
  const text = source.replace(CODE_RE, (code) => ' '.repeat(code.length));
  let addressEnd = 0;
  return [...text.matchAll(LINK_RE)].flatMap((match) => {
    const end = match.index + match[0].length;
    if (match.index < addressEnd) return [];
    // The sentence's punctuation and Markdown emphasis are not part of the link.
    const mark = /[_~]*$/.exec(text.slice(Math.max(0, match.index - 2), match.index))![0];
    const trimmed = match[0].replace(/[.,;:!?*]+$/, '');
    const url = mark && trimmed.endsWith(mark) ? trimmed.slice(0, -mark.length) : trimmed;
    const whole =
      isWholeLink(text, match.index, end) && !/^(?:\(|'[A-Za-z0-9])/.test(text.slice(end, end + 2));
    const web = url.startsWith('http');
    const link = !whole ? null : web ? parseWebLink(url, origin) : parseSessionDeepLink(url);
    if (!link) {
      if (web) {
        ADDRESS_REST_RE.lastIndex = end;
        addressEnd = end + ADDRESS_REST_RE.exec(text)![0].length;
      }
      return [];
    }
    // "local" is how a computer names itself, which says nothing here.
    const deviceId = link.deviceId === 'local' ? null : link.deviceId;
    return [{ start: match.index, url, link: { ...link, deviceId } }];
  });
}

export const taskLinkText = (text: string, origin: string): string =>
  text.includes('://') ? matchLinks(text, origin).map(({ url }) => url).join(' ') : '';

/** The computer of a listed task: the preferred one if it has the task, else the only one that has. */
export function findTaskDevice(
  threads: readonly { sessionId: string; executorId: string }[],
  sessionId: string,
  preferredDeviceId: string,
): string | undefined {
  const devices = new Set(
    threads.filter((thread) => thread.sessionId === sessionId).map((thread) => thread.executorId),
  );
  if (devices.has(preferredDeviceId)) return preferredDeviceId;
  return devices.size === 1 ? [...devices][0] : undefined;
}

export function readTaskLinks(
  text: string,
  { origin, deviceOf, targetDeviceId }: TaskLinkContext,
): TaskLink[] {
  const links = new Map<string, TaskLink>();
  for (const { link } of matchLinks(text, origin)) {
    const { sessionId, messageClientId } = link;
    const deviceId = link.deviceId ?? deviceOf(sessionId) ?? targetDeviceId;
    const key = `${deviceId}\u0000${sessionId}\u0000${messageClientId ?? ''}`;
    if (!links.has(key)) links.set(key, { key, sessionId, messageClientId, deviceId });
  }
  return [...links.values()];
}

function formatTaskLink(sessionId: string, messageClientId: string | null, deviceId: string | null): string {
  const [base, device] = buildTaskDeepLink(sessionId, deviceId).split('?');
  const query = [messageClientId && `message=${encodeLinkComponent(messageClientId)}`, device].filter(Boolean);
  return query.length > 0 ? `${base}?${query.join('&')}` : base!;
}

/**
 * Writes the links the way computers read them, naming the computer a task is known to be on. No computer
 * finds a shared task that way, so a link to one stays as it is and can still be followed.
 */
export function qualifyTaskLinks(
  text: string,
  { origin, deviceOf, targetDeviceId }: TaskLinkContext,
  attached: readonly TaskReference[] = [],
): string {
  const readFromTarget = ({ sessionId, messageClientId }: SessionDeepLink) =>
    attached.some(
      (ref) =>
        ref.deviceId === targetDeviceId &&
        ref.sessionId === sessionId &&
        ref.messageClientId === messageClientId,
    );
  let out = '';
  let cursor = 0;
  for (const { start, url, link } of matchLinks(text, origin)) {
    const deviceId =
      link.deviceId ?? deviceOf(link.sessionId) ?? (readFromTarget(link) ? targetDeviceId : null);
    if (deviceId && isSharedTaskPeer(deviceId)) continue;
    out += text.slice(cursor, start) + formatTaskLink(link.sessionId, link.messageClientId, deviceId);
    cursor = start + url.length;
  }
  return out + text.slice(cursor);
}

/** Whether the text alone still leads to a reference, so that editing the text does not lose it. */
export function textNamesReference(text: string, reference: TaskReference): boolean {
  const origin = globalThis.location?.origin ?? '';
  return readTaskLinks(text, { origin, deviceOf: () => undefined, targetDeviceId: '' }).some(
    (link) =>
      link.sessionId === reference.sessionId &&
      link.messageClientId === reference.messageClientId &&
      link.deviceId === reference.deviceId,
  );
}

export function readTaskReferences(value: unknown): TaskReference[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (ref): ref is TaskReference =>
      Boolean(ref) &&
      [ref.sessionId, ref.messageClientId, ref.deviceId].every(
        (id) => typeof id === 'string' && id.length > 0 && id.length <= 256,
      ),
  );
}

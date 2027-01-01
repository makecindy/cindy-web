import { isWithinOssAttachmentLimit } from './attachments';
import { detectPwaEnvironment } from './pwa';

export type UnreadableFileCode = 'NOT_READABLE_ERROR' | 'SECURITY_ERROR' | 'NOT_FOUND_ERROR';

export interface UnreadableFile {
  name: string;
  /** `denied`: the system refused. `gone`: a folder, or a file that moved or changed. */
  reason: 'denied' | 'gone';
}

const CODE_BY_ERROR_NAME: ReadonlyMap<unknown, UnreadableFileCode> = new Map([
  ['NotReadableError', 'NOT_READABLE_ERROR'],
  ['SecurityError', 'SECURITY_ERROR'],
  ['NotFoundError', 'NOT_FOUND_ERROR'],
]);

const CODES: ReadonlySet<unknown> = new Set(CODE_BY_ERROR_NAME.values());

/** A slow disk or a cloud placeholder must not hold up the composer. */
const PROBE_TIMEOUT_MS = 1_000;
const MAX_CONCURRENT_PROBES = 4;

/** Reads both the browser's own error and the coded one that crosses tabs. */
export function unreadableFileCode(error: unknown): UnreadableFileCode | null {
  if (typeof error !== 'object' || error === null) return null;
  const { name, code } = error as { name?: unknown; code?: unknown };
  if (CODES.has(code)) return code as UnreadableFileCode;
  return CODE_BY_ERROR_NAME.get(name) ?? null;
}

export function unreadableFileError(code: UnreadableFileCode): Error {
  return Object.assign(new Error(code), { code });
}

const provenReadable = new WeakSet<Blob>();

/** macOS shows a protected file's name and size, and refuses only when its bytes are read. */
export async function probeFile(file: Blob): Promise<UnreadableFileCode | null> {
  if (file.size <= 0) return null;
  try {
    await file.slice(0, 1).arrayBuffer();
    provenReadable.add(file);
    return null;
  } catch (error) {
    return unreadableFileCode(error);
  }
}

export function describeUnreadableFile(file: File, code: UnreadableFileCode): UnreadableFile {
  // A file that could be read before was not refused: it changed since.
  const gone = code === 'NOT_FOUND_ERROR' || provenReadable.has(file);
  return { name: file.name, reason: gone ? 'gone' : 'denied' };
}

/**
 * Checks files in order until `room` of them can be attached. The rest pass unchecked,
 * as does a file that is too slow; the upload checks each file again.
 */
export async function splitReadableFiles(
  files: readonly File[],
  room: number,
  timeoutMs = PROBE_TIMEOUT_MS,
): Promise<{ readable: File[]; unreadable: UnreadableFile[] }> {
  const readable: File[] = [];
  const unreadable: UnreadableFile[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      resolve(null);
    }, timeoutMs);
  });
  let next = 0;
  let left = room;
  while (next < files.length && left > 0 && !timedOut) {
    const batch = files.slice(next, next + Math.min(MAX_CONCURRENT_PROBES, left));
    next += batch.length;
    const codes = await Promise.all(batch.map((file) => Promise.race([probeFile(file), timeout])));
    batch.forEach((file, index) => {
      const code = codes[index];
      if (code) {
        unreadable.push(describeUnreadableFile(file, code));
        return;
      }
      readable.push(file);
      // An empty or oversized file is turned away later and takes no place.
      if (isWithinOssAttachmentLimit(file.size)) left -= 1;
    });
  }
  clearTimeout(timer);
  return { readable: [...readable, ...files.slice(next)], unreadable };
}

const BRAND_NAMES: ReadonlyMap<string, string> = new Map([
  ['Google Chrome', 'Google Chrome'],
  ['Microsoft Edge', 'Microsoft Edge'],
  ['Brave', 'Brave Browser'],
  ['Opera', 'Opera'],
  ['Vivaldi', 'Vivaldi'],
]);

/** The browser's name as macOS lists it, or null when it cannot be told apart. */
export function hostBrowserName(
  nav: {
    userAgent: string;
    userAgentData?: { brands?: readonly { brand: string }[] };
  } = navigator,
): string | null {
  const brands = nav.userAgentData?.brands;
  if (brands?.length) {
    for (const { brand } of brands) {
      const name = BRAND_NAMES.get(brand);
      if (name) return name;
    }
    return null;
  }
  const ua = nav.userAgent;
  if (/\bEdg\//.test(ua)) return 'Microsoft Edge';
  if (/\bOPR\//.test(ua)) return 'Opera';
  if (/\bVivaldi\//.test(ua)) return 'Vivaldi';
  if (/\bFirefox\//.test(ua)) return 'Firefox';
  if (/\bChrome\//.test(ua)) return 'Google Chrome';
  if (/\bVersion\/.*\bSafari\//.test(ua)) return 'Safari';
  return null;
}

export function fileAccessHost(): { isMac: boolean; isStandalone: boolean; browser: string | null } {
  const { isMac, isStandalone } = detectPwaEnvironment();
  return { isMac, isStandalone, browser: hostBrowserName() };
}

/**
 * Agents often write `[report.md](file:///Users/me/Library/Application Support/report.md)`. CommonMark
 * ends a destination at the first space, so the whole thing would be shown as raw text. This finds
 * the destination of such a link when it is clearly a local file.
 */
export interface SpacedFileDestination {
  url: string;
  /** Where the destination starts and ends in the text that was given. */
  start: number;
  end: number;
  /** Offset of the ")" that closes the link. */
  close: number;
}

/** Longer than any real path; keeps the look for a closing ")" short. */
export const MAX_SPACED_DESTINATION_CHARS = 2_048;

export const LOCAL_DESTINATION_START_RE = /^[ ]*(?:file:\/\/|~?\/(?!\/)|[a-z]:[\\/])/i;
const FILE_URL_RE = /^file:\/\//i;
const WINDOWS_RE = /^(?:file:\/{2,3})?[a-z]:[\\/]/i;
const TITLE_RE = /\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')$/;
const TITLE_THEN_CLOSE_RE = /(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*') *\)/y;
const TITLE_UNFINISHED_RE = /(?:"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?) *$/y;
const STANDARD_PAREN_TITLE_RE = /^\S+\s+\((?:\\.|[^()\\])*\)$/;
const PAREN_TITLE_RE = /\s+\((?:\\.|[^()\\])*\)$/;
const NAMED_FILE_RE = /\.[a-z0-9]{1,10}(?:[:#?][^/]*)?$/i;

export function isLocalFileDestination(url: string): boolean {
  return LOCAL_DESTINATION_START_RE.test(url);
}

/** Drops Markdown and shell escapes and settles the case of the scheme; in a Windows path a backslash is a separator and stays. */
export function unescapeFileDestination(raw: string): string {
  const url = raw.replace(FILE_URL_RE, 'file://');
  return WINDOWS_RE.test(url) ? url : url.replace(/\\([ -/:-@[-`{-~])/g, '$1');
}

// "/this or /that" in brackets is prose; a path has several segments and no space around "/".
function looksLikePosixPath(path: string): boolean {
  if (/\s\/|\/\s|\/\//.test(path)) return false;
  const separators = path.split('/').length - 1;
  if (path.startsWith('~/')) return separators >= 2 || NAMED_FILE_RE.test(path);
  return separators >= 3 || (separators === 2 && NAMED_FILE_RE.test(path));
}

// "(Draft)" after "a b.md" is a title; "(1)" in "a b (1).md" or "a b (1)" is part of the name.
function withoutTitle(inner: string): string {
  const plain = inner.replace(PAREN_TITLE_RE, '');
  return plain !== inner && NAMED_FILE_RE.test(plain) ? plain : inner.replace(TITLE_RE, '');
}

/**
 * Finds the ")" that closes the destination, past any title or balanced pair. `titleOpen` tells that
 * a title may have started before it, so that text still to come could move it.
 */
export function findDestinationEnd(text: string): { close: number; titleOpen: boolean } {
  const windows = WINDOWS_RE.test(text.trimStart());
  let depth = 0;
  let titleOpen = false;
  const limit = Math.min(text.length, MAX_SPACED_DESTINATION_CHARS);
  for (let index = 0; index < limit; index += 1) {
    const char = text[index]!;
    if (char < ' ') break;
    if (depth === 0 && (char === '"' || char === "'") && text[index - 1] === ' ') {
      TITLE_THEN_CLOSE_RE.lastIndex = index;
      if (TITLE_THEN_CLOSE_RE.test(text)) return { close: TITLE_THEN_CLOSE_RE.lastIndex - 1, titleOpen: false };
      TITLE_UNFINISHED_RE.lastIndex = index;
      titleOpen ||= TITLE_UNFINISHED_RE.test(text);
    }
    if (char === '\\' && !windows) index += 1;
    else if (char === '(') depth += 1;
    else if (char === ')' && depth-- === 0) return { close: index, titleOpen };
  }
  return { close: -1, titleOpen };
}

/** Reads the text right after "](". Null when the standard link syntax already covers it. */
export function matchSpacedFileDestination(text: string): SpacedFileDestination | null {
  if (!LOCAL_DESTINATION_START_RE.test(text)) return null;
  const start = text.length - text.trimStart().length;
  const windows = WINDOWS_RE.test(text.slice(start));
  const { close, titleOpen } = findDestinationEnd(text);
  if (close < 0 || titleOpen) return null;
  const inner = text.slice(start, close).trimEnd();
  if (STANDARD_PAREN_TITLE_RE.test(inner)) return null;
  const raw = withoutTitle(inner);
  if (!/\s/.test(raw)) return null;
  const url = unescapeFileDestination(raw);
  if (!windows && !FILE_URL_RE.test(url) && !looksLikePosixPath(url)) return null;
  return { url, start, end: start + raw.length, close };
}

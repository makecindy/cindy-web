import {
  parseDraftFrameAttrs,
  RichAnswerStream,
  richAnswerText,
  splitRichAnswer,
} from '@cindy/maker-shared/rich-answer';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { MARKDOWN_SYNTAX_PLUGINS } from '../markdownStreamBlocks';

// A reply without a fence name cannot hold a component block or a draft, so it skips the line scan.
export const mayHoldComponents = (text: string): boolean => /cindy-(?:ui|draft)/i.test(text);

const LINE_FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
const INDENTED_CODE_LINE_RE = /^(?: {4}| {0,3}\t)/;
const CINDY_UI_FENCE_RE = /(?:`{3,}|~{3,})\s*cindy-ui/i;
const CINDY_UI_INLINE_RE = /(?:^|[ \t])(?:`{3,}|~{3,})[ \t]*cindy-ui[ \t]*\{/i;
const DRAFT_ATTR_TOKEN_RE =
  /[ \t]+(title|width|align)=("(?:\\(?:[\s\S]|$)|[^"\\])*(?:"(?:…$)?(?=$|[ \t])|$)|'(?:\\(?:[\s\S]|$)|[^'\\])*(?:'(?:…$)?(?=$|[ \t])|$)|[^"'\s`][^\s`]*|(?=$|[ \t]))/iy;
const DRAFT_WIDTH_PRESETS = ['narrow', 'medium', 'wide'] as const;
const DRAFT_ALIGN_VALUES = ['left', 'center', 'right', 'justify'] as const;
const PARTIAL_JSON_ATTR_RE =
  /\{\s*(?:"(?:title|width|align)"\s*:\s*(?:"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?)\s*,\s*)*(?:"(?:title|width|align)"\s*:\s*(?:"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?)\s*|"(?:t|ti|tit|titl|title|w|wi|wid|widt|width|a|al|ali|alig|align)?(?:"\s*(?::\s*(?:"(?:\\.|[^"\\])*|-?\d*(?:\.\d*)?)?)?)?)?…?\s*$/iy;
const TILDE_CODE_LANG_RE = /^[a-zA-Z0-9_+-](?:[a-zA-Z0-9_+#.-]*[a-zA-Z0-9_+#-])?(?:[ \t]|$)/;
const RAW_HTML_OPEN_RE = /^<(pre|script|style|textarea)(?=[\t\r\n >]|\/>|$)/i;
const TYPE6_HTML_TAG_NAMES =
  'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
const TYPE6_HTML_BLOCK_OPEN_RE = new RegExp(
  `^<(${TYPE6_HTML_TAG_NAMES})(?=[\\t\\r\\n >]|\\/>|$)`,
  'i',
);
const HTML_BLOCK_CLOSE_TAG_RE = new RegExp(
  `<\\/(?:pre|script|style|textarea|${TYPE6_HTML_TAG_NAMES})[ \\t]*>`,
  'iy',
);
const VOID_HTML_BLOCK_TAGS = new Set([
  'base',
  'basefont',
  'col',
  'frame',
  'hr',
  'link',
  'param',
  'track',
]);
const FENCE_START_RE = /^ {0,3}(?:`{3,}|~{3,})/;
const MAX_SINGLE_LINE_REMARK_CHARS = 4_096;
const SINGLE_LINE_WINDOW_RADIUS = 1_536;
const MAX_SINGLE_LINE_WINDOW_BUDGET = 16_384;
const MIN_TAIL_REPARSE_CHAR_BUDGET = 16_384;

// ASCII-only folding keeps UTF-16 offsets identical to `source` (unlike `.toLowerCase()` on `İ`).
function asciiLower(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    out += code >= 65 && code <= 90 ? String.fromCharCode(code + 32) : text[i]!;
  }
  return out;
}

function isPartialDraftAttrValue(key: 'title' | 'width' | 'align', rawValue: string): boolean {
  const withoutEllipsis = rawValue.endsWith('…') ? rawValue.slice(0, -1) : rawValue;
  if (withoutEllipsis === '""' || withoutEllipsis === "''") return false;
  let value = withoutEllipsis;
  if (value.startsWith('"') || value.startsWith("'")) {
    const quote = value[0]!;
    value = value.length > 1 && value.endsWith(quote) ? value.slice(1, -1) : value.slice(1);
  }
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || key === 'title') return true;
  if (key === 'align') return DRAFT_ALIGN_VALUES.some((option) => option.startsWith(trimmed));
  return (
    DRAFT_WIDTH_PRESETS.some((option) => option.startsWith(trimmed)) ||
    /^\d{1,4}(?:c|ch|p|px)?$/.test(trimmed)
  );
}

function scanJsonObjectEnd(source: string, start: number): number {
  if (source[start] !== '{') return -1;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}' && --depth === 0) {
      return i + 1;
    }
  }
  return -1;
}

function findBacktickRun(
  source: string,
  from: number,
  exactLen: number,
  limit = source.length,
): number {
  let i = from;
  while (i < limit) {
    if (source[i] !== '`') {
      i += 1;
      continue;
    }
    const start = i;
    while (i < limit && source[i] === '`') i += 1;
    if (i - start === exactLen) return start;
  }
  return -1;
}

function findBacktickOutsideJsonString(source: string, from: number, exactLen: number): number {
  let inString = false;
  let escaped = false;
  for (let i = from; i < source.length; ) {
    const ch = source[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      inString = true;
      i += 1;
      continue;
    }
    if (ch === '`') {
      const runStart = i;
      while (i < source.length && source[i] === '`') i += 1;
      if (i - runStart === exactLen) return runStart;
      continue;
    }
    i += 1;
  }
  return -1;
}

function isClosingFenceLine(line: string, fenceChar: string, fenceCount: number): boolean {
  let i = 0;
  while (i < line.length && i < 3 && line[i] === ' ') i += 1;
  const runStart = i;
  while (i < line.length && line[i] === fenceChar) i += 1;
  if (i - runStart < fenceCount) return false;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch !== ' ' && ch !== '\t') return false;
    i += 1;
  }
  return true;
}

function createScanJsonEnd(source: string): (start: number) => number {
  let lastCloseBrace: number | undefined;
  const cache = new Map<number, number>();
  return (start: number) => {
    if (source[start] !== '{') return -1;
    lastCloseBrace ??= source.lastIndexOf('}');
    if (start >= lastCloseBrace) return -1;
    const cached = cache.get(start);
    if (cached !== undefined) return cached;
    const stack: number[] = [];
    let inString = false;
    let escaped = false;
    for (let i = start; i < source.length; i += 1) {
      const ch = source[i]!;
      if (inString) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === '"') inString = false;
      } else if (ch === '"') {
        inString = true;
      } else if (ch === '{') {
        stack.push(i);
      } else if (ch === '}') {
        const open = stack.pop();
        if (open !== undefined) {
          cache.set(open, i + 1);
          if (stack.length === 0) return i + 1;
        }
      }
    }
    while (stack.length > 0) cache.set(stack.pop()!, -1);
    return -1;
  };
}

function createBacktickFinder(source: string): (from: number, exactLen: number) => number {
  let lastOfLen: Map<number, number> | null = null;
  return (from: number, exactLen: number) => {
    if (!lastOfLen) {
      lastOfLen = new Map();
      for (let i = 0; i < source.length; ) {
        if (source[i] !== '`') {
          i += 1;
          continue;
        }
        const runStart = i;
        while (i < source.length && source[i] === '`') i += 1;
        lastOfLen.set(i - runStart, runStart);
      }
    }
    const last = lastOfLen.get(exactLen);
    if (last === undefined || from > last) return -1;
    return findBacktickRun(source, from, exactLen);
  };
}

function createTildeCloseFinder(source: string): (from: number, minLen: number) => number {
  const cache = new Map<number, { from: number; matchStart: number; closeEnd: number }>();
  return (from: number, minLen: number) => {
    const cached = cache.get(minLen);
    if (cached && from >= cached.from) {
      if (cached.closeEnd === -1) return -1;
      if (from <= cached.matchStart) return cached.closeEnd;
    }
    const closeEnd = findClosingTildeFence(source, from, minLen);
    let matchStart = -1;
    if (closeEnd !== -1) {
      matchStart = closeEnd;
      while (matchStart > from && source[matchStart - 1] === '~') matchStart -= 1;
    }
    cache.set(minLen, { from, matchStart, closeEnd });
    return closeEnd;
  };
}

function skipSingleLineDraftAttrs(
  source: string,
  start: number,
  clipped = false,
  scanJsonEnd: (start: number) => number = (pos) => scanJsonObjectEnd(source, pos),
): number {
  let pos = start;
  while (pos < source.length && (source[pos] === ' ' || source[pos] === '\t')) pos += 1;
  if (pos >= source.length) return source.length;

  if (source[pos] === '{') {
    const end = scanJsonEnd(pos);
    if (end !== -1) {
      const clippedJson = end === source.length - 1 && source[end] === '…';
      if (end === source.length || clippedJson || source[end] === ' ' || source[end] === '\t') {
        try {
          const parsed: unknown = JSON.parse(source.slice(pos, end));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const keys = Object.keys(parsed);
            const attrs = parseDraftFrameAttrs(source.slice(pos, end));
            if (
              keys.length > 0 &&
              keys.every(
                (k): k is 'title' | 'width' | 'align' =>
                  (k === 'title' || k === 'width' || k === 'align') && attrs[k] !== undefined,
              )
            ) {
              return clippedJson ? source.length : end;
            }
          }
        } catch {
          // Not a valid JSON attr object; keep as draft body.
        }
      }
      return start;
    }
    PARTIAL_JSON_ATTR_RE.lastIndex = pos;
    return PARTIAL_JSON_ATTR_RE.test(source) ? source.length : start;
  }

  let consumed = start;
  const seenKeys = new Set<string>();
  while (consumed < source.length) {
    DRAFT_ATTR_TOKEN_RE.lastIndex = consumed;
    const match = DRAFT_ATTR_TOKEN_RE.exec(source);
    if (!match) break;
    const key = match[1]!.toLowerCase() as 'title' | 'width' | 'align';
    if (seenKeys.has(key)) break;
    const val = match[2]!;
    const atEnd = consumed + match[0].length === source.length;
    const isPartialAtEnd =
      atEnd &&
      (clipped ||
        val === '' ||
        val.endsWith('…') ||
        (val.startsWith('"') && (val.length === 1 || !val.endsWith('"'))) ||
        (val.startsWith("'") && (val.length === 1 || !val.endsWith("'"))));
    if (
      isPartialAtEnd
        ? !isPartialDraftAttrValue(key, val)
        : parseDraftFrameAttrs(match[0].trim())[key] === undefined
    ) {
      break;
    }
    seenKeys.add(key);
    consumed += match[0].length;
  }
  return consumed;
}

function matchComponentFenceOpen(
  source: string,
  start: number,
  keyword: 'cindy-ui' | 'cindy-draft',
  allowLeadingSpaces: boolean,
): { fence: string; fenceChar: string; fenceLen: number; spaceAfterFence: number; afterOpen: number } | null {
  let p = start;
  if (allowLeadingSpaces) {
    let spaces = 0;
    while (p < source.length && source[p] === ' ' && spaces < 3) {
      p += 1;
      spaces += 1;
    }
  }
  const fenceChar = source[p];
  if (fenceChar !== '`' && fenceChar !== '~') return null;
  const fenceStart = p;
  while (p < source.length && source[p] === fenceChar) p += 1;
  const fenceLen = p - fenceStart;
  if (fenceLen < 3) return null;
  const spaceStart = p;
  while (p < source.length && (source[p] === ' ' || source[p] === '\t')) p += 1;
  const spaceAfterFence = p - spaceStart;
  if (asciiLower(source.slice(p, p + keyword.length)) !== keyword) return null;
  const afterOpen = p + keyword.length;
  if (
    keyword === 'cindy-draft' &&
    afterOpen < source.length &&
    source[afterOpen] !== ' ' &&
    source[afterOpen] !== '\t' &&
    !(source[afterOpen] === '…' && afterOpen + 1 === source.length)
  ) {
    return null;
  }
  return {
    fence: source.slice(fenceStart, fenceStart + fenceLen),
    fenceChar,
    fenceLen,
    spaceAfterFence,
    afterOpen,
  };
}

interface ScannedBlock {
  text: string;
  end: number;
}

/**
 * Scans one `cindy-ui` block starting at `start`, normalizes its JSON operations onto separate
 * lines without touching surrounding text, and delegates readable rendering to `richAnswerText`.
 */
function scanCindyUiBlock(
  source: string,
  start: number,
  opts: {
    allowLeadingSpaces: boolean;
    allowBareOpen: boolean;
    allowMultilineOpen?: boolean;
    clipped?: boolean;
    scanJsonEnd?: (start: number) => number;
  },
): ScannedBlock | null {
  const open = matchComponentFenceOpen(source, start, 'cindy-ui', opts.allowLeadingSpaces);
  if (!open) return null;

  const { fence, fenceChar, fenceLen, spaceAfterFence, afterOpen } = open;
  const scanJsonEnd = opts.scanJsonEnd ?? ((p: number) => scanJsonObjectEnd(source, p));
  let pos = afterOpen;
  while (pos < source.length && (source[pos] === ' ' || source[pos] === '\t')) pos += 1;

  if (pos === source.length) {
    return opts.allowBareOpen ? { text: '', end: source.length } : null;
  }
  if (source[pos] === '…' && pos + 1 === source.length) {
    return opts.allowBareOpen ? { text: '', end: source.length } : null;
  }
  if (source[pos] === '\n') {
    if (opts.allowBareOpen) {
      pos += 1;
    } else if (opts.allowMultilineOpen) {
      let peek = pos + 1;
      while (
        peek < source.length &&
        (source[peek] === ' ' || source[peek] === '\t' || source[peek] === '\n')
      ) {
        peek += 1;
      }
      if (source[peek] !== '{') return null;
      pos += 1;
    } else {
      return null;
    }
  } else if (source[pos] !== '{') {
    return null;
  }

  const opLines: string[] = [];
  let closed = false;
  let closeLen = 0;
  let closePrecededBySpace = false;
  let closeEllipsis = false;
  let hasTruncatedJsonOp = false;

  while (pos < source.length) {
    while (
      pos < source.length &&
      (source[pos] === ' ' || source[pos] === '\t' || source[pos] === '\n')
    ) {
      pos += 1;
    }
    if (pos >= source.length) break;

    if (source[pos] === fenceChar) {
      let runEnd = pos;
      while (runEnd < source.length && source[runEnd] === fenceChar) runEnd += 1;
      if (runEnd - pos >= fenceLen) {
        const precededBySpace =
          pos > afterOpen && (source[pos - 1] === ' ' || source[pos - 1] === '\t');
        const hasEllipsis = source[runEnd] === '…' && runEnd + 1 === source.length;
        if (hasEllipsis) {
          closeLen = runEnd - pos;
          closePrecededBySpace = precededBySpace;
          pos = runEnd + 1;
          closed = true;
          closeEllipsis = true;
          break;
        }
        if (!/^cindy-(?:ui|draft)\b/i.test(source.slice(runEnd, runEnd + 16))) {
          closeLen = runEnd - pos;
          closePrecededBySpace = precededBySpace;
          pos = runEnd;
          closed = true;
          break;
        }
      }
    }

    if (source[pos] === '{') {
      const objEnd = scanJsonEnd(pos);
      if (objEnd !== -1) {
        opLines.push(source.slice(pos, objEnd));
        pos = objEnd;
        continue;
      }
    }

    const nl = source.indexOf('\n', pos);
    if (nl !== -1) {
      opLines.push(source.slice(pos, nl));
      pos = nl + 1;
      continue;
    }
    if (
      fenceChar === '`' &&
      opLines.length === 0 &&
      !opts.allowBareOpen &&
      findBacktickOutsideJsonString(source, pos, fenceLen) !== -1
    ) {
      return null;
    }
    let isTruncatedJsonOpTail = false;
    if (source[pos] === '{') {
      let peek = pos + 1;
      while (peek < source.length && (source[peek] === ' ' || source[peek] === '\t')) peek += 1;
      isTruncatedJsonOpTail =
        source[peek] === '"' ||
        (source[peek] === '…' && peek + 1 === source.length) ||
        (Boolean(opts.clipped) && peek === source.length);
    }
    if (opLines.length === 0 && !opts.allowBareOpen && !isTruncatedJsonOpTail) {
      return null;
    }
    if (isTruncatedJsonOpTail) {
      hasTruncatedJsonOp = true;
    }
    opLines.push(source.slice(pos));
    pos = source.length;
  }

  const hadNewline = source.slice(start, pos).includes('\n');
  const closeAtBoundary =
    pos === source.length ||
    closeEllipsis ||
    source[pos] === ' ' ||
    source[pos] === '\t' ||
    source[pos] === '\n';
  if (
    fenceChar === '`' &&
    closed &&
    !hadNewline &&
    !opts.allowBareOpen &&
    closeLen === fenceLen &&
    (spaceAfterFence > 0 || !closePrecededBySpace || !closeAtBoundary)
  ) {
    return null;
  }

  const normalizedBlock = closed
    ? `${fence}cindy-ui\n${opLines.join('\n')}\n${fence}`
    : `${fence}cindy-ui\n${opLines.join('\n')}`;
  const rendered = richAnswerText(normalizedBlock).trim();
  if (!rendered && !hasTruncatedJsonOp && !opts.allowBareOpen) {
    const isClosedInlineBacktick = fenceChar === '`' && closed && !hadNewline;
    if (isClosedInlineBacktick || !closed) {
      const doc = new RichAnswerStream().update(opLines.join('\n'), true);
      if (doc.revision === 0) return null;
    }
  }
  const text = closeEllipsis ? (rendered ? `${rendered}…` : '…') : rendered;
  return { text, end: pos };
}

/**
 * Scans one collapsed single-line `cindy-draft` block starting at `start`, returning its unwrapped
 * body and end offset while leaving CommonMark inline code spans untouched.
 */
function scanCollapsedDraftBlock(
  source: string,
  start: number,
  opts: {
    clipped: boolean;
    midLine: boolean;
    allowLeadingSpaces: boolean;
    lower?: string;
    scanJsonEnd?: (start: number) => number;
    findBacktick?: (from: number, len: number) => number;
    lastCloseFence?: (fenceChar: string) => number;
    onTildeFail?: (fromPos: number, stopPos: number, maxFenceLen: number) => void;
  },
): ScannedBlock | null {
  const open = matchComponentFenceOpen(source, start, 'cindy-draft', opts.allowLeadingSpaces);
  if (!open) return null;

  const { fenceChar, fenceLen, spaceAfterFence } = open;
  if (opts.midLine && spaceAfterFence > 0) return null;
  let afterOpen = open.afterOpen;
  if (afterOpen === source.length - 1 && source[afterOpen] === '…') afterOpen = source.length;
  const scanJsonEnd = opts.scanJsonEnd ?? ((p: number) => scanJsonObjectEnd(source, p));
  const findBacktick =
    opts.findBacktick ?? ((from: number, len: number) => findBacktickRun(source, from, len));

  // For tilde fences, skip validated opening attributes before scanning for the closing fence so
  // quoted titles containing ` ~~~ ` (e.g. `title="Say ~~~ hello"`) are never mistaken for a close.
  const preAttrsEnd =
    fenceChar === '~'
      ? skipSingleLineDraftAttrs(source, afterOpen, opts.clipped, scanJsonEnd)
      : afterOpen;

  // Find the matching closing fence outside shorter inline code spans.
  let closeStart = -1;
  let closeEnd = -1;
  let closeEllipsis = '';
  let skippedBacktick = false;
  const lastFencePos = opts.lastCloseFence ? opts.lastCloseFence(fenceChar) : source.length;
  for (let i = preAttrsEnd; i <= lastFencePos && i < source.length; ) {
    const ch = source[i]!;
    if (ch === '`') {
      const runStart = i;
      while (i < source.length && source[i] === '`') i += 1;
      const runLen = i - runStart;
      if (fenceChar !== '`' || runLen < fenceLen) {
        const spanClose = findBacktick(i, runLen);
        if (spanClose !== -1) {
          skippedBacktick = true;
          i = spanClose + runLen;
        }
        continue;
      }
      const precededBySpace =
        runStart > afterOpen && (source[runStart - 1] === ' ' || source[runStart - 1] === '\t');
      const hasEllipsis = source[i] === '…' && i + 1 === source.length;
      const after = hasEllipsis ? i + 1 : i;
      const endsExcerpt = after === source.length;
      const atBoundary = endsExcerpt || source[after] === ' ' || source[after] === '\t';
      if (runLen === fenceLen && (spaceAfterFence > 0 || !precededBySpace || !atBoundary)) {
        return null;
      }
      if (precededBySpace && atBoundary) {
        if (!endsExcerpt || opts.midLine) {
          // Only split mid-line backtick drafts when a real body follows attrs (protects
          // `` ```cindy-draft title=Invite ``` is the syntax. `` inline code spans).
          const probeInner = source.slice(afterOpen, runStart);
          const probeAfterAttrs = skipSingleLineDraftAttrs(probeInner, 0, false);
          if (!probeInner.slice(probeAfterAttrs).trim()) return null;
        }
        closeStart = runStart;
        closeEnd = after;
        closeEllipsis = hasEllipsis ? '…' : '';
        break;
      }
      continue;
    }
    if (
      fenceChar === '~' &&
      ch === '~' &&
      (i === preAttrsEnd || source[i - 1] === ' ' || source[i - 1] === '\t')
    ) {
      const runStart = i;
      while (i < source.length && source[i] === '~') i += 1;
      if (i - runStart >= fenceLen) {
        let peek = i;
        while (peek < source.length && (source[peek] === ' ' || source[peek] === '\t')) peek += 1;
        const isCindyUi = opts.lower
          ? opts.lower.startsWith('cindy-ui', peek)
          : asciiLower(source.slice(peek, peek + 8)) === 'cindy-ui';
        if (isCindyUi) {
          let afterUi = peek + 8;
          while (
            afterUi < source.length &&
            (source[afterUi] === ' ' || source[afterUi] === '\t')
          ) {
            afterUi += 1;
          }
          if (source[afterUi] === '{') {
            if (!skippedBacktick) opts.onTildeFail?.(preAttrsEnd, runStart, i - runStart);
            return null;
          }
        }
        const hasEllipsis = source[i] === '…' && i + 1 === source.length;
        const after = hasEllipsis ? i + 1 : i;
        if (after === source.length || source[after] === ' ' || source[after] === '\t') {
          closeStart = runStart;
          closeEnd = after;
          closeEllipsis = hasEllipsis ? '…' : '';
          break;
        }
      }
      continue;
    }
    i += 1;
  }

  if (closeStart === -1 && opts.midLine) {
    if (!(opts.clipped || source.endsWith('…'))) {
      if (fenceChar === '~' && !skippedBacktick) {
        opts.onTildeFail?.(preAttrsEnd, source.length, Number.POSITIVE_INFINITY);
      }
      return null;
    }
    if (fenceChar === '~' && preAttrsEnd === afterOpen) return null;
  }

  const inner = source.slice(afterOpen, closeStart === -1 ? source.length : closeStart);
  const afterAttrs =
    fenceChar === '~'
      ? preAttrsEnd - afterOpen
      : skipSingleLineDraftAttrs(inner, 0, closeStart === -1 && opts.clipped);
  let body = inner.slice(afterAttrs).trim();
  if (closeStart !== -1) {
    // A completed draft whose sole content is a JSON object matching attr keys (e.g.
    // `~~~cindy-draft {"title":"Example"} ~~~`) keeps its JSON body rather than vanishing.
    if (!body && inner.slice(0, afterAttrs).trimStart().startsWith('{')) {
      body = inner.slice(0, afterAttrs).trim();
    }
    const text = closeEllipsis ? (body ? `${body}${closeEllipsis}` : closeEllipsis) : body;
    return { text, end: closeEnd };
  }
  if (opts.midLine) {
    if (
      !(opts.clipped || source.endsWith('…')) ||
      afterAttrs === 0 ||
      CINDY_UI_INLINE_RE.test(body)
    ) {
      return null;
    }
  }
  return { text: body, end: source.length };
}

function findLastClosingTildePos(source: string, lower: string): number {
  let i = source.length - 1;
  if (i >= 0 && source[i] === '…') i -= 1;
  while (i >= 0) {
    if (source[i] !== '~') {
      i -= 1;
      continue;
    }
    const runEnd = i + 1;
    while (i >= 0 && source[i] === '~') i -= 1;
    const runStart = i + 1;
    if (runEnd - runStart < 3) continue;
    const precededBySpace =
      runStart > 0 && (source[runStart - 1] === ' ' || source[runStart - 1] === '\t');
    if (!precededBySpace) continue;
    const hasEllipsis = source[runEnd] === '…' && runEnd + 1 === source.length;
    const after = hasEllipsis ? runEnd + 1 : runEnd;
    if (after === source.length || source[after] === ' ' || source[after] === '\t') {
      return runStart;
    }
    if (lower.startsWith('cindy-ui', runEnd)) {
      let afterUi = runEnd + 8;
      while (afterUi < source.length && (source[afterUi] === ' ' || source[afterUi] === '\t')) {
        afterUi += 1;
      }
      if (source[afterUi] === '{') return runStart;
    }
  }
  return -1;
}

function hasFenceCloseBefore(
  source: string,
  from: number,
  limit: number,
  fenceChar: string,
  minLen: number,
  findBacktick: (from: number, len: number) => number,
): boolean {
  for (let i = from; i < limit; ) {
    const ch = source[i]!;
    if (ch === '`') {
      const runStart = i;
      while (i < source.length && source[i] === '`') i += 1;
      const runLen = i - runStart;
      if (fenceChar !== '`' || runLen < minLen) {
        const close = findBacktick(i, runLen);
        if (close !== -1) i = close + runLen;
        continue;
      }
      if (
        runStart > from &&
        (source[runStart - 1] === ' ' || source[runStart - 1] === '\t')
      ) {
        return true;
      }
      continue;
    }
    if (ch !== fenceChar) {
      i += 1;
      continue;
    }
    const runStart = i;
    while (i < limit && source[i] === fenceChar) i += 1;
    if (
      i - runStart >= minLen &&
      runStart > from &&
      (source[runStart - 1] === ' ' || source[runStart - 1] === '\t')
    ) {
      return true;
    }
  }
  return false;
}

function findClosingTildeFence(source: string, from: number, minLen: number): number {
  let i = from;
  while (i < source.length) {
    if (source[i] !== '~') {
      i += 1;
      continue;
    }
    const runStart = i;
    while (i < source.length && source[i] === '~') i += 1;
    const precededBySpace = runStart > from && (source[runStart - 1] === ' ' || source[runStart - 1] === '\t');
    const atEnd = i === source.length || source[i] === ' ' || source[i] === '\t';
    if (i - runStart >= minLen && precededBySpace && atEnd) return i;
  }
  return -1;
}

/**
 * Single-pass left-to-right scanner for collapsed single-line excerpts. Reuses the shared
 * `remark-parse` + `MARKDOWN_SYNTAX_PLUGINS` parser to protect Markdown metadata (HTML, images,
 * link targets/titles, definitions, math, and code spans) while unwrapping real components in O(n).
 */
function scanCollapsedLine(
  line: string,
  opts: { clipped: boolean; unwrapDrafts: boolean },
): string | null {
  if (INDENTED_CODE_LINE_RE.test(line)) return null;

  const lower = asciiLower(line);
  const lastComponentPos = Math.max(
    lower.lastIndexOf('cindy-ui'),
    lower.lastIndexOf('cindy-draft'),
  );
  if (lastComponentPos === -1) return null;

  const scanJsonEnd = createScanJsonEnd(line);
  const findBacktick = createBacktickFinder(line);
  const findTildeClose = createTildeCloseFinder(line);
  const lastCloseFenceCache = new Map<string, number>();
  const lastCloseFence = (fenceChar: string): number => {
    let pos = lastCloseFenceCache.get(fenceChar);
    if (pos === undefined) {
      pos =
        fenceChar === '~'
          ? findLastClosingTildePos(line, lower)
          : line.lastIndexOf(fenceChar.repeat(3));
      lastCloseFenceCache.set(fenceChar, pos);
    }
    return pos;
  };
  const tildeDraftFails: Array<{
    from: number;
    stopPos: number;
    minFenceLen: number;
    maxFenceLen: number;
  }> = [];
  const scanCollapsedDraftWithCache = (
    pos: number,
    midLine: boolean,
  ): { block: ScannedBlock | null; open: ReturnType<typeof matchComponentFenceOpen> } => {
    const open = matchComponentFenceOpen(line, pos, 'cindy-draft', false);
    if (!open) return { block: null, open: null };
    if (open.fenceChar === '~' && midLine && tildeDraftFails.length > 0) {
      const attrsEnd = skipSingleLineDraftAttrs(line, open.afterOpen, opts.clipped, scanJsonEnd);
      for (let k = tildeDraftFails.length - 1; k >= 0; k -= 1) {
        const fail = tildeDraftFails[k]!;
        if (
          attrsEnd >= fail.from &&
          attrsEnd < fail.stopPos &&
          open.fenceLen >= fail.minFenceLen &&
          open.fenceLen <= fail.maxFenceLen
        ) {
          return { block: null, open };
        }
      }
    }
    let failFrom = -1;
    let failStop = -1;
    let failMaxLen = -1;
    const block = scanCollapsedDraftBlock(line, pos, {
      clipped: opts.clipped,
      midLine,
      allowLeadingSpaces: false,
      lower,
      scanJsonEnd,
      findBacktick,
      lastCloseFence,
      onTildeFail: (fromPos, stopPos, maxFenceLen) => {
        failFrom = fromPos;
        failStop = stopPos;
        failMaxLen = maxFenceLen;
      },
    });
    if (!block && open.fenceChar === '~' && midLine && failStop !== -1) {
      const prev = tildeDraftFails[tildeDraftFails.length - 1];
      if (
        prev &&
        prev.stopPos === failStop &&
        prev.minFenceLen === open.fenceLen &&
        prev.maxFenceLen === failMaxLen
      ) {
        prev.from = Math.min(prev.from, failFrom);
      } else {
        if (tildeDraftFails.length >= 16) tildeDraftFails.shift();
        tildeDraftFails.push({
          from: failFrom,
          stopPos: failStop,
          minFenceLen: open.fenceLen,
          maxFenceLen: failMaxLen,
        });
      }
    }
    return { block, open };
  };
  const findStraddlingComponentEnd = (
    searchStart: number,
    searchEnd: number,
    boundaryEnd: number,
  ): number => {
    if (searchStart >= searchEnd || !mayHoldComponents(line.slice(searchStart, searchEnd))) {
      return -1;
    }
    for (let p = searchStart; p < searchEnd; p += 1) {
      const c = line[p]!;
      if (
        c === '\\' &&
        p + 1 < searchEnd &&
        (line[p + 1] === '`' || line[p + 1] === '~' || line[p + 1] === '\\')
      ) {
        p += 1;
        continue;
      }
      if ((c !== '`' && c !== '~') || (p > 0 && line[p - 1] === c)) continue;
      const atWs = p === 0 || line[p - 1] === ' ' || line[p - 1] === '\t';
      let probe: ScannedBlock | null = null;
      let isDraftProbe = false;
      let draftFenceLen = 0;
      let draftAttrsEnd = -1;
      if (atWs && opts.unwrapDrafts) {
        const { block, open: draftOpen } = scanCollapsedDraftWithCache(p, true);
        if (block && draftOpen) {
          probe = block;
          isDraftProbe = true;
          draftFenceLen = draftOpen.fenceLen;
          draftAttrsEnd = skipSingleLineDraftAttrs(
            line,
            draftOpen.afterOpen,
            opts.clipped,
            scanJsonEnd,
          );
        }
      }
      if (!probe) {
        probe = scanCindyUiBlock(line, p, {
          allowLeadingSpaces: false,
          allowBareOpen: false,
          clipped: opts.clipped,
          scanJsonEnd,
        });
      }
      if (probe) {
        if (probe.end > boundaryEnd) {
          if (
            !isDraftProbe ||
            draftAttrsEnd >= boundaryEnd ||
            !hasFenceCloseBefore(line, draftAttrsEnd, boundaryEnd, c, draftFenceLen, findBacktick)
          ) {
            return probe.end;
          }
        }
        p = probe.end - 1;
        continue;
      }
      if (c === '`') {
        const runStart = p;
        while (p < searchEnd && line[p] === '`') p += 1;
        const runLen = p - runStart;
        const close = findBacktick(p, runLen);
        if (close !== -1) {
          p = Math.min(searchEnd, close + runLen) - 1;
        } else {
          p -= 1;
        }
      }
    }
    return -1;
  };
  const htmlScanner = createSingleLineHtmlScanner(line, lower, findStraddlingComponentEnd);

  let protectedRanges = collectSingleLineProtectedRanges(
    line,
    lower,
    0,
    htmlScanner,
    findStraddlingComponentEnd,
  ).ranges;
  let rangeIndex = 0;
  let pendingHtmlRanges: TextRange[] = [];
  let pendingHtmlIndex = 0;
  let remainingReparseChars = Math.max(MIN_TAIL_REPARSE_CHAR_BUDGET, line.length * 4);
  const setProtectedRanges = (nextRanges: TextRange[]): void => {
    protectedRanges = nextRanges;
    rangeIndex = 0;
    pendingHtmlRanges = [];
    pendingHtmlIndex = 0;
  };
  const currentProtectedRangeAt = (offset: number): TextRange | null => {
    while (
      pendingHtmlIndex < pendingHtmlRanges.length &&
      pendingHtmlRanges[pendingHtmlIndex]![1] <= offset
    ) {
      pendingHtmlIndex += 1;
    }
    if (pendingHtmlIndex < pendingHtmlRanges.length) {
      const candidate = pendingHtmlRanges[pendingHtmlIndex]!;
      if (offset >= candidate[0]) return candidate;
    }
    while (rangeIndex < protectedRanges.length && protectedRanges[rangeIndex]![1] <= offset) {
      rangeIndex += 1;
    }
    if (rangeIndex < protectedRanges.length) {
      const candidate = protectedRanges[rangeIndex]!;
      if (offset >= candidate[0]) return candidate;
    }
    return null;
  };
  const refreshRangesPast = (
    consumedStart: number,
    consumedEnd: number,
    afterComponent: boolean,
  ): void => {
    if (consumedEnd > lastComponentPos) {
      setProtectedRanges([]);
      return;
    }
    while (rangeIndex < protectedRanges.length && protectedRanges[rangeIndex]![1] <= consumedStart) {
      rangeIndex += 1;
    }
    let crossed: TextRange | undefined;
    for (let idx = rangeIndex; idx < protectedRanges.length; idx += 1) {
      const range = protectedRanges[idx]!;
      if (range[0] >= consumedEnd) break;
      if (range[0] >= consumedStart && range[1] > consumedEnd) {
        crossed = range;
        break;
      }
    }
    const leadingHtml = htmlScanner.consumeLeadingBlocks(consumedEnd);
    const tailStart = leadingHtml.cursor;
    let next = tailStart;
    while (next < line.length && (line[next] === ' ' || line[next] === '\t')) next += 1;
    const afterContainer = skipBlockContainerPrefixes(line, next);
    const startsDefinition =
      afterComponent &&
      afterContainer < line.length &&
      hasDefinitionHeaderAt(line, afterContainer);

    if (!crossed && !startsDefinition) {
      if (leadingHtml.ranges.length > 0) {
        while (rangeIndex < protectedRanges.length && protectedRanges[rangeIndex]![0] < tailStart) {
          rangeIndex += 1;
        }
        pendingHtmlRanges = leadingHtml.ranges;
        pendingHtmlIndex = 0;
      }
      return;
    }

    if (crossed?.[2] === 'fencedCode') {
      if (afterContainer >= line.length || afterContainer > lastComponentPos) {
        setProtectedRanges(leadingHtml.ranges);
        return;
      }
      if (line.startsWith('~~~', afterContainer) || line.startsWith('```', afterContainer)) {
        setProtectedRanges([...leadingHtml.ranges, [afterContainer, line.length, 'fencedCode']]);
        return;
      }
    }

    if (remainingReparseChars > 0) {
      const reparsed = collectSingleLineProtectedRanges(
        line.slice(tailStart),
        lower.slice(tailStart),
        tailStart,
        htmlScanner,
        findStraddlingComponentEnd,
        true,
        remainingReparseChars,
      );
      remainingReparseChars -= reparsed.parsedChars;
      const surviving: TextRange[] = [];
      for (let idx = rangeIndex; idx < protectedRanges.length; idx += 1) {
        const range = protectedRanges[idx]!;
        if (range[0] >= tailStart && range[2] === 'other') surviving.push(range);
      }
      setProtectedRanges(
        leadingHtml.ranges.length > 0 || surviving.length > 0
          ? normalizeRanges([...leadingHtml.ranges, ...reparsed.ranges, ...surviving])
          : reparsed.ranges,
      );
    } else {
      while (rangeIndex < protectedRanges.length && protectedRanges[rangeIndex]![0] < tailStart) {
        rangeIndex += 1;
      }
      pendingHtmlRanges = leadingHtml.ranges;
      pendingHtmlIndex = 0;
    }
  };

  const segments: string[] = [];
  let matched = false;
  let proseStart = 0;
  let hasProse = false;
  let atBlockBoundary = true;
  let justSkippedContainer = false;
  let justSkippedProtectedBlock = false;
  let ignoredRange: TextRange | null = null;

  let i = 0;
  while (i < line.length && i < 3 && line[i] === ' ') i += 1;

  while (i < line.length) {
    if (i > lastComponentPos) break;
    if (atBlockBoundary) {
      while (i < line.length && (line[i] === ' ' || line[i] === '\t')) i += 1;
      if (i >= line.length) break;
      const afterContainer = skipBlockContainerPrefixes(line, i);
      if (
        afterContainer > i &&
        afterContainer < line.length &&
        (line[afterContainer] === '~' || line[afterContainer] === '`')
      ) {
        hasProse = true;
        i = afterContainer;
        justSkippedContainer = true;
      }
      atBlockBoundary = false;
    }

    const rawProtectedRange = currentProtectedRangeAt(i);
    const protectedRange: TextRange | null =
      rawProtectedRange === ignoredRange ? null : rawProtectedRange;
    if (protectedRange) {
      if (
        protectedRange[2] === 'other' &&
        protectedRange[0] === i &&
        findStraddlingComponentEnd(
          protectedRange[0] + 1,
          protectedRange[1],
          protectedRange[1],
        ) !== -1
      ) {
        ignoredRange = protectedRange;
        justSkippedContainer = false;
        justSkippedProtectedBlock = false;
        hasProse = true;
        i += 1;
        continue;
      }
      if (
        (protectedRange[2] !== 'inlineCode' && protectedRange[2] !== 'fencedCode') ||
        protectedRange[0] < i
      ) {
        justSkippedContainer = false;
        justSkippedProtectedBlock = true;
        hasProse = true;
        i = protectedRange[1];
        atBlockBoundary = true;
        continue;
      }
    }

    const ch = line[i]!;
    const atLineStart = i <= 3 && /^ *$/.test(line.slice(0, i));
    const wasContainer = justSkippedContainer;
    const wasProtectedBlock = justSkippedProtectedBlock;
    const atWhitespaceBoundary = atLineStart || line[i - 1] === ' ' || line[i - 1] === '\t';
    const atBoundary = atWhitespaceBoundary || wasContainer || wasProtectedBlock;
    justSkippedContainer = false;
    justSkippedProtectedBlock = false;

    if ((ch === '`' || ch === '~') && (i === 0 || line[i - 1] !== ch)) {
      const atBlockStart = !hasProse;
      let block: ScannedBlock | null = null;
      if (atWhitespaceBoundary && opts.unwrapDrafts) {
        block = scanCollapsedDraftWithCache(i, !atBlockStart).block;
      }
      if (!block) {
        block = scanCindyUiBlock(line, i, {
          allowLeadingSpaces: false,
          allowBareOpen: atWhitespaceBoundary && atBlockStart,
          clipped: opts.clipped,
          scanJsonEnd,
        });
      }
      if (block) {
        const blockStart = i;
        matched = true;
        const prefix = line.slice(proseStart, i).trim();
        if (prefix) segments.push(prefix);
        if (block.text) segments.push(block.text);
        i = block.end;
        proseStart = i;
        hasProse = false;
        atBlockBoundary = true;
        refreshRangesPast(blockStart, block.end, true);
        continue;
      }
    }

    if (protectedRange && protectedRange[2] !== 'fencedCode') {
      hasProse = true;
      i = protectedRange[1];
      continue;
    }

    if (
      ch === '\\' &&
      i + 1 < line.length &&
      (line[i + 1] === '`' || line[i + 1] === '~' || line[i + 1] === '\\')
    ) {
      hasProse = true;
      i += 2;
      continue;
    }

    if (ch === '`') {
      hasProse = true;
      const runStart = i;
      while (i < line.length && line[i] === '`') i += 1;
      const close = findBacktick(i, i - runStart);
      if (close !== -1) i = close + (i - runStart);
      if (protectedRange?.[2] === 'fencedCode') refreshRangesPast(runStart, i, false);
      continue;
    }

    if (ch === '~' && atBoundary) {
      const atBlockStart = !hasProse || wasContainer;
      const runStart = i;
      while (i < line.length && line[i] === '~') i += 1;
      const runLen = i - runStart;
      const afterTildes = line.slice(i, i + 32);
      const isLabelledCodeFence =
        runLen >= 3 &&
        TILDE_CODE_LANG_RE.test(afterTildes) &&
        !/^cindy-(?:ui|draft)\b/i.test(afterTildes);
      const isUnlabelledBlockFence =
        atBlockStart &&
        runLen >= 3 &&
        (i === line.length || line[i] === ' ' || line[i] === '\t');
      if (runLen >= 4 || isLabelledCodeFence || isUnlabelledBlockFence) {
        const closeEnd = findTildeClose(i, runLen);
        if (closeEnd !== -1) {
          hasProse = true;
          i = closeEnd;
          atBlockBoundary = true;
          refreshRangesPast(runStart, closeEnd, false);
        } else if (
          isUnlabelledBlockFence ||
          isLabelledCodeFence ||
          opts.clipped ||
          line.endsWith('…')
        ) {
          hasProse = true;
          i = line.length;
        } else {
          hasProse = true;
          if (protectedRange?.[2] === 'fencedCode') refreshRangesPast(runStart, i, false);
        }
      } else {
        hasProse = true;
        if (protectedRange?.[2] === 'fencedCode') refreshRangesPast(runStart, i, false);
      }
      continue;
    }

    if (ch !== ' ' && ch !== '\t') hasProse = true;
    i += 1;
  }

  if (!matched) return null;
  const tail = line.slice(proseStart).trim();
  if (tail) segments.push(tail);
  return segments.join('\n');
}

function flushTrimmedLines(lines: string[], target: string[]): void {
  let first = 0;
  let last = lines.length - 1;
  while (first <= last && !lines[first]!.trim()) first += 1;
  while (last >= first && !lines[last]!.trim()) last -= 1;
  if (first <= last) {
    target.push(lines.slice(first, last + 1).join('\n'));
  }
  lines.length = 0;
}

type TextRange = readonly [
  start: number,
  end: number,
  kind: 'code' | 'fencedCode' | 'inlineCode' | 'other',
];

interface MdastNode {
  type: string;
  lang?: string | null;
  value?: string;
  position?: { start?: { offset?: number }; end?: { offset?: number } };
  children?: readonly MdastNode[];
}

let markdownExcerptParser: ReturnType<typeof buildMarkdownExcerptParser> | null = null;

function buildMarkdownExcerptParser() {
  return unified().use(remarkParse).use(MARKDOWN_SYNTAX_PLUGINS).freeze();
}

function getMarkdownExcerptParser() {
  if (!markdownExcerptParser) markdownExcerptParser = buildMarkdownExcerptParser();
  return markdownExcerptParser;
}

function parseMarkdownSafe(input: string): MdastNode | null {
  try {
    return getMarkdownExcerptParser().parse(input) as unknown as MdastNode;
  } catch {
    return null;
  }
}

const PROTECTED_NON_CODE_TYPES = new Set([
  'html',
  'image',
  'imageReference',
  'definition',
  'math',
]);

function skipBlockContainerPrefixes(source: string, from: number): number {
  let p = from;
  while (p < source.length) {
    const start = p;
    let spaces = 0;
    while (p < source.length && source[p] === ' ' && spaces < 3) {
      p += 1;
      spaces += 1;
    }
    if (source[p] === '>') {
      p += 1;
      if (source[p] === ' ' || source[p] === '\t') p += 1;
      continue;
    }
    if (
      (source[p] === '-' ||
        source[p] === '*' ||
        source[p] === '+' ||
        source[p] === '•' ||
        source[p] === '◦' ||
        source[p] === '▪') &&
      (source[p + 1] === ' ' || source[p + 1] === '\t')
    ) {
      let q = p + 1;
      let ws = 0;
      if (source[q] === '\t') {
        q += 1;
      } else {
        while (q < source.length && source[q] === ' ' && ws < 4) {
          q += 1;
          ws += 1;
        }
      }
      if (q < source.length && (source[q] === ' ' || source[q] === '\t')) return start;
      p = q;
      continue;
    }
    if (source[p] !== undefined && source[p]! >= '0' && source[p]! <= '9') {
      let d = p;
      while (d < source.length && d - p < 9 && source[d]! >= '0' && source[d]! <= '9') d += 1;
      if (
        (source[d] === '.' || source[d] === ')') &&
        (source[d + 1] === ' ' || source[d + 1] === '\t')
      ) {
        let q = d + 1;
        let ws = 0;
        if (source[q] === '\t') {
          q += 1;
        } else {
          while (q < source.length && source[q] === ' ' && ws < 4) {
            q += 1;
            ws += 1;
          }
        }
        if (q < source.length && (source[q] === ' ' || source[q] === '\t')) return start;
        p = q;
        continue;
      }
    }
    return source[p] !== ' ' && source[p] !== '\t' ? p : start;
  }
  return p;
}

function findHtmlOpenTagEnd(
  source: string,
  start: number,
): { end: number; selfClosing: boolean } | null {
  if (source[start] !== '<') return null;
  let p = start + 1;
  if (p >= source.length || !/[a-zA-Z]/.test(source[p]!)) return null;
  while (p < source.length && /[a-zA-Z0-9-]/.test(source[p]!)) p += 1;
  let inUnquotedValue = false;
  while (p < source.length) {
    const ch = source[p]!;
    if (ch === '>') return { end: p + 1, selfClosing: false };
    if (ch === '/' && source[p + 1] === '>' && !inUnquotedValue) {
      return { end: p + 2, selfClosing: true };
    }
    if (ch === '<') return null;
    if (ch === '"' || ch === "'") {
      const close = source.indexOf(ch, p + 1);
      if (close === -1) return null;
      p = close + 1;
      inUnquotedValue = false;
      continue;
    }
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      inUnquotedValue = false;
    } else if (ch === '=') {
      p += 1;
      while (
        p < source.length &&
        (source[p] === ' ' || source[p] === '\t' || source[p] === '\n' || source[p] === '\r')
      ) {
        p += 1;
      }
      if (p < source.length && source[p] !== '"' && source[p] !== "'") {
        inUnquotedValue = true;
      }
      continue;
    }
    p += 1;
  }
  return null;
}

function findHtmlCommentEnd(source: string, start: number): number {
  if (source.startsWith('<!-->', start)) return start + 5;
  if (source.startsWith('<!--->', start)) return start + 6;
  const idx = source.indexOf('-->', start + 4);
  return idx === -1 ? -1 : idx + 3;
}

function hasDefinitionHeaderAt(source: string, start: number): boolean {
  if (source[start] !== '[') return false;
  const limit = Math.min(source.length, start + 1001);
  for (let p = start + 1; p < limit; p += 1) {
    const ch = source[p]!;
    if (ch === '\\' && p + 1 < limit) {
      p += 1;
      continue;
    }
    if (ch === ']') return source[p + 1] === ':';
    if (ch === '[') return false;
  }
  return false;
}

function findRawTagClose(
  source: string,
  lower: string,
  from: number,
  tag: string,
): number {
  if (tag === 'pre') {
    let i = from;
    while (i < source.length) {
      const lt = source.indexOf('<', i);
      if (lt === -1) return -1;
      if (source.startsWith('<!--', lt)) {
        const commentEnd = findHtmlCommentEnd(source, lt);
        if (commentEnd === -1) return -1;
        i = commentEnd;
        continue;
      }
      if (source[lt + 1] === '/' && lower.startsWith('pre', lt + 2)) {
        let p = lt + 5;
        while (p < source.length && (source[p] === ' ' || source[p] === '\t')) p += 1;
        if (source[p] === '>') return p + 1;
      }
      const nestedOpen = findHtmlOpenTagEnd(source, lt);
      if (nestedOpen) {
        i = nestedOpen.end;
        continue;
      }
      i = lt + 1;
    }
    return -1;
  }
  const needle = `</${tag}`;
  let search = from;
  while (search < source.length) {
    const closeIdx = lower.indexOf(needle, search);
    if (closeIdx === -1) return -1;
    let p = closeIdx + needle.length;
    while (p < source.length && (source[p] === ' ' || source[p] === '\t')) p += 1;
    if (source[p] === '>') return p + 1;
    search = closeIdx + 1;
  }
  return -1;
}

interface SingleLineHtmlScanner {
  consumeLeadingBlocks: (from: number) => { ranges: TextRange[]; cursor: number };
}

function createSingleLineHtmlScanner(
  source: string,
  lower: string,
  findStraddlingComponentEnd: (
    searchStart: number,
    searchEnd: number,
    boundaryEnd: number,
  ) => number,
): SingleLineHtmlScanner {
  const lastCloseByTag = new Map<string, number>();
  const getLastClose = (tag: string): number => {
    let pos = lastCloseByTag.get(tag);
    if (pos === undefined) {
      pos = lower.lastIndexOf(`</${tag}`);
      lastCloseByTag.set(tag, pos);
    }
    return pos;
  };
  const type6CloseCache = new Map<number, number>();

  const findBlockEnd = (start: number): number | null => {
    const rawOpen = RAW_HTML_OPEN_RE.exec(source.slice(start, start + 12));
    if (rawOpen) {
      const openTag = findHtmlOpenTagEnd(source, start);
      if (!openTag) return null;
      if (openTag.selfClosing) return openTag.end;
      const tag = rawOpen[1]!.toLowerCase();
      if (openTag.end > getLastClose(tag)) return source.length;
      const closeEnd = findRawTagClose(source, lower, openTag.end, tag);
      return closeEnd === -1 ? source.length : closeEnd;
    }
    if (source.startsWith('<!--', start)) {
      const end = findHtmlCommentEnd(source, start);
      return end === -1 ? source.length : end;
    }
    if (source.startsWith('<?', start)) {
      const end = source.indexOf('?>', start + 2);
      return end === -1 ? source.length : end + 2;
    }
    if (source.startsWith('<![CDATA[', start)) {
      const end = source.indexOf(']]>', start + 9);
      return end === -1 ? source.length : end + 3;
    }
    if (
      source[start] === '<' &&
      source[start + 1] === '!' &&
      /[a-zA-Z]/.test(source[start + 2] ?? '')
    ) {
      const end = source.indexOf('>', start + 2);
      return end === -1 ? source.length : end + 1;
    }
    if (source[start] === '<' && source[start + 1] === '/') {
      HTML_BLOCK_CLOSE_TAG_RE.lastIndex = start;
      const closeTag = HTML_BLOCK_CLOSE_TAG_RE.exec(source);
      return closeTag ? start + closeTag[0].length : null;
    }
    const type6Open = TYPE6_HTML_BLOCK_OPEN_RE.exec(source.slice(start, start + 16));
    if (!type6Open) return null;
    const openTag = findHtmlOpenTagEnd(source, start);
    if (!openTag) return null;
    const tag = type6Open[1]!.toLowerCase();
    if (openTag.selfClosing || VOID_HTML_BLOCK_TAGS.has(tag)) return openTag.end;
    if (openTag.end > getLastClose(tag)) return openTag.end;

    const cached = type6CloseCache.get(start);
    if (cached !== undefined) return cached === -1 ? openTag.end : cached;

    const openStack: number[] = [start];
    let i = openTag.end;
    let checkedComponentsUpTo = openTag.end;
    while (i < source.length) {
      const lt = source.indexOf('<', i);
      if (lt === -1) break;
      if (source.startsWith('<!--', lt)) {
        const commentEnd = findHtmlCommentEnd(source, lt);
        if (commentEnd === -1) break;
        i = commentEnd;
        continue;
      }
      if (source[lt + 1] === '/' && lower.startsWith(tag, lt + 2)) {
        let p = lt + 2 + tag.length;
        while (p < source.length && (source[p] === ' ' || source[p] === '\t')) p += 1;
        if (source[p] === '>') {
          const closeEnd = p + 1;
          const straddleEnd = findStraddlingComponentEnd(checkedComponentsUpTo, lt, closeEnd);
          if (straddleEnd !== -1) {
            i = straddleEnd;
            checkedComponentsUpTo = straddleEnd;
            continue;
          }
          checkedComponentsUpTo = closeEnd;
          const matchedOpen = openStack.pop()!;
          type6CloseCache.set(matchedOpen, closeEnd);
          if (openStack.length === 0) return closeEnd;
          i = closeEnd;
          continue;
        }
      }
      const nestedRaw = RAW_HTML_OPEN_RE.exec(source.slice(lt, lt + 12));
      if (nestedRaw) {
        const rawTag = findHtmlOpenTagEnd(source, lt);
        if (rawTag) {
          if (rawTag.selfClosing) {
            i = rawTag.end;
            continue;
          }
          const rawClose = findRawTagClose(
            source,
            lower,
            rawTag.end,
            nestedRaw[1]!.toLowerCase(),
          );
          if (rawClose === -1) break;
          i = rawClose;
          continue;
        }
      }
      const nestedOpen = findHtmlOpenTagEnd(source, lt);
      if (nestedOpen) {
        if (
          !nestedOpen.selfClosing &&
          lower.startsWith(tag, lt + 1) &&
          /[\t\r\n >]/.test(source[lt + 1 + tag.length] ?? '')
        ) {
          openStack.push(lt);
        }
        i = nestedOpen.end;
        continue;
      }
      i = lt + 1;
    }
    while (openStack.length > 0) type6CloseCache.set(openStack.pop()!, -1);
    return openTag.end;
  };

  return {
    consumeLeadingBlocks: (from: number) => {
      const ranges: TextRange[] = [];
      let cursor = from;
      while (cursor < source.length) {
        let scan = cursor;
        while (scan < source.length && (source[scan] === ' ' || source[scan] === '\t')) scan += 1;
        const afterContainer = skipBlockContainerPrefixes(source, scan);
        if (afterContainer >= source.length) {
          cursor = source.length;
          break;
        }
        if (source[afterContainer] === '<') {
          const htmlEnd = findBlockEnd(afterContainer);
          if (htmlEnd !== null) {
            ranges.push([afterContainer, htmlEnd, 'other']);
            cursor = htmlEnd;
            continue;
          }
        }
        break;
      }
      return { ranges, cursor };
    },
  };
}

function normalizeRanges(ranges: TextRange[]): TextRange[] {
  if (ranges.length <= 1) return ranges;
  ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  const merged: TextRange[] = [];
  for (const range of ranges) {
    const prev = merged[merged.length - 1];
    if (prev && prev[2] === 'other' && range[1] <= prev[1]) continue;
    merged.push(range);
  }
  return merged;
}

function collectRangesFromMdast(
  root: MdastNode,
  offset: number,
  segText: string,
  singleLine: boolean,
  ranges: TextRange[],
  findStraddlingComponentEnd?: (
    searchStart: number,
    searchEnd: number,
    boundaryEnd: number,
  ) => number,
): void {
  type HtmlEntry = { start: number; end: number; value: string; scopeEnd: number };
  const inlineHtmlByBlock: HtmlEntry[][] = [];
  type StackEntry =
    | { kind: 'node'; node: MdastNode; scopeEnd: number; htmlBucket: HtmlEntry[] | null }
    | { kind: 'range'; start: number; end: number };
  const stack: StackEntry[] = [
    { kind: 'node', node: root, scopeEnd: segText.length, htmlBucket: null },
  ];

  while (stack.length > 0) {
    const entry = stack.pop()!;
    if (entry.kind === 'range') {
      ranges.push([offset + entry.start, offset + entry.end, 'other']);
      continue;
    }
    const { node, scopeEnd } = entry;
    let { htmlBucket } = entry;
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;

    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'tableCell') {
      htmlBucket = [];
      inlineHtmlByBlock.push(htmlBucket);
    }

    if (typeof start === 'number' && typeof end === 'number') {
      if (node.type === 'inlineCode') {
        ranges.push([offset + start, offset + end, singleLine ? 'inlineCode' : 'other']);
        continue;
      }
      if (singleLine && (node.type === 'inlineMath' || node.type === 'math')) {
        let openEnd = start;
        while (openEnd < end && segText[openEnd] === '$') openEnd += 1;
        const delimLen = openEnd - start;
        let closeStart = end;
        while (closeStart > openEnd && segText[closeStart - 1] === '$') closeStart -= 1;
        const isSpacePaddedDisplayMath =
          delimLen >= 2 &&
          end - closeStart === delimLen &&
          closeStart - openEnd >= 2 &&
          (segText[openEnd] === ' ' || segText[openEnd] === '\t') &&
          (segText[closeStart - 1] === ' ' || segText[closeStart - 1] === '\t') &&
          (end === segText.length ||
            segText[end] === ' ' ||
            segText[end] === '\t' ||
            (segText[end] === '…' && end + 1 === segText.length));
        if (isSpacePaddedDisplayMath) {
          ranges.push([offset + start, offset + end, 'other']);
        }
        continue;
      }
      if (PROTECTED_NON_CODE_TYPES.has(node.type)) {
        if (node.type === 'html' && htmlBucket && typeof node.value === 'string') {
          htmlBucket.push({ start, end, value: node.value, scopeEnd });
        }
        ranges.push([offset + start, offset + end, 'other']);
        continue;
      }
      if (node.type === 'code') {
        if (!singleLine) {
          ranges.push([offset + start, offset + end, 'code']);
        } else if (!FENCE_START_RE.test(segText.slice(start, start + 8))) {
          ranges.push([offset + start, offset + end, 'other']);
        } else {
          ranges.push([offset + start, offset + end, 'fencedCode']);
        }
        continue;
      }
      if (node.type === 'link' || node.type === 'linkReference') {
        const lastChildEnd = node.children?.at(-1)?.position?.end?.offset ?? start;
        if (end > lastChildEnd) stack.push({ kind: 'range', start: lastChildEnd, end });
        if (node.children) {
          for (let k = node.children.length - 1; k >= 0; k -= 1) {
            stack.push({ kind: 'node', node: node.children[k]!, scopeEnd: lastChildEnd, htmlBucket });
          }
        }
        continue;
      }
    }
    if (node.children) {
      const nextScope = typeof end === 'number' && htmlBucket ? Math.min(scopeEnd, end) : scopeEnd;
      for (let k = node.children.length - 1; k >= 0; k -= 1) {
        stack.push({ kind: 'node', node: node.children[k]!, scopeEnd: nextScope, htmlBucket });
      }
    }
  }

  for (const htmlNodes of inlineHtmlByBlock) {
    if (htmlNodes.length < 2) continue;
    const noCloseTag = new Map<string, number>();
    for (let k = 0; k < htmlNodes.length; k += 1) {
      const openNode = htmlNodes[k]!;
      const openMatch = RAW_HTML_OPEN_RE.exec(openNode.value);
      if (!openMatch) continue;
      const parsedOpen = findHtmlOpenTagEnd(openNode.value, 0);
      if (parsedOpen?.selfClosing) continue;
      const tag = openMatch[1]!.toLowerCase();
      if ((noCloseTag.get(tag) ?? -1) >= openNode.scopeEnd) continue;
      const closeRe = new RegExp(`^</${tag}[ \\t\\r\\n]*>$`, 'i');
      let matchedIndex = -1;
      let hitSameOpen = false;
      let checkedUpTo = openNode.end;
      for (let m = k + 1; m < htmlNodes.length; m += 1) {
        const candidate = htmlNodes[m]!;
        if (candidate.end > openNode.scopeEnd) break;
        if (candidate.start < checkedUpTo) continue;
        const candOpen = RAW_HTML_OPEN_RE.exec(candidate.value);
        if (
          candOpen &&
          candOpen[1]!.toLowerCase() === tag &&
          !findHtmlOpenTagEnd(candidate.value, 0)?.selfClosing
        ) {
          hitSameOpen = true;
          break;
        }
        if (closeRe.test(candidate.value.trim())) {
          if (findStraddlingComponentEnd) {
            const straddleEnd = findStraddlingComponentEnd(
              offset + checkedUpTo,
              offset + candidate.start,
              offset + candidate.end,
            );
            if (straddleEnd !== -1) {
              checkedUpTo = straddleEnd - offset;
              continue;
            }
          }
          matchedIndex = m;
          break;
        }
      }
      if (matchedIndex !== -1) {
        ranges.push([offset + openNode.start, offset + htmlNodes[matchedIndex]!.end, 'other']);
        k = matchedIndex;
      } else if (!hitSameOpen) {
        noCloseTag.set(tag, Math.max(noCloseTag.get(tag) ?? -1, openNode.scopeEnd));
      }
    }
  }
}

function collectSingleLineProtectedRanges(
  source: string,
  lower: string,
  baseOffset: number,
  htmlScanner: SingleLineHtmlScanner,
  findStraddlingComponentEnd: (
    searchStart: number,
    searchEnd: number,
    boundaryEnd: number,
  ) => number,
  skipLeadingHtml = false,
  maxParsedChars = MAX_SINGLE_LINE_WINDOW_BUDGET,
): { ranges: TextRange[]; parsedChars: number } {
  let ranges: TextRange[] = [];
  let parsedChars = 0;
  let cursor = 0;
  if (!skipLeadingHtml) {
    const leading = htmlScanner.consumeLeadingBlocks(baseOffset);
    ranges = leading.ranges;
    cursor = leading.cursor - baseOffset;
  }
  if (baseOffset + cursor > 0) {
    while (cursor < source.length && (source[cursor] === ' ' || source[cursor] === '\t')) {
      cursor += 1;
    }
  }

  const tailLen = source.length - cursor;
  if (tailLen > 0 && maxParsedChars > 0) {
    if (tailLen <= MAX_SINGLE_LINE_REMARK_CHARS && tailLen <= maxParsedChars) {
      const tail = cursor === 0 ? source : source.slice(cursor);
      parsedChars += tail.length;
      const root = parseMarkdownSafe(tail);
      if (root) {
        collectRangesFromMdast(
          root,
          baseOffset + cursor,
          tail,
          true,
          ranges,
          findStraddlingComponentEnd,
        );
      }
    } else {
      const windows: Array<[number, number]> = [];
      const budget = Math.min(MAX_SINGLE_LINE_WINDOW_BUDGET, maxParsedChars);
      let totalWindowChars = 0;
      let search = cursor;
      while (search < source.length) {
        const hit = lower.indexOf('cindy-', search);
        if (hit === -1) break;
        search = hit + 6;
        if (!lower.startsWith('ui', search) && !lower.startsWith('draft', search)) {
          continue;
        }
        let winStart = Math.max(cursor, hit - SINGLE_LINE_WINDOW_RADIUS);
        if (winStart > cursor) {
          while (winStart < hit && /[a-zA-Z0-9_]/.test(source[winStart]!)) {
            winStart += 1;
          }
          while (winStart < hit && (source[winStart] === ' ' || source[winStart] === '\t')) {
            winStart += 1;
          }
        }
        const winEnd = Math.min(source.length, hit + SINGLE_LINE_WINDOW_RADIUS);
        const prev = windows[windows.length - 1];
        if (prev && winStart <= prev[1] && winEnd - prev[0] <= MAX_SINGLE_LINE_REMARK_CHARS) {
          const added = Math.max(0, winEnd - prev[1]);
          if (totalWindowChars + added > budget) break;
          prev[1] = Math.max(prev[1], winEnd);
          totalWindowChars += added;
        } else {
          const len = winEnd - winStart;
          if (totalWindowChars + len > budget) break;
          windows.push([winStart, winEnd]);
          totalWindowChars += len;
        }
      }
      for (const [winStart, winEnd] of windows) {
        const slice = source.slice(winStart, winEnd);
        parsedChars += slice.length;
        // Preserve inline paragraph context when starting at a synthetic mid-line offset so
        // tags like `<hr>` are not reinterpreted as block-start HTML swallowing the window.
        // Drop `inlineCode` ranges from padded windows because a code span that opened before
        // `winStart` can turn its closing backtick into a false opener; `scanCollapsedLine`
        // already skips code spans globally from offset 0.
        const padded = winStart > cursor;
        const parsedInput = padded ? `x ${slice}` : slice;
        const root = parseMarkdownSafe(parsedInput);
        if (root) {
          const windowRanges: TextRange[] = [];
          collectRangesFromMdast(
            root,
            baseOffset + winStart - (padded ? 2 : 0),
            parsedInput,
            true,
            windowRanges,
            findStraddlingComponentEnd,
          );
          for (const range of windowRanges) {
            if (!padded || range[2] !== 'inlineCode') ranges.push(range);
          }
        }
      }
    }
  }
  return { ranges: normalizeRanges(ranges), parsedChars };
}

/**
 * Splits `source` into independent Markdown segments by excluding shared `cindy-ui`/`cindy-draft`
 * blocks (via `splitRichAnswer`) and full-line blocks already consumed by the scanner, then
 * collects protected Markdown ranges from each segment independently.
 */
function collectProtectedMarkdownRanges(
  source: string,
  consumedBlocks: readonly (readonly [start: number, end: number])[],
): TextRange[] {
  const rawSegments: Array<readonly [number, number]> = [];
  const parts = splitRichAnswer(source);
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    if (part.kind !== 'markdown') continue;
    const start = part.key;
    const end = i + 1 < parts.length ? parts[i + 1]!.key : source.length;
    if (start < end) rawSegments.push([start, end]);
  }

  let segments = rawSegments;
  if (consumedBlocks.length > 0) {
    const next: Array<readonly [number, number]> = [];
    for (const [segStart, segEnd] of segments) {
      let cur = segStart;
      for (const [cutStart, cutEnd] of consumedBlocks) {
        if (cutEnd <= cur) continue;
        if (cutStart >= segEnd) break;
        if (cutStart > cur) next.push([cur, cutStart]);
        cur = Math.max(cur, cutEnd);
      }
      if (cur < segEnd) next.push([cur, segEnd]);
    }
    segments = next;
  }

  const ranges: TextRange[] = [];
  for (const [segStart, segEnd] of segments) {
    const segText = source.slice(segStart, segEnd);
    const root = parseMarkdownSafe(segText);
    if (!root) continue;
    const scanJsonEnd = createScanJsonEnd(segText);
    const findMultilineStraddlingUiEnd = (
      searchStart: number,
      searchEnd: number,
      boundaryEnd: number,
    ): number => {
      const localStart = searchStart - segStart;
      const localEnd = searchEnd - segStart;
      const localBoundary = boundaryEnd - segStart;
      if (localStart >= localEnd || !mayHoldComponents(segText.slice(localStart, localEnd))) {
        return -1;
      }
      for (let p = localStart; p < localEnd; p += 1) {
        if (
          segText[p] === '\\' &&
          p + 1 < localEnd &&
          (segText[p + 1] === '~' || segText[p + 1] === '\\')
        ) {
          p += 1;
          continue;
        }
        if (segText[p] !== '~' || (p > 0 && segText[p - 1] === '~')) continue;
        const probe = scanCindyUiBlock(segText, p, {
          allowLeadingSpaces: false,
          allowBareOpen: false,
          allowMultilineOpen: true,
          scanJsonEnd,
        });
        if (probe) {
          if (probe.end > localBoundary) return segStart + probe.end;
          p = probe.end - 1;
        }
      }
      return -1;
    };
    collectRangesFromMdast(root, segStart, segText, false, ranges, findMultilineStraddlingUiEnd);
  }
  return normalizeRanges(ranges);
}

function protectedRangeAt(
  ranges: readonly TextRange[],
  offset: number,
): TextRange | null {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const range = ranges[mid]!;
    if (offset < range[0]) {
      hi = mid - 1;
    } else if (offset >= range[1]) {
      lo = mid + 1;
    } else {
      return range;
    }
  }
  return null;
}

function isInsideProtectedCodeBlock(ranges: readonly TextRange[], offset: number): boolean {
  const range = protectedRangeAt(ranges, offset);
  return range !== null && range[2] === 'code' && range[0] < offset;
}

function findMidlineCindyUiInLine(
  source: string,
  lineStart: number,
  lineEnd: number,
  protectedRanges: readonly TextRange[],
): { offset: number; block: ScannedBlock } | null {
  for (let i = lineStart; i < lineEnd; ) {
    const range = protectedRangeAt(protectedRanges, i);
    if (range) {
      i = Math.min(lineEnd, range[1]);
      continue;
    }
    const ch = source[i]!;
    if (ch === '\\' && i + 1 < lineEnd && (source[i + 1] === '~' || source[i + 1] === '\\')) {
      i += 2;
      continue;
    }
    // In multiline excerpts, mid-line backtick runs are CommonMark code spans (including spans
    // crossing newlines), not fenced blocks; only mid-line tilde fences are normalized here.
    if (ch === '~' && (i === lineStart || source[i - 1] !== '~')) {
      const block = scanCindyUiBlock(source, i, {
        allowLeadingSpaces: false,
        allowBareOpen: false,
        allowMultilineOpen: true,
      });
      if (block) return { offset: i, block };
    }
    i += 1;
  }
  return null;
}

function scanMultilineExcerpt(source: string): string | null {
  const parts: string[] = [];
  const proseLines: string[] = [];
  let matched = false;
  let fence:
    | { char: string; count: number; kind: 'code' | 'draft'; start: number; lines: string[] }
    | null = null;
  let maskedSource = source;
  const consumedBlocks: Array<readonly [number, number]> = [];
  let protectedRanges: TextRange[] | null = null;
  const getProtectedRanges = (): readonly TextRange[] => {
    protectedRanges ??= collectProtectedMarkdownRanges(maskedSource, consumedBlocks);
    return protectedRanges;
  };
  const maskConsumed = (start: number, end: number): void => {
    const lineStart = maskedSource.lastIndexOf('\n', start - 1) + 1;
    const lineEndNl = maskedSource.indexOf('\n', end);
    const lineEnd = lineEndNl === -1 ? maskedSource.length : lineEndNl;
    const firstPartial = maskedSource.slice(lineStart, start).trim().length > 0;
    const lastPartial = maskedSource.slice(end, lineEnd).trim().length > 0;
    const blockEnd = lineEndNl === -1 ? maskedSource.length : lineEndNl + 1;

    if (!firstPartial && !lastPartial) {
      consumedBlocks.push([lineStart, blockEnd]);
      maskedSource =
        maskedSource.slice(0, start) +
        maskedSource.slice(start, end).replace(/[^\n]/g, ' ') +
        maskedSource.slice(end);
    } else {
      const firstNl = maskedSource.indexOf('\n', start);
      const lastNl = maskedSource.lastIndexOf('\n', end - 1);
      if (firstNl !== -1 && firstNl < end) {
        const fullStart = firstPartial ? firstNl + 1 : lineStart;
        const fullEnd = lastPartial ? lastNl + 1 : blockEnd;
        if (fullStart < fullEnd) consumedBlocks.push([fullStart, fullEnd]);
      }
      maskedSource =
        maskedSource.slice(0, start) +
        maskedSource.slice(start, end).replace(/[^\n]/g, 'x') +
        maskedSource.slice(end);
    }
    protectedRanges = null;
  };

  let pos = 0;
  while (pos < source.length) {
    const nl = source.indexOf('\n', pos);
    const lineEnd = nl === -1 ? source.length : nl;
    const nextPos = nl === -1 ? source.length : nl + 1;
    const line = source.slice(pos, lineEnd);

    if (fence) {
      if (fence.kind === 'code') {
        proseLines.push(line);
        if (isClosingFenceLine(line, fence.char, fence.count)) fence = null;
      } else {
        fence.lines.push(line);
        if (isClosingFenceLine(line, fence.char, fence.count)) {
          const rendered = richAnswerText(fence.lines.join('\n'));
          if (rendered.trim()) parts.push(rendered);
          maskConsumed(fence.start, lineEnd);
          fence = null;
        }
      }
      pos = nextPos;
      continue;
    }

    if (INDENTED_CODE_LINE_RE.test(line)) {
      proseLines.push(line);
      pos = nextPos;
      continue;
    }

    const open = LINE_FENCE_OPEN_RE.exec(line);
    if (open) {
      const fenceStart = pos + (line.length - line.trimStart().length);
      if (isInsideProtectedCodeBlock(getProtectedRanges(), fenceStart)) {
        proseLines.push(line);
        pos = nextPos;
        continue;
      }
      const fenceStr = open[1]!;
      const infoRaw = open[2]!;
      const info = infoRaw.trim();
      const isBacktick = fenceStr[0] === '`';
      const hasBacktickInInfo = isBacktick && infoRaw.includes('`');

      if (
        /^cindy-ui[ \t]*\{/i.test(info) ||
        (!hasBacktickInInfo && /^cindy-ui(?:[ \t]*…)?$/i.test(info))
      ) {
        const ui = scanCindyUiBlock(source, pos, {
          allowLeadingSpaces: true,
          allowBareOpen: true,
        });
        if (ui) {
          matched = true;
          flushTrimmedLines(proseLines, parts);
          if (ui.text.trim()) parts.push(ui.text);
          maskConsumed(pos, ui.end);
          pos = ui.end;
          while (pos < source.length && (source[pos] === ' ' || source[pos] === '\t')) pos += 1;
          if (pos < source.length && source[pos] === '\n') pos += 1;
          continue;
        }
      }

      if (!hasBacktickInInfo && /^cindy-draft(?=$|[ \t])/i.test(info)) {
        matched = true;
        flushTrimmedLines(proseLines, parts);
        fence = {
          char: fenceStr[0]!,
          count: fenceStr.length,
          kind: 'draft',
          start: pos,
          lines: [line],
        };
        pos = nextPos;
        continue;
      }

      if (!hasBacktickInInfo) {
        proseLines.push(line);
        fence = {
          char: fenceStr[0]!,
          count: fenceStr.length,
          kind: 'code',
          start: pos,
          lines: [],
        };
        pos = nextPos;
        continue;
      }
    }

    if (CINDY_UI_FENCE_RE.test(line)) {
      const found = findMidlineCindyUiInLine(source, pos, lineEnd, getProtectedRanges());
      if (found) {
        matched = true;
        const prefix = source.slice(pos, found.offset).trimEnd();
        if (prefix) proseLines.push(prefix);
        flushTrimmedLines(proseLines, parts);
        if (found.block.text.trim()) parts.push(found.block.text);
        maskConsumed(found.offset, found.block.end);
        pos = found.block.end;
        while (pos < source.length && (source[pos] === ' ' || source[pos] === '\t')) pos += 1;
        if (pos < source.length && source[pos] === '\n') pos += 1;
        continue;
      }
    }

    proseLines.push(line);
    pos = nextPos;
  }

  if (fence?.kind === 'draft') {
    const rendered = richAnswerText(fence.lines.join('\n'));
    if (rendered.trim()) parts.push(rendered);
  }
  flushTrimmedLines(proseLines, parts);
  return matched ? parts.join('\n\n') : null;
}

/**
 * Plain text for bot-authored quote and thread-preview excerpts whose newlines may have been
 * collapsed to single spaces or whose `cindy-ui` fences may have inline ops or attached closes.
 */
export function assistantCollapsedExcerptText(
  text: string,
  opts?: { clipped?: boolean },
): string {
  if (!mayHoldComponents(text)) return text;
  const normalized = text.replace(/\r\n?/g, '\n');
  if (!normalized.includes('\n')) {
    return (
      scanCollapsedLine(normalized, { clipped: Boolean(opts?.clipped), unwrapDrafts: true }) ?? text
    );
  }
  return scanMultilineExcerpt(normalized) ?? text;
}

/** What copy and other text-only surfaces get: components read as text, never as operations. */
export function assistantPlainText(text: string): string {
  if (!mayHoldComponents(text)) return text;
  const readable = richAnswerText(text);
  // Only fall back when the shared parser treated a single-line `cindy-draft` fence as empty
  // (e.g. a clipped excerpt or a streaming opening line with attributes).
  if (readable.trim() || /[\r\n]/.test(text)) return readable;
  return scanCollapsedLine(text, { clipped: false, unwrapDrafts: true }) ?? readable;
}

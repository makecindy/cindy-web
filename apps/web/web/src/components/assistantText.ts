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

const LEADING_DRAFT_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([ \t]*)cindy-draft(?=$|[ \t]|…$)/i;
const MIDLINE_DRAFT_OPEN_RE = /^(`{3,}|~{3,})([ \t]*)cindy-draft(?=$|[ \t]|…$)/i;
const LEADING_UI_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([ \t]*)cindy-ui/i;
const MIDLINE_UI_OPEN_RE = /^(`{3,}|~{3,})([ \t]*)cindy-ui/i;
const LINE_FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;
const INDENTED_CODE_LINE_RE = /^(?: {4}| {0,3}\t)/;
const CINDY_UI_FENCE_RE = /(?:`{3,}|~{3,})\s*cindy-ui/i;
const CINDY_UI_INLINE_RE = /(?:^|[ \t])(?:`{3,}|~{3,})[ \t]*cindy-ui[ \t]*\{/i;
const DRAFT_ATTR_TOKEN_RE =
  /^[ \t]+(title|width|align)=("(?:\\(?:[\s\S]|$)|[^"\\])*(?:"(?:…$)?(?=$|[ \t])|$)|'(?:\\(?:[\s\S]|$)|[^'\\])*(?:'(?:…$)?(?=$|[ \t])|$)|[^"'\s`][^\s`]*|(?=$|[ \t]))/i;
const DRAFT_WIDTH_PRESETS = ['narrow', 'medium', 'wide'] as const;
const DRAFT_ALIGN_VALUES = ['left', 'center', 'right', 'justify'] as const;
const PARTIAL_JSON_ATTR_RE =
  /^\{\s*(?:"(?:title|width|align)"\s*:\s*(?:"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?)\s*,\s*)*(?:"(?:title|width|align)"\s*:\s*(?:"(?:\\.|[^"\\])*"|-?\d+(?:\.\d+)?)\s*|"(?:t|ti|tit|titl|title|w|wi|wid|widt|width|a|al|ali|alig|align)?(?:"\s*(?::\s*(?:"(?:\\.|[^"\\])*|-?\d*(?:\.\d*)?)?)?)?)?…?\s*$/i;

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

function skipSingleLineDraftAttrs(source: string, start: number, clipped = false): number {
  let pos = start;
  while (pos < source.length && (source[pos] === ' ' || source[pos] === '\t')) pos += 1;
  if (pos >= source.length) return source.length;

  if (source[pos] === '{') {
    const end = scanJsonObjectEnd(source, pos);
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
    return PARTIAL_JSON_ATTR_RE.test(source.slice(pos)) ? source.length : start;
  }

  let consumed = start;
  const seenKeys = new Set<string>();
  while (consumed < source.length) {
    const match = DRAFT_ATTR_TOKEN_RE.exec(source.slice(consumed));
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
  },
): ScannedBlock | null {
  const slice = source.slice(start);
  const open = (opts.allowLeadingSpaces ? LEADING_UI_OPEN_RE : MIDLINE_UI_OPEN_RE).exec(slice);
  if (!open) return null;

  const fence = open[1]!;
  const fenceChar = fence[0]!;
  const fenceLen = fence.length;
  const spaceAfterFence = open[2]!;
  const afterOpen = start + open[0].length;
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
        if (!/^cindy-(?:ui|draft)\b/i.test(source.slice(runEnd))) {
          closeLen = runEnd - pos;
          closePrecededBySpace = precededBySpace;
          pos = runEnd;
          closed = true;
          break;
        }
      }
    }

    if (source[pos] === '{') {
      const objEnd = scanJsonObjectEnd(source, pos);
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
    const tail = source.slice(pos);
    if (
      fenceChar === '`' &&
      opLines.length === 0 &&
      !opts.allowBareOpen &&
      findBacktickOutsideJsonString(source, pos, fenceLen) !== -1
    ) {
      return null;
    }
    if (/^\{\s*(?:"|…$)/.test(tail) || (opts.clipped && /^\{\s*$/.test(tail))) {
      hasTruncatedJsonOp = true;
    }
    opLines.push(tail);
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
    (spaceAfterFence.length > 0 || !closePrecededBySpace || !closeAtBoundary)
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
  opts: { clipped: boolean; midLine: boolean; allowLeadingSpaces: boolean },
): ScannedBlock | null {
  const slice = source.slice(start);
  const open = (opts.allowLeadingSpaces ? LEADING_DRAFT_OPEN_RE : MIDLINE_DRAFT_OPEN_RE).exec(slice);
  if (!open) return null;

  const fence = open[1]!;
  const fenceChar = fence[0]!;
  const fenceLen = fence.length;
  const spaceAfterFence = open[2]!;
  if (opts.midLine && spaceAfterFence.length > 0) return null;
  let afterOpen = start + open[0].length;
  if (afterOpen === source.length - 1 && source[afterOpen] === '…') afterOpen = source.length;

  // For tilde fences, skip validated opening attributes before scanning for the closing fence so
  // quoted titles containing ` ~~~ ` (e.g. `title="Say ~~~ hello"`) are never mistaken for a close.
  const preAttrsEnd =
    fenceChar === '~' ? skipSingleLineDraftAttrs(source, afterOpen, opts.clipped) : afterOpen;

  // Find the matching closing fence outside shorter inline code spans.
  let closeStart = -1;
  let closeEnd = -1;
  let closeEllipsis = '';
  for (let i = preAttrsEnd; i < source.length; ) {
    const ch = source[i]!;
    if (ch === '`') {
      const runStart = i;
      while (i < source.length && source[i] === '`') i += 1;
      const runLen = i - runStart;
      if (fenceChar !== '`' || runLen < fenceLen) {
        const spanClose = findBacktickRun(source, i, runLen);
        if (spanClose !== -1) i = spanClose + runLen;
        continue;
      }
      const precededBySpace =
        runStart > afterOpen && (source[runStart - 1] === ' ' || source[runStart - 1] === '\t');
      const hasEllipsis = source[i] === '…' && i + 1 === source.length;
      const after = hasEllipsis ? i + 1 : i;
      const endsExcerpt = after === source.length;
      const atBoundary = endsExcerpt || source[after] === ' ' || source[after] === '\t';
      if (runLen === fenceLen && (spaceAfterFence.length > 0 || !precededBySpace || !atBoundary)) {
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
        if (/^[ \t]*cindy-ui[ \t]*\{/i.test(source.slice(i))) {
          return null;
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
 * Single-pass left-to-right scanner for collapsed single-line excerpts. Evaluates each
 * `cindy-draft` and `cindy-ui` block independently in source order so unwrapped draft text is
 * never re-parsed and inline code spans stay untouched.
 */
function scanCollapsedLine(
  line: string,
  opts: { clipped: boolean; unwrapDrafts: boolean },
): string | null {
  if (INDENTED_CODE_LINE_RE.test(line)) return null;

  const segments: string[] = [];
  let matched = false;
  let proseStart = 0;

  let i = 0;
  while (i < line.length && i < 3 && line[i] === ' ') i += 1;

  while (i < line.length) {
    const ch = line[i]!;
    const atLineStart = i <= 3 && /^ *$/.test(line.slice(0, i));
    const atBoundary = atLineStart || line[i - 1] === ' ' || line[i - 1] === '\t';

    if ((ch === '`' || ch === '~') && (i === 0 || line[i - 1] !== ch)) {
      const atBlockStart = line.slice(proseStart, i).trim() === '';
      let block: ScannedBlock | null = null;
      if (atBoundary && opts.unwrapDrafts) {
        block = scanCollapsedDraftBlock(line, i, {
          clipped: opts.clipped,
          midLine: !atBlockStart,
          allowLeadingSpaces: false,
        });
      }
      if (!block) {
        block = scanCindyUiBlock(line, i, {
          allowLeadingSpaces: false,
          allowBareOpen: atBoundary && atBlockStart,
          clipped: opts.clipped,
        });
      }
      if (block) {
        matched = true;
        const prefix = line.slice(proseStart, i).trim();
        if (prefix) segments.push(prefix);
        if (block.text) segments.push(block.text);
        i = block.end;
        proseStart = i;
        continue;
      }
    }

    if (ch === '`') {
      const runStart = i;
      while (i < line.length && line[i] === '`') i += 1;
      const close = findBacktickRun(line, i, i - runStart);
      if (close !== -1) i = close + (i - runStart);
      continue;
    }

    if (ch === '~' && atBoundary) {
      const atBlockStart = line.slice(proseStart, i).trim() === '';
      const runStart = i;
      while (i < line.length && line[i] === '~') i += 1;
      const runLen = i - runStart;
      const afterTildes = line.slice(i);
      const isLabelledCodeFence =
        runLen >= 3 &&
        /^[a-zA-Z0-9_+-]+(?:[ \t]|$)/.test(afterTildes) &&
        !/^cindy-(?:ui|draft)\b/i.test(afterTildes);
      const isUnlabelledBlockFence =
        atBlockStart &&
        runLen >= 3 &&
        (afterTildes === '' || afterTildes[0] === ' ' || afterTildes[0] === '\t');
      if (runLen >= 4 || isLabelledCodeFence || isUnlabelledBlockFence) {
        const closeEnd = findClosingTildeFence(line, i, runLen);
        if (closeEnd !== -1) {
          i = closeEnd;
        } else if (isUnlabelledBlockFence || isLabelledCodeFence || opts.clipped || line.endsWith('…')) {
          i = line.length;
        }
      }
      continue;
    }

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

type TextRange = readonly [start: number, end: number, kind: 'code' | 'other'];

interface MdastNode {
  type: string;
  lang?: string | null;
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

const PROTECTED_NON_CODE_TYPES = new Set([
  'inlineCode',
  'html',
  'image',
  'imageReference',
  'definition',
  'math',
]);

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
  const parser = getMarkdownExcerptParser();
  for (const [segStart, segEnd] of segments) {
    const visit = (node: MdastNode): void => {
      const start = node.position?.start?.offset;
      const end = node.position?.end?.offset;
      if (
        PROTECTED_NON_CODE_TYPES.has(node.type) &&
        typeof start === 'number' &&
        typeof end === 'number'
      ) {
        ranges.push([segStart + start, segStart + end, 'other']);
        return;
      }
      if (node.type === 'code' && typeof start === 'number' && typeof end === 'number') {
        ranges.push([segStart + start, segStart + end, 'code']);
        return;
      }
      if (
        (node.type === 'link' || node.type === 'linkReference') &&
        typeof start === 'number' &&
        typeof end === 'number'
      ) {
        if (node.children) {
          for (const child of node.children) visit(child);
        }
        const lastChildEnd = node.children?.at(-1)?.position?.end?.offset ?? start;
        if (end > lastChildEnd) {
          ranges.push([segStart + lastChildEnd, segStart + end, 'other']);
        }
        return;
      }
      if (node.children) {
        for (const child of node.children) visit(child);
      }
    };
    visit(parser.parse(source.slice(segStart, segEnd)) as unknown as MdastNode);
  }
  return ranges;
}

function protectedRangeAt(
  ranges: readonly TextRange[],
  offset: number,
): TextRange | null {
  for (const range of ranges) {
    if (offset < range[0]) return null;
    if (offset < range[1]) return range;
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

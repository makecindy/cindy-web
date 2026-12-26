import { Component, Suspense, useMemo, type ReactNode } from 'react';
import {
  parseDraftFrameAttrs,
  richAnswerText,
  splitRichAnswer,
  type RichPart,
} from '@cindy/maker-shared/rich-answer';
import { lazyPart } from '../lazyView';
import { DraftFrameCard } from './DraftFrameCard';
import { MarkdownProse, type MarkdownMediaContext } from './MarkdownProse';

// Most replies hold no component block, so the component renderer loads as its own chunk the
// first time one does. A chunk that fails to load is handled like a block that fails to draw.
const RichAnswer = lazyPart(
  () => import('./RichAnswer'),
  (mod) => mod.RichAnswer,
);

/** Fetches the component renderer ahead of the first reply that needs it. Never throws. */
export const preloadRichAnswer = RichAnswer.preload;
export const isRichAnswerLoaded = RichAnswer.isLoaded;

// A reply without a fence name cannot hold a component block or a draft, so it skips the line scan.
const mayHoldComponents = (text: string): boolean => /cindy-(?:ui|draft)/i.test(text);

const LEADING_DRAFT_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([ \t]*)cindy-draft(?=$|[ \t]|…$)/i;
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

function findBacktickRun(source: string, from: number, exactLen: number): number {
  let i = from;
  while (i < source.length) {
    if (source[i] !== '`') {
      i += 1;
      continue;
    }
    const start = i;
    while (i < source.length && source[i] === '`') i += 1;
    if (i - start === exactLen) return start;
  }
  return -1;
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

const CINDY_UI_FENCE_RE = /(?:`{3,}|~{3,})\s*cindy-ui/i;
const CINDY_UI_INLINE_RE = /(?:^|[ \t])(?:`{3,}|~{3,})[ \t]*cindy-ui[ \t]*\{/i;

function cleanCollapsedExcerptTail(trailing: string, clipped: boolean): string {
  if (!mayHoldComponents(trailing)) return trailing;
  if (CINDY_UI_FENCE_RE.test(trailing)) {
    const lines = trailing
      .replace(/\s*(`{3,}|~{3,})\s*(cindy-ui)\s*(?=\{)/gi, '\n$1$2\n')
      .replace(/\}(?:\s+(?=\{")|\s*(?=`{3,}|~{3,}))/g, '}\n')
      .replace(
        /^(`{3,}|~{3,})(?: +(?!cindy-ui\b)(?=\S)|(?!cindy-(?:ui|draft)\b)(?=[^\s`~]))/gim,
        '$1\n',
      )
      .split('\n')
      .map((line) => {
        const unwrapped = stripSingleLineDraftFallback(line, clipped);
        if (unwrapped === null) return line;
        if (!unwrapped) return '';
        const fence = /^ {0,3}`/.test(line) ? '```' : '~~~';
        return `${fence}cindy-draft\n${unwrapped}\n${fence}`;
      })
      .join('\n');
    return richAnswerText(lines).trim();
  }
  return stripCollapsedDraftsInLine(trailing, clipped) ?? trailing;
}

/**
 * Strips the opening fence, draft attributes, and closing fence from a single-line collapsed
 * `cindy-draft` excerpt, while leaving CommonMark inline code spans untouched.
 */
function stripSingleLineDraftFallback(
  text: string,
  clipped = false,
  midLine = false,
): string | null {
  const open = LEADING_DRAFT_OPEN_RE.exec(text);
  if (!open) return null;

  const fence = open[1]!;
  const fenceChar = fence[0]!;
  const fenceLen = fence.length;
  const spaceAfterFence = open[2]!;
  if (midLine && spaceAfterFence.length > 0) return null;
  let afterOpen = open[0].length;
  if (afterOpen === text.length - 1 && text[afterOpen] === '…') afterOpen = text.length;

  // For tilde fences, skip validated opening attributes before scanning for the closing fence so
  // quoted titles containing ` ~~~ ` (e.g. `title="Say ~~~ hello"`) are never mistaken for a close.
  const preAttrsEnd =
    fenceChar === '~' ? skipSingleLineDraftAttrs(text, afterOpen, clipped) : afterOpen;

  // Find the matching closing fence outside shorter inline code spans.
  let closeStart = -1;
  let closeEnd = -1;
  let closeEllipsis = '';
  for (let i = preAttrsEnd; i < text.length; ) {
    const ch = text[i]!;
    if (ch === '`') {
      const runStart = i;
      while (i < text.length && text[i] === '`') i += 1;
      const runLen = i - runStart;
      if (fenceChar !== '`' || runLen < fenceLen) {
        const spanClose = findBacktickRun(text, i, runLen);
        if (spanClose !== -1) i = spanClose + runLen;
        continue;
      }
      const precededBySpace =
        runStart > afterOpen && (text[runStart - 1] === ' ' || text[runStart - 1] === '\t');
      const hasEllipsis = text[i] === '…' && i + 1 === text.length;
      const after = hasEllipsis ? i + 1 : i;
      const endsExcerpt = after === text.length;
      const atBoundary = endsExcerpt || text[after] === ' ' || text[after] === '\t';
      if (runLen === fenceLen && (spaceAfterFence.length > 0 || !precededBySpace || !atBoundary)) {
        return null;
      }
      if (precededBySpace && atBoundary) {
        if (!endsExcerpt || midLine) {
          // Only split mid-line backtick drafts when a real body follows attrs (protects
          // `` ```cindy-draft title=Invite ``` is the syntax. `` inline code spans).
          const probeInner = text.slice(afterOpen, runStart);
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
      (i === preAttrsEnd || text[i - 1] === ' ' || text[i - 1] === '\t')
    ) {
      const runStart = i;
      while (i < text.length && text[i] === '~') i += 1;
      if (i - runStart >= fenceLen) {
        if (/^[ \t]*cindy-ui[ \t]*\{/i.test(text.slice(i))) {
          return null;
        }
        const hasEllipsis = text[i] === '…' && i + 1 === text.length;
        const after = hasEllipsis ? i + 1 : i;
        if (after === text.length || text[after] === ' ' || text[after] === '\t') {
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

  const inner = text.slice(afterOpen, closeStart === -1 ? text.length : closeStart);
  const afterAttrs =
    fenceChar === '~'
      ? preAttrsEnd - afterOpen
      : skipSingleLineDraftAttrs(inner, 0, closeStart === -1 && clipped);
  let body = inner.slice(afterAttrs).trim();
  if (closeStart !== -1) {
    // A completed draft whose sole content is a JSON object matching attr keys (e.g.
    // `~~~cindy-draft {"title":"Example"} ~~~`) keeps its JSON body rather than vanishing.
    if (!body && inner.slice(0, afterAttrs).trimStart().startsWith('{')) {
      body = inner.slice(0, afterAttrs).trim();
    }
    const trailing = text.slice(closeEnd).trim();
    if (trailing) {
      const rest = cleanCollapsedExcerptTail(trailing, clipped);
      return body ? `${body}\n${rest}` : rest;
    }
    return closeEllipsis ? (body ? `${body}${closeEllipsis}` : closeEllipsis) : body;
  }
  if (midLine) {
    if (!(clipped || text.endsWith('…')) || afterAttrs === 0 || CINDY_UI_INLINE_RE.test(body)) {
      return null;
    }
  }
  return body;
}

/**
 * Unwraps collapsed `cindy-draft` blocks anywhere on a single line, including after introductory
 * prose, while skipping CommonMark inline code spans.
 */
function stripCollapsedDraftsInLine(text: string, clipped: boolean): string | null {
  if (/^ {4}/.test(text)) return null;
  const leading = stripSingleLineDraftFallback(text, clipped);
  if (leading !== null) return leading;

  for (let i = 0; i < text.length; ) {
    const ch = text[i]!;
    const atBoundary = i > 0 && (text[i - 1] === ' ' || text[i - 1] === '\t');
    if (atBoundary && (ch === '`' || ch === '~')) {
      const stripped = stripSingleLineDraftFallback(text.slice(i), clipped, true);
      if (stripped !== null) {
        const prefix = text.slice(0, i).trimEnd();
        return stripped ? `${prefix}\n${stripped}` : prefix;
      }
    }
    if (ch === '`') {
      const runStart = i;
      while (i < text.length && text[i] === '`') i += 1;
      const close = findBacktickRun(text, i, i - runStart);
      if (close !== -1) i = close + (i - runStart);
      continue;
    }
    i += 1;
  }
  return null;
}

/**
 * Plain text for bot-authored quote and thread-preview excerpts whose newlines may have been
 * collapsed to single spaces by the quote/preview builder.
 */
export function assistantCollapsedExcerptText(
  text: string,
  opts?: { clipped?: boolean },
): string {
  if (!mayHoldComponents(text)) return text;
  if (!/[\r\n]/.test(text)) {
    const stripped = stripCollapsedDraftsInLine(text, Boolean(opts?.clipped));
    if (stripped !== null) return stripped;
  }
  return richAnswerText(text);
}

/** What copy and other text-only surfaces get: components read as text, never as operations. */
export function assistantPlainText(text: string): string {
  if (!mayHoldComponents(text)) return text;
  const readable = richAnswerText(text);
  // Only fall back when the shared parser treated a single-line `cindy-draft` fence as empty
  // (e.g. a clipped excerpt or a streaming opening line with attributes).
  if (readable.trim() || /[\r\n]/.test(text)) return readable;
  return stripSingleLineDraftFallback(text) ?? readable;
}

/** A component block that fails to draw falls back to its readable text for that reply only. */
class ComponentFallback extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * An assistant reply: Markdown, with `cindy-ui` blocks drawn as components and
 * `cindy-draft` blocks framed as drafts. Only assistant
 * replies go through here; user messages, plans and prompts keep showing such a block as code.
 */
export function AssistantBody({ text, streaming, messageKey, mediaContext }: {
  text: string;
  /** The reply may still grow: an unfinished block keeps waiting for its next line. */
  streaming: boolean;
  /** Stable identity of the message inside its thread, for the viewer's entries. */
  messageKey: string;
  mediaContext?: MarkdownMediaContext;
}) {
  const parts = useMemo<RichPart[]>(() => (mayHoldComponents(text) ? splitRichAnswer(text) : []), [text]);
  if (parts.every((part) => part.kind === 'markdown')) {
    return <MarkdownProse text={text} streaming={streaming} mediaContext={mediaContext} />;
  }
  const body = (
    <div className="rich-answer-body">
      {parts.map((part, index) => {
        if (part.kind === 'rich') {
          return (
            <RichAnswer
              key={part.key}
              source={part.source}
              complete={part.complete || !streaming}
              stateKey={`${messageKey}:${part.key}`}
              mediaContext={mediaContext}
            />
          );
        }
        const prose = part.source.trim() ? (
          <MarkdownProse
            key={part.key}
            text={part.source}
            streaming={streaming && index === parts.length - 1}
            mediaContext={mediaContext}
          />
        ) : null;
        return part.kind === 'draft' ? (
          <DraftFrameCard key={part.key} draft={part.draft} source={part.source}>
            {prose}
          </DraftFrameCard>
        ) : (
          prose
        );
      })}
    </div>
  );
  // The readable text also stands in while the renderer chunk is on its way.
  const readable = <MarkdownProse text={richAnswerText(text)} mediaContext={mediaContext} />;
  return (
    <ComponentFallback fallback={readable}>
      <Suspense fallback={readable}>{body}</Suspense>
    </ComponentFallback>
  );
}

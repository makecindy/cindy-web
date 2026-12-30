/**
 * HTML5-compliant `<head>` insertion helpers powered by `parse5` (already
 * bundled via `@cindy/maker-shared`). Runs a single-pass `Parser` subclass
 * that calls `tokenizer.pause()` as soon as `<head>` opens (for head-start
 * insertion), `</head>` closes, or `<body>`/`<frameset>` is appended outside
 * `<template>`. That avoids both quadratic chunk re-copying on large inline
 * `<script type="importmap">` payloads and unnecessary body parsing on
 * asset-heavy documents (including nested table/cell/select body modes), while
 * preserving full WHATWG HTML5 semantics (`scriptingEnabled: true`) and UTF-16
 * source offsets.
 */
import {
  defaultTreeAdapter,
  InsertionMode,
  parse,
  Parser,
  Token,
  Tokenizer,
  type DefaultTreeAdapterMap,
  type DefaultTreeAdapterTypes,
} from 'parse5';
import { findHtmlStartTagEnd, isHtmlWhitespaceCode } from './htmlPrimitives';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const HEAD_CONTAINERS = new Set([
  'script',
  'style',
  'title',
  'noscript',
  'noframes',
  'template',
]);
const HEAD_ALLOWED_TAGS = new Set([
  'html',
  'head',
  'base',
  'basefont',
  'bgsound',
  'link',
  'meta',
  'noframes',
  'noscript',
  'script',
  'style',
  'template',
  'title',
]);
const PRE_BODY_MODES = new Set<InsertionMode>([
  InsertionMode.INITIAL,
  InsertionMode.BEFORE_HTML,
  InsertionMode.BEFORE_HEAD,
  InsertionMode.IN_HEAD,
  InsertionMode.AFTER_HEAD,
]);
const HEAD_PROBE_CHUNK_SIZES = [4_096, 16_384, 65_536, 262_144] as const;

class ProbeTokenizer extends Tokenizer {
  isPaused(): boolean {
    return this.paused;
  }

  hasPendingBodyChars(): boolean {
    const ch = this.currentCharacterToken;
    return Boolean(
      ch &&
        ch.chars.length > 0 &&
        ch.type !== Token.TokenType.WHITESPACE_CHARACTER,
    );
  }

  getActiveStartTag(): { tagName: string; startOffset: number } | null {
    const tok = this.currentToken;
    if (tok && tok.type === Token.TokenType.START_TAG && tok.location) {
      return { tagName: tok.tagName, startOffset: tok.location.startOffset };
    }
    return null;
  }
}

function isClosedCommentSlice(raw: string): boolean {
  if (raw.startsWith('<!--')) {
    const body = raw.slice(4);
    return body === '>' || body === '->' || body.endsWith('-->') || body.endsWith('--!>');
  }
  return raw.endsWith('>');
}

class HeadStopParser extends Parser<DefaultTreeAdapterMap> {
  explicitHeadCloseAt = -1;
  readonly unclosedAtEof = new Set<DefaultTreeAdapterTypes.Node>();
  readonly probeTokenizer: ProbeTokenizer;
  private readonly stopAtHeadOpen: boolean;
  private readonly hasEnteredBody: () => boolean;

  constructor(stopAtHeadOpen: boolean) {
    let enteredBody = false;
    // eslint-disable-next-line prefer-const -- assigned right after super()
    let parserRef: HeadStopParser | null = null;
    const treeAdapter: typeof defaultTreeAdapter = {
      ...defaultTreeAdapter,
      appendChild(parentNode, newNode) {
        defaultTreeAdapter.appendChild(parentNode, newNode);
        if (
          parserRef &&
          parserRef.tmplInsertionModeStack.length === 0 &&
          'tagName' in parentNode &&
          parentNode.namespaceURI === HTML_NAMESPACE &&
          parentNode.tagName === 'html' &&
          'tagName' in newNode &&
          newNode.namespaceURI === HTML_NAMESPACE &&
          (newNode.tagName === 'body' || newNode.tagName === 'frameset')
        ) {
          enteredBody = true;
        }
      },
    };
    super({ sourceCodeLocationInfo: true, scriptingEnabled: true, treeAdapter });
    this.probeTokenizer = new ProbeTokenizer(this.options, this);
    this.tokenizer = this.probeTokenizer;
    parserRef = this;
    this.stopAtHeadOpen = stopAtHeadOpen;
    this.hasEnteredBody = () => enteredBody;
  }

  private maybePause(): void {
    if (this.stopAtHeadOpen && this.headElement) {
      this.tokenizer.pause();
      return;
    }
    if (this.tmplInsertionModeStack.length > 0) return;
    if (
      this.explicitHeadCloseAt >= 0 ||
      this.headElement?.sourceCodeLocation?.endTag ||
      this.hasEnteredBody()
    ) {
      this.tokenizer.pause();
    }
  }

  override onStartTag(token: Parameters<Parser<DefaultTreeAdapterMap>['onStartTag']>[0]): void {
    super.onStartTag(token);
    this.maybePause();
  }

  override onEndTag(token: Parameters<Parser<DefaultTreeAdapterMap>['onEndTag']>[0]): void {
    const hadHeadBefore = this.headElement !== null;
    const inHeadBefore = hadHeadBefore && this.openElements.current === this.headElement;
    super.onEndTag(token);
    if (
      this.explicitHeadCloseAt < 0 &&
      this.tmplInsertionModeStack.length === 0 &&
      token.tagName === 'head' &&
      this.headElement !== null &&
      this.openElements.current !== this.headElement &&
      (inHeadBefore || !hadHeadBefore) &&
      !this.hasEnteredBody() &&
      token.location
    ) {
      this.explicitHeadCloseAt = token.location.startOffset;
    }
    this.maybePause();
  }

  override onCharacter(token: Parameters<Parser<DefaultTreeAdapterMap>['onCharacter']>[0]): void {
    super.onCharacter(token);
    this.maybePause();
  }

  override onNullCharacter(
    token: Parameters<Parser<DefaultTreeAdapterMap>['onNullCharacter']>[0],
  ): void {
    super.onNullCharacter(token);
    this.maybePause();
  }

  override onWhitespaceCharacter(
    token: Parameters<Parser<DefaultTreeAdapterMap>['onWhitespaceCharacter']>[0],
  ): void {
    super.onWhitespaceCharacter(token);
    this.maybePause();
  }

  override onEof(token: Parameters<Parser<DefaultTreeAdapterMap>['onEof']>[0]): void {
    for (let i = 0; i <= this.openElements.stackTop; i += 1) {
      const el = this.openElements.items[i];
      if (el) this.unclosedAtEof.add(el);
    }
    super.onEof(token);
  }
}

function findHeadInsertionOffsets(
  content: string,
  stopAtHeadOpen: boolean,
): { startAt: number; endAt: number } {
  const parser = new HeadStopParser(stopAtHeadOpen);
  let earlyBodyOpenAt = -1;

  if (content.length > 0) {
    // Feed incremental probes before the full tail so an implicit body opener
    // with a multi-megabyte inline data-URL attribute (e.g. `<title>Cover</title><img src="data:...">`)
    // stops as soon as its tag name ends instead of tokenizing the full payload.
    const len = content.length;
    let offset = 0;
    let stepIdx = 0;
    while (offset < len) {
      const step = stepIdx < HEAD_PROBE_CHUNK_SIZES.length ? HEAD_PROBE_CHUNK_SIZES[stepIdx]! : len;
      stepIdx += 1;
      const end = Math.min(len, offset + step);
      parser.probeTokenizer.write(content.slice(offset, end), end >= len);
      offset = end;
      if (parser.probeTokenizer.isPaused()) break;
      if (offset >= len) break;

      if (
        parser.tmplInsertionModeStack.length === 0 &&
        PRE_BODY_MODES.has(parser.insertionMode)
      ) {
        // Non-whitespace character data buffered ahead of an unfinished start
        // tag already enters <body> before that tag, so stop and fall back to
        // the last closed head boundary instead of placing markers after text.
        if (parser.probeTokenizer.hasPendingBodyChars()) {
          break;
        }
        const activeTag = parser.probeTokenizer.getActiveStartTag();
        if (activeTag) {
          const afterNameIdx = activeTag.startOffset + 1 + activeTag.tagName.length;
          if (afterNameIdx < end) {
            const delim = content.charCodeAt(afterNameIdx);
            if (
              (isHtmlWhitespaceCode(delim) || delim === 47 /* '/' */ || delim === 62 /* '>' */) &&
              !HEAD_ALLOWED_TAGS.has(activeTag.tagName)
            ) {
              // Confirm tag closure via native O(n) indexOf-backed scanner; if
              // unterminated, no further tokens can follow before EOF anyway.
              if (findHtmlStartTagEnd(content, afterNameIdx) >= 0) {
                earlyBodyOpenAt = activeTag.startOffset;
              }
              break;
            }
          }
        }
      }
    }
  }

  let doctypeEnd = -1;
  let htmlOpenEnd = -1;
  let headOpenEnd = -1;
  let headCloseAt = parser.explicitHeadCloseAt;
  let bodyOpenAt = earlyBodyOpenAt;
  let lastClosedHeadChildEnd = -1;

  for (const node of parser.document.childNodes) {
    if (node.nodeName === '#documentType') {
      const loc = node.sourceCodeLocation;
      if (loc && content.charCodeAt(loc.endOffset - 1) === 62 /* '>' */) {
        doctypeEnd = loc.endOffset;
      }
      continue;
    }
    if (!('tagName' in node) || node.namespaceURI !== HTML_NAMESPACE || node.tagName !== 'html') {
      continue;
    }
    if (node.sourceCodeLocation?.startTag) {
      htmlOpenEnd = node.sourceCodeLocation.startTag.endOffset;
    }
    for (const child of node.childNodes) {
      if (!('tagName' in child) || child.namespaceURI !== HTML_NAMESPACE) continue;
      if (child.tagName === 'head') {
        const headLoc = child.sourceCodeLocation;
        if (headLoc?.startTag) headOpenEnd = headLoc.startTag.endOffset;
        if (headCloseAt < 0 && headLoc?.endTag) headCloseAt = headLoc.endTag.startOffset;
        for (const headChild of child.childNodes) {
          // Never use trailing whitespace #text offsets as an insertion point:
          // parse5 can report a head text node ending inside a following body
          // character reference (e.g. `\n&hellip;Hello`).
          if (headChild.nodeName === '#text') continue;
          const loc = headChild.sourceCodeLocation;
          if (!loc) continue;
          if (headChild.nodeName === '#comment') {
            if (!isClosedCommentSlice(content.slice(loc.startOffset, loc.endOffset))) break;
            lastClosedHeadChildEnd = Math.max(lastClosedHeadChildEnd, loc.endOffset);
            continue;
          }
          if (
            'tagName' in headChild &&
            HEAD_CONTAINERS.has((headChild as DefaultTreeAdapterTypes.Element).tagName) &&
            (parser.unclosedAtEof.has(headChild) || !('endTag' in loc && loc.endTag))
          ) {
            break;
          }
          lastClosedHeadChildEnd = Math.max(lastClosedHeadChildEnd, loc.endOffset);
        }
      } else if (child.tagName === 'body' || child.tagName === 'frameset') {
        if (child.sourceCodeLocation?.startTag && bodyOpenAt < 0) {
          bodyOpenAt = child.sourceCodeLocation.startTag.startOffset;
        }
      }
    }
  }

  const startAt =
    headOpenEnd >= 0
      ? headOpenEnd
      : htmlOpenEnd >= 0
        ? htmlOpenEnd
        : doctypeEnd >= 0
          ? doctypeEnd
          : 0;
  const endAt =
    headCloseAt >= 0
      ? headCloseAt
      : bodyOpenAt >= 0
        ? bodyOpenAt
        : lastClosedHeadChildEnd >= 0
          ? lastClosedHeadChildEnd
          : startAt;
  return { startAt, endAt };
}

export function insertAtHtmlHeadStart(rawHtml: string, snippet: string): string {
  if (!snippet) return rawHtml;
  const offset = rawHtml.startsWith('\ufeff') ? 1 : 0;
  const { startAt } = findHeadInsertionOffsets(rawHtml.slice(offset), true);
  return rawHtml.slice(0, offset + startAt) + snippet + rawHtml.slice(offset + startAt);
}

export function insertAtHtmlHeadEnd(rawHtml: string, marker: string): string {
  if (!marker) return rawHtml;
  const offset = rawHtml.startsWith('\ufeff') ? 1 : 0;
  const { endAt } = findHeadInsertionOffsets(rawHtml.slice(offset), false);
  return rawHtml.slice(0, offset + endAt) + marker + rawHtml.slice(offset + endAt);
}

const FOREIGN_ROOT_RE = /<(?:svg|math)(?=[\t\n\f\r />])/i;
const RCDATA_TAG_RE = /<(title|textarea)(?=[\t\n\f\r />])/gi;

export interface ProtectedHtmlSpans {
  /** Maps `<![CDATA[` start offset -> exclusive end offset for real SVG/MathML CDATA sections. */
  cdataEnds: ReadonlyMap<number, number>;
  /** Maps body start offset (immediately after `<textarea ...>` / `<title ...>`) -> exclusive body end offset. */
  rcdataBodyEnds: ReadonlyMap<number, number>;
}

function hasRcdataWithInnerMarkup(html: string): boolean {
  RCDATA_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = RCDATA_TAG_RE.exec(html)) !== null) {
    const tagName = match[1]!.toLowerCase();
    const afterName = match.index + 1 + tagName.length;
    const openEnd = findHtmlStartTagEnd(html, afterName);
    if (openEnd < 0) return true;
    const skippedLt = html.indexOf('<', afterName);
    if (skippedLt >= 0 && skippedLt < openEnd) return true;
    const nextLt = html.indexOf('<', openEnd + 1);
    if (nextLt < 0) return false;
    const closePrefix = `</${tagName}`;
    const afterCloseName = nextLt + closePrefix.length;
    const nextCloseDelim = html.charCodeAt(afterCloseName);
    const isImmediateClose =
      html.slice(nextLt, afterCloseName).toLowerCase() === closePrefix &&
      (afterCloseName >= html.length ||
        isHtmlWhitespaceCode(nextCloseDelim) ||
        nextCloseDelim === 62 /* '>' */ ||
        nextCloseDelim === 47 /* '/' */);
    if (!isImmediateClose) return true;
    RCDATA_TAG_RE.lastIndex = afterCloseName;
  }
  return false;
}

/**
 * Extracts exact source ranges in `html` that asset rewriters must copy verbatim:
 * 1. Foreign-content (SVG/MathML) CDATA sections (`<![CDATA[...]]>`), bounded to
 *    each foreign `#text` node's slice so scans remain strictly linear O(n).
 * 2. HTML `<textarea>` and `<title>` RCDATA bodies (after their opening tag, so
 *    opening-tag attributes like `style="background-image:url(...)"` are still
 *    rewritten).
 *
 * Returns `null` via a fast pre-filter when `html` has no foreign CDATA and no
 * `<textarea>`/`<title>` containing `<`, avoiding `parse5` on ordinary pages.
 */
export function collectProtectedHtmlSpans(html: string): ProtectedHtmlSpans | null {
  const mayHaveForeignCdata = html.includes('<![CDATA[') && FOREIGN_ROOT_RE.test(html);
  const mayHaveRcdata = hasRcdataWithInnerMarkup(html);
  if (!mayHaveForeignCdata && !mayHaveRcdata) return null;

  const doc = parse(html, { sourceCodeLocationInfo: true, scriptingEnabled: true });
  const cdataEnds = new Map<number, number>();
  const rcdataBodyEnds = new Map<number, number>();
  const stack: DefaultTreeAdapterTypes.Node[] = [doc];

  while (stack.length > 0) {
    const node = stack.pop()!;
    if (
      mayHaveForeignCdata &&
      node.nodeName === '#text' &&
      node.sourceCodeLocation &&
      node.parentNode &&
      'namespaceURI' in node.parentNode &&
      node.parentNode.namespaceURI !== HTML_NAMESPACE
    ) {
      const { startOffset, endOffset } = node.sourceCodeLocation;
      const slice = html.slice(startOffset, endOffset);
      let local = slice.indexOf('<![CDATA[');
      while (local >= 0) {
        const close = slice.indexOf(']]>', local + 9);
        const end = close >= 0 ? close + 3 : slice.length;
        cdataEnds.set(startOffset + local, startOffset + end);
        local = slice.indexOf('<![CDATA[', end);
      }
      continue;
    }
    if (
      mayHaveRcdata &&
      'tagName' in node &&
      node.namespaceURI === HTML_NAMESPACE &&
      (node.tagName === 'textarea' || node.tagName === 'title') &&
      node.sourceCodeLocation?.startTag
    ) {
      const bodyStart = node.sourceCodeLocation.startTag.endOffset;
      const bodyEnd = node.sourceCodeLocation.endTag
        ? node.sourceCodeLocation.endTag.startOffset
        : html.length;
      if (bodyEnd > bodyStart) {
        rcdataBodyEnds.set(bodyStart, bodyEnd);
      }
      continue;
    }
    if ('childNodes' in node && node.childNodes) {
      for (const child of node.childNodes) stack.push(child);
    }
    if ('content' in node && node.content) {
      stack.push(node.content);
    }
  }

  return cdataEnds.size > 0 || rcdataBodyEnds.size > 0 ? { cdataEnds, rcdataBodyEnds } : null;
}

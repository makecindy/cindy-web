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
  Parser,
  Token,
  Tokenizer,
  TokenizerMode,
  type DefaultTreeAdapterMap,
  type DefaultTreeAdapterTypes,
} from 'parse5';
import {
  decodeHtmlEntities,
  findHtmlCommentEnd,
  findHtmlStartTagEnd,
  findHtmlTagNameEnd,
  isHtmlWhitespaceCode,
  scanHtmlStartTagEnd,
} from './htmlPrimitives';

export interface HtmlParseStats {
  headCharsConsumed: number;
  maxHeadRetainedChildren: number;
  protectedCharsConsumed: number;
  maxProtectedBufferChars: number;
  maxProtectedRetainedChildren: number;
  protectedRan: boolean;
}

const lastParseStats: HtmlParseStats = {
  headCharsConsumed: 0,
  maxHeadRetainedChildren: 0,
  protectedCharsConsumed: 0,
  maxProtectedBufferChars: 0,
  maxProtectedRetainedChildren: 0,
  protectedRan: false,
};

/** @internal Exposed for deterministic work-bound tests instead of wall-clock timing assertions. */
export function getLastHtmlParseStatsForTest(): Readonly<HtmlParseStats> {
  return { ...lastParseStats };
}

/** @internal Resets work-bound counters between deterministic test cases. */
export function resetLastHtmlParseStatsForTest(): void {
  lastParseStats.headCharsConsumed = 0;
  lastParseStats.maxHeadRetainedChildren = 0;
  lastParseStats.protectedCharsConsumed = 0;
  lastParseStats.maxProtectedBufferChars = 0;
  lastParseStats.maxProtectedRetainedChildren = 0;
  lastParseStats.protectedRan = false;
}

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
const HEAD_PROBE_INITIAL_STEP = 4_096;
const HEAD_PROBE_MAX_STEP = 262_144;
const KEEP_PRUNED_TAGS = new Set(['html', 'head', 'body', 'frameset']);

function isRetainedHtmlContainer(node: DefaultTreeAdapterTypes.Element): boolean {
  return node.namespaceURI === HTML_NAMESPACE && KEEP_PRUNED_TAGS.has(node.tagName);
}

export const HTML_OPAQUE_TEXT_TAGS: ReadonlySet<string> = new Set([
  'textarea',
  'title',
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'xmp',
  'plaintext',
]);

const SVG_HTML_INTEGRATION_POINTS: ReadonlySet<string> = new Set([
  'foreignobject',
  'desc',
  'title',
]);

const MATHML_TEXT_INTEGRATION_POINTS: ReadonlySet<string> = new Set([
  'mi',
  'mo',
  'mn',
  'ms',
  'mtext',
]);

const MATHML_TEXT_INTEGRATION_FOREIGN_CHILDREN: ReadonlySet<string> = new Set([
  'mglyph',
  'malignmark',
]);

const MATHML_HTML_INTEGRATION_ENCODINGS: ReadonlySet<string> = new Set([
  'text/html',
  'application/xhtml+xml',
]);

function extractAttrValueFromSlice(attrSlice: string, targetLower: string): string | null {
  let i = 0;
  const len = attrSlice.length;
  while (i < len) {
    while (
      i < len &&
      (isHtmlWhitespaceCode(attrSlice.charCodeAt(i)) || attrSlice.charCodeAt(i) === 47 /* '/' */)
    ) {
      i += 1;
    }
    if (i >= len) break;
    const nameStart = i;
    if (attrSlice.charCodeAt(i) === 61 /* '=' */) {
      // HTML5 §13.2.5.32: a leading `=` starts the attribute name rather than
      // acting as a name/value separator, so `=="x>y"` parses name `=` with
      // quoted value `"x>y"` and guarantees forward progress on malformed tags.
      i += 1;
    }
    while (i < len) {
      const c = attrSlice.charCodeAt(i);
      if (isHtmlWhitespaceCode(c) || c === 61 /* '=' */ || c === 47 /* '/' */ || c === 62 /* '>' */) {
        break;
      }
      i += 1;
    }
    if (i === nameStart) {
      i += 1;
      continue;
    }
    const name = attrSlice.slice(nameStart, i).toLowerCase();
    while (i < len && isHtmlWhitespaceCode(attrSlice.charCodeAt(i))) i += 1;
    let value: string | null = null;
    if (i < len && attrSlice.charCodeAt(i) === 61 /* '=' */) {
      i += 1;
      while (i < len && isHtmlWhitespaceCode(attrSlice.charCodeAt(i))) i += 1;
      if (i < len && (attrSlice.charCodeAt(i) === 34 /* '"' */ || attrSlice.charCodeAt(i) === 39 /* "'" */)) {
        const quote = attrSlice[i]!;
        const start = i + 1;
        const close = attrSlice.indexOf(quote, start);
        if (close >= 0) {
          value = attrSlice.slice(start, close);
          i = close + 1;
        } else {
          value = attrSlice.slice(start);
          i = len;
        }
      } else {
        const start = i;
        while (
          i < len &&
          !isHtmlWhitespaceCode(attrSlice.charCodeAt(i)) &&
          attrSlice.charCodeAt(i) !== 62 /* '>' */
        ) {
          i += 1;
        }
        value = attrSlice.slice(start, i);
      }
    }
    if (name === targetLower) {
      return value === null ? '' : decodeHtmlEntities(value);
    }
  }
  return null;
}

/**
 * Returns the foreign namespace root (`'svg'` or `'math'`) when `contextTag`
 * on a lightweight foreign-context stack is currently in foreign content
 * (including MathML `<mglyph>`/`<malignmark>` inside MathML text integration
 * points), or `null` when inside HTML or an integration point.
 */
export function getForeignContextRoot(contextTag: string | undefined): 'svg' | 'math' | null {
  if (contextTag === 'svg') return 'svg';
  if (
    contextTag === 'math' ||
    (contextTag !== undefined && MATHML_TEXT_INTEGRATION_FOREIGN_CHILDREN.has(contextTag))
  ) {
    return 'math';
  }
  return null;
}

/**
 * Returns true when `tagName` is one of the WHATWG HTML5 §13.2.6.5 MathML
 * foreign-content exceptions (`<mglyph>`, `<malignmark>`) opened directly
 * inside a MathML text integration point (`<mi>`, `<mo>`, `<mn>`, `<ms>`,
 * `<mtext>`).
 */
export function isMathMlForeignChildInIntegrationPoint(
  contextTag: string | undefined,
  tagName: string,
): boolean {
  return (
    contextTag !== undefined &&
    MATHML_TEXT_INTEGRATION_POINTS.has(contextTag) &&
    MATHML_TEXT_INTEGRATION_FOREIGN_CHILDREN.has(tagName)
  );
}

/**
 * Returns true when `tagName` opened directly inside `foreignRoot` (`'svg'` or
 * `'math'`) creates a WHATWG HTML5 §13.2.6.5 HTML or MathML text integration
 * point (including checking MathML `<annotation-xml encoding>`).
 */
export function isForeignIntegrationPointTag(
  foreignRoot: 'svg' | 'math',
  tagName: string,
  attrSlice: string,
): boolean {
  if (foreignRoot === 'svg') {
    return SVG_HTML_INTEGRATION_POINTS.has(tagName);
  }
  if (MATHML_TEXT_INTEGRATION_POINTS.has(tagName)) {
    return true;
  }
  if (tagName === 'annotation-xml') {
    const encoding = extractAttrValueFromSlice(attrSlice, 'encoding');
    return encoding !== null && MATHML_HTML_INTEGRATION_ENCODINGS.has(encoding.toLowerCase());
  }
  return false;
}

class ProbeTokenizer extends Tokenizer {
  isPaused(): boolean {
    return this.paused;
  }

  isCleanDataState(): boolean {
    return this.state === TokenizerMode.DATA && !this.currentToken;
  }

  isInCdataSection(): boolean {
    return this.state === TokenizerMode.CDATA_SECTION;
  }

  getActiveCommentStartOffset(): number {
    const tok = this.currentToken;
    if (tok && tok.type === Token.TokenType.COMMENT && tok.location) {
      return tok.location.startOffset;
    }
    return -1;
  }

  flushAndDropParsedText(): boolean {
    if (
      this.paused ||
      this.active ||
      this.currentToken ||
      !this.preprocessor.willDropParsedChunk()
    ) {
      return false;
    }
    if (this.currentCharacterToken) {
      this.flushCurrentCharacterToken();
      return true;
    }
    if (this.state === TokenizerMode.DATA || this.state === TokenizerMode.CDATA_SECTION) {
      this.preprocessor.dropParsedChunk(0);
      return true;
    }
    return false;
  }

  getPendingCharacterStartOffset(): number {
    return this.currentCharacterToken?.location?.startOffset ?? -1;
  }

  getCharsConsumed(): number {
    return Math.max(0, this.preprocessor.droppedBufferSize + this.preprocessor.pos + 1);
  }

  hasPendingBodyChars(): boolean {
    const ch = this.currentCharacterToken;
    return Boolean(
      ch &&
        ch.type !== Token.TokenType.WHITESPACE_CHARACTER &&
        (ch.chars.length > 0 || this.runEnd > this.runStart),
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
  lastClosedHeadChildEnd = -1;
  readonly unclosedAtEof = new Set<DefaultTreeAdapterTypes.Node>();
  readonly probeTokenizer: ProbeTokenizer;
  private readonly rawHtml: string;
  private readonly stopAtHeadOpen: boolean;
  private readonly hasEnteredBody: () => boolean;
  private readonly takeLastAppended: () => DefaultTreeAdapterTypes.Element | null;
  private readonly resetLastCommentInHead: () => void;
  private readonly wasLastCommentInHead: () => boolean;
  private readonly pendingPrune: DefaultTreeAdapterTypes.Element[] = [];
  private stoppedHeadTracking = false;
  private finalized = false;

  constructor(rawHtml: string, stopAtHeadOpen: boolean) {
    let enteredBody = false;
    let lastAppended: DefaultTreeAdapterTypes.Element | null = null;
    let lastCommentInHead = false;
    // eslint-disable-next-line prefer-const -- assigned right after super()
    let parserRef: HeadStopParser | null = null;
    const trackHeadLength = (parentNode: DefaultTreeAdapterTypes.ParentNode) => {
      if (
        parserRef &&
        parentNode === parserRef.headElement &&
        'childNodes' in parentNode &&
        parentNode.childNodes.length > lastParseStats.maxHeadRetainedChildren
      ) {
        lastParseStats.maxHeadRetainedChildren = parentNode.childNodes.length;
      }
    };
    const treeAdapter: typeof defaultTreeAdapter = {
      ...defaultTreeAdapter,
      appendChild(parentNode, newNode) {
        if (newNode.nodeName === '#comment') {
          lastCommentInHead =
            parserRef !== null &&
            parserRef.tmplInsertionModeStack.length === 0 &&
            parentNode === parserRef.headElement;
          return;
        }
        defaultTreeAdapter.appendChild(parentNode, newNode);
        trackHeadLength(parentNode);
        if (!parserRef) return;
        if ('tagName' in newNode) {
          lastAppended = newNode as DefaultTreeAdapterTypes.Element;
        }
        if (parserRef.tmplInsertionModeStack.length > 0) return;
        if (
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
      insertBefore(parentNode, newNode, referenceNode) {
        if (newNode.nodeName === '#comment') {
          lastCommentInHead =
            parserRef !== null &&
            parserRef.tmplInsertionModeStack.length === 0 &&
            parentNode === parserRef.headElement;
          return;
        }
        defaultTreeAdapter.insertBefore(parentNode, newNode, referenceNode);
        trackHeadLength(parentNode);
        if ('tagName' in newNode) {
          lastAppended = newNode as DefaultTreeAdapterTypes.Element;
        }
      },
    };
    super({ sourceCodeLocationInfo: true, scriptingEnabled: true, treeAdapter });
    this.probeTokenizer = new ProbeTokenizer(this.options, this);
    this.tokenizer = this.probeTokenizer;
    parserRef = this;
    this.rawHtml = rawHtml;
    this.stopAtHeadOpen = stopAtHeadOpen;
    this.hasEnteredBody = () => enteredBody;
    this.takeLastAppended = () => {
      const node = lastAppended;
      lastAppended = null;
      return node;
    };
    this.resetLastCommentInHead = () => {
      lastCommentInHead = false;
    };
    this.wasLastCommentInHead = () => lastCommentInHead;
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

  private recordCompletedHeadChild(node: DefaultTreeAdapterTypes.Element): void {
    if (this.stoppedHeadTracking || node.parentNode !== this.headElement) return;
    const loc = node.sourceCodeLocation;
    if (!loc) return;
    if (HEAD_CONTAINERS.has(node.tagName) && !('endTag' in loc && loc.endTag)) {
      this.stoppedHeadTracking = true;
      return;
    }
    this.lastClosedHeadChildEnd = Math.max(this.lastClosedHeadChildEnd, loc.endOffset);
  }

  private pruneElement(node: DefaultTreeAdapterTypes.Element): void {
    node.childNodes.length = 0;
    const parent = node.parentNode;
    if (parent && 'childNodes' in parent) {
      const children = parent.childNodes;
      if (parent === this.headElement) {
        // Also drop accumulated whitespace `#text` siblings inside `<head>` so
        // repeated `<meta>\n` sequences keep O(1) retained children and heap.
        let write = 0;
        for (let read = 0; read < children.length; read += 1) {
          const child = children[read]!;
          if (child !== node && child.nodeName !== '#text') {
            children[write] = child;
            write += 1;
          }
        }
        children.length = write;
        return;
      }
      const last = children.length - 1;
      if (children[last] === node) {
        children.pop();
      } else if (last >= 1 && children[last - 1] === node) {
        children[last - 1] = children[last]!;
        children.pop();
      } else {
        const idx = children.lastIndexOf(node);
        if (idx >= 0) children.splice(idx, 1);
      }
    }
  }

  private drainPendingPrune(): void {
    if (this.pendingPrune.length === 0) return;
    for (let i = this.pendingPrune.length - 1; i >= 0; i -= 1) {
      const node = this.pendingPrune[i]!;
      if (!this.activeFormattingElements.getElementEntry(node)) {
        this.pruneElement(node);
      }
    }
    this.pendingPrune.length = 0;
  }

  override onItemPop(node: DefaultTreeAdapterTypes.ParentNode, isTop: boolean): void {
    super.onItemPop(node, isTop);
    if (!('tagName' in node)) return;
    if (
      node.namespaceURI === HTML_NAMESPACE &&
      node.tagName === 'template' &&
      'content' in node &&
      node.content
    ) {
      node.content.childNodes.length = 0;
      this.pendingPrune.length = 0;
      if (!this.finalized) {
        this.recordCompletedHeadChild(node);
      }
      this.pruneElement(node);
      return;
    }
    if (isRetainedHtmlContainer(node)) {
      return;
    }
    if (!this.finalized) {
      this.recordCompletedHeadChild(node);
    }
    if (this.activeFormattingElements.getElementEntry(node)) {
      this.pendingPrune.push(node);
      return;
    }
    this.pruneElement(node);
  }

  override onStartTag(token: Parameters<Parser<DefaultTreeAdapterMap>['onStartTag']>[0]): void {
    this.takeLastAppended();
    super.onStartTag(token);
    this.drainPendingPrune();
    const appended = this.takeLastAppended();
    if (
      appended &&
      this.openElements.current !== appended &&
      !isRetainedHtmlContainer(appended) &&
      !this.activeFormattingElements.getElementEntry(appended)
    ) {
      this.recordCompletedHeadChild(appended);
      this.pruneElement(appended);
    }
    this.maybePause();
  }

  override onEndTag(token: Parameters<Parser<DefaultTreeAdapterMap>['onEndTag']>[0]): void {
    const hadHeadBefore = this.headElement !== null;
    const inHeadBefore = hadHeadBefore && this.openElements.current === this.headElement;
    super.onEndTag(token);
    this.drainPendingPrune();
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

  override onComment(token: Parameters<Parser<DefaultTreeAdapterMap>['onComment']>[0]): void {
    this.resetLastCommentInHead();
    super.onComment(token);
    if (this.wasLastCommentInHead() && !this.stoppedHeadTracking && token.location) {
      const { startOffset, endOffset } = token.location;
      if (isClosedCommentSlice(this.rawHtml.slice(startOffset, endOffset))) {
        this.lastClosedHeadChildEnd = Math.max(this.lastClosedHeadChildEnd, endOffset);
      } else {
        this.stoppedHeadTracking = true;
      }
    }
    this.maybePause();
  }

  override onCharacter(token: Parameters<Parser<DefaultTreeAdapterMap>['onCharacter']>[0]): void {
    if (token.chars.length === 0) return;
    super.onCharacter(token);
    this.maybePause();
  }

  override onNullCharacter(
    token: Parameters<Parser<DefaultTreeAdapterMap>['onNullCharacter']>[0],
  ): void {
    if (token.chars.length === 0) return;
    super.onNullCharacter(token);
    this.maybePause();
  }

  override onWhitespaceCharacter(
    token: Parameters<Parser<DefaultTreeAdapterMap>['onWhitespaceCharacter']>[0],
  ): void {
    if (token.chars.length === 0) return;
    super.onWhitespaceCharacter(token);
    this.maybePause();
  }

  override onEof(token: Parameters<Parser<DefaultTreeAdapterMap>['onEof']>[0]): void {
    if (!this.finalized) {
      this.finalized = true;
      for (let i = 0; i <= this.openElements.stackTop; i += 1) {
        const el = this.openElements.items[i];
        if (el) this.unclosedAtEof.add(el);
      }
    }
    super.onEof(token);
  }
}

function findHeadInsertionOffsets(
  content: string,
  stopAtHeadOpen: boolean,
): { startAt: number; endAt: number } {
  const parser = new HeadStopParser(content, stopAtHeadOpen);
  let earlyBodyOpenAt = -1;
  lastParseStats.headCharsConsumed = 0;
  lastParseStats.maxHeadRetainedChildren = 0;

  if (content.length > 0) {
    // Feed geometric probes capped at 256 KiB so even documents with large
    // import maps (>340 KiB) followed by a multi-megabyte inline `<img>` stop
    // right after the implicit body tag name instead of tokenizing the image.
    const len = content.length;
    let offset = 0;
    let step = HEAD_PROBE_INITIAL_STEP;
    while (offset < len) {
      const end = Math.min(len, offset + step);
      parser.probeTokenizer.write(content.slice(offset, end), end >= len);
      offset = end;
      step = Math.min(HEAD_PROBE_MAX_STEP, step * 4);
      if (offset < len) {
        parser.probeTokenizer.flushCurrentCharacterToken();
      }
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
              isHtmlWhitespaceCode(delim) ||
              delim === 47 /* '/' */ ||
              delim === 62 /* '>' */
            ) {
              if (stopAtHeadOpen) {
                // In INITIAL / BEFORE_HTML / BEFORE_HEAD, any non-`html`/`head`
                // start tag opens an implicit `<head>` without a startTag location,
                // so `startAt` is already finalized before scanning its attributes.
                if (activeTag.tagName !== 'html' && activeTag.tagName !== 'head') {
                  break;
                }
              } else if (!HEAD_ALLOWED_TAGS.has(activeTag.tagName)) {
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
    lastParseStats.headCharsConsumed = parser.probeTokenizer.getCharsConsumed();
  }

  let doctypeEnd = -1;
  let htmlOpenEnd = -1;
  let headOpenEnd = -1;
  let headCloseAt = parser.explicitHeadCloseAt;
  let bodyOpenAt = earlyBodyOpenAt;
  const lastClosedHeadChildEnd = parser.lastClosedHeadChildEnd;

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
        if (headCloseAt < 0 && !parser.unclosedAtEof.has(child) && headLoc?.endTag) {
          headCloseAt = headLoc.endTag.startOffset;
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
const RCDATA_TAG_RE =
  /<(title|textarea|iframe|noembed|noframes|noscript|xmp|plaintext)(?=[\t\n\f\r />])/gi;
const SCRIPT_TAG_RE = /<script(?=[\t\n\f\r />])/gi;

export function findFirstForeignRootOffset(html: string): number {
  const match = FOREIGN_ROOT_RE.exec(html);
  return match ? match.index : -1;
}

export interface ForeignTextSegment {
  /** Inclusive raw source start offset of this direct-text/comment span (between child elements). */
  rawStart: number;
  /** Exclusive raw source end offset of this span. */
  rawEnd: number;
  /** Decoded active text in this span (comments excluded, CDATA unwrapped, entities decoded once). */
  text: string;
}

export interface ForeignTextEdit {
  start: number;
  end: number;
  replacement: string;
}

export interface ScriptCloseRange {
  bodyEnd: number;
  afterTag: number;
  /** True when the `<script>` or `<style>` element belongs to SVG/MathML foreign content. */
  foreign?: boolean;
  /**
   * Decoded active `textContent` of a foreign `<script>`/`<style>` element with
   * no child element nodes (HTML comments excluded, CDATA unwrapped, and
   * character references decoded once).
   */
  foreignText?: string;
  /**
   * Direct-text segments of a mixed-content foreign `<script>`/`<style>`
   * element that contains child element nodes (e.g. `<desc>` or nested
   * `<style>`), allowing rewriters to lex combined active CSS/JS text and map
   * edits back while preserving child markup verbatim.
   */
  foreignTextSegments?: ReadonlyArray<ForeignTextSegment>;
}

/**
 * Returns the active decoded text segments for a parsed foreign `<script>` or
 * `<style>` element, or `null` for HTML elements / unparsed ranges.
 */
export function getForeignActiveTextSegments(
  bodyStart: number,
  bodyEnd: number,
  range: ScriptCloseRange | undefined,
): ReadonlyArray<ForeignTextSegment> | null {
  if (!range?.foreign) return null;
  if (range.foreignTextSegments !== undefined) {
    return range.foreignTextSegments;
  }
  if (range.foreignText !== undefined) {
    return range.foreignText.length > 0
      ? [{ rawStart: bodyStart, rawEnd: bodyEnd, text: range.foreignText }]
      : [];
  }
  return null;
}

/**
 * Concatenates all active direct text segments of a foreign `<script>` or
 * `<style>` element so CSS/JS lexers preserve string and comment state across
 * interspersed SVG child elements.
 */
export function joinForeignActiveTextSegments(
  segments: ReadonlyArray<ForeignTextSegment>,
): string {
  if (segments.length === 0) return '';
  if (segments.length === 1) return segments[0]!.text;
  let out = '';
  for (const seg of segments) {
    out += seg.text;
  }
  return out;
}

/**
 * Escapes `&` and `<` when serializing rewritten active text back into a foreign
 * (SVG/MathML) `<style>` or `<script>` element so re-parsing in HTML5 DATA state
 * restores the exact `textContent` without introducing tags, comments, or CDATA.
 */
export function escapeForeignHtmlText(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
}

/**
 * Returns true when `segments` leaves any raw child-markup gaps within
 * `[bodyStart, bodyEnd)` (e.g. `<desc>` or nested `<style>` inside SVG `<style>`).
 */
export function hasForeignChildGaps(
  bodyStart: number,
  bodyEnd: number,
  segments: ReadonlyArray<ForeignTextSegment>,
): boolean {
  let pos = bodyStart;
  for (const seg of segments) {
    if (seg.rawStart > pos) return true;
    pos = seg.rawEnd;
  }
  return pos < bodyEnd;
}

/**
 * Invokes `visit` for every non-empty child-markup gap within `[bodyStart, bodyEnd)`
 * outside `segments`, in strictly increasing offset order.
 */
export function forEachForeignChildGap(
  bodyStart: number,
  bodyEnd: number,
  segments: ReadonlyArray<ForeignTextSegment>,
  visit: (gapStart: number, gapEnd: number) => void,
): void {
  let pos = bodyStart;
  for (const seg of segments) {
    if (seg.rawStart > pos) {
      visit(pos, seg.rawStart);
    }
    pos = seg.rawEnd;
  }
  if (pos < bodyEnd) {
    visit(pos, bodyEnd);
  }
}

export type ForeignSegmentPiece =
  | { kind: 'text'; text: string }
  | { kind: 'gap'; start: number; end: number };

export interface ForeignSegmentPlan {
  pieces: ForeignSegmentPiece[];
  /** Net UTF-16 length delta of edited direct-text segments (excludes child gaps). */
  textDelta: number;
  anyTextChanged: boolean;
  hasGaps: boolean;
}

/**
 * Plans segment-level rewrites for a foreign (SVG/MathML) `<style>` or `<script>`
 * body `[bodyStart, bodyEnd)` without slicing child-markup gaps, so callers can
 * process deeply nested foreign child markup iteratively in O(n) time and O(1)
 * call-stack depth.
 */
export function planForeignSegmentPieces(
  rawHtml: string,
  bodyStart: number,
  bodyEnd: number,
  segments: ReadonlyArray<ForeignTextSegment>,
  edits: ReadonlyArray<ForeignTextEdit>,
): ForeignSegmentPlan {
  const pieces: ForeignSegmentPiece[] = [];
  let rawPos = bodyStart;
  let textPos = 0;
  let editIdx = 0;
  let activeStraddleEnd = -1;
  let textDelta = 0;
  let anyTextChanged = false;
  let hasGaps = false;

  for (const seg of segments) {
    if (seg.rawStart > rawPos) {
      pieces.push({ kind: 'gap', start: rawPos, end: seg.rawStart });
      hasGaps = true;
    }
    const segStart = textPos;
    const segEnd = segStart + seg.text.length;

    while (editIdx < edits.length && edits[editIdx]!.end <= segStart) {
      editIdx += 1;
    }

    const touchedByStraddle = activeStraddleEnd > segStart;
    const hasEditInSeg = editIdx < edits.length && edits[editIdx]!.start < segEnd;
    if (!touchedByStraddle && !hasEditInSeg) {
      pieces.push({ kind: 'text', text: rawHtml.slice(seg.rawStart, seg.rawEnd) });
    } else {
      let localOut = '';
      let localPos = touchedByStraddle ? Math.min(segEnd, activeStraddleEnd) : segStart;
      while (editIdx < edits.length && edits[editIdx]!.start < segEnd) {
        const edit = edits[editIdx]!;
        if (edit.start > localPos) {
          localOut += seg.text.slice(localPos - segStart, edit.start - segStart);
        }
        if (edit.start >= localPos) {
          localOut += edit.replacement;
        }
        if (edit.end > segEnd) {
          activeStraddleEnd = Math.max(activeStraddleEnd, edit.end);
          localPos = segEnd;
          editIdx += 1;
          break;
        }
        localPos = Math.max(localPos, edit.end);
        editIdx += 1;
      }
      if (localPos < segEnd) {
        localOut += seg.text.slice(localPos - segStart);
      }
      const escaped = escapeForeignHtmlText(localOut);
      pieces.push({ kind: 'text', text: escaped });
      textDelta += escaped.length - (seg.rawEnd - seg.rawStart);
      anyTextChanged = true;
    }

    rawPos = seg.rawEnd;
    textPos = segEnd;
  }

  if (rawPos < bodyEnd) {
    pieces.push({ kind: 'gap', start: rawPos, end: bodyEnd });
    hasGaps = true;
  }
  return { pieces, textDelta, anyTextChanged, hasGaps };
}

/**
 * Maps sorted, non-overlapping `edits` computed against
 * `joinForeignActiveTextSegments(segments)` back onto the raw foreign element
 * body, escaping modified segments with `escapeForeignHtmlText` while keeping
 * untouched segments verbatim and optionally rewriting interspersed child
 * markup gaps via `rewriteGap`. Returns `null` when neither `edits` nor any
 * gap changed.
 */
export function applyEditsToForeignSegments(
  rawHtml: string,
  bodyStart: number,
  bodyEnd: number,
  segments: ReadonlyArray<ForeignTextSegment>,
  edits: ReadonlyArray<ForeignTextEdit>,
  rewriteGap?: (gapStart: number, gapEnd: number) => string,
): string | null {
  if (edits.length === 0 && !rewriteGap) return null;
  const plan = planForeignSegmentPieces(rawHtml, bodyStart, bodyEnd, segments, edits);
  let out = '';
  let anyChanged = plan.anyTextChanged || edits.length > 0;

  for (const piece of plan.pieces) {
    if (piece.kind === 'text') {
      out += piece.text;
    } else {
      const rawGap = rawHtml.slice(piece.start, piece.end);
      if (!rewriteGap) {
        out += rawGap;
      } else {
        const nextGap = rewriteGap(piece.start, piece.end);
        if (nextGap !== rawGap) {
          anyChanged = true;
        }
        out += nextGap;
      }
    }
  }
  return anyChanged ? out : null;
}

export interface IncrementalProtectedSpanResolver {
  firstForeignRoot: () => number;
  peekScriptOrStyleAt: (bodyStart: number) => ScriptCloseRange | undefined;
  resolveScriptOrStyleAt: (bodyStart: number, hintEnd?: number) => ScriptCloseRange | undefined;
  peekRcdataEndAt: (bodyStart: number) => number | undefined;
  resolveRcdataEndAt: (bodyStart: number, hintEnd?: number) => number | undefined;
  resolveCdataAt: (cdataStart: number) => number | undefined;
}

export interface ProtectedHtmlSpans {
  /** Maps `<![CDATA[` start offset -> exclusive end offset for real SVG/MathML CDATA sections. */
  cdataEnds: ReadonlyMap<number, number>;
  /** Sorted `[start, end)` ranges of real SVG/MathML CDATA sections for fast range lookups. */
  cdataRanges: ReadonlyArray<readonly [number, number]>;
  /** Maps body start offset (immediately after `<textarea ...>` / `<title ...>`) -> exclusive body end offset. */
  rcdataBodyEnds: ReadonlyMap<number, number>;
  /** Maps `<script ...>` body start offset -> exact HTML5 closing `</script>` offsets (handles double-escaped scripts & SVG CDATA scripts). */
  scriptCloseRanges: ReadonlyMap<number, ScriptCloseRange>;
}

/**
 * Finds the next closing tag matching `closeTagRe` (must have `/g` flag) outside
 * any foreign-content CDATA range in `cdataRanges`.
 */
export function findCloseTagOutsideCdata(
  rawHtml: string,
  bodyStart: number,
  closeTagRe: RegExp,
  cdataRanges: ReadonlyArray<readonly [number, number]> | undefined,
): { bodyEnd: number; afterTag: number; found: boolean } {
  closeTagRe.lastIndex = bodyStart;
  let match: RegExpExecArray | null;
  while ((match = closeTagRe.exec(rawHtml)) !== null) {
    const idx = match.index;
    let enclosingEnd = -1;
    if (cdataRanges && cdataRanges.length > 0) {
      let lo = 0;
      let hi = cdataRanges.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1;
        const range = cdataRanges[mid]!;
        if (range[0] <= idx) {
          if (idx < range[1]) {
            enclosingEnd = range[1];
            break;
          }
          lo = mid + 1;
        } else {
          hi = mid - 1;
        }
      }
    }
    if (enclosingEnd >= 0) {
      closeTagRe.lastIndex = enclosingEnd;
      continue;
    }
    const matchEnd = idx + match[0].length;
    if (match[0].endsWith('>')) {
      return { bodyEnd: idx, afterTag: matchEnd, found: true };
    }
    const gt = rawHtml.indexOf('>', matchEnd);
    if (gt < 0) {
      return { bodyEnd: rawHtml.length, afterTag: rawHtml.length, found: false };
    }
    return { bodyEnd: idx, afterTag: gt + 1, found: true };
  }
  return { bodyEnd: rawHtml.length, afterTag: rawHtml.length, found: false };
}

function findLastRcdataCandidateStart(html: string): number {
  let lastCandidate = -1;
  let scanCursor = 0;
  RCDATA_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = RCDATA_TAG_RE.exec(html)) !== null) {
    const tagName = match[1]!.toLowerCase();
    const afterName = match.index + 1 + tagName.length;
    if (afterName < scanCursor) {
      lastCandidate = Math.max(lastCandidate, match.index);
      continue;
    }
    const openEnd = findHtmlStartTagEnd(html, afterName);
    if (openEnd < 0) {
      lastCandidate = Math.max(lastCandidate, match.index);
      scanCursor = html.length;
      continue;
    }
    const skippedLt = html.indexOf('<', afterName);
    if (skippedLt >= 0 && skippedLt < openEnd) {
      lastCandidate = Math.max(lastCandidate, openEnd);
      scanCursor = openEnd + 1;
      continue;
    }
    const nextLt = html.indexOf('<', openEnd + 1);
    if (nextLt < 0) break;
    const closePrefix = `</${tagName}`;
    const afterCloseName = nextLt + closePrefix.length;
    const nextCloseDelim = html.charCodeAt(afterCloseName);
    const isImmediateClose =
      tagName !== 'plaintext' &&
      html.slice(nextLt, afterCloseName).toLowerCase() === closePrefix &&
      (afterCloseName >= html.length ||
        isHtmlWhitespaceCode(nextCloseDelim) ||
        nextCloseDelim === 62 /* '>' */ ||
        nextCloseDelim === 47 /* '/' */);
    if (isImmediateClose) {
      RCDATA_TAG_RE.lastIndex = afterCloseName;
      continue;
    }
    lastCandidate = Math.max(lastCandidate, match.index);
    RCDATA_TAG_RE.lastIndex = openEnd + 1;
  }
  return lastCandidate;
}

function findLastDoubleEscapedScriptStart(html: string): number {
  let cachedCommentIdx = html.indexOf('<!--');
  if (cachedCommentIdx < 0) return -1;
  let lastCandidate = -1;
  let scanCursor = 0;
  let cachedCloseIdx = -1;
  let cachedNestedOpenIdx = -1;
  const scriptCloseRe = /<\/script(?=[\t\n\f\r />])/gi;
  const nestedScriptOpenRe = /<script(?=[\t\n\f\r />])/gi;
  SCRIPT_TAG_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SCRIPT_TAG_RE.exec(html)) !== null) {
    const afterName = match.index + 7;
    if (afterName < scanCursor) {
      lastCandidate = Math.max(lastCandidate, match.index);
      continue;
    }
    const openEnd = findHtmlStartTagEnd(html, afterName);
    if (openEnd < 0) {
      lastCandidate = Math.max(lastCandidate, match.index);
      scanCursor = html.length;
      continue;
    }
    const skippedLt = html.indexOf('<', afterName);
    if (skippedLt >= 0 && skippedLt < openEnd) {
      lastCandidate = Math.max(lastCandidate, openEnd);
      scanCursor = openEnd + 1;
      continue;
    }
    if (cachedCommentIdx < openEnd + 1) {
      cachedCommentIdx = html.indexOf('<!--', openEnd + 1);
      if (cachedCommentIdx < 0) break;
    }
    if (cachedCloseIdx < openEnd + 1) {
      scriptCloseRe.lastIndex = openEnd + 1;
      const closeMatch = scriptCloseRe.exec(html);
      if (!closeMatch) {
        if (cachedNestedOpenIdx < cachedCommentIdx + 4) {
          nestedScriptOpenRe.lastIndex = cachedCommentIdx + 4;
          const nestedMatch = nestedScriptOpenRe.exec(html);
          cachedNestedOpenIdx = nestedMatch ? nestedMatch.index : html.length;
        }
        if (cachedNestedOpenIdx < html.length) {
          lastCandidate = Math.max(lastCandidate, match.index);
        }
        break;
      }
      cachedCloseIdx = closeMatch.index;
    }
    if (cachedCommentIdx < cachedCloseIdx) {
      if (cachedNestedOpenIdx < cachedCommentIdx + 4) {
        nestedScriptOpenRe.lastIndex = cachedCommentIdx + 4;
        const nestedMatch = nestedScriptOpenRe.exec(html);
        cachedNestedOpenIdx = nestedMatch ? nestedMatch.index : html.length;
      }
      if (cachedNestedOpenIdx < cachedCloseIdx) {
        lastCandidate = Math.max(lastCandidate, match.index);
      }
    }
    SCRIPT_TAG_RE.lastIndex = openEnd + 1;
  }
  return lastCandidate;
}

function findLastForeignScriptOrStyleCandidateStart(
  html: string,
  firstForeignRoot: number,
): number {
  const len = html.length;
  const scriptOrStyleOpenRe = /<(?:script|style)(?=[\t\n\f\r />])/gi;
  scriptOrStyleOpenRe.lastIndex = firstForeignRoot;
  let ssMatch = scriptOrStyleOpenRe.exec(html);
  if (!ssMatch) return -1;
  let lastScriptOrStyleStart = ssMatch.index;
  while ((ssMatch = scriptOrStyleOpenRe.exec(html)) !== null) {
    lastScriptOrStyleStart = ssMatch.index;
  }

  let lastCandidate = -1;
  let cachedLtIdx = -1;
  let cachedSensitiveTagIdx = -1;
  let cachedEntityIdx = -1;
  let cachedCssImportIdx = -1;
  let cachedScriptCloseIdx = -1;
  let cachedStyleCloseIdx = -1;

  const foreignRootRe = /<(?:svg|math)(?=[\t\n\f\r />])/gi;
  const sensitiveTagRe = /<(?:svg|math|script|style)(?=[\t\n\f\r />])/gi;
  const scriptCloseRe = /<\/script(?=[\t\n\f\r />])/gi;
  const styleCloseRe = /<\/style(?=[\t\n\f\r />])/gi;
  const entityRe = /&(?:[a-zA-Z]|#)/g;
  const cssImportRe = /@import\b/gi;

  const skipsSensitiveTag = (fromLt: number, nextPos: number): boolean => {
    if (cachedSensitiveTagIdx <= fromLt) {
      sensitiveTagRe.lastIndex = fromLt + 1;
      const nextSensitive = sensitiveTagRe.exec(html);
      cachedSensitiveTagIdx = nextSensitive ? nextSensitive.index : len;
    }
    return cachedSensitiveTagIdx < nextPos;
  };

  let pos = firstForeignRoot;
  const contextStack: string[] = [];

  while (pos <= lastScriptOrStyleStart) {
    if (contextStack.length === 0) {
      foreignRootRe.lastIndex = pos;
      const rootMatch = foreignRootRe.exec(html);
      if (!rootMatch || rootMatch.index > lastScriptOrStyleStart) break;
      pos = rootMatch.index;
    }
    const lt = html.indexOf('<', pos);
    if (lt < 0 || lt > lastScriptOrStyleStart) break;
    if (html.startsWith('<!--', lt)) {
      const nextPos = findHtmlCommentEnd(html, lt);
      if (skipsSensitiveTag(lt, nextPos)) {
        return Math.max(lastCandidate, lastScriptOrStyleStart);
      }
      pos = nextPos;
      continue;
    }
    const topContext = contextStack[contextStack.length - 1];
    const foreignRoot = getForeignContextRoot(topContext);
    const inForeign = foreignRoot !== null;
    if (inForeign && html.startsWith('<![CDATA[', lt)) {
      const close = html.indexOf(']]>', lt + 9);
      const nextPos = close >= 0 ? close + 3 : len;
      if (skipsSensitiveTag(lt, nextPos)) {
        return Math.max(lastCandidate, lastScriptOrStyleStart);
      }
      pos = nextPos;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt)) {
      const gt = html.indexOf('>', lt + 2);
      const nextPos = gt >= 0 ? gt + 1 : len;
      if (skipsSensitiveTag(lt, nextPos)) {
        return Math.max(lastCandidate, lastScriptOrStyleStart);
      }
      pos = nextPos;
      continue;
    }
    if (html.startsWith('</', lt)) {
      const endNameEnd = findHtmlTagNameEnd(html, lt + 2);
      const close =
        endNameEnd >= 0 ? findHtmlStartTagEnd(html, endNameEnd) : html.indexOf('>', lt + 2);
      const nextPos = close >= 0 ? close + 1 : len;
      if (skipsSensitiveTag(lt, nextPos)) {
        return Math.max(lastCandidate, lastScriptOrStyleStart);
      }
      if (endNameEnd >= 0) {
        const endTagName = html.slice(lt + 2, endNameEnd).toLowerCase();
        if (topContext === endTagName) {
          contextStack.pop();
        }
      }
      pos = nextPos;
      continue;
    }
    const nameEnd = findHtmlTagNameEnd(html, lt + 1);
    if (nameEnd < 0) {
      pos = lt + 1;
      continue;
    }
    const tagName = html.slice(lt + 1, nameEnd).toLowerCase();
    const { closeIdx: openEnd, selfClosing: isSelfClosing } = scanHtmlStartTagEnd(html, nameEnd);
    if (openEnd < 0) {
      // Unterminated opener (e.g. script-embedded `"<svg width='"`): defer
      // conservatively to parse5 up to the last `<script`/`<style` in O(1)
      // without rescanning the tail.
      return Math.max(lastCandidate, lastScriptOrStyleStart);
    }
    if (openEnd > nameEnd) {
      if (cachedLtIdx < nameEnd) {
        const nextLt = html.indexOf('<', nameEnd);
        cachedLtIdx = nextLt >= 0 ? nextLt : len;
      }
      if (cachedLtIdx < openEnd) {
        // Attributes spanned `<` (e.g. a quote in script-embedded `<svg width='`
        // closed by a later attribute): defer conservatively to parse5 so real
        // `<svg>`/`<style>`/`<script>` tags inside `[nameEnd, openEnd)` are never
        // skipped.
        return Math.max(lastCandidate, lastScriptOrStyleStart);
      }
    }
    if (
      tagName === 'svg' ||
      tagName === 'math' ||
      isMathMlForeignChildInIntegrationPoint(topContext, tagName)
    ) {
      if (!isSelfClosing) {
        contextStack.push(tagName);
      }
      pos = openEnd + 1;
      continue;
    }
    if (
      foreignRoot !== null &&
      isForeignIntegrationPointTag(foreignRoot, tagName, html.slice(nameEnd, openEnd))
    ) {
      if (!isSelfClosing) {
        contextStack.push(tagName);
      }
      pos = openEnd + 1;
      continue;
    }
    if (
      !inForeign &&
      contextStack.length > 0 &&
      (tagName === 'script' || tagName === 'style' || HTML_OPAQUE_TEXT_TAGS.has(tagName))
    ) {
      // HTML rawtext/RCDATA inside a foreign HTML integration point can contain
      // literal end tags such as `</title></svg>`; defer to parse5.
      return Math.max(lastCandidate, lastScriptOrStyleStart);
    }
    if (inForeign && (tagName === 'script' || tagName === 'style')) {
      if (isSelfClosing) {
        lastCandidate = Math.max(lastCandidate, lt);
        pos = openEnd + 1;
        continue;
      }
      const bodyStart = openEnd + 1;
      const isScript = tagName === 'script';
      let closeIdx = isScript ? cachedScriptCloseIdx : cachedStyleCloseIdx;
      if (closeIdx < bodyStart) {
        const closeRe = isScript ? scriptCloseRe : styleCloseRe;
        closeRe.lastIndex = bodyStart;
        const closeMatch = closeRe.exec(html);
        closeIdx = closeMatch ? closeMatch.index : len;
        if (isScript) cachedScriptCloseIdx = closeIdx;
        else cachedStyleCloseIdx = closeIdx;
      }
      if (closeIdx >= len) {
        lastCandidate = Math.max(lastCandidate, lt);
        pos = bodyStart;
        continue;
      }
      // Inside foreign content, any `<` (comments, CDATA, child/nested tags,
      // breakout tags, or ancestor end tags), HTML character reference (`&...`),
      // or CSS `@import` (which can inline `<` or `&` into foreign DATA state)
      // requires parse5 to establish exact boundaries and foreign-text escaping.
      if (cachedLtIdx < bodyStart) {
        const nextLt = html.indexOf('<', bodyStart);
        cachedLtIdx = nextLt >= 0 ? nextLt : len;
      }
      if (cachedLtIdx < closeIdx) {
        lastCandidate = Math.max(lastCandidate, lt);
        pos = bodyStart;
        continue;
      }
      if (cachedEntityIdx < bodyStart) {
        entityRe.lastIndex = bodyStart;
        const entityMatch = entityRe.exec(html);
        cachedEntityIdx = entityMatch ? entityMatch.index : len;
      }
      if (cachedEntityIdx < closeIdx) {
        lastCandidate = Math.max(lastCandidate, lt);
        pos = bodyStart;
        continue;
      }
      if (!isScript) {
        if (cachedCssImportIdx < bodyStart) {
          cssImportRe.lastIndex = bodyStart;
          const importMatch = cssImportRe.exec(html);
          cachedCssImportIdx = importMatch ? importMatch.index : len;
        }
        if (cachedCssImportIdx < closeIdx) {
          lastCandidate = Math.max(lastCandidate, lt);
          pos = bodyStart;
          continue;
        }
      }
      pos = closeIdx + 1;
      continue;
    }
    pos = openEnd + 1;
  }
  return lastCandidate;
}

interface ForeignMixedPartsState {
  segs: ForeignTextSegment[];
  nextSegStart: number;
  openChild: DefaultTreeAdapterTypes.Element | null;
}

class ProtectedSpanParser extends Parser<DefaultTreeAdapterMap> {
  readonly cdataEnds = new Map<number, number>();
  readonly rcdataBodyEnds = new Map<number, number>();
  readonly rcdataAfterTagEnds = new Map<number, number>();
  readonly scriptCloseRanges = new Map<number, ScriptCloseRange>();
  readonly probeTokenizer: ProbeTokenizer;
  private readonly rawHtml: string;
  private stopTargetOffset: number;
  private readonly trackCdata: boolean;
  private readonly trackRcdata: boolean;
  private readonly trackHtmlScripts: boolean;
  private readonly trackForeignScriptStyle: boolean;
  private readonly takeLastAppended: () => DefaultTreeAdapterTypes.Element | null;
  private readonly dirtyForeignElements: Set<DefaultTreeAdapterTypes.Element>;
  private readonly recordedCdataEndByNode = new WeakMap<DefaultTreeAdapterTypes.ParentNode, number>();
  private readonly foreignTextChunksByNode: WeakMap<DefaultTreeAdapterTypes.ParentNode, string[]>;
  private readonly foreignChildPartsByNode: WeakMap<
    DefaultTreeAdapterTypes.ParentNode,
    ForeignMixedPartsState
  >;
  private readonly pendingPrune: DefaultTreeAdapterTypes.Element[] = [];
  private openProtected = 0;
  private finalized = false;

  constructor(
    rawHtml: string,
    stopTargetOffset: number,
    trackCdata: boolean,
    trackRcdata: boolean,
    trackHtmlScripts: boolean,
    trackForeignScriptStyle: boolean,
  ) {
    let lastAppended: DefaultTreeAdapterTypes.Element | null = null;
    // eslint-disable-next-line prefer-const -- assigned right after super()
    let parserRef: ProtectedSpanParser | null = null;
    const dirtyForeignElements = new Set<DefaultTreeAdapterTypes.Element>();
    const foreignTextChunksByNode = new WeakMap<DefaultTreeAdapterTypes.ParentNode, string[]>();
    const foreignChildPartsByNode = new WeakMap<
      DefaultTreeAdapterTypes.ParentNode,
      ForeignMixedPartsState
    >();
    const markForeignChildElement = (
      parentNode: DefaultTreeAdapterTypes.ParentNode,
      childNode: DefaultTreeAdapterTypes.Element,
    ) => {
      if (
        !trackForeignScriptStyle ||
        !('tagName' in parentNode) ||
        parentNode.namespaceURI === HTML_NAMESPACE ||
        (parentNode.tagName !== 'script' && parentNode.tagName !== 'style')
      ) {
        return;
      }
      const parentBodyStart = parentNode.sourceCodeLocation?.startTag?.endOffset;
      const childStart =
        childNode.sourceCodeLocation?.startTag?.startOffset ??
        childNode.sourceCodeLocation?.startOffset;
      if (parentBodyStart === undefined || childStart === undefined) return;
      let state = foreignChildPartsByNode.get(parentNode);
      if (!state) {
        state = { segs: [], nextSegStart: parentBodyStart, openChild: null };
        foreignChildPartsByNode.set(parentNode, state);
      }
      const chunks = foreignTextChunksByNode.get(parentNode);
      if (chunks) {
        foreignTextChunksByNode.delete(parentNode);
      }
      const text = chunks ? chunks.join('') : '';
      if (text.length > 0 && childStart > state.nextSegStart) {
        state.segs.push({ rawStart: state.nextSegStart, rawEnd: childStart, text });
      }
      state.openChild = childNode;
    };
    const markForeignText = (parentNode: DefaultTreeAdapterTypes.ParentNode, text: string) => {
      if (!('tagName' in parentNode) || parentNode.namespaceURI === HTML_NAMESPACE) return;
      if (trackCdata) {
        dirtyForeignElements.add(parentNode);
      }
      if (
        trackForeignScriptStyle &&
        (parentNode.tagName === 'script' || parentNode.tagName === 'style')
      ) {
        let chunks = foreignTextChunksByNode.get(parentNode);
        if (!chunks) {
          chunks = [];
          foreignTextChunksByNode.set(parentNode, chunks);
        }
        chunks.push(text);
      }
    };
    const trackParentLength = (parentNode: DefaultTreeAdapterTypes.ParentNode) => {
      if (
        'childNodes' in parentNode &&
        parentNode.childNodes.length > lastParseStats.maxProtectedRetainedChildren
      ) {
        lastParseStats.maxProtectedRetainedChildren = parentNode.childNodes.length;
      }
    };
    const treeAdapter: typeof defaultTreeAdapter = {
      ...defaultTreeAdapter,
      appendChild(parentNode, newNode) {
        if (newNode.nodeName === '#comment') {
          if (
            trackCdata &&
            parserRef &&
            'tagName' in parentNode &&
            parentNode.namespaceURI !== HTML_NAMESPACE
          ) {
            // Flush and drop only `#text` children so subsequent text nodes
            // never merge across a dropped comment while preserving open
            // child elements (e.g. `<table>` inside `<foreignObject>`).
            parserRef.flushAndDropForeignTexts(parentNode);
          }
          return;
        }
        defaultTreeAdapter.appendChild(parentNode, newNode);
        trackParentLength(parentNode);
        if ('tagName' in newNode) {
          lastAppended = newNode as DefaultTreeAdapterTypes.Element;
          markForeignChildElement(parentNode, lastAppended);
        }
      },
      insertBefore(parentNode, newNode, referenceNode) {
        if (newNode.nodeName === '#comment') return;
        defaultTreeAdapter.insertBefore(parentNode, newNode, referenceNode);
        trackParentLength(parentNode);
        if ('tagName' in newNode) {
          lastAppended = newNode as DefaultTreeAdapterTypes.Element;
          markForeignChildElement(parentNode, lastAppended);
        }
      },
      insertText(parentNode, text) {
        defaultTreeAdapter.insertText(parentNode, text);
        markForeignText(parentNode, text);
      },
      insertTextBefore(parentNode, text, referenceNode) {
        defaultTreeAdapter.insertTextBefore(parentNode, text, referenceNode);
        markForeignText(parentNode, text);
      },
    };
    super({ sourceCodeLocationInfo: true, scriptingEnabled: true, treeAdapter });
    parserRef = this;
    this.probeTokenizer = new ProbeTokenizer(this.options, this);
    this.tokenizer = this.probeTokenizer;
    this.rawHtml = rawHtml;
    this.stopTargetOffset = stopTargetOffset;
    this.trackCdata = trackCdata;
    this.trackRcdata = trackRcdata;
    this.trackHtmlScripts = trackHtmlScripts;
    this.trackForeignScriptStyle = trackForeignScriptStyle;
    this.dirtyForeignElements = dirtyForeignElements;
    this.foreignTextChunksByNode = foreignTextChunksByNode;
    this.foreignChildPartsByNode = foreignChildPartsByNode;
    this.takeLastAppended = () => {
      const node = lastAppended;
      lastAppended = null;
      return node;
    };
  }

  setStopTarget(offset: number): void {
    this.stopTargetOffset = offset;
  }

  isOpenProtectedEmpty(): boolean {
    return this.openProtected === 0;
  }

  canFinishAtSliceBoundary(): boolean {
    return this.openProtected === 0 && this.probeTokenizer.isCleanDataState();
  }

  private isProtectedElement(node: DefaultTreeAdapterTypes.ParentNode): boolean {
    if (!('tagName' in node)) return false;
    if (node.namespaceURI === HTML_NAMESPACE) {
      if (this.trackRcdata && HTML_OPAQUE_TEXT_TAGS.has(node.tagName)) {
        return true;
      }
      return this.trackHtmlScripts && node.tagName === 'script';
    }
    // Keep only open foreign `<script>`/`<style>` elements (not outer `<svg>`/`<g>`
    // containers) blocking `maybePause`, so large drawings pause immediately once the
    // last candidate's CDATA or script/style range finishes.
    return (
      this.trackForeignScriptStyle && (node.tagName === 'script' || node.tagName === 'style')
    );
  }

  recordCdataSpan(
    node: DefaultTreeAdapterTypes.ParentNode | undefined,
    startOffset: number,
    endOffset: number,
  ): void {
    this.cdataEnds.set(startOffset, endOffset);
    if (node) {
      const prev = this.recordedCdataEndByNode.get(node) ?? -1;
      if (endOffset > prev) {
        this.recordedCdataEndByNode.set(node, endOffset);
      }
    }
  }

  private recordCdataInRange(
    node: DefaultTreeAdapterTypes.ParentNode,
    startOffset: number,
    endOffset: number,
  ): void {
    const prevEnd = this.recordedCdataEndByNode.get(node) ?? -1;
    const effectiveStart = Math.max(startOffset, prevEnd);
    if (endOffset <= effectiveStart) return;
    const slice = this.rawHtml.slice(effectiveStart, endOffset);
    let local = slice.indexOf('<![CDATA[');
    while (local >= 0) {
      const absStart = effectiveStart + local;
      // Search `rawHtml` (not just the slice) for the closing `]]>` so a CDATA
      // section split across whitespace/chunk text flushes is never truncated.
      const absClose = this.rawHtml.indexOf(']]>', absStart + 9);
      const absEnd = absClose >= 0 ? absClose + 3 : this.rawHtml.length;
      this.recordCdataSpan(node, absStart, absEnd);
      if (absEnd >= endOffset) break;
      local = slice.indexOf('<![CDATA[', absEnd - effectiveStart);
    }
  }

  private recordForeignTexts(node: DefaultTreeAdapterTypes.ParentNode): void {
    if (!this.trackCdata || !('tagName' in node) || node.namespaceURI === HTML_NAMESPACE) return;
    this.dirtyForeignElements.delete(node);
    for (const child of node.childNodes) {
      if (child.nodeName !== '#text' || !child.sourceCodeLocation) continue;
      this.recordCdataInRange(
        node,
        child.sourceCodeLocation.startOffset,
        child.sourceCodeLocation.endOffset,
      );
    }
  }

  private flushAndDropForeignTexts(parent: DefaultTreeAdapterTypes.ParentNode): void {
    this.recordForeignTexts(parent);
    if (!('childNodes' in parent) || parent.childNodes.length === 0) return;
    let write = 0;
    for (let read = 0; read < parent.childNodes.length; read += 1) {
      const child = parent.childNodes[read]!;
      if (child.nodeName !== '#text') {
        parent.childNodes[write] = child;
        write += 1;
      }
    }
    parent.childNodes.length = write;
  }

  flushOpenForeignTexts(clearChildren = false): void {
    if (!this.trackCdata || this.dirtyForeignElements.size === 0) return;
    for (const el of this.dirtyForeignElements) {
      if (clearChildren) {
        this.flushAndDropForeignTexts(el);
      } else {
        this.recordForeignTexts(el);
      }
    }
    this.dirtyForeignElements.clear();
  }

  recordPendingForeignText(): void {
    if (!this.trackCdata) return;
    const current = this.openElements.current;
    if (!current || !('tagName' in current) || current.namespaceURI === HTML_NAMESPACE) return;
    const chStart = this.probeTokenizer.getPendingCharacterStartOffset();
    if (chStart < 0) return;
    const chEnd = Math.min(this.rawHtml.length, this.probeTokenizer.getCharsConsumed());
    this.recordCdataInRange(current, chStart, chEnd);
  }

  private recordElement(node: DefaultTreeAdapterTypes.ParentNode, atEof: boolean): void {
    if (!('tagName' in node)) return;
    const isTrackedScriptOrStyle =
      node.namespaceURI === HTML_NAMESPACE
        ? this.trackHtmlScripts && node.tagName === 'script'
        : this.trackForeignScriptStyle && (node.tagName === 'script' || node.tagName === 'style');
    if (isTrackedScriptOrStyle) {
      if (node.sourceCodeLocation?.startTag) {
        const bodyStart = node.sourceCodeLocation.startTag.endOffset;
        let bodyEnd: number;
        let afterTag: number;
        if (node.sourceCodeLocation.endTag) {
          bodyEnd = node.sourceCodeLocation.endTag.startOffset;
          afterTag = node.sourceCodeLocation.endTag.endOffset;
        } else if (!atEof && node.namespaceURI !== HTML_NAMESPACE) {
          // Foreign `<script>`/`<style>` implicitly closed before EOF (e.g. by `</svg>` or `<br>`).
          const closeAt = Math.max(bodyStart, node.sourceCodeLocation.endOffset);
          bodyEnd = closeAt;
          afterTag = closeAt;
        } else {
          bodyEnd = this.rawHtml.length;
          afterTag = this.rawHtml.length;
        }
        const foreignTextChunks = this.foreignTextChunksByNode.get(node);
        this.foreignTextChunksByNode.delete(node);
        const mixedParts = this.foreignChildPartsByNode.get(node);
        this.foreignChildPartsByNode.delete(node);
        const isForeign = node.namespaceURI !== HTML_NAMESPACE;
        let foreignPayload: Pick<ScriptCloseRange, 'foreignText' | 'foreignTextSegments'> = {};
        if (isForeign && bodyEnd > bodyStart) {
          if (mixedParts) {
            if (!mixedParts.openChild && bodyEnd > mixedParts.nextSegStart) {
              const tailText = foreignTextChunks ? foreignTextChunks.join('') : '';
              if (tailText.length > 0) {
                mixedParts.segs.push({
                  rawStart: mixedParts.nextSegStart,
                  rawEnd: bodyEnd,
                  text: tailText,
                });
              }
            }
            foreignPayload = { foreignTextSegments: mixedParts.segs };
          } else {
            foreignPayload = { foreignText: foreignTextChunks?.join('') ?? '' };
          }
        }
        this.scriptCloseRanges.set(bodyStart, {
          bodyEnd,
          afterTag,
          foreign: isForeign,
          ...foreignPayload,
        });
      }
    }
    if (
      this.trackRcdata &&
      node.namespaceURI === HTML_NAMESPACE &&
      HTML_OPAQUE_TEXT_TAGS.has(node.tagName) &&
      node.sourceCodeLocation?.startTag
    ) {
      const bodyStart = node.sourceCodeLocation.startTag.endOffset;
      const bodyEnd = node.sourceCodeLocation.endTag
        ? node.sourceCodeLocation.endTag.startOffset
        : this.rawHtml.length;
      const afterTag = node.sourceCodeLocation.endTag
        ? node.sourceCodeLocation.endTag.endOffset
        : this.rawHtml.length;
      if (bodyEnd > bodyStart) {
        this.rcdataBodyEnds.set(bodyStart, bodyEnd);
      }
      this.rcdataAfterTagEnds.set(bodyStart, afterTag);
      return;
    }
    this.recordForeignTexts(node);
  }

  private maybePause(offset: number): void {
    if (offset > this.stopTargetOffset && this.openProtected === 0) {
      this.flushOpenForeignTexts();
      this.tokenizer.pause();
    }
  }

  private finishForeignChild(node: DefaultTreeAdapterTypes.Element): void {
    const parent = node.parentNode;
    if (!parent) return;
    const state = this.foreignChildPartsByNode.get(parent);
    if (!state || state.openChild !== node) return;
    const endOffset = node.sourceCodeLocation?.endOffset;
    if (endOffset !== undefined) {
      state.nextSegStart = endOffset;
      state.openChild = null;
    }
  }

  override onItemPush(node: DefaultTreeAdapterTypes.ParentNode, tid: number, isTop: boolean): void {
    super.onItemPush(node, tid, isTop);
    if (this.isProtectedElement(node)) {
      this.openProtected += 1;
    }
  }

  private pruneElement(node: DefaultTreeAdapterTypes.Element): void {
    node.childNodes.length = 0;
    const parent = node.parentNode;
    if (parent && 'childNodes' in parent) {
      if ('tagName' in parent && parent.namespaceURI !== HTML_NAMESPACE) {
        // Drop only `#text` children (not open elements such as `<table>`
        // inside `<foreignObject>`), then detach `node` itself.
        this.flushAndDropForeignTexts(parent);
      }
      const children = parent.childNodes;
      const last = children.length - 1;
      if (children[last] === node) {
        children.pop();
      } else if (last >= 1 && children[last - 1] === node) {
        // Foster-parented node inserted directly before the open `<table>`.
        children[last - 1] = children[last]!;
        children.pop();
      } else {
        const idx = children.lastIndexOf(node);
        if (idx >= 0) {
          children.splice(idx, 1);
        }
      }
    }
  }

  private drainPendingPrune(): void {
    if (this.pendingPrune.length === 0) return;
    for (let i = this.pendingPrune.length - 1; i >= 0; i -= 1) {
      const node = this.pendingPrune[i]!;
      if (!this.activeFormattingElements.getElementEntry(node)) {
        this.pruneElement(node);
      }
    }
    this.pendingPrune.length = 0;
  }

  override onItemPop(node: DefaultTreeAdapterTypes.ParentNode, isTop: boolean): void {
    super.onItemPop(node, isTop);
    if (this.isProtectedElement(node)) {
      this.openProtected -= 1;
    }
    if (this.finalized || !('tagName' in node)) return;
    this.finishForeignChild(node);
    this.recordElement(node, false);
    if (
      node.namespaceURI === HTML_NAMESPACE &&
      node.tagName === 'template' &&
      'content' in node &&
      node.content
    ) {
      node.content.childNodes.length = 0;
      this.pruneElement(node);
      return;
    }
    if (isRetainedHtmlContainer(node)) {
      return;
    }
    if (this.activeFormattingElements.getElementEntry(node)) {
      // parse5 pops formatting elements before removing their entry from
      // `activeFormattingElements`; defer pruning until tag handling finishes.
      this.pendingPrune.push(node);
      return;
    }
    this.pruneElement(node);
  }

  override onStartTag(token: Parameters<Parser<DefaultTreeAdapterMap>['onStartTag']>[0]): void {
    this.takeLastAppended();
    super.onStartTag(token);
    this.drainPendingPrune();
    // Release self-closing foreign elements (e.g. `<path/>`) and HTML void
    // elements (`<img>`, `<br>`) that are appended without being pushed onto
    // `openElements`, recording any self-closing foreign script/style boundary
    // and flushing preceding foreign `#text` first so subsequent text nodes
    // never merge across the dropped element.
    const appended = this.takeLastAppended();
    if (
      appended &&
      this.openElements.current !== appended &&
      !isRetainedHtmlContainer(appended) &&
      !this.activeFormattingElements.getElementEntry(appended)
    ) {
      if (
        this.trackForeignScriptStyle &&
        appended.namespaceURI !== HTML_NAMESPACE &&
        (appended.tagName === 'script' || appended.tagName === 'style') &&
        appended.sourceCodeLocation?.startTag
      ) {
        const endAt = appended.sourceCodeLocation.startTag.endOffset;
        this.scriptCloseRanges.set(endAt, { bodyEnd: endAt, afterTag: endAt, foreign: true });
      }
      this.finishForeignChild(appended);
      this.pruneElement(appended);
    }
    if (token.location) {
      this.maybePause(token.location.endOffset);
    }
  }

  override onEndTag(token: Parameters<Parser<DefaultTreeAdapterMap>['onEndTag']>[0]): void {
    super.onEndTag(token);
    this.drainPendingPrune();
    if (token.location) {
      this.maybePause(token.location.endOffset);
    }
  }

  override onComment(token: Parameters<Parser<DefaultTreeAdapterMap>['onComment']>[0]): void {
    super.onComment(token);
    if (token.location) {
      this.maybePause(token.location.endOffset);
    }
  }

  override onCharacter(token: Parameters<Parser<DefaultTreeAdapterMap>['onCharacter']>[0]): void {
    if (token.chars.length === 0) return;
    super.onCharacter(token);
  }

  override onNullCharacter(
    token: Parameters<Parser<DefaultTreeAdapterMap>['onNullCharacter']>[0],
  ): void {
    if (token.chars.length === 0) return;
    super.onNullCharacter(token);
  }

  override onWhitespaceCharacter(
    token: Parameters<Parser<DefaultTreeAdapterMap>['onWhitespaceCharacter']>[0],
  ): void {
    if (token.chars.length === 0) return;
    super.onWhitespaceCharacter(token);
  }

  override onEof(token: Parameters<Parser<DefaultTreeAdapterMap>['onEof']>[0]): void {
    if (!this.finalized) {
      // parse5 re-enters `onEof` when unwinding unclosed text/template elements
      // at EOF; record open protected elements once so the second invocation
      // never overwrites already-extracted foreign segments with empty text.
      this.finalized = true;
      for (let i = this.openElements.stackTop; i >= 0; i -= 1) {
        const el = this.openElements.items[i];
        if (el) this.recordElement(el, true);
      }
    }
    super.onEof(token);
  }
}

/**
 * Extracts exact source ranges in `html` that asset rewriters must copy verbatim:
 * 1. Foreign-content (SVG/MathML) CDATA sections (`<![CDATA[...]]>`), bounded to
 *    each foreign `#text` node's slice so scans remain strictly linear O(n).
 * 2. HTML `<textarea>` and `<title>` RCDATA bodies (after their opening tag, so
 *    opening-tag attributes like `style="background-image:url(...)"` are still
 *    rewritten).
 * 3. Double-escaped HTML `<script>` and non-trivial foreign `<script>`/`<style>`
 *    boundaries (including self-closing `<script/>`/`<style/>`, implicit ancestor
 *    closes, nested tags, and foreign comments spanning a closing tag).
 *
 * Returns `null` via a fast pre-filter when none of those candidates are present.
 * When candidates exist, `ProtectedSpanParser` prunes completed/self-closing/void
 * subtrees during streaming parsing and pauses as soon as the last candidate's
 * protected range finishes so trailing tables/SVG paths are never parsed or retained.
 */
export function collectProtectedHtmlSpans(
  html: string,
  options?: { includeRcdata?: boolean },
): ProtectedHtmlSpans | null {
  lastParseStats.protectedRan = false;
  lastParseStats.protectedCharsConsumed = 0;
  lastParseStats.maxProtectedRetainedChildren = 0;
  const firstForeignRoot = findFirstForeignRootOffset(html);
  const lastCdataIdx = firstForeignRoot >= 0 ? html.lastIndexOf('<![CDATA[') : -1;
  const lastCdataStart = lastCdataIdx > firstForeignRoot ? lastCdataIdx : -1;
  const mayHaveForeignCdata = lastCdataStart >= 0;
  const lastForeignScriptStyleStart =
    firstForeignRoot >= 0 ? findLastForeignScriptOrStyleCandidateStart(html, firstForeignRoot) : -1;
  const mayHaveForeignScriptStyle = mayHaveForeignCdata || lastForeignScriptStyleStart >= 0;
  const includeRcdata = options?.includeRcdata ?? true;
  const lastRcdataStart = includeRcdata ? findLastRcdataCandidateStart(html) : -1;
  const mayHaveRcdata = lastRcdataStart >= 0;
  const lastScriptStart = findLastDoubleEscapedScriptStart(html);
  const mayHaveDoubleEscapedScript = lastScriptStart >= 0;
  if (
    !mayHaveForeignCdata &&
    !mayHaveForeignScriptStyle &&
    !mayHaveRcdata &&
    !mayHaveDoubleEscapedScript
  ) {
    return null;
  }

  lastParseStats.protectedRan = true;
  const lastCandidateStart = Math.max(
    lastCdataStart,
    lastForeignScriptStyleStart,
    lastRcdataStart,
    lastScriptStart,
  );
  const parser = new ProtectedSpanParser(
    html,
    lastCandidateStart,
    mayHaveForeignCdata,
    mayHaveRcdata,
    mayHaveDoubleEscapedScript,
    mayHaveForeignScriptStyle,
  );
  // When the final candidate is a CDATA section, stop right at its closing `]]>`
  // boundary when no protected element or open tag/comment remains, avoiding
  // tokenizing a multi-megabyte trailing element (e.g. `<image href="data:...">`).
  const lastCdataClose =
    lastCdataStart >= 0 && lastCdataStart === lastCandidateStart
      ? html.indexOf(']]>', lastCdataStart + 9)
      : -1;
  const lastCdataEnd = lastCdataClose >= 0 ? lastCdataClose + 3 : html.length;
  if (lastCdataEnd < html.length) {
    parser.probeTokenizer.write(html.slice(0, lastCdataEnd), false);
    if (!parser.probeTokenizer.isPaused()) {
      if (parser.canFinishAtSliceBoundary()) {
        parser.probeTokenizer.write('', true);
      } else {
        parser.probeTokenizer.write(html.slice(lastCdataEnd), true);
      }
    }
  } else {
    parser.probeTokenizer.write(html, true);
  }
  lastParseStats.protectedCharsConsumed = parser.probeTokenizer.getCharsConsumed();

  if (
    parser.cdataEnds.size === 0 &&
    parser.rcdataBodyEnds.size === 0 &&
    parser.scriptCloseRanges.size === 0
  ) {
    return null;
  }
  const cdataRanges =
    parser.cdataEnds.size > 0
      ? [...parser.cdataEnds.entries()].sort((a, b) => a[0] - b[0])
      : [];
  return {
    cdataEnds: parser.cdataEnds,
    cdataRanges,
    rcdataBodyEnds: parser.rcdataBodyEnds,
    scriptCloseRanges: parser.scriptCloseRanges,
  };
}

/**
 * Creates a single-pass streaming `parse5` resolver that advances only as far as
 * each queried `<![CDATA[` or `<script>`/`<style>` boundary requires. Used by
 * `htmlSitePreview.ts` so `hasHtmlLocalAssetRefs` (`stopOnFirst`) never parses
 * past the first discovered local asset even when later SVG CDATA blocks exist.
 */
export function createIncrementalProtectedSpanResolver(
  html: string,
): IncrementalProtectedSpanResolver {
  let foreignRootComputed = false;
  let cachedForeignRoot = -1;
  let parser: ProtectedSpanParser | null = null;
  let cursor = 0;
  let eofFed = false;
  let finished = false;
  let bogusCommentStart = -1;
  let bogusCommentEnd = -1;

  const firstForeignRoot = (): number => {
    if (!foreignRootComputed) {
      foreignRootComputed = true;
      cachedForeignRoot = findFirstForeignRootOffset(html);
    }
    return cachedForeignRoot;
  };

  const ensureParser = (): ProtectedSpanParser => {
    if (!parser) {
      lastParseStats.protectedRan = true;
      const hasForeign = firstForeignRoot() >= 0;
      parser = new ProtectedSpanParser(html, 0, hasForeign, true, true, hasForeign);
      // Keep incremental preprocessor buffer bounded (8 KiB) across many small
      // adjacent CDATA / foreign-element probes instead of retaining megabytes.
      parser.probeTokenizer.preprocessor.bufferWaterline = 8_192;
    }
    return parser;
  };

  const advanceUntil = (
    stopTarget: number,
    hardMaxCursor?: number,
    preferredLimit?: number,
  ): void => {
    const p = ensureParser();
    p.setStopTarget(stopTarget);
    if (p.probeTokenizer.isPaused()) {
      p.probeTokenizer.resume();
    }
    let step = HEAD_PROBE_INITIAL_STEP;
    while (!finished && !p.probeTokenizer.isPaused()) {
      if (hardMaxCursor !== undefined && cursor >= hardMaxCursor) {
        break;
      }
      if (cursor >= html.length) {
        if (!eofFed) {
          eofFed = true;
          p.probeTokenizer.write('', true);
        }
        if (!p.probeTokenizer.isPaused()) {
          finished = true;
        }
        break;
      }
      const ceiling =
        hardMaxCursor !== undefined ? Math.min(html.length, hardMaxCursor) : html.length;
      let nextEnd: number;
      if (
        preferredLimit !== undefined &&
        cursor < preferredLimit &&
        preferredLimit - cursor <= HEAD_PROBE_INITIAL_STEP
      ) {
        nextEnd = Math.min(ceiling, preferredLimit);
      } else if (hardMaxCursor !== undefined) {
        nextEnd = Math.min(ceiling, cursor + HEAD_PROBE_MAX_STEP);
      } else {
        nextEnd = Math.min(ceiling, cursor + step);
        step = Math.min(HEAD_PROBE_MAX_STEP, step * 4);
      }
      const isLast = nextEnd >= html.length;
      if (isLast) eofFed = true;
      p.probeTokenizer.write(html.slice(cursor, nextEnd), isLast);
      lastParseStats.maxProtectedBufferChars = Math.max(
        lastParseStats.maxProtectedBufferChars,
        p.probeTokenizer.preprocessor.html.length,
      );
      cursor = nextEnd;
      if (!isLast) {
        if (p.probeTokenizer.flushAndDropParsedText()) {
          p.flushOpenForeignTexts(true);
        }
      }
      if (isLast && !p.probeTokenizer.isPaused()) {
        finished = true;
      }
    }
    lastParseStats.protectedCharsConsumed = p.probeTokenizer.getCharsConsumed();
  };

  return {
    firstForeignRoot,
    peekScriptOrStyleAt: (bodyStart) => parser?.scriptCloseRanges.get(bodyStart),
    resolveScriptOrStyleAt: (bodyStart, hintEnd) => {
      const existing = parser?.scriptCloseRanges.get(bodyStart);
      if (existing) return existing;
      if (
        parser &&
        parser.probeTokenizer.getCharsConsumed() > bodyStart &&
        parser.isOpenProtectedEmpty()
      ) {
        return parser.scriptCloseRanges.get(bodyStart);
      }
      advanceUntil(bodyStart - 1, undefined, hintEnd);
      return parser?.scriptCloseRanges.get(bodyStart);
    },
    peekRcdataEndAt: (bodyStart) => parser?.rcdataAfterTagEnds.get(bodyStart),
    resolveRcdataEndAt: (bodyStart, hintEnd) => {
      const existing = parser?.rcdataAfterTagEnds.get(bodyStart);
      if (existing !== undefined) return existing;
      if (
        parser &&
        parser.probeTokenizer.getCharsConsumed() > bodyStart &&
        parser.isOpenProtectedEmpty()
      ) {
        return parser.rcdataAfterTagEnds.get(bodyStart);
      }
      advanceUntil(bodyStart - 1, undefined, hintEnd);
      return parser?.rcdataAfterTagEnds.get(bodyStart);
    },
    resolveCdataAt: (cdataStart) => {
      if (parser?.cdataEnds.has(cdataStart)) {
        return parser.cdataEnds.get(cdataStart);
      }
      if (cdataStart >= bogusCommentStart && cdataStart < bogusCommentEnd) {
        return undefined;
      }
      const root = firstForeignRoot();
      if (root < 0 || cdataStart <= root) return undefined;
      const p = ensureParser();
      const cdataOpenEnd = Math.min(html.length, cdataStart + 9);
      const consumedBefore = p.probeTokenizer.getCharsConsumed();
      if (consumedBefore > cdataOpenEnd) {
        p.flushOpenForeignTexts();
        p.recordPendingForeignText();
        return p.cdataEnds.get(cdataStart);
      }
      // First advance to `cdataStart` so completed preceding foreign CDATA text
      // can flush and drop from the preprocessor buffer in clean DATA state
      // before entering the next CDATA section.
      if (consumedBefore < cdataStart) {
        advanceUntil(cdataStart, cdataStart);
      }
      // Then feed the 9-char `<![CDATA[` opener so any pending character
      // reference (e.g. `AT&T<![CDATA[...`) settles and parse5 enters
      // `CDATA_SECTION` state iff this opener is truly foreign CDATA.
      if (p.probeTokenizer.getCharsConsumed() < cdataOpenEnd) {
        advanceUntil(cdataOpenEnd, cdataOpenEnd);
      }
      const consumedNow = p.probeTokenizer.getCharsConsumed();
      if (consumedNow === cdataOpenEnd) {
        if (p.probeTokenizer.isInCdataSection()) {
          const close = html.indexOf(']]>', cdataStart + 9);
          const end = close >= 0 ? close + 3 : html.length;
          p.recordCdataSpan(p.openElements.current, cdataStart, end);
          return end;
        }
        // In HTML namespace, `<![CDATA[` opens a bogus comment that consumes
        // everything until the next `>`; skip all repeated `<![CDATA[` inside
        // it without feeding 9-char chunks into the unfinished comment token.
        if (p.probeTokenizer.getActiveCommentStartOffset() === cdataStart) {
          const gt = html.indexOf('>', cdataOpenEnd);
          bogusCommentStart = cdataStart;
          bogusCommentEnd = gt >= 0 ? gt + 1 : html.length;
        }
        return undefined;
      }
      p.flushOpenForeignTexts();
      p.recordPendingForeignText();
      return p.cdataEnds.get(cdataStart);
    },
  };
}

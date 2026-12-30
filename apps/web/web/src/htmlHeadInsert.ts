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
const HEAD_PROBE_INITIAL_STEP = 4_096;
const HEAD_PROBE_MAX_STEP = 262_144;
const KEEP_PRUNED_TAGS = new Set(['html', 'head', 'body', 'frameset', 'table', 'template']);

class ProbeTokenizer extends Tokenizer {
  isPaused(): boolean {
    return this.paused;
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
  readonly unclosedAtEof = new Set<DefaultTreeAdapterTypes.Node>();
  readonly probeTokenizer: ProbeTokenizer;
  private readonly stopAtHeadOpen: boolean;
  private readonly hasEnteredBody: () => boolean;
  private readonly takeLastTemplateChild: () => DefaultTreeAdapterTypes.Element | null;
  private readonly pendingTemplatePrune: DefaultTreeAdapterTypes.Element[] = [];

  constructor(stopAtHeadOpen: boolean) {
    let enteredBody = false;
    let lastTemplateChild: DefaultTreeAdapterTypes.Element | null = null;
    // eslint-disable-next-line prefer-const -- assigned right after super()
    let parserRef: HeadStopParser | null = null;
    const treeAdapter: typeof defaultTreeAdapter = {
      ...defaultTreeAdapter,
      appendChild(parentNode, newNode) {
        defaultTreeAdapter.appendChild(parentNode, newNode);
        if (!parserRef) return;
        if (parserRef.tmplInsertionModeStack.length > 0) {
          if ('tagName' in newNode) {
            lastTemplateChild = newNode as DefaultTreeAdapterTypes.Element;
          }
          return;
        }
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
    };
    super({ sourceCodeLocationInfo: true, scriptingEnabled: true, treeAdapter });
    this.probeTokenizer = new ProbeTokenizer(this.options, this);
    this.tokenizer = this.probeTokenizer;
    parserRef = this;
    this.stopAtHeadOpen = stopAtHeadOpen;
    this.hasEnteredBody = () => enteredBody;
    this.takeLastTemplateChild = () => {
      const node = lastTemplateChild;
      lastTemplateChild = null;
      return node;
    };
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

  private pruneTemplateElement(node: DefaultTreeAdapterTypes.Element): void {
    node.childNodes.length = 0;
    const parent = node.parentNode;
    if (
      parent &&
      'childNodes' in parent &&
      parent.childNodes[parent.childNodes.length - 1] === node
    ) {
      parent.childNodes.pop();
    }
  }

  private drainPendingTemplatePrune(): void {
    if (this.pendingTemplatePrune.length === 0) return;
    for (let i = this.pendingTemplatePrune.length - 1; i >= 0; i -= 1) {
      const node = this.pendingTemplatePrune[i]!;
      if (!this.activeFormattingElements.getElementEntry(node)) {
        this.pruneTemplateElement(node);
      }
    }
    this.pendingTemplatePrune.length = 0;
  }

  override onItemPop(node: DefaultTreeAdapterTypes.ParentNode, isTop: boolean): void {
    super.onItemPop(node, isTop);
    if (!('tagName' in node)) return;
    if (node.tagName === 'template' && 'content' in node && node.content) {
      node.content.childNodes.length = 0;
      this.pendingTemplatePrune.length = 0;
      return;
    }
    if (this.tmplInsertionModeStack.length === 0 || KEEP_PRUNED_TAGS.has(node.tagName)) {
      return;
    }
    if (this.activeFormattingElements.getElementEntry(node)) {
      this.pendingTemplatePrune.push(node);
      return;
    }
    this.pruneTemplateElement(node);
  }

  override onStartTag(token: Parameters<Parser<DefaultTreeAdapterMap>['onStartTag']>[0]): void {
    this.takeLastTemplateChild();
    super.onStartTag(token);
    this.drainPendingTemplatePrune();
    if (this.tmplInsertionModeStack.length > 0) {
      const appended = this.takeLastTemplateChild();
      if (
        appended &&
        this.openElements.current !== appended &&
        !KEEP_PRUNED_TAGS.has(appended.tagName) &&
        !this.activeFormattingElements.getElementEntry(appended)
      ) {
        this.pruneTemplateElement(appended);
      }
    }
    this.maybePause();
  }

  override onEndTag(token: Parameters<Parser<DefaultTreeAdapterMap>['onEndTag']>[0]): void {
    const hadHeadBefore = this.headElement !== null;
    const inHeadBefore = hadHeadBefore && this.openElements.current === this.headElement;
    super.onEndTag(token);
    this.drainPendingTemplatePrune();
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
        if (headCloseAt < 0 && !parser.unclosedAtEof.has(child) && headLoc?.endTag) {
          headCloseAt = headLoc.endTag.startOffset;
        }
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
const SCRIPT_TAG_RE = /<script(?=[\t\n\f\r />])/gi;

export interface ScriptCloseRange {
  bodyEnd: number;
  afterTag: number;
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
    return { bodyEnd: idx, afterTag: idx + match[0].length, found: true };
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

class ProtectedSpanParser extends Parser<DefaultTreeAdapterMap> {
  readonly cdataEnds = new Map<number, number>();
  readonly rcdataBodyEnds = new Map<number, number>();
  readonly scriptCloseRanges = new Map<number, ScriptCloseRange>();
  private readonly rawHtml: string;
  private readonly lastCandidateStart: number;
  private readonly trackCdata: boolean;
  private readonly trackRcdata: boolean;
  private readonly trackScripts: boolean;
  private readonly takeLastAppended: () => DefaultTreeAdapterTypes.Element | null;
  private readonly pendingPrune: DefaultTreeAdapterTypes.Element[] = [];
  private openProtected = 0;
  private finalized = false;

  constructor(
    rawHtml: string,
    lastCandidateStart: number,
    trackCdata: boolean,
    trackRcdata: boolean,
    trackScripts: boolean,
  ) {
    let lastAppended: DefaultTreeAdapterTypes.Element | null = null;
    const treeAdapter: typeof defaultTreeAdapter = {
      ...defaultTreeAdapter,
      appendChild(parentNode, newNode) {
        defaultTreeAdapter.appendChild(parentNode, newNode);
        if ('tagName' in newNode) {
          lastAppended = newNode as DefaultTreeAdapterTypes.Element;
        }
      },
    };
    super({ sourceCodeLocationInfo: true, scriptingEnabled: true, treeAdapter });
    this.rawHtml = rawHtml;
    this.lastCandidateStart = lastCandidateStart;
    this.trackCdata = trackCdata;
    this.trackRcdata = trackRcdata;
    this.trackScripts = trackScripts;
    this.takeLastAppended = () => {
      const node = lastAppended;
      lastAppended = null;
      return node;
    };
  }

  private isProtectedElement(node: DefaultTreeAdapterTypes.ParentNode): boolean {
    if (!('tagName' in node)) return false;
    if (this.trackCdata && node.namespaceURI !== HTML_NAMESPACE) return true;
    if (
      this.trackRcdata &&
      node.namespaceURI === HTML_NAMESPACE &&
      (node.tagName === 'textarea' || node.tagName === 'title')
    ) {
      return true;
    }
    return this.trackScripts && node.namespaceURI === HTML_NAMESPACE && node.tagName === 'script';
  }

  private recordForeignTexts(node: DefaultTreeAdapterTypes.ParentNode): void {
    if (!this.trackCdata || !('tagName' in node) || node.namespaceURI === HTML_NAMESPACE) return;
    for (const child of node.childNodes) {
      if (child.nodeName !== '#text' || !child.sourceCodeLocation) continue;
      const { startOffset, endOffset } = child.sourceCodeLocation;
      const slice = this.rawHtml.slice(startOffset, endOffset);
      let local = slice.indexOf('<![CDATA[');
      while (local >= 0) {
        const close = slice.indexOf(']]>', local + 9);
        const end = close >= 0 ? close + 3 : slice.length;
        this.cdataEnds.set(startOffset + local, startOffset + end);
        local = slice.indexOf('<![CDATA[', end);
      }
    }
  }

  private recordElement(node: DefaultTreeAdapterTypes.ParentNode, atEof: boolean): void {
    if (!('tagName' in node)) return;
    if (
      ((this.trackScripts || this.trackCdata) && node.tagName === 'script') ||
      (this.trackCdata && node.tagName === 'style' && node.namespaceURI !== HTML_NAMESPACE)
    ) {
      if (node.sourceCodeLocation?.startTag) {
        const bodyStart = node.sourceCodeLocation.startTag.endOffset;
        let bodyEnd: number;
        let afterTag: number;
        if (node.sourceCodeLocation.endTag) {
          bodyEnd = node.sourceCodeLocation.endTag.startOffset;
          afterTag = node.sourceCodeLocation.endTag.endOffset;
        } else if (!atEof && node.namespaceURI !== HTML_NAMESPACE) {
          // Foreign `<script>`/`<style>` implicitly closed before EOF (e.g. by `<br>` breaking out of `<svg>`).
          const closeAt = Math.max(bodyStart, node.sourceCodeLocation.endOffset);
          bodyEnd = closeAt;
          afterTag = closeAt;
        } else {
          bodyEnd = this.rawHtml.length;
          afterTag = this.rawHtml.length;
        }
        this.scriptCloseRanges.set(bodyStart, { bodyEnd, afterTag });
      }
    }
    if (
      this.trackRcdata &&
      node.namespaceURI === HTML_NAMESPACE &&
      (node.tagName === 'textarea' || node.tagName === 'title') &&
      node.sourceCodeLocation?.startTag
    ) {
      const bodyStart = node.sourceCodeLocation.startTag.endOffset;
      const bodyEnd = node.sourceCodeLocation.endTag
        ? node.sourceCodeLocation.endTag.startOffset
        : this.rawHtml.length;
      if (bodyEnd > bodyStart) {
        this.rcdataBodyEnds.set(bodyStart, bodyEnd);
      }
      return;
    }
    this.recordForeignTexts(node);
  }

  private maybePause(offset: number): void {
    if (offset > this.lastCandidateStart && this.openProtected === 0) {
      this.tokenizer.pause();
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
        this.recordForeignTexts(parent);
        parent.childNodes.length = 0;
      } else if (parent.childNodes[parent.childNodes.length - 1] === node) {
        parent.childNodes.pop();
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
    this.recordElement(node, false);
    if (node.tagName === 'template' && 'content' in node && node.content) {
      node.content.childNodes.length = 0;
      return;
    }
    if (KEEP_PRUNED_TAGS.has(node.tagName)) {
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
      !KEEP_PRUNED_TAGS.has(appended.tagName) &&
      !this.activeFormattingElements.getElementEntry(appended)
    ) {
      if (
        (this.trackScripts || this.trackCdata) &&
        appended.namespaceURI !== HTML_NAMESPACE &&
        (appended.tagName === 'script' || appended.tagName === 'style') &&
        appended.sourceCodeLocation?.startTag
      ) {
        const endAt = appended.sourceCodeLocation.startTag.endOffset;
        this.scriptCloseRanges.set(endAt, { bodyEnd: endAt, afterTag: endAt });
      }
      this.pruneElement(appended);
    }
    if (token.location) {
      this.maybePause(token.location.startOffset);
    }
  }

  override onEndTag(token: Parameters<Parser<DefaultTreeAdapterMap>['onEndTag']>[0]): void {
    super.onEndTag(token);
    this.drainPendingPrune();
    if (token.location) {
      this.maybePause(token.location.startOffset);
    }
  }

  override onComment(token: Parameters<Parser<DefaultTreeAdapterMap>['onComment']>[0]): void {
    super.onComment(token);
    if (token.location) {
      this.maybePause(token.location.endOffset);
    }
  }

  override onEof(token: Parameters<Parser<DefaultTreeAdapterMap>['onEof']>[0]): void {
    for (let i = this.openElements.stackTop; i >= 0; i -= 1) {
      const el = this.openElements.items[i];
      if (el) this.recordElement(el, true);
    }
    this.finalized = true;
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
 *
 * Returns `null` via a fast pre-filter when `html` has no foreign CDATA and no
 * `<textarea>`/`<title>` containing `<`. When candidates exist, `ProtectedSpanParser`
 * prunes completed/self-closing/void subtrees during streaming parsing and pauses
 * as soon as the last candidate's context closes so trailing tables/bodies are
 * never parsed or retained.
 */
export function collectProtectedHtmlSpans(
  html: string,
  options?: { includeRcdata?: boolean },
): ProtectedHtmlSpans | null {
  const lastCdataStart =
    html.includes('<![CDATA[') && FOREIGN_ROOT_RE.test(html) ? html.lastIndexOf('<![CDATA[') : -1;
  const mayHaveForeignCdata = lastCdataStart >= 0;
  const includeRcdata = options?.includeRcdata ?? true;
  const lastRcdataStart = includeRcdata ? findLastRcdataCandidateStart(html) : -1;
  const mayHaveRcdata = lastRcdataStart >= 0;
  const lastScriptStart = findLastDoubleEscapedScriptStart(html);
  const mayHaveDoubleEscapedScript = lastScriptStart >= 0;
  if (!mayHaveForeignCdata && !mayHaveRcdata && !mayHaveDoubleEscapedScript) return null;

  const lastCandidateStart = Math.max(lastCdataStart, lastRcdataStart, lastScriptStart);
  const parser = new ProtectedSpanParser(
    html,
    lastCandidateStart,
    mayHaveForeignCdata,
    mayHaveRcdata,
    mayHaveDoubleEscapedScript,
  );
  parser.tokenizer.write(html, true);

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

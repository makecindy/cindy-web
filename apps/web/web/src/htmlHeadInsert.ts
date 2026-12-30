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
  parse,
  Parser,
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
  if (content.length > 0) {
    parser.tokenizer.write(content, true);
  }

  let doctypeEnd = -1;
  let htmlOpenEnd = -1;
  let headOpenEnd = -1;
  let headCloseAt = parser.explicitHeadCloseAt;
  let bodyOpenAt = -1;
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
const TEXTAREA_TAG_RE = /<textarea(?=[\t\n\f\r />])/i;

export interface ProtectedHtmlSpans {
  /** Maps `<![CDATA[` start offset -> exclusive end offset for real SVG/MathML CDATA sections. */
  cdataEnds: ReadonlyMap<number, number>;
  /** Maps body start offset (immediately after `<textarea ...>` / `<title ...>`) -> exclusive body end offset. */
  rcdataBodyEnds: ReadonlyMap<number, number>;
}

function hasTitleWithInnerMarkup(html: string): boolean {
  const titleRe = /<title(?=[\t\n\f\r />])/gi;
  let match: RegExpExecArray | null;
  while ((match = titleRe.exec(html)) !== null) {
    const openEnd = findHtmlStartTagEnd(html, match.index + 6);
    if (openEnd < 0) return true;
    const skippedLt = html.indexOf('<', match.index + 6);
    if (skippedLt >= 0 && skippedLt < openEnd) return true;
    const nextLt = html.indexOf('<', openEnd + 1);
    if (nextLt < 0) return false;
    const nextCloseDelim = html.charCodeAt(nextLt + 7);
    const isImmediateTitleClose =
      html.slice(nextLt, nextLt + 7).toLowerCase() === '</title' &&
      (nextLt + 7 >= html.length ||
        isHtmlWhitespaceCode(nextCloseDelim) ||
        nextCloseDelim === 62 /* '>' */ ||
        nextCloseDelim === 47 /* '/' */);
    if (!isImmediateTitleClose) return true;
    titleRe.lastIndex = nextLt + 7;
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
 * Returns `null` via a fast pre-filter when `html` has no foreign CDATA,
 * `<textarea>`, or `<title>` containing `<`, avoiding `parse5` on ordinary pages.
 */
export function collectProtectedHtmlSpans(html: string): ProtectedHtmlSpans | null {
  const mayHaveForeignCdata = html.includes('<![CDATA[') && FOREIGN_ROOT_RE.test(html);
  const mayHaveRcdata = TEXTAREA_TAG_RE.test(html) || hasTitleWithInnerMarkup(html);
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

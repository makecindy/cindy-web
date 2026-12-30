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
  Parser,
  type DefaultTreeAdapterMap,
  type DefaultTreeAdapterTypes,
} from 'parse5';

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
    if (this.tmplInsertionModeStack.length > 0) return;
    if (this.stopAtHeadOpen && this.headElement?.sourceCodeLocation?.startTag) {
      this.tokenizer.pause();
      return;
    }
    if (this.headElement?.sourceCodeLocation?.endTag || this.hasEnteredBody()) {
      this.tokenizer.pause();
    }
  }

  override onStartTag(token: Parameters<Parser<DefaultTreeAdapterMap>['onStartTag']>[0]): void {
    super.onStartTag(token);
    this.maybePause();
  }

  override onEndTag(token: Parameters<Parser<DefaultTreeAdapterMap>['onEndTag']>[0]): void {
    super.onEndTag(token);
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
  let headCloseAt = -1;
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
        if (headLoc?.endTag) headCloseAt = headLoc.endTag.startOffset;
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
            !('endTag' in loc && loc.endTag)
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

/**
 * HTML5-compliant `<head>` insertion helpers powered by `parse5` (already
 * bundled via `@cindy/maker-shared`). Feeds `parse5`'s streaming `Parser` in
 * small chunks and stops as soon as the relevant `<head>` boundary is reached
 * (or the parser enters `<body>` outside `<template>`), so megabytes of
 * inlined base64 body assets are never parsed while preserving full WHATWG
 * HTML5 semantics (`scriptingEnabled: true`) and UTF-16 source offsets.
 */
import {
  InsertionMode,
  Parser,
  type DefaultTreeAdapterMap,
  type DefaultTreeAdapterTypes,
} from 'parse5';

const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const HEAD_SCAN_CHUNK_CHARS = 4096;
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

function isPastHeadInsertionMode(mode: InsertionMode): boolean {
  return (
    mode === InsertionMode.IN_BODY ||
    mode === InsertionMode.IN_FRAMESET ||
    mode === InsertionMode.AFTER_BODY ||
    mode === InsertionMode.AFTER_FRAMESET ||
    mode === InsertionMode.AFTER_AFTER_BODY ||
    mode === InsertionMode.AFTER_AFTER_FRAMESET
  );
}

function findHeadInsertionOffsets(
  content: string,
  stopAtHeadOpen: boolean,
): { startAt: number; endAt: number } {
  const parser = new Parser<DefaultTreeAdapterMap>({
    sourceCodeLocationInfo: true,
    scriptingEnabled: true,
  });
  for (let offset = 0; offset < content.length; ) {
    let end = Math.min(content.length, offset + HEAD_SCAN_CHUNK_CHARS);
    if (end < content.length) {
      const last = content.charCodeAt(end - 1);
      if (
        (last >= 0xd800 && last <= 0xdbff) ||
        (last === 13 /* '\r' */ && content.charCodeAt(end) === 10 /* '\n' */)
      ) {
        end += 1;
      }
    }
    parser.tokenizer.write(content.slice(offset, end), end >= content.length);
    offset = end;

    if (stopAtHeadOpen && parser.headElement?.sourceCodeLocation?.startTag) break;
    if (parser.headElement?.sourceCodeLocation?.endTag) break;
    if (parser.tmplInsertionModeStack.length === 0 && isPastHeadInsertionMode(parser.insertionMode)) {
      break;
    }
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

/**
 * Zero-dependency HTML5 scanning, basic entity decoding, and inline `<script>`
 * JSON serialization primitives shared across web preview/sandbox modules.
 *
 * Kept intentionally pure (no React, DOM, or heavy imports) so lazy-loaded
 * chunks like DrawioPreviewPane stay small and tree-shake cleanly.
 */

export function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

export function isValidEntityCodePoint(code: number): boolean {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
}

/**
 * Single-pass basic HTML entity decoder (avoiding double-unescaping) that
 * rejects NUL (`<= 0`), out-of-range (`> 0x10ffff`), and lone UTF-16 surrogate
 * (`0xd800..0xdfff`) numeric character references.
 */
export function decodeHtmlEntities(value: string): string {
  if (!value.includes('&')) return value;
  return value.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|(amp|quot|apos|lt|gt));/gi,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex) {
        const code = Number.parseInt(hex, 16);
        return isValidEntityCodePoint(code) ? String.fromCodePoint(code) : match;
      }
      if (dec) {
        const code = Number.parseInt(dec, 10);
        return isValidEntityCodePoint(code) ? String.fromCodePoint(code) : match;
      }
      switch (named?.toLowerCase()) {
        case 'amp':
          return '&';
        case 'quot':
          return '"';
        case 'apos':
          return "'";
        case 'lt':
          return '<';
        case 'gt':
          return '>';
        default:
          return match;
      }
    },
  );
}

export function isHtmlWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 12 || code === 13;
}

export function isHtmlWhitespace(ch: string | undefined): boolean {
  return ch !== undefined && isHtmlWhitespaceCode(ch.charCodeAt(0));
}

export function isHtmlTagNameBoundary(ch: string | undefined): boolean {
  return ch === '>' || ch === '/' || isHtmlWhitespace(ch);
}

export function isAsciiLetterCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

export function startsWithAsciiIgnoreCase(
  text: string,
  pos: number,
  lowerNeedle: string,
): boolean {
  if (pos + lowerNeedle.length > text.length) return false;
  for (let i = 0; i < lowerNeedle.length; i += 1) {
    let code = text.charCodeAt(pos + i);
    if (code >= 65 && code <= 90) code += 32;
    if (code !== lowerNeedle.charCodeAt(i)) return false;
  }
  return true;
}

/**
 * Finds the index immediately after the closing `>` of an HTML5 comment
 * starting at `commentStart` (where `html.startsWith('<!--', commentStart)`).
 * Handles abrupt empty comments (`<!-->`, `<!--->`), standard `-->`, and
 * HTML5 comment-end-bang `--!>` in strict O(n) time. Returns -1 if unclosed.
 */
export function findHtmlCommentEnd(html: string, commentStart: number): number {
  const bodyStart = commentStart + 4;
  if (bodyStart >= html.length) return -1;
  if (html.charCodeAt(bodyStart) === 62 /* '>' */) {
    return bodyStart + 1;
  }
  if (
    html.charCodeAt(bodyStart) === 45 /* '-' */ &&
    bodyStart + 1 < html.length &&
    html.charCodeAt(bodyStart + 1) === 62 /* '>' */
  ) {
    return bodyStart + 2;
  }
  let search = bodyStart;
  while (search < html.length) {
    const dashDash = html.indexOf('--', search);
    if (dashDash < 0) return -1;
    let afterDashes = dashDash + 2;
    while (afterDashes < html.length && html.charCodeAt(afterDashes) === 45 /* '-' */) {
      afterDashes += 1;
    }
    if (afterDashes >= html.length) return -1;
    const nextCode = html.charCodeAt(afterDashes);
    if (nextCode === 62 /* '>' */) {
      return afterDashes + 1;
    }
    if (
      nextCode === 33 /* '!' */ &&
      afterDashes + 1 < html.length &&
      html.charCodeAt(afterDashes + 1) === 62 /* '>' */
    ) {
      return afterDashes + 2;
    }
    search = afterDashes;
  }
  return -1;
}

const enum TagScanState {
  TagName = 0,
  BeforeAttrName = 1,
  AttrName = 2,
  AfterAttrName = 3,
  BeforeAttrValue = 4,
  UnquotedAttrValue = 5,
}

/**
 * Finds the closing `>` index of an HTML5 start/end tag starting from `from`
 * (either inside the tag name or immediately after it). Follows HTML5 §13.2.5
 * attribute lexing in strict O(n) time so quotes inside unquoted attribute
 * values or attribute names do not enter quoted-string mode.
 *
 * Do NOT use for `<!doctype ...>` or bogus comments (`<!...`, `<?...`), which
 * close at the first `>` per HTML5.
 */
export function findHtmlStartTagEnd(html: string, from: number): number {
  let state = TagScanState.TagName;
  for (let i = from; i < html.length; i += 1) {
    const code = html.charCodeAt(i);
    if (code === 62 /* '>' */) {
      return i;
    }
    switch (state) {
      case TagScanState.TagName:
        if (isHtmlWhitespaceCode(code) || code === 47 /* '/' */) {
          state = TagScanState.BeforeAttrName;
        }
        break;
      case TagScanState.BeforeAttrName:
        if (!isHtmlWhitespaceCode(code) && code !== 47 /* '/' */) {
          state = TagScanState.AttrName;
        }
        break;
      case TagScanState.AttrName:
        if (code === 61 /* '=' */) {
          state = TagScanState.BeforeAttrValue;
        } else if (isHtmlWhitespaceCode(code)) {
          state = TagScanState.AfterAttrName;
        } else if (code === 47 /* '/' */) {
          state = TagScanState.BeforeAttrName;
        }
        break;
      case TagScanState.AfterAttrName:
        if (code === 61 /* '=' */) {
          state = TagScanState.BeforeAttrValue;
        } else if (code === 47 /* '/' */) {
          state = TagScanState.BeforeAttrName;
        } else if (!isHtmlWhitespaceCode(code)) {
          state = TagScanState.AttrName;
        }
        break;
      case TagScanState.BeforeAttrValue:
        if (code === 34 /* '"' */ || code === 39 /* "'" */) {
          const close = html.indexOf(code === 34 ? '"' : "'", i + 1);
          if (close < 0) return -1;
          i = close;
          state = TagScanState.BeforeAttrName;
        } else if (!isHtmlWhitespaceCode(code)) {
          state = TagScanState.UnquotedAttrValue;
        }
        break;
      case TagScanState.UnquotedAttrValue:
        if (isHtmlWhitespaceCode(code)) {
          state = TagScanState.BeforeAttrName;
        }
        break;
    }
  }
  return -1;
}

const enum ScriptScanState {
  Normal = 0,
  Escaped = 1,
  EscapedDash = 2,
  EscapedDashDash = 3,
  DoubleEscaped = 4,
  DoubleEscapedDash = 5,
  DoubleEscapedDashDash = 6,
}

/**
 * Finds the index immediately after the closing `</script...>` tag following
 * HTML5 §13.2.5 script-data, script-data-escaped (`<!--` -> escaped-dash-dash,
 * so `<!-->` / `<!--->` return to normal immediately), and
 * script-data-double-escaped (`<!--<script>`) states in strict O(n) time.
 * Returns -1 if unclosed.
 */
export function findHtmlScriptCloseEnd(html: string, from: number): number {
  const len = html.length;
  let state = ScriptScanState.Normal;
  let i = from;

  while (i < len) {
    if (state === ScriptScanState.Normal) {
      const lt = html.indexOf('<', i);
      if (lt < 0) return -1;
      if (html.startsWith('<!--', lt)) {
        state = ScriptScanState.EscapedDashDash;
        i = lt + 4;
        continue;
      }
      if (
        startsWithAsciiIgnoreCase(html, lt, '</script') &&
        isHtmlTagNameBoundary(html[lt + 8])
      ) {
        const gt = findHtmlStartTagEnd(html, lt + 8);
        return gt >= 0 ? gt + 1 : -1;
      }
      i = lt + 1;
      continue;
    }

    const code = html.charCodeAt(i);
    if (code === 60 /* '<' */) {
      if (state <= ScriptScanState.EscapedDashDash) {
        if (
          startsWithAsciiIgnoreCase(html, i, '</script') &&
          isHtmlTagNameBoundary(html[i + 8])
        ) {
          const gt = findHtmlStartTagEnd(html, i + 8);
          return gt >= 0 ? gt + 1 : -1;
        }
        if (
          startsWithAsciiIgnoreCase(html, i, '<script') &&
          isHtmlTagNameBoundary(html[i + 7])
        ) {
          state = ScriptScanState.DoubleEscaped;
          i += 8;
          continue;
        }
        state = ScriptScanState.Escaped;
      } else {
        if (
          startsWithAsciiIgnoreCase(html, i, '</script') &&
          isHtmlTagNameBoundary(html[i + 8])
        ) {
          state = ScriptScanState.Escaped;
          i += 9;
          continue;
        }
        state = ScriptScanState.DoubleEscaped;
      }
      i += 1;
      continue;
    }

    switch (state) {
      case ScriptScanState.Escaped:
        if (code === 45 /* '-' */) state = ScriptScanState.EscapedDash;
        break;
      case ScriptScanState.EscapedDash:
        state = code === 45 /* '-' */ ? ScriptScanState.EscapedDashDash : ScriptScanState.Escaped;
        break;
      case ScriptScanState.EscapedDashDash:
        if (code === 62 /* '>' */) state = ScriptScanState.Normal;
        else if (code !== 45 /* '-' */) state = ScriptScanState.Escaped;
        break;
      case ScriptScanState.DoubleEscaped:
        if (code === 45 /* '-' */) state = ScriptScanState.DoubleEscapedDash;
        break;
      case ScriptScanState.DoubleEscapedDash:
        state =
          code === 45 /* '-' */
            ? ScriptScanState.DoubleEscapedDashDash
            : ScriptScanState.DoubleEscaped;
        break;
      case ScriptScanState.DoubleEscapedDashDash:
        if (code === 62 /* '>' */) state = ScriptScanState.Normal;
        else if (code !== 45 /* '-' */) state = ScriptScanState.DoubleEscaped;
        break;
    }
    i += 1;
  }

  return -1;
}

/**
 * Finds the index immediately after the closing tag of an HTML5 RAWTEXT or
 * RCDATA element (`</tagName...>`), scanning linearly without lowercasing the
 * full document. Returns -1 if unclosed.
 */
export function findHtmlRawTextCloseEnd(
  html: string,
  lowerTagName: string,
  from: number,
): number {
  const needle = `</${lowerTagName}`;
  let search = from;
  while (search < html.length) {
    const idx = html.indexOf('<', search);
    if (idx < 0) return -1;
    if (
      startsWithAsciiIgnoreCase(html, idx, needle) &&
      isHtmlTagNameBoundary(html[idx + needle.length])
    ) {
      const gt = findHtmlStartTagEnd(html, idx + needle.length);
      return gt >= 0 ? gt + 1 : -1;
    }
    search = idx + 1;
  }
  return -1;
}

const HEAD_RAWTEXT_OR_RCDATA_TAGS = ['script', 'style', 'title', 'noscript', 'noframes'] as const;
const HEAD_VOID_TAGS = ['base', 'basefont', 'bgsound', 'link', 'meta'] as const;
const TEMPLATE_EXTRA_RAWTEXT_OR_RCDATA_TAGS = ['textarea', 'iframe', 'xmp', 'noembed'] as const;

function matchHtmlOpenTag(content: string, lt: number, lowerTag: string): number {
  const afterName = lt + 1 + lowerTag.length;
  if (
    startsWithAsciiIgnoreCase(content, lt + 1, lowerTag) &&
    isHtmlTagNameBoundary(content[afterName])
  ) {
    return afterName;
  }
  return -1;
}

function findFirstNonHtmlWhitespace(text: string, start: number, end: number): number {
  for (let i = start; i < end; i += 1) {
    if (!isHtmlWhitespaceCode(text.charCodeAt(i))) return i;
  }
  return -1;
}

export interface HtmlHeadLandmarks {
  headCloseAt: number;
  bodyOpenAt: number;
  headOpenEnd: number;
  htmlOpenEnd: number;
  doctypeEnd: number;
}

/**
 * Linear single-pass HTML5 `<head>` landmark scanner.
 * Preserves UTF-16 code unit offsets (no whole-document `.toLowerCase()`),
 * skips comments (`<!-->`, `<!--->`, `-->`, `--!>`), RAWTEXT/RCDATA elements
 * (`<script>`, `<style>`, `<title>`, `<noscript>`), and nestable `<template>`
 * containers, and closes `<!doctype ...>` at the first `>`.
 */
export function scanHtmlHeadLandmarks(
  content: string,
  options?: { stopAtHeadOpen?: boolean },
): HtmlHeadLandmarks {
  const stopAtHeadOpen = options?.stopAtHeadOpen === true;
  let headCloseAt = -1;
  let bodyOpenAt = -1;
  let headOpenEnd = -1;
  let htmlOpenEnd = -1;
  let doctypeEnd = -1;
  let templateDepth = 0;
  let cursor = 0;

  while (cursor < content.length) {
    const lt = content.indexOf('<', cursor);
    if (templateDepth === 0) {
      const textEnd = lt < 0 ? content.length : lt;
      const nonWs = findFirstNonHtmlWhitespace(content, cursor, textEnd);
      if (nonWs >= 0) {
        bodyOpenAt = nonWs;
        break;
      }
    }
    if (lt < 0) break;

    if (content.startsWith('<!--', lt)) {
      const end = findHtmlCommentEnd(content, lt);
      if (end < 0) break;
      cursor = end;
      continue;
    }

    if (
      startsWithAsciiIgnoreCase(content, lt, '<!doctype') &&
      isHtmlTagNameBoundary(content[lt + 9])
    ) {
      const gt = content.indexOf('>', lt + 9);
      if (gt < 0) break;
      if (templateDepth === 0 && doctypeEnd < 0) doctypeEnd = gt + 1;
      cursor = gt + 1;
      continue;
    }

    if (
      lt + 1 < content.length &&
      (content.charCodeAt(lt + 1) === 33 /* '!' */ || content.charCodeAt(lt + 1) === 63 /* '?' */)
    ) {
      const gt = content.indexOf('>', lt + 2);
      if (gt < 0) break;
      cursor = gt + 1;
      continue;
    }

    if (lt + 1 < content.length && content.charCodeAt(lt + 1) === 47 /* '/' */) {
      if (
        startsWithAsciiIgnoreCase(content, lt + 2, 'template') &&
        isHtmlTagNameBoundary(content[lt + 10])
      ) {
        const gt = findHtmlStartTagEnd(content, lt + 10);
        if (gt < 0) break;
        if (templateDepth > 0) templateDepth -= 1;
        cursor = gt + 1;
        continue;
      }

      if (templateDepth === 0 && startsWithAsciiIgnoreCase(content, lt + 2, 'head')) {
        let ws = lt + 6;
        while (ws < content.length && isHtmlWhitespaceCode(content.charCodeAt(ws))) ws += 1;
        if (ws < content.length && content.charCodeAt(ws) === 62 /* '>' */) {
          headCloseAt = lt;
          break;
        }
      }

      if (lt + 2 < content.length && isAsciiLetterCode(content.charCodeAt(lt + 2))) {
        const gt = findHtmlStartTagEnd(content, lt + 2);
        if (gt < 0) break;
        cursor = gt + 1;
        continue;
      }

      const gt = content.indexOf('>', lt + 2);
      if (gt < 0) break;
      cursor = gt + 1;
      continue;
    }

    if (lt + 1 >= content.length || !isAsciiLetterCode(content.charCodeAt(lt + 1))) {
      if (templateDepth === 0) {
        bodyOpenAt = lt;
        break;
      }
      cursor = lt + 1;
      continue;
    }

    let skippedRawTag = false;
    for (const rawTag of HEAD_RAWTEXT_OR_RCDATA_TAGS) {
      const afterName = matchHtmlOpenTag(content, lt, rawTag);
      if (afterName >= 0) {
        const openEnd = findHtmlStartTagEnd(content, afterName);
        if (openEnd < 0) return { headCloseAt, bodyOpenAt, headOpenEnd, htmlOpenEnd, doctypeEnd };
        const closeEnd =
          rawTag === 'script'
            ? findHtmlScriptCloseEnd(content, openEnd + 1)
            : findHtmlRawTextCloseEnd(content, rawTag, openEnd + 1);
        if (closeEnd < 0) return { headCloseAt, bodyOpenAt, headOpenEnd, htmlOpenEnd, doctypeEnd };
        cursor = closeEnd;
        skippedRawTag = true;
        break;
      }
    }
    if (skippedRawTag) continue;

    if (templateDepth > 0) {
      if (matchHtmlOpenTag(content, lt, 'plaintext') >= 0) {
        break;
      }
      for (const rawTag of TEMPLATE_EXTRA_RAWTEXT_OR_RCDATA_TAGS) {
        const afterName = matchHtmlOpenTag(content, lt, rawTag);
        if (afterName >= 0) {
          const openEnd = findHtmlStartTagEnd(content, afterName);
          if (openEnd < 0) return { headCloseAt, bodyOpenAt, headOpenEnd, htmlOpenEnd, doctypeEnd };
          const closeEnd = findHtmlRawTextCloseEnd(content, rawTag, openEnd + 1);
          if (closeEnd < 0) return { headCloseAt, bodyOpenAt, headOpenEnd, htmlOpenEnd, doctypeEnd };
          cursor = closeEnd;
          skippedRawTag = true;
          break;
        }
      }
      if (skippedRawTag) continue;
    }

    const afterTemplate = matchHtmlOpenTag(content, lt, 'template');
    if (afterTemplate >= 0) {
      const gt = findHtmlStartTagEnd(content, afterTemplate);
      if (gt < 0) break;
      templateDepth += 1;
      cursor = gt + 1;
      continue;
    }

    if (templateDepth === 0) {
      const afterHead = matchHtmlOpenTag(content, lt, 'head');
      if (afterHead >= 0) {
        const gt = findHtmlStartTagEnd(content, afterHead);
        if (gt < 0) break;
        if (headOpenEnd < 0) {
          headOpenEnd = gt + 1;
          if (stopAtHeadOpen) break;
        }
        cursor = gt + 1;
        continue;
      }

      const afterHtml = matchHtmlOpenTag(content, lt, 'html');
      if (afterHtml >= 0) {
        const gt = findHtmlStartTagEnd(content, afterHtml);
        if (gt < 0) break;
        if (htmlOpenEnd < 0) htmlOpenEnd = gt + 1;
        cursor = gt + 1;
        continue;
      }

      let matchedHeadVoidTag = false;
      for (const voidTag of HEAD_VOID_TAGS) {
        const afterVoid = matchHtmlOpenTag(content, lt, voidTag);
        if (afterVoid >= 0) {
          const gt = findHtmlStartTagEnd(content, afterVoid);
          if (gt < 0) return { headCloseAt, bodyOpenAt, headOpenEnd, htmlOpenEnd, doctypeEnd };
          cursor = gt + 1;
          matchedHeadVoidTag = true;
          break;
        }
      }
      if (matchedHeadVoidTag) continue;

      // Per HTML5 §13.2.6.4.4/6, any start tag outside the <head> metadata set
      // (including <body>, <textarea>, <div>, <p>, etc.) implicitly closes
      // <head> and opens <body>; later <head> / </head> tags are ignored.
      const gt = findHtmlStartTagEnd(content, lt + 2);
      if (gt >= 0) {
        bodyOpenAt = lt;
      }
      break;
    }

    const gt = findHtmlStartTagEnd(content, lt + 2);
    if (gt < 0) break;
    cursor = gt + 1;
  }

  return { headCloseAt, bodyOpenAt, headOpenEnd, htmlOpenEnd, doctypeEnd };
}

export function insertAtHtmlHeadStart(rawHtml: string, snippet: string): string {
  if (!snippet) return rawHtml;
  const offset = rawHtml.startsWith('\ufeff') ? 1 : 0;
  const { headOpenEnd, htmlOpenEnd, doctypeEnd } = scanHtmlHeadLandmarks(rawHtml.slice(offset), {
    stopAtHeadOpen: true,
  });
  const insertAt =
    headOpenEnd >= 0
      ? headOpenEnd
      : htmlOpenEnd >= 0
        ? htmlOpenEnd
        : doctypeEnd >= 0
          ? doctypeEnd
          : 0;
  return rawHtml.slice(0, offset + insertAt) + snippet + rawHtml.slice(offset + insertAt);
}

export function insertAtHtmlHeadEnd(rawHtml: string, marker: string): string {
  if (!marker) return rawHtml;
  const offset = rawHtml.startsWith('\ufeff') ? 1 : 0;
  const { headCloseAt, bodyOpenAt, headOpenEnd, htmlOpenEnd, doctypeEnd } = scanHtmlHeadLandmarks(
    rawHtml.slice(offset),
  );
  const insertAt =
    headCloseAt >= 0
      ? headCloseAt
      : bodyOpenAt >= 0
        ? bodyOpenAt
        : headOpenEnd >= 0
          ? headOpenEnd
          : htmlOpenEnd >= 0
            ? htmlOpenEnd
            : doctypeEnd >= 0
              ? doctypeEnd
              : 0;
  return rawHtml.slice(0, offset + insertAt) + marker + rawHtml.slice(offset + insertAt);
}

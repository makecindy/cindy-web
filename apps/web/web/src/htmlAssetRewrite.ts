/**
 * Shared low-level HTML tag attribute, `srcset`, and CSS `@import`/`url(...)`
 * scanning and rewriting primitives used by `htmlSitePreview.ts` and
 * `mcpApps/packageSrcdoc.ts`.
 *
 * Kept free of `parse5`, React, and DOM dependencies so consumers can compose
 * their own budgets, sync/async loading, and security policies without drifting
 * on low-level HTML/CSS syntax handling.
 */
import {
  decodeHtmlEntities,
  escapeHtmlAttr,
  isHtmlWhitespaceCode,
  isValidEntityCodePoint,
} from './htmlPrimitives';

export interface ParsedHtmlAttr {
  name: string;
  lowerName: string;
  value: string | null;
  /** Exact source slice for untouched attributes; omitted when modified or malformed. */
  raw?: string;
}

/**
 * Parses attributes from the inner slice `[nameEnd, closeIdx)` of an HTML5
 * start tag, preserving each untouched attribute's verbatim `raw` source slice
 * so unrelated attributes carrying HTML5 named entities (e.g. `&hellip;`) or
 * single quotes are not re-escaped when another attribute on the tag changes.
 */
export function parseHtmlTagAttributes(attrSlice: string): {
  attrs: ParsedHtmlAttr[];
  selfClosing: boolean;
} {
  const attrs: ParsedHtmlAttr[] = [];
  let i = 0;
  const len = attrSlice.length;
  let selfClosing = false;

  while (i < len) {
    while (i < len && isHtmlWhitespaceCode(attrSlice.charCodeAt(i))) i += 1;
    if (i >= len) break;
    if (attrSlice.charCodeAt(i) === 47 /* '/' */ && i === len - 1) {
      selfClosing = true;
      break;
    }
    if (attrSlice.charCodeAt(i) === 47 /* '/' */) {
      i += 1;
      continue;
    }
    const nameStart = i;
    if (attrSlice.charCodeAt(i) === 61 /* '=' */) {
      // HTML5 §13.2.5.32: a leading `=` starts the attribute name.
      i += 1;
    }
    while (i < len) {
      const code = attrSlice.charCodeAt(i);
      if (
        isHtmlWhitespaceCode(code) ||
        code === 61 /* '=' */ ||
        code === 47 /* '/' */ ||
        code === 62 /* '>' */
      ) {
        break;
      }
      i += 1;
    }
    const name = attrSlice.slice(nameStart, i);
    if (!name) {
      i += 1;
      continue;
    }
    const nameEnd = i;
    while (i < len && isHtmlWhitespaceCode(attrSlice.charCodeAt(i))) i += 1;
    let value: string | null = null;
    let raw: string | undefined;
    if (i < len && attrSlice.charCodeAt(i) === 61 /* '=' */) {
      i += 1;
      while (i < len && isHtmlWhitespaceCode(attrSlice.charCodeAt(i))) i += 1;
      if (i < len && (attrSlice[i] === '"' || attrSlice[i] === "'")) {
        const quote = attrSlice[i]!;
        const valStart = i + 1;
        const close = attrSlice.indexOf(quote, valStart);
        if (close >= 0) {
          value = decodeHtmlEntities(attrSlice.slice(valStart, close));
          i = close + 1;
          raw = attrSlice.slice(nameStart, i);
        } else {
          value = decodeHtmlEntities(attrSlice.slice(valStart));
          i = len;
        }
      } else {
        const valStart = i;
        while (
          i < len &&
          !isHtmlWhitespaceCode(attrSlice.charCodeAt(i)) &&
          attrSlice.charCodeAt(i) !== 62 /* '>' */
        ) {
          i += 1;
        }
        value = decodeHtmlEntities(attrSlice.slice(valStart, i));
        if (i > valStart) {
          raw = attrSlice.slice(nameStart, i);
        }
      }
    } else {
      raw = attrSlice.slice(nameStart, nameEnd);
    }
    attrs.push({ name, lowerName: name.toLowerCase(), value, raw });
  }

  return { attrs, selfClosing };
}

/**
 * Returns a copy of `attr` with an updated `value` and `raw` cleared so
 * `serializeHtmlTag` re-escapes only modified attributes.
 */
export function withHtmlAttrValue(attr: ParsedHtmlAttr, value: string): ParsedHtmlAttr {
  return { name: attr.name, lowerName: attr.lowerName, value };
}

export function serializeHtmlTag(
  tagName: string,
  attrs: readonly ParsedHtmlAttr[],
  selfClosing: boolean,
): string {
  const rendered = attrs.map(
    (attr) =>
      attr.raw ??
      (attr.value === null ? attr.name : `${attr.name}="${escapeHtmlAttr(attr.value)}"`),
  );
  const body = rendered.length > 0 ? ` ${rendered.join(' ')}` : '';
  return `<${tagName}${body}${selfClosing ? ' /' : ''}>`;
}

export function minHtmlAttrSerializedLength(attr: ParsedHtmlAttr): number {
  return attr.raw !== undefined
    ? attr.raw.length
    : attr.name.length + (attr.value === null ? 0 : 3 + attr.value.length);
}

export function minSerializedHtmlTagLength(
  tagName: string,
  attrs: readonly ParsedHtmlAttr[],
  selfClosing: boolean,
): number {
  let length = tagName.length + 2 + (selfClosing ? 2 : 0);
  for (const attr of attrs) {
    length += 1 + minHtmlAttrSerializedLength(attr);
  }
  return length;
}

export function sanitizeInlineStyleText(cssText: string): string {
  return cssText.replace(/<(?=\/style(?:[\t\n\f\r />]|$))/gi, '\\3c ');
}

export interface SrcsetCandidate {
  url: string;
  descriptor: string;
}

export function parseSrcsetCandidates(srcset: string): SrcsetCandidate[] {
  const candidates: SrcsetCandidate[] = [];
  let i = 0;
  const len = srcset.length;
  while (i < len) {
    while (i < len && /[\s,]/.test(srcset[i]!)) i += 1;
    if (i >= len) break;
    const urlStart = i;
    while (i < len && !/\s/.test(srcset[i]!)) {
      if (srcset[i] === ',' && !srcset.slice(urlStart, i).startsWith('data:')) break;
      i += 1;
    }
    const url = srcset.slice(urlStart, i);
    const descStart = i;
    while (i < len && srcset[i] !== ',') i += 1;
    const descriptor = srcset.slice(descStart, i).trim();
    if (url) {
      candidates.push({ url, descriptor });
    }
  }
  return candidates;
}

export function rewriteSrcset(
  srcset: string,
  rewriteUrl: (rawUrl: string) => string | null,
): { value: string; changed: boolean } {
  const candidates = parseSrcsetCandidates(srcset);
  if (candidates.length === 0) return { value: srcset, changed: false };
  let changed = false;
  const parts: string[] = [];
  for (const candidate of candidates) {
    const nextUrl = rewriteUrl(candidate.url);
    const finalUrl = nextUrl !== null && nextUrl !== candidate.url ? nextUrl : candidate.url;
    if (finalUrl !== candidate.url) changed = true;
    parts.push(candidate.descriptor ? `${finalUrl} ${candidate.descriptor}` : finalUrl);
  }
  return changed ? { value: parts.join(', '), changed: true } : { value: srcset, changed: false };
}

function isHexDigitCode(code: number): boolean {
  return (
    (code >= 48 && code <= 57) ||
    (code >= 65 && code <= 70) ||
    (code >= 97 && code <= 102)
  );
}

/**
 * Decodes CSS escape sequences per CSS Syntax Level 3 §4.3.7 (1–6 hex digits
 * plus optional single trailing whitespace, non-newline literal escapes, and
 * optional line continuations in quoted strings). When
 * `trimTrailingUnescapedWhitespace` is set for unquoted `url(...)` values,
 * trailing unescaped CSS whitespace is stripped without clobbering escaped
 * spaces such as `\ ` or `\20 `.
 */
function decodeCssEscapes(
  text: string,
  options: { allowLineContinuation?: boolean; trimTrailingUnescapedWhitespace?: boolean } = {},
): string {
  const { allowLineContinuation = false, trimTrailingUnescapedWhitespace = false } = options;
  if (!text.includes('\\')) {
    if (!trimTrailingUnescapedWhitespace) return text;
    let end = text.length;
    while (end > 0 && isHtmlWhitespaceCode(text.charCodeAt(end - 1))) end -= 1;
    return end === text.length ? text : text.slice(0, end);
  }
  const len = text.length;
  let out = '';
  let trimmedLen = 0;
  let i = 0;
  while (i < len) {
    const ch = text[i]!;
    if (ch === '\\') {
      if (i + 1 >= len) {
        out += '\ufffd';
        trimmedLen = out.length;
        i += 1;
        continue;
      }
      const nextCode = text.charCodeAt(i + 1);
      if (nextCode === 10 || nextCode === 12 || nextCode === 13) {
        if (allowLineContinuation) {
          i += nextCode === 13 && text.charCodeAt(i + 2) === 10 ? 3 : 2;
          continue;
        }
        out += ch;
        trimmedLen = out.length;
        i += 1;
        continue;
      }
      if (isHexDigitCode(nextCode)) {
        let j = i + 1;
        const maxHexEnd = Math.min(len, i + 7);
        while (j < maxHexEnd && isHexDigitCode(text.charCodeAt(j))) {
          j += 1;
        }
        const code = Number.parseInt(text.slice(i + 1, j), 16);
        if (j < len) {
          const wsCode = text.charCodeAt(j);
          if (wsCode === 13 && text.charCodeAt(j + 1) === 10) {
            j += 2;
          } else if (isHtmlWhitespaceCode(wsCode)) {
            j += 1;
          }
        }
        out += isValidEntityCodePoint(code) ? String.fromCodePoint(code) : '\ufffd';
        trimmedLen = out.length;
        i = j;
        continue;
      }
      const cp = text.codePointAt(i + 1)!;
      out += String.fromCodePoint(cp);
      trimmedLen = out.length;
      i += 1 + (cp > 0xffff ? 2 : 1);
      continue;
    }
    out += ch;
    if (!trimTrailingUnescapedWhitespace || !isHtmlWhitespaceCode(ch.charCodeAt(0))) {
      trimmedLen = out.length;
    }
    i += 1;
  }
  return trimTrailingUnescapedWhitespace ? out.slice(0, trimmedLen) : out;
}

function decodeCssString(raw: string): string {
  return decodeCssEscapes(raw.slice(1, -1), { allowLineContinuation: true });
}

/**
 * Escapes a string value for embedding inside a double-quoted CSS string
 * literal per CSSOM §2.1 (`"`, `\`, NUL, and ASCII control characters
 * including newlines).
 */
export function escapeCssString(value: string): string {
  if (!/[\\"\u0000-\u001f\u007f]/.test(value)) return value;
  return value.replace(/[\\"\u0000-\u001f\u007f]/g, (ch) => {
    if (ch === '\\' || ch === '"') return `\\${ch}`;
    if (ch === '\0') return '\ufffd';
    return `\\${ch.charCodeAt(0).toString(16)} `;
  });
}

function scanCssQuotedString(text: string, start: number): { end: number; closed: boolean } {
  const quote = text[start]!;
  let i = start + 1;
  const len = text.length;
  while (i < len) {
    const ch = text[i]!;
    if (ch === quote) {
      return { end: i + 1, closed: true };
    }
    if (ch === '\\') {
      i += text[i + 1] === '\r' && text[i + 2] === '\n' ? 3 : 2;
    } else {
      i += 1;
    }
  }
  return { end: len, closed: false };
}

function skipCssSpaceAndComments(text: string, start: number): number {
  let i = start;
  const len = text.length;
  while (i < len) {
    if (/\s/.test(text[i]!)) {
      i += 1;
      continue;
    }
    if (text[i] === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end >= 0 ? end + 2 : len;
      continue;
    }
    break;
  }
  return i;
}

type CssImportEndResult =
  | { kind: 'ok'; tailEnd: number; statementEnd: number }
  | { kind: 'block'; blockIdx: number }
  | { kind: 'eof-unclosed' };

/**
 * Locates the end of an `@import` at-rule per CSS Syntax Level 3 §5.4.2 / §5.4.8:
 * - `;` at top level (`parenDepth === 0`) terminates the rule;
 * - EOF at top level with balanced parens and closed strings also terminates the rule;
 * - `{` or `}` at top level signals a malformed `@import` ahead of a rule block;
 * - EOF with an unclosed `(` or string consumes the remainder of the stylesheet.
 */
function isCssEscapeAt(text: string, idx: number): boolean {
  if (text[idx] !== '\\' || idx + 1 >= text.length) return false;
  const next = text[idx + 1]!;
  return next !== '\n' && next !== '\r' && next !== '\f';
}

/**
 * Returns a monotonic finder for the next unescaped `)` at or after `from`
 * (or `text.length` if none exists). Rewinding to an earlier offset safely
 * rescans instead of returning a stale EOF result.
 */
function createUnescapedCloseParenFinder(text: string): (from: number) => number {
  const len = text.length;
  let cachedFrom = -1;
  let cachedIdx = -1;
  return (from: number): number => {
    if (cachedFrom >= 0 && from >= cachedFrom && from <= cachedIdx) {
      return cachedIdx;
    }
    let i = from;
    while (i < len) {
      if (isCssEscapeAt(text, i)) {
        i += 2;
        continue;
      }
      if (text[i] === ')') {
        cachedFrom = from;
        cachedIdx = i;
        return i;
      }
      i += 1;
    }
    cachedFrom = from;
    cachedIdx = len;
    return len;
  };
}

function findCssImportEnd(cssText: string, start: number): CssImportEndResult {
  let i = start;
  const len = cssText.length;
  let parenDepth = 0;
  const findCloseParen = createUnescapedCloseParenFinder(cssText);
  while (i < len) {
    const ch = cssText[i]!;
    if (isCssEscapeAt(cssText, i)) {
      i += 2;
      continue;
    }
    if (ch === '/' && cssText[i + 1] === '*') {
      const end = cssText.indexOf('*/', i + 2);
      i = end >= 0 ? end + 2 : len;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const str = scanCssQuotedString(cssText, i);
      if (!str.closed) return { kind: 'eof-unclosed' };
      i = str.end;
      continue;
    }
    if (
      (ch === 'u' || ch === 'U') &&
      (i === 0 || !/[a-zA-Z0-9_-]/.test(cssText[i - 1]!))
    ) {
      const parsedUrl = parseCssUrlCall(cssText, i, findCloseParen);
      if (parsedUrl) {
        i = parsedUrl.end;
        continue;
      }
    }
    if (ch === '(') {
      parenDepth += 1;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
    } else if (parenDepth === 0) {
      if (ch === ';') return { kind: 'ok', tailEnd: i, statementEnd: i + 1 };
      if (ch === '{' || ch === '}') return { kind: 'block', blockIdx: i };
    }
    i += 1;
  }
  return parenDepth === 0 ? { kind: 'ok', tailEnd: len, statementEnd: len } : { kind: 'eof-unclosed' };
}

function readBalancedCssParens(text: string, openIdx: number): { inner: string; end: number } | null {
  if (text[openIdx] !== '(') return null;
  let depth = 1;
  let i = openIdx + 1;
  const len = text.length;
  while (i < len && depth > 0) {
    const ch = text[i]!;
    if (isCssEscapeAt(text, i)) {
      i += 2;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end >= 0 ? end + 2 : len;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const str = scanCssQuotedString(text, i);
      if (!str.closed) return null;
      i = str.end;
      continue;
    }
    if (
      (ch === 'u' || ch === 'U') &&
      (i === 0 || !/[a-zA-Z0-9_-]/.test(text[i - 1]!))
    ) {
      const parsedUrl = parseCssUrlCall(text, i);
      if (parsedUrl) {
        i = parsedUrl.end;
        continue;
      }
    }
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    i += 1;
  }
  if (depth !== 0) return null;
  return { inner: text.slice(openIdx + 1, i - 1), end: i };
}

function stripCssComments(text: string): string {
  let out = '';
  let i = 0;
  const len = text.length;
  while (i < len) {
    const ch = text[i]!;
    if (isCssEscapeAt(text, i)) {
      out += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end >= 0 ? end + 2 : len;
      out += ' ';
      continue;
    }
    if (ch === '"' || ch === "'") {
      const str = scanCssQuotedString(text, i);
      out += text.slice(i, str.end);
      i = str.end;
      continue;
    }
    if (
      (ch === 'u' || ch === 'U') &&
      (i === 0 || !/[a-zA-Z0-9_-]/.test(text[i - 1]!))
    ) {
      const parsedUrl = parseCssUrlCall(text, i);
      if (parsedUrl) {
        out += text.slice(i, parsedUrl.end);
        i = parsedUrl.end;
        continue;
      }
    }
    out += ch;
    i += 1;
  }
  return out.trim();
}

function formatSupportsCondition(rawInner: string): string {
  const inner = stripCssComments(rawInner);
  if (!inner) return '';
  if (
    inner.startsWith('(') ||
    /^not(?:\s|\()/i.test(inner) ||
    /^[a-zA-Z_-][a-zA-Z0-9_-]*\(/.test(inner)
  ) {
    return inner;
  }
  return `(${inner})`;
}

export interface CssImportModifiers {
  prefix: string;
  suffix: string;
}

export function parseCssImportModifiers(tail: string): CssImportModifiers | null {
  let pos = skipCssSpaceAndComments(tail, 0);
  const len = tail.length;
  let layer: { anonymous: boolean; name: string } | null = null;
  let supports: string | null = null;

  if (/^layer(?:\(|\s|\/\*|$)/i.test(tail.slice(pos))) {
    const afterKeyword = pos + 5;
    if (tail[afterKeyword] === '(') {
      const parsed = readBalancedCssParens(tail, afterKeyword);
      if (!parsed) return null;
      const name = stripCssComments(parsed.inner);
      if (!name) return null;
      layer = { anonymous: false, name };
      pos = skipCssSpaceAndComments(tail, parsed.end);
    } else if (
      afterKeyword === len ||
      /\s/.test(tail[afterKeyword]!) ||
      tail.startsWith('/*', afterKeyword)
    ) {
      layer = { anonymous: true, name: '' };
      pos = skipCssSpaceAndComments(tail, afterKeyword);
    }
  }

  if (/^supports\(/i.test(tail.slice(pos))) {
    const parsed = readBalancedCssParens(tail, pos + 8);
    if (!parsed) return null;
    const formatted = formatSupportsCondition(parsed.inner);
    if (!formatted) return null;
    supports = formatted;
    pos = skipCssSpaceAndComments(tail, parsed.end);
  }

  const media = stripCssComments(tail.slice(pos));
  let prefix = '';
  let suffix = '';
  if (layer) {
    prefix += layer.anonymous ? '@layer {\n' : `@layer ${layer.name} {\n`;
    suffix = `\n}${suffix}`;
  }
  if (supports) {
    prefix += `@supports ${supports} {\n`;
    suffix = `\n}${suffix}`;
  }
  if (media) {
    prefix += `@media ${media} {\n`;
    suffix = `\n}${suffix}`;
  }
  return { prefix, suffix };
}

export function stripLeadingCssCharset(cssText: string): string {
  return cssText.replace(/^\ufeff?\s*@charset\s+(?:"[^"]*"|'[^']*')\s*;\s*/i, '');
}

/**
 * Parses a `url(...)` call starting at `start` (where `cssText.slice(start)`
 * begins with `url` followed by optional whitespace and `(`). Matches CSS
 * Syntax Level 3 §4.3.4: only whitespace may precede a quoted `<string-token>`
 * (so `url(/*...)` stays an unquoted `<url-token>` and never skips comments
 * across following declarations), while comments are allowed between a quoted
 * string and its closing `)`.
 */
function parseCssUrlCall(
  cssText: string,
  start: number,
  findCloseParen?: (from: number) => number,
): { rawRef: string; end: number } | null {
  if (!/^url\s*\(/i.test(cssText.slice(start, start + 12))) return null;
  const open = cssText.indexOf('(', start);
  const len = cssText.length;
  if (findCloseParen && findCloseParen(open + 1) >= len) return null;
  let pos = open + 1;
  while (pos < len && /\s/.test(cssText[pos]!)) pos += 1;
  if (cssText[pos] === '"' || cssText[pos] === "'") {
    const str = scanCssQuotedString(cssText, pos);
    if (!str.closed) return null;
    const afterStr = skipCssSpaceAndComments(cssText, str.end);
    if (cssText[afterStr] !== ')') return null;
    return {
      rawRef: decodeCssString(cssText.slice(pos, str.end)),
      end: afterStr + 1,
    };
  }
  let close: number;
  if (findCloseParen) {
    close = findCloseParen(pos);
  } else {
    close = pos;
    while (close < len) {
      if (isCssEscapeAt(cssText, close)) {
        close += 2;
        continue;
      }
      if (cssText[close] === ')') break;
      close += 1;
    }
  }
  if (close >= len) return null;
  return {
    rawRef: decodeCssEscapes(cssText.slice(pos, close), {
      trimTrailingUnescapedWhitespace: true,
    }),
    end: close + 1,
  };
}

export interface CssImportMatch {
  rawRef: string;
  start: number;
  end: number;
  modifiers: CssImportModifiers | null;
}

export interface CssUrlMatch {
  rawRef: string;
  start: number;
  end: number;
}

export interface CssTextEdit {
  start: number;
  end: number;
  replacement: string;
}

/**
 * Single-pass CSS lexer that visits `@import` rules and `url(...)` calls
 * outside comments and strings. Returning `true` from a visitor stops early.
 */
export function scanCssReferences(
  cssText: string,
  visitors: {
    onImport?: (match: CssImportMatch) => boolean | void;
    onUrl?: (match: CssUrlMatch) => boolean | void;
  },
): void {
  let i = 0;
  const len = cssText.length;
  const findCloseParen = createUnescapedCloseParenFinder(cssText);
  let importEndSearchExhausted = false;

  while (i < len) {
    const ch = cssText[i]!;
    if (ch === '/' && cssText[i + 1] === '*') {
      const end = cssText.indexOf('*/', i + 2);
      i = end >= 0 ? end + 2 : len;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = scanCssQuotedString(cssText, i).end;
      continue;
    }
    if (ch === '@' && /^@import\b/i.test(cssText.slice(i, i + 8))) {
      let pos = skipCssSpaceAndComments(cssText, i + 7);
      let rawRef: string | null = null;
      if (cssText[pos] === '"' || cssText[pos] === "'") {
        const str = scanCssQuotedString(cssText, pos);
        if (!str.closed) {
          i = len;
          continue;
        }
        rawRef = decodeCssString(cssText.slice(pos, str.end));
        pos = str.end;
      } else {
        const parsedUrl = parseCssUrlCall(cssText, pos, findCloseParen);
        if (parsedUrl) {
          rawRef = parsedUrl.rawRef;
          pos = parsedUrl.end;
        }
      }
      if (rawRef !== null) {
        if (importEndSearchExhausted) {
          i = pos;
          continue;
        }
        const endResult = findCssImportEnd(cssText, pos);
        if (endResult.kind === 'ok') {
          const modifiers = parseCssImportModifiers(cssText.slice(pos, endResult.tailEnd));
          if (
            visitors.onImport?.({
              rawRef,
              start: i,
              end: endResult.statementEnd,
              modifiers,
            }) === true
          ) {
            return;
          }
          i = endResult.statementEnd;
          continue;
        }
        if (endResult.kind === 'eof-unclosed') {
          // Avoid O(n^2) re-scanning on repeated unclosed `@import` preludes
          // while still advancing only past this import's target so subsequent
          // `url(...)` declarations remain discoverable.
          importEndSearchExhausted = true;
          i = pos;
          continue;
        }
        // Malformed `@import` followed by a rule block (`{`/`}`): advance past
        // the delimiter in O(n) so neither the import target nor repeated
        // malformed imports rescan the prefix, while declarations inside/after
        // the block remain scannable.
        i = endResult.blockIdx + 1;
        continue;
      }
    }
    if (
      (ch === 'u' || ch === 'U') &&
      (i === 0 || !/[a-zA-Z0-9_-]/.test(cssText[i - 1]!))
    ) {
      const parsedUrl = parseCssUrlCall(cssText, i, findCloseParen);
      if (parsedUrl) {
        if (visitors.onUrl?.({ rawRef: parsedUrl.rawRef, start: i, end: parsedUrl.end }) === true) {
          return;
        }
        i = parsedUrl.end;
        continue;
      }
    }
    i += 1;
  }
}

/**
 * Rewrites `@import` and `url(...)` references in a single pass over `cssText`,
 * returning `cssText` unchanged by reference when no edits occur and optionally
 * appending sorted, non-overlapping edits to `editsOut`.
 */
export function rewriteCssReferences(
  cssText: string,
  handlers: {
    onImport?: (match: CssImportMatch) => string | null;
    onUrl?: (match: CssUrlMatch) => string | null;
  },
  editsOut?: CssTextEdit[],
): string {
  const outParts: string[] = [];
  let cursor = 0;
  let changed = false;

  const applyEdit = (start: number, end: number, replacement: string | null) => {
    if (replacement === null) return;
    if (start > cursor) {
      outParts.push(cssText.slice(cursor, start));
    }
    outParts.push(replacement);
    cursor = end;
    changed = true;
    if (editsOut) {
      editsOut.push({ start, end, replacement });
    }
  };

  scanCssReferences(cssText, {
    onImport: handlers.onImport
      ? (match) => {
          applyEdit(match.start, match.end, handlers.onImport!(match));
        }
      : undefined,
    onUrl: handlers.onUrl
      ? (match) => {
          applyEdit(match.start, match.end, handlers.onUrl!(match));
        }
      : undefined,
  });

  if (!changed) return cssText;
  if (cursor < cssText.length) {
    outParts.push(cssText.slice(cursor));
  }
  return outParts.join('');
}

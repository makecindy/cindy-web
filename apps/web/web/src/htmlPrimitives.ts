/**
 * Zero-dependency HTML5 start-tag scanning, basic entity decoding, and inline
 * `<script>` JSON serialization primitives shared across web preview/sandbox
 * modules.
 *
 * Kept intentionally pure (no React, DOM, parse5, or heavy imports) so
 * lazy-loaded chunks like DrawioPreviewPane stay small and tree-shake cleanly.
 */

export function safeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/**
 * Escapes HTML attribute values for double-quoted contexts (`&`, `"`, `<`).
 * Note: `filePreview.ts` intentionally uses a separate helper for outer
 * `srcdoc="..."` that leaves `<` unescaped.
 */
export function escapeHtmlAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

/**
 * Generates a cryptographically random lowercase hexadecimal nonce using
 * `crypto.getRandomValues`.
 */
export function randomHexNonce(byteLength = 12): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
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

export function isAsciiLetterCode(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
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
 * Scans an HTML5 start/end tag from `from` (either inside the tag name or
 * immediately after it) and returns both the closing `>` index (`-1` if
 * unclosed before EOF) and whether the HTML5 tokenizer sets the token's
 * self-closing flag (false when `/` is part of an unquoted attribute value
 * such as `<svg data-dir=assets/>`). Follows HTML5 §13.2.5 attribute lexing in
 * strict O(n) time so quotes inside unquoted attribute values or attribute
 * names do not enter quoted-string mode.
 *
 * Do NOT use for `<!doctype ...>` or bogus comments (`<!...`, `<?...`), which
 * close at the first `>` per HTML5.
 */
export function scanHtmlStartTagEnd(
  html: string,
  from: number,
): { closeIdx: number; selfClosing: boolean } {
  let state = TagScanState.TagName;
  let selfClosing = false;
  for (let i = from; i < html.length; i += 1) {
    const code = html.charCodeAt(i);
    if (code === 62 /* '>' */) {
      return { closeIdx: i, selfClosing };
    }
    switch (state) {
      case TagScanState.TagName:
        if (isHtmlWhitespaceCode(code)) {
          state = TagScanState.BeforeAttrName;
          selfClosing = false;
        } else if (code === 47 /* '/' */) {
          state = TagScanState.BeforeAttrName;
          selfClosing = true;
        } else {
          selfClosing = false;
        }
        break;
      case TagScanState.BeforeAttrName:
        if (code === 47 /* '/' */) {
          selfClosing = true;
        } else if (!isHtmlWhitespaceCode(code)) {
          state = TagScanState.AttrName;
          selfClosing = false;
        } else {
          selfClosing = false;
        }
        break;
      case TagScanState.AttrName:
        if (code === 61 /* '=' */) {
          state = TagScanState.BeforeAttrValue;
          selfClosing = false;
        } else if (isHtmlWhitespaceCode(code)) {
          state = TagScanState.AfterAttrName;
          selfClosing = false;
        } else if (code === 47 /* '/' */) {
          state = TagScanState.BeforeAttrName;
          selfClosing = true;
        } else {
          selfClosing = false;
        }
        break;
      case TagScanState.AfterAttrName:
        if (code === 61 /* '=' */) {
          state = TagScanState.BeforeAttrValue;
          selfClosing = false;
        } else if (code === 47 /* '/' */) {
          state = TagScanState.BeforeAttrName;
          selfClosing = true;
        } else if (!isHtmlWhitespaceCode(code)) {
          state = TagScanState.AttrName;
          selfClosing = false;
        } else {
          selfClosing = false;
        }
        break;
      case TagScanState.BeforeAttrValue:
        selfClosing = false;
        if (code === 34 /* '"' */ || code === 39 /* "'" */) {
          const close = html.indexOf(code === 34 ? '"' : "'", i + 1);
          if (close < 0) return { closeIdx: -1, selfClosing: false };
          i = close;
          state = TagScanState.BeforeAttrName;
        } else if (!isHtmlWhitespaceCode(code)) {
          state = TagScanState.UnquotedAttrValue;
        }
        break;
      case TagScanState.UnquotedAttrValue:
        selfClosing = false;
        if (isHtmlWhitespaceCode(code)) {
          state = TagScanState.BeforeAttrName;
        }
        break;
    }
  }
  return { closeIdx: -1, selfClosing: false };
}

/**
 * Finds the closing `>` index of an HTML5 start/end tag starting from `from`
 * (either inside the tag name or immediately after it).
 */
export function findHtmlStartTagEnd(html: string, from: number): number {
  return scanHtmlStartTagEnd(html, from).closeIdx;
}

/**
 * Given `start` at the first character after `<` (or `</`), returns the
 * exclusive end offset of the HTML5 tag name (stopping at HTML whitespace,
 * `/`, or `>`), or `-1` if `html[start]` is not an ASCII letter.
 */
export function findHtmlTagNameEnd(html: string, start: number): number {
  if (start >= html.length || !isAsciiLetterCode(html.charCodeAt(start))) {
    return -1;
  }
  let pos = start + 1;
  while (pos < html.length) {
    const code = html.charCodeAt(pos);
    if (isHtmlWhitespaceCode(code) || code === 47 /* '/' */ || code === 62 /* '>' */) {
      break;
    }
    pos += 1;
  }
  return pos;
}

/**
 * Returns the exclusive end offset of an HTML5 comment starting at `commentStart`
 * (where `html.startsWith('<!--', commentStart)`), matching WHATWG HTML5 §13.2.5.42–51:
 * abrupt closes (`<!-->`, `<!--->`), standard `-->`, bang closes (`--!>`), or
 * `html.length` when unclosed at EOF.
 */
export function findHtmlCommentEnd(html: string, commentStart: number): number {
  const len = html.length;
  const bodyStart = commentStart + 4;
  if (bodyStart >= len) return len;
  if (html.charCodeAt(bodyStart) === 62 /* '>' */) {
    return bodyStart + 1;
  }
  if (
    html.charCodeAt(bodyStart) === 45 /* '-' */ &&
    bodyStart + 1 < len &&
    html.charCodeAt(bodyStart + 1) === 62 /* '>' */
  ) {
    return bodyStart + 2;
  }
  let pos = bodyStart;
  while (pos < len) {
    const dashDash = html.indexOf('--', pos);
    if (dashDash < 0) return len;
    let end = dashDash + 2;
    while (end < len && html.charCodeAt(end) === 45 /* '-' */) {
      end += 1;
    }
    if (end >= len) return len;
    const ch = html.charCodeAt(end);
    if (ch === 62 /* '>' */) {
      return end + 1;
    }
    if (ch === 33 /* '!' */ && end + 1 < len && html.charCodeAt(end + 1) === 62 /* '>' */) {
      return end + 2;
    }
    pos = end;
  }
  return len;
}

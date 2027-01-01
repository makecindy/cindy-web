/** What a key types while Ctrl is held; null for a key without a control character. */
export function controlKey(key: string): string | null {
  if (key === ' ') return '\0';
  if (key === '?') return '\x7f';
  return /^[a-z@[\\\]^_]$/i.test(key) ? String.fromCharCode(key.toUpperCase().charCodeAt(0) & 31) : null;
}

/**
 * Pasted text without control characters, which could press keys, or end the paste early so that
 * the rest counts as typed. Lines end as the Enter key does.
 */
export function pastedText(raw: string): string {
  return raw
    .replace(/(?:\x1b\[|\x9b)20[01]~/g, '')
    .replace(/\r?\n/g, '\r')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '');
}

import { allDeepLinkSchemes } from '@cindy/maker-shared/brand-identity';

// Without React: the page's shell reads links in stored and queued messages too.
const SESSION_LINK_PREFIXES = allDeepLinkSchemes().map((scheme) => `${scheme}://session/`);

/** A link in running text, whose last character may still be the sentence's punctuation. */
export const SESSION_LINK_SOURCE = `(?:${allDeepLinkSchemes().join('|')}):\\/\\/session(?:-card)?\\/[A-Za-z0-9%~_-]+(?:\\.[A-Za-z0-9%~_-]+)*\\/?(?:\\?[A-Za-z0-9%&=~._!*+-]*)?`;

/** Whether a link found in running text stands by itself, not as part of a longer address. */
export const isWholeLink = (text: string, start: number, end: number): boolean =>
  !/[A-Za-z0-9+.-]/.test(text[start - 1] ?? '') && !/[A-Za-z0-9/#%]/.test(text[end] ?? '');

export interface SessionDeepLink {
  sessionId: string;
  deviceId: string | null;
  messageClientId: string | null;
}

export function parseSessionDeepLink(url: string): SessionDeepLink | null {
  const prefix = SESSION_LINK_PREFIXES.find((candidate) => url.startsWith(candidate));
  if (!prefix) return null;
  const rest = url.slice(prefix.length);
  const hashIdx = rest.indexOf('#');
  const noHash = hashIdx >= 0 ? rest.slice(0, hashIdx) : rest;
  const queryIdx = noHash.indexOf('?');
  const rawId = (queryIdx >= 0 ? noHash.slice(0, queryIdx) : noHash).replace(/\/+$/, '');
  const sessionId = decodeComponent(rawId);
  if (!sessionId) return null;
  let deviceId: string | null = null;
  let messageClientId: string | null = null;
  if (queryIdx >= 0) {
    for (const pair of noHash.slice(queryIdx + 1).split('&')) {
      const eqIdx = pair.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = pair.slice(0, eqIdx);
      if (key !== 'message' && key !== 'device') continue;
      if ((key === 'message' ? messageClientId : deviceId) !== null) continue;
      const value = decodeComponent(pair.slice(eqIdx + 1));
      if (!value) continue;
      if (key === 'message') messageClientId = value;
      else deviceId = value;
    }
  }
  return { sessionId, deviceId, messageClientId };
}

/** Also escapes what encodeURIComponent leaves but a link in running text may not end with or hold. */
export const encodeLinkComponent = (value: string): string =>
  encodeURIComponent(value).replace(
    /[.!'()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );

export function decodeComponent(value: string): string | null {
  try {
    return decodeURIComponent(value) || null;
  } catch {
    return null;
  }
}

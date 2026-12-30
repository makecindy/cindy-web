import {
  externalMailImageUrl,
  mailTextParagraphs,
  safeMailDocument,
  type MailInlineImage,
} from '@cindy/maker-shared/mail-text-edit';
import { restoreMailPreviewPaint } from './mailPreviewAppearance';

const VALID_MAIL_CID_RE = /^[^\r\n\0\s<>]{1,256}$/;

function decodeBasicHtmlEntities(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-f]+)|#(\d+)|(amp|quot|apos|lt|gt));/gi,
    (match, hex: string | undefined, dec: string | undefined, named: string | undefined) => {
      if (hex) {
        const code = parseInt(hex, 16);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
      }
      if (dec) {
        const code = Number(dec);
        return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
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

function collectTrustedSourceCids(safeSource: string): Map<string, string> {
  const cids = new Map<string, string>();
  for (const match of safeSource.matchAll(/ data-cindy-mail-cid="([^"]{1,512})"/g)) {
    const cid = decodeBasicHtmlEntities(match[1]!);
    if (VALID_MAIL_CID_RE.test(cid)) {
      cids.set(cid, cid);
    }
  }
  return cids;
}

export function mailBodySerializer(
  doc: Document,
  source: string,
  images: () => readonly MailInlineImage[] = () => [],
): () => { html: string; text: string } | null {
  const safeSource = safeMailDocument(source);
  const head = safeSource.match(/<head>([\s\S]*?)<\/head>/)?.[1] ?? '';
  const sourceCids = collectTrustedSourceCids(safeSource);
  return () => {
    const inert = doc.createElement('template').content.ownerDocument;
    const body = inert.importNode(doc.body, true) as HTMLElement;
    restoreMailPreviewPaint(body);
    const currentImages = images();
    const copies = [body, ...body.querySelectorAll('*')];
    for (const copy of copies) {
      const rawCid = copy.getAttribute('data-cindy-mail-cid');
      if (rawCid !== null) {
        if (copy.tagName === 'IMG') {
          const trustedCid =
            sourceCids.get(rawCid) ??
            currentImages.find((entry) => entry.cid === rawCid && VALID_MAIL_CID_RE.test(entry.cid))
              ?.cid;
          if (trustedCid) {
            copy.setAttribute('src', `cid:${trustedCid}`);
          }
        }
        copy.removeAttribute('data-cindy-mail-cid');
      }
      const externalSrc = copy.getAttribute('data-cindy-mail-external-src');
      if (externalSrc !== null) {
        if (copy.tagName === 'IMG' && externalSrc) {
          const safeExternal = externalMailImageUrl(externalSrc);
          if (safeExternal) copy.setAttribute('src', safeExternal);
        }
        copy.removeAttribute('data-cindy-mail-external-src');
      }
      copy.removeAttribute('contenteditable');
      copy.removeAttribute('spellcheck');
    }
    for (const span of body.querySelectorAll('[data-cindy-mail-run]')) {
      const walker = inert.createTreeWalker(span, 4);
      const texts: Text[] = [];
      while (walker.nextNode()) texts.push(walker.currentNode as Text);
      for (const node of texts) {
        if (!node.data.includes('\n')) continue;
        const parts = node.data.split('\n');
        node.replaceWith(
          ...parts.flatMap((text, index) =>
            index
              ? [inert.createElement('br'), inert.createTextNode(text)]
              : [inert.createTextNode(text)],
          ),
        );
      }
      span.replaceWith(...span.childNodes);
    }
    const html = safeMailDocument(
      `<html><head>${head}</head>${body.outerHTML}</html>`,
      false,
      [],
      true,
      false,
    ).replace(/ data-cindy-mail-cid="[^"]*"/g, '');
    const text = mailTextParagraphs(html)
      .map((paragraph) => paragraph.text)
      .join('\n\n');
    return html.length <= 64000 && text.length <= 16000 && !text.includes('\0')
      ? { html, text }
      : null;
  };
}

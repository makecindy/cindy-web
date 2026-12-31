import { stripChatQuoteMarkerLines } from '@cindy/maker-shared/chat-quotes';
import { redactSensitiveText } from '@cindy/maker-shared/error-redaction';
import { messageSenderDisplay } from '@cindy/maker-shared/message-sender';
import type { Definition, Nodes, Root } from 'mdast';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { assistantPlainText } from './components/assistantText';
import { MARKDOWN_SYNTAX_PLUGINS } from './markdownStreamBlocks';
import { isRelayFoldOpen, type RelayFoldRow } from './relayFold';
import type { TranscriptItem } from './transcriptModel';
import type { TranscriptRow } from './turnFold';
import type { TimelineRow } from './unsentInputs';

export type ShareableItem = Extract<TranscriptItem, { kind: 'user' | 'assistant' }>;

export function isShareable(item: TranscriptItem): item is ShareableItem {
  if (item.kind !== 'user' && item.kind !== 'assistant') return false;
  // Without an id the key is a position, which another message takes when earlier ones load.
  if (!item.clientId && /^msg-\d+(?:-|$)/.test(item.key)) return false;
  if (item.kind === 'assistant') return !item.isLive && !item.failedAttempt;
  if (item.hookSource && !item.hookSource.userText) return false;
  return Boolean(item.text.trim() || item.images?.length || item.files?.length);
}

/**
 * The messages of a conversation that can be selected, by row key and in reading order: the ones
 * sent and finished. Steps, thinking and cards are not messages. `shown` is false in a closed fold.
 */
export function collectShareableItems(
  rows: readonly (TimelineRow | RelayFoldRow)[],
  openKeys: ReadonlySet<string>,
  growingIndex: number,
): Map<string, { item: ShareableItem; shown: boolean }> {
  const found = new Map<string, { item: ShareableItem; shown: boolean }>();
  const add = (item: TranscriptItem, index: number, shown: boolean) => {
    if (index !== growingIndex && isShareable(item)) found.set(item.key, { item, shown });
  };
  const visit = (row: TranscriptRow, shown: boolean) => {
    if (row.kind === 'item') return add(row.item, row.index, shown);
    const tail = openKeys.has(row.key) ? 0 : row.children.length - row.openTail;
    row.children.forEach((child, at) => add(child.item, child.index, shown && at >= tail));
  };
  for (const row of rows) {
    if (row.kind === 'relay') {
      const tail = isRelayFoldOpen(row, openKeys) ? 0 : row.rounds.length - row.openTail;
      row.rounds.forEach((round, at) => round.forEach((each) => visit(each, at >= tail)));
    } else if (row.kind !== 'unsent') visit(row, true);
  }
  return found;
}

export interface ShareSection {
  speaker: string;
  text: string;
  attachments: string[];
}

export function shareSection(item: ShareableItem, speaker: string): ShareSection {
  if (item.kind === 'assistant') {
    return { speaker, text: assistantPlainText(item.text), attachments: [] };
  }
  const text = item.sender
    ? assistantPlainText(messageSenderDisplay(item.sender, item.text).text)
    : item.hookSource?.userText || item.text;
  return {
    speaker,
    text,
    attachments: [...(item.images ?? []), ...(item.files ?? [])].map(({ name }) => name),
  };
}

const SECRET_PARAM_RE =
  /([?&#;](?:x-(?:amz|oss|goog)-(?:signature|credential|security-token)|signature|sig|auth|secret)=)[^&#\s"'<>)\]]+/gi;
const URL_LOGIN_RE = /\b([a-z][a-z\d+.-]*:\/\/)[^\s/?#@:"'<>]*:[^\s/?#@"'<>]*@/gi;
/** `key` in code or data, such as `{"key": "name"}`, unless its value looks random. */
const PLAIN_KEY_RE = /(?<![\w?&;-]|api |access )key(?=["']?\s*[=:](?!\s*["']?(?=[\w+/.-]*\d)[\w+/.-]{16,}))/gi;

/** What Cindy hides in its logs, and the sign-in a web address carries. */
const redact = (text: string): string =>
  redactSensitiveText(text.replace(PLAIN_KEY_RE, (word) => `${word[0]}\0${word.slice(1)}`))
    .replace(/\0/g, '')
    .replace(SECRET_PARAM_RE, '$1[REDACTED]')
    .replace(URL_LOGIN_RE, '$1');

/** Whether text ends right before the value of a credential, as in `password: `. */
const namesSecret = (before: string): boolean => redact(`${before.slice(-80).replace(/[*_~]{2}|[*~]/g, '')}x0`).endsWith('[REDACTED]');

/** Attributes one by one, since a credential in a link would take the tag after it along. */
const redactHtml = (html: string): string =>
  html.replace(/(["'])(.*?)\1|[^"']+/gs, (part, quote: string | undefined, value: string, at: number) => {
    if (!quote) return redact(part);
    return `${quote}${namesSecret(html.slice(0, at)) ? '[REDACTED]' : redact(value)}${quote}`;
  });

const oneLine = (value: string): string =>
  redact(value.replace(/[\p{Cc}\p{Bidi_Control}]+/gu, ' '))
    .replace(/\s+/g, ' ')
    .trim();
const escapeInline = (value: string): string => oneLine(value).replace(/[\\`*[\]<>]/g, '\\$&');

const CREDENTIAL_PARAM_RE =
  /^(?:x-(?:amz|oss|goog)-(?:signature|credential|security-token)|ossaccesskeyid|signature|sig|token|access_token|auth|api[_-]?key|secret|expires|se|sp|sv|sr)$/i;

/** Whether an image opens for someone else: a public web address without a sign-in in it. */
function isPortableImage(src: string): boolean {
  if (redact(src) !== src) return false;
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) return false;
  const params = [url.search, url.hash.replace(/^#[^?]*\?|^#/, '')].flatMap((part) => [
    ...new URLSearchParams(part).keys(),
  ]);
  return !params.some((name) => CREDENTIAL_PARAM_RE.test(name.trim()));
}

/** The last part of a path or address; nothing for data, which has no name. */
function leafName(value: string): string {
  if (/^data:/i.test(value.trim())) return '';
  const last = value.split(/[?#]/, 1)[0]!.split(/[\\/]/).filter(Boolean).pop() ?? '';
  try {
    return decodeURIComponent(last).split(/[\\/]/).pop()!;
  } catch {
    return last;
  }
}

const imageLabel = (alt: string | null | undefined, src: string): string =>
  `[${escapeInline(alt ?? '') || escapeInline(leafName(src)) || 'image'}]`;

const HTML_IMAGE_RE = /<img\b(?:"[^"]*"|'[^']*'|[^'">])*>/gi;

function portableHtml(html: string): string {
  return html.replace(HTML_IMAGE_RE, (tag) => {
    const image = new DOMParser().parseFromString(tag, 'text/html').querySelector('img');
    const sources = [
      image?.getAttribute('src') ?? '',
      ...(image?.getAttribute('srcset') ?? '').split(/[\s,]+/).filter((part) => !/^[\d.]+[wxh]$/.test(part)),
    ].filter(Boolean);
    const local = sources.find((src) => !isPortableImage(src));
    return local === undefined ? tag : imageLabel(image?.getAttribute('alt'), local);
  });
}

function buildParser() {
  return unified().use(remarkParse).use(MARKDOWN_SYNTAX_PLUGINS).freeze();
}
let parser: ReturnType<typeof buildParser> | null = null;
const parse = (source: string): Root => (parser ??= buildParser()).parse(source) as Root;

const angled = (url: string): string =>
  `<${redact(url).replace(/[\\<>]/g, '\\$&').replace(/\|/g, '%7C').replace(/&(?=#?\w+;)/g, '&amp;')}>`;

const resource = ({ url, title }: Pick<Definition, 'url' | 'title'>): string => {
  const quoted = title ? ` "${redact(title).replace(/[\\"]/g, '\\$&')}"` : '';
  return `(${angled(url)}${quoted})`;
};

/**
 * Text that reads the same in a document with other messages and on another computer. Images that
 * only exist here become their name. A reference becomes a plain link and a footnote gets the
 * number of its message, because two messages may use the same label. Credentials go last and
 * around these edits, since removing one takes the bracket after it along.
 */
function portableMarkdown(source: string, scope: number): string {
  const tree = parse(source);
  const definitions = new Map<string, Definition>();
  const edits: Array<{ start: number; end: number; text: string }> = [];
  const edit = (start: number | undefined, end: number | undefined, text: string) => {
    if (start !== undefined && end !== undefined) edits.push({ start, end, text });
  };
  const collect = (node: Nodes) => {
    if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node);
    if ('children' in node) node.children.forEach(collect);
  };
  collect(tree);
  const visit = (node: Nodes) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (node.type === 'image') {
      if (!isPortableImage(node.url)) edit(start, end, imageLabel(node.alt, node.url));
    } else if (node.type === 'imageReference') {
      const target = definitions.get(node.identifier);
      if (target) {
        const image = `![${escapeInline(node.alt ?? '')}]${resource(target)}`;
        edit(start, end, isPortableImage(target.url) ? image : imageLabel(node.alt, target.url));
      }
    } else if (node.type === 'link') {
      if (redact(node.url) !== node.url) {
        if (start !== undefined && source[start] !== '[') edit(start, end, angled(node.url));
        else edit(node.children.at(-1)?.position?.end.offset ?? start! + 1, end, `]${resource(node)}`);
      }
    } else if (node.type === 'linkReference') {
      const target = definitions.get(node.identifier);
      if (target) edit(node.children.at(-1)?.position?.end.offset, end, `]${resource(target)}`);
    } else if (node.type === 'inlineCode') {
      const code = source.slice(start, end);
      const tick = /^`*/.exec(code)![0];
      const inner = code.slice(tick.length, -tick.length);
      const text = namesSecret(source.slice(0, start)) ? '[REDACTED]' : redact(inner);
      if (text !== inner) edit(start, end, `${tick}${text}${tick}`);
    } else if (node.type === 'definition') edit(start, end, '');
    else if (node.type === 'footnoteReference' || node.type === 'footnoteDefinition') {
      if (start !== undefined) edit(start + 2, start + 2, `${scope}-`);
    } else if (node.type === 'html') {
      const html = source.slice(start, end);
      edit(start, end, redactHtml(portableHtml(html)));
    }
    if ('children' in node) node.children.forEach(visit);
  };
  visit(tree);
  let out = '';
  let from = 0;
  for (const { start, end, text } of edits.sort((a, b) => a.start - b.start)) {
    if (start < from) continue;
    out += redact(source.slice(from, start)) + text;
    from = end;
  }
  return out + redact(source.slice(from));
}

const BLOCK_ENDS = ['-->', '</pre>', '</script>', '</style>', '</textarea>', '?>', ']]>', '>'];

/** Ends a code block, formula or HTML block a message left open, which would take in the next one. */
function closeOpenBlock(source: string): string {
  const last = parse(source).children.at(-1);
  if (!last || !['code', 'math', 'html'].includes(last.type)) return source;
  const isClosed = (text: string) => parse(`${text}\n\n# end`).children.at(-1)?.type === 'heading';
  if (isClosed(source)) return source;
  const fence = /^(?:`{3,}|~{3,}|\${2,})/.exec(source.slice(last.position?.start.offset))?.[0];
  for (const end of fence ? [fence] : BLOCK_ENDS) {
    const closed = `${source}\n${end}`;
    if (isClosed(closed)) return closed;
  }
  return source;
}

export function formatShareMarkdown(
  title: string,
  sections: readonly ShareSection[],
  attachmentsLabel: (names: string) => string,
): string {
  const parts = [`# ${escapeInline(title)}`];
  sections.forEach(({ speaker, text, attachments }, index) => {
    parts.push(`## ${escapeInline(speaker)}`);
    const source = stripChatQuoteMarkerLines(text.replace(/\r\n?/g, '\n'));
    const body = closeOpenBlock(portableMarkdown(source, index + 1)).replace(/^\n+|\s+$/g, '');
    if (body) parts.push(body);
    const names = attachments.map((name) => escapeInline(leafName(name)) || 'image');
    if (names.length > 0) parts.push(attachmentsLabel(names.join(', ')));
  });
  return `${parts.join('\n\n')}\n`;
}

export function shareFileName(title: string): string {
  const base = oneLine(title)
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '');
  return `${Array.from(base).slice(0, 60).join('').replace(/[.\s]+$/, '') || 'conversation'}.md`;
}

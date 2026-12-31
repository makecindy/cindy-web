// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { collectShareableItems, formatShareMarkdown, shareFileName, shareSection } from './messageShare';
import { foldRelayRounds } from './relayFold';
import type { TranscriptItem } from './transcriptModel';
import { buildTranscriptRows } from './turnFold';

const user = (key: string, extra: Partial<Extract<TranscriptItem, { kind: 'user' }>> = {}): TranscriptItem => ({
  kind: 'user',
  key,
  clientId: key,
  text: `ask ${key}`,
  ...extra,
});
const reply = (key: string, extra: Partial<Extract<TranscriptItem, { kind: 'assistant' }>> = {}): TranscriptItem => ({
  kind: 'assistant',
  key,
  clientId: key,
  text: `reply ${key}`,
  ...extra,
});
const steps = (key: string): TranscriptItem => ({
  kind: 'activity',
  key,
  running: false,
  steps: [{ id: key, verb: 'Ran', target: 'cat .env', category: 'command', outputText: 'secret' } as never],
});
const keys = (items: TranscriptItem[], open: string[] = [], growing = -1) =>
  [...collectShareableItems(foldRelayRounds(buildTranscriptRows(items, false), false), new Set(open), growing)]
    .map(([key, { shown }]) => (shown ? key : `(${key})`));
const format = (...texts: string[]) =>
  formatShareMarkdown(
    'T',
    texts.map((text) => ({ speaker: 'S', text, attachments: [] })),
    (names) => names,
  );
const body = (text: string) => format(text).slice('# T\n\n## S\n\n'.length, -1);

describe('collectShareableItems', () => {
  it('offers sent and finished messages, never steps, live text, failed attempts or bare notices', () => {
    expect(
      keys(
        [
          user('u1'),
          steps('s1'),
          reply('a1'),
          user('hook', { hookSource: { im: 'slack' } }),
          user('hook-text', { hookSource: { im: 'slack', userText: 'hi' } }),
          user('empty', { text: ' ' }),
          user('u2'),
          reply('growing'),
        ],
        [],
        7,
      ),
    ).toEqual(['u1', 'a1', 'hook-text', 'u2']);
    expect(keys([user('u1'), reply('live', { isLive: true }), reply('failed', { failedAttempt: true }), user('msg-3', { clientId: undefined }), user('msg-4')])).toEqual(['u1', 'msg-4']);
  });

  it('tells what a closed fold hides', () => {
    const items = [user('u1'), reply('note'), steps('s1'), reply('note2'), steps('s2'), reply('a1')];
    expect(keys(items)).toEqual(['u1', '(note)', '(note2)', 'a1']);
    expect(keys(items, ['work-u1-0'])).toEqual(['u1', 'note', 'note2', 'a1']);
  });
});

describe('formatShareMarkdown', () => {
  it('names the speakers and the attachments without their paths', () => {
    const item = user('u1', {
      images: [{ url: 'data:image/png;base64,AAAA', name: 'shot.png' }],
      files: [{ name: 'C:\\Users\\me\\plan.pdf', path: 'C:\\Users\\me\\plan.pdf' }],
    });
    expect(
      formatShareMarkdown('A [title]\n', [shareSection(item as never, 'You')], (names) => `Files: ${names}`),
    ).toBe('# A \\[title\\]\n\n## You\n\nask u1\n\nFiles: shot.png, plan.pdf\n');
  });

  it('replaces images that only exist here by their name and keeps public ones', () => {
    expect(body('See ![Chart](/Users/me/My Files/a b.png) and ![](cindy-media://x/out%20put.png).')).toBe(
      'See [Chart] and [out put.png].',
    );
    expect(body('![a](data:image/png;base64,AAAA) <img src="file:///tmp/x.png" alt="b"> ![c](rel/c.png)')).toBe(
      '[a] [b] [c]',
    );
    const web = '![ok](https://example.com/a.png?w=2) <img src="https://example.com/b.png">';
    expect(body(web)).toBe(web);
    expect(body('![s](https://e.com/a.png?X-Amz-Signature=abc) ![p](https://u:p@e.com/a.png) ![k](https://e.com/a.png?key=1234)')).toBe(
      '[s] [p] [k]',
    );
    expect(body('<img alt="d" srcset="https://e.com/a.png 1x,file:///private/b.png 2x">')).toBe('[d]');
    expect(body('![Chart](https://e.com/a.png?token=abc) after')).toBe('[Chart] after');
    expect(body('![r][pic]\n\n[pic]: /home/me/r.png')).toBe('[r]');
  });

  it('leaves code as written', () => {
    const code = '`![a](/Users/me/a.png)`\n\n```md\n![a](/Users/me/a.png)\n[x]: /y\n```';
    expect(body(code)).toBe(code);
  });

  it('keeps references of one message out of another', () => {
    const out = format('Read [the *docs*][1] and [1].[^n]\n\n[1]: https://a.example "A"\n\n[^n]: note', 'See list[1] too.');
    expect(out).toContain('Read [the *docs*](<https://a.example> "A") and [1](<https://a.example> "A").[^1-n]');
    expect(out).toContain('[^1-n]: note');
    expect(out).not.toContain('[1]:');
    expect(out).toContain('See list[1] too.');
  });

  it('ends a block the message left open', () => {
    expect(format('```js\nlet a', 'next')).toBe('# T\n\n## S\n\n```js\nlet a\n```\n\n## S\n\nnext\n');
    expect(format('<!-- open', 'next')).toBe('# T\n\n## S\n\n<!-- open\n-->\n\n## S\n\nnext\n');
    expect(body('```js\nlet a\n```')).toBe('```js\nlet a\n```');
  });

  it('removes credentials and quote markers', () => {
    expect(body('use sk-abcdefgh12345')).toBe('use [REDACTED_KEY]');
    expect(body('[a](https://e.com/?token=abc) and <https://e.com/?token=abc>, done')).toBe(
      '[a](<https://e.com/?token=[REDACTED]>) and <https://e.com/?token=[REDACTED]>, done',
    );
    expect(body('[r](https://me:pw@e.com/r) https://e.com/f?X-Amz-Signature=abc&a=1 [ok](https://e.com/?sp=1)')).toBe(
      '[r](<https://e.com/r>) <https://e.com/f?X-Amz-Signature=[REDACTED]&a=1> [ok](https://e.com/?sp=1)',
    );
    expect(body('<a href="https://me:pw@e.com/r?a=1&amp;sig=abc">r</a>')).toBe(
      '<a href="https://e.com/r?a=1&amp;sig=[REDACTED]">r</a>',
    );
    expect(body('<a href="https://e.com/?token=abc">Read</a> <i data-token="a b">x</i>')).toBe(
      '<a href="https://e.com/?token=[REDACTED]">Read</a> <i data-token="[REDACTED]">x</i>',
    );
    expect(body('password: `correct horse battery` ok')).toBe('password: `[REDACTED]` ok');
    expect(body('**Password:** `correct horse` ok')).not.toContain('horse');
    const data = '```json\n{"key":"name","Key": 1}\n```';
    expect(body(data)).toBe(data);
    expect(body('key: 9f8e7d6c5b4a39281706, api key: abc, key: sk-abcdefgh12345')).toBe(
      'key: [REDACTED], api key: [REDACTED], key: [REDACTED_KEY]',
    );
    expect(body('run `token=abc` now')).toBe('run `token=[REDACTED]` now');
    expect(body('> <!-- cindy-composer-quote -->\n> quoted\n\nwhy?')).toBe('> quoted\n\nwhy?');
  });
});

it('makes a file name every system accepts', () => {
  expect(shareFileName('../a: b/c?\n')).toBe('a b c.md');
  expect(shareFileName(' .. ')).toBe('conversation.md');
  expect(shareFileName('界'.repeat(80))).toBe(`${'界'.repeat(60)}.md`);
});

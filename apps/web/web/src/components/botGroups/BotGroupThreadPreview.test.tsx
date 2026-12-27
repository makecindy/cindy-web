// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type {
  BotGroupMessageView,
  BotGroupThreadPreviewReply,
} from '@cindy/maker-shared/botGroupChat';
import { I18nProvider } from '../../i18n';
import { BotGroupThreadPreview } from './BotGroupThreadPreview';

let container: HTMLDivElement;
let root: Root;
let cutText: string | null;

const reply = (extra: Partial<BotGroupThreadPreviewReply> = {}): BotGroupThreadPreviewReply => ({
  id: 'r',
  authorKind: 'user',
  authorBotId: null,
  authorName: 'Maya Lin',
  text: 'first line\nsecond line',
  attachments: [],
  createdAt: 1_000,
  ...extra,
});
const render = (value: BotGroupThreadPreviewReply) =>
  act(() => {
    root.render(
      <I18nProvider>
        <BotGroupThreadPreview
          message={{ id: 'm', replyCount: 1, threadPreview: { replies: [value] } } as BotGroupMessageView}
          members={[]}
          executorId={null}
          hostOnline
        />
      </I18nProvider>,
    );
  });
const row = () => container.querySelector<HTMLElement>('.nara-bg-thread-reply')!;
const body = () => row().querySelector<HTMLElement>('.nara-bg-thread-body')!;
const toggle = () => row().querySelector<HTMLButtonElement>('button');
const isOpen = () => toggle()?.getAttribute('aria-expanded') === 'true';
const click = (el: Element) =>
  act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true })));

beforeEach(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  cutText = null;
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return cutText !== null && this.textContent === cutText ? 200 : 100;
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

it('offers no control for a reply that fits', () => {
  render(reply());
  expect(toggle()).toBeNull();
  click(row());
  expect(row().classList.contains('is-expanded')).toBe(false);
});

it('opens a cut reply from its button or row and keeps its line breaks', () => {
  cutText = 'first line\nsecond line';
  render(reply());
  expect(isOpen()).toBe(false);
  expect(toggle()!.getAttribute('aria-controls')).toBe(body().id);
  click(toggle()!);
  expect(isOpen()).toBe(true);
  expect(body().textContent).toBe(cutText);
  click(toggle()!);
  expect(isOpen()).toBe(false);
  click(body());
  expect(isOpen()).toBe(true);
  click(row().querySelector('time')!);
  expect(isOpen()).toBe(false);
});

it('stays open while its text is clicked or selected', () => {
  cutText = 'first line\nsecond line';
  render(reply());
  click(toggle()!);
  click(body().firstElementChild!);
  expect(isOpen()).toBe(true);
  window.getSelection()!.selectAllChildren(body());
  click(row());
  expect(isOpen()).toBe(true);
  window.getSelection()!.removeAllRanges();
  click(row());
  expect(isOpen()).toBe(false);
});

it('lists every attachment name when open', () => {
  const attachments: BotGroupThreadPreviewReply['attachments'] = [
    { name: 'a.jpg', category: 'image' },
    { name: 'b.pdf', category: 'pdf' },
  ];
  render(reply({ text: '', attachments }));
  expect(body().textContent).toBe('a.jpg+1');
  click(toggle()!);
  expect(body().textContent).toBe('a.jpgb.pdf');
  render(reply({ id: 'with-text', text: 'see files', attachments }));
  expect(body().textContent).toBe('see files+2');
  click(toggle()!);
  expect(body().textContent).toBe('see filesa.jpgb.pdf');
});

it.each([
  ['a'.repeat(280), `${'a'.repeat(280)}…`],
  ['a'.repeat(279), `${'a'.repeat(279)}…`],
  ['a'.repeat(200), 'a'.repeat(200)],
])('marks only text the Host cut off', (text, shown) => {
  render(reply({ text }));
  expect(body().textContent).toBe(shown);
});

it('keeps plain bot replies intact without running cindy-ui fence reconstruction', () => {
  render(
    reply({
      id: 'bot-json',
      authorKind: 'bot',
      text: 'JSON {"a":1} {"b":2} and **bold** about cindy-ui',
    }),
  );
  expect(body().textContent).toBe('JSON {"a":1} {"b":2} and bold about cindy-ui');

  render(
    reply({
      id: 'bot-unclosed-fence',
      authorKind: 'bot',
      text: '```ts\nconst x = 1;',
    }),
  );
  expect(body().textContent).toBe('```ts\nconst x = 1;');

  render(
    reply({
      id: 'bot-brace-fence',
      authorKind: 'bot',
      text: 'Result {} ```unclosed',
    }),
  );
  expect(body().textContent).toBe('Result {} ```unclosed');

  render(
    reply({
      id: 'bot-code-operators',
      authorKind: 'bot',
      text: 'Use `2 ** 3` and `4 ** 5` and **bold**',
    }),
  );
  expect(body().textContent).toBe('Use 2 ** 3 and 4 ** 5 and bold');

  render(
    reply({
      id: 'bot-plain-draft-mention',
      authorKind: 'bot',
      text: 'Mention **cindy-draft** and ```cindy-draft``` without a fence block',
    }),
  );
  expect(body().textContent).toBe('Mention cindy-draft and cindy-draft without a fence block');
});

it('renders cindy-draft bot thread previews as plain text without leaking fence attributes or markers', () => {
  render(
    reply({
      id: 'bot-draft-multiline',
      authorKind: 'bot',
      text: '```cindy-draft title="Invite" width=narrow\nHello **team**.\n```',
    }),
  );
  expect(body().textContent).toBe('Hello team.');

  render(
    reply({
      id: 'bot-draft-collapsed',
      authorKind: 'bot',
      text: '```cindy-draft title="Invite" width=narrow Hello **team**. ```',
    }),
  );
  expect(body().textContent).toBe('Hello team.');

  render(
    reply({
      id: 'bot-draft-clipped',
      authorKind: 'bot',
      text: '~~~cindy-draft title="Invite" align=center Hello team, see you…',
    }),
  );
  expect(body().textContent).toBe('Hello team, see you…');

  render(
    reply({
      id: 'bot-draft-attrs-only',
      authorKind: 'bot',
      text: '```cindy-draft title="Invite" width=narrow',
    }),
  );
  expect(body().textContent).toBe('…');

  render(
    reply({
      id: 'bot-draft-and-ui-multiline',
      authorKind: 'bot',
      text: '```cindy-draft title="Note"\nHello **team**.\n```\n\n```cindy-ui\n{"version":1,"seq":1,"op":"create","id":"s","kind":"stat","props":{"label":"Words","value":2}}\n```',
    }),
  );
  expect(body().textContent).toBe('Hello team.\nWords: 2');

  render(
    reply({
      id: 'bot-draft-and-ui-collapsed',
      authorKind: 'bot',
      text: '~~~cindy-draft title=Note Dear {name} ~~~ ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
    }),
  );
  expect(body().textContent).toBe('Dear {name}\nHi');

  render(
    reply({
      id: 'bot-ui-and-draft-multiline',
      authorKind: 'bot',
      text: '```cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n```\n\n```cindy-draft title="Note"\nHello **team**.\n```',
    }),
  );
  expect(body().textContent).toBe('Hi\nHello team.');

  render(
    reply({
      id: 'bot-draft-ui-draft-collapsed',
      authorKind: 'bot',
      text: '~~~cindy-draft title=A Hello ~~~ ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ ~~~cindy-draft title=B World ~~~',
    }),
  );
  expect(body().textContent).toBe('Hello\nHi\nWorld');

  render(
    reply({
      id: 'bot-ui-mentioning-draft',
      authorKind: 'bot',
      text: '```cindy-ui {"version":1,"seq":1,"op":"create","id":"s","kind":"text","props":{"text":"Type ```cindy-draft title=one to create a draft."}} ```',
    }),
  );
  expect(body().textContent).toBe('Type ```cindy-draft title=one to create a draft.');

  render(
    reply({
      id: 'bot-inline-draft-code-span',
      authorKind: 'bot',
      text: 'Use ```cindy-draft title=Invite``` for this.',
    }),
  );
  expect(body().textContent).toBe('Use cindy-draft title=Invite for this.');

  render(
    reply({
      id: 'bot-enclosing-inline-draft-code-span',
      authorKind: 'bot',
      text: 'Type ` ```cindy-draft ` to start a draft.',
    }),
  );
  expect(body().textContent).toBe('Type ```cindy-draft to start a draft.');

  render(
    reply({
      id: 'bot-padded-inline-draft-code-span',
      authorKind: 'bot',
      text: 'Use ``` cindy-draft title=Invite ``` to create a draft.',
    }),
  );
  expect(body().textContent).toBe('Use cindy-draft title=Invite to create a draft.');

  render(
    reply({
      id: 'bot-leading-inline-draft-punctuation',
      authorKind: 'bot',
      text: '```cindy-draft title=Invite ```, not the UI fence.',
    }),
  );
  expect(body().textContent).toBe('cindy-draft title=Invite , not the UI fence.');

  render(
    reply({
      id: 'bot-ui-followed-by-cindy-draft-word',
      authorKind: 'bot',
      text: '```cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ``` cindy-draft is next.',
    }),
  );
  expect(body().textContent).toBe('Hi\ncindy-draft is next.');

  render(
    reply({
      id: 'bot-spaced-ui-fence',
      authorKind: 'bot',
      text: 'Before ~~~ cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ after',
    }),
  );
  expect(body().textContent).toBe('Before\nHi\nafter');

  render(
    reply({
      id: 'bot-multiline-with-collapsed-ui',
      authorKind: 'bot',
      text: 'Intro line\nBuy **oats** ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"r","kind":"row"} {"seq":2,"op":"create","id":"s","kind":"stat","parent":"r","props":{"label":"Pantry","value":2}}~~~ today',
    }),
  );
  expect(body().textContent).toBe('Intro line\nBuy oats\nPantry: 2\ntoday');

  render(
    reply({
      id: 'bot-multiline-ui-attached-close',
      authorKind: 'bot',
      text: '~~~cindy-ui\n{"version":1,"seq":1,"op":"create","id":"r","kind":"row"}\n{"seq":2,"op":"create","id":"s","kind":"stat","parent":"r","props":{"label":"Pantry","value":2}}~~~',
    }),
  );
  expect(body().textContent).toBe('Pantry: 2');

  render(
    reply({
      id: 'bot-multiline-ui-trailing-prose-on-close',
      authorKind: 'bot',
      text: '~~~cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n~~~ after',
    }),
  );
  expect(body().textContent).toBe('Hi\nafter');

  render(
    reply({
      id: 'bot-literal-draft-mention-before-ui',
      authorKind: 'bot',
      text: 'Use ~~~cindy-draft for drafts. ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hello"}} ~~~',
    }),
  );
  expect(body().textContent).toBe('Use ~~~cindy-draft for drafts.\nHello');

  render(
    reply({
      id: 'bot-draft-clipped-after-close',
      authorKind: 'bot',
      text: '```cindy-draft title=Invite Hello ```…',
    }),
  );
  expect(body().textContent).toBe('Hello…');

  render(
    reply({
      id: 'bot-crlf-multiple-ui-blocks',
      authorKind: 'bot',
      text: '~~~cindy-ui\r\n{"version":1,"seq":1,"op":"create","id":"t1","kind":"text","props":{"text":"First"}}\r\n~~~\r\n\r\nBetween\r\n\r\n~~~cindy-ui\r\n{"version":1,"seq":1,"op":"create","id":"t2","kind":"text","props":{"text":"Second"}}\r\n~~~',
    }),
  );
  expect(body().textContent).toBe('First\nBetween\nSecond');

  render(
    reply({
      id: 'bot-indented-draft-example',
      authorKind: 'bot',
      text: 'Here is how:\n\n    ~~~cindy-draft title=Invite',
    }),
  );
  expect(body().textContent).toBe('Here is how:\n ~~~cindy-draft title=Invite');

  render(
    reply({
      id: 'bot-first-line-indented-draft-example',
      authorKind: 'bot',
      text: '    ~~~cindy-draft title=Invite',
    }),
  );
  expect(body().textContent).toBe('~~~cindy-draft title=Invite');

  render(
    reply({
      id: 'bot-draft-body-starting-with-literal-fence-before-ui',
      authorKind: 'bot',
      text: '```cindy-draft title=Note ~~~cindy-draft is the token ``` ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~',
    }),
  );
  expect(body().textContent).toBe('~~~cindy-draft is the token\nHi');

  render(
    reply({
      id: 'bot-host-clipped-unquoted-attr',
      authorKind: 'bot',
      text: `~~~cindy-draft title="${'Invite '.repeat(36)}" width=nar`,
    }),
  );
  expect(body().textContent).toBe('…');

  render(
    reply({
      id: 'bot-midline-draft-before-and-after-ui',
      authorKind: 'bot',
      text: 'Intro ~~~cindy-draft title=A Dear {name} ~~~ ~~~cindy-ui {"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}} ~~~ Follow-up ~~~cindy-draft title=B Dear {team} ~~~',
    }),
  );
  expect(body().textContent).toBe('Intro\nDear {name}\nHi\nFollow-up\nDear {team}');

  render(
    reply({
      id: 'bot-midline-multiline-ui-with-attached-suffix',
      authorKind: 'bot',
      text: 'Summary: ~~~cindy-ui\n{"version":1,"seq":1,"op":"create","id":"t","kind":"text","props":{"text":"Hi"}}\n~~~，继续阅读',
    }),
  );
  expect(body().textContent).toBe('Summary:\nHi\n，继续阅读');
});

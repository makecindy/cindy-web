// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { I18nProvider } from '../i18n';
import { readSelectionContent } from '../selectionContent';
import { MarkdownProse } from './MarkdownProse';
import { RichAnswer } from './RichAnswer';

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const draw = (text: string, streaming = false) =>
  act(() =>
    root.render(
      <I18nProvider>
        <MarkdownProse text={text} streaming={streaming} />
      </I18nProvider>,
    ),
  );

const wrap = () => container.querySelector<HTMLElement>('.nara-table-wrap')!;
const arrows = () => Array.from(container.querySelectorAll<HTMLButtonElement>('.nara-table-pagers button'));
const growing = () => container.querySelector('.nara-table-frame')!.classList.contains('is-growing');

const TABLE = '| 谁 | 应该看到 |\n| --- | ---: |\n| 同事 | 被拒绝 |\n';

function layOut(clientWidth: number, scrollWidth: number) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(clientWidth);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(scrollWidth);
}

describe('Tables in a reply', () => {
  it('sorts cells by how much they may wrap, counting wide characters and formatted text', () => {
    const cells = [
      '同事',
      '`answer slowly` ok',
      '正常回答，**上次就是坏在这里**',
      'twenty-two latin chars',
      '在「自动化」里新建一条，模型选 `ruk`，点「立即运行」',
      '![](https://example.com/a.png)',
      '说明'.repeat(40),
    ];
    draw(`| ${cells.map(() => 'h').join(' | ')} |\n|${' --- |'.repeat(cells.length)}\n| ${cells.join(' | ')} |`);
    expect(Array.from(container.querySelectorAll('td'), (cell) => cell.className)).toEqual([
      '', '', 'is-phrase', 'is-phrase', 'is-sentence', 'is-sentence', 'is-paragraph',
    ]);
  });

  it('keeps column alignment', () => {
    draw(TABLE);
    expect(Array.from(container.querySelectorAll<HTMLElement>('th, td'), (cell) => cell.style.textAlign)).toEqual([
      '', 'right', '', 'right',
    ]);
  });

  it('is a plain table when everything fits', () => {
    layOut(700, 700);
    draw(TABLE);
    expect(wrap().className).toBe('nara-table-wrap');
    expect(wrap().hasAttribute('tabindex')).toBe(false);
    expect(arrows()).toEqual([]);
  });

  it('marks the sides that hold more columns, and follows the scroll position', () => {
    layOut(400, 1000);
    draw(TABLE);
    const scrollTo = (left: number) =>
      act(() => {
        wrap().scrollLeft = left;
        wrap().dispatchEvent(new Event('scroll', { bubbles: true }));
      });
    const state = () => [
      wrap().classList.contains('can-scroll-left'),
      wrap().classList.contains('can-scroll-right'),
      ...arrows().map((arrow) => !arrow.disabled),
    ];
    expect(wrap().tabIndex).toBe(0);
    expect(wrap().getAttribute('aria-label')).toBeTruthy();
    expect(state()).toEqual([false, true, false, true]);
    scrollTo(300);
    expect(state()).toEqual([true, true, true, true]);
    scrollTo(600);
    expect(state()).toEqual([true, false, true, false]);
  });

  it('pages with the arrows and leaves the focus on the table for the keyboard', () => {
    layOut(400, 1000);
    draw(TABLE);
    const scrollBy = vi.fn();
    wrap().scrollBy = scrollBy;
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    act(() => void arrows()[1]!.dispatchEvent(press));
    expect(press.defaultPrevented).toBe(true);
    act(() => arrows()[1]!.click());
    expect(document.activeElement).toBe(wrap());
    expect(scrollBy).toHaveBeenLastCalledWith(expect.objectContaining({ left: 280 }));
  });

  it('counts as growing only until something follows it or the reply ends', () => {
    draw(TABLE, true);
    expect(growing()).toBe(true);
    const table = container.querySelector('table');
    draw(`${TABLE}\n之后的正文`, true);
    expect(growing()).toBe(false);
    expect(container.querySelector('table')).toBe(table);

    draw(TABLE);
    expect(growing()).toBe(false);
  });

  it('stays settled when a later definition makes the whole reply one block again', () => {
    draw(`见[文档][docs]。\n\n${TABLE}\n之后的正文。\n\n[docs]: https://example.com\n\n继续`, true);
    expect(container.querySelector('a[href="https://example.com"]')).not.toBeNull();
    expect(growing()).toBe(false);
  });

  it('turns a tap on an arrow into a page, not a tap on the link beneath it', () => {
    layOut(400, 1000);
    draw('| 谁 | 链接 |\n| --- | --- |\n| 同事 | [文档](https://example.com) |');
    const scrollBy = vi.fn();
    wrap().scrollBy = scrollBy;
    arrows()[1]!.getBoundingClientRect = () => new DOMRect(370, 40, 26, 26);
    const link = container.querySelector('a')!;
    const tap = (clientX: number) => {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX, clientY: 50 });
      act(() => void link.dispatchEvent(event));
      return event.defaultPrevented;
    };
    expect(tap(380)).toBe(true);
    expect(scrollBy).toHaveBeenCalledTimes(1);
    tap(200);
    expect(scrollBy).toHaveBeenCalledTimes(1);
  });

  it('copies as Markdown without its scroll arrows', () => {
    layOut(400, 1000);
    draw(`前文\n\n${TABLE}\n后文`);
    expect(arrows()).toHaveLength(2);
    const range = document.createRange();
    range.selectNodeContents(container);
    const { markdown, html } = readSelectionContent(range, container);
    expect(markdown).toBe('前文\n\n| 谁 | 应该看到 |\n| --- | ---: |\n| 同事 | 被拒绝 |\n\n后文');
    expect(html).not.toMatch(/<button|<svg/);
  });

  describe('line breaks written as <br>', () => {
    const cellHtml = (cell: string) => {
      draw(`| ${cell} |\n| --- |\n| ${cell} |`);
      const [head, body] = Array.from(container.querySelectorAll('th, td'), (el) => el.innerHTML.replaceAll('\n', ''));
      expect(body).toBe(head);
      return body;
    };

    it.each(['<br>', '<br/>', '<br />', '<BR>', '<Br />'])('breaks the line at %s in headers and cells', (tag) => {
      expect(cellHtml(`甲${tag}乙`)).toBe('甲<br>乙');
    });

    it('breaks lines next to and inside other formatting', () => {
      expect(cellHtml('**粗**<br>`code`<br><br>*a<br>b*')).toBe(
        '<strong>粗</strong><br><code>code</code><br><br><em>a<br>b</em>',
      );
      expect(cellHtml('[a<br>b](https://example.com)')).toContain('a<br>b</a>');
    });

    it.each([
      ['`<br>`', '<code>&lt;br&gt;</code>'],
      ['&lt;br&gt;', '&lt;br&gt;'],
      ['\\<br>', '&lt;br&gt;'],
      ['<br', '&lt;br'],
      ['<break>', '&lt;break&gt;'],
      ['<br onclick="alert(1)">', '&lt;br onclick="alert(1)"&gt;'],
      ['</br>', '&lt;/br&gt;'],
    ])('keeps %s as text', (source, html) => {
      expect(cellHtml(source)).toBe(html);
    });

    it('never turns other HTML into elements', () => {
      const source = '<img src=x onerror=alert(1)><br><script>alert(1)</script><b>x</b>';
      cellHtml(source);
      expect(container.querySelector('td')!.textContent!.replace('\n', '')).toBe(source.replace('<br>', ''));
      expect(container.querySelectorAll('td br')).toHaveLength(1);
      expect(container.querySelector('td :not(br)')).toBeNull();
    });

    it('leaves <br> outside tables and in code blocks as text', () => {
      draw('a<br>b\n\n```html\n| a<br>b |\n```');
      expect(container.querySelector('br')).toBeNull();
      expect(container.querySelector('p')!.textContent).toBe('a<br>b');
      expect(container.querySelector('pre')!.textContent).toContain('| a<br>b |');
    });

    it('works while the reply is written and with a device behind it', () => {
      const text = '| a<br>b |\n| --- |\n| c<br>d |';
      const mediaContext = { executorId: 'exec-1', executorOnline: true };
      for (const streaming of [true, false]) {
        for (const allowPrivilegedLinks of [true, false]) {
          act(() =>
            root.render(
              <I18nProvider>
                <MarkdownProse {...{ text, streaming, mediaContext, allowPrivilegedLinks }} />
              </I18nProvider>,
            ),
          );
          expect(container.querySelectorAll('th br, td br')).toHaveLength(2);
        }
      }
    });

    it('works in the Markdown of an answer component', () => {
      const source = JSON.stringify({
        version: 1, seq: 1, op: 'create', id: 'md', kind: 'markdown',
        props: { text: '| a<br>b |\n| --- |\n| `<br>`<br />d |' },
      });
      act(() => root.render(<I18nProvider><RichAnswer source={source} complete stateKey="br" /></I18nProvider>));
      expect(container.querySelectorAll('th br, td br')).toHaveLength(2);
      expect(container.querySelector('td code')!.textContent).toBe('<br>');
    });

    it('sizes a cell by its longest line', () => {
      draw(`| h | h |\n| --- | --- |\n| ${'短短短短短短<br>'.repeat(12)} | 短<br>**${'长'.repeat(13)}** |`);
      expect(Array.from(container.querySelectorAll('td'), (cell) => cell.className)).toEqual(['', 'is-phrase']);
    });

    it('copies back to the Markdown it was written as', () => {
      const table =
        '| a<br>b | `<br>` |\n| --- | --- |\n| **c**<br>d | x \\<br> y |\n| <span title="<br>">x</span> | <!-- <br> --> |\n| <?a <br>?> | <![CDATA[<br>]]> |';
      draw(table);
      const range = document.createRange();
      range.selectNodeContents(container);
      const copied = readSelectionContent(range, container);
      expect(copied.markdown).toBe(table);
      expect(copied.text).toContain('a\nb\t<br>');
      expect(copied.html).toContain('a<br>b');
    });
  });

  it('exempts both other and self bot-group shrink-to-fit bubbles from inline-size containment', () => {
    const css = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../styles/markdown.css'),
      'utf8',
    );
    expect(css).toMatch(/\.nara-table-frame\s*\{[^}]*container:\s*nara-table\s*\/\s*inline-size;/);
    expect(css).toMatch(
      /:is\(\.nara-bg-other-bubble,\s*\.nara-bg-self-bubble\)\s+\.nara-table-frame\s*\{[^}]*container-type:\s*normal;/,
    );
    expect(css).toMatch(
      /:is\(\.nara-bg-other-bubble,\s*\.nara-bg-self-bubble\)\s+\.nara-prose\s+:is\(th,\s*td\)\.is-phrase\s*\{[^}]*white-space:\s*normal;/,
    );
  });
});

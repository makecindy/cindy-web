// @vitest-environment jsdom
// Basis: agents write `[report.md](file:///Users/me/Library/Application Support/report.md)` without
// encoding the space; CommonMark refuses that destination, so the reader saw the whole raw URL.
// Coverage gap: nothing covered local destinations with raw spaces, in a finished text, in one still
// being written, or in the separate reader used by question cards.
// Minimal failing input: `[a.md](file:///Users/me/Application Support/a.md)`
// Tier: unit (jsdom)
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MarkdownProse, QuestionMarkdown, type MarkdownMediaContext } from './components/MarkdownProse';
import { I18nProvider } from './i18n';
import { matchSpacedFileDestination } from './spacedFileDestination';
import { extractRenderedMarkdownMediaUrls } from './transcript/media';

const DIR = '/Users/alice/Library/Application Support/Cindy/workspace';

describe('local file links with unencoded spaces', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  const onPreviewFile = vi.fn();
  const onPreviewImage = vi.fn();
  const media: MarkdownMediaContext = {
    executorId: 'dev-mac',
    executorOnline: true,
    workingDir: DIR,
    projectDir: DIR,
    sessionId: 'sess-1',
    visible: true,
    onPreviewFile,
    onPreviewImage,
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.clearAllMocks();
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(() => act(() => root.unmount()));

  const draw = (text: string, { streaming = false, context = media }: { streaming?: boolean; context?: MarkdownMediaContext | null } = {}) =>
    act(() =>
      root.render(
        <I18nProvider>
          <MarkdownProse text={text} streaming={streaming} mediaContext={context ?? undefined} />
        </I18nProvider>,
      ),
    );
  const ask = (text: string, context: MarkdownMediaContext | null = media) =>
    act(() =>
      root.render(
        <I18nProvider>
          <QuestionMarkdown text={text} mediaContext={context ?? undefined} />
        </I18nProvider>,
      ),
    );
  const fileLinks = () => [...container.querySelectorAll<HTMLButtonElement>('button.nara-md-file-link')];
  const opened = () => {
    act(() => fileLinks().forEach((button) => button.click()));
    return onPreviewFile.mock.calls.map(([target]) => [
      new URL(target.fetchUrl).searchParams.get('path'),
      target.line,
    ]);
  };

  const cases: [string, string, number | undefined][] = [
    [`file://${DIR}/a.md`, `${DIR}/a.md`, undefined],
    [`file://${DIR}/a.md#L10-L20`, `${DIR}/a.md`, 10],
    [`file://${DIR}/a.md:10`, `${DIR}/a.md`, 10],
    [`file://${DIR}/a (1).md`, `${DIR}/a (1).md`, undefined],
    [`file://${DIR}/a%20b.md`, `${DIR}/a b.md`, undefined],
    [`file://${DIR.replaceAll(' ', '\\ ')}/a.md`, `${DIR}/a.md`, undefined],
    [`file://${DIR}/a.md "The title"`, `${DIR}/a.md`, undefined],
    [`file://${DIR}/a.md (Draft)`, `${DIR}/a.md`, undefined],
    [`${DIR}/a.md:7`, `${DIR}/a.md`, 7],
    [`  file://${DIR}/a.md `, `${DIR}/a.md`, undefined],
    ['/home/alice/my docs/_draft_ v2.md', '/home/alice/my docs/_draft_ v2.md', undefined],
    ['~/Library/Application Support/a.md', '/Users/alice/Library/Application Support/a.md', undefined],
    ['file:///C:/Program Files (x86)/Cindy/a.md:3', 'C:/Program Files (x86)/Cindy/a.md', 3],
    ['C:\\Program Files\\Cindy\\_a.md', 'C:\\Program Files\\Cindy\\_a.md', undefined],
    ['C:\\My Files\\(draft)\\a.md', 'C:\\My Files\\(draft)\\a.md', undefined],
    ['/projects/My App/Makefile', '/projects/My App/Makefile', undefined],
    [`FILE://${DIR}/a.md`, `${DIR}/a.md`, undefined],
    ['~/My Report.md', '/Users/alice/My Report.md', undefined],
  ];

  it.each(cases)('opens %s', (destination, path, line) => {
    draw(`See [**the** \`file\`](${destination}) (and more).`);
    expect(container.textContent).toBe('See the file (and more).');
    expect(opened()).toEqual([[path, line]]);
  });

  it.each(cases.filter(([destination]) => !/_|\\|~/.test(destination)))('opens %s in a question', (destination, path, line) => {
    ask(`Is [the file](${destination}) right (or not)?`);
    expect(container.textContent).toBe('Is the file right (or not)?');
    expect(opened()).toEqual([[path, line]]);
  });

  it('reads several links in lists and tables', () => {
    draw(
      `- [a](file://${DIR}/a.md) and [b](file://${DIR}/b.md)\n\n| File |\n| --- |\n| [c](file://${DIR}/c.md) |`,
    );
    expect(fileLinks().map((button) => button.textContent)).toEqual(['a', 'b', 'c']);
  });

  it('keeps code and ordinary brackets as written', () => {
    const link = `[a](file://${DIR}/a.md)`;
    draw(`\`${link}\`\n\n\`\`\`text\n${link}\n\`\`\``);
    expect(fileLinks()).toEqual([]);
    expect([...container.querySelectorAll('code')].map((code) => code.textContent)).toEqual([link, link]);

    for (const text of [
      '[yes](/this or /that)',
      '[run](/help me now)',
      '[note](see the docs/readme.md file)',
      '[web](https://example.com/a b)',
      `\\[a](file://${DIR}/a.md)`,
      `[a] (file://${DIR}/a.md)`,
    ]) {
      draw(text);
      expect(container.textContent).toBe(text.replaceAll('\\', ''));
      expect(fileLinks()).toEqual([]);
    }
  });

  it('leaves destinations the standard syntax reads to it', () => {
    expect(matchSpacedFileDestination('/a/b/c.md "A title")')).toBeNull();
    expect(matchSpacedFileDestination('/a/b/c.md (A title))')).toBeNull();
    expect(matchSpacedFileDestination('/a/b/c.md (See "intro"))')).toBeNull();
    expect(matchSpacedFileDestination('file:///a/b.md)')).toBeNull();
    draw('[x](file:///tmp/a.md "use ) here") and [y](file:///tmp/b c.md "use ) here") end');
    expect(container.textContent).toBe('x and y end');
    expect(opened().map(([path]) => path)).toEqual(['/tmp/a.md', '/tmp/b c.md']);
  });

  it('draws local images and never falls back to their path', () => {
    draw(`![Cover](file://${DIR}/cover art.png)`);
    expect(container.querySelector('.nara-md-image-slot')).not.toBeNull();
    expect(container.textContent).not.toContain('file://');
    expect([...extractRenderedMarkdownMediaUrls(`![Cover](file://${DIR}/cover art.png)`)]).toEqual([
      `file://${DIR}/cover art.png`,
    ]);

    draw(`![](file://${DIR}/cover art.png)`, {
      context: { ...media, remoteHostId: 'ssh-1', workingDir: '/srv/repo', projectDir: '/srv/repo' },
    });
    expect(container.textContent).toBe('cover art.png');

    ask(`Use ![Cover](file://${DIR}/cover art.png)?`);
    expect(container.textContent).toBe('Use Cover?');
    act(() => fileLinks()[0]!.click());
    expect(onPreviewImage).toHaveBeenCalledOnce();

    ask(`Use ![](file://${DIR}/cover art.png) or ![Alt](${DIR}/cover art.png)?`);
    expect(container.textContent).toBe('Use cover art.png or Alt?');
    expect(fileLinks()).toHaveLength(2);

    draw(`![](file://${DIR}/cover`, { streaming: true });
    expect(container.textContent).toBe('');
  });

  it('shows only the name when the file cannot be opened', () => {
    const text = `See [a.md](file://${DIR}/a.md).`;
    const outside = { ...media, remoteHostId: 'ssh-1', workingDir: '/srv/repo', projectDir: '/srv/repo' };
    draw(`[a.md](${DIR}/a.md) ![](${DIR}/cover art.png) ![](file://${DIR}/b.png)`, { context: null });
    expect(container.textContent).toBe('a.md cover art.png b.png');
    expect(container.querySelector('a, img')).toBeNull();
    for (const context of [null, outside]) {
      draw(text, { context });
      expect(container.textContent).toBe('See a.md.');
      expect(container.querySelector('button, a')).toBeNull();
      ask(text, context);
      expect(container.textContent).toBe('See a.md.');
      expect(container.querySelector('button, a')).toBeNull();
    }
    draw(`See [host](file://server/share dir/a.md).`);
    expect(container.textContent).toBe('See host.');
    expect(fileLinks()).toEqual([]);
  });

  it.each([`file://${DIR}/a (1).md`, `file://${DIR}/a.md "use ) here"`, '/tmp/Application Docs/a.md', '/projects/My App/Application.md', `file://${DIR.replaceAll(' ', '%20')}/a.md`])(
    'never shows the destination of %s while it is being written',
    (destination) => {
      const text = `First.\n\nSee [a.md](${destination}) now.\n\nLast.`;
      const from = text.indexOf('](') + 3;
      const close = text.indexOf(') now.');
      for (let end = from; end <= text.length; end += 1) {
        draw(text.slice(0, end), { streaming: true });
        expect(container.textContent).not.toMatch(
          destination.startsWith('/') ? /Application/ : /\]\(|Application|file:/,
        );
        // Half a path never opens anything.
        expect(fileLinks()).toHaveLength(end > close ? 1 : 0);
      }
      draw(text);
      expect(fileLinks()).toHaveLength(1);
    },
  );

  it('shows an unfinished link as written once the text has ended', () => {
    const text = `See [a.md](file://${DIR}/a.md`;
    draw(text, { streaming: true });
    expect(container.textContent).toBe('See a.md');
    draw(text);
    expect(container.textContent).toBe(text);
    draw(`${text} "use ) here"`);
    expect(fileLinks()).toEqual([]);
  });
});

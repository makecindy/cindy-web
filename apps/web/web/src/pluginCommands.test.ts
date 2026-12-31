// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { getSchema } from '@tiptap/core';
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { detectAtTrigger, placePluginCommand } from './atMentionEditor';
import {
  createMarkdownComposerExtensions,
  parseMarkdownToDoc,
  serializeDocToMarkdown,
} from './markdownComposerSchema';
import {
  filterComposerPlugins,
  leadDraftWithPlugin,
  parseComposerPlugins,
  type ComposerPlugin,
} from './pluginCommands';
import { usePluginCommands, type UsePluginCommandsResult } from './usePluginCommands';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

const plugin = (id: string, name: string, command: string, namespace?: string | null) => ({
  manifest: { id, name, command },
  enabled: true,
  ...(namespace === undefined ? {} : { namespace }),
});
const ART = plugin('art', 'Art', 'draw');
const MAIL = plugin('mail', 'Letters', 'mail');
const ROSTER = [ART, MAIL] as ComposerPlugin[];

const schema = getSchema(createMarkdownComposerExtensions(''));
const stateAtEnd = (markdown: string) => {
  const doc = parseMarkdownToDoc(markdown, schema);
  return EditorState.create({ doc, selection: TextSelection.atEnd(doc) });
};

describe('starting a draft with a plugin', () => {
  const lead = (draft: string) => leadDraftWithPlugin(ROSTER[0]!, ROSTER, 'unused')(draft);

  it.each([
    ['', '$draw '],
    ['a cat', '$draw a cat'],
    ['$draw a cat', '$draw a cat'],
    ['$mail the team', '$draw the team'],
    ['$HOME is wrong', '$draw $HOME is wrong'],
    ['> a cat', '$draw\n\n> a cat'],
    ['1. a cat\n2. a dog', '$draw\n\n1. a cat\n2. a dog'],
  ])('turns %j into %j', (draft, expected) => expect(lead(draft)).toBe(expected));

  it('says which of two plugins with the same command is meant', () => {
    const roster = [plugin('art', 'Art', 'draw', null), plugin('art', 'Art', 'draw', 'team')] as ComposerPlugin[];
    expect(leadDraftWithPlugin(roster[1]!, roster, '')('')).toBe('$draw/team ');
  });

  it('adds the words for a plugin without a command only once', () => {
    const change = leadDraftWithPlugin(null, ROSTER, 'Use Art to ');
    expect(change('draw a cat')).toBe('Use Art to draw a cat');
    expect(change(change('draw a cat'))).toBe('Use Art to draw a cat');
    expect(change('- a cat')).toBe('Use Art to \n\n- a cat');
  });
});

describe('typing a plugin command', () => {
  it('offers plugins for a sign that starts a word, but not for a lone sign after text', () => {
    expect(detectAtTrigger(stateAtEnd('$'))).toEqual({ kind: 'plugin', query: '', from: 1 });
    expect(detectAtTrigger(stateAtEnd('￥画'))).toEqual({ kind: 'plugin', query: '画', from: 1 });
    expect(detectAtTrigger(stateAtEnd('use $dr'))).toEqual({ kind: 'plugin', query: 'dr', from: 5 });
    expect(detectAtTrigger(stateAtEnd('costs 5 $')).kind).toBe('none');
    expect(detectAtTrigger(stateAtEnd('US$5')).kind).toBe('none');
    expect(detectAtTrigger(stateAtEnd('$draw a cat')).kind).toBe('none');
    expect(detectAtTrigger(stateAtEnd('`$dr`')).kind).toBe('none');
  });

  const place = (markdown: string, chosen: unknown = ART, roster: unknown[] = ROSTER, caret?: number) => {
    let state = stateAtEnd(markdown);
    if (caret) state = state.apply(state.tr.setSelection(TextSelection.create(state.doc, caret)));
    const trigger = detectAtTrigger(state);
    if (trigger.kind !== 'plugin') throw new Error('no trigger');
    const tr = placePluginCommand(state.tr, trigger, chosen as ComposerPlugin, roster as ComposerPlugin[]);
    return { text: serializeDocToMarkdown(tr.doc), caret: tr.selection.from };
  };

  it('puts the command first, where it is recognised, and replaces an earlier one', () => {
    expect(place('￥dr')).toEqual({ text: '$draw ', caret: 7 });
    expect(place('a cat $dr').text.trimEnd()).toBe('$draw a cat');
    expect(place('$mail a cat $dr').text.trimEnd()).toBe('$draw a cat');
    expect(place('$HOME is set $dr').text.trimEnd()).toBe('$draw $HOME is set');
    expect(place('`$mail` is a variable $dr').text.trimEnd()).toBe('$draw `$mail` is a variable');
    expect(place('` foo` $dr').text.trimEnd()).toBe('$draw ` foo`');
    expect(place('$mail/archive is a path $dr').text.trimEnd()).toBe('$draw $mail/archive is a path');
    expect(place('> quoted\n\nlike this $dr').text.trimEnd()).toBe('$draw\n> quoted\n\nlike this');
  });

  it('replaces a whole command from the middle of it, but not the word a new sign was put before', () => {
    expect(place('$dr a cat', ART, ROSTER, 4).text).toBe('$draw a cat');
    expect(place('$draw a cat', ART, ROSTER, 4).text).toBe('$draw a cat');
    expect(place('$dr`aw` a cat', ART, ROSTER, 4).text).toBe('$draw `aw` a cat');
    expect(place('$mail the team', ART, ROSTER, 2).text).toBe('$draw mail the team');
  });

  it('names the plugin exactly when two share a command', () => {
    const root = plugin('art', 'Art', 'draw', null);
    const acme = plugin('art', 'Art', 'draw', 'acme');
    expect(place('$dr', acme, [root, acme]).text).toBe('$draw/acme ');
    expect(place('$dr', root, [root, acme]).text).toBe('$draw/@root ');
    expect(filterComposerPlugins([root, acme] as ComposerPlugin[], 'draw/')).toEqual([root, acme]);
    expect(filterComposerPlugins([root, acme] as ComposerPlugin[], 'draw/a')).toEqual([acme]);
  });

  it('lists the command typed in full before longer ones and name matches', () => {
    const hub = plugin('hub', 'GitHub', 'github');
    const git = plugin('git', 'Git', 'git');
    const notes = plugin('notes', 'Digit notes', 'notes');
    expect(filterComposerPlugins([notes, hub, git, MAIL] as ComposerPlugin[], 'GIT')).toEqual([git, hub, notes]);
  });

  it('skips entries that cannot be used', () => {
    expect(
      parseComposerPlugins([
        ART,
        { ...MAIL, enabled: false },
        { manifest: { id: 'x', name: 'No command' }, enabled: true },
        { manifest: { id: 'y', name: 'Bad', command: 'two words' }, enabled: true },
        { manifest: { id: 'z', name: 'Bad', command: 'foo/bar' }, enabled: true },
        null,
        { ...MAIL, iconDataUrl: 'https://example.com/a.png' },
      ]),
    ).toEqual([ART, MAIL]);
    expect(parseComposerPlugins({ error: 'nope' })).toEqual([]);
  });
});

describe('the plugin menu', () => {
  let root: Root;
  let menu: UsePluginCommandsResult;
  const placeCommand = vi.fn();
  const composerRef = { current: { placePluginCommand: placeCommand } } as never;

  function Probe(props: { executorId?: string; enabled?: boolean; accountScope?: string }) {
    menu = usePluginCommands({
      enabled: true,
      accountScope: 'a',
      executorId: 'dev-1',
      workingDir: '/w',
      composerRef,
      ...props,
    });
    return null;
  }
  const render = (props: Parameters<typeof Probe>[0] = {}) =>
    act(async () => root.render(createElement(Probe, props)));
  const type = (query: string | null) =>
    act(async () =>
      menu.onTriggerChange(query === null ? { kind: 'none' } : { kind: 'plugin', query, from: 1 }),
    );
  const press = (key: string) => {
    let taken = false;
    act(() => {
      taken = menu.onKeyDownIntercept(new KeyboardEvent('keydown', { key }));
    });
    return taken;
  };

  beforeEach(() => {
    root = createRoot(document.createElement('div'));
    placeCommand.mockClear();
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.restoreAllMocks();
  });

  it('filters, picks with the keyboard and stays closed after Escape', async () => {
    vi.spyOn(api, 'listComposerPlugins').mockResolvedValue(ROSTER);
    await render();
    await type('');
    expect(menu.items).toHaveLength(2);
    await type('let');
    expect(menu.items).toEqual([MAIL]);
    expect(press('Enter')).toBe(true);
    expect(placeCommand).toHaveBeenCalledWith({ kind: 'plugin', query: 'let', from: 1 }, MAIL, ROSTER);

    await type('zzz');
    expect(menu.open).toBe(false);
    expect(press('Enter')).toBe(false);

    await type('');
    expect(press('Escape')).toBe(true);
    expect(menu.open).toBe(false);
    await type(null);
    await type('');
    expect(menu.open).toBe(true);
  });

  it('shows nothing from another computer or account, and ignores a late answer', async () => {
    let answer!: (plugins: ComposerPlugin[]) => void;
    vi.spyOn(api, 'listComposerPlugins')
      .mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
      .mockResolvedValueOnce([MAIL] as ComposerPlugin[])
      .mockRejectedValue(new Error('offline'));
    await render();
    await type('');
    await render({ executorId: 'dev-2' });
    expect(menu.items).toEqual([MAIL]);
    await act(async () => answer(ROSTER));
    expect(menu.items).toEqual([MAIL]);
    await render({ executorId: 'dev-2', accountScope: 'b' });
    expect(menu.open).toBe(false);
  });

  it('asks again once the computer is back', async () => {
    const list = vi.spyOn(api, 'listComposerPlugins').mockRejectedValueOnce(new Error('offline'));
    await render();
    await type('');
    expect(menu.open).toBe(false);
    list.mockResolvedValue(ROSTER);
    await render({ enabled: false });
    await render();
    expect(menu.open).toBe(true);
    await type(null);
    list.mockRejectedValue(new Error('offline'));
    await type('');
    expect(menu.open).toBe(false);
  });

  it('is not offered in a task shared by someone else', async () => {
    const list = vi.spyOn(api, 'listComposerPlugins').mockResolvedValue(ROSTER);
    await render({ executorId: sharedTaskHostPeer('share-1', 'dev-1') });
    await type('');
    expect(menu.open).toBe(false);
    expect(list).not.toHaveBeenCalled();
  });
});

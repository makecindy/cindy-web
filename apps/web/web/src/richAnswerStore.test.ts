// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRichAnswerViewState, richAnswerMemory, watchRichAnswerMemory } from './richAnswerStore';

describe('richAnswerStore storage write failure preservation', () => {
  beforeEach(() => {
    localStorage.clear();
    clearRichAnswerViewState();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    clearRichAnswerViewState();
  });

  it('preserves prior form field edits in memory across subsequent flushes when localStorage writes fail', async () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });

    richAnswerMemory.set('msg-1:form', { first: 'alpha' });
    await richAnswerMemory.flush();
    expect(richAnswerMemory.get('msg-1:form')).toEqual({ first: 'alpha' });

    richAnswerMemory.set('msg-1:form', { second: 'beta' });
    await richAnswerMemory.flush();
    expect(richAnswerMemory.get('msg-1:form')).toEqual({ first: 'alpha', second: 'beta' });

    richAnswerMemory.set('msg-1:form', { third: 'gamma' });
    richAnswerMemory.flushSync();
    expect(richAnswerMemory.get('msg-1:form')).toEqual({
      first: 'alpha',
      second: 'beta',
      third: 'gamma',
    });
  });
});

describe('richAnswerStore across browser tabs', () => {
  const KEY = 'nara_rich_answer_view_state_v1';
  const save = (entries: unknown) => localStorage.setItem(KEY, JSON.stringify({ version: 1, entries }));
  const announce = async (key: string | null = KEY) => {
    window.dispatchEvent(new StorageEvent('storage', { key }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  };

  beforeEach(() => {
    localStorage.clear();
    clearRichAnswerViewState();
  });

  it('follows what another tab saves while an answer is shown and keeps unsaved entries of this one', async () => {
    const leave = [watchRichAnswerMemory(), watchRichAnswerMemory()];
    richAnswerMemory.set('a', { note: 'mine' });
    save([['a', { note: 'theirs', where: 'park' }]]);
    await announce('something_else');
    expect(richAnswerMemory.get('a')).toEqual({ note: 'mine' });
    await announce();
    expect(richAnswerMemory.get('a')).toEqual({ note: 'mine', where: 'park' });
    leave[0]!();
    await richAnswerMemory.flush();
    expect(JSON.parse(localStorage.getItem(KEY)!).entries).toEqual([['a', { note: 'mine', where: 'park' }]]);

    localStorage.removeItem(KEY);
    await announce(null);
    expect(richAnswerMemory.get('a')).toEqual({});

    leave[1]!();
    save([['a', { where: 'museum' }]]);
    await announce();
    expect(richAnswerMemory.get('a')).toEqual({});
    const leaveAgain = watchRichAnswerMemory();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(richAnswerMemory.get('a')).toEqual({ where: 'museum' });
    leaveAgain();
  });
});

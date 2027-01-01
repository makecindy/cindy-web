// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearRichAnswerViewState, richAnswerMemory } from './richAnswerStore';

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

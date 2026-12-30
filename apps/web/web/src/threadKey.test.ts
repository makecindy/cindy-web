import { describe, expect, it } from 'vitest';
import { isThreadOnDevice, makeThreadKey, parseThreadKey } from './threadKey';

describe('threadKey', () => {
  it('parses valid thread keys and rejects empty or malformed keys', () => {
    expect(makeThreadKey('dev-1', 'sess-1')).toBe('dev-1::sess-1');
    expect(parseThreadKey('dev-1::sess-1')).toEqual({ executorId: 'dev-1', sessionId: 'sess-1' });
    expect(parseThreadKey('dev-1::sess::nested')).toEqual({
      executorId: 'dev-1',
      sessionId: 'sess::nested',
    });
    expect(parseThreadKey('')).toBeNull();
    expect(parseThreadKey('a')).toBeNull();
    expect(parseThreadKey('ab')).toBeNull();
    expect(parseThreadKey('::')).toBeNull();
    expect(parseThreadKey('::sess-1')).toBeNull();
    expect(parseThreadKey('dev-1::')).toBeNull();
    expect(isThreadOnDevice('dev-1::sess-1', 'dev-1')).toBe(true);
    expect(isThreadOnDevice('dev-10::sess-1', 'dev-1')).toBe(false);
  });
});

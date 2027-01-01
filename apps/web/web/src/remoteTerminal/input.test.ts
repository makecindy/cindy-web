import { describe, expect, it } from 'vitest';
import { controlKey, pastedText } from './input';

describe('terminal input', () => {
  it('knows the control characters', () => {
    expect(['c', 'D', '[', '\\', '_', ' ', '?'].map(controlKey)).toEqual([
      '\x03',
      '\x04',
      '\x1b',
      '\x1c',
      '\x1f',
      '\0',
      '\x7f',
    ]);
    expect(['1', 'é', '/', 'ab', ''].map(controlKey)).toEqual([null, null, null, null, null]);
  });

  it('takes everything out of pasted text that is not text', () => {
    expect(pastedText('a\tb\r\nc\nd\re')).toBe('a\tb\rc\rd\re');
    expect(pastedText('x\x1b[201~\x9b201~\x03\x04\x1b[A\x7f\x85y')).toBe('x[Ay');
    // Taking one marker out must not put another one together.
    expect(pastedText('\x1b[20\x1b[201~1~z')).not.toContain('\x1b');
    expect(pastedText('größe 你好 😀')).toBe('größe 你好 😀');
  });
});

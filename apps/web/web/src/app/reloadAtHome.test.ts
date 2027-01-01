import { afterEach, expect, it, vi } from 'vitest';
import { openTerminals } from '../remoteTerminal/openTerminals';
import { reloadAtHome } from './reloadAtHome';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['?demo=1', '/threads?demo=1'],
  ['?tab=files', '/threads'],
])('opens home itself, as the root opens what the account last looked at', (search, url) => {
  const replace = vi.fn();
  vi.stubGlobal('window', { location: { search, replace } });
  reloadAtHome();
  expect(replace).toHaveBeenCalledWith(url);
});

it('ends all terminals first, so that the next account does not get them', () => {
  const replace = vi.fn();
  vi.stubGlobal('window', { location: { search: '', replace } });
  const end = vi.spyOn(openTerminals, 'end');
  reloadAtHome();
  expect(end.mock.lastCall![0]({ threadId: 't1', tabId: 'terminal' } as never)).toBe(true);
  expect(end.mock.invocationCallOrder[0]!).toBeLessThan(replace.mock.invocationCallOrder[0]!);
});

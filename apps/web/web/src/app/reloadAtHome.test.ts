import { afterEach, expect, it, vi } from 'vitest';
import { reloadAtHome } from './reloadAtHome';

afterEach(() => vi.unstubAllGlobals());

it.each([
  ['?demo=1', '/threads?demo=1'],
  ['?tab=files', '/threads'],
])('opens home itself, as the root opens what the account last looked at', (search, url) => {
  const replace = vi.fn();
  vi.stubGlobal('window', { location: { search, replace } });
  reloadAtHome();
  expect(replace).toHaveBeenCalledWith(url);
});

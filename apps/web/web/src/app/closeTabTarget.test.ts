import { expect, it } from 'vitest';
import { parseNaraUrl } from '../router';
import type { ThreadTabsMap } from '../threadTabs';
import { closeTabTarget } from './closeTabTarget';

const tabs: ThreadTabsMap = {
  'dev-1::s1': {
    tabs: [
      { id: 'terminal', kind: 'terminal' },
      { id: 'files', kind: 'files' },
    ],
    activeTabId: 'terminal',
    updatedAt: 1,
  },
};
const on = (url: string, threadId: string | null = 'dev-1::s1') => {
  const { pathname, search } = new URL(url, 'https://web.test');
  return closeTabTarget(parseNaraUrl(pathname, search), threadId, tabs);
};

it('closes the tab of the task on screen, but not its chat', () => {
  expect(on('/threads/dev-1/s1?tab=files')).toEqual({ tabId: 'files' });
  expect(on('/threads/dev-1/s1')).toBeNull();
  expect(on('/threads/dev-1/s1?tab=files', null)).toBeNull();
});

it('closes the terminal of a computer on its page, not the one of the last task', () => {
  expect(on('/terminal/dev-1')).toEqual({ terminalOn: 'dev-1' });
});

it.each(['/status/devices', '/settings/general', '/automations', '/projects'])(
  'leaves the terminal of a task alone that %s covers',
  (path) => {
    expect(on(path)).toBeNull();
  },
);

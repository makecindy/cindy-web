// @vitest-environment jsdom
import { act } from 'react';
import { expect, it, vi } from 'vitest';

vi.mock('./App', () => ({ App: () => null }));

import { openTerminals } from './remoteTerminal/openTerminals';
import { mount } from './ui-entry';

it('takes the shells of the last page when it starts, also if no terminal is shown', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const place = { threadId: 't1', tabId: 'terminal' };
  const shell = { ...place, deviceId: 'dev-1', sessionId: 'kept-session-1', title: 'Fix the build' };
  sessionStorage.setItem('nara_kept_terminals_v1', JSON.stringify([shell]));
  let ui!: ReturnType<typeof mount>;
  await act(async () => {
    ui = mount(document.createElement('div'));
  });
  expect(sessionStorage).toHaveLength(0);
  expect(openTerminals.titlesOn('dev-1')).toEqual(['Fix the build']);
  await act(async () => ui.unmount());
  expect(JSON.parse(sessionStorage.getItem('nara_kept_terminals_v1')!)).toEqual([shell]);
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { HIDE_GROUP_CHATS_STORAGE_KEY } from '../threadFilters';
import { useAppPreferences } from './useAppPreferences';

it('follows another tab that hides group chat tasks', async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.matchMedia ??= vi.fn(() => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
  localStorage.clear();
  const refs = {
    authScopeKeyRef: { current: 'global:demo' },
    signingOutScopeRef: { current: null },
    shellSwipeBlockedRef: { current: false },
  };
  let hidden: boolean | undefined;
  function Harness() {
    hidden = useAppPreferences({ authScopeKey: 'global:demo', isMac: true, setAccountOpen: () => {}, ...refs }).filters
      .hideGroupChats;
    return null;
  }
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<Harness />));
  expect(hidden).toBe(false);
  for (const value of [true, false]) {
    if (value) localStorage.setItem(HIDE_GROUP_CHATS_STORAGE_KEY, 'true');
    else localStorage.removeItem(HIDE_GROUP_CHATS_STORAGE_KEY);
    await act(async () => void window.dispatchEvent(new StorageEvent('storage', { key: HIDE_GROUP_CHATS_STORAGE_KEY })));
    expect(hidden).toBe(value);
  }
  await act(async () => root.unmount());
});

import type { NaraRoute } from '../router';
import {
  getThreadTabsState,
  resolveActiveThreadTabId,
  THREAD_CHAT_TAB_ID,
  type ThreadTabsMap,
} from '../threadTabs';

/**
 * What the shortcut that closes a tab closes. Another page leaves the last task selected, so it must
 * not reach the tabs of a task that is out of sight: closing a terminal stops what runs in it.
 */
export function closeTabTarget(
  route: NaraRoute,
  threadId: string | null,
  tabs: ThreadTabsMap,
): { terminalOn: string } | { tabId: string } | null {
  if (route.kind === 'terminal') return { terminalOn: route.deviceId };
  if (!threadId || (route.kind !== 'threads' && route.kind !== 'buddy')) return null;
  const tabId = resolveActiveThreadTabId(
    getThreadTabsState(tabs, threadId),
    route.threadId === threadId ? (route.tabId ?? THREAD_CHAT_TAB_ID) : undefined,
  );
  return tabId === THREAD_CHAT_TAB_ID ? null : { tabId };
}

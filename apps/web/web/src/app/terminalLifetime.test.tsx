// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LiveTerminal } from '../remoteTerminal/liveTerminal';
import { openTerminals } from '../remoteTerminal/openTerminals';
import { closeThreadFeatureTab, openThreadFeatureTab, selectThreadTab } from '../threadTabs';
import { useAppRouting, type UseAppRoutingParams } from './useAppRouting';

describe('how long a terminal runs', () => {
  let root: Root;
  let routing: ReturnType<typeof useAppRouting>;
  let end: ReturnType<typeof vi.fn>;

  function Harness({ scope }: { scope: string }) {
    routing = useAppRouting({
      authScopeKey: scope,
      authScopeKeyRef: { current: scope },
      deepLinkFailedKeyRef: { current: new Map() },
      deepLinkCacheCheckedRef: { current: new Set() },
      setActiveThreadIdDirect: vi.fn(),
      setDeepLinkUnavailableId: vi.fn(),
      setStatusMode: vi.fn(),
      setActiveBuddyId: vi.fn(),
    } satisfies UseAppRoutingParams);
    return null;
  }
  const show = (scope: string) => act(() => root.render(<Harness scope={scope} />));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    root = createRoot(document.createElement('div'));
    show('');
    end = vi.fn();
    openTerminals.add({ threadId: 't1', tabId: 'terminal', end } as unknown as LiveTerminal);
    show('account-1');
    act(() => {
      routing.updateThreadTabs('t1', (tabs) =>
        openThreadFeatureTab(tabs, 't1', { id: 'terminal', kind: 'terminal' }),
      );
    });
  });
  afterEach(() => {
    act(() => root.unmount());
    openTerminals.end(() => true);
  });

  it('runs until its tab is closed', () => {
    act(() => {
      routing.updateThreadTabs('t1', (tabs) => selectThreadTab(tabs, 't1', 'chat'));
      routing.updateThreadTabs('t2', (tabs) =>
        openThreadFeatureTab(tabs, 't2', { id: 'files', kind: 'files' }),
      );
      routing.updateThreadTabs('t2', (tabs) => closeThreadFeatureTab(tabs, 't2', 'files'));
    });
    expect(end).not.toHaveBeenCalled();
    act(() => {
      routing.updateThreadTabs('t1', (tabs) => closeThreadFeatureTab(tabs, 't1', 'terminal'));
    });
    expect(end).toHaveBeenCalledOnce();
  });

  it('ends when the account is left', () => {
    show('account-1');
    expect(end).not.toHaveBeenCalled();
    show('account-2');
    expect(end).toHaveBeenCalledOnce();
  });
});

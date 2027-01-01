// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
  Object.defineProperty(globalThis, 'matchMedia', {
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    configurable: true,
  });
});

import type { LiveTerminal } from '../remoteTerminal/liveTerminal';
import { openTerminals } from '../remoteTerminal/openTerminals';
import { INITIAL_SYNC_DIAGNOSTICS } from '../syncDiagnostics';
import type { RunnerDevice } from '../types';
import { StatusView } from './StatusView';

const device = (deviceId: string, more: Partial<RunnerDevice> = {}) =>
  ({
    deviceId,
    name: deviceId,
    online: true,
    remoteControlEnabled: true,
    platform: 'darwin',
    appVersion: '0.1.218',
    lastSeenAt: 0,
    transport: 'agent-net',
    ...more,
  }) as RunnerDevice;

describe('terminals on the cards of computers', () => {
  let root: Root;
  const onOpenTerminal = vi.fn();
  const button = (label: string) =>
    document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

  beforeEach(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    HTMLElement.prototype.scrollTo ??= () => undefined;
    root = createRoot(document.body.appendChild(document.createElement('div')));
    await act(async () =>
      root.render(
        <StatusView
          tab="devices"
          onTabChange={vi.fn()}
          runners={[
            device('studio'),
            device('asleep', { online: false }),
            device('locked', { remoteControlEnabled: false }),
            device('phone', { platform: 'ios' }),
          ]}
          controller={null}
          credentialStorageMode="browser"
          logs={[]}
          diag={INITIAL_SYNC_DIAGNOSTICS}
          onRenameRunner={vi.fn(async () => undefined)}
          deleteScope={{ region: 'global', userId: 'u1' }}
          onDeleteRunner={vi.fn(async () => undefined)}
          onForceSync={vi.fn()}
          onClearSyncDiag={vi.fn()}
          onClose={vi.fn()}
          onOpenTerminal={onOpenTerminal}
        />,
      ),
    );
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    openTerminals.end(() => true);
    document.body.replaceChildren();
  });

  it('opens one on a computer that can be controlled', () => {
    expect(document.querySelectorAll('[aria-label^="Terminal · "]')).toHaveLength(1);
    button('Terminal · studio')!.click();
    expect(onOpenTerminal).toHaveBeenCalledWith('studio');
  });

  it('ends those of a computer that is deleted', async () => {
    const ends = ['studio', 'asleep'].map((deviceId) => {
      const end = vi.fn();
      openTerminals.add({ threadId: deviceId, tabId: 'terminal', deviceId, end } as unknown as LiveTerminal);
      return end;
    });
    await act(async () => button('Delete device')!.click());
    await act(async () =>
      document.querySelector<HTMLButtonElement>('.nara-device-delete-confirm')!.click(),
    );
    expect(ends.map((end) => end.mock.calls.length)).toEqual([0, 1]);
  });
});

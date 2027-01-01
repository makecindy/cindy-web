// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { openTerminals } from '../remoteTerminal/openTerminals';
import type { RunnerDevice } from '../types';
import { DeviceTerminalView } from './DeviceTerminalView';
import { setupTerminalTestEnv, type TerminalTestEnv } from './terminalTestHarness';

vi.mock('@xterm/xterm/css/xterm.css', () => ({}));
vi.mock('@xterm/addon-fit', async () => (await import('./terminalTestHarness')).createFitAddonMock());
vi.mock('@xterm/xterm', async () => (await import('./terminalTestHarness')).createXtermMock());

describe('DeviceTerminalView', () => {
  const device = { deviceId: 'dev-1', name: 'Studio', platform: 'darwin', online: true } as RunnerDevice;
  let env: TerminalTestEnv;
  let onClosed: ReturnType<typeof vi.fn>;

  const show = (props: Partial<ComponentProps<typeof DeviceTerminalView>> = {}) =>
    act(async () =>
      env.root.render(
        <DeviceTerminalView
          deviceId="dev-1"
          device={device}
          loading={false}
          onClosed={onClosed}
          {...props}
        />,
      ),
    );

  beforeEach(() => {
    env = setupTerminalTestEnv();
    onClosed = vi.fn();
  });

  afterEach(async () => {
    await env.cleanup();
  });

  it('runs in the home folder until it is closed there', async () => {
    await show();
    expect(env.requests).toHaveLength(1);
    expect(env.requests[0]).not.toHaveProperty('cwd');
    expect(openTerminals.titlesOn('dev-1')).toEqual(['Studio']);
    await act(async () => env.root.render(<div />));
    await show();
    expect(env.requests.map(({ op }) => op)).toEqual(['open']);

    await act(async () => {
      env.container.querySelector<HTMLButtonElement>('[aria-label="Close Terminal"]')!.click();
    });
    expect(onClosed).toHaveBeenCalledOnce();
    await act(async () => env.root.render(<div />));
    expect(env.requests.map(({ op }) => op)).toEqual(['open', 'close']);
  });

  it('is handed to the next page like one in a task', async () => {
    await show();
    const opened = env.requests[0] as { sessionId: string };
    await act(async () => env.root.render(<div />));
    openTerminals.leave();
    openTerminals.start();
    await show();
    expect(env.requests[1]).toMatchObject({ op: 'open', sessionId: opened.sessionId });
  });

  it.each(['before', 'after'])(
    'tells about encryption lost out of sight %s a reload',
    async (when) => {
      await show();
      await act(async () => env.root.render(<div />));
      if (when === 'before') env.emit({ type: 'encryption-lost' });
      openTerminals.leave();
      openTerminals.start();
      if (when === 'after') env.emit({ type: 'encryption-lost' });
      await show();
      expect(env.container.querySelector('[role=alert]')?.textContent).toContain(
        'no longer end-to-end encrypted',
      );
      expect(env.requests.filter(({ op }) => op === 'open')).toHaveLength(1);
    },
  );

  it('opens nothing on a computer it does not know, a phone or a shared task', async () => {
    await show({ device: undefined, loading: true });
    expect(env.container.textContent).not.toContain('Unknown computer');
    await show({ device: undefined });
    expect(env.container.textContent).toContain('Unknown computer');
    await show({ device: { ...device, platform: 'ios' } });
    const peer = sharedTaskHostPeer('share-1', 'dev-1');
    await show({ deviceId: peer, device: { ...device, deviceId: peer } });
    expect(env.requests).toEqual([]);
  });
});

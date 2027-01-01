import { describe, expect, it } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { canHaveTerminal, canOpenTerminal } from './types';

describe('canOpenTerminal', () => {
  it('excludes shared tasks and folders on an SSH host', () => {
    expect(canOpenTerminal({ executorId: 'dev-1' })).toBe(true);
    expect(canOpenTerminal({ executorId: 'dev-1', remoteHostId: 'box' })).toBe(false);
    expect(canOpenTerminal({ executorId: sharedTaskHostPeer('share-1', 'dev-1') })).toBe(false);
  });
});

describe('canHaveTerminal', () => {
  it('allows desktop computers and excludes phones and shared peers', () => {
    expect(canHaveTerminal({ deviceId: 'dev-1', platform: 'darwin' })).toBe(true);
    expect(canHaveTerminal({ deviceId: 'dev-1', platform: 'ios' })).toBe(false);
    expect(canHaveTerminal({ deviceId: sharedTaskHostPeer('share-1', 'dev-1'), platform: 'darwin' })).toBe(false);
  });
});

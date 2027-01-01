import { describe, expect, it } from 'vitest';
import { sortRunners } from './runnerOrder';
import type { RunnerDevice } from './types';

function runner(deviceId: string, overrides: Partial<RunnerDevice> = {}): RunnerDevice {
  return {
    deviceId,
    name: deviceId,
    online: true,
    remoteControlEnabled: true,
    busy: false,
    platform: 'darwin',
    appVersion: '1.0.0',
    lastSeenAt: 1_000,
    transport: 'agent-net',
    path: 'direct',
    rttMs: 10,
    linked: true,
    isSelf: false,
    ...overrides,
  };
}

const ids = (runners: readonly RunnerDevice[]) => sortRunners(runners).map((r) => r.deviceId);

describe('sortRunners', () => {
  it('orders online devices by connection type before name', () => {
    expect(
      ids([
        runner('a-link', { transport: 'device-link', path: null }),
        runner('b-unknown', { path: null }),
        runner('c-relay', { path: 'relay' }),
        runner('d-ws', { path: 'relay', relayVia: 'websocket' }),
        runner('e-turn', { path: 'relay', relayVia: 'webrtc' }),
        runner('f-direct'),
      ]),
    ).toEqual(['f-direct', 'e-turn', 'd-ws', 'c-relay', 'b-unknown', 'a-link']);
  });

  it('orders one connection type by name, ignoring case and counting numbers, then by device ID', () => {
    expect(
      ids([
        runner('5', { name: 'mac 10' }),
        runner('4', { name: 'Mac 2' }),
        runner('3', { name: 'Evora' }),
        runner('2', { name: 'evora' }),
        runner('1', { name: 'siena' }),
      ]),
    ).toEqual(['2', '3', '4', '5', '1']);
  });

  it('keeps online devices in place when heartbeats, latency or load change', () => {
    const before = [runner('a'), runner('b'), runner('c', { remoteControlEnabled: false }), runner('d')];
    const after = before
      .map((r, i) => ({ ...r, lastSeenAt: 2_000 + i, rttMs: 400 - i * 100, busy: i % 2 === 1, linked: i > 1 }))
      .reverse();
    expect(ids(before)).toEqual(['a', 'b', 'c', 'd']);
    expect(ids(after)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('puts offline devices last, most recently seen first, whatever route they last had', () => {
    expect(
      ids([
        runner('old-direct', { online: false, lastSeenAt: 1 }),
        runner('recent', { online: false, lastSeenAt: 9, path: null }),
        runner('no-remote', { online: false, lastSeenAt: 20, remoteControlEnabled: false }),
        runner('z-online', { transport: 'device-link', path: null, lastSeenAt: 0 }),
      ]),
    ).toEqual(['z-online', 'recent', 'old-direct', 'no-remote']);
  });
});

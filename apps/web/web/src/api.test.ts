import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, setActiveRuntime, type CloudAuthContext, type NaraRuntime } from './api';
import { parseDemoScenario } from './dev/demoScenario';
import { browserRuntime } from './net/browserRuntime';

afterEach(() => {
  setActiveRuntime(browserRuntime);
});

describe('api runtime dispatch', () => {
  it('routes both direct and overridden methods to the active runtime after switching', async () => {
    // Capture bound references before switching to verify neither direct nor override
    // wrappers close over the initial browserRuntime instance.
    const { getState, listRunners, renameRunner, getCloudAuthContext, logout } = api;

    class StubRuntime {
      readonly tag: string;
      bootstrap = vi.fn(async () => ({ tag: this.tag }));
      logout = vi.fn(async () => undefined);
      getCloudAuthContext = vi.fn(
        async (opts?: { forceRefresh?: boolean }): Promise<CloudAuthContext> => ({
          token: `tok-${this.tag}${opts?.forceRefresh ? ':refresh' : ''}`,
          region: 'global',
          accountScope: `global:${this.tag}`,
        }),
      );

      constructor(tag: string) {
        this.tag = tag;
      }

      listRunners() {
        return Promise.resolve({ runners: [{ deviceId: this.tag }] });
      }

      renameRunner(deviceId: string, name: string) {
        return Promise.resolve({ deviceId: `${this.tag}:${deviceId}`, name });
      }
    }

    const first = new StubRuntime('first');
    const second = new StubRuntime('second');

    setActiveRuntime(first as unknown as NaraRuntime);
    expect(await getState()).toEqual({ tag: 'first' });
    expect(await listRunners()).toEqual({ runners: [{ deviceId: 'first' }] });
    expect(await renameRunner('dev-1', 'Alpha')).toEqual({ deviceId: 'first:dev-1', name: 'Alpha' });
    expect(await getCloudAuthContext()).toEqual({
      token: 'tok-first',
      region: 'global',
      accountScope: 'global:first',
    });
    expect(await logout()).toEqual({ ok: true });
    expect(first.logout).toHaveBeenCalledTimes(1);

    setActiveRuntime(second as unknown as NaraRuntime);
    expect(await getState()).toEqual({ tag: 'second' });
    expect(await api.listRunners()).toEqual({ runners: [{ deviceId: 'second' }] });
    expect(await listRunners()).toEqual({ runners: [{ deviceId: 'second' }] });
    expect(await renameRunner('dev-2', 'Beta')).toEqual({ deviceId: 'second:dev-2', name: 'Beta' });
    expect(await getCloudAuthContext({ forceRefresh: true })).toEqual({
      token: 'tok-second:refresh',
      region: 'global',
      accountScope: 'global:second',
    });
    expect(await logout()).toEqual({ ok: true });
    expect(second.logout).toHaveBeenCalledTimes(1);
    expect(first.logout).toHaveBeenCalledTimes(1);
  });
});

describe('parseDemoScenario', () => {
  it('parses ?demo query scenarios and ignores falsy values', () => {
    expect(parseDemoScenario('')).toBeNull();
    expect(parseDemoScenario('?demo=0')).toBeNull();
    expect(parseDemoScenario('?demo=false')).toBeNull();
    expect(parseDemoScenario('?demo=off')).toBeNull();
    expect(parseDemoScenario('?demo=1')).toBe('default');
    expect(parseDemoScenario('?demo=yes')).toBe('default');
    expect(parseDemoScenario('?demo=empty')).toBe('empty');
    expect(parseDemoScenario('?demo=offline')).toBe('offline');
    expect(parseDemoScenario('?demo=login')).toBe('login');
    expect(parseDemoScenario('?demo=legacy')).toBe('legacy');
  });
});

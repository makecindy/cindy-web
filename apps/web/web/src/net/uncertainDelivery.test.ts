import { describe, expect, it, vi } from 'vitest';
import { installHostEndpoints, type EndpointClient, type EndpointHost, type EndpointTimeoutTable, type HostEndpointMap } from './endpoints';
import { RUNNER_INVOKE_RPC_TIMEOUT_MS } from './runtime/constants';
import { isUncertainDeliveryError as isTabHubUncertainDeliveryError } from './tabSyncHub';
import { isAnswerLost, isUncertainDeliveryError } from './uncertainDelivery';

describe('uncertainDelivery', () => {
  it('shares one canonical isUncertainDeliveryError implementation with tabSyncHub', () => {
    expect(isTabHubUncertainDeliveryError).toBe(isUncertainDeliveryError);
  });

  it('gives explicit deviceAnswered, uncertainDelivery, and inFlight flags precedence', () => {
    expect(isUncertainDeliveryError(Object.assign(new Error('timed out'), { deviceAnswered: true, inFlight: true }))).toBe(false);
    expect(isUncertainDeliveryError(Object.assign(new Error('timed out'), { code: 'INVOKE_TIMEOUT', deviceAnswered: true }))).toBe(false);
    expect(isUncertainDeliveryError(Object.assign(new Error('timed out'), { code: 'INVOKE_TIMEOUT', uncertainDelivery: false, inFlight: true }))).toBe(false);
    expect(isUncertainDeliveryError(Object.assign(new Error('fail'), { code: 'UNKNOWN', uncertainDelivery: true, inFlight: false }))).toBe(true);
    expect(isUncertainDeliveryError(Object.assign(new Error('timed out'), { code: 'INVOKE_TIMEOUT', inFlight: false }))).toBe(false);
    expect(isUncertainDeliveryError({ code: 'PEER_RESET', inFlight: true })).toBe(true);
    expect(isUncertainDeliveryError({ code: 'PEER_RESET', inFlight: false })).toBe(false);
  });

  it('keeps control-link-open timeout non-uncertain while preserving bare invoke and timeout codes', () => {
    expect(
      isUncertainDeliveryError(Object.assign(new Error('Control link open timed out'), { code: 'INVOKE_TIMEOUT' })),
    ).toBe(false);
    expect(isUncertainDeliveryError(Object.assign(new Error('late'), { code: 'INVOKE_TIMEOUT' }))).toBe(true);
    expect(isUncertainDeliveryError(Object.assign(new Error('late'), { code: 'TIMEOUT' }))).toBe(true);
    expect(isUncertainDeliveryError(Object.assign(new Error('late'), { code: 'RPC_TIMEOUT' }))).toBe(true);
    expect(isUncertainDeliveryError(Object.assign(new Error('late'), { code: 'LEADER_CHANGED' }))).toBe(true);
  });

  it('handles non-Error throws consistently and aligns isAnswerLost', () => {
    const cases: Array<[unknown, boolean]> = [
      ['Request timed out', true],
      [{ message: 'Operation timeout' }, true],
      ['offline', false],
      [null, false],
      [undefined, false],
      [Object.assign(new Error('Request timed out'), { code: 'INVOKE_TIMEOUT', inFlight: false }), false],
      [Object.assign(new Error('Request timed out'), { code: 'RPC_TIMEOUT', uncertainDelivery: false }), false],
    ];
    for (const [input, expected] of cases) {
      expect(isUncertainDeliveryError(input)).toBe(expected);
      expect(isAnswerLost(input)).toBe(expected);
    }
  });

  it('configures follower-tab runnerInvoke timeout on Codex reset endpoints', async () => {
    const seen: Array<{ method: string; timeoutMs: number | undefined }> = [];
    const host = {
      runOrProxy: vi.fn(async (method: string, _args: unknown[], _local: () => Promise<unknown>, opts?: { timeoutMs?: number }) => {
        seen.push({ method, timeoutMs: opts?.timeoutMs });
        return null;
      }),
    } as unknown as EndpointHost;
    class Harness {}
    installHostEndpoints(
      Harness.prototype,
      () => host,
      { runnerInvoke: RUNNER_INVOKE_RPC_TIMEOUT_MS } as EndpointTimeoutTable,
    );
    const client = new Harness() as unknown as EndpointClient<HostEndpointMap>;
    await client.readCodexResets('dev-1', 'openai');
    await client.useCodexReset('dev-1', 'openai', 'key-1');
    await client.setCodexResetRules('dev-1', 'openai', 'acct-1', { enabled: true });
    expect(seen).toEqual([
      { method: 'readCodexResets', timeoutMs: RUNNER_INVOKE_RPC_TIMEOUT_MS },
      { method: 'useCodexReset', timeoutMs: RUNNER_INVOKE_RPC_TIMEOUT_MS },
      { method: 'setCodexResetRules', timeoutMs: RUNNER_INVOKE_RPC_TIMEOUT_MS },
    ]);
  });
});

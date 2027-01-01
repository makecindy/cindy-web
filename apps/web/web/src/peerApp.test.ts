import { expect, it } from 'vitest';

import { localizeCodedError } from './codedError';
import { translate } from './i18n';
import { isPeerAppUnavailableError, markClosedApps } from './peerApp';
import {
  getActiveRunnerErrors,
  getActiveSyncErrorCount,
  INITIAL_SYNC_DIAGNOSTICS,
  pushSyncRun,
  type SyncRunRecord,
} from './syncDiagnostics';
import type { RunnerDevice, RunnerSyncError } from './types';

const CLOSED = 'CINDY_UPSTREAM_DISCONNECTED';
const t = ((key, params) => translate('en', key, params)) as Parameters<typeof localizeCodedError>[1];

const runner = (deviceId: string, online = true): RunnerDevice => ({
  deviceId,
  name: deviceId,
  online,
  remoteControlEnabled: true,
  busy: false,
  platform: 'darwin',
  appVersion: '1',
  lastSeenAt: 0,
  transport: 'agent-net',
  path: null,
  rttMs: null,
  linked: true,
  isSelf: false,
});
const failure = (executorId: string, error = CLOSED): RunnerSyncError => ({
  executorId,
  executorName: executorId,
  error,
  errorCode: 'IPC_ERROR',
});
const run = (id: number, patch: Partial<SyncRunRecord>): SyncRunRecord => ({
  id,
  target: 'threads',
  reason: 'test',
  startedAt: id,
  finishedAt: id,
  durationMs: 0,
  outcome: 'ok',
  ...patch,
});
const closedIds = (runners: RunnerDevice[], errors: readonly RunnerSyncError[]) =>
  markClosedApps(runners, errors)
    .filter((entry) => entry.appNotRunning)
    .map((entry) => entry.deviceId);

it.each([
  [CLOSED, true],
  [Object.assign(new Error(CLOSED), { code: 'IPC_ERROR' }), true],
  [Object.assign(new Error('CINDY_APP_UPGRADING'), { code: 'IPC_ERROR' }), true],
  [`Error invoking remote method 'x': Error: ${CLOSED}`, true],
  [`[REMOTE_AGENT_UNAVAILABLE] ${CLOSED}`, false],
  [`Cannot open ${CLOSED}.txt`, false],
  [new Error('Device busy'), false],
])('tells a closed app apart: %s', (error, expected) => {
  expect(isPeerAppUnavailableError(error)).toBe(expected);
});

it('says which computer needs the app opened instead of showing the code', () => {
  expect(localizeCodedError(`[IPC_ERROR] ${CLOSED}`, t)).toBe(t('thread.error.appNotRunning'));
  expect(localizeCodedError(`[REMOTE_AGENT_UNAVAILABLE] ${CLOSED}`, t)).toBe(
    t('thread.error.agentAppNotRunning'),
  );
  expect(localizeCodedError(`Cannot open ${CLOSED}.txt`, t)).toBe(`Cannot open ${CLOSED}.txt`);
});

it('keeps closed peers visible on devices without masking other sync warnings', () => {
  const closed = failure('a', `[IPC_ERROR] ${CLOSED}`);
  const state = pushSyncRun(INITIAL_SYNC_DIAGNOSTICS, run(1, { unhealthyRunners: [closed] }));
  expect(closedIds([runner('a')], state.lastRunnerErrors)).toEqual(['a']);
  expect(getActiveSyncErrorCount(state)).toBe(0);

  const timeout = failure('b', 'timeout');
  const agent = failure('c', `[REMOTE_AGENT_UNAVAILABLE] ${CLOSED}`);
  const mixed = pushSyncRun(state, run(2, { unhealthyRunners: [closed, timeout, agent] }));
  expect(getActiveRunnerErrors(mixed)).toEqual([timeout, agent]);
  expect(getActiveSyncErrorCount(mixed)).toBe(2);
});

it('marks only online computers whose app is closed', () => {
  const runners = [runner('a'), runner('b'), runner('c', false)];
  expect(closedIds(runners, [failure('a'), failure('b', 'timeout'), failure('c')])).toEqual(['a']);
  expect(markClosedApps(runners, [failure('b', 'timeout')])).toBe(runners);
  expect(closedIds(runners, [failure('a', `[REMOTE_AGENT_UNAVAILABLE] ${CLOSED}`)])).toEqual([]);
});

it('keeps the mark through an undecided sync and drops it once the computer answers', () => {
  const runners = [runner('a'), runner('b')];
  let state = pushSyncRun(
    INITIAL_SYNC_DIAGNOSTICS,
    run(1, { outcome: 'degraded', unhealthyRunners: [failure('a'), failure('b')] }),
  );
  expect(closedIds(runners, state.lastRunnerErrors)).toEqual(['a', 'b']);
  state = pushSyncRun(state, run(2, { outcome: 'stale-dropped' }));
  expect(closedIds(runners, state.lastRunnerErrors)).toEqual(['a', 'b']);
  state = pushSyncRun(
    state,
    run(3, { outcome: 'interrupted', unhealthyRunners: [], interruptedRunnerIds: ['a'] }),
  );
  expect(closedIds(runners, state.lastRunnerErrors)).toEqual(['a']);
  state = pushSyncRun(state, run(4, { unhealthyRunners: [] }));
  expect(closedIds(runners, state.lastRunnerErrors)).toEqual([]);
});

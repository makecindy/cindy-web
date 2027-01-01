import { describe, expect, it } from 'vitest';
import { attentionKind } from './homeDesk';
import { awaitsAnswer, patchEndsInterruptedQuestion, threadNeedsYou } from './interruptedQuestion';
import { createThreadAggregatorContext } from './net/threadAggregator/state';
import { indexActiveSessions, reconcileRunnerThreads } from './net/threadAggregator/runnerProjection';
import { applyRemotePush } from './net/threadAggregator/remotePush';
import { decodeRemotePush } from './net/remoteEvents';
import { parseHostProjectAliases } from './net/projectNaming';
import { attachOrcaWorkers, teamNeedsYou } from './orca';
import type { RunnerDevice, UnifiedThread } from './types';

const ASKED_AT = 5_000;
const runner = { deviceId: 'dev-a', name: 'Studio', online: true, platform: 'darwin' } as RunnerDevice;

function project(row: Record<string, unknown>) {
  const ctx = createThreadAggregatorContext(
    {
      listDevices: async () => [runner],
      ensureLink: async () => undefined,
      subscribe: async () => undefined,
      invoke: async () => undefined,
    },
    () => 10_000,
  );
  const read = (sessionRow: Record<string, unknown>) => reconcileRunnerThreads(ctx, {
    runner,
    status: 'active',
    syncKey: 'dev-a::active',
    sessionRows: [{ id: 'task', title: 'Task', workingDir: '/work/app', createdAt: 1_000, updatedAt: 6_000, ...sessionRow }],
    rawSessionCount: 1,
    activeBySession: indexActiveSessions([]),
    parsedAliases: parseHostProjectAliases({ platform: 'darwin', aliases: [] }),
    persistentDirs: [],
    botIdBySession: new Map(),
    fetchedBuddyRows: false,
    myRunnerSyncSeq: 1,
    effectiveLimit: 50,
    hasWiderConcurrentRead: false,
    patchSeqBeforeFetch: 0,
    activitySeqBeforeFetch: 0,
    hadPriorInFlightSync: false,
    reconcileNow: 10_000,
    isSoleRunnerSync: true,
  });
  read(row);
  return { ctx, read, thread: () => ctx.cache.get('dev-a::task')! };
}

const waitingRow = {
  activeTurnStartedAt: ASKED_AT,
  interruptedTurnStartedAt: ASKED_AT,
  interruptedAwaitingAnswerAt: ASKED_AT,
};

describe('a question cut off by the app exiting', () => {
  it('needs you until the host says otherwise', () => {
    const thread = project(waitingRow).thread();
    expect(thread.interruptedAwaitingAnswerAt).toBe(ASKED_AT);
    expect(thread.needsYou).toBe(false);
    expect(threadNeedsYou(thread)).toBe(true);
    expect(teamNeedsYou(thread)).toBe(true);
    expect(attentionKind(thread)).toBe('awaiting');
    expect(teamNeedsYou({ ...thread, interruptedAwaitingAnswerAt: null, orcaWorkers: [thread] })).toBe(true);
  });

  it('stays out of the way for other or older interruptions', () => {
    for (const row of [
      { ...waitingRow, interruptedAwaitingAnswerAt: undefined },
      { ...waitingRow, interruptedAwaitingAnswerAt: ASKED_AT - 1 },
      { ...waitingRow, lastTurnEndedAt: ASKED_AT + 1 },
    ]) {
      expect(threadNeedsYou(project(row).thread())).toBe(false);
    }
  });

  it('ends when a push reports a new turn, an end or a cleared interruption', () => {
    for (const patch of [
      { activeTurnStartedAt: ASKED_AT + 1_000 },
      { lastTurnEndedAt: ASKED_AT + 1_000 },
      { interruptedTurnStartedAt: null },
    ]) {
      const { ctx, thread } = project(waitingRow);
      applyRemotePush(ctx, decodeRemotePush('dev-a', 'local-db:sessions:patched', { sessionId: 'task', patch }));
      expect(awaitsAnswer(thread())).toBe(false);
      expect(thread().interruptedAwaitingAnswerAt).toBeUndefined();
    }
  });

  it('ends when the conversation is cleared, however the time is written', () => {
    const startedAt = Date.parse('2026-12-01T10:00:00Z');
    const thread = { interruptedAwaitingAnswerAt: startedAt };
    for (const clearedAt of [startedAt + 1_000, startedAt / 1_000 + 1, '2026-12-01T10:00:01Z']) {
      expect(patchEndsInterruptedQuestion(thread, { clearedAt })).toBe(true);
    }
    expect(patchEndsInterruptedQuestion(thread, { clearedAt: startedAt - 1_000 })).toBe(false);
    expect(patchEndsInterruptedQuestion(thread, { clearedAt: null })).toBe(false);
  });

  it('stays ended when a list read before the clear arrives after it', () => {
    const startedAt = Date.parse('2026-12-01T10:00:00Z');
    const row = {
      activeTurnStartedAt: startedAt,
      interruptedTurnStartedAt: startedAt,
      interruptedAwaitingAnswerAt: startedAt,
    };
    const { ctx, read, thread } = project(row);
    expect(awaitsAnswer(thread())).toBe(true);
    applyRemotePush(
      ctx,
      decodeRemotePush('dev-a', 'local-db:sessions:patched', {
        sessionId: 'task',
        patch: { clearedAt: '2026-12-01T10:05:00Z' },
      }),
    );
    read(row);
    expect(awaitsAnswer(thread())).toBe(false);
    expect(awaitsAnswer(project({ ...row, clearedAt: startedAt / 1_000 + 60 }).thread())).toBe(false);
  });

  it('counts for a Lead while its Workers go on', () => {
    const lead = project(waitingRow).thread();
    const team = attachOrcaWorkers(lead, [{ ...lead, id: 'dev-a::w', interruptedAwaitingAnswerAt: null, running: true }]);
    expect(team.running).toBe(true);
    expect(teamNeedsYou(team)).toBe(true);
  });

  it('survives an unrelated or repeated push', () => {
    const thread = { interruptedAwaitingAnswerAt: ASKED_AT };
    expect(patchEndsInterruptedQuestion(thread, { title: 'New' })).toBe(false);
    expect(patchEndsInterruptedQuestion(thread, { interruptedTurnStartedAt: ASKED_AT })).toBe(false);
    expect(patchEndsInterruptedQuestion(thread, { lastTurnEndedAt: ASKED_AT - 1 })).toBe(false);
  });

  it('does not count while the task runs, continues by itself or is archived', () => {
    const base = {
      status: 'active',
      running: false,
      interruptedTurnStartedAt: ASKED_AT,
      interruptedAwaitingAnswerAt: ASKED_AT,
    } as UnifiedThread;
    expect(awaitsAnswer(base)).toBe(true);
    expect(awaitsAnswer({ ...base, running: true })).toBe(false);
    expect(awaitsAnswer({ ...base, autoContinuePending: true })).toBe(false);
    expect(awaitsAnswer({ ...base, status: 'archived' })).toBe(false);
  });
});

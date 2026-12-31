import type { UnifiedThread } from '../types';
import type { DemoThreadRecord } from './demoSeed';

const MINUTE = 60_000;

/** One task cut off by the app exiting, and one that ended with a saved error. */
export function buildDemoTailNoticeRecords(now: number, executorOnline: boolean): DemoThreadRecord[] {
  const thread = (sessionId: string, title: string, preview: string, updatedAt: number): UnifiedThread => ({
    id: `runner-studio::${sessionId}`,
    sessionId,
    executorId: 'runner-studio',
    executorName: 'MacBook Pro · Studio',
    executorOnline,
    title,
    preview,
    workingDir: '/workspace/cindy',
    projectDir: '/workspace/cindy',
    projectName: 'cindy',
    agentKind: 'codex',
    model: 'gpt-6.2-astra',
    providerId: 'openai',
    effort: 'high',
    fastMode: false,
    status: 'active',
    pinned: false,
    running: false,
    needsYou: false,
    waitingOn: 'none',
    pendingInteractionCount: 0,
    createdAt: updatedAt - 10 * MINUTE,
    updatedAt,
  });
  const interruptedAt = now - 42 * MINUTE;
  const failedAt = now - 55 * MINUTE;
  return [
    {
      thread: thread(
        'sess-tail-interrupted',
        'Migrate the settings store',
        'Moving the reducers over now.',
        interruptedAt + MINUTE,
      ),
      turn: {
        activeTurnStartedAt: interruptedAt,
        interruptedTurnStartedAt: interruptedAt,
        lastTurnEndedAt: interruptedAt - 5 * MINUTE,
      },
      inTurn: false,
      pendingInteractions: [],
      inputProjection: { pendingQueue: [], turnInProgress: false, error: null },
      messages: [
        {
          id: 'm-tail-int-1',
          clientId: 'm-tail-int-1',
          role: 'user',
          content: 'Migrate the settings store to the new reducer API.',
          createdAt: interruptedAt,
        },
        {
          id: 'm-tail-int-2',
          clientId: 'm-tail-int-2',
          role: 'assistant',
          content: 'The types are in place. Moving the reducers over now.',
          createdAt: interruptedAt + MINUTE,
        },
      ],
    },
    {
      thread: thread(
        'sess-tail-error',
        'Update the changelog',
        'Reading the merged pull requests.',
        failedAt + MINUTE,
      ),
      turn: {
        activeTurnStartedAt: failedAt,
        interruptedTurnStartedAt: null,
        lastTurnEndedAt: failedAt + MINUTE,
      },
      inTurn: false,
      pendingInteractions: [],
      inputProjection: { pendingQueue: [], turnInProgress: false, error: null },
      messages: [
        {
          id: 'm-tail-err-1',
          clientId: 'm-tail-err-1',
          role: 'user',
          content: 'Update the changelog for this week.',
          createdAt: failedAt,
        },
        {
          id: 'm-tail-err-2',
          clientId: 'm-tail-err-2',
          role: 'assistant',
          content: 'Reading the merged pull requests.',
          createdAt: failedAt + 20_000,
        },
        {
          id: 'm-tail-err-3',
          clientId: 'm-tail-err-3',
          role: 'error',
          content: { message: 'API Error: 503 Service Unavailable', reason: 'upstream-server-error' },
          createdAt: failedAt + MINUTE,
        },
      ],
    },
  ];
}

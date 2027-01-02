import {
  TURN_OUTCOME_UNKNOWN_MESSAGE,
  TURN_OUTCOME_UNKNOWN_REASON,
} from '@cindy/maker-shared/error-redaction';
import type { UnifiedThread } from '../types';
import type { DemoThreadRecord } from './demoSeed';

const MINUTE = 60_000;

/** A task cut off by the app exiting, one that ended with a saved error, one whose last message may already have run, and one whose history cannot be read. */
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
  const unknownAt = now - 62 * MINUTE;
  const unreadableAt = now - 70 * MINUTE;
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
    {
      thread: thread(
        'sess-tail-unknown',
        'Tag the release',
        'Tag 2.4 from the attached notes.',
        unknownAt + MINUTE,
      ),
      turn: {
        activeTurnStartedAt: unknownAt,
        interruptedTurnStartedAt: null,
        lastTurnEndedAt: unknownAt + MINUTE,
      },
      inTurn: false,
      pendingInteractions: [],
      inputProjection: { pendingQueue: [], turnInProgress: false, error: null },
      messages: [
        {
          id: 'm-tail-unknown-1',
          clientId: 'm-tail-unknown-1',
          role: 'user',
          content: {
            text: 'Tag 2.4 from the attached notes.',
            files: [{ name: 'notes.md', path: '/workspace/cindy/notes.md', mimeType: 'text/markdown' }],
          },
          createdAt: unknownAt,
        },
        {
          id: 'm-tail-unknown-2',
          clientId: 'm-tail-unknown-2',
          role: 'error',
          content: { message: TURN_OUTCOME_UNKNOWN_MESSAGE, reason: TURN_OUTCOME_UNKNOWN_REASON },
          createdAt: unknownAt + MINUTE,
        },
      ],
    },
    {
      thread: thread(
        'sess-tail-unreadable',
        'Tune the retry policy',
        'The first two cases are covered.',
        unreadableAt + MINUTE,
      ),
      turn: {
        activeTurnStartedAt: unreadableAt,
        interruptedTurnStartedAt: null,
        lastTurnEndedAt: unreadableAt + MINUTE,
      },
      inTurn: false,
      pendingInteractions: [],
      inputProjection: { pendingQueue: [], turnInProgress: false, error: null },
      messages: [
        {
          id: 'm-tail-unread-1',
          clientId: 'm-tail-unread-1',
          role: 'user',
          content: 'Cover the retry policy with tests.',
          createdAt: unreadableAt - 5 * MINUTE,
        },
        {
          id: 'm-tail-unread-2',
          clientId: 'm-tail-unread-2',
          role: 'assistant',
          content: 'The first two cases are covered.',
          createdAt: unreadableAt - 4 * MINUTE,
        },
        {
          id: 'm-tail-unread-3',
          clientId: 'm-tail-unread-3',
          role: 'user',
          content: 'Now add the timeout case.',
          createdAt: unreadableAt,
        },
        {
          id: 'm-tail-unread-4',
          clientId: 'm-tail-unread-4',
          role: 'error',
          content: {
            message:
              'Encrypted content could not be decrypted or parsed. code=invalid_encrypted_content',
          },
          createdAt: unreadableAt + MINUTE,
        },
      ],
    },
  ];
}

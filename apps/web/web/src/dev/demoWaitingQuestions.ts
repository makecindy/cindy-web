import type { RawMessage, UnifiedThread } from '../types';
import type { DemoThreadRecord } from './demoSeed';

const MINUTE = 60_000;

export function buildDemoWaitingQuestionRecords(now: number, executorOnline: boolean): DemoThreadRecord[] {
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
    agentKind: 'claude-code',
    model: 'claude-opus-5-6',
    providerId: 'anthropic',
    effort: 'medium',
    fastMode: false,
    status: 'active',
    pinned: false,
    running: false,
    needsYou: false,
    waitingOn: 'none',
    pendingInteractionCount: 0,
    createdAt: updatedAt - 100 * MINUTE,
    updatedAt,
  });
  const askedAt = now - 48 * MINUTE;
  const longStart = now - 150 * MINUTE;
  const questions = [
    {
      question: 'Which audit log format should the export use?',
      options: [
        { label: 'JSON Lines', description: 'One event per line, easy to stream' },
        { label: 'CSV', description: 'Opens in a spreadsheet' },
      ],
    },
  ];
  return [
    {
      thread: {
        ...thread('sess-question-cut-off', 'Choose the cache region', 'Which region should go first?', askedAt),
        interruptedTurnStartedAt: askedAt,
        interruptedAwaitingAnswerAt: askedAt,
      },
      turn: {
        activeTurnStartedAt: askedAt,
        interruptedTurnStartedAt: askedAt,
        lastTurnEndedAt: askedAt - 5 * MINUTE,
      },
      inTurn: false,
      pendingInteractions: [],
      inputProjection: { pendingQueue: [], turnInProgress: false, error: null },
      messages: [
        { id: 'm-cut-1', clientId: 'm-cut-1', role: 'user', content: 'Roll out the cache by region.', createdAt: askedAt },
        {
          id: 'm-cut-2',
          clientId: 'm-cut-2',
          role: 'ask_user',
          content: JSON.stringify({
            requestId: 'req-cut-1',
            status: 'expired',
            questions: [
              { question: 'Which region should go first?', options: [{ label: 'Europe' }, { label: 'Asia' }] },
            ],
          }),
          createdAt: askedAt + 20_000,
        },
      ],
    },
    {
      thread: {
        ...thread('sess-question-far-back', 'Export the audit log', 'Checked the last batch.', now - 65 * MINUTE),
        needsYou: true,
        waitingOn: 'user',
        pendingInteractionCount: 1,
      },
      inTurn: false,
      pendingInteractions: [
        {
          persistId: 'm-far-ask',
          request: { requestId: 'req-far-1', kind: 'ask_user_question', delivery: 'async', questions },
        },
      ],
      inputProjection: { pendingQueue: [], turnInProgress: false, error: null },
      messages: [
        { id: 'm-far-1', clientId: 'm-far-1', role: 'user', content: 'Export the audit log every night.', createdAt: longStart },
        {
          id: 'm-far-2',
          clientId: 'm-far-2',
          role: 'assistant',
          content: 'The log can leave as JSON Lines or CSV. I will prepare both until you choose.',
          createdAt: longStart + 10_000,
        },
        {
          id: 'm-far-ask',
          clientId: 'm-far-ask',
          role: 'ask_user',
          content: JSON.stringify({ requestId: 'req-far-1', status: 'pending', questions }),
          createdAt: longStart + 20_000,
        },
        ...Array.from({ length: 100 }, (_, index): RawMessage => ({
          id: `m-far-step-${index}`,
          clientId: `m-far-step-${index}`,
          role: index % 2 ? 'assistant' : 'user',
          content: index % 2 ? `Checked batch ${(index + 1) / 2}.` : `Check batch ${index / 2 + 1}.`,
          createdAt: longStart + MINUTE + index * 45_000,
        })),
      ],
    },
  ];
}

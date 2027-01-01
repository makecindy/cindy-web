import type { DemoThreadRecord } from './demoSeed';

const SUGGESTIONS: Readonly<Record<string, string>> = {
  'sess-weekly-notes': 'Add the open risks and send it to the team',
  'sess-docs-old':
    'Check every link on the page again, fix the ones that moved, and list the ones without a replacement',
  'sess-buddy-clara-main': 'Show me the dark variant too',
};

/** Tasks that finished before the page was opened, so that opening them shows a suggestion. */
export function finishDemoTurns(records: Iterable<DemoThreadRecord>): void {
  for (const rec of records) {
    if (!SUGGESTIONS[rec.thread.sessionId] || rec.inTurn) continue;
    rec.turn ??= {
      activeTurnStartedAt: rec.thread.updatedAt - 60_000,
      interruptedTurnStartedAt: null,
      lastTurnEndedAt: rec.thread.updatedAt,
    };
  }
}

export async function suggestDemoInput(
  rec: DemoThreadRecord | undefined,
  request: { completionRevision?: number } | undefined,
): Promise<{ prompt: string | null }> {
  await new Promise((resolve) => setTimeout(resolve, 400));
  if (!rec || rec.inTurn || rec.turn?.lastTurnEndedAt !== request?.completionRevision) {
    return { prompt: null };
  }
  return { prompt: SUGGESTIONS[rec.thread.sessionId] ?? 'Run the tests and open a pull request' };
}

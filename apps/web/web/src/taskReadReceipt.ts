import { api } from './api';
import { mapWithConcurrency } from './net/deviceConfig/parsers';
import type { ClearThreadAttentionResult } from './net/runtimeContract';
import { parseThreadKey } from './threadKey';

const MAX_CONCURRENT_RUN_READS = 4;

/** Clears a task's unread mark, then marks the automation runs the reader saw in it read. */
export async function sendTaskReadReceipt(
  threadId: string,
  seenRunIds: readonly string[],
  isCurrentAccount: () => boolean,
  stillViewing?: () => boolean,
  expectedCompletionToken?: string | null,
): Promise<{ result: ClearThreadAttentionResult; runsFailed: boolean }> {
  const result = await api.clearThreadAttention(threadId, stillViewing, expectedCompletionToken);
  const executorId = parseThreadKey(threadId)?.executorId;
  let runsFailed = false;
  // Computers answer a guarded clear with nothing, so 'unconfirmed' is the usual outcome, not a refusal.
  if (!executorId || result === 'stale-token') return { result, runsFailed };
  let supported = true;
  await mapWithConcurrency(
    seenRunIds,
    MAX_CONCURRENT_RUN_READS,
    async (runId) => {
      try {
        if (!(await api.markScheduleRunRead(executorId, runId))) supported = false;
      } catch {
        runsFailed = true;
      }
    },
    () => supported && !runsFailed && isCurrentAccount(),
  );
  return { result, runsFailed };
}

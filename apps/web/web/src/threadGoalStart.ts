import type { api } from './api';
import { translateRuntime } from './i18n/runtimeBridge';
import type { OutboxEntry } from './outbox';
import { goalEdit, type GoalLimit } from './sessionControl';

type GoalClient = Pick<
  typeof api,
  'getThreadGoal' | 'setThreadGoal' | 'updateThreadGoal' | 'nameGoalTask'
>;

/** A goal has no client id to recognise it by, so an earlier attempt is found by asking the host. */
export async function startThreadGoalOnce(
  client: GoalClient,
  threadId: string,
  { objective, limit, agentKind }: { objective: string; limit: GoalLimit; agentKind?: string | null },
  assertWanted: () => void,
): Promise<void> {
  const { supported, goal } = await client.getThreadGoal(threadId);
  if (!supported) throw new Error(translateRuntime('goal.errOutdated'));
  assertWanted();
  if (goal) {
    const edit = goalEdit(goal, objective, limit);
    if (edit) await client.updateThreadGoal(threadId, edit);
  } else {
    await client.setThreadGoal(threadId, objective, limit.maxTurns);
  }
  void client.nameGoalTask(threadId, objective, agentKind ?? null).catch(() => undefined);
}

/** Whether the goal had not reached the task yet. */
export async function withdrawThreadGoal(
  client: Pick<GoalClient, 'getThreadGoal'>,
  threadId: string,
  { text, goal: limit }: Pick<OutboxEntry, 'text' | 'goal'>,
): Promise<boolean> {
  const { goal } = await client.getThreadGoal(threadId);
  return !goal || ![text, ...(limit?.replaces ?? [])].includes(goal.objective);
}

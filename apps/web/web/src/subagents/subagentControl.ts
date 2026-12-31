import type { SubagentControlAction } from '@cindy/maker-shared/subagent-workspace';
import { registerAccountCacheReset } from '../accountCacheReset';
import { api } from '../api';
import { isDeviceMissingChannelError, readHostErrorCode } from '../net/channelErrors';
import { isAnswerLost } from '../net/uncertainDelivery';
import type { SubagentChildRun, SubagentRunDetail } from './subagentModel';

export type SubagentMessageAction = Exclude<SubagentControlAction, 'stop'>;

export interface SubagentControlFailure {
  action: SubagentControlAction;
  kind: 'unsupported' | 'unconfirmed' | 'changed' | 'elsewhere' | 'failed';
  /** What the computer said, if it did. */
  reason: string | null;
}

/** A message that may have arrived. It is only sent again when the user says so. */
export interface UnconfirmedMessage {
  action: SubagentMessageAction;
  message: string;
  childId: string | undefined;
}

export interface SubagentControlState {
  text: string;
  /** The one subagent of the run that is meant; null for all of them. */
  childId: string | null;
  busy: SubagentControlAction | null;
  failure: SubagentControlFailure | null;
  unconfirmed: readonly UnconfirmedMessage[];
}

export interface SubagentActions {
  send: SubagentMessageAction | null;
  steer: boolean;
  stop: boolean;
}

const IDLE: SubagentControlState = {
  text: '',
  childId: null,
  busy: null,
  failure: null,
  unconfirmed: [],
};

/** Outlives the pane, so that a tab change loses neither the text nor the state of a request. */
const states = new Map<string, SubagentControlState>();
const listeners = new Set<() => void>();
let epoch = 0;

const keyOf = (threadId: string, runId: string) => JSON.stringify([threadId, runId]);

function update(key: string, patch: Partial<SubagentControlState>): void {
  states.set(key, { ...(states.get(key) ?? IDLE), ...patch });
  for (const listener of [...listeners]) listener();
}

export function clearSubagentControls(): void {
  epoch += 1;
  states.clear();
  for (const listener of [...listeners]) listener();
}

registerAccountCacheReset(clearSubagentControls);

export function subscribeSubagentControls(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function readSubagentControl(threadId: string, runId: string): SubagentControlState {
  return states.get(keyOf(threadId, runId)) ?? IDLE;
}

export function editSubagentMessage(
  threadId: string,
  runId: string,
  patch: Partial<Pick<SubagentControlState, 'text' | 'childId'>>,
): void {
  if (readSubagentControl(threadId, runId).busy) return;
  update(keyOf(threadId, runId), { ...patch, failure: null });
}

/** Undefined when the subagent that was picked is no longer part of the run. */
export function subagentTarget(
  run: SubagentRunDetail,
  childId: string | null,
): SubagentChildRun | null | undefined {
  const children = run.children ?? [];
  if (childId === null) return children.length === 1 ? children[0] : null;
  return children.find(({ id, identityAliases }) => id === childId || identityAliases?.includes(childId));
}

export function subagentActions(
  run: SubagentRunDetail,
  target: SubagentChildRun | null | undefined,
  parentIsPi: boolean,
): SubagentActions {
  if (run.provider !== 'pi' || target === undefined) return { send: null, steer: false, stop: false };
  const { resume, steer, stop } = run.capabilities;
  if (run.status !== 'running') {
    return { send: resume && parentIsPi ? 'resume' : null, steer: false, stop: false };
  }
  const targets = target ? [target] : (run.children ?? []);
  const working = targets.filter(({ status }) => status === 'running' || status === 'queued');
  // A running run counts for all of them: what it says of each one may be older.
  const active = !target || working.length > 0;
  const resultReady =
    working.length > 0 && working.every((child) => child.resultReady ?? Boolean(child.output));
  return {
    send: steer && active ? 'follow_up' : null,
    steer: steer && active && !resultReady,
    stop: stop && active,
  };
}

function wentTo(sent: UnconfirmedMessage, target: SubagentChildRun | null | undefined): boolean {
  return target
    ? target.id === sent.childId || target.identityAliases?.includes(sent.childId ?? '') === true
    : sent.childId === undefined;
}

export interface PossibleRepeat {
  /** What sending it once more does; null when nothing can be sent now. */
  action: SubagentMessageAction | null;
  /** The very same request, rather than another action or other recipients. */
  same: boolean;
}

/** Set when what is typed may already be with someone it would go to. */
export function possibleRepeat(
  { unconfirmed, text }: SubagentControlState,
  target: SubagentChildRun | null | undefined,
  actions: SubagentActions,
): PossibleRepeat | null {
  const reached = unconfirmed.filter(
    (sent) =>
      sent.message === text.trim() && (!target || sent.childId === undefined || wentTo(sent, target)),
  );
  if (reached.length === 0) return null;
  const action = reached.find((sent) => wentTo(sent, target))?.action;
  const possible = action === 'steer' ? actions.steer : actions.send === action;
  return action && possible ? { action, same: true } : { action: actions.send, same: false };
}

function readFailure(action: SubagentControlAction, error: unknown): SubagentControlFailure {
  if (isAnswerLost(error)) return { action, kind: 'unconfirmed', reason: null };
  if (isDeviceMissingChannelError(error)) return { action, kind: 'unsupported', reason: null };
  const code = readHostErrorCode(error);
  const said = error instanceof Error ? error.message : '';
  if (code === 'PRECONDITION_FAILED' && said.includes('another running Cindy instance')) {
    return { action, kind: 'elsewhere', reason: null };
  }
  if (code === 'NOT_FOUND' || code === 'UNSUPPORTED_CAPABILITY') {
    return { action, kind: 'changed', reason: null };
  }
  const answered = (error as { deviceAnswered?: unknown } | null)?.deviceAnswered === true;
  return { action, kind: 'failed', reason: answered ? said : null };
}

export async function controlSubagent(
  threadId: string,
  run: SubagentRunDetail,
  action: SubagentControlAction,
  target: SubagentChildRun | null | undefined,
): Promise<void> {
  const childId = target?.id;
  const key = keyOf(threadId, run.id);
  const state = states.get(key) ?? IDLE;
  const message = state.text.trim();
  if (state.busy || (action !== 'stop' && !message)) return;
  const startedIn = epoch;
  update(key, { busy: action, failure: null });
  const others = state.unconfirmed.filter(
    (sent) => sent.message !== message || !wentTo(sent, target),
  );
  const settle = (patch: Partial<SubagentControlState>) => {
    if (epoch === startedIn) update(key, { busy: null, ...patch });
  };
  try {
    const accepted = await api.controlSubagent(threadId, {
      taskId: run.parentToolUseId ?? run.logicalAgentId,
      action,
      ...(action === 'stop' ? {} : { message }),
      ...(childId ? { childId } : {}),
    });
    if (accepted) settle(action === 'stop' ? {} : { text: '', unconfirmed: others });
    // The computer waits only briefly for the subagent, which may still act on the request later.
    else if (action === 'stop') settle({ failure: { action, kind: 'unconfirmed', reason: null } });
    else settle({ unconfirmed: [...others, { action, message, childId }] });
  } catch (error) {
    const failure = readFailure(action, error);
    if (failure.kind === 'unconfirmed' && action !== 'stop') {
      settle({ unconfirmed: [...others, { action, message, childId }] });
    } else settle({ failure });
  }
}

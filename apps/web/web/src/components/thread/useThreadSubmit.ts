import { useEffect, useRef } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { api } from '../../api';
import type { ComposerActionButtonState } from '../../composerState';
import { threadDraftSync } from '../../draftSync';
import { isAuthoritativeSessionNotFoundError } from '../../net/channelErrors';
import { putOutboxEntry, stageLocalAttachment, turnsPlanOff, type OutboxEntry } from '../../outbox';
import { kickOutbox, outboxNotReady, registerOutboxRoute, stopOutboxSend } from '../../outboxRunner';
import { getDraftQuote } from '../../draftQuote';
import { createPendingSend } from '../../pendingSends';
import type { SlashCommandRange } from '../../slashCommands';
import { startThreadGoalOnce, withdrawThreadGoal } from '../../threadGoalStart';
import type { UnifiedThread } from '../../types';
import type { TaskLinksControl } from '../../useTaskLinks';
import type { useComposerAttachments } from '../ComposerAttachments';
import type { useIdempotentSend } from '../useIdempotentSend';
import {
  formatErrorMessage,
  isCancelledByStop,
  type ThreadViewProps,
} from './types';
import type { PlanModeControl } from './usePlanMode';
import type { useThreadDraftBridge } from './useThreadDraftBridge';
import type { useThreadModelSwitchQueue } from './useThreadModelSwitchQueue';
import type { useThreadScrollPagination } from './useThreadScrollPagination';

export interface UseThreadSubmitParams {
  outboxScope: string;
  activeThread: UnifiedThread;
  activeThreadIdRef: MutableRefObject<string>;
  accountScopeRef: MutableRefObject<string>;
  mountedRef: MutableRefObject<boolean>;
  scroll: Pick<
    ReturnType<typeof useThreadScrollPagination>,
    'followSentMessage' | 'scrollToBottom'
  >;
  modelQueue: ReturnType<typeof useThreadModelSwitchQueue>;
  draftBridge: ReturnType<typeof useThreadDraftBridge>;
  actionButton?: ComposerActionButtonState;
  getActionButton?: () => ComposerActionButtonState;
  attachments: ReturnType<typeof useComposerAttachments>;
  pendingSend: ReturnType<typeof useIdempotentSend>;
  plan: Pick<PlanModeControl, 'takeForSend'>;
  taskLinks: Pick<TaskLinksControl, 'prepare'>;
  acceptsInput: boolean;
  creationPending: boolean;
  waitingCount: number;
  isStreaming: boolean;
  aborting: boolean;
  setAborting: Dispatch<SetStateAction<boolean>>;
  setSendError: Dispatch<SetStateAction<string | null>>;
  resolveSendPayload: (
    text: string,
  ) => Promise<{ text: string; slashCommandRanges?: SlashCommandRange[]; cancelled?: boolean }>;
  onSend: ThreadViewProps['onSend'];
  onWithdrawQueuedInput?: ThreadViewProps['onWithdrawQueuedInput'];
  onStopped: (entry: OutboxEntry) => void;
  onAbort: () => Promise<void>;
  beginSendDispatch?: (threadId: string) => void;
  endSendDispatch?: (threadId: string) => void;
}

export function useThreadSubmit(params: UseThreadSubmitParams) {
  const {
    outboxScope,
    activeThread,
    activeThreadIdRef,
    accountScopeRef,
    mountedRef,
    scroll,
    modelQueue,
    draftBridge,
    actionButton,
    getActionButton,
    attachments,
    pendingSend,
    plan,
    taskLinks,
    acceptsInput,
    creationPending,
    waitingCount,
    aborting,
    setAborting,
    setSendError,
    onAbort,
  } = params;
  const {
    switchingModel,
    switchingPermission,
    inFlightModelSwitchThreadsRef,
    queuedModelSwitchesRef,
    hasPendingModelSwitch,
    inFlightPermissionSwitchThreadsRef,
    queuedPermissionSwitchesRef,
  } = modelQueue;
  const threadId = activeThread.id;

  const latestRef = useRef(params);
  latestRef.current = params;

  const sendBlocked = () =>
    switchingModel ||
    switchingPermission ||
    inFlightModelSwitchThreadsRef.current.has(threadId) ||
    queuedModelSwitchesRef.current.has(threadId) ||
    Boolean(hasPendingModelSwitch?.(threadId)) ||
    inFlightPermissionSwitchThreadsRef.current.has(threadId) ||
    queuedPermissionSwitchesRef.current.has(threadId);
  const canDeliver = acceptsInput && !creationPending && !aborting && !sendBlocked();
  const canDeliverRef = useRef<() => boolean>(() => false);
  canDeliverRef.current = () => acceptsInput && !creationPending && !aborting && !sendBlocked();

  const deliver = async (entry: OutboxEntry, stillWanted: () => boolean): Promise<void> => {
    const latest = latestRef.current;
    const targetId = latest.activeThread.id;
    const accountScope = latest.accountScopeRef.current;
    const pendingKey = `${accountScope ?? ''}\u0000${targetId}`;
    const mode = latest.isStreaming ? 'enqueue' : 'send';
    const show = (
      text: string,
      acked: boolean,
      slashCommandRanges?: readonly { start: number; end: number }[],
    ) => {
      const pending = createPendingSend({
        clientId: entry.clientId,
        mode,
        text,
        attachments: entry.attachments,
        slashCommandRanges,
        replyQuote: entry.replyQuote,
        now: entry.createdAt,
      });
      latest.draftBridge.updatePendingSends(pendingKey, (list) => [
        ...list.filter((other) => other.clientId !== entry.clientId),
        ...(pending ? [{ ...pending, acked }] : []),
      ]);
    };
    latest.beginSendDispatch?.(targetId);
    try {
      const resolved = entry.text ? await latest.resolveSendPayload(entry.text) : { text: '' };
      if (
        resolved.cancelled ||
        !stillWanted() ||
        !canDeliverRef.current() ||
        !mountedRef.current ||
        activeThreadIdRef.current !== targetId ||
        accountScopeRef.current !== accountScope
      ) {
        throw outboxNotReady();
      }
      if (resolved.text !== entry.text || resolved.slashCommandRanges) {
        show(resolved.text, false, resolved.slashCommandRanges);
      }
      await latest.onSend(resolved.text, mode, entry.attachments, {
        clientId: entry.clientId,
        ...(resolved.slashCommandRanges ? { slashCommandRanges: resolved.slashCommandRanges } : {}),
        ...(entry.planMode !== undefined ? { planMode: entry.planMode } : {}),
        ...(entry.taskReferences ? { taskReferences: entry.taskReferences } : {}),
        ...(entry.replyQuote ? { replyQuote: entry.replyQuote } : {}),
      });
      if (turnsPlanOff(latest.outboxScope, targetId, entry)) void api.setThreadPlanMode(targetId, false).catch(() => undefined);
      show(resolved.text, true, resolved.slashCommandRanges);
    } catch (err) {
      latest.draftBridge.updatePendingSends(pendingKey, (list) =>
        list.some((other) => other.clientId === entry.clientId)
          ? list.filter((other) => other.clientId !== entry.clientId)
          : list,
      );
      throw err;
    } finally {
      latest.endSendDispatch?.(targetId);
    }
  };
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;

  useEffect(() => {
    if (creationPending) return undefined;
    const isCurrent = () =>
      mountedRef.current &&
      activeThreadIdRef.current === threadId &&
      latestRef.current.outboxScope === outboxScope;
    return registerOutboxRoute(outboxScope, threadId, {
      ready: () => isCurrent() && canDeliverRef.current(),
      send: async (entry, stillWanted) => {
        if (!isCurrent()) throw outboxNotReady();
        if (entry.goal) {
          const { agentKind } = latestRef.current.activeThread;
          await startThreadGoalOnce(
            api,
            threadId,
            { objective: entry.text, limit: entry.goal, agentKind },
            () => {
              if (!isCurrent() || !canDeliverRef.current() || !stillWanted()) throw outboxNotReady();
            },
          );
          return;
        }
        await deliverRef.current(entry, stillWanted);
      },
      withdraw: async (entry) => {
        if (entry.goal) return withdrawThreadGoal(api, threadId, entry);
        const withdraw = latestRef.current.onWithdrawQueuedInput;
        if (!withdraw) return false;
        try {
          return (await withdraw(threadId, entry.clientId)).removed;
        } catch (error) {
          if (isAuthoritativeSessionNotFoundError(error)) return true;
          throw error;
        }
      },
      describeError: formatErrorMessage,
      onStopped: (entry) => {
        if (isCurrent()) latestRef.current.onStopped(entry);
      },
    });
  }, [outboxScope, threadId, creationPending, activeThreadIdRef, mountedRef]);

  useEffect(() => {
    if (waitingCount > 0 && canDeliver) kickOutbox(outboxScope, threadId);
  }, [outboxScope, threadId, waitingCount, canDeliver]);

  const handleSubmit = (): void => {
    const currentActionButton = getActionButton ? getActionButton() : actionButton;
    if (!currentActionButton || currentActionButton.kind !== 'send' || currentActionButton.disabled) {
      return;
    }
    const written = draftBridge.draftRef.current;
    const text = written.trim();
    const items = attachments.items;
    if (!text && items.length === 0) return;
    const accountScope = accountScopeRef.current;
    if (accountScope && threadDraftSync.isImeComposing(accountScope, threadId)) {
      const readyKey = attachments.readyAttachments.map((a) => a.path).join('\u0000');
      if (
        threadDraftSync.commitImeDraftText(accountScope, threadId, written, { onlyIfStaged: true })
      ) {
        pendingSend.invalidate();
      }
      const settled = threadDraftSync.getDraft(accountScope, threadId);
      if (
        settled.text !== written ||
        settled.attachments.map((a) => a.path).join('\u0000') !== readyKey
      ) {
        return;
      }
    }
    const outgoing = attachments.outgoing();
    if (!outgoing) return;
    const planMode = plan.takeForSend();
    const linked = taskLinks.prepare(text);
    const replyQuote = getDraftQuote(accountScope, threadId);
    const saved = putOutboxEntry(
      outboxScope,
      threadId,
      {
        clientId: pendingSend.acquire(),
        state: 'waiting',
        createdAt: Date.now(),
        text: linked.text,
        attachments: outgoing.map(
          ({ file, uploaded, upload }) =>
            uploaded ?? stageLocalAttachment(outboxScope, file!, upload),
        ),
        deviceId: activeThread.executorId,
        reason: '',
        ...(planMode !== undefined ? { planMode } : {}),
        ...(linked.taskReferences ? { taskReferences: linked.taskReferences } : {}),
        ...(replyQuote ? { replyQuote } : {}),
      },
      { files: outgoing.flatMap(({ file, uploaded }) => (uploaded ? [{ file, uploaded }] : [])) },
    );
    if (!saved) return;
    pendingSend.clear();
    setSendError(null);
    scroll.followSentMessage();
    attachments.releaseUploads();
    draftBridge.restoreTopStashedOrClear(threadId, activeThread.executorId, true, {
      scope: accountScope,
    });
    kickOutbox(outboxScope, threadId);
    scroll.scrollToBottom('auto');
  };

  const handleAbort = async () => {
    if (aborting || !activeThread.executorOnline) return;
    stopOutboxSend(outboxScope, threadId);
    setAborting(true);
    setSendError(null);
    try {
      await onAbort();
    } catch (err) {
      if (!isCancelledByStop(err)) {
        setSendError(formatErrorMessage(err));
      }
    } finally {
      setAborting(false);
    }
  };

  return { handleSubmit, handleAbort, canDeliverNow: () => canDeliverRef.current() };
}

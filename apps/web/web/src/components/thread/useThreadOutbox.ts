import { useEffect, useMemo, useRef } from 'react';
import { threadDraftSync } from '../../draftSync';
import {
  awaitsComputerCopy,
  deliveredOutboxEntries,
  dropOutboxFiles,
  failedTimelineRow,
  isLocalAttachment,
  isWithdrawing,
  listOutbox,
  outboxFiles,
  removeOutboxEntries,
  requeueOutboxEntry,
  withLocalPreviews,
  type OutboxEntry,
} from '../../outbox';
import {
  ifConversationIdle,
  kickOutbox,
  readFilesToRestore,
  useOutboxSending,
  withdrawOutboxEntry,
} from '../../outboxRunner';
import { randomUuid } from '../../net/browserCrypto';
import { createPendingSend, type PendingSend } from '../../pendingSends';
import type { ThreadInputProjection, UnifiedThread } from '../../types';
import type { useComposerAttachments } from '../ComposerAttachments';
import type { useQueuedItemEditor } from './useQueuedItemEditor';
import type { useThreadDraftBridge } from './useThreadDraftBridge';

export interface OutboxActions {
  resend: (entry: OutboxEntry) => void;
  edit: (entry: OutboxEntry) => void | Promise<void>;
  discard: (entry: OutboxEntry) => void;
}

export function useThreadOutbox({
  outboxScope,
  activeThread,
  inputProjection,
  historyClientIds,
  startedGoals,
  entries,
  storedPendingSends,
  isStreaming,
  onDelivered,
}: {
  outboxScope: string;
  activeThread: UnifiedThread;
  inputProjection: ThreadInputProjection | null;
  historyClientIds: ReadonlySet<string>;
  startedGoals: ReadonlySet<string>;
  entries: readonly OutboxEntry[];
  storedPendingSends: readonly PendingSend[] | undefined;
  isStreaming: boolean;
  onDelivered?: () => void;
}) {
  const threadId = activeThread.id;
  const sendingKey = useOutboxSending(entries);
  const sending = useMemo(() => new Set(sendingKey.split('\u0000')), [sendingKey]);

  const delivered = useMemo(
    () =>
      deliveredOutboxEntries(
        entries,
        inputProjection,
        historyClientIds,
        (entry) => sending.has(entry.clientId),
      ),
    [entries, inputProjection, historyClientIds, sending],
  );
  useEffect(() => {
    if (delivered.size === 0) return;
    onDelivered?.();
    removeOutboxEntries(outboxScope, threadId, delivered);
    kickOutbox(outboxScope, threadId);
  }, [outboxScope, threadId, delivered, onDelivered]);

  const failedRows = useMemo(
    () =>
      entries
        .filter(
          (entry) =>
            entry.state === 'failed' &&
            !delivered.has(entry.clientId) &&
            !isWithdrawing(entry.clientId) &&
            !awaitsComputerCopy(entry, inputProjection),
        )
        .map((entry) =>
          failedTimelineRow({
            ...entry,
            attachments: withLocalPreviews(outboxScope, entry.attachments),
          }),
        ),
    [outboxScope, entries, delivered, inputProjection],
  );

  const pendingSends = useMemo<readonly PendingSend[]>(() => {
    const stored = storedPendingSends ?? [];
    const waiting = entries.filter(
      (entry) =>
        entry.state === 'waiting' &&
        !delivered.has(entry.clientId) &&
        // The computer stores a goal as its own message before it answers.
        !(entry.goal && sending.has(entry.clientId) && startedGoals.has(entry.text)),
    );
    if (waiting.length === 0) return stored;
    const shown = new Map(stored.map((send) => [send.clientId, send]));
    const waitingIds = new Set(waiting.map((entry) => entry.clientId));
    return [
      ...stored.filter((send) => !waitingIds.has(send.clientId)),
      ...waiting.flatMap((entry) => {
        const inFlight = sending.has(entry.clientId);
        const send =
          shown.get(entry.clientId) ??
          createPendingSend({
            clientId: entry.clientId,
            mode: inFlight && isStreaming ? 'enqueue' : 'send',
            text: entry.text,
            attachments: withLocalPreviews(outboxScope, entry.attachments),
            replyQuote: entry.replyQuote,
            now: entry.createdAt,
          });
        return send ? [send.acked ? send : { ...send, entry, inFlight }] : [];
      }),
    ];
  }, [storedPendingSends, entries, delivered, startedGoals, sending, isStreaming, outboxScope]);

  return { failedRows, pendingSends };
}

export function useThreadOutboxActions(params: {
  outboxScope: string;
  accountScope: string;
  activeThread: UnifiedThread;
  activeThreadIdRef: { readonly current: string };
  draftBridge: ReturnType<typeof useThreadDraftBridge>;
  queueEditor: ReturnType<typeof useQueuedItemEditor>;
  attachments: ReturnType<typeof useComposerAttachments>;
  editsWholeTask: boolean;
  onEditTask?: () => void;
  onEditGoal: (entry: OutboxEntry) => void;
}): OutboxActions {
  const paramsRef = useRef(params);
  paramsRef.current = params;

  return useMemo<OutboxActions>(() => {
    const actions: OutboxActions = {
      resend: (entry) => {
        const { outboxScope, activeThread } = paramsRef.current;
        requeueOutboxEntry(
          outboxScope,
          activeThread.id,
          entry.clientId,
          entry.hostKept ? { freshId: randomUuid() } : {},
        );
        kickOutbox(outboxScope, activeThread.id);
      },
      edit: async (entry) => {
        const {
          outboxScope,
          accountScope,
          activeThread,
          activeThreadIdRef,
          draftBridge,
          queueEditor,
          attachments,
          editsWholeTask,
          onEditTask,
        } = paramsRef.current;
        const threadId = activeThread.id;
        if (editsWholeTask && onEditTask) {
          onEditTask();
          return;
        }
        if (entry.goal) {
          paramsRef.current.onEditGoal(entry);
          return;
        }
        if (!queueEditor.composerReadyForEdit()) return;
        const files = outboxFiles(entry);
        const local = entry.attachments.some(isLocalAttachment)
          ? await readFilesToRestore(outboxScope, threadId, entry)
          : [];
        if (
          !local ||
          activeThreadIdRef.current !== threadId ||
          !paramsRef.current.queueEditor.composerReadyForEdit()
        ) {
          return;
        }
        if (!paramsRef.current.attachments.hasRoomFor(files.length + local.length)) return;
        const taken = withdrawOutboxEntry(outboxScope, threadId, entry.clientId);
        if (!taken) return;
        const reused = taken.uncertain || taken.hostKept;
        const uploaded = files.map((file) => file.uploaded);
        if (reused) paramsRef.current.attachments.beginSubmission(uploaded);
        draftBridge.applyWithdrawnPromptToDraft({
          threadId,
          executorId: activeThread.executorId,
          scope: accountScope,
          text: taken.text,
          attachments: files,
          replyQuote: taken.replyQuote,
        });
        if (reused) paramsRef.current.attachments.reuploadProtectedItems();
        if (local.length > 0) {
          paramsRef.current.attachments.addFiles(local.flatMap(({ file }) => file ?? []));
        }
        dropOutboxFiles(outboxScope, local);
      },
      discard: (entry) => {
        const { outboxScope, activeThread } = paramsRef.current;
        const inFlightElsewhere = entry.attachments.some((attachment) =>
          threadDraftSync.isAttachmentInFlight(attachment.path),
        );
        withdrawOutboxEntry(outboxScope, activeThread.id, entry.clientId, {
          discard: !inFlightElsewhere,
        });
      },
    };
    const unlessRewinding = (run: (entry: OutboxEntry) => void) => (entry: OutboxEntry) => {
      const { outboxScope, activeThread } = paramsRef.current;
      if (!entry.rewinding) return run(entry);
      ifConversationIdle(outboxScope, activeThread.id, () => {
        // The other tab may have sent it since this row was drawn.
        const latest = listOutbox(outboxScope, activeThread.id).find(
          ({ clientId }) => clientId === entry.clientId,
        );
        if (latest?.rewinding) run(latest);
      });
    };
    return {
      resend: unlessRewinding(actions.resend),
      edit: unlessRewinding(actions.edit),
      discard: unlessRewinding(actions.discard),
    };
  }, []);
}

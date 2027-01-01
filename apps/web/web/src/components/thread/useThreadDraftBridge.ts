import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { api } from '../../api';
import {
  hasDraftContent,
  popStashedDraft,
  pushStashedDraft,
  removeStashedDraft,
  type StashedComposerDraft,
} from '../../composerState';
import {
  deserializeStashedDrafts,
  serializeStashedDrafts,
  threadDraftSync,
} from '../../draftSync';
import { getDraftQuote } from '../../draftQuote';
import { randomUuid } from '../../net/browserCrypto';
import { SEND_RECEIPT_DELAY_MS, type PendingSend } from '../../pendingSends';
import { taskLinkText } from '../../taskLinks';
import type { ThreadInputProjection, UnifiedThread } from '../../types';
import type { useComposerAttachments } from '../ComposerAttachments';
import type { MarkdownComposerHandle } from '../MarkdownComposer';
import {
  EMPTY_STASHED_DRAFTS,
  type ApplyWithdrawnPromptArgs,
  type ThreadViewProps,
} from './types';
import {
  dispatchToActiveApplyWithdrawn,
  registerActiveApplyWithdrawn,
} from './withdrawalStorage';

type ComposerAttachmentsHandle = ReturnType<typeof useComposerAttachments>;

export interface ThreadDraftTextSnapshot {
  hasText: boolean;
  /** The task links in the text. */
  links: string;
  version: number;
}

export interface UseThreadDraftBridgeParams {
  accountScope: string;
  accountScopeRef: MutableRefObject<string>;
  activeThread: UnifiedThread;
  activeThreadIdRef: MutableRefObject<string>;
  mountedRef: MutableRefObject<boolean>;
  composerRef: MutableRefObject<MarkdownComposerHandle | null>;
  attachments: ComposerAttachmentsHandle;
  pendingSendClientIdRef: MutableRefObject<string | null>;
  invalidatePendingSend: () => void;
  focusComposerEnd: () => void;
  inputProjection: ThreadInputProjection | null;
  hasTaskMoveFence: boolean;
  withdrawingEditClientId: string | null;
  setInteractionsCollapsed: Dispatch<SetStateAction<boolean>>;
}

export function useThreadDraftBridge({
  accountScope,
  accountScopeRef,
  activeThread,
  activeThreadIdRef,
  mountedRef,
  composerRef,
  attachments,
  pendingSendClientIdRef,
  invalidatePendingSend,
  focusComposerEnd,
  inputProjection,
  hasTaskMoveFence,
  withdrawingEditClientId,
  setInteractionsCollapsed,
}: UseThreadDraftBridgeParams) {
  const [draftStore] = useState(() => {
    const initialDraftText =
      accountScope ? threadDraftSync.getDraft(accountScope, activeThread.id).text : '';
    return {
      draftRef: { current: initialDraftText } as MutableRefObject<string>,
      snapshot: {
        hasText: initialDraftText.trim().length > 0,
        links: taskLinkText(initialDraftText, window.location.origin),
        version: 0,
      } as ThreadDraftTextSnapshot,
      listeners: new Set<() => void>(),
    };
  });
  const { draftRef } = draftStore;
  const notifyDraftListeners = useCallback(() => {
    for (const listener of draftStore.listeners) {
      listener();
    }
  }, [draftStore]);
  const subscribeDraft = useCallback(
    (listener: () => void) => {
      draftStore.listeners.add(listener);
      return () => {
        draftStore.listeners.delete(listener);
      };
    },
    [draftStore],
  );
  const getDraftSnapshot = useCallback(() => draftStore.snapshot, [draftStore]);
  const setLocalDraft = useCallback(
    (nextText: string) => {
      draftRef.current = nextText;
      const nextHasText = nextText.trim().length > 0;
      const links = taskLinkText(nextText, window.location.origin);
      if (draftStore.snapshot.hasText !== nextHasText || draftStore.snapshot.links !== links) {
        draftStore.snapshot = {
          hasText: nextHasText,
          links,
          version: draftStore.snapshot.version,
        };
        notifyDraftListeners();
      }
    },
    [draftRef, draftStore, notifyDraftListeners],
  );
  const applyExternalDraft = useCallback(
    (nextText: string, opts?: { force?: boolean }) => {
      const changed = opts?.force === true || nextText !== draftRef.current;
      draftRef.current = nextText;
      const nextHasText = nextText.trim().length > 0;
      const nextVersion = changed ? draftStore.snapshot.version + 1 : draftStore.snapshot.version;
      if (
        draftStore.snapshot.hasText !== nextHasText ||
        draftStore.snapshot.version !== nextVersion
      ) {
        draftStore.snapshot = {
          hasText: nextHasText,
          links: taskLinkText(nextText, window.location.origin),
          version: nextVersion,
        };
        notifyDraftListeners();
      }
    },
    [draftRef, draftStore, notifyDraftListeners],
  );
  const lastSyncedAttachmentsKeyRef = useRef('');
  const suppressAttachmentsSyncRef = useRef(true);
  const [pendingSends, setPendingSends] = useState<
    Readonly<Record<string, readonly PendingSend[]>>
  >({});
  const updatePendingSends = useCallback(
    (key: string, update: (list: readonly PendingSend[]) => readonly PendingSend[]) => {
      setPendingSends((prev) => {
        const current = prev[key] ?? [];
        const next = update(current);
        if (next === current) return prev;
        const out = { ...prev };
        if (next.length > 0) out[key] = next;
        else delete out[key];
        return out;
      });
    },
    [],
  );
  const [stashedDraftsByThread, setStashedDraftsByThread] = useState<
    Record<string, StashedComposerDraft[]>
  >({});
  const stashedDraftsRef = useRef<Record<string, StashedComposerDraft[]>>(stashedDraftsByThread);
  stashedDraftsRef.current = stashedDraftsByThread;

  const attachmentsItemsRef = useRef(attachments.items);
  attachmentsItemsRef.current = attachments.items;
  const isCheckingFilesRef = useRef(attachments.isChecking);
  isCheckingFilesRef.current = attachments.isChecking;
  const syncReadyAttachmentsRef = useRef(attachments.syncReadyAttachments);
  syncReadyAttachmentsRef.current = attachments.syncReadyAttachments;
  const restoreReadyAttachmentsRef = useRef(attachments.restoreReadyAttachments);
  restoreReadyAttachmentsRef.current = attachments.restoreReadyAttachments;

  useEffect(() => {
    const scope = accountScope;
    const threadId = activeThread.id;
    const executorId = activeThread.executorId;

    if (!scope || !threadId) return;

    const applySyncedDraft = (synced: ReturnType<typeof threadDraftSync.getDraft>) => {
      const attKey = synced.attachments.map((a) => a.path).join('\u0000');
      lastSyncedAttachmentsKeyRef.current = attKey;
      suppressAttachmentsSyncRef.current = true;
      applyExternalDraft(synced.text);
      syncReadyAttachmentsRef.current(synced.attachments, executorId);
      setStashedDraftsByThread((prev) => {
        const nextStashed = deserializeStashedDrafts(synced.stashedDrafts);
        const curList = prev[threadId] ?? EMPTY_STASHED_DRAFTS;
        const same =
          curList.length === nextStashed.length &&
          curList.every((c, i) => c.id === nextStashed[i]?.id && c.text === nextStashed[i]?.text);
        if (same) return prev;
        const next = { ...prev };
        if (nextStashed.length > 0) next[threadId] = nextStashed;
        else delete next[threadId];
        return next;
      });
      queueMicrotask(() => {
        suppressAttachmentsSyncRef.current = false;
      });
    };

    applySyncedDraft(threadDraftSync.getDraft(scope, threadId));
    return threadDraftSync.subscribe(scope, threadId, (next) => {
      if (activeThreadIdRef.current !== threadId) return;
      if (
        next.text !== draftRef.current ||
        next.attachments.map((a) => a.path).join('\u0000') !== lastSyncedAttachmentsKeyRef.current
      ) {
        invalidatePendingSend();
      }
      applySyncedDraft(next);
    });
  }, [accountScope, activeThread.id, activeThread.executorId]);

  const readyAttachmentsKey = attachments.readyAttachments.map((a) => a.path).join('\u0000');
  useEffect(() => {
    if (!accountScope) return;
    if (suppressAttachmentsSyncRef.current) return;
    if (readyAttachmentsKey === lastSyncedAttachmentsKeyRef.current) return;
    lastSyncedAttachmentsKeyRef.current = readyAttachmentsKey;
    threadDraftSync.updateDraft(accountScope, activeThread.id, {
      attachments: attachments.readyAttachments,
    });
  }, [accountScope, activeThread.id, readyAttachmentsKey, attachments.readyAttachments]);

  const restoreTopStashedOrClear = useCallback(
    (
      targetThreadId: string,
      targetExecutorId: string,
      focusAfter = true,
      opts?: { scope?: string },
    ) => {
      const scope = opts?.scope ?? accountScopeRef.current;
      const isViewingTarget = mountedRef.current && activeThreadIdRef.current === targetThreadId;
      const currentStack = stashedDraftsRef.current[targetThreadId] ?? EMPTY_STASHED_DRAFTS;
      const { restored, remaining } = popStashedDraft(currentStack);
      if (restored) {
        const restoredAtts = restored.attachments.map((a) => a.uploaded);
        if (scope) {
          threadDraftSync.updateDraft(
            scope,
            targetThreadId,
            {
              text: restored.text,
              replyQuote: restored.replyQuote ?? null,
              attachments: restoredAtts,
              stashedDrafts: serializeStashedDrafts(remaining),
            },
            { immediatePersist: true },
          );
        }
        if (mountedRef.current) {
          setStashedDraftsByThread((prev) => {
            const next = { ...prev };
            if (remaining.length > 0) next[targetThreadId] = remaining;
            else delete next[targetThreadId];
            return next;
          });
        }
        if (isViewingTarget) {
          applyExternalDraft(restored.text);
          lastSyncedAttachmentsKeyRef.current = restoredAtts.map((a) => a.path).join('\u0000');
          attachments.restoreReadyAttachments(restored.attachments, targetExecutorId);
          if (restored.sendClientId) pendingSendClientIdRef.current = restored.sendClientId;
          if (focusAfter) focusComposerEnd();
        }
      } else {
        if (scope) {
          threadDraftSync.updateDraft(
            scope,
            targetThreadId,
            { text: '', replyQuote: null, attachments: [], stashedDrafts: [] },
            { immediatePersist: true },
          );
        }
        if (isViewingTarget) {
          applyExternalDraft('');
          composerRef.current?.clear();
          lastSyncedAttachmentsKeyRef.current = '';
          attachments.clearAll({ discardRemote: false });
        }
      }
    },
    [
      accountScopeRef,
      activeThreadIdRef,
      applyExternalDraft,
      attachments,
      composerRef,
      focusComposerEnd,
      mountedRef,
      pendingSendClientIdRef,
    ],
  );

  const applyWithdrawnPromptToDraft = useCallback(
    (opts: ApplyWithdrawnPromptArgs) => {
      const uploadedAttachments = opts.attachments.map((entry) => entry.uploaded);
      const stillViewingTarget = mountedRef.current && activeThreadIdRef.current === opts.threadId;

      if (stillViewingTarget) {
        const currentText = draftRef.current;
        const currentQuote = getDraftQuote(opts.scope ?? '', opts.threadId);
        const hasNonReadyAttachments =
          isCheckingFilesRef.current() ||
          attachmentsItemsRef.current.some((entry) => entry.status !== 'ready');
        const hasAnyActiveComposerWork = hasDraftContent(
          currentText,
          attachmentsItemsRef.current,
          currentQuote,
        );
        if (hasNonReadyAttachments || (opts.fromRecovery && hasAnyActiveComposerWork)) {
          const recoveredStash: StashedComposerDraft = {
            id: randomUuid(),
            text: opts.text,
            attachments: opts.attachments,
            createdAt: Date.now(),
            ...(opts.replyQuote ? { replyQuote: opts.replyQuote } : {}),
          };
          const nextStashed = pushStashedDraft(
            stashedDraftsRef.current[opts.threadId] ?? EMPTY_STASHED_DRAFTS,
            recoveredStash,
          );
          stashedDraftsRef.current = {
            ...stashedDraftsRef.current,
            [opts.threadId]: nextStashed,
          };
          setStashedDraftsByThread((prev) => ({
            ...prev,
            [opts.threadId]: nextStashed,
          }));
          if (opts.scope) {
            threadDraftSync.updateDraft(
              opts.scope,
              opts.threadId,
              { stashedDrafts: serializeStashedDrafts(nextStashed) },
              { immediatePersist: true },
            );
          }
          return;
        }
        const currentReadyAttachments = attachmentsItemsRef.current
          .filter((entry) => entry.status === 'ready' && entry.uploaded !== null)
          .map((entry) => ({ file: entry.file, uploaded: entry.uploaded! }));
        let nextStashed = stashedDraftsRef.current[opts.threadId] ?? EMPTY_STASHED_DRAFTS;
        if (hasDraftContent(currentText, currentReadyAttachments, currentQuote)) {
          const stashed: StashedComposerDraft = {
            id: randomUuid(),
            text: currentText,
            attachments: currentReadyAttachments,
            createdAt: Date.now(),
            ...(currentQuote ? { replyQuote: currentQuote } : {}),
          };
          nextStashed = pushStashedDraft(nextStashed, stashed);
          stashedDraftsRef.current = {
            ...stashedDraftsRef.current,
            [opts.threadId]: nextStashed,
          };
          setStashedDraftsByThread((prev) => ({
            ...prev,
            [opts.threadId]: nextStashed,
          }));
        }
        pendingSendClientIdRef.current = null;
        applyExternalDraft(opts.text);
        lastSyncedAttachmentsKeyRef.current = uploadedAttachments.map((a) => a.path).join('\u0000');
        attachmentsItemsRef.current = opts.attachments.map(({ file, uploaded }) => ({
          localId: uploaded.path,
          file,
          name: uploaded.name || uploaded.originalName || 'file',
          size: uploaded.size || file?.size || 0,
          category: uploaded.category,
          previewUrl: null,
          status: 'ready',
          progress: 1,
          error: null,
          uploaded,
          targetDeviceId: opts.executorId,
        }));
        restoreReadyAttachmentsRef.current(opts.attachments, opts.executorId);
        if (opts.scope) {
          threadDraftSync.updateDraft(
            opts.scope,
            opts.threadId,
            {
              text: opts.text,
              replyQuote: opts.replyQuote ?? null,
              attachments: uploadedAttachments,
              stashedDrafts: serializeStashedDrafts(nextStashed),
            },
            { immediatePersist: true },
          );
        }
        if (opts.focusAfter !== false) {
          focusComposerEnd();
        }
      } else if (!mountedRef.current && dispatchToActiveApplyWithdrawn(opts)) {
        return;
      } else if (opts.scope) {
        const existingSynced = threadDraftSync.getDraft(opts.scope, opts.threadId);
        let nextStashed = deserializeStashedDrafts(existingSynced.stashedDrafts);
        nextStashed = pushStashedDraft(nextStashed, {
          id: randomUuid(),
          text: existingSynced.text,
          attachments: existingSynced.attachments.map((uploaded) => ({ file: null, uploaded })),
          createdAt: Date.now(),
          ...(existingSynced.replyQuote ? { replyQuote: existingSynced.replyQuote } : {}),
        });
        threadDraftSync.updateDraft(
          opts.scope,
          opts.threadId,
          {
            text: opts.text,
            replyQuote: opts.replyQuote ?? null,
            attachments: uploadedAttachments,
            stashedDrafts: serializeStashedDrafts(nextStashed),
          },
          { immediatePersist: true },
        );
      }
    },
    [activeThreadIdRef, focusComposerEnd, mountedRef, pendingSendClientIdRef],
  );

  useEffect(() => {
    return registerActiveApplyWithdrawn((opts) => {
      if (!mountedRef.current || activeThreadIdRef.current !== opts.threadId) return false;
      applyWithdrawnPromptToDraft({ ...opts, fromRecovery: true });
      return true;
    });
  }, [activeThreadIdRef, applyWithdrawnPromptToDraft, mountedRef]);

  const handleRestoreStashedDraft = (target: StashedComposerDraft) => {
    if (
      hasTaskMoveFence ||
      withdrawingEditClientId !== null ||
      attachments.hasUploading ||
      attachments.hasFailed
    ) {
      return;
    }
    setInteractionsCollapsed(true);
    const targetThreadId = activeThread.id;
    const currentText = draftRef.current;
    const currentReadyAttachments = attachments.items
      .filter((entry) => entry.status === 'ready' && entry.uploaded !== null)
      .map((entry) => ({ file: entry.file, uploaded: entry.uploaded! }));
    const withoutTarget = removeStashedDraft(
      stashedDraftsRef.current[targetThreadId] ?? EMPTY_STASHED_DRAFTS,
      target.id,
    );
    const currentQuote = getDraftQuote(accountScopeRef.current, targetThreadId);
    const nextStashedList = hasDraftContent(currentText, currentReadyAttachments, currentQuote)
      ? pushStashedDraft(withoutTarget, {
          id: randomUuid(),
          text: currentText,
          attachments: currentReadyAttachments,
          createdAt: Date.now(),
          ...(currentQuote ? { replyQuote: currentQuote } : {}),
        })
      : withoutTarget;
    setStashedDraftsByThread((prev) => {
      const next = { ...prev };
      if (nextStashedList.length > 0) next[targetThreadId] = nextStashedList;
      else delete next[targetThreadId];
      return next;
    });
    pendingSendClientIdRef.current = target.sendClientId ?? null;
    applyExternalDraft(target.text);
    const restoredAtts = target.attachments.map((a) => a.uploaded);
    lastSyncedAttachmentsKeyRef.current = restoredAtts.map((a) => a.path).join('\u0000');
    attachments.restoreReadyAttachments(target.attachments, activeThread.executorId);
    if (accountScopeRef.current) {
      threadDraftSync.updateDraft(
        accountScopeRef.current,
        targetThreadId,
        {
          text: target.text,
          replyQuote: target.replyQuote ?? null,
          attachments: restoredAtts,
          stashedDrafts: serializeStashedDrafts(nextStashedList),
        },
        { immediatePersist: true },
      );
    }
    focusComposerEnd();
  };

  const handleDiscardStashedDraft = (id: string) => {
    const targetThreadId = activeThread.id;
    const allCurrent = stashedDraftsRef.current;
    const targetList = allCurrent[targetThreadId] ?? EMPTY_STASHED_DRAFTS;
    const discarded = targetList.find((entry) => entry.id === id);
    const remaining = removeStashedDraft(targetList, id);
    setStashedDraftsByThread((prev) => {
      const nextRemaining = removeStashedDraft(prev[targetThreadId] ?? EMPTY_STASHED_DRAFTS, id);
      const next = { ...prev };
      if (nextRemaining.length > 0) next[targetThreadId] = nextRemaining;
      else delete next[targetThreadId];
      return next;
    });
    if (accountScopeRef.current) {
      threadDraftSync.updateDraft(
        accountScopeRef.current,
        targetThreadId,
        { stashedDrafts: serializeStashedDrafts(remaining) },
        { immediatePersist: true },
      );
    }
    if (!discarded || discarded.attachments.length === 0) return;
    const retainedPaths = new Set<string>();
    for (const [tid, list] of Object.entries(allCurrent)) {
      const entries = tid === targetThreadId ? remaining : list;
      for (const entry of entries) {
        for (const att of entry.attachments) {
          if (att.uploaded.path) retainedPaths.add(att.uploaded.path);
        }
      }
    }
    for (const item of attachmentsItemsRef.current) {
      if (item.uploaded?.path) retainedPaths.add(item.uploaded.path);
    }
    for (const queued of [
      ...(inputProjection?.pendingQueue ?? []),
      ...(inputProjection?.unsentInputs ?? []).map((entry) => entry.item),
    ]) {
      for (const file of queued.files ?? []) {
        if (file.path) retainedPaths.add(file.path);
      }
    }
    for (const att of discarded.attachments) {
      if (att.uploaded.pathOrigin === 'desktop-host') continue;
      if (!att.uploaded.path || retainedPaths.has(att.uploaded.path)) continue;
      if (threadDraftSync.isAttachmentInFlight(att.uploaded.path)) continue;
      void api.discardUploadedAttachment({ path: att.uploaded.path }).catch(() => undefined);
    }
  };

  const stashedDrafts = stashedDraftsByThread[activeThread.id] ?? EMPTY_STASHED_DRAFTS;
  const hasAnyStashedDrafts = Object.values(stashedDraftsByThread).some((list) => list.length > 0);

  return {
    draftRef,
    subscribeDraft,
    getDraftSnapshot,
    setLocalDraft,
    applyExternalDraft,
    lastSyncedAttachmentsKeyRef,
    pendingSends,
    updatePendingSends,
    stashedDrafts,
    stashedDraftsRef,
    hasAnyStashedDrafts,
    attachmentsItemsRef,
    restoreTopStashedOrClear,
    applyWithdrawnPromptToDraft,
    handleRestoreStashedDraft,
    handleDiscardStashedDraft,
  };
}

export function usePendingSendsReconcile({
  activeThreadId,
  pendingSendKey,
  storedPendingSends,
  retained,
  inputProjection,
  onGetQueuedInputReceipt,
  updatePendingSends,
}: {
  activeThreadId: string;
  pendingSendKey: string;
  storedPendingSends: readonly PendingSend[] | undefined;
  retained: readonly PendingSend[];
  inputProjection: ThreadInputProjection | null;
  onGetQueuedInputReceipt: ThreadViewProps['onGetQueuedInputReceipt'];
  updatePendingSends: ReturnType<typeof useThreadDraftBridge>['updatePendingSends'];
}) {
  useEffect(() => {
    if (storedPendingSends && retained !== storedPendingSends) {
      updatePendingSends(pendingSendKey, (list) => list === storedPendingSends ? retained : list);
    }
  }, [pendingSendKey, storedPendingSends, retained, updatePendingSends]);

  const getReceipt = useRef(onGetQueuedInputReceipt);
  getReceipt.current = onGetQueuedInputReceipt;
  const checks = useRef(new Map<string, number>());
  useEffect(() => () => {
    checks.current.forEach((timer) => window.clearTimeout(timer));
    checks.current.clear();
  }, [pendingSendKey]);

  useEffect(() => {
    const waiting = new Set(retained.filter(({ clientId, acked }) =>
      acked && !inputProjection?.pendingQueue.some((item) => item.clientId === clientId) &&
      !inputProjection?.unsentInputs?.some((row) => row.item.clientId === clientId),
    ).map((entry) => entry.clientId));
    for (const [clientId, timer] of checks.current) {
      if (waiting.has(clientId)) continue;
      window.clearTimeout(timer);
      checks.current.delete(clientId);
    }
    const check = (clientId: string) => {
      if (!getReceipt.current || checks.current.has(clientId)) return;
      const schedule = (attempt: number) => {
        const timer = window.setTimeout(async () => {
          const receipt = await getReceipt.current?.(activeThreadId, clientId).catch(() => null);
          if (checks.current.get(clientId) !== timer) return;
          if (receipt?.state === 'removed') {
            updatePendingSends(pendingSendKey, (list) =>
              list.filter((entry) => entry.clientId !== clientId),
            );
          } else if (receipt?.state === 'accepted') {
            updatePendingSends(pendingSendKey, (list) =>
              list.map((entry) => entry.clientId === clientId ? { ...entry, observed: true } : entry),
            );
          } else if (attempt < 2) {
            schedule(attempt + 1);
          } else {
            checks.current.delete(clientId);
          }
        }, SEND_RECEIPT_DELAY_MS * 2 ** attempt);
        checks.current.set(clientId, timer);
      };
      schedule(0);
    };
    if (!waiting.size) return;
    const resumeChecks = () => waiting.forEach(check);
    resumeChecks();
    window.addEventListener('online', resumeChecks);
    return () => window.removeEventListener('online', resumeChecks);
  }, [activeThreadId, pendingSendKey, retained, inputProjection, updatePendingSends]);
}

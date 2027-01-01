import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { api } from '../api';
import { MAX_ATTACHMENTS, isAbsoluteDevicePath } from '../attachments';
import { setDraftQuote } from '../draftQuote';
import { useI18n } from '../i18n';
import { randomUuid } from '../net/browserCrypto';
import { isBuddyPersonalThread } from '../net/buddyTasks';
import { putOutboxEntry, stageLocalAttachment } from '../outbox';
import { holdMessage, withConversationLock } from '../outboxRunner';
import { replyQuoteOf } from '../replyQuote';
import type { ThreadFeatureTab } from '../threadTabs';
import type { NaraAgentCapabilitySnapshot, RawMessage, UnifiedThread } from '../types';
import type { ApplyWithdrawnPromptArgs } from '../components/thread/types';
import { rewindErrorKey, type RewindCommitOptions, type RewindPreview } from '../rewind/rewindModel';
import { RewindDialog } from './RewindDialog';
import { editAndResend } from './editAndResend';
import { readMessageAttachments } from './messageAttachments';
import {
  MessageEditContext,
  type MessageEditSubmission,
  type MessageEditValue,
  type UnsentEdit,
} from './messageEditContext';
import {
  MessageToolsContext,
  clientIdsFrom,
  lastUserMessageClientId,
  quoteOfMessages,
  rewoundDraftText,
  threadSupportsRewind,
  type MessageSubject,
  type MessageToolsValue,
} from './messageTools';

export interface UseMessageToolsParams {
  activeThread: UnifiedThread;
  accountScope: string | undefined;
  outboxScope: string;
  messages: readonly RawMessage[];
  busy: boolean;
  acceptsInput: boolean;
  composerLocked: boolean;
  queuedCount: number;
  capabilities:
    | Partial<Record<'claude-code' | 'codex' | 'pi', NaraAgentCapabilitySnapshot>>
    | undefined;
  applyDraft: (args: ApplyWithdrawnPromptArgs) => void;
  insertQuote: (markdown: string) => boolean;
  onSelect?: (rowKey: string) => void;
  onStop: () => Promise<void>;
  onOpenTab?: (tab: ThreadFeatureTab) => void;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
  buddyName?: string;
  focusComposer: () => void;
  onOpenMessage: (clientId: string) => void;
}

export function useMessageTools(params: UseMessageToolsParams): {
  wrap: (children: ReactNode) => ReactNode;
  dialog: ReactNode;
} {
  const { activeThread, messages, busy, acceptsInput, composerLocked, queuedCount } = params;
  const { t } = useI18n();
  const paramsRef = useRef(params);
  paramsRef.current = params;
  const [rewinding, setRewinding] = useState<MessageSubject | null>(null);
  const [editingClientId, setEditingClientId] = useState<string | null>(null);
  const editingRef = useRef<string | null>(null);
  editingRef.current = editingClientId;
  const threadId = activeThread.id;
  const online = activeThread.executorOnline;

  const unsentEditRef = useRef<UnsentEdit | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const keepEditAsDraft = useCallback(
    (from: Pick<UseMessageToolsParams, 'activeThread' | 'accountScope' | 'outboxScope'>, edit: UnsentEdit): boolean => {
      const { id: draftThreadId, executorId } = from.activeThread;
      const attachments = edit.files.flatMap(({ file, uploaded }) => (uploaded ? [{ file, uploaded }] : []));
      if (attachments.length === edit.files.length) {
        paramsRef.current.applyDraft({
          threadId: draftThreadId,
          executorId,
          scope: from.accountScope,
          text: edit.text,
          attachments,
          replyQuote: edit.replyQuote,
        });
        return true;
      }
      putOutboxEntry(
        from.outboxScope,
        draftThreadId,
        {
          clientId: randomUuid(),
          state: 'failed',
          createdAt: Date.now(),
          text: edit.text,
          attachments: edit.files.flatMap(
            ({ file, uploaded }) => uploaded ?? (file ? stageLocalAttachment(from.outboxScope, file) : []),
          ),
          deviceId: executorId,
          reason: '',
          ...(edit.replyQuote ? { replyQuote: edit.replyQuote } : {}),
        },
        { files: attachments },
      );
      return false;
    },
    [],
  );

  useEffect(() => {
    const from = paramsRef.current;
    setRewinding(null);
    setEditingClientId(null);
    return () => {
      const edit = unsentEditRef.current;
      unsentEditRef.current = null;
      if (edit) keepEditAsDraft(from, edit);
    };
  }, [threadId, keepEditAsDraft]);

  const canRewind =
    acceptsInput && online && threadSupportsRewind(activeThread, params.capabilities);
  const lastUserClientId = useMemo(() => lastUserMessageClientId(messages), [messages]);
  const editable = canRewind && !busy && queuedCount === 0 && !composerLocked;
  const editableRef = useRef(editable);
  editableRef.current = editable;
  const canQuote = acceptsInput && !composerLocked;

  useEffect(() => {
    if (!editingClientId || lastUserClientId === editingClientId) return;
    setEditingClientId(null);
    const edit = unsentEditRef.current;
    unsentEditRef.current = null;
    if (!edit) return;
    const at = paramsRef.current;
    if (keepEditAsDraft(at, edit)) at.onToast?.(t('messageTools.keptAsDraft'));
  }, [editingClientId, lastUserClientId, keepEditAsDraft, t]);

  const onQuote = useCallback((text: string) => {
    paramsRef.current.insertQuote(text);
  }, []);
  const onReply = useCallback((subject: MessageSubject) => {
    const { accountScope, activeThread: thread, focusComposer } = paramsRef.current;
    setDraftQuote(
      accountScope ?? '',
      thread.id,
      replyQuoteOf(
        subject.clientId!,
        subject.author === 'agent' ? 'assistant' : 'user',
        subject.text.trim() || subject.attachmentName || '',
      ),
    );
    focusComposer();
  }, []);
  const onOpenMessage = useCallback((clientId: string) => paramsRef.current.onOpenMessage(clientId), []);
  const canReply = canQuote && isBuddyPersonalThread(activeThread);
  const onRewind = useCallback((subject: MessageSubject) => {
    setEditingClientId(null);
    setRewinding(subject);
  }, []);

  const onEdit = useCallback(
    (clientId: string) => {
      const at = paramsRef.current;
      const { problem } = readMessageAttachments(at.messages, [clientId]);
      if (problem) at.onToast?.(t(problem, { max: MAX_ATTACHMENTS }));
      else setEditingClientId(clientId);
    },
    [t],
  );

  const value = useMemo<MessageToolsValue>(
    () => ({
      threadId,
      online,
      openTab: params.onOpenTab,
      canQuote,
      canRewind,
      editableClientId: editable ? lastUserClientId : null,
      editingClientId,
      onQuote,
      onRewind,
      onEdit,
      // The row of the message being edited holds the editor.
      onSelect: editingClientId ? undefined : params.onSelect,
      onReply: canReply ? onReply : undefined,
      onOpenMessage,
      buddyName: params.buddyName,
    }),
    [
      threadId,
      online,
      params.onOpenTab,
      canQuote,
      canRewind,
      editable,
      lastUserClientId,
      editingClientId,
      onQuote,
      onRewind,
      onEdit,
      params.onSelect,
      canReply,
      onReply,
      onOpenMessage,
      params.buddyName,
    ],
  );

  const submitEdit = useCallback(
    async ({ clientId, text, files, restoreFiles, batchClientIds }: MessageEditSubmission) => {
      const at = paramsRef.current;
      const thread = at.activeThread;
      const replyQuote = quoteOfMessages(at.messages, [clientId, ...batchClientIds]);
      const isEditing = () =>
        mountedRef.current &&
        paramsRef.current.activeThread.id === thread.id &&
        editingRef.current === clientId;
      try {
        const missing = await Promise.all(
          files.map(
            async ({ uploaded: { path } }) =>
              isAbsoluteDevicePath(path) && (await api.runnerPathMissing(thread.executorId, path)),
          ),
        );
        const gone = files[missing.indexOf(true)];
        if (gone) return t('messageTools.fileMissing', { name: gone.uploaded.name });
      } catch (error) {
        return t(rewindErrorKey(error));
      }
      // The lock keeps other tabs from sending the stored message before the rewind is done.
      return withConversationLock(at.outboxScope, thread.id, async () => {
        if (!isEditing()) return null;
        if (!editableRef.current) {
          return t(paramsRef.current.busy ? 'rewind.error.running' : 'rewind.error.failed');
        }
        const held = holdMessage(
          at.outboxScope,
          thread.id,
          {
            clientId: randomUuid(),
            text,
            deviceId: thread.executorId,
            ...(replyQuote ? { replyQuote } : {}),
          },
          files,
        );
        if (!held) return t('messageTools.notSaved');
        unsentEditRef.current = null;
        const result = await editAndResend(
          {
            commit: (opts) =>
              api.commitRewind(thread.id, clientId, opts, [
                ...batchClientIds,
                ...clientIdsFrom(at.messages, clientId),
              ]),
            onCommitted: () => setEditingClientId(null),
            resend: held.send,
            keepAsDraft: () => keepEditAsDraft(at, { text, files, replyQuote }),
          },
          restoreFiles,
          batchClientIds,
        );
        if (result.error === 'rewind.error.uncertain') {
          // The old message may be gone already, so the stored one must outlive this page.
          held.keep(t(result.error));
          if (isEditing()) setEditingClientId(null);
          return null;
        }
        if (result.error) {
          held.drop();
          if (isEditing()) unsentEditRef.current = { text, files, replyQuote };
          else keepEditAsDraft(at, { text, files, replyQuote });
        }
        if (result.keptAsDraft) at.onToast?.(t('messageTools.keptAsDraft'), 'error');
        return result.error && t(result.error);
      });
    },
    [keepEditAsDraft, t],
  );

  const editValue = useMemo<MessageEditValue>(
    () => ({
      blocked: !editable,
      executorId: activeThread.executorId,
      attachmentsOf: (clientIds) => readMessageAttachments(paramsRef.current.messages, clientIds),
      submit: submitEdit,
      cancel: () => {
        unsentEditRef.current = null;
        setEditingClientId(null);
      },
      note: (edit) => {
        const { messages: rows } = paramsRef.current;
        unsentEditRef.current =
          edit && editingRef.current
            ? { ...edit, replyQuote: quoteOfMessages(rows, [editingRef.current, ...(edit.batchClientIds ?? [])]) }
            : edit;
      },
    }),
    [editable, activeThread.executorId, submitEdit],
  );

  const commitRewind = async (
    subject: MessageSubject,
    preview: RewindPreview,
    opts: RewindCommitOptions,
  ) => {
    const at = paramsRef.current;
    const thread = at.activeThread;
    const clientIds = [subject.clientId!, ...preview.batch.map((entry) => entry.clientId)];
    const attachments = readMessageAttachments(at.messages, clientIds);
    const uploads = await Promise.allSettled(
      attachments.inline.map((file) => api.uploadAttachment(thread.executorId, file)),
    );
    const uploaded = uploads.flatMap((upload) => (upload.status === 'fulfilled' ? upload.value : []));
    const returned = [...attachments.onDevice, ...uploaded];
    const kept = returned.slice(0, MAX_ATTACHMENTS);
    const text = rewoundDraftText(subject.text, preview.batch);
    const returnDraft = () => {
      if (!text.trim() && kept.length === 0) return;
      paramsRef.current.applyDraft({
        threadId: thread.id,
        executorId: thread.executorId,
        scope: at.accountScope,
        text,
        attachments: kept.map((attachment) => ({ file: null, uploaded: attachment })),
        replyQuote: quoteOfMessages(at.messages, clientIds),
        focusAfter: true,
      });
      // Messages sent together can have more files than one message may take.
      for (let from = MAX_ATTACHMENTS; from < returned.length; from += MAX_ATTACHMENTS) {
        putOutboxEntry(at.outboxScope, thread.id, {
          clientId: randomUuid(),
          state: 'failed',
          createdAt: Date.now(),
          text: '',
          attachments: returned.slice(from, from + MAX_ATTACHMENTS),
          deviceId: thread.executorId,
          reason: '',
        });
      }
    };
    let requested = false;
    try {
      const failed = uploads.find((upload) => upload.status === 'rejected');
      if (failed) throw failed.reason;
      const now = paramsRef.current;
      if (uploads.length > 0) {
        if (now.busy) throw new Error('SESSION_RUNNING');
        if (lastUserMessageClientId(now.messages) !== lastUserMessageClientId(at.messages)) {
          throw new Error('REWIND_TARGET_NOT_LATEST');
        }
      }
      requested = true;
      await api.commitRewind(thread.id, subject.clientId!, opts);
    } catch (error) {
      // Without an answer the message may be gone already.
      if (requested && rewindErrorKey(error) === 'rewind.error.uncertain') returnDraft();
      else for (const upload of uploaded) void api.discardUploadedAttachment(upload);
      throw error;
    }
    returnDraft();
    if (attachments.problem === 'messageTools.attachmentsUnsupported') {
      at.onToast?.(t('rewind.attachmentsDropped'));
    }
  };

  return {
    wrap: (children) => (
      <MessageToolsContext.Provider value={value}>
        <MessageEditContext.Provider value={editValue}>{children}</MessageEditContext.Provider>
      </MessageToolsContext.Provider>
    ),
    dialog: rewinding?.clientId ? (
      <RewindDialog
        key={`${threadId}:${rewinding.clientId}`}
        threadId={threadId}
        rootDir={activeThread.workingDir ?? undefined}
        clientId={rewinding.clientId}
        running={busy}
        onStop={params.onStop}
        onCommit={(preview, opts) => commitRewind(rewinding, preview, opts)}
        onClose={() => setRewinding(null)}
      />
    ) : null,
  };
}

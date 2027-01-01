import { useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUp, Paperclip, X } from 'lucide-react';
import { api } from '../api';
import { MAX_ATTACHMENTS } from '../attachments';
import {
  ComposerAttachmentTray,
  extractClipboardFiles,
  useComposerAttachments,
} from '../components/ComposerAttachments';
import { UnreadableFilesNotice } from '../components/attachments/UnreadableFilesNotice';
import { Spinner } from '../components/Spinner';
import { useI18n } from '../i18n';
import { isImeComposing } from '../ime';
import {
  batchedEditText,
  parseRewindPreview,
  rewindErrorKey,
  rewindRestoresFiles,
  type RewindPreview,
} from '../rewind/rewindModel';
import type { MessageAttachments } from './messageAttachments';
import { MessageEditContext } from './messageEditContext';
import { MessageToolsContext } from './messageTools';

const MAX_EDITOR_HEIGHT = 320;

export function EditableUserMessage({
  clientId,
  text,
  children,
}: {
  clientId: string | undefined;
  text: string;
  children: ReactNode;
}) {
  const { editingClientId, threadId } = useContext(MessageToolsContext);
  if (!clientId || !threadId || editingClientId !== clientId) return children;
  return <MessageEditor threadId={threadId} clientId={clientId} initialText={text} />;
}

function MessageEditor({
  threadId,
  clientId,
  initialText,
}: {
  threadId: string;
  clientId: string;
  initialText: string;
}) {
  const { t, tp } = useI18n();
  const { submit, cancel, blocked, note, executorId, attachmentsOf } = useContext(MessageEditContext);
  const attachments = useComposerAttachments({
    executorId,
    scopeKey: `${threadId}::edit::${clientId}`,
    discardOnScopeChange: false,
  });
  const { items } = attachments;
  const attachmentsRef = useRef(attachments);
  attachmentsRef.current = attachments;
  const [text, setText] = useState(initialText);
  const [filesTouched, setFilesTouched] = useState(false);
  const [textTouched, setTextTouched] = useState(false);
  const [preview, setPreview] = useState<RewindPreview | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [restoreFiles, setRestoreFiles] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    const el = inputRef.current;
    el?.focus({ preventScroll: true });
    el?.setSelectionRange(el.value.length, el.value.length);
    el?.scrollIntoView({ block: 'nearest' });
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const addOriginals = ({ onDevice, inline }: MessageAttachments) => {
    const { syncReadyAttachments, addFiles, readyAttachments } = attachmentsRef.current;
    const known = new Set(readyAttachments.map(({ path }) => path));
    syncReadyAttachments(
      [...readyAttachments, ...onDevice.filter(({ path }) => !known.has(path))],
      executorId,
    );
    addFiles(inline);
  };

  useEffect(() => {
    addOriginals(attachmentsOf([clientId]));
  }, [clientId]);

  useEffect(() => {
    let current = true;
    const refuse = (reason: string) => {
      setPreviewFailed(true);
      setError(reason);
    };
    api
      .previewRewind(threadId, clientId)
      .then((raw) => {
        if (!current) return;
        const next = parseRewindPreview(raw);
        if (!next.canRewind) {
          refuse(t(next.error ? rewindErrorKey(next.error) : 'rewind.error.unsupported'));
          return;
        }
        const others = attachmentsOf(
          next.batch.flatMap((entry) => (entry.clientId === clientId ? [] : [entry.clientId])),
        );
        const held = attachmentsRef.current.items;
        const known = new Set(held.map((item) => item.uploaded?.path));
        const added = others.onDevice.filter(({ path }) => !known.has(path));
        const count = held.length + added.length + others.inline.length;
        const problem = others.problem ?? (count > MAX_ATTACHMENTS ? 'composer.attachErrLimit' : null);
        if (problem) {
          refuse(t(problem, { max: MAX_ATTACHMENTS }));
          return;
        }
        if (others.onDevice.length + others.inline.length > 0) addOriginals(others);
        setPreview(next);
        setText((typed) => batchedEditText(next, clientId, typed));
      })
      .catch((failure: unknown) => {
        if (!current) return;
        refuse(t(rewindErrorKey(failure)));
      });
    return () => {
      current = false;
    };
  }, [threadId, clientId, attempt]);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_EDITOR_HEIGHT)}px`;
  }, [text]);

  const fileCount = preview && rewindRestoresFiles(preview) ? preview.filesChanged.length : 0;
  const filesReady = attachments.sendable && items.every((item) => item.uploaded !== null);
  const canSend =
    (text.trim().length > 0 || items.length > 0) &&
    filesReady &&
    !busy &&
    !blocked &&
    (preview !== null || previewFailed);

  useEffect(() => {
    if (busy) return;
    note(
      (textTouched || filesTouched) && (text.trim() || items.length > 0)
        ? {
            text,
            files: items.map(({ file, uploaded }) => ({ file, uploaded })),
            batchClientIds: preview?.batch.map((entry) => entry.clientId),
          }
        : null,
    );
  }, [busy, note, text, textTouched, items, filesTouched, preview]);

  const addFiles = (files: Iterable<File> | FileList | null) => {
    setFilesTouched(true);
    attachments.addPickedFiles(files);
  };

  const discard = () => {
    attachments.clearAll();
    cancel();
  };

  const send = async () => {
    if (!canSend) return;
    setError(null);
    if (!preview) {
      setPreviewFailed(false);
      setAttempt((value) => value + 1);
      return;
    }
    setBusy(true);
    const failure = await submit({
      clientId,
      text: text.trim(),
      files: items.map(({ file, uploaded }) => ({ file, uploaded: uploaded! })),
      restoreFiles: fileCount > 0 && restoreFiles,
      batchClientIds: preview.batch.map((entry) => entry.clientId),
    }).catch((reason: unknown) => t(rewindErrorKey(reason)));
    if (!aliveRef.current) return;
    setTextTouched(true);
    setBusy(false);
    setError(failure);
  };

  return (
    <div className="nara-msg-editor nara-m-pop" aria-busy={busy || undefined}>
      <ComposerAttachmentTray
        items={items}
        disabled={busy}
        onRemove={(localId) => {
          setFilesTouched(true);
          setError(null);
          attachments.removeItem(localId);
        }}
        onRetry={attachments.retryItem}
      />
      <textarea
        ref={inputRef}
        className="nara-msg-editor-input"
        aria-label={t('messageTools.edit')}
        value={text}
        rows={1}
        readOnly={busy}
        onChange={(event) => {
          setText(event.target.value);
          setTextTouched(event.target.value !== initialText);
        }}
        onPaste={(event) => {
          const files = busy ? [] : extractClipboardFiles(event.clipboardData);
          if (files.length === 0) return;
          event.preventDefault();
          addFiles(files);
        }}
        onKeyDown={(event) => {
          if (isImeComposing(event.nativeEvent)) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            if (!busy) discard();
          } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            void send();
          }
        }}
      />
      <div className="nara-msg-editor-foot">
        {fileCount > 0 && (
          <button
            type="button"
            className="nara-msg-editor-files"
            role="switch"
            aria-checked={restoreFiles}
            disabled={busy}
            title={preview?.filesChanged.join('\n')}
            onClick={() => setRestoreFiles((value) => !value)}
          >
            <span className={`nara-switch${restoreFiles ? ' on' : ''}`} aria-hidden="true">
              <span className="nara-switch-thumb" />
            </span>
            <span>
              {tp(fileCount, 'rewind.restoreFilesOne', 'rewind.restoreFiles', { count: fileCount })}
            </span>
          </button>
        )}
        <button
          type="button"
          className="nara-msg-editor-btn"
          disabled={busy}
          onClick={() => fileInputRef.current?.click()}
          title={t('composer.attach')}
          aria-label={t('composer.attach')}
        >
          {attachments.checking ? (
            <Spinner size={15} />
          ) : (
            <Paperclip size={15} aria-hidden="true" />
          )}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          onChange={(event) => {
            addFiles(event.target.files);
            event.target.value = '';
          }}
        />
        <button
          type="button"
          className="nara-msg-editor-btn"
          disabled={busy}
          onClick={discard}
          title={t('messageTools.cancel')}
          aria-label={t('messageTools.cancel')}
        >
          <X size={15} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="nara-msg-editor-btn is-send"
          disabled={!canSend}
          onClick={() => void send()}
          title={t('messageTools.resend')}
          aria-label={t('messageTools.resend')}
        >
          {busy ? (
            <Spinner size={13} />
          ) : (
            <ArrowUp size={15} strokeWidth={2.25} aria-hidden="true" />
          )}
        </button>
      </div>
      <UnreadableFilesNotice
        files={attachments.unreadable}
        onDismiss={attachments.dismissUnreadable}
      />
      {(error ?? attachments.notice) && (
        <div className="nara-msg-editor-error" role="alert">
          {error ?? attachments.notice}
        </div>
      )}
    </div>
  );
}

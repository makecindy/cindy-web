import type { RefObject } from 'react';
import { Paperclip, X } from 'lucide-react';
import { localizeCodedError } from '../../codedError';
import { useI18n } from '../../i18n';
import { isImeComposing } from '../../ime';
import type { ComposerSendMode } from '../../shortcuts';
import type { UsePluginCommandsResult } from '../../usePluginCommands';
import type { UseSlashCommandsResult } from '../../useSlashCommands';
import type { TaskLinkItem } from '../../useTaskLinks';
import { TaskLinkStrip } from '../TaskLinkStrip';
import { ComposerAttachmentTray, type LightboxImageTarget } from '../ComposerAttachments';
import { Spinner } from '../Spinner';
import { UnreadableFilesNotice } from '../attachments/UnreadableFilesNotice';
import {
  MarkdownComposer,
  type MarkdownComposerChangeMeta,
  type MarkdownComposerCompositionEnd,
  type MarkdownComposerHandle,
} from '../MarkdownComposer';
import type { ComposerAttachmentsController, TranslateFn } from './types';

export function NewThreadAttachButton({
  t,
  disabled,
  checking,
  onClick,
}: {
  t: TranslateFn;
  disabled: boolean;
  checking: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="nara-attach-btn nara-command-attach-btn"
      disabled={disabled}
      onClick={onClick}
      title={t('composer.attach')}
      aria-label={t('composer.attach')}
    >
      {checking ? <Spinner size={16} /> : <Paperclip size={16} />}
    </button>
  );
}

export function NewThreadModalBody({
  t,
  executorId,
  prompt,
  promptVersion,
  submitting,
  loadingRoster,
  rosterLoadError,
  error,
  sendMode,
  activeSendShortcut,
  attachments,
  slash,
  plugins,
  taskLinks,
  fileInputRef,
  composerRef,
  onClose,
  onAddFiles,
  onPromptChange,
  onPromptCompositionStart,
  onPromptCompositionEnd,
  onPlainEnterSendChange,
  onRemoveAttachment,
  onRetryAttachment,
  onPreviewImage,
  onRetryRoster,
  onSubmit,
}: {
  t: TranslateFn;
  executorId: string;
  prompt: string;
  promptVersion?: number;
  submitting: boolean;
  loadingRoster: boolean;
  rosterLoadError: string | null;
  error: string | null;
  sendMode: ComposerSendMode;
  activeSendShortcut: string;
  attachments: ComposerAttachmentsController;
  slash: UseSlashCommandsResult;
  plugins: UsePluginCommandsResult;
  taskLinks: readonly TaskLinkItem[];
  fileInputRef: RefObject<HTMLInputElement | null>;
  composerRef: RefObject<MarkdownComposerHandle | null>;
  onClose?: () => void;
  onAddFiles: (files: FileList | File[]) => void;
  onPromptChange: (nextValue: string, meta?: MarkdownComposerChangeMeta) => void;
  onPromptCompositionStart?: () => void;
  onPromptCompositionEnd?: (result: MarkdownComposerCompositionEnd) => boolean | void;
  onPlainEnterSendChange: (plainEnter: boolean) => void;
  onRemoveAttachment: (id: string) => void;
  onRetryAttachment: (id: string) => void;
  onPreviewImage: (target: LightboxImageTarget) => void;
  onRetryRoster: () => void;
  onSubmit: () => void;
}) {
  const { locale } = useI18n();
  const menu = [slash, plugins].find((entry) => entry.open);
  return (
    <div className="nara-command-body">
      {onClose && (
        <div className="nara-command-head">
          <button
            type="button"
            className="nara-command-close"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
            <span>{t('newThread.close')}</span>
          </button>
          <span className="nara-command-shortcut">
            <span className="nara-kbd">{activeSendShortcut}</span> {t('newThread.submitHint')}
          </span>
        </div>
      )}

      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        tabIndex={-1}
        disabled={submitting}
        onChange={(e) => {
          if (!submitting && e.target.files && e.target.files.length > 0) {
            onAddFiles(e.target.files);
          }
          e.target.value = '';
        }}
      />

      <MarkdownComposer
        ref={composerRef}
        className="nara-command-textarea"
        placeholder={t('newThread.promptPlaceholder')}
        ariaLabel={t('newThread.promptPlaceholder')}
        value={prompt}
        valueVersion={promptVersion}
        disabled={submitting}
        sendMode={sendMode}
        hasAttachments={attachments.count > 0 && attachments.sendable}
        ariaExpanded={Boolean(menu)}
        ariaControls={menu?.listboxId}
        ariaActiveDescendant={menu?.activeOptionId}
        slashCommands={slash.availableCommands}
        onSlashTriggerChange={slash.onTriggerChange}
        onAtTriggerChange={plugins.onTriggerChange}
        onKeyDownIntercept={(event) => {
          if (slash.onKeyDownIntercept(event) || plugins.onKeyDownIntercept(event)) return true;
          if (event.key !== 'Escape' || !onClose || isImeComposing(event)) return false;
          onClose();
          return true;
        }}
        onChange={onPromptChange}
        onCompositionStart={onPromptCompositionStart}
        onCompositionEnd={onPromptCompositionEnd}
        onPlainEnterSendChange={onPlainEnterSendChange}
        onPasteFiles={(files) => {
          if (submitting) return;
          onAddFiles(files);
        }}
        onSubmit={onSubmit}
      />

      <TaskLinkStrip items={taskLinks} />

      <ComposerAttachmentTray
        items={attachments.items}
        disabled={submitting}
        onRemove={onRemoveAttachment}
        onRetry={onRetryAttachment}
        onPreviewImage={onPreviewImage}
      />

      {onClose && (
        <div className="nara-command-body-tools">
          <NewThreadAttachButton
            t={t}
            disabled={!executorId || submitting}
            checking={attachments.checking}
            onClick={() => fileInputRef.current?.click()}
          />
        </div>
      )}

      {rosterLoadError && (
        <div
          className="nara-msg-error"
          style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}
        >
          <span>{rosterLoadError}</span>
          <button
            type="button"
            className="nara-btn-secondary"
            style={{ height: 24, padding: '0 8px', fontSize: 11.5, flexShrink: 0 }}
            disabled={loadingRoster}
            onClick={onRetryRoster}
          >
            {t('newThread.retry')}
          </button>
        </div>
      )}

      <UnreadableFilesNotice
        files={attachments.unreadable}
        onDismiss={attachments.dismissUnreadable}
      />
      {(error || attachments.notice) && (
        <div className="nara-msg-error">
          {(error ? localizeCodedError(error, t, { locale }) : null) || attachments.notice}
        </div>
      )}
    </div>
  );
}

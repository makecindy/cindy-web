import { Hash, Send, ShieldAlert } from 'lucide-react';
import { formatLocalizedBytes, useI18n } from '../../i18n';
import type { PermissionAttachments as Attachments } from '../../permissionAttachments';
import { FileGlyph } from '../FileGlyph';

const NAME_END = 10;

function FileName({ name }: { name: string }) {
  const characters = Array.from(name);
  const cut = Math.max(0, characters.length - NAME_END);
  return (
    <span className="nara-icard-attach-name" title={name}>
      <span>{characters.slice(0, cut).join('')}</span>
      <span>{characters.slice(cut).join('')}</span>
    </span>
  );
}

export function PermissionAttachments({ attachments }: { attachments: Attachments }) {
  const { t, locale } = useI18n();
  const { groupName, isExternal, threadTitle, files, totalBytes, message } = attachments;
  const filesLabel =
    files.length === 1
      ? t('thread.interaction.attachments.filesOne')
      : t('thread.interaction.attachments.files', { count: files.length });
  return (
    <div className={`nara-icard-attach${isExternal ? ' is-external' : ''}`}>
      <div className="nara-icard-attach-target">
        <div className="nara-icard-attach-line">
          <span className="nara-icard-attach-muted">
            <Send size={13} aria-hidden="true" />
            {t('thread.interaction.attachments.to')}
          </span>
          <strong>{groupName}</strong>
          {isExternal && (
            <span className="nara-icard-attach-external">
              <ShieldAlert size={12} aria-hidden="true" />
              {t('thread.interaction.attachments.external')}
            </span>
          )}
        </div>
        {threadTitle && (
          <div className="nara-icard-attach-line">
            <span className="nara-icard-attach-muted">
              <Hash size={13} aria-hidden="true" />
              {t('thread.interaction.attachments.topic')}
            </span>
            <span>{threadTitle}</span>
          </div>
        )}
        {isExternal && <p>{t('thread.interaction.attachments.externalHint')}</p>}
      </div>
      <div className="nara-icard-attach-files">
        <div className="nara-icard-attach-head">
          <span>{filesLabel}</span>
          <span>
            {t('thread.interaction.attachments.total', { size: formatLocalizedBytes(totalBytes, locale) })}
          </span>
        </div>
        <ul aria-label={filesLabel} tabIndex={files.length > 7 ? 0 : undefined}>
          {files.map((file, index) => (
            <li key={`${index}-${file.name}`} className="nara-icard-attach-file">
              <FileGlyph fileName={file.name} size={14} />
              <FileName name={file.name} />
              <span className="nara-icard-attach-size">{formatLocalizedBytes(file.size, locale)}</span>
            </li>
          ))}
        </ul>
        {message && (
          <p className="nara-icard-attach-message">
            {t('thread.interaction.attachments.message', { text: message })}
          </p>
        )}
      </div>
    </div>
  );
}

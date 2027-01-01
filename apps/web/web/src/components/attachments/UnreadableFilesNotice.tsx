import { Fragment } from 'react';
import { ChevronRight, FileLock2, X } from 'lucide-react';
import { sanitizeAttachmentFilename } from '../../attachments';
import { fileAccessHost, type UnreadableFile } from '../../fileReadability';
import { useI18n } from '../../i18n';

function MacAccessGuide({ browser, standalone }: { browser: string | null; standalone: boolean }) {
  const { t } = useI18n();
  const name = browser ?? t('composer.attachYourBrowser');
  const path = [
    t('composer.attachMacSettings'),
    t('composer.attachMacPrivacy'),
    t('composer.attachMacFolders'),
    name,
  ];
  return (
    <>
      <p>{t('composer.attachMacBlocked', { browser: name })}</p>
      <p className="nara-unreadable-path">
        {path.map((step, index) => (
          <Fragment key={step}>
            {index > 0 && <ChevronRight size={12} aria-hidden="true" />}
            <span>{step}</span>
          </Fragment>
        ))}
      </p>
      <p>
        {t('composer.attachMacAllow')}
        {standalone && ` ${t('composer.attachMacStandalone', { browser: name })}`}
      </p>
      <p className="nara-unreadable-alt">{t('composer.attachMacInstead')}</p>
    </>
  );
}

export function UnreadableFilesNotice({
  files,
  onDismiss,
}: {
  files: readonly UnreadableFile[];
  onDismiss: () => void;
}) {
  const { t } = useI18n();
  if (files.length === 0) return null;
  const host = fileAccessHost();

  return (
    <div className="nara-unreadable" role="alert">
      <FileLock2 size={15} className="nara-unreadable-icon" aria-hidden="true" />
      <div className="nara-unreadable-body">
        {(['denied', 'gone'] as const).map((reason) => {
          const names = files.flatMap((file) =>
            file.reason === reason ? [sanitizeAttachmentFilename(file.name)] : [],
          );
          if (names.length === 0) return null;
          const list = names.join(', ');
          return (
            <div key={reason} className="nara-unreadable-group">
              <p className="nara-unreadable-title" title={list}>
                {t('composer.attachErrUnreadable', { name: list })}
              </p>
              {reason === 'gone' ? (
                <p>{t('composer.attachGone')}</p>
              ) : host.isMac ? (
                <MacAccessGuide browser={host.browser} standalone={host.isStandalone} />
              ) : (
                <p>{t('composer.attachDenied')}</p>
              )}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="nara-icon-btn"
        onClick={onDismiss}
        title={t('thread.inputDismiss')}
        aria-label={t('thread.inputDismiss')}
      >
        <X size={13} />
      </button>
    </div>
  );
}

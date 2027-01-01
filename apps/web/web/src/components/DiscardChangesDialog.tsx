import { useId } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n';
import { ActionModal } from './ActionModal';

export function DiscardChangesDialog({
  onKeep,
  onDiscard,
}: {
  onKeep: () => void;
  onDiscard: () => void;
}) {
  const { t } = useI18n();
  const titleId = useId();
  return createPortal(
    <ActionModal
      variant="confirm"
      title={t('buddy.settings.discard.ask')}
      titleId={titleId}
      onClose={onKeep}
      footer={
        <>
          <button type="button" className="nara-btn-secondary" onClick={onKeep}>
            {t('common.cancel')}
          </button>
          <button type="button" className="nara-btn-danger" onClick={onDiscard}>
            {t('buddy.settings.discard.action')}
          </button>
        </>
      }
    >
      {null}
    </ActionModal>,
    document.body,
  );
}

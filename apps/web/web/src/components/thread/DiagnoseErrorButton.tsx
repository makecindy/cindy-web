import { Stethoscope } from 'lucide-react';
import { useI18n } from '../../i18n';

export function DiagnoseErrorButton({ onClick }: { onClick: () => void }) {
  const { t } = useI18n();
  const label = t('thread.diagnoseError');
  return (
    <button type="button" className="nara-input-icon-btn" title={label} aria-label={label} onClick={onClick}>
      <Stethoscope size={13} aria-hidden="true" />
    </button>
  );
}

import { ArrowDownToLine } from 'lucide-react';
import { branchSyncBlockText } from '../../branchSync';
import { useI18n } from '../../i18n';
import { Spinner } from '../Spinner';
import { OFFLINE, type BranchSync } from './useBranchSync';

export function useBranchSyncText({
  status,
  updated,
  pullBlock,
  pulling,
  problem,
  online,
}: BranchSync) {
  const { t, tp } = useI18n();
  const branch = status?.branch ?? '';
  const names = {
    branch,
    remote: status?.remote ?? 'origin',
    remoteBranch: status?.remoteBranch ?? branch,
  };
  const remote = `${names.remote}/${names.remoteBranch}`;
  const { ahead = 0, behind = 0, dirtyFiles = 0 } = status ?? {};
  const distance =
    ahead && behind
      ? t('branchSync.diverging', { remote, ahead, behind })
      : ahead
        ? tp(ahead, 'branchSync.aheadOne', 'branchSync.ahead', { remote })
        : behind
          ? tp(behind, 'branchSync.behindOne', 'branchSync.behind', { remote })
          : '';
  const block = pullBlock ?? status?.blocked;
  const blockText = block && branchSyncBlockText(block);
  const outcome =
    updated === null
      ? ''
      : updated > 0
        ? tp(updated, 'branchSync.updatedOne', 'branchSync.updated')
        : ahead
          ? tp(ahead, 'branchSync.keptAheadOne', 'branchSync.keptAhead')
          : t('branchSync.current');
  const problemKey = problem ?? (online || pulling ? null : OFFLINE);
  return {
    distance,
    action: t('branchSync.action', names),
    outcome,
    dirty: dirtyFiles ? tp(dirtyFiles, 'branchSync.dirtyOne', 'branchSync.dirty') : '',
    warning: problemKey ? t(problemKey) : blockText ? t(blockText, names) : '',
  };
}

/** The branch the task starts from against its remote, with a button that pulls it. */
export function BranchSyncRow({ sync }: { sync: BranchSync }) {
  const { t } = useI18n();
  const { distance, action, outcome, dirty, warning } = useBranchSyncText(sync);
  const { status, pulling, problem, canPull } = sync;
  if (!status && !pulling && !problem) return null;
  const summary = pulling
    ? t('branchSync.fetching')
    : outcome || distance || (!status || status.blocked ? '' : action);
  return (
    <div className="nara-branch-sync">
      <div className="nara-branch-sync-text" role="status">
        <span>{[summary, !pulling && dirty].filter(Boolean).join(' · ')}</span>
        {warning && <span className="is-warning">{warning}</span>}
      </div>
      {(status || pulling) && (
        <button
          type="button"
          className="nara-icon-btn"
          disabled={!canPull}
          aria-label={action}
          aria-busy={pulling}
          title={status?.checkedOut ? `${action}\n${t('branchSync.checkedOut')}` : action}
          onClick={sync.pull}
        >
          {pulling ? <Spinner size={14} /> : <ArrowDownToLine size={14} aria-hidden="true" />}
        </button>
      )}
    </div>
  );
}

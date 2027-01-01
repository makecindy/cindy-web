import { ArchiveRestore, Undo2 } from 'lucide-react';
import type { CheckoutReceipt } from '../../folderCheckout';
import { useI18n } from '../../i18n';
import { Spinner } from '../Spinner';
import type { FolderCheckout } from './useFolderCheckout';

/** How the last switch of the folder went, and the ways back to the changes it put aside. */
export function FolderCheckoutRow({ checkout }: { checkout: FolderCheckout }) {
  const { t, tp } = useI18n();
  const { status, busy, dialog, receipt, note, problem } = checkout;

  const describe = ({ to, hadChanges, strategy, fetchedCommits, tasks }: CheckoutReceipt) => {
    const names = tasks.filter((task) => !task.running).map((task) => task.name);
    const changes = strategy === 'stash' ? 'checkout.stashed' : 'checkout.carried';
    return [
      t('checkout.switched', { branch: to }) + (hadChanges ? t(changes) : ''),
      fetchedCommits
        ? tp(fetchedCommits, 'branchSync.updatedOne', 'branchSync.updated')
        : '',
      names.length
        ? t('checkout.sessionsContinue', { names: names.join(', '), branch: to })
        : '',
    ].filter(Boolean);
  };

  const lines = busy
    ? dialog
      ? []
      : [t('checkout.working')]
    : note
      ? [t(note)]
      : receipt
        ? describe(receipt)
        : [];
  const warning = problem && !dialog ? t(problem.key, problem.params) : '';
  const stashes = busy ? [] : (status?.stashes ?? []);
  const dirty = Boolean(status?.files.length);
  return (
    <>
      {(lines.length > 0 || warning) && (
        <div className="nara-branch-sync">
          <div className="nara-branch-sync-text" role="status">
            {lines.map((line) => (
              <span key={line}>{line}</span>
            ))}
            {warning && <span className="is-warning">{warning}</span>}
          </div>
          {busy ? (
            <Spinner size={14} />
          ) : (
            receipt && (
              <button
                type="button"
                className="nara-icon-btn"
                disabled={!checkout.ready}
                aria-label={t('checkout.undo')}
                title={t('checkout.undo')}
                onClick={checkout.undo}
              >
                <Undo2 size={14} aria-hidden="true" />
              </button>
            )
          )}
        </div>
      )}
      {stashes.map((stash) => (
        <div key={stash.id} className="nara-branch-sync">
          <div className="nara-branch-sync-text">
            <span>
              {t('checkout.savedChanges', { branch: stash.branch })}
              {stashes.length > 1 && <code> {stash.id.slice(0, 7)}</code>}
            </span>
          </div>
          <button
            type="button"
            className="nara-icon-btn"
            disabled={dirty || !checkout.ready}
            aria-label={
              stashes.length > 1
                ? `${t('checkout.restore')} ${stash.id.slice(0, 7)}`
                : t('checkout.restore')
            }
            title={dirty ? t('checkout.err.dirty') : t('checkout.restore')}
            onClick={() => checkout.restore(stash.id)}
          >
            <ArchiveRestore size={14} aria-hidden="true" />
          </button>
        </div>
      ))}
    </>
  );
}

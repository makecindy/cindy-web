import { useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CheckoutFile, CheckoutStatus } from '../../folderCheckout';
import { useI18n } from '../../i18n';
import { ActionModal } from '../ActionModal';
import { Spinner } from '../Spinner';
import type { FolderCheckout } from './useFolderCheckout';

const SHOWN_FILES = 5;
type Choice = 'carry' | 'stash' | 'worktree';

/** Asks what happens to the folder's uncommitted changes before its branch is switched. */
export function SwitchBranchDialog({
  checkout,
  branch,
  status,
  onUseWorktree,
}: {
  checkout: FolderCheckout;
  branch: string;
  status: CheckoutStatus;
  onUseWorktree: (branch: string) => void;
}) {
  const { t, tp } = useI18n();
  const id = useId();
  const { busy, holdsChoice, problem } = checkout;
  const { files, carryAllowed } = status;
  const [choice, setChoice] = useState<Choice>(carryAllowed ? 'carry' : 'stash');
  // The computer may have looked again and found that the changes no longer fit.
  useEffect(() => setChoice(carryAllowed ? 'carry' : 'stash'), [status, carryAllowed]);

  const names = { branch, current: status.current };
  const options: Array<{ value: Choice; label: string; hint: string; disabled?: boolean }> = [
    {
      value: 'carry',
      label: t('checkout.carry', names),
      hint: t(carryAllowed ? 'checkout.carryHint' : 'checkout.carryConflict', names),
      disabled: !carryAllowed,
    },
    { value: 'stash', label: t('checkout.stash'), hint: t('checkout.stashHint', names) },
    { value: 'worktree', label: t('checkout.worktree'), hint: t('checkout.worktreeHint', names) },
  ];
  const fileNote = (file: CheckoutFile) =>
    file.kind === 'new'
      ? t('checkout.newFile')
      : file.kind === 'deleted'
        ? t('checkout.deletedFile')
        : file.added || file.removed
          ? `+${file.added} −${file.removed}`
          : '';
  const idle = status.tasks.filter((task) => !task.running);

  return createPortal(
    <ActionModal
      title={t('checkout.title', names)}
      titleId={id}
      className="nara-switch-branch"
      closeLabel={t('overlay.close')}
      onClose={checkout.closeDialog}
      footer={
        <button
          type="button"
          className="nara-btn-primary"
          disabled={holdsChoice || (choice !== 'worktree' && !checkout.ready)}
          aria-busy={busy && choice !== 'worktree'}
          onClick={() =>
            choice === 'worktree' ? onUseWorktree(branch) : checkout.confirm(choice)
          }
        >
          {busy && choice !== 'worktree' && <Spinner size={13} />}
          {t(choice === 'worktree' ? 'checkout.worktree' : 'checkout.confirm')}
        </button>
      }
    >
      <p>{tp(files.length, 'checkout.dirtyOne', 'checkout.dirty', { branch: status.current })}</p>
      <ul className="nara-switch-branch-files">
        {files.slice(0, SHOWN_FILES).map((file) => (
          <li key={file.path}>
            <span title={file.path}>{file.path}</span>
            <small>{fileNote(file)}</small>
          </li>
        ))}
        {files.length > SHOWN_FILES && (
          <li>
            <small>
              {tp(files.length - SHOWN_FILES, 'checkout.moreFilesOne', 'checkout.moreFiles')}
            </small>
          </li>
        )}
      </ul>
      <fieldset className="nara-switch-branch-options" disabled={holdsChoice}>
        <legend>{t('checkout.question')}</legend>
        {options.map(({ value, label, hint, disabled }) => (
          <label key={value} className={disabled ? 'is-disabled' : undefined}>
            <input
              type="radio"
              name={id}
              value={value}
              checked={choice === value}
              disabled={disabled}
              onChange={() => setChoice(value)}
            />
            <span>
              {label}
              <small>{hint}</small>
            </span>
          </label>
        ))}
      </fieldset>
      {idle.length > 0 && (
        <p>
          {tp(idle.length, 'checkout.sessionsOne', 'checkout.sessions', {
            name: idle[0]!.name,
            branch,
          })}
        </p>
      )}
      {problem && <p role="alert">{t(problem.key, problem.params)}</p>}
    </ActionModal>,
    document.body,
  );
}

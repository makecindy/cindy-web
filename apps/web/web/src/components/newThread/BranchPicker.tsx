import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowRightLeft,
  ArrowUp,
  Check,
  FolderClosed,
  GitBranch,
  GitBranchPlus,
  TriangleAlert,
  X,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { isImeComposing } from '../../ime';
import { filterBranches } from '../../worktreeLaunch';
import { useDocumentVisible } from '../../useDocumentVisible';
import { usePopoverViewportLayout } from '../ComposerPickers';
import { Spinner } from '../Spinner';
import { useDismissableLayer } from '../useDismissableLayer';
import { BranchSyncRow, useBranchSyncText } from './BranchSyncRow';
import { FolderCheckoutRow } from './FolderCheckoutRow';
import { SwitchBranchDialog } from './SwitchBranchDialog';
import type { ThreadLaunchOptions } from './useThreadLaunchOptions';

export function BranchPicker({
  launch,
  open,
  disabled,
  onOpenChange,
}: {
  launch: ThreadLaunchOptions;
  open: boolean;
  disabled?: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const { worktree, folderBranch, sync, checkout, branches, loadBranches, selectBranch } = launch;
  const list = branches.value;

  const loadRef = useRef(() => {});
  loadRef.current = () => {
    loadBranches();
    sync.refresh();
    checkout?.refresh();
  };
  const clearRef = useRef(() => {});
  clearRef.current = () => {
    sync.clearOutcome();
    checkout?.clearOutcome();
  };
  const visible = useDocumentVisible();
  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const timer = window.setTimeout(() => searchRef.current?.focus(), 10);
    return () => {
      window.clearTimeout(timer);
      clearRef.current();
    };
  }, [open]);
  // The folder may have been switched on the computer in the meantime.
  useEffect(() => {
    if (open && visible) loadRef.current();
  }, [open, visible, sync.online]);

  // The dialog takes the place of the list, which then shows how it went.
  const asking = Boolean(checkout?.dialog);
  const askedRef = useRef(false);
  const showRef = useRef(onOpenChange);
  showRef.current = onOpenChange;
  useEffect(() => {
    if (asking || askedRef.current) showRef.current(!asking);
    askedRef.current = asking;
  }, [asking]);

  // A pressed button is disabled while the computer works and would take the focus with it.
  useEffect(() => {
    if (launch.busy && document.activeElement === document.body) {
      popoverRef.current?.focus({ preventScroll: true });
    }
  }, [launch.busy]);

  // A task on its way counts on the branch and files it was started with.
  useEffect(() => {
    if (open && disabled) onOpenChange(false);
  }, [open, disabled, onOpenChange]);

  const close = () => {
    onOpenChange(false);
    window.requestAnimationFrame(() => triggerRef.current?.focus());
  };
  useDismissableLayer({
    enabled: open,
    refs: [anchorRef],
    pointerTarget: 'document',
    escapeTarget: 'document',
    onPointerDownOutside: () => onOpenChange(false),
    onEscapeKeyDown: close,
  });

  const matches = useMemo(() => filterBranches(list?.branches ?? [], query), [list, query]);
  const { openUpward, style } = usePopoverViewportLayout(
    open,
    anchorRef,
    popoverRef,
    [
      branches.status,
      matches.length,
      Boolean(sync.status || sync.problem),
      checkout?.busy,
      checkout?.receipt?.id,
      checkout?.problem?.key,
      checkout?.status?.stashes.length,
    ].join(':'),
  );

  const pick = (branch: string | null) => {
    if (checkout?.holdsChoice) return;
    selectBranch(branch);
    close();
  };
  const { distance, warning } = useBranchSyncText(sync);
  const syncFailed = Boolean(sync.problem || sync.pullBlock);
  const switchProblem = checkout?.problem;
  const failed = syncFailed || Boolean(switchProblem);
  const title = [
    worktree
      ? t('taskWorktree.pillWorktree', { branch: worktree.sourceBranch })
      : t('taskWorktree.pillFolder', { branch: folderBranch || t('taskWorktree.detached') }),
    distance,
    syncFailed && warning,
    switchProblem && t(switchProblem.key, switchProblem.params),
  ]
    .filter(Boolean)
    .join(' · ');
  const PillIcon = worktree ? GitBranchPlus : GitBranch;

  return (
    <div className="nara-composer-picker-anchor" data-picker="branch" ref={anchorRef}>
      <button
        ref={triggerRef}
        type="button"
        className={`nara-composer-pill nara-branch-pill${open ? ' is-open' : ''}${
          worktree ? ' is-worktree' : ' is-muted'
        }`}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={title}
        title={title}
        onClick={() => onOpenChange(!open)}
      >
        <PillIcon size={14} className="nara-composer-pill-icon" aria-hidden="true" />
        <span className="nara-composer-pill-label">
          {worktree?.sourceBranch ?? (folderBranch || t('taskWorktree.detached'))}
        </span>
        {sync.pulling || checkout?.busy ? (
          <Spinner size={11} />
        ) : failed ? (
          <TriangleAlert size={11} className="nara-branch-distance" aria-hidden="true" />
        ) : (
          distance && (
            <span className="nara-branch-distance" aria-hidden="true">
              {sync.status!.behind ? <ArrowDown size={10} /> : <ArrowUp size={10} />}
              {sync.status!.behind || sync.status!.ahead}
            </span>
          )
        )}
      </button>

      {open && (
        <div
          ref={popoverRef}
          className={`nara-composer-popover nara-branch-popover${openUpward ? ' is-upward' : ''}`}
          style={style}
          tabIndex={-1}
          role="dialog"
          aria-label={t('taskWorktree.pickerLabel')}
        >
          <div className="nara-popover-search-wrap">
            <input
              ref={searchRef}
              type="text"
              className="nara-popover-search-input"
              placeholder={t('taskWorktree.search')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposing(event) || event.key !== 'Enter') return;
                event.preventDefault();
                if (query.trim() && matches[0]) pick(matches[0]);
              }}
            />
            {query && (
              <button
                type="button"
                className="nara-popover-search-clear"
                aria-label={t('threads.clearSearch')}
                onClick={() => {
                  setQuery('');
                  searchRef.current?.focus();
                }}
              >
                <X size={12} />
              </button>
            )}
          </div>

          {checkout && (
            <div className="nara-branch-checkout">
              <FolderCheckoutRow checkout={checkout} />
            </div>
          )}
          <BranchSyncRow sync={sync} />

          <div className="nara-popover-scroll" role="listbox">
            {!query.trim() && (
              <button
                type="button"
                role="option"
                aria-selected={!worktree}
                disabled={checkout?.holdsChoice}
                className={`nara-popover-row nara-branch-row${worktree ? '' : ' is-selected'}`}
                onClick={() => pick(null)}
              >
                <span className="nara-popover-row-icon">
                  <FolderClosed size={15} aria-hidden="true" />
                </span>
                <span className="nara-popover-row-body">
                  <span className="nara-popover-row-title">{t('taskWorktree.folder')}</span>
                </span>
                {folderBranch && <span className="nara-branch-tag">{folderBranch}</span>}
                {!worktree && <Check size={14} className="nara-popover-check" aria-hidden="true" />}
              </button>
            )}
            {branches.status === 'loading' ? (
              <div className="nara-popover-empty" aria-busy="true">
                <Spinner size={14} />
              </div>
            ) : branches.status === 'error' ? (
              <button
                type="button"
                className="nara-popover-empty nara-branch-retry"
                onClick={loadBranches}
              >
                {t('taskWorktree.loadFailed')}
              </button>
            ) : matches.length === 0 ? (
              <div className="nara-popover-empty">{t('taskWorktree.noMatch')}</div>
            ) : (
              <div className="nara-popover-section">
                <div className="nara-popover-section-label">{t('taskWorktree.newFrom')}</div>
                {matches.map((branch) => {
                  const selected = worktree?.sourceBranch === branch;
                  const tag =
                    branch === list?.defaultBranch
                      ? t('taskWorktree.default')
                      : branch === list?.current
                        ? t('taskWorktree.current')
                        : null;
                  return (
                    <div key={branch} className="nara-branch-line" role="none">
                      <button
                        type="button"
                        role="option"
                        aria-selected={selected}
                        disabled={checkout?.holdsChoice}
                        className={`nara-popover-row nara-branch-row${selected ? ' is-selected' : ''}`}
                        onClick={() => pick(branch)}
                      >
                        <span className="nara-popover-row-icon">
                          <GitBranchPlus size={15} aria-hidden="true" />
                        </span>
                        <span className="nara-popover-row-body">
                          <span className="nara-popover-row-title" title={branch}>
                            {branch}
                          </span>
                        </span>
                        {tag && <span className="nara-branch-tag">{tag}</span>}
                        {selected && (
                          <Check size={14} className="nara-popover-check" aria-hidden="true" />
                        )}
                      </button>
                      {checkout && branch !== folderBranch && (
                        <button
                          type="button"
                          className="nara-icon-btn"
                          disabled={!checkout.ready}
                          aria-label={t('checkout.switchFolder', { branch })}
                          title={t('checkout.switchFolder', { branch })}
                          onClick={() => checkout.pick(branch)}
                        >
                          <ArrowRightLeft size={14} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
      {checkout?.dialog && (
        <SwitchBranchDialog
          checkout={checkout}
          branch={checkout.dialog.branch}
          status={checkout.dialog.status}
          onUseWorktree={(branch) => {
            askedRef.current = false;
            selectBranch(branch);
            checkout.closeDialog();
            window.requestAnimationFrame(() => triggerRef.current?.focus());
          }}
        />
      )}
    </div>
  );
}

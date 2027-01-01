import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { isOrcaWorkerPrefsWindowUnavailable, type OrcaWorkerPermissionPreference } from '@cindy/device-link';
import { isFullAccessLeadPermissionMode, type OrcaWorkerPermissionMode } from '@cindy/maker-shared/orca-team';
import { Shield, ShieldCheck } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { ActionModal } from './ActionModal';
import { Spinner } from './Spinner';

export type WorkerPermissionChoice = 'default' | OrcaWorkerPermissionMode;

/** The permission a new Worker gets, and the default that its Lead's computer remembers for it. */
export function useOrcaWorkerPermission({
  executorId,
  leadPermissionMode,
  role,
  enabled,
}: {
  executorId: string;
  leadPermissionMode: string | null | undefined;
  /** What the shown role was last given, and whether the role was picked by hand. */
  role: { permission: OrcaWorkerPermissionMode | undefined; picked: boolean };
  enabled: boolean;
}) {
  const [choice, setChoice] = useState<WorkerPermissionChoice | null>(null);
  const [preference, setPreference] = useState<OrcaWorkerPermissionPreference | null>(null);
  const [answered, setAnswered] = useState(false);
  const [reads, setReads] = useState(0);
  const [restoring, setRestoring] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled) {
      // The computer may change its mind while it is away.
      setPreference(null);
      setAnswered(false);
      return;
    }
    let cancelled = false;
    const settle = (value?: OrcaWorkerPermissionPreference | null) => {
      if (cancelled) return;
      if (value) setPreference(value);
      setAnswered(true);
    };
    void api.getOrcaWorkerPermission(executorId).then(settle, () => settle());
    return () => {
      cancelled = true;
    };
  }, [enabled, executorId, reads]);

  const leadFullAccess =
    preference?.followsLeadPermissionDefault === true && isFullAccessLeadPermissionMode(leadPermissionMode);
  /** `null`: the computer decides and did not say how. */
  const defaultMode: OrcaWorkerPermissionMode | null = leadFullAccess
    ? 'bypassPermissions'
    : (preference?.defaultMode ?? null);
  const override = preference?.override ?? null;
  const roleMode = choice === null && (role.picked || override) ? role.permission : undefined;
  const explicit =
    choice && choice !== 'default' ? choice : leadFullAccess ? null : (roleMode ?? override);
  const mode = explicit ?? defaultMode;
  const alreadyFull =
    preference?.canSkipFullAccessConfirmation === true && preference.override === 'bypassPermissions';
  const restoreNeedsConfirmation = defaultMode === 'bypassPermissions' && !alreadyFull;

  const restore = async (): Promise<void> => {
    if (!preference || restoring) return;
    // A Lead with full access never used the override, so it stays for the other Leads.
    if (preference.override !== null && !leadFullAccess) {
      setRestoring(true);
      try {
        const next = await api.resetOrcaWorkerPermission(executorId, restoreNeedsConfirmation);
        if (next?.override !== null) throw new Error('Worker permission reset was not confirmed');
        if (!mountedRef.current) return;
        setPreference(next);
      } catch (error) {
        if (!mountedRef.current) return;
        throw error;
      } finally {
        if (mountedRef.current) {
          setRestoring(false);
          setAnswered(false);
          setReads((count) => count + 1);
        }
      }
    }
    setChoice('default');
  };

  return {
    canRestore: preference !== null && explicit !== null,
    defaultMode,
    explicit,
    mode,
    /** Under a Lead with full access, only a permission picked here differs from the default. */
    takesRolePermission: !leadFullAccess && (answered || !enabled),
    /** Until the computer had its say, only a permission picked here is certain. */
    asking: enabled && !answered && (choice === null || choice === 'default'),
    restoring,
    restoreNeedsConfirmation,
    setChoice,
    restore,
    /** The default, for a team that exists: it may have a permission of its own. */
    followsDefault: explicit === null && defaultMode !== null,
  };
}

export type OrcaWorkerPermissionState = ReturnType<typeof useOrcaWorkerPermission>;

export function OrcaWorkerPermissionSelect({
  permission,
  disabled,
  onError,
}: {
  permission: OrcaWorkerPermissionState;
  disabled: boolean;
  onError: (message: string | null) => void;
}) {
  const { t } = useI18n();
  const [confirming, setConfirming] = useState(false);
  const { canRestore, defaultMode, explicit, mode, restoring } = permission;
  const modeLabel = (value: OrcaWorkerPermissionMode) =>
    t(value === 'bypassPermissions' ? 'orca.modal.permissionFull' : 'orca.modal.permissionAuto');
  const defaultLabel = defaultMode
    ? t('orca.modal.modelDefault', { agent: modeLabel(defaultMode) })
    : t('orca.modal.permissionDefault');

  const restore = () => {
    setConfirming(false);
    onError(null);
    permission.restore().catch((error: unknown) =>
      onError(
        t(
          isOrcaWorkerPrefsWindowUnavailable(error)
            ? 'orca.modal.permissionRestoreNoWindow'
            : 'orca.modal.permissionRestoreFailed',
        ),
      ),
    );
  };

  return (
    <>
      <label
        className={`nara-orca-perm-btn ${mode === 'bypassPermissions' ? 'full' : ''}`}
        title={t('orca.modal.permissionLabel')}
      >
        {restoring ? (
          <Spinner size={13} />
        ) : mode === 'bypassPermissions' ? (
          <ShieldCheck size={13} aria-hidden="true" />
        ) : (
          <Shield size={13} aria-hidden="true" />
        )}
        <span aria-hidden="true">{explicit ? modeLabel(explicit) : defaultLabel}</span>
        <select
          aria-label={t('orca.modal.permissionLabel')}
          aria-busy={restoring}
          value={explicit ?? 'default'}
          disabled={disabled}
          onChange={(event) => {
            const next = event.target.value as WorkerPermissionChoice;
            if (restoring) return;
            if (next !== 'default') permission.setChoice(next);
            else if (!canRestore) permission.setChoice('default');
            else if (permission.restoreNeedsConfirmation) setConfirming(true);
            else restore();
          }}
        >
          <option value="default">
            {canRestore && defaultMode
              ? t('orca.modal.permissionRestore', { mode: modeLabel(defaultMode) })
              : defaultLabel}
          </option>
          <option value="auto">{modeLabel('auto')}</option>
          <option value="bypassPermissions">{modeLabel('bypassPermissions')}</option>
        </select>
      </label>
      {confirming && (
        <OrcaWorkerConfirm
          title={t('permission.fullAccess.title')}
          description={t('permission.fullAccess.desc')}
          cancelLabel={t('permission.fullAccess.keep')}
          confirmLabel={t('permission.fullAccess.confirm')}
          onCancel={() => setConfirming(false)}
          onConfirm={restore}
        />
      )}
    </>
  );
}

export function OrcaWorkerConfirm({
  title,
  description,
  cancelLabel,
  confirmLabel,
  onCancel,
  onConfirm,
}: {
  title: string;
  description: string;
  cancelLabel: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const id = useId();
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  return createPortal(
    <ActionModal
      variant="confirm"
      title={title}
      titleId={`${id}-title`}
      describedBy={`${id}-desc`}
      initialFocusRef={cancelRef}
      onClose={onCancel}
      closeOnBackdrop
      footerClassName="nara-confirm-dialog-footer-wrap"
      footer={
        <>
          <button ref={cancelRef} type="button" className="nara-btn-secondary" onClick={onCancel}>
            {cancelLabel}
          </button>
          <button type="button" className="nara-btn-danger" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <p id={`${id}-desc`} className="nara-confirm-dialog-desc">
        {description}
      </p>
    </ActionModal>,
    document.body,
  );
}

import { useEffect, useRef, useState } from 'react';
import { remoteAgentErrorCode } from '@cindy/device-link';
import { createForkRequestId, extractForkErrorCode } from '@cindy/maker-shared/fork-request';
import { useI18n, type MessageKey } from '../i18n';
import { resolveSelectedModel, type ModelSelectionState } from '../modelPicker';
import { isAnswerLost } from '../net/uncertainDelivery';
import type { ForkFailure, ForkThreadOptions, UnifiedThread } from '../types';
import { useRunnerModelCatalog } from '../useRunnerModelCatalog';
import { ActionModal } from './ActionModal';
import { ModelPicker } from './ModelPicker';
import { Spinner } from './Spinner';

const CHECK_INTERVAL_MS = 4000;

interface ForkProblem {
  message: MessageKey;
  /** The computer may still finish it, so it is asked about and never sent again. */
  unconfirmed: boolean;
  canHandOff: boolean;
}

function forkErrorMessage(error: unknown): MessageKey {
  if (error instanceof Error && remoteAgentErrorCode(error.message)) return 'messageActionBar.forkRecovery.unavailable';
  switch (extractForkErrorCode(error)) {
    case 'SOURCE_NEVER_RAN':
      return 'messageActionBar.forkErrors.sourceNeverRan';
    case 'NO_PRIOR_ASSISTANT':
      return 'messageActionBar.forkErrors.noPriorAssistant';
    case 'FORK_UNSUPPORTED_HISTORY':
    case 'UNSUPPORTED_HISTORY':
    case 'REMOTE_NOT_SUPPORTED':
      return 'messageActionBar.forkErrors.unsupportedHistory';
    case 'CODEX_FORK_STATE_UNAVAILABLE':
      return 'messageActionBar.forkErrors.codexStateUnavailable';
    case 'FORK_OUTCOME_UNKNOWN':
      return 'messageActionBar.forkErrors.outcomeUnknown';
    default:
      return 'messageActionBar.forkErrors.generic';
  }
}

function forkProblem(error: unknown, withTarget: boolean): ForkProblem {
  const { canHandOff, requestId } = (error ?? {}) as ForkFailure;
  const unconfirmed = Boolean(requestId) || isAnswerLost(error);
  return {
    message: unconfirmed
      ? 'messageActionBar.forkRecovery.pending'
      : withTarget && canHandOff
        ? 'messageActionBar.forkRecovery.modelFailed'
        : forkErrorMessage(error),
    unconfirmed,
    canHandOff: canHandOff === true,
  };
}

export function ForkSessionConfirmModal({
  thread,
  onClose,
  onConfirm,
}: {
  thread: UnifiedThread;
  onClose: () => void;
  onConfirm: (opts: ForkThreadOptions, stillWanted: () => boolean) => Promise<void>;
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<ForkProblem | null>(null);
  const [checks, setChecks] = useState(0);
  const [choosing, setChoosing] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [selection, setSelection] = useState<ModelSelectionState | null>(null);
  const confirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  /** The attempt whose answer counts. None does after the dialog closed. */
  const attemptRef = useRef(0);
  /** The request to ask about, and the message it starts from. */
  const requestRef = useRef<{ requestId?: string; fromClientId?: string }>({});
  const { catalog, loading } = useRunnerModelCatalog({
    executorId: thread.executorId,
    enabled: choosing,
    pickerOpen,
  });
  const chosen = resolveSelectedModel(selection, catalog);
  const online = thread.executorOnline;
  const unconfirmed = problem?.unconfirmed === true;
  const canChoose = problem?.canHandOff === true;

  useEffect(
    () => () => {
      attemptRef.current = -1;
    },
    [],
  );

  const run = async (opts: ForkThreadOptions) => {
    const attempt = ++attemptRef.current;
    const isCurrent = () => attemptRef.current === attempt;
    try {
      await onConfirm(opts, isCurrent);
      if (isCurrent()) onClose();
    } catch (error) {
      if (!isCurrent()) return;
      const { requestId, messageClientId } = (error ?? {}) as ForkFailure;
      if (requestId) requestRef.current.requestId = requestId;
      if (messageClientId) requestRef.current.fromClientId = messageClientId;
      const next = forkProblem(error, Boolean(opts.target));
      setProblem(next);
      if (opts.target && (next.unconfirmed || !next.canHandOff)) setChoosing(false);
      setChecks((count) => count + 1);
      setBusy(false);
    }
  };
  const start = (opts: ForkThreadOptions) => {
    requestRef.current.requestId = createForkRequestId();
    setBusy(true);
    void run({ ...opts, ...requestRef.current });
  };

  const runRef = useRef(run);
  runRef.current = run;
  useEffect(() => {
    if (!unconfirmed || !online || choosing || busy) return;
    const timer = window.setTimeout(() => void runRef.current({ checkOnly: true, requestId: requestRef.current.requestId }), CHECK_INTERVAL_MS);
    return () => window.clearTimeout(timer);
  }, [unconfirmed, online, choosing, busy, checks]);

  return (
    <ActionModal
      variant="confirm"
      title={t(choosing ? 'messageActionBar.forkRecovery.choose' : 'messageActionBar.forkConfirmTitle')}
      titleId="nara-fork-session-title"
      className={choosing ? 'nara-fork-choosing' : undefined}
      onClose={onClose}
      onEscape={() => {
        if (pickerOpen) {
          setPickerOpen(false);
          pickerRef.current?.querySelector('button')?.focus();
        } else if (!busy) onClose();
      }}
      closeDisabled={busy}
      initialFocusRef={confirmBtnRef}
      footerClassName="nara-confirm-dialog-footer-wrap"
      footer={
        <>
          <button type="button" className="nara-confirm-pill-cancel" disabled={busy} onClick={onClose}>
            {t('messageActionBar.forkCancel')}
          </button>
          {choosing ? (
            <button
              key="hand-off"
              type="button"
              className="nara-confirm-pill-primary"
              disabled={busy || !online || !chosen}
              onClick={() =>
                chosen &&
                start({
                  target: {
                    agentKind: chosen.harness.id,
                    model: chosen.harness.wireModelId || chosen.item.modelId,
                    providerId: chosen.item.providerId || null,
                    agentDeviceId: chosen.item.agentDeviceId ?? null,
                    effort: chosen.effort,
                    fastMode: chosen.speed,
                  },
                })
              }
            >
              {busy && <Spinner size={13} />}
              <span>{t('messageActionBar.forkRecovery.continue')}</span>
            </button>
          ) : (
            <>
              {!unconfirmed && (
                <button
                  key="fork"
                  ref={confirmBtnRef}
                  type="button"
                  className={canChoose ? 'nara-confirm-pill-cancel' : 'nara-confirm-pill-primary'}
                  disabled={busy}
                  onClick={() => start({})}
                >
                  {busy && <Spinner size={13} />}
                  <span>{t(canChoose ? 'newThread.retry' : 'messageActionBar.forkConfirm')}</span>
                </button>
              )}
              {canChoose && (
                <button
                  key="choose"
                  type="button"
                  className={unconfirmed ? 'nara-confirm-pill-cancel' : 'nara-confirm-pill-primary'}
                  disabled={busy}
                  onClick={() => {
                    attemptRef.current += 1;
                    setChoosing(true);
                    setPickerOpen(true);
                  }}
                >
                  {t('messageActionBar.forkRecovery.choose')}
                </button>
              )}
            </>
          )}
        </>
      }
    >
      <p className="nara-confirm-dialog-desc">
        {t(choosing ? 'messageActionBar.forkRecovery.handoff' : 'messageActionBar.forkConfirmDescription')}
      </p>
      {choosing && (
        <div ref={pickerRef} className="nara-fork-model">
          <ModelPicker
            catalog={catalog}
            selection={selection}
            loading={loading}
            disabled={busy || !online}
            homeDeviceId={thread.executorId}
            homeDeviceName={thread.executorName}
            open={pickerOpen}
            onOpenChange={setPickerOpen}
            onSelect={setSelection}
          />
        </div>
      )}
      {problem &&
        (unconfirmed ? (
          <p className="nara-fork-pending" role="status">
            {!choosing && online && <Spinner size={13} />}
            <span>
              {choosing
                ? t('messageActionBar.forkRecovery.stillPending')
                : online
                  ? t(problem.message)
                  : t('automations.action.offlineHint', { device: thread.executorName })}
            </span>
          </p>
        ) : (
          !busy &&
          (!choosing || problem.message === 'messageActionBar.forkRecovery.modelFailed') && (
            <div className="nara-action-modal-err" role="alert">
              {t(problem.message)}
            </div>
          )
        ))}
    </ActionModal>
  );
}

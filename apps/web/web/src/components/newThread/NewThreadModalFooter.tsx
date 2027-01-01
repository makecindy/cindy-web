import type { ReactNode } from 'react';
import { ArrowRight, Target } from 'lucide-react';
import type { ModelPickerCatalog, ModelSelectionState } from '../../modelPicker';
import type { SharedPermissionMode } from '../../permissionMode';
import type { RunnerDevice } from '../../types';
import { useTouchSafePress } from '../../useTouchSafePress';
import { DevicePicker, WorkdirPicker } from '../ComposerPickers';
import { PlanModeToggle } from '../composer/PlanModeToggle';
import { ModelPicker, type ModelChangeCue } from '../ModelPicker';
import { PermissionPicker } from '../PermissionPicker';
import { Spinner } from '../Spinner';
import { BranchPicker } from './BranchPicker';
import type { ThreadLaunchOptions } from './useThreadLaunchOptions';
import type { NewThreadSubmitTooltip, OpenComposerPicker, TranslateFn } from './types';

export function NewThreadModalFooter({
  t,
  availableRunners,
  executorId,
  selectedRunner,
  workingDir,
  recentDirs,
  resolveDirName,
  loadingWorkdirs,
  launch,
  catalog,
  modelSelection,
  modelLoading,
  modelChangeCue,
  showPermissionMenu,
  supportedPermissionModes,
  effectivePermissionMode,
  openPicker,
  onOpenPickerChange,
  onSelectDevice,
  onSelectWorkdir,
  onSelectModel,
  onSelectPermissionMode,
  hasSendableInput,
  submitting,
  canSubmit,
  submitTooltipId,
  submitTooltip,
  leadingAction,
  goalReady,
  goalBlocked,
  onOpenGoal,
  contextKey,
  blurContextKey,
  isComposing,
  shouldBlurEditableAfterPress,
  onSubmit,
}: {
  t: TranslateFn;
  availableRunners: RunnerDevice[];
  executorId: string;
  selectedRunner: RunnerDevice | null;
  workingDir: string;
  recentDirs: string[];
  resolveDirName: (dir: string) => string | null;
  loadingWorkdirs: boolean;
  launch: ThreadLaunchOptions;
  catalog: ModelPickerCatalog;
  modelSelection: ModelSelectionState | null;
  modelLoading: boolean;
  modelChangeCue: ModelChangeCue | null;
  showPermissionMenu: boolean;
  supportedPermissionModes: SharedPermissionMode[];
  effectivePermissionMode: SharedPermissionMode;
  openPicker: OpenComposerPicker;
  onOpenPickerChange: (next: OpenComposerPicker) => void;
  onSelectDevice: (nextId: string) => void;
  onSelectWorkdir: (nextDir: string) => void;
  onSelectModel: (next: ModelSelectionState) => void;
  onSelectPermissionMode: (next: SharedPermissionMode) => void;
  hasSendableInput: boolean;
  submitting: boolean;
  canSubmit: boolean;
  submitTooltipId: string;
  submitTooltip: NewThreadSubmitTooltip;
  leadingAction?: ReactNode;
  goalReady: boolean;
  /** Why a goal cannot start this task, or null. */
  goalBlocked: string | null;
  onOpenGoal?: () => void;
  contextKey?: string;
  blurContextKey?: string;
  isComposing?: () => boolean;
  shouldBlurEditableAfterPress?: () => boolean;
  onSubmit: () => void | Promise<void>;
}) {
  const submitPress = useTouchSafePress(onSubmit, {
    disabled: !canSubmit,
    contextKey,
    blurContextKey,
    isComposing,
    shouldBlurEditableAfterPress: shouldBlurEditableAfterPress ?? (() => true),
  });
  const modeButtons = (
    <>
      {launch.planSupported && (
        <PlanModeToggle
          enabled={launch.planMode}
          disabled={submitting}
          onToggle={() => launch.setPlanMode(!launch.planMode)}
        />
      )}
      {onOpenGoal && (
        <button
          type="button"
          className="nara-attach-btn nara-goal-open"
          aria-disabled={goalBlocked !== null || undefined}
          disabled={!goalReady}
          aria-label={t('goal.new')}
          title={goalBlocked ?? t('goal.new')}
          onClick={onOpenGoal}
        >
          <Target size={15} />
        </button>
      )}
    </>
  );
  return (
    <div className="nara-command-footer">
      <div className="nara-command-pills">
        {leadingAction}
        {leadingAction && modeButtons}
        <DevicePicker
          runners={availableRunners}
          value={executorId}
          open={openPicker === 'device'}
          onOpenChange={(next) => onOpenPickerChange(next ? 'device' : null)}
          onSelect={onSelectDevice}
        />

        <WorkdirPicker
          value={workingDir}
          recentDirs={recentDirs}
          resolveDirName={resolveDirName}
          deviceName={selectedRunner?.name}
          loading={loadingWorkdirs}
          disabled={!executorId}
          open={openPicker === 'workdir'}
          onOpenChange={(next) => onOpenPickerChange(next ? 'workdir' : null)}
          onSelect={onSelectWorkdir}
        />

        {(launch.repo || launch.worktree) && (
          <BranchPicker
            launch={launch}
            disabled={submitting}
            open={openPicker === 'branch'}
            onOpenChange={(next) => onOpenPickerChange(next ? 'branch' : null)}
          />
        )}

        <ModelPicker
          catalog={catalog}
          selection={modelSelection}
          loading={modelLoading}
          disabled={!executorId}
          changeCue={modelChangeCue}
          homeDeviceName={selectedRunner?.name || null}
          homeDeviceId={executorId || null}
          open={openPicker === 'model'}
          onOpenChange={(next) => onOpenPickerChange(next ? 'model' : null)}
          onSelect={onSelectModel}
        />

        {showPermissionMenu && (
          <PermissionPicker
            modes={supportedPermissionModes}
            value={effectivePermissionMode}
            disabled={!executorId || submitting}
            open={openPicker === 'permission'}
            onOpenChange={(next) => onOpenPickerChange(next ? 'permission' : null)}
            onSelect={onSelectPermissionMode}
          />
        )}
        {!leadingAction && modeButtons}
      </div>

      <div className="nara-command-footer-actions">
        <div className="nara-send-tooltip-wrap">
          <button
            type="button"
            className={`nara-send-circle${!hasSendableInput && !submitting ? ' is-empty' : ''}`}
            disabled={!canSubmit}
            {...submitPress}
            aria-label={t('newThread.submitHint')}
            aria-describedby={submitTooltipId}
            aria-keyshortcuts={submitTooltip.ariaShortcut ?? undefined}
          >
            {submitting ? (
              <Spinner size={14} />
            ) : (
              <ArrowRight size={15} />
            )}
          </button>
          <div id={submitTooltipId} className="nara-send-tooltip" role="tooltip">
            <span>{submitTooltip.label}</span>
            {submitTooltip.shortcut && (
              <kbd className="nara-update-kbd" aria-hidden="true">
                {submitTooltip.shortcut}
              </kbd>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

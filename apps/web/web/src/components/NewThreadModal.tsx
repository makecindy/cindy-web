import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Paperclip } from 'lucide-react';
import { api } from '../api';
import { localizeCodedError } from '../codedError';
import { isTemporaryReadError } from '../net/channelErrors';
import { useI18n } from '../i18n';
import {
  buildModelPickerCatalog,
  resolveSelectedModel,
  type AgentOption,
  type ModelSelectionState,
} from '../modelPicker';
import { normalizeWorkingDirPrefKey } from '../net/localCache';
import {
  DEFAULT_PERMISSION_MODE,
  getSupportedPermissionModes,
  resolveEffectivePermissionMode,
  type SharedPermissionMode,
} from '../permissionMode';
import { isMobileViewportWidth, MOBILE_MEDIA_QUERY } from '../responsive';
import {
  DEFAULT_COMPOSER_SEND_MODE,
  detectIsMac,
  formatShortcutForAria,
} from '../shortcuts';
import type { RunnerMetaResponse, RunnerProjectAliasesSnapshot } from '../types';
import { usePluginCommands } from '../usePluginCommands';
import { useSlashCommands } from '../useSlashCommands';
import { useTaskLinks } from '../useTaskLinks';
import {
  ImageLightbox,
  useComposerAttachments,
  type LightboxImageTarget,
} from './ComposerAttachments';
import { useVirtualKeyboardActive } from './MarkdownComposer';
import { GoalDialog } from './composer/GoalDialog';
import type { GoalDraft } from './thread/useThreadGoal';
import { PluginCommandPalette } from './composer/AtMentionPalette';
import { SlashCommandPalette } from './SlashCommandPalette';
import { useFileDropZone } from './useFileDropZone';
import { useIdempotentSend } from './useIdempotentSend';
import { useModalFocusScope } from './useModalFocusScope';
import { useRecordRunnerModelNames } from './useRecordRunnerModelNames';
import { NewThreadAttachButton, NewThreadModalBody } from './newThread/NewThreadModalBody';
import { NewThreadModalFooter } from './newThread/NewThreadModalFooter';
import { newThreadDraftStore } from '../newThreadDraftStore';
import { isRunnerReachable, selectableRunners } from '../runnerSelection';
import { createNewThreadPickerHandlers } from './newThread/pickerHandlers';
import {
  buildProjectLaunchKey,
  EMPTY_CATALOG,
  reconcileAgentSelection,
  resolveInitialExecutorId,
} from './newThread/prefs';
import { syncNewThreadSharedRefs, useNewThreadSharedRefs } from './newThread/sharedRefs';
import { createNewThreadSubmitHandler } from './newThread/submitHandler';
import type {
  NewThreadModalProps,
  NewThreadSubmitTooltip,
  OpenComposerPicker,
} from './newThread/types';
import { useModelChangeCue } from './newThread/useModelChangeCue';
import { useNewThreadDraftSync } from './newThread/useNewThreadDraftSync';
import { useProjectDirNames } from './newThread/useProjectDirNames';
import { useProjectLaunchLifecycle } from './newThread/useProjectLaunchLifecycle';
import { useRestoreNewThreadDraft } from './newThread/useRestoreNewThreadDraft';
import { useThreadLaunchOptions } from './newThread/useThreadLaunchOptions';
import { useRunnerLiveRefresh } from './newThread/useRunnerLiveRefresh';
import { useRunnerMetaHandlers } from './newThread/useRunnerMetaHandlers';
import { useRosterRetry } from './newThread/useRosterRetry';
import { useRunnerMetaHydration } from './newThread/useRunnerMetaHydration';

export type { AgentOption };
export { reconcileAgentSelection };

export function NewThreadModal({
  open: modalOpen,
  inlineHost = null,
  focusRequest = 0,
  accountScope = '',
  runners,
  threads = [],
  preferredExecutorId,
  preferredWorkingDir,
  addedPrompt,
  restoreDraft,
  sendShortcut,
  sendMode = DEFAULT_COMPOSER_SEND_MODE,
  defaultPermissionMode = DEFAULT_PERMISSION_MODE,
  onRefreshRunners,
  onDraftBusyChange,
  onConsumeAddedPrompt,
  onConsumeRestoreDraft,
  onClose,
  onCreated,
  onSubmitDraft,
}: NewThreadModalProps) {
  const { t } = useI18n();
  const [inlineArmed, setInlineArmed] = useState(!modalOpen);
  useEffect(() => setInlineArmed(!modalOpen), [modalOpen]);
  const inline = !modalOpen && inlineArmed && inlineHost !== null;
  const open = modalOpen || inline;
  const [executorId, setExecutorId] = useState<string>(() =>
    resolveInitialExecutorId(selectableRunners(runners), preferredExecutorId, preferredWorkingDir),
  );
  const availableRunners = selectableRunners(runners, [executorId, restoreDraft?.executorId]);
  const availableRunnerIdsKey = availableRunners.map((r) => r.deviceId).join(',');
  const submitTooltipId = useId();
  const [prompt, setPrompt] = useState('');
  const [promptVersion, setPromptVersion] = useState(0);
  const [plainEnterSends, setPlainEnterSends] = useState(() => sendMode !== 'mod-enter');
  const isTouchOnly = useVirtualKeyboardActive();
  const [workingDir, setWorkingDir] = useState('');
  const [recentDirs, setRecentDirs] = useState<string[]>([]);
  const [projectAliases, setProjectAliases] = useState<RunnerProjectAliasesSnapshot | null>(null);
  const [loadingWorkdirs, setLoadingWorkdirs] = useState(false);
  const [runnerMeta, setRunnerMeta] = useState<RunnerMetaResponse | null>(null);
  const [modelSelection, setModelSelection] = useState<ModelSelectionState | null>(null);
  const [permissionMode, setPermissionMode] = useState<SharedPermissionMode | null>(null);
  const [hasExplicitDraftPermission, setHasExplicitDraftPermission] = useState(false);
  const [loadingRoster, setLoadingRoster] = useState(false);
  const [loadingRemoteCatalogs, setLoadingRemoteCatalogs] = useState(false);
  const [rosterLoadError, setRosterLoadError] = useState<string | null>(null);
  const [rosterReloadNonce, setRosterReloadNonce] = useState(0);
  const [openPicker, setOpenPicker] = useState<OpenComposerPicker>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lightboxImage, setLightboxImage] = useState<LightboxImageTarget | null>(null);
  const [parkedProjectDraftCount, setParkedProjectDraftCount] = useState(0);
  const [goalDraft, setGoalDraft] = useState<(GoalDraft & { executorId: string }) | null>(null);
  const [goalRestoreNonce, setGoalRestoreNonce] = useState<number | null>(null);
  if (open && restoreDraft && restoreDraft.nonce !== goalRestoreNonce) {
    setGoalRestoreNonce(restoreDraft.nonce);
    setGoalDraft(
      restoreDraft.goal
        ? {
            objective: restoreDraft.prompt ?? '',
            maxTurns: restoreDraft.goal.maxTurns,
            executorId: restoreDraft.executorId,
          }
        : null,
    );
  } else if (!open && goalDraft) {
    setGoalDraft(null);
  }
  // Behind the goal dialog, a draft synced from elsewhere can replace the text, computer, folder or model.
  const goalLaunchRef = useRef('');
  const goalSyncedOverRef = useRef<string | null>(null);
  const writingGoal = goalDraft !== null;
  useEffect(() => {
    goalSyncedOverRef.current = null;
    if (!writingGoal || !accountScope) return undefined;
    return newThreadDraftStore.subscribe(accountScope, () => {
      goalSyncedOverRef.current ??= goalLaunchRef.current;
    });
  }, [writingGoal, accountScope]);

  const snapshot = {
    executorId,
    open,
    accountScope,
    preferredExecutorId,
    preferredWorkingDir,
    restoreDraft,
    availableRunners,
    workingDir,
    modelSelection,
    prompt,
    permissionMode,
    threads,
    openPicker,
    loadingRoster,
    onRefreshRunners,
    onDraftBusyChange,
    onConsumeRestoreDraft,
  };
  const refs = useNewThreadSharedRefs(snapshot);
  const applyExternalPrompt = useCallback(
    (nextPrompt: string) => {
      const changed = nextPrompt !== refs.prompt;
      refs.prompt = nextPrompt;
      setPrompt(nextPrompt);
      if (changed) {
        setPromptVersion((v) => v + 1);
      }
    },
    [refs],
  );
  const setters = useMemo(
    () => ({
      setExecutorId,
      setPrompt,
      applyExternalPrompt,
      setWorkingDir,
      setRecentDirs,
      setProjectAliases,
      setLoadingWorkdirs,
      setRunnerMeta,
      setModelSelection,
      setPermissionMode,
      setHasExplicitDraftPermission,
      setLoadingRoster,
      setLoadingRemoteCatalogs,
      setRosterLoadError,
      setOpenPicker,
      setSubmitting,
      setError,
      setLightboxImage,
      setParkedProjectDraftCount,
    }),
    [applyExternalPrompt],
  );

  const hasPendingRestore = Boolean(
    restoreDraft && refs.appliedRestoreNonce !== restoreDraft.nonce,
  );
  const isProjectLaunch = Boolean(open && preferredWorkingDir != null && !hasPendingRestore);
  const projectLaunchKey =
    preferredWorkingDir != null
      ? buildProjectLaunchKey(accountScope, preferredExecutorId, preferredWorkingDir)
      : null;
  const awaitingTargetExecutor =
    (isProjectLaunch &&
      !refs.appliedPreferredWorkdir &&
      refs.manualProjectRunnerId === null &&
      Boolean(preferredExecutorId) &&
      executorId !== preferredExecutorId) ||
    (hasPendingRestore &&
      Boolean(restoreDraft?.executorId) &&
      availableRunners.some((r) => r.deviceId === restoreDraft!.executorId) &&
      executorId !== restoreDraft!.executorId);
  const awaitingTargetWorkingDir =
    isProjectLaunch &&
    !refs.appliedPreferredWorkdir &&
    preferredWorkingDir != null &&
    normalizeWorkingDirPrefKey(workingDir) !== normalizeWorkingDirPrefKey(preferredWorkingDir);

  if (refs.prevAccountScopeForAttach !== accountScope) {
    refs.prevAccountScopeForAttach = accountScope;
    refs.lastAttachmentScopeKey =
      isProjectLaunch && projectLaunchKey ? projectLaunchKey : accountScope || 'anonymous';
  } else if (open) {
    refs.lastAttachmentScopeKey =
      isProjectLaunch && projectLaunchKey ? projectLaunchKey : accountScope || 'anonymous';
  }
  const attachmentScopeKey = refs.lastAttachmentScopeKey;

  const selectedRunner = useMemo(
    () => availableRunners.find((r) => r.deviceId === executorId) ?? null,
    [availableRunners, executorId],
  );
  const targetReachable = isRunnerReachable(selectedRunner);
  const attachments = useComposerAttachments({
    executorId: awaitingTargetExecutor ? '' : executorId,
    scopeKey: attachmentScopeKey,
    enabled: Boolean(executorId) && !awaitingTargetExecutor && targetReachable,
    discardOnScopeChange: false,
  });
  const pendingSend = useIdempotentSend(attachments.reuploadProtectedItems);
  const { invalidate: invalidatePendingSend } = pendingSend;
  const dropZone = useFileDropZone({
    enabled: Boolean(executorId) && !submitting,
    onDropFiles: (files) => {
      pendingSend.invalidate();
      attachments.addPickedFiles(files);
    },
  });
  const { isDragOver } = dropZone;

  syncNewThreadSharedRefs(refs, {
    ...snapshot,
    isProjectLaunch,
    attachments,
  });

  const hasPreservedDraft =
    submitting ||
    prompt.trim().length > 0 ||
    attachments.items.length > 0 ||
    parkedProjectDraftCount > 0;
  useEffect(() => {
    refs.onDraftBusyChange?.(hasPreservedDraft);
  }, [hasPreservedDraft, refs]);

  useEffect(() => {
    return () => {
      refs.onDraftBusyChange?.(false);
      const stashed = refs.stashedDraft;
      refs.stashedDraft = null;
      if (stashed?.attachments.length) {
        for (const item of stashed.attachments) {
          void api.discardUploadedAttachment(item.uploaded);
        }
      }
      for (const savedProject of refs.projectLaunchDrafts.values()) {
        for (const item of savedProject.readyAttachments) {
          void api.discardUploadedAttachment(item.uploaded);
        }
      }
      refs.projectLaunchDrafts.clear();
      refs.projectAttachmentUploadMeta.clear();
    };
  }, [refs]);

  const catalog = useMemo(
    () => (runnerMeta ? buildModelPickerCatalog(runnerMeta) : EMPTY_CATALOG),
    [runnerMeta],
  );
  const modelNameGenerations = useRecordRunnerModelNames(accountScope, executorId, runnerMeta);
  const resolvedModel = useMemo(
    () => resolveSelectedModel(modelSelection, catalog),
    [modelSelection, catalog],
  );
  const { modelChangeCue, currentShownModel } = useModelChangeCue({
    executorId,
    resolvedModel,
    isModelPickerOpen: openPicker === 'model',
    refs,
  });

  const useNonAutoSelection =
    defaultPermissionMode !== 'auto' ||
    (hasExplicitDraftPermission && permissionMode !== null && permissionMode !== 'auto');
  const supportedPermissionModes = useMemo(
    () =>
      getSupportedPermissionModes({
        harness: resolvedModel?.harness.id ?? modelSelection?.harness,
        providerId: resolvedModel?.item.providerId,
        agentDeviceId: resolvedModel?.item.agentDeviceId,
        localDeviceId: executorId,
        itemPermissionModes: resolvedModel?.item.permissionModes,
        runnerMeta,
      }),
    [resolvedModel, modelSelection?.harness, executorId, runnerMeta],
  );
  const engineSupportsAuto = supportedPermissionModes.includes('auto');
  const requestedPermissionMode: SharedPermissionMode = useMemo(() => {
    if (useNonAutoSelection) {
      return permissionMode ?? defaultPermissionMode;
    }
    if (supportedPermissionModes.length > 0 && !engineSupportsAuto && permissionMode) {
      return permissionMode;
    }
    return 'auto';
  }, [
    useNonAutoSelection,
    permissionMode,
    defaultPermissionMode,
    supportedPermissionModes.length,
    engineSupportsAuto,
  ]);
  const effectivePermissionMode = useMemo(
    () =>
      resolveEffectivePermissionMode({
        requested: requestedPermissionMode,
        supportedModes: supportedPermissionModes,
        fallback: resolvedModel?.item.defaultPermissionMode ?? null,
      }),
    [requestedPermissionMode, supportedPermissionModes, resolvedModel?.item.defaultPermissionMode],
  );
  const showPermissionMenu = useNonAutoSelection || supportedPermissionModes.length > 0;
  const rememberPermissionMode =
    useNonAutoSelection ||
    (supportedPermissionModes.length > 0 && effectivePermissionMode !== 'auto');

  const launch = useThreadLaunchOptions({
    open,
    accountScope,
    executorId: awaitingTargetExecutor ? '' : executorId,
    online: targetReachable,
    workingDir,
    resolvedModel,
    runnerMeta,
    restoreDraft,
    refs,
  });

  const targetReady =
    open && Boolean(executorId) && !awaitingTargetExecutor && !awaitingTargetWorkingDir;
  const plugins = usePluginCommands({
    enabled: targetReady,
    accountScope,
    executorId,
    workingDir,
    composerRef: refs.composerRef,
  });
  const slash = useSlashCommands({
    enabled: targetReady,
    accountScope,
    executorId,
    agentKind: resolvedModel?.harness.id ?? 'claude-code',
    workingDir: workingDir.trim() || null,
    pluginEngineActive: resolvedModel?.item.kind === 'plugin',
    agentDeviceId: resolvedModel?.item.agentDeviceId ?? null,
    composerRef: refs.composerRef,
  });

  const openerRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    if (!modalOpen) return;
    const focused = document.activeElement;
    openerRef.current = focused instanceof HTMLElement && focused !== document.body ? focused : null;
  }, [modalOpen]);
  const dismiss = () => {
    const opener = openerRef.current;
    onClose();
    requestAnimationFrame(() => {
      if (opener?.isConnected && document.activeElement === document.body) opener.focus();
    });
  };

  useModalFocusScope(
    refs.backdropRef,
    () => {
      if (lightboxImage) {
        setLightboxImage(null);
      } else if (slash.open) {
        slash.onClosePalette();
      } else if (plugins.open) {
        plugins.onClose();
      } else if (openPicker) {
        setOpenPicker(null);
      } else {
        dismiss();
      }
    },
    undefined,
    {
      enabled: modalOpen && !lightboxImage && !goalDraft,
      initialFocus: 'none',
      restoreFocus: false,
      capture: false,
      ignoreDefaultPrevented: true,
      stopEscapePropagation: false,
    },
  );

  const resolveDirName = useProjectDirNames({
    threads,
    executorId,
    projectAliases,
    platform: selectedRunner?.platform || 'darwin',
    workingDir,
    recentDirs,
  });

  const { applyMetaState, triggerWorkdirRefresh } = useRunnerMetaHandlers({
    accountScope,
    refs,
    setters,
  });

  const { isRetainedAttachmentExpired, applySyncedDraft } = useNewThreadDraftSync({
    open,
    accountScope,
    isProjectLaunch,
    submitting,
    attachments,
    refs,
    setters,
  });

  useProjectLaunchLifecycle({
    open,
    autoFocus: !inline,
    accountScope,
    executorId,
    availableRunners,
    availableRunnerIdsKey,
    isProjectLaunch,
    projectLaunchKey,
    attachmentScopeKey,
    awaitingTargetExecutor,
    preferredExecutorId,
    keepPreferredExecutor: Boolean(addedPrompt),
    restoreDraft,
    attachments,
    resetDropZone: dropZone.reset,
    clearPendingSend: pendingSend.clear,
    applySyncedDraft,
    isRetainedAttachmentExpired,
    refs,
    setters,
  });

  useEffect(() => {
    if (!addedPrompt || !isProjectLaunch) return;
    applyExternalPrompt(addedPrompt(refs.prompt));
    onConsumeAddedPrompt?.();
  }, [addedPrompt, isProjectLaunch, applyExternalPrompt, onConsumeAddedPrompt, refs]);

  useEffect(() => {
    if (inline && focusRequest > 0) refs.composerRef.current?.focus('end');
  }, [inline, focusRequest, refs]);

  useRunnerMetaHydration({
    open,
    accountScope,
    executorId,
    awaitingTargetExecutor,
    rosterReloadNonce,
    applyMetaState,
    refs,
    setters,
  });

  useRestoreNewThreadDraft({
    open,
    accountScope,
    restoreDraft,
    isProjectLaunch,
    executorId,
    availableRunners,
    attachments,
    prompt,
    workingDir,
    modelSelection,
    showPermissionMenu,
    refs,
    setters,
  });

  useRunnerLiveRefresh({
    open,
    openPicker,
    accountScope,
    executorId,
    awaitingTargetExecutor,
    threads,
    catalog,
    triggerWorkdirRefresh,
    applyMetaState,
    refs,
    setters,
  });

  const reloadsRoster = open && targetReachable && Boolean(rosterLoadError);
  const wasReachableRef = useRef(targetReachable);
  useEffect(() => {
    if (reloadsRoster && !wasReachableRef.current) setRosterReloadNonce((n) => n + 1);
    wasReachableRef.current = targetReachable;
  }, [reloadsRoster, targetReachable]);
  const rosterErrorTemporary = rosterLoadError !== null && isTemporaryReadError(rosterLoadError);
  useRosterRetry({
    enabled: reloadsRoster && rosterErrorTemporary && !awaitingTargetExecutor,
    accountScope,
    executorId,
    applyMetaState,
    setRosterLoadError,
  });

  useEffect(() => {
    if (!showPermissionMenu && openPicker === 'permission') {
      setOpenPicker(null);
    }
  }, [showPermissionMenu, openPicker]);

  const taskLinks = useTaskLinks(open ? prompt : '', { deviceId: executorId, online: targetReachable });

  if (!open) return null;

  const deferrable = Boolean(onSubmitDraft);
  const rosterPending = targetReachable || !resolvedModel;
  const rosterBlocked = rosterPending && !(resolvedModel && rosterErrorTemporary);
  const visibleRosterError =
    rosterBlocked && rosterLoadError ? t('newThread.errLoadRoster', { error: localizeCodedError(rosterLoadError, t) }) : null;
  const hasSendableInput =
    Boolean(prompt.trim()) ||
    (deferrable ? attachments.count > 0 : attachments.readyAttachments.length > 0);
  const targetSettled =
    Boolean(executorId) &&
    !visibleRosterError &&
    !submitting &&
    !launch.busy &&
    Boolean(resolvedModel);
  const canSubmit =
    targetSettled &&
    (hasSendableInput || (!launch.worktree && targetReachable)) &&
    (deferrable ? attachments.sendable : !attachments.hasUploading && !attachments.hasFailed);
  const goalBlocked =
    attachments.count > 0
      ? t('newThread.goalNoFiles')
      : launch.worktree
        ? t('newThread.goalNoWorktree')
        : launch.planMode
          ? t('newThread.goalNoPlan')
          : null;

  const goalLaunch = JSON.stringify([
    prompt,
    executorId,
    workingDir,
    effectivePermissionMode,
    modelSelection,
  ]);
  goalLaunchRef.current = goalLaunch;

  const useModEnterShortcut = !plainEnterSends || isTouchOnly || !hasSendableInput;
  const activeSendShortcut = useModEnterShortcut ? sendShortcut : 'Enter';
  const activeSendAriaShortcut = useModEnterShortcut
    ? formatShortcutForAria('Mod+Enter', detectIsMac())
    : 'Enter';

  const submitTooltip: NewThreadSubmitTooltip = launch.busy
    ? { label: t(launch.busy), shortcut: null, ariaShortcut: null }
    : attachments.checking || (attachments.hasUploading && !deferrable)
    ? { label: t('composer.attachPendingSend'), shortcut: null, ariaShortcut: null }
    : (deferrable ? !attachments.sendable : attachments.hasFailed)
      ? { label: t('composer.attachFailedSend'), shortcut: null, ariaShortcut: null }
      : {
          label: t('newThread.submitHint'),
          shortcut: activeSendShortcut,
          ariaShortcut: activeSendAriaShortcut,
        };

  const pickerHandlers = createNewThreadPickerHandlers({
    accountScope,
    executorId,
    submitting,
    catalog,
    threads,
    currentShownModel,
    attachments,
    invalidatePendingSend,
    clearPendingSend: pendingSend.clear,
    refs,
    setters,
  });

  const handleSubmit = createNewThreadSubmitHandler({
    accountScope,
    executorId,
    submitting,
    loadingRoster: loadingRoster && !resolvedModel,
    rosterLoadError: visibleRosterError,
    targetReachable,
    resolvedModel,
    modelNameGenerations,
    prompt,
    workingDir,
    rememberPermissionMode,
    effectivePermissionMode,
    selectedRunner,
    resolveDirName,
    attachments,
    pendingSend,
    slash,
    taskLinks,
    isRetainedAttachmentExpired,
    launch,
    t,
    refs,
    setters,
    onClose,
    onCreated,
    onSubmitDraft,
  });

  const closeGoal = (objective: string) => {
    setGoalDraft(null);
    const synced = goalSyncedOverRef.current !== null && prompt.trim() !== goalDraft?.objective.trim();
    const text = synced
      ? [...new Set([objective, prompt.trim()])].filter(Boolean).join('\n\n')
      : objective;
    if (text === prompt.trim()) return;
    applyExternalPrompt(text);
    pickerHandlers.handlePromptChange(text);
  };
  const startGoal = async (draft: GoalDraft) => {
    refs.lastSubmitAccepted = false;
    if (goalBlocked) setError(goalBlocked);
    else if (
      goalDraft?.executorId !== executorId ||
      (goalSyncedOverRef.current ?? goalLaunch) !== goalLaunch
    ) {
      setError(t('automationEditor.conflict'));
    } else await handleSubmit(draft);
    if (refs.lastSubmitAccepted) setGoalDraft(null);
    else closeGoal(draft.objective);
    return false;
  };

  const card = (
    <div
      ref={refs.composerCardRef}
      className={`nara-command-card ${isDragOver ? 'is-drag-over' : ''}`}
      {...dropZone.handlers}
    >
      {slash.open && slash.trigger.kind === 'slash' && (
        <SlashCommandPalette
          query={slash.trigger.query}
          commands={slash.filteredCommands}
          loading={slash.loading}
          focusedIndex={slash.focusedIndex}
          listboxId={slash.listboxId}
          onFocusedIndexChange={slash.setFocusedIndex}
          onSelect={slash.onSelectCommand}
          onClose={slash.onClosePalette}
          composerContainerRef={refs.composerCardRef}
          maxHeight={300}
        />
      )}
      {!slash.open && plugins.open && (
        <PluginCommandPalette plugins={plugins} composerContainerRef={refs.composerCardRef} />
      )}
      {isDragOver && (
        <div className="nara-composer-drop-overlay is-card" aria-hidden="true">
          <Paperclip size={16} />
          <span>{t('composer.attachDropHint')}</span>
        </div>
      )}
      <NewThreadModalBody
        key={attachmentScopeKey}
        t={t}
        executorId={executorId}
        prompt={prompt}
        promptVersion={promptVersion}
        submitting={submitting}
        loadingRoster={loadingRoster}
        rosterLoadError={visibleRosterError}
        error={error}
        sendMode={sendMode}
        activeSendShortcut={activeSendShortcut}
        attachments={attachments}
        slash={slash}
        plugins={plugins}
        taskLinks={taskLinks.items}
        fileInputRef={refs.fileInputRef}
        composerRef={refs.composerRef}
        onClose={inline ? undefined : dismiss}
        onAddFiles={(files) => {
          invalidatePendingSend();
          attachments.addPickedFiles(files);
        }}
        onPromptChange={pickerHandlers.handlePromptChange}
        onPromptCompositionStart={pickerHandlers.handlePromptCompositionStart}
        onPromptCompositionEnd={pickerHandlers.handlePromptCompositionEnd}
        onPlainEnterSendChange={setPlainEnterSends}
        onRemoveAttachment={(id) => {
          invalidatePendingSend();
          attachments.removeItem(id);
        }}
        onRetryAttachment={pickerHandlers.handleRetryAttachment}
        onPreviewImage={setLightboxImage}
        onRetryRoster={() => setRosterReloadNonce((n) => n + 1)}
        onSubmit={() => {
          void handleSubmit();
        }}
      />
      <NewThreadModalFooter
        t={t}
        availableRunners={availableRunners}
        executorId={executorId}
        selectedRunner={selectedRunner}
        workingDir={workingDir}
        recentDirs={recentDirs}
        resolveDirName={resolveDirName}
        loadingWorkdirs={loadingWorkdirs}
        launch={launch}
        catalog={catalog}
        modelSelection={modelSelection}
        modelLoading={(rosterPending && loadingRoster) || (loadingRemoteCatalogs && !resolvedModel)}
        modelChangeCue={modelChangeCue}
        showPermissionMenu={showPermissionMenu}
        supportedPermissionModes={supportedPermissionModes}
        effectivePermissionMode={effectivePermissionMode}
        openPicker={openPicker}
        onOpenPickerChange={setOpenPicker}
        onSelectDevice={pickerHandlers.handleSelectDevice}
        onSelectWorkdir={pickerHandlers.handleSelectWorkdir}
        onSelectModel={pickerHandlers.handleSelectModel}
        onSelectPermissionMode={pickerHandlers.handleSelectPermissionMode}
        hasSendableInput={hasSendableInput}
        submitting={submitting}
        canSubmit={canSubmit}
        submitTooltipId={submitTooltipId}
        submitTooltip={submitTooltip}
        leadingAction={
          inline ? (
            <NewThreadAttachButton
              t={t}
              disabled={!executorId || submitting}
              checking={attachments.checking}
              onClick={() => refs.fileInputRef.current?.click()}
            />
          ) : undefined
        }
        goalReady={targetSettled}
        goalBlocked={goalBlocked}
        onOpenGoal={
          deferrable
            ? () => {
                if (goalBlocked) setError(goalBlocked);
                else setGoalDraft({ objective: prompt.trim(), executorId });
              }
            : undefined
        }
        contextKey={`${attachmentScopeKey}\0${open ? 'open' : 'closed'}\0${promptVersion}\0${executorId}\0${workingDir}\0${effectivePermissionMode}\0${JSON.stringify(modelSelection)}\0${attachments.items.map((item) => item.localId).join('|')}`}
        blurContextKey={`${attachmentScopeKey}\0${open ? 'open' : 'closed'}`}
        isComposing={() => Boolean(refs.composerRef.current?.isComposing())}
        shouldBlurEditableAfterPress={() => refs.lastSubmitAccepted && !refs.prompt.trim()}
        onSubmit={() => handleSubmit()}
      />
    </div>
  );
  const lightbox = (
    <ImageLightbox
      target={lightboxImage}
      onClose={() => setLightboxImage(null)}
      onAnnotated={
        executorId && !submitting
          ? (file) => {
              if (!attachments.hasRoomFor(1)) return false;
              invalidatePendingSend();
              attachments.addFiles([file]);
              return true;
            }
          : undefined
      }
    />
  );
  const goalDialog = goalDraft && (
    <GoalDialog
      goal={null}
      initial={goalDraft}
      control={{ busy: !targetSettled, start: startGoal, update: startGoal }}
      onClose={closeGoal}
    />
  );

  if (inline) {
    return (
      <>
        {createPortal(card, inlineHost)}
        {lightbox}
        {goalDialog}
      </>
    );
  }

  return (
    <div
      ref={refs.backdropRef}
      className="nara-modal-backdrop nara-new-thread-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('newThread.title')}
      tabIndex={-1}
      onClick={(e) => {
        if (e.target !== e.currentTarget) return;
        const isMobile =
          typeof window !== 'undefined' &&
          (typeof window.matchMedia === 'function'
            ? window.matchMedia(MOBILE_MEDIA_QUERY).matches
            : isMobileViewportWidth(window.innerWidth));
        if (isMobile) {
          e.currentTarget.focus({ preventScroll: true });
          return;
        }
        dismiss();
      }}
    >
      {card}

      {lightbox}
      {goalDialog}
    </div>
  );
}

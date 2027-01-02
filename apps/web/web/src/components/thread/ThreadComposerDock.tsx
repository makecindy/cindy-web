import {
  useMemo,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type MutableRefObject,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type SetStateAction,
} from 'react';
import {
  AlertCircle,
  ArrowRightLeft,
  ArrowUp,
  ArrowUpRight,
  FileText,
  MonitorUp,
  Paperclip,
  Pencil,
  Play,
  RotateCcw,
  Sparkles,
  Split,
  Square,
  TimerOff,
  X,
} from 'lucide-react';
import type { SettingsNavigationTarget } from '@cindy/maker-shared/settings-navigation';
import type { ThreadPlan } from '../../agentPlan';
import {
  canSwitchFromUnavailablePiModel,
  isAcpModelNotOfferedError,
  isCompanionModelRefusal,
  isTurnPermissionPolicyUnsupportedReason,
  readUnavailablePiModel,
  localizeCodedError,
} from '../../codedError';
import type { ComposerActionButtonState } from '../../composerState';
import type { ErrorDiagnosisSource } from '../../errorDiagnosisPrompt';
import { useDraftQuote } from '../../draftQuote';
import { useI18n } from '../../i18n';
import { useInputSuggestion } from '../../inputSuggestions';
import type { LiveGeneration } from '../../liveGeneration';
import type { ModelRetryProgress } from '../../modelRetry';
import type { ThreadLiveTelemetrySource } from '../../threadSessionStore';
import type { WebPluginAuthIdentity } from '../../net/pluginOauthClient';
import type { ResolveInteractionOptions } from '../../net/runtimeContract';
import type { PendingSend } from '../../pendingSends';
import type { PendingThreadCreation } from '../../pendingThreadCreation';
import type { resolveQueuePauseState } from '../../queuePauseState';
import { formatNaraUrl } from '../../router';
import {
  detectIsMac,
  formatShortcutForAria,
  type ComposerSendMode,
} from '../../shortcuts';
import type { resolveTaskMoveFence } from '../../taskMove';
import type {
  PendingInteractionEntry,
  ThreadInputProjection,
  ThreadModelSwitchIntent,
  UnifiedThread,
} from '../../types';
import { useActionSlotGuard } from '../../useActionSlotGuard';
import { useTouchSafePress } from '../../useTouchSafePress';
import type { UseAtMentionsResult } from '../../useAtMentions';
import type { UsePluginCommandsResult } from '../../usePluginCommands';
import type { useSlashCommands } from '../../useSlashCommands';
import type { TaskLinksControl } from '../../useTaskLinks';
import { AutoContinueWaitText, type useAutoContinueWait } from '../AutoContinueWaitLabel';
import { TaskLinkStrip } from '../TaskLinkStrip';
import {
  ComposerAttachmentTray,
  type LightboxImageTarget,
  type useComposerAttachments,
} from '../ComposerAttachments';
import { UnreadableFilesNotice } from '../attachments/UnreadableFilesNotice';
import { AtMentionPalette, PluginCommandPalette } from '../composer/AtMentionPalette';
import { GoalBar } from '../composer/GoalBar';
import { PlanModeToggle } from '../composer/PlanModeToggle';
import { SessionDialogs } from '../composer/SessionDialogs';
import { CollapsedInteractionBar, InteractionCard } from '../InteractionCard';
import { useCloseAsyncQuestions } from '../interactions/useCloseAsyncQuestions';
import { LiveTokenRate } from '../LiveTokenRate';
import {
  MarkdownComposer,
  useVirtualKeyboardActive,
  type MarkdownComposerChangeMeta,
  type MarkdownComposerCompositionEnd,
  type MarkdownComposerHandle,
} from '../MarkdownComposer';
import type { MarkdownMediaContext } from '../MarkdownProse';
import { ModelPicker } from '../ModelPicker';
import { NaraLink } from '../NaraLink';
import { PermissionPicker } from '../PermissionPicker';
import { PlanDock } from '../PlanDock';
import { SlashCommandPalette } from '../SlashCommandPalette';
import { Spinner } from '../Spinner';
import {
  hasAlternativeModelForError,
  isDifferentEngineRoute,
  isDifferentModelRoute,
  useTurnPolicyFailedRoute,
  type ErrorModelRecoveryRequirement,
} from './errorModelRecovery';
import { DiagnoseErrorButton } from './DiagnoseErrorButton';
import { ThreadQueuedInputsStrip, type QueueMoveController } from './ThreadQueueStrip';
import { formatErrorMessage, formatTabCallError } from './types';
import type { useQueuedItemEditor } from './useQueuedItemEditor';
import type { OutboxActions } from './useThreadOutbox';
import type { QueueHoldControl } from './useQueueHold';
import type { SessionControls } from './useSessionControls';
import type { SafetyRefusalRecoveryState } from './useSafetyRefusalRecovery';
import type { TailNoticeControl } from './useTailNotice';
import type { ContinueInNewTaskControl } from './useContinueInNewTask';
import type { useThreadDraftBridge } from './useThreadDraftBridge';
import type { useThreadModelSwitchQueue } from './useThreadModelSwitchQueue';

export interface ThreadComposerDockProps {
  activeThread: UnifiedThread;
  replyQuote?: ReactNode;
  acceptsInput: boolean;
  /** Takes the place of the send button while there is nothing to send. */
  callButton?: ReactNode;
  canCompose: boolean;
  executorPresence: string;
  inTurn: boolean;
  isStreaming: boolean;
  awaitingTurnStart: boolean;
  isDragOver: boolean;
  chatSurfaceVisible: boolean;
  fileTabContext: MarkdownMediaContext;
  onOpenSettingsLink: (target: SettingsNavigationTarget) => Promise<boolean | void>;
  interactionEntries: PendingInteractionEntry[];
  activeInteractionEntry: PendingInteractionEntry | null;
  activeInteractionReqId: string | null;
  resolvedInteractionIndex: number;
  canCollapseInteractions: boolean;
  activeInteractionCollapsed: boolean;
  hideComposerForInteraction: boolean;
  hasComposerAuxStrip: boolean;
  setActiveInteractionId: Dispatch<SetStateAction<string | null>>;
  setInteractionsCollapsed: Dispatch<SetStateAction<boolean>>;
  onResolveInteraction: (
    requestId: string,
    decision: unknown,
    opts?: ResolveInteractionOptions,
  ) => Promise<void>;
  onShowQuestionSource?: () => void;
  authIdentity?: WebPluginAuthIdentity | null;
  onOpenRemoteDesktop?: () => void;
  onOpenHandoffLiveView?: (requestId: string, title?: string) => void;
  threadPlan: ThreadPlan | null;
  pendingCreation: PendingThreadCreation | null;
  onEditPendingCreation?: () => void;
  onRetryPendingCreation?: () => void;
  onDismissPendingCreation?: () => void;
  inputProjection: ThreadInputProjection | null;
  autoContinueWait: ReturnType<typeof useAutoContinueWait>;
  failedScheduleNotice: ReactNode;
  inputErrorText: string;
  onDiagnoseError?: (error: ErrorDiagnosisSource) => void;
  safetyRefusal: Pick<
    SafetyRefusalRecoveryState,
    | 'needsModelSwitch'
    | 'canSwitchModelAndRetry'
    | 'retrying'
    | 'onSwitchModelAndRetry'
    | 'disarmAutoRetry'
    | 'onRetryInputError'
  >;
  onCancelAutoContinue?: () => Promise<void>;
  onRetryInputError?: (
    confirmedRecoveryClientId: string | null,
    expectedTailRecoveryId?: string,
  ) => Promise<void>;
  onClearInputError?: (expectedTailRecoveryId?: string) => Promise<void>;
  tailNotice: TailNoticeControl;
  restoredQuestionsBar?: ReactNode;
  continueInNewTask: ContinueInNewTaskControl | null;
  sendError: string | null;
  setSendError: Dispatch<SetStateAction<string | null>>;
  taskMoveFence: ReturnType<typeof resolveTaskMoveFence>;
  taskMoveDeviceName: string;
  queuedPendingSends: readonly PendingSend[];
  outbox: OutboxActions;
  offlineReason: string;
  appNotRunning: boolean;
  queuePause: ReturnType<typeof resolveQueuePauseState>;
  withdrawingEditClientId: string | null;
  canWithdrawQueuedInput: boolean;
  canSteerQueuedInput: boolean;
  canRemoveQueuedInput: boolean;
  useQueueDropdownMenu: boolean;
  queueMove: QueueMoveController;
  onResumeQueue?: () => Promise<void>;
  composerBoxRef: MutableRefObject<HTMLDivElement | null>;
  composerRef: MutableRefObject<MarkdownComposerHandle | null>;
  fileInputRef: MutableRefObject<HTMLInputElement | null>;
  onComposerPointerMove: (e: ReactPointerEvent<HTMLDivElement>) => void;
  slash: ReturnType<typeof useSlashCommands>;
  attachments: ReturnType<typeof useComposerAttachments>;
  invalidatePendingSend: () => void;
  onPreviewImage: (target: LightboxImageTarget) => void;
  onDraftChange: (nextValue: string, meta?: MarkdownComposerChangeMeta) => void;
  onDraftCompositionStart?: () => void;
  onDraftCompositionEnd?: (result: MarkdownComposerCompositionEnd) => boolean | void;
  sendMode: ComposerSendMode;
  sendShortcut: string;
  modelSwitchIntent: ThreadModelSwitchIntent | null;
  liveGeneration?: LiveGeneration | null;
  telemetrySource?: ThreadLiveTelemetrySource | null;
  recoveryProgress: ModelRetryProgress | null;
  resolveActionButton: (hasText: boolean) => ComposerActionButtonState;
  sendTooltipId: string;
  onSubmit: () => Promise<void>;
  onComposerKeyDown: (event: KeyboardEvent) => boolean;
  /** The finished reply to suggest an answer to, if any. */
  suggestionRevision: number | null;
  accountScope: string;
  session: SessionControls;
  mentions: UseAtMentionsResult;
  plugins: UsePluginCommandsResult;
  taskLinks: TaskLinksControl;
  queueHold: QueueHoldControl;
  planShortcut: string | null;
  onAbort: () => Promise<void>;
  draftBridge: ReturnType<typeof useThreadDraftBridge>;
  queueEditor: ReturnType<typeof useQueuedItemEditor>;
  modelQueue: ReturnType<typeof useThreadModelSwitchQueue>;
}

export interface ThreadInteractionDockProps {
  threadId: string;
  executorId: string;
  executorOnline: boolean;
  chatSurfaceVisible: boolean;
  fileTabContext: Omit<MarkdownMediaContext, 'cacheScope'>;
  onOpenSettingsLink: (target: SettingsNavigationTarget) => Promise<boolean | void>;
  interactionEntries: readonly PendingInteractionEntry[];
  activeInteractionEntry: PendingInteractionEntry | null;
  activeInteractionReqId: string | null;
  resolvedInteractionIndex: number;
  canCollapseInteractions: boolean;
  activeInteractionCollapsed: boolean;
  hideComposerForInteraction: boolean;
  hasComposerAuxStrip: boolean;
  composerHasHiddenDraft: boolean;
  setActiveInteractionId: Dispatch<SetStateAction<string | null>>;
  setInteractionsCollapsed: Dispatch<SetStateAction<boolean>>;
  onResolveInteraction: (
    requestId: string,
    decision: unknown,
    opts?: ResolveInteractionOptions,
  ) => Promise<void>;
  onShowQuestionSource?: () => void;
  authIdentity?: WebPluginAuthIdentity | null;
  onOpenRemoteDesktop?: () => void;
  onOpenHandoffLiveView?: (requestId: string, title?: string) => void;
}

export function ThreadInteractionDock({
  threadId,
  executorId,
  executorOnline,
  chatSurfaceVisible,
  fileTabContext,
  onOpenSettingsLink,
  interactionEntries,
  activeInteractionEntry,
  activeInteractionReqId,
  resolvedInteractionIndex,
  canCollapseInteractions,
  activeInteractionCollapsed,
  hideComposerForInteraction,
  hasComposerAuxStrip,
  composerHasHiddenDraft,
  setActiveInteractionId,
  setInteractionsCollapsed,
  onResolveInteraction,
  onShowQuestionSource,
  authIdentity,
  onOpenRemoteDesktop,
  onOpenHandoffLiveView,
}: ThreadInteractionDockProps) {
  const closeQuestions = useCloseAsyncQuestions({
    threadId,
    entries: interactionEntries,
    activeRequestId: activeInteractionReqId,
    onResolve: onResolveInteraction,
    onShow: setActiveInteractionId,
  });
  if (!activeInteractionEntry) return null;
  return (
    <div
      className={`nara-interactions-wrap ${
        activeInteractionCollapsed
          ? 'is-collapsed'
          : hideComposerForInteraction
            ? hasComposerAuxStrip
              ? 'is-composer-hidden'
              : 'is-composer-hidden is-replacing-composer'
            : ''
      }`}
      data-composer-busy={composerHasHiddenDraft ? 'true' : undefined}
    >
      {activeInteractionCollapsed ? (
        <CollapsedInteractionBar
          entry={activeInteractionEntry}
          threadId={threadId}
          pendingEntries={interactionEntries}
          pendingCount={interactionEntries.length}
          onExpand={() => setInteractionsCollapsed(false)}
        />
      ) : (
        <InteractionCard
          key={`${threadId}::${activeInteractionReqId ?? `inter-${resolvedInteractionIndex}`}`}
          entry={activeInteractionEntry}
          threadId={threadId}
          executorId={executorId}
          executorOnline={executorOnline}
          active={chatSurfaceVisible}
          authIdentity={authIdentity}
          onOpenRemoteDesktop={onOpenRemoteDesktop}
          onOpenHandoffLiveView={onOpenHandoffLiveView}
          mediaContext={{
            ...fileTabContext,
            cacheScope: activeInteractionReqId ?? undefined,
            onOpenSettingsLink,
            visible: chatSurfaceVisible,
          }}
          pendingRequestIds={interactionEntries.flatMap(
            (entry) => entry.request?.requestId ?? entry.requestId ?? [],
          )}
          queueMeta={
            interactionEntries.length > 1
              ? {
                  index: resolvedInteractionIndex,
                  total: interactionEntries.length,
                  onSelect: (nextIdx) => {
                    const target = interactionEntries[nextIdx];
                    const targetId = target?.request?.requestId ?? target?.requestId ?? null;
                    setActiveInteractionId(targetId);
                  },
                  onCloseQuestions: closeQuestions.close,
                  closingQuestions: closeQuestions.closing,
                }
              : undefined
          }
          onCollapse={
            canCollapseInteractions ? () => setInteractionsCollapsed(true) : undefined
          }
          onShowSource={onShowQuestionSource}
          onResolve={onResolveInteraction}
        />
      )}
    </div>
  );
}

export function ThreadComposerDock({
  activeThread,
  acceptsInput,
  callButton,
  canCompose,
  executorPresence,
  inTurn,
  isStreaming,
  awaitingTurnStart,
  isDragOver,
  chatSurfaceVisible,
  fileTabContext,
  onOpenSettingsLink,
  interactionEntries,
  activeInteractionEntry,
  activeInteractionReqId,
  resolvedInteractionIndex,
  canCollapseInteractions,
  activeInteractionCollapsed,
  hideComposerForInteraction,
  hasComposerAuxStrip,
  setActiveInteractionId,
  setInteractionsCollapsed,
  onResolveInteraction,
  onShowQuestionSource,
  authIdentity,
  onOpenRemoteDesktop,
  onOpenHandoffLiveView,
  threadPlan,
  pendingCreation,
  onEditPendingCreation,
  onRetryPendingCreation,
  onDismissPendingCreation,
  inputProjection,
  autoContinueWait,
  failedScheduleNotice,
  inputErrorText,
  onDiagnoseError,
  safetyRefusal,
  onCancelAutoContinue,
  onRetryInputError,
  onClearInputError,
  tailNotice,
  restoredQuestionsBar,
  continueInNewTask,
  sendError,
  setSendError,
  taskMoveFence,
  taskMoveDeviceName,
  queuedPendingSends,
  outbox,
  offlineReason,
  appNotRunning,
  queuePause,
  withdrawingEditClientId,
  canWithdrawQueuedInput,
  canSteerQueuedInput,
  canRemoveQueuedInput,
  useQueueDropdownMenu,
  queueMove,
  onResumeQueue,
  composerBoxRef,
  composerRef,
  fileInputRef,
  onComposerPointerMove,
  slash,
  attachments,
  invalidatePendingSend,
  onPreviewImage,
  onDraftChange,
  onDraftCompositionStart,
  onDraftCompositionEnd,
  sendMode,
  sendShortcut,
  modelSwitchIntent,
  liveGeneration = null,
  telemetrySource = null,
  recoveryProgress,
  resolveActionButton,
  sendTooltipId,
  onSubmit,
  onComposerKeyDown,
  suggestionRevision,
  accountScope,
  session,
  mentions,
  plugins,
  taskLinks,
  queueHold,
  planShortcut,
  onAbort,
  draftBridge,
  queueEditor,
  modelQueue,
  replyQuote,
}: ThreadComposerDockProps) {
  const {
    draftRef,
    subscribeDraft,
    getDraftSnapshot,
    stashedDrafts,
    hasAnyStashedDrafts,
    handleRestoreStashedDraft: onRestoreStashedDraft,
    handleDiscardStashedDraft: onDiscardStashedDraft,
  } = draftBridge;
  const draftState = useSyncExternalStore(subscribeDraft, getDraftSnapshot);
  const [plainEnterSends, setPlainEnterSends] = useState(() => sendMode !== 'mod-enter');
  const isTouchOnly = useVirtualKeyboardActive();
  const hasDraftText = draftState.hasText;
  const draftVersion = draftState.version;
  const composerHasInput = hasDraftText || attachments.items.length > 0;
  const actionButton = resolveActionButton(hasDraftText);
  const quoted = useDraftQuote(accountScope, activeThread.id) !== null;
  const suggestion = useInputSuggestion({
    scope: accountScope,
    thread: activeThread,
    revision:
      attachments.items.length > 0 ||
      quoted ||
      withdrawingEditClientId !== null ||
      activeThread.source === 'review' ||
      activeThread.remoteHostId
        ? null
        : suggestionRevision,
    canAsk: !hasDraftText,
  });
  const isIdle = actionButton.kind === 'send' && !awaitingTurnStart && !composerHasInput;
  const composerHasHiddenDraft =
    hideComposerForInteraction &&
    (withdrawingEditClientId !== null ||
      attachments.items.length > 0 ||
      hasDraftText ||
      hasAnyStashedDrafts);
  const {
    removingClientId,
    steeringClientId,
    openQueueMenu,
    setOpenQueueMenu,
    handleEditQueuedItem: onEditQueuedItem,
    handleSteerQueuedItem: onSteerQueuedItem,
    handleRemoveQueuedItem: onRemoveQueuedItem,
  } = queueEditor;
  const {
    supportedPermissionModes,
    displayedPermissionMode,
    switchingPermission,
    canSwitchPermission,
    permissionPickerOpen,
    setPermissionPickerOpen,
    handleSelectPermissionMode: onSelectPermissionMode,
    modelCatalog,
    displayedModelSelection,
    optimisticModelSelection,
    fallbackModelDisplay,
    committedModelDisplay,
    loadingModelCatalog,
    switchingModel,
    canSwitchModel,
    isReviewThread,
    isSshCodexThread,
    committedModelRoute,
    effectiveModelRoute,
    currentModelSource,
    modelPickerOpen,
    setModelPickerOpen,
    handleSelectModel: onSelectModel,
  } = modelQueue;
  const { locale, t, tp } = useI18n();
  const menu = [slash, mentions, plugins].find((entry) => entry.open);
  const acceptsPress = useActionSlotGuard();
  const sendContextKey = `${activeThread.id}\0${draftVersion}\0${session.plan.enabled ? 'plan' : 'normal'}\0${attachments.items.map((item) => item.localId).join('|')}`;
  const sendPress = useTouchSafePress(
    () => {
      if (acceptsPress('send')) return onSubmit();
    },
    {
      disabled: actionButton.kind !== 'send' || actionButton.disabled,
      contextKey: sendContextKey,
      blurContextKey: activeThread.id,
      isComposing: () => Boolean(composerRef.current?.isComposing()),
      shouldBlurEditableAfterPress: () => !draftRef.current.trim() && !attachments.hasItems(),
    },
  );
  const stopPress = useTouchSafePress(
    () => {
      if (acceptsPress('stop')) return onAbort();
    },
    {
      disabled: actionButton.kind !== 'stop' || actionButton.disabled,
      contextKey: activeThread.id,
      shouldBlurEditableAfterPress: () => true,
    },
  );
  const useModEnterShortcut = !plainEnterSends || isTouchOnly;
  const activeSendShortcut = useModEnterShortcut ? sendShortcut : 'Enter';
  const activeSendAriaShortcut = useModEnterShortcut
    ? formatShortcutForAria('Mod+Enter', detectIsMac())
    : 'Enter';
  const sendTooltip: { label: string; shortcut: string | null; ariaShortcut: string | null } =
    !attachments.sendable
      ? {
          label: t(
            attachments.checking ? 'composer.attachPendingSend' : 'composer.attachFailedSend',
          ),
          shortcut: null,
          ariaShortcut: null,
        }
      : actionButton.mode === 'enqueue'
        ? {
            label: t('thread.queueSend'),
            shortcut: activeSendShortcut,
            ariaShortcut: activeSendAriaShortcut,
          }
        : {
            label: t('thread.send'),
            shortcut: activeSendShortcut,
            ariaShortcut: activeSendAriaShortcut,
          };

  const hasSelectableModel = modelCatalog.allItems.some((item) => !item.offline);
  const canOpenModelPicker =
    canSwitchModel &&
    hasSelectableModel &&
    !hideComposerForInteraction &&
    !taskMoveFence;

  const openModelPicker = () => {
    setPermissionPickerOpen(false);
    setModelPickerOpen(true);
  };

  const renderCompanionModelChooser = () =>
    canOpenModelPicker ? (
      <button
        type="button"
        className="nara-input-icon-btn"
        title={t('thread.companionModelChoose')}
        aria-label={t('thread.companionModelChoose')}
        onClick={openModelPicker}
      >
        <Sparkles size={13} />
      </button>
    ) : null;

  const continueInNewTaskButton = continueInNewTask && (
    <button
      type="button"
      className={`nara-input-error-pill${continueInNewTask.busy ? ' is-busy' : ''}`}
      disabled={continueInNewTask.busy || safetyRefusal.retrying || tailNotice.busy !== null}
      aria-busy={continueInNewTask.busy || undefined}
      onClick={continueInNewTask.onStart}
    >
      <Split size={12} aria-hidden="true" />
      <span>{t('thread.continueInNew')}</span>
    </button>
  );
  const continueInNewTaskNote = continueInNewTask && (
    <span className="nara-input-error-note">{t('thread.continueInNewNote')}</span>
  );

  const isInputCompanionModelRefusal = isCompanionModelRefusal(inputProjection?.error);
  const isInputTurnPolicyUnsupported = isTurnPermissionPolicyUnsupportedReason(
    inputProjection?.errorReason,
  );
  const liveTurnPolicyPersistentId =
    inputProjection?.errorInstanceId ??
    inputProjection?.errorPersistId ??
    inputProjection?.tailRecovery?.id ??
    '';
  const liveTurnPolicyEpisodeKey = isInputTurnPolicyUnsupported
    ? `${activeThread.id}\u0000live:${liveTurnPolicyPersistentId || (inputProjection?.recoveryClientId ?? '')}\u0000${inputProjection?.errorReason ?? ''}\u0000${inputProjection?.error ?? ''}`
    : null;
  const liveTurnPolicyFailedRoute = useTurnPolicyFailedRoute(
    liveTurnPolicyEpisodeKey,
    committedModelRoute,
    liveTurnPolicyPersistentId !== '',
  );
  const liveTurnPolicyRecovered =
    liveTurnPolicyEpisodeKey !== null &&
    modelSwitchIntent?.preparation !== 'failed' &&
    isDifferentEngineRoute(liveTurnPolicyFailedRoute, effectiveModelRoute, activeThread.executorId);
  const livePiModelTailRecoveryId = inputProjection?.tailRecovery?.id?.trim() ?? '';
  const livePiModelEpisodeKey = canSwitchFromUnavailablePiModel(inputProjection)
    ? `${activeThread.id}\u0000pi:${livePiModelTailRecoveryId}\u0000${inputProjection?.error ?? ''}`
    : null;
  const livePiModelFailedRoute = useTurnPolicyFailedRoute(
    livePiModelEpisodeKey,
    committedModelRoute,
    livePiModelTailRecoveryId !== '',
  );
  const canLeaveUnavailablePiModel =
    livePiModelEpisodeKey !== null &&
    (modelSwitchIntent?.preparation === 'failed' ||
      !isDifferentModelRoute(
        {
          ...livePiModelFailedRoute,
          agentKind: 'pi',
          model: readUnavailablePiModel(inputProjection?.error),
        },
        effectiveModelRoute,
        activeThread.executorId,
      ));
  const isInputModelUnavailable =
    isAcpModelNotOfferedError(inputProjection?.error) || canLeaveUnavailablePiModel;
  const recoveryRequirement: ErrorModelRecoveryRequirement | null =
    isInputTurnPolicyUnsupported && !liveTurnPolicyRecovered
      ? 'different-engine'
      : isInputModelUnavailable
        ? 'different-route'
        : null;
  const recoveryCurrentRoute =
    recoveryRequirement === 'different-engine' ? liveTurnPolicyFailedRoute : effectiveModelRoute;
  const hasRecoveryAlternative = useMemo(
    () =>
      canOpenModelPicker &&
      recoveryRequirement !== null &&
      hasAlternativeModelForError({
        catalog: modelCatalog,
        selection: displayedModelSelection,
        currentSource: currentModelSource,
        currentRoute: recoveryCurrentRoute,
        localDeviceId: activeThread.executorId,
        requirement: recoveryRequirement,
      }),
    [
      canOpenModelPicker,
      recoveryRequirement,
      modelCatalog,
      displayedModelSelection,
      currentModelSource,
      recoveryCurrentRoute,
      activeThread.executorId,
    ],
  );
  const showChooseAnotherModel =
    Boolean(inputProjection?.error) &&
    !autoContinueWait &&
    !safetyRefusal.canSwitchModelAndRetry &&
    !isInputCompanionModelRefusal &&
    hasRecoveryAlternative;

  const composerPlaceholder = appNotRunning
    ? t('thread.composerAppNotRunningPlaceholder', { device: activeThread.executorName })
    : activeThread.executorOnline
      ? session.plan.enabled
        ? t('composerMode.planPlaceholder')
        : isStreaming
          ? t('thread.composerInTurnPlaceholder')
          : t('thread.composerPlaceholder')
      : executorPresence === 'checking'
        ? t('thread.composerCheckingPlaceholder', { device: activeThread.executorName })
        : t('thread.composerOfflinePlaceholder', { device: activeThread.executorName });

  return (
    <>
      <ThreadInteractionDock
        threadId={activeThread.id}
        executorId={activeThread.executorId}
        executorOnline={activeThread.executorOnline}
        chatSurfaceVisible={chatSurfaceVisible}
        fileTabContext={fileTabContext}
        onOpenSettingsLink={onOpenSettingsLink}
        interactionEntries={interactionEntries}
        activeInteractionEntry={activeInteractionEntry}
        activeInteractionReqId={activeInteractionReqId}
        resolvedInteractionIndex={resolvedInteractionIndex}
        canCollapseInteractions={canCollapseInteractions}
        activeInteractionCollapsed={activeInteractionCollapsed}
        hideComposerForInteraction={hideComposerForInteraction}
        hasComposerAuxStrip={hasComposerAuxStrip}
        composerHasHiddenDraft={composerHasHiddenDraft}
        setActiveInteractionId={setActiveInteractionId}
        setInteractionsCollapsed={setInteractionsCollapsed}
        onResolveInteraction={onResolveInteraction}
        onShowQuestionSource={onShowQuestionSource}
        authIdentity={authIdentity}
        onOpenRemoteDesktop={onOpenRemoteDesktop}
        onOpenHandoffLiveView={onOpenHandoffLiveView}
      />

      <div
        className={`nara-composer-outer ${
          hideComposerForInteraction
            ? hasComposerAuxStrip
              ? 'is-aux-only'
              : 'is-hidden-by-interaction'
            : ''
        }`}
        hidden={hideComposerForInteraction && !hasComposerAuxStrip}
        aria-hidden={hideComposerForInteraction && !hasComposerAuxStrip ? true : undefined}
        onPointerMove={onComposerPointerMove}
      >
        <GoalBar
          key={`goal:${activeThread.id}`}
          control={session.goal}
          hidden={hideComposerForInteraction || Boolean(taskMoveFence)}
          disabled={!acceptsInput}
          onEdit={session.actions.openGoalDialog}
        />
        <PlanDock
          key={activeThread.id}
          plan={threadPlan}
          running={inTurn}
          hidden={hideComposerForInteraction}
        />
        {restoredQuestionsBar}
        {pendingCreation?.status === 'error' && pendingCreation.error && (
          <div className="nara-msg-error nara-input-error-bar" role="alert">
            <span className="nara-input-error-text">
              <AlertCircle size={14} className="nara-input-error-icon" />
              <span>{localizeCodedError(pendingCreation.error, t, { locale })}</span>
            </span>
            <span className="nara-input-error-actions">
              {onEditPendingCreation && (
                <button
                  type="button"
                  className="nara-input-icon-btn"
                  title={t('thread.inputEdit')}
                  aria-label={t('thread.inputEdit')}
                  onClick={onEditPendingCreation}
                >
                  <Pencil size={13} />
                </button>
              )}
              {onRetryPendingCreation && activeThread.executorOnline && (
                <button
                  type="button"
                  className="nara-input-icon-btn"
                  title={t('thread.inputRetry')}
                  aria-label={t('thread.inputRetry')}
                  onClick={onRetryPendingCreation}
                >
                  <RotateCcw size={13} />
                </button>
              )}
              {onDismissPendingCreation && (
                <button
                  type="button"
                  className="nara-input-icon-btn"
                  title={t('thread.inputDismiss')}
                  aria-label={t('thread.inputDismiss')}
                  onClick={onDismissPendingCreation}
                >
                  <X size={13} />
                </button>
              )}
            </span>
          </div>
        )}
        {inputProjection?.error && (
          <div
            className={`nara-msg-error nara-input-error-bar${
              autoContinueWait ? ' is-auto-continue' : ''
            }${safetyRefusal.canSwitchModelAndRetry || showChooseAnotherModel || continueInNewTask ? ' has-pill-action' : ''}`}
            role={autoContinueWait ? 'status' : 'alert'}
            data-auto-continue={autoContinueWait?.kind}
          >
            {autoContinueWait ? (
              <AutoContinueWaitText wait={autoContinueWait} error={inputErrorText} />
            ) : (
              <span className="nara-input-error-text">
                <AlertCircle size={14} className="nara-input-error-icon" />
                <span>
                  {inputErrorText}
                  {continueInNewTaskNote}
                </span>
              </span>
            )}
            <span className="nara-input-error-actions">
              {!autoContinueWait &&
                isInputCompanionModelRefusal &&
                renderCompanionModelChooser()}
              {autoContinueWait && onCancelAutoContinue && activeThread.executorOnline && (
                <button
                  type="button"
                  className="nara-input-icon-btn"
                  title={t('thread.autoContinue.cancel')}
                  aria-label={t('thread.autoContinue.cancel')}
                  onClick={() =>
                    void onCancelAutoContinue().catch((err) =>
                      setSendError(formatErrorMessage(err)),
                    )
                  }
                >
                  <TimerOff size={13} />
                </button>
              )}
              {safetyRefusal.canSwitchModelAndRetry && (
                <button
                  type="button"
                  className={`nara-input-error-pill${
                    switchingModel || safetyRefusal.retrying ? ' is-busy' : ''
                  }`}
                  disabled={switchingModel || safetyRefusal.retrying}
                  onClick={safetyRefusal.onSwitchModelAndRetry}
                >
                  <ArrowRightLeft size={12} aria-hidden="true" />
                  <span>{t('thread.switchModelAndRetry')}</span>
                </button>
              )}
              {showChooseAnotherModel && (
                <button
                  type="button"
                  className={`nara-input-error-pill${switchingModel ? ' is-busy' : ''}`}
                  disabled={switchingModel}
                  onClick={openModelPicker}
                >
                  <ArrowRightLeft size={12} aria-hidden="true" />
                  <span>{t('thread.chooseAnotherModel')}</span>
                </button>
              )}
              {continueInNewTaskButton}
              {!safetyRefusal.needsModelSwitch &&
                !isInputTurnPolicyUnsupported &&
                Boolean(inputProjection.errorRetryText) &&
                onRetryInputError &&
                acceptsInput && (
                  <button
                    type="button"
                    className={`nara-input-icon-btn${safetyRefusal.retrying ? ' is-retrying' : ''}`}
                    disabled={
                      switchingModel ||
                      Boolean(optimisticModelSelection) ||
                      safetyRefusal.retrying ||
                      continueInNewTask?.busy
                    }
                    aria-busy={safetyRefusal.retrying || undefined}
                    title={t('thread.inputRetry')}
                    aria-label={t('thread.inputRetry')}
                    onClick={() => {
                      safetyRefusal.onRetryInputError(
                        inputProjection.recoveryClientId ?? null,
                        inputProjection.tailRecovery?.id,
                      );
                    }}
                  >
                    <RotateCcw size={13} />
                  </button>
                )}
              {!autoContinueWait && onDiagnoseError && (
                <DiagnoseErrorButton
                  onClick={() =>
                    onDiagnoseError({
                      message: inputErrorText,
                      details: inputProjection.error ?? '',
                      reason: inputProjection.errorReason,
                    })
                  }
                />
              )}
              {onClearInputError && activeThread.executorOnline && (
                <button
                  type="button"
                  className="nara-input-icon-btn"
                  disabled={continueInNewTask?.busy}
                  title={t('thread.inputDismiss')}
                  aria-label={t('thread.inputDismiss')}
                  onClick={() => {
                    safetyRefusal.disarmAutoRetry();
                    const expectedTailRecoveryId = inputProjection.tailRecovery?.id;
                    void onClearInputError(expectedTailRecoveryId).catch((err) => {
                      setSendError(formatTabCallError(err, t('account.signOutReloadOtherTabs')));
                    });
                  }}
                >
                  <X size={13} />
                </button>
              )}
            </span>
          </div>
        )}
        {tailNotice.notice && (
          <div
            className={`nara-msg-error nara-input-error-bar${continueInNewTask ? ' has-pill-action' : ''}`}
            role="alert"
          >
            <span className="nara-input-error-text">
              <AlertCircle size={14} className="nara-input-error-icon" />
              <span>
                {tailNotice.notice.error
                  ? localizeCodedError(tailNotice.notice.error.text, t, {
                      locale,
                      reason: tailNotice.notice.error.reason,
                      hasAttachments: tailNotice.notice.error.hasAttachments,
                    })
                  : t('thread.tail.interrupted')}
                {continueInNewTaskNote}
              </span>
            </span>
            <span className="nara-input-error-actions">
              {continueInNewTaskButton}
              {tailNotice.notice.prompt && (
                <button
                  type="button"
                  className={`nara-input-icon-btn${
                    tailNotice.busy === 'continue' ? ' is-retrying' : ''
                  }`}
                  disabled={
                    tailNotice.busy !== null ||
                    continueInNewTask?.busy ||
                    !tailNotice.canContinue ||
                    Boolean(optimisticModelSelection)
                  }
                  aria-busy={tailNotice.busy === 'continue' || undefined}
                  title={t('thread.tail.continue')}
                  aria-label={t('thread.tail.continue')}
                  onClick={tailNotice.onContinue}
                >
                  <Play size={13} />
                </button>
              )}
              {tailNotice.notice.error && onDiagnoseError && (
                <DiagnoseErrorButton
                  onClick={() => {
                    const { text, reason } = tailNotice.notice!.error!;
                    onDiagnoseError({
                      message: localizeCodedError(text, t, { locale, reason }),
                      details: text,
                      reason,
                    });
                  }}
                />
              )}
              <button
                type="button"
                className={`nara-input-icon-btn${
                  tailNotice.busy === 'dismiss' ? ' is-retrying' : ''
                }`}
                disabled={tailNotice.busy !== null || continueInNewTask?.busy}
                aria-busy={tailNotice.busy === 'dismiss' || undefined}
                title={t('thread.tail.ignore')}
                aria-label={t('thread.tail.ignore')}
                onClick={tailNotice.onDismiss}
              >
                <X size={13} />
              </button>
            </span>
          </div>
        )}
        {failedScheduleNotice}
        {stashedDrafts.length > 0 && (
          <div className="nara-stashed-drafts" role="list">
            {[...stashedDrafts].reverse().map((stashed) => {
              const previewText =
                stashed.text.trim() ||
                (stashed.attachments.length > 0
                  ? tp(
                      stashed.attachments.length,
                      'thread.queueAttachmentCountOne',
                      'thread.queueAttachmentCount',
                    )
                  : (stashed.replyQuote?.excerpt ?? ''));
              return (
                <div key={stashed.id} className="nara-stashed-draft-row" role="listitem">
                  <button
                    type="button"
                    className="nara-stashed-draft-main"
                    disabled={
                      withdrawingEditClientId !== null ||
                      Boolean(taskMoveFence) ||
                      attachments.hasUploading ||
                      attachments.hasFailed
                    }
                    onClick={() => onRestoreStashedDraft(stashed)}
                    title={t('thread.draftRestore')}
                  >
                    <span className="nara-stashed-draft-badge">
                      <FileText size={11} />
                      <span>{t('thread.draftLabel')}</span>
                    </span>
                    <span className="nara-stashed-draft-text">{previewText}</span>
                    {Boolean(stashed.text.trim()) && stashed.attachments.length > 0 && (
                      <span className="nara-input-queue-item-files">
                        <Paperclip size={10} />
                        <span>{stashed.attachments.length}</span>
                      </span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="nara-input-icon-btn"
                    title={t('thread.draftDiscard')}
                    aria-label={t('thread.draftDiscard')}
                    onClick={() => onDiscardStashedDraft(stashed.id)}
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>
        )}
        <UnreadableFilesNotice
          files={attachments.unreadable}
          onDismiss={attachments.dismissUnreadable}
        />
        {(sendError || attachments.notice) && (
          <div
            className={`nara-msg-error ${isCompanionModelRefusal(sendError) ? 'nara-input-error-bar' : ''}`}
            style={{ marginBottom: hideComposerForInteraction ? 0 : 8 }}
          >
            {isCompanionModelRefusal(sendError) ? (
              <>
                <span className="nara-input-error-text">{t('thread.companionModelRequired')}</span>
                <span className="nara-input-error-actions">{renderCompanionModelChooser()}</span>
              </>
            ) : (
              (sendError ? localizeCodedError(sendError, t, { locale }) : null) || attachments.notice
            )}
          </div>
        )}
        {taskMoveFence && (
          <div
            className={`nara-task-move-notice ${taskMoveFence.state === 'moving' ? 'is-moving' : ''}`}
            role="status"
          >
            <MonitorUp
              size={14}
              strokeWidth={1.9}
              className="nara-task-move-notice-icon"
              aria-hidden="true"
            />
            <span className="nara-task-move-notice-text">
              {t(taskMoveFence.state === 'moved' ? 'thread.taskMoved' : 'thread.taskMoving', {
                device: taskMoveDeviceName,
              })}
            </span>
            {taskMoveFence.destinationThreadKey && (
              <NaraLink
                className="nara-input-icon-btn nara-task-move-notice-link"
                href={formatNaraUrl(
                  {
                    kind: 'threads',
                    statusMode: 'active',
                    threadId: taskMoveFence.destinationThreadKey,
                  },
                  window.location.search,
                )}
                title={t('thread.taskMoveOpen', { device: taskMoveDeviceName })}
                aria-label={t('thread.taskMoveOpen', { device: taskMoveDeviceName })}
              >
                <ArrowUpRight size={13} />
              </NaraLink>
            )}
          </div>
        )}
        {inputProjection && (
          <ThreadQueuedInputsStrip
            key={activeThread.id}
            inputProjection={inputProjection}
            queuedPendingSends={queuedPendingSends}
            outbox={outbox}
            offlineReason={offlineReason}
            queuePause={queuePause}
            isStreaming={isStreaming}
            acceptsInput={acceptsInput}
            executorOnline={activeThread.executorOnline}
            withdrawingEditClientId={withdrawingEditClientId}
            removingClientId={removingClientId}
            steeringClientId={steeringClientId}
            hasUploadingAttachments={attachments.hasUploading}
            hasFailedAttachments={attachments.hasFailed}
            canWithdrawQueuedInput={canWithdrawQueuedInput}
            canSteerQueuedInput={canSteerQueuedInput}
            canRemoveQueuedInput={canRemoveQueuedInput}
            useQueueDropdownMenu={useQueueDropdownMenu}
            openQueueMenu={openQueueMenu}
            setOpenQueueMenu={setOpenQueueMenu}
            queueMove={queueMove}
            queueHold={queueHold}
            onResumeQueue={onResumeQueue}
            onEditQueuedItem={onEditQueuedItem}
            onSteerQueuedItem={onSteerQueuedItem}
            onRemoveQueuedItem={onRemoveQueuedItem}
            setSendError={setSendError}
          />
        )}
        <div
          ref={composerBoxRef}
          className={`nara-composer-box nara-dock ${session.plan.enabled ? 'is-planning' : ''} ${
            permissionPickerOpen ||
            modelPickerOpen ||
            slash.open ||
            mentions.open ||
            plugins.open ||
            switchingModel ||
            switchingPermission
              ? 'is-engaged'
              : ''
          } ${isDragOver ? 'is-drag-over' : ''} ${
            hideComposerForInteraction ? 'is-hidden-by-interaction' : ''
          } ${taskMoveFence ? 'is-task-moved' : ''}`}
          hidden={hideComposerForInteraction || Boolean(taskMoveFence)}
          inert={hideComposerForInteraction || Boolean(taskMoveFence) || undefined}
          aria-hidden={hideComposerForInteraction || taskMoveFence ? true : undefined}
          data-composer-busy={
            withdrawingEditClientId !== null ||
            attachments.items.length > 0 ||
            hasDraftText ||
            hasAnyStashedDrafts
              ? 'true'
              : undefined
          }
        >
          {slash.open && slash.trigger.kind === 'slash' && (
            <SlashCommandPalette
              query={slash.trigger.query}
              commands={slash.filteredCommands}
              loading={slash.loading}
              showBuddyNewHint={Boolean(activeThread.isBuddyThread)}
              focusedIndex={slash.focusedIndex}
              listboxId={slash.listboxId}
              onFocusedIndexChange={slash.setFocusedIndex}
              onSelect={slash.onSelectCommand}
              onClose={slash.onClosePalette}
              composerContainerRef={composerBoxRef}
            />
          )}
          {!slash.open && (mentions.open || mentions.noMatch) && (
            <AtMentionPalette mentions={mentions} composerContainerRef={composerBoxRef} />
          )}
          {!slash.open && plugins.open && (
            <PluginCommandPalette plugins={plugins} composerContainerRef={composerBoxRef} />
          )}
          {isDragOver && (
            <div className="nara-composer-drop-overlay is-card" aria-hidden="true">
              <Paperclip size={15} />
              <span>{t('composer.attachDropHint')}</span>
            </div>
          )}
          {replyQuote}
          <div className="nara-dock-body">
            <ComposerAttachmentTray
              items={attachments.items}
              onRemove={(id) => {
                invalidatePendingSend();
                attachments.removeItem(id);
              }}
              onRetry={attachments.retryItem}
              onPreviewImage={onPreviewImage}
            />
            <TaskLinkStrip items={taskLinks.items} />
            <input
              ref={fileInputRef}
              type="file"
              multiple
              hidden
              tabIndex={-1}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  invalidatePendingSend();
                  attachments.addPickedFiles(e.target.files);
                }
                e.target.value = '';
              }}
            />
            <MarkdownComposer
              key={activeThread.id}
              ref={composerRef}
              className="nara-composer-textarea"
              placeholder={composerPlaceholder}
              ariaLabel={composerPlaceholder}
              value={draftRef.current}
              valueVersion={draftVersion}
              disabled={!canCompose}
              sendMode={sendMode}
              hasAttachments={attachments.count > 0 && attachments.sendable}
              ariaExpanded={Boolean(menu)}
              ariaControls={menu?.listboxId}
              ariaActiveDescendant={menu?.activeOptionId}
              slashCommands={slash.availableCommands}
              onSlashTriggerChange={slash.onTriggerChange}
              onAtTriggerChange={(trigger) => {
                mentions.onTriggerChange(trigger);
                plugins.onTriggerChange(trigger);
              }}
              onKeyDownIntercept={onComposerKeyDown}
              onChange={onDraftChange}
              onCompositionStart={onDraftCompositionStart}
              onCompositionEnd={onDraftCompositionEnd}
              onPlainEnterSendChange={setPlainEnterSends}
              onPasteFiles={(files) => {
                invalidatePendingSend();
                attachments.addPickedFiles(files);
              }}
              onSubmit={() => {
                void onSubmit();
              }}
              suggestion={suggestion.text}
              onDismissSuggestion={suggestion.dismiss}
            />
          </div>
          <div className="nara-dock-tools">
            <div className="nara-dock-controls">
              <button
                type="button"
                className="nara-attach-btn"
                disabled={!canCompose}
                onClick={() => fileInputRef.current?.click()}
                title={t('composer.attach')}
                aria-label={t('composer.attach')}
              >
                {attachments.checking ? <Spinner size={15} /> : <Paperclip size={15} />}
              </button>
              {session.plan.available && (
                <PlanModeToggle
                  enabled={session.plan.enabled}
                  shortcut={planShortcut}
                  onToggle={session.plan.toggle}
                />
              )}
              <PermissionPicker
                modes={supportedPermissionModes}
                value={displayedPermissionMode}
                switching={switchingPermission}
                disabled={!canSwitchPermission}
                disabledTitle={
                  isReviewThread ? t('thread.permissionSwitchLockedReview') : null
                }
                open={permissionPickerOpen}
                onOpenChange={(next) => {
                  setPermissionPickerOpen(next);
                  if (next) setModelPickerOpen(false);
                }}
                onSelect={onSelectPermissionMode}
              />
              <ModelPicker
                catalog={modelCatalog}
                selection={displayedModelSelection}
                fallbackDisplay={fallbackModelDisplay}
                committedDisplay={committedModelDisplay}
                preparationStatus={
                  optimisticModelSelection ? undefined : modelSwitchIntent?.preparation
                }
                preparationError={
                  optimisticModelSelection
                    ? null
                    : (modelSwitchIntent?.preparationError ?? null)
                }
                loading={loadingModelCatalog}
                switching={switchingModel}
                disabled={!canSwitchModel}
                disabledTitle={
                  isReviewThread
                    ? t('thread.modelSwitchLockedReview')
                    : isSshCodexThread
                      ? t('thread.modelSwitchLockedSshCodex')
                      : null
                }
                homeDeviceName={activeThread.executorName || null}
                homeDeviceId={activeThread.executorId || null}
                currentSource={currentModelSource}
                open={modelPickerOpen}
                onOpenChange={(next) => {
                  setModelPickerOpen(next);
                  if (next) setPermissionPickerOpen(false);
                }}
                onSelect={onSelectModel}
              />
            </div>

            <LiveTokenRate
              key={`live-rate:${activeThread.id}`}
              threadId={activeThread.id}
              agentKind={activeThread.agentKind ?? undefined}
              generation={liveGeneration}
              telemetrySource={telemetrySource}
              paused={Boolean(recoveryProgress)}
              active={inTurn && executorPresence === 'online' && !activeInteractionEntry}
              visible={chatSurfaceVisible}
            />

            <div
              className={`nara-dock-action${
                isIdle && !callButton
                  ? ' is-idle'
                  : ''
              }`}
            >
              {actionButton.kind === 'stop' ? (
                <button
                  type="button"
                  className="nara-stop-circle"
                  {...stopPress}
                  disabled={actionButton.disabled}
                  title={actionButton.loading ? t('thread.stoppingTitle') : t('thread.stopTitle')}
                  aria-label={t('thread.stop')}
                >
                  {actionButton.loading ? (
                    <Spinner size={14} />
                  ) : (
                    <Square size={9} fill="currentColor" />
                  )}
                </button>
              ) : isIdle && callButton ? (
                callButton
              ) : (
                <div className="nara-send-tooltip-wrap">
                  <button
                    type="button"
                    className="nara-send-circle"
                    {...sendPress}
                    disabled={actionButton.disabled}
                    aria-label={
                      actionButton.mode === 'enqueue' ? t('thread.queueSend') : t('thread.send')
                    }
                    aria-describedby={sendTooltipId}
                    aria-keyshortcuts={sendTooltip.ariaShortcut ?? undefined}
                  >
                    <ArrowUp size={15} />
                  </button>
                  <div id={sendTooltipId} className="nara-send-tooltip" role="tooltip">
                    <span>{sendTooltip.label}</span>
                    {sendTooltip.shortcut && (
                      <kbd className="nara-update-kbd" aria-hidden="true">
                        {sendTooltip.shortcut}
                      </kbd>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      <SessionDialogs actions={session.actions} goal={session.goal} />
    </>
  );
}

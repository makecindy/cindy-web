import type { ReactNode } from 'react';
import { isScopedPeer, type UnsentInputMutation } from '@cindy/device-link';
import type { MessageSender } from '@cindy/maker-shared/message-sender';
import type { NaraSerializedAttachment } from '../../attachments';
import type { BackgroundToolWaitStatus } from '../../backgroundToolWait';
import type { StashedComposerDraft } from '../../composerState';
import type { ErrorDiagnosisSource } from '../../errorDiagnosisPrompt';
import type {
  ResolveInteractionOptions,
  ThreadWorkDetailRef,
  ThreadWorkDetailsResult,
} from '../../net/runtimeContract';
import type { MessageKey } from '../../i18n';
import type { LiveGeneration } from '../../liveGeneration';
import type { ModelRetryProgress } from '../../modelRetry';
import type { WebPluginAuthIdentity } from '../../net/pluginOauthClient';
import type { ThreadSessionUsageSnapshot } from '../../net/threadLiveState';
import type { MessageSenderHome } from '../../orca';
import type { PendingThreadCreation } from '../../pendingThreadCreation';
import type { SharedPermissionMode } from '../../permissionMode';
import type { QueueMoveDirection } from '../../queueMove';
import type { StatusTab, ThreadUrlAnchorContext } from '../../router';
import type { FailedTaskRun } from '../../schedules';
import type { ComposerSendMode, ShortcutBindings } from '../../shortcuts';
import type { SlashCommandRange } from '../../slashCommands';
import type { StreamingState } from '../../streamingReconcile';
import type { TailNoticeTarget, TurnTail } from '../../tailNotice';
import type { TaskReference } from '../../taskLinks';
import type { ThreadLiveTelemetrySource } from '../../threadSessionStore';
import type { ThreadRightSidebarController } from '../ThreadRightSidebar';
import type { ThreadFeatureTab, ThreadFeatureTabKind } from '../../threadTabs';
import type {
  PendingInteractionEntry,
  QueuedInputItem,
  RawMessage,
  RunScheduleNowResult,
  RunnerDevice,
  SwitchThreadModelPayload,
  SwitchThreadModelResult,
  ThreadInputProjection,
  ThreadModelSwitchIntent,
  UnifiedSchedule,
  UnifiedThread,
} from '../../types';
import type { ChatReplyQuote } from '../../replyQuote';
import type { ThreadHeaderTaskAction } from './ThreadHeader';

export interface ThreadSendOptions {
  clientId?: string;
  slashCommandRanges?: readonly SlashCommandRange[];
  taskReferences?: readonly TaskReference[];
  planMode?: boolean;
  replyQuote?: ChatReplyQuote;
}

export type MessageLocateStatus = 'found' | 'more' | 'exhausted' | 'failed' | 'interrupted';

export interface ThreadViewProps {
  accountScope?: string;
  authIdentity?: WebPluginAuthIdentity | null;
  featureTabs: readonly ThreadFeatureTab[];
  activeTabId: string;
  activeThread: UnifiedThread;
  messages: RawMessage[];
  streaming: StreamingState;
  pendingInteractions: PendingInteractionEntry[];
  pendingInteractionsKnown?: boolean;
  inputProjection?: ThreadInputProjection | null;
  modelSwitchIntent?: ThreadModelSwitchIntent | null;
  pendingCreation?: PendingThreadCreation | null;
  onConfirmPendingCreation?: () => void;
  inTurn: boolean;
  modelRetry?: ModelRetryProgress | null;
  backgroundToolWait?: BackgroundToolWaitStatus | null;
  liveGeneration?: LiveGeneration | null;
  telemetrySource?: ThreadLiveTelemetrySource | null;
  sessionUsage?: ThreadSessionUsageSnapshot | null;
  awaitingTurnStart?: boolean;
  loadingMessages: boolean;
  historyFresh?: boolean;
  turnTail?: TurnTail | null;
  hasMoreOlder?: boolean;
  loadingOlder?: boolean;
  canLoadOlderRemote?: boolean;
  onLoadOlder?: (opts?: { beforeApply?: () => void }) => Promise<{
    loadedCount: number;
    hasMoreOlder: boolean;
    cacheExhaustedOffline?: boolean;
    failed?: boolean;
    cancelled?: boolean;
  }>;
  onLoadWorkDetails?: (
    ref: ThreadWorkDetailRef,
    opts?: { signal?: AbortSignal; after?: string },
  ) => Promise<ThreadWorkDetailsResult>;
  workDetailsInvalidationRev?: number;
  onTrimToRecentWindow?: () => void;
  onRegisterScrollAnchorCapture?: (capture: (() => void) | null) => void;
  shortcuts: {
    newThread?: string;
    sendMessage: string;
    closeTab: string;
  };
  shortcutBindings?: ShortcutBindings;
  sendMode?: ComposerSendMode;
  isMobile?: boolean;
  embedded?: boolean;
  urlAnchorContext?: ThreadUrlAnchorContext;
  covered?: boolean;
  panelCovered?: boolean;
  chatHidden?: boolean;
  headerTitle?: string;
  leadingControl?: ReactNode;
  headerExtraAction?: ReactNode;
  taskActions?: readonly ThreadHeaderTaskAction[];
  rightSidebar?: ThreadRightSidebarController;
  executorDevice?: RunnerDevice | null;
  knownDevices?: readonly RunnerDevice[];
  executorHasSyncError?: boolean;
  legacyTransportConfirmed?: boolean;
  agentNetPromptDismissed?: boolean;
  onDismissAgentNetPrompt?: (deviceId: string) => void;
  onOpenDeviceStatus?: (tab: StatusTab) => void;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onOpenFeatureTab?: (tab: ThreadFeatureTab) => void;
  onNewThread?: () => void;
  onSwitchModel?: (
    threadId: string,
    payload: SwitchThreadModelPayload,
  ) => Promise<SwitchThreadModelResult>;
  onSetPermissionMode?: (threadId: string, mode: SharedPermissionMode) => Promise<void>;
  renderFeatureTab?: (tab: ThreadFeatureTab, thread: UnifiedThread) => ReactNode;
  onSend: (
    text: string,
    mode: 'send' | 'enqueue',
    attachments?: readonly NaraSerializedAttachment[],
    opts?: ThreadSendOptions,
  ) => Promise<void>;
  onAbort: () => Promise<void>;
  onResumeQueue?: () => Promise<void>;
  onRetryInputError?: (
    confirmedRecoveryClientId: string | null,
    expectedTailRecoveryId?: string,
  ) => Promise<void>;
  /** Resolves to true when the error is gone. */
  onClearInputError?: (expectedTailRecoveryId?: string) => Promise<boolean | void>;
  onCancelAutoContinue?: () => Promise<void>;
  onDismissTailNotice?: (target: TailNoticeTarget) => Promise<void>;
  onRemoveQueuedInput?: (clientId: string) => Promise<void>;
  onMoveQueuedInput?: (
    clientId: string,
    anchorId: string,
    direction: QueueMoveDirection,
  ) => Promise<void>;
  onMutateUnsentInput?: (mutation: UnsentInputMutation) => Promise<void>;
  onWithdrawQueuedInput?: (
    threadId: string,
    clientId: string,
    opts?: { hadEditLock?: boolean },
  ) => Promise<{ removed: boolean; inputProjection: ThreadInputProjection | null }>;
  onGetQueuedInputReceipt?: (
    threadId: string,
    clientId: string,
    opts?: { hadEditLock?: boolean; sinceTimestamp?: number },
  ) => Promise<{
    state: 'removed' | 'accepted' | 'pending' | 'unknown';
    inputProjection: ThreadInputProjection | null;
  }>;
  onSetQueuedInputEditLock?: (
    threadId: string,
    clientId: string,
    locked: boolean,
    options?: { editLockId?: string },
  ) => Promise<(ThreadInputProjection & { editLockId?: string }) | null>;
  onSteerQueuedInput?: (item: QueuedInputItem) => Promise<boolean>;
  onEditPendingCreation?: () => void;
  onRetryPendingCreation?: () => void;
  onDismissPendingCreation?: () => void;
  onArchiveToggle: () => Promise<void>;
  archiveDisabled?: boolean;
  onResolveInteraction: (
    requestId: string,
    decision: unknown,
    opts?: ResolveInteractionOptions,
  ) => Promise<void>;
  threadSchedules?: readonly UnifiedSchedule[];
  /** The latest failed automation run in this task that nothing has recovered from. */
  failedTaskRun?: FailedTaskRun | null;
  onToggleSchedulePause?: (schedule: UnifiedSchedule) => Promise<void>;
  onRunScheduleNow?: (schedule: UnifiedSchedule) => Promise<RunScheduleNowResult>;
  onDeleteSchedule?: (schedule: UnifiedSchedule) => Promise<void>;
  onOpenAutomation?: (schedule: UnifiedSchedule) => void;
  onOpenAutomationById?: (executorId: string, scheduleId: string) => void;
  onOpenMessageSender?: (thread: UnifiedThread, sender: MessageSender) => void;
  onDiagnoseError?: (executorId: string, sessionId: string, error: ErrorDiagnosisSource) => void;
  resolveMessageSenderHome?: (
    thread: UnifiedThread,
    sender: MessageSender,
  ) => MessageSenderHome | undefined;
  onScheduleHydrated?: (schedule: UnifiedSchedule) => void;
  buddyId?: string | null;
  buddyName?: string;
  forkingMessageClientId?: string | null;
  onForkMessage?: (thread: UnifiedThread, messageClientId: string, draftText?: string) => void;
  /** Resolves once the new task exists; `stillWanted` tells whether to open it. */
  onContinueInNewTask?: (thread: UnifiedThread, stillWanted: () => boolean) => Promise<void>;
  onDeleteMessage?: (thread: UnifiedThread, messageClientId: string) => void;
  onLoadMessageAroundClientId?: (
    threadId: string,
    messageClientId: string,
  ) => Promise<MessageLocateStatus>;
  onPluginPageReady?: (threadId: string, ready: boolean) => void;
  canEnableOrcaTeam?: boolean;
  orcaTeamActive?: boolean;
  onEnableOrcaTeam?: () => void;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
}

export interface ApplyWithdrawnPromptArgs {
  threadId: string;
  executorId: string;
  scope: string | undefined;
  text: string;
  attachments: readonly { file: File | null; uploaded: NaraSerializedAttachment }[];
  replyQuote?: ChatReplyQuote | null;
  focusAfter?: boolean;
  fromRecovery?: boolean;
}

export interface PendingQueueWithdrawalRecord {
  withdrawalId: string;
  editLockId?: string;
  legacyUnlockSent?: boolean;
  threadId: string;
  executorId: string;
  clientId: string;
  text: string;
  attachments: NaraSerializedAttachment[];
  freshlyUploaded: NaraSerializedAttachment[];
  replyQuote?: ChatReplyQuote;
  hadEditLock?: boolean;
  scope?: string;
  createdAt: number;
}

export interface OpenQueueMenuState {
  clientId: string;
  bottom: number;
  right: number;
}

const FEATURE_TAB_LABEL_KEYS: Record<ThreadFeatureTabKind, MessageKey> = {
  portal: 'thread.tab.portal',
  terminal: 'thread.tab.terminal',
  files: 'thread.tab.files',
  changes: 'workspace.changes.title',
  'remote-desktop': 'thread.tab.remoteDesktop',
  artifacts: 'thread.tab.artifacts',
  subagent: 'thread.tab.subagent',
  file: 'thread.tab.file',
};

export const MAX_KEPT_FILE_TABS = 6;
export const EMPTY_STASHED_DRAFTS: readonly StashedComposerDraft[] = [];
export const NO_PENDING_INTERACTIONS: PendingInteractionEntry[] = [];
export const NO_KNOWN_DEVICES: readonly RunnerDevice[] = [];

export function featureTabLabel(tab: ThreadFeatureTab, t: (key: MessageKey) => string): string {
  return tab.title?.trim() || t(FEATURE_TAB_LABEL_KEYS[tab.kind]);
}

export function isDesktopPlatform(platform: string | undefined): boolean {
  return (
    platform === 'darwin' || platform === 'win32' || platform === 'linux' || platform === 'desktop'
  );
}

/** Whether a computer's own page may open a terminal on it. */
export function canHaveTerminal(device: Pick<RunnerDevice, 'deviceId' | 'platform'>): boolean {
  return isDesktopPlatform(device.platform) && !isScopedPeer(device.deviceId);
}

/** Like Cindy Mobile: not in a shared task, and not in one whose folder is on an SSH host. */
export function canOpenTerminal(
  thread: Pick<UnifiedThread, 'executorId' | 'remoteHostId'>,
): boolean {
  return !isScopedPeer(thread.executorId) && !thread.remoteHostId;
}

export function isCancelledByStop(err: unknown): boolean {
  return Boolean(
    err && typeof err === 'object' && (err as { code?: unknown }).code === 'CANCELLED_BY_STOP',
  );
}

export function formatErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** For calls added in this version: a tab still running an older one may not know the method. */
export function formatTabCallError(err: unknown, reloadOtherTabs: string): string {
  const message = formatErrorMessage(err);
  const code = err && typeof err === 'object' ? (err as { code?: unknown }).code : undefined;
  return code === 'UNKNOWN_RPC' || /Unknown cross-tab RPC method/i.test(message)
    ? reloadOtherTabs
    : message;
}

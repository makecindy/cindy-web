import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertCircle,
  CornerDownRight,
  FileText,
  Lock,
  Play,
} from 'lucide-react';
import {
  botGroupMessageSummaryText,
  botGroupQuoteExcerpt,
  groupPluginSummary,
  isBotGroupMessageQuotable,
  isBotGroupQuoteSource,
  parseBotGroupSelectionQuotes,
  resolveBotGroupQuote,
  type BotGroupAttachment,
  type BotGroupMemberView,
  type BotGroupMessageView,
  type BotGroupPlanView,
  type BotGroupRemoteChatData,
  type BotGroupThreadShareView,
} from '@cindy/maker-shared/botGroupChat';
import { splitBotGroupMentionSegments } from '@cindy/maker-shared/botGroupMentions';
import { chatGroupHumanDisplayName } from '@cindy/maker-shared/botGroupPresentation';
import { formatBotMessageGroupTime, formatBotTimelineClock } from '@cindy/maker-shared/botTimeline';
import { isOptimisticGroupMessage, type PendingBotGroupSend } from '../../groupOutbox';
import { api } from '../../api';
import {
  categorizeAttachment,
  formatAttachmentBytes,
  isFetchableDesktopMediaUrl,
} from '../../attachments';
import { resolveDesktopMediaTarget, type DesktopMediaContext } from '../../desktopMedia';
import { resolveLinkedFilePreviewTarget, type FilePreviewTarget } from '../../filePreview';
import { useI18n } from '../../i18n';
import { RichAnswerHostProvider, useRichAnswerHost } from '../../richAnswerHost';
import { buildRemoteThumbCacheKey, remoteMediaCache } from '../../net/browserMedia';
import { AssistantBody, assistantCollapsedExcerptText, assistantPlainText } from '../AssistantBody';
import { BotIdentityAvatar } from '../BuddyAvatar';
import {
  DesktopFileDownloadButton,
  MediaCategoryIcon,
  type LightboxImageTarget,
} from '../DesktopMediaViews';
import { useGalleryImage, withMessageGallery } from '../desktopMedia/imageGallery';
import { BotGroupMessageActions } from './BotGroupMessageActions';
import { BotGroupPlanCard } from './BotGroupPlanCard';
import { BotGroupPluginCard, sharedPluginOf } from './BotGroupPluginCard';
import { BotGroupReadReceipt } from './BotGroupReadReceipt';
import { BotGroupMessageTasks, BotGroupTaskCard } from './BotGroupTaskCard';
import { BotGroupSelectionQuoteBlock } from './BotGroupSelectionQuotes';
import { BotGroupThreadPreview, groupAuthor } from './BotGroupThreadPreview';
import { botGroupNoticeText, isBotGroupRuntimeFailureNotice } from './botGroupNoticeText';

const DIRECT_URL_RE = /^(?:https?:\/\/|data:image\/|blob:|\/)/i;
const DIRECT_FILE_LINK_RE = /^https?:\/\//i;

function MentionHighlightedText({
  text,
  mentionLabels,
}: {
  text: string;
  mentionLabels: readonly string[];
}) {
  const segments = useMemo(
    () => (mentionLabels.length > 0 ? splitBotGroupMentionSegments(text, mentionLabels) : [{ text, mention: false }]),
    [text, mentionLabels],
  );
  return (
    <>
      {segments.map((segment, idx) =>
        segment.mention ? (
          <span key={idx} className="nara-bg-mention-token">
            {segment.text}
          </span>
        ) : (
          <span key={idx}>{segment.text}</span>
        ),
      )}
    </>
  );
}

function HumanMessageText({
  content,
  authorName,
  mentionLabels,
}: {
  content: string;
  authorName: string | undefined;
  mentionLabels: readonly string[];
}) {
  const { quotes, body } = useMemo(
    () => parseBotGroupSelectionQuotes(content),
    [content],
  );
  return (
    <>
      {quotes.map((quote, index) => (
        <BotGroupSelectionQuoteBlock key={index} quote={quote} />
      ))}
      {body.trim() && (
        <div
          className="nara-bg-plain-text"
          data-selection-quote-author={authorName || undefined}
        >
          <MentionHighlightedText text={body} mentionLabels={mentionLabels} />
        </div>
      )}
    </>
  );
}

function GroupImageAttachment({
  attachment,
  executorId,
  hostOnline,
  onOpenLightbox,
}: {
  attachment: BotGroupAttachment;
  executorId: string | null;
  hostOnline: boolean;
  onOpenLightbox: (target: LightboxImageTarget) => void;
}) {
  const rawUrl = attachment.url?.trim() ?? '';
  const isDirect = Boolean(rawUrl && DIRECT_URL_RE.test(rawUrl));
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(isDirect ? rawUrl : null);
  const [failed, setFailed] = useState(false);
  const leaseRef = useRef<(() => void) | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    setFailed(false);
    if (isDirect) {
      setResolvedUrl(rawUrl);
      return undefined;
    }
    if (!rawUrl || !executorId) {
      setResolvedUrl(null);
      return undefined;
    }
    const cacheKey = buildRemoteThumbCacheKey(executorId, rawUrl);
    const cached = remoteMediaCache.acquire(cacheKey);
    if (cached) {
      leaseRef.current = cached.release;
      setResolvedUrl(cached.entry.url);
      return () => {
        leaseRef.current?.();
        leaseRef.current = null;
      };
    }
    if (!hostOnline) {
      setResolvedUrl(null);
      return undefined;
    }
    let active = true;
    const controller = new AbortController();
    void api
      .fetchRemoteMedia(executorId, rawUrl, { thumbnail: true, signal: controller.signal })
      .then((res) => {
        if (!active) {
          res.revoke?.();
          return;
        }
        leaseRef.current = res.revoke ?? null;
        setResolvedUrl(res.url);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      controller.abort();
      leaseRef.current?.();
      leaseRef.current = null;
    };
  }, [rawUrl, isDirect, executorId, hostOnline]);

  const shown = resolvedUrl && !failed && attachment.state !== 'unavailable';
  const galleryTarget: LightboxImageTarget | null = shown
    ? {
        url: isDirect ? resolvedUrl : rawUrl,
        previewUrl: resolvedUrl,
        name: attachment.name,
        executorId: executorId ?? undefined,
        executorOnline: hostOnline,
      }
    : null;
  useGalleryImage(buttonRef, galleryTarget);

  if (!shown || !galleryTarget) {
    return (
      <span className="nara-bg-attach-chip">
        <FileText size={13} aria-hidden="true" />
        <span className="nara-bg-attach-chip-name">{attachment.name}</span>
      </span>
    );
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      className="nara-bg-attach-image-btn"
      onClick={() => onOpenLightbox(withMessageGallery(buttonRef.current, galleryTarget))}
      title={attachment.name}
    >
      <img
        src={resolvedUrl}
        alt={attachment.name}
        className="nara-bg-attach-image"
        loading="lazy"
        onError={() => setFailed(true)}
      />
    </button>
  );
}

function GroupMessageAttachments({
  attachments,
  executorId,
  hostOnline,
  onOpenLightbox,
  onOpenFile,
}: {
  attachments: readonly BotGroupAttachment[];
  executorId: string | null;
  hostOnline: boolean;
  onOpenLightbox: (target: LightboxImageTarget) => void;
  onOpenFile?: (target: FilePreviewTarget) => void;
}) {
  const { locale } = useI18n();
  if (attachments.length === 0) return null;
  const images = attachments.filter((a) => a.category === 'image');
  const files = attachments.filter((a) => a.category !== 'image');
  const mediaContext: DesktopMediaContext | null = executorId
    ? { executorId, executorOnline: hostOnline }
    : null;

  return (
    <div className="nara-bg-attachments">
      {images.length > 0 && (
        <div className="nara-bg-attach-images">
          {images.map((att) => (
            <GroupImageAttachment
              key={att.id}
              attachment={att}
              executorId={executorId}
              hostOnline={hostOnline}
              onOpenLightbox={onOpenLightbox}
            />
          ))}
        </div>
      )}
      {files.length > 0 && (
        <div className="nara-bg-attach-files">
          {files.map((att) => {
            const rawUrl = att.url?.trim() ?? '';
            const sizeLabel = att.size > 0 ? formatAttachmentBytes(att.size, locale) : '';
            const titleText = sizeLabel ? `${att.name} · ${sizeLabel}` : att.name;
            if (rawUrl && DIRECT_FILE_LINK_RE.test(rawUrl)) {
              return (
                <a
                  key={att.id}
                  href={rawUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  download={att.name}
                  className="nara-msg-attach-chip is-downloadable"
                  title={titleText}
                >
                  <span className="nara-msg-attach-chip-icon" aria-hidden="true">
                    <MediaCategoryIcon category={categorizeAttachment(att.name)} size={12.5} />
                  </span>
                  <span className="nara-msg-attach-chip-name">{att.name}</span>
                  {sizeLabel && <span className="nara-msg-attach-chip-size">{sizeLabel}</span>}
                </a>
              );
            }
            if (rawUrl && mediaContext && executorId) {
              const resolved = resolveDesktopMediaTarget(rawUrl, mediaContext, {
                kindHint: 'file',
              });
              if (resolved.kind === 'desktop-file' || resolved.kind === 'desktop-image') {
                const mediaKind = resolved.kind === 'desktop-file' ? resolved.mediaKind : 'file';
                const previewTarget =
                  onOpenFile && resolved.kind === 'desktop-file'
                    ? resolveLinkedFilePreviewTarget(
                        { fetchUrl: resolved.fetchUrl, fileName: att.name, mediaKind },
                        mediaContext,
                      )
                    : null;
                if (previewTarget && previewTarget.kind !== 'binary' && onOpenFile) {
                  return (
                    <button
                      key={att.id}
                      type="button"
                      className="nara-msg-attach-chip is-downloadable"
                      onClick={() => onOpenFile(previewTarget)}
                      title={titleText}
                    >
                      <span className="nara-msg-attach-chip-icon" aria-hidden="true">
                        <MediaCategoryIcon
                          category={categorizeAttachment(att.name)}
                          mediaKind={mediaKind}
                          size={12.5}
                        />
                      </span>
                      <span className="nara-msg-attach-chip-name">{att.name}</span>
                      {sizeLabel && <span className="nara-msg-attach-chip-size">{sizeLabel}</span>}
                    </button>
                  );
                }
                return (
                  <DesktopFileDownloadButton
                    key={att.id}
                    executorId={executorId}
                    executorOnline={hostOnline}
                    fetchUrl={resolved.fetchUrl}
                    fileName={att.name}
                    size={att.size > 0 ? att.size : undefined}
                    mediaKind={mediaKind}
                    variant="chip"
                  />
                );
              }
              if (resolved.kind === 'external-link') {
                return (
                  <a
                    key={att.id}
                    href={resolved.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    download={att.name}
                    className="nara-msg-attach-chip is-downloadable"
                    title={titleText}
                  >
                    <span className="nara-msg-attach-chip-icon" aria-hidden="true">
                      <MediaCategoryIcon category={categorizeAttachment(att.name)} size={12.5} />
                    </span>
                    <span className="nara-msg-attach-chip-name">{att.name}</span>
                    {sizeLabel && <span className="nara-msg-attach-chip-size">{sizeLabel}</span>}
                  </a>
                );
              }
              if (isFetchableDesktopMediaUrl(rawUrl)) {
                return (
                  <DesktopFileDownloadButton
                    key={att.id}
                    executorId={executorId}
                    executorOnline={hostOnline}
                    fetchUrl={rawUrl}
                    fileName={att.name}
                    size={att.size > 0 ? att.size : undefined}
                    mediaKind="file"
                    variant="chip"
                  />
                );
              }
            }
            return (
              <span key={att.id} className="nara-bg-attach-chip" title={titleText}>
                <FileText size={13} aria-hidden="true" />
                <span className="nara-bg-attach-chip-name">{att.name}</span>
                {sizeLabel && <span className="nara-bg-attach-chip-size">{sizeLabel}</span>}
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ThreadShareContent({
  share,
  messageKey,
  members,
  mentionLabels,
  mediaContext,
  executorId,
  hostOnline,
  onOpenLightbox,
  onOpenFile,
}: {
  share: BotGroupThreadShareView;
  messageKey: string;
  members: readonly BotGroupMemberView[];
  mentionLabels: readonly string[];
  mediaContext?: DesktopMediaContext;
  executorId: string | null;
  hostOnline: boolean;
  onOpenLightbox: (target: LightboxImageTarget) => void;
  onOpenFile?: (target: FilePreviewTarget) => void;
}) {
  const { t, locale } = useI18n();
  const host = useRichAnswerHost();
  const readOnlyHost = useMemo(() => ({ ...host, send: null, callPlugin: null }), [host]);
  if (share.status === 'loading' && hostOnline) {
    return (
      <span
        className="nara-bg-live-dot"
        role="status"
        aria-label={t('botGroup.thread.loading')}
        title={t('botGroup.thread.loading')}
      />
    );
  }
  if (share.status !== 'available') {
    return <span className="nara-bg-deleted-text">{t('botGroup.thread.unavailable')}</span>;
  }
  const { name } = groupAuthor(members, share);
  const { caption, plugin } = sharedPluginOf(share);
  return (
    <div className="nara-bg-thread-share">
      <div className="nara-bg-thread-share-label">
        <CornerDownRight size={12} aria-hidden="true" />
        <span>
          {share.sharedByAuthor
            ? t('botGroup.thread.alsoSent')
            : t('botGroup.thread.sharedFrom', { name })}
        </span>
        {share.createdAt !== null && (
          <time dateTime={new Date(share.createdAt).toISOString()}>
            {formatBotMessageGroupTime(share.createdAt, locale)}
          </time>
        )}
      </div>
      {share.authorKind === 'bot' ? (
        caption.trim() && (
          <div className="nara-bg-bot-text" data-selection-quote-author={name || undefined}>
            <RichAnswerHostProvider value={readOnlyHost}>
              <AssistantBody
                text={caption}
                streaming={false}
                messageKey={messageKey}
                mediaContext={mediaContext}
              />
            </RichAnswerHostProvider>
          </div>
        )
      ) : (
        <HumanMessageText content={caption} authorName={name} mentionLabels={mentionLabels} />
      )}
      {plugin && (
        <BotGroupPluginCard plugin={plugin} executorId={executorId} online={hostOnline} />
      )}
      <GroupMessageAttachments
        attachments={share.attachments}
        executorId={executorId}
        hostOnline={hostOnline}
        onOpenLightbox={onOpenLightbox}
        onOpenFile={onOpenFile}
      />
    </div>
  );
}

export function BotGroupMessageRow({
  group,
  message,
  pending,
  failed = false,
  marker,
  continued,
  mentionLabels,
  selfName,
  executorId,
  hostOnline,
  canExecute,
  canQuote,
  busyAction,
  highlighted,
  onQuote,
  onCopyFailed,
  onLockTopic,
  onRenameTopic,
  onChooseComputer,
  onOpenTask,
  onJumpToMessage,
  onMentionAuthor,
  onContinueRound,
  onStartPlan,
  onDismissPlan,
  onSetPlanAutoContinue,
  onSkipPlanStep,
  onReassignPlanStep,
  onRemovePlanStep,
  onOpenLightbox,
  onOpenFile,
}: {
  group: BotGroupRemoteChatData;
  message: BotGroupMessageView;
  pending?: PendingBotGroupSend;
  failed?: boolean;
  marker?: ReactNode;
  continued: boolean;
  mentionLabels: readonly string[];
  selfName?: string;
  executorId: string | null;
  hostOnline: boolean;
  canExecute: boolean;
  canQuote: boolean;
  busyAction: string | null;
  highlighted: boolean;
  onQuote: (message: BotGroupMessageView) => void;
  onCopyFailed: () => void;
  onLockTopic: (messageId: string, locked: boolean) => void;
  onRenameTopic: (message: BotGroupMessageView) => void;
  onChooseComputer?: () => void;
  onOpenTask?: (threadId: string) => void;
  onJumpToMessage: (messageId: string) => void;
  onMentionAuthor: (member: BotGroupMemberView) => void;
  onContinueRound: () => void;
  onStartPlan: (planId: string) => void;
  onDismissPlan: (planId: string) => void;
  onSetPlanAutoContinue: (planId: string, next: boolean) => void;
  onSkipPlanStep: (planId: string, position: number, executionId?: string) => void;
  onReassignPlanStep: (planId: string, position: number, botId: string) => void;
  onRemovePlanStep: (planId: string, position: number) => void;
  onOpenLightbox: (target: LightboxImageTarget) => void;
  onOpenFile?: (target: FilePreviewTarget) => void;
}) {
  const { t, locale } = useI18n();

  if (message.kind === 'round-end') {
    const canContinue = canExecute && group.round.canContinue;
    return (
      <div className="nara-bg-divider" data-bot-group-msg-id={message.id}>
        <span className="nara-bg-divider-line" />
        {canContinue ? (
          <button
            type="button"
            className="nara-bg-btn-quiet nara-bg-btn-xs"
            disabled={busyAction !== null}
            onClick={onContinueRound}
          >
            <Play size={11} />
            <span>{t('botGroup.timeline.continueRound')}</span>
          </button>
        ) : (
          <span className="nara-bg-divider-label">·</span>
        )}
        <span className="nara-bg-divider-line" />
      </div>
    );
  }

  if (message.kind === 'plan-end') {
    return (
      <div className="nara-bg-divider" data-bot-group-msg-id={message.id}>
        <span className="nara-bg-divider-line" />
        <span className="nara-bg-divider-label">{t('botGroup.plan.done')}</span>
        <span className="nara-bg-divider-line" />
      </div>
    );
  }

  if (message.kind === 'notice') {
    if (message.deleted) {
      return (
        <div className="nara-bg-divider" data-bot-group-msg-id={message.id}>
          <span className="nara-bg-divider-line" />
          <span className="nara-bg-divider-label is-notice">{t('botGroup.timeline.deleted')}</span>
          <span className="nara-bg-divider-line" />
        </div>
      );
    }
    const noticeText = botGroupNoticeText(message, group.members, t);
    if (message.capabilityNoticeCode) {
      return (
        <div className="nara-bg-notice is-warn" data-bot-group-msg-id={message.id}>
          <AlertCircle size={14} aria-hidden="true" />
          <span>{noticeText}</span>
          {message.canChooseAssistantDevice && onChooseComputer && (
            <button
              type="button"
              className="nara-bg-btn-quiet nara-bg-btn-xs"
              onClick={onChooseComputer}
            >
              {t('botGroup.settings.chooseComputer')}
            </button>
          )}
        </div>
      );
    }
    if (isBotGroupRuntimeFailureNotice(message)) {
      return (
        <div className="nara-bg-notice is-error" data-bot-group-msg-id={message.id}>
          <AlertCircle size={14} aria-hidden="true" />
          <span>{noticeText}</span>
        </div>
      );
    }
    return (
      <div className="nara-bg-divider" data-bot-group-msg-id={message.id}>
        <span className="nara-bg-divider-line" />
        <span className="nara-bg-divider-label is-notice">{noticeText}</span>
        <span className="nara-bg-divider-line" />
      </div>
    );
  }

  const timeLabel = formatBotTimelineClock(message.createdAt, locale);
  const resolvedQuote = message.quote ? resolveBotGroupQuote(message.quote, group.messages) : null;
  const liveBotQuoteSource =
    resolvedQuote?.state === 'live' && message.quote?.authorKind === 'bot'
      ? group.messages.find(
          (candidate) =>
            candidate.id === message.quote!.messageId && isBotGroupQuoteSource(candidate),
        )
      : undefined;
  const answeredFor =
    message.maskAttribution &&
    t('botGroup.mentions.attribution', {
      name: message.maskAttribution.companion.name,
      owner: message.maskAttribution.self.name,
    });
  const quotable = canQuote && !failed && isBotGroupMessageQuotable(message);
  const isSelf = message.authorKind === 'user' && message.isSelf !== false;
  const canManageTopic =
    hostOnline && busyAction === null && !group.archived && !group.dissolvedAt && !message.deleted;
  const renderActions = (className?: string) => (
    <BotGroupMessageActions
      message={message}
      className={className}
      inert={Boolean(pending)}
      onQuote={quotable ? () => onQuote(message) : undefined}
      onCopyFailed={onCopyFailed}
      onLock={
        canManageTopic && group.supportsTopicLockManagement && message.canLock
          ? (locked) => onLockTopic(message.id, locked)
          : undefined
      }
      onRename={
        canManageTopic && group.supportsTopicRenameManagement && message.canRenameTopic
          ? () => onRenameTopic(message)
          : undefined
      }
    />
  );
  const lockedMark = message.locked && (
    <span
      className="nara-bg-topic-locked"
      role="img"
      aria-label={t('botGroup.topic.locked')}
      title={t('botGroup.topic.locked')}
    >
      <Lock size={11} aria-hidden="true" />
    </span>
  );
  const localQuoteExcerptReady = Boolean(pending) || failed || isOptimisticGroupMessage(message);

  const quoteNode =
    resolvedQuote && message.quote ? (
      <button
        type="button"
        className={`nara-bg-quote-block ${resolvedQuote.state === 'deleted' ? 'is-deleted' : ''}`}
        onClick={() => onJumpToMessage(message.quote!.messageId)}
      >
        <span className="nara-bg-quote-author">{resolvedQuote.authorName}</span>
        <span className="nara-bg-quote-preview">
          {resolvedQuote.state === 'deleted'
            ? t('botGroup.timeline.deleted')
            : (liveBotQuoteSource
                ? botGroupQuoteExcerpt(
                    assistantPlainText(botGroupMessageSummaryText(liveBotQuoteSource)),
                  )
                : message.quote.authorKind === 'bot' && !localQuoteExcerptReady
                  ? (() => {
                      const raw = resolvedQuote.excerpt || '';
                      const wasClipped = raw.endsWith('…');
                      const cleaned = botGroupQuoteExcerpt(
                        assistantCollapsedExcerptText(raw, { clipped: wasClipped }),
                      );
                      return wasClipped && cleaned && !cleaned.endsWith('…')
                        ? `${cleaned}…`
                        : cleaned;
                    })()
                  : groupPluginSummary(resolvedQuote.excerpt || '', t('settings.tab.plugins'))) ||
              resolvedQuote.attachmentName ||
              '…'}
        </span>
      </button>
    ) : null;

  const mediaContext = executorId
    ? { executorId, executorOnline: hostOnline, onPreviewFile: onOpenFile }
    : undefined;
  const { caption, plugin } = sharedPluginOf(message);
  const pluginNode = plugin && (
    <BotGroupPluginCard plugin={plugin} executorId={executorId} online={hostOnline} />
  );
  const shareNode = message.threadShare ? (
    <ThreadShareContent
      share={message.threadShare}
      messageKey={`bg:${group.id}:${message.id}`}
      members={group.members}
      mentionLabels={mentionLabels}
      mediaContext={mediaContext}
      executorId={executorId}
      hostOnline={hostOnline}
      onOpenLightbox={onOpenLightbox}
      onOpenFile={onOpenFile}
    />
  ) : null;
  const tasksNode = (
    <BotGroupMessageTasks
      groupId={group.id}
      message={message}
      executorId={executorId}
      onOpenTask={onOpenTask}
    />
  );
  const threadNode = (
    <BotGroupThreadPreview
      message={message}
      members={group.members}
      executorId={executorId}
      hostOnline={hostOnline}
    />
  );

  if (isSelf) {
    const attachments =
      !message.deleted && !shareNode && message.attachments.length > 0 ? (
        <div className="nara-bg-self-attachments">
          <GroupMessageAttachments
            attachments={message.attachments}
            executorId={executorId}
            hostOnline={hostOnline}
            onOpenLightbox={onOpenLightbox}
            onOpenFile={onOpenFile}
          />
        </div>
      ) : null;
    const receipt = message.readByOthers !== undefined &&
      message.kind === 'message' &&
      !pending &&
      !message.deleted &&
      !shareNode && (
        <BotGroupReadReceipt
          groupId={group.id}
          message={message}
          members={group.members}
          executorId={
            hostOnline && group.supportsMessageReaders && group.conversationKind !== 'direct'
              ? executorId
              : null
          }
        />
      );
    const hasBubble = !attachments || Boolean(quoteNode || message.title || message.content.trim());
    return (
      <div
        aria-busy={pending && !pending.acked || undefined}
        className={`nara-bg-msg is-self ${failed ? 'is-failed' : ''} ${pending ? 'is-pending' : ''} ${pending?.acked ? 'is-acked' : ''} ${continued ? 'is-continued' : ''} ${highlighted ? 'is-locate-flash' : ''}`}
        data-bot-group-msg-id={message.id}
      >
        <div className="nara-msg-user-row nara-bg-self-row">
          <div className="nara-bg-self-stack">
            {!continued && (
              <div className="nara-bg-self-meta">
                {renderActions()}
                {lockedMark}
                {answeredFor && <span>{answeredFor}</span>}
                {timeLabel}
              </div>
            )}
            {hasBubble && attachments}
            <div className="nara-bg-self-bubble-wrap">
              {marker}
              {continued && renderActions()}
              {receipt}
              {hasBubble ? (
                <div className="nara-msg-user-bubble nara-bg-self-bubble">
                  {quoteNode}
                  {message.deleted ? (
                    <span className="nara-bg-deleted-text">{t('botGroup.timeline.deleted')}</span>
                  ) : (
                    shareNode ?? <>
                      {message.title && <h3 className="nara-bg-topic-title">{message.title}</h3>}
                      <HumanMessageText
                        content={caption}
                        authorName={message.authorName || selfName}
                        mentionLabels={mentionLabels}
                      />
                      {pluginNode}
                    </>
                  )}
                </div>
              ) : (
                attachments
              )}
            </div>
            {tasksNode}
            {threadNode}
          </div>
        </div>
      </div>
    );
  }

  const authorMember = groupAuthor(group.members, message).member ?? null;
  const displayName =
    (authorMember && chatGroupHumanDisplayName(authorMember)) ||
    message.authorName ||
    t('botGroup.role.buddy');
  const plan: BotGroupPlanView | null =
    message.kind === 'plan' && message.planId
      ? (group.plans.find((p) => p.id === message.planId) ?? null)
      : null;
  const hasHumans = group.members.some((m) => m.actorKind === 'human');

  return (
    <div
      className={`nara-bg-msg is-other ${continued ? 'is-continued' : ''} ${highlighted ? 'is-locate-flash' : ''}`}
      data-bot-group-msg-id={message.id}
    >
      <div className="nara-bg-avatar-gutter">
        {!continued && (
          <button
            type="button"
            className="nara-bg-avatar-btn"
            disabled={!authorMember || !canExecute}
            onClick={() => {
              if (authorMember && canExecute) onMentionAuthor(authorMember);
            }}
            title={authorMember && canExecute ? `@${displayName}` : displayName}
          >
            <BotIdentityAvatar
              identity={{
                name: displayName,
                avatar: authorMember?.avatar,
                avatarUrl: authorMember?.avatarUrl,
                avatarColor: authorMember?.avatarColor,
                executorId: authorMember?.homeDeviceId || executorId,
                executorOnline: hostOnline,
              }}
              size={28}
            />
          </button>
        )}
      </div>
      <div className="nara-bg-other-col">
        {!continued && (
          <div className="nara-bg-author-head">
            <button
              type="button"
              className="nara-bg-author-name"
              disabled={!authorMember || !canExecute}
              onClick={() => {
                if (authorMember && canExecute) onMentionAuthor(authorMember);
              }}
            >
              {answeredFor ?? displayName}
            </button>
            {message.authorKind === 'bot' && hasHumans && (
              <span className="nara-bg-member-badge">
                {group.organizerBotId === message.authorBotId
                  ? t('botGroup.role.organizer')
                  : t('botGroup.role.buddy')}
              </span>
            )}
            {authorMember?.external && (
              <span className="nara-bg-ext-badge">{t('botGroup.external')}</span>
            )}
            <span className="nara-bg-msg-time">{timeLabel}</span>
            {lockedMark}
            {renderActions()}
          </div>
        )}
        <div className="nara-bg-other-body-wrap">
          {continued && renderActions('is-continued-actions')}
          {quoteNode}
          {message.deleted ? (
            <div className="nara-bg-deleted-text">{t('botGroup.timeline.deleted')}</div>
          ) : plan ? (
            <BotGroupPlanCard
              plan={plan}
              members={group.members}
              executorId={executorId}
              hostOnline={hostOnline}
              canExecute={canExecute}
              busyAction={busyAction}
              onStart={onStartPlan}
              onDismiss={onDismissPlan}
              onSetAutoContinue={onSetPlanAutoContinue}
              onSkipStep={onSkipPlanStep}
              onReassignStep={onReassignPlanStep}
              onRemoveStep={onRemovePlanStep}
            />
          ) : shareNode ? (
            <div className="nara-bg-other-bubble">{shareNode}</div>
          ) : message.authorKind === 'bot' ? (
            <div className="nara-bg-bot-content">
              {message.title && <h3 className="nara-bg-topic-title">{message.title}</h3>}
              {caption.trim() && (
                <div
                  className="nara-bg-bot-text"
                  data-selection-quote-author={displayName}
                >
                  <AssistantBody
                    text={caption}
                    streaming={false}
                    messageKey={`bg:${group.id}:${message.id}`}
                    mediaContext={mediaContext}
                  />
                </div>
              )}
              {pluginNode}
              {message.task && (
                <BotGroupTaskCard
                  title={message.task.title}
                  state={message.task.state}
                  summary={message.task.summary}
                />
              )}
              {tasksNode}
              <GroupMessageAttachments
                attachments={message.attachments}
                executorId={executorId}
                hostOnline={hostOnline}
                onOpenLightbox={onOpenLightbox}
                onOpenFile={onOpenFile}
              />
            </div>
          ) : (
            <div className="nara-bg-other-bubble">
              {message.title && <h3 className="nara-bg-topic-title">{message.title}</h3>}
              <HumanMessageText
                content={caption}
                authorName={displayName}
                mentionLabels={mentionLabels}
              />
              {pluginNode}
              <GroupMessageAttachments
                attachments={message.attachments}
                executorId={executorId}
                hostOnline={hostOnline}
                onOpenLightbox={onOpenLightbox}
                onOpenFile={onOpenFile}
              />
            </div>
          )}
          {message.authorKind !== 'bot' && tasksNode}
          {threadNode}
        </div>
      </div>
    </div>
  );
}

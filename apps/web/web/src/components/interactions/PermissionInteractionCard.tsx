import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ExternalLink, Shield, ShieldAlert } from 'lucide-react';
import {
  buildPermissionDecision,
  buildPermissionReviewPresentation,
  hasPluginInstallAlwaysAllowForge,
  PLUGIN_INSTALL_ALWAYS_ALLOW_FORGE,
  PROVIDER_SHARE_CREDENTIAL_TRUST_SHARE,
  sessionScopedPermissionSuggestions,
  type InteractionRequestLike,
} from '@cindy/maker-shared/interaction';
import type { PresentationLocalizer } from '@cindy/maker-shared/presentation-localization';
import { formatLocalizedNumber, useI18n, type MessageKey } from '../../i18n';
import type { InteractionRequest } from '../../types';
import { Spinner } from '../Spinner';
import { CardShell } from './CardShell';
import { PermissionAttachments } from './PermissionAttachments';
import { readPermissionAttachments } from '../../permissionAttachments';
import {
  GROUP_AVATAR_TOOL,
  groupAvatarPreview,
  inspectPluginInstallConsent,
  MCP_URL_TOOL,
  mcpRequestUrl,
  permissionHeading,
  type InteractionQueueMeta,
} from './helpers';

const PERMISSION_TEXT: Readonly<Record<string, MessageKey>> = {
  'interaction.presentation.permission.fileAdd': 'thread.interaction.permission.fileAdd',
  'interaction.presentation.permission.fileUpdate': 'thread.interaction.permission.fileUpdate',
  'interaction.presentation.permission.fileDelete': 'thread.interaction.permission.fileDelete',
  'interaction.presentation.permission.fileCount': 'thread.interaction.permission.fileCount',
  'interaction.presentation.permission.hiddenFiles': 'thread.interaction.permission.hiddenFiles',
  'interaction.presentation.permission.hiddenCharacters': 'thread.interaction.permission.hiddenCharacters',
};

export function PermissionInteractionCard({
  req,
  submitting,
  error,
  queueMeta,
  onCollapse,
  onSubmit,
}: {
  req: InteractionRequest;
  submitting: boolean;
  error: string | null;
  queueMeta?: InteractionQueueMeta;
  onCollapse?: () => void;
  onSubmit: (decision: unknown) => Promise<boolean>;
}) {
  const { t, locale } = useI18n();
  const pluginInstall = useMemo(() => inspectPluginInstallConsent(req), [req]);
  const safeReq = pluginInstall.sanitizedRequest;
  const [armedHighRisk, setArmedHighRisk] = useState(false);
  const [armedTrust, setArmedTrust] = useState(false);
  const [showRawDetails, setShowRawDetails] = useState(false);
  const [seenPreview, setSeenPreview] = useState<string | null>(null);

  // A pending request can be revised under the same id; a first click only counts for what it showed.
  const revision = useMemo(() => JSON.stringify(req), [req]);
  const [armedRevision, setArmedRevision] = useState(revision);
  if (armedRevision !== revision) {
    setArmedRevision(revision);
    setArmedHighRisk(false);
    setArmedTrust(false);
  }

  useEffect(() => {
    setShowRawDetails(false);
  }, [req.requestId]);

  const sharedInput = useMemo<InteractionRequestLike>(
    () => ({
      ...safeReq,
      suggestions: safeReq.suggestions ?? safeReq.permissionSuggestions,
    }),
    [safeReq],
  );
  const presentation = useMemo(() => {
    const localizer: PresentationLocalizer = {
      translate: (key, fallback, values) => {
        const messageKey = PERMISSION_TEXT[key];
        if (!messageKey) return fallback;
        const count = values?.total ?? values?.hidden;
        return t(messageKey, typeof count === 'number' ? { count: formatLocalizedNumber(count, locale) } : undefined);
      },
    };
    return buildPermissionReviewPresentation(sharedInput, localizer);
  }, [sharedInput, t, locale]);
  const sessionSuggestions = useMemo(
    () => sessionScopedPermissionSuggestions(sharedInput.suggestions),
    [sharedInput.suggestions],
  );
  const attachments = useMemo(() => readPermissionAttachments(req), [req]);
  const isHighRisk = Boolean(presentation.riskSummary);
  const isGroupAvatar = req.toolName === GROUP_AVATAR_TOOL;
  const avatarPreview = isGroupAvatar ? groupAvatarPreview(req) : null;
  // The computer only accepts this approval from someone who has seen the picture.
  // A request can be revised under the same id, so what was seen is the picture, not the request.
  const previewKey = `${req.requestId}\0${avatarPreview}`;
  const avatarSeen = avatarPreview !== null && seenPreview === previewKey;
  const isMcpUrl = req.toolName === MCP_URL_TOOL;
  const mcpUrl = isMcpUrl ? mcpRequestUrl(req) : null;
  const canAllow = !pluginInstall.sourceUnverified;
  // These requests are answered on their own terms; a broader approval would skip what they ask for.
  const isPlainPermission = !pluginInstall.isPluginInstall && !isGroupAvatar && !isMcpUrl;
  const canAlwaysAllow = isPlainPermission && sessionSuggestions.length > 0 && !isHighRisk;
  const canAlwaysAllowForge =
    pluginInstall.origin === 'forge' &&
    canAllow &&
    hasPluginInstallAlwaysAllowForge(sharedInput.suggestions);
  const trust = isPlainPermission ? presentation.sharedProviderTrust : undefined;
  const verifiedSourceLabel = pluginInstall.verifiedSource
    ? pluginInstall.verifiedSource.kind === 'local'
      ? t('thread.interaction.installSourceLocal')
      : pluginInstall.verifiedSource.ref
        ? `${pluginInstall.verifiedSource.repository} (${pluginInstall.verifiedSource.ref})`
        : pluginInstall.verifiedSource.repository
    : null;
  const rawInputJson = useMemo(() => {
    if (isGroupAvatar || isMcpUrl) return null;
    if (safeReq.input === undefined || safeReq.input === null) return null;
    if (
      typeof safeReq.input === 'object' &&
      Object.keys(safeReq.input as Record<string, unknown>).length === 0
    ) {
      return null;
    }
    try {
      const formatted = JSON.stringify(safeReq.input, null, 2);
      return attachments || formatted !== presentation.code ? formatted : null;
    } catch {
      return null;
    }
  }, [safeReq.input, presentation.code, attachments, isGroupAvatar, isMcpUrl]);

  const handleAllow = () => {
    if (!canAllow) return;
    if (isHighRisk && !armedHighRisk) {
      setArmedHighRisk(true);
      return;
    }
    void onSubmit(
      buildPermissionDecision(
        'allow',
        isGroupAvatar ? { updatedInput: { groupAvatarPreview: req.requestId } } : undefined,
      ),
    );
  };

  const handleTrust = () => {
    if (!armedTrust) {
      setArmedTrust(true);
      return;
    }
    void onSubmit(
      buildPermissionDecision('allow', { permissionUpdates: [PROVIDER_SHARE_CREDENTIAL_TRUST_SHARE] }),
    );
  };

  return (
    <CardShell
      tone={isHighRisk ? 'danger' : 'caution'}
      icon={isHighRisk ? <ShieldAlert size={14} /> : <Shield size={14} />}
      title={permissionHeading(safeReq, t)}
      badge={isHighRisk ? t('thread.interaction.highRisk') : t('thread.interaction.permissionEyebrow')}
      badgeTone={isHighRisk ? 'danger' : 'muted'}
      queueMeta={queueMeta}
      onCollapse={onCollapse}
      busy={submitting || armedHighRisk || armedTrust}
      error={error}
      footer={
        <>
          <button
            type="button"
            className="nara-icard-btn is-ghost-danger"
            disabled={submitting}
            onClick={() =>
              void onSubmit(buildPermissionDecision('deny', { reason: 'Denied from Nara' }))
            }
          >
            {t(isMcpUrl ? 'common.cancel' : 'thread.interaction.deny')}
          </button>
          {canAllow && (
            <div className="nara-icard-footer-actions">
              {canAlwaysAllowForge && (
                <button
                  type="button"
                  className="nara-icard-btn is-secondary"
                  disabled={submitting}
                  aria-label={t('thread.interaction.alwaysAllowForgeHint')}
                  onClick={() =>
                    void onSubmit(
                      buildPermissionDecision('allow', {
                        permissionUpdates: [PLUGIN_INSTALL_ALWAYS_ALLOW_FORGE],
                      }),
                    )
                  }
                >
                  {t('thread.interaction.alwaysAllowForge')}
                </button>
              )}
              {canAlwaysAllow && (
                <button
                  type="button"
                  className="nara-icard-btn is-secondary"
                  disabled={submitting}
                  onClick={() =>
                    void onSubmit(
                      buildPermissionDecision('allow', { permissionUpdates: sessionSuggestions }),
                    )
                  }
                >
                  {t('thread.interaction.alwaysAllow')}
                </button>
              )}
              <button
                type="button"
                className={`nara-icard-btn ${armedHighRisk ? 'is-danger-solid' : 'is-primary'}`}
                disabled={submitting || (isGroupAvatar && !avatarSeen) || (isMcpUrl && !mcpUrl)}
                onClick={handleAllow}
              >
                {submitting && <Spinner size={13} />}
                <span>
                  {armedHighRisk
                    ? t('thread.interaction.allowConfirm')
                    : t(isMcpUrl ? 'thread.interaction.mcpUrlDone' : 'thread.interaction.allow')}
                </span>
              </button>
            </div>
          )}
        </>
      }
    >
      {avatarPreview && (
        <img
          key={previewKey}
          className="nara-icard-avatar-preview"
          src={avatarPreview}
          alt={presentation.description ?? ''}
          onLoad={() => setSeenPreview(previewKey)}
        />
      )}
      {presentation.sourceDescription && (
        <p className="nara-icard-source">{presentation.sourceDescription}</p>
      )}
      {presentation.description && (
        <p className="nara-icard-desc">{presentation.description}</p>
      )}
      {verifiedSourceLabel && (
        <p className="nara-icard-desc">
          {t('thread.interaction.installSourceLabel', { source: verifiedSourceLabel })}
        </p>
      )}
      {canAlwaysAllowForge && (
        <p className="nara-icard-desc">{t('thread.interaction.alwaysAllowForgeHint')}</p>
      )}
      {pluginInstall.sourceUnverified && (
        <div className="nara-icard-callout is-danger">
          <ShieldAlert size={13} aria-hidden="true" />
          <span>{t('thread.interaction.installSourceUnverified')}</span>
        </div>
      )}
      {presentation.autoReviewReason && (
        <p className="nara-icard-desc">{presentation.autoReviewReason}</p>
      )}
      {isHighRisk && (
        <div className="nara-icard-callout is-danger">
          <ShieldAlert size={13} aria-hidden="true" />
          <span>{t('thread.interaction.highRiskHint')}</span>
        </div>
      )}
      {mcpUrl && (
        <a className="nara-icard-link" href={mcpUrl} target="_blank" rel="noopener noreferrer">
          <span>{mcpUrl}</span>
          <ExternalLink size={13} aria-hidden="true" />
        </a>
      )}
      {attachments && <PermissionAttachments attachments={attachments} />}
      {presentation.code && !attachments && !isGroupAvatar && !isMcpUrl && (
        <pre className="nara-icard-code">{presentation.code}</pre>
      )}
      {trust && (
        <div className="nara-icard-trust">
          <div>
            <strong>
              {trust.providerLabel
                ? t('thread.interaction.trustShareTitleWithProvider', {
                    name: trust.ownerName,
                    provider: trust.providerLabel,
                  })
                : t('thread.interaction.trustShareTitle', { name: trust.ownerName })}
            </strong>
            <span>{t('thread.interaction.trustShareScope')}</span>
          </div>
          <button
            type="button"
            className="nara-icard-btn is-secondary"
            disabled={submitting}
            onClick={handleTrust}
          >
            {t(armedTrust ? 'thread.interaction.trustShareConfirm' : 'thread.interaction.trustShareAction')}
          </button>
        </div>
      )}
      {rawInputJson && (
        <div className="nara-icard-disclosure">
          <button
            type="button"
            className="nara-icard-disclosure-trigger"
            aria-expanded={showRawDetails}
            onClick={() => setShowRawDetails((v) => !v)}
          >
            {showRawDetails ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            <span>{t('thread.interaction.details')}</span>
          </button>
          {showRawDetails && <pre className="nara-icard-code is-secondary">{rawInputJson}</pre>}
        </div>
      )}
    </CardShell>
  );
}

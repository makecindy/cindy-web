import { createContext, useContext, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { isSharedTaskPeer } from '@cindy/device-link';
import { ShieldCheck } from 'lucide-react';
import { api } from '../api';
import { useI18n } from '../i18n';
import { interactionSubmissionStore } from '../interactionQuestionModel';
import type { WebPluginAuthIdentity } from '../net/pluginOauthClient';
import { INTERACTION_NOT_ACCEPTED_ERROR_CODE } from '../runtimeErrorCodes';
import { makeThreadKey } from '../threadKey';
import { readBotAuthorization } from '../transcript/botAuthorization';
import type { TranscriptSystemCard } from '../transcript/systemCards';
import type { InteractionRequest } from '../types';
import { PluginSetupInteractionCard } from './interactions/PluginSetupInteractionCard';

export interface AuthorizationCardHost {
  authIdentity: WebPluginAuthIdentity | null;
  active: boolean;
  onOpenRemoteDesktop?: () => void;
}

export const AuthorizationCardHostContext = createContext<AuthorizationCardHost>({
  authIdentity: null,
  active: true,
});

export function BotAuthorizationCard({
  card,
  executorId,
  executorOnline,
  sessionId,
}: {
  card: TranscriptSystemCard;
  executorId: string;
  executorOnline: boolean;
  sessionId?: string | null;
}) {
  const { t } = useI18n();
  const authorization = useMemo(() => readBotAuthorization(card.data), [card.data]);
  if (!authorization || authorization.sessionId !== sessionId) {
    return (
      <div className="nara-syscard">
        <div className="nara-syscard-head">
          <ShieldCheck size={13} className="nara-syscard-icon" aria-hidden="true" />
          <span className="nara-syscard-title">{t('systemCard.botAuth.title')}</span>
        </div>
        {card.fallbackText && <div className="nara-syscard-text">{card.fallbackText}</div>}
      </div>
    );
  }
  return (
    <AuthorizationSetup
      request={authorization.request}
      executorId={executorId}
      executorOnline={executorOnline}
      sessionId={authorization.sessionId}
    />
  );
}

function AuthorizationSetup({
  request,
  executorId,
  executorOnline,
  sessionId,
}: {
  request: InteractionRequest;
  executorId: string;
  executorOnline: boolean;
  sessionId: string;
}) {
  const { t } = useI18n();
  const { authIdentity, active, onOpenRemoteDesktop } = useContext(AuthorizationCardHostContext);
  const { requestId, revision } = request;
  const terminal = request.terminal === true;
  const guest = isSharedTaskPeer(executorId);
  const guestNote = t('thread.mcpApp.sharedTaskReadOnly');
  // Guests of a shared task can neither connect nor cancel, so they see the finished layout.
  const shownRequest = useMemo(
    () => (guest ? { ...request, terminal: true, ...(terminal ? {} : { intro: guestNote }) } : request),
    [guest, guestNote, request, terminal],
  );
  const submissionKey = interactionSubmissionStore.makeKey(
    makeThreadKey(executorId, sessionId),
    requestId,
  );
  const { submitting, error } = useSyncExternalStore(
    (listener) => interactionSubmissionStore.subscribe(submissionKey, listener),
    () => interactionSubmissionStore.get(submissionKey),
  );

  // A newer revision answers an error already shown. A cancel still in flight keeps its own
  // outcome, so a failure is never silent while the request is open.
  const seenRevisionRef = useRef(revision);
  useEffect(() => {
    if (seenRevisionRef.current === revision) return;
    seenRevisionRef.current = revision;
    if (interactionSubmissionStore.get(submissionKey).error) {
      interactionSubmissionStore.delete(submissionKey);
    }
  }, [submissionKey, revision]);

  const cancel = async (decision: unknown): Promise<boolean> => {
    const token = interactionSubmissionStore.begin(submissionKey);
    if (!token) return false;
    try {
      await api.resolveInteraction(executorId, requestId, decision, { requireAccepted: true });
      return interactionSubmissionStore.finish(submissionKey, token);
    } catch (err) {
      const refused =
        (err as { code?: unknown } | null)?.code === INTERACTION_NOT_ACCEPTED_ERROR_CODE;
      interactionSubmissionStore.fail(
        submissionKey,
        token,
        t(
          refused
            ? 'thread.interaction.plugin.error.ACTION_FAILED'
            : 'thread.interaction.submitFailed',
        ),
      );
      return false;
    }
  };

  return (
    <PluginSetupInteractionCard
      req={shownRequest}
      executorId={executorId}
      executorOnline={executorOnline}
      active={active}
      authIdentity={authIdentity}
      onOpenRemoteDesktop={onOpenRemoteDesktop}
      submitting={submitting}
      error={terminal ? null : error}
      onSubmit={cancel}
    />
  );
}

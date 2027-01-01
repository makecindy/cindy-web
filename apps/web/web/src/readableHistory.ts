import { isSharedTaskPeer } from '@cindy/device-link';
import {
  canOfferCodexHistoryRecovery,
  isRemoteCompactEncryptedContentError,
} from '@cindy/maker-shared/error-redaction';
import { localizeCodedError, type CodedErrorTranslate } from './codedError';
import { formatTabCallError } from './components/thread/types';
import type { MessageKey } from './i18n/en';
import { isDeviceMissingChannelError, readHostErrorCode } from './net/channelErrors';
import { isAnswerLost } from './net/uncertainDelivery';
import type { UnifiedThread } from './types';

/** The provider refused the encrypted reasoning that another account or model left in the history. */
const INVALID_ENCRYPTED_CONTENT_RE =
  /invalid_encrypted_content|invalid-argument[\s\S]{0,160}encrypted_content|could not decrypt(?: the provided)? encrypted_content|encrypted content(?: for item [^\r\n]{1,128})? could not be (?:decrypted|verified|parsed)/i;

export function canContinueInNewTask(
  thread: Pick<
    UnifiedThread,
    | 'executorId'
    | 'executorOnline'
    | 'agentKind'
    | 'agentDeviceId'
    | 'remoteHostId'
    | 'isBuddyThread'
    | 'orcaRole'
    | 'orcaRemoteLead'
  >,
  error: { text: string; reason?: string | null },
): boolean {
  if (!thread.executorOnline || isSharedTaskPeer(thread.executorId)) return false;
  // A copy of a Worker's task would leave its team without telling the Lead.
  if (thread.isBuddyThread || thread.orcaRole === 'worker') return false;
  if (thread.orcaRemoteLead && thread.orcaRemoteLead.releasedAt == null) return false;
  if (thread.agentKind !== 'codex' || thread.remoteHostId || thread.agentDeviceId) return false;
  // The computer recovers from a failed remote compaction by itself on the next Retry.
  if (isRemoteCompactEncryptedContentError(error.text, error.reason)) return false;
  return (
    canOfferCodexHistoryRecovery({ message: error.text, agentKind: thread.agentKind }) ||
    INVALID_ENCRYPTED_CONTENT_RE.test(error.text)
  );
}

const REFUSAL_KEYS: ReadonlyMap<string | undefined, MessageKey> = new Map([
  ['SOURCE_NEVER_RAN', 'messageActionBar.forkErrors.sourceNeverRan'],
  ['FORK_UNSUPPORTED_HISTORY', 'messageActionBar.forkErrors.unsupportedHistory'],
  ['CODEX_FORK_STATE_UNAVAILABLE', 'messageActionBar.forkErrors.codexStateUnavailable'],
]);

export function formatContinueInNewTaskError(
  error: unknown,
  t: CodedErrorTranslate,
  locale: string,
): string {
  if (isDeviceMissingChannelError(error)) return t('pr.hint.unsupported');
  if (isAnswerLost(error)) return t('messageActionBar.forkErrors.outcomeUnknown');
  const refusal = REFUSAL_KEYS.get(readHostErrorCode(error));
  if (refusal) return t(refusal);
  return localizeCodedError(formatTabCallError(error, t('account.signOutReloadOtherTabs')), t, {
    locale,
  });
}

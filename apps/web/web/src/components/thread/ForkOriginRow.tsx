import { useContext } from 'react';
import { ChevronRight, Split } from 'lucide-react';
import { formatThreadDisplayTitle, useI18n } from '../../i18n';
import {
  ArchivedThreadLookupContext,
  BuddyLookupContext,
  KnownThreadLookupContext,
  sessionDeepLinkHref,
} from '../../messageLinks';
import { makeThreadKey } from '../../threadKey';
import type { ThreadForkOrigin } from '../../types';
import { NaraLink } from '../NaraLink';

export function ForkOriginRow({
  itemKey,
  origin,
  executorId,
}: {
  itemKey: string;
  origin: ThreadForkOrigin;
  executorId: string;
}) {
  const { t } = useI18n();
  const isArchived = useContext(ArchivedThreadLookupContext);
  const buddies = useContext(BuddyLookupContext);
  const lookupThread = useContext(KnownThreadLookupContext);
  // Null in a task someone shared with us: the original is not part of what they shared.
  const href = sessionDeepLinkHref(
    { sessionId: origin.sessionId, deviceId: null, messageClientId: origin.messageClientId },
    executorId,
    isArchived,
    undefined,
    buddies,
  );
  if (!href) return null;
  const title = lookupThread(makeThreadKey(executorId, origin.sessionId))?.title;
  return (
    <div className="nara-route-divider" data-transcript-key={itemKey}>
      <span className="nara-route-divider-pill">
        <Split size={12} strokeWidth={1.9} aria-hidden="true" />
        <NaraLink
          href={href}
          className="nara-route-divider-label is-link"
          title={title ? formatThreadDisplayTitle(title, t) : undefined}
        >
          {t('thread.forkOrigin')}
          <ChevronRight size={12} strokeWidth={1.9} className="nara-route-divider-chevron" aria-hidden="true" />
        </NaraLink>
      </span>
    </div>
  );
}

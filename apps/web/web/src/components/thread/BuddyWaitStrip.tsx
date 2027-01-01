import { useContext, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, ChevronUp, Inbox } from 'lucide-react';
import type { BuddyWait } from '../../buddyWaits';
import { formatThreadDisplayTitle, useI18n } from '../../i18n';
import { ActiveThreadsContext, ArchivedThreadLookupContext, sessionDeepLinkHref } from '../../messageLinks';
import type { UnifiedThread } from '../../types';
import { InteractionCard } from '../InteractionCard';
import { NaraLink } from '../NaraLink';
import { useBuddyWaits } from './useBuddyWaits';

function WaitingTask({ thread, showDevice }: { thread: UnifiedThread; showDevice: boolean }) {
  const { t } = useI18n();
  const isArchived = useContext(ArchivedThreadLookupContext);
  const title = formatThreadDisplayTitle(thread.title, t);
  const href = sessionDeepLinkHref(
    { sessionId: thread.sessionId, deviceId: thread.executorId, messageClientId: null },
    thread.executorId,
    isArchived,
  );
  const body = (
    <>
      <span className="nara-buddy-wait-title">{title}</span>
      {showDevice && <span className="nara-buddy-wait-device">{thread.executorName}</span>}
    </>
  );
  return href ? (
    <NaraLink href={href} className="nara-buddy-wait-task" title={t('message.startedTasks.open', { title })}>
      {body}
      <ArrowUpRight size={13} aria-hidden="true" />
    </NaraLink>
  ) : (
    <span className="nara-buddy-wait-task">{body}</span>
  );
}

export function BuddyWaitStrip({
  activeThread,
  visible,
  ownCardOpen,
  onCollapseOwnCard,
  onToast,
}: {
  activeThread: UnifiedThread;
  visible: boolean;
  ownCardOpen: boolean;
  onCollapseOwnCard: () => void;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
}) {
  const { t, tp } = useI18n();
  const { cards, links, count, answer } = useBuddyWaits(activeThread, useContext(ActiveThreadsContext), visible);
  const toastGuardRef = useRef({ mounted: false, visible, threadId: activeThread.id });
  toastGuardRef.current.visible = visible;
  toastGuardRef.current.threadId = activeThread.id;
  useEffect(() => {
    toastGuardRef.current.mounted = true;
    return () => {
      toastGuardRef.current.mounted = false;
    };
  }, []);
  const [expanded, setExpanded] = useState(false);
  const open = expanded && !ownCardOpen;
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [lastIndex, setLastIndex] = useState(0);
  const selected = cards.findIndex(({ key }) => key === selectedKey);
  const index = selected >= 0 ? selected : Math.min(lastIndex, cards.length - 1);
  const wait = cards[index];
  useEffect(() => {
    if (!open || !wait) return;
    setSelectedKey(wait.key);
    setLastIndex(index);
  }, [index, open, wait]);
  useEffect(() => {
    if (count === 0 || ownCardOpen) setExpanded(false);
  }, [count, ownCardOpen]);
  if (count === 0) return null;

  const label = tp(count, 'thread.waits.one', 'thread.waits.many');
  if (!open) {
    return (
      <div className="nara-buddy-waits">
        <button
          type="button"
          className="nara-icard-mini"
          aria-expanded={false}
          onClick={() => {
            if (ownCardOpen) onCollapseOwnCard();
            setExpanded(true);
          }}
        >
          <span className="nara-icard-icon" aria-hidden="true">
            <Inbox size={14} />
          </span>
          <span className="nara-icard-mini-label">{label}</span>
          <span className="nara-icard-mini-right">
            <ChevronUp size={14} aria-hidden="true" />
          </span>
        </button>
      </div>
    );
  }

  const showDevice =
    new Set([activeThread.executorId, ...[...cards.map(({ thread }) => thread), ...links].map((thread) => thread.executorId)])
      .size > 1;
  const originThreadId = activeThread.id;
  const resolve = async (target: BuddyWait, decision: unknown) => {
    const outcome = await answer(target, decision);
    const guard = toastGuardRef.current;
    if (outcome === 'gone' && guard.mounted && guard.visible && guard.threadId === originThreadId) {
      onToast?.(t('thread.waits.noLongerPending'), 'info');
    }
  };
  return (
    <div className="nara-buddy-waits is-open" role="region" aria-label={label}>
      {wait ? (
        <>
          <WaitingTask thread={wait.thread} showDevice={showDevice} />
          <InteractionCard
            key={wait.key}
            entry={wait.entry}
            threadId={wait.thread.id}
            executorId={wait.thread.executorId}
            executorOnline={wait.thread.executorOnline}
            active={visible}
            mediaContext={{
              executorId: wait.thread.executorId,
              executorOnline: wait.thread.executorOnline,
              workingDir: wait.thread.workingDir,
              projectDir: wait.thread.projectDir,
              sessionId: wait.thread.sessionId,
              remoteHostId: wait.thread.remoteHostId,
              cacheScope: wait.requestId,
              visible,
            }}
            queueMeta={cards.length > 1 ? { index, total: cards.length, onSelect: (next) => setSelectedKey(cards[next]?.key ?? null) } : undefined}
            pendingRequestIds={cards.flatMap(({ thread, requestId }) =>
              thread.id === wait.thread.id ? [requestId] : [],
            )}
            onCollapse={() => setExpanded(false)}
            onResolve={(_requestId, decision) => resolve(wait, decision)}
          />
        </>
      ) : (
        <button
          type="button"
          className="nara-icard-mini"
          aria-expanded
          onClick={() => setExpanded(false)}
        >
          <span className="nara-icard-icon" aria-hidden="true">
            <Inbox size={14} />
          </span>
          <span className="nara-icard-mini-label">{label}</span>
          <span className="nara-icard-mini-right is-open">
            <ChevronUp size={14} aria-hidden="true" />
          </span>
        </button>
      )}
      {links.map((thread) => (
        <WaitingTask key={thread.id} thread={thread} showDevice={showDevice} />
      ))}
    </div>
  );
}

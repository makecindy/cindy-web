import { useContext } from 'react';
import { ChevronRight, CornerDownRight } from 'lucide-react';
import { formatThreadDisplayTitle, useI18n, type MessageKey } from '../i18n';
import {
  ArchivedThreadLookupContext,
  BuddyLookupContext,
  KnownThreadLookupContext,
  resolveSessionDeepLinkDeviceId,
  sessionDeepLinkHref,
} from '../messageLinks';
import { makeThreadKey } from '../threadKey';
import type { StartedTask } from '../startedTaskReceipt';
import { linkedTaskStatus, startedTaskLink, type LinkedTaskStatus } from '../startedTasks';
import { NaraLink } from './NaraLink';
import { ThreadCrystal } from './ThreadCrystal';

const STATUS_LABEL: Record<LinkedTaskStatus, MessageKey> = {
  running: 'thread.runningLabel',
  'needs-you': 'message.startedTasks.needsYou',
  idle: 'message.startedTasks.idle',
};

function useLinkedTasks(executorId: string) {
  const isArchived = useContext(ArchivedThreadLookupContext);
  const buddies = useContext(BuddyLookupContext);
  const lookupThread = useContext(KnownThreadLookupContext);
  const resolve = (task: StartedTask) => {
    const link = startedTaskLink(task);
    const deviceId = link ? resolveSessionDeepLinkDeviceId(link, executorId, buddies) : null;
    const threadId = link && deviceId ? makeThreadKey(deviceId, link.sessionId) : null;
    const thread = threadId ? lookupThread(threadId) : undefined;
    const status = threadId && isArchived(threadId) ? null : linkedTaskStatus(thread);
    return { link, thread, status };
  };
  return { resolve, isArchived, buddies };
}

export function StartedTasksAttention({ tasks, executorId }: { tasks: readonly StartedTask[]; executorId: string }) {
  const { t } = useI18n();
  const { resolve } = useLinkedTasks(executorId);
  if (!tasks.some((task) => resolve(task).status === 'needs-you')) return null;
  const label = t(STATUS_LABEL['needs-you']);
  return (
    <span className="nara-started-task-icon needs-you" role="img" aria-label={label} title={label}>
      <ThreadCrystal running={false} size={13} />
    </span>
  );
}

function StartedTaskLink({ task, executorId }: { task: StartedTask; executorId: string }) {
  const { t } = useI18n();
  const { resolve, isArchived, buddies } = useLinkedTasks(executorId);
  const { link, thread, status } = resolve(task);
  const title = formatThreadDisplayTitle(thread?.title || task.title, t);
  const href = link ? sessionDeepLinkHref(link, executorId, isArchived, undefined, buddies) : null;
  const statusLabel = status ? t(STATUS_LABEL[status]) : undefined;
  const body = (
    <>
      <span
        className={`nara-started-task-icon ${status ?? 'is-unknown'}`}
        data-status={status ?? undefined}
        role={statusLabel ? 'img' : undefined}
        aria-label={statusLabel}
        aria-hidden={statusLabel ? undefined : true}
        title={statusLabel}
      >
        <ThreadCrystal running={status === 'running'} size={13} />
      </span>
      <span className="nara-started-task-title">{title}</span>
    </>
  );
  return (
    <div className="nara-started-task">
      <CornerDownRight size={13} strokeWidth={1.8} className="nara-started-task-arrow" aria-hidden="true" />
      <span className="nara-started-task-verb">
        {t(task.created ? 'message.startedTasks.started' : 'message.startedTasks.handedTo')}
      </span>
      {href ? (
        <NaraLink href={href} className="nara-started-task-link" title={t('message.startedTasks.open', { title })}>
          {body}
          <ChevronRight size={13} strokeWidth={1.8} className="nara-started-task-chevron" aria-hidden="true" />
        </NaraLink>
      ) : (
        <span className="nara-started-task-link is-static" title={title}>
          {body}
        </span>
      )}
    </div>
  );
}

export function StartedTaskLinks({
  tasks,
  executorId,
}: {
  tasks: readonly StartedTask[];
  executorId: string;
}) {
  if (tasks.length === 0) return null;
  return (
    <div className="nara-started-tasks">
      {tasks.map((task) => (
        <StartedTaskLink key={`${task.taskLink ?? ''}\0${task.deviceId ?? ''}\0${task.sessionId}`} task={task} executorId={executorId} />
      ))}
    </div>
  );
}

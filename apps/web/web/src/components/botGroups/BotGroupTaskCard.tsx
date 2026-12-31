import { ChevronRight, ExternalLink, ListTodo } from 'lucide-react';
import type { BotGroupMessageView } from '@cindy/maker-shared/botGroupChat';
import { useI18n } from '../../i18n';
import { makeThreadKey } from '../../threadKey';

function taskStateLabel(state: string, t: ReturnType<typeof useI18n>['t']): string {
  switch (state) {
    case 'started':
    case 'running':
      return t('botGroup.task.state.started');
    case 'waiting':
      return t('botGroup.task.state.waiting');
    case 'completed':
      return t('botGroup.task.state.completed');
    case 'failed':
      return t('botGroup.task.state.failed');
    case 'cancelled':
      return t('botGroup.task.state.cancelled');
    case 'timed-out':
      return t('botGroup.task.state.timedOut');
    default:
      return t('botGroup.task.state.idle');
  }
}

export function BotGroupTaskCard({
  title,
  state,
  summary,
  prUrl,
  onOpen,
}: {
  title?: string;
  state?: string;
  summary?: string;
  prUrl?: string;
  onOpen?: () => void;
}) {
  const { t } = useI18n();
  const head = (
    <>
      <ListTodo size={14} aria-hidden="true" />
      <span className="nara-bg-task-title">{title || t('botGroup.task.label')}</span>
      {state && (
        <span className={`nara-bg-task-state is-${state}`}>
          {(state === 'started' || state === 'running') && (
            <span className="nara-bg-live-dot" aria-hidden="true" />
          )}
          <span>{taskStateLabel(state, t)}</span>
        </span>
      )}
    </>
  );
  return (
    <div className={`nara-bg-task-card ${onOpen ? 'is-openable' : ''}`}>
      {onOpen ? (
        <button
          type="button"
          className="nara-bg-task-head"
          title={t('botGroup.task.open')}
          onClick={onOpen}
        >
          {head}
          <ChevronRight size={14} className="nara-bg-task-open" aria-hidden="true" />
        </button>
      ) : (
        <div className="nara-bg-task-head">{head}</div>
      )}
      {summary && <div className="nara-bg-task-summary">{summary}</div>}
      {prUrl && (
        <a href={prUrl} target="_blank" rel="noopener noreferrer" className="nara-bg-task-pr">
          <span>PR</span>
          <ExternalLink size={11} />
        </a>
      )}
    </div>
  );
}

/** Tasks a message started. Only the person a task belongs to is given one that opens. */
export function BotGroupMessageTasks({
  groupId,
  message,
  executorId,
  onOpenTask,
}: {
  groupId: string;
  message: BotGroupMessageView;
  executorId: string | null;
  onOpenTask?: (threadId: string) => void;
}) {
  const process = message.process?.groupId === groupId ? message.process : undefined;
  const liveTasks = message.liveTasks ?? [];
  const shown = new Set(liveTasks.map((task) => task.taskId));
  const startedTasks = process?.startedTasks ?? [];
  const ownTasks = startedTasks.filter((task) => !shown.has(task.taskId));
  const opener = (task: { taskId: string; deviceId?: string | null }) => {
    const deviceId =
      task.deviceId ||
      startedTasks.find((started) => started.taskId === task.taskId)?.deviceId ||
      process?.deviceId ||
      executorId;
    return onOpenTask && deviceId
      ? () => onOpenTask(makeThreadKey(deviceId, task.taskId))
      : undefined;
  };
  if (liveTasks.length === 0 && ownTasks.length === 0) return null;
  return (
    <div className="nara-bg-live-tasks">
      {liveTasks.map((task) => (
        <BotGroupTaskCard
          key={task.taskId}
          title={task.title}
          state={task.state}
          summary={task.summary}
          prUrl={task.prUrl}
          onOpen={task.openable ? opener(task) : undefined}
        />
      ))}
      {ownTasks.map((task) => (
        <BotGroupTaskCard key={task.taskId} onOpen={opener(task)} />
      ))}
    </div>
  );
}

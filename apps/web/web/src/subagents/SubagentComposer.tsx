import { useId, useSyncExternalStore } from 'react';
import type { SubagentControlAction } from '@cindy/maker-shared/subagent-workspace';
import { ArrowUp, CornerDownRight, Square } from 'lucide-react';
import { localizeCodedError } from '../codedError';
import { Spinner } from '../components/Spinner';
import { useI18n } from '../i18n';
import { isImeComposing } from '../ime';
import {
  controlSubagent,
  editSubagentMessage,
  possibleRepeat,
  readSubagentControl,
  subagentActions,
  subagentTarget,
  subscribeSubagentControls,
} from './subagentControl';
import type { SubagentRunDetail } from './subagentModel';

const MAX_MESSAGE_CHARS = 32_000;

/** Sends instructions to a running or finished subagent, or stops it. */
export function SubagentComposer({
  threadId,
  run,
  online,
  parentIsPi,
  onSettled,
}: {
  threadId: string;
  run: SubagentRunDetail;
  online: boolean;
  parentIsPi: boolean;
  onSettled: () => void;
}) {
  const { t, locale } = useI18n();
  const noteId = useId();
  const state = useSyncExternalStore(subscribeSubagentControls, () =>
    readSubagentControl(threadId, run.id),
  );
  const { text, childId, busy, failure } = state;
  const target = subagentTarget(run, childId);
  const actions = subagentActions(run, childId === null ? null : target, parentIsPi);
  const message = text.trim();
  const choosing =
    childId !== null &&
    (run.status === 'running' || (!target && subagentActions(run, null, parentIsPi).send !== null));
  if (!actions.send && !actions.stop && !message && !choosing && !busy) return null;

  const ready = online && !busy;
  const repeat = possibleRepeat(state, target, actions);
  const canSend = ready && message.length > 0 && !repeat;
  const sendAction = actions.send ?? 'follow_up';
  const request = (action: SubagentControlAction) => {
    void controlSubagent(threadId, run, action, target).then(onSettled);
  };
  const children = run.children ?? [];
  const names = children.map((child) => child.title ?? child.task ?? (child.role || child.id));
  const problem = !online
    ? t('subagents.offline')
    : failure && (failure.action !== 'stop' || actions.stop)
      ? failure.kind === 'failed'
        ? t('subagents.control.failed', {
            reason: localizeCodedError(failure.reason ?? '', t, { locale }).replace(
              /^(?:\[[A-Z0-9_]+\]\s*)+/,
              '',
            ),
          }).trim()
        : failure.action === 'stop' && failure.kind === 'unconfirmed'
          ? t('subagents.control.stopUnconfirmed')
          : t(`subagents.control.${failure.kind}`)
      : null;
  // A second try that failed does not tell what became of the first one.
  const doubt = repeat && online ? t('subagents.control.unconfirmed') : null;
  const ended = !actions.send && !actions.stop && !busy ? t('subagents.control.ended') : null;
  const note = [problem, doubt].filter(Boolean).join(' ') || ended;

  return (
    <div className="nara-agent-composer">
      <div className="nara-msg-editor" aria-busy={busy !== null || undefined}>
        <textarea
          className="nara-msg-editor-input"
          aria-label={t('subagents.control.message')}
          aria-describedby={note ? noteId : undefined}
          placeholder={t(
            sendAction === 'resume' ? 'subagents.control.resumeHint' : 'subagents.control.message',
          )}
          value={text}
          rows={1}
          maxLength={MAX_MESSAGE_CHARS}
          readOnly={busy !== null}
          onChange={(event) => editSubagentMessage(threadId, run.id, { text: event.target.value })}
          onKeyDown={(event) => {
            if (isImeComposing(event.nativeEvent)) return;
            if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
            event.preventDefault();
            if (canSend && actions.send) request(actions.send);
          }}
        />
        <div className="nara-msg-editor-foot">
          {(children.length > 1 || childId !== null) && (
            <select
              className="nara-agent-target"
              aria-label={t('subagents.control.target')}
              title={t('subagents.control.target')}
              value={target === undefined ? 'gone' : (target?.id ?? '')}
              disabled={busy !== null}
              onChange={(event) =>
                editSubagentMessage(threadId, run.id, { childId: event.target.value || null })
              }
            >
              {target === undefined && (
                <option value="gone" disabled>
                  —
                </option>
              )}
              <option value="">{t('subagents.control.all')}</option>
              {children.map((child, index) => (
                <option key={child.id} value={child.id}>
                  {names.filter((name) => name === names[index]).length > 1
                    ? `${index + 1}. ${names[index]}`
                    : names[index]}
                </option>
              ))}
            </select>
          )}
          {actions.stop && (
            <button
              type="button"
              className="nara-msg-editor-btn"
              disabled={!ready}
              title={t('subagents.control.stop')}
              aria-label={t('subagents.control.stop')}
              onClick={() => request('stop')}
            >
              {busy === 'stop' ? <Spinner size={13} /> : <Square size={13} aria-hidden="true" />}
            </button>
          )}
          {actions.steer && (
            <button
              type="button"
              className="nara-msg-editor-btn"
              disabled={!canSend}
              title={t('subagents.control.steer')}
              aria-label={t('subagents.control.steer')}
              onClick={() => request('steer')}
            >
              {busy === 'steer' ? (
                <Spinner size={13} />
              ) : (
                <CornerDownRight size={15} aria-hidden="true" />
              )}
            </button>
          )}
          <button
            type="button"
            className="nara-msg-editor-btn is-send"
            disabled={!canSend || !actions.send}
            title={t(`subagents.control.${sendAction}`)}
            aria-label={t(`subagents.control.${sendAction}`)}
            onClick={() => request(sendAction)}
          >
            {busy === sendAction ? (
              <Spinner size={13} />
            ) : (
              <ArrowUp size={15} strokeWidth={2.25} aria-hidden="true" />
            )}
          </button>
        </div>
        {note && (
          <div
            id={noteId}
            className={`nara-agent-composer-note${failure && online ? ' is-error' : ''}`}
            role={failure ? 'alert' : 'status'}
          >
            <span>{note}</span>
            {repeat?.action && (
              <button
                type="button"
                className="nara-agent-retry"
                disabled={!ready}
                onClick={() => request(repeat.action!)}
              >
                {t(repeat.same ? 'subagents.control.sendAgain' : `subagents.control.${repeat.action}`)}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

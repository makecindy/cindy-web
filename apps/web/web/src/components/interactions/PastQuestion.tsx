import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, Reply } from 'lucide-react';
import type { AskQuestion } from '@cindy/maker-shared/interaction';
import { api } from '../../api';
import { useI18n } from '../../i18n';
import type { QuestionReply } from '../../questionReplies';
import { QUESTION_ALREADY_ANSWERED_ERROR_CODE } from '../../runtimeErrorCodes';
import { withdrawnQuestionStore } from '../../withdrawnQuestionStore';
import { InteractionCard } from '../InteractionCard';
import type { MarkdownMediaContext } from '../MarkdownProse';
import { Spinner } from '../Spinner';

export interface PastQuestionHost {
  threadId: string;
  canAnswer: boolean;
  replies: ReadonlyMap<string, QuestionReply>;
  onShowMessage: (hash: string) => void;
  /** The question that was opened from outside its card. */
  openQuestionId?: string | null;
  onQuestionOpened?: () => void;
}

export const PastQuestionContext = createContext<PastQuestionHost | null>(null);

export interface PastQuestion {
  reply?: QuestionReply;
  canAnswer: boolean;
  editing: boolean;
  /** The computer already had an answer, so this one was not sent. */
  refused: boolean;
  edit: () => void;
  close: () => void;
  markSent: () => void;
  markRefused: () => void;
  host: PastQuestionHost | null;
}

export function usePastQuestion(
  requestId: string | undefined,
  persistId: string | undefined,
  questions: readonly AskQuestion[],
): PastQuestion {
  const host = useContext(PastQuestionContext);
  const [editing, setEditing] = useState(false);
  const [sentFor, setSentFor] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<{ questionsKey: string; replySeen: boolean } | null>(null);
  const reply = requestId ? host?.replies.get(requestId) : undefined;
  const questionsKey = JSON.stringify(questions);
  // The computer's own record replaces ours, so a reply that is withdrawn later can be given again.
  if (sentFor !== null && (reply || sentFor !== questionsKey)) setSentFor(null);
  if (refusal && refusal.replySeen !== Boolean(reply)) {
    setRefusal(reply ? { ...refusal, replySeen: true } : null);
  }
  if (editing && reply) setEditing(false);
  const sent = sentFor === questionsKey;
  const open = Boolean(host && requestId && persistId) && questions.length > 0 && !reply && !sent;
  const canAnswer = open && refusal?.questionsKey !== questionsKey && Boolean(host?.canAnswer);
  const isOpenedOutside = Boolean(persistId && host?.openQuestionId === persistId);
  const onQuestionOpened = host?.onQuestionOpened;
  useEffect(() => {
    if (!isOpenedOutside) return;
    if (canAnswer) setEditing(true);
    onQuestionOpened?.();
  }, [canAnswer, isOpenedOutside, onQuestionOpened]);
  return {
    reply: reply ?? (sent && questions.length > 0 ? { clientId: '', status: 'sending' } : undefined),
    canAnswer,
    editing: editing && open,
    refused: refusal !== null,
    edit: () => {
      setRefusal(null);
      setEditing(true);
    },
    close: () => setEditing(false),
    markSent: () => {
      setEditing(false);
      setSentFor(questionsKey);
    },
    markRefused: () => {
      setEditing(false);
      setRefusal({ questionsKey, replySeen: false });
    },
    host,
  };
}

export function PastQuestionStatus({ past }: { past: PastQuestion }) {
  const { t } = useI18n();
  const { reply, host } = past;
  if (reply?.status === 'sent') {
    return (
      <button
        type="button"
        className="nara-tcard-status is-positive is-link"
        onClick={() => host?.onShowMessage(`#msg=${encodeURIComponent(reply.clientId)}`)}
      >
        <span>{t('thread.interaction.answeredBelow')}</span>
        <ArrowDown size={11} aria-hidden="true" />
      </button>
    );
  }
  if (reply?.status === 'unsent') {
    return <span className="nara-tcard-status">{t('thread.unsentLabel')}</span>;
  }
  if (reply) {
    return (
      <span className="nara-tcard-status is-sending">
        <Spinner size={11} />
        <span>{t('thread.interaction.answerSending')}</span>
      </span>
    );
  }
  return null;
}

export function PastQuestionButton({ past }: { past: PastQuestion }) {
  const { t } = useI18n();
  if (!past.canAnswer) return null;
  const label = t('thread.interaction.answerPast');
  return (
    <button
      type="button"
      className="nara-tcard-toggle"
      aria-label={label}
      title={label}
      onClick={past.edit}
    >
      <Reply size={14} aria-hidden="true" />
    </button>
  );
}

export function PastQuestionEditor({
  past,
  threadId,
  requestId,
  persistId,
  questions,
  mediaContext,
}: {
  past: PastQuestion;
  threadId: string;
  requestId: string;
  persistId: string;
  questions: readonly AskQuestion[];
  mediaContext?: MarkdownMediaContext;
}) {
  const questionsKey = JSON.stringify(questions);
  const entry = useMemo(
    () => ({
      request: {
        // Its own id: a draft under the question's id is dropped once that question is over.
        requestId: `followup:${requestId}`,
        kind: 'ask_user_question' as const,
        questions: JSON.parse(questionsKey) as AskQuestion[],
      },
    }),
    [questionsKey, requestId],
  );
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('.nara-icard')?.focus({ preventScroll: true });
  }, []);
  return (
    <div ref={ref}>
      <InteractionCard
        entry={entry}
        threadId={threadId}
        mediaContext={mediaContext}
        onCollapse={past.close}
        onResolve={async (_requestId, decision) => {
          const { answers, skippedKeys } = decision as {
            answers: Record<string, string>;
            skippedKeys?: string[];
          };
          if (Object.keys(answers).length === 0) {
            past.close();
            return;
          }
          if (!past.canAnswer) throw new Error('The task takes no input now');
          try {
            await api.sendQuestionSupplement(threadId, {
              requestId,
              persistId,
              questions: entry.request.questions,
              answers,
              followUp: true,
              ...(skippedKeys ? { skippedKeys } : {}),
            });
          } catch (err) {
            if ((err as { code?: unknown } | null)?.code === QUESTION_ALREADY_ANSWERED_ERROR_CODE) {
              past.markRefused();
            }
            throw err;
          }
          withdrawnQuestionStore.release(threadId, requestId);
          past.markSent();
        }}
      />
    </div>
  );
}

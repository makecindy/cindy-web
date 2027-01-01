import { useEffect, useRef, useState } from 'react';
import { BellOff, MessageCircleQuestion } from 'lucide-react';
import { api } from '../../api';
import { useI18n } from '../../i18n';
import type { ThreadInputProjection } from '../../types';
import { Reveal } from '../Reveal';
import { Spinner } from '../Spinner';

type RestoredQuestions = NonNullable<ThreadInputProjection['restoredQuestions']>;

/** Leads to the questions from before the computer restarted, which are answered on their own cards. */
export function RestoredQuestionsBar({
  threadId,
  questions,
  hidden,
  onOpen,
  onError,
}: {
  threadId: string;
  questions: RestoredQuestions;
  hidden: boolean;
  onOpen: (clientId: string) => void;
  /** Called with null when a new attempt starts. */
  onError: (err: unknown) => void;
}) {
  const { t } = useI18n();
  const [dismissing, setDismissing] = useState(false);
  const [dismissedBatch, setDismissedBatch] = useState<string | null>(null);
  const openedRef = useRef<string | null>(null);
  const shownCountRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const { clientIds, batch } = questions;
  const open = !hidden && clientIds.length > 0 && (!batch || batch !== dismissedBatch);
  if (open) shownCountRef.current = clientIds.length;
  if (shownCountRef.current === 0) return null;

  const openNext = () => {
    const next = clientIds[(clientIds.indexOf(openedRef.current ?? '') + 1) % clientIds.length];
    if (!next) return;
    openedRef.current = next;
    onOpen(next);
  };

  const dismiss = async (target: string) => {
    setDismissing(true);
    onError(null);
    let failure: { err: unknown } | null = null;
    try {
      if (await api.dismissRestoredQuestions(threadId, target)) setDismissedBatch(target);
    } catch (err) {
      failure = { err };
    }
    // Only the computer knows whether a lost request arrived, or which newer questions there are now.
    const current = await api.getThreadInputProjection(threadId).catch(() => null);
    if (!mountedRef.current) return;
    const left = current?.restoredQuestions;
    if (failure && (!left || left.batch === target)) onError(failure.err);
    setDismissing(false);
  };

  return (
    <Reveal open={open} className="nara-goal-reveal">
      <div className="nara-goal-bar is-attention">
        <button type="button" className="nara-goal-main" onClick={openNext}>
          <span className="nara-goal-glyph" aria-hidden="true">
            <MessageCircleQuestion size={14} />
          </span>
          <span className="nara-goal-copy">
            <span className="nara-goal-objective">
              {t('thread.interaction.restoredTitle', { count: shownCountRef.current })}
            </span>
          </span>
        </button>
        {batch && (
          <span className="nara-goal-actions">
            <button
              type="button"
              className="nara-input-icon-btn"
              disabled={dismissing}
              aria-busy={dismissing || undefined}
              title={t('thread.interaction.restoredDismiss')}
              aria-label={t('thread.interaction.restoredDismiss')}
              onClick={() => void dismiss(batch)}
            >
              {dismissing ? <Spinner size={13} /> : <BellOff size={13} />}
            </button>
          </span>
        )}
      </div>
    </Reveal>
  );
}

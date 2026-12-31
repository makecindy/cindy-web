import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, FileText, Maximize2, Minimize2, Pencil, Undo2 } from 'lucide-react';
import { buildPlanReviewDecision } from '@cindy/maker-shared/interaction';
import { useI18n } from '../../i18n';
import {
  planReviewDraftStore,
  restorePlanReviewDraft,
  type PlanEdit,
} from '../../interactionQuestionModel';
import type { InteractionRequest } from '../../types';
import { MarkdownProse, type MarkdownMediaContext } from '../MarkdownProse';
import { Spinner } from '../Spinner';
import { CardShell } from './CardShell';
import { shortPlanFilePath, type InteractionQueueMeta } from './helpers';

export function PlanReviewInteractionCard({
  req,
  threadId,
  submitting,
  error,
  queueMeta,
  pendingRequestIds,
  mediaContext,
  onCollapse,
  onSubmit,
}: {
  req: InteractionRequest;
  threadId?: string;
  submitting: boolean;
  error: string | null;
  queueMeta?: InteractionQueueMeta;
  pendingRequestIds?: readonly string[];
  mediaContext?: MarkdownMediaContext;
  onCollapse?: () => void;
  onSubmit: (decision: unknown) => Promise<boolean>;
}) {
  const { t } = useI18n();
  const plan = req.plan ?? '';
  const initialDraft = useMemo(
    () => restorePlanReviewDraft(threadId, req.requestId, pendingRequestIds),
    [threadId, req.requestId],
  );
  const [expanded, setExpanded] = useState(() => initialDraft?.expanded ?? false);
  const [requestingChanges, setRequestingChanges] = useState(
    () => initialDraft?.requestingChanges ?? false,
  );
  const [feedback, setFeedback] = useState(() => initialDraft?.feedback ?? '');
  const [draftEdit, setEdit] = useState<PlanEdit | null>(() => initialDraft?.edit ?? null);
  const edit = draftEdit && draftEdit.text !== plan ? draftEdit : null;
  const [editing, setEditing] = useState(false);
  const resolvedRef = useRef(false);

  useEffect(() => {
    resolvedRef.current = false;
    setExpanded(initialDraft?.expanded ?? false);
    setRequestingChanges(initialDraft?.requestingChanges ?? false);
    setFeedback(initialDraft?.feedback ?? '');
    setEdit(initialDraft?.edit ?? null);
    setEditing(false);
  }, [initialDraft]);

  useEffect(() => {
    if (draftEdit?.text === plan) setEdit(null);
  }, [draftEdit, plan]);

  useEffect(() => {
    if (!threadId || resolvedRef.current) return;
    planReviewDraftStore.set(threadId, req.requestId, {
      expanded,
      requestingChanges,
      feedback,
      edit,
    });
  }, [threadId, req.requestId, expanded, requestingChanges, feedback, edit]);

  // The plan an edit belongs to can also go away while this card is open.
  const pendingKey = pendingRequestIds?.join('\n');
  useEffect(() => {
    if (draftEdit || editing || submitting || resolvedRef.current) return;
    const moved = restorePlanReviewDraft(threadId, req.requestId, pendingRequestIds)?.edit;
    if (moved) setEdit(moved);
  }, [pendingKey, draftEdit, editing, submitting]);

  const submitPlanDecision = useCallback(
    (decision: unknown) => {
      void onSubmit(decision).then((ok) => {
        if (ok) {
          resolvedRef.current = true;
          if (threadId) planReviewDraftStore.delete(threadId, req.requestId);
        }
      });
    },
    [onSubmit, req.requestId, threadId],
  );

  const updated = edit !== null && (edit.base !== plan || edit.showNew !== undefined);
  const showingEdit = edit !== null && !requestingChanges && !(updated && edit.showNew);
  const shownPlan = showingEdit ? edit.text : plan;
  const expandLabel = expanded ? t('thread.interaction.collapse') : t('thread.interaction.expand');
  const editLabel = editing ? t('thread.interaction.planEditDone') : t('thread.interaction.planEdit');

  const changePlan = (text: string) => {
    setEdit(text === plan ? null : { text, base: edit ? edit.base : plan });
  };

  const shortPath = shortPlanFilePath(req.planFilePath);

  return (
    <CardShell
      tone="neutral"
      icon={<FileText size={14} />}
      title={t('thread.interaction.planTitle')}
      badge={shortPath ?? undefined}
      headerAction={
        <>
          {showingEdit && (
            <button
              type="button"
              className="nara-icard-icon-btn is-plan-tool"
              title={t('thread.interaction.planDiscardEdit')}
              aria-label={t('thread.interaction.planDiscardEdit')}
              disabled={submitting}
              onClick={() => setEdit(null)}
            >
              <Undo2 size={13} />
            </button>
          )}
          {plan && !requestingChanges && (!updated || showingEdit) && (
            <button
              type="button"
              className="nara-icard-icon-btn is-plan-tool"
              title={editLabel}
              aria-label={editLabel}
              disabled={submitting}
              onClick={() => setEditing((v) => !v)}
            >
              {editing ? <Eye size={13} /> : <Pencil size={13} />}
            </button>
          )}
          {shownPlan.length > 320 && (
            <button
              type="button"
              className="nara-icard-icon-btn is-plan-tool"
              title={expandLabel}
              aria-label={expandLabel}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
          )}
        </>
      }
      queueMeta={queueMeta}
      onCollapse={onCollapse}
      busy={submitting || edit !== null || feedback.trim().length > 0}
      error={error}
      footer={
        requestingChanges ? (
          <>
            <button
              type="button"
              className="nara-icard-btn is-ghost"
              disabled={submitting}
              onClick={() => {
                setRequestingChanges(false);
                setFeedback('');
              }}
            >
              {t('thread.interaction.cancel')}
            </button>
            <button
              type="button"
              className="nara-icard-btn is-primary"
              disabled={submitting || !feedback.trim()}
              onClick={() => submitPlanDecision(buildPlanReviewDecision(false, plan, feedback))}
            >
              {submitting && <Spinner size={13} />}
              <span>{t('thread.interaction.sendFeedback')}</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="nara-icard-btn is-ghost-danger"
              disabled={submitting}
              onClick={() =>
                submitPlanDecision(buildPlanReviewDecision(false, plan, 'Rejected from Nara'))
              }
            >
              {t('thread.interaction.deny')}
            </button>
            <div className="nara-icard-footer-actions">
              {!showingEdit && (
                <button
                  type="button"
                  className="nara-icard-btn is-secondary"
                  disabled={submitting}
                  onClick={() => {
                    setEditing(false);
                    setRequestingChanges(true);
                  }}
                >
                  {t('thread.interaction.requestChanges')}
                </button>
              )}
              <button
                type="button"
                className="nara-icard-btn is-primary"
                disabled={submitting || (showingEdit && !shownPlan.trim())}
                onClick={() => submitPlanDecision(buildPlanReviewDecision(true, shownPlan))}
              >
                {submitting && <Spinner size={13} />}
                <span>{t('thread.interaction.approvePlan')}</span>
              </button>
            </div>
          </>
        )
      }
    >
      {updated && !requestingChanges && (
        <div className="nara-icard-plan-versions">
          <span role="status">{t('thread.interaction.planUpdated')}</span>
          <div className="nara-fp-segmented" role="group" aria-label={t('thread.interaction.planUpdated')}>
            {[false, true].map((showNew) => (
              <button
                key={String(showNew)}
                type="button"
                className={`nara-fp-segment ${showNew !== showingEdit ? 'is-on' : ''}`}
                aria-pressed={showNew !== showingEdit}
                disabled={submitting}
                onClick={() => {
                  setEditing(false);
                  setEdit({ ...edit, showNew });
                }}
              >
                {t(showNew ? 'thread.interaction.planNew' : 'thread.interaction.planMine')}
              </button>
            ))}
          </div>
        </div>
      )}
      {editing ? (
        <textarea
          className={`nara-icard-textarea is-mono nara-icard-plan-editor ${expanded ? 'is-expanded' : ''}`}
          autoFocus
          disabled={submitting}
          aria-label={t('thread.interaction.planEdit')}
          value={shownPlan}
          onChange={(e) => changePlan(e.target.value)}
        />
      ) : (
        shownPlan && (
          <div className={`nara-icard-plan ${expanded ? 'is-expanded' : ''}`}>
            <MarkdownProse text={shownPlan} mediaContext={mediaContext} />
          </div>
        )
      )}
      {requestingChanges && (
        <textarea
          className="nara-icard-textarea"
          rows={2}
          disabled={submitting}
          placeholder={t('thread.interaction.planFeedbackPlaceholder')}
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
        />
      )}
    </CardShell>
  );
}

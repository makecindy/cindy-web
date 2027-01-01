import { useEffect, useRef, useState } from 'react';
import { Target } from 'lucide-react';
import { useI18n } from '../../i18n';
import {
  listOutbox,
  requeueOutboxEntry,
  updateOutboxEntry,
  type OutboxEntry,
} from '../../outbox';
import { pauseOutbox, withConversationLock } from '../../outboxRunner';
import type { GoalLimit } from '../../sessionControl';
import { GoalDialog } from '../composer/GoalDialog';
import type { GoalDraft } from './useThreadGoal';

export function OutboxGoalTag({ goal }: { goal: GoalLimit }) {
  const { t } = useI18n();
  const label =
    goal.maxTurns === null
      ? t('sessionAction.goal')
      : `${t('sessionAction.goal')} · ${t('goal.maxTurns')} ${goal.maxTurns}`;
  return (
    <span className="nara-outbox-goal" role="img" aria-label={label} title={label}>
      <Target size={14} aria-hidden="true" />
      {goal.maxTurns}
    </span>
  );
}

export function OutboxGoalDialog({
  scope,
  threadId,
  entry,
  onGone,
  onConflict,
  onClose,
}: {
  scope: string;
  threadId: string;
  entry: OutboxEntry;
  onGone: (text: string) => void;
  onConflict: () => void;
  onClose: () => void;
}) {
  const { clientId } = entry;
  const seen = useRef(entry);
  const [saving, setSaving] = useState(false);
  useEffect(() => pauseOutbox(scope, threadId), [scope, threadId]);
  const openRef = useRef(true);
  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
    };
  }, []);
  const save = async ({ objective, maxTurns = null }: GoalDraft) => {
    setSaving(true);
    // Another tab may be sending or editing the goal right now.
    return withConversationLock(scope, threadId, async () => {
      if (!openRef.current) return false;
      const kept = listOutbox(scope, threadId).find((other) => other.clientId === clientId);
      if (!kept || kept.state === 'withdrawn') {
        onGone(entry.text);
        return false;
      }
      const { text, goal } = seen.current;
      if (kept.text !== text || kept.goal?.maxTurns !== goal?.maxTurns) {
        // Saving once more replaces what the other tab wrote.
        seen.current = kept;
        onConflict();
        return false;
      }
      const replaces = [...(kept.goal?.replaces ?? []), kept.text];
      updateOutboxEntry(scope, threadId, clientId, { text: objective, goal: { maxTurns, replaces } });
      requeueOutboxEntry(scope, threadId, clientId);
      return true;
    }).finally(() => setSaving(false));
  };
  return (
    <GoalDialog
      goal={{ objective: entry.text, maxTurns: entry.goal?.maxTurns ?? null }}
      control={{ busy: saving, start: save, update: save }}
      onClose={onClose}
    />
  );
}

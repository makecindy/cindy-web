import type { OutboxEntry } from '../../outbox';
import { OutboxMarker } from '../OutboxMarker';
import { OutboxGoalTag } from './OutboxGoal';
import type { OutboxActions } from './useThreadOutbox';

export function PendingSendMarker({
  entry,
  inFlight = false,
  reason,
  outbox,
}: {
  entry: OutboxEntry;
  inFlight?: boolean;
  reason: string;
  outbox: OutboxActions;
}) {
  return (
    <>
      <OutboxMarker
        state={inFlight ? 'sending' : 'waiting'}
        reason={inFlight ? undefined : reason}
        onEdit={entry.goal && inFlight ? undefined : () => outbox.edit(entry)}
        onDelete={() => outbox.discard(entry)}
      />
      {entry.goal && <OutboxGoalTag goal={entry.goal} />}
    </>
  );
}

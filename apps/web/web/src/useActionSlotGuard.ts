import { useCallback, useRef } from 'react';
import type { ComposerActionButtonKind } from './composerState';

const ACTION_SLOT_GUARD_MS = 500;

/**
 * Send and Stop share one slot, and pressing either can swap it for the other at once: sending
 * empties the composer of a running task, and stopping can put an undelivered message back in it.
 * Returns whether a press counts, so the second tap of a double tap never lands on the opposite
 * action.
 */
export function useActionSlotGuard(): (kind: ComposerActionButtonKind) => boolean {
  const lastRef = useRef<{ kind: ComposerActionButtonKind; at: number } | null>(null);
  return useCallback((kind) => {
    const last = lastRef.current;
    const now = Date.now();
    if (last && last.kind !== kind && now - last.at < ACTION_SLOT_GUARD_MS) return false;
    lastRef.current = { kind, at: now };
    return true;
  }, []);
}

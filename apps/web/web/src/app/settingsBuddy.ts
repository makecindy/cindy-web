import { BUILTIN_CINDY_BUDDY_ID } from '../net/buddies';
import { findBuddyMove } from '../net/buddyHome';
import { resolveBuddyFromRoute } from '../router';
import { parseThreadKey } from '../threadKey';
import type { BuddyProfile } from '../types';

/**
 * The buddy a settings address points at. An address that names one computer's Cindy stops
 * matching when Cindy moves away, so a running move leads to wherever Cindy is now.
 */
export function resolveSettingsBuddy(
  buddyId: string,
  buddies: readonly BuddyProfile[],
): BuddyProfile | null {
  const buddy = resolveBuddyFromRoute(buddyId, buddies);
  if (buddy) return buddy;
  const member = parseThreadKey(buddyId);
  if (!member || !findBuddyMove(member.executorId, member.sessionId)?.builtin) return null;
  return resolveBuddyFromRoute(BUILTIN_CINDY_BUDDY_ID, buddies);
}

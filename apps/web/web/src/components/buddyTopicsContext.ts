import { createContext } from 'react';
import type { BuddyTopics } from './thread/useBuddyTopics';

export const BuddyTopicsContext = createContext<
  (BuddyTopics & { rowKeys: ReadonlySet<string> }) | null
>(null);

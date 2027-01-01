import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { registerAccountCacheReset } from './accountCacheReset';
import { api } from './api';
import { parseMessageTimestamp } from './messageOrder';
import { normalizeAgentKindToHarness } from './modelPickerPure';
import { isUnsupportedChannelError } from './net/channelErrors';
import type { TurnTail } from './tailNotice';
import type { RawMessage, UnifiedThread } from './types';
import { useDocumentVisible } from './useDocumentVisible';

const STORAGE_KEY = 'nara_input_suggestions';
const SETTLE_MS = 500;
const RETRY_DELAYS_MS = [1_000, 3_000, 5_000];

/** The choice when the browser could not keep it. */
let unsavedChoice: boolean | null = null;
/** What was asked about the last reply of each task. */
const asked = new Map<string, { revision: number; text: string | null }>();
const listeners = new Set<() => void>();

const notify = () => {
  for (const listener of listeners) listener();
};

function subscribe(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY || event.key === null) listener();
  };
  listeners.add(listener);
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

function readEnabled(): boolean {
  if (unsavedChoice !== null) return unsavedChoice;
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function setInputSuggestionsEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, String(enabled));
    unsavedChoice = null;
  } catch {
    unsavedChoice = enabled;
  }
  notify();
}

export const useInputSuggestionsEnabled = (): boolean =>
  useSyncExternalStore(subscribe, readEnabled, () => true);

export function clearInputSuggestions(): void {
  asked.clear();
  notify();
}
registerAccountCacheReset(clearInputSuggestions, { scope: 'user' });

/** When the last turn ended, if it ended with a reply. The computer knows the reply by this time. */
export function finishedReplyRevision(
  tail: TurnTail | null | undefined,
  threadId: string,
  messages: readonly RawMessage[],
): number | null {
  if (tail?.threadId !== threadId) return null;
  const endedAt = parseMessageTimestamp(tail.session?.lastTurnEndedAt);
  if (!endedAt || endedAt <= (parseMessageTimestamp(tail.session?.activeTurnStartedAt) ?? 0)) {
    return null;
  }
  const last = messages.findLast(({ role }) => ['user', 'assistant', 'error'].includes(role));
  return last?.role === 'assistant' ? endedAt : null;
}

async function ask(key: string, threadId: string, agentKind: string, revision: number) {
  if (!readEnabled() || asked.get(key)?.revision === revision) return;
  const entry = { revision, text: null as string | null };
  asked.set(key, entry);
  let cacheOnly = false;
  for (const delay of [...RETRY_DELAYS_MS, null]) {
    try {
      const { text, retryable } = await api.suggestInput(threadId, agentKind, revision, cacheOnly);
      entry.text = text;
      if (text) notify();
      if (text || !retryable) return;
    } catch (error) {
      if (isUnsupportedChannelError(error)) return;
      // The computer may have paid for an answer that got lost, so only fetch what it has.
      cacheOnly = true;
    }
    if (delay === null) return;
    await new Promise((resolve) => setTimeout(resolve, delay));
    if (!readEnabled() || asked.get(key) !== entry) return;
  }
}

/** What the computer suggests to say next. `revision` is null while nothing may be suggested. */
export function useInputSuggestion({
  scope,
  thread,
  revision,
  canAsk,
}: {
  scope: string;
  thread: Pick<UnifiedThread, 'id' | 'agentKind'>;
  revision: number | null;
  canAsk: boolean;
}): { text: string | null; dismiss: () => void } {
  const enabled = useInputSuggestionsEnabled();
  const visible = useDocumentVisible();
  const threadId = thread.id;
  const key = `${scope}\u0000${threadId}`;
  const agentKind = normalizeAgentKindToHarness(thread.agentKind);
  const text = useSyncExternalStore(subscribe, () => {
    const entry = asked.get(key);
    return entry && entry.revision === revision ? entry.text : null;
  });

  useEffect(() => {
    if (!enabled || !visible || !canAsk || revision === null || !agentKind) return;
    const timer = setTimeout(() => void ask(key, threadId, agentKind, revision), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [enabled, visible, canAsk, revision, agentKind, key, threadId]);

  const dismiss = useCallback(() => {
    const entry = asked.get(key);
    if (!entry) return;
    entry.text = null;
    notify();
  }, [key]);

  return { text: enabled ? text : null, dismiss };
}

import { useCallback, useSyncExternalStore } from 'react';
import type { BotGroupMessageView } from '@cindy/maker-shared/botGroupChat';
import type { BotGroupTrackedMention } from '@cindy/maker-shared/botGroupMentions';
import { api } from './api';
import type { NaraSerializedAttachment } from './attachments';
import {
  extractCacheScope,
  isAccountScopeSigningOut,
  isGenerationStale,
  readInvalidationGenerations,
  registerAccountStoreInvalidator,
  type CacheInvalidationGenerations,
} from './scopedStorage';

interface StoredDraft<T> {
  scope: string | null;
  generations: CacheInvalidationGenerations;
  value: T;
}

const keyOf = (accountScope: string, groupId: string) => JSON.stringify([accountScope, groupId]);

export const groupDraftGenerations = (accountScope: string): CacheInvalidationGenerations =>
  readInvalidationGenerations(extractCacheScope(accountScope));

export function createGroupDraftStore<T>(name: string, onDrop?: (value: T) => void) {
  const drafts = new Map<string, StoredDraft<T>>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());

  registerAccountStoreInvalidator(name, (scope, onlyIfStale) => {
    for (const [key, draft] of drafts) {
      if (scope !== null && draft.scope !== scope) continue;
      if (onlyIfStale && !isGenerationStale(draft.generations, readInvalidationGenerations(draft.scope))) continue;
      drafts.delete(key);
      onDrop?.(draft.value);
    }
    notify();
  });

  return {
    read: (accountScope: string, groupId: string): T | undefined =>
      drafts.get(keyOf(accountScope, groupId))?.value,
    write(
      accountScope: string,
      groupId: string,
      value: T | undefined,
      since?: CacheInvalidationGenerations,
    ): boolean {
      const scope = extractCacheScope(accountScope);
      const generations = readInvalidationGenerations(scope);
      if (isAccountScopeSigningOut(scope) || (since && isGenerationStale(since, generations))) {
        return false;
      }
      const key = keyOf(accountScope, groupId);
      if (value === undefined) drafts.delete(key);
      else drafts.set(key, { scope, generations, value });
      notify();
      return true;
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export interface GroupDraftFile {
  localId: string;
  file: File | null;
  fileName: string;
  deviceId: string;
  uploaded: NaraSerializedAttachment | null;
  failed: boolean;
  protectedUpload?: boolean;
}

export interface GroupDraft {
  text: string;
  title: string;
  mentions: readonly BotGroupTrackedMention[];
  files: readonly GroupDraftFile[];
}

export const groupDrafts = createGroupDraftStore<GroupDraft>('group-drafts', ({ files }) => {
  for (const { uploaded, protectedUpload } of files) {
    if (uploaded && !protectedUpload) void api.discardUploadedAttachment(uploaded).catch(() => undefined);
  }
});

export const groupReadingPositions = createGroupDraftStore<{ messageId: string; offset: number }>(
  'group-reading-positions',
);

const quotes = createGroupDraftStore<BotGroupMessageView>('group-draft-quotes');

export function useGroupDraftQuote(accountScope: string, groupId: string) {
  const read = useCallback(() => quotes.read(accountScope, groupId) ?? null, [accountScope, groupId]);
  const quote = useSyncExternalStore(quotes.subscribe, read, read);
  const setQuote = useCallback(
    (next: BotGroupMessageView | null) =>
      void quotes.write(accountScope, groupId, next ?? undefined),
    [accountScope, groupId],
  );
  return { quote, readQuote: read, setQuote };
}

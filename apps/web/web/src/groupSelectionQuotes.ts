import { useCallback, useSyncExternalStore } from 'react';
import {
  clipBotGroupSelection,
  type BotGroupSelectionQuote,
} from '@cindy/maker-shared/botGroupChat';
import { createGroupDraftStore } from './groupDrafts';
import { readSelectionContent } from './selectionContent';

export type GroupSelectionQuotes = readonly BotGroupSelectionQuote[];

export type UpdateGroupSelectionQuotes = (
  change: (current: GroupSelectionQuotes) => GroupSelectionQuotes,
) => void;

const NO_QUOTES: GroupSelectionQuotes = [];
const drafts = createGroupDraftStore<GroupSelectionQuotes>('group-selection-quotes');

export function useGroupSelectionQuotes(accountScope: string, groupId: string) {
  const read = useCallback(
    () => drafts.read(accountScope, groupId) ?? NO_QUOTES,
    [accountScope, groupId],
  );
  const quotes = useSyncExternalStore(drafts.subscribe, read, read);
  const update = useCallback<UpdateGroupSelectionQuotes>(
    (change) => {
      const next = change(read());
      drafts.write(accountScope, groupId, next.length > 0 ? next : undefined);
    },
    [read, accountScope, groupId],
  );
  return { quotes, update };
}

export function readGroupSelectionQuotes(root: Element, range: Range): BotGroupSelectionQuote[] {
  const quotes: BotGroupSelectionQuote[] = [];
  for (const body of root.querySelectorAll<HTMLElement>('[data-selection-quote-author]')) {
    if (!range.intersectsNode(body)) continue;
    const part = document.createRange();
    part.selectNodeContents(body);
    if (body.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
    if (body.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
    if (part.collapsed) continue;
    const { text } = readSelectionContent(part, body);
    if (!text.trim()) continue;
    const authorName = body.dataset.selectionQuoteAuthor!;
    const previous = quotes.at(-1);
    if (previous?.authorName === authorName) previous.text += `\n${text}`;
    else quotes.push({ authorName, text });
  }
  return quotes.map((quote) => ({ ...quote, text: clipBotGroupSelection(quote.text) }));
}

import { useCallback, useEffect, useId, useState } from 'react';

export interface SuggestionList<T> {
  open: boolean;
  noMatch: boolean;
  items: readonly T[];
  focusedIndex: number;
  listboxId: string;
  activeOptionId: string | undefined;
  setFocusedIndex: (index: number) => void;
  onSelect: (item: T) => void;
  onClose: () => void;
  onKeyDownIntercept: (event: KeyboardEvent) => boolean;
}

export function suggestionOptionId(listboxId: string, index: number): string {
  return `${listboxId}-at-${index}`;
}

export function useClosedTrigger(from: number | null): [closed: boolean, close: () => void] {
  const [closedAt, setClosedAt] = useState<number | null>(null);
  useEffect(() => {
    if (closedAt !== null && closedAt !== from) setClosedAt(null);
  }, [closedAt, from]);
  return [closedAt === from, useCallback(() => setClosedAt(from), [from])];
}

export function useSuggestionList<T>({
  items,
  query,
  noMatch = false,
  onSelect,
  onClose,
}: {
  items: readonly T[];
  query: string | null;
  noMatch?: boolean;
  onSelect: (item: T) => void;
  onClose: () => void;
}): SuggestionList<T> {
  const [focus, setFocus] = useState<{ query: string; index: number }>({ query: '', index: 0 });
  const listboxId = useId();
  const open = items.length > 0;
  const focusedIndex = focus.query === query ? Math.min(focus.index, items.length - 1) : 0;

  const setFocusedIndex = useCallback(
    (index: number) => setFocus({ query: query ?? '', index }),
    [query],
  );

  const onKeyDownIntercept = useCallback(
    (event: KeyboardEvent): boolean => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return false;
      if (!open && !(noMatch && event.key === 'Escape')) return false;
      const consume = () => {
        event.preventDefault();
        event.stopPropagation();
        return true;
      };
      switch (event.key) {
        case 'ArrowDown':
          setFocusedIndex((focusedIndex + 1) % items.length);
          return consume();
        case 'ArrowUp':
          setFocusedIndex((focusedIndex - 1 + items.length) % items.length);
          return consume();
        case 'Enter':
        case 'Tab':
          onSelect(items[focusedIndex]!);
          return consume();
        case 'Escape':
          onClose();
          return consume();
        default:
          return false;
      }
    },
    [focusedIndex, items, noMatch, onClose, onSelect, open, setFocusedIndex],
  );

  return {
    open,
    noMatch,
    items,
    focusedIndex,
    listboxId,
    activeOptionId: open ? suggestionOptionId(listboxId, focusedIndex) : undefined,
    setFocusedIndex,
    onSelect,
    onClose,
    onKeyDownIntercept,
  };
}

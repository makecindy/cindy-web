import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { Copy, Download, History, ListChecks, X } from 'lucide-react';
import { senderName } from '../components/AgentMessage';
import { platformDisplayName } from '../components/HookTaskCard';
import { Spinner } from '../components/Spinner';
import { useEscapeToStop } from '../components/taskOps/useSidebarTaskSelection';
import { downloadResolvedUrl } from '../desktopMedia';
import { useI18n } from '../i18n';
import {
  collectShareableItems,
  formatShareMarkdown,
  shareFileName,
  shareSection,
  type ShareableItem,
} from '../messageShare';
import type { RelayFoldRow } from '../relayFold';
import { isOtherMember } from '../sharedAuthor';
import { rangeBetween } from '../taskOps/taskSelection';
import { copyTextToClipboard } from '../threadContextMenuModel';
import type { TimelineRow } from '../unsentInputs';
import { ViewerAccountContext } from '../viewerAccount';

interface Selection {
  scope: string;
  first: string;
  anchor: string;
  keys: ReadonlySet<string>;
}

/** Which messages of the open conversation are selected; it ends with the conversation. */
export function useMessageSelection(scope: string) {
  const [selection, setSelection] = useState<Selection | null>(null);
  useEffect(() => () => setSelection(null), [scope]);
  const start = useCallback(
    (key: string) => setSelection({ scope, first: key, anchor: key, keys: new Set([key]) }),
    [scope],
  );
  return { selection: selection?.scope === scope ? selection : null, setSelection, start };
}

export interface MessagePicks {
  /** Whether a row is selected; undefined for a row that cannot be. */
  picked: (key: string) => boolean | undefined;
  onClickCapture: (event: ReactMouseEvent<HTMLElement>) => void;
}

/** The messages with a box in view; a closed fold is inert. */
const keysInView = (root: Element | null): string[] =>
  [...(root?.querySelectorAll('.nara-msg-pick') ?? [])].flatMap((box) => {
    const row = box.closest('[inert]') ? null : box.closest('[data-transcript-key]');
    return (row && rowKey(row)) ?? [];
  });

const rowKey = (row: Element): string | undefined => (row as HTMLElement).dataset.transcriptKey;

export function useMessageShare({
  selection: { selection, setSelection },
  shown,
  rows,
  growingIndex,
  title,
  assistantName,
  scrollRef,
  hasMoreOlder,
  loadingOlder,
  onLoadOlder,
  onToast,
}: {
  selection: ReturnType<typeof useMessageSelection>;
  shown: boolean;
  rows: readonly (TimelineRow | RelayFoldRow)[];
  growingIndex: number;
  title: string;
  assistantName: string;
  scrollRef: RefObject<HTMLElement | null>;
  hasMoreOlder: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  onToast?: (message: string, kind?: 'info' | 'error') => void;
}): { picks: MessagePicks | null; bar: ReactNode } {
  const { t } = useI18n();
  const viewerAccountId = useContext(ViewerAccountContext);
  const active = selection !== null;
  const items = useMemo(
    () => (active ? collectShareableItems(rows, growingIndex) : null),
    [active, rows, growingIndex],
  );
  // A selected message stays selected when its fold closes. One that was rewound or deleted is
  // neither counted nor copied.
  const selected = useMemo(
    () => (selection && items ? [...items].filter(([key]) => selection.keys.has(key)) : []),
    [selection, items],
  );

  // Read after every update, because a fold decides itself which messages it keeps in view.
  const [allInView, setAllInView] = useState(false);
  useEffect(() => {
    if (selection) setAllInView(keysInView(scrollRef.current).every((key) => selection.keys.has(key)));
  });

  const stop = useCallback(() => setSelection(null), [setSelection]);
  useEscapeToStop(active && shown, stop);

  const first = selection?.first;
  useEffect(() => {
    if (!first) return;
    const focusInRow = (selector: string) => {
      const nodes = scrollRef.current?.querySelectorAll('[data-transcript-key]') ?? [];
      const row = [...nodes].find((node) => rowKey(node) === first);
      row?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
    };
    focusInRow('.nara-msg-pick');
    return () => {
      if (document.activeElement === document.body) focusInRow('.nara-msg-action-btn[aria-haspopup]');
    };
  }, [first, scrollRef]);

  const picks = useMemo<MessagePicks | null>(() => {
    if (!selection || !items) return null;
    return {
      picked: (key) => (items.has(key) ? selection.keys.has(key) : undefined),
      onClickCapture: (event) => {
        const target = event.target as Element;
        // A long message can be opened, to see what will be copied.
        if (target.closest('[aria-expanded]')) return;
        const row = target.closest('[data-transcript-key]');
        const key = row && rowKey(row);
        if (!key || !items.has(key)) return;
        event.preventDefault();
        event.stopPropagation();
        const inView = keysInView(event.currentTarget);
        setSelection((now) => {
          if (!now) return now;
          const keys = new Set(now.keys);
          if (event.shiftKey) for (const each of rangeBetween(inView, now.anchor, key)) keys.add(each);
          else if (!keys.delete(key)) keys.add(key);
          return { ...now, anchor: key, keys };
        });
      },
    };
  }, [selection, items, setSelection]);

  if (!selection || !items) return { picks: null, bar: null };

  const speakerOf = (item: ShareableItem): string => {
    if (item.kind === 'assistant') return assistantName;
    if (item.sender) return senderName(item.sender, t);
    if (item.automationOrigin) {
      const name = item.automationOrigin.scheduleName?.trim();
      return name ? t('automations.thread.originNamed', { name }) : t('automations.thread.originLabel');
    }
    if (item.hookSource) return item.hookSource.senderName || platformDisplayName(item.hookSource);
    if (isOtherMember(item.sharedAuthor, viewerAccountId)) {
      return item.sharedAuthor.name ?? t('messageShare.member');
    }
    return t('systemCard.voiceCall.you');
  };
  const markdown = () =>
    formatShareMarkdown(
      title,
      selected.map(([, item]) => shareSection(item, speakerOf(item))),
      (names) => t('messageShare.attachments', { names }),
    );
  const copy = async () => {
    const ok = await copyTextToClipboard(markdown());
    onToast?.(t(ok ? 'selection.copiedMarkdown' : 'selection.copyFailed'), ok ? 'info' : 'error');
    // What was selected while the copy ran is not in it.
    if (ok) setSelection((now) => (now === selection ? null : now));
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([markdown()], { type: 'text/markdown;charset=utf-8' }));
    void downloadResolvedUrl(url, shareFileName(title));
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    stop();
  };
  const all = selected.length > 0 && allInView;
  const allLabel = t(all ? 'taskBulk.none' : 'taskBulk.all');
  const actions = [
    { label: t('selection.copyMarkdown'), Icon: Copy, run: () => void copy() },
    { label: t('messageShare.download'), Icon: Download, run: download },
  ];

  return {
    picks,
    bar: (
      <div className="nara-msg-share-bar">
        {hasMoreOlder && (
          <button type="button" className="nara-find-older" disabled={loadingOlder} onClick={onLoadOlder}>
            {loadingOlder ? <Spinner size={12} /> : <History size={12} aria-hidden="true" />}
            <span>{t(loadingOlder ? 'thread.loadingOlder' : 'messageShare.older')}</span>
          </button>
        )}
        <div className="nara-bulk-bar" role="toolbar" aria-label={t('messageShare.select')}>
          <button
            type="button"
            className="nara-icon-btn"
            onClick={stop}
            title={t('taskBulk.exit')}
            aria-label={t('taskBulk.exit')}
          >
            <X size={15} />
          </button>
          <span className="nara-bulk-count" role="status">
            <span aria-hidden="true">{selected.length}</span>
            <span className="nara-sr-only">{t('taskBulk.count', { count: selected.length })}</span>
          </span>
          <button
            type="button"
            className={`nara-icon-btn${all ? ' active' : ''}`}
            onClick={() => {
              const inView = all ? [] : keysInView(scrollRef.current);
              setSelection((now) => now && { ...now, keys: new Set(all ? [] : [...now.keys, ...inView]) });
            }}
            aria-pressed={all}
            title={allLabel}
            aria-label={allLabel}
          >
            <ListChecks size={15} />
          </button>
          <span className="nara-bulk-gap" />
          {actions.map(({ label, Icon, run }) => (
            <button
              key={label}
              type="button"
              className="nara-icon-btn"
              disabled={selected.length === 0}
              onClick={run}
              title={label}
              aria-label={label}
            >
              <Icon size={15} />
            </button>
          ))}
        </div>
      </div>
    ),
  };
}

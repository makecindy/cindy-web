import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronRight,
  Clock,
  Loader2,
  Pin,
  PinOff,
  Plus,
  RotateCcw,
  Unlink,
} from 'lucide-react';
import {
  parseSessionPrUrl,
  prNumberLabel,
  prStatusKey,
  sessionPrUrl,
  type SessionPrRef,
} from '@cindy/maker-shared';
import { prefersReducedMotion } from '../frameClock';
import { useI18n, type MessageKey } from '../i18n';
import { isImeComposing } from '../ime';
import { animateOnce } from '../motionTokens';
import { arrangePrEntries, keepPrCardLayout, layOutPrCards, type PrCardLayout } from '../prCardOrder';
import { subscribePrFocus, takePrFocus } from '../prFocus';
import {
  mostUrgentPrEntry,
  prSecondaryMarks,
  resolvePrSignal,
  stalePrObservedAt,
  summarizePrTones,
  type PrToneCount,
} from '../prSignal';
import { prCardTitle, type ThreadPrEntry } from '../prStatus';
import type { PrLinkEdit, PrLinkMove } from '../threadPrLinks';
import { useAttending } from '../useAttending';
import { useMinuteClock } from '../useMinuteClock';
import { useThreadPrLinks } from '../useThreadPrLinks';
import { formatRelativeMessageTime } from './MessageActionBar';
import { edgeOrbitLapFractionNearest, startEdgeOrbitAt } from './prEdgeLight';
import { PrDetailSections } from './PrDetailSections';
import { PrFigure, usePrSentence } from './PrMarks';
import {
  ChecksMeter,
  PrMarkIcon,
  PrSignalIcon,
  PrSignalLabel,
  StateGlyph,
  isPrWorking,
  prChecksLabel,
  prEntryTitle,
  prFullName,
  prMarkText,
  prSignalText,
} from './PrStatusParts';
import { Reveal } from './Reveal';
import { SidebarSection } from './SidebarSection';

const EDGE_LIGHT_RESUMES_ORBIT_AFTER_POINTER_REST_MS = 420;

function usePointerFollowingEdgeLight(enabled: boolean): HTMLAttributes<HTMLElement> {
  const restTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(restTimer.current), []);
  useEffect(() => {
    if (!enabled) window.clearTimeout(restTimer.current);
  }, [enabled]);

  if (!enabled) return {};
  return {
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType !== 'mouse' || prefersReducedMotion()) return;
      const el = event.currentTarget;
      const rect = el.getBoundingClientRect();
      const pointerX = event.clientX - rect.left;
      const pointerY = event.clientY - rect.top;
      el.style.setProperty('--nara-pr-light-x', `${Math.round(pointerX)}px`);
      el.style.setProperty('--nara-pr-light-y', `${Math.round(pointerY)}px`);
      el.dataset.light = 'follow';
      window.clearTimeout(restTimer.current);
      restTimer.current = window.setTimeout(() => {
        startEdgeOrbitAt(
          el,
          edgeOrbitLapFractionNearest(pointerX, pointerY, rect.width, rect.height),
        );
        delete el.dataset.light;
      }, EDGE_LIGHT_RESUMES_ORBIT_AFTER_POINTER_REST_MS);
    },
    onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => {
      window.clearTimeout(restTimer.current);
      delete event.currentTarget.dataset.light;
    },
  };
}

function SidebarPrCard({
  threadId,
  entry,
  prKey,
  idPrefix,
  now,
  animateEnter,
  expanded,
  onToggle,
  onEdit,
  above,
  below,
  onMove,
  editing,
}: {
  threadId: string;
  entry: ThreadPrEntry;
  prKey: string;
  idPrefix: string;
  now: number;
  animateEnter: boolean;
  expanded: boolean;
  onToggle: (key: string) => void;
  onEdit?: (edit: PrLinkEdit, prKey: string) => void;
  /** The links it can trade places with, pinned alike. */
  above?: string;
  below?: string;
  onMove: (id: string, target: string, place: PrLinkMove['place']) => void;
  editing: boolean;
}) {
  const { t, tp, locale } = useI18n();
  const bodyId = useId();
  const { ref } = entry;
  const status = entry.status?.ok ? entry.status : null;
  const signal = resolvePrSignal(entry.status);
  const signalText = prSignalText(signal, ref, locale, t);
  const marks = status ? prSecondaryMarks(status, signal) : [];
  const settled = status?.status === 'merged' || status?.status === 'closed';
  const url = sessionPrUrl(ref);
  const number = prNumberLabel(ref);
  const title = prEntryTitle(entry);
  const checksLabel = prChecksLabel(status?.checks, t);
  const staleAt = stalePrObservedAt(entry, now);
  const staleText =
    staleAt === null
      ? ''
      : `${t('pr.stale')} · ${t('pr.checkedAt', { time: formatRelativeMessageTime(staleAt, t, tp, now) })}`;
  const lightProps = usePointerFollowingEdgeLight(!expanded);
  const facts = [
    ref.pinned && t('pr.link.pinned'),
    signalText,
    checksLabel,
    ...marks.filter((mark) => mark.key !== 'failed').map((mark) => prMarkText(mark, t)),
    staleText,
  ]
    .filter(Boolean)
    .join(' · ');

  const seenRef = useRef(false);
  useEffect(() => {
    seenRef.current = true;
  }, []);
  const cardRef = useRef<HTMLLIElement | null>(null);
  const flashRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!animateEnter) return;
    animateOnce(
      cardRef.current,
      [
        { opacity: 0, transform: 'scale(0.96)' },
        { opacity: 1, transform: 'scale(1)' },
      ],
      'enter',
    );
  }, []);
  const changedAt = entry.changedAt;
  useLayoutEffect(() => {
    if (!seenRef.current || changedAt === undefined) return;
    animateOnce(flashRef.current, [{ opacity: 0.9 }, { opacity: 0 }], 'spring');
  }, [changedAt]);

  useEffect(() => {
    if (expanded && cardRef.current) delete cardRef.current.dataset.light;
  }, [expanded]);

  const id = (
    <span className="nara-pr-card-id">
      {idPrefix && <span className="nara-pr-card-repo">{idPrefix}</span>}
      <span className="nara-pr-card-number">{number}</span>
    </span>
  );
  const link = url ? (
    <a
      className="nara-pr-card-link"
      href={url}
      target="_blank"
      rel="noreferrer"
      title={prFullName(ref)}
      aria-label={t('thread.pr.openExternal', { id: prFullName(ref) })}
    >
      {id}
      <ArrowUpRight size={11} strokeWidth={2.2} aria-hidden="true" />
    </a>
  ) : (
    id
  );
  const signalLabel = (
    <PrSignalLabel
      key={`${signal.key}:${signal.count ?? ''}`}
      signal={signal}
      text={signalText}
      animate={seenRef.current}
    />
  );

  return (
    <li
      ref={cardRef}
      className="nara-pr-card"
      data-pr-key={prKey}
      data-state={status?.status ?? 'unknown'}
      data-tone={signal.tone}
      data-expanded={expanded ? 'true' : undefined}
      {...lightProps}
    >
      <div className="nara-pr-card-head">
        <StateGlyph
          key={status?.status ?? 'unknown'}
          status={status}
          pending={isPrWorking(status)}
          animate={seenRef.current}
        />
        <div className="nara-pr-card-main">
          <div className="nara-pr-card-title-row">
            <button
              type="button"
              className="nara-pr-card-toggle"
              aria-expanded={expanded}
              aria-controls={bodyId}
              aria-label={`${prFullName(ref)} · ${title} · ${facts}`}
              title={`${title}\n${facts}`}
              onClick={() => onToggle(prKey)}
            >
              <span className="nara-pr-card-title" dir="auto">
                {prCardTitle(title)}
              </span>
            </button>
            {ref.pinned && <Pin size={11} className="nara-pr-card-pin" aria-hidden="true" />}
            <ChevronRight
              size={12}
              className={`nara-pr-card-chevron${expanded ? ' is-open' : ''}`}
              aria-hidden="true"
            />
          </div>
          {settled ? (
            <div className="nara-pr-card-foot">
              {signalLabel}
              {link}
            </div>
          ) : (
            <>
              {signalLabel}
              <div className="nara-pr-card-foot">
                {link}
                {status && <ChecksMeter status={status} label={checksLabel} />}
                {(marks.length > 0 || staleText) && (
                  <span className="nara-pr-card-marks">
                    {marks.map((mark) => (
                      <PrMarkIcon key={mark.key} mark={mark} />
                    ))}
                    {staleText && (
                      <span className="nara-pr-card-mark" data-mark="stale">
                        <Clock size={12} strokeWidth={2.1} aria-hidden="true" />
                      </span>
                    )}
                  </span>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      <Reveal open={expanded} id={bodyId} className="nara-pr-card-body">
        <PrDetailSections threadId={threadId} entry={entry} now={now} />
        {onEdit && (
          <div className="nara-pr-card-actions">
            {(above || below) &&
              (
                [
                  ['pr.link.moveUp', above, 'before', ArrowUp],
                  ['pr.link.moveDown', below, 'after', ArrowDown],
                ] as const
              ).map(([label, target, place, Icon]) => (
                <button
                  key={place}
                  type="button"
                  className="nara-icon-btn"
                  aria-disabled={editing || !target}
                  title={t(label)}
                  aria-label={`${t(label)} · ${prFullName(ref)}`}
                  onClick={() => target && onMove(ref.id, target, place)}
                >
                  <Icon size={14} aria-hidden="true" />
                </button>
              ))}
            <button
              type="button"
              className="nara-icon-btn"
              aria-disabled={editing}
              title={t(ref.pinned ? 'threadMenu.unpin' : 'threadMenu.pin')}
              aria-label={`${t(ref.pinned ? 'threadMenu.unpin' : 'threadMenu.pin')} · ${prFullName(ref)}`}
              onClick={() => onEdit({ action: ref.pinned ? 'unpin' : 'pin', id: ref.id }, prKey)}
            >
              {ref.pinned ? (
                <PinOff size={14} aria-hidden="true" />
              ) : (
                <Pin size={14} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className="nara-icon-btn"
              aria-disabled={editing}
              title={t('pr.link.remove')}
              aria-label={`${t('pr.link.remove')} · ${prFullName(ref)}`}
              onClick={() => onEdit({ action: 'remove', id: ref.id }, prKey)}
            >
              <Unlink size={14} aria-hidden="true" />
            </button>
          </div>
        )}
      </Reveal>
      <span ref={flashRef} className="nara-pr-card-flash" aria-hidden="true" />
    </li>
  );
}

const TALLY_TEXT: Readonly<Record<PrToneCount['tone'], MessageKey>> = {
  bad: 'thread.sidebar.attentionBad',
  act: 'thread.sidebar.attentionWait',
  busy: 'thread.sidebar.attentionRunning',
  good: 'thread.pr.headline.ready',
};

function PrSectionSummary({
  entries,
  collapsed,
}: {
  entries: readonly ThreadPrEntry[];
  collapsed: boolean;
}) {
  const { t } = useI18n();
  return (
    <span className="nara-rside-pr-summary">
      {collapsed &&
        summarizePrTones(entries).map(({ tone, key, count }) => (
          <span
            key={tone}
            className="nara-pr-tally"
            data-tone={tone}
            title={`${t(TALLY_TEXT[tone])} ${count}`}
          >
            <PrSignalIcon signal={{ key, tone }} size={11} />
            <span className="nara-sr-only">{t(TALLY_TEXT[tone])}</span>
            {count}
          </span>
        ))}
      <span className="nara-rside-section-count">{entries.length}</span>
    </span>
  );
}

function PrLead({ entry, onShow }: { entry: ThreadPrEntry; onShow: (prKey: string) => void }) {
  const { t, locale } = useI18n();
  const signal = resolvePrSignal(entry.status);
  const label = usePrSentence()(entry);
  return (
    <button
      type="button"
      className="nara-pr-lead"
      title={label}
      aria-label={label}
      onClick={() => onShow(prStatusKey(entry.ref))}
    >
      <PrFigure entry={entry} size={14} />
      <span className="nara-pr-lead-number">{prNumberLabel(entry.ref)}</span>
      <span className="nara-pr-signal" data-tone={signal.tone}>
        <PrSignalIcon signal={signal} size={12} />
        <span className="nara-pr-signal-text">{prSignalText(signal, entry.ref, locale, t)}</span>
      </span>
      <ArrowDown className="nara-pr-lead-go" size={12} strokeWidth={2.1} aria-hidden="true" />
    </button>
  );
}

function repoPrefixes(entries: readonly ThreadPrEntry[]): (entry: ThreadPrEntry) => string {
  const owners = new Map<string, Set<string>>();
  for (const { ref } of entries) {
    const name = ref.repo.toLowerCase();
    owners.set(name, (owners.get(name) ?? new Set()).add(ref.owner.toLowerCase()));
  }
  const repoCount = [...owners.values()].reduce((sum, set) => sum + set.size, 0);
  return ({ ref }) => {
    if (repoCount <= 1) return '';
    return (owners.get(ref.repo.toLowerCase())?.size ?? 0) > 1 ? `${ref.owner}/${ref.repo}` : ref.repo;
  };
}

function PrLinkForm({
  url,
  busy,
  adding,
  onAdd,
  onClose,
  onChange,
}: {
  url: string;
  busy: boolean;
  adding: boolean;
  onAdd: () => void;
  onClose: () => void;
  onChange: (url: string) => void;
}) {
  const { t } = useI18n();
  return (
    <form
      className="nara-files-field nara-pr-link-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && url.trim()) onAdd();
      }}
    >
      <input
        type="text"
        inputMode="url"
        autoFocus
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={2048}
        value={url}
        readOnly={adding}
        placeholder={t('pr.link.urlPlaceholder')}
        aria-label={t('pr.link.add')}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || isImeComposing(event)) return;
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }}
      />
      <button
        type="submit"
        className="nara-icon-btn"
        disabled={busy || !url.trim()}
        aria-busy={adding || undefined}
        title={t('pr.link.add')}
        aria-label={t('pr.link.add')}
      >
        {adding ? (
          <Loader2 size={14} className="nara-spin" aria-hidden="true" />
        ) : (
          <Check size={14} aria-hidden="true" />
        )}
      </button>
    </form>
  );
}

function PrLinkError({ message }: { message: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [message]);
  return (
    <p ref={ref} role="alert" className="nara-rside-usage-error">
      {message}
    </p>
  );
}

function UnlinkedPrList({
  links,
  editing,
  onRestore,
}: {
  links: readonly SessionPrRef[];
  editing: boolean;
  onRestore: (link: SessionPrRef) => void;
}) {
  const { t } = useI18n();
  return (
    <ul className="nara-pr-removed">
      {links.map((link) => {
        const name = prFullName(link);
        const url = sessionPrUrl(link);
        return (
          <li key={link.id}>
            {url ? (
              <a href={url} target="_blank" rel="noreferrer" title={name}>
                {name}
              </a>
            ) : (
              <span title={name}>{name}</span>
            )}
            <button
              type="button"
              className="nara-icon-btn"
              aria-disabled={editing}
              title={t('pr.link.restore')}
              aria-label={`${t('pr.link.restore')} · ${name}`}
              onClick={() => onRestore(link)}
            >
              <RotateCcw size={13} aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function ThreadPrSection({
  threadId,
  entries: knownEntries,
  canManage = false,
  collapsed = false,
  onToggle,
}: {
  threadId: string;
  entries: readonly ThreadPrEntry[];
  canManage?: boolean;
  collapsed?: boolean;
  onToggle?: () => void;
}) {
  const { t } = useI18n();
  const now = useMinuteClock();
  const { manageable, entries, removed, unconfirmed, pending, error, add, edit, clearError } = useThreadPrLinks(
    threadId,
    knownEntries,
    canManage,
  );
  const [addingFor, setAddingFor] = useState<string | null>(null);
  const [draftUrl, setDraftUrl] = useState('');
  const [triedUrl, setTriedUrl] = useState<string | null>(null);
  const [removedOpenFor, setRemovedOpenFor] = useState<string | null>(null);
  const [unconfirmedOpenFor, setUnconfirmedOpenFor] = useState<string | null>(null);
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;
  const collapsedRef = useRef(collapsed);
  collapsedRef.current = collapsed;
  // A refusal is kept for the next visit only if it was never in view.
  const errorInViewRef = useRef(false);
  errorInViewRef.current = manageable && !collapsed && error !== null;
  useEffect(
    () => () => {
      if (errorInViewRef.current) clearError();
    },
    [clearError],
  );
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const removedToggleRef = useRef<HTMLButtonElement>(null);
  const [armedFor, setArmedFor] = useState<string | null>(null);
  const [expandedKeys, setExpandedKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [settledOpenFor, setSettledOpenFor] = useState<string | null>(null);
  const [focusKey, setFocusKey] = useState<string | null>(null);

  useEffect(() => {
    setArmedFor(threadId);
    setExpandedKeys(new Set());
    setSettledOpenFor(null);
    setAddingFor(null);
    setDraftUrl('');
    setTriedUrl(null);
    setRemovedOpenFor(null);
    setUnconfirmedOpenFor(null);
  }, [threadId]);

  const toggleExpanded = useCallback((key: string) => {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);

  const [attending, attentionHandlers] = useAttending(!collapsed && entries.length > 0);
  const layoutRef = useRef<{ threadId: string; layout: PrCardLayout } | null>(null);
  const applied = layoutRef.current;
  const isHeld =
    applied !== null &&
    applied.threadId === threadId &&
    applied.layout.order.length > 0 &&
    (attending ||
      (!collapsed && entries.some((entry) => expandedKeys.has(prStatusKey(entry.ref)))));
  const layout = useMemo(
    () => (isHeld && applied ? keepPrCardLayout(applied.layout, entries) : layOutPrCards(entries)),
    [applied, entries, isHeld],
  );
  useLayoutEffect(() => {
    layoutRef.current = { threadId, layout };
  }, [threadId, layout]);
  const settledOpen = settledOpenFor === threadId;
  const { arranged, visible, folded } = useMemo(() => {
    const arranged = arrangePrEntries(entries, layout);
    const isFolded = (entry: ThreadPrEntry) => layout.folded.has(prStatusKey(entry.ref));
    return {
      arranged,
      visible: settledOpen ? arranged : arranged.filter((entry) => !isFolded(entry)),
      folded: arranged.filter(isFolded),
    };
  }, [entries, layout, settledOpen]);
  const lead = layout.showsLead ? mostUrgentPrEntry(entries) : null;
  const idPrefixFor = useMemo(() => repoPrefixes(entries), [entries]);

  const hasEntries = entries.length > 0;
  useEffect(() => {
    if (!hasEntries) return;
    const take = () => {
      const key = takePrFocus(threadId);
      if (key) setFocusKey(key);
    };
    take();
    return subscribePrFocus(take);
  }, [threadId, hasEntries]);

  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!focusKey) return;
    if (collapsed) {
      onToggle?.();
      return;
    }
    if (folded.some((entry) => prStatusKey(entry.ref) === focusKey) && !settledOpen) {
      setSettledOpenFor(threadId);
      return;
    }
    setExpandedKeys((prev) => (prev.has(focusKey) ? prev : new Set(prev).add(focusKey)));
    setFocusKey(null);
    const card = [...(listRef.current?.children ?? [])].find(
      (el) => (el as HTMLElement).dataset.prKey === focusKey,
    ) as HTMLElement | undefined;
    card?.scrollIntoView?.({
      block: 'nearest',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
    if (document.activeElement === document.body) {
      card?.querySelector<HTMLElement>('.nara-pr-card-toggle')?.focus({ preventScroll: true });
    }
    animateOnce(
      card?.querySelector<HTMLElement>('.nara-pr-card-flash'),
      [{ opacity: 0.9 }, { opacity: 0 }],
      'spring',
    );
  }, [collapsed, focusKey, folded, onToggle, settledOpen, threadId]);

  const order = visible.map((entry) => prStatusKey(entry.ref)).join(' ');
  const expandedSignature = [...expandedKeys].sort().join(' ');
  const placesRef = useRef<{ threadId: string; order: string; top: Map<string, number> }>({
    threadId,
    order,
    top: new Map(),
  });

  useLayoutEffect(() => {
    const list = listRef.current;
    const before = placesRef.current;
    const top = new Map<string, number>();
    placesRef.current = { threadId, order, top };
    if (!list) return;
    const cards = [...list.children] as HTMLElement[];
    for (const card of cards) {
      if (card.dataset.prKey) top.set(card.dataset.prKey, card.offsetTop);
    }
    if (before.threadId !== threadId || before.order === order) return;
    for (const card of cards) {
      const was = card.dataset.prKey ? before.top.get(card.dataset.prKey) : undefined;
      const is = card.dataset.prKey ? top.get(card.dataset.prKey) : undefined;
      if (was === undefined || is === undefined || was === is) continue;
      animateOnce(
        card,
        [{ transform: `translateY(${was - is}px)` }, { transform: 'translateY(0)' }],
        'stage',
      );
    }
  }, [order, expandedSignature, threadId]);

  const removing = pending?.action === 'remove';
  useEffect(() => {
    if (removing && document.activeElement === document.body) {
      removedToggleRef.current?.focus({ preventScroll: true });
    }
  }, [removing]);

  const finishAdding = (key: string) => {
    setAddingFor(null);
    setDraftUrl('');
    setTriedUrl(null);
    if (!collapsedRef.current) setFocusKey(key);
  };
  // An addition that seemed to fail, until a later read showed it was made.
  const triedRef = triedUrl !== null && triedUrl === draftUrl ? parseSessionPrUrl(triedUrl.trim()) : null;
  const madeKey =
    triedRef && !pending && !error
      ? entries.map((entry) => prStatusKey(entry.ref)).find((key) => key === prStatusKey(triedRef))
      : undefined;
  useEffect(() => {
    if (madeKey) finishAdding(madeKey);
  }, [madeKey]);

  if (!hasEntries && !manageable) return null;

  const isAdding = manageable && addingFor === threadId;
  const removedOpen = removedOpenFor === threadId;
  const closeForm = () => {
    setAddingFor(null);
    setDraftUrl('');
    clearError();
    addButtonRef.current?.focus({ preventScroll: true });
  };
  const handleAdd = async () => {
    const key = await add(draftUrl);
    if (threadIdRef.current !== threadId) return;
    if (key) finishAdding(key);
    else setTriedUrl(draftUrl);
  };
  const handleEdit = (next: PrLinkEdit, key: string) => {
    if (pending) return;
    if (next.action === 'remove') {
      setRemovedOpenFor(threadId);
      if (expandedKeys.has(key)) toggleExpanded(key);
    }
    void edit(next);
  };
  const handleMove = (id: string, target: string, place: PrLinkMove['place']) => {
    if (pending) return;
    void edit({ action: 'reorder', id, target, place, shown: arranged.map((entry) => entry.ref.id) });
  };
  const handleRestore = async (link: SessionPrRef) => {
    const done = await edit({ action: 'restore', id: link.id });
    if (done && threadIdRef.current === threadId && !collapsedRef.current) {
      setFocusKey(prStatusKey(link));
    }
  };
  const saving = pending !== null && !(pending.action === 'add' && isAdding && !collapsed);
  const addButton = manageable ? (
    <button
      ref={addButtonRef}
      type="button"
      className="nara-icon-btn nara-rside-section-action"
      aria-expanded={isAdding && !collapsed}
      aria-busy={saving || undefined}
      title={t('pr.link.add')}
      aria-label={t('pr.link.add')}
      onClick={() => {
        if (collapsed) onToggle?.();
        else if (isAdding) return closeForm();
        setAddingFor(threadId);
      }}
    >
      {saving ? (
        <Loader2 size={14} className="nara-spin" aria-hidden="true" />
      ) : (
        <Plus size={14} aria-hidden="true" />
      )}
    </button>
  ) : undefined;

  const list = (
    <div className="nara-pr-cards" {...attentionHandlers}>
      {isAdding && (
        <PrLinkForm
          busy={pending !== null}
          adding={pending?.action === 'add' || pending?.action === 'restore'}
          url={draftUrl}
          onAdd={() => void handleAdd()}
          onClose={closeForm}
          onChange={(url) => {
            setDraftUrl(url);
            clearError();
          }}
        />
      )}
      {manageable && error && <PrLinkError message={t(error)} />}
      {lead && <PrLead entry={lead} onShow={setFocusKey} />}
      <ul key={threadId} ref={listRef} className="nara-pr-list">
        {visible.map((entry, index) => {
          const key = prStatusKey(entry.ref);
          const isAlike = ({ ref }: ThreadPrEntry) => Boolean(ref.pinned) === Boolean(entry.ref.pinned);
          return (
            <SidebarPrCard
              key={`${threadId}:${key}`}
              threadId={threadId}
              entry={entry}
              prKey={key}
              idPrefix={idPrefixFor(entry)}
              now={now}
              animateEnter={armedFor === threadId}
              expanded={expandedKeys.has(key)}
              onToggle={toggleExpanded}
              onEdit={manageable ? handleEdit : undefined}
              above={visible.slice(0, index).findLast(isAlike)?.ref.id}
              below={visible.slice(index + 1).find(isAlike)?.ref.id}
              onMove={handleMove}
              editing={pending !== null}
            />
          );
        })}
      </ul>
      {folded.length > 0 && (
        <button
          type="button"
          className="nara-pr-fold"
          aria-expanded={settledOpen}
          onClick={() => setSettledOpenFor(settledOpen ? null : threadId)}
        >
          <ChevronRight
            size={12}
            className={`nara-pr-card-chevron${settledOpen ? ' is-open' : ''}`}
            aria-hidden="true"
          />
          <span>
            {settledOpen ? t('pr.showLess') : t('pr.settledMore', { count: folded.length })}
          </span>
        </button>
      )}
      {manageable &&
        (
          [
            ['unconfirmed', unconfirmed],
            ['removed', removed],
          ] as const
        ).map(([kind, links]) => {
          if (links.length === 0) return null;
          const isOpen = kind === 'removed' ? removedOpen : unconfirmedOpenFor === threadId;
          const setOpenFor = kind === 'removed' ? setRemovedOpenFor : setUnconfirmedOpenFor;
          return (
            <Fragment key={kind}>
              <button
                ref={kind === 'removed' ? removedToggleRef : undefined}
                type="button"
                className="nara-pr-fold is-removed"
                aria-expanded={isOpen}
                onClick={() => setOpenFor(isOpen ? null : threadId)}
              >
                <ChevronRight
                  size={12}
                  className={`nara-pr-card-chevron${isOpen ? ' is-open' : ''}`}
                  aria-hidden="true"
                />
                <span>{t(`pr.link.${kind}`, { count: links.length })}</span>
              </button>
              {isOpen && (
                <UnlinkedPrList links={links} editing={pending !== null} onRestore={(link) => void handleRestore(link)} />
              )}
            </Fragment>
          );
        })}
    </div>
  );

  if (!onToggle) {
    return (
      <section
        className="nara-rside-section nara-pr-panel"
        aria-label={t('thread.pr.panelLabel')}
      >
        <div className="nara-rside-section-head">
          <span className="nara-rside-section-title">{t('thread.sidebar.sectionPrs')}</span>
          <PrSectionSummary entries={entries} collapsed={false} />
          {addButton}
        </div>
        {list}
      </section>
    );
  }

  return (
    <SidebarSection
      title={t('thread.sidebar.sectionPrs')}
      ariaLabel={t('thread.pr.panelLabel')}
      className="nara-pr-panel"
      collapsed={collapsed}
      onToggle={onToggle}
      headerSummary={
        hasEntries ? <PrSectionSummary entries={entries} collapsed={collapsed} /> : undefined
      }
      headerAction={addButton}
    >
      {list}
    </SidebarSection>
  );
}

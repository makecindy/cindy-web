import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, CircleCheck, CircleX, Clock, Minus, TriangleAlert } from 'lucide-react';
import { IMPORT_SOURCE_NAMES } from '@cindy/maker-shared/import-source-marks';
import { AsyncScope } from '../asyncPrimitives';
import { canReadVitals, formatVitalBytes } from '../deviceVitals';
import { useI18n, type MessageKey } from '../i18n';
import { isAnswerLost } from '../net/uncertainDelivery';
import {
  MAX_IMPORT_SESSIONS,
  importSourceName,
  isSessionImportUnsupported,
  readSessionImport,
  scanSessions,
  startSessionImport,
  stopSessionImport,
  type ImportableSession,
  type SessionImportItem,
  type SessionImportJob,
  type SessionScan,
} from '../sessionImports';
import type { RunnerDevice } from '../types';
import { useMinuteClock } from '../useMinuteClock';
import { ActionModal } from './ActionModal';
import { formatRelativeMessageTime } from './MessageActionBar';
import { Spinner } from './Spinner';

const POLL_MS = 1000;
const MAX_POLL_MS = 30_000;
/** So many answers in a row may go missing before it is worth a word. */
const SILENT_MISSES = 3;
/** From here on an import is worth a second look, as it copies every session. */
const CONFIRM_COUNT = 50;
const CONFIRM_BYTES = 1024 ** 3;
const SOURCE_NAMES = Object.values(IMPORT_SOURCE_NAMES).join(', ');
const FAILURES = ['unsupported-version', 'empty', 'not-found', 'disk-full', 'native-unloadable'] as const;

/** What is known of the imports on a device, for a dialog that closes and comes back. */
interface KnownImports {
  /** The one whose progress or result to show. */
  followed: string | null;
  /** A request on its way there. */
  starting: Promise<unknown> | null;
  /** The sessions of requests without an answer. */
  unanswered: Set<string>;
  /** The sessions chosen and not imported yet. */
  selected: ReadonlySet<string>;
  /** Imports that were there before a request; none of them can be what that request started. */
  seen: Set<string>;
  /** What the computer found last still has the sessions that were just imported. */
  stale: boolean;
}

const knownByDevice = new Map<string, KnownImports>();

function knownImports(account: string, deviceId: string): KnownImports {
  const id = `${account}:${deviceId}`;
  const known = knownByDevice.get(id);
  if (known) return known;
  const fresh: KnownImports = { followed: null, starting: null, unanswered: new Set(), selected: new Set(), seen: new Set(), stale: false };
  knownByDevice.set(id, fresh);
  return fresh;
}

/** Whether a request whose answer got lost started this import. */
function isUnanswered(known: KnownImports, job: SessionImportJob, lost = [...known.unanswered]): boolean {
  return !known.seen.has(job.requestId) && job.items.some(({ key }) => lost.includes(key));
}

type Notice = 'loadFailed' | 'unsupportedDevice' | 'unanswered' | 'failed' | 'noProgress';

function Box({ checked }: { checked: boolean | 'mixed' }) {
  return (
    <span className={`nara-checkbox-box${checked ? ' checked' : ''}`} aria-hidden="true">
      {checked === 'mixed' ? <Minus size={12} strokeWidth={2.75} /> : checked && <Check size={12} strokeWidth={2.75} />}
    </span>
  );
}

/** Brings sessions of other command-line tools on a computer into Cindy; the computer does the work. */
export function SessionImportDialog({
  account,
  device,
  onOpenSession,
  onClose,
}: {
  account: string;
  device: RunnerDevice;
  onOpenSession: (sessionId: string) => void;
  onClose: () => void;
}) {
  const { t, tp, locale } = useI18n();
  const { deviceId } = device;
  const known = knownImports(account, deviceId);
  const reachable = canReadVitals(device);
  const [scan, setScan] = useState<SessionScan | null>(null);
  const [job, setJob] = useState<SessionImportJob | null>(null);
  const [selected, setSelected] = useState(known.selected);
  known.selected = selected;
  const [query, setQuery] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<'scan' | 'start' | 'stop' | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [loads] = useState(() => new AsyncScope());
  const [work] = useState(() => new AsyncScope());
  const missesRef = useRef(0);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const localeRef = useRef(locale);
  localeRef.current = locale;

  const follow = useCallback(
    (next: SessionImportJob) => {
      known.seen.add(next.requestId);
      for (const { key } of next.items) known.unanswered.delete(key);
      missesRef.current = 0;
      known.followed = next.requestId;
      setJob(next);
      setConfirming(false);
      const taken = new Set(next.items.map((item) => item.key));
      setSelected((prev) => new Set([...prev].filter((key) => !taken.has(key))));
    },
    [known],
  );

  const load = useCallback(
    async (quiet = false) => {
      // The computer may have gone and come back since the last one was asked for.
      loads.reset();
      const token = loads.token();
      const lang = localeRef.current;
      const wanted = () => token.isCurrent() && (!quiet || untouchedRef.current);
      if (!quiet) {
        setNotice(null);
        setBusy('scan');
      }
      try {
        await known.starting?.catch(() => undefined);
        const id = known.followed;
        const own = id ? await readSessionImport(deviceId, id, lang) : null;
        if (!wanted()) return;
        if (own?.status === 'missing') {
          known.followed = null;
          known.stale = true;
        }
        const latest = own && own.status !== 'missing' ? own : await readSessionImport(deviceId, 'latest', lang);
        if (!wanted()) return;
        const lost = isUnanswered(known, latest);
        // An import from elsewhere took some of the sessions that the computer found last.
        if (latest.status !== 'missing' && !known.seen.has(latest.requestId)) known.stale = true;
        known.seen.add(latest.requestId);
        if (latest === own || lost || latest.status === 'running') {
          setNotice(null);
          follow(latest);
          return;
        }
        const next = await scanSessions(deviceId, known.stale, lang);
        if (!wanted()) return;
        known.stale = false;
        const keys = new Set(next.sessions.filter((session) => !session.unsupported).map((session) => session.key));
        setNotice((prev) => (prev === 'loadFailed' ? null : prev));
        setScan(next);
        setSelected((prev) => new Set([...prev].filter((key) => keys.has(key))));
      } catch (error) {
        if (token.isCurrent() && !quiet) setNotice(isSessionImportUnsupported(error) ? 'unsupportedDevice' : 'loadFailed');
      } finally {
        if (token.isCurrent() && !quiet) setBusy(null);
      }
    },
    [deviceId, known, follow, loads],
  );

  const needsLoad = reachable && !job && !scan;
  useEffect(() => {
    if (needsLoad) void load();
  }, [needsLoad, load]);
  useEffect(() => {
    if (reachable) return;
    loads.reset();
    // Whatever was asked for is looked up when it is back.
    work.reset();
    // What it had to offer may differ when it is back; the choice stays.
    setScan(null);
    setConfirming(false);
    setBusy(null);
  }, [reachable, loads, work]);
  // Sessions come and go on the computer. A list that someone is choosing from keeps still.
  const now = useMinuteClock();
  const untouched =
    reachable &&
    !job &&
    busy === null &&
    (scan ? selected.size === 0 && !query : notice === 'loadFailed');
  const untouchedRef = useRef(untouched);
  untouchedRef.current = untouched;
  const lookedAtRef = useRef(now);
  useEffect(() => {
    if (!untouched || lookedAtRef.current === now) return;
    lookedAtRef.current = now;
    void load(true);
  }, [untouched, now, load]);
  useEffect(
    () => () => {
      loads.reset();
      work.reset();
    },
    [loads, work],
  );

  const running = job?.status === 'running';
  const jobRef = useRef(job);
  jobRef.current = job;
  useEffect(() => {
    if (!reachable || !job || job.status !== 'running') return;
    let current = true;
    let timer: number;
    const poll = () => {
      timer = window.setTimeout(() => {
        void readSessionImport(deviceId, job.requestId, localeRef.current).then(
          (next) => {
            if (!current) return;
            if (missesRef.current >= SILENT_MISSES || next.status !== 'running') setNotice(null);
            missesRef.current = 0;
            // The computer does not know it any more; what it imported left the list of sessions.
            if (next.status === 'missing') done();
            else setJob(next);
          },
          () => {
            if (!current) return;
            missesRef.current += 1;
            if (missesRef.current >= SILENT_MISSES) setNotice('noProgress');
            poll();
          },
        );
      }, Math.min(MAX_POLL_MS, POLL_MS * 2 ** missesRef.current));
    };
    poll();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [reachable, job, deviceId]);
  useEffect(() => {
    if (!running) setBusy((prev) => (prev === 'stop' ? null : prev));
  }, [running]);

  // Progress and result start at the top, also after a long list was scrolled.
  const topRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    topRef.current?.closest('.nara-action-modal-body')?.scrollTo?.({ top: 0 });
  }, [job?.requestId, running]);

  const done = () => {
    known.followed = null;
    known.stale = true;
    setQuery('');
    setJob(null);
    setScan(null);
  };

  const sessions = scan?.sessions ?? [];
  const groups = useMemo(() => {
    const wanted = query.trim().toLocaleLowerCase();
    const byGroup = new Map<string, ImportableSession[]>();
    for (const session of sessions) {
      const words = `${session.title}\n${session.dialogue ? t('sessionImport.dialogue') : session.groupName}\n${importSourceName(session.source)}`;
      if (wanted && !words.toLocaleLowerCase().includes(wanted)) continue;
      const group = byGroup.get(session.group);
      if (group) group.push(session);
      else byGroup.set(session.group, [session]);
    }
    return [...byGroup.values()].sort((a, b) => Number(a[0]!.dialogue) - Number(b[0]!.dialogue));
  }, [scan, query, t]);

  const picked = sessions.filter((session) => selected.has(session.key));
  const batch = picked.slice(0, MAX_IMPORT_SESSIONS);
  const batchBytes = Math.max(1024 ** 2, batch.reduce((sum, session) => sum + session.sizeBytes, 0));
  const size = formatVitalBytes(batchBytes);
  const choose = (keys: readonly string[], on: boolean) => {
    setConfirming(false);
    setSelected((prev) => {
      const next = new Set(prev);
      for (const key of keys) {
        if (on) next.add(key);
        else next.delete(key);
      }
      return next;
    });
  };

  const start = async () => {
    if (!reachable || busy || batch.length === 0) return;
    if (!confirming && (batch.length > CONFIRM_COUNT || batchBytes > CONFIRM_BYTES)) {
      setConfirming(true);
      return;
    }
    const token = work.token();
    const keys = batch.map((session) => session.key);
    const findUnanswered = async () => {
      const lost = keys.filter((key) => known.unanswered.has(key));
      if (lost.length === 0) return null;
      const latest = await readSessionImport(deviceId, 'latest', locale);
      return isUnanswered(known, latest, lost) ? latest : null;
    };
    setBusy('start');
    setNotice(null);
    try {
      const found = await findUnanswered();
      if (!token.isCurrent()) return;
      if (found) {
        // Sessions chosen since then stay chosen for the next round.
        follow(found);
        return;
      }
      const request = startSessionImport(deviceId, keys, locale).then((started) => {
        // Also when the dialog was closed meanwhile; it shows this import when it comes back.
        known.followed = started.requestId;
        return started;
      });
      known.starting = request;
      const next = await request
        .catch((error: unknown) => {
          if (isAnswerLost(error)) for (const key of keys) known.unanswered.add(key);
          throw error;
        })
        .finally(() => {
          known.starting = null;
        });
      if (token.isCurrent()) follow(next);
    } catch (error) {
      if (!token.isCurrent()) return;
      if (!isAnswerLost(error)) {
        setNotice('failed');
        return;
      }
      const found = await findUnanswered().catch(() => null);
      if (!token.isCurrent()) return;
      if (found) follow(found);
      else setNotice('unanswered');
    } finally {
      if (token.isCurrent()) setBusy((prev) => (prev === 'start' ? null : prev));
    }
  };

  const stop = async () => {
    if (!job || busy) return;
    const token = work.token();
    setBusy('stop');
    setNotice(null);
    try {
      // It stays busy until the computer reports the import as stopped.
      await stopSessionImport(deviceId, job.requestId, locale);
    } catch {
      // It may have ended by itself, and another one be under way.
      const now = jobRef.current;
      if (!token.isCurrent() || now?.requestId !== job.requestId || now.status !== 'running') return;
      setBusy(null);
      setNotice('failed');
    }
  };

  const status = (item: SessionImportItem): { icon: React.ReactNode; text: string } => {
    switch (item.status) {
      case 'queued':
        return { icon: <Clock size={12} />, text: t('sessionImport.queued') };
      case 'running':
        return {
          icon: reachable ? <Spinner size={12} /> : <Clock size={12} />,
          text:
            item.step === 'copy' || item.step === 'verify'
              ? t(`sessionImport.${item.step}`)
              : tp(item.messagesWritten, 'sessionImport.messagesOne', 'sessionImport.messages', {
                  count: item.messagesWritten,
                }),
        };
      case 'action':
        return {
          icon: <TriangleAlert size={12} className="is-warn" />,
          text: t(item.issue === 'directory-unconfirmed' ? 'sessionImport.folderUnconfirmed' : 'sessionImport.missingDir'),
        };
      case 'failed': {
        const reason = FAILURES.find((known) => known === item.issue) ?? 'read-failed';
        return { icon: <CircleX size={12} className="is-failed" />, text: t(`sessionImport.failure.${reason}`) };
      }
      case 'cancelled':
        return { icon: <Clock size={12} />, text: t('sessionImport.cancelled') };
      default:
        return {
          icon: <CircleCheck size={12} className="is-ready" />,
          text: t(item.native ? 'sessionImport.readyNative' : 'sessionImport.readyHandoff', { harness: item.harness }),
        };
    }
  };

  const countOf = (...wanted: SessionImportItem['status'][]) =>
    job?.items.filter((item) => wanted.includes(item.status)).length ?? 0;
  const say = (count: number, one: MessageKey, other: MessageKey) => tp(count, one, other, { count });
  const waiting = countOf('queued', 'running');
  const finished = (job?.items.length ?? 0) - waiting;
  const summary = [
    countOf('ready') && say(countOf('ready'), 'sessionImport.sumReadyOne', 'sessionImport.sumReady'),
    countOf('action') && say(countOf('action'), 'sessionImport.sumActionOne', 'sessionImport.sumAction'),
    countOf('failed') && say(countOf('failed'), 'sessionImport.sumFailedOne', 'sessionImport.sumFailed'),
  ].filter(Boolean);
  // What needs a look comes first once it is over; while it runs, rows keep their places.
  const order = ['action', 'failed', 'cancelled', 'ready'];
  const items = !job ? [] : running ? job.items : [...job.items].sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));

  const message: string | null = !reachable
    ? t('sessionImport.offline', { device: device.name })
    : notice === 'unsupportedDevice'
      ? t('sessionImport.unsupportedDevice')
      : notice === 'loadFailed'
        ? t('sessionImport.loadFailed')
        : notice === 'unanswered'
          ? t('sessionImport.unanswered')
          : notice === 'noProgress'
            ? t('sessionImport.noProgress')
            : notice === 'failed'
            ? t('projects.actionFailed')
            : null;

  const footer = job ? (
    <>
      {running && <span className="nara-session-import-note">{t('sessionImport.background')}</span>}
      {running ? (
        <button
          type="button"
          className="nara-btn-secondary"
          disabled={!reachable || busy !== null}
          onClick={() => void stop()}
        >
          {busy === 'stop' && <Spinner size={12} />}
          {t('sessionImport.stop')}
        </button>
      ) : (
        <button type="button" className="nara-btn-primary" onClick={done}>
          {t('sessionImport.done')}
        </button>
      )}
    </>
  ) : sessions.length > 0 ? (
    <>
      <span className="nara-session-import-note" aria-live="polite">
        {confirming
          ? tp(batch.length, 'sessionImport.confirmOne', 'sessionImport.confirm', {
              count: batch.length,
              // An upper bound must not be rounded down; that takes off 5% at most.
              size: formatVitalBytes(batchBytes * 1.05),
            })
          : picked.length > MAX_IMPORT_SESSIONS
            ? t('sessionImport.tooMany', { count: picked.length, max: MAX_IMPORT_SESSIONS })
            : picked.length > 0 &&
              tp(picked.length, 'sessionImport.selectedOne', 'sessionImport.selected', { count: picked.length, size })}
      </span>
      <button
        type="button"
        className="nara-btn-primary"
        disabled={!reachable || busy !== null || batch.length === 0}
        onClick={() => void start()}
      >
        {busy === 'start' && <Spinner size={12} />}
        {batch.length > 0
          ? say(batch.length, 'sessionImport.importOne', 'sessionImport.importCount')
          : t('sessionImport.import')}
      </button>
    </>
  ) : notice === 'loadFailed' ? (
    <button
      type="button"
      className="nara-btn-secondary"
      disabled={!reachable || busy !== null}
      onClick={() => void load()}
    >
      {t('sessionImport.retry')}
    </button>
  ) : undefined;

  return createPortal(
    <ActionModal
      title={t('sessionImport.title')}
      titleId="nara-session-import-title"
      className="nara-session-import"
      closeLabel={t('overlay.close')}
      closeOnBackdrop
      onClose={onClose}
      initialFocusRef={searchRef}
      footer={footer}
    >
      {message && (
        <div className="nara-action-modal-err" role="alert">
          {message}
        </div>
      )}
      {job ? (
        <>
          <div className="nara-session-import-head" role="status" ref={topRef}>
            <strong>
              {running
                ? say(job.items.length, 'sessionImport.progressOne', 'sessionImport.progress')
                : say(countOf('ready', 'action'), 'sessionImport.resultOne', 'sessionImport.result')}
            </strong>
            <span>{running ? `${finished} / ${job.items.length}` : summary.join(' · ')}</span>
          </div>
          {running && (
            <div
              className="nara-session-import-bar"
              role="progressbar"
              aria-label={t('sessionImport.title')}
              aria-valuemin={0}
              aria-valuemax={job.items.length}
              aria-valuenow={finished}
            >
              <span style={{ width: `${(finished / Math.max(1, job.items.length)) * 100}%` }} />
            </div>
          )}
          <ul className="nara-session-import-list">
            {items.map((item) => {
              const { icon, text } = status(item);
              const body = (
                <>
                  <span className="nara-session-import-title">{item.title}</span>
                  <span className="nara-session-import-meta">
                    {icon}
                    <span>{text}</span>
                  </span>
                </>
              );
              const { sessionId } = item;
              return (
                <li key={item.key} title={importSourceName(item.source)}>
                  {!running && (item.status === 'ready' || item.status === 'action') && sessionId ? (
                    <button type="button" className="nara-session-import-result" onClick={() => onOpenSession(sessionId)}>
                      {body}
                    </button>
                  ) : (
                    <div className="nara-session-import-result">{body}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      ) : !scan ? (
        busy === 'scan' && (
          <div className="nara-session-import-wait" role="status">
            <Spinner size={14} />
            {t('sessionImport.scanning')}
          </div>
        )
      ) : sessions.length === 0 ? (
        <div className="nara-action-modal-empty">
          <strong>{t('sessionImport.emptyTitle')}</strong>
          <p>{t('sessionImport.emptyDescription')}</p>
          <p>{SOURCE_NAMES}</p>
        </div>
      ) : (
        <>
          <input
            ref={searchRef}
            type="search"
            className="nara-input"
            value={query}
            placeholder={t('sessionImport.search')}
            aria-label={t('sessionImport.search')}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="nara-session-import-found">
            {tp(scan.total, 'sessionImport.foundOne', 'sessionImport.found', { count: scan.total, device: device.name })}
            {scan.total > sessions.length && ` · ${t('sessionImport.latest', { count: sessions.length })}`}
          </div>
          {groups.length === 0 && <div className="nara-action-modal-empty">{t('sessionImport.noMatch')}</div>}
          <fieldset className="nara-session-import-groups" disabled={busy === 'start'}>
            {groups.map((group) => {
              const { group: id, groupName, dialogue } = group[0]!;
              const name = dialogue ? t('sessionImport.dialogue') : groupName;
              const keys = group.filter((session) => !session.unsupported).map((session) => session.key);
              const chosen = keys.filter((key) => selected.has(key)).length;
              const all = chosen > 0 && (chosen === keys.length || 'mixed');
              const folder = group.some((session) => session.folder === 'missing')
                ? t('sessionImport.folderMissing')
                : group.some((session) => session.folder === 'unconfirmed')
                  ? t('sessionImport.folderUnconfirmed')
                  : null;
              return (
                <section key={id} aria-label={name}>
                  <label className="nara-session-import-row is-group">
                    <input
                      type="checkbox"
                      ref={(el) => {
                        if (el) el.indeterminate = all === 'mixed';
                      }}
                      checked={all === true}
                      disabled={keys.length === 0}
                      onChange={() => choose(keys, all !== true)}
                    />
                    <Box checked={all} />
                    <span className="nara-session-import-title">{name}</span>
                    {folder && <span className="nara-session-import-warn">{folder}</span>}
                    <span className="nara-session-import-meta">
                      {say(group.length, 'sessionImport.groupOne', 'sessionImport.group')}
                    </span>
                  </label>
                  {group.map((session) => (
                    <label key={session.key} className="nara-session-import-row">
                      <input
                        type="checkbox"
                        checked={selected.has(session.key)}
                        disabled={session.unsupported}
                        onChange={(e) => choose([session.key], e.target.checked)}
                      />
                      <Box checked={selected.has(session.key)} />
                      <span className="nara-session-import-title" title={session.title}>
                        {session.title}
                      </span>
                      <span className="nara-session-import-meta">
                        {[
                          importSourceName(session.source),
                          !session.unsupported &&
                            session.updatedAt > 0 &&
                            formatRelativeMessageTime(session.updatedAt, t, tp),
                          session.unsupported
                            ? t('sessionImport.unsupported')
                            : session.archived && t('sessionImport.archived'),
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </label>
                  ))}
                </section>
              );
            })}
          </fieldset>
        </>
      )}
    </ActionModal>,
    document.body,
  );
}

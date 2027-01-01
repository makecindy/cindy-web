import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { parseBuddySettingsError } from '../net/buddySettings';
import {
  BUDDY_SKILL_DESCRIPTION_MAX,
  BUDDY_SKILL_NAME_MAX,
  deleteBuddySkill,
  isBuddySkillWithinLimit,
  listBuddySkills,
  readBuddySkill,
  saveBuddySkill,
  setBuddySkillEnabled,
  type BuddySkillDetail,
  type BuddySkillDraft,
  type BuddySkillSummary,
} from '../net/buddySkills';
import { BuddyListNotice, useBuddyList } from './buddyList';

export interface BuddySkillsProps {
  executorId: string;
  botId: string;
  /** The Skills tab is showing. The component stays mounted behind other tabs to keep edits. */
  active: boolean;
  online: boolean;
  describeError: (code: string, message: string) => string;
  onDirtyChange: (dirty: boolean) => void;
  /** Counts requests on their way, so the buddy is not moved in the middle of one. */
  trackWork: (delta: 1 | -1) => void;
  onToast: (message: string) => void;
}

const EMPTY_DRAFT: BuddySkillDraft = { name: '', description: '', body: '' };

/** The body stays as typed: leading spaces mean something in Markdown. */
function trimDraft(draft: BuddySkillDraft): BuddySkillDraft {
  return { name: draft.name.trim(), description: draft.description.trim(), body: draft.body };
}

function sameDraft(a: BuddySkillDraft, b: BuddySkillDraft): boolean {
  const left = trimDraft(a);
  const right = trimDraft(b);
  return left.name === right.name && left.description === right.description && left.body === right.body;
}

/** Mount with a key per buddy and computer: an answer for another buddy must never land here. */
export function BuddySkills({
  executorId,
  botId,
  active,
  online,
  describeError,
  onDirtyChange,
  trackWork,
  onToast,
}: BuddySkillsProps) {
  const { t, locale } = useI18n();
  const [skill, setSkill] = useState<BuddySkillDetail | null>(null);
  const [draft, setDraft] = useState<BuddySkillDraft>(EMPTY_DRAFT);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const editing = skill !== null;
  const describe = useCallback(
    (cause: unknown) => {
      const parsed = parseBuddySettingsError(cause);
      return parsed.code === 'NOT_FOUND'
        ? t('buddy.settings.skills.missing')
        : describeError(parsed.code, parsed.message);
    },
    [describeError, t],
  );
  const read = useCallback(
    () => listBuddySkills(executorId, botId, locale),
    [executorId, botId, locale],
  );
  const {
    items: skills,
    loading,
    loadError,
    error,
    setError,
    busy,
    setBusy,
    mounted,
    load,
    change,
  } = useBuddyList<BuddySkillSummary>(active && online, read, describe, trackWork);

  useEffect(() => {
    // A conflict notice belongs to the open edit and stays with it.
    if (!active && !editing) setError(null);
  }, [active, editing, setError]);

  const dirty = skill !== null && !sameDraft(draft, skill);
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const toggle = (item: BuddySkillSummary) => {
    const enabled = !item.enabled;
    void change(
      item.slug,
      () => setBuddySkillEnabled(executorId, botId, item.slug, enabled, locale),
      (rows) => rows.map((row) => (row.slug === item.slug ? { ...row, enabled } : row)),
      (rows) => rows.find((row) => row.slug === item.slug)?.enabled === enabled,
    );
  };

  const close = () => {
    setSkill(null);
    setConfirmDelete(false);
    setError(null);
  };

  const open = async (item: BuddySkillSummary) => {
    setBusy(item.slug);
    setError(null);
    try {
      const detail = await readBuddySkill(executorId, botId, item.slug, locale);
      if (!mounted.current) return;
      if (detail) {
        setSkill(detail);
        setDraft(detail);
        setConfirmDelete(false);
      } else {
        await load();
        if (!mounted.current) return;
        setError(t('buddy.settings.skills.missing'));
      }
    } catch (cause) {
      if (!mounted.current) return;
      setError(describe(cause));
    }
    setBusy(null);
  };

  /** Read the skill again after a failure: the change may have gone through, or a newer one exists. */
  const settleFailure = async (
    kind: 'save' | 'delete',
    base: BuddySkillDetail,
    cause: unknown,
    done: (current: BuddySkillDetail | null) => boolean,
  ): Promise<boolean> => {
    let current: BuddySkillDetail | null;
    try {
      current = await readBuddySkill(executorId, botId, base.slug, locale);
    } catch {
      if (mounted.current) setError(describe(cause));
      return false;
    }
    if (!mounted.current) return false;
    if (done(current)) return true;
    // The list behind the editor is out of date too.
    if (current?.updatedAt !== base.updatedAt) void load();
    if (!current) {
      setError(t('buddy.settings.skills.missing'));
    } else if (current.updatedAt !== base.updatedAt) {
      const fresh = current;
      setSkill(fresh);
      setDraft((mine) =>
        kind === 'delete'
          ? fresh
          : {
              name: mine.name.trim() === base.name.trim() ? fresh.name : mine.name,
              description:
                mine.description.trim() === base.description.trim() ? fresh.description : mine.description,
              body: mine.body === base.body ? fresh.body : mine.body,
            },
      );
      setConfirmDelete(false);
      setError(t('buddy.settings.err.conflictSynced'));
    } else {
      setError(describe(cause));
    }
    return false;
  };

  const run = async (
    kind: 'save' | 'delete',
    base: BuddySkillDetail,
    act: () => Promise<void>,
    done: (current: BuddySkillDetail | null) => boolean,
  ) => {
    setBusy(kind);
    setError(null);
    let finished = true;
    try {
      await act();
    } catch (cause) {
      if (!mounted.current) return;
      finished = await settleFailure(kind, base, cause, done);
    }
    // The deleted skill must not be seen in the list again.
    if (finished && kind === 'delete' && mounted.current) await load();
    if (!mounted.current) return;
    setBusy(null);
    if (!finished) return;
    close();
    if (kind === 'save') {
      onToast(t('buddy.settings.saved'));
      void load();
    }
  };

  if (skill) {
    const next = trimDraft(draft);
    const complete = Boolean(next.name && next.description && next.body.trim());
    const problem =
      next.name.length > BUDDY_SKILL_NAME_MAX || next.description.length > BUDDY_SKILL_DESCRIPTION_MAX
        ? t('buddy.settings.err.invalidInput')
        : complete && !isBuddySkillWithinLimit(skill, next)
          ? t('buddy.settings.err.tooLarge')
          : null;
    const working = busy !== null;
    return (
      <>
        <BuddyListNotice message={error} />
        <div className="nara-settings-card">
          <div className="nara-buddy-form-body">
            <div className="nara-buddy-memory-editor-bar">
              <button
                type="button"
                autoFocus
                className="nara-btn-secondary nara-buddy-settings-inline-btn"
                disabled={working}
                onClick={close}
              >
                <ArrowLeft size={13} aria-hidden="true" />
                <span>{t('buddy.settings.memory.back')}</span>
              </button>
            </div>
            <label className="nara-buddy-field">
              <span className="nara-buddy-field-label">{t('buddy.settings.profile.name')}</span>
              <input
                type="text"
                className="nara-buddy-input"
                value={draft.name}
                maxLength={BUDDY_SKILL_NAME_MAX}
                disabled={working}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label className="nara-buddy-field">
              <span className="nara-buddy-field-label">{t('buddy.settings.skills.description')}</span>
              <textarea
                className="nara-buddy-textarea"
                rows={2}
                value={draft.description}
                maxLength={BUDDY_SKILL_DESCRIPTION_MAX}
                disabled={working}
                onChange={(e) => setDraft({ ...draft, description: e.target.value })}
              />
            </label>
            <label className="nara-buddy-field">
              <span className="nara-buddy-field-label">{t('buddy.settings.skills.body')}</span>
              <textarea
                className="nara-buddy-textarea"
                rows={12}
                value={draft.body}
                disabled={working}
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
              />
            </label>
            <BuddyListNotice message={problem} />
            <div className="nara-buddy-memory-editor-actions">
              {confirmDelete ? (
                <div className="nara-buddy-inline-confirm">
                  <span>{t('buddy.settings.lifecycle.deleteConfirmTitle', { name: skill.name })}</span>
                  <button
                    type="button"
                    className="nara-btn-danger nara-buddy-settings-inline-btn"
                    disabled={!online || working}
                    onClick={() =>
                      void run(
                        'delete',
                        skill,
                        () => deleteBuddySkill(executorId, botId, skill, locale),
                        (current) => current === null,
                      )
                    }
                  >
                    {busy === 'delete' && <span className="nara-working-light" aria-hidden="true" />}
                    <span>{t('buddy.settings.lifecycle.deleteConfirm')}</span>
                  </button>
                  <button
                    type="button"
                    className="nara-btn-secondary nara-buddy-settings-inline-btn"
                    disabled={working}
                    onClick={() => setConfirmDelete(false)}
                  >
                    {t('buddy.settings.cancel')}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="nara-btn-secondary nara-buddy-settings-inline-btn is-danger"
                  disabled={!online || working}
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                  <span>{t('threadMenu.delete')}</span>
                </button>
              )}
              <button
                type="button"
                className="nara-btn-primary nara-buddy-settings-btn"
                disabled={!online || working || !dirty || !complete || problem !== null}
                onClick={() =>
                  void run(
                    'save',
                    skill,
                    () => saveBuddySkill(executorId, botId, skill, next, locale),
                    (current) =>
                      current !== null &&
                      current.updatedAt !== skill.updatedAt &&
                      sameDraft(current, next),
                  )
                }
              >
                {busy === 'save' && <span className="nara-working-light" aria-hidden="true" />}
                <span>{t('buddy.settings.save')}</span>
              </button>
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <BuddyListNotice
        message={loadError ?? error}
        onRetry={loadError ? () => void load() : undefined}
        retryDisabled={!online || loading}
      />
      {(skills || loading) && (
        <div className="nara-settings-card">
          {!skills ? (
            <div className="nara-buddy-memory-empty" role="status">
              <span className="nara-working-light" aria-hidden="true" />
            </div>
          ) : skills.length === 0 ? (
            <div className="nara-buddy-memory-empty">{t('buddy.settings.skills.empty')}</div>
          ) : (
            skills.map((item) => (
              <div key={item.slug} className="nara-buddy-toggle-row">
                <button
                  type="button"
                  className="nara-buddy-memory-row"
                  disabled={!online || busy !== null}
                  onClick={() => void open(item)}
                >
                  <span className="nara-buddy-memory-row-title">{item.name}</span>
                  {item.description && (
                    <span className="nara-buddy-memory-row-sub">
                      <span className="nara-buddy-memory-row-preview">{item.description}</span>
                    </span>
                  )}
                </button>
                {busy === item.slug && <span className="nara-working-light" aria-hidden="true" />}
                <button
                  type="button"
                  role="switch"
                  aria-checked={item.enabled}
                  aria-label={item.name}
                  className={`nara-switch ${item.enabled ? 'on' : ''}`}
                  disabled={!online || busy !== null}
                  onClick={() => toggle(item)}
                >
                  <span className="nara-switch-thumb" />
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </>
  );
}

import { useCallback, useEffect, useState } from 'react';
import { FolderOpen, Plus, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { listBuddyProjects, setBuddyProjectLinked, type BuddyProject } from '../net/buddyProjects';
import { parseBuddySettingsError } from '../net/buddySettings';
import { BuddyListNotice, useBuddyList } from './buddyList';

export interface BuddyProjectsProps {
  executorId: string;
  botId: string;
  buddyName: string;
  deviceName: string;
  active: boolean;
  online: boolean;
  describeError: (code: string, message: string) => string;
  trackWork: (delta: 1 | -1) => void;
}

/** The projects a buddy may use. Mount with a key per buddy and computer. */
export function BuddyProjects({
  executorId,
  botId,
  buddyName,
  deviceName,
  active,
  online,
  describeError,
  trackWork,
}: BuddyProjectsProps) {
  const { t, locale } = useI18n();
  const [selected, setSelected] = useState('');
  const read = useCallback(
    () => listBuddyProjects(executorId, botId, locale),
    [executorId, botId, locale],
  );
  const describe = (cause: unknown) => {
    const parsed = parseBuddySettingsError(cause);
    return parsed.code === 'NOT_FOUND'
      ? t('buddy.settings.projects.unavailable')
      : describeError(parsed.code, parsed.message);
  };
  const { items, loading, loadError, error, setError, busy, load, change } = useBuddyList<BuddyProject>(
    active && online,
    read,
    describe,
    trackWork,
  );
  useEffect(() => {
    if (!active) setError(null);
  }, [active, setError]);
  const linkedProjects = items?.filter((project) => project.linked) ?? [];
  const available = items?.filter((project) => !project.linked) ?? [];
  const choice = available.find((project) => project.id === selected);
  const locked = !online || busy !== null;

  const setLinked = (project: BuddyProject, linked: boolean) => {
    void change(
      project.id,
      () => setBuddyProjectLinked(executorId, botId, project.id, linked, locale),
      (rows) => rows.map((row) => (row.id === project.id ? { ...row, linked } : row)),
      (rows) => (rows.find((row) => row.id === project.id)?.linked ?? false) === linked,
    );
  };

  return (
    <>
      <BuddyListNotice
        message={loadError ?? error}
        onRetry={loadError ? () => void load() : undefined}
        retryDisabled={!online || loading}
      />
      {(items || loading) && (
        <div className="nara-settings-card">
          <div className="nara-settings-card-head nara-buddy-memory-head">
            <span>{t('buddy.settings.projects.title')}</span>
            {(loading || busy) && <span className="nara-working-light" aria-hidden="true" />}
          </div>
          {items && (
            <>
              <p className="nara-buddy-list-note">
                {t('buddy.settings.projects.description', { name: buddyName, device: deviceName })}
              </p>
              {linkedProjects.length === 0 ? (
                <div className="nara-buddy-memory-empty">{t('buddy.settings.projects.empty')}</div>
              ) : (
                <ul className="nara-buddy-projects">
                  {linkedProjects.map((project) => {
                    const label = t('buddy.settings.projects.remove', { name: project.name });
                    return (
                      <li key={project.id}>
                        <FolderOpen size={14} aria-hidden="true" />
                        <span>{project.name}</span>
                        <button
                          type="button"
                          className="nara-icon-btn"
                          title={label}
                          aria-label={label}
                          disabled={locked}
                          onClick={() => setLinked(project, false)}
                        >
                          <X size={14} aria-hidden="true" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {available.length > 0 && (
                <div className="nara-buddy-projects-add">
                  <select
                    className="nara-settings-select"
                    aria-label={t('buddy.settings.projects.choose')}
                    value={choice?.id ?? ''}
                    disabled={locked}
                    onChange={(e) => setSelected(e.target.value)}
                  >
                    <option value="" disabled>
                      {t('buddy.settings.projects.choose')}
                    </option>
                    {available.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="nara-btn-secondary nara-buddy-settings-btn"
                    disabled={locked || !choice}
                    onClick={() => choice && setLinked(choice, true)}
                  >
                    <Plus size={13} aria-hidden="true" />
                    <span>{t('buddy.settings.projects.add')}</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}

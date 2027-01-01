import { AlertCircle, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useI18n } from '../i18n';
import {
  canAllowUpdate,
  describePermission,
  isHighRiskPermission,
  type PluginPermission,
  type PluginQuestion,
  type PluginUpdate,
} from '../plugins/pluginConsent';

/** What an update changes about a plugin, or what a new one may do, for the user to allow or not. */
export function PluginUpdateQuestion({
  question,
  update,
  installedVersion,
  isNew = false,
  onAnswer,
}: {
  question: PluginQuestion;
  update: PluginUpdate;
  /** Null when the plugin that the question is about is not there (any more). */
  installedVersion: string | null;
  /** Nothing is there yet, nor is it expected to be. */
  isNew?: boolean;
  onAnswer: (allowed: boolean) => void;
}) {
  const { t } = useI18n();
  const allowable = (isNew || installedVersion !== null) && canAllowUpdate(question, update, t, isNew);
  const { source } = question;
  const origin =
    question.origin !== 'custom-market'
      ? []
      : [
          question.originLabel ? t('plugins.update.market', { name: question.originLabel }) : t('plugins.update.marketUnnamed'),
          source?.kind === 'local' ? t('plugins.update.localFolder') : null,
          source?.kind === 'git' ? source.repository + (source.ref ? ` (${source.ref})` : '') : null,
        ].filter(Boolean);
  const notes = [
    question.runningTasks > 0 ? t('plugins.update.interrupts', { count: question.runningTasks }) : null,
    question.sourceChanged ? t('plugins.update.sourceChanged') : null,
    question.signInChanged ? t('plugins.update.signInChanged') : null,
  ].filter((note) => note !== null);
  const list = (title: string, items: readonly PluginPermission[], isDetailed: boolean) =>
    items.length > 0 && (
      <>
        <h4>{title}</h4>
        <ul className="nara-plugin-permissions">
          {[...items]
            .sort((a, b) => Number(isHighRiskPermission(b)) - Number(isHighRiskPermission(a)))
            .map((item) => {
              const { title: name, details } = describePermission(item, question.publicIdentity, t);
              const risky = isDetailed && isHighRiskPermission(item);
              const Icon = risky ? ShieldAlert : ShieldCheck;
              return (
                <li key={item.key} className={risky ? 'is-risky' : undefined}>
                  <Icon size={14} aria-hidden="true" />
                  <div>
                    <span>{name}</span>
                    {isDetailed && details.map((detail) => <p key={detail}>{detail}</p>)}
                  </div>
                </li>
              );
            })}
        </ul>
      </>
    );

  return (
    <div className="nara-plugin-question" role="group" aria-labelledby="nara-plugin-question-title" data-testid="nara-plugin-question">
      <div role="status">
        <h3 id="nara-plugin-question-title">{t('plugins.update.review')}</h3>
        <p>
          {(installedVersion ? `v${installedVersion} → ` : '') + `v${question.version}`}
          {origin.length > 0 && ` · ${origin.join(' · ')}`}
        </p>
      </div>
      {notes.map((note) => (
        <p key={note} className="nara-plugin-question-note">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{note}</span>
        </p>
      ))}
      {list(t(question.kind === 'install' ? 'plugins.update.grants' : 'plugins.update.added'), question.added, true)}
      {list(t('plugins.update.removed'), question.removed, false)}
      {question.unchanged > 0 && <p>{t('plugins.update.unchanged', { count: question.unchanged })}</p>}
      {!allowable && (
        <p className="nara-plugin-question-note" role="alert">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{t(isNew ? 'plugins.install.blocked' : 'plugins.update.blocked')}</span>
        </p>
      )}
      <div className="nara-plugin-question-actions">
        <button type="button" className="nara-btn-secondary" onClick={() => onAnswer(false)}>
          {t('common.cancel')}
        </button>
        {allowable && (
          <button type="button" className="nara-btn-primary" onClick={() => onAnswer(true)}>
            {t(question.runningTasks > 0 ? 'plugins.update.interrupt' : 'plugins.update.allow')}
          </button>
        )}
      </div>
    </div>
  );
}

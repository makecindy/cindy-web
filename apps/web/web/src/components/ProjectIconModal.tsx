import { useId, useRef, useState, type ReactNode } from 'react';
import { ImageUp, RotateCcw } from 'lucide-react';
import { TASK_TAG_COLORS } from '@cindy/maker-shared';
import {
  PROJECT_EMOJIS,
  defaultProjectLetters,
  hostProjectIconColors,
  hostProjectSymbols,
  isProjectIconGradient,
  isProjectImage,
  isProjectImageDraft,
  parseProjectLetters,
  parseProjectSymbol,
  projectLettersValue,
  projectSymbolValue,
  validProjectIcon,
  type ProjectIconColor,
} from '@cindy/maker-shared/project-alias-sync';
import { api } from '../api';
import { useI18n, type MessageKey } from '../i18n';
import { readProjectImageFile, useAutomaticProjectIcon } from '../projectImages';
import type { ProjectSummary } from '../projects';
import { ActionModal } from './ActionModal';
import { Segmented } from './automation/Segmented';
import { ProjectError } from './ProjectError';
import { ProjectIcon, projectGradientStops } from './ProjectIcon';

/** Devices color symbols, and later letters, from these project-settings versions on. */
const SETTINGS_VERSION_SYMBOL_COLORS = 3;
const SETTINGS_VERSION_LETTER_COLORS = 5;

const MODES = ['symbols', 'emoji', 'letters', 'image'] as const;
type Mode = (typeof MODES)[number];

function modeOf(icon: string | null): Mode {
  if (isProjectImage(icon) || isProjectImageDraft(icon)) return 'image';
  if (icon?.startsWith('text:')) return 'letters';
  return icon && !icon.includes(':') ? 'emoji' : 'symbols';
}

function colorLabelKey(color: ProjectIconColor): MessageKey {
  return (TASK_TAG_COLORS as readonly string[]).includes(color)
    ? (`tags.color.${color}` as MessageKey)
    : (`projects.icon.color.${color}` as MessageKey);
}

/** One choice out of many small pictures: a single tab stop, and arrow keys move within it. */
function PictureOptions<T extends string>({
  label,
  lang,
  className,
  value,
  options,
  onChange,
}: {
  label: string;
  /** The language of the option names when it is not the user's; they are then only read out. */
  lang?: string;
  className: string;
  value: T | null;
  options: readonly { value: T; label: string; picture: ReactNode }[];
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <div className={className} role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value} title={lang ? undefined : option.label}>
          <input
            type="radio"
            className="nara-sr-only"
            name={name}
            lang={lang}
            aria-label={option.label}
            checked={option.value === value}
            onChange={() => onChange(option.value)}
          />
          {option.picture}
        </label>
      ))}
    </div>
  );
}

export function ProjectIconModal({
  project,
  onClose,
  onSaved,
}: {
  project: ProjectSummary;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const { deviceId, dir, settingsVersion } = project;
  /** Undefined until the user chose something; null is the automatic icon. */
  const [choice, setChoiceState] = useState<string | null | undefined>(undefined);
  /** Counts the choices, so a picture that is still being read does not replace a later one. */
  const choices = useRef(0);
  const setChoice = (value: string | null | undefined) => {
    choices.current += 1;
    setChoiceState(value);
  };
  const shown = choice === undefined ? project.icon : choice;
  const symbol = parseProjectSymbol(shown);
  /** What the project has comes from a newer Cindy, and nothing was chosen in its place. */
  const unreadable = choice === undefined && project.iconUnreadable;
  const [mode, setMode] = useState(() => modeOf(project.icon));
  const [color, setColor] = useState<ProjectIconColor>(
    () => symbol?.color ?? parseProjectLetters(project.icon)?.color ?? 'default',
  );
  const [letters, setLetters] = useState(() => parseProjectLetters(project.icon)?.text ?? '');
  const [emoji, setEmoji] = useState('');
  const [busy, setBusy] = useState<'image' | 'save' | null>(null);
  const [error, setError] = useState<{ message: string; reason?: MessageKey } | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const automatic = useAutomaticProjectIcon(deviceId, dir, project.findsIcon, project.deviceOnline);
  const avatar = automatic.found?.candidate ? automatic.found.image : null;

  const hasColors =
    mode === 'symbols'
      ? settingsVersion >= SETTINGS_VERSION_SYMBOL_COLORS
      : mode === 'letters' && settingsVersion >= SETTINGS_VERSION_LETTER_COLORS;
  const changed = choice !== undefined && (choice !== project.icon || project.iconUnreadable);

  const chooseLetters = (text: string, nextColor: ProjectIconColor) => {
    setLetters(text);
    const value = projectLettersValue(text, settingsVersion >= SETTINGS_VERSION_LETTER_COLORS ? nextColor : 'default');
    // Text that makes no icon chooses nothing, so it cannot be saved as the one before it.
    setChoice(parseProjectLetters(value)?.text === text ? value : undefined);
  };
  const chooseColor = (next: ProjectIconColor) => {
    setColor(next);
    if (mode === 'letters') chooseLetters(letters, next);
    else setChoice(projectSymbolValue(symbol?.name ?? 'Folder', next));
  };
  const chooseMode = (next: Mode) => {
    setMode(next);
    setError(null);
    if (next !== 'letters') return;
    const nextColor = isProjectIconGradient(color) ? 'default' : color;
    setColor(nextColor);
    chooseLetters(letters || defaultProjectLetters(project.name), nextColor);
  };
  const typeEmoji = (text: string) => {
    setEmoji(text);
    const value = text.trim();
    setChoice(validProjectIcon(value) && !value.includes(':') ? value : undefined);
  };
  const chooseFile = async (file: File | undefined) => {
    if (!file || busy) return;
    setBusy('image');
    setError(null);
    const before = choices.current;
    try {
      const image = await readProjectImageFile(file);
      if (choices.current === before) setChoice(image);
    } catch (err) {
      if (choices.current === before) setError({ message: String(err), reason: 'projects.icon.imageError' });
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    if (busy || !changed) return;
    setBusy('save');
    setError(null);
    try {
      await api.saveRunnerProject(deviceId, { dir, icon: choice });
      onSaved();
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : String(err) });
      setBusy(null);
    }
  };

  const finding = !unreadable && shown === null && automatic.loading && project.deviceOnline;
  const status =
    unreadable
      ? t('projects.icon.unreadable')
      : shown !== null
        ? null
        : finding
          ? t('projects.icon.finding')
          : automatic.found?.image && !avatar
            ? `${t('projects.icon.source')}: ${automatic.found.source}`
            : t('projects.icon.initials');

  return (
    <ActionModal
      title={t('projects.icon.choose')}
      titleId="nara-project-icon-title"
      className="nara-project-icon-modal"
      onClose={onClose}
      closeLabel={t('newThread.close')}
      closeDisabled={busy === 'save'}
      footer={
        <>
          <button type="button" className="nara-btn-ghost" disabled={busy === 'save'} onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button
            type="button"
            className="nara-btn-primary"
            disabled={!changed || busy !== null || !project.deviceOnline}
            title={
              project.deviceOnline
                ? undefined
                : t('threads.offlineTooltip', { title: t('projects.icon.use'), device: project.deviceName })
            }
            onClick={() => void save()}
          >
            {busy === 'save' && <span className="nara-working-light" aria-hidden="true" />}
            {t('projects.icon.use')}
          </button>
        </>
      }
    >
      <fieldset className="nara-project-icon-fields" disabled={busy === 'save'}>
        <div className="nara-project-icon-preview">
          <ProjectIcon
            icon={shown}
            name={project.name}
            deviceId={deviceId}
            dir={dir}
            size={48}
            automatic={project.findsIcon && !unreadable}
            online={project.deviceOnline}
          />
          <div>
            <strong>{project.name}</strong>
            {status && (
              <span role="status" title={status}>
                {finding && <span className="nara-working-light" aria-hidden="true" />}
                {status}
              </span>
            )}
          </div>
          {avatar && shown !== avatar && (
            <button
              type="button"
              className="nara-icon-btn"
              title={t('projects.icon.githubAvatar')}
              aria-label={t('projects.icon.githubAvatar')}
              onClick={() => setChoice(avatar)}
            >
              <img src={avatar} alt="" />
            </button>
          )}
          {(shown !== null || unreadable) && (
            <button
              type="button"
              className="nara-icon-btn"
              title={t('projects.icon.reset')}
              aria-label={t('projects.icon.reset')}
              onClick={() => setChoice(null)}
            >
              <RotateCcw size={14} />
            </button>
          )}
        </div>
        <Segmented
          label={t('projects.icon.choose')}
          value={mode}
          options={MODES.map((value) => ({ value, label: t(`projects.icon.${value}`) }))}
          onChange={chooseMode}
        />
        {hasColors && (
          <PictureOptions
            label={t('projects.icon.color')}
            className="nara-project-icon-colors"
            value={color}
            options={hostProjectIconColors(settingsVersion, mode === 'letters').map((value) => ({
              value,
              label: t(colorLabelKey(value)),
              picture: (
                <span
                  className="nara-project-icon nara-project-swatch"
                  data-color={value}
                  style={
                    isProjectIconGradient(value)
                      ? { background: `linear-gradient(135deg, ${projectGradientStops(value).join(', ')})` }
                      : undefined
                  }
                />
              ),
            }))}
            onChange={chooseColor}
          />
        )}
        {mode === 'symbols' && (
          <PictureOptions
            label={t('projects.icon.symbols')}
            lang="en"
            className="nara-project-icon-options"
            value={symbol?.name ?? null}
            options={hostProjectSymbols(settingsVersion).map(({ name }) => ({
              value: name,
              label: name.replace(/\d+$/, '').replace(/([a-z])([A-Z])/g, '$1 $2'),
              picture: (
                <ProjectIcon icon={projectSymbolValue(name, color)} name={name} deviceId="" dir="" size={20} inline />
              ),
            }))}
            onChange={(name) => setChoice(projectSymbolValue(name, color))}
          />
        )}
        {mode === 'emoji' && (
          <>
            <PictureOptions
              label={t('projects.icon.emoji')}
              className="nara-project-icon-options"
              value={shown}
              options={PROJECT_EMOJIS.map((value) => ({ value, label: value, picture: value }))}
              onChange={(value) => {
                setEmoji('');
                setChoice(value);
              }}
            />
            <input
              className="nara-input"
              value={emoji}
              placeholder={t('projects.icon.customEmoji')}
              aria-label={t('projects.icon.customEmoji')}
              onChange={(e) => typeEmoji(e.target.value)}
            />
          </>
        )}
        {mode === 'letters' && (
          <input
            className="nara-input"
            value={letters}
            placeholder={t('projects.icon.lettersHint')}
            title={t('projects.icon.lettersHint')}
            aria-label={t('projects.icon.letters')}
            onChange={(e) => chooseLetters(e.target.value, color)}
          />
        )}
        {mode === 'image' && (
          <button
            type="button"
            className="nara-btn-secondary nara-project-icon-upload"
            disabled={busy !== null}
            title={t('projects.icon.imageHint')}
            onClick={() => fileRef.current?.click()}
          >
            {busy === 'image' ? <span className="nara-working-light" aria-hidden="true" /> : <ImageUp size={14} />}
            {t('projects.icon.upload')}
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          hidden
          accept="image/png,image/jpeg,image/webp"
          onChange={(e) => {
            const [file] = e.target.files ?? [];
            e.target.value = '';
            void chooseFile(file);
          }}
        />
      </fieldset>
      {error && <ProjectError {...error} />}
    </ActionModal>
  );
}

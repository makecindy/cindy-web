import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertCircle, ChevronRight, RotateCcw } from 'lucide-react';
import { useI18n } from '../i18n';
import { isRemotePluginsUnsupportedError } from '../plugins/pluginClient';
import {
  findReadmePicture,
  loadPluginDetails,
  loadPluginReadme,
  type PluginDetails,
  type PluginReadme,
} from '../plugins/pluginDetails';
import { MarkdownProse } from './MarkdownProse';
import { PluginTaskSettings } from './PluginTaskSettings';

function useLoaded<T>(load: () => Promise<T>) {
  const [state, setState] = useState<{ value?: T; failed?: boolean }>({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let isCurrent = true;
    setState({});
    load().then(
      (value) => isCurrent && setState({ value }),
      () => isCurrent && setState({ failed: true }),
    );
    return () => {
      isCurrent = false;
    };
  }, [load, attempt]);
  return { ...state, retry: () => setAttempt((count) => count + 1) };
}

export function Failed({ children, onRetry }: { children: string; onRetry: () => void }) {
  const { t } = useI18n();
  return (
    <div className="nara-plugin-error-card" role="alert">
      <div className="nara-plugin-error-row">
        <AlertCircle size={15} aria-hidden="true" />
        <span>{children}</span>
      </div>
      <button type="button" className="nara-btn-secondary nara-plugin-retry-btn" onClick={onRetry}>
        <RotateCcw size={13} aria-hidden="true" />
        <span>{t('plugins.retry')}</span>
      </button>
    </div>
  );
}

export function Fold({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [wasOpen, setWasOpen] = useState(false);
  return (
    <div className="nara-plugin-fold">
      <button
        type="button"
        className="nara-plugin-fold-head"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setWasOpen(true);
        }}
      >
        <span>{title}</span>
        {count !== undefined && <span className="nara-plugin-fold-count">{count}</span>}
        <ChevronRight size={14} aria-hidden="true" />
      </button>
      {wasOpen && <div hidden={!open}>{children}</div>}
    </div>
  );
}

function Readme({ deviceId, pluginId }: { deviceId: string; pluginId: string }) {
  const { t, locale } = useI18n();
  const { value, failed, retry } = useLoaded<PluginReadme | null>(
    useCallback(() => loadPluginReadme(deviceId, pluginId, { locale }), [deviceId, pluginId, locale]),
  );
  const findImage = useCallback((src: string) => (value ? findReadmePicture(value, src) : null), [value]);
  if (failed) return <Failed onRetry={retry}>{t('plugins.about.failed')}</Failed>;
  if (value === undefined) {
    return (
      <div className="nara-plugin-loading-row" role="status">
        <span className="nara-working-light" aria-hidden="true" />
        <span>{t('plugins.loading')}</span>
      </div>
    );
  }
  if (!value?.markdown.trim()) return <div className="nara-plugin-state-note">{t('plugins.about.empty')}</div>;
  return (
    <div className="nara-plugin-readme">
      <MarkdownProse text={value.markdown} svgPreview={false} allowPrivilegedLinks={false} findImage={findImage} />
    </div>
  );
}

export const Entries = ({ items }: { items: { title: string; description: string }[] }) => (
  <ul className="nara-plugin-facts">
    {items.map(({ title, description }, index) => (
      <li key={index}>
        <span>{title}</span>
        {description && <p>{description}</p>}
      </li>
    ))}
  </ul>
);

/** The settings for the tasks of a plugin, its introduction, its tools, and what it may do. */
export function PluginAbout({
  deviceId,
  pluginId,
  running,
  onKnown,
}: {
  deviceId: string;
  pluginId: string;
  running: boolean;
  /** Tells whether there are settings for its tasks, once the computer answered. */
  onKnown?: (hasTaskSettings: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const { value, failed, retry } = useLoaded<PluginDetails | null>(
    useCallback(
      () =>
        loadPluginDetails(deviceId, pluginId, { locale }).catch((error) => {
          if (isRemotePluginsUnsupportedError(error)) return null;
          throw error;
        }),
      [deviceId, pluginId, locale],
    ),
  );
  const known = value !== undefined;
  const hasTaskSettings = value?.hasTaskSettings === true;
  const onKnownRef = useRef(onKnown);
  onKnownRef.current = onKnown;
  useEffect(() => {
    if (known) onKnownRef.current?.(hasTaskSettings);
  }, [hasTaskSettings, known]);
  if (failed) {
    return (
      <section className="nara-settings-card">
        <Failed onRetry={retry}>{t('plugins.error.detailsFailed')}</Failed>
      </section>
    );
  }
  if (!value) return null;
  return (
    <>
      {running && hasTaskSettings && <PluginTaskSettings deviceId={deviceId} pluginId={pluginId} />}
      {(value.hasReadme || value.tools.length > 0 || value.permissions.length > 0) && (
        <section className="nara-settings-card nara-plugin-about" data-testid="nara-plugin-about">
          {value.hasReadme && (
            <Fold title={t('plugins.about')}>
              <Readme deviceId={deviceId} pluginId={pluginId} />
            </Fold>
          )}
          {value.tools.length > 0 && (
            <Fold title={t('plugins.tools')} count={value.tools.length}>
              <Entries items={value.tools.map(({ name, description }) => ({ title: name, description }))} />
            </Fold>
          )}
          {value.permissions.length > 0 && (
            <Fold title={t('plugins.permissions')} count={value.permissions.length}>
              <Entries items={value.permissions} />
            </Fold>
          )}
        </section>
      )}
    </>
  );
}

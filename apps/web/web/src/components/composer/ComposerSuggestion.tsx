import { useEffect, useRef } from 'react';
import { ArrowDownRight } from 'lucide-react';
import { useI18n } from '../../i18n';

/** What to say next, over the empty field. It stays out of the field's own value and label. */
export function ComposerSuggestion({
  text,
  touchOnly,
  onAccept,
}: {
  text: string | null;
  touchOnly: boolean;
  onAccept: () => void;
}) {
  const { t } = useI18n();
  const heardRef = useRef<string | null>(null);
  useEffect(() => {
    if (!text) return;
    return () => {
      heardRef.current = text;
    };
  }, [text]);

  return (
    // Cleared and shown again, the same suggestion is not read out twice.
    <div
      className="nara-composer-suggestion"
      aria-live={text && text === heardRef.current ? 'off' : 'polite'}
    >
      {text && (
        <>
          <span className="nara-composer-suggestion-text">{text}</span>
          <button
            type="button"
            tabIndex={-1}
            className="nara-composer-suggestion-use"
            aria-label={t('composer.useSuggestion')}
            aria-keyshortcuts="Tab"
            title={t('composer.useSuggestion')}
            onMouseDown={(event) => event.preventDefault()}
            onClick={onAccept}
          >
            {touchOnly ? <ArrowDownRight size={14} /> : 'Tab'}
          </button>
        </>
      )}
    </div>
  );
}

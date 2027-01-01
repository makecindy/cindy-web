import { useContext } from 'react';
import { Square, Volume2 } from 'lucide-react';
import { useI18n } from '../i18n';
import { ReadAloudContext } from '../voice/useReadAloud';
import { Spinner } from './Spinner';

/** The computer leaves out code, and refuses a reply that has nothing else. */
const hasWords = (text: string): boolean =>
  /[\p{L}\p{N}]/u.test(text.replace(/```[^]*?(?:```|$)/g, ''));

export function ReadAloudButton({ messageId, text }: { messageId: string; text: string }) {
  const { t } = useI18n();
  const readAloud = useContext(ReadAloudContext);
  if (!readAloud || !hasWords(text)) return null;
  const active = readAloud.messageId === messageId;
  const label = t(active ? 'readAloud.stop' : 'readAloud.start');
  return (
    <button
      type="button"
      className={`nara-msg-action-btn${active ? ' open' : ''}`}
      data-tooltip={label}
      aria-label={label}
      onClick={(event) => {
        event.stopPropagation();
        readAloud.toggle(messageId);
      }}
    >
      {!active ? (
        <Volume2 size={14} strokeWidth={2} />
      ) : readAloud.playing ? (
        <Square size={12} strokeWidth={2} fill="currentColor" />
      ) : (
        <Spinner size={14} strokeWidth={2} />
      )}
    </button>
  );
}

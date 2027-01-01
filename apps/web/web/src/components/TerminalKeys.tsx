/** Keys a touch keyboard lacks, below a terminal. */
import { useState } from 'react';
import { ClipboardPaste } from 'lucide-react';
import { useI18n } from '../i18n';
import { ARROW_KEYS } from '../remoteDesktop/extraKeys';
import type { LiveTerminal } from '../remoteTerminal/liveTerminal';
import { KeyButton } from './RemoteDesktopExtraKeys';

const ARROWS: Record<string, string> = { up: 'A', down: 'B', right: 'C', left: 'D' };

export function TerminalKeys({
  terminal,
  ready,
  ctrl,
}: {
  terminal: LiveTerminal | null;
  ready: boolean;
  ctrl: boolean;
}) {
  const { t } = useI18n();
  const [pasteDenied, setPasteDenied] = useState(false);
  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      setPasteDenied(false);
      terminal?.paste(text);
    } catch {
      setPasteDenied(true);
    }
  };
  const key = (label: string, name: string, data: string) => (
    <KeyButton
      label={name}
      disabled={!ready}
      wide={label.length > 2}
      onActivate={() => terminal?.press(data)}
    >
      {label}
    </KeyButton>
  );
  return (
    <div className="nara-rd-keys" role="toolbar" aria-label={t('remoteDesktop.extraKeys')}>
      {key('esc', 'Escape', '\x1b')}
      {key('⇥', 'Tab', '\t')}
      <KeyButton
        label="Ctrl"
        title={t('remoteDesktop.holdKey', { key: 'Ctrl' })}
        pressed={ctrl}
        disabled={!ready}
        wide
        onActivate={() => terminal?.toggleCtrl()}
      >
        Ctrl
      </KeyButton>
      {key('Ctrl+C', 'Ctrl+C', '\x03')}
      <KeyButton
        label={t(pasteDenied ? 'remoteDesktop.pasteDenied' : 'remoteDesktop.paste')}
        warn={pasteDenied}
        disabled={!ready}
        onActivate={() => void paste()}
      >
        <ClipboardPaste size={18} />
      </KeyButton>
      <div className="nara-rd-key-group" role="group">
        {ARROW_KEYS.map(({ id, label, word }) => (
          <KeyButton
            key={id}
            label={word ? t(`remoteDesktop.key.${word}`) : label}
            disabled={!ready}
            onActivate={() => terminal?.pressArrow(ARROWS[id] ?? '')}
          >
            {label}
          </KeyButton>
        ))}
      </div>
    </div>
  );
}

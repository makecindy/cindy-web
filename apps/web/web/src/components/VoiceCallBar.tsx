import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { CircleAlert, Hand, Mic, MicOff, PhoneOff, RefreshCw, SendHorizontal, X } from 'lucide-react';
import { useI18n, type MessageKey } from '../i18n';
import {
  endVoiceCall,
  finishCallUtterance,
  getCallLevel,
  getVoiceCall,
  interruptCall,
  startVoiceCall,
  stayInCall,
  subscribeVoiceCall,
  toggleCallMute,
  type VoiceCall,
} from '../voice/voiceCall';

const BARS = [0.45, 0.78, 1, 0.72, 0.42];

function statusKey(call: VoiceCall): MessageKey {
  if (call.problem) return call.problem;
  if (call.reconnecting) return 'voiceCall.status.reconnecting';
  if (call.muted && call.phase === 'listening') return 'voiceCall.status.muted';
  switch (call.phase) {
    case 'thinking':
      return 'voiceCall.status.thinking';
    case 'speaking':
      return 'voiceCall.status.speaking';
    case 'listening':
      return 'voiceCall.status.listening';
    default:
      return 'voiceCall.status.connecting';
  }
}

/** Follows how loud you or the computer are. */
function Wave({ tone }: { tone: string }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    let frame = 0;
    const draw = () => {
      ref.current?.style.setProperty('--level', getCallLevel().toFixed(2));
      frame = window.requestAnimationFrame(draw);
    };
    draw();
    return () => window.cancelAnimationFrame(frame);
  }, []);
  return (
    <span ref={ref} className={`nara-call-wave is-${tone}`} aria-hidden="true">
      {BARS.map((weight, index) => (
        <i key={index} style={{ ['--weight' as string]: weight }} />
      ))}
    </span>
  );
}

function useSeconds(since: number | null): string {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (since === null) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [since]);
  const seconds = since === null ? 0 : Math.max(0, Math.floor((now - since) / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function CallButton({
  label,
  onClick,
  className = '',
  disabled,
  pressed,
  children,
}: {
  label: string;
  onClick: () => void;
  className?: string;
  disabled?: boolean;
  pressed?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`nara-icon-btn ${className}`}
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** Stays above everything for as long as the microphone is on. */
export function VoiceCallBar({ onOpenThread }: { onOpenThread: (threadId: string) => void }) {
  const { t } = useI18n();
  const call = useSyncExternalStore(subscribeVoiceCall, getVoiceCall);
  const ended = call?.phase === 'ended';
  const clock = useSeconds(ended ? null : (call?.startedAt ?? null));
  // The account changed or signed out.
  useEffect(() => endVoiceCall, []);
  if (!call) return null;

  const { address, muted, words, leavesAt } = call;
  const status = t(statusKey(call));
  const line = leavesAt
    ? t('voiceCall.leaving', { seconds: Math.max(1, Math.ceil((leavesAt - Date.now()) / 1_000)) })
    : words && !call.reconnecting && !(muted && call.phase === 'listening')
      ? words.mine
        ? `${t('systemCard.voiceCall.you')}: ${words.text}`
        : words.text
      : status;
  return (
    <section
      className={`nara-call${ended ? ' is-ended' : ''}`}
      aria-label={t('systemCard.voiceCall.title')}
      data-voice-call-active={!ended}
    >
      {ended ? (
        <CircleAlert size={16} className="nara-call-alert" aria-hidden="true" />
      ) : (
        <Wave tone={muted && call.phase === 'listening' ? 'muted' : call.phase} />
      )}
      <button
        type="button"
        className="nara-call-info"
        title={t('voiceCall.open')}
        onClick={() => onOpenThread(address.threadId)}
      >
        <span className="nara-call-head">
          <span className="nara-call-title">{address.title}</span>
          {call.startedAt !== null && !ended && <span className="nara-call-clock">{clock}</span>}
        </span>
        <span className="nara-call-line">{line}</span>
      </button>
      <span className="nara-sr-only" role="status">
        {status}
      </span>
      {ended ? (
        <>
          <CallButton label={t('voiceCall.again')} onClick={() => startVoiceCall(address)}>
            <RefreshCw size={15} />
          </CallButton>
          <CallButton label={t('voiceCall.dismiss')} onClick={endVoiceCall}>
            <X size={15} />
          </CallButton>
        </>
      ) : (
        <>
          {leavesAt && (
            <button type="button" className="nara-call-stay" onClick={stayInCall}>
              {t('voiceCall.stay')}
            </button>
          )}
          {call.canFinish && (
            <CallButton label={t('voiceCall.finish')} onClick={finishCallUtterance}>
              <SendHorizontal size={15} />
            </CallButton>
          )}
          {call.phase === 'speaking' && (
            <CallButton label={t('voiceCall.interrupt')} onClick={interruptCall}>
              <Hand size={15} />
            </CallButton>
          )}
          <CallButton
            label={t(muted ? 'voiceCall.unmute' : 'voiceCall.mute')}
            className={muted ? 'active' : ''}
            pressed={muted}
            disabled={call.startedAt === null}
            onClick={toggleCallMute}
          >
            {muted ? <MicOff size={15} /> : <Mic size={15} />}
          </CallButton>
          <CallButton label={t('voiceCall.end')} className="nara-call-end" onClick={endVoiceCall}>
            <PhoneOff size={15} />
          </CallButton>
        </>
      )}
    </section>
  );
}

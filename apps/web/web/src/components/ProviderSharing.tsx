import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react';
import { ArrowRight, Check, CircleAlert, Monitor, Share2, X } from 'lucide-react';
import { api } from '../api';
import { useI18n, type MessageKey } from '../i18n';
import {
  ShareReceiver,
  canChooseAgain,
  readShareLink,
  type ShareComputer,
  type ShareReceiveOutcome,
} from '../providerShareReceiver';
import { useDocumentVisible } from '../useDocumentVisible';
import { OwnedProviderShares } from './OwnedProviderShares';
import { Spinner } from './Spinner';

const OUTCOME_TEXT: Readonly<Record<ShareReceiveOutcome, MessageKey>> = {
  joined: 'providerShare.joined',
  declined: 'providerShare.declined',
  invalid: 'providerShare.invalid',
  self: 'providerShare.self',
  uncertain: 'providerShare.uncertain',
  update: 'providerShare.receiverUpdate',
  offline: 'providerShare.receiverOffline',
  failed: 'providerShare.loadFailed',
};

let current: { accountScope: string; receiver: ShareReceiver } | null = null;

/** One for the signed-in account, kept while the panel is closed. */
function receiverOf(accountScope: string): ShareReceiver {
  if (current?.accountScope !== accountScope) {
    const receiver = new ShareReceiver(
      (deviceId, request) => api.receiveProviderShare(deviceId, request),
      (deviceId) => {
        if (current?.receiver === receiver) void api.getRunnerRemoteCatalogs(deviceId).catch(() => undefined);
      },
    );
    current = { accountScope, receiver };
  }
  return current!.receiver;
}

/** Give it a key per account. `computers` are the ones that can be reached now. */
export function ProviderSharing({
  accountScope,
  computers,
}: {
  accountScope: string;
  computers: readonly ShareComputer[];
}) {
  const { t } = useI18n();
  const [receiver] = useState(() => receiverOf(accountScope));
  const view = useSyncExternalStore(receiver.subscribe, receiver.getView);
  const visible = useDocumentVisible();
  const [text, setText] = useState('');
  const [problem, setProblem] = useState<MessageKey | null>(null);
  const sectionRef = useRef<HTMLElement>(null);

  useEffect(() => receiver.setActive(visible), [receiver, visible]);
  useEffect(() => () => receiver.leave(), [receiver]);
  // The control that led here is gone, and the focus must not fall out of the panel with it.
  useEffect(() => {
    if (view.kind !== 'idle' && document.activeElement === document.body) sectionRef.current?.focus();
  }, [view.kind]);
  const close = () => {
    sectionRef.current?.focus();
    receiver.close();
  };

  /** The only computer needs no choice, unless the user chose another one before. */
  const choose = (chosen?: ShareComputer) => {
    const [only, ...others] = computers;
    if (only && others.length === 0 && (!chosen || chosen.deviceId === only.deviceId)) void receiver.read(only);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (computers.length === 0) setProblem('providerShare.receiverOffline');
    else if (!receiver.start(text)) setProblem('providerShare.invalid');
    else {
      setText('');
      setProblem(null);
      choose();
    }
  };

  const computer = 'computer' in view ? view.computer : null;
  const reachable = computers.find((item) => item.deviceId === computer?.deviceId);
  const device = reachable?.name ?? computer?.name ?? '';
  const closeButton = (
    <button
      type="button"
      className="nara-icon-btn"
      title={t('overlay.close')}
      aria-label={t('overlay.close')}
      onClick={close}
    >
      <X size={15} />
    </button>
  );

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      className="nara-settings-card nara-share"
      aria-label={t('providerShare.title')}
      data-testid="nara-provider-sharing"
    >
      <div className="nara-settings-card-head nara-mcp-device-head">
        <Share2 size={13} aria-hidden="true" />
        <span>{t('providerShare.title')}</span>
      </div>
      {view.kind === 'idle' && (
        <form className="nara-mcp-add" onSubmit={submit}>
          <input
            className="nara-input nara-mcp-input"
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
            placeholder={t('providerShare.paste')}
            aria-label={t('providerShare.paste')}
            aria-invalid={problem === 'providerShare.invalid'}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setProblem(null);
            }}
            onPaste={(event) => {
              // The field would drop the line breaks that end a link in the middle of a message.
              const link = readShareLink(event.clipboardData.getData('text'));
              if (!link) return;
              event.preventDefault();
              setText(link);
              setProblem(null);
            }}
          />
          <button
            type="submit"
            className="nara-icon-btn"
            title={t('providerShare.open')}
            aria-label={t('providerShare.open')}
            disabled={!text.trim()}
          >
            <ArrowRight size={15} />
          </button>
        </form>
      )}
      {view.kind === 'idle' && problem && (
        <div className="nara-mcp-error" role="alert">
          {t(problem)}
        </div>
      )}
      {view.kind === 'choose' && (
        <div className="nara-share-step">
          <div className="nara-share-line">
            <p>{t(computers.length > 0 ? 'providerShare.choose' : 'providerShare.receiverOffline')}</p>
            {closeButton}
          </div>
          <div className="nara-share-computers">
            {computers.map((item) => (
              <button
                key={item.deviceId}
                type="button"
                className="nara-btn-secondary"
                onClick={() => void receiver.read(item)}
              >
                <Monitor size={13} aria-hidden="true" />
                <span>{item.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {(view.kind === 'offer' || view.kind === 'accepting') && (
        <div className="nara-share-step">
          <p className="nara-share-title">{t('providerShare.offer', { ...view.offer })}</p>
          <p>{t('providerShare.offerBody', { device })}</p>
          {view.kind === 'offer' && (view.problem || !reachable) && (
            <p className="nara-share-problem" role="alert">
              {t(
                reachable && view.problem === 'notAccepted'
                  ? 'providerShare.notAccepted'
                  : 'providerShare.receiverOffline',
              )}
            </p>
          )}
          <div className="nara-share-actions">
            <button
              type="button"
              className="nara-btn-secondary"
              disabled={view.kind === 'accepting'}
              onClick={close}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              className="nara-btn-primary"
              disabled={view.kind === 'accepting' || !reachable}
              aria-busy={view.kind === 'accepting'}
              onClick={() => void receiver.accept()}
            >
              {view.kind === 'accepting' && <Spinner size={12} />}
              {t('providerShare.accept')}
            </button>
          </div>
        </div>
      )}
      <div role="status">
        {view.kind === 'reading' && (
          <div className="nara-mcp-note">
            <span className="nara-mcp-busy-dot" />
            <span>{t('providerShare.reading')}</span>
          </div>
        )}
        {(view.kind === 'pending' || view.kind === 'checking') && (
          <div className="nara-share-step nara-share-line">
            <span className="nara-mcp-busy-dot" />
            <p>
              {view.kind === 'pending'
                ? t('providerShare.pending', { code: view.code })
                : t('providerShare.checking', { device })}
            </p>
            {closeButton}
          </div>
        )}
        {view.kind === 'done' && (
          <div className="nara-share-step nara-share-line">
            {view.outcome === 'joined' ? (
              <Check size={14} aria-hidden="true" />
            ) : (
              <CircleAlert size={14} aria-hidden="true" />
            )}
            <p>{t(OUTCOME_TEXT[view.outcome], { device })}</p>
            {canChooseAgain(view.outcome) && (
              <button
                type="button"
                className="nara-btn-secondary"
                onClick={() => {
                  receiver.chooseAgain();
                  choose(view.computer);
                }}
              >
                {t('newThread.retry')}
              </button>
            )}
            {closeButton}
          </div>
        )}
      </div>
      {computers.map((item) => (
        <OwnedProviderShares key={item.deviceId} accountScope={accountScope} computer={item} />
      ))}
    </section>
  );
}

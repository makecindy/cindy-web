import { useContext } from 'react';
import { Reply, X } from 'lucide-react';
import { setDraftQuote, useDraftQuote } from '../draftQuote';
import { useI18n } from '../i18n';
import { MessageToolsContext } from '../messageTools/messageTools';
import type { ChatReplyQuote } from '../replyQuote';

const authorOf = (quote: ChatReplyQuote, buddyName: string | undefined, you: string) =>
  quote.role === 'user' ? you : buddyName;

/** The message a sent message answers; a click leads there. */
export function ReplyQuoteBlock({ quote }: { quote: ChatReplyQuote }) {
  const { t } = useI18n();
  const { buddyName, onOpenMessage } = useContext(MessageToolsContext);
  return (
    <button
      type="button"
      className="nara-bg-quote-block nara-reply-quote"
      onClick={() => onOpenMessage?.(quote.clientId)}
    >
      <span className="nara-bg-quote-author">
        {authorOf(quote, buddyName, t('systemCard.voiceCall.you'))}
      </span>
      <span className="nara-bg-quote-preview">{quote.excerpt || '…'}</span>
    </button>
  );
}

export function ComposerReplyQuote({
  scope,
  threadId,
  buddyName,
}: {
  scope: string;
  threadId: string;
  buddyName: string;
}) {
  const { t } = useI18n();
  const quote = useDraftQuote(scope, threadId);
  if (!quote) return null;
  return (
    <div className="nara-bg-composer-quote is-snippet">
      <Reply size={13} aria-hidden="true" />
      <span className="nara-bg-composer-quote-author">
        {authorOf(quote, buddyName, t('systemCard.voiceCall.you'))}
      </span>
      <span className="nara-bg-composer-quote-text">{quote.excerpt}</span>
      <button
        type="button"
        className="nara-icon-btn nara-bg-composer-quote-close"
        onClick={() => setDraftQuote(scope, threadId, null)}
        aria-label={t('botGroup.quote.remove')}
        title={t('botGroup.quote.remove')}
      >
        <X size={13} />
      </button>
    </div>
  );
}

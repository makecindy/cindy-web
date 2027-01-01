// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { parseThreadUpsertInput } from '../../worker/draftSchema';
import { getDraftQuote, setDraftQuote } from './draftQuote';
import { ThreadDraftSyncStore } from './draftSync';
import { buildThreadDraftWirePayload } from './draftCloudTicket';
import { deserializeStashedDrafts, sanitizeThreadDraft, serializeStashedDrafts } from './draftSyncModel';
import { normalizeQueuedInputItems } from './inputProjection';
import { NO_MESSAGE_TOOLS, resolveMessageToolActions } from './messageTools/messageTools';
import { buildQueuedMessagePayload } from './net/runtime/helpers';
import { failedTimelineRow, listOutbox, putOutboxEntry, type OutboxEntry } from './outbox';
import { createPendingSend } from './pendingSends';
import { readContentQuote, replyQuoteOf } from './replyQuote';
import { buildTranscriptItems } from './transcriptModel';

const quote = replyQuoteOf('m-1', 'assistant', 'All  suites\n\nare green.');
const SCOPE = 'cache::scope';

describe('answering one message of a buddy chat', () => {
  beforeEach(() => window.localStorage.clear());

  it('sends the quote where the computer looks for it, and only then changes the stored text', () => {
    const payload = buildQueuedMessagePayload({ text: 'Promote it', replyQuote: quote });
    expect(quote.excerpt).toBe('All suites are green.');
    expect(JSON.parse(payload.persistedContent)).toMatchObject({ text: 'Promote it', replyQuote: quote });
    expect(payload.chatMessage.replyQuote).toEqual(quote);
    expect(buildQueuedMessagePayload({ text: 'Promote it' }).persistedContent).toBe('Promote it');
    // What the computer returns while the message waits there.
    expect(normalizeQueuedInputItems([payload])[0]).toMatchObject({ text: 'Promote it', replyQuote: quote });
  });

  it('shows the quote above the message, while it is sent and after it failed', () => {
    const entry: OutboxEntry = {
      clientId: 'c-1',
      state: 'failed',
      createdAt: 1,
      text: 'Promote it',
      attachments: [],
      deviceId: 'dev',
      reason: 'offline',
      replyQuote: quote,
    };
    const { persistedContent } = buildQueuedMessagePayload({ text: 'Promote it', replyQuote: quote });
    expect(buildTranscriptItems([{ id: '1', role: 'user', content: persistedContent }])[0]).toMatchObject({
      text: 'Promote it',
      replyQuote: quote,
    });
    expect(createPendingSend({ ...entry, mode: 'send' })?.userItem).toMatchObject({ replyQuote: quote });
    expect(failedTimelineRow(entry).item).toMatchObject({ text: 'Promote it', replyQuote: quote });
  });

  it('keeps the quote with a message that waits for its computer, and drops one it cannot read', () => {
    const entry: OutboxEntry = {
      clientId: 'c-1',
      state: 'waiting',
      createdAt: 1,
      text: 'Promote it',
      attachments: [],
      deviceId: 'dev',
      reason: '',
      replyQuote: quote,
    };
    putOutboxEntry(SCOPE, 't-1', entry);
    const afterReload = (from: string, to: string) => {
      const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!);
      const key = keys.find((name) => localStorage.getItem(name)!.includes('c-1'))!;
      localStorage.setItem(key, localStorage.getItem(key)!.replace(from, to));
      return listOutbox(SCOPE, 't-1')[0]!;
    };
    expect(afterReload('Promote it', 'Promote now')).toMatchObject({ text: 'Promote now', replyQuote: quote });
    expect(afterReload('"assistant"', '"system"').replyQuote).toBeUndefined();
    expect(readContentQuote('{"replyQuote"')).toBeNull();
  });

  it('keeps the quote of a draft per chat and account, also of a draft put aside', () => {
    setDraftQuote(SCOPE, 't-1', quote);
    expect(getDraftQuote(SCOPE, 't-1')).toEqual(quote);
    expect(getDraftQuote(SCOPE, 't-2')).toBeNull();
    expect(getDraftQuote('cache::other', 't-1')).toBeNull();

    const stashedDrafts = serializeStashedDrafts([
      { id: 's-1', text: '', attachments: [], createdAt: 1, replyQuote: quote },
    ]);
    const synced = parseThreadUpsertInput({ text: '', attachments: [], stashedDrafts }, 't-1', 'tab', 1);
    const back = sanitizeThreadDraft({ ...synced!, attachments: [] })!;
    expect(deserializeStashedDrafts(back.stashedDrafts)[0]!.replyQuote).toEqual(quote);
  });

  it('moves the quote with the text of the draft between devices', () => {
    const [here, there] = ['here', 'there'].map(
      (tabId) => new ThreadDraftSyncStore({ tabId, channelName: tabId, now: () => 1_000 }),
    ) as [ThreadDraftSyncStore, ThreadDraftSyncStore];
    // Two devices do not share storage, so each has an account scope of its own here.
    const toThere = here.updateDraft('here', 't-1', { text: 'Promote it', replyQuote: quote });
    const wire = parseThreadUpsertInput(
      buildThreadDraftWirePayload({ threadId: 't-1', draft: toThere, baseServerSeq: 0 } as never),
      't-1',
      'here',
      1_000,
    );
    expect(there.applyCloudDraft('there', 't-1', wire, { serverSeq: 1 })).toMatchObject({
      text: 'Promote it',
      replyQuote: quote,
    });

    // Typing on keeps it; sending there removes it here too, so the next message is no answer.
    expect(there.updateDraft('there', 't-1', { text: 'Promote it now' }).replyQuote).toEqual(quote);
    const changed = vi.fn();
    here.subscribeReplyQuote('here', 't-1', changed);
    const sent = there.updateDraft('there', 't-1', { text: '', replyQuote: null });
    here.applyCloudDraft('here', 't-1', sent, { serverSeq: 2 });
    expect(changed).toHaveBeenCalled();
    expect(here.getDraft('here', 't-1').replyQuote ?? null).toBeNull();
  });

  it('offers the answer for own and buddy messages, instead of quoting the text into the draft', () => {
    const onReply = vi.fn();
    const tools = { ...NO_MESSAGE_TOOLS, canQuote: true };
    const subject = { clientId: 'm-1', author: 'agent' as const, text: 'Hi' };
    expect(Object.keys(resolveMessageToolActions(tools, subject))).toEqual(['quote']);
    expect(Object.keys(resolveMessageToolActions({ ...tools, onReply }, subject))).toEqual(['reply']);
    resolveMessageToolActions({ ...tools, onReply }, subject).reply!();
    expect(onReply).toHaveBeenCalledWith(subject);
    for (const other of [
      { ...subject, clientId: undefined },
      { ...subject, author: 'other-user' as const },
      { ...subject, text: ' ' },
    ]) {
      expect(resolveMessageToolActions({ ...tools, onReply }, other).reply).toBeUndefined();
    }
  });
});

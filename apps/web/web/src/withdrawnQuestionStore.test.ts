import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  askUserDraftStore,
  clearThreadInteractionDrafts,
  interactionSubmissionStore,
} from './interactionQuestionModel';
import type { InteractionQuestion } from './types';
import { withdrawnQuestionStore } from './withdrawnQuestionStore';

const THREAD = 'dev-1::s-1';

function draft(
  requestId: string,
  questions: InteractionQuestion[],
  values: { picked?: Record<string, string[]>; typed?: Record<string, string>; skipped?: string[] },
  options: { threadId?: string; persistId?: string } = {},
) {
  askUserDraftStore.set(
    options.threadId ?? THREAD,
    requestId,
    {
      currentIndex: 0,
      selectedOptions: values.picked ?? {},
      customTexts: values.typed ?? {},
      skippedKeys: values.skipped ?? [],
    },
    {
      request: { requestId, kind: 'ask_user_question', delivery: 'async', questions },
      ...(options.persistId ? { persistId: options.persistId } : {}),
    },
  );
}

function withdrawnRow(requestId: string, withdrawalReason: string, clientId = `row-${requestId}`) {
  return {
    role: 'ask_user',
    clientId,
    content: JSON.stringify({ requestId, status: 'cancelled', withdrawalReason }),
  };
}

describe('withdrawnQuestionStore', () => {
  beforeEach(() => {
    askUserDraftStore.clear();
    withdrawnQuestionStore.clear();
  });
  afterEach(() => {
    askUserDraftStore.clear();
    withdrawnQuestionStore.clear();
  });

  it('keeps picked and typed text across every question', () => {
    draft(
      'r-1',
      [{ id: 'a', question: 'Formats?', multiSelect: true }, { id: 'b', question: 'Who?' }, { id: 'c', question: 'When?' }],
      { picked: { a: ['CSV', 'PDF'] }, typed: { a: 'and JSON', b: 'Finance' } },
      { persistId: 'row-1' },
    );

    expect(withdrawnQuestionStore.retain(THREAD, 'r-1', 'Found it')).toBe(true);

    expect(withdrawnQuestionStore.getTexts(THREAD, 'r-1')).toEqual({
      a: 'CSV\nPDF\nand JSON',
      b: 'Finance',
    });
    expect(withdrawnQuestionStore.list(THREAD)).toMatchObject([
      { persistId: 'row-1', request: { requestId: 'r-1', withdrawalReason: 'Found it' } },
    ]);
  });

  it('keeps nothing and cleans askUserDraftStore when the user wrote nothing or only skipped', () => {
    draft('r-1', [{ id: 'a', question: 'A?' }], { typed: { a: '   ' } }, { persistId: 'row-1' });
    draft('r-2', [{ id: 'b', question: 'B?' }], { skipped: ['b'] }, { persistId: 'row-2' });

    expect(withdrawnQuestionStore.retain(THREAD, 'r-1', 'x')).toBe(false);
    expect(withdrawnQuestionStore.retain(THREAD, 'r-2', 'x')).toBe(false);
    expect(withdrawnQuestionStore.retain(THREAD, 'unknown', 'x')).toBe(false);
    expect(withdrawnQuestionStore.hasAny()).toBe(false);
    expect(askUserDraftStore.get(THREAD, 'r-1')).toBeNull();
    expect(askUserDraftStore.getSource(THREAD, 'r-1')).toBeNull();
    expect(askUserDraftStore.get(THREAD, 'r-2')).toBeNull();
    expect(askUserDraftStore.getSource(THREAD, 'r-2')).toBeNull();
  });

  it('finds the task on the same computer when the notice names only the question', () => {
    draft('r-1', [{ id: 'a', question: 'A?' }], { typed: { a: 'yes' } });

    expect(withdrawnQuestionStore.retainDismissed('dev-2', null, 'r-1', 'x')).toBe(false);
    expect(withdrawnQuestionStore.retainDismissed('dev-1', null, 'r-1', 'x')).toBe(true);
    expect(withdrawnQuestionStore.list(THREAD)).toHaveLength(1);
  });

  it('recovers a withdrawal missed while offline from the task history', () => {
    draft('r-1', [{ id: 'a', question: 'A?' }], { typed: { a: 'yes' } });
    draft('r-2', [{ id: 'b', question: 'B?' }], { typed: { b: 'no' } });

    withdrawnQuestionStore.syncFromMessages(THREAD, [
      withdrawnRow('r-1', 'Already verified'),
      { role: 'ask_user', content: { requestId: 'r-2', status: 'answered', answers: { b: 'other' } } },
    ]);

    expect(withdrawnQuestionStore.list(THREAD)).toMatchObject([
      { persistId: 'row-r-1', request: { requestId: 'r-1', withdrawalReason: 'Already verified' } },
    ]);
  });

  it('completes a kept question from history without replacing the edited text', () => {
    draft('r-1', [{ id: 'a', question: 'A?' }], { typed: { a: 'yes' } });
    withdrawnQuestionStore.retain(THREAD, 'r-1', '');
    withdrawnQuestionStore.setText(THREAD, 'r-1', 'a', 'yes, edited');

    withdrawnQuestionStore.syncFromMessages(THREAD, [withdrawnRow('r-1', 'Reason')]);

    expect(withdrawnQuestionStore.list(THREAD)).toMatchObject([
      { persistId: 'row-r-1', request: { withdrawalReason: 'Reason' } },
    ]);
    expect(withdrawnQuestionStore.getTexts(THREAD, 'r-1')).toEqual({ a: 'yes, edited' });
  });

  it('stays gone after it is discarded, even when history still lists it', () => {
    draft('r-1', [{ id: 'a', question: 'A?' }], { typed: { a: 'yes' } });
    withdrawnQuestionStore.retain(THREAD, 'r-1', 'x');
    withdrawnQuestionStore.release(THREAD, 'r-1');

    withdrawnQuestionStore.syncFromMessages(THREAD, [withdrawnRow('r-1', 'x')]);

    expect(withdrawnQuestionStore.hasAny()).toBe(false);
  });

  it('cleans terminal non-withdrawn ask_user rows while preserving pending or statusless rows', () => {
    draft('r-expired', [{ id: 'a', question: 'A?' }], { typed: { a: 'yes' } }, { persistId: 'row-exp' });
    draft('r-cancelled', [{ id: 'b', question: 'B?' }], { typed: { b: 'yes' } }, { persistId: 'row-can' });
    draft('r-pending', [{ id: 'c', question: 'C?' }], { typed: { c: 'still editing' } }, { persistId: 'row-pen' });
    draft('r-no-status', [{ id: 'd', question: 'D?' }], { typed: { d: 'still editing' } }, { persistId: 'row-none' });

    withdrawnQuestionStore.syncFromMessages(THREAD, [
      { role: 'ask_user', clientId: 'row-exp', content: { requestId: 'r-expired', status: 'expired' } },
      { role: 'ask_user', clientId: 'row-can', content: { requestId: 'r-cancelled', status: 'cancelled' } },
      { role: 'ask_user', clientId: 'row-pen', content: { requestId: 'r-pending', status: 'pending' } },
      { role: 'ask_user', clientId: 'row-none', content: { requestId: 'r-no-status' } },
    ]);

    expect(askUserDraftStore.get(THREAD, 'r-expired')).toBeNull();
    expect(askUserDraftStore.getSource(THREAD, 'r-expired')).toBeNull();
    expect(askUserDraftStore.get(THREAD, 'r-cancelled')).toBeNull();
    expect(askUserDraftStore.getSource(THREAD, 'r-cancelled')).toBeNull();
    expect(askUserDraftStore.get(THREAD, 'r-pending')?.customTexts).toEqual({ c: 'still editing' });
    expect(askUserDraftStore.get(THREAD, 'r-no-status')?.customTexts).toEqual({ d: 'still editing' });
    expect(withdrawnQuestionStore.hasAny()).toBe(false);
  });

  it('defers destructive cancelled cleanup while the interaction is still pending so dismissal can still retain it', () => {
    draft('r-race', [{ id: 'a', question: 'A?' }], { typed: { a: 'keep me' } }, { persistId: 'row-race' });
    const pending = [
      {
        persistId: 'row-race',
        request: {
          requestId: 'r-race',
          kind: 'ask_user_question',
          questions: [{ id: 'a', question: 'A?' }],
        },
      },
    ];

    withdrawnQuestionStore.syncFromMessages(
      THREAD,
      [{ role: 'ask_user', clientId: 'row-race', content: { requestId: 'r-race', status: 'cancelled' } }],
      { pending },
    );
    expect(askUserDraftStore.get(THREAD, 'r-race')?.customTexts).toEqual({ a: 'keep me' });
    expect(withdrawnQuestionStore.retainDismissed('dev-1', THREAD, 'r-race', '')).toBe(true);
    expect(withdrawnQuestionStore.getTexts(THREAD, 'r-race')).toEqual({ a: 'keep me' });
  });

  it('releases all withdrawn entries and keys for a removed device without affecting other devices', () => {
    const listener = vi.fn();
    const unsubscribe = withdrawnQuestionStore.subscribe(listener);
    draft('r-1', [{ id: 'a', question: 'A?' }], { typed: { a: 'one' } }, { threadId: 'dev-1::s-1' });
    draft('r-2', [{ id: 'a', question: 'A?' }], { typed: { a: 'two' } }, { threadId: 'dev-1::s-2' });
    draft('r-1', [{ id: 'a', question: 'A?' }], { typed: { a: 'other' } }, { threadId: 'dev-2::s-1' });
    withdrawnQuestionStore.retain('dev-1::s-1', 'r-1', 'x');
    withdrawnQuestionStore.retain('dev-1::s-2', 'r-2', 'x');
    withdrawnQuestionStore.retain('dev-2::s-1', 'r-1', 'x');
    listener.mockClear();

    withdrawnQuestionStore.releaseDevice('dev-1');

    expect(listener).toHaveBeenCalledTimes(1);
    expect(withdrawnQuestionStore.list('dev-1::s-1')).toEqual([]);
    expect(withdrawnQuestionStore.list('dev-1::s-2')).toEqual([]);
    expect(withdrawnQuestionStore.getTexts('dev-1::s-1', 'r-1')).toEqual({});
    expect(withdrawnQuestionStore.isWithdrawn('dev-1::s-1', 'r-1')).toBe(false);
    expect(withdrawnQuestionStore.hasAny()).toBe(true);
    expect(withdrawnQuestionStore.getTexts('dev-2::s-1', 'r-1')).toEqual({ a: 'other' });

    withdrawnQuestionStore.releaseDevice('dev-2');
    expect(withdrawnQuestionStore.hasAny()).toBe(false);
    unsubscribe();
  });

  it('preserves identifier boundaries between threads and submission namespaces', () => {
    const parentThread = 'dev-1::s';
    const childThread = 'dev-1::s::child';
    draft('r-1', [{ id: 'a', question: 'A?' }], { typed: { a: 'parent' } }, { threadId: parentThread });
    draft('r-1', [{ id: 'a', question: 'A?' }], { typed: { a: 'child' } }, { threadId: childThread });
    withdrawnQuestionStore.retain(parentThread, 'r-1', 'x');
    withdrawnQuestionStore.retain(childThread, 'r-1', 'x');
    draft('r-2', [{ id: 'a', question: 'A?' }], { typed: { a: 'live-parent' } }, { threadId: parentThread });
    draft('r-2', [{ id: 'a', question: 'A?' }], { typed: { a: 'live-child' } }, { threadId: childThread });

    clearThreadInteractionDrafts(parentThread);
    withdrawnQuestionStore.releaseThread(parentThread);

    expect(askUserDraftStore.get(parentThread, 'r-2')).toBeNull();
    expect(withdrawnQuestionStore.list(parentThread)).toEqual([]);
    expect(askUserDraftStore.get(childThread, 'r-2')?.customTexts).toEqual({ a: 'live-child' });
    expect(withdrawnQuestionStore.getTexts(childThread, 'r-1')).toEqual({ a: 'child' });
    expect(
      interactionSubmissionStore.makeKey(parentThread, 'withdrawn::q-1', 'interaction'),
    ).not.toBe(interactionSubmissionStore.makeKey(parentThread, 'q-1', 'withdrawn'));
  });

  it('separates tasks and forgets everything on an account switch', () => {
    const listener = vi.fn();
    const unsubscribe = withdrawnQuestionStore.subscribe(listener);
    draft('r-1', [{ id: 'a', question: 'A?' }], { typed: { a: 'one' } });
    draft('r-1', [{ id: 'a', question: 'A?' }], { typed: { a: 'two' } }, { threadId: 'dev-1::s-2' });
    withdrawnQuestionStore.retain(THREAD, 'r-1', 'x');
    withdrawnQuestionStore.retain('dev-1::s-2', 'r-1', 'x');
    withdrawnQuestionStore.releaseThread(THREAD);
    expect(withdrawnQuestionStore.list(THREAD)).toHaveLength(0);
    expect(withdrawnQuestionStore.getTexts('dev-1::s-2', 'r-1')).toEqual({ a: 'two' });

    withdrawnQuestionStore.clear();

    expect(withdrawnQuestionStore.hasAny()).toBe(false);
    expect(withdrawnQuestionStore.getTexts('dev-1::s-2', 'r-1')).toEqual({});
    expect(listener).toHaveBeenCalledTimes(4);
    unsubscribe();
  });
});

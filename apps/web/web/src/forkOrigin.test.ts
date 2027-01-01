import { describe, expect, it } from 'vitest';
import { forkOriginOf, splitAtFork } from './forkOrigin';
import type { RawMessage } from './types';

const FORKED_AT = Date.parse('2026-07-01T10:00:00.000Z');
const session = {
  parentSessionId: 'parent',
  forkedAtMessageId: 'reply-1',
  createdAt: '2026-07-01T10:00:00.000Z',
  source: 'desktop',
};

describe('forkOriginOf', () => {
  it('reads where a fork came from', () => {
    expect(forkOriginOf(session)).toEqual({ sessionId: 'parent', messageClientId: 'reply-1', createdAt: FORKED_AT });
  });

  it('ignores other tasks that have a parent', () => {
    expect(forkOriginOf({ ...session, forkedAtMessageId: null, source: 'review' })).toBeUndefined();
    expect(forkOriginOf({ ...session, forkedAtMessageId: undefined, orcaRole: 'worker' })).toBeUndefined();
    expect(forkOriginOf({ ...session, source: 'side-chat' })).toBeUndefined();
  });

  it('ignores a fork whose original no longer exists', () => {
    expect(forkOriginOf({ ...session, parentSessionId: null })).toBeUndefined();
  });
});

describe('splitAtFork', () => {
  const message = (id: string, offset?: number): RawMessage => ({
    id,
    role: 'user',
    content: id,
    ...(offset === undefined ? {} : { createdAt: FORKED_AT + offset }),
  });
  const ids = (messages: RawMessage[]) => {
    const split = splitAtFork(messages, FORKED_AT);
    return split && [split.copied.map((m) => m.id), split.own.map((m) => m.id)];
  };

  it('separates the copied messages from the ones written in the fork', () => {
    expect(ids([message('a', -20), message('undated'), message('b', -1), message('c', 0), message('d', 5)])).toEqual([
      ['a', 'undated', 'b'],
      ['c', 'd'],
    ]);
  });

  it('has no place for the fork until a copied message is loaded', () => {
    expect(ids([message('c', 0), message('d', 5)])).toBeNull();
    expect(ids([])).toBeNull();
  });
});

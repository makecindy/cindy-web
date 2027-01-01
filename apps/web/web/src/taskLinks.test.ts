import { describe, expect, it } from 'vitest';
import { sharedTaskHostPeer } from '@cindy/device-link';
import { normalizeInputProjection } from './inputProjection';
import { parseSessionDeepLink } from './messageLinks';
import { findTaskDevice, qualifyTaskLinks, readTaskLinks, taskLinkText } from './taskLinks';
import { buildMessageShareUrl, buildThreadShareUrl } from './threadContextMenuModel';

const origin = 'https://web.example';
const thread = { id: 'dev-2::s-2', status: 'active' as const };
const context = {
  origin,
  deviceOf: (sessionId: string) => (sessionId === 's-listed' ? 'dev-3' : undefined),
  targetDeviceId: 'dev-1',
};

describe('links to tasks in a message', () => {
  it('reads what "copy link" gives, for a task, a message and a companion', () => {
    const text = [
      buildThreadShareUrl(thread, origin),
      buildMessageShareUrl(thread, 'm 1', origin),
      buildMessageShareUrl(thread, 'm-2', origin, 'dev-2::bot-1'),
    ].join(', ');
    expect(readTaskLinks(text, context)).toMatchObject([
      { sessionId: 's-2', deviceId: 'dev-2', messageClientId: null },
      { sessionId: 's-2', deviceId: 'dev-2', messageClientId: 'm 1' },
      { sessionId: 's-2', deviceId: 'dev-2', messageClientId: 'm-2' },
    ]);
  });

  it('reads the link of an archived task and of a computer whose name needs escaping', () => {
    const urls = [
      buildMessageShareUrl({ id: 'dev-2::s-2', status: 'archived' }, 'm-1', origin),
      buildThreadShareUrl({ id: 'dev:2 a::s-2', status: 'active' }, origin),
    ];
    for (const url of urls) expect(readTaskLinks(url, context), url).toHaveLength(1);
  });

  it('finds the computer of a link that names none', () => {
    const text = 'cindy://session/s-listed?message=a cindy://session/s-new?message=b';
    expect(readTaskLinks(text, context).map(({ deviceId }) => deviceId)).toEqual(['dev-3', 'dev-1']);
  });

  it('does not guess between two other computers that have the same task', () => {
    const threads = ['dev-1', 'dev-2'].map((executorId) => ({ sessionId: 's', executorId }));
    expect(findTaskDevice(threads, 's', 'dev-2')).toBe('dev-2');
    expect(findTaskDevice(threads, 's', 'dev-3')).toBeUndefined();
    expect(findTaskDevice(threads.slice(1), 's', 'dev-3')).toBe('dev-2');
  });

  it('reads every form the conversation shows as a link, and sends it in the one computers read', () => {
    const text = 'cindy://session/task.v2?message=m6 cindy://session/s7/?device=pc&message=m cindy://session/s8?device=local';
    expect(readTaskLinks(text, context).map(({ sessionId, deviceId }) => [sessionId, deviceId])).toEqual([
      ['task.v2', 'dev-1'],
      ['s7', 'pc'],
      ['s8', 'dev-1'],
    ]);
    expect(qualifyTaskLinks(text, context)).toBe(
      'cindy://session/task%2Ev2?message=m6 cindy://session/s7?message=m&device=pc cindy://session/s8',
    );
    const inside = 'https://x.example/go?next=cindy://session/s-listed?message=m';
    expect(qualifyTaskLinks(inside, context)).toBe(inside);
  });

  it('ignores other sites, other pages of this one, and repeats', () => {
    const text = [
      'https://other.example/threads/dev-2/s-2',
      `${origin}.evil.example/threads/dev-2/s-2`,
      `${origin}/settings/general`,
      'https://x.example/go?next=(cindy://session/s-listed?message=m)',
      `${origin}/settings/general?next=(cindy://session/s-listed?message=m)`,
      '`cindy://session/s-listed?message=m`',
      '```\ncindy://session/s-listed?message=m\n```',
      '````md\n```\nx\n```\ncindy://session/s-listed?message=m\n````',
      '``a ` cindy://session/s-listed?message=m``',
      `${origin}/threads/dev-2/task(2)#msg=m-1`,
      'notcindy://session/s?message=m&device=dev-2',
      'cindy://session/s-listed/details',
      `${origin}/threads/archived`,
      `${origin}/threads/dev-2/s-2?worker=w-1`,
      `${origin}/threads/dev-2/s-2?tab=terminal`,
      `${origin}/threads/dev-2/s-2#details`,
      `${origin}/threads/dev-2/s-2/details#msg=m-1`,
    ].join(' ');
    expect(taskLinkText(text, origin)).toBe('');
    expect(qualifyTaskLinks(text, context)).toBe(text);
    expect(readTaskLinks('cindy://session/a cindy://session/a?device=dev-1', context)).toHaveLength(1);
    expect(readTaskLinks('`code` (https://x.example/a),cindy://session/a', context)).toHaveLength(1);
    expect(readTaskLinks('https://x.example/a,cindy://session/a', context)).toHaveLength(1);
  });

  it.each([
    ['~~~text\ncindy://session/s-listed?message=m\n~~~', 0],
    ['See\n~~~~\n~~~\ncindy://session/s-listed?message=m', 0],
    ['~~~\nx\n~~~\ncindy://session/a', 1],
    ['```\n~~~\n```\ncindy://session/a', 1],
    ['~~~\n```\n~~~\ncindy://session/a', 1],
    ['about ~~~ cindy://session/a', 1],
  ])('leaves code between tildes alone: %j', (text, count) => {
    expect(readTaskLinks(text, context)).toHaveLength(count);
    if (count === 0) expect(qualifyTaskLinks(text, context)).toBe(text);
  });

  it('keeps the same task on two computers apart', () => {
    const text = 'cindy://session/s?message=m&device=dev-2 cindy://session/s?message=m&device=dev-3';
    expect(readTaskLinks(text, context).map(({ deviceId }) => deviceId)).toEqual(['dev-2', 'dev-3']);
  });

  it('ends a link where the sentence goes on without a space', () => {
    const url = buildMessageShareUrl(thread, 'm-1', origin);
    expect(qualifyTaskLinks(`看${url}，请看这里`, context)).toBe(
      '看cindy://session/s-2?message=m-1&device=dev-2，请看这里',
    );
    expect(qualifyTaskLinks(`${url},${buildThreadShareUrl(thread, origin)}`, context)).toBe(
      'cindy://session/s-2?message=m-1&device=dev-2,cindy://session/s-2?device=dev-2',
    );
  });

  it('writes links the way a computer reads them, and leaves the rest of the text alone', () => {
    const text = `See (${buildMessageShareUrl(thread, "it's(1)*.", origin)}). Then cindy://session/s-listed, cindy://session/s-new and https://x.example/a.`;
    const sent = qualifyTaskLinks(text, context);
    expect(sent).toBe(
      'See (cindy://session/s-2?message=it%27s%281%29%2A%2E&device=dev-2). Then cindy://session/s-listed?device=dev-3, cindy://session/s-new and https://x.example/a.',
    );
    expect(parseSessionDeepLink(sent.slice(5, sent.indexOf(')')))).toEqual({
      sessionId: 's-2',
      messageClientId: "it's(1)*.",
      deviceId: 'dev-2',
    });
    expect(qualifyTaskLinks(sent, context)).toBe(sent);
  });

  it('leaves a link to a shared task as it is, which no computer could find', () => {
    const peer = sharedTaskHostPeer('share-1', 'dev-9');
    const url = buildMessageShareUrl({ id: `${peer}::s-9`, status: 'active' }, 'm-1', origin);
    expect(readTaskLinks(url, context)).toMatchObject([{ sessionId: 's-9', deviceId: peer }]);
    expect(qualifyTaskLinks(url, context)).toBe(url);
  });

  it('keeps an underscore that belongs to the message', () => {
    expect(readTaskLinks(buildMessageShareUrl(thread, 'm__', origin), context)[0]!.messageClientId).toBe('m__');
  });

  it.each(['**', '_', '~~', '__'])('leaves the emphasis around a link alone (%s)', (mark) => {
    const url = buildMessageShareUrl(thread, 'm-1', origin);
    expect(qualifyTaskLinks(`${mark}${url}${mark}`, context)).toBe(
      `${mark}cindy://session/s-2?message=m-1&device=dev-2${mark}`,
    );
  });
});

describe('a queued message with task links', () => {
  const row = (text: string, sessionRefs: unknown[]) =>
    normalizeInputProjection({ pendingQueue: [{ clientId: 'c-1', text, sessionRefs }] })!.pendingQueue[0]!;
  const ref = { sessionId: 's-2', messageClientId: 'm-1', deviceId: 'dev-2' };

  it('can be edited when its text still leads to the same messages', () => {
    expect(row('cindy://session/s-2?message=m-1&device=dev-2', [ref])).not.toHaveProperty('nonEditable');
  });

  it('stays locked when editing would lose the computer or the reference', () => {
    expect(row('cindy://session/s-2?message=m-1', [ref]).nonEditable).toBe(true);
    expect(row('cindy://session/s-2?device=dev-2', [{ sessionId: 's-2', deviceId: 'dev-2' }]).nonEditable).toBe(true);
    expect(row('no link', [ref])).toMatchObject({ nonEditable: true });
    expect(row('no link', [ref])).not.toHaveProperty('taskReferences');
  });
});

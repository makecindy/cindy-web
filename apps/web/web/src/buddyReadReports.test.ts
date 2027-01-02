import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUDDY_READ_MIN_INTERVAL_MS,
  BuddyReadReports,
  buddyReadCapableDeviceIds,
  buildBuddyReadRequest,
} from './buddyReadReports';
import { diagnosticsReporter } from './diagnosticsReporter';
import type { BuddyReadMark } from './types';

const ONLINE = new Set(['dev-1']);
const OFFLINE = new Set<string>();
const mark = (lastReadAt: number): BuddyReadMark => ({
  executorId: 'dev-1',
  botId: 'bot-1',
  threadId: 'dev-1::sess-1',
  lastReadAt,
});
const flushed = () => vi.advanceTimersByTimeAsync(0);

describe('BuddyReadReports', () => {
  let record: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.useFakeTimers();
    record = vi.spyOn(diagnosticsReporter, 'record').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps the position of a topic apart from the one of the chat', async () => {
    const send = vi.fn(async () => undefined);
    const reports = new BuddyReadReports(send);
    const topic = { ...mark(0), threadId: 'dev-1::topic-1', topicSessionId: 'topic-1' };
    reports.report(topic, 150);
    await flushed();
    // This computer does not keep read positions, or is not known yet.
    expect(send).not.toHaveBeenCalled();

    reports.sync([mark(200)], ONLINE);
    reports.report(topic, 150);
    await flushed();
    expect(send).toHaveBeenCalledExactlyOnceWith('dev-1', 'bot-1', 150, 'topic-1');
    expect(reports.position(topic)).toBe(150);
    expect(reports.position(mark(200))).toBe(0);
    expect(buildBuddyReadRequest('bot-1', 150.5, 'topic-1').input).toEqual({
      at: 150,
      threadSessionId: 'topic-1',
    });
    expect(buildBuddyReadRequest('bot-1', 150).input).toEqual({ at: 150 });
  });

  describe('unread replies', () => {
    const counted = (
      lastReadAt: number,
      replies: BuddyReadMark['replies'],
      executorId = 'dev-1',
    ): BuddyReadMark => ({ ...mark(lastReadAt), executorId, replies });
    const topicMark = (id: string, count: number): BuddyReadMark => ({
      ...mark(0),
      threadId: `dev-1::${id}`,
      topicSessionId: id,
      unread: { count, upTo: 300 },
    });
    const setup = () => new BuddyReadReports(vi.fn(async () => undefined));

    it('adds the chat and its topics up over all computers that tell', () => {
      const reports = setup();
      const count = (...marks: BuddyReadMark[]) => reports.unreadCount(marks);
      expect(count()).toBe(0);
      expect(count(mark(100))).toBe(0);
      expect(count(counted(100, { lastReplyAt: 200, unreadCount: 3 }))).toBe(3);
      expect(count(counted(200, { lastReplyAt: 200, unreadCount: 3 }))).toBe(0);
      expect(count(counted(0, { lastReplyAt: 200, unreadCount: 3 }))).toBe(0);
      expect(count(counted(200, { lastReplyAt: 200, unreadCount: 0, topicUnreadCount: 4 }))).toBe(4);
      expect(
        count(
          counted(100, { lastReplyAt: 200, unreadCount: 1, topicUnreadCount: 2 }),
          counted(100, { lastReplyAt: 150, unreadCount: 5 }, 'dev-2'),
        ),
      ).toBe(8);
    });

    it('clears the chat as soon as it is read here, and counts replies after that', () => {
      const reports = setup();
      const before = counted(100, { lastReplyAt: 200, unreadCount: 3 });
      reports.sync([before], OFFLINE);
      const listener = vi.fn();
      const stop = reports.subscribe(listener);
      reports.report(before, 200);
      expect(listener).toHaveBeenCalledOnce();
      expect(reports.unreadCount([before])).toBe(0);
      expect(reports.unreadCount([counted(100, { lastReplyAt: 250, unreadCount: 4 })])).toBe(1);
      expect(reports.unreadCount([counted(200, { lastReplyAt: 250, unreadCount: 1 })])).toBe(1);
      const more = counted(100, { lastReplyAt: 250, unreadCount: 5 });
      reports.sync([more], OFFLINE);
      expect(reports.unreadCount([more])).toBe(2);
      reports.report(more, 250);
      expect(reports.unreadCount([more])).toBe(0);
      expect(reports.unreadCount([counted(100, { lastReplyAt: 300, unreadCount: 6 })])).toBe(1);
      stop();
      reports.clear();
      expect(listener).toHaveBeenCalledTimes(2);
      expect(reports.unreadCount([before])).toBe(3);
    });

    it('takes off a topic that is read here once, until the computer counts anew', () => {
      const reports = setup();
      const before = counted(200, { lastReplyAt: 200, unreadCount: 0, topicUnreadCount: 5, topicTimestamp: 300 });
      reports.sync([before], OFFLINE);
      reports.report(topicMark('t-1', 2), 250);
      expect(reports.unreadCount([before])).toBe(5);
      reports.report(topicMark('t-1', 2), 300);
      reports.report(topicMark('t-1', 2), 300);
      expect(reports.unreadCount([before])).toBe(3);
      reports.report(topicMark('t-2', 9), 300);
      expect(reports.unreadCount([before])).toBe(0);

      const after = counted(200, { lastReplyAt: 200, unreadCount: 0, topicUnreadCount: 1, topicTimestamp: 400 });
      expect(reports.unreadCount([after])).toBe(1);
      reports.sync([after], ONLINE);
      expect(reports.unreadCount([after])).toBe(1);
      reports.report(topicMark('t-1', 2), 450);
      expect(reports.unreadCount([after])).toBe(1);
      reports.report({ ...topicMark('t-1', 1), unread: { count: 1, upTo: 500 } }, 500);
      expect(reports.unreadCount([after])).toBe(0);
    });
  });

  it('sends each newer position once and never moves backwards', async () => {
    const send = vi.fn(async () => undefined);
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], ONLINE);
    reports.report(mark(100), 100);
    reports.report(mark(100), 200);
    reports.report(mark(100), 200);
    reports.report(mark(100), 150);
    await vi.advanceTimersByTimeAsync(BUDDY_READ_MIN_INTERVAL_MS * 3);
    expect(send.mock.calls).toEqual([['dev-1', 'bot-1', 200]]);
    expect(reports.position(mark(100))).toBe(200);
  });

  it('throttles a burst into the first and the latest position', async () => {
    let release = () => {};
    const send = vi
      .fn<(deviceId: string, botId: string, at: number) => Promise<unknown>>()
      .mockImplementationOnce(() => new Promise<void>((resolve) => (release = resolve)))
      .mockResolvedValue(undefined);
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], ONLINE);
    reports.report(mark(100), 200);
    reports.report(mark(100), 300);
    reports.report(mark(100), 400);
    release();
    await flushed();
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(BUDDY_READ_MIN_INTERVAL_MS);
    expect(send.mock.calls.map((call) => call[2])).toEqual([200, 400]);
  });

  it('holds a position while the device is away and sends it once it is back', async () => {
    const send = vi.fn(async () => undefined);
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], OFFLINE);
    reports.report(mark(100), 200);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).not.toHaveBeenCalled();
    reports.sync([], ONLINE);
    await flushed();
    expect(send).not.toHaveBeenCalled();
    reports.sync([mark(100)], ONLINE);
    await flushed();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('drops a held position another device has already passed', async () => {
    const send = vi.fn(async () => undefined);
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], OFFLINE);
    reports.report(mark(100), 200);
    reports.sync([mark(250)], ONLINE);
    await flushed();
    expect(send).not.toHaveBeenCalled();
    expect(reports.position(mark(100))).toBe(250);
  });

  it('retries failures a few times, then waits for a newer reply or a reconnect', async () => {
    const send = vi.fn(async () => {
      throw new Error('timed out');
    });
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], ONLINE);
    reports.report(mark(100), 200);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(send).toHaveBeenCalledTimes(4);
    reports.report(mark(100), 300);
    await flushed();
    expect(send).toHaveBeenCalledTimes(5);
    expect(record).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const settled = send.mock.calls.length;
    reports.sync([mark(100)], OFFLINE);
    reports.sync([mark(100)], ONLINE);
    await flushed();
    expect(send).toHaveBeenCalledTimes(settled + 1);
  });

  it('keeps a position the Host confirmed only in part and asks again', async () => {
    const send = vi
      .fn<(deviceId: string, botId: string, at: number) => Promise<unknown>>()
      .mockResolvedValueOnce({ effects: [], lastReadAt: 150 })
      .mockResolvedValue({ effects: [], lastReadAt: 200 });
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], ONLINE);
    reports.report(mark(100), 200);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(send.mock.calls.map((call) => call[2])).toEqual([200, 200]);
  });

  it('sends a newer reply seen while an older report was failing', async () => {
    let fail = (_error: Error) => {};
    const send = vi
      .fn<(deviceId: string, botId: string, at: number) => Promise<unknown>>()
      .mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)))
      .mockResolvedValue(undefined);
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], ONLINE);
    reports.report(mark(100), 200);
    reports.report(mark(100), 300);
    fail(new Error('timed out'));
    await vi.advanceTimersByTimeAsync(BUDDY_READ_MIN_INTERVAL_MS);
    expect(send.mock.calls.map((call) => call[2])).toEqual([200, 300]);
  });

  it('stops asking a Host without the action until that Host reconnects', async () => {
    const send = vi.fn(async () => {
      throw Object.assign(new Error('Unknown buddy action'), { code: 'UNSUPPORTED_CAPABILITY' });
    });
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], ONLINE);
    reports.report(mark(100), 200);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    reports.report(mark(100), 300);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
    reports.sync([mark(100)], OFFLINE);
    reports.sync([mark(100)], ONLINE);
    await flushed();
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('keeps the minimum interval when a newer reply or a reconnect resets the back-off', async () => {
    const send = vi.fn(async (_deviceId: string, _botId: string, _at: number) => {
      throw new Error('timed out');
    });
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], ONLINE);
    reports.report(mark(100), 200);
    await flushed();
    reports.report(mark(100), 300);
    reports.sync([mark(100)], OFFLINE);
    reports.sync([mark(100)], ONLINE);
    await vi.advanceTimersByTimeAsync(BUDDY_READ_MIN_INTERVAL_MS - 1);
    expect(send).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(send.mock.calls.map((call) => call[2])).toEqual([200, 300]);
  });

  it('ignores a failure from before the reconnect', async () => {
    let fail = (_error: Error) => {};
    const send = vi
      .fn<(deviceId: string, botId: string, at: number) => Promise<unknown>>()
      .mockImplementationOnce(() => new Promise((_resolve, reject) => (fail = reject)))
      .mockResolvedValue(undefined);
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], ONLINE);
    reports.report(mark(100), 200);
    reports.sync([mark(100)], OFFLINE);
    reports.sync([mark(100)], ONLINE);
    fail(Object.assign(new Error('Unknown buddy action'), { code: 'UNSUPPORTED_CAPABILITY' }));
    await vi.advanceTimersByTimeAsync(BUDDY_READ_MIN_INTERVAL_MS);
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('records one controlled diagnostic per device outage', async () => {
    let failing = true;
    const send = vi.fn(async () => {
      if (failing) throw new Error('timeout reading "Secret plans"');
    });
    const reports = new BuddyReadReports(send);
    const other = { ...mark(100), botId: 'bot-2', threadId: 'dev-1::sess-2' };
    const settle = () => vi.advanceTimersByTimeAsync(10 * 60_000);
    reports.sync([mark(100), other], ONLINE);
    reports.report(mark(100), 200);
    reports.report(other, 200);
    await settle();
    reports.report(mark(100), 300);
    await settle();
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith({
      level: 'warn',
      category: 'sync-error',
      code: 'BUDDY_READ_RETRY_EXHAUSTED',
      message: 'Buddy read retries exhausted',
      runnerId: 'dev-1',
      meta: { attempts: 3, errorCode: 'SYNC_TIMEOUT' },
    });
    failing = false;
    reports.report(mark(100), 400);
    await settle();
    failing = true;
    reports.report(mark(100), 500);
    await settle();
    expect(record).toHaveBeenCalledTimes(2);
  });

  it('drops an unfinished report and its diagnostic when cleared', async () => {
    let fail = (_error: Error) => {};
    const send = vi.fn(() => new Promise((_resolve, reject) => (fail = reject)));
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], ONLINE);
    reports.report(mark(100), 200);
    reports.clear();
    fail(new Error('timed out'));
    reports.report(mark(100), 300);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(send).toHaveBeenCalledTimes(1);
    expect(record).not.toHaveBeenCalled();
  });

  it('forgets positions when cleared', async () => {
    const send = vi.fn(async () => undefined);
    const reports = new BuddyReadReports(send);
    reports.sync([mark(100)], OFFLINE);
    reports.report(mark(100), 200);
    reports.clear();
    reports.sync([mark(100)], ONLINE);
    await flushed();
    expect(send).not.toHaveBeenCalled();
    expect(reports.position(mark(100))).toBe(0);
  });

  it('excludes closed peer apps from capable device ids and recovers when the app reopens', async () => {
    expect([
      ...buddyReadCapableDeviceIds([
        { deviceId: 'open', online: true, remoteControlEnabled: true },
        { deviceId: 'closed', online: true, remoteControlEnabled: true, appNotRunning: true },
        { deviceId: 'offline', online: false, remoteControlEnabled: true },
        { deviceId: 'disabled', online: true, remoteControlEnabled: false },
      ]),
    ]).toEqual(['open']);

    const closedError = Object.assign(new Error('CINDY_UPSTREAM_DISCONNECTED'), { code: 'IPC_ERROR' });
    let closed = true;
    const send = vi.fn(async () => {
      if (closed) throw closedError;
    });
    const reports = new BuddyReadReports(send);
    const running = [{ deviceId: 'dev-1', online: true, remoteControlEnabled: true }];
    const appClosed = [{ ...running[0]!, appNotRunning: true }];

    // Exhaust retries while appNotRunning is not yet flagged: no BUDDY_READ_RETRY_EXHAUSTED noise.
    reports.sync([mark(100)], buddyReadCapableDeviceIds(running));
    reports.report(mark(100), 200);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(send).toHaveBeenCalledTimes(4);
    expect(record).not.toHaveBeenCalled();

    // Once thread sync marks appNotRunning: true, syncing removes the device and later reopening resets notBefore.
    reports.sync([mark(100)], buddyReadCapableDeviceIds(appClosed));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(send).toHaveBeenCalledTimes(4);

    closed = false;
    reports.sync([mark(100)], buddyReadCapableDeviceIds(running));
    await flushed();
    expect(send).toHaveBeenCalledTimes(5);
    expect(send).toHaveBeenLastCalledWith('dev-1', 'bot-1', 200);
    expect(record).not.toHaveBeenCalled();

    // Cancels pending retries immediately when appNotRunning turns true mid-backoff.
    closed = true;
    reports.report(mark(100), 300);
    await vi.advanceTimersByTimeAsync(BUDDY_READ_MIN_INTERVAL_MS);
    expect(send).toHaveBeenCalledTimes(6);
    reports.sync([mark(100)], buddyReadCapableDeviceIds(appClosed));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(send).toHaveBeenCalledTimes(6);
    expect(record).not.toHaveBeenCalled();

    // Agent-side upstream disconnects still report exhaustion.
    send.mockRejectedValue(new Error('[REMOTE_AGENT_UNAVAILABLE] CINDY_UPSTREAM_DISCONNECTED'));
    reports.sync([mark(100)], buddyReadCapableDeviceIds(running));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(record).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'BUDDY_READ_RETRY_EXHAUSTED',
        runnerId: 'dev-1',
      }),
    );
  });
});

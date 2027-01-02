import {
  REMOTE_RESOURCE_PROTOCOL_VERSION,
  type RemoteActionInvokeRequest,
} from '@cindy/device-link';
import { appNotRunningTarget } from '@cindy/maker-shared/device-link-contract';
import { registerAccountCacheReset } from './accountCacheReset';
import { api } from './api';
import { classifySyncErrorCode, diagnosticsReporter } from './diagnosticsReporter';
import { TEAMMATES_COLLECTION_ID } from './net/buddySettings';
import {
  extractErrorCode,
  isExplicitUnsupportedChannelError,
  isUnsupportedChannelError,
} from './net/channelErrors';
import type { BuddyReadMark, RunnerDevice } from './types';

export const BUDDY_READ_MIN_INTERVAL_MS = 2_000;
export const BUDDY_READ_RETRY_DELAYS_MS: readonly number[] = [5_000, 15_000, 45_000];

export function buddyReadCapableDeviceIds(
  runners: readonly Pick<
    RunnerDevice,
    'deviceId' | 'online' | 'remoteControlEnabled' | 'appNotRunning'
  >[],
): Set<string> {
  return new Set(
    runners
      .filter((r) => r.online && r.remoteControlEnabled && !r.appNotRunning)
      .map((r) => r.deviceId),
  );
}

type BuddyKey = Pick<BuddyReadMark, 'executorId' | 'botId' | 'topicSessionId'>;

interface ReadReport {
  deviceId: string;
  botId: string;
  topicSessionId?: string;
  seen: number;
  acked: number;
  sending: boolean;
  refused: boolean;
  failures: number;
  notBefore: number;
  lastSentAt: number;
  connection: number;
  timer: ReturnType<typeof setTimeout> | null;
}

const keyOf = (deviceId: string, botId: string, topicSessionId = ''): string =>
  `${deviceId}\n${botId}\n${topicSessionId}`;

const repliesKey = ({ replies }: BuddyReadMark): string =>
  `${replies?.topicUnreadCount ?? ''}:${replies?.topicTimestamp ?? ''}`;

function readConfirmedPosition(response: unknown): number | null {
  const at = (response as { lastReadAt?: unknown } | null | undefined)?.lastReadAt;
  return typeof at === 'number' && Number.isFinite(at) ? at : null;
}

export class BuddyReadReports {
  private reports = new Map<string, ReadReport>();
  private known = new Set<string>();
  private online: ReadonlySet<string> = new Set();
  private recordedOutages = new Set<string>();
  private readTopics = new Map<string, { base: string; counts: Map<string, number> }>();
  private countedTopics = new Map<string, number>();
  private marks = new Map<string, BuddyReadMark>();
  private readReplies = new Map<string, { lastReadAt: number; count: number }>();
  private listeners = new Set<() => void>();
  private version = 0;

  constructor(
    private readonly send: (
      deviceId: string,
      botId: string,
      at: number,
      topicSessionId?: string,
    ) => Promise<unknown>,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getVersion = (): number => this.version;

  private changed(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  unreadCount(marks: readonly BuddyReadMark[] = []): number {
    let total = 0;
    for (const mark of marks) {
      const { replies } = mark;
      if (!replies) continue;
      const readAt = Math.max(mark.lastReadAt, this.position(mark));
      const key = keyOf(mark.executorId, mark.botId);
      if (readAt > 0 && replies.lastReplyAt > readAt) {
        const seen = this.readReplies.get(key);
        total += Math.max(
          1,
          (replies.unreadCount ?? 1) - (seen?.lastReadAt === mark.lastReadAt ? seen.count : 0),
        );
      }
      const read = this.readTopics.get(key);
      const readCount =
        read?.base === repliesKey(mark)
          ? [...read.counts.values()].reduce((sum, count) => sum + count, 0)
          : 0;
      total += Math.max(0, (replies.topicUnreadCount ?? 0) - readCount);
    }
    return total;
  }

  private noteRead(key: string): void {
    const mark = this.marks.get(key);
    if (!mark?.replies || Math.max(mark.lastReadAt, this.position(mark)) < mark.replies.lastReplyAt) return;
    this.readReplies.set(key, { lastReadAt: mark.lastReadAt, count: mark.replies.unreadCount ?? 0 });
  }

  clear(): void {
    for (const report of this.reports.values()) this.clearTimer(report);
    this.reports = new Map();
    this.known = new Set();
    this.online = new Set();
    this.recordedOutages = new Set();
    this.readTopics = new Map();
    this.countedTopics = new Map();
    this.marks = new Map();
    this.readReplies = new Map();
    this.changed();
  }

  sync(marks: readonly BuddyReadMark[], onlineDeviceIds: ReadonlySet<string>): void {
    const wasOnline = this.online;
    this.online = new Set(onlineDeviceIds);
    this.known = new Set(marks.map((mark) => keyOf(mark.executorId, mark.botId)));
    for (const mark of marks) {
      const key = keyOf(mark.executorId, mark.botId);
      const report = this.reports.get(key);
      if (report) report.acked = Math.max(report.acked, mark.lastReadAt);
      this.marks.set(key, mark);
      this.noteRead(key);
      const base = repliesKey(mark);
      if (this.readTopics.get(key)?.base !== base) {
        this.readTopics.set(key, { base, counts: new Map() });
      }
    }
    for (const deviceId of this.online) {
      if (!wasOnline.has(deviceId)) this.recordedOutages.delete(deviceId);
    }
    for (const report of this.reports.values()) {
      if (this.online.has(report.deviceId) && !wasOnline.has(report.deviceId)) {
        report.refused = false;
        report.failures = 0;
        report.notBefore = 0;
        report.connection += 1;
      }
      this.flush(report);
    }
  }

  position(buddy: BuddyKey): number {
    const report = this.reports.get(
      keyOf(buddy.executorId, buddy.botId, buddy.topicSessionId),
    );
    return report ? Math.max(report.seen, report.acked) : 0;
  }

  report(mark: BuddyReadMark, at: number): void {
    if (!Number.isFinite(at) || at <= 0) return;
    // A computer that keeps the read position of the chat keeps those of its topics.
    if (!this.known.has(keyOf(mark.executorId, mark.botId))) return;
    const key = keyOf(mark.executorId, mark.botId, mark.topicSessionId);
    const upTo = mark.unread?.upTo ?? null;
    if (mark.topicSessionId && upTo !== null && at >= upTo && upTo > (this.countedTopics.get(key) ?? 0)) {
      this.countedTopics.set(key, upTo);
      this.readTopics
        .get(keyOf(mark.executorId, mark.botId))
        ?.counts.set(mark.topicSessionId, mark.unread!.count);
      this.changed();
    }
    let report = this.reports.get(key);
    if (!report) {
      if (mark.lastReadAt >= at) return;
      report = {
        deviceId: mark.executorId,
        botId: mark.botId,
        topicSessionId: mark.topicSessionId,
        seen: 0,
        acked: mark.lastReadAt,
        sending: false,
        refused: false,
        failures: 0,
        notBefore: 0,
        lastSentAt: Number.NEGATIVE_INFINITY,
        connection: 0,
        timer: null,
      };
      this.reports.set(key, report);
    }
    if (at > report.seen) {
      report.seen = at;
      if (report.failures > 0) {
        report.failures = 0;
        report.notBefore = 0;
      }
      if (!mark.topicSessionId) this.noteRead(key);
      this.changed();
    }
    this.flush(report);
  }

  private clearTimer(report: ReadReport): void {
    if (report.timer !== null) clearTimeout(report.timer);
    report.timer = null;
  }

  private flush(report: ReadReport): void {
    this.clearTimer(report);
    if (
      report.seen <= report.acked ||
      report.sending ||
      report.refused ||
      !this.online.has(report.deviceId) ||
      !this.known.has(keyOf(report.deviceId, report.botId))
    ) {
      return;
    }
    const wait =
      Math.max(report.notBefore, report.lastSentAt + BUDDY_READ_MIN_INTERVAL_MS) - Date.now();
    if (wait > 0) {
      if (Number.isFinite(wait)) {
        report.timer = setTimeout(() => {
          report.timer = null;
          this.flush(report);
        }, wait);
      }
      return;
    }
    void this.deliver(report, report.seen);
  }

  private async deliver(report: ReadReport, at: number): Promise<void> {
    const { connection } = report;
    report.sending = true;
    report.lastSentAt = Date.now();
    let confirmed = 0;
    let failure: unknown = null;
    try {
      const response = await (report.topicSessionId
        ? this.send(report.deviceId, report.botId, at, report.topicSessionId)
        : this.send(report.deviceId, report.botId, at));
      confirmed = readConfirmedPosition(response) ?? at;
    } catch (error) {
      failure = error ?? new Error();
    }
    report.sending = false;
    const key = keyOf(report.deviceId, report.botId, report.topicSessionId);
    if (this.reports.get(key) !== report) return;
    if (confirmed > Math.max(report.seen, report.acked)) {
      report.acked = confirmed;
      this.changed();
    } else report.acked = Math.max(report.acked, confirmed);
    if (report.acked >= at) {
      report.failures = 0;
      report.notBefore = 0;
      if (failure === null) this.recordedOutages.delete(report.deviceId);
    } else if (report.connection === connection) {
      report.refused =
        failure !== null &&
        (isUnsupportedChannelError(failure) || isExplicitUnsupportedChannelError(failure));
      if (!report.refused && report.seen === at) this.backOff(report, failure);
    }
    this.flush(report);
  }

  private backOff(report: ReadReport, failure: unknown): void {
    const delay = BUDDY_READ_RETRY_DELAYS_MS[report.failures];
    if (delay !== undefined) {
      report.failures += 1;
      report.notBefore = Date.now() + delay;
      return;
    }
    report.notBefore = Number.POSITIVE_INFINITY;
    if (failure !== null && appNotRunningTarget(failure) === 'peer') return;
    if (this.recordedOutages.has(report.deviceId)) return;
    this.recordedOutages.add(report.deviceId);
    diagnosticsReporter.record({
      level: 'warn',
      category: 'sync-error',
      code: 'BUDDY_READ_RETRY_EXHAUSTED',
      message: 'Buddy read retries exhausted',
      runnerId: report.deviceId,
      meta: {
        attempts: report.failures,
        errorCode:
          failure === null
            ? 'READ_NOT_CONFIRMED'
            : classifySyncErrorCode(
                failure instanceof Error ? failure.message : String(failure),
                extractErrorCode(failure),
              ),
      },
    });
  }
}

export function buildBuddyReadRequest(
  botId: string,
  at: number,
  topicSessionId?: string,
): RemoteActionInvokeRequest {
  return {
    client: { protocolVersion: REMOTE_RESOURCE_PROTOCOL_VERSION, primitives: [] },
    collectionId: TEAMMATES_COLLECTION_ID,
    actionId: 'read',
    resourceRef: { collectionId: TEAMMATES_COLLECTION_ID, kind: 'bot', id: botId },
    input: {
      at: Math.floor(at),
      ...(topicSessionId ? { threadSessionId: topicSessionId } : {}),
    },
  };
}

export const buddyReadReports = new BuddyReadReports((deviceId, botId, at, topicSessionId) =>
  api.remoteResourceInvoke(deviceId, buildBuddyReadRequest(botId, at, topicSessionId)),
);

registerAccountCacheReset(() => buddyReadReports.clear());

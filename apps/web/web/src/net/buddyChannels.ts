import {
  asRecord,
  defaultTransport,
  BuddySettingsError,
  invokeStructured,
  readString,
  type BuddySettingsTransport,
} from './buddySettings';

export type BuddyChannelTaskKind = 'owner-dm' | 'group' | 'topic' | 'guest-dm';

export interface BuddyChannelTask {
  sessionId: string;
  kind: BuddyChannelTaskKind | null;
  name: string;
  lastActivityAt: number | null;
}

export interface BuddyChannel {
  id: string;
  /** Such as `telegram`. */
  platform: string;
  account: string;
  /** Null when they could not be read. */
  tasks: BuddyChannelTask[] | null;
}

const KINDS: readonly unknown[] = ['owner-dm', 'group', 'topic', 'guest-dm'];

function parseTasks(payload: unknown): BuddyChannelTask[] {
  const { lanes } = asRecord(payload);
  if (!Array.isArray(lanes)) throw new BuddySettingsError('INTERNAL', 'Invalid session list');
  return lanes.flatMap((raw) => {
    const lane = asRecord(raw);
    const sessionId = readString(lane.sessionId);
    if (!sessionId) return [];
    return [
      {
        sessionId,
        kind: KINDS.includes(lane.kind) ? (lane.kind as BuddyChannelTaskKind) : null,
        name: readString(lane.name) || readString(lane.chatId),
        lastActivityAt: typeof lane.lastActivityAt === 'number' ? lane.lastActivityAt : null,
      },
    ];
  });
}

/** The chat platforms a buddy answers on, each with its conversations. */
export async function listBuddyChannels(
  deviceId: string,
  botId: string,
  locale = 'en',
  transport: BuddySettingsTransport = defaultTransport(),
): Promise<BuddyChannel[]> {
  const call = (op: string, args: Record<string, unknown>) =>
    invokeStructured<unknown>(deviceId, op, botId, args, locale, transport);
  // The computer leaves iMessage out unless the client says that it knows it.
  const { connections } = asRecord(
    await call('channels.im.list', { supportedChannels: ['imessage'] }),
  );
  if (!Array.isArray(connections)) throw new BuddySettingsError('INTERNAL', 'Invalid channel list');
  return Promise.all(
    connections.map(asRecord).map(async (connection) => {
      const id = readString(connection.id);
      const channel = readString(connection.channel);
      return {
        id,
        platform: connection.service === 'lark' ? 'lark' : channel,
        account: readString(asRecord(connection.identity).username),
        tasks: await call('channels.im.listLanes', { id }).then(parseTasks).catch(() => null),
      };
    }),
  );
}

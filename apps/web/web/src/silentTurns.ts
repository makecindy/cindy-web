import { parseMessageToolUse, readExplicitToolResultIsError } from '@cindy/maker-shared/message-normalize';
import {
  foldSilentTurns,
  isFoldableSilentReply,
  isInternalTurnOrigin,
  isProblemReport,
  SILENT_TURNS_KEY_PREFIX,
  silentTurnTopicEntry,
  type SilentTurnRow,
  type SilentTurnTask,
  type SilentTurnTopics,
} from '@cindy/maker-shared/silent-turn-fold';
import { toolCallNeedsAttention } from '@cindy/maker-shared/task-dispatch-outcome';
import { asRecord } from './record';
import { carriesFiles, isQuietActivity, isQuietMessage, type DisplayRow } from './relayFold';
import type { StartedTask } from './startedTaskReceipt';
import { startedTaskLink } from './startedTasks';
import type { TranscriptItem } from './transcriptModel';
import type { TranscriptRow } from './turnFold';
import type { RawMessage } from './types';

type Meta = Record<string, unknown>;
type UserItem = Extract<TranscriptItem, { kind: 'user' }>;
type ActivityItem = Extract<TranscriptItem, { kind: 'activity' }>;
type AssistantItem = Extract<TranscriptItem, { kind: 'assistant' }>;

const VISIBLE: SilentTurnRow = { kind: 'visible' };
const BOUNDARY: SilentTurnRow = { kind: 'boundary' };
const STEP: SilentTurnRow = { kind: 'process', running: false };
const NO_ENTERING: ReadonlySet<string> = new Set();

export interface SilentTurnFacts {
  metas: ReadonlyMap<string, Meta>;
  blocked: ReadonlySet<string>;
}

interface RawTurn {
  clientIds: string[];
  answered: boolean;
  asks: boolean;
  calls: Map<string, { toolName: string; input: unknown; result: unknown; isError?: boolean }>;
}

export function readSilentTurnFacts(messages: readonly RawMessage[]): SilentTurnFacts {
  const metas = new Map<string, Meta>();
  const blocked = new Set<string>();
  let turn: RawTurn | null = null;
  const close = () => {
    if (!turn) return;
    if (turn.asks || [...turn.calls.values()].some((call) => toolCallNeedsAttention(call))) {
      for (const clientId of turn.clientIds) blocked.add(clientId);
    }
  };
  for (const message of messages) {
    const meta = asRecord(message.agentMeta);
    if (message.clientId && meta) metas.set(message.clientId, meta);
    if (message.role === 'user' && meta?.delivery !== 'steer') {
      if (!turn || turn.answered) {
        close();
        turn = { clientIds: [], answered: false, asks: false, calls: new Map() };
      }
      if (message.clientId) turn.clientIds.push(message.clientId);
      continue;
    }
    if (!turn) continue;
    turn.answered = true;
    if (message.role === 'ask_user') turn.asks = true;
    else if (message.role === 'tool_use') {
      const { toolName, mcpToolName, input, toolUseId } = parseMessageToolUse({ role: message.role, content: message.content });
      const id = message.toolUseId ?? toolUseId ?? message.clientId;
      if (id) turn.calls.set(id, { toolName: mcpToolName ?? toolName, input, result: undefined });
    } else if (message.role === 'tool_result' && message.toolUseId) {
      const call = turn.calls.get(message.toolUseId);
      if (!call) continue;
      call.result = message.content;
      call.isError = readExplicitToolResultIsError(message.agentMeta);
    }
  }
  close();
  return { metas, blocked };
}

export interface SilentTurnContext {
  facts: SilentTurnFacts;
  topics: SilentTurnTopics;
  startedTasks: ReadonlyMap<string, StartedTask[]>;
  keepsOut: (key: string) => boolean;
  keepOpen: (turnId: string) => boolean;
  isEntering?: (turnId: string) => boolean;
}

function rowKey(row: DisplayRow): string {
  return row.kind === 'item' ? row.item.key : row.key;
}

function describeUser(item: UserItem, { facts, topics }: SilentTurnContext): SilentTurnRow {
  const { clientId } = item;
  const meta = clientId ? facts.metas.get(clientId) : undefined;
  const topicSessionId = clientId ? topics.get(clientId)?.sessionId : undefined;
  const open = Boolean(clientId && facts.blocked.has(clientId));
  const internal = isInternalTurnOrigin(meta?.origin);
  const quiet =
    internal && isQuietMessage(item) && !isProblemReport(meta?.origin) && !topicSessionId && !open;
  if (item.delivery === 'steer') return quiet ? STEP : VISIBLE;
  if (!clientId) return BOUNDARY;
  const silenced = meta?.turnSilenced === true;
  const batchHead = item.queuedBatchHeadClientId;
  if (internal) {
    if (batchHead && batchHead !== clientId) return quiet ? STEP : VISIBLE;
    return { kind: 'trigger', turnId: clientId, silenced: quiet && silenced };
  }
  if (meta?.origin || item.sender || item.automationOrigin || item.hookSource || item.fallbackRoute) return BOUNDARY;
  return {
    kind: 'prompt',
    turnId: clientId,
    silenced: silenced && !open,
    ...(topicSessionId ? { topicSessionId } : {}),
    ...(batchHead ? { batchId: batchHead } : {}),
  };
}

function isKeptReply(item: AssistantItem, { facts }: SilentTurnContext): boolean {
  const meta = item.clientId ? facts.metas.get(item.clientId) : undefined;
  return Boolean(
    item.failedAttempt ||
      item.carriesToolMedia ||
      item.learned?.length ||
      meta?.sourceGroup ||
      meta?.explicitDelivery === true ||
      (Array.isArray(meta?.botTaskResults) && meta.botTaskResults.length > 0) ||
      carriesFiles(item.text),
  );
}

function deferredWorkSucceeded({ deferredWork }: ActivityItem): boolean {
  if (!deferredWork) return true;
  const { lines = [], toolCount } = deferredWork.summary;
  let known = 0;
  for (const line of lines) {
    if (line.kind !== 'tool') continue;
    if (line.hasError) return false;
    known += line.repeatCount ?? 1;
  }
  return known >= toolCount;
}

function describeReply(
  item: AssistantItem,
  tasks: readonly SilentTurnTask[],
  context: SilentTurnContext,
): SilentTurnRow {
  if (item.isLive) return { kind: 'process', running: true };
  if (isKeptReply(item, context)) return VISIBLE;
  return (
    silentTurnTopicEntry(item.clientId, context.topics, tasks) ?? {
      kind: 'reply',
      text: item.text,
      completed: item.turnCompleted === true,
      tasks,
    }
  );
}

function describeWork(
  items: readonly TranscriptItem[],
  running: boolean,
  tasks: readonly SilentTurnTask[],
  context: SilentTurnContext,
): SilentTurnRow {
  if (running) return { kind: 'process', running: true };
  const quiet = items.every((item) =>
    item.kind === 'activity'
      ? isQuietActivity(item) && deferredWorkSucceeded(item)
      : item.kind === 'assistant' &&
        !isKeptReply(item, context) &&
        isFoldableSilentReply(item.text),
  );
  if (!quiet) return VISIBLE;
  return tasks.length > 0 ? { kind: 'handoff', tasks } : STEP;
}

function describeRow(row: DisplayRow, context: SilentTurnContext): SilentTurnRow {
  if (row.kind === 'unsent' || row.kind === 'relay') return BOUNDARY;
  const key = rowKey(row);
  const tasks = (context.startedTasks.get(key) ?? []).map((task) => ({
    sessionId: startedTaskLink(task)?.sessionId ?? task.sessionId,
    created: task.created,
  }));
  if (row.kind === 'work') {
    if (context.keepsOut(key)) return VISIBLE;
    return describeWork(row.children.map((child) => child.item), row.running, tasks, context);
  }
  const { item } = row;
  if (item.kind === 'user') return describeUser(item, context);
  if (item.kind === 'fork_origin' || item.kind === 'hidden_prompt') return BOUNDARY;
  if (item.kind === 'system_card' && item.isUserTurnBoundary) return BOUNDARY;
  if (context.keepsOut(key)) return VISIBLE;
  if (item.kind === 'assistant') return describeReply(item, tasks, context);
  if (item.kind === 'activity') return describeWork([item], item.running, tasks, context);
  return VISIBLE;
}

export interface SilentTurnProjection {
  rows: readonly DisplayRow[];
  shown: string[];
  held: Map<string, string[]>;
}

export function projectSilentTurns(rows: readonly DisplayRow[], context: SilentTurnContext): SilentTurnProjection {
  const described = new Map(rows.map((row) => [row, describeRow(row, context)] as const));
  const heldIds = new Set<string>();
  const foldedIds = new Set<string>();
  const folded = foldSilentTurns(
    rows.map((row) => ({ key: rowKey(row), row })),
    {
      describe: ({ row }) => described.get(row)!,
      withoutTasks: (entry) => entry,
      keepOpen: (turnId) => {
        if (!context.keepOpen(turnId)) return false;
        heldIds.add(turnId);
        return true;
      },
      create: ({ key, turnIds, turns, items, preview }) => {
        for (const turnId of turnIds) foldedIds.add(turnId);
        const turnKeys = turnIds.map((turnId) => `${SILENT_TURNS_KEY_PREFIX}${turnId}`);
        const entering = turnKeys.filter((_key, index) => context.isEntering?.(turnIds[index]!));
        return {
          key,
          row: {
            kind: 'relay' as const,
            key,
            turnKeys,
            rounds: turns.map((turn) => turn.items.map((entry) => entry.row as TranscriptRow)),
            openTail: 0,
            silent: {
              preview,
              tasks: items.flatMap((entry) => context.startedTasks.get(entry.key) ?? []),
              entering: entering.length > 0 ? new Set(entering) : NO_ENTERING,
            },
          },
        };
      },
    },
  ).map((entry) => entry.row);
  const shown: string[] = [];
  const held = new Map<string, string[]>();
  let open: string[] | null = null;
  for (const row of folded) {
    const kind = described.get(row);
    if (kind?.kind === 'trigger' || kind?.kind === 'prompt') {
      open = heldIds.has(kind.turnId) ? [] : null;
      if (open) held.set(kind.turnId, open);
      if (!foldedIds.has(kind.turnId)) shown.push(kind.turnId);
    } else if (!kind || kind.kind === 'boundary') open = null;
    open?.push(rowKey(row));
  }
  return { rows: folded, shown, held };
}

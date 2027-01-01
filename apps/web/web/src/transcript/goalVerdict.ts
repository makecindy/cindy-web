import { stripStrictGoalVerdictBlock } from '@cindy/maker-shared/goal-verdict';

const GOAL_STATUSES = ['complete', 'continue', 'blocked', 'waiting'] as const;
const GOAL_STATUS_VALUE_RE = /"goal_status"\s*:\s*"[A-Za-z]+"/g;

function isWhitespace(ch: string): boolean {
  const code = ch.charCodeAt(0);
  if (code === 0x20 || code === 0x0a || code === 0x0d || code === 0x09) return true;
  return code > 0x7f || code === 0x0b || code === 0x0c ? /\s/.test(ch) : false;
}

function skipWhitespace(text: string, start: number, end: number): number {
  let pos = start;
  while (pos < end && isWhitespace(text[pos]!)) pos += 1;
  return pos;
}

function isLiveCloseTail(text: string, start: number): boolean {
  let pos = skipWhitespace(text, start, text.length);
  let ticks = 0;
  while (pos < text.length && text[pos] === '`') {
    ticks += 1;
    pos += 1;
  }
  if (ticks > 3) return false;
  return skipWhitespace(text, pos, text.length) === text.length;
}

function findLiveFenceStart(text: string, bracePos: number): number {
  let end = bracePos;
  while (end > 0 && isWhitespace(text[end - 1]!)) end -= 1;
  let fenceEnd = end;
  if (end >= 5 && text.slice(end - 5, end).toLowerCase() === 'jsonc') {
    fenceEnd = end - 5;
  } else if (end >= 4 && text.slice(end - 4, end).toLowerCase() === 'json') {
    fenceEnd = end - 4;
  }
  if (fenceEnd >= 3 && text.slice(fenceEnd - 3, fenceEnd) === '```') {
    return fenceEnd - 3;
  }
  return bracePos;
}

interface LiveVerdictTailMatch {
  index: number;
  key: 'goal_status' | 'goal_setup';
  rest: string;
  hasClose: boolean;
}

function findFlatObjectClose(text: string, start: number): number | null {
  let inString = false;
  for (let pos = start; pos < text.length; pos += 1) {
    const ch = text[pos];
    if (inString) {
      if (ch === '\\') pos += 1;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === '}') return pos;
    else if (ch === '{') return null;
  }
  return text.length;
}

function matchLiveVerdictTail(text: string): LiveVerdictTailMatch | null {
  for (let at = text.lastIndexOf('"goal_s'); at > 0; at = text.lastIndexOf('"goal_s', at - 1)) {
    const key = (['goal_status', 'goal_setup'] as const).find((name) => text.startsWith(`"${name}"`, at));
    if (!key) continue;
    let brace = at - 1;
    while (brace > 0 && isWhitespace(text[brace]!)) brace -= 1;
    const colon = skipWhitespace(text, at + key.length + 2, text.length);
    if (text[brace] !== '{' || text[colon] !== ':') continue;
    const valueStart = skipWhitespace(text, colon + 1, text.length);
    const close = findFlatObjectClose(text, valueStart);
    if (close === null) return null;
    const hasClose = close < text.length;
    if (hasClose && !isLiveCloseTail(text, close + 1)) return null;
    if (hasClose && withoutSavedVerdict(text.slice(brace, close + 1))) return null;
    return {
      index: findLiveFenceStart(text, brace),
      key,
      rest: text.slice(valueStart, close),
      hasClose,
    };
  }
  return null;
}

function isGoalStatusValue(value: string): boolean {
  const lower = value.toLowerCase();
  return GOAL_STATUSES.some((status) => status === lower);
}

function skipJsoncTrivia(text: string, start: number, allowIncompleteComment: boolean): number {
  let pos = start;
  while (pos < text.length) {
    const ch = text[pos]!;
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      pos += 1;
      continue;
    }
    if (ch === '/') {
      const next = text[pos + 1];
      if (next === undefined) return allowIncompleteComment ? text.length : pos;
      if (next === '/') {
        const nl = text.indexOf('\n', pos + 2);
        if (nl === -1) return allowIncompleteComment ? text.length : pos;
        pos = nl + 1;
        continue;
      }
      if (next === '*') {
        const end = text.indexOf('*/', pos + 2);
        if (end === -1) return allowIncompleteComment ? text.length : pos;
        pos = end + 2;
        continue;
      }
    }
    break;
  }
  return pos;
}

function isLiveVerdictTail(
  key: 'goal_status' | 'goal_setup',
  rest: string,
  hasClose: boolean,
): boolean {
  if (!rest) return !hasClose;
  if (key === 'goal_setup') {
    if (rest.startsWith('true')) {
      const after = skipJsoncTrivia(rest, 4, !hasClose);
      return after === rest.length || rest[after] === ',';
    }
    return !hasClose && 'true'.startsWith(rest);
  }
  if (!rest.startsWith('"')) return false;
  const closeQuote = rest.indexOf('"', 1);
  if (closeQuote === -1) {
    if (hasClose) return false;
    const prefix = rest.slice(1).toLowerCase();
    return GOAL_STATUSES.some((status) => status.startsWith(prefix));
  }
  if (!isGoalStatusValue(rest.slice(1, closeQuote))) return false;
  const after = skipJsoncTrivia(rest, closeQuote + 1, !hasClose);
  return after === rest.length || rest[after] === ',';
}

function withoutSavedVerdict(text: string): string {
  const source = text.replace(GOAL_STATUS_VALUE_RE, (field) => field.toLowerCase());
  const stripped = stripStrictGoalVerdictBlock(source);
  return stripped === source ? text : text.slice(0, stripped.length);
}

export function withoutGoalVerdict(text: string, live = false): string {
  if (!text.includes('goal_s')) return text;
  if (live) {
    const match = matchLiveVerdictTail(text);
    if (match && isLiveVerdictTail(match.key, match.rest, match.hasClose)) {
      return text.slice(0, match.index).trimEnd();
    }
  }
  return withoutSavedVerdict(text);
}

import { stripGoalVerdictBlock } from '@cindy/maker-shared/goal-verdict';

const GOAL_STATUSES = ['complete', 'continue', 'blocked', 'waiting'] as const;
const GOAL_SETUP_TRUE_RE = /"goal_setup"\s*:\s*true/g;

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

function matchLiveVerdictTail(text: string): LiveVerdictTailMatch | null {
  const lastClose = text.lastIndexOf('}');
  let searchStart: number;
  let bodyEnd: number;
  let hasClose: boolean;
  if (lastClose === -1) {
    searchStart = 0;
    bodyEnd = text.length;
    hasClose = false;
  } else if (isLiveCloseTail(text, lastClose + 1)) {
    searchStart = lastClose > 0 ? text.lastIndexOf('}', lastClose - 1) + 1 : 0;
    bodyEnd = lastClose;
    hasClose = true;
  } else {
    searchStart = lastClose + 1;
    bodyEnd = text.length;
    hasClose = false;
  }

  let pos = searchStart;
  while (pos < bodyEnd) {
    const bracePos = text.indexOf('{', pos);
    if (bracePos === -1 || bracePos >= bodyEnd) return null;
    let cursor = skipWhitespace(text, bracePos + 1, bodyEnd);
    let key: 'goal_status' | 'goal_setup' | null = null;
    if (cursor + 13 <= bodyEnd && text.startsWith('"goal_status"', cursor)) {
      key = 'goal_status';
      cursor += 13;
    } else if (cursor + 12 <= bodyEnd && text.startsWith('"goal_setup"', cursor)) {
      key = 'goal_setup';
      cursor += 12;
    }
    if (!key) {
      pos = cursor;
      continue;
    }
    cursor = skipWhitespace(text, cursor, bodyEnd);
    if (cursor >= bodyEnd || text[cursor] !== ':') {
      pos = cursor;
      continue;
    }
    cursor = skipWhitespace(text, cursor + 1, bodyEnd);
    return {
      index: findLiveFenceStart(text, bracePos),
      key,
      rest: text.slice(cursor, bodyEnd),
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

function hasValidVerdict(tail: string): boolean {
  GOAL_SETUP_TRUE_RE.lastIndex = 0;
  let setupMatch: RegExpExecArray | null;
  while ((setupMatch = GOAL_SETUP_TRUE_RE.exec(tail)) !== null) {
    const after = skipJsoncTrivia(tail, setupMatch.index + setupMatch[0].length, false);
    if (tail[after] === ',' || tail[after] === '}') return true;
  }
  const match = /"goal_status"\s*:\s*"([A-Za-z]+)"/.exec(tail);
  return match !== null && isGoalStatusValue(match[1]!);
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

export function withoutGoalVerdict(text: string, live = false): string {
  if (!text.includes('goal_s')) return text;
  if (live) {
    const match = matchLiveVerdictTail(text);
    if (match && isLiveVerdictTail(match.key, match.rest, match.hasClose)) {
      return text.slice(0, match.index).trimEnd();
    }
  }
  const stripped = stripGoalVerdictBlock(text);
  return stripped !== text && hasValidVerdict(text.slice(stripped.length)) ? stripped : text;
}

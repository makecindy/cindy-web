import { stripGoalVerdictBlock } from '@cindy/maker-shared/goal-verdict';

const GOAL_STATUSES = ['complete', 'continue', 'blocked', 'waiting'] as const;
const GOAL_SETUP_TRUE_RE = /"goal_setup"\s*:\s*true/g;
const LIVE_VERDICT_TAIL_RE =
  /(?:```(?:[jJ][sS][oO][nN][cC]?)?\s*)?\{\s*"(goal_status|goal_setup)"\s*:\s*([^}]*)(?:(\})\s*`{0,3}\s*)?$/;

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
    const match = LIVE_VERDICT_TAIL_RE.exec(text);
    if (
      match &&
      isLiveVerdictTail(
        match[1] as 'goal_status' | 'goal_setup',
        match[2]!,
        match[3] === '}',
      )
    ) {
      return text.slice(0, match.index).trimEnd();
    }
  }
  const stripped = stripGoalVerdictBlock(text);
  return stripped !== text && hasValidVerdict(text.slice(stripped.length)) ? stripped : text;
}

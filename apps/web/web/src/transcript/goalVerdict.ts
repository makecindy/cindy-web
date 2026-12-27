import { stripGoalVerdictBlock } from '@cindy/maker-shared/goal-verdict';

const GOAL_STATUSES = ['complete', 'continue', 'blocked', 'waiting'] as const;
const LIVE_VERDICT_TAIL_RE =
  /(?:```(?:[jJ][sS][oO][nN][cC]?)?\s*)?\{\s*"(goal_status|goal_setup)"\s*:\s*([^}]*)(?:(\})\s*`{0,3}\s*)?$/;

const JSONC_AFTER_VALUE_LIVE_RE =
  /^(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*(?:,|\/\*|\/\/|\/$|$)/;

function isGoalStatusValue(value: string): boolean {
  const lower = value.toLowerCase();
  return GOAL_STATUSES.some((status) => status === lower);
}

function hasValidVerdict(tail: string): boolean {
  if (/"goal_setup"\s*:\s*true(?=(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*[,}])/.test(tail)) {
    return true;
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
    if (rest.startsWith('true') && JSONC_AFTER_VALUE_LIVE_RE.test(rest.slice(4))) return true;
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
  return JSONC_AFTER_VALUE_LIVE_RE.test(rest.slice(closeQuote + 1));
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

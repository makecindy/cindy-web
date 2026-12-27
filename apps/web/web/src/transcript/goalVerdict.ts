import { stripGoalVerdictBlock } from '@cindy/maker-shared/goal-verdict';

const VERDICT_RE = /"goal_status"\s*:\s*"(?:complete|continue|blocked|waiting)"|"goal_setup"\s*:\s*true/i;
const LIVE_VERDICT_RE =
  /(?:```(?:jsonc?)?\s*)?\{\s*"(?:goal_status"\s*:\s*(?:"[^}]*)?|goal_setup"\s*:\s*(?:t[^}]*)?)(?:\}\s*`{0,3}\s*)?$/i;

export function withoutGoalVerdict(text: string, live = false): string {
  if (!text.includes('goal_s')) return text;
  if (live && LIVE_VERDICT_RE.test(text)) return text.replace(LIVE_VERDICT_RE, '').trimEnd();
  const stripped = stripGoalVerdictBlock(text);
  return stripped !== text && VERDICT_RE.test(text.slice(stripped.length)) ? stripped : text;
}

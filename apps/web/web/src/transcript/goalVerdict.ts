import { stripGoalVerdictBlock } from '@cindy/maker-shared/goal-verdict';

const VERDICT_FIELD_RE = /"goal_(?:status|setup)"\s*:/i;

export function withoutGoalVerdict(text: string): string {
  const stripped = stripGoalVerdictBlock(text);
  return stripped !== text && VERDICT_FIELD_RE.test(text.slice(stripped.length)) ? stripped : text;
}

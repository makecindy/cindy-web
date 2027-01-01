import { buildTaskDeepLink } from '@cindy/maker-shared/brand-identity';
import { redactSensitiveText } from '@cindy/maker-shared/error-redaction';
import type { CodedErrorTranslate } from './codedError';

export interface ErrorDiagnosisSource {
  message: string;
  details: string;
  reason?: string | null;
}

export function buildErrorDiagnosisPrompt(
  t: CodedErrorTranslate,
  executorId: string,
  sessionId: string,
  { message, details, reason }: ErrorDiagnosisSource,
): string {
  return t('thread.diagnosePrompt', {
    sessionUrl: buildTaskDeepLink(sessionId, executorId),
    message: redactSensitiveText(message).trim(),
    details: redactSensitiveText(reason ? `${details.trim()}\nreason: ${reason}` : details).trim(),
  });
}

export function addToDraft(draft: string, prompt: string): string {
  if (!draft.trim()) return prompt;
  return draft.includes(prompt) ? draft : `${draft.trimEnd()}\n\n${prompt}`;
}

import {
  isDefaultDraftSessionTitle,
  normalizeAutoTitle,
  titleRepeatsInput,
} from '@cindy/maker-shared/session-title';
import { parseThreadKey } from '../threadKey';
import type { EndpointHost } from './endpoints';

/** The host names a task after its first message, but leaves a task that starts with a goal unnamed. */
export async function nameGoalTask(
  host: Pick<EndpointHost, 'controller' | 'scopeGeneration'>,
  threadId: string,
  objective: string,
  agentKind: string | null,
): Promise<void> {
  const parsed = parseThreadKey(threadId);
  const placeholder = normalizeAutoTitle(objective);
  if (!parsed || !placeholder) return;
  const { executorId, sessionId } = parsed;
  const account = host.scopeGeneration;
  const invoke = async (channel: string, args: unknown[]) => {
    if (host.scopeGeneration !== account) throw new Error('The account changed');
    return host.controller.invoke<{ title?: string | null } | null>(executorId, channel, args);
  };
  const rename = async (title: string, replaces: string | null) => {
    const current = (await invoke('local-db:sessions:get', [sessionId]))?.title?.trim();
    if (current && current !== replaces && !isDefaultDraftSessionTitle(current)) return false;
    const options = { titleRepeatsInput: titleRepeatsInput(title, objective) };
    await invoke('local-db:sessions:patch-meta', [sessionId, { title }, options]);
    return true;
  };
  if (!(await rename(placeholder, null))) return;
  const generated = await invoke('maker:generate-title', [
    {
      message: objective,
      agentKind: !agentKind || agentKind === 'cc' ? 'claude-code' : agentKind,
      sessionId,
    },
  ]);
  const title = generated?.title?.trim();
  if (title) await rename(title, placeholder);
}

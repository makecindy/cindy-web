import { expect, it, vi } from 'vitest';
import type { EndpointHost } from './endpoints';
import { nameGoalTask } from './goalTaskTitle';

const OBJECTIVE = 'Reconnect within two seconds of wake on every network change';
const PLACEHOLDER = 'Reconnect within two seconds of wake on';

function computer(title: string, onGenerate: (task: { title: string }) => void = () => undefined) {
  const task = { title };
  const names: string[] = [];
  const invoke = vi.fn(async (_deviceId: string, channel: string, args: [string, { title: string }]) => {
    if (channel === 'local-db:sessions:get') return { ...task };
    if (channel === 'local-db:sessions:patch-meta') {
      task.title = args[1].title;
      names.push(task.title);
      return {};
    }
    onGenerate(task);
    return { title: 'Faster reconnect' };
  });
  const host = { scopeGeneration: 1, controller: { invoke } };
  return { names, task, host: host as unknown as EndpointHost };
}
const name = (host: EndpointHost) => nameGoalTask(host, 'dev-1::s-1', OBJECTIVE, 'codex');

it('names a new task after its goal, first with the goal itself', async () => {
  const { host, names } = computer('New Maker');
  await name(host);
  expect(names).toEqual([PLACEHOLDER, 'Faster reconnect']);
});

it('keeps a title given before or while the generated one was on its way', async () => {
  const named = computer('Mine');
  await name(named.host);
  expect(named.names).toEqual([]);

  const renamed = computer('New Maker', (task) => {
    task.title = 'Mine';
  });
  await name(renamed.host);
  expect(renamed.task.title).toBe('Mine');
});

it('stops naming when the account changes', async () => {
  const { host, names } = computer('New Maker', () => {
    (host as { scopeGeneration: number }).scopeGeneration = 2;
  });
  await expect(name(host)).rejects.toThrow();
  expect(names).toEqual([PLACEHOLDER]);
});

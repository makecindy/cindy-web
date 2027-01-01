// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { parseNaraOrcaTeamWorkers } from './orca';
import type { UnifiedThread } from './types';
import { useOrcaTeam } from './useOrcaTeam';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LEAD = {
  id: 'dev-1::lead',
  sessionId: 'lead',
  executorId: 'dev-1',
  executorOnline: true,
  orcaRole: 'lead',
} as UnifiedThread;

describe('useOrcaTeam', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads the team again when a change is refused', async () => {
    vi.spyOn(api, 'getOrcaCollaborationSettings').mockRejectedValue(new Error('offline'));
    const list = vi.spyOn(api, 'listOrcaWorkers').mockResolvedValue(
      parseNaraOrcaTeamWorkers([{ id: 'w', sessionId: 's', role: 'developer', label: 'dev', status: 'running' }]),
    );
    vi.spyOn(api, 'updateOrcaWorker').mockRejectedValue(new Error('[WORKER_NOT_FOUND] gone'));
    let team!: ReturnType<typeof useOrcaTeam>;
    const Probe = () => {
      team = useOrcaTeam({ leadThread: LEAD, workerVisible: false, controllerOnline: true });
      return null;
    };
    const root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
    expect(team.workers).toHaveLength(1);
    list.mockResolvedValue([]);
    await act(async () => {
      await expect(team.updateWorker(LEAD.id, 'w', { role: 'tester' })).rejects.toThrow('WORKER_NOT_FOUND');
    });
    expect(team.workers).toEqual([]);
    act(() => root.unmount());
  });
});

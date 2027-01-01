// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../../api';
import type { RunnerMetaResponse } from '../../types';
import { useRosterRetry } from './useRosterRetry';

const META = {} as RunnerMetaResponse;
const applyMetaState = vi.fn();
const setRosterLoadError = vi.fn();

function Probe({ enabled = true, executorId = 'dev-1' }: { enabled?: boolean; executorId?: string }) {
  useRosterRetry({ enabled, accountScope: 'acct', executorId, applyMetaState, setRosterLoadError });
  return null;
}

describe('useRosterRetry', () => {
  let root: Root;
  let answer: (meta: RunnerMetaResponse) => void;
  const catalogs = vi.spyOn(api, 'getRunnerRemoteCatalogs');

  beforeEach(async () => {
    vi.useFakeTimers();
    catalogs.mockReset().mockResolvedValue(undefined as never);
    applyMetaState.mockReset();
    vi.spyOn(api, 'getRunnerMeta').mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    root = createRoot(document.createElement('div'));
    act(() => root.render(<Probe />));
    await act(() => vi.advanceTimersByTimeAsync(2_000));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it('still reads the shared models when the error clears before its own answer', async () => {
    act(() => root.render(<Probe enabled={false} />));
    await act(async () => answer(META));
    expect(catalogs).toHaveBeenCalledWith('dev-1');
    expect(applyMetaState).not.toHaveBeenCalled();
  });

  it('reads nothing more for a computer that is no longer chosen', async () => {
    act(() => root.render(<Probe executorId="dev-2" />));
    await act(async () => answer(META));
    expect(catalogs).not.toHaveBeenCalled();
  });
});

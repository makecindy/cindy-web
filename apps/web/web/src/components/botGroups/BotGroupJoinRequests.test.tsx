// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BotGroupRemoteChatData } from '@cindy/maker-shared/botGroupChat';
import { I18nProvider } from '../../i18n';
import type { BotGroupJoinRequest } from '../../net/botGroups';
import { BotGroupJoinRequests } from './BotGroupJoinRequests';

const request = (name: string) => ({ id: name, displayName: name }) as BotGroupJoinRequest;

describe('BotGroupJoinRequests', () => {
  let root: Root;
  let container: HTMLDivElement;
  let answers: Array<{
    resolve: (requests: BotGroupJoinRequest[]) => void;
    reject: (error: Error) => void;
  }>;
  const list = vi.fn(
    () => new Promise<BotGroupJoinRequest[]>((resolve, reject) => answers.push({ resolve, reject })),
  );
  /** Every chat message makes a new group object. */
  const change = (version = 0) =>
    act(async () =>
      root.render(
        <I18nProvider>
          <BotGroupJoinRequests
            group={{} as BotGroupRemoteChatData}
            list={list}
            version={version}
            locked={false}
            step={vi.fn()}
          />
        </I18nProvider>,
      ),
    );
  const answer = (...names: string[]) =>
    act(async () => answers.at(-1)!.resolve(names.map(request)));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    vi.useFakeTimers();
    list.mockClear();
    answers = [];
    container = document.createElement('div');
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  it('reads once at a time while the group keeps changing, then once more', async () => {
    await change();
    await change();
    await change(1);
    expect(list).toHaveBeenCalledTimes(1);
    await answer('Ines');
    expect(list).toHaveBeenCalledTimes(2);
    // That list is older than the last decision, so nothing can be answered from it.
    expect(container.querySelector('button')!.disabled).toBe(true);
    await answer('Tom');
    expect(list).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Tom');
    expect(container.querySelector('button')!.disabled).toBe(false);
  });

  it('does not call the list empty when it could not be read again', async () => {
    await change();
    await answer();
    expect(container.textContent).toContain('No pending join requests.');
    await change();
    await act(async () => answers.at(-1)!.reject(new Error('offline')));
    expect(container.textContent).not.toContain('No pending join requests.');
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    await answer('Ines');
    expect(container.textContent).toContain('Ines');
  });

  it('stops reading when it is closed', async () => {
    await change();
    await change();
    await act(async () => root.render(null));
    await answer('Ines');
    expect(list).toHaveBeenCalledTimes(1);
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';
import { api } from '../api';
import { I18nProvider } from '../i18n';
import { EMPTY_STREAMING } from '../streamingReconcile';
import type { RawMessage, UnifiedThread } from '../types';
import * as reader from '../voice/replyReader';
import { ThreadView } from './ThreadView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const THREAD = {
  id: 'dev-1::sess-1',
  sessionId: 'sess-1',
  executorId: 'dev-1',
  executorOnline: true,
  title: 'Plan',
  workingDir: '/work',
  agentKind: 'claude-code',
  status: 'active',
  createdAt: 1_000,
  updatedAt: 2_000,
} as UnifiedThread;
const MESSAGES: RawMessage[] = [
  { id: 'u1', clientId: 'u1', role: 'user', content: 'Ask', createdAt: 1 },
  { id: 'a1', clientId: 'a1', role: 'assistant', content: 'All green.', createdAt: 2 },
];

it('stops reading when another view covers the task', async () => {
  vi.spyOn(api, 'voiceRequest').mockResolvedValue({ available: false, readAloud: true });
  const start = vi.spyOn(reader, 'startReplyReading').mockImplementation(() => undefined);
  const stop = vi.spyOn(reader, 'stopReplyReading').mockImplementation(() => undefined);
  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  onTestFinished(() => {
    act(() => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  });
  const show = (covered: boolean) =>
    act(async () =>
      root.render(
        <I18nProvider initialLocale="en">
          <ThreadView
            activeThread={THREAD}
            covered={covered}
            featureTabs={[]}
            activeTabId="chat"
            messages={MESSAGES}
            streaming={EMPTY_STREAMING}
            pendingInteractions={[]}
            inTurn={false}
            loadingMessages={false}
            shortcuts={{ sendMessage: 'Enter', closeTab: 'Mod+W' }}
            onSelectTab={() => undefined}
            onCloseTab={() => undefined}
            onSend={async () => undefined}
            onAbort={async () => undefined}
          />
        </I18nProvider>,
      ),
    );

  await show(false);
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Read aloud"]')!.click());
  expect(start).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
  await show(true);
  expect(stop).toHaveBeenCalledWith(start.mock.calls[0]![0]);
  await show(false);
  expect(api.voiceRequest).toHaveBeenCalledOnce();
});

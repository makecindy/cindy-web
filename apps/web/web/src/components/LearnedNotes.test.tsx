// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { I18nProvider } from '../i18n';
import { BuddyLookupContext } from '../messageLinks';
import { buildTranscriptItems } from '../transcriptModel';
import type { BuddyProfile, RawMessage } from '../types';
import { TranscriptItemRow } from './thread/TranscriptItemRow';

const memory = (title: string, patch: Record<string, unknown> = {}) => ({
  kind: 'memory',
  key: `${title}.md`,
  title,
  action: 'created',
  ...patch,
});
const skill = (title: string, action = 'created') => ({ kind: 'skill', key: title, title, action });

const cindy = {
  id: 'buddy:cindy',
  botId: 'bot-studio',
  executorId: 'studio',
  memberKeys: [
    { executorId: 'studio', botId: 'bot-studio' },
    { executorId: 'laptop', botId: 'bot-laptop' },
  ],
} as BuddyProfile;

describe('what a reply saved', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  function render(
    agentMeta: Record<string, unknown> | null,
    {
      companionId = 'bot-laptop',
      isBuddyThread = true,
      buddies = [cindy],
    }: { companionId?: string | null; isBuddyThread?: boolean; buddies?: BuddyProfile[] } = {},
  ) {
    const messages: RawMessage[] = [
      { id: 'm1', clientId: 'reply', role: 'assistant', content: 'Done.', createdAt: 1, agentMeta },
    ];
    const item = buildTranscriptItems(messages).find((entry) => entry.kind === 'assistant')!;
    act(() => {
      root.render(
        <I18nProvider>
          <BuddyLookupContext.Provider value={buddies}>
            <TranscriptItemRow
              item={item}
              executorId="laptop"
              executorOnline
              visible
              onPreviewImage={() => undefined}
              isBuddyThread={isBuddyThread}
              companionId={companionId}
            />
          </BuddyLookupContext.Provider>
        </I18nProvider>,
      );
    });
  }

  const rows = () =>
    [...container.querySelectorAll('.nara-learned-note')].map((row) => [row.textContent, row.getAttribute('href')]);

  it('links the buddy’s own memories to that computer’s memory settings, and nothing else', () => {
    render({
      botLearning: [
        skill('Daily recap', 'updated'),
        skill('Release notes'),
        memory('Quiet hours', { scope: 'user' }),
        memory('Short recaps'),
        memory('Deploy check', { action: 'updated' }),
        { kind: 'memory', key: 'broken' },
      ],
    });
    expect(rows()).toEqual([
      ['Remembered: Short recaps · Deploy check', '/buddies/cindy/settings/memory?device=laptop'],
      ['Remembered: Quiet hours', null],
      ['Created skill: Release notes', null],
      ['Updated skill: Daily recap', null],
    ]);
  });

  it('appears when the computer adds the receipt to a reply already on screen', () => {
    render(null);
    expect(rows()).toEqual([]);
    render({ botLearning: [memory('Short recaps')] });
    expect(rows()).toHaveLength(1);
    render({ botLearning: [memory('Short recaps'), memory('Deploy check')] });
    expect(rows()[0]![0]).toBe('Remembered: Short recaps · Deploy check');
  });

  it('does not link a user-only memory or a buddy this account does not have', () => {
    render({ botLearning: [memory('Quiet hours', { scope: 'user' })] });
    expect(rows()).toEqual([['Remembered: Quiet hours', null]]);
    render({ botLearning: [memory('Short recaps')] }, { buddies: [] });
    expect(rows()).toEqual([['Remembered: Short recaps', null]]);
  });

  it('still shows everything when the computer did not say which buddy it is', () => {
    render({ botLearning: [memory('Short recaps'), skill('Daily recap')] }, { companionId: null });
    expect(rows()).toEqual([
      ['Remembered: Short recaps', null],
      ['Created skill: Daily recap', null],
    ]);
  });

  it('shows saved memories, not skills, in an ordinary task', () => {
    render({ botLearning: [memory('Repo uses pnpm', { scope: 'project' }), skill('Daily recap')] }, { isBuddyThread: false });
    expect(rows()).toEqual([['Remembered: Repo uses pnpm', null]]);
  });

  it('leaves an attempt that failed alone', () => {
    render({ botLearning: [memory('Short recaps')], failedSamplingAttempt: { reason: 'overloaded' } });
    expect(rows()).toEqual([]);
  });
});

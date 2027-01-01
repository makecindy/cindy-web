// @vitest-environment jsdom
import { StrictMode, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  BOT_GROUP_CHAT_PRIMITIVE,
  type BotGroupRemoteChatData,
} from '@cindy/maker-shared/botGroupChat';
import { api } from '../../api';
import {
  DEMO_HOUSEHOLD_GROUP_ID,
  DEMO_SQUAD_GROUP_ID,
  createDemoBotGroups,
} from '../../dev/demoBotGroups';
import { groupDrafts } from '../../groupDrafts';
import { I18nProvider } from '../../i18n';
import { botGroupResourceRef } from '../../net/botGroups';
import { groupConversationId, listOutbox } from '../../outbox';
import {
  beginAccountStoreSignOut,
  endAccountStoreSignOut,
  invalidateAccountStores,
  invalidateAllAccountStores,
} from '../../scopedStorage';
import type { RunnerDevice } from '../../types';
import { BotGroupChatView } from './BotGroupChatView';

const RUNNER: RunnerDevice = {
  deviceId: 'runner-studio',
  name: 'Mac Studio',
  platform: 'darwin',
  online: true,
  remoteControlEnabled: true,
  linked: true,
  rttMs: 18,
};
const SCOPE = 'me';

describe('what is written in a group but not sent', () => {
  let container: HTMLDivElement;
  let root: Root;
  let demo: ReturnType<typeof createDemoBotGroups>;
  let patch: Partial<BotGroupRemoteChatData>;
  let sent: Record<string, unknown>[];
  let refuseSend: boolean;
  const onToast = vi.fn();
  const discard = vi.fn(async () => undefined);

  const settle = async (ticks = 5) => {
    for (let i = 0; i < ticks; i += 1) {
      await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
    }
  };
  const show = async (
    groupId = DEMO_HOUSEHOLD_GROUP_ID,
    scope = SCOPE,
    runners: RunnerDevice[] = [RUNNER],
    strict = false,
  ) => {
    const view = (
      <I18nProvider initialLocale="en">
        <BotGroupChatView
          authenticated
          accountScope={scope}
          groupId={groupId}
          unifiedGroup={null}
          buddies={[]}
          runners={runners}
          sendMode="enter"
          isMobile={false}
          onToast={onToast}
        />
      </I18nProvider>
    );
    act(() => root.render(strict ? <StrictMode>{view}</StrictMode> : view));
    await settle();
  };
  const box = () => container.querySelector<HTMLTextAreaElement>('textarea.nara-bg-textarea')!;
  const quoted = () => container.querySelector('.nara-bg-composer-quote')?.textContent ?? null;
  const quoteButtons = () => [
    ...container.querySelectorAll<HTMLButtonElement>('button[aria-label="Quote"]'),
  ];
  const type = async (value: string, enter = false) => {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), value);
      box().setSelectionRange(value.length, value.length);
      box().dispatchEvent(new Event('input', { bubbles: true }));
    });
    await settle(2);
    if (!enter) return;
    act(() =>
      void box().dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }),
      ),
    );
    await settle();
  };
  const attach = async (name: string) => {
    const picker = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, 'files', { configurable: true, value: [new File(['x'], name)] });
    await act(async () => void picker.dispatchEvent(new Event('change', { bubbles: true })));
    await settle(2);
  };
  const editFailed = async () => {
    act(() =>
      container.querySelector<HTMLButtonElement>('.is-failed .nara-outbox-marker.is-failed')!.click(),
    );
    act(() =>
      [...document.querySelectorAll<HTMLButtonElement>('.nara-outbox-menu [role="menuitem"]')]
        .find((item) => item.textContent === 'Edit')!
        .click(),
    );
    await settle();
  };

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.clear();
    invalidateAllAccountStores();
    onToast.mockReset();
    discard.mockClear();
    patch = {};
    sent = [];
    refuseSend = false;
    Element.prototype.scrollTo = vi.fn() as typeof Element.prototype.scrollTo;
    Element.prototype.scrollIntoView = vi.fn();
    demo = createDemoBotGroups('default', () => undefined);
    vi.spyOn(api, 'retainBotGroupView').mockReturnValue(() => undefined);
    vi.spyOn(api, 'subscribeEvents').mockReturnValue(() => undefined);
    vi.spyOn(api, 'fetchRemoteMedia').mockRejectedValue(new Error('offline'));
    vi.spyOn(api, 'discardUploadedAttachment').mockImplementation(discard);
    vi.spyOn(api, 'uploadAttachment').mockImplementation(async (_device, file) => ({
      id: file.name,
      name: file.name,
      originalName: file.name,
      ext: 'txt',
      mimeType: 'text/plain',
      category: 'text',
      path: `/${file.name}`,
      sha256: 'abc',
      size: 1,
    }));
    vi.spyOn(api, 'remoteResourceGet').mockImplementation(async (deviceId, req) => {
      const answer = demo.handleGet(deviceId, req)!;
      const [block] = answer.blocks;
      return {
        ...answer,
        blocks: [{ ...block!, data: { ...(block!.data as object), ...patch } }],
      } as typeof answer;
    });
    vi.spyOn(api, 'remoteResourceInvoke').mockImplementation(async (deviceId, req) => {
      if (req.actionId === 'send') {
        sent.push(req.input as Record<string, unknown>);
        if (refuseSend) throw new Error('Group is busy');
      }
      return demo.handleInvoke(deviceId, req);
    });
    container = document.body.appendChild(document.createElement('div'));
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    demo.dispose();
    invalidateAllAccountStores();
    vi.restoreAllMocks();
    delete (Element.prototype as Partial<Element>).scrollTo;
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });

  it('waits in its own group, with its quote and files, until it is sent', async () => {
    await show();
    act(() => quoteButtons()[0]!.click());
    await type('Half a thought');
    await attach('list.txt');
    const quote = quoted();
    expect(quote).not.toBeNull();

    await show(DEMO_SQUAD_GROUP_ID);
    expect(box().value).toBe('');
    expect(quoted()).toBeNull();
    expect(container.textContent).not.toContain('list.txt');
    await show(DEMO_HOUSEHOLD_GROUP_ID, 'someone-else');
    expect(box().value).toBe('');
    expect(quoted()).toBeNull();

    act(() => root.unmount());
    root = createRoot(container);
    await show();
    expect(box().value).toBe('Half a thought');
    expect(quoted()).toBe(quote);
    expect(container.textContent).toContain('list.txt');
    expect(discard).not.toHaveBeenCalled();
    expect(api.uploadAttachment).toHaveBeenCalledOnce();

    await type('Half a thought, finished', true);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ text: 'Half a thought, finished' });
    expect(sent[0]!.quote).toBeTruthy();
    expect(sent[0]!.attachments).toHaveLength(1);
    await show(DEMO_SQUAD_GROUP_ID);
    await show();
    expect(box().value).toBe('');
    expect(quoted()).toBeNull();
  });

  it('goes with the account that signs out', async () => {
    await show();
    await type('Private');
    await attach('secret.txt');
    await show(DEMO_SQUAD_GROUP_ID);
    await type('Also private');
    expect(groupDrafts.read(SCOPE, DEMO_HOUSEHOLD_GROUP_ID)?.text).toBe('Private');

    expect(discard).not.toHaveBeenCalled();
    beginAccountStoreSignOut(SCOPE);
    invalidateAccountStores(SCOPE);
    expect(discard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'secret.txt' }));
    act(() => root.render(null));
    endAccountStoreSignOut(SCOPE);
    expect(groupDrafts.read(SCOPE, DEMO_HOUSEHOLD_GROUP_ID)).toBeUndefined();
    expect(groupDrafts.read(SCOPE, DEMO_SQUAD_GROUP_ID)).toBeUndefined();
  });

  it('keeps a failed message when another quote is chosen already', async () => {
    refuseSend = true;
    await show();
    act(() => quoteButtons()[0]!.click());
    await type('Did not arrive', true);
    const conversation = groupConversationId(DEMO_HOUSEHOLD_GROUP_ID);
    expect(listOutbox(SCOPE, conversation)).toHaveLength(1);

    act(() => quoteButtons()[1]!.click());
    const chosen = quoted();
    await editFailed();
    expect(onToast).toHaveBeenCalledExactlyOnceWith(
      'Send or clear what’s in the input first, then edit this message.',
      'info',
    );
    expect(listOutbox(SCOPE, conversation)).toHaveLength(1);
    expect(quoted()).toBe(chosen);
    expect(box().value).toBe('');

    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Remove quote"]')!.click());
    await editFailed();
    expect(listOutbox(SCOPE, conversation)).toHaveLength(0);
    expect(box().value).toBe('Did not arrive');
    expect(quoted()).not.toBeNull();
  });

  it('does not quote in a group of topics', async () => {
    await show();
    act(() => quoteButtons()[0]!.click());
    await type('A new topic');
    await show(DEMO_SQUAD_GROUP_ID);
    patch = { chatMode: 'topic', topicPostPermission: 'all' };
    await show();
    expect(box().value).toBe('A new topic');
    expect(quoted()).toBeNull();
    expect(quoteButtons()).toHaveLength(0);
    await type('A new topic', true);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.quote).toBeUndefined();
    patch = {};
    await show(DEMO_SQUAD_GROUP_ID);
    await show();
    expect(quoteButtons().length).toBeGreaterThan(0);
    expect(quoted()).toBeNull();
  });

  it('says that @Everyone wakes no buddy, where there is a way to wake them', async () => {
    await show();
    await type('@Everyone dinner at seven', true);
    expect(onToast).toHaveBeenCalledExactlyOnceWith(
      '@Everyone only notifies people. Use @All buddies to wake all buddies.',
      'info',
    );
    onToast.mockReset();
    await type('@Everyone @Cindy dinner at seven', true);
    await type('Dinner at seven', true);
    expect(onToast).not.toHaveBeenCalled();

    patch = { allowMentionAllBots: false };
    await show(DEMO_SQUAD_GROUP_ID);
    await show();
    await type('@Everyone dinner at eight', true);
    expect(onToast).not.toHaveBeenCalled();
    expect(sent).toHaveLength(4);
  });

  it('keeps uploaded draft attachments while the host is transiently offline and discards only once in StrictMode', async () => {
    await show(DEMO_HOUSEHOLD_GROUP_ID, SCOPE, [RUNNER], true);
    await attach('keep.txt');
    expect(container.textContent).toContain('keep.txt');
    expect(discard).not.toHaveBeenCalled();

    // Host goes transiently offline (`executorId === null`) — must keep the draft upload intact.
    await show(DEMO_HOUSEHOLD_GROUP_ID, SCOPE, [{ ...RUNNER, online: false }], true);
    expect(container.textContent).toContain('keep.txt');
    expect(discard).not.toHaveBeenCalled();

    // Re-mounting while still offline preserves the uploaded attachment instead of discarding it.
    act(() => root.unmount());
    root = createRoot(container);
    await show(DEMO_HOUSEHOLD_GROUP_ID, SCOPE, [{ ...RUNNER, online: false }], true);
    expect(discard).not.toHaveBeenCalled();

    // Host recovers, attachment reappears without re-uploading, and removing discards once in StrictMode.
    await show(DEMO_HOUSEHOLD_GROUP_ID, SCOPE, [RUNNER], true);
    expect(container.textContent).toContain('keep.txt');
    expect(api.uploadAttachment).toHaveBeenCalledOnce();
    const removeBtn = container.querySelector<HTMLButtonElement>('.nara-bg-composer-att-rm')!;
    expect(removeBtn).not.toBeNull();
    act(() => removeBtn.click());
    await settle(2);
    expect(container.textContent).not.toContain('keep.txt');
    expect(discard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'keep.txt' }));

    // Switching to a different online host device discards the prior device's upload once in StrictMode.
    discard.mockClear();
    await attach('switch.txt');
    expect(container.textContent).toContain('switch.txt');
    await show(
      DEMO_HOUSEHOLD_GROUP_ID,
      SCOPE,
      [{ ...RUNNER, deviceId: 'runner-other', name: 'Other Mac' }],
      true,
    );
    expect(container.textContent).not.toContain('switch.txt');
    expect(discard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'switch.txt' }));
  });
});

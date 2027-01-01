import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { vi } from 'vitest';
import type { RemoteActionInvokeRequest } from '@cindy/device-link';
import { BOT_GROUP_REMOTE_COLLECTION_ID } from '@cindy/maker-shared/botGroupChat';
import { api } from '../web/src/api';
import { BotGroupChatView } from '../web/src/components/botGroups/BotGroupChatView';
import { createDemoBotGroups } from '../web/src/dev/demoBotGroups';
import { I18nProvider } from '../web/src/i18n';
import { buildBotGroupClientDescriptor, buildUnifiedBotGroups } from '../web/src/net/botGroups';
import type { NaraEvent, RunnerDevice } from '../web/src/types';

const DEVICE_ID = 'runner-studio';

export const STUDIO: RunnerDevice = {
  deviceId: DEVICE_ID,
  name: 'Mac Studio',
  platform: 'darwin',
  online: true,
  remoteControlEnabled: true,
  linked: true,
  rttMs: 18,
};

export interface GroupActionCall {
  actionId: string;
  input: Record<string, unknown>;
}

/** The group view against the demo computer. `answer` may refuse, delay or drop single actions. */
export function createBotGroupHost() {
  const demo = createDemoBotGroups('default', () => undefined, () => [
    { id: 'bot-dash', name: 'Dash' },
  ]);
  const calls: GroupActionCall[] = [];
  let answer: ((call: GroupActionCall, run: () => unknown) => unknown) | null = null;
  let container: HTMLDivElement;
  let root: Root;

  const invoke = async (deviceId: string, req: RemoteActionInvokeRequest) => {
    const call = { actionId: req.actionId, input: (req.input ?? {}) as Record<string, unknown> };
    const onlyReads = call.actionId === 'mask-mentions' && !call.input.readIds;
    if (call.actionId !== 'read' && !onlyReads) calls.push(call);
    const run = () => demo.handleInvoke(deviceId, req);
    return (answer ? await answer(call, run) : run()) as ReturnType<typeof run>;
  };

  return {
    demo,
    calls,
    get container() {
      return container;
    },
    setAnswer(next: typeof answer) {
      answer = next;
    },
    mount() {
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
      Element.prototype.scrollTo ??= () => undefined;
      Element.prototype.scrollIntoView ??= () => undefined;
      vi.spyOn(api, 'retainBotGroupView').mockReturnValue(() => undefined);
      vi.spyOn(api, 'subscribeEvents').mockImplementation((_listener: (e: NaraEvent) => void) => () => undefined);
      vi.spyOn(api, 'fetchRemoteMedia').mockRejectedValue(new Error('offline-test'));
      vi.spyOn(api, 'remoteResourceGet').mockImplementation(async (deviceId, req) =>
        demo.handleGet(deviceId, req),
      );
      vi.spyOn(api, 'remoteResourceInvoke').mockImplementation(invoke);
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
    },
    unmount() {
      act(() => root.unmount());
      container.remove();
      demo.dispose();
      vi.restoreAllMocks();
    },
    async flush(ticks = 4) {
      for (let i = 0; i < ticks; i += 1) {
        await act(async () => {
          await new Promise((resolve) => setTimeout(resolve, 10));
        });
      }
    },
    async show(
      groupId: string,
      props: Partial<Parameters<typeof BotGroupChatView>[0]> = {},
    ) {
      const { items } = demo.handleList(DEVICE_ID, {
        client: buildBotGroupClientDescriptor('en'),
        collectionId: BOT_GROUP_REMOTE_COLLECTION_ID,
        limit: 200,
      });
      const groups = buildUnifiedBotGroups(
        items.map((item) => ({ deviceId: DEVICE_ID, deviceName: STUDIO.name, item, fetchedAt: 0 })),
        [STUDIO],
      );
      act(() => {
        root.render(
          createElement(
            I18nProvider,
            null,
            createElement(BotGroupChatView, {
              authenticated: true,
              accountScope: 'group-host-test',
              groupId,
              unifiedGroup: groups.find((group) => group.id === groupId) ?? null,
              buddies: [],
              runners: [STUDIO],
              sendMode: 'enter',
              isMobile: false,
              ...props,
            }),
          ),
        );
      });
      await this.flush(6);
    },
    /** A button, menu row or link by its name, anywhere on the page. */
    find(name: string, within: ParentNode = document) {
      return [
        ...within.querySelectorAll<HTMLElement>('button, a, [role="menuitem"], [role="switch"], input'),
      ].find(
        (item) => (item.getAttribute('aria-label') ?? item.textContent ?? '').trim() === name,
      );
    },
    async press(name: string, within: ParentNode = document) {
      const target = this.find(name, within);
      if (!target) throw new Error(`No control named ${name}`);
      await act(async () => target.click());
      await this.flush();
    },
    async type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
      const proto = field instanceof HTMLInputElement ? HTMLInputElement : HTMLTextAreaElement;
      act(() => {
        Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(field, value);
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await this.flush(1);
    },
  };
}

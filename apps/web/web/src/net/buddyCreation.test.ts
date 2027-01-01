import { afterEach, describe, expect, it, vi } from 'vitest';
import { BOT_GROUP_REMOTE_COLLECTION_ID } from '@cindy/maker-shared/botGroupChat';
import { createDemoBuddySettings } from '../dev/demoBuddySettings';
import { createDemoBotGroups } from '../dev/demoBotGroups';
import {
  duplicateBuddy,
  creationTarget,
  createBuddy,
  createGroup,
  invitationStage,
} from './buddyCreation';
import { readBuddyCreateForm, retryBuddyInvitation } from './buddySettings';
import type { RemoteCollectionItem } from '@cindy/device-link';
import type { BuddyProfile } from '../types';

const device = 'runner-studio';
const locale = 'zh-CN';
const input = { name: 'Nara', avatarImageBase64: 'abc', requestId: 'abc-def-0123456789' };

function setup(scenario: 'default' | 'legacy' = 'default') {
  const conversation = vi.fn();
  const bots = createDemoBuddySettings(scenario, Date.now(), vi.fn(), undefined, conversation);
  const groups = createDemoBotGroups(scenario, vi.fn(), bots.listRawBots);
  const transport: NonNullable<Parameters<typeof createGroup>[4]> = {
    remoteResourceList: async (id, req) => groups.handleList(id, req),
    remoteResourceManifest: async (id) => {
      const manifest = bots.handleManifest(id);
      return { ...manifest, collections: [...manifest.collections, groups.collectionDescriptor] };
    },
    remoteResourceGet: async (id, req) =>
      req.ref.collectionId === BOT_GROUP_REMOTE_COLLECTION_ID
        ? groups.handleGet(id, req)
        : bots.handleGet(id, req),
    remoteResourceInvoke: async (id, req) =>
      req.collectionId === BOT_GROUP_REMOTE_COLLECTION_ID
        ? groups.handleInvoke(id, req)
        : bots.handleInvoke(id, req),
  };
  return { transport, conversation, groups, bots };
}
afterEach(() => {
  vi.useRealTimers();
});
describe('remote creation', () => {
  it('advances demo reply time only for a reply to the main conversation on its own device', () => {
    const { bots } = setup();
    const before = bots.listRawBots(device);
    const at = Date.now();
    const session = 'sess-buddy-clara-main';
    bots.recordReply(device, 'ordinary-task', at);
    bots.recordReply('runner-linux', session, at);
    expect(bots.listRawBots(device)).toEqual(before);
    bots.recordReply(device, session, at);
    expect(bots.listRawBots(device).find((row) => row.id === 'bot-clara')?.lastReplyAt).toBe(at);
  });

  it('requires enabled actions and a form issued for the create resource', async () => {
    const { transport } = setup();
    expect(await creationTarget(device, locale, transport)).toEqual({
      deviceId: device,
      buddy: true,
      group: true,
    });
    expect((await creationTarget(device, locale, setup('legacy').transport)).buddy).toBe(false);
    const get = transport.remoteResourceGet;
    transport.remoteResourceGet = async (id, req) => {
      const resource = (await get(id, req))!;
      return { ...resource, ref: { ...resource.ref, id: 'other' } };
    };
    await expect(readBuddyCreateForm(device, locale, transport)).rejects.toMatchObject({
      code: 'UNSUPPORTED_CAPABILITY',
    });
  });
  it('refreshes a spent form once, keeping the same request id and a single result', async () => {
    vi.useFakeTimers();
    const { transport, conversation, bots } = setup();
    const get = vi.spyOn(transport, 'remoteResourceGet');
    const form = await readBuddyCreateForm(device, locale, transport);
    const id = await createBuddy(device, locale, form, input, transport);
    expect(await createBuddy(device, locale, form, input, transport)).toBe(id);
    expect(get).toHaveBeenCalledTimes(2);
    expect(bots.listRawBots(device).filter((row) => row.id === id)).toHaveLength(1);
    expect(await invitationStage(device, id, locale, transport)).toBe('preparing');
    await vi.advanceTimersByTimeAsync(3000);
    expect(conversation).toHaveBeenCalledOnce();
    expect(await invitationStage(device, id, locale, transport)).toBe('ready');
  });
  it('retries a failed invitation through settings without creating another buddy', async () => {
    vi.useFakeTimers();
    const { transport, conversation, bots } = setup();
    const id = await createBuddy(
      device,
      locale,
      await readBuddyCreateForm(device, locale, transport),
      { ...input, name: 'demo-fail' },
      transport,
    );
    await vi.advanceTimersByTimeAsync(3000);
    const session = () => bots.listRawBots(device).find((bot) => bot.id === id)?.canonicalSessionId;
    const existing = session();
    expect(existing).toBeTruthy();
    expect(conversation).toHaveBeenCalledWith(device, id, existing, 'demo-fail', false);
    expect(await invitationStage(device, id, locale, transport)).toBe('failed');
    await retryBuddyInvitation(device, id, locale, transport);
    expect(session()).toBe(existing);
    expect(await invitationStage(device, id, locale, transport)).toBe('preparing');
    await vi.advanceTimersByTimeAsync(3000);
    expect(conversation).toHaveBeenCalledTimes(2);
    expect(conversation).toHaveBeenLastCalledWith(device, id, existing, 'demo-fail', true);
    expect(await invitationStage(device, id, locale, transport)).toBe('ready');
  });
  it('rejects invalid portraits and asks for a model when no default is available', async () => {
    const { transport } = setup();
    const other = 'runner-linux';
    const form = await readBuddyCreateForm(other, locale, transport);
    const invoke = vi.spyOn(transport, 'remoteResourceInvoke');
    await expect(
      createBuddy(
        other,
        locale,
        form,
        { ...input, avatarImageBase64: 'a'.repeat(55001) },
        transport,
      ),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    await expect(createBuddy(other, locale, form, input, transport)).rejects.toMatchObject({
      code: 'MODEL_REQUIRED',
    });
    expect(invoke).not.toHaveBeenCalled();
  });
  it('checks normalized names on the selected device only', () => {
    const buddies = [{ name: 'Ｃlara', executorId: device, botId: 'b' }] as BuddyProfile[];
    expect(duplicateBuddy(buddies, device, ' clara ')).toBe(true);
    expect(duplicateBuddy(buddies, 'runner-linux', 'clara')).toBe(false);
  });
  it('creates a group with local members and refuses duplicate or out of range member lists', async () => {
    const { transport, groups } = setup();
    const invoke = vi.spyOn(transport, 'remoteResourceInvoke');
    for (const ids of [[], ['b', 'b'], Array.from({ length: 7 }, (_, i) => String(i))])
      await expect(createGroup(device, locale, 'Nara', ids, transport)).rejects.toMatchObject({
        code: 'INVALID_PARAMS',
      });
    await expect(
      createGroup(device, locale, 'a'.repeat(41), ['b'], transport),
    ).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    expect(invoke).not.toHaveBeenCalled();
    const id = await createGroup(device, locale, ' Nara ', ['bot-cindy', 'bot-clara'], transport);
    expect(
      groups
        .handleList(device, {
          collectionId: BOT_GROUP_REMOTE_COLLECTION_ID,
          client: invoke.mock.calls[0]![1].client,
        })
        .items.find((item) => item.ref.id === id)?.display.title,
    ).toBe('Nara');
  });
  describe('when the answer to a group creation is lost', () => {
    const create = (transport: ReturnType<typeof setup>['transport'], name = 'Nara') =>
      createGroup(device, locale, name, ['bot-clara', 'bot-cindy'], transport);
    const lost = () => Object.assign(new Error('RPC_TIMEOUT'), { inFlight: true });
    const settle = async <T>(result: Promise<T>) => {
      const settled = result.catch((error: unknown) => error);
      await vi.runAllTimersAsync();
      return settled;
    };

    it('opens the group that appeared and sends nothing again', async () => {
      vi.useFakeTimers();
      const { transport, groups } = setup();
      const older = await create(transport);
      const run = transport.remoteResourceInvoke;
      const invoke = vi.spyOn(transport, 'remoteResourceInvoke').mockImplementation(async (...args) => {
        await run(...args);
        throw lost();
      });
      const id = await settle(create(transport));
      expect(id).not.toBe(older);
      expect(
        groups.handleList(device, { collectionId: BOT_GROUP_REMOTE_COLLECTION_ID } as never).items,
      ).toContainEqual(expect.objectContaining({ ref: expect.objectContaining({ id }) }));
      expect(invoke).toHaveBeenCalledOnce();
    });

    it('leaves a group alone that somebody else made with one more buddy', async () => {
      vi.useFakeTimers();
      const { transport } = setup();
      const run = transport.remoteResourceInvoke;
      const other = (...[id, req]: Parameters<typeof run>) =>
        run(id, {
          ...req,
          input: { name: 'Nara', botIds: ['bot-clara', 'bot-cindy', 'bot-dash'] },
        } as typeof req);
      let arrives = false;
      vi.spyOn(transport, 'remoteResourceInvoke').mockImplementation(async (...args) => {
        await other(...args);
        if (arrives) await run(...args);
        throw lost();
      });
      expect(await settle(create(transport))).toMatchObject({ code: 'UNCONFIRMED' });

      arrives = true;
      const id = await settle(create(transport));
      expect(id).toEqual(expect.any(String));
      const group = await transport.remoteResourceGet(device, {
        client: {} as never,
        ref: { collectionId: BOT_GROUP_REMOTE_COLLECTION_ID, kind: 'bot-group', id: id as string },
      });
      expect(JSON.stringify(group)).not.toContain('bot-dash');
    });

    it('finds a group that the computer finishes late', async () => {
      vi.useFakeTimers();
      const { transport } = setup();
      const run = transport.remoteResourceInvoke;
      let id = '';
      vi.spyOn(transport, 'remoteResourceInvoke').mockImplementation(async (...args) => {
        setTimeout(() => {
          void run(...args).then((answer) => {
            const effect = answer!.effects.find((item) => item.kind === 'navigate');
            id = (effect as { target: { ref: { id: string } } }).target.ref.id;
          });
        }, 3_000);
        throw lost();
      });
      expect(await settle(create(transport))).toBe(id);
      expect(id).not.toBe('');
    });

    it.each([
      ['no group appears', () => []],
      [
        'the new groups do not match',
        (item: RemoteCollectionItem) => [
          { ...item, ref: { ...item.ref, id: 'renamed' }, display: { ...item.display, title: 'Other' } },
          { ...item, ref: { ...item.ref, id: 'strangers' }, links: [] },
        ],
      ],
      [
        'two groups match',
        (item: RemoteCollectionItem) =>
          ['one', 'two'].map((id) => ({ ...item, ref: { ...item.ref, id } })),
      ],
      [
        'the list is cut off',
        (item: RemoteCollectionItem) =>
          Array.from({ length: 200 }, (_, index) => ({ ...item, ref: { ...item.ref, id: `${index}` } })),
      ],
    ])('stays unconfirmed when %s', async (_case, appear) => {
      vi.useFakeTimers();
      const { transport } = setup();
      const model = await create(transport);
      const list = transport.remoteResourceList;
      let appeared = false;
      transport.remoteResourceList = async (...args) => {
        const answer = (await list(...args))!;
        const item = answer.items.find((row) => row.ref.id === model)!;
        return appeared ? { ...answer, items: [...answer.items, ...appear(item)] } : answer;
      };
      const get = transport.remoteResourceGet;
      transport.remoteResourceGet = (id, req) =>
        get(id, { ...req, ref: { ...req.ref, id: model } });
      const invoke = vi.spyOn(transport, 'remoteResourceInvoke').mockImplementation(async () => {
        appeared = true;
        throw lost();
      });
      expect(await settle(create(transport))).toMatchObject({ code: 'UNCONFIRMED' });
      expect(invoke).toHaveBeenCalledOnce();
    });

    it('stays unconfirmed when an answer names no group', async () => {
      vi.useFakeTimers();
      const { transport } = setup();
      vi.spyOn(transport, 'remoteResourceInvoke').mockResolvedValue({ effects: [] });
      expect(await settle(create(transport))).toMatchObject({ code: 'UNCONFIRMED' });
    });
  });

  it('sends no group creation that it could not check, and passes a refusal on at once', async () => {
    const { transport } = setup();
    const refusal = Object.assign(new Error('[INVALID_PARAMS] MEMBER_UNAVAILABLE'), {
      deviceAnswered: true,
    });
    const list = vi.spyOn(transport, 'remoteResourceList');
    const invoke = vi.spyOn(transport, 'remoteResourceInvoke').mockRejectedValue(refusal);
    await expect(createGroup(device, locale, 'Nara', ['bot-clara'], transport)).rejects.toBe(refusal);
    expect(list).toHaveBeenCalledOnce();
    list.mockRejectedValue(new Error('offline'));
    await expect(createGroup(device, locale, 'Nara', ['bot-clara'], transport)).rejects.toThrow(
      'offline',
    );
    expect(invoke).toHaveBeenCalledOnce();
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBotGroupHost, STUDIO } from '../../../../test/botGroupHost';
import { api } from '../../api';
import { DEMO_CLUB_GROUP_ID, DEMO_SQUAD_GROUP_ID } from '../../dev/demoBotGroups';
import { invalidateAllAccountStores } from '../../scopedStorage';

describe('who has read a group message', () => {
  let host: ReturnType<typeof createBotGroupHost>;
  const OWN = '[data-bot-group-msg-id="club-topic-2"]';
  const OPEN = 'Read · See who has read';
  const list = () => document.querySelector<HTMLElement>('.nara-bg-readers');
  const rows = () => [...list()!.querySelectorAll('li > span:last-child')].map((name) => name.textContent);
  const answer = (readers: Record<string, unknown>) =>
    host.setAnswer((call, run) =>
      call.actionId === 'readers'
        ? { result: { ok: true, readers: { messageId: 'club-topic-2', ...readers } }, effects: [] }
        : run(),
    );
  /** Changes what the computer reports about the group. */
  const report = (change: (data: Record<string, unknown>) => void) =>
    vi.mocked(api.remoteResourceGet).mockImplementation(async (deviceId, req) => {
      const resource = host.demo.handleGet(deviceId, req)!;
      change(resource.blocks![0]!.data as Record<string, unknown>);
      return resource;
    });

  const reportMember = (change: Record<string, unknown>) =>
    report((data) => {
      const members = data.members as Record<string, unknown>[];
      Object.assign(members.find((member) => member.actorId === 'human-lin')!, change);
    });

  beforeEach(() => {
    localStorage.clear();
    invalidateAllAccountStores();
    host = createBotGroupHost();
    host.mount();
  });
  afterEach(() => {
    host.unmount();
    invalidateAllAccountStores();
  });

  it('marks your own messages and asks the computer only when the list opens', async () => {
    await host.show(DEMO_CLUB_GROUP_ID);
    expect(host.container.querySelectorAll('.nara-bg-receipt')).toHaveLength(1);
    expect(host.calls).toEqual([]);
    await host.press(OPEN);
    expect(host.calls).toEqual([{ actionId: 'readers', input: { messageId: 'club-topic-2' } }]);
    expect(rows()).toEqual(['Maya Lin']);
    await host.press(OPEN);
    expect(list()).toBeNull();
  });

  it('forgets the names when the list closes because the computer went offline', async () => {
    await host.show(DEMO_CLUB_GROUP_ID);
    await host.press(OPEN);
    expect(rows()).toEqual(['Maya Lin']);
    await host.show(DEMO_CLUB_GROUP_ID, { runners: [{ ...STUDIO, online: false }] });
    expect(list()).toBeNull();
    host.setAnswer((call, run) => (call.actionId === 'readers' ? new Promise(() => {}) : run()));
    await host.show(DEMO_CLUB_GROUP_ID);
    expect(list()).toBeNull();
    await host.press(OPEN);
    expect(rows()).toEqual([]);
  });

  it.each(['Escape', 'Tab'])('takes the focus, and gives it back after %s', async (key) => {
    await host.show(DEMO_CLUB_GROUP_ID);
    await host.press(OPEN);
    expect(document.activeElement).toBe(list());
    await act(async () => {
      list()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    });
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(host.find(OPEN));
  });

  it('gives the focus back when scrolling closes the list', async () => {
    await host.show(DEMO_CLUB_GROUP_ID);
    await host.press(OPEN);
    await act(async () => {
      host.container.dispatchEvent(new Event('scroll'));
    });
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(host.find(OPEN));
  });

  it('names a member with the organization', async () => {
    reportMember({ showOrgName: true, orgName: 'Acme' });
    await host.show(DEMO_CLUB_GROUP_ID);
    await host.press(OPEN);
    expect(rows()).toEqual(['Maya Lin · Acme']);
  });

  it("asks the member's own computer for the picture", async () => {
    const picture = `cindy-media://blobs/${'a'.repeat(64)}.png`;
    reportMember({ homeDeviceId: 'runner-maya', avatar: picture });
    await host.show(DEMO_CLUB_GROUP_ID);
    await host.press(OPEN);
    const asked = vi.mocked(api.fetchRemoteMedia).mock.calls.filter(([, url]) => url === picture);
    expect(new Set(asked.map(([deviceId]) => deviceId))).toEqual(new Set(['runner-maya']));
  });

  it('names somebody who has left the group', async () => {
    answer({
      eligibleCount: 1,
      readCount: 1,
      listed: true,
      readers: [{ actorId: 'gone', name: 'Robin Doe', readAt: 1, formerMember: true }],
    });
    await host.show(DEMO_CLUB_GROUP_ID);
    await host.press(OPEN);
    expect(rows()).toEqual(['Robin Doe (no longer in group)']);
  });

  it('shows the count and the people concerned in a group too large to list', async () => {
    answer({
      eligibleCount: 420,
      readCount: 37,
      listed: false,
      readers: [],
      relevant: {
        readers: [{ actorId: 'human-lin', name: 'Maya Lin', readAt: 1, formerMember: false }],
        unread: [{ actorId: 'human-sam', name: 'Sam Reyes', readAt: null, formerMember: false }],
      },
    });
    await host.show(DEMO_CLUB_GROUP_ID);
    await host.press(OPEN);
    expect(list()!.querySelector('strong')!.textContent).toBe('Read 37/420');
    expect(
      [...list()!.querySelectorAll('section')].map((section) => [
        section.querySelector('h3')!.textContent,
        section.querySelector('li > span:last-child')!.textContent,
      ]),
    ).toEqual([
      ['Read', 'Maya Lin'],
      ['Unread', 'Sam Reyes'],
    ]);
  });

  it.each([
    ['GROUP_TOO_LARGE', 'This group is too large to list who has read'],
    ['CHAT_UNAVAILABLE', 'Couldn’t load who has read this'],
  ])('explains %s', async (code, text) => {
    host.setAnswer((call, run) => {
      if (call.actionId === 'readers') throw new Error(`[INVALID_PARAMS] ${code}`);
      return run();
    });
    await host.show(DEMO_CLUB_GROUP_ID);
    await host.press(OPEN);
    expect(list()!.textContent).toBe(text);
  });

  it('offers the list only where the computer supports it', async () => {
    report((data) => delete data.supportsMessageReaders);
    await host.show(DEMO_CLUB_GROUP_ID);
    const mark = host.container.querySelector(`${OWN} .nara-bg-receipt`)!;
    expect([mark.tagName, mark.getAttribute('aria-label')]).toEqual(['SPAN', 'Read']);

    report((data) => {
      for (const message of data.messages as Record<string, unknown>[]) delete message.readByOthers;
    });
    await host.show(DEMO_SQUAD_GROUP_ID);
    expect(host.container.querySelector('.nara-bg-receipt')).toBeNull();
  });
});

// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createBotGroupHost } from '../../../../test/botGroupHost';
import { api } from '../../api';
import { DEMO_TRIP_GROUP_ID } from '../../dev/demoBotGroups';

const TITLE = 'Mentions of me';
let host: ReturnType<typeof createBotGroupHost>;
let observed: { callback: IntersectionObserverCallback; rows: Element[] }[] = [];

beforeEach(() => {
  observed = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      entry: (typeof observed)[number];
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback, rows: [] };
        observed.push(this.entry);
      }
      observe(row: Element) {
        this.entry.rows.push(row);
      }
      unobserve() {}
      disconnect() {
        observed = observed.filter((entry) => entry !== this.entry);
      }
    },
  );
  host = createBotGroupHost();
  host.mount();
});
afterEach(() => {
  host.unmount();
  vi.unstubAllGlobals();
});

const mentionCalls = () =>
  vi
    .mocked(api.remoteResourceInvoke)
    .mock.calls.map(([, { actionId, input }]) => ({
      actionId,
      input: (input ?? {}) as Record<string, unknown>,
    }))
    .filter((call) => call.actionId === 'mask-mentions');
const readCalls = () => mentionCalls().filter((call) => call.input.readIds);
const panel = () => document.querySelector<HTMLElement>(`[role="dialog"][aria-label="${TITLE}"]`)!;
const rows = () => [...panel().querySelectorAll<HTMLButtonElement>('.nara-bg-mention > button')];
const mentionRow = () => document.querySelector('[data-bot-group-msg-id="trip-msg-18"]')!;

async function look(height: number, ms: number) {
  const entry = observed.find(({ rows: seen }) => seen.includes(mentionRow()))!;
  act(() =>
    entry.callback(
      [
        {
          target: mentionRow(),
          intersectionRect: { height },
          boundingClientRect: { height: 100 },
          rootBounds: { height: 600 },
        } as unknown as IntersectionObserverEntry,
      ],
      {} as IntersectionObserver,
    ),
  );
  await act(() => new Promise((resolve) => setTimeout(resolve, ms)));
  await host.flush(8);
}

it('counts unread mentions and marks one read, once, after it stayed in view', async () => {
  await host.show(DEMO_TRIP_GROUP_ID);
  expect(host.find(`${TITLE} (2)`)).toBeTruthy();

  await look(100, 300);
  await look(10, 900);
  expect(readCalls()).toHaveLength(0);

  await look(100, 900);
  expect(readCalls().map((call) => call.input.readIds)).toEqual([['trip-msg-18']]);
  expect(readCalls()[0]!.input.operationId).toBeTruthy();
  expect(host.find(`${TITLE} (1)`)).toBeTruthy();
});

it('reads the list again when the group changes, and not otherwise', async () => {
  await host.show(DEMO_TRIP_GROUP_ID);
  await host.flush(20);
  const before = mentionCalls().length;
  expect(before).toBeLessThanOrEqual(3);
  await host.flush(20);
  expect(mentionCalls()).toHaveLength(before);
  const field = document.querySelector<HTMLTextAreaElement>('.nara-bg-view textarea')!;
  await host.type(field, 'Yes from me');
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await host.flush(40);
  expect(mentionCalls().length).toBeGreaterThan(before);
});

it('reads the list again after a lost answer and does not mark twice', async () => {
  host.setAnswer((call, run) => {
    if (!call.input.readIds) return run();
    throw new Error('DEVICE_LINK_TIMEOUT');
  });
  await host.show(DEMO_TRIP_GROUP_ID);
  const before = mentionCalls().length;
  await look(100, 900);
  expect(mentionCalls().length).toBe(before + 2);
  expect(host.find(`${TITLE} (2)`)).toBeTruthy();

  await look(100, 900);
  expect(readCalls()).toHaveLength(1);
});

it('opens the words of a mention that is not on the page', async () => {
  await host.show(DEMO_TRIP_GROUP_ID);
  await host.press(`${TITLE} (2)`);
  act(() => rows()[1]!.click());
  await host.flush(8);
  expect(panel().textContent).toContain('late check-out on Sunday');
  expect(readCalls().map((call) => call.input.readIds)).toEqual([['trip-reply-checkout']]);

  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain('late check-out');

  await host.press('Back', panel());
  await host.press('All', panel());
  expect(rows()).toHaveLength(3);
  expect(panel().textContent).toContain('Replied for you');
});

it('goes to a mention that is on the page', async () => {
  await host.show(DEMO_TRIP_GROUP_ID);
  await host.press(`${TITLE} (2)`);
  act(() => rows()[0]!.click());
  await host.flush();
  expect(panel()).toBeNull();
  expect(mentionCalls().some((call) => call.input.originalId)).toBe(false);
});

it('offers to try again when the list could not be read', async () => {
  let broken = true;
  host.setAnswer((call, run) => {
    if (broken && call.actionId === 'mask-mentions') throw new Error('offline');
    return run();
  });
  await host.show(DEMO_TRIP_GROUP_ID);
  await host.press(TITLE);
  broken = false;
  await host.press('Could not load. Retry', panel());
  expect(rows()).toHaveLength(2);
});

it.each([
  ['supportsPersonalMask', false, false],
  ['supportsPersonalMentionHistory', true, false],
])('follows %s of the computer', async (flag, button, history) => {
  const get = host.demo.handleGet.bind(host.demo);
  vi.spyOn(api, 'remoteResourceGet').mockImplementation(async (deviceId, req) => {
    const answer = structuredClone(await get(deviceId, req));
    const strip = (value: unknown): void => {
      if (!value || typeof value !== 'object') return;
      if (flag in value) (value as Record<string, unknown>)[flag] = false;
      Object.values(value).forEach(strip);
    };
    strip(answer);
    return answer;
  });
  await host.show(DEMO_TRIP_GROUP_ID);
  expect(Boolean(host.find(`${TITLE} (2)`))).toBe(button);
  expect(mentionCalls().length > 0).toBe(button);
  if (!button) return;
  await host.press(`${TITLE} (2)`);
  expect(Boolean(host.find('All', panel()))).toBe(history);
  expect(rows()[1]!.disabled).toBe(true);
});

it('names the buddy that answered for a member', async () => {
  await host.show(DEMO_TRIP_GROUP_ID);
  expect(document.body.textContent).toContain('Juno replied for Maya Lin');
});

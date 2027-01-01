// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createBotGroupHost } from '../../../../test/botGroupHost';
import { api } from '../../api';
import { DEMO_TRIP_GROUP_ID } from '../../dev/demoBotGroups';

const TITLE = 'Mentions of me';
let host: ReturnType<typeof createBotGroupHost>;
const VIEW = 600;
let observers: FakeIntersectionObserver[] = [];
let rowHeight = 100;

/** Like the browser: calls back only when the visible share of a row crosses a threshold. */
class FakeIntersectionObserver {
  rows = new Map<Element, number>();
  thresholds: number[];
  constructor(
    readonly callback: IntersectionObserverCallback,
    { threshold }: IntersectionObserverInit,
  ) {
    this.thresholds = [threshold ?? 0].flat();
    observers.push(this);
  }
  observe(row: Element) {
    this.rows.set(row, 0);
  }
  disconnect() {
    observers = observers.filter((observer) => observer !== this);
  }
  show(row: Element, height: number) {
    const intersectionRatio = height / rowHeight;
    const passed = this.thresholds.filter((value) => height > 0 && value <= intersectionRatio).length;
    if (this.rows.get(row) === passed) return;
    this.rows.set(row, passed);
    const entry = {
      target: row,
      intersectionRatio,
      intersectionRect: { height },
      boundingClientRect: { height: rowHeight },
      rootBounds: { height: VIEW },
    };
    this.callback([entry as unknown as IntersectionObserverEntry], this as never);
  }
}

beforeEach(() => {
  observers = [];
  rowHeight = 100;
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
  vi.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(VIEW);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
    () => ({ ...new DOMRect().toJSON(), height: rowHeight }) as DOMRect,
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

/** Scrolls until `height` of the mention is in view and stays there. */
async function look(height: number, ms: number) {
  act(() => observers.forEach((it) => it.rows.has(mentionRow()) && it.show(mentionRow(), height)));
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

it.each([2.7, 6, 30])('marks a mention read that is %s times as tall as the view', async (times) => {
  rowHeight = VIEW * times;
  await host.show(DEMO_TRIP_GROUP_ID);
  await look(VIEW * 0.2, 0);
  await look(VIEW * 0.55, 900);
  expect(readCalls()).toHaveLength(0);
  await look(VIEW, 900);
  expect(readCalls()).toHaveLength(1);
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

/** Answers with one mention per page, the newest first; `left` are the unread ones. */
function answerPages(total: number, left: () => number[], broken: () => boolean = () => false) {
  const mention = (sequence: number) => ({
    messageId: `far-${sequence}`,
    sequence: String(sequence),
    authorName: 'Maya Lin',
    text: `Question ${sequence}`,
  });
  host.setAnswer(({ actionId, input }, run) => {
    if (actionId !== 'mask-mentions') return run();
    const result = (answer: object) => ({ result: { mentions: [], hasMore: false, ...answer }, effects: [] });
    if (input.readIds) return result({});
    if (input.originalId) {
      const { messageId, authorName, text } = mention(Number(String(input.originalId).slice(4)));
      return result({ original: { messageId, authorName, text, deleted: false } });
    }
    if (broken()) throw new Error('offline');
    const all = Array.from({ length: total }, (_, index) => total - index);
    const older = (input.history ? all : left()).filter(
      (sequence) => !input.before || sequence < Number(input.before),
    );
    return result({ mentions: older.slice(0, 1).map(mention), hasMore: older.length > 1 });
  });
}
const texts = () => rows().map((row) => row.querySelector('span')!.textContent);
const OLDER = 'Load Earlier Messages';

it('says that there are more unread mentions than it has read, and reads on when asked', async () => {
  let left = [7, 6, 5, 4, 3, 2, 1];
  answerPages(7, () => left);
  await host.show(DEMO_TRIP_GROUP_ID);
  await host.flush(10);
  await host.press(`${TITLE} (5+)`);
  await host.flush(10);
  expect(rows()).toHaveLength(5);
  await host.press(OLDER, panel());
  await host.flush(10);
  expect(rows()).toHaveLength(7);
  expect(host.find(OLDER, panel())).toBeUndefined();
  expect(host.find(`${TITLE} (7)`)).toBeTruthy();

  await host.press(`${TITLE} (7)`);
  left = [2, 1];
  await host.press(`${TITLE} (7)`);
  await host.flush(10);
  expect(host.find(`${TITLE} (2)`)).toBeTruthy();
});

it('goes on with older unread mentions when all it had read are marked', async () => {
  let left = [7, 6, 5, 4, 3, 2, 1];
  answerPages(7, () => left);
  await host.show(DEMO_TRIP_GROUP_ID);
  await host.flush(10);
  await host.press(`${TITLE} (5+)`);
  await host.flush(10);
  for (let opened = 0; opened < 5; opened += 1) {
    left = left.slice(1);
    act(() => rows()[0]!.click());
    await host.flush(20);
    await host.press('Back', panel());
  }
  expect(texts()).toEqual(['Question 2', 'Question 1']);
  expect(host.find(`${TITLE} (2)`)).toBeTruthy();
});

it('marks an unread mention read when its words are opened from the whole list', async () => {
  answerPages(3, () => [3]);
  await host.show(DEMO_TRIP_GROUP_ID);
  await host.press(`${TITLE} (1)`);
  await host.press('All', panel());
  await host.press(OLDER, panel());
  expect(texts()).toEqual(['Question 3', 'Question 2']);
  act(() => rows()[1]!.click());
  await host.flush(10);
  await host.press('Back', panel());
  expect(readCalls()).toHaveLength(0);
  act(() => rows()[0]!.click());
  await host.flush(10);
  expect(readCalls().map((call) => call.input.readIds)).toEqual([['far-3']]);
  expect(host.find(TITLE)).toBeTruthy();
});

it('tries the page again that failed, not the one after it', async () => {
  let broken = false;
  answerPages(3, () => [], () => broken);
  await host.show(DEMO_TRIP_GROUP_ID);
  await host.press(TITLE);
  await host.press('All', panel());
  await host.press('Unread', panel());
  broken = true;
  await host.press('All', panel());
  broken = false;
  await host.press('Could not load. Retry', panel());
  expect(mentionCalls().at(-1)!.input).toEqual({ history: true });
  expect(texts()).toEqual(['Question 3']);
  expect(host.find(OLDER, panel())).toBeTruthy();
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

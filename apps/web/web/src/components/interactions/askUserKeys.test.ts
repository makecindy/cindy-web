// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { handleAskUserKeyDown } from './askUserParts';

afterEach(() => {
  document.body.innerHTML = '';
});

function press(from: 'body' | 'button' | 'input', init: KeyboardEventInit) {
  document.body.innerHTML =
    '<div class="nara-icard" data-ask-wizard="true"><button type="button">Next</button><input /></div>';
  const cardEl = document.querySelector<HTMLDivElement>('.nara-icard')!;
  cardEl.checkVisibility = () => true;
  cardEl.getClientRects = () => [{}] as unknown as DOMRectList;
  const target = from === 'body' ? document.body : cardEl.querySelector<HTMLElement>(from)!;
  target.focus();
  const actions = { goToIndex: vi.fn(), handleOptionClick: vi.fn(), handlePrimaryAction: vi.fn() };
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  document.body.addEventListener(
    'keydown',
    (e) =>
      handleAskUserKeyDown(e, {
        cardEl,
        customInputEl: null,
        currentHasAnswer: true,
        currentIsSkipped: false,
        currentOptions: [{ label: 'One' }, { label: 'Two' }],
        hasAnyAnswer: true,
        isFinalStep: false,
        safeIndex: 0,
        totalQuestions: 3,
        ...actions,
      }),
    { once: true },
  );
  target.dispatchEvent(event);
  return { ...actions, prevented: event.defaultPrevented };
}

it('acts once per key press on a question card and ignores the repeats of a held key', () => {
  expect(press('body', { key: 'Enter' }).handlePrimaryAction).toHaveBeenCalledTimes(1);
  expect(press('body', { key: '2' }).handleOptionClick).toHaveBeenCalledWith('Two');
  expect(press('input', { key: 'Enter', ctrlKey: true }).handlePrimaryAction).toHaveBeenCalledTimes(1);

  expect(press('body', { key: 'Enter', repeat: true }).handlePrimaryAction).not.toHaveBeenCalled();
  expect(press('body', { key: '2', repeat: true }).handleOptionClick).not.toHaveBeenCalled();
  expect(press('input', { key: 'Enter', ctrlKey: true, repeat: true }).handlePrimaryAction).not.toHaveBeenCalled();
  expect(press('button', { key: 'Enter' }).prevented).toBe(false);
  expect(press('button', { key: 'Enter', repeat: true }).prevented).toBe(true);
  expect(press('body', { key: 'ArrowRight', repeat: true }).goToIndex).toHaveBeenCalledWith(1, 'forward');
});

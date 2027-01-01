// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { MarkdownComposer, type MarkdownComposerHandle } from '../MarkdownComposer';

describe('a suggestion in the composer', () => {
  let container: HTMLDivElement;
  let root: Root;
  let composer: React.RefObject<MarkdownComposerHandle | null>;
  const onChange = vi.fn();
  const onDismiss = vi.fn();
  const onKeyDownIntercept = vi.fn<(event: KeyboardEvent) => boolean>();

  const render = (suggestion: string | null, value = '') =>
    act(async () => {
      root.render(
        <I18nProvider initialLocale="en">
          <MarkdownComposer
            ref={composer}
            ariaLabel="Message"
            placeholder="Message"
            value={value}
            onChange={onChange}
            onKeyDownIntercept={onKeyDownIntercept}
            suggestion={suggestion}
            onDismissSuggestion={onDismiss}
          />
        </I18nProvider>,
      );
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  const field = () => container.querySelector<HTMLElement>('.nara-md-editor')!;
  const live = () => container.querySelector<HTMLElement>('.nara-composer-suggestion')!;
  const shown = () => live().querySelector('.nara-composer-suggestion-text')?.textContent ?? null;
  const press = async (key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    await act(async () => field().dispatchEvent(event));
    return event.defaultPrevented;
  };
  const write = (text: string) => act(async () => void composer.current!.replaceText(text));

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect();
    HTMLElement.prototype.scrollIntoView = () => {};
    onChange.mockReset();
    onDismiss.mockReset();
    onKeyDownIntercept.mockReset().mockReturnValue(false);
    composer = createRef();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it('writes it with Tab once, and then Tab leaves the field again', async () => {
    await render('Open a PR');
    expect(shown()).toBe('Open a PR');
    expect(await press('Tab')).toBe(true);
    expect(field().textContent).toBe('Open a PR');
    expect(onChange).toHaveBeenLastCalledWith('Open a PR', { composing: false, dirty: true });
    expect(shown()).toBeNull();
    expect(await press('Tab')).toBe(false);
  });

  it('writes it with the button', async () => {
    await render('Open a PR');
    await act(async () => live().querySelector('button')!.click());
    expect(field().textContent).toBe('Open a PR');
  });

  it.each([
    ['without a suggestion', null, {}],
    ['with Shift', 'Open a PR', { shiftKey: true }],
    ['with another modifier', 'Open a PR', { altKey: true }],
    ['while the key is held down', 'Open a PR', { repeat: true }],
  ])('leaves Tab alone %s', async (_name, suggestion, init) => {
    await render(suggestion);
    expect(await press('Tab', init)).toBe(false);
    expect(field().textContent).toBe('');
  });

  it('leaves Tab to an open menu', async () => {
    onKeyDownIntercept.mockReturnValue(true);
    await render('Open a PR');
    await press('Tab');
    expect(field().textContent).toBe('');
  });

  it.each([
    ['text', 'Mine'],
    ['an empty list', '- '],
    ['an empty code block', '```\n```'],
  ])('is not offered over %s', async (_name, draft) => {
    await render('Open a PR');
    await write(draft);
    const before = field().innerHTML;
    expect(shown()).toBeNull();
    await press('Tab');
    expect(field().textContent).not.toContain('Open a PR');
    if (draft === 'Mine') expect(field().innerHTML).toBe(before);
  });

  it('does not replace what was typed before the answer came', async () => {
    await render(null);
    await write('Mine');
    await render('Open a PR');
    expect(shown()).toBeNull();
    await press('Tab');
    expect(field().textContent).toBe('Mine');
    await write('');
    expect(shown()).toBe('Open a PR');
  });

  it('does not write into a composition', async () => {
    await render('Open a PR');
    await act(async () => {
      field().dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true, data: '' }));
    });
    await press('Tab', { isComposing: true });
    await act(async () => live().querySelector('button')!.click());
    expect(field().textContent).toBe('');
  });

  it('goes away with Escape, which otherwise keeps its meaning', async () => {
    await render('Open a PR');
    expect(await press('Escape')).toBe(true);
    expect(onDismiss).toHaveBeenCalledTimes(1);
    await render(null);
    expect(await press('Escape')).toBe(false);
  });

  it('is read out once, outside the field', async () => {
    await render(null);
    expect(live().getAttribute('aria-live')).toBe('polite');
    await render('Open a PR');
    expect(live().getAttribute('aria-live')).toBe('polite');
    expect(field().textContent).toBe('');
    expect(field().getAttribute('aria-label')).toBe('Message');
    expect(live().querySelector('button')!.getAttribute('aria-label')).toBe('Use suggestion');
    await write('Mine');
    await write('');
    expect(shown()).toBe('Open a PR');
    expect(live().getAttribute('aria-live')).toBe('off');
    await render('Run the tests');
    expect(live().getAttribute('aria-live')).toBe('polite');
  });
});

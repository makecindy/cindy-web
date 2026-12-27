// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { BotGroupSelectionQuoteChips } from './BotGroupSelectionQuotes';

describe('BotGroupSelectionQuoteChips', () => {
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
    delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
  });

  it('keeps emoji surrogate pairs intact when clipping composer quote chips', () => {
    act(() => {
      root.render(
        <I18nProvider>
          <BotGroupSelectionQuoteChips
            quotes={[{ authorName: 'Maya', text: `${'a'.repeat(199)}🚀tail` }]}
            onRemove={vi.fn()}
          />
        </I18nProvider>,
      );
    });

    const text = container.querySelector('.nara-bg-composer-quote-text')?.textContent ?? '';
    expect(text).toBe('a'.repeat(199));
    expect(text.isWellFormed()).toBe(true);
  });
});

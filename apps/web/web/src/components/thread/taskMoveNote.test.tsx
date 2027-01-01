// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { I18nProvider } from '../../i18n';
import type { TaskMoveDivider } from '../../taskMove';
import { TranscriptItemRow } from './TranscriptItemRow';

it('updates the note under a move when only its model details change', () => {
  const host = document.createElement('div');
  const root = createRoot(host);
  const show = (note: Partial<TaskMoveDivider>) => {
    const item = { kind: 'task_move', key: 'm', divider: { from: 'Laptop', to: 'Studio', model: null, ...note } };
    const props = { item } as unknown as ComponentProps<typeof TranscriptItemRow>;
    act(() => root.render(<I18nProvider><TranscriptItemRow {...props} /></I18nProvider>));
    return host.querySelector('.nara-task-move-divider-note')?.textContent ?? null;
  };
  expect(show({})).toBeNull();
  expect(host.querySelector('[role="separator"]')?.getAttribute('aria-label')).toBe('Moved from Laptop to Studio');
  expect(show({ needsModel: true })).toBe('No model for this task is available here. Choose a model to continue.');
  expect(host.querySelector('[role="separator"]')).toBeNull();
  expect(show({ modelHost: 'Laptop' })).toBe('The model still runs on Laptop. Keep that computer on and online.');
  expect(show({ modelHost: null })).toBe('The model still runs on another computer. Keep that computer on and online.');
  act(() => root.unmount());
});

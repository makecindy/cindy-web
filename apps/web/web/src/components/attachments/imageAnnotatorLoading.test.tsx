// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { I18nProvider } from '../../i18n';
import { ImageLightbox } from './ImageLightbox';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const editor = vi.hoisted(() => {
  let arrive = () => {};
  const arrived = new Promise<void>((resolve) => (arrive = resolve));
  return { arrive, arrived };
});
vi.mock('./ImageAnnotator', async () => {
  await editor.arrived;
  return { ImageAnnotator: () => <p>editor</p> };
});

it('keeps the picture and a way out while the editor is on its way', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => new Blob(['x'], { type: 'image/png' }) })));
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
  await act(async () =>
    root.render(
      <I18nProvider>
        <ImageLightbox
          target={{ url: 'https://pictures.example/shot.png', name: 'shot.png' }}
          onClose={() => {}}
          onAnnotated={() => true}
        />
      </I18nProvider>,
    ),
  );
  const annotate = () => host.querySelector<HTMLButtonElement>('button[title="Annotate image"]');
  await act(async () => annotate()!.click());
  await settle();
  expect(annotate()!.disabled).toBe(true);
  expect(host.querySelector('.nara-lightbox-img')).not.toBeNull();
  expect(host.querySelector('.nara-lightbox-close')).not.toBeNull();
  editor.arrive();
  await vi.waitFor(async () => {
    await settle();
    expect(host.textContent).toBe('editor');
  });
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

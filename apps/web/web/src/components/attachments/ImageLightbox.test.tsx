// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '../../api';
import { I18nProvider } from '../../i18n';
import { ImageLightbox, UserMessageAttachments, type LightboxImageTarget } from '../ComposerAttachments';
import { ToolMediaStrip } from '../DesktopMediaViews';

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const picture = (name: string) => ({ url: `data:image/png;base64,${name}`, name: `${name}.png` });

function Transcript({ online = true }: { online?: boolean }) {
  const context = { executorId: 'dev-1', executorOnline: online, sessionId: 's', workingDir: '/w' };
  const [target, setTarget] = useState<LightboxImageTarget | null>(null);
  return (
    <I18nProvider>
      <div data-transcript-key="one">
        <UserMessageAttachments {...context} images={['aaaa', 'bbbb'].map(picture)} onPreviewImage={setTarget} />
        <div data-transcript-key="step">
          <ToolMediaStrip
            media={[
              { kind: 'image', url: '/elsewhere/private.png' },
              { kind: 'image', url: 'cindy-media://blobs/cccc.png' },
              { kind: 'image', ...picture('aaaa') },
            ]}
            mediaContext={context}
            visible
            onPreviewImage={setTarget}
          />
        </div>
      </div>
      <div data-transcript-key="two">
        <UserMessageAttachments {...context} images={[picture('dddd')]} onPreviewImage={setTarget} />
      </div>
      <ImageLightbox target={target} onClose={() => setTarget(null)} />
    </I18nProvider>
  );
}

const show = (online?: boolean) => act(async () => root.render(<Transcript online={online} />));
const click = (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click());
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true, ...init })));
const title = () => ['title', 'position'].map((part) => host.querySelector(`.nara-lightbox-${part}`)?.textContent ?? '').join('');
const pageButton = (side: 'previous' | 'next') => host.querySelector<HTMLButtonElement>(`.nara-lightbox-page.is-${side}`);
async function swipe(from: [number, number], to: [number, number], pointerType = 'touch') {
  const event = (type: string, [clientX, clientY]: [number, number], buttons: number) =>
    Object.assign(new MouseEvent(type, { bubbles: true, clientX, clientY, buttons }), {
      pointerId: 7, pointerType, isPrimary: true,
    });
  await act(async () => {
    host.querySelector('.nara-lightbox-stage')!.dispatchEvent(event('pointerdown', from, 1));
    window.dispatchEvent(event('pointermove', to, 1));
    window.dispatchEvent(event('pointerup', to, 0));
  });
}

it('pages through the images of one message, work steps included, and stops at its ends', async () => {
  vi.spyOn(api, 'fetchRemoteMedia').mockResolvedValue({ url: 'blob:c', mimeType: 'image/png' } as never);
  await show();
  await click('[title="aaaa.png"]');
  expect(title()).toBe('aaaa.png1 / 3');
  expect(pageButton('previous')!.disabled).toBe(true);
  await press('ArrowLeft');
  expect(title()).toBe('aaaa.png1 / 3');
  await click('.nara-lightbox-page.is-next');
  expect(title()).toBe('bbbb.png2 / 3');
  await press('ArrowRight', { altKey: true });
  expect(title()).toBe('bbbb.png2 / 3');
  await press('ArrowRight');
  expect(title()).toBe('cccc.png3 / 3');
  expect(pageButton('next')!.disabled).toBe(true);
  await swipe([100, 100], [200, 110]);
  expect(title()).toBe('bbbb.png2 / 3');
});

it('starts over at the image that is opened next, and offers no paging for a single one', async () => {
  vi.spyOn(api, 'fetchRemoteMedia').mockResolvedValue({ url: 'blob:c', mimeType: 'image/png' } as never);
  await show();
  await click('[title="aaaa.png"]');
  await press('ArrowRight');
  await press('Escape');
  await click('[title="aaaa.png"]');
  expect(title()).toBe('aaaa.png1 / 3');
  await press('Escape');
  await click('[title="dddd.png"]');
  expect(title()).toBe('dddd.png');
  expect(pageButton('next')).toBeNull();
});

it('leaves scrolling, a short move and the mouse alone', async () => {
  vi.spyOn(api, 'fetchRemoteMedia').mockResolvedValue({ url: 'blob:c', mimeType: 'image/png' } as never);
  await show();
  await click('[title="aaaa.png"]');
  await swipe([300, 100], [200, 400]);
  await swipe([300, 100], [270, 100]);
  await swipe([300, 100], [100, 100], 'mouse');
  expect(title()).toBe('aaaa.png1 / 3');
  await swipe([300, 100], [200, 100]);
  expect(title()).toBe('bbbb.png2 / 3');
});

it('does not page while the page is zoomed in', async () => {
  vi.spyOn(api, 'fetchRemoteMedia').mockResolvedValue({ url: 'blob:c', mimeType: 'image/png' } as never);
  const viewport = Object.assign(new EventTarget(), { scale: 1 });
  vi.stubGlobal('visualViewport', viewport);
  const zoom = (scale: number) =>
    act(async () => {
      viewport.scale = scale;
      viewport.dispatchEvent(new Event('resize'));
    });
  try {
    await show();
    await click('[title="aaaa.png"]');
    await zoom(2);
    await swipe([300, 100], [200, 100]);
    expect(title()).toBe('aaaa.png1 / 3');
    await zoom(1);
    await swipe([300, 100], [200, 100]);
    expect(title()).toBe('bbbb.png2 / 3');
  } finally {
    vi.unstubAllGlobals();
  }
});

it('still downloads the image it was asked for when another one is shown meanwhile', async () => {
  const saved: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download);
  });
  let calls = 0;
  vi.spyOn(api, 'fetchRemoteMedia').mockImplementation((_device, _url, opts) => {
    calls += 1;
    if (calls > 2) return Promise.resolve({ url: 'blob:c', mimeType: 'image/png', size: 4 } as never);
    return new Promise((_, reject) =>
      opts?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
  });
  await show();
  await click('[title="bbbb.png"]');
  await press('ArrowRight');
  await click('button.nara-lightbox-action');
  await press('ArrowLeft');
  await vi.waitFor(() => expect(saved).toEqual(['cccc.png']));
  expect(host.querySelector<HTMLButtonElement>('button.nara-lightbox-action')!.disabled).toBe(false);
  expect(title()).toBe('bbbb.png2 / 3');
});

it.each(['closed', 'taken away'])('gives up every download when the viewer is %s', async (how) => {
  const signals: AbortSignal[] = [];
  vi.spyOn(api, 'fetchRemoteMedia').mockImplementation((_device, _url, opts) => {
    signals.push(opts!.signal!);
    return new Promise((_, reject) =>
      opts!.signal!.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
  });
  await show();
  await click('[title="bbbb.png"]');
  await press('ArrowRight');
  await click('button.nara-lightbox-action');
  await press('ArrowLeft');
  await vi.waitFor(() => expect(signals.some((signal) => !signal.aborted)).toBe(true));
  const download = signals.at(-1)!;
  expect(download.aborted).toBe(false);
  if (how === 'closed') await press('Escape');
  else await act(async () => root.render(null));
  expect(download.aborted).toBe(true);
});

it('leaves out an image that cannot be reached while its computer is offline', async () => {
  await show(false);
  await click('[title="aaaa.png"]');
  expect(title()).toBe('aaaa.png1 / 2');
});

it('reaches an image outside the project only when it was clicked itself', async () => {
  vi.spyOn(api, 'fetchRemoteMedia').mockResolvedValue({ url: 'blob:c', mimeType: 'image/png' } as never);
  await show();
  await click('[title="private.png"]');
  expect(title()).toBe('private.png3 / 4');
});

it('leaves the arrow keys to another dialog that has the focus', async () => {
  vi.spyOn(api, 'fetchRemoteMedia').mockResolvedValue({ url: 'blob:c', mimeType: 'image/png' } as never);
  await show();
  await click('[title="aaaa.png"]');
  const input = document.body.appendChild(document.createElement('input'));
  input.focus();
  await press('ArrowRight');
  input.remove();
  expect(title()).toBe('aaaa.png1 / 3');
});

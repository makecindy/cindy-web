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

const remoteTarget: LightboxImageTarget = {
  url: 'xdt-file://open?path=%2Fw%2Fnight.png',
  name: 'night.png',
  executorId: 'dev-1',
  executorOnline: true,
  isLocalPreview: false,
};
const loadedPictures = () => {
  const images: HTMLImageElement[] = [];
  vi.stubGlobal('Image', function () {
    const image = document.createElement('img');
    images.push(image);
    return image;
  });
  const find = (url: string) => images.find((image) => image.getAttribute('src') === url);
  const finish = async (url: string, event: 'load' | 'error' = 'load') =>
    act(async () => void find(url)!.dispatchEvent(new Event(event)));
  return { find, finish };
};
const openRemote = async () => {
  const settle = {} as Record<'small' | 'full', { resolve(value: object): void; reject(error: Error): void }>;
  vi.spyOn(api, 'fetchRemoteMedia').mockImplementation(
    (_device, _url, opts) =>
      new Promise((resolve, reject) => {
        settle[opts?.thumbnail ? 'small' : 'full'] = { resolve: resolve as (value: object) => void, reject };
      }),
  );
  await act(async () =>
    root.render(
      <I18nProvider>
        <ImageLightbox target={remoteTarget} onClose={() => undefined} />
      </I18nProvider>,
    ),
  );
  return settle;
};
const shown = () => host.querySelector('.nara-lightbox-img')?.getAttribute('src') ?? null;
const refining = () => host.querySelector('.nara-lightbox-refining') !== null;

it('shows the small picture until the full one has arrived', async () => {
  const { finish } = loadedPictures();
  const revoke = vi.fn();
  const settle = await openRemote();
  expect(shown()).toBeNull();
  await act(async () => settle.small.resolve({ url: 'blob:small', mimeType: 'image/webp', size: 1, revoke }));
  expect(shown()).toBeNull();
  await finish('blob:small');
  expect([shown(), refining()]).toEqual(['blob:small', true]);
  await act(async () => settle.full.resolve({ url: 'blob:full', mimeType: 'image/png', size: 9 }));
  await finish('blob:full');
  expect([shown(), refining()]).toEqual(['blob:full', false]);
  act(() => root.render(null));
  expect(revoke).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});

it('never puts a late small picture over the full one', async () => {
  const { find, finish } = loadedPictures();
  const revoke = vi.fn();
  const settle = await openRemote();
  const preview = vi.mocked(api.fetchRemoteMedia).mock.calls.find(([, , opts]) => opts?.thumbnail)![2]!;
  expect(preview.previewOnly).toBe(true);
  await act(async () => settle.full.resolve({ url: 'blob:full', mimeType: 'image/png', size: 9 }));
  await finish('blob:full');
  expect(preview.signal!.aborted).toBe(true);
  await act(async () => settle.small.resolve({ url: 'blob:small', mimeType: 'image/webp', size: 1, revoke }));
  expect(find('blob:small')).toBeUndefined();
  expect([shown(), refining()]).toEqual(['blob:full', false]);
  expect(revoke).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});

it('keeps the small picture when the full one fails, and says so only when both do', async () => {
  const { finish } = loadedPictures();
  const settle = await openRemote();
  await act(async () => settle.full.reject(new Error('gone')));
  expect(host.querySelector('.nara-lightbox-status')!.textContent).toBe('');
  await act(async () => settle.small.resolve({ url: 'blob:small', mimeType: 'image/webp', size: 1 }));
  await finish('blob:small');
  expect([shown(), refining()]).toEqual(['blob:small', false]);
  act(() => root.render(null));
  const again = await openRemote();
  await act(async () => again.small.reject(new Error('gone')));
  expect(shown()).toBeNull();
  await act(async () => again.full.reject(new Error('gone')));
  expect(host.querySelector('.nara-lightbox-status')!.textContent).toBe('Failed to load image');
  vi.unstubAllGlobals();
});

it('waits for the full picture to load, and stays on the small one when it does not', async () => {
  const { find, finish } = loadedPictures();
  const small = { url: 'blob:small', mimeType: 'image/webp', size: 1 };
  for (const [url, event, picture] of [
    ['https://store.example/full', 'load', 'https://store.example/full'],
    ['https://store.example/full', 'error', 'blob:small'],
    ['blob:broken', 'error', 'blob:small'],
  ] as const) {
    const settle = await openRemote();
    await act(async () => settle.full.resolve({ url, mimeType: 'image/png', size: 9 }));
    await act(async () => settle.small.resolve(small));
    await finish('blob:small');
    expect([shown(), refining()]).toEqual(['blob:small', true]);
    await finish(url, event);
    expect([shown(), refining()]).toEqual([picture, false]);
    act(() => root.render(null));
    find('blob:small')?.removeAttribute('src');
    find(url)?.removeAttribute('src');
  }
  vi.unstubAllGlobals();
});

it('ignores a broken small picture while the full one is on its way', async () => {
  const { finish } = loadedPictures();
  const revoke = vi.fn();
  const settle = await openRemote();
  await act(async () => settle.small.resolve({ url: 'blob:small', mimeType: 'image/webp', size: 1, revoke }));
  await finish('blob:small', 'error');
  expect(revoke).toHaveBeenCalledOnce();
  expect([shown(), host.querySelector('.nara-lightbox-status')!.textContent]).toEqual([null, '']);
  await act(async () => settle.full.resolve({ url: 'blob:full', mimeType: 'image/png', size: 9 }));
  await finish('blob:full');
  expect(shown()).toBe('blob:full');
  vi.unstubAllGlobals();
});

it('stops loading the full picture when it is closed', async () => {
  const { find } = loadedPictures();
  const settle = await openRemote();
  await act(async () => settle.full.resolve({ url: 'https://store.example/full', mimeType: 'image/png', size: 9 }));
  expect(find('https://store.example/full')).toBeDefined();
  act(() => root.render(null));
  expect(find('https://store.example/full')).toBeUndefined();
  vi.unstubAllGlobals();
});

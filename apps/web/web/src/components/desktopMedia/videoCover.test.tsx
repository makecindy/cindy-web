// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../../api';
import { I18nProvider } from '../../i18n';
import { remoteMediaCache, remoteVideoCache } from '../../net/browserMedia';
import { DesktopVideoPreview } from './DesktopVideoPreview';

const CLIP = 'xdt-file://open?path=%2Fw%2Fnight.mp4';
let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  remoteMediaCache.clear();
  remoteVideoCache.clear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
});

const show = (fetchUrl = CLIP, online = true) =>
  act(async () =>
    root.render(
      <I18nProvider>
        <DesktopVideoPreview executorId="dev-1" executorOnline={online} fetchUrl={fetchUrl} fileName="night.mp4" />
      </I18nProvider>,
    ),
  );
const cover = () => host.querySelector('.nara-video-cover')?.getAttribute('src') ?? null;

it('shows the cover before the video is asked for, and keeps it until the first frame', async () => {
  const fetchMedia = vi.spyOn(api, 'fetchRemoteMedia').mockImplementation(async (_device, _url, opts) =>
    opts?.thumbnail
      ? { url: 'data:image/webp;base64,AA', mimeType: 'image/webp', size: 1 }
      : { url: 'blob:clip', mimeType: 'video/mp4', size: 9 },
  );
  await show();
  expect(cover()).toBe('data:image/webp;base64,AA');
  expect(fetchMedia.mock.calls.map(([, , opts]) => opts?.thumbnail)).toEqual([true]);
  await act(async () => host.querySelector<HTMLButtonElement>('.nara-video-play-btn')!.click());
  const video = host.querySelector('video')!;
  expect([video.getAttribute('src'), video.getAttribute('poster')]).toEqual(['blob:clip', 'data:image/webp;base64,AA']);
});

it('falls back to the plain row, without asking again, when the computer has no cover', async () => {
  vi.useFakeTimers();
  const fetchMedia = vi
    .spyOn(api, 'fetchRemoteMedia')
    .mockRejectedValue(Object.assign(new Error('PREVIEW_UNAVAILABLE'), { code: 'PREVIEW_UNAVAILABLE' }));
  await show();
  await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)));
  vi.useRealTimers();
  expect(cover()).toBeNull();
  expect(host.querySelector<HTMLButtonElement>('.nara-video-play-btn')!.disabled).toBe(false);
  expect(fetchMedia).toHaveBeenCalledOnce();
});

it('asks for no cover while the computer is offline', async () => {
  const fetchMedia = vi.spyOn(api, 'fetchRemoteMedia');
  await show(CLIP, false);
  expect(fetchMedia).not.toHaveBeenCalled();
});

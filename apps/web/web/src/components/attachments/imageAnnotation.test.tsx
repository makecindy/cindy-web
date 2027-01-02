// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { api } from '../../api';
import { MAX_ATTACHMENTS, type NaraSerializedAttachment } from '../../attachments';
import { I18nProvider } from '../../i18n';
import { LocalDraftBlobStore } from '../../newThreadDraftBlobStore';
import { stageLocalAttachment, uploadLocalAttachment } from '../../outbox';
import { sanitizeSerializedAttachment } from '../../draftStorage';
import {
  ImageLightbox,
  useComposerAttachments,
  type LightboxImageTarget,
} from '../ComposerAttachments';
import { marksToStrokes } from './imageAnnotation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SHOT: LightboxImageTarget = { url: 'https://pictures.example/shot.png', name: 'shot.png' };
const uploaded = (file: File): NaraSerializedAttachment => ({
  id: file.name,
  name: file.name,
  path: `xdt-oss-attach://m/${file.name}`,
  ext: 'png',
  size: file.size,
  sha256: 'ab',
  category: 'image',
  mimeType: file.type,
  originalName: file.name,
});

let root: Root;
let host: HTMLDivElement;
let composer: ReturnType<typeof useComposerAttachments>;
let drawn: { x: number; y: number }[];
const original = new Blob(['original'], { type: 'image/png' });

beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  drawn = [];
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    { left: 0, top: 0, width: 200, height: 100, right: 200, bottom: 100, x: 0, y: 0 } as DOMRect,
  );
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => original })));
  vi.stubGlobal('createImageBitmap', async () => ({ width: 200, height: 100, close: () => {} }));
  URL.createObjectURL = vi.fn(() => 'blob:picture');
  URL.revokeObjectURL = vi.fn();
  const point = (x: number, y: number) => void drawn.push({ x: Math.round(x), y: Math.round(y) });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    drawImage: () => {}, beginPath: () => {}, moveTo: point, lineTo: point, stroke: () => {},
  } as unknown as null);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) =>
    done(new Blob(['annotated'], { type })),
  );
  vi.spyOn(api, 'uploadAttachment').mockImplementation(async (_device, file) => uploaded(file));
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Page({ picture = SHOT, canWrite = true }: { picture?: LightboxImageTarget; canWrite?: boolean }) {
  const attachments = useComposerAttachments({ executorId: 'dev-1', scopeKey: 'task' });
  composer = attachments;
  const [target, setTarget] = useState<LightboxImageTarget | null>(picture);
  return (
    <I18nProvider>
      <ImageLightbox
        target={target}
        onClose={() => setTarget(null)}
        onAnnotated={
          canWrite
            ? (file) => {
                if (!attachments.hasRoomFor(1)) return false;
                attachments.addFiles([file]);
                return true;
              }
            : undefined
        }
      />
    </I18nProvider>
  );
}

const show = (props: Parameters<typeof Page>[0] = {}) =>
  act(async () => root.render(<Page {...props} />));
const button = (title: string) => host.querySelector<HTMLButtonElement>(`button[title="${title}"]`);
const click = (title: string) => act(async () => button(title)!.click());
const press = (key: string) =>
  act(async () => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })));
const pointer = (type: string, clientX: number, clientY: number) =>
  act(async () =>
    void host
      .querySelector('.rich-annotate-stage')!
      .dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX, clientY })),
  );
const marks = () => host.querySelectorAll('.rich-annotate-mark').length;

async function openEditor() {
  await click('Annotate image');
  await act(() => import('./ImageAnnotator'));
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(host.querySelector('.rich-annotate-image img')).not.toBeNull();
  });
  await act(async () => host.querySelector('.rich-annotate-image img')!.dispatchEvent(new Event('load')));
}
async function drawBox() {
  await click('Box');
  await pointer('pointerdown', 20, 20);
  await pointer('pointermove', 100, 60);
  await pointer('pointerup', 100, 60);
}

it('adds a marked copy to the message and says where the marks are', async () => {
  await show();
  await openEditor();
  expect(button('Add to chat')!.disabled).toBe(true);
  await drawBox();
  await click('Add to chat');

  expect(host.querySelector('[role="dialog"]')).toBeNull();
  const file = composer.items[0]!.file!;
  expect([file.name, await file.text()]).toEqual(['shot-annotated.png', 'annotated']);
  expect(await original.text()).toBe('original');
  expect(drawn).toContainEqual({ x: 100, y: 60 });
  expect(composer.readyAttachments).toEqual([
    { ...uploaded(file), annotated: true, annotationRegions: [{ x0: 0.1, y0: 0.2, x1: 0.5, y1: 0.6 }] },
  ]);
});

it('asks before a drawing goes, and returns to the picture without one', async () => {
  await show();
  await openEditor();
  await press('Escape');
  expect(button('Close preview')).not.toBeNull();

  await openEditor();
  await drawBox();
  await press('Escape');
  await click('Cancel annotation');
  const answer = (text: string) =>
    act(async () => [...host.querySelectorAll('button')].find((node) => node.textContent === text)!.click());
  await answer('Keep annotating');
  expect(marks()).toBe(1);

  await press('Escape');
  await answer('Discard');
  expect(host.querySelector('.rich-annotate')).toBeNull();
  expect(button('Close preview')).not.toBeNull();
  expect(composer.items).toHaveLength(0);
});

it('keeps the drawing when the message is full or the picture cannot be saved', async () => {
  await show();
  await act(async () =>
    composer.addFiles(Array.from({ length: MAX_ATTACHMENTS }, (_, i) => new File(['x'], `${i}.txt`))),
  );
  await openEditor();
  await drawBox();
  await click('Add to chat');
  expect(host.querySelector('[role="alert"]')!.textContent).toContain(`Up to ${MAX_ATTACHMENTS}`);
  expect(marks()).toBe(1);

  vi.stubGlobal('createImageBitmap', async () => Promise.reject(new Error('decode')));
  await click('Add to chat');
  expect(host.querySelector('[role="alert"]')!.textContent).toBe('Could not save annotation');
  expect(marks()).toBe(1);
});

it('drops a picture that is ready only after another task took the page', async () => {
  let finish = () => {};
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => {
    finish = () => done(new Blob(['annotated']));
  });
  const onAnnotated = vi.fn(() => true);
  const page = (target: LightboxImageTarget | null) =>
    act(async () =>
      root.render(
        <I18nProvider>
          <ImageLightbox target={target} onClose={() => {}} onAnnotated={onAnnotated} />
        </I18nProvider>,
      ),
    );
  await page(SHOT);
  await openEditor();
  await drawBox();
  await click('Add to chat');
  await page(null);
  await act(async () => finish());
  expect(onAnnotated).not.toHaveBeenCalled();
});

it('keeps app shortcuts from leaving the page while drawing', async () => {
  const shortcut = vi.fn();
  window.addEventListener('keydown', shortcut);
  await show();
  await press(',');
  await openEditor();
  await press(',');
  window.removeEventListener('keydown', shortcut);
  expect(shortcut).toHaveBeenCalledTimes(1);
});

it('annotates the image that was paged to, and stays on it while drawing', async () => {
  const second = { url: 'https://pictures.example/two.png', name: 'two.png' };
  await show({ picture: { ...SHOT, gallery: [SHOT, second] } });
  await click('Next image');
  await openEditor();
  await drawBox();
  await act(async () => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })));
  expect(marks()).toBe(1);
  await click('Add to chat');
  expect(composer.items[0]!.file!.name).toBe('two-annotated.png');
});

it('says so when the site of a picture does not let the page read it', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
  await show();
  await click('Annotate image');
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("doesn't allow annotating it here");
  expect(host.querySelector('.rich-annotate')).toBeNull();
});

it('asks the computer again when the link to its picture has run out', async () => {
  vi.stubGlobal(
    'Image',
    class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      referrerPolicy = '';
      removeAttribute() {}
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    },
  );
  const fetchPicture = vi.fn(async (url: string) =>
    url.endsWith('old') ? { ok: false, status: 403 } : { ok: true, blob: async () => original },
  );
  vi.stubGlobal('fetch', fetchPicture);
  const revoke = vi.fn();
  vi.spyOn(api, 'fetchRemoteMedia')
    .mockResolvedValueOnce({ url: 'https://store.example/old', mimeType: 'image/png', size: 8 })
    .mockResolvedValueOnce({ url: 'https://store.example/new', mimeType: 'image/png', size: 8, revoke });
  await show({
    picture: { url: 'cindy-media://blobs/shot.png', previewUrl: 'blob:small', name: 'shot.png', executorId: 'dev-1', executorOnline: true },
  });
  await openEditor();
  expect(revoke).toHaveBeenCalledOnce();
});

it('is offered only for still pictures, where a message can be written', async () => {
  await show({ canWrite: false });
  expect(button('Annotate image')).toBeNull();
  act(() => root.unmount());
  root = createRoot(host);
  await show({ picture: { url: 'https://pictures.example/loop.gif', name: 'loop.gif' } });
  expect(button('Annotate image')).toBeNull();
});

it.each([
  ['PNG', `\x89PNG\r\n\x1a\n\0\0\0\x04tEXtIDAT\0\0\0\0\0\0\0\x08acTL`],
  ['WebP', 'RIFF    WEBPVP8X    \x02'],
  ['GIF', 'GIF89a'],
  ['AVIF', '\0\0\0\x20ftypavis'],
])('refuses an animated %s, of which only one frame could be sent', async (_kind, bytes) => {
  const animated = new Blob([Uint8Array.from(bytes, (char) => char.charCodeAt(0))], { type: 'image/png' });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, blob: async () => animated })));
  await show();
  await click('Annotate image');
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("Can't annotate right now");
});

it('points an arrow head at its end whatever the shape of the picture', () => {
  const [line, head] = marksToStrokes([{ id: 'A1', type: 'arrow', x: 0, y: 0.5, x2: 1, y2: 0.5 }], 1000, 100);
  expect(line!.points).toEqual([{ x: 0, y: 0.5 }, { x: 1, y: 0.5 }]);
  const [above, tip, below] = head!.points;
  expect(tip).toEqual({ x: 1, y: 0.5 });
  expect(above!.x).toBeCloseTo(below!.x);
  expect(above!.x).toBeLessThan(1);
  expect(above!.y + below!.y).toBeCloseTo(1);
});

it('still names the marks of a picture kept in the browser over a reload', async () => {
  const rows = new Map<string, { key: string; blob: Blob }>();
  const request = (result: unknown) => {
    const pending = { result, onsuccess: () => {} };
    queueMicrotask(() => pending.onsuccess());
    return pending;
  };
  const transaction = () => {
    const tx = {
      oncomplete: () => {},
      objectStore: () => ({
        // The browser keeps the bytes, not the File that was handed over.
        put: (row: { key: string; blob: Blob }) => rows.set(row.key, { ...row, blob: new Blob([row.blob]) }),
        get: (key: string) => request(rows.get(key)),
      }),
    };
    queueMicrotask(() => tx.oncomplete());
    return tx;
  };
  vi.stubGlobal('indexedDB', { open: () => request({ transaction }) });
  await show();
  await openEditor();
  await drawBox();
  await click('Add to chat');
  const item = composer.items[0]!;
  await new LocalDraftBlobStore().put('account', 'picture-1', item.file!);
  const kept = await new LocalDraftBlobStore().get('account', 'picture-1');
  expect(kept).not.toBe(item.file);

  await act(async () => composer.removeItem(item.localId));
  await act(async () => composer.addFiles([kept!]));
  const box = [{ x0: 0.1, y0: 0.2, x1: 0.5, y1: 0.6 }];
  expect(composer.readyAttachments[0]).toMatchObject({ annotated: true, annotationRegions: box });

  const waiting = stageLocalAttachment('account', kept!);
  const sent = await uploadLocalAttachment('account', 'dev-1', waiting);
  expect(sanitizeSerializedAttachment(JSON.parse(JSON.stringify(sent)))).toMatchObject({
    annotated: true,
    annotationRegions: box,
  });
});

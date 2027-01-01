// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutomaticProjectIcon } from '@cindy/maker-shared/project-alias-sync';

import { api } from '../api';
import { I18nProvider } from '../i18n';
import { clearProjectImages } from '../projectImages';
import type { ProjectSummary } from '../projects';
import { ProjectSummaryIcon } from './ProjectIcon';
import { ProjectIconModal } from './ProjectIconModal';

const LOGO = 'data:image/png;base64,AAAA';
const project = {
  id: 'dev-mac::app',
  deviceId: 'dev-mac',
  deviceName: 'MacBook',
  deviceOnline: true,
  dir: '/work/app',
  name: 'Blue app',
  icon: null,
  iconUnreadable: false,
  findsIcon: true,
  settingsVersion: 12,
} as ProjectSummary;
const found = (patch: Partial<AutomaticProjectIcon> = {}): AutomaticProjectIcon => ({
  image: LOGO,
  source: 'public/logo.png',
  kind: 'local',
  candidate: false,
  ...patch,
});

describe('project icons', () => {
  let container: HTMLDivElement;
  let root: Root;
  const onSaved = vi.fn();
  const lookUp = vi.fn<typeof api.getRunnerProjectAutoIcon>();
  const save = vi.fn<typeof api.saveRunnerProject>();

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    localStorage.setItem('nara_locale', 'en');
    onSaved.mockReset();
    lookUp.mockReset().mockResolvedValue(found({ image: null, source: '', kind: 'none' }));
    save.mockReset().mockResolvedValue({ dir: '/work/app' });
    vi.spyOn(api, 'getRunnerProjectAutoIcon').mockImplementation(lookUp);
    vi.spyOn(api, 'saveRunnerProject').mockImplementation(save);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    clearProjectImages();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const render = (node: React.ReactNode) =>
    act(async () => root.render(<I18nProvider initialLocale="en">{node}</I18nProvider>));
  const open = (patch: Partial<ProjectSummary> = {}) =>
    render(<ProjectIconModal project={{ ...project, ...patch }} onClose={() => undefined} onSaved={onSaved} />);
  const click = (target: HTMLElement | null | undefined) => act(async () => target!.click());
  const button = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  const radio = (label: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  const tab = (label: string) =>
    click([...container.querySelectorAll('.nara-seg-item')].find((el) => el.textContent === label) as HTMLElement);
  const use = () => container.querySelector<HTMLButtonElement>('.nara-btn-primary')!;
  const preview = () => container.querySelector('.nara-project-icon-preview')!;
  const type = (label: string, text: string) =>
    act(async () => {
      const field = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  const savedIcons = () => save.mock.calls.map(([deviceId, input]) => [deviceId, input.dir, input.icon]);

  describe('the icon a device finds', () => {
    const icon = (patch: Partial<ProjectSummary> = {}) =>
      render(<ProjectSummaryIcon project={{ ...project, ...patch }} size={22} />);
    const image = () => container.querySelector('img')?.getAttribute('src') ?? null;

    it('stands where none was chosen, and stays while the device is offline', async () => {
      lookUp.mockResolvedValue(found());
      await icon();
      expect(image()).toBe(LOGO);
      await icon({ deviceOnline: false });
      expect(image()).toBe(LOGO);
      await icon({ icon: 'symbol:Rocket' });
      expect(image()).toBeNull();
      expect(lookUp).toHaveBeenCalledTimes(1);
    });

    it('is only offered when it is a guess, and never hides an icon this version cannot read', async () => {
      lookUp.mockResolvedValue(found({ candidate: true, kind: 'github' }));
      await icon();
      expect(container.textContent).toBe('BA');
      clearProjectImages();
      lookUp.mockClear();
      await icon({ dir: '/work/other', iconUnreadable: true });
      await icon({ dir: '/work/older', findsIcon: false });
      expect(lookUp).not.toHaveBeenCalled();
    });

    it('is asked for again once the device is back', async () => {
      lookUp.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(found());
      await icon();
      expect(container.textContent).toBe('BA');
      await icon({ deviceOnline: false });
      await icon();
      expect(image()).toBe(LOGO);
    });

    it('changes everywhere it is shown when it is read again', async () => {
      const start = Date.now();
      const now = vi.spyOn(Date, 'now').mockReturnValue(start);
      const list = <ProjectSummaryIcon key="list" project={project} size={36} />;
      await render([list]);
      expect(container.textContent).toBe('BA');
      now.mockReturnValue(start + 60 * 60_000);
      lookUp.mockResolvedValue(found());
      await render([list, <ProjectSummaryIcon key="detail" project={project} size={22} />]);
      expect(container.querySelectorAll('img')).toHaveLength(2);
    });

    it('is asked for two projects at a time, and only while they are shown to the same account', async () => {
      const answers: Array<() => void> = [];
      lookUp.mockImplementation(() => new Promise((resolve) => answers.push(() => resolve(found()))));
      await render(
        ['a', 'b', 'c', 'd', 'e'].map((dir) => (
          <ProjectSummaryIcon key={dir} project={{ ...project, dir }} size={22} />
        )),
      );
      expect(lookUp.mock.calls.map(([, dir]) => dir)).toEqual(['a', 'b']);
      await act(async () => answers[0]!());
      expect(lookUp.mock.calls.map(([, dir]) => dir)).toEqual(['a', 'b', 'c']);
      // Leaving the list for one project: the others are no longer worth the wait.
      await render(<ProjectSummaryIcon key="f" project={{ ...project, dir: 'f' }} size={22} />);
      await act(async () => answers[1]!());
      expect(lookUp.mock.calls.map(([, dir]) => dir)).toEqual(['a', 'b', 'c', 'f']);
      await render(['g', 'h'].map((dir) => <ProjectSummaryIcon key={dir} project={{ ...project, dir }} size={22} />));
      clearProjectImages();
      await act(async () => answers.forEach((answer) => answer()));
      expect(lookUp).toHaveBeenCalledTimes(4);
    });
  });

  it('saves a symbol in the chosen color', async () => {
    await open();
    expect(use().disabled).toBe(true);
    await click(radio('Rocket'));
    await click(radio('Ocean'));
    await click(use());
    expect(savedIcons()).toEqual([['dev-mac', '/work/app', 'symbol:Rocket:gradient-ocean']]);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it('offers only what the computer can store', async () => {
    await open({ settingsVersion: 9 });
    expect(radio('Blue')).not.toBeNull();
    expect(radio('Mint')).toBeNull();
    expect(radio('Cindy Mark')).toBeNull();
    await open({ settingsVersion: 2 });
    expect(radio('Blue')).toBeNull();
    await click(radio('Rocket'));
    await click(use());
    expect(savedIcons()[0]![2]).toBe('symbol:Rocket');
  });

  it('takes one or two letters and leaves out colors letters cannot have', async () => {
    await open({ icon: 'symbol:Rocket:gradient-ocean' });
    await tab('Letters');
    expect(preview().textContent).toContain('BA');
    expect(radio('Ocean')).toBeNull();
    for (const text of ['abc', 'AB:blue', '']) {
      await type('Letters', text);
      expect(use().disabled).toBe(true);
    }
    await type('Letters', 'XY');
    await click(radio('Teal'));
    await click(use());
    expect(savedIcons()[0]![2]).toBe('text:XY:teal');
  });

  it('takes an emoji that is not in the list, and nothing else', async () => {
    await open();
    await tab('Emoji');
    await type('Or paste an emoji', 'cat');
    expect(use().disabled).toBe(true);
    await type('Or paste an emoji', ' 🦉 ');
    await click(use());
    expect(savedIcons()[0]![2]).toBe('🦉');
  });

  it('goes back to the icon the device finds', async () => {
    lookUp.mockResolvedValue(found());
    await open({ icon: '🦉' });
    expect(preview().querySelector('img')).toBeNull();
    await click(button('Restore default'));
    expect(preview().querySelector('img')).not.toBeNull();
    expect(preview().textContent).toContain('public/logo.png');
    await click(use());
    expect(savedIcons()[0]![2]).toBeNull();
  });

  it('offers the avatar of the GitHub account', async () => {
    lookUp.mockResolvedValue(found({ candidate: true, kind: 'github' }));
    await open();
    expect(preview().textContent).toContain('Using initials');
    await click(button('Use GitHub account avatar'));
    await click(use());
    expect(savedIcons()[0]![2]).toBe(LOGO);
  });

  it('says that an icon cannot be read, and replaces it only by a choice', async () => {
    await open({ iconUnreadable: true });
    expect(preview().textContent).toContain('It stays until you choose another');
    expect(use().disabled).toBe(true);
    await click(button('Restore default'));
    expect(preview().textContent).toContain('Using initials');
    await click(use());
    expect(savedIcons()[0]![2]).toBeNull();
  });

  it('takes no other choice while one is being saved', async () => {
    save.mockReturnValue(new Promise(() => undefined));
    await open();
    await click(radio('Rocket'));
    await click(use());
    await click(radio('Heart'));
    await click(button('Restore default'));
    expect(radio('Rocket')!.checked).toBe(true);
  });

  it('keeps the choice when the computer refuses it', async () => {
    save.mockRejectedValueOnce(new Error('[IPC_ERROR] [PRECONDITION_FAILED] Project account changed'));
    await open();
    await click(radio('Rocket'));
    await click(use());
    expect(onSaved).not.toHaveBeenCalled();
    const alert = container.querySelector('[role="alert"]')!;
    expect(alert.getAttribute('title')).toContain('Project account changed');
    expect(radio('Rocket')!.checked).toBe(true);
    await click(use());
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  describe('an uploaded picture', () => {
    const pick = (file: File) =>
      act(async () => {
        const input = container.querySelector<HTMLInputElement>('input[type="file"]')!;
        Object.defineProperty(input, 'files', { configurable: true, value: [file] });
        input.dispatchEvent(new Event('change', { bubbles: true }));
      });
    const drawImage = vi.fn();
    const encode = vi.fn<(type?: string) => string>();

    beforeEach(() => {
      drawImage.mockReset();
      encode.mockReset().mockReturnValue(LOGO);
      vi.stubGlobal('createImageBitmap', async () => ({ width: 400, height: 200, close: () => undefined }));
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage } as never);
      vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(encode);
    });

    it('is cut to a square, and compressed when the computer would refuse its size', async () => {
      encode.mockImplementation((mime) =>
        mime === 'image/png' ? `data:image/png;base64,${'A'.repeat(300_000)}` : 'data:image/jpeg;base64,AAAA',
      );
      await open();
      await tab('Image');
      await pick(new File(['x'], 'logo.png', { type: 'image/png' }));
      expect(drawImage.mock.calls[0]!.slice(1)).toEqual([100, 0, 200, 200, 0, 0, 256, 256]);
      await click(use());
      expect(savedIcons()[0]![2]).toBe('data:image/jpeg;base64,AAAA');
    });

    it('does not replace what was chosen while it was being read', async () => {
      let decoded!: () => void;
      vi.stubGlobal(
        'createImageBitmap',
        () => new Promise((resolve) => (decoded = () => resolve({ width: 9, height: 9, close: () => undefined }))),
      );
      await open();
      await tab('Image');
      await pick(new File(['x'], 'logo.png', { type: 'image/png' }));
      expect(use().disabled).toBe(true);
      await tab('Icons');
      await click(radio('Rocket'));
      await act(async () => decoded());
      await click(use());
      expect(savedIcons()[0]![2]).toBe('symbol:Rocket');
    });

    it('is refused when it is no picture a computer takes', async () => {
      await open();
      await tab('Image');
      await pick(new File(['x'], 'logo.svg', { type: 'image/svg+xml' }));
      expect(container.querySelector('[role="alert"]')!.textContent).toContain('Could not read this image');
      expect(use().disabled).toBe(true);
    });
  });
});

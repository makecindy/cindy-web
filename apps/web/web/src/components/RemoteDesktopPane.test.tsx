// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RemoteDesktopPermissions } from '@cindy/device-link';
import type { ViewerSnapshot } from '../remoteDesktop/viewerController';

const viewers = vi.hoisted(() => {
  return [] as Array<{
    privacyScreen: boolean | undefined;
    swapCmdCtrl: boolean | undefined;
    inject: ReturnType<typeof vi.fn>;
    setSwapCmdCtrl: ReturnType<typeof vi.fn>;
    video: unknown;
    setVideo: ReturnType<typeof vi.fn>;
    hostMute: boolean | undefined;
    lockOnExit: boolean | undefined;
    idleMinutes: number | undefined;
    onLockFailed: (() => void) | undefined;
    setHostMute: ReturnType<typeof vi.fn>;
    setLockOnExit: ReturnType<typeof vi.fn>;
    setIdleMinutes: ReturnType<typeof vi.fn>;
    followWindow: boolean | undefined;
    resume: { displayId: string; lease: string; followWindow?: boolean } | undefined;
    setHidden: ReturnType<typeof vi.fn>;
    changed: (state: unknown) => void;
    dispose: ReturnType<typeof vi.fn>;
    retry: ReturnType<typeof vi.fn>;
    setPrivacyScreen: ReturnType<typeof vi.fn>;
    selectDisplay: ReturnType<typeof vi.fn>;
    setFollowWindow: ReturnType<typeof vi.fn>;
    moveWindowHere: ReturnType<typeof vi.fn>;
  }>;
});

vi.mock('../api', () => ({
  api: { remoteDesktopRequest: vi.fn(async () => ({})), remoteDesktopIce: vi.fn() },
}));

vi.mock('../remoteDesktop/touchSurface', () => ({
  RemoteDesktopTouchSurface: class {
    setEnabled() {}
    modeChanged() {}
    dispose() {}
  },
}));

vi.mock('../remoteDesktop/viewerController', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../remoteDesktop/viewerController')>();
  return {
    leavingStop: actual.leavingStop,
    viewerFailureOf: actual.viewerFailureOf,
    NaraDesktopViewer: class {
      constructor(
        _transport: unknown,
        _root: HTMLElement,
        changed: (state: unknown) => void,
        options: {
          privacyScreen?: boolean;
          swapCmdCtrl?: boolean;
          video?: unknown;
          hostMute?: boolean;
          lockOnExit?: boolean;
          idleMinutes?: number;
          onLockFailed?: () => void;
          followWindow?: boolean;
          resume?: { displayId: string; lease: string; followWindow?: boolean };
        },
      ) {
        viewers.push({
          privacyScreen: options.privacyScreen,
          swapCmdCtrl: options.swapCmdCtrl,
          inject: vi.fn(() => true),
          setSwapCmdCtrl: vi.fn(),
          video: options.video,
          setVideo: vi.fn(),
          hostMute: options.hostMute,
          lockOnExit: options.lockOnExit,
          idleMinutes: options.idleMinutes,
          onLockFailed: options.onLockFailed,
          setHostMute: vi.fn(),
          setLockOnExit: vi.fn(),
          setIdleMinutes: vi.fn(),
          followWindow: options.followWindow,
          resume: options.resume,
          setHidden: vi.fn(),
          changed,
          dispose: vi.fn((leaving?: boolean) => (leaving === false ? { displayId: 'd2', lease: 'l1' } : null)),
          retry: vi.fn(),
          setPrivacyScreen: vi.fn(),
          selectDisplay: vi.fn(),
          setFollowWindow: vi.fn(),
          moveWindowHere: vi.fn(async () => 'moved' as const),
        });
        Object.assign(this, viewers[viewers.length - 1]);
      }
      setLinkDirect() {}
    },
  };
});

import { api } from '../api';
import { RemoteDesktopPane } from './RemoteDesktopPane';

const SNAPSHOT: ViewerSnapshot = {
  status: 'live',
  error: null,
  ready: true,
  controlling: true,
  controlPending: false,
  waitingForDisplay: false,
  caps: { version: 1, enabled: true, canControl: true, platform: 'darwin', displays: [], privacyScreen: true },
  displayId: 'd1',
  followWindow: true,
  windowTarget: null,
  moveWindowPending: false,
  transport: 'video',
  latency: 20,
  privacyScreen: true,
  privacy: 'applied',
  hostMute: false,
  hostMuteFailed: false,
  lockOnExit: false,
  idleMinutes: 5,
  swapCmdCtrl: null,
};

const MULTI_DISPLAY_SNAPSHOT: ViewerSnapshot = {
  ...SNAPSHOT,
  caps: {
    ...SNAPSHOT.caps!,
    windowDisplay: true,
    displays: [
      { id: 'd1', name: 'Built-in Display', width: 1440, height: 900 },
      { id: 'd2', name: 'Studio Display', width: 1920, height: 1080 },
    ],
  },
};

let container: HTMLDivElement;
let root: Root;

const onToast = vi.fn();

function render(props: { deviceId?: string; online?: boolean; handoff?: string } = {}) {
  act(() => {
    root.render(
      <RemoteDesktopPane
        deviceId={props.deviceId ?? 'mac-1'}
        online={props.online ?? true}
        active
        linkDirect={false}
        handoff={props.handoff}
        onToast={onToast}
      />,
    );
  });
}

function privacyButton(): HTMLButtonElement | null {
  return container.querySelector('.nara-rd-privacy');
}

function swapButton(): HTMLButtonElement | null {
  return container.querySelector('.nara-rd-swap');
}

function followButton(): HTMLButtonElement | null {
  return container.querySelector('.nara-rd-follow');
}

function windowBanner(): HTMLElement | null {
  return container.querySelector('.nara-rd-window-banner');
}

function windowStatusRegion(): HTMLElement | null {
  return container.querySelector('.nara-sr-only[role="status"]');
}

describe('RemoteDesktopPane safety', () => {
  beforeEach(() => {
    (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
    localStorage.clear();
    viewers.length = 0;
    vi.mocked(api.remoteDesktopRequest).mockClear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it('treats closing the pane as leaving and a device going offline as a dropped connection it resumes', () => {
    render();
    expect(viewers[0]!.resume).toBeUndefined();
    render({ online: false });
    expect(viewers[0]!.dispose).toHaveBeenCalledWith(false);
    render({ online: true });
    expect(viewers[1]!.resume).toEqual({ displayId: 'd2', lease: 'l1' });
    act(() => root.unmount());
    expect(viewers[1]!.dispose).toHaveBeenCalledWith(true);
    root = createRoot(container);
  });

  describe('settings menu', () => {
    const trigger = () => container.querySelector<HTMLButtonElement>('button[aria-label="Settings"]');
    const choose = (label: string) =>
      act(() =>
        [...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')]
          .find((item) => item.textContent === label)!
          .click(),
      );
    const live = (viewer: number, caps: object) =>
      act(() => viewers[viewer]!.changed({ ...SNAPSHOT, caps: { ...SNAPSHOT.caps!, ...caps } }));

    it('offers only what the computer can do', () => {
      render();
      live(0, {});
      expect(trigger()).toBeNull();
      live(0, { videoSettings: true });
      act(() => trigger()!.click());
      expect(document.querySelector('[role="menuitemcheckbox"]')).toBeNull();
      expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(5);
    });

    it('closes with Tab and gives the focus back to its button', () => {
      render();
      live(0, { videoSettings: true });
      act(() => trigger()!.click());
      act(() => {
        document
          .querySelector('[role="menuitemradio"]')!
          .dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      });
      expect(document.querySelector('[role="menu"]')).toBeNull();
      expect(document.activeElement).toBe(trigger());
    });

    it('keeps the picture for later visits, and the sound only for the same computer until the pane closes', () => {
      render();
      expect(viewers[0]!.video).toEqual({ fps: 30, quality: 'auto', audio: false });
      live(0, { videoSettings: true, systemAudio: true });
      act(() => trigger()!.click());
      choose('HD');
      choose('60 fps');
      choose('Sound');
      const chosen = { fps: 60, quality: 'hd', audio: true };
      expect(viewers[0]!.setVideo).toHaveBeenLastCalledWith(chosen);
      choose('HD');
      expect(viewers[0]!.setVideo).toHaveBeenCalledTimes(3);
      render({ online: false });
      render({ online: true });
      expect(viewers[1]!.video).toEqual(chosen);
      render({ deviceId: 'mac-2' });
      expect(viewers[2]!.video).toEqual({ ...chosen, audio: false });
      render();
      expect(viewers[3]!.video).toEqual({ ...chosen, audio: false });
      act(() => root.unmount());
      root = createRoot(container);
      render();
      expect(viewers[4]!.video).toEqual({ ...chosen, audio: false });
    });
  });

  describe('muting and locking the computer', () => {
    const CAPS = { hostMute: true, lockOnExit: true, idleLock: true };
    const open = () =>
      act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Settings"]')!.click());
    const items = () => [...document.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]')];
    const labels = () => items().map((item) => item.textContent);
    const choose = (label: string) => act(() => items().find((item) => item.textContent === label)!.click());
    const live = (viewer: number, caps: object, state: Partial<ViewerSnapshot> = {}) =>
      act(() => viewers[viewer]!.changed({ ...SNAPSHOT, ...state, caps: { ...SNAPSHOT.caps!, ...caps } }));

    it('leaves the computer unmuted and unlocked, and its idle lock at five minutes, until asked', () => {
      render();
      expect(viewers[0]).toMatchObject({ hostMute: false, lockOnExit: false, idleMinutes: 5 });
      localStorage.setItem('nara:rd-idle-minutes:mac-2', '7');
      render({ deviceId: 'mac-2' });
      expect(viewers[1]!.idleMinutes).toBe(5);
    });

    it('offers each only on a computer that can do it, and no idle time where the computer uses its own', () => {
      render();
      live(0, { hostMute: true });
      open();
      expect(labels()).toEqual(['Mute the remote computer while connected']);
      live(0, { lockOnExit: true });
      expect(labels()).toEqual(['Lock the computer when you leave']);
      live(0, { idleLock: true });
      expect(labels()).toEqual(['Never', '1 minute', '5 minutes', '10 minutes', '15 minutes', '30 minutes']);
      live(0, { idleLock: true, hostIdle: true });
      expect(document.querySelector('[role="menu"]')).toBeNull();
    });

    it('tells whether leaving locks the computer or covers its screen', () => {
      render();
      live(0, { lockOnExit: true });
      open();
      const described = () => document.getElementById(items()[0]!.getAttribute('aria-describedby')!)!.textContent;
      expect(described()).toBe('Also when you go back to the chat or the connection drops');
      live(0, { lockOnExit: true, exitProtection: 'privacy-screen' });
      expect(labels()).toEqual(['Show the privacy screen when you leave']);
      expect(described()).toContain('Touching the computer then locks it');
    });

    it('remembers the locks for each computer, and the mute only until the pane closes', () => {
      render();
      live(0, CAPS);
      open();
      choose('Mute the remote computer while connected');
      expect(viewers[0]!.setHostMute).toHaveBeenCalledWith(true);
      choose('Lock the computer when you leave');
      expect(viewers[0]!.setLockOnExit).toHaveBeenCalledWith(true);
      choose('30 minutes');
      expect(viewers[0]!.setIdleMinutes).toHaveBeenCalledWith(30);
      live(0, CAPS, { hostMute: true, lockOnExit: true, idleMinutes: 30 });
      render({ online: false });
      render({ online: true });
      expect(viewers[1]).toMatchObject({ hostMute: true, lockOnExit: true, idleMinutes: 30 });
      live(1, CAPS, { hostMute: true, lockOnExit: true, idleMinutes: 30 });
      render({ deviceId: 'mac-2' });
      expect(viewers[2]).toMatchObject({ hostMute: false, lockOnExit: false, idleMinutes: 5 });
      render();
      expect(viewers[3]).toMatchObject({ hostMute: false, lockOnExit: true, idleMinutes: 30 });
    });

    it('keeps the locks through a reconnect in a browser that stores nothing', () => {
      const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('full');
      });
      render();
      live(0, CAPS, { lockOnExit: true, idleMinutes: 30 });
      render({ online: false });
      render({ online: true });
      expect(viewers[1]).toMatchObject({ lockOnExit: true, idleMinutes: 30 });
      setItem.mockRestore();
    });

    it('says when the mute was refused and when the lock could not be confirmed', () => {
      render();
      live(0, CAPS, { hostMuteFailed: true });
      open();
      expect(document.querySelector('[role="alert"]')!.textContent).toBe(
        'Couldn’t change the remote computer’s mute setting',
      );
      viewers[0]!.onLockFailed!();
      expect(onToast).toHaveBeenCalledWith(expect.stringContaining('Could not confirm that the computer locked'), 'error');
    });

    it('locks a computer whose dropped connection was still kept when the pane closes, and says if that failed', async () => {
      render();
      viewers[0]!.dispose.mockReturnValue({ displayId: 'd1', lease: 'l1', lockScreen: true });
      render({ online: false });
      onToast.mockClear();
      vi.mocked(api.remoteDesktopRequest).mockRejectedValueOnce(new Error('offline'));
      await act(async () => root.unmount());
      root = createRoot(container);
      expect(api.remoteDesktopRequest).toHaveBeenCalledWith('mac-1', { op: 'stop', lease: 'l1', lockScreen: true });
      expect(onToast).toHaveBeenCalledTimes(1);
    });
  });

  it('treats moving from one computer to another that is offline as leaving the first', () => {
    render();
    render({ deviceId: 'mac-2', online: false });
    expect(viewers[0]!.dispose).toHaveBeenCalledWith(true);
  });

  it('does not resume another computer after a dropped connection, and stops the first without locking on the way', () => {
    render();
    render({ online: false });
    render({ deviceId: 'mac-2', online: true });
    expect(viewers[1]!.resume).toBeUndefined();
    expect(api.remoteDesktopRequest).toHaveBeenCalledWith('mac-1', { op: 'stop', lease: 'l1' });
  });

  it('stops the lease a dropped connection kept without locking when the pane moves to another offline computer', () => {
    render();
    render({ online: false });
    render({ deviceId: 'mac-2', online: false });
    expect(api.remoteDesktopRequest).toHaveBeenCalledWith('mac-1', { op: 'stop', lease: 'l1' });
    render({ deviceId: 'mac-1', online: true });
    expect(viewers[1]!.resume).toBeUndefined();
  });

  it('stops the lease a dropped connection kept without locking when the pane is closed while offline', () => {
    render();
    render({ online: false });
    expect(api.remoteDesktopRequest).not.toHaveBeenCalled();
    act(() => root.unmount());
    expect(api.remoteDesktopRequest).toHaveBeenCalledWith('mac-1', { op: 'stop', lease: 'l1' });
    root = createRoot(container);
  });

  it.each(['beforeunload', 'pagehide'])('leaves on %s ahead of the tab giving up its link', (type) => {
    const order: string[] = [];
    const tabLeader = () => order.push('tab');
    window.addEventListener(type, tabLeader);
    render();
    viewers[0]!.dispose.mockImplementation(() => {
      order.push('pane');
      return null;
    });
    act(() => {
      window.dispatchEvent(new Event(type));
    });
    window.removeEventListener(type, tabLeader);
    expect(viewers[0]!.dispose).toHaveBeenCalledWith();
    expect(order).toEqual(['pane', 'tab']);
  });

  it('reconnects when a page that was about to unload stays', () => {
    vi.useFakeTimers();
    try {
      render();
      act(() => {
        window.dispatchEvent(new Event('beforeunload'));
      });
      expect(viewers).toHaveLength(1);
      act(() => {
        vi.advanceTimersByTime(3000);
      });
      expect(viewers).toHaveLength(2);
      act(() => {
        window.dispatchEvent(new Event('beforeunload'));
        window.dispatchEvent(new Event('pagehide'));
      });
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(viewers).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reconnects after the back-forward cache with the pane still hidden behind what covers it', () => {
    act(() => {
      root.render(<RemoteDesktopPane deviceId="mac-1" online active={false} linkDirect={false} />);
    });
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
    });
    act(() => {
      window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
    });
    expect(viewers).toHaveLength(2);
    expect(viewers[1]!.setHidden).toHaveBeenLastCalledWith(true);
  });

  it('keeps the privacy screen choice for each computer, on by default', () => {
    render();
    expect(viewers[0]!.privacyScreen).toBe(true);
    act(() => viewers[0]!.changed(SNAPSHOT));
    act(() => privacyButton()!.click());
    expect(viewers[0]!.setPrivacyScreen).toHaveBeenCalledWith(false);
    render({ deviceId: 'mac-2' });
    expect(viewers[1]!.privacyScreen).toBe(true);
    render({ deviceId: 'mac-1' });
    expect(viewers[2]!.privacyScreen).toBe(false);
  });

  it('shows the privacy screen only where the computer has one, and says when it failed', () => {
    render();
    act(() => viewers[0]!.changed({ ...SNAPSHOT, caps: { ...SNAPSHOT.caps!, privacyScreen: false } }));
    expect(privacyButton()).toBeNull();
    act(() => viewers[0]!.changed({ ...SNAPSHOT, privacy: 'pending' }));
    expect(privacyButton()!.className).toContain('is-pending');
    expect(privacyButton()!.title).toBe('Privacy screen not on yet');
    act(() => viewers[0]!.changed({ ...SNAPSHOT, privacy: 'pending', error: 'connectionTimeout', ready: false }));
    expect(privacyButton()!.className).toContain('is-unconfirmed');
    expect(privacyButton()!.className).not.toContain('is-pending');
    expect(privacyButton()!.getAttribute('aria-busy')).toBe('false');
    expect(privacyButton()!.getAttribute('aria-pressed')).toBe('true');
    act(() => viewers[0]!.changed({ ...SNAPSHOT, privacy: 'failed' }));
    expect(privacyButton()!.className).toContain('is-failed');
    expect(privacyButton()!.querySelector('svg')!.getAttribute('class')).toMatch(/triangle-alert|alert-triangle/);
    expect(privacyButton()!.title).toBe("Couldn't change the privacy screen");
  });

  it('shows lockScreenServiceRequired guidance with manual retry', () => {
    render();
    act(() =>
      viewers[0]!.changed({ ...SNAPSHOT, status: 'reconnecting', ready: false, error: 'lockScreenServiceRequired' }),
    );
    const notice = container.querySelector('.nara-rd-notice');
    expect(notice?.textContent).toBe(
      'Unlock the Windows computer and retry, or authorize Lock screen control in Cindy',
    );
    const retry = notice?.querySelector<HTMLButtonElement>('button');
    expect(retry).not.toBeNull();
    act(() => retry!.click());
    expect(viewers[0]!.retry).toHaveBeenCalledTimes(1);
  });

  describe('missing system permissions', () => {
    const refuse = (permissions?: RemoteDesktopPermissions) =>
      act(() =>
        viewers.at(-1)!.changed({
          ...SNAPSHOT,
          status: 'reconnecting',
          ready: false,
          controlling: false,
          error: 'permissionHint',
          caps: { ...SNAPSHOT.caps!, permissions },
        }),
      );
    const rows = () => [...container.querySelectorAll('.nara-rd-permissions li')].map((row) => row.textContent);
    const panel = () => container.querySelector('.nara-rd-permissions');
    const guideButton = () => panel()?.querySelector('button') ?? null;
    const missing = { screenRecording: 'missing', accessibility: 'granted' } as const;
    const granted = { screenRecording: 'granted', accessibility: 'granted' } as const;
    const answer = (reply: (action: string) => unknown) =>
      vi.mocked(api.remoteDesktopRequest).mockImplementation(async (_deviceId, request) =>
        reply((request as { action: string }).action),
      );
    const sent = () => vi.mocked(api.remoteDesktopRequest).mock.calls.map(([deviceId, request]) => [deviceId, request]);

    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => {
      vi.useRealTimers();
      vi.mocked(api.remoteDesktopRequest).mockReset().mockResolvedValue({});
    });

    it('says which one is missing and follows it until it is granted', async () => {
      let status: RemoteDesktopPermissions = missing;
      answer(() => status);
      render();
      refuse(missing);
      await act(async () => {});
      expect(rows()).toEqual(['Screen recordingNot granted', 'Keyboard and mouse controlGranted']);
      status = granted;
      await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
      expect(rows()[0]).toBe('Screen recordingGranted');
      expect(guideButton()).toBeNull();
      expect(panel()!.textContent).toContain('Reconnect to continue');
      vi.mocked(api.remoteDesktopRequest).mockClear();
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
      expect(sent()).toEqual([]);
      expect(viewers[0]!.retry).not.toHaveBeenCalled();
    });

    it('opens the guide on the computer shown, once per click', async () => {
      let open = (_: unknown) => {};
      answer((action) => (action === 'guide' ? new Promise((resolve) => (open = resolve)) : missing));
      render({ deviceId: 'mac-2' });
      refuse(missing);
      act(() => guideButton()!.click());
      act(() => guideButton()!.click());
      expect(sent().filter(([, request]) => (request as { action: string }).action === 'guide')).toEqual([
        ['mac-2', { op: 'permissions', action: 'guide' }],
      ]);
      expect(guideButton()!.disabled).toBe(true);
      await act(async () => open(missing));
      expect(panel()!.textContent).toContain('Guide opened. Continue on that computer.');
    });

    it('says when the guide did not open, and why if the computer turned remote desktop off', async () => {
      let refusal: string | null = 'INVOKE_TIMEOUT';
      answer((action) => {
        if (refusal && (action === 'guide' || refusal !== 'INVOKE_TIMEOUT')) {
          throw Object.assign(new Error(refusal), { code: 'IPC_ERROR' });
        }
        return missing;
      });
      render();
      refuse(missing);
      await act(async () => guideButton()!.click());
      expect(panel()!.textContent).toContain("Couldn't open the guide on that computer");
      refusal = '[IPC_ERROR] DESKTOP_DISABLED';
      await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
      expect(panel()!.textContent).toContain('Remote desktop is off on that computer');
      await act(async () => guideButton()!.click());
      expect(panel()!.textContent).toContain('Remote desktop is off on that computer');
      refusal = null;
      await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
      expect(panel()!.textContent).not.toContain('Remote desktop is off');
      expect(panel()!.textContent).toContain("Couldn't open the guide on that computer");
    });

    it('keeps the last known state through a failed check and recovers by itself', async () => {
      let online = false;
      answer(() => {
        if (!online) throw new Error('INVOKE_TIMEOUT');
        return missing;
      });
      render();
      refuse(missing);
      await act(async () => {});
      expect(rows()[0]).toBe('Screen recordingNot granted');
      expect(panel()!.textContent).toContain("Couldn't check the permissions on that computer");
      online = true;
      await act(async () => void (await vi.advanceTimersByTimeAsync(2000)));
      expect(panel()!.textContent).not.toContain("Couldn't check");
    });

    it('says how opening the guide went while the checks fail', async () => {
      let refused = true;
      answer((action) => {
        if (action === 'check' || refused) throw new Error('INVOKE_TIMEOUT');
        return missing;
      });
      render();
      refuse(missing);
      await act(async () => {});
      expect(panel()!.textContent).toContain("Couldn't check");
      await act(async () => guideButton()!.click());
      expect(panel()!.textContent).toContain("Couldn't open the guide");
      refused = false;
      await act(async () => guideButton()!.click());
      expect(panel()!.textContent).toContain('Guide opened');
    });

    it('ignores a check that an opened guide overtook', async () => {
      let late = (_: unknown) => {};
      let checks = 0;
      answer((action) =>
        action === 'check' && ++checks === 1
          ? new Promise((resolve) => (late = resolve))
          : { screenRecording: 'granted', accessibility: 'missing' },
      );
      render();
      refuse(missing);
      await act(async () => guideButton()!.click());
      await act(async () => late(missing));
      expect(rows()).toEqual(['Screen recordingGranted', 'Keyboard and mouse controlNot granted']);
    });

    it('stops asking once the computer goes offline', async () => {
      answer(() => missing);
      render();
      refuse(missing);
      await act(async () => {});
      render({ online: false });
      vi.mocked(api.remoteDesktopRequest).mockClear();
      await act(async () => void (await vi.advanceTimersByTimeAsync(10_000)));
      expect(panel()).toBeNull();
      expect(sent()).toEqual([]);
    });

    it('offers no guide on a computer that has none', () => {
      render();
      for (const permissions of [
        undefined,
        { screenRecording: 'notRequired', accessibility: 'notRequired' } as const,
      ]) {
        refuse(permissions);
        expect(panel()).toBeNull();
        expect(container.querySelector('.nara-rd-notice')!.textContent).toBe(
          'Allow screen recording and accessibility on that computer',
        );
      }
      expect(sent()).toEqual([]);
    });
  });

  it('shows the follow-window toggle only for multi-display hosts with windowDisplay capability', () => {
    render();
    act(() => viewers[0]!.changed(SNAPSHOT));
    expect(followButton()).toBeNull();

    act(() =>
      viewers[0]!.changed({
        ...MULTI_DISPLAY_SNAPSHOT,
        caps: { ...MULTI_DISPLAY_SNAPSHOT.caps!, windowDisplay: false },
      }),
    );
    expect(followButton()).toBeNull();

    act(() =>
      viewers[0]!.changed({
        ...MULTI_DISPLAY_SNAPSHOT,
        caps: { ...MULTI_DISPLAY_SNAPSHOT.caps!, displays: [MULTI_DISPLAY_SNAPSHOT.caps!.displays[0]!] },
      }),
    );
    expect(followButton()).toBeNull();

    act(() => viewers[0]!.changed(MULTI_DISPLAY_SNAPSHOT));
    const btn = followButton();
    expect(btn).not.toBeNull();
    expect(btn!.title).toBe('Follow active window');
    expect(btn!.getAttribute('aria-pressed')).toBe('true');
    expect(btn!.className).toContain('on');

    act(() => btn!.click());
    expect(viewers[0]!.setFollowWindow).toHaveBeenCalledWith(false);

    act(() => viewers[0]!.changed({ ...MULTI_DISPLAY_SNAPSHOT, followWindow: false, controlPending: true }));
    expect(followButton()!.getAttribute('aria-pressed')).toBe('false');
    expect(followButton()!.getAttribute('aria-busy')).toBe('true');
    expect(followButton()!.className).toContain('is-busy');

    render({ handoff: 'req-1' });
    act(() => viewers[1]!.changed(MULTI_DISPLAY_SNAPSHOT));
    expect(followButton()).toBeNull();
  });

  it('renders the mismatch banner with quick-jump and move-here actions outside a persistent live region', async () => {
    render();
    const liveRegion = windowStatusRegion();
    expect(liveRegion).not.toBeNull();
    expect(liveRegion!.getAttribute('aria-live')).toBe('polite');
    expect(liveRegion!.getAttribute('aria-atomic')).toBe('true');
    expect(liveRegion!.textContent).toBe('');

    act(() =>
      viewers[0]!.changed({
        ...MULTI_DISPLAY_SNAPSHOT,
        followWindow: false,
        windowTarget: 'd2',
      }),
    );
    const banner = windowBanner();
    expect(banner).not.toBeNull();
    expect(banner!.getAttribute('role')).toBeNull();
    expect(banner!.textContent).toContain('Window on Studio Display');
    expect(banner!.textContent).toContain('Move here');
    expect(liveRegion!.textContent).toBe('Window on Studio Display');

    const jumpBtn = banner!.querySelector<HTMLButtonElement>('.nara-rd-window-jump')!;
    const moveBtn = banner!.querySelector<HTMLButtonElement>('.nara-rd-window-move')!;
    expect(jumpBtn.closest('[role="status"]')).toBeNull();
    expect(moveBtn.closest('[role="status"]')).toBeNull();
    act(() => jumpBtn.click());
    expect(viewers[0]!.selectDisplay).toHaveBeenCalledWith('d2');

    await act(async () => {
      moveBtn.click();
      await Promise.resolve();
    });
    expect(viewers[0]!.moveWindowHere).toHaveBeenCalledTimes(1);

    act(() =>
      viewers[0]!.changed({
        ...MULTI_DISPLAY_SNAPSHOT,
        followWindow: false,
        windowTarget: 'd2',
        status: 'reconnecting',
        ready: false,
        controlling: false,
      }),
    );
    expect(windowBanner()).toBeNull();
    expect(liveRegion!.textContent).toBe('');
  });

  it('shows transient move-failed guidance with quick jump, ignores superseded moves, and clears on offline', async () => {
    vi.useFakeTimers();
    try {
      render();
      act(() =>
        viewers[0]!.changed({
          ...MULTI_DISPLAY_SNAPSHOT,
          followWindow: false,
          windowTarget: 'd2',
        }),
      );
      viewers[0]!.moveWindowHere.mockResolvedValueOnce('superseded');
      await act(async () => {
        windowBanner()!.querySelector<HTMLButtonElement>('.nara-rd-window-move')!.click();
        await Promise.resolve();
      });
      expect(windowBanner()!.className).not.toContain('is-warn');

      viewers[0]!.moveWindowHere.mockResolvedValueOnce('failed');
      await act(async () => {
        windowBanner()!.querySelector<HTMLButtonElement>('.nara-rd-window-move')!.click();
        await Promise.resolve();
      });
      expect(windowBanner()!.className).toContain('is-warn');
      expect(windowBanner()!.textContent).toContain("Couldn't move window");
      expect(windowBanner()!.textContent).toContain('Studio Display');
      expect(windowStatusRegion()!.textContent).toBe("Couldn't move window");

      act(() => {
        vi.advanceTimersByTime(3500);
      });
      expect(windowBanner()!.className).not.toContain('is-warn');

      viewers[0]!.moveWindowHere.mockResolvedValueOnce('failed');
      await act(async () => {
        windowBanner()!.querySelector<HTMLButtonElement>('.nara-rd-window-move')!.click();
        await Promise.resolve();
      });
      expect(windowBanner()!.className).toContain('is-warn');

      act(() =>
        viewers[0]!.changed({
          ...MULTI_DISPLAY_SNAPSHOT,
          caps: {
            ...MULTI_DISPLAY_SNAPSHOT.caps!,
            displays: [
              ...MULTI_DISPLAY_SNAPSHOT.caps!.displays,
              { id: 'd3', name: 'Pro Display', width: 2560, height: 1440 },
            ],
          },
          followWindow: false,
          windowTarget: 'd3',
        }),
      );
      expect(windowBanner()!.className).not.toContain('is-warn');
      expect(windowBanner()!.textContent).toContain('Window on Pro Display');
      expect(windowBanner()!.querySelector<HTMLButtonElement>('.nara-rd-window-move')).not.toBeNull();

      viewers[0]!.moveWindowHere.mockResolvedValueOnce('failed');
      await act(async () => {
        windowBanner()!.querySelector<HTMLButtonElement>('.nara-rd-window-move')!.click();
        await Promise.resolve();
      });
      expect(windowBanner()!.className).toContain('is-warn');

      render({ online: false });
      expect(windowStatusRegion()!.textContent).toBe('');
      render({ online: true });
      act(() => viewers[1]!.changed(MULTI_DISPLAY_SNAPSHOT));
      expect(windowBanner()).toBeNull();
      expect(windowStatusRegion()!.textContent).toBe('');
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves paused followWindow across brief offline recovery on the same device even without a kept lease, and resets on device change', () => {
    render();
    act(() =>
      viewers[0]!.changed({
        ...MULTI_DISPLAY_SNAPSHOT,
        displayId: 'd2',
        followWindow: false,
      }),
    );
    viewers[0]!.dispose.mockReturnValueOnce(null);
    render({ online: false });
    render({ online: true });
    expect(viewers[1]!.resume).toBeUndefined();
    expect(viewers[1]!.followWindow).toBe(false);

    viewers[1]!.dispose.mockReturnValueOnce({ displayId: 'd2', lease: 'l2', followWindow: false });
    render({ online: false });
    render({ online: true });
    expect(viewers[2]!.resume).toEqual({ displayId: 'd2', lease: 'l2', followWindow: false });
    expect(viewers[2]!.followWindow).toBe(false);

    render({ deviceId: 'mac-2', online: true });
    expect(viewers[3]!.followWindow).toBeUndefined();
  });

  it('shows the Cmd and Ctrl swap only where it applies and keeps the choice for each computer', () => {
    render();
    expect(viewers[0]!.swapCmdCtrl).toBe(true);
    act(() => viewers[0]!.changed(SNAPSHOT));
    expect(swapButton()).toBeNull();
    act(() => viewers[0]!.changed({ ...SNAPSHOT, swapCmdCtrl: true }));
    expect(swapButton()!.title).toBe('Swap Cmd and Ctrl');
    expect(swapButton()!.getAttribute('aria-pressed')).toBe('true');
    act(() => swapButton()!.click());
    expect(viewers[0]!.setSwapCmdCtrl).toHaveBeenCalledWith(false);
    act(() => viewers[0]!.changed({ ...SNAPSHOT, swapCmdCtrl: false }));
    expect(swapButton()!.getAttribute('aria-pressed')).toBe('false');
    render({ deviceId: 'mac-2' });
    expect(viewers[1]!.swapCmdCtrl).toBe(true);
    render({ deviceId: 'mac-1' });
    expect(viewers[2]!.swapCmdCtrl).toBe(false);
  });

  it('keeps focus on the remote screen when the swap is clicked', () => {
    render();
    act(() => viewers[0]!.changed({ ...SNAPSHOT, swapCmdCtrl: true }));
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    swapButton()!.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  describe('extra keys with a modifier held on the keyboard', () => {
    const key = (code: string, down: boolean) => ({ kind: 'key', code, down });
    const hold = (code: string) =>
      document.dispatchEvent(new KeyboardEvent('keydown', { code, bubbles: true }));
    const tap = (label: string) =>
      act(() => container.querySelector<HTMLButtonElement>(`.nara-rd-key[aria-label="${label}"]`)!.click());
    const show = (swapCmdCtrl: boolean | null) =>
      act(() =>
        viewers[0]!.changed({ ...SNAPSHOT, caps: { ...SNAPSHOT.caps!, platform: 'win32' }, swapCmdCtrl }),
      );

    let resizeStage: () => void;

    beforeEach(() => {
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(resized: () => void) {
            resizeStage = resized;
          }
          observe() {}
          disconnect() {}
        },
      );
      localStorage.setItem('nara:rd-extra-keys', 'true');
      render();
      container.querySelector<HTMLElement>('#stage')!.focus();
    });

    it('does not press a remote Ctrl again that a swapped Cmd already holds', () => {
      show(true);
      hold('MetaLeft');
      tap('Control');
      tap('Tab');
      expect(viewers[0]!.inject).toHaveBeenLastCalledWith([key('Tab', true), key('Tab', false)]);
    });

    it('presses the remote modifier a swapped key does not hold', () => {
      show(true);
      hold('ControlLeft');
      tap('Control');
      tap('Tab');
      expect(viewers[0]!.inject).toHaveBeenLastCalledWith([
        key('ControlLeft', true),
        key('Tab', true),
        key('Tab', false),
        key('ControlLeft', false),
      ]);
    });

    it('compares physical keys when the swap is off', () => {
      show(false);
      hold('ControlLeft');
      tap('Control');
      tap('Tab');
      expect(viewers[0]!.inject).toHaveBeenLastCalledWith([key('Tab', true), key('Tab', false)]);
    });

    const PRESSED_CTRL_TAB = [
      key('ControlLeft', true),
      key('Tab', true),
      key('Tab', false),
      key('ControlLeft', false),
    ];

    it('ignores a modifier pressed while the remote screen does not have the keyboard', () => {
      show(true);
      container.querySelector<HTMLElement>('#stage')!.blur();
      hold('MetaLeft');
      tap('Control');
      tap('Tab');
      expect(viewers[0]!.inject).toHaveBeenLastCalledWith(PRESSED_CTRL_TAB);
    });

    it('forgets a held modifier when the remote screen loses the keyboard', () => {
      show(true);
      hold('MetaLeft');
      container.querySelector<HTMLElement>('#stage')!.blur();
      tap('Control');
      tap('Tab');
      expect(viewers[0]!.inject).toHaveBeenLastCalledWith(PRESSED_CTRL_TAB);
    });

    it('forgets a held modifier when the remote screen is resized, because the viewer lets go of it', () => {
      show(true);
      hold('MetaLeft');
      resizeStage();
      tap('Control');
      tap('Tab');
      expect(viewers[0]!.inject).toHaveBeenLastCalledWith(PRESSED_CTRL_TAB);
    });

    it('forgets a held modifier when control is lost and regained', () => {
      show(true);
      hold('MetaLeft');
      act(() => viewers[0]!.changed({ ...SNAPSHOT, controlling: false, swapCmdCtrl: true }));
      hold('MetaLeft');
      show(true);
      tap('Control');
      tap('Tab');
      expect(viewers[0]!.inject).toHaveBeenLastCalledWith(PRESSED_CTRL_TAB);
    });

    it('forgets a held modifier when the connection falls back while control is kept', () => {
      show(true);
      hold('MetaLeft');
      act(() => viewers[0]!.changed({ ...SNAPSHOT, status: 'reconnecting', swapCmdCtrl: true }));
      tap('Control');
      tap('Tab');
      expect(viewers[0]!.inject).toHaveBeenLastCalledWith(PRESSED_CTRL_TAB);
    });

    it('keeps a modifier pressed during a fallback when the video comes back', () => {
      show(true);
      act(() => viewers[0]!.changed({ ...SNAPSHOT, status: 'compatibility', swapCmdCtrl: true }));
      hold('MetaLeft');
      show(true);
      tap('Control');
      tap('Tab');
      expect(viewers[0]!.inject).toHaveBeenLastCalledWith([key('Tab', true), key('Tab', false)]);
    });

    it('ignores a modifier pressed in the hidden text field, which the viewer does not send', () => {
      show(true);
      container.querySelector<HTMLElement>('#keyboard-input')!.focus();
      hold('MetaLeft');
      tap('Control');
      tap('Tab');
      expect(viewers[0]!.inject).toHaveBeenLastCalledWith(PRESSED_CTRL_TAB);
    });

    it('forgets held modifiers when the swap changes, because the remote computer let go of them', () => {
      show(true);
      hold('MetaLeft');
      show(false);
      tap('Windows');
      tap('Tab');
      expect(viewers[0]!.inject).toHaveBeenLastCalledWith([
        key('MetaLeft', true),
        key('Tab', true),
        key('Tab', false),
        key('MetaLeft', false),
      ]);
    });
  });
});

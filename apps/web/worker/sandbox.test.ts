import { describe, expect, it, vi } from 'vitest';
import { buildDocumentCsp } from './http.ts';
import { handleProxyRequest } from './index.ts';
import { buildSandboxHostCsp, buildSandboxHostJs } from './routes/sandbox.ts';

const DEPLOYMENT_VARS = {
  PUBLIC_ORIGIN: 'https://runcindy.com',
  SANDBOX_ORIGIN: 'https://sandbox.runcindy.com',
};

describe('Nara dedicated sandbox origin isolation', () => {
  it('serves /sandbox/host.html and /sandbox/host.js on sandbox.runcindy.com with strict frame-src none and zero cookies', async () => {
    const assets = { fetch: vi.fn() };
    const upstream = vi.fn();

    const htmlRes = await handleProxyRequest(
      new Request('https://sandbox.runcindy.com/sandbox/host.html', {
        headers: { cookie: 'should-be-ignored=1' },
      }),
      { ...DEPLOYMENT_VARS, ASSETS: assets },
      upstream as typeof fetch,
    );
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(htmlRes.headers.get('content-security-policy')).toBe(buildSandboxHostCsp('https://runcindy.com'));
    expect(htmlRes.headers.get('content-security-policy')).toBe(
      "frame-src 'none'; object-src 'none'; form-action 'none'; frame-ancestors https://runcindy.com",
    );
    expect(htmlRes.headers.get('content-security-policy')).not.toContain('script-src');
    expect(htmlRes.headers.get('content-security-policy')).not.toContain('default-src');
    expect(buildSandboxHostCsp(null)).toContain("frame-src 'none'");
    expect(buildSandboxHostCsp(null)).not.toContain('[::1]');
    expect(buildDocumentCsp(true, null)).not.toContain('[::1]');
    expect(htmlRes.headers.get('x-frame-options')).toBeNull();
    expect(htmlRes.headers.get('strict-transport-security')).toBe('max-age=31536000');
    expect(htmlRes.headers.get('set-cookie')).toBeNull();
    expect(htmlRes.headers.get('referrer-policy')).toBe('no-referrer');
    expect(await htmlRes.text()).toContain('/sandbox/host.js');

    const headRes = await handleProxyRequest(
      new Request('https://sandbox.runcindy.com/sandbox/host.html', { method: 'HEAD' }),
      { ...DEPLOYMENT_VARS, ASSETS: assets },
      upstream as typeof fetch,
    );
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe('');

    const jsRes = await handleProxyRequest(
      new Request('https://sandbox.runcindy.com/sandbox/host.js'),
      { ...DEPLOYMENT_VARS, ASSETS: assets },
      upstream as typeof fetch,
    );
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get('content-type')).toBe('application/javascript; charset=utf-8');
    const hostJsBody = await jsRes.text();
    expect(hostJsBody).toContain('https://runcindy.com');
    expect(hostJsBody).not.toContain('allow-same-origin');
    expect(hostJsBody).not.toContain('serviceWorker');
    expect(hostJsBody).not.toContain('localStorage.clear');
    expect(hostJsBody).not.toContain('sessionStorage.clear');

    expect(assets.fetch).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it('blocks non-sandbox routes, removed SW paths, and non-GET methods on sandbox.runcindy.com without touching ASSETS or proxy', async () => {
    const assets = { fetch: vi.fn() };
    const upstream = vi.fn();

    for (const badPath of [
      '/',
      '/index.html',
      '/sw.js',
      '/version.json',
      '/proxy/health',
      '/proxy/ws-ticket',
      '/assets/index.js',
      '/sandbox/unknown',
      '/sandbox/sw.js',
      '/sandbox/sw-registrar.html',
      '/sandbox/sw-registrar.js',
      '/sandbox/views/abc/index.html',
    ]) {
      const res = await handleProxyRequest(
        new Request(`https://sandbox.runcindy.com${badPath}`),
        { ...DEPLOYMENT_VARS, ASSETS: assets },
        upstream as typeof fetch,
      );
      expect(res.status, badPath).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('set-cookie')).toBeNull();
    }

    const postRes = await handleProxyRequest(
      new Request('https://sandbox.runcindy.com/sandbox/host.html', { method: 'POST' }),
      { ...DEPLOYMENT_VARS, ASSETS: assets },
      upstream as typeof fetch,
    );
    expect(postRes.status).toBe(404);
    expect(assets.fetch).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
  });

  it('never serves /sandbox/* on runcindy.com and allows sandbox.runcindy.com in frame-src', async () => {
    const assets = {
      fetch: vi.fn(async () => new Response('<!doctype html><html>spa</html>', { status: 200 })),
    };

    for (const path of [
      '/sandbox/host.html',
      '/sandbox/host.js',
      '/sandbox/sw.js',
      '/sandbox/views/x/a.html',
    ]) {
      const res = await handleProxyRequest(
        new Request(`https://runcindy.com${path}`),
        { ...DEPLOYMENT_VARS, ASSETS: assets },
      );
      expect(res.status, path).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    expect(assets.fetch).not.toHaveBeenCalled();

    expect(buildDocumentCsp(false, DEPLOYMENT_VARS.SANDBOX_ORIGIN)).toContain('https://sandbox.runcindy.com');
    expect(buildDocumentCsp(true, null)).toContain('http://127.0.0.1:*');
    expect(buildDocumentCsp(true, null)).toContain('http://localhost:*');
  });

  it('supports local loopback dev sandbox routes without HSTS', async () => {
    const localProxy = await handleProxyRequest(
      new Request('http://127.0.0.1:5179/sandbox/host.html'),
      {},
    );
    expect(localProxy.status).toBe(200);
    expect(localProxy.headers.get('strict-transport-security')).toBeNull();
    expect(localProxy.headers.get('content-security-policy')).toContain("frame-src 'none'");
    expect(localProxy.headers.get('content-security-policy')).toContain('http://localhost:*');

    const localBlocked = await handleProxyRequest(
      new Request('http://sandbox.localhost:5179/proxy/health'),
      {},
    );
    expect(localBlocked.status).toBe(404);
  });

  it('mounts opaque srcdoc guest without allow-same-origin, emits guest-loaded, and forwards live theme updates to SDK-less guests', async () => {
    const hostJs = buildSandboxHostJs('https://runcindy.com');
    const bridgeKey = 'b'.repeat(48);
    const parentOrigin = 'https://runcindy.com';
    const windowListeners = new Map<string, Array<(event: unknown) => void>>();
    const parentPosted: Array<{ payload: unknown; origin: string }> = [];
    const createdFrames: Array<{
      attrs: Record<string, string>;
      style: { cssText: string };
      src: string;
      srcdoc: string;
      contentWindow: { postMessage: ReturnType<typeof vi.fn> };
      listeners: Map<string, Array<() => void>>;
      setAttribute: (k: string, v: string) => void;
      addEventListener: (type: string, fn: () => void) => void;
      remove: ReturnType<typeof vi.fn>;
    }> = [];

    const mockParent = {
      postMessage(payload: unknown, origin: string) {
        parentPosted.push({ payload, origin });
      },
    };
    const mockDocument = {
      documentElement: { style: { colorScheme: '' } },
      body: {
        appendChild: vi.fn(),
      },
      createElement: vi.fn(() => {
        const frame = {
          attrs: {} as Record<string, string>,
          style: { cssText: '' },
          src: '',
          srcdoc: '',
          contentWindow: { postMessage: vi.fn() },
          listeners: new Map<string, Array<() => void>>(),
          setAttribute(k: string, v: string) {
            this.attrs[k] = v;
          },
          addEventListener(type: string, fn: () => void) {
            const list = this.listeners.get(type) ?? [];
            list.push(fn);
            this.listeners.set(type, list);
          },
          remove: vi.fn(),
        };
        createdFrames.push(frame);
        return frame;
      }),
    };
    const mockWindow = {
      parent: mockParent,
      addEventListener(type: string, fn: (event: unknown) => void) {
        const list = windowListeners.get(type) ?? [];
        list.push(fn);
        windowListeners.set(type, list);
      },
    };
    const mockLocation = {
      origin: 'https://sandbox.runcindy.com',
      protocol: 'https:',
      port: '',
      pathname: '/sandbox/host.html',
      hash: `#bridgeKey=${bridgeKey}&parentOrigin=${encodeURIComponent(parentOrigin)}`,
    };

    new Function('window', 'document', 'location', 'history', hostJs)(
      mockWindow,
      mockDocument,
      mockLocation,
      { replaceState: vi.fn() },
    );

    expect(parentPosted).toContainEqual({
      payload: { bridgeKey, type: 'cindy:sandbox-proxy-ready' },
      origin: parentOrigin,
    });

    const dispatchMessage = (event: Record<string, unknown>) => {
      for (const listener of windowListeners.get('message') ?? []) {
        listener(event);
      }
    };

    dispatchMessage({
      source: mockParent,
      origin: parentOrigin,
      data: {
        bridgeKey,
        type: 'cindy:sandbox-render',
        mode: 'srcdoc',
        html: '<!doctype html><div>Static</div>',
      },
    });

    expect(createdFrames).toHaveLength(1);
    const guestFrame = createdFrames[0]!;
    expect(guestFrame.attrs.sandbox).toBe('allow-scripts allow-forms');
    expect(guestFrame.attrs.sandbox).not.toContain('allow-same-origin');

    const darkThemeContext = {
      theme: 'dark',
      styles: { variables: { '--color-background-primary': '#111111' } },
    };
    dispatchMessage({
      source: mockParent,
      origin: parentOrigin,
      data: {
        bridgeKey,
        type: 'cindy:sandbox-color-scheme',
        scheme: 'dark',
        themeContext: darkThemeContext,
      },
    });
    expect(mockDocument.documentElement.style.colorScheme).toBe('dark');
    expect(guestFrame.contentWindow.postMessage).not.toHaveBeenCalled();

    for (const onLoad of guestFrame.listeners.get('load') ?? []) {
      onLoad();
    }
    expect(parentPosted).toContainEqual({
      payload: { bridgeKey, type: 'cindy:sandbox-guest-loaded' },
      origin: parentOrigin,
    });
    expect(guestFrame.contentWindow.postMessage).toHaveBeenCalledTimes(1);
    expect(guestFrame.contentWindow.postMessage).toHaveBeenLastCalledWith(
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/host-context-changed',
        params: darkThemeContext,
      },
      '*',
    );

    const lightThemeContext = {
      theme: 'light',
      styles: { variables: { '--color-background-primary': '#ffffff' } },
    };
    dispatchMessage({
      source: mockParent,
      origin: parentOrigin,
      data: {
        bridgeKey,
        type: 'cindy:sandbox-color-scheme',
        scheme: 'light',
        themeContext: lightThemeContext,
      },
    });
    expect(guestFrame.contentWindow.postMessage).toHaveBeenCalledTimes(2);
    expect(guestFrame.contentWindow.postMessage).toHaveBeenLastCalledWith(
      {
        jsonrpc: '2.0',
        method: 'ui/notifications/host-context-changed',
        params: lightThemeContext,
      },
      '*',
    );

    dispatchMessage({
      source: guestFrame.contentWindow,
      origin: 'https://sandbox.runcindy.com',
      data: { jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} },
    });
    expect(
      parentPosted.some(
        (entry) =>
          (entry.payload as { message?: { method?: string } }).message?.method ===
          'ui/notifications/initialized',
      ),
    ).toBe(false);

    dispatchMessage({
      source: guestFrame.contentWindow,
      origin: 'null',
      data: { jsonrpc: '2.0', method: 'ui/notifications/initialized', params: {} },
    });
    dispatchMessage({
      source: mockParent,
      origin: parentOrigin,
      data: {
        bridgeKey,
        type: 'cindy:sandbox-color-scheme',
        scheme: 'dark',
        themeContext: darkThemeContext,
      },
    });
    expect(guestFrame.contentWindow.postMessage).toHaveBeenCalledTimes(2);
  });

  describe('messages a view sends as the user', () => {
    const parentOrigin = DEPLOYMENT_VARS.PUBLIC_ORIGIN;
    const bridgeKey = 'c'.repeat(48);

    const openView = (navigator: { userActivation?: { isActive: boolean } }) => {
      const posted: Array<{ type: string; message?: { id?: number; method?: string } }> = [];
      const parent = { postMessage: (payload: (typeof posted)[number]) => posted.push(payload) };
      const guest = { postMessage: vi.fn() };
      let listener: (event: unknown) => void = () => undefined;
      let now = 0;
      new Function('window', 'document', 'location', 'history', 'navigator', 'performance', buildSandboxHostJs(parentOrigin))(
        {
          parent,
          addEventListener: (type: string, fn: typeof listener) => {
            if (type === 'message') listener = fn;
          },
        },
        {
          body: { appendChild: vi.fn() },
          createElement: () => ({
            style: {},
            contentWindow: guest,
            setAttribute: vi.fn(),
            addEventListener: vi.fn(),
          }),
        },
        {
          origin: DEPLOYMENT_VARS.SANDBOX_ORIGIN,
          pathname: '/sandbox/host.html',
          hash: `#bridgeKey=${bridgeKey}&parentOrigin=${encodeURIComponent(parentOrigin)}`,
        },
        { replaceState: vi.fn() },
        navigator,
        { now: () => now },
      );
      listener({
        source: parent,
        origin: parentOrigin,
        data: { bridgeKey, type: 'cindy:sandbox-render', html: '<p>View</p>' },
      });
      const send = (data: unknown, from: { source?: unknown; origin?: string } = {}) =>
        listener({ source: guest, origin: 'null', ...from, data });
      return {
        guest,
        send,
        say: (id: number) => send({ jsonrpc: '2.0', id, method: 'ui/message', params: {} }),
        wait: (ms: number) => (now += ms),
        said: () =>
          posted.flatMap(({ message }) => (message?.method === 'ui/message' ? [message.id] : [])),
      };
    };

    it('refuses one sent without the user having done anything', () => {
      const view = openView({ userActivation: { isActive: false } });
      view.send({ type: 'cindy:resource-activation' });
      view.say(1);
      view.send({ jsonrpc: '2.0', method: 'ui/message', params: {} });
      expect(view.said()).toEqual([]);
      expect(view.guest.postMessage).toHaveBeenCalledExactlyOnceWith(
        { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'MCP_APP_USER_ACTION_REQUIRED' } },
        '*',
      );
    });

    it('lets one action send once, within ten seconds', () => {
      const activation = { isActive: true };
      const view = openView({ userActivation: activation });
      view.send({ type: 'cindy:resource-activation' });
      activation.isActive = false;
      view.wait(10_000);
      view.say(1);
      view.say(2);
      expect(view.said()).toEqual([1]);

      activation.isActive = true;
      view.send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: {} });
      activation.isActive = false;
      view.wait(10_001);
      view.say(4);
      expect(view.said()).toEqual([1]);
    });

    it('forgets the action when the view starts over', () => {
      const activation = { isActive: true };
      const view = openView({ userActivation: activation });
      view.send({ type: 'cindy:resource-activation' });
      activation.isActive = false;
      view.send({ jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} });
      view.say(2);
      expect(view.said()).toEqual([]);
    });

    it('takes an action only from the view itself', () => {
      const activation = { isActive: true };
      const view = openView({ userActivation: activation });
      view.send({ type: 'cindy:resource-activation' }, { source: {} });
      view.send({ type: 'cindy:resource-activation' }, { origin: 'https://elsewhere.example' });
      activation.isActive = false;
      view.say(1);
      expect(view.said()).toEqual([]);
    });

    it('does not block browsers that cannot tell', () => {
      const view = openView({});
      view.say(1);
      expect(view.said()).toEqual([1]);
    });
  });
});

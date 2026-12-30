// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HOST_APP_SDK_PATH,
  type McpAppDocument,
} from '@cindy/maker-shared/mcp-apps';
import { resolveSandboxOrigin } from '../sandbox/sandboxOrigin';
import { openMcpAppLink } from './cindyLinks';
import { decodeHtmlEntities, rewriteEsModuleSpecifiers } from './packageSrcdoc';
import {
  buildSrcdocMetaCsp,
  prepareMcpAppPackageSrcdocRender,
  prepareMcpAppSrcdocRender,
} from './prepareDocument';

describe('sandbox origin resolution, document preparation, and link routing', () => {
  afterEach(() => {
    delete (globalThis as { __NARA_SANDBOX_ORIGIN__?: unknown }).__NARA_SANDBOX_ORIGIN__;
  });

  it('maps production and loopback hosts to distinct cross-origin sandbox origins', () => {
    const deployment = { publicHost: 'app.example.com', sandboxOrigin: 'https://sandbox.example.com' };
    const configured = { protocol: 'https:', hostname: 'app.example.com', port: '' };
    expect(resolveSandboxOrigin(configured, deployment)).toBe('https://sandbox.example.com');
    expect(resolveSandboxOrigin({ ...configured, hostname: 'other.example.com' }, deployment)).toBeNull();
    expect(resolveSandboxOrigin(configured, null)).toBeNull();
    expect(resolveSandboxOrigin({ protocol: 'https:', hostname: 'runcindy.com', port: '' }, null)).toBeNull();
    expect(resolveSandboxOrigin({ protocol: 'http:', hostname: 'localhost', port: '5179' })).toBe(
      'http://127.0.0.1:5179',
    );
    expect(resolveSandboxOrigin({ protocol: 'http:', hostname: '127.0.0.1', port: '5179' })).toBe(
      'http://localhost:5179',
    );
    expect(resolveSandboxOrigin({ protocol: 'http:', hostname: '::1', port: '5179' })).toBeNull();
    expect(resolveSandboxOrigin({ protocol: 'https:', hostname: 'preview.example.com', port: '' })).toBeNull();

    (globalThis as { __NARA_SANDBOX_ORIGIN__?: string }).__NARA_SANDBOX_ORIGIN__ = 'https://sandbox.test';
    expect(
      resolveSandboxOrigin({ protocol: 'https:', hostname: 'preview.example.com', port: '', origin: 'https://preview.example.com' }),
    ).toBe('https://sandbox.test');
    expect(
      resolveSandboxOrigin({ protocol: 'https:', hostname: 'sandbox.test', port: '', origin: 'https://sandbox.test' }),
    ).toBeNull();
  });

  it('prepares single-HTML srcdoc with CSP meta and data: SDK importmap', () => {
    const doc: McpAppDocument = {
      viewId: 'v1',
      html: '<!doctype html><html><head><title>App</title></head><body><div id="app">hi</div></body></html>',
      csp: "default-src 'none'; script-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
      prefersBorder: true,
      sdk: { source: 'export const x = "hello";' },
    };
    const prepared = prepareMcpAppSrcdocRender(doc, { theme: 'dark', styles: { variables: { '--color-text-primary': '#fff' } } }, true);
    expect(prepared.mode).toBe('srcdoc');
    expect(prepared.html).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(prepared.html).toContain("script-src 'self' 'unsafe-inline' data:");
    expect(prepared.html).not.toContain('frame-ancestors');
    expect(prepared.html).toContain('data:text/javascript;base64,');
    expect(prepared.html).toContain('data-cindy-escape');
    expect(prepared.html).toContain('data-cindy-resource-presented');
    expect(buildSrcdocMetaCsp("default-src 'none'; script-src 'self'", false)).toBe(
      "default-src 'none'; script-src 'self'",
    );
    expect(
      buildSrcdocMetaCsp("default-src 'none'; script-src 'self'; font-src 'self'", {
        allowDataScripts: true,
        allowDataFonts: true,
      }),
    ).toBe("default-src 'none'; script-src 'self' data:; font-src 'self' data:");
  });

  it('rewrites ES module specifiers while skipping comments, strings, regexes, and property accesses', () => {
    const input = [
      `import { App } from '${HOST_APP_SDK_PATH}';`,
      `import def, { a as from } from './dep.js';`,
      `import './side.js';`,
      `export * from './reexport.js';`,
      `export { z } from './named.js';`,
      `const lazy = () => import('./lazy.js');`,
      `const fake1 = "import './ignored1.js'";`,
      `// import './ignored2.js'`,
      `/* export * from './ignored3.js' */`,
      `const fake2 = /from '.\\/ignored4.js'/g;`,
      `const fake3 = obj.import('./ignored5.js');`,
      `const tmpl = \`import './ignored6.js' \${await import('./real-in-tmpl.js')}\`;`,
      `export const from = './ignored7.js';`,
    ].join('\n');

    const rewritten = rewriteEsModuleSpecifiers(input, (spec) => {
      if (spec === HOST_APP_SDK_PATH) return '@modelcontextprotocol/ext-apps';
      if (spec.startsWith('./')) return `@pkg/${spec.slice(2)}`;
      return null;
    });

    expect(rewritten).toContain('"@modelcontextprotocol/ext-apps"');
    expect(rewritten).toContain('"@pkg/dep.js"');
    expect(rewritten).toContain('"@pkg/side.js"');
    expect(rewritten).toContain('"@pkg/reexport.js"');
    expect(rewritten).toContain('"@pkg/named.js"');
    expect(rewritten).toContain('"@pkg/lazy.js"');
    expect(rewritten).toContain('"@pkg/real-in-tmpl.js"');
    expect(rewritten).toContain(`"import './ignored1.js'"`);
    expect(rewritten).toContain(`// import './ignored2.js'`);
    expect(rewritten).toContain(`/* export * from './ignored3.js' */`);
    expect(rewritten).toContain(`/from '.\\/ignored4.js'/g`);
    expect(rewritten).toContain(`obj.import('./ignored5.js')`);
    expect(rewritten).toContain("import './ignored6.js'");
    expect(rewritten).toContain(`export const from = './ignored7.js';`);
  });

  it('packages multi-file view-package-v1 into opaque srcdoc with importmap, inlined CSS, data assets, and frozen fetch shim', async () => {
    const doc: McpAppDocument = {
      viewId: 'v2',
      html: '',
      csp: "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'",
      prefersBorder: false,
      sdk: { source: 'export class App {}' },
    };
    const encoder = new TextEncoder();
    const pkg = {
      entry: 'index.html',
      html: [
        '<!doctype html>',
        '<html><head>',
        '<link rel="stylesheet" href="./styles.css">',
        '</head><body>',
        '<img id="logo" src="./logo.svg">',
        '<script type="module" src="./app.js"></script>',
        '</body></html>',
      ].join(''),
      files: new Map<string, Uint8Array>([
        ['app.js', encoder.encode(`import { label } from './dep.js';\nconsole.log(label);`)],
        ['dep.js', encoder.encode(`export const label = 'ok';`)],
        [
          'styles.css',
          encoder.encode(
            `@import "./tokens.css";\n.icon { background: url('./icon.png'); }\n/* </style><script>alert(1)</script> */`,
          ),
        ],
        [
          'tokens.css',
          encoder.encode(`@font-face { font-family: Test; src: url('./font.woff2'); }`),
        ],
        ['icon.png', new Uint8Array([137, 80, 78, 71])],
        ['font.woff2', new Uint8Array([119, 79, 70, 50])],
        ['logo.svg', encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
        ['data.json', encoder.encode('{"gates":4}')],
      ]),
      size: 512,
    };

    const prepared = prepareMcpAppPackageSrcdocRender(doc, pkg, { theme: 'light' }, false);
    expect(prepared.mode).toBe('srcdoc');
    expect(prepared.html).toContain('<meta http-equiv="Content-Security-Policy"');
    expect(prepared.html).toContain("script-src 'self' 'unsafe-inline' data:");
    expect(prepared.html).toContain("font-src 'self' data:");
    expect(prepared.html).toContain("connect-src 'none'");
    expect(prepared.html).not.toContain('href="./styles.css"');
    expect(prepared.html).toContain('data:image/png;base64,');
    expect(prepared.html).toContain('data:font/woff2;base64,');
    expect(prepared.html).toContain('src="data:image/svg+xml;base64,');
    expect(prepared.html).not.toContain('</style><script>alert(1)</script>');
    expect(prepared.html).toContain('\\3c /style><script>alert(1)</script>');

    const importMapMatches = [...prepared.html.matchAll(/<script type="importmap">([\s\S]*?)<\/script>/g)];
    expect(importMapMatches).toHaveLength(1);
    const importMap = JSON.parse(importMapMatches[0]![1]!) as { imports: Record<string, string> };
    expect(importMap.imports['@modelcontextprotocol/ext-apps']).toMatch(/^data:text\/javascript;base64,/);
    const appKey = Object.keys(importMap.imports).find((k) => k.endsWith('/app.js'));
    const depKey = Object.keys(importMap.imports).find((k) => k.endsWith('/dep.js'));
    expect(appKey).toBeDefined();
    expect(depKey).toBeDefined();
    const decodedApp = atob(importMap.imports[appKey!]!.replace('data:text/javascript;base64,', ''));
    expect(decodedApp).toContain(JSON.stringify(depKey));
    expect(prepared.html).toContain(`<script type="module">import ${JSON.stringify(appKey)};</script>`);

    const shimMatch = /<script data-cindy-pkg-fetch>([\s\S]*?)<\/script>/.exec(prepared.html);
    expect(shimMatch).not.toBeNull();
    const nativeFetch = vi.fn(async () => new Response('external', { status: 200 }));
    const fakeWindow: { fetch: typeof fetch } = { fetch: nativeFetch as unknown as typeof fetch };
    new Function('window', 'Map', 'Response', 'Uint8Array', 'URL', 'Request', 'atob', 'decodeURIComponent', shimMatch![1]!)(
      fakeWindow,
      Map,
      Response,
      Uint8Array,
      URL,
      Request,
      atob,
      decodeURIComponent,
    );

    const localRes = await fakeWindow.fetch('./data.json');
    expect(localRes.status).toBe(200);
    expect(localRes.headers.get('content-type')).toBe('application/json');
    expect(localRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await localRes.json()).toEqual({ gates: 4 });
    expect(nativeFetch).not.toHaveBeenCalled();

    const assetPathRes = await fakeWindow.fetch('/__cindy/assets/data.json');
    expect(await assetPathRes.json()).toEqual({ gates: 4 });
    expect(nativeFetch).not.toHaveBeenCalled();

    await fakeWindow.fetch('https://example.com/secret');
    expect(nativeFetch).toHaveBeenCalledTimes(1);
    expect(nativeFetch).toHaveBeenCalledWith('https://example.com/secret', undefined);
  });

  it('preserves layer, supports, and media qualifiers when inlining relative CSS @import rules', () => {
    const encoder = new TextEncoder();
    const doc: McpAppDocument = {
      viewId: 'v-css-qualifiers',
      html: '',
      csp: "default-src 'none'; style-src 'self' 'unsafe-inline'",
      prefersBorder: false,
    };
    const prepared = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: '<!doctype html><html><head><link rel="stylesheet" href="./main.css"></head><body></body></html>',
        files: new Map<string, Uint8Array>([
          [
            'main.css',
            encoder.encode(
              [
                '@import "./anon.css" layer;',
                '@import "./base.css" layer(design.base);',
                '@import "./grid.css" supports(display: grid);',
                '@import "./combo.css" /* note */ layer(framework.theme) supports((display: flex) and (gap: 1rem)) screen and (min-width: 640px);',
                '@import "./sel.css" supports(selector(:has(> img))) print;',
                '@import "./neg.css" supports(not (display: subgrid));',
                '@import "./print.css" print;',
              ].join('\n'),
            ),
          ],
          ['anon.css', encoder.encode('@charset "utf-8";\n.anon{color:red}')],
          ['base.css', encoder.encode('.base{color:blue}')],
          ['grid.css', encoder.encode('.grid{display:grid}')],
          ['combo.css', encoder.encode('.combo{display:flex;gap:1rem}')],
          ['sel.css', encoder.encode('.sel{border:1px solid}')],
          ['neg.css', encoder.encode('.neg{display:block}')],
          ['print.css', encoder.encode('.print{display:none}')],
        ]),
        size: 512,
      },
      { theme: 'light' },
    );

    expect(prepared.mode).toBe('srcdoc');
    expect(prepared.html).toContain('@layer {\n.anon{color:red}\n}');
    expect(prepared.html).not.toContain('@charset');
    expect(prepared.html).toContain('@layer design.base {\n.base{color:blue}\n}');
    expect(prepared.html).toContain('@supports (display: grid) {\n.grid{display:grid}\n}');
    expect(prepared.html).toContain(
      '@layer framework.theme {\n@supports (display: flex) and (gap: 1rem) {\n@media screen and (min-width: 640px) {\n.combo{display:flex;gap:1rem}\n}\n}\n}',
    );
    expect(prepared.html).toContain(
      '@supports selector(:has(> img)) {\n@media print {\n.sel{border:1px solid}\n}\n}',
    );
    expect(prepared.html).toContain('@supports not (display: subgrid) {\n.neg{display:block}\n}');
    expect(prepared.html).toContain('@media print {\n.print{display:none}\n}');
    expect(prepared.html).not.toContain('@media layer');
    expect(prepared.html).not.toContain('@media supports');
  });

  it('expands local directory prefix mappings in importmap while honoring longest-prefix and exact precedence', () => {
    const encoder = new TextEncoder();
    const doc: McpAppDocument = {
      viewId: 'v-importmap-prefix',
      html: '',
      csp: "default-src 'none'; script-src 'self' 'unsafe-inline'",
      prefersBorder: false,
    };
    const html = [
      '<!doctype html><html><head>',
      '<script type="importmap">',
      JSON.stringify({
        imports: {
          'lib/': './lib/',
          'lib/sub/': './override/',
          'lib/private/': null,
          'lib/exact.js': './custom/exact.js',
          'assets/': '/__cindy/assets/shared/',
          'cdn/': 'https://cdn.example.com/pkg/',
        },
      }),
      '</script>',
      '</head><body><script type="module" src="./app.js"></script></body></html>',
    ].join('');

    const prepared = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html,
        files: new Map<string, Uint8Array>([
          ['app.js', encoder.encode("import 'lib/helper.js'; import 'lib/sub/deep.js'; import 'lib/exact.js';")],
          ['lib/helper.js', encoder.encode('export const helper = "from-lib";')],
          ['lib/exact.js', encoder.encode('export const exact = "shadowed";')],
          ['lib/sub/deep.js', encoder.encode('export const deep = "shadowed-by-longer-prefix";')],
          ['lib/sub/only-in-lib.js', encoder.encode('export const orphan = true;')],
          ['lib/private/secret.js', encoder.encode('export const secret = true;')],
          ['override/deep.js', encoder.encode('export const deep = "from-override";')],
          ['custom/exact.js', encoder.encode('export const exact = "from-custom";')],
          ['shared/util.js', encoder.encode('export const util = "from-shared";')],
        ]),
        size: 512,
      },
      { theme: 'light' },
    );

    expect(prepared.mode).toBe('srcdoc');
    const importMapMatches = [...prepared.html.matchAll(/<script type="importmap">([\s\S]*?)<\/script>/g)];
    expect(importMapMatches).toHaveLength(1);
    const importMap = JSON.parse(importMapMatches[0]![1]!) as { imports: Record<string, string> };

    expect(importMap.imports['lib/']).toBeUndefined();
    expect(importMap.imports['lib/sub/']).toBeUndefined();
    expect(importMap.imports['lib/private/']).toBeNull();
    expect(importMap.imports['lib/private/secret.js']).toBeUndefined();
    expect(importMap.imports['assets/']).toBeUndefined();
    expect(importMap.imports['cdn/']).toBe('https://cdn.example.com/pkg/');

    const decodeModule = (key: string): string =>
      atob(importMap.imports[key]!.replace('data:text/javascript;base64,', ''));

    expect(importMap.imports['lib/helper.js']).toMatch(/^data:text\/javascript;base64,/);
    expect(decodeModule('lib/helper.js')).toContain('from-lib');

    expect(importMap.imports['lib/sub/deep.js']).toMatch(/^data:text\/javascript;base64,/);
    expect(decodeModule('lib/sub/deep.js')).toContain('from-override');

    expect(importMap.imports['lib/sub/only-in-lib.js']).toBeUndefined();

    expect(importMap.imports['lib/exact.js']).toMatch(/^data:text\/javascript;base64,/);
    expect(decodeModule('lib/exact.js')).toContain('from-custom');

    expect(importMap.imports['assets/util.js']).toMatch(/^data:text\/javascript;base64,/);
    expect(decodeModule('assets/util.js')).toContain('from-shared');
  });

  it('inserts theme script at head end for SDK-less srcdoc and packaged pages and applies dynamic theme updates', () => {
    const rawHtml = [
      '<!doctype html>',
      '<html>',
      '<head>',
      '<meta charset="utf-8">',
      '<meta name="color-scheme" content="light dark">',
      '<style>:root { color-scheme: light dark; }</style>',
      '</head>',
      '<body><p>Static page</p></body>',
      '</html>',
    ].join('');

    const srcdocDoc: McpAppDocument = {
      viewId: 'v-nosdk-1',
      html: rawHtml,
      csp: "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'",
      prefersBorder: true,
    };
    const srcdoc = prepareMcpAppSrcdocRender(srcdocDoc, {
      theme: 'dark',
      styles: { variables: { '--color-background-primary': '#111111' } },
    });
    expect(srcdoc.html.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    const metaPos = srcdoc.html.indexOf('<meta name="color-scheme" content="light dark">');
    const stylePos = srcdoc.html.indexOf('<style>:root { color-scheme: light dark; }</style>');
    const themeScriptPos = srcdoc.html.indexOf('<script data-cindy-theme>');
    const headClosePos = srcdoc.html.indexOf('</head>');
    expect(metaPos).toBeGreaterThan(-1);
    expect(themeScriptPos).toBeGreaterThan(metaPos);
    expect(themeScriptPos).toBeGreaterThan(stylePos);
    expect(themeScriptPos).toBeLessThan(headClosePos);

    const pkgDoc: McpAppDocument = {
      viewId: 'v-nosdk-2',
      html: '',
      csp: "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'",
      prefersBorder: false,
    };
    const pkgHtml = [
      '<!doctype html>',
      '<html><head>',
      '<meta charset="utf-8">',
      '<link rel="stylesheet" href="./theme.css">',
      '</head><body><p>Static packaged page</p></body></html>',
    ].join('');
    const pkgSrcdoc = prepareMcpAppPackageSrcdocRender(
      pkgDoc,
      {
        entry: 'index.html',
        html: pkgHtml,
        files: new Map<string, Uint8Array>([
          ['theme.css', new TextEncoder().encode(':root { color-scheme: light dark; }')],
        ]),
        size: pkgHtml.length + 35,
      },
      { theme: 'dark', styles: { variables: { '--color-text-primary': '#eeeeee' } } },
    );
    expect(pkgSrcdoc.mode).toBe('srcdoc');
    expect(pkgSrcdoc.html.startsWith('<!doctype html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    const pkgStylePos = pkgSrcdoc.html.indexOf('<style>:root { color-scheme: light dark; }</style>');
    const pkgThemePos = pkgSrcdoc.html.indexOf('<script data-cindy-theme>');
    const pkgHeadClose = pkgSrcdoc.html.indexOf('</head>');
    expect(pkgStylePos).toBeGreaterThan(-1);
    expect(pkgThemePos).toBeGreaterThan(pkgStylePos);
    expect(pkgThemePos).toBeLessThan(pkgHeadClose);

    const scriptMatch = /<script data-cindy-theme>([\s\S]*?)<\/script>/.exec(srcdoc.html);
    expect(scriptMatch).not.toBeNull();
    const doc = document.implementation.createHTMLDocument('theme-test');
    const meta = doc.createElement('meta');
    meta.setAttribute('name', 'color-scheme');
    meta.setAttribute('content', 'light dark');
    doc.head.appendChild(meta);
    let messageHandler: ((event: { source: unknown; data: unknown }) => void) | null = null;
    const fakeParent = {};
    new Function(
      'document',
      'getComputedStyle',
      'parent',
      'addEventListener',
      scriptMatch![1]!,
    )(
      doc,
      (el: HTMLElement) => ({
        colorScheme: el.style.colorScheme || 'light dark',
        getPropertyValue: (prop: string) => el.style.getPropertyValue(prop),
      }),
      fakeParent,
      (type: string, fn: (event: { source: unknown; data: unknown }) => void) => {
        if (type === 'message') messageHandler = fn;
      },
    );
    expect(doc.documentElement.style.colorScheme).toBe('dark');
    expect(doc.documentElement.style.getPropertyValue('--color-background-primary')).toBe('#111111');

    messageHandler!({
      source: fakeParent,
      data: {
        jsonrpc: '2.0',
        method: 'ui/notifications/host-context-changed',
        params: {
          theme: 'light',
          styles: { variables: { '--color-background-primary': '#ffffff' } },
        },
      },
    });
    expect(doc.documentElement.style.colorScheme).toBe('light');
    expect(doc.documentElement.style.getPropertyValue('--color-background-primary')).toBe('#ffffff');
  });

  it('routes https, cindy://session, and cindy://settings links safely and respects staleness', async () => {
    const openExternal = vi.fn();
    const navigateInternal = vi.fn();
    const openSettings = vi.fn(async () => undefined);

    await openMcpAppLink('https://example.com/docs', {
      executionDeviceId: 'dev-1',
      openExternalWindow: openExternal,
      navigateInternal,
    });
    expect(openExternal).toHaveBeenCalledWith('https://example.com/docs');

    await openMcpAppLink('cindy://session/sess-42?message=m-9', {
      executionDeviceId: 'dev-1',
      navigateInternal,
    });
    expect(navigateInternal).toHaveBeenCalledWith(
      expect.objectContaining({
        href: '/threads/dev-1/sess-42#msg=m-9',
        route: expect.objectContaining({ kind: 'threads', threadId: 'dev-1::sess-42' }),
      }),
    );

    await openMcpAppLink('cindy://settings/appearance', {
      executionDeviceId: 'dev-1',
      navigateInternal,
    });
    expect(navigateInternal).toHaveBeenLastCalledWith(
      expect.objectContaining({
        href: '/settings/appearance',
        route: { kind: 'settings', section: 'appearance' },
      }),
    );

    await openMcpAppLink('cindy://settings-link/ghosts?device=dev-1', {
      executionDeviceId: 'dev-1',
      onOpenSettingsLink: openSettings,
    });
    expect(openSettings).toHaveBeenCalledWith(
      expect.objectContaining({ tab: 'ghosts', deviceId: 'dev-1' }),
    );

    await expect(
      openMcpAppLink('javascript:alert(1)', { executionDeviceId: 'dev-1', openExternalWindow: openExternal }),
    ).rejects.toThrow('MCP_APP_INVALID_LINK');

    await expect(
      openMcpAppLink(
        'https://example.com',
        { executionDeviceId: 'dev-1', openExternalWindow: openExternal },
        () => false,
      ),
    ).rejects.toThrow('MCP_APP_LINK_NOT_AUTHORIZED');

    await expect(
      openMcpAppLink('cindy://settings-link/ghosts?device=dev-1', {
        executionDeviceId: 'dev-1',
        onOpenSettingsLink: vi.fn(async () => false),
      }),
    ).rejects.toThrow('MCP_APP_LINK_FAILED');

    const onBlocked = vi.fn();
    await expect(
      openMcpAppLink('https://example.com/blocked', {
        executionDeviceId: 'dev-1',
        openExternalWindow: () => false,
        onBlockedExternalLink: onBlocked,
      }),
    ).rejects.toThrow('MCP_APP_LINK_BLOCKED');
    expect(onBlocked).toHaveBeenCalledWith('https://example.com/blocked');

    const replace = vi.fn();
    const mockPopup = {
      opener: window,
      document: document.implementation.createHTMLDocument(''),
      location: { replace },
      close: vi.fn(),
    };
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(mockPopup as unknown as Window);
    try {
      await openMcpAppLink('https://example.com/ok', { executionDeviceId: 'dev-1' });
      expect(mockPopup.opener).toBeNull();
      expect(replace).toHaveBeenCalledWith('https://example.com/ok');
      expect(mockPopup.document.head.querySelector('meta[name="referrer"]')?.getAttribute('content')).toBe(
        'no-referrer',
      );
    } finally {
      openSpy.mockRestore();
    }
  });

  it('skips script, style, title, and quoted attribute content when locating </head> and preserves Unicode indices', () => {
    const doc: McpAppDocument = {
      viewId: 'v-head-marker',
      html: [
        '<!doctype html><html><head>',
        '<meta name="description" content="How to use <title> and </head>">',
        '<title>İstanbul: What does </head> or </head mean?</title>',
        '<script>const fake = "</title></head><body>";</script >',
        '<style>/* </head> */</STYLE\t\n>',
        '</head><body><div id="app">ok</div></body></html>',
      ].join(''),
      csp: "default-src 'none'; script-src 'self' 'unsafe-inline'",
      prefersBorder: false,
    };

    const prepared = prepareMcpAppSrcdocRender(doc, { theme: 'light' }, false);
    const fakeIdx = prepared.html.indexOf('const fake = "</title></head><body>";');
    const markerIdx = prepared.html.indexOf('<script data-cindy-escape>');
    const realHeadCloseIdx = prepared.html.lastIndexOf('</head><body>');
    expect(fakeIdx).toBeGreaterThan(-1);
    expect(markerIdx).toBeGreaterThan(fakeIdx);
    expect(markerIdx).toBeLessThan(realHeadCloseIdx);
    expect(prepared.html.slice(realHeadCloseIdx)).toBe('</head><body><div id="app">ok</div></body></html>');
    const parsed = new DOMParser().parseFromString(prepared.html, 'text/html');
    expect(parsed.title).toBe('İstanbul: What does </head> or </head mean?');
    expect(parsed.querySelector('head > script[data-cindy-escape]')).not.toBeNull();
  });

  it('decodes HTML entities in a single pass without double-unescaping, NUL, lone surrogates, or out-of-range code points', () => {
    expect(decodeHtmlEntities('&amp;lt;&amp;gt;&amp;#39;&amp;quot;&amp;apos;')).toBe(
      '&lt;&gt;&#39;&quot;&apos;',
    );
    expect(decodeHtmlEntities('&lt;a&gt; &quot;hi&quot; &apos;ok&apos; &#65; &#x42;')).toBe(
      '<a> "hi" \'ok\' A B',
    );
    expect(decodeHtmlEntities('&#0; &#x0; &#xD800; &#xDFFF; &#55296; &#57343;')).toBe(
      '&#0; &#x0; &#xD800; &#xDFFF; &#55296; &#57343;',
    );
    expect(decodeHtmlEntities('&#999999999; &#x110000;')).toBe('&#999999999; &#x110000;');
  });

  it('keeps head marker injection accurate with unquoted apostrophes, abrupt comments, doctype quotes, noscript, and nested templates', () => {
    const unquotedHtmlDoc: McpAppDocument = {
      viewId: 'v-unquoted-html',
      html: "<!doctype html><html data-owner=Bob's><head><title>T</title></head><body><p>It's ok</p></body></html>",
      csp: "default-src 'none'; script-src 'unsafe-inline'",
      prefersBorder: false,
    };
    const prepared1 = prepareMcpAppSrcdocRender(unquotedHtmlDoc, { theme: 'light' }, false);
    const parsed1 = new DOMParser().parseFromString(prepared1.html, 'text/html');
    expect(parsed1.querySelector('head > script[data-cindy-escape]')).not.toBeNull();
    expect(parsed1.querySelector('body script[data-cindy-escape]')).toBeNull();
    expect(parsed1.body.querySelector('p')?.textContent).toBe("It's ok");

    const unquotedMetaDoc: McpAppDocument = {
      viewId: 'v-unquoted-meta',
      html: '<!doctype html><html><head><meta name=author content=O\'Brien><meta name="color-scheme" content="light dark"></head><body><p>It\'s ok</p></body></html>',
      csp: "default-src 'none'; script-src 'unsafe-inline'",
      prefersBorder: false,
    };
    const prepared2 = prepareMcpAppSrcdocRender(unquotedMetaDoc, { theme: 'dark' }, false);
    const colorSchemeMetaIdx = prepared2.html.indexOf('<meta name="color-scheme" content="light dark">');
    const themeScriptIdx = prepared2.html.indexOf('<script data-cindy-theme>');
    const headCloseIdx = prepared2.html.indexOf('</head>');
    expect(colorSchemeMetaIdx).toBeGreaterThan(-1);
    expect(themeScriptIdx).toBeGreaterThan(colorSchemeMetaIdx);
    expect(themeScriptIdx).toBeLessThan(headCloseIdx);

    const containerDoc: McpAppDocument = {
      viewId: 'v-containers',
      html: [
        '<!doctype html "unclosed><!--><!--->',
        '<html><head>',
        '<noscript></head><body>fallback</noscript>',
        '<template><template></head></template></head><body><p>inert</p></body></template>',
        '<meta name="color-scheme" content="light dark">',
        '</head><body><main>ok</main></body></html>',
      ].join(''),
      csp: "default-src 'none'; script-src 'unsafe-inline'",
      prefersBorder: false,
    };
    const prepared3 = prepareMcpAppSrcdocRender(containerDoc, { theme: 'dark' }, true);
    const metaAfterContainersIdx = prepared3.html.indexOf('<meta name="color-scheme" content="light dark">');
    const escapeIdx = prepared3.html.indexOf('<script data-cindy-escape>');
    const presentedIdx = prepared3.html.indexOf('data-cindy-resource-presented');
    const themeIdx = prepared3.html.indexOf('<script data-cindy-theme>');
    const finalHeadCloseIdx = prepared3.html.lastIndexOf('</head><body><main>ok</main>');
    expect(metaAfterContainersIdx).toBeGreaterThan(prepared3.html.indexOf('</template>'));
    expect(escapeIdx).toBeGreaterThan(metaAfterContainersIdx);
    expect(presentedIdx).toBeGreaterThan(escapeIdx);
    expect(themeIdx).toBeGreaterThan(presentedIdx);
    expect(themeIdx).toBeLessThan(finalHeadCloseIdx);

    // DOMParser parses with scripting disabled (so <noscript> is not RAWTEXT there);
    // verify <template> + abrupt comments + quoted doctype separately with DOMParser too.
    const templateOnlyDoc: McpAppDocument = {
      viewId: 'v-template-dom',
      html: [
        '<!doctype html "unclosed><!--><!--->',
        '<html><head>',
        '<template><template></head></template></head><body><p>inert</p></body></template>',
        '<meta name="color-scheme" content="light dark">',
        '</head><body><main>ok</main></body></html>',
      ].join(''),
      csp: "default-src 'none'; script-src 'unsafe-inline'",
      prefersBorder: false,
    };
    const preparedTpl = prepareMcpAppSrcdocRender(templateOnlyDoc, { theme: 'dark' }, true);
    const parsedTpl = new DOMParser().parseFromString(preparedTpl.html, 'text/html');
    expect(parsedTpl.querySelector('head > script[data-cindy-escape]')).not.toBeNull();
    expect(parsedTpl.querySelector('head > script[data-cindy-resource-presented]')).not.toBeNull();
    expect(parsedTpl.querySelector('head > script[data-cindy-theme]')).not.toBeNull();
    const tpl = parsedTpl.querySelector('template') as HTMLTemplateElement | null;
    expect(tpl?.content.querySelector('script[data-cindy-escape]')).toBeNull();
  });

  it('escapes >, U+2028, and U+2029 in theme script JSON payload', () => {
    const doc: McpAppDocument = {
      viewId: 'v-theme-json-escape',
      html: '<!doctype html><html><head><meta name="color-scheme" content="light dark"></head><body></body></html>',
      csp: "default-src 'none'; script-src 'unsafe-inline'",
      prefersBorder: false,
    };
    const prepared = prepareMcpAppSrcdocRender(doc, {
      theme: 'dark',
      styles: {
        variables: {
          '--color-accent': '</script><!-->\u2028\u2029',
        },
      },
    });
    const scriptMatch = /<script data-cindy-theme>([\s\S]*?)<\/script>/.exec(prepared.html);
    expect(scriptMatch).not.toBeNull();
    const scriptBody = scriptMatch![1]!;
    expect(scriptBody).not.toContain('</script>');
    expect(scriptBody).not.toContain('<!-->');
    expect(scriptBody).not.toContain('\u2028');
    expect(scriptBody).not.toContain('\u2029');
    expect(scriptBody).toContain('\\u003c/script\\u003e\\u003c!--\\u003e\\u2028\\u2029');
  });

  it('rewrites packaged HTML assets even after unquoted apostrophe attributes and quoted doctypes without breaking SVG scripts or textarea text', () => {
    const encoder = new TextEncoder();
    const doc: McpAppDocument = {
      viewId: 'v-pkg-unquoted',
      html: '',
      csp: "default-src 'none'; script-src 'self' 'unsafe-inline'; img-src 'self' data:",
      prefersBorder: false,
    };
    const svgScript = '<svg><script><![CDATA[const prefix = "<!--<script>";]]></script></svg>';
    const svgCdataText = '<svg><text><![CDATA["a > <img src=logo.svg>"]]></text></svg>';
    const svgBreakoutScript = '<svg><br><script>const start="<![CDATA[";</script></svg>';
    const svgSelfClosingTextArea = '<svg><textArea/></svg>';
    const svgForeignObjectTextarea =
      '<svg><foreignObject><textarea><![CDATA[</textarea></foreignObject></svg>';
    const noscriptTextarea = '<noscript><textarea></noscript>';
    const doubleEscapedTextareaScript =
      '<script>const s="<!--<script></script><textarea>-->";</script>';
    const customTitleWidget = '<title_card-widget><img src="./logo.svg"></title_card-widget>';
    const textareaBlock =
      '<textarea style="background-image:url(./logo.svg)"><!--><img src=logo.svg>--></textarea>';
    const textareaCdataBlock = '<textarea><![CDATA[</textarea>';
    const prepared = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: [
          '<!doctype html "unclosed>',
          "<html data-owner=Bob's><head></head><body>",
          svgScript,
          svgCdataText,
          svgBreakoutScript,
          svgSelfClosingTextArea,
          svgForeignObjectTextarea,
          noscriptTextarea,
          doubleEscapedTextareaScript,
          customTitleWidget,
          textareaBlock,
          textareaCdataBlock,
          "<img data-owner=Bob's src=\"./logo.svg\"><p>It's ok</p>",
          '</body></html>',
        ].join(''),
        files: new Map<string, Uint8Array>([
          ['logo.svg', encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
        ]),
        size: 256,
      },
      { theme: 'light' },
    );
    expect(prepared.html).toContain('src="data:image/svg+xml;base64,');
    expect(prepared.html).not.toContain('src="./logo.svg"');
    expect(prepared.html).toContain(svgScript);
    expect(prepared.html).toContain(svgCdataText);
    expect(prepared.html).toContain(svgBreakoutScript);
    expect(prepared.html).toContain(svgSelfClosingTextArea);
    expect(prepared.html).toContain(svgForeignObjectTextarea);
    expect(prepared.html).toContain(noscriptTextarea);
    expect(prepared.html).toContain(doubleEscapedTextareaScript);
    expect(prepared.html).toContain('<title_card-widget><img src="data:image/svg+xml;base64,');
    expect(prepared.html).toContain('background-image:url(&quot;data:image/svg+xml;base64,');
    expect(prepared.html).toContain('><!--><img src=logo.svg>--></textarea>');
    expect(prepared.html).toContain(textareaCdataBlock);
    const parsed = new DOMParser().parseFromString(prepared.html, 'text/html');
    expect(parsed.querySelector('head > script[data-cindy-escape]')).not.toBeNull();
  });

  it('inserts theme and escape scripts before explicit </head> even when opening <head> is omitted', () => {
    const doc: McpAppDocument = {
      viewId: 'v-implicit-head-explicit-close',
      html: '<!doctype html><meta name="color-scheme" content="light dark"></head><script>window.__boot=1;</script><body>hi</body>',
      csp: "default-src 'none'; script-src 'unsafe-inline'",
      prefersBorder: false,
    };
    const prepared = prepareMcpAppSrcdocRender(doc, { theme: 'dark' });
    const escapeIdx = prepared.html.indexOf('<script data-cindy-escape>');
    const themeIdx = prepared.html.indexOf('<script data-cindy-theme>');
    const headCloseIdx = prepared.html.indexOf('</head>');
    const bootIdx = prepared.html.indexOf('window.__boot=1;');
    expect(escapeIdx).toBeGreaterThan(-1);
    expect(themeIdx).toBeGreaterThan(escapeIdx);
    expect(themeIdx).toBeLessThan(headCloseIdx);
    expect(headCloseIdx).toBeLessThan(bootIdx);
  });

  it('scopes packageSrcdoc CDATA skipping to foreign SVG/MathML content and stays linear on repeated unterminated CDATA', () => {
    const encoder = new TextEncoder();
    const doc: McpAppDocument = {
      viewId: 'v-pkg-cdata-scope',
      html: '',
      csp: "default-src 'none'; script-src 'self' 'unsafe-inline'; img-src 'self' data:",
      prefersBorder: false,
    };
    const files = new Map<string, Uint8Array>([
      ['logo.svg', encoder.encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ]);

    const mixedHtml =
      `<script>const tag = '<title lang="';</script>` +
      `<head><title>How to use <img alt=Bob's src="./logo.svg"></title></head>` +
      '<textarea><![CDATA[const html = "<div><img src=./logo.svg></div>";]]></textarea>' +
      '<textarea><![CDATA[</textarea><img src="./logo.svg">' +
      '<svg><title><img src="./logo.svg"></title><text><![CDATA[foo > <img src="./logo.svg">]]></text></svg>';
    const mixed = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: mixedHtml, files, size: 128 },
      { theme: 'light' },
    );
    expect(mixed.html).toContain(`<title>How to use <img alt=Bob's src="./logo.svg"></title>`);
    expect(mixed.html).toContain(
      '<textarea><![CDATA[const html = "<div><img src=./logo.svg></div>";]]></textarea>',
    );
    expect(mixed.html).toContain('</textarea><img src="data:image/svg+xml;base64,');
    expect(mixed.html).toContain('<svg><title><img src="data:image/svg+xml;base64,');
    expect(mixed.html).toContain('<text><![CDATA[foo > <img src="./logo.svg">]]></text></svg>');

    const repeatedNoSvg = `${'<textarea><![CDATA[</textarea>'.repeat(8_000)}<img src="./logo.svg">`;
    const resNoSvg = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: repeatedNoSvg, files, size: 128 },
      { theme: 'light' },
    );
    expect(resNoSvg.html).toContain('<img src="data:image/svg+xml;base64,');

    const repeatedWithSvg = `${'<textarea><![CDATA[</textarea>'.repeat(8_000)}<img src="./logo.svg"><svg><text><![CDATA[foo]]></text></svg>`;
    const resWithSvg = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: repeatedWithSvg, files, size: 128 },
      { theme: 'light' },
    );
    expect(resWithSvg.html).toContain('<img src="data:image/svg+xml;base64,');
    expect(resWithSvg.html).toContain('<svg><text><![CDATA[foo]]></text></svg>');

    const cdataCloseInSecondTextarea =
      '<svg></svg><textarea><![CDATA[</textarea><textarea>]]></textarea><img src="./logo.svg">';
    const resSecondTextarea = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: cdataCloseInSecondTextarea, files, size: 128 },
      { theme: 'light' },
    );
    expect(resSecondTextarea.html).toContain('</textarea><img src="data:image/svg+xml;base64,');

    const svgScriptWithCloseInCdata =
      `<svg><script><![CDATA[const example = "</script><img alt=Bob's src=./logo.svg>";]]></script></svg><img src="./logo.svg">`;
    const resSvgScriptCdata = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: svgScriptWithCloseInCdata, files, size: 128 },
      { theme: 'light' },
    );
    expect(resSvgScriptCdata.html).toContain(
      `<svg><script><![CDATA[const example = "</script><img alt=Bob's src=./logo.svg>";]]></script></svg>`,
    );
    expect(resSvgScriptCdata.html).toContain('</svg><img src="data:image/svg+xml;base64,');

    const doubleEscapedImgScript =
      `<script>const s="<!--<script></script><img alt=Bob's src=./logo.svg>-->";</script><img src="./logo.svg">`;
    const resDoubleEscaped = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: doubleEscapedImgScript, files, size: 128 },
      { theme: 'light' },
    );
    expect(resDoubleEscaped.html).toContain(
      `<script>const s="<!--<script></script><img alt=Bob's src=./logo.svg>-->";</script>`,
    );
    expect(resDoubleEscaped.html).toContain('</script><img src="data:image/svg+xml;base64,');

    const implicitSvgScriptClose =
      '<svg><script><![CDATA[let x=1;]]><br></script></svg><img src="./logo.svg">';
    const resImplicitSvgScript = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: implicitSvgScriptClose, files, size: 128 },
      { theme: 'light' },
    );
    expect(resImplicitSvgScript.html).toContain('</svg><img src="data:image/svg+xml;base64,');

    const selfClosingSvgScript =
      '<svg><script href="lib.js"/><text><![CDATA[</script>]]></text></svg><img src="./logo.svg">';
    const resSelfClosingSvgScript = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: selfClosingSvgScript, files, size: 128 },
      { theme: 'light' },
    );
    expect(resSelfClosingSvgScript.html).toContain('</svg><img src="data:image/svg+xml;base64,');

    // Self-closing SVG `<style/>` and `<script/>` without CDATA must not consume trailing assets.
    const selfClosingSvgStyleNoCdata =
      '<svg><style/><image href="./logo.svg"/></svg><img src="./logo.svg">';
    const resSelfClosingSvgStyleNoCdata = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: selfClosingSvgStyleNoCdata, files, size: 128 },
      { theme: 'light' },
    );
    expect(resSelfClosingSvgStyleNoCdata.html).toContain('<style/><image href="data:image/svg+xml;base64,');
    expect(resSelfClosingSvgStyleNoCdata.html).toContain('</svg><img src="data:image/svg+xml;base64,');

    const selfClosingSvgScriptNoCdata =
      '<svg><script href="lib.js"/></svg><img src="./logo.svg">';
    const resSelfClosingSvgScriptNoCdata = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: selfClosingSvgScriptNoCdata, files, size: 128 },
      { theme: 'light' },
    );
    expect(resSelfClosingSvgScriptNoCdata.html).toContain(
      '<svg><script href="lib.js"/></svg><img src="data:image/svg+xml;base64,',
    );

    // Foreign HTML comments inside SVG `<style>`/`<script>` are excluded before CSS/JS lexing
    // so CSS quotes and block comments spanning an HTML comment keep exact browser semantics.
    const svgStyleCommentOnly =
      '<svg><style><!-- </style> .a{background:url(./logo.svg)} --></style></svg>';
    const resSvgStyleCommentOnly = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: svgStyleCommentOnly, files, size: 128 },
      { theme: 'light' },
    );
    expect(resSvgStyleCommentOnly.html).toContain(svgStyleCommentOnly);

    const svgStyleCssCommentSpanningHtmlComment =
      '<svg><style>/* a <!--note--> background:url(./logo.svg) */</style></svg>';
    const resSvgStyleCssComment = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: svgStyleCssCommentSpanningHtmlComment, files, size: 128 },
      { theme: 'light' },
    );
    expect(resSvgStyleCssComment.html).toContain(svgStyleCssCommentSpanningHtmlComment);

    const svgStyleQuotedHtmlComment =
      '<svg><style>.a:before{content:"<!--note-->";background:url(./logo.svg)}</style></svg>';
    const resSvgStyleQuoted = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: svgStyleQuotedHtmlComment, files, size: 128 },
      { theme: 'light' },
    );
    expect(resSvgStyleQuoted.html).toContain(
      '.a:before{content:"";background:url("data:image/svg+xml;base64,',
    );

    const abruptCommentRes = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: '<!--><img src="./logo.svg">', files, size: 64 },
      { theme: 'light' },
    );
    expect(abruptCommentRes.html).toContain('<!--><img src="data:image/svg+xml;base64,');

    const rawtextIntegrationRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: '<svg><title><noscript><script></noscript></title></svg><img src="./logo.svg">',
        files,
        size: 128,
      },
      { theme: 'light' },
    );
    expect(rawtextIntegrationRes.html).toContain('</svg><img src="data:image/svg+xml;base64,');

    const svgStyleWithDescRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: '<svg><style><!-- .y{background:url(./logo.svg)} -->.x{background:url(./logo.svg)}<desc id="source">Origin</desc></style></svg>',
        files,
        size: 128,
      },
      { theme: 'light' },
    );
    expect(svgStyleWithDescRes.html).toContain('data:image/svg+xml;base64,');
    expect(svgStyleWithDescRes.html).toContain('<desc id="source">Origin</desc>');
    expect(svgStyleWithDescRes.html).not.toContain('.y{background:url(');

    const nestedForeignStyle = '<svg><style><style>.a{fill:red}</style></style><path/></svg>';
    const nestedForeignStyleRes = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: nestedForeignStyle, files, size: 128 },
      { theme: 'light' },
    );
    expect(nestedForeignStyleRes.html).toContain(nestedForeignStyle);

    const entityQuotedForeignStyleRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: '<svg><style>.x{background:url(&quot;./logo.svg&quot;)}</style></svg>',
        files,
        size: 128,
      },
      { theme: 'light' },
    );
    expect(entityQuotedForeignStyleRes.html).toContain('data:image/svg+xml;base64,');

    const cssAcrossChildRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: '<svg><style>.a::before{content:"<g/>";background:url(./logo.svg)}</style></svg>',
        files,
        size: 128,
      },
      { theme: 'light' },
    );
    expect(cssAcrossChildRes.html).toContain('<g/>');
    expect(cssAcrossChildRes.html).toContain('data:image/svg+xml;base64,');

    const cssCommentAcrossChild = '<svg><style>/* <g/> url(./logo.svg) */</style></svg>';
    const cssCommentAcrossChildRes = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: cssCommentAcrossChild, files, size: 128 },
      { theme: 'light' },
    );
    expect(cssCommentAcrossChildRes.html).toContain(cssCommentAcrossChild);

    const svgImportFiles = new Map<string, Uint8Array>([
      ['a.css', encoder.encode('.x::after{content:"<b>"}')],
    ]);
    const svgImportRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: '<svg><style>@import "a.css";</style><circle/></svg>',
        files: svgImportFiles,
        size: 128,
      },
      { theme: 'light' },
    );
    const parsedPkgSvgImport = new DOMParser().parseFromString(svgImportRes.html, 'text/html');
    expect(parsedPkgSvgImport.querySelector('b')).toBeNull();
    expect(parsedPkgSvgImport.querySelector('svg > circle')).not.toBeNull();
    expect(parsedPkgSvgImport.querySelector('svg > style')?.textContent).toContain(
      '.x::after{content:"<b>"}',
    );

    const unquotedSvgAttrRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: '<svg data-dir=assets/><style/><image href="./logo.svg"/></svg>',
        files,
        size: 128,
      },
      { theme: 'light' },
    );
    expect(unquotedSvgAttrRes.html).toContain('data:image/svg+xml;base64,');

    const scriptFakeSvgImportRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: `<script>const start = "<svg width='";</script><svg><style>@import "a.css";</style><circle/></svg>`,
        files: svgImportFiles,
        size: 128,
      },
      { theme: 'light' },
    );
    const parsedScriptFakeSvgImport = new DOMParser().parseFromString(
      scriptFakeSvgImportRes.html,
      'text/html',
    );
    expect(parsedScriptFakeSvgImport.querySelector('b')).toBeNull();
    expect(parsedScriptFakeSvgImport.querySelector('svg > circle')).not.toBeNull();

    const scriptFakeQuoteForeignStyleRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: `<script>const start = "<svg width='";</script><svg><style/><image href='./logo.svg'/></svg>`,
        files,
        size: 128,
      },
      { theme: 'light' },
    );
    expect(scriptFakeQuoteForeignStyleRes.html).toContain(
      '<style/><image href="data:image/svg+xml;base64,',
    );

    const deepNestedPkgForeignStyle =
      `<svg>${'<style>'.repeat(4_000)}<image href="./logo.svg"/>${'</style>'.repeat(4_000)}</svg>`;
    const deepNestedPkgRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: deepNestedPkgForeignStyle,
        files,
        size: 128,
      },
      { theme: 'light' },
    );
    expect(deepNestedPkgRes.html).toContain('<image href="data:image/svg+xml;base64,');
    expect(deepNestedPkgRes.html).not.toContain('href="./logo.svg"');

    const unclosedDescTitlePkgRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: '<svg><style>p{background:url(./logo.svg)}<desc><title>foo',
        files,
        size: 128,
      },
      { theme: 'light' },
    );
    expect(unclosedDescTitlePkgRes.html).toContain('background:url("data:image/svg+xml;base64,');
    expect(unclosedDescTitlePkgRes.html).not.toContain('url(./logo.svg)');

    const truncatedScriptCloseRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: `<script>${'</script '.repeat(8_000)}`,
        files,
        size: 128,
      },
      { theme: 'light' },
    );
    expect(truncatedScriptCloseRes.html).toContain('<script>');

    const nestedDescStyleRes = prepareMcpAppPackageSrcdocRender(
      doc,
      {
        entry: 'index.html',
        html: '<svg><style><desc><style>p{color:red;background:url(./logo.svg)}</style></desc></style></svg><p>Hi</p>',
        files,
        size: 128,
      },
      { theme: 'light' },
    );
    expect(nestedDescStyleRes.html).toContain('data:image/svg+xml;base64,');
    expect(nestedDescStyleRes.html).not.toContain('url(./logo.svg)');

    const svgStyleSplitBreakout =
      '<svg><style>.a:before{content:"<<!--x-->b>"}.b{background:url(./logo.svg)}</style></svg>';
    const resSvgStyleSplitBreakout = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: svgStyleSplitBreakout, files, size: 128 },
      { theme: 'light' },
    );
    const parsedSplitBreakout = new DOMParser().parseFromString(
      resSvgStyleSplitBreakout.html,
      'text/html',
    );
    expect(parsedSplitBreakout.querySelector('b')).toBeNull();
    expect(parsedSplitBreakout.querySelector('svg > style')?.textContent).toContain(
      '.a:before{content:"<b>"}.b{background:url("data:image/svg+xml;base64,',
    );

    const svgStyleWithCommentAndActiveRule =
      '<svg><style><!-- </style> .a{background:url(./logo.svg)} -->.b{background:url(./logo.svg)}</style></svg>';
    const resSvgStyleComment = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: svgStyleWithCommentAndActiveRule, files, size: 128 },
      { theme: 'light' },
    );
    expect(resSvgStyleComment.html).not.toContain('.a{background:url("data:');
    expect(resSvgStyleComment.html).toContain('.b{background:url("data:image/svg+xml;base64,');

    // Nested SVG `<tspan>` popping before `<text>` must preserve `<text>`'s earlier CDATA section.
    const nestedSvgCdataHtml =
      '<svg><text><![CDATA["a > <img src=./logo.svg>"]]><tspan><![CDATA[bar]]></tspan></text></svg><img src="./logo.svg">';
    const resNestedSvgCdata = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: nestedSvgCdataHtml, files, size: 128 },
      { theme: 'light' },
    );
    expect(resNestedSvgCdata.html).toContain('<![CDATA["a > <img src=./logo.svg>"]]>');
    expect(resNestedSvgCdata.html).toContain('</svg><img src="data:image/svg+xml;base64,');

    // Implicit HTML breakout inside SVG `<script>` without CDATA still exposes trailing assets.
    const svgBreakoutNoCdata = '<svg><script>foo<br><img src="./logo.svg"></script></svg>';
    const resSvgBreakoutNoCdata = prepareMcpAppPackageSrcdocRender(
      doc,
      { entry: 'index.html', html: svgBreakoutNoCdata, files, size: 128 },
      { theme: 'light' },
    );
    expect(resSvgBreakoutNoCdata.html).toContain('<br><img src="data:image/svg+xml;base64,');

    // Ordinary HTML `<script src>` ending right at EOF (no closing tag) still inlines its script asset,
    // even when protected-span parsing ran for an attribute comment or double-escaped script.
    const filesWithAppJs = new Map<string, Uint8Array>([
      ...files,
      ['app.js', new TextEncoder().encode('window.__ok = 1;')],
    ]);
    for (const eofScriptHtml of [
      '<script src="./app.js">',
      '<script data-html="<!--banner-->" src="./app.js">',
      '<script>const x="<!--<script></script>-->";</script><script src="./app.js">',
    ]) {
      const resEofScript = prepareMcpAppPackageSrcdocRender(
        doc,
        { entry: 'index.html', html: eofScriptHtml, files: filesWithAppJs, size: 128 },
        { theme: 'light' },
      );
      expect(resEofScript.html).toContain('src="data:text/javascript;base64,');
      expect(resEofScript.html).toContain('</script>');
    }
  });
});

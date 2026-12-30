// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { FilePreviewPane } from './components/FilePreviewPane';
import { resolveFilePreviewTarget, type FilePreviewTarget } from './filePreview';
import {
  getLastHtmlParseStatsForTest,
  resetLastHtmlParseStatsForTest,
} from './htmlHeadInsert';
import {
  HTML_SITE_MAX_FILES,
  bundleHtmlSiteForPreview,
  hasHtmlLocalAssetRefs,
  resolveSiteRelativeAssetPath,
  type SiteFileFetcher,
} from './htmlSitePreview';
import { I18nProvider } from './i18n';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const encoder = new TextEncoder();

function makeMemoryFetcher(
  files: Record<string, string | Uint8Array>,
): { fetcher: SiteFileFetcher; calls: Array<{ relPath: string; fetchUrl: string; maxBytes: number }> } {
  const calls: Array<{ relPath: string; fetchUrl: string; maxBytes: number }> = [];
  const fetcher: SiteFileFetcher = async ({ relPath, fetchUrl, maxBytes }) => {
    calls.push({ relPath, fetchUrl, maxBytes });
    const entry = files[relPath];
    if (entry === undefined) return null;
    const bytes = typeof entry === 'string' ? encoder.encode(entry) : entry;
    return bytes.byteLength <= maxBytes ? bytes : null;
  };
  return { fetcher, calls };
}

describe('htmlSitePreview', () => {
  it('detects local asset references and ignores self-contained or external-only HTML', () => {
    expect(
      hasHtmlLocalAssetRefs(
        '<!doctype html><style>body{color:red}</style><img src="https://example.com/a.png"><img src="data:image/png;base64,AA==">',
      ),
    ).toBe(false);
    expect(hasHtmlLocalAssetRefs('<link rel="stylesheet" href="./site.css">', '/workspace/site')).toBe(true);
    expect(hasHtmlLocalAssetRefs('<link rel="stylesheet" href="./site.css">', '')).toBe(false);
    expect(hasHtmlLocalAssetRefs('<script src="chart.js"></script>')).toBe(true);
    expect(hasHtmlLocalAssetRefs('<img src="assets/logo.svg">')).toBe(true);
    expect(hasHtmlLocalAssetRefs('<style>@import "./theme.css";</style>')).toBe(true);
    expect(hasHtmlLocalAssetRefs('<script type="module">import x from "./util.js";</script>')).toBe(
      true,
    );
  });

  it('rejects parent traversal, absolute paths, schemes, protocol-relative URLs, and dotfiles', () => {
    expect(resolveSiteRelativeAssetPath('', '../secret.css')).toBeNull();
    expect(resolveSiteRelativeAssetPath('sub/page.css', '../../secret.css')).toBeNull();
    expect(resolveSiteRelativeAssetPath('', '/etc/passwd.css')).toBeNull();
    expect(resolveSiteRelativeAssetPath('', '//cdn.example/app.js')).toBeNull();
    expect(resolveSiteRelativeAssetPath('', 'https://cdn.example/app.js')).toBeNull();
    expect(resolveSiteRelativeAssetPath('', 'javascript:alert(1)')).toBeNull();
    expect(resolveSiteRelativeAssetPath('', '.env.js')).toBeNull();
    expect(resolveSiteRelativeAssetPath('', 'assets/.hidden.css')).toBeNull();
    expect(resolveSiteRelativeAssetPath('', 'C:\\windows\\app.js')).toBeNull();

    expect(resolveSiteRelativeAssetPath('', './site.css?v=2#top')).toEqual({
      relPath: 'site.css',
      mimeType: 'text/css',
      fragment: '#top',
    });
    expect(resolveSiteRelativeAssetPath('css/main.css', '../img/logo.svg')).toEqual({
      relPath: 'img/logo.svg',
      mimeType: 'image/svg+xml',
      fragment: '',
    });
  });

  it('bundles sibling CSS, nested @import/url(), classic scripts, ES modules, and SVG/images with baseDir containment', async () => {
    const html = [
      '<!doctype html><html><head>',
      '<link rel="stylesheet" href="./site.css">',
      '</head><body>',
      '<img src="./logo.svg" alt="Logo">',
      '<script src="./chart.js"></script>',
      '<script type="module">import { fmt } from "./lib/fmt.js"; console.log(fmt(1));</script>',
      '</body></html>',
    ].join('\n');

    const { fetcher, calls } = makeMemoryFetcher({
      'site.css': '@import "./tokens.css"; .hero { background: url("./bg.png"); }',
      'tokens.css': ':root { --brand: #4f46e5; }',
      'bg.png': new Uint8Array([137, 80, 78, 71]),
      'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      'chart.js': 'window.__chartLoaded = true;',
      'lib/fmt.js': 'import { unit } from "./unit.js"; export const fmt = (n) => `${n}${unit}`;',
      'lib/unit.js': 'export const unit = "ms";',
    });

    const result = await bundleHtmlSiteForPreview({
      html,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });

    expect(result.bundledCount).toBe(7);
    expect(result.failedCount).toBe(0);
    expect(result.skippedCount).toBe(0);
    const cssMatch = /<link\s+rel="stylesheet"\s+href="data:text\/css;base64,([^"]+)"/i.exec(
      result.html,
    );
    expect(cssMatch).not.toBeNull();
    const decodedCss = Buffer.from(cssMatch![1]!, 'base64').toString('utf8');
    expect(decodedCss).toContain('--brand: #4f46e5');
    expect(decodedCss).toContain('url("data:image/png;base64,iVBORw==")');
    expect(result.html).toContain('src="data:image/svg+xml;base64,');
    expect(result.html).toContain('src="data:text/javascript;base64,');
    expect(result.html).not.toContain('./site.css');
    expect(result.html).not.toContain('./lib/fmt.js');
    expect(result.html).toContain('data:text/javascript;base64,');

    for (const call of calls) {
      const parsed = new URL(call.fetchUrl);
      expect(parsed.searchParams.get('baseDir')).toBe('/workspace/site');
      expect(parsed.searchParams.get('path')?.startsWith('/workspace/site/')).toBe(true);
    }
  });

  it('enforces maxFiles and maxTotalBytes caps and records failed/missing sibling fetches gracefully', async () => {
    const imgTags = Array.from(
      { length: HTML_SITE_MAX_FILES + 5 },
      (_, i) => `<img src="./img-${i}.png">`,
    ).join('');
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < HTML_SITE_MAX_FILES + 5; i += 1) {
      if (i !== 2) files[`img-${i}.png`] = new Uint8Array([1, 2, 3, 4]);
    }
    const { fetcher } = makeMemoryFetcher(files);
    const capped = await bundleHtmlSiteForPreview({
      html: `<html><body>${imgTags}</body></html>`,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(capped.bundledCount).toBe(HTML_SITE_MAX_FILES - 1);
    expect(capped.failedCount).toBe(1);
    expect(capped.skippedCount).toBe(5);

    const { fetcher: bigFetcher } = makeMemoryFetcher({
      'a.png': new Uint8Array(600),
      'b.png': new Uint8Array(600),
    });
    const budgetCapped = await bundleHtmlSiteForPreview({
      html: '<img src="./a.png"><img src="./b.png">',
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: bigFetcher,
      maxTotalBytes: 800,
    });
    expect(budgetCapped.bundledCount).toBe(1);
    expect(budgetCapped.failedCount + budgetCapped.skippedCount).toBe(1);

    const repeatedHtml = Array.from({ length: 40 }, () => '<img src="./big.png">').join('');
    const { fetcher: repeatFetcher } = makeMemoryFetcher({
      'big.png': new Uint8Array(600),
    });
    const outputCapped = await bundleHtmlSiteForPreview({
      html: repeatedHtml,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: repeatFetcher,
      maxOutputChars: 4_000,
    });
    expect(outputCapped.html.length).toBeLessThanOrEqual(4_000);
    expect(outputCapped.bundledCount).toBe(1);

    const distinctImgs = Object.fromEntries(
      Array.from({ length: 8 }, (_, idx) => [`img-${idx}.png`, new Uint8Array(600)]),
    );
    const { fetcher: distinctFetcher } = makeMemoryFetcher(distinctImgs);
    const distinctCapped = await bundleHtmlSiteForPreview({
      html: Object.keys(distinctImgs)
        .map((name) => `<img src="./${name}">`)
        .join(''),
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: distinctFetcher,
      maxOutputChars: 3_500,
    });
    expect(distinctCapped.html.length).toBeLessThanOrEqual(3_500);
    expect(distinctCapped.bundledCount).toBeGreaterThan(0);
    expect(distinctCapped.skippedCount).toBeGreaterThan(0);
    expect(distinctCapped.bundledCount + distinctCapped.skippedCount).toBe(8);
  });
});

describe('FilePreviewPane multi-file HTML site integration', () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    vi.restoreAllMocks();
  });

  function mountPane(target: FilePreviewTarget, online = true) {
    if (!container) {
      container = document.createElement('div');
      document.body.appendChild(container);
      root = createRoot(container);
    }
    act(() => {
      root!.render(
        createElement(
          I18nProvider,
          null,
          createElement(FilePreviewPane, {
            key: target.fetchUrl,
            target,
            mediaContext: {
              executorId: 'dev-1',
              executorOnline: online,
              workingDir: '/workspace',
            },
            active: true,
            onClose: () => undefined,
          }),
        ),
      );
    });
  }

  it('keeps single-file HTML fast path without sibling fetches and bundles multi-file HTML inside strict sandbox', async () => {
    const htmlMap: Record<string, { content: string; mime: string }> = {
      '/workspace/single.html': {
        content: '<!doctype html><html><body><h1>Single</h1></body></html>',
        mime: 'text/html',
      },
      '/workspace/site/index.html': {
        content:
          '<!doctype html><html><head><link rel="stylesheet" href="./site.css"></head><body><img src="./logo.svg"><script src="./chart.js"></script></body></html>',
        mime: 'text/html',
      },
      '/workspace/site/site.css': {
        content: 'body { color: #16181d; }',
        mime: 'text/css',
      },
      '/workspace/site/chart.js': {
        content: 'window.__ok = true;',
        mime: 'text/javascript',
      },
      '/workspace/site/logo.svg': {
        content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
        mime: 'image/svg+xml',
      },
    };

    const blobMap = new Map<string, { content: string; mime: string }>();
    let seq = 0;
    const fetchMediaSpy = vi.spyOn(api, 'fetchRemoteMedia').mockImplementation(async (_dev, url) => {
      const path = new URL(url).searchParams.get('path') ?? '';
      const hit = htmlMap[path];
      if (!hit) throw new Error('NOT_FOUND');
      const key = `blob:test-${++seq}`;
      blobMap.set(key, hit);
      return {
        url: key,
        mimeType: hit.mime,
        size: hit.content.length,
        revoke: () => blobMap.delete(key),
      };
    });
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const key = String(input);
      const hit = blobMap.get(key);
      if (!hit) return new Response('missing', { status: 404 });
      return new Response(hit.content, { headers: { 'content-type': hit.mime } });
    });

    const singleTarget = resolveFilePreviewTarget('single.html', {
      executorId: 'dev-1',
      executorOnline: true,
      workingDir: '/workspace',
    })!;
    mountPane(singleTarget);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(fetchMediaSpy).toHaveBeenCalledTimes(1);
    const singleIframe = container!.querySelector('iframe.nara-file-preview-html') as HTMLIFrameElement;
    expect(singleIframe).not.toBeNull();
    expect(singleIframe.getAttribute('sandbox')).toContain('allow-scripts');
    expect(singleIframe.getAttribute('sandbox')).not.toContain('allow-same-origin');

    fetchMediaSpy.mockClear();
    const siteTarget = resolveFilePreviewTarget('site/index.html', {
      executorId: 'dev-1',
      executorOnline: true,
      workingDir: '/workspace',
    })!;
    mountPane(siteTarget);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchMediaSpy).toHaveBeenCalledTimes(4);
    const siteIframe = container!.querySelector('iframe.nara-file-preview-html') as HTMLIFrameElement;
    expect(siteIframe).not.toBeNull();
    expect(siteIframe.getAttribute('sandbox')).toContain('allow-scripts');
    expect(siteIframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    const srcDoc = siteIframe.getAttribute('srcdoc') ?? '';
    expect(srcDoc).toContain("connect-src 'none'");
    const cssDataMatch = /data:text\/css;base64,([A-Za-z0-9+/=]+)/.exec(srcDoc);
    expect(cssDataMatch).not.toBeNull();
    expect(Buffer.from(cssDataMatch![1]!, 'base64').toString('utf8')).toContain('color: #16181d');
    expect(srcDoc).toContain('data:image/svg+xml;base64,');
    expect(srcDoc).toContain('data:text/javascript;base64,');
    expect(container!.querySelector('.nara-fp-meta')?.textContent).toContain('3 assets');
  });

  it('rewrites dynamic import() specifiers inside classic bundled scripts without changing script type', async () => {
    const files: Record<string, string> = {
      'app.js': "window.loadFeature = () => import('./feature.js');",
      'feature.js': 'export const answer = 42;',
    };
    const encoder = new TextEncoder();
    const html = '<!doctype html><html><head><script src="./app.js"></script></head><body></body></html>';

    const result = await bundleHtmlSiteForPreview({
      html,
      baseDir: '/workspace/classic-site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: async ({ relPath }) => (relPath in files ? encoder.encode(files[relPath]!) : null),
    });

    expect(result.bundledCount).toBe(2);
    expect(result.failedCount).toBe(0);
    expect(result.html).not.toContain('type="module"');
    const srcMatch = /<script\s+src="data:text\/javascript;base64,([^"]+)"/i.exec(result.html);
    expect(srcMatch).not.toBeNull();
    const decodedApp = Buffer.from(srcMatch![1]!, 'base64').toString('utf8');
    expect(decodedApp).toContain('import("data:text/javascript;base64,');
    expect(decodedApp).not.toContain("'./feature.js'");

    const bigInlineReport = `<!doctype html><html><body><script>const DATA = [${'1,'.repeat(10_000)}0];</script></body></html>`;
    expect(hasHtmlLocalAssetRefs(bigInlineReport, '/workspace/report')).toBe(false);

    const budgetRejected = await bundleHtmlSiteForPreview({
      html: '<!doctype html><html><head><script src="./big.js"></script><script src="./big.js"></script></head><body></body></html>',
      baseDir: '/workspace/budget-site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxOutputChars: 180,
      fetchFile: async () => encoder.encode(`console.log("${'a'.repeat(500)}");`),
    });
    expect(budgetRejected.bundledCount).toBe(0);
    expect(budgetRejected.skippedCount).toBe(1);
    expect(budgetRejected.failedCount).toBe(0);

    const cyclicFiles: Record<string, string> = {
      'a.js': "import { b } from './b.js'; export const a = () => b();",
      'b.js': "import { a } from './a.js'; export const b = () => a();",
    };
    const cyclic = await bundleHtmlSiteForPreview({
      html: '<!doctype html><html><head><script type="module" src="./a.js"></script></head><body></body></html>',
      baseDir: '/workspace/cycle',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: async ({ relPath }) =>
        relPath in cyclicFiles ? encoder.encode(cyclicFiles[relPath]!) : null,
    });
    expect(cyclic.bundledCount).toBe(0);
    expect(cyclic.skippedCount).toBe(2);

    const mediaCss = `body{color:${'a'.repeat(70)};}`;
    const mediaBudget = await bundleHtmlSiteForPreview({
      html: '<link rel="stylesheet" media="print" href="./a.css">',
      baseDir: '/workspace/media-cap',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxOutputChars: 100,
      fetchFile: async () => encoder.encode(mediaCss),
    });
    expect(mediaBudget.html.length).toBeLessThanOrEqual(100);
    expect(mediaBudget.bundledCount).toBe(0);
    expect(mediaBudget.skippedCount).toBe(1);
  });

  it('reserves byte budget across concurrent fetches without starving small files', async () => {
    const encoder = new TextEncoder();
    const html = [
      '<!doctype html><html><head>',
      '<link rel="stylesheet" href="./a.css">',
      '<link rel="stylesheet" href="./b.css">',
      '<link rel="stylesheet" href="./c.css">',
      '<link rel="stylesheet" href="./d.css">',
      '</head><body></body></html>',
    ].join('');

    let inFlightBudget = 0;
    let maxObservedBudget = 0;
    let completedBytes = 0;
    const requested: string[] = [];
    const resolvers: Array<() => void> = [];
    const bigCss = encoder.encode(`/*${'x'.repeat(196)}*/`);

    const bigPromise = bundleHtmlSiteForPreview({
      html,
      baseDir: '/workspace/budget-concurrency',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxFileBytes: 200,
      maxTotalBytes: 400,
      fetchFile: async ({ relPath, maxBytes }) => {
        requested.push(relPath);
        inFlightBudget += maxBytes;
        maxObservedBudget = Math.max(maxObservedBudget, completedBytes + inFlightBudget);
        await new Promise<void>((resolve) => {
          resolvers.push(resolve);
        });
        inFlightBudget -= maxBytes;
        completedBytes += bigCss.byteLength;
        return bigCss;
      },
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(requested).toEqual(['a.css', 'b.css']);
    expect(maxObservedBudget).toBeLessThanOrEqual(400);

    resolvers.shift()!();
    await Promise.resolve();
    await Promise.resolve();
    expect(requested).toEqual(['a.css', 'b.css']);
    expect(maxObservedBudget).toBeLessThanOrEqual(400);

    resolvers.shift()!();
    const bigResult = await bigPromise;
    expect(requested).toEqual(['a.css', 'b.css']);
    expect(maxObservedBudget).toBeLessThanOrEqual(400);
    expect(bigResult.bundledCount).toBe(2);
    expect(bigResult.skippedCount).toBe(2);

    const smallResult = await bundleHtmlSiteForPreview({
      html,
      baseDir: '/workspace/budget-small',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxFileBytes: 200,
      maxTotalBytes: 400,
      fetchFile: async ({ relPath }) => encoder.encode(`.${relPath.replace('.', '-')}{color:red}`),
    });
    expect(smallResult.bundledCount).toBe(4);
    expect(smallResult.skippedCount).toBe(0);
    expect(smallResult.failedCount).toBe(0);
    expect(smallResult.transientFailedCount).toBe(0);

    const classified = await bundleHtmlSiteForPreview({
      html,
      baseDir: '/workspace/error-kinds',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: async ({ relPath }) => {
        if (relPath === 'a.css') return encoder.encode('body{color:green}');
        if (relPath === 'b.css') throw new Error('[MEDIA_SOURCE_MISSING] gone');
        if (relPath === 'c.css') throw new Error('TOO_LARGE');
        throw new Error('DEVICE_LINK_TIMEOUT');
      },
    });
    expect(classified.bundledCount).toBe(1);
    expect(classified.skippedCount).toBe(1);
    expect(classified.failedCount).toBe(2);
    expect(classified.transientFailedCount).toBe(1);

    const optionalDynamic = await bundleHtmlSiteForPreview({
      html: '<!doctype html><html><head><script src="./chart.js"></script></head><body></body></html>',
      baseDir: '/workspace/opt-dynamic',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: async ({ relPath }) =>
        relPath === 'chart.js'
          ? encoder.encode("window.renderChart = () => 1; window.exportCsv = () => import('./optional-export.js');")
          : null,
    });
    expect(optionalDynamic.bundledCount).toBe(1);
    expect(optionalDynamic.failedCount).toBe(1);
    expect(optionalDynamic.html).toContain('data:text/javascript;base64,');

    const manyCssUrls = `<style>${'.a{background:url(./dot.png)}'.repeat(150_000)}</style>`;
    expect(hasHtmlLocalAssetRefs(manyCssUrls, '/workspace/many')).toBe(true);
    const manyBundled = await bundleHtmlSiteForPreview({
      html: manyCssUrls,
      baseDir: '/workspace/many',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    expect(manyBundled.bundledCount).toBe(1);
    expect(manyBundled.failedCount).toBe(0);
  });

  it('parses CSS @import layer/supports/media modifiers, preserves stylesheet link attributes, and enforces exact serialized output budgets', async () => {
    const encoder = new TextEncoder();
    const cssFiles: Record<string, string> = {
      'anon.css': '.anon { color: red; }',
      'tokens.css': ':root { --x: 1; }',
      'grid.css': '.grid { display: grid; }',
      'fallback.css': '.fb { display: block; }',
      'combo.css': '.combo { gap: 8px; }',
      'dark.css': 'body { background: #111; }',
    };
    const styleImportHtml = [
      '<!doctype html><html><head><style>',
      '@import "./anon.css" layer;',
      '@import "./tokens.css" layer(tokens);',
      '@import "./grid.css" supports(display: grid);',
      '@import "./fallback.css" supports(not (display: grid));',
      '@import "./combo.css" layer(theme) supports(display: grid) screen;',
      '</style>',
      '<link rel="stylesheet" id="theme" disabled media="screen" data-mode="dark" href="./dark.css">',
      '</head><body></body></html>',
    ].join('\n');

    const bundled = await bundleHtmlSiteForPreview({
      html: styleImportHtml,
      baseDir: '/workspace/css-mods',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: async ({ relPath }) =>
        relPath in cssFiles ? encoder.encode(cssFiles[relPath]!) : null,
    });

    expect(bundled.bundledCount).toBe(6);
    expect(bundled.failedCount).toBe(0);
    expect(bundled.html).toContain('@layer {\n.anon { color: red; }\n}');
    expect(bundled.html).toContain('@layer tokens {\n:root { --x: 1; }\n}');
    expect(bundled.html).toContain('@supports (display: grid) {\n.grid { display: grid; }\n}');
    expect(bundled.html).toContain(
      '@supports not (display: grid) {\n.fb { display: block; }\n}',
    );
    expect(bundled.html).toContain(
      '@layer theme {\n@supports (display: grid) {\n@media screen {\n.combo { gap: 8px; }\n}\n}\n}',
    );

    const parsedDoc = new DOMParser().parseFromString(bundled.html, 'text/html');
    const themeLink = parsedDoc.getElementById('theme') as HTMLLinkElement | null;
    expect(themeLink).not.toBeNull();
    expect(themeLink?.tagName).toBe('LINK');
    expect(themeLink?.hasAttribute('disabled')).toBe(true);
    expect(themeLink?.getAttribute('media')).toBe('screen');
    expect(themeLink?.getAttribute('data-mode')).toBe('dark');
    const hrefMatch = /^data:text\/css;base64,([A-Za-z0-9+/=]+)$/.exec(
      themeLink?.getAttribute('href') ?? '',
    );
    expect(hrefMatch).not.toBeNull();
    expect(Buffer.from(hrefMatch![1]!, 'base64').toString('utf8')).toContain(
      'background: #111;',
    );
    themeLink!.disabled = false;
    expect(themeLink!.disabled).toBe(false);

    const quotedTag = `<img data-json='${'"'.repeat(40)}' src="./dot.png">`;
    const quotedBudget = quotedTag.length + 120;
    const quotedResult = await bundleHtmlSiteForPreview({
      html: quotedTag,
      baseDir: '/workspace/quoted-budget',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxOutputChars: quotedBudget,
      fetchFile: async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
    });
    expect(quotedResult.html.length).toBeLessThanOrEqual(quotedBudget);
    expect(quotedResult.bundledCount).toBe(0);
    expect(quotedResult.skippedCount).toBe(1);

    const fetchOversize = vi.fn(async () => encoder.encode('body{}'));
    const oversizeHtml = `<link rel="stylesheet" href="./a.css">${'x'.repeat(200)}`;
    const oversizeResult = await bundleHtmlSiteForPreview({
      html: oversizeHtml,
      baseDir: '/workspace/oversize',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxOutputChars: 100,
      fetchFile: fetchOversize,
    });
    expect(oversizeResult.oversize).toBe(true);
    expect(oversizeResult.html).toBe('');
    expect(fetchOversize).not.toHaveBeenCalled();

    const dotPng = new Uint8Array(45);
    const stylesheetBudgetResult = await bundleHtmlSiteForPreview({
      html: '<link rel="stylesheet" href="./a.css">',
      baseDir: '/workspace/css-overhead',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxOutputChars: 180,
      fetchFile: async ({ relPath }) => {
        if (relPath === 'a.css') return encoder.encode('body{color:red;background:url(./dot.png)}');
        if (relPath === 'dot.png') return dotPng;
        return null;
      },
    });
    expect(stylesheetBudgetResult.html.length).toBeLessThanOrEqual(180);
    expect(stylesheetBudgetResult.bundledCount).toBe(1);
    expect(stylesheetBudgetResult.skippedCount).toBe(1);
    expect(stylesheetBudgetResult.html).toContain('href="data:text/css;base64,');

    const unicodeBaseCss = '@import "./u.css";body{color:red}';
    const unicodeImportCss = '.u::after{content:"你好世界测试多字节"}';
    const unicodeShellLen = '<link rel="stylesheet" href="data:text/css;base64,">'.length;
    const unicodeUtf16Len = unicodeBaseCss.length - '@import "./u.css";'.length + unicodeImportCss.length;
    const unicodeCap = unicodeShellLen + Math.ceil(unicodeUtf16Len / 3) * 4;
    const unicodeResult = await bundleHtmlSiteForPreview({
      html: '<link rel="stylesheet" href="./base.css">',
      baseDir: '/workspace/css-utf8-fallback',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxOutputChars: unicodeCap,
      fetchFile: async ({ relPath }) => {
        if (relPath === 'base.css') return encoder.encode(unicodeBaseCss);
        if (relPath === 'u.css') return encoder.encode(unicodeImportCss);
        return null;
      },
    });
    expect(unicodeResult.html.length).toBeLessThanOrEqual(unicodeCap);
    expect(unicodeResult.bundledCount).toBe(1);
    expect(unicodeResult.html).toContain('href="data:text/css;base64,');

    const repeatedImgHtml = '<img src="./big.png">'.repeat(500);
    const repeatedCap = repeatedImgHtml.length + 1024;
    const bigPng = new Uint8Array(64 * 1024);
    const repeatedResult = await bundleHtmlSiteForPreview({
      html: repeatedImgHtml,
      baseDir: '/workspace/repeated-oversize',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxOutputChars: repeatedCap,
      fetchFile: async ({ relPath }) => (relPath === 'big.png' ? bigPng : null),
    });
    expect(repeatedResult.html).toBe(repeatedImgHtml);
    expect(repeatedResult.bundledCount).toBe(0);
    expect(repeatedResult.skippedCount).toBe(1);

    const shrinkingResult = await bundleHtmlSiteForPreview({
      html: '<link rel="stylesheet" href="./a.css">',
      baseDir: '/workspace/css-shrinking',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxOutputChars: 94,
      fetchFile: async ({ relPath }) => {
        if (relPath === 'a.css') return encoder.encode('@import "./reset.css";body{color:red}');
        if (relPath === 'reset.css') return encoder.encode('a{color:red}');
        return null;
      },
    });
    expect(shrinkingResult.html.length).toBeLessThanOrEqual(94);
    expect(shrinkingResult.bundledCount).toBe(2);
    const shrinkHref = /href="data:text\/css;base64,([A-Za-z0-9+/=]+)"/.exec(shrinkingResult.html);
    expect(shrinkHref).not.toBeNull();
    expect(Buffer.from(shrinkHref![1]!, 'base64').toString('utf8')).toBe(
      'a{color:red}body{color:red}',
    );

    const utf8ShrinkCap = '<link rel="stylesheet" href="data:text/css;base64,">'.length + 28;
    const utf8ShrinkResult = await bundleHtmlSiteForPreview({
      html: '<link rel="stylesheet" href="./a.css">',
      baseDir: '/workspace/css-utf8-shrink',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxOutputChars: utf8ShrinkCap,
      fetchFile: async ({ relPath }) => {
        if (relPath === 'a.css') return encoder.encode('@import "./中文.css";');
        if (relPath === '中文.css') return encoder.encode('a { color: green; }');
        return null;
      },
    });
    expect(utf8ShrinkResult.html.length).toBeLessThanOrEqual(utf8ShrinkCap);
    expect(utf8ShrinkResult.bundledCount).toBe(2);
    const utf8ShrinkHref = /href="data:text\/css;base64,([A-Za-z0-9+/=]+)"/.exec(
      utf8ShrinkResult.html,
    );
    expect(utf8ShrinkHref).not.toBeNull();
    expect(Buffer.from(utf8ShrinkHref![1]!, 'base64').toString('utf8')).toBe('a { color: green; }');

    const repeatedCssHtml = '<link rel="stylesheet" href="./huge.css">'.repeat(500);
    const repeatedCssCap = repeatedCssHtml.length + 128;
    const hugeCss = encoder.encode(`@import "./dep.css";${'a{color:red}'.repeat(2000)}`);
    const depCss = encoder.encode('b{color:blue}'.repeat(500));
    const repeatedCssResult = await bundleHtmlSiteForPreview({
      html: repeatedCssHtml,
      baseDir: '/workspace/repeated-oversize-css',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      maxOutputChars: repeatedCssCap,
      fetchFile: async ({ relPath }) => {
        if (relPath === 'huge.css') return hugeCss;
        if (relPath === 'dep.css') return depCss;
        return null;
      },
    });
    expect(repeatedCssResult.html).toBe(repeatedCssHtml);
    expect(repeatedCssResult.bundledCount).toBe(0);
  });

  it('handles unquoted apostrophe attributes and inline SVG script CDATA when scanning and bundling assets', async () => {
    const svgScript = '<svg><script><![CDATA[const prefix = "<!--<script>";]]></script></svg>';
    const html = [
      '<!doctype html>',
      "<html data-owner=Bob's><head>",
      "<link data-owner=O'Brien rel=\"stylesheet\" href=\"./site.css\">",
      '</head><body>',
      svgScript,
      "<img data-owner=Bob's src=\"./logo.svg\"><p>It's ok</p>",
      '</body></html>',
    ].join('');

    expect(hasHtmlLocalAssetRefs(html, '/workspace/site')).toBe(true);
    const { fetcher } = makeMemoryFetcher({
      'site.css': 'body{color:red}',
      'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    });
    const bundled = await bundleHtmlSiteForPreview({
      html,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundled.bundledCount).toBe(2);
    expect(bundled.html).toContain(svgScript);
    expect(bundled.html).toContain('href="data:text/css;base64,');
    expect(bundled.html).toContain('src="data:image/svg+xml;base64,');
    expect(bundled.html).not.toContain('./site.css');
    expect(bundled.html).not.toContain('./logo.svg');
  });

  it('ignores apparent asset tags inside SVG CDATA, SVG script CDATA, and double-escaped scripts', async () => {
    const cases = [
      `<svg><text><![CDATA[<img alt=Bob's src=a.png>]]></text></svg>`,
      `<svg><text>AT&T<![CDATA[<img alt=Bob's src="a.png">]]></text></svg>`,
      `<svg><script><![CDATA[const example = "</script><img alt=Bob's src=./logo.svg>";]]></script></svg>`,
      `<svg><script><![CDATA[const x="</script>";]]></script><text><![CDATA[<!--${'x'.repeat(6_000)}<img src=a.png>-->]]></text></svg>`,
      `<svg><script><![CDATA[const x="</script>";]]></script><text><![CDATA[<!--${'word '.repeat(1_200)}<img src=a.png>-->]]></text></svg>`,
      `<svg><script><![CDATA[const x="</script>";]]></script><text><![CDATA[${'word <![CDATA[ '.repeat(400)}<img src=a.png>]]></text></svg>`,
      `<svg><style><!-- </style> .a{background:url(a.png)} --></style></svg>`,
      `<svg><style><!-- .a{background:url(a.png)} --></style></svg>`,
      `<svg><style>/* a <!--note--> background:url(a.png) */</style></svg>`,
      `<svg><script type="module"><!-- import "./a.js"; --></script></svg>`,
      `<svg><script type="module">/* <!--note--> import "./a.js"; */</script></svg>`,
      `<svg><foreignObject><table><img>x</table></foreignObject><text><![CDATA[Hi]]></text></svg>`,
      `<script>const s="<!--<script></script><img alt=Bob's src=a.png>-->";</script>`,
      `<script data-dir=assets/>const s="<!--<script></script><img alt=Bob's src=a.png>-->";</script>`,
    ];
    const { fetcher } = makeMemoryFetcher({
      'a.png': 'PNG',
      'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    });
    for (const sample of cases) {
      expect(hasHtmlLocalAssetRefs(sample, '/workspace/site')).toBe(false);
      const bundled = await bundleHtmlSiteForPreview({
        html: sample,
        baseDir: '/workspace/site',
        executorId: 'dev-1',
        signal: new AbortController().signal,
        fetchFile: fetcher,
      });
      expect(bundled.bundledCount).toBe(0);
      expect(bundled.html).toBe(sample);
    }

    // Implicitly closed foreign SVG `<script>` (broken out by `<br>`) must not consume trailing assets.
    const implicitCloseHtml =
      '<svg><script><![CDATA[let x=1;]]><br></script></svg><img src="./logo.svg">';
    expect(hasHtmlLocalAssetRefs(implicitCloseHtml, '/workspace/site')).toBe(true);
    const bundledImplicit = await bundleHtmlSiteForPreview({
      html: implicitCloseHtml,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledImplicit.bundledCount).toBe(1);
    expect(bundledImplicit.html).toContain('</svg><img src="data:image/svg+xml;base64,');

    // `hasHtmlLocalAssetRefs` short-circuits on the first asset without parsing trailing RCDATA/tables.
    const hugeTableTrailingTextarea =
      '<link rel="stylesheet" href="./a.css"><table>' +
      '<tr><td>1</td><td>val</td></tr>'.repeat(60_000) +
      '</table><textarea>1 < 2</textarea>';
    resetLastHtmlParseStatsForTest();
    expect(hasHtmlLocalAssetRefs(hugeTableTrailingTextarea, '/workspace/site')).toBe(true);
    expect(getLastHtmlParseStatsForTest().protectedRan).toBe(false);

    // Local `<script src>` also short-circuits before parsing trailing SVG CDATA/tables.
    const scriptFirstHugeTable =
      '<script src="./app.js"></script><table>' +
      '<tr><td>1</td><td>val</td></tr>'.repeat(60_000) +
      '</table><svg><text><![CDATA[ok]]></text></svg>';
    resetLastHtmlParseStatsForTest();
    expect(hasHtmlLocalAssetRefs(scriptFirstHugeTable, '/workspace/site')).toBe(true);
    expect(getLastHtmlParseStatsForTest().protectedRan).toBe(false);

    // Ordinary `<style>` / inline `<script>` ahead of an image short-circuits without parsing trailing CDATA or comments.
    const bigTable = `<table>${'<tr><td>1</td><td>val</td></tr>'.repeat(60_000)}</table>`;
    for (const sample of [
      `<style>body{color:red}</style><img src="a.png">${bigTable}<svg><text><![CDATA[ok]]></text></svg>`,
      `<script>const x=1;</script><img src="a.png">${bigTable}<script>const text="<!-- hello -->";</script>`,
      `<script>const s="<!--";</script><img src="a.png">${bigTable}<script>const t="<!--";</script>`,
      `<script>const html="<div>hi</div>";</script><img src="a.png">${bigTable}<svg><text><![CDATA[ok]]></text></svg>`,
    ]) {
      resetLastHtmlParseStatsForTest();
      expect(hasHtmlLocalAssetRefs(sample, '/workspace/site')).toBe(true);
      expect(getLastHtmlParseStatsForTest().protectedRan).toBe(false);
    }

    // Closed `<svg></svg>` (including nested `<svg>` inside `<foreignObject>`) ahead of a huge
    // table and ordinary HTML `<script>` containing `&&` / `<` must stay on the fast path.
    resetLastHtmlParseStatsForTest();
    expect(
      hasHtmlLocalAssetRefs(
        `<svg><foreignObject><svg></svg></foreignObject></svg>${bigTable}<script>if (a < b && c > d) render();</script>`,
        '/workspace/site',
      ),
    ).toBe(false);
    expect(getLastHtmlParseStatsForTest().protectedRan).toBe(false);

    // Self-closing, implicitly closed, breakout-exited, and commented SVG `<script>`/`<style>`
    // plus self-closing/integration-point SVG `<title>`/`<textArea>` work independently of CDATA.
    for (const sample of [
      '<svg><script href="lib.js"/></svg><img src="./logo.svg">',
      '<svg><style/><image href="./logo.svg"/></svg>',
      '<svg data-dir=assets/><style/><image href="./logo.svg"/></svg>',
      '<svg><style/><title/></svg><style>.x{color:red}</style><img src="./logo.svg">',
      '<svg><textArea/></svg><img src="./logo.svg">',
      '<svg><title><img src="./logo.svg"></title></svg>',
      '<svg><title><![CDATA[<script>]]></title></svg><img src="./logo.svg">',
      '<svg><title><!-- note --!>Title</title></svg><img src="./logo.svg">',
      '<svg><title><noscript><script></noscript></title></svg><img src="./logo.svg">',
      '<svg><title><xmp><script></xmp></title></svg><img src="./logo.svg">',
      '<svg><title><iframe><script></iframe></title></svg><img src="./logo.svg">',
      '<svg><noscript/><img src="./logo.svg"></svg>',
      '<svg><plaintext/><img src="./logo.svg"></svg>',
      '<app-test_box data-contents="<iframe>"></app-test_box><img src="./logo.svg">',
      '<select><iframe></select><img src="./logo.svg">',
      '<select><xmp></select><img src="./logo.svg">',
      '<select><iframe></select><img src="./logo.svg"></iframe>',
      '<svg><style>.x{background:url(&quot;./logo.svg&quot;)}</style></svg>',
      '<svg><style>.x{background:url(&quot;./logo.svg&quot;)}</style><style/></svg>',
      '<svg><g data-x="</svg>"><style>.x{background:url(&quot;./logo.svg&quot;)}</style></g></svg>',
      '<math><annotation-xml encoding="text/html"><![CDATA[x > <img src="./logo.svg">]]></annotation-xml></math>',
      '<svg><style><desc><style>p{color:red;background:url(./logo.svg)}</style></desc></style></svg><p>Hi</p>',
      '<!--><img src="./logo.svg">',
      '<svg><script href="lib.js"></svg><img src="./logo.svg">',
      '<svg><script>foo<br><img src="./logo.svg"></script></svg>',
      '<svg><g><script>foo</g><image href="./logo.svg"/></script></svg>',
      '<svg><style><!-- </style> --></style><image href="./logo.svg"/></svg>',
      '<svg><style>.a:before{content:"<!--note-->";background:url(./logo.svg)}</style></svg>',
    ]) {
      expect(hasHtmlLocalAssetRefs(sample, '/workspace/site')).toBe(true);
      const bundledSample = await bundleHtmlSiteForPreview({
        html: sample,
        baseDir: '/workspace/site',
        executorId: 'dev-1',
        signal: new AbortController().signal,
        fetchFile: fetcher,
      });
      expect(bundledSample.bundledCount).toBe(1);
      expect(bundledSample.html).toContain('data:image/svg+xml;base64,');
    }

    // Rewriting foreign `<style>` text whose HTML comment split `<` and `b>` must escape `<`
    // so re-parsing never turns `<<!--x-->b>` into an HTML `<b>` breakout element.
    const splitBreakoutStyle =
      '<svg><style>.a:before{content:"<<!--x-->b>"}.b{background:url(./logo.svg)}</style></svg>';
    const bundledSplitBreakout = await bundleHtmlSiteForPreview({
      html: splitBreakoutStyle,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledSplitBreakout.bundledCount).toBe(1);
    const parsedSplitBreakout = new DOMParser().parseFromString(
      bundledSplitBreakout.html,
      'text/html',
    );
    expect(parsedSplitBreakout.querySelector('b')).toBeNull();
    expect(parsedSplitBreakout.querySelector('svg > style')?.textContent).toContain(
      '.a:before{content:"<b>"}.b{background:url("data:image/svg+xml;base64,',
    );

    // HTML `<textarea>` with named entities on unrelated attributes is preserved verbatim.
    const textareaEntitiesHtml =
      '<textarea placeholder="Type&hellip;" style="background:url(./logo.svg)">hello</textarea>';
    const bundledTextareaEntities = await bundleHtmlSiteForPreview({
      html: textareaEntitiesHtml,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledTextareaEntities.html).toContain('placeholder="Type&hellip;"');
    expect(bundledTextareaEntities.html).not.toContain('placeholder="Type&amp;hellip;"');

    // Apparent `<textarea>`/`<title>` tags inside RAWTEXT containers (`<noscript>`, `<xmp>`)
    // after `<svg>` are not foreign tags and must not expose nested `<img>` as site assets.
    for (const rawtextSample of [
      '<svg></svg><noscript><textarea><img src="./logo.svg"></textarea></noscript>',
      '<svg></svg><xmp><textarea><img src="./logo.svg"></textarea></xmp>',
      '<svg></svg><noscript><title><img src="./logo.svg"></title></noscript>',
      '<svg><title><plaintext><img src="./logo.svg"></title></svg><img src="./logo.svg">',
      '<math><annotation-xml encoding="application/xml"><![CDATA[x > <img src="./logo.svg">]]></annotation-xml></math>',
    ]) {
      expect(hasHtmlLocalAssetRefs(rawtextSample, '/workspace/site')).toBe(false);
    }

    // Already entity-decoded `foreignText` from parse5 must not be entity-decoded a second time
    // when resolving CSS `url(...)` or JS module specifiers in comment-bearing SVG tags.
    const fetchedPaths: string[] = [];
    const entityFetcher: SiteFileFetcher = async ({ relPath }) => {
      fetchedPaths.push(relPath);
      if (relPath === 'a&amp;b.png') return new Uint8Array([1, 2, 3]);
      if (relPath === 'a&amp;b.js') return new TextEncoder().encode('export const ok = 1;');
      return null;
    };
    const svgEntityCss =
      '<svg><style><!-- note -->.x{background:url(a&amp;amp;b.png)}</style></svg>';
    const bundledEntityCss = await bundleHtmlSiteForPreview({
      html: svgEntityCss,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: entityFetcher,
    });
    expect(bundledEntityCss.bundledCount).toBe(1);
    expect(fetchedPaths).toEqual(['a&amp;b.png']);
    expect(bundledEntityCss.html).toContain('data:image/png;base64,');

    fetchedPaths.length = 0;
    const svgEntityJs =
      '<svg><script type="module"><!-- note -->import "./a&amp;amp;b.js";</script></svg>';
    const bundledEntityJs = await bundleHtmlSiteForPreview({
      html: svgEntityJs,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: entityFetcher,
    });
    expect(bundledEntityJs.bundledCount).toBe(1);
    expect(fetchedPaths).toEqual(['a&amp;b.js']);
    expect(bundledEntityJs.html).toContain('data:text/javascript;base64,');

    // CDATA-backed foreign `<style>` and `<script>` also use parse5-decoded `foreignText`
    // so literal `&amp;` inside CDATA is never entity-decoded a second time.
    fetchedPaths.length = 0;
    const svgCdataEntityCss =
      '<svg><style><![CDATA[/* </style> */ .x{background:url(a&amp;b.png)}]]></style></svg>';
    const bundledCdataEntityCss = await bundleHtmlSiteForPreview({
      html: svgCdataEntityCss,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: entityFetcher,
    });
    expect(bundledCdataEntityCss.bundledCount).toBe(1);
    expect(fetchedPaths).toEqual(['a&amp;b.png']);
    const parsedCdataEntityCss = new DOMParser().parseFromString(
      bundledCdataEntityCss.html,
      'text/html',
    );
    expect(parsedCdataEntityCss.querySelector('svg > style')?.textContent).toContain(
      '/* </style> */ .x{background:url("data:image/png;base64,',
    );

    fetchedPaths.length = 0;
    const svgCdataEntityJs =
      '<svg><script type="module"><![CDATA[/* </script> */ import "./a&amp;b.js";]]></script></svg>';
    const bundledCdataEntityJs = await bundleHtmlSiteForPreview({
      html: svgCdataEntityJs,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: entityFetcher,
    });
    expect(bundledCdataEntityJs.bundledCount).toBe(1);
    expect(fetchedPaths).toEqual(['a&amp;b.js']);
    const parsedCdataEntityJs = new DOMParser().parseFromString(
      bundledCdataEntityJs.html,
      'text/html',
    );
    expect(parsedCdataEntityJs.querySelector('svg > script')?.textContent).toContain(
      '/* </script> */ import "data:text/javascript;base64,',
    );

    // Foreign `<style>` containing child SVG markup (`<desc>`, nested `<style>`) preserves child
    // elements verbatim and still skips commented-out URLs in active segments.
    const svgStyleWithDesc =
      '<svg><style><!-- .y{background:url(./logo.svg)} -->.x{background:url(./logo.svg)}<desc id="source">Origin</desc></style></svg>';
    const bundledStyleWithDesc = await bundleHtmlSiteForPreview({
      html: svgStyleWithDesc,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledStyleWithDesc.bundledCount).toBe(1);
    expect(bundledStyleWithDesc.html).toContain('data:image/svg+xml;base64,');
    expect(bundledStyleWithDesc.html).toContain('<desc id="source">Origin</desc>');
    expect(bundledStyleWithDesc.html).not.toContain('.y{background:url(');

    const nestedForeignStyle = '<svg><style><style>.a{fill:red}</style></style><path/></svg>';
    expect(hasHtmlLocalAssetRefs(nestedForeignStyle, '/workspace/site')).toBe(false);
    const bundledNestedForeignStyle = await bundleHtmlSiteForPreview({
      html: nestedForeignStyle,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledNestedForeignStyle.html).toBe(nestedForeignStyle);

    // Foreign `<style>` and `<script>` preserve CSS/JS lexer state (strings and block comments)
    // across interspersed SVG child elements while keeping those child elements in the output.
    const cssStringAcrossChild =
      '<svg><style>.a::before{content:"<g/>";background:url(./logo.svg)}</style></svg>';
    expect(hasHtmlLocalAssetRefs(cssStringAcrossChild, '/workspace/site')).toBe(true);
    const bundledCssAcrossChild = await bundleHtmlSiteForPreview({
      html: cssStringAcrossChild,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledCssAcrossChild.bundledCount).toBe(1);
    expect(bundledCssAcrossChild.html).toContain('<g/>');
    expect(bundledCssAcrossChild.html).toContain('data:image/svg+xml;base64,');

    const cssCommentAcrossChild = '<svg><style>/* <g/> url(./logo.svg) */</style></svg>';
    expect(hasHtmlLocalAssetRefs(cssCommentAcrossChild, '/workspace/site')).toBe(false);

    const jsAcrossChild =
      '<svg><script type="module">const s = "<g/>"; import("./a&amp;amp;b.js");</script></svg>';
    fetchedPaths.length = 0;
    const bundledJsAcrossChild = await bundleHtmlSiteForPreview({
      html: jsAcrossChild,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: entityFetcher,
    });
    expect(bundledJsAcrossChild.bundledCount).toBe(1);
    expect(fetchedPaths).toEqual(['a&amp;b.js']);
    expect(bundledJsAcrossChild.html).toContain('<g/>');
    expect(bundledJsAcrossChild.html).toContain('data:text/javascript;base64,');

    // Simple foreign `<style>` with `@import` must still escape `<` / `&` introduced by the
    // inlined CSS so re-parsing never breaks out of the `<svg>`.
    const importBreakoutFetcher: SiteFileFetcher = async ({ relPath }) => {
      if (relPath === 'a.css') {
        return new TextEncoder().encode('.x::after{content:"<b>"}');
      }
      return null;
    };
    const svgImportStyle = '<svg><style>@import "a.css";</style><circle/></svg>';
    const bundledSvgImport = await bundleHtmlSiteForPreview({
      html: svgImportStyle,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: importBreakoutFetcher,
    });
    expect(bundledSvgImport.bundledCount).toBe(1);
    const parsedSvgImport = new DOMParser().parseFromString(bundledSvgImport.html, 'text/html');
    expect(parsedSvgImport.querySelector('b')).toBeNull();
    expect(parsedSvgImport.querySelector('svg > circle')).not.toBeNull();
    expect(parsedSvgImport.querySelector('svg > style')?.textContent).toContain(
      '.x::after{content:"<b>"}',
    );

    // A trailing HTML bogus comment `<![CDATA[...]]>` must not invalidate an earlier SVG CDATA
    // span cached during the discovery pass when the rewrite pass runs.
    const svgCdataThenBogusCdata =
      '<svg><text><![CDATA[<img src="./logo.svg">]]></text></svg><![CDATA[xyz]]><img src="./logo.svg">';
    const bundledMixedCdata = await bundleHtmlSiteForPreview({
      html: svgCdataThenBogusCdata,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledMixedCdata.bundledCount).toBe(1);
    expect(bundledMixedCdata.html).toContain('<text><![CDATA[<img src="./logo.svg">]]></text>');
    expect(bundledMixedCdata.html).toContain('xyz]]><img src="data:image/svg+xml;base64,');

    // Large SVG drawing with a leading CDATA `<style>` and trailing paths pauses
    // protected-span parsing immediately after `</style>` instead of parsing the SVG tail.
    const largeSvgWithCdataStyle =
      '<svg><style><![CDATA[.a {fill: red}]]></style><image href="a.png"/>' +
      '<path d="M0 0"/>'.repeat(100_000) +
      '</svg>';
    resetLastHtmlParseStatsForTest();
    expect(hasHtmlLocalAssetRefs(largeSvgWithCdataStyle, '/workspace/site')).toBe(true);
    expect(getLastHtmlParseStatsForTest().protectedCharsConsumed).toBeLessThan(128);

    // Direct SVG CDATA ahead of a 4 MB inlined image stops at `<![CDATA[` without tokenizing the image.
    const directSvgCdataImg = `<svg><![CDATA[foo]]><image href="data:image/png;base64,${'A'.repeat(4_000_000)}"/></svg>`;
    resetLastHtmlParseStatsForTest();
    expect(hasHtmlLocalAssetRefs(directSvgCdataImg, '/workspace/site')).toBe(false);
    expect(getLastHtmlParseStatsForTest().protectedCharsConsumed).toBeLessThan(64);

    // Leading SVG CDATA `<style>` ahead of a local image, a 60k-row table, and a second
    // SVG CDATA `<style>` short-circuits right after the first `</style>` without parsing the table.
    const twoSvgCdataAroundTable =
      '<svg><style><![CDATA[.a {fill: red}]]></style></svg>' +
      '<img src="a.png">' +
      bigTable +
      '<svg><style><![CDATA[.b {fill: blue}]]></style></svg>';
    resetLastHtmlParseStatsForTest();
    expect(hasHtmlLocalAssetRefs(twoSvgCdataAroundTable, '/workspace/site')).toBe(true);
    expect(getLastHtmlParseStatsForTest().protectedCharsConsumed).toBeLessThan(128);

    // Self-closing SVG `<script/>` before CDATA containing `</script>` still discovers and bundles trailing assets.
    const selfClosingSvgScript =
      '<svg><script href="lib.js"/><text><![CDATA[</script>]]></text></svg><img src="./logo.svg">';
    expect(hasHtmlLocalAssetRefs(selfClosingSvgScript, '/workspace/site')).toBe(true);
    const bundledSelfClosing = await bundleHtmlSiteForPreview({
      html: selfClosingSvgScript,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledSelfClosing.bundledCount).toBe(1);
    expect(bundledSelfClosing.html).toContain('</svg><img src="data:image/svg+xml;base64,');

    // Repeated self-closing SVG `<script/>` and implicitly closed SVG `<script>` elements parse once.
    const manySelfClosingSvgScripts = `<svg>${'<script/>'.repeat(8_000)}<text><![CDATA[ok]]></text></svg>`;
    expect(hasHtmlLocalAssetRefs(manySelfClosingSvgScripts, '/workspace/site')).toBe(false);

    const manyImplicitSvgScripts = '<svg><script><![CDATA[let x=1;]]></svg>'.repeat(8_000);
    expect(hasHtmlLocalAssetRefs(manyImplicitSvgScripts, '/workspace/site')).toBe(false);

    // Implicitly closed foreign scripts ahead of a distant explicit `</script>` do not rescan overlapping bodies.
    const overlappingForeignScripts = `${'<svg><script></svg>'.repeat(8_000)}<script></script>`;
    expect(hasHtmlLocalAssetRefs(overlappingForeignScripts, '/workspace/site')).toBe(false);

    // Deeply nested foreign `<style>` elements traverse iteratively without call-stack overflow
    // and still discover and rewrite nested assets.
    const deepNestedForeignStyle =
      `<svg>${'<style>'.repeat(4_000)}<image href="./logo.svg"/>${'</style>'.repeat(4_000)}</svg>`;
    expect(hasHtmlLocalAssetRefs(deepNestedForeignStyle, '/workspace/site')).toBe(true);
    const bundledDeepNested = await bundleHtmlSiteForPreview({
      html: deepNestedForeignStyle,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledDeepNested.bundledCount).toBe(1);
    expect(bundledDeepNested.html).toContain('<image href="data:image/svg+xml;base64,');

    const deepNestedCssForeignStyle =
      `<svg>${'<style>.a{background:url(./logo.svg)}'.repeat(1_500)}${'</style>'.repeat(1_500)}</svg>`;
    const bundledDeepNestedCss = await bundleHtmlSiteForPreview({
      html: deepNestedCssForeignStyle,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledDeepNestedCss.bundledCount).toBe(1);
    expect(bundledDeepNestedCss.html).toContain('data:image/svg+xml;base64,');

    // Malformed `<annotation-xml =="x>y">` must not stall attribute parsing, and `<mglyph>` /
    // `<malignmark>` inside MathML text integration points must still protect foreign CDATA.
    const malformedMathMlPreview =
      '<math><annotation-xml =="x>y"></annotation-xml></math><img src="./logo.svg">';
    expect(hasHtmlLocalAssetRefs(malformedMathMlPreview, '/workspace/site')).toBe(true);

    const mathMglyphCdata =
      '<math><mi><mglyph><![CDATA[<!-- example > <img src="./logo.svg"> -->]]></mglyph></mi></math>';
    expect(hasHtmlLocalAssetRefs(mathMglyphCdata, '/workspace/site')).toBe(false);
    const bundledMathMglyph = await bundleHtmlSiteForPreview({
      html: `${mathMglyphCdata}<img src="./logo.svg">`,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledMathMglyph.bundledCount).toBe(1);
    expect(bundledMathMglyph.html).toContain(mathMglyphCdata);
    expect(bundledMathMglyph.html).toContain('</math><img src="data:image/svg+xml;base64,');

    // Truncated opaque-text close tags (`</iframe ` with no `>`) stay linear O(n).
    const truncatedIframeClose = `<iframe>${'</iframe '.repeat(8_000)}`;
    expect(hasHtmlLocalAssetRefs(truncatedIframeClose, '/workspace/site')).toBe(false);

    // Unclosed `<title>` inside `<svg><style><desc>` triggers parse5 `onEof` re-entry
    // and must still discover and inline assets from the outer foreign `<style>`.
    const unclosedDescTitle = '<svg><style>p{background:url(./logo.svg)}<desc><title>foo';
    expect(hasHtmlLocalAssetRefs(unclosedDescTitle, '/workspace/site')).toBe(true);
    const bundledUnclosedDescTitle = await bundleHtmlSiteForPreview({
      html: unclosedDescTitle,
      baseDir: '/workspace/site',
      executorId: 'dev-1',
      signal: new AbortController().signal,
      fetchFile: fetcher,
    });
    expect(bundledUnclosedDescTitle.bundledCount).toBe(1);
    expect(bundledUnclosedDescTitle.html).toContain('background:url("data:image/svg+xml;base64,');
  });
});

// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';
import { FilePreviewPane } from './components/FilePreviewPane';
import { resolveFilePreviewTarget, type FilePreviewTarget } from './filePreview';
import { captureHtmlParseStatsForTest } from './htmlHeadInsert';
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

function bundleSite(
  html: string,
  fetchFile: SiteFileFetcher,
  overrides?: Partial<Parameters<typeof bundleHtmlSiteForPreview>[0]>,
) {
  return bundleHtmlSiteForPreview({
    html,
    baseDir: '/workspace/site',
    executorId: 'dev-1',
    signal: new AbortController().signal,
    fetchFile,
    ...overrides,
  });
}

describe('htmlSitePreview — detection, path resolution, and core bundling', () => {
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

    const result = await bundleSite(html, fetcher);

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

  it('rewrites dynamic import() inside classic scripts, rejects cyclic ES modules, and tolerates missing optional dynamic imports', async () => {
    const { fetcher: classicFetcher } = makeMemoryFetcher({
      'app.js': "window.loadFeature = () => import('./feature.js');",
      'feature.js': 'export const answer = 42;',
    });
    const result = await bundleSite(
      '<!doctype html><html><head><script src="./app.js"></script></head><body></body></html>',
      classicFetcher,
      { baseDir: '/workspace/classic-site' },
    );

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

    const { fetcher: cyclicFetcher } = makeMemoryFetcher({
      'a.js': "import { b } from './b.js'; export const a = () => b();",
      'b.js': "import { a } from './a.js'; export const b = () => a();",
    });
    const cyclic = await bundleSite(
      '<!doctype html><html><head><script type="module" src="./a.js"></script></head><body></body></html>',
      cyclicFetcher,
      { baseDir: '/workspace/cycle' },
    );
    expect(cyclic.bundledCount).toBe(0);
    expect(cyclic.skippedCount).toBe(2);

    const { fetcher: optFetcher } = makeMemoryFetcher({
      'chart.js': "window.renderChart = () => 1; window.exportCsv = () => import('./optional-export.js');",
    });
    const optionalDynamic = await bundleSite(
      '<!doctype html><html><head><script src="./chart.js"></script></head><body></body></html>',
      optFetcher,
      { baseDir: '/workspace/opt-dynamic' },
    );
    expect(optionalDynamic.bundledCount).toBe(1);
    expect(optionalDynamic.failedCount).toBe(1);
    expect(optionalDynamic.html).toContain('data:text/javascript;base64,');
  });

  it('parses CSS @import modifiers, strips nested @charset, skips comments after @import, and preserves <link> attributes', async () => {
    const { fetcher: cssFetcher } = makeMemoryFetcher({
      'anon.css': '@charset "utf-8";\n.anon { color: red; }',
      'tokens.css': ':root { --x: 1; }',
      'grid.css': '.grid { display: grid; }',
      'fallback.css': '.fb { display: block; }',
      'combo.css': '.combo { gap: 8px; }',
      'dark.css': 'body { background: #111; }',
    });
    const styleImportHtml = [
      '<!doctype html><html><head><style>',
      '@import /* lead */ "./anon.css" layer;',
      '@import "./tokens.css" layer(tokens);',
      '@import "./grid.css" supports(display: grid);',
      '@import "./fallback.css" supports(not (display: grid));',
      '@import "./combo.css" layer(theme) supports(display: grid) screen;',
      '@import "./unterminated.css" .keep { color: blue; }',
      '</style>',
      '<link rel="stylesheet" id="theme" disabled media="screen" data-mode="dark" href="./dark.css">',
      '</head><body></body></html>',
    ].join('\n');

    const bundled = await bundleSite(styleImportHtml, cssFetcher, {
      baseDir: '/workspace/css-mods',
    });

    expect(bundled.bundledCount).toBe(6);
    expect(bundled.failedCount).toBe(0);
    expect(bundled.html).toContain('@layer {\n.anon { color: red; }\n}');
    expect(bundled.html).not.toContain('@charset');
    expect(bundled.html).toContain('@layer tokens {\n:root { --x: 1; }\n}');
    expect(bundled.html).toContain('@supports (display: grid) {\n.grid { display: grid; }\n}');
    expect(bundled.html).toContain(
      '@supports not (display: grid) {\n.fb { display: block; }\n}',
    );
    expect(bundled.html).toContain(
      '@layer theme {\n@supports (display: grid) {\n@media screen {\n.combo { gap: 8px; }\n}\n}\n}',
    );
    expect(bundled.html).toContain('.keep { color: blue; }');

    // Semicolon-free `@import url(...)` terminated by EOF inside `<style>` is detected and inlined.
    const eofImportHtml = '<style>@import url(./tokens.css)</style>';
    expect(hasHtmlLocalAssetRefs(eofImportHtml, '/workspace/css-mods')).toBe(true);
    const eofImportBundled = await bundleSite(eofImportHtml, cssFetcher, {
      baseDir: '/workspace/css-mods',
    });
    expect(eofImportBundled.bundledCount).toBe(1);
    expect(eofImportBundled.html).toBe('<style>:root { --x: 1; }</style>');

    // Escaped parentheses and CSS hex escapes inside unquoted CSS `url(...)` decode accurately,
    // HTML entities are not re-decoded after CSS escape decoding, and decoded fragments containing
    // quotes/backslashes stay escaped in serialized CSS strings.
    const { fetcher: parenFetcher } = makeMemoryFetcher({
      'photo(1).png': new Uint8Array([137, 80, 78, 71]),
      'image1.png': new Uint8Array([1, 2, 3]),
      'image31.png': new Uint8Array([9, 9, 9]),
      'a&amp;b.png': new Uint8Array([4, 5, 6]),
      'a&b.png': new Uint8Array([7, 8, 9]),
      'icon.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    });
    const parenUrlHtml = String.raw`<style>.hero{background:url(photo\(1\).png)}.hex{background:url(image\31.png)}.hex-ws{background:url(image\31 .png)}.ent{background:url(a\26 amp;b.png)}.frag{background:url(icon.svg#part\22 name\\a);color:red}</style>`;
    expect(hasHtmlLocalAssetRefs(parenUrlHtml, '/workspace/css-mods')).toBe(true);
    const parenBundled = await bundleSite(parenUrlHtml, parenFetcher, {
      baseDir: '/workspace/css-mods',
    });
    expect(parenBundled.bundledCount).toBe(4);
    expect(parenBundled.html).toContain('url("data:image/png;base64,iVBORw==")');
    expect(parenBundled.html).toContain('.hex{background:url("data:image/png;base64,AQID")}');
    expect(parenBundled.html).toContain('.hex-ws{background:url("data:image/png;base64,AQID")}');
    expect(parenBundled.html).toContain('.ent{background:url("data:image/png;base64,BAUG")}');
    expect(parenBundled.html).not.toContain('CQkJ');
    expect(parenBundled.html).not.toContain('BwgJ');
    expect(parenBundled.html).toContain(
      String.raw`#part\"name\\a");color:red`,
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
  });

  it('classifies gone/oversize/transient fetch errors and deduplicates 150k repeated CSS URLs linearly', async () => {
    const html = [
      '<!doctype html><html><head>',
      '<link rel="stylesheet" href="./a.css">',
      '<link rel="stylesheet" href="./b.css">',
      '<link rel="stylesheet" href="./c.css">',
      '<link rel="stylesheet" href="./d.css">',
      '</head><body></body></html>',
    ].join('');

    const classified = await bundleSite(
      html,
      async ({ relPath }) => {
        if (relPath === 'a.css') return encoder.encode('body{color:green}');
        if (relPath === 'b.css') throw new Error('[MEDIA_SOURCE_MISSING] gone');
        if (relPath === 'c.css') throw new Error('TOO_LARGE');
        throw new Error('DEVICE_LINK_TIMEOUT');
      },
      { baseDir: '/workspace/error-kinds' },
    );
    expect(classified.bundledCount).toBe(1);
    expect(classified.skippedCount).toBe(1);
    expect(classified.failedCount).toBe(2);
    expect(classified.transientFailedCount).toBe(1);

    const manyCssUrls = `<style>${'.a{background:url(./dot.png)}'.repeat(150_000)}</style>`;
    expect(hasHtmlLocalAssetRefs(manyCssUrls, '/workspace/many')).toBe(true);
    const manyBundled = await bundleSite(
      manyCssUrls,
      async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      { baseDir: '/workspace/many' },
    );
    expect(manyBundled.bundledCount).toBe(1);
    expect(manyBundled.failedCount).toBe(0);
  });
});

describe('htmlSitePreview — budgets and concurrency caps', () => {
  it('enforces maxFiles, maxTotalBytes, and maxOutputChars caps with missing fetches', async () => {
    const imgTags = Array.from(
      { length: HTML_SITE_MAX_FILES + 5 },
      (_, i) => `<img src="./img-${i}.png">`,
    ).join('');
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < HTML_SITE_MAX_FILES + 5; i += 1) {
      if (i !== 2) files[`img-${i}.png`] = new Uint8Array([1, 2, 3, 4]);
    }
    const { fetcher } = makeMemoryFetcher(files);
    const capped = await bundleSite(`<html><body>${imgTags}</body></html>`, fetcher);
    expect(capped.bundledCount).toBe(HTML_SITE_MAX_FILES - 1);
    expect(capped.failedCount).toBe(1);
    expect(capped.skippedCount).toBe(5);

    const { fetcher: bigFetcher } = makeMemoryFetcher({
      'a.png': new Uint8Array(600),
      'b.png': new Uint8Array(600),
    });
    const budgetCapped = await bundleSite('<img src="./a.png"><img src="./b.png">', bigFetcher, {
      maxTotalBytes: 800,
    });
    expect(budgetCapped.bundledCount).toBe(1);
    expect(budgetCapped.failedCount + budgetCapped.skippedCount).toBe(1);

    const repeatedHtml = Array.from({ length: 40 }, () => '<img src="./big.png">').join('');
    const { fetcher: repeatFetcher } = makeMemoryFetcher({ 'big.png': new Uint8Array(600) });
    const outputCapped = await bundleSite(repeatedHtml, repeatFetcher, { maxOutputChars: 4_000 });
    expect(outputCapped.html.length).toBeLessThanOrEqual(4_000);
    expect(outputCapped.bundledCount).toBe(1);

    const distinctImgs = Object.fromEntries(
      Array.from({ length: 8 }, (_, idx) => [`img-${idx}.png`, new Uint8Array(600)]),
    );
    const { fetcher: distinctFetcher } = makeMemoryFetcher(distinctImgs);
    const distinctCapped = await bundleSite(
      Object.keys(distinctImgs)
        .map((name) => `<img src="./${name}">`)
        .join(''),
      distinctFetcher,
      { maxOutputChars: 3_500 },
    );
    expect(distinctCapped.html.length).toBeLessThanOrEqual(3_500);
    expect(distinctCapped.bundledCount).toBeGreaterThan(0);
    expect(distinctCapped.skippedCount).toBeGreaterThan(0);
    expect(distinctCapped.bundledCount + distinctCapped.skippedCount).toBe(8);
  });

  it('reserves byte budget across concurrent fetches without starving small files', async () => {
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

    const bigPromise = bundleSite(
      html,
      async ({ relPath, maxBytes }) => {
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
      { baseDir: '/workspace/budget-concurrency', maxFileBytes: 200, maxTotalBytes: 400 },
    );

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

    const smallResult = await bundleSite(
      html,
      async ({ relPath }) => encoder.encode(`.${relPath.replace('.', '-')}{color:red}`),
      { baseDir: '/workspace/budget-small', maxFileBytes: 200, maxTotalBytes: 400 },
    );
    expect(smallResult.bundledCount).toBe(4);
    expect(smallResult.skippedCount).toBe(0);
    expect(smallResult.failedCount).toBe(0);
    expect(smallResult.transientFailedCount).toBe(0);
  });

  it('enforces exact serialized maxOutputChars across scripts, attribute escaping, UTF-8 CSS, and shrinking imports', async () => {
    const budgetRejected = await bundleSite(
      '<!doctype html><html><head><script src="./big.js"></script><script src="./big.js"></script></head><body></body></html>',
      async () => encoder.encode(`console.log("${'a'.repeat(500)}");`),
      { baseDir: '/workspace/budget-site', maxOutputChars: 180 },
    );
    expect(budgetRejected.bundledCount).toBe(0);
    expect(budgetRejected.skippedCount).toBe(1);
    expect(budgetRejected.failedCount).toBe(0);

    const mediaBudget = await bundleSite(
      '<link rel="stylesheet" media="print" href="./a.css">',
      async () => encoder.encode(`body{color:${'a'.repeat(70)};}`),
      { baseDir: '/workspace/media-cap', maxOutputChars: 100 },
    );
    expect(mediaBudget.html.length).toBeLessThanOrEqual(100);
    expect(mediaBudget.bundledCount).toBe(0);
    expect(mediaBudget.skippedCount).toBe(1);

    // Untouched single-quoted attributes stay verbatim without `&quot;` expansion bloat, while
    // quotes inside a rewritten single-quoted attribute are counted against `maxOutputChars`.
    const untouchedQuotedTag = `<img data-json='${'"'.repeat(40)}' src="./dot.png">`;
    const untouchedBudget = untouchedQuotedTag.length + 120;
    const untouchedResult = await bundleSite(
      untouchedQuotedTag,
      async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      { baseDir: '/workspace/quoted-budget', maxOutputChars: untouchedBudget },
    );
    expect(untouchedResult.html.length).toBeLessThanOrEqual(untouchedBudget);
    expect(untouchedResult.bundledCount).toBe(1);
    expect(untouchedResult.html).toContain(`data-json='${'"'.repeat(40)}'`);
    expect(untouchedResult.html).toContain('src="data:image/png;base64,');

    const modifiedQuotedTag = `<div style='content:${'"x"'.repeat(20)};background:url(./dot.png)'></div>`;
    const modifiedBudget = modifiedQuotedTag.length + 120;
    const modifiedResult = await bundleSite(
      modifiedQuotedTag,
      async () => new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
      { baseDir: '/workspace/quoted-budget-overflow', maxOutputChars: modifiedBudget },
    );
    expect(modifiedResult.html.length).toBeLessThanOrEqual(modifiedBudget);
    expect(modifiedResult.bundledCount).toBe(0);
    expect(modifiedResult.skippedCount).toBe(1);

    const fetchOversize = vi.fn(async () => encoder.encode('body{}'));
    const oversizeResult = await bundleSite(
      `<link rel="stylesheet" href="./a.css">${'x'.repeat(200)}`,
      fetchOversize,
      { baseDir: '/workspace/oversize', maxOutputChars: 100 },
    );
    expect(oversizeResult.oversize).toBe(true);
    expect(oversizeResult.html).toBe('');
    expect(fetchOversize).not.toHaveBeenCalled();

    const stylesheetBudgetResult = await bundleSite(
      '<link rel="stylesheet" href="./a.css">',
      async ({ relPath }) => {
        if (relPath === 'a.css') return encoder.encode('body{color:red;background:url(./dot.png)}');
        if (relPath === 'dot.png') return new Uint8Array(45);
        return null;
      },
      { baseDir: '/workspace/css-overhead', maxOutputChars: 180 },
    );
    expect(stylesheetBudgetResult.html.length).toBeLessThanOrEqual(180);
    expect(stylesheetBudgetResult.bundledCount).toBe(1);
    expect(stylesheetBudgetResult.skippedCount).toBe(1);
    expect(stylesheetBudgetResult.html).toContain('href="data:text/css;base64,');

    const unicodeBaseCss = '@import "./u.css";body{color:red}';
    const unicodeImportCss = '.u::after{content:"你好世界测试多字节"}';
    const unicodeShellLen = '<link rel="stylesheet" href="data:text/css;base64,">'.length;
    const unicodeUtf16Len = unicodeBaseCss.length - '@import "./u.css";'.length + unicodeImportCss.length;
    const unicodeCap = unicodeShellLen + Math.ceil(unicodeUtf16Len / 3) * 4;
    const unicodeResult = await bundleSite(
      '<link rel="stylesheet" href="./base.css">',
      async ({ relPath }) => {
        if (relPath === 'base.css') return encoder.encode(unicodeBaseCss);
        if (relPath === 'u.css') return encoder.encode(unicodeImportCss);
        return null;
      },
      { baseDir: '/workspace/css-utf8-fallback', maxOutputChars: unicodeCap },
    );
    expect(unicodeResult.html.length).toBeLessThanOrEqual(unicodeCap);
    expect(unicodeResult.bundledCount).toBe(1);
    expect(unicodeResult.html).toContain('href="data:text/css;base64,');

    const repeatedImgHtml = '<img src="./big.png">'.repeat(500);
    const bigPng = new Uint8Array(64 * 1024);
    const repeatedResult = await bundleSite(
      repeatedImgHtml,
      async ({ relPath }) => (relPath === 'big.png' ? bigPng : null),
      { baseDir: '/workspace/repeated-oversize', maxOutputChars: repeatedImgHtml.length + 1024 },
    );
    expect(repeatedResult.html).toBe(repeatedImgHtml);
    expect(repeatedResult.bundledCount).toBe(0);
    expect(repeatedResult.skippedCount).toBe(1);

    const shrinkingResult = await bundleSite(
      '<link rel="stylesheet" href="./a.css">',
      async ({ relPath }) => {
        if (relPath === 'a.css') return encoder.encode('@import "./reset.css";body{color:red}');
        if (relPath === 'reset.css') return encoder.encode('a{color:red}');
        return null;
      },
      { baseDir: '/workspace/css-shrinking', maxOutputChars: 94 },
    );
    expect(shrinkingResult.html.length).toBeLessThanOrEqual(94);
    expect(shrinkingResult.bundledCount).toBe(2);
    const shrinkHref = /href="data:text\/css;base64,([A-Za-z0-9+/=]+)"/.exec(shrinkingResult.html);
    expect(shrinkHref).not.toBeNull();
    expect(Buffer.from(shrinkHref![1]!, 'base64').toString('utf8')).toBe(
      'a{color:red}body{color:red}',
    );

    const utf8ShrinkCap = '<link rel="stylesheet" href="data:text/css;base64,">'.length + 28;
    const utf8ShrinkResult = await bundleSite(
      '<link rel="stylesheet" href="./a.css">',
      async ({ relPath }) => {
        if (relPath === 'a.css') return encoder.encode('@import "./中文.css";');
        if (relPath === '中文.css') return encoder.encode('a { color: green; }');
        return null;
      },
      { baseDir: '/workspace/css-utf8-shrink', maxOutputChars: utf8ShrinkCap },
    );
    expect(utf8ShrinkResult.html.length).toBeLessThanOrEqual(utf8ShrinkCap);
    expect(utf8ShrinkResult.bundledCount).toBe(2);
    const utf8ShrinkHref = /href="data:text\/css;base64,([A-Za-z0-9+/=]+)"/.exec(
      utf8ShrinkResult.html,
    );
    expect(utf8ShrinkHref).not.toBeNull();
    expect(Buffer.from(utf8ShrinkHref![1]!, 'base64').toString('utf8')).toBe('a { color: green; }');

    const repeatedCssHtml = '<link rel="stylesheet" href="./huge.css">'.repeat(500);
    const hugeCss = encoder.encode(`@import "./dep.css";${'a{color:red}'.repeat(2000)}`);
    const depCss = encoder.encode('b{color:blue}'.repeat(500));
    const repeatedCssResult = await bundleSite(
      repeatedCssHtml,
      async ({ relPath }) => {
        if (relPath === 'huge.css') return hugeCss;
        if (relPath === 'dep.css') return depCss;
        return null;
      },
      { baseDir: '/workspace/repeated-oversize-css', maxOutputChars: repeatedCssHtml.length + 128 },
    );
    expect(repeatedCssResult.html).toBe(repeatedCssHtml);
    expect(repeatedCssResult.bundledCount).toBe(0);
  });
});

describe('htmlSitePreview — HTML5 and foreign SVG/MathML edge cases', () => {
  const defaultAssets = () =>
    makeMemoryFetcher({
      'a.png': 'PNG',
      'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    }).fetcher;

  it('rewrites <textarea>/<title>/<img> attributes while preserving unrelated named entities and exact bundledCount', async () => {
    const svgScript = '<svg><script><![CDATA[const prefix = "<!--<script>";]]></script></svg>';
    const html = [
      '<!doctype html>',
      "<html data-owner=Bob's><head>",
      "<link data-owner=O'Brien rel=\"stylesheet\" href=\"./site.css\">",
      '</head><body>',
      svgScript,
      "<img data-owner=Bob's alt=\"Wait&hellip;\" src=\"./logo.svg\"><p>It's ok</p>",
      '</body></html>',
    ].join('');

    expect(hasHtmlLocalAssetRefs(html, '/workspace/site')).toBe(true);
    const { fetcher: siteFetcher } = makeMemoryFetcher({
      'site.css': 'body{color:red}',
      'logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
    });
    const bundled = await bundleSite(html, siteFetcher);
    expect(bundled.bundledCount).toBe(2);
    expect(bundled.html).toContain(svgScript);
    expect(bundled.html).toContain('href="data:text/css;base64,');
    expect(bundled.html).toContain('src="data:image/svg+xml;base64,');
    expect(bundled.html).toContain('alt="Wait&hellip;"');
    expect(bundled.html).not.toContain('alt="Wait&amp;hellip;"');
    expect(bundled.html).not.toContain('./site.css');
    expect(bundled.html).not.toContain('./logo.svg');

    // `<textarea>` and `<title>` rewrite inline `style="url(...)"`, preserve named entities on
    // untouched attributes verbatim, and keep RCDATA bodies verbatim.
    const textareaHtml =
      '<textarea placeholder="Type&hellip;" style="background:url(./logo.svg)"><img src="./logo.svg"></textarea>';
    const bundledTextarea = await bundleSite(textareaHtml, defaultAssets());
    expect(bundledTextarea.bundledCount).toBe(1);
    expect(bundledTextarea.skippedCount).toBe(0);
    expect(bundledTextarea.html).toContain('placeholder="Type&hellip;"');
    expect(bundledTextarea.html).not.toContain('placeholder="Type&amp;hellip;"');
    expect(bundledTextarea.html).toContain('style="background:url(&quot;data:image/svg+xml;base64,');
    expect(bundledTextarea.html).toContain('><img src="./logo.svg"></textarea>');

    const titleHtml =
      '<title data-label="A&mdash;B" style="background:url(./logo.svg)"><img src="./logo.svg"></title>';
    const bundledTitle = await bundleSite(titleHtml, defaultAssets());
    expect(bundledTitle.bundledCount).toBe(1);
    expect(bundledTitle.skippedCount).toBe(0);
    expect(bundledTitle.html).toContain('data-label="A&mdash;B"');
    expect(bundledTitle.html).toContain('style="background:url(&quot;data:image/svg+xml;base64,');
    expect(bundledTitle.html).toContain('><img src="./logo.svg"></title>');

    // When `<textarea style>` exceeds `maxOutputChars`, the tag stays untouched and `bundledCount` stays 0.
    const cappedTextarea = await bundleSite(textareaHtml, defaultAssets(), {
      maxOutputChars: textareaHtml.length + 10,
    });
    expect(cappedTextarea.html).toBe(textareaHtml);
    expect(cappedTextarea.bundledCount).toBe(0);
    expect(cappedTextarea.skippedCount).toBe(1);
  });

  it('ignores apparent asset tags inside SVG CDATA, foreign comments, RAWTEXT containers, MathML XML, and double-escaped scripts', async () => {
    const fetcher = defaultAssets();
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
      '<svg></svg><noscript><textarea><img src="./logo.svg"></textarea></noscript>',
      '<svg></svg><xmp><textarea><img src="./logo.svg"></textarea></xmp>',
      '<svg></svg><noscript><title><img src="./logo.svg"></title></noscript>',
      '<svg><title><plaintext><img src="./logo.svg"></title></svg><img src="./logo.svg">',
      '<math><annotation-xml encoding="application/xml"><![CDATA[x > <img src="./logo.svg">]]></annotation-xml></math>',
    ];
    for (const sample of cases) {
      expect(hasHtmlLocalAssetRefs(sample, '/workspace/site'), sample).toBe(false);
      const bundled = await bundleSite(sample, fetcher);
      expect(bundled.bundledCount, sample).toBe(0);
      expect(bundled.html, sample).toBe(sample);
    }
  });

  it('discovers and bundles assets across self-closing, breakout, integration-point, MathML <mglyph>, and bogus-CDATA boundaries', async () => {
    const fetcher = defaultAssets();
    const samples = [
      '<svg><script><![CDATA[let x=1;]]><br></script></svg><img src="./logo.svg">',
      '<svg><script href="lib.js"/><text><![CDATA[</script>]]></text></svg><img src="./logo.svg">',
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
      '<math><annotation-xml =="x>y"></annotation-xml></math><img src="./logo.svg">',
    ];
    for (const sample of samples) {
      expect(hasHtmlLocalAssetRefs(sample, '/workspace/site'), sample).toBe(true);
      const bundledSample = await bundleSite(sample, fetcher);
      expect(bundledSample.bundledCount, sample).toBe(1);
      expect(bundledSample.html, sample).toContain('data:image/svg+xml;base64,');
    }

    const svgCdataThenBogusCdata =
      '<svg><text><![CDATA[<img src="./logo.svg">]]></text></svg><![CDATA[xyz]]><img src="./logo.svg">';
    const bundledMixedCdata = await bundleSite(svgCdataThenBogusCdata, fetcher);
    expect(bundledMixedCdata.bundledCount).toBe(1);
    expect(bundledMixedCdata.html).toContain('<text><![CDATA[<img src="./logo.svg">]]></text>');
    expect(bundledMixedCdata.html).toContain('xyz]]><img src="data:image/svg+xml;base64,');

    const mathMglyphCdata =
      '<math><mi><mglyph><![CDATA[<!-- example > <img src="./logo.svg"> -->]]></mglyph></mi></math>';
    expect(hasHtmlLocalAssetRefs(mathMglyphCdata, '/workspace/site')).toBe(false);
    const bundledMathMglyph = await bundleSite(`${mathMglyphCdata}<img src="./logo.svg">`, fetcher);
    expect(bundledMathMglyph.bundledCount).toBe(1);
    expect(bundledMathMglyph.html).toContain(mathMglyphCdata);
    expect(bundledMathMglyph.html).toContain('</math><img src="data:image/svg+xml;base64,');
  });

  it('decodes foreign <style>/<script> entities once and escapes < and & on comment-split breakouts and @import', async () => {
    const fetcher = defaultAssets();
    const splitBreakoutStyle =
      '<svg><style>.a:before{content:"<<!--x-->b>"}.b{background:url(./logo.svg)}</style></svg>';
    const bundledSplitBreakout = await bundleSite(splitBreakoutStyle, fetcher);
    expect(bundledSplitBreakout.bundledCount).toBe(1);
    const parsedSplitBreakout = new DOMParser().parseFromString(
      bundledSplitBreakout.html,
      'text/html',
    );
    expect(parsedSplitBreakout.querySelector('b')).toBeNull();
    expect(parsedSplitBreakout.querySelector('svg > style')?.textContent).toContain(
      '.a:before{content:"<b>"}.b{background:url("data:image/svg+xml;base64,',
    );

    const fetchedPaths: string[] = [];
    const entityFetcher: SiteFileFetcher = async ({ relPath }) => {
      fetchedPaths.push(relPath);
      if (relPath === 'a&amp;b.png') return new Uint8Array([1, 2, 3]);
      if (relPath === 'a&amp;b.js') return encoder.encode('export const ok = 1;');
      return null;
    };

    const bundledEntityCss = await bundleSite(
      '<svg><style><!-- note -->.x{background:url(a&amp;amp;b.png)}</style></svg>',
      entityFetcher,
    );
    expect(bundledEntityCss.bundledCount).toBe(1);
    expect(fetchedPaths).toEqual(['a&amp;b.png']);
    expect(bundledEntityCss.html).toContain('data:image/png;base64,');

    fetchedPaths.length = 0;
    const bundledEntityJs = await bundleSite(
      '<svg><script type="module"><!-- note -->import "./a&amp;amp;b.js";</script></svg>',
      entityFetcher,
    );
    expect(bundledEntityJs.bundledCount).toBe(1);
    expect(fetchedPaths).toEqual(['a&amp;b.js']);
    expect(bundledEntityJs.html).toContain('data:text/javascript;base64,');

    fetchedPaths.length = 0;
    const bundledCdataEntityCss = await bundleSite(
      '<svg><style><![CDATA[/* </style> */ .x{background:url(a&amp;b.png)}]]></style></svg>',
      entityFetcher,
    );
    expect(bundledCdataEntityCss.bundledCount).toBe(1);
    expect(fetchedPaths).toEqual(['a&amp;b.png']);
    expect(
      new DOMParser()
        .parseFromString(bundledCdataEntityCss.html, 'text/html')
        .querySelector('svg > style')?.textContent,
    ).toContain('/* </style> */ .x{background:url("data:image/png;base64,');

    fetchedPaths.length = 0;
    const bundledCdataEntityJs = await bundleSite(
      '<svg><script type="module"><![CDATA[/* </script> */ import "./a&amp;b.js";]]></script></svg>',
      entityFetcher,
    );
    expect(bundledCdataEntityJs.bundledCount).toBe(1);
    expect(fetchedPaths).toEqual(['a&amp;b.js']);
    expect(
      new DOMParser()
        .parseFromString(bundledCdataEntityJs.html, 'text/html')
        .querySelector('svg > script')?.textContent,
    ).toContain('/* </script> */ import "data:text/javascript;base64,');

    const importBreakoutFetcher: SiteFileFetcher = async ({ relPath }) =>
      relPath === 'a.css' ? encoder.encode('.x::after{content:"<b>"}') : null;
    const bundledSvgImport = await bundleSite(
      '<svg><style>@import "a.css";</style><circle/></svg>',
      importBreakoutFetcher,
    );
    expect(bundledSvgImport.bundledCount).toBe(1);
    const parsedSvgImport = new DOMParser().parseFromString(bundledSvgImport.html, 'text/html');
    expect(parsedSvgImport.querySelector('b')).toBeNull();
    expect(parsedSvgImport.querySelector('svg > circle')).not.toBeNull();
    expect(parsedSvgImport.querySelector('svg > style')?.textContent).toContain(
      '.x::after{content:"<b>"}',
    );
  });

  it('preserves child SVG markup, CSS/JS lexer state, and EOF-unwound segments in mixed foreign <style>/<script>', async () => {
    const fetcher = defaultAssets();
    const bundledStyleWithDesc = await bundleSite(
      '<svg><style><!-- .y{background:url(./logo.svg)} -->.x{background:url(./logo.svg)}<desc id="source">Origin</desc></style></svg>',
      fetcher,
    );
    expect(bundledStyleWithDesc.bundledCount).toBe(1);
    expect(bundledStyleWithDesc.html).toContain('data:image/svg+xml;base64,');
    expect(bundledStyleWithDesc.html).toContain('<desc id="source">Origin</desc>');
    expect(bundledStyleWithDesc.html).not.toContain('.y{background:url(');

    const nestedForeignStyle = '<svg><style><style>.a{fill:red}</style></style><path/></svg>';
    expect(hasHtmlLocalAssetRefs(nestedForeignStyle, '/workspace/site')).toBe(false);
    expect((await bundleSite(nestedForeignStyle, fetcher)).html).toBe(nestedForeignStyle);

    const cssStringAcrossChild =
      '<svg><style>.a::before{content:"<g/>";background:url(./logo.svg)}</style></svg>';
    expect(hasHtmlLocalAssetRefs(cssStringAcrossChild, '/workspace/site')).toBe(true);
    const bundledCssAcrossChild = await bundleSite(cssStringAcrossChild, fetcher);
    expect(bundledCssAcrossChild.bundledCount).toBe(1);
    expect(bundledCssAcrossChild.html).toContain('<g/>');
    expect(bundledCssAcrossChild.html).toContain('data:image/svg+xml;base64,');

    expect(
      hasHtmlLocalAssetRefs('<svg><style>/* <g/> url(./logo.svg) */</style></svg>', '/workspace/site'),
    ).toBe(false);

    const fetchedPaths: string[] = [];
    const entityFetcher: SiteFileFetcher = async ({ relPath }) => {
      fetchedPaths.push(relPath);
      return relPath === 'a&amp;b.js' ? encoder.encode('export const ok = 1;') : null;
    };
    const bundledJsAcrossChild = await bundleSite(
      '<svg><script type="module">const s = "<g/>"; import("./a&amp;amp;b.js");</script></svg>',
      entityFetcher,
    );
    expect(bundledJsAcrossChild.bundledCount).toBe(1);
    expect(fetchedPaths).toEqual(['a&amp;b.js']);
    expect(bundledJsAcrossChild.html).toContain('<g/>');
    expect(bundledJsAcrossChild.html).toContain('data:text/javascript;base64,');

    const unclosedDescTitle = '<svg><style>p{background:url(./logo.svg)}<desc><title>foo';
    expect(hasHtmlLocalAssetRefs(unclosedDescTitle, '/workspace/site')).toBe(true);
    const bundledUnclosedDescTitle = await bundleSite(unclosedDescTitle, fetcher);
    expect(bundledUnclosedDescTitle.bundledCount).toBe(1);
    expect(bundledUnclosedDescTitle.html).toContain('background:url("data:image/svg+xml;base64,');
  });

  it('handles deeply nested foreign <style>, repeated foreign scripts, and truncated opaque-text close tags without stack overflow', async () => {
    const fetcher = defaultAssets();
    expect(
      hasHtmlLocalAssetRefs(`<svg>${'<script/>'.repeat(8_000)}<text><![CDATA[ok]]></text></svg>`, '/workspace/site'),
    ).toBe(false);
    expect(
      hasHtmlLocalAssetRefs('<svg><script><![CDATA[let x=1;]]></svg>'.repeat(8_000), '/workspace/site'),
    ).toBe(false);
    expect(
      hasHtmlLocalAssetRefs(`${'<svg><script></svg>'.repeat(8_000)}<script></script>`, '/workspace/site'),
    ).toBe(false);
    expect(hasHtmlLocalAssetRefs(`<iframe>${'</iframe '.repeat(8_000)}`, '/workspace/site')).toBe(
      false,
    );

    const deepNestedForeignStyle =
      `<svg>${'<style>'.repeat(4_000)}<image href="./logo.svg"/>${'</style>'.repeat(4_000)}</svg>`;
    expect(hasHtmlLocalAssetRefs(deepNestedForeignStyle, '/workspace/site')).toBe(true);
    const bundledDeepNested = await bundleSite(deepNestedForeignStyle, fetcher);
    expect(bundledDeepNested.bundledCount).toBe(1);
    expect(bundledDeepNested.html).toContain('<image href="data:image/svg+xml;base64,');

    const deepNestedCssForeignStyle =
      `<svg>${'<style>.a{background:url(./logo.svg)}'.repeat(1_500)}${'</style>'.repeat(1_500)}</svg>`;
    const bundledDeepNestedCss = await bundleSite(deepNestedCssForeignStyle, fetcher);
    expect(bundledDeepNestedCss.bundledCount).toBe(1);
    expect(bundledDeepNestedCss.html).toContain('data:image/svg+xml;base64,');
  });
});

describe('htmlSitePreview — incremental work bounds', () => {
  const bigTable = `<table>${'<tr><td>1</td><td>val</td></tr>'.repeat(60_000)}</table>`;

  it('short-circuits hasHtmlLocalAssetRefs without starting parse5 on fast-path documents', () => {
    const fastPathTrue = [
      `<link rel="stylesheet" href="./a.css">${bigTable}<textarea>1 < 2</textarea>`,
      `<script src="./app.js"></script>${bigTable}<svg><text><![CDATA[ok]]></text></svg>`,
      `<style>body{color:red}</style><img src="a.png">${bigTable}<svg><text><![CDATA[ok]]></text></svg>`,
      `<script>const x=1;</script><img src="a.png">${bigTable}<script>const text="<!-- hello -->";</script>`,
      `<script>const s="<!--";</script><img src="a.png">${bigTable}<script>const t="<!--";</script>`,
      `<script>const html="<div>hi</div>";</script><img src="a.png">${bigTable}<svg><text><![CDATA[ok]]></text></svg>`,
    ];
    for (const sample of fastPathTrue) {
      const { result, stats } = captureHtmlParseStatsForTest(() =>
        hasHtmlLocalAssetRefs(sample, '/workspace/site'),
      );
      expect(result).toBe(true);
      expect(stats.protectedRan).toBe(false);
    }

    const closedForeign = captureHtmlParseStatsForTest(() =>
      hasHtmlLocalAssetRefs(
        `<svg><foreignObject><svg></svg></foreignObject></svg>${bigTable}<script>if (a < b && c > d) render();</script>`,
        '/workspace/site',
      ),
    );
    expect(closedForeign.result).toBe(false);
    expect(closedForeign.stats.protectedRan).toBe(false);
  });

  it('pauses incremental span parsing immediately after leading SVG CDATA before large tails', () => {
    const largeSvg = captureHtmlParseStatsForTest(() =>
      hasHtmlLocalAssetRefs(
        '<svg><style><![CDATA[.a {fill: red}]]></style><image href="a.png"/>' +
          '<path d="M0 0"/>'.repeat(100_000) +
          '</svg>',
        '/workspace/site',
      ),
    );
    expect(largeSvg.result).toBe(true);
    expect(largeSvg.stats.protectedCharsConsumed).toBeLessThan(128);

    const directCdataImg = captureHtmlParseStatsForTest(() =>
      hasHtmlLocalAssetRefs(
        `<svg><![CDATA[foo]]><image href="data:image/png;base64,${'A'.repeat(4_000_000)}"/></svg>`,
        '/workspace/site',
      ),
    );
    expect(directCdataImg.result).toBe(false);
    expect(directCdataImg.stats.protectedCharsConsumed).toBeLessThan(64);

    const twoSvgs = captureHtmlParseStatsForTest(() =>
      hasHtmlLocalAssetRefs(
        `<svg><style><![CDATA[.a {fill: red}]]></style></svg><img src="a.png">${bigTable}<svg><style><![CDATA[.b {fill: blue}]]></style></svg>`,
        '/workspace/site',
      ),
    );
    expect(twoSvgs.result).toBe(true);
    expect(twoSvgs.stats.protectedCharsConsumed).toBeLessThan(128);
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
});

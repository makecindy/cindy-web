import { createRequire } from 'node:module';
import { existsSync, mkdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const DISABLED_DEMO_VALUES = new Set(['', '0', 'false', 'off']);
let cachedChromium;

function loadChromium() {
  if (cachedChromium) return cachedChromium;
  const pwDir = resolve(process.env.NARA_PW_DIR || join(homedir(), '.cache', 'nara-pw'));
  if (!existsSync(join(pwDir, 'node_modules', 'playwright-core'))) {
    console.error(`playwright-core missing. Run: npm i --prefix ${pwDir} playwright-core`);
    process.exit(2);
  }
  ({ chromium: cachedChromium } = createRequire(join(pwDir, 'package.json'))('playwright-core'));
  return cachedChromium;
}

export const base = () => `http://localhost:${process.env.PORT || '5179'}`;

export function resolveDemoUrl(path, origin = base()) {
  const url = new URL(path, origin);
  const raw = url.searchParams.get('demo')?.trim().toLowerCase() ?? '';
  if (DISABLED_DEMO_VALUES.has(raw)) url.searchParams.set('demo', '1');
  return url;
}

export async function open(path, { width = 1280, height = 800, scheme = 'light', mobile = false, reducedMotion = 'no-preference' } = {}) {
  const browser = await loadChromium().launch({ channel: 'chrome' });
  try {
    const context = await browser.newContext({
      viewport: { width, height },
      colorScheme: scheme,
      reducedMotion,
      ...(mobile ? { hasTouch: true, isMobile: true } : {}),
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => console.log('PAGEERR', e.message));
    await page.goto(resolveDemoUrl(path).toString());
    await page.waitForFunction(
      () => '__naraDemo' in window && !document.querySelector('.nara-boot-shell') && (document.getElementById('root')?.childElementCount ?? 0) > 0,
      null,
      { timeout: 15000 },
    );
    await page.waitForTimeout(1500);
    return { browser, page };
  } catch (err) {
    await browser.close().catch(() => {});
    throw err;
  }
}

export function pushRemote(page, deviceId, channel, payload) {
  return page.evaluate(
    ([d, c, p]) => window.__naraDemo.emit({ type: 'remote-push', data: { deviceId: d, channel: c, payload: p } }),
    [deviceId, channel, payload],
  );
}

const isEntrypoint = Boolean(process.argv[1])
  && existsSync(process.argv[1])
  && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  loadChromium();
  const [path, outDir, ...clicks] = process.argv.slice(2);
  if (!path || !outDir) {
    console.error('usage: PORT=5179 node demo-browser.mjs <path> <outDir> [css selector to click]...');
    process.exit(2);
  }
  mkdirSync(outDir, { recursive: true });
  for (const scheme of ['light', 'dark']) {
    for (const width of [1280, 380]) {
      const { browser, page } = await open(path, { width, scheme, mobile: width < 600 });
      try {
        for (const selector of clicks) {
          await page.locator(selector).first().click();
          await page.waitForTimeout(800);
        }
        const file = join(outDir, `${scheme}-${width}.png`);
        await page.screenshot({ path: file });
        console.log(file);
      } finally {
        await browser.close();
      }
    }
  }
}

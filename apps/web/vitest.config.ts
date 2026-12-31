import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const require = createRequire(import.meta.url);
const webDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(webDir, '../..');
const reactDir = path.dirname(require.resolve('react/package.json'));
const reactDomDir = path.dirname(require.resolve('react-dom/package.json'));
const esbuild = createRequire(require.resolve('vite/package.json'))('esbuild') as {
  build: (options: Record<string, unknown>) => Promise<unknown>;
};

const VENDOR_CACHE_ROOT = path.join(webDir, 'node_modules/.cindy-vitest-vendor-cache');
const SKIP_VENDOR_PACKAGES = new Set([
  '@cindy/agent-net',
  '@cindy/agent-net-core',
  '@cindy/agent-net-protocol',
  '@cindy/agent-net-relay',
]);

function packageNameOf(specifier: string): string {
  if (specifier.startsWith('@')) {
    const parts = specifier.split('/');
    return parts.length >= 2 ? `${parts[0]}/${parts[1]}` : specifier;
  }
  return specifier.split('/')[0]!;
}

function resolveExportTarget(target: unknown): string | null {
  if (typeof target === 'string') return target;
  if (!target || typeof target !== 'object' || Array.isArray(target)) return null;
  const record = target as Record<string, unknown>;
  return resolveExportTarget(record.import) ?? resolveExportTarget(record.default);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function collectVendorCacheKey(vendorDir: string): string {
  const hash = createHash('sha256');
  for (const file of [
    path.join(repoRoot, 'mirror.lock.json'),
    path.join(repoRoot, 'pnpm-lock.yaml'),
    path.join(webDir, 'vitest.config.ts'),
  ]) {
    if (fs.existsSync(file)) hash.update(fs.readFileSync(file));
  }
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const stat = fs.statSync(full);
        hash.update(`${path.relative(vendorDir, full)}:${stat.size}:${Math.trunc(stat.mtimeMs)}\n`);
      }
    }
  };
  walk(vendorDir);
  return hash.digest('hex').slice(0, 16);
}

function pruneStaleVendorCaches(activeKey: string): void {
  if (!fs.existsSync(VENDOR_CACHE_ROOT)) return;
  const staleCutoffMs = Date.now() - 60 * 60 * 1000;
  for (const name of fs.readdirSync(VENDOR_CACHE_ROOT)) {
    if (name === activeKey) continue;
    const entryPath = path.join(VENDOR_CACHE_ROOT, name);
    try {
      if (fs.statSync(entryPath).mtimeMs >= staleCutoffMs) continue;
      fs.rmSync(entryPath, { recursive: true, force: true });
    } catch {
      continue;
    }
  }
}

async function prebundleVendorPackages(): Promise<Array<{ find: RegExp; replacement: string }>> {
  const vendorDir = path.join(repoRoot, 'vendor/cindy');
  const packagesDir = path.join(vendorDir, 'packages');
  if (!fs.existsSync(packagesDir)) return [];

  const cacheKey = collectVendorCacheKey(vendorDir);
  const cacheDir = path.join(VENDOR_CACHE_ROOT, cacheKey);
  const entryPoints: Record<string, string> = {};
  const aliases: Array<{ find: RegExp; replacement: string }> = [];
  const prebundledPackages = new Set<string>();

  for (const dirName of fs.readdirSync(packagesDir).sort()) {
    const pkgDir = path.join(packagesDir, dirName);
    const pkgJsonPath = path.join(pkgDir, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) continue;
    const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8')) as {
      name?: string;
      exports?: Record<string, unknown>;
    };
    const pkgName = pkg.name;
    if (!pkgName || SKIP_VENDOR_PACKAGES.has(pkgName)) continue;
    prebundledPackages.add(pkgName);
    for (const [subpath, target] of Object.entries(pkg.exports ?? {})) {
      const raw = resolveExportTarget(target);
      if (!raw || !raw.endsWith('.ts') || raw.includes('*')) continue;
      const spec = subpath === '.' ? pkgName : `${pkgName}/${subpath.replace(/^\.\//, '')}`;
      const entryAbs = path.resolve(pkgDir, raw);
      if (!fs.existsSync(entryAbs)) continue;
      const safeName = spec.replace(/^@/, '').replace(/[^a-zA-Z0-9_-]/g, '__');
      entryPoints[safeName] = entryAbs;
      aliases.push({
        find: new RegExp(`^${escapeRegExp(spec)}$`),
        replacement: path.join(cacheDir, `${safeName}.mjs`),
      });
    }
  }

  if (aliases.length === 0) return [];

  const stampFile = path.join(cacheDir, '.stamp');
  if (fs.existsSync(stampFile)) {
    try {
      const now = new Date();
      fs.utimesSync(cacheDir, now, now);
    } catch {
      void 0;
    }
  } else {
    const tmpDir = `${cacheDir}.tmp-${process.pid}-${Date.now()}`;
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      await esbuild.build({
        entryPoints,
        bundle: true,
        format: 'esm',
        platform: 'node',
        target: 'node22',
        outdir: tmpDir,
        outExtension: { '.js': '.mjs' },
        splitting: true,
        chunkNames: 'chunk-[hash]',
        plugins: [
          {
            name: 'cindy-vendor-externals',
            setup(build: {
              onResolve: (
                opts: { filter: RegExp },
                cb: (args: { path: string; kind: string }) => { external: boolean } | null,
              ) => void;
            }) {
              build.onResolve({ filter: /^[^./#]/ }, (args) => {
                if (args.kind === 'entry-point' || path.isAbsolute(args.path)) return null;
                return prebundledPackages.has(packageNameOf(args.path)) ? null : { external: true };
              });
            },
          },
        ],
      });
      fs.writeFileSync(path.join(tmpDir, '.stamp'), cacheKey);
      fs.mkdirSync(VENDOR_CACHE_ROOT, { recursive: true });
      try {
        fs.renameSync(tmpDir, cacheDir);
      } catch {
        if (!fs.existsSync(stampFile)) {
          throw new Error(`Failed to finalize vendor test cache at ${cacheDir}`);
        }
      }
      pruneStaleVendorCaches(cacheKey);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }

  return aliases;
}

function isWatchRequested(args: readonly string[]): boolean {
  return args.some(
    (arg) =>
      arg === 'watch' ||
      arg === '--watch' ||
      arg === '-w' ||
      ((arg.startsWith('--watch=') || arg.startsWith('-w=')) && !arg.endsWith('=false') && !arg.endsWith('=0')),
  );
}

function shouldPrebundleVendor(): boolean {
  const args = process.argv.slice(2);
  if (isWatchRequested(args)) return false;
  if (args.includes('related') || args.some((arg) => arg === '--changed' || arg.startsWith('--changed='))) return false;
  return args.includes('run') || args.includes('--run') || process.env.CI === 'true';
}

function resolveCiMaxWorkers(): number | undefined {
  const ci = process.env.CI?.trim().toLowerCase();
  if (!ci || ci === 'false' || ci === '0') return undefined;
  if (isWatchRequested(process.argv.slice(2))) return undefined;
  const cpus = os.availableParallelism();
  return cpus >= 2 && cpus <= 4 ? cpus : undefined;
}

export default defineConfig(async () => {
  const vendorAliases = shouldPrebundleVendor() ? await prebundleVendorPackages() : [];
  const ciMaxWorkers = resolveCiMaxWorkers();
  return {
    resolve: {
      dedupe: ['react', 'react-dom', 'prosemirror-model', 'prosemirror-state', 'prosemirror-view'],
      alias: [
        ...vendorAliases,
        { find: 'react', replacement: reactDir },
        { find: 'react-dom', replacement: reactDomDir },
      ],
    },
    test: {
      setupFiles: ['./vitest.setup.ts'],
      ...(ciMaxWorkers !== undefined ? { maxWorkers: ciMaxWorkers } : {}),
      server: {
        deps: {
          external: [/\.cindy-vitest-vendor-cache/],
        },
      },
      poolOptions: {
        forks: { execArgv: ['--no-experimental-webstorage'] },
      },
      deps: {
        optimizer: {
          web: {
            enabled: true,
            include: [
              '@tiptap/react',
              'lucide-react',
              'use-sync-external-store/shim/index.js',
              'use-sync-external-store/shim/with-selector.js',
            ],
            exclude: [
              '@tiptap/core',
              '@tiptap/pm',
              'prosemirror-model',
              'prosemirror-state',
              'prosemirror-transform',
              'prosemirror-view',
            ],
          },
        },
      },
      include: ['worker/**/*.test.ts', 'scripts/**/*.test.ts', 'web/src/**/*.test.ts', 'web/src/**/*.test.tsx'],
      exclude: ['dist/**', 'node_modules/**'],
    },
  };
});

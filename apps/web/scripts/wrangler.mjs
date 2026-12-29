import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { naraDir, resolveWranglerConfigPath } from './wranglerConfig.mjs';

const WRANGLER_SPEC_RE = /^wrangler@([0-9A-Za-z._-]+)$/;

export function readInstalledWranglerVersion(binPath) {
  try {
    if (process.platform !== 'win32') {
      fs.accessSync(binPath, fs.constants.X_OK);
    } else if (!fs.existsSync(binPath)) {
      return null;
    }
    let dir = path.dirname(fs.realpathSync(binPath));
    for (let depth = 0; depth < 4; depth += 1) {
      const pkgPath = path.join(dir, 'package.json');
      if (fs.existsSync(pkgPath)) {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
        if (pkg?.name === 'wrangler' && typeof pkg.version === 'string') {
          return pkg.version;
        }
      }
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    return null;
  }
  return null;
}

export function resolveWranglerInvocation(args, options = {}) {
  const configRel = options.configRel ?? path.relative(naraDir, resolveWranglerConfigPath());
  const cachedBin = (options.cachedBin ?? process.env.CINDY_WRANGLER_BIN ?? '').trim();
  const specMatch = typeof args[0] === 'string' ? WRANGLER_SPEC_RE.exec(args[0]) : null;
  if (cachedBin && specMatch && readInstalledWranglerVersion(cachedBin) === specMatch[1]) {
    return {
      command: cachedBin,
      args: [...args.slice(1), '--config', configRel],
    };
  }
  return {
    command: 'npx',
    args: ['--yes', ...args, '--config', configRel],
  };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMainModule()) {
  const args = process.argv.slice(2);
  const unsupported = args.find((arg) => /^(?:--(?:env|var|config)(?:=|$)|-[ec]$)/.test(arg));
  if (unsupported) {
    console.error(`${unsupported} would only reach the Worker, not the web bundle. Use NARA_WRANGLER_CONFIG instead.`);
    process.exit(1);
  }

  const invocation = resolveWranglerInvocation(args);
  const { status } = spawnSync(invocation.command, invocation.args, {
    cwd: naraDir,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  process.exit(status ?? 1);
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readInstalledWranglerVersion, resolveWranglerInvocation } from './wrangler.mjs';

const tempDirs: string[] = [];

function createFakeWranglerPrefix(version: string): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-wrangler-test-'));
  tempDirs.push(root);
  const pkgDir = path.join(root, 'node_modules', 'wrangler');
  const binDir = path.join(pkgDir, 'bin');
  const dotBinDir = path.join(root, 'node_modules', '.bin');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(dotBinDir, { recursive: true });
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: 'wrangler', version }));
  const entry = path.join(binDir, 'wrangler.js');
  fs.writeFileSync(entry, '#!/usr/bin/env node\n');
  fs.chmodSync(entry, 0o755);
  if (process.platform === 'win32') {
    return entry;
  }
  const link = path.join(dotBinDir, 'wrangler');
  fs.symlinkSync(path.relative(dotBinDir, entry), link);
  return link;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveWranglerInvocation', () => {
  it('uses CINDY_WRANGLER_BIN when installed version matches the pinned spec', () => {
    const bin = createFakeWranglerPrefix('4.172.0');
    expect(readInstalledWranglerVersion(bin)).toBe('4.172.0');
    expect(
      resolveWranglerInvocation(['wrangler@4.172.0', 'deploy', '--dry-run'], {
        cachedBin: bin,
        configRel: 'wrangler.runcindy.jsonc',
      }),
    ).toEqual({
      command: bin,
      args: ['deploy', '--dry-run', '--config', 'wrangler.runcindy.jsonc'],
    });
  });

  it('falls back to npx when cached wrangler version does not match', () => {
    const bin = createFakeWranglerPrefix('4.171.0');
    expect(
      resolveWranglerInvocation(['wrangler@4.172.0', 'deploy', '--dry-run'], {
        cachedBin: bin,
        configRel: 'wrangler.runcindy.jsonc',
      }),
    ).toEqual({
      command: 'npx',
      args: ['--yes', 'wrangler@4.172.0', 'deploy', '--dry-run', '--config', 'wrangler.runcindy.jsonc'],
    });
  });

  it('falls back to npx when CINDY_WRANGLER_BIN is unset or missing', () => {
    expect(
      resolveWranglerInvocation(['wrangler@4.172.0', 'dev', '--port', '8787'], {
        cachedBin: '',
        configRel: 'wrangler.jsonc',
      }),
    ).toEqual({
      command: 'npx',
      args: ['--yes', 'wrangler@4.172.0', 'dev', '--port', '8787', '--config', 'wrangler.jsonc'],
    });
    expect(
      resolveWranglerInvocation(['wrangler@4.172.0', 'deploy', '--dry-run'], {
        cachedBin: '/nonexistent/wrangler',
        configRel: 'wrangler.runcindy.jsonc',
      }),
    ).toEqual({
      command: 'npx',
      args: ['--yes', 'wrangler@4.172.0', 'deploy', '--dry-run', '--config', 'wrangler.runcindy.jsonc'],
    });
  });
});

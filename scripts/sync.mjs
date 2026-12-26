/**
 * Refreshes vendor/cindy, the read-only copy of the shared packages from makecindy/cindy.
 *
 *   node scripts/sync.mjs [--ref <branch or full commit id>]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  LOCK_FILE,
  SUPPORT_PATHS,
  VENDOR_DIR,
  WEB_DIR,
  git,
  hashDirectory,
  isMirroredPackageFile,
  listFiles,
  resolvePackageClosure,
} from './mirror.mjs';
import { listPatches, renderWorkspaceFile, selectUsedPatches } from './workspace.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { values } = parseArgs({
  options: {
    ref: { type: 'string', default: 'main' },
    repo: { type: 'string', default: 'https://github.com/makecindy/cindy.git' },
  },
});

function fetchSparse(repo, ref, dir, patterns) {
  fs.mkdirSync(dir, { recursive: true });
  git(['init', '--quiet'], dir);
  git(['remote', 'add', 'origin', repo], dir);
  git(['sparse-checkout', 'set', '--no-cone', ...patterns], dir);
  git(['fetch', '--quiet', '--depth=1', '--filter=blob:none', 'origin', ref], dir);
  git(['checkout', '--quiet', 'FETCH_HEAD'], dir);
  return git(['rev-parse', 'HEAD'], dir);
}

function updateLockfile() {
  execFileSync('pnpm', ['install', '--lockfile-only', '--no-frozen-lockfile', '--ignore-scripts'], {
    cwd: root,
    stdio: ['ignore', 'ignore', 'inherit'],
    shell: process.platform === 'win32',
  });
}

function replaceDirectory(target, copies) {
  const staged = `${target}.next`;
  fs.rmSync(staged, { recursive: true, force: true });
  for (const [from, to] of copies) {
    const dest = path.join(staged, to);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(from, dest);
    fs.chmodSync(dest, fs.statSync(from).mode);
  }
  fs.rmSync(target, { recursive: true, force: true });
  fs.renameSync(staged, target);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-web-sync-'));
try {
  const cindySrc = path.join(work, 'cindy');
  const cindyCommit = fetchSparse(values.repo, values.ref, cindySrc, [
    '/packages/*/package.json',
    '/pnpm-workspace.yaml',
    '/dependency-patches/',
    ...SUPPORT_PATHS.map((entry) => `/${entry}`),
  ]);
  const manifests = new Map();
  for (const name of fs.readdirSync(path.join(cindySrc, 'packages'))) {
    const manifest = JSON.parse(fs.readFileSync(path.join(cindySrc, 'packages', name, 'package.json'), 'utf8'));
    manifests.set(manifest.name, { dir: `packages/${name}`, manifest });
  }
  const webManifest = JSON.parse(fs.readFileSync(path.join(root, WEB_DIR, 'package.json'), 'utf8'));
  const packages = resolvePackageClosure(webManifest, manifests);
  git(['sparse-checkout', 'add', ...packages.map((dir) => `/${dir}/`)], cindySrc);

  const upstreamWorkspace = fs.readFileSync(path.join(cindySrc, 'pnpm-workspace.yaml'), 'utf8');
  const allPatches = listPatches(upstreamWorkspace);

  const vendorFiles = packages
    .flatMap((dir) => listFiles(path.join(cindySrc, dir)).map((file) => `${dir}/${file}`))
    .filter(isMirroredPackageFile);
  for (const entry of SUPPORT_PATHS) {
    const full = path.join(cindySrc, entry);
    vendorFiles.push(
      ...(fs.statSync(full).isDirectory() ? listFiles(full).map((file) => `${entry}/${file}`) : [entry]),
    );
  }
  vendorFiles.push(...allPatches.map((patch) => patch.file));
  replaceDirectory(
    path.join(root, VENDOR_DIR),
    vendorFiles.map((file) => [path.join(cindySrc, file), file]),
  );

  // Resolve with every upstream patch available, then keep only the ones this lockfile really uses.
  const workspaceFile = path.join(root, 'pnpm-workspace.yaml');
  const lockfile = path.join(root, 'pnpm-lock.yaml');
  fs.writeFileSync(workspaceFile, renderWorkspaceFile(upstreamWorkspace, allPatches));
  updateLockfile();
  const usedPatches = selectUsedPatches(allPatches, fs.readFileSync(lockfile, 'utf8'));
  for (const { file } of allPatches.filter((patch) => !usedPatches.includes(patch))) {
    fs.rmSync(path.join(root, VENDOR_DIR, file));
  }
  fs.writeFileSync(workspaceFile, renderWorkspaceFile(upstreamWorkspace, usedPatches));
  updateLockfile();

  const lock = {
    repo: 'makecindy/cindy',
    commit: cindyCommit,
    packages,
    hash: hashDirectory(path.join(root, VENDOR_DIR)),
  };
  fs.writeFileSync(path.join(root, LOCK_FILE), `${JSON.stringify(lock, null, 2)}\n`);
  console.log(`shared packages: ${packages.length} from ${cindyCommit.slice(0, 10)}`);
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}

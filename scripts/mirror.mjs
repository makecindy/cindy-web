import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const VENDOR_DIR = 'vendor/cindy';
export const WEB_DIR = 'apps/web';
export const LOCK_FILE = 'mirror.lock.json';

/** Upstream files the web app needs besides its workspace packages. */
export const SUPPORT_PATHS = [
  'LICENSE',
  'NOTICE',
  'config',
  'i18n/glossary.json',
  'scripts/shared/glossary-rules.mjs',
];

/** Local state inside the working tree that is never part of the content. */
const LOCAL_FILE = /(?:^|\/)(?:(?:node_modules|dist|\.wrangler)\/|wrangler\.local\.jsonc$)/;

const PACKAGE_EXCLUDES = [/^packages\/agent-net-core\/sim\//, /\/__tests__\//];
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'];

export function isMirroredPackageFile(file) {
  return !PACKAGE_EXCLUDES.some((pattern) => pattern.test(file));
}

function workspaceDeps(manifest) {
  return DEP_FIELDS.flatMap((field) =>
    Object.entries(manifest[field] ?? {})
      .filter(([, spec]) => String(spec).startsWith('workspace:'))
      .map(([name]) => name),
  );
}

/** Directories of every workspace package the web app reaches, directly or through another package. */
export function resolvePackageClosure(webManifest, manifestsByName) {
  const seen = new Set();
  const queue = workspaceDeps(webManifest);
  while (queue.length > 0) {
    const name = queue.pop();
    if (seen.has(name)) continue;
    const entry = manifestsByName.get(name);
    if (!entry) throw new Error(`Workspace package ${name} does not exist upstream`);
    seen.add(name);
    queue.push(...workspaceDeps(entry.manifest));
  }
  return [...seen].map((name) => manifestsByName.get(name).dir).sort();
}

export function listFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
    .filter((file) => !LOCAL_FILE.test(file))
    .sort();
}

export function hashDirectory(dir) {
  const hash = createHash('sha256');
  for (const file of listFiles(dir)) {
    hash.update(`${file}\0`);
    hash.update(createHash('sha256').update(fs.readFileSync(path.join(dir, file))).digest());
  }
  return hash.digest('hex');
}

export function readLock(root) {
  const file = path.join(root, LOCK_FILE);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

/** True when vendor/cindy no longer matches what the last sync recorded. */
export function isVendorEdited(root) {
  return hashDirectory(path.join(root, VENDOR_DIR)) !== readLock(root)?.hash;
}

export function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] }).trim();
}

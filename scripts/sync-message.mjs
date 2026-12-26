/** Prints the commit message for vendor/cindy in the working tree, compared with the last commit. */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LOCK_FILE } from './mirror.mjs';

export function describeSync(before, after) {
  if (before?.commit === after.commit) return 'chore(sync): refresh generated files';
  return `chore(sync): update shared packages to ${after.repo}@${after.commit.slice(0, 10)}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const after = JSON.parse(fs.readFileSync(path.join(root, LOCK_FILE), 'utf8'));
  let before = null;
  try {
    before = JSON.parse(execFileSync('git', ['show', `HEAD:${LOCK_FILE}`], { cwd: root, encoding: 'utf8' }));
  } catch {
    before = null;
  }
  console.log(describeSync(before, after));
}

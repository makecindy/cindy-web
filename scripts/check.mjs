/** Fails when vendor/cindy was edited by hand, or when content that must not become public slips in. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WEB_DIR, VENDOR_DIR, isVendorEdited, listFiles } from './mirror.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const FORBIDDEN_CONTENT = [
  { label: 'another product used as the design reference', pattern: /\bAmp(?:'s)?\b|\bampcode\b|\bamp-style\b/ },
  { label: 'personal account name', pattern: /\bxdanger\b/ },
  { label: 'internal company domain', pattern: /\b(?:[\w-]+\.)*(?:xd\.com|xd\.team|xindong\.com)\b/ },
];
const TEXT_FILE = /\.(?:[cm]?[jt]sx?|css|html|jsonc?|md|ya?ml|txt|svg|webmanifest)$|(?:^|\/)_headers$/;

export const CONTENT_DIRS = [WEB_DIR, '.agents'];

export function findForbiddenContent(baseDir, files) {
  const hits = [];
  for (const file of files.filter((name) => TEXT_FILE.test(name))) {
    fs.readFileSync(path.join(baseDir, file), 'utf8')
      .split('\n')
      .forEach((line, index) => {
        for (const { label, pattern } of FORBIDDEN_CONTENT) {
          if (pattern.test(line)) hits.push(`${file}:${index + 1} ${label}`);
        }
      });
  }
  return hits;
}

export function findRepoForbiddenContent(repoRoot) {
  return CONTENT_DIRS.flatMap((dir) => {
    const baseDir = path.join(repoRoot, dir);
    return findForbiddenContent(baseDir, listFiles(baseDir)).map((hit) => `${dir}/${hit}`);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const problems = isVendorEdited(root)
    ? [`${VENDOR_DIR} differs from the last sync. Change it in makecindy/cindy instead; see CONTRIBUTING.md.`]
    : [];
  const hits = findRepoForbiddenContent(root);
  problems.push(...hits.slice(0, 40));
  if (hits.length > 40) problems.push(`…and ${hits.length - 40} more lines`);
  if (problems.length > 0) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log('vendor/cindy matches the last sync, and no blocked content was found.');
}

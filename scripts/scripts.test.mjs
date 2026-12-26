import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findForbiddenContent } from './check.mjs';
import {
  LOCK_FILE, VENDOR_DIR, hashDirectory, isMirroredPackageFile, isVendorEdited, resolvePackageClosure,
} from './mirror.mjs';
import { isAllowedLicense } from './notices.mjs';
import { describeSync } from './sync-message.mjs';
import { decide } from './sync-status.mjs';
import { listPatches, renderWorkspaceFile, selectUsedPatches } from './workspace.mjs';

test('follows workspace dependencies through other packages and rejects unknown ones', () => {
  const manifests = new Map([
    ['@c/a', { dir: 'packages/a', manifest: { dependencies: { '@c/b': 'workspace:*', lodash: '^4' } } }],
    ['@c/b', { dir: 'packages/b', manifest: { peerDependencies: { '@c/a': 'workspace:*' } } }],
    ['@c/unused', { dir: 'packages/unused', manifest: {} }],
  ]);
  assert.deepEqual(resolvePackageClosure({ devDependencies: { '@c/a': 'workspace:*' } }, manifests), ['packages/a', 'packages/b']);
  assert.throws(() => resolvePackageClosure({ dependencies: { '@c/gone': 'workspace:*' } }, manifests), /@c\/gone/);
});

test('leaves upstream tests and simulations out of the mirror', () => {
  assert.equal(isMirroredPackageFile('packages/x/src/__tests__/a.test.ts'), false);
  assert.equal(isMirroredPackageFile('packages/agent-net-core/sim/src/main.rs'), false);
  assert.equal(isMirroredPackageFile('packages/agent-net-core/src/lib.rs'), true);
});

test('notices a hand-edited, added, or removed shared file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-'));
  const vendor = path.join(root, VENDOR_DIR);
  try {
    fs.mkdirSync(vendor, { recursive: true });
    fs.writeFileSync(path.join(vendor, 'a.ts'), 'one');
    assert.equal(isVendorEdited(root), true);
    fs.writeFileSync(path.join(root, LOCK_FILE), JSON.stringify({ hash: hashDirectory(vendor) }));
    assert.equal(isVendorEdited(root), false);
    fs.mkdirSync(path.join(vendor, 'node_modules'));
    fs.writeFileSync(path.join(vendor, 'node_modules/x.js'), '');
    assert.equal(isVendorEdited(root), false);
    fs.writeFileSync(path.join(vendor, 'b.ts'), '');
    assert.equal(isVendorEdited(root), true);
    fs.rmSync(path.join(vendor, 'b.ts'));
    fs.writeFileSync(path.join(vendor, 'a.ts'), 'two');
    assert.equal(isVendorEdited(root), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('blocks private names without tripping on ordinary words', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'content-'));
  try {
    fs.writeFileSync(path.join(dir, 'a.css'), "/* Amp's palette */\n.example { color: red }\n");
    fs.writeFileSync(path.join(dir, 'b.ts'), "const html = '&amp;';\nconst sample = 'https://example.com';\n");
    assert.deepEqual(findForbiddenContent(dir, ['a.css', 'b.ts']), ['a.css:1 another product used as the design reference']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const UPSTREAM = `packages:
  - apps/*
nodeLinker: hoisted
overrides:
  zod: 4.6.7
patchedDependencies:
  "@scope/used@1.0.0": dependency-patches/@scope__used@1.0.0.patch
  plain@2.0.0: dependency-patches/plain@2.0.0.patch
  anyversion: dependency-patches/anyversion.patch
  'unused@3.0.0': dependency-patches/unused@3.0.0.patch
allowUnusedPatches: true
`;

test('keeps install policy and only the patches this lockfile uses', () => {
  const lockfile = "importers:\n\npackages:\n\n  '@scope/used@1.0.0':\n    x: 1\n\n  plain@2.0.1:\n    x: 1\n\n  anyversion@9.9.9:\n    x: 1\n";
  const used = selectUsedPatches(listPatches(UPSTREAM), lockfile);
  assert.deepEqual(used.map(({ spec }) => spec), ['@scope/used@1.0.0', 'anyversion']);
  const rendered = renderWorkspaceFile(UPSTREAM, used);
  assert.match(rendered, /'@scope\/used@1\.0\.0': vendor\/cindy\/dependency-patches\/@scope__used@1\.0\.0\.patch/);
  assert.match(rendered, /overrides:\n {2}zod: 4\.6\.7/);
  assert.doesNotMatch(rendered, /apps\/\*|unused@3/);
});

test('accepts permissive licenses and stops at the rest', () => {
  for (const id of ['MIT', '(MIT AND Zlib)', '(MPL-2.0 OR Apache-2.0)']) assert.equal(isAllowedLicense(id), true, id);
  for (const id of ['Unknown', 'GPL-3.0-only', 'MIT AND GPL-3.0-only']) assert.equal(isAllowedLicense(id), false, id);
});

test('names the synced upstream commit', () => {
  const lock = (commit) => ({ repo: 'o/cindy', commit });
  assert.equal(describeSync(lock('a'.repeat(40)), lock('b'.repeat(40))), `chore(sync): update shared packages to o/cindy@${'b'.repeat(10)}`);
  assert.equal(describeSync(lock('a'), lock('a')), 'chore(sync): refresh generated files');
});

test('raises one alert on failure or silence and clears it only on recovery', () => {
  const now = Date.parse('2027-01-02T00:00:00Z');
  const fresh = '2027-01-01T20:00:00Z';
  const old = '2026-12-31T20:00:00Z';
  const evalDecision = (input) => decide({ runResult: null, openIssue: null, now, lastSuccessAt: fresh, ...input });
  assert.equal(evalDecision({}).action, 'none');
  assert.equal(evalDecision({ openIssue: '7' }).action, 'none');
  assert.equal(evalDecision({ lastSuccessAt: old }).action, 'open');
  assert.equal(evalDecision({ lastSuccessAt: null }).action, 'open');
  assert.equal(evalDecision({ lastSuccessAt: 'not-a-date' }).action, 'open');
  const failedBeforeLand = evalDecision({ runResult: 'failure' });
  assert.equal(failedBeforeLand.action, 'open');
  assert.match(failedBeforeLand.body, /main was not changed/);
  const failedOnDeploy = evalDecision({ runResult: 'failure', landed: true });
  assert.equal(failedOnDeploy.action, 'open');
  assert.match(failedOnDeploy.body, /updated main, but deployment failed/);
  assert.equal(evalDecision({ runResult: 'failure', openIssue: '7' }).action, 'none');
  assert.equal(evalDecision({ runResult: 'cancelled' }).action, 'none');
  assert.equal(evalDecision({ runResult: 'cancelled', openIssue: '7' }).action, 'none');
  assert.equal(evalDecision({ runResult: 'success', openIssue: '7' }).action, 'close');
  assert.equal(evalDecision({ runResult: 'success', lastSuccessAt: old, openIssue: '7' }).action, 'close');
  assert.equal(evalDecision({ runResult: 'success', openIssue: null }).action, 'none');
  assert.equal(evalDecision({ lastSuccessAt: old, openIssue: '7' }).action, 'none');
});

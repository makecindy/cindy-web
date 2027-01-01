import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { findForbiddenContent, findRepoForbiddenContent } from './check.mjs';
import { resolveDemoUrl } from '../.agents/skills/nara-upstream-port/scripts/demo-browser.mjs';
import {
  LOCK_FILE, VENDOR_DIR, hashDirectory, isMirroredPackageFile, isVendorEdited, resolvePackageClosure,
} from './mirror.mjs';
import { isAllowedLicense } from './notices.mjs';
import { describeSync } from './sync-message.mjs';
import { buildCreateIssueArgs, decide } from './sync-status.mjs';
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

test('scans both apps/web and .agents for forbidden content without scanning scripts/', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'repo-content-'));
  try {
    fs.mkdirSync(path.join(dir, 'apps/web'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.agents/skills/demo/scripts'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'apps/web/a.css'), "/* Amp's palette */\n");
    fs.writeFileSync(path.join(dir, '.agents/skills/demo/SKILL.md'), 'Ref: ampcode\n');
    fs.writeFileSync(path.join(dir, '.agents/skills/demo/scripts/run.mjs'), "// amp-style\n");
    fs.writeFileSync(path.join(dir, 'scripts/fixture.mjs'), "/* Amp's palette */\n");
    assert.deepEqual(findRepoForbiddenContent(dir), [
      'apps/web/a.css:1 another product used as the design reference',
      '.agents/skills/demo/SKILL.md:1 another product used as the design reference',
      '.agents/skills/demo/scripts/run.mjs:1 another product used as the design reference',
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('demo-browser preserves valid demo scenarios and defaults missing or disabled values to 1', () => {
  const origin = 'http://localhost:5179';
  for (const scenario of ['empty', 'offline', 'login', 'legacy', '1', 'default', 'EMPTY']) {
    const url = resolveDemoUrl(`/threads?foo=bar&demo=${scenario}#top`, origin);
    assert.equal(url.searchParams.get('demo'), scenario);
    assert.equal(url.searchParams.get('foo'), 'bar');
    assert.equal(url.hash, '#top');
  }
  for (const pathInput of ['/threads', '/threads?demo=', '/threads?demo=0', '/threads?demo=false', '/threads?demo=off', '/threads?demo=OFF', '/threads?demo=%20false%20']) {
    const url = resolveDemoUrl(pathInput, origin);
    assert.equal(url.searchParams.get('demo'), '1', pathInput);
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
  assert.match(rendered, /overrides:\n {2}zod: 4\.6\.7\n {2}vitest@<4\.1\.12: \^4\.1\.12/);
  assert.doesNotMatch(rendered, /apps\/\*|unused@3/);
});

test('layers local overrides without duplicating upstream overrides', () => {
  const noOverrides = 'packages:\n  - apps/*\nnodeLinker: hoisted\n';
  assert.match(
    renderWorkspaceFile(noOverrides, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /nodeLinker: hoisted\noverrides:\n {2}vitest@<4\.1\.12: \^4\.1\.12\n$/,
  );
  const upstreamPinned = 'packages:\n  - apps/*\noverrides:\n  vitest: ^5.0.0\n';
  const renderedPinned = renderWorkspaceFile(upstreamPinned, [], { 'vitest@<4.1.12': '^4.1.12' });
  assert.match(renderedPinned, /overrides:\n {2}vitest: \^5\.0\.0\n$/);
  assert.doesNotMatch(renderedPinned, /vitest@<4\.1\.12/);
  const vulnerablePin = 'packages:\n  - apps/*\noverrides:\n  vitest: 3.2.4\n';
  assert.match(
    renderWorkspaceFile(vulnerablePin, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}vitest: \^4\.1\.12\n$/,
  );
  const vulnerableScopedPin = 'packages:\n  - apps/*\noverrides:\n  vitest@<4.1.12: ^3.2.4\n';
  assert.match(
    renderWorkspaceFile(vulnerableScopedPin, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}vitest@<4\.1\.12: \^4\.1\.12\n$/,
  );
  const inlineEmpty = 'packages:\n  - apps/*\noverrides: {}\nallowUnusedPatches: true\n';
  assert.match(
    renderWorkspaceFile(inlineEmpty, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}vitest@<4\.1\.12: \^4\.1\.12\nallowUnusedPatches: true\n$/,
  );
  const inlineCompact = 'packages:\n  - apps/*\noverrides: {"zod":"4.6.7","foo":">=1.0.0"}\n';
  assert.match(
    renderWorkspaceFile(inlineCompact, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}"zod": "4\.6\.7"\n {2}"foo": ">=1\.0\.0"\n {2}vitest@<4\.1\.12: \^4\.1\.12\n$/,
  );

  // Preserves valid compound semver ranges that already satisfy the minimum version.
  for (const safeRange of [
    '>=4.1.12 <5.0.0',
    '^4.2.0 || ^5.0.0',
    '4.1.12 - 4.9.0',
    '4.1.12 - *',
    '>4.1.11 <5.0.0',
    '~>4.1.12',
  ]) {
    const yaml = `packages:\n  - apps/*\noverrides:\n  vitest: "${safeRange}" # keep safe\n`;
    const rendered = renderWorkspaceFile(yaml, [], { 'vitest@<4.1.12': '^4.1.12' });
    assert.match(rendered, new RegExp(`overrides:\\n {2}vitest: "${safeRange.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`), safeRange);
    assert.doesNotMatch(rendered, /vitest@<4\.1\.12/);
  }
  // Overrides compound/prerelease/wildcard ranges that allow versions below the minimum.
  for (const unsafeRange of [
    '^3.2.0 || ^5.0.0',
    '>=4.1.12-rc.1 <5.0.0',
    '>4.1.11 >=4.1.12-rc.1',
    '~>3.2.4',
    '<5.0.0',
    '*.*',
    'x.x.x',
    '>=*.*',
    '* - 5.0.0',
    '|| ^5.0.0',
    '^5.0.0 || ',
    '',
  ]) {
    const yaml = `packages:\n  - apps/*\noverrides:\n  vitest: "${unsafeRange}"\n`;
    assert.match(
      renderWorkspaceFile(yaml, [], { 'vitest@<4.1.12': '^4.1.12' }),
      /overrides:\n {2}vitest: \^4\.1\.12\n$/,
      unsafeRange,
    );
  }

  // Handles competing versioned selectors for the same package.
  const broaderSafe = 'packages:\n  - apps/*\noverrides:\n  vitest@<4.2.0: ^4.2.0\n';
  const renderedBroaderSafe = renderWorkspaceFile(broaderSafe, [], { 'vitest@<4.1.12': '^4.1.12' });
  assert.match(renderedBroaderSafe, /overrides:\n {2}vitest@<4\.2\.0: \^4\.2\.0\n$/);
  assert.doesNotMatch(renderedBroaderSafe, /vitest@<4\.1\.12/);

  const broaderVulnerable = 'packages:\n  - apps/*\noverrides:\n  vitest@<4.2.0: ^3.2.4\n';
  assert.match(
    renderWorkspaceFile(broaderVulnerable, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}vitest@<4\.2\.0: \^4\.1\.12\n$/,
  );

  const narrowerVulnerable = 'packages:\n  - apps/*\noverrides:\n  vitest@<4.0.0: ^3.2.4\n';
  assert.match(
    renderWorkspaceFile(narrowerVulnerable, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}vitest@<4\.0\.0: \^4\.1\.12\n {2}vitest@<4\.1\.12: \^4\.1\.12\n$/,
  );

  const disjointSelector = 'packages:\n  - apps/*\noverrides:\n  vitest@^5.0.0: ^5.1.0\n';
  assert.match(
    renderWorkspaceFile(disjointSelector, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}vitest@\^5\.0\.0: \^5\.1\.0\n {2}vitest@<4\.1\.12: \^4\.1\.12\n$/,
  );

  // Preserves parent-scoped overrides targeting unrelated child packages (e.g. vitest@4.0.0>esbuild)
  // and dependency removals ("-"), while recognizing semver comparators (> / >=) in selectors.
  const parentScopedChild =
    'packages:\n  - apps/*\noverrides:\n  "vitest@4.0.0>esbuild": 0.28.1\n  "vitest@>=3.0.0>esbuild": 0.28.1\n  "vitest@>=3.0.0 <4.0.0": ^3.2.4\n  "vitest@>3.x": ^4.0.0\n  foo>vitest: "-"\n  bar>vitest: ^5.0.0\n';
  assert.match(
    renderWorkspaceFile(parentScopedChild, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}"vitest@4\.0\.0>esbuild": 0\.28\.1\n {2}"vitest@>=3\.0\.0>esbuild": 0\.28\.1\n {2}"vitest@>=3\.0\.0 <4\.0\.0": \^4\.1\.12\n {2}"vitest@>3\.x": \^4\.1\.12\n {2}foo>vitest: "-"\n {2}bar>vitest: \^5\.0\.0\n {2}vitest@<4\.1\.12: \^4\.1\.12\n$/,
  );

  // Exact or broader unscoped removal directives are preserved without emitting duplicate keys.
  const exactRemoval = 'packages:\n  - apps/*\noverrides:\n  vitest@<4.1.12: "-"\n';
  assert.match(
    renderWorkspaceFile(exactRemoval, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}vitest@<4\.1\.12: "-"\n$/,
  );

  // Preserves '#' inside quoted values while stripping trailing comments outside quotes.
  const quotedHash = 'packages:\n  - apps/*\noverrides: {"pkg":"https://example.com/p.tgz#v1 #keep"} # {note}\n';
  assert.match(
    renderWorkspaceFile(quotedHash, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}"pkg": "https:\/\/example\.com\/p\.tgz#v1 #keep"\n {2}vitest@<4\.1\.12: \^4\.1\.12\n$/,
  );

  // Parses unquoted compound YAML keys containing spaces and bumps overlapping ranges in place.
  const unquotedCompound = 'packages:\n  - apps/*\noverrides:\n  vitest@>=3.0.0 <4.0.0: ^3.2.4\n';
  assert.match(
    renderWorkspaceFile(unquotedCompound, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}vitest@>=3\.0\.0 <4\.0\.0: \^4\.1\.12\n {2}vitest@<4\.1\.12: \^4\.1\.12\n$/,
  );

  // Preserves non-default sibling indentation (e.g. 4 spaces) when rewriting or appending entries.
  const fourSpaceIndented =
    'packages:\n  - apps/*\noverrides:\n    foo: 1.2.3\n    vitest@<4.0.0: ^3.0.0\n';
  assert.match(
    renderWorkspaceFile(fourSpaceIndented, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {4}foo: 1\.2\.3\n {4}vitest@<4\.0\.0: \^4\.1\.12\n {4}vitest@<4\.1\.12: \^4\.1\.12\n$/,
  );

  // Preserves safe npm aliases, aliases to other packages, Git shorthand, and non-semver sources; bumps unsafe same-package aliases.
  const aliasAndNonSemver = [
    'packages:',
    '  - apps/*',
    'overrides:',
    '  foo>vitest: npm:vitest@^5.0.0',
    '  bar>vitest: npm:vitest@^3.2.4',
    '  baz>vitest: npm:other-vitest@^1.0.0',
    '  qux>vitest: file:../local-vitest',
    '  fork>vitest: org/vitest#fix',
    '',
  ].join('\n');
  assert.match(
    renderWorkspaceFile(aliasAndNonSemver, [], { 'vitest@<4.1.12': '^4.1.12' }),
    /overrides:\n {2}foo>vitest: npm:vitest@\^5\.0\.0\n {2}bar>vitest: npm:vitest@\^4\.1\.12\n {2}baz>vitest: npm:other-vitest@\^1\.0\.0\n {2}qux>vitest: file:\.\.\/local-vitest\n {2}fork>vitest: org\/vitest#fix\n {2}vitest@<4\.1\.12: \^4\.1\.12\n$/,
  );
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
  const failedAfterLand = evalDecision({ runResult: 'failure', landed: true });
  assert.equal(failedAfterLand.action, 'open');
  assert.match(failedAfterLand.body, /updated main, but a later step failed/);
  assert.equal(evalDecision({ runResult: 'failure', openIssue: '7' }).action, 'none');
  assert.equal(evalDecision({ runResult: 'cancelled' }).action, 'none');
  assert.equal(evalDecision({ runResult: 'cancelled', openIssue: '7' }).action, 'none');
  assert.equal(evalDecision({ runResult: 'success', openIssue: '7' }).action, 'close');
  assert.equal(evalDecision({ runResult: 'success', lastSuccessAt: old, openIssue: '7' }).action, 'close');
  assert.equal(evalDecision({ runResult: 'success', openIssue: null }).action, 'none');
  assert.equal(evalDecision({ lastSuccessAt: old, openIssue: '7' }).action, 'none');
});

test('passes --assignee only when SYNC_ALERT_ASSIGNEE is non-empty after trimming', () => {
  assert.deepEqual(
    buildCreateIssueArgs({ title: 'Alert', assignee: '  octocat  ', body: 'Details' }),
    ['issue', 'create', '--title', 'Alert', '--assignee', 'octocat', '--body', 'Details'],
  );
  for (const assignee of [undefined, '', '   \t\n  ']) {
    assert.deepEqual(
      buildCreateIssueArgs({ title: 'Alert', assignee, body: 'Details' }),
      ['issue', 'create', '--title', 'Alert', '--body', 'Details'],
    );
  }
});

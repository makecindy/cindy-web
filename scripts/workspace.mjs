import { VENDOR_DIR, WEB_DIR } from './mirror.mjs';

function topLevelBlocks(yaml) {
  const blocks = [];
  for (const line of yaml.split('\n')) {
    const key = /^([A-Za-z][\w-]*):/.exec(line)?.[1];
    if (key) blocks.push({ key, lines: [line] });
    else if (blocks.length > 0) blocks.at(-1).lines.push(line);
  }
  return blocks;
}

function unquote(value) {
  return value.trim().replace(/^(['"])(.*)\1$/, '$2');
}

export function listPatches(upstreamYaml) {
  const block = topLevelBlocks(upstreamYaml).find(({ key }) => key === 'patchedDependencies');
  return (block?.lines.slice(1) ?? [])
    .map((line) => /^\s+('[^']+'|"[^"]+"|[^'":\s]+):\s+(\S+)\s*$/.exec(line))
    .filter(Boolean)
    .map((match) => ({ spec: unquote(match[1]), file: unquote(match[2]) }));
}

/** Upstream patches everything it ships; only packages in our own lockfile matter here. */
export function selectUsedPatches(patches, lockfile) {
  const packagesSection = lockfile.slice(lockfile.indexOf('\npackages:\n'));
  return patches.filter(({ spec }) => {
    const hasVersion = spec.lastIndexOf('@') > 0;
    return ['', "'"].some((quote) =>
      packagesSection.includes(`\n  ${quote}${spec}${hasVersion ? `${quote}:` : '@'}`),
    );
  });
}

/**
 * Local overrides layered onto upstream's pnpm-workspace.yaml during sync.
 * Keeps vulnerable devDependencies declared by vendored packages out of pnpm-lock.yaml.
 */
export const LOCAL_OVERRIDES = {
  'vitest@<4.1.12': '^4.1.12',
};

function overrideBaseName(spec) {
  const at = spec.indexOf('@', 1);
  return at === -1 ? spec : spec.slice(0, at);
}

function formatOverrideLine(spec, range) {
  const key = /^[@"'`]|\s|:/.test(spec) ? JSON.stringify(spec) : spec;
  return `  ${key}: ${range}`;
}

function parseStableFloor(range) {
  const match = /^(?:>=|\^|~|=)?\s*(\d+)\.(\d+)\.(\d+)$/.exec(unquote(range));
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function meetsMinVersion(candidateRange, requiredRange) {
  const candidate = parseStableFloor(candidateRange);
  const required = parseStableFloor(requiredRange);
  if (!candidate || !required) return false;
  for (let i = 0; i < 3; i += 1) {
    if (candidate[i] !== required[i]) return candidate[i] > required[i];
  }
  return true;
}

function splitFlowEntries(inner) {
  const entries = [];
  let start = 0;
  let quote = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      if (ch === '\\' && quote === '"') i += 1;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ',') {
      entries.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  entries.push(inner.slice(start));
  return entries.map((part) => part.trim()).filter(Boolean);
}

function parseOverrideEntry(text) {
  const match = /^\s*('[^']+'|"[^"]+"|[^'":\s]+)\s*:\s*(.+?)\s*$/.exec(text);
  if (!match) return null;
  return { rawKey: match[1], key: unquote(match[1]), range: match[2].replace(/\s+#.*$/, '').trim() };
}

function normalizeInlineOverrides(block) {
  const inline = /^overrides:\s*\{(.*)\}\s*(?:#.*)?$/.exec(block.lines[0]);
  if (!inline) return;
  const inner = inline[1].trim();
  const entries = inner
    ? splitFlowEntries(inner).map((part) => {
        const parsed = parseOverrideEntry(part);
        return parsed ? `  ${parsed.rawKey}: ${parsed.range}` : `  ${part}`;
      })
    : [];
  block.lines = ['overrides:', ...entries, ...block.lines.slice(1)];
}

function mergeLocalOverrides(blocks, localOverrides) {
  const entries = Object.entries(localOverrides);
  if (entries.length === 0) return blocks;
  const result = blocks.map((block) => ({ key: block.key, lines: [...block.lines] }));
  const overridesBlock = result.find(({ key }) => key === 'overrides');
  if (!overridesBlock) {
    const last = result.at(-1);
    while (last && last.lines.length > 1 && last.lines.at(-1).trim() === '') last.lines.pop();
    result.push({
      key: 'overrides',
      lines: ['overrides:', ...entries.map(([spec, range]) => formatOverrideLine(spec, range))],
    });
    return result;
  }
  normalizeInlineOverrides(overridesBlock);
  const existingLines = new Map();
  for (let i = 1; i < overridesBlock.lines.length; i += 1) {
    const parsed = parseOverrideEntry(overridesBlock.lines[i]);
    if (parsed) existingLines.set(parsed.key, { index: i, ...parsed });
  }
  const toAppend = [];
  for (const [spec, range] of entries) {
    const match = existingLines.get(spec) ?? existingLines.get(overrideBaseName(spec));
    if (!match) {
      toAppend.push(formatOverrideLine(spec, range));
    } else if (!meetsMinVersion(match.range, range)) {
      overridesBlock.lines[match.index] = `  ${match.rawKey}: ${range}`;
    }
  }
  if (toAppend.length > 0) {
    let insertAt = overridesBlock.lines.length;
    while (insertAt > 1 && overridesBlock.lines[insertAt - 1].trim() === '') insertAt -= 1;
    overridesBlock.lines.splice(insertAt, 0, ...toAppend);
  }
  return result;
}

/** Keeps upstream's install policy and overrides so both repositories resolve the same versions. */
export function renderWorkspaceFile(upstreamYaml, patches, localOverrides = LOCAL_OVERRIDES) {
  const kept = mergeLocalOverrides(
    topLevelBlocks(upstreamYaml).filter(
      ({ key }) => key !== 'packages' && key !== 'patchedDependencies',
    ),
    localOverrides,
  );
  const out = [
    '# Generated by scripts/sync.mjs from the pnpm-workspace.yaml of makecindy/cindy. Do not edit.',
    'packages:',
    `  - ${WEB_DIR}`,
    `  - ${VENDOR_DIR}/packages/*`,
  ];
  if (patches.length > 0) {
    out.push('patchedDependencies:', ...patches.map(({ spec, file }) => `  '${spec}': ${VENDOR_DIR}/${file}`));
  }
  for (const { lines } of kept) out.push(...lines);
  return `${out.join('\n').trimEnd()}\n`;
}

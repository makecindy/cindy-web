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

function stripYamlComment(text) {
  let quote = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"') i += 1;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '#' && (i === 0 || /\s/.test(text[i - 1]))) {
      return text.slice(0, i).trim();
    }
  }
  return text.trim();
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

function findLastParentSeparator(spec) {
  let last = -1;
  let inSelector = false;
  for (let i = 0; i < spec.length; i += 1) {
    const ch = spec[i];
    if (ch === '@' && i > 0 && !/[\s>]/.test(spec[i - 1])) {
      inSelector = true;
    } else if (ch === '>') {
      const rest = spec.slice(i + 1);
      const isComparator =
        inSelector &&
        /^\s*(?:=|v?\d+(?:\.(?:\d+|x|X|\*))?(?:\.(?:\d+|x|X|\*))?(?:[-+][^\s>]+)?(?=\s|>|$|\|\|))/.test(
          rest,
        );
      if (!isComparator) {
        last = i;
        inSelector = false;
      }
    }
  }
  return last;
}

function splitOverrideSpec(spec) {
  const gt = findLastParentSeparator(spec);
  const scoped = gt !== -1;
  const leaf = (scoped ? spec.slice(gt + 1) : spec).trim();
  const at = leaf.indexOf('@', 1);
  return at === -1
    ? { scoped, name: leaf, selector: null }
    : { scoped, name: leaf.slice(0, at), selector: leaf.slice(at + 1).trim() };
}

function formatOverrideLine(spec, range, indent = '  ') {
  const key = /^[@"'`]|\s|:/.test(spec) ? JSON.stringify(spec) : spec;
  return `${indent}${key}: ${range}`;
}

function compareTriples(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function compareBounds(a, b) {
  const diff = compareTriples(a.version, b.version);
  if (diff !== 0) return diff;
  return Number(b.prerelease) - Number(a.prerelease);
}

function parseVersionToken(token) {
  const match =
    /^v?(\d+)(?:\.(\d+|x|X|\*))?(?:\.(\d+|x|X|\*))?(-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(token);
  if (!match) return null;
  const major = Number(match[1]);
  const minorWild = !match[2] || /^[xX*]$/.test(match[2]);
  const patchWild = minorWild || !match[3] || /^[xX*]$/.test(match[3]);
  return {
    version: [major, minorWild ? 0 : Number(match[2]), patchWild ? 0 : Number(match[3])],
    minorWild,
    patchWild,
    prerelease: Boolean(match[4]),
  };
}

function isWildcardMajor(token) {
  return /^v?[xX*](?:\.(?:\d+|[xX*]))?(?:\.(?:\d+|[xX*]))?$/.test(token);
}

function parseComparatorSet(set) {
  const trimmed = set.trim();
  if (!trimmed) return { valid: true, floor: null };
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(trimmed);
  if (hyphen) {
    const leftWild = isWildcardMajor(hyphen[1]);
    const rightWild = isWildcardMajor(hyphen[2]);
    const left = leftWild ? null : parseVersionToken(hyphen[1]);
    const right = rightWild ? null : parseVersionToken(hyphen[2]);
    if ((!leftWild && !left) || (!rightWild && !right)) return { valid: false, floor: null };
    return {
      valid: true,
      floor: left ? { version: left.version, prerelease: left.prerelease } : null,
    };
  }
  const tokens = trimmed.replace(/([<>]=?|\^|~>?|=)\s+/g, '$1').split(/\s+/);
  const comparators = [];
  const prereleaseTuples = new Set();
  for (const token of tokens) {
    if (isWildcardMajor(token)) continue;
    const match = /^(<=|<|>=|>|\^|~>|~|=)?(.+)$/.exec(token);
    if (!match) return { valid: false, floor: null };
    const op = match[1] ?? '';
    if (isWildcardMajor(match[2])) continue;
    const parsed = parseVersionToken(match[2]);
    if (!parsed) return { valid: false, floor: null };
    if (parsed.prerelease) prereleaseTuples.add(parsed.version.join('.'));
    comparators.push({ op, parsed });
  }
  let floor = null;
  for (const { op, parsed } of comparators) {
    if (op === '<' || op === '<=') continue;
    let bound;
    if (op === '>') {
      if (parsed.prerelease) {
        bound = { version: parsed.version, prerelease: true };
      } else {
        const next = parsed.minorWild
          ? [parsed.version[0] + 1, 0, 0]
          : parsed.patchWild
            ? [parsed.version[0], parsed.version[1] + 1, 0]
            : [parsed.version[0], parsed.version[1], parsed.version[2] + 1];
        bound = { version: next, prerelease: prereleaseTuples.has(next.join('.')) };
      }
    } else {
      bound = { version: parsed.version, prerelease: parsed.prerelease };
    }
    if (!floor || compareBounds(bound, floor) > 0) floor = bound;
  }
  return { valid: true, floor };
}

function parseSemverRange(range) {
  const raw = range.trim();
  const text = unquote(raw).trim();
  if (!text) return raw === '""' || raw === "''" ? { floor: null } : null;
  const branches = text.split(/\s*\|\|\s*/);
  let minFloor = null;
  let unbounded = false;
  for (const branch of branches) {
    const { valid, floor } = parseComparatorSet(branch);
    if (!valid) return null;
    if (!floor) unbounded = true;
    else if (!minFloor || compareBounds(floor, minFloor) < 0) minFloor = floor;
  }
  return { floor: unbounded ? null : minFloor };
}

function parseStableFloor(range) {
  return parseSemverRange(range)?.floor ?? null;
}

function parseUpperBoundOnly(selector) {
  if (!selector) return null;
  const match = /^(<=|<)\s*(\S+)$/.exec(selector.trim());
  if (!match) return null;
  const parsed = parseVersionToken(match[2]);
  if (!parsed || parsed.prerelease) return null;
  return { version: parsed.version, inclusive: match[1] === '<=' };
}

function selectorCovers(existingKey, existingSpec, localSpec, localParsed) {
  if (existingSpec.scoped && !localParsed.scoped) return false;
  if (existingKey === localSpec || existingSpec.selector === null) return true;
  if (localParsed.selector === null) return false;
  const existingUpper = parseUpperBoundOnly(existingSpec.selector);
  const localUpper = parseUpperBoundOnly(localParsed.selector);
  if (!existingUpper || !localUpper) return false;
  const diff = compareTriples(existingUpper.version, localUpper.version);
  if (diff !== 0) return diff > 0;
  return existingUpper.inclusive || !localUpper.inclusive;
}

function selectorOverlaps(existingSelector, localSelector) {
  if (existingSelector === null || localSelector === null) return true;
  const localUpper = parseUpperBoundOnly(localSelector);
  if (!localUpper) return true;
  const existingFloor = parseStableFloor(existingSelector);
  if (!existingFloor) return true;
  const diff = compareBounds(existingFloor, { version: localUpper.version, prerelease: false });
  return localUpper.inclusive ? diff <= 0 : diff < 0;
}

function analyzeOverrideValue(rawRange, packageName) {
  const raw = rawRange.trim();
  const text = unquote(raw).trim();
  if (!text) {
    return raw === '""' || raw === "''"
      ? { kind: 'semver', floor: null, aliasPrefix: '' }
      : { kind: 'skip' };
  }
  const alias = /^npm:((?:@[^/\s@]+\/)?[^/\s@]+)@(.+)$/.exec(text);
  const candidate = alias ? (alias[1] === packageName ? alias[2].trim() : null) : text;
  if (!candidate) return { kind: 'skip' };
  const parsed = parseSemverRange(candidate);
  if (!parsed) return { kind: 'skip' };
  return {
    kind: 'semver',
    floor: parsed.floor,
    aliasPrefix: alias ? `npm:${alias[1]}@` : '',
  };
}

function floorMeetsMinVersion(candidateFloor, requiredRange) {
  const required = parseStableFloor(requiredRange);
  if (!candidateFloor || !required) return false;
  return compareBounds(candidateFloor, required) >= 0;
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
  const match =
    /^(\s*)('(?:''|[^'])*'|"[^"\\]*(?:\\.[^"\\]*)*"|[^'"#\s][^:]*?)\s*:\s*(.+?)\s*$/.exec(text);
  if (!match) return null;
  const indent = match[1];
  const rawKey = match[2].trimEnd();
  const range = stripYamlComment(match[3]);
  if (!rawKey || !range) return null;
  return { indent, rawKey, key: unquote(rawKey), range };
}

function normalizeInlineOverrides(block) {
  const header = stripYamlComment(block.lines[0]);
  const inline = /^overrides:\s*\{(.*)\}$/.exec(header);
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
  const existingEntries = [];
  for (let i = 1; i < overridesBlock.lines.length; i += 1) {
    const parsed = parseOverrideEntry(overridesBlock.lines[i]);
    if (parsed && parsed.indent.length > 0) existingEntries.push({ index: i, ...parsed });
  }
  const mappingIndent = existingEntries[0]?.indent || '  ';
  const toAppend = [];
  for (const [spec, range] of entries) {
    const localParsed = splitOverrideSpec(spec);
    const matching = existingEntries.filter(
      (entry) => splitOverrideSpec(entry.key).name === localParsed.name,
    );
    let covered = false;
    for (const entry of matching) {
      const existingParsed = splitOverrideSpec(entry.key);
      const covers = selectorCovers(entry.key, existingParsed, spec, localParsed);
      const overlaps = covers || selectorOverlaps(existingParsed.selector, localParsed.selector);
      if (!overlaps) continue;
      if (covers) covered = true;
      const analyzed = analyzeOverrideValue(entry.range, localParsed.name);
      if (analyzed.kind === 'skip') continue;
      if (!floorMeetsMinVersion(analyzed.floor, range)) {
        overridesBlock.lines[entry.index] = `${entry.indent}${entry.rawKey}: ${analyzed.aliasPrefix}${range}`;
      }
    }
    if (!covered) {
      toAppend.push(formatOverrideLine(spec, range, mappingIndent));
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

import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { serializeAtResource } from '@cindy/maker-shared/composer-palette';
import {
  expandGhostCommand,
  formatGhostCommandInsertion,
  ghostCommandTokenLength,
  parseGhostCommandToken,
} from '@cindy/maker-shared/ghost-command';
import { normalizeSearchText } from '@cindy/maker-shared/search-text';
import type { ComposerPlugin } from './pluginCommands';
import type { AtResource } from './sessionControl';
import { readTriggerTextBeforeCaret } from './slashCommandEditor';

export type AtTriggerState =
  | { kind: 'at' | 'plugin'; query: string; from: number }
  | { kind: 'none' };

export const NO_AT_TRIGGER: AtTriggerState = { kind: 'none' };

export function atTriggersEqual(a: AtTriggerState, b: AtTriggerState): boolean {
  if (a.kind === 'none' || b.kind === 'none') return a.kind === b.kind;
  return a.kind === b.kind && a.from === b.from && a.query === b.query;
}

export function detectAtTrigger(state: EditorState): AtTriggerState {
  const text = readTriggerTextBeforeCaret(state);
  if (text === null) return NO_AT_TRIGGER;
  const at = /(?:^|\s)@([^\s"@]*)$/.exec(text);
  const query = at?.[1] ?? /(?:^|\s)[$＄¥￥](\S*)$/.exec(text)?.[1];
  if (query === undefined) return NO_AT_TRIGGER;
  const from = state.selection.from - query.length - 1;
  if (at) return { kind: 'at', query, from };
  // A lone sign inside a message is usually a price, and Enter must still send it.
  return query || from === 1 ? { kind: 'plugin', query, from } : NO_AT_TRIGGER;
}

export function placePluginCommand(
  tr: Transaction,
  run: { from: number; query: string },
  plugin: ComposerPlugin,
  roster: readonly ComposerPlugin[],
): Transaction {
  const command = formatGhostCommandInsertion(plugin, roster);
  if (!command) return tr;
  const caret = run.from + 1 + run.query.length;
  const next = tr.doc.resolve(caret).nodeAfter;
  const rest = next?.marks.length === 0 ? /^\S*/.exec(next.text ?? '')![0] : '';
  const typed = `$${run.query}${rest}`;
  // Completing in the middle of an existing command replaces all of it, but never an ordinary word.
  const whole = run.query && expandGhostCommand(typed, roster) !== typed;
  tr.delete(run.from, whole ? caret + rest.length : caret);
  const { schema } = tr.doc.type;
  // Only a command at the very start of a message is recognised, wherever it was typed.
  const first = tr.doc.firstChild;
  if (first?.type.name !== 'paragraph') {
    return tr.insert(0, schema.nodes.paragraph!.create(null, schema.text(command)));
  }
  const text = first.textBetween(0, first.content.size, undefined, '\n');
  const previous = parseGhostCommandToken(text);
  const lead = first.firstChild;
  const known =
    previous &&
    lead?.marks.length === 0 &&
    lead.nodeSize > ghostCommandTokenLength(previous) &&
    expandGhostCommand(text, roster) !== text;
  const end = known ? 2 + ghostCommandTokenLength(previous) : 1;
  // A space inside formatting does not count: its opening mark comes first in the sent text.
  const after = tr.doc.resolve(end).nodeAfter;
  const spaced = after?.marks.length === 0 && /^\s/.test(after.text ?? '\n');
  tr.replaceWith(1, end, schema.text(spaced ? command : `${command} `));
  if (run.from === 1) tr.setSelection(TextSelection.create(tr.doc, 2 + command.length));
  return tr;
}

function subsequenceMatches(value: string, query: string): boolean {
  let index = 0;
  for (const char of value) {
    if (char === query[index]) index += 1;
    if (index === query.length) return true;
  }
  return query.length === 0;
}

const HAS_NON_ASCII = /[\u0080-\uffff]/;
const OTHER_SPELLING_PENALTY = 0.5;

function rankAtResource(item: AtResource, typed: string, query: string): number {
  if (!query) return 0;
  const storedName = item.name.toLowerCase();
  const storedPath = item.relPath.toLowerCase();
  const storedRank = rankResourceText(storedName, storedPath, typed);
  const normalizedName = HAS_NON_ASCII.test(storedName) ? normalizeSearchText(storedName) : storedName;
  const normalizedPath = HAS_NON_ASCII.test(storedPath) ? normalizeSearchText(storedPath) : storedPath;
  if (storedName === normalizedName && storedPath === normalizedPath && typed === query) {
    return storedRank;
  }
  const rank = rankResourceText(normalizedName, normalizedPath, query);
  if (storedRank >= 0 && (rank < 0 || storedRank <= rank)) return storedRank;
  return rank < 0 ? rank : rank + OTHER_SPELLING_PENALTY;
}

function rankResourceText(name: string, path: string, query: string): number {
  if (name === query) return 0;
  if (name.startsWith(query)) return 1;
  if (name.includes(query)) return 2;
  if (path.includes(query)) return 3;
  if (subsequenceMatches(name, query)) return 4;
  return subsequenceMatches(path, query) ? 5 : -1;
}

export function atResourcesFromFiles(files: readonly string[]): AtResource[] {
  const found = new Map<string, AtResource>();
  for (const relPath of files) {
    const parts = relPath.split(/[\\/]/).filter(Boolean);
    for (let depth = 1; depth < parts.length; depth += 1) {
      const folder = parts.slice(0, depth).join('/');
      if (!found.has(folder)) {
        found.set(folder, { type: 'dir', name: parts[depth - 1]!, relPath: folder });
      }
    }
    found.set(relPath, { type: 'file', name: parts.at(-1) ?? relPath, relPath });
  }
  return [...found.values()];
}

export function filterAtResources(
  items: readonly AtResource[],
  rawQuery: string,
  limit: number,
): AtResource[] {
  const typed = rawQuery.toLowerCase().replace(/[\\/]+$/, '');
  const query = HAS_NON_ASCII.test(typed) ? normalizeSearchText(typed) : typed;
  return items
    .map((item, index) => ({ item, index, rank: rankAtResource(item, typed, query) }))
    .filter((entry) => entry.rank >= 0)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        a.item.relPath.split(/[\\/]/).length - b.item.relPath.split(/[\\/]/).length ||
        a.index - b.index,
    )
    .slice(0, limit)
    .map((entry) => entry.item);
}

export function atResourceText(item: AtResource): string {
  return `${serializeAtResource(item)} `;
}

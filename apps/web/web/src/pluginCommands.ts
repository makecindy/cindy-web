import {
  expandGhostCommand,
  formatGhostCommandInsertion,
  ghostCommandTokenLength,
  parseGhostCommandToken,
  splitGhostDirective,
  type GhostCommandSource,
  type GhostToolDecl,
} from '@cindy/maker-shared/ghost-command';
import { asRecord } from './record';

export type ComposerPlugin = GhostCommandSource & {
  manifest: { command: string };
};

function readTools(raw: unknown): GhostToolDecl[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.flatMap((entry): GhostToolDecl[] => {
    const tool = asRecord(entry);
    if (typeof tool?.name !== 'string' || typeof tool.description !== 'string') return [];
    const parameters = asRecord(tool.parameters);
    return [{ name: tool.name, description: tool.description, ...(parameters ? { parameters } : {}) }];
  });
}

export function parseComposerPlugins(raw: unknown): ComposerPlugin[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((value): ComposerPlugin[] => {
    const entry = asRecord(value);
    const manifest = asRecord(entry?.manifest);
    const { id, name, command } = manifest ?? {};
    if (!entry || typeof id !== 'string' || !id || typeof name !== 'string' || !name) return [];
    if (entry.enabled !== true || typeof command !== 'string') return [];
    const token = parseGhostCommandToken(`$${command}`);
    if (token?.word !== command || token.namespace) return [];
    const { namespace, iconDataUrl } = entry;
    const tools = readTools(manifest?.tools);
    return [
      {
        manifest: { id, name, command, ...(tools ? { tools } : {}) },
        enabled: true,
        ...(namespace === null || (typeof namespace === 'string' && namespace) ? { namespace } : {}),
        ...(typeof iconDataUrl === 'string' && iconDataUrl.startsWith('data:image/') ? { iconDataUrl } : {}),
      },
    ];
  });
}

export function filterComposerPlugins(
  plugins: readonly ComposerPlugin[],
  rawQuery: string,
): ComposerPlugin[] {
  const query = rawQuery.toLowerCase();
  const rank = (plugin: ComposerPlugin) => {
    const token = formatGhostCommandInsertion(plugin, plugins)!.slice(1).toLowerCase();
    if (token === query || plugin.manifest.command.toLowerCase() === query) return 0;
    if (token.startsWith(query)) return 1;
    return plugin.manifest.name.toLowerCase().includes(query) ? 2 : 3;
  };
  return plugins.filter((plugin) => rank(plugin) < 3).sort((a, b) => rank(a) - rank(b));
}

/** A quote, list, heading, table or code block, which only counts at the start of a line. */
const MARKDOWN_BLOCK = /^(?:[>|]|#{1,6}\s|[-*+]\s|\d+[.)]\s|```|~~~)/;

export type DraftChange = (draft: string) => string;

/** Names the plugin at the start of a draft, the only place where a command counts. Without a command it says so in words. */
export function leadDraftWithPlugin(
  plugin: ComposerPlugin | null,
  roster: readonly ComposerPlugin[],
  words: string,
): DraftChange {
  const command = plugin && formatGhostCommandInsertion(plugin, roster);
  if (!command) {
    return (draft) => {
      if (draft.startsWith(words.trimEnd())) return draft;
      return `${words}${MARKDOWN_BLOCK.test(draft) ? '\n\n' : ''}${draft}`;
    };
  }
  return (draft) => {
    const previous = parseGhostCommandToken(draft);
    const known = previous && expandGhostCommand(draft, roster) !== draft;
    const rest = known ? draft.slice(1 + ghostCommandTokenLength(previous)) : draft;
    const gap = MARKDOWN_BLOCK.test(rest) ? '\n\n' : /^\s/.test(rest) ? '' : ' ';
    return `${command}${gap}${rest}`;
  };
}

/** What `expandGhostCommand` adds when several plugins share a command; `splitGhostDirective` cannot read it. */
const AMBIGUOUS_DIRECTIVE = /\n\n(\[插件指令\] 用户以 \$(\S+) 显式点名插件，但[^\n]*不得自行挑选其中一个。)$/;

export function splitPluginCommand(text: string): { body: string; directive: string } | null {
  const token = parseGhostCommandToken(text);
  if (!token) return null;
  const split = splitGhostDirective(text);
  if (split) {
    return split.directive.kind === 'command' ? { body: split.body, directive: split.directive.raw } : null;
  }
  const ambiguous = AMBIGUOUS_DIRECTIVE.exec(text);
  return ambiguous?.[2] === token.word
    ? { body: text.slice(0, ambiguous.index), directive: ambiguous[1]! }
    : null;
}

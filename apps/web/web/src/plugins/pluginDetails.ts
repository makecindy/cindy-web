import { PLUGIN_COLLECTION } from '@cindy/device-link';
import { api } from '../api';
import { createPluginClientDescriptor, invokePluginAction, type PluginApiPort } from './pluginClient';

/** What a plugin says about itself, in the language of the request where the computer has it. */
export interface PluginDetails {
  hasReadme: boolean;
  /** Whether the user can choose the model and permissions of the tasks that it creates. */
  hasTaskSettings: boolean;
  tools: { name: string; description: string }[];
  permissions: { title: string; description: string }[];
}

export interface PluginReadme {
  path: string;
  markdown: string;
  /** The pictures of the package that the text shows, as data URLs by their path in it. */
  images: ReadonlyMap<string, string>;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

function entries(value: unknown, nameKey: string): { name: string; description: string }[] {
  return (Array.isArray(value) ? value : []).flatMap((raw) => {
    const name = text(asRecord(raw)?.[nameKey]);
    return name ? [{ name, description: text(asRecord(raw)?.description) }] : [];
  });
}

/** Null when the computer does not tell, as an older one. */
export async function loadPluginDetails(
  deviceId: string,
  pluginId: string,
  opts: { locale: string; port?: Pick<PluginApiPort, 'remoteResourceGet'> },
): Promise<PluginDetails | null> {
  const resource = await (opts.port ?? api).remoteResourceGet(deviceId, {
    client: createPluginClientDescriptor(opts.locale),
    ref: { collectionId: PLUGIN_COLLECTION, kind: 'plugin', id: pluginId },
  });
  const data = asRecord(resource?.blocks?.find((block) => block.id === 'capabilities')?.data);
  if (!data) return null;
  return {
    hasReadme: data.readme === true,
    hasTaskSettings: data.tasks === true,
    tools: entries(data.tools, 'name'),
    permissions: entries(data.permissions, 'title').map(({ name, description }) => ({ title: name, description })),
  };
}

const PICTURE_RE = /^data:image\/(?:png|jpeg|webp|gif);base64,/;

export async function loadPluginReadme(
  deviceId: string,
  pluginId: string,
  opts: { locale: string; port?: Pick<PluginApiPort, 'remoteResourceInvoke'> },
): Promise<PluginReadme | null> {
  const raw = await invokePluginAction(deviceId, pluginId, 'readme:get', {}, opts);
  if (raw === null) return null;
  const { path, markdown, images } = asRecord(raw) ?? {};
  if (typeof path !== 'string' || typeof markdown !== 'string') throw new Error('Unreadable plugin introduction');
  const pictures = Object.entries(asRecord(images) ?? {}).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && PICTURE_RE.test(entry[1]),
  );
  return { path, markdown, images: new Map(pictures) };
}

const PACKAGE = 'https://package.invalid/';

/** The picture that the text means, or null when it is not one of the package. */
export function findReadmePicture({ path, images }: PluginReadme, src: string): string | null {
  try {
    const url = new URL(src, PACKAGE + path.split('/').map(encodeURIComponent).join('/'));
    return url.href.startsWith(PACKAGE) ? (images.get(decodeURIComponent(url.pathname.slice(1))) ?? null) : null;
  } catch {
    return null;
  }
}

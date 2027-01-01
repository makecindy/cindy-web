import {
  MAX_ATTACHMENTS,
  categorizeAttachment,
  extractFileExt,
  isAbsoluteDevicePath,
  isWithinOssAttachmentLimit,
  mimeTypeForAttachment,
  uploadExtForName,
  type NaraSerializedAttachment,
} from '../attachments';
import type { MessageKey } from '../i18n';
import { base64ToUint8Array } from '../net/browserCrypto';
import { isRecord } from '../record';
import { flattenMessage } from '../transcript/flatten';
import { parseMessageContent } from '../transcript/contentParsing';
import type { TranscriptUserFile, TranscriptUserImage } from '../transcriptModel';
import type { RawMessage } from '../types';

export interface MessageAttachments {
  onDevice: NaraSerializedAttachment[];
  inline: File[];
  problem: MessageKey | null;
}

function imageOnDevice(image: TranscriptUserImage): NaraSerializedAttachment | null {
  const { url, name, sha256 = '', size = 0 } = image;
  if (!/^(cindy-media|xdt-image):\/\//.test(url) && !isAbsoluteDevicePath(url)) return null;
  const ext = extractFileExt(name) || `.${uploadExtForName('', image.mimeType ?? 'image/png')}`;
  return {
    id: url,
    name,
    originalName: name,
    path: url,
    url,
    ext,
    size,
    sha256,
    category: 'image',
    mimeType: image.mimeType ?? mimeTypeForAttachment(ext, 'image'),
    pathOrigin: 'desktop-host',
  };
}

function fileOnDevice({ path, name, sha256 = '', size = 0 }: TranscriptUserFile) {
  if (!isAbsoluteDevicePath(path)) return null;
  const ext = extractFileExt(name);
  const category = categorizeAttachment(name);
  const mimeType = mimeTypeForAttachment(ext, category);
  return { id: path, name, originalName: name, path, ext, size, sha256, category, mimeType };
}

function inlineImage({ url, name }: TranscriptUserImage): File | null {
  const [, type, base64] = /^data:(image\/[^;,]+);base64,(.+)$/s.exec(url) ?? [];
  if (!type || !base64) return null;
  try {
    const bytes = base64ToUint8Array(base64) as Uint8Array<ArrayBuffer>;
    if (!isWithinOssAttachmentLimit(bytes.length)) return null;
    // An image without a name of its own was named after its data.
    const label = url.endsWith(name) ? 'image' : name;
    return new File([bytes], extractFileExt(label) ? label : `${label}.${uploadExtForName('', type)}`, { type });
  } catch {
    return null;
  }
}

function countAttachments({ role, content }: RawMessage): number {
  const parsed = parseMessageContent(role, content);
  if (Array.isArray(parsed)) {
    return parsed.filter((item) => isRecord(item) && (item.type === 'image' || item.type === 'file')).length;
  }
  if (!isRecord(parsed)) return 0;
  return [parsed.images, parsed.files].flatMap((list) => (Array.isArray(list) ? list : [])).length;
}

export function readMessageAttachments(
  messages: readonly RawMessage[],
  clientIds: readonly string[],
): MessageAttachments {
  const onDevice = new Map<string, NaraSerializedAttachment>();
  const inline: File[] = [];
  let lost = clientIds.some((id) => !messages.some((message) => message.clientId === id));
  for (const message of messages) {
    if (!message.clientId || !clientIds.includes(message.clientId)) continue;
    let left = countAttachments(message);
    for (const event of flattenMessage(message, 0)) {
      if (event.kind !== 'user') continue;
      for (const image of event.images ?? []) {
        const kept = imageOnDevice(image);
        const file = kept ? null : inlineImage(image);
        if (kept) onDevice.set(kept.path, kept);
        else if (file) inline.push(file);
        else continue;
        left -= 1;
      }
      for (const file of event.files ?? []) {
        const kept = fileOnDevice(file);
        if (!kept) continue;
        onDevice.set(kept.path, kept);
        left -= 1;
      }
    }
    if (left > 0) lost = true;
  }
  return {
    onDevice: [...onDevice.values()],
    inline,
    problem: lost
      ? 'messageTools.attachmentsUnsupported'
      : onDevice.size + inline.length > MAX_ATTACHMENTS
        ? 'composer.attachErrLimit'
        : null,
  };
}

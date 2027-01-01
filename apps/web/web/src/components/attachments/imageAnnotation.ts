import {
  annotationStrokeWidth,
  drawAnnotationStrokes,
  summarizeAnnotationRegions,
  type AnnotationPoint,
  type AnnotationStroke,
} from '@cindy/maker-shared/image-annotation';
import type { RichMark } from '@cindy/maker-shared/rich-answer';
import { markFileAnnotated } from '../../attachments';

/** Longest edge of an annotated picture, as on Cindy Mobile. */
export const ANNOTATION_MAX_EDGE = 4096;
const UNSUPPORTED_TYPE_RE = /^image\/(?:gif|svg\+xml)\b/i;
const UNSUPPORTED_NAME_RE = /\.(?:gif|svgz?)$/i;

/** One still picture is drawn on, so animations and vector files are left out, as on Mobile. */
export function canAnnotateImage(name: string, mimeType?: string): boolean {
  if (mimeType) return /^image\//i.test(mimeType) && !UNSUPPORTED_TYPE_RE.test(mimeType);
  return !UNSUPPORTED_NAME_RE.test(name);
}

/** An animated picture plays in the editor, but only one frame of it could be sent. */
export async function isAnimatedImage(source: Blob): Promise<boolean> {
  const read = async (start: number, end: number) =>
    new DataView(await source.slice(start, end).arrayBuffer());
  const text = (view: DataView, start: number, end: number) =>
    String.fromCharCode(...new Uint8Array(view.buffer).slice(start, end));
  const head = await read(0, 21);
  if (text(head, 8, 16) === 'WEBPVP8X') return head.byteLength > 20 && (head.getUint8(20) & 2) !== 0;
  if (text(head, 0, 3) === 'GIF' || text(head, 4, 12) === 'ftypavis') return true;
  if (text(head, 1, 4) !== 'PNG') return false;
  // An animation announces itself in a chunk before the pixels.
  for (let offset = 8; offset + 8 <= source.size; ) {
    const chunk = await read(offset, offset + 8);
    const kind = text(chunk, 4, 8);
    if (kind === 'acTL') return true;
    if (kind === 'IDAT') return false;
    offset += 12 + chunk.getUint32(0);
  }
  return false;
}

/** The marks as the strokes that Desktop and Mobile burn into a picture and describe to the model. */
export function marksToStrokes(
  marks: readonly RichMark[],
  width: number,
  height: number,
): AnnotationStroke[] {
  const lineWidth = annotationStrokeWidth(width, height);
  const line = (...points: [number, number][]): AnnotationStroke => ({
    points: points.map(([x, y]): AnnotationPoint => ({ x, y })),
  });
  return marks.flatMap((mark) => {
    const { x, y } = mark;
    if (mark.type === 'brush') return [line(...(mark.points ?? []))];
    if (mark.type === 'box') {
      const right = x + (mark.w ?? 0);
      const bottom = y + (mark.h ?? 0);
      return [line([x, y], [right, y], [right, bottom], [x, bottom], [x, y])];
    }
    if (mark.type === 'point') return [line([x, y])];
    const x2 = mark.x2 ?? x;
    const y2 = mark.y2 ?? y;
    const angle = Math.atan2((y2 - y) * height, (x2 - x) * width);
    const wing = (side: 1 | -1): [number, number] => [
      x2 - (Math.cos(angle - side * 0.45) * lineWidth * 6) / width,
      y2 - (Math.sin(angle - side * 0.45) * lineWidth * 6) / height,
    ];
    return [line([x, y], [x2, y2]), line(wing(1), [x2, y2], wing(-1))];
  });
}

function annotatedName(name: string, type: string): string {
  const base = name.replace(/\.[a-z0-9]{1,5}$/i, '').trim() || 'image';
  return `${base}-annotated.${type === 'image/jpeg' ? 'jpg' : 'png'}`;
}

/** Draws the marks on a copy of the picture; `source` itself is only read. */
export async function burnAnnotation(
  source: Blob,
  name: string,
  marks: readonly RichMark[],
): Promise<File> {
  const bitmap = await createImageBitmap(source);
  try {
    const scale = Math.min(1, ANNOTATION_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Canvas is unavailable');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const strokes = marksToStrokes(marks, canvas.width, canvas.height);
    drawAnnotationStrokes(context, strokes, canvas.width, canvas.height);
    const type = /^image\/jpe?g\b/i.test(source.type) ? 'image/jpeg' : 'image/png';
    const blob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, type, 0.92);
    });
    if (!blob || blob.size === 0) throw new Error('The picture could not be encoded');
    const file = new File([blob], annotatedName(name, type), { type });
    markFileAnnotated(file, summarizeAnnotationRegions(strokes));
    return file;
  } finally {
    bitmap.close();
  }
}

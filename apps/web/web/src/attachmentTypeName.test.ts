import { expect, it } from 'vitest';
import { attachmentTypeName } from './attachments';

it.each([
  ['模型', '/work/model.glb', 'model.glb'],
  ['Flow', 'C:\\work\\flow.drawio', 'flow.drawio'],
  ['Report', '/work/q4.pdf', 'q4.pdf'],
  ['scene.glb', '/cache/a1b2c3.pdf', 'scene.glb'],
  ['Backup', '/work/backup.bin', 'Backup'],
])('reads the type of %s at %s from %s', (name, path, typeName) => {
  expect(attachmentTypeName(name, path)).toBe(typeName);
});

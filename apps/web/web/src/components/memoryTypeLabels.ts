import type { MakerMemoryRemoteType } from '@cindy/maker-shared/maker-memory-remote';
import type { MessageKey } from '../i18n';

export const MEMORY_TYPE_LABEL_KEYS: Record<MakerMemoryRemoteType, MessageKey> = {
  user: 'buddy.settings.memory.typeUser',
  feedback: 'buddy.settings.memory.typeFeedback',
  project: 'buddy.settings.memory.typeProject',
  reference: 'buddy.settings.memory.typeReference',
};

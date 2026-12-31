import {
  asRecord,
  botRef,
  BuddySettingsError,
  defaultTransport,
  findActionForBlock,
  fitsStructuredLimit,
  fullClient,
  invokeStructured,
  readString,
  TEAMMATES_COLLECTION_ID,
  type BuddySettingsTransport,
} from './buddySettings';

export const BUDDY_SKILL_NAME_MAX = 64;
export const BUDDY_SKILL_DESCRIPTION_MAX = 280;

export interface BuddySkillSummary {
  slug: string;
  name: string;
  description: string;
  updatedAt: string;
  enabled: boolean;
}

export interface BuddySkillDetail extends BuddySkillSummary {
  body: string;
}

export type BuddySkillDraft = Pick<BuddySkillDetail, 'name' | 'description' | 'body'>;

function parseSkill(raw: unknown): BuddySkillSummary | null {
  const rec = asRecord(raw);
  const slug = readString(rec.slug);
  if (!slug) return null;
  return {
    slug,
    name: readString(rec.name) || slug,
    description: readString(rec.description),
    updatedAt: readString(rec.updatedAt),
    enabled: rec.enabled !== false,
  };
}

function saveArgs(skill: BuddySkillDetail, draft: BuddySkillDraft) {
  return { slug: skill.slug, ...draft, expectedUpdatedAt: skill.updatedAt };
}

export function isBuddySkillWithinLimit(skill: BuddySkillDetail, draft: BuddySkillDraft): boolean {
  return fitsStructuredLimit('skills.save', saveArgs(skill, draft));
}

export async function listBuddySkills(
  deviceId: string,
  botId: string,
  locale = 'en',
  transport: BuddySettingsTransport = defaultTransport(),
): Promise<BuddySkillSummary[]> {
  const raw = await invokeStructured(deviceId, 'capabilities.catalog', botId, {}, locale, transport);
  const personal = asRecord(raw).personal;
  if (!Array.isArray(personal)) throw new BuddySettingsError('INTERNAL', 'Invalid skill list');
  return personal.flatMap((item) => parseSkill(item) ?? []);
}

/** Null when the skill no longer exists. */
export async function readBuddySkill(
  deviceId: string,
  botId: string,
  slug: string,
  locale = 'en',
  transport: BuddySettingsTransport = defaultTransport(),
): Promise<BuddySkillDetail | null> {
  const raw = await invokeStructured(deviceId, 'skills.read', botId, { slug }, locale, transport);
  if (raw === null) return null;
  const skill = parseSkill(raw);
  if (!skill) throw new BuddySettingsError('INTERNAL', 'Invalid skill');
  return { ...skill, body: readString(asRecord(raw).body) };
}

export async function saveBuddySkill(
  deviceId: string,
  botId: string,
  skill: BuddySkillDetail,
  draft: BuddySkillDraft,
  locale = 'en',
  transport: BuddySettingsTransport = defaultTransport(),
): Promise<void> {
  await invokeStructured(deviceId, 'skills.save', botId, saveArgs(skill, draft), locale, transport);
}

export async function setBuddySkillEnabled(
  deviceId: string,
  botId: string,
  slug: string,
  enabled: boolean,
  locale = 'en',
  transport: BuddySettingsTransport = defaultTransport(),
): Promise<void> {
  await invokeStructured(deviceId, 'skills.setEnabled', botId, { slug, enabled }, locale, transport);
}

/**
 * Deletes only what the user looked at. The settings page hands out a removal that the computer
 * refuses once the skill changes, while the plain operation deletes whatever is there. Very long
 * skills have no such removal.
 */
export async function deleteBuddySkill(
  deviceId: string,
  botId: string,
  skill: BuddySkillDetail,
  locale = 'en',
  transport: BuddySettingsTransport = defaultTransport(),
): Promise<void> {
  const ref = botRef(`settings:${botId}/skills/${skill.slug}`);
  const client = fullClient(locale);
  const page = await transport.remoteResourceGet(deviceId, { ref, client });
  const current = await readBuddySkill(deviceId, botId, skill.slug, locale, transport);
  if (!current) return;
  if (current.updatedAt !== skill.updatedAt) {
    throw new BuddySettingsError('CONFLICT', 'Skill changed on another device');
  }
  const removal = findActionForBlock(page, 'remove')?.action;
  if (!removal || removal.disabled) {
    throw new BuddySettingsError('PRECONDITION_FAILED', 'Skill cannot be deleted remotely');
  }
  await transport.remoteResourceInvoke(deviceId, {
    client,
    collectionId: TEAMMATES_COLLECTION_ID,
    actionId: removal.id,
    resourceRef: ref,
    input: {},
  });
}

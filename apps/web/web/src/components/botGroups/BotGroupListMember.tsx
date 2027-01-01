import { useEffect, useRef, useState } from 'react';
import type { BotGroupMemberView } from '@cindy/maker-shared/botGroupChat';
import { chatGroupHumanDisplayName } from '@cindy/maker-shared/botGroupPresentation';
import { useI18n } from '../../i18n';
import { BotIdentityAvatar } from '../BuddyAvatar';

const EAGER_AVATAR_ROWS = 16;

type VisibilityCallback = () => void;

let sharedObserver: IntersectionObserver | null = null;
let sharedObserverCtor: typeof IntersectionObserver | null = null;
const observedTargets = new Map<Element, VisibilityCallback>();

function getSharedObserver(): IntersectionObserver | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  if (sharedObserver && sharedObserverCtor === IntersectionObserver) return sharedObserver;
  sharedObserver?.disconnect();
  sharedObserverCtor = IntersectionObserver;
  sharedObserver = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const onVisible = observedTargets.get(entry.target);
      if (!onVisible) continue;
      observedTargets.delete(entry.target);
      sharedObserver?.unobserve(entry.target);
      onVisible();
    }
    if (observedTargets.size === 0 && sharedObserver) {
      sharedObserver.disconnect();
      sharedObserver = null;
      sharedObserverCtor = null;
    }
  });
  return sharedObserver;
}

function observeAvatarTarget(el: Element, onVisible: VisibilityCallback): () => void {
  const observer = getSharedObserver();
  if (!observer) {
    onVisible();
    return () => undefined;
  }
  observedTargets.set(el, onVisible);
  observer.observe(el);
  return () => {
    if (observedTargets.get(el) === onVisible) {
      observedTargets.delete(el);
      observer.unobserve(el);
      if (observedTargets.size === 0 && sharedObserver === observer) {
        observer.disconnect();
        sharedObserver = null;
        sharedObserverCtor = null;
      }
    }
  };
}

export function BotGroupListAvatar({
  member,
  index,
  executorId,
  hostOnline,
  size,
}: {
  member: BotGroupMemberView;
  index: number;
  executorId: string | null;
  hostOnline: boolean;
  size: number;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const [seen, setSeen] = useState(
    () => index < EAGER_AVATAR_ROWS || typeof IntersectionObserver === 'undefined',
  );
  const visible = seen || index < EAGER_AVATAR_ROWS || typeof IntersectionObserver === 'undefined';

  useEffect(() => {
    if (visible || !ref.current) return undefined;
    return observeAvatarTarget(ref.current, () => setSeen(true));
  }, [visible]);

  return (
    <span ref={ref} className="nara-bg-list-avatar">
      <BotIdentityAvatar
        identity={{
          name: chatGroupHumanDisplayName(member),
          ...(visible ? { avatar: member.avatar, avatarUrl: member.avatarUrl } : {}),
          avatarColor: member.avatarColor,
          executorId: member.homeDeviceId || executorId,
          executorOnline: hostOnline,
        }}
        size={size}
      />
    </span>
  );
}

export function BotGroupListName({ member }: { member: BotGroupMemberView }) {
  const nickname = member.nickname?.trim();
  const fullName = member.displayName?.trim();
  return (
    <>
      {chatGroupHumanDisplayName(member)}
      {nickname && fullName && fullName !== nickname && (
        <span className="nara-bg-member-full-name">{fullName}</span>
      )}
    </>
  );
}

export function BotGroupMemberBadges({
  member,
  organizerBotId,
}: {
  member: BotGroupMemberView;
  organizerBotId?: string | null;
}) {
  const { t } = useI18n();
  const badges: Array<{ label: string; tone?: 'accent' | 'muted' | 'external' }> = [];
  if (member.assistant) {
    badges.push({ label: t('botGroup.role.assistant'), tone: 'accent' });
  } else if (member.actorKind === 'bot') {
    badges.push({
      label:
        organizerBotId === member.botId ? t('botGroup.role.organizer') : t('botGroup.role.buddy'),
    });
  } else if (member.role === 'owner') {
    badges.push({ label: t('botGroup.role.creator') });
  } else if (member.role === 'admin') {
    badges.push({ label: t('botGroup.role.admin') });
  }
  if (member.external) {
    badges.push({ label: t('botGroup.external'), tone: 'external' });
  }
  if (member.status === 'paused') {
    badges.push({ label: t('botGroup.memberStatus.paused'), tone: 'muted' });
  } else if (member.status !== 'active') {
    badges.push({ label: t('botGroup.memberStatus.unavailable'), tone: 'muted' });
  }
  if (badges.length === 0) return null;
  return (
    <span className="nara-bg-member-badges">
      {badges.map((badge) => (
        <span
          key={badge.label}
          className={`nara-bg-member-badge ${badge.tone ? `is-${badge.tone}` : ''}`}
        >
          {badge.label}
        </span>
      ))}
    </span>
  );
}

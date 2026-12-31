import { useContext } from 'react';
import { BookOpen, Brain, ChevronRight } from 'lucide-react';
import { botLearningRows, type BotLearningReceipt } from '@cindy/maker-shared/bot-learning';
import { useI18n, type MessageKey } from '../i18n';
import { BuddyLookupContext } from '../messageLinks';
import { formatNaraUrl } from '../router';
import { NaraLink } from './NaraLink';

function labelKey(row: BotLearningReceipt): MessageKey {
  if (row.kind === 'memory') return 'message.learned.memory';
  return row.action === 'created' ? 'message.learned.skillCreated' : 'message.learned.skillUpdated';
}

/** What a reply saved. Only the buddy's own memories have a page here, so the other rows are plain text. */
export function LearnedNotes({
  learned,
  executorId,
  isBuddyThread,
  companionId,
}: {
  learned: readonly BotLearningReceipt[];
  executorId: string;
  isBuddyThread: boolean;
  companionId?: string | null;
}) {
  const { t } = useI18n();
  const buddies = useContext(BuddyLookupContext);
  const memories = learned.filter((item) => item.kind === 'memory');
  const skills = learned.filter((item) => item.kind === 'skill');
  const own = isBuddyThread ? memories.filter((item) => item.scope !== 'user') : [];
  const rows = isBuddyThread
    ? [
        ...botLearningRows(own),
        ...botLearningRows(memories.filter((item) => item.scope === 'user')),
        ...botLearningRows(skills.filter((item) => item.action === 'created')),
        ...botLearningRows(skills.filter((item) => item.action === 'updated')),
      ]
    : botLearningRows(memories);
  if (rows.length === 0) return null;

  const buddy =
    own.length > 0 && companionId
      ? buddies.find((entry) =>
          (entry.memberKeys?.length ? entry.memberKeys : [entry]).some(
            (member) => member.executorId === executorId && member.botId === companionId,
          ),
        )
      : undefined;
  const memoryHref = buddy
    ? formatNaraUrl(
        { kind: 'buddy-settings', buddyId: buddy.id, section: 'memory', deviceId: executorId },
        window.location.search,
      )
    : null;

  return (
    <div className="nara-learned-notes">
      {rows.map((row, index) => {
        const Icon = row.kind === 'memory' ? Brain : BookOpen;
        const label = t(labelKey(row), { title: row.title });
        const body = (
          <>
            <Icon size={13} strokeWidth={1.8} aria-hidden="true" />
            <span>{label}</span>
          </>
        );
        return memoryHref && index === 0 ? (
          <NaraLink key={index} href={memoryHref} className="nara-learned-note">
            {body}
            <ChevronRight size={13} strokeWidth={1.8} aria-hidden="true" />
          </NaraLink>
        ) : (
          <div key={index} className="nara-learned-note">
            {body}
          </div>
        );
      })}
    </div>
  );
}

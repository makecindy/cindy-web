import { useEffect, useRef, useState, type InputHTMLAttributes } from 'react';
import {
  limitBotGroupTopicTitleEdit,
  normalizeBotGroupTopicTitle,
  type BotGroupMessageView,
} from '@cindy/maker-shared/botGroupChat';
import { useI18n } from '../../i18n';
import type { BotGroupUserErrorKey } from '../../net/botGroups';
import { ActionModal } from '../ActionModal';

export function BotGroupTopicTitleInput({
  value,
  onValueChange,
  onCompositionStart,
  onCompositionEnd,
  ...rest
}: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
}) {
  const composedOverRef = useRef('');
  return (
    <input
      {...rest}
      type="text"
      value={value}
      onChange={(event) => {
        const next = event.target.value;
        const composing = (event.nativeEvent as Partial<InputEvent>).isComposing;
        onValueChange(composing ? next : limitBotGroupTopicTitleEdit(next, value));
      }}
      onCompositionStart={(event) => {
        composedOverRef.current = value;
        onCompositionStart?.(event);
      }}
      onCompositionEnd={(event) => {
        onValueChange(
          limitBotGroupTopicTitleEdit(event.currentTarget.value, composedOverRef.current),
        );
        onCompositionEnd?.(event);
      }}
    />
  );
}

export function BotGroupRenameTopicDialog({
  message,
  errorKey,
  onRename,
  onClose,
}: {
  message: BotGroupMessageView;
  errorKey: BotGroupUserErrorKey | null;
  onRename: (title: string) => Promise<boolean>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [title, setTitle] = useState(message.title ?? '');
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const mountedRef = useRef(true);
  const next = normalizeBotGroupTopicTitle(title);

  useEffect(() => {
    mountedRef.current = true;
    formRef.current?.querySelector('input')?.select();
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const submit = async () => {
    if (!next || saving) return;
    if (next === message.title) {
      onClose();
      return;
    }
    setSaving(true);
    setFailed(false);
    const renamed = await onRename(next);
    if (!mountedRef.current) return;
    setSaving(false);
    if (renamed) onClose();
    else setFailed(true);
  };

  return (
    <ActionModal
      variant="confirm"
      title={t('botGroup.topic.rename')}
      titleId="nara-bg-rename-topic-title"
      closeDisabled={saving}
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="nara-btn-secondary"
            disabled={saving}
            onClick={onClose}
          >
            {t('common.cancel')}
          </button>
          <button
            type="submit"
            form="nara-bg-rename-topic"
            className="nara-btn-primary"
            disabled={saving || !next}
          >
            {saving && <span className="nara-working-light" aria-hidden="true" />}
            {t('common.save')}
          </button>
        </>
      }
    >
      <form
        id="nara-bg-rename-topic"
        ref={formRef}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <BotGroupTopicTitleInput
          className="nara-input"
          value={title}
          disabled={saving}
          aria-label={t('botGroup.topic.name')}
          placeholder={t('botGroup.topic.name')}
          onValueChange={setTitle}
        />
        {failed && (
          <p className="nara-plugin-dialog-error" role="alert">
            {t(errorKey ?? 'botGroup.error.actionFailed')}
          </p>
        )}
      </form>
    </ActionModal>
  );
}

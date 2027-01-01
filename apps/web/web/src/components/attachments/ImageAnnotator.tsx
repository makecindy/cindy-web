import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { MessageSquarePlus, X } from 'lucide-react';
import {
  richMarks,
  richMarksValue,
  type RichData,
  type RichNode,
} from '@cindy/maker-shared/rich-answer';
import '../../rich-answer.css';
import { backLayers } from '../../app/backLayers';
import { MAX_ATTACHMENTS } from '../../attachments';
import { useI18n, type MessageKey } from '../../i18n';
import { ActionModal } from '../ActionModal';
import { AnnotateCanvas } from '../RichAnnotate';
import { Spinner } from '../Spinner';
import { burnAnnotation } from './imageAnnotation';

const NODE: RichNode = {
  id: 'image',
  kind: 'annotate',
  props: { tools: ['brush', 'box', 'arrow'] },
  children: [],
};

/** Room for the picture under the header and the tools, which wrap on a narrow screen. */
const stageRoom = () =>
  Math.max(200, window.innerHeight - (window.innerWidth <= 600 ? 220 : 150));

/** The answer components' annotation canvas over an image that is open in the viewer. */
export function ImageAnnotator({
  name,
  source,
  requestCloseRef,
  onCancel,
  onSubmit,
}: {
  name: string;
  source: Blob;
  /** Filled with what closing the viewer has to go through while a drawing is open. */
  requestCloseRef: RefObject<(() => void) | null>;
  onCancel: () => void;
  /** Takes the annotated copy; false when the message has no room for it. */
  onSubmit?: (file: File) => boolean;
}) {
  const { t } = useI18n();
  const [url, setUrl] = useState<string | null>(null);
  const [value, setValue] = useState<RichData>([]);
  const [room, setRoom] = useState(stageRoom);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const openRef = useRef(true);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const keepRef = useRef<HTMLButtonElement | null>(null);
  // Exactly what the canvas shows, which thins out the points of a stroke.
  const marks = useMemo(() => richMarks(value), [value]);
  const drawn = marks.length > 0;

  const requestClose = () => {
    if (busy) return;
    if (drawn) setAsking(true);
    else onCancel();
  };
  const requestCloseLatest = useRef(requestClose);
  requestCloseLatest.current = requestClose;

  useEffect(() => {
    openRef.current = true;
    requestCloseRef.current = () => requestCloseLatest.current();
    return () => {
      openRef.current = false;
      requestCloseRef.current = null;
    };
  }, [requestCloseRef]);

  useEffect(() => {
    const objectUrl = URL.createObjectURL(source);
    setUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [source]);

  useEffect(() => {
    if (url) canvasRef.current?.querySelector<HTMLElement>('.rich-annotate')?.focus();
  }, [url]);

  useEffect(() => {
    const measure = () => setRoom(stageRoom());
    // App shortcuts listen on the window and could leave the page with the drawing.
    const keepKeys = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
    };
    window.addEventListener('resize', measure);
    document.addEventListener('keydown', keepKeys);
    return () => {
      window.removeEventListener('resize', measure);
      document.removeEventListener('keydown', keepKeys);
    };
  }, []);

  useEffect(() => {
    if (!drawn) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    // Going back asks as well, on wide screens too.
    const release = backLayers().open(() => requestCloseLatest.current());
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      release();
    };
  }, [drawn]);

  const submit = async () => {
    if (!onSubmit || busy || !drawn) return;
    setBusy(true);
    setError(null);
    try {
      const file = await burnAnnotation(source, name, marks);
      // Another task may have taken the page meanwhile; the picture is not for that one.
      if (openRef.current && !onSubmit(file)) setError('composer.attachErrLimit');
    } catch {
      setError('composer.imageAnnotateFailed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="nara-lightbox-header">
        <span className="nara-lightbox-title">{name}</span>
        <div className="nara-lightbox-actions">
          <button
            type="button"
            className="nara-lightbox-action"
            disabled={!drawn || busy || !onSubmit}
            onClick={() => void submit()}
            title={t('workspace.files.addToMessage')}
            aria-label={t('workspace.files.addToMessage')}
          >
            {busy ? <Spinner size={15} /> : <MessageSquarePlus size={15} />}
          </button>
          <button
            type="button"
            className="nara-lightbox-close"
            disabled={busy}
            onClick={requestClose}
            title={t('composer.imageAnnotateCancel')}
            aria-label={t('composer.imageAnnotateCancel')}
          >
            <X size={16} />
          </button>
        </div>
      </div>
      <div ref={canvasRef} className="rich-answer-body nara-lightbox-annotate" inert={busy}>
        {url && (
          <AnnotateCanvas
            node={NODE}
            url={url}
            value={value}
            maxHeight={room}
            onChange={(next) => setValue(richMarksValue(next))}
          />
        )}
      </div>
      {error && (
        <p className="nara-lightbox-note" role="alert">
          {t(error, { max: MAX_ATTACHMENTS })}
        </p>
      )}
      {asking && (
        <ActionModal
          variant="confirm"
          title={t('composer.imageAnnotateDiscardTitle')}
          ariaLabel={t('composer.imageAnnotateDiscardTitle')}
          initialFocusRef={keepRef}
          onClose={() => setAsking(false)}
          footer={
            <>
              <button
                ref={keepRef}
                type="button"
                className="nara-confirm-pill-cancel"
                onClick={() => setAsking(false)}
              >
                {t('composer.imageAnnotateKeep')}
              </button>
              <button type="button" className="nara-confirm-pill-danger" onClick={onCancel}>
                {t('composer.imageAnnotateDiscard')}
              </button>
            </>
          }
        >
          <p className="nara-confirm-dialog-desc">{t('composer.imageAnnotateDiscardBody')}</p>
        </ActionModal>
      )}
    </>
  );
}

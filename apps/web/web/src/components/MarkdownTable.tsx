import { createContext, useContext, useRef, type MouseEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { prefersReducedMotion } from '../frameClock';
import { useI18n } from '../i18n';
import { useHorizontalScrollStrip } from '../useHorizontalScrollStrip';

export const MarkdownWrittenLengthContext = createContext<number | null>(null);

function endOffset(node: unknown): number {
  const { position } = (node ?? {}) as { position?: { end?: { offset?: number } } };
  return position?.end?.offset ?? 0;
}

const WORD_EM = 10;
const PHRASE_EM = 14;
const SENTENCE_EM = 60;
const NARROW_CHAR_EM = 0.55;
const WIDE_CHAR_RE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]/u;

/** Width of the longest line in a cell, read only until it is past `room`. */
function contentEm(cell: unknown, room: number): number {
  let line = 0;
  let widest = 0;
  const read = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const { type, value, tagName, children } = node as {
      type?: unknown;
      value?: unknown;
      tagName?: unknown;
      children?: unknown;
    };
    if (tagName === 'br') {
      line = 0;
    } else if (tagName === 'img') {
      widest = Infinity;
    } else if (type === 'text' && typeof value === 'string') {
      // The renderer puts a bare newline after every line break.
      if (value === '\n') return;
      for (const char of value) {
        line += WIDE_CHAR_RE.test(char) ? 1 : NARROW_CHAR_EM;
        widest = Math.max(widest, line);
        if (widest > room) return;
      }
    } else if (Array.isArray(children)) {
      for (const child of children) {
        read(child);
        if (widest > room) return;
      }
    }
  };
  read(cell);
  return widest;
}

export function tableCellClass(node: unknown): string | undefined {
  const width = contentEm(node, SENTENCE_EM);
  if (width <= WORD_EM) return undefined;
  if (width <= PHRASE_EM) return 'is-phrase';
  return width <= SENTENCE_EM || width === Infinity ? 'is-sentence' : 'is-paragraph';
}

export function MarkdownTable({ node, children }: { node?: unknown; children?: ReactNode }) {
  const { t } = useI18n();
  const writtenLength = useContext(MarkdownWrittenLengthContext);
  const growing = writtenLength !== null && endOffset(node) >= writtenLength;
  const pagersRef = useRef<HTMLDivElement | null>(null);
  const { ref, edges, edgeClassName, onScroll } = useHorizontalScrollStrip<HTMLDivElement>(undefined, {
    wheel: false,
  });
  const scrollable = edges.left || edges.right;
  const page = (direction: -1 | 1) => {
    const box = ref.current;
    box?.focus({ preventScroll: true });
    box?.scrollBy({
      left: direction * box.clientWidth * 0.7,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  };
  const pageFromTapUnderArrow = (event: MouseEvent<HTMLDivElement>) => {
    if (event.detail === 0) return;
    const arrows = Array.from(pagersRef.current?.children ?? []) as HTMLButtonElement[];
    const index = arrows.findIndex((arrow) => {
      const box = arrow.getBoundingClientRect();
      return (
        !arrow.disabled &&
        event.clientX >= box.left &&
        event.clientX <= box.right &&
        event.clientY >= box.top &&
        event.clientY <= box.bottom
      );
    });
    if (index < 0) return;
    event.preventDefault();
    event.stopPropagation();
    page(index === 0 ? -1 : 1);
  };
  return (
    <div className={`nara-table-frame ${growing ? 'is-growing' : ''}`.trimEnd()}>
      <div className="nara-table-card">
        <div
          ref={ref}
          onScroll={onScroll}
          onClickCapture={scrollable ? pageFromTapUnderArrow : undefined}
          className={`nara-table-wrap ${edgeClassName}`.trimEnd()}
          role={scrollable ? 'group' : undefined}
          aria-label={scrollable ? t('thread.table') : undefined}
          tabIndex={scrollable ? 0 : undefined}
        >
          <table>{children}</table>
        </div>
        {scrollable && (
          <div
            ref={pagersRef}
            className="nara-table-pagers"
            aria-hidden="true"
            onMouseDown={(event) => event.preventDefault()}
          >
            <button
              type="button"
              tabIndex={-1}
              title={t('thread.tableEarlier')}
              disabled={!edges.left}
              onClick={() => page(-1)}
            >
              <ChevronLeft size={14} />
            </button>
            <button
              type="button"
              tabIndex={-1}
              title={t('thread.tableMore')}
              disabled={!edges.right}
              onClick={() => page(1)}
            >
              <ChevronRight size={14} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

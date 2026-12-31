import { useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Ellipsis, MessageSquarePlus } from 'lucide-react';
import { useI18n } from '../../i18n';
import type { AtResource } from '../../sessionControl';
import { handleMenuKeyDown } from '../menuNavigation';
import { useAnchoredMenu } from '../useAnchoredMenu';

export interface FileMenu {
  /** The row whose menu is open. */
  openPath: string | null;
  toggle: (resource: AtResource, trigger: HTMLButtonElement) => void;
  open: (resource: AtResource, trigger: HTMLButtonElement) => void;
  menu: ReactNode;
}

/** One menu for every row of a list, which can hold thousands of them. */
export function useFileMenu({
  onAddToMessage,
  onCopyPath,
}: {
  /** Absent while the task takes no input. */
  onAddToMessage?: (resource: AtResource) => void;
  onCopyPath: (relPath: string) => void;
}): FileMenu {
  const { t } = useI18n();
  const { menuOpen, setMenuOpen, triggerRef, menuRef, menuStyle } = useAnchoredMenu('right');
  const [resource, setResource] = useState<AtResource | null>(null);
  const openPath = menuOpen && resource ? resource.relPath : null;
  const open = (next: AtResource, trigger: HTMLButtonElement) => {
    triggerRef.current = trigger;
    setResource(next);
    setMenuOpen(true);
  };
  const run = (action: () => void) => {
    setMenuOpen(false);
    action();
  };
  const menu =
    menuOpen && resource
      ? createPortal(
          <div
            ref={menuRef}
            role="menu"
            tabIndex={-1}
            aria-label={`${t('nav.moreActions')} · ${resource.name}`}
            className="nara-ctx-menu nara-file-row-menu"
            style={menuStyle}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
            onKeyDown={(event) => {
              // The list behind the menu moves its own focus with the same keys.
              event.stopPropagation();
              handleMenuKeyDown(event);
            }}
          >
            {onAddToMessage && (
              <button
                type="button"
                role="menuitem"
                className="nara-ctx-item"
                onClick={() => run(() => onAddToMessage(resource))}
              >
                <span className="nara-ctx-icon">
                  <MessageSquarePlus size={14} />
                </span>
                <span className="nara-ctx-label">{t('workspace.files.addToMessage')}</span>
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              className="nara-ctx-item"
              onClick={() => {
                triggerRef.current?.focus();
                run(() => onCopyPath(resource.relPath));
              }}
            >
              <span className="nara-ctx-icon">
                <Copy size={14} />
              </span>
              <span className="nara-ctx-label">{t('thread.sidebar.copyPath')}</span>
            </button>
          </div>,
          document.body,
        )
      : null;
  return {
    openPath,
    toggle: (next, trigger) => (openPath === next.relPath ? setMenuOpen(false) : open(next, trigger)),
    open,
    menu,
  };
}

/** A file or folder row with its actions behind a button at the end, or a right click. */
export function FileRow({
  resource,
  menu,
  children,
}: {
  resource: AtResource;
  menu: FileMenu;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const isOpen = menu.openPath === resource.relPath;
  return (
    <div
      role="none"
      className={`nara-file-row${isOpen ? ' is-open' : ''}`}
      onContextMenu={(event) => {
        event.preventDefault();
        if (triggerRef.current) menu.open(resource, triggerRef.current);
      }}
    >
      {children}
      <button
        ref={triggerRef}
        type="button"
        className="nara-icon-btn nara-file-row-more"
        title={t('nav.moreActions')}
        aria-label={`${t('nav.moreActions')} · ${resource.name}`}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        onClick={(event) => menu.toggle(resource, event.currentTarget)}
      >
        <Ellipsis size={14} />
      </button>
    </div>
  );
}

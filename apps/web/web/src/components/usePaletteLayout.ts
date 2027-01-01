import { useLayoutEffect, useState, type RefObject } from 'react';

const VIEWPORT_PAD = 8;
const PANEL_GAP = 8;

/** Opens a composer palette upward, or downward when the composer is near the top of the viewport. */
export function usePaletteLayout(
  rootRef: RefObject<HTMLElement | null>,
  composerContainerRef: RefObject<HTMLElement | null> | undefined,
  maxHeight: number,
  itemCount: number,
): { openDownward: boolean; maxHeight: number } {
  const [panelLayout, setPanelLayout] = useState({ openDownward: false, maxHeight });

  useLayoutEffect(() => {
    const computePanelLayout = () => {
      const anchor = composerContainerRef?.current ?? rootRef.current?.parentElement;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const vv = window.visualViewport;
      const isZoomed = typeof vv?.scale === 'number' && vv.scale > 1.01;
      const visibleTop = vv && !isZoomed ? Math.max(0, vv.offsetTop) : 0;
      const visibleBottom =
        vv && !isZoomed ? visibleTop + vv.height : window.innerHeight;
      const spaceAbove = Math.max(0, rect.top - visibleTop - PANEL_GAP - VIEWPORT_PAD);
      const spaceBelow = Math.max(0, visibleBottom - rect.bottom - PANEL_GAP - VIEWPORT_PAD);
      const openDownward = spaceAbove < 180 && spaceBelow > spaceAbove;
      const available = openDownward ? spaceBelow : spaceAbove;
      const nextMaxHeight = Math.max(120, Math.min(maxHeight, Math.floor(available || maxHeight)));
      setPanelLayout((prev) =>
        prev.openDownward === openDownward && prev.maxHeight === nextMaxHeight
          ? prev
          : { openDownward, maxHeight: nextMaxHeight },
      );
    };
    computePanelLayout();
    const vv = window.visualViewport;
    window.addEventListener('resize', computePanelLayout);
    window.addEventListener('scroll', computePanelLayout, true);
    vv?.addEventListener('resize', computePanelLayout);
    vv?.addEventListener('scroll', computePanelLayout);
    return () => {
      window.removeEventListener('resize', computePanelLayout);
      window.removeEventListener('scroll', computePanelLayout, true);
      vv?.removeEventListener('resize', computePanelLayout);
      vv?.removeEventListener('scroll', computePanelLayout);
    };
  }, [rootRef, composerContainerRef, maxHeight, itemCount]);

  return panelLayout;
}

import { useEffect, useRef } from 'react';
import { useIsMobileViewport } from '../responsive';
import { backLayers } from './backLayers';

export function useBackLayer(open: boolean, onClose: () => void, onAnyScreen = false): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const isMobile = useIsMobileViewport();
  const layered = open && (isMobile || onAnyScreen);
  useEffect(() => {
    if (!layered) return;
    return backLayers().open(() => onCloseRef.current());
  }, [layered]);
}

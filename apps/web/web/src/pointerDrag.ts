export function trackPointerDrag(
  pointerId: number,
  onMove: (event: PointerEvent) => void,
  onEnd: (committed: boolean) => void,
): () => void {
  let active = true;
  const end = (committed: boolean) => {
    if (!active) return;
    active = false;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', finish);
    window.removeEventListener('pointercancel', finish);
    window.removeEventListener('blur', cancel);
    document.removeEventListener('visibilitychange', cancelWhenHidden);
    onEnd(committed);
  };
  const cancel = () => end(false);
  const cancelWhenHidden = () => {
    if (document.visibilityState === 'hidden') cancel();
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    if (event.buttons === 0) cancel();
    else onMove(event);
  };
  const finish = (event: PointerEvent) => {
    if (event.pointerId === pointerId) end(event.type === 'pointerup');
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', finish);
  window.addEventListener('pointercancel', finish);
  window.addEventListener('blur', cancel);
  document.addEventListener('visibilitychange', cancelWhenHidden);
  return cancel;
}

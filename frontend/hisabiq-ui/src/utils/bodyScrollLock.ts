/**
 * One scroll lock for the ERP's modal, action-sheet and mobile navigation.
 *
 * Independent components previously saved/restored body.overflow separately;
 * closing the first overlay could inadvertently unlock a second overlay.
 * Reference counting also prevents a scrollbar flash when a Party More sheet
 * opens a form dialog during the same React commit.
 */
let activeLocks = 0;
let originalOverflow: string | null = null;

function restoreBodyInteractivity(): void {
  if (typeof document === 'undefined' || !document.body) return;
  document.body.style.overflow = originalOverflow ?? '';
  if (document.body.style.pointerEvents === 'none') {
    document.body.style.pointerEvents = '';
  }
  originalOverflow = null;
}

export function lockBodyScroll(): () => void {
  if (typeof document === 'undefined' || !document.body) return () => undefined;
  if (activeLocks++ === 0) {
    originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeLocks = Math.max(0, activeLocks - 1);
    if (activeLocks === 0) {
      restoreBodyInteractivity();
    }
  };
}

/**
 * Safety net against stuck body scroll locks or stray pointer-events locks after
 * route transitions or abnormal overlay unmounts. If no modal/drawer is actually
 * present in the DOM, resets the lock counter and restores body scrolling.
 */
export function reconcileBodyScrollLock(): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  const hasVisibleModal = Boolean(
    document.querySelector('[data-dialog-root], [data-sabab-drawer], [role="dialog"][aria-modal="true"], [data-slot="dialog-content"]'),
  );
  if (!hasVisibleModal && (activeLocks > 0 || document.body.style.overflow === 'hidden' || document.body.style.pointerEvents === 'none')) {
    activeLocks = 0;
    restoreBodyInteractivity();
    return true;
  }
  return false;
}

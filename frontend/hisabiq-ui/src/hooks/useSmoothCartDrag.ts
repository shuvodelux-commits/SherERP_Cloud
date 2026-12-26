import { useCallback, useEffect, useRef, useState } from 'react';

export const HOLD_DELAY_MS = 220;
const SCROLL_CANCEL_PX = 8;

type DragSnapshot = {
  key: string;
  fromIndex: number;
  toIndex: number;
  startY: number;
  currentY: number;
  minDy: number;
  maxDy: number;
  pointerId: number;
  rects: Array<{ key: string; top: number; height: number; center: number }>;
  itemShift: number;
};

/**
 * 60fps GPU-composited press-and-hold (220ms) & grip-drag FLIP reorder hook
 * for POS cart rows (handheld, tablet, and desktop).
 *
 * Zero React list re-renders occur during pointer movement — sibling rows glide
 * smoothly via `translate3d` and commit once to `onReorder` on release.
 */
export function useSmoothCartDrag(
  keys: readonly string[],
  onReorder: (orderedKeys: string[]) => void,
  reducedMotion = false,
) {
  const rowNodesRef = useRef<Map<string, HTMLElement>>(new Map());
  const [draggingKey, setDraggingKey] = useState<string | null>(null);
  const suppressClickRef = useRef(false);

  const pendingTimerRef = useRef<number | null>(null);
  const pendingOriginRef = useRef<{
    key: string;
    pointerId: number;
    startX: number;
    startY: number;
  } | null>(null);
  const dragRef = useRef<DragSnapshot | null>(null);
  const rafRef = useRef<number | null>(null);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  const onReorderRef = useRef(onReorder);
  onReorderRef.current = onReorder;
  const reducedMotionRef = useRef(reducedMotion);
  reducedMotionRef.current = reducedMotion;

  const registerRow = useCallback((key: string, node: HTMLElement | null) => {
    if (node) rowNodesRef.current.set(key, node);
    else rowNodesRef.current.delete(key);
  }, []);

  const clearPendingHold = useCallback(() => {
    if (pendingTimerRef.current !== null) {
      window.clearTimeout(pendingTimerRef.current);
      pendingTimerRef.current = null;
    }
    pendingOriginRef.current = null;
  }, []);

  const resetAllTransforms = useCallback(() => {
    for (const node of rowNodesRef.current.values()) {
      node.style.transform = '';
      node.style.transition = '';
      node.style.zIndex = '';
      node.style.willChange = '';
      node.style.pointerEvents = '';
      node.style.opacity = '';
    }
  }, []);

  const applyDragFrame = useCallback(() => {
    rafRef.current = null;
    const snap = dragRef.current;
    if (!snap) return;

    const dy = Math.max(snap.minDy, Math.min(snap.maxDy, snap.currentY - snap.startY));
    const draggedNode = rowNodesRef.current.get(snap.key);
    if (draggedNode) {
      draggedNode.style.transition = 'none';
      draggedNode.style.zIndex = '30';
      draggedNode.style.willChange = 'transform';
      draggedNode.style.opacity = '1';
      draggedNode.style.transform = reducedMotionRef.current
        ? `translate3d(0, ${dy}px, 0)`
        : `translate3d(0, ${dy}px, 0) scale(1.006)`;
    }

    const draggedRect = snap.rects[snap.fromIndex];

    // Compute target slot index using a snappy 35% edge-crossing threshold
    let targetIndex = snap.fromIndex;
    if (dy > 0) {
      const leadEdge = draggedRect.top + dy + draggedRect.height * 0.65;
      for (let i = snap.fromIndex + 1; i < snap.rects.length; i++) {
        if (leadEdge > snap.rects[i].center) targetIndex = i;
      }
    } else if (dy < 0) {
      const leadEdge = draggedRect.top + dy + draggedRect.height * 0.35;
      for (let i = snap.fromIndex - 1; i >= 0; i--) {
        if (leadEdge < snap.rects[i].center) targetIndex = i;
      }
    }
    snap.toIndex = targetIndex;

    const siblingTransition = reducedMotionRef.current
      ? 'none'
      : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1), opacity 140ms ease';

    for (let i = 0; i < snap.rects.length; i++) {
      const entry = snap.rects[i];
      if (entry.key === snap.key) continue;
      const node = rowNodesRef.current.get(entry.key);
      if (!node) continue;
      let shift = 0;
      if (snap.fromIndex < targetIndex && i > snap.fromIndex && i <= targetIndex) {
        shift = -snap.itemShift;
      } else if (snap.fromIndex > targetIndex && i >= targetIndex && i < snap.fromIndex) {
        shift = snap.itemShift;
      }
      node.style.transition = siblingTransition;
      node.style.willChange = 'transform';
      node.style.opacity = '0.84';
      node.style.transform = shift ? `translate3d(0, ${shift}px, 0)` : 'translate3d(0, 0, 0)';
    }
  }, []);

  const activateDrag = useCallback((key: string, pointerId: number, startY: number) => {
    const currentKeys = keysRef.current;
    const fromIndex = currentKeys.indexOf(key);
    if (fromIndex < 0 || currentKeys.length < 2) return;

    const rects: DragSnapshot['rects'] = [];
    for (const k of currentKeys) {
      const node = rowNodesRef.current.get(k);
      if (!node) return;
      const r = node.getBoundingClientRect();
      rects.push({ key: k, top: r.top, height: r.height, center: r.top + r.height / 2 });
    }

    const gap =
      rects.length > 1
        ? Math.max(0, rects[1].top - (rects[0].top + rects[0].height))
        : 0;
    const itemShift = rects[fromIndex].height + gap;
    const minDy = rects[0].top - rects[fromIndex].top;
    const maxDy =
      rects[rects.length - 1].top +
      rects[rects.length - 1].height -
      (rects[fromIndex].top + rects[fromIndex].height);

    dragRef.current = {
      key,
      fromIndex,
      toIndex: fromIndex,
      startY,
      currentY: startY,
      minDy,
      maxDy,
      pointerId,
      rects,
      itemShift,
    };
    suppressClickRef.current = true;
    setDraggingKey(key);

    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(18);
      } catch {
        // Ignore browsers blocking vibration without gesture
      }
    }

    const draggedNode = rowNodesRef.current.get(key);
    if (draggedNode) {
      try {
        draggedNode.setPointerCapture(pointerId);
      } catch {
        // Synthetic events in tests may not support pointer capture
      }
    }

    applyDragFrame();
  }, [applyDragFrame]);

  const finishDrag = useCallback((commit: boolean) => {
    clearPendingHold();
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    const snap = dragRef.current;
    dragRef.current = null;
    resetAllTransforms();
    setDraggingKey(null);

    if (snap && commit && snap.toIndex !== snap.fromIndex) {
      const next = [...keysRef.current];
      const [moved] = next.splice(snap.fromIndex, 1);
      if (moved !== undefined) {
        next.splice(snap.toIndex, 0, moved);
        onReorderRef.current(next);
      }
    }

    if (snap) {
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 60);
    }
  }, [clearPendingHold, resetAllTransforms]);

  useEffect(() => {
    const onPointerMove = (e: PointerEvent) => {
      if (pendingOriginRef.current && e.pointerId === pendingOriginRef.current.pointerId) {
        const dx = Math.abs(e.clientX - pendingOriginRef.current.startX);
        const dy = Math.abs(e.clientY - pendingOriginRef.current.startY);
        if (dx > SCROLL_CANCEL_PX || dy > SCROLL_CANCEL_PX) {
          clearPendingHold();
        }
        return;
      }

      const snap = dragRef.current;
      if (!snap || e.pointerId !== snap.pointerId) return;
      if (e.cancelable) e.preventDefault();
      snap.currentY = e.clientY;
      if (rafRef.current === null) {
        rafRef.current = window.requestAnimationFrame(applyDragFrame);
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (pendingOriginRef.current && e.pointerId === pendingOriginRef.current.pointerId) {
        clearPendingHold();
      }
      if (dragRef.current && e.pointerId === dragRef.current.pointerId) {
        finishDrag(true);
      }
    };

    const onPointerCancel = (e: PointerEvent) => {
      if (pendingOriginRef.current && e.pointerId === pendingOriginRef.current.pointerId) {
        clearPendingHold();
      }
      if (dragRef.current && e.pointerId === dragRef.current.pointerId) {
        finishDrag(false);
      }
    };

    window.addEventListener('pointermove', onPointerMove, { passive: false });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerCancel);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      clearPendingHold();
      resetAllTransforms();
      if (rafRef.current !== null) window.cancelAnimationFrame(rafRef.current);
    };
  }, [applyDragFrame, clearPendingHold, finishDrag, resetAllTransforms]);

  const startHoldDrag = useCallback((key: string, event: React.PointerEvent) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if (keysRef.current.length < 2) return;
    const target = event.target as HTMLElement | null;
    if (
      target?.closest('input, select, textarea, a, [data-no-hold-drag]') ||
      (target?.closest('button') && !target.closest('button[data-hold-drag-ok]'))
    ) {
      return;
    }

    clearPendingHold();
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    pendingOriginRef.current = { key, pointerId, startX, startY };
    pendingTimerRef.current = window.setTimeout(() => {
      pendingTimerRef.current = null;
      pendingOriginRef.current = null;
      activateDrag(key, pointerId, startY);
    }, HOLD_DELAY_MS);
  }, [activateDrag, clearPendingHold]);

  const startImmediateGripDrag = useCallback((key: string, event: React.PointerEvent) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    if (keysRef.current.length < 2) return;
    event.stopPropagation();
    clearPendingHold();
    activateDrag(key, event.pointerId, event.clientY);
  }, [activateDrag, clearPendingHold]);

  return {
    draggingKey,
    suppressClickRef,
    registerRow,
    startHoldDrag,
    startImmediateGripDrag,
  };
}

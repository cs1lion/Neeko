import { useCallback, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';

export interface SheetDragMetrics {
  readonly deltaY: number;
  readonly elapsedMs: number;
}

export const SHEET_DISMISS_DISTANCE_PX = 84;
export const SHEET_DISMISS_VELOCITY_PX_PER_MS = 0.55;
export const SHEET_MAX_UPWARD_RESISTANCE_PX = 14;

/**
 * Computes damped vertical drag offset for a mobile bottom sheet:
 * - Downward drags track 1:1 with the thumb for native iOS/Android responsiveness.
 * - Upward drags apply soft rubber-band resistance capped at 14px.
 */
export function computeSheetDragOffset(rawDeltaY: number): number {
  if (!Number.isFinite(rawDeltaY)) return 0;
  if (rawDeltaY >= 0) {
    return Math.round(rawDeltaY);
  }
  const damped = -Math.sqrt(Math.abs(rawDeltaY)) * 2.2;
  return Math.max(-SHEET_MAX_UPWARD_RESISTANCE_PX, Math.round(damped));
}

/**
 * Decides whether releasing a mobile bottom-sheet drag should dismiss the sheet
 * based on distance threshold or brisk downward flick velocity.
 */
export function shouldDismissSheetDrag(metrics: SheetDragMetrics): boolean {
  if (metrics.deltaY <= 0) return false;
  if (metrics.deltaY >= SHEET_DISMISS_DISTANCE_PX) return true;
  if (metrics.deltaY >= 28 && metrics.elapsedMs > 0) {
    const velocity = metrics.deltaY / metrics.elapsedMs;
    return velocity >= SHEET_DISMISS_VELOCITY_PX_PER_MS;
  }
  return false;
}

export interface SheetSwipeDismissBinding {
  readonly dragOffsetY: number;
  readonly dragging: boolean;
  readonly sheetStyle: CSSProperties | undefined;
  readonly handleProps: {
    readonly onPointerDown: (ev: ReactPointerEvent<HTMLElement>) => void;
    readonly onPointerMove: (ev: ReactPointerEvent<HTMLElement>) => void;
    readonly onPointerUp: (ev: ReactPointerEvent<HTMLElement>) => void;
    readonly onPointerCancel: (ev: ReactPointerEvent<HTMLElement>) => void;
  };
}

/**
 * Enables native-feel thumb swipe-to-dismiss on mobile bottom sheet headers/grabbers
 * without interfering with desktop right-rail mode or inner scrollable lists.
 */
export function useSheetSwipeDismiss(
  enabled: boolean,
  onDismiss: () => void,
): SheetSwipeDismissBinding {
  const [dragOffsetY, setDragOffsetY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const sessionRef = useRef<{
    pointerId: number;
    startY: number;
    startMs: number;
  } | null>(null);

  const reset = useCallback(() => {
    sessionRef.current = null;
    setDragging(false);
    setDragOffsetY(0);
  }, []);

  const onPointerDown = useCallback(
    (ev: ReactPointerEvent<HTMLElement>) => {
      if (!enabled) return;
      // Ignore drags on desktop right-rail layout (>= 1024px)
      if (typeof window !== 'undefined' && window.innerWidth >= 1024) return;
      // Do not hijack button clicks inside the header bar
      if (ev.target instanceof Element && ev.target.closest('button, input, a, [role="tab"]')) {
        return;
      }
      if (ev.button !== 0 && ev.pointerType === 'mouse') return;
      sessionRef.current = {
        pointerId: ev.pointerId,
        startY: ev.clientY,
        startMs: performance.now(),
      };
      setDragging(true);
      try {
        ev.currentTarget.setPointerCapture(ev.pointerId);
      } catch {
        // Synthetic events in tests may not support pointer capture
      }
    },
    [enabled],
  );

  const onPointerMove = useCallback((ev: ReactPointerEvent<HTMLElement>) => {
    const session = sessionRef.current;
    if (!session || session.pointerId !== ev.pointerId) return;
    const nextOffset = computeSheetDragOffset(ev.clientY - session.startY);
    setDragOffsetY(nextOffset);
  }, []);

  const onPointerUp = useCallback(
    (ev: ReactPointerEvent<HTMLElement>) => {
      const session = sessionRef.current;
      if (!session || session.pointerId !== ev.pointerId) return;
      try {
        if (ev.currentTarget.hasPointerCapture(ev.pointerId)) {
          ev.currentTarget.releasePointerCapture(ev.pointerId);
        }
      } catch {
        // Ignore capture release failures
      }
      const deltaY = ev.clientY - session.startY;
      const elapsedMs = Math.max(1, performance.now() - session.startMs);
      reset();
      if (shouldDismissSheetDrag({ deltaY, elapsedMs })) {
        onDismiss();
      }
    },
    [onDismiss, reset],
  );

  const onPointerCancel = useCallback(
    (ev: ReactPointerEvent<HTMLElement>) => {
      const session = sessionRef.current;
      if (!session || session.pointerId !== ev.pointerId) return;
      reset();
    },
    [reset],
  );

  const sheetStyle: CSSProperties | undefined =
    dragging || dragOffsetY !== 0
      ? {
          transform: `translate3d(0, ${dragOffsetY}px, 0)`,
          transition: dragging ? 'none' : 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)',
        }
      : undefined;

  return {
    dragOffsetY,
    dragging,
    sheetStyle,
    handleProps: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel,
    },
  };
}

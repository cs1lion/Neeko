import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';

/**
 * Shared timing language for UI continuity across the Loft HUD.
 * Keep these values in sync with the `--neeko-*` duration tokens in index.css.
 */
export const MOTION_DURATION = {
  press: 120,
  fast: 160,
  base: 220,
  enter: 240,
  exit: 220,
  sheet: 340,
} as const;

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface PresenceState {
  readonly mounted: boolean;
  readonly exiting: boolean;
}

/**
 * Keeps an overlay mounted for its CSS exit animation, then unmounts it.
 * Re-opening mid-exit cancels the pending unmount.
 */
export function usePresence(open: boolean, exitMs: number = MOTION_DURATION.exit): PresenceState {
  const [mounted, setMounted] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!mounted) return;
    const timeoutMs = prefersReducedMotion() ? 0 : exitMs;
    const timer = window.setTimeout(() => {
      setMounted(false);
    }, timeoutMs);
    return () => window.clearTimeout(timer);
  }, [open, exitMs, mounted]);

  return { mounted, exiting: mounted && !open };
}

/**
 * Returns the latest non-null value so an exiting surface can keep rendering
 * its final content while it animates away.
 */
export function useRetainedValue<T>(value: T | null | undefined): T | null {
  const latestRef = useRef<T | null>(value ?? null);
  useEffect(() => {
    if (value !== null && value !== undefined) {
      latestRef.current = value;
    }
  }, [value]);
  return value ?? latestRef.current;
}

export function useEscapeToClose(active: boolean, onClose: () => void): void {
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onCloseRef.current();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [active]);
}

/**
 * Captures the focused element when a surface opens and restores focus to it
 * after the surface closes or unmounts.
 */
export function useFocusReturn(active: boolean): void {
  const previousRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!active) return;
    const focused = document.activeElement;
    previousRef.current = focused instanceof HTMLElement ? focused : null;
    return () => {
      const target = previousRef.current;
      previousRef.current = null;
      if (target && target.isConnected) {
        target.focus({ preventScroll: true });
      }
    };
  }, [active]);
}

const FOCUSABLE_SELECTOR = [
  'button:not([disabled])',
  '[href]',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** Cycles Tab focus inside a modal dialog while it is open. */
export function useFocusTrap<T extends HTMLElement>(
  active: boolean,
  containerRef: RefObject<T | null>,
): void {
  useEffect(() => {
    if (!active) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab' || event.defaultPrevented) return;
      const container = containerRef.current;
      if (!container) return;

      const focusable = Array.from(
        container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
      ).filter(
        (element) =>
          element.getAttribute('aria-hidden') !== 'true' &&
          element.tabIndex !== -1 &&
          (element.offsetWidth > 0 || element.offsetHeight > 0 || element.getClientRects().length > 0),
      );
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }

      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const current = document.activeElement;

      if (event.shiftKey) {
        if (current === first || !container.contains(current)) {
          event.preventDefault();
          last.focus();
        }
      } else if (current === last || !container.contains(current)) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [active, containerRef]);
}

export type RangeFillStyle = CSSProperties & {
  '--neeko-range-fill': string;
  '--neeko-range-accent'?: string;
};

/** Computes the filled-track CSS variables for a native range input. */
export function rangeFillStyle(
  value: number,
  min: number,
  max: number,
  accent?: string,
): RangeFillStyle {
  const span = max - min;
  const ratio = span > 0 && Number.isFinite(value) ? (value - min) / span : 0;
  const pct = Math.max(0, Math.min(100, ratio * 100));
  return {
    '--neeko-range-fill': `${pct}%`,
    ...(accent ? { '--neeko-range-accent': accent } : {}),
  };
}

interface HoldGestureOptions {
  readonly enabled?: boolean;
}

export interface HoldGestureBindings<T extends HTMLElement> {
  readonly onPointerDown: (event: ReactPointerEvent<T>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<T>) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<T>) => void;
  readonly onLostPointerCapture: () => void;
  readonly onKeyDown: (event: ReactKeyboardEvent<T>) => void;
  readonly onKeyUp: (event: ReactKeyboardEvent<T>) => void;
  readonly onBlur: () => void;
  readonly onContextMenu: (event: ReactMouseEvent<T>) => void;
}

export interface HoldGesture<T extends HTMLElement> {
  readonly holding: boolean;
  readonly bindings: HoldGestureBindings<T>;
}

/**
 * Press-and-hold gesture with immediate visual state, pointer capture, and
 * guaranteed release on pointerup/cancel/lost capture, blur, tab hide, or unmount.
 * Supports Space/Enter hold for keyboard users.
 */
export function useHoldGesture<T extends HTMLElement = HTMLButtonElement>(
  onStart: () => void,
  onEnd: () => void,
  options: HoldGestureOptions = {},
): HoldGesture<T> {
  const enabled = options.enabled ?? true;
  const [holding, setHolding] = useState(false);
  const holdingRef = useRef(false);
  const activePointerRef = useRef<number | null>(null);
  const onStartRef = useRef(onStart);
  const onEndRef = useRef(onEnd);
  onStartRef.current = onStart;
  onEndRef.current = onEnd;

  const finish = useCallback(() => {
    if (!holdingRef.current) return;
    holdingRef.current = false;
    activePointerRef.current = null;
    setHolding(false);
    onEndRef.current();
  }, []);

  const begin = useCallback(
    (pointerId: number | null) => {
      if (!enabled || holdingRef.current) return;
      holdingRef.current = true;
      activePointerRef.current = pointerId;
      setHolding(true);
      onStartRef.current();
    },
    [enabled],
  );

  useEffect(() => {
    if (!enabled && holdingRef.current) {
      finish();
    }
  }, [enabled, finish]);

  useEffect(() => {
    if (!holding) return;
    const stop = () => finish();
    const handleVisibility = () => {
      if (document.hidden) stop();
    };
    window.addEventListener('blur', stop);
    window.addEventListener('pointerup', stop, true);
    window.addEventListener('pointercancel', stop, true);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('blur', stop);
      window.removeEventListener('pointerup', stop, true);
      window.removeEventListener('pointercancel', stop, true);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [holding, finish]);

  useEffect(
    () => () => {
      if (holdingRef.current) {
        holdingRef.current = false;
        activePointerRef.current = null;
        onEndRef.current();
      }
    },
    [],
  );

  const bindings = useMemo<HoldGestureBindings<T>>(
    () => ({
      onPointerDown: (event) => {
        if (!enabled) return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        event.stopPropagation();
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch {
          // Pointer capture may be unavailable for synthetic events.
        }
        begin(event.pointerId);
      },
      onPointerUp: (event) => {
        event.stopPropagation();
        if (event.currentTarget.hasPointerCapture(event.pointerId)) {
          event.currentTarget.releasePointerCapture(event.pointerId);
        }
        finish();
      },
      onPointerCancel: (event) => {
        event.stopPropagation();
        finish();
      },
      onLostPointerCapture: () => {
        finish();
      },
      onKeyDown: (event) => {
        if (!enabled || (event.key !== ' ' && event.key !== 'Enter')) return;
        event.preventDefault();
        if (!event.repeat) begin(null);
      },
      onKeyUp: (event) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        finish();
      },
      onBlur: () => {
        finish();
      },
      onContextMenu: (event) => {
        event.preventDefault();
      },
    }),
    [begin, enabled, finish],
  );

  return { holding, bindings };
}

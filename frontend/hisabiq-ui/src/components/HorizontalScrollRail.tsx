import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type HTMLAttributes,
  type MutableRefObject,
  type ReactNode,
  type Ref,
} from 'react';
import { useReducedMotion } from 'framer-motion';
import { ChevronLeft, ChevronRight } from 'lucide-react';

export type ScrollRailSurface = 'card' | 'background' | 'muted';

export interface HorizontalScrollRailProps {
  children: ReactNode;
  /** Semantic element for the scrollable inner rail. Defaults to 'div'. */
  as?: 'div' | 'nav' | 'ul';
  /** Classes applied to the outer relative wrapper (borders, sticky, rounding, margin). */
  className?: string;
  /** Classes applied to the scrollable inner element (flex, gap, padding). */
  scrollerClassName?: string;
  /** Underlying surface color so left/right edge gradients blend seamlessly in all themes. */
  surface?: ScrollRailSurface;
  /** Noun used in accessible arrow button labels ("Scroll <label> left/right"). */
  scrollLabel?: string;
  /** Explicit accessible label override for the left arrow button. */
  leftAriaLabel?: string;
  /** Explicit accessible label override for the right arrow button. */
  rightAriaLabel?: string;
  /** Optional aria-controls id for the scroll arrow buttons. */
  controlsId?: string;
  /** Optional responsive class on the arrow/fade overlays (e.g. 'lg:hidden' when vertical on lg+). */
  hideArrowsClassName?: string;
  /** Leave 1px at the bottom so a bottom border on the strip remains crisp under the fade. */
  insetBottomPx?: boolean;
  /** Optional ref forwarded to the scrollable inner element. */
  scrollerRef?: Ref<HTMLElement>;
  /** Attributes forwarded directly to the scrollable inner element (role, id, aria-*, data-*). */
  scrollerProps?: HTMLAttributes<HTMLElement>;
  /** CSS selector for the active item to keep scrolled inside the visible rail window. */
  autoRevealSelector?: string;
  /** Dependencies that trigger re-measuring and auto-revealing the active item. */
  revealDeps?: readonly unknown[];
}

function assignRef(ref: Ref<HTMLElement> | undefined, node: HTMLElement | null) {
  if (!ref) return;
  if (typeof ref === 'function') {
    ref(node);
  } else {
    (ref as MutableRefObject<HTMLElement | null>).current = node;
  }
}

/**
 * Scrollbar-free horizontal rail with soft edge fades and integrated borderless
 * `<` / `>` chevrons that appear only when content overflows in that direction.
 */
export function HorizontalScrollRail({
  children,
  as = 'div',
  className = '',
  scrollerClassName = '',
  surface = 'card',
  scrollLabel = 'items',
  leftAriaLabel,
  rightAriaLabel,
  controlsId,
  hideArrowsClassName = '',
  insetBottomPx = true,
  scrollerRef,
  scrollerProps,
  autoRevealSelector,
  revealDeps = [],
}: HorizontalScrollRailProps) {
  const innerRef = useRef<HTMLElement | null>(null);
  const reducedMotion = useReducedMotion();
  const [edges, setEdges] = useState({ overflow: false, left: false, right: false });

  const setRef = useCallback(
    (node: HTMLElement | null) => {
      innerRef.current = node;
      assignRef(scrollerRef, node);
    },
    [scrollerRef],
  );

  const measure = useCallback(() => {
    const el = innerRef.current;
    if (!el) return;
    const overflow = el.scrollWidth > el.clientWidth + 2;
    const left = overflow && el.scrollLeft > 2;
    const right = overflow && el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setEdges((prev) =>
      prev.overflow === overflow && prev.left === left && prev.right === right
        ? prev
        : { overflow, left, right },
    );
  }, []);

  useEffect(() => {
    const el = innerRef.current;
    if (!el) return;
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(el);
      if (el.firstElementChild) ro.observe(el.firstElementChild);
    }
    return () => {
      el.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [measure, ...revealDeps]);

  useLayoutEffect(() => {
    const el = innerRef.current;
    if (!el || !autoRevealSelector) return;
    if (el.scrollWidth <= el.clientWidth + 2) {
      measure();
      return;
    }
    const active = el.querySelector<HTMLElement>(autoRevealSelector);
    if (!active) {
      measure();
      return;
    }
    const bounds = el.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    const inset = 44;
    if (rect.left < bounds.left + inset) {
      el.scrollLeft -= bounds.left + inset - rect.left;
    } else if (rect.right > bounds.right - inset) {
      el.scrollLeft += rect.right - (bounds.right - inset);
    }
    measure();
  }, [autoRevealSelector, measure, ...revealDeps]);

  const nudge = (dir: -1 | 1) => {
    const el = innerRef.current;
    if (!el) return;
    const step = Math.max(160, Math.round(el.clientWidth * 0.65));
    el.scrollBy({
      left: dir * step,
      behavior: reducedMotion ? 'instant' : 'smooth',
    });
  };

  const Tag = as;
  const edgeVertical = insetBottomPx ? 'top-0 bottom-[1px]' : 'inset-y-0';
  const mergedScrollerClass =
    `erp-scroll-rail overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden ${scrollerClassName}`.trim();

  return (
    <div data-horizontal-scroll-rail="" className={`relative min-w-0 ${className}`.trim()}>
      {edges.overflow && (
        <div
          data-scroll-rail-edge="left"
          data-edge="left"
          data-surface={surface}
          className={`erp-scroll-rail-fade pointer-events-none absolute left-0 ${edgeVertical} z-10 flex w-12 items-center justify-start ${hideArrowsClassName} ${
            edges.left ? 'opacity-100' : 'opacity-0'
          }`.trim()}
        >
          <button
            type="button"
            data-scroll-rail-arrow="left"
            aria-label={leftAriaLabel ?? `Scroll ${scrollLabel} left`}
            aria-controls={controlsId}
            aria-hidden={!edges.left}
            tabIndex={edges.left ? 0 : -1}
            disabled={!edges.left}
            onClick={() => nudge(-1)}
            className="pointer-events-auto inline-flex h-full w-8 items-center justify-start pl-1 text-ink-500 transition-colors duration-200 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none"
          >
            <ChevronLeft className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}

      <Tag
        {...scrollerProps}
        ref={setRef as never}
        className={mergedScrollerClass}
      >
        {children}
      </Tag>

      {edges.overflow && (
        <div
          data-scroll-rail-edge="right"
          data-edge="right"
          data-surface={surface}
          className={`erp-scroll-rail-fade pointer-events-none absolute right-0 ${edgeVertical} z-10 flex w-12 items-center justify-end ${hideArrowsClassName} ${
            edges.right ? 'opacity-100' : 'opacity-0'
          }`.trim()}
        >
          <button
            type="button"
            data-scroll-rail-arrow="right"
            aria-label={rightAriaLabel ?? `Scroll ${scrollLabel} right`}
            aria-controls={controlsId}
            aria-hidden={!edges.right}
            tabIndex={edges.right ? 0 : -1}
            disabled={!edges.right}
            onClick={() => nudge(1)}
            className="pointer-events-auto inline-flex h-full w-8 items-center justify-end pr-1 text-ink-500 transition-colors duration-200 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none"
          >
            <ChevronRight className="size-4 shrink-0" strokeWidth={2} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

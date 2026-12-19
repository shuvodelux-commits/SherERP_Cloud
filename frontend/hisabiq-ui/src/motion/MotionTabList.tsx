import { MOTION_MS, MOTION_EASE } from './tokens';
import { useId, type ComponentPropsWithoutRef } from 'react';
import { LayoutGroup, motion, useReducedMotion } from 'framer-motion';
import { HorizontalScrollRail, type ScrollRailSurface } from '../components/HorizontalScrollRail';

const WRAPPER_TOKEN_RE = /^(?:(?:sm|md|lg|xl|2xl):)?(?:sticky|static|fixed|border-b|border-border|bg-card|bg-background|w-full|max-w-full|flex-1|(?:top|bottom|z|border-ink|mb|mt)-\S+)$/;
const STRIP_SCROLL_TOKEN_RE = /^(?:overflow-x-auto|scrollbar-thin|\[scrollbar-width:none\]|\[&::-webkit-scrollbar\]:hidden|erp-scroll-rail)$/;

function splitTabListClasses(raw: string) {
  const wrapper: string[] = [];
  const scroller: string[] = [];
  for (const token of raw.split(/\s+/).filter(Boolean)) {
    if (STRIP_SCROLL_TOKEN_RE.test(token)) continue;
    if (WRAPPER_TOKEN_RE.test(token)) wrapper.push(token);
    else scroller.push(token);
  }
  return { wrapperClass: wrapper.join(' '), scrollerClass: scroller.join(' ') };
}

export interface MotionTabListProps extends ComponentPropsWithoutRef<'div'> {
  /** Underlying surface color for seamless left/right fade gradients when horizontally scrollable. */
  fadeSurface?: ScrollRailSurface;
}

/** Presentation-only tab wrapper: module state, handlers and focus remain with existing tabs. */
export function MotionTabList({ children, className = '', fadeSurface = 'card', ...props }: MotionTabListProps) {
  const scopeId = useId();
  const isHorizontalScroll =
    props['aria-orientation'] !== 'vertical' &&
    /\boverflow-x-auto\b/.test(className) &&
    !/\bflex-wrap\b/.test(className);

  if (isHorizontalScroll) {
    const { wrapperClass, scrollerClass } = splitTabListClasses(className);
    const label = typeof props['aria-label'] === 'string' && props['aria-label'].trim()
      ? props['aria-label'].trim()
      : 'tabs';
    return (
      <LayoutGroup id={scopeId}>
        <HorizontalScrollRail
          surface={fadeSurface}
          scrollLabel={label}
          controlsId={props.id}
          insetBottomPx={false}
          className={wrapperClass}
          scrollerClassName={`motion-tab-list ${scrollerClass}`.trim()}
          scrollerProps={{ ...props, role: 'tablist' }}
        >
          {children}
        </HorizontalScrollRail>
      </LayoutGroup>
    );
  }

  return (
    <LayoutGroup id={scopeId}>
      <div {...props} role="tablist" className={`motion-tab-list ${className}`.trim()}>{children}</div>
    </LayoutGroup>
  );
}

/** Exactly one shared-layout underline per active strip; reduced motion stays static. */
export function MotionTabIndicator({ active }: { active: boolean }) {
  const reducedMotion = useReducedMotion();
  if (!active) return null;
  return (
    <motion.span
      aria-hidden="true"
      data-motion-tab-indicator=""
      className="pointer-events-none absolute inset-x-0 bottom-0 h-[2px] rounded-full bg-sidebar-primary"
      layoutId={reducedMotion ? undefined : 'erp-tab-selection'}
      initial={false}
      transition={reducedMotion ? { duration: 0 } : { duration: MOTION_MS.tab / 1000, ease: MOTION_EASE }}
    />
  );
}

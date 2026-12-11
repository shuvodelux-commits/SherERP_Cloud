import { useId, useState, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Filter, SlidersHorizontal } from 'lucide-react';
import { Button } from '../Button';
import { useUiCopy } from '../../i18n/useUiCopy';

/** Tablet/desktop filters keep the page's existing controlled values and handlers. */
export function SalesWideToolbar({ search, filters, actions, activeCount, compactDaybook = false, className = 'border-b border-border p-3' }: {
  search: ReactNode; filters: ReactNode; actions?: ReactNode; activeCount: number;
  compactDaybook?: boolean; className?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const { text } = useUiCopy();
  const reduceMotion = useReducedMotion();
  const label = text('Filters', 'ফিল্টার');
  const advancedLabel = text('Advanced filters', 'আরও ফিল্টার');

  return <div data-erp-one-line-toolbar="" className={className}>
    <div className="flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap">
      {search}
      <div className="flex shrink-0 items-center gap-2">
        <Button type="button" variant="outline" size="icon"
          data-sales-filter-toggle="" aria-label={(compactDaybook ? advancedLabel : label) + (activeCount ? ' (' + activeCount + ')' : '')}
          title={compactDaybook ? advancedLabel : label}
          aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(value => !value)}
          className={'relative size-9 shrink-0 rounded-md ' + (activeCount > 0 ? 'border-teal-500 text-teal-700' : 'text-ink-500')}>
          {compactDaybook ? <Filter className="size-4" aria-hidden="true" /> : <SlidersHorizontal className="size-4" aria-hidden="true" />}
          {activeCount > 0 && <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-teal-500" />}
        </Button>
        {actions}
      </div>
    </div>
    <AnimatePresence initial={false}>{expanded && <motion.div id={id}
      initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.16 }} className="overflow-hidden">
      <div className={compactDaybook
        ? 'mt-2 grid grid-cols-1 items-center gap-2 border-t border-border pt-2 sm:grid-cols-3'
        : 'mt-2 flex flex-wrap items-center gap-2 border-t border-border pt-2'}>{filters}</div>
    </motion.div>}</AnimatePresence>
  </div>;
}

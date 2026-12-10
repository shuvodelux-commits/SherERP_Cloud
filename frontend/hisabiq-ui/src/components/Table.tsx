import { forwardRef, useEffect, useRef, type ComponentProps, type TableHTMLAttributes } from 'react';
import {
  Table as DesignTable,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow as DesignTableRow,
} from '../_designSystem/ds-6551b66a-cfd3-4df9-a9b1-9ead8d7fe7e9';
import { rowFlashProps } from '../hooks/useRowFlash';

export type TableRowProps = ComponentProps<typeof DesignTableRow> & {
  /** Soft green presentational highlight for a newly created or updated row (background tint only). */
  flash?: boolean;
};

export const TableRow = forwardRef<HTMLTableRowElement, TableRowProps>(function TableRow(
  { flash, ...props },
  ref,
) {
  return <DesignTableRow {...rowFlashProps(Boolean(flash))} {...props} ref={ref} />;
});

export { TableBody, TableCell, TableHead, TableHeader };

type TableProps = TableHTMLAttributes<HTMLTableElement> & {
  /** Accessible name for the keyboard-scrollable wrapper when the table overflows. */
  scrollRegionLabel?: string;
};

export const Table = forwardRef<HTMLTableElement, TableProps>(function Table({ scrollRegionLabel, ...props }, forwardedRef) {
  const tableRef = useRef<HTMLTableElement | null>(null);

  useEffect(() => {
    const table = tableRef.current;
    const region = table?.parentElement;
    if (!table || !region) return;

    const updateScrollRegion = () => {
      const overflowing = region.scrollWidth > region.clientWidth + 1;
      const scrolledRightEnd = region.scrollLeft + region.clientWidth >= region.scrollWidth - 2;
      region.dataset.tableOverflow = overflowing ? 'true' : 'false';
      region.dataset.tableScrollRight = overflowing && !scrolledRightEnd ? 'true' : 'false';
      if (overflowing) {
        const caption = table.querySelector('caption')?.textContent?.trim();
        const label = scrollRegionLabel || caption;
        region.tabIndex = 0;
        region.classList.add('focus-visible:outline-none', 'focus-visible:ring-2', 'focus-visible:ring-ring', 'focus-visible:ring-offset-2', 'rounded-sm');
        if (label) {
          region.setAttribute('role', 'region');
          region.setAttribute('aria-label', label);
        } else {
          region.removeAttribute('role');
          region.removeAttribute('aria-label');
        }
      } else {
        region.tabIndex = -1;
        region.removeAttribute('role');
        region.removeAttribute('aria-label');
        region.classList.remove('focus-visible:outline-none', 'focus-visible:ring-2', 'focus-visible:ring-ring', 'focus-visible:ring-offset-2', 'rounded-sm');
      }
    };
    const scrollWithArrowKeys = (event: KeyboardEvent) => {
      if (event.target !== region || region.tabIndex !== 0 || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
      event.preventDefault();
      region.scrollBy({ left: event.key === 'ArrowRight' ? 48 : -48 });
    };

    updateScrollRegion();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateScrollRegion);
    observer?.observe(region);
    observer?.observe(table);
    region.addEventListener('scroll', updateScrollRegion, { passive: true });
    region.addEventListener('keydown', scrollWithArrowKeys);
    window.addEventListener('resize', updateScrollRegion);
    return () => {
      observer?.disconnect();
      region.removeEventListener('scroll', updateScrollRegion);
      region.removeEventListener('keydown', scrollWithArrowKeys);
      window.removeEventListener('resize', updateScrollRegion);
    };
  }, [scrollRegionLabel]);

  return (
    <DesignTable
      {...props}
      data-erp-table=""
      ref={(node) => {
        tableRef.current = node;
        if (typeof forwardedRef === 'function') forwardedRef(node);
        else if (forwardedRef) forwardedRef.current = node;
      }}
    />
  );
});

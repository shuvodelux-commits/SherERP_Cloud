import { Component, Suspense, useEffect, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';
import { Button } from '../Button';

class PageErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return (
        <section role="alert" className="rounded-xl border border-border bg-card p-4">
          <h1 className="text-lg font-semibold">This page could not open</h1>
          <p className="my-3 text-sm text-ink-500">Check your connection and reload. You can still use the menu to open another page.</p>
          <p lang="bn" className="mb-3 text-sm text-ink-500">সংযোগ পরীক্ষা করে আবার খুলুন। অন্য পেজ খুলতে মেনু ব্যবহার করুন।</p>
          <Button onClick={() => window.location.reload()}>Reload page</Button>
        </section>
      );
    }
    return this.props.children;
  }
}

/**
 * Delayed, zero-flash route fallback: stays invisible for the first 180ms so
 * preloaded or fast routes never flicker a loading card; if a cold chunk takes
 * longer on slow mobile data, reveals a subtle top progress bar + quiet shimmer.
 */
function DelayedRouteFallback() {
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(() => setVisible(true), 180);
    return () => window.clearTimeout(timer);
  }, []);

  if (!visible) {
    return <div className="min-h-[240px]" aria-hidden="true" />;
  }

  return (
    <div role="status" aria-live="polite" aria-busy="true" data-page-loading="true" className="space-y-4">
      <div className="fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden bg-teal-500/15" aria-hidden="true">
        <div className="h-full w-1/3 animate-pulse rounded-full bg-teal-600" />
      </div>
      <div aria-hidden="true" className="flex items-center justify-between gap-3">
        <div className="h-7 w-44 animate-pulse rounded-lg bg-ink-100/80" />
        <div className="h-9 w-28 animate-pulse rounded-lg bg-ink-100/80" />
      </div>
      <div aria-hidden="true" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="h-20 animate-pulse rounded-xl border border-border bg-card" />
        <div className="h-20 animate-pulse rounded-xl border border-border bg-card" />
        <div className="hidden h-20 animate-pulse rounded-xl border border-border bg-card lg:block" />
        <div className="hidden h-20 animate-pulse rounded-xl border border-border bg-card lg:block" />
      </div>
      <div aria-hidden="true" className="h-64 animate-pulse rounded-xl border border-border bg-card" />
    </div>
  );
}

/** Keep navigation and workspace providers mounted while a page downloads. */
export function PageBoundary({ children }: { children: ReactNode }) {
  const { pathname } = useLocation();
  return (
    <PageErrorBoundary key={pathname}>
      <Suspense fallback={<DelayedRouteFallback />}>{children}</Suspense>
    </PageErrorBoundary>
  );
}

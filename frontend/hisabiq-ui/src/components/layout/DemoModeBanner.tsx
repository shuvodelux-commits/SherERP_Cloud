import { ExternalLink, RotateCcw, Sparkles } from 'lucide-react';
import { resetDemoSandbox, resolveDemoSignupUrl } from '../../utils/demoSandbox';

export function DemoModeBanner() {
  const env = (import.meta as ImportMeta & {
    env?: { VITE_HISABIQ_DEMO_SIGNUP_URL?: string };
  }).env;
  const signupUrl = resolveDemoSignupUrl(env?.VITE_HISABIQ_DEMO_SIGNUP_URL);

  return (
    <div
      data-demo-banner=""
      data-print-hide=""
      role="region"
      aria-label="Interactive demo mode"
      className="sticky top-0 z-[60] flex min-h-9 flex-wrap items-center justify-between gap-2 border-b border-border/20 bg-inverse px-3 py-1.5 text-xs text-inverse-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <Sparkles className="size-3.5 shrink-0 opacity-90" aria-hidden="true" />
        <span className="font-semibold tracking-tight">Interactive Demo</span>
        <span lang="bn" className="hidden font-bn opacity-80 sm:inline">
          · লাইভ ডেমো
        </span>
        <span className="hidden opacity-80 md:inline">
          — Explore POS, invoices, stock &amp; reports freely. Changes stay in your browser.
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          onClick={() => resetDemoSandbox()}
          className="inline-flex h-7 items-center gap-1.5 rounded-full border border-inverse-foreground/25 px-2.5 text-[11px] font-medium text-inverse-foreground transition-colors hover:bg-inverse-foreground/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inverse-foreground/60"
        >
          <RotateCcw className="size-3" aria-hidden="true" />
          <span>Reset demo</span>
        </button>
        <a
          href={signupUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex h-7 items-center gap-1.5 rounded-full bg-card px-3 text-[11px] font-semibold text-ink transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inverse-foreground/60"
        >
          <span>Create free shop</span>
          <ExternalLink className="size-3" aria-hidden="true" />
        </a>
      </div>
    </div>
  );
}

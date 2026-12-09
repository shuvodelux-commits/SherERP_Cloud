import type { ComponentType } from 'react';
import { CircleAlert, LoaderCircle, LockKeyhole, PackageSearch, SearchX } from 'lucide-react';
import { Button } from './Button';

export type FeedbackKind = 'empty' | 'no-results' | 'error' | 'permission' | 'loading';
const icons = { empty: PackageSearch, 'no-results': SearchX, error: CircleAlert, permission: LockKeyhole, loading: LoaderCircle };

/** Low-text, bilingual empty/loading/error state used across all ERP modules. */
export function FeedbackState({
  kind,
  title,
  titleBn,
  description,
  icon,
  compact = false,
  action,
  secondaryAction,
}: {
  kind: FeedbackKind;
  title: string;
  titleBn?: string;
  description?: string;
  icon?: ComponentType<{ className?: string }>;
  compact?: boolean;
  action?: { label: string; onClick: () => void; variant?: 'default' | 'outline' };
  secondaryAction?: { label: string; onClick: () => void };
}) {
  const Icon = icon ?? icons[kind];
  const primaryVariant = action?.variant ?? (kind === 'empty' ? 'default' : 'outline');
  return (
    <div
      data-feedback-state={kind}
      className={compact ? 'px-4 py-8 text-center' : 'rounded-xl border border-border bg-card px-5 py-10 text-center'}
      role={kind === 'error' ? 'alert' : kind === 'loading' ? 'status' : undefined}
      aria-busy={kind === 'loading' || undefined}
    >
      <div className="mx-auto flex size-11 items-center justify-center rounded-full bg-ink-50">
        <Icon
          className={'size-5 ' + (kind === 'error' ? 'text-danger' : 'text-ink-400') + (kind === 'loading' ? ' animate-spin motion-reduce:animate-none' : '')}
          aria-hidden="true"
        />
      </div>
      <p className="mt-3 text-sm font-semibold text-ink">{title}</p>
      {titleBn && <p lang="bn" className="mt-0.5 font-bn text-xs text-ink-500">{titleBn}</p>}
      {description && <p className="mx-auto mt-1.5 max-w-sm text-xs leading-relaxed text-ink-500">{description}</p>}
      {(action || secondaryAction) && kind !== 'loading' && (
        <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
          {action && <Button size="sm" variant={primaryVariant} onClick={action.onClick}>{action.label}</Button>}
          {secondaryAction && <Button size="sm" variant="outline" onClick={secondaryAction.onClick}>{secondaryAction.label}</Button>}
        </div>
      )}
    </div>
  );
}

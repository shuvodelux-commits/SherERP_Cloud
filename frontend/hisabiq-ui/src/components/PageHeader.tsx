import React from 'react';
import { useModuleSettingsAction } from '../settings/ModuleSettingsToolbarContext';
import { useUiCopy } from '../i18n/useUiCopy';

type PageHeaderProps = {
  title: string;
  titleBn?: string;
  description?: string;
  /** Optional formatted description; plain text remains the fallback for all existing pages. */
  descriptionContent?: React.ReactNode;
  descriptionBn?: string;
  actions?: React.ReactNode;
  /** When a module places its existing Settings button directly in its action group. */
  showModuleSettings?: boolean;
  /** Keep the title and action buttons on one row; used by the Party workspace on tablets. */
  compact?: boolean;
};

export function PageHeader({ title, titleBn, description, descriptionContent, descriptionBn, actions, compact = false, showModuleSettings = true }: PageHeaderProps) {
  const { language, text, showHelper } = useUiCopy();
  const moduleSettingsAction = useModuleSettingsAction();
  const headerSettingsAction = showModuleSettings ? moduleSettingsAction : null;
  return (
    <div
      data-erp-page-header=""
      className={compact
        ? "flex min-w-0 flex-nowrap items-center justify-between gap-2"
        : "flex min-w-0 flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3"}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h1 className={compact ? "whitespace-nowrap text-lg font-semibold tracking-tight text-ink xl:text-xl" : "break-words [text-wrap:balance] text-xl font-semibold tracking-tight text-ink sm:whitespace-nowrap"}>{titleBn ? text(title, titleBn) : title}</h1>
          {showHelper && titleBn && <span className="font-bn text-sm text-ink-500">{titleBn}</span>}
        </div>
        {(descriptionContent ?? description) && <p className={compact ? "mt-0.5 text-xs text-ink-500 xl:text-sm" : "mt-0.5 text-sm text-ink-500"}>{descriptionContent ?? (descriptionBn && language === "Bangla" ? descriptionBn : description)}</p>}
      </div>
      {(actions || headerSettingsAction) && (
        <div
          data-erp-page-header-actions=""
          className={compact
            ? "flex shrink-0 flex-nowrap items-center justify-end gap-1.5 xl:gap-2"
            : "flex shrink-0 flex-wrap items-center justify-end gap-2"}
        >
          {headerSettingsAction}
          {actions}
        </div>
      )}
    </div>
  );

}
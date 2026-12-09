import { useState } from 'react';
import {SourceDeleteAction} from '../../deletion/SourceDeleteAction';
import { ChevronRight, Copy, ExternalLink, Eye, Pencil, Printer, Trash2 } from 'lucide-react';
import { FloatingPanel } from '../layout/FloatingPanel';
import { ActionMenuList, ActionMenuItem, ActionMenuDivider, ActionMenuTrigger } from '../layout/ActionMenu';
import { PartyActionSheet } from '../parties/PartyActionSheet';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { taka } from '../../utils/currency';
import type { UnifiedTransaction } from '../../types/transactions';
import { daybookActionAvailability, resolveGrantedPermissions } from '../../utils/permissions';
import { daybookContextActions } from '../../utils/moduleUiActions';
import { useUiCopy } from '../../i18n/useUiCopy';
import { useSession } from '../../integration/SessionProvider.tsx';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store.ts';

export function DaybookActions({
  transaction,
  onOpen,
  onEdit,
  onDelete,
  onGoToSource,
  onPrint,
  onDuplicate
}: {
  transaction: UnifiedTransaction;
  onOpen: (transaction: UnifiedTransaction) => void;
  onEdit: (transaction: UnifiedTransaction) => void;
  onDelete: (transaction: UnifiedTransaction) => void;
  onGoToSource: (transaction: UnifiedTransaction) => void;
  onPrint: (transaction: UnifiedTransaction) => void;
  onDuplicate: (transaction: UnifiedTransaction) => void;
}) {
  const { text } = useUiCopy();
  const { snapshot: sessionSnapshot } = useSession();
  const liveMode = isSherErpLiveModeActive();
  const isMobile = useMediaQuery('(max-width: 639px)');
  const [sheetOpen, setSheetOpen] = useState(false);
  const grantedPermissions = resolveGrantedPermissions(sessionSnapshot, liveMode);
  const label = `${text('Actions for', 'কাজ')} ${transaction.reference}`;
  const availability = daybookActionAvailability(transaction.source, grantedPermissions);
  const extra = daybookContextActions(transaction.source);
  const canOpen = availability.open;
  const canLiveDelete = liveMode && transaction.status !== 'Deleted' && availability.delete;

  if (isMobile) {
    const items: Array<{ key: string; icon: React.ComponentType<{ className?: string }>; label: string; destructive?: boolean; run: () => void }> = [
      ...(canOpen ? [{ key: 'open', icon: Eye, label: text('Open', 'খুলুন'), run: () => onOpen(transaction) }] : []),
      ...(availability.edit && transaction.status !== 'Deleted' ? [{ key: 'edit', icon: Pencil, label: text('Edit', 'সম্পাদনা'), run: () => onEdit(transaction) }] : []),
      ...(extra.includes('print') ? [{ key: 'print', icon: Printer, label: text('Print', 'প্রিন্ট'), run: () => onPrint(transaction) }] : []),
      ...(extra.includes('duplicate') && transaction.status !== 'Deleted' ? [{ key: 'dup', icon: Copy, label: text('Duplicate', 'নকল তৈরি'), run: () => onDuplicate(transaction) }] : []),
      ...(extra.includes('go-source') && canOpen ? [{ key: 'source', icon: ExternalLink, label: text('Go to source', 'মূল লেনদেনে যান'), run: () => onGoToSource(transaction) }] : []),
      ...(canLiveDelete ? [{ key: 'delete', icon: Trash2, label: text('Delete / reverse', 'মুছুন / বাতিল'), destructive: true, run: () => onDelete(transaction) }] : []),
    ];
    return (
      <>
        <ActionMenuTrigger
          label={label}
          expanded={sheetOpen}
          onClick={() => setSheetOpen(true)}
          className="border border-border bg-card lg:border-transparent"
        />
        <PartyActionSheet
          open={sheetOpen}
          onClose={() => setSheetOpen(false)}
          title={`${transaction.reference} · ${taka(transaction.amount)}`}
          titleBn={text('Transaction Actions', 'লেনদেন সংক্রান্ত কাজ')}
          side="bottom"
        >
          <div data-mobile-daybook-sheet="" role="group" aria-label={label} className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
            {items.map(({ key, icon: Icon, label: itemLabel, destructive, run }) => (
              <button
                key={key}
                type="button"
                onClick={() => { setSheetOpen(false); run(); }}
                className={`flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left text-sm font-medium transition-colors ${
                  destructive ? 'text-danger hover:bg-danger-bg/60' : 'text-ink hover:bg-ink-50'
                }`}
              >
                <Icon className={`size-4 shrink-0 ${destructive ? 'text-danger' : 'text-ink-500'}`} aria-hidden="true" />
                <span className="min-w-0 flex-1">{itemLabel}</span>
                <ChevronRight className="size-4 shrink-0 text-ink-400" aria-hidden="true" />
              </button>
            ))}
          </div>
        </PartyActionSheet>
      </>
    );
  }

  return (
    <FloatingPanel
      label={label}
      width={190}
      trigger={({ toggle, open }) => (
        <ActionMenuTrigger label={label} expanded={open} onClick={toggle} className="border border-border bg-card lg:border-transparent" />
      )}>
      {(close) => (
        <ActionMenuList>
          {canOpen && <ActionMenuItem icon={Eye} onClick={() => { close(); onOpen(transaction); }}>{text('Open','খুলুন')}</ActionMenuItem>}
          {availability.edit && transaction.status !== 'Deleted' && <ActionMenuItem icon={Pencil} onClick={() => { close(); onEdit(transaction); }}>{text('Edit','সম্পাদনা')}</ActionMenuItem>}
          {extra.includes('print') && <ActionMenuItem icon={Printer} onClick={() => { close(); onPrint(transaction); }}>{text('Print','প্রিন্ট')}</ActionMenuItem>}
          {extra.includes('duplicate') && transaction.status !== 'Deleted' && <ActionMenuItem icon={Copy} onClick={() => { close(); onDuplicate(transaction); }}>{text('Duplicate','নকল তৈরি')}</ActionMenuItem>}
          {extra.includes('go-source') && canOpen && <ActionMenuItem icon={ExternalLink} onClick={() => { close(); onGoToSource(transaction); }}>{text('Go to source','মূল লেনদেনে যান')}</ActionMenuItem>}
          {canLiveDelete ? (
            <>
              <ActionMenuDivider />
              <ActionMenuItem icon={Trash2} tone="destructive" onClick={() => { close(); onDelete(transaction); }}>
                {text('Delete / reverse', 'মুছুন / বাতিল')}
              </ActionMenuItem>
            </>
          ) : !liveMode ? (
            <SourceDeleteAction kind="projection"/>
          ) : null}
        </ActionMenuList>
      )}
    </FloatingPanel>
  );
}

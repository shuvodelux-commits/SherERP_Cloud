import {SourceDeleteAction} from '../../deletion/SourceDeleteAction';
import { Copy, ExternalLink, Eye, Pencil, Printer } from 'lucide-react';
import { FloatingPanel } from '../layout/FloatingPanel';
import { ActionMenuList, ActionMenuItem, ActionMenuTrigger } from '../layout/ActionMenu';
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
  onDelete: _onDelete,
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
  const grantedPermissions = resolveGrantedPermissions(sessionSnapshot, isSherErpLiveModeActive());
  const label = `${text('Actions for', 'কাজ')} ${transaction.reference}`;
  const availability = daybookActionAvailability(transaction.source, grantedPermissions);
  const extra = daybookContextActions(transaction.source);
  const canOpen = availability.open;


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
        <SourceDeleteAction kind="projection"/></ActionMenuList>
      )}
    </FloatingPanel>
  );
}

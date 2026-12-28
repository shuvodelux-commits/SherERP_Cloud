import { canStaffActOnDate } from '../../utils/partyLedgerRulesUi.ts';
import { useSession } from '../../integration/SessionProvider.tsx';
import { businessToday } from '../../utils/dateRange';
import {useTenantSettings} from '../../settings/TenantSettingsProvider';
import {canManage} from '../../settings/model';
import React, {useId, useState} from 'react';
import { ChevronRight, Eye, Pencil, Printer, RotateCcw, Trash2, ExternalLink, CornerUpLeft } from 'lucide-react';
import { FloatingPanel } from '../layout/FloatingPanel';
import { ActionMenuList, ActionMenuItem, ActionMenuDivider, ActionMenuTrigger } from '../layout/ActionMenu';
import { PartyActionSheet } from './PartyActionSheet';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store.ts';
import { taka } from '../../utils/currency';
import type { PartyAction, PartyLedgerRow } from '../../types/partyLedger';
import {useUiCopy} from '../../i18n/useUiCopy';
import {partyLedgerActionLabel} from '../../i18n/partyLedgerCopy';

type Availability={action:PartyAction;enabled:boolean;reason?:string};
type Props={row:PartyLedgerRow;actions:Availability[];onAction:(action:PartyAction,row:PartyLedgerRow)=>void};
const icons:Record<PartyAction,React.ComponentType<{className?:string}>>={
  view:Eye,edit:Pencil,delete:Trash2,reverse:RotateCcw,print:Printer,return:CornerUpLeft,source:ExternalLink
};
export function PartyLedgerRowActions({row,actions,onAction}:Props){
  const {text,language}=useUiCopy();
  const reasonId=useId();
  const isMobile=useMediaQuery('(max-width: 639px)');
  const [sheetOpen,setSheetOpen]=useState(false);
  const liveMode=isSherErpLiveModeActive();
  const {state,actorId}=useTenantSettings();
  const {snapshot:sessionSnapshot}=useSession();
  const isStaff = sessionSnapshot.status === 'authenticated' && sessionSnapshot.features.includes('staff-rbac');
  const staffRole = sessionSnapshot.status === 'authenticated' ? sessionSnapshot.roleName : '';
  const staffPerms = sessionSnapshot.status === 'authenticated' ? sessionSnapshot.staffPermissions : undefined;
  const staffOverrides = sessionSnapshot.status === 'authenticated' ? sessionSnapshot.staffUserOverrides : undefined;
  const dayWindowModule =
    ['purchase','purchase-return'].includes(row.source) ? 'purchases'
    : ['sale','sale-return'].includes(row.source) ? 'sales'
    : 'parties';
  const todayIso = businessToday();
  const editWindow = canStaffActOnDate({
    isStaff,
    role: staffRole,
    permissions: staffPerms,
    userOverrides: staffOverrides,
    moduleKey: dayWindowModule,
    action: 'edit',
    entryDate: row.date,
    todayIso,
  });
  const deleteWindow = canStaffActOnDate({
    isStaff,
    role: staffRole,
    permissions: staffPerms,
    userOverrides: staffOverrides,
    moduleKey: dayWindowModule,
    action: 'delete',
    entryDate: row.date,
    todayIso,
  });
  const permitted=canManage(state,actorId,['purchase','purchase-return','supplier-payment','supplier-credit-refund'].includes(row.source)?'purchases':['sale','sale-return','customer-payment','customer-credit-refund','customer-credit-apply'].includes(row.source)?'sales':'money');
  const applyGate = (a: Availability): Availability => {
    if (a.action === 'edit' && !editWindow.allowed) {
      return {
        ...a,
        enabled: false,
        reason: text(
          `Blocked by role edit window (${editWindow.window}).`,
          `আপনার ভূমিকার সম্পাদনার সময়সীমা (${editWindow.window}) অতিক্রম করেছে।`,
        ),
      };
    }
    if (['delete', 'reverse'].includes(a.action)) {
      if (!permitted) {
        return { ...a, enabled: false, reason: 'Current actor lacks permission for this module.' };
      }
      if (!deleteWindow.allowed) {
        return {
          ...a,
          enabled: false,
          reason: text(
            `Blocked by role delete window (${deleteWindow.window}).`,
            `আপনার ভূমিকার মুছে ফেলার সময়সীমা (${deleteWindow.window}) অতিক্রম করেছে।`,
          ),
        };
      }
    }
    return a;
  };
  const shown = actions.some(a=>a.action==='delete') ? actions : [...actions,{action:'delete' as const,enabled:!!actions.find(a=>a.action==='reverse'&&a.enabled),reason:actions.find(a=>a.action==='reverse')?.reason??'No verified original source delete command is connected.'}];
  const ordered = shown
    .map(applyGate)
    .filter(a=>a.action!=='delete')
    .concat(shown.filter(a=>a.action==='delete').map(applyGate));

  if (isMobile) {
    const amount = row.debit > 0 ? row.debit : row.credit;
    const sheetTitle = `${row.reference || row.id}${amount > 0 ? ' · ' + taka(amount) : ''}`;
    return <>
      <ActionMenuTrigger
        label={text('Actions for','কাজ')+' '+(row.reference??row.id)}
        expanded={sheetOpen}
        onClick={()=>setSheetOpen(true)}
      />
      <PartyActionSheet
        open={sheetOpen}
        onClose={()=>setSheetOpen(false)}
        title={sheetTitle}
        titleBn={text('Transaction Action','লেনদেন সংক্রান্ত কাজ')}
        side="bottom"
      >
        <div data-mobile-action-sheet="" role="group" aria-label={text('Transaction row actions','লেনদেনের সারির কাজ')} className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
          {ordered.map(({action,enabled,reason})=>{
            const Icon=icons[action];
            const destructive=(action==='delete'||action==='reverse');
            return (
              <button
                key={action}
                type="button"
                disabled={!enabled}
                onClick={()=>{setSheetOpen(false);onAction(action,row);}}
                className={`flex min-h-12 w-full items-center gap-3 px-4 py-3 text-left text-sm font-medium transition-colors ${
                  !enabled
                    ? 'cursor-not-allowed text-ink-400 opacity-60'
                    : destructive
                      ? 'text-danger hover:bg-danger-bg/60'
                      : 'text-ink hover:bg-ink-50'
                }`}
              >
                <Icon className={`size-4 shrink-0 ${destructive && enabled ? 'text-danger' : 'text-ink-500'}`} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block">{partyLedgerActionLabel(language,action)}</span>
                  {!enabled && !liveMode && reason && (
                    <span className="mt-0.5 block text-[11px] font-normal text-ink-500">{reason}</span>
                  )}
                </span>
                <ChevronRight className="size-4 shrink-0 text-ink-400" aria-hidden="true" />
              </button>
            );
          })}
        </div>
      </PartyActionSheet>
    </>;
  }

  return <FloatingPanel label={text('Transaction actions for','লেনদেনের কাজ')+' '+(row.reference??row.id)} width={220}
    trigger={({toggle,open})=><ActionMenuTrigger
      label={text('Actions for','কাজ')+' '+(row.reference??row.id)}
      expanded={open} onClick={toggle} />}
    >{close=><ActionMenuList aria-label={text('Transaction row actions','লেনদেনের সারির কাজ')}>
      {ordered.map(({action,enabled,reason},index)=>{
        const Icon=icons[action];
        const destructive=(action==='delete'||action==='reverse');
        const firstDestructive=destructive&&!ordered.slice(0,index).some(item=>item.action==='delete'||item.action==='reverse');
        return <React.Fragment key={action}>
          {firstDestructive && <ActionMenuDivider/>}
          <ActionMenuItem icon={Icon} tone={destructive?'destructive':'neutral'} disabled={!enabled}
            title={reason??partyLedgerActionLabel(language,action)} aria-describedby={!enabled&&!liveMode?reasonId+action:undefined}
            onClick={()=>{close();onAction(action,row);}}>
            {partyLedgerActionLabel(language,action)}
          </ActionMenuItem>{!enabled&&!liveMode&&<p id={reasonId+action} className="px-3 pb-2 text-[11px] font-normal text-ink-600">{text(reason??'No source command is connected.','এই মূল লেনদেনের নিরাপদ নির্দেশ সংযুক্ত নয় অথবা অনুমতি নেই।')}</p>}
        </React.Fragment>;
      })}
    </ActionMenuList>}</FloatingPanel>;
}

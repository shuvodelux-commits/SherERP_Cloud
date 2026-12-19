import { useId } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { LayoutGroup, motion, useReducedMotion } from 'framer-motion';
import { PartyAvatar } from '../PartyAvatar';
import { Input } from '../Input';
import { RoleBadge } from './RoleBadge';
import { partyRoles } from '../../data/parties';
import type { Party, PartyRole } from '../../types/erp';
import { taka } from '../../utils/currency';
import {useUiCopy} from '../../i18n/useUiCopy';
import {partyRoleLabel} from '../../i18n/partyCopy';
import { usePartyDirectoryKeyboard } from './usePartyDirectoryKeyboard';
import { rowFlashProps } from '../../hooks/useRowFlash';

type PartyDirectoryProps = {
  parties: Party[];
  selectedId: string;
  flashedPartyId?: string | null;
  onSelect: (id: string) => void;
  role: PartyRole | 'All';
  onRole: (r: PartyRole | 'All') => void;
  query: string;
  onQuery: (q: string) => void;
};

export function PartyDirectory({ parties, selectedId, flashedPartyId, onSelect, role, onRole, query, onQuery }: PartyDirectoryProps) {
  const {text,language}=useUiCopy();
  const scopeId = useId();
  const reducedMotion = useReducedMotion();
  const {listRef,tabStopId,onSearchKeyDown,onListKeyDown,onOptionFocus}=usePartyDirectoryKeyboard(parties,selectedId);
  return (
    <div style={{fontFeatureSettings:'normal',fontVariantNumeric:'proportional-nums'}} className="flex min-h-0 min-w-0 flex-col rounded-xl border border-border bg-card shadow-card">
      <div className="space-y-2 border-b border-border p-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 z-10 size-4 -translate-y-1/2 text-ink-400" aria-hidden="true" />
          <Input
            value={query}
            onKeyDown={onSearchKeyDown}
            onChange={(e) => onQuery(e.target.value)}
            placeholder={text('Search name or phone…','নাম বা ফোন দিয়ে খুঁজুন…')}
            aria-label={text('Search parties','পার্টি খুঁজুন')}
            className="h-8 w-full rounded-md border border-border pl-8 pr-3 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20" />
          
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label={text('Filter by role','সম্পর্ক অনুযায়ী বাছুন')}>
          {(['All', ...partyRoles] as (PartyRole | 'All')[]).map((r) =>
          <button
            key={r}
            type="button"
            aria-pressed={role === r}
            onClick={() => onRole(r)}
            className={`h-6 rounded-md px-2 text-[11.5px] font-medium transition-colors ${
            role === r ? 'bg-inverse text-inverse-foreground' : 'bg-ink-50 text-ink-600 hover:bg-ink-100'}`
            }>
            
              {r==='All'?text('All','সব'):partyRoleLabel(r,language)}
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center justify-between px-3 py-1.5 text-[11px] font-medium uppercase tracking-wider text-ink-400">
        <span>{parties.length} {text('parties','পার্টি')}</span>
        <span>{text('Balance','জের')}</span>
      </div>

      <LayoutGroup id={scopeId}>
        <ul ref={listRef} onKeyDown={onListKeyDown} data-party-directory-list className="max-h-[calc(100vh-290px)] min-h-[320px] flex-1 space-y-1 overflow-auto p-2 scrollbar-thin" role="listbox" aria-label={text('Parties','পার্টি তালিকা')}>
          {parties.map((p) => {
            const active = p.id === selectedId;
            return (
              <li key={p.id} role="presentation">
                <button role="option" aria-selected={active} type="button"
                  {...rowFlashProps(flashedPartyId === p.id)}
                  tabIndex={p.id===tabStopId?0:-1} onFocus={()=>onOptionFocus(p.id)}
                  onClick={() => onSelect(p.id)}
                  className={`relative flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-left transition-colors duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  active ? 'text-ink ring-1 ring-sidebar-primary/35' : 'text-ink-700 hover:bg-ink-50'}`
                  }>
                  {active && (
                    <motion.span
                      aria-hidden="true"
                      data-party-selected-card=""
                      layoutId={reducedMotion ? undefined : 'party-directory-active-card'}
                      initial={false}
                      transition={{ duration: reducedMotion ? 0 : 0.28, ease: [0.2, 0, 0, 1] }}
                      className="pointer-events-none absolute inset-0 rounded-lg bg-accent shadow-xs"
                    />
                  )}
                  <span className={`relative z-10 shrink-0 rounded-full transition-shadow duration-200 ${
                    active ? 'ring-2 ring-sidebar-primary ring-offset-2 ring-offset-card' : ''
                  }`}>
                    <PartyAvatar name={p.name} color={p.avatarColor} image={p.image} size={34} />
                  </span>
                  <div className="relative z-10 min-w-0 flex-1">
                    <p className={`truncate text-[13px] ${active ? 'font-semibold text-ink' : 'font-medium text-ink'}`}>{p.name}</p>
                    <div className="mt-0.5 flex items-center gap-1">
                      {p.roles.map((r) =>
                      <RoleBadge key={r} role={r} />
                      )}
                      <span className="truncate text-[11px] text-ink-400">· {p.lastActivity}</span>
                    </div>
                  </div>
                  <div className="relative z-10 flex shrink-0 items-center gap-1.5">
                    <div className="text-right">
                      {role==='All'&&p.roles.length>1?
                        <><p className="text-[12px] font-semibold text-ink-600">{text('Multiple ledgers','একাধিক খাতা')}</p>
                          <p className="text-[10.5px] text-ink-400">{text('Select relationship','কোন সম্পর্কের হিসাব দেখবেন?')}</p></>:
                        <><p className={`text-[13px] font-semibold ${p.balance > 0 ? 'text-teal-700' : p.balance < 0 ? 'text-danger' : 'text-ink-400'}`}>
                          {p.balance === 0 ? '৳0' : taka(Math.abs(p.balance))}
                        </p>
                        <p className="text-[10.5px] text-ink-400">{p.balance > 0 ? text('Receivable','পাওনা') : p.balance < 0 ? text('Payable','দেনা') : text('Settled','হিসাব মিটেছে')}</p></>}
                    </div>
                    <ChevronRight
                      aria-hidden="true"
                      data-party-selected-pointer=""
                      className={`size-4 shrink-0 transition-transform duration-200 ${
                        active ? 'translate-x-0.5 text-sidebar-primary opacity-100' : 'text-ink-400 opacity-0'
                      }`}
                    />
                  </div>
                </button>
              </li>);

          })}
          {parties.length === 0 && <li className="px-3 py-10 text-center text-sm text-ink-500">{text('No parties found.','কোনো পার্টি পাওয়া যায়নি।')}</li>}
        </ul>
      </LayoutGroup>
    </div>);

}

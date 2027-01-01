import {useTenantSettings} from '../settings/TenantSettingsProvider';
import {sourceDeleteAuthority} from '../deletion/authority';
import {useRecoveryDelete} from '../recovery/useRecoveryDelete';
import {matchesSearch as fuzzyMatch} from '../utils/fuzzySearch';
import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeftRight, Plus, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../components/Dialog';
import { FeedbackState } from '../components/FeedbackState';
import { PageHeader } from '../components/PageHeader';
import { PartyActionSheet } from '../components/parties/PartyActionSheet';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useRowFlash } from '../hooks/useRowFlash';
import {useUiCopy} from '../i18n/useUiCopy';
import { PartyDirectory } from '../components/parties/PartyDirectory';
import { PartyDirectoryResponsive } from '../components/parties/PartyDirectoryResponsive';
import { PartyDetailAdaptive as PartyDetail } from '../components/parties/PartyDetailAdaptive';
import {getVendorPreviewSnapshot,subscribeVendorPreview} from '../vendor/vendorPreviewStore';
import {projectVendorPartyProfile} from '../vendor/vendorPartyProjection';
import {vendorWorkLink,type VendorWorkTab} from '../vendor/vendorRoute';
import { PartyEditorDialog } from '../components/parties/PartyEditorDialog';
import { PartyImportDialog } from '../components/parties/PartyImportDialog';
import {PartyExcelImportDialog} from '../components/parties/PartyExcelImportDialog';
import { getPartyPreviewSnapshot, subscribePartyPreview, dispatchPartyPreview, replacePartyPreviewId } from '../data/partyPreviewStore';
import { availableParties, availablePurchases } from '../data/erpDemoStore';
import { matchesPartySearch, resolvePartySelection } from '../utils/partyIdentity';
import type { Party, PartyRole, LedgerEntry, LedgerEntryType } from '../types/erp';
import type { PartyDraft, PartyLedgerSource, PartyLedgerRow, PartyAction, PartyOpeningPayload } from '../types/partyLedger';
import { projectPartyStatement, pagedStatementRows, computePartyBalanceSummary } from '../utils/partyLedger';
import { ledgerActionAvailability, partySourceRoute } from '../utils/partyActions';
import { resolveGrantedPermissions } from '../utils/permissions';
import { useSession } from '../integration/SessionProvider.tsx';
import {
  archiveSherErpPartyStrict,
  isSherErpLiveModeActive,
  persistSherErpPartyCreate,
  persistSherErpPartyOpening,
  persistSherErpPartyPayment,
  persistSherErpPartyUpdate,
  postSherErpCustomerSplitPayment,
  postSherErpPartyAdjustment,
  postSherErpPartyContraOffset,
  postSherErpSupplierSplitPayment,
  refundSherErpPartyAdvanceByRelationship,
  updateSherErpCustomerPayment,
  updateSherErpPartyOpeningAudited,
  updateSherErpSupplierPayment,
  voidSherErpCustomerPayment,
  voidSherErpSupplierPayment,
  withSuppressedLiveWriteHooks,
} from '../integration/shererp-live-store.ts';
import { invalidateSherErpDomains } from '../data/moneyAccountsStore';
import { businessToday, type IsoRange } from '../utils/dateRange';
import { taka } from '../utils/currency';
import { isPartyOpening } from '../utils/partyOpening';
import type { PartyWorkspaceContext } from '../utils/partyNavigation';

const ledgerType = (kind:PartyLedgerSource): LedgerEntryType => {
  if(kind==='sale')return 'invoice';
  if(kind==='purchase')return 'purchase';
  if(kind==='opening')return 'opening';
  if(kind==='note')return 'note';
  if(kind.endsWith('return')||kind==='customer-credit-refund')return 'return';
  return 'payment';
};
const displayDate=(iso:string)=>new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'})
  .format(new Date(iso+'T12:00:00Z'));

export function Parties() {
  const {currentAuthority}=useTenantSettings();
  const { snapshot: sessionSnapshot } = useSession();
  const liveMode = isSherErpLiveModeActive();
  const grantedPermissions = resolveGrantedPermissions(sessionSnapshot, liveMode);
 const recoveryDelete=useRecoveryDelete();
  const {text:uiText}=useUiCopy();
  const [params,setParams]=useSearchParams();
  const navigate=useNavigate();
  const location=useLocation();
  const returnState=location.state as {hisabiqSource?:string;partyWorkspace?:PartyWorkspaceContext}|null;
  const restored=returnState?.hisabiqSource==='party-pos-return'?returnState.partyWorkspace:undefined;
  const [range,setRange]=useState<IsoRange>(restored?.range??{from:'',to:''});
  const [kind,setKind]=useState(restored?.kind??'All types');
  const [ledgerQuery,setLedgerQuery]=useState(restored?.ledgerQuery??'');
  const [page,setPage]=useState(restored?.page??1);
  const [pageSize,setPageSize]=useState(restored?.pageSize??25);
  const [showVoided,setShowVoided]=useState(false);
  const [statementOpen,setStatementOpen]=useState(false);
  const [role,setRole]=useState<PartyRole|'All'>(restored?.role??'All');
  const routeRole=params.get('role'),routeGroup=params.get('group'),routeId=params.get('id');
  useEffect(()=>{
   if(routeId)return;
   const known:PartyRole[]=['Customer','Supplier','Vendor','Lender','Borrower','Owner','Payee'];
   setRole(routeGroup?'All':known.includes(routeRole as PartyRole)?routeRole as PartyRole:'All');
  },[routeRole,routeGroup,routeId]);
  const [query,setQuery]=useState(restored?.query??'');
  const [chooserOpen,setChooserOpen]=useState(false);
  const isTablet=useMediaQuery('(min-width: 768px)');
  useEffect(()=>{
    const media=window.matchMedia('(min-width: 1024px)');
    const close=()=>{if(media.matches)setChooserOpen(false);};
    media.addEventListener('change',close);
    close();
    return ()=>media.removeEventListener('change',close);
  },[]);
  useLayoutEffect(()=>{
    if(!restored)return;
    const frame=requestAnimationFrame(()=>{
      window.scrollTo(0,restored.scrollY);
      const list=document.querySelector('[data-party-directory-list]');
      if(list)list.scrollTop=restored.directoryScrollTop;
    });
    return()=>cancelAnimationFrame(frame);
  },[restored]);
  const [editing,setEditing]=useState<Party|null|undefined>(undefined);
  const [duplicatePhonePrompt, setDuplicatePhonePrompt] = useState<{
    existingPartyId: string;
    displayName: string;
    roles: string[];
    draft: PartyDraft;
    openings: Omit<PartyOpeningPayload, 'partyId'>[];
  } | null>(null);
  const [duplicatePhoneBusy, setDuplicatePhoneBusy] = useState(false);
  const [importOpen,setImportOpen]=useState(false);
  const [legacyImportOpen,setLegacyImportOpen]=useState(false);
  const partyFlash=useRowFlash();
  const ledgerFlash=useRowFlash();
  const state=useSyncExternalStore(subscribePartyPreview,getPartyPreviewSnapshot);
  const vendorState=useSyncExternalStore(subscribeVendorPreview,getVendorPreviewSnapshot);
  const allParties=availableParties();
  const selected=resolvePartySelection(allParties,params.get('id')??undefined,params.get('role')??undefined);
  const party=selected?allParties.find(p=>p.id===selected.partyId):undefined;
  const relationship=selected?.relationship;
  const completeVendorRange=Boolean(range.from)===Boolean(range.to)?range:{from:'',to:''};
  const vendorProfile=party&&relationship==='Vendor'
   ?projectVendorPartyProfile(vendorState,availablePurchases(),party.id,completeVendorRange):undefined;
  const filtered=allParties.filter(p=>(routeGroup==='loans'?p.roles.some(r=>r==='Lender'||r==='Borrower')
    :routeGroup==='owners'?p.roles.some(r=>r==='Owner'||r==='Payee')
    :role==='All'||p.roles.includes(role))&&matchesPartySearch(p,query))
    .map(p=>({...p,balance:role!=='All'
      ?computePartyBalanceSummary(state,p.id,role).netBalance
      :p.roles.length===1?computePartyBalanceSummary(state,p.id,p.roles[0]).netBalance:0}));
  const partyEntries:LedgerEntry[]=party&&relationship?state.sources
    .filter(source=>source.partyId===party.id&&source.relationship===relationship&&source.status==='Active')
    .sort((a,b)=>a.date.localeCompare(b.date)||a.sequence-b.sequence)
    .map(source=>({id:source.id,partyId:source.partyId,date:displayDate(source.date),
      type:ledgerType(source.kind),ref:source.reference,description:source.description,
      debit:source.debit,credit:source.credit})):[];

  const receiptByPurchase = new Map(availablePurchases()
    .filter(purchase => Boolean(purchase.receipt))
    .map(purchase => [purchase.ref, purchase.receipt!] as const));
  const normalizedRows:PartyLedgerRow[]=state.sources.map(source=>({
    id:source.id,partyId:source.partyId,relationship:source.relationship,
    source:source.kind,sourceId:source.id,reference:source.reference,
    date:source.date,description:source.description,debit:source.debit,credit:source.credit,
    sequence:source.sequence,status:source.status,amountPaid:source.amountPaid,
    discount:source.discount,method:source.method,accountId:source.accountId,financeType:source.financeType,
    attachment:source.kind==='purchase' && source.reference && receiptByPurchase.get(source.reference)
      ? {name:source.reference+' receipt',url:receiptByPurchase.get(source.reference)} : undefined
  }));
  const statement=party&&relationship
    ? projectPartyStatement(normalizedRows,party.id,relationship,range)
    : null;
  const summary=party&&relationship
    ? computePartyBalanceSummary(state,party.id,relationship) : null;
  const roleBalances=party
    ? party.roles.map(r=>{
        const net=computePartyBalanceSummary(state,party.id,r).netBalance;
        const p=Math.round(net*100);
        return {role:r,receivablePaisa:p>0?p:0,payablePaisa:p<0?-p:0};
      })
    : [];
  const voidedAuditRows=showVoided&&party&&relationship
    ? normalizedRows
        .filter(row=>row.partyId===party.id&&row.relationship===relationship&&row.status!=='Active'
          &&(!range.from||row.date>=range.from)&&(!range.to||row.date<=range.to))
        .map(row=>({...row,runningBalance:statement?.closingBalance??0}))
    : [];
  const statementRows=statement?[...statement.rows,...voidedAuditRows]:[];
  const searched=statement
    ? statementRows.filter(row=>(kind==='All types'||row.source===kind)
      &&fuzzyMatch(ledgerQuery,[row.reference,row.description,row.source]))
    : [];
  const filteredStatement=statement?{...statement,rows:searched}:null;
  const visibleRows=filteredStatement
    ? pagedStatementRows(filteredStatement,page,pageSize,true) : [];
  const totalPages=Math.max(1,Math.ceil(searched.length/pageSize));
  const actionsForRow=(row:PartyLedgerRow)=>ledgerActionAvailability(row,grantedPermissions,new Set<PartyAction>(
    row.source==='sale'?['view','source','edit','print']
      :row.source==='opening'?['view','edit','delete']
      :row.sourceId?.startsWith('party-payment:')?['view','edit','delete','print']
      :row.sourceId?.startsWith('party-refund:')?['view','delete','print']
      :row.sourceId?.startsWith('party-finance:')?['view','reverse','print']
      :row.source==='note'?['view']:['view','print']
  ));
  const resetLedger=()=>{setRange({from:'',to:''});setKind('All types');setLedgerQuery('');setShowVoided(false);setPage(1);};
  const handleLedgerAction=(action:PartyAction,row:PartyLedgerRow)=>{
    if((action==='edit'||action==='source')&&partySourceRoute(row)){
      navigate(partySourceRoute(row)!);
    }else if(action==='view'){
      // A read-only dialog in PartyDetail handles the source record.
    }else{
      toast.error(uiText('This transaction action is not connected to a source editor yet.','এই লেনদেন সংশোধনের কাজটি এখনো চালু হয়নি।'));
    }
  };

  // Sum each relationship separately; a customer receivable must never
  // silently offset the same party's supplier payable.
  const balances=allParties.flatMap(p=>p.roles.map(r=>computePartyBalanceSummary(state,p.id,r).netBalance));
  const receivable=balances.filter(n=>n>0).reduce((s,n)=>s+n,0);
  const payable=balances.filter(n=>n<0).reduce((s,n)=>s-n,0);
  const selectParty=(id:string)=>{
    const target=allParties.find(p=>p.id===id);
    if(target){setParams({id,role:target.roles.includes(relationship as PartyRole)?relationship!:target.roles[0]});resetLedger();}
  };
  const changeDirectoryRole=(value:PartyRole|'All')=>{
    setRole(value);
    const next=new URLSearchParams(params);
    next.delete('group');next.delete('id');
    if(value==='All')next.delete('role');else next.set('role',value);
    setParams(next);
  };
  const chooseParty=(id:string)=>{selectParty(id);setChooserOpen(false);};
  const requestChangeParty=()=>{
    // The desktop already has a full directory; use it rather than opening a second list.
    if(window.matchMedia('(min-width: 1024px)').matches){
      const search=document.querySelector('[data-party-directory-list]')?.parentElement?.querySelector<HTMLInputElement>('input');
      search?.scrollIntoView({block:'nearest'});
      search?.focus();
    }else setChooserOpen(true);
  };
  const flashNewLedgerSource=(previousIds:Set<string>,nextSources:readonly {id:string}[])=>{
    const added=[...nextSources].reverse().find(item=>!previousIds.has(item.id));
    if(added)ledgerFlash.flashRow(added.id);
  };
  const saveParty=async (draft:PartyDraft,openings:Omit<PartyOpeningPayload,'partyId'>[])=>{
    if(editing){
      if (liveMode) {
        const res = await persistSherErpPartyUpdate(editing.id, draft, openings);
        if (!res.ok) {
          const msg = res.message || uiText('Could not update party on server.','সার্ভারে পার্টির তথ্য হালনাগাদ করা যায়নি।');
          toast.error(msg);
          throw new Error(msg);
        }
        withSuppressedLiveWriteHooks(() => dispatchPartyPreview({type:'update-party',id:editing.id,patch:draft,openings}));
      } else {
        dispatchPartyPreview({type:'update-party',id:editing.id,patch:draft,openings});
      }
      partyFlash.flashRow(editing.id);
    }
    else {
      if (liveMode) {
        const res = await persistSherErpPartyCreate(draft, openings);
        if (!res.ok) {
          if (res.status === 409 && res.code === 'PARTY_DUPLICATE_PHONE_EXISTS' && res.data?.existingPartyId) {
            setDuplicatePhonePrompt({
              existingPartyId: String(res.data.existingPartyId),
              displayName: String(res.data.displayName || draft.name),
              roles: Array.isArray(res.data.roles) ? res.data.roles.map(String) : [],
              draft,
              openings,
            });
            setEditing(undefined);
            return;
          }
          const msg = res.message || uiText('Could not save party on server.','সার্ভারে পার্টি সংরক্ষণ করা যায়নি।');
          toast.error(msg);
          throw new Error(msg);
        }
        const realId = res.data?.partyId;
        const previous=new Set(allParties.map(p=>p.id));
        const next=withSuppressedLiveWriteHooks(() => dispatchPartyPreview({type:'create-party',party:draft,openings}));
        const created=next.parties.find(p=>!previous.has(p.id));
        if(created && realId && created.id !== realId){
          replacePartyPreviewId(created.id, realId);
          setParams({id:realId,role:created.roles[0]});
          partyFlash.flashRow(realId);
        } else if(created){
          setParams({id:created.id,role:created.roles[0]});
          partyFlash.flashRow(created.id);
        }
      } else {
        const previous=new Set(allParties.map(p=>p.id));
        const next=dispatchPartyPreview({type:'create-party',party:draft,openings});
        const created=next.parties.find(p=>!previous.has(p.id));
        if(created){setParams({id:created.id,role:created.roles[0]});partyFlash.flashRow(created.id);}
      }
    }
    toast.success(
      editing
        ? (liveMode ? uiText('Party updated','পার্টির তথ্য হালনাগাদ হয়েছে') : uiText('Party updated in preview','প্রিভিউতে পার্টির তথ্য বদলানো হয়েছে'))
        : (liveMode ? uiText('Party added','নতুন পার্টি যোগ হয়েছে') : uiText('Party added to preview','প্রিভিউতে নতুন পার্টি যোগ হয়েছে')),
    );
  };
  const changeRole=(next:PartyRole)=>{if(party){setParams({id:party.id,role:next});resetLedger();}};
  const noteAction=(type:'add'|'edit'|'delete',idOrText:string,text?:string)=>{
    try {
      if(type==='add'&&party){
        const previousIds=new Set(state.sources.map(s=>s.id));
        const next=dispatchPartyPreview({type:'add-note',partyId:party.id,relationship,text:idOrText});
        flashNewLedgerSource(previousIds,next.sources);
      }
      if(type==='edit'){dispatchPartyPreview({type:'edit-note',sourceId:idOrText,text:text??''});ledgerFlash.flashRow(idOrText);}
      if(type==='delete'){const note=state.sources.find(s=>s.id===idOrText);if(note)recoveryDelete.request({kind:'party-note',id:idOrText,label:note.description,revision:JSON.stringify(note)});}
    }catch(error){toast.error(error instanceof Error?error.message:uiText('Note action failed','নোটের কাজ করা যায়নি'));throw error;}
  };
  return <div className="mx-auto min-w-0 max-w-[1440px] space-y-3 sm:space-y-4">
    {recoveryDelete.dialog}
    <div className="hidden md:block"><PageHeader compact title="Parties & Ledger" titleBn="পার্টি ও খাতা"
      description={`${uiText('Directory receivables','মোট পাওনা')} ${taka(receivable)} · ${uiText('payables','মোট দেনা')} ${taka(payable)}`}
      descriptionContent={<>
        {uiText('Directory receivables','মোট পাওনা')}{' '}
        <strong className="font-semibold text-emerald-700 dark:text-emerald-400">{taka(receivable)}</strong>
        {' · '}{uiText('payables','মোট দেনা')}{' '}
        <strong className="font-semibold text-danger">{taka(payable)}</strong>
      </>}
      actions={<>
        <Button variant="outline" size="sm" className="shrink-0 whitespace-nowrap !bg-white text-ink transition-colors hover:border-teal-300 dark:!bg-card" onClick={()=>setImportOpen(true)}
          aria-label={uiText('Import Excel / CSV','এক্সেল / CSV থেকে আনুন')}>
          <Upload className="size-4 shrink-0"/>
          <span aria-hidden="true" className="hidden min-[900px]:inline">{uiText('Import Excel / CSV','এক্সেল / CSV থেকে আনুন')}</span>
          <span aria-hidden="true" className="min-[900px]:hidden">{uiText('Import','আমদানি')}</span>
        </Button>
        <Button size="sm" className="shrink-0 whitespace-nowrap" onClick={()=>setEditing(null)}>
          <Plus className="size-4 shrink-0"/>{uiText('Add party','নতুন পার্টি যোগ করুন')}
        </Button>
        {party&&<Button variant="outline" size="sm" className="shrink-0 whitespace-nowrap !bg-white text-ink transition-colors hover:border-teal-300 dark:!bg-card" onClick={requestChangeParty}>
          <ArrowLeftRight className="size-4 shrink-0"/>{uiText('Change party','পার্টি বদলান')}
        </Button>}
      </>} /></div>
    <h1 className="sr-only md:hidden">{uiText('Parties & Ledger','পার্টি ও খাতা')}</h1>
    {!party && <div className="flex flex-wrap justify-end gap-2 md:hidden">
      <Button size="sm" variant="outline" onClick={()=>setImportOpen(true)}><Upload className="size-4" />{uiText('Import Excel / CSV','এক্সেল / CSV থেকে আনুন')}</Button>
      <Button size="sm" onClick={()=>setEditing(null)}><Plus className="size-4" />{uiText('Add party','নতুন পার্টি যোগ করুন')}</Button>
    </div>}
    <div className="grid min-w-0 gap-3 sm:gap-4 lg:grid-cols-[340px_minmax(0,1fr)] xl:grid-cols-[380px_minmax(0,1fr)]">
      <div className="hidden min-w-0 lg:block"><PartyDirectory parties={filtered} selectedId={party?.id??''} flashedPartyId={partyFlash.flashedId} onSelect={selectParty}
        role={role} onRole={changeDirectoryRole} query={query} onQuery={setQuery}/></div>
      {party&&relationship?<PartyDetail key={party.id+'-'+relationship} party={party} entries={partyEntries}
        vendorProfile={vendorProfile}
        onOpenVendorWork={(tab?:VendorWorkTab,sourceId?:string)=>
          navigate(vendorWorkLink(party.id,tab,sourceId))}
        relationship={relationship} onRoleChange={changeRole}
        onEditParty={()=>setEditing(party)}
        onChangeParty={()=>setChooserOpen(true)}
        onNewInvoice={()=>navigate(`/app/pos?partyId=${encodeURIComponent(party.id)}`,{
          state:{hisabiqSource:'party-profile',returnTo:`${location.pathname}${location.search}`,
            partyWorkspace:{range,kind,ledgerQuery,page,pageSize,role,query,scrollY:window.scrollY,
              directoryScrollTop:document.querySelector('[data-party-directory-list]')?.scrollTop??0} satisfies PartyWorkspaceContext}
        })}
        statement={statement!} balanceSummary={summary!} visibleRows={visibleRows} flashedRowId={ledgerFlash.flashedId}
        range={range} onRange={next=>{
          const today=businessToday();
          if(next.from>today){toast.error(uiText('Choose a statement start date up to today.','বিবরণের শুরুর তারিখ আজ বা তার আগে বাছুন।'));return;}
          setRange({...next,to:next.to>today?today:next.to});setPage(1);
        }}
        kind={kind} onKind={value=>{setKind(value);setPage(1);}}
        ledgerQuery={ledgerQuery} onLedgerQuery={value=>{setLedgerQuery(value);setPage(1);}}
        pageSize={pageSize} onPageSize={value=>{setPageSize(value);setPage(1);}}
        onResetLedger={resetLedger} onStatement={()=>setStatementOpen(true)}
        page={page} pages={totalPages} onPage={setPage}
        actionsForRow={actionsForRow} onLedgerAction={handleLedgerAction}
        statementOpen={statementOpen} onCloseStatement={()=>setStatementOpen(false)}
        sources={state.sources}
        roleBalances={roleBalances}
        showVoided={showVoided}
        onShowVoided={next=>{setShowVoided(next);setPage(1);}}
        onContraOffset={async payload=>{
          if (liveMode) {
            const res = await postSherErpPartyContraOffset(party.id, {
              receivableRole: payload.receivableRole,
              payableRole: payload.payableRole,
              amount: payload.amount,
              date: payload.date,
              reason: payload.reason,
            });
            if (!res.ok) {
              const msg = res.message || uiText('Could not post contra offset on server.','সার্ভারে কন্ট্রা সমন্বয় করা যায়নি।');
              toast.error(msg);
              throw new Error(msg);
            }
            toast.success(uiText('Contra / offset voucher posted (৳0 Cash/Bank impact)','কন্ট্রা সমন্বয় সংরক্ষিত হয়েছে (ক্যাশ/ব্যাংকে ৳০ প্রভাব)'));
            return;
          }
          toast.success(uiText('Contra / offset recorded in preview','প্রিভিউতে কন্ট্রা সমন্বয় রাখা হয়েছে'));
        }}
        onPartyAdjustment={async payload=>{
          if (liveMode) {
            const res = await postSherErpPartyAdjustment(party.id, {
              role: payload.role,
              adjustmentType: payload.adjustmentType,
              direction: payload.direction,
              amount: payload.amount,
              date: payload.date,
              reason: payload.reason,
            });
            if (!res.ok) {
              const msg = res.message || uiText('Could not post party adjustment on server.','সার্ভারে সমন্বয় সংরক্ষণ করা যায়নি।');
              toast.error(msg);
              throw new Error(msg);
            }
            toast.success(
              payload.adjustmentType === 'bad_debt'
                ? uiText('Bad debt write-off recorded','অনাদায়ী ঋণ সংরক্ষিত হয়েছে')
                : uiText('Manual party adjustment recorded','ম্যানুয়াল সমন্বয় সংরক্ষিত হয়েছে'),
            );
            return;
          }
          toast.success(uiText('Party adjustment recorded in preview','প্রিভিউতে সমন্বয় রাখা হয়েছে'));
        }}
        onArchiveParty={async reason=>{
          if (liveMode) {
            const res = await archiveSherErpPartyStrict(party.id, reason);
            if (!res.ok) {
              const msg = res.message || uiText('Could not archive party on server.','সার্ভারে পার্টি আর্কাইভ করা যায়নি।');
              toast.error(msg);
              throw new Error(msg);
            }
            withSuppressedLiveWriteHooks(() =>
              dispatchPartyPreview({ type: 'update-party', id: party.id, patch: { status: 'Inactive' }, openings: [] }),
            );
            toast.success(uiText('Party archived','পার্টি আর্কাইভ হয়েছে'));
            return;
          }
          dispatchPartyPreview({ type: 'update-party', id: party.id, patch: { status: 'Inactive' }, openings: [] });
          toast.success(uiText('Party archived in preview','প্রিভিউতে পার্টি আর্কাইভ হয়েছে'));
        }}
        onRecordPayment={async payload=>{
          if (liveMode) {
            const targetParty = state.parties.find((p) => p.id === payload.partyId);
            const roleCustomerId = targetParty?.sourceIds?.Customer || payload.partyId;
            const roleSupplierId = targetParty?.sourceIds?.Supplier || payload.partyId;
            const splitPayments = payload.splits.map(s => ({
              method: s.method,
              accountId: s.accountId,
              amount: s.amount,
            }));
            const splitRes =
              payload.relationship === 'Supplier'
                ? await postSherErpSupplierSplitPayment({
                    supplierId: roleSupplierId,
                    date: payload.date,
                    discount: payload.discount || 0,
                    reason: payload.reason || '',
                    invoiceId: payload.invoiceId,
                    allocatedBills: payload.allocatedInvoices,
                    keepExcessAsAdvance: payload.keepExcessAsAdvance === true,
                    payments: splitPayments,
                  })
                : await postSherErpCustomerSplitPayment({
                    customerId: roleCustomerId,
                    date: payload.date,
                    discount: payload.discount || 0,
                    reason: payload.reason || '',
                    invoiceId: payload.invoiceId,
                    allocatedInvoices: payload.allocatedInvoices,
                    keepExcessAsAdvance: payload.keepExcessAsAdvance === true,
                    payments: splitPayments,
                  });
            const res =
              splitRes.status === 404 && payload.relationship === 'Customer'
                ? await persistSherErpPartyPayment({
                    partyId: roleCustomerId,
                    amount: payload.amount,
                    date: payload.date,
                    payments: splitPayments,
                    note: payload.reason || '',
                  })
                : splitRes;
            if (!res.ok) {
              if (res.status === 409 && res.code === 'overpayment-confirmation-required') {
                const err = Object.assign(
                  new Error(res.message || uiText('Payment exceeds open due.','পেমেন্ট বকেয়ার চেয়ে বেশি।')),
                  { code: res.code, excessPaisa: res.data?.excessPaisa },
                );
                throw err;
              }
              const msg = res.message || uiText('Could not record payment on server.','সার্ভারে পেমেন্ট সংরক্ষণ করা যায়নি।');
              toast.error(msg);
              throw new Error(msg);
            }
            const previousIds=new Set(state.sources.map(s=>s.id));
            const next=withSuppressedLiveWriteHooks(() => dispatchPartyPreview({type:'record-payment',payload}));
            flashNewLedgerSource(previousIds,next.sources);
            void invalidateSherErpDomains(['bank', 'cash', 'parties', 'dashboard']);
            toast.success(uiText('Payment recorded','টাকা জমা হয়েছে'));
            return;
          }
          const previousIds=new Set(state.sources.map(s=>s.id));const next=dispatchPartyPreview({type:'record-payment',payload});flashNewLedgerSource(previousIds,next.sources);toast.success(uiText('Payment recorded in preview (no bank posting)','প্রিভিউতে টাকা জমা রাখা হয়েছে। ব্যাংকে এন্ট্রি হয়নি।'));
        }}
        onRefundCredit={payload=>{
          if (liveMode && (payload.relationship === 'Customer' || payload.relationship === 'Supplier')) {
            const p = payload as unknown as {
              partyId: string;
              relationship: 'Customer' | 'Supplier';
              amount: number;
              method: string;
              account?: string;
              accountId?: string;
              bankAccountId?: string;
              payments?: Array<{ method: string; amount: number; account?: string; accountId?: string; bankAccountId?: string }>;
              date: string;
              note?: string;
            };
            const legs = Array.isArray(p.payments) && p.payments.length > 0
              ? p.payments
              : [{ method: p.method || 'Cash', amount: p.amount, account: p.account, bankAccountId: p.bankAccountId || p.accountId }];
            void refundSherErpPartyAdvanceByRelationship({
              partyId: p.partyId,
              relationship: p.relationship,
              payments: legs,
              date: p.date,
              note: p.note,
            }).then((res) => {
              if (!res.ok) {
                toast.error(res.message || uiText('Could not refund advance on server.', 'সার্ভারে অগ্রিম ফেরত সংরক্ষণ করা যায়নি।'));
                return;
              }
              const previousIds = new Set(state.sources.map(s => s.id));
              const next = withSuppressedLiveWriteHooks(() => dispatchPartyPreview({ type: 'refund-credit', payload }));
              flashNewLedgerSource(previousIds, next.sources);
              toast.success(uiText('Credit refund recorded', 'জমা টাকা ফেরত দেওয়া হয়েছে'));
            });
            return;
          }
          const previousIds=new Set(state.sources.map(s=>s.id));const next=dispatchPartyPreview({type:'refund-credit',payload});flashNewLedgerSource(previousIds,next.sources);if(liveMode)void invalidateSherErpDomains(['bank','cash','parties','dashboard']);toast.success(liveMode?uiText('Credit refund recorded','জমা টাকা ফেরত দেওয়া হয়েছে'):uiText('Credit refund recorded in preview (no bank posting)','প্রিভিউতে জমা টাকা ফেরত দেখানো হয়েছে। ব্যাংকে এন্ট্রি হয়নি।'));
        }}
        onRecordFinance={payload=>{const previousIds=new Set(state.sources.map(s=>s.id));const next=dispatchPartyPreview({type:'record-finance',payload});flashNewLedgerSource(previousIds,next.sources);if(liveMode)void invalidateSherErpDomains(['bank','cash','parties','dashboard']);toast.success(liveMode?uiText('Capital / loan transaction saved','মূলধন / ধার লেনদেন সংরক্ষিত হয়েছে'):uiText('Capital / loan transaction saved in preview (no bank posting)','প্রিভিউতে মূলধন / ধার লেনদেন রাখা হয়েছে। ব্যাংকে এন্ট্রি হয়নি।'));}}
        onSetOpening={async payload=>{
          if (liveMode) {
            const targetParty = state.parties.find((p) => p.id === payload.partyId);
            const resolvedPartyId = payload.relationship === 'Customer'
              ? (targetParty?.sourceIds?.Customer || payload.partyId)
              : payload.relationship === 'Supplier'
                ? (targetParty?.sourceIds?.Supplier || payload.partyId)
                : payload.partyId;
            const auditedRes = await updateSherErpPartyOpeningAudited(resolvedPartyId, {
              role: payload.relationship,
              side: payload.side === 'debit' ? 'receivable' : 'payable',
              amount: payload.amount,
              date: payload.date,
              reason: payload.note?.trim() || 'Opening balance update',
            });
            const res = auditedRes.status === 404 ? await persistSherErpPartyOpening(payload) : auditedRes;
            if (!res.ok) {
              const msg = res.message || uiText('Could not update opening balance on server.','সার্ভারে শুরুর জের হালনাগাদ করা যায়নি।');
              toast.error(msg);
              throw new Error(msg);
            }
            const previousIds=new Set(state.sources.map(s=>s.id));
            const next=withSuppressedLiveWriteHooks(() => dispatchPartyPreview({type:'set-opening',payload}));
            flashNewLedgerSource(previousIds,next.sources);
            void invalidateSherErpDomains(['parties', 'dashboard']);
            toast.success(uiText('Opening balance updated; previous amount retained in audit','শুরুর জের হালনাগাদ হয়েছে; আগের হিসাব ইতিহাসে সংরক্ষিত আছে।'));
            return;
          }
          const previousIds=new Set(state.sources.map(s=>s.id));const next=dispatchPartyPreview({type:'set-opening',payload});flashNewLedgerSource(previousIds,next.sources);toast.success(uiText('Opening balance updated in preview; previous amount retained in audit','প্রিভিউতে শুরুর জের বদলেছে। আগের টাকার হিসাব ইতিহাসে আছে।'));
        }}
        onEditSourcePayment={(sourceId,payload,reason)=>{
          const applyLocal=()=>{
            const previousIds=new Set(state.sources.map(s=>s.id));
            const next=withSuppressedLiveWriteHooks(()=>dispatchPartyPreview({type:'edit-source-payment',sourceId,payload,reason}));
            flashNewLedgerSource(previousIds,next.sources);
          };
          if (liveMode) {
            const editPayload = {
              date: payload.date,
              discount: payload.discount || 0,
              reason,
              payments: payload.splits.map(s => ({ method: s.method, accountId: s.accountId, amount: s.amount })),
            };
            const req =
              payload.relationship === 'Supplier'
                ? updateSherErpSupplierPayment(sourceId, editPayload)
                : updateSherErpCustomerPayment(sourceId, editPayload);
            void req.then(res => {
              if (!res.ok) {
                toast.error(res.message || uiText('Could not update payment on server.','সার্ভারে পেমেন্ট সংশোধন করা যায়নি।'));
                return;
              }
              applyLocal();
              toast.success(uiText('Payment corrected; dependent balances recalculated','জমার তথ্য সংশোধন হয়েছে; সংশ্লিষ্ট জের পুনরায় হিসাব করা হয়েছে।'));
            });
            return;
          }
          const previousIds=new Set(state.sources.map(s=>s.id));
          const next=dispatchPartyPreview({type:'edit-source-payment',sourceId,payload,reason});
          flashNewLedgerSource(previousIds,next.sources);
          toast.success(uiText('Preview payment corrected; dependent balances recalculated','প্রিভিউতে জমার তথ্য ঠিক হয়েছে। সংশ্লিষ্ট জের আবার হিসাব করা হয়েছে।'));
        }}
        onReverseSource={(sourceId,reason)=>{
          const audit=sourceDeleteAuthority(currentAuthority(),relationship==='Supplier'?'purchases':relationship==='Customer'?'sales':'money',sourceId,reason);
          if (liveMode) {
            const req =
              relationship === 'Supplier'
                ? voidSherErpSupplierPayment(sourceId, reason)
                : voidSherErpCustomerPayment(sourceId, reason);
            void req.then(res => {
              if (!res.ok) {
                toast.error(res.message || uiText('Could not void transaction on server.','সার্ভারে লেনদেন বাতিল করা যায়নি।'));
                return;
              }
              withSuppressedLiveWriteHooks(() =>
                dispatchPartyPreview({type:'reverse-source',sourceId,reason,actorId:audit.actorId}),
              );
              toast.success(uiText('Transaction reversed with an audit record','লেনদেন উল্টানো হয়েছে এবং ইতিহাসে সংরক্ষিত আছে।'));
            });
            return;
          }
          dispatchPartyPreview({type:'reverse-source',sourceId,reason,actorId:audit.actorId});
          toast.success(uiText('Preview transaction reversed with an audit record','প্রিভিউতে লেনদেন উল্টানো হয়েছে। ইতিহাসে তথ্য রাখা আছে।'));
        }}
        onAddNote={text=>noteAction('add',text)}
        onEditNote={(id,text)=>noteAction('edit',id,text)}
        onDeleteNote={id=>noteAction('delete',id)}/>:
        <FeedbackState
          kind="empty"
          title={uiText('No parties yet','এখনো কোনো পার্টি নেই')}
          titleBn={uiText('Add your first customer or supplier to start tracking balances.','হিসাব শুরু করতে প্রথম ক্রেতা বা সরবরাহকারী যোগ করুন।')}
          action={{ label: uiText('Add party','নতুন পার্টি যোগ করুন'), onClick: () => setEditing(null) }}
          secondaryAction={{ label: uiText('Import Excel / CSV','এক্সেল / CSV আমদানি'), onClick: () => setImportOpen(true) }}
        />}
    </div>
    <PartyActionSheet open={chooserOpen} onClose={()=>setChooserOpen(false)}
      title={uiText('Change party','পার্টি বদলান')} titleBn="পার্টি বদলান"
      side={isTablet?'right':'bottom'}
      footer={<div className="grid grid-cols-2 gap-2">
        <Button size="sm" variant="outline" className="h-9 whitespace-nowrap" onClick={()=>{setChooserOpen(false);setImportOpen(true);}}>
          <Upload className="size-4 shrink-0" />{uiText('Import Excel / CSV','এক্সেল / CSV থেকে আনুন')}
        </Button>
        <Button size="sm" className="h-9" onClick={()=>{setChooserOpen(false);setEditing(null);}}>
          <Plus className="size-4 shrink-0" />{uiText('Add party','নতুন পার্টি যোগ করুন')}
        </Button>
      </div>}>
      <PartyDirectoryResponsive picker parties={filtered} selectedId={party?.id??''} flashedPartyId={partyFlash.flashedId} onSelect={chooseParty}
        role={role} onRole={changeDirectoryRole} query={query} onQuery={setQuery}/>
    </PartyActionSheet>
    <PartyEditorDialog open={editing!==undefined} party={editing}
      existingOpenings={editing?.id?state.sources.filter(source=>source.partyId===editing.id&&source.status==='Active'&&isPartyOpening(source)):[]}
      onClose={()=>setEditing(undefined)} onSave={saveParty}/>
    <Dialog open={Boolean(duplicatePhonePrompt)} onOpenChange={(nextOpen) => { if (!nextOpen && !duplicatePhoneBusy) setDuplicatePhonePrompt(null); }}>
      <DialogContent role="dialog" aria-modal="true" data-testid="party-duplicate-phone-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{uiText('Phone number already exists', 'এই ফোন নম্বরটি আগেই আছে')}</DialogTitle>
          <DialogDescription>
            {duplicatePhonePrompt && uiText(
              `${duplicatePhonePrompt.displayName} (${duplicatePhonePrompt.existingPartyId}) already uses this phone number with roles: ${duplicatePhonePrompt.roles.join(', ') || 'Party'}. Confirm attaching the requested roles to this existing party?`,
              `${duplicatePhonePrompt.displayName} (${duplicatePhonePrompt.existingPartyId}) আগেই এই ফোন নম্বরে আছে (${duplicatePhonePrompt.roles.join(', ') || 'পার্টি'})। নতুন রোলগুলো কি এই পার্টিতেই যুক্ত করবেন?`,
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={duplicatePhoneBusy} onClick={() => setDuplicatePhonePrompt(null)}>
            {uiText('Cancel', 'বাতিল')}
          </Button>
          <Button
            type="button"
            data-testid="party-duplicate-phone-confirm-btn"
            disabled={duplicatePhoneBusy}
            onClick={async () => {
              if (!duplicatePhonePrompt) return;
              setDuplicatePhoneBusy(true);
              try {
                const res = await persistSherErpPartyCreate(
                  {
                    ...duplicatePhonePrompt.draft,
                    confirmAttachToPartyId: duplicatePhonePrompt.existingPartyId,
                  },
                  duplicatePhonePrompt.openings,
                );
                if (!res.ok) {
                  toast.error(res.message || uiText('Could not attach roles to existing party.', 'আগের পার্টিতে রোল যুক্ত করা যায়নি।'));
                  return;
                }
                const targetId = res.data?.partyId || duplicatePhonePrompt.existingPartyId;
                setParams({ id: targetId, role: duplicatePhonePrompt.draft.roles[0] ?? 'Customer' });
                partyFlash.flashRow(targetId);
                setDuplicatePhonePrompt(null);
                toast.success(uiText('Roles attached to existing party', 'আগের পার্টিতে নতুন রোল যুক্ত হয়েছে'));
              } finally {
                setDuplicatePhoneBusy(false);
              }
            }}
          >
            {duplicatePhoneBusy
              ? uiText('Attaching…', 'যুক্ত হচ্ছে…')
              : uiText('Attach roles to existing party', 'আগের পার্টিতে রোল যুক্ত করুন')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    <PartyExcelImportDialog open={importOpen} selectedRole={role} onClose={()=>setImportOpen(false)}
      onLegacyImport={()=>{setImportOpen(false);setLegacyImportOpen(true);}}/>
    <PartyImportDialog open={legacyImportOpen} onClose={()=>setLegacyImportOpen(false)}
      onImport={parties=>{dispatchPartyPreview({type:"import-parties",parties});
        toast.success(`${parties.length} ${liveMode?uiText('parties imported','টি পার্টি আমদানি হয়েছে'):uiText('legacy parties imported to preview','টি পুরোনো পার্টি প্রিভিউতে আনা হয়েছে')}`);}}/>
  </div>;
}

/**
 * M01/ADR-008 Owner Party workspace: source-faithful HisabIQ Parties & Ledger module.
 * Supports full unified 7-role Shop D1 CRUD, multi-role attachment, duplicate awareness,
 * live Customer Receive Payment / Refund Credit, live Supplier Cash Pay, and 7-role
 * chronological ledgers with CSV export & print. Preserves strict ADR-007 gross
 * non-netting balances and falls back safely to read-only Supplier source mode when
 * unified /api/owner/parties is unavailable (404).
 */
export const ROLES=Object.freeze(['Customer','Supplier','Vendor','Lender','Borrower','Payee','Owner']);
const SUPPLIER_ID=/^SUP-[0-9]{6,}$/;
const CUSTOMER_ID=/^CUS-[0-9]{6,}$/;
const BANK_ID=/^BNK-[A-Za-z0-9_-]{4,28}$/;
const SOURCE_PARTY_ID=/^PTY-(?:CUS-)?[0-9]{6,}$/;
const UUID_V4=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const DATE_RE=/^\d{4}-\d{2}-\d{2}$/;
const ROLE_SET=new Set(ROLES);
const MAX_ROWS=1000;
const SOURCE_ERROR='Party source data unavailable';
const BENGALI=Object.freeze({
  All:'সব',Customer:'ক্রেতা',Supplier:'সরবরাহকারী',Vendor:'ভেন্ডর',
  Lender:'ঋণদাতা',Borrower:'ঋণগ্রহীতা',Payee:'টাকা প্রাপক',Owner:'মালিক'
});

const AVATAR_PALETTE=Object.freeze(['#0D7A6E','#18293E','#2563EB','#1E3A5F','#0F766E','#334155']);
function partyInitials(name){
  const parts=String(name||'').replace(/^Md\.\s*/i,'').trim().split(/\s+/).filter(w=>/^[A-Za-z]/.test(w));
  if(parts.length)return parts.slice(0,2).map(w=>w[0]).join('').toUpperCase();
  const fallback=String(name||'P').trim();
  return fallback.slice(0,2).toUpperCase()||'P';
}
function partyAvatarColor(name){
  let h=0;
  const s=String(name||'');
  for(let i=0;i<s.length;i++)h=(h*31+s.charCodeAt(i))>>>0;
  return AVATAR_PALETTE[h%AVATAR_PALETTE.length];
}
function formatShortDate(iso){
  if(!iso||!DATE_RE.test(iso))return iso||'';
  const d=new Date(iso+'T12:00:00Z');
  if(Number.isNaN(d.getTime()))return iso;
  return new Intl.DateTimeFormat('en-GB',{day:'2-digit',month:'short',year:'numeric',timeZone:'UTC'}).format(d);
}

const SVG_PATHS=Object.freeze({
  phone:'<path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z"/>',
  change:'<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
  mapPin:'<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  handCoins:'<path d="M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17"/><path d="m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9"/><path d="m2 16 6 6"/><circle cx="16" cy="9" r="2.9"/><circle cx="6" cy="5" r="3"/>',
  banknote:'<rect width="20" height="12" x="2" y="6" rx="2"/><circle cx="12" cy="12" r="2"/><path d="M6 12h.01M18 12h.01"/>',
  filePlus:'<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M9 15h6"/><path d="M12 18v-6"/>',
  fileText:'<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  piggyBank:'<path d="M19 5c-1.5 0-2.8 1.4-3 2-3.5-1.5-11-.3-11 5 0 1.8 0 3 2 4.5V20h4v-2h3v2h4v-4c1-.5 1.7-1 2-2h2v-4h-2c0-1-.5-1.5-1-2V5z"/><path d="M2 9v1c0 1.1.9 2 2 2h1"/><path d="M16 11h.01"/>',
  wallet:'<path d="M19 7V4a1 1 0 0 0-1-1H5a2 2 0 0 0 0 4h15a1 1 0 0 1 1 1v4h-3a2 2 0 0 0 0 4h3a1 1 0 0 0 1-1v-2a1 1 0 0 0-1-1"/><path d="M3 5v14a2 2 0 0 0 2 2h15a1 1 0 0 0 1-1v-4"/>',
  landmark:'<line x1="3" x2="21" y1="22" y2="22"/><line x1="6" x2="6" y1="18" y2="11"/><line x1="10" x2="10" y1="18" y2="11"/><line x1="14" x2="14" y1="18" y2="11"/><line x1="18" x2="18" y1="18" y2="11"/><polygon points="12 2 20 7 4 7"/>',
  arrowDownLeft:'<path d="M17 7 7 17"/><path d="M17 17H7V7"/>',
  arrowUpRight:'<path d="M7 7h10v10"/><path d="M7 17 17 7"/>',
  bookOpen:'<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
  messageSquare:'<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
  stickyNote:'<path d="M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z"/><path d="M15 3v4a2 2 0 0 0 2 2h4"/>',
  moreHorizontal:'<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  moreVertical:'<circle cx="12" cy="12" r="1"/><circle cx="12" cy="5" r="1"/><circle cx="12" cy="19" r="1"/>',
  pencil:'<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  trash:'<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>',
  search:'<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  filter:'<polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/>',
  calendar:'<rect width="18" height="18" x="3" y="4" rx="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/>',
  rotateCcw:'<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>',
  refreshCcw:'<path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16"/><path d="M16 16h5v5"/>',
  printer:'<polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect width="12" height="8" x="6" y="14"/>',
  download:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  eye:'<path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  plus:'<path d="M5 12h14"/><path d="M12 5v14"/>',
  chevronLeft:'<path d="m15 18-6-6 6-6"/>',
  chevronRight:'<path d="m9 18 6-6-6-6"/>',
  building:'<rect width="16" height="20" x="4" y="2" rx="2" ry="2"/><path d="M9 22v-4h6v4"/><path d="M8 6h.01"/><path d="M16 6h.01"/><path d="M12 6h.01"/><path d="M12 10h.01"/><path d="M12 14h.01"/><path d="M16 10h.01"/><path d="M16 14h.01"/><path d="M8 10h.01"/><path d="M8 14h.01"/>'
});

export function partyIconSvg(name,size=16){
  const inner=SVG_PATHS[name]||SVG_PATHS.fileText;
  return `<svg class="hparty-svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
}
function iconButton(iconName,label,className,size=16){
  const btn=document.createElement('button');
  btn.type='button';
  if(className)btn.className=className;
  btn.innerHTML=partyIconSvg(iconName,size)+(label?`<span>${escapeText(label)}</span>`:'');
  return btn;
}
function escapeText(v){
  return String(v??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

const ROLE_BALANCE_META=Object.freeze({
  Customer:{
    receivable:['Customer receivable','They owe you · ক্রেতার কাছে পাওনা'],
    payable:['Customer credit','Customer has credit · ক্রেতার জমা টাকা']
  },
  Supplier:{
    receivable:['Supplier receivable','Supplier owes you · সরবরাহকারীর কাছে পাওনা'],
    payable:['Supplier payable','You owe them · সরবরাহকারীকে দেনা']
  },
  Vendor:{
    receivable:['Vendor receivable','Vendor owes you · ভেন্ডরের কাছে পাওনা'],
    payable:['Vendor payable','You owe vendor · ভেন্ডরকে দেনা']
  },
  Lender:{
    receivable:['Lender receivable','Lender owes you · ঋণদাতার কাছে পাওনা'],
    payable:['Lender payable','You owe lender · ঋণদাতাকে দেনা']
  },
  Borrower:{
    receivable:['Borrower receivable','Borrower owes you · ঋণগ্রহীতার কাছে পাওনা'],
    payable:['Borrower payable','You owe borrower · ঋণগ্রহীতাকে দেনা']
  },
  Payee:{
    receivable:['Payee receivable','They owe you · তাদের কাছে পাওনা'],
    payable:['Payee payable','You owe payee · পাওনাদারকে দেনা']
  },
  Owner:{
    receivable:['Owner capital','Owner capital balance · মালিকের মূলধনের হিসাব'],
    payable:['Owner capital','Owner capital balance · মালিকের মূলধনের হিসাব']
  }
});

export const PARTY_FINANCE_ACTIONS=Object.freeze({
  Owner:[
    {id:'add-capital',label:'Add capital',icon:'piggyBank',txType:'Owner Investment',title:'Add owner capital · মূলধন যোগ'},
    {id:'owner-drawing',label:'Owner drawing',icon:'wallet',txType:'Owner Withdrawal',title:'Record owner drawing · মালিকের উত্তোলন'}
  ],
  Lender:[
    {id:'repay-loan',label:'Repay loan',icon:'landmark',txType:'Loan Repayment',title:'Repay loan to lender · ঋণ পরিশোধ'},
    {id:'loan-received',label:'Loan received',icon:'arrowDownLeft',txType:'Loan Received',title:'Record loan received · ঋণ গ্রহণ'}
  ],
  Borrower:[
    {id:'collect-repayment',label:'Collect repayment',icon:'handCoins',txType:'Borrower Repayment',title:'Collect repayment from borrower · ঋণ আদায়'},
    {id:'lend-money',label:'Lend money',icon:'arrowUpRight',txType:'Borrower Loan',title:'Lend money to borrower · ঋণ প্রদান'}
  ]
});

function plainObject(value) {
  return value!==null&&typeof value==='object'&&!Array.isArray(value);
}
function nonempty(value,max=180) {
  return typeof value==='string'&&value.trim().length>0&&value.length<=max;
}
function safePaisa(value) {
  if(!Number.isSafeInteger(value))throw new Error(SOURCE_ERROR);
  return value;
}
export function parseMoneyPaisa(value) {
  if(typeof value!=='string'&&typeof value!=='number')throw new Error(SOURCE_ERROR);
  const normalized=String(value).trim();
  if(!/^-?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/.test(normalized))
    throw new Error(SOURCE_ERROR);
  const negative=normalized[0]==='-';
  const digits=negative?normalized.slice(1):normalized;
  const [whole,fraction='']=digits.split('.');
  const paisa=Number(whole)*100+Number(fraction.padEnd(2,'0'));
  return safePaisa(negative?-paisa:paisa);
}
export function formatMoneyPaisa(paisa) {
  safePaisa(paisa);
  return (paisa<0?'−':'')+'৳'+(Math.abs(paisa)/100).toLocaleString('en-IN',{
    minimumFractionDigits:2,maximumFractionDigits:2
  });
}
function dhakaTodayIso() {
  return new Date(Date.now()+21600000).toISOString().slice(0,10);
}
function uniqueRoles(roles) {
  if(!Array.isArray(roles)||roles.length<1||roles.length>ROLES.length||
     roles.some(role=>!ROLE_SET.has(role))||new Set(roles).size!==roles.length)
    throw new Error('Invalid or duplicate Party role');
  return ROLES.filter(role=>roles.includes(role));
}
function textField(value,max=250) {
  if(value==null)return '';
  if(typeof value!=='string'||value.length>max||!value.isWellFormed()||/[\u0000-\u001f\u007f]/.test(value))
    throw new Error(SOURCE_ERROR);
  return value;
}
function resultRows(raw,key) {
  if(!plainObject(raw)||!Array.isArray(raw[key])||raw[key].length>MAX_ROWS)
    throw new Error('Party data limit or source unavailable');
  return raw[key];
}

function sourceSupplierOpening(row,keys,sourceMoney=false) {
  const [signedKey,payableKey,advanceKey]=keys;
  const trigger=[payableKey,advanceKey].some(key=>Object.hasOwn(row,key));
  if(!trigger) {
    if(sourceMoney){
      if(Object.hasOwn(row,signedKey))parseMoneyPaisa(row[signedKey]);
    }else if(Object.hasOwn(row,signedKey))throw new Error(SOURCE_ERROR);
    return null;
  }
  if(!keys.every(key=>Object.hasOwn(row,key)))throw new Error(SOURCE_ERROR);
  const read=sourceMoney?parseMoneyPaisa:safePaisa;
  const signedPaisa=read(row[signedKey]);
  const payablePaisa=read(row[payableKey]);
  const advancePaisa=read(row[advanceKey]);
  if(payablePaisa!==Math.max(0,signedPaisa)||
     advancePaisa!==Math.max(0,-signedPaisa))
    throw new Error(SOURCE_ERROR);
  return {signedPaisa,payablePaisa,advancePaisa};
}

export function sourceSupplierParties(raw) {
  const seen=new Set();
  return resultRows(raw,'suppliers').map(row=>{
    if(!plainObject(row)||!SUPPLIER_ID.test(row['Supplier ID'])||
       !nonempty(row['Supplier Name'],120)||seen.has(row['Supplier ID']))
      throw new Error('Invalid or duplicate Supplier source record');
    seen.add(row['Supplier ID']);
    const due=parseMoneyPaisa(row['Current Due']);
    const supplierOpening=sourceSupplierOpening(row,
      ['Opening Balance','Opening Payable','Supplier Advance'],true);
    const receivablePaisa=safePaisa((due<0?-due:0)+
      (supplierOpening?.advancePaisa||0));
    return {
      id:'source:'+row['Supplier ID'],partyId:null,sourceOnly:true,
      sourceIds:{Supplier:row['Supplier ID']},
      name:textField(row['Supplier Name'],120),
      nameBn:'',phone:textField(row.Phone,40),address:textField(row.Address,250),
      notes:textField(row.Notes,500),
      notesList:[],
      roles:['Supplier'],status:row.Status==='Inactive'?'Inactive':'Active',
      supplierOpening,
      gross:{Supplier:{receivablePaisa,payablePaisa:due>0?due:0}}
    };
  });
}

export function normalizePartyDirectory(raw) {
  if(!plainObject(raw)||raw.success!==true||!plainObject(raw.data))
    throw new Error(SOURCE_ERROR);
  const seen=new Set();
  return resultRows(raw.data,'parties').map(row=>{
    if(!plainObject(row)||!SOURCE_PARTY_ID.test(row.partyId)||
       !nonempty(row.displayName,180)||seen.has(row.partyId))
      throw new Error('Invalid or duplicate Party identity');
    seen.add(row.partyId);
    const roles=uniqueRoles(row.roles);
    const gross={};
    const balances=row.roleBalances??[];
    if(!Array.isArray(balances)||balances.length>ROLES.length)
      throw new Error(SOURCE_ERROR);
    for(const balance of balances){
      if(!plainObject(balance)||!roles.includes(balance.role)||gross[balance.role]||
         balance.receivablePaisa<0||balance.payablePaisa<0)
        throw new Error('Invalid role-specific Party account');
      gross[balance.role]={
        receivablePaisa:safePaisa(balance.receivablePaisa),
        payablePaisa:safePaisa(balance.payablePaisa)
      };
    }
    const sourceIds={};
    if(row.sourceIds!=null){
      if(!plainObject(row.sourceIds)||
         Object.keys(row.sourceIds).some(key=>!ROLE_SET.has(key)))
        throw new Error(SOURCE_ERROR);
      for(const [roleKey,sourceVal] of Object.entries(row.sourceIds)){
        if(sourceVal==null)continue;
        if(!roles.includes(roleKey)||typeof sourceVal!=='string')throw new Error(SOURCE_ERROR);
        if(roleKey==='Supplier'&&!SUPPLIER_ID.test(sourceVal))throw new Error(SOURCE_ERROR);
        if(roleKey==='Customer'&&!CUSTOMER_ID.test(sourceVal))throw new Error(SOURCE_ERROR);
        if(roleKey!=='Supplier'&&roleKey!=='Customer'&&!/^[A-Z]{2,6}-[A-Za-z0-9_-]{4,32}$/.test(sourceVal))
          throw new Error(SOURCE_ERROR);
        sourceIds[roleKey]=sourceVal;
      }
    }
    const supplierOpening=plainObject(row.supplierOpening)&&
      Number.isSafeInteger(row.supplierOpening.signedPaisa)&&
      Number.isSafeInteger(row.supplierOpening.payablePaisa)&&
      Number.isSafeInteger(row.supplierOpening.advancePaisa)
      ? row.supplierOpening : null;
    const notesList=Array.isArray(row.notesList)
      ? row.notesList.filter(n=>plainObject(n)&&typeof n.noteId==='string'&&typeof n.text==='string').map(n=>({
          noteId:textField(n.noteId,48),
          roleScope:textField(n.roleScope||'',24),
          text:textField(n.text,500),
          date:typeof n.date==='string'&&DATE_RE.test(n.date)?n.date:'',
          createdAtMs:Number(n.createdAtMs||0),
          updatedAtMs:Number(n.updatedAtMs||0)
        }))
      : [];
    return {
      id:'party:'+row.partyId,partyId:row.partyId,sourceOnly:false,sourceIds,
      name:textField(row.displayName,180),nameBn:textField(row.nameBn,180),
      phone:textField(row.phone,40),address:textField(row.address,250),
      notes:textField(row.notes,500),
      notesList,
      fatherName:textField(row.fatherName,180),
      relationType:row.relationType==='Husband'?'Husband':'Father',
      roles,status:row.status==='Inactive'?'Inactive':'Active',gross,
      supplierOpening
    };
  });
}

export function normalizeRoleLedger(raw,expectedPartyId,expectedRole) {
  const data=raw?.data;
  if(raw?.success!==true||!plainObject(data)||
     data.partyId!==expectedPartyId||!SOURCE_PARTY_ID.test(expectedPartyId)||
     data.role!==expectedRole||!ROLE_SET.has(expectedRole)||
     !Array.isArray(data.entries)||data.entries.length>500)
    throw new Error('Role ledger unavailable');
  const openingBalancePaisa=safePaisa(data.openingBalancePaisa??0);
  const closingBalancePaisa=safePaisa(data.closingBalancePaisa??0);
  const receivablePaisa=safePaisa(data.receivablePaisa??0);
  const payablePaisa=safePaisa(data.payablePaisa??0);
  const entries=data.entries.map(row=>{
    if(!plainObject(row)||typeof row.kind!=='string'||!row.kind||
       typeof row.reference!=='string'||!row.reference||
       typeof row.date!=='string'||!DATE_RE.test(row.date))
      throw new Error('Invalid role ledger entry');
    return {
      entryId:textField(row.entryId||row.reference,80),
      kind:textField(row.kind,80),
      reference:textField(row.reference,80),
      date:row.date,
      debitPaisa:safePaisa(row.debitPaisa),
      creditPaisa:safePaisa(row.creditPaisa),
      discountPaisa:Number.isSafeInteger(row.discountPaisa)?row.discountPaisa:0,
      paymentMethod:textField(row.paymentMethod,40),
      accountSide:textField(row.accountSide,20),
      notes:textField(row.notes,500),
      balancePaisa:safePaisa(row.balancePaisa)
    };
  });
  return {
    partyId:expectedPartyId,
    role:expectedRole,
    sourceId:textField(data.sourceId,64),
    openingBalancePaisa,
    closingBalancePaisa,
    receivablePaisa,
    payablePaisa,
    complete:data.complete!==false,
    entries
  };
}

export function filterPartyDirectory(parties,query='',role='All') {
  if(!Array.isArray(parties)||!['All',...ROLES].includes(role))
    throw new Error(SOURCE_ERROR);
  const q=String(query).trim().toLocaleLowerCase();
  return parties.filter(p=>(role==='All'||p.roles.includes(role))&&
    (!q||[p.name,p.nameBn,p.phone,p.address,p.id].some(v=>String(v||'').toLocaleLowerCase().includes(q))));
}

export function projectSupplierStatement(raw,expectedSourceId){
  const row=raw?.data;
  if(raw?.success!==true||!plainObject(row)||
    row.supplierId!==expectedSourceId||!SUPPLIER_ID.test(expectedSourceId)||
    !['purchase-credit-only','purchase-and-cash-payment'].includes(row.scope)||
    !Number.isSafeInteger(row.currentDuePaisa)||
    typeof row.hasMore!=='boolean'||!Array.isArray(row.entries)||row.entries.length>50)
    throw new Error('Supplier statement unavailable');
  const supplierOpening=sourceSupplierOpening(row,
    ['openingBalancePaisa','openingPayablePaisa','supplierAdvancePaisa']);
  const entries=row.entries.map(entry=>{
    const opening=entry?.kind==='Historical Opening';
    if(!plainObject(entry)||
      !['Purchase','Supplier Payment','Historical Opening'].includes(entry.kind)||
      !(opening
        ? UUID_V4.test(entry.reference)
        : /^(PUR|SPY)-[0-9]{6,}$/.test(entry.reference))||
      !DATE_RE.test(entry.purchaseDate)||
      !Number.isSafeInteger(entry.debitPaisa)||entry.debitPaisa<0||
      !Number.isSafeInteger(entry.creditPaisa)||entry.creditPaisa<0||
      !Number.isSafeInteger(entry.balancePaisa)||
      (opening&&(!supplierOpening||entry.creditPaisa!==0||
        entry.debitPaisa!==supplierOpening.payablePaisa)))
      throw new Error('Invalid Supplier statement row');
    return {kind:entry.kind,reference:entry.reference,date:entry.purchaseDate,
      debitPaisa:entry.debitPaisa,creditPaisa:entry.creditPaisa,
      balancePaisa:entry.balancePaisa,paymentMethod:'',notes:''};
  });
  if(entries.filter(entry=>entry.kind==='Historical Opening').length>1)
    throw new Error('Invalid Supplier statement row');
  if(entries.length && entries[0].balancePaisa!==row.currentDuePaisa)
    throw new Error('Supplier statement balance mismatch');
  for(let i=1;i<entries.length;i++) {
    if(entries[i].balancePaisa!==
       entries[i-1].balancePaisa-entries[i-1].debitPaisa+entries[i-1].creditPaisa)
      throw new Error('Supplier statement running balance mismatch');
  }
  return {scope:row.scope,currentDuePaisa:row.currentDuePaisa,
    openingBalancePaisa:supplierOpening?.payablePaisa||0,
    closingBalancePaisa:row.currentDuePaisa,
    entries,complete:!row.hasMore,sourceId:expectedSourceId,
    supplierOpening,cashPayAvailable:row.cashPayAvailable===true,role:'Supplier'};
}

export function sourceSupplierCreatePayload(values,operationId){
  if(!plainObject(values)||typeof operationId!=='string'||!UUID_V4.test(operationId))
    throw new Error('Invalid Supplier operation ID.');
  if(Object.keys(values).some(k=>!['name','phone','address','notes','openingBalance'].includes(k)))
    throw new Error('Unknown Supplier field.');
  const fields={name:120,phone:40,address:250,notes:500};
  const record={operationId};
  for(const [key,max] of Object.entries(fields)){
    const value=values[key]??'';
    if(typeof value!=='string'||value.length>max||!value.isWellFormed()||
       /[\u0000-\u001f\u007f]/.test(value))
      throw new Error('Invalid Supplier '+key+'.');
    record[key]=value.trim();
  }
  if(!record.name)throw new Error('Supplier name is required.');
  if(values.openingBalance!==undefined&&
     !['0','0.0','0.00'].includes(String(values.openingBalance)))
    throw new Error('Nonzero Supplier opening balances are not connected.');
  record.openingBalance='0';
  return record;
}

export function buildUnifiedPartyCreatePayload(values,operationId){
  if(!plainObject(values)||typeof operationId!=='string'||!UUID_V4.test(operationId))
    throw new Error('Invalid Party operation ID.');
  const displayName=textField(values.displayName??values.name,120).trim();
  if(!displayName)throw new Error('Party name is required.');
  const roles=uniqueRoles(values.roles);
  const relationType=values.relationType==='Husband'?'Husband':'Father';
  return {
    operationId,
    displayName,
    nameBn:textField(values.nameBn??'',120).trim(),
    phone:textField(values.phone??'',40).trim(),
    address:textField(values.address??'',250).trim(),
    notes:textField(values.notes??'',500).trim(),
    fatherName:textField(values.fatherName??'',180).trim(),
    relationType,
    roles
  };
}

export function buildUnifiedPartyUpdatePayload(values,existingRoles=[]){
  if(!plainObject(values))throw new Error('Invalid Party update values.');
  const displayName=textField(values.displayName??values.name,120).trim();
  if(!displayName)throw new Error('Party name is required.');
  const roles=uniqueRoles(values.roles);
  const existingSet=new Set(Array.isArray(existingRoles)?existingRoles:[]);
  const attachRoles=roles.filter(r=>!existingSet.has(r));
  return {
    displayName,
    nameBn:textField(values.nameBn??'',120).trim(),
    phone:textField(values.phone??'',40).trim(),
    address:textField(values.address??'',250).trim(),
    notes:textField(values.notes??'',500).trim(),
    fatherName:textField(values.fatherName??'',180).trim(),
    relationType:values.relationType==='Husband'?'Husband':'Father',
    attachRoles
  };
}

export function buildCustomerPaymentPayload(values){
  if(!plainObject(values)||typeof values.customerId!=='string'||!CUSTOMER_ID.test(values.customerId))
    throw new Error('Valid Customer ID is required.');
  const amountPaisa=parseMoneyPaisa(values.amount);
  if(amountPaisa<=0)throw new Error('Enter a positive payment amount.');
  const discountPaisa=parseMoneyPaisa(values.discountAmount??'0');
  if(discountPaisa<0)throw new Error('Discount cannot be negative.');
  const method=values.method==='Bank'||values.method==='Mobile Banking'?values.method:'Cash';
  const bankAccountId=method==='Cash'?'':textField(values.bankAccountId??'',40).trim();
  if(method!=='Cash'&&!BANK_ID.test(bankAccountId))
    throw new Error('Select an active Bank / Mobile account.');
  const payDate=typeof values.payDate==='string'&&DATE_RE.test(values.payDate)?values.payDate:dhakaTodayIso();
  return {
    customerId:values.customerId,
    amount:(amountPaisa/100).toFixed(2),
    method,
    bankAccountId,
    discountAmount:(discountPaisa/100).toFixed(2),
    payDate,
    note:textField(values.note??'',250).trim(),
    allocatedInvoiceId:textField(values.allocatedInvoiceId??'',40).trim()
  };
}

export function buildCustomerRefundPayload(values){
  if(!plainObject(values)||typeof values.customerId!=='string'||!CUSTOMER_ID.test(values.customerId))
    throw new Error('Valid Customer ID is required.');
  const amountPaisa=parseMoneyPaisa(values.amount);
  if(amountPaisa<=0)throw new Error('Enter a positive refund amount.');
  const method=values.method==='Bank'||values.method==='Mobile Banking'?values.method:'Cash';
  const bankAccountId=method==='Cash'?'':textField(values.bankAccountId??'',40).trim();
  if(method!=='Cash'&&!BANK_ID.test(bankAccountId))
    throw new Error('Select an active Bank / Mobile account.');
  const payDate=typeof values.payDate==='string'&&DATE_RE.test(values.payDate)?values.payDate:dhakaTodayIso();
  return {
    customerId:values.customerId,
    amount:(amountPaisa/100).toFixed(2),
    method,
    bankAccountId,
    payDate,
    note:textField(values.note??'',250).trim()
  };
}

export function buildSupplierCashPayPayload(values,operationId){
  if(!plainObject(values)||typeof operationId!=='string'||!UUID_V4.test(operationId))
    throw new Error('Invalid Supplier payment operation ID.');
  if(typeof values.supplierId!=='string'||!SUPPLIER_ID.test(values.supplierId))
    throw new Error('Valid Supplier ID is required.');
  const amountPaisa=parseMoneyPaisa(values.amount);
  if(amountPaisa<=0)throw new Error('Enter a positive Cash payment amount.');
  const date=typeof values.date==='string'&&DATE_RE.test(values.date)?values.date:dhakaTodayIso();
  return {
    operationId,
    payload:{
      supplierId:values.supplierId,
      amount:(amountPaisa/100).toFixed(2),
      paymentMethod:'Cash',
      bankAccountId:'',
      notes:textField(values.notes??'',250).trim(),
      date,
      backdatedReason:''
    }
  };
}

// Ported from hisabiq_ui@e42a00a9 src/utils/amountInWords.ts.
const PARTY_BN_WORDS=[
 'শূন্য','এক','দুই','তিন','চার','পাঁচ','ছয়','সাত','আট','নয়',
 'দশ','এগারো','বারো','তেরো','চৌদ্দ','পনেরো','ষোলো','সতেরো','আঠারো','উনিশ',
 'বিশ','একুশ','বাইশ','তেইশ','চব্বিশ','পঁচিশ','ছাব্বিশ','সাতাশ','আঠাশ','ঊনত্রিশ',
 'ত্রিশ','একত্রিশ','বত্রিশ','তেত্রিশ','চৌত্রিশ','পঁয়ত্রিশ','ছত্রিশ','সাঁইত্রিশ','আটত্রিশ','ঊনচল্লিশ',
 'চল্লিশ','একচল্লিশ','বিয়াল্লিশ','তেতাল্লিশ','চুয়াল্লিশ','পঁয়তাল্লিশ','ছেচল্লিশ','সাতচল্লিশ','আটচল্লিশ','ঊনপঞ্চাশ',
 'পঞ্চাশ','একান্ন','বাহান্ন','তিপ্পান্ন','চুয়ান্ন','পঞ্চান্ন','ছাপ্পান্ন','সাতান্ন','আটান্ন','ঊনষাট',
 'ষাট','একষট্টি','বাষট্টি','তেষট্টি','চৌষট্টি','পঁয়ষট্টি','ছেষট্টি','সাতষট্টি','আটষট্টি','ঊনসত্তর',
 'সত্তর','একাত্তর','বাহাত্তর','তিয়াত্তর','চুয়াত্তর','পঁচাত্তর','ছিয়াত্তর','সাতাত্তর','ঊনআশি',
 'আশি','একাশি','বিরাশি','তিরাশি','চুরাশি','পঁচাশি','ছিয়াশি','সাতাশি','আটাশি','ঊননব্বই',
 'নব্বই','একানব্বই','বিরানব্বই','তিরানব্বই','চুরানব্বই','পঁচানব্বই','ছিয়ানব্বই','সাতানব্বই','আটানব্বই','নিরানব্বই'
];
function partyUnderThousand(value){
  if(value<100)return PARTY_BN_WORDS[value];
  const hundreds=Math.floor(value/100),rest=value%100;
  return PARTY_BN_WORDS[hundreds]+'শত'+(rest?' '+PARTY_BN_WORDS[rest]:'');
}
function partyPositiveWords(value){
  if(value===0)return PARTY_BN_WORDS[0];
  const parts=[];
  for(const [unit,label] of [[10000000,'কোটি'],[100000,'লক্ষ'],[1000,'হাজার']]){
    if(value>=unit){
      const count=Math.floor(value/unit);
      parts.push((count<1000?partyUnderThousand(count):partyPositiveWords(count))+' '+label);
      value%=unit;
    }
  }
  if(value)parts.push(partyUnderThousand(value));
  return parts.join(' ');
}
export function amountInWordsBn(value){
  if(!Number.isFinite(value))return '';
  const paisa=Math.round(Math.abs(value)*100);
  if(!Number.isSafeInteger(paisa))return '';
  const taka=Math.floor(paisa/100),remainder=paisa%100;
  return (value<0&&paisa>0?'ঋণাত্মক ':'')+
    partyPositiveWords(taka)+' টাকা'+
    (remainder?' '+partyPositiveWords(remainder)+' পয়সা':'')+' মাত্র';
}

const create=(tag,className,textValue)=>{
  const node=document.createElement(tag);
  if(className)node.className=className;
  if(textValue!==undefined)node.textContent=textValue;
  return node;
};
const asButton=(label,className='hds-button')=>{
  const b=create('button',className,label);b.type='button';return b;
};
const labelFor=role=>role+' · '+BENGALI[role];
function currencyCsv(value) {
  return String(value).replace(/^[=+@-]/,"'$&").replace(/"/g,'""');
}
function saveStatementCsv(party,role,ledger){
  if(!ledger?.complete)throw new Error('Complete source statement unavailable');
  const columns=['Date','Type','Reference','Method','Debit (BDT)','Credit (BDT)','Balance (BDT)','Notes'];
  const data=ledger.entries.map(r=>[
    r.date,r.kind,r.reference,r.paymentMethod||'',(r.debitPaisa/100).toFixed(2),
    (r.creditPaisa/100).toFixed(2),(r.balancePaisa/100).toFixed(2),r.notes||''
  ]);
  const csv='\ufeff'+[columns,...data].map(row=>row.map(v=>'"'+currencyCsv(v)+'"').join(',')).join('\r\n');
  const url=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}));
  const a=document.createElement('a');a.href=url;
  const safeId=(ledger.sourceId||party?.partyId||'party').replace(/[^A-Za-z0-9_-]/g,'');
  a.download=role+'-'+safeId+'-ledger.csv';a.click();
  setTimeout(()=>URL.revokeObjectURL(url),0);
}
function makeRoleChip(role,active,callback){
  const button=asButton(role==='All'?'All · সব':labelFor(role),'hparty-role-chip');
  button.dataset.role=role;
  button.setAttribute('aria-pressed',String(active));
  button.addEventListener('click',callback);
  return button;
}
function setContent(node,message){
  node.replaceChildren(create('p','hparty-message',message));
}

/** Instantiate the owner-authenticated Party screen only when mounted under /app. */
export function mountOwnerParties(){
  const page=document.getElementById('page-hisabiqParties');
  const root=document.getElementById('hisabiq-party-root');
  if(!page||!root||root.dataset.initialized==='true')return;
  root.dataset.initialized='true';
  root.innerHTML=`
    <div class="hparty-head">
      <div class="hparty-head-copy"><h1>Parties &amp; Ledger <span lang="bn">পার্টি ও খাতা</span></h1>
        <div id="hparty-summary" role="status">Role-specific accounts · সম্পর্কভিত্তিক হিসাব</div></div>
      <div class="hparty-head-actions">
        <button type="button" class="hds-button" id="hparty-refresh">${partyIconSvg('refreshCcw',15)}<span>Refresh<span class="hparty-btn-bn" lang="bn"> · নতুন করে দেখুন</span></span></button>
        <button type="button" class="hds-button hparty-btn-primary" id="hparty-add-party" disabled title="Loading Party service">${partyIconSvg('plus',15)}<span>Add Party</span></button>
        <button type="button" class="hds-button" id="hparty-change">${partyIconSvg('change',15)}<span>Change Party</span></button>
      </div>
    </div>
    <p class="hparty-connection" id="hparty-source-mode" role="status"></p>
    <div class="hparty-layout">
      <aside class="hparty-directory hds-surface" aria-label="Party directory">
        <div class="hparty-directory-top">
          <label for="hparty-search" class="hparty-sr-only">Search name or phone</label>
          <input class="hds-input" id="hparty-search" type="search" autocomplete="off" placeholder="Search name or phone… · নাম বা ফোন"/>
          <div class="hparty-role-filters" id="hparty-filters" aria-label="Filter by relationship" role="group"></div>
        </div>
        <p class="hparty-directory-caption" id="hparty-count" aria-live="polite"></p>
        <ul class="hparty-list" id="hparty-list" role="listbox" aria-label="Parties"></ul>
      </aside>
      <div class="hparty-detail hds-surface" id="hparty-detail" aria-live="polite">
        <div class="hparty-empty">Choose a Party · পার্টি বাছাই করুন</div>
      </div>
    </div>
    <div class="hparty-picker" id="hparty-picker" hidden data-open="false">
      <button type="button" class="hparty-picker-backdrop" aria-label="Close Party picker"></button>
      <section class="hparty-picker-panel" role="dialog" aria-modal="true" aria-labelledby="hparty-picker-title">
        <div class="hparty-picker-header"><strong id="hparty-picker-title">Choose Party · পার্টি বাছুন</strong>
          <button class="hds-button" type="button" id="hparty-picker-close" aria-label="Close">×</button></div>
        <label for="hparty-picker-search" class="hparty-sr-only">Search Party</label>
        <input class="hds-input" id="hparty-picker-search" type="search" placeholder="Name or phone · নাম বা ফোন"/>
        <div class="hparty-role-filters" id="hparty-picker-filters" role="group" aria-label="Picker relationship"></div>
        <ul class="hparty-list" id="hparty-picker-list" role="listbox" aria-label="Choose Party"></ul>
      </section>
    </div>
    <div class="hparty-supplier-modal" id="hparty-supplier-modal" hidden data-open="false">
      <button type="button" class="hparty-supplier-backdrop" aria-label="Close Add Party"></button>
      <section class="hparty-supplier-panel" role="dialog" aria-modal="true" aria-labelledby="hparty-supplier-title">
        <header class="hparty-supplier-head">
          <div><h2 id="hparty-supplier-title">Add party <span lang="bn">পার্টি তথ্য</span></h2>
            <p id="hparty-editor-subtitle">One person can hold Customer, Supplier, Vendor, Lender, Borrower, Payee or Owner roles on the same Party ID.</p></div>
          <button type="button" class="hds-button" id="hparty-supplier-close" aria-label="Close Add Party">×</button>
        </header>
        <form id="hparty-supplier-form">
          <div class="hparty-editor-fields">
            <div><label for="hparty-supplier-name">Party name *</label>
              <input class="hds-input" id="hparty-supplier-name" name="name" required maxlength="120" autocomplete="organization"/></div>
            <div><label for="hparty-supplier-name-bn">Bangla name</label>
              <input class="hds-input" id="hparty-supplier-name-bn" name="nameBn" maxlength="120" lang="bn" autocomplete="off"/></div>
            <div><label for="hparty-supplier-phone">Phone</label>
              <input class="hds-input" id="hparty-supplier-phone" name="phone" maxlength="40" type="tel" autocomplete="tel"/></div>
            <div><label for="hparty-supplier-address">Area / address</label>
              <input class="hds-input" id="hparty-supplier-address" name="address" maxlength="250" autocomplete="street-address"/></div>
          </div>
          <div class="hparty-duplicate-matches" id="hparty-duplicate-matches" hidden></div>
          <fieldset class="hparty-editor-relationships">
            <legend>Relationships <span lang="bn">সম্পর্ক নির্ধারণ</span></legend>
            <div class="hparty-editor-role-grid" id="hparty-editor-role-grid">
              ${ROLES.map(role=>`<label class="hparty-editor-role"><input type="checkbox" name="hparty-role" value="${role}" ${role==='Customer'?'checked':''}/> <span>${role}</span></label>`).join('')}
            </div>
            <input type="hidden" id="hparty-add-relationship" value="Customer"/>
            <p id="hparty-relationship-status" role="status" hidden></p>
          </fieldset>
          <details class="hparty-editor-openings" id="hparty-editor-openings" open>
            <summary>Opening balances (optional) <span lang="bn">প্রারম্ভিক জের</span></summary>
            <p>Each relationship has its own opening balance. This is not cash received or paid. Enter 0 to keep clean zero opening.</p>
            <div class="hparty-opening-card">
              <strong id="hparty-opening-role">Customer</strong>
              <div class="hparty-editor-fields">
                <div><label for="hparty-opening-amount">Opening amount (৳)</label>
                  <input class="hds-input" id="hparty-opening-amount" inputmode="decimal" type="text" placeholder="No opening balance" value="0"/></div>
                <div><label for="hparty-opening-side">Direction</label>
                  <select class="hds-select" id="hparty-opening-side" data-touch-select-skip="true">
                    <option value="debit">They owe us · আমাদের পাওনা</option>
                    <option value="credit">We owe them · আমাদের দেনা</option>
                  </select></div>
                <div><label for="hparty-opening-date">Opening date</label>
                  <input class="hds-input" id="hparty-opening-date" type="date"/></div>
              </div>
              <p class="hparty-opening-rule" id="hparty-add-opening-rule">Nonzero historical opening balances require the reviewed historical D1 ledger writer; keep 0 to save cleanly.</p>
            </div>
            <div id="hparty-other-opening-cards"></div>
          </details>
          <details class="hparty-editor-other">
            <summary>Other details · অন্যান্য</summary>
            <label for="hparty-supplier-notes">Notes <span lang="bn">নোট</span></label>
            <textarea class="hds-input" id="hparty-supplier-notes" name="notes" maxlength="500" rows="2"></textarea>
          </details>
          <p id="hparty-supplier-status" role="alert" aria-live="assertive"></p>
          <footer>
            <button class="hds-button" id="hparty-supplier-cancel" type="button" data-variant="outline">Cancel</button>
            <button class="hds-button" id="hparty-supplier-save" type="submit">Save party</button>
          </footer>
        </form>
      </section>
    </div>
    <div class="hparty-source-preview" id="hparty-source-preview" hidden>
      <button type="button" class="hparty-modal-veil" data-close-preview aria-label="Close source preview"></button>
      <section class="hparty-reference-panel" role="dialog" aria-modal="true" aria-labelledby="hparty-source-preview-title">
        <header><div><h2 id="hparty-source-preview-title">Source document preview</h2><p>Read-only details from the available source record.</p></div>
        <button class="hds-button" type="button" data-close-preview aria-label="Close source preview">×</button></header>
        <div id="hparty-source-preview-body"></div>
        <footer><button class="hds-button" type="button" data-close-preview>Close</button></footer>
      </section>
    </div>
    <div class="hparty-payment-modal" id="hparty-payment-modal" hidden>
      <button type="button" class="hparty-modal-veil" data-close-payment aria-label="Close payment dialog"></button>
      <section class="hparty-reference-panel" role="dialog" aria-modal="true" aria-labelledby="hparty-payment-title">
        <header><div><h2 id="hparty-payment-title">Receive payment <span lang="bn">পেমেন্ট</span></h2>
          <p id="hparty-payment-subtitle">Record a verified payment against the authenticated Shop D1 ledger.</p></div>
          <button class="hds-button" type="button" data-close-payment aria-label="Close payment dialog">×</button></header>
        <div class="hparty-payment-person" id="hparty-payment-person"></div>
        <div class="hparty-editor-fields hparty-payment-fields">
          <div><label for="hparty-payment-date">Payment date</label><input class="hds-input" id="hparty-payment-date" type="date"/></div>
          <div><label for="hparty-payment-amount">Amount received/paid</label><div class="hparty-inline-field">
            <input class="hds-input" id="hparty-payment-amount" inputmode="decimal" type="text" placeholder="0.00"/>
            <button class="hds-button" id="hparty-payment-full" type="button">Full</button></div></div>
          <div id="hparty-discount-wrap"><label for="hparty-payment-discount">Discount / adjustment</label>
            <input class="hds-input" id="hparty-payment-discount" type="text" inputmode="decimal" value="0"/></div>
          <div id="hparty-allocation-wrap"><label for="hparty-allocation">Invoice / bill allocation</label>
            <select class="hds-select" id="hparty-allocation" data-touch-select-skip="true">
              <option value="">Auto-allocate (oldest outstanding)</option>
            </select></div>
        </div>
        <div class="hparty-payment-note-wrap">
          <label for="hparty-payment-note">Note · নোট</label>
          <input class="hds-input" id="hparty-payment-note" type="text" maxlength="250" placeholder="Optional reference or remark"/>
        </div>
        <section class="hparty-payment-sources" aria-label="Payment sources">
          <header><div><strong>Payment sources</strong><small lang="bn">ক্যাশ বা ব্যাংক অ্যাকাউন্ট নির্বাচন করুন</small></div>
            <button type="button" class="hds-button" id="hparty-payment-add">＋ Add</button></header>
          <div id="hparty-payment-rows"></div>
          <div class="hparty-split-summary"><span>Split total</span><strong id="hparty-split-total">৳0</strong></div>
        </section>
        <div class="hparty-amount-words"><small>In words · কথায়</small><strong id="hparty-amount-words">শূন্য টাকা মাত্র</strong></div>
        <p class="hparty-payment-unavailable" id="hparty-payment-status" role="status"></p>
        <footer><button class="hds-button" type="button" data-close-payment>Cancel</button>
          <button class="hds-button hparty-action-main" id="hparty-payment-submit" type="button">Review payment</button></footer>
      </section>
    </div>
    <div class="hparty-payment-modal" id="hparty-opening-modal" hidden>
      <button type="button" class="hparty-modal-veil" data-close-opening aria-label="Close opening balance dialog"></button>
      <section class="hparty-reference-panel hparty-compact-panel" role="dialog" aria-modal="true" aria-labelledby="hparty-opening-title">
        <header><div><h2 id="hparty-opening-title">Opening balance <span lang="bn">শুরুর জের</span></h2>
          <p id="hparty-opening-subtitle">Set or update the role-specific opening balance without affecting Cash/Bank.</p></div>
          <button class="hds-button" type="button" data-close-opening aria-label="Close opening dialog">×</button></header>
        <div class="hparty-editor-fields">
          <div><label for="hparty-ob-side">Balance side · দিক</label>
            <select class="hds-select" id="hparty-ob-side" data-touch-select-skip="true">
              <option value="receivable">Receivable (They owe you · পাওনা)</option>
              <option value="payable">Payable (You owe them · দেনা)</option>
            </select></div>
          <div><label for="hparty-ob-amount">Amount (BDT) *</label>
            <input class="hds-input" id="hparty-ob-amount" type="text" inputmode="decimal" placeholder="0.00"/></div>
          <div><label for="hparty-ob-date">As-of date</label>
            <input class="hds-input" id="hparty-ob-date" type="date"/></div>
          <div><label for="hparty-ob-note">Note · নোট</label>
            <input class="hds-input" id="hparty-ob-note" type="text" maxlength="250" placeholder="Optional opening remark"/></div>
        </div>
        <p class="hparty-payment-unavailable" id="hparty-ob-status" role="status"></p>
        <footer><button class="hds-button" type="button" data-close-opening>Cancel</button>
          <button class="hds-button hparty-action-main" id="hparty-ob-submit" type="button">${partyIconSvg('bookOpen',15)}<span>Save opening balance</span></button></footer>
      </section>
    </div>
    <div class="hparty-payment-modal" id="hparty-finance-modal" hidden>
      <button type="button" class="hparty-modal-veil" data-close-finance aria-label="Close transaction dialog"></button>
      <section class="hparty-reference-panel hparty-compact-panel" role="dialog" aria-modal="true" aria-labelledby="hparty-finance-title">
        <header><div><h2 id="hparty-finance-title">Record transaction <span lang="bn">লেনদেন</span></h2>
          <p id="hparty-finance-subtitle">Posts atomically to the authenticated Shop D1 ledger &amp; Cash/Bank Book.</p></div>
          <button class="hds-button" type="button" data-close-finance aria-label="Close transaction dialog">×</button></header>
        <div class="hparty-editor-fields">
          <div><label for="hparty-fin-amount">Amount (BDT) *</label>
            <input class="hds-input" id="hparty-fin-amount" type="text" inputmode="decimal" placeholder="0.00"/></div>
          <div><label for="hparty-fin-method">Payment method</label>
            <select class="hds-select" id="hparty-fin-method" data-touch-select-skip="true">
              <option value="Cash">Cash</option>
              <option value="Bank">Bank / Mobile Banking</option>
            </select></div>
          <div id="hparty-fin-bank-wrap" hidden><label for="hparty-fin-bank">Bank account *</label>
            <select class="hds-select" id="hparty-fin-bank" data-touch-select-skip="true"></select></div>
          <div><label for="hparty-fin-date">Date</label>
            <input class="hds-input" id="hparty-fin-date" type="date"/></div>
        </div>
        <div class="hparty-payment-note-wrap">
          <label for="hparty-fin-note">Note · নোট</label>
          <input class="hds-input" id="hparty-fin-note" type="text" maxlength="250" placeholder="Optional reference or remark"/>
        </div>
        <p class="hparty-payment-unavailable" id="hparty-fin-status" role="status"></p>
        <footer><button class="hds-button" type="button" data-close-finance>Cancel</button>
          <button class="hds-button hparty-action-main" id="hparty-fin-submit" type="button">Confirm transaction</button></footer>
      </section>
    </div>
    <div class="hparty-payment-modal" id="hparty-note-modal" hidden>
      <button type="button" class="hparty-modal-veil" data-close-note aria-label="Close note dialog"></button>
      <section class="hparty-reference-panel hparty-compact-panel" role="dialog" aria-modal="true" aria-labelledby="hparty-note-modal-title">
        <header><div><h2 id="hparty-note-modal-title">Edit note <span lang="bn">নোট বদলান</span></h2>
          <p id="hparty-note-modal-desc">Updates this party note in Shop D1.</p></div>
          <button class="hds-button" type="button" data-close-note aria-label="Close note dialog">×</button></header>
        <div id="hparty-note-edit-wrap">
          <label for="hparty-note-edit-input">Note · নোট</label>
          <textarea class="hds-input" id="hparty-note-edit-input" rows="3" maxlength="500"></textarea>
        </div>
        <p class="hparty-payment-unavailable" id="hparty-note-modal-status" role="status"></p>
        <footer><button class="hds-button" type="button" data-close-note>Cancel</button>
          <button class="hds-button hparty-action-main" id="hparty-note-modal-confirm" type="button">Save note</button></footer>
      </section>
    </div>
    <div class="hparty-payment-modal" id="hparty-delete-modal" hidden>
      <button type="button" class="hparty-modal-veil" data-close-delete aria-label="Close delete party dialog"></button>
      <section class="hparty-reference-panel hparty-compact-panel" role="dialog" aria-modal="true" aria-labelledby="hparty-delete-title">
        <header><div><h2 id="hparty-delete-title">Delete party <span lang="bn">পার্টি মুছুন</span></h2>
          <p id="hparty-delete-desc">Archive this Party when all balances are ৳0.00 and no active transactions exist.</p></div>
          <button class="hds-button" type="button" data-close-delete aria-label="Close delete party dialog">×</button></header>
        <div class="hparty-payment-note-wrap">
          <label for="hparty-delete-reason">Reason · কারণ</label>
          <input class="hds-input" id="hparty-delete-reason" type="text" maxlength="250" value="Deleted from Parties & Ledger"/>
        </div>
        <p class="hparty-payment-unavailable" id="hparty-delete-status" role="status"></p>
        <footer><button class="hds-button" type="button" data-close-delete>Cancel</button>
          <button class="hds-button hparty-btn-danger" id="hparty-delete-confirm" type="button">${partyIconSvg('trash',15)}<span>Delete party</span></button></footer>
      </section>
    </div>
  `;

  const pick=sel=>root.querySelector(sel);
  const state={
    items:[],bankAccounts:[],summary:null,
    selectionId:null,roleFilter:'All',query:'',relationship:null,
    tab:'Ledger',ledger:null,loading:false,error:'',ledgerError:'',
    mode:'',request:null,ledgerRequest:null,matchRequest:null,matchTimer:null,
    ledgerQuery:'',ledgerType:'All transactions',ledgerDate:'All dates',
    ledgerFiltersOpen:false,ledgerPageSize:25,ledgerPage:1,
    opener:null,closeTimer:null,
    editorMode:'create',editingParty:null,
    paymentMode:'receive',paymentSaving:false,supplierPayIntent:null,
    financeAction:null,noteModalMode:'edit',noteModalTarget:null
  };

  const search=pick('#hparty-search'),pickerSearch=pick('#hparty-picker-search');
  const header=pick('#hparty-summary'),banner=pick('#hparty-source-mode');
  const detail=pick('#hparty-detail'),picker=pick('#hparty-picker');
  const supplierModal=pick('#hparty-supplier-modal');
  const supplierForm=pick('#hparty-supplier-form');
  const supplierStatus=pick('#hparty-supplier-status');
  const duplicateMatchesBox=pick('#hparty-duplicate-matches');
  const relationship=pick('#hparty-add-relationship');
  const relationshipStatus=pick('#hparty-relationship-status');
  const roleInputs=()=>Array.from(root.querySelectorAll('#hparty-editor-role-grid input[name="hparty-role"]'));

  let supplierIntent=null,supplierSaving=false,supplierOpener=null,supplierCloseTimer=null;
  const getSelected=()=>state.items.find(p=>p.id===state.selectionId)||null;
  let modalOpener=null;
  const paymentModal=pick('#hparty-payment-modal');
  const previewModal=pick('#hparty-source-preview');
  const openingModal=pick('#hparty-opening-modal');
  const financeModal=pick('#hparty-finance-modal');
  const noteModal=pick('#hparty-note-modal');
  const deleteModal=pick('#hparty-delete-modal');

  async function postPartyJson(url,bodyObj,fallbackMsg){
    const res=await fetch(url,{
      method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json',Accept:'application/json'},
      body:JSON.stringify(bodyObj)
    });
    const json=await res.json().catch(()=>null);
    if(!res.ok||json?.success!==true){
      throw new Error(json?.message||json?.error||fallbackMsg);
    }
    return json.data;
  }

  function openOpeningDialog(){
    const party=getSelected();
    if(!party||state.mode!=='unified'||!party.partyId)return;
    modalOpener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const role=state.relationship;
    const sideSel=pick('#hparty-ob-side');
    sideSel.value=(role==='Supplier'||role==='Lender'||role==='Owner'||role==='Vendor')?'payable':'receivable';
    pick('#hparty-opening-subtitle').textContent=`${party.name} · ${role} opening balance (no Cash/Bank movement).`;
    pick('#hparty-ob-amount').value='';
    pick('#hparty-ob-date').value=dhakaTodayIso();
    pick('#hparty-ob-note').value='';
    const st=pick('#hparty-ob-status');
    st.dataset.tone='';
    st.textContent=role==='Payee'
      ? 'Payee is an expense identity and does not carry an opening debt balance.'
      : 'Ready to save opening balance to verified Shop D1.';
    pick('#hparty-ob-submit').disabled=role==='Payee';
    openingModal.hidden=false;
    pick('#hparty-ob-amount').focus();
  }

  pick('#hparty-ob-submit').addEventListener('click',async()=>{
    const party=getSelected();
    if(!party||!party.partyId)return;
    const st=pick('#hparty-ob-status');
    const btn=pick('#hparty-ob-submit');
    const amount=pick('#hparty-ob-amount').value.trim();
    const side=pick('#hparty-ob-side').value;
    const date=pick('#hparty-ob-date').value||dhakaTodayIso();
    const notes=pick('#hparty-ob-note').value.trim();
    if(!/^(?:0|[1-9]\d{0,10})(?:\.\d{1,2})?$/.test(amount)){
      st.dataset.tone='error';st.textContent='Enter a valid non-negative opening amount.';return;
    }
    try{
      btn.disabled=true;st.dataset.tone='';st.textContent='Saving opening balance…';
      await postPartyJson('/api/owner/parties/'+encodeURIComponent(party.partyId)+'/opening',{
        role:state.relationship,side,amount,date,notes,operationId:crypto.randomUUID()
      },'Opening balance could not be saved.');
      closeReferenceModal(openingModal);
      await loadDirectory({selectPartyId:party.partyId,keepRole:state.relationship});
    }catch(err){
      st.dataset.tone='error';st.textContent=err instanceof Error?err.message:'Opening balance failed.';
    }finally{btn.disabled=false;}
  });

  function openFinanceDialog(spec){
    const party=getSelected();
    if(!party||state.mode!=='unified'||!party.partyId)return;
    modalOpener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    state.financeAction=spec;
    pick('#hparty-finance-title').innerHTML=`${partyIconSvg(spec.icon||'handCoins',18)} <span>${escapeText(spec.label)}</span>`;
    pick('#hparty-finance-subtitle').textContent=`${party.name} · ${spec.title||spec.label}`;
    pick('#hparty-fin-amount').value='';
    pick('#hparty-fin-method').value='Cash';
    pick('#hparty-fin-date').value=dhakaTodayIso();
    pick('#hparty-fin-note').value='';
    const bankSel=pick('#hparty-fin-bank');
    bankSel.replaceChildren(new Option('Select bank account',''));
    for(const b of state.bankAccounts)bankSel.add(new Option(b.name+(b.bankName?' ('+b.bankName+')':''),b.id));
    pick('#hparty-fin-bank-wrap').hidden=true;
    const st=pick('#hparty-fin-status');st.dataset.tone='';st.textContent='Ready to post atomically to Shop D1.';
    financeModal.hidden=false;
    pick('#hparty-fin-amount').focus();
  }

  pick('#hparty-fin-method').addEventListener('change',()=>{
    pick('#hparty-fin-bank-wrap').hidden=pick('#hparty-fin-method').value!=='Bank';
  });

  pick('#hparty-fin-submit').addEventListener('click',async()=>{
    const party=getSelected();
    const spec=state.financeAction;
    if(!party||!spec)return;
    const st=pick('#hparty-fin-status');
    const btn=pick('#hparty-fin-submit');
    const amount=pick('#hparty-fin-amount').value.trim();
    const method=pick('#hparty-fin-method').value;
    const bankAccountId=method==='Bank'?pick('#hparty-fin-bank').value:'';
    const date=pick('#hparty-fin-date').value||dhakaTodayIso();
    const note=pick('#hparty-fin-note').value.trim();
    if(!/^(?:[1-9]\d{0,10}|0)(?:\.\d{1,2})?$/.test(amount)||Number(amount)<=0){
      st.dataset.tone='error';st.textContent='Enter a positive amount.';return;
    }
    if(method==='Bank'&&!BANK_ID.test(bankAccountId)){
      st.dataset.tone='error';st.textContent='Select an active bank account.';return;
    }
    try{
      btn.disabled=true;st.dataset.tone='';st.textContent='Posting transaction…';
      if(spec.kind==='vendor-pay'||spec.kind==='vendor-receive'){
        const endpoint=spec.kind==='vendor-pay'?'/api/owner/vendors/pay':'/api/owner/vendors/receive-payment';
        await postPartyJson(endpoint,{
          vendorId:party.sourceIds.Vendor,amount,method,bankAccountId,note,entryDate:date
        },'Vendor transaction failed.');
      }else{
        const personId=party.sourceIds[state.relationship];
        await postPartyJson('/api/owner/finance/transactions',{
          personId,roleType:state.relationship,type:spec.txType,amount,paymentMethod:method,
          bankAccountId,date,notes:note
        },'Finance transaction failed.');
      }
      closeReferenceModal(financeModal);
      await loadDirectory({selectPartyId:party.partyId,keepRole:state.relationship});
    }catch(err){
      st.dataset.tone='error';st.textContent=err instanceof Error?err.message:'Transaction failed.';
    }finally{btn.disabled=false;}
  });

  function openNoteDialog(mode,noteObj){
    const party=getSelected();
    if(!party||!party.partyId||!noteObj)return;
    modalOpener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    state.noteModalMode=mode;
    state.noteModalTarget=noteObj;
    const isDel=mode==='delete';
    pick('#hparty-note-modal-title').textContent=isDel?'Delete note · নোট মুছুন':'Edit note · নোট বদলান';
    pick('#hparty-note-modal-desc').textContent=isDel
      ? 'Remove this note from active Party notes and ledger timeline?'
      : 'Update this Party note in Shop D1.';
    pick('#hparty-note-edit-wrap').hidden=isDel;
    pick('#hparty-note-edit-input').value=noteObj.text||'';
    const st=pick('#hparty-note-modal-status');st.dataset.tone='';st.textContent=isDel?noteObj.text:'';
    const btn=pick('#hparty-note-modal-confirm');
    btn.className='hds-button '+(isDel?'hparty-btn-danger':'hparty-action-main');
    btn.innerHTML=partyIconSvg(isDel?'trash':'pencil',15)+`<span>${isDel?'Confirm delete':'Save note'}</span>`;
    noteModal.hidden=false;
    (isDel?btn:pick('#hparty-note-edit-input')).focus();
  }

  pick('#hparty-note-modal-confirm').addEventListener('click',async()=>{
    const party=getSelected();
    const target=state.noteModalTarget;
    if(!party||!party.partyId||!target)return;
    const st=pick('#hparty-note-modal-status');
    const btn=pick('#hparty-note-modal-confirm');
    try{
      btn.disabled=true;st.dataset.tone='';
      if(state.noteModalMode==='delete'){
        st.textContent='Deleting note…';
        await postPartyJson('/api/owner/parties/'+encodeURIComponent(party.partyId)+'/notes/delete',{
          noteId:target.noteId
        },'Note delete failed.');
      }else{
        const text=pick('#hparty-note-edit-input').value.trim();
        if(!text){st.dataset.tone='error';st.textContent='Enter note text.';btn.disabled=false;return;}
        st.textContent='Saving note…';
        await postPartyJson('/api/owner/parties/'+encodeURIComponent(party.partyId)+'/notes/update',{
          noteId:target.noteId,text
        },'Note update failed.');
      }
      closeReferenceModal(noteModal);
      await loadDirectory({selectPartyId:party.partyId,keepRole:state.relationship});
    }catch(err){
      st.dataset.tone='error';st.textContent=err instanceof Error?err.message:'Note action failed.';
    }finally{btn.disabled=false;}
  });

  function openDeletePartyDialog(){
    const party=getSelected();
    if(!party||state.mode!=='unified'||!party.partyId)return;
    modalOpener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    pick('#hparty-delete-desc').textContent=`Archive "${party.name}" (${party.roles.join(', ')})? Requires ৳0.00 balance across all roles and no active ledger history.`;
    pick('#hparty-delete-reason').value='Deleted from Parties & Ledger';
    const st=pick('#hparty-delete-status');st.dataset.tone='';st.textContent='';
    deleteModal.hidden=false;
    pick('#hparty-delete-confirm').focus();
  }

  pick('#hparty-delete-confirm').addEventListener('click',async()=>{
    const party=getSelected();
    if(!party||!party.partyId)return;
    const st=pick('#hparty-delete-status');
    const btn=pick('#hparty-delete-confirm');
    try{
      btn.disabled=true;st.dataset.tone='';st.textContent='Archiving Party…';
      await postPartyJson('/api/owner/parties/'+encodeURIComponent(party.partyId)+'/delete',{
        reason:pick('#hparty-delete-reason').value.trim()||'Deleted from Parties & Ledger'
      },'Party delete failed.');
      closeReferenceModal(deleteModal);
      state.selectionId=null;
      await loadDirectory({});
    }catch(err){
      st.dataset.tone='error';st.textContent=err instanceof Error?err.message:'Party delete failed.';
    }finally{btn.disabled=false;}
  });

  function syncAddRelationship(){
    const roles=roleInputs().filter(input=>input.checked).map(input=>input.value);
    relationship.value=roles.length===1?roles[0]:'';
    const opening=pick('#hparty-opening-amount').value.trim();
    const amountValid=!opening||/^(?:0|0\.0{1,2})$/.test(opening);
    const banglaVal=pick('#hparty-supplier-name-bn').value.trim();
    const isUnified=state.mode==='unified';
    const isEdit=state.editorMode==='edit'&&Boolean(state.editingParty);

    pick('#hparty-opening-role').textContent=roles.length===1?roles[0]:
      roles.length?roles.join(' + '):'Choose a relationship';
    const otherRoles=pick('#hparty-other-opening-cards');
    otherRoles.replaceChildren();
    if(roles.length>1){
      for(const role of roles.filter(r=>r!==roles[0])){
        const card=create('div','hparty-opening-card hparty-extra-opening');
        card.append(create('strong','',role));
        card.append(create('p','',
          isUnified
            ? 'Independent '+role+' balance starts at ৳0.00 (no cross-role offset).'
            : 'Independent opening balance for '+role+' is not connected to Shop D1.'
        ));
        otherRoles.append(card);
      }
    }

    const reasons=[];
    let available=false;
    if(isUnified){
      if(!roles.length)reasons.push('Select at least one relationship role.');
      if(!amountValid)reasons.push('Nonzero historical opening balances cannot be posted through this editor.');
      available=roles.length>=1&&amountValid;
    }else{
      if(roles.length!==1||roles[0]!=='Supplier')
        reasons.push('Only a single Supplier can currently be saved to verified Shop D1.');
      if(!amountValid)
        reasons.push('Nonzero historical opening balances cannot be posted through this editor.');
      if(banglaVal)
        reasons.push('Bangla name storage is not connected to the Supplier writer; clear the Bangla name before saving.');
      available=state.mode==='supplier-source'&&roles.length===1&&
        roles[0]==='Supplier'&&amountValid&&!banglaVal;
    }
    relationshipStatus.hidden=!reasons.length;
    relationshipStatus.textContent=reasons.join(' ');
    pick('#hparty-editor-openings').hidden=isEdit;
    pick('#hparty-add-opening-rule').hidden=false;
    pick('#hparty-supplier-save').disabled=!available||supplierSaving;
    const lockedRoles=isEdit?new Set(state.editingParty.roles):new Set();
    for(const box of roleInputs()){
      box.disabled=supplierSaving||lockedRoles.has(box.value);
    }
  }

  function scheduleDuplicateSearch(){
    if(state.mode!=='unified'||state.editorMode!=='create'){
      duplicateMatchesBox.hidden=true;
      duplicateMatchesBox.replaceChildren();
      return;
    }
    clearTimeout(state.matchTimer);
    const name=pick('#hparty-supplier-name').value.trim();
    const phone=pick('#hparty-supplier-phone').value.trim();
    if(name.length<2&&phone.replace(/\D/g,'').length<4){
      duplicateMatchesBox.hidden=true;
      duplicateMatchesBox.replaceChildren();
      return;
    }
    state.matchTimer=setTimeout(async()=>{
      state.matchRequest?.abort();
      const ctrl=new AbortController();
      state.matchRequest=ctrl;
      try{
        const res=await fetch('/api/owner/parties/matches',{
          method:'POST',credentials:'same-origin',cache:'no-store',
          headers:{'Content-Type':'application/json',Accept:'application/json'},
          body:JSON.stringify({name,phone}),signal:ctrl.signal
        });
        if(!res.ok||state.matchRequest!==ctrl)return;
        const json=await res.json().catch(()=>null);
        const matches=Array.isArray(json?.data)?json.data:[];
        if(!matches.length){
          duplicateMatchesBox.hidden=true;
          duplicateMatchesBox.replaceChildren();
          return;
        }
        duplicateMatchesBox.replaceChildren();
        duplicateMatchesBox.append(create('strong','',
          'Possible existing party match (never auto-merged):'));
        const list=create('div','hparty-duplicate-list');
        for(const m of matches.slice(0,4)){
          const row=create('div','hparty-duplicate-item');
          const copy=create('span','',m.displayName+(m.phone?' · '+m.phone:'')+' ('+m.partyId+')');
          const openBtn=asButton('Open existing','hds-button');
          openBtn.addEventListener('click',()=>{
            closeSupplierModal(true);
            chooseParty('party:'+m.partyId);
          });
          row.append(copy,openBtn);
          list.append(row);
        }
        duplicateMatchesBox.append(list);
        duplicateMatchesBox.hidden=false;
      }catch{ /* non-blocking advisory lookup */ }
    },220);
  }

  for(const input of roleInputs())input.addEventListener('change',()=>{
    if(input.checked)pick('#hparty-opening-side').value=input.value==='Supplier'?'credit':'debit';
    syncAddRelationship();
  });
  for(const selector of ['#hparty-opening-amount','#hparty-supplier-name-bn'])
    pick(selector).addEventListener('input',syncAddRelationship);
  for(const selector of ['#hparty-supplier-name','#hparty-supplier-phone'])
    pick(selector).addEventListener('input',scheduleDuplicateSearch);

  const openingDate=pick('#hparty-opening-date');
  openingDate.value=dhakaTodayIso();
  relationship.addEventListener('change',syncAddRelationship);

  const closeReferenceModal=(modal)=>{
    if(modal.hidden)return;
    modal.hidden=true;
    if(modalOpener?.isConnected)modalOpener.focus({preventScroll:true});
    modalOpener=null;
  };

  function openSourcePreview(row){
    if(!row||!state.ledger)return;
    modalOpener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const body=pick('#hparty-source-preview-body');
    body.replaceChildren();
    pick('#hparty-source-preview-title').textContent=row.kind+' document preview';
    const reference=create('div','hparty-preview-reference',row.reference);
    const status=create('span','hparty-preview-label','Read-only · '+row.kind);
    body.append(status,reference);
    const metrics=create('div','hparty-preview-metrics');
    for(const [label,value] of [
      ['Date',row.date],
      ['Debit',formatMoneyPaisa(row.debitPaisa)],
      ['Credit',formatMoneyPaisa(row.creditPaisa)],
      ['Running',formatMoneyPaisa(row.balancePaisa)]
    ]){
      const cell=create('div');
      cell.append(create('small','',label),create('strong','',value));
      metrics.append(cell);
    }
    body.append(metrics);
    if(row.paymentMethod||row.notes){
      const extra=create('p','hparty-preview-extra',
        [row.paymentMethod?'Method: '+row.paymentMethod:'',row.notes?'Note: '+row.notes:''].filter(Boolean).join(' · '));
      body.append(extra);
    }
    body.append(create('p','hparty-preview-warning',
      'The original ledger is read-only. Item details, editing, printing and reversal require a separately verified source endpoint.'));
    previewModal.hidden=false;
    previewModal.querySelector('[data-close-preview]:not(.hparty-modal-veil)').focus();
  }

  function currentTargetBalancePaisa(){
    const party=getSelected();
    const accounts=party?.gross?.[state.relationship];
    if(!accounts)return 0;
    if(state.paymentMode==='refund')return Math.max(0,accounts.payablePaisa||0);
    return Math.max(0,state.relationship==='Customer'
      ?(accounts.receivablePaisa||0):(accounts.payablePaisa||0));
  }

  function livePaymentSupported(){
    const party=getSelected();
    if(!party||state.mode!=='unified')return false;
    if(state.relationship==='Customer'&&party.sourceIds.Customer){
      return state.paymentMode==='refund'
        ? (party.gross?.Customer?.payablePaisa||0)>0
        : true;
    }
    if(state.relationship==='Supplier'&&party.sourceIds.Supplier){
      return (party.gross?.Supplier?.payablePaisa||0)>0;
    }
    return false;
  }

  function populateAccountOptions(methodSel,accountSel){
    accountSel.replaceChildren();
    if(methodSel.value==='Cash'){
      accountSel.add(new Option(
        state.mode==='unified'?'Main Cash Counter (Active Session)':'Main Cash Counter · preview only',
        'cash'
      ));
      accountSel.disabled=true;
      return;
    }
    accountSel.disabled=false;
    const banks=state.bankAccounts||[];
    if(!banks.length){
      accountSel.add(new Option('No active Bank / Mobile account configured',''));
      return;
    }
    accountSel.add(new Option('Select active Bank / Mobile account',''));
    for(const b of banks){
      const lbl=b.name+(b.bankName?' ('+b.bankName+')':'');
      accountSel.add(new Option(lbl,b.id));
    }
    if(banks.length===1)accountSel.value=banks[0].id;
  }

  function addPaymentSource(initialAmount='0'){
    const list=pick('#hparty-payment-rows');
    const row=create('div','hparty-payment-row');
    const method=create('select','hds-select');
    method.dataset.touchSelectSkip='true';
    method.setAttribute('aria-label','Payment source');
    const isSupLive=state.mode==='unified'&&state.relationship==='Supplier';
    const methods=isSupLive?['Cash']:['Cash','Bank','Mobile Banking'];
    for(const kind of methods){
      const opt=create('option','',kind);opt.value=kind;method.append(opt);
    }
    const account=create('select','hds-select');
    account.dataset.touchSelectSkip='true';
    account.setAttribute('aria-label','Payment account');
    populateAccountOptions(method,account);
    method.addEventListener('change',()=>{populateAccountOptions(method,account);updatePaymentPreview();});
    account.addEventListener('change',updatePaymentPreview);
    const amount=create('input','hds-input');amount.type='text';
    amount.inputMode='decimal';amount.placeholder='0';amount.value=initialAmount;
    amount.setAttribute('aria-label','Source amount');
    amount.addEventListener('input',()=>{
      if(list.querySelectorAll('.hparty-payment-row').length===1){
        pick('#hparty-payment-amount').value=amount.value;
      }
      updatePaymentPreview();
    });
    const remove=asButton('×','hds-button');remove.type='button';
    remove.setAttribute('aria-label','Remove payment source');
    remove.disabled=list.querySelectorAll('.hparty-payment-row').length===0&&state.mode==='unified';
    remove.addEventListener('click',()=>{row.remove();updatePaymentPreview();});
    row.append(method,account,amount,remove);
    list.append(row);
    updatePaymentPreview();
  }

  function updatePaymentPreview(){
    const rows=Array.from(pick('#hparty-payment-rows').querySelectorAll('.hparty-payment-row'));
    const submitBtn=pick('#hparty-payment-submit');
    let total=0;
    for(const r of rows){
      const input=r.querySelector('input');
      const raw=input.value.trim();
      const number=Number(raw);
      if(!Number.isFinite(number)||number<0||!/^\d*(?:\.\d{0,2})?$/.test(raw)){
        pick('#hparty-split-total').textContent='Invalid amount';
        pick('#hparty-amount-words').textContent='টাকার পরিমাণ ঠিক করুন';
        submitBtn.disabled=true;
        return;
      }
      total+=number;
    }
    pick('#hparty-split-total').textContent='৳'+total.toLocaleString('en-BD',{maximumFractionDigits:2});
    pick('#hparty-amount-words').textContent=amountInWordsBn(total);

    if(!livePaymentSupported()){
      submitBtn.disabled=true;
      return;
    }
    const validSingle=rows.length===1&&total>0;
    const firstMethod=rows[0]?.querySelector('select:first-child')?.value||'Cash';
    const firstAcc=rows[0]?.querySelector('select:nth-child(2)')?.value||'';
    const bankOk=firstMethod==='Cash'||BANK_ID.test(firstAcc);
    submitBtn.disabled=state.paymentSaving||!validSingle||!bankOk;
  }

  function openPaymentDialog(mode='receive'){
    const party=getSelected();
    if(!party)return;
    state.paymentMode=mode;
    state.supplierPayIntent=null;
    modalOpener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const accounts=party.gross[state.relationship];
    const amount=currentTargetBalancePaisa();
    const isLive=livePaymentSupported();
    const isSup=state.relationship==='Supplier';
    const isRefund=mode==='refund';

    pick('#hparty-payment-title').textContent=isRefund
      ? 'Refund customer credit · অগ্রিম ফেরত'
      : (isSup?'Pay supplier · সাপ্লায়ার পেমেন্ট':'Receive payment · পেমেন্ট');
    pick('#hparty-payment-subtitle').textContent=isLive
      ? (isSup
          ? 'Posts an atomic Cash payment to Supplier Ledger & active Cash Session (today only).'
          : (isRefund
              ? 'Refunds available Customer Credit atomically from active Cash Session or Bank account.'
              : 'Posts an atomic Customer Payment to Customer Ledger and Cash Session or Bank Book.'))
      : 'No bank transfer or real accounting posting occurs. Preview mode only.';

    const person=pick('#hparty-payment-person');
    person.replaceChildren();
    const info=create('div');
    info.append(create('small','',state.relationship+' · '+(party.phone||'No phone')),
      create('strong','',party.name));
    const due=create('div');
    due.append(create('small','',isRefund?'Available customer credit':
      (isSup?'Outstanding supplier payable':'Outstanding customer due')),
      create('strong','',accounts?formatMoneyPaisa(amount):'Not connected'));
    person.append(info,due);

    const allocation=pick('#hparty-allocation');
    allocation.replaceChildren(new Option('Auto-allocate (oldest outstanding)',''));
    for(const row of isSup?(state.ledger?.entries||[]):[]){
      if(row.kind==='Purchase'&&row.debitPaisa>0)
        allocation.add(new Option(row.reference+' · '+formatMoneyPaisa(row.debitPaisa),row.reference));
    }

    const dateInput=pick('#hparty-payment-date');
    dateInput.value=dhakaTodayIso();
    dateInput.readOnly=isLive&&isSup;
    pick('#hparty-payment-amount').value='';
    pick('#hparty-payment-discount').value='0';
    pick('#hparty-payment-note').value='';
    pick('#hparty-discount-wrap').hidden=isRefund||(isLive&&isSup);
    pick('#hparty-allocation-wrap').hidden=isRefund;
    pick('#hparty-payment-add').hidden=isLive;

    const statusEl=pick('#hparty-payment-status');
    statusEl.dataset.tone='';
    statusEl.textContent=isLive
      ? (isSup?'Requires an Open Cash Session (Start Day). Cash only on current Dhaka business date.':'Ready to post to verified Shop D1.')
      : 'No bank transfer or real accounting posting occurs. The current Shop has not enabled verified split payment or invoice allocation.';

    const submitBtn=pick('#hparty-payment-submit');
    submitBtn.textContent=isLive
      ? (isRefund?'Confirm refund':(isSup?'Confirm Cash payment':'Confirm payment'))
      : 'Review payment';
    submitBtn.title=isLive?'Post verified transaction to Shop D1':'Verified multi-source payment writer is not connected';

    pick('#hparty-payment-rows').replaceChildren();
    addPaymentSource('0');
    paymentModal.hidden=false;
    pick('#hparty-payment-amount').focus();
  }

  pick('#hparty-payment-amount').addEventListener('input',()=>{
    const first=pick('#hparty-payment-rows input');
    if(first)first.value=pick('#hparty-payment-amount').value;
    updatePaymentPreview();
  });
  pick('#hparty-payment-add').addEventListener('click',()=>addPaymentSource('0'));
  pick('#hparty-payment-full').addEventListener('click',()=>{
    const val=(currentTargetBalancePaisa()/100).toFixed(2);
    pick('#hparty-payment-amount').value=val;
    const first=pick('#hparty-payment-rows input');
    if(first)first.value=val;
    updatePaymentPreview();
  });

  pick('#hparty-payment-submit').addEventListener('click',async()=>{
    const party=getSelected();
    if(!party||!livePaymentSupported()||state.paymentSaving)return;
    const row=pick('#hparty-payment-rows .hparty-payment-row');
    if(!row)return;
    const method=row.querySelector('select:first-child')?.value||'Cash';
    const bankAccountId=row.querySelector('select:nth-child(2)')?.value||'';
    const amountVal=pick('#hparty-payment-amount').value.trim()||row.querySelector('input')?.value.trim()||'';
    const payDate=pick('#hparty-payment-date').value||dhakaTodayIso();
    const note=pick('#hparty-payment-note').value||'';
    const discountAmount=pick('#hparty-payment-discount').value.trim()||'0';
    const allocatedInvoiceId=pick('#hparty-allocation').value||'';
    const statusEl=pick('#hparty-payment-status');

    try{
      state.paymentSaving=true;
      updatePaymentPreview();
      statusEl.dataset.tone='';
      statusEl.textContent='Posting to authenticated Shop D1…';

      let url,bodyObj;
      if(state.relationship==='Customer'&&state.paymentMode==='refund'){
        url='/api/owner/customers/refund-advance';
        bodyObj=buildCustomerRefundPayload({
          customerId:party.sourceIds.Customer,amount:amountVal,method,bankAccountId,payDate,note
        });
      }else if(state.relationship==='Customer'){
        url='/api/owner/customers/receive-payment';
        bodyObj=buildCustomerPaymentPayload({
          customerId:party.sourceIds.Customer,amount:amountVal,method,bankAccountId,
          discountAmount,payDate,note,allocatedInvoiceId
        });
      }else if(state.relationship==='Supplier'){
        const fp=JSON.stringify({id:party.sourceIds.Supplier,amount:amountVal,date:payDate,note});
        if(state.supplierPayIntent&&state.supplierPayIntent.fp!==fp){
          throw new Error('Previous Cash payment is unconfirmed. Retry unchanged before editing.');
        }
        if(!state.supplierPayIntent){
          const built=buildSupplierCashPayPayload({
            supplierId:party.sourceIds.Supplier,amount:amountVal,notes:note,date:payDate
          },crypto.randomUUID());
          state.supplierPayIntent={fp,body:built};
        }
        url='/api/owner/suppliers/'+encodeURIComponent(party.sourceIds.Supplier)+'/cash-pay';
        bodyObj=state.supplierPayIntent.body;
      }else{
        throw new Error('Payment endpoint is not available for this relationship.');
      }

      const res=await fetch(url,{
        method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json',Accept:'application/json'},
        body:JSON.stringify(bodyObj)
      });
      const json=await res.json().catch(()=>null);
      if(!res.ok||json?.success!==true){
        if(res.status<500)state.supplierPayIntent=null;
        throw new Error(json?.message||(res.status>=500
          ?'Could not confirm transaction. Retry unchanged or refresh before retrying.'
          :'Transaction rejected by Shop D1.'));
      }
      state.supplierPayIntent=null;
      closeReferenceModal(paymentModal);
      await loadDirectory({selectPartyId:party.partyId,keepRole:state.relationship});
    }catch(err){
      statusEl.dataset.tone='error';
      statusEl.textContent=err instanceof Error?err.message:'Transaction failed.';
    }finally{
      state.paymentSaving=false;
      updatePaymentPreview();
    }
  });

  for(const [modal,type] of [
    [paymentModal,'payment'],
    [previewModal,'preview'],
    [openingModal,'opening'],
    [financeModal,'finance'],
    [noteModal,'note'],
    [deleteModal,'delete']
  ]){
    modal.querySelectorAll('[data-close-'+type+']').forEach(button=>
      button.addEventListener('click',()=>closeReferenceModal(modal)));
    modal.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.preventDefault();closeReferenceModal(modal);}
      if(event.key!=='Tab')return;
      const focus=Array.from(modal.querySelectorAll(
        'button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled])'
      )).filter(el=>el.getClientRects().length);
      if(event.shiftKey&&document.activeElement===focus[0]){
        event.preventDefault();focus.at(-1)?.focus();
      }else if(!event.shiftKey&&document.activeElement===focus.at(-1)){
        event.preventDefault();focus[0]?.focus();
      }
    });
  }

  const isVisible=()=>!page.hidden;
  const updateUrl=()=>{
    const p=getSelected();
    const url=new URL(location.href);
    url.searchParams.delete('id');
    url.searchParams.delete('role');
    const hashParams=new URLSearchParams();
    if(p?.partyId){
      hashParams.set('party',p.partyId);
      if(state.relationship)hashParams.set('role',state.relationship);
    }
    const nextHash=hashParams.toString()?'#'+hashParams.toString():'';
    history.replaceState(history.state,'',url.pathname+url.search+nextHash);
  };
  const applyMode=()=>{
    const dark=document.documentElement.classList.contains('dark')||
      document.body.classList.contains('dark')||matchMedia('(prefers-color-scheme: dark)').matches;
    page.dataset.theme=dark?'dark':'light';
  };
  const setActiveTab=tab=>{
    state.tab=tab;
    detail.querySelectorAll('.hparty-tab').forEach(b=>{
      b.setAttribute('aria-selected',String(b.dataset.tab===tab));
      b.tabIndex=b.dataset.tab===tab?0:-1;
    });
    const area=detail.querySelector('#hparty-tab-content');
    if(area)renderTab(area);
    const bar=detail.querySelector('.hparty-tabs');
    const current=bar?.querySelector('[aria-selected="true"]');
    const underline=bar?.querySelector('.hparty-tab-underline');
    if(current&&underline) {
      underline.style.width=current.offsetWidth+'px';
      underline.style.transform='translateX('+current.offsetLeft+'px)';
    }
  };

  function isBillRow(role,kind){
    if(role==='Supplier')return kind==='Purchase'||kind==='Purchase Return';
    if(role==='Customer')return kind==='Sale'||kind==='Invoice'||kind==='Return';
    if(role==='Vendor')return kind==='Vendor Issue'||kind==='Vendor Return'||kind==='Vendor Return Received';
    if(role==='Payee')return true;
    return kind.includes('Loan')||kind.includes('Investment');
  }
  function isPaymentRow(role,kind){
    if(role==='Supplier')return kind==='Supplier Payment';
    if(role==='Customer')return kind==='Payment'||kind==='Advance Refund';
    if(role==='Vendor')return kind==='Vendor Pay'||kind==='Vendor Receipt';
    if(role==='Payee')return true;
    return kind.includes('Repayment')||kind.includes('Withdrawal')||kind.includes('Return');
  }

  function ledgerRowIconName(kind){
    const k=String(kind||'').toLowerCase();
    if(k==='note')return 'stickyNote';
    if(k.includes('opening'))return 'bookOpen';
    if(k.includes('return')||k.includes('refund'))return 'refreshCcw';
    if(k.includes('sale')||k.includes('invoice')||k.includes('purchase')||k.includes('issue'))return 'fileText';
    return 'handCoins';
  }

  function renderTab(area) {
    area.replaceChildren();
    const p=getSelected();
    if(!p)return;
    if(state.tab==='Notes'){
      const isUnified=state.mode==='unified'&&Boolean(p.partyId);
      const wrap=create('div','hparty-notes-panel');
      if(isUnified){
        const form=create('form','hparty-note-composer');
        form.id='hparty-note-composer';
        const input=create('input','hds-input');
        input.id='hparty-note-input';
        input.type='text';
        input.maxLength=500;
        input.autocomplete='off';
        input.placeholder='Write a note… e.g. Promised payment after Eid';
        input.setAttribute('aria-label','New party note');
        const addBtn=iconButton('messageSquare','Add note','hds-button hparty-action-main hparty-note-submit',16);
        addBtn.id='hparty-note-add-btn';
        addBtn.type='submit';
        const status=create('p','hparty-note-composer-status');
        status.id='hparty-note-status';
        status.setAttribute('role','status');
        form.append(input,addBtn);
        form.addEventListener('submit',async event=>{
          event.preventDefault();
          const text=input.value.trim();
          if(!text){status.dataset.tone='error';status.textContent='Enter note text first.';input.focus();return;}
          try{
            addBtn.disabled=true;status.dataset.tone='';status.textContent='Saving note…';
            await postPartyJson('/api/owner/parties/'+encodeURIComponent(p.partyId)+'/notes',{
              role:state.relationship||'',text
            },'Note save failed.');
            input.value='';
            status.textContent='';
            await loadDirectory({selectPartyId:p.partyId,keepRole:state.relationship});
            setActiveTab('Notes');
          }catch(err){
            status.dataset.tone='error';
            status.textContent=err instanceof Error?err.message:'Note save failed.';
          }finally{addBtn.disabled=false;}
        });
        wrap.append(form,status);
      }

      const list=create('ul','hparty-notes-list');
      list.id='hparty-notes-list';
      const activeNotes=Array.isArray(p.notesList)?p.notesList:[];
      for(const n of activeNotes){
        const li=create('li','hparty-note-card');
        li.dataset.noteId=n.noteId;
        const row=create('div','hparty-note-card-row');
        const body=create('p','hparty-note-card-text',n.text);
        row.append(body);
        if(isUnified){
          const actions=create('span','hparty-note-card-actions');
          const editBtn=iconButton('pencil','','hds-button hparty-icon-btn',15);
          editBtn.dataset.noteEdit=n.noteId;
          editBtn.setAttribute('aria-label','Edit note '+n.text);
          editBtn.title='Edit note · নোট বদলান';
          editBtn.addEventListener('click',()=>openNoteDialog('edit',n));
          const delBtn=iconButton('trash','','hds-button hparty-icon-btn hparty-icon-danger',15);
          delBtn.dataset.noteDelete=n.noteId;
          delBtn.setAttribute('aria-label','Delete note '+n.text);
          delBtn.title='Delete note · নোট মুছুন';
          delBtn.addEventListener('click',()=>openNoteDialog('delete',n));
          actions.append(editBtn,delBtn);
          row.append(actions);
        }
        const meta=create('small','hparty-note-card-meta',
          formatShortDate(n.date)+(n.roleScope?' · '+n.roleScope:'')+' · Saved in Shop D1');
        li.append(row,meta);
        list.append(li);
      }
      if(p.notes){
        const legacyCard=create('li','hparty-note-card hparty-note-card-profile');
        const row=create('div','hparty-note-card-row');
        row.append(create('p','hparty-note-card-text',p.notes));
        legacyCard.append(row,create('small','hparty-note-card-meta','Profile note · পার্টি প্রোফাইল নোট'));
        list.append(legacyCard);
      }
      if(!activeNotes.length&&!p.notes){
        list.append(create('li','hparty-message',isUnified?'No notes yet. Write a note above to save it in Shop D1.':'No notes saved for this Party yet.'));
      }
      wrap.append(list);
      area.append(wrap);
      return;
    }
    if(state.tab==='Attachments'){
      setContent(area,'Attachments are not connected to this Shop yet. No preview data is shown.');
      return;
    }
    if(state.mode!=='unified'&&(!state.relationship||state.relationship!=='Supplier'||!p.sourceIds.Supplier)){
      setContent(area,'This relationship ledger is not connected to the authenticated Shop service yet.');
      return;
    }
    if(state.ledgerError) {setContent(area,state.ledgerError);return;}
    if(state.loading && !state.ledger) {setContent(area,'Loading verified '+state.relationship+' ledger…');return;}
    if(!state.ledger) {setContent(area,'Select a relationship to load its actual D1 ledger.');return;}

    const ledger=state.ledger;
    const role=state.relationship;
    const typeOptions=['All transactions'];
    const seenKinds=new Set();
    for(const r of ledger.entries){
      if(!seenKinds.has(r.kind)){seenKinds.add(r.kind);typeOptions.push(r.kind);}
    }
    if(role==='Supplier'){
      for(const k of ['Purchases','Payments','Historical opening']){
        if(!typeOptions.includes(k))typeOptions.push(k);
      }
    }
    if(!typeOptions.includes(state.ledgerType))state.ledgerType='All transactions';

    const now=Date.now();
    const rangeDays=state.ledgerDate==='Last 30 days'?30:
      state.ledgerDate==='Last 90 days'?90:null;
    const query=state.ledgerQuery.trim().toLowerCase();
    const rows=ledger.entries.filter(row=>{
      const tabOk=state.tab==='Ledger'||
        (state.tab==='Bills'&&isBillRow(role,row.kind))||
        (state.tab==='Payments'&&isPaymentRow(role,row.kind));
      const typeOk=state.ledgerType==='All transactions'||
        (state.ledgerType==='Purchases'&&row.kind==='Purchase')||
        (state.ledgerType==='Payments'&&row.kind==='Supplier Payment')||
        (state.ledgerType==='Historical opening'&&row.kind==='Historical Opening')||
        row.kind===state.ledgerType;
      const qOk=!query||[row.reference,row.kind,row.date,row.notes,row.paymentMethod]
        .some(v=>String(v||'').toLowerCase().includes(query));
      const dateOk=!rangeDays||(Date.parse(row.date+'T00:00:00Z')>=now-rangeDays*86400000);
      return tabOk&&typeOk&&qOk&&dateOk;
    });

    const toolbar=create('div','hparty-ledger-toolbar');
    const qWrap=create('div','hparty-input-icon-wrap hparty-query-wrap');
    qWrap.innerHTML=partyIconSvg('search',15);
    const qInput=create('input','hds-input');
    qInput.id='hparty-ledger-query';qInput.type='search';qInput.autocomplete='off';
    qInput.placeholder='Search reference or note';qInput.setAttribute('aria-label','Search ledger references');
    qInput.value=state.ledgerQuery;
    qInput.addEventListener('input',()=>{
      const pos=qInput.selectionStart||0;
      state.ledgerQuery=qInput.value;state.ledgerPage=1;
      renderTab(area);
      const next=detail.querySelector('#hparty-ledger-query');
      next?.focus();next?.setSelectionRange(pos,pos);
    });
    qWrap.append(qInput);

    const dateWrap=create('div','hparty-input-icon-wrap hparty-date-wrap');
    dateWrap.innerHTML=partyIconSvg('calendar',15);
    const date=create('select','hds-select');date.id='hparty-ledger-date';
    date.dataset.touchSelectSkip='true';date.setAttribute('aria-label','Ledger date range');
    for(const value of ['All dates','Last 30 days','Last 90 days']){
      const o=create('option','',value);o.value=value;date.append(o);
    }
    date.value=state.ledgerDate;
    date.addEventListener('change',()=>{state.ledgerDate=date.value;state.ledgerPage=1;renderTab(area);});
    dateWrap.append(date);

    const type=create('select','hds-select');type.id='hparty-ledger-type';
    type.dataset.touchSelectSkip='true';type.setAttribute('aria-label','Ledger transaction type');
    for(const value of typeOptions){
      const o=create('option','',value);o.value=value;type.append(o);
    }
    type.value=state.ledgerType;
    type.addEventListener('change',()=>{state.ledgerType=type.value;state.ledgerPage=1;renderTab(area);});
    const reset=iconButton('rotateCcw','','hds-button hparty-toolbar-icon-btn',15);
    reset.setAttribute('aria-label','Reset ledger filters');
    reset.title='Reset ledger filters';
    reset.addEventListener('click',()=>{
      state.ledgerQuery='';state.ledgerDate='All dates';state.ledgerType='All transactions';
      state.ledgerPage=1;renderTab(area);
    });
    const size=create('select','hds-select');size.id='hparty-ledger-page-size';
    size.dataset.touchSelectSkip='true';size.setAttribute('aria-label','Ledger page size');
    for(const n of [25,50]){const o=create('option','',String(n));o.value=String(n);size.append(o);}
    size.value=String(state.ledgerPageSize);
    size.addEventListener('change',()=>{state.ledgerPageSize=Number(size.value);state.ledgerPage=1;renderTab(area);});
    const print=iconButton('printer','Print statement','hds-button',15);
    print.dataset.variant='outline';
    print.disabled=!ledger.complete;
    print.title=ledger.complete?'Print verified complete statement':'Full source history required before print';
    print.addEventListener('click',()=>window.print());
    toolbar.append(qWrap,dateWrap,type,reset,size,print);
    area.append(toolbar);

    if(!ledger.complete)area.append(create('p','hparty-warning',
      'Latest entries only. Full history and complete statement are not available for export/print.'));

    const sum=rows.reduce((total,row)=>({
      debit:total.debit+row.debitPaisa,credit:total.credit+row.creditPaisa
    }),{debit:0,credit:0});
    const summary=create('div','hparty-ledger-summary');
    const opening=ledger.openingBalancePaisa||0;
    summary.append(create('span','','Opening balance '+formatMoneyPaisa(opening)),
      create('span','','Period debit '+formatMoneyPaisa(sum.debit)),
      create('span','','Period credit '+formatMoneyPaisa(sum.credit)));
    area.append(summary);

    const totalPages=Math.max(1,Math.ceil(rows.length/state.ledgerPageSize));
    state.ledgerPage=Math.min(Math.max(1,state.ledgerPage),totalPages);
    const shown=rows.slice((state.ledgerPage-1)*state.ledgerPageSize,
      state.ledgerPage*state.ledgerPageSize);
    const wrapper=create('div','hparty-table-wrap');
    const table=create('table','hds-table hparty-table');
    table.innerHTML='<thead><tr><th>Date</th><th>Particulars</th><th data-numeric>Debit · ডেবিট</th><th data-numeric>Credit · ক্রেডিট</th><th data-numeric>Running</th><th>Actions</th></tr></thead>';
    const tbody=create('tbody');
    for(const row of shown){
      const tr=create('tr');
      const particulars=create('td','');
      particulars.dataset.label='Particulars';
      const kindWrap=create('span','hparty-ledger-kind-wrap');
      kindWrap.innerHTML=partyIconSvg(ledgerRowIconName(row.kind),14);
      const kind=create('span','hparty-ledger-kind',row.kind);
      kind.dataset.kind=row.kind;
      kindWrap.append(kind);
      const refText=row.kind==='Note'?(row.notes||row.reference):row.reference;
      particulars.append(kindWrap,create('strong','',refText));
      if(row.kind!=='Note'&&row.notes){
        particulars.append(create('small','hparty-ledger-subnote',row.notes));
      }
      const dateCell=create('td','',row.date);dateCell.dataset.label='Date';
      const debit=create('td','',row.debitPaisa?formatMoneyPaisa(row.debitPaisa):'—');
      debit.dataset.label='Debit';debit.dataset.numeric='';
      const credit=create('td','',row.creditPaisa?formatMoneyPaisa(row.creditPaisa):'—');
      credit.dataset.label='Credit';credit.dataset.numeric='';
      const running=create('td','',formatMoneyPaisa(row.balancePaisa));
      running.dataset.label='Running';running.dataset.numeric='';
      const actions=create('td','');actions.dataset.label='Actions';
      const menu=create('div','hparty-row-actions');
      const trigger=iconButton('moreVertical','','hds-button hparty-row-trigger',16);
      trigger.setAttribute('aria-label','Actions for '+row.reference);
      trigger.setAttribute('aria-expanded','false');
      const items=create('div','hparty-row-action-menu');items.hidden=true;
      const view=iconButton('eye','View','hds-button',14);
      view.addEventListener('click',()=>{items.hidden=true;trigger.setAttribute('aria-expanded','false');openSourcePreview(row);});
      items.append(view);
      for(const [ic,text] of [['pencil','Edit'],['printer','Print'],['trash','Delete / reverse']]){
        const button=iconButton(ic,text,'hds-button',14);button.disabled=true;
        button.title='This source action is not connected in the current Shop release';
        items.append(button);
      }
      trigger.addEventListener('click',()=>{
        items.hidden=!items.hidden;
        trigger.setAttribute('aria-expanded',String(!items.hidden));
        if(!items.hidden)view.focus();
      });
      menu.addEventListener('keydown',event=>{
        if(event.key==='Escape'){items.hidden=true;trigger.setAttribute('aria-expanded','false');trigger.focus();}
      });
      menu.append(trigger,items);actions.append(menu);
      tr.append(dateCell,particulars,debit,credit,running,actions);
      tbody.append(tr);
    }
    table.append(tbody);wrapper.append(table);area.append(wrapper);
    if(!rows.length)area.append(create('p','hparty-message','No verified source rows found · কোনো লেনদেন নেই'));

    const acc=p.gross?.[role];
    const closing=create('div','hparty-ledger-closing');
    let closingLabel='Settled · পরিশোধিত';
    if(role==='Payee'){
      closingLabel='৳0.00 (Payee identity only)';
    }else if(role==='Vendor'&&acc){
      closingLabel='Payable '+formatMoneyPaisa(acc.payablePaisa)+' · Receivable '+formatMoneyPaisa(acc.receivablePaisa);
    }else if(acc){
      if(acc.payablePaisa>0&&acc.receivablePaisa>0){
        closingLabel='Payable '+formatMoneyPaisa(acc.payablePaisa)+' · Receivable '+formatMoneyPaisa(acc.receivablePaisa);
      }else if(acc.payablePaisa>0){
        closingLabel=formatMoneyPaisa(acc.payablePaisa)+(role==='Customer'?' Customer Credit':' Payable');
      }else if(acc.receivablePaisa>0){
        closingLabel=formatMoneyPaisa(acc.receivablePaisa)+' Receivable';
      }else{
        closingLabel=formatMoneyPaisa(0)+(role==='Supplier'?' Payable':' Settled');
      }
    }
    closing.append(create('strong','','Closing balance'),create('strong','',closingLabel));
    area.append(closing);

    const pager=create('div','hparty-ledger-pager');
    pager.append(create('span','','Page '+state.ledgerPage+' of '+totalPages+' · '+rows.length+' dated transactions'));
    const prev=iconButton('chevronLeft','Previous','hds-button',15);prev.disabled=state.ledgerPage===1;
    prev.addEventListener('click',()=>{state.ledgerPage--;renderTab(area);});
    const next=document.createElement('button');
    next.type='button';next.className='hds-button';next.disabled=state.ledgerPage===totalPages;
    next.innerHTML='<span>Next</span>'+partyIconSvg('chevronRight',15);
    next.addEventListener('click',()=>{state.ledgerPage++;renderTab(area);});
    const buttons=create('div');buttons.append(prev,next);pager.append(buttons);
    area.append(pager);
  }

  function renderDetail() {
    const p=getSelected();
    state.ledger=null;state.ledgerError='';
    detail.replaceChildren();
    if(!p) {setContent(detail,state.error||'Choose a Party · পার্টি বাছাই করুন');return;}
    const isUnified=state.mode==='unified';
    const role=state.relationship||p.roles[0]||'Customer';
    const isCus=role==='Customer';
    const isSup=role==='Supplier';
    const isVendor=role==='Vendor';
    const isPayee=role==='Payee';
    const finSpecs=PARTY_FINANCE_ACTIONS[role]||null;

    const head=create('header','hparty-profile');
    const avatar=create('div','hparty-avatar',partyInitials(p.name));
    avatar.style.background=partyAvatarColor(p.name);
    avatar.style.color='#ffffff';
    avatar.setAttribute('aria-hidden','true');

    const info=create('div','hparty-profile-info');
    const titleRow=create('div','hparty-profile-title-row');
    titleRow.append(create('h2','',p.name));
    if(p.nameBn)titleRow.append(create('span','hparty-bn',p.nameBn));
    if(isUnified&&p.partyId){
      const editBtn=iconButton('pencil','Edit · সম্পাদনা','hds-button hparty-edit-btn',13);
      editBtn.id='hparty-edit-party';
      editBtn.addEventListener('click',()=>openPartyEditor('edit',p));
      titleRow.append(editBtn);
    }
    info.append(titleRow);

    const metaRow=create('div','hparty-profile-roles');
    p.roles.forEach(r=>{
      const b=create('span','hparty-badge',labelFor(r));
      b.dataset.role=r;
      if(p.sourceIds?.[r])b.title=r+' ID: '+p.sourceIds[r];
      metaRow.append(b);
    });
    const metaInline=create('span','hparty-meta');
    if(p.phone){
      const tel=document.createElement('a');
      tel.className='hparty-meta-link hparty-meta-phone-desktop';
      tel.href='tel:'+p.phone.replace(/[^+0-9]/g,'');
      tel.innerHTML=partyIconSvg('phone',13)+`<span>${escapeText(p.phone)}</span>`;
      metaInline.append(tel);
    }
    if(p.address){
      const loc=create('span','hparty-meta-item');
      loc.innerHTML=partyIconSvg('mapPin',13)+`<span>${escapeText(p.address)}</span>`;
      metaInline.append(loc);
    }
    if(!p.phone&&!p.address){
      metaInline.append(create('span','hparty-meta-item','No phone or address'));
    }
    metaRow.append(metaInline);
    info.append(metaRow);

    const finances=create('div','hparty-account-balance');
    const roleAccount=p.gross[role]||null;
    const roleCopy=ROLE_BALANCE_META[role]||ROLE_BALANCE_META.Customer;
    if(isPayee){
      const card=create('div','hparty-balance-card');
      card.dataset.kind='Receivable';
      card.dataset.tone='neutral';
      const copyWrap=create('div','hparty-balance-copy');
      copyWrap.append(
        create('small','hparty-balance-title',roleCopy.receivable[0]),
        create('small','hparty-balance-subtitle',roleCopy.receivable[1])
      );
      card.append(copyWrap,create('strong','',formatMoneyPaisa(0)));
      finances.append(card);
    }else if(roleAccount){
      const positions=[
        ['Receivable',roleAccount.receivablePaisa],
        ['Payable',roleAccount.payablePaisa]
      ].filter(([,value])=>value>0);
      if(!positions.length)positions.push([role==='Supplier'||role==='Lender'||role==='Owner'?'Payable':'Receivable',0]);
      for(const [kind,value] of positions) {
        const card=create('div','hparty-balance-card');
        card.dataset.kind=kind;
        const tone=value===0?'neutral':(kind==='Payable'||role==='Owner'?'payable':'receivable');
        card.dataset.tone=tone;
        const pair=kind==='Payable'?roleCopy.payable:roleCopy.receivable;
        const copyWrap=create('div','hparty-balance-copy');
        copyWrap.append(
          create('small','hparty-balance-title',pair[0]),
          create('small','hparty-balance-subtitle',pair[1])
        );
        if(kind==='Receivable'&&role==='Supplier'&&p.supplierOpening?.advancePaisa>0){
          copyWrap.append(create('small','hparty-balance-note',
            'Supplier advance '+formatMoneyPaisa(p.supplierOpening.advancePaisa)+' · সাপ্লায়ার অগ্রিম'));
        }
        card.append(copyWrap,create('strong','',formatMoneyPaisa(value)));
        finances.append(card);
      }
    }else{
      finances.append(create('span','hparty-message','Account amount not yet connected. No estimated balance.'));
    }

    const mobileQuick=create('div','hparty-mobile-quick');
    if(p.phone){
      const telBtn=document.createElement('a');
      telBtn.className='hds-button hparty-mobile-quick-btn';
      telBtn.href='tel:'+p.phone.replace(/[^+0-9]/g,'');
      telBtn.setAttribute('aria-label','Call '+p.phone);
      telBtn.innerHTML=partyIconSvg('phone',15)+`<span>${escapeText(p.phone)}</span>`;
      mobileQuick.append(telBtn);
    }
    const mobileChange=iconButton('change','Change party','hds-button hparty-mobile-quick-btn'+(p.phone?'':' hparty-span-2'),15);
    mobileChange.addEventListener('click',openPicker);
    mobileQuick.append(mobileChange);

    head.append(avatar,info,finances,mobileQuick);
    detail.append(head);

    const top=create('div','hparty-detail-actions hparty-action-bar');
    const actionGroup=create('div','hparty-primary-actions');
    const cusCreditPaisa=isCus?(roleAccount?.payablePaisa||0):0;

    // Role-specific primary & secondary actions matching hisabiq_ui screenshots
    if(isCus||isSup){
      const receive=iconButton(isSup?'banknote':'handCoins',isSup?'Make payment':'Receive payment','hds-button hparty-action-main',16);
      receive.id='hparty-action-receive';
      if(isUnified){
        receive.disabled=!((isCus&&p.sourceIds.Customer)||(isSup&&p.sourceIds.Supplier&&(roleAccount?.payablePaisa||0)>0));
        receive.title=receive.disabled
          ? (isSup?'No outstanding Supplier payable to pay':'Available for Customer or Supplier roles')
          : (isSup?'Record atomic Cash payment to Supplier':'Record atomic Customer payment (Cash or Bank)');
      }else{
        receive.disabled=!['Customer','Supplier'].includes(role);
        receive.title='Preview payment sources only; real posting is not connected';
      }
      receive.addEventListener('click',()=>openPaymentDialog('receive'));
      actionGroup.append(receive);

      const newInvoice=iconButton('filePlus',isSup?'New purchase':'New invoice','hds-button hparty-action-secondary',16);
      newInvoice.id='hparty-action-invoice';
      newInvoice.disabled=!isUnified||!(isCus||isSup);
      newInvoice.title=isUnified
        ? (isSup?'Open Purchases to record a new supplier purchase':'Open POS to create a new sales invoice')
        : 'Source-connected Party invoice creation is not enabled';
      newInvoice.addEventListener('click',()=>{
        if(typeof window.goToPage==='function')window.goToPage(isSup?'purchase':'posv2');
      });
      actionGroup.append(newInvoice);

      const refund=iconButton('handCoins','Refund credit','hds-button hparty-desktop-only-action',15);
      refund.id='hparty-action-refund';
      refund.disabled=!(isUnified&&isCus&&p.sourceIds.Customer&&cusCreditPaisa>0);
      refund.title=refund.disabled
        ? 'Customer credit refund requires positive Customer Credit'
        : 'Refund Customer advance credit atomically via Cash or Bank';
      refund.addEventListener('click',()=>openPaymentDialog('refund'));
      actionGroup.append(refund);
    }else if(finSpecs){
      const [first,second]=finSpecs;
      const primaryBtn=iconButton(first.icon,first.label,'hds-button hparty-action-main',16);
      primaryBtn.id='hparty-action-primary-fin';
      primaryBtn.disabled=!isUnified||!p.sourceIds[role];
      primaryBtn.title=first.title;
      primaryBtn.addEventListener('click',()=>openFinanceDialog(first));
      const secondaryBtn=iconButton(second.icon,second.label,'hds-button hparty-action-secondary',16);
      secondaryBtn.id='hparty-action-secondary-fin';
      secondaryBtn.disabled=!isUnified||!p.sourceIds[role];
      secondaryBtn.title=second.title;
      secondaryBtn.addEventListener('click',()=>openFinanceDialog(second));
      actionGroup.append(primaryBtn,secondaryBtn);
    }else if(isVendor){
      const payVendorBtn=iconButton('banknote','Pay Vendor','hds-button hparty-action-main',16);
      payVendorBtn.id='hparty-action-primary-fin';
      payVendorBtn.disabled=!isUnified||!p.sourceIds.Vendor;
      payVendorBtn.title='Record Vendor payment · ভেন্ডরকে টাকা দিন';
      payVendorBtn.addEventListener('click',()=>openFinanceDialog({
        kind:'vendor-pay',label:'Pay Vendor',icon:'banknote',title:'Pay Vendor · ভেন্ডরকে টাকা দিন'
      }));
      const rcvVendorBtn=iconButton('handCoins','Receive Money','hds-button hparty-action-secondary',16);
      rcvVendorBtn.id='hparty-action-secondary-fin';
      rcvVendorBtn.disabled=!isUnified||!p.sourceIds.Vendor;
      rcvVendorBtn.title='Receive money from Vendor · ভেন্ডরের কাছ থেকে টাকা নিন';
      rcvVendorBtn.addEventListener('click',()=>openFinanceDialog({
        kind:'vendor-receive',label:'Receive Money',icon:'handCoins',title:'Receive Money · ভেন্ডরের কাছ থেকে টাকা নিন'
      }));
      actionGroup.append(payVendorBtn,rcvVendorBtn);
    }else{
      const openBalBtn=iconButton('bookOpen','Opening balance','hds-button hparty-action-main',16);
      openBalBtn.id='hparty-action-opening';
      openBalBtn.disabled=!isUnified||!p.partyId;
      openBalBtn.title='View or set opening balance · শুরুর জের';
      openBalBtn.addEventListener('click',openOpeningDialog);
      actionGroup.append(openBalBtn);
    }

    const note=iconButton('messageSquare','Add note','hds-button hparty-desktop-only-action',15);
    note.id='hparty-action-note';
    note.disabled=!isUnified||!p.partyId;
    note.title=isUnified?'Add a persistent note on this Party':'Notes are not yet persisted in Shop D1';
    note.addEventListener('click',()=>{
      if(!isUnified||!p.partyId)return;
      setActiveTab('Notes');
      detail.querySelector('#hparty-note-input')?.focus();
    });
    actionGroup.append(note);

    const moreWrap=create('div','hparty-more-wrap'+(isPayee?' hparty-span-2-mobile':''));
    const more=iconButton('moreHorizontal','More','hds-button',16);
    more.id='hparty-more';more.setAttribute('aria-expanded','false');
    const moreMenu=create('div','hparty-more-menu');moreMenu.hidden=true;
    const hideLegacyNav=window.__ownerPartiesEnabled===true;
    const closeMore=()=>{moreMenu.hidden=true;more.setAttribute('aria-expanded','false');};

    if(isUnified&&p.partyId&&!isPayee){
      const obItem=iconButton('bookOpen','Opening balance','hds-button',15);
      obItem.id='hparty-more-opening';
      obItem.addEventListener('click',()=>{closeMore();openOpeningDialog();});
      moreMenu.append(obItem);
    }
    if(isUnified&&p.partyId){
      const noteItem=iconButton('stickyNote','Add note','hds-button',15);
      noteItem.id='hparty-more-note';
      noteItem.addEventListener('click',()=>{
        closeMore();setActiveTab('Notes');detail.querySelector('#hparty-note-input')?.focus();
      });
      moreMenu.append(noteItem);

      const editItem=iconButton('pencil','Edit party','hds-button',15);
      editItem.id='hparty-more-edit';
      editItem.addEventListener('click',()=>{closeMore();openPartyEditor('edit',p);});
      moreMenu.append(editItem);
    }
    if(isUnified&&isCus&&p.sourceIds.Customer&&cusCreditPaisa>0){
      const refItem=iconButton('handCoins','Refund credit','hds-button',15);
      refItem.addEventListener('click',()=>{closeMore();openPaymentDialog('refund');});
      moreMenu.append(refItem);
    }
    if(!hideLegacyNav&&p.sourceIds.Supplier){
      const jump=iconButton('building','Open original Supplier ledger','hds-button',15);
      jump.addEventListener('click',()=>{
        closeMore();
        if(typeof window.goToPage==='function')window.goToPage('suppliers');
      });
      moreMenu.append(jump);
    }
    if(!hideLegacyNav&&p.roles.includes('Customer')){
      const legacy=iconButton('building','Open original Customer module','hds-button',15);
      legacy.addEventListener('click',()=>{
        closeMore();
        if(typeof window.goToPage==='function')window.goToPage('customers');
      });
      moreMenu.append(legacy);
    }
    if(isUnified&&p.roles.includes('Vendor')){
      const vBtn=iconButton('building','Open Vendor workspace','hds-button',15);
      vBtn.addEventListener('click',()=>{
        closeMore();
        if(typeof window.goToPage==='function')window.goToPage('vendors');
      });
      moreMenu.append(vBtn);
    }
    if(isUnified&&p.roles.some(r=>['Owner','Lender','Borrower'].includes(r))){
      const fBtn=iconButton('landmark','Open Business Finance','hds-button',15);
      fBtn.addEventListener('click',()=>{
        closeMore();
        if(typeof window.goToPage==='function')window.goToPage('finance');
      });
      moreMenu.append(fBtn);
    }
    if(isUnified&&p.roles.includes('Payee')){
      const eBtn=iconButton('wallet','Open Expenses','hds-button',15);
      eBtn.addEventListener('click',()=>{
        closeMore();
        if(typeof window.goToPage==='function')window.goToPage('expense');
      });
      moreMenu.append(eBtn);
    }
    const csvBtn=iconButton('download','Export CSV statement','hds-button',15);
    csvBtn.id='hparty-export-csv';
    csvBtn.addEventListener('click',()=>{
      closeMore();
      if(state.ledger?.complete)saveStatementCsv(p,state.relationship,state.ledger);
    });
    moreMenu.append(csvBtn);
    const print=iconButton('printer','Print complete statement','hds-button',15);
    print.id='hparty-print-more';
    print.addEventListener('click',()=>{
      closeMore();
      if(state.ledger?.complete)window.print();
    });
    moreMenu.append(print);

    if(isUnified&&p.partyId){
      const delItem=iconButton('trash','Delete party','hds-button hparty-menu-danger',15);
      delItem.id='hparty-more-delete';
      delItem.addEventListener('click',()=>{closeMore();openDeletePartyDialog();});
      moreMenu.append(delItem);
    }

    more.addEventListener('click',()=>{
      csvBtn.disabled=!state.ledger?.complete;
      print.disabled=!state.ledger?.complete;
      moreMenu.hidden=!moreMenu.hidden;
      more.setAttribute('aria-expanded',String(!moreMenu.hidden));
    });
    moreWrap.addEventListener('keydown',event=>{
      if(event.key==='Escape'){closeMore();more.focus();}
    });
    moreWrap.append(more,moreMenu);
    actionGroup.append(moreWrap);
    top.append(actionGroup);

    if(p.roles.length>1){
      const label=create('label','hparty-role-choice','Relationship · সম্পর্ক');
      const select=create('select','hds-select');
      select.dataset.touchSelectSkip='true';
      select.setAttribute('aria-label','Selected Party relationship');
      for(const r of p.roles){const o=create('option','',labelFor(r));o.value=r;select.append(o);}
      select.value=state.relationship;
      select.addEventListener('change',()=>{
        state.relationship=select.value;state.tab='Ledger';updateUrl();renderDetail();void loadLedger();
      });
      label.append(select);top.append(label);
    }
    detail.append(top);

    const tabs=create('div','hparty-tabs');
    tabs.setAttribute('role','tablist');
    const billTabLabel=isCus?'Invoices':'Bills';
    const notesCount=(Array.isArray(p.notesList)?p.notesList.length:0)+(p.notes?1:0);
    for(const [key,label,initCount] of [
      ['Ledger','Ledger',0],
      ['Bills',billTabLabel,0],
      ['Payments','Payments',0],
      ['Notes','Notes',notesCount],
      ['Attachments','Attachments',0]
    ]){
      const b=asButton('','hparty-tab');b.setAttribute('role','tab');
      b.dataset.tab=key;b.setAttribute('aria-selected',String(state.tab===key));
      b.append(create('span','',label),create('small','hparty-tab-count',String(initCount)));
      b.addEventListener('click',()=>setActiveTab(key));
      b.addEventListener('keydown',event=>{
        const all=Array.from(tabs.querySelectorAll('[role="tab"]'));
        const index=all.indexOf(b);
        if(['ArrowRight','ArrowLeft','Home','End'].includes(event.key)){
          event.preventDefault();
          const next=event.key==='Home'?0:event.key==='End'?all.length-1:
            (index+(event.key==='ArrowRight'?1:-1)+all.length)%all.length;
          all[next].focus();setActiveTab(all[next].dataset.tab);
        }
      });
      tabs.append(b);
    }
    tabs.append(create('span','hparty-tab-underline'));
    detail.append(tabs,create('div','hparty-tab-content'));
    detail.lastChild.id='hparty-tab-content';
    setActiveTab(state.tab);
  }

  function renderDirectory() {
    const matches=filterPartyDirectory(state.items,state.query,state.roleFilter);
    pick('#hparty-count').textContent=matches.length+' parties · পার্টি · Balance by selected relationship';
    for(const el of [pick('#hparty-list'),pick('#hparty-picker-list')]){
      const focusId=el.querySelector('[aria-selected="true"]')?.dataset.id||null;
      el.replaceChildren();
      for(const p of matches) {
        const li=create('li');
        const button=asButton('','hparty-directory-row');
        button.dataset.id=p.id;
        button.setAttribute('role','option');
        button.setAttribute('aria-selected',String(state.selectionId===p.id));
        button.tabIndex=state.selectionId===p.id?0:-1;
        const initials=create('span','hparty-list-avatar',partyInitials(p.name));
        initials.style.background=partyAvatarColor(p.name);
        initials.style.color='#ffffff';
        initials.setAttribute('aria-hidden','true');
        const content=create('span','hparty-directory-copy');
        content.append(create('strong','',p.name));
        const sub=create('small','',p.roles.map(r=>BENGALI[r]).join(' · ')+(p.phone?' · '+p.phone:''));
        content.append(sub);
        const balances=create('span','hparty-directory-money');
        if(p.roles.length>1){
          balances.dataset.tone='multi';
          balances.append(create('strong','','Multiple ledgers'));
          balances.append(create('small','','Select relationship'));
        } else {
          const role=p.roles[0];
          const account=p.gross[role];
          if(role==='Payee'){
            balances.dataset.tone='neutral';
            balances.append(create('strong','','Payee'));
            balances.append(create('small','','Identity only'));
          }else if(account) {
            const owed=account.payablePaisa>0;
            balances.dataset.tone=owed?'payable':(account.receivablePaisa>0?'receivable':'settled');
            balances.append(create('strong','',formatMoneyPaisa(
              owed?account.payablePaisa:account.receivablePaisa)));
            balances.append(create('small','',owed?(role==='Customer'?'Credit · অগ্রিম':'Payable · দেনা'):
              account.receivablePaisa>0?'Receivable · পাওনা':'Settled'));
            if(owed&&account.receivablePaisa>0)
              balances.append(create('small','',
                'Receivable '+formatMoneyPaisa(account.receivablePaisa)+' · পাওনা'));
          }else{
            balances.dataset.tone='neutral';
            balances.append(create('small','','Balance unavailable'));
          }
        }
        button.append(initials,content,balances);
        button.addEventListener('click',()=>chooseParty(p.id));
        li.append(button);el.append(li);
      }
      if(!matches.length)el.append(create('li','hparty-no-results',state.error||'No matching parties · কোনো পার্টি নেই'));
      if(focusId){
        const same=Array.from(el.querySelectorAll('[role="option"]')).find(b=>b.dataset.id===focusId);
        if(same)same.tabIndex=0;
      }
    }
    for(const el of [pick('#hparty-filters'),pick('#hparty-picker-filters')]){
      el.replaceChildren();
      for(const role of ['All',...ROLES])el.append(makeRoleChip(role,state.roleFilter===role,()=>{
        state.roleFilter=role;renderDirectory();
      }));
    }
    search.value=state.query;pickerSearch.value=state.query;
    if(state.mode==='unified'&&state.summary){
      const strip=create('div','hparty-kpi-strip');
      const addKpi=(kind,label,val,first=false)=>{
        if(!first){
          const sep=create('span','hparty-sr-only',' · ');
          strip.append(sep);
        }
        const pill=create('span','hparty-kpi');
        pill.dataset.kind=kind;
        pill.append(create('span','hparty-kpi-label',label));
        if(val!==undefined)pill.append(create('strong','hparty-kpi-val',val));
        strip.append(pill);
      };
      addKpi('count','Parties ',String(state.items.length),true);
      addKpi('receivable','Gross Receivable ',formatMoneyPaisa(state.summary.totalReceivablePaisa));
      addKpi('payable','Gross Payable ',formatMoneyPaisa(state.summary.totalPayablePaisa));
      addKpi('note','Independent role ledgers');
      header.replaceChildren(strip);
    }else{
      header.textContent='Parties '+state.items.length+' · '+(state.mode==='supplier-source'?
        'Supplier source only; Customer/Owner/Loan totals unavailable':
        'Independent role balances; no cross-role offset');
    }
    const add=pick('#hparty-add-party');
    add.disabled=state.mode!=='supplier-source'&&state.mode!=='unified';
    add.title=state.mode==='unified'
      ?'Create a unified Party with one or more roles'
      :(state.mode==='supplier-source'
          ?'Create a clean-Shop Supplier with zero opening balance'
          :'Party writer is unavailable');
    banner.dataset.mode=state.error?'error':(state.mode==='unified'?'unified':'source');
    banner.textContent=state.error||(
      state.mode==='supplier-source'
        ? 'Supplier-only D1 source view. Multi-role Party linking and Customer ledgers are not connected. Existing Supplier controls remain available.'
        : 'Unified Party identities from authenticated Shop D1 · Gross role balances stay separate (no cross-role offset).');
  }

  function chooseParty(id,explicitRole=null) {
    const p=state.items.find(row=>row.id===id);
    if(!p)return;
    state.selectionId=id;
    state.relationship=(explicitRole&&p.roles.includes(explicitRole))
      ? explicitRole
      : (p.roles.includes(state.roleFilter)?state.roleFilter:p.roles[0]);
    state.tab='Ledger';
    state.ledgerQuery='';state.ledgerType='All transactions';state.ledgerDate='All dates';state.ledgerPage=1;
    renderDirectory();renderDetail();updateUrl();closePicker();void loadLedger();
  }

  function openPicker(){
    if(state.closeTimer)clearTimeout(state.closeTimer);
    state.opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    picker.hidden=false;
    requestAnimationFrame(()=>picker.dataset.open='true');
    pickerSearch.focus();
  }
  function closePicker(){
    if(picker.hidden)return;
    picker.dataset.open='false';
    clearTimeout(state.closeTimer);
    const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
    state.closeTimer=setTimeout(()=>{if(picker.dataset.open==='false')picker.hidden=true;},reduce?0:280);
    if(state.opener?.isConnected)state.opener.focus({preventScroll:true});
    state.opener=null;
  }

  async function requestJson(path,signal) {
    const res=await fetch(path,{method:'GET',credentials:'same-origin',
      cache:'no-store',headers:{Accept:'application/json'},signal});
    if(res.status===404)return {notFound:true};
    if(res.status===401||res.status===403)throw new Error('Shop session denied. Sign in again.');
    if(!res.ok)throw new Error('Verified Party source unavailable. No cached balances are shown.');
    return {body:await res.json()};
  }

  async function loadDirectory(opts=null){
    const selectSourceId=typeof opts==='string'?opts:(opts?.selectSourceId||null);
    const selectPartyId=typeof opts==='object'&&opts?opts.selectPartyId||null:null;
    const selectCustomerId=typeof opts==='object'&&opts?opts.selectCustomerId||null:null;
    const keepRole=typeof opts==='object'&&opts?opts.keepRole||null:null;

    state.request?.abort();
    const controller=new AbortController();
    state.request=controller;state.error='';
    banner.textContent='Loading verified Shop data · তথ্য আসছে…';
    try {
      const generic=await requestJson('/api/owner/parties',controller.signal);
      let data;
      if(generic.notFound) {
        const fallback=await requestJson('/api/owner/suppliers',controller.signal);
        if(fallback.notFound)throw new Error('Party data service is not connected for this Shop.');
        data=sourceSupplierParties(fallback.body);
        state.bankAccounts=[];
        state.summary=null;
        state.mode='supplier-source';
      }else {
        data=normalizePartyDirectory(generic.body);
        state.bankAccounts=Array.isArray(generic.body?.data?.bankAccounts)?generic.body.data.bankAccounts:[];
        state.summary=plainObject(generic.body?.data?.summary)?generic.body.data.summary:null;
        state.mode='unified';
      }
      if(state.request!==controller)return;
      state.items=data;
      const currentUrl=new URL(location.href);
      const hashParams=new URLSearchParams(String(currentUrl.hash||'').replace(/^#/,''));
      const wantedId=hashParams.get('party')||currentUrl.searchParams.get('id');
      const wantedRole=hashParams.get('role')||currentUrl.searchParams.get('role');
      const previous=data.find(p=>p.id===state.selectionId);
      const fromUrl=data.find(p=>p.partyId===wantedId);
      const byPartyId=selectPartyId?data.find(p=>p.partyId===selectPartyId):null;
      const bySupplierId=selectSourceId?data.find(p=>p.sourceIds.Supplier===selectSourceId):null;
      const byCustomerId=selectCustomerId?data.find(p=>p.sourceIds.Customer===selectCustomerId):null;
      if(selectSourceId){state.query='';state.roleFilter='Supplier';}
      if(selectCustomerId){state.query='';state.roleFilter='Customer';}
      const selected=byPartyId||bySupplierId||byCustomerId||fromUrl||previous||
        filterPartyDirectory(data,state.query,state.roleFilter)[0]||data[0]||null;
      state.selectionId=selected?.id||null;
      const prefRole=keepRole||(selectCustomerId?'Customer':(selectSourceId?'Supplier':wantedRole));
      state.relationship=(selected&&prefRole&&selected.roles.includes(prefRole))
        ? prefRole
        : (selected&&selected.roles.includes(state.roleFilter)?state.roleFilter:selected?.roles[0]||null);
      renderDirectory();renderDetail();
      if(selected)void loadLedger();
    }catch(error){
      if(controller.signal.aborted||state.request!==controller)return;
      state.items=[];state.bankAccounts=[];state.summary=null;state.selectionId=null;state.mode='';
      state.error=error instanceof Error?error.message:'Shop Party service unavailable';
      renderDirectory();renderDetail();
    }
  }

  async function loadLedger(){
    state.ledgerRequest?.abort();state.ledger=null;state.ledgerError='';
    const p=getSelected();
    if(!p||!state.relationship) {
      const area=detail.querySelector('#hparty-tab-content');
      if(area)renderTab(area);
      return;
    }
    if(state.mode!=='unified'&&(state.relationship!=='Supplier'||!p.sourceIds.Supplier)){
      const area=detail.querySelector('#hparty-tab-content');
      if(area)renderTab(area);
      return;
    }
    const controller=new AbortController();state.ledgerRequest=controller;
    state.loading=true;
    const area=detail.querySelector('#hparty-tab-content');
    if(area)renderTab(area);
    try{
      let ledger=null;
      if(state.mode==='unified'&&p.partyId){
        const rolePath='/api/owner/parties/'+encodeURIComponent(p.partyId)+'/ledger/'+encodeURIComponent(state.relationship);
        const res=await requestJson(rolePath,controller.signal);
        if(!res.notFound){
          ledger=normalizeRoleLedger(res.body,p.partyId,state.relationship);
        }
      }
      if(!ledger&&state.relationship==='Supplier'&&p.sourceIds.Supplier){
        const response=await requestJson('/api/owner/suppliers/'+encodeURIComponent(p.sourceIds.Supplier)+'/ledger',controller.signal);
        if(response.notFound)throw new Error('Supplier D1 ledger not connected for this Shop.');
        ledger=projectSupplierStatement(response.body,p.sourceIds.Supplier);
      }
      if(!ledger)throw new Error('This relationship ledger is not connected to the authenticated Shop service yet.');
      if(state.ledgerRequest!==controller)return;
      state.ledger=ledger;
    }catch(error){
      if(controller.signal.aborted||state.ledgerRequest!==controller)return;
      state.ledgerError=error instanceof Error?error.message:'Ledger unavailable';
    }finally{
      if(state.ledgerRequest===controller){
        state.loading=false;
        const bar=detail.querySelector('.hparty-tabs');
        if(bar&&state.ledger){
          const role=state.relationship;
          const entries=state.ledger.entries||[];
          const counts={
            Ledger:entries.length,
            Bills:entries.filter(r=>isBillRow(role,r.kind)).length,
            Payments:entries.filter(r=>isPaymentRow(role,r.kind)).length
          };
          bar.querySelectorAll('.hparty-tab').forEach(btn=>{
            const k=btn.dataset.tab;
            if(!Object.hasOwn(counts,k))return;
            let badge=btn.querySelector('.hparty-tab-count');
            if(!badge){
              badge=create('small','hparty-tab-count');
              btn.append(badge);
            }
            badge.textContent=String(counts[k]);
          });
          const cur=bar.querySelector('[aria-selected="true"]');
          const ul=bar.querySelector('.hparty-tab-underline');
          if(cur&&ul){ul.style.width=cur.offsetWidth+'px';ul.style.transform='translateX('+cur.offsetLeft+'px)';}
        }
        const target=detail.querySelector('#hparty-tab-content');if(target)renderTab(target);
      }
    }
  }

  function openPartyEditor(mode='create',party=null){
    if(supplierSaving)return;
    if(mode==='create'&&state.mode!=='supplier-source'&&state.mode!=='unified')return;
    if(mode==='edit'&&(state.mode!=='unified'||!party?.partyId))return;
    state.editorMode=mode;
    state.editingParty=mode==='edit'?party:null;
    clearTimeout(supplierCloseTimer);
    supplierOpener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    duplicateMatchesBox.hidden=true;
    duplicateMatchesBox.replaceChildren();

    const titleEl=pick('#hparty-supplier-title');
    const subEl=pick('#hparty-editor-subtitle');
    const saveEl=pick('#hparty-supplier-save');
    if(mode==='edit'){
      titleEl.textContent='Edit party · পার্টি সম্পাদনা';
      subEl.textContent='Update contact details or attach new roles on the same Party ID ('+party.partyId+'). Existing roles stay linked.';
      saveEl.textContent='Save changes';
      pick('#hparty-supplier-name').value=party.name||'';
      pick('#hparty-supplier-name-bn').value=party.nameBn||'';
      pick('#hparty-supplier-phone').value=party.phone||'';
      pick('#hparty-supplier-address').value=party.address||'';
      pick('#hparty-supplier-notes').value=party.notes||'';
      pick('#hparty-opening-amount').value='0';
      for(const box of roleInputs())box.checked=party.roles.includes(box.value);
    }else{
      titleEl.textContent='Add party · পার্টি তথ্য';
      subEl.textContent=state.mode==='unified'
        ?'Create a unified Party with any combination of roles on one immutable Party ID.'
        :'One person can be a customer, supplier or hold multiple roles. Only the verified Supplier writer is connected.';
      saveEl.textContent='Save party';
      if(!supplierIntent){
        supplierForm.reset();
        pick('#hparty-opening-amount').value='0';
        const defaultRole=state.roleFilter!=='All'?state.roleFilter:'Customer';
        for(const box of roleInputs())box.checked=box.value===defaultRole;
      }else if(state.mode==='supplier-source'){
        for(const box of roleInputs())box.checked=box.value==='Supplier';
      }
    }

    supplierModal.hidden=false;
    supplierStatus.textContent=supplierIntent&&mode==='create'
      ?'Previous save is unconfirmed. Retry unchanged to verify the same operation.':'';
    requestAnimationFrame(()=>supplierModal.dataset.open='true');
    syncAddRelationship();
    pick('#hparty-supplier-name').focus();
  }

  function closeSupplierModal(force=false){
    if((supplierSaving&&!force)||supplierModal.hidden)return;
    supplierModal.dataset.open='false';
    clearTimeout(supplierCloseTimer);
    supplierCloseTimer=setTimeout(()=>{
      if(supplierModal.dataset.open==='false')supplierModal.hidden=true;
    },matchMedia('(prefers-reduced-motion: reduce)').matches?0:90);
    if(supplierOpener?.isConnected)supplierOpener.focus({preventScroll:true});
    supplierOpener=null;
  }

  supplierForm.addEventListener('submit',async event=>{
    event.preventDefault();
    syncAddRelationship();
    if(supplierSaving||pick('#hparty-supplier-save').disabled||!supplierForm.reportValidity())return;

    const roles=roleInputs().filter(i=>i.checked).map(i=>i.value);
    if(state.mode==='unified'&&state.editorMode==='edit'&&state.editingParty){
      const targetParty=state.editingParty;
      try{
        const payload=buildUnifiedPartyUpdatePayload({
          displayName:pick('#hparty-supplier-name').value,
          nameBn:pick('#hparty-supplier-name-bn').value,
          phone:pick('#hparty-supplier-phone').value,
          address:pick('#hparty-supplier-address').value,
          notes:pick('#hparty-supplier-notes').value,
          fatherName:targetParty.fatherName||'',
          relationType:targetParty.relationType||'Father',
          roles
        },targetParty.roles);
        supplierSaving=true;syncAddRelationship();
        supplierStatus.textContent='Saving Party changes to authenticated Shop D1…';
        const response=await fetch('/api/owner/parties/'+encodeURIComponent(targetParty.partyId)+'/update',{
          method:'POST',credentials:'same-origin',cache:'no-store',
          headers:{'Content-Type':'application/json',Accept:'application/json'},
          body:JSON.stringify(payload)
        });
        const result=await response.json().catch(()=>null);
        if(!response.ok||result?.success!==true){
          throw new Error(result?.message||'Could not save Party updates.');
        }
        closeSupplierModal(true);
        const nextRole=payload.attachRoles[0]||state.relationship;
        await loadDirectory({selectPartyId:targetParty.partyId,keepRole:nextRole});
      }catch(error){
        supplierStatus.textContent=error instanceof Error?error.message:'Party update failed.';
      }finally{
        supplierSaving=false;syncAddRelationship();
      }
      return;
    }

    if(state.mode==='unified'){
      const fields={
        displayName:pick('#hparty-supplier-name').value,
        nameBn:pick('#hparty-supplier-name-bn').value,
        phone:pick('#hparty-supplier-phone').value,
        address:pick('#hparty-supplier-address').value,
        notes:pick('#hparty-supplier-notes').value,
        roles
      };
      try{
        const fingerprint=JSON.stringify(fields);
        if(supplierIntent&&supplierIntent.fingerprint!==fingerprint)
          throw new Error('Previous save is unconfirmed. Retry unchanged or reload before changing this Party.');
        if(!supplierIntent){
          const record=buildUnifiedPartyCreatePayload(fields,crypto.randomUUID());
          supplierIntent={fingerprint,body:JSON.stringify(record)};
        }
        supplierSaving=true;syncAddRelationship();
        supplierStatus.textContent='Saving Party to authenticated Shop D1…';
        const response=await fetch('/api/owner/parties',{
          method:'POST',credentials:'same-origin',cache:'no-store',
          headers:{'Content-Type':'application/json',Accept:'application/json'},
          body:supplierIntent.body
        });
        const result=await response.json().catch(()=>null);
        if(response.status===401||response.status===403){
          supplierIntent=null;
          throw new Error('Party save access denied or session expired. Check Owner permissions.');
        }
        if(!response.ok||result?.success!==true||typeof result?.data?.partyId!=='string'){
          if(response.status<500)supplierIntent=null;
          throw new Error(result?.message||'Could not confirm Party save. Retry unchanged to verify the same operation.');
        }
        const createdPartyId=result.data.partyId;
        supplierIntent=null;
        supplierForm.reset();
        syncAddRelationship();
        closeSupplierModal(true);
        state.query='';state.roleFilter='All';
        await loadDirectory({selectPartyId:createdPartyId,keepRole:roles[0]});
      }catch(error){
        supplierStatus.textContent=error instanceof Error?error.message:'Could not confirm Party save. Retry unchanged.';
      }finally{
        supplierSaving=false;syncAddRelationship();
      }
      return;
    }

    // Legacy source-only Supplier fallback when /api/owner/parties is 404
    if(state.mode!=='supplier-source'||relationship.value!=='Supplier')return;
    const fields={
      name:pick('#hparty-supplier-name').value,
      phone:pick('#hparty-supplier-phone').value,
      address:pick('#hparty-supplier-address').value,
      notes:pick('#hparty-supplier-notes').value
    };
    try{
      const fingerprint=JSON.stringify(fields);
      if(supplierIntent&&supplierIntent.fingerprint!==fingerprint)
        throw new Error('Previous save is unconfirmed. Retry unchanged or reload the Shop before changing this Supplier.');
      if(!supplierIntent){
        const record=sourceSupplierCreatePayload(fields,crypto.randomUUID());
        supplierIntent={fingerprint,body:JSON.stringify(record)};
      }
      supplierSaving=true;syncAddRelationship();
      supplierStatus.textContent='Saving Supplier to authenticated Shop D1…';
      const response=await fetch('/api/owner/suppliers',{
        method:'POST',credentials:'same-origin',cache:'no-store',
        headers:{'Content-Type':'application/json'},body:supplierIntent.body
      });
      const result=await response.json().catch(()=>null);
      if(response.status===401||response.status===403){
        supplierIntent=null;
        throw new Error('Supplier save access denied or session expired. Check Owner permissions.');
      }
      if(!response.ok){
        if(response.status<500){
          supplierIntent=null;
          throw new Error(result?.message||'Supplier input was rejected. Check the original record.');
        }
        throw new Error('Could not confirm Supplier save. Retry unchanged to verify the same operation.');
      }
      const id=result?.data?.id;
      if(result?.success!==true||typeof id!=='string'||!SUPPLIER_ID.test(id))
        throw new Error('Could not confirm Supplier save. Retry unchanged to verify the same operation.');
      supplierIntent=null;
      supplierForm.reset();
      syncAddRelationship();
      closeSupplierModal(true);
      await loadDirectory(id);
    }catch(error){
      supplierStatus.textContent=error instanceof Error?error.message:'Could not confirm Supplier save. Retry unchanged.';
    }finally{
      supplierSaving=false;syncAddRelationship();
    }
  });

  pick('#hparty-add-party').addEventListener('click',()=>openPartyEditor('create'));
  pick('#hparty-supplier-close').addEventListener('click',()=>closeSupplierModal());
  pick('#hparty-supplier-cancel').addEventListener('click',()=>closeSupplierModal());
  pick('.hparty-supplier-backdrop').addEventListener('click',()=>closeSupplierModal());
  supplierModal.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();closeSupplierModal();}
    if(event.key!=='Tab')return;
    const focusable=Array.from(supplierModal.querySelectorAll(
      'button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled])'
    )).filter(el=>el.getClientRects().length);
    if(!focusable.length)return;
    if(event.shiftKey&&document.activeElement===focusable[0]){
      event.preventDefault();focusable.at(-1).focus();
    }else if(!event.shiftKey&&document.activeElement===focusable.at(-1)){
      event.preventDefault();focusable[0].focus();
    }
  });

  const onSearch=event=>{
    state.query=event.target.value;
    search.value=state.query;pickerSearch.value=state.query;
    renderDirectory();
  };
  search.addEventListener('input',onSearch);pickerSearch.addEventListener('input',onSearch);
  for(const input of [search,pickerSearch])input.addEventListener('keydown',event=>{
    if(event.key==='ArrowDown'){
      const host=input===search?pick('#hparty-list'):pick('#hparty-picker-list');
      const first=host.querySelector('[role="option"]');if(first){event.preventDefault();first.focus();}
    }
  });
  for(const el of [pick('#hparty-list'),pick('#hparty-picker-list')])el.addEventListener('keydown',event=>{
    const items=Array.from(el.querySelectorAll('[role="option"]'));
    const index=items.indexOf(document.activeElement);
    if(index<0)return;
    if(event.key==='ArrowDown'||event.key==='ArrowUp'){
      event.preventDefault();
      const next=(index+(event.key==='ArrowDown'?1:-1)+items.length)%items.length;
      items[next].focus();items[next].scrollIntoView({block:'nearest'});
    }
  });
  pick('#hparty-refresh').addEventListener('click',()=>void loadDirectory());
  pick('#hparty-change').addEventListener('click',openPicker);
  pick('#hparty-picker-close').addEventListener('click',closePicker);
  pick('.hparty-picker-backdrop').addEventListener('click',closePicker);
  picker.addEventListener('keydown',event=>{
    if(event.key==='Escape'){event.preventDefault();closePicker();}
    if(event.key==='Tab'){
      const focusable=Array.from(picker.querySelectorAll('button:not([disabled]),input:not([disabled])'))
        .filter(el=>el.getClientRects().length);
      if(!focusable.length)return;
      if(event.shiftKey&&document.activeElement===focusable[0]){
        event.preventDefault();focusable[focusable.length-1].focus();
      }else if(!event.shiftKey&&document.activeElement===focusable[focusable.length-1]){
        event.preventDefault();focusable[0].focus();
      }
    }
  });

  const openPage=(opts=null)=>{
    applyMode();
    if(opts?.roleFilter&&['All',...ROLES].includes(opts.roleFilter)){
      state.roleFilter=opts.roleFilter;
    }
    document.querySelectorAll('.page').forEach(el=>el.hidden=el!==page);
    page.hidden=false;
    const title=document.getElementById('pageTitle');
    if(title)title.textContent='Parties & Ledger · পার্টি ও খাতা';
    const subnav=document.getElementById('subNav');
    if(subnav)subnav.hidden=true;
    document.querySelectorAll('#navList .nav-item, #h-shell-drawer-nav .nav-item').forEach(item=>{
      const active=item.dataset.page==='hisabiqParties';
      item.classList.toggle('active',active);
      if(active)item.setAttribute('aria-current','page');
      else item.removeAttribute('aria-current');
    });
    if(typeof window.closeMobileMore_==='function')window.closeMobileMore_();
    if(typeof window.collapseSidebarOverlay_==='function')window.collapseSidebarOverlay_();
    if(typeof window.currentPage==='string')window.currentPage='hisabiqParties';
    void loadDirectory(opts);
  };

  // Expose controlled hook and redirect legacy Customer/Supplier deep links when unified Parties is active
  window.openOwnerParties_=openPage;
  const legacyPageMap={
    customers:'Customer',customerLedger:'Customer',
    suppliers:'Supplier',supplierLedger:'Supplier'
  };
  if(typeof window.goToPage==='function'&&!window.__hisabiqPartiesGoToWrapped){
    window.__hisabiqPartiesGoToWrapped=true;
    const prevGoToPage=window.goToPage;
    window.goToPage=function(key){
      if(window.__ownerPartiesEnabled===true&&Object.hasOwn(legacyPageMap,key)){
        openPage({roleFilter:legacyPageMap[key],keepRole:legacyPageMap[key]});
        return;
      }
      return prevGoToPage.apply(this,arguments);
    };
  }
  if(typeof window.custOpenDetail_==='function'&&!window.__hisabiqPartiesCustWrapped){
    window.__hisabiqPartiesCustWrapped=true;
    const prevCustOpen=window.custOpenDetail_;
    window.custOpenDetail_=function(customerId){
      if(window.__ownerPartiesEnabled===true&&CUSTOMER_ID.test(String(customerId||''))){
        openPage({roleFilter:'Customer',selectCustomerId:String(customerId),keepRole:'Customer'});
        return;
      }
      return prevCustOpen.apply(this,arguments);
    };
  }
  if(typeof window.supOpenDetail_==='function'&&!window.__hisabiqPartiesSupWrapped){
    window.__hisabiqPartiesSupWrapped=true;
    const prevSupOpen=window.supOpenDetail_;
    window.supOpenDetail_=function(supplierId){
      if(window.__ownerPartiesEnabled===true&&SUPPLIER_ID.test(String(supplierId||''))){
        openPage({roleFilter:'Supplier',selectSourceId:String(supplierId),keepRole:'Supplier'});
        return;
      }
      return prevSupOpen.apply(this,arguments);
    };
  }

  const pruneLegacyPartyNav=()=>{
    if(window.__ownerPartiesEnabled!==true)return;
    for(const selector of [
      '#navList [data-nav-group="customers"]',
      '#navList [data-nav-group="suppliers"]',
      '#navList [data-page="customers"]',
      '#navList [data-page="suppliers"]',
      '#h-shell-drawer-nav [data-nav-group="customers"]',
      '#h-shell-drawer-nav [data-nav-group="suppliers"]',
      '#mobileMoreList [data-mobile-target="customers"]',
      '#mobileMoreList [data-mobile-target="suppliers"]',
      '#mobileMoreList [data-mobile-target="customerLedger"]',
      '#mobileMoreList [data-mobile-target="supplierLedger"]'
    ]){
      document.querySelectorAll(selector).forEach(el=>el.remove());
    }
  };

  const addNav=(host,mobile)=>{
    if(!host||!host.children.length||host.querySelector('[data-page="hisabiqParties"],[data-mobile-target="hisabiqParties"]'))return;
    const btn=asButton('','nav-item');
    if(mobile){
      btn.className='mobile-more-item';
      btn.dataset.mobileTarget='hisabiqParties';
      btn.append(create('span','mobile-more-item-icon','♧'));
      const text=create('span','mobile-more-item-copy');
      text.append(create('strong','','Parties & Ledger'),create('span','bn-hint','পার্টি ও খাতা'));
      btn.append(text);
    } else {
      btn.dataset.page='hisabiqParties';
      btn.append(create('span','nav-item-text','Parties & Ledger · পার্টি ও খাতা'));
    }
    btn.addEventListener('click',()=>openPage());
    host.append(btn);
  };
  const sidebar=document.getElementById('navList');
  const more=document.getElementById('mobileMoreList');
  const syncNav=()=>{pruneLegacyPartyNav();addNav(sidebar,false);addNav(more,true);};
  const sidebarObserver=new MutationObserver(syncNav);
  const mobileObserver=new MutationObserver(syncNav);
  if(sidebar)sidebarObserver.observe(sidebar,{childList:true});
  if(more)mobileObserver.observe(more,{childList:true});
  syncNav();

  const refresh=document.getElementById('refreshBtn');
  if(refresh)refresh.addEventListener('click',event=>{
    if(!isVisible())return;
    event.preventDefault();event.stopImmediatePropagation();void loadDirectory();
  },true);
  const darkQuery=matchMedia('(prefers-color-scheme: dark)');
  darkQuery.addEventListener?.('change',applyMode);
}
if(typeof document!=='undefined'){
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',mountOwnerParties,{once:true});
  else mountOwnerParties();
}

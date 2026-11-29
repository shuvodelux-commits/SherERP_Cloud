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
    return {
      id:'party:'+row.partyId,partyId:row.partyId,sourceOnly:false,sourceIds,
      name:textField(row.displayName,180),nameBn:textField(row.nameBn,180),
      phone:textField(row.phone,40),address:textField(row.address,250),
      notes:textField(row.notes,500),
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
        <button type="button" class="hds-button" id="hparty-refresh">Refresh<span class="hparty-btn-bn" lang="bn"> · নতুন করে দেখুন</span></button>
        <button type="button" class="hds-button hparty-btn-primary" id="hparty-add-party" disabled title="Loading Party service">+ Add Party</button>
        <button type="button" class="hds-button" id="hparty-change">Change Party</button>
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
  `;

  const pick=sel=>root.querySelector(sel);
  const state={
    items:[],bankAccounts:[],summary:null,
    selectionId:null,roleFilter:'All',query:'',relationship:null,
    tab:'Ledger',ledger:null,loading:false,error:'',ledgerError:'',
    mode:'',request:null,ledgerRequest:null,matchRequest:null,matchTimer:null,
    ledgerQuery:'',ledgerType:'All transactions',ledgerDate:'All dates',
    ledgerPageSize:25,ledgerPage:1,
    opener:null,closeTimer:null,
    editorMode:'create',editingParty:null,
    paymentMode:'receive',paymentSaving:false,supplierPayIntent:null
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

  for(const modal of [paymentModal,previewModal]){
    const type=modal===paymentModal?'payment':'preview';
    modal.querySelectorAll('[data-close-'+type+']').forEach(button=>
      button.addEventListener('click',()=>closeReferenceModal(modal)));
    modal.addEventListener('keydown',event=>{
      if(event.key==='Escape'){event.preventDefault();closeReferenceModal(modal);}
      if(event.key!=='Tab')return;
      const focus=Array.from(modal.querySelectorAll(
        'button:not([disabled]),input:not([disabled]),select:not([disabled])'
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

  function renderTab(area) {
    area.replaceChildren();
    const p=getSelected();
    if(!p)return;
    if(state.tab==='Notes'){
      if(p.notes){
        const box=create('div','hparty-notes-view');
        box.append(create('h3','','Party notes · নোট'),create('p','',p.notes));
        area.append(box);
      }else{
        setContent(area,'No notes saved for this Party yet. Use Edit Party to add notes.');
      }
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
    const date=create('select','hds-select');date.id='hparty-ledger-date';
    date.dataset.touchSelectSkip='true';date.setAttribute('aria-label','Ledger date range');
    for(const value of ['All dates','Last 30 days','Last 90 days']){
      const o=create('option','',value);o.value=value;date.append(o);
    }
    date.value=state.ledgerDate;
    date.addEventListener('change',()=>{state.ledgerDate=date.value;state.ledgerPage=1;renderTab(area);});
    const type=create('select','hds-select');type.id='hparty-ledger-type';
    type.dataset.touchSelectSkip='true';type.setAttribute('aria-label','Ledger transaction type');
    for(const value of typeOptions){
      const o=create('option','',value);o.value=value;type.append(o);
    }
    type.value=state.ledgerType;
    type.addEventListener('change',()=>{state.ledgerType=type.value;state.ledgerPage=1;renderTab(area);});
    const reset=asButton('↻','hds-button');reset.setAttribute('aria-label','Reset ledger filters');
    reset.addEventListener('click',()=>{
      state.ledgerQuery='';state.ledgerDate='All dates';state.ledgerType='All transactions';
      state.ledgerPage=1;renderTab(area);
    });
    const size=create('select','hds-select');size.id='hparty-ledger-page-size';
    size.dataset.touchSelectSkip='true';size.setAttribute('aria-label','Ledger page size');
    for(const n of [25,50]){const o=create('option','',String(n));o.value=String(n);size.append(o);}
    size.value=String(state.ledgerPageSize);
    size.addEventListener('change',()=>{state.ledgerPageSize=Number(size.value);state.ledgerPage=1;renderTab(area);});
    const print=asButton('▣ Print statement','hds-button');
    print.dataset.variant='outline';
    print.disabled=!ledger.complete;
    print.title=ledger.complete?'Print verified complete statement':'Full source history required before print';
    print.addEventListener('click',()=>window.print());
    toolbar.append(qInput,date,type,reset,size,print);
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
      const kind=create('span','hparty-ledger-kind',row.kind);
      kind.dataset.kind=row.kind;
      particulars.append(kind,create('strong','',row.reference));
      const dateCell=create('td','',row.date);dateCell.dataset.label='Date';
      const debit=create('td','',row.debitPaisa?formatMoneyPaisa(row.debitPaisa):'—');
      debit.dataset.label='Debit';debit.dataset.numeric='';
      const credit=create('td','',row.creditPaisa?formatMoneyPaisa(row.creditPaisa):'—');
      credit.dataset.label='Credit';credit.dataset.numeric='';
      const running=create('td','',formatMoneyPaisa(row.balancePaisa));
      running.dataset.label='Running';running.dataset.numeric='';
      const actions=create('td','');actions.dataset.label='Actions';
      const menu=create('div','hparty-row-actions');
      const trigger=asButton('⋮','hds-button hparty-row-trigger');
      trigger.setAttribute('aria-label','Actions for '+row.reference);
      trigger.setAttribute('aria-expanded','false');
      const items=create('div','hparty-row-action-menu');items.hidden=true;
      const view=asButton('◉ View','hds-button');
      view.addEventListener('click',()=>{items.hidden=true;trigger.setAttribute('aria-expanded','false');openSourcePreview(row);});
      items.append(view);
      for(const text of ['Edit','Print','Delete / reverse']){
        const button=asButton(text,'hds-button');button.disabled=true;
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
    const prev=asButton('Previous','hds-button');prev.disabled=state.ledgerPage===1;
    prev.addEventListener('click',()=>{state.ledgerPage--;renderTab(area);});
    const next=asButton('Next','hds-button');next.disabled=state.ledgerPage===totalPages;
    next.addEventListener('click',()=>{state.ledgerPage++;renderTab(area);});
    const buttons=create('div');buttons.append(prev,next);pager.append(buttons);
    area.append(pager);
  }

  function renderDetail() {
    const p=getSelected();
    state.ledger=null;state.ledgerError='';
    detail.replaceChildren();
    if(!p) {setContent(detail,state.error||'Choose a Party · পার্টি বাছাই করুন');return;}
    const head=create('header','hparty-profile');
    const avatar=create('div','hparty-avatar',p.name.slice(0,1).toUpperCase());
    avatar.setAttribute('aria-hidden','true');
    const info=create('div','hparty-profile-info');
    const titleRow=create('div','hparty-profile-title-row');
    titleRow.append(create('h2','',p.name));
    if(state.mode==='unified'&&p.partyId){
      const editBtn=asButton('Edit · সম্পাদনা','hds-button hparty-edit-btn');
      editBtn.id='hparty-edit-party';
      editBtn.addEventListener('click',()=>openPartyEditor('edit',p));
      titleRow.append(editBtn);
    }
    info.append(titleRow);
    if(p.nameBn)info.append(create('p','hparty-bn',p.nameBn));
    const sub=create('p','hparty-meta',([p.phone,p.address].filter(Boolean).join(' · '))||'No phone or address');
    info.append(sub);
    const badges=create('div','hparty-profile-roles');
    p.roles.forEach(role=>{
      const b=create('span','hparty-badge',labelFor(role));
      b.dataset.role=role;
      if(p.sourceIds?.[role])b.title=role+' ID: '+p.sourceIds[role];
      badges.append(b);
    });
    info.append(badges);

    const finances=create('div','hparty-account-balance');
    const roleAccount=p.gross[state.relationship]||null;
    if(state.relationship==='Payee'){
      finances.append(create('span','hparty-message','Payee is an identity, not an automatic debt.'));
    }else if(roleAccount){
      const positions=[
        ['Receivable',roleAccount.receivablePaisa],
        ['Payable',roleAccount.payablePaisa]
      ].filter(([,value])=>value>0);
      if(!positions.length)positions.push([state.relationship==='Supplier'||state.relationship==='Lender'||state.relationship==='Owner'?'Payable':'Receivable',0]);
      for(const [kind,value] of positions) {
        const card=create('div','hparty-balance-card');
        card.dataset.kind=kind;
        const subtitle=state.relationship==='Customer'&&kind==='Payable'
          ? 'Customer advance credit · ক্রেতার অগ্রিম'
          : (kind==='Receivable'?'They owe you · আপনার পাওনা':'You owe them · আপনার দেনা');
        card.append(create('small','',state.relationship+' '+kind.toLowerCase()),
          create('strong','',formatMoneyPaisa(value)),
          create('small','hparty-balance-subtitle',subtitle));
        if(kind==='Receivable'&&state.relationship==='Supplier'&&
           p.supplierOpening?.advancePaisa>0)
          card.append(create('small','hparty-balance-note',
            'Supplier advance '+formatMoneyPaisa(p.supplierOpening.advancePaisa)+
            ' · সাপ্লায়ার অগ্রিম'));
        finances.append(card);
      }
    }else{
      finances.append(create('span','hparty-message','Account amount not yet connected. No estimated balance.'));
    }
    head.append(avatar,info,finances);
    detail.append(head);

    const top=create('div','hparty-detail-actions hparty-action-bar');
    const actionGroup=create('div','hparty-primary-actions');
    const isUnified=state.mode==='unified';
    const isCus=state.relationship==='Customer';
    const isSup=state.relationship==='Supplier';
    const cusCreditPaisa=isCus?(roleAccount?.payablePaisa||0):0;

    const receive=asButton(isSup?'Pay supplier':'Receive payment','hds-button hparty-action-main');
    receive.id='hparty-action-receive';
    if(isUnified){
      receive.disabled=!((isCus&&p.sourceIds.Customer)||(isSup&&p.sourceIds.Supplier&&(roleAccount?.payablePaisa||0)>0));
      receive.title=receive.disabled
        ? (isSup?'No outstanding Supplier payable to pay':'Available for Customer or Supplier roles')
        : (isSup?'Record atomic Cash payment to Supplier':'Record atomic Customer payment (Cash or Bank)');
    }else{
      receive.disabled=!['Customer','Supplier'].includes(state.relationship);
      receive.title='Preview payment sources only; real posting is not connected';
    }
    receive.addEventListener('click',()=>openPaymentDialog('receive'));

    const refund=asButton('Refund credit','hds-button');
    refund.id='hparty-action-refund';
    refund.disabled=!(isUnified&&isCus&&p.sourceIds.Customer&&cusCreditPaisa>0);
    refund.title=refund.disabled
      ? 'Customer credit refund requires positive Customer Credit'
      : 'Refund Customer advance credit atomically via Cash or Bank';
    refund.addEventListener('click',()=>openPaymentDialog('refund'));

    const newInvoice=asButton(isSup?'▣ New purchase':'▣ New invoice','hds-button');
    newInvoice.id='hparty-action-invoice';
    newInvoice.disabled=!isUnified||!(isCus||isSup);
    newInvoice.title=isUnified
      ? (isSup?'Open Purchases to record a new supplier purchase':'Open POS to create a new sales invoice')
      : 'Source-connected Party invoice creation is not enabled';
    newInvoice.addEventListener('click',()=>{
      if(typeof window.goToPage==='function')window.goToPage(isSup?'purchase':'posv2');
    });

    const note=asButton('▢ Add note','hds-button');
    note.id='hparty-action-note';
    note.disabled=!isUnified||!p.partyId;
    note.title=isUnified?'Edit Party profile & notes':'Notes are not yet persisted in Shop D1';
    note.addEventListener('click',()=>{if(isUnified&&p.partyId)openPartyEditor('edit',p);});

    const moreWrap=create('div','hparty-more-wrap');
    const more=asButton('⋯ More','hds-button');
    more.id='hparty-more';more.setAttribute('aria-expanded','false');
    const moreMenu=create('div','hparty-more-menu');moreMenu.hidden=true;
    const hideLegacyNav=window.__ownerPartiesEnabled===true;
    if(!hideLegacyNav&&p.sourceIds.Supplier){
      const jump=asButton('Open original Supplier ledger','hds-button');
      jump.addEventListener('click',()=>{
        moreMenu.hidden=true;
        if(typeof window.goToPage==='function')window.goToPage('suppliers');
      });
      moreMenu.append(jump);
    }
    if(!hideLegacyNav&&p.roles.includes('Customer')){
      const legacy=asButton('Open original Customer module','hds-button');
      legacy.addEventListener('click',()=>{
        moreMenu.hidden=true;
        if(typeof window.goToPage==='function')window.goToPage('customers');
      });
      moreMenu.append(legacy);
    }
    if(isUnified&&p.roles.includes('Vendor')){
      const vBtn=asButton('Open Vendor workspace','hds-button');
      vBtn.addEventListener('click',()=>{
        moreMenu.hidden=true;
        if(typeof window.goToPage==='function')window.goToPage('vendors');
      });
      moreMenu.append(vBtn);
    }
    if(isUnified&&p.roles.some(r=>['Owner','Lender','Borrower'].includes(r))){
      const fBtn=asButton('Open Business Finance','hds-button');
      fBtn.addEventListener('click',()=>{
        moreMenu.hidden=true;
        if(typeof window.goToPage==='function')window.goToPage('finance');
      });
      moreMenu.append(fBtn);
    }
    if(isUnified&&p.roles.includes('Payee')){
      const eBtn=asButton('Open Expenses','hds-button');
      eBtn.addEventListener('click',()=>{
        moreMenu.hidden=true;
        if(typeof window.goToPage==='function')window.goToPage('expense');
      });
      moreMenu.append(eBtn);
    }
    const csvBtn=asButton('Export CSV statement','hds-button');
    csvBtn.id='hparty-export-csv';
    csvBtn.addEventListener('click',()=>{
      moreMenu.hidden=true;
      if(state.ledger?.complete)saveStatementCsv(p,state.relationship,state.ledger);
    });
    moreMenu.append(csvBtn);
    const print=asButton('Print complete statement','hds-button');
    print.id='hparty-print-more';
    print.addEventListener('click',()=>{
      moreMenu.hidden=true;
      if(state.ledger?.complete)window.print();
    });
    moreMenu.append(print);
    more.addEventListener('click',()=>{
      csvBtn.disabled=!state.ledger?.complete;
      print.disabled=!state.ledger?.complete;
      moreMenu.hidden=!moreMenu.hidden;
      more.setAttribute('aria-expanded',String(!moreMenu.hidden));
    });
    moreWrap.addEventListener('keydown',event=>{
      if(event.key==='Escape'){moreMenu.hidden=true;more.setAttribute('aria-expanded','false');more.focus();}
    });
    moreWrap.append(more,moreMenu);
    actionGroup.append(receive,refund,newInvoice,note,moreWrap);
    top.append(actionGroup);

    if(p.roles.length>1){
      const label=create('label','hparty-role-choice','Relationship · সম্পর্ক');
      const select=create('select','hds-select');
      select.dataset.touchSelectSkip='true';
      select.setAttribute('aria-label','Selected Party relationship');
      for(const role of p.roles){const o=create('option','',labelFor(role));o.value=role;select.append(o);}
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
    for(const [key,label] of [['Ledger','Ledger'],['Bills',billTabLabel],['Payments','Payments'],['Notes','Notes'],['Attachments','Attachments']]){
      const b=asButton(label,'hparty-tab');b.setAttribute('role','tab');
      b.dataset.tab=key;b.setAttribute('aria-selected',String(state.tab===key));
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
        const initials=create('span','hparty-list-avatar',p.name.slice(0,1).toUpperCase());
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

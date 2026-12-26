import type {Product} from '../types/erp.ts';
import {productUnitFactor} from './unitChain.ts';
import {unitQuantitiesBase,freezeUnitProfile,type FrozenUnitProfile} from './multiUnitTransactions.ts';
import {computeTileLine,type TileLineRequest,type TileLineSnapshot} from './tileMath.ts';

/** Parse the entire editable value. Invalid text never becomes a paid/discounted prefix. */
export function posMoney(value:string):number {
  if(!value.trim())return 0;
  if(!/^(?:\d+(?:\.\d{0,2})?|\.\d{1,2})$/.test(value.trim()))return NaN;
  const amount=Number(value);
  return Number.isFinite(amount)&&Number.isSafeInteger(Math.round(amount*100))?amount:NaN;
}
/** Unit prices may need four decimals; payment and invoice amounts remain in paisa. */
export function posUnitPrice(value:string):number {
  if(!/^(?:\d+(?:\.\d{0,4})?|\.\d{1,4})$/.test(value.trim()))return NaN;
  const amount=Number(value);
  return Number.isFinite(amount)&&amount>=0&&Number.isSafeInteger(Math.round(amount*10000))?amount:NaN;
}
type CheckoutDraft={
  lines:readonly {key?:string;product:Product;qty:string;secondaryQty:string;unit:string;price:string;
    unitQuantities?:Record<string,string>;historicalUnitSnapshot?:FrozenUnitProfile;
    tileRequest?:TileLineRequest;tileSnapshot?:TileLineSnapshot}[];
  discount:string;discountMode:'amount'|'percent';
  payments:readonly {id:string;method:string;account:string;amount:string}[];
  total:number;customerId?:string;availableCredit:number;
};
export type PosCheckoutIssue='quantity'|'price'|'discount'|'payment'|'account'|'credit';
export type PosEditTab='price'|'unit'|'serial';
export type PosCartProblem={
  issue:PosCheckoutIssue;
  lineKey?:string;
  productName?:string;
  tab:PosEditTab;
};

export function findFirstPosCheckoutProblem(draft:CheckoutDraft,accounts?:Record<string,readonly string[]>):PosCartProblem|null {
  if(!draft.lines.length)return {issue:'quantity',tab:'price'};
  for(const line of draft.lines){
    const decimal=(raw:string)=>/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(raw.trim()||'0')?Number(raw||0):NaN;
    const qty=decimal(line.qty),secondary=decimal(line.secondaryQty);
    if(line.product.tileSpec?.enabled){
      const rate=Number(line.price);
      const snap=line.tileSnapshot??(line.tileRequest?computeTileLine(line.product.tileSpec,line.tileRequest,Number.isFinite(rate)&&rate>=0?rate:undefined):null);
      if(!snap||!Number.isFinite(snap.pieces)||snap.pieces<=0){
        return {issue:'quantity',lineKey:line.key,productName:line.product.name,tab:'unit'};
      }
    }else if(line.unitQuantities) {
      try {
        if(unitQuantitiesBase(line.historicalUnitSnapshot??freezeUnitProfile(line.product),line.unitQuantities)<=0){
          return {issue:'quantity',lineKey:line.key,productName:line.product.name,tab:'unit'};
        }
      }catch{
        return {issue:'quantity',lineKey:line.key,productName:line.product.name,tab:'unit'};
      }
    }else{
      const factor=productUnitFactor(line.product,line.unit);
      if(!Number.isFinite(qty)||!Number.isFinite(secondary)||!Number.isFinite(factor)||factor<=0||qty*factor+secondary<=0||
        (factor===1&&secondary!==0)){
        return {issue:'quantity',lineKey:line.key,productName:line.product.name,tab:factor>1?'unit':'price'};
      }
    }
    if(!line.price.trim()||!Number.isFinite(posUnitPrice(line.price))){
      return {issue:'price',lineKey:line.key,productName:line.product.name,tab:'price'};
    }
  }
  const discount=posMoney(draft.discount);
  if(!Number.isFinite(discount)||(draft.discountMode==='percent'&&discount>100))return {issue:'discount',tab:'price'};
  let credit=0,other=0;
  const ids=new Set<string>();
  for(const row of draft.payments){
    const amount=posMoney(row.amount);
    if(!Number.isFinite(amount)||ids.has(row.id))return {issue:'payment',tab:'price'};
    ids.add(row.id);
    if(amount<=0)continue;
    if(!row.account.trim()||(accounts&&!accounts[row.method]?.includes(row.account)))return {issue:'account',tab:'price'};
    if(row.method==='Customer Credit')credit+=amount;else other+=amount;
  }
  if(credit>0&&(!draft.customerId||!Number.isFinite(draft.availableCredit)||
    Math.round(credit*100)>Math.round(draft.availableCredit*100)||Math.round(credit*100)>Math.round(Math.max(0,draft.total-other)*100))){
    return {issue:'credit',tab:'price'};
  }
  return null;
}

export function validatePosCheckout(draft:CheckoutDraft,accounts?:Record<string,readonly string[]>):PosCheckoutIssue|null {
  return findFirstPosCheckoutProblem(draft,accounts)?.issue??null;
}

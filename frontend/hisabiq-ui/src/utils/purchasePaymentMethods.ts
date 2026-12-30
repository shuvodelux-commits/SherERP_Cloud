import type {PaymentMethod} from '../types/erp';
export type PurchasePaymentMethod = Exclude<PaymentMethod, 'Customer Credit'>;
export type PurchasePaymentRow = {
  id: string;
  method: PurchasePaymentMethod;
  account: string;
  amount: string;
  bankAccountId?: string;
  depositAccountId?: string;
  bankName?: string;
  chequeNumber?: string;
  chequeDate?: string;
};

export const purchasePaymentAccounts: Record<PurchasePaymentMethod, string[]> = {
  Cash: ['Cash counter'],
  Bank: ['Dutch-Bangla Bank · 4582'],
  Card: ['Dutch-Bangla Bank · 4582'],
  bKash: ['bKash Business · 01711•••412'],
  Nagad: ['Nagad Merchant · 01819•••771'],
  'Mobile Banking': ['bKash Business · 01711•••412'],
  Cheque: ['Dutch-Bangla Bank · 4582'],
  'Supplier Advance': ['Supplier advance balance'],
};
export const methods: PurchasePaymentMethod[] = ['Cash', 'Bank', 'bKash', 'Nagad', 'Card'];
export const extendedMethods: PurchasePaymentMethod[] = ['Cash', 'Bank', 'bKash', 'Nagad', 'Card', 'Cheque', 'Supplier Advance'];

export function makePurchasePaymentRow(index = 0, method: PurchasePaymentMethod = 'Cash'): PurchasePaymentRow {
  return {
    id: 'purchase-pay-' + Date.now() + '-' + index + '-' + Math.random().toString(36).slice(2, 8),
    method,
    account: purchasePaymentAccounts[method][0] ?? '',
    amount: '',
    bankName: method === 'Cheque' ? 'Dutch-Bangla Bank' : undefined,
    chequeNumber: method === 'Cheque' ? '' : undefined,
    chequeDate: method === 'Cheque' ? '' : undefined,
  };
}



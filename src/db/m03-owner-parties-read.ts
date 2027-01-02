/**
 * M03 Owner unified Party directory, detail, and per-role ledger readers (M13-DB3 TypeScript).
 * Preserves ADR-007/ADR-008 strictly gross, independent role balances across all 7 roles
 * (Customer, Supplier, Vendor, Lender, Borrower, Payee, Owner) without cross-role netting.
 */
import type { D1DatabaseLike } from '../types/worker-env.js';
import { FINANCE_TRANSACTION_SPECS } from './m03-owner-expense-finance.ts';

export const PARTY_ROLES = Object.freeze([
  'Customer',
  'Supplier',
  'Vendor',
  'Lender',
  'Borrower',
  'Payee',
  'Owner',
] as const);

export type PartyRole = (typeof PARTY_ROLES)[number];

export interface PartyRoleBalance {
  readonly role: PartyRole;
  readonly receivablePaisa: number;
  readonly payablePaisa: number;
}

export interface OwnerPartyNoteEntry {
  readonly noteId: string;
  readonly roleScope: string;
  readonly text: string;
  readonly date: string;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
}

export interface OwnerSupplierOpeningSummary {
  readonly signedPaisa: number;
  readonly payablePaisa: number;
  readonly advancePaisa: number;
}

export interface OwnerPartyEntry {
  partyId: string;
  displayName: string;
  nameBn: string;
  phone: string;
  address: string;
  notes: string;
  photoDataUrl: string;
  notesList: OwnerPartyNoteEntry[];
  roles: PartyRole[];
  status: 'Active' | 'Inactive';
  sourceIds: Partial<Record<PartyRole, string>>;
  roleBalances: PartyRoleBalance[];
  fatherName?: string;
  relationType?: string;
  supplierOpening?: OwnerSupplierOpeningSummary;
}

export interface OwnerPartyDirectoryBankAccount {
  readonly id: string;
  readonly name: string;
  readonly bankName: string;
  readonly accountType: string;
}

export interface OwnerPartyRoleSummaryBucket {
  count: number;
  receivablePaisa: number;
  payablePaisa: number;
}

export interface OwnerPartiesDirectoryResult {
  readonly parties: OwnerPartyEntry[];
  readonly bankAccounts: OwnerPartyDirectoryBankAccount[];
  readonly summary: {
    readonly totalParties: number;
    readonly totalReceivablePaisa: number;
    readonly totalPayablePaisa: number;
    readonly byRole: Record<PartyRole, OwnerPartyRoleSummaryBucket>;
  };
}

export interface OwnerPartyRoleLedgerEntry {
  readonly entryId: string;
  readonly kind: string;
  readonly reference: string;
  readonly date: string;
  readonly debitPaisa: number;
  readonly creditPaisa: number;
  readonly discountPaisa?: number;
  readonly accountSide?: 'Receivable' | 'Payable';
  readonly paymentMethod: string;
  readonly notes: string;
  readonly balancePaisa: number;
  readonly settlementId?: string;
  readonly paymentId?: string;
  readonly expenseId?: string;
}

export interface OwnerPartyRoleLedgerResult {
  readonly partyId: string;
  readonly role: PartyRole;
  readonly sourceId: string;
  readonly openingBalancePaisa: number;
  readonly closingBalancePaisa: number;
  readonly receivablePaisa: number;
  readonly payablePaisa: number;
  readonly complete: boolean;
  readonly entries: OwnerPartyRoleLedgerEntry[];
}

interface TableExistsRow {
  readonly ok?: number;
}

interface SupplierDirDbRow {
  readonly partyId: string;
  readonly displayName: string;
  readonly phone?: string | null;
  readonly address?: string | null;
  readonly supplierId: string;
  readonly status?: string | null;
  readonly notes?: string | null;
  readonly currentDuePaisa: number;
  readonly supplierAdvancePaisa: number;
  readonly supplierSignedOpeningPaisa: number;
}

interface CustomerDirDbRow {
  readonly partyId: string;
  readonly displayName: string;
  readonly phone?: string | null;
  readonly address?: string | null;
  readonly customerId: string;
  readonly fatherName?: string | null;
  readonly relationType?: string | null;
  readonly notes?: string | null;
  readonly status?: string | null;
  readonly currentDuePaisa: number;
}

interface RoleLinkDbRow {
  readonly party_id: string;
  readonly role: string;
  readonly source_id: string;
  readonly display_name: string;
  readonly phone?: string | null;
  readonly address?: string | null;
  readonly status?: string | null;
}

interface VendorDirDbRow {
  readonly sequence: number;
  readonly vendor_id: string;
  readonly vendor_name: string;
  readonly phone?: string | null;
  readonly address?: string | null;
  readonly notes?: string | null;
  readonly payable_paisa?: number | null;
  readonly receivable_paisa?: number | null;
  readonly status?: string | null;
}

interface FinancePersonDbRow {
  readonly sequence: number;
  readonly person_id: string;
  readonly person_name: string;
  readonly roles_json?: string | null;
  readonly phone?: string | null;
  readonly description?: string | null;
  readonly status?: string | null;
}

interface FinanceTxAggDbRow {
  readonly person_id: string;
  readonly role_type: string;
  readonly tx_type: string;
  readonly total_paisa?: number | null;
}

interface PayeeDirDbRow {
  readonly sequence: number;
  readonly payee_id: string;
  readonly payee_name: string;
  readonly phone?: string | null;
  readonly description?: string | null;
  readonly status?: string | null;
}

interface PartyProfileDbRow {
  readonly party_id: string;
  readonly name_bn?: string | null;
  readonly notes?: string | null;
}

interface PartyPhotoDbRow {
  readonly party_id: string;
  readonly photo_data_url?: string | null;
}

interface PartyNoteDbRow {
  readonly note_id: string;
  readonly party_id?: string;
  readonly role_scope?: string | null;
  readonly note_text: string;
  readonly note_date: string;
  readonly created_at_ms?: number | null;
  readonly updated_at_ms?: number | null;
}

interface BankAccountDirDbRow {
  readonly account_id: string;
  readonly account_name: string;
  readonly bank_name?: string | null;
  readonly account_type?: string | null;
}

interface CustomerLedgerDbRow {
  readonly sequence: number;
  readonly entry_id: string;
  readonly entry_date: string;
  readonly entry_type: string;
  readonly debit_paisa?: number | null;
  readonly credit_paisa?: number | null;
  readonly discount_paisa?: number | null;
  readonly payment_method?: string | null;
  readonly bank_account_id?: string | null;
  readonly invoice_id?: string | null;
  readonly notes_text?: string | null;
  readonly created_at_ms?: number | null;
}

interface SupplierOpeningCheckpointRow {
  readonly operation_id: string;
  readonly signed_opening_paisa?: number | null;
  readonly as_of_date: string;
  readonly created_at_ms?: number | null;
}

interface MvpPurchaseReceiptRow {
  readonly sequence: number;
  readonly purchase_date?: string | null;
  readonly subtotal_paisa?: number | null;
  readonly created_at_ms?: number | null;
}

interface V2PurchaseDbRow {
  readonly purchase_id: string;
  readonly purchase_date?: string | null;
  readonly total_paisa?: number | null;
  readonly paid_paisa?: number | null;
  readonly payment_method?: string | null;
  readonly notes_text?: string | null;
  readonly created_at_ms?: number | null;
}

interface MvpSupplierPaymentRow {
  readonly sequence: number;
  readonly paid_date?: string | null;
  readonly paid_paisa?: number | null;
  readonly note_text?: string | null;
  readonly created_at_ms?: number | null;
}

interface V2SupplierPaymentRow {
  readonly payment_id: string;
  readonly paid_date?: string | null;
  readonly amount_paisa?: number | null;
  readonly discount_paisa?: number | null;
  readonly payment_method?: string | null;
  readonly notes_text?: string | null;
  readonly created_at_ms?: number | null;
}

interface PurchaseReturnRow {
  readonly return_id: string;
  readonly return_date: string;
  readonly total_paisa?: number | null;
  readonly refund_method?: string | null;
  readonly reason_text?: string | null;
  readonly created_at_ms?: number | null;
}

interface VendorLedgerDbRow {
  readonly sequence: number;
  readonly entry_id: string;
  readonly entry_date: string;
  readonly entry_type: string;
  readonly amount_paisa?: number | null;
  readonly payment_method?: string | null;
  readonly notes_text?: string | null;
}

interface FinanceTxLedgerRow {
  readonly sequence: number;
  readonly finance_id: string;
  readonly tx_date: string;
  readonly tx_type: string;
  readonly amount_paisa?: number | null;
  readonly payment_method?: string | null;
  readonly reference_text?: string | null;
  readonly notes_text?: string | null;
}

interface ExpensePayeeRow {
  readonly sequence: number;
  readonly expense_id: string;
  readonly expense_date: string;
  readonly category_name?: string | null;
  readonly amount_paisa?: number | null;
  readonly paid_paisa?: number | null;
  readonly due_paisa?: number | null;
  readonly payment_method?: string | null;
  readonly reference_text?: string | null;
  readonly notes_text?: string | null;
  readonly created_at_ms?: number | null;
}

interface ExpensePayeePaymentRow {
  readonly sequence: number;
  readonly payment_id: string;
  readonly settlement_id?: string | null;
  readonly expense_id: string;
  readonly payment_date: string;
  readonly method?: string | null;
  readonly amount_paisa?: number | null;
  readonly notes_text?: string | null;
  readonly created_at_ms?: number | null;
}

const PARTY_ROLE_SET = new Set<string>(PARTY_ROLES);
const PARTY_ID_RE = /^PTY-(?:CUS-)?[0-9]{6,}$/;
const SAFE_PARTY_PHOTO_RE = /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const FINANCE_SPECS = FINANCE_TRANSACTION_SPECS as Readonly<
  Record<string, { readonly balanceEffect: number }>
>;

async function hasTable(db: D1DatabaseLike, name: string): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`)
    .bind(name)
    .first<TableExistsRow>();
  return row?.ok === 1;
}

function padNum(prefix: string, num: number): string {
  return prefix + String(num).padStart(6, '0');
}

function dhakaTodayIso(ms: number = Date.now()): string {
  if (!Number.isSafeInteger(ms) || ms <= 0) {
    return new Date(Date.now() + 21_600_000).toISOString().slice(0, 10);
  }
  return new Date(ms + 21_600_000).toISOString().slice(0, 10);
}

function addOrMergeRole(
  entry: OwnerPartyEntry,
  role: PartyRole,
  sourceId: string | undefined,
  balance: { readonly receivablePaisa: number; readonly payablePaisa: number },
): void {
  if (!entry.roles.includes(role)) entry.roles.push(role);
  if (sourceId) entry.sourceIds[role] = sourceId;
  const idx = entry.roleBalances.findIndex((b) => b.role === role);
  if (idx >= 0) entry.roleBalances[idx] = { role, ...balance };
  else entry.roleBalances.push({ role, ...balance });
}

function sortEntryRoles(entry: OwnerPartyEntry): OwnerPartyEntry {
  entry.roles = PARTY_ROLES.filter((r) => entry.roles.includes(r));
  entry.roleBalances = entry.roles
    .map((r) => entry.roleBalances.find((b) => b.role === r))
    .filter((b): b is PartyRoleBalance => Boolean(b));
  return entry;
}

export async function readOwnerPartiesDirectory(
  db: D1DatabaseLike,
  { includeCustomers = false }: { readonly includeCustomers?: boolean } = {},
): Promise<OwnerPartiesDirectoryResult> {
  const [
    hasOpeningCheckpoints,
    hasLegacyOpening,
    hasProfiles,
    hasPartyPhotos,
    hasRoleLinks,
    hasCustomers,
    hasCusLedger,
    hasVendors,
    hasFinancePersons,
    hasFinanceTx,
    hasPayees,
    hasBankAccounts,
    hasPartyNotes,
    hasCustomerOpenings,
  ] = await Promise.all([
    hasTable(db, 'owner_supplier_opening_checkpoints'),
    hasTable(db, 'owner_supplier_historical_openings'),
    hasTable(db, 'owner_party_profiles'),
    hasTable(db, 'owner_party_profile_photos'),
    hasTable(db, 'owner_party_role_links'),
    includeCustomers ? hasTable(db, 'owner_customer_master') : false,
    includeCustomers ? hasTable(db, 'owner_customer_ledger') : false,
    hasTable(db, 'owner_vendors'),
    hasTable(db, 'owner_finance_persons'),
    hasTable(db, 'owner_finance_transactions'),
    hasTable(db, 'owner_expense_payees'),
    hasTable(db, 'owner_bank_accounts'),
    hasTable(db, 'owner_party_notes'),
    includeCustomers ? hasTable(db, 'owner_customer_openings') : false,
  ]);

  const openingJoin = hasOpeningCheckpoints
    ? `LEFT JOIN owner_supplier_opening_checkpoints oc ON oc.supplier_id=s.supplier_id`
    : hasLegacyOpening
      ? `LEFT JOIN owner_supplier_historical_openings o ON o.supplier_id=s.supplier_id`
      : '';
  const advanceCol = hasOpeningCheckpoints
    ? `CASE WHEN COALESCE(oc.signed_opening_paisa,0) < 0 THEN -oc.signed_opening_paisa ELSE 0 END`
    : hasLegacyOpening
      ? `COALESCE(o.supplier_advance_paisa,0)`
      : `0`;
  const signedOpenCol = hasOpeningCheckpoints ? `COALESCE(oc.signed_opening_paisa,0)` : `0`;

  const supRes = await db
    .prepare(`
    SELECT p.party_id AS partyId, p.display_name AS displayName,
           p.phone, p.address, s.supplier_id AS supplierId,
           s.status, s.notes, s.current_due_paisa AS currentDuePaisa,
           ${advanceCol} AS supplierAdvancePaisa,
           ${signedOpenCol} AS supplierSignedOpeningPaisa
    FROM owner_supplier_master s
    JOIN parties p ON p.party_id=s.party_id AND p.status='ACTIVE'
    JOIN party_roles r ON r.party_id=s.party_id AND r.role='Supplier' AND r.status='ACTIVE'
    ${openingJoin}
    ORDER BY s.supplier_id LIMIT 1001
  `)
    .all<SupplierDirDbRow>();
  if (supRes?.success !== true || !Array.isArray(supRes.results)) {
    throw new Error('Supplier party directory unavailable');
  }

  const byParty = new Map<string, OwnerPartyEntry>();
  const ensureParty = (
    partyId: string,
    seed: {
      readonly displayName?: string | null;
      readonly nameBn?: string | null;
      readonly phone?: string | null;
      readonly address?: string | null;
      readonly notes?: string | null;
      readonly status?: string | null;
    },
  ): OwnerPartyEntry => {
    let entry = byParty.get(partyId);
    if (!entry) {
      entry = {
        partyId,
        displayName: seed.displayName || '',
        nameBn: seed.nameBn || '',
        phone: seed.phone || '',
        address: seed.address || '',
        notes: seed.notes || '',
        photoDataUrl: '',
        notesList: [],
        roles: [],
        status: seed.status === 'Inactive' ? 'Inactive' : 'Active',
        sourceIds: {},
        roleBalances: [],
      };
      byParty.set(partyId, entry);
    } else {
      if (!entry.phone && seed.phone) entry.phone = seed.phone;
      if (!entry.address && seed.address) entry.address = seed.address;
      if (!entry.notes && seed.notes) entry.notes = seed.notes;
      if (seed.status === 'Active') entry.status = 'Active';
    }
    return entry;
  };

  for (const row of supRes.results) {
    const due = row.currentDuePaisa;
    const advance = row.supplierAdvancePaisa;
    if (!Number.isSafeInteger(due) || !Number.isSafeInteger(advance) || advance < 0) {
      throw new Error('Invalid Supplier balance');
    }
    const entry = ensureParty(row.partyId, row);
    addOrMergeRole(entry, 'Supplier', row.supplierId, {
      receivablePaisa: (due < 0 ? -due : 0) + advance,
      payablePaisa: due > 0 ? due : 0,
    });
    if (
      Number.isSafeInteger(row.supplierSignedOpeningPaisa) &&
      row.supplierSignedOpeningPaisa !== 0
    ) {
      entry.supplierOpening = {
        signedPaisa: row.supplierSignedOpeningPaisa,
        payablePaisa: Math.max(0, row.supplierSignedOpeningPaisa),
        advancePaisa: Math.max(0, -row.supplierSignedOpeningPaisa),
      };
    }
  }

  if (hasCustomers) {
    const cusOpenExpr = hasCustomerOpenings
      ? `COALESCE((SELECT o.signed_opening_paisa FROM owner_customer_openings o WHERE o.customer_id=c.customer_id), c.opening_paisa)`
      : `c.opening_paisa`;
    const dueExpr = hasCusLedger
      ? `(${cusOpenExpr}) + COALESCE((SELECT SUM(l.debit_paisa - l.credit_paisa) FROM owner_customer_ledger l WHERE l.customer_id=c.customer_id AND l.status='Active'), 0)`
      : `(${cusOpenExpr}) + c.current_due_paisa`;
    const cusRes = await db
      .prepare(`
      SELECT p.party_id AS partyId, p.display_name AS displayName,
             p.phone, p.address, c.customer_id AS customerId,
             c.father_name AS fatherName, c.relation_type AS relationType,
             c.notes, c.status, (${dueExpr}) AS currentDuePaisa
      FROM owner_customer_master c
      JOIN parties p ON p.party_id=c.party_id AND p.status='ACTIVE'
      JOIN party_roles r ON r.party_id=c.party_id AND r.role='Customer' AND r.status='ACTIVE'
      ORDER BY c.customer_id LIMIT 1001
    `)
      .all<CustomerDirDbRow>();
    if (cusRes?.success !== true || !Array.isArray(cusRes.results)) {
      throw new Error('Customer party directory unavailable');
    }

    for (const row of cusRes.results) {
      const due = row.currentDuePaisa;
      if (!Number.isSafeInteger(due)) throw new Error('Invalid Customer balance');
      const entry = ensureParty(row.partyId, row);
      if (row.fatherName) entry.fatherName = row.fatherName;
      if (row.relationType) entry.relationType = row.relationType;
      addOrMergeRole(entry, 'Customer', row.customerId, {
        receivablePaisa: due > 0 ? due : 0,
        payablePaisa: due < 0 ? -due : 0,
      });
    }
  }

  // Load explicit role links (Vendor / Finance / Payee -> existing party_id) + Bangla profiles.
  const linkPartyByRoleSource = new Map<string, RoleLinkDbRow>();
  const inactiveLinkedRoleSource = new Set<string>();
  if (hasRoleLinks) {
    const linkRes = await db
      .prepare(`
      SELECT l.party_id, l.role, l.source_id, p.display_name, p.phone, p.address, p.status
      FROM owner_party_role_links l
      JOIN parties p ON p.party_id=l.party_id
      LIMIT 5000
    `)
      .all<RoleLinkDbRow>();
    if (linkRes?.success === true && Array.isArray(linkRes.results)) {
      for (const l of linkRes.results) {
        if (l.status === 'INACTIVE') {
          inactiveLinkedRoleSource.add(l.role + ':' + l.source_id);
          continue;
        }
        linkPartyByRoleSource.set(l.role + ':' + l.source_id, l);
        ensureParty(l.party_id, {
          displayName: l.display_name,
          phone: l.phone || '',
          address: l.address || '',
          status: 'Active',
        });
      }
    }
  }

  // Vendors (independent gross Payable vs Receivable — never netted!)
  if (hasVendors) {
    const vRes = await db
      .prepare(`
      SELECT sequence, vendor_id, vendor_name, phone, address, notes,
             payable_paisa, receivable_paisa, status
      FROM owner_vendors ORDER BY sequence ASC LIMIT 1000
    `)
      .all<VendorDirDbRow>();
    if (vRes?.success === true && Array.isArray(vRes.results)) {
      for (const v of vRes.results) {
        if (inactiveLinkedRoleSource.has('Vendor:' + v.vendor_id)) continue;
        const linked = linkPartyByRoleSource.get('Vendor:' + v.vendor_id);
        const pid = linked ? linked.party_id : padNum('PTY-', 700000 + Number(v.sequence || 0));
        const entry = ensureParty(pid, {
          displayName: linked?.display_name || v.vendor_name,
          phone: linked?.phone || v.phone || '',
          address: linked?.address || v.address || '',
          notes: v.notes || '',
          status: v.status,
        });
        addOrMergeRole(entry, 'Vendor', v.vendor_id, {
          receivablePaisa: Number(v.receivable_paisa || 0),
          payablePaisa: Number(v.payable_paisa || 0),
        });
      }
    }
  }

  // Finance Persons (Owner, Lender, Borrower — strictly gross per role)
  if (hasFinancePersons) {
    const fpRes = await db
      .prepare(`
      SELECT sequence, person_id, person_name, roles_json, phone, description, status
      FROM owner_finance_persons ORDER BY sequence ASC LIMIT 1000
    `)
      .all<FinancePersonDbRow>();
    const txByPersonRole = new Map<string, number>();
    if (hasFinanceTx) {
      const txRes = await db
        .prepare(`
        SELECT person_id, role_type, tx_type, COALESCE(SUM(amount_paisa), 0) AS total_paisa
        FROM owner_finance_transactions
        WHERE status='Active'
        GROUP BY person_id, role_type, tx_type
      `)
        .all<FinanceTxAggDbRow>();
      if (txRes?.success === true && Array.isArray(txRes.results)) {
        for (const tx of txRes.results) {
          const spec = Object.hasOwn(FINANCE_SPECS, tx.tx_type) ? FINANCE_SPECS[tx.tx_type] : null;
          const delta = (spec ? spec.balanceEffect : 1) * Number(tx.total_paisa || 0);
          const key = tx.person_id + ':' + tx.role_type;
          txByPersonRole.set(key, (txByPersonRole.get(key) || 0) + delta);
        }
      }
    }
    if (fpRes?.success === true && Array.isArray(fpRes.results)) {
      for (const fp of fpRes.results) {
        let roles: ('Owner' | 'Lender' | 'Borrower')[] = [];
        try {
          const parsed: unknown = JSON.parse(fp.roles_json || '[]');
          if (Array.isArray(parsed)) {
            roles = parsed.filter(
              (r): r is 'Owner' | 'Lender' | 'Borrower' =>
                r === 'Owner' || r === 'Lender' || r === 'Borrower',
            );
          }
        } catch {
          roles = [];
        }
        if (!roles.length) continue;
        let linked: RoleLinkDbRow | undefined;
        let isInactiveLinked = false;
        for (const r of roles) {
          if (inactiveLinkedRoleSource.has(r + ':' + fp.person_id)) {
            isInactiveLinked = true;
            break;
          }
          linked = linkPartyByRoleSource.get(r + ':' + fp.person_id);
          if (linked) break;
        }
        if (isInactiveLinked) continue;
        const pid = linked ? linked.party_id : padNum('PTY-', 800000 + Number(fp.sequence || 0));
        const entry = ensureParty(pid, {
          displayName: linked?.display_name || fp.person_name,
          phone: linked?.phone || fp.phone || '',
          address: linked?.address || '',
          notes: fp.description || '',
          status: fp.status,
        });
        for (const r of roles) {
          const signed = txByPersonRole.get(fp.person_id + ':' + r) || 0;
          const balance =
            r === 'Borrower'
              ? { receivablePaisa: signed > 0 ? signed : 0, payablePaisa: signed < 0 ? -signed : 0 }
              : { receivablePaisa: signed < 0 ? -signed : 0, payablePaisa: signed > 0 ? signed : 0 };
          addOrMergeRole(entry, r, fp.person_id, balance);
        }
      }
    }
  }

  // Expense Payees (gross Payable from active 0045 Due Expenses linked to payee_id; ADR-007 non-netting)
  if (hasPayees) {
    const payeePayableById = new Map<string, number>();
    const hasExp = await hasTable(db, 'owner_expenses');
    const hasExpItems = hasExp && (await hasTable(db, 'owner_expense_items'));
    if (hasExpItems) {
      const itemDueRes = await db
        .prepare(`
        SELECT i.payee_id, COALESCE(SUM(i.due_paisa), 0) AS total_due
        FROM owner_expense_items i
        JOIN owner_expenses e ON e.expense_id = i.expense_id
        WHERE e.status = 'Active' AND i.status = 'Active' AND i.payee_id <> '' AND i.due_paisa > 0
        GROUP BY i.payee_id
      `)
        .all<{ readonly payee_id: string; readonly total_due?: number | null }>();
      for (const r of itemDueRes?.results || []) {
        payeePayableById.set(r.payee_id, (payeePayableById.get(r.payee_id) || 0) + Number(r.total_due || 0));
      }
      const hdrDueRes = await db
        .prepare(`
        SELECT e.payee_id, COALESCE(SUM(e.due_paisa), 0) AS total_due
        FROM owner_expenses e
        WHERE e.status = 'Active' AND e.payee_id <> '' AND e.due_paisa > 0
          AND NOT EXISTS(SELECT 1 FROM owner_expense_items i WHERE i.expense_id = e.expense_id AND i.status = 'Active')
        GROUP BY e.payee_id
      `)
        .all<{ readonly payee_id: string; readonly total_due?: number | null }>();
      for (const r of hdrDueRes?.results || []) {
        payeePayableById.set(r.payee_id, (payeePayableById.get(r.payee_id) || 0) + Number(r.total_due || 0));
      }
    }
    const payRes = await db
      .prepare(`
      SELECT sequence, payee_id, payee_name, phone, description, status
      FROM owner_expense_payees ORDER BY sequence ASC LIMIT 1000
    `)
      .all<PayeeDirDbRow>();
    if (payRes?.success === true && Array.isArray(payRes.results)) {
      for (const py of payRes.results) {
        if (inactiveLinkedRoleSource.has('Payee:' + py.payee_id)) continue;
        const linked = linkPartyByRoleSource.get('Payee:' + py.payee_id);
        const pid = linked ? linked.party_id : padNum('PTY-', 900000 + Number(py.sequence || 0));
        const entry = ensureParty(pid, {
          displayName: linked?.display_name || py.payee_name,
          phone: linked?.phone || py.phone || '',
          address: linked?.address || '',
          notes: py.description || '',
          status: py.status,
        });
        const payablePaisa = Math.max(0, payeePayableById.get(py.payee_id) || 0);
        addOrMergeRole(entry, 'Payee', py.payee_id, { receivablePaisa: 0, payablePaisa });
      }
    }
  }

  // Overlay Bangla name & notes from owner_party_profiles
  if (hasProfiles && byParty.size > 0) {
    const profRes = await db
      .prepare(`SELECT party_id, name_bn, notes FROM owner_party_profiles LIMIT 2000`)
      .all<PartyProfileDbRow>();
    if (profRes?.success === true && Array.isArray(profRes.results)) {
      for (const pr of profRes.results) {
        const entry = byParty.get(pr.party_id);
        if (!entry) continue;
        if (pr.name_bn) entry.nameBn = pr.name_bn;
        if (pr.notes) entry.notes = pr.notes;
      }
    }
  }

  // Overlay sanitized Party profile photos from owner_party_profile_photos (migration 0043)
  if (hasPartyPhotos && byParty.size > 0) {
    const photoRes = await db
      .prepare(`SELECT party_id, photo_data_url FROM owner_party_profile_photos LIMIT 2000`)
      .all<PartyPhotoDbRow>();
    if (photoRes?.success === true && Array.isArray(photoRes.results)) {
      for (const ph of photoRes.results) {
        const entry = byParty.get(ph.party_id);
        if (!entry || typeof ph.photo_data_url !== 'string') continue;
        if (SAFE_PARTY_PHOTO_RE.test(ph.photo_data_url)) {
          entry.photoDataUrl = ph.photo_data_url;
        }
      }
    }
  }

  // Overlay persistent Party Notes from owner_party_notes (migration 0028)
  if (hasPartyNotes && byParty.size > 0) {
    const notesRes = await db
      .prepare(`
      SELECT note_id, party_id, role_scope, note_text, note_date, created_at_ms, updated_at_ms
      FROM owner_party_notes
      WHERE is_deleted=0
      ORDER BY note_date DESC, sequence DESC LIMIT 2000
    `)
      .all<PartyNoteDbRow>();
    if (notesRes?.success === true && Array.isArray(notesRes.results)) {
      for (const n of notesRes.results) {
        const entry = n.party_id ? byParty.get(n.party_id) : undefined;
        if (!entry) continue;
        entry.notesList.push({
          noteId: n.note_id,
          roleScope: n.role_scope || '',
          text: n.note_text,
          date: n.note_date,
          createdAtMs: Number(n.created_at_ms || 0),
          updatedAtMs: Number(n.updated_at_ms || 0),
        });
      }
    }
  }

  // Active bank accounts for Parties payment & credit-refund dialogs
  let bankAccounts: OwnerPartyDirectoryBankAccount[] = [];
  if (hasBankAccounts) {
    const bRes = await db
      .prepare(`
      SELECT account_id, account_name, bank_name, account_type
      FROM owner_bank_accounts WHERE status='Active'
      ORDER BY sequence ASC LIMIT 200
    `)
      .all<BankAccountDirDbRow>();
    if (bRes?.success === true && Array.isArray(bRes.results)) {
      bankAccounts = bRes.results.map((b) => ({
        id: b.account_id,
        name: b.account_name,
        bankName: b.bank_name || '',
        accountType: b.account_type || 'Bank',
      }));
    }
  }

  const parties = Array.from(byParty.values()).map(sortEntryRoles);
  if (parties.length > 1000) throw new Error('Party directory limit exceeded');

  // Gross non-netting directory summary
  let totalReceivablePaisa = 0;
  let totalPayablePaisa = 0;
  const byRole = {} as Record<PartyRole, OwnerPartyRoleSummaryBucket>;
  for (const r of PARTY_ROLES) byRole[r] = { count: 0, receivablePaisa: 0, payablePaisa: 0 };
  for (const p of parties) {
    if (p.status === 'Inactive') continue;
    for (const b of p.roleBalances) {
      byRole[b.role].count += 1;
      byRole[b.role].receivablePaisa += b.receivablePaisa;
      byRole[b.role].payablePaisa += b.payablePaisa;
      totalReceivablePaisa += b.receivablePaisa;
      totalPayablePaisa += b.payablePaisa;
    }
  }

  return {
    parties,
    bankAccounts,
    summary: {
      totalParties: parties.length,
      totalReceivablePaisa,
      totalPayablePaisa,
      byRole,
    },
  };
}

export async function readOwnerPartyDetail(
  db: D1DatabaseLike | null | undefined,
  partyId: unknown,
): Promise<OwnerPartyEntry | null> {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId)) {
    throw new TypeError('Invalid Party ID');
  }
  if (!db || typeof db.prepare !== 'function') return null;
  const { parties } = await readOwnerPartiesDirectory(db, { includeCustomers: true });
  return parties.find((p) => p.partyId === partyId) || null;
}

export async function readOwnerPartyRoleLedger(
  db: D1DatabaseLike | null | undefined,
  partyId: unknown,
  role: unknown,
): Promise<OwnerPartyRoleLedgerResult | null> {
  const result = await readOwnerPartyRoleLedgerCore(db, partyId, role);
  if (!result || !db) return null;
  if (!(await hasTable(db, 'owner_party_notes'))) return result;
  const noteRows =
    (
      await db
        .prepare(`
    SELECT note_id, role_scope, note_text, note_date, created_at_ms
    FROM owner_party_notes
    WHERE party_id=? AND is_deleted=0 AND (role_scope='' OR role_scope=?)
    ORDER BY note_date DESC, sequence DESC LIMIT 200
  `)
        .bind(result.partyId, result.role)
        .all<PartyNoteDbRow>()
    )?.results || [];
  if (!noteRows.length) return result;
  // Entries are newest-first. Weave each note chronologically with the balance as of that date.
  const baseAsc = [...result.entries].reverse();
  const combined: {
    readonly item: OwnerPartyRoleLedgerEntry;
    readonly date: string;
    readonly order: number;
  }[] = baseAsc.map((e, i) => ({ item: e, date: e.date, order: i * 2 }));
  for (let i = 0; i < noteRows.length; i++) {
    const n = noteRows[noteRows.length - 1 - i];
    // Find latest balance on or before n.note_date
    let bal = result.openingBalancePaisa || 0;
    for (const e of baseAsc) {
      if (e.date <= n.note_date) bal = e.balancePaisa;
    }
    combined.push({
      date: n.note_date,
      order: baseAsc.length * 2 + i * 2 + 1,
      item: {
        entryId: n.note_id,
        kind: 'Note',
        reference: n.note_id,
        date: n.note_date,
        debitPaisa: 0,
        creditPaisa: 0,
        paymentMethod: '',
        notes: n.note_text,
        balancePaisa: bal,
      },
    });
  }
  combined.sort((a, b) => (a.date === b.date ? a.order - b.order : a.date.localeCompare(b.date)));
  return {
    ...result,
    entries: combined.map((x) => x.item).reverse(),
  };
}

async function readOwnerPartyRoleLedgerCore(
  db: D1DatabaseLike | null | undefined,
  partyId: unknown,
  role: unknown,
): Promise<OwnerPartyRoleLedgerResult | null> {
  if (typeof partyId !== 'string' || !PARTY_ID_RE.test(partyId)) {
    throw new TypeError('Invalid Party ID');
  }
  if (typeof role !== 'string' || !PARTY_ROLE_SET.has(role)) {
    throw new TypeError('Invalid Party role');
  }
  if (!db || typeof db.prepare !== 'function') return null;
  const typedRole = role as PartyRole;
  const party = await readOwnerPartyDetail(db, partyId);
  if (!party || !party.roles.includes(typedRole)) return null;
  const sourceId = party.sourceIds[typedRole] || '';
  const roleBal = party.roleBalances.find((b) => b.role === typedRole) || {
    receivablePaisa: 0,
    payablePaisa: 0,
  };

  if (typedRole === 'Customer') {
    const [hasLedger, hasCusOpen] = await Promise.all([
      hasTable(db, 'owner_customer_ledger'),
      hasTable(db, 'owner_customer_openings'),
    ]);
    const cusRow = await db
      .prepare(
        hasCusOpen
          ? `SELECT COALESCE(o.signed_opening_paisa, c.opening_paisa) AS opening_paisa
           FROM owner_customer_master c
           LEFT JOIN owner_customer_openings o ON o.customer_id=c.customer_id
           WHERE c.customer_id=? LIMIT 1`
          : `SELECT opening_paisa FROM owner_customer_master WHERE customer_id=? LIMIT 1`,
      )
      .bind(sourceId)
      .first<{ readonly opening_paisa?: number | null }>();
    const openingPaisa = Number(cusRow?.opening_paisa || 0);
    const [sumRow, rawRowsRes] = hasLedger
      ? await Promise.all([
          db
            .prepare(`
            SELECT COALESCE(SUM(debit_paisa - credit_paisa), 0) AS net_paisa
            FROM owner_customer_ledger
            WHERE customer_id=? AND status='Active'
          `)
            .bind(sourceId)
            .first<{ readonly net_paisa?: number | null }>(),
          db
            .prepare(`
            SELECT sequence, entry_id, entry_date, entry_type, debit_paisa, credit_paisa,
                   discount_paisa, payment_method, bank_account_id, invoice_id, notes_text, created_at_ms
            FROM owner_customer_ledger
            WHERE customer_id=? AND status='Active'
            ORDER BY entry_date DESC, sequence DESC LIMIT 501
          `)
            .bind(sourceId)
            .all<CustomerLedgerDbRow>(),
        ])
      : [null, null];
    const rawRows = rawRowsRes?.results || [];
    const complete = rawRows.length <= 500;
    const rows = rawRows.slice(0, 500);
    const closingPaisa = openingPaisa + Number(sumRow?.net_paisa || 0);
    let running = closingPaisa;
    const entries: OwnerPartyRoleLedgerEntry[] = rows.map((r) => {
      const debitPaisa = Number(r.debit_paisa || 0);
      const creditPaisa = Number(r.credit_paisa || 0);
      const balanceAfter = running;
      running -= debitPaisa - creditPaisa;
      return {
        entryId: r.entry_id,
        kind: r.entry_type,
        reference: r.invoice_id || r.entry_id,
        date: r.entry_date,
        debitPaisa,
        creditPaisa,
        discountPaisa: Number(r.discount_paisa || 0),
        paymentMethod: r.payment_method || '',
        notes: r.notes_text || '',
        balancePaisa: balanceAfter,
      };
    });
    return {
      partyId,
      role: typedRole,
      sourceId,
      openingBalancePaisa: openingPaisa,
      closingBalancePaisa: closingPaisa,
      receivablePaisa: roleBal.receivablePaisa,
      payablePaisa: roleBal.payablePaisa,
      complete,
      entries,
    };
  }

  if (typedRole === 'Supplier') {
    const [hasOpen, hasPur, hasPay, hasPRet, hasV2Pur, hasV2Pay] = await Promise.all([
      hasTable(db, 'owner_supplier_opening_checkpoints'),
      hasTable(db, 'owner_mvp_purchase_receipts'),
      hasTable(db, 'owner_mvp_supplier_cash_payment_receipts'),
      hasTable(db, 'owner_purchase_returns'),
      hasTable(db, 'owner_v2_purchases'),
      hasTable(db, 'owner_v2_supplier_payments'),
    ]);
    const events: {
      readonly entryId: string;
      readonly kind: string;
      readonly reference: string;
      readonly date: string;
      readonly debitPaisa: number;
      readonly creditPaisa: number;
      readonly paymentMethod: string;
      readonly notes: string;
      readonly sortMs: number;
    }[] = [];
    let openingBalancePaisa = 0;
    if (hasOpen) {
      const oc = await db
        .prepare(`
        SELECT operation_id, signed_opening_paisa, as_of_date, created_at_ms
        FROM owner_supplier_opening_checkpoints WHERE supplier_id=? LIMIT 1
      `)
        .bind(sourceId)
        .first<SupplierOpeningCheckpointRow>();
      const signedOpen = oc ? Number(oc.signed_opening_paisa || 0) : 0;
      if (oc && signedOpen !== 0) {
        openingBalancePaisa = signedOpen;
        events.push({
          entryId: oc.operation_id,
          kind: 'Historical Opening',
          reference: oc.operation_id,
          date: oc.as_of_date,
          debitPaisa: signedOpen > 0 ? signedOpen : 0,
          creditPaisa: signedOpen < 0 ? -signedOpen : 0,
          paymentMethod: '',
          notes: signedOpen < 0 ? 'Historical supplier advance' : 'Historical supplier opening',
          sortMs: 0,
        });
      }
    }
    if (hasPur) {
      const purs =
        (
          await db
            .prepare(`
        SELECT sequence, purchase_date, subtotal_paisa, created_at_ms
        FROM owner_mvp_purchase_receipts WHERE supplier_id=? ORDER BY sequence DESC LIMIT 501
      `)
            .bind(sourceId)
            .all<MvpPurchaseReceiptRow>()
        )?.results || [];
      for (const r of purs) {
        const ref = padNum('PUR-', r.sequence);
        events.push({
          entryId: ref,
          kind: 'Purchase',
          reference: ref,
          date: r.purchase_date || dhakaTodayIso(Number(r.created_at_ms || 0)),
          debitPaisa: Number(r.subtotal_paisa || 0),
          creditPaisa: 0,
          paymentMethod: 'Credit',
          notes: '',
          sortMs: Number(r.created_at_ms || 0),
        });
      }
    }
    if (hasV2Pur) {
      const v2Purs =
        (
          await db
            .prepare(`
        SELECT purchase_id, purchase_date, total_paisa, paid_paisa, payment_method, notes_text, created_at_ms
        FROM owner_v2_purchases
        WHERE supplier_id=? AND status='Posted'
        ORDER BY sequence DESC LIMIT 501
      `)
            .bind(sourceId)
            .all<V2PurchaseDbRow>()
        )?.results || [];
      for (const r of v2Purs) {
        events.push({
          entryId: r.purchase_id,
          kind: 'Purchase',
          reference: r.purchase_id,
          date: r.purchase_date || dhakaTodayIso(Number(r.created_at_ms || 0)),
          debitPaisa: Number(r.total_paisa || 0),
          creditPaisa: Number(r.paid_paisa || 0),
          paymentMethod: r.payment_method || 'Credit',
          notes: r.notes_text || '',
          sortMs: Number(r.created_at_ms || 0),
        });
      }
    }
    if (hasPay) {
      const pays =
        (
          await db
            .prepare(`
        SELECT sequence, paid_date, paid_paisa, note_text, created_at_ms
        FROM owner_mvp_supplier_cash_payment_receipts WHERE supplier_id=? ORDER BY sequence DESC LIMIT 501
      `)
            .bind(sourceId)
            .all<MvpSupplierPaymentRow>()
        )?.results || [];
      for (const r of pays) {
        const ref = padNum('SPY-', r.sequence);
        events.push({
          entryId: ref,
          kind: 'Supplier Payment',
          reference: ref,
          date: r.paid_date || dhakaTodayIso(Number(r.created_at_ms || 0)),
          debitPaisa: 0,
          creditPaisa: Number(r.paid_paisa || 0),
          paymentMethod: 'Cash',
          notes: r.note_text || '',
          sortMs: Number(r.created_at_ms || 0),
        });
      }
    }
    if (hasV2Pay) {
      const v2Pays =
        (
          await db
            .prepare(`
        SELECT payment_id, paid_date, amount_paisa, discount_paisa, payment_method, notes_text, created_at_ms
        FROM owner_v2_supplier_payments
        WHERE supplier_id=? AND status='Posted'
        ORDER BY sequence DESC LIMIT 501
      `)
            .bind(sourceId)
            .all<V2SupplierPaymentRow>()
        )?.results || [];
      for (const r of v2Pays) {
        events.push({
          entryId: r.payment_id,
          kind: 'Supplier Payment',
          reference: r.payment_id,
          date: r.paid_date || dhakaTodayIso(Number(r.created_at_ms || 0)),
          debitPaisa: 0,
          creditPaisa: Number(r.amount_paisa || 0) + Number(r.discount_paisa || 0),
          paymentMethod: r.payment_method || 'Cash',
          notes: r.notes_text || '',
          sortMs: Number(r.created_at_ms || 0),
        });
      }
    }
    if (hasPRet) {
      const rets =
        (
          await db
            .prepare(`
        SELECT return_id, return_date, total_paisa, refund_method, reason_text, created_at_ms
        FROM owner_purchase_returns
        WHERE supplier_id=? AND status='Active' AND refund_method='Supplier Credit'
        ORDER BY sequence DESC LIMIT 501
      `)
            .bind(sourceId)
            .all<PurchaseReturnRow>()
        )?.results || [];
      for (const r of rets) {
        events.push({
          entryId: r.return_id,
          kind: 'Purchase Return',
          reference: r.return_id,
          date: r.return_date,
          debitPaisa: 0,
          creditPaisa: Number(r.total_paisa || 0),
          paymentMethod: 'Supplier Credit',
          notes: r.reason_text || '',
          sortMs: Number(r.created_at_ms || 0),
        });
      }
    }
    events.sort((a, b) => (a.date === b.date ? a.sortMs - b.sortMs : a.date.localeCompare(b.date)));
    const complete = events.length <= 500;
    let running = 0;
    const allEntries: OwnerPartyRoleLedgerEntry[] = events
      .map((e) => {
        running += e.debitPaisa - e.creditPaisa;
        return {
          entryId: e.entryId,
          kind: e.kind,
          reference: e.reference,
          date: e.date,
          debitPaisa: e.debitPaisa,
          creditPaisa: e.creditPaisa,
          paymentMethod: e.paymentMethod,
          notes: e.notes,
          balancePaisa: running,
        };
      })
      .reverse();
    const entries = allEntries.slice(0, 500);
    return {
      partyId,
      role: typedRole,
      sourceId,
      openingBalancePaisa,
      closingBalancePaisa: running,
      receivablePaisa: roleBal.receivablePaisa,
      payablePaisa: roleBal.payablePaisa,
      complete,
      entries,
    };
  }

  if (typedRole === 'Vendor') {
    const hasVL = await hasTable(db, 'owner_vendor_ledger');
    const rawRows = hasVL
      ? (
          await db
            .prepare(`
          SELECT sequence, entry_id, entry_date, entry_type, amount_paisa,
                 payment_method, notes_text
          FROM owner_vendor_ledger
          WHERE vendor_id=? AND status='Active'
          ORDER BY entry_date DESC, sequence DESC LIMIT 501
        `)
            .bind(sourceId)
            .all<VendorLedgerDbRow>()
        )?.results || []
      : [];
    const complete = rawRows.length <= 500;
    const rows = rawRows.slice(0, 500);
    let curPayable = roleBal.payablePaisa;
    let curReceivable = roleBal.receivablePaisa;
    const entries: OwnerPartyRoleLedgerEntry[] = rows.map((r) => {
      const amt = Number(r.amount_paisa || 0);
      const isReceivableSide =
        r.entry_type === 'Vendor Issue' ||
        r.entry_type === 'Vendor Receipt' ||
        r.entry_type === 'Vendor Return Received';
      let balanceAfter: number;
      if (isReceivableSide) {
        balanceAfter = curReceivable;
        curReceivable =
          r.entry_type === 'Vendor Issue' ? curReceivable - amt : curReceivable + amt;
      } else {
        balanceAfter = curPayable;
        curPayable += amt;
      }
      return {
        entryId: r.entry_id,
        kind: r.entry_type,
        reference: r.entry_id,
        date: r.entry_date,
        debitPaisa: r.entry_type === 'Vendor Issue' ? amt : 0,
        creditPaisa: r.entry_type !== 'Vendor Issue' ? amt : 0,
        accountSide: isReceivableSide ? 'Receivable' : 'Payable',
        paymentMethod: r.payment_method || '',
        notes: r.notes_text || '',
        balancePaisa: balanceAfter,
      };
    });
    return {
      partyId,
      role: typedRole,
      sourceId,
      openingBalancePaisa: 0,
      closingBalancePaisa: roleBal.payablePaisa,
      receivablePaisa: roleBal.receivablePaisa,
      payablePaisa: roleBal.payablePaisa,
      complete,
      entries,
    };
  }

  if (typedRole === 'Owner' || typedRole === 'Lender' || typedRole === 'Borrower') {
    const hasFT = await hasTable(db, 'owner_finance_transactions');
    const [aggRes, rawRowsRes] = hasFT
      ? await Promise.all([
          db
            .prepare(`
            SELECT tx_type, COALESCE(SUM(amount_paisa), 0) AS total_paisa
            FROM owner_finance_transactions
            WHERE person_id=? AND role_type=? AND status='Active'
            GROUP BY tx_type
          `)
            .bind(sourceId, typedRole)
            .all<{ readonly tx_type: string; readonly total_paisa?: number | null }>(),
          db
            .prepare(`
            SELECT sequence, finance_id, tx_date, tx_type, amount_paisa,
                   payment_method, reference_text, notes_text
            FROM owner_finance_transactions
            WHERE person_id=? AND role_type=? AND status='Active'
            ORDER BY tx_date DESC, sequence DESC LIMIT 501
          `)
            .bind(sourceId, typedRole)
            .all<FinanceTxLedgerRow>(),
        ])
      : [null, null];
    let closingPaisa = 0;
    for (const a of aggRes?.results || []) {
      const spec = Object.hasOwn(FINANCE_SPECS, a.tx_type)
        ? FINANCE_SPECS[a.tx_type]
        : { balanceEffect: 1 };
      closingPaisa += spec.balanceEffect * Number(a.total_paisa || 0);
    }
    const rawRows = rawRowsRes?.results || [];
    const complete = rawRows.length <= 500;
    const rows = rawRows.slice(0, 500);
    let running = closingPaisa;
    const entries: OwnerPartyRoleLedgerEntry[] = rows.map((r) => {
      const amt = Number(r.amount_paisa || 0);
      const spec = Object.hasOwn(FINANCE_SPECS, r.tx_type)
        ? FINANCE_SPECS[r.tx_type]
        : { balanceEffect: 1 };
      const delta = spec.balanceEffect * amt;
      const balanceAfter = running;
      running -= delta;
      return {
        entryId: r.finance_id,
        kind: r.tx_type,
        reference: r.reference_text || r.finance_id,
        date: r.tx_date,
        debitPaisa: delta < 0 ? amt : 0,
        creditPaisa: delta > 0 ? amt : 0,
        paymentMethod: r.payment_method || '',
        notes: r.notes_text || '',
        balancePaisa: balanceAfter,
      };
    });
    return {
      partyId,
      role: typedRole,
      sourceId,
      openingBalancePaisa: 0,
      closingBalancePaisa: closingPaisa,
      receivablePaisa: roleBal.receivablePaisa,
      payablePaisa: roleBal.payablePaisa,
      complete,
      entries,
    };
  }

  // Payee (expense history + 0045 Due Expense & Pay Due settlement rows with running payable)
  const hasExp = await hasTable(db, 'owner_expenses');
  const hasExpItems = hasExp && (await hasTable(db, 'owner_expense_items'));
  const hasExpPayments = hasExp && (await hasTable(db, 'owner_expense_payments'));
  const rows = hasExp
    ? (
        await db
          .prepare(
            hasExpItems
              ? `
        SELECT e.sequence, e.expense_id, e.expense_date, e.category_name, e.amount_paisa,
               e.paid_paisa, e.due_paisa, e.payment_method, e.reference_text, e.notes_text, e.created_at_ms
        FROM owner_expenses e
        WHERE e.status='Active'
          AND (
            e.payee_id=?
            OR EXISTS(SELECT 1 FROM owner_expense_items i WHERE i.expense_id=e.expense_id AND i.payee_id=? AND i.status='Active')
          )
        ORDER BY e.expense_date ASC, e.sequence ASC LIMIT 500
      `
              : `
        SELECT sequence, expense_id, expense_date, category_name, amount_paisa,
               payment_method, reference_text, notes_text, created_at_ms
        FROM owner_expenses
        WHERE payee_id=? AND status='Active'
        ORDER BY expense_date ASC, sequence ASC LIMIT 500
      `,
          )
          .bind(...(hasExpItems ? [sourceId, sourceId] : [sourceId]))
          .all<ExpensePayeeRow>()
      )?.results || []
    : [];

  const expIds = rows.map((r) => r.expense_id).filter(Boolean);
  const dueSettlementPayments: ExpensePayeePaymentRow[] = [];
  const settledSumByExpense = new Map<string, number>();
  if (hasExpPayments && expIds.length > 0) {
    for (let i = 0; i < expIds.length; i += 90) {
      const chunk = expIds.slice(i, i + 90);
      const payRes = await db
        .prepare(
          `SELECT sequence, payment_id, settlement_id, expense_id, payment_date, method, amount_paisa, notes_text, created_at_ms
           FROM owner_expense_payments
           WHERE expense_id IN (${chunk.map(() => '?').join(',')})
             AND phase = 'DueSettlement'
             AND status = 'Active'
           ORDER BY payment_date ASC, sequence ASC`,
        )
        .bind(...chunk)
        .all<ExpensePayeePaymentRow>();
      for (const p of payRes?.results || []) {
        dueSettlementPayments.push(p);
        const amt = Number(p.amount_paisa || 0);
        settledSumByExpense.set(p.expense_id, (settledSumByExpense.get(p.expense_id) || 0) + amt);
      }
    }
  }

  interface PayeeLedgerEvent {
    readonly date: string;
    readonly sortMs: number;
    readonly sortTie: number;
    readonly entry: Omit<OwnerPartyRoleLedgerEntry, 'balancePaisa'>;
  }
  const payeeEvents: PayeeLedgerEvent[] = [];

  for (const r of rows) {
    const amt = Number(r.amount_paisa || 0);
    const dueNow = hasExpItems ? Number(r.due_paisa || 0) : 0;
    const settledLater = settledSumByExpense.get(r.expense_id) || 0;
    const paidAtCreate = hasExpItems ? Math.max(0, amt - dueNow - settledLater) : amt;
    const isDueVoucher = hasExpItems && (dueNow > 0 || settledLater > 0);
    payeeEvents.push({
      date: r.expense_date,
      sortMs: Number(r.created_at_ms || 0),
      sortTie: 0,
      entry: {
        entryId: r.expense_id,
        kind: isDueVoucher ? 'Due Expense' : (r.category_name || 'Expense'),
        reference: r.reference_text || r.expense_id,
        date: r.expense_date,
        debitPaisa: paidAtCreate,
        creditPaisa: amt,
        paymentMethod: r.payment_method || '',
        notes: r.notes_text || '',
        expenseId: r.expense_id,
      },
    });
  }

  for (const p of dueSettlementPayments) {
    const amt = Number(p.amount_paisa || 0);
    payeeEvents.push({
      date: p.payment_date,
      sortMs: Number(p.created_at_ms || 0),
      sortTie: 1,
      entry: {
        entryId: p.payment_id,
        kind: 'Pay Due',
        reference: p.settlement_id || p.payment_id,
        date: p.payment_date,
        debitPaisa: amt,
        creditPaisa: 0,
        paymentMethod: p.method || 'Cash',
        notes: p.notes_text || '',
        settlementId: p.settlement_id || undefined,
        paymentId: p.payment_id,
        expenseId: p.expense_id,
      },
    });
  }

  payeeEvents.sort((a, b) => {
    const d = a.date.localeCompare(b.date);
    if (d !== 0) return d;
    if (a.sortMs !== b.sortMs) return a.sortMs - b.sortMs;
    return a.sortTie - b.sortTie;
  });

  let runningPayable = 0;
  const entriesChrono: OwnerPartyRoleLedgerEntry[] = payeeEvents.map((ev) => {
    runningPayable += ev.entry.creditPaisa - ev.entry.debitPaisa;
    return {
      ...ev.entry,
      balancePaisa: runningPayable,
    };
  });
  const entries = entriesChrono.reverse().slice(0, 500);
  return {
    partyId,
    role: typedRole,
    sourceId,
    openingBalancePaisa: 0,
    closingBalancePaisa: roleBal.payablePaisa,
    receivablePaisa: 0,
    payablePaisa: roleBal.payablePaisa,
    complete: rows.length < 500,
    entries,
  };
}

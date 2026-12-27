# HisabIQ POS, Sales, Customer Account & Edit Rules — User Guide Reference

> **Purpose:** Authoritative business rules and step-by-step operational reference for **HisabIQ (SherERP Cloud)** Point of Sale (POS), Customer Account creation, Due/Partial/Paid invoices, Invoice Editing, Sales Returns, Void/Delete, and Staff Permissions. Structured for direct export to the customer-facing **User Guide PDF**.
>
> **Version:** 1.0 · **Date:** 2026-12-27 · **Baseline:** `main@e1e4d7de`

---

## Table of Contents

1. [Quick Reference — All 18 Business Rules](#1-quick-reference--all-18-business-rules)
2. [POS Cart & Billing Rules](#2-pos-cart--billing-rules)
3. [Customer Account Creation Rules (11-Trigger Matrix)](#3-customer-account-creation-rules-11-trigger-matrix)
4. [Paid, Partial, Due, Credit & Overpayment Workflows](#4-paid-partial-due-credit--overpayment-workflows)
5. [Cash Session Rules](#5-cash-session-rules)
6. [Edit Sale — Loading into POS & Atomic Re-Save](#6-edit-sale--loading-into-pos--atomic-re-save)
7. [Sales Returns, Void / Delete & Recycle Bin](#7-sales-returns-void--delete--recycle-bin)
8. [Staff Permissions (RBAC) & Audit Trail](#8-staff-permissions-rbac--audit-trail)
9. [Worked Accounting Examples](#9-worked-accounting-examples)
10. [Quick Troubleshooting & Cashier FAQ](#10-quick-troubleshooting--cashier-faq)

---

## 1. Quick Reference — All 18 Business Rules

| # | Area | Rule Summary |
|---|---|---|
| **1** | **Walk-in Paid Sale & Auto-Save Setting** | Fully paid walk-in sales require **no customer name or phone** and save under **Walk-in Customer** (never cluttering the Parties list). If name/phone are typed on the invoice, they save in invoice details and remain searchable by phone number. A toggle in **Settings → Sales** (*"Auto-save customers from all sales (Paid & Due)"*) lets shops automatically save every named buyer into Parties. |
| **2** | **Due / Partial Sale Auto-Create** | Any **Due** (`paid = 0`) or **Partial Paid** (`0 < paid < total`) sale with inline `Name + Phone` automatically creates a persisted **Customer** account in the same atomic transaction, links `customer_id`, and posts the due to their Party Ledger. |
| **3** | **Duplicate Phone Detection** | Typing a phone number that already belongs to an existing Party prompts a 1-click **"Link existing party"** confirmation. If that party currently has only `Supplier` or `Vendor` role, HisabIQ automatically adds the `Customer` role so receivables stay unified without duplicates. |
| **4** | **Minimum Required Fields for Due** | Existing Customer selected **OR** inline `Name + Phone`. Address and Guardian name remain optional unless explicitly enabled in Settings. |
| **5a** | **Using Customer Credit / Advance** | Existing customer advance/credit balance is **never auto-deducted silently**. Cashiers apply it explicitly by selecting the **Customer Credit** payment method (an inline badge displays available credit). |
| **5b** | **Over-Tendered Cash & Advance Toggle** | When cash tendered exceeds total payable, the excess defaults to **Change to return** (only net payable enters the Cash Drawer). For named customers, an optional toggle lets the cashier keep the excess as **Customer Advance** instead of returning change. |
| **6** | **Cash Session Requirement** | When **Require Cash Session** is ON in Settings, an open Cash Session is required **only when at least one payment row uses Cash**. 100% Due and 100% Bank/bKash/Nagad/Card sales still complete even when the cash drawer is closed. |
| **7** | **Edit Sale — Load into POS Cart** | Clicking **Edit** on a saved invoice reopens the exact historical snapshot in POS (`same invoice #`, line items, multi-unit/tile quantities, original sold prices, discounts, rounding, customer + inline details, original payment rows, and original `lotId`s). Historical prices are never overwritten unless the cashier edits a product, unit, or lot. |
| **8** | **Edit Sale — Atomic Stock & Lot Reconciliation** | Re-saving an edited sale runs in **one atomic transaction**: restore the invoice's original `owner_v2_sale_lot_draws` back to their exact original lots → re-allocate FIFO (honoring Mode 2 explicit `lotId`s) → write Stock History and Invoice Edit Log entries. |
| **9** | **Edit Sale — Payment & Excess Deltas** | Re-saving posts exact **net deltas** to Cash Book, Bank/MFS accounts, and Customer Receivable under the same `invoice_id`. If `newTotal < existingPaid`, the cashier can reduce the payment (refunding the difference) or keep the excess as **Customer Advance** (prompting Create/Link Customer if the invoice was Walk-in). |
| **10** | **Edit Sale — Closed Cash Session** | Editing after the original Cash Session is closed (or on a previous day) is **allowed**. Non-cash edits save directly. If the Cash amount changed, the cash delta posts into **today's open Cash Session** with a clear warning banner and audit reason — closed session reports are never silently rewritten. |
| **11a** | **Edit Sale — Active Sales Return Guard** | If the invoice has an active Sales Return, editing **already-returned line items is blocked** with a direct link to view/delete the Sales Return first (protecting exact return-to-lot pinning and refund math). Editing **non-returned lines** and **increasing quantities** (`newQty >= alreadyReturnedQty`, locking the returned portion's price and lot) remains allowed. |
| **11b** | **Edit Sale — Follow-Up Due Payments** | Editing remains allowed even after the customer has made later due collections. The unified Party Ledger recalculates automatically; if the revised total drops below total collected, the excess becomes **Customer Advance / Credit**. |
| **12** | **Edit Sale — Switching Customer** | Allowed. Atomically removes the old invoice's receivable/credit impact from **Customer A** and posts the updated invoice to **Customer B**, logged as `Old Customer → New Customer` in the audit trail. Switching a Walk-in invoice into due/advance opens the Create/Link Customer dialog. |
| **13** | **Out-of-Stock / Shortage Handling** | POS never silently sells negative stock without awareness. When `qty > available`, an inline **Stock Shortage** resolver offers: **Cap to own stock**, **Allow Negative / Oversold Stock** (when enabled in Settings), or **Vendor / Consignment Sourcing**. |
| **14** | **Adding the Same Product Twice** | Merges into the existing cart row (`qty + 1`) in `master_price` and `latest_lot_price` modes (and for Tiles). In **`per_lot_price` (Mode 2)**, merges only when targeting the same `lotId`; otherwise keeps/splits separate rows per lot so each lot preserves its selling price. |
| **15** | **Auto-Draft Recovery & Server Drafts** | Active POS cart changes auto-save locally (scoped per shop + user) so accidental browser refresh/crash restores the cart with a 1-click **Discard** option. Clicking **Draft** saves a server-side D1 draft that never deducts stock until completed. |
| **16** | **Permission-Gated Delete / Void** | Permitted users (`sales.delete` / Owner) can delete/void any sale. Atomically restores exact `owner_v2_sale_lot_draws`, reverses Cash/Bank/Customer Ledger entries (booking closed-session cash refunds into today's open session), and moves the invoice to **Recycle Bin** with full audit log. Active Sales Returns must be deleted first via a direct link. |
| **17** | **Warranty & Serial Items** | On a paid walk-in sale, Customer remains optional at checkout (serial and warranty terms still snapshot on the invoice). Creating/linking a Customer account (`Name + Phone`) is required only if a **Warranty Claim** is opened later. |
| **18** | **Staff RBAC & Audit Reasons** | Owners have full unrestricted CRUD (reason optional on same-day edits, prompted on closed-session/backdated edits). Staff permissions (`sales.edit`, `sales.delete`, `pos.discount`, `pos.backdate`, `pos.view_cost`) are enforced server-side at SQL time with `actor_id` + reason logged immutably. |

---

## 2. POS Cart & Billing Rules

### Adding & Merging Products
* **Search / Scan (`F2` / `Enter`):** Type product name (English or Bangla), SKU, or barcode.
* **Duplicate item merge (Rule 14):**
  * Standard `master_price` / `latest_lot_price` modes: adding the same product increments quantity (`qty + 1`) on the existing line.
  * `per_lot_price` (Mode 2): merges only when the same stock lot (`lotId`) is selected; distinct lots stay on separate lines so each lot charges its own selling price.
  * Tiles (`Sqft` / `Box` / `Pcs`): merges cleanly while preserving tile unit pricing.

### Stock Shortage Resolver (Rule 13)
When requested quantity exceeds own available stock (non-Service products), the cashier sees an inline shortage badge and can pick one of three actions:
1. **Cap to Own Stock** — adjusts line quantity down to available on-hand units.
2. **Allow Negative / Oversold Stock** — available only when enabled in Shop Settings; creates an auditable oversold shortfall resolved on the next purchase.
3. **Vendor / Consignment Sourcing** — fulfills the shortfall from a chosen Vendor and posts vendor payable automatically.

### Crash-Safe Auto-Draft & Server Drafts (Rule 15)
* **Local Auto-Draft:** Every change to the active cart is automatically saved locally per `(shopId, userId)`. Reloading the page offers immediate continuation or 1-click **Discard**.
* **Server Draft (`Draft` button):** Saves a shared D1 draft (`SALES_DRAFTS`) accessible across devices without deducting inventory or money until finalized.

---

## 3. Customer Account Creation Rules (11-Trigger Matrix)

HisabIQ keeps the **Parties (পার্টি তালিকা)** clean by never forcing walk-in cash buyers into permanent accounts, while guaranteeing that every receivable, advance, credit, installment, cheque, or claim is tied to a real tracked Customer Party.

### Walk-in Paid Sales (Rule 1)
* **No Name/Phone typed:** Saved directly under **Walk-in Customer (সাধারণ ক্রেতা)** — invisible in the Parties list.
* **Name/Phone typed on a Paid Walk-in:** Saved in the invoice's customer details block and indexed so cashiers can search past invoices by **phone number** in **Sales**.
* **Auto-Save Setting (`Settings → Sales`):** Turn ON **"Auto-save customers from all sales (Paid & Due)"** if you want every invoice with Name + Phone to automatically create/link a Customer Party in your CRM.

### Complete 11-Trigger Matrix (When a Customer Account Is Required)

Whenever an invoice is currently **Walk-in** and enters any state below, HisabIQ opens the **Create / Link Customer** dialog (`Name + Phone` minimum; Address/Guardian optional unless required in Settings):

| # | Trigger / Event | Required Action |
|---|---|---|
| 1 | **POS Due Sale** (`paid = 0, due > 0`) | Auto-create or link Customer Party atomically with the sale |
| 2 | **POS Partial Paid Sale** (`0 < paid < total`) | Auto-create or link Customer Party atomically with the sale |
| 3 | **POS Overpayment → Keep as Advance** | Auto-create or link Customer Party to store advance balance |
| 4 | **POS Installment / EMI Sale** | Select or create Customer Party to attach installment schedule |
| 5 | **POS Payment via Customer Credit** | Requires an existing Customer Party with verified credit balance |
| 6 | **POS Payment via Cheque / Post-Dated Cheque** | Requires a Customer Party to track cheque clearing/bounce liability |
| 7 | **Edit Walk-in Paid Sale → Creates Due or Advance** | Opens Create/Link Customer dialog before saving the edit |
| 8 | **Sales Return → Store Credit / Customer Credit** | Opens Create/Link Customer dialog (Cash/Bank walk-in refunds remain Walk-in) |
| 9 | **Settings Auto-Save ON + Name & Phone on Paid Sale** | Automatically links/creates Customer Party on checkout |
| 10 | **Explicit `+` Quick Add Customer** (POS / Quotation) | Immediately persists new Customer Party and selects it |
| 11 | **Quotation → Due/Partial Sale** or **Warranty Claim Opened Later** | Requires Customer Party at conversion/claim time (not required at initial paid walk-in checkout) |

### Duplicate Phone Protection & Multi-Role Upgrade (Rule 3)
* Before creating a new Customer Party, HisabIQ checks existing Parties by normalized phone number.
* If a match is found (e.g., `01711-000000` already exists as **Rahim Traders**):
  * POS displays a 1-click confirmation: **"Existing party found: Rahim Traders — link this sale to them?"**
  * If **Rahim Traders** currently only has the `Supplier` or `Vendor` role, confirming automatically appends the **`Customer`** role — preserving unified non-netting multi-role accounting with zero duplicate accounts.

---

## 4. Paid, Partial, Due, Credit & Overpayment Workflows

### 4.1 Fully Paid Invoice (Single or Split Payment)
* Cashiers can use **Exact**, quick cash buttons, or **+ Add** for split payments (e.g., `৳1,500 Cash + ৳1,000 bKash + ৳500 Bank`).
* **Invoice Status:** `Paid` (`due = 0`).
* **Accounting Entries Posted Atomically:**
  * Stock deducted per FIFO (or explicit Mode 2 lot) and recorded in `owner_v2_sale_lot_draws`.
  * Each Cash/Bank/MFS wallet credited with its exact payment split.
  * Invoice snapshot (items, prices, discounts, tax/rounding, serials, warranty) sealed in D1.

### 4.2 Over-Tendered Cash & Customer Advance Toggle (Rule 5b)
* Example: Total payable = `৳1,000`, Cash tendered = `৳1,200`.
* **Default (Walk-in or toggle OFF):** Extra `৳200` is shown as **Change to return**. Net **`+৳1,000`** is posted to the Cash Drawer; invoice is `Paid` (`due = 0`).
* **Named Customer with *"Keep excess as Customer Advance"* ON:** Full **`+৳1,200`** enters the Cash Drawer, `৳1,000` settles the invoice (`Paid`), and **`+৳200`** posts as **Customer Advance** on their Party Ledger.

### 4.3 Customer Credit / Advance Spend (Rule 5a)
* If a selected customer has an existing advance/credit balance (e.g., `৳500`), POS shows an **Available Credit: ৳500** indicator.
* The credit is **never auto-deducted**. To use it, the cashier adds a **Customer Credit** payment row for up to `৳500`.

### 4.4 Due & Partial Paid Sales (Rules 2 & 4)
* **Invoice Status:** `Due` (`paid = 0`) or `Partial` (`0 < paid < total`).
* **Customer Gate:** Requires an existing Customer or inline `Name + Phone` (auto-creates/links Party atomically).
* **Accounting Entries Posted Atomically:**
  * Inventory deducted via FIFO lots.
  * Paid portion (if any) credited to Cash/Bank/MFS.
  * Unpaid `due` posted as a receivable debit on the Customer's Party Ledger.
* **Later Due Collection:** Recording a payment in **Parties** or **Counter** credits the customer's receivable and deposits money into Cash/Bank/MFS without duplicating sale revenue.

---

## 5. Cash Session Rules (Rule 6)

When **Settings → Money & accounts → Use cash sessions (`Require Cash Session`)** is enabled:

| Sale / Action Payment Mix | Cash Session Closed | Cash Session Open |
|---|---|---|
| **Contains any Cash payment row** (`Cash > 0`) | Blocked (`HTTP 409`) with 1-click prompt to open Cash Session | Allowed — Cash inflow logged to active session |
| **100% Due Sale** (`paid = 0`) | **Allowed** | **Allowed** |
| **100% Bank / bKash / Nagad / Card / Customer Credit** (`Cash = 0`) | **Allowed** | **Allowed** |
| **Edit / Void with `Cash delta = 0`** | **Allowed** | **Allowed** |
| **Edit / Void with `Cash delta ≠ 0`** | Blocked until today's Cash Session is opened | Allowed — cash delta booked into **today's open session** (Rule 10) |

---

## 6. Edit Sale — Loading into POS & Atomic Re-Save

### Step 1 — Opening an Invoice in Edit Mode (Rule 7)
1. Go to **Sales → Actions → Edit sale** (navigates to `/app/pos?mode=edit&invoice=INV-...`).
2. POS loads the **exact historical snapshot** under the same invoice number:
   * Original line items, multi-unit/tile quantities, and original sold unit prices (never overwritten by newer catalog prices).
   * Original `lotId` allocations, serial numbers, discounts, rounding, customer details, and payment splits.
   * Per-line return lock indicators if any Sales Return exists.

### Step 2 — Editing Rules & Safeguards
* **Returned-Item Lock (Rule 11a):**
  * Lines that already have returned units are locked against price/lot tampering and cannot be reduced below `alreadyReturnedQty`.
  * A direct **"View Sales Return"** link lets the cashier open or delete the return first if they need to edit the returned line.
  * **Non-returned lines** can be edited freely, and line quantities can be increased (`newQty >= alreadyReturnedQty`, locking the returned portion's original price and lot).
* **Customer Switch (Rule 12):**
  * Changing Customer A → Customer B atomically transfers the invoice's receivable/credit impact from A to B and records `Customer A → Customer B` in the audit trail.
  * If a Walk-in Paid invoice is edited so `due > 0` or excess is kept as advance, the **Create / Link Customer** dialog opens automatically before saving.
* **Excess Paid After Total Reduction (Rule 9):**
  * If `newTotal < existingPaid`, the cashier chooses either:
    1. **Reduce payment row** (refunds the cash/bank delta), or
    2. **Keep difference as Customer Advance** (credits Customer's Party Ledger; requires Customer account).

### Step 3 — Atomic Re-Save Transaction (Rules 8, 9, 10, 11b)
Clicking **Update sale** commits all changes in **one atomic D1 transaction**:
1. **Stock & FIFO Lots (Rule 8):** Restores original `owner_v2_sale_lot_draws` to their exact original lots, then re-allocates FIFO (honoring Mode 2 `lotId`s) for the edited cart.
2. **Money Deltas (Rule 9):** Applies exact net deltas to Cash Book, Bank/MFS accounts, and Customer Receivable under the same `invoice_id`.
3. **Closed Cash Session Handling (Rule 10):** If the original session is closed and `cashDelta ≠ 0`, books the delta into **today's open Cash Session** with an explicit warning and audit reason (closed session totals stay immutable).
4. **Follow-Up Due Payments (Rule 11b):** Unified Party Ledger automatically absorbs the revised invoice total; any over-collection converts to Customer Advance/Credit.
5. **Audit Trail:** Logs before/after snapshot, `actor_id`, timestamp, and reason in **Invoice Edit Log** and **Stock History**.

---

## 7. Sales Returns, Void / Delete & Recycle Bin

### Sales Returns
* Restores returned units strictly to their **exact original sold lot** (`owner_v2_sale_lot_draws` → `owner_return_lot_restorations`), preserving exact historical lot cost and FIFO profit.
* **Refund Method:**
  * `Cash` / `Bank` / `MFS` on a walk-in sale stays Walk-in.
  * `Store Credit` / `Customer Credit` on a walk-in sale triggers the **Create / Link Customer** dialog (Rule 1 & Trigger #8).
  * `Adjust Due` reduces the customer's open receivable.

### Permission-Gated Delete / Void (Rule 16)
* Available to **Owner** and **Staff with `sales.delete` permission** (respecting owner-configured delete windows when enabled).
* **Active Return Protection:** If an active Sales Return is linked to the invoice, Void/Delete prompts with a direct link to delete the Sales Return first so stock and cash are never double-reversed.
* **Atomic Reversal:**
  * Restores exact `owner_v2_sale_lot_draws` back to their original lots.
  * Reverses Cash, Bank/MFS, Serials, and Customer Due/Credit entries (closed-session cash refunds post into today's open Cash Session).
  * Moves the invoice to **Recycle Bin** with immutable audit log entry.

---

## 8. Staff Permissions (RBAC) & Audit Trail (Rule 18)

| Capability | Owner | Staff (Server-Enforced SQL RBAC) |
|---|---|---|
| Create POS Sale | Always allowed | Requires `pos.add` |
| Apply Discount / Backdate / View Cost | Always allowed | Requires `pos.discount` / `pos.backdate` / `pos.view_cost` |
| Edit Saved Sale | Unrestricted (reason prompted on closed-session/backdate) | Requires `sales.edit` + reason logged |
| Delete / Void Sale | Unrestricted | Requires `sales.delete` (+ delete-window policy if configured) |
| Audit Attribution | `actor_id`, timestamp, before/after diff, reason | `actor_id`, timestamp, before/after diff, reason |

---

## 9. Worked Accounting Examples

### Example A — Partial Sale with Inline Customer Auto-Create (Rules 2, 3, 4)
* **Cart:** 10 pcs Floor Tile @ `৳700` = `৳7,000` (FIFO Lot `LOT-V2-000001` @ cost `৳550`).
* **Payment:** `৳4,000 Cash`, `৳3,000 Due`.
* **Customer:** Cashier types `Karim Builders` + `01711-223344` (not yet in Parties).
* **Atomic Result:**
  * New Party `PTY-000025` (`Karim Builders`, role `Customer`) created.
  * Invoice `INV-V2-000041` saved (`Status: Partial`, `Total: ৳7,000`, `Paid: ৳4,000`, `Due: ৳3,000`).
  * `LOT-V2-000001` reduced by `10 pcs`; COGS = `৳5,500`; Cash Drawer `+৳4,000`; `Karim Builders` Receivable `+৳3,000`.

### Example B — Overpayment Kept as Customer Advance (Rule 5b)
* **Cart:** Total `৳1,000` for `Karim Builders`.
* **Cash Tendered:** `৳1,200` with **"Keep excess as Customer Advance"** toggled **ON**.
* **Atomic Result:** Invoice `Paid` (`৳1,000`), Cash Drawer `+৳1,200`, `Karim Builders` Advance Credit `+৳200` (usable later only when selecting **Customer Credit** payment).

### Example C — Editing a Saved Paid Sale Next Day (Rules 7–10, 12)
* **Original (Yesterday, Session Closed):** Walk-in Paid `৳1,000 Cash` for `2 pcs @ ৳500` (`LOT-V2-000001`).
* **Edit (Today, New Session Open):** Cashier changes qty to `3 pcs @ ৳500` (`New Total: ৳1,500`), keeps `৳1,000 Cash` (`Due: ৳500`).
* **Prompts:** Create/Link Customer dialog opens because `due > 0` (`৳500`); cashier creates `Hasan Hardware (01819-556677)`.
* **Atomic Result:**
  * Original `2 pcs` restored to `LOT-V2-000001` → `3 pcs` re-allocated FIFO (net `-1 pc`).
  * Yesterday's closed Cash Session stays untouched (`Cash delta = ৳0`).
  * Invoice updated to `Total: ৳1,500`, `Paid: ৳1,000`, `Due: ৳500`, linked to `Hasan Hardware` (`Receivable +৳500`).

### Example D — Editing an Invoice with a Partial Return (Rule 11a Modified)
* **Original Invoice:** Line 1 = `10 pcs Pipe @ ৳300`, Line 2 = `5 pcs Bulb @ ৳200`.
* **Active Return:** `2 pcs Pipe` returned (restored to original lot).
* **Edit Behavior:**
  * Line 1 (`Pipe`): Cannot change unit price or reduce qty below `2 pcs`; banner shows **View Sales Return** link. Cashier *can* increase qty (e.g., `10 → 12`) if adding units, or delete the return first to freely edit Line 1.
  * Line 2 (`Bulb`): Fully editable (qty/price/remove) because `0` units of Line 2 were returned.

---

## 10. Quick Troubleshooting & Cashier FAQ

* **Why didn't a walk-in cash customer appear in Parties?** By design (Rule 1), walk-in cash buyers stay on the invoice to keep Parties clean. Search their phone number in **Sales** to find the invoice, or enable *"Auto-save customers from all sales"* in **Settings → Sales**.
* **Why did POS ask for Customer Name & Phone when editing an old cash invoice?** The edit created a **Due** balance or **Customer Advance** (Trigger #7), which requires a tracked Customer Party.
* **Why can't I complete a Cash sale right now?** **Require Cash Session** is ON and today's Cash Session is closed (Rule 6). Open a Cash Session from the top bar, or use Bank/bKash/Nagad/Due if no cash is changing hands.
* **Why is one line locked when editing an invoice?** That line has an active **Sales Return** linked to it (Rule 11a). Click the **View Sales Return** link to inspect or delete the return first, or edit any non-returned lines directly.

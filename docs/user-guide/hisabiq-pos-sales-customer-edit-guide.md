# HisabIQ POS, Previous Sales, Lot Pricing, Customer Account & Edit Rules — Complete User Guide

> **Purpose:** Authoritative end-user manual and operational reference for **HisabIQ (SherERP Cloud)** covering the Owner & Cashier Quick-Start Guide, 3-Mode Lot Selling Price Settings, Stock Lots & Full Stock History, Previous Sales management, Point of Sale (POS) billing, Customer Account creation, Due/Partial/Paid invoices, Invoice Editing, Sales Returns, Void/Delete, and Staff Permissions. Structured for direct export to the customer-facing **A4 User Guide PDF**.
>
> **Version:** 2.0 · **Date:** 2026-12-27 · **Baseline:** `main@f3df57e5`

---

## Table of Contents

1. [Owner & Cashier Quick-Start Guide (Start Here)](#1-owner--cashier-quick-start-guide-start-here)
2. [Quick Reference — All 18 POS, Customer & Edit Business Rules](#2-quick-reference--all-18-pos-customer--edit-business-rules)
3. [Lot Sales Settings — 3-Mode Lot Selling Price Rule](#3-lot-sales-settings--3-mode-lot-selling-price-rule)
4. [Stock Lots & Full Stock History](#4-stock-lots--full-stock-history)
5. [Previous Sales — Finding, Printing, Editing & Managing Past Invoices](#5-previous-sales--finding-printing-editing--managing-past-invoices)
6. [POS Cart, Billing & Sales Settings](#6-pos-cart-billing--sales-settings)
7. [Customer Account Creation Rules (11-Trigger Matrix)](#7-customer-account-creation-rules-11-trigger-matrix)
8. [Paid, Partial, Due, Credit & Overpayment Workflows](#8-paid-partial-due-credit--overpayment-workflows)
9. [Cash Session Rules](#9-cash-session-rules)
10. [Edit Sale — Loading into POS & Atomic Re-Save](#10-edit-sale--loading-into-pos--atomic-re-save)
11. [Sales Returns, Void / Delete & Recycle Bin](#11-sales-returns-void--delete--recycle-bin)
12. [Staff Permissions (RBAC) & Audit Trail](#12-staff-permissions-rbac--audit-trail)
13. [Worked Accounting & Lot Pricing Examples](#13-worked-accounting--lot-pricing-examples)
14. [Quick Troubleshooting & Cashier FAQ](#14-quick-troubleshooting--cashier-faq)

---

## 1. Owner & Cashier Quick-Start Guide (Start Here)

### 1.1 One-Time Shop Owner Setup (5 Minutes)
1. **Shop Profile & Print Paper (`Settings → Business` & `Settings → Invoice design`):** Enter your Shop Name (English & Bangla), phone numbers, address, and choose your default receipt size (`80mm`, `58mm`, or `A4`).
2. **Connect Thermal Printer (`Settings → Printers & devices`):** Run the 5-step wizard to pair a USB (`WebUSB` / `Web Serial`), Bluetooth (`Web Bluetooth` / Android `RawBT`), or System Print device.
3. **Choose Lot Selling Price Rule (`Settings → Products & stock`):** Select **Master Product Price**, **Specific Lot Price**, or **Latest Lot Market Price** (see Section 3 decision guide below).
4. **Configure POS & Cash Rules (`Settings → Sales & POS` & `Settings → Money & accounts`):**
   * Turn **Auto-save customers from all sales** (`সব বিক্রির ক্রেতা সংরক্ষণ`) **ON** if you want paid walk-in buyers with Name + Phone auto-saved into **Parties**, or keep **OFF** to keep Parties clean for Due/Advance customers only.
   * Set your **Default payment method** (`Cash`, `Bank`, `bKash`, `Nagad`) and **Use cash sessions (`Require Cash Session`)** preference.

### 1.2 Daily Cashier Checklist

| Time | Screen (`EN / BN`) | Daily Action |
|---|---|---|
| **Start of Day** | Top Bar → **Cash Session** | Click **Start Day** and confirm opening cash drawer balance (required for Cash sales when **Require Cash Session** is ON). |
| **During Sales** | **POS (`বিক্রি`)** | Press `F2`/`Enter` to add items, confirm Qty/Unit (and Lot if in Mode 2), select or type Customer if Due/Partial, collect payment, review, and **Print (`80mm`/`58mm`/`A4`)** or send **Payment Receipt SMS**. |
| **Customer Follow-Up** | **Sales (`বিক্রয়`)** | Search past bills by Invoice #, Customer Name, or Phone Number to **Reprint**, **Edit sale**, **Duplicate**, **Return items**, or **Void** (if permitted). |
| **Stock & Pricing Checks** | **Products (`পণ্য`) → Stock lots / Stock history** | Check remaining lot quantities, update a lot's selling price inline, or audit every purchase/sale/return movement for any product. |
| **End of Day** | Top Bar → **Cash Session** | Count physical cash drawer, reconcile expected vs. actual cash, and click **Close Day**. |

### 1.3 Cashier Do's & Don'ts
* **DO** enter **Customer Name + Phone** on every Due, Partial, or Advance sale — HisabIQ creates or links their Party account automatically in one click.
* **DO** click **"Link & save sale"** when the duplicate-phone dialog appears — never create a second duplicate customer for the same mobile number.
* **DO** use **Sales → Edit sale** to fix a wrong quantity, price, or payment on a past bill instead of manually adjusting stock.
* **DON'T** worry about accidental browser refreshes mid-cart — your active cart is auto-saved locally and offers immediate restore or **Discard** on reload.
* **DON'T** expect a customer's existing advance credit to deduct silently — always add an explicit **Customer Credit** payment row to apply it.

---

## 2. Quick Reference — All 18 POS, Customer & Edit Business Rules

| # | Area | Rule Summary |
|---|---|---|
| **1** | **Walk-in Paid Sale & Auto-Save Setting** | Fully paid walk-in sales require **no customer name or phone** and save under **Walk-in Customer** (never cluttering the Parties list). If name/phone are typed on the invoice, they save in invoice details and remain searchable by phone number. A toggle in **Settings → Sales & POS** (*"Auto-save customers from all sales"*) lets shops automatically save every named buyer into Parties. |
| **2** | **Due / Partial Sale Auto-Create** | Any **Due** (`paid = 0`) or **Partial Paid** (`0 < paid < total`) sale with inline `Name + Phone` automatically creates a persisted **Customer** account in the same atomic transaction, links `customer_id`, and posts the due to their Party Ledger. |
| **3** | **Duplicate Phone Detection** | Typing a phone number that already belongs to an existing Party prompts a 1-click **"Link existing party"** confirmation. If that party currently has only `Supplier` or `Vendor` role, HisabIQ automatically adds the `Customer` role so receivables stay unified without duplicates. |
| **4** | **Minimum Required Fields for Due** | Existing Customer selected **OR** inline `Name + Phone`. Address and Guardian name remain optional unless explicitly enabled in Settings. |
| **5a** | **Using Customer Credit / Advance** | Existing customer advance/credit balance is **never auto-deducted silently**. Cashiers apply it explicitly by selecting the **Customer Credit** payment method (an inline badge displays available credit). |
| **5b** | **Over-Tendered Cash & Advance Toggle** | When cash tendered exceeds total payable, the excess defaults to **Change to return** (only net payable enters the Cash Drawer). For named customers, an optional toggle lets the cashier keep the excess as **Customer Advance** instead of returning change. |
| **6** | **Cash Session Requirement** | When **Require Cash Session** is ON in Settings, an open Cash Session is required **only when at least one payment row uses Cash**. 100% Due and 100% Bank/bKash/Nagad/Card sales still complete even when the cash drawer is closed. |
| **7** | **Edit Sale — Load into POS Cart** | Clicking **Edit sale** on a saved invoice reopens the exact historical snapshot in POS (`same invoice #`, line items, multi-unit/tile quantities, original sold prices, discounts, rounding, customer + inline details, original payment rows, and original `lotId`s). Historical prices are never overwritten unless the cashier edits a product, unit, or lot. |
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

## 3. Lot Sales Settings — 3-Mode Lot Selling Price Rule

**Where to configure:** **Settings → Products & stock → Lot Selling Price Rule (`লট বিক্রয় মূল্যের নিয়ম`)** (setting key: `'Lot Selling Price Mode'`).

> **Core Accounting Guarantee (All 3 Modes):** Regardless of which selling price mode you select, **FIFO purchase lot cost (`unitCost`) ALWAYS stays exact** — including when a customer returns goods (returned items restore to their exact original lot). Changing this setting affects **only** how POS picks the **selling price** on new sales; previously posted invoices never change.

### 3.1 Side-by-Side Comparison of the 3 Modes

| Mode | Setting Name (`EN / BN`) | How POS Picks Selling Price | POS Lot Picker Behavior | Best For |
|---|---|---|---|---|
| **Mode 1** (`master_price`) | **Master Product Price** (`পণ্যের নির্ধারিত বিক্রয় মূল্য`) | Every lot sells at the single selling price saved in **Edit Product**. New purchases record their own purchase cost lot without overwriting the product's master selling price. | **Hidden** (clean KISS checkout; FIFO still tracks exact cost per lot silently). | Fixed-price retail, branded hardware/sanitary items where the owner controls one central price list. |
| **Mode 2** (`per_lot_price`) | **Specific Lot Price** (`লট অনুযায়ী আলাদা বিক্রয় মূল্য`) | Each purchase lot carries its own `unitSell` price (e.g., `LOT-101 @ ৳600`, `LOT-102 @ ৳720`). POS prices each lot independently and can split a multi-lot quantity into separate priced lines. | **Shown ONLY when needed (KISS Guard):** Appears only if the item has 2+ active lots with *different* selling prices (or a pinned lot). Highlights a conflict badge only when a single cart line crosses differently priced lots. | Printed-MRP batches (grocery, pharmacy, cosmetics), clearance lots, or shops selling old-rate and new-rate stock at different prices simultaneously. |
| **Mode 3** (`latest_lot_price`, *Default*) | **Latest Lot Market Price (Auto-Update)** (`সর্বশেষ লটের বিক্রয় মূল্য — অটো আপডেট`) | Automatically uses the newest purchase lot's selling price as the active market price. Older cheaper lots (and returned units restored to older lots) sell at the latest market price — maximizing gross profit when supplier rates rise. | **Hidden** (all units sell at today's latest rate while FIFO cost deducts oldest lot cost first). | Volatile-rate goods (rod, cement, pipes, electrical wire, wholesale commodities, sanitary fittings). |

### 3.2 How Mode 2 (`Specific Lot Price`) Works Inside POS
* **KISS Visibility Guard:** In `master_price` and `latest_lot_price` modes — and even in `per_lot_price` mode when all active lots share the same selling price — the POS lot picker stays completely hidden so billing stays fast and uncluttered.
* **Picking a Specific Lot:** When a SKU has 2+ active lots at different prices in Mode 2, the cart row displays an inline lot selector (`LOT-101 · 5 pcs @ ৳600`, `LOT-102 · 10 pcs @ ৳720`). Selecting a lot pins `lotId` directly onto the checkout payload.
* **Multi-Lot Conflict & 1-Click Split by Lot:** If a cashier enters `8 pcs` on a line where `LOT-101` only has `5 pcs @ ৳600` and `LOT-102` has `10 pcs @ ৳720`, POS highlights the multi-lot price difference and offers **Split by lot** — separating the cart into `5 pcs @ ৳600 (LOT-101)` and `3 pcs @ ৳720 (LOT-102)` so customer totals and FIFO cost match to the paisa.
* **Duplicate Item Rule (Rule 14):** Adding the same product twice in Mode 2 merges quantities only when both target the same `lotId`; different lots remain on separate lines.

### 3.3 Special Pricing Overrides & Edge Cases
* **Per-Product Default Override:** Enabling *"Use default selling price for all lots"* on an individual product forces that product to always use its master product price (and hides the lot picker) even if the shop is in Mode 2.
* **Opening Stock & Unpriced Lots:** Opening stock lots (or legacy lots with no explicit lot selling price) automatically fall back to the product's master selling price until you set a lot price.
* **Multi-Unit & Tiles Support:** Lot selling prices automatically scale by the selected unit conversion factor (e.g., `Pcs` → `Box` / `Carton` / `Sqft`). Active **Product Offers** (percentage or fixed discount) apply cleanly on top of the resolved lot price.

---

## 4. Stock Lots & Full Stock History

**Where to find:** **Products (`পণ্য`) → `Stock lots` (`স্টক লট`)** and **`Stock history` (`স্টক হিস্ট্রি`)** tabs.

### 4.1 Managing Stock Lots (`Stock lots` Tab)
Every purchase receipt and opening stock entry creates a tracked FIFO lot (`LOT-V2-...`) showing **Lot ID**, **Purchase Date**, **Remaining Qty**, **Unit Cost**, and **Lot Selling Price**.
* **Inline Edit Lot Selling Price:** Click the edit price action on any persisted lot to update its `unitSell` with an optional audit reason. Changes immediately persist to D1 (`POST /api/owner/products/lots/selling-price`) and reflect in POS pricing right away.
* **Correct Lot Cost:** If a purchase cost was mistyped, use **Correct Lot Cost** with a mandatory audit reason to update the lot's cost cleanly without breaking lot lineage.
* **Exact Return-to-Lot Pinning:** Whenever a sale is returned (via **Sales return**), HisabIQ looks up `owner_v2_sale_lot_draws` and restores the exact quantity back to the **exact original lot** (`owner_return_lot_restorations`). This guarantees that returning an old cheaper-cost item never corrupts a newer lot's cost or inventory count.

### 4.2 Full Selected-Product Stock History (`Stock history` Tab)
* **Searchable Product Picker:** Type any product name (English/Bangla) or SKU in the Stock History product picker to load that product's **complete movement trail** — Opening Stock, Purchases, POS Sales, Sale Edits, Sales Returns, Voided Invoices, and Manual Stock Adjustments.
* **Movement Badges:** Every row displays clear badges for:
  * **Quantity Delta (`qtyDelta`):** `+` green inflow (Purchase / Return / Edit Restore) or `-` red outflow (Sale / Purchase Return / Adjustment).
  * **Lot ID (`lotId`):** The exact FIFO lot affected (e.g., `LOT-V2-000001`).
  * **Unit Cost (`unitCost`):** Exact purchase/draw cost recorded for that movement.
* **Clickable Audit-Trail Search:** Click any reference badge (such as an Invoice `#`, Purchase `#`, or Return Batch `#`) in Stock History to immediately search/filter the audit trail for every stock movement linked to that transaction.

---

## 5. Previous Sales — Finding, Printing, Editing & Managing Past Invoices

**Where to find:** **Sales (`বিক্রয়`)** from the main navigation sidebar.

### 5.1 The 5 Tabs in Sales

| Tab (`EN / BN`) | Purpose & Typical Tasks |
|---|---|
| **1. Sales (`বিক্রির তালিকা`)** | Complete list of all posted invoices with live summary KPIs (total sales, collected, due, returns). Search and filter past bills, inspect line details, reprint, edit, duplicate, return, or void. |
| **2. Sales return (`বিক্রি ফেরত`)** | Process a return for a single invoice or a **batch return across multiple invoices** for the same customer. Supports Cash/Bank/MFS refund, Adjust Due, or Customer Credit. |
| **3. Return history (`ফেরতের ইতিহাস`)** | View all completed Sales Return batches, print return receipts, or delete an active Sales Return (required before editing a returned line or voiding an invoice with active returns). |
| **4. Customer credit (`ক্রেতার অগ্রিম`)** | Track customers holding active advance/credit balances from overpayments, invoice reductions, or store-credit returns, and issue advance refunds or settlements. |
| **5. Drafts & templates (`খসড়া ও নমুনা`)** | Resume saved server-side POS drafts (`Continue draft`) or launch recurring **Sale Templates** directly into POS. |

### 5.2 Searching & Filtering Previous Sales
* **Fast Search Box:** Search past invoices by **Invoice Number** (`INV-V2-...`), **Customer Name**, or **Customer Phone Number** (works for both saved Parties and walk-in cash invoices where a phone number was typed).
* **Multi-Filter Controls:** Narrow results by **Customer**, **Invoice Status** (`Paid` / পরিশোধ, `Partial` / আংশিক, `Due` / বাকি, `Part returned` / আংশিক ফেরত, `Returned` / ফেরত), and **Payment Method** (`Cash`, `Bank`, `bKash`, `Nagad`, `Customer Credit`).

### 5.3 Invoice Detail Drawer & Row Actions (3-Dot Menu)
Click any invoice row to open its full **Invoice Detail Drawer**, or click its `⋯` **Actions** menu:
1. **Edit sale (`বিক্রি সংশোধন`):** Opens `/app/pos?mode=edit&invoice=INV-...` hydrated with the authoritative server snapshot (exact original prices, `lotId`s, payments, and return locks — see Section 10).
2. **Duplicate (`কপি`):** Opens a brand-new POS cart pre-filled with the same items and customer so repeat orders take 2 seconds.
3. **Return items (`পণ্য ফেরত`):** Jumps directly to the return flow for that invoice with returnable quantities pre-loaded.
4. **Popup-Free Thermal & A4 Print (`Print (80mm)` / `58mm` / `A4`):**
   * One prominent primary button matches your shop's default paper size (`Settings → Invoice design`), with ONLY the other two paper sizes beside it (zero duplicate buttons).
   * Prints completely **popup-free** (in-page print root, pure-black thermal contrast, Bangla-safe layout) or sends directly to your paired thermal printer (`WebUSB`, `Web Serial`, `Web Bluetooth`, `Android RawBT`) with automatic fallback to System Print if disconnected.
   * Cash drawer kick (`ESC p`) fires **strictly on Cash payments** — never on Due/Bank/bKash invoices.
5. **Payment Receipt SMS (`পেমেন্ট রসিদ SMS`):** Send an instant SMS receipt to the customer's phone when SMS Alerts are active.
6. **Invoice Presentation Editor:** Adjust printed presentation details/notes on the invoice view without altering financial figures.
7. **Void / Delete Invoice (`বিল বাতিল / মুছুন`):** Available to Owners and Staff with `sales.delete` permission; atomically reverses stock lots and money and moves the bill to **Recycle Bin** (see Section 11).

---

## 6. POS Cart, Billing & Sales Settings

### Adding & Merging Products
* **Search / Scan (`F2` / `Enter`):** Type product name (English or Bangla), SKU, or barcode.
* **Duplicate item merge (Rule 14):**
  * Standard `master_price` / `latest_lot_price` modes: adding the same product increments quantity (`qty + 1`) on the existing line.
  * `per_lot_price` (Mode 2): merges only when the same stock lot (`lotId`) is selected; distinct lots stay on separate lines so each lot charges its own selling price.
  * Tiles (`Sqft` / `Box` / `Pcs`): merges cleanly while preserving tile unit pricing.
* **Drag-to-Reorder & Responsive Layout:** Desktop (`>=1056px`) shows Cart + Quick Items side-by-side with Checkout; Tablet (`768px`–`1055px`) stacks full-width Cart above Checkout with zero horizontal scroll; Mobile (`<768px`) uses a clean 2-tab **Cart** / **Customer & Pay** strip. Hold and drag any row handle to reorder lines smoothly.

### Key `Settings → Sales & POS` Controls
* **Auto-save customers from all sales (`সব বিক্রির ক্রেতা সংরক্ষণ`):** Live toggle controlling whether paid walk-in sales with Name + Phone auto-save into Parties (Rule 1).
* **Default payment method (`পেমেন্টের ডিফল্ট মাধ্যম`):** Pre-fills the first payment row (`Cash`, `Bank`, `bKash`, or `Nagad`) whenever POS opens.
* **Invoice rounding (`বিলের রাউন্ডিং`):** Rounds new invoice totals to the nearest `৳1` while leaving previously posted invoices untouched.
* **Checkout Fields:** Toggle optional inline fields (**Customer phone**, **Guardian name**, **Customer address**, **Barcode scanning**) and policy controls (**Stock shortage choice**, **Price override access**, **Maximum discount %**, **Return window days**).

### Stock Shortage Resolver (Rule 13)
When requested quantity exceeds own available stock (non-Service products), the cashier sees an inline shortage badge and can pick one of three actions:
1. **Cap to Own Stock** — adjusts line quantity down to available on-hand units.
2. **Allow Negative / Oversold Stock** — available only when enabled in Shop Settings; creates an auditable oversold shortfall resolved on the next purchase.
3. **Vendor / Consignment Sourcing** — fulfills the shortfall from a chosen Vendor and posts vendor payable automatically.

### Crash-Safe Auto-Draft & Server Drafts (Rule 15)
* **Local Auto-Draft:** Every change to the active cart is automatically saved locally per `(shopId, userId)` with a 24-hour TTL. Reloading the page after a refresh or crash restores the cart with a clear recovery banner and 1-click **Discard** button.
* **Server Draft (`Draft` button):** Saves a shared D1 draft (`SALES_DRAFTS`) accessible across devices under **Sales → Drafts & templates** without deducting inventory or money until finalized.

---

## 7. Customer Account Creation Rules (11-Trigger Matrix)

HisabIQ keeps the **Parties (`পার্টি তালিকা`)** clean by never forcing walk-in cash buyers into permanent accounts, while guaranteeing that every receivable, advance, credit, installment, cheque, or claim is tied to a real tracked Customer Party.

### Walk-in Paid Sales (Rule 1)
* **No Name/Phone typed:** Saved directly under **Walk-in Customer (`সাধারণ ক্রেতা`)** — invisible in the Parties list.
* **Name/Phone typed on a Paid Walk-in:** Saved in the invoice's customer details block and indexed so cashiers can search past invoices by **phone number** in **Sales**.
* **Auto-Save Setting (`Settings → Sales & POS`):** Turn ON **"Auto-save customers from all sales"** if you want every paid invoice with Name + Phone to automatically create/link a Customer Party in your CRM.

### Complete 11-Trigger Matrix (When a Customer Account Is Required)

Whenever an invoice is currently **Walk-in** and enters any state below, HisabIQ requires a tracked Customer Party (`Name + Phone` minimum; Address/Guardian optional unless required in Settings):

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
  * POS displays a 1-click confirmation dialog: **"Existing party found: Rahim Traders — link this sale to them?"**
  * If **Rahim Traders** currently only has the `Supplier` or `Vendor` role, clicking **Link & save sale** automatically appends the **`Customer`** role — preserving unified non-netting multi-role accounting with zero duplicate accounts.

---

## 8. Paid, Partial, Due, Credit & Overpayment Workflows

### 8.1 Fully Paid Invoice (Single or Split Payment)
* Cashiers can use **Exact**, quick cash buttons, or **+ Add** for split payments (e.g., `৳1,500 Cash + ৳1,000 bKash + ৳500 Bank`).
* **Invoice Status:** `Paid` (`due = 0`).
* **Accounting Entries Posted Atomically:**
  * Stock deducted per FIFO (or explicit Mode 2 lot) and recorded in `owner_v2_sale_lot_draws`.
  * Each Cash/Bank/MFS wallet credited with its exact payment split.
  * Invoice snapshot (items, prices, discounts, tax/rounding, serials, warranty) sealed in D1.

### 8.2 Over-Tendered Cash & Customer Advance Toggle (Rule 5b)
* Example: Total payable = `৳1,000`, Cash tendered = `৳1,200`.
* **Default (Walk-in or toggle OFF):** Extra `৳200` is shown as **Change to return**. Net **`+৳1,000`** is posted to the Cash Drawer; invoice is `Paid` (`due = 0`).
* **Named Customer with *"Keep ৳200 excess as Customer Advance"* ON:** Full **`+৳1,200`** enters the Cash Drawer, `৳1,000` settles the invoice (`Paid`), and **`+৳200`** posts as **Customer Advance** (`CLD-SA-...`) on their Party Ledger.

### 8.3 Customer Credit / Advance Spend (Rule 5a)
* If a selected customer has an existing advance/credit balance (e.g., `৳500`), POS shows an **Available Credit: ৳500** indicator.
* The credit is **never auto-deducted**. To use it, the cashier adds a **Customer Credit** payment row for up to `৳500`.

### 8.4 Due & Partial Paid Sales (Rules 2 & 4)
* **Invoice Status:** `Due` (`paid = 0`) or `Partial` (`0 < paid < total`).
* **Customer Gate:** Requires an existing Customer or inline `Name + Phone` (auto-creates/links Party atomically).
* **Accounting Entries Posted Atomically:**
  * Inventory deducted via FIFO lots.
  * Paid portion (if any) credited to Cash/Bank/MFS.
  * Unpaid `due` posted as a receivable debit on the Customer's Party Ledger.
* **Later Due Collection:** Recording a payment in **Parties** or **Counter** credits the customer's receivable and deposits money into Cash/Bank/MFS without duplicating sale revenue.

---

## 9. Cash Session Rules

When **Settings → Money & accounts → Use cash sessions (`Require Cash Session`)** is enabled:

| Sale / Action Payment Mix | Cash Session Closed | Cash Session Open |
|---|---|---|
| **Contains any Cash payment row** (`Cash > 0`) | Blocked (`HTTP 409`) with 1-click prompt to open Cash Session | Allowed — Cash inflow logged to active session |
| **100% Due Sale** (`paid = 0`) | **Allowed** | **Allowed** |
| **100% Bank / bKash / Nagad / Card / Customer Credit** (`Cash = 0`) | **Allowed** | **Allowed** |
| **Edit / Void with `Cash delta = 0`** | **Allowed** | **Allowed** |
| **Edit / Void with `Cash delta ≠ 0`** | Blocked until today's Cash Session is opened | Allowed — cash delta booked into **today's open session** (Rule 10) |

---

## 10. Edit Sale — Loading into POS & Atomic Re-Save

### Step 1 — Opening an Invoice in Edit Mode (Rule 7)
1. Go to **Sales → Actions → Edit sale** (navigates to `/app/pos?mode=edit&invoice=INV-...`).
2. POS fetches the **authoritative server snapshot** (`GET /api/owner/sales/:id/for-update`) under the same invoice number:
   * Original line items, multi-unit/tile quantities, and original sold unit prices (never overwritten by newer catalog prices).
   * Original `lotId` allocations, serial numbers, discounts, rounding, customer details, and payment splits.
   * Warning banners if the original Cash Session is closed or if any active Sales Return exists (with a direct **View Sales Return** link).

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
Clicking **Confirm sale update** commits all changes in **one atomic D1 transaction** (`POST /api/owner/sales/update`):
1. **Stock & FIFO Lots (Rule 8):** Restores original `owner_v2_sale_lot_draws` to their exact original lots, then re-allocates FIFO (honoring Mode 2 `lotId`s) for the edited cart.
2. **Money Deltas (Rule 9):** Applies exact net deltas to Cash Book, Bank/MFS accounts, and Customer Receivable under the same `invoice_id`.
3. **Closed Cash Session Handling (Rule 10):** If the original session is closed and `cashDelta ≠ 0`, books the delta into **today's open Cash Session** with an explicit warning and audit reason (closed session totals stay immutable).
4. **Follow-Up Due Payments (Rule 11b):** Unified Party Ledger automatically absorbs the revised invoice total; any over-collection converts to Customer Advance/Credit.
5. **Audit Trail:** Logs before/after snapshot, `actor_id`, timestamp, and reason in **Invoice Edit Log** and **Stock History**.

---

## 11. Sales Returns, Void / Delete & Recycle Bin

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

## 12. Staff Permissions (RBAC) & Audit Trail

| Capability | Owner | Staff (Server-Enforced SQL RBAC) |
|---|---|---|
| Create POS Sale | Always allowed | Requires `pos.add` |
| Apply Discount / Backdate / View Cost | Always allowed | Requires `pos.discount` / `pos.backdate` / `pos.view_cost` |
| Edit Saved Sale | Unrestricted (reason prompted on closed-session/backdate) | Requires `sales.edit` + reason logged |
| Delete / Void Sale | Unrestricted | Requires `sales.delete` (+ delete-window policy if configured) |
| Edit Lot Selling Price / Correct Cost | Unrestricted | Requires product/inventory write permission + reason logged |
| Audit Attribution | `actor_id`, timestamp, before/after diff, reason | `actor_id`, timestamp, before/after diff, reason |

---

## 13. Worked Accounting & Lot Pricing Examples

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
* **Cash Tendered:** `৳1,200` with **"Keep ৳200 excess as Customer Advance"** toggled **ON**.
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

### Example E — 3-Mode Lot Selling Price Profit Comparison (Same Stock, 3 Settings)
Suppose **PVC Pipe 1"** has Master Product Price = `৳650` and two active purchase lots:
* `LOT-101` (Old): `5 pcs` remaining · Cost `৳500` · Lot Sell `৳600`
* `LOT-102` (New): `10 pcs` remaining · Cost `৳680` · Lot Sell `৳850`

A customer buys **`6 pcs`**. FIFO cost is **identical in all 3 modes** (`5 × ৳500 + 1 × ৳680 = ৳3,180`):

| Active Mode (`Settings → Products & stock`) | Customer Bill (Revenue) | Exact FIFO Cost | Gross Profit |
|---|---|---|---|
| **Mode 1: Master Product Price (`master_price`)** | `6 × ৳650 = ৳3,900` | `৳3,180` | **`৳720`** |
| **Mode 2: Specific Lot Price (`per_lot_price`)** | `5 × ৳600 + 1 × ৳850 = ৳3,850` *(auto-split across 2 lines)* | `৳3,180` | **`৳670`** |
| **Mode 3: Latest Lot Market Price (`latest_lot_price`)** | `6 × ৳850 = ৳5,100` *(old lot sells at latest market price)* | `৳3,180` | **`৳1,920`** |

### Example F — Exact Return-to-Lot Pinning in Action
Continuing **Example E (Mode 3)** where `6 pcs` were drawn as `5 pcs` from `LOT-101` (`cost ৳500`) and `1 pc` from `LOT-102` (`cost ৳680`):
* The customer returns **`2 pcs`**.
* HisabIQ restores those `2 pcs` directly back into **`LOT-101` (`cost ৳500`)** via `owner_return_lot_restorations` (and logs `+2 · LOT-101 · ৳500` in **Products → Stock history**).
* When those `2 pcs` are resold next week at `৳850`, FIFO cost is still accurately `৳500` (`৳350/pc` profit) — zero average-cost distortion.

---

## 14. Quick Troubleshooting & Cashier FAQ

* **Why didn't a walk-in cash customer appear in Parties?** By design (Rule 1), walk-in cash buyers stay on the invoice to keep Parties clean. Search their phone number in **Sales** to find the invoice, or enable *"Auto-save customers from all sales"* in **Settings → Sales & POS**.
* **Why don't I see a Lot Picker in POS?** By design (KISS guard), the POS Lot Picker only appears when **Settings → Products & stock → Lot Selling Price Rule** is set to **Specific Lot Price (`per_lot_price`)** AND the product has 2+ active lots with different selling prices.
* **I changed a lot's selling price — why didn't yesterday's invoice change?** Posted invoices preserve their exact historical snapshot (Rule 7). Updated lot prices apply to new POS sales only; use **Sales → Edit sale** if you deliberately need to revise a past invoice.
* **How do I find a previous sale if the customer forgot their invoice number?** Open **Sales (`বিক্রির তালিকা`)** and type their **phone number** or **name** in the search bar, or filter by **Status** (`Partial` / `Due` / `Part returned`) and **Payment Method**.
* **Why did POS ask for Customer Name & Phone when editing an old cash invoice?** The edit created a **Due** balance or **Customer Advance** (Trigger #7), which requires a tracked Customer Party.
* **Why can't I complete a Cash sale right now?** **Require Cash Session** is ON and today's Cash Session is closed (Rule 6). Open a Cash Session from the top bar, or use Bank/bKash/Nagad/Due if no cash is changing hands.
* **Why is one line locked when editing an invoice?** That line has an active **Sales Return** linked to it (Rule 11a). Click the **View Sales Return** link to inspect or delete the return first, or edit any non-returned lines directly.
* **Why does my thermal print button only show `Print (80mm)` plus `A4` and `58mm`?** Your default paper size in **Settings → Invoice design** is `80mm`, so HisabIQ promotes it to the primary button and shows only the other two sizes beside it without duplicates.

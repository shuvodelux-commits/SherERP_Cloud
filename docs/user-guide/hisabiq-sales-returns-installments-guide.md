# HisabIQ Sales, Returns, Installments, Local Delivery & Courier Print — User Guide

> **Purpose:** Complete operational guide for **HisabIQ (SherERP Cloud)** Sales Module — covering POS & Sales Billing, Cheques, Sale Edit & Void, Partial/Bundle/Tile/Damaged/Vendor-3-Way Sales Returns, Full Return Edit & Shortfall-Safe Return Delete, Store Credits, Shop-Wide Drafts, Quotations, Warranty FIFO Replacements, Real D1 Installments / EMI, Local Delivery Man & Delivery Cost Accounting, Pre-Print Courier/Booking Memo/Address/Note Snapshots, 4 Granular Settings Toggles, Staff Day-Window RBAC, and Branded A4/80mm/58mm Print Parity.
>
> **Version:** 1.0 · **Date:** 2026-12-29 · **Baseline:** `main@f307f22` · **Wave:** `SB-SALES-01..06`

---

## 1. Zero-Clutter Settings Toggles (`Settings → Sales`)

All optional Sales features start **`OFF`** by default so fast counter POS stays uncluttered. Turn on only what your shop uses (persisted per shop in D1):

1. **Enable Installments (কিস্তি সুবিধা চালু):** Shows EMI/Installment checkout in POS and the **Installments** tab in Sales. If turned OFF later while old unpaid installments still exist, new installment creation is blocked while existing unpaid agreements remain collectible in Sales until paid off so no money is trapped.
2. **Enable Local Delivery (লোকাল ডেলিভারি ম্যান ও খরচ):** Shows the Local Delivery Man & Delivery Cost controls inside POS Checkout.
3. **Enable Courier & Booking Memo (কুরিয়ার ও বুকিং মেমো):** Shows **Courier Name** and **Booking Memo / CN No** inputs right before printing (and editable/reprintable later from Sales) — zero checkout clutter and zero financial side effects.
4. **Enable Delivery Address & Invoice Note (ডেলিভারি ঠিকানা ও নোট):** Shows **Delivery Address** and **Invoice Note** inputs right before printing (saved on the invoice snapshot under the products/note section, editable & reprintable anytime from Sales).

---

## 2. Sales Billing, Cheques, Edit & Void

* **Payments & Rounding:** New invoices round to the nearest `৳1`. Supports Cash, Bank, MFS, Multi-Leg Split, Customer Credit (explicit opt-in row only), Cheque, Due, and Overpayment-to-Advance. When **Require Cash Session** is ON, only Cash legs require an open Cash Session.
* **Cheques (`Pending` → `Cleared` / `Bounced`):** Recording a Cheque on a Sale or Installment creates a `PENDING` Cheque linked to the invoice/agreement without incrementing Bank balance until `Cleared`. Marking it **Bounced** automatically restores Invoice Due / Installment balance.
* **Safe Sale Void / Delete:**
  * Blocked if any active **Sales Return** exists (delete the return first).
  * Blocked on an **Installment Sale** if unreversed installment receipts exist (reverse receipts first).
  * If post-sale Customer payments exist on the invoice, collected money is never dropped — converted/preserved as Customer Advance or blocked with an explicit warning.
  * Cash reversals from a closed Cash Session automatically post their delta into today's open Cash Session.

---

## 3. Sales Returns, Full Return Edit & Shortfall-Safe Delete

* **Discount Proration + Override:** Returning part of a discounted invoice defaults to the **proportional net price** (with any `৳1` rounding delta absorbed on the last unit). Owner and authorized Staff may override the return refund price within `0 .. original gross line total`.
* **Bundle Component & Loose Tile Returns:**
  * Individual components of a sold **Bundle / Package** can be returned, priced by default from the component's proportional share of the bundle's sold price (overridable at return time), restocking each component to its original FIFO draw lot.
  * **Tiles** support returning loose pieces and partial boxes with exact Sqft & piece math.
* **Settlement Priority (Due-First):** Return value reduces remaining **Invoice Due** first; any excess can be settled as **Cash Refund** (Cash Session gated if ON), **Bank/MFS Refund**, or **Store Credit (Customer Advance)**. Walk-in Paid invoices can be returned for Cash/Bank refund without creating a Customer (Store Credit prompts Create/Link Customer).
* **Damaged / Defective Returns & Serials:** Each return line defaults to **Restock to sellable inventory**, with an optional **"Damaged / Do not restock"** toggle (refunds the customer without increasing sellable stock and keeps COGS booked as loss). Serial-tracked lines require picking exact returned Serial/IMEI(s), flipping `SOLD` → `IN_STOCK` (sellable) or `DEFECTIVE` (damaged, blocked from POS resale).
* **Vendor / Consignment-Sourced Return (3-Way Choice):**
  * **Own Shop Stock:** Keeps the returned item in own shop (adds own-stock lot at vendor unit cost; Vendor account unchanged).
  * **Return to Vendor Shop:** Checks if vendor cost is **Due** (atomically reduces Vendor Payable) or **Already Paid** (warns and lets you either **increase Vendor Receivable/Credit** or record a **Pending Vendor Replacement** unit owed by the vendor).
  * **Damaged Write-Off:** No own stock added; COGS stays booked.
* **Full Return Edit & Shortfall-Safe Return Delete:** Return quantities, prices, destinations, and refund methods can be edited or deleted anytime. If restocked units were already resold, stock deducts from the original lot first, spills over to next FIFO lots, and creates an `OVERSOLD` shortfall only if total shop stock is insufficient; if issued Store Credit was already spent, reversing it creates a Customer Due shortfall so `100/100` accounting conservation always holds.

---

## 4. Local Delivery Man, Delivery Cost & Pre-Print Courier / Note

* **Local Delivery Man:** Pick any saved **Payee** (auto-fills phone number) or type a **Walk-in** Name + Phone Number (with 1-click **+ Save as Payee**). Per `ADR-007`, a Payee identity alone never creates a payable.
* **Delivery Cost (3 Modes):**
  1. **Shop Owner Pays:** Customer bill stays unchanged; books a linked **Cash Expense** (no bank picker clutter in POS; Cash Session gated if ON) under the Delivery Man, automatically reversed if the sale is voided.
  2. **Customer Collect — Add to Invoice:** Added to Customer Invoice Total (`Subtotal − Discount + Delivery Charge`), tracked separately from product Sales/COGS so Product Gross Profit stays exact.
  3. **Customer Collect — Direct:** Shown on the invoice as a Customer Collect memo only (zero impact on Shop Cash/Revenue/Due).
* **Delivery Cost on Returns:** On partial return, delivery cost distributes across products; on full return + refund claim, delivery cost is deducted from the customer's refund by default with an explicit toggle **"Do not deduct delivery cost"** for goodwill refunds.
* **Pre-Print Courier, Booking Memo, Address & Note:** Filled right before printing in the Completed Sale modal (when toggled ON in Settings), saved on the invoice snapshot under the products/note section, and updatable/reprintable anytime from `/app/sales`.

---

## 5. Store Credits, Drafts, Quotations, Warranty & Real D1 Installments

* **Store Credits (`Sales → Credits`):** View per-customer unused Store Credit balance + source ledger, apply to any open Due invoice, or issue a reversible Cash/Bank Refund.
* **Shop-Wide Drafts (`Sales → Drafts`):** All counter staff can see and resume active shop drafts (tagged with creator & timestamp); only Creator, Manager, or Owner can delete someone else's draft.
* **Quotations (`/app/quotations`):** Zero stock/cash impact until converted; converts atomically to a V2 Sale using quoted prices (with 1-click refresh to current prices); blocks Expired/Declined/Converted quotes unless re-opened.
* **Warranty Replacement (`/app/warranty`):** Requires a linked Customer + optional Serial/IMEI; **Replacement** atomically deducts 1 replacement unit via FIFO at `৳0` revenue and records COGS.
* **Real D1 Installments (`/app/sales → Installments`):** Named Customer required; Cash Sale Total + separate optional Markup/Service Charge (`direct` / `৳` / `%`), Down Payment + `Monthly`/`Weekly` schedule with custom edits; receipts credit Customer Receivable + Cash/Bank (or `PENDING` Cheque) oldest-first; supports Reschedule, Early Settlement markup waiver, Return Adjustment, and Receipt Reversal.

---

## 6. RBAC, Conservation & Branded A4 / 80mm / 58mm Print Parity

* **Day-Windows, Lock Date & Privacy:** Staff `View / Edit / Delete` day-windows apply across Sales, Returns, Drafts, Quotations, and Installments. `money.lockDate` blocks backdated writes on or before the lock date (Owner override logged). Purchase Cost, COGS, and Profit stay hidden from Staff without cost permission on both server and UI; `discountLimit` and `priceOverride` are enforced server-side.
* **Reports & Daybook Conservation:** `Net Sales = Gross Sales − Sales Returns`; `Net COGS = Sale FIFO COGS − Restocked Return COGS + Warranty Replacement COGS`; `Gross Profit = Net Sales − Net COGS`.
* **Branded Print Parity:** Sales Invoices, **Sales Return slips**, and **Installment agreements/receipts** all print popup-free using the shop's active Invoice Studio template in **A4, 80mm, and 58mm** thermal formats.

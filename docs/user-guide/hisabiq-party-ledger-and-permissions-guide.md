# HisabIQ Party Ledger, 7-Role Combined Balance, Statement Print & Day-Window Permissions — User Guide

> **Purpose:** Complete operational guide for **HisabIQ (SherERP Cloud)** Parties & Ledger — covering 7-role unified identity (`Customer`, `Supplier`, `Vendor`, `Owner`, `Lender`, `Borrower`, `Payee`), Selectable Combined Balance & Contra Offset, Split/Hybrid Payments, Settlement Discounts, Cheques, Clean Customer Statements (6 Invoice Studio styles without the word *"Invoice"*), SMS Reminders, Direct Row Edit/Delete, and Staff `View / Edit / Delete` Day-Window permissions.
>
> **Version:** 1.0 · **Date:** 2026-12-28 · **Baseline:** `main@02ea708c`

---

## 1. Core Accounting Principles

1. **One Identity, 7 Independent Roles (`ADR-007`):** A single person or company can hold any combination of **Customer**, **Supplier**, **Vendor**, **Owner**, **Lender**, **Borrower**, and **Payee** under one canonical `party_id`, while each role keeps its own clean gross sub-ledger.
2. **Selectable Combined Running Balance:** From **Combined View**, pick any subset of roles (for example, *Customer Receivable `৳500` + Supplier Payable `৳200` + Vendor Payable `৳100` → You will receive `৳200`*, or *Customer + Vendor → You will receive `৳400`*). By default *Select All* checks the 5 trading/debt roles while keeping **Owner** (Equity) and **Payee** (Expense) unchecked unless ticked manually.
3. **Zero-Drift Conservation:** `Opening Balance + Debits − Credits === Stored Party Balance` holds after every single transaction across POS, Purchases, Returns, Payments, Cheques, Edits, Voids, Adjustments, and Contra Offsets.
4. **Clean Customer Statement (`R2-7A`):** Customers never see noisy edited-invoice history, voided receipts, or internal adjustments — they see only the clean net chronological transactions that produce their final balance.

---

## 2. Payments, Discounts, Cheques & Contra Offsets

* **Hybrid Invoice / Bill Allocation (`4A`):** Pay/collect a lump sum (auto-allocated FIFO oldest-first) or expand **Allocate to specific invoices/bills** to pick exact bills.
* **Settlement Discount / Waiver (`5A`, `R2-4A`):** Enter an optional discount (`ছাড়`) inside the Receive/Pay modal. It appears cleanly under the same voucher reference (`Paid ৳4,800 · Settlement Discount -৳200 · Cleared ৳5,000`) while posting strictly `৳4,800` to Cash/Bank and `৳200` to P&L Discount.
* **Multi-Method Split & Overpayment Advance (`6A`, `7A`):** Split a single receipt across Cash + bKash + Bank, and when payment exceeds due, optionally toggle **"Keep excess as Party Advance"**.
* **Cheque Receipt & Bounce Reversal (`R2-6B`):** Recording a Cheque immediately reduces Party Due; if the Cheque later bounces, marking it **Bounced** automatically posts an atomic reversal restoring Party Due.
* **Non-Cash Contra / Offset (`R2-3A`):** Explicitly settle Receivable against Payable of the **same Party** (`৳0` Cash/Bank impact; Owner Equity excluded from auto-offset).
* **Direct Edit / Delete & Cash Session Safety (`10A`, `11A`):** Edit or void any permitted ledger row directly; when **Require Cash Session** is ON, only Cash legs require an open session, and closed-session cash deltas book cleanly into today's open session.

---

## 3. Clean Customer Statement Print & SMS Reminders

* **Store-Header Statement Print:** Uses the shop's active 6-design **Invoice Studio** header and typography (`Standard`, `Classic`, `Compact`, `Modern`, `Elegant`, `Bold`) for both `A4` and `80mm`, titled **Customer Statement**, **Supplier Statement**, or **Account Statement** (never displaying the word *"Invoice"*).
* **Dynamic Brought Forward (`B/F`):** Selecting any date range calculates an exact `B/F` row from all prior history, followed by clean chronological rows and the final closing balance.
* **1-Tap SMS & WhatsApp Reminders:** Send bilingual due reminders or payment receipts directly from the Party header or statement dialog.

---

## 4. Settings: Staff `View / Edit / Delete` Day-Windows (`14A`, `R2-8A`, `R2-9A`)

* Configured in **Settings → Team & roles** with **per-Role defaults** and **optional per-User overrides** (`None`, `Today (0d)`, `1d`, `3d`, `7d`, `15d`, `30d`, `90d`, `Unlimited`) across **all financial transactions** (Parties/Payments, Sales, Purchases, Returns, Expenses, Finance).
* **Server-Side `View Window` `B/F` Rollup:** When a staff member's View Window is e.g. `7 days`, all transactions older than 7 days roll into one server-computed **Brought Forward (`B/F`)** line so the staff member always sees the **exact true Current Due** without viewing restricted older rows.

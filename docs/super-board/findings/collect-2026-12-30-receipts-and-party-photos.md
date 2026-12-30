# super-collect — Unified Branded Transaction Receipts (A4 / 80mm / 58mm) & Party Profile Picture Upload

- **Date:** 2026-12-30
- **Lane:** `super-collect` (`SB-RECEIPT-01..05` wave)
- **Baseline:** `main@874ed48a` (`0` open PRs; PR `#1265` thermal 58mm/80mm `partyLabel`, `hideDue`, `opacity:1`, `>=9px` Bangla sub-label engine & PR `#1266` CAS token merged)
- **Design Constraint (Hard Rule — KISS + 100/100 HisabIQ Thermal & A4 Parity):** Reuse the single verified popup-free `printReceipt(...)` -> `InvoiceDocument` pipeline (already hardened in PR `#1265` for pure-black `#000` on `#fff`, `opacity: 1`, `>= 9px` on 58mm, dynamic `@page` roll height, `partyLabel`, and `hideDue`) across every transaction receipt type. Zero alternate print engines, zero popup windows, zero breaking schema changes (`ALTER TABLE` / `DROP` banned), and Cloudflare Workers Free-plan compatible D1 storage (no R2 dependency).

---

## 1. Locked Functional & Security Rules (`R01`–`R10`)

### A. Unified Branded A4 / 80mm / 58mm Transaction Receipts (`R01`–`R06`)

| Rule | Document Type | Locked Specification |
|---|---|---|
| **`R01`** | **Sales Return Slip (`Sales Return Slip / পণ্য ফেরত রসিদ`)** | Upgrade existing `buildSalesReturnReceiptProps` (`frontend/hisabiq-ui/src/utils/salesWorkflowRules.ts:224`) to match PR `#1265` thermal parity: set `partyLabel: { en: 'Customer', bn: 'ক্রেতা' }`, set `hideDue: true` (never print misleading `Due / বাকি` on a settled return), format all Taka amounts with thousands separators (`৳1,200.00`), show clear split breakdown (`Original Invoice`, `Due Reduced / দেনা সমন্বয়`, `Excess Refund / ফেরত`, `Delivery Deduction / ডেলিভারি কর্তন` when present, `Settlement`, `Account`), and expose explicit **`80mm`** and **`58mm`** thermal print buttons on Sales Return History rows in `Sales.tsx`. |
| **`R02`** | **Customer Payment Received Receipt (`Payment Receipt / টাকা জমার রসিদ`)** | Branded popup-free A4 / 80mm / 58mm receipt via `buildPartyPaymentReceiptProps` (`partyLabel: { en: 'Customer', bn: 'ক্রেতা' }`, `hideDue: true`). Shows receipt reference, date, customer name & phone, payment method(s) & account(s), settlement discount (if any), and clean balance summary lines (`Previous Due / পূর্বের বাকি`, `Amount Received / জমা`, `Settlement Discount / ছাড়` if `> 0`, `Updated Due / বর্তমান বাকি`, `Note / নোট`). Accessible both from the post-payment confirmation bar in `PartyDetail.tsx` / `PartyDetailResponsive.tsx` (beside `Send Payment Receipt SMS`) AND from per-row ledger `Print` action (`PartyLedgerRowActions.tsx`). |
| **`R03`** | **Supplier Payment Paid Receipt (`Supplier Payment Voucher / সরবরাহকারী পরিশোধ রসিদ`)** | Same unified builder (`partyLabel: { en: 'Supplier', bn: 'সরবরাহকারী' }`, `hideDue: true`) for Supplier due payments & refunds (`Previous Payable / পূর্বের দেনা`, `Amount Paid / পরিশোধ`, `Discount Received / প্রাপ্ত ছাড়` if `> 0`, `Updated Payable / বর্তমান দেনা`, payment method/account, reference/note). Accessible from post-payment bar and Supplier ledger row `Print` action. |
| **`R04`** | **Borrower Transaction Receipt (`Borrower Loan Receipt / ঋণগ্রহীতা লেনদেন রসিদ`)** | Branded A4 / 80mm / 58mm receipt via `buildFinanceTransactionReceiptProps` (`partyLabel: { en: 'Borrower', bn: 'ঋণগ্রহীতা' }`, `hideDue: true`) distinguishing `Borrower Debit` (`Loan Given / ঋণ প্রদান`) vs. `Borrower Credit` (`Loan Repayment Received / ঋণ ফেরত প্রাপ্তি`). Displays reference ID, date, borrower name & phone, transaction type, payment method/account, previous & updated receivable balance (when available), notes, and A4 signature lines. Accessible immediately after saving in `PartyFinanceDialog` / `PartyDetail*`, from Borrower ledger row `Print`, and from `Finance.tsx` transaction rows. |
| **`R05`** | **Lender Transaction Receipt (`Lender Loan Receipt / ঋণদাতা লেনদেন রসিদ`)** | Same unified builder (`partyLabel: { en: 'Lender', bn: 'ঋণদাতা' }`, `hideDue: true`) distinguishing `Lender Credit` (`Loan Received / ঋণ গ্রহণ`) vs. `Lender Debit` (`Loan Repaid / ঋণ পরিশোধ`). Displays reference ID, date, lender name & phone, payment method/account, previous & updated payable balance (when available), notes, and A4 signature lines. Accessible from `PartyDetail*` (post-save + ledger row `Print`) and `Finance.tsx`. |
| **`R06`** | **Owner Capital/Drawing & Expense Voucher Receipts (`Owner / মালিক` & `Payee / প্রাপক`)** | Reuse the same unified builder for `Owner Credit` (`Capital Deposit / মূলধন জমা`), `Owner Debit` (`Owner Drawing / মালিকের উত্তোলন`), and Expense Vouchers (`Expense Voucher / খরচের ভাউচার`, `partyLabel: { en: 'Payee', bn: 'প্রাপক' }`, category, payment method/account, notes) so every cash/bank voucher across the ERP has identical A4 / 80mm / 58mm popup-free thermal parity. |

### B. Party Profile Picture Upload (`R07`–`R10`)

| Rule | Area | Locked Specification |
|---|---|---|
| **`R07`** | **Additive D1 Storage (`0043_owner_party_profile_photos.sql`)** | Create strictly additive, idempotent `STRICT` Shop D1 table `owner_party_profile_photos (party_id TEXT PRIMARY KEY NOT NULL REFERENCES parties(party_id) ON DELETE RESTRICT, photo_data_url TEXT NOT NULL, mime_type TEXT NOT NULL CHECK(mime_type IN ('image/jpeg','image/png','image/webp')), byte_size INTEGER NOT NULL CHECK(byte_size BETWEEN 1 AND 98304), updated_at_ms INTEGER NOT NULL CHECK(updated_at_ms > 0)) STRICT` (zero `ALTER TABLE`, zero `DROP`). Fits Cloudflare Workers Free plan D1 limits with zero R2 cost and survives offline IndexedDB cache sync. |
| **`R08`** | **Dedicated Photo Endpoint, Body Limit & RBAC (`POST /api/owner/parties/photo`)** | Existing `limitBody` on `m03-owner-redemption-worker.js` is strictly `10 KB` (`10240` bytes), so base64 images MUST NOT be stuffed into generic `POST /api/owner/parties` or `/update` payloads. Add dedicated `POST /api/owner/parties/photo` with its own scoped `bodyLimit({ maxSize: 160 * 1024 })` (matching `m05-owner-import-drafts-routes.ts`'s pattern), mapped explicitly to `{ ownerOnly: false, module: 'parties', action: 'edit' }` in `src/auth/m04-staff-rbac-policy.ts`. Accepts `{ partyId, photoDataUrl }` (`''` or `null` clears the photo). |
| **`R09`** | **Strict Security & XSS Validation (Server + Client)** | Reject SVG (`image/svg+xml`), HTML, JavaScript URLs, external HTTP URLs, malformed base64, and payloads `> 96 KB` (`98,304` decoded/data-URI bytes) server-side with `400 INVALID_PHOTO`. Verify magic-byte prefix or strict regex `^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+=*$` and SQL-time Shop ownership (`auth.sql` + `EXISTS(SELECT 1 FROM parties WHERE party_id = ?)`). Client-side `<PartyAvatar>` sanitizes `image` identically before rendering `<img src>`. |
| **`R10`** | **Client-Side 256×256 Compression & Seamless UI Integration** | Add a clean compact Profile Photo picker + Remove button to `PartyEditorDialog.tsx` that automatically center-crops and compresses any chosen image via HTML5 `<canvas>` to `256×256` `image/webp` (fallback `image/jpeg` quality `0.82`), typically `8–25 KB` (`<< 96 KB`). Hydrate `photoDataUrl` into `Party.image` in `m03-owner-parties-read.ts` -> `shererp-live-store.ts` so existing `<PartyAvatar image={p.image} />` in `PartyDirectory*`, `PartyDetail*`, and mobile sheets renders immediately with zero layout shift. |

---

## 2. Verified Codebase Findings (`main@874ed48a`)

### `SB-RECEIPT-F01` (High) — Sales Return Slip Lacks `hideDue`, Split Formatting & Thermal `80mm`/`58mm` Row Triggers
- **Evidence:** `frontend/hisabiq-ui/src/utils/salesWorkflowRules.ts:224–264` (`buildSalesReturnReceiptProps`) omits `partyLabel` and `hideDue`, passes unformatted note lines without Due-Reduction / Excess-Refund / Delivery-Deduction breakdown, and `frontend/hisabiq-ui/src/pages/Sales.tsx:121–132` (`printReturn`) does not expose direct `80mm` / `58mm` buttons on Return History rows.

### `SB-RECEIPT-F02` (High) — Missing Branded Thermal Receipts for Customer/Supplier Payments, Borrower, Lender, Owner & Expense Vouchers
- **Evidence:**
  - `frontend/hisabiq-ui/src/components/parties/PartyDetailResponsive.tsx:146–175, 598` and `PartyDetail.tsx:133–160, 443` only offer `Send Payment Receipt SMS` after recording a party payment; no A4/80mm/58mm `Print Receipt` button exists post-payment or on individual ledger rows (`doRowAction`).
  - `frontend/hisabiq-ui/src/pages/Finance.tsx` has zero print/receipt triggers for `Borrower Debit/Credit`, `Lender Credit/Debit`, or `Owner Credit/Debit` transactions.
  - `frontend/hisabiq-ui/src/components/accounts/VoucherActionDialog.tsx:171–177` only prints an A4 DOM clone (`printElement`) with no `80mm`/`58mm` thermal receipt option.

### `SB-RECEIPT-F03` (High) — `limitBody` (`10 KB`) Blocks Base64 Photos on Generic Party Routes & No D1 Photo Table Exists
- **Evidence:**
  - `src/m03-owner-redemption-worker.js` defines `const limitBody = bodyLimit({ maxSize: 10240 })`.
  - `staging-migrations/shop-owner-write/0026_owner_party_profiles.sql` stores only `(party_id, name_bn, notes, updated_at_ms)` in `owner_party_profiles`.
  - `src/auth/m04-staff-rbac-policy.ts:264–281` does not yet explicitly map `/api/owner/parties/photo` to `parties:edit` (would fall through to `parties:add`).

### `SB-RECEIPT-F04` (Medium) — `PartyEditorDialog.tsx` Has No Profile Picture Picker Despite Existing `<PartyAvatar image={p.image} />` Support
- **Evidence:**
  - `frontend/hisabiq-ui/src/components/PartyAvatar.tsx`, `PartyDirectory.tsx:94`, `PartyDirectoryResponsive.tsx:99`, `PartyDetail.tsx:243`, `PartyDetailResponsive.tsx:349`, and `PartyEditorDialog.tsx:30` already accept `party.image`, but `PartyEditorDialog.tsx` renders zero file input / photo uploader / remove control and `shererp-live-store.ts` never hydrates or persists `party.image`.

---

## 3. Scoped Execution Wave (`SB-RECEIPT-01` – `SB-RECEIPT-05`)

| Ticket | Scope & File Ownership | Dependencies |
|---|---|---|
| **`SB-RECEIPT-01`** | Locked specification & codebase findings (`docs/super-board/findings/collect-2026-12-30-receipts-and-party-photos.md`) — **this PR** | `main@874ed48a` |
| **`SB-RECEIPT-02`** | **Unified Branded A4 / 80mm / 58mm Transaction Receipts (Frontend Only):** `transactionReceiptRules.ts`, `salesWorkflowRules.ts` (`hideDue` + formatted split), `Sales.tsx` (`80mm`/`58mm` return buttons), `PartyDetail.tsx` & `PartyDetailResponsive.tsx` (post-payment/finance print bar + ledger row `Print` A4/80mm/58mm), `Finance.tsx` & `Expenses.tsx` (Borrower / Lender / Owner / Expense print buttons), unit tests (`tests/m08-transaction-receipts-rules.test.mjs`), and GitHub Actions Playwright 58mm/80mm + 1440px/390px QA | `SB-RECEIPT-01` |
| **`SB-RECEIPT-03`** | **Party Profile Picture Backend (Backend Only):** Additive migration `staging-migrations/shop-owner-write/0043_owner_party_profile_photos.sql`, strict image validator + `upsertOwnerPartyPhoto` in `src/db/m03-owner-parties-write.ts`, `photoDataUrl` overlay in `src/db/m03-owner-parties-read.ts`, `POST /api/owner/parties/photo` (`160 KB` `bodyLimit`) in `src/modules/m03-owner-parties-routes.ts`, explicit `parties:edit` RBAC in `src/auth/m04-staff-rbac-policy.ts`, and real-D1 unit/security/cross-shop tests (`tests/m03-owner-party-photos-d1.test.mjs`) | `SB-RECEIPT-01` |
| **`SB-RECEIPT-04`** | **Party Profile Picture Frontend (Frontend Only):** Client-side `256×256` canvas image compressor (`frontend/hisabiq-ui/src/utils/partyPhotoUpload.ts`), upload/preview/remove UI in `PartyEditorDialog.tsx`, strict `data:image/(jpeg|png|webp)` guard in `PartyAvatar.tsx`, live hydration & persistence in `shererp-live-store.ts`, unit tests + Playwright 1440px/390px visual QA | `SB-RECEIPT-03` |
| **`SB-RECEIPT-05`** | **Owner-Gated Remote Shop D1 `0043` Cutover & `PROJECT.md` Handoff:** Local double-apply dry-run, pre-/post-Time Travel bookmarks on active remote Shop D1 databases, live smoke check, and `PROJECT.md` snapshot update | `SB-RECEIPT-02..04` + explicit Owner Approval |

---

## 4. Mandatory Test & QA Matrix

1. **Receipt Unit & Parity Tests (`tests/m08-transaction-receipts-rules.test.mjs`):**
   - Sales Return Slip (`Customer / ক্রেতা`, `hideDue: true`, formatted Due Reduced / Excess Refund / Delivery Deduction).
   - Customer Payment Received & Supplier Payment Paid receipts (`Previous Due`, `Paid`, `Discount`, `Updated Due`, `hideDue: true`).
   - Borrower (`Loan Given` vs. `Repayment Received`), Lender (`Loan Taken` vs. `Repayment Paid`), Owner (`Capital Deposit` vs. `Owner Drawing`), and Expense Voucher receipts with exact bilingual `partyLabel` and thousands separators.
2. **Backend Party Photo Security & Real-D1 Tests (`tests/m03-owner-party-photos-d1.test.mjs`):**
   - `0043_owner_party_profile_photos.sql` double-apply idempotency & zero `ALTER`/`DROP`.
   - Valid `jpeg`/`png`/`webp` upload, readback in `readOwnerParties`, overwrite, and clear (`''`/`null`).
   - Fail-closed rejection (`400`) of SVG (`image/svg+xml`), `javascript:`, `https://`, malformed base64, and `> 96 KB` payloads.
   - RBAC (`parties:edit` required; `parties:view`-only Staff gets `403`) and two-DB cross-shop isolation.
3. **Browser & Thermal Print Visual QA (GitHub Actions Playwright):**
   - 58mm & 80mm `@media print` verification (`0` non-black, `0` low-opacity, `0` sub-9px, `0px` overflow) for Sales Return, Customer Payment, Borrower, and Lender receipts.
   - `1440×900` & `390×844` Light/Dark screenshots of `PartyEditorDialog` photo upload + `<PartyAvatar>` rendering in directory & detail views.

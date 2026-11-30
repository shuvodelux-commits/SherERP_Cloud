// Preserve frozen legacy/source/bank.html for GAS and patch only the private Owner build.
const HAS_MORE_NOTICE_HTML = `<div class="card" id="bnkLedHasMoreNotice" role="status" aria-live="polite" style="margin-bottom:18px; border-left:3px solid var(--hds-info, #1e56d3);" hidden>
    <h3 style="font-size:14px; margin-bottom:4px;">Showing latest 1,000 entries <span class="bn-hint" style="display:inline;">— সর্বশেষ ১,০০০টি এন্ট্রি দেখানো হচ্ছে</span></h3>
    <p style="font-size:12px; margin:0; color:var(--color-text-muted);">
      Older transactions exist for this account. Narrow the <strong>From</strong> / <strong>To</strong> date range above to inspect earlier entries; running balances already include all prior transactions.
    </p>
  </div>`;

export function patchOwnerBankLedger(html) {
  if (typeof html !== 'string') throw new TypeError('Missing compiled Owner HTML for Bank Ledger patch');
  if (html.includes('id="bnkLedHasMoreNotice"')) {
    throw new Error('Owner Bank Ledger hasMore notice already installed');
  }

  const openingCardEnd = `      in the Google Sheet once to add it. Balances are correct either way — this is about the audit trail being complete.
    </p>
  </div>`;
  if (html.split(openingCardEnd).length !== 2) {
    throw new Error('Original Bank Ledger opening card boundary changed');
  }
  html = html.replace(openingCardEnd, openingCardEnd + '\n\n  ' + HAS_MORE_NOTICE_HTML);

  const ledgerBlockOld = `      document.getElementById('bnkLedOpening').textContent = formatMoney(d.openingBalance);
      document.getElementById('bnkLedIn').textContent = formatMoney(d.totalCredit);
      document.getElementById('bnkLedOut').textContent = formatMoney(d.totalDebit);
      document.getElementById('bnkLedClosing').textContent = formatMoney(d.closingBalance);

      document.getElementById('bnkLedIntegrityCard').hidden = d.integrity.balanced;
      if (!d.integrity.balanced) {
        document.getElementById('bnkLedComputed').textContent = formatMoney(d.integrity.computedBalance);
        document.getElementById('bnkLedStored').textContent = formatMoney(d.integrity.storedBalance);
        document.getElementById('bnkLedDrift').textContent = formatMoney(d.integrity.drift);
      }
      document.getElementById('bnkLedOpeningCard').hidden = d.integrity.hasOpeningRow;`;

  const ledgerBlockNew = `      var entries = Array.isArray(d.entries) ? d.entries : [];
      var totalIn = typeof d.totalCredit === 'number'
        ? d.totalCredit
        : entries.reduce(function (sum, item) { return sum + (Number(item.credit) || 0); }, 0);
      var totalOut = typeof d.totalDebit === 'number'
        ? d.totalDebit
        : entries.reduce(function (sum, item) { return sum + (Number(item.debit) || 0); }, 0);
      document.getElementById('bnkLedOpening').textContent = formatMoney(d.openingBalance);
      document.getElementById('bnkLedIn').textContent = formatMoney(totalIn);
      document.getElementById('bnkLedOut').textContent = formatMoney(totalOut);
      document.getElementById('bnkLedClosing').textContent = formatMoney(d.closingBalance);

      var integrity = d && d.integrity && typeof d.integrity === 'object'
        ? d.integrity
        : { balanced: true, hasOpeningRow: true };
      document.getElementById('bnkLedIntegrityCard').hidden = integrity.balanced !== false;
      if (integrity.balanced === false) {
        document.getElementById('bnkLedComputed').textContent = formatMoney(integrity.computedBalance);
        document.getElementById('bnkLedStored').textContent = formatMoney(integrity.storedBalance);
        document.getElementById('bnkLedDrift').textContent = formatMoney(integrity.drift);
      }
      document.getElementById('bnkLedOpeningCard').hidden = integrity.hasOpeningRow !== false;
      var hasMoreNotice = document.getElementById('bnkLedHasMoreNotice');
      if (hasMoreNotice) hasMoreNotice.hidden = d.hasMore !== true;`;

  if (html.split(ledgerBlockOld).length !== 2) {
    throw new Error('Original Bank Ledger render boundary changed');
  }
  return html.replace(ledgerBlockOld, ledgerBlockNew);
}

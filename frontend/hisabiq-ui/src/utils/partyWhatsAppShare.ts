/**
 * 1-click WhatsApp Party Statement formatter & URL builder (client-side, zero API fees).
 * Normalizes Bangladesh mobile numbers (including Bangla digits ০-৯) for https://wa.me/ links.
 */

export interface PartyWhatsAppStatementRow {
  date: string;
  particulars: string;
  debit?: number;
  credit?: number;
  balance?: number;
}

export interface PartyWhatsAppStatementInput {
  businessName: string;
  partyName: string;
  partyPhone?: string | null;
  relationship?: 'Customer' | 'Supplier' | string;
  from: string;
  to: string;
  openingBalance: number;
  periodDebit: number;
  periodCredit: number;
  closingBalance: number;
  rows?: readonly PartyWhatsAppStatementRow[];
  language?: 'en' | 'bn';
  maxRows?: number;
}

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const MAX_WHATSAPP_TEXT_CHARS = 1800;

function toLatinDigits(raw: string): string {
  return raw.replace(/[০-৯]/g, d => String(BN_DIGITS.indexOf(d)));
}

/**
 * Normalizes a Bangladesh mobile number to international digits without '+' (8801XXXXXXXXX).
 * Returns null when empty or invalid so callers can fall back to the WhatsApp contact picker.
 */
export function normalizeBdWhatsAppPhone(raw?: string | null): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const cleaned = toLatinDigits(raw).trim().replace(/[\s\-()]/g, '');
  if (/^\+?8801[3-9]\d{8}$/.test(cleaned)) {
    return cleaned.replace(/^\+/, '');
  }
  if (/^01[3-9]\d{8}$/.test(cleaned)) {
    return `88${cleaned}`;
  }
  if (/^1[3-9]\d{8}$/.test(cleaned)) {
    return `880${cleaned}`;
  }
  return null;
}

export function formatTakaPlain(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const abs = Math.abs(safe);
  const hasFraction = Math.round(abs * 100) % 100 !== 0;
  const formatted = abs.toLocaleString('en-IN', {
    minimumFractionDigits: hasFraction ? 2 : 0,
    maximumFractionDigits: 2,
  });
  return `${safe < 0 ? '-' : ''}৳${formatted}`;
}

export function buildPartyStatementWhatsAppText(input: PartyWhatsAppStatementInput): string {
  const isBn = input.language === 'bn';
  const maxRows = Math.max(0, Math.min(25, Math.trunc(input.maxRows ?? 8)));
  const shop = input.businessName.trim() || 'HisabIQ';
  const party = input.partyName.trim() || (isBn ? 'পার্টি' : 'Party');
  const period = `${input.from || '—'} → ${input.to || '—'}`;
  const closing = Number.isFinite(input.closingBalance) ? input.closingBalance : 0;
  const balanceNote =
    closing > 0
      ? isBn
        ? 'বাকি'
        : 'Due'
      : closing < 0
        ? isBn
          ? 'অগ্রিম'
          : 'Advance'
        : isBn
          ? 'পরিশোধিত'
          : 'Settled';

  const lines: string[] = isBn
    ? [
        `*${shop}*`,
        `পার্টি স্টেটমেন্ট: *${party}*`,
        `সময়কাল: ${period}`,
        `────────────────`,
        `শুরুর জের: ${formatTakaPlain(input.openingBalance)}`,
        `মোট বিল/বিক্রি: ${formatTakaPlain(input.periodDebit)}`,
        `মোট জমা/পরিশোধ: ${formatTakaPlain(input.periodCredit)}`,
        `*শেষ জের: ${formatTakaPlain(Math.abs(closing))} (${balanceNote})*`,
      ]
    : [
        `*${shop}*`,
        `Party Statement: *${party}*`,
        `Period: ${period}`,
        `────────────────`,
        `Opening Balance: ${formatTakaPlain(input.openingBalance)}`,
        `Total Debit: ${formatTakaPlain(input.periodDebit)}`,
        `Total Credit: ${formatTakaPlain(input.periodCredit)}`,
        `*Closing Balance: ${formatTakaPlain(Math.abs(closing))} (${balanceNote})*`,
      ];

  const rows = Array.isArray(input.rows) ? input.rows : [];
  if (rows.length > 0 && maxRows > 0) {
    const shown = rows.slice(-maxRows);
    const hiddenCount = rows.length - shown.length;
    lines.push('');
    lines.push(isBn ? '*সাম্প্রতিক লেনদেন:*' : '*Recent Transactions:*');
    if (hiddenCount > 0) {
      lines.push(
        isBn
          ? `(+ আরও ${hiddenCount}টি লেনদেন সম্পূর্ণ PDF স্টেটমেন্টে আছে)`
          : `(+ ${hiddenCount} earlier entries in full PDF statement)`,
      );
    }
    for (const row of shown) {
      const debit = Number(row.debit ?? 0);
      const credit = Number(row.credit ?? 0);
      const amt =
        debit > 0
          ? `+${formatTakaPlain(debit)}`
          : credit > 0
            ? `-${formatTakaPlain(credit)}`
            : formatTakaPlain(0);
      const note = String(row.particulars || '').trim().slice(0, 42);
      lines.push(`• ${row.date}: ${note} (${amt})`);
    }
  }

  lines.push('');
  lines.push(isBn ? 'HisabIQ থেকে পাঠানো হয়েছে' : 'Sent via HisabIQ');

  const fullText = lines.join('\n');
  if (fullText.length <= MAX_WHATSAPP_TEXT_CHARS) {
    return fullText;
  }
  return `${fullText.slice(0, MAX_WHATSAPP_TEXT_CHARS - 1).trimEnd()}…`;
}

export function buildPartyStatementWhatsAppUrl(input: PartyWhatsAppStatementInput): {
  url: string;
  text: string;
  phone: string | null;
} {
  const phone = normalizeBdWhatsAppPhone(input.partyPhone);
  const text = buildPartyStatementWhatsAppText(input);
  const base = phone ? `https://wa.me/${phone}` : 'https://wa.me/';
  return {
    url: `${base}?text=${encodeURIComponent(text)}`,
    text,
    phone,
  };
}

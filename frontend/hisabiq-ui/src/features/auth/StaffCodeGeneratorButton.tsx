import { useState } from 'react';
import { normalizeBdWhatsAppPhone } from '../../utils/partyWhatsAppShare';

export interface StaffCodeResult {
  code: string;
  shopId: string;
  shopName: string;
  mobile: string;
  expiresInSeconds: number;
  whatsappText: string;
}

export interface StaffCodeGeneratorButtonProps {
  mobile: string;
  staffName?: string;
  disabled?: boolean;
  onGenerated?: (result: StaffCodeResult) => void;
}

/**
 * 1-tap "Get 6-Digit Code" + "Copy for WhatsApp" action for Shop Owners in Settings -> Team.
 * Calls POST /api/owner/staff/code (same-origin authenticated Owner session) so staff can
 * activate or reset their password using only Mobile + 6-digit code (zero Shop UUID).
 */
export function StaffCodeGeneratorButton({
  mobile,
  staffName,
  disabled = false,
  onGenerated,
}: StaffCodeGeneratorButtonProps) {
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<StaffCodeResult | null>(null);

  async function handleGenerate() {
    setError('');
    setCopied(false);
    setLoading(true);
    try {
      const res = await fetch('/api/owner/staff/code', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ mobile }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.success !== true || !json?.data?.code) {
        setError(json?.message || 'Could not generate 6-digit code.');
        return;
      }
      const next = json.data as StaffCodeResult;
      setResult(next);
      onGenerated?.(next);
    } catch {
      setError('Network error. Please try again.');
    } finally {
      setLoading(false);
    }
  }

  async function handleCopy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.whatsappText || result.code);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Copy failed. Please copy the 6-digit code manually.');
    }
  }

  function handleWhatsApp() {
    if (!result) return;
    const phone = normalizeBdWhatsAppPhone(result.mobile || mobile);
    const text = encodeURIComponent(result.whatsappText || result.code);
    const url = phone ? `https://wa.me/${phone}?text=${text}` : `https://wa.me/?text=${text}`;
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  return (
    <div className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        disabled={disabled || loading || !mobile.trim()}
        onClick={handleGenerate}
        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
        aria-label={staffName ? `Get 6-digit code for ${staffName}` : 'Get 6-digit staff code'}
      >
        {loading ? 'Generating…' : result ? 'New 6-Digit Code' : 'Get 6-Digit Code'}
      </button>

      {result && (
        <div className="inline-flex flex-wrap items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs text-emerald-900">
          <span className="font-mono text-sm font-bold tracking-[0.2em]" data-testid="staff-6digit-code">
            {result.code}
          </span>
          <span className="text-[11px] text-emerald-700">10m</span>
          <button
            type="button"
            onClick={handleWhatsApp}
            className="inline-flex items-center gap-1 rounded bg-[#16A34A] px-2 py-0.5 text-[11px] font-semibold text-white transition-colors hover:bg-[#15803D]"
            aria-label={staffName ? `Send 6-digit code to ${staffName} on WhatsApp` : 'Send 6-digit code on WhatsApp'}
          >
            WhatsApp
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="rounded border border-emerald-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-emerald-800 transition-colors hover:bg-emerald-100"
          >
            {copied ? 'Copied ✓' : 'Copy for WhatsApp'}
          </button>
        </div>
      )}

      {error && (
        <span role="alert" className="text-xs font-medium text-red-700">
          {error}
        </span>
      )}
    </div>
  );
}

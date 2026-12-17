import { useCallback, useEffect, useState } from 'react';
import {
  approvePlatformSignup,
  fetchPlatformSignups,
  rejectPlatformSignup,
  type PlatformSignupRequest,
} from '../../../data/platform-live-store';

/**
 * Live Super Admin Approval Queue card for `magic-saas` Control Center.
 * Uses strictly same-origin `/api/platform/signups/*` calls — zero mock arrays
 * and zero hardcoded domains.
 */
export function LiveApprovalQueueCard() {
  const [filter, setFilter] = useState<'PENDING' | 'APPROVED' | 'REJECTED'>('PENDING');
  const [items, setItems] = useState<PlatformSignupRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const reload = useCallback(async (nextFilter: 'PENDING' | 'APPROVED' | 'REJECTED' = filter) => {
    setLoading(true);
    const res = await fetchPlatformSignups(nextFilter);
    setLoading(false);
    if (!res.ok) {
      setItems([]);
      setNotice({ kind: 'err', text: res.message || 'Could not load signup approvals.' });
      return;
    }
    setItems(res.data?.signups ?? []);
  }, [filter]);

  useEffect(() => {
    void reload(filter);
  }, [filter, reload]);

  const onApprove = async (item: PlatformSignupRequest) => {
    setBusyId(item.signupId);
    setNotice(null);
    const res = await approvePlatformSignup(item.signupId);
    setBusyId(null);
    if (!res.ok) {
      setNotice({ kind: 'err', text: res.message || 'Approval failed.' });
      return;
    }
    setNotice({
      kind: 'ok',
      text: `Approved ${item.businessName} (Shop ID: ${res.data?.shopId ?? 'created'}).`,
    });
    await reload(filter);
  };

  const onReject = async (item: PlatformSignupRequest) => {
    setBusyId(item.signupId);
    setNotice(null);
    const res = await rejectPlatformSignup(item.signupId, 'Rejected from Control Center');
    setBusyId(null);
    if (!res.ok) {
      setNotice({ kind: 'err', text: res.message || 'Rejection failed.' });
      return;
    }
    setNotice({ kind: 'ok', text: `Rejected application for ${item.businessName}.` });
    await reload(filter);
  };

  return (
    <section
      aria-label="Live Business Approval Queue"
      className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Business Signup Approvals</h2>
          <p className="text-xs text-slate-500">
            Approve to provision a dedicated Shop D1 and activate Owner Gmail sign-in.
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {(['PENDING', 'APPROVED', 'REJECTED'] as const).map(tab => (
            <button
              key={tab}
              type="button"
              onClick={() => setFilter(tab)}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                filter === tab
                  ? 'bg-teal-700 text-white'
                  : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              {tab}
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <div
          role="status"
          className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
            notice.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-rose-200 bg-rose-50 text-rose-800'
          }`}
        >
          {notice.text}
        </div>
      )}

      <div className="mt-3 space-y-2">
        {loading ? (
          <p className="py-6 text-center text-xs text-slate-500">Loading applications…</p>
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-xs text-slate-500">
            No {filter.toLowerCase()} business signup applications.
          </p>
        ) : (
          items.map(item => (
            <div
              key={item.signupId}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 p-3"
            >
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900">{item.businessName}</span>
                  <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                    {item.businessCategory}
                  </span>
                  {item.trialDays != null && item.trialDays > 0 && (
                    <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-800">
                      {item.trialDays}-Day Free Trial
                    </span>
                  )}
                  {item.source && (
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-600">
                      {item.source === 'interactive-demo' ? 'From Demo' : item.source}
                    </span>
                  )}
                </div>
                <p className="mt-0.5 text-xs text-slate-500">
                  {item.gmail} · {item.mobileKey}
                  {item.shopId ? ` · Shop ${item.shopId}` : ''}
                </p>
              </div>
              {item.status === 'PENDING' && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busyId === item.signupId}
                    onClick={() => void onApprove(item)}
                    className="rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-semibold text-white hover:bg-teal-800 disabled:opacity-60"
                  >
                    Approve &amp; Provision D1
                  </button>
                  <button
                    type="button"
                    disabled={busyId === item.signupId}
                    onClick={() => void onReject(item)}
                    className="rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-60"
                  >
                    Reject
                  </button>
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </section>
  );
}

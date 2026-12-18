import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Clock, RefreshCw, XCircle } from 'lucide-react';
import {
  approvePlatformSignup,
  fetchPlatformSignups,
  rejectPlatformSignup,
  type PlatformSignupRequest,
} from '../../../data/platform-live-store';

type FilterTab = 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';

/**
 * Live Super Admin Business Approval Queue card for the `magic-saas` MVP
 * Control Center. Communicates exclusively with same-origin `/api/platform/*`
 * routes protected by the Super Admin Google + TOTP session cookie.
 */
export function LiveApprovalQueueCard() {
  const [filter, setFilter] = useState<FilterTab>('PENDING');
  const [items, setItems] = useState<PlatformSignupRequest[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchPlatformSignups();
      if (res.status === 401) {
        setNotice({ kind: 'err', text: 'Super Admin session required. Please sign in again.' });
        setItems([]);
      } else {
        setItems(res.signups);
      }
    } catch {
      setNotice({ kind: 'err', text: 'Could not reach platform signup queue.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const visible = filter === 'ALL' ? items : items.filter(item => item.status === filter);
  const pendingCount = items.filter(item => item.status === 'PENDING').length;

  const onApprove = async (item: PlatformSignupRequest) => {
    setBusyId(item.signupId);
    setNotice(null);
    try {
      const res = await approvePlatformSignup(item.signupId);
      if (!res.ok || !res.data) {
        setNotice({ kind: 'err', text: `Could not approve ${item.businessName} (HTTP ${res.status}).` });
      } else {
        setNotice({
          kind: 'ok',
          text: `Approved ${item.businessName} (Shop ID: ${res.data.shopId}, Mode: ${res.data.provisioningMode}).`,
        });
        await load();
      }
    } finally {
      setBusyId(null);
    }
  };

  const onReject = async (item: PlatformSignupRequest) => {
    setBusyId(item.signupId);
    setNotice(null);
    try {
      const res = await rejectPlatformSignup(item.signupId, 'Declined during review');
      if (!res.ok) {
        setNotice({ kind: 'err', text: `Could not reject ${item.businessName} (HTTP ${res.status}).` });
      } else {
        setNotice({ kind: 'ok', text: `Rejected ${item.businessName}.` });
        await load();
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <section className="rounded-xl border border-ink-100 bg-white p-4 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-ink-100 pb-3">
        <div>
          <h2 className="text-[15px] font-semibold text-ink">
            Business Signup Approvals
            {pendingCount > 0 ? (
              <span className="ml-2 inline-flex items-center rounded-full bg-teal-50 px-2 py-0.5 text-xs font-medium text-teal-800">
                {pendingCount} pending
              </span>
            ) : null}
          </h2>
          <p className="text-xs text-ink-500">
            Review new business applications, provision an isolated shop database, and email the owner.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-ink-200 px-3 py-1.5 text-xs font-medium text-ink hover:bg-ink-50 disabled:opacity-60"
        >
          <RefreshCw className={`size-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5">
        {(['PENDING', 'APPROVED', 'REJECTED', 'ALL'] as const).map(tab => (
          <button
            key={tab}
            type="button"
            onClick={() => setFilter(tab)}
            className={`rounded-md px-2.5 py-1 text-xs font-medium ${
              filter === tab
                ? 'bg-teal-700 text-white'
                : 'bg-ink-50 text-ink-600 hover:bg-ink-100'
            }`}
          >
            {tab}
          </button>
        ))}
      </div>

      {notice ? (
        <div
          role="status"
          className={`mt-3 rounded-lg border px-3 py-2 text-xs ${
            notice.kind === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-700'
          }`}
        >
          {notice.text}
        </div>
      ) : null}

      <div className="mt-3 divide-y divide-ink-100">
        {visible.length === 0 ? (
          <p className="py-6 text-center text-xs text-ink-500">
            {loading ? 'Loading applications…' : `No applications in ${filter}.`}
          </p>
        ) : (
          visible.map(item => (
            <div key={item.signupId} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[13px] font-semibold text-ink">{item.businessName}</span>
                  <span className="rounded bg-ink-50 px-1.5 py-0.5 text-[11px] font-medium text-ink-600">
                    {item.businessCategory}
                  </span>
                  {item.trialDays != null && item.trialDays > 0 ? (
                    <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[11px] font-semibold text-teal-800">
                      {item.trialDays}-Day Free Trial
                    </span>
                  ) : null}
                  {item.source ? (
                    <span className="rounded bg-ink-50 px-1.5 py-0.5 text-[11px] font-medium text-ink-600">
                      {item.source === 'interactive-demo' ? 'From Demo' : item.source}
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 text-xs text-ink-500">
                  {item.gmail} · {item.mobile}
                  {item.shopId ? ` · Shop ${item.shopId}` : ''}
                </p>
              </div>
              <div className="flex items-center gap-2">
                {item.status === 'PENDING' ? (
                  <>
                    <button
                      type="button"
                      disabled={busyId === item.signupId}
                      onClick={() => void onApprove(item)}
                      className="inline-flex items-center gap-1 rounded-lg bg-teal-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-teal-800 disabled:opacity-60"
                    >
                      <CheckCircle2 className="size-3.5" />
                      Approve
                    </button>
                    <button
                      type="button"
                      disabled={busyId === item.signupId}
                      onClick={() => void onReject(item)}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60"
                    >
                      <XCircle className="size-3.5" />
                      Reject
                    </button>
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-ink-500">
                    <Clock className="size-3.5" />
                    {item.status}
                  </span>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </section>
  );
}

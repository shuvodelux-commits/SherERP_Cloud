/**
 * M15-W2: Topbar In-App Notification Bell & Popover (Issue #1196).
 *
 * Displays unread Demo registrations, Trial signups, and Follow-up reminders
 * scoped per-admin (`POST /api/platform/saas/notifications/list` & `mark-read`).
 * Strict CSP compliant (zero inline styles), keyboard accessible (Escape closes).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, CalendarClock, CheckCheck, Sparkles, UserPlus } from 'lucide-react';
import { Badge, Button } from '../AdminUi';
import { formatAdminDateTime } from '../adminApi';
import {
  fetchAdminNotifications,
  markAdminNotificationsRead,
  type AdminNotificationItem,
} from '../crmApi';
import { adminToast as toast } from '../AdminToast';

export function NotificationBell({
  initialUnreadCount = 0,
  onUnreadChange,
}: {
  readonly initialUnreadCount?: number;
  readonly onUnreadChange?: (count: number) => void;
}) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [unreadCount, setUnreadCount] = useState(initialUnreadCount);
  const [demoDbConnected, setDemoDbConnected] = useState(true);
  const [items, setItems] = useState<AdminNotificationItem[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setUnreadCount(initialUnreadCount);
  }, [initialUnreadCount]);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminNotifications({ limit: 25 });
      if (res.ok && res.data) {
        setItems(res.data.notifications || []);
        setUnreadCount(res.data.unreadCount ?? 0);
        setDemoDbConnected(res.data.demoDbConnected !== false);
        onUnreadChange?.(res.data.unreadCount ?? 0);
      }
    } finally {
      setLoading(false);
    }
  }, [onUnreadChange]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onOutside);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onOutside);
    };
  }, [open]);

  const onToggle = () => {
    const next = !open;
    setOpen(next);
    if (next) void loadNotifications();
  };

  const onMarkAllRead = async () => {
    setBusy(true);
    try {
      const res = await markAdminNotificationsRead({ markAll: true });
      if (!res.ok || !res.data) {
        toast.error(res.error || 'Could not mark notifications read');
        return;
      }
      const now = Date.now();
      setItems((prev) => prev.map((n) => (n.readAtMs ? n : { ...n, readAtMs: now })));
      setUnreadCount(res.data.unreadCount ?? 0);
      onUnreadChange?.(res.data.unreadCount ?? 0);
    } finally {
      setBusy(false);
    }
  };

  const onSelectItem = async (item: AdminNotificationItem) => {
    if (!item.readAtMs) {
      const res = await markAdminNotificationsRead({ notificationIds: [item.notificationId] });
      if (res.ok && res.data) {
        const now = Date.now();
        setItems((prev) =>
          prev.map((n) => (n.notificationId === item.notificationId ? { ...n, readAtMs: now } : n)),
        );
        setUnreadCount(res.data.unreadCount ?? 0);
        onUnreadChange?.(res.data.unreadCount ?? 0);
      }
    }
    setOpen(false);
    if (item.leadId) {
      navigate('/saas/crm', { state: { openLeadId: item.leadId } });
    } else if (item.shopId) {
      navigate(`/saas/tenants/${item.shopId}`);
    } else {
      navigate('/saas/crm');
    }
  };

  const kindIcon = (kind: AdminNotificationItem['kind']) => {
    if (kind === 'NEW_DEMO_LEAD') return <Sparkles aria-hidden="true" className="size-4 text-teal-600" />;
    if (kind === 'NEW_TRIAL_SIGNUP') return <UserPlus aria-hidden="true" className="size-4 text-info" />;
    return <CalendarClock aria-hidden="true" className="size-4 text-warning" />;
  };

  const kindTone = (kind: AdminNotificationItem['kind']) => {
    if (kind === 'NEW_DEMO_LEAD') return 'teal' as const;
    if (kind === 'NEW_TRIAL_SIGNUP') return 'info' as const;
    return 'warning' as const;
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        data-notification-bell=""
        aria-label={`Notifications${unreadCount > 0 ? `, ${unreadCount} unread` : ''}`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={onToggle}
        className="hisabiq-button hisabiq-btn-tactile relative grid size-9 shrink-0 place-items-center rounded-md border border-border bg-card text-ink-600 hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      >
        <Bell aria-hidden="true" className="size-4" />
        {unreadCount > 0 && (
          <span
            data-notification-badge=""
            className="absolute -right-1 -top-1 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-semibold leading-none text-white"
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="In-app notifications"
          data-notification-popover=""
          className="admin-popover-enter fixed inset-x-3 top-16 z-50 flex max-h-[75vh] flex-col overflow-hidden rounded-xl border border-ink-100 bg-card shadow-pop sm:absolute sm:inset-x-auto sm:right-0 sm:top-11 sm:w-96"
        >
          <div className="flex items-center justify-between gap-2 border-b border-ink-100 px-3.5 py-2.5">
            <div>
              <p className="text-xs font-semibold text-ink">
                Notifications <span className="font-bn font-normal text-ink-400">নোটিফিকেশন</span>
              </p>
              <p className="text-[11px] text-ink-500">
                {unreadCount} unread · {demoDbConnected ? 'Demo + Trial live' : 'Trial live'}
              </p>
            </div>
            <Button
              kind="ghost"
              disabled={busy || unreadCount === 0}
              onClick={() => void onMarkAllRead()}
              className="h-8 px-2 text-xs"
            >
              <CheckCheck className="size-3.5" aria-hidden="true" />
              Mark all read
            </Button>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-ink-100">
            {loading && items.length === 0 ? (
              <div className="space-y-2 p-3">
                <div className="h-12 animate-pulse rounded-lg bg-ink-50" />
                <div className="h-12 animate-pulse rounded-lg bg-ink-50" />
              </div>
            ) : items.length === 0 ? (
              <div className="px-4 py-8 text-center text-xs text-ink-500">
                No Demo leads, Trial signups, or follow-up alerts yet.
              </div>
            ) : (
              items.map((item) => {
                const unread = item.readAtMs === null;
                return (
                  <button
                    key={item.notificationId}
                    type="button"
                    onClick={() => void onSelectItem(item)}
                    className={`flex w-full items-start gap-2.5 px-3.5 py-2.5 text-left transition-colors hover:bg-ink-50/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-teal-500 ${
                      unread ? 'bg-teal-50/40 dark:bg-teal-950/30' : ''
                    }`}
                  >
                    <span className="mt-0.5 shrink-0">{kindIcon(item.kind)}</span>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-xs font-semibold text-ink">{item.title}</span>
                        {unread && <Badge tone={kindTone(item.kind)} dot>New</Badge>}
                      </div>
                      {item.titleBn && (
                        <p className="font-bn truncate text-[11px] text-ink-500">{item.titleBn}</p>
                      )}
                      {item.body && (
                        <p className="mt-0.5 line-clamp-2 text-[11px] text-ink-600">{item.body}</p>
                      )}
                      <p className="mt-1 text-[10px] text-ink-400">
                        {item.mobileKey || item.gmail || item.shopName} · {formatAdminDateTime(item.createdAtMs)}
                      </p>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          <div className="flex items-center justify-between border-t border-ink-100 bg-ink-50/40 px-3.5 py-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                navigate('/saas/crm');
              }}
              className="text-xs font-medium text-teal-700 hover:underline dark:text-teal-300"
            >
              Open CRM Pipeline →
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-xs text-ink-500 hover:text-ink"
            >
              Close
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

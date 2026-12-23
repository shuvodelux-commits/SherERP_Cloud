/**
 * M14-W7: Admin Control Center Team & Roles Page (`/saas/team`, Issue #1182).
 * Wired exclusively to Control D1 endpoints (`/api/platform/saas/team/*`) — zero mock seeds,
 * zero inline styles (strict `CONTROL_PAGE_CSP` compliant), responsive 320px-1440px Light + Dark.
 */
import React, { useCallback, useEffect, useState } from 'react';
import {
  Badge,
  Card,
  EmptyRow,
  Field,
  Input,
  PageTitle,
  Select,
  SummaryStrip,
  td,
  th,
  type StatusTone,
} from '../AdminUi';
import { formatAdminDateTime } from '../adminApi';
import {
  PLATFORM_ROLE_DEFINITIONS,
  fetchPlatformTeam,
  invitePlatformStaff,
  resetPlatformStaffTotp,
  revokePlatformStaffSessions,
  updatePlatformStaffRole,
  updatePlatformStaffStatus,
  type PlatformStaffMember,
  type PlatformStaffRoleCode,
  type PlatformStaffStatus,
} from '../teamApi';

type ActionKind = 'role' | 'status' | 'totp-reset' | 'revoke-sessions';

interface ActiveAction {
  readonly kind: ActionKind;
  readonly member: PlatformStaffMember;
}

interface OneTimeInviteBanner {
  readonly title: string;
  readonly email: string;
  readonly inviteToken: string;
  readonly expiresAtMs: number;
}

const ROLE_OPTIONS: { value: string; label: string }[] = PLATFORM_ROLE_DEFINITIONS.map((r) => ({
  value: r.code,
  label: `${r.label} (${r.code})`,
}));

const STATUS_FILTER_OPTIONS: { value: string; label: string }[] = [
  { value: 'ALL', label: 'All statuses' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'INVITED', label: 'Invited' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'REVOKED', label: 'Revoked' },
];

const ROLE_FILTER_OPTIONS: { value: string; label: string }[] = [
  { value: 'ALL', label: 'All roles' },
  ...ROLE_OPTIONS,
];

function statusTone(status: PlatformStaffStatus): StatusTone {
  if (status === 'ACTIVE') return 'success';
  if (status === 'INVITED') return 'info';
  if (status === 'SUSPENDED') return 'warning';
  return 'danger';
}

function roleTone(role: PlatformStaffRoleCode): StatusTone {
  if (role === 'SUPER_ADMIN') return 'danger';
  if (role === 'OPS_ADMIN' || role === 'BILLING_ADMIN') return 'info';
  if (role === 'SUPPORT_AGENT') return 'warning';
  return 'neutral';
}

const btnPrimary =
  'inline-flex min-h-9 items-center justify-center rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-teal-700 disabled:opacity-50';
const btnSecondary =
  'inline-flex min-h-9 items-center justify-center rounded-lg border border-ink-200 bg-card px-3 py-1.5 text-xs font-medium text-ink transition-colors hover:bg-ink-50 disabled:opacity-50';
const btnDanger =
  'inline-flex min-h-9 items-center justify-center rounded-lg bg-danger px-3.5 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50';

export function TeamRolesPage() {
  const [staff, setStaff] = useState<readonly PlatformStaffMember[]>([]);
  const [rootSuperAdminEnabled, setRootSuperAdminEnabled] = useState(true);
  const [activeSuperAdminCount, setActiveSuperAdminCount] = useState(1);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');

  const [roleFilter, setRoleFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [search, setSearch] = useState('');

  // Invite dialog state
  const [showInvite, setShowInvite] = useState(false);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<PlatformStaffRoleCode>('OPS_ADMIN');
  const [inviteTotp, setInviteTotp] = useState('');
  const [inviteSubmitting, setInviteSubmitting] = useState(false);

  // One-time invite/reset token display
  const [oneTimeToken, setOneTimeToken] = useState<OneTimeInviteBanner | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  // Manage existing operator dialog state
  const [activeAction, setActiveAction] = useState<ActiveAction | null>(null);
  const [targetRole, setTargetRole] = useState<PlatformStaffRoleCode>('OPS_ADMIN');
  const [targetStatus, setTargetStatus] = useState<'ACTIVE' | 'SUSPENDED' | 'REVOKED'>('SUSPENDED');
  const [actionReason, setActionReason] = useState('');
  const [actionTotp, setActionTotp] = useState('');
  const [actionSubmitting, setActionSubmitting] = useState(false);

  const loadTeam = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    const res = await fetchPlatformTeam({
      roleCode: roleFilter,
      status: statusFilter,
      search,
      limit: 100,
    });
    if (!res.ok || !res.data) {
      setErrorMsg(res.error || 'Unable to load platform team directory.');
      setStaff([]);
    } else {
      setStaff(res.data.staff || []);
      setRootSuperAdminEnabled(res.data.rootSuperAdminEnabled !== false);
      setActiveSuperAdminCount(
        typeof res.data.activeSuperAdminCount === 'number' ? res.data.activeSuperAdminCount : 1,
      );
    }
    setLoading(false);
  }, [roleFilter, statusFilter, search]);

  useEffect(() => {
    void loadTeam();
  }, [loadTeam]);

  const activeCount = staff.filter((m) => m.status === 'ACTIVE').length;
  const invitedCount = staff.filter((m) => m.status === 'INVITED').length;

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setNoticeMsg('');
    setInviteSubmitting(true);
    const res = await invitePlatformStaff({
      email: inviteEmail,
      displayName: inviteName,
      roleCode: inviteRole,
      totpCode: inviteTotp,
    });
    setInviteSubmitting(false);
    if (!res.ok || !res.data) {
      setErrorMsg(res.error || 'Failed to invite operator.');
      return;
    }
    setShowInvite(false);
    setInviteEmail('');
    setInviteName('');
    setInviteTotp('');
    setCopiedToken(false);
    setOneTimeToken({
      title: 'One-Time Staff Enrollment Token Created',
      email: res.data.staff.email,
      inviteToken: res.data.inviteToken,
      expiresAtMs: res.data.expiresAtMs,
    });
    setNoticeMsg(`Invited ${res.data.staff.displayName} (${res.data.staff.roleCode}).`);
    await loadTeam();
  };

  const openActionModal = (kind: ActionKind, member: PlatformStaffMember) => {
    setErrorMsg('');
    setNoticeMsg('');
    setActiveAction({ kind, member });
    setTargetRole(member.roleCode);
    setTargetStatus(member.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE');
    setActionReason('');
    setActionTotp('');
  };

  const handleActionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAction) return;
    setErrorMsg('');
    setNoticeMsg('');
    setActionSubmitting(true);

    if (activeAction.kind === 'role') {
      const res = await updatePlatformStaffRole({
        staffId: activeAction.member.staffId,
        roleCode: targetRole,
        totpCode: actionTotp,
        reason: actionReason,
      });
      setActionSubmitting(false);
      if (!res.ok) {
        setErrorMsg(res.error || 'Failed to update role.');
        return;
      }
      setNoticeMsg(`Updated ${activeAction.member.displayName} to ${targetRole}.`);
    } else if (activeAction.kind === 'status') {
      const res = await updatePlatformStaffStatus({
        staffId: activeAction.member.staffId,
        status: targetStatus,
        totpCode: actionTotp,
        reason: actionReason,
      });
      setActionSubmitting(false);
      if (!res.ok) {
        setErrorMsg(res.error || 'Failed to update operator status.');
        return;
      }
      setNoticeMsg(`Set ${activeAction.member.displayName} status to ${targetStatus}.`);
    } else if (activeAction.kind === 'totp-reset') {
      const res = await resetPlatformStaffTotp({
        staffId: activeAction.member.staffId,
        totpCode: actionTotp,
        reason: actionReason,
      });
      setActionSubmitting(false);
      if (!res.ok || !res.data) {
        setErrorMsg(res.error || 'Failed to reset staff TOTP.');
        return;
      }
      setCopiedToken(false);
      setOneTimeToken({
        title: 'One-Time TOTP Re-Enrollment Token Issued',
        email: res.data.staff.email,
        inviteToken: res.data.inviteToken,
        expiresAtMs: res.data.expiresAtMs,
      });
      setNoticeMsg(
        `Reset TOTP for ${activeAction.member.displayName} (factor v${res.data.staff.factorVersion}; revoked ${res.data.revokedSessions} session(s)).`,
      );
    } else {
      const res = await revokePlatformStaffSessions({
        staffId: activeAction.member.staffId,
        reason: actionReason,
      });
      setActionSubmitting(false);
      if (!res.ok || !res.data) {
        setErrorMsg(res.error || 'Failed to revoke sessions.');
        return;
      }
      setNoticeMsg(
        `Revoked ${res.data.revokedSessions} active session(s) for ${activeAction.member.displayName}.`,
      );
    }

    setActiveAction(null);
    await loadTeam();
  };

  const handleCopyToken = async () => {
    if (!oneTimeToken) return;
    try {
      await navigator.clipboard.writeText(oneTimeToken.inviteToken);
      setCopiedToken(true);
    } catch {
      setCopiedToken(false);
    }
  };

  return (
    <div className="space-y-4" data-team-roles-page="">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <PageTitle
          title="Team & roles"
          bn="টিম ও রোল"
          description="Multi-staff Control Center operators with individual Google + AES-256-GCM TOTP sessions and SQL last-Super-Admin protection."
        />
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            className={btnSecondary}
            onClick={() => void loadTeam()}
            disabled={loading}
          >
            Refresh
          </button>
          <button
            type="button"
            className={btnPrimary}
            onClick={() => {
              setErrorMsg('');
              setShowInvite(true);
            }}
          >
            Invite Staff
          </button>
        </div>
      </div>

      <SummaryStrip
        items={[
          { label: 'Total Staff', value: staff.length },
          { label: 'Active Operators', value: activeCount },
          {
            label: 'Active Super Admins',
            value: `${activeSuperAdminCount}${rootSuperAdminEnabled ? ' (incl. Root)' : ''}`,
          },
          { label: 'Pending Invites', value: invitedCount },
        ]}
      />

      {errorMsg && (
        <div
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-xs font-medium text-danger"
        >
          {errorMsg}
        </div>
      )}

      {noticeMsg && (
        <div
          role="status"
          className="rounded-lg border border-success/30 bg-success/10 px-3.5 py-2.5 text-xs font-medium text-success"
        >
          {noticeMsg}
        </div>
      )}

      {oneTimeToken && (
        <Card className="border-teal-600/40 bg-teal-50/40 dark:bg-teal-950/30 p-4">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0 space-y-1">
              <div className="text-xs font-semibold text-ink">{oneTimeToken.title}</div>
              <p className="text-xs text-ink-500">
                Share this single-use token securely with <span className="font-medium text-ink">{oneTimeToken.email}</span>.
                It is displayed once and expires at {formatAdminDateTime(oneTimeToken.expiresAtMs)}.
              </p>
              <div className="mt-1.5 overflow-x-auto rounded border border-ink-200 bg-card px-2.5 py-1.5 font-mono text-xs text-ink">
                {oneTimeToken.inviteToken}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button type="button" className={btnPrimary} onClick={() => void handleCopyToken()}>
                {copiedToken ? 'Copied' : 'Copy Token'}
              </button>
              <button
                type="button"
                className={btnSecondary}
                onClick={() => setOneTimeToken(null)}
              >
                Dismiss
              </button>
            </div>
          </div>
        </Card>
      )}

      <Card className="p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <Field label="Search Operator">
            <Input
              value={search}
              onChange={setSearch}
              placeholder="Name or email..."
            />
          </Field>
          <Field label="Role">
            <Select value={roleFilter} onChange={setRoleFilter} options={ROLE_FILTER_OPTIONS} />
          </Field>
          <Field label="Status">
            <Select value={statusFilter} onChange={setStatusFilter} options={STATUS_FILTER_OPTIONS} />
          </Field>
          <div className="flex items-end">
            <button
              type="button"
              className={`${btnSecondary} w-full`}
              onClick={() => {
                setSearch('');
                setRoleFilter('ALL');
                setStatusFilter('ALL');
              }}
            >
              Reset Filters
            </button>
          </div>
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse">
            <thead>
              <tr className="border-b border-ink-200 bg-ink-50">
                <th className={th}>Operator</th>
                <th className={th}>Role</th>
                <th className={th}>Status</th>
                <th className={th}>TOTP / Factor</th>
                <th className={th}>Sessions</th>
                <th className={th}>Last Active</th>
                <th className={th}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {staff.length === 0 ? (
                <EmptyRow
                  cols={7}
                  text={
                    loading
                      ? 'Loading Control Center operators...'
                      : 'No additional staff operators enrolled yet. Founding Root Super Admin remains active.'
                  }
                />
              ) : (
                staff.map((m) => (
                  <tr key={m.staffId} className="border-b border-ink-100 last:border-0">
                    <td className={td}>
                      <div className="font-medium text-ink">{m.displayName}</div>
                      <div className="text-xs text-ink-500">{m.email}</div>
                    </td>
                    <td className={td}>
                      <Badge tone={roleTone(m.roleCode)}>{m.roleCode}</Badge>
                    </td>
                    <td className={td}>
                      <Badge tone={statusTone(m.status)}>{m.status}</Badge>
                    </td>
                    <td className={td}>
                      <div className="text-xs font-medium text-ink">
                        {m.totpEnrolled ? 'TOTP Active' : 'Pending Setup'}
                      </div>
                      <div className="text-[11px] text-ink-500">Factor v{m.factorVersion}</div>
                    </td>
                    <td className={td}>
                      <span className="font-mono text-xs">{m.activeSessionCount}</span>
                    </td>
                    <td className={`${td} whitespace-nowrap text-xs text-ink-500`}>
                      {m.lastActiveAtMs ? formatAdminDateTime(m.lastActiveAtMs) : 'Never'}
                    </td>
                    <td className={td}>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          className={btnSecondary}
                          onClick={() => openActionModal('role', m)}
                        >
                          Role
                        </button>
                        <button
                          type="button"
                          className={btnSecondary}
                          onClick={() => openActionModal('status', m)}
                        >
                          Status
                        </button>
                        <button
                          type="button"
                          className={btnSecondary}
                          onClick={() => openActionModal('totp-reset', m)}
                        >
                          Reset TOTP
                        </button>
                        {m.activeSessionCount > 0 && (
                          <button
                            type="button"
                            className={btnSecondary}
                            onClick={() => openActionModal('revoke-sessions', m)}
                          >
                            Sign Out
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="p-4">
        <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-semibold text-ink">KISS 5-Role Permissions Matrix</h2>
            <p className="text-xs text-ink-500">
              Enforced server-side on every Control Center route. Shop financial edits & SQL deletes remain blocked (403) for all roles.
            </p>
          </div>
          <Badge tone="info">5 Roles · Global Scope</Badge>
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {PLATFORM_ROLE_DEFINITIONS.map((role) => (
            <div
              key={role.code}
              className="rounded-lg border border-ink-200 bg-card p-3 space-y-2"
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <div className="text-xs font-semibold text-ink">{role.label}</div>
                  <div className="text-[11px] text-ink-500">{role.bn}</div>
                </div>
                <Badge tone={roleTone(role.code)}>{role.code}</Badge>
              </div>
              <p className="text-xs text-ink-500">{role.summary}</p>
              <div className="space-y-1 text-[11px]">
                <div className="font-semibold text-success">Allowed:</div>
                <ul className="list-disc pl-4 text-ink-600">
                  {role.permitted.map((p) => (
                    <li key={p}>{p}</li>
                  ))}
                </ul>
                <div className="pt-1 font-semibold text-danger">Denied:</div>
                <ul className="list-disc pl-4 text-ink-500">
                  {role.denied.map((d) => (
                    <li key={d}>{d}</li>
                  ))}
                </ul>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {showInvite && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Invite Control Center Staff"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3"
        >
          <Card className="w-full max-w-md p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-ink">Invite Control Center Operator</h2>
                <p className="text-xs text-ink-500">
                  Generates a 24-hour single-use invite token for individual Google + TOTP enrollment.
                </p>
              </div>
              <button
                type="button"
                className={btnSecondary}
                onClick={() => setShowInvite(false)}
              >
                Close
              </button>
            </div>
            <form onSubmit={(e) => void handleInviteSubmit(e)} className="space-y-3">
              <Field label="Operator Display Name">
                <Input
                  value={inviteName}
                  onChange={setInviteName}
                  placeholder="e.g. Nadia Rahman"
                />
              </Field>
              <Field label="Google Account Email">
                <Input
                  type="email"
                  value={inviteEmail}
                  onChange={setInviteEmail}
                  placeholder="operator@gmail.com"
                />
              </Field>
              <Field label="Role">
                <Select
                  value={inviteRole}
                  onChange={(v) => setInviteRole(v as PlatformStaffRoleCode)}
                  options={ROLE_OPTIONS}
                />
              </Field>
              <Field label="Live 6-Digit Super Admin TOTP Code">
                <Input
                  value={inviteTotp}
                  onChange={setInviteTotp}
                  placeholder="000000"
                />
              </Field>
              <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  className={btnSecondary}
                  onClick={() => setShowInvite(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={btnPrimary}
                  disabled={inviteSubmitting || !inviteName.trim() || !inviteEmail.trim() || inviteTotp.trim().length !== 6}
                >
                  {inviteSubmitting ? 'Inviting...' : 'Verify & Invite'}
                </button>
              </div>
            </form>
          </Card>
        </div>
      )}

      {activeAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Manage Operator"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3"
        >
          <Card className="w-full max-w-md p-4">
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-ink">
                  {activeAction.kind === 'role' && 'Change Operator Role'}
                  {activeAction.kind === 'status' && 'Update Operator Status'}
                  {activeAction.kind === 'totp-reset' && 'Reset Staff TOTP Factor'}
                  {activeAction.kind === 'revoke-sessions' && 'Revoke Active Sessions'}
                </h2>
                <p className="truncate text-xs text-ink-500">
                  {activeAction.member.displayName} · {activeAction.member.email}
                </p>
              </div>
              <button
                type="button"
                className={btnSecondary}
                onClick={() => setActiveAction(null)}
              >
                Close
              </button>
            </div>
            <form onSubmit={(e) => void handleActionSubmit(e)} className="space-y-3">
              {activeAction.kind === 'role' && (
                <Field label="New Role">
                  <Select
                    value={targetRole}
                    onChange={(v) => setTargetRole(v as PlatformStaffRoleCode)}
                    options={ROLE_OPTIONS}
                  />
                </Field>
              )}

              {activeAction.kind === 'status' && (
                <Field label="New Status">
                  <Select
                    value={targetStatus}
                    onChange={(v) => setTargetStatus(v as 'ACTIVE' | 'SUSPENDED' | 'REVOKED')}
                    options={[
                      { value: 'ACTIVE', label: 'ACTIVE (Restore access)' },
                      { value: 'SUSPENDED', label: 'SUSPENDED (Revoke sessions & pause)' },
                      { value: 'REVOKED', label: 'REVOKED (Permanent offboarding)' },
                    ]}
                  />
                </Field>
              )}

              {activeAction.kind === 'totp-reset' && (
                <div className="rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs text-ink">
                  Increments <strong>factor_version</strong> from v{activeAction.member.factorVersion} to v
                  {activeAction.member.factorVersion + 1}, immediately invalidates all active sessions, and issues a new 24-hour re-enrollment token.
                </div>
              )}

              <Field label="Audit Reason (8-250 chars)">
                <Input
                  value={actionReason}
                  onChange={setActionReason}
                  placeholder="Describe why this change is required..."
                />
              </Field>

              {activeAction.kind !== 'revoke-sessions' && (
                <Field label="Live 6-Digit Super Admin TOTP Code">
                  <Input
                    value={actionTotp}
                    onChange={setActionTotp}
                    placeholder="000000"
                  />
                </Field>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  className={btnSecondary}
                  onClick={() => setActiveAction(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className={
                    activeAction.kind === 'status' && targetStatus !== 'ACTIVE'
                      ? btnDanger
                      : btnPrimary
                  }
                  disabled={
                    actionSubmitting ||
                    (activeAction.kind !== 'revoke-sessions' &&
                      (actionTotp.trim().length !== 6 || actionReason.trim().length < 8))
                  }
                >
                  {actionSubmitting ? 'Saving...' : 'Confirm'}
                </button>
              </div>
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}

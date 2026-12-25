/**
 * M14-W7 + M17-W2: Admin Control Center Team & Roles Page (`/saas/team`, Issues #1182 & #1211).
 * Wired exclusively to Control D1 endpoints (`/api/platform/saas/team/*` & `/api/platform/saas/roles/*`) —
 * zero mock seeds, zero inline styles (strict `CONTROL_PAGE_CSP` compliant), responsive 320px-1440px Light + Dark.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Archive, Lock, Pencil, Plus, RotateCcw, Shield } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  EmptyRow,
  Field,
  Input,
  Modal,
  PageTitle,
  Select,
  SummaryStrip,
  Textarea,
  td,
  th,
  type StatusTone,
} from '../AdminUi';
import { formatAdminDateTime } from '../adminApi';
import {
  PLATFORM_ROLE_DEFINITIONS,
  SUPER_ADMIN_ONLY_PERMISSIONS,
  archivePlatformRole,
  createPlatformRole,
  fetchPlatformRoles,
  fetchPlatformTeam,
  invitePlatformStaff,
  resetPlatformStaffTotp,
  revokePlatformStaffSessions,
  updatePlatformRole,
  updatePlatformStaffRole,
  updatePlatformStaffStatus,
  type PlatformPermissionCatalogItem,
  type PlatformRoleDto,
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

interface RoleEditorState {
  readonly mode: 'create' | 'edit';
  readonly roleCode: string;
  readonly label: string;
  readonly description: string;
  readonly permissions: readonly string[];
  readonly isSystem: boolean;
}

const BUILTIN_META_BY_CODE = new Map(
  PLATFORM_ROLE_DEFINITIONS.map((def) => [def.code as string, def]),
);

const FALLBACK_ROLES: readonly PlatformRoleDto[] = PLATFORM_ROLE_DEFINITIONS.map((def) => ({
  roleCode: def.code,
  label: def.label,
  description: def.summary,
  isSystem: true,
  isLocked: def.code === 'SUPER_ADMIN',
  permissions: def.code === 'SUPER_ADMIN' ? ['*'] : [],
  status: 'ACTIVE',
  activeStaffCount: 0,
  createdBySubject: 'system-seed',
  createdAtMs: 0,
  updatedAtMs: 0,
}));

const STATUS_FILTER_OPTIONS: { value: string; label: string }[] = [
  { value: 'ALL', label: 'All statuses' },
  { value: 'ACTIVE', label: 'Active' },
  { value: 'INVITED', label: 'Invited' },
  { value: 'SUSPENDED', label: 'Suspended' },
  { value: 'REVOKED', label: 'Revoked' },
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
  if (role === 'READ_ONLY_AUDITOR') return 'neutral';
  return 'teal';
}

const btnPrimary =
  'hisabiq-button hisabiq-btn-tactile inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50';
const btnSecondary =
  'hisabiq-button hisabiq-btn-tactile inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-ink-200 bg-card px-3 py-1.5 text-xs font-medium text-ink hover:bg-ink-50 disabled:opacity-50';
const btnDanger =
  'hisabiq-button hisabiq-btn-tactile inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-danger px-3.5 py-2 text-xs font-semibold text-white hover:opacity-90 disabled:opacity-50';

export function TeamRolesPage() {
  const [staff, setStaff] = useState<readonly PlatformStaffMember[]>([]);
  const [roles, setRoles] = useState<readonly PlatformRoleDto[]>(FALLBACK_ROLES);
  const [rolesTableReady, setRolesTableReady] = useState(true);
  const [permissionCatalog, setPermissionCatalog] = useState<readonly PlatformPermissionCatalogItem[]>([]);
  const [rootSuperAdminEnabled, setRootSuperAdminEnabled] = useState(true);
  const [activeSuperAdminCount, setActiveSuperAdminCount] = useState(1);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [noticeMsg, setNoticeMsg] = useState('');
  const [flashRoleCode, setFlashRoleCode] = useState<string | null>(null);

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

  // Create / Edit Role modal state
  const [roleEditor, setRoleEditor] = useState<RoleEditorState | null>(null);
  const [editorCode, setEditorCode] = useState('');
  const [editorLabel, setEditorLabel] = useState('');
  const [editorDesc, setEditorDesc] = useState('');
  const [editorPerms, setEditorPerms] = useState<string[]>([]);
  const [editorReason, setEditorReason] = useState('');
  const [editorTotp, setEditorTotp] = useState('');
  const [editorSubmitting, setEditorSubmitting] = useState(false);

  // Archive / Restore Role modal state
  const [archiveTarget, setArchiveTarget] = useState<PlatformRoleDto | null>(null);
  const [archiveReason, setArchiveReason] = useState('');
  const [archiveTotp, setArchiveTotp] = useState('');
  const [archiveSubmitting, setArchiveSubmitting] = useState(false);

  const triggerRoleFlash = (code: string) => {
    setFlashRoleCode(code);
    window.setTimeout(() => {
      setFlashRoleCode((prev) => (prev === code ? null : prev));
    }, 1500);
  };

  const loadTeam = useCallback(async () => {
    setLoading(true);
    setErrorMsg('');
    const [teamRes, rolesRes] = await Promise.all([
      fetchPlatformTeam({
        roleCode: roleFilter,
        status: statusFilter,
        search,
        limit: 100,
      }),
      fetchPlatformRoles(),
    ]);

    if (!teamRes.ok || !teamRes.data) {
      setErrorMsg(teamRes.error || 'Unable to load platform team directory.');
      setStaff([]);
    } else {
      setStaff(teamRes.data.staff || []);
      setRootSuperAdminEnabled(teamRes.data.rootSuperAdminEnabled !== false);
      setActiveSuperAdminCount(
        typeof teamRes.data.activeSuperAdminCount === 'number' ? teamRes.data.activeSuperAdminCount : 1,
      );
    }

    if (rolesRes.ok && rolesRes.data && Array.isArray(rolesRes.data.roles) && rolesRes.data.roles.length > 0) {
      setRoles(rolesRes.data.roles);
      setRolesTableReady(rolesRes.data.tableReady !== false);
      if (Array.isArray(rolesRes.data.permissionCatalog)) {
        setPermissionCatalog(rolesRes.data.permissionCatalog);
      }
    } else {
      setRoles(FALLBACK_ROLES);
    }

    setLoading(false);
  }, [roleFilter, statusFilter, search]);

  useEffect(() => {
    void loadTeam();
  }, [loadTeam]);

  const activeCount = staff.filter((m) => m.status === 'ACTIVE').length;
  const invitedCount = staff.filter((m) => m.status === 'INVITED').length;
  const customRolesCount = roles.filter((r) => !r.isSystem).length;

  const activeRoleOptions = useMemo(
    () =>
      roles
        .filter((r) => r.status === 'ACTIVE')
        .map((r) => ({ value: r.roleCode, label: `${r.label} (${r.roleCode})` })),
    [roles],
  );

  const roleFilterOptions = useMemo(
    () => [
      { value: 'ALL', label: 'All roles' },
      ...roles.map((r) => ({
        value: r.roleCode,
        label: `${r.label} (${r.roleCode})${r.status === 'ARCHIVED' ? ' · Archived' : ''}`,
      })),
    ],
    [roles],
  );

  const permissionGroups = useMemo(() => {
    const groups = new Map<string, { group: string; groupBn: string; items: PlatformPermissionCatalogItem[] }>();
    for (const item of permissionCatalog) {
      const existing = groups.get(item.group);
      if (existing) {
        existing.items.push(item);
      } else {
        groups.set(item.group, { group: item.group, groupBn: item.groupBn || '', items: [item] });
      }
    }
    return Array.from(groups.values());
  }, [permissionCatalog]);

  const openCreateRoleModal = () => {
    setErrorMsg('');
    setNoticeMsg('');
    setRoleEditor({
      mode: 'create',
      roleCode: '',
      label: '',
      description: '',
      permissions: ['saas.read', 'shops.read'],
      isSystem: false,
    });
    setEditorCode('');
    setEditorLabel('');
    setEditorDesc('');
    setEditorPerms(
      permissionCatalog.some((p) => p.key === 'saas.read')
        ? ['saas.read', 'shops.read']
        : ['shops.read'],
    );
    setEditorReason('');
    setEditorTotp('');
  };

  const openEditRoleModal = (role: PlatformRoleDto) => {
    if (role.isLocked) return;
    setErrorMsg('');
    setNoticeMsg('');
    setRoleEditor({
      mode: 'edit',
      roleCode: role.roleCode,
      label: role.label,
      description: role.description,
      permissions: role.permissions,
      isSystem: role.isSystem,
    });
    setEditorCode(role.roleCode);
    setEditorLabel(role.label);
    setEditorDesc(role.description);
    setEditorPerms(role.permissions.filter((p) => !SUPER_ADMIN_ONLY_PERMISSIONS.includes(p)));
    setEditorReason('');
    setEditorTotp('');
  };

  const toggleEditorPermission = (permKey: string) => {
    setEditorPerms((prev) =>
      prev.includes(permKey) ? prev.filter((k) => k !== permKey) : [...prev, permKey],
    );
  };

  const setGroupPermissions = (keys: readonly string[], enable: boolean) => {
    setEditorPerms((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (enable) next.add(k);
        else next.delete(k);
      }
      return Array.from(next);
    });
  };

  const handleRoleEditorSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roleEditor) return;
    setErrorMsg('');
    setNoticeMsg('');
    setEditorSubmitting(true);

    const cleanCode = editorCode.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_');
    const res =
      roleEditor.mode === 'create'
        ? await createPlatformRole({
            roleCode: cleanCode,
            label: editorLabel,
            description: editorDesc,
            permissions: editorPerms,
            totpCode: editorTotp,
            reason: editorReason,
          })
        : await updatePlatformRole({
            roleCode: roleEditor.roleCode,
            label: editorLabel,
            description: editorDesc,
            permissions: editorPerms,
            totpCode: editorTotp,
            reason: editorReason,
          });

    setEditorSubmitting(false);
    if (!res.ok || !res.data) {
      setErrorMsg(res.error || 'Failed to save role.');
      return;
    }

    const saved = res.data.role;
    setRoleEditor(null);
    setNoticeMsg(
      roleEditor.mode === 'create'
        ? `Created custom role ${saved.label} (${saved.roleCode}) with ${saved.permissions.length} permission(s).`
        : `Updated role ${saved.label} (${saved.roleCode}) — ${saved.permissions.length} permission(s) now enforced live.`,
    );
    triggerRoleFlash(saved.roleCode);
    await loadTeam();
  };

  const handleArchiveRoleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!archiveTarget) return;
    setErrorMsg('');
    setNoticeMsg('');
    setArchiveSubmitting(true);

    const willArchive = archiveTarget.status === 'ACTIVE';
    const res = await archivePlatformRole({
      roleCode: archiveTarget.roleCode,
      archived: willArchive,
      totpCode: archiveTotp,
      reason: archiveReason,
    });

    setArchiveSubmitting(false);
    if (!res.ok || !res.data) {
      setErrorMsg(res.error || 'Failed to update role archive state.');
      return;
    }

    const saved = res.data.role;
    setArchiveTarget(null);
    setArchiveReason('');
    setArchiveTotp('');
    setNoticeMsg(
      willArchive
        ? `Archived custom role ${saved.label} (${saved.roleCode}).`
        : `Restored custom role ${saved.label} (${saved.roleCode}) to ACTIVE.`,
    );
    triggerRoleFlash(saved.roleCode);
    await loadTeam();
  };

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

  const canSubmitRoleEditor =
    !editorSubmitting &&
    editorLabel.trim().length >= 2 &&
    editorPerms.length > 0 &&
    editorReason.trim().length >= 8 &&
    editorTotp.trim().length === 6 &&
    (roleEditor?.mode === 'edit' || editorCode.trim().length >= 3);

  return (
    <div className="space-y-4" data-team-roles-page="">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <PageTitle
          title="Team & roles"
          bn="টিম ও রোল"
          description="Multi-staff Control Center operators, custom & editable permission roles, individual AES-256-GCM TOTP sessions, and SQL last-Super-Admin protection."
        />
        <div className="flex flex-wrap shrink-0 items-center gap-2">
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
            data-create-role-btn=""
            className={btnSecondary}
            onClick={openCreateRoleModal}
            disabled={!rolesTableReady}
            title={!rolesTableReady ? 'Apply Control D1 migration 0023 to create custom roles' : 'Create custom role'}
          >
            <Plus className="size-3.5" aria-hidden="true" />
            Create Role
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
          {
            label: 'Pending Invites / Roles',
            value: `${invitedCount} / ${roles.length}`,
            helper: customRolesCount > 0 ? `${customRolesCount} custom role(s)` : '5 built-in roles',
          },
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
        <Card className="border-teal-600/40 bg-teal-50/40 p-4 dark:bg-teal-950/30">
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
            <Select value={roleFilter} onChange={setRoleFilter} options={roleFilterOptions} />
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
                  <tr key={m.staffId} className="border-b border-ink-100 transition-colors last:border-0 hover:bg-ink-50/50">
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

      {/* Live Roles & Permissions Management (System + Custom Roles) */}
      <Card className="p-4" data-roles-matrix-section="">
        <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <h2 className="text-sm font-semibold text-ink">
              KISS 5-Role Permissions Matrix &amp; Custom Roles
              <span className="font-bn ml-2 text-xs font-normal text-ink-400">রোল ও পারমিশন পরিচালনা</span>
            </h2>
            <p className="text-xs text-ink-500">
              Create custom roles or edit any non-Super-Admin role live. Enforced server-side on every Control Center route; Shop financial writes &amp; SQL deletes stay hard-blocked (403).
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Badge tone="info">{roles.length} Roles · Global Scope</Badge>
            <Button
              kind="primary"
              disabled={!rolesTableReady}
              onClick={openCreateRoleModal}
              className="h-8 px-3 text-xs"
            >
              <Plus className="size-3.5" aria-hidden="true" />
              New Custom Role
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {roles.map((role) => {
            const builtin = BUILTIN_META_BY_CODE.get(role.roleCode);
            const isArchived = role.status === 'ARCHIVED';
            const isSuper = role.isLocked || role.roleCode === 'SUPER_ADMIN';
            const shownPerms = role.permissions.slice(0, 8);
            const extraPerms = Math.max(0, role.permissions.length - shownPerms.length);

            return (
              <div
                key={role.roleCode}
                data-role-card={role.roleCode}
                data-hisabiq-row-flash={flashRoleCode === role.roleCode ? 'success' : undefined}
                className={`flex flex-col justify-between space-y-3 rounded-lg border p-3.5 transition-shadow hover:shadow-sm ${
                  isArchived ? 'border-dashed border-ink-300 bg-ink-50/40 dark:bg-ink-50/15' : 'border-ink-200 bg-card'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-ink">{role.label}</span>
                        {isSuper && (
                          <Badge tone="danger">
                            <Lock className="size-3" aria-hidden="true" />
                            Locked
                          </Badge>
                        )}
                        {!isSuper && role.isSystem && <Badge tone="neutral">System</Badge>}
                        {!role.isSystem && <Badge tone="teal">Custom</Badge>}
                        {isArchived && <Badge tone="warning">ARCHIVED</Badge>}
                      </div>
                      {builtin?.bn && (
                        <div className="font-bn text-[11px] text-ink-500">{builtin.bn}</div>
                      )}
                    </div>
                    <Badge tone={roleTone(role.roleCode)}>{role.roleCode}</Badge>
                  </div>

                  <p className="text-xs text-ink-500">
                    {role.description || builtin?.summary || 'Custom Control Center operator role.'}
                  </p>

                  {isSuper ? (
                    <div className="space-y-1 text-[11px]">
                      <div className="flex items-center gap-1 font-semibold text-success">
                        <Shield className="size-3" aria-hidden="true" />
                        All Control Center Permissions (*)
                      </div>
                      <p className="text-ink-500">
                        Includes Team &amp; Roles CRUD, Shop Delete/Purge, Security Freeze, and TOTP Override. Shop financial writes remain blocked (403).
                      </p>
                    </div>
                  ) : role.permissions.length > 0 ? (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-ink-600">
                        Permissions ({role.permissions.length})
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {shownPerms.map((p) => (
                          <span
                            key={p}
                            className="rounded border border-ink-200 bg-ink-50 px-1.5 py-0.5 font-mono text-[10px] text-ink-700"
                          >
                            {p}
                          </span>
                        ))}
                        {extraPerms > 0 && (
                          <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-medium text-teal-800 dark:bg-teal-950/60 dark:text-teal-200">
                            +{extraPerms} more
                          </span>
                        )}
                      </div>
                    </div>
                  ) : builtin ? (
                    <div className="space-y-1 text-[11px]">
                      <div className="font-semibold text-success">Allowed:</div>
                      <ul className="list-disc pl-4 text-ink-600">
                        {builtin.permitted.map((p) => (
                          <li key={p}>{p}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-ink-100 pt-2.5">
                  <span className="text-[11px] text-ink-500">
                    {role.activeStaffCount} active operator{role.activeStaffCount === 1 ? '' : 's'}
                  </span>
                  {isSuper ? (
                    <span className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-400">
                      <Lock className="size-3" aria-hidden="true" />
                      Permanently locked
                    </span>
                  ) : (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        data-edit-role-btn={role.roleCode}
                        disabled={!rolesTableReady}
                        onClick={() => openEditRoleModal(role)}
                        className="hisabiq-button hisabiq-btn-tactile inline-flex h-7 items-center gap-1 rounded-md border border-ink-200 bg-card px-2 text-[11px] font-medium text-ink hover:bg-ink-50 disabled:opacity-50"
                      >
                        <Pencil className="size-3" aria-hidden="true" />
                        Edit Role
                      </button>
                      {!role.isSystem && (
                        <button
                          type="button"
                          data-archive-role-btn={role.roleCode}
                          disabled={!rolesTableReady}
                          onClick={() => {
                            setErrorMsg('');
                            setArchiveTarget(role);
                            setArchiveReason('');
                            setArchiveTotp('');
                          }}
                          className="hisabiq-button hisabiq-btn-tactile inline-flex h-7 items-center gap-1 rounded-md border border-ink-200 bg-card px-2 text-[11px] font-medium text-ink-600 hover:bg-ink-50 disabled:opacity-50"
                        >
                          {isArchived ? (
                            <>
                              <RotateCcw className="size-3" aria-hidden="true" />
                              Restore
                            </>
                          ) : (
                            <>
                              <Archive className="size-3" aria-hidden="true" />
                              Archive
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {/* Create / Edit Role Modal */}
      {roleEditor && (
        <Modal
          title={
            roleEditor.mode === 'create'
              ? 'Create Custom Role (নতুন কাস্টম রোল তৈরি)'
              : `Edit Role · ${roleEditor.roleCode}`
          }
          maxWidthClass="max-w-2xl"
          dialogProps={{ 'data-role-editor-modal': '' }}
          onClose={() => setRoleEditor(null)}
          footer={
            <>
              <Button onClick={() => setRoleEditor(null)}>Cancel</Button>
              <Button
                kind="primary"
                type="submit"
                form="role-editor-form"
                data-role-submit-btn=""
                disabled={!canSubmitRoleEditor}
              >
                {editorSubmitting
                  ? 'Saving...'
                  : roleEditor.mode === 'create'
                    ? 'Verify TOTP & Create Role'
                    : 'Verify TOTP & Save Changes'}
              </Button>
            </>
          }
        >
          <form id="role-editor-form" onSubmit={(e) => void handleRoleEditorSubmit(e)} className="space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field
                label="Role Code (UPPER_SNAKE_CASE)"
                hint={roleEditor.mode === 'edit' ? 'Role code cannot be changed after creation.' : 'e.g. DEMO_MANAGER, CRM_LEAD_OPS'}
              >
                <Input
                  data-role-code-input=""
                  value={editorCode}
                  onChange={(v) => setEditorCode(v.toUpperCase().replace(/[^A-Z0-9_]/g, '_'))}
                  placeholder="e.g. DEMO_MANAGER"
                  disabled={roleEditor.mode === 'edit'}
                />
              </Field>
              <Field label="Display Label">
                <Input
                  data-role-label-input=""
                  value={editorLabel}
                  onChange={setEditorLabel}
                  placeholder="e.g. Demo & Onboarding Manager"
                />
              </Field>
            </div>

            <Field label="Role Description">
              <Textarea
                data-role-desc-input=""
                value={editorDesc}
                onChange={setEditorDesc}
                placeholder="Describe what operators in this role are authorized to do..."
              />
            </Field>

            <div className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-[11px] text-ink">
              <strong>Security Guardrail:</strong> Super-Admin-only capabilities (
              <code className="font-mono">{SUPER_ADMIN_ONLY_PERMISSIONS.join(', ')}</code>) remain permanently locked to{' '}
              <code className="font-mono">SUPER_ADMIN</code> and cannot be granted to custom or editable roles.
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold text-ink">
                  Assignable Permissions · <span className="text-teal-700 dark:text-teal-300">{editorPerms.length} selected</span>
                </p>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setEditorPerms(permissionCatalog.map((p) => p.key))}
                    className="hisabiq-button hisabiq-btn-tactile rounded-md border border-ink-200 px-2 py-1 text-[11px] font-medium text-ink hover:bg-ink-50"
                  >
                    Select All
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditorPerms([])}
                    className="hisabiq-button hisabiq-btn-tactile rounded-md border border-ink-200 px-2 py-1 text-[11px] font-medium text-ink-600 hover:bg-ink-50"
                  >
                    Clear All
                  </button>
                </div>
              </div>

              <div className="max-h-72 space-y-3 overflow-y-auto rounded-lg border border-ink-100 bg-ink-50/30 p-3 scrollbar-thin">
                {permissionGroups.map((grp) => {
                  const groupKeys = grp.items.map((i) => i.key);
                  const selectedInGroup = groupKeys.filter((k) => editorPerms.includes(k)).length;
                  return (
                    <div key={grp.group} className="space-y-2 rounded-lg border border-ink-100 bg-card p-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-ink-100 pb-1.5">
                        <div className="text-xs font-semibold text-ink">
                          {grp.group}
                          {grp.groupBn && (
                            <span className="font-bn ml-1.5 text-[11px] font-normal text-ink-400">· {grp.groupBn}</span>
                          )}
                          <span className="ml-2 text-[11px] font-normal text-ink-500">
                            ({selectedInGroup}/{groupKeys.length})
                          </span>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setGroupPermissions(groupKeys, true)}
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-teal-700 hover:bg-teal-50 dark:text-teal-300"
                          >
                            All
                          </button>
                          <button
                            type="button"
                            onClick={() => setGroupPermissions(groupKeys, false)}
                            className="rounded px-1.5 py-0.5 text-[10px] font-medium text-ink-500 hover:bg-ink-50"
                          >
                            None
                          </button>
                        </div>
                      </div>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {grp.items.map((perm) => {
                          const checked = editorPerms.includes(perm.key);
                          return (
                            <label
                              key={perm.key}
                              className={`flex cursor-pointer items-start gap-2 rounded-md border px-2 py-1.5 text-xs transition-colors ${
                                checked
                                  ? 'border-teal-300 bg-teal-50/40 dark:border-teal-700 dark:bg-teal-950/30'
                                  : 'border-transparent hover:bg-ink-50'
                              }`}
                            >
                              <input
                                type="checkbox"
                                data-role-perm={perm.key}
                                checked={checked}
                                onChange={() => toggleEditorPermission(perm.key)}
                                className="mt-0.5 size-3.5 rounded border-ink-300 accent-teal-600"
                              />
                              <span className="min-w-0 leading-tight">
                                <span className="block font-medium text-ink">{perm.label}</span>
                                {perm.labelBn && (
                                  <span className="font-bn block text-[10.5px] text-ink-500">{perm.labelBn}</span>
                                )}
                                <span className="block font-mono text-[10px] text-ink-400">{perm.key}</span>
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Audit Reason (8-250 chars)">
                <Input
                  data-role-reason-input=""
                  value={editorReason}
                  onChange={setEditorReason}
                  placeholder="Explain why this role is being created or modified..."
                />
              </Field>
              <Field label="Live 6-Digit Super Admin TOTP Code">
                <Input
                  data-role-totp-input=""
                  value={editorTotp}
                  onChange={setEditorTotp}
                  placeholder="000000"
                />
              </Field>
            </div>
          </form>
        </Modal>
      )}

      {/* Archive / Restore Custom Role Modal */}
      {archiveTarget && (
        <Modal
          title={
            archiveTarget.status === 'ACTIVE'
              ? `Archive Custom Role · ${archiveTarget.roleCode}`
              : `Restore Custom Role · ${archiveTarget.roleCode}`
          }
          dialogProps={{ 'data-role-archive-modal': '' }}
          onClose={() => setArchiveTarget(null)}
          footer={
            <>
              <Button onClick={() => setArchiveTarget(null)}>Cancel</Button>
              <Button
                kind={archiveTarget.status === 'ACTIVE' ? 'danger' : 'primary'}
                type="submit"
                form="role-archive-form"
                data-role-archive-confirm=""
                disabled={
                  archiveSubmitting ||
                  archiveReason.trim().length < 8 ||
                  archiveTotp.trim().length !== 6 ||
                  (archiveTarget.status === 'ACTIVE' && archiveTarget.activeStaffCount > 0)
                }
              >
                {archiveSubmitting
                  ? 'Saving...'
                  : archiveTarget.status === 'ACTIVE'
                    ? 'Confirm Archive'
                    : 'Confirm Restore'}
              </Button>
            </>
          }
        >
          <form id="role-archive-form" onSubmit={(e) => void handleArchiveRoleSubmit(e)} className="space-y-3">
            {archiveTarget.status === 'ACTIVE' && archiveTarget.activeStaffCount > 0 ? (
              <div className="rounded-lg border border-danger/30 bg-danger/10 p-3 text-xs text-danger">
                Cannot archive <strong>{archiveTarget.roleCode}</strong> while{' '}
                <strong>{archiveTarget.activeStaffCount}</strong> active operator(s) are assigned to it. Reassign them first.
              </div>
            ) : (
              <p className="text-xs text-ink-600">
                {archiveTarget.status === 'ACTIVE'
                  ? `Archiving ${archiveTarget.label} (${archiveTarget.roleCode}) removes it from new invites while preserving immutable audit history.`
                  : `Restoring ${archiveTarget.label} (${archiveTarget.roleCode}) makes it assignable again immediately.`}
              </p>
            )}
            <Field label="Audit Reason (8-250 chars)">
              <Input
                data-role-archive-reason=""
                value={archiveReason}
                onChange={setArchiveReason}
                placeholder="Describe reason for archive/restore..."
              />
            </Field>
            <Field label="Live 6-Digit Super Admin TOTP Code">
              <Input
                data-role-archive-totp=""
                value={archiveTotp}
                onChange={setArchiveTotp}
                placeholder="000000"
              />
            </Field>
          </form>
        </Modal>
      )}

      {/* Invite Staff Modal */}
      {showInvite && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Invite Control Center Staff"
          className="admin-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3"
        >
          <Card className="admin-modal-panel w-full max-w-md p-4">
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
                  onChange={(v) => setInviteRole(v)}
                  options={activeRoleOptions}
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

      {/* Manage Existing Operator Modal */}
      {activeAction && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Manage Operator"
          className="admin-modal-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3"
        >
          <Card className="admin-modal-panel w-full max-w-md p-4">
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
                    onChange={(v) => setTargetRole(v)}
                    options={activeRoleOptions}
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

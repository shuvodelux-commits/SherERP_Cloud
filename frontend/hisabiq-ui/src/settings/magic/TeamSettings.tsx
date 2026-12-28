import {
  STAFF_DAY_WINDOW_OPTIONS,
  normalizeModuleDayWindows,
  type DayWindowValue,
  type NormalizedModulePermissions,
} from '../../utils/partyLedgerRulesUi.ts';
/** Magic Patterns TeamSettings source UI (artifact 238f01b4), adapted for preview + live connected Team/RBAC APIs. */
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Lock, Plus } from 'lucide-react';
import { AppSelect } from '../../components/AppSelect';
import { StaffCodeGeneratorButton } from '../../features/auth/StaffCodeGeneratorButton';
import { SettingCard } from '../ui';
import { Button, Modal } from './invoice/Ui';
import { useTenantSettings } from '../TenantSettingsProvider';
import { SettingsToggle } from './SettingsToggle';
import { useSession } from '../../integration/SessionProvider.tsx';
import {
  readTenantUsers,
  readTenantRoles,
  createTenantUser,
  updateTenantUserDisplayName,
  updateTenantUserRole,
  setTenantUserDisabled,
  createTenantRole,
  updateTenantRole,
  type ServerUsersEnvelope,
  type ServerRolesEnvelope,
  type ServerUser,
  type ServerRole,
} from '../../integration/settings-team.ts';
import { ApiError } from '../../integration/errors.ts';
import {
  createSherErpRole,
  deleteSherErpRole,
  deleteSherErpStaffUser,
  getHydratedSherErpSettings,
  inviteSherErpStaff,
  reissueSherErpStaffInvite,
  resetSherErpStaffPassword,
  setSherErpRoleStatus,
  setSherErpStaffUserStatus,
  updateSherErpRole,
  updateSherErpStaffUser,
  type SherErpHydratedRole,
  type SherErpHydratedUser,
} from '../../integration/shererp-live-store.ts';

/** Phase 1 design data is local-only. Server-side authorization remains unchanged. */
type Staff = { id: string; name: string; role: string; active: boolean };

const MAX_REFUND_TAKA = 1_000_000_000;

function exceedsCap(candidate: number | null, ceiling: number | null): boolean {
  if (ceiling === null) return false;
  if (candidate === null) return true;
  return candidate > ceiling;
}

function Input({
  value,
  onChange,
  placeholder = '',
  inputRef,
  invalid,
  errorId,
  disabled,
  type = 'text',
  autoComplete,
  min,
  step,
  dataTestAttr,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  invalid?: boolean;
  errorId?: string;
  disabled?: boolean;
  type?: 'text' | 'password' | 'email' | 'tel' | 'number';
  autoComplete?: string;
  min?: number;
  step?: number;
  dataTestAttr?: string;
}) {
  const extraProps = dataTestAttr ? { [dataTestAttr]: '' } : {};
  return (
    <input
      ref={inputRef}
      type={type}
      autoComplete={autoComplete}
      min={min}
      step={step}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      aria-invalid={invalid || undefined}
      aria-describedby={errorId}
      aria-errormessage={invalid ? errorId : undefined}
      disabled={disabled}
      {...extraProps}
      className="ref-control block h-9 w-full rounded-md border border-input bg-card px-3 text-[13px] text-ink outline-none focus-visible:border-teal-600 focus-visible:ring-2 focus-visible:ring-teal-500/20 disabled:opacity-60"
    />
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block min-w-0 text-[12px] font-medium text-ink-700">
      {label}
      <span className="mt-1.5 block font-normal">{children}</span>
    </label>
  );
}

function Select({
  value,
  onChange,
  options,
  describedBy,
}: {
  value: string;
  onChange: (value: string) => void;
  options: string[];
  describedBy?: string;
}) {
  return <AppSelect label="Role" value={value} options={options} onChange={onChange} describedBy={describedBy} className="w-full" />;
}

function Tag({ children, color }: { children: React.ReactNode; color: 'success' | 'neutral' }) {
  return (
    <span
      data-table-badge
      className={
        'inline-flex rounded-md px-2 py-1 text-[11px] font-medium ' +
        (color === 'success' ? 'bg-success-bg text-success' : 'bg-ink-50 text-ink-600')
      }
    >
      {children}
    </span>
  );
}

function localPreviewStaff(
  roleList: { id: string; name: string }[],
  employees: { id: string; name: string; roleIds: string[]; active: boolean }[],
): Staff[] {
  return employees.map((person) => {
    const role = person.roleIds[0] || 'viewer';
    const display =
      role === 'owner'
        ? 'Owner'
        : role === 'manager'
          ? 'Manager'
          : role === 'cashier'
            ? 'Sales'
            : role === 'viewer'
              ? 'Viewer'
              : (roleList.find((item) => item.id === role)?.name ?? 'Viewer');
    return { id: person.id, name: person.name, role: display, active: person.active };
  });
}

const roles: { role: string; can: string }[] = [
  { role: 'Owner', can: 'Everything, including business settings, cost, profit and support approvals.' },
  { role: 'Manager', can: 'Sales, purchases, stock and reports. Sees cost and profit.' },
  { role: 'Sales', can: 'Sales, POS and customer payments. Cannot see cost or profit.' },
  { role: 'Viewer', can: 'Read-only access to lists and reports.' },
];

const th = 'h-9 px-4 text-left text-xs font-medium text-ink-500';

type TeamReadState<T> = {
  status: 'waiting' | 'loading' | 'ready' | 'denied' | 'error' | 'locked';
  data: T | null;
};
type TeamReadRecord<T> = TeamReadState<T> & { key: string };
const emptyTeamRead = <T,>(status: TeamReadState<T>['status']): TeamReadState<T> => ({ status, data: null });

function isKnownHttpError(error: unknown): error is ApiError {
  return error instanceof ApiError && error.kind === 'http' && typeof error.status === 'number';
}

function formatApiError(error: unknown, fallback: string): string {
  if (error instanceof ApiError) {
    if (error.status === 401 || error.status === 403) {
      return error.message || 'Permission denied or session expired.';
    }
    if (error.status && [400, 404, 409, 422, 429].includes(error.status)) {
      return error.message || fallback;
    }
  }
  return fallback;
}

/** Source-pinned T02-R + Phase 2B: separate permissions for users and role details.
 * A session epoch/tenant change synchronously invalidates old data, even
 * before effect cleanup. No local employees are used in connected mode. */
function useVerifiedTeamReads() {
  const { mode, snapshot, store } = useSession();
  const { connectedAuthorizationPending } = useTenantSettings();
  const [userRecord, setUserRecord] = useState<TeamReadRecord<ServerUsersEnvelope['data']> | null>(null);
  const [roleRecord, setRoleRecord] = useState<TeamReadRecord<ServerRolesEnvelope['data']> | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const key =
    mode === 'connected' && snapshot.status === 'authenticated'
      ? `${snapshot.tenantId}:${snapshot.userId}:${snapshot.epoch}:${snapshot.accessToken}`
      : `${mode}:${snapshot.status}:${snapshot.epoch}`;
  const liveIdentity = useRef(key);
  liveIdentity.current = key;
  const canReadUsers =
    mode === 'connected' &&
    snapshot.status === 'authenticated' &&
    snapshot.permissions.includes('user.account.view');
  const canReadRoles =
    mode === 'connected' &&
    snapshot.status === 'authenticated' &&
    snapshot.permissions.includes('user.role.view');

  const reload = useCallback(() => {
    setReloadNonce((value) => value + 1);
  }, []);

  useEffect(() => {
    if (mode !== 'connected' || snapshot.status !== 'authenticated') return;
    const activeKey = key;
    const token = snapshot.accessToken;
    let active = true;
    const controllers: AbortController[] = [];
    const read = <T,>(
      authorized: boolean,
      setter: React.Dispatch<React.SetStateAction<TeamReadRecord<T> | null>>,
      request: (token: string, signal?: AbortSignal) => Promise<{ data: T }>,
      permission: 'user.account.view' | 'user.role.view',
    ) => {
      if (!authorized) return;
      const controller = new AbortController();
      controllers.push(controller);
      setter((prev) =>
        prev?.key === activeKey && prev.status === 'ready' ? prev : { key: activeKey, status: 'loading', data: null },
      );
      void request(token, controller.signal)
        .then(async (response) => {
          await store.revalidateAccess().catch(() => undefined);
          const current = store.getSnapshot();
          if (
            !active ||
            liveIdentity.current !== activeKey ||
            controller.signal.aborted ||
            current.status !== 'authenticated' ||
            current.epoch !== snapshot.epoch ||
            current.accessToken !== token ||
            !current.permissions.includes(permission)
          ) {
            return;
          }
          setter({ key: activeKey, status: 'ready', data: response.data });
        })
        .catch((error: unknown) => {
          if (!active || liveIdentity.current !== activeKey || controller.signal.aborted) return;
          const denied = error instanceof ApiError && (error.status === 401 || error.status === 403);
          setter({ key: activeKey, status: denied ? 'denied' : 'error', data: null });
        });
    };
    read(canReadUsers, setUserRecord, readTenantUsers, 'user.account.view');
    read(canReadRoles, setRoleRecord, readTenantRoles, 'user.role.view');
    return () => {
      active = false;
      for (const controller of controllers) controller.abort();
    };
  }, [mode, key, canReadUsers, canReadRoles, reloadNonce, store]);

  const status = (allowed: boolean) =>
    snapshot.status === 'locked' ? ('locked' as const) : allowed ? ('loading' as const) : ('denied' as const);
  const users: TeamReadState<ServerUsersEnvelope['data']> =
    mode !== 'connected'
      ? emptyTeamRead('waiting')
      : snapshot.status !== 'authenticated'
        ? emptyTeamRead(snapshot.status === 'locked' ? 'locked' : 'waiting')
        : connectedAuthorizationPending
          ? emptyTeamRead('loading')
          : !canReadUsers
            ? emptyTeamRead('denied')
            : userRecord?.key === key
              ? userRecord
              : emptyTeamRead(status(canReadUsers));
  const roleDetails: TeamReadState<ServerRolesEnvelope['data']> =
    mode !== 'connected'
      ? emptyTeamRead('waiting')
      : snapshot.status !== 'authenticated'
        ? emptyTeamRead(snapshot.status === 'locked' ? 'locked' : 'waiting')
        : connectedAuthorizationPending
          ? emptyTeamRead('loading')
          : !canReadRoles
            ? emptyTeamRead('denied')
            : roleRecord?.key === key
              ? roleRecord
              : emptyTeamRead(status(canReadRoles));

  const acceptUserWrite = useCallback(
    (updated: ServerUser, requestIdentity: string): boolean => {
      if (
        mode !== 'connected' ||
        snapshot.status !== 'authenticated' ||
        connectedAuthorizationPending ||
        !snapshot.permissions.includes('user.account.view') ||
        liveIdentity.current !== requestIdentity ||
        key !== requestIdentity
      ) {
        return false;
      }
      let accepted = false;
      setUserRecord((prev) => {
        if (prev?.key !== requestIdentity || prev.status !== 'ready' || !prev.data) {
          return prev;
        }
        accepted = true;
        const exists = prev.data.users.some((user) => user.id === updated.id);
        return {
          key: requestIdentity,
          status: 'ready',
          data: {
            ...prev.data,
            users: exists
              ? prev.data.users.map((user) => (user.id === updated.id ? updated : user))
              : [...prev.data.users, updated],
          },
        };
      });
      return accepted;
    },
    [mode, snapshot, connectedAuthorizationPending, key],
  );

  return { connected: mode === 'connected', identity: key, snapshot, store, users, roleDetails, acceptUserWrite, reload };
}

type LiveEditDraft = {
  identity: string;
  user: ServerUser;
  name: string;
  roleId: string;
  active: boolean;
  confirmPassword: string;
};

type LiveCreateDraft = {
  identity: string;
  displayName: string;
  phone: string;
  password: string;
  email: string;
  roleId: string;
};

type LiveRoleDraft = {
  identity: string;
  roleId: string | null;
  name: string;
  permissions: string[];
  unlimitedPerReturn: boolean;
  unlimitedPerDay: boolean;
  perReturnTaka: string;
  perDayTaka: string;
  origPerReturnMinor: number | null;
  origPerDayMinor: number | null;
};

const SHERERP_ROLE_MODULES = [
  { key: 'pos', label: 'POS / Billing' },
  { key: 'sales', label: 'Sales & Void' },
  { key: 'purchases', label: 'Purchases & Supplier Pay' },
  { key: 'products', label: 'Products & Stock' },
  { key: 'parties', label: 'Parties & Ledgers' },
  { key: 'expenses', label: 'Expenses' },
  { key: 'finance', label: 'Cash & Bank' },
  { key: 'warranty', label: 'Warranty & Serials' },
  { key: 'reports', label: 'Reports & Daybook' },
  { key: 'audit', label: 'Audit & Recycle Bin' },
  { key: 'settings', label: 'Shop Settings' },
] as const;

function SherErpTeamManagementPanel({ canEdit }: { canEdit: boolean }) {
  const { snapshot } = useSession();
  const isStaff = snapshot.status === 'authenticated' && snapshot.features.includes('staff-rbac');
  const ownerEditable = canEdit && !isStaff;
  const hydrated = getHydratedSherErpSettings();

  const [users, setUsers] = useState<SherErpHydratedUser[]>(() => [...(hydrated?.users ?? [])]);
  const [roles, setRoles] = useState<SherErpHydratedRole[]>(() => [...(hydrated?.roles ?? [])]);
  const [statusMsg, setStatusMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteName, setInviteName] = useState('');
  const [inviteMobile, setInviteMobile] = useState('');
  const [inviteRole, setInviteRole] = useState(() => hydrated?.roles[0]?.name || 'Cashier');
  const [issuedCode, setIssuedCode] = useState<{ label: string; token: string; shopId: string } | null>(null);

  const defaultModuleWindow = (): NormalizedModulePermissions => ({
    view: 'unlimited',
    add: true,
    edit: 'same',
    delete: 'none',
    editOpening: false,
    manualAdjustment: false,
  });

  const buildModuleWindows = (
    modules: readonly string[],
    rawPerms?: Record<string, unknown>,
  ): Record<string, NormalizedModulePermissions> => {
    const out: Record<string, NormalizedModulePermissions> = {};
    for (const mod of modules) {
      out[mod] = rawPerms && rawPerms[mod] !== undefined
        ? normalizeModuleDayWindows(rawPerms[mod])
        : defaultModuleWindow();
    }
    return out;
  };

  const [editUser, setEditUser] = useState<{ id: string; name: string; mobile: string; role: string; active: boolean; newPassword: string } | null>(null);
  const [roleEditor, setRoleEditor] = useState<{
    id: string | null;
    name: string;
    modules: string[];
    moduleWindows: Record<string, NormalizedModulePermissions>;
  } | null>(null);

  const assignableRoleNames = useMemo(() => {
    const names = roles.filter(r => r.status === 'Active' && r.name !== 'Administrator').map(r => r.name);
    return names.length > 0 ? names : ['Cashier', 'Manager'];
  }, [roles]);

  const handleInviteSubmit = async () => {
    if (!inviteName.trim() || !inviteMobile.trim()) {
      setErrorMsg('Enter staff name and BD mobile number.');
      return;
    }
    setBusy(true);
    setErrorMsg('');
    setStatusMsg('');
    const res = await inviteSherErpStaff({
      fullName: inviteName.trim(),
      mobile: inviteMobile.trim(),
      roleName: inviteRole || assignableRoleNames[0],
    });
    if (!res.ok || !res.data) {
      setBusy(false);
      setErrorMsg(res.message || 'Could not invite staff member.');
      return;
    }
    const activated = await setSherErpStaffUserStatus(res.data.userId, 'Active');
    const isNowActive = activated.ok;
    setBusy(false);
    setUsers(prev => [
      ...prev,
      {
        id: res.data!.userId,
        name: inviteName.trim(),
        email: '',
        phone: res.data!.mobile,
        roleId: res.data!.roleName,
        roleName: res.data!.roleName,
        disabled: !isNowActive,
      },
    ]);
    if (!isNowActive) {
      setIssuedCode({ label: inviteName.trim(), token: res.data.activationToken, shopId: res.data.shopId });
    } else {
      setIssuedCode(null);
    }
    setInviteOpen(false);
    setInviteName('');
    setInviteMobile('');
    setStatusMsg(
      isNowActive
        ? `${inviteName.trim()} added as Active. Click "Get 6-Digit Code" to send their login code on WhatsApp.`
        : 'Staff invitation created (15-minute single-use code ready below).',
    );
  };

  const handleReissueInvite = async (u: SherErpHydratedUser) => {
    setBusy(true);
    setErrorMsg('');
    const res = await reissueSherErpStaffInvite(u.id);
    setBusy(false);
    if (!res.ok || !res.data) {
      setErrorMsg(res.message || 'Could not reissue activation code.');
      return;
    }
    setIssuedCode({ label: u.name, token: res.data.activationToken, shopId: res.data.shopId });
    setStatusMsg(`Rotated 15-minute activation code for ${u.name}.`);
  };

  const handleSaveUser = async () => {
    if (!editUser) return;
    setBusy(true);
    setErrorMsg('');
    const upd = await updateSherErpStaffUser(editUser.id, {
      name: editUser.name.trim(),
      mobile: editUser.mobile.trim(),
      role: editUser.role,
    });
    if (!upd.ok) {
      setBusy(false);
      setErrorMsg(upd.message || 'Could not update staff member.');
      return;
    }
    const existing = users.find(u => u.id === editUser.id);
    if (existing && existing.disabled === editUser.active) {
      await setSherErpStaffUserStatus(editUser.id, editUser.active ? 'Active' : 'Inactive');
    }
    if (editUser.newPassword.trim().length >= 8) {
      await resetSherErpStaffPassword(editUser.id, editUser.newPassword.trim());
    }
    setUsers(prev =>
      prev.map(u =>
        u.id === editUser.id
          ? { ...u, name: editUser.name.trim(), phone: editUser.mobile.trim(), roleName: editUser.role, roleId: editUser.role, disabled: !editUser.active }
          : u,
      ),
    );
    setBusy(false);
    setEditUser(null);
    setStatusMsg('Staff account updated.');
  };

  const handleDeleteUser = async (u: SherErpHydratedUser) => {
    setBusy(true);
    setErrorMsg('');
    const res = await deleteSherErpStaffUser(u.id);
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(res.message || 'Could not delete staff member.');
      return;
    }
    setUsers(prev => prev.filter(item => item.id !== u.id));
    setEditUser(null);
    setStatusMsg(`Removed ${u.name}.`);
  };

  const handleSaveRole = async () => {
    if (!roleEditor || !roleEditor.name.trim()) {
      setErrorMsg('Enter a role name.');
      return;
    }
    const permissions: Record<string, {
      view: DayWindowValue;
      add: boolean;
      edit: DayWindowValue;
      delete: DayWindowValue;
      editOpening?: boolean;
      manualAdjustment?: boolean;
    }> = {};
    for (const mod of roleEditor.modules) {
      const win = roleEditor.moduleWindows[mod] ?? defaultModuleWindow();
      permissions[mod] = {
        view: win.view,
        add: win.add,
        edit: win.edit,
        delete: win.delete,
        ...(mod === 'parties' ? { editOpening: win.editOpening, manualAdjustment: win.manualAdjustment } : {}),
      };
    }
    setBusy(true);
    setErrorMsg('');
    if (!roleEditor.id) {
      const res = await createSherErpRole({ name: roleEditor.name.trim(), permissions });
      setBusy(false);
      if (!res.ok || !res.data) {
        setErrorMsg(res.message || 'Could not create role.');
        return;
      }
      setRoles(prev => [...prev, { id: res.data!.id, name: roleEditor.name.trim(), status: 'Active', permissions, userCount: 0 }]);
      setStatusMsg(`Created role ${roleEditor.name.trim()}.`);
    } else {
      const res = await updateSherErpRole(roleEditor.id, { name: roleEditor.name.trim(), permissions });
      setBusy(false);
      if (!res.ok) {
        setErrorMsg(res.message || 'Could not update role.');
        return;
      }
      setRoles(prev => prev.map(r => (r.id === roleEditor.id ? { ...r, name: roleEditor.name.trim(), permissions } : r)));
      setStatusMsg(`Updated role ${roleEditor.name.trim()}.`);
    }
    setRoleEditor(null);
  };

  const handleToggleRoleStatus = async (r: SherErpHydratedRole) => {
    const nextStatus = r.status === 'Active' ? 'Inactive' : 'Active';
    setBusy(true);
    const res = await setSherErpRoleStatus(r.id, nextStatus);
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(res.message || 'Could not change role status.');
      return;
    }
    setRoles(prev => prev.map(item => (item.id === r.id ? { ...item, status: nextStatus } : item)));
    setStatusMsg(`Role ${r.name} marked ${nextStatus}.`);
  };

  const handleDeleteRole = async (r: SherErpHydratedRole) => {
    setBusy(true);
    const res = await deleteSherErpRole(r.id);
    setBusy(false);
    if (!res.ok) {
      setErrorMsg(res.message || 'Could not delete role.');
      return;
    }
    setRoles(prev => prev.filter(item => item.id !== r.id));
    setStatusMsg(`Deleted role ${r.name}.`);
  };

  return (
    <div className="min-w-0 max-w-full space-y-3 overflow-x-hidden" data-settings-shererp-team="">
      <SettingCard
        title="Users & roles"
        titleBn="ব্যবহারকারী ও ভূমিকা"
        description={ownerEditable ? 'Live Shop Staff & RBAC · সার্ভার-সংরক্ষিত কর্মী ও অনুমতি' : 'Live team directory (Owner required for edits)'}
        bodyClassName=""
        actions={
          ownerEditable ? (
            <div className="flex flex-wrap items-center gap-2">
              <Button kind="outline" disabled={busy} onClick={() => { setErrorMsg(''); const initialMods = ['pos', 'sales', 'products', 'parties']; setRoleEditor({ id: null, name: '', modules: initialMods, moduleWindows: buildModuleWindows(initialMods) }); }}>
                <Plus className="size-4" />
                Create role
              </Button>
              <Button kind="primary" disabled={busy} onClick={() => { setErrorMsg(''); setInviteRole(assignableRoleNames[0] || 'Cashier'); setInviteOpen(true); }}>
                <Plus className="size-4" />
                Invite staff
              </Button>
            </div>
          ) : undefined
        }
      >
        {statusMsg && <p role="status" className="mx-4 mt-3 text-xs text-teal-700">{statusMsg}</p>}
        {errorMsg && <p role="alert" className="mx-4 mt-3 text-xs text-danger">{errorMsg}</p>}
        {issuedCode && (
          <div className="mx-4 mt-3 rounded-lg border border-teal-200 bg-teal-50 p-3 text-xs text-teal-900" data-shererp-activation-code="">
            <p className="font-semibold">15-minute activation code for {issuedCode.label}</p>
            <p className="mt-1 break-all font-mono text-[11px]">{issuedCode.token}</p>
            <p className="mt-1 text-[11px] text-teal-700">Shop ID: {issuedCode.shopId}</p>
          </div>
        )}
        <div className="min-w-0 max-w-full w-full overflow-x-auto" style={{ contain: 'layout paint' }}>
          <table data-erp-table data-settings-team-table className="w-full min-w-[520px] text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Team member</th>
                <th className={th}>Mobile</th>
                <th className={th}>Role</th>
                <th className={th}>Status</th>
                <th className={`${th} text-right`}><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {users.map(u => (
                <tr key={u.id} className="border-b border-ink-100 last:border-0">
                  <td className="px-4 py-2 font-medium text-ink">{u.name}</td>
                  <td className="px-4 py-2 text-ink-600">{u.phone || '—'}</td>
                  <td className="px-4 py-2 text-ink-600">{u.roleName}</td>
                  <td className="px-4 py-2"><Tag color={!u.disabled ? 'success' : 'neutral'}>{!u.disabled ? 'Active' : 'Inactive'}</Tag></td>
                  <td className="px-4 py-2 text-right">
                    {ownerEditable && (
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        {!u.disabled && u.phone ? (
                          <StaffCodeGeneratorButton
                            mobile={u.phone}
                            staffName={u.name}
                            disabled={busy}
                            onGenerated={(res) => {
                              setErrorMsg('');
                              setStatusMsg(`6-digit code ready for ${u.name} (${res.code}, valid 10 min).`);
                            }}
                          />
                        ) : (
                          <Button kind="ghost" disabled={busy} onClick={() => void handleReissueInvite(u)}>Code</Button>
                        )}
                        <Button kind="ghost" disabled={busy} onClick={() => { setErrorMsg(''); setEditUser({ id: u.id, name: u.name, mobile: u.phone, role: u.roleName, active: !u.disabled, newPassword: '' }); }}>Edit</Button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {users.length === 0 && (
                <tr><td colSpan={5} className="px-4 py-6 text-center text-xs text-ink-500">No staff invited yet. Click Invite staff to create a Cashier or Manager.</td></tr>
              )}
            </tbody>
          </table>
        </div>

        <div className="border-t border-ink-100 px-4 py-3">
          <h3 className="text-xs font-medium text-ink-500">Shop roles</h3>
          <dl className="mt-2 grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
            {roles.map(r => (
              <div key={r.id} className="flex items-start justify-between gap-2 rounded-md border border-ink-100 p-2.5">
                <div className="min-w-0">
                  <dt className="font-medium text-ink">{r.name} <span className="text-[11px] font-normal text-ink-500">({r.status})</span></dt>
                  <dd className="text-xs text-ink-500">{Object.keys(r.permissions).join(', ') || 'No modules'}</dd>
                </div>
                {ownerEditable && r.name !== 'Administrator' && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button kind="ghost" disabled={busy} onClick={() => { const mods = Object.keys(r.permissions); setRoleEditor({ id: r.id, name: r.name, modules: mods, moduleWindows: buildModuleWindows(mods, r.permissions) }); }}>Edit</Button>
                    <Button kind="ghost" disabled={busy} onClick={() => void handleToggleRoleStatus(r)}>{r.status === 'Active' ? 'Pause' : 'Enable'}</Button>
                    <Button kind="ghost" disabled={busy} onClick={() => void handleDeleteRole(r)}>Delete</Button>
                  </div>
                )}
              </div>
            ))}
          </dl>
        </div>
      </SettingCard>

      {inviteOpen && (
        <Modal
          title="Invite staff member"
          onClose={() => !busy && setInviteOpen(false)}
          footer={
            <>
              <Button onClick={() => setInviteOpen(false)} disabled={busy}>Cancel</Button>
              <Button kind="primary" onClick={() => void handleInviteSubmit()} disabled={busy}>{busy ? 'Issuing…' : 'Create invite code'}</Button>
            </>
          }
        >
          <div className="space-y-3">
            <Field label="Full name"><Input value={inviteName} onChange={setInviteName} placeholder="e.g. Anis Cashier" /></Field>
            <Field label="Mobile number (BD)"><Input type="tel" value={inviteMobile} onChange={setInviteMobile} placeholder="017XXXXXXXX" /></Field>
            <div className="text-[12px] font-medium text-ink-700">
              <span className="block">Role</span>
              <span className="mt-1 block font-normal">
                <Select value={inviteRole} onChange={setInviteRole} options={assignableRoleNames} />
              </span>
            </div>
          </div>
        </Modal>
      )}

      {editUser && (
        <Modal
          title={`Edit ${editUser.name}`}
          onClose={() => !busy && setEditUser(null)}
          footer={
            <>
              <Button onClick={() => void handleDeleteUser({ id: editUser.id, name: editUser.name, email: '', phone: editUser.mobile, roleId: editUser.role, roleName: editUser.role, disabled: !editUser.active })} disabled={busy}>Delete</Button>
              <Button onClick={() => setEditUser(null)} disabled={busy}>Cancel</Button>
              <Button kind="primary" onClick={() => void handleSaveUser()} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Button>
            </>
          }
        >
          <div className="space-y-3">
            <Field label="Name"><Input value={editUser.name} onChange={name => setEditUser({ ...editUser, name })} /></Field>
            <Field label="Mobile"><Input type="tel" value={editUser.mobile} onChange={mobile => setEditUser({ ...editUser, mobile })} /></Field>
            <div className="text-[12px] font-medium text-ink-700">
              <span className="block">Role</span>
              <span className="mt-1 block font-normal">
                <Select value={editUser.role} onChange={role => setEditUser({ ...editUser, role })} options={assignableRoleNames} />
              </span>
            </div>
            <Field label="Reset password (optional, min 8 chars)">
              <Input type="password" value={editUser.newPassword} onChange={newPassword => setEditUser({ ...editUser, newPassword })} placeholder="Leave blank to keep current" />
            </Field>
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-medium text-ink">Active</span>
              <SettingsToggle checked={editUser.active} aria-label="Active" onCheckedChange={active => setEditUser({ ...editUser, active })} />
            </div>
          </div>
        </Modal>
      )}

      {roleEditor && (
        <Modal
          title={roleEditor.id ? `Edit role: ${roleEditor.name}` : 'Create custom role'}
          onClose={() => !busy && setRoleEditor(null)}
          footer={
            <>
              <Button onClick={() => setRoleEditor(null)} disabled={busy}>Cancel</Button>
              <Button kind="primary" onClick={() => void handleSaveRole()} disabled={busy}>{busy ? 'Saving…' : 'Save role'}</Button>
            </>
          }
        >
          <div className="max-h-[68vh] space-y-3 overflow-y-auto pr-1">
            <Field label="Role name"><Input value={roleEditor.name} onChange={name => setRoleEditor({ ...roleEditor, name })} placeholder="e.g. Cashier" /></Field>
            <div className="space-y-2">
              <p className="text-[12px] font-medium text-ink-700">Permitted modules &amp; View / Edit / Delete day-windows</p>
              <div className="space-y-2">
                {SHERERP_ROLE_MODULES.map(m => {
                  const checked = roleEditor.modules.includes(m.key);
                  const win = roleEditor.moduleWindows[m.key] ?? defaultModuleWindow();
                  const updateWin = (patch: Partial<NormalizedModulePermissions>) =>
                    setRoleEditor({
                      ...roleEditor,
                      moduleWindows: {
                        ...roleEditor.moduleWindows,
                        [m.key]: { ...win, ...patch },
                      },
                    });
                  return (
                    <div key={m.key} className="rounded-md border border-ink-100 p-2 text-xs text-ink-700">
                      <div className="flex items-center justify-between gap-2">
                        <label className="flex cursor-pointer items-center gap-2 font-medium text-ink">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => {
                              const nextModules = checked
                                ? roleEditor.modules.filter(x => x !== m.key)
                                : [...roleEditor.modules, m.key];
                              const nextWindows = { ...roleEditor.moduleWindows };
                              if (!checked && !nextWindows[m.key]) {
                                nextWindows[m.key] = defaultModuleWindow();
                              }
                              setRoleEditor({
                                ...roleEditor,
                                modules: nextModules,
                                moduleWindows: nextWindows,
                              });
                            }}
                          />
                          <span>{m.label}</span>
                        </label>
                        {checked && (
                          <label className="inline-flex cursor-pointer items-center gap-1 text-[11px] text-ink-600">
                            <input
                              type="checkbox"
                              checked={win.add}
                              onChange={e => updateWin({ add: e.target.checked })}
                            />
                            <span>Add</span>
                          </label>
                        )}
                      </div>
                      {checked && (
                        <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-3">
                          <label className="space-y-0.5 text-[11px] text-ink-600">
                            <span className="block">View window</span>
                            <select
                              data-testid={`role-window-view-${m.key}`}
                              value={win.view}
                              onChange={e => updateWin({ view: e.target.value as DayWindowValue })}
                              className="h-8 w-full rounded border border-ink-200 bg-card px-1.5 text-xs text-ink"
                            >
                              {STAFF_DAY_WINDOW_OPTIONS.map(opt => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                              ))}
                            </select>
                          </label>
                          <label className="space-y-0.5 text-[11px] text-ink-600">
                            <span className="block">Edit window</span>
                            <select
                              data-testid={`role-window-edit-${m.key}`}
                              value={win.edit}
                              onChange={e => updateWin({ edit: e.target.value as DayWindowValue })}
                              className="h-8 w-full rounded border border-ink-200 bg-card px-1.5 text-xs text-ink"
                            >
                              {STAFF_DAY_WINDOW_OPTIONS.map(opt => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                              ))}
                            </select>
                          </label>
                          <label className="space-y-0.5 text-[11px] text-ink-600">
                            <span className="block">Delete window</span>
                            <select
                              data-testid={`role-window-delete-${m.key}`}
                              value={win.delete}
                              onChange={e => updateWin({ delete: e.target.value as DayWindowValue })}
                              className="h-8 w-full rounded border border-ink-200 bg-card px-1.5 text-xs text-ink"
                            >
                              {STAFF_DAY_WINDOW_OPTIONS.map(opt => (
                                <option key={opt.value} value={opt.value}>{opt.label}</option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}
                      {checked && m.key === 'parties' && (
                        <div className="mt-2 flex flex-wrap gap-3 border-t border-ink-100 pt-2 text-[11px]">
                          <label className="inline-flex cursor-pointer items-center gap-1.5">
                            <input
                              type="checkbox"
                              data-testid="role-party-edit-opening"
                              checked={win.editOpening}
                              onChange={e => updateWin({ editOpening: e.target.checked })}
                            />
                            <span>Allow edit Opening Balance (শুরুর জের)</span>
                          </label>
                          <label className="inline-flex cursor-pointer items-center gap-1.5">
                            <input
                              type="checkbox"
                              data-testid="role-party-manual-adjustment"
                              checked={win.manualAdjustment}
                              onChange={e => updateWin({ manualAdjustment: e.target.checked })}
                            />
                            <span>Allow Manual Adjustment &amp; Bad Debt</span>
                          </label>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

export function TeamSettings({ canEdit, onDirtyChange }: { canEdit: boolean; onDirtyChange: (dirty: boolean) => void }) {
  const { mode } = useSession();
  if (mode === 'shererp') {
    return <SherErpTeamManagementPanel canEdit={canEdit} />;
  }
  return <TeamSettingsLegacyAndConnected canEdit={canEdit} onDirtyChange={onDirtyChange} />;
}

function TeamSettingsLegacyAndConnected({ canEdit, onDirtyChange }: { canEdit: boolean; onDirtyChange: (dirty: boolean) => void }) {
  const { state, actorId } = useTenantSettings();
  const live = useVerifiedTeamReads();
  const source = state.sections.team;
  const actor = source.employees.find((person) => person.id === actorId);
  const actorRoleLabel =
    actor?.roleIds.map((id) => source.roles.find((role) => role.id === id)?.name ?? id).join(' · ') ?? 'Team member';
  const [staff, setStaff] = useState<Staff[]>(() => localPreviewStaff(source.roles, source.employees));
  const [initialStaff] = useState<Staff[]>(() => localPreviewStaff(source.roles, source.employees));
  const [feedback, setFeedback] = useState('');
  const [liveFeedback, setLiveFeedback] = useState('');
  const [liveError, setLiveError] = useState('');
  const [liveSaving, setLiveSaving] = useState(false);
  const [liveNeedsReload, setLiveNeedsReload] = useState(false);

  const [liveEditor, setLiveEditor] = useState<LiveEditDraft | null>(null);
  const [liveCreate, setLiveCreate] = useState<LiveCreateDraft | null>(null);
  const [liveRoleEditor, setLiveRoleEditor] = useState<LiveRoleDraft | null>(null);

  const activeLiveEditor = liveEditor?.identity === live.identity ? liveEditor : null;
  const activeLiveCreate = liveCreate?.identity === live.identity ? liveCreate : null;
  const activeLiveRoleEditor = liveRoleEditor?.identity === live.identity ? liveRoleEditor : null;

  const pendingLive = useRef<AbortController | null>(null);
  const currentIdentity = useRef(live.identity);
  currentIdentity.current = live.identity;

  const authSnap = live.connected && live.snapshot.status === 'authenticated' ? live.snapshot : null;
  const principalKey = authSnap ? `${authSnap.tenantId}:${authSnap.userId}` : `${live.connected}:${live.snapshot.status}`;

  const selfUser =
    authSnap && live.users.status === 'ready' && live.users.data
      ? (live.users.data.users.find((u) => u.id === authSnap.userId) ?? null)
      : null;
  const selfRoleObj = useMemo<ServerRole | null>(() => {
    if (!authSnap || live.roleDetails.status !== 'ready' || !live.roleDetails.data) return null;
    if (selfUser) {
      const byId = live.roleDetails.data.roles.find((r) => r.id === selfUser.roleId);
      if (byId) return byId;
    }
    const byName = live.roleDetails.data.roles.find(
      (r) => r.name.toLowerCase() === authSnap.roleName.trim().toLowerCase(),
    );
    return byName ?? null;
  }, [authSnap, selfUser, live.roleDetails]);

  const selfRoleCode = useMemo(() => {
    if (!authSnap) return null;
    if (selfRoleObj) return selfRoleObj.code;
    if (selfUser && live.users.status === 'ready' && live.users.data) {
      const match = live.users.data.roles.find((r) => r.id === selfUser.roleId);
      if (match) return match.code;
    }
    return authSnap.roleName.toLowerCase() === 'owner' ? 'owner' : null;
  }, [authSnap, selfRoleObj, selfUser, live.users]);
  const isOwner = selfRoleCode === 'owner';

  const canDelegateRoleObj = useCallback(
    (targetRole: ServerRole): boolean => {
      if (!authSnap) return false;
      if (isOwner) return true;
      if (targetRole.code === 'owner' || !selfRoleObj) return false;
      for (const perm of targetRole.permissions) {
        if (!authSnap.permissions.includes(perm)) return false;
      }
      if (
        exceedsCap(targetRole.cashRefundPerReturnMinor, selfRoleObj.cashRefundPerReturnMinor) ||
        exceedsCap(targetRole.cashRefundPerDayMinor, selfRoleObj.cashRefundPerDayMinor)
      ) {
        return false;
      }
      return true;
    },
    [authSnap, isOwner, selfRoleObj],
  );

  const canCreateLive =
    authSnap !== null && authSnap.permissions.includes('user.account.create') && live.users.status === 'ready';
  const canEditLive =
    authSnap !== null &&
    authSnap.permissions.includes('user.account.view') &&
    authSnap.permissions.includes('user.account.edit') &&
    live.users.status === 'ready';
  const canChangeRoleLive = canEditLive && authSnap !== null && authSnap.permissions.includes('user.role.manage');
  const canDisableLive =
    authSnap !== null &&
    authSnap.permissions.includes('user.account.view') &&
    authSnap.permissions.includes('user.account.disable') &&
    live.users.status === 'ready';
  const canOpenMemberActions = canEditLive || canDisableLive;
  const canManageRolesLive =
    authSnap !== null &&
    authSnap.permissions.includes('user.role.view') &&
    authSnap.permissions.includes('user.role.manage') &&
    live.roleDetails.status === 'ready';

  const roleById = useMemo(() => {
    const map = new Map<string, ServerRole>();
    if (live.roleDetails.status === 'ready' && live.roleDetails.data) {
      for (const r of live.roleDetails.data.roles) map.set(r.id, r);
    }
    return map;
  }, [live.roleDetails]);

  const assignableRoles = useMemo(() => {
    const list = live.users.status === 'ready' && live.users.data ? live.users.data.roles : [];
    if (isOwner) return list;
    return list.filter((r) => {
      if (r.code === 'owner') return false;
      const detailed = roleById.get(r.id);
      return detailed ? canDelegateRoleObj(detailed) : true;
    });
  }, [live.users, isOwner, roleById, canDelegateRoleObj]);

  const canManageTargetUser = useCallback(
    (user: ServerUser): boolean => {
      if (!canOpenMemberActions) return false;
      if (isOwner) return true;
      const detailed = roleById.get(user.roleId);
      if (detailed) return canDelegateRoleObj(detailed);
      return user.roleName.trim().toLowerCase() !== 'owner';
    },
    [canOpenMemberActions, isOwner, roleById, canDelegateRoleObj],
  );

  const roleCatalogueByGroup = useMemo(() => {
    const catalogue = live.roleDetails.status === 'ready' && live.roleDetails.data ? live.roleDetails.data.catalogue : [];
    const allowed =
      isOwner || authSnap === null
        ? catalogue
        : catalogue.filter((entry) => authSnap.permissions.includes(entry.code));
    const grouped = new Map<string, typeof allowed>();
    for (const item of allowed) {
      const bucket = grouped.get(item.group) ?? [];
      bucket.push(item);
      grouped.set(item.group, bucket);
    }
    return Array.from(grouped.entries());
  }, [live.roleDetails, isOwner, authSnap]);

  const liveEditDirty = Boolean(
    activeLiveEditor &&
      (activeLiveEditor.name !== activeLiveEditor.user.displayName ||
        activeLiveEditor.roleId !== activeLiveEditor.user.roleId ||
        activeLiveEditor.active !== !activeLiveEditor.user.disabled),
  );
  const dirty = live.connected
    ? liveEditDirty || Boolean(activeLiveCreate) || Boolean(activeLiveRoleEditor)
    : JSON.stringify(staff) !== JSON.stringify(initialStaff);

  useEffect(() => {
    setLiveSaving(false);
    setLiveEditor((prev) => (prev ? { ...prev, confirmPassword: '' } : null));
    return () => {
      pendingLive.current?.abort();
      pendingLive.current = null;
    };
  }, [live.identity]);

  useEffect(() => {
    setLiveEditor(null);
    setLiveCreate(null);
    setLiveRoleEditor(null);
    setLiveError('');
    setLiveFeedback('');
    setLiveNeedsReload(false);
  }, [principalKey]);

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const [editor, setEditor] = useState<Staff | null>(null);
  const [error, setError] = useState('');
  const [errorField, setErrorField] = useState<'name' | 'role' | 'active' | null>(null);
  const errorId = useId();
  const nameInputRef = useRef<HTMLInputElement>(null);
  const activeInputRef = useRef<HTMLInputElement>(null);
  const roleControlRef = useRef<HTMLDivElement>(null);
  const clearError = () => {
    setError('');
    setErrorField(null);
  };
  const showError = (message: string, field: 'name' | 'role' | 'active') => {
    setError(message);
    setErrorField(field);
    if (field === 'name') nameInputRef.current?.focus();
    if (field === 'active') activeInputRef.current?.focus();
    if (field === 'role') roleControlRef.current?.querySelector<HTMLElement>('[role="combobox"]')?.focus();
  };
  const isNew = editor ? !staff.some((s) => s.id === editor.id) : false;
  const owners = staff.filter((s) => s.role === 'Owner' && s.active).length;

  const visibleStaff: Staff[] = live.connected
    ? live.users.status === 'ready' && live.users.data !== null
      ? live.users.data.users.map((user) => ({
          id: user.id,
          name: user.displayName,
          role: user.roleName,
          active: !user.disabled,
        }))
      : []
    : staff;

  const roleDescriptions = live.connected
    ? live.roleDetails.status === 'ready' && live.roleDetails.data !== null
      ? live.roleDetails.data.roles.map((role) => ({
          roleObj: role,
          role: role.name,
          can:
            role.permissions
              .map((code) => live.roleDetails.data?.catalogue.find((entry) => entry.code === code)?.label || code)
              .join(' · ') || 'No permissions assigned',
        }))
      : []
    : roles.map((r) => ({ roleObj: null as ServerRole | null, ...r }));

  const saveLiveCreate = async () => {
    if (
      !canCreateLive ||
      liveNeedsReload ||
      live.snapshot.status !== 'authenticated' ||
      !activeLiveCreate ||
      liveSaving ||
      pendingLive.current
    ) {
      return;
    }
    const displayName = activeLiveCreate.displayName.trim();
    const phone = activeLiveCreate.phone.trim();
    const password = activeLiveCreate.password;
    const email = activeLiveCreate.email.trim();
    const roleId = activeLiveCreate.roleId;

    if (!displayName || displayName.length > 120) {
      setLiveError('Enter a name between 1 and 120 characters.');
      return;
    }
    if (!/^(\+?88)?01[3-9]\d{8}$/.test(phone.replace(/[\s-]/g, ''))) {
      setLiveError('Enter a valid Bangladesh mobile number (01XXXXXXXXX).');
      return;
    }
    if (password.length < 8 || password.length > 200) {
      setLiveError('Password must be 8 to 200 characters.');
      return;
    }
    if (!roleId) {
      setLiveError('Select a role for this team member.');
      return;
    }

    const controller = new AbortController();
    pendingLive.current = controller;
    const requestIdentity = live.identity;
    const token = live.snapshot.accessToken;
    setLiveSaving(true);
    setLiveError('');
    setLiveFeedback('');
    try {
      const response = await createTenantUser(
        token,
        { displayName, phone, password, roleId, email: email || null },
        controller.signal,
      );
      if (controller.signal.aborted || currentIdentity.current !== requestIdentity) return;
      live.acceptUserWrite(response.data, requestIdentity);
      setLiveCreate(null);
      setLiveFeedback(`Team member ${response.data.displayName} created. · নতুন ব্যবহারকারী যুক্ত হয়েছে।`);
      live.reload();
    } catch (err: unknown) {
      if (controller.signal.aborted || currentIdentity.current !== requestIdentity) return;
      if (!isKnownHttpError(err)) {
        setLiveNeedsReload(true);
        setLiveError('Account creation outcome is unknown. Refresh from server before retrying.');
      } else {
        setLiveError(formatApiError(err, 'Could not create team member. Check the details and try again.'));
      }
    } finally {
      if (pendingLive.current === controller) pendingLive.current = null;
      if (currentIdentity.current === requestIdentity) setLiveSaving(false);
    }
  };

  const saveLive = async () => {
    if (
      !canOpenMemberActions ||
      liveNeedsReload ||
      live.snapshot.status !== 'authenticated' ||
      !activeLiveEditor ||
      liveSaving ||
      pendingLive.current ||
      live.users.status !== 'ready' ||
      !live.users.data
    ) {
      return;
    }
    const sourceUser = live.users.data.users.find((user) => user.id === activeLiveEditor.user.id);
    if (
      !sourceUser ||
      sourceUser.roleId !== activeLiveEditor.user.roleId ||
      sourceUser.displayName !== activeLiveEditor.user.displayName ||
      sourceUser.disabled !== activeLiveEditor.user.disabled
    ) {
      setLiveError('The account changed on the server. Close and reload before saving.');
      return;
    }
    const trimmed = activeLiveEditor.name.trim();
    if (!trimmed || trimmed.length > 120) {
      setLiveError('Enter a name between 1 and 120 characters.');
      return;
    }

    const nameChanged = canEditLive && trimmed !== sourceUser.displayName;
    const roleChanged = canChangeRoleLive && activeLiveEditor.roleId !== sourceUser.roleId;
    const disabledChanged = canDisableLive && activeLiveEditor.active === sourceUser.disabled;
    if (!nameChanged && !roleChanged && !disabledChanged) {
      setLiveEditor(null);
      return;
    }

    const needsStepUp = roleChanged || disabledChanged;
    const confirmPassword = activeLiveEditor.confirmPassword;
    if (needsStepUp && !confirmPassword) {
      setLiveError('Enter your current password to confirm this security change.');
      return;
    }

    const controller = new AbortController();
    pendingLive.current = controller;
    const requestIdentity = live.identity;
    const token = live.snapshot.accessToken;
    setLiveSaving(true);
    setLiveError('');
    setLiveFeedback('');
    let latestUser: ServerUser = sourceUser;
    let statusStepCommitted = false;

    try {
      // Execute step-up status change FIRST so wrong password or last-owner/plan limits never leave a partial unauthenticated rename.
      if (disabledChanged) {
        const res = await setTenantUserDisabled(
          token,
          latestUser,
          !activeLiveEditor.active,
          confirmPassword,
          controller.signal,
        );
        if (controller.signal.aborted || currentIdentity.current !== requestIdentity) return;
        latestUser = res.data;
        statusStepCommitted = true;
        live.acceptUserWrite(latestUser, requestIdentity);
      }

      if (roleChanged) {
        const res = await updateTenantUserRole(
          token,
          latestUser,
          trimmed,
          activeLiveEditor.roleId,
          confirmPassword,
          controller.signal,
        );
        if (controller.signal.aborted || currentIdentity.current !== requestIdentity) return;
        latestUser = res.data;
        live.acceptUserWrite(latestUser, requestIdentity);
      } else if (nameChanged) {
        const res = await updateTenantUserDisplayName(token, latestUser, trimmed, controller.signal);
        if (controller.signal.aborted || currentIdentity.current !== requestIdentity) return;
        latestUser = res.data;
        live.acceptUserWrite(latestUser, requestIdentity);
      }

      setLiveEditor(null);
      setLiveFeedback('Verified team member updated on the server. · ব্যবহারকারীর তথ্য সার্ভারে সংরক্ষিত হয়েছে।');
      if (latestUser.id === live.snapshot.userId) {
        void live.store.revalidateAccess().catch(() => undefined);
      }
      if (roleChanged || disabledChanged) {
        live.reload();
      }
    } catch (err: unknown) {
      if (controller.signal.aborted || currentIdentity.current !== requestIdentity) return;
      const unknown = !isKnownHttpError(err);
      if (unknown) setLiveNeedsReload(true);
      const detail = unknown
        ? 'Outcome is unknown. Refresh from server before trying again.'
        : formatApiError(err, 'Save not confirmed. Review the account status and try again.');
      setLiveError(
        statusStepCommitted
          ? `Account status was updated on the server, but name/role update failed: ${detail}`
          : detail,
      );
      // Always clear plaintext step-up password on error; sync committed Step 1 state if partial.
      setLiveEditor((prev) =>
        prev && prev.identity === requestIdentity
          ? {
              ...prev,
              user: latestUser,
              active: statusStepCommitted ? !latestUser.disabled : prev.active,
              confirmPassword: '',
            }
          : prev,
      );
      if (statusStepCommitted) {
        live.reload();
      }
    } finally {
      if (pendingLive.current === controller) pendingLive.current = null;
      if (currentIdentity.current === requestIdentity) setLiveSaving(false);
    }
  };

  const saveLiveRole = async () => {
    if (
      !canManageRolesLive ||
      liveNeedsReload ||
      live.snapshot.status !== 'authenticated' ||
      !activeLiveRoleEditor ||
      liveSaving ||
      pendingLive.current
    ) {
      return;
    }
    const name = activeLiveRoleEditor.name.trim();
    if (name.length < 2 || name.length > 60) {
      setLiveError('Enter a role name between 2 and 60 characters.');
      return;
    }
    if (activeLiveRoleEditor.permissions.length === 0) {
      setLiveError('Select at least one permission for this role.');
      return;
    }

    const parseCapMinor = (
      unlimited: boolean,
      rawTaka: string,
      origMinor: number | null,
      label: string,
    ): number | null | 'INVALID' => {
      if (unlimited && isOwner) return null;
      const origTakaStr = origMinor === null ? '' : String(Math.floor(origMinor / 100));
      if (origMinor !== null && origMinor % 100 !== 0 && rawTaka.trim() === origTakaStr) {
        return origMinor;
      }
      const taka = Number(rawTaka || '0');
      if (
        !Number.isFinite(taka) ||
        taka < 0 ||
        taka > MAX_REFUND_TAKA ||
        !Number.isInteger(taka) ||
        !Number.isSafeInteger(taka * 100)
      ) {
        setLiveError(`${label} must be a whole non-negative Taka amount up to ${MAX_REFUND_TAKA}.`);
        return 'INVALID';
      }
      return taka * 100;
    };

    const perReturnMinor = parseCapMinor(
      activeLiveRoleEditor.unlimitedPerReturn,
      activeLiveRoleEditor.perReturnTaka,
      activeLiveRoleEditor.origPerReturnMinor,
      'Per-return cash refund cap',
    );
    if (perReturnMinor === 'INVALID') return;

    const perDayMinor = parseCapMinor(
      activeLiveRoleEditor.unlimitedPerDay,
      activeLiveRoleEditor.perDayTaka,
      activeLiveRoleEditor.origPerDayMinor,
      'Daily cash refund cap',
    );
    if (perDayMinor === 'INVALID') return;

    const controller = new AbortController();
    pendingLive.current = controller;
    const requestIdentity = live.identity;
    const token = live.snapshot.accessToken;
    setLiveSaving(true);
    setLiveError('');
    setLiveFeedback('');
    try {
      if (activeLiveRoleEditor.roleId === null) {
        const res = await createTenantRole(
          token,
          {
            name,
            permissions: activeLiveRoleEditor.permissions,
            cashRefundPerReturnMinor: perReturnMinor,
            cashRefundPerDayMinor: perDayMinor,
          },
          controller.signal,
        );
        if (controller.signal.aborted || currentIdentity.current !== requestIdentity) return;
        setLiveRoleEditor(null);
        setLiveFeedback(`Role "${res.data.name}" created. · নতুন ভূমিকা সংরক্ষিত হয়েছে।`);
      } else {
        const res = await updateTenantRole(
          token,
          activeLiveRoleEditor.roleId,
          {
            name,
            permissions: activeLiveRoleEditor.permissions,
            cashRefundPerReturnMinor: perReturnMinor,
            cashRefundPerDayMinor: perDayMinor,
          },
          controller.signal,
        );
        if (controller.signal.aborted || currentIdentity.current !== requestIdentity) return;
        setLiveRoleEditor(null);
        setLiveFeedback(`Role "${res.data.name}" updated. · ভূমিকা আপডেট হয়েছে।`);
      }
      live.reload();
    } catch (err: unknown) {
      if (controller.signal.aborted || currentIdentity.current !== requestIdentity) return;
      if (!isKnownHttpError(err)) {
        setLiveNeedsReload(true);
        setLiveError('Role save outcome is unknown. Refresh from server before retrying.');
      } else {
        setLiveError(formatApiError(err, 'Could not save role. Please check the values and try again.'));
      }
    } finally {
      if (pendingLive.current === controller) pendingLive.current = null;
      if (currentIdentity.current === requestIdentity) setLiveSaving(false);
    }
  };

  const save = () => {
    if (!editor) return;
    if (!editor.name.trim()) return showError('Enter a name.', 'name');
    if (staff.some((s) => s.id !== editor.id && s.name.trim().toLowerCase() === editor.name.trim().toLowerCase())) {
      return showError('Someone with this name already exists.', 'name');
    }
    const wasOwner = staff.find((s) => s.id === editor.id)?.role === 'Owner';
    if (wasOwner && (editor.role !== 'Owner' || !editor.active) && owners <= 1) {
      return showError('Keep at least one active owner.', editor.role !== 'Owner' ? 'role' : 'active');
    }
    setStaff((current) =>
      isNew
        ? [...current, { ...editor, name: editor.name.trim() }]
        : current.map((person) => (person.id === editor.id ? { ...editor, name: editor.name.trim() } : person)),
    );
    setFeedback('UI preview only. No team member, role, login or invitation was changed in the business.');
    setEditor(null);
  };

  const openLiveCreateModal = () => {
    if (!canCreateLive || liveNeedsReload) return;
    const defaultRole = assignableRoles.find((r) => r.code === 'cashier') ?? assignableRoles[0];
    setLiveError('');
    setLiveFeedback('');
    setLiveCreate({
      identity: live.identity,
      displayName: '',
      phone: '',
      password: '',
      email: '',
      roleId: defaultRole?.id ?? '',
    });
  };

  const openLiveRoleModal = (existing: ServerRole | null) => {
    if (!canManageRolesLive || liveNeedsReload) return;
    setLiveError('');
    setLiveFeedback('');
    if (!existing) {
      const defaultPerm = roleCatalogueByGroup[0]?.[1]?.[0]?.code;
      setLiveRoleEditor({
        identity: live.identity,
        roleId: null,
        name: '',
        permissions: defaultPerm ? [defaultPerm] : [],
        unlimitedPerReturn: false,
        unlimitedPerDay: false,
        perReturnTaka: '0',
        perDayTaka: '0',
        origPerReturnMinor: 0,
        origPerDayMinor: 0,
      });
    } else {
      const filteredPerms =
        isOwner || authSnap === null
          ? [...existing.permissions]
          : existing.permissions.filter((code) => authSnap.permissions.includes(code));
      setLiveRoleEditor({
        identity: live.identity,
        roleId: existing.id,
        name: existing.name,
        permissions: filteredPerms,
        unlimitedPerReturn: existing.cashRefundPerReturnMinor === null,
        unlimitedPerDay: existing.cashRefundPerDayMinor === null,
        perReturnTaka: existing.cashRefundPerReturnMinor === null ? '0' : String(Math.floor(existing.cashRefundPerReturnMinor / 100)),
        perDayTaka: existing.cashRefundPerDayMinor === null ? '0' : String(Math.floor(existing.cashRefundPerDayMinor / 100)),
        origPerReturnMinor: existing.cashRefundPerReturnMinor,
        origPerDayMinor: existing.cashRefundPerDayMinor,
      });
    }
  };

  const activeLiveEditNeedsStepUp = Boolean(
    activeLiveEditor &&
      ((canChangeRoleLive && activeLiveEditor.roleId !== activeLiveEditor.user.roleId) ||
        (canDisableLive && activeLiveEditor.active === activeLiveEditor.user.disabled)),
  );

  const handleRefreshFromServer = () => {
    setLiveNeedsReload(false);
    setLiveError('');
    setLiveEditor(null);
    setLiveCreate(null);
    setLiveRoleEditor(null);
    live.reload();
  };

  return (
    <div className="min-w-0 max-w-full space-y-3 overflow-x-hidden" data-settings-magic-team>
      <SettingCard
        title="Users & roles"
        titleBn="ব্যবহারকারী ও ভূমিকা"
        description={
          live.connected
            ? live.snapshot.status === 'authenticated'
              ? `Signed in as ${live.snapshot.displayName} · ${live.snapshot.roleName}`
              : 'Verified session required · যাচাইকৃত সেশন প্রয়োজন'
            : `Signed in as ${actor?.name ?? 'HisabIQ user'} · ${actorRoleLabel}`
        }
        bodyClassName=""
        actions={
          live.connected ? (
            <div className="flex flex-wrap items-center gap-2">
              {liveNeedsReload && (
                <Button kind="outline" onClick={handleRefreshFromServer}>
                  Refresh from server
                </Button>
              )}
              {canCreateLive && (
                <Button kind="primary" disabled={liveNeedsReload} onClick={openLiveCreateModal}>
                  <Plus className="size-4" />
                  Add team member
                </Button>
              )}
            </div>
          ) : canEdit ? (
            <Button
              kind="primary"
              onClick={() => {
                clearError();
                setEditor({
                  id: `preview-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                  name: '',
                  role: 'Sales',
                  active: true,
                });
              }}
            >
              <Plus className="size-4" />
              Add team member
            </Button>
          ) : undefined
        }
      >
        {!live.connected && !canEdit && (
          <p className="mx-4 mt-4 flex items-center gap-2 rounded-lg bg-ink-50 px-3 py-2 text-xs text-ink-600">
            <Lock className="size-3.5" aria-hidden="true" />
            Only the owner can add or change team members.
          </p>
        )}
        {live.connected ? (
          <p role="status" aria-live="polite" className="mx-4 mt-3 text-[11px] text-ink-500">
            {live.users.status === 'ready'
              ? canOpenMemberActions || canCreateLive
                ? 'Verified business accounts. Changes save directly to your server after authorization checks. · যাচাইকৃত ব্যবহারকারী; পরিবর্তন সার্ভারে সংরক্ষিত হবে।'
                : 'Verified team accounts loaded from your business. Viewing only. · যাচাইকৃত ব্যবহারকারী, শুধু দেখার জন্য।'
              : live.users.status === 'loading'
                ? 'Loading team accounts… · ব্যবহারকারী লোড হচ্ছে…'
                : live.users.status === 'denied'
                  ? 'You do not have permission to view team accounts. · ব্যবহারকারী দেখার অনুমতি নেই।'
                  : live.users.status === 'locked'
                    ? 'Unlock your session to view team accounts. · সেশন আনলক করুন।'
                    : 'Live team accounts are unavailable. No sample staff shown. · সার্ভার তথ্য পাওয়া যায়নি; নমুনা কর্মী দেখানো হয়নি।'}
          </p>
        ) : (
          <p className="mx-4 mt-3 text-[11px] text-ink-500">
            UI preview · changes here are not saved, and no invitation or account action will be sent.
          </p>
        )}
        {(live.connected ? liveFeedback : feedback) && (
          <p role="status" className="mx-4 mt-2 text-xs text-teal-700">
            {live.connected ? liveFeedback : feedback}
          </p>
        )}
        <div className="min-w-0 max-w-full w-full overflow-x-auto" style={{ contain: 'layout paint' }}>
          <table data-erp-table data-settings-team-table className="w-full min-w-[520px] text-[13px]">
            <thead>
              <tr className="border-b border-ink-100">
                <th className={th}>Team member</th>
                <th className={th}>Role</th>
                <th className={th}>Status</th>
                <th className={`${th} text-right`}>
                  <span className="sr-only">Actions</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {visibleStaff.map((s) => {
                const liveSourceUser =
                  live.connected && live.users.status === 'ready' && live.users.data
                    ? (live.users.data.users.find((u) => u.id === s.id) ?? null)
                    : null;
                const rowEditable = live.connected
                  ? Boolean(liveSourceUser && canManageTargetUser(liveSourceUser) && !liveNeedsReload)
                  : canEdit;
                return (
                  <tr key={s.id} className="border-b border-ink-100 last:border-0">
                    <td className="px-4 py-2 font-medium text-ink">{s.name}</td>
                    <td className="px-4 py-2 text-ink-600">{s.role}</td>
                    <td className="px-4 py-2">
                      <Tag color={s.active ? 'success' : 'neutral'}>{s.active ? 'Active' : 'Disabled'}</Tag>
                    </td>
                    <td className="px-4 py-2 text-right">
                      {rowEditable && (
                        <Button
                          kind="ghost"
                          onClick={() => {
                            if (live.connected) {
                              if (!liveSourceUser) return;
                              setLiveError('');
                              setLiveFeedback('');
                              setLiveEditor({
                                identity: live.identity,
                                user: liveSourceUser,
                                name: liveSourceUser.displayName,
                                roleId: liveSourceUser.roleId,
                                active: !liveSourceUser.disabled,
                                confirmPassword: '',
                              });
                            } else {
                              clearError();
                              setEditor({ ...s });
                            }
                          }}
                        >
                          Edit
                        </Button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="border-t border-ink-100 px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-medium text-ink-500">What each role can do</h3>
            {live.connected && canManageRolesLive && (
              <Button kind="outline" disabled={liveNeedsReload} onClick={() => openLiveRoleModal(null)}>
                <Plus className="size-3.5" />
                Create role
              </Button>
            )}
          </div>
          <dl className="mt-2 grid gap-x-6 gap-y-2 text-[13px] sm:grid-cols-2">
            {roleDescriptions.map((r) => {
              const canEditThisRole =
                live.connected &&
                canManageRolesLive &&
                !liveNeedsReload &&
                r.roleObj !== null &&
                !r.roleObj.locked &&
                (isOwner || (selfRoleObj !== null && r.roleObj.id !== selfRoleObj.id && canDelegateRoleObj(r.roleObj)));
              return (
                <div key={r.roleObj?.id ?? r.role} className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <dt className="font-medium text-ink">
                      {r.role}
                      {r.roleObj && (
                        <span className="ml-1.5 text-[11px] font-normal text-ink-500">({r.roleObj.userCount})</span>
                      )}
                    </dt>
                    <dd className="text-xs text-ink-500">{r.can}</dd>
                  </div>
                  {canEditThisRole && r.roleObj && (
                    <Button
                      kind="ghost"
                      aria-label={`Edit ${r.role} role`}
                      onClick={() => openLiveRoleModal(r.roleObj)}
                    >
                      Edit
                    </Button>
                  )}
                </div>
              );
            })}
          </dl>
          <p className="mt-3 text-[11px] text-ink-500">
            {live.connected
              ? live.roleDetails.status === 'ready'
                ? 'Live server role permissions shown. Owner role is locked by policy. · সার্ভারের ভূমিকা ও অনুমতি দেখানো হয়েছে।'
                : 'Role permissions are unavailable or not authorized; no preview grants are displayed. · ভূমিকার অনুমতি পাওয়া যায়নি।'
              : 'UI preview only: role explanations illustrate the approved design. Actual permissions are enforced separately; nothing here changes access.'}
          </p>
        </div>
      </SettingCard>

      {live.connected && canCreateLive && activeLiveCreate && (
        <Modal
          title="Add team member"
          onClose={() => {
            if (!liveSaving) setLiveCreate(null);
          }}
          footer={
            <>
              <Button onClick={() => setLiveCreate(null)} disabled={liveSaving}>
                Cancel
              </Button>
              <Button kind="primary" onClick={() => void saveLiveCreate()} disabled={liveSaving || liveNeedsReload}>
                {liveSaving ? 'Creating…' : 'Create account'}
              </Button>
            </>
          }
        >
          <div className="space-y-3.5" data-settings-connected-user-create>
            <Field label="Name">
              <Input
                value={activeLiveCreate.displayName}
                disabled={liveSaving}
                invalid={Boolean(liveError)}
                errorId={liveError ? errorId : undefined}
                onChange={(displayName) => {
                  setLiveError('');
                  setLiveCreate({ ...activeLiveCreate, displayName });
                }}
                placeholder="e.g. Kamal Hossain"
                dataTestAttr="data-team-create-name"
              />
            </Field>
            <Field label="Mobile number (login ID)">
              <Input
                type="tel"
                value={activeLiveCreate.phone}
                disabled={liveSaving}
                invalid={Boolean(liveError)}
                errorId={liveError ? errorId : undefined}
                onChange={(phone) => {
                  setLiveError('');
                  setLiveCreate({ ...activeLiveCreate, phone });
                }}
                placeholder="017XXXXXXXX"
                dataTestAttr="data-team-create-phone"
              />
            </Field>
            <Field label="Initial password">
              <Input
                type="password"
                autoComplete="new-password"
                value={activeLiveCreate.password}
                disabled={liveSaving}
                invalid={Boolean(liveError)}
                errorId={liveError ? errorId : undefined}
                onChange={(password) => {
                  setLiveError('');
                  setLiveCreate({ ...activeLiveCreate, password });
                }}
                placeholder="Minimum 8 characters"
                dataTestAttr="data-team-create-password"
              />
            </Field>
            <Field label="Email (optional)">
              <Input
                type="email"
                value={activeLiveCreate.email}
                disabled={liveSaving}
                onChange={(email) => {
                  setLiveError('');
                  setLiveCreate({ ...activeLiveCreate, email });
                }}
                placeholder="staff@shop.com"
                dataTestAttr="data-team-create-email"
              />
            </Field>
            <div className="min-w-0 text-[12px] font-medium text-ink-700" data-team-create-role="">
              <span className="block">Role</span>
              <span className="mt-1.5 block font-normal">
                <AppSelect
                  label="Role"
                  disabled={liveSaving}
                  value={activeLiveCreate.roleId}
                  options={assignableRoles.map((r) => ({ value: r.id, label: r.name }))}
                  onChange={(roleId) => {
                    setLiveError('');
                    setLiveCreate({ ...activeLiveCreate, roleId });
                  }}
                  className="w-full"
                />
              </span>
            </div>
            {liveError && (
              <p id={errorId} role="alert" className="text-xs text-danger">
                {liveError}
              </p>
            )}
          </div>
        </Modal>
      )}

      {live.connected && canOpenMemberActions && activeLiveEditor && (
        <Modal
          title={'Edit ' + activeLiveEditor.user.displayName}
          onClose={() => {
            if (!liveSaving) setLiveEditor(null);
          }}
          footer={
            <>
              <Button onClick={() => setLiveEditor(null)} disabled={liveSaving}>
                Cancel
              </Button>
              <Button
                kind="primary"
                onClick={() => void saveLive()}
                disabled={liveSaving || liveNeedsReload || !liveEditDirty}
              >
                {liveSaving ? 'Saving…' : 'Save'}
              </Button>
            </>
          }
        >
          <div className="space-y-4" data-settings-connected-user-rename data-settings-connected-user-edit>
            <Field label="Name">
              <Input
                value={activeLiveEditor.name}
                disabled={liveSaving || !canEditLive}
                onChange={(name) => {
                  setLiveError('');
                  setLiveEditor({ ...activeLiveEditor, name });
                }}
                invalid={Boolean(liveError)}
                errorId={liveError ? errorId : undefined}
                placeholder="Team member name"
                dataTestAttr="data-team-edit-name"
              />
            </Field>

            {canChangeRoleLive && (
              <div className="min-w-0 text-[12px] font-medium text-ink-700" data-team-edit-role="">
                <span className="block">Role</span>
                <span className="mt-1.5 block font-normal">
                  <AppSelect
                    label="Role"
                    disabled={liveSaving}
                    value={activeLiveEditor.roleId}
                    options={[
                      ...(assignableRoles.some((r) => r.id === activeLiveEditor.user.roleId)
                        ? []
                        : [{ value: activeLiveEditor.user.roleId, label: activeLiveEditor.user.roleName }]),
                      ...assignableRoles.map((r) => ({ value: r.id, label: r.name })),
                    ]}
                    onChange={(roleId) => {
                      setLiveError('');
                      const stillNeedsStepUp =
                        roleId !== activeLiveEditor.user.roleId ||
                        (canDisableLive && activeLiveEditor.active === activeLiveEditor.user.disabled);
                      setLiveEditor({
                        ...activeLiveEditor,
                        roleId,
                        confirmPassword: stillNeedsStepUp ? activeLiveEditor.confirmPassword : '',
                      });
                    }}
                    className="w-full"
                  />
                </span>
              </div>
            )}

            {canDisableLive && (
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 pt-1">
                  <label htmlFor="settings-live-member-active" className="block cursor-pointer text-[13px] font-medium text-ink">
                    Active
                  </label>
                  <p className="text-xs text-ink-500">Disabled members cannot sign in and active sessions are revoked.</p>
                </div>
                <SettingsToggle
                  id="settings-live-member-active"
                  aria-label="Active"
                  checked={activeLiveEditor.active}
                  disabled={
                    liveSaving ||
                    (live.snapshot.status === 'authenticated' && activeLiveEditor.user.id === live.snapshot.userId)
                  }
                  onCheckedChange={(value) => {
                    setLiveError('');
                    const stillNeedsStepUp =
                      (canChangeRoleLive && activeLiveEditor.roleId !== activeLiveEditor.user.roleId) ||
                      value === activeLiveEditor.user.disabled;
                    setLiveEditor({
                      ...activeLiveEditor,
                      active: value,
                      confirmPassword: stillNeedsStepUp ? activeLiveEditor.confirmPassword : '',
                    });
                  }}
                />
              </div>
            )}

            {activeLiveEditNeedsStepUp && (
              <Field label="Confirm your password (required for role or status change)">
                <Input
                  type="password"
                  autoComplete="current-password"
                  value={activeLiveEditor.confirmPassword}
                  disabled={liveSaving}
                  invalid={Boolean(liveError)}
                  errorId={liveError ? errorId : undefined}
                  onChange={(confirmPassword) => {
                    setLiveError('');
                    setLiveEditor({ ...activeLiveEditor, confirmPassword });
                  }}
                  placeholder="Enter your password"
                  dataTestAttr="data-team-edit-confirm-password"
                />
              </Field>
            )}

            {!canChangeRoleLive && !canDisableLive && (
              <p className="text-xs text-ink-500">
                Role: {activeLiveEditor.user.roleName} · {activeLiveEditor.user.disabled ? 'Disabled' : 'Active'}.
              </p>
            )}
            {liveError && (
              <p id={errorId} role="alert" className="text-xs text-danger">
                {liveError}
              </p>
            )}
          </div>
        </Modal>
      )}

      {live.connected && canManageRolesLive && activeLiveRoleEditor && (
        <Modal
          title={activeLiveRoleEditor.roleId ? `Edit role: ${activeLiveRoleEditor.name}` : 'Create custom role'}
          onClose={() => {
            if (!liveSaving) setLiveRoleEditor(null);
          }}
          footer={
            <>
              <Button onClick={() => setLiveRoleEditor(null)} disabled={liveSaving}>
                Cancel
              </Button>
              <Button kind="primary" onClick={() => void saveLiveRole()} disabled={liveSaving || liveNeedsReload}>
                {liveSaving ? 'Saving…' : 'Save role'}
              </Button>
            </>
          }
        >
          <div className="max-h-[65vh] space-y-4 overflow-y-auto pr-1" data-settings-connected-role-editor>
            <Field label="Role name">
              <Input
                value={activeLiveRoleEditor.name}
                disabled={liveSaving}
                invalid={Boolean(liveError)}
                errorId={liveError ? errorId : undefined}
                onChange={(name) => {
                  setLiveError('');
                  setLiveRoleEditor({ ...activeLiveRoleEditor, name });
                }}
                placeholder="e.g. Counter Lead"
                dataTestAttr="data-role-editor-name"
              />
            </Field>

            <div className="space-y-2 rounded-md border border-border p-3">
              <p className="text-xs font-medium text-ink-700">Cash refund limits (Taka)</p>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  {isOwner && (
                    <label className="flex items-center gap-2 text-xs text-ink-600">
                      <input
                        type="checkbox"
                        checked={activeLiveRoleEditor.unlimitedPerReturn}
                        disabled={liveSaving}
                        onChange={(e) =>
                          setLiveRoleEditor({ ...activeLiveRoleEditor, unlimitedPerReturn: e.target.checked })
                        }
                      />
                      Unlimited per return
                    </label>
                  )}
                  {(!activeLiveRoleEditor.unlimitedPerReturn || !isOwner) && (
                    <Field label="Per return (৳)">
                      <Input
                        type="number"
                        min={0}
                        step={1}
                        value={activeLiveRoleEditor.perReturnTaka}
                        disabled={liveSaving}
                        onChange={(perReturnTaka) => {
                          setLiveError('');
                          setLiveRoleEditor({ ...activeLiveRoleEditor, perReturnTaka });
                        }}
                        placeholder="0"
                      />
                    </Field>
                  )}
                </div>
                <div className="space-y-1.5">
                  {isOwner && (
                    <label className="flex items-center gap-2 text-xs text-ink-600">
                      <input
                        type="checkbox"
                        checked={activeLiveRoleEditor.unlimitedPerDay}
                        disabled={liveSaving}
                        onChange={(e) =>
                          setLiveRoleEditor({ ...activeLiveRoleEditor, unlimitedPerDay: e.target.checked })
                        }
                      />
                      Unlimited per day
                    </label>
                  )}
                  {(!activeLiveRoleEditor.unlimitedPerDay || !isOwner) && (
                    <Field label="Per day (৳)">
                      <Input
                        type="number"
                        min={0}
                        step={1}
                        value={activeLiveRoleEditor.perDayTaka}
                        disabled={liveSaving}
                        onChange={(perDayTaka) => {
                          setLiveError('');
                          setLiveRoleEditor({ ...activeLiveRoleEditor, perDayTaka });
                        }}
                        placeholder="0"
                      />
                    </Field>
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-3">
              <p className="text-xs font-medium text-ink-700">
                Permissions ({activeLiveRoleEditor.permissions.length} selected)
              </p>
              {roleCatalogueByGroup.map(([group, entries]) => (
                <div key={group} className="space-y-1.5 rounded-md border border-border p-2.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-500">{group}</p>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {entries.map((entry) => {
                      const checked = activeLiveRoleEditor.permissions.includes(entry.code);
                      return (
                        <label key={entry.code} className="flex items-start gap-2 text-xs text-ink-700">
                          <input
                            type="checkbox"
                            className="mt-0.5"
                            checked={checked}
                            disabled={liveSaving}
                            onChange={(e) => {
                              setLiveError('');
                              const next = e.target.checked
                                ? [...activeLiveRoleEditor.permissions, entry.code]
                                : activeLiveRoleEditor.permissions.filter((p) => p !== entry.code);
                              setLiveRoleEditor({ ...activeLiveRoleEditor, permissions: next });
                            }}
                          />
                          <span className="min-w-0">
                            <span className="block font-medium text-ink">{entry.label}</span>
                            <span className="block text-[11px] text-ink-500">{entry.detail}</span>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>

            {liveError && (
              <p id={errorId} role="alert" className="text-xs text-danger">
                {liveError}
              </p>
            )}
          </div>
        </Modal>
      )}

      {!live.connected && editor && (
        <Modal
          title={isNew ? 'Add team member' : `Edit ${editor.name || 'team member'}`}
          onClose={() => setEditor(null)}
          footer={
            <>
              <Button onClick={() => setEditor(null)}>Cancel</Button>
              <Button kind="primary" onClick={save}>
                Save
              </Button>
            </>
          }
        >
          <div className="space-y-4">
            <Field label="Name">
              <Input
                value={editor.name}
                onChange={(name) => {
                  clearError();
                  setEditor({ ...editor, name });
                }}
                inputRef={nameInputRef}
                invalid={Boolean(error) && errorField === 'name'}
                errorId={errorField === 'name' ? errorId : undefined}
                placeholder="e.g. Sabbir Hossain"
              />
            </Field>
            <div>
              <div ref={roleControlRef} className="min-w-0 text-[12px] font-medium text-ink-700">
                <span className="block">Role</span>
                <span className="mt-1.5 block font-normal">
                  <Select
                    value={editor.role}
                    onChange={(role) => {
                      clearError();
                      setEditor({ ...editor, role });
                    }}
                    describedBy={errorField === 'role' ? errorId : undefined}
                    options={roles.map((r) => r.role)}
                  />
                </span>
              </div>
              <p className="mt-1 text-xs text-ink-500">{roles.find((r) => r.role === editor.role)?.can}</p>
            </div>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 pt-1">
                <label htmlFor="settings-team-member-active" className="block cursor-pointer text-[13px] font-medium text-ink">
                  Active
                </label>
                <p className="text-xs text-ink-500">Disabled members can’t sign in. Their records stay.</p>
              </div>
              <SettingsToggle
                id="settings-team-member-active"
                ref={activeInputRef}
                aria-label="Active"
                aria-invalid={(Boolean(error) && errorField === 'active') || undefined}
                aria-describedby={errorField === 'active' ? errorId : undefined}
                aria-errormessage={errorField === 'active' ? errorId : undefined}
                checked={editor.active}
                onCheckedChange={(value) => {
                  clearError();
                  setEditor({ ...editor, active: value });
                }}
              />
            </div>
            {error && (
              <p id={errorId} role="alert" className="text-xs text-danger">
                {error}
              </p>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
}

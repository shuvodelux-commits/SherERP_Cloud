import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { AppSelect } from '../components/AppSelect';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/Dialog';
import { useUiCopy } from '../i18n/useUiCopy';
import { ApiError } from './errors.ts';
import type { TradingParty, TradingRole } from './party-reads.ts';
import type { ServerPartySetup } from './party-setup.ts';
import { createTradingPartyV2 } from './party-v2-create.ts';
import { editTradingPartyNamePhoneV2 } from './party-v2-edit.ts';
import {
  canManageTradingRole,
  editTradingPartyProfileV2,
  minorToTakaInput,
  takaInputToMinor,
} from './party-writes.ts';
import { generateClientUlid } from './product-rich-import.ts';

export type PartyFormMode = 'create' | 'edit-quick' | 'edit-profile';

interface ConnectedPartyFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: PartyFormMode;
  accessToken: string;
  selectedRole: TradingRole;
  permissions: readonly string[];
  setup: ServerPartySetup;
  party: TradingParty | null;
  onSaved: (savedPartyId?: string) => Promise<void> | void;
}

const NO_GROUP = '__NONE__';

export function ConnectedPartyFormDialog({
  open,
  onOpenChange,
  mode,
  accessToken,
  selectedRole,
  permissions,
  setup,
  party,
  onSaved,
}: ConnectedPartyFormDialogProps) {
  const { text } = useUiCopy();
  const tokenRef = useRef(accessToken);
  tokenRef.current = accessToken;

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [roles, setRoles] = useState<TradingRole[]>([selectedRole]);
  const [customerGroupId, setCustomerGroupId] = useState<string>(NO_GROUP);
  const [creditLimitTaka, setCreditLimitTaka] = useState('');
  const [address, setAddress] = useState('');
  const [guardianName, setGuardianName] = useState('');
  const [nid, setNid] = useState('');
  const [email, setEmail] = useState('');
  const [notes, setNotes] = useState('');
  const operationIdRef = useRef<string>(generateClientUlid());
  const lastCreateSigRef = useRef<string>('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prevOpenRef = useRef(false);

  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;
    if (!wasOpen && open) {
      setError(null);
      operationIdRef.current = generateClientUlid();
      lastCreateSigRef.current = '';
      if (mode === 'create' || !party) {
        setName('');
        setPhone('');
        setRoles([selectedRole]);
        setCustomerGroupId(NO_GROUP);
        setCreditLimitTaka('');
        setAddress('');
        setGuardianName('');
        setNid('');
        setEmail('');
        setNotes('');
      } else {
        setName(party.name);
        setPhone(party.phone ?? '');
        setRoles(party.roles.length > 0 ? [...party.roles] : [selectedRole]);
        setCustomerGroupId(party.customerGroupId ?? NO_GROUP);
        setCreditLimitTaka(minorToTakaInput(party.creditLimitMinor));
        if (party.profile.state === 'VISIBLE') {
          setAddress(party.profile.data.address ?? '');
          setGuardianName(party.profile.data.guardianName ?? '');
          setNid(party.profile.data.nid ?? '');
          setEmail(party.profile.data.email ?? '');
          setNotes(party.profile.data.notes ?? '');
        } else {
          setAddress('');
          setGuardianName('');
          setNid('');
          setEmail('');
          setNotes('');
        }
      }
    }
  }, [open, mode, party, selectedRole]);

  const manageableRoles: TradingRole[] = (['CUSTOMER', 'SUPPLIER', 'VENDOR'] as const).filter(
    (r) => (r !== 'VENDOR' || setup.features.vendors) && canManageTradingRole(permissions, r),
  );

  const hasCustomerRole = roles.includes('CUSTOMER');
  const isQuick = mode === 'edit-quick';

  const toggleRole = (role: TradingRole) => {
    if (role === selectedRole && roles.includes(role)) {
      // Keep the active tab's selectedRole checked
      return;
    }
    setRoles((prev) => {
      if (prev.includes(role)) {
        const next = prev.filter((r) => r !== role);
        return next.length > 0 ? next : prev;
      }
      return [...prev, role];
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    const cleanName = name.trim();
    if (!cleanName) {
      setError(text('Party name is required.', 'পার্টির নাম আবশ্যক।'));
      return;
    }
    const cleanPhone = phone.trim() || null;
    if ((isQuick ? party?.roles.includes('CUSTOMER') : hasCustomerRole) && !cleanPhone) {
      setError(text('Phone number is required for Customer role.', 'ক্রেতা ভূমিকার জন্য মোবাইল নম্বর আবশ্যক।'));
      return;
    }

    let creditLimitMinor: number | null = null;
    if (!isQuick && hasCustomerRole && creditLimitTaka.trim()) {
      try {
        creditLimitMinor = takaInputToMinor(creditLimitTaka);
      } catch (err) {
        setError(err instanceof Error ? err.message : text('Invalid credit limit.', 'সঠিক ক্রেডিট লিমিট লিখুন।'));
        return;
      }
    }

    setSubmitting(true);
    try {
      if (mode === 'create') {
        const createBody = {
          selectedRole,
          name: cleanName,
          roles,
          phone: cleanPhone,
          address: address.trim() || null,
          guardianName: guardianName.trim() || null,
          nid: nid.trim() || null,
          email: email.trim() || null,
          notes: notes.trim() || null,
          customerGroupId: hasCustomerRole && customerGroupId !== NO_GROUP ? customerGroupId : null,
          creditLimitMinor: hasCustomerRole ? creditLimitMinor : null,
        };
        const sig = JSON.stringify(createBody);
        if (lastCreateSigRef.current && lastCreateSigRef.current !== sig) {
          operationIdRef.current = generateClientUlid();
        }
        lastCreateSigRef.current = sig;
        const receipt = await createTradingPartyV2(tokenRef.current, operationIdRef.current, createBody);
        toast.success(text('Party created', 'পার্টি তৈরি হয়েছে'));
        await onSaved(receipt.data.id);
        onOpenChange(false);
      } else if (party && mode === 'edit-quick') {
        await editTradingPartyNamePhoneV2(tokenRef.current, party.id, {
          selectedRole,
          version: party.version,
          name: cleanName,
          phone: cleanPhone,
        });
        toast.success(text('Party name & phone updated', 'নাম ও ফোন হালনাগাদ হয়েছে'));
        await onSaved(party.id);
        onOpenChange(false);
      } else if (party && mode === 'edit-profile') {
        if (party.profile.state !== 'VISIBLE') {
          setError(
            text(
              'Private profile fields are withheld for your role; use Edit Name & Phone instead.',
              'আপনার ভূমিকার জন্য গোপন প্রোফাইল তথ্য সীমাবদ্ধ; নাম ও ফোন সম্পাদনা ব্যবহার করুন।',
            ),
          );
          return;
        }
        if (selectedRole !== 'CUSTOMER' && party.roles.includes('CUSTOMER')) {
          setError(
            text(
              'Switch to the Customers tab to edit full profile for a Customer party so Customer Group and Credit Limit are preserved.',
              'কাস্টমার গ্রুপ ও ক্রেডিট লিমিট অক্ষুণ্ণ রাখতে ক্রেতা ট্যাব থেকে পূর্ণ প্রোফাইল সম্পাদনা করুন।',
            ),
          );
          return;
        }
        await editTradingPartyProfileV2(tokenRef.current, party.id, {
          selectedRole,
          version: party.version,
          name: cleanName,
          roles,
          phone: cleanPhone,
          address: address.trim() || null,
          guardianName: guardianName.trim() || null,
          nid: nid.trim() || null,
          email: email.trim() || null,
          notes: notes.trim() || null,
          customerGroupId: hasCustomerRole && customerGroupId !== NO_GROUP ? customerGroupId : null,
          creditLimitMinor: hasCustomerRole ? creditLimitMinor : null,
        });
        toast.success(text('Party profile updated', 'পার্টি প্রোফাইল হালনাগাদ হয়েছে'));
        await onSaved(party.id);
        onOpenChange(false);
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        setError(
          text(
            'This party was updated elsewhere. Close and reload before saving again.',
            'এই পার্টি অন্য কোথাও পরিবর্তন হয়েছে। বন্ধ করে রিলোড করে আবার চেষ্টা করুন।',
          ),
        );
      } else {
        setError(err instanceof ApiError ? err.message : text('Could not save party.', 'পার্টি সংরক্ষণ করা যায়নি।'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const title =
    mode === 'create'
      ? text('Add New Party', 'নতুন পার্টি যোগ করুন')
      : mode === 'edit-quick'
        ? text('Edit Name & Phone', 'নাম ও ফোন সম্পাদনা')
        : text('Edit Party Profile', 'পার্টি প্রোফাইল সম্পাদনা');

  const roleText = (r: TradingRole) =>
    r === 'CUSTOMER'
      ? text('Customer', 'ক্রেতা')
      : r === 'SUPPLIER'
        ? text('Supplier', 'সরবরাহকারী')
        : text('Vendor', 'ভেন্ডর');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto" data-connected-party-form-dialog="">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {isQuick
              ? text('Update identity name and phone number.', 'নাম এবং মোবাইল নম্বর পরিবর্তন করুন।')
              : text(
                  'Role balances remain isolated even when a party holds multiple trading roles.',
                  'একই পার্টির একাধিক ভূমিকা থাকলেও প্রতিটি ভূমিকার হিসাব আলাদা থাকবে।',
                )}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-3">
          {error && (
            <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <label htmlFor="party-form-name" className="text-xs font-medium text-ink-700">
                {text('Name', 'নাম')} *
              </label>
              <Input
                id="party-form-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={text('e.g. Rahim Enterprise', 'যেমন: রহিম এন্টারপ্রাইজ')}
                maxLength={200}
                disabled={submitting}
                data-testid="party-form-name"
                required
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="party-form-phone" className="text-xs font-medium text-ink-700">
                {text('Phone', 'মোবাইল')} {(isQuick ? party?.roles.includes('CUSTOMER') : hasCustomerRole) ? '*' : ''}
              </label>
              <Input
                id="party-form-phone"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="017XXXXXXXX"
                maxLength={30}
                disabled={submitting}
                data-testid="party-form-phone"
                required={Boolean(isQuick ? party?.roles.includes('CUSTOMER') : hasCustomerRole)}
              />
            </div>
          </div>

          {!isQuick && (
            <>
              <fieldset className="space-y-1.5 rounded-lg border border-border p-3">
                <legend className="px-1 text-xs font-medium text-ink-700">
                  {text('Trading roles', 'লেনদেনের ভূমিকা')}
                </legend>
                <div className="flex flex-wrap gap-2">
                  {manageableRoles.map((r) => {
                    const checked = roles.includes(r);
                    const locked = r === selectedRole;
                    return (
                      <label
                        key={r}
                        className={`inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border px-3 text-xs font-medium transition-colors ${
                          checked
                            ? 'border-primary/40 bg-primary/10 text-primary'
                            : 'border-border bg-card text-ink-600 hover:bg-ink-50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          disabled={submitting || locked}
                          onChange={() => toggleRole(r)}
                          data-testid={`party-role-toggle-${r.toLowerCase()}`}
                          className="size-3.5 accent-primary"
                        />
                        <span>{roleText(r)}</span>
                      </label>
                    );
                  })}
                </div>
              </fieldset>

              {hasCustomerRole && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {setup.features.customerGroups && (
                    <div className="space-y-1">
                      <label htmlFor="party-form-group" className="text-xs font-medium text-ink-700">
                        {text('Customer group', 'কাস্টমার গ্রুপ')}
                      </label>
                      <AppSelect
                        id="party-form-group"
                        label={text('Customer group', 'কাস্টমার গ্রুপ')}
                        value={customerGroupId}
                        onChange={setCustomerGroupId}
                        disabled={submitting}
                        options={[
                          { value: NO_GROUP, label: text('No group', 'কোনো গ্রুপ নয়') },
                          ...setup.groups.map((g) => ({ value: g.id, label: g.name })),
                        ]}
                      />
                    </div>
                  )}

                  <div className="space-y-1">
                    <label htmlFor="party-form-credit-limit" className="text-xs font-medium text-ink-700">
                      {text('Credit limit (৳)', 'বাকি লিমিট (৳)')}
                    </label>
                    <Input
                      id="party-form-credit-limit"
                      inputMode="decimal"
                      value={creditLimitTaka}
                      onChange={(e) => setCreditLimitTaka(e.target.value)}
                      placeholder={text('Optional', 'ঐচ্ছিক')}
                      disabled={submitting}
                      data-testid="party-form-credit-limit"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {setup.fields.address && (
                  <div className="space-y-1 sm:col-span-2">
                    <label htmlFor="party-form-address" className="text-xs font-medium text-ink-700">
                      {text('Address', 'ঠিকানা')}
                    </label>
                    <Input
                      id="party-form-address"
                      value={address}
                      onChange={(e) => setAddress(e.target.value)}
                      placeholder={text('Shop or home address', 'দোকান বা বাসার ঠিকানা')}
                      maxLength={500}
                      disabled={submitting}
                      data-testid="party-form-address"
                    />
                  </div>
                )}

                {setup.fields.guardianName && (
                  <div className="space-y-1">
                    <label htmlFor="party-form-guardian" className="text-xs font-medium text-ink-700">
                      {text('Guardian / Care-of', 'অভিভাবক / প্রযত্নে')}
                    </label>
                    <Input
                      id="party-form-guardian"
                      value={guardianName}
                      onChange={(e) => setGuardianName(e.target.value)}
                      maxLength={200}
                      disabled={submitting}
                    />
                  </div>
                )}

                {setup.fields.nid && (
                  <div className="space-y-1">
                    <label htmlFor="party-form-nid" className="text-xs font-medium text-ink-700">
                      {text('NID / Registration', 'এনআইডি / নিবন্ধন')}
                    </label>
                    <Input
                      id="party-form-nid"
                      value={nid}
                      onChange={(e) => setNid(e.target.value)}
                      maxLength={60}
                      disabled={submitting}
                    />
                  </div>
                )}

                {setup.fields.email && (
                  <div className="space-y-1 sm:col-span-2">
                    <label htmlFor="party-form-email" className="text-xs font-medium text-ink-700">
                      {text('Email', 'ইমেইল')}
                    </label>
                    <Input
                      id="party-form-email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      maxLength={200}
                      disabled={submitting}
                    />
                  </div>
                )}

                {setup.fields.notes && (
                  <div className="space-y-1 sm:col-span-2">
                    <label htmlFor="party-form-notes" className="text-xs font-medium text-ink-700">
                      {text('Notes', 'নোট')}
                    </label>
                    <textarea
                      id="party-form-notes"
                      rows={2}
                      value={notes}
                      onChange={(e) => setNotes(e.target.value)}
                      maxLength={2000}
                      disabled={submitting}
                      className="w-full rounded-md border border-border bg-card px-3 py-2 text-[13px] text-ink placeholder:text-ink-400 focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                    />
                  </div>
                )}
              </div>
            </>
          )}

          <DialogFooter>
            <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={() => onOpenChange(false)}>
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button type="submit" size="sm" disabled={submitting} data-testid="party-form-submit">
              {submitting
                ? text('Saving…', 'সংরক্ষণ হচ্ছে…')
                : mode === 'create'
                  ? text('Create party', 'পার্টি তৈরি করুন')
                  : text('Save changes', 'পরিবর্তন সংরক্ষণ')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

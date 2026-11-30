import { useCallback, useEffect, useRef, useState } from 'react';
import { Pencil, Plus, Trash2, Check, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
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
import {
  createCustomerGroup,
  deleteCustomerGroup,
  listCustomerGroups,
  renameCustomerGroup,
  type CustomerGroupRecord,
} from './party-writes.ts';

interface ConnectedCustomerGroupsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accessToken: string;
  canManage: boolean;
  onChanged: () => Promise<void> | void;
}

export function ConnectedCustomerGroupsDialog({
  open,
  onOpenChange,
  accessToken,
  canManage,
  onChanged,
}: ConnectedCustomerGroupsDialogProps) {
  const { text } = useUiCopy();
  const tokenRef = useRef(accessToken);
  tokenRef.current = accessToken;
  const textRef = useRef(text);
  textRef.current = text;

  const [groups, setGroups] = useState<CustomerGroupRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [creating, setCreating] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const activeCtrlRef = useRef<AbortController | null>(null);

  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const list = await listCustomerGroups(tokenRef.current, signal);
      if (signal?.aborted) return;
      setGroups(list);
    } catch (err) {
      if (signal?.aborted) return;
      setError(
        err instanceof ApiError
          ? err.message
          : textRef.current('Could not load customer groups.', 'কাস্টমার গ্রুপ লোড করা যায়নি।'),
      );
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      activeCtrlRef.current?.abort();
      activeCtrlRef.current = null;
      setCreating(false);
      setBusyId(null);
      setLoading(false);
      return;
    }
    setNewName('');
    setEditingId(null);
    setEditingName('');
    setCreating(false);
    setBusyId(null);
    const ctrl = new AbortController();
    activeCtrlRef.current = ctrl;
    void load(ctrl.signal);
    return () => {
      ctrl.abort();
      if (activeCtrlRef.current === ctrl) activeCtrlRef.current = null;
    };
  }, [open, load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newName.trim();
    if (!clean || creating) return;
    setCreating(true);
    setError(null);
    const signal = activeCtrlRef.current?.signal;
    try {
      await createCustomerGroup(tokenRef.current, clean, signal);
      if (signal?.aborted) return;
      setNewName('');
      toast.success(text('Customer group created', 'কাস্টমার গ্রুপ তৈরি হয়েছে'));
      await load(signal);
      if (!signal?.aborted) await onChanged();
    } catch (err) {
      if (!signal?.aborted) {
        setError(err instanceof ApiError ? err.message : text('Could not create group.', 'গ্রুপ তৈরি করা যায়নি।'));
      }
    } finally {
      if (!signal?.aborted) setCreating(false);
    }
  };

  const handleRename = async (group: CustomerGroupRecord) => {
    const clean = editingName.trim();
    if (!clean || busyId) return;
    setBusyId(group.id);
    setError(null);
    const signal = activeCtrlRef.current?.signal;
    try {
      await renameCustomerGroup(tokenRef.current, group.id, clean, group.version, signal);
      if (signal?.aborted) return;
      setEditingId(null);
      setEditingName('');
      toast.success(text('Customer group renamed', 'কাস্টমার গ্রুপের নাম পরিবর্তন হয়েছে'));
      await load(signal);
      if (!signal?.aborted) await onChanged();
    } catch (err) {
      if (!signal?.aborted) {
        setError(err instanceof ApiError ? err.message : text('Could not rename group.', 'নাম পরিবর্তন করা যায়নি।'));
      }
    } finally {
      if (!signal?.aborted) setBusyId(null);
    }
  };

  const handleDelete = async (group: CustomerGroupRecord) => {
    if (busyId) return;
    setBusyId(group.id);
    setError(null);
    const signal = activeCtrlRef.current?.signal;
    try {
      await deleteCustomerGroup(tokenRef.current, group.id, signal);
      if (signal?.aborted) return;
      toast.success(text('Customer group removed', 'কাস্টমার গ্রুপ মুছে ফেলা হয়েছে'));
      await load(signal);
      if (!signal?.aborted) await onChanged();
    } catch (err) {
      if (!signal?.aborted) {
        setError(err instanceof ApiError ? err.message : text('Could not delete group.', 'গ্রুপ মুছে ফেলা যায়নি।'));
      }
    } finally {
      if (!signal?.aborted) setBusyId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" data-connected-customer-groups-dialog="">
        <DialogHeader>
          <DialogTitle>{text('Customer Groups', 'কাস্টমার গ্রুপসমূহ')}</DialogTitle>
          <DialogDescription>
            {text(
              'Organize customers into wholesale, retail, or credit tiers.',
              'পাইকারি, খুচরা বা বাকি স্তর অনুযায়ী ক্রেতাদের সাজান।',
            )}
          </DialogDescription>
        </DialogHeader>

        {error && (
          <div role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
            {error}
          </div>
        )}

        {canManage && (
          <form onSubmit={handleCreate} className="flex items-center gap-2">
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={text('New group name (e.g. Wholesale)', 'নতুন গ্রুপের নাম (যেমন: পাইকারি)')}
              aria-label={text('New customer group name', 'নতুন কাস্টমার গ্রুপের নাম')}
              disabled={creating}
              maxLength={120}
              data-testid="customer-group-new-name"
            />
            <Button
              type="submit"
              size="sm"
              className="shrink-0 gap-1"
              disabled={creating || !newName.trim()}
              data-testid="customer-group-create-submit"
            >
              <Plus className="size-4" aria-hidden="true" />
              {text('Add', 'যোগ করুন')}
            </Button>
          </form>
        )}

        <div className="max-h-72 overflow-y-auto rounded-lg border border-border">
          {loading ? (
            <p className="p-4 text-center text-xs text-ink-500">
              {text('Loading groups…', 'গ্রুপ লোড হচ্ছে…')}
            </p>
          ) : groups.length === 0 ? (
            <p className="p-4 text-center text-xs text-ink-500">
              {text('No customer groups yet.', 'এখনও কোনো কাস্টমার গ্রুপ নেই।')}
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {groups.map((group) => {
                const isEditing = editingId === group.id;
                const isBusy = busyId === group.id;
                return (
                  <li key={group.id} className="flex items-center justify-between gap-2 px-3 py-2">
                    {isEditing ? (
                      <div className="flex flex-1 items-center gap-2">
                        <Input
                          value={editingName}
                          onChange={(e) => setEditingName(e.target.value)}
                          aria-label={text('Rename customer group', 'গ্রুপের নাম পরিবর্তন')}
                          maxLength={120}
                          disabled={isBusy}
                          autoFocus
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="default"
                          disabled={isBusy || !editingName.trim()}
                          onClick={() => void handleRename(group)}
                          aria-label={text('Save group name', 'নাম সংরক্ষণ')}
                        >
                          <Check className="size-4" aria-hidden="true" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isBusy}
                          onClick={() => {
                            setEditingId(null);
                            setEditingName('');
                          }}
                          aria-label={text('Cancel rename', 'বাতিল')}
                        >
                          <X className="size-4" aria-hidden="true" />
                        </Button>
                      </div>
                    ) : (
                      <>
                        <span className="min-w-0 truncate text-[13px] font-medium text-ink">{group.name}</span>
                        {canManage && (
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={isBusy}
                              onClick={() => {
                                setEditingId(group.id);
                                setEditingName(group.name);
                              }}
                              aria-label={text(`Rename ${group.name}`, `${group.name} নাম পরিবর্তন`)}
                            >
                              <Pencil className="size-3.5" aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={isBusy}
                              onClick={() => void handleDelete(group)}
                              aria-label={text(`Delete ${group.name}`, `${group.name} মুছুন`)}
                            >
                              <Trash2 className="size-3.5 text-rose-600" aria-hidden="true" />
                            </Button>
                          </div>
                        )}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            {text('Close', 'বন্ধ করুন')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

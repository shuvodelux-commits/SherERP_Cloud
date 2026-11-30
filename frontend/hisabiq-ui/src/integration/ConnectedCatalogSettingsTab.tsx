import { useCallback, useEffect, useRef, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { AppSelect } from '../components/AppSelect';
import { StatusBadge } from '../components/StatusBadge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../components/Dialog';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/Table';
import { useUiCopy } from '../i18n/useUiCopy';
import {
  fullEditCatalogMetadataV1,
  type CatalogMetadataV1Brand,
  type CatalogMetadataV1Category,
  type CatalogMetadataV1Envelope,
  type CatalogMetadataV1Unit,
} from './catalog-metadata-v1.ts';
import { createCatalogMetadataV1 } from './catalog-metadata-v1-create.ts';
import { removeCatalogEntry } from './catalog.ts';
import {
  readCatalogLifecycleV1Brands,
  readCatalogLifecycleV1Categories,
  readCatalogLifecycleV1Units,
} from './catalog-lifecycle-v1.ts';
import {
  readCatalogSettingsUsageV1,
  type CatalogSettingsUsageV1Envelope,
} from './catalog-settings-usage-v1.ts';
import { ApiError } from './errors.ts';

type CatalogTabKind = 'units' | 'brands' | 'categories';

interface ConnectedCatalogSettingsTabProps {
  accessToken: string;
  catalog: CatalogMetadataV1Envelope['data'];
  permissions: readonly string[];
  onCatalogChanged: () => Promise<void> | void;
}

export function ConnectedCatalogSettingsTab({
  accessToken,
  catalog,
  permissions,
  onCatalogChanged,
}: ConnectedCatalogSettingsTabProps) {
  const { text } = useUiCopy();
  const [kind, setKind] = useState<CatalogTabKind>('units');
  const [usage, setUsage] = useState<CatalogSettingsUsageV1Envelope['data'] | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [archivedEntries, setArchivedEntries] = useState<
    Array<{ id: string; name: string; nameBn: string | null; archivedAt: string | null }>
  >([]);

  const [newName, setNewName] = useState('');
  const [newNameBn, setNewNameBn] = useState('');
  const [newSymbol, setNewSymbol] = useState('');
  const [newParentId, setNewParentId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [editing, setEditing] = useState<{
    kind: CatalogTabKind;
    id: string;
    version: number;
    name: string;
    nameBn: string;
    symbol: string;
  } | null>(null);
  const [editSaving, setEditSaving] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;

  const [removingTarget, setRemovingTarget] = useState<{
    kind: CatalogTabKind;
    id: string;
    name: string;
    usageCount: number;
  } | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);

  const canManageKind =
    (kind === 'units' && permissions.includes('catalog.unit.manage')) ||
    (kind === 'brands' && permissions.includes('catalog.brand.manage')) ||
    (kind === 'categories' && permissions.includes('catalog.category.manage'));

  const validateSymbol = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (trimmed.length > 4 || /\s/.test(trimmed)) {
      return text('Symbol must be 1–4 characters with no spaces.', 'প্রতীক ১–৪ অক্ষরের (ফাঁকা ছাড়া) হতে হবে।');
    }
    return null;
  };

  const loadUsageAndLifecycle = useCallback(
    async (signal?: AbortSignal) => {
      const token = accessTokenRef.current;
      const usageTask = readCatalogSettingsUsageV1(token, signal)
        .then((u) => {
          if (!signal?.aborted) setUsage(u.data);
        })
        .catch(() => {
          // Non-fatal: usage counts remain optional
        });

      const lifecycleTask = showArchived
        ? (kind === 'units'
            ? readCatalogLifecycleV1Units(token, signal)
            : kind === 'brands'
              ? readCatalogLifecycleV1Brands(token, signal)
              : readCatalogLifecycleV1Categories(token, signal)
          )
            .then((res) => {
              if (!signal?.aborted) {
                setArchivedEntries(
                  res.data.entries
                    .filter((e) => e.state === 'ARCHIVED')
                    .map((e) => ({ id: e.id, name: e.name, nameBn: e.nameBn, archivedAt: e.archivedAt })),
                );
              }
            })
            .catch(() => {
              if (!signal?.aborted) setArchivedEntries([]);
            })
        : Promise.resolve().then(() => {
            if (!signal?.aborted) setArchivedEntries([]);
          });

      await Promise.all([usageTask, lifecycleTask]);
    },
    [kind, showArchived],
  );

  useEffect(() => {
    setArchivedEntries([]);
    const controller = new AbortController();
    void loadUsageAndLifecycle(controller.signal);
    return () => controller.abort();
  }, [loadUsageAndLifecycle, catalog]);

  const handleCreate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canManageKind || saving) return;
    const trimmed = newName.trim();
    if (!trimmed || trimmed.length > 80) {
      setError(text('Name must be 1–80 characters.', 'নাম ১–৮০ অক্ষরের মধ্যে হতে হবে।'));
      return;
    }
    if (kind === 'units') {
      const symErr = validateSymbol(newSymbol);
      if (symErr) {
        setError(symErr);
        return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      const nameBnVal = newNameBn.trim() ? newNameBn.trim() : null;
      if (kind === 'units') {
        await createCatalogMetadataV1(accessTokenRef.current, {
          kind: 'units',
          name: trimmed,
          nameBn: nameBnVal,
          symbol: newSymbol.trim() ? newSymbol.trim() : null,
        });
      } else if (kind === 'brands') {
        await createCatalogMetadataV1(accessTokenRef.current, {
          kind: 'brands',
          name: trimmed,
          nameBn: nameBnVal,
        });
      } else {
        await createCatalogMetadataV1(accessTokenRef.current, {
          kind: 'categories',
          name: trimmed,
          nameBn: nameBnVal,
          parentId: newParentId || null,
        });
      }
      setNewName('');
      setNewNameBn('');
      setNewSymbol('');
      setNewParentId('');
      toast.success(text(`Added "${trimmed}".`, `"${trimmed}" যুক্ত হয়েছে।`));
      await onCatalogChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : text('Could not create entry.', 'তৈরি করা যায়নি।'));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveEdit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!editing || editSaving) return;
    const trimmedName = editing.name.trim();
    if (!trimmedName || trimmedName.length > 80) {
      setEditError(text('Name must be 1–80 characters.', 'নাম ১–৮০ অক্ষরের মধ্যে হতে হবে।'));
      return;
    }
    if (editing.kind === 'units') {
      const symErr = validateSymbol(editing.symbol);
      if (symErr) {
        setEditError(symErr);
        return;
      }
    }
    setEditSaving(true);
    setEditError(null);
    try {
      const nameBnVal = editing.nameBn.trim() ? editing.nameBn.trim() : null;
      if (editing.kind === 'units') {
        await fullEditCatalogMetadataV1(accessTokenRef.current, {
          kind: 'units',
          id: editing.id,
          expectedVersion: editing.version,
          name: trimmedName,
          nameBn: nameBnVal,
          symbol: editing.symbol.trim() ? editing.symbol.trim() : null,
        });
      } else {
        await fullEditCatalogMetadataV1(accessTokenRef.current, {
          kind: editing.kind,
          id: editing.id,
          expectedVersion: editing.version,
          name: trimmedName,
          nameBn: nameBnVal,
        });
      }
      toast.success(text('Catalog entry updated.', 'ক্যাটালগ তথ্য হালনাগাদ হয়েছে।'));
      setEditing(null);
      await onCatalogChanged();
    } catch (err) {
      setEditError(err instanceof ApiError ? err.message : text('Could not update entry.', 'হালনাগাদ করা যায়নি।'));
    } finally {
      setEditSaving(false);
    }
  };

  const handleConfirmRemove = async () => {
    if (!removingTarget || removingId) return;
    const { kind: targetKind, id, name } = removingTarget;
    setRemovingId(id);
    try {
      const res = await removeCatalogEntry(accessTokenRef.current, { kind: targetKind, id });
      toast.success(
        res.data.outcome === 'ARCHIVED'
          ? text(`"${name}" is referenced by products and was archived.`, `"${name}" পণ্যে ব্যবহৃত তাই আর্কাইভ করা হয়েছে।`)
          : text(`"${name}" was deleted.`, `"${name}" মুছে ফেলা হয়েছে।`),
      );
      setRemovingTarget(null);
      await onCatalogChanged();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : text('Could not remove entry.', 'মুছে ফেলা যায়নি।'));
    } finally {
      setRemovingId(null);
    }
  };

  const unitUsage = new Map((usage?.units ?? []).map((u) => [u.id, u.productCount]));
  const brandUsage = new Map((usage?.brands ?? []).map((b) => [b.id, b.productCount]));
  const catUsage = new Map((usage?.categories ?? []).map((c) => [c.id, c]));
  const categoryNameById = new Map(catalog.categories.map((c) => [c.id, c.name]));

  const rows: Array<CatalogMetadataV1Unit | CatalogMetadataV1Brand | CatalogMetadataV1Category> =
    kind === 'units' ? catalog.units : kind === 'brands' ? catalog.brands : catalog.categories;

  const emptyColSpan = (kind === 'brands' ? 3 : 4) + (canManageKind ? 1 : 0);

  return (
    <div className="space-y-4" data-connected-catalog-tab="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5" role="tablist" aria-label={text('Catalog groups', 'ক্যাটালগ তালিকা')}>
          {(['units', 'brands', 'categories'] as const).map((tabKey) => (
            <Button
              key={tabKey}
              type="button"
              role="tab"
              aria-selected={kind === tabKey}
              variant={kind === tabKey ? 'default' : 'outline'}
              size="sm"
              onClick={() => {
                setKind(tabKey);
                setNewName('');
                setNewNameBn('');
                setNewSymbol('');
                setNewParentId('');
                setError(null);
              }}
            >
              {tabKey === 'units'
                ? text(`Units (${catalog.units.length})`, `একক (${catalog.units.length})`)
                : tabKey === 'brands'
                  ? text(`Brands (${catalog.brands.length})`, `ব্র্যান্ড (${catalog.brands.length})`)
                  : text(`Categories (${catalog.categories.length})`, `ক্যাটাগরি (${catalog.categories.length})`)}
            </Button>
          ))}
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShowArchived((v) => !v)}
        >
          {showArchived ? text('Hide archived', 'আর্কাইভ লুকান') : text('Show archived', 'আর্কাইভ দেখুন')}
        </Button>
      </div>

      {canManageKind && (
        <form
          onSubmit={handleCreate}
          className="grid gap-2 rounded-lg border border-border bg-card p-3 sm:grid-cols-12"
          data-connected-catalog-create-form=""
        >
          <div className={kind === 'units' || kind === 'categories' ? 'sm:col-span-4' : 'sm:col-span-5'}>
            <label htmlFor="cat-new-name" className="sr-only">
              {text('Name', 'নাম')}
            </label>
            <Input
              id="cat-new-name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder={
                kind === 'units'
                  ? text('New unit name (e.g. Box)', 'নতুন এককের নাম')
                  : kind === 'brands'
                    ? text('New brand name (e.g. Aarong)', 'নতুন ব্র্যান্ডের নাম')
                    : text('New category name (e.g. Groceries)', 'নতুন ক্যাটাগরির নাম')
              }
              required
            />
          </div>
          <div className={kind === 'units' || kind === 'categories' ? 'sm:col-span-3' : 'sm:col-span-5'}>
            <label htmlFor="cat-new-bn" className="sr-only">
              {text('Bangla name', 'বাংলা নাম')}
            </label>
            <Input
              id="cat-new-bn"
              value={newNameBn}
              onChange={(e) => setNewNameBn(e.target.value)}
              placeholder={text('Bangla name (optional)', 'বাংলা নাম (ঐচ্ছিক)')}
            />
          </div>
          {kind === 'units' && (
            <div className="sm:col-span-3">
              <label htmlFor="cat-new-symbol" className="sr-only">
                {text('Symbol', 'প্রতীক')}
              </label>
              <Input
                id="cat-new-symbol"
                value={newSymbol}
                maxLength={4}
                onChange={(e) => setNewSymbol(e.target.value)}
                placeholder={text('Symbol (1–4 chars)', 'প্রতীক (১–৪ অক্ষর)')}
              />
            </div>
          )}
          {kind === 'categories' && (
            <div className="sm:col-span-3">
              <AppSelect
                label={text('Parent category', 'মূল ক্যাটাগরি')}
                value={newParentId}
                options={[
                  { value: '', label: text('Top-level category', 'শীর্ষ ক্যাটাগরি') },
                  ...catalog.categories.map((c) => ({ value: c.id, label: c.name })),
                ]}
                onChange={setNewParentId}
              />
            </div>
          )}
          <div className="sm:col-span-2">
            <Button type="submit" size="sm" className="w-full gap-1.5" disabled={saving}>
              <Plus className="size-3.5" aria-hidden="true" />
              {saving ? text('Adding…', 'যুক্ত হচ্ছে…') : text('Add', 'যুক্ত করুন')}
            </Button>
          </div>
          {error && (
            <p role="alert" className="text-xs text-danger-700 sm:col-span-12">
              {error}
            </p>
          )}
        </form>
      )}

      <div className="overflow-x-auto rounded-lg border border-border bg-card">
        <Table scrollRegionLabel={text('Catalog entries', 'ক্যাটালগ তালিকা')}>
          <TableHeader>
            <TableRow>
              <TableHead className="h-9 text-xs">{text('Name', 'নাম')}</TableHead>
              <TableHead className="h-9 text-xs">{text('Bangla', 'বাংলা')}</TableHead>
              {kind === 'units' && <TableHead className="h-9 text-xs">{text('Symbol', 'প্রতীক')}</TableHead>}
              {kind === 'categories' && <TableHead className="h-9 text-xs">{text('Parent', 'মূল')}</TableHead>}
              <TableHead className="h-9 text-right text-xs">{text('Products', 'পণ্য')}</TableHead>
              {canManageKind && <TableHead className="h-9 text-right text-xs">{text('Actions', 'কাজ')}</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.length === 0 ? (
              <TableRow>
                <TableCell colSpan={emptyColSpan} className="py-8 text-center text-[13px] text-ink-500">
                  {text('No active entries yet.', 'এখনো কোনো সক্রিয় তথ্য নেই।')}
                </TableCell>
              </TableRow>
            ) : (
              rows.map((row) => {
                const count =
                  kind === 'units'
                    ? (unitUsage.get(row.id) ?? 0)
                    : kind === 'brands'
                      ? (brandUsage.get(row.id) ?? 0)
                      : (catUsage.get(row.id)?.subtreeProductCount ?? 0);
                const sym = 'symbol' in row ? row.symbol : null;
                const parentId = 'parentId' in row ? row.parentId : null;
                return (
                  <TableRow key={row.id} className="text-[13px]">
                    <TableCell className="py-2 font-medium text-ink">{row.name}</TableCell>
                    <TableCell className="py-2 font-bn text-ink-600">{row.nameBn ?? '—'}</TableCell>
                    {kind === 'units' && <TableCell className="py-2 text-ink-600">{sym ?? '—'}</TableCell>}
                    {kind === 'categories' && (
                      <TableCell className="py-2 text-ink-600">
                        {parentId ? (categoryNameById.get(parentId) ?? '—') : text('Root', 'মূল')}
                      </TableCell>
                    )}
                    <TableCell className="py-2 text-right text-ink-600">{count}</TableCell>
                    {canManageKind && (
                      <TableCell className="py-2 text-right">
                        <div className="inline-flex items-center justify-end gap-1">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`${text('Edit', 'সম্পাদনা')} ${row.name}`}
                            onClick={() => {
                              setEditError(null);
                              setEditing({
                                kind,
                                id: row.id,
                                version: row.version,
                                name: row.name,
                                nameBn: row.nameBn ?? '',
                                symbol: sym ?? '',
                              });
                            }}
                          >
                            <Pencil className="size-3.5" aria-hidden="true" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            disabled={removingId === row.id}
                            aria-label={`${text('Remove', 'মুছুন')} ${row.name}`}
                            onClick={() => setRemovingTarget({ kind, id: row.id, name: row.name, usageCount: count })}
                          >
                            <Trash2 className="size-3.5 text-danger-600" aria-hidden="true" />
                          </Button>
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>

      {showArchived && (
        <div className="rounded-lg border border-border bg-card p-3">
          <p className="text-xs font-medium text-ink-600">
            {text('Archived entries (read-only history)', 'আর্কাইভকৃত তালিকা')}
          </p>
          {archivedEntries.length === 0 ? (
            <p className="mt-2 text-xs text-ink-500">{text('No archived entries.', 'কোনো আর্কাইভকৃত তথ্য নেই।')}</p>
          ) : (
            <ul className="mt-2 space-y-1.5 text-[13px]">
              {archivedEntries.map((entry) => (
                <li key={entry.id} className="flex items-center justify-between gap-2">
                  <span>
                    {entry.name}
                    {entry.nameBn ? <span className="ml-1.5 font-bn text-xs text-ink-500">{entry.nameBn}</span> : null}
                  </span>
                  <StatusBadge tone="neutral">{text('Archived', 'আর্কাইভ')}</StatusBadge>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <Dialog open={editing !== null} onOpenChange={(next) => !next && setEditing(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Edit catalog entry', 'ক্যাটালগ সম্পাদনা')}</DialogTitle>
            <DialogDescription>
              {text(
                'Atomic version-checked update (English + Bangla metadata).',
                'ভার্সন-যাচাইকৃত হালনাগাদ।',
              )}
            </DialogDescription>
          </DialogHeader>
          {editing && (
            <form onSubmit={handleSaveEdit} className="space-y-3">
              <div className="space-y-1">
                <label htmlFor="cat-edit-name" className="text-xs font-medium text-ink-700">
                  {text('Name', 'নাম')}
                </label>
                <Input
                  id="cat-edit-name"
                  value={editing.name}
                  onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                  required
                />
              </div>
              <div className="space-y-1">
                <label htmlFor="cat-edit-bn" className="text-xs font-medium text-ink-700">
                  {text('Bangla name', 'বাংলা নাম')}
                </label>
                <Input
                  id="cat-edit-bn"
                  value={editing.nameBn}
                  onChange={(e) => setEditing({ ...editing, nameBn: e.target.value })}
                />
              </div>
              {editing.kind === 'units' && (
                <div className="space-y-1">
                  <label htmlFor="cat-edit-symbol" className="text-xs font-medium text-ink-700">
                    {text('Symbol (1–4 chars)', 'প্রতীক')}
                  </label>
                  <Input
                    id="cat-edit-symbol"
                    maxLength={4}
                    value={editing.symbol}
                    onChange={(e) => setEditing({ ...editing, symbol: e.target.value })}
                  />
                </div>
              )}
              {editError && (
                <p role="alert" className="text-xs text-danger-700">
                  {editError}
                </p>
              )}
              <DialogFooter>
                <Button type="button" variant="outline" size="sm" onClick={() => setEditing(null)} disabled={editSaving}>
                  {text('Cancel', 'বাতিল')}
                </Button>
                <Button type="submit" size="sm" disabled={editSaving}>
                  {editSaving ? text('Saving…', 'সংরক্ষণ হচ্ছে…') : text('Save changes', 'সংরক্ষণ করুন')}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={removingTarget !== null} onOpenChange={(next) => !next && !removingId && setRemovingTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{text('Remove catalog entry?', 'ক্যাটালগ তথ্য মুছবেন?')}</DialogTitle>
            <DialogDescription>
              {removingTarget && removingTarget.usageCount > 0
                ? text(
                    `"${removingTarget.name}" is used by ${removingTarget.usageCount} product(s). Removing it will archive it so historical products stay intact.`,
                    `"${removingTarget.name}" ${removingTarget.usageCount}টি পণ্যে ব্যবহৃত। এটি আর্কাইভ করা হবে।`,
                  )
                : text(
                    `Delete "${removingTarget?.name ?? ''}" from your active catalog? Unused entries are permanently deleted.`,
                    `"${removingTarget?.name ?? ''}" ক্যাটালগ থেকে মুছে ফেলবেন?`,
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={Boolean(removingId)}
              onClick={() => setRemovingTarget(null)}
            >
              {text('Cancel', 'বাতিল')}
            </Button>
            <Button
              type="button"
              variant="destructive"
              size="sm"
              disabled={Boolean(removingId)}
              onClick={() => void handleConfirmRemove()}
            >
              {removingId ? text('Removing…', 'মুছে ফেলা হচ্ছে…') : text('Confirm remove', 'নিশ্চিত করুন')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

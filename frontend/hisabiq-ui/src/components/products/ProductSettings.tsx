import {SourceDeleteAction} from '../../deletion/SourceDeleteAction';
import { MotionTabList, MotionTabIndicator } from '../../motion/MotionTabList';
import { isSherErpLiveModeActive } from '../../integration/shererp-live-store.ts';
import { Link, useSearchParams } from 'react-router-dom';
import { useTenantSettings } from '../../settings/TenantSettingsProvider';
import React, { useState } from 'react';
import { MoreHorizontal, Plus, Ruler, Settings2, Tags, Pencil, Power } from 'lucide-react';
import { toast } from 'sonner';
import {
  availableProductCategories, availableProductBrands, availableProductUnits,
  createPreviewProductCategory, createPreviewProductBrand, createPreviewProductUnit,
  editPreviewProductSetting, getEditedProductSetting, type ProductSettingKind
} from '../../data/erpDemoStore';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../Dialog';
import { Button } from '../Button';
import { Input } from '../Input';
import { Tooltip } from '../Tooltip';
import { StatusBadge } from '../StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../Table';
import { FloatingPanel } from '../layout/FloatingPanel';
import { ActionMenuList, ActionMenuItem, ActionMenuDivider } from '../layout/ActionMenu';
import {useUiCopy} from '../../i18n/useUiCopy';
import {productFormLabel} from '../../i18n/productFormsCopy';
import {unitSymbol, unitBanglaName, validUnitSymbol} from '../../data/productUnits';
import {
  createSherErpProductCategory,
  createSherErpProductUnit,
  deleteSherErpProductCategory,
  deleteSherErpProductUnit,
  isSherErpLiveModeActive,
  setSherErpProductCategoryStatus,
  setSherErpProductUnitStatus,
  updateSherErpProductCategory,
  updateSherErpProductUnit,
} from '../../integration/shererp-live-store.ts';

type SettingsTab = 'categories' | 'units' | 'brands' | 'defaults';

type NamedSetting = {
  id: string;
  name: string;
  nameBn?: string;
  usage: number;
  active: boolean;
};

type UnitSetting = NamedSetting & {
  symbol: string;
  kind: 'Base' | 'Compound-ready';
};

const initialCategories: NamedSetting[] = [
  { id: 'cat-1', name: 'Plumbing', nameBn: 'প্লাম্বিং', usage: 3, active: true },
  { id: 'cat-2', name: 'Electrical', nameBn: 'ইলেকট্রিক্যাল', usage: 3, active: true },
  { id: 'cat-3', name: 'Steel', nameBn: 'স্টিল', usage: 2, active: true },
  { id: 'cat-4', name: 'Building', nameBn: 'বিল্ডিং', usage: 1, active: true },
  { id: 'cat-5', name: 'Hardware', nameBn: 'হার্ডওয়্যার', usage: 4, active: true }
];

const initialUnits: UnitSetting[] = [
  { id: 'u-1', name: 'Piece', symbol: 'Pcs', kind: 'Compound-ready', usage: 6, active: true },
  { id: 'u-2', name: 'Gira', symbol: 'Gira', kind: 'Compound-ready', usage: 1, active: true },
  { id: 'u-3', name: 'Kilogram', symbol: 'Kg', kind: 'Base', usage: 2, active: true },
  { id: 'u-4', name: 'Feet', symbol: 'Ft', kind: 'Compound-ready', usage: 0, active: true },
  { id: 'u-5', name: 'Bag', symbol: 'Bag', kind: 'Base', usage: 1, active: true },
  { id: 'u-6', name: 'Coil', symbol: 'Coil', kind: 'Base', usage: 1, active: true },
  { id: 'u-7', name: 'Pair', symbol: 'Pair', kind: 'Base', usage: 1, active: true },
  { id: 'u-8', name: 'Litre', symbol: 'L', kind: 'Base', usage: 0, active: true }
];

const initialBrands: NamedSetting[] = [
  { id: 'br-1', name: 'RFL', nameBn: 'আরএফএল', usage: 2, active: true },
  { id: 'br-2', name: 'Vision', nameBn: 'ভিশন', usage: 1, active: true },
  { id: 'br-3', name: 'Shah Cement', nameBn: 'শাহ সিমেন্ট', usage: 1, active: true },
  { id: 'br-4', name: 'Generic / No brand', nameBn: 'ব্র্যান্ড নেই', usage: 9, active: true }
];

function SettingActions({
  label,
  active,
  onToggle,
  onEdit,
  onDelete,
}: {
  label: string;
  active: boolean;
  onToggle: () => void;
  onEdit: () => void;
  onDelete?: () => void;
}) {
  const {language}=useUiCopy();
  const pl=(english:string)=>productFormLabel(language,english);
  return (
    <FloatingPanel
      label={`${pl('Actions for')} ${label}`}
      width={180}
      trigger={({ toggle, open }) => (
        <button
          onClick={toggle}
          aria-expanded={open}
          aria-label={`${pl('Actions for')} ${label}`}
          className="rounded-md p-1.5 text-ink-400 hover:bg-ink-50 hover:text-ink">
          <MoreHorizontal className="size-4" />
        </button>
      )}>
      {(close) => (
        <ActionMenuList>
          <ActionMenuItem icon={Pencil} onClick={() => { close(); onEdit(); }}>{pl('Edit')}</ActionMenuItem>
          <ActionMenuDivider />
          <ActionMenuItem icon={Power} tone={active ? 'destructive' : 'neutral'} onClick={() => { close(); onToggle(); }}>
            {pl(active ? 'Deactivate' : 'Activate')}
          </ActionMenuItem>
          {onDelete ? (
            <ActionMenuItem icon={Power} tone="destructive" onClick={() => { close(); onDelete(); }}>
              {pl('Delete')}
            </ActionMenuItem>
          ) : !isSherErpLiveModeActive() ? (
            <SourceDeleteAction kind="setup"/>
          ) : null}
        </ActionMenuList>
      )}
    </FloatingPanel>
  );
}

export function ProductSettings() {
  const {language}=useUiCopy();
  const pl=(english:string)=>productFormLabel(language,english);
  const [searchParams] = useSearchParams();
  const { state } = useTenantSettings();
  const [tab, setTab] = useState<SettingsTab>(() => ['categories','units','brands'].includes(searchParams.get('tab') || '') ? searchParams.get('tab') as SettingsTab : 'categories');
  const [categories, setCategories] = useState<NamedSetting[]>(() => [
    ...initialCategories.map(item=>({...item,...getEditedProductSetting('categories',item.name)})),
    ...availableProductCategories().filter((name) =>
      name !== 'All' && !initialCategories.some((item) => (getEditedProductSetting('categories',item.name)?.name??item.name).toLowerCase() === name.toLowerCase()))
      .map((name, index) => ({ id: 'cat-preview-' + index, name, usage: 0, active: true,...getEditedProductSetting('categories',name) }))
  ]);
  const [units, setUnits] = useState<UnitSetting[]>(() => [
    ...initialUnits.map(unit=>({...unit,symbol:unitSymbol(unit.name),nameBn:unitBanglaName(unit.name),...getEditedProductSetting('units',unit.name)})),
    ...availableProductUnits().filter((unit) => !initialUnits.some((item) =>
      (getEditedProductSetting('units',item.name)?.name??item.name).toLowerCase() === unit.name.toLowerCase()))
      .map((unit, index) => ({ id: 'unit-preview-' + index, name: unit.name, nameBn:unit.nameBn, symbol: unit.symbol, kind: 'Compound-ready' as const, usage: 0, active: true }))
  ]);
  const [brands, setBrands] = useState<NamedSetting[]>(() => [
    ...initialBrands.map(item=>({...item,...getEditedProductSetting('brands',item.name)})),
    ...availableProductBrands().filter((name) => !initialBrands.some((item) =>
      (getEditedProductSetting('brands',item.name)?.name??item.name).toLowerCase() === name.toLowerCase()))
      .map((name, index) => ({ id: 'brand-preview-' + index, name, usage: 0, active: true,...getEditedProductSetting('brands',name) }))
  ]);
  const [editing,setEditing]=useState<{kind:ProductSettingKind;item:NamedSetting}|null>(null);
  const [editName,setEditName]=useState(''),[editBn,setEditBn]=useState(''),[editSymbol,setEditSymbol]=useState(''),[editError,setEditError]=useState('');
  const openEdit=(kind:ProductSettingKind,item:NamedSetting)=>{
    setEditing({kind,item});setEditName(item.name);setEditBn(item.nameBn??'');
    setEditSymbol('symbol' in item?String(item.symbol):'');setEditError('');
  };
  const saveEdit=(event:React.FormEvent)=>{
    event.preventDefault();if(!editing)return;
    try{
      const changes={name:editName,nameBn:editBn,...(editing.kind==='units'?{symbol:editSymbol}:{})};
      const items=editing.kind==='categories'?categories:editing.kind==='brands'?brands:units;
      if(items.some(item=>item.id!==editing.item.id&&item.name.toLowerCase()===editName.trim().toLowerCase()))throw new Error('This name already exists.');
      editPreviewProductSetting(editing.kind,editing.item.name,changes);
      const saved=getEditedProductSetting(editing.kind,editing.item.name);
      if(!saved)throw new Error('Could not save changes.');
      if(editing.kind==='categories'){
        setCategories(items=>items.map(item=>item.id===editing.item.id?{...item,...saved}:item));
        if(isSherErpLiveModeActive()){
          void updateSherErpProductCategory({ categoryId: editing.item.id, name: editName.trim(), nameBn: editBn.trim() });
        }
      } else if(editing.kind==='brands'){
        setBrands(items=>items.map(item=>item.id===editing.item.id?{...item,...saved}:item));
      } else {
        setUnits(items=>items.map(item=>item.id===editing.item.id?{...item,...saved,symbol:saved.symbol??item.symbol}:item));
        if(isSherErpLiveModeActive()){
          void updateSherErpProductUnit({ unitId: editing.item.id, name: editName.trim(), nameBn: editBn.trim(), shortName: editSymbol.trim() });
        }
      }
      setEditing(null);
    }catch(error){setEditError(pl(error instanceof Error?error.message:'Could not save changes.'));}
  };
  const [newName, setNewName] = useState('');
  const [newBn, setNewBn] = useState('');
  const [newSymbol, setNewSymbol] = useState('');
  const [unitError, setUnitError] = useState('');

  const clearNew = () => {
    setNewName('');
    setNewBn('');
    setNewSymbol('');
    setUnitError('');
  };

  const addNamed = () => {
    if (!newName.trim()) return;
    if (tab === 'categories') {
      const catName = newName.trim();
      const catBn = newBn.trim();
      createPreviewProductCategory(catName);
      const tempId = `cat-${Date.now()}`;
      setCategories((items) => [...items, {
        id: tempId,
        name: catName,
        ...(catBn ? { nameBn: catBn } : {}),
        usage: 0,
        active: true
      }]);
      if (isSherErpLiveModeActive()) {
        void createSherErpProductCategory({ name: catName, nameBn: catBn }).then(res => {
          if (res.ok && res.data?.id) {
            setCategories(items => items.map(it => (it.id === tempId ? { ...it, id: res.data!.id } : it)));
          }
        });
      }
    } else if (tab === 'brands') {
      createPreviewProductBrand(newName.trim());
      setBrands((items) => [...items, {
        id: `br-${Date.now()}`,
        name: newName.trim(),
        ...(newBn.trim() ? { nameBn: newBn.trim() } : {}),
        usage: 0,
        active: true
      }]);
    } else if (tab === 'units') {
      if (!validUnitSymbol(newSymbol)) {
        setUnitError(pl('Enter a unit symbol of 1–4 characters, without spaces.'));
        document.getElementById('new-unit-symbol')?.focus();
        return;
      }
      const unitName = newName.trim();
      const unitSym = newSymbol.trim();
      const unitBn = newBn.trim();
      try { createPreviewProductUnit(unitName, unitSym, unitBn); }
      catch (cause) {
        setUnitError(pl(cause instanceof Error ? cause.message : 'Could not create this item.'));
        return;
      }
      const tempId = `u-${Date.now()}`;
      setUnits((items) => [...items, {
        id: tempId,
        name: unitName,
        nameBn: unitBn || undefined,
        symbol: unitSym,
        kind: 'Compound-ready',
        usage: 0,
        active: true
      }]);
      if (isSherErpLiveModeActive()) {
        void createSherErpProductUnit({ name: unitName, nameBn: unitBn, shortName: unitSym }).then(res => {
          if (res.ok && res.data?.id) {
            setUnits(items => items.map(it => (it.id === tempId ? { ...it, id: res.data!.id } : it)));
          }
        });
      }
    }
    toast.success(`${newName.trim()} ${pl('Add')}`);
    clearNew();
  };

  const tabs: Array<[SettingsTab, string, React.ElementType]> = [
    ['categories', 'Categories', Tags],
    ['units', 'Units', Ruler],
    ['brands', 'Brands', Tags],
    ['defaults', 'Defaults', Settings2]
  ];

  return (
    <div>
      <MotionTabList className="flex flex-nowrap gap-1 overflow-x-auto border-b border-border px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" role="tablist">
        {tabs.map(([id, label, Icon]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => { setTab(id); clearNew(); }}
            className={`flex shrink-0 items-center gap-1.5 px-2.5 py-2.5 text-[13px] font-medium ${tab === id ? 'text-ink' : 'text-ink-500 hover:text-ink'}`}>
            <Icon className="size-3.5" /> {pl(label)}
          <MotionTabIndicator active={tab === id} /></button>
        ))}
      </MotionTabList>

      {tab !== 'defaults' && (
        <div className="flex flex-col gap-2 border-b border-border bg-ink-50/40 p-3 sm:flex-row sm:items-end">
          <label className="min-w-0 flex-1 text-[12px] font-medium text-ink sm:max-w-xs">
            <span className="flex h-6 items-center">{pl(tab === 'categories' ? 'Category name' : tab === 'brands' ? 'Brand name' : 'Unit name')}</span>
            <Input className="mt-1" value={newName} onChange={(event) => setNewName(event.target.value)} placeholder={pl(tab === 'units' ? 'e.g. Meter' : 'Enter name')} />
          </label>
          <label className="min-w-0 flex-1 text-[12px] font-medium text-ink sm:max-w-xs">
              <span className="flex h-6 items-center">{pl('Bangla name')}</span>
              <Input className="font-bn mt-1" lang="bn" aria-label={pl('Bangla name')} value={newBn} onChange={(event) => setNewBn(event.target.value)} placeholder="যেমন পিস" />
            </label>
          {tab === 'units' && (
            <div className="w-full shrink-0 text-[12px] font-medium text-ink sm:w-36">
              <div className="flex h-6 items-center gap-1">
                <label htmlFor="new-unit-symbol">{pl('Symbol')} *</label>
                <Tooltip interactive compact side="top" label={pl('Help for Symbol')} content={pl('Required: 1–4 characters, without spaces.')} />
              </div>
              <Input id="new-unit-symbol" required aria-required="true" className="mt-1" value={newSymbol}
                aria-invalid={Boolean(unitError)} aria-describedby={unitError?'new-unit-symbol-error':undefined}
                onChange={(event) => {setNewSymbol(event.target.value);setUnitError('');}} placeholder="pcs / Gg" />
            </div>
          )}
          <Button size="sm" onClick={addNamed} disabled={!newName.trim()}>
            <Plus className="size-4" /> {pl("Add")}
          </Button>
        </div>
      )}

      {tab==='units'&&unitError&&<p id="new-unit-symbol-error" role="alert" className="px-3 pb-2 text-[11px] text-danger">{unitError}</p>}

      {tab === 'categories' && (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 pl-4 text-xs">{pl('Category')}</TableHead>
              <TableHead className="h-9 text-xs">{pl('Bangla')}</TableHead>
              <TableHead className="h-9 text-right text-xs">{pl('Products')}</TableHead>
              <TableHead className="h-9 text-xs">{pl('Status')}</TableHead>
              <TableHead className="h-9 pr-4 text-right text-xs">{pl('Action')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {categories.map((item) => (
              <TableRow key={item.id} className="text-[13px]">
                <TableCell className="py-2 pl-4 font-medium text-ink">{item.name}</TableCell>
                <TableCell className="font-bn py-2 text-ink-600">{item.nameBn ?? '—'}</TableCell>
                <TableCell className="py-2 text-right">{item.usage}</TableCell>
                <TableCell className="py-2"><StatusBadge tone={item.active ? 'success' : 'neutral'} dot={item.active}>{pl(item.active ? 'Active' : 'Inactive')}</StatusBadge></TableCell>
                <TableCell className="py-2 pr-4 text-right">
                  <SettingActions
                    label={item.name}
                    active={item.active}
                    onEdit={() => openEdit('categories',item)}
                    onToggle={() => {
                      const nextActive = !item.active;
                      setCategories((items) => items.map((value) => value.id === item.id ? { ...value, active: nextActive } : value));
                      if (isSherErpLiveModeActive()) {
                        void setSherErpProductCategoryStatus(item.id, nextActive ? 'Active' : 'Inactive');
                      }
                    }}
                    onDelete={isSherErpLiveModeActive() ? () => {
                      void deleteSherErpProductCategory(item.id).then(res => {
                        if (res.ok) setCategories(items => items.filter(value => value.id !== item.id));
                        else toast.error(res.message || pl('Could not delete category'));
                      });
                    } : undefined}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {tab === 'units' && (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 pl-4 text-xs">{pl('Unit')}</TableHead>
              <TableHead className="h-9 text-xs">{pl('Bangla')}</TableHead>
              <TableHead className="h-9 text-xs">{pl('Symbol')}</TableHead>
              <TableHead className="h-9 text-xs">{pl('Use')}</TableHead>
              <TableHead className="h-9 text-right text-xs">{pl('Products')}</TableHead>
              <TableHead className="h-9 text-xs">{pl('Status')}</TableHead>
              <TableHead className="h-9 pr-4 text-right text-xs">{pl('Action')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {units.map((item) => (
              <TableRow key={item.id} className="text-[13px]">
                <TableCell className="py-2 pl-4 font-medium text-ink">{item.name}</TableCell>
                <TableCell className="font-bn py-2 text-ink-600">{item.nameBn || '—'}</TableCell>
                <TableCell className="py-2 text-ink-600">{item.symbol}</TableCell>
                <TableCell className="py-2"><StatusBadge tone={item.kind === 'Compound-ready' ? 'teal' : 'neutral'}>{pl(item.kind)}</StatusBadge></TableCell>
                <TableCell className="py-2 text-right">{item.usage}</TableCell>
                <TableCell className="py-2"><StatusBadge tone={item.active ? 'success' : 'neutral'} dot={item.active}>{pl(item.active ? 'Active' : 'Inactive')}</StatusBadge></TableCell>
                <TableCell className="py-2 pr-4 text-right">
                  <SettingActions
                    label={item.name}
                    active={item.active}
                    onEdit={() => openEdit('units',item)}
                    onToggle={() => {
                      const nextActive = !item.active;
                      setUnits((items) => items.map((value) => value.id === item.id ? { ...value, active: nextActive } : value));
                      if (isSherErpLiveModeActive()) {
                        void setSherErpProductUnitStatus(item.id, nextActive ? 'Active' : 'Inactive');
                      }
                    }}
                    onDelete={isSherErpLiveModeActive() ? () => {
                      void deleteSherErpProductUnit(item.id).then(res => {
                        if (res.ok) setUnits(items => items.filter(value => value.id !== item.id));
                        else toast.error(res.message || pl('Could not delete unit'));
                      });
                    } : undefined}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      {tab === 'brands' && (
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="h-9 pl-4 text-xs">{pl('Brand')}</TableHead>
              <TableHead className="h-9 text-xs">{pl('Bangla')}</TableHead>
              <TableHead className="h-9 text-right text-xs">{pl('Products')}</TableHead>
              <TableHead className="h-9 text-xs">{pl('Status')}</TableHead>
              <TableHead className="h-9 pr-4 text-right text-xs">{pl('Action')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {brands.map((item) => (
              <TableRow key={item.id} className="text-[13px]">
                <TableCell className="py-2 pl-4 font-medium text-ink">{item.name}</TableCell>
                <TableCell className="font-bn py-2 text-ink-600">{item.nameBn ?? '—'}</TableCell>
                <TableCell className="py-2 text-right">{item.usage}</TableCell>
                <TableCell className="py-2"><StatusBadge tone={item.active ? 'success' : 'neutral'} dot={item.active}>{pl(item.active ? 'Active' : 'Inactive')}</StatusBadge></TableCell>
                <TableCell className="py-2 pr-4 text-right">
                  <SettingActions
                    label={item.name}
                    active={item.active}
                    onEdit={() => openEdit('brands',item)}
                    onToggle={() => setBrands((items) => items.map((value) => value.id === item.id ? { ...value, active: !value.active } : value))}
                  />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}

      <Dialog open={Boolean(editing)} onOpenChange={open=>{if(!open)setEditing(null);}}>
        <DialogContent className="max-w-md">
          <form onSubmit={saveEdit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{pl(editing?.kind==='units'?'Edit unit':editing?.kind==='brands'?'Edit brand':'Edit category')}</DialogTitle>
              <DialogDescription>{editing?.item.name}</DialogDescription>
            </DialogHeader>
            <label className="block text-[13px] font-medium text-ink">
              {pl(editing?.kind==='units'?'Unit name':editing?.kind==='brands'?'Brand name':'Category name')}
              <Input autoFocus required className="mt-1.5" value={editName} onChange={event=>{setEditName(event.target.value);setEditError('');}} />
            </label>
            <label className="block text-[13px] font-medium text-ink">
              {pl('Bangla name')}
              <Input className="font-bn mt-1.5" lang="bn" aria-label={pl('Bangla name')} value={editBn} onChange={event=>{setEditBn(event.target.value);setEditError('');}} />
            </label>
            {editing?.kind==='units'&&<div className="text-[13px] font-medium text-ink">
              <div className="flex h-6 items-center gap-1">
                <label htmlFor="edit-unit-symbol">{pl('Symbol')} *</label>
                <Tooltip interactive compact side="top" label={pl('Help for Symbol')} content={pl('Required: 1–4 characters, without spaces.')} />
              </div>
              <Input id="edit-unit-symbol" required className="mt-1.5" value={editSymbol} onChange={event=>{setEditSymbol(event.target.value);setEditError('');}} />
            </div>}
            {editError&&<p role="alert" className="text-sm text-danger">{editError}</p>}
            <DialogFooter>
              <Button type="button" variant="outline" onClick={()=>setEditing(null)}>{pl('Cancel')}</Button>
              <Button type="submit" disabled={!editName.trim()}>{pl('Save changes')}</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {tab === 'defaults' && <div className="space-y-3 p-4"><h3 className="text-sm font-semibold text-ink">{pl("Business product defaults")}</h3><p className="text-sm text-ink-600"> {pl("Base unit:")} {state.sections.products.defaultUnit} · {pl("Serial tracking:")} {state.sections.products.serial} · {pl("Lot allocation:")} {state.sections.products.allocation}</p><p className="text-xs text-ink-500">{pl("Product defaults are shared with Business settings. Existing products keep their own units and conversions.")}</p><Link className="inline-flex rounded-md border border-input bg-card px-3 py-2 text-sm text-ink" to="/app/settings/products">{pl("Configure product defaults →")}</Link></div>}
    </div>
  );
}


import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Plus, RotateCcw, Trash2 } from 'lucide-react';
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
import type { CatalogMetadataV1Envelope } from './catalog-metadata-v1.ts';
import { createCatalogMetadataV1 } from './catalog-metadata-v1-create.ts';
import {
  removeSimpleProductThumbnail,
  saveSimpleProductThumbnail,
} from './product-image.ts';
import {
  createRichProduct,
  formatMilliAsInput,
  formatPoishaAsInput,
  generateClientUlid,
  parseQtyToMilli,
  parseTakaToPoisha,
  readProductImageBytes,
  readRichProduct,
  updateRichProduct,
  type ProductImageMime,
  type ProductType,
  type ProductUnitProfileWriteInput,
  type ServerRichProduct,
  type ServerRichProductUpdateInput,
} from './product-rich-import.ts';
import { ApiError } from './errors.ts';

interface SecondaryUnitDraft {
  unitId: string;
  factorText: string;
  sellingText: string;
  purchaseText: string;
  barcode: string;
  isDefaultSale: boolean;
  isDefaultPurchase: boolean;
}

interface PreservedRichMetadata {
  productType: ProductType;
  defaultDiscountType: ServerRichProduct['defaultDiscountType'];
  defaultDiscountValue: number | null;
  offerEnabled: boolean;
  offerPriceMinor: number | null;
  offerStartDate: string | null;
  offerEndDate: string | null;
  usualSupplierId: string | null;
  minOrderQty: number | null;
  supplierWarrantyMonths: number | null;
  baseDefaultSale: boolean;
  baseDefaultPurchase: boolean;
}

const DEFAULT_PRESERVED_METADATA: PreservedRichMetadata = {
  productType: 'STANDARD',
  defaultDiscountType: null,
  defaultDiscountValue: null,
  offerEnabled: false,
  offerPriceMinor: null,
  offerStartDate: null,
  offerEndDate: null,
  usualSupplierId: null,
  minOrderQty: null,
  supplierWarrantyMonths: null,
  baseDefaultSale: true,
  baseDefaultPurchase: true,
};

interface ConnectedProductFormDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  accessToken: string;
  editProductId: string | null;
  catalog: CatalogMetadataV1Envelope['data'];
  permissions: readonly string[];
  onCatalogRefresh: () => Promise<CatalogMetadataV1Envelope['data'] | null>;
  onSaved: () => Promise<void> | void;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function normalizeLookupName(raw: string): string {
  return raw.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

const QUICK_ADD_SINGULAR: Record<'units' | 'brands' | 'categories', { en: string; bn: string }> = {
  units: { en: 'unit', bn: 'একক' },
  brands: { en: 'brand', bn: 'ব্র্যান্ড' },
  categories: { en: 'category', bn: 'ক্যাটাগরি' },
};

export function ConnectedProductFormDialog({
  open,
  onOpenChange,
  accessToken,
  editProductId,
  catalog,
  permissions,
  onCatalogRefresh,
  onSaved,
}: ConnectedProductFormDialogProps) {
  const { text } = useUiCopy();
  const textRef = useRef(text);
  textRef.current = text;
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;

  const preferredDefaultUnitId =
    catalog.units.find((u) => u.name.trim().toLowerCase() === 'piece')?.id ?? catalog.units[0]?.id ?? '';
  const defaultUnitIdRef = useRef<string>(preferredDefaultUnitId);
  defaultUnitIdRef.current = preferredDefaultUnitId;

  const canViewCost = permissions.includes('inventory.cost.view');
  const canCreateUnit = permissions.includes('catalog.unit.manage');
  const canCreateBrand = permissions.includes('catalog.brand.manage');
  const canCreateCategory = permissions.includes('catalog.category.manage');

  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadRetryTick, setLoadRetryTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const createOpRef = useRef<{ sig: string | null; id: string }>({ sig: null, id: generateClientUlid() });
  const activeTargetRef = useRef<{ open: boolean; productId: string | null }>({ open: false, productId: null });
  activeTargetRef.current = { open, productId: editProductId };

  const [version, setVersion] = useState<number>(1);
  const preservedMetaRef = useRef<PreservedRichMetadata>(DEFAULT_PRESERVED_METADATA);

  const [name, setName] = useState('');
  const [nameBn, setNameBn] = useState('');
  const [sku, setSku] = useState('');
  const [barcode, setBarcode] = useState('');
  const [description, setDescription] = useState('');
  const [baseUnitId, setBaseUnitId] = useState('');
  const [brandId, setBrandId] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [sellingText, setSellingText] = useState('0');
  const [purchaseText, setPurchaseText] = useState('0');
  const [minStockText, setMinStockText] = useState('0');
  const [warrantyText, setWarrantyText] = useState('');
  const [tracksExpiry, setTracksExpiry] = useState(false);
  const [tracksSerial, setTracksSerial] = useState(false);
  const [extraUnits, setExtraUnits] = useState<SecondaryUnitDraft[]>([]);

  // R2 thumbnail state (for existing product in edit mode)
  const [hasImage, setHasImage] = useState(false);
  const [imagePreviewUrl, setImagePreviewUrl] = useState<string | null>(null);
  const [imageBusy, setImageBusy] = useState(false);

  // Inline Quick Add state (Unit / Brand / Category) without losing form draft
  const [quickAddKind, setQuickAddKind] = useState<'units' | 'brands' | 'categories' | null>(null);
  const [quickAddName, setQuickAddName] = useState('');
  const [quickAddBusy, setQuickAddBusy] = useState(false);

  const revokePreview = (url: string | null) => {
    if (url) URL.revokeObjectURL(url);
  };

  const resetAllFormFields = (defaultUnit: string) => {
    preservedMetaRef.current = { ...DEFAULT_PRESERVED_METADATA };
    setVersion(1);
    setName('');
    setNameBn('');
    setSku('');
    setBarcode('');
    setDescription('');
    setBaseUnitId(defaultUnit);
    setBrandId('');
    setCategoryId('');
    setSellingText('0');
    setPurchaseText('0');
    setMinStockText('0');
    setWarrantyText('');
    setTracksExpiry(false);
    setTracksSerial(false);
    setExtraUnits([]);
    setHasImage(false);
    setImagePreviewUrl((prev) => {
      revokePreview(prev);
      return null;
    });
  };

  // Initialize ONLY when open transitions or editProductId/retry changes — never on silent JWT refresh.
  useEffect(() => {
    if (!open) {
      setImagePreviewUrl((prev) => {
        revokePreview(prev);
        return null;
      });
      return;
    }

    setError(null);
    setLoadFailed(false);
    setQuickAddKind(null);
    setQuickAddName('');
    createOpRef.current = { sig: null, id: generateClientUlid() };

    if (!editProductId) {
      setLoading(false);
      resetAllFormFields(defaultUnitIdRef.current);
      return;
    }

    // Immediately clear any prior product's state so a failed load can NEVER leak Product A into Product B.
    resetAllFormFields('');

    const controller = new AbortController();
    setLoading(true);
    void (async () => {
      try {
        const res = await readRichProduct(accessTokenRef.current, editProductId, controller.signal);
        if (controller.signal.aborted) return;
        const p = res.data;
        const baseProfile = p.unitProfiles.find((up) => up.unitId === p.baseUnitId);
        preservedMetaRef.current = {
          productType: p.productType,
          defaultDiscountType: p.defaultDiscountType,
          defaultDiscountValue: p.defaultDiscountValue,
          offerEnabled: p.offerEnabled,
          offerPriceMinor: p.offerPriceMinor,
          offerStartDate: p.offerStartDate,
          offerEndDate: p.offerEndDate,
          usualSupplierId: p.usualSupplierId,
          minOrderQty: p.minOrderQty,
          supplierWarrantyMonths: p.supplierWarrantyMonths,
          baseDefaultSale: baseProfile?.isDefaultSale ?? true,
          baseDefaultPurchase: baseProfile?.isDefaultPurchase ?? p.unitProfiles.length <= 1,
        };
        setVersion(p.version);
        setName(p.name);
        setNameBn(p.nameBn ?? '');
        setSku(p.sku ?? '');
        setBarcode(p.barcode ?? '');
        setDescription(p.description ?? '');
        setBaseUnitId(p.baseUnitId);
        setBrandId(p.brandId ?? '');
        setCategoryId(p.categoryId ?? '');
        setSellingText(formatPoishaAsInput(p.sellingPriceMinor));
        setPurchaseText(typeof p.purchasePriceMinor === 'number' ? formatPoishaAsInput(p.purchasePriceMinor) : '');
        setMinStockText(formatMilliAsInput(p.minStockQty));
        setWarrantyText(p.warrantyMonths !== null ? String(p.warrantyMonths) : '');
        setTracksExpiry(p.tracksExpiry);
        setTracksSerial(p.tracksSerial);
        setHasImage(p.hasImage);
        setExtraUnits(
          p.unitProfiles
            .filter((up) => up.unitId !== p.baseUnitId)
            .map((up) => ({
              unitId: up.unitId,
              factorText: formatMilliAsInput(up.conversionToBaseMilli),
              sellingText: formatPoishaAsInput(up.sellingPriceMinor),
              purchaseText:
                typeof up.purchasePriceMinor === 'number' ? formatPoishaAsInput(up.purchasePriceMinor) : '',
              barcode: up.barcode ?? '',
              isDefaultSale: up.isDefaultSale,
              isDefaultPurchase: up.isDefaultPurchase,
            })),
        );

        if (p.hasImage) {
          try {
            const img = await readProductImageBytes(accessTokenRef.current, editProductId, controller.signal);
            if (controller.signal.aborted) return;
            const blobUrl = URL.createObjectURL(new Blob([img.bytes], { type: img.mime }));
            setImagePreviewUrl((prev) => {
              revokePreview(prev);
              return blobUrl;
            });
          } catch {
            // Non-fatal image preview load error
          }
        }
      } catch (err) {
        if (!controller.signal.aborted) {
          setLoadFailed(true);
          setError(
            err instanceof ApiError
              ? err.message
              : textRef.current('Could not load product details.', 'পণ্যের তথ্য লোড হয়নি।'),
          );
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [open, editProductId, loadRetryTick]);

  useEffect(() => {
    if (open && !editProductId && !baseUnitId && preferredDefaultUnitId) {
      setBaseUnitId(preferredDefaultUnitId);
    }
  }, [open, editProductId, baseUnitId, preferredDefaultUnitId]);

  useEffect(() => {
    return () => {
      revokePreview(imagePreviewUrl);
    };
  }, [imagePreviewUrl]);

  const handleBaseUnitChange = (nextBaseId: string) => {
    setBaseUnitId(nextBaseId);
    // Prevent silent collision if a secondary unit row was already using the newly chosen base unit.
    setExtraUnits((prev) => prev.map((row) => (row.unitId === nextBaseId ? { ...row, unitId: '' } : row)));
  };

  const handleQuickAdd = async () => {
    if (!quickAddKind || quickAddBusy) return;
    const trimmed = quickAddName.trim();
    if (!trimmed) return;
    const targetKind = quickAddKind;
    const targetProd = editProductId;
    const norm = normalizeLookupName(trimmed);
    setQuickAddBusy(true);
    try {
      const created =
        targetKind === 'categories'
          ? await createCatalogMetadataV1(accessTokenRef.current, { kind: 'categories', name: trimmed, parentId: null })
          : targetKind === 'brands'
            ? await createCatalogMetadataV1(accessTokenRef.current, { kind: 'brands', name: trimmed })
            : await createCatalogMetadataV1(accessTokenRef.current, { kind: 'units', name: trimmed });
      await onCatalogRefresh();
      if (!activeTargetRef.current.open || activeTargetRef.current.productId !== targetProd) return;
      if (targetKind === 'units') {
        const match = created.data.units.find((u) => normalizeLookupName(u.name) === norm);
        if (match) handleBaseUnitChange(match.id);
      } else if (targetKind === 'brands') {
        const match = created.data.brands.find((b) => normalizeLookupName(b.name) === norm);
        if (match) setBrandId(match.id);
      } else {
        const match = created.data.categories.find(
          (c) => c.parentId === null && normalizeLookupName(c.name) === norm,
        );
        if (match) setCategoryId(match.id);
      }
      setQuickAddKind(null);
      setQuickAddName('');
      toast.success(text(`Added "${trimmed}".`, `"${trimmed}" যুক্ত হয়েছে।`));
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : text('Quick add failed.', 'যুক্ত করা যায়নি।'));
    } finally {
      setQuickAddBusy(false);
    }
  };

  const handleImageUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = event.target;
    const targetProductId = editProductId;
    try {
      if (!targetProductId || saving || imageBusy || loadFailed) return;
      const file = inputEl.files?.[0];
      if (!file) return;
      const mime = file.type as ProductImageMime;
      if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp') {
        setError(text('Product image must be PNG, JPEG, or WebP.', 'ছবি PNG, JPEG বা WebP হতে হবে।'));
        return;
      }
      if (file.size > 144 * 1024) {
        setError(text('Thumbnail must be 144 KB or smaller.', 'ছবি ১৪৪ কেবি বা তার কম হতে হবে।'));
        return;
      }
      setImageBusy(true);
      setError(null);
      const buf = new Uint8Array(await file.arrayBuffer());
      const res = await saveSimpleProductThumbnail(accessTokenRef.current, targetProductId, {
        mime,
        dataBase64: bytesToBase64(buf),
      });
      if (!activeTargetRef.current.open || activeTargetRef.current.productId !== targetProductId) {
        await onSaved();
        return;
      }
      setVersion(res.data.version);
      setHasImage(true);
      const blobUrl = URL.createObjectURL(new Blob([buf], { type: mime }));
      setImagePreviewUrl((prev) => {
        revokePreview(prev);
        return blobUrl;
      });
      toast.success(text('Product image saved to private storage.', 'পণ্যের ছবি সংরক্ষিত হয়েছে।'));
      await onSaved();
    } catch (err) {
      if (activeTargetRef.current.open && activeTargetRef.current.productId === targetProductId) {
        setError(err instanceof ApiError ? err.message : text('Could not upload image.', 'ছবি আপলোড করা যায়নি।'));
      }
    } finally {
      setImageBusy(false);
      inputEl.value = '';
    }
  };

  const handleImageRemove = async () => {
    const targetProductId = editProductId;
    if (!targetProductId || saving || imageBusy || loadFailed) return;
    setImageBusy(true);
    setError(null);
    try {
      const res = await removeSimpleProductThumbnail(accessTokenRef.current, targetProductId);
      if (!activeTargetRef.current.open || activeTargetRef.current.productId !== targetProductId) {
        await onSaved();
        return;
      }
      setVersion(res.data.version);
      setHasImage(false);
      setImagePreviewUrl((prev) => {
        revokePreview(prev);
        return null;
      });
      toast.success(text('Product image removed.', 'পণ্যের ছবি মুছে ফেলা হয়েছে।'));
      await onSaved();
    } catch (err) {
      if (activeTargetRef.current.open && activeTargetRef.current.productId === targetProductId) {
        setError(err instanceof ApiError ? err.message : text('Could not remove image.', 'ছবি মুছে ফেলা যায়নি।'));
      }
    } finally {
      setImageBusy(false);
    }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saving || imageBusy || loadFailed) return;
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError(text('Product name is required.', 'পণ্যের নাম আবশ্যক।'));
      return;
    }
    if (!baseUnitId) {
      setError(text('Select a base unit.', 'মূল একক নির্বাচন করুন।'));
      return;
    }

    const sellingPriceMinor = parseTakaToPoisha(sellingText.trim() || '0');
    const purchasePriceMinor = canViewCost ? parseTakaToPoisha(purchaseText.trim() || '0') : 0;
    const minStockQty = parseQtyToMilli(minStockText.trim() || '0');

    if (sellingPriceMinor === null) {
      setError(text('Enter a valid selling price.', 'সঠিক বিক্রয়মূল্য দিন।'));
      return;
    }
    if (purchasePriceMinor === null) {
      setError(text('Enter a valid purchase price.', 'সঠিক ক্রয়মূল্য দিন।'));
      return;
    }
    if (minStockQty === null) {
      setError(text('Enter a valid min stock quantity.', 'সঠিক ন্যূনতম স্টক দিন।'));
      return;
    }

    const trimmedWarranty = warrantyText.trim();
    let warrantyMonths: number | null = null;
    if (trimmedWarranty !== '' && trimmedWarranty !== '0') {
      if (!/^\d+$/.test(trimmedWarranty)) {
        setError(text('Warranty must be a whole number (1–600 months).', 'ওয়ারেন্টি পূর্ণ সংখ্যায় (১–৬০০ মাস) দিন।'));
        return;
      }
      const parsedWarranty = Number(trimmedWarranty);
      if (!Number.isSafeInteger(parsedWarranty) || parsedWarranty < 1 || parsedWarranty > 600) {
        setError(text('Warranty must be 1–600 months.', 'ওয়ারেন্টি ১–৬০০ মাসের মধ্যে হতে হবে।'));
        return;
      }
      warrantyMonths = parsedWarranty;
    }

    const meta = editProductId ? preservedMetaRef.current : DEFAULT_PRESERVED_METADATA;
    const omitCostOnEdit = Boolean(editProductId && !canViewCost);

    const baseProfile: ProductUnitProfileWriteInput = {
      unitId: baseUnitId,
      level: 0,
      conversionToBaseMilli: 1_000,
      sellingPriceMinor,
      ...(omitCostOnEdit ? {} : { purchasePriceMinor }),
      barcode: barcode.trim() || null,
      isDefaultSale: meta.baseDefaultSale,
      isDefaultPurchase: extraUnits.length === 0 ? true : meta.baseDefaultPurchase,
    };
    const unitProfiles: ProductUnitProfileWriteInput[] = [baseProfile];
    const seenUnitIds = new Set<string>([baseUnitId]);

    for (let i = 0; i < extraUnits.length; i += 1) {
      const eu = extraUnits[i];
      if (!eu.unitId || seenUnitIds.has(eu.unitId)) {
        setError(text(`Unit level ${i + 2} must be a distinct unit.`, `ইউনিট লেভেল ${i + 2} আলাদা হতে হবে।`));
        return;
      }
      seenUnitIds.add(eu.unitId);

      const factorMilli = parseQtyToMilli(eu.factorText);
      const sellMinor = parseTakaToPoisha(eu.sellingText.trim() || '0');
      const buyMinor = canViewCost ? parseTakaToPoisha(eu.purchaseText.trim() || '0') : 0;
      if (factorMilli === null || factorMilli <= 0 || sellMinor === null || buyMinor === null) {
        setError(text(`Check conversion factor and prices for unit level ${i + 2}.`, `ইউনিট লেভেল ${i + 2}-এর মান যাচাই করুন।`));
        return;
      }
      unitProfiles.push({
        unitId: eu.unitId,
        level: i + 1,
        conversionToBaseMilli: factorMilli,
        sellingPriceMinor: sellMinor,
        ...(omitCostOnEdit ? {} : { purchasePriceMinor: buyMinor }),
        barcode: eu.barcode.trim() || null,
        isDefaultSale: eu.isDefaultSale,
        isDefaultPurchase: eu.isDefaultPurchase,
      });
    }

    // Ensure at most one defaultSale and at most one defaultPurchase across unitProfiles.
    let sawSale = false;
    let sawPurchase = false;
    for (const up of unitProfiles) {
      if (up.isDefaultSale) {
        if (sawSale) up.isDefaultSale = false;
        else sawSale = true;
      }
      if (up.isDefaultPurchase) {
        if (sawPurchase) up.isDefaultPurchase = false;
        else sawPurchase = true;
      }
    }
    if (!sawSale && unitProfiles[0]) unitProfiles[0].isDefaultSale = true;

    const firstExtra = unitProfiles[1];
    const sharedPayload = {
      name: trimmedName,
      nameBn: nameBn.trim() || null,
      productType: meta.productType,
      baseUnitId,
      sellingPriceMinor,
      minStockQty,
      brandId: brandId || null,
      categoryId: categoryId || null,
      sku: sku.trim() || null,
      barcode: barcode.trim() || null,
      description: description.trim() || null,
      defaultDiscountType: meta.defaultDiscountType,
      defaultDiscountValue: meta.defaultDiscountValue,
      offerEnabled: meta.offerEnabled,
      offerPriceMinor: meta.offerPriceMinor,
      offerStartDate: meta.offerStartDate,
      offerEndDate: meta.offerEndDate,
      tracksExpiry,
      tracksSerial,
      conversionUnitId: firstExtra?.unitId ?? null,
      conversionFactorQty: firstExtra?.conversionToBaseMilli ?? null,
      usualSupplierId: meta.usualSupplierId,
      minOrderQty: meta.minOrderQty,
      warrantyMonths,
      supplierWarrantyMonths: meta.supplierWarrantyMonths,
      unitProfiles,
    };

    setSaving(true);
    setError(null);
    try {
      if (editProductId) {
        const updatePayload: ServerRichProductUpdateInput = {
          ...sharedPayload,
          ...(omitCostOnEdit ? {} : { purchasePriceMinor }),
          version,
        };
        await updateRichProduct(accessTokenRef.current, editProductId, updatePayload);
        toast.success(text(`Updated "${trimmedName}".`, `"${trimmedName}" হালনাগাদ হয়েছে।`));
      } else {
        const createPayload = { ...sharedPayload, purchasePriceMinor };
        const sig = JSON.stringify(createPayload);
        if (createOpRef.current.sig !== null && createOpRef.current.sig !== sig) {
          createOpRef.current = { sig, id: generateClientUlid() };
        } else {
          createOpRef.current.sig = sig;
        }
        await createRichProduct(accessTokenRef.current, createOpRef.current.id, createPayload);
        toast.success(text(`Created "${trimmedName}".`, `"${trimmedName}" তৈরি হয়েছে।`));
      }
      onOpenChange(false);
      await onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : text('Could not save product.', 'পণ্য সংরক্ষণ করা যায়নি।'));
    } finally {
      setSaving(false);
    }
  };

  const unitOptions = catalog.units.map((u) => ({
    value: u.id,
    label: u.symbol ? `${u.name} (${u.symbol})` : u.name,
  }));
  const brandOptions = [
    { value: '', label: text('No brand', 'ব্র্যান্ড নেই') },
    ...catalog.brands.map((b) => ({ value: b.id, label: b.name })),
  ];
  const categoryOptions = [
    { value: '', label: text('Uncategorized', 'ক্যাটাগরি নেই') },
    ...catalog.categories.map((c) => ({ value: c.id, label: c.name })),
  ];

  const isBusy = saving || imageBusy;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {editProductId ? text('Edit Product', 'পণ্য সম্পাদনা') : text('Add Product', 'নতুন পণ্য যোগ করুন')}
          </DialogTitle>
          <DialogDescription>
            {text(
              'Supports bilingual names, multilevel units with independent per-unit pricing, and private product thumbnails.',
              'দ্বিভাষিক নাম, মাল্টি-ইউনিট স্বাধীন মূল্য এবং প্রাইভেট ছবিসহ সংরক্ষিত হবে।',
            )}
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <p role="status" className="py-8 text-center text-sm text-ink-500">
            {text('Loading product…', 'পণ্যের তথ্য লোড হচ্ছে…')}
          </p>
        ) : loadFailed ? (
          <div className="space-y-4 py-4" data-connected-product-load-error="">
            <p role="alert" className="rounded-md border border-danger-200 bg-danger-50 px-3 py-2.5 text-xs text-danger-700">
              {error ?? text('Could not load product details.', 'পণ্যের তথ্য লোড হয়নি।')}
            </p>
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                {text('Close', 'বন্ধ করুন')}
              </Button>
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                onClick={() => setLoadRetryTick((t) => t + 1)}
              >
                <RotateCcw className="size-3.5" aria-hidden="true" />
                {text('Retry', 'আবার চেষ্টা করুন')}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4" data-connected-product-form="">
            {editProductId && !canViewCost && (
              <p className="rounded-md border border-border bg-ink-50 px-3 py-2 text-xs text-ink-600">
                {text(
                  'Purchase cost fields are hidden (inventory.cost.view required). Existing purchase costs remain unchanged when you save.',
                  'ক্রয়মূল্য দেখার অনুমতি (inventory.cost.view) নেই। সংরক্ষণের সময় আগের ক্রয়মূল্য অপরিবর্তিত থাকবে।',
                )}
              </p>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="prod-name" className="text-xs font-medium text-ink-700">
                  {text('Product name *', 'পণ্যের নাম *')}
                </label>
                <Input id="prod-name" value={name} onChange={(e) => setName(e.target.value)} required />
              </div>
              <div className="space-y-1">
                <label htmlFor="prod-name-bn" className="text-xs font-medium text-ink-700">
                  {text('Bangla name', 'বাংলা নাম')}
                </label>
                <Input id="prod-name-bn" value={nameBn} onChange={(e) => setNameBn(e.target.value)} />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label htmlFor="prod-sku" className="text-xs font-medium text-ink-700">
                  {text('SKU', 'এসকেইউ')}
                </label>
                <Input id="prod-sku" value={sku} onChange={(e) => setSku(e.target.value)} maxLength={60} />
              </div>
              <div className="space-y-1">
                <label htmlFor="prod-barcode" className="text-xs font-medium text-ink-700">
                  {text('Barcode (optional)', 'বারকোড (ঐচ্ছিক)')}
                </label>
                <Input id="prod-barcode" value={barcode} onChange={(e) => setBarcode(e.target.value)} maxLength={60} />
              </div>
            </div>

            {/* Base Unit, Category, Brand with inline Quick Add (preserves parent draft) */}
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="prod-base-unit" className="text-xs font-medium text-ink-700">
                    {text('Base unit *', 'মূল একক *')}
                  </label>
                  {canCreateUnit && (
                    <button
                      type="button"
                      className="rounded px-1.5 py-0.5 text-[11px] font-medium text-teal-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                      onClick={() => {
                        setQuickAddKind('units');
                        setQuickAddName('');
                      }}
                    >
                      + {text('New', 'নতুন')}
                    </button>
                  )}
                </div>
                <AppSelect
                  id="prod-base-unit"
                  label={text('Base unit', 'মূল একক')}
                  value={baseUnitId}
                  options={unitOptions}
                  onChange={handleBaseUnitChange}
                  placeholder={text('Select unit', 'একক বাছুন')}
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="prod-category" className="text-xs font-medium text-ink-700">
                    {text('Category', 'ক্যাটাগরি')}
                  </label>
                  {canCreateCategory && (
                    <button
                      type="button"
                      className="rounded px-1.5 py-0.5 text-[11px] font-medium text-teal-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                      onClick={() => {
                        setQuickAddKind('categories');
                        setQuickAddName('');
                      }}
                    >
                      + {text('New', 'নতুন')}
                    </button>
                  )}
                </div>
                <AppSelect
                  id="prod-category"
                  label={text('Category', 'ক্যাটাগরি')}
                  value={categoryId}
                  options={categoryOptions}
                  onChange={setCategoryId}
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label htmlFor="prod-brand" className="text-xs font-medium text-ink-700">
                    {text('Brand', 'ব্র্যান্ড')}
                  </label>
                  {canCreateBrand && (
                    <button
                      type="button"
                      className="rounded px-1.5 py-0.5 text-[11px] font-medium text-teal-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500"
                      onClick={() => {
                        setQuickAddKind('brands');
                        setQuickAddName('');
                      }}
                    >
                      + {text('New', 'নতুন')}
                    </button>
                  )}
                </div>
                <AppSelect
                  id="prod-brand"
                  label={text('Brand', 'ব্র্যান্ড')}
                  value={brandId}
                  options={brandOptions}
                  onChange={setBrandId}
                />
              </div>
            </div>

            {quickAddKind && (
              <div
                data-quick-add-box={quickAddKind}
                className="flex flex-wrap items-center gap-2 rounded-md border border-teal-200 bg-teal-50/70 p-2.5"
              >
                <Input
                  value={quickAddName}
                  onChange={(e) => setQuickAddName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleQuickAdd();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setQuickAddKind(null);
                    }
                  }}
                  placeholder={text(
                    `New ${QUICK_ADD_SINGULAR[quickAddKind].en} name`,
                    `নতুন ${QUICK_ADD_SINGULAR[quickAddKind].bn}-এর নাম`,
                  )}
                  className="min-w-[180px] flex-1 bg-card"
                />
                <Button type="button" size="sm" disabled={quickAddBusy || !quickAddName.trim()} onClick={handleQuickAdd}>
                  {quickAddBusy ? text('Adding…', 'যোগ হচ্ছে…') : text('Add', 'যোগ করুন')}
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setQuickAddKind(null)}>
                  {text('Cancel', 'বাতিল')}
                </Button>
              </div>
            )}

            {/* Base unit prices & min stock */}
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <label htmlFor="prod-sell" className="text-xs font-medium text-ink-700">
                  {text('Selling price (৳) *', 'বিক্রয়মূল্য (৳) *')}
                </label>
                <Input
                  id="prod-sell"
                  inputMode="decimal"
                  value={sellingText}
                  onChange={(e) => setSellingText(e.target.value)}
                  required
                />
              </div>
              {canViewCost && (
                <div className="space-y-1">
                  <label htmlFor="prod-buy" className="text-xs font-medium text-ink-700">
                    {text('Purchase price (৳)', 'ক্রয়মূল্য (৳)')}
                  </label>
                  <Input
                    id="prod-buy"
                    inputMode="decimal"
                    value={purchaseText}
                    onChange={(e) => setPurchaseText(e.target.value)}
                  />
                </div>
              )}
              <div className="space-y-1">
                <label htmlFor="prod-min-stock" className="text-xs font-medium text-ink-700">
                  {text('Low-stock alert qty', 'সতর্কতা স্টক')}
                </label>
                <Input
                  id="prod-min-stock"
                  inputMode="decimal"
                  value={minStockText}
                  onChange={(e) => setMinStockText(e.target.value)}
                />
              </div>
            </div>

            {/* D03 Multilevel Units & Independent Pricing */}
            <div className="space-y-2 rounded-lg border border-border bg-ink-50/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-semibold text-ink">
                    {text('Additional Unit Levels (Independent Pricing)', 'অতিরিক্ত একক ও স্বাধীন মূল্য')}
                  </p>
                  <p className="text-[11px] text-ink-500">
                    {text(
                      'Optional: define Box/Pack/Carton conversions with their own selling & purchase prices.',
                      'ঐচ্ছিক: বক্স/প্যাক/কার্টনের রূপান্তর ও আলাদা মূল্য নির্ধারণ করুন।',
                    )}
                  </p>
                </div>
                {catalog.units.length > 1 && extraUnits.length < 4 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="gap-1.5"
                    onClick={() => {
                      const nextUnit = catalog.units.find(
                        (u) => u.id !== baseUnitId && !extraUnits.some((eu) => eu.unitId === u.id),
                      );
                      setExtraUnits((prev) => [
                        ...prev,
                        {
                          unitId: nextUnit?.id ?? '',
                          factorText: '12',
                          sellingText: sellingText || '0',
                          purchaseText: purchaseText || '0',
                          barcode: '',
                          isDefaultSale: false,
                          isDefaultPurchase: prev.length === 0,
                        },
                      ]);
                    }}
                  >
                    <Plus className="size-3.5" aria-hidden="true" />
                    {text('Add unit level', 'একক যোগ করুন')}
                  </Button>
                )}
              </div>

              {extraUnits.map((eu, index) => {
                const otherSelected = new Set(
                  extraUnits.filter((_, i) => i !== index).map((row) => row.unitId).filter(Boolean),
                );
                const rowUnitOptions = unitOptions.filter(
                  (o) => o.value !== baseUnitId && !otherSelected.has(o.value),
                );
                return (
                  <div
                    key={index}
                    data-unit-profile-row={index + 1}
                    className="grid gap-2 rounded-md border border-border bg-card p-2.5 sm:grid-cols-12"
                  >
                    <div className="sm:col-span-3">
                      <label htmlFor={`unit-select-${index}`} className="text-[11px] text-ink-500">
                        {text('Unit', 'একক')}
                      </label>
                      <AppSelect
                        id={`unit-select-${index}`}
                        label={text(`Unit level ${index + 2}`, `ইউনিট ${index + 2}`)}
                        value={eu.unitId}
                        options={rowUnitOptions}
                        onChange={(val) =>
                          setExtraUnits((prev) => prev.map((r, i) => (i === index ? { ...r, unitId: val } : r)))
                        }
                        placeholder={text('Pick unit', 'একক বাছুন')}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label htmlFor={`unit-factor-${index}`} className="text-[11px] text-ink-500">
                        {text('= Base qty', '= মূল সংখ্যা')}
                      </label>
                      <Input
                        id={`unit-factor-${index}`}
                        inputMode="decimal"
                        value={eu.factorText}
                        onChange={(e) =>
                          setExtraUnits((prev) => prev.map((r, i) => (i === index ? { ...r, factorText: e.target.value } : r)))
                        }
                      />
                    </div>
                    <div className={canViewCost ? 'sm:col-span-3' : 'sm:col-span-6'}>
                      <label htmlFor={`unit-sell-${index}`} className="text-[11px] text-ink-500">
                        {text('Sell price (৳)', 'বিক্রয়মূল্য (৳)')}
                      </label>
                      <Input
                        id={`unit-sell-${index}`}
                        inputMode="decimal"
                        value={eu.sellingText}
                        onChange={(e) =>
                          setExtraUnits((prev) => prev.map((r, i) => (i === index ? { ...r, sellingText: e.target.value } : r)))
                        }
                      />
                    </div>
                    {canViewCost && (
                      <div className="sm:col-span-3">
                        <label htmlFor={`unit-buy-${index}`} className="text-[11px] text-ink-500">
                          {text('Buy price (৳)', 'ক্রয়মূল্য (৳)')}
                        </label>
                        <Input
                          id={`unit-buy-${index}`}
                          inputMode="decimal"
                          value={eu.purchaseText}
                          onChange={(e) =>
                            setExtraUnits((prev) =>
                              prev.map((r, i) => (i === index ? { ...r, purchaseText: e.target.value } : r)),
                            )
                          }
                        />
                      </div>
                    )}
                    <div className="flex items-end justify-end sm:col-span-1">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label={text('Remove unit level', 'একক সরান')}
                        onClick={() => setExtraUnits((prev) => prev.filter((_, i) => i !== index))}
                      >
                        <Trash2 className="size-4 text-danger-600" aria-hidden="true" />
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Tracking & Warranty */}
            <div className="grid gap-3 sm:grid-cols-3">
              <label className="flex items-center gap-2 text-xs text-ink-700">
                <input
                  type="checkbox"
                  checked={tracksExpiry}
                  onChange={(e) => setTracksExpiry(e.target.checked)}
                  className="size-4 rounded border-border accent-teal-600"
                />
                {text('Track expiry dates', 'মেয়াদ ট্র্যাক করুন')}
              </label>
              <label className="flex items-center gap-2 text-xs text-ink-700">
                <input
                  type="checkbox"
                  checked={tracksSerial}
                  onChange={(e) => setTracksSerial(e.target.checked)}
                  className="size-4 rounded border-border accent-teal-600"
                />
                {text('Track serial / IMEI', 'সিরিয়াল / IMEI')}
              </label>
              <div className="space-y-1">
                <label htmlFor="prod-warranty" className="text-xs font-medium text-ink-700">
                  {text('Warranty (months)', 'ওয়ারেন্টি (মাস)')}
                </label>
                <Input
                  id="prod-warranty"
                  inputMode="numeric"
                  value={warrantyText}
                  onChange={(e) => setWarrantyText(e.target.value)}
                  placeholder="0"
                />
              </div>
            </div>

            {/* Private R2 Product Image (edit mode) */}
            {editProductId && (
              <div
                data-connected-product-image-box=""
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-ink-50/50 p-3"
              >
                <div className="flex items-center gap-3">
                  {imagePreviewUrl ? (
                    <img
                      src={imagePreviewUrl}
                      alt={name || 'Product thumbnail'}
                      data-connected-product-image-preview=""
                      className="size-14 rounded-md border border-border object-cover"
                    />
                  ) : (
                    <div className="flex size-14 items-center justify-center rounded-md border border-dashed border-border bg-card text-ink-400">
                      <ImagePlus className="size-5" aria-hidden="true" />
                    </div>
                  )}
                  <div>
                    <p className="text-xs font-semibold text-ink">{text('Private Product Thumbnail', 'পণ্যের ছবি')}</p>
                    <p className="text-[11px] text-ink-500">
                      {text('PNG, JPEG, or WebP · Max 144 KB · Stored privately in R2', 'PNG, JPEG বা WebP · সর্বোচ্চ ১৪৪ কেবি')}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <label
                    className={
                      'inline-flex h-9 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-ink focus-within:ring-2 focus-within:ring-teal-500 ' +
                      (isBusy ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-ink-50')
                    }
                  >
                    <ImagePlus className="size-3.5" aria-hidden="true" />
                    <span>{imageBusy ? text('Uploading…', 'আপলোড হচ্ছে…') : text('Upload image', 'ছবি দিন')}</span>
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="sr-only"
                      disabled={isBusy}
                      onChange={handleImageUpload}
                    />
                  </label>
                  {hasImage && (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={isBusy}
                      onClick={handleImageRemove}
                    >
                      {text('Remove', 'মুছুন')}
                    </Button>
                  )}
                </div>
              </div>
            )}

            {error && (
              <p role="alert" className="rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-xs text-danger-700">
                {error}
              </p>
            )}

            <DialogFooter>
              <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)} disabled={isBusy}>
                {text('Cancel', 'বাতিল')}
              </Button>
              <Button type="submit" size="sm" disabled={isBusy}>
                {saving
                  ? text('Saving…', 'সংরক্ষণ হচ্ছে…')
                  : editProductId
                    ? text('Save changes', 'পরিবর্তন সংরক্ষণ')
                    : text('Create product', 'পণ্য তৈরি করুন')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

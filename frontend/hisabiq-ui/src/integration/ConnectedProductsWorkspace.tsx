import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Barcode,
  Boxes,
  MoreHorizontal,
  Package,
  Pencil,
  Plus,
  Power,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Tags,
  Upload,
} from 'lucide-react';
import { toast } from 'sonner';
import { PageHeader } from '../components/PageHeader';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { AppSelect } from '../components/AppSelect';
import { StatusBadge, type StatusTone } from '../components/StatusBadge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/Table';
import { FloatingPanel } from '../components/layout/FloatingPanel';
import { ActionMenuDivider, ActionMenuItem, ActionMenuList } from '../components/layout/ActionMenu';
import { ConnectedInventoryReadPanel } from '../components/products/ConnectedInventoryReadPanel';
import { useUiCopy } from '../i18n/useUiCopy';
import { taka } from '../utils/currency';
import { useSession } from './SessionProvider.tsx';
import { ApiError } from './errors.ts';
import {
  readCatalogMetadataV1,
  type CatalogMetadataV1Envelope,
} from './catalog-metadata-v1.ts';
import {
  generateProductBarcode,
  readProducts,
  setProductStatus,
  type ServerProduct,
  type ServerProductList,
  type ServerProductStatus,
} from './products.ts';
import {
  readInventoryAdjustments,
  readInventoryLots,
  readInventoryOverview,
  type InventoryAdjustmentsEnvelope,
  type InventoryLotPageEnvelope,
  type InventoryOverviewEnvelope,
} from './inventory.ts';
import { projectInventoryPresentation, type ScopedInventoryRead } from './inventory-projection.ts';
import { readProductImageBytes } from './product-rich-import.ts';
import { ConnectedProductFormDialog } from './ConnectedProductFormDialog.tsx';
import { ConnectedProductImportDialog } from './ConnectedProductImportDialog.tsx';
import {
  ConnectedStockAdjustmentDialog,
  type AdjustableProductOption,
} from './ConnectedStockAdjustmentDialog.tsx';
import { ConnectedCatalogSettingsTab } from './ConnectedCatalogSettingsTab.tsx';

type WorkspaceTab = 'products' | 'inventory' | 'catalog';
type InventorySection = 'stock' | 'lots' | 'movements' | 'adjustments';

const EMPTY_CATALOG: CatalogMetadataV1Envelope['data'] = {
  units: [],
  brands: [],
  categories: [],
  features: {
    productOffers: true,
    expiryTracking: true,
    serialTracking: true,
    warranty: true,
    customerGroups: true,
    vendors: true,
  },
};

function stockTone(status: ServerProduct['stockStatus']): StatusTone {
  if (status === 'IN_STOCK') return 'success';
  if (status === 'LOW_STOCK') return 'warning';
  return 'danger';
}

function stockStatusLabel(status: ServerProduct['stockStatus'], text: (en: string, bn: string) => string): string {
  if (status === 'IN_STOCK') return text('In stock', 'স্টকে আছে');
  if (status === 'LOW_STOCK') return text('Low stock', 'কম স্টক');
  if (status === 'NEGATIVE_STOCK') return text('Negative', 'ঋণাত্মক');
  return text('Out of stock', 'স্টক শেষ');
}

function formatQty(milli: number): string {
  return (milli / 1000).toLocaleString('en-IN', { maximumFractionDigits: 3 });
}

function formatMoney(minor: number): string {
  return taka(minor / 100, minor % 100 === 0 ? 0 : 2);
}

function ConnectedProductThumb({
  accessToken,
  principalKey,
  productId,
  name,
  hasImage,
  version,
}: {
  accessToken: string;
  principalKey: string;
  productId: string;
  name: string;
  hasImage: boolean;
  version: number;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const tokenRef = useRef(accessToken);
  tokenRef.current = accessToken;

  // Key on principalKey (not accessToken) so silent 11-min JWT refreshes never revoke & flash thumbnails.
  useEffect(() => {
    if (!hasImage || !principalKey) {
      setUrl(null);
      return;
    }
    const controller = new AbortController();
    let objectUrl: string | null = null;
    void (async () => {
      try {
        const res = await readProductImageBytes(tokenRef.current, productId, controller.signal);
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(new Blob([res.bytes], { type: res.mime }));
        setUrl(objectUrl);
      } catch {
        if (!controller.signal.aborted) setUrl(null);
      }
    })();
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setUrl(null);
    };
  }, [principalKey, productId, hasImage, version]);

  if (url) {
    return (
      <img
        src={url}
        alt={name}
        data-connected-row-thumb={productId}
        className="size-9 shrink-0 rounded-md border border-border object-cover"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-ink-50 text-ink-400"
    >
      <Package className="size-4" />
    </span>
  );
}

export function ConnectedProductsWorkspace() {
  const { snapshot, mode } = useSession();
  const [searchParams, setSearchParams] = useSearchParams();
  const { text, language } = useUiCopy();
  const textRef = useRef(text);
  textRef.current = text;

  const isAuth = mode === 'connected' && snapshot.status === 'authenticated';
  const accessToken = isAuth ? snapshot.accessToken : '';
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;

  const tenantId = isAuth ? snapshot.tenantId : '';
  const userId = isAuth ? snapshot.userId : '';
  const sessionEpoch = snapshot.epoch;
  const permissions = useMemo(() => (isAuth ? snapshot.permissions : []), [isAuth, snapshot]);
  const principalKey = isAuth ? `${tenantId}/${userId}` : '';
  // True 3-part slash-delimited auth-session scope required by ConnectedInventoryReadPanel.
  const expectedScope = tenantId && userId ? `${tenantId}/${userId}/${sessionEpoch}` : '';

  const canViewProducts = permissions.includes('catalog.product.view');
  const canManageProducts = permissions.includes('catalog.product.manage');
  const canViewStock = permissions.includes('inventory.stock.view');
  const canViewCost = permissions.includes('inventory.cost.view');
  const canAdjustStock = permissions.includes('inventory.adjustment.create');
  const canViewCatalog =
    canViewProducts ||
    permissions.includes('catalog.unit.manage') ||
    permissions.includes('catalog.brand.manage') ||
    permissions.includes('catalog.category.manage');

  const viewParam = searchParams.get('view');

  const resolvePermittedTab = useCallback(
    (requested: WorkspaceTab): WorkspaceTab => {
      if (requested === 'products' && canViewProducts) return 'products';
      if (requested === 'inventory' && canViewStock) return 'inventory';
      if (requested === 'catalog' && canViewCatalog) return 'catalog';
      if (canViewProducts) return 'products';
      if (canViewStock) return 'inventory';
      return 'catalog';
    },
    [canViewProducts, canViewStock, canViewCatalog],
  );

  const [tab, setTab] = useState<WorkspaceTab>(() => {
    if (viewParam === 'lots' || viewParam === 'history') return resolvePermittedTab('inventory');
    if (viewParam === 'settings') return resolvePermittedTab('catalog');
    return resolvePermittedTab('products');
  });
  const [inventoryInitialSection, setInventoryInitialSection] = useState<InventorySection | undefined>(() => {
    if (viewParam === 'lots') return 'lots';
    if (viewParam === 'history') return 'movements';
    return undefined;
  });

  const ignoreNextNullViewRef = useRef(false);

  // Sync sidebar sub-route query params (/app/products and ?view=lots|history|settings) into workspace tabs.
  useEffect(() => {
    if (viewParam === 'lots') {
      setTab(resolvePermittedTab('inventory'));
      setInventoryInitialSection('lots');
    } else if (viewParam === 'history') {
      setTab(resolvePermittedTab('inventory'));
      setInventoryInitialSection('movements');
    } else if (viewParam === 'settings') {
      setTab(resolvePermittedTab('catalog'));
      setInventoryInitialSection(undefined);
    } else if (ignoreNextNullViewRef.current) {
      ignoreNextNullViewRef.current = false;
    } else {
      setTab(resolvePermittedTab('products'));
      setInventoryInitialSection(undefined);
    }
  }, [viewParam, resolvePermittedTab]);

  // Keep active tab valid if permissions narrow mid-session.
  useEffect(() => {
    setTab((prev) => resolvePermittedTab(prev));
  }, [resolvePermittedTab]);

  // Catalog state
  const [catalog, setCatalog] = useState<CatalogMetadataV1Envelope['data']>(EMPTY_CATALOG);

  // Products state (scope-tagged at fetch completion time)
  const [searchText, setSearchText] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | ServerProductStatus>('ALL');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [brandFilter, setBrandFilter] = useState('');
  const [scopedProductList, setScopedProductList] = useState<ScopedInventoryRead<ServerProductList> | null>(null);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  // Inventory state (scope-tagged at fetch completion time)
  const [scopedInvOverview, setScopedInvOverview] = useState<ScopedInventoryRead<InventoryOverviewEnvelope> | null>(null);
  const [scopedInvLots, setScopedInvLots] = useState<ScopedInventoryRead<InventoryLotPageEnvelope> | null>(null);
  const [scopedInvAdjustments, setScopedInvAdjustments] =
    useState<ScopedInventoryRead<InventoryAdjustmentsEnvelope> | null>(null);
  const [invState, setInvState] = useState<'ready' | 'loading' | 'permission-denied' | 'error'>('loading');

  // Dialog states
  const [formOpen, setFormOpen] = useState(false);
  const [editProductId, setEditProductId] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [adjustProductId, setAdjustProductId] = useState<string | null>(null);

  const mountedScopeRef = useRef(expectedScope);
  mountedScopeRef.current = expectedScope;
  const productsReqGenRef = useRef(0);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const refreshAbortRef = useRef<AbortController | null>(null);

  // Debounce search text (200ms) so typing does not fire a Worker/DO query on every keystroke.
  useEffect(() => {
    const trimmed = searchText.trim();
    if (trimmed === '') {
      setDebouncedSearch('');
      return;
    }
    const timer = setTimeout(() => setDebouncedSearch(trimmed), 200);
    return () => clearTimeout(timer);
  }, [searchText]);

  // Reset all state immediately on tenant/user/session-epoch change.
  useEffect(() => {
    loadMoreAbortRef.current?.abort();
    refreshAbortRef.current?.abort();
    productsReqGenRef.current += 1;
    setCatalog(EMPTY_CATALOG);
    setScopedProductList(null);
    setScopedInvOverview(null);
    setScopedInvLots(null);
    setScopedInvAdjustments(null);
    setProductsError(null);
    setSearchText('');
    setDebouncedSearch('');
    setStatusFilter('ALL');
    setCategoryFilter('');
    setBrandFilter('');
    setFormOpen(false);
    setImportOpen(false);
    setAdjustOpen(false);
  }, [expectedScope]);

  // Clear hidden resource data immediately if permissions narrow mid-session.
  useEffect(() => {
    if (!canViewProducts) setScopedProductList(null);
    if (!canViewStock) {
      setScopedInvOverview(null);
      setScopedInvLots(null);
      setScopedInvAdjustments(null);
      setInvState('permission-denied');
    }
  }, [canViewProducts, canViewStock]);

  const loadCatalog = useCallback(
    async (signal?: AbortSignal): Promise<CatalogMetadataV1Envelope['data'] | null> => {
      const token = accessTokenRef.current;
      const fetchScope = mountedScopeRef.current;
      if (!token || !fetchScope || !canViewCatalog) return null;
      try {
        const res = await readCatalogMetadataV1(token, signal);
        if (!signal?.aborted && mountedScopeRef.current === fetchScope) {
          setCatalog(res.data);
        }
        return res.data;
      } catch {
        return null;
      }
    },
    [canViewCatalog],
  );

  const loadProducts = useCallback(
    async (signal?: AbortSignal) => {
      const token = accessTokenRef.current;
      const fetchScope = mountedScopeRef.current;
      if (!token || !fetchScope || !canViewProducts) return;
      loadMoreAbortRef.current?.abort();
      setLoadingMore(false);
      const reqGen = ++productsReqGenRef.current;
      setProductsLoading(true);
      setProductsError(null);
      try {
        const res = await readProducts(
          token,
          {
            ...(debouncedSearch ? { search: debouncedSearch } : {}),
            ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
            ...(categoryFilter ? { categoryId: categoryFilter } : {}),
            ...(brandFilter ? { brandId: brandFilter } : {}),
            limit: 50,
          },
          signal,
        );
        if (!signal?.aborted && mountedScopeRef.current === fetchScope && productsReqGenRef.current === reqGen) {
          setScopedProductList({ scope: fetchScope, value: res });
        }
      } catch (err) {
        if (!signal?.aborted && mountedScopeRef.current === fetchScope && productsReqGenRef.current === reqGen) {
          setProductsError(
            err instanceof ApiError ? err.message : textRef.current('Could not load products.', 'পণ্য লোড করা যায়নি।'),
          );
        }
      } finally {
        if (!signal?.aborted && mountedScopeRef.current === fetchScope && productsReqGenRef.current === reqGen) {
          setProductsLoading(false);
        }
      }
    },
    [canViewProducts, debouncedSearch, statusFilter, categoryFilter, brandFilter],
  );

  const loadMoreProducts = async () => {
    const token = accessTokenRef.current;
    const fetchScope = mountedScopeRef.current;
    const currentList = scopedProductList?.scope === fetchScope ? scopedProductList.value : null;
    if (loadingMore || !token || !fetchScope || !currentList?.page.hasMore || !currentList.page.nextCursor) return;

    loadMoreAbortRef.current?.abort();
    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    const reqGen = productsReqGenRef.current;
    setLoadingMore(true);
    try {
      const next = await readProducts(
        token,
        {
          ...(debouncedSearch ? { search: debouncedSearch } : {}),
          ...(statusFilter !== 'ALL' ? { status: statusFilter } : {}),
          ...(categoryFilter ? { categoryId: categoryFilter } : {}),
          ...(brandFilter ? { brandId: brandFilter } : {}),
          cursor: currentList.page.nextCursor,
          limit: 50,
        },
        controller.signal,
      );
      if (controller.signal.aborted || mountedScopeRef.current !== fetchScope || productsReqGenRef.current !== reqGen) {
        return;
      }
      setScopedProductList((prev) => {
        if (!prev || prev.scope !== fetchScope) return { scope: fetchScope, value: next };
        const existingIds = new Set(prev.value.data.map((p) => p.id));
        const merged = [...prev.value.data, ...next.data.filter((p) => !existingIds.has(p.id))];
        return {
          scope: fetchScope,
          value: { data: merged, page: next.page, summary: next.summary },
        };
      });
    } catch (err) {
      if (!controller.signal.aborted && mountedScopeRef.current === fetchScope) {
        toast.error(
          err instanceof ApiError ? err.message : textRef.current('Could not load more products.', 'আরও পণ্য লোড হয়নি।'),
        );
      }
    } finally {
      if (loadMoreAbortRef.current === controller) {
        loadMoreAbortRef.current = null;
        setLoadingMore(false);
      }
    }
  };

  const loadInventory = useCallback(
    async (signal?: AbortSignal) => {
      const token = accessTokenRef.current;
      const fetchScope = mountedScopeRef.current;
      if (!token || !fetchScope) return;
      if (!canViewStock) {
        setInvState('permission-denied');
        return;
      }
      setInvState('loading');
      try {
        const [ov, lt, adj] = await Promise.all([
          readInventoryOverview(token, { limit: 200 }, signal),
          readInventoryLots(token, { limit: 100 }, signal),
          readInventoryAdjustments(token, { limit: 200 }, signal),
        ]);
        if (!signal?.aborted && mountedScopeRef.current === fetchScope) {
          setScopedInvOverview({ scope: fetchScope, value: ov });
          setScopedInvLots({ scope: fetchScope, value: lt });
          setScopedInvAdjustments({ scope: fetchScope, value: adj });
          setInvState('ready');
        }
      } catch (err) {
        if (!signal?.aborted && mountedScopeRef.current === fetchScope) {
          if (err instanceof ApiError && err.status === 403) setInvState('permission-denied');
          else setInvState('error');
        }
      }
    },
    [canViewStock],
  );

  const refreshAll = useCallback(async () => {
    refreshAbortRef.current?.abort();
    const controller = new AbortController();
    refreshAbortRef.current = controller;
    await Promise.all([
      loadCatalog(controller.signal),
      loadProducts(controller.signal),
      loadInventory(controller.signal),
    ]);
  }, [loadCatalog, loadProducts, loadInventory]);

  useEffect(() => {
    if (!expectedScope) return;
    const controller = new AbortController();
    void loadCatalog(controller.signal);
    return () => controller.abort();
  }, [expectedScope, loadCatalog]);

  useEffect(() => {
    if (!expectedScope) return;
    const controller = new AbortController();
    void loadProducts(controller.signal);
    return () => controller.abort();
  }, [expectedScope, loadProducts]);

  useEffect(() => {
    if (!expectedScope) return;
    const controller = new AbortController();
    void loadInventory(controller.signal);
    return () => controller.abort();
  }, [expectedScope, loadInventory]);

  useEffect(() => {
    return () => {
      loadMoreAbortRef.current?.abort();
      refreshAbortRef.current?.abort();
    };
  }, []);

  const productList = scopedProductList?.scope === expectedScope ? scopedProductList.value : null;

  const inventoryPresentation = useMemo(() => {
    if (!expectedScope || invState !== 'ready' || !scopedInvOverview || !scopedInvLots || !scopedInvAdjustments) {
      return null;
    }
    try {
      return projectInventoryPresentation({
        scope: expectedScope,
        inventory: scopedInvOverview,
        lots: scopedInvLots,
        adjustments: scopedInvAdjustments,
        ...(scopedProductList && scopedProductList.scope === expectedScope ? { products: scopedProductList } : {}),
      });
    } catch {
      return null;
    }
  }, [expectedScope, invState, scopedInvOverview, scopedInvLots, scopedInvAdjustments, scopedProductList]);

  // Combine unfiltered stock overview + current products page so stock-only adjusters (without catalog.product.view)
  // AND owners with active Products filters or >50 products can adjust any product reliably.
  const adjustableProducts = useMemo<AdjustableProductOption[]>(() => {
    const byId = new Map<string, AdjustableProductOption>();
    if (scopedInvOverview?.scope === expectedScope) {
      for (const row of scopedInvOverview.value.data.stock) {
        if (!byId.has(row.productId)) {
          byId.set(row.productId, {
            id: row.productId,
            name: row.productName,
            sku: null,
            baseUnitName: row.baseUnitName,
            stockQty: row.qtyOnHand,
          });
        }
      }
    }
    if (productList) {
      for (const p of productList.data) {
        byId.set(p.id, {
          id: p.id,
          name: p.name,
          sku: p.sku,
          baseUnitName: p.baseUnitName,
          stockQty: p.stockQty,
        });
      }
    }
    return Array.from(byId.values()).sort((a, b) => a.name.localeCompare(b.name));
  }, [scopedInvOverview, expectedScope, productList]);

  if (!isAuth) return null;

  if (!canViewProducts && !canViewStock && !canViewCatalog) {
    return (
      <section role="alert" className="mx-auto max-w-xl rounded-xl border border-border bg-card p-6 text-center shadow-card">
        <p className="text-sm font-medium text-ink">
          {text('You do not have permission to view Products or Inventory.', 'পণ্য বা স্টক দেখার অনুমতি আপনার নেই।')}
        </p>
      </section>
    );
  }

  const handleToggleStatus = async (product: ServerProduct) => {
    const nextStatus: ServerProductStatus = product.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    try {
      await setProductStatus(accessTokenRef.current, product.id, nextStatus);
      toast.success(
        nextStatus === 'ACTIVE'
          ? text(`"${product.name}" activated.`, `"${product.name}" সক্রিয় হয়েছে।`)
          : text(`"${product.name}" deactivated.`, `"${product.name}" নিষ্ক্রিয় হয়েছে।`),
      );
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : text('Status update failed.', 'অবস্থা পরিবর্তন হয়নি।'));
    }
  };

  const handleGenerateBarcode = async (product: ServerProduct) => {
    try {
      const res = await generateProductBarcode(accessTokenRef.current, product.id);
      toast.success(
        text(`Generated barcode ${res.data.barcode}.`, `বারকোড তৈরি হয়েছে: ${res.data.barcode}`),
      );
      await refreshAll();
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : text('Could not generate barcode.', 'বারকোড তৈরি হয়নি।'));
    }
  };

  const switchTab = (nextTab: WorkspaceTab) => {
    setTab(nextTab);
    if (viewParam) {
      ignoreNextNullViewRef.current = true;
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('view');
      setSearchParams(nextParams, { replace: true });
    }
  };

  const summary = productList?.summary;
  const products = productList?.data ?? [];
  const tableColSpan = 6 + (canViewCost ? 2 : 0) + (canManageProducts || canAdjustStock ? 1 : 0);

  return (
    <section
      data-connected-products-workspace=""
      aria-label={text('Products and inventory', 'পণ্য ও স্টক')}
      className="mx-auto min-w-0 max-w-[1360px] space-y-4"
    >
      <PageHeader
        title={text('Products & Inventory', 'পণ্য ও স্টক')}
        description={text(
          'Live Cloudflare database · Multilevel units, FIFO lots, and audited stock journals',
          'লাইভ ক্লাউডফ্লেয়ার ডেটাবেস · মাল্টি-ইউনিট, FIFO লট ও অডিটকৃত স্টক',
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="gap-1.5"
              onClick={() => void refreshAll()}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              {text('Refresh', 'রিফ্রেশ')}
            </Button>
            {canAdjustStock && adjustableProducts.length > 0 && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => {
                  setAdjustProductId(adjustableProducts[0]?.id ?? null);
                  setAdjustOpen(true);
                }}
              >
                <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                {text('Adjust stock', 'স্টক সংশোধন')}
              </Button>
            )}
            {canManageProducts && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="gap-1.5"
                onClick={() => setImportOpen(true)}
              >
                <Upload className="size-3.5" aria-hidden="true" />
                {text('Import CSV', 'CSV ইমপোর্ট')}
              </Button>
            )}
            {canManageProducts && (
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                onClick={() => {
                  setEditProductId(null);
                  setFormOpen(true);
                }}
              >
                <Plus className="size-3.5" aria-hidden="true" />
                {text('Add product', 'নতুন পণ্য')}
              </Button>
            )}
          </div>
        }
      />

      {/* Workspace tabs */}
      <div
        role="tablist"
        aria-label={text('Products workspace sections', 'পণ্য ও স্টক বিভাগ')}
        className="flex flex-wrap gap-1 border-b border-border"
      >
        {canViewProducts && (
          <Button
            type="button"
            role="tab"
            variant="ghost"
            size="sm"
            aria-selected={tab === 'products'}
            onClick={() => switchTab('products')}
            className={
              'gap-1.5 rounded-none border-b-2 px-3 text-[13px] ' +
              (tab === 'products' ? 'border-teal-600 text-teal-700' : 'border-transparent text-ink-600')
            }
          >
            <Package className="size-3.5" aria-hidden="true" />
            {text('Products', 'পণ্য তালিকা')}
            {summary ? ` (${summary.total})` : ''}
          </Button>
        )}
        {canViewStock && (
          <Button
            type="button"
            role="tab"
            variant="ghost"
            size="sm"
            aria-selected={tab === 'inventory'}
            onClick={() => switchTab('inventory')}
            className={
              'gap-1.5 rounded-none border-b-2 px-3 text-[13px] ' +
              (tab === 'inventory' ? 'border-teal-600 text-teal-700' : 'border-transparent text-ink-600')
            }
          >
            <Boxes className="size-3.5" aria-hidden="true" />
            {text('Inventory & Lots', 'স্টক ও লট')}
          </Button>
        )}
        {canViewCatalog && (
          <Button
            type="button"
            role="tab"
            variant="ghost"
            size="sm"
            aria-selected={tab === 'catalog'}
            onClick={() => switchTab('catalog')}
            className={
              'gap-1.5 rounded-none border-b-2 px-3 text-[13px] ' +
              (tab === 'catalog' ? 'border-teal-600 text-teal-700' : 'border-transparent text-ink-600')
            }
          >
            <Tags className="size-3.5" aria-hidden="true" />
            {text('Catalog Settings', 'ক্যাটালগ সেটিংস')}
          </Button>
        )}
      </div>

      {/* Tab 1: Connected Products */}
      {tab === 'products' && canViewProducts && (
        <div className="space-y-4">
          {/* Summary KPI strip */}
          {summary && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div className="rounded-lg border border-border bg-card p-3">
                <p className="text-xs text-ink-500">{text('Total products', 'মোট পণ্য')}</p>
                <p className="mt-0.5 text-lg font-semibold text-ink">{summary.total}</p>
              </div>
              <div className="rounded-lg border border-border bg-card p-3">
                <p className="text-xs text-ink-500">{text('Active', 'সক্রিয়')}</p>
                <p className="mt-0.5 text-lg font-semibold text-teal-700">{summary.active}</p>
              </div>
              <div className="rounded-lg border border-border bg-card p-3">
                <p className="text-xs text-ink-500">{text('Inactive', 'নিষ্ক্রিয়')}</p>
                <p className="mt-0.5 text-lg font-semibold text-ink-600">{summary.inactive}</p>
              </div>
              <div className="rounded-lg border border-border bg-card p-3">
                <p className="text-xs text-ink-500">{text('Without barcode', 'বারকোড ছাড়া')}</p>
                <p className="mt-0.5 text-lg font-semibold text-warning-700">{summary.withoutBarcode}</p>
              </div>
            </div>
          )}

          {/* Filter bar */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-card p-3">
            <div className="relative min-w-[200px] flex-1">
              <Search
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-400"
                aria-hidden="true"
              />
              <Input
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                maxLength={120}
                placeholder={text('Search name, SKU, barcode…', 'নাম, SKU বা বারকোড খুঁজুন…')}
                aria-label={text('Search products', 'পণ্য খুঁজুন')}
                className="pl-8"
              />
            </div>
            <div className="w-36">
              <AppSelect
                label={text('Status filter', 'অবস্থা ফিল্টার')}
                value={statusFilter}
                options={[
                  { value: 'ALL', label: text('All status', 'সব অবস্থা') },
                  { value: 'ACTIVE', label: text('Active', 'সক্রিয়') },
                  { value: 'INACTIVE', label: text('Inactive', 'নিষ্ক্রিয়') },
                ]}
                onChange={(val) => setStatusFilter(val as 'ALL' | ServerProductStatus)}
              />
            </div>
            <div className="w-40">
              <AppSelect
                label={text('Category filter', 'ক্যাটাগরি ফিল্টার')}
                value={categoryFilter}
                options={[
                  { value: '', label: text('All categories', 'সব ক্যাটাগরি') },
                  ...catalog.categories.map((c) => ({ value: c.id, label: c.name })),
                ]}
                onChange={setCategoryFilter}
              />
            </div>
            <div className="w-40">
              <AppSelect
                label={text('Brand filter', 'ব্র্যান্ড ফিল্টার')}
                value={brandFilter}
                options={[
                  { value: '', label: text('All brands', 'সব ব্র্যান্ড') },
                  ...catalog.brands.map((b) => ({ value: b.id, label: b.name })),
                ]}
                onChange={setBrandFilter}
              />
            </div>
          </div>

          {productsError && (
            <p role="alert" className="rounded-md border border-danger-200 bg-danger-50 px-3 py-2 text-xs text-danger-700">
              {productsError}
            </p>
          )}

          <div className="overflow-x-auto rounded-lg border border-border bg-card">
            <Table scrollRegionLabel={text('Products', 'পণ্য তালিকা')}>
              <TableHeader>
                <TableRow>
                  <TableHead className="h-9 text-xs">{text('Product', 'পণ্য')}</TableHead>
                  <TableHead className="h-9 text-xs">{text('Category / Brand', 'ক্যাটাগরি / ব্র্যান্ড')}</TableHead>
                  <TableHead className="h-9 text-xs">{text('Unit', 'একক')}</TableHead>
                  <TableHead className="h-9 text-right text-xs">{text('Stock', 'স্টক')}</TableHead>
                  {canViewCost && (
                    <TableHead className="h-9 text-right text-xs">{text('Stock value', 'স্টক মূল্য')}</TableHead>
                  )}
                  {canViewCost && (
                    <TableHead className="h-9 text-right text-xs">{text('Purchase', 'ক্রয়মূল্য')}</TableHead>
                  )}
                  <TableHead className="h-9 text-right text-xs">{text('Selling', 'বিক্রয়মূল্য')}</TableHead>
                  <TableHead className="h-9 text-xs">{text('Status', 'অবস্থা')}</TableHead>
                  {(canManageProducts || canAdjustStock) && (
                    <TableHead className="h-9 text-right text-xs">{text('Actions', 'কাজ')}</TableHead>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {productsLoading && products.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={tableColSpan} className="py-10 text-center text-[13px] text-ink-500">
                      {text('Loading live products…', 'পণ্য লোড হচ্ছে…')}
                    </TableCell>
                  </TableRow>
                ) : products.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={tableColSpan} className="py-10 text-center text-[13px] text-ink-500">
                      {text(
                        'No products in your live database yet. Click "Add product" or "Import CSV" to begin.',
                        'এখনো কোনো পণ্য নেই। শুরু করতে "নতুন পণ্য" বা "CSV ইমপোর্ট" ব্যবহার করুন।',
                      )}
                    </TableCell>
                  </TableRow>
                ) : (
                  products.map((product) => (
                    <TableRow key={product.id} data-product-row={product.id} className="text-[13px]">
                      <TableCell className="py-2">
                        <div className="flex items-center gap-2.5">
                          <ConnectedProductThumb
                            accessToken={accessToken}
                            principalKey={principalKey}
                            productId={product.id}
                            name={product.name}
                            hasImage={product.hasImage}
                            version={product.version}
                          />
                          <div className="min-w-0">
                            <span className="block truncate font-medium text-ink">{product.name}</span>
                            <span data-table-helper="" className="block truncate text-[11px] text-ink-500">
                              {[product.sku ? `SKU: ${product.sku}` : null, product.barcode ? `BC: ${product.barcode}` : null]
                                .filter(Boolean)
                                .join(' · ') || text('No SKU/barcode', 'SKU/বারকোড নেই')}
                            </span>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="py-2">
                        <span className="block text-ink-700">{product.categoryName ?? '—'}</span>
                        {product.brandName && (
                          <span data-table-helper="" className="block text-[11px] text-ink-500">
                            {product.brandName}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="py-2">
                        <span className="block text-ink-700">{product.baseUnitName}</span>
                        {product.conversion && (
                          <span data-table-helper="" className="block text-[11px] text-teal-700">
                            1 {product.conversion.unitName} = {formatQty(product.conversion.factorQty)} {product.baseUnitName}
                          </span>
                        )}
                      </TableCell>
                      <TableCell className="py-2 text-right">
                        <span className="block font-medium text-ink">{formatQty(product.stockQty)}</span>
                        <StatusBadge tone={stockTone(product.stockStatus)}>
                          {stockStatusLabel(product.stockStatus, text)}
                        </StatusBadge>
                      </TableCell>
                      {canViewCost && (
                        <TableCell className="py-2 text-right text-ink-700">
                          {typeof product.stockValueMinor === 'number' ? formatMoney(product.stockValueMinor) : '—'}
                        </TableCell>
                      )}
                      {canViewCost && (
                        <TableCell className="py-2 text-right text-ink-700">
                          {typeof product.purchasePriceMinor === 'number' ? formatMoney(product.purchasePriceMinor) : '—'}
                        </TableCell>
                      )}
                      <TableCell className="py-2 text-right font-medium text-ink">
                        {formatMoney(product.sellingPriceMinor)}
                      </TableCell>
                      <TableCell className="py-2">
                        <StatusBadge tone={product.status === 'ACTIVE' ? 'success' : 'neutral'}>
                          {product.status === 'ACTIVE' ? text('Active', 'সক্রিয়') : text('Inactive', 'নিষ্ক্রিয়')}
                        </StatusBadge>
                      </TableCell>
                      {(canManageProducts || canAdjustStock) && (
                        <TableCell className="py-2 text-right">
                          <FloatingPanel
                            label={`${text('Actions for', 'কাজ')} ${product.name}`}
                            width={210}
                            trigger={({ toggle, open }) => (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                onClick={toggle}
                                aria-expanded={open}
                                aria-label={`${text('Actions for', 'কাজ')} ${product.name}`}
                              >
                                <MoreHorizontal className="size-4" aria-hidden="true" />
                              </Button>
                            )}
                          >
                            {(close) => (
                              <ActionMenuList>
                                {canManageProducts && (
                                  <ActionMenuItem
                                    icon={Pencil}
                                    onClick={() => {
                                      close();
                                      setEditProductId(product.id);
                                      setFormOpen(true);
                                    }}
                                  >
                                    {text('Edit product & image', 'সম্পাদনা ও ছবি')}
                                  </ActionMenuItem>
                                )}
                                {canAdjustStock && (
                                  <ActionMenuItem
                                    icon={SlidersHorizontal}
                                    onClick={() => {
                                      close();
                                      setAdjustProductId(product.id);
                                      setAdjustOpen(true);
                                    }}
                                  >
                                    {text('Adjust stock', 'স্টক সংশোধন')}
                                  </ActionMenuItem>
                                )}
                                {canManageProducts && !product.barcode && (
                                  <ActionMenuItem
                                    icon={Barcode}
                                    onClick={() => {
                                      close();
                                      void handleGenerateBarcode(product);
                                    }}
                                  >
                                    {text('Generate barcode', 'বারকোড তৈরি')}
                                  </ActionMenuItem>
                                )}
                                {canManageProducts && (
                                  <>
                                    <ActionMenuDivider />
                                    <ActionMenuItem
                                      icon={Power}
                                      tone={product.status === 'ACTIVE' ? 'destructive' : 'neutral'}
                                      onClick={() => {
                                        close();
                                        void handleToggleStatus(product);
                                      }}
                                    >
                                      {product.status === 'ACTIVE'
                                        ? text('Deactivate product', 'নিষ্ক্রিয় করুন')
                                        : text('Activate product', 'সক্রিয় করুন')}
                                    </ActionMenuItem>
                                  </>
                                )}
                              </ActionMenuList>
                            )}
                          </FloatingPanel>
                        </TableCell>
                      )}
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          {productList?.page.hasMore && (
            <div className="flex justify-center">
              <Button type="button" variant="outline" size="sm" onClick={loadMoreProducts} disabled={loadingMore}>
                {loadingMore ? text('Loading…', 'লোড হচ্ছে…') : text('Load more products', 'আরও পণ্য দেখুন')}
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Inventory & Lots (reuses strict ConnectedInventoryReadPanel) */}
      {tab === 'inventory' && canViewStock && (
        <div className="space-y-4" data-connected-inventory-tab="">
          {canAdjustStock && (
            <div className="flex justify-end">
              <Button
                type="button"
                size="sm"
                className="gap-1.5"
                disabled={adjustableProducts.length === 0}
                onClick={() => {
                  setAdjustProductId(adjustableProducts[0]?.id ?? null);
                  setAdjustOpen(true);
                }}
              >
                <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                {text('New stock adjustment', 'নতুন স্টক সংশোধন')}
              </Button>
            </div>
          )}
          <ConnectedInventoryReadPanel
            presentation={inventoryPresentation}
            expectedScope={expectedScope}
            state={invState}
            language={language}
            initialSection={inventoryInitialSection}
          />
        </div>
      )}

      {/* Tab 3: Catalog Settings (Units, Brands, Categories) */}
      {tab === 'catalog' && canViewCatalog && (
        <ConnectedCatalogSettingsTab
          accessToken={accessToken}
          catalog={catalog}
          permissions={permissions}
          onCatalogChanged={refreshAll}
        />
      )}

      {/* Live Modals */}
      {canManageProducts && (
        <>
          <ConnectedProductFormDialog
            open={formOpen}
            onOpenChange={setFormOpen}
            accessToken={accessToken}
            editProductId={editProductId}
            catalog={catalog}
            permissions={permissions}
            onCatalogRefresh={() => loadCatalog()}
            onSaved={refreshAll}
          />
          <ConnectedProductImportDialog
            open={importOpen}
            onOpenChange={setImportOpen}
            accessToken={accessToken}
            canViewCost={canViewCost}
            canAdjustStock={canAdjustStock}
            onImported={refreshAll}
          />
        </>
      )}

      {canAdjustStock && (
        <ConnectedStockAdjustmentDialog
          open={adjustOpen}
          onOpenChange={setAdjustOpen}
          accessToken={accessToken}
          products={adjustableProducts}
          initialProductId={adjustProductId}
          onSaved={refreshAll}
        />
      )}
    </section>
  );
}

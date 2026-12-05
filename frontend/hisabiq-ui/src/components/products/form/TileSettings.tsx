import { AppSelect } from '../../AppSelect';
import { Input } from '../../Input';
import { FormField } from '../fields/FormField';
import { useFormCopy } from '../../../hooks/useFormCopy';
import {
  formatTileSpecSummary,
  isTileBaseUnit,
  TILE_SIZE_PRESETS,
  type ProductTileSpec,
  type TileCoveragePolicy,
  type TileDimensionUnit,
  type TileFulfillment,
  type TilePricingUnit,
} from '../../../utils/tileMath';
import type { AddProductForm } from './useAddProductForm';

const selectSize = '[&>button]:h-[var(--ctl-h)] [&>button]:text-[length:var(--ctl-fs)]';

export function TileSettings({ form }: { form: AddProductForm }) {
  const { t } = useFormCopy();
  const { draft, set, errors } = form;

  if (!isTileBaseUnit(draft.unit)) {
    return (
      <p className="text-[12px] text-ink-500">
        {t(
          'Tile Square-Feet (Sqft) calculations require Pcs as the base stock unit.',
          'টাইলসের স্কয়ার ফুট (Sqft) হিসাবের জন্য মূল একক হিসেবে Pcs নির্বাচন করুন।',
        )}
      </p>
    );
  }

  if (!draft.tileEnabled) {
    return (
      <p className="text-[12px] text-ink-500">
        {t(
          'Turn on Tile / Sqft mode to enter dimensions (L × W), pieces per box, and Sqft selling price.',
          'দৈর্ঘ্য × প্রস্থ, প্রতি বক্সে পিস এবং স্কয়ার ফুট দর দিতে টাইলস / Sqft চালু করুন।',
        )}
      </p>
    );
  }

  const previewSpec: ProductTileSpec | null =
    draft.tileLength.trim() && draft.tileWidth.trim() && Number(draft.tilePiecesPerBox) > 0
      ? {
          enabled: true,
          length: draft.tileLength.trim(),
          width: draft.tileWidth.trim(),
          dimensionUnit: draft.tileDimensionUnit,
          piecesPerBox: Math.trunc(Number(draft.tilePiecesPerBox)),
          boxUnitName: draft.tileBoxUnitName.trim() || 'Box',
          coveragePolicy: draft.tileCoveragePolicy,
          manufacturerSqftPerBox: draft.tileManufacturerSqftPerBox.trim() || null,
          defaultFulfillment: draft.tileDefaultFulfillment,
          sellingPricingUnit: draft.tileSellingPricingUnit,
          sellingSqftPrice: draft.tileSellingSqftPrice.trim() ? Number(draft.tileSellingSqftPrice) : null,
        }
      : null;
  const summary = previewSpec ? formatTileSpecSummary(previewSpec) : null;

  return (
    <div className="max-w-[720px] space-y-3" data-product-tile-settings>
      <div className="space-y-1.5">
        <p className="text-[12px] font-medium text-ink-700">
          {t('Quick tile size presets', 'প্রচলিত টাইলস সাইজ')}
        </p>
        <div className="flex flex-wrap gap-1.5">
          {TILE_SIZE_PRESETS.map((preset) => {
            const selected =
              draft.tileLength === preset.length &&
              draft.tileWidth === preset.width &&
              draft.tileDimensionUnit === preset.dimensionUnit &&
              draft.tilePiecesPerBox === String(preset.piecesPerBox);
            return (
              <button
                key={preset.label}
                type="button"
                onClick={() => {
                  set('tileLength', preset.length);
                  set('tileWidth', preset.width);
                  set('tileDimensionUnit', preset.dimensionUnit);
                  set('tilePiecesPerBox', String(preset.piecesPerBox));
                }}
                className={`rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                  selected
                    ? 'border-teal-600 bg-teal-50 text-teal-800'
                    : 'border-ink-200 bg-card text-ink-700 hover:border-teal-300 hover:bg-teal-50/40'
                }`}
              >
                {preset.label} · {preset.piecesPerBox} pcs/box
              </button>
            );
          })}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <FormField id="pf-tileLength" en="Length" bn="দৈর্ঘ্য" error={errors.tileLength}>
          <Input
            id="pf-tileLength"
            inputMode="decimal"
            value={draft.tileLength}
            placeholder="24"
            onChange={(event) => set('tileLength', event.target.value.replace(/[^\d.]/g, ''))}
            aria-invalid={errors.tileLength ? true : undefined}
            className={'text-right' + (errors.tileLength ? ' !border-danger' : '')}
          />
        </FormField>
        <FormField id="pf-tileWidth" en="Width" bn="প্রস্থ" error={errors.tileWidth}>
          <Input
            id="pf-tileWidth"
            inputMode="decimal"
            value={draft.tileWidth}
            placeholder="24"
            onChange={(event) => set('tileWidth', event.target.value.replace(/[^\d.]/g, ''))}
            aria-invalid={errors.tileWidth ? true : undefined}
            className={'text-right' + (errors.tileWidth ? ' !border-danger' : '')}
          />
        </FormField>
        <FormField id="pf-tileDimensionUnit" en="Size unit" bn="মাপের একক">
          <AppSelect
            id="pf-tileDimensionUnit"
            label={t('Size unit', 'মাপের একক')}
            value={draft.tileDimensionUnit}
            onChange={(next) => set('tileDimensionUnit', next as TileDimensionUnit)}
            options={[
              { value: 'in', label: t('Inches (in)', 'ইঞ্চি (in)') },
              { value: 'cm', label: t('Centimetres (cm)', 'সেন্টিমিটার (cm)') },
              { value: 'mm', label: t('Millimetres (mm)', 'মিলিমিটার (mm)') },
            ]}
            className={selectSize}
          />
        </FormField>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <FormField id="pf-tilePiecesPerBox" en="Pieces per box" bn="প্রতি বক্সে পিস" error={errors.tilePiecesPerBox}>
          <Input
            id="pf-tilePiecesPerBox"
            inputMode="numeric"
            value={draft.tilePiecesPerBox}
            placeholder="4"
            onChange={(event) => set('tilePiecesPerBox', event.target.value.replace(/[^\d]/g, ''))}
            aria-invalid={errors.tilePiecesPerBox ? true : undefined}
            className={'text-right' + (errors.tilePiecesPerBox ? ' !border-danger' : '')}
          />
        </FormField>
        <FormField id="pf-tileBoxUnitName" en="Pack label" bn="প্যাকের নাম">
          <Input
            id="pf-tileBoxUnitName"
            value={draft.tileBoxUnitName}
            placeholder="Box"
            onChange={(event) => set('tileBoxUnitName', event.target.value)}
          />
        </FormField>
        <FormField id="pf-tileSellingSqftPrice" en="Selling rate / Sqft (৳)" bn="বিক্রয় দর / স্কয়ার ফুট" optional>
          <Input
            id="pf-tileSellingSqftPrice"
            inputMode="decimal"
            value={draft.tileSellingSqftPrice}
            placeholder="85"
            onChange={(event) => set('tileSellingSqftPrice', event.target.value.replace(/[^\d.]/g, ''))}
            className="text-right"
          />
        </FormField>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <FormField id="pf-tileSellingPricingUnit" en="Default billing unit" bn="ডিফল্ট বিলিং একক">
          <AppSelect
            id="pf-tileSellingPricingUnit"
            label={t('Default billing unit', 'ডিফল্ট বিলিং একক')}
            value={draft.tileSellingPricingUnit}
            onChange={(next) => set('tileSellingPricingUnit', next as TilePricingUnit)}
            options={[
              { value: 'Sqft', label: t('Sqft (Square Feet)', 'স্কয়ার ফুট (Sqft)') },
              { value: 'Box', label: t('Box / Carton', 'বক্স / কার্টন') },
              { value: 'Pcs', label: t('Pcs (Per piece)', 'পিস (প্রতি পিস)') },
            ]}
            className={selectSize}
          />
        </FormField>
        <FormField id="pf-tileDefaultFulfillment" en="Default rounding" bn="বক্স / খুচরা নিয়ম">
          <AppSelect
            id="pf-tileDefaultFulfillment"
            label={t('Default rounding', 'বক্স / খুচরা নিয়ম')}
            value={draft.tileDefaultFulfillment}
            onChange={(next) => set('tileDefaultFulfillment', next as TileFulfillment)}
            options={[
              { value: 'loose', label: t('Loose Pcs allowed', 'খুচরা পিস অনুমোদিত') },
              { value: 'box-only', label: t('Full Box only', 'শুধু পূর্ণ বক্স') },
            ]}
            className={selectSize}
          />
        </FormField>
        <FormField id="pf-tileCoveragePolicy" en="Coverage basis" bn="কভারেজ হিসাব">
          <AppSelect
            id="pf-tileCoveragePolicy"
            label={t('Coverage basis', 'কভারেজ হিসাব')}
            value={draft.tileCoveragePolicy}
            onChange={(next) => set('tileCoveragePolicy', next as TileCoveragePolicy)}
            options={[
              { value: 'nominal', label: t('Nominal (L × W)', 'মাপ অনুযায়ী (L × W)') },
              { value: 'manufacturer', label: t('Manufacturer label', 'কারখানার বক্স কভারেজ') },
            ]}
            className={selectSize}
          />
        </FormField>
      </div>

      {draft.tileCoveragePolicy === 'manufacturer' && (
        <FormField
          id="pf-tileManufacturerSqftPerBox"
          en="Manufacturer Sqft per Box"
          bn="বক্সের গায়ে লেখা স্কয়ার ফুট"
          error={errors.tileManufacturerSqftPerBox}
        >
          <Input
            id="pf-tileManufacturerSqftPerBox"
            inputMode="decimal"
            value={draft.tileManufacturerSqftPerBox}
            placeholder="16.668"
            onChange={(event) => set('tileManufacturerSqftPerBox', event.target.value.replace(/[^\d.]/g, ''))}
            aria-invalid={errors.tileManufacturerSqftPerBox ? true : undefined}
            className={'max-w-[220px] text-right' + (errors.tileManufacturerSqftPerBox ? ' !border-danger' : '')}
          />
        </FormField>
      )}

      {summary && (
        <div
          role="status"
          data-tile-spec-summary
          className="rounded-lg border border-teal-200 bg-teal-50/60 px-3 py-2 text-xs font-medium text-teal-900"
        >
          {summary}
        </div>
      )}
    </div>
  );
}

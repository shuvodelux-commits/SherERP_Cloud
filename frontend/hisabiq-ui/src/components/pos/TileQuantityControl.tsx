import { SlidersHorizontal } from 'lucide-react';
import { AnimatedSegmentedSwitch } from '../layout/AnimatedSegmentedSwitch';
import { FloatingPanel } from '../layout/FloatingPanel';
import { NumericInput } from '../NumericInput';
import {
  computeTileLine,
  formatTilePackLabel,
  type ProductTileSpec,
  type TileFulfillment,
  type TileLineRequest,
  type TileLineSnapshot,
} from '../../utils/tileMath';

type Props = {
  spec: ProductTileSpec;
  request: TileLineRequest;
  snapshot?: TileLineSnapshot;
  price: string;
  inlineOptions?: boolean;
  alwaysShowStepper?: boolean;
  wheelOnHover?: boolean;
  onChange: (nextRequest: TileLineRequest, nextSnapshot: TileLineSnapshot | undefined) => void;
};

export function TileQuantityControl({
  spec,
  request,
  snapshot,
  price,
  inlineOptions = false,
  alwaysShowStepper = false,
  wheelOnHover = false,
  onChange,
}: Props) {
  const rateNum = Number(price);
  const safeRate = Number.isFinite(rateNum) && rateNum >= 0 ? rateNum : undefined;

  const emit = (patch: Partial<TileLineRequest>) => {
    const next: TileLineRequest = { ...request, ...patch };
    const computed = computeTileLine(spec, next, safeRate) ?? undefined;
    onChange(next, computed);
  };

  const mode = request.mode;
  const fulfillment: TileFulfillment = request.fulfillment ?? spec.defaultFulfillment ?? 'loose';
  const wastageNum = Number(request.wastagePct || 0);
  const hasCustomOptions = mode === 'area' || wastageNum > 0 || fulfillment === 'box-only';

  const renderPrimaryInput = () =>
    mode === 'area' ? (
      <div
        data-numeric-joined
        className="flex h-9 min-w-0 flex-1 items-stretch overflow-hidden rounded-md border border-input bg-card focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20"
      >
        <NumericInput
          aria-label="Requested Sqft"
          inputMode="decimal"
          min={0}
          stepperCompact
          alwaysShowStepper={alwaysShowStepper}
          wheelOnHover={wheelOnHover}
          value={request.requestedSqft ?? ''}
          placeholder="0"
          onChange={(e) => emit({ requestedSqft: e.target.value.replace(/[^\d.]/g, '') })}
          className="h-full min-w-0 flex-1 bg-transparent px-2 text-right text-sm font-medium tabular-nums text-ink outline-none"
        />
        <span className="flex shrink-0 items-center border-l border-border bg-ink-50/60 px-2 text-[11px] font-medium text-ink-500">
          Sqft{wastageNum > 0 ? ` +${wastageNum}%` : ''}
        </span>
      </div>
    ) : (
      <div
        data-numeric-joined
        className="flex h-9 min-w-0 flex-1 items-stretch overflow-hidden rounded-md border border-input bg-card focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20"
      >
        <NumericInput
          aria-label={`${spec.boxUnitName} quantity`}
          inputMode="numeric"
          min={0}
          stepperCompact
          alwaysShowStepper={alwaysShowStepper}
          wheelOnHover={wheelOnHover}
          value={String(request.boxes ?? 0)}
          onChange={(e) => emit({ boxes: Math.max(0, parseInt(e.target.value.replace(/[^\d]/g, '') || '0', 10)) })}
          className="h-full min-w-0 flex-1 bg-transparent px-1.5 text-right text-sm font-medium tabular-nums text-ink outline-none"
        />
        <span className="flex shrink-0 items-center border-x border-border bg-ink-50/60 px-1.5 text-[11px] font-medium text-ink-500">
          {spec.boxUnitName}
        </span>
        <NumericInput
          aria-label="Extra pieces"
          inputMode="numeric"
          min={0}
          stepperCompact
          alwaysShowStepper={alwaysShowStepper}
          wheelOnHover={wheelOnHover}
          value={String(request.extraPieces ?? 0)}
          onChange={(e) => emit({ extraPieces: Math.max(0, parseInt(e.target.value.replace(/[^\d]/g, '') || '0', 10)) })}
          className="h-full min-w-0 flex-1 bg-transparent px-1.5 text-right text-sm font-medium tabular-nums text-ink outline-none"
        />
        <span className="flex shrink-0 items-center border-l border-border bg-ink-50/60 px-1.5 text-[11px] font-medium text-ink-500">
          Pcs
        </span>
      </div>
    );

  const renderOptionsBody = () => (
    <div className={inlineOptions ? 'space-y-2' : 'space-y-2.5 p-2.5'}>
      <div className="space-y-1">
        <span className="block text-[11px] font-medium text-ink-500">Input mode</span>
        <AnimatedSegmentedSwitch
          label="Tile input mode"
          size="sm"
          fullWidth
          value={mode}
          onChange={(nextMode) => {
            if (nextMode === 'area') {
              emit({
                mode: 'area',
                requestedSqft: request.requestedSqft || snapshot?.displaySqft || '16',
                wastagePct: request.wastagePct ?? '0',
                fulfillment,
              });
            } else {
              emit({
                mode: 'pack',
                boxes: request.boxes ?? snapshot?.boxes ?? 1,
                extraPieces: request.extraPieces ?? snapshot?.extraPieces ?? 0,
              });
            }
          }}
          options={[
            { value: 'pack', label: `${spec.boxUnitName}+Pcs` },
            { value: 'area', label: 'Sqft' },
          ]}
        />
      </div>

      {inlineOptions && renderPrimaryInput()}

      {mode === 'area' && (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-medium text-ink-500">Wastage</span>
            <div className="flex items-center gap-1">
              {(['0', '5', '10'] as const).map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => emit({ wastagePct: pct })}
                  className={
                    'hisabiq-pos-pressable h-8 rounded border px-2 text-[11px] font-medium transition-colors ' +
                    ((request.wastagePct ?? '0') === pct
                      ? 'border-teal-500 bg-teal-50 text-teal-800'
                      : 'border-border bg-card text-ink-600 hover:bg-ink-50')
                  }
                >
                  {pct}%
                </button>
              ))}
              <div className="inline-flex h-8 items-center rounded border border-input bg-card pr-1 text-[11px]">
                <NumericInput
                  aria-label="Wastage percent"
                  inputMode="decimal"
                  min={0}
                  max={100}
                  stepperCompact
                  alwaysShowStepper={alwaysShowStepper}
                  wheelOnHover={wheelOnHover}
                  value={request.wastagePct ?? '0'}
                  onChange={(e) => emit({ wastagePct: e.target.value.replace(/[^\d.]/g, '') })}
                  className="h-full w-14 !rounded-none !border-0 !bg-transparent !shadow-none px-1 text-right text-xs font-medium tabular-nums text-ink outline-none"
                />
                <span className="text-ink-400">%</span>
              </div>
            </div>
          </div>

          <div className="space-y-1">
            <span className="block text-[11px] font-medium text-ink-500">Rounding</span>
            <AnimatedSegmentedSwitch
              label="Tile fulfillment rounding"
              size="xs"
              fullWidth
              value={fulfillment}
              onChange={(next) => emit({ fulfillment: next })}
              options={[
                { value: 'loose', label: 'Loose Pcs' },
                { value: 'box-only', label: `${spec.boxUnitName} only` },
              ]}
            />
          </div>
        </>
      )}

      {snapshot && (
        <div
          data-tile-qty-summary
          className="rounded-md border border-border bg-ink-50/60 px-2 py-1.5 text-[11px] text-ink-600"
        >
          <span className="font-medium text-ink">
            {formatTilePackLabel(snapshot.boxes, snapshot.extraPieces, snapshot.boxUnitName)}
          </span>{' '}
          ({snapshot.pieces} Pcs) · <strong className="text-ink">{snapshot.displaySqft} Sqft</strong>
        </div>
      )}
    </div>
  );

  if (inlineOptions) {
    return (
      <div className="w-full min-w-0" data-tile-qty-control data-tile-inline="true">
        {renderOptionsBody()}
      </div>
    );
  }

  return (
    <div className="flex h-9 w-full min-w-0 items-center gap-1" data-tile-qty-control>
      {renderPrimaryInput()}

      <FloatingPanel
        align="left"
        width={260}
        label="Tile input options"
        className="inline-flex shrink-0"
        trigger={({ open, toggle }) => (
          <button
            type="button"
            data-tile-options-trigger=""
            aria-label="Tile input options"
            aria-expanded={open}
            title="Tile calculator options (Sqft / Box+Pcs / Wastage)"
            onClick={toggle}
            className={
              'relative flex size-9 shrink-0 items-center justify-center rounded-md border bg-card transition-colors ' +
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-teal-500 ' +
              (open || hasCustomOptions
                ? 'border-teal-500 text-teal-700'
                : 'border-input text-ink-500 hover:border-teal-400 hover:text-ink')
            }
          >
            <SlidersHorizontal className="size-3.5" aria-hidden="true" />
            {hasCustomOptions && (
              <span aria-hidden="true" className="absolute right-1 top-1 size-1.5 rounded-full bg-teal-500" />
            )}
          </button>
        )}
      >
        {() => renderOptionsBody()}
      </FloatingPanel>
    </div>
  );
}

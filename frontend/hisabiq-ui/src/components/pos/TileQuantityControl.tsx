import { AnimatedSegmentedSwitch } from '../layout/AnimatedSegmentedSwitch';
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
  onChange: (nextRequest: TileLineRequest, nextSnapshot: TileLineSnapshot | undefined) => void;
};

export function TileQuantityControl({ spec, request, snapshot, price, onChange }: Props) {
  const rateNum = Number(price);
  const safeRate = Number.isFinite(rateNum) && rateNum >= 0 ? rateNum : undefined;

  const emit = (patch: Partial<TileLineRequest>) => {
    const next: TileLineRequest = { ...request, ...patch };
    const computed = computeTileLine(spec, next, safeRate) ?? undefined;
    onChange(next, computed);
  };

  const mode = request.mode;
  const fulfillment: TileFulfillment = request.fulfillment ?? spec.defaultFulfillment ?? 'loose';

  return (
    <div className="w-full min-w-0 space-y-1" data-tile-qty-control>
      {mode === 'area' ? (
        <div
          data-numeric-joined
          className="flex h-9 w-full min-w-0 items-stretch overflow-hidden rounded-md border border-input bg-card focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20"
        >
          <input
            aria-label="Requested Sqft"
            inputMode="decimal"
            value={request.requestedSqft ?? ''}
            placeholder="0"
            onChange={(e) => emit({ requestedSqft: e.target.value.replace(/[^\d.]/g, '') })}
            className="h-full min-w-0 flex-1 bg-transparent px-2 text-right text-sm font-medium tabular-nums text-ink outline-none"
          />
          <span className="flex shrink-0 items-center border-l border-border bg-ink-50/60 px-1.5 text-[11px] font-medium text-ink-500">
            Sqft
          </span>
          <div className="flex shrink-0 items-center border-l border-border bg-ink-50/40 px-1 text-[11px] text-ink-500">
            <span>+</span>
            <input
              aria-label="Wastage percent"
              inputMode="decimal"
              value={request.wastagePct ?? '0'}
              onChange={(e) => emit({ wastagePct: e.target.value.replace(/[^\d.]/g, '') })}
              className="w-7 bg-transparent px-0.5 text-right text-xs font-medium tabular-nums text-ink outline-none"
            />
            <span>%</span>
          </div>
        </div>
      ) : (
        <div
          data-numeric-joined
          className="flex h-9 w-full min-w-0 items-stretch overflow-hidden rounded-md border border-input bg-card focus-within:border-teal-500 focus-within:ring-2 focus-within:ring-teal-500/20"
        >
          <input
            aria-label={`${spec.boxUnitName} quantity`}
            inputMode="numeric"
            value={String(request.boxes ?? 0)}
            onChange={(e) => emit({ boxes: Math.max(0, parseInt(e.target.value.replace(/[^\d]/g, '') || '0', 10)) })}
            className="h-full min-w-0 flex-1 bg-transparent px-2 text-right text-sm font-medium tabular-nums text-ink outline-none"
          />
          <span className="flex shrink-0 items-center border-x border-border bg-ink-50/60 px-1.5 text-[11px] font-medium text-ink-500">
            {spec.boxUnitName}
          </span>
          <input
            aria-label="Extra pieces"
            inputMode="numeric"
            value={String(request.extraPieces ?? 0)}
            onChange={(e) => emit({ extraPieces: Math.max(0, parseInt(e.target.value.replace(/[^\d]/g, '') || '0', 10)) })}
            className="h-full min-w-0 flex-1 bg-transparent px-2 text-right text-sm font-medium tabular-nums text-ink outline-none"
          />
          <span className="flex shrink-0 items-center border-l border-border bg-ink-50/60 px-1.5 text-[11px] font-medium text-ink-500">
            Pcs
          </span>
        </div>
      )}

      <div className="flex items-center justify-between gap-1.5">
        <div className="flex shrink-0 items-center gap-1">
          <AnimatedSegmentedSwitch
            label="Tile input mode"
            size="xs"
            value={mode}
            optionClassName="px-1.5 text-[10.5px]"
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
              { value: 'area', label: 'Sqft' },
              { value: 'pack', label: `${spec.boxUnitName}+Pcs` }
            ]}
          />

          {mode === 'area' && (
            <button
              type="button"
              title="Toggle loose pieces vs full box rounding"
              onClick={() => emit({ fulfillment: fulfillment === 'loose' ? 'box-only' : 'loose' })}
              className="h-7 shrink-0 rounded-md border border-border bg-card px-1.5 text-[10.5px] font-medium text-ink-600 hover:border-teal-400 hover:text-ink"
            >
              {fulfillment === 'box-only' ? `${spec.boxUnitName} only` : 'Loose'}
            </button>
          )}
        </div>

        {snapshot && (
          <span
            className="min-w-0 truncate text-right text-[10.5px] font-medium tabular-nums text-ink-500"
            title={`${formatTilePackLabel(snapshot.boxes, snapshot.extraPieces, snapshot.boxUnitName)} (${snapshot.pieces} Pcs) · ${snapshot.displaySqft} Sqft`}
            data-tile-qty-summary
          >
            {snapshot.pieces} Pcs
          </span>
        )}
      </div>
    </div>
  );
}

import { Input } from '../Input';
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
    <div className="w-full min-w-0 space-y-1.5" data-tile-qty-control>
      <div className="flex flex-wrap items-center gap-1">
        <div className="inline-flex h-7 shrink-0 rounded-md bg-ink-50 p-0.5 text-[11px]" role="radiogroup" aria-label="Tile input mode">
          <button
            type="button"
            role="radio"
            aria-checked={mode === 'area'}
            onClick={() => emit({
              mode: 'area',
              requestedSqft: request.requestedSqft || snapshot?.displaySqft || '16',
              wastagePct: request.wastagePct ?? '0',
              fulfillment,
            })}
            className={`rounded px-2 font-medium transition-colors ${mode === 'area' ? 'bg-card text-ink shadow-card ring-1 ring-primary' : 'text-ink-500 hover:text-ink'}`}
          >
            Sqft
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={mode === 'pack'}
            onClick={() => emit({
              mode: 'pack',
              boxes: request.boxes ?? snapshot?.boxes ?? 1,
              extraPieces: request.extraPieces ?? snapshot?.extraPieces ?? 0,
            })}
            className={`rounded px-2 font-medium transition-colors ${mode === 'pack' ? 'bg-card text-ink shadow-card ring-1 ring-primary' : 'text-ink-500 hover:text-ink'}`}
          >
            {spec.boxUnitName}+Pcs
          </button>
        </div>

        {mode === 'area' && (
          <button
            type="button"
            title="Toggle loose pieces vs full box rounding"
            onClick={() => emit({ fulfillment: fulfillment === 'loose' ? 'box-only' : 'loose' })}
            className="h-7 shrink-0 rounded-md border border-ink-200 bg-card px-1.5 text-[10.5px] font-medium text-ink-700 hover:border-teal-400"
          >
            {fulfillment === 'box-only' ? `${spec.boxUnitName} only` : 'Loose'}
          </button>
        )}
      </div>

      {mode === 'area' ? (
        <div className="flex min-w-0 items-center gap-1">
          <div className="relative min-w-0 flex-1">
            <Input
              aria-label="Requested Sqft"
              inputMode="decimal"
              value={request.requestedSqft ?? ''}
              placeholder="Sqft"
              onChange={(e) => emit({ requestedSqft: e.target.value.replace(/[^\d.]/g, '') })}
              className="h-8 pr-10 text-right text-xs"
            />
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10.5px] text-ink-400">Sqft</span>
          </div>
          <div className="inline-flex h-8 shrink-0 items-center rounded-md border border-ink-200 bg-card px-1.5 text-[10.5px]">
            <span className="mr-0.5 text-ink-400">+</span>
            <input
              aria-label="Wastage percent"
              inputMode="decimal"
              value={request.wastagePct ?? '0'}
              onChange={(e) => emit({ wastagePct: e.target.value.replace(/[^\d.]/g, '') })}
              className="w-7 bg-transparent text-right text-xs text-ink outline-none"
            />
            <span className="text-ink-400">%</span>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-1">
          <div className="relative min-w-0">
            <Input
              aria-label={`${spec.boxUnitName} quantity`}
              inputMode="numeric"
              value={String(request.boxes ?? 0)}
              onChange={(e) => emit({ boxes: Math.max(0, parseInt(e.target.value.replace(/[^\d]/g, '') || '0', 10)) })}
              className="h-8 pr-9 text-right text-xs"
            />
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10.5px] text-ink-400">{spec.boxUnitName}</span>
          </div>
          <div className="relative min-w-0">
            <Input
              aria-label="Extra pieces"
              inputMode="numeric"
              value={String(request.extraPieces ?? 0)}
              onChange={(e) => emit({ extraPieces: Math.max(0, parseInt(e.target.value.replace(/[^\d]/g, '') || '0', 10)) })}
              className="h-8 pr-8 text-right text-xs"
            />
            <span className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10.5px] text-ink-400">Pcs</span>
          </div>
        </div>
      )}

      {snapshot && (
        <p
          className="truncate text-[10.5px] leading-tight text-teal-800"
          title={`${formatTilePackLabel(snapshot.boxes, snapshot.extraPieces, snapshot.boxUnitName)} (${snapshot.pieces} Pcs) · ${snapshot.displaySqft} Sqft`}
          data-tile-qty-summary
        >
          {formatTilePackLabel(snapshot.boxes, snapshot.extraPieces, snapshot.boxUnitName)} ({snapshot.pieces} Pcs) · <strong>{snapshot.displaySqft} Sqft</strong>
        </p>
      )}
    </div>
  );
}

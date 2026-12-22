import type { D1DatabaseLike, D1QueryResultLike } from '../types/worker-env.js';

export interface PortP2MigrationReceipt {
  readonly position: number;
  readonly name: string;
  readonly checksum: string;
  readonly schema: string;
}

export interface PortP2MigrationPlanEntry {
  readonly name: string;
  readonly checksum: string;
}

export interface PortP2ShopCheckpoint {
  readonly receipts: readonly PortP2MigrationReceipt[];
  readonly schema: string;
}

interface ShopSchemaSnapshotRow {
  readonly schema: string;
}

// Compare reviewed application schema separately from the local receipt
// table and its bookkeeping. The result is private schema metadata.
export const PORT_P2_SHOP_SCHEMA = `(
  SELECT json_group_array(json_array(type,name,tbl_name,sql)) FROM (
    SELECT type,name,tbl_name,sql FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*' AND tbl_name<>'port_p2_shop_migrations'
    ORDER BY type,name
  )
)`;

export async function readPortP2ShopCheckpoint(
  db: D1DatabaseLike | null | undefined,
): Promise<PortP2ShopCheckpoint> {
  if (!db || typeof db.prepare !== 'function' || typeof db.batch !== 'function') {
    throw new Error('Shop schema evidence unavailable');
  }
  const [ledger, schema] = (await db.batch<D1QueryResultLike>([
    db.prepare(
      'SELECT position,name,checksum,schema_snapshot AS schema FROM port_p2_shop_migrations ORDER BY position',
    ),
    db.prepare(`SELECT ${PORT_P2_SHOP_SCHEMA} AS schema`),
  ])) as unknown as readonly [
    D1QueryResultLike<PortP2MigrationReceipt>,
    D1QueryResultLike<ShopSchemaSnapshotRow>,
  ];
  if (
    !ledger?.success ||
    !schema?.success ||
    !Array.isArray(ledger.results) ||
    !schema.results?.[0]
  ) {
    throw new Error('Shop schema evidence unavailable');
  }
  return { receipts: ledger.results, schema: schema.results[0].schema };
}

export function matchesPortP2MigrationPrefix(
  receipts: readonly {
    readonly position?: unknown;
    readonly name?: unknown;
    readonly checksum?: unknown;
  }[],
  plan: unknown,
): boolean {
  if (!Array.isArray(plan) || receipts.length > plan.length) return false;
  return receipts.every((row, index) => {
    const expected = plan[index] as Partial<PortP2MigrationPlanEntry> | null | undefined;
    return (
      row.position === index + 1 &&
      row.name === expected?.name &&
      row.checksum === expected?.checksum
    );
  });
}

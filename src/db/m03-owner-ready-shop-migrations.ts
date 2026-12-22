// Review-only, local Workerd/D1 Owner-ready shop schema profile.
// Each checksum pins exact pre-reviewed source SQL bytes. No IO, credentials,
// Cloudflare provisioning or schema execution is performed by this module.
export interface OwnerReadyMigrationEntry {
  readonly name: string;
  readonly checksum: string;
}

const RAW_PLAN: readonly (readonly [string, string])[] = [
  [
    'staging-migrations/shop-identity/0001_shop_identity.sql',
    'd053ae0d59ca85e2b1e0395799ef75e651161b0241792f931a3faabf4a462d2d',
  ],
  [
    'migrations/0001_core_catalog.sql',
    'e15280ba1bc3db2ced97415bad290bbe39fda9a6bc2735e642f6e1a52388029a',
  ],
  [
    'migrations/0012_legacy_product_snapshots.sql',
    '4391153e107b9ea2b2b1fcc2084f359ea9c7f957510794ba12e3b27170c603c7',
  ],
  [
    'migrations/0013_product_catalog_revisions.sql',
    'f57b46ee4f65478b8d3e18141e75c74010b0f2d7b87274675d7ecf4a3d1254b7',
  ],
  [
    'staging-migrations/shop-owner-write/0002_shop_owner_write_grant.sql',
    'a0a11c67d116579961b6ec26fc51026a30d629fb18a304da2e1f56bada608b76',
  ],
  [
    'staging-migrations/shop-owner-write/0003_owner_product_create_receipts.sql',
    '9f4b8b4b210c70d20ab8df1576d4decb5aa0274f3a28909062ad8a51804c7c5f',
  ],
  [
    'staging-migrations/shop-owner-write/0004_owner_write_lease.sql',
    '0d9492bdaf1d2a38709ef74f8a5b006c6892329e885b4cc18b993d0bed0539c0',
  ],
  [
    'migrations/0002_party_identity.sql',
    '9ea71c03a06ba7a5b0325e5aed9ed16dd3f78eb63719c3ed05d074b55b27b3e3',
  ],
  [
    'staging-migrations/shop-owner-write/0005_owner_supplier_master.sql',
    '416d898fe6f40f619fb87e646a20ca20b653b47e144d7e93e17be6c0de410330',
  ],
  [
    'staging-migrations/shop-owner-write/0006_owner_mvp_credit_purchase.sql',
    '28d7f21535e3244737555fe075d4d61af2bb65996622e5ee9337408644f59020',
  ],
  [
    'staging-migrations/shop-owner-write/0007_owner_mvp_cash_sale.sql',
    'bf3e8934fc2329f3bd91bc34f54e73044b69eb734597e10505f5ad9d393f9e62',
  ],
  [
    'staging-migrations/shop-owner-write/0008_owner_mvp_cash_return.sql',
    'cfc500c17508efeb6e9dd5f30559686c46de87617293f073863c793a28f19f77',
  ],
  [
    'staging-migrations/shop-owner-write/0009_owner_mvp_cash_close.sql',
    '2d2e650c6159989b35713198c9f36e08c749a804a4d868b8ae32917f441394d9',
  ],
];

export const OWNER_READY_SHOP_MIGRATION_PLAN: readonly OwnerReadyMigrationEntry[] = Object.freeze(
  RAW_PLAN.map(([name, checksum]) => Object.freeze({ name, checksum })),
);

export function isOwnerReadyShopMigrationPlan(plan: unknown): boolean {
  return (
    Array.isArray(plan) &&
    plan.length === OWNER_READY_SHOP_MIGRATION_PLAN.length &&
    OWNER_READY_SHOP_MIGRATION_PLAN.every((expected, index) => {
      const candidate = plan[index] as Partial<OwnerReadyMigrationEntry> | null | undefined;
      return candidate?.name === expected.name && candidate?.checksum === expected.checksum;
    })
  );
}

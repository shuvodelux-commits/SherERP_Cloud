import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { normalizePartyDirectory } from '../src/ui/hisabiq/party-workspace.mjs';
import { readOwnerPartiesDirectory } from '../src/db/m03-owner-parties-read.js';

function fakeDb({ hasOpening = false, hasCustomers = true, suppliers = [], customers = [] }) {
  return {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (sql.includes('sqlite_master')) {
                const name = args[0];
                if (name === 'owner_supplier_historical_openings') return hasOpening ? { ok: 1 } : null;
                if (name === 'owner_customer_master') return hasCustomers ? { ok: 1 } : null;
              }
              return null;
            }
          };
        },
        async all() {
          if (sql.includes('owner_supplier_master')) return { success: true, results: suppliers };
          if (sql.includes('owner_customer_master')) return { success: true, results: customers };
          return { success: true, results: [] };
        }
      };
    }
  };
}

test('normalizePartyDirectory accepts PTY-CUS IDs and Customer sourceIds', () => {
  const rows = normalizePartyDirectory({
    success: true,
    data: {
      parties: [{
        partyId: 'PTY-CUS-000001',
        displayName: 'Karim Enterprise',
        phone: '01712345678',
        address: 'Rajshahi',
        roles: ['Customer'],
        status: 'Active',
        sourceIds: { Customer: 'CUS-000001' },
        roleBalances: [{ role: 'Customer', receivablePaisa: 0, payablePaisa: 0 }],
      }],
    },
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].partyId, 'PTY-CUS-000001');
  assert.equal(rows[0].sourceIds.Customer, 'CUS-000001');
});

test('readOwnerPartiesDirectory keeps Supplier and Customer gross balances separate and passes UI normalizer', async () => {
  const db = fakeDb({
    hasOpening: true,
    hasCustomers: true,
    suppliers: [{
      partyId: 'PTY-000001',
      displayName: 'Padma Cement',
      phone: '01700000001',
      address: 'Dhaka',
      supplierId: 'SUP-000001',
      status: 'Active',
      currentDuePaisa: 250000,
      supplierAdvancePaisa: 50000,
    }],
    customers: [{
      partyId: 'PTY-CUS-000001',
      displayName: 'Hasan Hardware',
      phone: '01700000002',
      address: 'Rajshahi',
      customerId: 'CUS-000001',
      status: 'Active',
      currentDuePaisa: 0,
    }],
  });

  const data = await readOwnerPartiesDirectory(db, { includeCustomers: true });
  const normalized = normalizePartyDirectory({ success: true, data });
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].gross.Supplier.payablePaisa, 250000);
  assert.equal(normalized[0].gross.Supplier.receivablePaisa, 50000);
  assert.equal(normalized[1].partyId, 'PTY-CUS-000001');
  assert.equal(normalized[1].sourceIds.Customer, 'CUS-000001');
});

test('Owner Worker mounts GET /api/owner/parties behind OWNER_PARTIES_ENABLED flag', () => {
  const src = readFileSync(new URL('../src/m03-owner-redemption-worker.js', import.meta.url), 'utf8');
  assert.match(src, /OWNER_PARTIES_ENABLED/);
  assert.match(src, /app\.get\('\/api\/owner\/parties'/);
});

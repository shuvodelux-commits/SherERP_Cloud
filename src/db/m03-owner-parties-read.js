/**
 * M03 Owner unified Party directory read for GET /api/owner/parties.
 * Preserves independent gross role balances (never nets Supplier vs Customer).
 */
async function hasTable(db, name) {
  const row = await db.prepare(
    `SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name=? LIMIT 1`
  ).bind(name).first();
  return row?.ok === 1;
}

export async function readOwnerPartiesDirectory(db, { includeCustomers = false } = {}) {
  const hasSupplierOpening = await hasTable(db, 'owner_supplier_historical_openings');
  const openingJoin = hasSupplierOpening
    ? `LEFT JOIN owner_supplier_historical_openings o ON o.supplier_id=s.supplier_id`
    : '';
  const advanceCol = hasSupplierOpening ? `COALESCE(o.supplier_advance_paisa,0)` : `0`;

  const supRes = await db.prepare(`
    SELECT p.party_id AS partyId, p.display_name AS displayName,
           p.phone, p.address, s.supplier_id AS supplierId,
           s.status, s.current_due_paisa AS currentDuePaisa,
           ${advanceCol} AS supplierAdvancePaisa
    FROM owner_supplier_master s
    JOIN parties p ON p.party_id=s.party_id AND p.status='ACTIVE'
    JOIN party_roles r ON r.party_id=s.party_id AND r.role='Supplier' AND r.status='ACTIVE'
    ${openingJoin}
    ORDER BY s.supplier_id LIMIT 1001
  `).all();
  if (supRes?.success !== true || !Array.isArray(supRes.results))
    throw new Error('Supplier party directory unavailable');

  const byParty = new Map();
  for (const row of supRes.results) {
    const due = row.currentDuePaisa;
    const advance = row.supplierAdvancePaisa;
    if (!Number.isSafeInteger(due) || !Number.isSafeInteger(advance) || advance < 0)
      throw new Error('Invalid Supplier balance');
    byParty.set(row.partyId, {
      partyId: row.partyId,
      displayName: row.displayName,
      nameBn: '',
      phone: row.phone || '',
      address: row.address || '',
      roles: ['Supplier'],
      status: row.status === 'Inactive' ? 'Inactive' : 'Active',
      sourceIds: { Supplier: row.supplierId },
      roleBalances: [{
        role: 'Supplier',
        receivablePaisa: (due < 0 ? -due : 0) + advance,
        payablePaisa: due > 0 ? due : 0,
      }],
    });
  }

  if (includeCustomers && await hasTable(db, 'owner_customer_master')) {
    const hasCusLedger = await hasTable(db, 'owner_customer_ledger');
    const dueExpr = hasCusLedger
      ? `c.opening_paisa + COALESCE((SELECT SUM(l.debit_paisa - l.credit_paisa) FROM owner_customer_ledger l WHERE l.customer_id=c.customer_id AND l.status='Active'), 0)`
      : `c.current_due_paisa`;
    const cusRes = await db.prepare(`
      SELECT p.party_id AS partyId, p.display_name AS displayName,
             p.phone, p.address, c.customer_id AS customerId,
             c.status, (${dueExpr}) AS currentDuePaisa
      FROM owner_customer_master c
      JOIN parties p ON p.party_id=c.party_id AND p.status='ACTIVE'
      JOIN party_roles r ON r.party_id=c.party_id AND r.role='Customer' AND r.status='ACTIVE'
      ORDER BY c.customer_id LIMIT 1001
    `).all();
    if (cusRes?.success !== true || !Array.isArray(cusRes.results))
      throw new Error('Customer party directory unavailable');

    for (const row of cusRes.results) {
      const due = row.currentDuePaisa;
      if (!Number.isSafeInteger(due)) throw new Error('Invalid Customer balance');
      const entry = byParty.get(row.partyId) ?? {
        partyId: row.partyId,
        displayName: row.displayName,
        nameBn: '',
        phone: row.phone || '',
        address: row.address || '',
        roles: [],
        status: row.status === 'Inactive' ? 'Inactive' : 'Active',
        sourceIds: {},
        roleBalances: [],
      };
      if (!entry.roles.includes('Customer')) entry.roles.push('Customer');
      entry.sourceIds.Customer = row.customerId;
      entry.roleBalances.push({
        role: 'Customer',
        receivablePaisa: due > 0 ? due : 0,
        payablePaisa: due < 0 ? -due : 0,
      });
      byParty.set(row.partyId, entry);
    }
  }

  const parties = Array.from(byParty.values());
  if (parties.length > 1000) throw new Error('Party directory limit exceeded');
  return { parties };
}

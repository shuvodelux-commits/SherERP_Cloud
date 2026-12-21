/** M13-W9 TypeScript */
/**
 * Protected Control Center MVP Approval Queue & Shop Security/Recovery HTML workspace
 * (served at GET /control). Origin-agnostic (same-origin /api/platform/*),
 * mobile-friendly, zero hardcoded hostnames.
 */
function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export interface PlatformControlMvpPageOptions {
  readonly provisioningMode?: string;
  readonly emailProvider?: string;
}

export function renderPlatformControlMvpHtml({
  provisioningMode = 'pool',
  emailProvider = 'disabled',
}: PlatformControlMvpPageOptions = {}): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>HisabIQ Control Center — Approvals &amp; Recovery MVP</title>
  <style>
    :root { --ink:#111827; --muted:#4b5563; --line:#e5e7eb; --bg:#f8fafc; --card:#ffffff; --accent:#0f766e; --accent-hover:#115e59; --danger:#b91c1c; }
    * { box-sizing:border-box; }
    body { margin:0; font-family:Inter,system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--ink); }
    header { background:#fff; border-bottom:1px solid var(--line); padding:14px 20px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; }
    .title-group h1 { margin:0; font-size:18px; }
    .badges { display:flex; gap:8px; flex-wrap:wrap; margin-top:4px; }
    .badge { font-size:11px; font-weight:600; padding:3px 8px; border-radius:999px; background:#f1f5f9; color:#334155; }
    .badge.teal { background:#ccfbf1; color:#115e59; }
    .nav-actions { display:flex; gap:8px; align-items:center; }
    .btn { min-height:38px; padding:8px 14px; border-radius:8px; border:1px solid var(--line); background:#fff; color:var(--ink); font-size:13px; font-weight:600; cursor:pointer; text-decoration:none; display:inline-flex; align-items:center; }
    .btn.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
    .btn.primary:hover { background:var(--accent-hover); }
    .btn.danger { background:#fff; border-color:#fecaca; color:var(--danger); }
    .btn:disabled { opacity:.6; cursor:wait; }
    main { max-width:1040px; margin:20px auto; padding:0 16px 40px; }
    .tabs { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:16px; }
    .tab { padding:8px 14px; border-radius:8px; border:1px solid var(--line); background:#fff; font-size:13px; font-weight:600; cursor:pointer; color:var(--muted); }
    .tab.active { background:var(--accent); border-color:var(--accent); color:#fff; }
    .banner { margin-bottom:16px; padding:12px 14px; border-radius:8px; font-size:13px; border:1px solid var(--line); background:#fff; }
    .banner.ok { background:#ecfdf5; border-color:#a7f3d0; color:#065f46; }
    .banner.err { background:#fef2f2; border-color:#fecaca; color:var(--danger); }
    .list { display:grid; gap:12px; }
    .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px; display:flex; flex-wrap:wrap; justify-content:space-between; gap:14px; align-items:flex-start; }
    .card h2 { margin:0 0 4px; font-size:16px; }
    .meta { font-size:13px; color:var(--muted); line-height:1.5; }
    .actions { display:flex; gap:8px; flex-wrap:wrap; align-items:center; }
    .empty { background:#fff; border:1px dashed #cbd5e1; border-radius:10px; padding:28px; text-align:center; color:var(--muted); font-size:14px; }
    .panel { background:#fff; border:1px solid var(--line); border-radius:10px; padding:18px; margin-bottom:16px; }
    .panel h2 { margin:0 0 8px; font-size:16px; }
    .grid-2 { display:grid; gap:12px; grid-template-columns:repeat(auto-fit,minmax(240px,1fr)); }
    .row { display:grid; gap:12px; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); }
    label { display:block; font-size:12px; font-weight:600; color:var(--muted); margin-bottom:4px; }
    input { width:100%; min-height:40px; padding:8px 10px; border:1px solid #cbd5e1; border-radius:8px; font-size:14px; }
    .support-bar { margin-bottom:16px; padding:12px 14px; border-radius:8px; font-size:13px; border:1px solid #99f6e4; background:#f0fdfa; color:#115e59; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; }
  </style>
</head>
<body>
  <header>
    <div class="title-group">
      <h1>HisabIQ Control Center — Approvals &amp; Security</h1>
      <div class="badges">
        <span class="badge teal">MVP Mode</span>
        <span class="badge">D1 Provisioner: ${escapeHtml(provisioningMode)}</span>
        <span class="badge">Email: ${escapeHtml(emailProvider)}</span>
      </div>
    </div>
    <div class="nav-actions">
      <button id="refresh-btn" class="btn" type="button">Refresh</button>
      <a class="btn" href="/">Admin Directory</a>
    </div>
  </header>
  <main>
    <div class="tabs" role="tablist">
      <button class="tab active" data-filter="PENDING" type="button">Pending</button>
      <button class="tab" data-filter="APPROVED" type="button">Approved</button>
      <button class="tab" data-filter="REJECTED" type="button">Rejected</button>
      <button class="tab" data-filter="ALL" type="button">All</button>
      <button class="tab" data-filter="SECURITY" type="button">Shop Security &amp; Recovery</button>
    </div>
    <div id="support-visit-bar" class="support-bar" role="status" aria-live="polite" hidden>
      <span id="support-visit-text"></span>
      <div class="actions">
        <a class="btn primary" href="/support/erp" target="_blank" rel="noopener">Open Support Tab</a>
        <button id="end-support-visit-btn" class="btn danger" type="button">End Support Visit</button>
      </div>
    </div>
    <div id="status-banner" class="banner" role="status" aria-live="polite" hidden></div>
    <section id="signup-list" class="list"></section>

    <section id="security-panel" hidden>
      <div class="panel">
        <h2>Emergency Shop Freeze / Unfreeze</h2>
        <p class="meta">Freezing immediately terminates Owner sessions, revokes all Trusted Devices and Quick PINs, and increments security_epoch.</p>
        <div class="grid-2" style="margin-top:12px">
          <div>
            <label for="sec-shop-id">Shop ID (UUID)</label>
            <input id="sec-shop-id" type="text" maxlength="36" placeholder="xxxxxxxx-xxxx-4xxx-xxxx-xxxxxxxxxxxx">
          </div>
          <div>
            <label for="sec-reason">Audit Reason</label>
            <input id="sec-reason" type="text" maxlength="250" placeholder="e.g. Owner reported stolen phone">
          </div>
        </div>
        <div class="actions" style="margin-top:12px">
          <button id="freeze-shop-btn" class="btn danger" type="button">Freeze Shop</button>
          <button id="unfreeze-shop-btn" class="btn" type="button">Unfreeze Shop</button>
        </div>
      </div>

      <div class="panel">
        <h2>Owner Account Gmail Recovery</h2>
        <p class="meta">Reassigns verified Owner Gmail, kills all prior sessions/PINs/devices, writes an immutable audit log, and dispatches recovery email.</p>
        <div class="grid-2" style="margin-top:12px">
          <div>
            <label for="rec-new-gmail">Replacement Owner Gmail</label>
            <input id="rec-new-gmail" type="email" maxlength="74" placeholder="new.owner@gmail.com">
          </div>
          <div>
            <label for="rec-reason">Recovery Reason</label>
            <input id="rec-reason" type="text" maxlength="250" placeholder="Verified owner lost Google access">
          </div>
        </div>
        <div class="actions" style="margin-top:12px">
          <button id="recover-owner-btn" class="btn primary" type="button">Recover Owner Gmail</button>
        </div>
      </div>

      <div class="panel">
        <h2>Premium Invoice Unlock (Permission Grant)</h2>
        <p class="meta">Grant or revoke HisabIQ Premium Invoice designs (Classic, Compact, Modern, Elegant, Bold, custom brand colors &amp; Business Pad) for the Shop ID entered above. Leave duration at 0 for lifetime access.</p>
        <div class="row" style="margin-top:8px">
          <div>
            <label for="grant-days">Duration (Days · 0 = Lifetime)</label>
            <input id="grant-days" type="number" min="0" max="3650" value="0">
          </div>
          <div>
            <label for="grant-type">Grant Type</label>
            <input id="grant-type" type="text" maxlength="12" value="GRANT" placeholder="GRANT, TRIAL, or PLAN">
          </div>
        </div>
        <div style="margin-top:8px">
          <label for="grant-reason">Grant / Revoke Reason (saved in audit log)</label>
          <input id="grant-reason" type="text" maxlength="250" placeholder="e.g. Premium plan invoice unlock approved">
        </div>
        <div class="actions" style="margin-top:10px">
          <button id="grant-premium-invoice-btn" class="btn primary" type="button">Unlock Premium Invoices</button>
          <button id="revoke-premium-invoice-btn" class="btn danger" type="button">Revoke Premium Invoices</button>
        </div>
        <div id="feature-grants-list" class="list" style="margin-top:10px"></div>
      </div>

      <div class="panel">
        <h2>Immutable Recovery &amp; Freeze Audit Log</h2>
        <div id="recovery-events" class="list" style="margin-top:10px"></div>
      </div>
    </section>
  </main>
  <script>
    (function () {
      var currentFilter = 'PENDING';
      var supportEnabled = false;
      var activeSupportVisit = null;
      var listEl = document.getElementById('signup-list');
      var securityEl = document.getElementById('security-panel');
      var eventsEl = document.getElementById('recovery-events');
      var grantsEl = document.getElementById('feature-grants-list');
      var bannerEl = document.getElementById('status-banner');
      var supportBarEl = document.getElementById('support-visit-bar');
      var supportTextEl = document.getElementById('support-visit-text');
      var endSupportBtn = document.getElementById('end-support-visit-btn');
      var refreshBtn = document.getElementById('refresh-btn');

      function showBanner(text, kind) {
        bannerEl.textContent = text || '';
        bannerEl.className = 'banner' + (kind ? ' ' + kind : '');
        bannerEl.hidden = !text;
      }

      function renderSupportBar() {
        if (!activeSupportVisit) {
          supportBarEl.hidden = true;
          supportTextEl.textContent = '';
          return;
        }
        supportTextEl.textContent =
          'Active 5-min Read-Only Support Visit: ' +
          (activeSupportVisit.businessName || activeSupportVisit.shopId) +
          ' (Shop ID: ' + activeSupportVisit.shopId + ')';
        supportBarEl.hidden = false;
      }

      async function detectSupportCapability() {
        try {
          var res = await fetch('/api/platform/auth/session', {
            method: 'GET',
            headers: { Accept: 'application/json' },
            credentials: 'same-origin',
            cache: 'no-store'
          });
          if (!res.ok) return;
          var data = await res.json().catch(function () { return {}; });
          supportEnabled = Boolean(data && data.supportDiagnosticsEnabled === true);
        } catch (_) {
          supportEnabled = false;
        }
      }

      async function api(path, body) {
        var res = await fetch('/api/platform' + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify(body || {}),
          credentials: 'same-origin',
          cache: 'no-store'
        });
        if (res.status === 401) { window.location.replace('/'); throw new Error('401'); }
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(data.error || data.message || String(res.status));
        return data;
      }

      function renderSignups(items) {
        listEl.replaceChildren();
        if (!items.length) {
          var empty = document.createElement('div');
          empty.className = 'empty';
          empty.textContent = 'No signup applications in ' + currentFilter + '.';
          listEl.appendChild(empty);
          return;
        }
        items.forEach(function (item) {
          var card = document.createElement('article');
          card.className = 'card';

          var info = document.createElement('div');
          var h2 = document.createElement('h2');
          h2.textContent = item.businessName + ' ';
          var cat = document.createElement('span');
          cat.className = 'badge';
          cat.textContent = item.businessCategory;
          h2.appendChild(cat);

          if (item.trialDays && Number(item.trialDays) > 0) {
            var trialBadge = document.createElement('span');
            trialBadge.className = 'badge teal';
            trialBadge.textContent = item.trialDays + '-Day Free Trial';
            h2.appendChild(document.createTextNode(' '));
            h2.appendChild(trialBadge);
          }
          if (item.source) {
            var srcBadge = document.createElement('span');
            srcBadge.className = 'badge';
            srcBadge.textContent = item.source === 'interactive-demo' ? 'From Demo' : item.source;
            h2.appendChild(document.createTextNode(' '));
            h2.appendChild(srcBadge);
          }

          var meta = document.createElement('div');
          meta.className = 'meta';
          meta.textContent = item.gmail + ' · ' + item.mobile + ' · Status: ' + item.status + (item.shopId ? ' · Shop ID: ' + item.shopId : '');
          info.appendChild(h2);
          info.appendChild(meta);
          card.appendChild(info);

          var actions = document.createElement('div');
          actions.className = 'actions';
          if (item.status === 'PENDING') {
            var approveBtn = document.createElement('button');
            approveBtn.className = 'btn primary';
            approveBtn.type = 'button';
            approveBtn.textContent = 'Approve & Provision';
            approveBtn.addEventListener('click', async function () {
              approveBtn.disabled = true;
              try {
                var out = await api('/signups/approve', { signupId: item.signupId, operationId: crypto.randomUUID() });
                showBanner('Approved ' + out.businessName + ' (Shop ID: ' + out.shopId + ', Stage: ' + out.provisioningStage + (out.poolBinding ? ', Slot: ' + out.poolBinding : '') + ').', 'ok');
                await load();
              } catch (e) {
                showBanner('Approval failed: ' + e.message, 'err');
                approveBtn.disabled = false;
              }
            });

            var rejectBtn = document.createElement('button');
            rejectBtn.className = 'btn danger';
            rejectBtn.type = 'button';
            rejectBtn.textContent = 'Reject';
            rejectBtn.addEventListener('click', async function () {
              var reason = window.prompt('Rejection reason (optional):', '') ?? '';
              rejectBtn.disabled = true;
              try {
                await api('/signups/reject', { signupId: item.signupId, reason: reason });
                showBanner('Rejected ' + item.businessName + '.', 'ok');
                await load();
              } catch (e) {
                showBanner('Rejection failed: ' + e.message, 'err');
                rejectBtn.disabled = false;
              }
            });

            actions.appendChild(approveBtn);
            actions.appendChild(rejectBtn);
          } else if (item.shopId) {
            var syncBtn = document.createElement('button');
            syncBtn.className = 'btn primary';
            syncBtn.type = 'button';
            syncBtn.textContent = 'Sync / Init DB';
            syncBtn.addEventListener('click', async function () {
              syncBtn.disabled = true;
              try {
                var res = await api('/shops/bootstrap-pool-db', { shopId: item.shopId });
                showBanner('Shop DB ready for ' + item.businessName + ' (Slot: ' + res.poolBinding + ', Status: ' + (res.bootstrap && res.bootstrap.status ? res.bootstrap.status : res.provisioningStage) + '). Owner can sign in with Google now.', 'ok');
              } catch (e) {
                showBanner('DB sync failed: ' + e.message, 'err');
              } finally {
                syncBtn.disabled = false;
              }
            });

            var manageBtn = document.createElement('button');
            manageBtn.className = 'btn';
            manageBtn.type = 'button';
            manageBtn.textContent = 'Security / Recover';
            manageBtn.addEventListener('click', function () {
              document.getElementById('sec-shop-id').value = item.shopId;
              selectTab('SECURITY');
            });

            actions.appendChild(syncBtn);
            if (supportEnabled) {
              var openErpBtn = document.createElement('button');
              openErpBtn.className = 'btn';
              openErpBtn.type = 'button';
              openErpBtn.setAttribute('data-action', 'open-support-erp');
              openErpBtn.textContent = 'Open ERP (Read-Only)';
              openErpBtn.addEventListener('click', async function () {
                var reason = window.prompt(
                  'Enter audit reason for 5-minute Read-Only Support Visit (12-180 chars):',
                  'Troubleshooting shop ERP in read-only support mode'
                );
                if (reason === null) return;
                reason = reason.trim();
                if (reason.length < 12) {
                  showBanner('Support audit reason must be at least 12 characters.', 'err');
                  return;
                }
                openErpBtn.disabled = true;
                try {
                  var opId = crypto.randomUUID();
                  await api('/support/start', {
                    shopId: item.shopId,
                    operationId: opId,
                    reason: reason
                  });
                  activeSupportVisit = {
                    shopId: item.shopId,
                    operationId: opId,
                    businessName: item.businessName
                  };
                  renderSupportBar();
                  showBanner('Started audited 5-minute Read-Only Support Visit for ' + item.businessName + '.', 'ok');
                  window.open('/support/erp', '_blank', 'noopener');
                } catch (e) {
                  showBanner('Support visit failed: ' + e.message, 'err');
                } finally {
                  openErpBtn.disabled = false;
                }
              });
              actions.appendChild(openErpBtn);
            }
            actions.appendChild(manageBtn);
          }
          card.appendChild(actions);
          listEl.appendChild(card);
        });
      }

      function renderEvents(events) {
        eventsEl.replaceChildren();
        if (!events.length) {
          var empty = document.createElement('div');
          empty.className = 'empty';
          empty.textContent = 'No recovery or freeze audit events recorded yet.';
          eventsEl.appendChild(empty);
          return;
        }
        events.forEach(function (ev) {
          var row = document.createElement('article');
          row.className = 'card';
          var info = document.createElement('div');
          var title = document.createElement('h2');
          title.textContent = ev.action + ' · Epoch ' + ev.newSecurityEpoch;
          var meta = document.createElement('div');
          meta.className = 'meta';
          meta.textContent = 'Shop: ' + ev.shopId + (ev.newGmail ? ' · New Gmail: ' + ev.newGmail : '') + (ev.reason ? ' · ' + ev.reason : '');
          info.appendChild(title);
          info.appendChild(meta);
          row.appendChild(info);
          eventsEl.appendChild(row);
        });
      }

      function renderFeatureGrants(grants) {
        grantsEl.textContent = '';
        if (!grants.length) {
          var empty = document.createElement('div');
          empty.className = 'empty';
          empty.textContent = 'No Premium Invoice permission grants recorded yet.';
          grantsEl.appendChild(empty);
          return;
        }
        grants.forEach(function (g) {
          var row = document.createElement('article');
          row.className = 'card';
          var info = document.createElement('div');
          var title = document.createElement('h2');
          title.textContent = (g.businessName || g.shopId) + ' · ' + g.featureKey + ' (' + (g.active ? 'UNLOCKED' : 'LOCKED') + ')';
          var meta = document.createElement('div');
          meta.className = 'meta';
          meta.textContent = 'Shop: ' + g.shopId + ' · Type: ' + g.grantType + (g.expiresAtMs ? ' · Expires: ' + new Date(g.expiresAtMs).toISOString().slice(0, 10) : ' · Lifetime') + (g.reason ? ' · ' + g.reason : '');
          info.appendChild(title);
          info.appendChild(meta);
          row.appendChild(info);
          grantsEl.appendChild(row);
        });
      }

      async function load() {
        refreshBtn.disabled = true;
        listEl.hidden = currentFilter === 'SECURITY';
        securityEl.hidden = currentFilter !== 'SECURITY';
        try {
          await detectSupportCapability();
          if (currentFilter === 'SECURITY') {
            var shopId = document.getElementById('sec-shop-id').value.trim();
            var evData = await api('/shops/recovery-events', shopId ? { shopId: shopId } : {});
            renderEvents(Array.isArray(evData.events) ? evData.events : []);
            try {
              var gData = await api('/shops/feature-grants/list', shopId ? { shopId: shopId } : {});
              renderFeatureGrants(Array.isArray(gData.grants) ? gData.grants : []);
            } catch (_) {
              renderFeatureGrants([]);
            }
          } else {
            var data = await api('/signups/list', { statusFilter: currentFilter });
            renderSignups(Array.isArray(data.signups) ? data.signups : []);
          }
        } catch (e) {
          if (e.message !== '401') showBanner('Could not load data: ' + e.message, 'err');
        } finally {
          refreshBtn.disabled = false;
        }
      }

      function selectTab(filter) {
        currentFilter = filter;
        document.querySelectorAll('.tab').forEach(function (t) {
          t.classList.toggle('active', t.dataset.filter === filter);
        });
        load();
      }

      document.querySelectorAll('.tab').forEach(function (tab) {
        tab.addEventListener('click', function () { selectTab(tab.dataset.filter); });
      });

      endSupportBtn.addEventListener('click', async function () {
        if (!activeSupportVisit) return;
        endSupportBtn.disabled = true;
        try {
          await api('/support/end', {
            shopId: activeSupportVisit.shopId,
            operationId: activeSupportVisit.operationId
          });
          showBanner('Ended Read-Only Support Visit for ' + (activeSupportVisit.businessName || activeSupportVisit.shopId) + '.', 'ok');
          activeSupportVisit = null;
          renderSupportBar();
        } catch (e) {
          showBanner('Could not end support visit: ' + e.message, 'err');
        } finally {
          endSupportBtn.disabled = false;
        }
      });

      document.getElementById('freeze-shop-btn').addEventListener('click', async function (ev) {
        var shopId = document.getElementById('sec-shop-id').value.trim();
        var reason = document.getElementById('sec-reason').value.trim() || 'Suspended by Super Admin';
        if (!shopId) return showBanner('Enter a valid Shop ID first.', 'err');
        ev.currentTarget.disabled = true;
        try {
          var out = await api('/shops/freeze', { shopId: shopId, reason: reason });
          showBanner('Shop ' + out.shopId + ' frozen (Epoch ' + out.securityEpoch + '). All sessions & trusted devices revoked.', 'ok');
          await load();
        } catch (e) {
          showBanner('Freeze failed: ' + e.message, 'err');
        } finally {
          ev.currentTarget.disabled = false;
        }
      });

      document.getElementById('unfreeze-shop-btn').addEventListener('click', async function (ev) {
        var shopId = document.getElementById('sec-shop-id').value.trim();
        var reason = document.getElementById('sec-reason').value.trim() || 'Re-enabled by Super Admin';
        if (!shopId) return showBanner('Enter a valid Shop ID first.', 'err');
        ev.currentTarget.disabled = true;
        try {
          var out = await api('/shops/unfreeze', { shopId: shopId, reason: reason });
          showBanner('Shop ' + out.shopId + ' unfrozen. Owner must sign in with Google to trust devices again.', 'ok');
          await load();
        } catch (e) {
          showBanner('Unfreeze failed: ' + e.message, 'err');
        } finally {
          ev.currentTarget.disabled = false;
        }
      });

      document.getElementById('recover-owner-btn').addEventListener('click', async function (ev) {
        var shopId = document.getElementById('sec-shop-id').value.trim();
        var newGmail = document.getElementById('rec-new-gmail').value.trim();
        var reason = document.getElementById('rec-reason').value.trim() || 'Owner account recovery';
        if (!shopId || !newGmail) return showBanner('Enter both Shop ID and replacement @gmail.com address.', 'err');
        ev.currentTarget.disabled = true;
        try {
          var out = await api('/shops/recover-owner', { shopId: shopId, newGmail: newGmail, reason: reason });
          showBanner('Owner Gmail recovered to ' + out.newGmail + ' (Epoch ' + out.securityEpoch + ').', 'ok');
          document.getElementById('rec-new-gmail').value = '';
          await load();
        } catch (e) {
          showBanner('Recovery failed: ' + e.message, 'err');
        } finally {
          ev.currentTarget.disabled = false;
        }
      });

      async function submitPremiumInvoiceGrant(enabled, btn) {
        var shopId = document.getElementById('sec-shop-id').value.trim();
        var daysVal = Number(document.getElementById('grant-days').value || 0);
        var grantType = (document.getElementById('grant-type').value || 'GRANT').trim().toUpperCase();
        var reason = document.getElementById('grant-reason').value.trim();
        if (!shopId) return showBanner('Enter a valid Shop ID first.', 'err');
        btn.disabled = true;
        try {
          var out = await api('/shops/feature-grants/set', {
            shopId: shopId,
            featureKey: 'invoices.premium',
            enabled: enabled,
            grantType: grantType || 'GRANT',
            days: enabled && daysVal > 0 ? daysVal : null,
            reason: reason
          });
          showBanner((enabled ? 'Unlocked' : 'Revoked') + ' Premium Invoices for ' + (out.businessName || out.shopId) + '.', 'ok');
          await load();
        } catch (e) {
          showBanner('Permission grant failed: ' + e.message, 'err');
        } finally {
          btn.disabled = false;
        }
      }

      document.getElementById('grant-premium-invoice-btn').addEventListener('click', function (ev) {
        submitPremiumInvoiceGrant(true, ev.currentTarget);
      });
      document.getElementById('revoke-premium-invoice-btn').addEventListener('click', function (ev) {
        submitPremiumInvoiceGrant(false, ev.currentTarget);
      });

      refreshBtn.addEventListener('click', load);
      load();
    })();
  </script>
</body>
</html>`;
}

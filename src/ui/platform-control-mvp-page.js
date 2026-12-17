/**
 * Protected Control Center MVP Approval Queue & Shop Security/Recovery HTML workspace
 * (served at GET /control). Origin-agnostic (same-origin /api/platform/*),
 * mobile-friendly, zero hardcoded hostnames.
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderPlatformControlMvpHtml({
  provisioningMode = 'pool',
  emailProvider = 'disabled',
} = {}) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>HisabIQ Control Center — Approvals &amp; Recovery MVP</title>
  <style>
    :root { --ink:#111827; --muted:#4b5563; --line:#e5e7eb; --bg:#f8fafc; --card:#ffffff; --accent:#0f766e; --accent-hover:#115e59; --danger:#b91c1c; }
    * { box-sizing:border-box; }
    body { margin:0; font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; color:var(--ink); background:var(--bg); }
    header { background:#fff; border-bottom:1px solid var(--line); padding:16px 20px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:12px; }
    .title-group h1 { margin:0; font-size:18px; }
    .badges { display:flex; gap:8px; flex-wrap:wrap; margin-top:4px; }
    .badge { display:inline-block; padding:2px 8px; border-radius:999px; font-size:11px; font-weight:600; background:#f1f5f9; color:#334155; border:1px solid #cbd5e1; }
    .badge.teal { background:#f0fdfa; color:#0f766e; border-color:#99f6e4; }
    main { max-width:960px; margin:20px auto; padding:0 16px 40px; }
    .tabs { display:flex; gap:8px; flex-wrap:wrap; margin-bottom:16px; }
    .tab { border:1px solid var(--line); background:#fff; color:var(--muted); padding:8px 14px; border-radius:8px; font-weight:600; cursor:pointer; }
    .tab.active { background:var(--accent); color:#fff; border-color:var(--accent); }
    .btn { border:1px solid var(--line); background:#fff; color:var(--ink); padding:8px 12px; border-radius:8px; font-weight:600; cursor:pointer; }
    .btn.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
    .btn.primary:hover { background:var(--accent-hover); }
    .btn.danger { background:#fff; border-color:#fecaca; color:var(--danger); }
    .btn.danger:hover { background:#fef2f2; }
    .btn:disabled { opacity:0.6; cursor:not-allowed; }
    .banner { margin-bottom:16px; padding:12px 14px; border-radius:8px; font-size:13px; border:1px solid var(--line); background:#fff; }
    .banner.ok { background:#ecfdf5; border-color:#a7f3d0; color:#065f46; }
    .banner.err { background:#fef2f2; border-color:#fecaca; color:var(--danger); }
    .list { display:grid; gap:12px; }
    .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px; display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px; }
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
        <span class="badge">Email Provider: ${escapeHtml(emailProvider)}</span>
      </div>
    </div>
    <div class="actions">
      <a class="btn" href="/">Platform Admin Home</a>
      <button id="refresh-btn" class="btn" type="button">Refresh</button>
    </div>
  </header>
  <main>
    <div class="tabs" role="tablist">
      <button class="tab active" data-filter="PENDING" type="button">Pending Approvals</button>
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
            <label for="grant-notes">Grant Reason / Notes</label>
            <input id="grant-notes" type="text" maxlength="250" placeholder="e.g. Paid annual premium invoice add-on">
          </div>
        </div>
        <div class="actions" style="margin-top:12px">
          <button id="grant-invoice-btn" class="btn primary" type="button">Grant Premium Invoices</button>
          <button id="revoke-invoice-btn" class="btn danger" type="button">Revoke Premium Invoices</button>
        </div>
        <div id="feature-grants-list" class="list" style="margin-top:12px"></div>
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
        bannerEl.textContent = text;
        bannerEl.className = 'banner ' + (kind || '');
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
        if (res.status === 401) {
          showBanner('Super Admin session required. Please sign in at Platform Admin Home (/) first.', 'err');
          throw new Error('401');
        }
        var data = await res.json().catch(function () { return {}; });
        if (!res.ok) throw new Error(data.message || data.error || String(res.status));
        return data;
      }

      function renderSignups(items) {
        listEl.replaceChildren();
        if (!items.length) {
          var empty = document.createElement('div');
          empty.className = 'empty';
          empty.textContent = 'No signup applications in "' + currentFilter + '" right now.';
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
          meta.textContent =
            'Gmail: ' + item.gmail +
            ' · Mobile: ' + item.mobileKey +
            ' · Status: ' + item.status +
            (item.shopId ? ' · Shop ID: ' + item.shopId : '') +
            (item.reviewNotes ? ' · Note: ' + item.reviewNotes : '');

          info.appendChild(h2);
          info.appendChild(meta);
          card.appendChild(info);

          var actions = document.createElement('div');
          actions.className = 'actions';
          if (item.status === 'PENDING') {
            var approveBtn = document.createElement('button');
            approveBtn.className = 'btn primary';
            approveBtn.type = 'button';
            approveBtn.textContent = 'Approve & Provision D1';
            approveBtn.addEventListener('click', async function () {
              approveBtn.disabled = true;
              rejectBtn.disabled = true;
              try {
                var out = await api('/signups/approve', { signupId: item.signupId });
                var emailNote = out.emailSent ? ' Approval email sent.' : ' (Email provider disabled — share login URL manually.)';
                showBanner('Approved ' + item.businessName + ' (Shop ID: ' + out.shopId + ').' + emailNote, 'ok');
                await load();
              } catch (e) {
                showBanner('Approve failed: ' + e.message, 'err');
                approveBtn.disabled = false;
                rejectBtn.disabled = false;
              }
            });

            var rejectBtn = document.createElement('button');
            rejectBtn.className = 'btn danger';
            rejectBtn.type = 'button';
            rejectBtn.textContent = 'Reject';
            rejectBtn.addEventListener('click', async function () {
              var reason = window.prompt('Optional rejection reason:', 'Incomplete details') || '';
              approveBtn.disabled = true;
              rejectBtn.disabled = true;
              try {
                await api('/signups/reject', { signupId: item.signupId, notes: reason });
                showBanner('Rejected application for ' + item.businessName + '.', 'ok');
                await load();
              } catch (e) {
                showBanner('Reject failed: ' + e.message, 'err');
                approveBtn.disabled = false;
                rejectBtn.disabled = false;
              }
            });

            actions.appendChild(approveBtn);
            actions.appendChild(rejectBtn);
          } else if (item.shopId) {
            var syncBtn = document.createElement('button');
            syncBtn.className = 'btn';
            syncBtn.type = 'button';
            syncBtn.textContent = 'Sync Pool D1';
            syncBtn.addEventListener('click', async function () {
              syncBtn.disabled = true;
              try {
                var synced = await api('/shops/bootstrap-pool-db', { shopId: item.shopId });
                var detail = synced.alreadyInitialized
                  ? 'already initialized (' + synced.bindingKey + ')'
                  : 'bootstrapped ' + synced.statementsExecuted + ' SQL statements (' + synced.bindingKey + ')';
                showBanner('Pool D1 for ' + item.businessName + ': ' + detail + '.', 'ok');
              } catch (e) {
                showBanner('Pool D1 sync failed: ' + e.message, 'err');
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

      function renderGrants(grants) {
        if (!grantsEl) return;
        grantsEl.replaceChildren();
        if (!grants.length) {
          var empty = document.createElement('div');
          empty.className = 'empty';
          empty.textContent = 'No feature permission grants recorded yet.';
          grantsEl.appendChild(empty);
          return;
        }
        grants.forEach(function (g) {
          var row = document.createElement('article');
          row.className = 'card';
          var info = document.createElement('div');
          var title = document.createElement('h2');
          title.textContent = g.featureKey + ' · ' + (g.active ? 'UNLOCKED' : (g.enabled ? 'EXPIRED' : 'REVOKED'));
          var meta = document.createElement('div');
          meta.className = 'meta';
          meta.textContent = 'Shop: ' + g.shopId +
            (g.expiresAtMs ? ' · Expires: ' + new Date(g.expiresAtMs).toISOString().slice(0, 10) : ' · Lifetime') +
            (g.notes ? ' · ' + g.notes : '');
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
            var grantData = await api('/shops/feature-grants/list', shopId ? { shopId: shopId } : {}).catch(function () { return { grants: [] }; });
            renderGrants(Array.isArray(grantData.grants) ? grantData.grants : []);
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

      async function setPremiumInvoiceGrant(enabled, ev) {
        var shopId = document.getElementById('sec-shop-id').value.trim();
        var days = Math.max(0, Number(document.getElementById('grant-days').value || 0));
        var notes = document.getElementById('grant-notes').value.trim();
        if (!shopId) return showBanner('Enter a valid Shop ID first.', 'err');
        ev.currentTarget.disabled = true;
        try {
          var out = await api('/shops/feature-grants/set', {
            shopId: shopId,
            featureKey: 'invoices.premium',
            enabled: enabled,
            durationDays: enabled ? days : 0,
            notes: notes
          });
          showBanner(
            (enabled ? 'Granted' : 'Revoked') + ' Premium Invoices for shop ' + out.shopId +
            (enabled && out.expiresAtMs ? ' (until ' + new Date(out.expiresAtMs).toISOString().slice(0, 10) + ').' : '.'),
            'ok'
          );
          await load();
        } catch (e) {
          showBanner('Permission grant update failed: ' + e.message, 'err');
        } finally {
          ev.currentTarget.disabled = false;
        }
      }
      document.getElementById('grant-invoice-btn').addEventListener('click', function (ev) { setPremiumInvoiceGrant(true, ev); });
      document.getElementById('revoke-invoice-btn').addEventListener('click', function (ev) { setPremiumInvoiceGrant(false, ev); });

      refreshBtn.addEventListener('click', load);
      load();
    })();
  </script>
</body>
</html>`;
}

/**
 * Protected Control Center MVP Approval Queue HTML workspace (served at GET /control).
 * Origin-agnostic (same-origin /api/platform/*), mobile-friendly, zero hardcoded hostnames.
 */
function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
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
  <title>HisabIQ Control Center — Approvals MVP</title>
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
  </style>
</head>
<body>
  <header>
    <div class="title-group">
      <h1>HisabIQ Control Center — Approvals Queue</h1>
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
    </div>
    <div id="status-banner" class="banner" role="status" aria-live="polite" hidden></div>
    <section id="signup-list" class="list"></section>
  </main>
  <script>
    (function () {
      var currentFilter = 'PENDING';
      var listEl = document.getElementById('signup-list');
      var bannerEl = document.getElementById('status-banner');
      var refreshBtn = document.getElementById('refresh-btn');

      function showBanner(text, kind) {
        bannerEl.textContent = text || '';
        bannerEl.className = 'banner' + (kind ? ' ' + kind : '');
        bannerEl.hidden = !text;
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

      function render(items) {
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
                showBanner('Approved ' + out.businessName + ' (Shop ID: ' + out.shopId + ', Mode: ' + out.provisioningMode + (out.poolBinding ? ', Slot: ' + out.poolBinding : '') + ').', 'ok');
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
          }
          card.appendChild(actions);
          listEl.appendChild(card);
        });
      }

      async function load() {
        refreshBtn.disabled = true;
        try {
          var data = await api('/signups/list', { statusFilter: currentFilter });
          render(Array.isArray(data.signups) ? data.signups : []);
        } catch (e) {
          if (e.message !== '401') showBanner('Could not load signups: ' + e.message, 'err');
        } finally {
          refreshBtn.disabled = false;
        }
      }

      document.querySelectorAll('.tab').forEach(function (tab) {
        tab.addEventListener('click', function () {
          document.querySelectorAll('.tab').forEach(function (t) { t.classList.remove('active'); });
          tab.classList.add('active');
          currentFilter = tab.dataset.filter;
          load();
        });
      });
      refreshBtn.addEventListener('click', load);
      load();
    })();
  </script>
</body>
</html>`;
}

#!/usr/bin/env node
import {copyFile,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {buildFrontend} from './build-frontend.mjs';
import {patchServerCall} from './patch-rpc.mjs';
import {patchAuthenticatedShellCall} from './patch-auth-shell.mjs';
import {patchPosV2HiddenVisibility} from './patch-posv2-visibility.mjs';
import {patchM01Accessibility} from './patch-m01-a11y.mjs';
import {installM01ProductsPreviewAssets,patchM01ProductsPreview} from './patch-m01-products-preview.mjs';
import {installOwnerHisabiqParties} from './patch-owner-hisabiq-parties.mjs';
import {installOwnerHisabiqProducts} from './patch-owner-hisabiq-products.mjs';
import {installOwnerHisabiqSettings} from './patch-owner-hisabiq-settings.mjs';
import {installOwnerHisabiqUnitEditor} from './patch-owner-hisabiq-unit-editor.mjs';
import {installOwnerHisabiqPos} from './patch-owner-hisabiq-pos.mjs';
import {patchOwnerSales} from './patch-owner-sales.mjs';
import {patchOwnerBankLedger} from './patch-owner-bank-ledger.mjs';

const ownerNotice='<div id="owner-data-notice" role="status" style="padding:10px 16px;background:var(--color-surface,#fff);color:var(--color-text-muted,#475467);border-bottom:1px solid var(--color-border,#e4e7ec);"></div>';
const ownerSupportActivity="<section id=\"owner-support-activity\" aria-label=\"Owner support activity\" hidden><div class=\"owner-support-title\">Support activity · read-only</div><p>The Super Admin support history for this shop. Only your own business is shown.</p><button type=\"button\" id=\"owner-support-refresh\" aria-controls=\"owner-support-events\">View support activity</button><p id=\"owner-support-status\" role=\"status\" aria-live=\"polite\"></p><ol id=\"owner-support-events\" aria-label=\"Recorded support actions\"></ol></section>";
const ownerSupportCss="<style>#owner-support-activity[hidden]{display:none!important}#owner-support-activity{margin:0;padding:12px 16px;background:#fff;color:#172033;border-bottom:1px solid #e4e7ec;font:14px/1.45 Arial,sans-serif;max-width:100%;overflow-wrap:anywhere}#owner-support-activity .owner-support-title{font-weight:700;margin-bottom:4px}#owner-support-activity p{margin:4px 0 8px;color:#475467}#owner-support-refresh{padding:8px 12px;min-height:36px;border-radius:6px;border:1px solid #1a56db;background:#fff;color:#123fae;font:inherit;cursor:pointer}#owner-support-refresh:focus-visible{outline:2px solid #1a56db;outline-offset:3px}#owner-support-refresh:disabled{opacity:.65;cursor:wait}#owner-support-events{padding-left:22px;margin:10px 0 0;max-width:100%}#owner-support-events li{padding:5px 0;overflow-wrap:anywhere}</style>";
const ownerLogin=`<div id="loginOverlay" class="login-overlay" hidden>
  <div class="login-card"><div class="login-brand">SherERP Cloud</div>
    <h2 class="login-title">Owner session required</h2>
    <p>Your session could not be restored. Sign in again to continue.</p>
    <a href="/">Return to Owner sign-in</a>
  </div>
</div>`;

export function patchOwnerApp(html){
  if(typeof html!=='string')throw new TypeError('Missing compiled ERP frontend');
  const overlay=/<div id="loginOverlay" class="login-overlay" hidden>[\s\S]*?\n<\/div>/g;
  const overlays=[...html.matchAll(overlay)];
  if(overlays.length!==1)throw new Error('Expected exactly one original staff login form');
  if(html.includes('id="owner-data-notice"'))throw new Error('Owner ERP notice already installed');
  const app='<div id="app" style="visibility:hidden;">';
  const main='<div class="main">\n      <header class="topbar">';
  if(html.split(app).length!==2||html.split(main).length!==2)throw new Error('Original ERP app shell boundary changed');
  html=html.replace(app,'<div id="app" style="visibility:hidden;" data-hisabiq-design-system>').replace(overlay,ownerLogin).replace(main,'<div class="main">\n      '+ownerNotice+'\n      '+ownerSupportActivity+'\n      <header class="topbar">');

  const start='  function bootstrapSession_() {';
  const next='\n  function wireLoginForm_() {';
  const a=html.indexOf(start),b=html.indexOf(next,a);
  if(a<0||b<0||html.indexOf(start,a+start.length)>=0)throw new Error('Owner session bootstrap boundary changed');
  const bootstrap=`  function ownerSupportActivityInit_(session) {
    var panel = document.getElementById('owner-support-activity');
    var button = document.getElementById('owner-support-refresh');
    var status = document.getElementById('owner-support-status');
    var list = document.getElementById('owner-support-events');
    if (!panel || !button || !status || !list) return;
    panel.hidden = session.supportAuditEnabled !== true;
    list.replaceChildren();
    status.textContent = '';
    if (panel.hidden || button.dataset.wired === 'yes') return;
    button.dataset.wired = 'yes';
    button.addEventListener('click', async function () {
      button.disabled = true;
      list.replaceChildren();
      status.textContent = 'Checking your shop support activity…';
      try {
        var response = await fetch('/api/owner/support/audit', {
          method:'GET',credentials:'same-origin',cache:'no-store',
          signal:AbortSignal.timeout(8000)
        });
        if (response.status === 401) {
          panel.hidden = true;
          status.textContent = 'Sign in again to view support activity.';
          return;
        }
        if (!response.ok) throw new Error('Audit is not available');
        var body = await response.json();
        if (!body || !Array.isArray(body.events) || body.events.length > 50)
          throw new Error('Invalid support audit');
        var items = [];
        for (var row of body.events) {
          if (!row || !['START','READ','END'].includes(row.eventType) ||
              !Number.isSafeInteger(row.eventAtMs) || row.eventAtMs <= 0 ||
              typeof row.reason !== 'string' || row.reason.length > 180 ||
              typeof row.operationId !== 'string' ||
              row.actor !== 'Platform Super Admin') throw new Error('Invalid support event');
          var stamp = new Date(row.eventAtMs);
          if (!Number.isFinite(stamp.getTime())) throw new Error('Invalid event time');
          var li = document.createElement('li');
          li.textContent = row.eventType + ' · ' + stamp.toLocaleString() +
            ' · ' + row.reason + ' · Platform Super Admin';
          items.push(li);
        }
        list.replaceChildren(...items);
        status.textContent = items.length ? 'Recent support activity for this shop:' :
          'No support activity recorded.';
      } catch {
        list.replaceChildren();
        status.textContent = 'Support activity is temporarily unavailable.';
      } finally {
        button.disabled = false;
      }
    });
  }

  function bootstrapSession_() {
    fetch('/api/owner/auth/session', {credentials:'same-origin',cache:'no-store'})
      .then(function (response) {
        if (!response.ok) throw new Error('Owner session unavailable');
        return response.json();
      })
      .then(function (session) {
        if (!session || session.role !== 'Owner' ||
            typeof session.shopId !== 'string' ||
            !/^[0-9a-f-]{36}$/.test(session.shopId) ||
            typeof session.dashboard?.displayName !== 'string') {
          throw new Error('Invalid Owner session');
        }
        document.getElementById('owner-data-notice').textContent =
          'Shop storage verified at sign-in.';
        ownerSupportActivityInit_(session);
        window.__ownerAnalyticsEnabled = session.analyticsEnabled === true;
        window.__ownerSettingsEnabled = session.settingsEnabled === true;
        window.__ownerProductsMasterEnabled = session.productsMasterEnabled === true;
        window.__ownerPosDraftsEnabled = session.posDraftsEnabled === true;
        window.__ownerBankCashEnabled = session.bankCashEnabled === true;
        window.__ownerExpenseFinanceEnabled = session.expenseFinanceEnabled === true;
        window.__ownerPartyCounterEnabled = session.partyCounterEnabled === true;
        window.__ownerPartiesEnabled = session.partiesEnabled === true;
        window.__ownerSupplierCashPayEnabled = session.supplierCashPayEnabled === true;
        window.__ownerReturnsEditsEnabled = session.returnsEditsEnabled === true;
        window.__ownerStaffVendorsEnabled = session.staffVendorsEnabled === true;
        window.__ownerDeleteEngineEnabled = session.deleteEngineEnabled === true;
        onAuthenticated_({role:'Owner',shopId:session.shopId,shopName:session.dashboard.displayName,
          user:{id:session.shopId,name:session.dashboard.displayName,mobile:'',role:'Owner'}});
      })
      .catch(function () { window.location.replace('/'); });
  }
`;
  html=html.slice(0,a)+bootstrap+html.slice(b);

  const authStart='  function onAuthenticated_(payload) {';
  const authEnd='\n  function doLogout_() {';
  const c=html.indexOf(authStart),d=html.indexOf(authEnd,c);
  if(c<0||d<0||html.indexOf(authStart,c+authStart.length)>=0)throw new Error('Original authenticated handler changed');
  const authenticated=`  function onAuthenticated_(payload) {
    if (!payload || payload.role !== 'Owner' || typeof payload.shopId !== 'string' ||
        !payload.user || payload.user.role !== 'Owner') throw new Error('Invalid Owner session');
    authToken = '';
    currentUser = payload.user;
    allowedModules = null;
    userPermissions = null;
    hideLogin_();
    return loadAppShell_();
  }
`;
  html=html.slice(0,c)+authenticated+html.slice(d);

  const shellGuard="    if (!authToken) return Promise.reject(new Error('Session required'));\n";
  if(html.split(shellGuard).length!==2)throw new Error('Compiled Owner shell auth guard changed');
  html=html.replace(shellGuard,'');

  const rpcStart='  function serverCall(fnName) {';
  const rpcEnd='  // ---------------- 6. Shared across every page ----------------';
  const e=html.indexOf(rpcStart),f=html.indexOf(rpcEnd,e);
  if(e<0||f<0||html.indexOf(rpcStart,e+rpcStart.length)>=0)throw new Error('Original RPC wrapper changed');
  const rpc=`  var ownerProductsEnabled = false;
  var ownerProductSaveInProgress = false;
  var ownerProductPendingSave = null;

  function saveOwnerProduct_(payload) {
    if (!ownerProductsEnabled || prodState.addSource !== 'products') {
      return Promise.reject(new Error('Product creation is available from the Products page.'));
    }
    if (ownerProductSaveInProgress) return Promise.reject(new Error('Product save is in progress.'));
    var extras = typeof window.__hisabiqCollectProductExtras_ === 'function'
      ? window.__hisabiqCollectProductExtras_()
      : null;
    var effectiveStock = payload.stock;
    if (window.__ownerProductsMasterEnabled === true && extras && extras.unitConfig &&
        extras.openingStock !== null && extras.openingStock !== undefined) {
      effectiveStock = String(extras.openingStock);
    }
    var hasOpeningStock = window.__ownerProductsMasterEnabled === true &&
      effectiveStock !== undefined && effectiveStock !== null &&
      String(effectiveStock).trim() !== '' && Number(effectiveStock) > 0;
    var hasRichMetadata = window.__ownerProductsMasterEnabled === true &&
      Boolean((extras && (extras.nameBn || extras.unitConfig)) || hasOpeningStock);
    var effectivePayload = hasRichMetadata
      ? Object.assign({}, payload, {
          stock: String(effectiveStock ?? '0'),
          nameBn: extras?.nameBn || '',
          unitConfig: extras?.unitConfig || null,
        })
      : payload;
    var endpoint = hasRichMetadata ? '/api/owner/products/create' : '/api/owner/catalog';
    var fingerprint = endpoint + '|' + JSON.stringify(effectivePayload);
    if (ownerProductPendingSave?.fingerprint !== fingerprint) {
      ownerProductPendingSave = {fingerprint:fingerprint,endpoint:endpoint,body:JSON.stringify({
        ...effectivePayload,operationId:crypto.randomUUID()
      })};
    }
    ownerProductSaveInProgress = true;
    var save = document.getElementById('prodSaveBtn');
    save.disabled = true;
    var uncertain = 'Could not confirm save. Retry Save Product.';
    return fetch(ownerProductPendingSave.endpoint, {method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json'},body:ownerProductPendingSave.body
    }).catch(function () { throw new Error(uncertain); }).then(async function (response) {
      var result = await response.json().catch(function () { throw new Error(uncertain); });
      if (response.status >= 500) throw new Error(uncertain);
      if (!response.ok) throw new Error(result.message || 'Product save is unavailable.');
      if (result.success !== true || typeof result.data?.id !== 'string') throw new Error(uncertain);
      ownerProductPendingSave = null;
      return result.data;
    }).finally(function () {
      ownerProductSaveInProgress = false;
      save.disabled = false;
    });
  }

  function setOwnerProductsMode_(operational) {
    ownerProductsEnabled = operational;
    var add = document.getElementById('prodAddBtn');
    add.hidden = !operational;
    if (operational) add.style.removeProperty('display');
    else add.style.setProperty('display','none','important');
    document.documentElement.toggleAttribute('data-owner-clean-products', operational);
    document.querySelector('#prodTable [data-sort-key="purchasePrice"]').firstChild.textContent =
      operational ? 'Purchase price ' : 'Saved purchase price ';
    document.querySelector('#prodTable [data-sort-key="stockQty"]').firstChild.textContent =
      operational ? 'Opening stock ' : 'Stock at backup ';
  }

  var ownerCustomerSaving = false;
  var ownerCustomerPendingSave = null;
  // Reuse the original Customer modal + its POS onSaved callback. A failed or
  // uncertain POST reuses exactly the same operationId and payload on retry.
  function saveOwnerCustomer_(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      return Promise.reject(new Error('Customer details are required.'));
    if (Object.keys(payload).some(function(key){
      return !['name','phone','fatherName','relationType','address','notes',
        'openingBalance','openingBalanceReason'].includes(key);
    }) || (payload.openingBalanceReason && String(payload.openingBalanceReason).trim()))
      return Promise.reject(new Error('Historical Customer balance editing is not connected.'));
    if (![0,'0','0.0','0.00'].includes(payload.openingBalance))
      return Promise.reject(new Error('New Customers must start with zero opening balance.'));
    if (ownerCustomerSaving)
      return Promise.reject(new Error('Customer save is already in progress.'));
    var value={name:payload.name,phone:payload.phone,fatherName:payload.fatherName,
      relationType:payload.relationType,address:payload.address,notes:payload.notes,
      openingBalance:'0'};
    var fingerprint=JSON.stringify(value);
    if (ownerCustomerPendingSave && ownerCustomerPendingSave.fingerprint!==fingerprint)
      return Promise.reject(new Error('A previous Customer save may have succeeded. Retry unchanged or refresh.'));
    if (!ownerCustomerPendingSave)
      ownerCustomerPendingSave={fingerprint:fingerprint,
        body:JSON.stringify({...value,operationId:crypto.randomUUID()})};
    ownerCustomerSaving=true;
    var button=document.getElementById('custSaveBtn');
    if(button)button.disabled=true;
    var uncertain='Customer save status is unknown. Retry unchanged to confirm; your cart is preserved.';
    return fetch('/api/owner/customers',{method:'POST',credentials:'same-origin',
      cache:'no-store',headers:{'Content-Type':'application/json'},
      body:ownerCustomerPendingSave.body})
      .catch(function(){throw new Error(uncertain);})
      .then(async function(response){
        var result=await response.json().catch(function(){throw new Error(uncertain);});
        if(response.status>=500)throw new Error(uncertain);
        if(!response.ok){
          if(response.status===400)ownerCustomerPendingSave=null;
          throw new Error(result.message||'Customer save is unavailable.');
        }
        if(result.success!==true||typeof result.data?.id!=='string'||
           !/^CUS-[0-9]{6,}$/.test(result.data.id))throw new Error(uncertain);
        ownerCustomerPendingSave=null;
        return result.data;
      }).finally(function(){
        ownerCustomerSaving=false;
        if(button)button.disabled=false;
      });
  }

  var ownerSupplierSaveInProgress = false;
  var ownerSupplierPendingSave = null;

  function saveOwnerSupplier_(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      return Promise.reject(new Error('Supplier is required.'));
    // The preserved Supplier form includes an opening-balance edit reason,
    // which is not part of the clean-Shop create contract. Do not pass it to
    // the strict D1 endpoint or silently drop a nonempty historical reason.
    if (Object.keys(payload).some(function (key) {
      return !['name','phone','address','notes','openingBalance','openingBalanceReason'].includes(key);
    }) || (payload.openingBalanceReason != null &&
      (typeof payload.openingBalanceReason !== 'string' || payload.openingBalanceReason.trim())))
      return Promise.reject(new Error('Historical opening balances are not connected.'));
    if (ownerSupplierSaveInProgress) return Promise.reject(new Error('Supplier save is in progress.'));
    var fingerprint = JSON.stringify(payload);
    if (ownerSupplierPendingSave?.fingerprint !== fingerprint) {
      ownerSupplierPendingSave = {fingerprint:fingerprint,body:JSON.stringify({
        name:payload.name,phone:payload.phone,address:payload.address,
        notes:payload.notes,openingBalance:payload.openingBalance,
        operationId:crypto.randomUUID()
      })};
    }
    ownerSupplierSaveInProgress = true;
    var saveButton = document.getElementById('supSaveBtn');
    if (saveButton) saveButton.disabled = true;
    var uncertain = 'Could not confirm supplier save. Retry Save Supplier.';
    return fetch('/api/owner/suppliers',{method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json'},body:ownerSupplierPendingSave.body
    }).catch(function () { throw new Error(uncertain); }).then(async function (response) {
      var result = await response.json().catch(function () { throw new Error(uncertain); });
      if (response.status >= 500) throw new Error(uncertain);
      if (!response.ok) throw new Error(result.message || 'Supplier save is unavailable.');
      if (result.success !== true || typeof result.data?.id !== 'string') throw new Error(uncertain);
      ownerSupplierPendingSave = null;
      return result.data;
    }).finally(function () {
      ownerSupplierSaveInProgress = false;
      if (saveButton) saveButton.disabled = false;
    });
  }

  // Original paySupplier RPC: bounded same-day Cash only, replay-safe.
  // Bank, discounts and historical entries stay deliberately unavailable.
  var ownerSupplierCashPendingSave = null;
  var ownerSupplierCashSaving = false;
  function saveOwnerSupplierCash_(supplierId,amount,method,bankId,notes,date,reason,discount,discountReason) {
    if(typeof supplierId!=='string'||!/^SUP-[0-9]{6,}$/.test(supplierId))
      return Promise.reject(new Error('Invalid Supplier ID.'));
    if(method!=='Cash'||bankId||reason||Number(discount)!==0||discountReason)
      return Promise.reject(new Error('Only Cash supplier payment without a discount or Bank is connected.'));
    if(typeof amount!=='string'||!/^(?:0|[1-9][0-9]{0,8})(?:\\.[0-9]{1,2})?$/.test(amount))
      return Promise.reject(new Error('Enter a valid Cash payment amount.'));
    if(date!==new Date(Date.now()+21600000).toISOString().slice(0,10))
      return Promise.reject(new Error('Only today’s Cash supplier payment is connected.'));
    if(ownerSupplierCashSaving)
      return Promise.reject(new Error('Supplier payment is already saving.'));
    var payload={supplierId:supplierId,amount:amount,paymentMethod:'Cash',
      bankAccountId:'',notes:notes||'',date:date,backdatedReason:''};
    var fingerprint=JSON.stringify(payload);
    if(ownerSupplierCashPendingSave?.fingerprint!==undefined &&
       ownerSupplierCashPendingSave.fingerprint!==fingerprint)
      return Promise.reject(new Error('Previous payment may have been saved. Reload the Supplier ledger before changing it.'));
    if(!ownerSupplierCashPendingSave)
      ownerSupplierCashPendingSave={fingerprint:fingerprint,
        body:JSON.stringify({operationId:crypto.randomUUID(),payload:payload})};
    ownerSupplierCashSaving=true;
    return ownerPurchasePost_('/api/owner/suppliers/'+supplierId+'/cash-pay',
      ownerSupplierCashPendingSave.body,
      'Could not confirm Cash payment. Retry Pay unchanged to check the same operation.')
      .then(function(result){
        if(!result || typeof result.paymentId!=='string' ||
           result.supplierId!==supplierId || !Number.isFinite(result.currentDue))
          throw new Error('Could not verify saved Supplier payment. Retry unchanged.');
        ownerSupplierCashPendingSave=null;
        return result;
      }).finally(function(){ownerSupplierCashSaving=false;});
  }

  var ownerPurchasePendingSave = null;
  var ownerPurchaseSaveInProgress = false;
  var ownerCashPendingAction = null;

  function ownerPurchasePost_(path,body,uncertain) {
    return fetch(path,{method:'POST',credentials:'same-origin',cache:'no-store',
      headers:{'Content-Type':'application/json'},body:body
    }).catch(function () { throw new Error(uncertain); }).then(async function (response) {
      var payload = await response.json().catch(function () { throw new Error(uncertain); });
      if (response.status >= 500) throw new Error(uncertain);
      if (!response.ok || payload.success !== true) {
        throw new Error(payload.message || 'Business transaction unavailable.');
      }
      return payload.data;
    });
  }

  function saveOwnerCreditPurchase_(payload) {
    if (ownerPurchaseSaveInProgress) return Promise.reject(new Error('Purchase is already saving.'));
    var fingerprint = JSON.stringify(payload);
    if (ownerPurchasePendingSave?.fingerprint !== fingerprint) {
      ownerPurchasePendingSave={fingerprint:fingerprint,body:JSON.stringify({
        operationId:crypto.randomUUID(),payload:payload
      })};
    }
    ownerPurchaseSaveInProgress=true;
    var btn=document.getElementById('purSubmitBtn');
    if (btn) btn.disabled=true;
    return ownerPurchasePost_('/api/owner/purchases',ownerPurchasePendingSave.body,
      'Could not confirm the purchase. Retry Complete Purchase to check the same operation.')
      .then(function (result) {
        if (!result || typeof result.purchaseId !== 'string')
          throw new Error('Could not confirm purchase. Retry Complete Purchase.');
        ownerPurchasePendingSave=null;
        return result;
      }).finally(function () {
        ownerPurchaseSaveInProgress=false;
        if(btn)btn.disabled=false;
      });
  }

  // One read-only, Owner-authorized physical cash carry suggestion.
  // Never assume a previous drawer was emptied without a cash movement.
  function ownerNextOpeningCash_() {
    return fetch('/api/owner/cash-session/next-opening',{
      method:'GET',credentials:'same-origin',cache:'no-store'
    }).then(function(response) {
      return response.json().then(function(body){
        if(!response.ok || body.success!==true ||
            !Number.isFinite(Number(body.data?.openingCash)) ||
            Number(body.data.openingCash)<0)
          throw new Error('Cannot verify the previous counted cash. Reload Cash Session.');
        return Number(body.data.openingCash);
      });
    });
  }

  // The original Cash Session topbar opens a dialog without a new RPC
  // method. Add one private, read-only count suggestion on that same click,
  // instead of depending on a separate asynchronous summary response path.
  // This preserves the legacy event handlers and never overwrites edits.
  document.addEventListener('DOMContentLoaded',function(){
    var toggle=document.getElementById('cashSessionToggleBtn');
    if(!toggle)return;
    toggle.addEventListener('click',function(){
      if(typeof posState==='undefined'||posState.activeSession)return;
      var field=document.getElementById('posOpeningCash');
      if(!field)return;
      var before=field.value;
      ownerNextOpeningCash_().then(function(opening){
        if(field.value===before)field.value=opening.toFixed(2);
      }).catch(function(error){
        showToast(error.message||'Unable to verify previous drawer cash.','error');
      });
    });
  });

  function ownerCashAction_(type,amount,notes) {
    var path=type==='startCashSession'?'/api/owner/cash-session/start':'/api/owner/cash-session/close';
    var intent={operationId:crypto.randomUUID(),notes:notes||''};
    if(type==='startCashSession')intent.openingCash=amount;
    else intent.countedCash=amount;
    var fingerprint=type+JSON.stringify({amount,notes});
    if(ownerCashPendingAction?.fingerprint!==fingerprint)
      ownerCashPendingAction={fingerprint:fingerprint,body:JSON.stringify(intent)};
    return ownerPurchasePost_(path,ownerCashPendingAction.body,
      'Could not confirm Cash Session. Retry the same action.')
      .then(function (result) {ownerCashPendingAction=null;return result;});
  }

  function closeOwnerProductName_() {
    closeModal('prodManageListModal');
    document.getElementById(prodManageListMode_ === 'category'
      ? 'prodManageCategoriesBtn' : 'prodManageUnitsBtn').focus();
  }

  document.getElementById('prodManageListModal').addEventListener('keydown', function (event) {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeOwnerProductName_();
    } else if (event.key === 'Enter' && event.target.id === 'prodManageListNewName') {
      event.preventDefault();
      document.getElementById('prodManageListAddBtn').click();
    } else if (event.key === 'Tab') {
      var controls = Array.from(event.currentTarget.querySelectorAll('button,input'))
        .filter(function (el) { return !el.disabled && el.getClientRects().length > 0; });
      var from = event.shiftKey ? controls.at(0) : controls.at(-1);
      var to = event.shiftKey ? controls.at(-1) : controls.at(0);
      if (event.target === from && to) {
        event.preventDefault();
        to.focus();
      }
    }
  });

  // Source POS still calls completeSale(authToken,payload). Only this
  // private Owner adapter can submit the narrowly authorized real cash MVP.
  // An uncertain response MUST retry the identical payload and operation ID.
  var ownerSalePendingSave = null;
  var ownerSaleSaveInProgress = false;

  function saveOwnerCashSale_(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      return Promise.reject(new Error('Invalid POS checkout.'));
    if (ownerSaleSaveInProgress)
      return Promise.reject(new Error('Sale already saving.'));
    var fingerprint=JSON.stringify(payload);
    if (ownerSalePendingSave && ownerSalePendingSave.fingerprint!==fingerprint)
      return Promise.reject(new Error('Previous checkout changed. Reload and review the original sale before posting again.'));
    if (!ownerSalePendingSave) {
      ownerSalePendingSave={fingerprint:fingerprint,body:JSON.stringify({
        operationId:payload.operationId || crypto.randomUUID(),payload:payload
      })};
    }
    ownerSaleSaveInProgress=true;
    return ownerPurchasePost_('/api/owner/pos/sales',ownerSalePendingSave.body,
      'Could not confirm the Sale. Retry Complete Sale unchanged to check the same transaction.')
      .then(function(invoice){
        if(!invoice || typeof invoice.invoiceId!=='string' || !Array.isArray(invoice.items))
          throw new Error('Could not confirm saved invoice. Retry unchanged checkout.');
        ownerSalePendingSave=null;
        return invoice;
      }).finally(function(){ownerSaleSaveInProgress=false;});
  }

  var ownerReturnPendingSave = null;
  var ownerReturnSaveInProgress = false;

  function saveOwnerCashReturn_(payload) {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      return Promise.reject(new Error('Invalid Sales Return.'));
    if (ownerReturnSaveInProgress)
      return Promise.reject(new Error('Return already saving.'));
    var fingerprint=JSON.stringify(payload);
    if (ownerReturnPendingSave && ownerReturnPendingSave.fingerprint!==fingerprint)
      return Promise.reject(new Error('Previous refund changed. Reload the original invoice before posting again.'));
    if (!ownerReturnPendingSave) {
      ownerReturnPendingSave={fingerprint:fingerprint,body:JSON.stringify({
        operationId:payload.operationId || crypto.randomUUID(),payload:payload
      })};
    }
    ownerReturnSaveInProgress=true;
    return ownerPurchasePost_('/api/owner/returns',ownerReturnPendingSave.body,
      'Could not confirm the Return. Retry Complete Return unchanged to check the same transaction.')
      .then(function(result){
        if (!result || typeof result.returnId!=='string' ||
            !Number.isFinite(Number(result.totalReturnAmount)))
          throw new Error('Could not confirm saved Return. Retry unchanged.');
        ownerReturnPendingSave=null;
        return result;
      }).finally(function(){ownerReturnSaveInProgress=false;});
  }

  function supplierDisplayAmount_(paisa) {
    if (!Number.isSafeInteger(paisa)) throw new Error('Supplier purchase ledger is unavailable.');
    var amount = paisa / 100;
    // The original ledger uses Intl with at most two decimals. Verify its displayed minor units.
    var decimal = amount.toLocaleString('en-US', {useGrouping:false,minimumFractionDigits:2,maximumFractionDigits:2});
    if (BigInt(decimal.replace('.', '')) !== BigInt(paisa))
      throw new Error('The supplier ledger cannot display this amount accurately.');
    return amount;
  }

  var ownerSalesReturnEnabled = false;
  async function readOwnerSales_(path, list) {
    var unavailable = 'Sales history could not be read. Retry or contact your administrator.';
    var response = await fetch(path, {credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(10000)})
      .catch(function () { throw new Error(unavailable); });
    if (response.status === 401) throw new Error('Your session expired. Sign in again.');
    var result = await response.json().catch(function () { throw new Error(unavailable); });
    if (!response.ok || result?.success !== true)
      throw new Error(typeof result?.message === 'string' ? result.message : unavailable);
    if (list) {
      if (!Array.isArray(result.data)) throw new Error(unavailable);
      ownerSalesReturnEnabled = result.capabilities?.cashReturns === true;
    }
    return result.data;
  }

  async function postOwnerQuery_(path, payload, unavailable) {
    var response = await fetch(path, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload && typeof payload === 'object' ? payload : {})
    });
    if (response.status === 401) throw new Error('Your session expired. Sign in again.');
    if (response.status === 404) {
      var err404 = new Error('This ERP action is not available yet.');
      err404.code = 'OWNER_RPC_UNAVAILABLE';
      throw err404;
    }
    var result = await response.json().catch(function () { return null; });
    if (!response.ok || result?.success !== true)
      throw new Error(typeof result?.message === 'string' ? result.message : (typeof result?.error === 'string' ? result.error : unavailable));
    return result.data;
  }

  function serverCall(fnName) {
    if (window.__ownerAnalyticsEnabled === true) {
      if (fnName === 'getDayBookTransactions')
        return postOwnerQuery_('/api/owner/daybook/transactions', arguments[2], 'Day Book data is unavailable.');
      if (fnName === 'getSalesReport')
        return postOwnerQuery_('/api/owner/reports/sales', arguments[2], 'Sales report is unavailable.');
      if (fnName === 'getPurchaseReport')
        return postOwnerQuery_('/api/owner/reports/purchase', arguments[2], 'Purchase report is unavailable.');
      if (fnName === 'getCashBankReport')
        return postOwnerQuery_('/api/owner/reports/cash-bank', arguments[2], 'Cash & Bank report is unavailable.');
      if (fnName === 'getProfitReport')
        return postOwnerQuery_('/api/owner/reports/profit', arguments[2], 'Profit report is unavailable.');
      if (fnName === 'getBalanceSheetReport')
        return postOwnerQuery_('/api/owner/reports/balance-sheet', { asOf: arguments[2] }, 'Balance sheet is unavailable.');
    }
    if (window.__ownerSettingsEnabled === true) {
      if (fnName === 'updateSettings')
        return postOwnerQuery_('/api/owner/settings', arguments[2], 'Settings could not be saved.');
      if (fnName === 'uploadInvoiceLogo')
        return postOwnerQuery_('/api/owner/settings/invoice-logo', { base64: arguments[2], mimeType: arguments[3] }, 'Logo upload failed.');
      if (fnName === 'removeInvoiceLogo')
        return postOwnerQuery_('/api/owner/settings/invoice-logo/remove', {}, 'Logo removal failed.');
    }
    if (window.__ownerProductsMasterEnabled === true) {
      if (fnName === 'updateProduct') {
        var updPayload = Object.assign({}, arguments[3] || {});
        if (typeof window.__hisabiqCollectProductExtras_ === 'function') {
          var updExtras = window.__hisabiqCollectProductExtras_();
          if (updExtras) {
            if (updPayload.nameBn === undefined) updPayload.nameBn = updExtras.nameBn || '';
            if (updPayload.unitConfig === undefined && updExtras.hasUnitEditor) updPayload.unitConfig = updExtras.unitConfig;
            if (updExtras.unitConfig && updExtras.openingStock !== null && updExtras.openingStock !== undefined) {
              updPayload.stock = String(updExtras.openingStock);
            }
          }
        }
        return postOwnerQuery_('/api/owner/products/update', { productId: arguments[2], payload: updPayload }, 'Product update failed.');
      }
      if (fnName === 'setProductStatus')
        return postOwnerQuery_('/api/owner/products/status', { productId: arguments[2], status: arguments[3] }, 'Product status update failed.');
      if (fnName === 'adjustStock') {
        var adjBody = arguments[2] && typeof arguments[2] === 'object'
          ? arguments[2]
          : { productId: arguments[2], delta: arguments[3], note: arguments[4] };
        return postOwnerQuery_('/api/owner/products/adjust-stock', adjBody, 'Stock adjustment failed.');
      }
      if (fnName === 'addProductCategory')
        return postOwnerQuery_('/api/owner/products/categories', arguments[2], 'Category save failed.');
      if (fnName === 'updateProductCategory')
        return postOwnerQuery_('/api/owner/products/categories/update', arguments[2], 'Category update failed.');
      if (fnName === 'setProductCategoryStatus')
        return postOwnerQuery_('/api/owner/products/categories/status', { categoryId: arguments[2], status: arguments[3] }, 'Category status update failed.');
      if (fnName === 'deleteProductCategory')
        return postOwnerQuery_('/api/owner/products/categories/delete', { categoryId: arguments[2] }, 'Category delete failed.');
      if (fnName === 'addProductUnit')
        return postOwnerQuery_('/api/owner/products/units', arguments[2], 'Unit save failed.');
      if (fnName === 'updateProductUnit')
        return postOwnerQuery_('/api/owner/products/units/update', arguments[2], 'Unit update failed.');
      if (fnName === 'setProductUnitStatus')
        return postOwnerQuery_('/api/owner/products/units/status', { unitId: arguments[2], status: arguments[3] }, 'Unit status update failed.');
      if (fnName === 'deleteProductUnit')
        return postOwnerQuery_('/api/owner/products/units/delete', { unitId: arguments[2] }, 'Unit delete failed.');
      if (fnName === 'getAllStockLots') {
        var allLotsProd = typeof arguments[2] === 'string' && /^PRD-[0-9]{6,}$/.test(arguments[2]) ? arguments[2] : '';
        return postOwnerQuery_('/api/owner/products/lots/query', { productId: allLotsProd }, 'Stock lots are unavailable.');
      }
      if (fnName === 'getStockHistory') {
        var histParams = arguments[2] && typeof arguments[2] === 'object' ? arguments[2] : {};
        var histProductId = typeof histParams.productId === 'string' && /^PRD-[0-9]{6,}$/.test(histParams.productId) ? histParams.productId : '';
        var histType = typeof histParams.type === 'string' ? histParams.type : '';
        return postOwnerQuery_('/api/owner/products/history/query', { productId: histProductId, type: histType }, 'Stock history is unavailable.');
      }
      if (fnName === 'correctInternalStockLotCost')
        return postOwnerQuery_('/api/owner/products/lots/correct-cost', arguments[2], 'Stock lot cost correction failed.');
      if (fnName === 'correctInternalStockLotCosts')
        return postOwnerQuery_('/api/owner/products/lots/correct-costs', Array.isArray(arguments[2]) ? { entries: arguments[2] } : arguments[2], 'Bulk stock lot cost correction failed.');
    }
    if (window.__ownerPosDraftsEnabled === true) {
      if (fnName === 'saveSalesDraft')
        return postOwnerQuery_('/api/owner/pos/drafts', arguments[2], 'Draft save failed.');
      if (fnName === 'updateSalesDraft')
        return postOwnerQuery_('/api/owner/pos/drafts/update', { draftId: arguments[2], version: arguments[3], payload: arguments[4] }, 'Draft update failed.');
      if (fnName === 'deleteSalesDraft')
        return postOwnerQuery_('/api/owner/pos/drafts/delete', { draftId: arguments[2], version: arguments[3], reason: arguments[4] || '' }, 'Draft delete failed.');
      if (fnName === 'findSalesByPhone')
        return postOwnerQuery_('/api/owner/pos/phone-history', { phone: arguments[2], customerId: arguments[3] || '' }, 'Phone sales history unavailable.');
      if (fnName === 'previewPosInvoiceProfit')
        return postOwnerQuery_('/api/owner/pos/profit-preview', arguments[2], 'Profit preview unavailable.');
    }
    if (window.__ownerBankCashEnabled === true) {
      if (fnName === 'addBankAccount')
        return postOwnerQuery_('/api/owner/bank/accounts', arguments[2], 'Bank account create failed.');
      if (fnName === 'updateBankAccount')
        return postOwnerQuery_('/api/owner/bank/accounts/update', { bankAccountId: arguments[2], payload: arguments[3] }, 'Bank account update failed.');
      if (fnName === 'setBankAccountStatus')
        return postOwnerQuery_('/api/owner/bank/accounts/status', { bankAccountId: arguments[2], status: arguments[3] }, 'Bank status update failed.');
      if (fnName === 'transferBetweenBankAccounts')
        return postOwnerQuery_('/api/owner/bank/transfers', arguments[2], 'Bank transfer failed.');
      if (fnName === 'getBankLedger')
        return postOwnerQuery_('/api/owner/bank/ledger', arguments[2], 'Bank ledger unavailable.');
      if (fnName === 'addBankManualEntry')
        return postOwnerQuery_('/api/owner/bank/ledger/manual', arguments[2], 'Bank manual entry failed.');
      if (fnName === 'reverseBankEntry')
        return postOwnerQuery_('/api/owner/bank/ledger/reverse', { entryId: arguments[2], reason: arguments[3] }, 'Bank reversal failed.');
      if (fnName === 'getCashReconciliationRows')
        return postOwnerQuery_('/api/owner/cash-reconciliation/rows', arguments[2] || {}, 'Cash reconciliation unavailable.');
      if (fnName === 'getCashReconciliationCandidates')
        return postOwnerQuery_('/api/owner/cash-reconciliation/candidates', { sessionId: arguments[2], phase: arguments[3], query: arguments[4] || '' }, 'Cash reconciliation candidates unavailable.');
      if (fnName === 'saveCashReconciliationExplanation')
        return postOwnerQuery_('/api/owner/cash-reconciliation/explain', { sessionId: arguments[2], phase: arguments[3], entryIds: arguments[4] }, 'Cash explanation save failed.');
    }
    if (window.__ownerExpenseFinanceEnabled === true) {
      if (fnName === 'addExpenseCategory')
        return postOwnerQuery_('/api/owner/expenses/categories', arguments[2], 'Expense category save failed.');
      if (fnName === 'updateExpenseCategory')
        return postOwnerQuery_('/api/owner/expenses/categories/update', { categoryId: arguments[2], payload: arguments[3] }, 'Expense category update failed.');
      if (fnName === 'setExpenseCategoryStatus')
        return postOwnerQuery_('/api/owner/expenses/categories/status', { categoryId: arguments[2], status: arguments[3] }, 'Expense category status update failed.');
      if (fnName === 'addExpensePayee')
        return postOwnerQuery_('/api/owner/expenses/payees', arguments[2], 'Expense payee save failed.');
      if (fnName === 'updateExpensePayee')
        return postOwnerQuery_('/api/owner/expenses/payees/update', { payeeId: arguments[2], payload: arguments[3] }, 'Expense payee update failed.');
      if (fnName === 'setExpensePayeeStatus')
        return postOwnerQuery_('/api/owner/expenses/payees/status', { payeeId: arguments[2], status: arguments[3] }, 'Expense payee status update failed.');
      if (fnName === 'addExpense')
        return postOwnerQuery_('/api/owner/expenses', arguments[2], 'Expense save failed.');
      if (fnName === 'getExpenseLedger')
        return postOwnerQuery_('/api/owner/expenses/ledger', arguments[2] || {}, 'Expense ledger unavailable.');
      if (fnName === 'updateExpense')
        return postOwnerQuery_('/api/owner/expenses/update', { expenseId: arguments[2], payload: arguments[3] }, 'Expense update failed.');
      if (fnName === 'addFinancePerson')
        return postOwnerQuery_('/api/owner/finance/persons', arguments[2], 'Finance person save failed.');
      if (fnName === 'updateFinancePerson')
        return postOwnerQuery_('/api/owner/finance/persons/update', { personId: arguments[2], payload: arguments[3] }, 'Finance person update failed.');
      if (fnName === 'setFinancePersonStatus')
        return postOwnerQuery_('/api/owner/finance/persons/status', { personId: arguments[2], status: arguments[3] }, 'Finance person status update failed.');
      if (fnName === 'addFinanceTransaction')
        return postOwnerQuery_('/api/owner/finance/transactions', arguments[2], 'Finance transaction save failed.');
      if (fnName === 'getFinanceLedger')
        return postOwnerQuery_('/api/owner/finance/ledger', arguments[2] || {}, 'Finance ledger unavailable.');
    }
    if (window.__ownerPartyCounterEnabled === true) {
      if (fnName === 'updateCustomer')
        return postOwnerQuery_('/api/owner/customers/update', { customerId: arguments[2], payload: arguments[3] }, 'Customer update failed.');
      if (fnName === 'deleteCustomer')
        return postOwnerQuery_('/api/owner/customers/delete', { customerId: arguments[2], confirmationKey: arguments[3] || '' }, 'Customer delete failed.');
      if (fnName === 'receivePayment')
        return postOwnerQuery_('/api/owner/customers/receive-payment', {
          customerId: arguments[2], amount: arguments[3], method: arguments[4] || 'Cash',
          bankAccountId: arguments[5] || '', note: arguments[6] || '', payDate: arguments[7] || '',
          discountAmount: arguments[9] || 0, allocatedInvoiceId: arguments[11] || ''
        }, 'Customer payment failed.');
      if (fnName === 'refundCustomerAdvance')
        return postOwnerQuery_('/api/owner/customers/refund-advance', {
          customerId: arguments[2], amount: arguments[3], method: arguments[4] || 'Cash',
          bankAccountId: arguments[5] || '', note: arguments[6] || '', payDate: arguments[7] || ''
        }, 'Customer advance refund failed.');
      if (fnName === 'updateSupplier')
        return postOwnerQuery_('/api/owner/suppliers/update', { supplierId: arguments[2], payload: arguments[3] }, 'Supplier update failed.');
      if (fnName === 'setSupplierStatus')
        return postOwnerQuery_('/api/owner/suppliers/status', { supplierId: arguments[2], status: arguments[3] }, 'Supplier status update failed.');
      if (fnName === 'getCustomerLedgerWorkspaceBootstrap')
        return postOwnerQuery_('/api/owner/ledger/customer/workspace', { partyId: arguments[2], pageSize: arguments[3], showCorrections: arguments[4] }, 'Customer ledger unavailable.');
      if (fnName === 'getCustomerLedgerPage')
        return postOwnerQuery_('/api/owner/ledger/customer/page', { partyId: arguments[2], pageSize: arguments[3], cursor: arguments[4] || '', showCorrections: arguments[5] }, 'Customer ledger page unavailable.');
      if (fnName === 'getCustomerLedgerStatement')
        return postOwnerQuery_('/api/owner/ledger/customer/statement', { partyId: arguments[2], from: arguments[3] || '', to: arguments[4] || '' }, 'Customer statement unavailable.');
      if (fnName === 'getSupplierLedgerWorkspaceBootstrap')
        return postOwnerQuery_('/api/owner/ledger/supplier/workspace', { partyId: arguments[2], pageSize: arguments[3], showCorrections: arguments[4] }, 'Supplier ledger unavailable.');
      if (fnName === 'getSupplierLedgerPage')
        return postOwnerQuery_('/api/owner/ledger/supplier/page', { partyId: arguments[2], pageSize: arguments[3], cursor: arguments[4] || '', showCorrections: arguments[5] }, 'Supplier ledger page unavailable.');
      if (fnName === 'getSupplierLedgerStatement')
        return postOwnerQuery_('/api/owner/ledger/supplier/statement', { partyId: arguments[2], from: arguments[3] || '', to: arguments[4] || '' }, 'Supplier statement unavailable.');
    }
    if (window.__ownerReturnsEditsEnabled === true) {
      if (fnName === 'updatePurchase')
        return postOwnerQuery_('/api/owner/purchases/update', { purchaseId: arguments[2], payload: arguments[3] }, 'Purchase update failed.');
      if (fnName === 'searchPurchasesForReturn')
        return postOwnerQuery_('/api/owner/purchase-returns/search', { query: arguments[2] || '' }, 'Purchase search unavailable.');
      if (fnName === 'completePurchaseReturn')
        return postOwnerQuery_('/api/owner/purchase-returns', arguments[2], 'Purchase return failed.');
      if (fnName === 'updateSale')
        return postOwnerQuery_('/api/owner/sales/update', { invoiceId: arguments[2], payload: arguments[3] }, 'Sale update failed.');
      if (fnName === 'searchCustomersForReturn')
        return postOwnerQuery_('/api/owner/returns/search-customers', { query: arguments[2] || '' }, 'Customer search unavailable.');
      if (fnName === 'completeReturnBatch')
        return postOwnerQuery_('/api/owner/returns/batch', arguments[2], 'Batch return failed.');
      if (fnName === 'updateSalesReturn')
        return postOwnerQuery_('/api/owner/returns/update', arguments[2], 'Sales return update failed.');
      if (fnName === 'deleteSalesReturn')
        return postOwnerQuery_('/api/owner/returns/delete', { returnId: arguments[2], reason: arguments[3] || '' }, 'Sales return delete failed.');
    }
    if (window.__ownerStaffVendorsEnabled === true) {
      if (fnName === 'addRole')
        return postOwnerQuery_('/api/owner/roles', arguments[2], 'Role save failed.');
      if (fnName === 'updateRole')
        return postOwnerQuery_('/api/owner/roles/update', { roleId: arguments[2], payload: arguments[3] }, 'Role update failed.');
      if (fnName === 'setRoleStatus')
        return postOwnerQuery_('/api/owner/roles/status', { roleId: arguments[2], status: arguments[3] }, 'Role status update failed.');
      if (fnName === 'deleteRole')
        return postOwnerQuery_('/api/owner/roles/delete', { roleId: arguments[2] }, 'Role delete failed.');
      if (fnName === 'createUser')
        return postOwnerQuery_('/api/owner/users', arguments[2], 'User create failed.');
      if (fnName === 'updateUser')
        return postOwnerQuery_('/api/owner/users/update', { userId: arguments[2], payload: arguments[3] }, 'User update failed.');
      if (fnName === 'resetPassword')
        return postOwnerQuery_('/api/owner/users/reset-password', { userId: arguments[2], password: arguments[3] }, 'Password reset failed.');
      if (fnName === 'setUserStatus')
        return postOwnerQuery_('/api/owner/users/status', { userId: arguments[2], status: arguments[3] }, 'User status update failed.');
      if (fnName === 'deleteUser')
        return postOwnerQuery_('/api/owner/users/delete', { userId: arguments[2] }, 'User delete failed.');
      if (fnName === 'addVendor')
        return postOwnerQuery_('/api/owner/vendors', arguments[2], 'Vendor create failed.');
      if (fnName === 'updateVendor')
        return postOwnerQuery_('/api/owner/vendors/update', { vendorId: arguments[2], payload: arguments[3] }, 'Vendor update failed.');
      if (fnName === 'setVendorStatus')
        return postOwnerQuery_('/api/owner/vendors/status', { vendorId: arguments[2], status: arguments[3] }, 'Vendor status update failed.');
      if (fnName === 'payVendor')
        return postOwnerQuery_('/api/owner/vendors/pay', { vendorId: arguments[2], amount: arguments[3], method: arguments[4] || 'Cash', bankAccountId: arguments[5] || '', note: arguments[6] || '', entryDate: arguments[7] || '' }, 'Vendor payment failed.');
      if (fnName === 'returnProductsToVendor')
        return postOwnerQuery_('/api/owner/vendors/return-products', arguments[2], 'Vendor product return failed.');
      if (fnName === 'giveProductsToVendor')
        return postOwnerQuery_('/api/owner/vendors/give-products', arguments[2], 'Vendor product issue failed.');
      if (fnName === 'receiveVendorPayment')
        return postOwnerQuery_('/api/owner/vendors/receive-payment', { vendorId: arguments[2], amount: arguments[3], method: arguments[4] || 'Cash', bankAccountId: arguments[5] || '', note: arguments[6] || '', entryDate: arguments[7] || '' }, 'Vendor receipt failed.');
      if (fnName === 'receiveProductsFromVendor')
        return postOwnerQuery_('/api/owner/vendors/receive-products', arguments[2], 'Vendor product receipt failed.');
    }
    var ownerEditPostMap = {
      updateCustomerPayment: 'customer-payment',
      updateSupplierPayment: 'supplier-payment',
      updateFinanceTransaction: 'finance-transaction',
      updateVendorPayment: 'vendor-payment',
      updateVendorReceipt: 'vendor-receipt',
      updateVendorReturn: 'vendor-return',
      updateVendorReturnReceived: 'vendor-return-received',
      updateVendorIssue: 'vendor-issue',
      updateVendorIssueMemo: 'vendor-issue-memo',
      updateVendorSourcing: 'vendor-sourcing'
    };
    if (window.__ownerDeleteEngineEnabled === true && Object.hasOwn(ownerEditPostMap, fnName)) {
      return postOwnerQuery_('/api/owner/edit-engine/' + ownerEditPostMap[fnName] + '/update',
        { recordId: arguments[2], payload: arguments[3] }, 'Record update failed.');
    }
    var ownerDeletePostMap = {
      deleteSalesInvoice: 'sale',
      deletePurchase: 'purchase',
      deleteExpense: 'expense',
      deleteExpensePayee: 'expense-payee',
      deleteSupplier: 'supplier',
      deleteProduct: 'product',
      deleteVendor: 'vendor',
      deleteBankTransaction: 'bank',
      deleteCustomerPayment: 'customer-payment',
      deleteSupplierPayment: 'supplier-payment',
      deleteFinanceTransaction: 'finance',
      deleteVendorPayment: 'vendor-payment',
      deleteVendorReceipt: 'vendor-receipt',
      deleteVendorReturn: 'vendor-return',
      deleteVendorReturnReceived: 'vendor-return-received',
      deleteVendorIssue: 'vendor-issue',
      deleteVendorIssueMemo: 'vendor-issue-memo',
      deleteVendorSourcing: 'vendor-sourcing'
    };
    if (window.__ownerDeleteEngineEnabled === true && fnName === 'getDeletedRecords') {
      var delModArg = typeof arguments[2] === 'string' ? arguments[2].trim() : '';
      return postOwnerQuery_('/api/owner/delete-engine/deleted/query', { module: delModArg }, 'Deleted records are unavailable.');
    }
    if (window.__ownerDeleteEngineEnabled === true && fnName === 'deleteDayBookEntry') {
      return postOwnerQuery_('/api/owner/delete-engine/daybook',
        { moduleKey: arguments[2], recordId: arguments[3], reason: arguments[4] || '' }, 'DayBook delete failed.');
    }
    if (window.__ownerDeleteEngineEnabled === true && Object.hasOwn(ownerDeletePostMap, fnName)) {
      var delBody = { recordId: arguments[2], reason: arguments[3] || '' };
      if (fnName === 'deleteProduct' && arguments[4] && typeof arguments[4] === 'object' && arguments[4].clearStock === true) {
        delBody.clearStock = true;
      }
      return postOwnerQuery_('/api/owner/delete-engine/' + ownerDeletePostMap[fnName],
        delBody, 'Record delete failed.');
    }
    if (fnName === 'getSalesManagementList') return readOwnerSales_('/api/owner/sales', true);
    if (fnName === 'getSalesManagementBankAccounts') return readOwnerSales_('/api/owner/sales/bank-accounts');
    if (fnName === 'getSaleDetail') {
      var salesInvoiceId = arguments[2];
      if (typeof salesInvoiceId !== 'string' || !/^INV-[0-9]{6,16}$/.test(salesInvoiceId))
        return Promise.reject(new Error('Enter a valid invoice ID.'));
      return readOwnerSales_('/api/owner/sales/' + salesInvoiceId);
    }
    if (fnName === 'addProduct') return saveOwnerProduct_(arguments[2]);
    if (fnName === 'addCustomerChecked') return saveOwnerCustomer_(arguments[2]);
    if (fnName === 'addSupplier') return saveOwnerSupplier_(arguments[2]);
    if (fnName === 'paySupplier') return saveOwnerSupplierCash_(arguments[2],arguments[3],
      arguments[4],arguments[5],arguments[6],arguments[7],arguments[8],arguments[9],arguments[10]);
    if (fnName === 'createPurchase') return saveOwnerCreditPurchase_(arguments[2]);
    if (fnName === 'completeSale') return saveOwnerCashSale_(arguments[2]);
    if (fnName === 'completeReturn') return saveOwnerCashReturn_(arguments[2]);
    if (fnName === 'startCashSession'||fnName === 'closeCashSession')
      return ownerCashAction_(fnName,arguments[2],arguments[3]);
    var path, method = 'GET';
    if (fnName === 'getAppShellData') path = '/api/owner/app-shell';
    else if (fnName === 'getProductsBootstrap') path = '/api/owner/catalog';
    else if (fnName === 'getCustomersBootstrap') path = '/api/owner/customers';
    else if (fnName === 'getSuppliersBootstrap') path = '/api/owner/suppliers';
    else if (fnName === 'getSupplierDetail') {
      var supplierId = arguments[2];
      if (typeof supplierId !== 'string' || !/^SUP-[0-9]{6}$/.test(supplierId))
        return Promise.reject(new Error('Invalid supplier ID.'));
      path = '/api/owner/suppliers/' + supplierId + '/ledger';
    }
    else if (fnName === 'getPurchaseBootstrap') path = '/api/owner/purchase/bootstrap';
    else if (fnName === 'getPosBootstrap') path = '/api/owner/pos/bootstrap';
    else if (fnName === 'getSalesDraftList') path = '/api/owner/pos/drafts';
    else if (fnName === 'searchInvoicesForReturn') {
      var search=arguments[2];
      if(typeof search!=='string'||!search.trim()||search.length>80)
        return Promise.reject(new Error('Enter an invoice ID or phone number.'));
      path='/api/owner/returns/search/'+encodeURIComponent(search.trim());
    }
    else if (fnName === 'getInvoiceForReturn') {
      var returnInvoice=arguments[2];
      if(typeof returnInvoice!=='string'||!/^INV-[0-9]{6,}$/.test(returnInvoice))
        return Promise.reject(new Error('Invalid Return invoice ID.'));
      path='/api/owner/returns/invoices/'+returnInvoice;
    }
    else if (fnName === 'findInvoice') {
      var invoiceId=arguments[2];
      if(typeof invoiceId!=='string'||!/^INV-[0-9]{6,}$/.test(invoiceId))
        return Promise.reject(new Error('Invalid Invoice ID.'));
      path='/api/owner/pos/invoices/'+invoiceId;
    }
    else if (fnName === 'getPurchaseManagementList') path = '/api/owner/purchases';
    else if (fnName === 'getCashSessionSummary') path = '/api/owner/cash-session';
    else if (fnName === 'getPurchaseDetail') {
      var purchaseId=arguments[2];
      if(typeof purchaseId !== 'string'||!/^PUR-[0-9]{6,}$/.test(purchaseId))
        return Promise.reject(new Error('Invalid Purchase ID.'));
      path='/api/owner/purchases/'+purchaseId;
    }
    else if (window.__ownerAnalyticsEnabled === true && fnName === 'getDashboardStats') path = '/api/owner/dashboard';
    else if (window.__ownerAnalyticsEnabled === true && fnName === 'getDayBookBootstrap') path = '/api/owner/daybook/bootstrap';
    else if (window.__ownerAnalyticsEnabled === true && fnName === 'getReportsBootstrap') path = '/api/owner/reports/bootstrap';
    else if (window.__ownerAnalyticsEnabled === true && fnName === 'getStockReport') path = '/api/owner/reports/stock';
    else if (window.__ownerSettingsEnabled === true && fnName === 'getSettingsBootstrap') path = '/api/owner/settings';
    else if (window.__ownerSettingsEnabled === true && fnName === 'getInvoiceDesignBootstrap') path = '/api/owner/settings/invoice-design';
    else if (window.__ownerProductsMasterEnabled === true && fnName === 'getUnpricedInternalStockLots') path = '/api/owner/products/lots/unpriced';
    else if (window.__ownerProductsMasterEnabled === true && fnName === 'getProductLots') {
      var lotProdId = arguments[2];
      if (typeof lotProdId !== 'string' || !/^PRD-[0-9]{6,}$/.test(lotProdId))
        return Promise.reject(new Error('Invalid Product ID.'));
      path = '/api/owner/products/' + lotProdId + '/lots';
    }
    else if (window.__ownerPosDraftsEnabled === true && (fnName === 'getSalesDraft' || fnName === 'getSalesDraftPreview')) {
      var draftIdArg = arguments[2];
      if (typeof draftIdArg !== 'string' || !/^DRF-[0-9]{6,}$/.test(draftIdArg))
        return Promise.reject(new Error('Invalid Draft ID.'));
      path = '/api/owner/pos/drafts/' + draftIdArg + (fnName === 'getSalesDraftPreview' ? '/preview' : '');
    }
    else if (window.__ownerBankCashEnabled === true && fnName === 'getBankAccountsBootstrap') path = '/api/owner/bank/accounts';
    else if (window.__ownerBankCashEnabled === true && fnName === 'getBankTransferHistory') path = '/api/owner/bank/transfers';
    else if (window.__ownerBankCashEnabled === true && fnName === 'getBankLedgerBootstrap') path = '/api/owner/bank/ledger/bootstrap';
    else if (window.__ownerExpenseFinanceEnabled === true && fnName === 'getExpenseSettingsBootstrap') path = '/api/owner/expenses/settings';
    else if (window.__ownerExpenseFinanceEnabled === true && fnName === 'getExpensePayeesManagement') path = '/api/owner/expenses/payees';
    else if (window.__ownerExpenseFinanceEnabled === true && fnName === 'getExpenseBootstrap') path = '/api/owner/expenses/bootstrap';
    else if (window.__ownerExpenseFinanceEnabled === true && fnName === 'getFinanceBootstrap') path = '/api/owner/finance/bootstrap';
    else if (window.__ownerExpenseFinanceEnabled === true && fnName === 'getExpenseDetail') {
      var expIdArg = arguments[2];
      if (typeof expIdArg !== 'string' || !/^EXP-[A-Za-z0-9_-]{3,28}$/.test(expIdArg))
        return Promise.reject(new Error('Invalid Expense ID.'));
      path = '/api/owner/expenses/' + expIdArg;
    }
    else if (window.__ownerPartyCounterEnabled === true && fnName === 'getCounterBootstrap') path = '/api/owner/counter/bootstrap';
    else if (window.__ownerPartyCounterEnabled === true && fnName === 'getCounterCustomers') path = '/api/owner/counter/customers';
    else if (window.__ownerPartyCounterEnabled === true && fnName === 'getCounterSuppliers') path = '/api/owner/counter/suppliers';
    else if (window.__ownerPartyCounterEnabled === true && (fnName === 'getCustomerDetail' || fnName === 'getCustomerPaymentContext')) {
      var cusIdArg = arguments[2];
      if (typeof cusIdArg !== 'string' || !/^CUS-[0-9]{6,}$/.test(cusIdArg))
        return Promise.reject(new Error('Invalid Customer ID.'));
      path = '/api/owner/customers/' + cusIdArg + (fnName === 'getCustomerPaymentContext' ? '/payment-context' : '');
    }
    else if (window.__ownerPartyCounterEnabled === true && fnName === 'getInvoicePaymentContext') {
      var payInvArg = arguments[2];
      if (typeof payInvArg !== 'string' || !/^INV-[0-9]{6,}$/.test(payInvArg))
        return Promise.reject(new Error('Invalid Invoice ID.'));
      path = '/api/owner/sales/' + payInvArg + '/payment-context';
    }
    else if (window.__ownerReturnsEditsEnabled === true && fnName === 'getPurchaseReturnHistory') path = '/api/owner/purchase-returns';
    else if (window.__ownerReturnsEditsEnabled === true && fnName === 'getReturnHistory') path = '/api/owner/returns/history';
    else if (window.__ownerReturnsEditsEnabled === true && (fnName === 'getPurchaseForUpdate' || fnName === 'getPurchaseForReturn')) {
      var purEditId = arguments[2];
      if (typeof purEditId !== 'string' || !/^PUR-[0-9]{6,}$/.test(purEditId))
        return Promise.reject(new Error('Invalid Purchase ID.'));
      path = fnName === 'getPurchaseForUpdate' ? '/api/owner/purchases/' + purEditId + '/for-update' : '/api/owner/purchase-returns/purchase/' + purEditId;
    }
    else if (window.__ownerReturnsEditsEnabled === true && fnName === 'getPurchaseReturnDetail') {
      var prtIdArg = arguments[2];
      if (typeof prtIdArg !== 'string' || !/^PRT-[A-Za-z0-9_-]{4,28}$/.test(prtIdArg))
        return Promise.reject(new Error('Invalid Purchase Return ID.'));
      path = '/api/owner/purchase-returns/' + prtIdArg;
    }
    else if (window.__ownerReturnsEditsEnabled === true && fnName === 'getSaleForUpdate') {
      var saleEditId = arguments[2];
      if (typeof saleEditId !== 'string' || !/^INV-[0-9]{6,}$/.test(saleEditId))
        return Promise.reject(new Error('Invalid Invoice ID.'));
      path = '/api/owner/sales/' + saleEditId + '/for-update';
    }
    else if (window.__ownerReturnsEditsEnabled === true && fnName === 'getCustomerInvoicesForReturn') {
      var retCusId = arguments[2];
      if (typeof retCusId !== 'string' || !/^CUS-[0-9]{6,}$/.test(retCusId))
        return Promise.reject(new Error('Invalid Customer ID.'));
      path = '/api/owner/returns/customers/' + retCusId + '/invoices';
    }
    else if (window.__ownerReturnsEditsEnabled === true && fnName === 'getReturnBatchDetail') {
      var batchIdArg = arguments[2];
      if (typeof batchIdArg !== 'string' || !/^(?:RET|SRB)-[A-Za-z0-9_-]{4,28}$/.test(batchIdArg))
        return Promise.reject(new Error('Invalid Return Batch ID.'));
      path = '/api/owner/returns/batches/' + batchIdArg;
    }
    else if (window.__ownerReturnsEditsEnabled === true && (fnName === 'getReturnDetail' || fnName === 'getReturnForEdit')) {
      var retDetailId = arguments[2];
      if (typeof retDetailId !== 'string' || !/^(?:RET|SRB)-[A-Za-z0-9_-]{4,28}$/.test(retDetailId))
        return Promise.reject(new Error('Invalid Return ID.'));
      path = '/api/owner/returns/' + retDetailId + (fnName === 'getReturnForEdit' ? '/for-edit' : '');
    }
    else if (window.__ownerStaffVendorsEnabled === true && fnName === 'getRolesBootstrap') path = '/api/owner/roles';
    else if (window.__ownerStaffVendorsEnabled === true && fnName === 'getUsersBootstrap') path = '/api/owner/users';
    else if (window.__ownerStaffVendorsEnabled === true && fnName === 'getVendorsBootstrap') path = '/api/owner/vendors';
    else if (window.__ownerStaffVendorsEnabled === true && fnName === 'getVendorDetail') {
      var vndIdArg = arguments[2];
      if (typeof vndIdArg !== 'string' || !/^VND-[A-Za-z0-9_-]{3,28}$/.test(vndIdArg))
        return Promise.reject(new Error('Invalid Vendor ID.'));
      path = '/api/owner/vendors/' + vndIdArg;
    }
    else if (window.__ownerDeleteEngineEnabled === true && Object.hasOwn({
      getCustomerPaymentForEdit: 'customer-payment',
      getSupplierPaymentForEdit: 'supplier-payment',
      getFinanceTransactionForEdit: 'finance-transaction',
      getVendorPaymentForEdit: 'vendor-payment',
      getVendorReceiptForEdit: 'vendor-receipt',
      getVendorReturnForEdit: 'vendor-return',
      getVendorReturnReceivedForEdit: 'vendor-return-received',
      getVendorIssueForEdit: 'vendor-issue',
      getVendorIssueMemoForEdit: 'vendor-issue-memo',
      getVendorSourcingForEdit: 'vendor-sourcing'
    }, fnName)) {
      var editGetMap = {
        getCustomerPaymentForEdit: 'customer-payment',
        getSupplierPaymentForEdit: 'supplier-payment',
        getFinanceTransactionForEdit: 'finance-transaction',
        getVendorPaymentForEdit: 'vendor-payment',
        getVendorReceiptForEdit: 'vendor-receipt',
        getVendorReturnForEdit: 'vendor-return',
        getVendorReturnReceivedForEdit: 'vendor-return-received',
        getVendorIssueForEdit: 'vendor-issue',
        getVendorIssueMemoForEdit: 'vendor-issue-memo',
        getVendorSourcingForEdit: 'vendor-sourcing'
      };
      var editRecId = arguments[2];
      if (typeof editRecId !== 'string' || !/^[A-Za-z0-9_-]{3,40}$/.test(editRecId))
        return Promise.reject(new Error('Invalid Record ID.'));
      path = '/api/owner/edit-engine/' + editGetMap[fnName] + '/' + editRecId;
    }
    else if (window.__ownerDeleteEngineEnabled === true && fnName === 'getDeletableModules') {
      path = '/api/owner/delete-engine/modules';
    }
    else if (fnName === 'logout') { path = '/api/owner/auth/logout'; method = 'POST'; }
    else {
      var unsupported = new Error('This ERP action is not available yet.');
      unsupported.code = 'OWNER_RPC_UNAVAILABLE';
      return Promise.reject(unsupported);
    }
    return fetch(path, {method:method,credentials:'same-origin',cache:'no-store'})
      .then(function (response) {
        if (response.status === 401) throw new Error('Your session expired. Sign in again.');
        if (response.status === 404 && (fnName === 'getDashboardStats' || fnName === 'getDayBookBootstrap' || fnName === 'getReportsBootstrap' || fnName === 'getStockReport')) {
          var notReady = new Error('This ERP action is not available yet.');
          notReady.code = 'OWNER_RPC_UNAVAILABLE';
          throw notReady;
        }
        var unavailable = fnName === 'getProductsBootstrap' ? 'Product catalog is unavailable.' :
          fnName === 'getProductLots' || fnName === 'getUnpricedInternalStockLots' ? 'Stock lots are unavailable.' :
          fnName === 'getCustomersBootstrap' || fnName.startsWith('getCustomer') ? 'Customer data is unavailable.' :
          fnName === 'getSuppliersBootstrap' ? 'Supplier list is unavailable.' :
          fnName === 'getSupplierDetail' ? 'Supplier purchase ledger is unavailable.' :
          fnName.startsWith('getPurchase') ? 'Purchase data is unavailable.' :
          fnName === 'getPosBootstrap' || fnName === 'getSalesDraftList' || fnName === 'getSalesDraft' || fnName === 'getSalesDraftPreview' || fnName === 'findInvoice' || fnName === 'getSaleForUpdate' || fnName === 'getInvoicePaymentContext' ? 'POS data is unavailable.' :
          fnName === 'searchInvoicesForReturn' || fnName === 'getInvoiceForReturn' || fnName.startsWith('getReturn') ? 'Returns data is unavailable.' :
          fnName === 'getDashboardStats' ? 'Dashboard stats unavailable.' :
          fnName === 'getDayBookBootstrap' ? 'Day Book data is unavailable.' :
          fnName === 'getReportsBootstrap' || fnName === 'getStockReport' ? 'Report data is unavailable.' :
          fnName === 'getSettingsBootstrap' || fnName === 'getInvoiceDesignBootstrap' ? 'Settings data is unavailable.' :
          fnName.startsWith('getBank') ? 'Bank data is unavailable.' :
          fnName.startsWith('getExpense') ? 'Expense data is unavailable.' :
          fnName.startsWith('getFinance') ? 'Finance data is unavailable.' :
          fnName.startsWith('getCounter') ? 'Counter data is unavailable.' :
          fnName === 'getRolesBootstrap' || fnName === 'getUsersBootstrap' || fnName.startsWith('getVendor') ? 'Staff & Vendor data is unavailable.' :
          fnName === 'getDeletableModules' || fnName.endsWith('ForEdit') ? 'Record data is unavailable.' :
          fnName === 'getCashSessionSummary' ? 'Cash session data is unavailable.' : 'Owner session is unavailable.';
        return response.json().catch(function () { return null; })
          .then(function (result) {
            if (!response.ok || result?.success === false) {
              var msg = (typeof result?.message === 'string' && result.message)
                ? result.message
                : (typeof result?.error === 'string' && result.error ? result.error : unavailable);
              throw new Error(msg);
            }
            if (!result) throw new Error(unavailable);
            if (fnName.endsWith('ForEdit') || fnName === 'getDashboardStats' || fnName === 'getDayBookBootstrap' || fnName === 'getReportsBootstrap' || fnName === 'getStockReport' || fnName === 'getSettingsBootstrap' || fnName === 'getInvoiceDesignBootstrap' || fnName === 'getProductLots' || fnName === 'getAllStockLots' || fnName === 'getStockHistory' || fnName === 'getUnpricedInternalStockLots' || fnName === 'getSalesDraft' || fnName === 'getSalesDraftPreview' || fnName === 'getBankAccountsBootstrap' || fnName === 'getBankTransferHistory' || fnName === 'getBankLedgerBootstrap' || fnName === 'getExpenseSettingsBootstrap' || fnName === 'getExpensePayeesManagement' || fnName === 'getExpenseBootstrap' || fnName === 'getExpenseDetail' || fnName === 'getFinanceBootstrap' || fnName === 'getCounterBootstrap' || fnName === 'getCounterCustomers' || fnName === 'getCounterSuppliers' || fnName === 'getCustomerDetail' || fnName === 'getCustomerPaymentContext' || fnName === 'getInvoicePaymentContext' || fnName === 'getPurchaseReturnHistory' || fnName === 'getReturnHistory' || fnName === 'getPurchaseForUpdate' || fnName === 'getPurchaseForReturn' || fnName === 'getPurchaseReturnDetail' || fnName === 'getSaleForUpdate' || fnName === 'getCustomerInvoicesForReturn' || fnName === 'getReturnBatchDetail' || fnName === 'getReturnDetail' || fnName === 'getReturnForEdit' || fnName === 'getRolesBootstrap' || fnName === 'getUsersBootstrap' || fnName === 'getVendorsBootstrap' || fnName === 'getVendorDetail' || fnName === 'getDeletedRecords' || fnName === 'getDeletableModules') {
              if (result?.success !== true || !result.data) throw new Error(unavailable);
              return result.data;
            }
            if (fnName === 'getSupplierDetail') {
              var detail = result?.data;
              if (result?.success !== true || !['purchase-credit-only','purchase-and-cash-payment'].includes(detail?.scope) ||
                  detail.supplierId !== supplierId || !Array.isArray(detail.entries) ||
                  typeof detail.hasMore !== 'boolean') throw new Error(unavailable);
              return {
                supplier:{'Supplier ID':supplierId,'Supplier Name':detail.supplierName,
                  Phone:detail.phone,'Current Due':supplierDisplayAmount_(detail.currentDuePaisa)},
                ledger:detail.entries.map(function (entry) {
                  if (!['Purchase','Supplier Payment'].includes(entry.kind))
                    throw new Error(unavailable);
                  return {Type:entry.kind,Date:entry.purchaseDate,Reference:entry.reference,
                    Debit:supplierDisplayAmount_(entry.debitPaisa),Credit:supplierDisplayAmount_(entry.creditPaisa),
                    Balance:supplierDisplayAmount_(entry.balancePaisa)};
                }),
                hasMore:detail.hasMore,cashPayAvailable:detail.cashPayAvailable===true,
                ledgerScope:detail.scope
              };
            }
            if (fnName === 'getProductsBootstrap') {
              var operational = result.mode === 'operational';
              var products = result.data.map(function (row) {
                var stockNum = operational ? row.stock : row.stockAtBackup;
                var buyNum = Number(row.savedPurchasePrice);
                var calcVal = operational && Number.isFinite(Number(stockNum)) && Number.isFinite(buyNum)
                  ? Number((Number(stockNum) * buyNum).toFixed(2)) : null;
                return {'Product ID':row.productId,'Product Name':row.name,'Product Name BN':row.nameBn || '',
                  'Brand':row.brand || '','Category':row.category || '','Category Name BN':row.categoryNameBn || '',
                  'Unit':row.unit || '','Unit Name BN':row.unitNameBn || '','Unit Short Name':row.unitShortName || '',
                  'Barcode':row.barcode || '','Selling Price':row.listedPrice,
                  'Purchase Price':row.savedPurchasePrice,'Current Stock':stockNum,
                  'Stock Display':row.stockDisplay || '','Unit Config':row.unitConfig || null,
                  'Minimum Stock':row.minStock ?? '','Stock Value':calcVal,
                  'Status':row.status || 'Active'};
              });
              setOwnerProductsMode_(operational);
              if (operational) {
                function mergeMaster(master, field) {
                  var byKey = new Map();
                  (master || []).forEach(function (item) {
                    var n = String(item?.name || '').trim();
                    if (!n) return;
                    byKey.set(n.toLowerCase(), Object.assign({ name: n }, item));
                  });
                  products.forEach(function (row) {
                    var n = String(row[field] || '').trim();
                    if (n && !byKey.has(n.toLowerCase())) byKey.set(n.toLowerCase(), { name: n, status: 'Active' });
                  });
                  return Array.from(byKey.values()).sort(function (a, b) { return a.name.localeCompare(b.name); });
                }
                var unitsList = mergeMaster(result.units, 'Unit');
                var categoriesList = mergeMaster(result.categories, 'Category');
                if (window.prodState) {
                  window.prodState.allUnits = Array.isArray(result.allUnits) ? result.allUnits : unitsList;
                  window.prodState.allCategories = Array.isArray(result.allCategories) ? result.allCategories : categoriesList;
                }
                return {products:products,units:unitsList,categories:categoriesList,
                  allUnits:Array.isArray(result.allUnits) ? result.allUnits : unitsList,
                  allCategories:Array.isArray(result.allCategories) ? result.allCategories : categoriesList};
              }
              return {products:products,units:[],categories:Array.from(new Set(products.map(function (row) {
                return row.Category;
              }).filter(Boolean))).map(function (name) { return {name:name}; })};
            }
            if (fnName === 'getAppShellData' && window.__ownerPartiesEnabled === true &&
                result?.data && Array.isArray(result.data.navItems)) {
              return Object.assign({}, result.data, {
                navItems: result.data.navItems.filter(function (item) {
                  return item && item.key !== 'customers' && item.key !== 'suppliers';
                })
              });
            }
            return result && result.data !== undefined ? result.data : result;
          });
      });
  }

`;
  html=html.slice(0,e)+rpc+html.slice(f);
  html=html.replace('</head>', '<style>[data-owner-clean-products] #m01ProductUnitPanel {display:none!important}</style></head>');
  html=html.replace('</head>',ownerSupportCss+'</head>');
  const productNameClose=`onclick="closeModal('prodManageListModal')"`;
  if(html.split(productNameClose).length!==3)throw new Error('Original Product name dialog boundary changed');
  html=html.replaceAll(productNameClose,'onclick="closeOwnerProductName_()"');
  html=html.replace('class="modal-close" onclick="closeOwnerProductName_()"',
    'class="modal-close" aria-label="Close name dialog" onclick="closeOwnerProductName_()"');
  const screenReplacements=[
    ["      filter.innerHTML += '<option value=\"' + escapeHtml(c.name) + '\">' + escapeHtml(c.name) + '</option>';", "      filter.add(new Option(c.name, c.name));"],
    ["      catSel.innerHTML += '<option value=\"' + escapeHtml(c.name) + '\">' + escapeHtml(c.name) + '</option>';", "      catSel.add(new Option(c.name, c.name));"],
    ["      unitSel.innerHTML += '<option value=\"' + escapeHtml(u.name) + '\">' + escapeHtml(u.name) + '</option>';", "      unitSel.add(new Option(u.name, u.name));"],
    ['if (!canView || !authToken) return Promise.resolve(null);',
      'if (!canView) return Promise.resolve(null);'],
    ['id="page-purchase"', 'id="page-purchase" data-hisabiq-design-system'],
    ['id="prodModal"', 'id="prodModal" data-hisabiq-design-system'],
    ['id="prodManageListModal"', 'id="prodManageListModal" data-hisabiq-design-system role="dialog" aria-modal="true" aria-labelledby="prodManageListTitle"'],
    ['>যোগ বা বাদ দিন</span></div>', '>পণ্যের জন্য নাম লিখুন</span></div>'],
    ['title="Add or remove categories">Manage', 'title="Enter a new category">New'],
    ['title="Add or remove units">Manage', 'title="Enter a new unit">New'],
    ['id="prodManageListNewName" type="text" placeholder="New name"',
      'id="prodManageListNewName" type="text" aria-label="New name" placeholder="New name"'],
    ["    document.getElementById('prodManageListTitle').textContent = mode === 'category' ? 'Manage Categories' : 'Manage Units';", `
    var isCategory = mode === 'category';
    document.getElementById('prodManageListTitle').textContent = isCategory ? 'New category' : 'New unit';
    var nameField = document.getElementById('prodManageListNewName');
    nameField.maxLength = isCategory ? 120 : 80;
    nameField.placeholder = isCategory ? 'Category name' : 'Unit name';
    nameField.setAttribute('aria-label', isCategory ? 'Category name' : 'Unit name');
    document.getElementById('prodManageListAddBtn').textContent = 'Use name';`],
    ["    prodRenderManageList_();\n    openModal('prodManageListModal');", `    document.getElementById('prodManageListBody').closest('table').style.display = 'none';
    document.getElementById('prodManageListEmpty').textContent = 'The name is saved with this product.';
    document.getElementById('prodManageListEmpty').hidden = false;
    openModal('prodManageListModal');
    nameField.focus();`],
    ["    if (!name) return;\n    var fn = prodManageListMode_ === 'category' ? 'addProductCategory' : 'addProductUnit';", `    if (!name) return;
    if (ownerProductsEnabled) {
      var select = document.getElementById(prodManageListMode_ === 'category' ? 'prodCategory' : 'prodUnit');
      if (!Array.from(select.options).some(function (option) { return option.value === name; }))
        select.add(new Option(name, name));
      select.value = name;
      select.dispatchEvent(new Event('change', {bubbles:true}));
      closeOwnerProductName_();
      return;
    }
    var fn = prodManageListMode_ === 'category' ? 'addProductCategory' : 'addProductUnit';`],

    ['id="supDetailDue"></div></div>\n        <div class="mobile-payment-workspace" style="',
      'id="supDetailDue"></div></div>\n        <fieldset id="owner-supplier-cash-pay" disabled aria-label="Cash supplier payment" class="mobile-payment-workspace" style="border:0;padding:0;margin:0;'],
    ['id="supPayError"></div>\n        </div>', 'id="supPayError"></div>\n        </fieldset>'],
    ['<div class="empty-state" id="supLedgerEmpty"', '<p id="ownerSupplierLedgerScope"></p><div class="empty-state" id="supLedgerEmpty"'],
    ["withLoader(serverCall('getSupplierDetail', authToken, id)).then(function (data) {",
      "withLoader(serverCall('getSupplierDetail', authToken, id)).then(function (data) {\n    if (supState.detailId !== id) return;"],
    ['    supState.ledger = data.ledger;', `
    document.getElementById('owner-supplier-cash-pay').disabled = !data.cashPayAvailable;
    document.getElementById('ownerSupplierLedgerScope').textContent =
      (data.cashPayAvailable ? 'Cash supplier payments only. No discount, Bank or backdating.' :
        data.ledgerScope === 'purchase-and-cash-payment'
          ? 'Credit purchases and recorded Cash payments. New payment entry is not enabled.'
          : 'Credit purchases only. Supplier payments are unavailable.') +
      (data.hasMore ? ' Showing the latest 50 ledger entries.' : '');
    supState.ledger = data.ledger;`],
    ["    prodState.addSource = source || 'products';", `    prodState.addSource = source || 'products';
    if (ownerProductsEnabled) document.getElementById('prodType').disabled = true;`],
    ["    document.getElementById('prodStock').disabled = false;\n    document.getElementById('prodFormError').style.display = 'none';",
      "    document.getElementById('prodStock').disabled = ownerProductsEnabled && window.__ownerProductsMasterEnabled !== true;\n    document.getElementById('prodFormError').style.display = 'none';"],
    ['id="prodAddBtn"', 'id="prodAddBtn" hidden style="display:none!important"'],
    ['id="prodUnpricedLotsBtn"', 'id="prodUnpricedLotsBtn" hidden style="display:none!important"'],
    ['No products yet. Click "Add Product" or load demo data from the Sheet menu.', 'No matching products.'],
    ['data-sort-key="purchasePrice">Purchase ', 'data-sort-key="purchasePrice">Saved purchase price '],
    ['data-sort-key="stockQty">Stock ', 'data-sort-key="stockQty">Stock at backup '],
    ["(isBundle ? '—' : formatMoney(p['Purchase Price']))","escapeHtml(p['Purchase Price'] ?? 'Unavailable')"],
    ["formatMoney(p['Selling Price']) + '</span></td>'","escapeHtml(p['Selling Price'] || 'Unavailable') + '</span></td>'"],
    ["escapeHtml(p['Product Name']) + '</div></td>'","escapeHtml(p['Product Name']) + '</div>' + escapeHtml(p['Unit'] || '') + '</td>'"],
    ["+ stockCell + '</td>'","+ escapeHtml(p['Current Stock'] ?? 'Unavailable') + '</td>'"],
    ["(isBundle ? '—' : formatMoney(p['Stock Value']))","'Unavailable'"],
  ];
  for(const [original,replacement] of screenReplacements){
    if(html.split(original).length!==2)throw new Error('Owner screen boundary changed: '+original);
    html=html.replace(original,replacement);
  }
  // Cash-only pilot: preserve original Supplier form but do not offer
  // unsupported Bank, discount, settlement discount or backdating controls.
  const cashOnlySourceReplacements=[
    ['<select id="supPayMethod" style="max-width:120px;"><option value="Cash">Cash</option><option value="Bank">Bank</option><option value="Mobile Banking">Mobile Banking</option></select>',
      '<select id="supPayMethod" style="max-width:120px;"><option value="Cash">Cash</option></select>'],
    ["document.getElementById('supPayDiscount').disabled = !canDiscount;",
      "document.getElementById('supPayDiscount').disabled = true;"],
    ["document.getElementById('supPaySettleFullBtn').disabled = !canDiscount || payment <= 0 || payment > supState.detailDue;",
      "document.getElementById('supPaySettleFullBtn').disabled = true;"],
    ['<label>Payment Date</label><input id="supPayDate" type="date">',
      '<label>Payment Date (today)</label><input id="supPayDate" type="date" readonly>'],
    ["  function supPayToday_() {\n    var d = new Date();\n    var m = String(d.getMonth() + 1).padStart(2, '0'), day = String(d.getDate()).padStart(2, '0');\n    return d.getFullYear() + '-' + m + '-' + day;\n  }",
      "  function supPayToday_() {\n    return new Date(Date.now()+21600000).toISOString().slice(0,10);\n  }"]
  ];
  for(const [original,replacement] of cashOnlySourceReplacements){
    if(html.split(original).length!==2)throw new Error('Owner Supplier cash-only boundary changed: '+original);
    html=html.replace(original,replacement);
  }

  const rowActionStart="        '<td>' + statusBadge + '</td>' +\n        '<td class=\"erp-sticky-action-col\">' +\n          rowActionTriggerHtml_(";
  const rowActionEnd="\n      body.appendChild(tr);";
  const rowStart=html.indexOf(rowActionStart,html.indexOf('  function prodRender() {'));
  const rowEnd=html.indexOf(rowActionEnd,rowStart);
  if(rowStart<0||rowEnd<0)throw new Error('Owner catalog action boundary changed');
  return html.slice(0,rowStart)+"        '<td>—</td><td>—</td>';"+html.slice(rowEnd);
}

export async function buildOwnerFrontend({sourceDir='legacy/source',outputDir='dist-owner'}={}){
  const output=resolve(outputDir);
  const stageDir=await mkdtemp(join(tmpdir(),'shererp-owner-stage-'));
  let built,html;
  try{
    built=await buildFrontend({sourceDir,outputDir:stageDir});
    html=await readFile(built.outputPath,'utf8');
  }finally{
    await rm(stageDir,{recursive:true,force:true});
  }
  html=patchM01ProductsPreview(patchM01Accessibility(
    patchPosV2HiddenVisibility(patchAuthenticatedShellCall(patchServerCall(html)))));
  await mkdir(output,{recursive:true});
  await installM01ProductsPreviewAssets(output);
  html=patchOwnerBankLedger(patchOwnerSales(patchOwnerApp(html)));
  html=await installOwnerHisabiqParties(html);
  html=await installOwnerHisabiqProducts(html);
  html=await installOwnerHisabiqSettings(html);
  html=await installOwnerHisabiqUnitEditor(html);
  html=await installOwnerHisabiqPos(html);
  const surfaceCss=await readFile(new URL('../src/ui/hisabiq/owner-workflow-consistency.css',import.meta.url),'utf8');
  html=html.replace('</head>', '<style id="owner-workflow-consistency">'+surfaceCss+'</style></head>');
  const outputPath=join(output,'index.html');
  const indexPath=join(output,'owner-erp.html');
  await writeFile(indexPath,html,'utf8');
  await copyFile('frontend/owner-auth/index.html',outputPath);
  await copyFile('frontend/owner-auth/owner-auth.css',join(output,'owner-auth.css'));
  await copyFile('frontend/owner-auth/owner-auth.js',join(output,'owner-auth.js'));
  return {...built,outputPath,outputDir:output,indexPath};
}

if(process.argv[1]&&resolve(process.argv[1])===new URL(import.meta.url).pathname){
  try{
    const result=await buildOwnerFrontend({sourceDir:process.argv[2]||'legacy/source',outputDir:process.argv[3]||'dist-owner'});
    console.log('Owner-authenticated ERP frontend built in '+result.outputDir);
  }catch(error){
    console.error('Owner ERP frontend build failed: '+error.message);
    process.exitCode=1;
  }
}

import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {readFile,mkdtemp,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {resolve,join,extname} from 'node:path';
import {before,after,test} from 'node:test';
import {chromium} from 'playwright';
import {buildOwnerFrontend} from '../scripts/build-owner-frontend.mjs';
import {buildSourceAppShellData} from '../src/modules/source-app-shell-reader.js';

let browser,server,url,outputDir;
const audit={financialPosts:0,supplierReads:0,partyReads:0,supplierCreateBodies:[]};
let genericMode='source-only',failSupplierCreateOnce=false,denySupplierCreate=false,supplierGrossMode=false;
const shopId='22222222-2222-4222-8222-222222222222';
const session={role:'Owner',shopId,dashboard:{displayName:'HisabIQ Fixture Shop',dataAvailable:false}};
const shell=buildSourceAppShellData({shopName:'HisabIQ Fixture Shop',currencySymbol:''}).data;
const supplier={
  'Supplier ID':'SUP-000007','Supplier Name':'Hossain Electric',
  Phone:'01912000000',Address:'Dhaka','Opening Balance':0,
  'Current Due':1200.55,Status:'Active'
};
const supplierRows=[supplier];
const send=(res,status,body)=>{
  res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
  res.end(JSON.stringify(body));
};
before(async()=>{
  outputDir=await mkdtemp(join(tmpdir(),'shererp-hisabiq-party-'));
  await buildOwnerFrontend({outputDir});
  server=createServer((req,res)=>{
    void (async()=>{
      const path=new URL(req.url,'http://localhost').pathname;
      if(req.method==='POST'&&path==='/api/owner/suppliers'){
        const chunks=[];for await(const c of req)chunks.push(c);
        const payload=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        audit.supplierCreateBodies.push(payload);
        if(denySupplierCreate){
          send(res,403,{success:false,message:'Supplier access denied'});return;
        }
        if(failSupplierCreateOnce){
          failSupplierCreateOnce=false;
          send(res,503,{success:false,message:'Unconfirmed Supplier save'});return;
        }
        if(!payload.name||payload.openingBalance!=='0'){
          send(res,400,{success:false,message:'Invalid Supplier'});return;
        }
        let row=supplierRows.find(x=>x['Supplier Name']===payload.name);
        if(!row){
          row={'Supplier ID':'SUP-'+String(7+supplierRows.length).padStart(6,'0'),
            'Supplier Name':payload.name,Phone:payload.phone||'',
            Address:payload.address||'','Current Due':0,
            'Opening Balance':0,Status:'Active'};
          supplierRows.push(row);
        }
        send(res,201,{success:true,data:{id:row['Supplier ID']}});return;
      }
      if(req.method==='POST') {audit.financialPosts++;send(res,403,{error:'No financial writes'});return;}
      if(path==='/api/owner/auth/session'){send(res,200,session);return;}
      if(path==='/api/owner/app-shell'){send(res,200,{success:true,data:shell});return;}
      if(path==='/api/owner/parties'){
        audit.partyReads++;
        if(genericMode==='denied'){send(res,401,{error:'Owner session denied'});return;}
        if(genericMode==='unified'){
          send(res,200,{success:true,data:{parties:[{
            partyId:'PTY-000007',displayName:'Hossain Electric',nameBn:'হোসেন ইলেকট্রিক',
            phone:'01912000000',address:'Dhaka',
            roles:['Customer','Supplier','Lender'],
            sourceIds:{Supplier:'SUP-000007'},
            roleBalances:[
              {role:'Customer',receivablePaisa:500000,payablePaisa:0},
              {role:'Supplier',receivablePaisa:0,payablePaisa:120055},
              {role:'Lender',receivablePaisa:0,payablePaisa:2000000}
            ]
          }]}});return;
        }
        send(res,404,{error:'Not yet connected'});return;
      }
      if(path==='/api/owner/suppliers'){
        audit.supplierReads++;
        const suppliers=supplierGrossMode?[{
          ...supplier,
          'Opening Balance':-250.50,
          'Opening Payable':0,
          'Supplier Advance':250.50
        }]:supplierRows;
        send(res,200,{suppliers,bankAccounts:[],currencySymbol:''});return;
      }
      if(path==='/api/owner/suppliers/SUP-000007/ledger'){
        if(supplierGrossMode){
          send(res,200,{success:true,data:{
            scope:'purchase-credit-only',supplierId:'SUP-000007',
            supplierName:'Hossain Electric',phone:'01912000000',
            currentDuePaisa:120055,openingBalancePaisa:-25050,
            openingPayablePaisa:0,supplierAdvancePaisa:25050,hasMore:false,
            entries:[
              {kind:'Purchase',reference:'PUR-000007',purchaseDate:'2026-11-20',
                debitPaisa:120055,creditPaisa:0,balancePaisa:120055},
              {kind:'Historical Opening',reference:'c08e7889-d8c7-41e8-8a63-b8f7d2fc3849',
                purchaseDate:'2026-11-19',debitPaisa:0,creditPaisa:0,balancePaisa:0}
            ]
          }});return;
        }
        send(res,200,{success:true,data:{
          scope:'purchase-credit-only',supplierId:'SUP-000007',
          supplierName:'Hossain Electric',phone:'01912000000',
          currentDuePaisa:120055,hasMore:false,
          entries:[{kind:'Purchase',reference:'PUR-000007',purchaseDate:'2026-11-20',
            debitPaisa:120055,creditPaisa:0,balancePaisa:120055}]
        }});return;
      }
      const filePath=resolve(outputDir,'.'+(path==='/app'?'/owner-erp.html':path));
      if(!filePath.startsWith(resolve(outputDir)+'/')){
        res.writeHead(404);res.end();return;
      }
      try{
        const body=await readFile(filePath);
        const suffix=extname(filePath);
        res.writeHead(200,{'Content-Type':suffix==='.html'?'text/html; charset=utf-8':
          suffix==='.css'?'text/css; charset=utf-8':
          suffix==='.js'||suffix==='.mjs'?'text/javascript; charset=utf-8':
          'application/octet-stream'});
        res.end(body);
      }catch{res.writeHead(404);res.end('Not found');}
    })().catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();});
  });
  await new Promise((resolvePromise,reject)=>{
    server.once('error',reject);server.listen(0,'127.0.0.1',resolvePromise);
  });
  url='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true,...(
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE?
      {executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE}:{}
  )});
});
after(async()=>{
  await browser?.close();
  if(server?.listening)await new Promise(done=>server.close(done));
  if(outputDir)await rm(outputDir,{recursive:true,force:true});
});
async function openParty(page){
  await page.goto(url+'/app',{waitUntil:'domcontentloaded'});
  if(page.viewportSize().width<768){
    await page.locator('#mobileBottomNav [data-mobile-page="more"]').click();
    await page.locator('#mobileMoreList [data-mobile-target="hisabiqParties"]').waitFor({state:'visible'});
    await page.locator('#mobileMoreList [data-mobile-target="hisabiqParties"]').click();
  }else if(page.viewportSize().width<1024){
    // The HisabIQ reference uses the authenticated ERP drawer on tablets.
    await page.locator('#menuToggle').click();
    await page.locator('#h-shell-drawer-nav [data-page="hisabiqParties"]').click();
  }else{
    await page.locator('#navList [data-page="hisabiqParties"]').waitFor({state:'visible'});
    await page.locator('#navList [data-page="hisabiqParties"]').click();
  }
  await page.locator('#hparty-source-mode').getByText('Supplier-only D1 source view').waitFor({state:'visible'});
  await page.locator('#hparty-detail h2').getByText('Hossain Electric').waitFor({state:'visible'});
  await page.locator('#hparty-tab-content').getByText('PUR-000007').waitFor({state:'visible'});
}

for(const width of [320,390,768,1024,1440]){
  test('HisabIQ Party authenticated responsive layout '+width+'px',async()=>{
    const page=await browser.newPage({viewport:{width,height:900}});
    try{
      await page.route(/^https:\/\/fonts\./,route=>route.abort());
      await openParty(page);
      if([390,1440].includes(width))await page.screenshot({
        path:'docs/reviews/m01-party-supplier-gross-opening/images/'+width+'-before.png',
        fullPage:true
      });
      const compact=width<1024;
      assert.equal(await page.locator('#page-hisabiqParties').isVisible(),true);
      assert.equal(await page.locator('.hparty-directory').isVisible(),!compact);
      assert.equal(await page.locator('#page-customers').count(),1);
      assert.equal(await page.locator('#page-supplierLedger').count(),1);
      assert.equal(await page.locator('#hparty-detail .hparty-badge').count(),1);
      assert.equal(await page.locator('.hparty-balance-card').count(),1);
      assert.match(await page.locator('#hparty-source-mode').textContent(),/Supplier-only D1 source/);
      const pageDims=await page.locator('#page-hisabiqParties').evaluate(node=>({
        scroll:node.scrollWidth,client:node.clientWidth
      }));
      assert.ok(pageDims.scroll<=pageDims.client+2,
        'Party UI unexpectedly overflows at '+width+'px: '+JSON.stringify(pageDims));
      if(compact){
        await page.locator('#hparty-change').click();
        const picker=page.locator('#hparty-picker');
        await picker.waitFor({state:'visible'});
        const transform=await picker.locator('.hparty-picker-panel').evaluate(node=>getComputedStyle(node).transform);
        assert.ok(transform);
        const rect=await picker.locator('.hparty-picker-panel').boundingBox();
        assert.ok(rect&&rect.width<=width+1);
        if(width>=768)assert.ok(rect.width<=441);
        await picker.locator('#hparty-picker-close').click();
        await page.locator('#hparty-change').focus();
      }
      await page.locator('.hparty-tab[data-tab="Payments"]').click();
      assert.match(await page.locator('#hparty-tab-content').textContent(),/No verified source rows found/);
      await page.locator('.hparty-tab[data-tab="Ledger"]').click();
      assert.equal(await page.locator('#hparty-tab-content table tbody tr').count(),1);
      const family=await page.locator('#hparty-detail').evaluate(node=>getComputedStyle(node).fontFamily);
      assert.ok(!family.includes('monospace'));
    }finally{await page.close();}
  });
}


for(const width of [320,390,768,1024,1440]){
  test('Supplier gross opening and advance remain independent in compiled Owner UI at '+width+'px',async()=>{
    supplierGrossMode=true;
    const page=await browser.newPage({viewport:{width,height:width===320?720:900}});
    try {
      await page.route(/^https:\/\/fonts\./,route=>route.abort());
      await openParty(page);
      const receivable=page.locator('.hparty-balance-card[data-kind="Receivable"]');
      const payable=page.locator('.hparty-balance-card[data-kind="Payable"]');
      assert.match(await receivable.innerText(),/250\.50/);
      assert.match(await receivable.innerText(),/Supplier advance/);
      assert.match(await payable.innerText(),/1,200\.55/);
      const sourceDirectory=await page.locator('#hparty-list').textContent();
      assert.match(sourceDirectory,/Receivable.*250\.50/);
      assert.match(await page.locator('#hparty-tab-content').innerText(),/Historical Opening/);
      assert.equal(await page.locator('#hparty-tab-content table tbody tr').count(),2);
      assert.equal(await page.locator('#hparty-tab-content table tbody tr').last().locator('td').nth(4).innerText(),'৳0.00');
      const dimensions=await page.locator('#page-hisabiqParties').evaluate(node=>({
        scroll:node.scrollWidth,client:node.clientWidth
      }));
      assert.ok(dimensions.scroll<=dimensions.client+2,
        'Supplier gross view overflow at '+width+'px '+JSON.stringify(dimensions));
      if([390,1440].includes(width)){
        await page.screenshot({
          path:'docs/reviews/m01-party-supplier-gross-opening/images/'+width+'-after.png',
          fullPage:true
        });
      }
      assert.equal(audit.financialPosts,0);
    }finally{supplierGrossMode=false;await page.close();}
  });
}

test('dark system theme and reduced motion keep role selection and source truth',async()=>{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  try{
    await page.route(/^https:\/\/fonts\./,route=>route.abort());
    await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
    await openParty(page);
    assert.equal(await page.locator('#page-hisabiqParties').getAttribute('data-theme'),'dark');
    assert.equal(await page.locator('#content').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(11, 26, 44)');
    await page.locator('#hparty-change').click();
    await page.locator('#hparty-picker').waitFor({state:'visible'});
    const transition=await page.locator('.hparty-picker-panel').evaluate(node=>getComputedStyle(node).transitionDuration);
    assert.ok(transition.split(',').every(x=>parseFloat(x)===0));
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#hparty-picker').getAttribute('data-open'),'false');
  }finally{await page.close();}
});


test('synthetic unified Party response renders one identity with independent Customer/Supplier/Lender accounts',async()=>{
  genericMode='unified';
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  try {
    await page.route(/^https:\/\/fonts\./,route=>route.abort());
    await page.goto(url+'/app',{waitUntil:'domcontentloaded'});
    await page.locator('#navList [data-page="hisabiqParties"]').click();
    await page.locator('#hparty-source-mode').getByText('Unified Party identities').waitFor();
    assert.equal(await page.locator('#hparty-list [role="option"]').count(),1);
    assert.match(await page.locator('#hparty-list').innerText(),/Multiple ledgers/);
    assert.match(await page.locator('.hparty-balance-card[data-kind="Receivable"]').innerText(),/5,000\.00/);
    assert.equal(await page.locator('#hparty-detail .hparty-badge').count(),3);
    await page.getByLabel('Selected Party relationship').selectOption('Supplier');
    await page.locator('#hparty-tab-content').getByText('PUR-000007').waitFor();
    assert.match(await page.locator('.hparty-balance-card[data-kind="Payable"]').innerText(),/1,200\.55/);
    await page.getByLabel('Selected Party relationship').selectOption('Lender');
    await page.locator('#hparty-tab-content').getByText(/relationship ledger is not connected/).waitFor();
    assert.match(await page.locator('.hparty-balance-card[data-kind="Payable"]').innerText(),/20,000\.00/);
    assert.match(await page.locator('#hparty-tab-content').innerText(),/relationship ledger is not connected/);
    assert.equal(await page.locator('.hparty-balance-card[data-kind="Receivable"]').count(),0);
  }finally{genericMode='source-only';await page.close();}
});

test('401 on unified Party endpoint fails closed instead of silently showing unrelated Supplier',async()=>{
  genericMode='denied';
  const readsBefore=audit.supplierReads;
  const page=await browser.newPage({viewport:{width:1024,height:900}});
  try{
    await page.route(/^https:\/\/fonts\./,route=>route.abort());
    await page.goto(url+'/app',{waitUntil:'domcontentloaded'});
    await page.locator('#navList [data-page="hisabiqParties"]').click();
    await page.locator('#hparty-source-mode').getByText('Shop session denied').waitFor();
    assert.equal(await page.locator('#hparty-list [role="option"]').count(),0);
    assert.equal(audit.supplierReads,readsBefore);
  }finally{genericMode='source-only';await page.close();}
});


test('source-only Add Supplier posts zero-opening authorized intent and selects saved source ID',async()=>{
  const page=await browser.newPage({viewport:{width:390,height:844}});
  try {
    await page.route(/^https:\/\/fonts\./,route=>route.abort());
    await openParty(page);
    const button=page.locator('#hparty-add-party');
    assert.equal(await button.isEnabled(),true);
    assert.match(await button.innerText(),/Add Party/);
    assert.equal(await page.locator('#owner-data-notice').evaluate(x=>getComputedStyle(x).display),'none');
    await button.click();
    await page.locator('#hparty-editor-role-grid input[value=\"Customer\"]').uncheck();
    await page.locator('#hparty-editor-role-grid input[value=\"Supplier\"]').check();
    await page.locator('#hparty-supplier-name').fill('New Hardware');
    await page.locator('#hparty-supplier-phone').fill('01888000111');
    await page.locator('#hparty-supplier-address').fill('Khulna');
    await page.locator('#hparty-supplier-save').click();
    await page.locator('#hparty-detail h2').getByText('New Hardware').waitFor();
    await page.locator('#hparty-supplier-modal').waitFor({state:'hidden'});
    assert.equal(await page.locator('#hparty-supplier-modal').isVisible(),false);
    const body=audit.supplierCreateBodies.at(-1);
    assert.equal(body.name,'New Hardware');
    assert.equal(body.openingBalance,'0');
    assert.match(body.operationId,/^[0-9a-f-]{36}$/);
    assert.equal(await page.locator('.hparty-balance-card[data-kind="Payable"]').innerText().then(s=>s.includes('0.00')),true);
    assert.equal(audit.financialPosts,0);
  }finally{await page.close();}
});

test('Supplier timeout retry reuses exact payload and operationId',async()=>{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  failSupplierCreateOnce=true;
  try{
    await page.route(/^https:\/\/fonts\./,route=>route.abort());
    await openParty(page);
    await page.locator('#hparty-add-party').click();
    await page.locator('#hparty-editor-role-grid input[value=\"Customer\"]').uncheck();
    await page.locator('#hparty-editor-role-grid input[value=\"Supplier\"]').check();
    await page.locator('#hparty-supplier-name').fill('Retry Electric');
    await page.locator('#hparty-supplier-save').click();
    await page.locator('#hparty-supplier-status').getByText('Retry unchanged').waitFor();
    const previous=audit.supplierCreateBodies.at(-1);
    await page.locator('#hparty-supplier-save').click();
    await page.locator('#hparty-detail h2').getByText('Retry Electric').waitFor();
    assert.deepEqual(audit.supplierCreateBodies.at(-1),previous);
    assert.equal(audit.financialPosts,0);
  }finally{failSupplierCreateOnce=false;await page.close();}
});

test('403 Supplier save stays denied without adding a client-side Party',async()=>{
  denySupplierCreate=true;
  const page=await browser.newPage({viewport:{width:1024,height:900}});
  try {
    await page.route(/^https:\/\/fonts\./,route=>route.abort());
    await openParty(page);
    const count=await page.locator('#hparty-list [role="option"]').count();
    await page.locator('#hparty-add-party').click();
    await page.locator('#hparty-editor-role-grid input[value=\"Customer\"]').uncheck();
    await page.locator('#hparty-editor-role-grid input[value=\"Supplier\"]').check();
    await page.locator('#hparty-supplier-name').fill('Blocked Supplier');
    await page.locator('#hparty-supplier-save').click();
    await page.locator('#hparty-supplier-status').getByText('access denied').waitFor();
    assert.equal(await page.locator('#hparty-list [role="option"]').count(),count);
    assert.equal(await page.locator('#hparty-supplier-modal').isVisible(),true);
    assert.equal(audit.financialPosts,0);
  } finally {denySupplierCreate=false;await page.close();}
});

test('unified three-role directory exposes unified Party editor without calling source-only Supplier writer',async()=>{
  genericMode='unified';
  const supplierPostsBefore=audit.supplierCreateBodies.length;
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  try{
    await page.route(/^https:\/\/fonts\./,route=>route.abort());
    await page.goto(url+'/app',{waitUntil:'domcontentloaded'});
    await page.locator('#navList [data-page="hisabiqParties"]').click();
    await page.locator('#hparty-source-mode').getByText('Unified Party identities').waitFor();
    assert.equal(await page.locator('#hparty-add-party').isEnabled(),true);
    assert.match(await page.locator('#hparty-add-party').innerText(),/Add Party/);
    await page.locator('#hparty-add-party').click();
    await page.locator('#hparty-supplier-modal[data-open="true"]').waitFor({state:'visible'});
    assert.equal(await page.locator('#hparty-supplier-save').isEnabled(),true);
    await page.locator('#hparty-supplier-close').click();
    assert.equal(audit.supplierCreateBodies.length,supplierPostsBefore);
  }finally{genericMode='source-only';await page.close();}
});

test('read-only Party never triggers a new financial POST or clones missing Customer dues',()=>{
  assert.equal(audit.financialPosts,0);
  assert.ok(audit.partyReads>=1,'Attempted only approved Party read route');
  assert.ok(audit.supplierReads>=1,'Fallback from explicit 404 reads existing Supplier source');
});

for(const width of [390,1440]){
  test('annotated HisabIQ Party reference dialogs and action menu '+width+'px',async()=>{
    const page=await browser.newPage({viewport:{width,height:900}});
    try{
      await page.route(/^https:\/\/fonts\./,route=>route.abort());
      await openParty(page);
      await mkdir('docs/reviews/m01-party-annotated-parity/images',{recursive:true});
      const prefix='docs/reviews/m01-party-annotated-parity/images/'+width;
      await page.screenshot({path:prefix+'-party.png',fullPage:true});
      const table=page.locator('#hparty-tab-content .hparty-table');
      assert.match(await table.locator('thead').innerText(),/Particulars/i);
      assert.match(await table.locator('thead').innerText(),/Debit/i);
      assert.match(await table.locator('thead').innerText(),/Credit/i);
      assert.match(await table.locator('thead').innerText(),/Actions/i);
      const dims=await page.locator('#hparty-detail').evaluate(el=>({
        scroll:el.scrollWidth,client:el.clientWidth,
        width:el.offsetWidth,overflow:getComputedStyle(el).overflow,
        children:Array.from(el.querySelectorAll('*')).filter(n=>n.scrollWidth>n.clientWidth+2&&n.clientWidth>0).slice(0,12).map(n=>({tag:n.tagName,c:String(n.className).slice(0,55),sw:n.scrollWidth,cw:n.clientWidth})),
        offenders:Array.from(el.querySelectorAll('*')).filter(n=>{
          const r=n.getBoundingClientRect(),parent=el.getBoundingClientRect();
          return getComputedStyle(n).position!=='fixed'&&r.right>parent.right+2;
        }).slice(0,15).map(n=>({name:n.tagName,cls:String(n.className),width:Math.round(n.getBoundingClientRect().width),right:Math.round(n.getBoundingClientRect().right)}))
      }));
      assert.ok(dims.scroll<=dims.client+2,'Party detail overflows '+width+'px '+JSON.stringify(dims));

      await page.locator('#hparty-action-receive').click();
      const payment=page.locator('#hparty-payment-modal');
      assert.equal(await payment.isVisible(),true);
      assert.match(await payment.innerText(),/Payment sources/);
      assert.match(await payment.innerText(),/Invoice \/ bill allocation/);
      assert.equal(await payment.locator('#hparty-allocation option').count(),2,
        'Only actual verified Supplier purchase ID may be allocated');
      await payment.locator('#hparty-payment-add').click();
      assert.equal(await payment.locator('.hparty-payment-row').count(),2);
      await payment.locator('#hparty-payment-full').click();
      assert.equal(await payment.locator('#hparty-payment-amount').inputValue(),'1200.55');
      assert.match(await payment.locator('#hparty-split-total').innerText(),/1,200\.55/);
      assert.equal(await payment.getByRole('button',{name:'Review payment'}).isDisabled(),true);
      await page.screenshot({path:prefix+'-payment.png',fullPage:true});
      await payment.getByRole('button',{name:'Cancel'}).click();

      await page.locator('.hparty-row-trigger').first().click();
      const menu=page.locator('.hparty-row-action-menu:not([hidden])');
      assert.equal(await menu.isVisible(),true);
      for(const name of ['Edit','Print','Delete / reverse'])
        assert.equal(await menu.getByRole('button',{name}).isDisabled(),true);
      await page.screenshot({path:prefix+'-row-menu.png',fullPage:true});
      await menu.getByRole('button',{name:/View/}).click();
      const preview=page.locator('#hparty-source-preview');
      assert.equal(await preview.isVisible(),true);
      assert.match(await preview.innerText(),/PUR-000007/);
      assert.match(await preview.innerText(),/1,200\.55/);
      await page.screenshot({path:prefix+'-source-preview.png',fullPage:true});
      await page.keyboard.press('Escape');
      assert.equal(await preview.isVisible(),false);

      await page.locator('#hparty-add-party').click();
      const editor=page.locator('#hparty-supplier-modal');
      assert.equal(await editor.isVisible(),true);
      assert.equal(await editor.locator('#hparty-editor-role-grid input[type=checkbox]').count(),7);
      for(const selector of ['#hparty-supplier-name','#hparty-supplier-name-bn',
        '#hparty-supplier-phone','#hparty-supplier-address','#hparty-opening-amount',
        '#hparty-opening-side'])assert.equal(await editor.locator(selector).isVisible(),true,'Hidden editor source field: '+selector);
      assert.equal(await editor.locator('#hparty-opening-date').count(),1);
      assert.equal((await editor.locator('#hparty-opening-date').isVisible())||
        (await editor.locator('.touch-date-trigger').count()>0),true,
        'Desktop uses original ERP touch-date proxy; mobile keeps native date');
      assert.equal(await editor.locator('#hparty-supplier-save').isDisabled(),true,
        'Customer source is not backed by Shop D1 Party create');
      await editor.locator('input[name=hparty-role][value=Customer]').uncheck();
      await editor.locator('input[name=hparty-role][value=Supplier]').check();
      await editor.locator('#hparty-supplier-name').fill('Source Layout Check');
      await editor.locator('#hparty-opening-amount').fill('25');
      assert.equal(await editor.locator('#hparty-supplier-save').isDisabled(),true,
        'Nonzero historical opening not posted by ordinary Supplier create');
      await editor.locator('#hparty-opening-amount').fill('0');
      assert.equal(await editor.locator('#hparty-supplier-save').isEnabled(),true);
      await editor.locator('#hparty-supplier-name-bn').fill('বাংলা');
      assert.equal(await editor.locator('#hparty-supplier-save').isDisabled(),true,
        'Unsupported Bangla-name data may not be silently dropped');
      await editor.locator('#hparty-supplier-name-bn').fill('');
      await editor.locator('.hparty-supplier-panel').evaluate(panel=>{panel.scrollTop=0;});
      await page.screenshot({path:prefix+'-add-party.png',fullPage:true});
      await editor.locator('#hparty-supplier-close').click();
      assert.equal(audit.financialPosts,0);
    }finally{await page.close();}
  });
}

test('annotated ledger search, type, reset, page size and contextual More behave without financial POST',async()=>{
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  try{
    await page.route(/^https:\/\/fonts\./,route=>route.abort());
    await openParty(page);
    await page.locator('#hparty-ledger-query').fill('PUR-000007');
    assert.equal(await page.locator('#hparty-tab-content table tbody tr').count(),1);
    await page.locator('#hparty-ledger-query').fill('NO-SUCH-REFERENCE');
    assert.equal(await page.locator('#hparty-tab-content table tbody tr').count(),0);
    await page.getByRole('button',{name:'Reset ledger filters'}).click();
    assert.equal(await page.locator('#hparty-tab-content table tbody tr').count(),1);
    await page.getByLabel('Ledger transaction type').selectOption('Payments');
    assert.equal(await page.locator('#hparty-tab-content table tbody tr').count(),0);
    await page.getByLabel('Ledger transaction type').selectOption('All transactions');
    await page.getByLabel('Ledger page size').selectOption('50');
    await page.locator('#hparty-more').click();
    assert.equal(await page.locator('.hparty-more-menu').isVisible(),true);
    assert.match(await page.locator('.hparty-more-menu').innerText(),/original Supplier ledger/);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.hparty-more-menu').isVisible(),false);
    assert.equal(audit.financialPosts,0);
  }finally{await page.close();}
});

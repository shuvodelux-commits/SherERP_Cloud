import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat,writeFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildShopUserDeployment,writeShopUserDeployment}
  from '../../scripts/build-shop-user-deploy.mjs';

const buildEnv=()=>({
  WORKERS_CI:'1',
  WORKERS_CI_BRANCH:'main',
  SHERERP_OWNER_LOGIN_RELEASE:'OWNER_LOGIN_ONLY_APPROVED',
  SHERERP_ACCOUNT_ID:'0123456789abcdef0123456789abcdef',
  SHERERP_CONTROL_DB_NAME:'shop-control',
  SHERERP_CONTROL_DB_ID:'11111111-1111-4111-8111-111111111111',
  SHERERP_SHOP_DB_NAME:'shop-first',
  SHERERP_SHOP_DB_ID:'22222222-2222-4222-8222-222222222222',
  SHERERP_SHOP_ID:'33333333-3333-4333-8333-333333333333',
  SHERERP_SHOP_MARKER:'44444444-4444-4444-8444-444444444444',
  SHERERP_OWNER_GOOGLE_CLIENT_ID:'123-fixture.apps.googleusercontent.com',
  SHERERP_OWNER_RATE_LIMIT_NAMESPACE:'654322'
});

test('builds root Wrangler profile for the existing shop URL and Google Owner login',()=>{
  const config=buildShopUserDeployment(buildEnv());
  assert.equal(config.name,'shererp');
  assert.equal(config.account_id,buildEnv().SHERERP_ACCOUNT_ID);
  assert.equal(config.main,'src/m03-owner-redemption-worker.js');
  assert.equal(config.assets.directory,'dist-owner');
  assert.equal(config.assets.binding,'ASSETS');
  assert.equal(config.assets.run_worker_first,true);
  assert.equal(config.vars.OWNER_AUTH_ORIGIN,'https://shererp.hisab.workers.dev');
  assert.equal(config.vars.PLATFORM_AUTH_ORIGIN,'https://admin.hisab.workers.dev');
  assert.equal(config.vars.OWNER_LOGIN_ENABLED,'true');
  assert.equal(config.vars.OWNER_GMAIL_SIGNUP_ENABLED,'true');
  assert.equal(config.vars.OWNER_DASHBOARD_BOOTSTRAP_ENABLED,'true');
  assert.equal(config.vars.OWNER_REDEMPTION_ENABLED,'false');
  assert.equal(config.vars.PLATFORM_OWNER_CLIENT_ID,buildEnv().SHERERP_OWNER_GOOGLE_CLIENT_ID);
  assert.equal(config.workers_dev,true);
  assert.equal(config.preview_urls,false);
  assert.equal(config.keep_vars,false);
});

test('binds only the verified pilot and control D1 tuples, no source-money writes',()=>{
  const config=buildShopUserDeployment(buildEnv());
  assert.deepEqual(config.d1_databases.map(item=>item.binding),['CONTROL_DB','PLATFORM_PILOT_DB']);
  assert.deepEqual(config.d1_databases.map(item=>item.database_id),[
    buildEnv().SHERERP_CONTROL_DB_ID,buildEnv().SHERERP_SHOP_DB_ID
  ]);
  assert.deepEqual(config.d1_databases.map(item=>item.migrations_dir),[
    'staging-migrations/platform-onboarding','staging-migrations/shop-identity'
  ]);
  assert.equal(config.vars.PLATFORM_PILOT_SHOP_ID,buildEnv().SHERERP_SHOP_ID);
  assert.equal(config.vars.PLATFORM_PILOT_MARKER,buildEnv().SHERERP_SHOP_MARKER);
  assert.equal(config.ratelimits[0].name,'OWNER_INGRESS');
  for(const key of ['OWNER_CATALOG_ENABLED','OWNER_CLEAN_PRODUCTS_ENABLED',
    'OWNER_WRITE_GRANTS_ENABLED','OWNER_MVP_PURCHASE_ENABLED',
    'OWNER_MVP_POS_CASH_ENABLED','OWNER_MVP_CASH_RETURN_ENABLED','OWNER_SUPPORT_AUDIT_ENABLED']){
    assert.equal(config.vars[key],'false',key);
  }
  assert.equal(JSON.stringify(config).includes('SHERERP_OWNER_LOGIN_RELEASE'),false);
  assert.equal(JSON.stringify(config).includes('PLATFORM_TOTP_SECRET'),false);
});

test('fails closed outside approved Cloudflare production branch or without authorization',()=>{
  for(const patch of [
    {WORKERS_CI_BRANCH:'feature/login'},
    {WORKERS_CI_BRANCH:''},
    {WORKERS_CI_BRANCH:undefined},
    {WORKERS_CI:'0'},
    {WORKERS_CI:undefined},
    {SHERERP_OWNER_LOGIN_RELEASE:'yes'},
    {SHERERP_OWNER_LOGIN_RELEASE:undefined}
  ])assert.throws(()=>buildShopUserDeployment({...buildEnv(),...patch}),/Shop-user deployment/);
});

test('fails closed with invalid, missing or conflicting IDs, Google client or configuration',()=>{
  for(const patch of [
    {SHERERP_ACCOUNT_ID:''},
    {SHERERP_CONTROL_DB_ID:buildEnv().SHERERP_SHOP_DB_ID},
    {SHERERP_SHOP_DB_ID:'00000000-0000-0000-0000-000000000000'},
    {SHERERP_SHOP_MARKER:''},
    {SHERERP_SHOP_ID:'not-uuid'},
    {SHERERP_OWNER_GOOGLE_CLIENT_ID:'demo-secret'},
    {SHERERP_OWNER_RATE_LIMIT_NAMESPACE:'0'},
    {CLOUDFLARE_ACCOUNT_ID:'ffffffffffffffffffffffffffffffff'}
  ])assert.throws(()=>buildShopUserDeployment({...buildEnv(),...patch}),/Shop-user deployment/);
});

test('build output is ignored, private, idempotent and refuses altered existing config',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'shererp-shop-deploy-'));
  try{
    const file=await writeShopUserDeployment(buildEnv(),dir);
    assert.equal(file,join(dir,'wrangler.shop-user.jsonc'));
    assert.equal((await stat(file)).mode&0o077,0);
    assert.equal(JSON.parse(await readFile(file,'utf8')).name,'shererp');
    assert.equal(await writeShopUserDeployment(buildEnv(),dir),file);
    const different={...buildEnv(),SHERERP_SHOP_MARKER:'55555555-5555-4555-8555-555555555555'};
    await assert.rejects(()=>writeShopUserDeployment(different,dir),/Refusing to overwrite/);
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('never follows a preexisting symlink nor overwrites arbitrary file',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'shererp-shop-symlink-'));
  try{
    const target=join(dir,'target.txt');
    await writeFile(target,'preserve');
    await symlink(target,join(dir,'wrangler.shop-user.jsonc'));
    await assert.rejects(()=>writeShopUserDeployment(buildEnv(),dir),/Refusing to overwrite/);
    assert.equal(await readFile(target,'utf8'),'preserve');
  }finally{await rm(dir,{recursive:true,force:true});}
});

const approvedReadiness=()=>({
 status:'BLOCKED',productionReady:false,authConfigured:true,
 shopIdentityVerified:true,baseline13Verified:true,
 coreReadConfigured:false,coreWriteConfigured:false,supplierCashConfigured:false,
 blockers:[
  'OWNER_CATALOG_ENABLED_DISABLED','OWNER_CLEAN_PRODUCTS_ENABLED_DISABLED',
  'OWNER_WRITE_GRANTS_ENABLED_DISABLED','OWNER_MVP_PURCHASE_ENABLED_DISABLED',
  'OWNER_MVP_POS_CASH_ENABLED_DISABLED','OWNER_MVP_CASH_RETURN_ENABLED_DISABLED',
  'SUPPLIER_CASH_MIGRATION_0010_MISSING',
  'SUPPLIER_CASH_RECONCILIATION_0011_MISSING',
  'OWNER_MVP_SUPPLIER_CASH_PAY_ENABLED_DISABLED'
 ]
});
const coreApprovedEnv=()=>({
 ...buildEnv(),
 WORKERS_CI_COMMIT_SHA:'a'.repeat(40),
 SHERERP_FIRST_SHOP_CORE_RELEASE:'FIRST_SHOP_CORE_MVP_TEST_ONLY',
 SHERERP_FIRST_SHOP_CORE_RELEASE_COMMIT:'a'.repeat(40),
 SHERERP_FIRST_SHOP_CORE_READINESS_JSON:JSON.stringify(approvedReadiness())
});
test('RED: only the exact pinned production SHA and D1 evidence activate first-Shop core',()=>{
 const config=buildShopUserDeployment(coreApprovedEnv());
 for(const flag of ['OWNER_CATALOG_ENABLED','OWNER_CLEAN_PRODUCTS_ENABLED',
   'OWNER_WRITE_GRANTS_ENABLED','OWNER_MVP_PURCHASE_ENABLED',
   'OWNER_MVP_POS_CASH_ENABLED'])assert.equal(config.vars[flag],'true');
 for(const flag of ['OWNER_MVP_CASH_RETURN_ENABLED',
   'OWNER_MVP_SUPPLIER_CASH_PAY_ENABLED','OWNER_SUPPORT_AUDIT_ENABLED',
   'OWNER_REDEMPTION_ENABLED'])assert.equal(config.vars[flag],'false');
 assert.equal(config.workers_dev,true);
 assert.equal(config.preview_urls,false);
 assert.deepEqual(config.d1_databases.map(b=>b.binding),
   ['CONTROL_DB','PLATFORM_PILOT_DB']);
});
test('RED: future main builds and unverifiable first-Shop release fail instead of silently reverting',()=>{
 const env=coreApprovedEnv();
 for(const patch of [
   {WORKERS_CI_COMMIT_SHA:'b'.repeat(40)},
   {SHERERP_FIRST_SHOP_CORE_RELEASE_COMMIT:'b'.repeat(40)},
   {SHERERP_FIRST_SHOP_CORE_RELEASE_COMMIT:'invalid'},
   {SHERERP_FIRST_SHOP_CORE_READINESS_JSON:'{}'},
   {SHERERP_FIRST_SHOP_CORE_READINESS_JSON:'not json'},
   {SHERERP_FIRST_SHOP_CORE_READINESS_JSON:JSON.stringify({
      ...approvedReadiness(),shopIdentityVerified:false
   })},
   {SHERERP_FIRST_SHOP_CORE_RELEASE:'UNKNOWN'},
   {WORKERS_CI_BRANCH:'feature/personal'}
 ])assert.throws(()=>buildShopUserDeployment({...env,...patch}),/Shop-user deployment/);
 assert.throws(()=>buildShopUserDeployment({
   ...buildEnv(),SHERERP_FIRST_SHOP_CORE_RELEASE:'FIRST_SHOP_CORE_MVP_TEST_ONLY'
 }),/Shop-user deployment/);
});

// TDD RED: an already activated first Shop has two approved disabled flags,
// not the seven pre-activation blockers. Do not reuse stale release evidence.
const activeCoreReadiness=()=>({
 status:'BLOCKED',productionReady:false,authConfigured:true,
 shopIdentityVerified:true,baseline13Verified:true,
 approvedSupplierOverlayVerified:true,coreReadConfigured:true,
 coreWriteConfigured:false,supplierCashConfigured:false,
 blockers:[
  'OWNER_MVP_CASH_RETURN_ENABLED_DISABLED',
  'OWNER_MVP_SUPPLIER_CASH_PAY_ENABLED_DISABLED'
 ],
 releaseChecks:[
  'APPROVED_PRIVATE_PUBLISHER_REQUIRED',
  'AUTHENTICATED_TWO_SHOP_E2E_REQUIRED',
  'M10_M11_RESTORE_REHEARSAL_REQUIRED',
  'FULL_ORIGINAL_RPC_PARITY_REQUIRED',
  'INDEPENDENT_ACCOUNTING_SECURITY_REVIEW_REQUIRED'
 ]
});
const refreshApprovedEnv=()=>({
 ...coreApprovedEnv(),
 SHERERP_FIRST_SHOP_CORE_RELEASE:'FIRST_SHOP_CORE_MVP_REFRESH',
 SHERERP_FIRST_SHOP_CORE_READINESS_JSON:JSON.stringify(activeCoreReadiness())
});

test('existing first-Shop core refresh accepts only current two-blocker D1 proof and preserves exact bindings',()=>{
 const initial=buildShopUserDeployment(coreApprovedEnv());
 const refresh=buildShopUserDeployment(refreshApprovedEnv());
 assert.deepEqual(refresh,initial,'refresh never changes existing first-Shop runtime authorities');
 assert.deepEqual(refresh.d1_databases.map(d=>d.database_id),[
  buildEnv().SHERERP_CONTROL_DB_ID,buildEnv().SHERERP_SHOP_DB_ID
 ]);
 for(const flag of ['OWNER_MVP_CASH_RETURN_ENABLED',
   'OWNER_MVP_SUPPLIER_CASH_PAY_ENABLED','OWNER_SUPPORT_AUDIT_ENABLED',
   'OWNER_REDEMPTION_ENABLED'])assert.equal(refresh.vars[flag],'false');
});

test('existing core refresh rejects stale core evidence, forbidden money features, wrong owner and SHA',()=>{
 const input=refreshApprovedEnv();
 for(const patch of [
   {SHERERP_FIRST_SHOP_CORE_RELEASE:'FIRST_SHOP_CORE_MVP_TEST_ONLY'},
   {SHERERP_FIRST_SHOP_CORE_RELEASE:'OTHER'},
   {SHERERP_DEPLOYMENT_OWNER:'PRIVATE_PROVISIONER'},
   {WORKERS_CI_COMMIT_SHA:'b'.repeat(40)},
   {SHERERP_FIRST_SHOP_CORE_RELEASE_COMMIT:'b'.repeat(40)},
   {WORKERS_CI_BRANCH:'feature/changed'},
   {SHERERP_SHOP_DB_ID:buildEnv().SHERERP_CONTROL_DB_ID}
 ])assert.throws(()=>buildShopUserDeployment({...input,...patch}),/Shop-user deployment/);
 for(const evidencePatch of [
   {approvedSupplierOverlayVerified:false},
   {shopIdentityVerified:false},
   {baseline13Verified:false},
   {coreReadConfigured:false},
   {coreWriteConfigured:true},
   {supplierCashConfigured:true},
   {productionReady:true},
   {status:'CHECKS_REQUIRED'},
   {blockers:[]},
   {blockers:['OWNER_MVP_CASH_RETURN_ENABLED_DISABLED']},
   {blockers:['OWNER_MVP_CASH_RETURN_ENABLED_DISABLED','OWNER_MVP_SUPPLIER_CASH_PAY_ENABLED_DISABLED','UNKNOWN']},
   {releaseChecks:[]},
   {releaseChecks:undefined}
 ])assert.throws(()=>buildShopUserDeployment({
   ...input,SHERERP_FIRST_SHOP_CORE_READINESS_JSON:JSON.stringify({
     ...activeCoreReadiness(),...evidencePatch
   })
 }),/Shop-user deployment/);
 assert.throws(()=>buildShopUserDeployment({
   ...coreApprovedEnv(),SHERERP_FIRST_SHOP_CORE_RELEASE:'FIRST_SHOP_CORE_MVP_REFRESH'
 }),/Shop-user deployment/,'pre-activation proof cannot authorize an active-core refresh');
});

// M11 / #690: never publish raw protected Build values while explaining why
// a merged Owner frontend has not been deployed.
test('M11: pin mismatch has an actionable code without exposing the protected values',()=>{
 const env={...refreshApprovedEnv(),
   WORKERS_CI_COMMIT_SHA:'b'.repeat(40)};
 assert.throws(()=>buildShopUserDeployment(env),error=>
   error.code==='RELEASE_COMMIT_PIN_MISMATCH' &&
   !error.message.includes(env.SHERERP_OWNER_GOOGLE_CLIENT_ID) &&
   !error.message.includes(env.WORKERS_CI_COMMIT_SHA));
});

test('M11: blocked Builds report distinguishes incomplete commit pin and malformed readiness safely',()=>{
 const env=refreshApprovedEnv();
 for(const [patch,code] of [
   [{WORKERS_CI_COMMIT_SHA:undefined},'RELEASE_COMMIT_PIN_INVALID'],
   [{SHERERP_FIRST_SHOP_CORE_READINESS_JSON:'TOP_SECRET_CANARY'},'RELEASE_READINESS_JSON_INVALID'],
   [{SHERERP_FIRST_SHOP_CORE_READINESS_JSON:JSON.stringify(approvedReadiness())},'RELEASE_READINESS_PROFILE_MISMATCH'],
   [{SHERERP_DEPLOYMENT_OWNER:'PRIVATE_PROVISIONER'},'RELEASE_OWNED_BY_PRIVATE_PROVISIONER']
 ])assert.throws(()=>buildShopUserDeployment({...env,...patch}),error=>
   error.code===code && !error.message.includes('TOP_SECRET_CANARY'));
});

test('M11: bad account and manifest are reported without leaking business identity',()=>{
 const env=refreshApprovedEnv();
 for(const [patch,code] of [
   [{CLOUDFLARE_ACCOUNT_ID:'f'.repeat(32)},'RELEASE_CLOUDFLARE_ACCOUNT_MISMATCH'],
   [{SHERERP_SHOP_ID:'SENSITIVE_CANARY'},'RELEASE_SHOP_MANIFEST_INVALID'],
   [{WORKERS_CI_BRANCH:'test'},'RELEASE_BUILD_CONTEXT_INVALID']
 ])assert.throws(()=>buildShopUserDeployment({...env,...patch}),error=>
   error.code===code&&!error.message.includes('SENSITIVE_CANARY'));
});

// M11 / #884: On an already core-enabled Shop, incomplete protected refresh
// variables must never silently produce the legacy login-only Worker profile.
test('M11: partial core refresh approval cannot silently disable live Purchase and Cash POS',()=>{
 const full=refreshApprovedEnv();
 for(const patch of [
   {SHERERP_FIRST_SHOP_CORE_RELEASE:undefined},
   {SHERERP_FIRST_SHOP_CORE_RELEASE:undefined,SHERERP_FIRST_SHOP_CORE_RELEASE_COMMIT:undefined},
   {SHERERP_FIRST_SHOP_CORE_RELEASE:undefined,SHERERP_FIRST_SHOP_CORE_READINESS_JSON:undefined}
 ]){
   assert.throws(()=>buildShopUserDeployment({...full,...patch}),error=>
     error.code==='RELEASE_MODE_REQUIRED_FOR_CORE' &&
     !error.message.includes(full.SHERERP_SHOP_DB_ID) &&
     !error.message.includes(full.SHERERP_OWNER_GOOGLE_CLIENT_ID));
 }
 // An intentional login-only, initial provisioning profile remains supported
 // only with NO core-refresh metadata in the environment.
 assert.equal(buildShopUserDeployment(buildEnv()).vars.OWNER_MVP_PURCHASE_ENABLED,'false');
});

// Owner-approved dev iteration lane: the *existing first Shop* is already
// activated. A normal UI merge must not need a new production SHA approval.
const devBuildEnv=()=>({
 ...refreshApprovedEnv(),
 SHERERP_FIRST_SHOP_CORE_RELEASE:'DEVELOPMENT_AUTO',
 SHERERP_DEVELOPMENT_CORE_CONFIRMATION:'EXISTING_SHOP_CORE_VERIFIED'
});

test('M11: explicit existing-Shop development mode retains exact approved runtime but allows subsequent main commits',()=>{
 const protectedCore=buildShopUserDeployment(refreshApprovedEnv());
 const first=buildShopUserDeployment(devBuildEnv());
 const second=buildShopUserDeployment({...devBuildEnv(),WORKERS_CI_COMMIT_SHA:'b'.repeat(40)});
 assert.deepEqual(first,protectedCore);
 assert.deepEqual(second,protectedCore);
 const stale=buildShopUserDeployment({...devBuildEnv(),
   SHERERP_FIRST_SHOP_CORE_RELEASE_COMMIT:'INVALID_OLD_PRODUCTION_SHA',
   SHERERP_FIRST_SHOP_CORE_READINESS_JSON:'obsolete report not JSON'});
 assert.deepEqual(stale,protectedCore);
 assert.equal(first.name,'shererp');
 assert.equal(first.assets.directory,'dist-owner');
 for(const k of ['OWNER_CATALOG_ENABLED','OWNER_CLEAN_PRODUCTS_ENABLED','OWNER_WRITE_GRANTS_ENABLED',
   'OWNER_MVP_PURCHASE_ENABLED','OWNER_MVP_POS_CASH_ENABLED'])assert.equal(first.vars[k],'true');
 for(const k of ['OWNER_MVP_CASH_RETURN_ENABLED','OWNER_MVP_SUPPLIER_CASH_PAY_ENABLED',
   'OWNER_SUPPORT_AUDIT_ENABLED','OWNER_REDEMPTION_ENABLED'])assert.equal(first.vars[k],'false');
});

test('M11: development selection is explicit and refuses unsafe owner, target, branch or confirmation',()=>{
 for(const patch of [
   {SHERERP_DEVELOPMENT_CORE_CONFIRMATION:undefined},
   {SHERERP_DEVELOPMENT_CORE_CONFIRMATION:'YES'},
   {SHERERP_DEPLOYMENT_OWNER:'PRIVATE_PROVISIONER'},
   {WORKERS_CI_BRANCH:'feature/dev'},
   {WORKERS_CI:'0'},
   {SHERERP_OWNER_LOGIN_RELEASE:undefined},
   {SHERERP_SHOP_DB_ID:buildEnv().SHERERP_CONTROL_DB_ID},
   {SHERERP_SHOP_ID:'MALFORMED'},
   {CLOUDFLARE_ACCOUNT_ID:'f'.repeat(32)},
   {SHERERP_FIRST_SHOP_CORE_RELEASE:'UNREVIEWED'}
 ])assert.throws(()=>buildShopUserDeployment({...devBuildEnv(),...patch}),/Shop-user deployment/);
});

test('M11: developer confirmation alone cannot silently downgrade to login-only',()=>{
 const env={...devBuildEnv(),SHERERP_FIRST_SHOP_CORE_RELEASE:undefined,
  SHERERP_FIRST_SHOP_CORE_RELEASE_COMMIT:undefined,
  SHERERP_FIRST_SHOP_CORE_READINESS_JSON:undefined};
 assert.throws(()=>buildShopUserDeployment(env),error=>
   error.code==='RELEASE_MODE_REQUIRED_FOR_CORE');
});

test('M11: DEVELOPMENT_AUTO allows explicit opt-in module flags via CSV or ALL_DEV_MODULES without enabling forbidden flags',()=>{
 const csvEnv={...devBuildEnv(),
  SHERERP_DEVELOPMENT_MODULE_FLAGS:'OWNER_CUSTOMERS_ENABLED, OWNER_ANALYTICS_ENABLED, OWNER_DELETE_ENGINE_ENABLED'};
 const csvCfg=buildShopUserDeployment(csvEnv);
 assert.equal(csvCfg.vars.OWNER_CUSTOMERS_ENABLED,'true');
 assert.equal(csvCfg.vars.OWNER_ANALYTICS_ENABLED,'true');
 assert.equal(csvCfg.vars.OWNER_DELETE_ENGINE_ENABLED,'true');
 assert.equal(csvCfg.vars.OWNER_BANK_ENABLED,undefined);
 assert.equal(csvCfg.vars.OWNER_REDEMPTION_ENABLED,'false');
 assert.equal(csvCfg.vars.OWNER_SUPPORT_AUDIT_ENABLED,'false');

 const allEnv={...devBuildEnv(),SHERERP_DEVELOPMENT_MODULE_FLAGS:'ALL_DEV_MODULES'};
 const allCfg=buildShopUserDeployment(allEnv);
 for(const flag of [
   'OWNER_CUSTOMERS_ENABLED','OWNER_PARTIES_ENABLED','OWNER_ANALYTICS_ENABLED',
   'OWNER_SETTINGS_ENABLED','OWNER_PRODUCTS_MASTER_ENABLED','OWNER_POS_DRAFTS_ENABLED',
   'OWNER_BANK_ENABLED','OWNER_EXPENSE_FINANCE_ENABLED','OWNER_PARTY_COUNTER_ENABLED',
   'OWNER_RETURNS_EDITS_ENABLED','OWNER_STAFF_VENDORS_ENABLED','OWNER_DELETE_ENGINE_ENABLED',
   'OWNER_MVP_CASH_RETURN_ENABLED','OWNER_MVP_SUPPLIER_CASH_PAY_ENABLED',
   'OWNER_HISABIQ_UI_DEFAULT_ENABLED'
 ])assert.equal(allCfg.vars[flag],'true',flag);
 assert.equal(allCfg.vars.OWNER_REDEMPTION_ENABLED,'false');
 assert.equal(allCfg.vars.OWNER_SUPPORT_AUDIT_ENABLED,'false');
});

test('M11: SHERERP_DEVELOPMENT_MODULE_FLAGS fails closed on unknown, duplicate, forbidden or non-dev modes',()=>{
 for(const bad of [
   'OWNER_REDEMPTION_ENABLED',
   'OWNER_SUPPORT_AUDIT_ENABLED',
   'OWNER_UNKNOWN_FLAG_ENABLED',
   'OWNER_ANALYTICS_ENABLED,OWNER_ANALYTICS_ENABLED',
   'OWNER_ANALYTICS_ENABLED,',
   ',OWNER_ANALYTICS_ENABLED',
   'ALL_DEV_MODULES,OWNER_ANALYTICS_ENABLED',
   '   '
 ]){
   assert.throws(()=>buildShopUserDeployment({
     ...devBuildEnv(),SHERERP_DEVELOPMENT_MODULE_FLAGS:bad
   }),error=>error.code==='RELEASE_DEV_FLAGS_INVALID' && !error.message.includes(bad));
 }
 for(const env of [
   {...buildEnv(),SHERERP_DEVELOPMENT_MODULE_FLAGS:'OWNER_ANALYTICS_ENABLED'},
   {...coreApprovedEnv(),SHERERP_DEVELOPMENT_MODULE_FLAGS:'OWNER_ANALYTICS_ENABLED'},
   {...refreshApprovedEnv(),SHERERP_DEVELOPMENT_MODULE_FLAGS:'ALL_DEV_MODULES'}
 ]){
   assert.throws(()=>buildShopUserDeployment(env),error=>
     error.code==='RELEASE_DEV_FLAGS_FORBIDDEN');
 }
});

test('M03 Phase 2-5: preserves SHOP_POOL_01..09 D1 bindings, selects multi-shop entrypoint, and keeps Phase 2-4 Owner flags',()=>{
 const poolJson=JSON.stringify([
  {binding:'SHOP_POOL_01',database_name:'hisabiq-shop-pool-01',database_id:'55555555-5555-4555-8555-555555555551'},
  {binding:'SHOP_POOL_02',databaseName:'hisabiq-shop-pool-02',databaseId:'55555555-5555-4555-8555-555555555552'},
  {binding:'SHOP_POOL_03',database_name:'hisabiq-shop-pool-03',database_id:'55555555-5555-4555-8555-555555555553'}
 ]);
 const mvpOverrides={
  SHERERP_SHOP_POOL_BINDINGS:poolJson,
  OWNER_PUBLIC_SIGNUP_ENABLED:'true',
  OWNER_QUICK_PIN_ENABLED:'true',
  OWNER_STAFF_LOGIN_ENABLED:'true',
  OWNER_HISABIQ_UI_DEFAULT_ENABLED:'true'
 };
 for(const base of [buildEnv(),devBuildEnv()]){
  const cfg=buildShopUserDeployment({...base,...mvpOverrides});
  assert.equal(cfg.main,'src/m03-owner-multi-shop-worker.js');
  assert.deepEqual(cfg.d1_databases,[
   {
    binding:'CONTROL_DB',
    database_name:'shop-control',
    database_id:'11111111-1111-4111-8111-111111111111',
    migrations_dir:'staging-migrations/platform-onboarding',
    remote:false
   },
   {
    binding:'PLATFORM_PILOT_DB',
    database_name:'shop-first',
    database_id:'22222222-2222-4222-8222-222222222222',
    migrations_dir:'staging-migrations/shop-identity',
    remote:false
   },
   {
    binding:'SHOP_POOL_01',
    database_name:'hisabiq-shop-pool-01',
    database_id:'55555555-5555-4555-8555-555555555551',
    remote:false
   },
   {
    binding:'SHOP_POOL_02',
    database_name:'hisabiq-shop-pool-02',
    database_id:'55555555-5555-4555-8555-555555555552',
    remote:false
   },
   {
    binding:'SHOP_POOL_03',
    database_name:'hisabiq-shop-pool-03',
    database_id:'55555555-5555-4555-8555-555555555553',
    remote:false
   }
  ]);
  assert.equal(cfg.vars.OWNER_PUBLIC_SIGNUP_ENABLED,'true');
  assert.equal(cfg.vars.OWNER_QUICK_PIN_ENABLED,'true');
  assert.equal(cfg.vars.OWNER_STAFF_LOGIN_ENABLED,'true');
  assert.equal(cfg.vars.OWNER_HISABIQ_UI_DEFAULT_ENABLED,'true');
  assert.equal(cfg.vars.OWNER_REDEMPTION_ENABLED,'false');
  assert.equal(cfg.vars.OWNER_SUPPORT_AUDIT_ENABLED,'false');
 }
});

test('M03 Phase 2-4: fails closed on invalid or duplicate SHERERP_SHOP_POOL_BINDINGS or invalid Owner MVP flag values without leaking values',()=>{
 for(const badPool of [
  'not-json',
  '[]',
  JSON.stringify([{binding:'SHOP_POOL_10',database_name:'pool-10',database_id:'55555555-5555-4555-8555-555555555551'}]),
  JSON.stringify([{binding:'SHOP_POOL_01',database_name:'BAD_NAME',database_id:'55555555-5555-4555-8555-555555555551'}]),
  JSON.stringify([{binding:'SHOP_POOL_01',database_name:'pool-1',database_id:'00000000-0000-0000-0000-000000000000'}]),
  JSON.stringify([{binding:'SHOP_POOL_01',database_name:'shop-control',database_id:'55555555-5555-4555-8555-555555555551'}]),
  JSON.stringify([{binding:'SHOP_POOL_01',database_name:'pool-1',database_id:'11111111-1111-4111-8111-111111111111'}]),
  JSON.stringify([
   {binding:'SHOP_POOL_01',database_name:'pool-1',database_id:'55555555-5555-4555-8555-555555555551'},
   {binding:'SHOP_POOL_01',database_name:'pool-2',database_id:'55555555-5555-4555-8555-555555555552'}
  ])
 ]){
  assert.throws(
   ()=>buildShopUserDeployment({...buildEnv(),SHERERP_SHOP_POOL_BINDINGS:badPool}),
   error=>error.code==='RELEASE_SHOP_POOL_INVALID'&&!error.message.includes('55555555')
  );
 }

 for(const flag of [
  'OWNER_PUBLIC_SIGNUP_ENABLED',
  'OWNER_QUICK_PIN_ENABLED',
  'OWNER_STAFF_LOGIN_ENABLED',
  'OWNER_STAFF_RBAC_ENABLED',
  'OWNER_HISABIQ_UI_DEFAULT_ENABLED',
  'OWNER_DELTA_SYNC_ENABLED'
 ]){
  assert.throws(
   ()=>buildShopUserDeployment({...buildEnv(),[flag]:'SECRET_CANARY_VALUE'}),
   error=>error.code==='RELEASE_OWNER_MVP_FLAGS_INVALID'&&!error.message.includes('SECRET_CANARY_VALUE')
  );
 }
});

test('preserves valid custom OWNER_AUTH_ORIGIN, PLATFORM_AUTH_ORIGIN, and OWNER_STAFF_RBAC_ENABLED from Build variables',()=>{
 const posOrigin='https://pos.example.test';
 const adminOrigin='https://sadmin.example.test';
 for(const base of [buildEnv(),devBuildEnv()]){
  const cfg=buildShopUserDeployment({
   ...base,
   OWNER_AUTH_ORIGIN:posOrigin,
   PLATFORM_AUTH_ORIGIN:adminOrigin,
   OWNER_STAFF_RBAC_ENABLED:'true'
  });
  assert.equal(cfg.vars.OWNER_AUTH_ORIGIN,posOrigin);
  assert.equal(cfg.vars.PLATFORM_AUTH_ORIGIN,adminOrigin);
  assert.equal(cfg.vars.OWNER_STAFF_RBAC_ENABLED,'true');
 }
 for(const patch of [
  {OWNER_AUTH_ORIGIN:'http://pos.example.test'},
  {OWNER_AUTH_ORIGIN:posOrigin+'/'},
  {OWNER_AUTH_ORIGIN:posOrigin+'/app'},
  {OWNER_AUTH_ORIGIN:'https://localhost'},
  {OWNER_AUTH_ORIGIN:'not-a-url'},
  {PLATFORM_AUTH_ORIGIN:'https://user:pass@sadmin.example.test'},
  {OWNER_AUTH_ORIGIN:posOrigin,PLATFORM_AUTH_ORIGIN:posOrigin},
  {OWNER_AUTH_ORIGIN:'https://admin.hisab.workers.dev'}
 ]){
  assert.throws(
   ()=>buildShopUserDeployment({...buildEnv(),...patch}),
   error=>error.code==='RELEASE_CUSTOM_ORIGINS_INVALID'&&!error.message.includes('example.test')
  );
 }
});

test('M12: preserves optional SHERERP_R2_BACKUP_BUCKET (HISABIQ_SYNC_R2), cron trigger, retention days, and OWNER_R2_BACKUP_ENABLED and fails closed on invalid values',()=>{
 for(const base of [buildEnv(),devBuildEnv()]){
  const plain=buildShopUserDeployment(base);
  assert.equal(plain.r2_buckets,undefined);
  assert.equal(plain.triggers,undefined);
  const cfg=buildShopUserDeployment({
   ...base,
   SHERERP_R2_BACKUP_BUCKET:'hisabiq-shop-sync',
   SHERERP_R2_BACKUP_CRON:'0 21 * * *',
   OWNER_R2_BACKUP_RETENTION_DAYS:'45',
   OWNER_R2_BACKUP_ENABLED:'true'
  });
  assert.deepEqual(cfg.r2_buckets,[{binding:'HISABIQ_SYNC_R2',bucket_name:'hisabiq-shop-sync'}]);
  assert.deepEqual(cfg.triggers,{crons:['0 21 * * *']});
  assert.equal(cfg.vars.OWNER_R2_BACKUP_ENABLED,'true');
  assert.equal(cfg.vars.OWNER_R2_BACKUP_RETENTION_DAYS,'45');
 }
 for(const badBucket of ['ab','-bad-','has_underscore','SECRET_BUCKET_CANARY!']){
  assert.throws(
   ()=>buildShopUserDeployment({...buildEnv(),SHERERP_R2_BACKUP_BUCKET:badBucket}),
   error=>error.code==='RELEASE_R2_BACKUP_INVALID'&&!error.message.includes('SECRET_BUCKET_CANARY')
  );
 }
 // Cron without bucket, malformed cron, and out-of-range retention days fail closed
 for(const patch of [
  {SHERERP_R2_BACKUP_CRON:'0 21 * * *'},
  {SHERERP_R2_BACKUP_BUCKET:'hisabiq-shop-sync',SHERERP_R2_BACKUP_CRON:'bad-cron'},
  {SHERERP_R2_BACKUP_BUCKET:'hisabiq-shop-sync',SHERERP_R2_BACKUP_CRON:'0 21 * *'},
  {OWNER_R2_BACKUP_RETENTION_DAYS:'3'},
  {OWNER_R2_BACKUP_RETENTION_DAYS:'999'},
  {OWNER_R2_BACKUP_RETENTION_DAYS:'abc'}
 ]){
  assert.throws(
   ()=>buildShopUserDeployment({...buildEnv(),...patch}),
   error=>error.code==='RELEASE_R2_BACKUP_INVALID'
  );
 }
 assert.throws(
  ()=>buildShopUserDeployment({...buildEnv(),OWNER_R2_BACKUP_ENABLED:'yes'}),
  error=>error.code==='RELEASE_OWNER_MVP_FLAGS_INVALID'
 );
});

test('M12 Phase 4 (P4-T1) RED/GREEN: preserves optional OWNER_DELTA_SYNC_ENABLED (default-OFF) and fails closed on invalid values',()=>{
 for(const base of [buildEnv(),devBuildEnv()]){
  const plain=buildShopUserDeployment(base);
  assert.equal(plain.vars.OWNER_DELTA_SYNC_ENABLED,undefined);

  const enabledCfg=buildShopUserDeployment({...base,OWNER_DELTA_SYNC_ENABLED:'true'});
  assert.equal(enabledCfg.vars.OWNER_DELTA_SYNC_ENABLED,'true');

  const disabledCfg=buildShopUserDeployment({...base,OWNER_DELTA_SYNC_ENABLED:'false'});
  assert.equal(disabledCfg.vars.OWNER_DELTA_SYNC_ENABLED,'false');
 }
 for(const badVal of ['yes','1','TRUE','SECRET_DELTA_CANARY']){
  assert.throws(
   ()=>buildShopUserDeployment({...buildEnv(),OWNER_DELTA_SYNC_ENABLED:badVal}),
   error=>error.code==='RELEASE_OWNER_MVP_FLAGS_INVALID'&&!error.message.includes('SECRET_DELTA_CANARY')
  );
 }
});

test('M14 Cloudflare cutover RED/GREEN: preserves opt-in OWNER_PORTAL_ENABLED, OWNER_SUPPORT_AUDIT_ENABLED and enables Workers Logs + Traces',()=>{
 for(const base of [buildEnv(),devBuildEnv()]){
  const plain=buildShopUserDeployment(base);
  assert.equal(plain.vars.OWNER_PORTAL_ENABLED,undefined);
  assert.equal(plain.vars.OWNER_SUPPORT_AUDIT_ENABLED,'false');
  assert.deepEqual(plain.observability,{
   enabled:true,
   logs:{enabled:true,invocation_logs:true},
   traces:{enabled:true}
  });

  const enabledCfg=buildShopUserDeployment({
   ...base,
   OWNER_PORTAL_ENABLED:'true',
   OWNER_SUPPORT_AUDIT_ENABLED:'true'
  });
  assert.equal(enabledCfg.vars.OWNER_PORTAL_ENABLED,'true');
  assert.equal(enabledCfg.vars.OWNER_SUPPORT_AUDIT_ENABLED,'true');
  assert.deepEqual(enabledCfg.observability,{
   enabled:true,
   logs:{enabled:true,invocation_logs:true},
   traces:{enabled:true}
  });
 }
 for(const flag of ['OWNER_PORTAL_ENABLED','OWNER_SUPPORT_AUDIT_ENABLED']){
  for(const badVal of ['yes','1','TRUE','SECRET_PORTAL_CANARY']){
   assert.throws(
    ()=>buildShopUserDeployment({...buildEnv(),[flag]:badVal}),
    error=>error.code==='RELEASE_OWNER_MVP_FLAGS_INVALID'&&!error.message.includes('SECRET_PORTAL_CANARY')
   );
  }
 }
});

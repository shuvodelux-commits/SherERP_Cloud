#!/usr/bin/env node
/**
 * M03 Shop-user Cloudflare Builds release profile.
 * Constructs the existing authenticated Owner Worker at the EXISTING
 * shererp.hisab.workers.dev URL. All account/Shop values come from approved
 * Workers Builds variables, not repository fixtures or GitHub secrets.
 *
 * When optional `SHERERP_SHOP_POOL_BINDINGS` is configured, targets
 * `src/m03-owner-multi-shop-worker.js` (wrapping `m03-owner-redemption-worker.js`)
 * so `PLATFORM_PILOT_DB` and all `SHOP_POOL_01..09` shops authenticate and route
 * automatically to their own isolated Shop D1.
 *
 * No network requests, remote D1 queries, SQL migrations or deployments.
 * Fail closed unless the production branch and explicit Owner-login-only
 * release gate are both selected. This does not prove hosted readiness.
 */
import {readFile,writeFile,lstat,stat} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {buildShopUserCandidate} from './port-p5-shop-user-login.mjs';
import {buildFirstShopCoreCandidate,buildFirstShopDevelopmentCandidate}
  from './m03-first-shop-core-activation.mjs';
import {validateCloudflarePreviewConfig} from './check-cloudflare-preview.mjs';
import {buildPortableOwnerConfig,DEFAULT_OWNER_OTP_RATE_LIMIT_NAMESPACE,parsePortableAccountConfigJson}
  from './portable-account-config.mjs';
import {
  isValidClarityProjectId,
  isValidPosthogHost,
  isValidPosthogPublicKey,
} from '../src/runtime/ux-analytics-config.ts';

const ROOT=fileURLToPath(new URL('../',import.meta.url));
const ADMIN_ORIGIN='https://admin.hisab.workers.dev';
const SHOP_ORIGIN='https://shererp.hisab.workers.dev';
const TARGET='wrangler.shop-user.jsonc';
const POOL_BINDING_RE=/^SHOP_POOL_0[1-9]$/;
const R2_BUCKET_RE=/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/;
const CRON_RE=/^(?:[0-9*/,-]+ ){4}[0-9*/,-]+$/;
const DB_NAME_RE=/^[a-z](?:[a-z0-9_-]{0,61}[a-z0-9])?$/;
const NON_ZERO_UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OWNER_MVP_FLAG_NAMES=Object.freeze([
  'OWNER_PUBLIC_SIGNUP_ENABLED',
  'OWNER_QUICK_PIN_ENABLED',
  'OWNER_STAFF_LOGIN_ENABLED',
  'OWNER_STAFF_RBAC_ENABLED',
  'OWNER_HISABIQ_UI_DEFAULT_ENABLED',
  'OWNER_R2_BACKUP_ENABLED',
  'OWNER_DELTA_SYNC_ENABLED',
  'OWNER_PORTAL_ENABLED',
  'OWNER_SUPPORT_AUDIT_ENABLED',
  'OWNER_UX_ANALYTICS_ENABLED'
]);
const WORKER_OBSERVABILITY=Object.freeze({
  enabled:true,
  logs:Object.freeze({enabled:true,invocation_logs:true}),
  traces:Object.freeze({enabled:true})
});
// Fixed codes identify a failed protected build gate without printing any
// account, Shop, Google client, release evidence or user-supplied value.
const SAFE_CODES=new Set([
  'RELEASE_OWNED_BY_PRIVATE_PROVISIONER','RELEASE_BUILD_CONTEXT_INVALID',
  'RELEASE_OWNER_LOGIN_APPROVAL_INVALID','RELEASE_CLOUDFLARE_ACCOUNT_MISMATCH',
  'RELEASE_SHOP_MANIFEST_INVALID','RELEASE_GENERATED_CONFIG_INVALID',
  'RELEASE_PORTABLE_CONFIG_INVALID',
  'RELEASE_SHOP_POOL_INVALID','RELEASE_OWNER_MVP_FLAGS_INVALID',
  'RELEASE_UX_ANALYTICS_INVALID',
  'RELEASE_R2_BACKUP_INVALID',
  'RELEASE_CUSTOM_ORIGINS_INVALID',
  'RELEASE_MODE_INVALID','RELEASE_COMMIT_PIN_INVALID',
  'RELEASE_COMMIT_PIN_MISMATCH','RELEASE_READINESS_JSON_INVALID',
  'RELEASE_READINESS_PROFILE_MISMATCH','RELEASE_MODE_REQUIRED_FOR_CORE',
  'RELEASE_DEVELOPMENT_CONFIRMATION_REQUIRED',
  'RELEASE_DEV_FLAGS_INVALID','RELEASE_DEV_FLAGS_FORBIDDEN',
  'RELEASE_POLICY_MISMATCH'
]);
const invalid=(code='RELEASE_POLICY_MISMATCH')=>{
  const error=new TypeError('Shop-user deployment configuration unavailable (values withheld)');
  error.code=SAFE_CODES.has(code)?code:'RELEASE_POLICY_MISMATCH';
  throw error;
};

function isNonZeroUuid(value){
  return typeof value==='string'&&NON_ZERO_UUID_RE.test(value)&&!/^0+-0+-0+-0+-0+$/.test(value);
}

function deriveOtpRateLimitNamespace(ownerNamespaceId){
  const raw=String(ownerNamespaceId??'').trim();
  return raw===DEFAULT_OWNER_OTP_RATE_LIMIT_NAMESPACE?'658962':DEFAULT_OWNER_OTP_RATE_LIMIT_NAMESPACE;
}

function parsePoolBindings(raw,usedBindings,usedDbNames,usedDbIds){
  if(raw===undefined||raw===null||String(raw).trim()==='')return [];
  if(typeof raw!=='string'||raw.length>8192)invalid('RELEASE_SHOP_POOL_INVALID');
  let parsed;
  try{parsed=JSON.parse(raw);}catch{invalid('RELEASE_SHOP_POOL_INVALID');}
  if(!Array.isArray(parsed)||parsed.length===0||parsed.length>9)invalid('RELEASE_SHOP_POOL_INVALID');
  const out=[];
  for(const item of parsed){
    if(!item||typeof item!=='object'||Array.isArray(item))invalid('RELEASE_SHOP_POOL_INVALID');
    const binding=typeof item.binding==='string'?item.binding.trim():'';
    const dbName=typeof item.database_name==='string'
      ?item.database_name.trim()
      :(typeof item.databaseName==='string'?item.databaseName.trim():'');
    const dbId=typeof item.database_id==='string'
      ?item.database_id.trim().toLowerCase()
      :(typeof item.databaseId==='string'?item.databaseId.trim().toLowerCase():'');
    if(!POOL_BINDING_RE.test(binding)||!DB_NAME_RE.test(dbName)||!isNonZeroUuid(dbId))
      invalid('RELEASE_SHOP_POOL_INVALID');
    if(usedBindings.has(binding)||usedDbNames.has(dbName)||usedDbIds.has(dbId))
      invalid('RELEASE_SHOP_POOL_INVALID');
    usedBindings.add(binding);
    usedDbNames.add(dbName);
    usedDbIds.add(dbId);
    out.push({
      binding,
      database_name:dbName,
      database_id:dbId,
      remote:false
    });
  }
  return out;
}

function parseOwnerMvpFlags(env){
  const entries=[];
  for(const name of OWNER_MVP_FLAG_NAMES){
    const raw=env[name];
    if(raw===undefined||raw===null||raw==='')continue;
    if(raw!=='true'&&raw!=='false')invalid('RELEASE_OWNER_MVP_FLAGS_INVALID');
    entries.push([name,raw]);
  }
  return entries;
}

function parseUxAnalyticsVars(env){
  const entries=[];
  for(const [name,validate] of [
    ['UX_CLARITY_PROJECT_ID',isValidClarityProjectId],
    ['UX_POSTHOG_PUBLIC_KEY',isValidPosthogPublicKey],
    ['UX_POSTHOG_HOST',isValidPosthogHost],
  ]){
    const raw=env[name];
    if(raw===undefined||raw===null||raw==='')continue;
    if(!validate(raw))invalid('RELEASE_UX_ANALYTICS_INVALID');
    entries.push([name,raw]);
  }
  return entries;
}

function isValidHttpsOrigin(raw){
  if(typeof raw!=='string'||raw.length>255)return false;
  try{
    const parsed=new URL(raw);
    return parsed.protocol==='https:'&&
      parsed.origin===raw&&
      !parsed.username&&
      !parsed.password&&
      parsed.hostname.includes('.')&&
      !parsed.hostname.endsWith('.');
  }catch{
    return false;
  }
}

function parseR2BackupBucket(raw){
  if(raw===undefined||raw===null||String(raw).trim()==='')return null;
  if(typeof raw!=='string')invalid('RELEASE_R2_BACKUP_INVALID');
  const trimmed=raw.trim().toLowerCase();
  if(!R2_BUCKET_RE.test(trimmed))invalid('RELEASE_R2_BACKUP_INVALID');
  return trimmed;
}

function parseR2BackupCron(raw,hasBucket){
  if(raw===undefined||raw===null||String(raw).trim()==='')return null;
  if(!hasBucket||typeof raw!=='string')invalid('RELEASE_R2_BACKUP_INVALID');
  const normalized=raw.trim().replace(/\s+/g,' ');
  if(normalized.length>64||!CRON_RE.test(normalized))invalid('RELEASE_R2_BACKUP_INVALID');
  return normalized;
}

function parseR2RetentionDays(raw){
  if(raw===undefined||raw===null||String(raw).trim()==='')return null;
  const str=String(raw).trim();
  if(!/^[0-9]{1,3}$/.test(str))invalid('RELEASE_R2_BACKUP_INVALID');
  const n=Number(str);
  if(!Number.isInteger(n)||n<7||n>365)invalid('RELEASE_R2_BACKUP_INVALID');
  return String(n);
}

function parseCustomOrigins(env){
  const entries=[];
  let effectiveOwner=SHOP_ORIGIN;
  let effectiveAdmin=ADMIN_ORIGIN;
  for(const [name,assign] of [
    ['OWNER_AUTH_ORIGIN',v=>{effectiveOwner=v;}],
    ['PLATFORM_AUTH_ORIGIN',v=>{effectiveAdmin=v;}]
  ]){
    const raw=env[name];
    if(raw===undefined||raw===null||raw==='')continue;
    if(!isValidHttpsOrigin(raw))invalid('RELEASE_CUSTOM_ORIGINS_INVALID');
    assign(raw);
    entries.push([name,raw]);
  }
  if(entries.length>0&&effectiveOwner===effectiveAdmin){
    invalid('RELEASE_CUSTOM_ORIGINS_INVALID');
  }
  return entries;
}

export function buildShopUserDeployment(env){
  // Once the private multi-Shop publisher owns the Worker, the legacy
  // single-Shop Builds generator must never upload a stale binding roster.
  // This flag is a one-time operator setting, not browser-controlled.
  if(env?.SHERERP_DEPLOYMENT_OWNER==='PRIVATE_PROVISIONER')invalid('RELEASE_OWNED_BY_PRIVATE_PROVISIONER');
  if(!env||env.WORKERS_CI!=='1'||env.WORKERS_CI_BRANCH!=='main')
    invalid('RELEASE_BUILD_CONTEXT_INVALID');

  // Portable single-variable mode: one secret-free HISABIQ_DEPLOY_CONFIG_JSON
  // deploys the full multi-shop Owner Worker to any Cloudflare account/domain.
  if(typeof env.HISABIQ_DEPLOY_CONFIG_JSON==='string'&&env.HISABIQ_DEPLOY_CONFIG_JSON.trim()){
    let portable;
    try{portable=parsePortableAccountConfigJson(env.HISABIQ_DEPLOY_CONFIG_JSON);}
    catch{invalid('RELEASE_PORTABLE_CONFIG_INVALID');}
    if(typeof env.CLOUDFLARE_ACCOUNT_ID==='string'&&env.CLOUDFLARE_ACCOUNT_ID.length>0&&
       env.CLOUDFLARE_ACCOUNT_ID.toLowerCase()!==portable.accountId)
      invalid('RELEASE_CLOUDFLARE_ACCOUNT_MISMATCH');
    return buildPortableOwnerConfig(portable,{configInWranglerDir:false});
  }

  if(env.SHERERP_OWNER_LOGIN_RELEASE!=='OWNER_LOGIN_ONLY_APPROVED')
    invalid('RELEASE_OWNER_LOGIN_APPROVAL_INVALID');
  if(typeof env.CLOUDFLARE_ACCOUNT_ID==='string'&&env.CLOUDFLARE_ACCOUNT_ID.length>0&&
     env.CLOUDFLARE_ACCOUNT_ID!==env.SHERERP_ACCOUNT_ID)
    invalid('RELEASE_CLOUDFLARE_ACCOUNT_MISMATCH');

  // The portable instance validator provides strict shape, UUID, origin,
  // account, Google-client and namespace checks; no new auth mechanism.
  const manifest={
    formatVersion:1,
    accountId:env.SHERERP_ACCOUNT_ID,
    workersSubdomain:'hisab',
    workers:{admin:'admin',owner:'shererp'},
    origins:{admin:ADMIN_ORIGIN,owner:SHOP_ORIGIN},
    googleClientId:env.SHERERP_OWNER_GOOGLE_CLIENT_ID,
    d1:{
      control:{name:env.SHERERP_CONTROL_DB_NAME,id:env.SHERERP_CONTROL_DB_ID},
      pilot:{
        name:env.SHERERP_SHOP_DB_NAME,
        id:env.SHERERP_SHOP_DB_ID,
        shopId:env.SHERERP_SHOP_ID,
        marker:env.SHERERP_SHOP_MARKER
      }
    },
    rateLimits:{
      // Separate reserved namespace for Admin, never bound in this profile.
      adminNamespaceId:env.SHERERP_OWNER_RATE_LIMIT_NAMESPACE==='1'?'2':'1',
      ownerNamespaceId:env.SHERERP_OWNER_RATE_LIMIT_NAMESPACE
    }
  };
  let candidate;
  try{candidate=buildShopUserCandidate(manifest,SHOP_ORIGIN);}
  catch{invalid('RELEASE_SHOP_MANIFEST_INVALID');}

  // The P5 draft lives under .wrangler/portable-instance; the generated
  // production profile is at repo root. Convert ONLY known relative paths.
  const rootPath=path=>{
    if(typeof path!=='string'||!path.startsWith('../../')||
      path.includes('..',6))invalid('RELEASE_GENERATED_CONFIG_INVALID');
    return path.slice(6);
  };
  const config={
    ...candidate,
    main:rootPath(candidate.main),
    assets:{...candidate.assets,directory:rootPath(candidate.assets.directory)},
    d1_databases:candidate.d1_databases.map(db=>({
      ...db,migrations_dir:rootPath(db.migrations_dir)
    }))
  };
  if(config.name!=='shererp'||
    config.main!=='src/m03-owner-redemption-worker.js'||
    config.assets.directory!=='dist-owner'||
    config.vars.OWNER_LOGIN_ENABLED!=='true'||
    config.vars.OWNER_GMAIL_SIGNUP_ENABLED!=='true'||
    config.vars.OWNER_DASHBOARD_BOOTSTRAP_ENABLED!=='true'||
    config.d1_databases.length!==2||
    config.d1_databases[0].binding!=='CONTROL_DB'||
    config.d1_databases[1].binding!=='PLATFORM_PILOT_DB'||
    config.ratelimits.length!==1||
    config.ratelimits[0].name!=='OWNER_INGRESS')
    invalid('RELEASE_GENERATED_CONFIG_INVALID');

  const poolBindings=parsePoolBindings(
    env.SHERERP_SHOP_POOL_BINDINGS,
    new Set(['CONTROL_DB','PLATFORM_PILOT_DB']),
    new Set([env.SHERERP_CONTROL_DB_NAME,env.SHERERP_SHOP_DB_NAME]),
    new Set([env.SHERERP_CONTROL_DB_ID,env.SHERERP_SHOP_DB_ID])
  );
  const ownerMvpFlags=parseOwnerMvpFlags(env);
  const uxAnalyticsVars=parseUxAnalyticsVars(env);
  const customOrigins=parseCustomOrigins(env);
  const r2BackupBucket=parseR2BackupBucket(env.SHERERP_R2_BACKUP_BUCKET);
  const r2BackupCron=parseR2BackupCron(env.SHERERP_R2_BACKUP_CRON,Boolean(r2BackupBucket));
  const r2RetentionDays=parseR2RetentionDays(env.OWNER_R2_BACKUP_RETENTION_DAYS);
  const finalize=baseConfig=>(poolBindings.length>0||ownerMvpFlags.length>0||uxAnalyticsVars.length>0||customOrigins.length>0||r2BackupBucket||r2BackupCron||r2RetentionDays)
    ?{
      ...baseConfig,
      observability:WORKER_OBSERVABILITY,
      ...(poolBindings.length>0?{main:'src/m03-owner-multi-shop-worker.js'}:{}),
      d1_databases:[...baseConfig.d1_databases,...poolBindings],
      ...(r2BackupBucket?{r2_buckets:[{binding:'HISABIQ_SYNC_R2',bucket_name:r2BackupBucket}]}:{}),
      ...(r2BackupCron?{triggers:{crons:[r2BackupCron]}}:{}),
      ratelimits:[
        ...baseConfig.ratelimits,
        {
          name:'OWNER_OTP_LIMITER',
          namespace_id:deriveOtpRateLimitNamespace(baseConfig.ratelimits[0].namespace_id),
          simple:{limit:5,period:60}
        }
      ],
      vars:{
        ...baseConfig.vars,
        ...Object.fromEntries(ownerMvpFlags),
        ...Object.fromEntries(uxAnalyticsVars),
        ...Object.fromEntries(customOrigins),
        ...(r2RetentionDays?{OWNER_R2_BACKUP_RETENTION_DAYS:r2RetentionDays}:{})
      }
    }
    :{...baseConfig,observability:WORKER_OBSERVABILITY};

  // Workers Builds is still the ONLY deploy owner for the one-Shop pilot.
  // An approved core release (first activation OR current-core refresh) is
  // pinned to one exact main SHA and fresh, read-only LIVE D1 proof. A merge
  // cannot silently redeploy login-only or enable an unreviewed feature.
  if(env.SHERERP_FIRST_SHOP_CORE_RELEASE===undefined){
    if(env.SHERERP_DEVELOPMENT_MODULE_FLAGS!==undefined)
      invalid('RELEASE_DEV_FLAGS_FORBIDDEN');
    // Incomplete protected refresh metadata must NEVER silently produce a
    // login-only profile and reset an already-enabled Shop's core flags.
    if(env.SHERERP_FIRST_SHOP_CORE_RELEASE_COMMIT!==undefined||
       env.SHERERP_FIRST_SHOP_CORE_READINESS_JSON!==undefined||
       env.SHERERP_DEVELOPMENT_CORE_CONFIRMATION!==undefined)
      invalid('RELEASE_MODE_REQUIRED_FOR_CORE');
    return finalize(config);
  }
  // This is a one-time operator opt-in for an already-activated development
  // Shop. Stale production SHA/report inputs are intentionally not consulted:
  // the five pre-approved core flags remain identical across main commits,
  // and optional SHERERP_DEVELOPMENT_MODULE_FLAGS can preserve explicit
  // development module switches without enabling forbidden auth/audit flags.
  if(env.SHERERP_FIRST_SHOP_CORE_RELEASE==='DEVELOPMENT_AUTO'){
    if(env.SHERERP_DEVELOPMENT_CORE_CONFIRMATION!==
       'EXISTING_SHOP_CORE_VERIFIED')
      invalid('RELEASE_DEVELOPMENT_CONFIRMATION_REQUIRED');
    try{return finalize(buildFirstShopDevelopmentCandidate(config,
      env.SHERERP_DEVELOPMENT_CORE_CONFIRMATION,
      env.SHERERP_DEVELOPMENT_MODULE_FLAGS));}
    catch(error){
      if(error?.message==='RELEASE_DEV_FLAGS_INVALID')
        invalid('RELEASE_DEV_FLAGS_INVALID');
      invalid('RELEASE_READINESS_PROFILE_MISMATCH');
    }
  }
  if(env.SHERERP_DEVELOPMENT_MODULE_FLAGS!==undefined)
    invalid('RELEASE_DEV_FLAGS_FORBIDDEN');
  const sha=/^[a-f0-9]{40}$/;
  if(!['FIRST_SHOP_CORE_MVP_TEST_ONLY','FIRST_SHOP_CORE_MVP_REFRESH']
       .includes(env.SHERERP_FIRST_SHOP_CORE_RELEASE))
    invalid('RELEASE_MODE_INVALID');
  if(!sha.test(env.WORKERS_CI_COMMIT_SHA)||
     !sha.test(env.SHERERP_FIRST_SHOP_CORE_RELEASE_COMMIT))
    invalid('RELEASE_COMMIT_PIN_INVALID');
  if(env.WORKERS_CI_COMMIT_SHA!==env.SHERERP_FIRST_SHOP_CORE_RELEASE_COMMIT)
    invalid('RELEASE_COMMIT_PIN_MISMATCH');
  if(typeof env.SHERERP_FIRST_SHOP_CORE_READINESS_JSON!=='string'||
     env.SHERERP_FIRST_SHOP_CORE_READINESS_JSON.length>4000)
    invalid('RELEASE_READINESS_JSON_INVALID');
  let evidence;
  try{evidence=JSON.parse(env.SHERERP_FIRST_SHOP_CORE_READINESS_JSON);}
  catch{invalid('RELEASE_READINESS_JSON_INVALID');}
  try{
    return finalize(buildFirstShopCoreCandidate(config,evidence,
      env.SHERERP_FIRST_SHOP_CORE_RELEASE));
  }catch{invalid('RELEASE_READINESS_PROFILE_MISMATCH');}
}

/** Create the ignored root config without ever replacing a different file. */
export async function writeShopUserDeployment(env,root=ROOT){
  const config=buildShopUserDeployment(env);
  const path=join(resolve(root),TARGET);
  const contents=JSON.stringify(config,null,2)+'\n';
  try{
    const st=await lstat(path);
    if(!st.isFile()||st.isSymbolicLink()||await readFile(path,'utf8')!==contents)
      throw new Error('Refusing to overwrite existing shop-user configuration');
    return path;
  }catch(error){if(error.code!=='ENOENT')throw error;}
  try{
    await writeFile(path,contents,{flag:'wx',mode:0o600});
  }catch(error){
    if(error.code!=='EEXIST' || await readFile(path,'utf8')!==contents)
      throw new Error('Refusing to overwrite existing shop-user configuration');
  }
  return path;
}

async function main(){
  if(process.argv.length!==3||process.argv[2]!=='--generate')invalid();
  // A build-only profile cannot silently turn the public PR Preview into a
  // financial Worker even if a shared build script changes later.
  const preview=JSON.parse(await readFile(join(ROOT,'wrangler.preview.jsonc'),'utf8'));
  validateCloudflarePreviewConfig(preview);
  // Require the unchanged Owner frontend build BEFORE preparing a deploy.
  for(const name of ['index.html','owner-erp.html']){
    if(!(await stat(join(ROOT,'dist-owner',name))).isFile())invalid();
  }
  await writeShopUserDeployment(process.env);
  process.stdout.write('Shop-user deployment profile prepared; hosted Cloudflare/Owner identity verification is still required\n');
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  main().catch(error=>{
    const code=SAFE_CODES.has(error?.code)?error.code:'RELEASE_POLICY_MISMATCH';
    process.stderr.write('Shop-user deployment blocked ['+code+']: check protected Builds configuration and approved release evidence (values withheld)\n');
    process.exitCode=1;
  });
}

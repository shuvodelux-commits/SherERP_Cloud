import {fenceOwnerSession,finishOwnerLogin} from './platform-owner-write-session.js';
import {OWNER_SESSION_FRESH_SQL} from './platform-owner-session-deadline.js';
import {verifyGoogleLoginIdToken} from './google-id-token.js';
import {createOpaqueSessionToken,hashOpaqueSessionToken} from './session-token.js';
import {pilotShopConfiguration,pilotShopIdentityMatches} from './platform-shop-binding.js';

const NOW="CAST(unixepoch('subsec') * 1000 AS INTEGER)";
const CURRENT_OWNER=`FROM platform_first_shop_owners o
  JOIN platform_shop_owner_access a ON a.shop_id=o.shop_id AND a.enabled=1
  JOIN platform_shop_bindings b ON b.shop_id=o.shop_id`;

const pilotTuple=({shopId,databaseId,databaseMarker})=>[shopId,databaseId,databaseMarker];

async function readOwnerRecoveryOverride(controlDb,shopId){
  if(typeof controlDb?.prepare!=='function'||!shopId){
    return {tableReady:false,override:null};
  }
  try{
    const row=await controlDb.prepare(`
      SELECT shop_id AS shopId, approved_email AS approvedEmail, issuer, subject, status, security_epoch AS securityEpoch
      FROM platform_owner_recovery_overrides
      WHERE shop_id = ?
      LIMIT 1
    `).bind(shopId).first();
    return {tableReady:true,override:row||null};
  }catch{
    return {tableReady:false,override:null};
  }
}

// Internal service. The caller must pass the result of freshly verifying a
// Google credential and its server-issued challenge, never browser-supplied claims.
export async function issueOwnerSession(env,verifiedIdentity,{challengeHash=null,nonce=null}={}){
  if(typeof verifiedIdentity?.issuer!=='string'||typeof verifiedIdentity.subject!=='string')return null;
  const config=pilotShopConfiguration(env);
  if(!config||!await pilotShopIdentityMatches(config))return null;
  const {tableReady:overrideTableReady,override}=await readOwnerRecoveryOverride(env.CONTROL_DB,config.shopId);
  if(override){
    if(override.status!=='ACTIVE'||
       override.issuer!==verifiedIdentity.issuer||
       override.subject!==verifiedIdentity.subject){
      return null;
    }
  }
  const ownerJoin=override
    ?`${CURRENT_OWNER} JOIN platform_owner_recovery_overrides r ON r.shop_id=o.shop_id AND r.status='ACTIVE'`
    :CURRENT_OWNER;
  const ownerSubjectPred=override
    ?'r.issuer=? AND r.subject=?'
    :(overrideTableReady
      ?'o.issuer=? AND o.subject=? AND NOT EXISTS(SELECT 1 FROM platform_owner_recovery_overrides r WHERE r.shop_id=o.shop_id)'
      :'o.issuer=? AND o.subject=?');
  if(env.OWNER_WRITE_GRANTS_ENABLED==='true'){
    const previous=await env.CONTROL_DB.prepare(`SELECT s.token_hash ${ownerJoin}
      JOIN platform_shop_owner_sessions s ON s.shop_id=o.shop_id
      WHERE o.shop_id=? AND b.database_id=? AND b.database_marker=? AND ${ownerSubjectPred}
      AND (? IS NULL OR EXISTS(SELECT 1 FROM platform_shop_owner_login_challenges c
        WHERE c.shop_id=o.shop_id AND c.challenge_hash=? AND c.nonce=? AND c.expires_at_ms>${NOW}))`)
      .bind(...pilotTuple(config),verifiedIdentity.issuer,verifiedIdentity.subject,challengeHash,challengeHash,nonce).first();
    await fenceOwnerSession(env,previous?.token_hash);
  }
  const token=createOpaqueSessionToken();
  const hash=await hashOpaqueSessionToken(token);
  const issued=await env.CONTROL_DB.prepare(`INSERT INTO platform_shop_owner_sessions
    (shop_id,token_hash,issued_at_ms,challenge_hash)
    SELECT o.shop_id,?,${NOW},? ${ownerJoin}
    WHERE o.shop_id=? AND b.database_id=? AND b.database_marker=? AND ${ownerSubjectPred}
    AND (? IS NULL OR EXISTS(SELECT 1 FROM platform_shop_owner_login_challenges c
      WHERE c.shop_id=o.shop_id AND c.challenge_hash=? AND c.nonce=? AND c.expires_at_ms>${NOW}))
    ON CONFLICT(shop_id) DO UPDATE SET token_hash=excluded.token_hash,
      issued_at_ms=excluded.issued_at_ms,challenge_hash=excluded.challenge_hash
    RETURNING shop_id`)
    .bind(hash,challengeHash,...pilotTuple(config),verifiedIdentity.issuer,verifiedIdentity.subject,challengeHash,challengeHash,nonce).first();
  return issued?finishOwnerLogin(env,token):null;
}

// Shared server-side lookup for a hash derived from an opaque Owner session.
export function prepareCurrentOwnerPlacement(control, tokenHash) {
  return control.prepare(`SELECT o.shop_id AS shopId,r.display_name AS displayName,o.subject,
    b.database_id AS databaseId,b.database_marker AS databaseMarker ${CURRENT_OWNER}
    JOIN platform_shop_owner_sessions s ON s.shop_id=o.shop_id
    JOIN platform_shop_reservations r ON r.shop_id=o.shop_id
    WHERE s.token_hash=? AND ${OWNER_SESSION_FRESH_SQL}`).bind(tokenHash);
}

async function readOwnerContext(env,token){
  const hash=await hashOpaqueSessionToken(token);
  const config=pilotShopConfiguration(env);
  if(!hash||!config||!await pilotShopIdentityMatches(config))return null;
  const current=await prepareCurrentOwnerPlacement(env.CONTROL_DB,hash).first();
  if(!(current?.shopId===config.shopId&&current.databaseId===config.databaseId&&
    current.databaseMarker===config.databaseMarker))return null;
  const {override}=await readOwnerRecoveryOverride(env.CONTROL_DB,config.shopId);
  if(override){
    if(override.status!=='ACTIVE'||typeof override.subject!=='string'||!override.subject)return null;
    return {...current,subject:override.subject};
  }
  return current;
}

export async function validateOwnerSession(env,token,{dashboard=false,includeOwnerSubject=false}={}){
  const current=await readOwnerContext(env,token);
  if(!current)return null;
  const session={shopId:current.shopId,role:'Owner',
    ...(includeOwnerSubject?{ownerSubject:current.subject}:{})};
  if(!dashboard)return session;
  return {...session,dashboard:{displayName:current.displayName,dataAvailable:false}};
}

export async function revokeOwnerSession(env,token){
  const hash=await hashOpaqueSessionToken(token);
  const config=pilotShopConfiguration(env);
  if(!hash||!config)return false;
  await fenceOwnerSession(env,hash);
  const result=await env.CONTROL_DB.prepare(`DELETE FROM platform_shop_owner_sessions
    WHERE shop_id=? AND token_hash=? AND EXISTS(
      SELECT 1 FROM platform_shop_bindings b
      WHERE b.shop_id=platform_shop_owner_sessions.shop_id AND b.database_id=? AND b.database_marker=?
    ) RETURNING shop_id`).bind(config.shopId,hash,config.databaseId,config.databaseMarker).first();
  return result!==null;
}


export async function beginOwnerGoogleLogin(env){
  const config=pilotShopConfiguration(env);
  if(!config||!await pilotShopIdentityMatches(config))return null;
  const browserToken=createOpaqueSessionToken();
  const hash=await hashOpaqueSessionToken(browserToken);
  const nonce=btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
  const db=env.CONTROL_DB;
  const [,inserted]=await db.batch([
    db.prepare(`DELETE FROM platform_shop_owner_login_challenges WHERE expires_at_ms<=${NOW}`),
    db.prepare(`INSERT INTO platform_shop_owner_login_challenges (challenge_hash,shop_id,nonce,expires_at_ms)
      SELECT ?,o.shop_id,?,${NOW}+120000 ${CURRENT_OWNER}
      WHERE o.shop_id=? AND b.database_id=? AND b.database_marker=?`).bind(hash,nonce,...pilotTuple(config)),
  ]);
  return inserted.success&&inserted.meta.changes===1?{browserToken,nonce}:null;
}

export async function loginOwnerWithGoogle(env,{browserToken,credential}){
  const config=pilotShopConfiguration(env);
  const challengeHash=await hashOpaqueSessionToken(browserToken);
  if(!config||!challengeHash)return null;
  const challenge=await env.CONTROL_DB.prepare(`SELECT nonce
    FROM platform_shop_owner_login_challenges WHERE shop_id=? AND challenge_hash=? AND expires_at_ms>${NOW}`)
    .bind(config.shopId,challengeHash).first();
  if(!challenge)return null;
  const identity=await verifyGoogleLoginIdToken({
    token:credential,clientId:env.PLATFORM_OWNER_CLIENT_ID,expectedNonce:challenge.nonce,
  });
  return identity?issueOwnerSession(env,identity,{challengeHash,nonce:challenge.nonce}):null;
}

export async function signOutOwnerBrowser(env,{sessionToken,browserToken}){
  const config=pilotShopConfiguration(env);
  if(!config)return false;
  const [sessionHash,challengeHash]=await Promise.all([
    hashOpaqueSessionToken(sessionToken),hashOpaqueSessionToken(browserToken),
  ]);
  if(!sessionHash&&!challengeHash)return true;
  const db=env.CONTROL_DB;
  if(env.OWNER_WRITE_GRANTS_ENABLED==='true'){
    const current=await db.prepare(`SELECT s.token_hash FROM platform_shop_owner_sessions s
      JOIN platform_shop_bindings b ON b.shop_id=s.shop_id
      WHERE s.shop_id=? AND b.database_id=? AND b.database_marker=? AND (s.token_hash=? OR s.challenge_hash=?)`)
      .bind(...pilotTuple(config),sessionHash,challengeHash).first();
    await fenceOwnerSession(env,current?.token_hash);
  }
  const results=await db.batch([
    db.prepare(`DELETE FROM platform_shop_owner_login_challenges WHERE shop_id=? AND challenge_hash=?`)
      .bind(config.shopId,challengeHash),
    ...(env.OWNER_GMAIL_SIGNUP_ENABLED==='true'?[db.prepare(
      'DELETE FROM platform_owner_gmail_challenges WHERE shop_id=? AND challenge_hash=?',
    ).bind(config.shopId,challengeHash)]:[]),
    db.prepare(`DELETE FROM platform_shop_owner_sessions WHERE shop_id=? AND (token_hash=? OR challenge_hash=?)`)
      .bind(config.shopId,sessionHash,challengeHash),
  ]);
  return results.every(result=>result.success===true);
}

const byId=id=>document.getElementById(id);
const panels=[...document.querySelectorAll('[data-auth-panel]')];
const status=byId('status');
const mount=byId('google-button');
const invite=byId('invite-code');
const cancel=byId('cancel-google');

const toLatinDigits=value=>String(value??'').replace(/[০-৯]/g,d=>String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
const normalizeBdMobile=value=>{
  const cleaned=toLatinDigits(value).trim().replace(/[\s-]/g,'');
  if(/^\+?8801[3-9]\d{8}$/.test(cleaned))return cleaned.replace(/^\+?880/,'0');
  if(/^1[3-9]\d{8}$/.test(cleaned))return '0'+cleaned;
  return cleaned;
};

const i18n={
  en:{
    brandDesc:'Sales, stock, dues and cash — in one calm place.',
    tabSignIn:'Sign in',tabRegister:'Register',ownerSignIn:'Shop Owner sign-in',
    gmailHelp:'Use the Gmail address your Super Admin approved for this shop.',
    or:'or',quickPin:'Quick PIN',staffSignIn:'Staff sign-in',
    staffLoginSub:'Sign in with the mobile number and password set by your Shop Owner.',
    acceptInvite:'Accept invitation',
    forgotLink:'Forgot PIN or password?',quickPinTitle:'Quick PIN',
    quickPinHint:'Enter mobile and 6-digit PIN.',mobileLabel:'Mobile',pinLabel:'6-digit PIN',
    signInBtn:'Sign in',backBtn:'Back',setPinTitle:'Set Quick PIN',deviceLabel:'Device name',
    savePinBtn:'Save PIN',inviteCodeLabel:'Owner invitation code',continueSetupBtn:'Continue setup',
    shopIdLabel:'Shop ID',selectShopLabel:'Select shop',passwordLabel:'Password',
    activateStaffBtn:'First time? Set password',forgotPasswordLink:'Forgot password?',
    activateStaffTitle:'Set staff password',
    activateStaffSub:'Enter your mobile number and the 6-digit code from your Shop Owner. Your shop is found automatically.',
    activationCodeLabel:'6-digit code',
    newPasswordLabel:'New password',activateBtn:'Save password',recoveryTitle:'Recovery',
    recoverySub:'Enter your Owner Gmail to receive a 6-digit recovery code.',
    gmailLabel:'Owner Gmail',otpLabel:'6-digit Gmail code',sendCodeBtn:'Send 6-digit code',
    verifyCodeBtn:'Verify 6-digit code',signInGoogleBtn:'Sign in with Google',
    googleTitle:'Continue with Google',cancelBtn:'Cancel',setupPinBtn:'Set up Quick PIN',
    signOutBtn:'Sign out',
  },
  bn:{
    brandDesc:'বিক্রি, স্টক, বাকি ও নগদ — সব এক জায়গায়।',
    tabSignIn:'সাইন ইন',tabRegister:'রেজিস্ট্রেশন',ownerSignIn:'দোকান মালিক সাইন ইন',
    gmailHelp:'সুপার অ্যাডমিনের অনুমোদিত জিমেইল দিয়ে সাইন ইন করুন।',
    or:'অথবা',quickPin:'কুইক পিন',staffSignIn:'স্টাফ সাইন ইন',
    staffLoginSub:'দোকান মালিকের দেওয়া মোবাইল নম্বর ও পাসওয়ার্ড দিয়ে সাইন ইন করুন।',
    acceptInvite:'ইনভাইট গ্রহণ করুন',
    forgotLink:'পিন বা পাসওয়ার্ড ভুলে গেছেন?',quickPinTitle:'কুইক পিন',
    quickPinHint:'মোবাইল নম্বর ও ৬ সংখ্যার পিন দিন।',mobileLabel:'মোবাইল নম্বর',pinLabel:'৬ সংখ্যার পিন',
    signInBtn:'সাইন ইন',backBtn:'ফিরে যান',setPinTitle:'কুইক পিন সেট করুন',deviceLabel:'ডিভাইসের নাম',
    savePinBtn:'পিন সেভ করুন',inviteCodeLabel:'মালিক ইনভাইট কোড',continueSetupBtn:'পরবর্তী ধাপ',
    shopIdLabel:'শপ আইডি',selectShopLabel:'দোকান বাছুন',passwordLabel:'পাসওয়ার্ড',
    activateStaffBtn:'প্রথমবার? পাসওয়ার্ড সেট করুন',forgotPasswordLink:'পাসওয়ার্ড ভুলে গেছেন?',
    activateStaffTitle:'স্টাফ পাসওয়ার্ড সেট করুন',
    activateStaffSub:'আপনার মোবাইল নম্বর ও দোকান মালিকের দেওয়া ৬ সংখ্যার কোড দিন। দোকান স্বয়ংক্রিয়ভাবে খুঁজে পাওয়া যাবে।',
    activationCodeLabel:'৬ সংখ্যার কোড',
    newPasswordLabel:'নতুন পাসওয়ার্ড',activateBtn:'পাসওয়ার্ড সেভ করুন',recoveryTitle:'অ্যাকাউন্ট রিকভারি',
    recoverySub:'৬ সংখ্যার রিকভারি কোড পেতে মালিকের জিমেইল দিন।',
    gmailLabel:'মালিকের জিমেইল',otpLabel:'৬ সংখ্যার জিমেইল কোড',sendCodeBtn:'৬ সংখ্যার কোড পাঠান',
    verifyCodeBtn:'কোড যাচাই করুন',signInGoogleBtn:'Google দিয়ে সাইন ইন',
    googleTitle:'Google দিয়ে চালিয়ে যান',cancelBtn:'বাতিল',setupPinBtn:'কুইক পিন সেট করুন',
    signOutBtn:'সাইন আউট',
  },
};

let activeLang='en';
function applyLang(lang){
  activeLang=lang==='bn'?'bn':'en';
  const dict=i18n[activeLang];
  document.documentElement.lang=activeLang;
  for(const el of document.querySelectorAll('[data-i18n]')){
    const key=el.dataset.i18n;
    if(key&&dict[key])el.textContent=dict[key];
  }
  const startBtn=byId('start-login');
  if(startBtn){
    if(activeLang==='bn')startBtn.textContent=gmailMode?'Google দিয়ে সাইন ইন':'সাইন ইন শুরু করুন';
    else startBtn.textContent=gmailMode?'Sign in with Google':'Start sign-in';
  }
  for(const btn of document.querySelectorAll('[data-lang]')){
    const active=btn.dataset.lang===activeLang;
    btn.classList.toggle('is-active',active);
    btn.setAttribute('aria-pressed',String(active));
  }
}

for(const btn of document.querySelectorAll('[data-lang]')){
  btn.addEventListener('click',()=>applyLang(btn.dataset.lang));
}

const MIN_WORKING_MS=280;
const SUCCESS_HOLD_MS=280;
const PANEL_DEPTH={
  login:0,
  'quick-pin-login':1,
  setup:1,
  'staff-login':1,
  recovery:1,
  google:1,
  'staff-activate':2,
  'quick-pin-setup':2,
  'signed-in':3,
};
let activeView='login';

const prefersReducedMotion=()=>typeof window.matchMedia==='function'&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function waitMinBeat(startedAt,minMs=MIN_WORKING_MS){
  if(prefersReducedMotion())return;
  const remaining=Math.max(0,minMs-(Date.now()-startedAt));
  if(remaining>0)await sleep(remaining);
}
function triggerShake(el){
  if(!el||prefersReducedMotion())return;
  el.classList.remove('is-shake');
  void el.offsetWidth;
  el.classList.add('is-shake');
  setTimeout(()=>el.classList.remove('is-shake'),300);
}
function markSlotsVerified(slotsId,verified){
  const slots=byId(slotsId);
  if(!slots)return;
  slots.classList.toggle('is-verified',Boolean(verified));
  if(verified)slots.dataset.verified='true';
  else delete slots.dataset.verified;
}

function setStatus(message='',tone=''){
  status.textContent=message;
  if(tone)status.dataset.tone=tone;
  else delete status.dataset.tone;
  status.setAttribute('role',tone==='error'?'alert':'status');
  if(tone==='error'&&message)triggerShake(status);
  if(message&&typeof status.scrollIntoView==='function'){
    try{status.scrollIntoView({block:'nearest',behavior:'smooth'});}catch{}
  }
  const gmailHelp=byId('gmail-signin-help');
  if(gmailHelp)gmailHelp.hidden=!gmailMode||tone==='error';
}

function setBtnState(btn,state,label){
  if(!btn)return;
  if(state==='idle'){
    btn.classList.remove('is-loading','is-success');
    btn.removeAttribute('aria-busy');
    if(typeof label==='string')btn.textContent=label;
    return;
  }
  if(state==='loading'){
    btn.classList.remove('is-success');
    btn.classList.add('is-loading');
    btn.setAttribute('aria-busy','true');
    if(typeof label==='string')btn.textContent=label;
    return;
  }
  if(state==='success'){
    btn.classList.remove('is-loading');
    btn.classList.add('is-success');
    btn.removeAttribute('aria-busy');
    if(typeof label==='string')btn.textContent=label;
  }
}

function syncPinSlots(inputId,slotsId,masked=true){
  const input=byId(inputId);
  const slots=byId(slotsId);
  if(!input||!slots)return;
  const raw=toLatinDigits(input.value).replace(/\D/g,'').slice(0,6);
  if(input.value!==raw)input.value=raw;
  const cursor=Math.min(input.selectionStart??raw.length,5);
  const cells=slots.children;
  for(let i=0;i<cells.length;i++){
    const filled=Boolean(raw[i]);
    cells[i].textContent=filled?(masked?'•':raw[i]):'';
    cells[i].dataset.current=String(i===cursor);
    cells[i].dataset.filled=String(filled);
  }
}

for(const [inputId,slotsId,masked] of [
  ['quick-pin-code','quick-pin-slots',true],
  ['setup-pin-code','setup-pin-slots',true],
  ['recovery-otp-code','recovery-otp-slots',false],
]){
  const el=byId(inputId);
  if(!el)continue;
  const update=()=>syncPinSlots(inputId,slotsId,masked);
  el.addEventListener('input',update);
  el.addEventListener('keyup',update);
  el.addEventListener('click',update);
  el.addEventListener('focus',update);
}

for(const btn of document.querySelectorAll('[data-pw-toggle]')){
  btn.addEventListener('click',()=>{
    const target=byId(btn.dataset.pwToggle);
    if(!target)return;
    const showing=target.type==='text';
    target.type=showing?'password':'text';
    btn.setAttribute('aria-pressed',String(!showing));
    btn.setAttribute('aria-label',showing?'Show password':'Hide password');
    btn.textContent=showing?'Show':'Hide';
  });
}

let generation=0;
let sdk;
let turnstileLoadPromise;
let activeSessionKind='owner';
let recoveryChallengeToken='';
const gmailMode=document.body.dataset.gmailSignin==='enabled';
let staffLoginEnabled=document.body.dataset.staffLogin==='enabled';
let quickPinEnabled=document.body.dataset.quickPin==='enabled';
let publicSignupEnabled=document.body.dataset.publicSignup==='enabled';
let turnstileSiteKey=typeof document.body.dataset.turnstileSiteKey==='string'
  ?document.body.dataset.turnstileSiteKey.trim()
  :'';
let capabilitiesLoaded=false;

const TURNSTILE_VIEW_CONFIG={
  recovery:{slotId:'recovery-turnstile-wrap',action:'recovery'},
  'staff-login':{slotId:'staff-login-turnstile-wrap',action:'staff-resolve'},
  'staff-activate':{slotId:'staff-activate-turnstile-wrap',action:'staff-resolve'},
};
const turnstileWidgets=new Map();
const turnstileTokens=new Map();

function turnstileSdk(){
  if(window.turnstile&&typeof window.turnstile.render==='function'){
    return Promise.resolve(window.turnstile);
  }
  if(turnstileLoadPromise)return turnstileLoadPromise;
  turnstileLoadPromise=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    const failed=()=>{
      clearTimeout(timer);
      script.remove();
      reject(new Error('Turnstile unavailable'));
    };
    const timer=setTimeout(failed,8000);
    script.src='https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async=true;
    script.defer=true;
    script.onerror=failed;
    script.onload=()=>{
      clearTimeout(timer);
      if(window.turnstile&&typeof window.turnstile.render==='function')resolve(window.turnstile);
      else failed();
    };
    document.head.append(script);
  }).catch(error=>{turnstileLoadPromise=undefined;throw error;});
  return turnstileLoadPromise;
}

async function mountTurnstileForView(view){
  const cfg=TURNSTILE_VIEW_CONFIG[view];
  if(!cfg||!turnstileSiteKey)return;
  const container=byId(cfg.slotId);
  if(!container)return;
  container.hidden=false;
  const existingId=turnstileWidgets.get(cfg.slotId);
  try{
    const ts=await turnstileSdk();
    if(existingId!==undefined){
      turnstileTokens.set(cfg.slotId,'');
      ts.reset(existingId);
      return;
    }
    container.replaceChildren();
    const widgetId=ts.render(container,{
      sitekey:turnstileSiteKey,
      action:cfg.action,
      theme:'light',
      callback:token=>{turnstileTokens.set(cfg.slotId,typeof token==='string'?token:'');},
      'expired-callback':()=>{turnstileTokens.set(cfg.slotId,'');},
      'error-callback':()=>{turnstileTokens.set(cfg.slotId,'');},
    });
    turnstileWidgets.set(cfg.slotId,widgetId);
  }catch{
    turnstileTokens.set(cfg.slotId,'');
  }
}

function readTurnstileToken(slotId){
  const stored=turnstileTokens.get(slotId);
  if(typeof stored==='string'&&stored.trim())return stored.trim();
  const input=byId(slotId)?.querySelector('input[name="cf-turnstile-response"]');
  return input&&input.value?input.value.trim():'';
}

function resetTurnstileSlot(slotId){
  turnstileTokens.set(slotId,'');
  const widgetId=turnstileWidgets.get(slotId);
  if(widgetId!==undefined&&window.turnstile&&typeof window.turnstile.reset==='function'){
    try{window.turnstile.reset(widgetId);}catch{}
  }
}

function applyCapabilities(caps){
  if(!caps||typeof caps!=='object')return;
  if(caps.staffLoginEnabled===true)staffLoginEnabled=true;
  if(caps.quickPinEnabled===true)quickPinEnabled=true;
  if(caps.publicSignupEnabled===true)publicSignupEnabled=true;
  if(typeof caps.turnstileSiteKey==='string'&&caps.turnstileSiteKey.trim()){
    turnstileSiteKey=caps.turnstileSiteKey.trim();
  }
  const openStaff=byId('open-staff-login');
  if(openStaff)openStaff.hidden=!staffLoginEnabled;
  const inlinePin=byId('inline-pin-section');
  if(inlinePin)inlinePin.hidden=!quickPinEnabled;
  const openQuickPin=byId('open-quick-pin');
  if(openQuickPin)openQuickPin.hidden=true;
  const startBtn=byId('start-login');
  if(startBtn&&quickPinEnabled){
    startBtn.classList.remove('primary');
    startBtn.classList.add('secondary');
  }
  const openSignup=byId('open-public-signup');
  if(openSignup)openSignup.hidden=!publicSignupEnabled;
  const modeTabs=byId('auth-mode-tabs');
  if(modeTabs)modeTabs.hidden=!publicSignupEnabled;
  const openPinSetup=byId('open-quick-pin-setup');
  if(openPinSetup)openPinSetup.hidden=!quickPinEnabled||activeSessionKind!=='owner';
  const hint=byId('quick-pin-hint');
  if(hint&&caps.hasTrustedDevice===false){
    hint.textContent='This device is not trusted yet. Sign in with Google first to trust it.';
  }else if(hint&&caps.hasTrustedDevice===true){
    hint.textContent='Trusted device recognized. Enter your mobile and 6-digit PIN.';
  }
}

function loadCapabilitiesOnce(){
  if(capabilitiesLoaded)return;
  capabilitiesLoaded=true;
  fetch('/api/owner/auth/capabilities',{method:'GET',credentials:'same-origin',cache:'no-store'})
    .then(res=>res.ok?res.json():null)
    .then(data=>{if(data)applyCapabilities(data);})
    .catch(()=>{});
}

function show(view,message='',tone=''){
  generation++;
  invite.value='';
  recoveryChallengeToken='';
  const staffPw=byId('staff-password');
  const activateCode=byId('activate-code');
  const activatePw=byId('activate-password');
  const quickPinCode=byId('quick-pin-code');
  const setupPinCode=byId('setup-pin-code');
  const recOtp=byId('recovery-otp-code');
  const recWrap=byId('recovery-otp-wrap');
  const recSubmit=byId('recovery-otp-submit');
  const actShopWrap=byId('activate-shop-picker-wrap');
  const staffShopWrap=byId('staff-shop-picker-wrap');
  if(staffPw)staffPw.value='';
  if(activateCode)activateCode.value='';
  if(activatePw)activatePw.value='';
  if(quickPinCode)quickPinCode.value='';
  if(setupPinCode)setupPinCode.value='';
  if(recOtp)recOtp.value='';
  if(recWrap)recWrap.hidden=true;
  if(actShopWrap)actShopWrap.hidden=true;
  if(staffShopWrap)staffShopWrap.hidden=true;
  if(recSubmit)recSubmit.textContent=i18n[activeLang].sendCodeBtn;
  syncPinSlots('quick-pin-code','quick-pin-slots',true);
  syncPinSlots('setup-pin-code','setup-pin-slots',true);
  syncPinSlots('recovery-otp-code','recovery-otp-slots',false);
  markSlotsVerified('quick-pin-slots',false);
  markSlotsVerified('setup-pin-slots',false);
  markSlotsVerified('recovery-otp-slots',false);
  for(const btn of document.querySelectorAll('[data-pw-toggle]')){
    const target=byId(btn.dataset.pwToggle);
    if(target)target.type='password';
    btn.setAttribute('aria-pressed','false');
    btn.setAttribute('aria-label','Show password');
    btn.textContent='Show';
  }
  if(view!=='signed-in'&&view!=='quick-pin-setup'){
    byId('dashboard-bootstrap').hidden=true;
    byId('dashboard-shop-name').textContent='';
    byId('shop-reference').textContent='';
  }
  mount.replaceChildren();
  cancel.disabled=false;
  setStatus(message,tone);
  const prevDepth=PANEL_DEPTH[activeView]??0;
  const nextDepth=PANEL_DEPTH[view]??0;
  const stepDir=nextDepth<prevDepth?'backward':'forward';
  activeView=view;
  for(const panel of panels){
    if(panel.id===view)panel.dataset.stepDir=stepDir;
    panel.hidden=panel.id!==view;
  }
  byId(view).querySelector('h1').focus();
  if(view==='login')loadCapabilitiesOnce();
  if(TURNSTILE_VIEW_CONFIG[view])mountTurnstileForView(view);
  return generation;
}

async function api(path,method='POST',data){
  const response=await fetch('/api/owner'+path,{
    method,credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(8000),
    ...(data?{headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{}),
  });
  if(!response.ok)throw new Error(String(response.status));
  return response.json();
}

function formatApprovalFailure(info){
  if(!info||typeof info!=='object')return '';
  const biz=typeof info.businessName==='string'?info.businessName.trim():'';
  if(activeLang==='bn'){
    if(info.status==='PENDING'){
      return biz
        ?'"'+biz+'"-এর নিবন্ধন এখনো সুপার অ্যাডমিনের অনুমোদনের অপেক্ষায় আছে। অনুমোদনের পর সাইন ইন করতে পারবেন।'
        :'আপনার নিবন্ধন এখনো সুপার অ্যাডমিনের অনুমোদনের অপেক্ষায় আছে। অনুমোদনের পর সাইন ইন করতে পারবেন।';
    }
    if(info.status==='REJECTED'){
      return 'আপনার নিবন্ধনটি অ্যাডমিন অনুমোদন করেননি। অনুগ্রহ করে সাপোর্টে যোগাযোগ করুন।';
    }
    if(info.status==='NOT_REGISTERED'){
      return 'এই জিমেইলটি এখনো কোনো দোকানের জন্য অনুমোদিত নয়। আগে রেজিস্ট্রেশন করুন বা অ্যাডমিনের সাথে যোগাযোগ করুন।';
    }
  }
  return typeof info.message==='string'?info.message:'';
}

function googleSdk(){
  if(sdk)return sdk;
  sdk=new Promise((resolve,reject)=>{
    const script=document.createElement('script');
    const failed=()=>{
      clearTimeout(timer);
      script.remove();
      reject(new Error('Google Sign-In unavailable'));
    };
    const timer=setTimeout(failed,8000);
    script.src='https://accounts.google.com/gsi/client';
    script.async=true;
    script.onerror=failed;
    script.onload=()=>{
      clearTimeout(timer);
      const google=window.google?.accounts?.id;
      if(google)resolve(google);
      else failed();
    };
    document.head.append(script);
  }).catch(error=>{sdk=undefined;throw error;});
  return sdk;
}

function navigateToApp(url){
  const card=document.querySelector('.login-card');
  if(card&&!prefersReducedMotion()){
    card.classList.add('is-exiting');
    setTimeout(()=>window.location.replace(url),180);
    return;
  }
  window.location.replace(url);
}

function showSession(session){
  if(session.role!=='Owner'||typeof session.shopId!=='string')throw new Error('Owner session missing');
  activeSessionKind='owner';
  if(document.body.dataset.ownerErp==='enabled'){
    if(typeof session.dashboard?.displayName!=='string'||session.dashboard.dataAvailable!==false)
      throw new Error('Owner dashboard session missing');
    navigateToApp(document.body.dataset.hisabiqDefault==='enabled'?'/hisabiq':'/app');
    return;
  }
  byId('signed-in').querySelector('h1').textContent='Signed in as Shop Owner';
  byId('shop-reference').textContent='Shop ID: '+session.shopId;
  const dashboard=session.dashboard;
  const showDashboard=typeof dashboard?.displayName==='string'&&dashboard.dataAvailable===false;
  byId('dashboard-bootstrap').hidden=!showDashboard;
  byId('dashboard-shop-name').textContent=showDashboard?dashboard.displayName:'';
  const openPinSetup=byId('open-quick-pin-setup');
  if(openPinSetup)openPinSetup.hidden=!quickPinEnabled;
  loadCapabilitiesOnce();
  show('signed-in');
}

function showStaffSession(session){
  if(session?.authenticated!==true||typeof session.shopId!=='string'||typeof session.role!=='string')
    throw new Error('Staff session missing');
  activeSessionKind='staff';
  if(document.body.dataset.ownerErp==='enabled'&&document.body.dataset.hisabiqDefault==='enabled'){
    navigateToApp('/hisabiq');
    return;
  }
  byId('signed-in').querySelector('h1').textContent='Signed in as '+session.role;
  byId('dashboard-bootstrap').hidden=true;
  byId('dashboard-shop-name').textContent='';
  const openPinSetup=byId('open-quick-pin-setup');
  if(openPinSetup)openPinSetup.hidden=true;
  const name=typeof session.user?.name==='string'&&session.user.name?session.user.name+' · ':'';
  byId('shop-reference').textContent=name+'Shop ID: '+session.shopId;
  show('signed-in');
}

async function startGoogle(mode,inviteCode){
  const setup=mode==='setup';
  const current=show('google','Preparing Google Sign-In…');
  try{
    const {clientId,nonce}=await api(setup?'/setup/challenge':'/auth/challenge','POST',setup?{inviteCode}:undefined);
    const google=await googleSdk();
    if(current!==generation)return;
    google.initialize({
      client_id:clientId,nonce,ux_mode:'popup',
      callback:async result=>{
        if(current!==generation||cancel.disabled||typeof result?.credential!=='string')return;
        cancel.disabled=true;
        mount.replaceChildren();
        setStatus('Verifying with Google…');
        try{
          const response=await api(setup?'/setup':'/auth/login','POST',{credential:result.credential});
          if(response.role!=='Owner')throw new Error('Owner account missing');
          if(setup)show('login','Invitation accepted. Sign in to continue.','success');
          else showSession(await api('/auth/session','GET'));
        }catch{
          let reason=activeLang==='bn'
            ?'এই জিমেইলটি এখনো সুপার অ্যাডমিনের অনুমোদিত নয়। অনুমোদনের পর আবার চেষ্টা করুন।'
            :'This Gmail is not approved by the Super Admin yet. Please wait for approval or contact support.';
          if(!setup){
            try{
              const check=await api('/signup/status','POST',{credential:result.credential,nonce});
              const msg=formatApprovalFailure(check?.data);
              if(msg)reason=msg;
            }catch{}
          }
          show(mode,reason,'error');
        }
      },
    });
    google.renderButton(mount,{theme:'outline',size:'large',text:'signin_with',width:Math.min(320,Math.floor(mount.getBoundingClientRect().width))});
    setStatus('');
  }catch(error){
    if(current!==generation)return;
    show(mode,error.message==='429'?'Too many attempts. Try again in a minute.':(gmailMode?'Could not start Google sign-in. Ask your Super Admin to confirm your Gmail approval.':'Could not start Google Sign-In. Check your invitation or try signing in again.'),'error');
  }
}

byId('open-setup').hidden=gmailMode||document.body.dataset.redemption!=='enabled';
if(gmailMode){
  byId('start-login').textContent='Sign in with Google';
  byId('gmail-signin-help').hidden=false;
}
applyCapabilities({staffLoginEnabled,quickPinEnabled,publicSignupEnabled});
byId('open-setup').addEventListener('click',()=>show('setup'));
byId('back-setup').addEventListener('click',()=>show('login'));
cancel.addEventListener('click',()=>show('login'));
byId('start-login').addEventListener('click',()=>startGoogle('login'));
byId('invite-form').addEventListener('submit',event=>{
  event.preventDefault();
  startGoogle('setup',invite.value);
});
byId('tab-signin')?.addEventListener('click',()=>show('login'));
byId('open-public-signup')?.addEventListener('click',()=>{window.location.assign('/signup');});
byId('open-quick-pin')?.addEventListener('click',()=>show('login'));
byId('back-quick-pin')?.addEventListener('click',()=>show('login'));
byId('open-quick-pin-setup')?.addEventListener('click',()=>show('quick-pin-setup'));
byId('back-quick-pin-setup')?.addEventListener('click',()=>show('signed-in'));
byId('quick-pin-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const btn=byId('quick-pin-submit');
  const startedAt=Date.now();
  btn.disabled=true;
  setBtnState(btn,'loading',activeLang==='bn'?'পিন যাচাই হচ্ছে…':'Verifying PIN…');
  setStatus(activeLang==='bn'?'পিন যাচাই হচ্ছে…':'Verifying PIN…');
  try{
    await api('/quick-login','POST',{
      mobile:normalizeBdMobile(byId('quick-pin-mobile').value),
      pin:toLatinDigits(byId('quick-pin-code').value).trim(),
    });
    const session=await api('/auth/session','GET');
    await waitMinBeat(startedAt);
    markSlotsVerified('quick-pin-slots',true);
    setBtnState(btn,'success',activeLang==='bn'?'সাইন ইন সফল ✓':'Signed in ✓');
    setStatus(activeLang==='bn'?'সাইন ইন সফল! ড্যাশবোর্ড খোলা হচ্ছে…':'Signed in! Opening workspace…','success');
    await sleep(prefersReducedMotion()?0:SUCCESS_HOLD_MS);
    showSession(session);
  }catch(error){
    await waitMinBeat(startedAt);
    triggerShake(byId('quick-pin-slots'));
    show('login',error.message==='429'
      ?'Too many incorrect PIN attempts. Try again in 15 minutes.'
      :'Quick login denied. Check your mobile/PIN or sign in with Google.','error');
  }finally{
    btn.disabled=false;
    if(!btn.classList.contains('is-success')){
      setBtnState(btn,'idle',i18n[activeLang].signInBtn);
    }
  }
});
byId('quick-pin-setup-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const btn=byId('quick-pin-setup-submit');
  const startedAt=Date.now();
  btn.disabled=true;
  setBtnState(btn,'loading',activeLang==='bn'?'পিন সেভ হচ্ছে…':'Saving PIN…');
  setStatus(activeLang==='bn'?'কুইক পিন সেভ হচ্ছে…':'Saving Quick PIN…');
  try{
    await api('/trusted-device/setup','POST',{
      mobile:normalizeBdMobile(byId('setup-pin-mobile').value),
      pin:toLatinDigits(byId('setup-pin-code').value).trim(),
      deviceLabel:byId('setup-pin-label').value.trim(),
    });
    await waitMinBeat(startedAt);
    markSlotsVerified('setup-pin-slots',true);
    setBtnState(btn,'success',activeLang==='bn'?'পিন সেভ হয়েছে ✓':'PIN saved ✓');
    await sleep(prefersReducedMotion()?0:SUCCESS_HOLD_MS);
    setBtnState(btn,'idle',i18n[activeLang].savePinBtn);
    show('signed-in','Quick PIN saved and this device is now trusted for 30 days.','success');
  }catch(error){
    await waitMinBeat(startedAt);
    triggerShake(byId('setup-pin-slots'));
    show('quick-pin-setup',error.message==='400'
      ?'Enter a valid BD mobile number and a non-trivial 6-digit PIN.'
      :'Could not save Quick PIN. Try again.','error');
  }finally{
    btn.disabled=false;
    setBtnState(btn,'idle',i18n[activeLang].savePinBtn);
  }
});
byId('open-staff-login')?.addEventListener('click',()=>show('staff-login'));
byId('back-staff-login')?.addEventListener('click',()=>show('login'));
byId('open-staff-activate')?.addEventListener('click',()=>{
  const staffMobile=byId('staff-mobile')?.value?.trim()||'';
  const activateMobile=byId('activate-mobile');
  if(activateMobile&&staffMobile&&!activateMobile.value)activateMobile.value=staffMobile;
  show('staff-activate');
});
byId('back-staff-activate')?.addEventListener('click',()=>show('staff-login'));
byId('open-recovery')?.addEventListener('click',()=>show('recovery'));
byId('staff-forgot-btn')?.addEventListener('click',()=>{
  setStatus(
    activeLang==='bn'
      ?'পাসওয়ার্ড রিসেট করতে বা নতুন ৬ সংখ্যার কোড পেতে আপনার দোকান মালিকের সাথে যোগাযোগ করুন।'
      :'Ask your Shop Owner to reset your password or give you a new 6-digit code.',
    'error',
  );
});
byId('back-recovery')?.addEventListener('click',()=>show('login'));
byId('recovery-google-btn')?.addEventListener('click',()=>startGoogle('login'));
byId('recovery-otp-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const btn=byId('recovery-otp-submit');
  const gmail=byId('recovery-gmail').value.trim();
  const otpWrap=byId('recovery-otp-wrap');
  const otpInput=byId('recovery-otp-code');
  const honeypot=byId('recovery-website')?.value||'';
  if(gmail.includes('+')){
    setStatus('Enter your primary @gmail.com address without "+" aliases.','error');
    return;
  }
  const startedAt=Date.now();
  btn.disabled=true;
  try{
    if(!recoveryChallengeToken){
      const turnstileToken=readTurnstileToken('recovery-turnstile-wrap');
      if(turnstileSiteKey&&!turnstileToken){
        setStatus('Complete the security verification challenge and try again.','error');
        return;
      }
      setBtnState(btn,'loading',activeLang==='bn'?'কোড পাঠানো হচ্ছে…':'Sending code…');
      setStatus(activeLang==='bn'?'৬ সংখ্যার কোড পাঠানো হচ্ছে…':'Sending 6-digit code…');
      const payload={gmail,website:honeypot};
      if(turnstileToken)payload.turnstileToken=turnstileToken;
      const res=await api('/recovery/otp/send','POST',payload);
      await waitMinBeat(startedAt);
      resetTurnstileSlot('recovery-turnstile-wrap');
      recoveryChallengeToken=res.data.challengeToken;
      setBtnState(btn,'success',activeLang==='bn'?'কোড পাঠানো হয়েছে ✓':'Code sent ✓');
      await sleep(prefersReducedMotion()?0:SUCCESS_HOLD_MS);
      setBtnState(btn,'idle',i18n[activeLang].verifyCodeBtn);
      if(otpWrap)otpWrap.hidden=false;
      setStatus('6-digit code sent to '+gmail,'success');
      otpInput?.focus();
    }else{
      setBtnState(btn,'loading',activeLang==='bn'?'কোড যাচাই হচ্ছে…':'Verifying code…');
      setStatus(activeLang==='bn'?'কোড যাচাই হচ্ছে…':'Verifying code…');
      await api('/recovery/otp/verify','POST',{
        gmail,
        challengeToken:recoveryChallengeToken,
        otpCode:toLatinDigits(otpInput.value).trim(),
      });
      await waitMinBeat(startedAt);
      markSlotsVerified('recovery-otp-slots',true);
      setBtnState(btn,'success',activeLang==='bn'?'যাচাই সফল ✓':'Verified ✓');
      await sleep(prefersReducedMotion()?0:SUCCESS_HOLD_MS);
      setBtnState(btn,'idle',i18n[activeLang].sendCodeBtn);
      show('login','Gmail verified. Sign in with Google to reset your Quick PIN.','success');
    }
  }catch(error){
    await waitMinBeat(startedAt);
    if(!recoveryChallengeToken)resetTurnstileSlot('recovery-turnstile-wrap');
    else triggerShake(byId('recovery-otp-slots'));
    if(error?.message==='429'){
      setStatus('Too many recovery requests. Please wait a minute and try again.','error');
    }else{
      setStatus(recoveryChallengeToken
        ?'Invalid or expired 6-digit code. Try again.'
        :'Could not send recovery code. Check your Gmail or sign in with Google.','error');
    }
  }finally{
    btn.disabled=false;
    if(!btn.classList.contains('is-success')){
      setBtnState(btn,'idle',recoveryChallengeToken?i18n[activeLang].verifyCodeBtn:i18n[activeLang].sendCodeBtn);
    }
  }
});
byId('staff-login-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const btn=byId('staff-login-submit');
  const mobile=normalizeBdMobile(byId('staff-mobile').value);
  const password=byId('staff-password').value;
  const shopSelect=byId('staff-shop-select');
  const shopWrap=byId('staff-shop-picker-wrap');
  const shopHidden=byId('staff-shop-id');
  let selectedShopId=(shopSelect&&!shopWrap.hidden?shopSelect.value:shopHidden.value).trim();
  if(!/^01[3-9]\d{8}$/.test(mobile)){
    setStatus(activeLang==='bn'?'সঠিক বাংলাদেশি মোবাইল নম্বর দিন।':'Enter a valid Bangladesh mobile number.','error');
    return;
  }
  const startedAt=Date.now();
  btn.disabled=true;
  setBtnState(btn,'loading',activeLang==='bn'?'সাইন ইন হচ্ছে…':'Signing in…');
  setStatus(activeLang==='bn'?'সাইন ইন হচ্ছে…':'Signing in…');
  try{
    if(!selectedShopId){
      const turnstileToken=readTurnstileToken('staff-login-turnstile-wrap');
      if(turnstileSiteKey&&!turnstileToken){
        setStatus('Complete the security verification challenge and try again.','error');
        return;
      }
      const resolvePayload={mobile};
      if(turnstileToken)resolvePayload.turnstileToken=turnstileToken;
      const resolved=await api('/staff/resolve-shop','POST',resolvePayload);
      resetTurnstileSlot('staff-login-turnstile-wrap');
      const shops=Array.isArray(resolved?.shops)?resolved.shops:[];
      if(shops.length===0){
        await waitMinBeat(startedAt);
        setStatus(
          activeLang==='bn'
            ?'এই মোবাইল নম্বরে কোনো স্টাফ অ্যাকাউন্ট পাওয়া যায়নি। দোকান মালিককে Settings → Team থেকে যুক্ত করতে বলুন।'
            :'No staff account found for this mobile number. Ask your Shop Owner to add you in Settings → Team.',
          'error',
        );
        return;
      }
      if(shops.length>1){
        await waitMinBeat(startedAt);
        shopSelect.replaceChildren(...shops.map(item=>{
          const opt=document.createElement('option');
          opt.value=item.shopId;
          opt.textContent=item.shopName;
          return opt;
        }));
        shopWrap.hidden=false;
        setStatus(activeLang==='bn'?'আপনার দোকান বাছুন এবং আবার সাইন ইন চাপুন।':'Select your shop and click Sign in.');
        return;
      }
      selectedShopId=shops[0].shopId;
    }
    const response=await api('/staff/login','POST',{
      selectedShopId,
      mobile,
      password,
    });
    await waitMinBeat(startedAt);
    setBtnState(btn,'success',activeLang==='bn'?'সাইন ইন সফল ✓':'Signed in ✓');
    setStatus(activeLang==='bn'?'সাইন ইন সফল! ড্যাশবোর্ড খোলা হচ্ছে…':'Signed in! Opening workspace…','success');
    await sleep(prefersReducedMotion()?0:SUCCESS_HOLD_MS);
    showStaffSession(response.data);
  }catch(error){
    await waitMinBeat(startedAt);
    resetTurnstileSlot('staff-login-turnstile-wrap');
    show('staff-login',error.message==='429'?'Too many attempts. Try again later.':'Invalid mobile or password.','error');
  }finally{
    btn.disabled=false;
    if(!btn.classList.contains('is-success')){
      setBtnState(btn,'idle',i18n[activeLang].signInBtn);
    }
  }
});
byId('staff-activate-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const btn=byId('staff-activate-submit');
  const mobile=normalizeBdMobile(byId('activate-mobile').value);
  const rawCode=toLatinDigits(byId('activate-code').value).trim();
  const password=byId('activate-password').value;
  const shopSelect=byId('activate-shop-select');
  const shopWrap=byId('activate-shop-picker-wrap');
  const shopHidden=byId('activate-shop-id');
  let selectedShopId=(shopSelect&&!shopWrap.hidden?shopSelect.value:shopHidden.value).trim();
  if(!/^01[3-9]\d{8}$/.test(mobile)){
    setStatus(activeLang==='bn'?'সঠিক বাংলাদেশি মোবাইল নম্বর দিন।':'Enter a valid Bangladesh mobile number.','error');
    return;
  }
  const startedAt=Date.now();
  btn.disabled=true;
  setBtnState(btn,'loading',activeLang==='bn'?'পাসওয়ার্ড সেভ হচ্ছে…':'Saving password…');
  setStatus(activeLang==='bn'?'পাসওয়ার্ড সেভ হচ্ছে…':'Saving password…');
  try{
    if(!selectedShopId){
      const turnstileToken=readTurnstileToken('staff-activate-turnstile-wrap');
      if(turnstileSiteKey&&!turnstileToken){
        setStatus('Complete the security verification challenge and try again.','error');
        return;
      }
      const resolvePayload={mobile};
      if(turnstileToken)resolvePayload.turnstileToken=turnstileToken;
      const resolved=await api('/staff/resolve-shop','POST',resolvePayload);
      resetTurnstileSlot('staff-activate-turnstile-wrap');
      const shops=Array.isArray(resolved?.shops)?resolved.shops:[];
      if(shops.length===0){
        await waitMinBeat(startedAt);
        setStatus(
          activeLang==='bn'
            ?'এই মোবাইল নম্বরে কোনো স্টাফ অ্যাকাউন্ট পাওয়া যায়নি। দোকান মালিককে Settings → Team থেকে যুক্ত করতে বলুন।'
            :'No staff account found for this mobile number. Ask your Shop Owner to add you in Settings → Team.',
          'error',
        );
        return;
      }
      if(shops.length>1){
        await waitMinBeat(startedAt);
        shopSelect.replaceChildren(...shops.map(item=>{
          const opt=document.createElement('option');
          opt.value=item.shopId;
          opt.textContent=item.shopName;
          return opt;
        }));
        shopWrap.hidden=false;
        setStatus(activeLang==='bn'?'আপনার দোকান বাছুন এবং আবার চাপুন।':'Select your shop and click Save password.');
        return;
      }
      selectedShopId=shops[0].shopId;
    }
    if(/^[a-f0-9]{64}$/i.test(rawCode)){
      await api('/staff/activate','POST',{
        selectedShopId,
        activationToken:rawCode.toLowerCase(),
        password,
      });
    }else{
      await api('/staff/simple-activate','POST',{
        mobile,
        selectedShopId,
        code:rawCode,
        password,
      });
    }
    await waitMinBeat(startedAt);
    setBtnState(btn,'success',activeLang==='bn'?'পাসওয়ার্ড সেভ হয়েছে ✓':'Password saved ✓');
    setStatus(
      activeLang==='bn'
        ?'পাসওয়ার্ড সেভ হয়েছে ✓ এখন মোবাইল ও পাসওয়ার্ড দিয়ে সাইন ইন করুন।'
        :'Password saved ✓ Sign in with your mobile and password.',
      'success',
    );
    await sleep(prefersReducedMotion()?0:520);
    const staffMobile=byId('staff-mobile');
    if(staffMobile)staffMobile.value=mobile;
    setBtnState(btn,'idle',i18n[activeLang].activateBtn);
    show(
      'staff-login',
      activeLang==='bn'
        ?'পাসওয়ার্ড সেভ হয়েছে ✓ এখন আপনার মোবাইল নম্বর ও পাসওয়ার্ড দিয়ে সাইন ইন করুন।'
        :'Password saved ✓ Sign in with your mobile and password.',
      'success',
    );
  }catch(error){
    await waitMinBeat(startedAt);
    resetTurnstileSlot('staff-activate-turnstile-wrap');
    show('staff-activate',error.message==='429'
      ?'Too many attempts. Please wait a minute and try again.'
      :'Invalid mobile or 6-digit code. Ask your Shop Owner for a fresh code.','error');
  }finally{
    btn.disabled=false;
    setBtnState(btn,'idle',i18n[activeLang].activateBtn);
  }
});
byId('sign-out').addEventListener('click',async event=>{
  const button=event.currentTarget;
  const startedAt=Date.now();
  button.disabled=true;
  setBtnState(button,'loading',activeLang==='bn'?'সাইন আউট হচ্ছে…':'Signing out…');
  try{
    const response=await api(activeSessionKind==='staff'?'/staff/logout':'/auth/logout');
    if(response.signedOut!==true)throw new Error('Sign-out missing');
    await waitMinBeat(startedAt);
    setBtnState(button,'success',activeLang==='bn'?'সাইন আউট সফল ✓':'Signed out ✓');
    await sleep(prefersReducedMotion()?0:220);
    activeSessionKind='owner';
    byId('shop-reference').textContent='';
    setBtnState(button,'idle',i18n[activeLang].signOutBtn);
    show('login');
  }catch{
    await waitMinBeat(startedAt);
    setStatus('Could not sign out securely. Try again.','error');
  }finally{
    button.disabled=false;
    setBtnState(button,'idle',i18n[activeLang].signOutBtn);
  }
});
api('/auth/session','GET').then(showSession).catch(error=>{
  if(error.message==='401'||error.message==='403'){
    api('/staff/session','GET').then(showStaffSession).catch(staffErr=>{
      const expected=staffErr.message==='401'||staffErr.message==='404';
      show('login',expected?'':'Could not restore your session.',expected?'':'error');
    });
    return;
  }
  show('login','Could not restore your session.','error');
});

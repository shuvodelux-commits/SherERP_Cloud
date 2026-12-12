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
    or:'or',quickPin:'Quick PIN',staffSignIn:'Staff sign-in',acceptInvite:'Accept invitation',
    forgotLink:'Forgot PIN or password?',quickPinTitle:'Quick PIN',
    quickPinHint:'Enter mobile and 6-digit PIN.',mobileLabel:'Mobile',pinLabel:'6-digit PIN',
    signInBtn:'Sign in',backBtn:'Back',setPinTitle:'Set Quick PIN',deviceLabel:'Device name',
    savePinBtn:'Save PIN',inviteCodeLabel:'Owner invitation code',continueSetupBtn:'Continue setup',
    shopIdLabel:'Shop ID',passwordLabel:'Password',activateStaffBtn:'Activate staff account',
    forgotPasswordLink:'Forgot password?',activateStaffTitle:'Activate staff',
    activationCodeLabel:'Activation code',newPasswordLabel:'New password',activateBtn:'Activate',
    recoveryTitle:'Recovery',recoveryOwnerTitle:'Shop Owner',
    recoveryOwnerBody:'Sign in with Google to reset Quick PIN.',
    recoveryStaffTitle:'Shop Staff',recoveryStaffBody:'Get a reset code from your Shop Owner.',
    signInGoogleBtn:'Sign in with Google',useResetCodeBtn:'Use staff reset code',
    googleTitle:'Continue with Google',cancelBtn:'Cancel',setupPinBtn:'Set up Quick PIN',
    signOutBtn:'Sign out',
  },
  bn:{
    brandDesc:'বিক্রি, স্টক, বাকি ও নগদ — সব এক জায়গায়।',
    tabSignIn:'সাইন ইন',tabRegister:'রেজিস্ট্রেশন',ownerSignIn:'দোকান মালিক সাইন ইন',
    gmailHelp:'সুপার অ্যাডমিনের অনুমোদিত জিমেইল দিয়ে সাইন ইন করুন।',
    or:'অথবা',quickPin:'কুইক পিন',staffSignIn:'স্টাফ সাইন ইন',acceptInvite:'ইনভাইট গ্রহণ করুন',
    forgotLink:'পিন বা পাসওয়ার্ড ভুলে গেছেন?',quickPinTitle:'কুইক পিন',
    quickPinHint:'মোবাইল নম্বর ও ৬ সংখ্যার পিন দিন।',mobileLabel:'মোবাইল নম্বর',pinLabel:'৬ সংখ্যার পিন',
    signInBtn:'সাইন ইন',backBtn:'ফিরে যান',setPinTitle:'কুইক পিন সেট করুন',deviceLabel:'ডিভাইসের নাম',
    savePinBtn:'পিন সেভ করুন',inviteCodeLabel:'মালিক ইনভাইট কোড',continueSetupBtn:'পরবর্তী ধাপ',
    shopIdLabel:'শপ আইডি',passwordLabel:'পাসওয়ার্ড',activateStaffBtn:'স্টাফ অ্যাকাউন্ট চালু করুন',
    forgotPasswordLink:'পাসওয়ার্ড ভুলে গেছেন?',activateStaffTitle:'স্টাফ চালু করুন',
    activationCodeLabel:'অ্যাক্টিভেশন কোড',newPasswordLabel:'নতুন পাসওয়ার্ড',activateBtn:'চালু করুন',
    recoveryTitle:'অ্যাকাউন্ট রিকভারি',recoveryOwnerTitle:'দোকান মালিক',
    recoveryOwnerBody:'কুইক পিন রিসেট করতে গুগল দিয়ে সাইন ইন করুন।',
    recoveryStaffTitle:'দোকানের স্টাফ',recoveryStaffBody:'রিসেট কোডের জন্য দোকান মালিকের সাথে যোগাযোগ করুন।',
    signInGoogleBtn:'Google দিয়ে সাইন ইন',useResetCodeBtn:'স্টাফ রিসেট কোড দিন',
    googleTitle:'Google দিয়ে চালিয়ে যান',cancelBtn:'বাতিল',setupPinBtn:'কুইক পিন সেট করুন',
    signOutBtn:'সাইন আউট',
  },
};

function applyLang(lang){
  const dict=i18n[lang]||i18n.en;
  document.documentElement.lang=lang==='bn'?'bn':'en';
  for(const el of document.querySelectorAll('[data-i18n]')){
    const key=el.dataset.i18n;
    if(key&&dict[key])el.textContent=dict[key];
  }
  const startBtn=byId('start-login');
  if(startBtn){
    if(lang==='bn')startBtn.textContent=gmailMode?'Google দিয়ে সাইন ইন':'সাইন ইন শুরু করুন';
    else startBtn.textContent=gmailMode?'Sign in with Google':'Start sign-in';
  }
  for(const btn of document.querySelectorAll('[data-lang]')){
    const active=btn.dataset.lang===lang;
    btn.classList.toggle('is-active',active);
    btn.setAttribute('aria-pressed',String(active));
  }
}

for(const btn of document.querySelectorAll('[data-lang]')){
  btn.addEventListener('click',()=>applyLang(btn.dataset.lang));
}

function syncPinSlots(inputId,slotsId){
  const input=byId(inputId);
  const slots=byId(slotsId);
  if(!input||!slots)return;
  const raw=toLatinDigits(input.value).replace(/\D/g,'').slice(0,6);
  if(input.value!==raw)input.value=raw;
  const cursor=Math.min(input.selectionStart??raw.length,5);
  const cells=slots.children;
  for(let i=0;i<cells.length;i++){
    cells[i].textContent=raw[i]?'•':'';
    cells[i].dataset.current=String(i===cursor);
  }
}

for(const [inputId,slotsId] of [['quick-pin-code','quick-pin-slots'],['setup-pin-code','setup-pin-slots']]){
  const el=byId(inputId);
  if(!el)continue;
  const update=()=>syncPinSlots(inputId,slotsId);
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
let activeSessionKind='owner';
const gmailMode=document.body.dataset.gmailSignin==='enabled';
let staffLoginEnabled=document.body.dataset.staffLogin==='enabled';
let quickPinEnabled=document.body.dataset.quickPin==='enabled';
let publicSignupEnabled=document.body.dataset.publicSignup==='enabled';
let capabilitiesLoaded=false;

function applyCapabilities(caps){
  if(!caps||typeof caps!=='object')return;
  if(caps.staffLoginEnabled===true)staffLoginEnabled=true;
  if(caps.quickPinEnabled===true)quickPinEnabled=true;
  if(caps.publicSignupEnabled===true)publicSignupEnabled=true;
  const openStaff=byId('open-staff-login');
  if(openStaff)openStaff.hidden=!staffLoginEnabled;
  const openQuickPin=byId('open-quick-pin');
  if(openQuickPin)openQuickPin.hidden=!quickPinEnabled;
  const altDivider=byId('login-alt-divider');
  if(altDivider)altDivider.hidden=!(staffLoginEnabled||quickPinEnabled);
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

function show(view,message=''){
  generation++;
  invite.value='';
  const staffPw=byId('staff-password');
  const activateCode=byId('activate-code');
  const activatePw=byId('activate-password');
  const quickPinCode=byId('quick-pin-code');
  const setupPinCode=byId('setup-pin-code');
  if(staffPw)staffPw.value='';
  if(activateCode)activateCode.value='';
  if(activatePw)activatePw.value='';
  if(quickPinCode)quickPinCode.value='';
  if(setupPinCode)setupPinCode.value='';
  syncPinSlots('quick-pin-code','quick-pin-slots');
  syncPinSlots('setup-pin-code','setup-pin-slots');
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
  status.textContent=message;
  for(const panel of panels)panel.hidden=panel.id!==view;
  byId(view).querySelector('h1').focus();
  if(view==='login')loadCapabilitiesOnce();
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

function showSession(session){
  if(session.role!=='Owner'||typeof session.shopId!=='string')throw new Error('Owner session missing');
  activeSessionKind='owner';
  if(document.body.dataset.ownerErp==='enabled'){
    if(typeof session.dashboard?.displayName!=='string'||session.dashboard.dataAvailable!==false)
      throw new Error('Owner dashboard session missing');
    window.location.replace(document.body.dataset.hisabiqDefault==='enabled'?'/hisabiq':'/app');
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
    window.location.replace('/hisabiq');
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
        status.textContent='Verifying with Google…';
        try{
          const response=await api(setup?'/setup':'/auth/login','POST',{credential:result.credential});
          if(response.role!=='Owner')throw new Error('Owner account missing');
          if(setup)show('login','Invitation accepted. Sign in to continue.');
          else showSession(await api('/auth/session','GET'));
        }catch{
          show(mode,'Could not complete Google verification. Try again.');
        }
      },
    });
    google.renderButton(mount,{theme:'outline',size:'large',text:'signin_with',width:Math.min(320,Math.floor(mount.getBoundingClientRect().width))});
    status.textContent='';
  }catch(error){
    if(current!==generation)return;
    show(mode,error.message==='429'?'Too many attempts. Try again in a minute.':(gmailMode?'Could not start Google sign-in. Ask your Super Admin to confirm your Gmail approval.':'Could not start Google Sign-In. Check your invitation or try signing in again.'));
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
byId('open-quick-pin')?.addEventListener('click',()=>show('quick-pin-login'));
byId('back-quick-pin')?.addEventListener('click',()=>show('login'));
byId('open-quick-pin-setup')?.addEventListener('click',()=>show('quick-pin-setup'));
byId('back-quick-pin-setup')?.addEventListener('click',()=>show('signed-in'));
byId('quick-pin-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const btn=byId('quick-pin-submit');
  btn.disabled=true;
  status.textContent='Verifying PIN…';
  try{
    await api('/quick-login','POST',{
      mobile:normalizeBdMobile(byId('quick-pin-mobile').value),
      pin:toLatinDigits(byId('quick-pin-code').value).trim(),
    });
    showSession(await api('/auth/session','GET'));
  }catch(error){
    show('quick-pin-login',error.message==='429'
      ?'Too many incorrect PIN attempts. Try again in 15 minutes.'
      :'Quick login denied. Check your mobile/PIN or sign in with Google.');
  }finally{
    btn.disabled=false;
  }
});
byId('quick-pin-setup-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const btn=byId('quick-pin-setup-submit');
  btn.disabled=true;
  status.textContent='Saving Quick PIN…';
  try{
    await api('/trusted-device/setup','POST',{
      mobile:normalizeBdMobile(byId('setup-pin-mobile').value),
      pin:toLatinDigits(byId('setup-pin-code').value).trim(),
      deviceLabel:byId('setup-pin-label').value.trim(),
    });
    show('signed-in','Quick PIN saved and this device is now trusted for 30 days.');
  }catch(error){
    show('quick-pin-setup',error.message==='400'
      ?'Enter a valid BD mobile number and a non-trivial 6-digit PIN.'
      :'Could not save Quick PIN. Try again.');
  }finally{
    btn.disabled=false;
  }
});
byId('open-staff-login')?.addEventListener('click',()=>show('staff-login'));
byId('back-staff-login')?.addEventListener('click',()=>show('login'));
byId('open-staff-activate')?.addEventListener('click',()=>show('staff-activate'));
byId('back-staff-activate')?.addEventListener('click',()=>show('staff-login'));
byId('open-recovery')?.addEventListener('click',()=>show('recovery'));
byId('staff-forgot-btn')?.addEventListener('click',()=>show('recovery'));
byId('back-recovery')?.addEventListener('click',()=>show('login'));
byId('recovery-google-btn')?.addEventListener('click',()=>startGoogle('login'));
byId('recovery-activate-btn')?.addEventListener('click',()=>show('staff-activate'));
byId('staff-login-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const btn=byId('staff-login-submit');
  btn.disabled=true;
  status.textContent='Signing in…';
  try{
    const response=await api('/staff/login','POST',{
      selectedShopId:byId('staff-shop-id').value.trim(),
      mobile:normalizeBdMobile(byId('staff-mobile').value),
      password:byId('staff-password').value,
    });
    showStaffSession(response.data);
  }catch(error){
    show('staff-login',error.message==='429'?'Too many attempts. Try again later.':'Invalid Shop ID, mobile, or password.');
  }finally{
    btn.disabled=false;
  }
});
byId('staff-activate-form')?.addEventListener('submit',async event=>{
  event.preventDefault();
  const btn=byId('staff-activate-submit');
  btn.disabled=true;
  status.textContent='Activating account…';
  try{
    await api('/staff/activate','POST',{
      selectedShopId:byId('activate-shop-id').value.trim(),
      activationToken:byId('activate-code').value.trim(),
      password:byId('activate-password').value,
    });
    show('staff-login','Account activated. Sign in with your mobile and new password.');
  }catch{
    show('staff-activate','Could not activate account. Check your Shop ID, code, and password.');
  }finally{
    btn.disabled=false;
  }
});
byId('sign-out').addEventListener('click',async event=>{
  const button=event.currentTarget;
  button.disabled=true;
  try{
    const response=await api(activeSessionKind==='staff'?'/staff/logout':'/auth/logout');
    if(response.signedOut!==true)throw new Error('Sign-out missing');
    activeSessionKind='owner';
    byId('shop-reference').textContent='';
    show('login');
  }catch{
    status.textContent='Could not sign out securely. Try again.';
  }finally{
    button.disabled=false;
  }
});
api('/auth/session','GET').then(showSession).catch(error=>{
  if(staffLoginEnabled&&error.message==='401'){
    api('/staff/session','GET').then(showStaffSession).catch(staffErr=>{
      show('login',staffErr.message==='401'?'':'Could not restore your session.');
    });
    return;
  }
  show('login',error.message==='401'?'':'Could not restore your session.');
});

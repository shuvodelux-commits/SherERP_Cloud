import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Mail, ShieldCheck } from 'lucide-react';
import { AuthLayout } from './AuthLayout';
import { AnimatedSegmentedSwitch } from '../../components/layout/AnimatedSegmentedSwitch';
import { AppSelect } from '../../components/AppSelect';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import { InputOTP } from '../../components/InputOTP';
import { useActionFeedback } from '../../hooks/useActionFeedback';
import type { UiLanguage } from '../../i18n/uiCopy';

type AuthMode = 'signin' | 'register' | 'recovery';
type PhoneMethod = 'pin' | 'staff';
type StepDirection = 'forward' | 'backward';
const MODE_ORDER: Record<AuthMode, number> = { signin: 0, register: 1, recovery: 2 };
const MIN_BEAT_MS = 280;

const prefersReducedMotion = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function waitMinBeat(startedAt: number, minMs = MIN_BEAT_MS) {
  if (prefersReducedMotion()) return;
  const remaining = Math.max(0, minMs - (Date.now() - startedAt));
  if (remaining > 0) await sleep(remaining);
}

const BD_CATEGORIES = [
  'Hardware & Sanitary',
  'Grocery & General Store',
  'Electronics & Electrical',
  'Furniture & Woodworking',
  'Sweets, Dairy & Bakery',
  'Pharmacy & Healthcare',
  'Clothing & Fabrics',
  'Tiles & Construction',
  'Wholesale & Trading',
  'Other',
];

const toLatinDigits = (value: string) =>
  value.replace(/[০-৯]/g, digit => String('০১২৩৪৫৬৭৮৯'.indexOf(digit)));

const normalizeBdMobile = (raw: string) => {
  const cleaned = toLatinDigits(raw).trim().replace(/[\s-]/g, '');
  if (/^\+?8801[3-9]\d{8}$/.test(cleaned)) return cleaned.replace(/^\+?880/, '0');
  if (/^1[3-9]\d{8}$/.test(cleaned)) return `0${cleaned}`;
  return cleaned;
};

/**
 * Unified Bangladesh-first HisabIQ Auth Screen:
 * - Always shows Phone login (+880) and Continue with Google on the same screen
 * - Uses AnimatedSegmentedSwitch, shadcn InputOTP (6-slot PIN & Gmail OTP), and AppSelect
 * - Staff sign-in requires Mobile + Password only (auto-resolves shop, shows AppSelect only if 2+ shops)
 */
export function HisabIQAuthScreen({
  onGoogleSignIn,
}: {
  onGoogleSignIn?: () => void;
}) {
  const [language, setLanguage] = useState<UiLanguage>('English');
  const [mode, setMode] = useState<AuthMode>('signin');
  const [stepDir, setStepDir] = useState<StepDirection>('forward');
  const [phoneMethod, setPhoneMethod] = useState<PhoneMethod>('pin');
  const [mobile, setMobile] = useState('');
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [matchedShops, setMatchedShops] = useState<Array<{ shopId: string; shopName: string }>>([]);
  const [selectedShopId, setSelectedShopId] = useState('');

  // Registration & Gmail 6-digit OTP state
  const [businessName, setBusinessName] = useState('');
  const [category, setCategory] = useState('');
  const [gmail, setGmail] = useState('');
  const [otpCode, setOtpCode] = useState('');
  const [otpChallengeToken, setOtpChallengeToken] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [otpVerified, setOtpVerified] = useState(false);
  const [doneMessage, setDoneMessage] = useState('');
  const [error, setError] = useState('');
  const [errorKey, setErrorKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const actionFeedback = useActionFeedback({ minWorkingMs: MIN_BEAT_MS, successHoldMs: 520 });

  const isBn = language === 'Bangla';
  const t = (en: string, bn: string) => (isBn ? bn : en);

  const reportError = (msg: string) => {
    setError(msg);
    setErrorKey(k => k + 1);
    actionFeedback.triggerError();
  };

  const transitionMode = (next: AuthMode) => {
    setStepDir(MODE_ORDER[next] < MODE_ORDER[mode] ? 'backward' : 'forward');
    setMode(next);
    setError('');
    setDoneMessage('');
    setOtpSent(false);
    setOtpCode('');
    setOtpVerified(false);
    actionFeedback.reset();
  };

  const handlePhoneSignIn = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    setOtpVerified(false);
    const phone = normalizeBdMobile(mobile);
    if (!/^01[3-9]\d{8}$/.test(phone)) {
      reportError(t('Enter a valid Bangladesh mobile number.', 'সঠিক বাংলাদেশি মোবাইল নম্বর দিন।'));
      return;
    }
    if (phoneMethod === 'pin' && !/^\d{6}$/.test(pin)) {
      reportError(t('Enter your 6-digit PIN.', '৬ সংখ্যার পিন দিন।'));
      return;
    }
    if (phoneMethod === 'staff' && password.length < 8) {
      reportError(t('Enter your password (8+ characters).', 'অন্তত ৮ অক্ষরের পাসওয়ার্ড দিন।'));
      return;
    }
    const startedAt = Date.now();
    setBusy(true);
    actionFeedback.startWorking();
    try {
      if (phoneMethod === 'pin') {
        const res = await fetch('/api/owner/quick-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ mobile: phone, pin }),
        });
        await waitMinBeat(startedAt);
        if (!res.ok) throw new Error(t('Invalid mobile or PIN.', 'মোবাইল নম্বর বা পিন সঠিক নয়।'));
        setOtpVerified(true);
        actionFeedback.triggerSuccess();
        await sleep(prefersReducedMotion() ? 0 : MIN_BEAT_MS);
        window.location.replace('/hisabiq');
      } else {
        let shopId = selectedShopId;
        if (!shopId) {
          const resolved = await fetch('/api/owner/staff/resolve-shop', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'same-origin',
            body: JSON.stringify({ mobile: phone }),
          }).then(r => r.json().catch(() => null));
          const shops: Array<{ shopId: string; shopName: string }> = resolved?.shops ?? [];
          if (shops.length > 1) {
            await waitMinBeat(startedAt);
            setMatchedShops(shops);
            setSelectedShopId(shops[0].shopId);
            actionFeedback.reset();
            return;
          }
          if (shops.length === 1) shopId = shops[0].shopId;
        }
        const res = await fetch('/api/owner/staff/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ mobile: phone, password, ...(shopId ? { selectedShopId: shopId } : {}) }),
        });
        await waitMinBeat(startedAt);
        if (!res.ok) throw new Error(t('Invalid mobile or password.', 'মোবাইল নম্বর বা পাসওয়ার্ড সঠিক নয়।'));
        actionFeedback.triggerSuccess();
        await sleep(prefersReducedMotion() ? 0 : MIN_BEAT_MS);
        window.location.replace('/hisabiq');
      }
    } catch (err) {
      await waitMinBeat(startedAt);
      reportError(err instanceof Error ? err.message : t('Sign in failed.', 'সাইন ইন করা যায়নি।'));
    } finally {
      setBusy(false);
    }
  };

  const sendOtp = async (purpose: 'signup' | 'recovery') => {
    setError('');
    setOtpVerified(false);
    if (!/@gmail\.com$/i.test(gmail.trim())) {
      reportError(t('Enter a valid @gmail.com address.', 'সঠিক @gmail.com ঠিকানা দিন।'));
      return;
    }
    const startedAt = Date.now();
    setBusy(true);
    actionFeedback.startWorking();
    try {
      const endpoint = purpose === 'signup' ? '/api/owner/signup/otp/send' : '/api/owner/recovery/otp/send';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ gmail: gmail.trim(), businessName: businessName.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      await waitMinBeat(startedAt);
      if (!res.ok || !data?.data?.challengeToken) {
        throw new Error(data?.message || t('Could not send 6-digit code.', '৬ সংখ্যার কোড পাঠানো যায়নি।'));
      }
      setOtpChallengeToken(data.data.challengeToken);
      actionFeedback.triggerSuccess();
      await sleep(prefersReducedMotion() ? 0 : MIN_BEAT_MS);
      setStepDir('forward');
      setOtpSent(true);
      actionFeedback.reset();
    } catch (err) {
      await waitMinBeat(startedAt);
      reportError(err instanceof Error ? err.message : t('Could not send code.', 'কোড পাঠানো যায়নি।'));
    } finally {
      setBusy(false);
    }
  };

  const handleRegister = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    const phone = normalizeBdMobile(mobile);
    if (businessName.trim().length < 2) return reportError(t('Enter business name.', 'ব্যবসার নাম দিন।'));
    if (!/^01[3-9]\d{8}$/.test(phone)) return reportError(t('Enter a valid BD mobile number.', 'সঠিক মোবাইল নম্বর দিন।'));
    if (!category) return reportError(t('Select a category.', 'ধরন নির্বাচন করুন।'));
    if (!/@gmail\.com$/i.test(gmail.trim())) return reportError(t('Enter a valid @gmail.com.', 'সঠিক জিমেইল দিন।'));
    if (!otpSent) {
      await sendOtp('signup');
      return;
    }
    if (!/^\d{6}$/.test(otpCode)) return reportError(t('Enter the 6-digit Gmail code.', 'জিমেইলে পাঠানো ৬ সংখ্যার কোড দিন।'));
    const startedAt = Date.now();
    setBusy(true);
    actionFeedback.startWorking();
    try {
      const res = await fetch('/api/owner/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({
          businessName: businessName.trim(),
          businessCategory: category,
          gmail: gmail.trim(),
          mobile: phone,
          otpChallengeToken,
          otpCode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      await waitMinBeat(startedAt);
      if (!res.ok || data?.success !== true) {
        throw new Error(data?.message || t('Registration failed.', 'নিবন্ধন সম্পন্ন হয়নি।'));
      }
      setOtpVerified(true);
      actionFeedback.triggerSuccess();
      await sleep(prefersReducedMotion() ? 0 : MIN_BEAT_MS);
      setStepDir('forward');
      setDoneMessage(t('Registration submitted! Check your Gmail for approval.', 'আবেদন জমা হয়েছে! অনুমোদনের জন্য জিমেইল চেক করুন।'));
    } catch (err) {
      await waitMinBeat(startedAt);
      reportError(err instanceof Error ? err.message : t('Registration failed.', 'নিবন্ধন সম্পন্ন হয়নি।'));
    } finally {
      setBusy(false);
    }
  };

  const handleRecoveryVerify = async (event: FormEvent) => {
    event.preventDefault();
    setError('');
    if (!otpSent) {
      await sendOtp('recovery');
      return;
    }
    if (!/^\d{6}$/.test(otpCode)) return reportError(t('Enter the 6-digit recovery code.', '৬ সংখ্যার রিকভারি কোড দিন।'));
    const startedAt = Date.now();
    setBusy(true);
    actionFeedback.startWorking();
    try {
      const res = await fetch('/api/owner/recovery/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ gmail: gmail.trim(), challengeToken: otpChallengeToken, otpCode }),
      });
      const data = await res.json().catch(() => ({}));
      await waitMinBeat(startedAt);
      if (!res.ok || data?.success !== true) {
        throw new Error(data?.message || t('Invalid recovery code.', 'রিকভারি কোড সঠিক নয়।'));
      }
      setOtpVerified(true);
      actionFeedback.triggerSuccess();
      await sleep(prefersReducedMotion() ? 0 : MIN_BEAT_MS);
      setStepDir('forward');
      setDoneMessage(t('Gmail verified. Continue with Google to reset your Quick PIN.', 'জিমেইল যাচাই হয়েছে। কুইক পিন রিসেট করতে Google দিয়ে সাইন ইন করুন।'));
    } catch (err) {
      await waitMinBeat(startedAt);
      reportError(err instanceof Error ? err.message : t('Verification failed.', 'যাচাই ব্যর্থ হয়েছে।'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout language={language} onLanguageChange={setLanguage} hidePreviewFooter>
      <div className="mb-4 flex items-center justify-between gap-2">
        <AnimatedSegmentedSwitch
          label={t('Authentication mode', 'ধরন')}
          size="sm"
          value={mode === 'register' ? 'register' : 'signin'}
          onChange={next => transitionMode(next)}
          options={[
            { value: 'signin', label: t('Sign in', 'সাইন ইন') },
            { value: 'register', label: t('Register', 'রেজিস্ট্রেশন') },
          ]}
        />
      </div>

      {doneMessage ? (
        <div key="done" className="auth-step-pane space-y-4" data-step-dir={stepDir}>
          <div className="rounded-lg border border-teal-200 bg-teal-50/70 p-4 text-sm text-teal-900">
            <p className="flex items-center gap-2 font-semibold">
              <ShieldCheck className="size-4 text-primary" /> {doneMessage}
            </p>
          </div>
          <Button type="button" className="w-full" onClick={() => transitionMode('signin')}>
            {t('Back to Sign in', 'সাইন ইনে ফিরুন')}
          </Button>
        </div>
      ) : mode === 'signin' ? (
        <div key={`signin-${phoneMethod}`} className="auth-step-pane space-y-4" data-step-dir={stepDir}>
          <div className="flex items-center justify-between gap-2">
            <h1 id="auth-title" className="auth-title">{t('Sign in', 'সাইন ইন')}</h1>
            <AnimatedSegmentedSwitch
              label={t('Phone login method', 'ফোন লগইন ধরন')}
              size="xs"
              value={phoneMethod}
              onChange={next => {
                setStepDir(next === 'pin' ? 'backward' : 'forward');
                setPhoneMethod(next);
                setError('');
                setOtpVerified(false);
                setMatchedShops([]);
                setSelectedShopId('');
                actionFeedback.reset();
              }}
              options={[
                { value: 'pin', label: t('Quick PIN', 'কুইক পিন') },
                { value: 'staff', label: t('Staff', 'স্টাফ') },
              ]}
            />
          </div>

          <form onSubmit={handlePhoneSignIn} className="space-y-3" noValidate>
            <div>
              <label htmlFor="hisabiq-mobile" className="mb-1 block text-xs font-medium text-ink">
                {t('Mobile number', 'মোবাইল নম্বর')}
              </label>
              <div className="flex h-10 overflow-hidden rounded-lg border border-input bg-card focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
                <span className="flex items-center border-r border-border bg-ink-50/60 px-2.5 text-xs font-semibold text-ink-500">+880</span>
                <input
                  id="hisabiq-mobile"
                  type="tel"
                  inputMode="tel"
                  value={mobile}
                  onChange={e => setMobile(e.target.value)}
                  placeholder="017XX-XXXXXX"
                  className="h-full min-w-0 flex-1 bg-transparent px-3 text-sm text-ink outline-none"
                />
              </div>
            </div>

            {phoneMethod === 'pin' ? (
              <div>
                <label htmlFor="hisabiq-pin" className="mb-1 block text-xs font-medium text-ink">
                  {t('6-digit PIN', '৬ সংখ্যার পিন')}
                </label>
                <InputOTP
                  id="hisabiq-pin"
                  label={t('6-digit PIN', '৬ সংখ্যার পিন')}
                  value={pin}
                  onChange={setPin}
                  masked
                  invalid={Boolean(error)}
                  verified={otpVerified}
                />
              </div>
            ) : (
              <>
                {matchedShops.length > 1 && (
                  <div>
                    <label className="mb-1 block text-xs font-medium text-ink">{t('Select shop', 'দোকান বাছুন')}</label>
                    <AppSelect
                      label={t('Select shop', 'দোকান বাছুন')}
                      value={selectedShopId}
                      onChange={setSelectedShopId}
                      options={matchedShops.map(s => ({ value: s.shopId, label: s.shopName }))}
                    />
                  </div>
                )}
                <div>
                  <label htmlFor="hisabiq-password" className="mb-1 block text-xs font-medium text-ink">
                    {t('Password', 'পাসওয়ার্ড')}
                  </label>
                  <div className="relative">
                    <Input
                      id="hisabiq-password"
                      type={showPassword ? 'text' : 'password'}
                      value={password}
                      onChange={e => setPassword(e.target.value)}
                      className="h-10 pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(v => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-ink-400 hover:text-ink"
                    >
                      {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                    </button>
                  </div>
                </div>
              </>
            )}

            {error && <p key={errorKey} className="auth-shake text-xs font-medium text-danger" role="alert">{error}</p>}

            <div className="flex items-center justify-between text-xs">
              <button type="button" onClick={() => transitionMode('recovery')} className="font-medium text-primary hover:underline">
                {t('Forgot PIN or password?', 'পিন বা পাসওয়ার্ড ভুলে গেছেন?')}
              </button>
            </div>

            <Button
              type="submit"
              disabled={busy}
              feedbackState={actionFeedback.state}
              workingLabel={t('Signing in…', 'সাইন ইন হচ্ছে…')}
              successLabel={t('Signed in', 'সাইন ইন সফল')}
              errorLabel={t('Try again', 'আবার চেষ্টা করুন')}
              className="h-10 w-full"
            >
              {t('Sign in', 'সাইন ইন')}
            </Button>
          </form>

          <div className="auth-divider"><span>{t('or', 'অথবা')}</span></div>

          <Button type="button" variant="outline" className="h-10 w-full" onClick={onGoogleSignIn}>
            <Mail className="size-4 text-primary" /> {t('Continue with Google', 'Google দিয়ে চালিয়ে যান')}
          </Button>
        </div>
      ) : mode === 'register' ? (
        <form key={`register-${otpSent ? 'otp' : 'info'}`} onSubmit={handleRegister} className="auth-step-pane space-y-3" data-step-dir={stepDir} noValidate>
          <h1 id="auth-title" className="auth-title">{t('Create account', 'নতুন অ্যাকাউন্ট')}</h1>
          <div>
            <label htmlFor="reg-biz" className="mb-1 block text-xs font-medium text-ink">{t('Business Name', 'ব্যবসার নাম')}</label>
            <Input id="reg-biz" value={businessName} onChange={e => setBusinessName(e.target.value)} placeholder="e.g. Hossain Hardware" className="h-10" />
          </div>
          <div>
            <label htmlFor="reg-mobile" className="mb-1 block text-xs font-medium text-ink">{t('Mobile', 'মোবাইল নম্বর')}</label>
            <div className="flex h-10 overflow-hidden rounded-lg border border-input bg-card focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20">
              <span className="flex items-center border-r border-border bg-ink-50/60 px-2.5 text-xs font-semibold text-ink-500">+880</span>
              <input id="reg-mobile" type="tel" value={mobile} onChange={e => setMobile(e.target.value)} placeholder="017XX-XXXXXX" className="h-full min-w-0 flex-1 bg-transparent px-3 text-sm text-ink outline-none" />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-ink">{t('Category', 'ব্যবসার ধরন')}</label>
            <AppSelect
              label={t('Category', 'ব্যবসার ধরন')}
              value={category}
              onChange={setCategory}
              placeholder={t('Select category', 'ধরন নির্বাচন করুন')}
              options={BD_CATEGORIES.map(c => ({ value: c, label: c }))}
            />
          </div>
          <div>
            <label htmlFor="reg-gmail" className="mb-1 block text-xs font-medium text-ink">{t('Owner Gmail', 'মালিকের জিমেইল')}</label>
            <Input id="reg-gmail" type="email" value={gmail} onChange={e => setGmail(e.target.value)} placeholder="yourshop@gmail.com" className="h-10" />
          </div>
          {otpSent && (
            <div>
              <label htmlFor="reg-otp" className="mb-1 block text-xs font-medium text-ink">
                {t('6-digit Gmail verification code', 'জিমেইলে পাঠানো ৬ সংখ্যার কোড')}
              </label>
              <InputOTP
                id="reg-otp"
                label={t('Verification code', 'যাচাই কোড')}
                value={otpCode}
                onChange={setOtpCode}
                invalid={Boolean(error)}
                verified={otpVerified}
                autoFocus
              />
            </div>
          )}
          {error && <p key={errorKey} className="auth-shake text-xs font-medium text-danger" role="alert">{error}</p>}
          <Button
            type="submit"
            disabled={busy}
            feedbackState={actionFeedback.state}
            workingLabel={otpSent ? t('Verifying…', 'যাচাই হচ্ছে…') : t('Sending code…', 'কোড পাঠানো হচ্ছে…')}
            successLabel={otpSent ? t('Account created', 'অ্যাকাউন্ট তৈরি হয়েছে') : t('Code sent', 'কোড পাঠানো হয়েছে')}
            errorLabel={t('Try again', 'আবার চেষ্টা করুন')}
            className="h-10 w-full"
          >
            {otpSent ? t('Verify & Create Account', 'যাচাই ও অ্যাকাউন্ট খুলুন') : t('Send 6-digit Gmail Code', '৬ সংখ্যার জিমেইল কোড পাঠান')}
          </Button>
        </form>
      ) : (
        <form key={`recovery-${otpSent ? 'otp' : 'gmail'}`} onSubmit={handleRecoveryVerify} className="auth-step-pane space-y-3" data-step-dir={stepDir} noValidate>
          <h1 id="auth-title" className="auth-title">{t('Account recovery', 'অ্যাকাউন্ট রিকভারি')}</h1>
          <p className="text-xs text-ink-500">{t('Enter your Owner Gmail to receive a 6-digit recovery code.', '৬ সংখ্যার রিকভারি কোড পেতে আপনার মালিকের জিমেইল দিন।')}</p>
          <div>
            <label htmlFor="rec-gmail" className="mb-1 block text-xs font-medium text-ink">{t('Owner Gmail', 'মালিকের জিমেইল')}</label>
            <Input id="rec-gmail" type="email" value={gmail} onChange={e => setGmail(e.target.value)} placeholder="yourshop@gmail.com" className="h-10" />
          </div>
          {otpSent && (
            <div>
              <label htmlFor="rec-otp" className="mb-1 block text-xs font-medium text-ink">{t('6-digit recovery code', '৬ সংখ্যার রিকভারি কোড')}</label>
              <InputOTP
                id="rec-otp"
                label={t('Recovery code', 'রিকভারি কোড')}
                value={otpCode}
                onChange={setOtpCode}
                invalid={Boolean(error)}
                verified={otpVerified}
                autoFocus
              />
            </div>
          )}
          {error && <p key={errorKey} className="auth-shake text-xs font-medium text-danger" role="alert">{error}</p>}
          <Button
            type="submit"
            disabled={busy}
            feedbackState={actionFeedback.state}
            workingLabel={otpSent ? t('Verifying…', 'যাচাই হচ্ছে…') : t('Sending code…', 'কোড পাঠানো হচ্ছে…')}
            successLabel={otpSent ? t('Verified', 'যাচাই সফল') : t('Code sent', 'কোড পাঠানো হয়েছে')}
            errorLabel={t('Try again', 'আবার চেষ্টা করুন')}
            className="h-10 w-full"
          >
            {otpSent ? t('Verify 6-digit Code', 'কোড যাচাই করুন') : t('Send 6-digit Recovery Code', 'রিকভারি কোড পাঠান')}
          </Button>
          <Button type="button" variant="outline" className="h-10 w-full" onClick={() => transitionMode('signin')}>
            {t('Back to Sign in', 'সাইন ইনে ফিরুন')}
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}

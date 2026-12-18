import React, { useState } from 'react';
import {
  Eye,
  EyeOff,
  ArrowLeft,
  CheckCircle2,
  AlertCircle,
  Info,
  ShieldCheck,
  MailCheck,
} from 'lucide-react';
import { SAMPLE_IMAGE_PATHS } from '../data/sampleRecipes';
import { TranslationDictionary } from '../i18n/types';
import { authService, AuthErrorCode } from '../services/authService';
import { AuthSession, LanguageCode } from '../types/recipe';
import { BrandMark } from './BrandMark';
import { LanguageSelector } from './LanguageSelector';
import { SafeImage } from './SafeImage';

interface AuthScreenProps {
  t: TranslationDictionary;
  language: LanguageCode;
  onLanguageChange: (lang: LanguageCode) => void;
  onAuthenticated: (session: AuthSession) => void;
}

type AuthTab = 'login' | 'signup' | 'verify' | 'forgot';

export const AuthScreen: React.FC<AuthScreenProps> = ({
  t,
  language,
  onLanguageChange,
  onAuthenticated,
}) => {
  const demoAvailable = authService.isDemoModeAvailable();
  const [useDemoMode, setUseDemoMode] = useState(false);
  const [activeTab, setActiveTab] = useState<AuthTab>('login');

  // Login state
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [showLoginPassword, setShowLoginPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [needsVerifyShortcut, setNeedsVerifyShortcut] = useState(false);

  // Signup state
  const [signupName, setSignupName] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [signupConfirm, setSignupConfirm] = useState('');
  const [showSignupPassword, setShowSignupPassword] = useState(false);
  const [showSignupConfirm, setShowSignupConfirm] = useState(false);

  // Email verification state (Cognito ConfirmSignUp)
  const [verifyEmail, setVerifyEmail] = useState('');
  const [verificationCode, setVerificationCode] = useState('');
  const [codeDestination, setCodeDestination] = useState<string | undefined>(undefined);
  const [isResending, setIsResending] = useState(false);

  // Forgot password state
  const [forgotStep, setForgotStep] = useState<'request' | 'confirm'>('request');
  const [forgotEmail, setForgotEmail] = useState('');
  const [forgotCode, setForgotCode] = useState('');
  const [forgotNewPassword, setForgotNewPassword] = useState('');
  const [showForgotPassword, setShowForgotPassword] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const validateEmail = (email: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const mapAuthError = (errorCode?: AuthErrorCode, fallbackMessage?: string): string => {
    switch (errorCode) {
      case 'INVALID_CREDENTIALS':
        return t.auth.errors.invalidCredentials;
      case 'EMAIL_EXISTS':
        return t.auth.errors.emailExists;
      case 'ACCOUNT_NOT_FOUND':
        return t.auth.errors.accountNotFound;
      case 'USER_NOT_CONFIRMED':
        return t.auth.errors.unconfirmedAccount;
      case 'CODE_MISMATCH':
        return t.auth.errors.codeMismatch;
      case 'EXPIRED_CODE':
        return t.auth.errors.expiredCode;
      case 'INVALID_PASSWORD':
        return fallbackMessage || t.auth.errors.passwordPolicy;
      case 'TOO_MANY_REQUESTS':
        return t.auth.errors.tooManyRequests;
      case 'NETWORK_ERROR':
        return t.auth.errors.networkError;
      case 'PASSWORD_RESET_REQUIRED':
        return fallbackMessage || t.auth.forgotDescription;
      default:
        return fallbackMessage || t.auth.errors.invalidCredentials;
    }
  };

  const switchTab = (tab: AuthTab) => {
    setActiveTab(tab);
    setErrorMessage(null);
    setSuccessMessage(null);
    setNeedsVerifyShortcut(false);
    if (tab === 'forgot') {
      setForgotStep('request');
      setForgotCode('');
      setForgotNewPassword('');
      if (!forgotEmail && loginEmail) {
        setForgotEmail(loginEmail);
      }
    }
  };

  const openVerificationFor = (email: string, destination?: string, infoMessage?: string) => {
    setVerifyEmail(email.trim().toLowerCase());
    setCodeDestination(destination);
    setVerificationCode('');
    setActiveTab('verify');
    setErrorMessage(null);
    setNeedsVerifyShortcut(false);
    if (infoMessage) {
      setSuccessMessage(infoMessage);
    }
  };

  const handleToggleDemoMode = (checked: boolean) => {
    setUseDemoMode(checked);
    setErrorMessage(null);
    setSuccessMessage(null);
    setNeedsVerifyShortcut(false);
    if (checked && (activeTab === 'verify')) {
      setActiveTab('login');
    }
  };

  const handleFillDemo = () => {
    setActiveTab('login');
    setLoginEmail('dadi@andaazse.demo');
    setLoginPassword('heritage123');
    setErrorMessage(null);
    setSuccessMessage(null);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);
    setNeedsVerifyShortcut(false);

    if (!validateEmail(loginEmail)) {
      setErrorMessage(t.auth.errors.invalidEmail);
      return;
    }
    if (!loginPassword) {
      setErrorMessage(t.auth.errors.passwordRequired);
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await authService.login(
        loginEmail,
        loginPassword,
        rememberMe,
        language,
        demoAvailable && useDemoMode
      );

      if (result.needsVerification || result.errorCode === 'USER_NOT_CONFIRMED') {
        setNeedsVerifyShortcut(true);
        setErrorMessage(t.auth.errors.unconfirmedAccount);
        return;
      }

      if (result.errorCode === 'PASSWORD_RESET_REQUIRED') {
        setForgotEmail(loginEmail.trim());
        setForgotStep('request');
        setActiveTab('forgot');
        setErrorMessage(mapAuthError(result.errorCode, result.errorMessage));
        return;
      }

      if (result.errorCode || !result.session) {
        setErrorMessage(mapAuthError(result.errorCode, result.errorMessage));
        return;
      }

      onAuthenticated(result.session);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSignupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    const minLength = demoAvailable && useDemoMode ? 6 : 8;

    if (!signupName.trim()) {
      setErrorMessage(t.auth.errors.nameRequired);
      return;
    }
    if (!validateEmail(signupEmail)) {
      setErrorMessage(t.auth.errors.invalidEmail);
      return;
    }
    if (signupPassword.length < minLength) {
      setErrorMessage(t.auth.errors.passwordMin);
      return;
    }
    if (signupPassword !== signupConfirm) {
      setErrorMessage(t.auth.errors.passwordsMismatch);
      return;
    }

    setIsSubmitting(true);
    try {
      const result = await authService.signup(
        signupName,
        signupEmail,
        signupPassword,
        language,
        demoAvailable && useDemoMode
      );

      if (result.errorCode) {
        setErrorMessage(mapAuthError(result.errorCode, result.errorMessage));
        return;
      }

      if (demoAvailable && useDemoMode && result.session) {
        setSuccessMessage(t.auth.signupSuccess);
        setTimeout(() => {
          if (result.session) {
            onAuthenticated(result.session);
          }
        }, 550);
        return;
      }

      // Cognito confirmation flow
      openVerificationFor(
        signupEmail,
        result.destination,
        t.auth.signupVerificationSent
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleVerifySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!validateEmail(verifyEmail)) {
      setErrorMessage(t.auth.errors.invalidEmail);
      return;
    }
    if (!verificationCode.trim()) {
      setErrorMessage(t.auth.errors.codeRequired);
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await authService.confirmSignUp(verifyEmail, verificationCode);
      if (!res.ok) {
        setErrorMessage(mapAuthError(res.errorCode, res.errorMessage));
        return;
      }
      setLoginEmail(verifyEmail.trim().toLowerCase());
      setLoginPassword('');
      setActiveTab('login');
      setSuccessMessage(t.auth.verifySuccess);
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!validateEmail(verifyEmail)) {
      setErrorMessage(t.auth.errors.invalidEmail);
      return;
    }

    setIsResending(true);
    try {
      const res = await authService.resendVerificationCode(verifyEmail);
      if (!res.ok) {
        setErrorMessage(mapAuthError(res.errorCode, res.errorMessage));
        return;
      }
      if (res.destination) {
        setCodeDestination(res.destination);
      }
      setSuccessMessage(t.auth.resendSuccess);
    } finally {
      setIsResending(false);
    }
  };

  const handleForgotSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);
    setSuccessMessage(null);

    if (!validateEmail(forgotEmail)) {
      setErrorMessage(t.auth.errors.invalidEmail);
      return;
    }

    // Explicit local demo reset
    if (demoAvailable && useDemoMode) {
      if (forgotNewPassword.length < 6) {
        setErrorMessage(t.auth.errors.passwordMin);
        return;
      }
      setIsSubmitting(true);
      try {
        const res = await authService.resetDemoPassword(forgotEmail, forgotNewPassword);
        if (!res.ok) {
          setErrorMessage(t.auth.errors.accountNotFound);
          return;
        }
        setLoginEmail(forgotEmail.trim());
        setLoginPassword('');
        setActiveTab('login');
        setSuccessMessage(t.auth.resetSuccess);
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    // Cognito step 1: request password reset code
    if (forgotStep === 'request') {
      setIsSubmitting(true);
      try {
        const res = await authService.requestPasswordReset(forgotEmail);
        if (!res.ok) {
          setErrorMessage(mapAuthError(res.errorCode, res.errorMessage));
          return;
        }
        setCodeDestination(res.destination);
        setForgotStep('confirm');
        setSuccessMessage(t.auth.resetCodeSent);
      } finally {
        setIsSubmitting(false);
      }
      return;
    }

    // Cognito step 2: confirm reset code + new password
    if (!forgotCode.trim()) {
      setErrorMessage(t.auth.errors.codeRequired);
      return;
    }
    if (forgotNewPassword.length < 8) {
      setErrorMessage(t.auth.errors.passwordMin);
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await authService.confirmPasswordReset(
        forgotEmail,
        forgotCode,
        forgotNewPassword
      );
      if (!res.ok) {
        setErrorMessage(mapAuthError(res.errorCode, res.errorMessage));
        return;
      }
      setLoginEmail(forgotEmail.trim().toLowerCase());
      setLoginPassword('');
      setActiveTab('login');
      setForgotStep('request');
      setForgotCode('');
      setForgotNewPassword('');
      setSuccessMessage(t.auth.resetSuccess);
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderCardHeading = () => {
    if (activeTab === 'verify') return t.auth.verifyTitle;
    if (activeTab === 'forgot') return t.auth.forgotTitle;
    return t.auth.welcomeHeading;
  };

  const renderCardSubheading = () => {
    if (activeTab === 'verify') return t.auth.verifyDescription;
    if (activeTab === 'forgot') return t.auth.forgotDescription;
    return t.auth.welcomeSubheading;
  };

  return (
    <div className="min-h-screen bg-[#FAF5ED] text-[#49372D] flex flex-col">
      {/* Top Language Bar */}
      <header className="w-full max-w-7xl mx-auto px-6 py-4 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2.5 shrink-0">
          <BrandMark className="w-8 h-8" />
          <span className="font-editorial text-xl font-semibold tracking-tight text-[#3D3029] whitespace-nowrap">
            {t.brand.name}
          </span>
        </div>
        <LanguageSelector
          value={language}
          onChange={onLanguageChange}
          ariaLabel={t.nav.interfaceLanguage}
        />
      </header>

      {/* Split Editorial Auth Canvas */}
      <main className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 pb-10 pt-2 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-stretch">
          {/* Left Heritage Story Column */}
          <section className="lg:col-span-6 flex flex-col justify-between rounded-2xl bg-[#EBD8C4]/45 border border-[#EBD8C4] p-6 sm:p-8 lg:p-10">
            <div>
              <div className="flex items-center gap-3 mb-6">
                <BrandMark className="w-10 h-10" />
                <div>
                  <p className="font-editorial text-2xl font-semibold text-[#3D3029]">
                    {t.brand.name}
                  </p>
                  <p className="text-xs text-[#49372D]/75">{t.brand.tagline}</p>
                </div>
              </div>

              <h1 className="font-editorial text-3xl sm:text-4xl font-medium text-[#3D3029] leading-tight text-balance mb-3">
                {t.brand.tagline}
              </h1>
              <p className="text-base text-[#49372D]/90 leading-relaxed max-w-md mb-6">
                {t.brand.description}
              </p>
            </div>

            <div className="overflow-hidden rounded-xl border border-[#EBD8C4] bg-white">
              <SafeImage
                src={SAMPLE_IMAGE_PATHS.loginHero}
                alt="Grandmother cooking in a warm sunlit Indian heritage kitchen"
                fallbackTitle={t.brand.name}
                className="w-full h-64 sm:h-80 lg:h-[340px] object-cover"
              />
            </div>
          </section>

          {/* Right Authentication Card */}
          <section className="lg:col-span-6 flex flex-col justify-center">
            <div className="w-full max-w-lg mx-auto rounded-2xl bg-white border border-[#EBD8C4] p-6 sm:p-8 shadow-sm">
              <div className="mb-6">
                <h2 className="font-editorial text-2xl sm:text-3xl font-semibold text-[#3D3029] text-balance">
                  {renderCardHeading()}
                </h2>
                <p className="mt-1.5 text-sm text-[#49372D]/80 leading-relaxed">
                  {renderCardSubheading()}
                </p>
              </div>

              {/* Explicit Development Demo Mode Switch (rendered ONLY when VITE_ENABLE_DEMO_MODE=true) */}
              {demoAvailable && (
                <div className="mb-5 rounded-xl bg-[#FAF5ED] border border-[#EBD8C4] p-3.5 space-y-2.5">
                  <label className="inline-flex items-center gap-2.5 text-xs font-medium text-[#3D3029] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={useDemoMode}
                      onChange={(e) => handleToggleDemoMode(e.target.checked)}
                      className="h-4 w-4 rounded border-[#EBD8C4] accent-[#C97852]"
                    />
                    <span>{t.auth.devDemoToggleLabel}</span>
                  </label>

                  {useDemoMode && (
                    <div className="pt-2 border-t border-[#EBD8C4]/80 flex items-start gap-2.5">
                      <Info className="h-4 w-4 text-[#C97852] shrink-0 mt-0.5" aria-hidden="true" />
                      <div className="text-xs text-[#49372D] leading-relaxed flex-1">
                        <p className="font-semibold text-[#3D3029]">{t.auth.demoBannerTitle}</p>
                        <p className="mt-0.5 text-[#49372D]/80">{t.auth.demoBannerBody}</p>
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                          <span className="font-mono text-[11px] text-[#49372D]/80">
                            {t.auth.demoCredentialsNote}
                          </span>
                          <button
                            type="button"
                            onClick={handleFillDemo}
                            className="text-xs font-semibold text-[#B9684C] hover:text-[#3D3029] underline underline-offset-2 whitespace-nowrap shrink-0"
                          >
                            {t.auth.useDemoAccount}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tabs */}
              {activeTab === 'login' || activeTab === 'signup' ? (
                <div
                  className="grid grid-cols-2 gap-1 rounded-xl bg-[#FAF5ED] border border-[#EBD8C4] p-1 mb-6"
                  role="tablist"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'login'}
                    onClick={() => switchTab('login')}
                    className={`py-2.5 px-4 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap min-h-[40px] ${
                      activeTab === 'login'
                        ? 'bg-[#3D3029] text-white'
                        : 'text-[#49372D] hover:text-[#3D3029]'
                    }`}
                  >
                    {t.auth.loginTab}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === 'signup'}
                    onClick={() => switchTab('signup')}
                    className={`py-2.5 px-4 text-sm font-semibold rounded-lg transition-colors whitespace-nowrap min-h-[40px] ${
                      activeTab === 'signup'
                        ? 'bg-[#3D3029] text-white'
                        : 'text-[#49372D] hover:text-[#3D3029]'
                    }`}
                  >
                    {t.auth.signupTab}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => switchTab('login')}
                  className="inline-flex items-center gap-1.5 text-sm font-medium text-[#B9684C] hover:text-[#3D3029] mb-5"
                >
                  <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  <span>{t.auth.backToLogin}</span>
                </button>
              )}

              {/* Alert Messages */}
              {errorMessage && (
                <div
                  role="alert"
                  className="mb-5 rounded-xl border border-[#B9684C]/40 bg-[#B9684C]/10 px-4 py-3 text-sm text-[#3D3029] space-y-2"
                >
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="h-4 w-4 text-[#B9684C] shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{errorMessage}</span>
                  </div>
                  {needsVerifyShortcut && (
                    <button
                      type="button"
                      onClick={() => openVerificationFor(loginEmail)}
                      className="ml-6 inline-flex items-center gap-1.5 text-xs font-semibold text-[#B9684C] hover:text-[#3D3029] underline underline-offset-2"
                    >
                      <MailCheck className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{t.auth.verifyEmailAction}</span>
                    </button>
                  )}
                </div>
              )}

              {successMessage && (
                <div
                  role="status"
                  className="mb-5 rounded-xl border border-[#719578]/50 bg-[#719578]/12 px-4 py-3 text-sm text-[#3D3029] flex items-start gap-2.5"
                >
                  <CheckCircle2 className="h-4 w-4 text-[#719578] shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{successMessage}</span>
                </div>
              )}

              {/* Login Form */}
              {activeTab === 'login' && (
                <form onSubmit={handleLoginSubmit} noValidate className="space-y-4">
                  <div>
                    <label
                      htmlFor="login-email"
                      className="block text-sm font-medium text-[#3D3029] mb-1.5"
                    >
                      {t.auth.emailLabel}
                    </label>
                    <input
                      id="login-email"
                      type="email"
                      autoComplete="email"
                      value={loginEmail}
                      onChange={(e) => setLoginEmail(e.target.value)}
                      placeholder={t.auth.emailPlaceholder}
                      className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] placeholder:text-[#49372D]/45 focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
                      required
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="login-password"
                      className="block text-sm font-medium text-[#3D3029] mb-1.5"
                    >
                      {t.auth.passwordLabel}
                    </label>
                    <div className="relative">
                      <input
                        id="login-password"
                        type={showLoginPassword ? 'text' : 'password'}
                        autoComplete="current-password"
                        value={loginPassword}
                        onChange={(e) => setLoginPassword(e.target.value)}
                        placeholder={t.auth.passwordPlaceholder}
                        className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 pr-11 text-sm text-[#3D3029] placeholder:text-[#49372D]/45 focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowLoginPassword((prev) => !prev)}
                        aria-label={
                          showLoginPassword ? t.auth.hidePassword : t.auth.showPassword
                        }
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#49372D]/70 hover:text-[#3D3029] rounded-lg"
                      >
                        {showLoginPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-4 pt-1">
                    <label className="inline-flex items-center gap-2 text-sm text-[#49372D] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={rememberMe}
                        onChange={(e) => setRememberMe(e.target.checked)}
                        className="h-4 w-4 rounded border-[#EBD8C4] accent-[#C97852]"
                      />
                      <span>{t.auth.rememberMe}</span>
                    </label>

                    <button
                      type="button"
                      onClick={() => switchTab('forgot')}
                      className="text-sm font-medium text-[#B9684C] hover:text-[#3D3029] underline underline-offset-2"
                    >
                      {t.auth.forgotPassword}
                    </button>
                  </div>

                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full mt-2 rounded-xl bg-[#C97852] hover:bg-[#B9684C] disabled:opacity-60 text-white font-semibold text-sm py-3 px-5 transition-colors min-h-[46px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3D3029]"
                  >
                    {isSubmitting ? t.auth.loggingIn : t.auth.loginButton}
                  </button>
                </form>
              )}

              {/* Sign Up Form */}
              {activeTab === 'signup' && (
                <form onSubmit={handleSignupSubmit} noValidate className="space-y-4">
                  <div>
                    <label
                      htmlFor="signup-name"
                      className="block text-sm font-medium text-[#3D3029] mb-1.5"
                    >
                      {t.auth.fullNameLabel}
                    </label>
                    <input
                      id="signup-name"
                      type="text"
                      autoComplete="name"
                      value={signupName}
                      onChange={(e) => setSignupName(e.target.value)}
                      placeholder={t.auth.fullNamePlaceholder}
                      className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] placeholder:text-[#49372D]/45 focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
                      required
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="signup-email"
                      className="block text-sm font-medium text-[#3D3029] mb-1.5"
                    >
                      {t.auth.emailLabel}
                    </label>
                    <input
                      id="signup-email"
                      type="email"
                      autoComplete="email"
                      value={signupEmail}
                      onChange={(e) => setSignupEmail(e.target.value)}
                      placeholder={t.auth.emailPlaceholder}
                      className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] placeholder:text-[#49372D]/45 focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
                      required
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="signup-password"
                      className="block text-sm font-medium text-[#3D3029] mb-1.5"
                    >
                      {t.auth.passwordLabel}
                    </label>
                    <div className="relative">
                      <input
                        id="signup-password"
                        type={showSignupPassword ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={signupPassword}
                        onChange={(e) => setSignupPassword(e.target.value)}
                        placeholder={t.auth.passwordPlaceholder}
                        className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 pr-11 text-sm text-[#3D3029] placeholder:text-[#49372D]/45 focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowSignupPassword((prev) => !prev)}
                        aria-label={
                          showSignupPassword ? t.auth.hidePassword : t.auth.showPassword
                        }
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#49372D]/70 hover:text-[#3D3029] rounded-lg"
                      >
                        {showSignupPassword ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="signup-confirm"
                      className="block text-sm font-medium text-[#3D3029] mb-1.5"
                    >
                      {t.auth.confirmPasswordLabel}
                    </label>
                    <div className="relative">
                      <input
                        id="signup-confirm"
                        type={showSignupConfirm ? 'text' : 'password'}
                        autoComplete="new-password"
                        value={signupConfirm}
                        onChange={(e) => setSignupConfirm(e.target.value)}
                        placeholder={t.auth.passwordPlaceholder}
                        className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 pr-11 text-sm text-[#3D3029] placeholder:text-[#49372D]/45 focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
                        required
                      />
                      <button
                        type="button"
                        onClick={() => setShowSignupConfirm((prev) => !prev)}
                        aria-label={
                          showSignupConfirm ? t.auth.hidePassword : t.auth.showPassword
                        }
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#49372D]/70 hover:text-[#3D3029] rounded-lg"
                      >
                        {showSignupConfirm ? (
                          <EyeOff className="h-4 w-4" />
                        ) : (
                          <Eye className="h-4 w-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full mt-2 rounded-xl bg-[#C97852] hover:bg-[#B9684C] disabled:opacity-60 text-white font-semibold text-sm py-3 px-5 transition-colors min-h-[46px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3D3029]"
                  >
                    {isSubmitting ? t.auth.creatingAccount : t.auth.createAccountButton}
                  </button>
                </form>
              )}

              {/* Email Verification Form (Cognito) */}
              {activeTab === 'verify' && (
                <form onSubmit={handleVerifySubmit} noValidate className="space-y-4">
                  <div>
                    <label
                      htmlFor="verify-email"
                      className="block text-sm font-medium text-[#3D3029] mb-1.5"
                    >
                      {t.auth.emailLabel}
                    </label>
                    <input
                      id="verify-email"
                      type="email"
                      value={verifyEmail}
                      onChange={(e) => setVerifyEmail(e.target.value)}
                      placeholder={t.auth.emailPlaceholder}
                      className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
                      required
                    />
                    {codeDestination && (
                      <p className="mt-1 text-xs text-[#49372D]/70">{codeDestination}</p>
                    )}
                  </div>

                  <div>
                    <label
                      htmlFor="verify-code"
                      className="block text-sm font-medium text-[#3D3029] mb-1.5"
                    >
                      {t.auth.verificationCodeLabel}
                    </label>
                    <input
                      id="verify-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={verificationCode}
                      onChange={(e) => setVerificationCode(e.target.value)}
                      placeholder={t.auth.verificationCodePlaceholder}
                      className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm tracking-widest text-[#3D3029] placeholder:text-[#49372D]/45 focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
                      required
                    />
                  </div>

                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full rounded-xl bg-[#C97852] hover:bg-[#B9684C] disabled:opacity-60 text-white font-semibold text-sm py-3 px-5 transition-colors min-h-[46px]"
                  >
                    {isSubmitting ? t.auth.verifying : t.auth.verifyButton}
                  </button>

                  <div className="text-center pt-1">
                    <button
                      type="button"
                      disabled={isResending}
                      onClick={handleResendVerification}
                      className="text-sm font-medium text-[#B9684C] hover:text-[#3D3029] underline underline-offset-2 disabled:opacity-50"
                    >
                      {isResending ? t.auth.sendingCode : t.auth.resendCodeButton}
                    </button>
                  </div>
                </form>
              )}

              {/* Forgot Password Form */}
              {activeTab === 'forgot' && (
                <form onSubmit={handleForgotSubmit} noValidate className="space-y-4">
                  <div>
                    <label
                      htmlFor="forgot-email"
                      className="block text-sm font-medium text-[#3D3029] mb-1.5"
                    >
                      {t.auth.emailLabel}
                    </label>
                    <input
                      id="forgot-email"
                      type="email"
                      value={forgotEmail}
                      onChange={(e) => setForgotEmail(e.target.value)}
                      placeholder={t.auth.emailPlaceholder}
                      disabled={!(demoAvailable && useDemoMode) && forgotStep === 'confirm'}
                      className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] disabled:opacity-70 focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
                      required
                    />
                    {codeDestination && forgotStep === 'confirm' && (
                      <p className="mt-1 text-xs text-[#49372D]/70">{codeDestination}</p>
                    )}
                  </div>

                  {((demoAvailable && useDemoMode) || forgotStep === 'confirm') && (
                    <>
                      {!(demoAvailable && useDemoMode) && (
                        <div>
                          <label
                            htmlFor="forgot-code"
                            className="block text-sm font-medium text-[#3D3029] mb-1.5"
                          >
                            {t.auth.resetCodeLabel}
                          </label>
                          <input
                            id="forgot-code"
                            type="text"
                            inputMode="numeric"
                            autoComplete="one-time-code"
                            value={forgotCode}
                            onChange={(e) => setForgotCode(e.target.value)}
                            placeholder={t.auth.verificationCodePlaceholder}
                            className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm tracking-widest text-[#3D3029] focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
                            required
                          />
                        </div>
                      )}

                      <div>
                        <label
                          htmlFor="forgot-password"
                          className="block text-sm font-medium text-[#3D3029] mb-1.5"
                        >
                          {t.auth.newPasswordLabel}
                        </label>
                        <div className="relative">
                          <input
                            id="forgot-password"
                            type={showForgotPassword ? 'text' : 'password'}
                            autoComplete="new-password"
                            value={forgotNewPassword}
                            onChange={(e) => setForgotNewPassword(e.target.value)}
                            placeholder={t.settings.newPasswordPlaceholder}
                            className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 pr-11 text-sm text-[#3D3029] focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
                            required
                          />
                          <button
                            type="button"
                            onClick={() => setShowForgotPassword((prev) => !prev)}
                            aria-label={
                              showForgotPassword ? t.auth.hidePassword : t.auth.showPassword
                            }
                            className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-[#49372D]/70 hover:text-[#3D3029] rounded-lg"
                          >
                            {showForgotPassword ? (
                              <EyeOff className="h-4 w-4" />
                            ) : (
                              <Eye className="h-4 w-4" />
                            )}
                          </button>
                        </div>
                      </div>
                    </>
                  )}

                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full mt-2 rounded-xl bg-[#C97852] hover:bg-[#B9684C] disabled:opacity-60 text-white font-semibold text-sm py-3 px-5 transition-colors min-h-[46px]"
                  >
                    {demoAvailable && useDemoMode
                      ? t.auth.resetPasswordButton
                      : forgotStep === 'request'
                        ? isSubmitting
                          ? t.auth.sendingCode
                          : t.auth.sendResetCodeButton
                        : t.auth.resetPasswordButton}
                  </button>
                </form>
              )}

              {/* Quiet Security Footer */}
              {!(demoAvailable && useDemoMode) && (
                <div className="mt-6 pt-4 border-t border-[#EBD8C4]/80 flex items-center justify-center gap-2 text-xs text-[#49372D]/70">
                  <ShieldCheck className="h-3.5 w-3.5 text-[#719578] shrink-0" aria-hidden="true" />
                  <span>{t.auth.cognitoModeNote}</span>
                </div>
              )}
            </div>
          </section>
        </div>
      </main>
    </div>
  );
};


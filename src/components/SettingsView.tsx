import React, { useState } from 'react';
import { LogOut, RotateCcw } from 'lucide-react';
import { LANGUAGE_OPTIONS } from '../i18n';
import { TranslationDictionary } from '../i18n/types';
import { authService } from '../services/authService';
import { LanguageCode, User } from '../types/recipe';

interface SettingsViewProps {
  t: TranslationDictionary;
  user: User;
  interfaceLanguage: LanguageCode;
  onUpdateUser: (updatedUser: User, toastText: string) => void;
  onRestoreSamples: () => void;
  onLogout: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  t,
  user,
  interfaceLanguage,
  onUpdateUser,
  onRestoreSamples,
  onLogout,
}) => {
  const [fullName, setFullName] = useState(user.fullName);
  const [spokenPref, setSpokenPref] = useState<LanguageCode>(user.preferences.spokenLanguage);
  const [recipePref, setRecipePref] = useState<LanguageCode>(user.preferences.recipeLanguage);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [profileError, setProfileError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [isSavingProfile, setIsSavingProfile] = useState(false);
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);

  const isCognito = user.authMode === 'cognito';

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setProfileError(null);
    if (!fullName.trim()) return;

    setIsSavingProfile(true);
    try {
      const res = await authService.updateUserProfile(user, {
        fullName: fullName.trim(),
      });
      if (res.errorCode || !res.user) {
        setProfileError(res.errorMessage || t.auth.errors.networkError);
        return;
      }
      onUpdateUser(res.user, t.settings.profileSaved);
    } finally {
      setIsSavingProfile(false);
    }
  };

  const handleLanguageChange = async (
    key: 'interfaceLanguage' | 'spokenLanguage' | 'recipeLanguage',
    value: LanguageCode
  ) => {
    if (key === 'spokenLanguage') setSpokenPref(value);
    if (key === 'recipeLanguage') setRecipePref(value);

    const nextPrefs = {
      ...user.preferences,
      interfaceLanguage: key === 'interfaceLanguage' ? value : interfaceLanguage,
      spokenLanguage: key === 'spokenLanguage' ? value : spokenPref,
      recipeLanguage: key === 'recipeLanguage' ? value : recipePref,
    };

    const res = await authService.updateUserProfile(user, {
      preferences: nextPrefs,
    });
    if (res.user) {
      onUpdateUser(res.user, t.settings.profileSaved);
    }
  };

  const handlePasswordUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);

    if (isCognito && !currentPassword) {
      setPasswordError(t.auth.errors.passwordRequired);
      return;
    }

    const minLength = isCognito ? 8 : 6;
    if (newPassword.length < minLength) {
      setPasswordError(t.auth.errors.passwordMin);
      return;
    }

    setIsUpdatingPassword(true);
    try {
      const res = await authService.changePassword(user, currentPassword, newPassword);
      if (!res.ok) {
        if (res.errorCode === 'INVALID_CREDENTIALS') {
          setPasswordError(t.auth.errors.invalidCredentials);
        } else if (res.errorCode === 'INVALID_PASSWORD') {
          setPasswordError(res.errorMessage || t.auth.errors.passwordPolicy);
        } else if (res.errorCode === 'TOO_MANY_REQUESTS') {
          setPasswordError(t.auth.errors.tooManyRequests);
        } else {
          setPasswordError(res.errorMessage || t.auth.errors.networkError);
        }
        return;
      }
      setCurrentPassword('');
      setNewPassword('');
      onUpdateUser(user, t.settings.passwordUpdated);
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  return (
    <div className="max-w-3xl mx-auto space-y-8">
      <div className="border-b border-[#EBD8C4] pb-5">
        <h1 className="font-editorial text-3xl font-medium text-[#3D3029]">
          {t.settings.title}
        </h1>
        <p className="mt-1.5 text-sm text-[#49372D]/80">{t.settings.subtitle}</p>
      </div>

      {/* User Profile */}
      <section className="rounded-2xl border border-[#EBD8C4] bg-white p-6 space-y-5">
        <h2 className="font-editorial text-xl font-medium text-[#3D3029] border-b border-[#EBD8C4] pb-3">
          {t.settings.profileSection}
        </h2>

        <form onSubmit={handleSaveProfile} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label
                htmlFor="settings-name"
                className="block text-sm font-medium text-[#3D3029] mb-1.5"
              >
                {t.settings.fullNameLabel}
              </label>
              <input
                id="settings-name"
                type="text"
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] min-h-[42px]"
              />
            </div>

            <div>
              <label
                htmlFor="settings-email"
                className="block text-sm font-medium text-[#3D3029] mb-1.5"
              >
                {t.settings.emailLabel}
              </label>
              <input
                id="settings-email"
                type="email"
                value={user.email}
                disabled
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED] px-4 py-2.5 text-sm text-[#49372D]/70 min-h-[42px]"
              />
            </div>
          </div>

          <p className="text-xs text-[#49372D]/75">
            <span className="font-semibold text-[#3D3029]">{t.settings.accountModeLabel}: </span>
            {isCognito ? t.settings.accountModeCognito : t.settings.accountModeDemo}
          </p>

          {profileError && (
            <p className="text-xs text-[#B9684C] font-medium">{profileError}</p>
          )}

          <button
            type="submit"
            disabled={isSavingProfile}
            className="rounded-xl bg-[#3D3029] hover:bg-[#49372D] disabled:opacity-60 text-white text-sm font-semibold px-5 py-2.5 min-h-[42px]"
          >
            {isSavingProfile ? t.common.loading : t.settings.saveProfileButton}
          </button>
        </form>
      </section>

      {/* Independent Language Preferences */}
      <section className="rounded-2xl border border-[#EBD8C4] bg-white p-6 space-y-5">
        <h2 className="font-editorial text-xl font-medium text-[#3D3029] border-b border-[#EBD8C4] pb-3">
          {t.settings.languageSection}
        </h2>

        <div className="space-y-5 divide-y divide-[#EBD8C4]/70">
          {/* 1. Interface Language */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-1">
            <div>
              <p className="text-sm font-semibold text-[#3D3029]">
                {t.settings.interfaceLanguageLabel}
              </p>
              <p className="text-xs text-[#49372D]/75 mt-0.5">
                {t.settings.interfaceLanguageDesc}
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-[#EBD8C4] bg-[#FAF5ED] p-1 shrink-0">
              {LANGUAGE_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => handleLanguageChange('interfaceLanguage', opt.code)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    interfaceLanguage === opt.code
                      ? 'bg-[#3D3029] text-white'
                      : 'text-[#49372D] hover:bg-white'
                  }`}
                >
                  {opt.nativeLabel}
                </button>
              ))}
            </div>
          </div>

          {/* 2. Spoken Language Preference */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-5">
            <div>
              <p className="text-sm font-semibold text-[#3D3029]">
                {t.settings.spokenLanguageLabel}
              </p>
              <p className="text-xs text-[#49372D]/75 mt-0.5">
                {t.settings.spokenLanguageDesc}
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-[#EBD8C4] bg-[#FAF5ED] p-1 shrink-0">
              {LANGUAGE_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => handleLanguageChange('spokenLanguage', opt.code)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    spokenPref === opt.code
                      ? 'bg-[#3D3029] text-white'
                      : 'text-[#49372D] hover:bg-white'
                  }`}
                >
                  {opt.nativeLabel}
                </button>
              ))}
            </div>
          </div>

          {/* 3. Default Recipe Language */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-5">
            <div>
              <p className="text-sm font-semibold text-[#3D3029]">
                {t.settings.recipeLanguageLabel}
              </p>
              <p className="text-xs text-[#49372D]/75 mt-0.5">
                {t.settings.recipeLanguageDesc}
              </p>
            </div>
            <div className="inline-flex rounded-lg border border-[#EBD8C4] bg-[#FAF5ED] p-1 shrink-0">
              {LANGUAGE_OPTIONS.map((opt) => (
                <button
                  key={opt.code}
                  type="button"
                  onClick={() => handleLanguageChange('recipeLanguage', opt.code)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                    recipePref === opt.code
                      ? 'bg-[#3D3029] text-white'
                      : 'text-[#49372D] hover:bg-white'
                  }`}
                >
                  {opt.nativeLabel}
                </button>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Account & Security */}
      <section className="rounded-2xl border border-[#EBD8C4] bg-white p-6 space-y-6">
        <h2 className="font-editorial text-xl font-medium text-[#3D3029] border-b border-[#EBD8C4] pb-3">
          {t.settings.accountSection}
        </h2>

        <form onSubmit={handlePasswordUpdate} className="space-y-3">
          <p className="text-sm font-medium text-[#3D3029]">
            {t.settings.changePasswordLabel}
          </p>

          {isCognito && (
            <div>
              <label
                htmlFor="settings-current-password"
                className="block text-xs font-medium text-[#49372D]/80 mb-1"
              >
                {t.settings.currentPasswordLabel}
              </label>
              <input
                id="settings-current-password"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder={t.settings.currentPasswordPlaceholder}
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] min-h-[42px]"
              />
            </div>
          )}

          <div className="flex flex-col sm:flex-row gap-3">
            <input
              id="settings-password"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t.settings.newPasswordPlaceholder}
              aria-label={t.settings.changePasswordLabel}
              className="flex-1 rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] min-h-[42px]"
            />
            <button
              type="submit"
              disabled={isUpdatingPassword}
              className="rounded-xl border border-[#3D3029]/25 bg-[#FAF5ED] hover:bg-[#EBD8C4]/60 disabled:opacity-60 text-[#3D3029] text-sm font-semibold px-4 py-2.5 min-h-[42px] whitespace-nowrap"
            >
              {isUpdatingPassword ? t.common.loading : t.settings.updatePasswordButton}
            </button>
          </div>
          {passwordError && (
            <p className="text-xs text-[#B9684C] font-medium">{passwordError}</p>
          )}
        </form>

        {!isCognito && (
          <div className="pt-4 border-t border-[#EBD8C4] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-[#3D3029]">
                {t.settings.resetDemoDataLabel}
              </p>
              <p className="text-xs text-[#49372D]/75 mt-0.5">
                {t.settings.resetDemoDataDesc}
              </p>
            </div>
            <button
              type="button"
              onClick={onRestoreSamples}
              className="inline-flex items-center gap-2 rounded-xl border border-[#EBD8C4] bg-white hover:bg-[#FAF5ED] text-[#3D3029] text-sm font-semibold px-4 py-2.5 whitespace-nowrap min-h-[42px]"
            >
              <RotateCcw className="h-4 w-4 text-[#719578]" />
              <span>{t.settings.resetDemoDataButton}</span>
            </button>
          </div>
        )}

        <div className="pt-4 border-t border-[#EBD8C4] flex justify-end">
          <button
            type="button"
            onClick={onLogout}
            className="inline-flex items-center gap-2 rounded-xl bg-[#B9684C] hover:bg-[#C97852] text-white text-sm font-semibold px-5 py-2.5 min-h-[42px]"
          >
            <LogOut className="h-4 w-4" />
            <span>{t.settings.logoutButton}</span>
          </button>
        </div>
      </section>
    </div>
  );
};


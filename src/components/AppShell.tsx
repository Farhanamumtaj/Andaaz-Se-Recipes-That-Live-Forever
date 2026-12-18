import React, { useState, useRef, useEffect } from 'react';
import {
  Home,
  Video,
  BookOpen,
  Library,
  Settings,
  LogOut,
  ChevronDown,
  User as UserIcon,
} from 'lucide-react';
import { TranslationDictionary } from '../i18n/types';
import { LanguageCode, User } from '../types/recipe';
import { BrandMark } from './BrandMark';
import { LanguageSelector } from './LanguageSelector';

export type AppView =
  | 'dashboard'
  | 'record'
  | 'processing'
  | 'my-recipes'
  | 'cookbook'
  | 'recipe-detail'
  | 'timeline'
  | 'editor'
  | 'settings';

interface AppShellProps {
  t: TranslationDictionary;
  user: User;
  activeView: AppView;
  interfaceLanguage: LanguageCode;
  onLanguageChange: (lang: LanguageCode) => void;
  onNavigate: (view: AppView) => void;
  onLogout: () => void;
  children: React.ReactNode;
}

export const AppShell: React.FC<AppShellProps> = ({
  t,
  user,
  activeView,
  interfaceLanguage,
  onLanguageChange,
  onNavigate,
  onLogout,
  children,
}) => {
  const [profileOpen, setProfileOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setProfileOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const navItems: Array<{ id: AppView; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: t.nav.home, icon: <Home className="h-4 w-4 shrink-0" /> },
    { id: 'record', label: t.nav.record, icon: <Video className="h-4 w-4 shrink-0" /> },
    { id: 'my-recipes', label: t.nav.myRecipes, icon: <BookOpen className="h-4 w-4 shrink-0" /> },
    { id: 'cookbook', label: t.nav.cookbook, icon: <Library className="h-4 w-4 shrink-0" /> },
    { id: 'settings', label: t.nav.settings, icon: <Settings className="h-4 w-4 shrink-0" /> },
  ];

  const isNavActive = (id: AppView) => {
    if (activeView === id) return true;
    if (
      id === 'cookbook' &&
      (activeView === 'recipe-detail' || activeView === 'timeline' || activeView === 'editor')
    ) {
      return true;
    }
    if (id === 'record' && activeView === 'processing') {
      return true;
    }
    return false;
  };

  return (
    <div className="min-h-screen bg-[#FAF5ED] text-[#49372D] flex flex-col">
      {/* Header */}
      <header className="sticky top-0 z-30 bg-[#FAF5ED]/95 backdrop-blur-sm border-b border-[#EBD8C4]">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={() => onNavigate('dashboard')}
            className="flex items-center gap-2.5 text-left whitespace-nowrap shrink-0 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C97852]"
          >
            <BrandMark className="w-8 h-8" />
            <span className="font-editorial text-xl font-semibold tracking-tight text-[#3D3029]">
              {t.brand.name}
            </span>
          </button>

          <div className="flex items-center gap-3 sm:gap-5 shrink-0">
            <div className="hidden sm:block">
              <LanguageSelector
                value={interfaceLanguage}
                onChange={onLanguageChange}
                ariaLabel={t.nav.interfaceLanguage}
              />
            </div>

            <div className="sm:hidden">
              <LanguageSelector
                value={interfaceLanguage}
                onChange={onLanguageChange}
                ariaLabel={t.nav.interfaceLanguage}
                compact
              />
            </div>

            {/* Profile Dropdown + Logout */}
            <div className="relative" ref={menuRef}>
              <button
                type="button"
                onClick={() => setProfileOpen((prev) => !prev)}
                className="inline-flex items-center gap-2 rounded-xl border border-[#EBD8C4] bg-white px-3 py-2 text-sm font-medium text-[#3D3029] hover:bg-[#FAF5ED] transition-colors min-h-[40px] whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C97852]"
                aria-expanded={profileOpen}
              >
                <UserIcon className="h-4 w-4 text-[#C97852]" aria-hidden="true" />
                <span className="hidden md:inline max-w-[140px] truncate">{user.fullName}</span>
                <ChevronDown className="h-3.5 w-3.5 text-[#49372D]/70" aria-hidden="true" />
              </button>

              {profileOpen && (
                <div className="absolute right-0 mt-2 w-60 rounded-xl border border-[#EBD8C4] bg-white shadow-md py-2 z-40">
                  <div className="px-4 py-2 border-b border-[#EBD8C4]/70">
                    <p className="text-sm font-semibold text-[#3D3029] truncate">
                      {user.fullName}
                    </p>
                    <p className="text-xs text-[#49372D]/70 truncate">{user.email}</p>
                    <p className="text-[11px] text-[#719578] font-medium mt-1">
                      {user.authMode === 'cognito' ? t.nav.cognitoBadge : t.nav.demoBadge}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onNavigate('settings');
                    }}
                    className="w-full px-4 py-2.5 text-left text-sm text-[#49372D] hover:bg-[#FAF5ED] flex items-center gap-2.5"
                  >
                    <Settings className="h-4 w-4 text-[#49372D]/70" />
                    <span>{t.nav.settings}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileOpen(false);
                      onLogout();
                    }}
                    className="w-full px-4 py-2.5 text-left text-sm text-[#B9684C] font-medium hover:bg-[#FAF5ED] flex items-center gap-2.5"
                  >
                    <LogOut className="h-4 w-4" />
                    <span>{t.nav.logout}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main Layout */}
      <div className="flex-1 w-full max-w-[1440px] mx-auto flex">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:shrink-0 border-r border-[#EBD8C4] bg-[#FAF5ED] px-4 py-6 justify-between">
          <nav className="space-y-1.5" aria-label="Primary navigation">
            {navItems.map((item) => {
              const active = isNavActive(item.id);
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onNavigate(item.id)}
                  className={`w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-colors text-left min-h-[42px] whitespace-nowrap ${
                    active
                      ? 'bg-[#3D3029] text-white'
                      : 'text-[#49372D] hover:bg-[#EBD8C4]/50 hover:text-[#3D3029]'
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </nav>

          <div className="pt-6 border-t border-[#EBD8C4] space-y-3">
            <p className="px-2 text-xs text-[#49372D]/70 leading-relaxed">
              {user.authMode === 'cognito' ? t.auth.cognitoModeNote : t.auth.demoBannerTitle}
            </p>
            <button
              type="button"
              onClick={onLogout}
              className="w-full flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium text-[#B9684C] hover:bg-[#EBD8C4]/40 transition-colors min-h-[42px]"
            >
              <LogOut className="h-4 w-4 shrink-0" />
              <span>{t.nav.logout}</span>
            </button>
          </div>
        </aside>

        {/* Viewport Content */}
        <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-10 py-6 sm:py-8 pb-24 lg:pb-12">
          {children}
        </main>
      </div>

      {/* Compact Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-[#EBD8C4] px-1 py-1"
      >
        <div className="grid grid-cols-5 gap-1">
          {navItems.map((item) => {
            const active = isNavActive(item.id);
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id)}
                className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-lg min-h-[48px] text-[11px] font-medium transition-colors ${
                  active ? 'text-[#C97852] bg-[#FAF5ED]' : 'text-[#49372D]/80'
                }`}
              >
                {item.icon}
                <span className="mt-1 truncate max-w-full">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
};

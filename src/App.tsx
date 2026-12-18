import React, { useState, useEffect, useCallback, useRef } from 'react';
import { AppShell, AppView } from './components/AppShell';
import { AuthScreen } from './components/AuthScreen';
import { BrandMark } from './components/BrandMark';
import { CookbookView } from './components/CookbookView';
import { DashboardView } from './components/DashboardView';
import { ProcessingView } from './components/ProcessingView';
import { RecipeDetailView } from './components/RecipeDetailView';
import { RecipeEditorView } from './components/RecipeEditorView';
import { RecordRecipeView } from './components/RecordRecipeView';
import { SettingsView } from './components/SettingsView';
import { TimelineView } from './components/TimelineView';
import { ToastBanner, ToastMessage } from './components/ToastBanner';
import { getDictionary } from './i18n';
import { isAwsApiConfigured, subscribeToUnauthorized } from './services/apiClient';
import { authService } from './services/authService';
import { awsRecipeService } from './services/awsRecipeService';
import { sessionCheckpoint } from './services/sessionCheckpoint';
import { storageService } from './services/storageService';
import {
  AuthSession,
  AwsSessionRecord,
  LanguageCode,
  Recipe,
  User,
  VideoDraftInput,
} from './types/recipe';

const INTERFACE_LANG_STORAGE_KEY = 'andaaz_se_ui_lang_v1';

export default function App() {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [isRestoringSession, setIsRestoringSession] = useState<boolean>(true);
  const [interfaceLanguage, setInterfaceLanguage] = useState<LanguageCode>(() => {
    const storedLang = localStorage.getItem(INTERFACE_LANG_STORAGE_KEY) as LanguageCode | null;
    return storedLang === 'ta' || storedLang === 'hi' || storedLang === 'en' ? storedLang : 'en';
  });

  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [sessions, setSessions] = useState<AwsSessionRecord[]>([]);
  const [activeView, setActiveView] = useState<AppView>('dashboard');
  const [selectedRecipeId, setSelectedRecipeId] = useState<string | null>(null);
  const [recordInitialTab, setRecordInitialTab] = useState<'upload' | 'camera' | 'sample'>(
    'upload'
  );
  const [activeDraft, setActiveDraft] = useState<VideoDraftInput | null>(null);
  const [resumeSession, setResumeSession] = useState<{
    sessionId: string;
    title?: string;
  } | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const recipesRef = useRef<Recipe[]>([]);
  recipesRef.current = recipes;
  const activeDraftRef = useRef<VideoDraftInput | null>(null);
  activeDraftRef.current = activeDraft;

  const t = getDictionary(interfaceLanguage);

  const revokeDraftBlobUrl = useCallback((draft: VideoDraftInput | null, force = false) => {
    const url = draft?.videoPreviewUrl;
    if (!url || !url.startsWith('blob:')) return;
    if (!force && recipesRef.current.some((r) => r.videoUrl === url)) {
      return;
    }
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore invalid object URL
    }
  }, []);

  const showToast = useCallback((text: string, type: 'success' | 'error' = 'success') => {
    setToast({ id: `${Date.now()}`, text, type });
  }, []);

  useEffect(() => {
    let mounted = true;
    const initialLang =
      (localStorage.getItem(INTERFACE_LANG_STORAGE_KEY) as LanguageCode | null) || 'en';

    authService
      .restoreSession(
        initialLang === 'ta' || initialLang === 'hi' || initialLang === 'en' ? initialLang : 'en'
      )
      .then((restored) => {
        if (!mounted) return;
        if (restored) {
          setSession(restored);
          if (restored.user.preferences.interfaceLanguage) {
            setInterfaceLanguage(restored.user.preferences.interfaceLanguage);
          }
        }
      })
      .finally(() => {
        if (mounted) setIsRestoringSession(false);
      });

    const unsubscribe = authService.subscribeToAuthEvents(
      () => {
        if (!mounted) return;
        revokeDraftBlobUrl(activeDraftRef.current, true);
        sessionCheckpoint.clear();
        setSession(null);
        setRecipes([]);
        setSessions([]);
        setActiveView('dashboard');
        setSelectedRecipeId(null);
        setActiveDraft(null);
        setResumeSession(null);
      },
      () => {
        if (!mounted) return;
        authService.refreshCognitoSession().then((refreshed) => {
          if (mounted && refreshed) {
            setSession(refreshed);
          }
        });
      }
    );

    const unsubscribeUnauthorized = subscribeToUnauthorized(() => {
      if (!mounted) return;
      revokeDraftBlobUrl(activeDraftRef.current, true);
      sessionCheckpoint.clear();
      setSession(null);
      setRecipes([]);
      setSessions([]);
      setActiveView('dashboard');
      setSelectedRecipeId(null);
      setActiveDraft(null);
      setResumeSession(null);
      const currentLang =
        (localStorage.getItem(INTERFACE_LANG_STORAGE_KEY) as LanguageCode | null) || 'en';
      const dict = getDictionary(
        currentLang === 'ta' || currentLang === 'hi' || currentLang === 'en' ? currentLang : 'en'
      );
      showToast(dict.processing.sessionExpiredAuth, 'error');
    });

    return () => {
      mounted = false;
      unsubscribe();
      unsubscribeUnauthorized();
    };
  }, [revokeDraftBlobUrl, showToast]);

  useEffect(() => {
    let active = true;
    if (!session?.user) {
      setRecipes([]);
      setSessions([]);
      return;
    }

    if (session.user.authMode === 'demo') {
      const userRecipes = storageService.getRecipes(session.user.id);
      setRecipes(userRecipes);
      setSessions([]);
      return;
    }

    // Real Cognito user: never seed local Gajar Halwa sample recipes.
    if (!isAwsApiConfigured()) {
      setRecipes([]);
      setSessions([]);
      return;
    }

    const controller = new AbortController();

    awsRecipeService
      .listSessions(controller.signal)
      .then((res) => {
        if (!active) return;
        const sorted = [...(res.recipes || [])].sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        setRecipes(sorted);
        setSessions(res.sessions || []);

        // Restore active processing session across page refresh if Step Functions is running
        const checkpoint = sessionCheckpoint.load(session.user.id);
        if (checkpoint?.sessionId) {
          const matchedSession = (res.sessions || []).find(
            (s) => s.sessionId === checkpoint.sessionId
          );
          if (
            matchedSession?.status === 'processing' ||
            (checkpoint.workflowStarted &&
              matchedSession?.status !== 'completed' &&
              matchedSession?.status !== 'failed')
          ) {
            setResumeSession({
              sessionId: checkpoint.sessionId,
              title: matchedSession?.title || checkpoint.title,
            });
            setActiveView('processing');
          } else if (
            matchedSession?.status === 'completed' ||
            matchedSession?.status === 'failed'
          ) {
            sessionCheckpoint.clear();
          }
        }
      })
      .catch((err) => {
        if (!active || (err instanceof Error && err.message === 'Cancelled')) return;
        setRecipes([]);
        setSessions([]);
        showToast(
          err instanceof Error ? err.message : 'Unable to load your recipes from AWS.',
          'error'
        );
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [session?.user?.id, session?.user?.authMode, showToast]);

  useEffect(() => {
    document.documentElement.lang = interfaceLanguage;
    localStorage.setItem(INTERFACE_LANG_STORAGE_KEY, interfaceLanguage);
  }, [interfaceLanguage]);

  const handleInterfaceLanguageChange = async (lang: LanguageCode) => {
    setInterfaceLanguage(lang);
    if (session?.user) {
      const res = await authService.updateUserProfile(session.user, {
        preferences: {
          ...session.user.preferences,
          interfaceLanguage: lang,
        },
      });
      if (res.user) {
        setSession((prev) => (prev ? { ...prev, user: res.user! } : prev));
      }
    }
  };

  const handleAuthenticated = (newSession: AuthSession) => {
    setSession(newSession);
    setActiveView('dashboard');
  };

  const handleLogout = async () => {
    revokeDraftBlobUrl(activeDraftRef.current, true);
    sessionCheckpoint.clear();
    await authService.logout();
    setSession(null);
    setRecipes([]);
    setSessions([]);
    setActiveView('dashboard');
    setSelectedRecipeId(null);
    setActiveDraft(null);
    setResumeSession(null);
  };

  const handleStartRecord = (tab: 'camera' | 'upload' | 'sample') => {
    setRecordInitialTab(tab);
    setActiveView('record');
  };

  const handleStartProcessing = (draft: VideoDraftInput) => {
    if (
      activeDraftRef.current?.videoPreviewUrl &&
      activeDraftRef.current.videoPreviewUrl !== draft.videoPreviewUrl
    ) {
      revokeDraftBlobUrl(activeDraftRef.current);
    }
    setResumeSession(null);
    setActiveDraft(draft);
    setActiveView('processing');
  };

  const handleResumeSession = (sessionId: string, title?: string) => {
    revokeDraftBlobUrl(activeDraftRef.current);
    setActiveDraft(null);
    setResumeSession({ sessionId, title });
    setActiveView('processing');
  };

  const handleProcessingComplete = (generatedRecipe: Recipe) => {
    if (!session?.user) return;
    setResumeSession(null);
    if (session.user.authMode === 'demo' || generatedRecipe.analysisSource === 'simulated_demo') {
      const next = storageService.saveRecipe(session.user.id, generatedRecipe);
      setRecipes(next);
    } else {
      setRecipes((prev) => [
        generatedRecipe,
        ...prev.filter((r) => r.id !== generatedRecipe.id),
      ]);
      // Refresh sessions metadata so active-session cards update
      awsRecipeService
        .listSessions()
        .then((res) => setSessions(res.sessions || []))
        .catch(() => {
          // non-blocking metadata refresh
        });
    }
    setSelectedRecipeId(generatedRecipe.id);
  };

  const replaceRecipeInState = (updated: Recipe) => {
    setRecipes((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
  };

  const handleUpdateRecipe = async (
    updated: Recipe,
    toastText?: string,
    throwOnError = false
  ) => {
    if (!session?.user) return;
    if (session.user.authMode === 'demo' || updated.analysisSource === 'simulated_demo') {
      const next = storageService.saveRecipe(session.user.id, updated);
      setRecipes(next);
      if (toastText) showToast(toastText, 'success');
      return;
    }

    try {
      const saved = await awsRecipeService.updateRecipe(updated.sessionId || updated.id, updated);
      replaceRecipeInState(saved);
      if (toastText) showToast(toastText, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save recipe.', 'error');
      if (throwOnError) {
        throw err;
      }
    }
  };

  const handleToggleFavorite = async (recipeId: string) => {
    if (!session?.user) return;
    const target = recipes.find((r) => r.id === recipeId);
    if (!target) return;
    const updated: Recipe = {
      ...target,
      isFavorite: !target.isFavorite,
      updatedAt: new Date().toISOString(),
    };

    if (session.user.authMode === 'demo' || target.analysisSource === 'simulated_demo') {
      const next = storageService.saveRecipe(session.user.id, updated);
      setRecipes(next);
      return;
    }

    replaceRecipeInState(updated);
    try {
      const saved = await awsRecipeService.updateRecipe(target.sessionId || target.id, updated);
      replaceRecipeInState(saved);
    } catch (err) {
      replaceRecipeInState(target);
      showToast(err instanceof Error ? err.message : 'Failed to update favourite.', 'error');
    }
  };

  const handleDeleteRecipe = async (recipeId: string) => {
    if (!session?.user) return;
    const target = recipes.find((r) => r.id === recipeId);

    if (session.user.authMode === 'demo' || target?.analysisSource === 'simulated_demo') {
      const next = storageService.deleteRecipe(session.user.id, recipeId);
      setRecipes(next);
      if (selectedRecipeId === recipeId) {
        setSelectedRecipeId(null);
        setActiveView('cookbook');
      }
      showToast(t.cookbook.deletedToast, 'success');
      return;
    }

    try {
      await awsRecipeService.deleteSession(target?.sessionId || recipeId);
      setRecipes((prev) => prev.filter((r) => r.id !== recipeId));
      if (selectedRecipeId === recipeId) {
        setSelectedRecipeId(null);
        setActiveView('cookbook');
      }
      showToast(t.cookbook.deletedToast, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to delete recipe.', 'error');
    }
  };

  const handleClarifyQuantity = async (
    recipeId: string,
    clarificationId: string,
    answer: string
  ) => {
    const target = recipes.find((r) => r.id === recipeId);
    const sessionId = target?.sessionId || recipeId;
    try {
      const updated = await awsRecipeService.submitClarification(
        sessionId,
        clarificationId,
        answer
      );
      replaceRecipeInState(updated);
      showToast(t.recipeDetail.askDadi.savedToast, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to save clarification.', 'error');
      throw err;
    }
  };

  const handleAskQuestion = async (recipeId: string, question: string) => {
    const target = recipes.find((r) => r.id === recipeId);
    const sessionId = target?.sessionId || recipeId;
    const res = await awsRecipeService.askDadiQuestion(sessionId, question);
    replaceRecipeInState(res.recipe);
  };

  const handleTranslateRecipe = async (recipeId: string, targetLanguage: LanguageCode) => {
    const target = recipes.find((r) => r.id === recipeId);
    const sessionId = target?.sessionId || recipeId;
    try {
      const translated = await awsRecipeService.translateRecipe(sessionId, targetLanguage);
      replaceRecipeInState(translated);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Translation failed.', 'error');
    }
  };

  const handleRestoreSamples = () => {
    if (!session?.user || session.user.authMode !== 'demo') return;
    const next = storageService.restoreSampleRecipes(session.user.id);
    setRecipes(next);
    showToast(t.settings.resetSuccess, 'success');
  };

  const handleUpdateUser = (updatedUser: User, toastText: string) => {
    if (!session) return;
    setSession({ ...session, user: updatedUser });
    setInterfaceLanguage(updatedUser.preferences.interfaceLanguage);
    showToast(toastText, 'success');
  };

  if (isRestoringSession) {
    return (
      <div className="min-h-screen bg-[#FAF5ED] text-[#49372D] flex flex-col items-center justify-center gap-3">
        <BrandMark className="w-10 h-10" />
        <p className="font-editorial text-lg text-[#3D3029]">{t.brand.name}</p>
        <p className="text-xs text-[#49372D]/70">{t.common.loading}</p>
      </div>
    );
  }

  // Route Guard: Unauthenticated users MUST see Login / Sign Up first
  if (!session) {
    return (
      <>
        <AuthScreen
          t={t}
          language={interfaceLanguage}
          onLanguageChange={handleInterfaceLanguageChange}
          onAuthenticated={handleAuthenticated}
        />
        <ToastBanner toast={toast} onDismiss={() => setToast(null)} />
      </>
    );
  }

  const selectedRecipe = selectedRecipeId
    ? recipes.find((r) => r.id === selectedRecipeId) || null
    : null;
  const awsConnectedForUser =
    session.user.authMode === 'cognito' && isAwsApiConfigured();

  return (
    <>
      <AppShell
        t={t}
        user={session.user}
        activeView={activeView}
        interfaceLanguage={interfaceLanguage}
        onLanguageChange={handleInterfaceLanguageChange}
        onNavigate={(view) => {
          if (view === 'record') setRecordInitialTab('upload');
          setActiveView(view);
        }}
        onLogout={handleLogout}
      >
        {activeView === 'dashboard' && (
          <DashboardView
            t={t}
            user={session.user}
            recipes={recipes}
            sessions={sessions}
            interfaceLanguage={interfaceLanguage}
            onStartRecord={(tab) => handleStartRecord(tab)}
            onOpenRecipe={(id) => {
              setSelectedRecipeId(id);
              setActiveView('recipe-detail');
            }}
            onResumeSession={handleResumeSession}
            onOpenCookbook={() => setActiveView('cookbook')}
          />
        )}

        {activeView === 'record' && (
          <RecordRecipeView
            t={t}
            authMode={session.user.authMode}
            initialTab={recordInitialTab}
            defaultOutputLanguage={session.user.preferences.recipeLanguage}
            onStartProcessing={handleStartProcessing}
          />
        )}

        {activeView === 'processing' && (activeDraft || resumeSession) && (
          <ProcessingView
            t={t}
            draft={activeDraft}
            resumeSessionId={resumeSession?.sessionId}
            resumeTitle={resumeSession?.title}
            ownerId={session.user.id}
            authMode={session.user.authMode}
            onComplete={handleProcessingComplete}
            onOpenRecipe={(id) => {
              setSelectedRecipeId(id);
              setActiveView('recipe-detail');
            }}
            onOpenTimeline={(id) => {
              setSelectedRecipeId(id);
              setActiveView('timeline');
            }}
            onBackToRecord={() => {
              setResumeSession(null);
              setActiveView('record');
            }}
          />
        )}

        {(activeView === 'cookbook' || activeView === 'my-recipes') && (
          <CookbookView
            t={t}
            recipes={recipes}
            interfaceLanguage={interfaceLanguage}
            mode={activeView === 'my-recipes' ? 'my-recipes' : 'cookbook'}
            onOpenRecipe={(id) => {
              setSelectedRecipeId(id);
              setActiveView('recipe-detail');
            }}
            onEditRecipe={(id) => {
              setSelectedRecipeId(id);
              setActiveView('editor');
            }}
            onDeleteRecipe={handleDeleteRecipe}
            onToggleFavorite={handleToggleFavorite}
            onRecordNew={() => handleStartRecord('upload')}
          />
        )}

        {activeView === 'recipe-detail' && selectedRecipe && (
          <RecipeDetailView
            t={t}
            recipe={selectedRecipe}
            defaultRecipeLanguage={session.user.preferences.recipeLanguage}
            onBack={() => setActiveView('cookbook')}
            onOpenTimeline={() => setActiveView('timeline')}
            onOpenEditor={() => setActiveView('editor')}
            onToggleFavorite={handleToggleFavorite}
            onUpdateRecipe={handleUpdateRecipe}
            onClarifyQuantity={awsConnectedForUser ? handleClarifyQuantity : undefined}
            onAskQuestion={awsConnectedForUser ? handleAskQuestion : undefined}
            onTranslateRecipe={awsConnectedForUser ? handleTranslateRecipe : undefined}
          />
        )}

        {activeView === 'timeline' && selectedRecipe && (
          <TimelineView
            t={t}
            recipe={selectedRecipe}
            interfaceLanguage={interfaceLanguage}
            onBackToRecipe={() => setActiveView('recipe-detail')}
            onUpdateRecipe={handleUpdateRecipe}
          />
        )}

        {activeView === 'editor' && selectedRecipe && (
          <RecipeEditorView
            t={t}
            recipe={selectedRecipe}
            interfaceLanguage={interfaceLanguage}
            onSave={async (updated) => {
              await handleUpdateRecipe(updated, t.editor.savedSuccess, true);
              setActiveView('recipe-detail');
            }}
            onCancel={() => setActiveView('recipe-detail')}
          />
        )}

        {(activeView === 'recipe-detail' ||
          activeView === 'timeline' ||
          activeView === 'editor') &&
          !selectedRecipe && (
            <div className="max-w-xl mx-auto mt-12 rounded-2xl border border-[#EBD8C4] bg-white p-8 text-center">
              <h2 className="font-editorial text-2xl font-medium text-[#3D3029]">
                {t.cookbook.title}
              </h2>
              <p className="mt-2 text-sm text-[#49372D]/80">{t.cookbook.emptyBody}</p>
              <button
                type="button"
                onClick={() => setActiveView('cookbook')}
                className="mt-5 px-5 py-2.5 rounded-xl bg-[#B9684C] hover:bg-[#9f573d] text-white text-sm font-medium transition-colors"
              >
                {t.nav.cookbook}
              </button>
            </div>
          )}

        {activeView === 'settings' && (
          <SettingsView
            t={t}
            user={session.user}
            interfaceLanguage={interfaceLanguage}
            onUpdateUser={handleUpdateUser}
            onRestoreSamples={handleRestoreSamples}
            onLogout={handleLogout}
          />
        )}
      </AppShell>

      <ToastBanner toast={toast} onDismiss={() => setToast(null)} />
    </>
  );
}


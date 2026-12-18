import { awsConfig } from '../config/awsConfig';
import { AuthSession, LanguageCode, User } from '../types/recipe';
import { cognitoAuthService, CognitoMappedErrorCode } from './cognitoAuthService';

/**
 * Authentication Facade
 * - Default & Primary: Amazon Cognito (ap-south-1) via cognitoAuthService
 * - Explicit Development Demo Mode: Enabled ONLY when VITE_ENABLE_DEMO_MODE=true
 *   and explicitly selected by the user. Never falls back silently when Cognito fails.
 */

const USERS_STORAGE_KEY = 'andaaz_se_demo_users_v1';
const DEMO_SESSION_LOCAL_KEY = 'andaaz_se_demo_session_v1';
const DEMO_SESSION_TEMP_KEY = 'andaaz_se_demo_session_temp_v1';

interface StoredDemoUser {
  id: string;
  fullName: string;
  email: string;
  passwordHash: string;
  createdAt: string;
  preferences: User['preferences'];
}

function simpleDemoHash(input: string): string {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash << 5) - hash + input.charCodeAt(i);
    hash |= 0;
  }
  return `demo_${Math.abs(hash).toString(36)}_${input.length}`;
}

function seedDefaultDemoUser(): StoredDemoUser[] {
  return [
    {
      id: 'demo-user-1',
      fullName: 'Ananya Krishnan',
      email: 'dadi@andaazse.demo',
      passwordHash: simpleDemoHash('heritage123'),
      createdAt: new Date().toISOString(),
      preferences: {
        interfaceLanguage: 'en',
        spokenLanguage: 'ta',
        recipeLanguage: 'en',
      },
    },
  ];
}

function loadDemoUsers(): StoredDemoUser[] {
  try {
    const raw = localStorage.getItem(USERS_STORAGE_KEY);
    if (!raw) {
      const seeded = seedDefaultDemoUser();
      localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    const parsed = JSON.parse(raw) as StoredDemoUser[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      const seeded = seedDefaultDemoUser();
      localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(seeded));
      return seeded;
    }
    return parsed;
  } catch {
    return seedDefaultDemoUser();
  }
}

function saveDemoUsers(users: StoredDemoUser[]): void {
  localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(users));
}

function persistDemoSession(session: AuthSession): void {
  localStorage.removeItem(DEMO_SESSION_LOCAL_KEY);
  sessionStorage.removeItem(DEMO_SESSION_TEMP_KEY);
  if (session.rememberMe) {
    localStorage.setItem(DEMO_SESSION_LOCAL_KEY, JSON.stringify(session));
  } else {
    sessionStorage.setItem(DEMO_SESSION_TEMP_KEY, JSON.stringify(session));
  }
}

function getStoredDemoSession(): AuthSession | null {
  if (!awsConfig.enableDemoMode) {
    return null;
  }
  if (typeof localStorage === 'undefined' || typeof sessionStorage === 'undefined') {
    return null;
  }
  try {
    const raw =
      localStorage.getItem(DEMO_SESSION_LOCAL_KEY) ||
      sessionStorage.getItem(DEMO_SESSION_TEMP_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw) as AuthSession;
    if (new Date(session.expiresAt).getTime() <= Date.now()) {
      localStorage.removeItem(DEMO_SESSION_LOCAL_KEY);
      sessionStorage.removeItem(DEMO_SESSION_TEMP_KEY);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

export type AuthErrorCode = CognitoMappedErrorCode;

export const authService = {
  isDemoModeAvailable(): boolean {
    return awsConfig.enableDemoMode;
  },

  async restoreSession(fallbackLang: LanguageCode = 'en'): Promise<AuthSession | null> {
    const cognitoSession = await cognitoAuthService.restoreSession(fallbackLang);
    if (cognitoSession) {
      return cognitoSession;
    }
    return getStoredDemoSession();
  },

  async refreshCognitoSession(forceRefresh = true): Promise<AuthSession | null> {
    return cognitoAuthService.refreshToken(forceRefresh);
  },

  async getValidCognitoToken(): Promise<string | null> {
    return cognitoAuthService.getValidToken();
  },

  subscribeToAuthEvents(onSignedOut: () => void, onTokenRefreshed?: () => void): () => void {
    return cognitoAuthService.subscribeToAuthEvents(onSignedOut, onTokenRefreshed);
  },

  async login(
    email: string,
    password: string,
    rememberMe: boolean,
    interfaceLanguage: LanguageCode,
    useDemoMode = false
  ): Promise<{
    session?: AuthSession;
    needsVerification?: boolean;
    errorCode?: AuthErrorCode;
    errorMessage?: string;
  }> {
    if (useDemoMode) {
      if (!awsConfig.enableDemoMode) {
        return {
          errorCode: 'UNKNOWN_ERROR',
          errorMessage: 'Demo authentication is disabled.',
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
      const normalizedEmail = email.trim().toLowerCase();
      const users = loadDemoUsers();
      const found = users.find((u) => u.email.toLowerCase() === normalizedEmail);
      if (!found || found.passwordHash !== simpleDemoHash(password)) {
        return { errorCode: 'INVALID_CREDENTIALS' };
      }

      const expiresAt = new Date(
        Date.now() + (rememberMe ? 30 : 1) * 24 * 60 * 60 * 1000
      ).toISOString();

      const session: AuthSession = {
        token: `demo_token_${found.id}_${Date.now()}`,
        authMode: 'demo',
        user: {
          id: found.id,
          fullName: found.fullName,
          email: found.email,
          emailVerified: true,
          authMode: 'demo',
          createdAt: found.createdAt,
          preferences: found.preferences,
        },
        rememberMe,
        expiresAt,
      };
      persistDemoSession(session);
      return { session };
    }

    // Real Amazon Cognito Sign-In (never falls back to demo on error)
    const result = await cognitoAuthService.signIn(
      email,
      password,
      rememberMe,
      interfaceLanguage
    );
    return {
      session: result.data?.session,
      needsVerification:
        result.data?.needsVerification || result.errorCode === 'USER_NOT_CONFIRMED',
      errorCode: result.errorCode,
      errorMessage: result.errorMessage,
    };
  },

  async signup(
    fullName: string,
    email: string,
    password: string,
    interfaceLanguage: LanguageCode,
    useDemoMode = false
  ): Promise<{
    session?: AuthSession;
    needsVerification?: boolean;
    destination?: string;
    errorCode?: AuthErrorCode;
    errorMessage?: string;
  }> {
    if (useDemoMode) {
      if (!awsConfig.enableDemoMode) {
        return {
          errorCode: 'UNKNOWN_ERROR',
          errorMessage: 'Demo authentication is disabled.',
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 350));
      const normalizedEmail = email.trim().toLowerCase();
      const users = loadDemoUsers();
      if (users.some((u) => u.email.toLowerCase() === normalizedEmail)) {
        return { errorCode: 'EMAIL_EXISTS' };
      }

      const newUser: StoredDemoUser = {
        id: `demo-user-${Date.now()}`,
        fullName: fullName.trim(),
        email: normalizedEmail,
        passwordHash: simpleDemoHash(password),
        createdAt: new Date().toISOString(),
        preferences: {
          interfaceLanguage,
          spokenLanguage: interfaceLanguage,
          recipeLanguage: interfaceLanguage,
        },
      };
      users.push(newUser);
      saveDemoUsers(users);

      const session: AuthSession = {
        token: `demo_token_${newUser.id}_${Date.now()}`,
        authMode: 'demo',
        user: {
          id: newUser.id,
          fullName: newUser.fullName,
          email: newUser.email,
          emailVerified: true,
          authMode: 'demo',
          createdAt: newUser.createdAt,
          preferences: newUser.preferences,
        },
        rememberMe: true,
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      };
      persistDemoSession(session);
      return { session };
    }

    // Real Amazon Cognito Sign-Up
    const res = await cognitoAuthService.signUp(fullName, email, password);
    if (res.errorCode || !res.data) {
      return {
        errorCode: res.errorCode,
        errorMessage: res.errorMessage,
      };
    }

    return {
      needsVerification: res.data.needsVerification,
      destination: res.data.destination,
    };
  },

  async confirmSignUp(
    email: string,
    code: string
  ): Promise<{ ok: boolean; errorCode?: AuthErrorCode; errorMessage?: string }> {
    const res = await cognitoAuthService.confirmSignUp(email, code);
    if (res.errorCode) {
      return { ok: false, errorCode: res.errorCode, errorMessage: res.errorMessage };
    }
    return { ok: Boolean(res.data?.confirmed) };
  },

  async resendVerificationCode(
    email: string
  ): Promise<{
    ok: boolean;
    destination?: string;
    errorCode?: AuthErrorCode;
    errorMessage?: string;
  }> {
    const res = await cognitoAuthService.resendSignUpCode(email);
    if (res.errorCode) {
      return { ok: false, errorCode: res.errorCode, errorMessage: res.errorMessage };
    }
    return { ok: true, destination: res.data?.destination };
  },

  async requestPasswordReset(
    email: string
  ): Promise<{
    ok: boolean;
    destination?: string;
    errorCode?: AuthErrorCode;
    errorMessage?: string;
  }> {
    const res = await cognitoAuthService.forgotPassword(email);
    if (res.errorCode) {
      return { ok: false, errorCode: res.errorCode, errorMessage: res.errorMessage };
    }
    return { ok: true, destination: res.data?.destination };
  },

  async confirmPasswordReset(
    email: string,
    code: string,
    newPassword: string
  ): Promise<{ ok: boolean; errorCode?: AuthErrorCode; errorMessage?: string }> {
    const res = await cognitoAuthService.confirmForgotPassword(email, code, newPassword);
    if (res.errorCode) {
      return { ok: false, errorCode: res.errorCode, errorMessage: res.errorMessage };
    }
    return { ok: true };
  },

  async resetDemoPassword(
    email: string,
    newPassword: string
  ): Promise<{ ok: boolean; errorCode?: 'ACCOUNT_NOT_FOUND' }> {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const normalizedEmail = email.trim().toLowerCase();
    const users = loadDemoUsers();
    const idx = users.findIndex((u) => u.email.toLowerCase() === normalizedEmail);
    if (idx === -1) {
      return { ok: false, errorCode: 'ACCOUNT_NOT_FOUND' };
    }
    users[idx] = { ...users[idx], passwordHash: simpleDemoHash(newPassword) };
    saveDemoUsers(users);
    return { ok: true };
  },

  async changePassword(
    user: User,
    oldPassword: string,
    newPassword: string
  ): Promise<{ ok: boolean; errorCode?: AuthErrorCode; errorMessage?: string }> {
    if (user.authMode === 'demo') {
      const users = loadDemoUsers();
      const idx = users.findIndex((u) => u.id === user.id);
      if (idx === -1) {
        return { ok: false, errorCode: 'ACCOUNT_NOT_FOUND' };
      }
      users[idx] = { ...users[idx], passwordHash: simpleDemoHash(newPassword) };
      saveDemoUsers(users);
      return { ok: true };
    }

    const res = await cognitoAuthService.changePassword(oldPassword, newPassword);
    if (res.errorCode) {
      return { ok: false, errorCode: res.errorCode, errorMessage: res.errorMessage };
    }
    return { ok: true };
  },

  async updateUserProfile(
    user: User,
    updates: Partial<Pick<User, 'fullName' | 'preferences'>>
  ): Promise<{ user?: User; errorCode?: AuthErrorCode; errorMessage?: string }> {
    if (user.authMode === 'demo') {
      const users = loadDemoUsers();
      const idx = users.findIndex((u) => u.id === user.id);
      if (idx !== -1) {
        users[idx] = {
          ...users[idx],
          ...(updates.fullName ? { fullName: updates.fullName } : {}),
          ...(updates.preferences ? { preferences: updates.preferences } : {}),
        };
        saveDemoUsers(users);
      }
      const nextUser: User = {
        ...user,
        ...(updates.fullName ? { fullName: updates.fullName } : {}),
        ...(updates.preferences ? { preferences: updates.preferences } : {}),
      };
      const currentDemo = getStoredDemoSession();
      if (currentDemo) {
        persistDemoSession({ ...currentDemo, user: nextUser });
      }
      return { user: nextUser };
    }

    const res = await cognitoAuthService.updateProfile(user, updates);
    if (res.errorCode || !res.data) {
      return { errorCode: res.errorCode, errorMessage: res.errorMessage };
    }
    return { user: res.data.user };
  },

  async logout(): Promise<void> {
    await cognitoAuthService.signOut();
    localStorage.removeItem(DEMO_SESSION_LOCAL_KEY);
    sessionStorage.removeItem(DEMO_SESSION_TEMP_KEY);
  },
};

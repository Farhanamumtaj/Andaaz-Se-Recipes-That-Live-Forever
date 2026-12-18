import {
  CognitoAuth,
  CognitoAuthError,
  createCognitoAuth,
  decodeJWT,
  inMemoryStorageAdapter,
  localStorageAdapter,
} from 'amazon-cognito-identity-js';
import { awsConfig } from '../config/awsConfig';
import { AuthSession, LanguageCode, User } from '../types/recipe';

const PREFERENCES_STORAGE_PREFIX = 'andaaz_se_user_prefs_v1_';
const REMEMBER_ME_FLAG_KEY = 'andaaz_se_cognito_remember_v1';

export type CognitoMappedErrorCode =
  | 'INVALID_CREDENTIALS'
  | 'EMAIL_EXISTS'
  | 'USER_NOT_CONFIRMED'
  | 'CODE_MISMATCH'
  | 'EXPIRED_CODE'
  | 'INVALID_PASSWORD'
  | 'ACCOUNT_NOT_FOUND'
  | 'TOO_MANY_REQUESTS'
  | 'NETWORK_ERROR'
  | 'PASSWORD_RESET_REQUIRED'
  | 'UNKNOWN_ERROR';

export interface CognitoResult<T> {
  data?: T;
  errorCode?: CognitoMappedErrorCode;
  errorMessage?: string;
}

function readRememberFlag(): boolean {
  if (typeof localStorage === 'undefined') return true;
  return localStorage.getItem(REMEMBER_ME_FLAG_KEY) !== 'false';
}

function getClient(rememberMe?: boolean): CognitoAuth {
  const usePersistent =
    rememberMe !== undefined ? rememberMe : readRememberFlag();
  const hasLocalStorage = typeof localStorage !== 'undefined';

  return createCognitoAuth({
    region: awsConfig.region,
    userPoolId: awsConfig.cognitoUserPoolId,
    clientId: awsConfig.cognitoAppClientId,
    tokenStorage:
      usePersistent && hasLocalStorage ? localStorageAdapter : inMemoryStorageAdapter,
    tokenRefreshThreshold: 60,
  });
}

// Keep reference to active client & re-attach registered listeners when storage adapter changes
type AuthEventSubscriber = {
  onSignedOut: () => void;
  onTokenRefreshed?: () => void;
};

const subscribers = new Set<AuthEventSubscriber>();
let activeClientUnsubscribe: (() => void) | null = null;

function bindClientListeners(client: CognitoAuth): void {
  if (activeClientUnsubscribe) {
    activeClientUnsubscribe();
    activeClientUnsubscribe = null;
  }
  activeClientUnsubscribe = client.listen((payload) => {
    if (payload.event === 'signedOut' || payload.event === 'tokenRefresh_failure') {
      subscribers.forEach((sub) => sub.onSignedOut());
    } else if (payload.event === 'tokenRefresh') {
      subscribers.forEach((sub) => sub.onTokenRefreshed?.());
    }
  });
}

let activeClient: CognitoAuth = getClient();
bindClientListeners(activeClient);

function setActiveClient(rememberMe: boolean): CognitoAuth {
  activeClient = getClient(rememberMe);
  bindClientListeners(activeClient);
  return activeClient;
}

function isTokenExpiringSoon(jwtToken: string, bufferSeconds = 15): boolean {
  try {
    const decoded = decodeJWT(jwtToken);
    const exp = decoded.payload?.exp;
    if (typeof exp !== 'number') return false;
    return exp * 1000 <= Date.now() + bufferSeconds * 1000;
  } catch {
    return true;
  }
}

function loadUserPreferences(
  userId: string,
  fallbackLang: LanguageCode = 'en'
): User['preferences'] {
  try {
    const raw =
      typeof localStorage !== 'undefined'
        ? localStorage.getItem(`${PREFERENCES_STORAGE_PREFIX}${userId}`)
        : null;
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<User['preferences']>;
      return {
        interfaceLanguage: parsed.interfaceLanguage || fallbackLang,
        spokenLanguage: parsed.spokenLanguage || fallbackLang,
        recipeLanguage: parsed.recipeLanguage || fallbackLang,
      };
    }
  } catch {
    // ignore preference parse errors
  }
  return {
    interfaceLanguage: fallbackLang,
    spokenLanguage: fallbackLang,
    recipeLanguage: fallbackLang,
  };
}

export function saveUserPreferences(
  userId: string,
  preferences: User['preferences']
): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(
        `${PREFERENCES_STORAGE_PREFIX}${userId}`,
        JSON.stringify(preferences)
      );
    }
  } catch {
    // ignore storage quota errors
  }
}

function mapCognitoError(err: unknown): {
  errorCode: CognitoMappedErrorCode;
  errorMessage: string;
} {
  if (err instanceof CognitoAuthError || (err && typeof err === 'object' && 'name' in err)) {
    const name = String((err as { name?: string }).name || '');
    const message = String((err as { message?: string }).message || 'Authentication failed');

    switch (name) {
      case 'NotAuthorizedException':
        return { errorCode: 'INVALID_CREDENTIALS', errorMessage: message };
      case 'UserNotFoundException':
        return { errorCode: 'ACCOUNT_NOT_FOUND', errorMessage: message };
      case 'UsernameExistsException':
        return { errorCode: 'EMAIL_EXISTS', errorMessage: message };
      case 'UserNotConfirmedException':
        return { errorCode: 'USER_NOT_CONFIRMED', errorMessage: message };
      case 'CodeMismatchException':
        return { errorCode: 'CODE_MISMATCH', errorMessage: message };
      case 'ExpiredCodeException':
        return { errorCode: 'EXPIRED_CODE', errorMessage: message };
      case 'InvalidPasswordException':
        return { errorCode: 'INVALID_PASSWORD', errorMessage: message };
      case 'PasswordResetRequiredException':
        return { errorCode: 'PASSWORD_RESET_REQUIRED', errorMessage: message };
      case 'TooManyRequestsException':
      case 'LimitExceededException':
      case 'TooManyFailedAttemptsException':
        return { errorCode: 'TOO_MANY_REQUESTS', errorMessage: message };
      case 'NetworkError':
      case 'RequestTimeoutError':
        return { errorCode: 'NETWORK_ERROR', errorMessage: message };
      default:
        return { errorCode: 'UNKNOWN_ERROR', errorMessage: message };
    }
  }
  return {
    errorCode: 'UNKNOWN_ERROR',
    errorMessage: err instanceof Error ? err.message : 'Unexpected authentication error.',
  };
}

async function buildSessionFromClient(
  client: CognitoAuth,
  rememberMe: boolean,
  fallbackLang: LanguageCode = 'en',
  forceRefresh = false
): Promise<AuthSession | null> {
  const authSession = await client.fetchAuthSession(
    forceRefresh ? { forceRefresh: true } : undefined
  );
  const tokens = authSession.tokens;
  if (!tokens?.accessToken) {
    return null;
  }

  const idTokenStr = tokens.idToken?.toString();
  const accessTokenStr = tokens.accessToken.toString();
  const primaryToken = idTokenStr || accessTokenStr;
  if (isTokenExpiringSoon(primaryToken, 0)) {
    return null;
  }

  const jwtPayload = idTokenStr
    ? decodeJWT(idTokenStr).payload
    : tokens.accessToken.payload;

  let attributes: Record<string, string | undefined> = {};
  try {
    attributes = await client.fetchUserAttributes();
  } catch {
    // Fallback to ID token claims if attribute fetch fails
  }

  const sub = String(authSession.userSub || jwtPayload.sub || '');
  if (!sub) {
    return null;
  }
  const email = String(attributes.email || jwtPayload.email || '');
  const fullName = String(
    attributes.name || jwtPayload.name || email.split('@')[0] || 'Family Cook'
  );
  const emailVerified =
    attributes.email_verified === 'true' || jwtPayload.email_verified === true;
  const expSeconds = typeof jwtPayload.exp === 'number' ? jwtPayload.exp : undefined;
  const expiresAt = expSeconds
    ? new Date(expSeconds * 1000).toISOString()
    : new Date(Date.now() + 60 * 60 * 1000).toISOString();

  return {
    token: primaryToken,
    idToken: idTokenStr,
    accessToken: accessTokenStr,
    authMode: 'cognito',
    rememberMe,
    expiresAt,
    user: {
      id: sub,
      fullName,
      email,
      emailVerified,
      authMode: 'cognito',
      createdAt: new Date().toISOString(),
      preferences: loadUserPreferences(sub, fallbackLang),
    },
  };
}

export const cognitoAuthService = {
  async restoreSession(fallbackLang: LanguageCode = 'en'): Promise<AuthSession | null> {
    try {
      const rememberMe = readRememberFlag();
      let session = await buildSessionFromClient(activeClient, rememberMe, fallbackLang, false);
      if (!session) {
        session = await buildSessionFromClient(activeClient, rememberMe, fallbackLang, true);
      }
      return session;
    } catch {
      return null;
    }
  },

  async refreshToken(forceRefresh = true): Promise<AuthSession | null> {
    try {
      const rememberMe = readRememberFlag();
      return await buildSessionFromClient(activeClient, rememberMe, 'en', forceRefresh);
    } catch {
      return null;
    }
  },

  async getValidToken(): Promise<string | null> {
    try {
      const session = await activeClient.fetchAuthSession();
      const candidate =
        session.tokens?.idToken?.toString() || session.tokens?.accessToken?.toString() || null;
      if (candidate && !isTokenExpiringSoon(candidate, 15)) {
        return candidate;
      }
      const refreshed = await activeClient.fetchAuthSession({ forceRefresh: true });
      const nextToken =
        refreshed.tokens?.idToken?.toString() || refreshed.tokens?.accessToken?.toString() || null;
      if (nextToken && !isTokenExpiringSoon(nextToken, 0)) {
        return nextToken;
      }
      return null;
    } catch {
      return null;
    }
  },

  subscribeToAuthEvents(onSignedOut: () => void, onTokenRefreshed?: () => void): () => void {
    const entry: AuthEventSubscriber = { onSignedOut, onTokenRefreshed };
    subscribers.add(entry);
    return () => {
      subscribers.delete(entry);
    };
  },

  async signUp(
    fullName: string,
    email: string,
    password: string
  ): Promise<
    CognitoResult<{
      isSignUpComplete: boolean;
      needsVerification: boolean;
      destination?: string;
    }>
  > {
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const output = await activeClient.signUp({
        username: normalizedEmail,
        password,
        options: {
          userAttributes: {
            email: normalizedEmail,
            name: fullName.trim(),
          },
          autoSignIn: false,
        },
      });

      const needsVerification = output.nextStep.signUpStep === 'CONFIRM_SIGN_UP';
      const destination =
        output.nextStep.signUpStep === 'CONFIRM_SIGN_UP'
          ? output.nextStep.codeDeliveryDetails?.destination
          : undefined;

      return {
        data: {
          isSignUpComplete: output.isSignUpComplete,
          needsVerification,
          destination,
        },
      };
    } catch (err) {
      return mapCognitoError(err);
    }
  },

  async confirmSignUp(
    email: string,
    confirmationCode: string
  ): Promise<CognitoResult<{ confirmed: boolean }>> {
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const out = await activeClient.confirmSignUp({
        username: normalizedEmail,
        confirmationCode: confirmationCode.trim(),
      });
      return { data: { confirmed: out.isSignUpComplete || out.nextStep.signUpStep === 'DONE' } };
    } catch (err) {
      return mapCognitoError(err);
    }
  },

  async resendSignUpCode(email: string): Promise<CognitoResult<{ destination?: string }>> {
    try {
      const details = await activeClient.resendSignUpCode({
        username: email.trim().toLowerCase(),
      });
      return { data: { destination: details.destination } };
    } catch (err) {
      return mapCognitoError(err);
    }
  },

  async signIn(
    email: string,
    password: string,
    rememberMe: boolean,
    interfaceLanguage: LanguageCode
  ): Promise<CognitoResult<{ session?: AuthSession; needsVerification?: boolean }>> {
    try {
      localStorage.setItem(REMEMBER_ME_FLAG_KEY, rememberMe ? 'true' : 'false');
      setActiveClient(rememberMe);

      // Clear any stale existing session cleanly before a fresh sign-in
      try {
        await activeClient.signOut();
      } catch {
        // ignore if no user signed in
      }

      const normalizedEmail = email.trim().toLowerCase();
      const signInOut = await activeClient.signIn({
        username: normalizedEmail,
        password,
        options: { authFlowType: 'USER_SRP_AUTH' },
      });

      if (!signInOut.isSignedIn) {
        if (signInOut.nextStep.signInStep === 'CONFIRM_SIGN_UP') {
          return {
            errorCode: 'USER_NOT_CONFIRMED',
            data: { needsVerification: true },
          };
        }
        if (signInOut.nextStep.signInStep === 'RESET_PASSWORD') {
          return {
            errorCode: 'PASSWORD_RESET_REQUIRED',
            errorMessage: 'Password reset required before signing in.',
          };
        }
        return {
          errorCode: 'UNKNOWN_ERROR',
          errorMessage: `Additional sign-in step required: ${signInOut.nextStep.signInStep}`,
        };
      }

      const session = await buildSessionFromClient(
        activeClient,
        rememberMe,
        interfaceLanguage
      );
      if (!session) {
        return { errorCode: 'UNKNOWN_ERROR', errorMessage: 'Session tokens unavailable.' };
      }

      saveUserPreferences(session.user.id, {
        ...session.user.preferences,
        interfaceLanguage,
      });
      session.user.preferences.interfaceLanguage = interfaceLanguage;

      return { data: { session } };
    } catch (err) {
      return mapCognitoError(err);
    }
  },

  async forgotPassword(email: string): Promise<CognitoResult<{ destination?: string }>> {
    try {
      const out = await activeClient.resetPassword({
        username: email.trim().toLowerCase(),
      });
      return {
        data: {
          destination: out.nextStep.codeDeliveryDetails?.destination,
        },
      };
    } catch (err) {
      return mapCognitoError(err);
    }
  },

  async confirmForgotPassword(
    email: string,
    confirmationCode: string,
    newPassword: string
  ): Promise<CognitoResult<{ reset: boolean }>> {
    try {
      await activeClient.confirmResetPassword({
        username: email.trim().toLowerCase(),
        confirmationCode: confirmationCode.trim(),
        newPassword,
      });
      return { data: { reset: true } };
    } catch (err) {
      return mapCognitoError(err);
    }
  },

  async changePassword(
    oldPassword: string,
    newPassword: string
  ): Promise<CognitoResult<{ changed: boolean }>> {
    try {
      await activeClient.updatePassword({ oldPassword, newPassword });
      return { data: { changed: true } };
    } catch (err) {
      return mapCognitoError(err);
    }
  },

  async updateProfile(
    user: User,
    updates: Partial<Pick<User, 'fullName' | 'preferences'>>
  ): Promise<CognitoResult<{ user: User }>> {
    try {
      if (updates.fullName && updates.fullName !== user.fullName) {
        await activeClient.updateUserAttributes({
          userAttributes: { name: updates.fullName.trim() },
        });
      }
      const nextPrefs = updates.preferences || user.preferences;
      saveUserPreferences(user.id, nextPrefs);
      return {
        data: {
          user: {
            ...user,
            fullName: updates.fullName ? updates.fullName.trim() : user.fullName,
            preferences: nextPrefs,
          },
        },
      };
    } catch (err) {
      return mapCognitoError(err);
    }
  },

  async signOut(): Promise<void> {
    try {
      await activeClient.signOut();
    } catch {
      // ensure local remember flag is cleared even if remote revocation fails
    }
  },
};

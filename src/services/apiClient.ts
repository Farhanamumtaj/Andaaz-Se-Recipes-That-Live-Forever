import { awsConfig, isValidApiGatewayUrl } from '../config/awsConfig';
import { authService } from './authService';

/**
 * Authenticated HTTP client for Amazon API Gateway HTTP API.
 * - Reads its base URL exclusively from awsConfig.apiGatewayUrl.
 * - Refuses to make requests and throws AwsNotConfiguredError if the URL is missing or invalid.
 * - Attaches Cognito JWT Bearer tokens automatically, forces a single token refresh on HTTP 401,
 *   and triggers auth-expiry listeners if recovery fails.
 * - Enforces request timeouts and AbortSignal cancellation.
 * - Never logs tokens or sensitive credentials.
 */

export class AwsNotConfiguredError extends Error {
  readonly isConfigError = true;

  constructor(configuredUrl?: string) {
    super(
      configuredUrl
        ? `Invalid AWS API Gateway URL configuration (${configuredUrl}). Expected a valid HTTPS API Gateway endpoint.`
        : 'AWS API Gateway URL is missing. Configure a valid HTTPS endpoint in awsConfig.apiGatewayUrl / VITE_API_GATEWAY_URL.'
    );
    this.name = 'AwsNotConfiguredError';
  }
}

export class AuthSessionExpiredError extends Error {
  readonly isAuthError = true;
  readonly status = 401;

  constructor(message = 'Your authentication session expired. Please sign in again.') {
    super(message);
    this.name = 'AuthSessionExpiredError';
  }
}

export class ApiRequestError extends Error {
  readonly status?: number;
  readonly code?: string;
  readonly isNetworkError: boolean;
  readonly isTimeoutError: boolean;

  constructor(
    message: string,
    opts: {
      status?: number;
      code?: string;
      isNetworkError?: boolean;
      isTimeoutError?: boolean;
    } = {}
  ) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = opts.status;
    this.code = opts.code;
    this.isNetworkError = Boolean(opts.isNetworkError);
    this.isTimeoutError = Boolean(opts.isTimeoutError);
  }
}

const unauthorizedListeners = new Set<() => void>();

export function subscribeToUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

function notifyUnauthorized(): void {
  unauthorizedListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  });
}

export function getAwsApiBaseUrl(): string {
  return awsConfig.apiGatewayUrl.trim().replace(/\/+$/, '');
}

export function isAwsApiConfigured(): boolean {
  return isValidApiGatewayUrl(getAwsApiBaseUrl());
}

function buildNetworkErrorMessage(url: string, endpoint: string): string {
  let hostLabel = url;
  try {
    hostLabel = new URL(url).origin;
  } catch {
    // keep raw label if unparseable
  }
  const browserOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'this browser origin';

  return (
    `Could not reach AWS API Gateway (${hostLabel}${endpoint}) from ${browserOrigin}. ` +
    `Check your internet connection and verify API Gateway CORS allows ${browserOrigin}.`
  );
}

export interface AwsRequestOptions extends RequestInit {
  timeoutMs?: number;
}

export async function awsApiRequest<T>(
  endpoint: string,
  options: AwsRequestOptions = {}
): Promise<T> {
  const baseUrl = getAwsApiBaseUrl();
  if (!isValidApiGatewayUrl(baseUrl)) {
    throw new AwsNotConfiguredError(baseUrl);
  }

  let token = await authService.getValidCognitoToken();
  if (!token) {
    const refreshed = await authService.refreshCognitoSession(true);
    token = refreshed?.idToken || refreshed?.accessToken || refreshed?.token || null;
  }
  if (!token) {
    notifyUnauthorized();
    throw new AuthSessionExpiredError();
  }

  const normalizedPath = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `${baseUrl}${normalizedPath}`;
  const { timeoutMs = 30000, signal: externalSignal, ...fetchOptions } = options;

  const execute = async (bearerToken: string): Promise<Response> => {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(fetchOptions.headers as Record<string, string> | undefined),
      Authorization: `Bearer ${bearerToken}`,
    };

    const controller = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => controller.abort();
    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort();
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const timeoutId = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);

    try {
      return await fetch(url, {
        ...fetchOptions,
        headers,
        signal: controller.signal,
      });
    } catch (err) {
      if (timedOut) {
        throw new ApiRequestError(
          `Request to ${normalizedPath} timed out. Please check your connection and retry.`,
          { isTimeoutError: true, isNetworkError: true }
        );
      }
      if (externalSignal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        throw new Error('Cancelled');
      }
      if (err instanceof TypeError) {
        throw new ApiRequestError(buildNetworkErrorMessage(url, normalizedPath), {
          isNetworkError: true,
        });
      }
      throw err;
    } finally {
      clearTimeout(timeoutId);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    }
  };

  let response = await execute(token);

  // Force refresh Cognito session once on 401 and retry
  if (response.status === 401) {
    const refreshed = await authService.refreshCognitoSession(true);
    const nextToken = refreshed?.idToken || refreshed?.accessToken || refreshed?.token;
    if (nextToken) {
      token = nextToken;
      response = await execute(token);
    }
  }

  if (response.status === 401) {
    notifyUnauthorized();
    throw new AuthSessionExpiredError();
  }

  if (!response.ok) {
    let message = `Request failed (${response.status})`;
    let code: string | undefined;
    try {
      const errorBody = (await response.json()) as { message?: string; error?: string };
      message = errorBody.message || errorBody.error || message;
      code = errorBody.error;
    } catch {
      // ignore non-JSON error responses
    }
    throw new ApiRequestError(message, { status: response.status, code });
  }

  if (response.status === 204) {
    return {} as T;
  }

  const text = await response.text();
  if (!text) {
    return {} as T;
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiRequestError(`Invalid JSON response returned from ${normalizedPath}.`, {
      status: response.status,
    });
  }
}

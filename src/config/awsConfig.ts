/**
 * Public AWS configuration for the browser client.
 * Note: Cognito User Pool ID, App Client ID, and AWS Region are public client identifiers.
 * NEVER place AWS IAM access keys, secret keys, or Cognito client secrets in frontend code.
 */

export interface AwsFrontendConfig {
  region: string;
  cognitoUserPoolId: string;
  cognitoAppClientId: string;
  apiGatewayUrl: string;
  enableDemoMode: boolean;
}

const DEFAULT_REGION = 'ap-south-1';
const DEFAULT_USER_POOL_ID = 'ap-south-1_L4lK0yKMR';
const DEFAULT_APP_CLIENT_ID = '7nkd616osfs3iksrrct2jm3f7a';
const DEPLOYED_API_GATEWAY_URL = 'https://22p51d41fk.execute-api.ap-south-1.amazonaws.com';

export function isValidApiGatewayUrl(raw?: string): boolean {
  const value = (raw || '').trim();
  if (!value) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol === 'http:' && host !== 'localhost' && host !== '127.0.0.1') {
    return false;
  }

  if (
    !host ||
    host === 'placeholder.invalid' ||
    host.endsWith('.invalid') ||
    host === 'example.com' ||
    host.endsWith('.example') ||
    host.includes('placeholder') ||
    value.includes('<') ||
    value.includes('>')
  ) {
    return false;
  }

  return true;
}

function getEnvVar(key: string): string | undefined {
  const metaEnv = (import.meta as { env?: Record<string, string | undefined> } | undefined)?.env;
  if (metaEnv && typeof metaEnv[key] === 'string') {
    return metaEnv[key];
  }
  return undefined;
}

function resolveApiGatewayUrl(): string {
  const envUrl = getEnvVar('VITE_API_GATEWAY_URL')?.trim();
  if (envUrl && isValidApiGatewayUrl(envUrl)) {
    return envUrl.replace(/\/+$/, '');
  }
  return DEPLOYED_API_GATEWAY_URL;
}

export const awsConfig: AwsFrontendConfig = {
  region: getEnvVar('VITE_AWS_REGION')?.trim() || DEFAULT_REGION,
  cognitoUserPoolId: getEnvVar('VITE_COGNITO_USER_POOL_ID')?.trim() || DEFAULT_USER_POOL_ID,
  cognitoAppClientId: getEnvVar('VITE_COGNITO_APP_CLIENT_ID')?.trim() || DEFAULT_APP_CLIENT_ID,
  apiGatewayUrl: resolveApiGatewayUrl(),
  enableDemoMode: getEnvVar('VITE_ENABLE_DEMO_MODE') === 'true',
};

export function isCognitoConfigured(): boolean {
  return Boolean(
    awsConfig.region && awsConfig.cognitoUserPoolId && awsConfig.cognitoAppClientId
  );
}

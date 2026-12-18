import {
  AskDadiQaItem,
  AwsSessionRecord,
  LanguageCode,
  PresignedUploadResponse,
  Recipe,
  SessionStatusResponse,
  VideoDraftInput,
} from '../types/recipe';
import { normalizeVideoContentType } from '../utils/videoValidation';
import { awsApiRequest } from './apiClient';

/**
 * Frontend API client for Andaaz Se AWS Backend:
 * API Gateway HTTP API -> AndaazSeSessionApi Lambda -> S3 / DynamoDB / Step Functions / Translate / Bedrock
 */

export class S3UploadError extends Error {
  readonly status?: number;
  readonly isExpiredUrl: boolean;
  readonly isNetworkError: boolean;
  readonly isAborted: boolean;

  constructor(
    message: string,
    opts: {
      status?: number;
      isExpiredUrl?: boolean;
      isNetworkError?: boolean;
      isAborted?: boolean;
    } = {}
  ) {
    super(message);
    this.name = 'S3UploadError';
    this.status = opts.status;
    this.isExpiredUrl = Boolean(opts.isExpiredUrl);
    this.isNetworkError = Boolean(opts.isNetworkError);
    this.isAborted = Boolean(opts.isAborted);
  }
}

function resolveUploadContentType(file: Pick<File, 'type' | 'name'>): string {
  return normalizeVideoContentType(file.type, file.name) || 'video/mp4';
}

export const awsRecipeService = {
  async createSession(
    draft: VideoDraftInput,
    file: File,
    signal?: AbortSignal
  ): Promise<AwsSessionRecord> {
    const contentType = resolveUploadContentType(file);
    const res = await awsApiRequest<{ session: AwsSessionRecord }>('/sessions', {
      method: 'POST',
      signal,
      body: JSON.stringify({
        title: draft.title.trim(),
        cookName: draft.cookName.trim(),
        outputLanguage: draft.outputLanguage,
        fileName: file.name,
        contentType,
        fileSizeBytes: file.size,
        durationSeconds: draft.durationSeconds || 0,
      }),
    });
    return res.session;
  },

  async listSessions(signal?: AbortSignal): Promise<{
    sessions: AwsSessionRecord[];
    recipes: Recipe[];
  }> {
    return awsApiRequest<{ sessions: AwsSessionRecord[]; recipes: Recipe[] }>('/sessions', {
      method: 'GET',
      signal,
    });
  },

  async getSession(
    sessionId: string,
    signal?: AbortSignal
  ): Promise<{ session: AwsSessionRecord; recipe?: Recipe | null }> {
    return awsApiRequest<{ session: AwsSessionRecord; recipe?: Recipe | null }>(
      `/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'GET', signal }
    );
  },

  async getUploadUrl(
    sessionId: string,
    file: File,
    signal?: AbortSignal
  ): Promise<PresignedUploadResponse> {
    const contentType = resolveUploadContentType(file);
    return awsApiRequest<PresignedUploadResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/upload-url`,
      {
        method: 'POST',
        signal,
        body: JSON.stringify({
          fileName: file.name,
          contentType,
          fileSizeBytes: file.size,
        }),
      }
    );
  },

  /**
   * Direct browser upload to presigned S3 PUT URL.
   * CRITICAL: Never attach Cognito Authorization headers to presigned S3 requests.
   */
  uploadFileToS3(
    uploadUrl: string,
    file: File,
    contentType: string,
    onProgress: (percent: number) => void,
    options: { signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<void> {
    const { signal, timeoutMs = 10 * 60 * 1000 } = options;

    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new S3UploadError('Cancelled', { isAborted: true }));
        return;
      }

      const xhr = new XMLHttpRequest();
      xhr.open('PUT', uploadUrl, true);
      xhr.timeout = timeoutMs;
      xhr.setRequestHeader('Content-Type', contentType);

      let settled = false;
      const cleanup = () => {
        signal?.removeEventListener('abort', handleAbort);
      };

      const handleAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        try {
          xhr.abort();
        } catch {
          // ignore abort failure
        }
        reject(new S3UploadError('Cancelled', { isAborted: true }));
      };

      signal?.addEventListener('abort', handleAbort, { once: true });

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          const pct = Math.min(100, Math.round((ev.loaded / ev.total) * 100));
          onProgress(pct);
        }
      };

      xhr.onload = () => {
        if (settled) return;
        settled = true;
        cleanup();

        if (xhr.status >= 200 && xhr.status < 300) {
          onProgress(100);
          resolve();
          return;
        }

        const bodyText = xhr.responseText || '';
        const isExpiredUrl =
          xhr.status === 403 &&
          (/Request has expired|ExpiredToken|AccessDenied|SignatureDoesNotMatch/i.test(bodyText) ||
            !bodyText);

        reject(
          new S3UploadError(
            isExpiredUrl
              ? `Presigned S3 upload URL expired (${xhr.status}). Requesting a fresh upload URL.`
              : `Direct S3 upload failed (${xhr.status}). Verify S3 bucket CORS allows PUT from this origin.`,
            {
              status: xhr.status,
              isExpiredUrl,
            }
          )
        );
      };

      xhr.onerror = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(
          new S3UploadError(
            'Network error during direct upload to S3. Check internet connection and S3 CORS settings.',
            { isNetworkError: true }
          )
        );
      };

      xhr.ontimeout = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(
          new S3UploadError('Video upload timed out. Please retry.', {
            isNetworkError: true,
          })
        );
      };

      xhr.send(file);
    });
  },

  async completeUpload(
    sessionId: string,
    durationSeconds?: number,
    signal?: AbortSignal
  ): Promise<{
    sessionId: string;
    status: string;
    stage: string;
    executionArn?: string;
  }> {
    return awsApiRequest(
      `/sessions/${encodeURIComponent(sessionId)}/complete-upload`,
      {
        method: 'POST',
        signal,
        body: JSON.stringify({
          durationSeconds: durationSeconds || 0,
        }),
      }
    );
  },

  async getStatus(sessionId: string, signal?: AbortSignal): Promise<SessionStatusResponse> {
    return awsApiRequest<SessionStatusResponse>(
      `/sessions/${encodeURIComponent(sessionId)}/status`,
      { method: 'GET', signal }
    );
  },

  async getRecipe(sessionId: string, signal?: AbortSignal): Promise<Recipe> {
    const res = await awsApiRequest<{ recipe: Recipe }>(
      `/sessions/${encodeURIComponent(sessionId)}/recipe`,
      { method: 'GET', signal }
    );
    return res.recipe;
  },

  async translateRecipe(
    sessionId: string,
    targetLanguage: LanguageCode
  ): Promise<Recipe> {
    const res = await awsApiRequest<{ recipe: Recipe }>(
      `/sessions/${encodeURIComponent(sessionId)}/translate`,
      {
        method: 'POST',
        body: JSON.stringify({ targetLanguage }),
      }
    );
    return res.recipe;
  },

  async submitClarification(
    sessionId: string,
    clarificationId: string,
    answer: string
  ): Promise<Recipe> {
    const res = await awsApiRequest<{ recipe: Recipe }>(
      `/sessions/${encodeURIComponent(sessionId)}/questions`,
      {
        method: 'POST',
        body: JSON.stringify({ clarificationId, answer }),
      }
    );
    return res.recipe;
  },

  async askDadiQuestion(
    sessionId: string,
    question: string
  ): Promise<{ qa: AskDadiQaItem; recipe: Recipe }> {
    return awsApiRequest<{ qa: AskDadiQaItem; recipe: Recipe }>(
      `/sessions/${encodeURIComponent(sessionId)}/questions`,
      {
        method: 'POST',
        body: JSON.stringify({ question }),
      }
    );
  },

  async updateRecipe(sessionId: string, recipe: Recipe): Promise<Recipe> {
    const res = await awsApiRequest<{ recipe: Recipe }>(
      `/sessions/${encodeURIComponent(sessionId)}/recipe`,
      {
        method: 'PATCH',
        body: JSON.stringify({ recipe }),
      }
    );
    return res.recipe;
  },

  async deleteSession(sessionId: string): Promise<void> {
    await awsApiRequest(`/sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    });
  },
};

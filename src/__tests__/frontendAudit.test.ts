import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { awsConfig, isValidApiGatewayUrl } from '../config/awsConfig';
import { dictionaries } from '../i18n';
import {
  PipelineTerminalFailureError,
  pollExistingSession,
  runRecipePipeline,
} from '../services/aiPipelineService';
import {
  AuthSessionExpiredError,
  AwsNotConfiguredError,
  awsApiRequest,
  subscribeToUnauthorized,
} from '../services/apiClient';
import { authService } from '../services/authService';
import { awsRecipeService } from '../services/awsRecipeService';
import { AwsPipelineCheckpoint, sessionCheckpoint } from '../services/sessionCheckpoint';
import { Recipe, VideoDraftInput } from '../types/recipe';
import {
  MAX_VIDEO_BYTES,
  MAX_VIDEO_DURATION_SECONDS,
  VideoValidationError,
  normalizeVideoContentType,
  validateVideoFile,
} from '../utils/videoValidation';

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
}

function makeFakeVideoFile(options: {
  name: string;
  type: string;
  sizeBytes?: number;
  header?: Uint8Array;
}): File {
  const header =
    options.header ||
    new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32]); // ISO BMFF ftyp
  const size = options.sizeBytes ?? header.length;

  return {
    name: options.name,
    type: options.type,
    size,
    lastModified: Date.now(),
    webkitRelativePath: '',
    arrayBuffer: async () => header.buffer.slice(header.byteOffset, header.byteOffset + header.byteLength),
    bytes: async () => header,
    slice: (_start?: number, end?: number) =>
      new Blob(
        [header.buffer.slice(header.byteOffset, header.byteOffset + (end ?? header.length)) as ArrayBuffer],
        { type: options.type }
      ),
    stream: () => new ReadableStream(),
    text: async () => '',
  } as unknown as File;
}

function makeSampleAwsRecipe(overrides: Partial<Recipe> = {}): Recipe {
  return {
    id: 'sess-123',
    sessionId: 'sess-123',
    title: {
      en: 'Amma Tomato Rasam',
      ta: 'அம்மா தக்காளி ரசம்',
      hi: 'अम्मा टमाटर रसम',
    },
    cookName: 'Lakshmi Paati',
    category: 'soups',
    spokenLanguage: 'ta',
    defaultRecipeLanguage: 'ta',
    storyNote: {
      en: 'Simmered gently until frothy.',
      ta: 'நுரை வரும் வரை மெதுவாக கொதிக்கவிடவும்.',
      hi: 'झाग आने तक धीमी आंच पर उबालें।',
    },
    prepTimeMinutes: 10,
    cookTimeMinutes: 15,
    servings: 4,
    durationSeconds: 95,
    videoUrl: 'https://s3.ap-south-1.amazonaws.com/bucket/video.mp4?X-Amz-Signature=abc',
    videoFileName: 'rasam.mp4',
    imageUrl: 'https://s3.ap-south-1.amazonaws.com/bucket/frame.jpg',
    ingredients: [
      {
        id: 'ing-1',
        name: { en: 'Ripe Tomatoes', ta: 'பழுத்த தக்காளி', hi: 'पके टमाटर' },
        quantity: { en: '2 medium', ta: '2 நடுத்தர', hi: '2 मध्यम' },
        quantityStatus: 'known',
        evidenceTimestamp: '00:12',
      },
      {
        id: 'ing-2',
        name: { en: 'Hing (Asafoetida)', ta: 'பெருங்காயம்', hi: 'हींग' },
        quantity: {
          en: 'A pinch added by eye',
          ta: 'கை அளவாக ஒரு சிட்டிகை',
          hi: 'अंदाज़ से एक चुटकी',
        },
        quantityStatus: 'unknown',
        evidenceTimestamp: '01:05',
      },
    ],
    events: [
      {
        id: 'evt-1',
        timestamp: '00:12',
        originalSpeech: 'ரெண்டு தக்காளி நசுக்கி போடு',
        spokenLanguage: 'ta',
        translations: {
          en: 'Crush and add two tomatoes',
          ta: 'இரண்டு தக்காளியை நசுக்கி சேர்க்கவும்',
          hi: 'दो टमाटर मसलकर डालें',
        },
        visualObservation: {
          en: 'Cook crushes tomatoes into tamarind water',
          ta: 'புளி தண்ணீரில் தக்காளியை நசுக்குகிறார்',
          hi: 'इमली के पानी में टमाटर मसला जा रहा है',
        },
        ingredient: { en: 'Tomatoes', ta: 'தக்காளி', hi: 'टमाटर' },
        cookingAction: { en: 'Crushing', ta: 'நசுக்குதல்', hi: 'मसलना' },
        evidence: { en: 'Audio + frame', ta: 'ஒலி + காட்சி', hi: 'आवाज़ + दृश्य' },
        quantityStatus: 'known',
      },
    ],
    steps: [
      {
        id: 'step-1',
        stepNumber: 1,
        instruction: {
          en: 'Crush ripe tomatoes into tamarind extract.',
          ta: 'பழுத்த தக்காளியை புளி கரைசலில் நசுக்கவும்.',
          hi: 'पके टमाटर को इमली के पानी में मसलें।',
        },
        visualCue: {
          en: 'Stop boiling when frothy bubbles rise at the edges.',
          ta: 'ஓரங்களில் நுரை எழும்பும் போது அடுப்பை அணைக்கவும்.',
          hi: 'किनारों पर झाग उठने पर आंच बंद करें।',
        },
        evidenceTimestamp: '00:12',
        quantityConfidence: 'known',
      },
    ],
    clarifications: [
      {
        id: 'clar-1',
        ingredientId: 'ing-2',
        stepId: 'step-1',
        aiObservation: {
          en: 'Cook shook hing container directly into tempering.',
          ta: 'தாளிப்பில் நேரடியாக பெருங்காயம் சேர்க்கப்பட்டது.',
          hi: 'तड़के में सीधे हींग डाली गई।',
        },
        question: {
          en: 'Roughly how much hing was added?',
          ta: 'தோராயமாக எவ்வளவு பெருங்காயம் சேர்த்தீர்கள்?',
          hi: 'अंदाज़ से कितनी हींग डाली गई?',
        },
        status: 'pending',
      },
    ],
    qaHistory: [],
    isFavorite: false,
    isSample: false,
    analysisSource: 'multimodal_ai',
    createdAt: '2026-01-01T10:00:00.000Z',
    updatedAt: '2026-01-01T10:00:00.000Z',
    ownerId: 'cognito-user-1',
    ...overrides,
  };
}

describe('Andaaz Se Frontend Audit & AWS Pipeline Verification', () => {
  const originalFetch = globalThis.fetch;
  const originalXhr = (globalThis as { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest;
  const originalLocalStorage = (globalThis as { localStorage?: Storage }).localStorage;
  const originalSessionStorage = (globalThis as { sessionStorage?: Storage }).sessionStorage;
  const originalGetValidToken = authService.getValidCognitoToken;
  const originalRefreshSession = authService.refreshCognitoSession;
  const originalApiUrl = awsConfig.apiGatewayUrl;
  const originalEnableDemoMode = awsConfig.enableDemoMode;

  beforeEach(() => {
    const ls = createMemoryStorage();
    const ss = createMemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true });
    Object.defineProperty(globalThis, 'sessionStorage', { value: ss, configurable: true });
    awsConfig.apiGatewayUrl = 'https://22p51d41fk.execute-api.ap-south-1.amazonaws.com';
    awsConfig.enableDemoMode = false;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalXhr) {
      (globalThis as { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest = originalXhr;
    } else {
      delete (globalThis as { XMLHttpRequest?: typeof XMLHttpRequest }).XMLHttpRequest;
    }
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', {
        value: originalLocalStorage,
        configurable: true,
      });
    } else {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    }
    if (originalSessionStorage) {
      Object.defineProperty(globalThis, 'sessionStorage', {
        value: originalSessionStorage,
        configurable: true,
      });
    } else {
      delete (globalThis as { sessionStorage?: Storage }).sessionStorage;
    }
    authService.getValidCognitoToken = originalGetValidToken;
    authService.refreshCognitoSession = originalRefreshSession;
    awsConfig.apiGatewayUrl = originalApiUrl;
    awsConfig.enableDemoMode = originalEnableDemoMode;
  });

  it('1. Enforces real deployed AWS config and rejects placeholder/invalid endpoints before network calls', async () => {
    assert.equal(awsConfig.region, 'ap-south-1');
    assert.equal(awsConfig.cognitoUserPoolId, 'ap-south-1_L4lK0yKMR');
    assert.equal(awsConfig.cognitoAppClientId, '7nkd616osfs3iksrrct2jm3f7a');
    assert.equal(
      awsConfig.apiGatewayUrl,
      'https://22p51d41fk.execute-api.ap-south-1.amazonaws.com'
    );

    assert.equal(isValidApiGatewayUrl('https://placeholder.invalid'), false);
    assert.equal(
      isValidApiGatewayUrl('https://<api-id>.execute-api.ap-south-1.amazonaws.com'),
      false
    );
    assert.equal(isValidApiGatewayUrl('http://example.com'), false);
    assert.equal(isValidApiGatewayUrl(''), false);
    assert.equal(
      isValidApiGatewayUrl('https://22p51d41fk.execute-api.ap-south-1.amazonaws.com'),
      true
    );

    let fetchCalled = false;
    globalThis.fetch = (async () => {
      fetchCalled = true;
      return new Response('{}', { status: 200 });
    }) as typeof fetch;

    awsConfig.apiGatewayUrl = 'https://placeholder.invalid';
    await assert.rejects(() => awsApiRequest('/sessions'), AwsNotConfiguredError);
    assert.equal(fetchCalled, false);
  });

  it('2. Validates MP4/MOV/WebM format, magic bytes, file size, empty file, and 2-hour duration limit', async () => {
    assert.equal(normalizeVideoContentType('video/webm;codecs=vp8,opus', 'cam.webm'), 'video/webm');
    assert.equal(normalizeVideoContentType('', 'clip.MOV'), 'video/quicktime');
    assert.equal(normalizeVideoContentType('video/mp4', 'clip.mp4'), 'video/mp4');

    const validMp4 = makeFakeVideoFile({
      name: 'halwa.mp4',
      type: 'video/mp4',
      sizeBytes: 1024 * 1024,
    });
    const mp4Res = await validateVideoFile(validMp4, { knownDurationSeconds: 120 });
    assert.equal(mp4Res.contentType, 'video/mp4');
    assert.equal(mp4Res.durationSeconds, 120);

    const webmBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
    const validWebm = makeFakeVideoFile({
      name: 'recording.webm',
      type: 'video/webm;codecs=vp9,opus',
      header: webmBytes,
      sizeBytes: 2048,
    });
    const webmRes = await validateVideoFile(validWebm, { knownDurationSeconds: 45 });
    assert.equal(webmRes.contentType, 'video/webm');

    await assert.rejects(
      () =>
        validateVideoFile(
          makeFakeVideoFile({ name: 'notes.txt', type: 'text/plain', sizeBytes: 100 })
        ),
      (err: unknown) => err instanceof VideoValidationError && err.code === 'INVALID_TYPE'
    );

    await assert.rejects(
      () =>
        validateVideoFile(
          makeFakeVideoFile({ name: 'empty.mp4', type: 'video/mp4', sizeBytes: 0 })
        ),
      (err: unknown) => err instanceof VideoValidationError && err.code === 'EMPTY_FILE'
    );

    await assert.rejects(
      () =>
        validateVideoFile(
          makeFakeVideoFile({
            name: 'huge.mp4',
            type: 'video/mp4',
            sizeBytes: MAX_VIDEO_BYTES + 1,
          })
        ),
      (err: unknown) => err instanceof VideoValidationError && err.code === 'FILE_TOO_LARGE'
    );

    await assert.rejects(
      () =>
        validateVideoFile(
          makeFakeVideoFile({
            name: 'fake.mp4',
            type: 'video/mp4',
            header: new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]), // %PDF-1.4
            sizeBytes: 500,
          })
        ),
      (err: unknown) => err instanceof VideoValidationError && err.code === 'CORRUPT_HEADER'
    );

    await assert.rejects(
      () => validateVideoFile(validMp4, { knownDurationSeconds: MAX_VIDEO_DURATION_SECONDS + 1 }),
      (err: unknown) => err instanceof VideoValidationError && err.code === 'DURATION_TOO_LONG'
    );
  });

  it('3. Executes full 13-step AWS upload, S3 PUT (exact content type, no Authorization header), complete-upload, polling & recipe retrieval', async () => {
    authService.getValidCognitoToken = async () => 'cognito-jwt-token-1';

    const calls: Array<{
      kind: 'api' | 's3';
      method: string;
      url: string;
      headers: Record<string, string>;
      body?: Record<string, unknown>;
    }> = [];

    let statusPollCount = 0;
    const expectedRecipe = makeSampleAwsRecipe({ id: 'sess-full-1', sessionId: 'sess-full-1' });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      const headers = (init?.headers || {}) as Record<string, string>;
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ kind: 'api', method, url, headers, body });

      if (url.endsWith('/sessions') && method === 'POST') {
        return new Response(
          JSON.stringify({
            session: {
              sessionId: 'sess-full-1',
              title: body?.title,
              cookName: body?.cookName,
              outputLanguage: body?.outputLanguage,
              status: 'awaiting_upload',
              stage: 'video_uploaded',
              createdAt: '2026-01-01T10:00:00Z',
              updatedAt: '2026-01-01T10:00:00Z',
            },
          }),
          { status: 201 }
        );
      }

      if (url.endsWith('/sessions/sess-full-1/upload-url') && method === 'POST') {
        return new Response(
          JSON.stringify({
            uploadUrl: 'https://andaaz-videos.s3.ap-south-1.amazonaws.com/uploads/sess-full-1.webm?X-Amz-Signature=sig1',
            s3Key: 'uploads/sess-full-1.webm',
            contentType: 'video/webm',
            expiresInSeconds: 900,
          }),
          { status: 200 }
        );
      }

      if (url.endsWith('/sessions/sess-full-1/complete-upload') && method === 'POST') {
        return new Response(
          JSON.stringify({
            sessionId: 'sess-full-1',
            status: 'processing',
            stage: 'video_uploaded',
            executionArn: 'arn:aws:states:ap-south-1:123:execution:andaaz-sess-full-1',
          }),
          { status: 202 }
        );
      }

      if (url.endsWith('/sessions/sess-full-1/status') && method === 'GET') {
        statusPollCount += 1;
        if (statusPollCount === 1) {
          return new Response(
            JSON.stringify({
              sessionId: 'sess-full-1',
              status: 'processing',
              stage: 'audio_transcription',
              progressPercent: 35,
            }),
            { status: 200 }
          );
        }
        return new Response(
          JSON.stringify({
            sessionId: 'sess-full-1',
            status: 'completed',
            stage: 'recipe_generation',
            progressPercent: 100,
          }),
          { status: 200 }
        );
      }

      if (url.endsWith('/sessions/sess-full-1/recipe') && method === 'GET') {
        return new Response(JSON.stringify({ recipe: expectedRecipe }), { status: 200 });
      }

      return new Response(JSON.stringify({ message: `Unexpected route ${method} ${url}` }), {
        status: 404,
      });
    }) as typeof fetch;

    class MockSuccessXhr {
      status = 0;
      responseText = '';
      timeout = 0;
      headers: Record<string, string> = {};
      upload: { onprogress?: (ev: ProgressEvent) => void } = {};
      onload?: () => void;
      onerror?: () => void;
      ontimeout?: () => void;
      private method = '';
      private url = '';

      open(method: string, url: string) {
        this.method = method;
        this.url = url;
      }
      setRequestHeader(k: string, v: string) {
        this.headers[k] = v;
      }
      send() {
        calls.push({ kind: 's3', method: this.method, url: this.url, headers: { ...this.headers } });
        this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 } as ProgressEvent);
        this.status = 200;
        this.onload?.();
      }
      abort() {}
    }
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = MockSuccessXhr;

    const webmFile = makeFakeVideoFile({
      name: 'camera-rasam.webm',
      type: 'video/webm;codecs=vp8,opus',
      header: new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]),
      sizeBytes: 5000,
    });

    const draft: VideoDraftInput = {
      mode: 'ai',
      title: 'Amma Tomato Rasam',
      cookName: 'Lakshmi Paati',
      outputLanguage: 'ta',
      videoFile: webmFile,
      videoFileName: webmFile.name,
      durationSeconds: 95,
    };

    const stages: string[] = [];
    const uploadPercentages: number[] = [];
    const checkpoints: AwsPipelineCheckpoint[] = [];

    const recipe = await runRecipePipeline(
      draft,
      'cognito-user-1',
      'cognito',
      {
        onStageProgress: (st) => stages.push(st),
        onUploadProgress: (pct) => uploadPercentages.push(pct),
        onCheckpoint: (cp) => checkpoints.push(cp),
      },
      { pollIntervalMs: 1 }
    );

    assert.equal(recipe.id, 'sess-full-1');
    assert.equal(recipe.spokenLanguage, 'ta');
    assert.equal(recipe.category, 'soups');

    // Verify exact order of calls
    assert.deepEqual(
      calls.map((c) => `${c.kind}:${c.method}:${new URL(c.url).pathname}`),
      [
        'api:POST:/sessions',
        'api:POST:/sessions/sess-full-1/upload-url',
        's3:PUT:/uploads/sess-full-1.webm',
        'api:POST:/sessions/sess-full-1/complete-upload',
        'api:GET:/sessions/sess-full-1/status',
        'api:GET:/sessions/sess-full-1/status',
        'api:GET:/sessions/sess-full-1/recipe',
      ]
    );

    // Ensure frontend does NOT send manual category/spokenLanguage and normalizes codecs on MIME
    assert.equal(calls[0].body?.outputLanguage, 'ta');
    assert.equal(calls[0].body?.contentType, 'video/webm');
    assert.equal('category' in (calls[0].body || {}), false);
    assert.equal('spokenLanguage' in (calls[0].body || {}), false);

    // Cognito auth present on API Gateway calls, NEVER on S3 presigned PUT
    assert.equal(calls[0].headers.Authorization, 'Bearer cognito-jwt-token-1');
    const s3Call = calls.find((c) => c.kind === 's3')!;
    assert.equal(s3Call.headers['Content-Type'], 'video/webm');
    assert.equal('Authorization' in s3Call.headers, false);
    assert.equal('authorization' in s3Call.headers, false);

    assert.ok(uploadPercentages.includes(0));
    assert.ok(uploadPercentages.includes(50));
    assert.ok(uploadPercentages.includes(100));
    assert.ok(stages.includes('audio_transcription'));
    assert.ok(stages.includes('recipe_generation'));
    assert.equal(checkpoints[checkpoints.length - 1]?.workflowStarted, true);
  });

  it('4. Reuses existing sessionId on S3 failure retry and refreshes expired presigned URLs automatically without calling complete-upload early', async () => {
    authService.getValidCognitoToken = async () => 'cognito-jwt-token-1';

    let createSessionCalls = 0;
    let getUploadUrlCalls = 0;
    let completeUploadCalls = 0;
    let s3PutCalls = 0;
    let s3Mode: 'network_fail' | 'expired_once_then_ok' | 'ok' = 'network_fail';

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();

      if (url.endsWith('/sessions') && method === 'POST') {
        createSessionCalls += 1;
        return new Response(
          JSON.stringify({
            session: {
              sessionId: 'sess-retry-1',
              title: 'Masala Chai',
              cookName: 'Dad',
              outputLanguage: 'en',
              status: 'awaiting_upload',
              stage: 'video_uploaded',
              createdAt: '2026-01-01T10:00:00Z',
              updatedAt: '2026-01-01T10:00:00Z',
            },
          }),
          { status: 201 }
        );
      }
      if (url.endsWith('/sessions/sess-retry-1/upload-url') && method === 'POST') {
        getUploadUrlCalls += 1;
        return new Response(
          JSON.stringify({
            uploadUrl: `https://andaaz-videos.s3.ap-south-1.amazonaws.com/uploads/sess-retry-1.mp4?attempt=${getUploadUrlCalls}`,
            s3Key: 'uploads/sess-retry-1.mp4',
            contentType: 'video/mp4',
            expiresInSeconds: 900,
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/sessions/sess-retry-1/complete-upload') && method === 'POST') {
        completeUploadCalls += 1;
        return new Response(
          JSON.stringify({ sessionId: 'sess-retry-1', status: 'processing', stage: 'video_uploaded' }),
          { status: 202 }
        );
      }
      if (url.endsWith('/sessions/sess-retry-1/status') && method === 'GET') {
        return new Response(
          JSON.stringify({ sessionId: 'sess-retry-1', status: 'completed', stage: 'recipe_generation', progressPercent: 100 }),
          { status: 200 }
        );
      }
      if (url.endsWith('/sessions/sess-retry-1/recipe') && method === 'GET') {
        return new Response(
          JSON.stringify({ recipe: makeSampleAwsRecipe({ id: 'sess-retry-1', sessionId: 'sess-retry-1' }) }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    class MockRetryXhr {
      status = 0;
      responseText = '';
      timeout = 0;
      upload: { onprogress?: (ev: ProgressEvent) => void } = {};
      onload?: () => void;
      onerror?: () => void;
      open() {}
      setRequestHeader() {}
      send() {
        s3PutCalls += 1;
        if (s3Mode === 'network_fail') {
          this.onerror?.();
          return;
        }
        if (s3Mode === 'expired_once_then_ok' && s3PutCalls === 2) {
          this.status = 403;
          this.responseText = '<Error><Code>AccessDenied</Code><Message>Request has expired</Message></Error>';
          this.onload?.();
          return;
        }
        this.status = 200;
        this.onload?.();
      }
      abort() {}
    }
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = MockRetryXhr;

    const draft: VideoDraftInput = {
      mode: 'ai',
      title: 'Masala Chai',
      cookName: 'Dad',
      outputLanguage: 'en',
      videoFile: makeFakeVideoFile({ name: 'chai.mp4', type: 'video/mp4', sizeBytes: 1024 }),
      durationSeconds: 30,
    };

    const checkpointHolder: { current: AwsPipelineCheckpoint | null } = { current: null };

    // Attempt 1 fails during S3 PUT — must NOT call complete-upload
    await assert.rejects(
      () =>
        runRecipePipeline(
          draft,
          'owner-1',
          'cognito',
          {
            onStageProgress: () => {},
            onCheckpoint: (cp) => {
              checkpointHolder.current = cp;
            },
          },
          { pollIntervalMs: 1 }
        ),
      /Network error during direct upload to S3/
    );

    assert.equal(createSessionCalls, 1);
    assert.equal(completeUploadCalls, 0);
    assert.ok(checkpointHolder.current !== null);
    assert.equal(checkpointHolder.current.sessionId, 'sess-retry-1');
    assert.equal(checkpointHolder.current.uploadCompleted, false);

    // Attempt 2 passes checkpoint, hits expired URL 403 once, refreshes URL automatically, and completes
    s3Mode = 'expired_once_then_ok';
    const result = await runRecipePipeline(
      draft,
      'owner-1',
      'cognito',
      {
        onStageProgress: () => {},
        onCheckpoint: (cp) => {
          checkpointHolder.current = cp;
        },
      },
      { checkpoint: checkpointHolder.current, pollIntervalMs: 1 }
    );

    assert.equal(result.id, 'sess-retry-1');
    assert.equal(createSessionCalls, 1); // No duplicate session created
    assert.equal(getUploadUrlCalls, 3); // 1 initial + 1 retry + 1 auto refresh on 403
    assert.equal(completeUploadCalls, 1);
  });

  it('5. Handles silent videos without speech (spokenLanguage: unknown) cleanly', async () => {
    authService.getValidCognitoToken = async () => 'cognito-jwt-token-1';
    const silentRecipe = makeSampleAwsRecipe({
      id: 'sess-silent-1',
      sessionId: 'sess-silent-1',
      spokenLanguage: 'unknown',
      category: 'other',
      events: [
        {
          id: 'evt-vis-1',
          timestamp: '00:10',
          originalSpeech: '',
          spokenLanguage: 'unknown',
          translations: { en: '', ta: '', hi: '' },
          visualObservation: {
            en: 'Mustard seeds splutter in hot oil',
            ta: 'சூடான எண்ணெயில் கடுகு வெடிக்கிறது',
            hi: 'गर्म तेल में राई चटकती है',
          },
          ingredient: { en: 'Mustard seeds', ta: 'கடுகு', hi: 'राई' },
          cookingAction: { en: 'Tempering', ta: 'தாளித்தல்', hi: 'तड़का लगाना' },
          evidence: { en: 'Visual frame only', ta: 'காட்சி மட்டும்', hi: 'केवल दृश्य' },
          quantityStatus: 'unknown',
        },
      ],
    });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/sessions') && method === 'POST') {
        return new Response(
          JSON.stringify({ session: { sessionId: 'sess-silent-1', status: 'awaiting_upload', stage: 'video_uploaded' } }),
          { status: 201 }
        );
      }
      if (url.endsWith('/upload-url')) {
        return new Response(
          JSON.stringify({ uploadUrl: 'https://s3.ap-south-1.amazonaws.com/v.mp4', contentType: 'video/mp4', s3Key: 'v.mp4', expiresInSeconds: 900 }),
          { status: 200 }
        );
      }
      if (url.endsWith('/complete-upload')) {
        return new Response(JSON.stringify({ sessionId: 'sess-silent-1', status: 'processing', stage: 'video_uploaded' }), { status: 202 });
      }
      if (url.endsWith('/status')) {
        return new Response(JSON.stringify({ sessionId: 'sess-silent-1', status: 'completed', stage: 'recipe_generation', progressPercent: 100 }), { status: 200 });
      }
      return new Response(JSON.stringify({ recipe: silentRecipe }), { status: 200 });
    }) as typeof fetch;

    class MockOkXhr {
      status = 200;
      timeout = 0;
      upload = {};
      onload?: () => void;
      open() {}
      setRequestHeader() {}
      send() {
        this.onload?.();
      }
      abort() {}
    }
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = MockOkXhr;

    const recipe = await runRecipePipeline(
      {
        mode: 'ai',
        title: 'Silent Tempering',
        cookName: 'Asha',
        outputLanguage: 'en',
        videoFile: makeFakeVideoFile({ name: 'silent.mp4', type: 'video/mp4', sizeBytes: 1000 }),
      },
      'owner-1',
      'cognito',
      { onStageProgress: () => {} },
      { pollIntervalMs: 1 }
    );

    assert.equal(recipe.spokenLanguage, 'unknown');
    assert.equal(recipe.category, 'other');
    assert.equal(recipe.events[0].originalSpeech, '');
  });

  it('6. Refreshes expired Cognito JWT once on HTTP 401 and emits unauthorized event when refresh cannot recover', async () => {
    let activeToken = 'expired-jwt';
    let refreshAttempts = 0;
    let fetchAttempt = 0;

    authService.getValidCognitoToken = async () => activeToken;
    authService.refreshCognitoSession = async () => {
      refreshAttempts += 1;
      if (refreshAttempts === 1) {
        activeToken = 'fresh-jwt';
        return {
          token: 'fresh-jwt',
          idToken: 'fresh-jwt',
          authMode: 'cognito',
          rememberMe: true,
          expiresAt: new Date(Date.now() + 3600_000).toISOString(),
          user: {
            id: 'u1',
            fullName: 'Test User',
            email: 'u1@example.com',
            emailVerified: true,
            authMode: 'cognito',
            createdAt: new Date().toISOString(),
            preferences: { interfaceLanguage: 'en', spokenLanguage: 'en', recipeLanguage: 'en' },
          },
        };
      }
      return null;
    };

    globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      fetchAttempt += 1;
      const authHeader = (init?.headers as Record<string, string>)?.Authorization;
      if (authHeader === 'Bearer fresh-jwt') {
        return new Response(JSON.stringify({ sessions: [], recipes: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 });
    }) as typeof fetch;

    const recovered = await awsApiRequest<{ sessions: unknown[]; recipes: unknown[] }>('/sessions');
    assert.equal(fetchAttempt, 2);
    assert.equal(refreshAttempts, 1);
    assert.deepEqual(recovered.recipes, []);

    // Now force second 401 where refresh returns null -> fires unauthorized listener & throws AuthSessionExpiredError
    activeToken = 'revoked-jwt';
    let unauthorizedTriggered = 0;
    const unsubscribe = subscribeToUnauthorized(() => {
      unauthorizedTriggered += 1;
    });

    try {
      await assert.rejects(() => awsApiRequest('/sessions'), AuthSessionExpiredError);
      assert.equal(unauthorizedTriggered, 1);
    } finally {
      unsubscribe();
    }
  });

  it('7. Surfaces Step Functions terminal failures honestly and never falls back to sample/demo recipes', async () => {
    authService.getValidCognitoToken = async () => 'cognito-jwt-token-1';

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      if (url.endsWith('/sessions') && method === 'POST') {
        return new Response(
          JSON.stringify({ session: { sessionId: 'sess-fail-1', status: 'awaiting_upload', stage: 'video_uploaded' } }),
          { status: 201 }
        );
      }
      if (url.endsWith('/upload-url')) {
        return new Response(
          JSON.stringify({ uploadUrl: 'https://s3.ap-south-1.amazonaws.com/f.mp4', contentType: 'video/mp4', s3Key: 'f.mp4', expiresInSeconds: 900 }),
          { status: 200 }
        );
      }
      if (url.endsWith('/complete-upload')) {
        return new Response(JSON.stringify({ sessionId: 'sess-fail-1', status: 'processing', stage: 'video_uploaded' }), { status: 202 });
      }
      if (url.endsWith('/status')) {
        return new Response(
          JSON.stringify({
            sessionId: 'sess-fail-1',
            status: 'failed',
            stage: 'speech_action_sync',
            errorMessage: 'Bedrock Nova Lite returned truncated JSON response',
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    class MockOkXhr {
      status = 200;
      timeout = 0;
      upload = {};
      onload?: () => void;
      open() {}
      setRequestHeader() {}
      send() {
        this.onload?.();
      }
      abort() {}
    }
    (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = MockOkXhr;

    await assert.rejects(
      () =>
        runRecipePipeline(
          {
            mode: 'ai',
            title: 'Gajar Halwa',
            cookName: 'Dadi',
            outputLanguage: 'hi',
            videoFile: makeFakeVideoFile({ name: 'halwa.mp4', type: 'video/mp4', sizeBytes: 1200 }),
          },
          'owner-1',
          'cognito',
          { onStageProgress: () => {} },
          { pollIntervalMs: 1 }
        ),
      (err: unknown) =>
        err instanceof PipelineTerminalFailureError &&
        err.sessionId === 'sess-fail-1' &&
        err.message.includes('Bedrock Nova Lite')
    );

    // Real Cognito user cannot invoke demo mode when VITE_ENABLE_DEMO_MODE=false
    await assert.rejects(
      () =>
        runRecipePipeline(
          {
            mode: 'demo',
            title: 'Demo Blocked',
            cookName: 'Dadi',
            outputLanguage: 'en',
          },
          'owner-1',
          'cognito',
          { onStageProgress: () => {} }
        ),
      AwsNotConfiguredError
    );
  });

  it('8. Persists session checkpoint per user and resumes polling after page refresh without re-uploading', async () => {
    authService.getValidCognitoToken = async () => 'cognito-jwt-token-1';

    sessionCheckpoint.save({
      sessionId: 'sess-refresh-1',
      ownerId: 'cognito-user-1',
      title: 'Filter Coffee',
      cookName: 'Thatha',
      outputLanguage: 'en',
      uploadCompleted: true,
      workflowStarted: true,
      lastStage: 'audio_transcription',
      updatedAt: new Date().toISOString(),
    });

    assert.equal(sessionCheckpoint.load('other-user'), null);
    const loaded = sessionCheckpoint.load('cognito-user-1');
    assert.equal(loaded?.sessionId, 'sess-refresh-1');

    const requestedUrls: string[] = [];
    let pollCounter = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method || 'GET').toUpperCase();
      requestedUrls.push(`${method}:${new URL(url).pathname}`);

      if (url.endsWith('/sessions/sess-refresh-1') && method === 'GET') {
        return new Response(
          JSON.stringify({
            session: {
              sessionId: 'sess-refresh-1',
              status: 'processing',
              stage: 'visual_frame_analysis',
              title: 'Filter Coffee',
              cookName: 'Thatha',
              outputLanguage: 'en',
              createdAt: '2026-01-01T10:00:00Z',
              updatedAt: '2026-01-01T10:01:00Z',
            },
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/sessions/sess-refresh-1/status') && method === 'GET') {
        pollCounter += 1;
        return new Response(
          JSON.stringify({
            sessionId: 'sess-refresh-1',
            status: pollCounter >= 1 ? 'completed' : 'processing',
            stage: 'recipe_generation',
            progressPercent: 100,
          }),
          { status: 200 }
        );
      }
      if (url.endsWith('/sessions/sess-refresh-1/recipe') && method === 'GET') {
        return new Response(
          JSON.stringify({
            recipe: makeSampleAwsRecipe({
              id: 'sess-refresh-1',
              sessionId: 'sess-refresh-1',
              category: 'beverages',
            }),
          }),
          { status: 200 }
        );
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const resumedRecipe = await pollExistingSession(
      'sess-refresh-1',
      { onStageProgress: () => {} },
      { pollIntervalMs: 1 }
    );

    assert.equal(resumedRecipe.id, 'sess-refresh-1');
    assert.deepEqual(requestedUrls, [
      'GET:/sessions/sess-refresh-1',
      'GET:/sessions/sess-refresh-1/status',
      'GET:/sessions/sess-refresh-1/recipe',
    ]);
  });

  it('9. Persists recipe updates, clarifications, Ask Dadi questions, language translations, and session deletion against AWS endpoints', async () => {
    authService.getValidCognitoToken = async () => 'cognito-jwt-token-1';

    const requests: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];
    const baseRecipe = makeSampleAwsRecipe({ id: 'sess-edit-1', sessionId: 'sess-edit-1' });

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = (init?.method || 'GET').toUpperCase();
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      requests.push({ method, path: url.pathname, body });

      if (method === 'PATCH' && url.pathname === '/sessions/sess-edit-1/recipe') {
        return new Response(JSON.stringify({ recipe: body?.recipe }), { status: 200 });
      }
      if (method === 'POST' && url.pathname === '/sessions/sess-edit-1/translate') {
        return new Response(
          JSON.stringify({ recipe: { ...baseRecipe, defaultRecipeLanguage: 'en' } }),
          { status: 200 }
        );
      }
      if (method === 'POST' && url.pathname === '/sessions/sess-edit-1/questions') {
        return new Response(
          JSON.stringify({
            qa: {
              id: 'qa-1',
              question: 'Can I skip garlic?',
              answer: 'Yes, garlic is optional.',
              language: 'en',
              askedAt: '2026-01-01T10:05:00Z',
            },
            recipe: baseRecipe,
          }),
          { status: 200 }
        );
      }
      if (method === 'DELETE' && url.pathname === '/sessions/sess-edit-1') {
        return new Response(null, { status: 204 });
      }
      return new Response('{}', { status: 404 });
    }) as typeof fetch;

    const edited = await awsRecipeService.updateRecipe('sess-edit-1', {
      ...baseRecipe,
      servings: 6,
    });
    assert.equal(edited.servings, 6);

    const translated = await awsRecipeService.translateRecipe('sess-edit-1', 'en');
    assert.equal(translated.defaultRecipeLanguage, 'en');

    await awsRecipeService.submitClarification('sess-edit-1', 'clar-1', '1/4 tsp');
    const qaRes = await awsRecipeService.askDadiQuestion('sess-edit-1', 'Can I skip garlic?');
    assert.equal(qaRes.qa.id, 'qa-1');

    await awsRecipeService.deleteSession('sess-edit-1');

    assert.deepEqual(
      requests.map((r) => `${r.method} ${r.path}`),
      [
        'PATCH /sessions/sess-edit-1/recipe',
        'POST /sessions/sess-edit-1/translate',
        'POST /sessions/sess-edit-1/questions',
        'POST /sessions/sess-edit-1/questions',
        'DELETE /sessions/sess-edit-1',
      ]
    );
  });

  it('10. Keeps English, Tamil, and Hindi localization dictionaries complete and structurally identical', () => {
    const collectPaths = (obj: Record<string, unknown>, prefix = ''): string[] => {
      const paths: string[] = [];
      for (const [key, value] of Object.entries(obj)) {
        const next = prefix ? `${prefix}.${key}` : key;
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          paths.push(...collectPaths(value as Record<string, unknown>, next));
        } else {
          assert.equal(typeof value, 'string', `Expected string at ${next}`);
          assert.ok(String(value).trim().length > 0, `Empty translation string at ${next}`);
          paths.push(next);
        }
      }
      return paths.sort();
    };

    const enPaths = collectPaths(dictionaries.en as unknown as Record<string, unknown>);
    const taPaths = collectPaths(dictionaries.ta as unknown as Record<string, unknown>);
    const hiPaths = collectPaths(dictionaries.hi as unknown as Record<string, unknown>);

    assert.deepEqual(taPaths, enPaths);
    assert.deepEqual(hiPaths, enPaths);
  });
});

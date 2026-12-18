/**
 * Client-side video validation matching Andaaz Se AWS backend constraints:
 * - Formats: MP4, MOV (QuickTime), WebM
 * - Max file size: 150 MB (157,286,400 bytes)
 * - Max duration: 2 hours (7,200 seconds) when readable by browser
 * - Container magic-byte check to reject empty, corrupt, or renamed non-video files
 */

export const MAX_VIDEO_BYTES = 150 * 1024 * 1024;
export const MAX_VIDEO_DURATION_SECONDS = 7200;

export type AllowedVideoContentType = 'video/mp4' | 'video/quicktime' | 'video/webm';

export type VideoValidationErrorCode =
  | 'INVALID_TYPE'
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'CORRUPT_HEADER'
  | 'DURATION_TOO_LONG';

export class VideoValidationError extends Error {
  readonly code: VideoValidationErrorCode;

  constructor(code: VideoValidationErrorCode, message: string) {
    super(message);
    this.name = 'VideoValidationError';
    this.code = code;
  }
}

export interface ValidatedVideoResult {
  file: File;
  contentType: AllowedVideoContentType;
  sizeBytes: number;
  durationSeconds?: number;
}

const ALLOWED_EXTENSIONS = ['.mp4', '.mov', '.webm'] as const;
const ALLOWED_CONTENT_TYPES = new Set<AllowedVideoContentType>([
  'video/mp4',
  'video/quicktime',
  'video/webm',
]);

export function normalizeVideoContentType(
  rawType?: string | null,
  fileName = ''
): AllowedVideoContentType | null {
  const baseType = (rawType || '').split(';')[0].trim().toLowerCase();
  if (ALLOWED_CONTENT_TYPES.has(baseType as AllowedVideoContentType)) {
    return baseType as AllowedVideoContentType;
  }

  const lowerName = fileName.trim().toLowerCase();
  if (lowerName.endsWith('.mp4')) return 'video/mp4';
  if (lowerName.endsWith('.mov')) return 'video/quicktime';
  if (lowerName.endsWith('.webm')) return 'video/webm';
  return null;
}

export function hasSupportedExtensionOrMime(file: Pick<File, 'name' | 'type'>): boolean {
  const lowerName = (file.name || '').trim().toLowerCase();
  const validExt = ALLOWED_EXTENSIONS.some((ext) => lowerName.endsWith(ext));
  const baseType = (file.type || '').split(';')[0].trim().toLowerCase();
  const validMime = ALLOWED_CONTENT_TYPES.has(baseType as AllowedVideoContentType);
  return validExt || validMime;
}

const ISO_BMFF_ATOMS = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip']);

export function hasValidVideoMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 8) {
    return false;
  }
  // WebM / Matroska EBML header: 0x1A 0x45 0xDF 0xA3
  if (
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  ) {
    return true;
  }
  // MP4 / QuickTime MOV ISO Base Media File Format atom signature at offset 4..8
  const atom = String.fromCharCode(bytes[4], bytes[5], bytes[6], bytes[7]);
  return ISO_BMFF_ATOMS.has(atom);
}

async function readFileHeaderBytes(file: File, length = 64): Promise<Uint8Array | null> {
  try {
    const slice = typeof file.slice === 'function' ? file.slice(0, length) : file;
    if (typeof slice.arrayBuffer === 'function') {
      const buf = await slice.arrayBuffer();
      return new Uint8Array(buf);
    }
    if (typeof Response !== 'undefined') {
      const buf = await new Response(slice).arrayBuffer();
      return new Uint8Array(buf);
    }
    return null;
  } catch {
    return null;
  }
}

export async function readVideoDurationSeconds(
  file: File,
  timeoutMs = 5000
): Promise<number | undefined> {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return undefined;
  }

  const objectUrl = URL.createObjectURL(file);
  return new Promise<number | undefined>((resolve) => {
    const video = document.createElement('video');
    let settled = false;

    const finish = (duration?: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      video.onloadedmetadata = null;
      video.onerror = null;
      video.removeAttribute('src');
      try {
        video.load();
      } catch {
        // ignore cleanup failure
      }
      URL.revokeObjectURL(objectUrl);
      resolve(duration);
    };

    const timer = window.setTimeout(() => finish(undefined), timeoutMs);

    video.preload = 'metadata';
    video.muted = true;
    video.onloadedmetadata = () => {
      // Chrome MediaRecorder WebM blobs often report Infinity until seeked/muxed
      if (Number.isFinite(video.duration) && video.duration > 0) {
        finish(Math.round(video.duration));
      } else {
        finish(undefined);
      }
    };
    video.onerror = () => {
      // Keep tolerant for MOV/HEVC containers that browser can't natively decode
      finish(undefined);
    };
    video.src = objectUrl;
  });
}

export async function validateVideoFile(
  file: File,
  options: { knownDurationSeconds?: number } = {}
): Promise<ValidatedVideoResult> {
  if (!hasSupportedExtensionOrMime(file)) {
    throw new VideoValidationError(
      'INVALID_TYPE',
      'Unsupported video format. Please upload MP4, MOV, or WebM.'
    );
  }

  const contentType = normalizeVideoContentType(file.type, file.name);
  if (!contentType) {
    throw new VideoValidationError(
      'INVALID_TYPE',
      'Unsupported video format. Please upload MP4, MOV, or WebM.'
    );
  }

  if (!Number.isFinite(file.size) || file.size <= 0) {
    throw new VideoValidationError(
      'EMPTY_FILE',
      'Selected video file is empty (0 bytes).'
    );
  }

  if (file.size > MAX_VIDEO_BYTES) {
    throw new VideoValidationError(
      'FILE_TOO_LARGE',
      'Video file exceeds the 150 MB limit.'
    );
  }

  const headerBytes = await readFileHeaderBytes(file, 64);
  if (headerBytes !== null && !hasValidVideoMagicBytes(headerBytes)) {
    throw new VideoValidationError(
      'CORRUPT_HEADER',
      'This file does not have a valid MP4, MOV, or WebM video signature.'
    );
  }

  const detectedDuration = await readVideoDurationSeconds(file);
  const durationSeconds =
    detectedDuration !== undefined
      ? detectedDuration
      : options.knownDurationSeconds && options.knownDurationSeconds > 0
        ? Math.round(options.knownDurationSeconds)
        : undefined;

  if (durationSeconds !== undefined && durationSeconds > MAX_VIDEO_DURATION_SECONDS) {
    throw new VideoValidationError(
      'DURATION_TOO_LONG',
      'Video exceeds the 2-hour maximum duration limit.'
    );
  }

  return {
    file,
    contentType,
    sizeBytes: file.size,
    durationSeconds,
  };
}

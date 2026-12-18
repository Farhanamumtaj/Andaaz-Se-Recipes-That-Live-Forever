import React, { useState, useRef, useEffect, useCallback } from 'react';
import {
  Upload,
  Video,
  Sparkles,
  Square,
  RotateCcw,
  Trash2,
  AlertCircle,
  Play,
  Info,
  Loader2,
} from 'lucide-react';
import { LANGUAGE_OPTIONS } from '../i18n';
import { TranslationDictionary } from '../i18n/types';
import { checkServerAiHealth } from '../services/aiPipelineService';
import { authService } from '../services/authService';
import { AuthMode, LanguageCode, VideoDraftInput } from '../types/recipe';
import {
  MAX_VIDEO_DURATION_SECONDS,
  VideoValidationError,
  validateVideoFile,
} from '../utils/videoValidation';

interface RecordRecipeViewProps {
  t: TranslationDictionary;
  authMode: AuthMode;
  initialTab?: 'upload' | 'camera' | 'sample';
  defaultOutputLanguage: LanguageCode;
  onStartProcessing: (draft: VideoDraftInput) => void;
}

const CAMERA_MIME_CANDIDATES = [
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
  'video/mp4',
] as const;

export const RecordRecipeView: React.FC<RecordRecipeViewProps> = ({
  t,
  authMode,
  initialTab = 'upload',
  defaultOutputLanguage,
  onStartProcessing,
}) => {
  const demoAllowed = authService.isDemoModeAvailable() || authMode === 'demo';
  const [sourceTab, setSourceTab] = useState<'upload' | 'camera' | 'sample'>(
    initialTab === 'sample' && !demoAllowed ? 'upload' : initialTab
  );
  const [title, setTitle] = useState('');
  const [cookName, setCookName] = useState('');
  const [outputLanguage, setOutputLanguage] = useState<LanguageCode>(defaultOutputLanguage);
  const languageTouchedRef = useRef(false);

  // Upload / Recorded Video state
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState<string | undefined>(undefined);
  const [videoDurationSeconds, setVideoDurationSeconds] = useState<number | undefined>(undefined);
  const [isValidatingVideo, setIsValidatingVideo] = useState(false);

  // Camera state
  const [cameraSupported] = useState<boolean>(
    () =>
      typeof navigator !== 'undefined' &&
      Boolean(navigator.mediaDevices?.getUserMedia) &&
      typeof MediaRecorder !== 'undefined'
  );
  const [cameraActive, setCameraActive] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [cameraError, setCameraError] = useState<string | null>(null);

  // Sample Demo Video selection
  const [sampleScenario, setSampleScenario] = useState<
    'gajar_halwa' | 'paati_rasam' | 'dal_tadka'
  >('gajar_halwa');

  // AWS Backend availability
  const [aiAvailable, setAiAvailable] = useState(false);
  const [processingMode, setProcessingMode] = useState<'demo' | 'ai'>(
    authMode === 'cognito' || !demoAllowed ? 'ai' : 'demo'
  );
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const liveVideoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const recordingStartMsRef = useRef<number>(0);
  const suppressRecorderStopRef = useRef(false);
  const mountedRef = useRef(true);
  const cameraRequestIdRef = useRef(0);
  const fileValidationIdRef = useRef(0);
  const activePreviewUrlRef = useRef<string | undefined>(undefined);
  const handedOffPreviewRef = useRef(false);

  const mapValidationError = useCallback(
    (err: unknown): string => {
      if (err instanceof VideoValidationError) {
        switch (err.code) {
          case 'EMPTY_FILE':
            return t.record.errors.emptyFile;
          case 'FILE_TOO_LARGE':
            return t.record.errors.fileTooLarge;
          case 'CORRUPT_HEADER':
            return t.record.errors.corruptFile;
          case 'DURATION_TOO_LONG':
            return t.record.errors.durationTooLong;
          case 'INVALID_TYPE':
          default:
            return t.record.errors.invalidFileType;
        }
      }
      return err instanceof Error ? err.message : t.record.errors.invalidFileType;
    },
    [t]
  );

  const stopRecordingTimer = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const stopCameraStream = useCallback(() => {
    cameraRequestIdRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (liveVideoRef.current) {
      liveVideoRef.current.srcObject = null;
    }
    setCameraActive(false);
  }, []);

  const revokeLocalPreviewIfOwned = useCallback((url?: string) => {
    if (url && !handedOffPreviewRef.current) {
      URL.revokeObjectURL(url);
    }
  }, []);

  useEffect(() => {
    if (!languageTouchedRef.current) {
      setOutputLanguage(defaultOutputLanguage);
    }
  }, [defaultOutputLanguage]);

  useEffect(() => {
    setSourceTab(initialTab === 'sample' && !demoAllowed ? 'upload' : initialTab);
  }, [initialTab, demoAllowed]);

  useEffect(() => {
    let active = true;
    checkServerAiHealth().then((res) => {
      if (!active) return;
      setAiAvailable(res.awsConfigured);
      if (res.awsConfigured && sourceTab !== 'sample') {
        setProcessingMode('ai');
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      suppressRecorderStopRef.current = true;
      stopRecordingTimer();
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        try {
          recorderRef.current.stop();
        } catch {
          // ignore cleanup stop errors
        }
      }
      stopCameraStream();
      revokeLocalPreviewIfOwned(activePreviewUrlRef.current);
    };
  }, [stopCameraStream, stopRecordingTimer, revokeLocalPreviewIfOwned]);

  useEffect(() => {
    if (cameraActive && streamRef.current && liveVideoRef.current) {
      liveVideoRef.current.srcObject = streamRef.current;
      liveVideoRef.current.play().catch(() => {
        // autoplay with muted/playsInline may resolve silently
      });
    }
  }, [cameraActive]);

  const clearVideo = useCallback(() => {
    fileValidationIdRef.current += 1;
    stopRecordingTimer();
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      suppressRecorderStopRef.current = true;
      try {
        recorderRef.current.stop();
      } catch {
        // ignore stop error
      }
    }
    setIsRecording(false);
    if (activePreviewUrlRef.current && !handedOffPreviewRef.current) {
      URL.revokeObjectURL(activePreviewUrlRef.current);
    }
    activePreviewUrlRef.current = undefined;
    handedOffPreviewRef.current = false;
    setVideoFile(null);
    setVideoPreviewUrl(undefined);
    setVideoDurationSeconds(undefined);
    setRecordingSeconds(0);
    setIsValidatingVideo(false);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, [stopRecordingTimer]);

  const handleTabSwitch = (nextTab: 'upload' | 'camera' | 'sample') => {
    setFormError(null);
    setCameraError(null);
    if (nextTab !== 'camera') {
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        suppressRecorderStopRef.current = true;
        try {
          recorderRef.current.stop();
        } catch {
          // ignore
        }
      }
      stopRecordingTimer();
      setIsRecording(false);
      stopCameraStream();
    }
    if (nextTab === 'sample') {
      setProcessingMode('demo');
      if (!title.trim()) {
        setTitle("Dadi's Gajar Ka Halwa");
        setCookName('Dadi');
      }
    } else if (aiAvailable) {
      setProcessingMode('ai');
    }
    setSourceTab(nextTab);
  };

  const handleSelectSample = (scenario: 'gajar_halwa' | 'paati_rasam' | 'dal_tadka') => {
    setSampleScenario(scenario);
    if (scenario === 'gajar_halwa') {
      setTitle("Dadi's Gajar Ka Halwa");
      setCookName('Dadi');
    } else if (scenario === 'paati_rasam') {
      setTitle("Paati's Milagu Rasam");
      setCookName('Paati');
    } else {
      setTitle("Maa's Jeera Dal Tadka");
      setCookName('Maa');
    }
  };

  const handleFilePicked = async (file: File | undefined) => {
    setFormError(null);
    if (!file) return;

    const reqId = ++fileValidationIdRef.current;
    setIsValidatingVideo(true);

    try {
      const validated = await validateVideoFile(file);
      if (!mountedRef.current || fileValidationIdRef.current !== reqId) {
        return;
      }

      if (activePreviewUrlRef.current && !handedOffPreviewRef.current) {
        URL.revokeObjectURL(activePreviewUrlRef.current);
      }
      handedOffPreviewRef.current = false;
      const preview = URL.createObjectURL(validated.file);
      activePreviewUrlRef.current = preview;
      setVideoFile(validated.file);
      setVideoPreviewUrl(preview);
      setVideoDurationSeconds(validated.durationSeconds);

      if (aiAvailable) {
        setProcessingMode('ai');
      }
    } catch (err) {
      if (!mountedRef.current || fileValidationIdRef.current !== reqId) {
        return;
      }
      clearVideo();
      setFormError(mapValidationError(err));
    } finally {
      if (mountedRef.current && fileValidationIdRef.current === reqId) {
        setIsValidatingVideo(false);
      }
    }
  };

  const startCameraPreview = async () => {
    setCameraError(null);
    setFormError(null);
    if (!cameraSupported) {
      setCameraError(t.record.cameraNotSupported);
      return;
    }

    stopCameraStream();
    const requestId = ++cameraRequestIdRef.current;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment' },
        audio: true,
      });

      // Prevent leaked active camera/mic tracks if user switched tabs or unmounted while waiting
      if (!mountedRef.current || cameraRequestIdRef.current !== requestId) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      streamRef.current = stream;
      setCameraActive(true);
    } catch {
      if (!mountedRef.current || cameraRequestIdRef.current !== requestId) {
        return;
      }
      setCameraError(t.record.cameraPermissionDenied);
    }
  };

  const stopRecording = useCallback(() => {
    stopRecordingTimer();
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore stop failure
      }
    }
    setIsRecording(false);
  }, [stopRecordingTimer]);

  const startRecording = () => {
    if (!streamRef.current) return;
    setCameraError(null);
    setFormError(null);
    recordedChunksRef.current = [];
    suppressRecorderStopRef.current = false;

    try {
      const supportedMime =
        CAMERA_MIME_CANDIDATES.find((candidate) => MediaRecorder.isTypeSupported(candidate)) ||
        '';
      const recorder = supportedMime
        ? new MediaRecorder(streamRef.current, { mimeType: supportedMime })
        : new MediaRecorder(streamRef.current);

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };

      recorder.onstop = async () => {
        stopRecordingTimer();
        setIsRecording(false);

        if (suppressRecorderStopRef.current || !mountedRef.current) {
          recordedChunksRef.current = [];
          return;
        }

        const elapsed = Math.max(
          1,
          Math.round((Date.now() - recordingStartMsRef.current) / 1000)
        );
        const rawMime = recorder.mimeType || supportedMime || 'video/webm';
        const baseMime = rawMime.split(';')[0].trim().toLowerCase();
        const isMp4 = baseMime === 'video/mp4';
        const cleanMime = isMp4 ? 'video/mp4' : 'video/webm';
        const ext = isMp4 ? 'mp4' : 'webm';

        const blob = new Blob(recordedChunksRef.current, { type: cleanMime });
        recordedChunksRef.current = [];

        const recordedFile = new File([blob], `andaaz_se_recording_${Date.now()}.${ext}`, {
          type: cleanMime,
        });

        setIsValidatingVideo(true);
        try {
          const validated = await validateVideoFile(recordedFile, {
            knownDurationSeconds: elapsed,
          });
          if (!mountedRef.current) return;

          if (activePreviewUrlRef.current && !handedOffPreviewRef.current) {
            URL.revokeObjectURL(activePreviewUrlRef.current);
          }
          handedOffPreviewRef.current = false;
          const preview = URL.createObjectURL(blob);
          activePreviewUrlRef.current = preview;

          setVideoFile(validated.file);
          setVideoPreviewUrl(preview);
          setVideoDurationSeconds(validated.durationSeconds ?? elapsed);
          setRecordingSeconds(validated.durationSeconds ?? elapsed);
          stopCameraStream();
          if (aiAvailable) setProcessingMode('ai');
        } catch (err) {
          if (!mountedRef.current) return;
          setCameraError(mapValidationError(err));
        } finally {
          if (mountedRef.current) {
            setIsValidatingVideo(false);
          }
        }
      };

      recorderRef.current = recorder;
      recordingStartMsRef.current = Date.now();
      recorder.start(250);
      setIsRecording(true);
      setRecordingSeconds(0);

      timerRef.current = window.setInterval(() => {
        const elapsed = Math.floor((Date.now() - recordingStartMsRef.current) / 1000);
        setRecordingSeconds(elapsed);
        if (elapsed >= MAX_VIDEO_DURATION_SECONDS) {
          stopRecording();
        }
      }, 500);
    } catch {
      setCameraError(t.record.cameraNotSupported);
    }
  };

  const formatTimer = (seconds: number) => {
    const mins = Math.floor(seconds / 60)
      .toString()
      .padStart(2, '0');
    const secs = (seconds % 60).toString().padStart(2, '0');
    return `${mins}:${secs}`;
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (isValidatingVideo || isSubmitting) return;
    setFormError(null);

    if (!title.trim()) {
      setFormError(t.record.errors.titleRequired);
      return;
    }
    if (!cookName.trim()) {
      setFormError(t.record.errors.cookRequired);
      return;
    }
    if (sourceTab !== 'sample' && !videoFile) {
      setFormError(t.record.errors.videoRequired);
      return;
    }

    const chosenMode = sourceTab === 'sample' ? 'demo' : processingMode;
    if (chosenMode === 'ai' && !aiAvailable) {
      setFormError(t.record.modeAwsNotConfigured);
      return;
    }

    setIsSubmitting(true);
    handedOffPreviewRef.current = sourceTab !== 'sample' && Boolean(videoPreviewUrl);

    onStartProcessing({
      title: title.trim(),
      cookName: cookName.trim(),
      outputLanguage,
      videoFile: sourceTab === 'sample' ? null : videoFile,
      videoPreviewUrl: sourceTab === 'sample' ? undefined : videoPreviewUrl,
      videoFileName:
        sourceTab === 'sample' ? `sample_${sampleScenario}.mp4` : videoFile?.name,
      durationSeconds:
        sourceTab === 'sample' ? undefined : videoDurationSeconds || recordingSeconds || undefined,
      useSampleScenario: sourceTab === 'sample' ? sampleScenario : undefined,
      mode: chosenMode,
    });
  };

  return (
    <div className="max-w-4xl mx-auto space-y-8">
      <div className="border-b border-[#EBD8C4] pb-5">
        <h1 className="font-editorial text-3xl sm:text-4xl font-medium text-[#3D3029]">
          {t.record.pageTitle}
        </h1>
        <p className="mt-2 text-base text-[#49372D]/85 max-w-2xl">{t.record.pageSubtitle}</p>
      </div>

      <form onSubmit={handleSubmit} noValidate className="space-y-8">
        {/* Video Source Selector */}
        <section className="rounded-2xl border border-[#EBD8C4] bg-white p-6 space-y-6">
          <div
            className={`grid grid-cols-1 ${demoAllowed ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-2 rounded-xl bg-[#FAF5ED] border border-[#EBD8C4] p-1.5`}
            role="tablist"
          >
            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'upload'}
              onClick={() => handleTabSwitch('upload')}
              className={`flex items-center justify-center gap-2 rounded-lg py-2.5 px-3 text-sm font-semibold transition-colors min-h-[42px] whitespace-nowrap ${
                sourceTab === 'upload'
                  ? 'bg-[#3D3029] text-white'
                  : 'text-[#49372D] hover:text-[#3D3029]'
              }`}
            >
              <Upload className="h-4 w-4 shrink-0" />
              <span>{t.record.tabUpload}</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={sourceTab === 'camera'}
              onClick={() => handleTabSwitch('camera')}
              className={`flex items-center justify-center gap-2 rounded-lg py-2.5 px-3 text-sm font-semibold transition-colors min-h-[42px] whitespace-nowrap ${
                sourceTab === 'camera'
                  ? 'bg-[#3D3029] text-white'
                  : 'text-[#49372D] hover:text-[#3D3029]'
              }`}
            >
              <Video className="h-4 w-4 shrink-0" />
              <span>{t.record.tabCamera}</span>
            </button>

            {demoAllowed && (
              <button
                type="button"
                role="tab"
                aria-selected={sourceTab === 'sample'}
                onClick={() => handleTabSwitch('sample')}
                className={`flex items-center justify-center gap-2 rounded-lg py-2.5 px-3 text-sm font-semibold transition-colors min-h-[42px] whitespace-nowrap ${
                  sourceTab === 'sample'
                    ? 'bg-[#3D3029] text-white'
                    : 'text-[#49372D] hover:text-[#3D3029]'
                }`}
              >
                <Sparkles className="h-4 w-4 shrink-0" />
                <span>{t.record.tabSample}</span>
              </button>
            )}
          </div>

          {/* Upload Tab */}
          {sourceTab === 'upload' && (
            <div className="space-y-4">
              {!videoPreviewUrl ? (
                <div
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => {
                    e.preventDefault();
                    void handleFilePicked(e.dataTransfer.files?.[0]);
                  }}
                  className="rounded-xl border-2 border-dashed border-[#EBD8C4] bg-[#FAF5ED]/60 p-8 sm:p-10 text-center space-y-4"
                >
                  {isValidatingVideo ? (
                    <Loader2 className="h-9 w-9 text-[#C97852] mx-auto animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="h-9 w-9 text-[#C97852] mx-auto" aria-hidden="true" />
                  )}
                  <div>
                    <p className="font-medium text-[#3D3029]">
                      {isValidatingVideo ? t.record.validatingLabel : t.record.dropzoneTitle}
                    </p>
                    <p className="text-xs text-[#49372D]/75 mt-1">{t.record.dropzoneHint}</p>
                  </div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
                    disabled={isValidatingVideo}
                    onChange={(e) => void handleFilePicked(e.target.files?.[0])}
                    className="sr-only"
                    id="video-upload-input"
                  />
                  <label
                    htmlFor="video-upload-input"
                    className={`inline-flex items-center gap-2 rounded-xl bg-[#3D3029] hover:bg-[#49372D] text-white text-sm font-semibold px-5 py-2.5 transition-colors min-h-[42px] ${
                      isValidatingVideo ? 'opacity-60 pointer-events-none' : 'cursor-pointer'
                    }`}
                  >
                    {t.record.chooseFile}
                  </label>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="rounded-xl overflow-hidden border border-[#EBD8C4] bg-black">
                    <video
                      src={videoPreviewUrl}
                      controls
                      className="w-full max-h-[340px] object-contain"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
                    <div className="flex items-center gap-3 min-w-0">
                      <span className="font-medium text-[#3D3029] truncate">
                        {videoFile?.name}
                      </span>
                      {videoDurationSeconds !== undefined && (
                        <span className="text-xs text-[#719578] font-mono tabular-nums">
                          {formatTimer(videoDurationSeconds)}
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={clearVideo}
                      className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#B9684C] hover:text-[#3D3029]"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>{t.record.removeVideo}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Camera Recording Tab */}
          {sourceTab === 'camera' && (
            <div className="space-y-4">
              {cameraError && (
                <div
                  role="alert"
                  className="rounded-xl border border-[#B9684C]/40 bg-[#B9684C]/10 px-4 py-3 text-sm text-[#3D3029] flex items-start gap-2.5"
                >
                  <AlertCircle className="h-4 w-4 text-[#B9684C] shrink-0 mt-0.5" />
                  <span>{cameraError}</span>
                </div>
              )}

              {videoPreviewUrl ? (
                <div className="space-y-3">
                  <div className="rounded-xl overflow-hidden border border-[#EBD8C4] bg-black">
                    <video
                      src={videoPreviewUrl}
                      controls
                      className="w-full max-h-[340px] object-contain"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="text-xs text-[#49372D]/80 font-mono tabular-nums">
                      {formatTimer(videoDurationSeconds || recordingSeconds)}
                    </span>
                    <div className="flex items-center gap-4">
                      <button
                        type="button"
                        onClick={clearVideo}
                        className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#49372D]/80 hover:text-[#3D3029]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>{t.record.removeVideo}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          clearVideo();
                          void startCameraPreview();
                        }}
                        className="inline-flex items-center gap-1.5 text-sm font-semibold text-[#B9684C] hover:text-[#3D3029]"
                      >
                        <RotateCcw className="h-4 w-4" />
                        <span>{t.record.retakeRecording}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/70 p-4 space-y-4">
                  <div className="relative rounded-xl overflow-hidden bg-[#3D3029] aspect-video flex items-center justify-center">
                    <video
                      ref={liveVideoRef}
                      autoPlay
                      muted
                      playsInline
                      className={`w-full h-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
                    />
                    {!cameraActive && (
                      <div className="text-center p-6 space-y-3">
                        <Video className="h-9 w-9 text-[#EBD8C4] mx-auto" />
                        <button
                          type="button"
                          onClick={() => void startCameraPreview()}
                          className="rounded-xl bg-[#C97852] hover:bg-[#B9684C] text-white text-sm font-semibold px-5 py-2.5 transition-colors min-h-[42px]"
                        >
                          {t.record.startCamera}
                        </button>
                      </div>
                    )}
                    {isRecording && (
                      <div className="absolute top-3 right-3 rounded-lg bg-[#3D3029]/90 px-3 py-1.5 text-xs font-mono tabular-nums text-white flex items-center gap-2">
                        <span>{t.record.recordingActive}</span>
                        <span>{formatTimer(recordingSeconds)}</span>
                      </div>
                    )}
                  </div>

                  {cameraActive && (
                    <div className="flex flex-wrap items-center justify-between gap-4">
                      <span className="font-mono text-sm font-medium text-[#3D3029] tabular-nums">
                        {formatTimer(recordingSeconds)}
                      </span>
                      {!isRecording ? (
                        <button
                          type="button"
                          onClick={startRecording}
                          className="inline-flex items-center gap-2 rounded-xl bg-[#C97852] hover:bg-[#B9684C] text-white text-sm font-semibold px-5 py-2.5 min-h-[42px]"
                        >
                          <Play className="h-4 w-4" />
                          <span>{t.record.startRecording}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={stopRecording}
                          className="inline-flex items-center gap-2 rounded-xl bg-[#3D3029] hover:bg-[#49372D] text-white text-sm font-semibold px-5 py-2.5 min-h-[42px]"
                        >
                          <Square className="h-4 w-4" />
                          <span>{t.record.stopRecording}</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Sample Demo Video Tab */}
          {sourceTab === 'sample' && (
            <div className="space-y-4">
              <div className="rounded-xl bg-[#FAF5ED] border border-[#EBD8C4] p-4 flex items-start gap-3">
                <Info className="h-4 w-4 text-[#C97852] shrink-0 mt-0.5" />
                <div className="text-xs text-[#49372D] leading-relaxed">
                  <p className="font-semibold text-[#3D3029]">{t.record.sampleNoticeTitle}</p>
                  <p className="mt-0.5 text-[#49372D]/85">{t.record.sampleNoticeBody}</p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {(
                  [
                    { id: 'gajar_halwa', label: t.record.sampleGajarLabel },
                    { id: 'paati_rasam', label: t.record.sampleRasamLabel },
                    { id: 'dal_tadka', label: t.record.sampleDalLabel },
                  ] as const
                ).map((item) => {
                  const selected = sampleScenario === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleSelectSample(item.id)}
                      className={`rounded-xl border p-4 text-left text-sm transition-colors ${
                        selected
                          ? 'border-[#C97852] bg-[#EBD8C4]/45 text-[#3D3029] font-semibold'
                          : 'border-[#EBD8C4] bg-white hover:bg-[#FAF5ED] text-[#49372D]'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </section>

        {/* Recipe & Language Details */}
        <section className="rounded-2xl border border-[#EBD8C4] bg-white p-6 space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label
                htmlFor="recipe-title"
                className="block text-sm font-medium text-[#3D3029] mb-1.5"
              >
                {t.record.recipeTitleLabel}
              </label>
              <input
                id="recipe-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={t.record.recipeTitlePlaceholder}
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
              />
            </div>

            <div>
              <label
                htmlFor="cook-name"
                className="block text-sm font-medium text-[#3D3029] mb-1.5"
              >
                {t.record.cookNameLabel}
              </label>
              <input
                id="cook-name"
                type="text"
                value={cookName}
                onChange={(e) => setCookName(e.target.value)}
                placeholder={t.record.cookNamePlaceholder}
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-4 py-2.5 text-sm text-[#3D3029] focus:border-[#C97852] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#C97852]/25 min-h-[44px]"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label
                htmlFor="output-language"
                className="block text-sm font-medium text-[#3D3029] mb-1.5"
              >
                {t.record.outputLanguageLabel}
              </label>
              <select
                id="output-language"
                required
                value={outputLanguage}
                onChange={(e) => {
                  languageTouchedRef.current = true;
                  setOutputLanguage(e.target.value as LanguageCode);
                }}
                className="w-full rounded-xl border border-[#EBD8C4] bg-[#FAF5ED]/50 px-3.5 py-2.5 text-sm text-[#3D3029] focus:border-[#C97852] focus:bg-white focus:outline-none min-h-[44px]"
              >
                {LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.code} value={opt.code}>
                    {opt.nativeLabel}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-xs text-[#49372D]/70">{t.record.outputLanguageHint}</p>
            </div>
          </div>

          {/* Processing Mode Disclosure */}
          <div className="border-t border-[#EBD8C4] pt-5 space-y-2.5">
            <p className="text-sm font-medium text-[#3D3029]">{t.record.analysisModeLabel}</p>
            <div className="space-y-2">
              {demoAllowed && (
                <label className="flex items-start gap-2.5 text-sm text-[#49372D] cursor-pointer">
                  <input
                    type="radio"
                    name="processing-mode"
                    checked={processingMode === 'demo' || sourceTab === 'sample'}
                    onChange={() => setProcessingMode('demo')}
                    className="mt-1 accent-[#C97852]"
                  />
                  <span>{t.record.modeDemoLabel}</span>
                </label>
              )}

              {sourceTab !== 'sample' && (
                <label
                  className={`flex items-start gap-2.5 text-sm ${
                    aiAvailable ? 'text-[#49372D] cursor-pointer' : 'text-[#49372D]/70 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="radio"
                    name="processing-mode"
                    disabled={!aiAvailable}
                    checked={processingMode === 'ai' && aiAvailable}
                    onChange={() => setProcessingMode('ai')}
                    className="mt-1 accent-[#C97852]"
                  />
                  <span>
                    {aiAvailable ? t.record.modeAwsLabel : t.record.modeAwsNotConfigured}
                  </span>
                </label>
              )}
            </div>
          </div>

          {formError && (
            <div
              role="alert"
              className="rounded-xl border border-[#B9684C]/40 bg-[#B9684C]/10 px-4 py-3 text-sm text-[#3D3029] flex items-start gap-2.5"
            >
              <AlertCircle className="h-4 w-4 text-[#B9684C] shrink-0 mt-0.5" />
              <span>{formError}</span>
            </div>
          )}

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={isValidatingVideo || isSubmitting}
              className="rounded-xl bg-[#C97852] hover:bg-[#B9684C] disabled:opacity-60 text-white font-semibold text-sm px-6 py-3 transition-colors min-h-[46px]"
            >
              {isValidatingVideo ? t.record.validatingLabel : t.record.submitButton}
            </button>
          </div>
        </section>
      </form>
    </div>
  );
};

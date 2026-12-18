export type LanguageCode = 'en' | 'ta' | 'hi';

export type SpokenLanguageCode = LanguageCode | 'unknown';

export type RecipeCategory =
  | 'sweets'
  | 'curries'
  | 'soups'
  | 'beverages'
  | 'breakfast'
  | 'other';

export type QuantityStatus = 'known' | 'estimated' | 'unknown' | 'human_confirmed';

export interface LocalizedText {
  en: string;
  ta: string;
  hi: string;
}

export type AuthMode = 'cognito' | 'demo';

export interface User {
  id: string;
  fullName: string;
  email: string;
  emailVerified?: boolean;
  authMode: AuthMode;
  createdAt: string;
  preferences: {
    interfaceLanguage: LanguageCode;
    spokenLanguage: LanguageCode;
    recipeLanguage: LanguageCode;
  };
}

export interface AuthSession {
  token: string;
  idToken?: string;
  accessToken?: string;
  authMode: AuthMode;
  user: User;
  rememberMe: boolean;
  expiresAt: string;
}

export interface CookingEvent {
  id: string;
  timestamp: string;
  originalSpeech: string;
  spokenLanguage: SpokenLanguageCode;
  translations: LocalizedText;
  visualObservation: LocalizedText;
  ingredient: LocalizedText;
  cookingAction: LocalizedText;
  evidence: LocalizedText;
  quantityStatus: QuantityStatus;
  humanConfirmedQuantity?: string;
  hasConflict?: boolean;
  conflictNote?: LocalizedText;
}

export interface IngredientItem {
  id: string;
  name: LocalizedText;
  quantity: LocalizedText;
  originalAiQuantity?: LocalizedText;
  quantityStatus: QuantityStatus;
  evidenceTimestamp: string;
  humanConfirmedBy?: string;
  hasConflict?: boolean;
}

export interface RecipeStep {
  id: string;
  stepNumber: number;
  instruction: LocalizedText;
  visualCue: LocalizedText;
  evidenceTimestamp: string;
  quantityConfidence: QuantityStatus;
  originalAiInstruction?: LocalizedText;
  humanConfirmedNote?: string;
  isVariation?: boolean;
  hasConflict?: boolean;
  conflictNote?: LocalizedText;
}

export interface ClarificationItem {
  id: string;
  ingredientId: string;
  stepId?: string;
  aiObservation: LocalizedText;
  question: LocalizedText;
  answer?: string;
  answeredAt?: string;
  status: 'pending' | 'human_confirmed';
}

export interface AskDadiQaItem {
  id: string;
  question: string;
  answer: string;
  sufficientEvidence: boolean;
  citedTimestamps: string[];
  evidenceSummary?: string;
  askedAt: string;
}

export interface Recipe {
  id: string;
  sessionId?: string;
  recipeId?: string;
  title: LocalizedText;
  cookName: string;
  storyNote: LocalizedText;
  category: RecipeCategory;
  detectedCategory?: RecipeCategory;
  imageUrl: string;
  imageKey?: string;
  videoUrl?: string;
  videoKey?: string;
  videoFileName?: string;
  durationSeconds?: number;
  spokenLanguage: SpokenLanguageCode;
  detectedLanguage?: SpokenLanguageCode;
  defaultRecipeLanguage: LanguageCode;
  prepTimeMinutes: number;
  cookTimeMinutes: number;
  servings: number;
  isFavorite: boolean;
  isSample: boolean;
  analysisSource: 'simulated_demo' | 'multimodal_ai';
  createdAt: string;
  updatedAt: string;
  ownerId: string;
  ingredients: IngredientItem[];
  events: CookingEvent[];
  steps: RecipeStep[];
  clarifications: ClarificationItem[];
  qaHistory?: AskDadiQaItem[];
}

export type ProcessingStageKey =
  | 'video_uploaded'
  | 'audio_transcription'
  | 'visual_frame_analysis'
  | 'ingredient_identification'
  | 'cooking_action_recognition'
  | 'speech_action_sync'
  | 'recipe_generation';

export interface ProcessingStageState {
  key: ProcessingStageKey;
  status: 'pending' | 'active' | 'completed' | 'error';
  detail?: string;
}

export interface VideoDraftInput {
  title: string;
  cookName: string;
  outputLanguage: LanguageCode;
  videoFile?: File | null;
  videoPreviewUrl?: string;
  videoFileName?: string;
  durationSeconds?: number;
  useSampleScenario?: 'gajar_halwa' | 'paati_rasam' | 'dal_tadka';
  mode: 'demo' | 'ai';
}

export interface AwsSessionRecord {
  sessionId: string;
  userId: string;
  title: string;
  cookName: string;
  category?: RecipeCategory | null;
  detectedCategory?: RecipeCategory | null;
  spokenLanguage?: SpokenLanguageCode | null;
  detectedLanguage?: SpokenLanguageCode | null;
  outputLanguage: LanguageCode;
  fileName: string;
  contentType: string;
  fileSizeBytes: number;
  durationSeconds?: number;
  videoKey: string;
  videoUrl?: string;
  coverImageUrl?: string;
  status: 'awaiting_upload' | 'uploading' | 'processing' | 'completed' | 'failed';
  stage: ProcessingStageKey;
  progressPercent?: number;
  errorMessage?: string;
  executionArn?: string;
  createdAt: string;
  updatedAt: string;
}

export interface PresignedUploadResponse {
  sessionId: string;
  uploadUrl: string;
  s3Key: string;
  contentType: string;
  expiresInSeconds: number;
}

export interface SessionStatusResponse {
  sessionId: string;
  status: 'awaiting_upload' | 'uploading' | 'processing' | 'completed' | 'failed';
  stage: ProcessingStageKey;
  progressPercent: number;
  errorMessage?: string;
  updatedAt?: string;
}


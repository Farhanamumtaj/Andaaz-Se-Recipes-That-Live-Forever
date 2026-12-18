import { LanguageCode } from '../types/recipe';
import { TranslationDictionary } from './types';
import { en } from './en';
import { ta } from './ta';
import { hi } from './hi';

export const dictionaries: Record<LanguageCode, TranslationDictionary> = {
  en,
  ta,
  hi,
};

export function getDictionary(lang: LanguageCode): TranslationDictionary {
  return dictionaries[lang] || dictionaries.en;
}

export const LANGUAGE_OPTIONS: Array<{ code: LanguageCode; label: string; nativeLabel: string }> = [
  { code: 'en', label: 'English', nativeLabel: 'English' },
  { code: 'ta', label: 'Tamil', nativeLabel: 'தமிழ்' },
  { code: 'hi', label: 'Hindi', nativeLabel: 'हिन्दी' },
];

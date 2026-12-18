import React from 'react';
import { Globe } from 'lucide-react';
import { LANGUAGE_OPTIONS } from '../i18n';
import { LanguageCode } from '../types/recipe';

interface LanguageSelectorProps {
  value: LanguageCode;
  onChange: (lang: LanguageCode) => void;
  ariaLabel?: string;
  compact?: boolean;
}

export const LanguageSelector: React.FC<LanguageSelectorProps> = ({
  value,
  onChange,
  ariaLabel = 'Select language',
  compact = false,
}) => {
  return (
    <div
      className="inline-flex items-center gap-1 rounded-lg border border-[#EBD8C4] bg-white p-1"
      role="group"
      aria-label={ariaLabel}
    >
      {!compact && <Globe className="ml-1.5 h-3.5 w-3.5 text-[#719578] shrink-0" aria-hidden="true" />}
      {LANGUAGE_OPTIONS.map((option) => {
        const active = value === option.code;
        return (
          <button
            key={option.code}
            type="button"
            onClick={() => onChange(option.code)}
            className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 min-h-[32px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C97852] ${
              active
                ? 'bg-[#3D3029] text-white'
                : 'text-[#49372D] hover:bg-[#FAF5ED]'
            }`}
            aria-pressed={active}
          >
            {option.nativeLabel}
          </button>
        );
      })}
    </div>
  );
};

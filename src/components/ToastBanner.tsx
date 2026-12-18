import React, { useEffect } from 'react';
import { CheckCircle2, AlertCircle, X } from 'lucide-react';

export interface ToastMessage {
  id: string;
  type: 'success' | 'error';
  text: string;
}

interface ToastBannerProps {
  toast: ToastMessage | null;
  onDismiss: () => void;
}

export const ToastBanner: React.FC<ToastBannerProps> = ({ toast, onDismiss }) => {
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(onDismiss, 4000);
    return () => clearTimeout(timer);
  }, [toast, onDismiss]);

  if (!toast) return null;

  const isSuccess = toast.type === 'success';

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-20 md:bottom-6 right-4 md:right-6 z-50 max-w-sm rounded-xl border bg-white px-4 py-3 shadow-md flex items-start gap-3 border-[#EBD8C4]"
    >
      {isSuccess ? (
        <CheckCircle2 className="h-5 w-5 text-[#719578] shrink-0 mt-0.5" aria-hidden="true" />
      ) : (
        <AlertCircle className="h-5 w-5 text-[#B9684C] shrink-0 mt-0.5" aria-hidden="true" />
      )}
      <p className="text-sm text-[#3D3029] leading-snug flex-1">{toast.text}</p>
      <button
        type="button"
        onClick={onDismiss}
        className="text-[#49372D]/60 hover:text-[#3D3029] p-1 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#C97852]"
        aria-label="Dismiss notification"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
};

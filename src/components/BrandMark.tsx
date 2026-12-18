import React from 'react';

interface BrandMarkProps {
  className?: string;
}

export const BrandMark: React.FC<BrandMarkProps> = ({ className = 'w-8 h-8' }) => {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect width="36" height="36" rx="10" fill="#EBD8C4" />
      <path
        d="M9 19.5C9 24.4706 13.0294 28.5 18 28.5C22.9706 28.5 27 24.4706 27 19.5H9Z"
        fill="#C97852"
      />
      <path
        d="M7 19.5H29"
        stroke="#3D3029"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <path
        d="M14.5 14.5C14.5 12.5 16 11.5 16 9.5"
        stroke="#719578"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
      <path
        d="M19.5 14.5C19.5 12.5 21 11.5 21 9.5"
        stroke="#719578"
        strokeWidth="1.6"
        strokeLinecap="round"
      />
    </svg>
  );
};

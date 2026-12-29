import React, { useState } from 'react';

interface PandaImageProps {
  src: string;
  alt: string;
  className?: string;
}

export const PandaImage: React.FC<PandaImageProps> = ({ src, alt, className = '' }) => {
  const [failed, setFailed] = useState(false);

  if (failed) {
    return (
      <div
        className={`flex flex-col items-center justify-center bg-[#EEF3EC] text-[#1C2420] p-4 ${className}`}
        role="img"
        aria-label={alt}
      >
        <svg viewBox="0 0 120 120" className="w-16 h-16" fill="none" aria-hidden="true">
          <circle cx="34" cy="36" r="14" fill="#1C2420" />
          <circle cx="86" cy="36" r="14" fill="#1C2420" />
          <ellipse cx="60" cy="64" rx="38" ry="33" fill="#FFFFFF" stroke="#1C2420" strokeWidth="4" />
          <ellipse cx="45" cy="61" rx="9" ry="11" fill="#1C2420" />
          <ellipse cx="75" cy="61" rx="9" ry="11" fill="#1C2420" />
          <circle cx="46" cy="59" r="3" fill="#FFFFFF" />
          <circle cx="74" cy="59" r="3" fill="#FFFFFF" />
          <ellipse cx="60" cy="70" rx="5" ry="3.5" fill="#1C2420" />
          <path d="M53 77C56 81 64 81 67 77" stroke="#1C2420" strokeWidth="3.5" strokeLinecap="round" />
        </svg>
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={className}
    />
  );
};

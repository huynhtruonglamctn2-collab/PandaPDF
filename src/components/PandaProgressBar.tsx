import React from 'react';

interface PandaProgressBarProps {
  /** Progress value from 0 to 100 */
  percent: number;
  /** Descriptive task text shown below the bamboo bar */
  label?: string;
  /** Optional compact size for tighter inline panels */
  compact?: boolean;
  className?: string;
}

/**
 * Bamboo Panda Progress Bar:
 * Segmented bamboo track (0% stump -> 100% bamboo + document + star) with a
 * cheerful Panda holding a bamboo shoot riding smoothly along the leading edge
 * and a green speech-bubble percentage callout above its head.
 */
export const PandaProgressBar: React.FC<PandaProgressBarProps> = ({
  percent,
  label = 'Đang xử lý',
  compact = false,
  className = '',
}) => {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const displayPct = Math.round(clamped);
  const isRunning = displayPct > 0 && displayPct < 100;
  // Keep rider smoothly centered across the inner horizontal bamboo track
  const riderPct = clamped;
  const activeDots = displayPct >= 100 ? 5 : Math.max(1, Math.min(5, Math.ceil((displayPct / 100) * 5)));

  return (
    <div
      className={`w-full max-w-[520px] mx-auto select-none ${className}`}
      role="progressbar"
      aria-valuenow={displayPct}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={`${label} ${displayPct}%`}
    >
      {/* Visual Stage: Rider + Bamboo Track + Left/Right Endpoints */}
      <div className={`relative w-full ${compact ? 'pt-[88px] pb-1' : 'pt-[102px] pb-1.5'}`}>
        {/* Track Inner Span (aligns Panda rider with the horizontal bamboo stalk between 0% stump & 100% goal) */}
        <div className="relative mx-[30px] sm:mx-[38px]">
          {/* Moving Panda + Speech Bubble Callout */}
          <div
            className="absolute bottom-[10px] z-20 pointer-events-none transition-[left] duration-150 ease-out"
            style={{
              left: `${riderPct}%`,
              transform: 'translateX(-50%)',
            }}
          >
            <div className={`flex flex-col items-center ${isRunning ? 'panda-ride-bob' : ''}`}>
              {/* Green Speech Bubble with % + 2 Tiny Bamboo Leaves */}
              <div className="relative mb-1">
                <div
                  className={`relative rounded-xl bg-gradient-to-b from-[#55BE5C] to-[#3B9E4A] text-white font-display font-extrabold tabular-nums shadow-[0_6px_14px_-4px_rgba(45,138,68,0.45)] flex items-center justify-center leading-none ${
                    compact ? 'px-2.5 py-1 text-xs min-w-[48px]' : 'px-3 py-1.5 text-sm min-w-[56px]'
                  }`}
                >
                  <span>{displayPct}%</span>
                  {/* Two small decorative leaves tucked on top-right corner of the bubble */}
                  <svg
                    viewBox="0 0 24 22"
                    className="w-5 h-5 absolute -top-2.5 -right-2.5 pointer-events-none"
                    aria-hidden="true"
                  >
                    <path
                      d="M6 17 C6 9, 12 3, 18 2 C17 9, 13 15, 6 17 Z"
                      fill="#7DD36B"
                      stroke="#3D8C45"
                      strokeWidth="1.2"
                    />
                    <path
                      d="M8 18 C12 13, 18 10, 23 11 C19 16, 14 19, 8 18 Z"
                      fill="#5BBC59"
                      stroke="#3D8C45"
                      strokeWidth="1.1"
                    />
                  </svg>
                </div>
                {/* Speech bubble pointer triangle */}
                <div
                  aria-hidden="true"
                  className="w-2.5 h-2.5 bg-[#3B9E4A] rotate-45 mx-auto -mt-1.5 rounded-[2px]"
                />
              </div>

              {/* Cute Sitting Panda Holding Bamboo Shoot */}
              <svg
                viewBox="0 0 92 84"
                className={`${compact ? 'w-[64px] h-[58px]' : 'w-[76px] h-[70px]'} drop-shadow-[0_4px_6px_rgba(24,62,38,0.16)]`}
                aria-hidden="true"
              >
                {/* Small tail */}
                <ellipse cx="22" cy="64" rx="5.5" ry="5" fill="#2B2E2C" />
                {/* Ears */}
                <circle cx="29" cy="18" r="8.5" fill="#2B2E2C" />
                <circle cx="29" cy="18" r="4" fill="#464A47" />
                <circle cx="62" cy="18" r="8.5" fill="#2B2E2C" />
                <circle cx="62" cy="18" r="4" fill="#464A47" />
                {/* Head */}
                <ellipse cx="45.5" cy="31" rx="22" ry="19" fill="#FFFFFF" stroke="#2B2E2C" strokeWidth="2.4" />
                {/* Eye patches */}
                <ellipse
                  cx="36.5"
                  cy="31"
                  rx="6.2"
                  ry="7.4"
                  transform="rotate(14 36.5 31)"
                  fill="#2B2E2C"
                />
                <ellipse
                  cx="54.5"
                  cy="31"
                  rx="6.2"
                  ry="7.4"
                  transform="rotate(-14 54.5 31)"
                  fill="#2B2E2C"
                />
                {/* Happy eyes */}
                <path
                  d="M33.5 31.2 Q36.8 27.6 39.8 31.2"
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
                <path
                  d="M51.2 31.2 Q54.4 27.6 57.5 31.2"
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
                {/* Rosy cheeks */}
                <ellipse cx="30" cy="37.5" rx="4.2" ry="2.3" fill="#F8B4B4" opacity="0.85" />
                <ellipse cx="61" cy="37.5" rx="4.2" ry="2.3" fill="#F8B4B4" opacity="0.85" />
                {/* Nose & happy mouth */}
                <ellipse cx="45.5" cy="35" rx="3.1" ry="2.1" fill="#2B2E2C" />
                <path
                  d="M41.5 38.2 Q45.5 44.5 49.8 38.2 Z"
                  fill="#D96B72"
                  stroke="#2B2E2C"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                />
                {/* Torso */}
                <path
                  d="M27 50 C25 65, 31 74, 46 74 C60 74, 65 65, 62 50 Z"
                  fill="#FFFFFF"
                  stroke="#2B2E2C"
                  strokeWidth="2.4"
                />
                {/* Shoulder band */}
                <path
                  d="M27 50 C34 45, 56 45, 62 50 C60 56, 52 57, 45 57 C36 57, 29 56, 27 50 Z"
                  fill="#2B2E2C"
                />
                {/* Diagonal Bamboo Shoot Held by Panda */}
                <g transform="rotate(28 60 50)">
                  <rect
                    x="57"
                    y="15"
                    width="7.2"
                    height="56"
                    rx="3.2"
                    fill="#67C35C"
                    stroke="#2E6B33"
                    strokeWidth="1.8"
                  />
                  <line x1="57" y1="30" x2="64.2" y2="30" stroke="#2E6B33" strokeWidth="1.6" />
                  <line x1="57" y1="45" x2="64.2" y2="45" stroke="#2E6B33" strokeWidth="1.6" />
                  <line x1="57" y1="60" x2="64.2" y2="60" stroke="#2E6B33" strokeWidth="1.6" />
                  {/* Leaves on held bamboo */}
                  <path
                    d="M64 31 C71 27, 77 28, 80 32 C74 35, 69 35, 64 31 Z"
                    fill="#78CF66"
                    stroke="#2E6B33"
                    strokeWidth="1.3"
                  />
                  <path
                    d="M64 36 C70 37, 75 41, 76 45 C71 44, 66 41, 64 36 Z"
                    fill="#5BB453"
                    stroke="#2E6B33"
                    strokeWidth="1.2"
                  />
                </g>
                {/* Left & Right Arms hugging the bamboo */}
                <ellipse
                  cx="35"
                  cy="55"
                  rx="9.5"
                  ry="5.5"
                  transform="rotate(20 35 55)"
                  fill="#2B2E2C"
                />
                <ellipse
                  cx="56"
                  cy="56"
                  rx="9"
                  ry="5.2"
                  transform="rotate(-18 56 56)"
                  fill="#2B2E2C"
                />
                {/* Feet resting on bamboo rail */}
                <ellipse
                  cx="34"
                  cy="73"
                  rx="8.5"
                  ry="6.2"
                  transform="rotate(-10 34 73)"
                  fill="#2B2E2C"
                />
                <circle cx="34" cy="73.5" r="2.2" fill="#5D514D" />
                <ellipse
                  cx="58"
                  cy="71.5"
                  rx="7.5"
                  ry="5.8"
                  transform="rotate(14 58 71.5)"
                  fill="#2B2E2C"
                />
                <circle cx="58" cy="72" r="2" fill="#5D514D" />
              </svg>
            </div>
          </div>

          {/* Horizontal Segmented Bamboo Track */}
          <div className="relative h-[22px] w-full flex items-center">
            {/* Unfilled pale mint bamboo rail */}
            <div className="w-full h-[14px] rounded-full bg-[#E1F1E6] border border-[#B5D6C0] overflow-hidden relative flex">
              {[0, 1, 2, 3, 4, 5, 6].map((seg) => (
                <div
                  key={seg}
                  className="flex-1 h-full border-r last:border-r-0 border-[#C3DFCC]/90 relative"
                >
                  <div className="absolute inset-x-1 top-[2px] h-[3px] rounded-full bg-white/50" />
                </div>
              ))}
            </div>

            {/* Filled lush bamboo green progress overlay */}
            <div
              className="absolute left-0 top-1/2 -translate-y-1/2 h-[14px] rounded-full overflow-hidden transition-[width] duration-150 ease-out shadow-[0_0_12px_rgba(67,176,84,0.42)]"
              style={{ width: `${clamped}%` }}
            >
              <div className="w-full h-full bg-gradient-to-b from-[#7AD46A] via-[#49AE55] to-[#2F8546] border border-[#2C723C]/50 rounded-full relative flex">
                {/* Bamboo node joints spaced consistently */}
                {[0, 1, 2, 3, 4, 5, 6].map((seg) => (
                  <div
                    key={seg}
                    className="flex-1 h-full border-r last:border-r-0 border-[#286B38]/40 relative"
                  >
                    <div className="absolute inset-x-1 top-[2px] h-[3px] rounded-full bg-[#B4EC9F]/60" />
                  </div>
                ))}
              </div>
            </div>

            {/* Small Decorative Sprouting Bamboo Leaves along the left-middle stalk */}
            {displayPct >= 18 && (
              <svg
                viewBox="0 0 36 32"
                className="w-7 h-7 absolute -top-5 left-[18%] pointer-events-none"
                aria-hidden="true"
              >
                <path
                  d="M10 29 C11 19, 16 11, 24 6 C21 15, 17 22, 10 29 Z"
                  fill="#66C25B"
                  stroke="#2F723B"
                  strokeWidth="1.2"
                />
                <path
                  d="M12 28 C18 22, 25 18, 33 17 C27 24, 20 27, 12 28 Z"
                  fill="#7BD26A"
                  stroke="#2F723B"
                  strokeWidth="1.2"
                />
              </svg>
            )}
          </div>
        </div>

        {/* Left 0% Upright Bamboo Stump */}
        <svg
          viewBox="0 0 46 52"
          className="w-9 h-10 sm:w-11 sm:h-12 absolute left-0 bottom-[2px] pointer-events-none"
          aria-hidden="true"
        >
          {/* Left & top tiny leaves */}
          <path d="M16 26 C8 22, 3 17, 2 12 C9 15, 14 20, 16 26 Z" fill="#6EC762" stroke="#2F723B" strokeWidth="1.3" />
          <path d="M29 19 C32 11, 38 6, 44 4 C41 11, 36 16, 29 19 Z" fill="#7BD36B" stroke="#2F723B" strokeWidth="1.3" />
          {/* Upright bamboo stump */}
          <path
            d="M17 16 L29 14 L32 45 C27 47, 21 47, 17 45 Z"
            fill="#8ED46E"
            stroke="#2F723B"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />
          <ellipse cx="23" cy="15" rx="6.2" ry="2.6" fill="#C9EBA5" stroke="#2F723B" strokeWidth="1.5" />
          <path d="M17 30 Q24 32 31 29" fill="none" stroke="#2F723B" strokeWidth="1.6" />
          {/* Grass tufts */}
          <path d="M11 45 L14 38 L17 45 M31 45 L35 39 L37 45" fill="#7AC862" stroke="#2F723B" strokeWidth="1.1" strokeLinejoin="round" />
        </svg>

        {/* Right 100% Bamboo Cluster + PDF Document + Gold Star */}
        <svg
          viewBox="0 0 56 62"
          className="w-11 h-12 sm:w-[54px] sm:h-[60px] absolute right-0 bottom-0 pointer-events-none"
          aria-hidden="true"
        >
          {/* Background bamboo stalks */}
          <rect x="23" y="10" width="6.5" height="44" rx="2.5" fill="#79CA64" stroke="#2F723B" strokeWidth="1.5" />
          <line x1="23" y1="24" x2="29.5" y2="24" stroke="#2F723B" strokeWidth="1.3" />
          <line x1="23" y1="38" x2="29.5" y2="38" stroke="#2F723B" strokeWidth="1.3" />
          <rect
            x="14"
            y="18"
            width="5.5"
            height="36"
            rx="2.2"
            transform="rotate(-8 16 36)"
            fill="#8AD474"
            stroke="#2F723B"
            strokeWidth="1.4"
          />
          {/* Leaves */}
          <path d="M22 20 C14 16, 8 11, 5 6 C13 9, 19 14, 22 20 Z" fill="#6EC660" stroke="#2F723B" strokeWidth="1.2" />
          <path d="M30 18 C37 13, 44 10, 50 9 C45 15, 38 19, 30 18 Z" fill="#7CD26A" stroke="#2F723B" strokeWidth="1.2" />
          {/* Crisp Document Sheet */}
          <g transform="rotate(6 34 40)">
            <path
              d="M23 26 L38 26 L44 32 L44 53 L23 53 Z"
              fill="#FFFFFF"
              stroke="#4F7968"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
            <path d="M38 26 L38 32 L44 32" fill="#DCEEE4" stroke="#4F7968" strokeWidth="1.4" strokeLinejoin="round" />
            <line x1="27" y1="35" x2="39" y2="35" stroke="#8EB8A4" strokeWidth="1.8" strokeLinecap="round" />
            <line x1="27" y1="40" x2="40" y2="40" stroke="#8EB8A4" strokeWidth="1.8" strokeLinecap="round" />
            <line x1="27" y1="45" x2="36" y2="45" stroke="#8EB8A4" strokeWidth="1.8" strokeLinecap="round" />
          </g>
          {/* Gold Star */}
          <path
            d="M44 41 L46.4 45.8 L51.7 46.5 L47.8 50.2 L48.8 55.4 L44 52.9 L39.2 55.4 L40.2 50.2 L36.3 46.5 L41.6 45.8 Z"
            fill="#FFCE45"
            stroke="#C47F17"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      {/* Endpoint 0% & 100% Labels */}
      <div className="flex items-center justify-between px-1.5 text-xs font-extrabold text-[#25603C] tabular-nums">
        <span>0%</span>
        <span>100%</span>
      </div>

      {/* Bottom Status Text & 5-Dot Rhythm */}
      <div className="mt-2.5 flex flex-col items-center gap-2 text-center">
        <p className="text-sm font-bold text-[#356D4A] tabular-nums">
          {label}... {displayPct}%
        </p>
        <div className="flex items-center justify-center gap-1.5" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((dot) => (
            <span
              key={dot}
              className={`w-2 h-2 rounded-full transition-all duration-200 ${
                dot < activeDots
                  ? 'bg-[#3FA853] scale-100 opacity-100'
                  : 'bg-[#BFE0C9] scale-90 opacity-65'
              }`}
            />
          ))}
        </div>
      </div>
    </div>
  );
};

interface PandaProgressOverlayProps {
  open: boolean;
  percent: number;
  label?: string;
  sublabel?: string;
}

export const PandaProgressOverlay: React.FC<PandaProgressOverlayProps> = ({
  open,
  percent,
  label = 'Đang xử lý',
  sublabel,
}) => {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[70] bg-[#122D1E]/30 backdrop-blur-[2px] flex items-center justify-center p-4">
      <div className="w-full max-w-[540px] rounded-3xl bg-[#FAFDF9]/98 border border-[#D4E7D9] shadow-[0_24px_64px_-16px_rgba(18,52,32,0.24)] px-5 py-6 sm:px-8 sm:py-8">
        <PandaProgressBar percent={percent} label={label} />
        {sublabel && (
          <p className="mt-2.5 text-center text-xs font-medium text-[#5A7464]">{sublabel}</p>
        )}
      </div>
    </div>
  );
};

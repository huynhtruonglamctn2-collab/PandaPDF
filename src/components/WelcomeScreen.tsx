import React, { useEffect, useRef, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { PANDA_ASSETS } from '../constants/assets';
import { PandaProgressBar } from './PandaProgressBar';

interface WelcomeScreenProps {
  onStart: () => void;
}

const WELCOME_RUN_MS = 1150; // Guaranteed >= 1s smooth Bamboo Panda run before entering workspace

export const WelcomeScreen: React.FC<WelcomeScreenProps> = ({ onStart }) => {
  const [imgError, setImgError] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startPercent, setStartPercent] = useState(0);
  const rafRef = useRef<number | null>(null);
  const doneTimerRef = useRef<number | null>(null);
  const onStartRef = useRef(onStart);
  onStartRef.current = onStart;

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      if (doneTimerRef.current !== null) window.clearTimeout(doneTimerRef.current);
    };
  }, []);

  const handleStartClick = () => {
    if (starting) return;
    setStarting(true);
    setStartPercent(2);
    const t0 = performance.now();

    const step = (now: number) => {
      const elapsed = now - t0;
      const linear = Math.min(1, elapsed / WELCOME_RUN_MS);
      // Smooth ease-out-in feel so the Panda glides naturally from 0% to 100%
      const eased = linear < 0.5 ? 2 * linear * linear : 1 - Math.pow(-2 * linear + 2, 2) / 2;
      const pct = Math.max(2, Math.round(eased * 100));
      setStartPercent(pct);

      if (linear < 1) {
        rafRef.current = requestAnimationFrame(step);
      } else {
        setStartPercent(100);
        doneTimerRef.current = window.setTimeout(() => {
          onStartRef.current();
        }, 120);
      }
    };

    rafRef.current = requestAnimationFrame(step);
  };

  const renderArtwork = (className: string) =>
    imgError ? (
      <div
        className={`${className} bg-gradient-to-b from-[#F4FBF6] to-[#DDEFE2] flex items-center justify-center`}
      >
        <img
          src={PANDA_ASSETS.icon}
          alt="PandaPDF"
          referrerPolicy="no-referrer"
          className="w-32 h-32 rounded-full object-cover shadow-md"
        />
      </div>
    ) : (
      <img
        src={PANDA_ASSETS.welcome}
        alt="Gấu trúc Panda quét tài liệu"
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        className={`${className} object-cover object-top select-none`}
      />
    );

  return (
    <div className="min-h-[100dvh] w-full bg-gradient-to-b from-[#FAFDFB] via-[#EFF8F1] to-[#E5F3E9] text-[#122D1E] flex flex-col overflow-x-hidden">
      {/* Mobile & Tablet Portrait Layout: Matches the vertical Panda welcome canvas */}
      <div className="lg:hidden min-h-[100dvh] w-full flex flex-col justify-between">
        {/* Top Illustration Zone (frames pure Panda + bamboo scene cleanly above built-in image footer) */}
        <div
          className={`relative w-full max-w-[520px] mx-auto aspect-[1512/1640] overflow-hidden shrink-0 transition-[max-height] duration-300 ${
            starting ? 'max-h-[46dvh]' : 'max-h-[58dvh]'
          }`}
        >
          {renderArtwork('w-full h-full')}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-[#EFF8F1] via-[#EFF8F1]/65 to-transparent"
          />
        </div>

        {/* Bottom Thumb-Zone Content & Primary Start Action / Bamboo Progress */}
        <div className="flex-1 w-full max-w-[460px] mx-auto px-5 sm:px-6 pt-2 pb-[max(2rem,env(safe-area-inset-bottom))] flex flex-col items-center justify-center text-center">
          {starting ? (
            <div className="w-full py-2">
              <PandaProgressBar
                percent={startPercent}
                label="Đang mở không gian làm việc"
                compact
              />
            </div>
          ) : (
            <>
              <p className="text-[13px] font-bold tracking-[0.06em] text-[#286B46]">
                Quét nhanh · Tiện lợi
              </p>

              <h1 className="font-display text-[34px] sm:text-[40px] font-extrabold leading-[1.12] tracking-tight text-[#122D1E] text-balance mt-2.5">
                Quét tài liệu
                <br />
                cùng Panda
              </h1>

              <p className="text-[15px] sm:text-base font-medium text-[#375142] mt-3.5 max-w-[30ch] leading-relaxed">
                Nhận diện OCR &amp; chuyển đổi PDF tức thì
              </p>

              <button
                type="button"
                onClick={handleStartClick}
                className="mt-7 w-full min-h-[56px] px-6 rounded-2xl bg-gradient-to-b from-[#2F9E5B] to-[#1E7C44] hover:from-[#298E51] hover:to-[#186A39] active:scale-[0.985] text-white font-display font-extrabold text-[17px] tracking-tight shadow-[0_12px_26px_-6px_rgba(24,105,57,0.45)] ring-1 ring-inset ring-white/20 flex items-center justify-center gap-2.5 transition-all cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#2F855A]"
              >
                <span>Bắt đầu</span>
                <ArrowRight className="w-5 h-5 stroke-[2.5] shrink-0" />
              </button>
            </>
          )}
        </div>
      </div>

      {/* Desktop 1440px-Grade Split Hero Layout */}
      <div className="hidden lg:grid lg:grid-cols-12 items-center gap-12 max-w-6xl mx-auto w-full min-h-[100dvh] px-12 py-10">
        <div className="lg:col-span-6 flex flex-col items-start text-left">
          <div className="flex items-center gap-3 mb-8">
            <span className="w-11 h-11 rounded-full overflow-hidden bg-white shadow-sm shrink-0 flex items-center justify-center">
              <img
                src={PANDA_ASSETS.icon}
                alt="PandaPDF"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover scale-[1.18]"
              />
            </span>
            <span className="font-display text-2xl font-extrabold tracking-tight text-[#122D1E] whitespace-nowrap">
              PandaPDF
            </span>
          </div>

          <p className="text-sm font-bold tracking-[0.06em] text-[#286B46]">
            Quét nhanh · Tiện lợi
          </p>

          <h1 className="font-display text-[clamp(2.75rem,4.2vw,3.75rem)] font-extrabold leading-[1.08] tracking-tight text-[#122D1E] text-balance mt-3">
            Quét tài liệu cùng Panda
          </h1>

          <p className="text-lg font-medium text-[#375142] mt-4 max-w-md leading-relaxed">
            Nhận diện OCR &amp; chuyển đổi PDF tức thì — nắn phẳng 4 góc, làm trắng giấy tự động và xử lý trọn bộ PDF ngay trên thiết bị.
          </p>

          {starting ? (
            <div className="mt-6 w-full max-w-[480px] rounded-3xl bg-white/85 border border-[#D4E8D9] px-5 py-5 shadow-[0_14px_36px_-14px_rgba(18,45,30,0.14)]">
              <PandaProgressBar
                percent={startPercent}
                label="Đang mở không gian làm việc"
                compact
              />
            </div>
          ) : (
            <button
              type="button"
              onClick={handleStartClick}
              className="mt-8 min-h-[56px] px-10 rounded-2xl bg-gradient-to-b from-[#2F9E5B] to-[#1E7C44] hover:from-[#298E51] hover:to-[#186A39] active:scale-[0.985] text-white font-display font-extrabold text-lg tracking-tight shadow-[0_14px_28px_-6px_rgba(24,105,57,0.42)] ring-1 ring-inset ring-white/20 inline-flex items-center justify-center gap-3 transition-all cursor-pointer whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-[#2F855A]"
            >
              <span>Bắt đầu</span>
              <ArrowRight className="w-5 h-5 stroke-[2.5] shrink-0" />
            </button>
          )}

          <div className="mt-8 flex items-center gap-2.5 text-sm text-[#4F685A] font-medium">
            <span>Quét camera tự bắt góc</span>
            <span aria-hidden="true">·</span>
            <span>Đọc PDF &amp; PPT</span>
            <span aria-hidden="true">·</span>
            <span>26 công cụ PDF</span>
          </div>
        </div>

        <div className="lg:col-span-6 flex items-center justify-end">
          <div className="relative w-full max-w-[500px] aspect-[1512/1640] rounded-[32px] overflow-hidden bg-white border border-[#D4E8D9] shadow-[0_24px_60px_-20px_rgba(18,45,30,0.16)]">
            {renderArtwork('w-full h-full')}
          </div>
        </div>
      </div>
    </div>
  );
};


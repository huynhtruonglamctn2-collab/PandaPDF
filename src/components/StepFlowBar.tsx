import React from 'react';
import { Check } from 'lucide-react';

export interface StepItem {
  id: number;
  label: string;
  shortLabel?: string;
  disabled?: boolean;
}

interface StepFlowBarProps {
  steps: StepItem[];
  currentStep: number;
  onStepClick?: (stepId: number) => void;
  tone?: 'light' | 'dark';
  compact?: boolean;
}

export const StepFlowBar: React.FC<StepFlowBarProps> = ({
  steps,
  currentStep,
  onStepClick,
  tone = 'light',
  compact = false,
}) => {
  const isDark = tone === 'dark';

  return (
    <nav
      aria-label="Tiến trình các bước"
      className={`w-full flex items-center justify-center ${compact ? 'py-1' : 'py-1.5'}`}
    >
      <ol className="flex items-center w-full max-w-xl min-w-0">
        {steps.map((step, index) => {
          const isCompleted = step.id < currentStep;
          const isCurrent = step.id === currentStep;
          const canClick = Boolean(onStepClick) && !step.disabled && !isCurrent;
          const isLast = index === steps.length - 1;

          return (
            <React.Fragment key={step.id}>
              <li className="shrink-0 min-w-0">
                <button
                  type="button"
                  disabled={!canClick}
                  onClick={() => canClick && onStepClick?.(step.id)}
                  aria-current={isCurrent ? 'step' : undefined}
                  className={`group flex items-center gap-1 sm:gap-1.5 rounded-xl px-1 sm:px-1.5 py-1 transition-colors whitespace-nowrap ${
                    compact ? 'min-h-[32px]' : 'min-h-[36px] sm:min-h-[38px]'
                  } ${
                    canClick
                      ? isDark
                        ? 'cursor-pointer hover:bg-white/10'
                        : 'cursor-pointer hover:bg-[#EEF3EC]'
                      : 'cursor-default'
                  }`}
                >
                  <span
                    className={`flex items-center justify-center rounded-full font-mono text-[10px] sm:text-[11px] font-bold shrink-0 transition-colors ${
                      compact ? 'w-5 h-5' : 'w-5 h-5 sm:w-6 sm:h-6'
                    } ${
                      isCompleted
                        ? 'bg-[#2F855A] text-white'
                        : isCurrent
                        ? isDark
                          ? 'bg-[#4ADE80] text-[#0B0D0C]'
                          : 'bg-[#1C2420] text-white'
                        : isDark
                        ? step.disabled
                          ? 'bg-white/10 text-white/35'
                          : 'bg-white/18 text-white/80 group-hover:bg-white/25'
                        : step.disabled
                        ? 'bg-[#EEF3EC] text-[#9AA89F]'
                        : 'bg-[#E6F4EC] text-[#246A47] group-hover:bg-[#2F855A] group-hover:text-white'
                    }`}
                  >
                    {isCompleted ? <Check className="w-3 h-3 stroke-[2.8]" /> : step.id}
                  </span>

                  <span
                    className={`text-[11px] sm:text-xs transition-colors whitespace-nowrap ${
                      isCurrent
                        ? isDark
                          ? 'font-extrabold text-white'
                          : 'font-extrabold text-[#1C2420]'
                        : isCompleted
                        ? isDark
                          ? 'font-semibold text-[#86EFAC] group-hover:text-white'
                          : 'font-semibold text-[#246A47] group-hover:text-[#1C2420]'
                        : isDark
                        ? step.disabled
                          ? 'font-medium text-white/35'
                          : 'font-semibold text-white/70 group-hover:text-white'
                        : step.disabled
                        ? 'font-medium text-[#9AA89F]'
                        : 'font-semibold text-[#56655C] group-hover:text-[#1C2420]'
                    }`}
                  >
                    {step.shortLabel ? (
                      <>
                        <span className="sm:hidden">{step.shortLabel}</span>
                        <span className="hidden sm:inline">{step.label}</span>
                      </>
                    ) : (
                      step.label
                    )}
                  </span>
                </button>
              </li>

              {!isLast && (
                <li aria-hidden="true" className="flex-1 mx-0.5 sm:mx-2 min-w-[8px] sm:min-w-[14px]">
                  <div
                    className={`h-[2px] w-full rounded-full transition-colors ${
                      step.id < currentStep
                        ? 'bg-[#2F855A]'
                        : isDark
                        ? 'bg-white/15'
                        : 'bg-[#DCE5D9]'
                    }`}
                  />
                </li>
              )}
            </React.Fragment>
          );
        })}
      </ol>
    </nav>
  );
};

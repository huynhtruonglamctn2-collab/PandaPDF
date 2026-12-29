import React, { useState } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={install}
        className={`inline-flex items-center justify-center gap-2 rounded-xl bg-[#2F855A] text-white font-semibold hover:bg-[#246A47] active:scale-[0.98] transition-all whitespace-nowrap shrink-0 min-h-[44px] ${
          compact ? 'px-3.5 py-2 text-xs' : 'px-4 py-2.5 text-sm w-full sm:w-auto'
        }`}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>Cài ra màn hình chính</span>
      </button>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={() => setShowGuide(true)}
        className={`inline-flex items-center justify-center gap-2 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] font-semibold hover:bg-[#EEF3EC] active:scale-[0.98] transition-all whitespace-nowrap shrink-0 min-h-[44px] ${
          compact ? 'px-3.5 py-2 text-xs' : 'px-4 py-2.5 text-sm w-full sm:w-auto'
        }`}
      >
        <Smartphone className="w-4 h-4 text-[#2F855A] shrink-0" />
        <span>{isIOS ? 'Cài lên iPhone' : 'Cài ứng dụng điện thoại'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => setShowGuide(false)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-6 border border-[#E2EAE0] animate-sheet-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4">
              <h3 className="text-lg font-extrabold text-[#1C2420]">
                Cài PandaPDF lên điện thoại
              </h3>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Đóng"
                className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#56655C] hover:bg-[#EEF3EC]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-sm text-[#435249] leading-relaxed">
              {isIOS ? (
                <>
                  <p>1. Nhấn vào biểu tượng <strong>Chia sẻ (Share)</strong> ở thanh dưới cùng của trình duyệt Safari.</p>
                  <p>2. Cuộn xuống và chọn <strong>Thêm vào Màn hình chính (Add to Home Screen)</strong>.</p>
                  <p>3. Nhấn <strong>Thêm</strong> — PandaPDF sẽ chạy toàn màn hình và dùng được ngoại tuyến.</p>
                </>
              ) : (
                <>
                  <p>1. Mở trình đơn trình duyệt (biểu tượng <strong>3 chấm</strong> góc trên bên phải Chrome / Edge).</p>
                  <p>2. Chọn <strong>Cài đặt ứng dụng</strong> hoặc <strong>Thêm vào màn hình chính</strong>.</p>
                  <p>3. Mở PandaPDF ngay từ màn hình chính điện thoại để quét tài liệu bất cứ lúc nào.</p>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-6 w-full min-h-[44px] rounded-xl bg-[#1C2420] text-white text-sm font-semibold hover:bg-[#2F3B35] transition-colors"
            >
              Đã hiểu
            </button>
          </div>
        </div>
      )}
    </>
  );
};

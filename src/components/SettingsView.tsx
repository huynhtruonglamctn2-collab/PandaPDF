import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  CloudDownload,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  PenTool,
  RefreshCw,
  Trash2,
  Type,
  Upload,
} from 'lucide-react';
import { PANDA_ASSETS } from '../constants/assets';
import {
  UpdateCheckResult,
  applyAppUpdate,
  checkForAppUpdate,
  getCurrentBuildInfo,
} from '../lib/appUpdater';
import {
  exportStandaloneAppHtml,
  verifyHtmlExportPassword,
} from '../lib/exportAppHtml';
import {
  BUILTIN_FONT_CATALOG,
  CustomStoredFont,
  addCustomFontFiles,
  ensureFontLoaded,
  getCustomFontsSnapshot,
  getFontCssStack,
  getLoadedCatalogCount,
  preloadAllCatalogFonts,
  removeCustomFont,
  subscribeFontChanges,
} from '../lib/fontManager';
import { PDF_DPI_OPTIONS, getTargetPixelsForPage } from '../lib/pdfEngine';
import { formatBytes } from '../lib/storage';
import {
  FilterPreset,
  PageSizeOption,
  PdfDpiOption,
  SavedSignature,
  UserPreferences,
} from '../types';
import { PandaImage } from './PandaImage';
import { PandaProgressBar } from './PandaProgressBar';
import { PWAInstallButton } from './PWAInstallButton';
import { SignaturePadModal } from './SignaturePadModal';

interface SettingsViewProps {
  preferences: UserPreferences;
  signatures: SavedSignature[];
  docCount: number;
  totalBytes: number;
  onUpdatePreferences: (next: UserPreferences) => void;
  onSaveSignature: (sig: SavedSignature) => void;
  onDeleteSignature: (id: string) => void;
  onClearLibrary: () => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  preferences,
  signatures,
  docCount,
  totalBytes,
  onUpdatePreferences,
  onSaveSignature,
  onDeleteSignature,
  onClearLibrary,
}) => {
  const [showSigPad, setShowSigPad] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [htmlPassword, setHtmlPassword] = useState('');
  const [showHtmlPass, setShowHtmlPass] = useState(false);
  const [exportingHtml, setExportingHtml] = useState(false);
  const [htmlExportProgress, setHtmlExportProgress] = useState(0);
  const [htmlExportLabel, setHtmlExportLabel] = useState('Đang xuất file HTML');
  const [htmlExportError, setHtmlExportError] = useState<string | null>(null);
  const [htmlExportDone, setHtmlExportDone] = useState<string | null>(null);

  // Font Vault state
  const [customFonts, setCustomFonts] = useState<CustomStoredFont[]>(() => getCustomFontsSnapshot());
  const [loadedFontCount, setLoadedFontCount] = useState<number>(() => getLoadedCatalogCount());
  const [syncingFonts, setSyncingFonts] = useState(false);
  const [fontSyncProgress, setFontSyncProgress] = useState<{ done: number; total: number } | null>(null);
  const [fontMessage, setFontMessage] = useState<string | null>(null);
  const [showFontList, setShowFontList] = useState(false);
  const fontInputRef = useRef<HTMLInputElement | null>(null);

  // App Update state
  const buildInfo = getCurrentBuildInfo();
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [applyingUpdate, setApplyingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState(0);
  const [updateProgressLabel, setUpdateProgressLabel] = useState('Đang cập nhật ứng dụng');
  const [updateCheckResult, setUpdateCheckResult] = useState<UpdateCheckResult | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);

  useEffect(() => {
    return subscribeFontChanges(() => {
      setCustomFonts(getCustomFontsSnapshot());
      setLoadedFontCount(getLoadedCatalogCount());
    });
  }, []);

  const handleSyncAllOnlineFonts = async () => {
    if (syncingFonts) return;
    setSyncingFonts(true);
    setFontMessage(null);
    setFontSyncProgress({ done: loadedFontCount, total: BUILTIN_FONT_CATALOG.length });
    try {
      const res = await preloadAllCatalogFonts((done, total) => {
        setFontSyncProgress({ done, total });
      });
      setLoadedFontCount(res.loaded);
      setFontMessage(`Đã tải & lưu đệm ${res.loaded}/${res.total} phông chữ tiếng Việt để đọc ngoại tuyến.`);
    } catch {
      setFontMessage('Không thể kết nối mạng để tải thêm phông chữ lúc này.');
    } finally {
      setSyncingFonts(false);
    }
  };

  const handleUploadCustomFonts = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;
    const added = await addCustomFontFiles(files);
    if (added.length > 0) {
      setFontMessage(`Đã nạp thêm ${added.length} phông chữ từ máy vào kho ngoại tuyến.`);
    } else {
      setFontMessage('Vui lòng chọn tệp phông chữ định dạng .TTF, .OTF hoặc .WOFF2.');
    }
  };

  const onlineLinks = [
    {
      key: 'pre',
      label: 'Link Chia sẻ / Dùng trực tiếp (Pre)',
      url: 'https://ais-pre-glkimeteatbyqqc67j3445-173658385491.asia-northeast1.run.app',
    },
    {
      key: 'dev',
      label: 'Link Phát triển / Thử nghiệm (Dev)',
      url: 'https://ais-dev-glkimeteatbyqqc67j3445-173658385491.asia-northeast1.run.app',
    },
  ];

  const handleCopyLink = (key: string, url: string) => {
    navigator.clipboard.writeText(url).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2200);
  };

  const handleExportHtmlApp = async (e: React.FormEvent) => {
    e.preventDefault();
    setHtmlExportError(null);
    setHtmlExportDone(null);

    const valid = await verifyHtmlExportPassword(htmlPassword);
    if (!valid) {
      setHtmlExportError('Mật khẩu không đúng. Vui lòng kiểm tra lại.');
      return;
    }

    setExportingHtml(true);
    setHtmlExportProgress(12);
    setHtmlExportLabel('Đang chuẩn bị gói HTML độc lập');
    try {
      const { filename, sizeBytes } = await exportStandaloneAppHtml((pct, label) => {
        setHtmlExportProgress(pct);
        setHtmlExportLabel(label);
      });
      setHtmlExportDone(`Đã xuất ${filename} (${formatBytes(sizeBytes)})`);
      setHtmlPassword('');
    } catch (err) {
      setHtmlExportError(
        err instanceof Error ? err.message : 'Không thể xuất tệp HTML lúc này.'
      );
    } finally {
      setExportingHtml(false);
      setHtmlExportProgress(0);
    }
  };

  const handleCheckUpdate = async () => {
    if (checkingUpdate || applyingUpdate) return;
    setCheckingUpdate(true);
    setUpdateError(null);
    try {
      const res = await checkForAppUpdate();
      setUpdateCheckResult(res);
    } catch {
      setUpdateError('Không thể kiểm tra cập nhật lúc này. Bạn có thể bấm "Cập nhật ngay" để tải lại bản mới.');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleApplyUpdate = async () => {
    if (applyingUpdate) return;
    setApplyingUpdate(true);
    setUpdateError(null);
    setUpdateProgress(12);
    setUpdateProgressLabel('Đang chuẩn bị cập nhật');
    try {
      await applyAppUpdate((pct, label) => {
        setUpdateProgress(pct);
        setUpdateProgressLabel(label);
      });
    } catch (err) {
      setApplyingUpdate(false);
      setUpdateProgress(0);
      setUpdateError(
        err instanceof Error ? err.message : 'Không thể cập nhật lúc này. Vui lòng thử lại.'
      );
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-3.5 items-start">
      {/* Primary Column (Top on Mobile): Everyday User Settings */}
      <div className="lg:col-span-6 space-y-3.5">
      {/* PWA Install Card */}
      <section className="bg-white border border-[#E2EAE0] rounded-2xl p-4 flex flex-col sm:flex-row items-center gap-3.5">
        <div className="w-12 h-12 rounded-full overflow-hidden bg-white shrink-0 flex items-center justify-center">
          <PandaImage
            src={PANDA_ASSETS.icon}
            alt="PandaPDF"
            className="w-full h-full object-cover scale-[1.18]"
          />
        </div>
        <h2 className="flex-1 text-base font-extrabold text-[#1C2420] text-center sm:text-left">
          Cài đặt PandaPDF lên điện thoại
        </h2>
        <div className="shrink-0 w-full sm:w-auto">
          <PWAInstallButton />
        </div>
      </section>

      {/* App Update & Cache Refresh Card */}
      <section className="bg-white border border-[#E2EAE0] rounded-2xl p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#E6F4EC] text-[#2F855A] flex items-center justify-center shrink-0 mt-0.5">
              <RefreshCw className={`w-4 h-4 ${checkingUpdate || applyingUpdate ? 'animate-spin' : ''}`} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center flex-wrap gap-2">
                <h3 className="text-sm font-extrabold text-[#1C2420]">Cập nhật phần mềm</h3>
                {updateCheckResult?.status === 'up-to-date' && (
                  <span className="px-2 py-0.5 rounded-full bg-[#E6F4EC] text-[#246A47] text-[10px] font-extrabold">
                    Đã là bản mới nhất
                  </span>
                )}
                {updateCheckResult?.status === 'update-available' && (
                  <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-extrabold">
                    Có bản mới
                  </span>
                )}
              </div>
              <p className="text-xs text-[#56655C] mt-0.5 leading-relaxed">
                Tải ngay phiên bản mới nhất sau khi có cập nhật mới. Toàn bộ tài liệu, sổ ghi chú, chữ ký và cài đặt vẫn được giữ nguyên.
              </p>
              <div className="mt-1 text-[11px] font-mono tabular-nums text-[#56655C]">
                Bản đang dùng: <span className="font-semibold text-[#1C2420]">{buildInfo.formattedTime}</span>
              </div>
            </div>
          </div>
        </div>

        {applyingUpdate ? (
          <div className="rounded-2xl bg-[#FAFDF9] border border-[#DCE8D8] px-3 py-3">
            <PandaProgressBar
              percent={updateProgress}
              label={updateProgressLabel}
              compact
            />
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={checkingUpdate}
              onClick={handleApplyUpdate}
              className={`min-h-[42px] px-4 rounded-xl text-xs font-bold active:scale-[0.98] disabled:opacity-60 inline-flex items-center justify-center gap-1.5 whitespace-nowrap flex-1 sm:flex-initial ${
                updateCheckResult?.status === 'up-to-date'
                  ? 'bg-[#EEF3EC] text-[#1C2420] hover:bg-[#E2EAE0]'
                  : 'bg-[#2F855A] text-white hover:bg-[#246A47]'
              }`}
            >
              <RefreshCw className="w-4 h-4" />
              <span>
                {updateCheckResult?.status === 'up-to-date' ? 'Làm mới bộ đệm' : 'Cập nhật ngay'}
              </span>
            </button>

            <button
              type="button"
              disabled={checkingUpdate}
              onClick={handleCheckUpdate}
              className="min-h-[42px] px-3.5 rounded-xl border border-[#DCE5D9] bg-[#FAFBF9] text-[#1C2420] text-xs font-semibold hover:bg-[#EEF3EC] disabled:opacity-60 inline-flex items-center justify-center gap-1.5 whitespace-nowrap flex-1 sm:flex-initial"
            >
              {checkingUpdate ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin text-[#2F855A]" />
                  <span>Đang kiểm tra...</span>
                </>
              ) : (
                <span>Kiểm tra bản mới</span>
              )}
            </button>
          </div>
        )}

        {updateCheckResult && !applyingUpdate && (
          <div
            className={`rounded-xl border px-3 py-2.5 text-xs font-semibold leading-relaxed ${
              updateCheckResult.status === 'update-available'
                ? 'bg-[#E6F4EC] border-[#2F855A]/45 text-[#1B5E3A]'
                : updateCheckResult.status === 'up-to-date'
                ? 'bg-[#F2FBF6] border-[#2F855A]/25 text-[#246A47]'
                : 'bg-[#FEF6F4] border-[#F3D2CA] text-[#8C3B2B]'
            }`}
          >
            {updateCheckResult.message}
          </div>
        )}

        {updateError && !applyingUpdate && (
          <div className="rounded-xl bg-[#FEF6F4] border border-[#F3D2CA] px-3 py-2 text-xs font-semibold text-[#8C3B2B]">
            {updateError}
          </div>
        )}
      </section>

      {/* Default Scan & PDF Export Preferences */}
      <section className="bg-white border border-[#E2EAE0] rounded-2xl p-4 space-y-3.5">
        <h3 className="text-sm font-extrabold text-[#1C2420]">Cài đặt quét &amp; xuất PDF mặc định</h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Khổ giấy mặc định</span>
            <div className="grid grid-cols-4 gap-1.5">
              {(
                [
                  { id: 'a3', label: 'A3', hint: '297×420' },
                  { id: 'a4', label: 'A4', hint: '210×297' },
                  { id: 'a5', label: 'A5', hint: '148×210' },
                  { id: 'b4', label: 'B4', hint: '250×353' },
                  { id: 'b5', label: 'B5', hint: '176×250' },
                  { id: 'letter', label: 'Letter', hint: '216×279' },
                  { id: 'legal', label: 'Legal', hint: '216×356' },
                  { id: 'fit', label: 'Vừa ảnh', hint: 'Tự động' },
                ] as { id: PageSizeOption; label: string; hint: string }[]
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdatePreferences({ ...preferences, defaultPageSize: opt.id })}
                  className={`min-h-[44px] py-1 px-1 rounded-xl flex flex-col items-center justify-center ${
                    preferences.defaultPageSize === opt.id
                      ? 'bg-[#1C2420] text-white'
                      : 'bg-[#EEF3EC] text-[#1C2420]'
                  }`}
                >
                  <span className="text-xs font-bold leading-tight">{opt.label}</span>
                  <span
                    className={`text-[9px] font-mono leading-tight mt-0.5 ${
                      preferences.defaultPageSize === opt.id ? 'text-white/75' : 'text-[#56655C]'
                    }`}
                  >
                    {opt.hint}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Bộ lọc scan mặc định</span>
            <div className="grid grid-cols-2 gap-1.5">
              {(
                [
                  { id: 'whiten', label: 'Tự làm trắng' },
                  { id: 'magic', label: 'Magic Color Pro' },
                  { id: 'anti-glare', label: 'Khử chói bìa bóng' },
                  { id: 'ink-layer', label: 'Lớp xanh & đỏ' },
                  { id: 'stamp-sign', label: 'Rõ dấu & Chữ ký' },
                  { id: 'flat-clean', label: 'Flat Phẳng sạch' },
                  { id: 'bw', label: 'Trắng đen nét' },
                  { id: 'bw-bold', label: 'Đậm chữ hóa đơn' },
                  { id: 'gray-clean', label: 'Xám xóa nền' },
                  { id: 'original', label: 'Ảnh gốc' },
                ] as { id: FilterPreset; label: string }[]
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => onUpdatePreferences({ ...preferences, defaultFilter: f.id })}
                  className={`min-h-[38px] rounded-xl text-xs font-semibold ${
                    preferences.defaultFilter === f.id
                      ? 'bg-[#1C2420] text-white'
                      : 'bg-[#EEF3EC] text-[#1C2420]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Default DPI Density Selector */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#56655C]">
              Mật độ điểm ảnh (DPI) mặc định
            </span>
            {(() => {
              const px = getTargetPixelsForPage(
                preferences.defaultPageSize,
                'portrait',
                preferences.defaultDpi ?? 200
              );
              return px ? (
                <span className="text-[11px] font-mono tabular-nums text-[#2F855A] font-semibold">
                  {preferences.defaultPageSize.toUpperCase()} · {px.width}×{px.height} px
                </span>
              ) : (
                <span className="text-[11px] font-mono text-[#56655C]">Giữ nguyên độ nét ảnh</span>
              );
            })()}
          </div>
          <div className="grid grid-cols-4 gap-1.5">
            {PDF_DPI_OPTIONS.map((opt) => {
              const active = (preferences.defaultDpi ?? 200) === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() =>
                    onUpdatePreferences({ ...preferences, defaultDpi: opt.value as PdfDpiOption })
                  }
                  className={`min-h-[46px] py-1.5 px-1 rounded-xl flex flex-col items-center justify-center transition-colors ${
                    active ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                  }`}
                >
                  <span className="text-xs font-bold leading-tight tabular-nums">{opt.label}</span>
                  <span
                    className={`text-[9px] leading-tight mt-0.5 ${
                      active ? 'text-white/75' : 'text-[#56655C]'
                    }`}
                  >
                    {opt.hint}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        <label className="flex items-center gap-2.5 p-3 rounded-xl bg-[#F7F9F5] border border-[#E2EAE0] cursor-pointer">
          <input
            type="checkbox"
            checked={preferences.autoSaveToLibrary}
            onChange={(e) =>
              onUpdatePreferences({ ...preferences, autoSaveToLibrary: e.target.checked })
            }
            className="w-4 h-4 accent-[#2F855A]"
          />
          <span className="text-xs font-bold text-[#1C2420]">Tự động lưu vào Thư viện trên máy</span>
        </label>
      </section>

      {/* Saved Signatures Vault */}
      <section className="bg-white border border-[#E2EAE0] rounded-2xl p-4 space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-sm font-extrabold text-[#1C2420]">Kho chữ ký điện tử</h3>
          <button
            type="button"
            onClick={() => setShowSigPad(true)}
            className="min-h-[38px] px-3.5 rounded-xl bg-[#2F855A] text-white text-xs font-bold hover:bg-[#246A47] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <PenTool className="w-3.5 h-3.5" />
            <span>Tạo chữ ký</span>
          </button>
        </div>

        {signatures.length === 0 ? (
          <div className="rounded-xl border border-dashed border-[#C7D5C4] p-4 text-center text-xs text-[#56655C]">
            Chưa có chữ ký nào
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {signatures.map((sig) => (
              <div
                key={sig.id}
                className="rounded-2xl border border-[#E2EAE0] p-3 flex items-center justify-between gap-3 bg-[#FAFBF9]"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <img
                    src={sig.dataUrl}
                    alt={sig.name}
                    className="w-24 h-12 object-contain bg-white rounded-xl border border-[#EEF3EC] shrink-0"
                  />
                  <span className="text-sm font-bold text-[#1C2420] truncate">{sig.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteSignature(sig.id)}
                  aria-label="Xóa chữ ký"
                  className="min-h-[40px] min-w-[40px] rounded-xl text-[#8C3B2B] hover:bg-[#FEF6F4] flex items-center justify-center shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Online + Offline Font Vault */}
      <section className="bg-white border border-[#E2EAE0] rounded-2xl p-4 space-y-3">
        <input
          ref={fontInputRef}
          type="file"
          accept=".ttf,.otf,.woff,.woff2"
          multiple
          onChange={handleUploadCustomFonts}
          className="hidden"
        />
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-[#E6F4EC] text-[#2F855A] flex items-center justify-center shrink-0 mt-0.5">
              <Type className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-extrabold text-[#1C2420]">Kho phông chữ đọc &amp; sửa</h3>
              <p className="text-xs text-[#56655C] mt-0.5 leading-relaxed">
                Tự động tải online khi mở PDF/PPT ({loadedFontCount}/{BUILTIN_FONT_CATALOG.length} font Office &amp; tiếng Việt đã sẵn sàng
                {customFonts.length > 0 ? ` + ${customFonts.length} font từ máy` : ''}).
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={syncingFonts}
            onClick={handleSyncAllOnlineFonts}
            className="min-h-[42px] px-3.5 rounded-xl bg-[#2F855A] text-white text-xs font-bold hover:bg-[#246A47] active:scale-[0.98] disabled:opacity-60 inline-flex items-center justify-center gap-1.5 whitespace-nowrap flex-1 sm:flex-initial"
          >
            {syncingFonts ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>
                  Đang tải ({fontSyncProgress?.done ?? 0}/{fontSyncProgress?.total ?? BUILTIN_FONT_CATALOG.length})
                </span>
              </>
            ) : (
              <>
                <CloudDownload className="w-4 h-4" />
                <span>Tải sẵn toàn bộ {BUILTIN_FONT_CATALOG.length} font</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => fontInputRef.current?.click()}
            className="min-h-[42px] px-3.5 rounded-xl border border-[#DCE5D9] bg-[#FAFBF9] text-[#1C2420] text-xs font-semibold hover:bg-[#EEF3EC] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
          >
            <Upload className="w-4 h-4 text-[#2F855A]" />
            <span>Nạp thêm từ máy</span>
          </button>

          <button
            type="button"
            onClick={() => setShowFontList((v) => !v)}
            className="min-h-[42px] px-3 rounded-xl bg-[#EEF3EC] text-[#1C2420] text-xs font-semibold hover:bg-[#E2EAE0] inline-flex items-center gap-1 whitespace-nowrap"
          >
            <span>{showFontList ? 'Ẩn danh sách' : 'Xem font'}</span>
            {showFontList ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>

        {syncingFonts && fontSyncProgress && (
          <div className="w-full h-1.5 rounded-full bg-[#EEF3EC] overflow-hidden">
            <div
              className="h-full bg-[#2F855A] transition-all duration-300"
              style={{
                width: `${Math.round((fontSyncProgress.done / Math.max(1, fontSyncProgress.total)) * 100)}%`,
              }}
            />
          </div>
        )}

        {fontMessage && (
          <div className="rounded-xl bg-[#F2FBF6] border border-[#2F855A]/30 px-3 py-2 text-xs font-semibold text-[#246A47]">
            {fontMessage}
          </div>
        )}

        {customFonts.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-bold uppercase tracking-wide text-[#56655C]">
              Font đã nạp từ máy ({customFonts.length})
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {customFonts.map((cf) => (
                <div
                  key={cf.id}
                  className="rounded-xl border border-[#E2EAE0] bg-[#FAFBF9] px-3 py-2 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div
                      className="text-sm font-bold text-[#1C2420] truncate"
                      style={{ fontFamily: `"${cf.name}", sans-serif` }}
                    >
                      {cf.name}
                    </div>
                    <div className="text-[10px] text-[#56655C] font-mono tabular-nums truncate">
                      {formatBytes(cf.sizeBytes)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeCustomFont(cf.id)}
                    aria-label={`Xóa font ${cf.name}`}
                    className="min-h-[36px] min-w-[36px] rounded-lg text-[#8C3B2B] hover:bg-[#FEF6F4] flex items-center justify-center shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {showFontList && (
          <div className="max-h-64 overflow-y-auto rounded-xl border border-[#E2EAE0] bg-[#FAFBF9] p-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2">
            {BUILTIN_FONT_CATALOG.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => ensureFontLoaded(f.id)}
                className="text-left rounded-xl bg-white border border-[#EEF3EC] hover:border-[#2F855A]/50 px-3 py-2 transition-colors"
              >
                <div className="text-xs font-bold text-[#1C2420] truncate">{f.label}</div>
                <div
                  className="text-sm text-[#3B4A42] truncate mt-0.5"
                  style={{ fontFamily: getFontCssStack(f.id) }}
                >
                  Tiếng Việt chuẩn 123
                </div>
              </button>
            ))}
          </div>
        )}
      </section>
      </div>

      {/* Secondary Column: Storage & Advanced / Backup Tools */}
      <div className="lg:col-span-6 space-y-3.5">
      {/* Local Storage Summary */}
      <section className="bg-white border border-[#E2EAE0] rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-extrabold text-[#1C2420]">Bộ nhớ ngoại tuyến</h3>
          <p className="text-xs text-[#56655C] font-mono tabular-nums mt-0.5">
            {docCount} tệp · {formatBytes(totalBytes)}
          </p>
        </div>

        {docCount > 0 && (
          confirmClear ? (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={async () => {
                  await onClearLibrary();
                  setConfirmClear(false);
                }}
                className="min-h-[42px] px-4 rounded-xl bg-[#B91C1C] text-white text-xs font-bold"
              >
                Xác nhận xóa hết
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="min-h-[42px] px-3.5 rounded-xl bg-[#EEF3EC] text-xs font-semibold"
              >
                Hủy
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="min-h-[42px] px-4 rounded-xl border border-[#F3D2CA] text-[#8C3B2B] text-xs font-semibold hover:bg-[#FEF6F4] whitespace-nowrap"
            >
              Dọn sạch Thư viện
            </button>
          )
        )}
      </section>

      {/* Online App Links (Dev & Pre) */}
      <section className="bg-white border border-[#E2EAE0] rounded-2xl p-4 space-y-3">
        <h3 className="text-sm font-extrabold text-[#1C2420]">Link online phần mềm</h3>

        <div className="space-y-2.5">
          {onlineLinks.map((item) => (
            <div
              key={item.key}
              className="rounded-2xl border border-[#E2EAE0] bg-[#FAFBF9] p-3.5 sm:p-4 space-y-2.5"
            >
              <div className="text-xs font-bold text-[#1C2420]">{item.label}</div>
              <div className="flex flex-col sm:flex-row sm:items-center gap-2.5">
                <div className="flex-1 min-w-0 rounded-xl bg-white border border-[#DCE5D9] px-3 py-2.5 text-xs font-mono text-[#1C2420] break-all select-all">
                  {item.url}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => handleCopyLink(item.key, item.url)}
                    className="min-h-[42px] px-3.5 rounded-xl bg-[#2F855A] text-white text-xs font-bold hover:bg-[#246A47] inline-flex items-center justify-center gap-1.5 whitespace-nowrap flex-1 sm:flex-initial"
                  >
                    {copiedKey === item.key ? (
                      <>
                        <Check className="w-4 h-4" />
                        <span>Đã chép</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-4 h-4" />
                        <span>Sao chép</span>
                      </>
                    )}
                  </button>
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[42px] px-3.5 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-xs font-semibold hover:bg-[#EEF3EC] inline-flex items-center justify-center gap-1.5 whitespace-nowrap flex-1 sm:flex-initial"
                  >
                    <ExternalLink className="w-4 h-4 text-[#2F855A]" />
                    <span>Mở link</span>
                  </a>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Password-Protected Standalone HTML App Export */}
      <section className="bg-white border border-[#E2EAE0] rounded-2xl p-4 space-y-3">
        <div className="flex items-start gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-[#E6F4EC] text-[#2F855A] flex items-center justify-center shrink-0 mt-0.5">
            <Code2 className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-extrabold text-[#1C2420]">Xuất HTML ứng dụng</h3>
            <p className="text-xs text-[#56655C] mt-0.5 leading-relaxed">
              Đóng gói toàn bộ PandaPDF thành 1 tệp .HTML độc lập để sao lưu hoặc mở trực tiếp trên trình duyệt.
            </p>
          </div>
        </div>

        <form onSubmit={handleExportHtmlApp} className="space-y-2.5">
          <div className="flex flex-col sm:flex-row gap-2">
            <div className="relative flex-1">
              <Lock className="w-4 h-4 text-[#7E8D83] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showHtmlPass ? 'text' : 'password'}
                value={htmlPassword}
                onChange={(e) => {
                  setHtmlPassword(e.target.value);
                  if (htmlExportError) setHtmlExportError(null);
                }}
                placeholder="Nhập mật khẩu xuất HTML..."
                autoComplete="off"
                className="w-full min-h-[44px] rounded-xl border border-[#DCE5D9] bg-[#FAFBF9] pl-9 pr-10 text-sm text-[#1C2420] focus:outline-none focus:border-[#2F855A] focus:bg-white"
              />
              <button
                type="button"
                onClick={() => setShowHtmlPass((v) => !v)}
                aria-label={showHtmlPass ? 'Ẩn mật khẩu' : 'Hiện mật khẩu'}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg text-[#56655C] hover:bg-[#EEF3EC] flex items-center justify-center"
              >
                {showHtmlPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>

            <button
              type="submit"
              disabled={exportingHtml || !htmlPassword.trim()}
              className="min-h-[44px] px-4 rounded-xl bg-[#2F855A] text-white text-xs font-bold hover:bg-[#246A47] active:scale-[0.98] disabled:opacity-45 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
            >
              {exportingHtml ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Đang xuất...</span>
                </>
              ) : (
                <>
                  <Download className="w-4 h-4" />
                  <span>Xuất file HTML</span>
                </>
              )}
            </button>
          </div>

          {exportingHtml && (
            <div className="rounded-2xl bg-[#FAFDF9] border border-[#DCE8D8] px-3 py-3">
              <PandaProgressBar
                percent={htmlExportProgress}
                label={htmlExportLabel}
                compact
              />
            </div>
          )}

          {htmlExportError && (
            <div className="rounded-xl bg-[#FEF6F4] border border-[#F3D2CA] px-3 py-2 text-xs font-semibold text-[#8C3B2B]">
              {htmlExportError}
            </div>
          )}

          {htmlExportDone && (
            <div className="rounded-xl bg-[#F2FBF6] border border-[#2F855A]/30 px-3 py-2 text-xs font-semibold text-[#246A47] inline-flex items-center gap-1.5 w-full">
              <Check className="w-4 h-4 shrink-0" />
              <span className="truncate">{htmlExportDone}</span>
            </div>
          )}
        </form>
      </section>
      </div>

      <SignaturePadModal
        open={showSigPad}
        onClose={() => setShowSigPad(false)}
        onSave={onSaveSignature}
      />
    </div>
  );
};

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  CreditCard,
  Crop,
  FileCheck2,
  FolderOpen,
  GripVertical,
  LayoutGrid,
  RefreshCw,
  RotateCw,
  ScanText,
  Sparkles,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import {
  CORE_PAGE_STYLES,
  CorePageStyle,
  SUBMIT_PRESETS,
  ScanPageQuality,
  SubmitPresetId,
  corePageStyleOfFilter,
  getSubmitPreset,
} from '../lib/scanner';
import { FilterPreset, PageSizeOption, PdfDpiOption, ScanPage } from '../types';

export interface ScanPagesMatrixModalProps {
  open: boolean;
  pages: ScanPage[];
  activeIndex: number;
  qualityMap: Record<string, ScanPageQuality>;
  docTitle: string;
  pageSize: PageSizeOption;
  dpi: PdfDpiOption;
  quality: number;
  submitPreset: SubmitPresetId;
  searchablePdf: boolean;
  targetMaxMb: number;
  canUndo: boolean;
  isProcessing: boolean;
  onClose: () => void;
  onSelectPageForEdit: (index: number) => void;
  onOpenCropForPage: (index: number) => void;
  onRetakePage: (index: number) => void;
  onRotatePage: (index: number) => void;
  onDeletePage: (index: number) => void;
  onReorderPages: (fromIndex: number, toIndex: number) => void;
  onAddFromCamera: () => void;
  onAddFromNativeCamera: () => void;
  onAddFromGallery: () => void;
  onOpenIdCardMode: () => void;
  onUndo: () => void;
  onClearAll: () => void;
  onChangeDocTitle: (title: string) => void;
  onChangePageSize: (size: PageSizeOption) => void;
  onChangeDpi: (dpi: PdfDpiOption) => void;
  onChangeQuality: (quality: number) => void;
  onChangeSubmitPreset: (presetId: SubmitPresetId) => void;
  onApplyCoreStyleToAll: (filter: FilterPreset) => void;
  onChangeSearchablePdf: (v: boolean) => void;
  onChangeTargetMaxMb: (mb: number) => void;
  onProceedExport: () => void;
}

export const ScanPagesMatrixModal: React.FC<ScanPagesMatrixModalProps> = ({
  open,
  pages,
  activeIndex,
  qualityMap,
  docTitle,
  pageSize,
  dpi,
  quality,
  submitPreset,
  searchablePdf,
  targetMaxMb,
  canUndo,
  isProcessing,
  onClose,
  onSelectPageForEdit,
  onOpenCropForPage,
  onRetakePage,
  onRotatePage,
  onDeletePage,
  onReorderPages,
  onAddFromCamera,
  onAddFromNativeCamera,
  onAddFromGallery,
  onOpenIdCardMode,
  onUndo,
  onClearAll,
  onChangeDocTitle,
  onChangePageSize,
  onChangeDpi,
  onChangeQuality,
  onChangeSubmitPreset,
  onApplyCoreStyleToAll,
  onChangeSearchablePdf,
  onChangeTargetMaxMb,
  onProceedExport,
}) => {
  const [dragFromIdx, setDragFromIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const activePresetMeta = useMemo(() => getSubmitPreset(submitPreset), [submitPreset]);

  const activeCoreStyle: CorePageStyle | null = useMemo(() => {
    if (pages.length === 0) return 'color';
    const firstStyle = corePageStyleOfFilter(pages[0].filter);
    if (!firstStyle) return null;
    const allSame = pages.every((p) => corePageStyleOfFilter(p.filter) === firstStyle);
    return allSame ? firstStyle : firstStyle;
  }, [pages]);

  const flaggedCount = useMemo(() => {
    const minDpi = activePresetMeta.minSourceDpi ?? 150;
    return pages.filter((p) => {
      const q = qualityMap[p.id];
      if (!q) return false;
      const belowPresetDpi = q.sourceDpi > 0 && q.sourceDpi < minDpi;
      return !q.ok || belowPresetDpi;
    }).length;
  }, [pages, qualityMap, activePresetMeta.minSourceDpi]);

  if (!open) return null;

  const minPresetDpi = activePresetMeta.minSourceDpi ?? 150;

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0D100F] text-white flex flex-col overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Ma trận các trang đang scan"
    >
      {/* Top Workspace Header */}
      <header className="shrink-0 bg-[#141817] border-b border-white/10 px-3 sm:px-5 py-2.5 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[38px] px-3 rounded-xl bg-white/8 hover:bg-white/15 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
          >
            <X className="w-4 h-4" />
            <span>Quay lại</span>
          </button>
          <div className="min-w-0">
            <h2 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-2 truncate">
              <LayoutGrid className="w-4 h-4 text-[#4ADE80] shrink-0" />
              <span className="truncate">Các trang đã scan ({pages.length})</span>
            </h2>
            <p className="text-[11px] text-white/55 hidden sm:block">
              Chạm ảnh để chỉnh mép (nam châm tự hút góc) · Kéo thả để đổi thứ tự
            </p>
          </div>
        </div>

        {/* Top Action Toolbar (PDF Văn Phòng-style) */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={onAddFromCamera}
            className="min-h-[36px] px-2.5 sm:px-3 rounded-xl bg-[#2F855A] hover:bg-[#276749] text-white text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Chụp thêm</span>
          </button>
          <button
            type="button"
            onClick={onAddFromNativeCamera}
            title="Mở camera gốc điện thoại (siêu nét)"
            className="min-h-[36px] px-2.5 rounded-xl bg-white/8 hover:bg-white/15 text-[#86EFAC] text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span className="hidden md:inline">Camera gốc HD</span>
            <span className="md:hidden">HD</span>
          </button>
          <button
            type="button"
            onClick={onAddFromGallery}
            className="min-h-[36px] px-2.5 rounded-xl bg-white/8 hover:bg-white/15 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <FolderOpen className="w-3.5 h-3.5 text-[#4ADE80]" />
            <span className="hidden sm:inline">Thêm ảnh có sẵn</span>
            <span className="sm:hidden">Ảnh</span>
          </button>
          <button
            type="button"
            onClick={onOpenIdCardMode}
            className="min-h-[36px] px-2.5 rounded-xl bg-white/8 hover:bg-white/15 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition-colors"
          >
            <CreditCard className="w-3.5 h-3.5 text-[#4ADE80]" />
            <span className="hidden sm:inline">Căn cước 2 mặt</span>
            <span className="sm:hidden">CCCD</span>
          </button>
          <button
            type="button"
            disabled={!canUndo}
            onClick={onUndo}
            title="Hoàn tác thao tác gần nhất"
            className="min-h-[36px] px-2.5 rounded-xl bg-white/8 hover:bg-white/15 disabled:opacity-35 text-white text-xs font-semibold inline-flex items-center gap-1 transition-colors"
          >
            <Undo2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Hoàn tác</span>
          </button>
          <button
            type="button"
            disabled={pages.length === 0}
            onClick={() => setConfirmClearOpen(true)}
            className="min-h-[36px] px-2.5 rounded-xl bg-red-500/15 hover:bg-red-500/25 disabled:opacity-35 text-[#FCA5A5] text-xs font-semibold inline-flex items-center gap-1 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Xóa hết</span>
          </button>
        </div>
      </header>

      {/* Main Split Workspace: Left = Page Matrix Grid, Right = Sidebar Options */}
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row overflow-y-auto lg:overflow-hidden">
        {/* Left: Scanned Pages Matrix */}
        <div className="flex-1 min-h-0 lg:overflow-y-auto p-3 sm:p-5 space-y-3">
          {flaggedCount > 0 && (
            <div className="rounded-2xl border border-amber-400/35 bg-amber-500/12 px-3.5 py-2.5 flex items-start gap-2.5 text-xs text-amber-100">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <div>
                <span className="font-bold text-amber-300">
                  Có {flaggedCount} trang cần kiểm tra ("Nên chụp lại"):
                </span>{' '}
                ảnh hơi mờ, bị chói, thiếu sáng hoặc độ phân giải thật thấp hơn mức {minPresetDpi}{' '}
                DPI. Bạn có thể bấm <span className="font-bold">Chụp lại</span> ngay trên thẻ trang
                đó để thay thế tại chỗ.
              </div>
            </div>
          )}

          {pages.length === 0 ? (
            <div className="rounded-3xl border border-dashed border-white/15 bg-white/[0.03] p-10 text-center space-y-3">
              <p className="text-sm font-bold text-white/80">Chưa có trang nào trong phiên quét.</p>
              <div className="flex items-center justify-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={onAddFromCamera}
                  className="min-h-[40px] px-4 rounded-xl bg-[#2F855A] hover:bg-[#276749] text-white text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Camera className="w-4 h-4" />
                  Mở Camera Scan
                </button>
                <button
                  type="button"
                  onClick={onAddFromGallery}
                  className="min-h-[40px] px-4 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <FolderOpen className="w-4 h-4" />
                  Chọn ảnh có sẵn
                </button>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-4 gap-3 sm:gap-4">
              {pages.map((page, idx) => {
                const q = qualityMap[page.id];
                const extraLowDpi =
                  q && q.sourceDpi > 0 && q.sourceDpi < minPresetDpi && !q.issues.some((i) => i.code === 'lowres');
                const issues = q
                  ? extraLowDpi
                    ? [
                        ...q.issues,
                        {
                          code: 'lowres' as const,
                          label: `Dưới ${minPresetDpi} DPI`,
                          hint: `Ảnh thật khoảng ${q.sourceDpi} DPI, thấp hơn chuẩn ${minPresetDpi} DPI của mục "${activePresetMeta.label}".`,
                        },
                      ]
                    : q.issues
                  : [];
                const hasWarning = issues.length > 0;
                const isSelected = idx === activeIndex;
                const isDragTarget = dragOverIdx === idx && dragFromIdx !== null && dragFromIdx !== idx;

                return (
                  <div
                    key={page.id}
                    draggable
                    onDragStart={(e) => {
                      setDragFromIdx(idx);
                      e.dataTransfer.effectAllowed = 'move';
                      try {
                        e.dataTransfer.setData('text/plain', String(idx));
                      } catch {
                        /* ignore */
                      }
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      if (dragOverIdx !== idx) setDragOverIdx(idx);
                    }}
                    onDragLeave={() => {
                      if (dragOverIdx === idx) setDragOverIdx(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (dragFromIdx !== null && dragFromIdx !== idx) {
                        onReorderPages(dragFromIdx, idx);
                      }
                      setDragFromIdx(null);
                      setDragOverIdx(null);
                    }}
                    onDragEnd={() => {
                      setDragFromIdx(null);
                      setDragOverIdx(null);
                    }}
                    className={`group rounded-2xl bg-[#181D1B] border transition-all flex flex-col overflow-hidden ${
                      isDragTarget
                        ? 'border-[#4ADE80] ring-2 ring-[#4ADE80]/40 scale-[1.01]'
                        : isSelected
                        ? 'border-[#4ADE80]/80 shadow-lg shadow-[#2F855A]/15'
                        : hasWarning
                        ? 'border-amber-400/55'
                        : 'border-white/10 hover:border-white/25'
                    }`}
                  >
                    {/* Thumbnail Area: Click to open Crop/Corner Editor */}
                    <div className="relative aspect-[3/4] bg-[#0F1312] overflow-hidden">
                      <button
                        type="button"
                        onClick={() => onOpenCropForPage(idx)}
                        title="Chạm để chỉnh mép & 4 góc (có nam châm hút góc)"
                        className="w-full h-full block p-2 focus:outline-none"
                      >
                        <img
                          src={page.processedDataUrl}
                          alt={`Trang ${idx + 1}`}
                          draggable={false}
                          className="w-full h-full object-contain rounded-md bg-white shadow-sm"
                        />
                      </button>

                      {/* Page Number + Drag Grip */}
                      <div className="absolute top-2 left-2 flex items-center gap-1 rounded-lg bg-black/75 backdrop-blur-xs px-2 py-1 text-[11px] font-extrabold text-white cursor-grab active:cursor-grabbing">
                        <GripVertical className="w-3 h-3 text-white/60" />
                        <span className="tabular-nums">Trang {idx + 1}</span>
                      </div>

                      {/* Real Source DPI Pill */}
                      {q && q.sourceDpi > 0 && (
                        <span
                          title={`Độ phân giải thật đo trên ảnh gốc: ~${q.sourceDpi} DPI`}
                          className={`absolute top-2 right-2 rounded-lg px-1.5 py-0.5 text-[10px] font-mono font-bold tabular-nums backdrop-blur-xs ${
                            q.sourceDpi < minPresetDpi
                              ? 'bg-amber-500/90 text-black'
                              : 'bg-black/70 text-[#86EFAC]'
                          }`}
                        >
                          {q.sourceDpi} DPI
                        </span>
                      )}

                      {/* Quality Warning Banner ("Nên chụp lại") */}
                      {hasWarning && (
                        <div
                          title={issues.map((i) => `${i.label}: ${i.hint}`).join('\n')}
                          className="absolute inset-x-2 bottom-2 rounded-xl bg-amber-500/95 text-[#1A1300] px-2 py-1 text-[10px] font-extrabold flex items-center gap-1 shadow-md"
                        >
                          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">
                            Nên chụp lại · {issues.map((i) => i.label).join(', ')}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Per-Page Quick Action Row */}
                    <div className="p-2 border-t border-white/8 flex items-center justify-between gap-1 bg-[#141817]">
                      <div className="flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onOpenCropForPage(idx)}
                          title="Chỉnh 4 góc / mép giấy"
                          className="min-h-[30px] px-2 rounded-lg bg-[#2F855A]/20 hover:bg-[#2F855A]/35 text-[#86EFAC] text-[11px] font-bold inline-flex items-center gap-1"
                        >
                          <Crop className="w-3 h-3" />
                          <span>Mép</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => onSelectPageForEdit(idx)}
                          title="Mở trang này trong Studio bộ lọc"
                          className="min-h-[30px] px-2 rounded-lg bg-white/8 hover:bg-white/15 text-white/85 text-[11px] font-semibold"
                        >
                          Sửa
                        </button>
                      </div>

                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          onClick={() => onRetakePage(idx)}
                          title="Chụp lại trang này"
                          className="min-h-[30px] min-w-[30px] rounded-lg hover:bg-white/12 text-[#4ADE80] flex items-center justify-center"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onRotatePage(idx)}
                          title="Xoay 90°"
                          className="min-h-[30px] min-w-[30px] rounded-lg hover:bg-white/12 text-white/80 flex items-center justify-center"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDeletePage(idx)}
                          title="Xóa trang này"
                          className="min-h-[30px] min-w-[30px] rounded-lg hover:bg-red-500/20 text-[#FCA5A5] flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Quick Add Card at the end of the Matrix */}
              <div className="rounded-2xl border border-dashed border-white/20 bg-white/[0.02] aspect-[3/4] p-3 flex flex-col items-center justify-center gap-2 text-center">
                <button
                  type="button"
                  onClick={onAddFromCamera}
                  className="w-full py-2.5 rounded-xl bg-[#2F855A]/25 hover:bg-[#2F855A]/40 text-[#86EFAC] text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <Camera className="w-4 h-4" />
                  <span>Chụp thêm</span>
                </button>
                <button
                  type="button"
                  onClick={onAddFromGallery}
                  className="w-full py-2.5 rounded-xl bg-white/8 hover:bg-white/15 text-white/85 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors"
                >
                  <FolderOpen className="w-4 h-4" />
                  <span>Thêm ảnh</span>
                </button>
                <span className="text-[10px] text-white/45 px-1">
                  Tự lưu tạm trên máy · Không tải lên máy chủ
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Right Sidebar: "Tùy chọn trang" (PDF Văn Phòng-style) */}
        <aside className="w-full lg:w-[330px] xl:w-[350px] shrink-0 bg-[#141817] border-t lg:border-t-0 lg:border-l border-white/10 p-4 flex flex-col gap-4 lg:overflow-y-auto">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-extrabold text-white">Tùy chọn trang & xuất PDF</h3>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-[#2F855A]/25 text-[#86EFAC]">
              100% trên máy
            </span>
          </div>

          {/* 1. Nộp ở đâu (Submission Presets) */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-white/60">
              Nộp ở đâu
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              {SUBMIT_PRESETS.map((preset) => {
                const active = submitPreset === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    disabled={isProcessing}
                    onClick={() => onChangeSubmitPreset(preset.id)}
                    className={`rounded-xl px-2.5 py-2 text-left border transition-all ${
                      active
                        ? 'bg-[#2F855A]/25 border-[#4ADE80] text-white'
                        : 'bg-white/[0.04] border-white/10 text-white/80 hover:bg-white/[0.08]'
                    }`}
                  >
                    <div className="text-xs font-extrabold flex items-center justify-between gap-1">
                      <span className="truncate">{preset.label}</span>
                      {active && <Check className="w-3.5 h-3.5 text-[#4ADE80] shrink-0" />}
                    </div>
                    <div className="text-[10px] text-white/55 truncate mt-0.5">{preset.short}</div>
                  </button>
                );
              })}
            </div>
            <p className="text-[11px] text-white/55 leading-relaxed">{activePresetMeta.desc}</p>
          </div>

          {/* 2. Kiểu trang (4 Core Page Styles) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <label className="text-[11px] font-bold uppercase tracking-wider text-white/60">
                Kiểu trang (áp dụng tất cả)
              </label>
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {CORE_PAGE_STYLES.map((style) => {
                const active = activeCoreStyle === style.id;
                return (
                  <button
                    key={style.id}
                    type="button"
                    disabled={isProcessing || pages.length === 0}
                    onClick={() => onApplyCoreStyleToAll(style.filter)}
                    title={style.hint}
                    className={`min-h-[36px] rounded-xl px-1.5 text-xs font-bold border transition-all ${
                      active
                        ? 'bg-[#2F855A] border-[#4ADE80] text-white'
                        : 'bg-white/[0.04] border-white/10 text-white/80 hover:bg-white/[0.08]'
                    }`}
                  >
                    {style.label}
                  </button>
                );
              })}
            </div>
            {activeCoreStyle && (
              <p className="text-[11px] text-white/55">
                {CORE_PAGE_STYLES.find((s) => s.id === activeCoreStyle)?.hint}
              </p>
            )}
          </div>

          {/* 3. Khổ giấy & Chất lượng */}
          <div className="grid grid-cols-2 gap-2.5">
            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-white/60">
                Khổ giấy
              </label>
              <div className="grid grid-cols-2 gap-1">
                {(
                  [
                    { id: 'a4', label: 'A4' },
                    { id: 'fit', label: 'Vừa giấy' },
                  ] as { id: PageSizeOption; label: string }[]
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onChangePageSize(opt.id)}
                    className={`min-h-[34px] rounded-lg text-[11px] font-bold border transition-colors ${
                      pageSize === opt.id
                        ? 'bg-[#2F855A]/30 border-[#4ADE80] text-white'
                        : 'bg-white/[0.04] border-white/10 text-white/75 hover:bg-white/[0.08]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1">
              <label className="text-[11px] font-bold uppercase tracking-wider text-white/60">
                Chất lượng
              </label>
              <div className="grid grid-cols-2 gap-1">
                <button
                  type="button"
                  onClick={() => {
                    onChangeQuality(0.88);
                    onChangeDpi(dpi < 200 ? 200 : dpi);
                  }}
                  className={`min-h-[34px] rounded-lg text-[11px] font-bold border transition-colors ${
                    quality >= 0.8
                      ? 'bg-[#2F855A]/30 border-[#4ADE80] text-white'
                      : 'bg-white/[0.04] border-white/10 text-white/75 hover:bg-white/[0.08]'
                  }`}
                >
                  Cao ({dpi || 200})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChangeQuality(0.7);
                    onChangeDpi(150);
                  }}
                  className={`min-h-[34px] rounded-lg text-[11px] font-bold border transition-colors ${
                    quality < 0.8
                      ? 'bg-[#2F855A]/30 border-[#4ADE80] text-white'
                      : 'bg-white/[0.04] border-white/10 text-white/75 hover:bg-white/[0.08]'
                  }`}
                >
                  Nhẹ Zalo
                </button>
              </div>
            </div>
          </div>

          {/* 4. Dung lượng tối đa */}
          <div className="space-y-1.5">
            <label className="text-[11px] font-bold uppercase tracking-wider text-white/60">
              Dung lượng tối đa
            </label>
            <div className="grid grid-cols-4 gap-1.5">
              {[
                { mb: 0, label: 'Không giới hạn' },
                { mb: 2, label: '≤ 2 MB' },
                { mb: 5, label: '≤ 5 MB' },
                { mb: 10, label: '≤ 10 MB' },
              ].map((opt) => (
                <button
                  key={opt.mb}
                  type="button"
                  onClick={() => onChangeTargetMaxMb(opt.mb)}
                  className={`min-h-[34px] rounded-lg px-1 text-[11px] font-bold border transition-colors ${
                    targetMaxMb === opt.mb
                      ? 'bg-[#2F855A]/30 border-[#4ADE80] text-white'
                      : 'bg-white/[0.04] border-white/10 text-white/75 hover:bg-white/[0.08]'
                  }`}
                >
                  {opt.mb === 0 ? 'Tự do' : opt.label}
                </button>
              ))}
            </div>
          </div>

          {/* 5. Tìm và chép được chữ (On-device OCR layer) */}
          <label className="flex items-start gap-2.5 rounded-xl bg-white/[0.04] border border-white/10 p-2.5 cursor-pointer hover:bg-white/[0.07] transition-colors">
            <input
              type="checkbox"
              checked={searchablePdf}
              onChange={(e) => onChangeSearchablePdf(e.target.checked)}
              className="mt-0.5 w-4 h-4 accent-[#2F855A] rounded"
            />
            <div className="min-w-0">
              <div className="text-xs font-bold text-white flex items-center gap-1.5">
                <ScanText className="w-3.5 h-3.5 text-[#4ADE80]" />
                <span>Tìm và chép được chữ (OCR ẩn)</span>
              </div>
              <p className="text-[11px] text-white/55 mt-0.5">
                Nhúng lớp chữ tiếng Việt trực tiếp vào PDF để Ctrl+F và bôi đen copy chữ.
              </p>
            </div>
          </label>

          {/* 6. Tên file */}
          <div className="space-y-1">
            <label className="text-[11px] font-bold uppercase tracking-wider text-white/60">
              Tên file PDF
            </label>
            <div className="flex items-center rounded-xl bg-black/35 border border-white/12 px-3 focus-within:border-[#4ADE80]">
              <input
                type="text"
                value={docTitle}
                onChange={(e) => onChangeDocTitle(e.target.value)}
                placeholder="Scan_2026-12-31"
                className="w-full bg-transparent py-2 text-xs font-semibold text-white outline-none"
              />
              <span className="text-[11px] font-mono text-white/45">.pdf</span>
            </div>
          </div>

          {/* Primary Export CTA */}
          <button
            type="button"
            disabled={pages.length === 0 || isProcessing}
            onClick={onProceedExport}
            className="mt-auto min-h-[44px] w-full rounded-2xl bg-[#2F855A] hover:bg-[#276749] disabled:opacity-40 text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 shadow-lg shadow-[#2F855A]/25 transition-colors"
          >
            <FileCheck2 className="w-4 h-4" />
            <span>Tạo PDF ({pages.length} trang)</span>
          </button>
        </aside>
      </div>

      {/* Confirm Clear All Dialog */}
      {confirmClearOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setConfirmClearOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl bg-[#1B201E] border border-white/15 p-5 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="space-y-1">
              <h4 className="text-base font-extrabold text-white">Xóa hết {pages.length} trang đang scan?</h4>
              <p className="text-xs text-white/65">
                Toàn bộ ảnh tạm của phiên quét này trên máy sẽ bị xóa sạch để bắt đầu tài liệu mới.
              </p>
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmClearOpen(false)}
                className="min-h-[38px] px-4 rounded-xl bg-white/10 hover:bg-white/15 text-xs font-bold text-white"
              >
                Hủy
              </button>
              <button
                type="button"
                onClick={() => {
                  setConfirmClearOpen(false);
                  onClearAll();
                }}
                className="min-h-[38px] px-4 rounded-xl bg-red-600 hover:bg-red-700 text-xs font-bold text-white"
              >
                Xóa hết
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

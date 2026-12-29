import React, { useEffect, useRef, useState } from 'react';
import { PDF_DPI_OPTIONS, getTargetPixelsForPage, imagesToPdf } from '../lib/pdfEngine';
import {
  MarginOption,
  PageOrientation,
  PageSizeOption,
  PdfDpiOption,
  ScanPage,
  ToolId,
} from '../types';
import { PdfReviewStudio } from './PdfReviewStudio';

interface PdfExportPreviewModalProps {
  open: boolean;
  pages: ScanPage[];
  docTitle: string;
  pageSize: PageSizeOption;
  orientation: PageOrientation;
  margin: MarginOption;
  quality: number;
  dpi: PdfDpiOption;
  onChangeDocTitle: (v: string) => void;
  onChangePageSize: (v: PageSizeOption) => void;
  onChangeOrientation: (v: PageOrientation) => void;
  onChangeMargin: (v: MarginOption) => void;
  onChangeQuality: (v: number) => void;
  onChangeDpi: (v: PdfDpiOption) => void;
  onBackToCapture?: () => void;
  onBackToEdit: (pageIndex?: number) => void;
  onBackToCropOriginal?: (pageIndex?: number) => void;
  onConfirmExport: (
    compiledBlob: Blob,
    cleanFileName: string,
    finalPageCount?: number,
    firstThumb?: string
  ) => Promise<void>;
  onSelectNextTool?: (
    nextToolId: ToolId,
    compiledBlob: Blob,
    cleanFileName: string,
    finalPageCount?: number,
    firstThumb?: string
  ) => Promise<void>;
}

export const PdfExportPreviewModal: React.FC<PdfExportPreviewModalProps> = ({
  open,
  pages,
  docTitle,
  pageSize,
  orientation,
  margin,
  quality,
  dpi,
  onChangeDocTitle,
  onChangePageSize,
  onChangeOrientation,
  onChangeMargin,
  onChangeQuality,
  onChangeDpi,
  onBackToCapture,
  onBackToEdit,
  onBackToCropOriginal,
  onConfirmExport,
  onSelectNextTool,
}) => {
  const [previewBlob, setPreviewBlob] = useState<Blob | null>(null);
  const [buildingPdf, setBuildingPdf] = useState(false);
  const [buildProgress, setBuildProgress] = useState(0);
  const [buildError, setBuildError] = useState<string | null>(null);
  const buildSeqRef = useRef(0);
  const docTitleRef = useRef(docTitle);
  docTitleRef.current = docTitle;

  useEffect(() => {
    if (!open || pages.length === 0) return;

    const seq = ++buildSeqRef.current;
    setBuildingPdf(true);
    setBuildProgress(10);
    setBuildError(null);

    const timer = window.setTimeout(async () => {
      try {
        const cleanName = (docTitleRef.current.trim() || 'Tai-lieu-PandaPDF').replace(/\.pdf$/i, '');
        const blob = await imagesToPdf(
          pages.map((p) => p.processedDataUrl),
          {
            pageSize,
            orientation,
            margin,
            quality,
            dpi,
            title: cleanName,
          },
          (p) => {
            if (seq === buildSeqRef.current) setBuildProgress(p);
          }
        );

        if (seq !== buildSeqRef.current) return;
        setBuildProgress(100);
        setPreviewBlob(blob);
      } catch {
        if (seq === buildSeqRef.current) {
          setBuildError('Không thể dựng bản xem trước PDF. Bạn hãy thử điều chỉnh lại tùy chọn.');
        }
      } finally {
        if (seq === buildSeqRef.current) {
          setBuildingPdf(false);
        }
      }
    }, 140);

    return () => window.clearTimeout(timer);
  }, [open, pages, pageSize, orientation, margin, quality, dpi]);

  if (!open) return null;

  return (
    <PdfReviewStudio
      open={open}
      sourceBlob={previewBlob}
      sourceBuilding={buildingPdf}
      sourceProgress={buildProgress}
      sourceError={buildError}
      filename={docTitle}
      onChangeFilename={onChangeDocTitle}
      optionsButtonLabel="Cỡ giấy"
      backEditLabel="Quay lại Bước 2: Chỉnh ảnh"
      backButtonLabel="Chỉnh ảnh"
      steps={[
        { id: 1, label: 'Chụp / Chọn ảnh', shortLabel: '1. Chụp' },
        { id: 2, label: 'Chỉnh & Lọc ảnh', shortLabel: '2. Chỉnh' },
        { id: 3, label: 'Xem & Công cụ tiếp theo', shortLabel: '3. Tiếp theo' },
      ]}
      currentStep={3}
      onStepClick={(stepId) => {
        if (stepId === 1) {
          onBackToCapture ? onBackToCapture() : onBackToEdit(0);
        } else if (stepId === 2) {
          onBackToEdit();
        }
      }}
      onBackToEdit={(pageIdx) => onBackToEdit(pageIdx)}
      onBackToCropOriginal={
        onBackToCropOriginal ? (pageIdx) => onBackToCropOriginal(pageIdx) : undefined
      }
      currentToolId="scan"
      onSelectNextTool={
        onSelectNextTool
          ? async (nextToolId, { blob, cleanFileName, pageCount, firstThumb }) => {
              await onSelectNextTool(nextToolId, blob, cleanFileName, pageCount, firstThumb);
            }
          : undefined
      }
      onConfirmExport={async ({ blob, cleanFileName, pageCount, firstThumb }) => {
        await onConfirmExport(blob, cleanFileName, pageCount, firstThumb);
      }}
      renderExtraOptions={() => (
        <div className="space-y-3.5">
          <div>
            <span className="block text-xs font-semibold text-white/65 mb-1.5">Khổ giấy</span>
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
                ] as const
              ).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onChangePageSize(opt.id)}
                  className={`min-h-[44px] py-1 px-1.5 rounded-xl flex flex-col items-center justify-center transition-colors ${
                    pageSize === opt.id
                      ? 'bg-[#2F855A] text-white'
                      : 'bg-white/8 text-white/80 hover:bg-white/15'
                  }`}
                >
                  <span className="text-xs font-bold leading-tight">{opt.label}</span>
                  <span
                    className={`text-[9px] font-mono leading-tight mt-0.5 ${
                      pageSize === opt.id ? 'text-white/85' : 'text-white/45'
                    }`}
                  >
                    {opt.hint}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-xs font-semibold text-white/65">
                Mật độ điểm ảnh (DPI)
              </span>
              {(() => {
                const px = getTargetPixelsForPage(pageSize, orientation, dpi);
                return px ? (
                  <span className="text-[10px] font-mono tabular-nums text-[#4ADE80]">
                    {px.width}×{px.height} px
                  </span>
                ) : (
                  <span className="text-[10px] font-mono text-white/50">Giữ nguyên ảnh</span>
                );
              })()}
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {PDF_DPI_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChangeDpi(opt.value)}
                  className={`min-h-[44px] py-1 px-1 rounded-xl flex flex-col items-center justify-center transition-colors ${
                    dpi === opt.value
                      ? 'bg-[#2F855A] text-white'
                      : 'bg-white/8 text-white/80 hover:bg-white/15'
                  }`}
                >
                  <span className="text-xs font-bold leading-tight tabular-nums">{opt.label}</span>
                  <span
                    className={`text-[9px] leading-tight mt-0.5 ${
                      dpi === opt.value ? 'text-white/85' : 'text-white/45'
                    }`}
                  >
                    {opt.hint}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <span className="block text-xs font-semibold text-white/65 mb-1.5">
              Chất lượng & Dung lượng
            </span>
            <div className="grid grid-cols-4 gap-1.5">
              {[
                { val: 0.6, label: 'Nhẹ' },
                { val: 0.8, label: 'Cân bằng' },
                { val: 0.9, label: 'Sắc nét' },
                { val: 0.96, label: 'Siêu nét HD' },
              ].map((q) => (
                <button
                  key={q.val}
                  type="button"
                  onClick={() => onChangeQuality(q.val)}
                  className={`min-h-[38px] px-1 rounded-xl text-[11px] sm:text-xs font-bold transition-colors ${
                    Math.abs(quality - q.val) < 0.03
                      ? 'bg-[#2F855A] text-white'
                      : 'bg-white/8 text-white/80 hover:bg-white/15'
                  }`}
                >
                  {q.label}
                </button>
              ))}
            </div>
          </div>

          {pageSize !== 'fit' && (
            <div className="space-y-3">
              <div>
                <span className="block text-xs font-semibold text-white/65 mb-1.5">Hướng giấy</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      { id: 'portrait', label: 'Dọc' },
                      { id: 'landscape', label: 'Ngang' },
                    ] as const
                  ).map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => onChangeOrientation(o.id)}
                      className={`min-h-[38px] rounded-xl text-xs font-bold ${
                        orientation === o.id
                          ? 'bg-[#2F855A] text-white'
                          : 'bg-white/8 text-white/80 hover:bg-white/15'
                      }`}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-xs font-semibold text-white/65">Khung giấy & Lề trang</span>
                  {margin === 'fill' && (
                    <span className="text-[10px] font-semibold text-[#4ADE80]">
                      Tràn kín theo 4 mép đã cắt
                    </span>
                  )}
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {(
                    [
                      { id: 'fill', label: 'Tràn khung' },
                      { id: 'none', label: 'Vừa khít' },
                      { id: 'small', label: 'Lề nhỏ' },
                      { id: 'normal', label: 'Lề vừa' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onChangeMargin(m.id)}
                      className={`min-h-[38px] px-1 rounded-xl text-[11px] sm:text-xs font-bold transition-colors ${
                        margin === m.id
                          ? 'bg-[#2F855A] text-white'
                          : 'bg-white/8 text-white/80 hover:bg-white/15'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    />
  );
};

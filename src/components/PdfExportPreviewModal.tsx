import React, { useEffect, useRef, useState } from 'react';
import { createWorker } from 'tesseract.js';
import {
  PDF_DPI_OPTIONS,
  SearchableOcrPageLayer,
  SearchableOcrWord,
  compressPdfToTargetSize,
  getTargetPixelsForPage,
  imagesToPdf,
} from '../lib/pdfEngine';
import { smartSuggestDocumentFromImage } from '../lib/smartNaming';
import { formatBytes } from '../lib/storage';
import {
  DocCategory,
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
  initialSearchablePdf?: boolean;
  initialTargetMaxMb?: number;
  onBackToCapture?: () => void;
  onBackToEdit: (pageIndex?: number) => void;
  onBackToCropOriginal?: (pageIndex?: number) => void;
  onConfirmExport: (
    compiledBlob: Blob,
    cleanFileName: string,
    finalPageCount?: number,
    firstThumb?: string,
    extraMeta?: { category?: DocCategory; ocrText?: string }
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
  initialSearchablePdf,
  initialTargetMaxMb,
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
  const [searchablePdf, setSearchablePdf] = useState(false);
  const [ocrStatusNote, setOcrStatusNote] = useState<string>('');
  const [targetMaxMb, setTargetMaxMb] = useState<number>(0); // 0 = auto/unlimited, 1 / 2 / 5 / 10 MB for e-Gov/Email
  const [targetNote, setTargetNote] = useState<string>('');
  const [smartNamingBusy, setSmartNamingBusy] = useState(false);
  const [smartNamingNote, setSmartNamingNote] = useState<string>('');
  const [suggestedCategory, setSuggestedCategory] = useState<DocCategory | undefined>(undefined);
  const [capturedOcrText, setCapturedOcrText] = useState<string>('');
  const ocrCacheRef = useRef<Map<string, SearchableOcrPageLayer>>(new Map());
  const buildSeqRef = useRef(0);
  const docTitleRef = useRef(docTitle);
  docTitleRef.current = docTitle;

  useEffect(() => {
    if (!open) return;
    if (typeof initialSearchablePdf === 'boolean') {
      setSearchablePdf(initialSearchablePdf);
    }
    if (typeof initialTargetMaxMb === 'number') {
      setTargetMaxMb(initialTargetMaxMb);
    }
  }, [open, initialSearchablePdf, initialTargetMaxMb]);

  const handleSmartAutoName = async () => {
    if (!pages[0] || smartNamingBusy) return;
    setSmartNamingBusy(true);
    setSmartNamingNote('Đang đọc tiêu đề đầu trang 1...');
    try {
      const suggestion = await smartSuggestDocumentFromImage(pages[0].processedDataUrl, (msg) =>
        setSmartNamingNote(msg)
      );
      onChangeDocTitle(suggestion.suggestedName);
      setSuggestedCategory(suggestion.suggestedCategory);
      if (suggestion.extractedText) {
        setCapturedOcrText((prev) => prev || suggestion.extractedText);
      }
      setSmartNamingNote(
        `Đã gợi ý: ${suggestion.suggestedName} · Thư mục "${suggestion.suggestedCategory}"`
      );
    } catch {
      setSmartNamingNote('Không đọc được tiêu đề đầu trang — bạn có thể tự nhập tên.');
    } finally {
      setSmartNamingBusy(false);
    }
  };

  useEffect(() => {
    if (!open || pages.length === 0) return;

    const seq = ++buildSeqRef.current;
    setBuildingPdf(true);
    setBuildProgress(10);
    setBuildError(null);
    setOcrStatusNote('');
    setTargetNote('');

    const timer = window.setTimeout(async () => {
      try {
        const cleanName = (docTitleRef.current.trim() || 'Tai-lieu-PandaPDF').replace(/\.pdf$/i, '');
        let ocrLayers: (SearchableOcrPageLayer | null)[] | undefined;

        if (searchablePdf) {
          ocrLayers = [];
          const missingIndices: number[] = [];
          pages.forEach((p, idx) => {
            const cached = ocrCacheRef.current.get(p.processedDataUrl);
            if (cached) {
              ocrLayers![idx] = cached;
            } else {
              ocrLayers![idx] = null;
              missingIndices.push(idx);
            }
          });

          if (missingIndices.length > 0) {
            if (seq === buildSeqRef.current) {
              setOcrStatusNote(`Đang chạy OCR nhận diện lớp chữ (${missingIndices.length} trang)...`);
            }
            const worker = await createWorker('vie+eng');
            try {
              for (let mi = 0; mi < missingIndices.length; mi++) {
                if (seq !== buildSeqRef.current) return;
                const pIdx = missingIndices[mi];
                const pageObj = pages[pIdx];
                setOcrStatusNote(`OCR lớp chữ tìm kiếm: trang ${pIdx + 1}/${pages.length}...`);
                const rec = await worker.recognize(pageObj.processedDataUrl);
                const imgW = Math.max(1, pageObj.width || 1000);
                const imgH = Math.max(1, pageObj.height || 1400);
                const rawWords: SearchableOcrWord[] = [];
                const blocks = (rec.data as { blocks?: { paragraphs?: { lines?: { words?: { text?: string; bbox?: { x0: number; y0: number; x1: number; y1: number } }[] }[] }[] }[] }).blocks || [];
                for (const blk of blocks) {
                  for (const para of blk.paragraphs || []) {
                    for (const line of para.lines || []) {
                      for (const w of line.words || []) {
                        if (!w.text?.trim() || !w.bbox) continue;
                        rawWords.push({
                          text: w.text.trim(),
                          x0: Math.max(0, Math.min(1, w.bbox.x0 / imgW)),
                          y0: Math.max(0, Math.min(1, w.bbox.y0 / imgH)),
                          x1: Math.max(0, Math.min(1, w.bbox.x1 / imgW)),
                          y1: Math.max(0, Math.min(1, w.bbox.y1 / imgH)),
                        });
                      }
                    }
                  }
                }
                if (rawWords.length === 0 && rec.data.text?.trim()) {
                  const lines = rec.data.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
                  const stepY = 0.86 / Math.max(1, lines.length);
                  lines.forEach((lineTxt, li) => {
                    rawWords.push({
                      text: lineTxt,
                      x0: 0.06,
                      y0: 0.07 + li * stepY,
                      x1: 0.94,
                      y1: 0.07 + (li + 0.8) * stepY,
                    });
                  });
                }
                const layer: SearchableOcrPageLayer = {
                  words: rawWords,
                  fullText: rec.data.text?.trim() || '',
                };
                ocrCacheRef.current.set(pageObj.processedDataUrl, layer);
                ocrLayers[pIdx] = layer;
                if (seq === buildSeqRef.current) {
                  setBuildProgress(12 + Math.round(((mi + 1) / missingIndices.length) * 48));
                }
              }
            } finally {
              await worker.terminate().catch(() => {});
            }
          }
          if (seq === buildSeqRef.current) {
            const totalWords = ocrLayers.reduce((s, l) => s + (l?.words.length || 0), 0);
            const joinedOcr = ocrLayers
              .map((l) => l?.fullText || '')
              .filter(Boolean)
              .join('\n\n');
            if (joinedOcr) setCapturedOcrText(joinedOcr);
            setOcrStatusNote(
              totalWords > 0
                ? `Đã nhúng lớp chữ tìm kiếm (${totalWords} từ — hỗ trợ Ctrl+F & bôi đen)`
                : 'Đã nhúng siêu dữ liệu OCR'
            );
          }
        }

        let blob = await imagesToPdf(
          pages.map((p) => p.processedDataUrl),
          {
            pageSize,
            orientation,
            margin,
            quality,
            dpi,
            title: cleanName,
            ocrLayers,
          },
          (p) => {
            if (seq === buildSeqRef.current) {
              const base = searchablePdf ? 60 : 10;
              const span = targetMaxMb > 0 ? 45 : searchablePdf ? 40 : 90;
              setBuildProgress(Math.min(92, base + Math.round((p / 100) * span)));
            }
          }
        );

        if (seq !== buildSeqRef.current) return;

        // Optional Target-Size e-Gov / Email compression (< 1MB / < 2MB / < 5MB)
        if (targetMaxMb > 0) {
          const targetBytes = Math.round(targetMaxMb * 1024 * 1024);
          if (blob.size > targetBytes * 0.96) {
            const comp = await compressPdfToTargetSize(
              blob,
              { targetBytes, allowGrayscaleFallback: true },
              (cp) => {
                if (seq === buildSeqRef.current) {
                  setBuildProgress(65 + Math.round(cp * 0.35));
                }
              }
            );
            if (seq !== buildSeqRef.current) return;
            blob = comp.blob;
            setTargetNote(
              `Đã ép vừa khít ${formatBytes(comp.outputBytes)} (< ${targetMaxMb} MB · ${comp.achievedDpi} DPI)`
            );
          } else {
            setTargetNote(`Tệp hiện ${formatBytes(blob.size)} — đã đạt sẵn chuẩn < ${targetMaxMb} MB!`);
          }
        }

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
  }, [open, pages, pageSize, orientation, margin, quality, dpi, searchablePdf, targetMaxMb]);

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
        await onConfirmExport(blob, cleanFileName, pageCount, firstThumb, {
          category: suggestedCategory,
          ocrText: capturedOcrText || undefined,
        });
      }}
      renderExtraOptions={() => (
        <div className="space-y-3.5">
          {/* Smart OCR Auto-Naming & Auto-Folder Suggestion */}
          <div className="rounded-2xl bg-[#2F855A]/15 border border-[#4ADE80]/30 p-3 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="block text-xs font-extrabold text-white">
                  Tự động đặt tên &amp; phân loại (OCR)
                </span>
                <span className="block text-[10px] text-white/70">
                  Đọc tiêu đề đầu trang (vd: Phiếu xuất kho, Hóa đơn, Hợp đồng) để đặt tên chuẩn
                </span>
              </div>
              <button
                type="button"
                disabled={smartNamingBusy || pages.length === 0}
                onClick={handleSmartAutoName}
                className="shrink-0 min-h-[36px] px-3 rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-white text-[11px] font-extrabold disabled:opacity-50"
              >
                {smartNamingBusy ? 'Đang đọc...' : '✨ Tự đặt tên'}
              </button>
            </div>
            {smartNamingNote && (
              <p className="text-[10px] font-semibold text-[#4ADE80] leading-snug">{smartNamingNote}</p>
            )}
          </div>

          {/* Target-Size e-Gov / Email Limit */}
          <div>
            <div className="flex items-center justify-between gap-2 mb-1.5">
              <span className="text-xs font-semibold text-white/65">
                Nén vừa dung lượng (Dịch vụ công / Email)
              </span>
              {targetNote && (
                <span className="text-[10px] font-semibold text-[#4ADE80] truncate">{targetNote}</span>
              )}
            </div>
            <div className="grid grid-cols-4 gap-1.5">
              {[
                { mb: 0, label: 'Tự do' },
                { mb: 1, label: '< 1 MB' },
                { mb: 2, label: '< 2 MB' },
                { mb: 5, label: '< 5 MB' },
              ].map((opt) => (
                <button
                  key={opt.mb}
                  type="button"
                  onClick={() => setTargetMaxMb(opt.mb)}
                  className={`min-h-[38px] px-1 rounded-xl text-[11px] font-bold transition-colors ${
                    targetMaxMb === opt.mb
                      ? 'bg-[#2F855A] text-white'
                      : 'bg-white/8 text-white/80 hover:bg-white/15'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>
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
          {/* Searchable PDF (Invisible OCR text layer) */}
          <div className="rounded-2xl bg-white/6 border border-white/12 p-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="block text-xs font-bold text-white">
                  PDF tìm kiếm chữ (Searchable PDF)
                </span>
                <span className="block text-[10px] text-white/60 leading-snug">
                  Nhúng lớp chữ OCR ẩn lên từng trang để Ctrl+F và copy chữ trực tiếp
                </span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={searchablePdf}
                onClick={() => setSearchablePdf((v) => !v)}
                className={`relative shrink-0 w-11 h-6 rounded-full transition-colors ${
                  searchablePdf ? 'bg-[#2F855A]' : 'bg-white/20'
                }`}
              >
                <span
                  className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                    searchablePdf ? 'translate-x-5' : 'translate-x-0'
                  }`}
                />
              </button>
            </div>
            {searchablePdf && ocrStatusNote && (
              <p className="text-[10px] font-semibold text-[#4ADE80] leading-snug">
                {ocrStatusNote}
              </p>
            )}
          </div>
        </div>
      )}
    />
  );
};

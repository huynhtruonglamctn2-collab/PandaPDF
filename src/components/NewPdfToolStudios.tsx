import React, { useEffect, useId, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Crop,
  Download,
  Eraser,
  FileSpreadsheet,
  FolderOpen,
  LayoutGrid,
  Loader2,
  Maximize2,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Upload,
} from 'lucide-react';
import { PDFDocument } from 'pdf-lib';
import {
  BlankPageAnalysisItem,
  convertPdfToDocx,
  cropPdfPages,
  detectBlankPdfPages,
  flattenPdfPages,
  getPdfPageCount,
  nupPdfPages,
  renderPdfPage,
  resizePdfPages,
} from '../lib/pdfEngine';
import { downloadBlob, formatBytes } from '../lib/storage';
import { SavedDocument } from '../types';
import { PandaProgressBar, PandaProgressOverlay } from './PandaProgressBar';

export interface NewPdfStudioProps {
  toolId:
    | 'crop-pdf'
    | 'nup-pdf'
    | 'pdf-to-word'
    | 'resize-pdf'
    | 'remove-blank-pages'
    | 'flatten-pdf';
  initialDoc?: SavedDocument | null;
  pickedDocEvent?: { doc: SavedDocument; slot: 'a' | 'b'; seq: number } | null;
  resetSeq?: number;
  onHasFileChange?: (hasFile: boolean) => void;
  onOpenLibPicker: (slot?: 'a' | 'b') => void;
  onResultPdf: (blob: Blob, filename: string, meta?: string) => void;
  onChainNextTool?: (blob: Blob, filename: string, extraNote?: string) => void;
  onNotify: (msg: string) => void;
}

interface LoadedPdf {
  name: string;
  blob: Blob;
  pageCount: number;
  sizeBytes: number;
}

export const NewPdfToolStudios: React.FC<NewPdfStudioProps> = ({
  toolId,
  initialDoc,
  pickedDocEvent,
  resetSeq = 0,
  onHasFileChange,
  onOpenLibPicker,
  onResultPdf,
  onNotify,
}) => {
  const inputUid = useId();
  const [pdfFile, setPdfFile] = useState<LoadedPdf | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusLabel, setStatusLabel] = useState('Đang xử lý tài liệu');

  // --- 1. Crop PDF state ---
  const [cropPageNum, setCropPageNum] = useState(1);
  const [cropPreviewUrl, setCropPreviewUrl] = useState<string | null>(null);
  const [cropBox, setCropBox] = useState({ left: 0.06, top: 0.06, right: 0.94, bottom: 0.94 });
  const [cropScope, setCropScope] = useState<'all' | 'current'>('all');
  const cropStageRef = useRef<HTMLDivElement | null>(null);
  const [cropDragHandle, setCropDragHandle] = useState<
    null | 'tl' | 'tr' | 'bl' | 'br' | 'l' | 'r' | 't' | 'b'
  >(null);

  // --- 2. N-up PDF state ---
  const [nupPerSheet, setNupPerSheet] = useState<2 | 4 | 6>(2);
  const [nupOrientation, setNupOrientation] = useState<'portrait' | 'landscape'>('landscape');
  const [nupPageSize, setNupPageSize] = useState<'a4' | 'letter'>('a4');
  const [nupBorders, setNupBorders] = useState(true);

  // --- 3. PDF -> Word (.docx) state ---
  const [docxUseOcr, setDocxUseOcr] = useState(true);
  const [docxResult, setDocxResult] = useState<{
    blob: Blob;
    filename: string;
    pageCount: number;
    ocrPagesUsed: number;
    totalChars: number;
  } | null>(null);

  // --- 4. Resize PDF state ---
  const [resizeTarget, setResizeTarget] = useState<'a4' | 'a3' | 'a5' | 'letter'>('a4');
  const [resizeOrientation, setResizeOrientation] = useState<'auto' | 'portrait' | 'landscape'>('auto');
  const [resizeMode, setResizeMode] = useState<'fit' | 'fill'>('fit');

  // --- 5. Remove Blank Pages state ---
  const [blankThreshold, setBlankThreshold] = useState(0.5); // % ink threshold
  const [blankItems, setBlankItems] = useState<BlankPageAnalysisItem[]>([]);
  const [blankDeleteSet, setBlankDeleteSet] = useState<Set<number>>(new Set());
  const [scanningBlanks, setScanningBlanks] = useState(false);

  // --- 6. Flatten PDF state ---
  const [flattenDpi, setFlattenDpi] = useState<150 | 200 | 300>(200);
  const [flattenQuality, setFlattenQuality] = useState<number>(0.9);

  const loadPdfBlob = async (blob: Blob, name: string) => {
    try {
      const count = await getPdfPageCount(blob);
      setPdfFile({
        name: name || 'Tai-lieu.pdf',
        blob,
        pageCount: count,
        sizeBytes: blob.size,
      });
      setCropPageNum(1);
      setDocxResult(null);
      setBlankItems([]);
      setBlankDeleteSet(new Set());
    } catch {
      onNotify('Không thể mở tệp PDF này. Vui lòng kiểm tra lại tệp.');
    }
  };

  useEffect(() => {
    if (initialDoc) {
      loadPdfBlob(initialDoc.blob, `${initialDoc.name}.pdf`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDoc?.id]);

  useEffect(() => {
    if (pickedDocEvent?.doc) {
      loadPdfBlob(pickedDocEvent.doc.blob, `${pickedDocEvent.doc.name}.pdf`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedDocEvent?.seq]);

  useEffect(() => {
    if (resetSeq > 0) {
      setPdfFile(null);
      setCropPreviewUrl(null);
      setDocxResult(null);
      setBlankItems([]);
      setBlankDeleteSet(new Set());
    }
  }, [resetSeq]);

  useEffect(() => {
    onHasFileChange?.(Boolean(pdfFile));
  }, [pdfFile, onHasFileChange]);

  // Render preview page for Crop PDF
  useEffect(() => {
    if (toolId !== 'crop-pdf' || !pdfFile) {
      setCropPreviewUrl(null);
      return;
    }
    let cancelled = false;
    renderPdfPage(pdfFile.blob, cropPageNum, 1.4)
      .then((res) => {
        if (!cancelled) setCropPreviewUrl(res.dataUrl);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [toolId, pdfFile, cropPageNum]);

  // Auto-scan pages when Remove Blank Pages tool loads a PDF
  useEffect(() => {
    if (toolId !== 'remove-blank-pages' || !pdfFile) return;
    let cancelled = false;
    setScanningBlanks(true);
    setProgress(8);
    detectBlankPdfPages(pdfFile.blob, blankThreshold, (p) => {
      if (!cancelled) setProgress(p);
    })
      .then((items) => {
        if (cancelled) return;
        setBlankItems(items);
        setBlankDeleteSet(new Set(items.filter((it) => it.inkPercent <= blankThreshold).map((it) => it.pageIndex)));
      })
      .catch(() => {
        if (!cancelled) onNotify('Không thể quét trang trắng cho tệp PDF này.');
      })
      .finally(() => {
        if (!cancelled) {
          setScanningBlanks(false);
          setProgress(0);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolId, pdfFile]);

  // Update auto-checked blank pages immediately when sensitivity slider moves
  const handleBlankThresholdChange = (nextVal: number) => {
    setBlankThreshold(nextVal);
    if (blankItems.length > 0) {
      setBlankDeleteSet(new Set(blankItems.filter((it) => it.inkPercent <= nextVal).map((it) => it.pageIndex)));
    }
  };

  // Interactive crop box pointer drag
  useEffect(() => {
    if (!cropDragHandle) return;
    const onMove = (e: PointerEvent) => {
      const box = cropStageRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0 || box.height <= 0) return;
      const nx = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width));
      const ny = Math.max(0, Math.min(1, (e.clientY - box.top) / box.height));
      const minGap = 0.1;

      setCropBox((prev) => {
        const next = { ...prev };
        if (cropDragHandle === 'l' || cropDragHandle === 'tl' || cropDragHandle === 'bl') {
          next.left = Math.min(prev.right - minGap, Math.max(0, nx));
        }
        if (cropDragHandle === 'r' || cropDragHandle === 'tr' || cropDragHandle === 'br') {
          next.right = Math.max(prev.left + minGap, Math.min(1, nx));
        }
        if (cropDragHandle === 't' || cropDragHandle === 'tl' || cropDragHandle === 'tr') {
          next.top = Math.min(prev.bottom - minGap, Math.max(0, ny));
        }
        if (cropDragHandle === 'b' || cropDragHandle === 'bl' || cropDragHandle === 'br') {
          next.bottom = Math.max(prev.top + minGap, Math.min(1, ny));
        }
        return next;
      });
    };
    const onUp = () => setCropDragHandle(null);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  }, [cropDragHandle]);

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    loadPdfBlob(f, f.name);
  };

  // === EXECUTE HANDLERS ===
  const runCropPdf = async () => {
    if (!pdfFile || busy) return;
    setBusy(true);
    setStatusLabel('Đang cắt lề PDF không giảm chất lượng');
    setProgress(12);
    try {
      const out = await cropPdfPages(
        pdfFile.blob,
        cropBox,
        cropScope === 'all' ? 'all' : [cropPageNum - 1],
        setProgress
      );
      const cleanName = pdfFile.name.replace(/\.pdf$/i, '');
      onResultPdf(
        out,
        `${cleanName}-cat-le.pdf`,
        cropScope === 'all'
          ? `Đã cắt lề toàn bộ ${pdfFile.pageCount} trang (giữ nguyên vector sắc nét)`
          : `Đã cắt lề trang ${cropPageNum}/${pdfFile.pageCount}`
      );
    } catch {
      onNotify('Không thể cắt lề tệp PDF này.');
    } finally {
      setBusy(false);
      setProgress(0);
    }
  };

  const runNupPdf = async () => {
    if (!pdfFile || busy) return;
    setBusy(true);
    setStatusLabel(`Đang gộp ${nupPerSheet} trang lên 1 tờ ${nupPageSize.toUpperCase()}`);
    setProgress(10);
    try {
      const out = await nupPdfPages(
        pdfFile.blob,
        {
          perSheet: nupPerSheet,
          orientation: nupOrientation,
          drawBorders: nupBorders,
          pageSize: nupPageSize,
        },
        setProgress
      );
      const cleanName = pdfFile.name.replace(/\.pdf$/i, '');
      const outSheets = Math.ceil(pdfFile.pageCount / nupPerSheet);
      onResultPdf(
        out,
        `${cleanName}-${nupPerSheet}trang-1to.pdf`,
        `Gộp ${pdfFile.pageCount} trang → ${outSheets} tờ ${nupPageSize.toUpperCase()} (${nupPerSheet} trang/tờ)`
      );
    } catch {
      onNotify('Không thể gộp nhiều trang lên 1 tờ cho tệp này.');
    } finally {
      setBusy(false);
      setProgress(0);
    }
  };

  const runPdfToDocx = async () => {
    if (!pdfFile || busy) return;
    setBusy(true);
    setStatusLabel('Đang phân tích cấu trúc chữ PDF...');
    setProgress(8);
    try {
      const cleanName = pdfFile.name.replace(/\.pdf$/i, '');
      const res = await convertPdfToDocx(
        pdfFile.blob,
        {
          useOcrFallback: docxUseOcr,
          title: cleanName,
          onStatus: (s) => setStatusLabel(s),
        },
        setProgress
      );
      const filename = `${cleanName}.docx`;
      setDocxResult({
        blob: res.blob,
        filename,
        pageCount: res.pageCount,
        ocrPagesUsed: res.ocrPagesUsed,
        totalChars: res.totalChars,
      });
      downloadBlob(res.blob, filename);
      onNotify(`Đã chuyển đổi và tải tệp Word ${filename}!`);
    } catch {
      onNotify('Không thể xuất tệp Word (.docx). Bạn hãy thử lại.');
    } finally {
      setBusy(false);
      setProgress(0);
    }
  };

  const runResizePdf = async () => {
    if (!pdfFile || busy) return;
    setBusy(true);
    setStatusLabel(`Đang chuẩn hóa khổ giấy sang ${resizeTarget.toUpperCase()}`);
    setProgress(10);
    try {
      const out = await resizePdfPages(
        pdfFile.blob,
        {
          targetSize: resizeTarget,
          orientation: resizeOrientation,
          mode: resizeMode,
        },
        setProgress
      );
      const cleanName = pdfFile.name.replace(/\.pdf$/i, '');
      onResultPdf(
        out,
        `${cleanName}-${resizeTarget.toUpperCase()}.pdf`,
        `Đã chuẩn hóa ${pdfFile.pageCount} trang về cùng khổ ${resizeTarget.toUpperCase()}`
      );
    } catch {
      onNotify('Không thể chuẩn hóa khổ giấy cho tệp này.');
    } finally {
      setBusy(false);
      setProgress(0);
    }
  };

  const runRemoveBlankPages = async () => {
    if (!pdfFile || busy) return;
    const keepIndices = blankItems
      .filter((it) => !blankDeleteSet.has(it.pageIndex))
      .map((it) => it.pageIndex);
    if (keepIndices.length === 0) {
      onNotify('Cần giữ lại ít nhất 1 trang trong tệp PDF!');
      return;
    }
    if (blankDeleteSet.size === 0) {
      onNotify('Chưa có trang nào được chọn để xóa.');
      return;
    }
    setBusy(true);
    setStatusLabel(`Đang loại bỏ ${blankDeleteSet.size} trang trắng...`);
    setProgress(25);
    try {
      const srcBuf = await pdfFile.blob.arrayBuffer();
      const srcDoc = await PDFDocument.load(srcBuf, { ignoreEncryption: true });
      const outDoc = await PDFDocument.create();
      outDoc.setProducer('PandaPDF');
      const copied = await outDoc.copyPages(srcDoc, keepIndices);
      copied.forEach((p) => outDoc.addPage(p));
      setProgress(82);
      const outBytes = await outDoc.save({ useObjectStreams: true });
      const outBlob = new Blob([outBytes as BlobPart], { type: 'application/pdf' });
      const cleanName = pdfFile.name.replace(/\.pdf$/i, '');
      setProgress(100);
      onResultPdf(
        outBlob,
        `${cleanName}-sach-trang-trang.pdf`,
        `Đã xóa ${blankDeleteSet.size} trang trắng · Còn lại ${keepIndices.length}/${pdfFile.pageCount} trang`
      );
    } catch {
      onNotify('Không thể xóa trang trắng. Bạn hãy thử lại.');
    } finally {
      setBusy(false);
      setProgress(0);
    }
  };

  const runFlattenPdf = async () => {
    if (!pdfFile || busy) return;
    setBusy(true);
    setStatusLabel(`Đang làm phẳng & khóa toàn bộ lớp (${flattenDpi} DPI)...`);
    setProgress(10);
    try {
      const out = await flattenPdfPages(
        pdfFile.blob,
        { dpi: flattenDpi, quality: flattenQuality },
        setProgress
      );
      const cleanName = pdfFile.name.replace(/\.pdf$/i, '');
      onResultPdf(
        out,
        `${cleanName}-da-lam-phang.pdf`,
        `Đã khóa phẳng ${pdfFile.pageCount} trang ở ${flattenDpi} DPI (chống sửa chữ ký/con dấu)`
      );
    } catch {
      onNotify('Không thể làm phẳng tệp PDF này.');
    } finally {
      setBusy(false);
      setProgress(0);
    }
  };

  // === UPLOAD GATE ===
  if (!pdfFile) {
    return (
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const f = e.dataTransfer.files?.[0];
          if (f) loadPdfBlob(f, f.name);
        }}
        className="bg-white border-2 border-dashed border-[#C7D5C4] rounded-2xl p-6 sm:p-8 text-center space-y-3"
      >
        <input
          id={inputUid}
          type="file"
          accept=".pdf,application/pdf"
          className="sr-only"
          onChange={handleFileInput}
        />
        <div className="w-12 h-12 rounded-2xl bg-[#E6F4EC] text-[#2F855A] flex items-center justify-center mx-auto">
          <Upload className="w-6 h-6" />
        </div>
        <div>
          <h3 className="text-base font-extrabold text-[#1C2420]">Chọn tệp PDF để bắt đầu</h3>
          <p className="text-xs text-[#56655C] mt-1">
            Xử lý hoàn toàn cục bộ trên thiết bị của bạn, không tải dữ liệu lên máy chủ ngoài.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
          <label
            htmlFor={inputUid}
            className="cursor-pointer min-h-[44px] px-5 rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors"
          >
            <Upload className="w-4 h-4" />
            <span>Tải PDF từ máy</span>
          </label>
          <button
            type="button"
            onClick={() => onOpenLibPicker('a')}
            className="min-h-[44px] px-4 rounded-xl bg-[#EEF3EC] hover:bg-[#E2EAE0] text-[#1C2420] text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors"
          >
            <FolderOpen className="w-4 h-4 text-[#2F855A]" />
            <span>Chọn từ Thư viện</span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <input
        id={inputUid}
        type="file"
        accept=".pdf,application/pdf"
        className="sr-only"
        onChange={handleFileInput}
      />

      <PandaProgressOverlay open={busy} percent={progress} label={statusLabel} />

      {/* File Info Strip */}
      <div className="bg-white border border-[#E2EAE0] rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-extrabold text-[#1C2420] truncate">{pdfFile.name}</p>
          <p className="text-xs text-[#56655C] font-mono tabular-nums">
            {pdfFile.pageCount} trang · {formatBytes(pdfFile.sizeBytes)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <label
            htmlFor={inputUid}
            className="cursor-pointer min-h-[36px] px-3 rounded-xl bg-[#EEF3EC] hover:bg-[#E2EAE0] text-xs font-bold text-[#1C2420] inline-flex items-center gap-1.5"
          >
            <Upload className="w-3.5 h-3.5 text-[#2F855A]" />
            <span>Đổi PDF</span>
          </label>
        </div>
      </div>

      {/* ============================================================
          1. CROP PDF MARGINS (Visual Drag Box)
         ============================================================ */}
      {toolId === 'crop-pdf' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-7 bg-white border border-[#E2EAE0] rounded-3xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-[#1C2420]">
                Kéo 4 góc hoặc cạnh xanh để chọn vùng giữ lại
              </span>
              {pdfFile.pageCount > 1 && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={cropPageNum <= 1}
                    onClick={() => setCropPageNum((p) => Math.max(1, p - 1))}
                    className="w-8 h-8 rounded-lg bg-[#EEF3EC] flex items-center justify-center disabled:opacity-40"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <span className="text-xs font-mono font-bold tabular-nums px-1">
                    {cropPageNum}/{pdfFile.pageCount}
                  </span>
                  <button
                    type="button"
                    disabled={cropPageNum >= pdfFile.pageCount}
                    onClick={() => setCropPageNum((p) => Math.min(pdfFile.pageCount, p + 1))}
                    className="w-8 h-8 rounded-lg bg-[#EEF3EC] flex items-center justify-center disabled:opacity-40"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </div>

            <div className="flex justify-center bg-[#181C1A] rounded-2xl p-3 sm:p-4 select-none touch-none">
              {cropPreviewUrl ? (
                <div ref={cropStageRef} className="relative inline-block max-w-full">
                  <img
                    src={cropPreviewUrl}
                    alt={`Trang ${cropPageNum}`}
                    draggable={false}
                    className="block max-h-[54dvh] w-auto object-contain rounded shadow-lg pointer-events-none"
                  />
                  {/* Shaded outside mask */}
                  <div
                    className="absolute inset-x-0 top-0 bg-black/55 pointer-events-none"
                    style={{ height: `${cropBox.top * 100}%` }}
                  />
                  <div
                    className="absolute inset-x-0 bottom-0 bg-black/55 pointer-events-none"
                    style={{ height: `${(1 - cropBox.bottom) * 100}%` }}
                  />
                  <div
                    className="absolute left-0 bg-black/55 pointer-events-none"
                    style={{
                      top: `${cropBox.top * 100}%`,
                      bottom: `${(1 - cropBox.bottom) * 100}%`,
                      width: `${cropBox.left * 100}%`,
                    }}
                  />
                  <div
                    className="absolute right-0 bg-black/55 pointer-events-none"
                    style={{
                      top: `${cropBox.top * 100}%`,
                      bottom: `${(1 - cropBox.bottom) * 100}%`,
                      width: `${(1 - cropBox.right) * 100}%`,
                    }}
                  />

                  {/* Active green crop box */}
                  <div
                    className="absolute border-2 border-[#4ADE80] shadow-[0_0_0_1px_rgba(0,0,0,0.4)]"
                    style={{
                      left: `${cropBox.left * 100}%`,
                      top: `${cropBox.top * 100}%`,
                      width: `${(cropBox.right - cropBox.left) * 100}%`,
                      height: `${(cropBox.bottom - cropBox.top) * 100}%`,
                    }}
                  >
                    {/* 4 Corner Handles */}
                    {(
                      [
                        { id: 'tl', cls: '-top-2.5 -left-2.5 cursor-nwse-resize' },
                        { id: 'tr', cls: '-top-2.5 -right-2.5 cursor-nesw-resize' },
                        { id: 'bl', cls: '-bottom-2.5 -left-2.5 cursor-nesw-resize' },
                        { id: 'br', cls: '-bottom-2.5 -right-2.5 cursor-nwse-resize' },
                      ] as const
                    ).map((h) => (
                      <button
                        key={h.id}
                        type="button"
                        aria-label={`Kéo góc ${h.id}`}
                        onPointerDown={(e) => {
                          e.preventDefault();
                          setCropDragHandle(h.id);
                        }}
                        className={`absolute ${h.cls} w-5 h-5 rounded-full bg-[#4ADE80] border-2 border-[#0E1A14] shadow-md`}
                      />
                    ))}
                    {/* 4 Edge Handles */}
                    <button
                      type="button"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        setCropDragHandle('t');
                      }}
                      className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-10 h-3 rounded-full bg-[#4ADE80] cursor-ns-resize"
                    />
                    <button
                      type="button"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        setCropDragHandle('b');
                      }}
                      className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-10 h-3 rounded-full bg-[#4ADE80] cursor-ns-resize"
                    />
                    <button
                      type="button"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        setCropDragHandle('l');
                      }}
                      className="absolute top-1/2 -left-1.5 -translate-y-1/2 w-3 h-10 rounded-full bg-[#4ADE80] cursor-ew-resize"
                    />
                    <button
                      type="button"
                      onPointerDown={(e) => {
                        e.preventDefault();
                        setCropDragHandle('r');
                      }}
                      className="absolute top-1/2 -right-1.5 -translate-y-1/2 w-3 h-10 rounded-full bg-[#4ADE80] cursor-ew-resize"
                    />
                  </div>
                </div>
              ) : (
                <div className="py-16 text-white/60 text-xs flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Đang tải bản xem trước trang...</span>
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-5 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
            <h4 className="text-sm font-extrabold text-[#1C2420] flex items-center gap-2">
              <Crop className="w-4 h-4 text-[#2F855A]" />
              <span>Thiết lập cắt lề PDF</span>
            </h4>

            <div>
              <span className="block text-xs font-bold text-[#56655C] mb-1.5">Mẫu cắt nhanh</span>
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { label: 'Bỏ viền 5%', v: 0.05 },
                  { label: 'Bỏ viền 10%', v: 0.1 },
                  { label: 'Đặt lại gốc', v: 0 },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() =>
                      setCropBox({
                        left: preset.v,
                        top: preset.v,
                        right: 1 - preset.v,
                        bottom: 1 - preset.v,
                      })
                    }
                    className="min-h-[36px] rounded-xl bg-[#EEF3EC] hover:bg-[#E2EAE0] text-xs font-bold text-[#1C2420]"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs">
              <label className="space-y-1">
                <span className="text-[#56655C] font-semibold">
                  Cắt trên: {Math.round(cropBox.top * 100)}%
                </span>
                <input
                  type="range"
                  min={0}
                  max={40}
                  value={Math.round(cropBox.top * 100)}
                  onChange={(e) => {
                    const val = Number(e.target.value) / 100;
                    setCropBox((p) => ({ ...p, top: Math.min(p.bottom - 0.12, val) }));
                  }}
                  className="w-full accent-[#2F855A]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#56655C] font-semibold">
                  Cắt dưới: {Math.round((1 - cropBox.bottom) * 100)}%
                </span>
                <input
                  type="range"
                  min={0}
                  max={40}
                  value={Math.round((1 - cropBox.bottom) * 100)}
                  onChange={(e) => {
                    const val = 1 - Number(e.target.value) / 100;
                    setCropBox((p) => ({ ...p, bottom: Math.max(p.top + 0.12, val) }));
                  }}
                  className="w-full accent-[#2F855A]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#56655C] font-semibold">
                  Cắt trái: {Math.round(cropBox.left * 100)}%
                </span>
                <input
                  type="range"
                  min={0}
                  max={40}
                  value={Math.round(cropBox.left * 100)}
                  onChange={(e) => {
                    const val = Number(e.target.value) / 100;
                    setCropBox((p) => ({ ...p, left: Math.min(p.right - 0.12, val) }));
                  }}
                  className="w-full accent-[#2F855A]"
                />
              </label>
              <label className="space-y-1">
                <span className="text-[#56655C] font-semibold">
                  Cắt phải: {Math.round((1 - cropBox.right) * 100)}%
                </span>
                <input
                  type="range"
                  min={0}
                  max={40}
                  value={Math.round((1 - cropBox.right) * 100)}
                  onChange={(e) => {
                    const val = 1 - Number(e.target.value) / 100;
                    setCropBox((p) => ({ ...p, right: Math.max(p.left + 0.12, val) }));
                  }}
                  className="w-full accent-[#2F855A]"
                />
              </label>
            </div>

            <div>
              <span className="block text-xs font-bold text-[#56655C] mb-1.5">Phạm vi áp dụng</span>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCropScope('all')}
                  className={`min-h-[40px] rounded-xl text-xs font-bold ${
                    cropScope === 'all' ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                  }`}
                >
                  Tất cả ({pdfFile.pageCount} trang)
                </button>
                <button
                  type="button"
                  onClick={() => setCropScope('current')}
                  className={`min-h-[40px] rounded-xl text-xs font-bold ${
                    cropScope === 'current' ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                  }`}
                >
                  Chỉ trang {cropPageNum}
                </button>
              </div>
            </div>

            <button
              type="button"
              onClick={runCropPdf}
              disabled={busy}
              className="w-full min-h-[46px] rounded-2xl bg-[#2F855A] hover:bg-[#246A47] text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
            >
              <Crop className="w-4 h-4" />
              <span>Cắt lề & Xuất PDF</span>
            </button>
          </div>
        </div>
      )}

      {/* ============================================================
          2. N-UP PDF (2 / 4 / 6 PAGES PER SHEET)
         ============================================================ */}
      {toolId === 'nup-pdf' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-5 bg-white border border-[#E2EAE0] rounded-3xl p-5 flex flex-col items-center justify-center space-y-3">
            <span className="text-xs font-bold text-[#56655C]">Minh họa bố cục trên 1 tờ giấy</span>
            <div
              className={`bg-[#F7F9F5] border-2 border-[#C7D5C4] rounded-xl p-3 shadow-inner transition-all ${
                nupOrientation === 'landscape' ? 'w-64 aspect-[297/210]' : 'w-48 aspect-[210/297]'
              }`}
            >
              <div
                className="w-full h-full grid gap-1.5"
                style={{
                  gridTemplateColumns:
                    nupPerSheet === 2
                      ? nupOrientation === 'landscape'
                        ? 'repeat(2, 1fr)'
                        : '1fr'
                      : nupPerSheet === 4
                      ? 'repeat(2, 1fr)'
                      : nupOrientation === 'landscape'
                      ? 'repeat(3, 1fr)'
                      : 'repeat(2, 1fr)',
                }}
              >
                {Array.from({ length: nupPerSheet }).map((_, idx) => (
                  <div
                    key={idx}
                    className={`rounded-md bg-white flex items-center justify-center text-xs font-mono font-bold text-[#2F855A] ${
                      nupBorders ? 'border border-[#B7C9BC]' : 'shadow-xs'
                    }`}
                  >
                    {idx + 1}
                  </div>
                ))}
              </div>
            </div>
            <p className="text-xs font-semibold text-[#1C2420]">
              {pdfFile.pageCount} trang gốc →{' '}
              <span className="text-[#2F855A] font-extrabold">
                {Math.ceil(pdfFile.pageCount / nupPerSheet)} tờ {nupPageSize.toUpperCase()}
              </span>
            </p>
          </div>

          <div className="lg:col-span-7 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
            <h4 className="text-sm font-extrabold text-[#1C2420] flex items-center gap-2">
              <LayoutGrid className="w-4 h-4 text-[#2F855A]" />
              <span>Cấu hình gộp trang (N-up)</span>
            </h4>

            <div>
              <span className="block text-xs font-bold text-[#56655C] mb-1.5">Số trang trên 1 tờ</span>
              <div className="grid grid-cols-3 gap-2">
                {([2, 4, 6] as const).map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setNupPerSheet(n)}
                    className={`min-h-[44px] rounded-xl text-xs font-extrabold transition-colors ${
                      nupPerSheet === n
                        ? 'bg-[#2F855A] text-white'
                        : 'bg-[#EEF3EC] text-[#1C2420] hover:bg-[#E2EAE0]'
                    }`}
                  >
                    {n} trang / tờ
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className="block text-xs font-bold text-[#56655C] mb-1.5">Hướng tờ in</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      { id: 'landscape', label: 'Ngang' },
                      { id: 'portrait', label: 'Dọc' },
                    ] as const
                  ).map((o) => (
                    <button
                      key={o.id}
                      type="button"
                      onClick={() => setNupOrientation(o.id)}
                      className={`min-h-[40px] rounded-xl text-xs font-bold ${
                        nupOrientation === o.id ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                      }`}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <span className="block text-xs font-bold text-[#56655C] mb-1.5">Khổ giấy xuất</span>
                <div className="grid grid-cols-2 gap-1.5">
                  {(['a4', 'letter'] as const).map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => setNupPageSize(sz)}
                      className={`min-h-[40px] rounded-xl text-xs font-bold uppercase ${
                        nupPageSize === sz ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <label className="flex items-center justify-between gap-2 rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0] px-3.5 py-2.5 cursor-pointer">
              <span className="text-xs font-bold text-[#1C2420]">Kẻ viền khung mỏng ngăn cách giữa các trang</span>
              <input
                type="checkbox"
                checked={nupBorders}
                onChange={(e) => setNupBorders(e.target.checked)}
                className="w-4 h-4 accent-[#2F855A]"
              />
            </label>

            <button
              type="button"
              onClick={runNupPdf}
              disabled={busy}
              className="w-full min-h-[46px] rounded-2xl bg-[#2F855A] hover:bg-[#246A47] text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
            >
              <LayoutGrid className="w-4 h-4" />
              <span>Gộp {nupPerSheet} trang lên 1 tờ</span>
            </button>
          </div>
        </div>
      )}

      {/* ============================================================
          3. PDF TO REAL WORD (.DOCX)
         ============================================================ */}
      {toolId === 'pdf-to-word' && (
        <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[#F5EFE6] text-[#6B4E2E] flex items-center justify-center shrink-0">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-extrabold text-[#1C2420]">Chuyển đổi PDF sang Word (.docx)</h4>
              <p className="text-xs text-[#56655C] mt-0.5 leading-relaxed">
                Tạo tệp Microsoft Word <code className="font-mono font-bold">.docx</code> chuẩn OOXML (font Times New Roman, tự phân biệt tiêu đề & phân trang).
              </p>
            </div>
          </div>

          <label className="flex items-start justify-between gap-3 rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0] p-3.5 cursor-pointer">
            <div>
              <span className="block text-xs font-extrabold text-[#1C2420]">
                Tự động chạy OCR tiếng Việt + Anh nếu trang là ảnh scan
              </span>
              <span className="block text-[11px] text-[#56655C] mt-0.5">
                Khi phát hiện trang PDF không có chữ gốc (PDF chụp từ camera), tự động quét OCR để bạn sửa được trên Word.
              </span>
            </div>
            <input
              type="checkbox"
              checked={docxUseOcr}
              onChange={(e) => setDocxUseOcr(e.target.checked)}
              className="w-4 h-4 mt-0.5 accent-[#2F855A] shrink-0"
            />
          </label>

          {docxResult && (
            <div className="rounded-2xl bg-[#E6F4EC] border border-[#B7DEC5] p-4 space-y-3">
              <div className="flex items-center gap-2 text-xs font-extrabold text-[#1D5B3B]">
                <Check className="w-4 h-4" />
                <span>Đã xuất thành công: {docxResult.filename}</span>
              </div>
              <p className="text-xs text-[#2D4F3E]">
                {docxResult.pageCount} trang · {docxResult.totalChars.toLocaleString('vi-VN')} ký tự
                {docxResult.ocrPagesUsed > 0 ? ` (đã OCR ${docxResult.ocrPagesUsed} trang ảnh scan)` : ''} ·{' '}
                {formatBytes(docxResult.blob.size)}
              </p>
              <button
                type="button"
                onClick={() => downloadBlob(docxResult.blob, docxResult.filename)}
                className="min-h-[40px] px-4 rounded-xl bg-[#2F855A] text-white text-xs font-bold inline-flex items-center gap-1.5"
              >
                <Download className="w-4 h-4" />
                <span>Tải lại tệp .docx</span>
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={runPdfToDocx}
            disabled={busy}
            className="w-full min-h-[46px] rounded-2xl bg-[#2F855A] hover:bg-[#246A47] text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
          >
            <Sparkles className="w-4 h-4" />
            <span>Chuyển đổi & Tải Word (.docx)</span>
          </button>
        </div>
      )}

      {/* ============================================================
          4. RESIZE / NORMALIZE PDF PAGE SIZES
         ============================================================ */}
      {toolId === 'resize-pdf' && (
        <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
          <h4 className="text-sm font-extrabold text-[#1C2420] flex items-center gap-2">
            <Maximize2 className="w-4 h-4 text-[#2F855A]" />
            <span>Chuẩn hóa toàn bộ {pdfFile.pageCount} trang về 1 khổ giấy đồng nhất</span>
          </h4>

          <div>
            <span className="block text-xs font-bold text-[#56655C] mb-1.5">Khổ giấy chuẩn đích</span>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              {(
                [
                  { id: 'a4', label: 'A4', hint: '210 × 297 mm' },
                  { id: 'a3', label: 'A3', hint: '297 × 420 mm' },
                  { id: 'a5', label: 'A5', hint: '148 × 210 mm' },
                  { id: 'letter', label: 'Letter', hint: '216 × 279 mm' },
                ] as const
              ).map((sz) => (
                <button
                  key={sz.id}
                  type="button"
                  onClick={() => setResizeTarget(sz.id)}
                  className={`min-h-[54px] rounded-2xl px-3 py-2 flex flex-col items-center justify-center transition-colors ${
                    resizeTarget === sz.id
                      ? 'bg-[#2F855A] text-white'
                      : 'bg-[#EEF3EC] text-[#1C2420] hover:bg-[#E2EAE0]'
                  }`}
                >
                  <span className="text-xs font-extrabold">{sz.label}</span>
                  <span className={`text-[10px] font-mono ${resizeTarget === sz.id ? 'text-white/80' : 'text-[#56655C]'}`}>
                    {sz.hint}
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <span className="block text-xs font-bold text-[#56655C] mb-1.5">Hướng giấy</span>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'auto', label: 'Tự động' },
                    { id: 'portrait', label: 'Dọc' },
                    { id: 'landscape', label: 'Ngang' },
                  ] as const
                ).map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => setResizeOrientation(o.id)}
                    className={`min-h-[40px] rounded-xl text-xs font-bold ${
                      resizeOrientation === o.id ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                    }`}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="block text-xs font-bold text-[#56655C] mb-1.5">Cách co giãn nội dung</span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setResizeMode('fit')}
                  className={`min-h-[40px] rounded-xl text-xs font-bold ${
                    resizeMode === 'fit' ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                  }`}
                >
                  Vừa khít (Fit)
                </button>
                <button
                  type="button"
                  onClick={() => setResizeMode('fill')}
                  className={`min-h-[40px] rounded-xl text-xs font-bold ${
                    resizeMode === 'fill' ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                  }`}
                >
                  Tràn khung (Fill)
                </button>
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={runResizePdf}
            disabled={busy}
            className="w-full min-h-[46px] rounded-2xl bg-[#2F855A] hover:bg-[#246A47] text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
          >
            <Maximize2 className="w-4 h-4" />
            <span>Chuẩn hóa khổ giấy {resizeTarget.toUpperCase()}</span>
          </button>
        </div>
      )}

      {/* ============================================================
          5. REMOVE BLANK PAGES AUTOMATICALLY
         ============================================================ */}
      {toolId === 'remove-blank-pages' && (
        <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-sm font-extrabold text-[#1C2420] flex items-center gap-2">
                <Eraser className="w-4 h-4 text-[#2F855A]" />
                <span>Tự động phát hiện trang trắng ({blankDeleteSet.size}/{pdfFile.pageCount} trang chọn xóa)</span>
              </h4>
              <p className="text-xs text-[#56655C] mt-0.5">
                Chạm vào từng trang để bật/tắt chọn xóa thủ công, hoặc kéo thanh độ nhạy bên dưới.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBlankDeleteSet(new Set())}
              className="min-h-[34px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-bold text-[#1C2420] inline-flex items-center gap-1"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Bỏ chọn tất cả</span>
            </button>
          </div>

          <div className="rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0] p-3.5 space-y-1.5">
            <div className="flex items-center justify-between text-xs font-bold">
              <span className="text-[#1C2420]">Ngưỡng độ phủ mực tối đa được coi là trang trắng</span>
              <span className="font-mono text-[#2F855A] tabular-nums">≤ {blankThreshold.toFixed(2)}% mực</span>
            </div>
            <input
              type="range"
              min={0.05}
              max={3.0}
              step={0.05}
              value={blankThreshold}
              onChange={(e) => handleBlankThresholdChange(Number(e.target.value))}
              className="w-full accent-[#2F855A]"
            />
          </div>

          {scanningBlanks ? (
            <div className="py-6">
              <PandaProgressBar percent={progress} label="Đang quét mật độ mực từng trang..." compact />
            </div>
          ) : (
            <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-6 gap-2.5 max-h-[46dvh] overflow-y-auto pr-1">
              {blankItems.map((item) => {
                const markedDelete = blankDeleteSet.has(item.pageIndex);
                return (
                  <button
                    key={item.pageIndex}
                    type="button"
                    onClick={() => {
                      setBlankDeleteSet((prev) => {
                        const next = new Set(prev);
                        if (next.has(item.pageIndex)) next.delete(item.pageIndex);
                        else next.add(item.pageIndex);
                        return next;
                      });
                    }}
                    className={`relative rounded-xl overflow-hidden border-2 p-1 transition-all text-left ${
                      markedDelete
                        ? 'border-red-500 bg-red-50/70 ring-2 ring-red-200'
                        : 'border-[#DCE5D9] bg-white hover:border-[#2F855A]'
                    }`}
                  >
                    <div className="aspect-[3/4] w-full rounded-lg overflow-hidden bg-white border border-[#EEF3EC]">
                      <img
                        src={item.thumbnailDataUrl}
                        alt={`Trang ${item.pageIndex + 1}`}
                        className={`w-full h-full object-contain ${markedDelete ? 'opacity-45' : ''}`}
                      />
                    </div>
                    <div className="flex items-center justify-between mt-1 px-0.5">
                      <span className="text-[11px] font-bold text-[#1C2420]">Tr {item.pageIndex + 1}</span>
                      <span
                        className={`text-[9px] font-mono font-bold px-1 rounded ${
                          markedDelete ? 'bg-red-100 text-red-700' : 'bg-[#EEF3EC] text-[#56655C]'
                        }`}
                      >
                        {item.inkPercent}%
                      </span>
                    </div>
                    {markedDelete && (
                      <span className="absolute top-2 right-2 rounded-md bg-red-600 text-white text-[9px] font-extrabold px-1.5 py-0.5 shadow">
                        Xóa
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          <button
            type="button"
            onClick={runRemoveBlankPages}
            disabled={busy || scanningBlanks || blankDeleteSet.size === 0}
            className="w-full min-h-[46px] rounded-2xl bg-[#2F855A] hover:bg-[#246A47] text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-45"
          >
            <Eraser className="w-4 h-4" />
            <span>
              {blankDeleteSet.size > 0
                ? `Xóa ${blankDeleteSet.size} trang trắng & Lưu PDF mới`
                : 'Không phát hiện trang trắng ở ngưỡng hiện tại'}
            </span>
          </button>
        </div>
      )}

      {/* ============================================================
          6. FLATTEN PDF (LOCK SIGNATURES / FORMS / ANNOTATIONS)
         ============================================================ */}
      {toolId === 'flatten-pdf' && (
        <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
          <div className="flex items-start gap-3">
            <div className="w-11 h-11 rounded-2xl bg-[#FBEAE6] text-[#8C3B2B] flex items-center justify-center shrink-0">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <h4 className="text-sm font-extrabold text-[#1C2420]">Làm phẳng PDF (Khóa chữ ký & Biểu mẫu)</h4>
              <p className="text-xs text-[#56655C] mt-0.5 leading-relaxed">
                Gộp cố định chữ ký tay, con dấu đỏ, ghi chú, watermark và ô điền biểu mẫu thành 1 lớp ảnh phẳng duy nhất để đối tác không thể xê dịch hay chỉnh sửa lại.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <span className="block text-xs font-bold text-[#56655C] mb-1.5">Độ nét xuất (DPI)</span>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { v: 150, label: '150 DPI', hint: 'Gửi nhanh' },
                    { v: 200, label: '200 DPI', hint: 'Chuẩn nét' },
                    { v: 300, label: '300 DPI', hint: 'In ấn HD' },
                  ] as const
                ).map((d) => (
                  <button
                    key={d.v}
                    type="button"
                    onClick={() => setFlattenDpi(d.v)}
                    className={`min-h-[48px] rounded-xl flex flex-col items-center justify-center transition-colors ${
                      flattenDpi === d.v ? 'bg-[#2F855A] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                    }`}
                  >
                    <span className="text-xs font-extrabold">{d.label}</span>
                    <span className={`text-[9px] ${flattenDpi === d.v ? 'text-white/80' : 'text-[#56655C]'}`}>
                      {d.hint}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            <div>
              <span className="block text-xs font-bold text-[#56655C] mb-1.5">Chất lượng hình ảnh</span>
              <div className="grid grid-cols-3 gap-1.5">
                {[
                  { v: 0.82, label: 'Nhẹ' },
                  { v: 0.9, label: 'Cân bằng' },
                  { v: 0.95, label: 'Tối đa' },
                ].map((q) => (
                  <button
                    key={q.v}
                    type="button"
                    onClick={() => setFlattenQuality(q.v)}
                    className={`min-h-[48px] rounded-xl text-xs font-bold ${
                      Math.abs(flattenQuality - q.v) < 0.02
                        ? 'bg-[#1C2420] text-white'
                        : 'bg-[#EEF3EC] text-[#1C2420]'
                    }`}
                  >
                    {q.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={runFlattenPdf}
            disabled={busy}
            className="w-full min-h-[46px] rounded-2xl bg-[#2F855A] hover:bg-[#246A47] text-white text-sm font-extrabold inline-flex items-center justify-center gap-2 shadow-sm disabled:opacity-50"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>Làm phẳng & Khóa {pdfFile.pageCount} trang PDF</span>
          </button>
        </div>
      )}
    </div>
  );
};

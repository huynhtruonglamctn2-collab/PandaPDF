import React, { useEffect, useId, useRef, useState } from 'react';
import mammoth from 'mammoth';
import {
  ArrowLeft,
  ArrowRight,
  Bold,
  Check,
  Copy,
  Download,
  Eraser,
  Eye,
  EyeOff,
  FilePlus2,
  FileText,
  Globe,
  Highlighter,
  ImagePlus,
  Italic,
  LayoutGrid,
  Loader2,
  MousePointerClick,
  PenLine,
  Redo2,
  RotateCcw,
  Square,
  Trash2,
  Type,
  Undo2,
  Upload,
} from 'lucide-react';
import { useHistoryState, useUndoRedoHotkeys } from '../hooks/useHistoryState';
import {
  FONT_CATEGORY_LABELS,
  FontCategory,
  ensureFontLoaded,
  getAllSelectableFonts,
  getFontCssStack,
  resolveFontInfo,
  subscribeFontChanges,
} from '../lib/fontManager';
import { imageFileToNormalizedDataUrl, isImageFile } from '../lib/imageProcessing';
import {
  PdfEditElement,
  PdfEditableTextBlock,
  PdfTextFontFamily,
  RedactionBox,
  applyEditAnnotationsToPdf,
  applyRedactionsToPdf,
  comparePdfPages,
  extractTextFromPdf,
  getPdfPageCount,
  renderDocumentTextToPdf,
  renderPdfPage,
  renderPdfPageWithTextBlocks,
} from '../lib/pdfEngine';
import { PandaProgressBar, PandaProgressOverlay } from './PandaProgressBar';
import { downloadBlob, formatBytes } from '../lib/storage';
import { PageSizeOption, SavedDocument } from '../types';

interface StudioCommonProps {
  initialDoc?: SavedDocument | null;
  onResultPdf: (blob: Blob, filename: string, extraNote?: string) => Promise<void>;
  onChainNextTool?: (blob: Blob, filename: string, extraNote?: string) => void;
  onOpenLibPicker: (targetSlot?: 'a' | 'b') => void;
  pickedDocEvent?: { doc: SavedDocument; slot: 'a' | 'b'; seq: number } | null;
  onHasFileChange?: (hasFile: boolean) => void;
  resetSeq?: number;
  onNotify: (msg: string) => void;
}

/* ============================================================================
 * 1. EDIT PDF STUDIO (Direct Text Edit, Add Text, Pen, Highlighter, Rect, Image)
 * ========================================================================== */
const FONT_GROUPS_ORDER: FontCategory[] = ['custom', 'office', 'sans', 'serif', 'handwriting', 'mono'];

type ReplaceTextElement = Extract<PdfEditElement, { type: 'replace-text' }>;

export const PdfEditorStudio: React.FC<StudioCommonProps> = ({
  initialDoc,
  onResultPdf,
  onChainNextTool,
  onOpenLibPicker,
  pickedDocEvent,
  onHasFileChange,
  resetSeq,
  onNotify,
}) => {
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(initialDoc?.blob ?? null);
  const [pdfName, setPdfName] = useState<string>(initialDoc?.name ?? '');
  const [pageCount, setPageCount] = useState<number>(initialDoc?.pageCount ?? 0);
  const [pageNum, setPageNum] = useState(1);
  const [pagePreview, setPagePreview] = useState<string | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);

  // Direct text editing state (for digital / print-exported PDFs)
  const [textBlocks, setTextBlocks] = useState<PdfEditableTextBlock[]>([]);
  const [pageHeightPt, setPageHeightPt] = useState<number>(841.89);
  const [stageHeightPx, setStageHeightPx] = useState<number>(0);
  const [selectedBlockId, setSelectedBlockId] = useState<string | null>(null);
  const [showTextOutlines, setShowTextOutlines] = useState<boolean>(true);

  const [mode, setMode] = useState<'edit-text' | 'text' | 'pen' | 'highlight' | 'rect' | 'image'>('edit-text');
  const [color, setColor] = useState('#1C2420');
  const [fontSize, setFontSize] = useState(16);
  const [textFontFamily, setTextFontFamily] = useState<PdfTextFontFamily>('Be Vietnam Pro');
  const [textDraft, setTextDraft] = useState('Ghi chú mới');
  const [fontVersion, setFontVersion] = useState(0);
  const elementsHistory = useHistoryState<PdfEditElement[]>([], 60);
  const elements = elementsHistory.state;
  const setElements = elementsHistory.set;
  const lastTextSnapshotBlockRef = useRef<string | null>(null);

  useEffect(() => {
    return subscribeFontChanges(() => setFontVersion((v) => v + 1));
  }, []);

  const selectableFonts = React.useMemo(() => {
    void fontVersion;
    return getAllSelectableFonts();
  }, [fontVersion]);
  const [activeStroke, setActiveStroke] = useState<{ xNorm: number; yNorm: number }[] | null>(null);
  const [dragRect, setDragRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [pendingImgUrl, setPendingImgUrl] = useState<string | null>(null);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const imgInsertRef = useRef<HTMLInputElement | null>(null);
  const quickEditInputRef = useRef<HTMLInputElement | null>(null);

  useUndoRedoHotkeys({
    enabled: Boolean(pdfBlob),
    canUndo: elementsHistory.canUndo,
    canRedo: elementsHistory.canRedo,
    onUndo: () => {
      lastTextSnapshotBlockRef.current = null;
      elementsHistory.undo();
    },
    onRedo: () => {
      lastTextSnapshotBlockRef.current = null;
      elementsHistory.redo();
    },
  });

  const loadPdf = async (blob: Blob, name: string) => {
    const count = await getPdfPageCount(blob);
    setPdfBlob(blob);
    setPdfName(name);
    setPageCount(count);
    setPageNum(1);
    elementsHistory.reset([]);
    lastTextSnapshotBlockRef.current = null;
    setTextBlocks([]);
    setSelectedBlockId(null);
    setMode('edit-text');
  };

  useEffect(() => {
    onHasFileChange?.(Boolean(pdfBlob));
  }, [pdfBlob, onHasFileChange]);

  useEffect(() => {
    if (resetSeq && resetSeq > 0) {
      setPdfBlob(null);
      setPdfName('');
      setPageCount(0);
      setPageNum(1);
      setPagePreview(null);
      elementsHistory.reset([]);
      lastTextSnapshotBlockRef.current = null;
      setTextBlocks([]);
      setSelectedBlockId(null);
    }
  }, [resetSeq, elementsHistory.reset]);

  useEffect(() => {
    if (pickedDocEvent) {
      loadPdf(pickedDocEvent.doc.blob, pickedDocEvent.doc.name);
    }
  }, [pickedDocEvent]);

  useEffect(() => {
    if (!pdfBlob) return;
    let mounted = true;
    setLoadingPage(true);
    setSelectedBlockId(null);
    lastTextSnapshotBlockRef.current = null;
    renderPdfPageWithTextBlocks(pdfBlob, pageNum, 1.5)
      .then((res) => {
        if (!mounted) return;
        setPagePreview(res.dataUrl);
        setTextBlocks(res.blocks);
        setPageHeightPt(res.pageHeightPt || 841.89);
      })
      .catch(() => {
        if (!mounted) return;
        setTextBlocks([]);
      })
      .finally(() => {
        if (mounted) setLoadingPage(false);
      });
    return () => {
      mounted = false;
    };
  }, [pdfBlob, pageNum]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0) setStageHeightPx(rect.height);
    };
    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pagePreview, loadingPage]);

  const getReplacementForBlock = (blockId: string): ReplaceTextElement | undefined =>
    elements.find(
      (el): el is ReplaceTextElement =>
        el.type === 'replace-text' && el.pageNumber === pageNum && el.blockId === blockId
    );

  const selectedBlock = selectedBlockId
    ? textBlocks.find((b) => b.id === selectedBlockId) ?? null
    : null;
  const selectedReplacement = selectedBlock ? getReplacementForBlock(selectedBlock.id) : undefined;

  const upsertBlockReplacement = (
    block: PdfEditableTextBlock,
    patch: Partial<Pick<ReplaceTextElement, 'text' | 'color' | 'bgColor' | 'fontSizePt' | 'fontFamily' | 'bold' | 'italic'>>,
    coalesceTyping = false
  ) => {
    const updater = (prev: PdfEditElement[]) => {
      const idx = prev.findIndex(
        (el) => el.type === 'replace-text' && el.pageNumber === pageNum && el.blockId === block.id
      );
      const existing = idx >= 0 ? (prev[idx] as ReplaceTextElement) : null;
      const nextEl: ReplaceTextElement = {
        id: existing?.id ?? `rep_${block.id}_${Date.now()}`,
        type: 'replace-text',
        blockId: block.id,
        pageNumber: pageNum,
        originalText: block.text,
        coverXNorm: block.xNorm,
        coverYNorm: block.yNorm,
        coverWNorm: block.wNorm,
        coverHNorm: block.hNorm,
        baselineNorm: block.baselineNorm,
        text: patch.text !== undefined ? patch.text : (existing?.text ?? block.text),
        color: patch.color !== undefined ? patch.color : (existing?.color ?? block.textColor),
        bgColor: patch.bgColor !== undefined ? patch.bgColor : (existing?.bgColor ?? block.bgColor),
        fontSizePt: patch.fontSizePt !== undefined ? patch.fontSizePt : (existing?.fontSizePt ?? block.fontSizePt),
        fontFamily: patch.fontFamily !== undefined ? patch.fontFamily : (existing?.fontFamily ?? block.fontFamily),
        bold: patch.bold !== undefined ? patch.bold : (existing?.bold ?? block.bold),
        italic: patch.italic !== undefined ? patch.italic : (existing?.italic ?? block.italic),
      };

      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = nextEl;
        return copy;
      }
      return [...prev, nextEl];
    };

    if (coalesceTyping && lastTextSnapshotBlockRef.current === block.id) {
      elementsHistory.replacePresent(updater);
    } else {
      lastTextSnapshotBlockRef.current = coalesceTyping ? block.id : null;
      elementsHistory.set(updater);
    }
  };

  const revertBlockReplacement = (blockId: string) => {
    lastTextSnapshotBlockRef.current = null;
    setElements((prev) =>
      prev.filter(
        (el) => !(el.type === 'replace-text' && el.pageNumber === pageNum && el.blockId === blockId)
      )
    );
  };

  const getNormPos = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = stageRef.current!.getBoundingClientRect();
    return {
      xNorm: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      yNorm: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!stageRef.current) return;
    if (mode === 'edit-text') {
      // Tapping empty space outside any detected text block clears selection
      setSelectedBlockId(null);
      return;
    }

    const pt = getNormPos(e);

    if (mode === 'text') {
      if (!textDraft.trim()) {
        onNotify('Nhập nội dung chữ trước khi chạm lên trang PDF.');
        return;
      }
      setElements((prev) => [
        ...prev,
        {
          id: `el_${Date.now()}`,
          type: 'text',
          pageNumber: pageNum,
          xNorm: pt.xNorm,
          yNorm: pt.yNorm,
          text: textDraft.trim(),
          color,
          fontSize,
          fontFamily: textFontFamily,
        },
      ]);
      ensureFontLoaded(textFontFamily).catch(() => {});
      return;
    }

    if (mode === 'image') {
      if (!pendingImgUrl) {
        imgInsertRef.current?.click();
        return;
      }
      setElements((prev) => [
        ...prev,
        {
          id: `el_${Date.now()}`,
          type: 'image',
          pageNumber: pageNum,
          xNorm: Math.max(0, pt.xNorm - 0.12),
          yNorm: Math.max(0, pt.yNorm - 0.08),
          wNorm: 0.24,
          dataUrl: pendingImgUrl,
        },
      ]);
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    if (mode === 'pen' || mode === 'highlight') {
      setActiveStroke([pt]);
    } else if (mode === 'rect') {
      setDragRect({ x0: pt.xNorm, y0: pt.yNorm, x1: pt.xNorm, y1: pt.yNorm });
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!stageRef.current) return;
    const pt = getNormPos(e);
    if (activeStroke) {
      setActiveStroke((prev) => (prev ? [...prev, pt] : null));
    } else if (dragRect) {
      setDragRect((prev) => (prev ? { ...prev, x1: pt.xNorm, y1: pt.yNorm } : null));
    }
  };

  const handlePointerUp = () => {
    if (activeStroke && activeStroke.length > 1) {
      setElements((prev) => [
        ...prev,
        {
          id: `el_${Date.now()}`,
          type: 'stroke',
          pageNumber: pageNum,
          points: activeStroke,
          color: mode === 'highlight' ? '#FACC15' : color,
          width: mode === 'highlight' ? 14 : 2.6,
          opacity: mode === 'highlight' ? 0.42 : 1,
        },
      ]);
    }
    setActiveStroke(null);

    if (dragRect) {
      const xNorm = Math.min(dragRect.x0, dragRect.x1);
      const yNorm = Math.min(dragRect.y0, dragRect.y1);
      const wNorm = Math.abs(dragRect.x1 - dragRect.x0);
      const hNorm = Math.abs(dragRect.y1 - dragRect.y0);
      if (wNorm > 0.015 && hNorm > 0.015) {
        setElements((prev) => [
          ...prev,
          {
            id: `el_${Date.now()}`,
            type: 'rect',
            pageNumber: pageNum,
            xNorm,
            yNorm,
            wNorm,
            hNorm,
            color,
            fillOpacity: 0.16,
          },
        ]);
      }
    }
    setDragRect(null);
  };

  const handleSaveEdited = async () => {
    if (!pdfBlob) return;
    setProcessing(true);
    setProgress(10);
    try {
      const out = await applyEditAnnotationsToPdf(pdfBlob, elements, (p) => setProgress(p));
      await onResultPdf(out, `${pdfName.replace(/\.pdf$/i, '')}-chinh-sua.pdf`);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Lỗi khi lưu bản chỉnh sửa.');
    } finally {
      setProcessing(false);
      setProgress(0);
    }
  };

  const handleChainNextTool = async () => {
    if (!pdfBlob || !onChainNextTool) return;
    setProcessing(true);
    setProgress(10);
    try {
      if (elements.length > 0) {
        const out = await applyEditAnnotationsToPdf(pdfBlob, elements, (p) => setProgress(p));
        onChainNextTool(out, `${pdfName.replace(/\.pdf$/i, '')}-chinh-sua.pdf`);
      } else {
        onChainNextTool(pdfBlob, pdfName || 'tai-lieu.pdf');
      }
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Lỗi khi áp dụng chỉnh sửa trước khi chuyển công cụ.');
    } finally {
      setProcessing(false);
      setProgress(0);
    }
  };

  const pageElements = elements.filter((el) => el.pageNumber === pageNum);
  const pageReplacedCount = pageElements.filter((el) => el.type === 'replace-text').length;
  const ptToPx = pageHeightPt > 0 && stageHeightPx > 0 ? stageHeightPx / pageHeightPt : 0.72;

  const activeTextVal = selectedBlock ? (selectedReplacement?.text ?? selectedBlock.text) : '';
  const activeColorVal = selectedBlock ? (selectedReplacement?.color ?? selectedBlock.textColor) : '#1C2420';
  const activeBgVal = selectedBlock ? (selectedReplacement?.bgColor ?? selectedBlock.bgColor) : '#FFFFFF';
  const activeFontSizePt = selectedBlock ? (selectedReplacement?.fontSizePt ?? selectedBlock.fontSizePt) : 12;
  const activeFontFamily: PdfTextFontFamily = selectedBlock
    ? (selectedReplacement?.fontFamily ?? selectedBlock.fontFamily)
    : 'sans';
  const activeBold = selectedBlock ? (selectedReplacement?.bold ?? selectedBlock.bold) : false;
  const activeItalic = selectedBlock ? (selectedReplacement?.italic ?? selectedBlock.italic) : false;

  if (!pdfBlob) {
    return (
      <div className="bg-white border-2 border-dashed border-[#C7D5C4] rounded-3xl p-8 sm:p-12 text-center space-y-4">
        <input
          ref={fileRef}
          type="file"
          accept="application/pdf"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) await loadPdf(f, f.name);
          }}
        />
        <div className="w-11 h-11 rounded-xl bg-[#E6F4EC] text-[#2F855A] flex items-center justify-center mx-auto">
          <PenLine className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <h3 className="text-base font-extrabold text-[#1C2420]">Chọn tệp PDF để chỉnh sửa</h3>
          <p className="text-xs text-[#56655C] max-w-md mx-auto">
            Hỗ trợ sửa trực tiếp từng dòng chữ trên file PDF xuất in (Word, Excel, Web) hoặc vẽ ghi chú, chèn chữ, chèn ảnh.
          </p>
        </div>
        <div className="flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="min-h-[46px] px-5 rounded-xl bg-[#2F855A] text-white text-sm font-bold hover:bg-[#246A47] inline-flex items-center gap-2"
          >
            <Upload className="w-4 h-4" />
            <span>Chọn PDF từ máy</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenLibPicker('a')}
            className="min-h-[46px] px-5 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-sm font-semibold hover:bg-[#EEF3EC]"
          >
            Chọn từ Thư viện
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      <input
        id="panda-editor-img-gallery"
        ref={imgInsertRef}
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f && isImageFile(f)) {
            try {
              const url = await imageFileToNormalizedDataUrl(f, 1800);
              setPendingImgUrl(url);
              setMode('image');
              onNotify('Đã tải ảnh từ thư viện! Chạm vào vị trí trên trang PDF để chèn.');
            } catch {
              onNotify('Không đọc được ảnh đã chọn.');
            }
          }
        }}
      />

      {/* Interactive Page Stage */}
      <div className="lg:col-span-8 bg-white border border-[#E2EAE0] rounded-3xl p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                setPdfBlob(null);
                setPdfName('');
                setPageCount(0);
                setPageNum(1);
                setPagePreview(null);
                elementsHistory.reset([]);
                lastTextSnapshotBlockRef.current = null;
                setTextBlocks([]);
                setSelectedBlockId(null);
              }}
              className="min-h-[36px] px-2.5 rounded-lg bg-[#EEF3EC] text-[#1C2420] hover:bg-[#E2EAE0] text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Đổi tệp</span>
            </button>
            <span className="text-xs font-bold text-[#1C2420] truncate max-w-[180px] sm:max-w-[260px]">{pdfName}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={pageNum <= 1}
              onClick={() => setPageNum((p) => p - 1)}
              className="min-h-[36px] px-3 rounded-lg bg-[#EEF3EC] text-xs font-semibold disabled:opacity-40"
            >
              Trang trước
            </button>
            <span className="text-xs font-mono tabular-nums px-2">
              {pageNum} / {pageCount}
            </span>
            <button
              type="button"
              disabled={pageNum >= pageCount}
              onClick={() => setPageNum((p) => p + 1)}
              className="min-h-[36px] px-3 rounded-lg bg-[#EEF3EC] text-xs font-semibold disabled:opacity-40"
            >
              Trang sau
            </button>
          </div>
        </div>

        {/* Context strip for direct text editing */}
        {mode === 'edit-text' && !loadingPage && (
          selectedBlock ? (
            <div className="bg-[#F4FAF6] border border-[#BFE3CE] rounded-2xl p-2.5 sm:p-3 flex flex-col sm:flex-row sm:items-center gap-2">
              <input
                ref={quickEditInputRef}
                type="text"
                value={activeTextVal}
                placeholder="(Để trống nếu muốn xóa dòng chữ này)"
                onChange={(e) => upsertBlockReplacement(selectedBlock, { text: e.target.value }, true)}
                className="flex-1 min-h-[40px] rounded-xl border border-[#9FD3B6] bg-white px-3 text-sm font-medium text-[#1C2420] focus:outline-none focus:ring-2 focus:ring-[#2F855A]/30"
              />
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => upsertBlockReplacement(selectedBlock, { text: '' })}
                  className="min-h-[40px] px-2.5 rounded-xl bg-white border border-[#F3D2CA] text-[#8C3B2B] text-xs font-semibold hover:bg-[#FDF2F0] inline-flex items-center gap-1 whitespace-nowrap"
                  title="Che sạch dòng chữ này bằng màu nền"
                >
                  <Eraser className="w-3.5 h-3.5" />
                  <span>Xóa chữ</span>
                </button>
                {selectedReplacement && (
                  <button
                    type="button"
                    onClick={() => revertBlockReplacement(selectedBlock.id)}
                    className="min-h-[40px] px-2.5 rounded-xl bg-white border border-[#DCE5D9] text-[#1C2420] text-xs font-semibold hover:bg-[#EEF3EC] inline-flex items-center gap-1 whitespace-nowrap"
                    title="Khôi phục nguyên văn chữ gốc"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Gốc</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedBlockId(null)}
                  className="min-h-[40px] px-3 rounded-xl bg-[#2F855A] text-white text-xs font-bold hover:bg-[#246A47] inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>Xong</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2 flex-wrap bg-[#F7F9F5] border border-[#E2EAE0] rounded-xl px-3 py-2">
              {textBlocks.length > 0 ? (
                <>
                  <span className="text-xs text-[#43534A] font-medium">
                    Nhận diện <strong className="text-[#1C2420]">{textBlocks.length}</strong> dòng chữ gốc — chạm trực tiếp vào chữ trên trang để sửa
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowTextOutlines((v) => !v)}
                    className="min-h-[30px] px-2.5 rounded-lg bg-white border border-[#DCE5D9] text-[11px] font-semibold text-[#1C2420] hover:bg-[#EEF3EC] inline-flex items-center gap-1 whitespace-nowrap"
                  >
                    {showTextOutlines ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    <span>{showTextOutlines ? 'Ẩn khung chữ' : 'Hiện khung chữ'}</span>
                  </button>
                </>
              ) : (
                <div className="w-full flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-xs text-[#7C5A1E] font-medium">
                    Trang này là ảnh scan không có lớp chữ gốc — hãy dùng <strong>Thêm chữ mới</strong> hoặc công cụ <strong>OCR</strong>.
                  </span>
                  <button
                    type="button"
                    onClick={() => setMode('text')}
                    className="min-h-[30px] px-2.5 rounded-lg bg-[#1C2420] text-white text-[11px] font-semibold whitespace-nowrap"
                  >
                    Thêm chữ mới
                  </button>
                </div>
              )}
            </div>
          )
        )}

        <div className="bg-[#EEF3EC] rounded-2xl p-3 flex items-center justify-center min-h-[380px] overflow-auto">
          {loadingPage || !pagePreview ? (
            <div className="flex flex-col items-center gap-2 text-[#56655C]">
              <Loader2 className="w-7 h-7 animate-spin text-[#2F855A]" />
              <span className="text-xs font-medium">Đang tải trang & quét lớp chữ...</span>
            </div>
          ) : (
            <div
              ref={stageRef}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              className={`relative w-fit max-w-full touch-none select-none rounded-lg overflow-hidden shadow-sm bg-white ${
                mode === 'edit-text' ? 'cursor-default' : 'cursor-crosshair'
              }`}
            >
              <img
                src={pagePreview}
                alt={`Trang ${pageNum}`}
                draggable={false}
                onLoad={() => {
                  if (stageRef.current) {
                    const h = stageRef.current.getBoundingClientRect().height;
                    if (h > 0) setStageHeightPx(h);
                  }
                }}
                className="max-h-[620px] w-auto block pointer-events-none"
              />

              {/* Layer 1: Live WYSIWYG in-place text replacements (visible in all tool modes) */}
              {pageElements.map((el) => {
                if (el.type !== 'replace-text') return null;
                const padPx = Math.max(1.4, el.fontSizePt * 0.14) * ptToPx;
                const fontPx = Math.max(6, el.fontSizePt * ptToPx);
                return (
                  <React.Fragment key={el.id}>
                    {el.bgColor && el.bgColor !== 'transparent' && (
                      <div
                        style={{
                          left: `calc(${el.coverXNorm * 100}% - ${padPx}px)`,
                          top: `calc(${el.coverYNorm * 100}% - ${padPx}px)`,
                          width: `calc(${el.coverWNorm * 100}% + ${padPx * 2}px)`,
                          height: `calc(${el.coverHNorm * 100}% + ${padPx * 2}px)`,
                          backgroundColor: el.bgColor,
                        }}
                        className="absolute pointer-events-none"
                      />
                    )}
                    {el.text.length > 0 && (
                      <div
                        style={{
                          left: `${el.coverXNorm * 100}%`,
                          top: `calc(${el.baselineNorm * 100}% - ${fontPx * 0.86}px)`,
                          color: el.color,
                          fontSize: `${fontPx}px`,
                          fontFamily: getFontCssStack(el.fontFamily),
                          fontWeight: el.bold ? 700 : 400,
                          fontStyle: el.italic ? 'italic' : 'normal',
                          lineHeight: 1.25,
                        }}
                        className="absolute whitespace-pre pointer-events-none"
                      >
                        {el.text}
                      </div>
                    )}
                  </React.Fragment>
                );
              })}

              {/* Layer 2: SVG overlay for strokes & rectangles */}
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 w-full h-full pointer-events-none">
                {pageElements.map((el) => {
                  if (el.type === 'stroke') {
                    return (
                      <polyline
                        key={el.id}
                        fill="none"
                        stroke={el.color}
                        strokeOpacity={el.opacity}
                        strokeWidth={el.width * 0.2}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={el.points.map((p) => `${p.xNorm * 100},${p.yNorm * 100}`).join(' ')}
                      />
                    );
                  }
                  if (el.type === 'rect') {
                    return (
                      <rect
                        key={el.id}
                        x={el.xNorm * 100}
                        y={el.yNorm * 100}
                        width={el.wNorm * 100}
                        height={el.hNorm * 100}
                        fill={el.color}
                        fillOpacity={el.fillOpacity}
                        stroke={el.color}
                        strokeWidth="0.35"
                      />
                    );
                  }
                  return null;
                })}
                {activeStroke && activeStroke.length > 1 && (
                  <polyline
                    fill="none"
                    stroke={mode === 'highlight' ? '#FACC15' : color}
                    strokeOpacity={mode === 'highlight' ? 0.45 : 1}
                    strokeWidth={mode === 'highlight' ? 2.6 : 0.55}
                    strokeLinecap="round"
                    points={activeStroke.map((p) => `${p.xNorm * 100},${p.yNorm * 100}`).join(' ')}
                  />
                )}
                {dragRect && (
                  <rect
                    x={Math.min(dragRect.x0, dragRect.x1) * 100}
                    y={Math.min(dragRect.y0, dragRect.y1) * 100}
                    width={Math.abs(dragRect.x1 - dragRect.x0) * 100}
                    height={Math.abs(dragRect.y1 - dragRect.y0) * 100}
                    fill={color}
                    fillOpacity="0.18"
                    stroke={color}
                    strokeWidth="0.4"
                  />
                )}
              </svg>

              {/* Layer 3: HTML overlay for added free text & images */}
              {pageElements.map((el) => {
                if (el.type === 'text') {
                  return (
                    <div
                      key={el.id}
                      style={{
                        left: `${el.xNorm * 100}%`,
                        top: `${el.yNorm * 100}%`,
                        color: el.color,
                        fontSize: `${Math.max(10, el.fontSize * ptToPx)}px`,
                        fontFamily: getFontCssStack(el.fontFamily || 'Be Vietnam Pro'),
                      }}
                      className="absolute font-bold whitespace-pre-wrap pointer-events-none leading-snug"
                    >
                      {el.text}
                    </div>
                  );
                }
                if (el.type === 'image') {
                  return (
                    <img
                      key={el.id}
                      src={el.dataUrl}
                      alt="Ảnh chèn"
                      style={{
                        left: `${el.xNorm * 100}%`,
                        top: `${el.yNorm * 100}%`,
                        width: `${el.wNorm * 100}%`,
                      }}
                      className="absolute pointer-events-none rounded border border-dashed border-[#2F855A]"
                    />
                  );
                }
                return null;
              })}

              {/* Layer 4: Clickable detected text-block hitboxes in Sửa chữ gốc mode */}
              {mode === 'edit-text' &&
                textBlocks.map((block) => {
                  const isSelected = selectedBlockId === block.id;
                  const isEdited = Boolean(getReplacementForBlock(block.id));
                  return (
                    <button
                      key={block.id}
                      type="button"
                      title={block.text}
                      aria-label={`Sửa chữ: ${block.text}`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        setSelectedBlockId(block.id);
                        setTimeout(() => quickEditInputRef.current?.focus(), 20);
                      }}
                      style={{
                        left: `calc(${block.xNorm * 100}% - 2px)`,
                        top: `calc(${block.yNorm * 100}% - 2px)`,
                        width: `calc(${block.wNorm * 100}% + 4px)`,
                        height: `calc(${block.hNorm * 100}% + 4px)`,
                        minHeight: '14px',
                      }}
                      className={`absolute rounded-[3px] cursor-text transition-colors ${
                        isSelected
                          ? 'border-2 border-[#2F855A] bg-[#2F855A]/12 ring-2 ring-[#2F855A]/25 z-20'
                          : isEdited
                            ? 'border border-dashed border-[#2F855A]/80 bg-[#2F855A]/5 hover:bg-[#2F855A]/15 z-10'
                            : showTextOutlines
                              ? 'border border-dashed border-[#2F855A]/35 hover:border-[#2F855A] hover:bg-[#2F855A]/10 z-10'
                              : 'border border-transparent hover:border-[#2F855A]/70 hover:bg-[#2F855A]/10 z-10'
                      }`}
                    />
                  );
                })}
            </div>
          )}
        </div>
      </div>

      {/* Controls Inspector */}
      <div className="lg:col-span-4 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
        <div>
          <span className="block text-xs font-semibold text-[#56655C] mb-2">Chọn công cụ chỉnh sửa</span>
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => setMode('edit-text')}
              className={`col-span-2 min-h-[44px] px-3 rounded-xl text-xs font-bold flex items-center justify-center gap-2 transition-colors ${
                mode === 'edit-text'
                  ? 'bg-[#2F855A] text-white shadow-sm'
                  : 'bg-[#E6F4EC] text-[#1C4D35] hover:bg-[#D4ECDF]'
              }`}
            >
              <MousePointerClick className="w-4 h-4 shrink-0" />
              <span>Sửa chữ gốc trên PDF</span>
              {textBlocks.length > 0 && (
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono tabular-nums ${
                    mode === 'edit-text' ? 'bg-white/20 text-white' : 'bg-white text-[#2F855A]'
                  }`}
                >
                  {textBlocks.length}
                </span>
              )}
            </button>

            {[
              { id: 'text', label: 'Thêm chữ mới', icon: Type },
              { id: 'pen', label: 'Vẽ bút', icon: PenLine },
              { id: 'highlight', label: 'Highlight', icon: Highlighter },
              { id: 'rect', label: 'Khung hình', icon: Square },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setSelectedBlockId(null);
                    setMode(item.id as typeof mode);
                  }}
                  className={`min-h-[42px] px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 ${
                    mode === item.id ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{item.label}</span>
                </button>
              );
            })}
            <label
              htmlFor="panda-editor-img-gallery"
              className={`cursor-pointer col-span-2 min-h-[42px] px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 ${
                mode === 'image' ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
              }`}
            >
              <ImagePlus className="w-4 h-4 shrink-0" />
              <span>{pendingImgUrl ? 'Đổi ảnh từ Thư viện (Chạm trang để dán)' : 'Chèn ảnh từ Thư viện ảnh'}</span>
            </label>
          </div>
        </div>

        {/* Direct Text Editing Inspector */}
        {mode === 'edit-text' && (
          <div className="space-y-3 pt-3 border-t border-[#EEF3EC]">
            {selectedBlock ? (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#1C2420]">Đang sửa dòng chữ đã chọn</span>
                  {selectedReplacement && (
                    <button
                      type="button"
                      onClick={() => revertBlockReplacement(selectedBlock.id)}
                      className="text-[11px] font-semibold text-[#2F855A] hover:underline inline-flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Khôi phục gốc</span>
                    </button>
                  )}
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] font-medium text-[#56655C]">Nội dung thay thế</span>
                  <textarea
                    rows={2}
                    value={activeTextVal}
                    placeholder="(Để trống để xóa sạch chữ cũ)"
                    onChange={(e) => upsertBlockReplacement(selectedBlock, { text: e.target.value }, true)}
                    className="w-full rounded-xl border border-[#DCE5D9] px-3 py-2 text-sm text-[#1C2420] focus:outline-none focus:border-[#2F855A]"
                  />
                </label>

                {/* Font family & Bold/Italic */}
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-[#56655C]">
                    Phông chữ (50+ font tiếng Việt &amp; Office tự động tải)
                  </span>
                  <div className="flex items-center gap-1.5">
                    <select
                      aria-label="Chọn phông chữ"
                      value={resolveFontInfo(activeFontFamily).id}
                      onChange={(e) => {
                        const nextFont = e.target.value;
                        upsertBlockReplacement(selectedBlock, { fontFamily: nextFont });
                        ensureFontLoaded(nextFont).catch(() => {});
                      }}
                      style={{ fontFamily: getFontCssStack(activeFontFamily) }}
                      className="flex-1 min-w-0 min-h-[38px] rounded-xl border border-[#DCE5D9] bg-[#FAFBF9] px-2.5 text-xs font-semibold text-[#1C2420] focus:outline-none focus:border-[#2F855A]"
                    >
                      {!selectableFonts.some(
                        (f) => f.id.toLowerCase() === resolveFontInfo(activeFontFamily).id.toLowerCase()
                      ) && (
                        <option value={resolveFontInfo(activeFontFamily).id}>
                          {resolveFontInfo(activeFontFamily).id} (Tự nhận từ PDF)
                        </option>
                      )}
                      {FONT_GROUPS_ORDER.map((cat) => {
                        const group = selectableFonts.filter((f) => f.category === cat);
                        if (group.length === 0) return null;
                        return (
                          <optgroup key={cat} label={FONT_CATEGORY_LABELS[cat]}>
                            {group.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.label}
                              </option>
                            ))}
                          </optgroup>
                        );
                      })}
                    </select>
                    <button
                      type="button"
                      aria-label="Chữ đậm"
                      onClick={() => upsertBlockReplacement(selectedBlock, { bold: !activeBold })}
                      className={`w-9 min-h-[38px] rounded-xl flex items-center justify-center shrink-0 ${
                        activeBold ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                      }`}
                    >
                      <Bold className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Chữ nghiêng"
                      onClick={() => upsertBlockReplacement(selectedBlock, { italic: !activeItalic })}
                      className={`w-9 min-h-[38px] rounded-xl flex items-center justify-center shrink-0 ${
                        activeItalic ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                      }`}
                    >
                      <Italic className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Font size in PDF points */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-[11px] text-[#56655C]">
                    <span className="font-medium">Cỡ chữ (pt)</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() =>
                          upsertBlockReplacement(selectedBlock, {
                            fontSizePt: Math.max(6, Math.round((activeFontSizePt - 0.5) * 10) / 10),
                          })
                        }
                        className="w-6 h-6 rounded bg-[#EEF3EC] font-bold text-[#1C2420]"
                      >
                        -
                      </button>
                      <span className="font-mono font-semibold text-[#1C2420] w-11 text-center">
                        {activeFontSizePt.toFixed(1)}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          upsertBlockReplacement(selectedBlock, {
                            fontSizePt: Math.min(48, Math.round((activeFontSizePt + 0.5) * 10) / 10),
                          })
                        }
                        className="w-6 h-6 rounded bg-[#EEF3EC] font-bold text-[#1C2420]"
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={6}
                    max={48}
                    step={0.5}
                    value={activeFontSizePt}
                    onChange={(e) =>
                      upsertBlockReplacement(selectedBlock, { fontSizePt: Number(e.target.value) })
                    }
                    className="w-full accent-[#2F855A]"
                  />
                </div>

                {/* Text color */}
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-[#56655C]">Màu chữ</span>
                  <div className="flex items-center gap-2 flex-wrap">
                    {[
                      selectedBlock.textColor,
                      '#111827',
                      '#1D4ED8',
                      '#DC2626',
                      '#2F855A',
                      '#4B5563',
                    ]
                      .filter((v, idx, arr) => arr.indexOf(v) === idx)
                      .map((c) => (
                        <button
                          key={c}
                          type="button"
                          aria-label={`Chọn màu chữ ${c}`}
                          title={c === selectedBlock.textColor ? 'Màu gốc tự nhận diện' : c}
                          onClick={() => upsertBlockReplacement(selectedBlock, { color: c })}
                          style={{ backgroundColor: c }}
                          className={`w-8 h-8 rounded-full border-2 transition-transform ${
                            activeColorVal.toUpperCase() === c.toUpperCase()
                              ? 'border-[#2F855A] scale-110 ring-2 ring-[#2F855A]/30'
                              : 'border-[#DCE5D9]'
                          }`}
                        />
                      ))}
                  </div>
                </div>

                {/* Background mask cover color */}
                <div className="space-y-1.5">
                  <span className="block text-[11px] font-medium text-[#56655C]">Màu nền che chữ cũ</span>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {[
                      { label: 'Tự động', value: selectedBlock.bgColor },
                      { label: 'Trắng', value: '#FFFFFF' },
                      { label: 'Kem', value: '#FAF8F2' },
                      { label: 'Xám nhạt', value: '#F3F4F6' },
                    ]
                      .filter((opt, idx, arr) => idx === 0 || arr.findIndex((o) => o.value === opt.value) === idx)
                      .map((opt) => (
                        <button
                          key={opt.label}
                          type="button"
                          onClick={() => upsertBlockReplacement(selectedBlock, { bgColor: opt.value })}
                          className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-semibold inline-flex items-center gap-1.5 border ${
                            activeBgVal.toUpperCase() === opt.value.toUpperCase()
                              ? 'border-[#2F855A] bg-[#E6F4EC] text-[#1C4D35]'
                              : 'border-[#DCE5D9] bg-white text-[#1C2420]'
                          }`}
                        >
                          <span
                            style={{ backgroundColor: opt.value }}
                            className="w-3.5 h-3.5 rounded-full border border-[#C7D5C4] shrink-0"
                          />
                          <span>{opt.label}</span>
                        </button>
                      ))}
                  </div>
                </div>
              </>
            ) : (
              <div className="bg-[#F7F9F5] border border-[#E2EAE0] rounded-2xl p-3.5 space-y-2">
                <p className="text-xs font-semibold text-[#1C2420]">
                  {textBlocks.length > 0
                    ? 'Chạm vào chữ trên trang PDF để sửa'
                    : 'Trang hiện tại không có lớp chữ gốc'}
                </p>
                <p className="text-[11px] text-[#56655C] leading-relaxed">
                  {textBlocks.length > 0
                    ? 'PandaPDF tự nhận diện cỡ chữ, màu mực và màu nền của từng dòng trên file xuất in để bạn sửa trực tiếp sạch đẹp.'
                    : 'Các tệp scan từ giấy là ảnh phẳng nên không thể chọn dòng chữ gốc. Bạn có thể dùng "Thêm chữ mới" hoặc "PDF OCR".'}
                </p>
                {pageReplacedCount > 0 && (
                  <p className="text-[11px] font-semibold text-[#2F855A]">
                    Đã chỉnh sửa {pageReplacedCount} dòng chữ trên trang này.
                  </p>
                )}
              </div>
            )}
          </div>
        )}

        {mode === 'text' && (
          <div className="space-y-2.5 pt-2 border-t border-[#EEF3EC]">
            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[#56655C]">Nội dung chữ (chạm trang để đặt)</span>
              <input
                type="text"
                value={textDraft}
                onChange={(e) => setTextDraft(e.target.value)}
                style={{ fontFamily: getFontCssStack(textFontFamily) }}
                className="w-full min-h-[42px] rounded-xl border border-[#DCE5D9] px-3 text-sm"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[#56655C]">Phông chữ</span>
              <select
                aria-label="Chọn phông chữ thêm mới"
                value={textFontFamily}
                onChange={(e) => {
                  const next = e.target.value;
                  setTextFontFamily(next);
                  ensureFontLoaded(next).catch(() => {});
                }}
                style={{ fontFamily: getFontCssStack(textFontFamily) }}
                className="w-full min-h-[40px] rounded-xl border border-[#DCE5D9] bg-[#FAFBF9] px-3 text-xs font-semibold text-[#1C2420] focus:outline-none focus:border-[#2F855A]"
              >
                {FONT_GROUPS_ORDER.map((cat) => {
                  const group = selectableFonts.filter((f) => f.category === cat);
                  if (group.length === 0) return null;
                  return (
                    <optgroup key={cat} label={FONT_CATEGORY_LABELS[cat]}>
                      {group.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.label}
                        </option>
                      ))}
                    </optgroup>
                  );
                })}
              </select>
            </label>
            <label className="block space-y-1">
              <div className="flex justify-between text-xs text-[#56655C]">
                <span>Cỡ chữ</span>
                <span className="font-mono">{fontSize}px</span>
              </div>
              <input
                type="range"
                min={10}
                max={36}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="w-full accent-[#2F855A]"
              />
            </label>
          </div>
        )}

        {mode !== 'edit-text' && mode !== 'image' && (
          <div>
            <span className="block text-xs font-semibold text-[#56655C] mb-2">Màu nét</span>
            <div className="flex items-center gap-2">
              {['#1C2420', '#2F855A', '#1D4ED8', '#DC2626', '#D97706'].map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`Chọn màu ${c}`}
                  onClick={() => setColor(c)}
                  style={{ backgroundColor: c }}
                  className={`w-9 h-9 rounded-full border-2 transition-transform ${
                    color === c ? 'border-[#2F855A] scale-110 ring-2 ring-[#2F855A]/30' : 'border-white'
                  }`}
                />
              ))}
            </div>
          </div>
        )}

        <div className="space-y-2 pt-2 border-t border-[#EEF3EC]">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={!elementsHistory.canUndo}
              onClick={() => {
                lastTextSnapshotBlockRef.current = null;
                elementsHistory.undo();
              }}
              title="Hoàn tác (Ctrl+Z)"
              className="min-h-[42px] rounded-xl border border-[#DCE5D9] text-xs font-semibold disabled:opacity-40 hover:bg-[#EEF3EC] inline-flex items-center justify-center gap-1.5"
            >
              <Undo2 className="w-4 h-4" />
              <span>Hoàn tác</span>
            </button>
            <button
              type="button"
              disabled={!elementsHistory.canRedo}
              onClick={() => {
                lastTextSnapshotBlockRef.current = null;
                elementsHistory.redo();
              }}
              title="Làm lại (Ctrl+Y)"
              className="min-h-[42px] rounded-xl border border-[#DCE5D9] text-xs font-semibold disabled:opacity-40 hover:bg-[#EEF3EC] inline-flex items-center justify-center gap-1.5"
            >
              <Redo2 className="w-4 h-4" />
              <span>Làm lại</span>
            </button>
          </div>
          <button
            type="button"
            disabled={pageElements.length === 0}
            onClick={() => {
              lastTextSnapshotBlockRef.current = null;
              setSelectedBlockId(null);
              setElements((prev) => prev.filter((x) => x.pageNumber !== pageNum));
            }}
            className="w-full min-h-[40px] rounded-xl border border-[#F3D2CA] text-[#8C3B2B] text-xs font-semibold disabled:opacity-40 hover:bg-[#FDF2F0] inline-flex items-center justify-center gap-1.5"
          >
            <Eraser className="w-4 h-4" />
            <span>Xóa hết chỉnh sửa trên trang này</span>
          </button>
        </div>

        {onChainNextTool && (
          <button
            type="button"
            disabled={processing}
            onClick={handleChainNextTool}
            className="w-full min-h-[46px] px-4 rounded-xl bg-white border border-[#DCE5D9] hover:border-[#2F855A] hover:bg-[#F7FBF8] text-[#1C2420] text-sm font-bold disabled:opacity-45 inline-flex items-center justify-between gap-2 transition-all"
          >
            <span className="inline-flex items-center gap-2">
              {processing ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#2F855A]" />
              ) : (
                <LayoutGrid className="w-4 h-4 text-[#2F855A]" />
              )}
              <span>Công cụ tiếp theo</span>
            </span>
            <ArrowRight className="w-4 h-4 text-[#2F855A]" />
          </button>
        )}

        <button
          type="button"
          disabled={processing || elements.length === 0}
          onClick={handleSaveEdited}
          className="w-full min-h-[48px] rounded-xl bg-[#2F855A] text-white text-sm font-bold hover:bg-[#246A47] disabled:opacity-45 inline-flex items-center justify-center gap-2"
        >
          {processing ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          <span>Áp dụng & Xuất PDF ({elements.length})</span>
          {!processing && <ArrowRight className="w-4 h-4" />}
        </button>
      </div>
      <PandaProgressOverlay open={processing} percent={progress} label="Đang áp dụng chỉnh sửa PDF" />
    </div>
  );
};

/* ============================================================================
 * 2. REDACT PDF STUDIO (Permanent Blackout / Whiteout of Sensitive Info)
 * ========================================================================== */
export const PdfRedactStudio: React.FC<StudioCommonProps> = ({
  initialDoc,
  onResultPdf,
  onChainNextTool,
  onOpenLibPicker,
  pickedDocEvent,
  onHasFileChange,
  resetSeq,
  onNotify,
}) => {
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(initialDoc?.blob ?? null);
  const [pdfName, setPdfName] = useState<string>(initialDoc?.name ?? '');
  const [pageCount, setPageCount] = useState<number>(initialDoc?.pageCount ?? 0);
  const [pageNum, setPageNum] = useState(1);
  const [pagePreview, setPagePreview] = useState<string | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);

  const [boxColor, setBoxColor] = useState<'#000000' | '#FFFFFF' | 'pixelate'>('#000000');
  const [redactTool, setRedactTool] = useState<'brush' | 'rect'>('brush');
  const [brushSize, setBrushSize] = useState<number>(0.026);
  const boxesHistory = useHistoryState<RedactionBox[]>([], 60);
  const boxes = boxesHistory.state;
  const setBoxes = boxesHistory.set;
  const [dragBox, setDragBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [activeBrushPts, setActiveBrushPts] = useState<{ x: number; y: number }[] | null>(null);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useUndoRedoHotkeys({
    enabled: Boolean(pdfBlob),
    canUndo: boxesHistory.canUndo,
    canRedo: boxesHistory.canRedo,
    onUndo: boxesHistory.undo,
    onRedo: boxesHistory.redo,
  });

  const loadPdf = async (blob: Blob, name: string) => {
    const count = await getPdfPageCount(blob);
    setPdfBlob(blob);
    setPdfName(name);
    setPageCount(count);
    setPageNum(1);
    boxesHistory.reset([]);
  };

  useEffect(() => {
    onHasFileChange?.(Boolean(pdfBlob));
  }, [pdfBlob, onHasFileChange]);

  useEffect(() => {
    if (resetSeq && resetSeq > 0) {
      setPdfBlob(null);
      setPdfName('');
      setPageCount(0);
      setPageNum(1);
      setPagePreview(null);
      boxesHistory.reset([]);
    }
  }, [resetSeq, boxesHistory.reset]);

  useEffect(() => {
    if (pickedDocEvent) {
      loadPdf(pickedDocEvent.doc.blob, pickedDocEvent.doc.name);
    }
  }, [pickedDocEvent]);

  useEffect(() => {
    if (!pdfBlob) return;
    let mounted = true;
    setLoadingPage(true);
    renderPdfPage(pdfBlob, pageNum, 1.5)
      .then((res) => {
        if (mounted) setPagePreview(res.dataUrl);
      })
      .finally(() => {
        if (mounted) setLoadingPage(false);
      });
    return () => {
      mounted = false;
    };
  }, [pdfBlob, pageNum]);

  const getNorm = (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = stageRef.current!.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
  };

  const handleApplyRedact = async () => {
    if (!pdfBlob) return;
    setProcessing(true);
    setProgress(10);
    try {
      const out = await applyRedactionsToPdf(pdfBlob, boxes, (p) => setProgress(p));
      await onResultPdf(
        out,
        `${pdfName.replace(/\.pdf$/i, '')}-che-thong-tin.pdf`,
        `Đã xóa vĩnh viễn pixel & lớp chữ của ${boxes.length} vùng thông tin nhạy cảm`
      );
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Lỗi khi bôi đen PDF.');
    } finally {
      setProcessing(false);
      setProgress(0);
    }
  };

  const handleChainNextTool = async () => {
    if (!pdfBlob || !onChainNextTool) return;
    setProcessing(true);
    setProgress(10);
    try {
      if (boxes.length > 0) {
        const out = await applyRedactionsToPdf(pdfBlob, boxes, (p) => setProgress(p));
        onChainNextTool(
          out,
          `${pdfName.replace(/\.pdf$/i, '')}-che-thong-tin.pdf`,
          `Đã xóa vĩnh viễn pixel & lớp chữ của ${boxes.length} vùng thông tin nhạy cảm`
        );
      } else {
        onChainNextTool(pdfBlob, pdfName || 'tai-lieu.pdf');
      }
    } catch (e) {
      onNotify(e instanceof Error ? e.message : 'Lỗi khi áp dụng bôi đen trước khi chuyển công cụ.');
    } finally {
      setProcessing(false);
      setProgress(0);
    }
  };

  if (!pdfBlob) {
    return (
      <div className="bg-white border-2 border-dashed border-[#C7D5C4] rounded-3xl p-8 sm:p-12 text-center space-y-4">
        <input
          ref={fileRef}
          type="file"
          accept="application/pdf"
          className="hidden"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) await loadPdf(f, f.name);
          }}
        />
        <div className="w-11 h-11 rounded-xl bg-[#FBEAE6] text-[#8C3B2B] flex items-center justify-center mx-auto">
          <EyeOff className="w-5 h-5" />
        </div>
        <h3 className="text-base font-extrabold text-[#1C2420]">Che thông tin nhạy cảm thật sự (PDF Redaction)</h3>
        <p className="text-xs text-[#56655C] max-w-md mx-auto">
          Quét ngón tay hoặc kéo khung bôi đen số CCCD, số tài khoản, đơn giá, chữ ký — xóa vĩnh viễn toàn bộ pixel và lớp văn bản gốc bên dưới, không thể khôi phục khi gửi qua Zalo/Email.
        </p>
        <div className="flex flex-wrap justify-center gap-3">
          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="min-h-[46px] px-5 rounded-xl bg-[#2F855A] text-white text-sm font-bold hover:bg-[#246A47] inline-flex items-center gap-2"
          >
            <Upload className="w-4 h-4" />
            <span>Chọn PDF từ máy</span>
          </button>
          <button
            type="button"
            onClick={() => onOpenLibPicker('a')}
            className="min-h-[46px] px-5 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-sm font-semibold hover:bg-[#EEF3EC]"
          >
            Chọn từ Thư viện
          </button>
        </div>
      </div>
    );
  }

  const pageBoxes = boxes.filter((b) => b.pageNumber === pageNum);
  const brushColorVisual = (c: RedactionBox['color']) =>
    c === 'pixelate' ? 'rgba(47, 59, 53, 0.82)' : c;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      <div className="lg:col-span-8 bg-white border border-[#E2EAE0] rounded-3xl p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                setPdfBlob(null);
                setPdfName('');
                setPageCount(0);
                setPageNum(1);
                setPagePreview(null);
                boxesHistory.reset([]);
              }}
              className="min-h-[36px] px-2.5 rounded-lg bg-[#EEF3EC] text-[#1C2420] hover:bg-[#E2EAE0] text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Đổi tệp</span>
            </button>
            <span className="text-xs font-semibold text-[#56655C] truncate">
              {redactTool === 'brush'
                ? 'Quét ngón tay trực tiếp lên số CCCD / TK / đơn giá cần xóa'
                : 'Kéo vẽ khung chữ nhật che thông tin trên trang'}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={pageNum <= 1}
              onClick={() => setPageNum((p) => p - 1)}
              className="min-h-[36px] px-3 rounded-lg bg-[#EEF3EC] text-xs font-semibold disabled:opacity-40"
            >
              Trang trước
            </button>
            <span className="text-xs font-mono tabular-nums px-2">
              {pageNum} / {pageCount}
            </span>
            <button
              type="button"
              disabled={pageNum >= pageCount}
              onClick={() => setPageNum((p) => p + 1)}
              className="min-h-[36px] px-3 rounded-lg bg-[#EEF3EC] text-xs font-semibold disabled:opacity-40"
            >
              Trang sau
            </button>
          </div>
        </div>

        <div className="bg-[#EEF3EC] rounded-2xl p-3 flex items-center justify-center min-h-[380px]">
          {loadingPage || !pagePreview ? (
            <Loader2 className="w-7 h-7 animate-spin text-[#2F855A]" />
          ) : (
            <div
              ref={stageRef}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                const pt = getNorm(e);
                if (redactTool === 'brush') {
                  setActiveBrushPts([pt]);
                } else {
                  setDragBox({ x0: pt.x, y0: pt.y, x1: pt.x, y1: pt.y });
                }
              }}
              onPointerMove={(e) => {
                const pt = getNorm(e);
                if (redactTool === 'brush') {
                  if (!activeBrushPts) return;
                  const last = activeBrushPts[activeBrushPts.length - 1];
                  if (Math.hypot(pt.x - last.x, pt.y - last.y) >= 0.004) {
                    setActiveBrushPts((prev) => (prev ? [...prev, pt] : [pt]));
                  }
                } else {
                  if (!dragBox) return;
                  setDragBox((prev) => (prev ? { ...prev, x1: pt.x, y1: pt.y } : null));
                }
              }}
              onPointerUp={() => {
                if (redactTool === 'brush') {
                  if (activeBrushPts && activeBrushPts.length > 0) {
                    const xs = activeBrushPts.map((p) => p.x);
                    const ys = activeBrushPts.map((p) => p.y);
                    const x0 = Math.max(0, Math.min(...xs) - brushSize);
                    const y0 = Math.max(0, Math.min(...ys) - brushSize);
                    const x1 = Math.min(1, Math.max(...xs) + brushSize);
                    const y1 = Math.min(1, Math.max(...ys) + brushSize);
                    setBoxes((prev) => [
                      ...prev,
                      {
                        id: `red_b_${Date.now()}`,
                        pageNumber: pageNum,
                        kind: 'brush',
                        xNorm: x0,
                        yNorm: y0,
                        wNorm: x1 - x0,
                        hNorm: y1 - y0,
                        points: activeBrushPts,
                        brushRadiusNorm: brushSize,
                        color: boxColor,
                      },
                    ]);
                  }
                  setActiveBrushPts(null);
                  return;
                }
                if (dragBox) {
                  const xNorm = Math.min(dragBox.x0, dragBox.x1);
                  const yNorm = Math.min(dragBox.y0, dragBox.y1);
                  const wNorm = Math.abs(dragBox.x1 - dragBox.x0);
                  const hNorm = Math.abs(dragBox.y1 - dragBox.y0);
                  if (wNorm > 0.01 && hNorm > 0.01) {
                    setBoxes((prev) => [
                      ...prev,
                      {
                        id: `red_${Date.now()}`,
                        pageNumber: pageNum,
                        kind: 'rect',
                        xNorm,
                        yNorm,
                        wNorm,
                        hNorm,
                        color: boxColor,
                      },
                    ]);
                  }
                }
                setDragBox(null);
              }}
              className="relative w-fit max-w-full touch-none select-none cursor-crosshair rounded-lg overflow-hidden shadow-sm bg-white"
            >
              <img src={pagePreview} alt={`Trang ${pageNum}`} draggable={false} className="max-h-[620px] w-auto block pointer-events-none" />
              {/* Rectangular redactions */}
              {pageBoxes
                .filter((b) => b.kind !== 'brush')
                .map((b) => (
                  <div
                    key={b.id}
                    style={{
                      left: `${b.xNorm * 100}%`,
                      top: `${b.yNorm * 100}%`,
                      width: `${b.wNorm * 100}%`,
                      height: `${b.hNorm * 100}%`,
                      backgroundColor: b.color === 'pixelate' ? 'rgba(30, 41, 36, 0.78)' : b.color,
                      backgroundImage:
                        b.color === 'pixelate'
                          ? 'repeating-conic-gradient(#4B5563 0% 25%, #9CA3AF 0% 50%)'
                          : undefined,
                      backgroundSize: b.color === 'pixelate' ? '10px 10px' : undefined,
                    }}
                    className="absolute border border-red-500/80 pointer-events-none"
                  />
                ))}
              {/* Freehand finger-swipe brush redactions */}
              <svg
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="absolute inset-0 w-full h-full pointer-events-none"
              >
                {pageBoxes
                  .filter((b) => b.kind === 'brush' && b.points && b.points.length > 0)
                  .map((b) => {
                    const pts = b.points!;
                    const strokeW = (b.brushRadiusNorm ?? 0.026) * 200;
                    if (pts.length === 1) {
                      return (
                        <circle
                          key={b.id}
                          cx={pts[0].x * 100}
                          cy={pts[0].y * 100}
                          r={strokeW * 0.5}
                          fill={brushColorVisual(b.color)}
                        />
                      );
                    }
                    return (
                      <polyline
                        key={b.id}
                        fill="none"
                        stroke={brushColorVisual(b.color)}
                        strokeWidth={strokeW}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={pts.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                      />
                    );
                  })}
                {activeBrushPts && activeBrushPts.length > 0 && (
                  <polyline
                    fill="none"
                    stroke={brushColorVisual(boxColor)}
                    strokeWidth={brushSize * 200}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeOpacity={0.85}
                    points={activeBrushPts.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                  />
                )}
              </svg>
              {dragBox && (
                <div
                  style={{
                    left: `${Math.min(dragBox.x0, dragBox.x1) * 100}%`,
                    top: `${Math.min(dragBox.y0, dragBox.y1) * 100}%`,
                    width: `${Math.abs(dragBox.x1 - dragBox.x0) * 100}%`,
                    height: `${Math.abs(dragBox.y1 - dragBox.y0) * 100}%`,
                    backgroundColor: boxColor === 'pixelate' ? 'rgba(30, 41, 36, 0.78)' : boxColor,
                  }}
                  className="absolute opacity-80 border border-red-500 pointer-events-none"
                />
              )}
            </div>
          )}
        </div>
      </div>

      <div className="lg:col-span-4 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
        <div className="space-y-1">
          <div className="text-sm font-extrabold text-[#1C2420]">Che thông tin vĩnh viễn</div>
          <div className="text-[11px] font-semibold text-[#8C3B2B] bg-[#FDF2F0] border border-[#F3D2CA] rounded-xl px-2.5 py-1.5">
            Xóa hẳn pixel gốc &amp; lớp chữ bên dưới (không thể copy hay bóc lớp che khi gửi Zalo/Email).
          </div>
        </div>

        {/* Tool mode: Finger Brush vs Rectangle */}
        <div className="space-y-1.5">
          <div className="text-xs font-bold text-[#56655C]">Cách bôi che</div>
          <div className="grid grid-cols-2 gap-1.5 p-1 bg-[#EEF3EC] rounded-xl">
            <button
              type="button"
              onClick={() => setRedactTool('brush')}
              className={`min-h-[38px] rounded-lg text-xs font-bold transition-all ${
                redactTool === 'brush' ? 'bg-white text-[#1C2420] shadow-xs' : 'text-[#56655C]'
              }`}
            >
              Quét ngón tay
            </button>
            <button
              type="button"
              onClick={() => setRedactTool('rect')}
              className={`min-h-[38px] rounded-lg text-xs font-bold transition-all ${
                redactTool === 'rect' ? 'bg-white text-[#1C2420] shadow-xs' : 'text-[#56655C]'
              }`}
            >
              Kéo khung vuông
            </button>
          </div>
        </div>

        {redactTool === 'brush' && (
          <label className="block space-y-1">
            <div className="flex justify-between text-xs text-[#56655C]">
              <span>Độ dày nét quét</span>
              <span className="font-mono font-semibold text-[#1C2420]">{Math.round(brushSize * 1000)}</span>
            </div>
            <input
              type="range"
              min={0.012}
              max={0.055}
              step={0.002}
              value={brushSize}
              onChange={(e) => setBrushSize(Number(e.target.value))}
              className="w-full accent-[#2F855A]"
            />
          </label>
        )}

        {/* Style: Black / White / Irreversible Pixelate */}
        <div className="space-y-1.5">
          <div className="text-xs font-bold text-[#56655C]">Kiểu hủy pixel</div>
          <div className="grid grid-cols-3 gap-1.5">
            <button
              type="button"
              onClick={() => setBoxColor('#000000')}
              className={`min-h-[40px] rounded-xl text-xs font-bold ${
                boxColor === '#000000' ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
              }`}
            >
              Bôi đen
            </button>
            <button
              type="button"
              onClick={() => setBoxColor('#FFFFFF')}
              className={`min-h-[40px] rounded-xl text-xs font-bold ${
                boxColor === '#FFFFFF' ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
              }`}
            >
              Xóa trắng
            </button>
            <button
              type="button"
              onClick={() => setBoxColor('pixelate')}
              className={`min-h-[40px] rounded-xl text-xs font-bold ${
                boxColor === 'pixelate' ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
              }`}
            >
              Khảm mờ
            </button>
          </div>
        </div>

        <div className="text-xs text-[#56655C] tabular-nums">
          Tổng số vùng đã đánh dấu: <strong>{boxes.length}</strong> (trang này: {pageBoxes.length})
        </div>

        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={!boxesHistory.canUndo}
              onClick={boxesHistory.undo}
              title="Hoàn tác (Ctrl+Z)"
              className="min-h-[42px] rounded-xl border border-[#DCE5D9] text-xs font-semibold disabled:opacity-40 hover:bg-[#EEF3EC] inline-flex items-center justify-center gap-1.5"
            >
              <Undo2 className="w-4 h-4" />
              <span>Hoàn tác</span>
            </button>
            <button
              type="button"
              disabled={!boxesHistory.canRedo}
              onClick={boxesHistory.redo}
              title="Làm lại (Ctrl+Y)"
              className="min-h-[42px] rounded-xl border border-[#DCE5D9] text-xs font-semibold disabled:opacity-40 hover:bg-[#EEF3EC] inline-flex items-center justify-center gap-1.5"
            >
              <Redo2 className="w-4 h-4" />
              <span>Làm lại</span>
            </button>
          </div>
          <button
            type="button"
            disabled={boxes.length === 0}
            onClick={() => setBoxes([])}
            className="w-full min-h-[40px] rounded-xl border border-[#F3D2CA] text-[#8C3B2B] text-xs font-semibold disabled:opacity-40 hover:bg-[#FDF2F0] inline-flex items-center justify-center gap-1.5"
          >
            <Trash2 className="w-4 h-4" />
            <span>Xóa hết vùng đã chọn</span>
          </button>
        </div>

        {onChainNextTool && (
          <button
            type="button"
            disabled={processing}
            onClick={handleChainNextTool}
            className="w-full min-h-[46px] px-4 rounded-xl bg-white border border-[#DCE5D9] hover:border-[#2F855A] hover:bg-[#F7FBF8] text-[#1C2420] text-sm font-bold disabled:opacity-45 inline-flex items-center justify-between gap-2 transition-all"
          >
            <span className="inline-flex items-center gap-2">
              {processing ? (
                <Loader2 className="w-4 h-4 animate-spin text-[#2F855A]" />
              ) : (
                <LayoutGrid className="w-4 h-4 text-[#2F855A]" />
              )}
              <span>Công cụ tiếp theo</span>
            </span>
            <ArrowRight className="w-4 h-4 text-[#2F855A]" />
          </button>
        )}

        <button
          type="button"
          disabled={processing || boxes.length === 0}
          onClick={handleApplyRedact}
          className="w-full min-h-[48px] rounded-xl bg-[#2F855A] text-white text-sm font-bold hover:bg-[#246A47] disabled:opacity-45 inline-flex items-center justify-center gap-2"
        >
          {processing ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
          <span>Bôi đen & Xuất PDF ngay</span>
          {!processing && <ArrowRight className="w-4 h-4" />}
        </button>
      </div>
      <PandaProgressOverlay open={processing} percent={progress} label="Đang bôi đen & bảo mật PDF" />
    </div>
  );
};

/* ============================================================================
 * 3. COMPARE TWO PDFs STUDIO (Side-by-Side + Pixel Diff Highlight)
 * ========================================================================== */
export const PdfCompareStudio: React.FC<StudioCommonProps> = ({
  initialDoc,
  onOpenLibPicker,
  pickedDocEvent,
  onHasFileChange,
  resetSeq,
  onNotify,
}) => {
  const [fileA, setFileA] = useState<{ blob: Blob; name: string } | null>(
    initialDoc ? { blob: initialDoc.blob, name: initialDoc.name } : null
  );
  const [fileB, setFileB] = useState<{ blob: Blob; name: string } | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [viewMode, setViewMode] = useState<'diff' | 'side'>('diff');
  const [loading, setLoading] = useState(false);
  const [compareProgress, setCompareProgress] = useState(0);
  const [diffResult, setDiffResult] = useState<{
    imageA: string;
    imageB: string;
    diffImage: string;
    diffPercent: number;
    pagesA: number;
    pagesB: number;
  } | null>(null);

  const inputARef = useRef<HTMLInputElement | null>(null);
  const inputBRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    onHasFileChange?.(Boolean(fileA && fileB));
  }, [fileA, fileB, onHasFileChange]);

  useEffect(() => {
    if (resetSeq && resetSeq > 0) {
      setFileA(null);
      setFileB(null);
      setDiffResult(null);
      setPageNum(1);
    }
  }, [resetSeq]);

  useEffect(() => {
    if (!pickedDocEvent) return;
    if (pickedDocEvent.slot === 'a') {
      setFileA({ blob: pickedDocEvent.doc.blob, name: pickedDocEvent.doc.name });
    } else {
      setFileB({ blob: pickedDocEvent.doc.blob, name: pickedDocEvent.doc.name });
    }
  }, [pickedDocEvent]);

  useEffect(() => {
    if (!fileA || !fileB) return;
    let active = true;
    setLoading(true);
    setCompareProgress(12);
    comparePdfPages(fileA.blob, fileB.blob, pageNum, (p) => {
      if (active) setCompareProgress(p);
    })
      .then((res) => {
        if (active) setDiffResult(res);
      })
      .catch(() => {
        if (active) onNotify('Không thể so sánh 2 tệp PDF này.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [fileA, fileB, pageNum, onNotify]);

  const maxPages = diffResult ? Math.max(diffResult.pagesA, diffResult.pagesB) : 1;

  return (
    <div className="space-y-5">
      <input
        ref={inputARef}
        type="file"
        accept="application/pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) {
            setFileA({ blob: f, name: f.name });
            setPageNum(1);
          }
        }}
      />
      <input
        ref={inputBRef}
        type="file"
        accept="application/pdf"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) {
            setFileB({ blob: f, name: f.name });
            setPageNum(1);
          }
        }}
      />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {[
          { slot: 'a' as const, label: 'Tệp gốc (Bản A)', file: fileA, ref: inputARef },
          { slot: 'b' as const, label: 'Tệp đối chiếu (Bản B)', file: fileB, ref: inputBRef },
        ].map((item) => (
          <div key={item.slot} className="bg-white border border-[#E2EAE0] rounded-2xl p-4 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#56655C]">{item.label}</div>
              <div className="text-sm font-bold text-[#1C2420] truncate mt-0.5">
                {item.file ? item.file.name : 'Chưa chọn tệp PDF'}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => item.ref.current?.click()}
                className="min-h-[40px] px-3 rounded-xl bg-[#2F855A] text-white text-xs font-bold"
              >
                Chọn tệp
              </button>
              <button
                type="button"
                onClick={() => onOpenLibPicker(item.slot)}
                className="min-h-[40px] px-3 rounded-xl bg-[#EEF3EC] text-[#1C2420] text-xs font-semibold"
              >
                Thư viện
              </button>
            </div>
          </div>
        ))}
      </div>

      {loading && (
        <div className="bg-[#FAFDF9] border border-[#DCE8D8] rounded-3xl p-5 sm:p-6">
          <PandaProgressBar
            percent={compareProgress}
            label="Đang so sánh từng điểm ảnh"
            compact
          />
        </div>
      )}

      {!loading && diffResult && (
        <div className="bg-white border border-[#E2EAE0] rounded-3xl p-4 sm:p-6 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-sm font-extrabold text-[#1C2420] tabular-nums">
              Mức khác biệt trang {pageNum}:{' '}
              <span className={diffResult.diffPercent > 0 ? 'text-[#E11D48]' : 'text-[#2F855A]'}>
                {diffResult.diffPercent}%
              </span>
              {diffResult.diffPercent === 0 ? ' · Hoàn toàn giống nhau' : ' · Vùng thay đổi được tô màu đỏ'}
            </div>

            <div className="flex items-center gap-2 flex-wrap">
              <div className="flex items-center gap-1 p-1 bg-[#EEF3EC] rounded-xl">
                <button
                  type="button"
                  onClick={() => setViewMode('diff')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                    viewMode === 'diff' ? 'bg-white text-[#1C2420] shadow-xs' : 'text-[#56655C]'
                  }`}
                >
                  Tô đỏ khác biệt
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('side')}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold ${
                    viewMode === 'side' ? 'bg-white text-[#1C2420] shadow-xs' : 'text-[#56655C]'
                  }`}
                >
                  Đặt 2 bản cạnh nhau
                </button>
              </div>

              {maxPages > 1 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    disabled={pageNum <= 1}
                    onClick={() => setPageNum((p) => p - 1)}
                    className="min-h-[36px] px-2.5 rounded-lg bg-[#EEF3EC] text-xs font-semibold disabled:opacity-40"
                  >
                    Trước
                  </button>
                  <span className="text-xs font-mono tabular-nums px-1.5">
                    {pageNum}/{maxPages}
                  </span>
                  <button
                    type="button"
                    disabled={pageNum >= maxPages}
                    onClick={() => setPageNum((p) => p + 1)}
                    className="min-h-[36px] px-2.5 rounded-lg bg-[#EEF3EC] text-xs font-semibold disabled:opacity-40"
                  >
                    Sau
                  </button>
                </div>
              )}
            </div>
          </div>

          {viewMode === 'diff' ? (
            <div className="rounded-2xl bg-[#EEF3EC] p-4 flex flex-col items-center gap-3">
              <img
                src={diffResult.diffImage}
                alt="Ảnh đối chiếu khác biệt"
                className="max-h-[640px] w-auto object-contain rounded-xl shadow-sm bg-white"
              />
              <button
                type="button"
                onClick={async () => {
                  const res = await fetch(diffResult.diffImage);
                  const blob = await res.blob();
                  downloadBlob(blob, `so-sanh-trang-${pageNum}.png`);
                }}
                className="min-h-[40px] px-4 rounded-xl bg-white border border-[#DCE5D9] text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Download className="w-4 h-4 text-[#2F855A]" />
                <span>Tải ảnh đối chiếu trang {pageNum}</span>
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-2xl bg-[#EEF3EC] p-3 space-y-2">
                <div className="text-xs font-bold text-[#1C2420]">Bản A · {fileA?.name}</div>
                <img src={diffResult.imageA} alt="Bản A" className="w-full rounded-xl bg-white shadow-xs" />
              </div>
              <div className="rounded-2xl bg-[#EEF3EC] p-3 space-y-2">
                <div className="text-xs font-bold text-[#1C2420]">Bản B · {fileB?.name}</div>
                <img src={diffResult.imageB} alt="Bản B" className="w-full rounded-xl bg-white shadow-xs" />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

/* ============================================================================
 * 4. CREATE PDF / CONVERTER (DOCX, TXT, MD, HTML <-> PDF) / WEBPAGE TO PDF
 * ========================================================================== */
export const PdfDocumentBuilderStudio: React.FC<{
  mode: 'create-pdf' | 'converter' | 'webpage-to-pdf';
  onResultPdf: (blob: Blob, filename: string, extraNote?: string) => Promise<void>;
  onChainNextTool?: (blob: Blob, filename: string, extraNote?: string) => void;
  onNotify: (msg: string) => void;
}> = ({ mode, onResultPdf, onChainNextTool, onNotify }) => {
  const [title, setTitle] = useState(mode === 'create-pdf' ? 'Ghi chú tài liệu mới' : '');
  const [subtitle, setSubtitle] = useState('');
  const [bodyText, setBodyText] = useState(
    mode === 'create-pdf'
      ? '# Giới thiệu\nNhập nội dung văn bản của bạn tại đây. Hỗ trợ đầy đủ tiếng Việt có dấu.\n\n## Danh sách đầu mục\n- Mục công việc thứ nhất\n- Mục công việc thứ hai\n- Ghi chú quan trọng cần lưu thành PDF'
      : ''
  );
  const [pageSize, setPageSize] = useState<Exclude<PageSizeOption, 'fit'>>('a4');
  const [fontSize, setFontSize] = useState(12);
  const [attachedImages, setAttachedImages] = useState<string[]>([]);
  const [footerNote, setFooterNote] = useState('PandaPDF');
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [progressLabel, setProgressLabel] = useState('Đang xử lý tài liệu');

  // Converter sub-mode
  const [convertDir, setConvertDir] = useState<'to-pdf' | 'pdf-to-txt'>('to-pdf');
  const [extractedTxt, setExtractedTxt] = useState('');

  // Webpage URL input
  const [webUrl, setWebUrl] = useState('');
  const [fetchingWeb, setFetchingWeb] = useState(false);

  const fileRef = useRef<HTMLInputElement | null>(null);
  const imgRef = useRef<HTMLInputElement | null>(null);
  const builderGalleryId = useId();

  const csvToMarkdownTable = (rawCsv: string): string => {
    const lines = rawCsv
      .replace(/\r\n/g, '\n')
      .split('\n')
      .filter((l) => l.trim().length > 0);
    if (lines.length === 0) return '';

    const parseCsvLine = (line: string): string[] => {
      const cells: string[] = [];
      let cur = '';
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQuotes && line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = !inQuotes;
          }
        } else if ((ch === ',' || ch === ';') && !inQuotes) {
          cells.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
      cells.push(cur.trim());
      return cells;
    };

    return lines
      .map((line) => {
        const cols = parseCsvLine(line).map((c) => c.replace(/\|/g, '/'));
        return `| ${cols.join(' | ')} |`;
      })
      .join('\n');
  };

  const htmlToReadableText = (html: string) => {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    doc.querySelectorAll('script, style, noscript').forEach((n) => n.remove());
    const extractedTitle = doc.querySelector('title')?.textContent?.trim() || '';
    const extractedImages: string[] = [];
    doc.body.querySelectorAll('img').forEach((imgEl) => {
      const src = imgEl.getAttribute('src') || '';
      if (src.startsWith('data:image/') && extractedImages.length < 12) {
        extractedImages.push(src);
      }
    });

    const lines: string[] = [];
    const walkBlock = (node: Element) => {
      const tag = node.tagName;
      if (tag === 'TABLE') {
        const rows = Array.from(node.querySelectorAll('tr'));
        for (const tr of rows) {
          const cells = Array.from(tr.querySelectorAll('th, td')).map((cell) =>
            (cell.textContent || '').replace(/\s+/g, ' ').replace(/\|/g, '/').trim()
          );
          if (cells.some(Boolean)) {
            lines.push(`| ${cells.join(' | ')} |`);
          }
        }
        lines.push('');
        return;
      }
      if (tag === 'H1' || tag === 'H2' || tag === 'H3' || tag === 'P' || tag === 'LI') {
        const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt) return;
        if (tag === 'H1') lines.push(`# ${txt}`);
        else if (tag === 'H2') lines.push(`## ${txt}`);
        else if (tag === 'H3') lines.push(`### ${txt}`);
        else if (tag === 'LI') lines.push(`- ${txt}`);
        else {
          const strongChild = node.children.length === 1 && (node.children[0].tagName === 'STRONG' || node.children[0].tagName === 'B');
          lines.push(strongChild ? `**${txt}**` : txt);
        }
        return;
      }
      for (const child of Array.from(node.children)) {
        walkBlock(child);
      }
    };

    for (const child of Array.from(doc.body.children)) {
      walkBlock(child);
    }

    const fallbackText = doc.body.textContent?.replace(/\n{3,}/g, '\n\n').trim() || '';
    return {
      title: extractedTitle,
      text: lines.length > 0 ? lines.join('\n') : fallbackText,
      images: extractedImages,
    };
  };

  const handleUploadConvertFile = async (file: File) => {
    const lower = file.name.toLowerCase();
    setProcessing(true);
    setProgress(12);
    setProgressLabel(
      convertDir === 'pdf-to-txt' ? 'Đang trích xuất văn bản PDF' : 'Đang đọc nội dung tệp'
    );
    try {
      if (convertDir === 'pdf-to-txt' && (lower.endsWith('.pdf') || file.type === 'application/pdf')) {
        const text = await extractTextFromPdf(file, (p) => setProgress(p));
        setExtractedTxt(text);
        setTitle(file.name.replace(/\.pdf$/i, ''));
        onNotify('Đã trích xuất toàn bộ nội dung văn bản từ PDF!');
      } else if (lower.endsWith('.docx')) {
        const buf = await file.arrayBuffer();
        setProgress(48);
        const res = await mammoth.convertToHtml({ arrayBuffer: buf });
        const parsed = htmlToReadableText(res.value);
        setProgress(100);
        setTitle(file.name.replace(/\.docx$/i, ''));
        setBodyText(parsed.text.trim());
        if (parsed.images.length > 0) {
          setAttachedImages(parsed.images);
        }
        onNotify(
          parsed.images.length > 0
            ? `Đã đọc tệp Word (.docx) kèm cấu trúc bảng & ${parsed.images.length} hình ảnh!`
            : 'Đã đọc xong nội dung & bố cục tệp Word (.docx)!'
        );
      } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        const raw = await file.text();
        setProgress(65);
        const parsed = htmlToReadableText(raw);
        setProgress(100);
        setTitle(parsed.title || file.name.replace(/\.html?$/i, ''));
        setBodyText(parsed.text);
        if (parsed.images.length > 0) {
          setAttachedImages(parsed.images);
        }
        onNotify('Đã phân tích nội dung & bố cục tệp HTML!');
      } else if (lower.endsWith('.csv')) {
        const raw = await file.text();
        setProgress(100);
        setTitle(file.name.replace(/\.csv$/i, ''));
        setBodyText(csvToMarkdownTable(raw));
        onNotify('Đã chuyển bảng dữ liệu CSV sẵn sàng xuất PDF!');
      } else {
        const raw = await file.text();
        setProgress(100);
        setTitle(file.name.replace(/\.[^.]+$/, ''));
        setBodyText(raw);
        onNotify(`Đã đọc nội dung tệp ${file.name}!`);
      }
    } catch {
      onNotify('Không đọc được định dạng tệp này.');
    } finally {
      setProcessing(false);
      setProgress(0);
    }
  };

  const handleFetchUrl = async () => {
    if (!webUrl.trim()) return;
    setFetchingWeb(true);
    try {
      const target = webUrl.trim().startsWith('http') ? webUrl.trim() : `https://${webUrl.trim()}`;
      const res = await fetch(target);
      const html = await res.text();
      const parsed = htmlToReadableText(html);
      setTitle(parsed.title || target);
      setSubtitle(target);
      setBodyText(parsed.text);
      if (parsed.images.length > 0) {
        setAttachedImages(parsed.images);
      }
      onNotify('Đã tải nội dung trang web thành công!');
    } catch {
      onNotify(
        'Trang web này chặn truy cập chéo (CORS). Bạn hãy tải tệp .HTML về máy hoặc dán nội dung trang vào khung bên dưới để xuất PDF ngay.'
      );
    } finally {
      setFetchingWeb(false);
    }
  };

  const compileDocumentPdf = async (): Promise<{ blob: Blob; filename: string; extraNote: string } | null> => {
    if (!bodyText.trim() && !title.trim()) {
      onNotify('Vui lòng nhập hoặc tải nội dung trước khi tạo PDF.');
      return null;
    }
    setProgress(25);
    const finalBody =
      mode === 'webpage-to-pdf' && bodyText.trim().startsWith('<')
        ? htmlToReadableText(bodyText).text
        : bodyText;

    setProgress(62);
    const blob = await renderDocumentTextToPdf({
      title: title.trim() || undefined,
      subtitle: subtitle.trim() || undefined,
      bodyText: finalBody,
      pageSize,
      fontSize,
      attachedImages,
      footerNote: footerNote.trim() || undefined,
    });
    setProgress(100);

    const slug = (title.trim() || 'tai-lieu-moi').replace(/[^\p{L}\p{N}\-_ ]/gu, '').trim().slice(0, 40) || 'tai-lieu';
    return {
      blob,
      filename: `${slug}.pdf`,
      extraNote: `Khổ ${pageSize.toUpperCase()} · ${formatBytes(blob.size)}`,
    };
  };

  const handleBuildPdf = async () => {
    setProcessing(true);
    setProgress(12);
    setProgressLabel('Đang tạo tài liệu PDF');
    try {
      const built = await compileDocumentPdf();
      if (!built) return;
      await onResultPdf(built.blob, built.filename, built.extraNote);
    } finally {
      setProcessing(false);
      setProgress(0);
    }
  };

  const handleChainNextTool = async () => {
    if (!onChainNextTool) return;
    setProcessing(true);
    setProgress(12);
    setProgressLabel('Đang tạo tài liệu PDF');
    try {
      const built = await compileDocumentPdf();
      if (!built) return;
      onChainNextTool(built.blob, built.filename, built.extraNote);
    } finally {
      setProcessing(false);
      setProgress(0);
    }
  };

  return (
    <div className="space-y-5">
      <input
        ref={fileRef}
        type="file"
        accept={
          mode === 'webpage-to-pdf'
            ? '.html,.htm,text/html'
            : convertDir === 'pdf-to-txt'
            ? 'application/pdf'
            : '.docx,.txt,.md,.csv,.html,.htm'
        }
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) handleUploadConvertFile(f);
        }}
      />
      <input
        id={builderGalleryId}
        ref={imgRef}
        type="file"
        accept="image/*"
        multiple
        className="sr-only"
        onChange={async (e) => {
          const files = Array.from(e.target.files || []).filter(isImageFile);
          e.target.value = '';
          const urls: string[] = [];
          for (const f of files) {
            try {
              urls.push(await imageFileToNormalizedDataUrl(f, 1800));
            } catch {
              // Skip unreadable image
            }
          }
          if (urls.length > 0) {
            setAttachedImages((prev) => [...prev, ...urls]);
            onNotify(`Đã đính kèm ${urls.length} ảnh từ Thư viện ảnh!`);
          }
        }}
      />

      {mode === 'converter' && (
        <div className="bg-white border border-[#E2EAE0] rounded-2xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-[#EEF3EC] rounded-xl w-fit">
            <button
              type="button"
              onClick={() => setConvertDir('to-pdf')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold ${
                convertDir === 'to-pdf' ? 'bg-white text-[#1C2420] shadow-xs' : 'text-[#56655C]'
              }`}
            >
              DOCX / TXT / HTML → PDF
            </button>
            <button
              type="button"
              onClick={() => setConvertDir('pdf-to-txt')}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold ${
                convertDir === 'pdf-to-txt' ? 'bg-white text-[#1C2420] shadow-xs' : 'text-[#56655C]'
              }`}
            >
              PDF → Văn bản (.TXT)
            </button>
          </div>

          <button
            type="button"
            onClick={() => fileRef.current?.click()}
            className="min-h-[42px] px-4 rounded-xl bg-[#2F855A] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
          >
            <FilePlus2 className="w-4 h-4" />
            <span>{convertDir === 'pdf-to-txt' ? 'Chọn tệp PDF' : 'Chọn tệp Word / TXT / HTML'}</span>
          </button>
        </div>
      )}

      {mode === 'webpage-to-pdf' && (
        <div className="bg-white border border-[#E2EAE0] rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex flex-col sm:flex-row gap-2.5">
            <div className="relative flex-1">
              <Globe className="w-4 h-4 text-[#56655C] absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="url"
                value={webUrl}
                onChange={(e) => setWebUrl(e.target.value)}
                placeholder="Nhập đường dẫn trang web (https://...) hoặc tải tệp .HTML"
                className="w-full min-h-[44px] pl-10 pr-3.5 rounded-xl border border-[#DCE5D9] text-sm"
              />
            </div>
            <button
              type="button"
              disabled={fetchingWeb}
              onClick={handleFetchUrl}
              className="min-h-[44px] px-4 rounded-xl bg-[#1C2420] text-white text-xs font-bold whitespace-nowrap inline-flex items-center justify-center gap-1.5"
            >
              {fetchingWeb && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              <span>Tải nội dung URL</span>
            </button>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="min-h-[44px] px-4 rounded-xl border border-[#DCE5D9] bg-[#F7F9F5] text-[#1C2420] text-xs font-semibold whitespace-nowrap"
            >
              Mở tệp .HTML
            </button>
          </div>
        </div>
      )}

      {/* PDF -> TXT Output Mode */}
      {mode === 'converter' && convertDir === 'pdf-to-txt' ? (
        <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-sm font-bold text-[#1C2420] flex items-center gap-2">
              <FileText className="w-4 h-4 text-[#2F855A]" />
              Nội dung trích xuất từ PDF
            </span>
            {extractedTxt && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    navigator.clipboard.writeText(extractedTxt);
                    onNotify('Đã sao chép văn bản!');
                  }}
                  className="min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Sao chép</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadBlob(
                      new Blob([extractedTxt], { type: 'text/plain;charset=utf-8' }),
                      `${title || 'trich-xuat'}.txt`
                    )
                  }
                  className="min-h-[38px] px-3 rounded-xl bg-[#2F855A] text-white text-xs font-bold inline-flex items-center gap-1"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Tải .TXT</span>
                </button>
              </div>
            )}
          </div>
          <textarea
            value={extractedTxt}
            onChange={(e) => setExtractedTxt(e.target.value)}
            rows={12}
            placeholder="Nhấn 'Chọn tệp PDF' ở trên để chuyển nội dung PDF sang văn bản..."
            className="w-full rounded-2xl border border-[#DCE5D9] p-3.5 text-sm font-mono leading-relaxed"
          />
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          <div className="lg:col-span-8 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#56655C]">Tiêu đề tài liệu</span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Ví dụ: Biên bản cuộc họp..."
                  className="w-full min-h-[42px] rounded-xl border border-[#DCE5D9] px-3 text-sm font-semibold"
                />
              </label>
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-[#56655C]">Phụ đề / Nguồn (tùy chọn)</span>
                <input
                  type="text"
                  value={subtitle}
                  onChange={(e) => setSubtitle(e.target.value)}
                  placeholder="Ngày tạo hoặc đường dẫn nguồn..."
                  className="w-full min-h-[42px] rounded-xl border border-[#DCE5D9] px-3 text-sm"
                />
              </label>
            </div>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[#56655C]">
                {mode === 'webpage-to-pdf'
                  ? 'Mã HTML hoặc nội dung bài viết web (hỗ trợ # Tiêu đề, - Gạch đầu dòng)'
                  : 'Nội dung văn bản (hỗ trợ # Tiêu đề lớn, ## Mục nhỏ, - Gạch đầu dòng)'}
              </span>
              <textarea
                value={bodyText}
                onChange={(e) => setBodyText(e.target.value)}
                rows={12}
                placeholder="Nhập hoặc dán nội dung tại đây..."
                className="w-full rounded-2xl border border-[#DCE5D9] p-3.5 text-sm leading-relaxed focus:outline-none focus:border-[#2F855A]"
              />
            </label>

            {attachedImages.length > 0 && (
              <div className="flex items-center gap-2.5 overflow-x-auto pb-1">
                {attachedImages.map((src, idx) => (
                  <div key={idx} className="relative shrink-0 w-20 h-20 rounded-xl overflow-hidden border border-[#DCE5D9]">
                    <img src={src} alt={`Ảnh ${idx + 1}`} className="w-full h-full object-cover" />
                    <button
                      type="button"
                      onClick={() => setAttachedImages((prev) => prev.filter((_, i) => i !== idx))}
                      className="absolute top-1 right-1 w-6 h-6 rounded-full bg-black/70 text-white flex items-center justify-center"
                      aria-label="Xóa ảnh"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-4 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
            <div className="text-sm font-extrabold text-[#1C2420]">Định dạng trang xuất</div>

            <div>
              <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Khổ giấy</span>
              <div className="grid grid-cols-4 gap-1.5">
                {(
                  [
                    { id: 'a3', label: 'A3' },
                    { id: 'a4', label: 'A4' },
                    { id: 'a5', label: 'A5' },
                    { id: 'b4', label: 'B4' },
                    { id: 'b5', label: 'B5' },
                    { id: 'letter', label: 'Letter' },
                    { id: 'legal', label: 'Legal' },
                  ] as const
                ).map((sz) => (
                  <button
                    key={sz.id}
                    type="button"
                    onClick={() => setPageSize(sz.id)}
                    className={`min-h-[38px] rounded-xl text-xs font-semibold ${
                      pageSize === sz.id ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                    }`}
                  >
                    {sz.label}
                  </button>
                ))}
              </div>
            </div>

            <label className="block space-y-1">
              <div className="flex justify-between text-xs text-[#56655C]">
                <span>Cỡ chữ nội dung</span>
                <span className="font-mono">{fontSize} pt</span>
              </div>
              <input
                type="range"
                min={10}
                max={18}
                value={fontSize}
                onChange={(e) => setFontSize(Number(e.target.value))}
                className="w-full accent-[#2F855A]"
              />
            </label>

            <label className="block space-y-1">
              <span className="text-xs font-semibold text-[#56655C]">Chân trang (Footer)</span>
              <input
                type="text"
                value={footerNote}
                onChange={(e) => setFooterNote(e.target.value)}
                className="w-full min-h-[40px] rounded-xl border border-[#DCE5D9] px-3 text-xs"
              />
            </label>

            <label
              htmlFor={builderGalleryId}
              className="cursor-pointer w-full min-h-[42px] rounded-xl border border-[#DCE5D9] text-xs font-semibold text-[#1C2420] hover:bg-[#EEF3EC] inline-flex items-center justify-center gap-1.5"
            >
              <ImagePlus className="w-4 h-4 text-[#2F855A]" />
              <span>Đính kèm ảnh từ Thư viện ảnh ({attachedImages.length})</span>
            </label>

            {onChainNextTool && (
              <button
                type="button"
                disabled={processing}
                onClick={handleChainNextTool}
                className="w-full min-h-[46px] px-4 rounded-xl bg-white border border-[#DCE5D9] hover:border-[#2F855A] hover:bg-[#F7FBF8] text-[#1C2420] text-sm font-bold disabled:opacity-45 inline-flex items-center justify-between gap-2 transition-all"
              >
                <span className="inline-flex items-center gap-2">
                  {processing ? (
                    <Loader2 className="w-4 h-4 animate-spin text-[#2F855A]" />
                  ) : (
                    <LayoutGrid className="w-4 h-4 text-[#2F855A]" />
                  )}
                  <span>Công cụ tiếp theo</span>
                </span>
                <ArrowRight className="w-4 h-4 text-[#2F855A]" />
              </button>
            )}

            <button
              type="button"
              disabled={processing}
              onClick={handleBuildPdf}
              className="w-full min-h-[48px] rounded-xl bg-[#2F855A] text-white text-sm font-bold hover:bg-[#246A47] inline-flex items-center justify-center gap-2"
            >
              {processing ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              <span>Tạo & Xuất PDF ngay</span>
              {!processing && <ArrowRight className="w-4 h-4" />}
            </button>
          </div>
        </div>
      )}
      <PandaProgressOverlay open={processing} percent={progress} label={progressLabel} />
    </div>
  );
};

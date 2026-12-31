import React, { useEffect, useId, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Eye,
  EyeOff,
  FilePlus2,
  FileText,
  FolderOpen,
  ImagePlus,
  Layers,
  LayoutGrid,
  Loader2,
  Lock,
  Move,
  NotebookPen,
  PenTool,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  Share2,
  Stamp,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import { useHistoryState, useUndoRedoHotkeys } from '../hooks/useHistoryState';
import { createWorker } from 'tesseract.js';
import { PANDA_ASSETS, PDF24_TOOLS } from '../constants/assets';
import { PandaProgressOverlay } from './PandaProgressBar';
import {
  imageFileToNormalizedDataUrl,
  isImageFile,
  rotateImageDataUrl90,
} from '../lib/imageProcessing';
import {
  PDF_DPI_OPTIONS,
  SignaturePlacement,
  SplitPageGroup,
  SplitPdfOutputFile,
  addPageNumbersPdf,
  buildCutPointGroups,
  buildFixedChunkGroups,
  compressPdfSmart,
  compressPdfToTargetSize,
  extractImagesFromPdf,
  formatPageIndicesLabel,
  getPdfPageCount,
  getTargetPixelsForPage,
  imagesToPdf,
  mergePdfs,
  organizePdf,
  overlayPdfs,
  parsePageRangeExpression,
  parseSplitRangeGroups,
  pdfToImages,
  protectPdfWithPassword,
  renderPdfPage,
  renderPdfThumbnailRange,
  signPdf,
  splitPdf,
  splitPdfIntoMultipleFiles,
  unlockPdfWithPassword,
  watermarkPdf,
} from '../lib/pdfEngine';
import { useBackHandler } from '../lib/appBackNav';
import { downloadBlob, formatBytes, shareOrDownloadBlob } from '../lib/storage';
import {
  MarginOption,
  PageOrientation,
  PageSizeOption,
  PdfDpiOption,
  SavedDocument,
  SavedSignature,
  ToolId,
  UserPreferences,
} from '../types';
import {
  PdfCompareStudio,
  PdfDocumentBuilderStudio,
  PdfEditorStudio,
  PdfRedactStudio,
} from './AdvancedPdfStudios';
import { NewPdfToolStudios } from './NewPdfToolStudios';
import { TableToExcelStudio } from './TableToExcelStudio';
import { OFFICE_STAMP_PRESETS, renderOfficeStampPng } from '../lib/stampGenerator';
import { NextToolMatrixModal } from './NextToolMatrixModal';
import { PandaImage } from './PandaImage';
import {
  PdfReviewBeforeExportModal,
  PendingPdfReview,
} from './PdfReviewBeforeExportModal';
import { SignatureModalTab, SignaturePadModal } from './SignaturePadModal';
import { StepFlowBar, StepItem } from './StepFlowBar';

interface ToolWorkspaceProps {
  toolId: Exclude<ToolId, 'scan' | 'reader'>;
  initialDoc?: SavedDocument | null;
  libraryDocs: SavedDocument[];
  signatures: SavedSignature[];
  preferences: UserPreferences;
  backLabel?: string;
  onBack: () => void;
  onSaveDocument: (doc: SavedDocument) => Promise<void>;
  onSaveSignature: (sig: SavedSignature) => void;
  onOpenToolWithDoc?: (toolId: ToolId, doc: SavedDocument) => void;
  onSendToNote?: (payload: { title?: string; text?: string; imageDataUrl?: string }) => void;
  onNotify: (msg: string) => void;
}

interface PdfFileItem {
  id: string;
  name: string;
  blob: Blob;
  pageCount: number;
  sizeBytes: number;
}

interface OrgPageItem {
  id: string;
  sourceIndex: number;
  pageNumber: number;
  thumbnail: string;
  rotationDelta: number;
}

interface PlacedSignature extends SignaturePlacement {
  id: string;
}

const LIVE_PREVIEW_TOOL_IDS = new Set<ToolId>([
  'watermark',
  'page-numbers',
  'overlay',
  'compress',
  'optimize-web',
  'pdf-to-images',
  'extract-images',
  'protect',
]);

const THUMB_PAGE_SIZE = 48;

const SPLIT_GROUP_STYLES = [
  { border: 'border-[#2F855A]', bg: 'bg-[#E6F4EC]', badge: 'bg-[#2F855A] text-white' },
  { border: 'border-[#2563EB]', bg: 'bg-[#EFF6FF]', badge: 'bg-[#2563EB] text-white' },
  { border: 'border-[#D97706]', bg: 'bg-[#FFFBEB]', badge: 'bg-[#D97706] text-white' },
  { border: 'border-[#E11D48]', bg: 'bg-[#FFF1F2]', badge: 'bg-[#E11D48] text-white' },
  { border: 'border-[#7C3AED]', bg: 'bg-[#F5F3FF]', badge: 'bg-[#7C3AED] text-white' },
  { border: 'border-[#0D9488]', bg: 'bg-[#F0FDFA]', badge: 'bg-[#0D9488] text-white' },
] as const;

export const ToolWorkspace: React.FC<ToolWorkspaceProps> = ({
  toolId,
  initialDoc,
  libraryDocs,
  signatures,
  preferences,
  backLabel = 'Công cụ',
  onBack,
  onSaveDocument,
  onSaveSignature,
  onOpenToolWithDoc,
  onSendToNote,
  onNotify,
}) => {
  const toolMeta = PDF24_TOOLS.find((t) => t.id === toolId)!;

  // Common state (history-backed for Undo/Redo across Merge, Images-to-PDF, Organize & Rotate)
  const pdfFilesHistory = useHistoryState<PdfFileItem[]>([], 50);
  const pdfFiles = pdfFilesHistory.state;
  const setPdfFiles = pdfFilesHistory.set;
  const [overlayFile, setOverlayFile] = useState<PdfFileItem | null>(null);
  const imageItemsHistory = useHistoryState<{ id: string; name: string; dataUrl: string }[]>([], 50);
  const imageItems = imageItemsHistory.state;
  const setImageItems = imageItemsHistory.set;
  const [thumbMap, setThumbMap] = useState<Record<number, string>>({});
  const [thumbPageIndex, setThumbPageIndex] = useState(0);
  const [loadingThumbSlice, setLoadingThumbSlice] = useState(false);
  const orgPagesHistory = useHistoryState<OrgPageItem[]>([], 50);
  const orgPages = orgPagesHistory.state;
  const setOrgPages = orgPagesHistory.set;
  const [loadingInput, setLoadingInput] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [studioHasFile, setStudioHasFile] = useState(Boolean(initialDoc));
  const [studioResetSeq, setStudioResetSeq] = useState(0);

  // Library picker targeting (supports main, overlay, or studio A/B slots)
  const [showLibPicker, setShowLibPicker] = useState(false);
  const [libPickSlot, setLibPickSlot] = useState<'a' | 'b' | 'overlay'>('a');
  const [pickedDocEvent, setPickedDocEvent] = useState<{ doc: SavedDocument; slot: 'a' | 'b'; seq: number } | null>(null);

  // Result, Live Inline Preview & Workflow Chaining state
  const [pendingReview, setPendingReview] = useState<PendingPdfReview | null>(null);
  const [resultBlob, setResultBlob] = useState<Blob | null>(null);
  const [resultName, setResultName] = useState('');
  const [resultMeta, setResultMeta] = useState('');
  const [lastSavedDoc, setLastSavedDoc] = useState<SavedDocument | null>(null);
  const [exportedImages, setExportedImages] = useState<{ pageNumber: number; dataUrl: string; blob: Blob; label?: string }[]>([]);
  const [exportedPdfs, setExportedPdfs] = useState<SplitPdfOutputFile[]>([]);
  const [savingAllSplitPdfs, setSavingAllSplitPdfs] = useState(false);
  const [exportedZip, setExportedZip] = useState<Blob | null>(null);
  const [livePageNum, setLivePageNum] = useState(1);
  const [livePagePreview, setLivePagePreview] = useState<string | null>(null);
  const [livePreviewLoading, setLivePreviewLoading] = useState(false);
  const [overlayPagePreview, setOverlayPagePreview] = useState<string | null>(null);
  const [chainingToolId, setChainingToolId] = useState<ToolId | null>(null);
  const [showNextToolMatrix, setShowNextToolMatrix] = useState(false);
  const [pendingStudioChain, setPendingStudioChain] = useState<{
    blob: Blob;
    filename: string;
    extraNote?: string;
  } | null>(null);
  const [customExportName, setCustomExportName] = useState('');
  const loadSeqRef = useRef(0);
  const thumbReqRef = useRef(0);

  // Split / Extract / Delete state
  const [selectedPages, setSelectedPages] = useState<number[]>([]);
  const [rangeInput, setRangeInput] = useState('');
  const [extractAsSeparateZip, setExtractAsSeparateZip] = useState(false);
  const [splitMode, setSplitMode] = useState<'ranges' | 'every-n' | 'every-page'>('ranges');
  const [splitChunkSize, setSplitChunkSize] = useState(2);
  const [splitCutPoints, setSplitCutPoints] = useState<number[]>([]);

  // Compress & Web Optimize state
  const [compressMode, setCompressMode] = useState<'raster' | 'lossless' | 'target'>('raster');
  const [compressDpi, setCompressDpi] = useState(toolId === 'optimize-web' ? 120 : 140);
  const [compressQuality, setCompressQuality] = useState(toolId === 'optimize-web' ? 0.64 : 0.68);
  const [webGrayscale, setWebGrayscale] = useState(false);
  const [targetSizeMb, setTargetSizeMb] = useState<number>(1);
  const [targetAllowGray, setTargetAllowGray] = useState<boolean>(true);

  // Images -> PDF state
  const [imgPageSize, setImgPageSize] = useState<PageSizeOption>(preferences.defaultPageSize);
  const [imgOrientation, setImgOrientation] = useState<PageOrientation>('portrait');
  const [imgMargin, setImgMargin] = useState<MarginOption>('small');
  const [imgQuality, setImgQuality] = useState<number>(preferences.defaultQuality);
  const [imgDpi, setImgDpi] = useState<PdfDpiOption>(preferences.defaultDpi ?? 200);

  // PDF -> Images state
  const [imgOutFormat, setImgOutFormat] = useState<'png' | 'jpeg'>('png');
  const [imgOutDpi, setImgOutDpi] = useState(160);

  // Sign PDF state
  const [signPageNum, setSignPageNum] = useState(1);
  const [signPagePreview, setSignPagePreview] = useState<string | null>(null);
  const [selectedSigId, setSelectedSigId] = useState<string | null>(signatures[0]?.id ?? null);
  const sigPlacementsHistory = useHistoryState<PlacedSignature[]>([], 60);
  const sigPlacements = sigPlacementsHistory.state;
  const setSigPlacements = sigPlacementsHistory.set;
  const [selectedPlacementId, setSelectedPlacementId] = useState<string | null>(null);
  const [sigWidthNorm, setSigWidthNorm] = useState(0.28);
  const [showSigPad, setShowSigPad] = useState(false);
  const [sigPadTab, setSigPadTab] = useState<SignatureModalTab>('draw');
  const signStageRef = useRef<HTMLDivElement | null>(null);
  const sigGestureRef = useRef<{
    type: 'move' | 'resize-br' | 'resize-bl';
    id: string;
    startClientX: number;
    startClientY: number;
    origXNorm: number;
    origYNorm: number;
    origWidthNorm: number;
    stageWidth: number;
    stageHeight: number;
    hasPushedSnapshot: boolean;
  } | null>(null);

  // Watermark state
  const [wmText, setWmText] = useState('BẢN SAO');
  const [wmColor, setWmColor] = useState('#2F855A');
  const [wmOpacity, setWmOpacity] = useState(0.24);
  const [wmFontSize, setWmFontSize] = useState(48);
  const [wmAngle, setWmAngle] = useState(-35);
  const [wmTiled, setWmTiled] = useState(false);

  // Page numbers state
  const [pnFormat, setPnFormat] = useState<'number' | 'of-total' | 'trang'>('trang');
  const [pnPosition, setPnPosition] = useState<'bottom-center' | 'bottom-right' | 'bottom-left' | 'top-right'>('bottom-center');
  const [pnFontSize, setPnFontSize] = useState(13);
  const [pnStart, setPnStart] = useState(1);

  // OCR state
  const [ocrSourceUrl, setOcrSourceUrl] = useState<string | null>(null);
  const [ocrLang, setOcrLang] = useState<'vie+eng' | 'vie' | 'eng'>('vie+eng');
  const [ocrPdfPage, setOcrPdfPage] = useState(1);
  const [ocrScope, setOcrScope] = useState<'single' | 'all'>('single');
  const [ocrText, setOcrText] = useState('');
  const [ocrStatus, setOcrStatus] = useState('');

  // Protect & Unlock state
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPass, setShowPass] = useState(false);
  const [allowPrint, setAllowPrint] = useState(true);
  const [allowCopy, setAllowCopy] = useState(false);

  // Overlay state
  const [overlayMode, setOverlayMode] = useState<'repeat-first' | 'page-by-page'>('repeat-first');
  const [overlayOpacity, setOverlayOpacity] = useState(0.85);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const overlayInputRef = useRef<HTMLInputElement | null>(null);
  const toolInputUid = useId();
  const fileInputId = `${toolInputUid}-file`;
  const galleryInputId = `${toolInputUid}-gallery`;
  const cameraInputId = `${toolInputUid}-camera`;
  const imageFilesInputId = `${toolInputUid}-imgfiles`;

  const singlePdf = pdfFiles[0] ?? null;

  const isBuilderTool =
    toolId === 'create-pdf' || toolId === 'converter' || toolId === 'webpage-to-pdf';
  const isCompareTool = toolId === 'compare';
  const isOcrTool = toolId === 'ocr';
  const isNewPdfStudioTool =
    toolId === 'crop-pdf' ||
    toolId === 'nup-pdf' ||
    toolId === 'pdf-to-word' ||
    toolId === 'resize-pdf' ||
    toolId === 'remove-blank-pages' ||
    toolId === 'flatten-pdf';
  const isFileDelegatedStudio =
    toolId === 'edit-pdf' ||
    toolId === 'redact' ||
    toolId === 'compare' ||
    toolId === 'table-to-excel' ||
    isNewPdfStudioTool;

  const isDelegatedStudio = isFileDelegatedStudio || isBuilderTool;

  const resetResult = () => {
    setPendingReview(null);
    setPendingStudioChain(null);
    setResultBlob(null);
    setResultName('');
    setResultMeta('');
    setLastSavedDoc(null);
    setExportedImages([]);
    setExportedPdfs([]);
    setExportedZip(null);
  };

  const handleResetToStep1 = () => {
    resetResult();
    pdfFilesHistory.reset([]);
    setOverlayFile(null);
    setOverlayPagePreview(null);
    imageItemsHistory.reset([]);
    setThumbMap({});
    setThumbPageIndex(0);
    orgPagesHistory.reset([]);
    setSelectedPages([]);
    setRangeInput('');
    setSplitCutPoints([]);
    sigPlacementsHistory.reset([]);
    setSelectedPlacementId(null);
    setSignPagePreview(null);
    setLivePageNum(1);
    setLivePagePreview(null);
    setCustomExportName('');
    setOcrSourceUrl(null);
    setOcrScope('single');
    setOcrText('');
    setOcrStatus('');
    if (isFileDelegatedStudio) {
      setStudioResetSeq((s) => s + 1);
      setStudioHasFile(false);
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const loadSinglePdfDetails = async (item: PdfFileItem) => {
    const seq = ++loadSeqRef.current;
    setLoadingInput(true);
    try {
      if (
        toolId === 'split' ||
        toolId === 'extract-pages' ||
        toolId === 'delete-pages' ||
        toolId === 'rotate' ||
        toolId === 'organize'
      ) {
        setThumbPageIndex(0);
        setThumbMap({});

        // Initialize full page models for ALL pages (even >50 pages) so no page is ever dropped
        const allPageNums = Array.from({ length: item.pageCount }, (_, i) => i + 1);
        if (toolId === 'split') {
          if (item.pageCount >= 2) {
            const mid = Math.ceil(item.pageCount / 2);
            setSplitCutPoints([mid]);
            setRangeInput(`1-${mid}, ${mid + 1}-${item.pageCount}`);
          } else {
            setSplitCutPoints([]);
            setRangeInput('1');
          }
          setSelectedPages(allPageNums);
        }
        if (toolId === 'extract-pages') {
          setSelectedPages(allPageNums);
          setRangeInput(item.pageCount > 1 ? `1-${item.pageCount}` : '1');
        }
        if (toolId === 'delete-pages') {
          setSelectedPages([]); // pages marked for deletion
        }
        if (toolId === 'organize' || toolId === 'rotate') {
          const stamp = Date.now();
          orgPagesHistory.reset(
            allPageNums.map((pageNumber, idx) => ({
              id: `org_${idx}_${stamp}`,
              sourceIndex: idx,
              pageNumber,
              thumbnail: '',
              rotationDelta: 0,
            }))
          );
        }

        // Render first visible page slice thumbnails right away
        const firstSliceEnd = Math.min(item.pageCount, THUMB_PAGE_SIZE);
        const t = await renderPdfThumbnailRange(item.blob, 1, firstSliceEnd, 200);
        if (seq !== loadSeqRef.current) return;
        const map: Record<number, string> = {};
        for (const itemThumb of t) {
          map[itemThumb.pageNumber] = itemThumb.dataUrl;
        }
        setThumbMap(map);
      } else if (toolId === 'sign') {
        setSignPageNum(1);
        sigPlacementsHistory.reset([]);
        setSelectedPlacementId(null);
        const rendered = await renderPdfPage(item.blob, 1, 1.4);
        if (seq !== loadSeqRef.current) return;
        setSignPagePreview(rendered.dataUrl);
      } else if (toolId === 'ocr') {
        setOcrPdfPage(1);
        setOcrScope('single');
        const rendered = await renderPdfPage(item.blob, 1, 1.8);
        if (seq !== loadSeqRef.current) return;
        setOcrSourceUrl(rendered.dataUrl);
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoadingInput(false);
      }
    }
  };

  // Lazily render thumbnails for any page slice > 48 when paginating large PDFs
  useEffect(() => {
    if (
      !singlePdf ||
      !(
        toolId === 'split' ||
        toolId === 'extract-pages' ||
        toolId === 'delete-pages' ||
        toolId === 'rotate' ||
        toolId === 'organize'
      )
    ) {
      return;
    }

    const sliceStart = thumbPageIndex * THUMB_PAGE_SIZE + 1;
    const sliceEnd = Math.min(singlePdf.pageCount, sliceStart + THUMB_PAGE_SIZE - 1);
    if (sliceStart > singlePdf.pageCount) return;

    // Collect needed source page numbers for the visible slice (handles reordered orgPages too)
    let neededPages: number[] = [];
    if (toolId === 'organize' || toolId === 'rotate') {
      const visibleItems = orgPages.slice(thumbPageIndex * THUMB_PAGE_SIZE, (thumbPageIndex + 1) * THUMB_PAGE_SIZE);
      neededPages = visibleItems.map((p) => p.pageNumber);
    } else {
      for (let p = sliceStart; p <= sliceEnd; p++) neededPages.push(p);
    }

    const missing = neededPages.filter((p) => !thumbMap[p]);
    if (missing.length === 0) return;

    const reqId = ++thumbReqRef.current;
    const minPage = Math.min(...missing);
    const maxPage = Math.max(...missing);
    setLoadingThumbSlice(true);
    renderPdfThumbnailRange(singlePdf.blob, minPage, maxPage, 200)
      .then((rendered) => {
        if (reqId !== thumbReqRef.current) return;
        setThumbMap((prev) => {
          const next = { ...prev };
          for (const r of rendered) next[r.pageNumber] = r.dataUrl;
          return next;
        });
      })
      .catch(() => {
        // Keep graceful placeholder if rendering fails
      })
      .finally(() => {
        if (reqId === thumbReqRef.current) {
          setLoadingThumbSlice(false);
        }
      });
  }, [singlePdf, thumbPageIndex, toolId, orgPages, thumbMap]);

  useEffect(() => {
    resetResult();
    if (!initialDoc || isDelegatedStudio) return;
    const item: PdfFileItem = {
      id: initialDoc.id,
      name: initialDoc.name,
      blob: initialDoc.blob,
      pageCount: initialDoc.pageCount,
      sizeBytes: initialDoc.sizeBytes,
    };
    pdfFilesHistory.reset([item]);
    if (toolId !== 'unlock') {
      loadSinglePdfDetails(item);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialDoc?.id, toolId]);

  const activeToolHistory =
    toolId === 'sign'
      ? sigPlacementsHistory
      : toolId === 'organize' || toolId === 'rotate'
      ? orgPagesHistory
      : toolId === 'merge'
      ? pdfFilesHistory
      : toolId === 'images-to-pdf'
      ? imageItemsHistory
      : null;

  useUndoRedoHotkeys({
    enabled:
      Boolean(activeToolHistory) &&
      !showSigPad &&
      !pendingReview &&
      !resultBlob &&
      !exportedZip &&
      exportedPdfs.length === 0,
    canUndo: Boolean(activeToolHistory?.canUndo),
    canRedo: Boolean(activeToolHistory?.canRedo),
    onUndo: () => activeToolHistory?.undo(),
    onRedo: () => activeToolHistory?.redo(),
  });

  useEffect(() => {
    if (!selectedSigId && signatures.length > 0) {
      setSelectedSigId(signatures[0].id);
    }
  }, [signatures, selectedSigId]);

  useEffect(() => {
    if (toolId !== 'sign' || !singlePdf) return;
    setSelectedPlacementId(null);
    let active = true;
    renderPdfPage(singlePdf.blob, signPageNum, 1.4).then((res) => {
      if (active) setSignPagePreview(res.dataUrl);
    });
    return () => {
      active = false;
    };
  }, [toolId, singlePdf, signPageNum]);

  useEffect(() => {
    if (toolId !== 'ocr' || !singlePdf) return;
    let active = true;
    renderPdfPage(singlePdf.blob, ocrPdfPage, 1.8).then((res) => {
      if (active) setOcrSourceUrl(res.dataUrl);
    });
    return () => {
      active = false;
    };
  }, [toolId, singlePdf, ocrPdfPage]);

  // Reset live preview page when PDF changes
  useEffect(() => {
    setLivePageNum(1);
    setLivePagePreview(null);
    setCustomExportName('');
  }, [singlePdf?.id, toolId]);

  // Real-time live page rendering for tools so users immediately review their edits inline
  useEffect(() => {
    if (!LIVE_PREVIEW_TOOL_IDS.has(toolId) || !singlePdf) {
      setLivePagePreview(null);
      return;
    }
    let active = true;
    setLivePreviewLoading(true);
    const safePage = Math.max(1, Math.min(singlePdf.pageCount, livePageNum));
    renderPdfPage(singlePdf.blob, safePage, 1.2)
      .then((res) => {
        if (active) setLivePagePreview(res.dataUrl);
      })
      .catch(() => {
        if (active) setLivePagePreview(null);
      })
      .finally(() => {
        if (active) setLivePreviewLoading(false);
      });
    return () => {
      active = false;
    };
  }, [toolId, singlePdf, livePageNum]);

  // Live preview of overlay PDF page layered on top of main PDF
  useEffect(() => {
    if (toolId !== 'overlay' || !overlayFile) {
      setOverlayPagePreview(null);
      return;
    }
    let active = true;
    const targetPage =
      overlayMode === 'repeat-first'
        ? 1
        : Math.max(1, Math.min(overlayFile.pageCount, livePageNum));
    renderPdfPage(overlayFile.blob, targetPage, 1.2)
      .then((res) => {
        if (active) setOverlayPagePreview(res.dataUrl);
      })
      .catch(() => {
        if (active) setOverlayPagePreview(null);
      });
    return () => {
      active = false;
    };
  }, [toolId, overlayFile, overlayMode, livePageNum]);

  const handleUploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    resetResult();

    if (toolId === 'images-to-pdf') {
      const validImages = files.filter(isImageFile);
      if (validImages.length === 0) {
        onNotify('Vui lòng chọn tệp hình ảnh hợp lệ (JPG, PNG, WebP...).');
        return;
      }
      setLoadingInput(true);
      try {
        const next: { id: string; name: string; dataUrl: string }[] = [];
        for (const f of validImages) {
          try {
            const url = await imageFileToNormalizedDataUrl(f, 2400);
            next.push({
              id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              name: f.name,
              dataUrl: url,
            });
          } catch {
            // Skip unreadable file and keep importing remaining images
          }
        }
        if (next.length === 0) {
          onNotify('Không đọc được ảnh đã chọn. Hãy thử chọn ảnh JPG hoặc PNG trong thư viện.');
        } else {
          setImageItems((prev) => [...prev, ...next]);
          onNotify(`Đã thêm ${next.length} hình ảnh!`);
        }
      } finally {
        setLoadingInput(false);
      }
      return;
    }

    if (toolId === 'ocr' && isImageFile(files[0])) {
      setLoadingInput(true);
      try {
        setPdfFiles([]);
        const url = await imageFileToNormalizedDataUrl(files[0], 2400);
        setOcrSourceUrl(url);
        setOcrText('');
      } catch {
        onNotify('Không đọc được ảnh đã chọn. Hãy thử chọn ảnh khác từ thư viện.');
      } finally {
        setLoadingInput(false);
      }
      return;
    }

    setLoadingInput(true);
    try {
      const added: PdfFileItem[] = [];
      for (const f of files) {
        if (!f.name.toLowerCase().endsWith('.pdf') && f.type !== 'application/pdf') continue;
        let count = 1;
        if (toolId !== 'unlock') {
          count = await getPdfPageCount(f);
        }
        added.push({
          id: `pdf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: f.name,
          blob: f,
          pageCount: count,
          sizeBytes: f.size,
        });
      }
      if (added.length === 0) {
        onNotify('Vui lòng chọn tệp định dạng PDF hợp lệ.');
        return;
      }

      if (toolId === 'merge') {
        setPdfFiles((prev) => [...prev, ...added]);
      } else {
        setPdfFiles([added[0]]);
        if (toolId !== 'unlock') {
          await loadSinglePdfDetails(added[0]);
        }
      }
    } catch {
      onNotify(
        toolId === 'unlock'
          ? 'Tệp đang khóa mật khẩu — nhập mật khẩu bên dưới để mở khóa.'
          : 'Không đọc được tệp PDF này. Nếu tệp có mật khẩu, hãy dùng công cụ Mở khóa PDF trước.'
      );
    } finally {
      setLoadingInput(false);
    }
  };

  const handlePickFromLibrary = async (doc: SavedDocument) => {
    setShowLibPicker(false);
    if (isDelegatedStudio) {
      setPickedDocEvent({ doc, slot: libPickSlot === 'b' ? 'b' : 'a', seq: Date.now() });
      return;
    }
    resetResult();
    const item: PdfFileItem = {
      id: `${doc.id}_${Date.now()}`,
      name: doc.name,
      blob: doc.blob,
      pageCount: doc.pageCount,
      sizeBytes: doc.sizeBytes,
    };
    if (libPickSlot === 'overlay') {
      setOverlayFile(item);
      return;
    }
    if (toolId === 'merge') {
      setPdfFiles((prev) => [...prev, item]);
    } else {
      setPdfFiles([item]);
      await loadSinglePdfDetails(item);
    }
  };

  const normalizePdfFilename = (raw: string, fallback: string): string => {
    const clean = (raw.trim() || fallback).replace(/[\\/:*?"<>|]+/g, '-');
    return clean.toLowerCase().endsWith('.pdf') ? clean : `${clean}.pdf`;
  };

  const buildSavedDocFromBlob = async (
    blob: Blob,
    filename: string,
    skipThumb = false
  ): Promise<SavedDocument> => {
    let pageCount = 1;
    let firstThumb = '';
    try {
      pageCount = await getPdfPageCount(blob);
      if (!skipThumb) {
        const rendered = await renderPdfPage(blob, 1, 0.55);
        firstThumb = rendered.dataUrl;
      }
    } catch {
      // Password-protected or unreadable thumbnails still produce a valid SavedDocument
    }
    const doc: SavedDocument = {
      id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: filename,
      category: 'Đã xử lý',
      pageCount,
      sizeBytes: blob.size,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      thumbnailDataUrl: firstThumb,
      blob,
    };
    if (preferences.autoSaveToLibrary) {
      await onSaveDocument(doc);
    }
    return doc;
  };

  const finalizePdfOutput = async (
    blob: Blob,
    filename: string,
    extraNote?: string,
    skipThumb = false,
    _previewPassword?: string
  ) => {
    const finalName = normalizePdfFilename(customExportName || filename, filename);
    const savedDoc = await buildSavedDocFromBlob(blob, finalName, skipThumb);
    setLastSavedDoc(savedDoc);
    setResultBlob(blob);
    setResultName(finalName);
    setResultMeta(extraNote || `${savedDoc.pageCount} trang · ${formatBytes(blob.size)}`);
    downloadBlob(blob, finalName);
    onNotify(`Đã xuất PDF: ${finalName}`);
  };

  const handleConfirmReviewedPdf = async (
    finalFilename: string,
    pageCount: number,
    firstThumb: string,
    editedBlob?: Blob
  ) => {
    if (!pendingReview) return;
    const { blob, extraNote } = pendingReview;
    const finalBlob = editedBlob || blob;

    const savedDoc: SavedDocument = {
      id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: finalFilename,
      category: 'Đã xử lý',
      pageCount,
      sizeBytes: finalBlob.size,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      thumbnailDataUrl: firstThumb,
      blob: finalBlob,
    };

    setLastSavedDoc(savedDoc);
    setResultBlob(finalBlob);
    setResultName(finalFilename);
    setResultMeta(
      editedBlob
        ? `${pageCount} trang · ${formatBytes(finalBlob.size)} · Đã chỉnh sửa`
        : extraNote || `${pageCount} trang · ${formatBytes(finalBlob.size)}`
    );

    if (preferences.autoSaveToLibrary) {
      await onSaveDocument(savedDoc);
    }

    downloadBlob(finalBlob, finalFilename);
    setPendingReview(null);
    onNotify(`Đã xuất PDF: ${finalFilename}`);
  };

  const handleSelectNextToolFromReview = async (
    nextToolId: ToolId,
    finalFilename: string,
    pageCount: number,
    firstThumb: string,
    editedBlob?: Blob
  ) => {
    if (!pendingReview || !onOpenToolWithDoc) return;
    const finalBlob = editedBlob || pendingReview.blob;
    const savedDoc: SavedDocument = {
      id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: finalFilename,
      category: 'Đã xử lý',
      pageCount,
      sizeBytes: finalBlob.size,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      thumbnailDataUrl: firstThumb,
      blob: finalBlob,
    };
    if (preferences.autoSaveToLibrary) {
      await onSaveDocument(savedDoc);
    }
    setPendingReview(null);
    onOpenToolWithDoc(nextToolId, savedDoc);
    const nextMeta = PDF24_TOOLS.find((t) => t.id === nextToolId);
    onNotify(`Đã chuyển tài liệu sang ${nextMeta?.title ?? 'công cụ tiếp theo'}!`);
  };

  const buildCurrentToolPdf = async (): Promise<{
    blob: Blob;
    filename: string;
    extraNote?: string;
    skipThumb?: boolean;
    previewPassword?: string;
  } | null> => {
    if (toolId === 'merge') {
      if (pdfFiles.length < 2) {
        onNotify('Cần ít nhất 2 tệp PDF để ghép.');
        return null;
      }
      const merged = await mergePdfs(
        pdfFiles.map((f) => f.blob),
        'Tai-lieu-ghep-PandaPDF',
        (p) => setProgress(p)
      );
      return { blob: merged, filename: `Ghep-PDF-${Date.now().toString().slice(-4)}.pdf` };
    }

    if ((toolId === 'split' || toolId === 'extract-pages') && singlePdf) {
      const indices = rangeInput.trim()
        ? parsePageRangeExpression(rangeInput, singlePdf.pageCount)
        : selectedPages.map((p) => p - 1);
      const out = await splitPdf(singlePdf.blob, indices, (p) => setProgress(p));
      return {
        blob: out,
        filename: `${singlePdf.name.replace(/\.pdf$/i, '')}-${toolId === 'split' ? 'tach' : 'xuat-trang'}.pdf`,
      };
    }

    if (toolId === 'delete-pages' && singlePdf) {
      const keepIndices: number[] = [];
      for (let p = 1; p <= singlePdf.pageCount; p++) {
        if (!selectedPages.includes(p)) keepIndices.push(p - 1);
      }
      if (keepIndices.length === 0) {
        onNotify('Không thể xóa toàn bộ trang — cần giữ lại ít nhất 1 trang.');
        return null;
      }
      const out = await splitPdf(singlePdf.blob, keepIndices, (p) => setProgress(p));
      return {
        blob: out,
        filename: `${singlePdf.name.replace(/\.pdf$/i, '')}-da-xoa-trang.pdf`,
        extraNote: `Đã xóa ${selectedPages.length} trang · Còn ${keepIndices.length} trang`,
      };
    }

    if ((toolId === 'compress' || toolId === 'optimize-web') && singlePdf) {
      if (compressMode === 'target') {
        const clampedMb = Math.max(0.2, Math.min(50, Number(targetSizeMb) || 1));
        const res = await compressPdfToTargetSize(
          singlePdf.blob,
          {
            targetBytes: Math.round(clampedMb * 1024 * 1024),
            allowGrayscaleFallback: targetAllowGray,
            preferGrayscale: toolId === 'optimize-web' && webGrayscale,
          },
          (p) => setProgress(p)
        );
        const savedPct = Math.max(
          0,
          Math.round((1 - res.outputBytes / Math.max(1, res.originalBytes)) * 100)
        );
        const extraNote = `${formatBytes(res.originalBytes)} → ${formatBytes(res.outputBytes)} (Giảm ${savedPct}% · ${
          res.usedMode === 'target-raster'
            ? `${res.achievedDpi} DPI · Q${Math.round(res.achievedQuality * 100)}%${res.usedGrayscale ? ' · Thang xám' : ''}`
            : 'Giữ nguyên chữ'
        }${res.metTarget ? ` · Đạt chuẩn < ${clampedMb} MB` : ' · Mức nhẹ nhất'})`;
        return {
          blob: res.blob,
          filename: `${singlePdf.name.replace(/\.pdf$/i, '')}-duoi-${String(clampedMb).replace('.', '_')}mb.pdf`,
          extraNote,
        };
      }

      const res = await compressPdfSmart(
        singlePdf.blob,
        {
          mode: compressMode,
          dpi: compressDpi,
          quality: compressQuality,
          grayscale: toolId === 'optimize-web' ? webGrayscale : false,
        },
        (p) => setProgress(p)
      );
      const savedPct = Math.max(
        0,
        Math.round((1 - res.outputBytes / Math.max(1, res.originalBytes)) * 100)
      );
      const extraNote =
        res.usedMode === 'original'
          ? `${formatBytes(res.originalBytes)} · Tệp gốc đã rất gọn (giữ nguyên để không làm tăng dung lượng)`
          : `${formatBytes(res.originalBytes)} → ${formatBytes(res.outputBytes)} (Giảm ${savedPct}%${
              res.usedMode === 'lossless' ? ' · Giữ nguyên chữ copy được' : ''
            })`;
      return {
        blob: res.blob,
        filename: `${singlePdf.name.replace(/\.pdf$/i, '')}-${toolId === 'optimize-web' ? 'web' : 'nen'}.pdf`,
        extraNote,
      };
    }

    if (toolId === 'images-to-pdf') {
      if (imageItems.length === 0) return null;
      const out = await imagesToPdf(
        imageItems.map((i) => i.dataUrl),
        {
          pageSize: imgPageSize,
          orientation: imgOrientation,
          margin: imgMargin,
          quality: imgQuality,
          dpi: imgDpi,
          title: 'Anh-sang-PDF',
        },
        (p) => setProgress(p)
      );
      return { blob: out, filename: `Anh-sang-PDF-${Date.now().toString().slice(-4)}.pdf` };
    }

    if ((toolId === 'organize' || toolId === 'rotate') && singlePdf) {
      if (orgPages.length === 0) {
        onNotify('Tài liệu đang tải danh sách trang, vui lòng thử lại sau giây lát.');
        return null;
      }
      const out = await organizePdf(
        singlePdf.blob,
        orgPages.map((p) => ({ sourceIndex: p.sourceIndex, rotationDelta: p.rotationDelta })),
        (p) => setProgress(p)
      );
      return {
        blob: out,
        filename: `${singlePdf.name.replace(/\.pdf$/i, '')}-${toolId === 'rotate' ? 'da-xoay' : 'sap-xep'}.pdf`,
      };
    }

    if (toolId === 'sign' && singlePdf) {
      if (sigPlacements.length === 0) {
        onNotify('Hãy bấm "Thêm chữ ký vào trang" để chèn ít nhất 1 chữ ký trước nhé!');
        return null;
      }
      const out = await signPdf(singlePdf.blob, sigPlacements, (p) => setProgress(p));
      return { blob: out, filename: `${singlePdf.name.replace(/\.pdf$/i, '')}-da-ky.pdf` };
    }

    if (toolId === 'watermark' && singlePdf) {
      const out = await watermarkPdf(
        singlePdf.blob,
        {
          text: wmText,
          color: wmColor,
          opacity: wmOpacity,
          fontSize: wmFontSize,
          angleDeg: wmAngle,
          tiled: wmTiled,
        },
        (p) => setProgress(p)
      );
      return { blob: out, filename: `${singlePdf.name.replace(/\.pdf$/i, '')}-watermark.pdf` };
    }

    if (toolId === 'page-numbers' && singlePdf) {
      const out = await addPageNumbersPdf(
        singlePdf.blob,
        {
          format: pnFormat,
          position: pnPosition,
          fontSize: pnFontSize,
          startFrom: pnStart,
        },
        (p) => setProgress(p)
      );
      return { blob: out, filename: `${singlePdf.name.replace(/\.pdf$/i, '')}-so-trang.pdf` };
    }

    if (toolId === 'protect' && singlePdf) {
      if (!password.trim()) {
        onNotify('Vui lòng nhập mật khẩu bảo vệ tệp PDF.');
        return null;
      }
      if (password !== confirmPassword) {
        onNotify('Mật khẩu nhập lại không khớp.');
        return null;
      }
      const out = await protectPdfWithPassword(
        singlePdf.blob,
        {
          userPassword: password,
          allowPrint,
          allowCopy,
          title: singlePdf.name.replace(/\.pdf$/i, ''),
        },
        (p) => setProgress(p)
      );
      return {
        blob: out,
        filename: `${singlePdf.name.replace(/\.pdf$/i, '')}-da-khoa.pdf`,
        extraNote: `Đã mã hóa bằng mật khẩu · ${formatBytes(out.size)}`,
        skipThumb: true,
        previewPassword: password,
      };
    }

    if (toolId === 'unlock' && singlePdf) {
      if (!password.trim()) {
        onNotify('Vui lòng nhập mật khẩu hiện tại của tệp PDF.');
        return null;
      }
      const out = await unlockPdfWithPassword(singlePdf.blob, password, (p) => setProgress(p));
      return {
        blob: out,
        filename: `${singlePdf.name.replace(/\.pdf$/i, '')}-mo-khoa.pdf`,
        extraNote: `Đã gỡ khóa mật khẩu · ${formatBytes(out.size)}`,
      };
    }

    if (toolId === 'overlay' && singlePdf) {
      if (!overlayFile) {
        onNotify('Vui lòng chọn thêm tệp PDF lớp phủ (tiêu đề thư / mẫu nền).');
        return null;
      }
      const out = await overlayPdfs(
        singlePdf.blob,
        overlayFile.blob,
        {
          mode: overlayMode,
          opacity: overlayOpacity,
        },
        (p) => setProgress(p)
      );
      return {
        blob: out,
        filename: `${singlePdf.name.replace(/\.pdf$/i, '')}-lop-phu.pdf`,
        extraNote: `Đã chồng lớp phủ từ ${overlayFile.name}`,
      };
    }

    return null;
  };

  const getActiveSplitGroups = (): SplitPageGroup[] => {
    if (!singlePdf) return [];
    if (splitMode === 'every-n') {
      return buildFixedChunkGroups(singlePdf.pageCount, splitChunkSize);
    }
    if (splitMode === 'every-page') {
      return Array.from({ length: singlePdf.pageCount }, (_, i) => ({
        label: String(i + 1),
        indices: [i],
      }));
    }
    if (rangeInput.trim()) {
      return parseSplitRangeGroups(rangeInput, singlePdf.pageCount);
    }
    return buildCutPointGroups(singlePdf.pageCount, splitCutPoints);
  };

  const handleSaveAllSplitPdfsToLibrary = async () => {
    if (exportedPdfs.length === 0 || savingAllSplitPdfs) return;
    setSavingAllSplitPdfs(true);
    try {
      for (const fileItem of exportedPdfs) {
        let firstThumb = '';
        try {
          const rendered = await renderPdfPage(fileItem.blob, 1, 0.5);
          firstThumb = rendered.dataUrl;
        } catch {
          // Ignore thumbnail error
        }
        const doc: SavedDocument = {
          id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: fileItem.filename,
          category: 'Đã xử lý',
          pageCount: fileItem.pageCount,
          sizeBytes: fileItem.sizeBytes,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          thumbnailDataUrl: firstThumb,
          blob: fileItem.blob,
        };
        await onSaveDocument(doc);
      }
      onNotify(`Đã lưu toàn bộ ${exportedPdfs.length} tệp PDF vào Thư viện!`);
    } catch {
      onNotify('Không thể lưu một số tệp vào Thư viện. Vui lòng thử lại.');
    } finally {
      setSavingAllSplitPdfs(false);
    }
  };

  const handleStudioChainNextTool = (blob: Blob, filename: string, extraNote?: string) => {
    setPendingStudioChain({ blob, filename, extraNote });
    setShowNextToolMatrix(true);
  };

  const handleChainToNextTool = async (nextToolId: ToolId) => {
    if (!onOpenToolWithDoc || processing || loadingInput) return;
    const nextMeta = PDF24_TOOLS.find((t) => t.id === nextToolId);

    // 1. Delegated studio already compiled & applied all edits into pendingStudioChain
    if (pendingStudioChain) {
      setProcessing(true);
      setChainingToolId(nextToolId);
      try {
        const finalName = normalizePdfFilename(
          customExportName || pendingStudioChain.filename,
          pendingStudioChain.filename
        );
        const savedDoc = await buildSavedDocFromBlob(pendingStudioChain.blob, finalName);
        setPendingStudioChain(null);
        setShowNextToolMatrix(false);
        onOpenToolWithDoc(nextToolId, savedDoc);
        onNotify(`Đã áp dụng & chuyển sang ${nextMeta?.title ?? 'công cụ tiếp theo'}!`);
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Không thể chuyển sang công cụ tiếp theo.';
        onNotify(msg);
      } finally {
        setProcessing(false);
        setChainingToolId(null);
      }
      return;
    }

    // 2. Result PDF is already finalized (on Step 3 completion card)
    if (resultBlob) {
      const docToPass =
        lastSavedDoc || (await buildSavedDocFromBlob(resultBlob, resultName || 'tai-lieu.pdf'));
      setShowNextToolMatrix(false);
      onOpenToolWithDoc(nextToolId, docToPass);
      onNotify(`Đã chuyển tài liệu sang ${nextMeta?.title ?? 'công cụ tiếp theo'}!`);
      return;
    }

    // 3. Active Step 2 workspace: ALWAYS commit/build current tool changes first
    setProcessing(true);
    setChainingToolId(nextToolId);
    setProgress(12);
    try {
      const built = await buildCurrentToolPdf();
      if (!built) {
        setShowNextToolMatrix(false);
        return;
      }
      const finalName = normalizePdfFilename(customExportName || built.filename, built.filename);
      const savedDoc = await buildSavedDocFromBlob(built.blob, finalName, built.skipThumb);
      setShowNextToolMatrix(false);
      onOpenToolWithDoc(nextToolId, savedDoc);
      onNotify(`Đã áp dụng & chuyển sang ${nextMeta?.title ?? 'công cụ tiếp theo'}!`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Không thể chuyển sang công cụ tiếp theo.';
      onNotify(msg);
    } finally {
      setProcessing(false);
      setChainingToolId(null);
      setProgress(0);
    }
  };

  const handleExecuteTool = async () => {
    setProcessing(true);
    setProgress(10);
    try {
      if (toolId === 'split' && singlePdf) {
        const groups = getActiveSplitGroups();
        if (groups.length === 0) {
          onNotify('Vui lòng nhập ít nhất 1 khoảng trang hợp lệ (ví dụ: 1-3, 4-6).');
          return;
        }
        if (groups.length === 1) {
          const out = await splitPdf(singlePdf.blob, groups[0].indices, (p) => setProgress(p));
          await finalizePdfOutput(
            out,
            `${singlePdf.name.replace(/\.pdf$/i, '')}-tr${groups[0].label}.pdf`,
            `${groups[0].indices.length} trang (Trang ${groups[0].label}) · ${formatBytes(out.size)}`
          );
        } else {
          const basePrefix = customExportName.trim() || singlePdf.name.replace(/\.pdf$/i, '');
          const { files, zipBlob } = await splitPdfIntoMultipleFiles(
            singlePdf.blob,
            basePrefix,
            groups,
            (p) => setProgress(p)
          );
          setExportedPdfs(files);
          setExportedZip(zipBlob);
          setResultName(`${basePrefix.replace(/\.pdf$/i, '')}-tach-${files.length}-tep.zip`);
          setResultMeta(`${files.length} tệp PDF riêng lẻ · Gói ZIP ${formatBytes(zipBlob.size)}`);
          onNotify(`Đã tách thành ${files.length} tệp PDF riêng lẻ! Bạn có thể tải từng tệp hoặc tải trọn bộ ZIP.`);
        }
      } else if (toolId === 'extract-pages' && extractAsSeparateZip && singlePdf) {
        const indices = rangeInput.trim()
          ? parsePageRangeExpression(rangeInput, singlePdf.pageCount)
          : selectedPages.map((p) => p - 1);
        if (indices.length === 0) {
          onNotify('Vui lòng chọn ít nhất 1 trang để xuất.');
          return;
        }
        const groups: SplitPageGroup[] = indices.map((idx) => ({
          label: String(idx + 1),
          indices: [idx],
        }));
        const basePrefix = customExportName.trim() || singlePdf.name.replace(/\.pdf$/i, '');
        const { files, zipBlob } = await splitPdfIntoMultipleFiles(
          singlePdf.blob,
          basePrefix,
          groups,
          (p) => setProgress(p)
        );
        setExportedPdfs(files);
        setExportedZip(zipBlob);
        setResultName(`${basePrefix.replace(/\.pdf$/i, '')}-cac-trang.zip`);
        setResultMeta(`${files.length} tệp PDF riêng lẻ · Gói ZIP ${formatBytes(zipBlob.size)}`);
        onNotify(`Đã tách ${files.length} trang thành các tệp PDF riêng lẻ!`);
      } else if (toolId === 'pdf-to-images' && singlePdf) {
        const { images, zipBlob } = await pdfToImages(
          singlePdf.blob,
          { format: imgOutFormat, dpi: imgOutDpi },
          (p) => setProgress(p)
        );
        setExportedImages(images);
        setExportedZip(zipBlob);
        setResultName(`${singlePdf.name.replace(/\.pdf$/i, '')}-anh.zip`);
        setResultMeta(`${images.length} ảnh ${imgOutFormat.toUpperCase()} · ${formatBytes(zipBlob.size)}`);
        onNotify(`Đã chuyển ${images.length} trang PDF sang ảnh!`);
      } else if (toolId === 'extract-images' && singlePdf) {
        const { images, zipBlob } = await extractImagesFromPdf(singlePdf.blob, (p) => setProgress(p));
        if (images.length === 0) {
          onNotify('Không tìm thấy hình ảnh nhúng nào bên trong tệp PDF này. Nếu muốn chụp cả trang, hãy dùng PDF sang hình ảnh.');
          return;
        }
        setExportedImages(
          images.map((im, i) => ({
            pageNumber: im.pageNumber,
            dataUrl: im.dataUrl,
            blob: im.blob,
            label: `Hình ${i + 1} · Tr ${im.pageNumber} (${im.width}×${im.height})`,
          }))
        );
        setExportedZip(zipBlob);
        setResultName(`${singlePdf.name.replace(/\.pdf$/i, '')}-hinh-nhung.zip`);
        setResultMeta(`Tìm thấy ${images.length} hình ảnh nhúng`);
        onNotify(`Đã trích xuất ${images.length} hình ảnh từ PDF!`);
      } else if (toolId === 'ocr' && ocrSourceUrl) {
        setOcrStatus('Đang tải bộ nhận diện ngôn ngữ...');
        let worker: Awaited<ReturnType<typeof createWorker>> | null = null;
        try {
          worker = await createWorker(ocrLang, 1, {
            logger: (m) => {
              if (ocrScope === 'single' && typeof m.progress === 'number') {
                setProgress(Math.round(m.progress * 100));
              }
              if (ocrScope === 'single' && m.status === 'recognizing text') {
                setOcrStatus('Gấu trúc đang đọc văn bản...');
              }
            },
          });

          if (singlePdf && ocrScope === 'all' && singlePdf.pageCount > 1) {
            const pageChunks: string[] = [];
            for (let p = 1; p <= singlePdf.pageCount; p++) {
              setOcrStatus(`Gấu trúc đang đọc trang ${p}/${singlePdf.pageCount}...`);
              setProgress(Math.round(((p - 1) / singlePdf.pageCount) * 100));
              const rendered = await renderPdfPage(singlePdf.blob, p, 1.8);
              const {
                data: { text },
              } = await worker.recognize(rendered.dataUrl);
              pageChunks.push(`--- Trang ${p} ---\n${text.trim() || '(Không phát hiện chữ trên trang này)'}`);
              setProgress(Math.round((p / singlePdf.pageCount) * 100));
            }
            setOcrText(pageChunks.join('\n\n'));
            onNotify(`Đã nhận diện OCR toàn bộ ${singlePdf.pageCount} trang PDF!`);
          } else {
            const {
              data: { text },
            } = await worker.recognize(ocrSourceUrl);
            setOcrText(text.trim());
            onNotify('Đã trích xuất văn bản hoàn tất!');
          }
        } catch (ocrErr) {
          if (typeof navigator !== 'undefined' && !navigator.onLine) {
            throw new Error(
              'Thiết bị đang ngoại tuyến. OCR cần kết nối mạng ở lần chạy đầu tiên để tải gói ngôn ngữ.'
            );
          }
          throw ocrErr;
        } finally {
          setOcrStatus('');
          if (worker) {
            await worker.terminate().catch(() => {});
          }
        }
      } else {
        const built = await buildCurrentToolPdf();
        if (built) {
          await finalizePdfOutput(
            built.blob,
            built.filename,
            built.extraNote,
            built.skipThumb,
            built.previewPassword
          );
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Xử lý thất bại. Vui lòng thử lại.';
      onNotify(msg);
    } finally {
      setProcessing(false);
      setProgress(0);
    }
  };

  const selectedPlacement =
    sigPlacements.find((p) => p.id === selectedPlacementId && p.pageNumber === signPageNum) ?? null;

  const handleInsertSignatureToPage = (explicitSig?: SavedSignature) => {
    const activeSig =
      explicitSig ??
      signatures.find((s) => s.id === selectedSigId) ??
      signatures[0];
    if (!activeSig) {
      setSigPadTab('draw');
      setShowSigPad(true);
      onNotify('Hãy vẽ tay hoặc nạp ảnh chữ ký trước khi chèn vào trang.');
      return;
    }

    const countOnPage = sigPlacements.filter((p) => p.pageNumber === signPageNum).length;
    const widthNorm = Math.max(0.08, Math.min(0.7, sigWidthNorm));
    const offset = (countOnPage % 5) * 0.04;
    const xNorm = Math.max(0.04, Math.min(1 - widthNorm - 0.04, 0.36 + offset));
    const yNorm = Math.max(0.06, Math.min(0.82, 0.44 + offset));
    const newId = `sigp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;

    setSigPlacements((prev) => [
      ...prev,
      {
        id: newId,
        pageNumber: signPageNum,
        signatureDataUrl: activeSig.dataUrl,
        xNorm,
        yNorm,
        widthNorm,
      },
    ]);
    setSelectedPlacementId(newId);
  };

  const handleDuplicateSelectedPlacement = () => {
    if (!selectedPlacement) return;
    const newId = `sigp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const xNorm = Math.min(Math.max(0, 1 - selectedPlacement.widthNorm), selectedPlacement.xNorm + 0.04);
    const yNorm = Math.min(0.88, selectedPlacement.yNorm + 0.04);
    setSigPlacements((prev) => [
      ...prev,
      {
        ...selectedPlacement,
        id: newId,
        xNorm,
        yNorm,
      },
    ]);
    setSelectedPlacementId(newId);
  };

  const handleDeletePlacement = (id: string) => {
    setSigPlacements((prev) => prev.filter((item) => item.id !== id));
    if (selectedPlacementId === id) {
      setSelectedPlacementId(null);
    }
  };

  const handlePlacementPointerDown = (
    e: React.PointerEvent<HTMLElement>,
    placement: PlacedSignature,
    type: 'move' | 'resize-br' | 'resize-bl'
  ) => {
    e.stopPropagation();
    if (!signStageRef.current) return;
    const rect = signStageRef.current.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    setSelectedPlacementId(placement.id);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unsupported
    }

    sigGestureRef.current = {
      type,
      id: placement.id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      origXNorm: placement.xNorm,
      origYNorm: placement.yNorm,
      origWidthNorm: placement.widthNorm,
      stageWidth: rect.width,
      stageHeight: rect.height,
      hasPushedSnapshot: false,
    };
  };

  const handlePlacementPointerMove = (e: React.PointerEvent<HTMLElement>) => {
    const g = sigGestureRef.current;
    if (!g) return;
    e.stopPropagation();

    const dxPx = e.clientX - g.startClientX;
    const dyPx = e.clientY - g.startClientY;
    if (!g.hasPushedSnapshot) {
      if (Math.hypot(dxPx, dyPx) < 2) return;
      sigPlacementsHistory.pushSnapshot();
      g.hasPushedSnapshot = true;
    }

    const dxNorm = dxPx / g.stageWidth;
    const dyNorm = dyPx / g.stageHeight;

    sigPlacementsHistory.replacePresent((prev) =>
      prev.map((item) => {
        if (item.id !== g.id) return item;
        if (g.type === 'move') {
          const nextX = Math.max(0, Math.min(Math.max(0, 1 - item.widthNorm), g.origXNorm + dxNorm));
          const nextY = Math.max(0, Math.min(0.94, g.origYNorm + dyNorm));
          return { ...item, xNorm: nextX, yNorm: nextY };
        }
        if (g.type === 'resize-br') {
          const maxWidth = Math.min(0.75, 1 - g.origXNorm);
          const nextWidth = Math.max(0.06, Math.min(maxWidth, g.origWidthNorm + dxNorm));
          return { ...item, widthNorm: nextWidth };
        }
        // resize-bl: anchor right edge while moving left edge
        const rightEdge = g.origXNorm + g.origWidthNorm;
        const maxWidth = Math.min(0.75, rightEdge);
        const nextWidth = Math.max(0.06, Math.min(maxWidth, g.origWidthNorm - dxNorm));
        const nextX = Math.max(0, rightEdge - nextWidth);
        return { ...item, xNorm: nextX, widthNorm: nextWidth };
      })
    );
  };

  const handlePlacementPointerEnd = (e: React.PointerEvent<HTMLElement>) => {
    if (!sigGestureRef.current) return;
    e.stopPropagation();
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore release errors
    }
    sigGestureRef.current = null;
  };

  const acceptTypes =
    toolId === 'images-to-pdf'
      ? 'image/*'
      : toolId === 'ocr'
      ? 'image/*,application/pdf'
      : 'application/pdf';

  const needsFileUpload =
    !isDelegatedStudio &&
    ((toolId === 'images-to-pdf' && imageItems.length === 0) ||
      (toolId === 'ocr' && !ocrSourceUrl) ||
      (toolId !== 'images-to-pdf' && toolId !== 'ocr' && pdfFiles.length === 0));

  const activeSplitGroups = toolId === 'split' && singlePdf ? getActiveSplitGroups() : [];
  const hasResult = Boolean(resultBlob || exportedZip || exportedPdfs.length > 0);
  const hasLoadedInput = isFileDelegatedStudio ? studioHasFile : !needsFileUpload;

  const canChainNextPdf =
    Boolean(onOpenToolWithDoc) &&
    toolId !== 'pdf-to-images' &&
    toolId !== 'extract-images' &&
    toolId !== 'ocr' &&
    !(toolId === 'split' && activeSplitGroups.length > 1) &&
    !(toolId === 'extract-pages' && extractAsSeparateZip);

  const openNextToolMatrix = () => {
    if (loadingInput || processing) return;
    setPendingStudioChain(null);
    setShowNextToolMatrix(true);
  };

  const renderPageSliceControls = (totalCount: number) => {
    const totalSlices = Math.ceil(totalCount / THUMB_PAGE_SIZE);
    if (totalSlices <= 1) return null;
    const safeIdx = Math.min(thumbPageIndex, totalSlices - 1);
    const startNum = safeIdx * THUMB_PAGE_SIZE + 1;
    const endNum = Math.min(totalCount, (safeIdx + 1) * THUMB_PAGE_SIZE);
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0] px-3.5 py-2.5 text-xs">
        <div className="flex items-center gap-2 text-[#56655C] font-medium">
          <span>
            Đang hiển thị trang <strong className="text-[#1C2420] font-mono">{startNum}–{endNum}</strong> /{' '}
            <strong className="text-[#1C2420] font-mono">{totalCount}</strong> (tất cả {totalCount} trang đều được giữ nguyên khi xuất)
          </span>
          {loadingThumbSlice && (
            <span className="inline-flex items-center gap-1 text-[#2F855A] font-semibold">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              Đang tải ảnh trang...
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={safeIdx <= 0}
            onClick={() => setThumbPageIndex((i) => Math.max(0, i - 1))}
            className="min-h-[34px] px-2.5 rounded-lg bg-white border border-[#DCE5D9] text-[#1C2420] font-semibold disabled:opacity-40 inline-flex items-center gap-1"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span>Nhóm trước</span>
          </button>
          <span className="px-2 font-mono font-bold text-[#1C2420]">
            {safeIdx + 1}/{totalSlices}
          </span>
          <button
            type="button"
            disabled={safeIdx >= totalSlices - 1}
            onClick={() => setThumbPageIndex((i) => Math.min(totalSlices - 1, i + 1))}
            className="min-h-[34px] px-2.5 rounded-lg bg-white border border-[#DCE5D9] text-[#1C2420] font-semibold disabled:opacity-40 inline-flex items-center gap-1"
          >
            <span>Nhóm sau</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  };

  const renderLivePageFrame = (opts?: {
    title?: string;
    grayscale?: boolean;
    badge?: string;
    overlayNode?: React.ReactNode;
  }) => {
    if (!singlePdf) return null;
    return (
      <div className="bg-white border border-[#E2EAE0] rounded-3xl p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="text-xs font-extrabold text-[#246A47]">
            {opts?.title || 'Xem trực tiếp kết quả'}
          </span>
          {singlePdf.pageCount > 1 && (
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={livePageNum <= 1}
                onClick={() => setLivePageNum((p) => Math.max(1, p - 1))}
                aria-label="Trang trước"
                className="min-h-[32px] min-w-[32px] rounded-lg bg-[#EEF3EC] hover:bg-[#E2EAE0] disabled:opacity-35 flex items-center justify-center"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <span className="text-[11px] font-mono tabular-nums px-1.5 text-[#1C2420] font-semibold">
                {livePageNum}/{singlePdf.pageCount}
              </span>
              <button
                type="button"
                disabled={livePageNum >= singlePdf.pageCount}
                onClick={() => setLivePageNum((p) => Math.min(singlePdf.pageCount, p + 1))}
                aria-label="Trang sau"
                className="min-h-[32px] min-w-[32px] rounded-lg bg-[#EEF3EC] hover:bg-[#E2EAE0] disabled:opacity-35 flex items-center justify-center"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>

        <div className="rounded-2xl bg-[#F2F5F0] border border-[#E2EAE0] p-2.5 sm:p-3 flex items-center justify-center min-h-[260px]">
          {livePreviewLoading && !livePagePreview ? (
            <div className="flex flex-col items-center gap-2 text-xs text-[#56655C]">
              <Loader2 className="w-5 h-5 animate-spin text-[#2F855A]" />
              <span>Đang hiển thị xem trước...</span>
            </div>
          ) : livePagePreview ? (
            <div className="relative w-fit max-w-full rounded-lg overflow-hidden bg-white border border-[#DCE5D9] shadow-sm">
              <img
                src={livePagePreview}
                alt={`Xem trước trang ${livePageNum}`}
                className={`max-h-[420px] w-auto block select-none ${
                  opts?.grayscale ? 'grayscale' : ''
                }`}
              />
              {opts?.overlayNode}
              {opts?.badge && (
                <span className="pointer-events-none absolute top-2.5 right-2.5 px-2 py-0.5 rounded-lg bg-[#1C2420]/85 text-white text-[10px] font-mono font-bold shadow-xs">
                  {opts.badge}
                </span>
              )}
            </div>
          ) : (
            <span className="text-xs text-[#56655C]">
              Trang {livePageNum} / {singlePdf.pageCount}
            </span>
          )}
        </div>
      </div>
    );
  };

  const toolSteps: StepItem[] = isBuilderTool
    ? [
        { id: 1, label: 'Soạn & Xem trực tiếp', shortLabel: '1. Soạn thảo' },
        {
          id: 2,
          label: 'Công cụ tiếp theo',
          shortLabel: '2. Tiếp theo',
          disabled: !pendingReview && !hasResult,
        },
      ]
    : isCompareTool
    ? [
        { id: 1, label: 'Chọn 2 tệp PDF', shortLabel: '1. Chọn 2 tệp' },
        {
          id: 2,
          label: 'Đối chiếu trực tiếp',
          shortLabel: '2. Đối chiếu',
          disabled: !studioHasFile,
        },
      ]
    : isOcrTool
    ? [
        { id: 1, label: 'Chọn ảnh / PDF', shortLabel: '1. Tệp' },
        { id: 2, label: 'Nhận diện chữ', shortLabel: '2. Quét chữ', disabled: needsFileUpload },
        { id: 3, label: 'Kết quả văn bản', shortLabel: '3. Kết quả', disabled: !ocrText },
      ]
    : [
        {
          id: 1,
          label: toolId === 'images-to-pdf' ? 'Chọn ảnh' : 'Chọn tệp PDF',
          shortLabel: toolId === 'images-to-pdf' ? '1. Ảnh' : '1. Tệp',
        },
        {
          id: 2,
          label: 'Chỉnh sửa & Xem trực tiếp',
          shortLabel: '2. Chỉnh sửa',
          disabled: !hasLoadedInput,
        },
        {
          id: 3,
          label: canChainNextPdf ? 'Công cụ tiếp theo' : 'Xuất tệp',
          shortLabel: canChainNextPdf ? '3. Tiếp theo' : '3. Xuất tệp',
          disabled:
            canChainNextPdf && !isDelegatedStudio
              ? !hasLoadedInput && !hasResult
              : !pendingReview && !hasResult,
        },
      ];

  const currentToolStep = isBuilderTool
    ? pendingReview || hasResult
      ? 2
      : 1
    : isCompareTool
    ? studioHasFile
      ? 2
      : 1
    : isOcrTool
    ? needsFileUpload
      ? 1
      : ocrText
      ? 3
      : 2
    : pendingReview || hasResult
    ? 3
    : hasLoadedInput
    ? 2
    : 1;

  const handleGoToToolStep = (stepId: number) => {
    if (isBuilderTool) {
      if (stepId === 1) {
        resetResult();
      } else if (stepId === 2 && resultBlob && onOpenToolWithDoc) {
        openNextToolMatrix();
      }
      return;
    }

    if (isCompareTool) {
      if (stepId === 1) {
        handleResetToStep1();
      }
      return;
    }

    if (isOcrTool) {
      if (stepId === 1) {
        handleResetToStep1();
      }
      return;
    }

    if (stepId === 1) {
      handleResetToStep1();
    } else if (stepId === 2 && hasLoadedInput) {
      resetResult();
    } else if (stepId === 3) {
      if (canChainNextPdf && (resultBlob || (!isDelegatedStudio && hasLoadedInput))) {
        openNextToolMatrix();
      } else if (resultBlob && !pendingReview) {
        setPendingReview({
          blob: resultBlob,
          filename: resultName,
          extraNote: resultMeta,
          password: toolId === 'protect' ? password : undefined,
        });
      }
    }
  };

  useBackHandler(showLibPicker, () => setShowLibPicker(false), 55);
  useBackHandler(hasResult, () => handleGoToToolStep(isBuilderTool ? 1 : 2), 18);
  useBackHandler(
    !hasResult && !isDelegatedStudio && !needsFileUpload,
    handleResetToStep1,
    12
  );

  return (
    <div className="space-y-5">
      <input
        id={fileInputId}
        ref={fileInputRef}
        type="file"
        accept={acceptTypes}
        multiple={toolId === 'merge' || toolId === 'images-to-pdf'}
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          e.target.value = '';
          handleUploadFiles(list);
        }}
        className="sr-only"
      />
      {/* Pure accept="image/*" picker so Android & iOS directly open the Phone Photo Gallery / Album */}
      <input
        id={galleryInputId}
        type="file"
        accept="image/*"
        multiple={toolId === 'images-to-pdf'}
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          e.target.value = '';
          handleUploadFiles(list);
        }}
        className="sr-only"
      />
      {/* Direct native phone camera capture */}
      <input
        id={cameraInputId}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          e.target.value = '';
          handleUploadFiles(list);
        }}
        className="sr-only"
      />
      {/* Unrestricted file manager image picker (Zalo, Downloads, DCIM, SD Card, full Gallery, Drive) */}
      <input
        id={imageFilesInputId}
        type="file"
        multiple={toolId === 'images-to-pdf'}
        onChange={(e) => {
          const list = Array.from(e.target.files || []);
          e.target.value = '';
          handleUploadFiles(list);
        }}
        className="sr-only"
      />
      <input
        ref={overlayInputRef}
        type="file"
        accept="application/pdf"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          const count = await getPdfPageCount(f);
          setOverlayFile({ id: `ov_${Date.now()}`, name: f.name, blob: f, pageCount: count, sizeBytes: f.size });
        }}
        className="sr-only"
      />

      {/* Tool Top Context Bar + Interactive Step Indicator */}
      <div className="bg-white border border-[#E2EAE0] rounded-2xl p-3 sm:p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={onBack}
              className="min-h-[40px] px-3 rounded-xl bg-[#EEF3EC] text-[#1C2420] hover:bg-[#E2EAE0] text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" />
              <span>{backLabel}</span>
            </button>
            <h2 className="text-base sm:text-lg font-extrabold text-[#1C2420] truncate">
              {toolMeta.title}
            </h2>
          </div>

          {hasResult ? (
            <button
              type="button"
              onClick={() => handleGoToToolStep(isBuilderTool ? 1 : 2)}
              className="min-h-[40px] px-3 rounded-xl border border-[#DCE5D9] bg-[#F7F9F5] text-xs font-bold text-[#1C2420] hover:bg-[#EEF3EC] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5 text-[#2F855A]" />
              <span>{isBuilderTool ? 'Sửa nội dung' : 'Tùy chỉnh lại'}</span>
            </button>
          ) : (
            !isDelegatedStudio &&
            toolId !== 'images-to-pdf' &&
            libraryDocs.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setLibPickSlot('a');
                  setShowLibPicker(true);
                }}
                className="min-h-[40px] px-3.5 rounded-xl border border-[#DCE5D9] bg-[#F7F9F5] text-xs font-semibold text-[#1C2420] hover:bg-[#EEF3EC] flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <FolderOpen className="w-4 h-4 text-[#2F855A]" />
                <span>Thư viện</span>
              </button>
            )
          )}
        </div>

        <StepFlowBar
          steps={toolSteps}
          currentStep={currentToolStep}
          onStepClick={handleGoToToolStep}
          tone="light"
        />
      </div>

      {/* === DELEGATED RICH STUDIOS (Kept mounted while hidden on Step 3 Result so stepping back preserves edits) === */}
      {isDelegatedStudio && (
        <div className={hasResult ? 'hidden' : ''}>
          {toolId === 'edit-pdf' && (
            <PdfEditorStudio
              initialDoc={initialDoc}
              onResultPdf={(b, n, m) => finalizePdfOutput(b, n, m)}
              onChainNextTool={onOpenToolWithDoc ? handleStudioChainNextTool : undefined}
              onOpenLibPicker={(slot) => {
                setLibPickSlot(slot || 'a');
                setShowLibPicker(true);
              }}
              pickedDocEvent={pickedDocEvent}
              onHasFileChange={setStudioHasFile}
              resetSeq={studioResetSeq}
              onNotify={onNotify}
            />
          )}

          {toolId === 'redact' && (
            <PdfRedactStudio
              initialDoc={initialDoc}
              onResultPdf={(b, n, m) => finalizePdfOutput(b, n, m)}
              onChainNextTool={onOpenToolWithDoc ? handleStudioChainNextTool : undefined}
              onOpenLibPicker={(slot) => {
                setLibPickSlot(slot || 'a');
                setShowLibPicker(true);
              }}
              pickedDocEvent={pickedDocEvent}
              onHasFileChange={setStudioHasFile}
              resetSeq={studioResetSeq}
              onNotify={onNotify}
            />
          )}

          {toolId === 'compare' && (
            <PdfCompareStudio
              initialDoc={initialDoc}
              onResultPdf={(b, n, m) => finalizePdfOutput(b, n, m)}
              onOpenLibPicker={(slot) => {
                setLibPickSlot(slot || 'a');
                setShowLibPicker(true);
              }}
              pickedDocEvent={pickedDocEvent}
              onHasFileChange={setStudioHasFile}
              resetSeq={studioResetSeq}
              onNotify={onNotify}
            />
          )}

          {(toolId === 'create-pdf' || toolId === 'converter' || toolId === 'webpage-to-pdf') && (
            <PdfDocumentBuilderStudio
              mode={toolId}
              onResultPdf={(b, n, m) => finalizePdfOutput(b, n, m)}
              onChainNextTool={onOpenToolWithDoc ? handleStudioChainNextTool : undefined}
              onNotify={onNotify}
            />
          )}

          {isNewPdfStudioTool && (
            <NewPdfToolStudios
              toolId={toolId}
              initialDoc={initialDoc}
              onResultPdf={(b, n, m) => finalizePdfOutput(b, n, m)}
              onChainNextTool={onOpenToolWithDoc ? handleStudioChainNextTool : undefined}
              onOpenLibPicker={(slot) => {
                setLibPickSlot(slot || 'a');
                setShowLibPicker(true);
              }}
              pickedDocEvent={pickedDocEvent}
              onHasFileChange={setStudioHasFile}
              resetSeq={studioResetSeq}
              onNotify={onNotify}
            />
          )}

          {toolId === 'table-to-excel' && (
            <TableToExcelStudio
              initialDoc={initialDoc}
              pickedDocEvent={pickedDocEvent}
              onOpenLibPicker={() => {
                setLibPickSlot('a');
                setShowLibPicker(true);
              }}
              onHasFileChange={setStudioHasFile}
              resetSeq={studioResetSeq}
              onNotify={onNotify}
            />
          )}
        </div>
      )}

      {/* === STANDARD FILE DROPZONE === */}
      {needsFileUpload && (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            handleUploadFiles(Array.from(e.dataTransfer.files || []));
          }}
          className="bg-white border-2 border-dashed border-[#C7D5C4] rounded-2xl p-5 sm:p-7 text-center space-y-3"
        >
          <div className="w-11 h-11 rounded-xl bg-[#E6F4EC] text-[#2F855A] flex items-center justify-center mx-auto">
            {toolId === 'images-to-pdf' ? <ImagePlus className="w-5 h-5" /> : <Upload className="w-5 h-5" />}
          </div>
          <h3 className="text-base font-extrabold text-[#1C2420]">
            {toolId === 'images-to-pdf'
              ? 'Chọn ảnh chuyển sang PDF'
              : toolId === 'ocr'
              ? 'Chọn ảnh hoặc PDF để nhận diện chữ'
              : toolId === 'merge'
              ? 'Chọn từ 2 tệp PDF để ghép'
              : 'Chọn tệp PDF'}
          </h3>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-1">
            {toolId === 'images-to-pdf' ? (
              <>
                <label
                  htmlFor={galleryInputId}
                  className="cursor-pointer min-h-[48px] px-5 rounded-xl bg-[#2F855A] text-white text-sm font-bold hover:bg-[#246A47] inline-flex items-center gap-2"
                >
                  <ImagePlus className="w-4 h-4" />
                  <span>Chọn từ Thư viện ảnh</span>
                </label>
                <label
                  htmlFor={cameraInputId}
                  className="cursor-pointer min-h-[48px] px-4 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-sm font-semibold hover:bg-[#EEF3EC] inline-flex items-center gap-2"
                >
                  <Camera className="w-4 h-4 text-[#2F855A]" />
                  <span>Chụp ảnh</span>
                </label>
                <label
                  htmlFor={imageFilesInputId}
                  className="cursor-pointer min-h-[48px] px-4 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-sm font-semibold hover:bg-[#EEF3EC] inline-flex items-center gap-2"
                >
                  <FolderOpen className="w-4 h-4 text-[#2F855A]" />
                  <span>Chọn từ tệp / thư mục</span>
                </label>
              </>
            ) : toolId === 'ocr' ? (
              <>
                <label
                  htmlFor={galleryInputId}
                  className="cursor-pointer min-h-[48px] px-5 rounded-xl bg-[#2F855A] text-white text-sm font-bold hover:bg-[#246A47] inline-flex items-center gap-2"
                >
                  <ImagePlus className="w-4 h-4" />
                  <span>Thư viện ảnh điện thoại</span>
                </label>
                <label
                  htmlFor={cameraInputId}
                  className="cursor-pointer min-h-[48px] px-4 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-sm font-semibold hover:bg-[#EEF3EC] inline-flex items-center gap-2"
                >
                  <Camera className="w-4 h-4 text-[#2F855A]" />
                  <span>Chụp ảnh</span>
                </label>
                <label
                  htmlFor={fileInputId}
                  className="cursor-pointer min-h-[48px] px-4 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-sm font-semibold hover:bg-[#EEF3EC] inline-flex items-center gap-2"
                >
                  <FilePlus2 className="w-4 h-4 text-[#2F855A]" />
                  <span>Chọn tệp PDF / Tệp máy</span>
                </label>
                {libraryDocs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setLibPickSlot('a');
                      setShowLibPicker(true);
                    }}
                    className="min-h-[48px] px-4 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-sm font-semibold hover:bg-[#EEF3EC] inline-flex items-center gap-2"
                  >
                    <FolderOpen className="w-4 h-4 text-[#2F855A]" />
                    <span>Thư viện PDF ({libraryDocs.length})</span>
                  </button>
                )}
              </>
            ) : (
              <>
                <label
                  htmlFor={fileInputId}
                  className="cursor-pointer min-h-[48px] px-5 rounded-xl bg-[#2F855A] text-white text-sm font-bold hover:bg-[#246A47] inline-flex items-center gap-2"
                >
                  <FilePlus2 className="w-4 h-4" />
                  <span>Chọn tệp từ thiết bị</span>
                </label>
                {libraryDocs.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setLibPickSlot('a');
                      setShowLibPicker(true);
                    }}
                    className="min-h-[48px] px-5 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-sm font-semibold hover:bg-[#EEF3EC] inline-flex items-center gap-2"
                  >
                    <FolderOpen className="w-4 h-4 text-[#2F855A]" />
                    <span>Chọn từ Thư viện ({libraryDocs.length})</span>
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {loadingInput && (
        <div className="bg-white border border-[#E2EAE0] rounded-3xl p-8 flex flex-col items-center justify-center gap-2">
          <Loader2 className="w-7 h-7 animate-spin text-[#2F855A]" />
          <span className="text-sm font-semibold text-[#1C2420]">Đang đọc trang tài liệu...</span>
        </div>
      )}

      {/* === TOOL WORKSPACES (Step 2) === */}
      {!isDelegatedStudio && !needsFileUpload && !loadingInput && !hasResult && (
        <div className="space-y-5">
          {/* MERGE */}
          {toolId === 'merge' && (
            <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="text-sm font-bold text-[#1C2420] tabular-nums">
                  {pdfFiles.length} tệp PDF · Tổng {pdfFiles.reduce((a, b) => a + b.pageCount, 0)} trang
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!pdfFilesHistory.canUndo}
                    onClick={pdfFilesHistory.undo}
                    aria-label="Hoàn tác"
                    title="Hoàn tác (Ctrl+Z)"
                    className="min-h-[38px] min-w-[38px] rounded-xl border border-[#DCE5D9] text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                  >
                    <Undo2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={!pdfFilesHistory.canRedo}
                    onClick={pdfFilesHistory.redo}
                    aria-label="Làm lại"
                    title="Làm lại (Ctrl+Y)"
                    className="min-h-[38px] min-w-[38px] rounded-xl border border-[#DCE5D9] text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                  >
                    <Redo2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[38px] px-3.5 rounded-xl bg-[#EEF3EC] text-xs font-semibold text-[#1C2420] hover:bg-[#E2EAE0]"
                  >
                    + Thêm tệp PDF
                  </button>
                </div>
              </div>
              <div className="divide-y divide-[#EEF3EC]">
                {pdfFiles.map((f, idx) => (
                  <div key={f.id} className="py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-[#1C2420] truncate">
                        {idx + 1}. {f.name}
                      </div>
                      <div className="text-xs text-[#56655C] font-mono tabular-nums">
                        {f.pageCount} trang · {formatBytes(f.sizeBytes)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={idx === 0}
                        onClick={() =>
                          setPdfFiles((prev) => {
                            const next = [...prev];
                            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                            return next;
                          })
                        }
                        className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                        aria-label="Lên trên"
                      >
                        <ArrowUp className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === pdfFiles.length - 1}
                        onClick={() =>
                          setPdfFiles((prev) => {
                            const next = [...prev];
                            [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                            return next;
                          })
                        }
                        className="min-h-[40px] min-w-[40px] rounded-xl hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                        aria-label="Xuống dưới"
                      >
                        <ArrowDown className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setPdfFiles((prev) => prev.filter((x) => x.id !== f.id))}
                        className="min-h-[40px] min-w-[40px] rounded-xl text-[#8C3B2B] hover:bg-[#FEF6F4] flex items-center justify-center"
                        aria-label="Xóa tệp"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* SPLIT PDF (MULTI-FILE) & EXTRACT PAGES */}
          {(toolId === 'split' || toolId === 'extract-pages') && singlePdf && (() => {
            const totalSlices = Math.max(1, Math.ceil(singlePdf.pageCount / THUMB_PAGE_SIZE));
            const safeSlice = Math.min(thumbPageIndex, totalSlices - 1);
            const sliceStart = safeSlice * THUMB_PAGE_SIZE + 1;
            const sliceEnd = Math.min(singlePdf.pageCount, sliceStart + THUMB_PAGE_SIZE - 1);
            const visiblePageNums = Array.from(
              { length: Math.max(0, sliceEnd - sliceStart + 1) },
              (_, i) => sliceStart + i
            );

            // Map each page (1-based) to its color-coded split group index when in split mode
            const pageToGroupIdx = new Map<number, number>();
            if (toolId === 'split') {
              activeSplitGroups.forEach((grp, gIdx) => {
                grp.indices.forEach((zeroIdx) => {
                  if (!pageToGroupIdx.has(zeroIdx + 1)) {
                    pageToGroupIdx.set(zeroIdx + 1, gIdx);
                  }
                });
              });
            }

            const toggleSplitCutAfter = (pageNum: number) => {
              if (pageNum >= singlePdf.pageCount) return;
              const nextCuts = splitCutPoints.includes(pageNum)
                ? splitCutPoints.filter((c) => c !== pageNum)
                : [...splitCutPoints, pageNum].sort((a, b) => a - b);
              setSplitCutPoints(nextCuts);
              const groups = buildCutPointGroups(singlePdf.pageCount, nextCuts);
              setRangeInput(groups.map((g) => g.label).join(', '));
            };

            return (
              <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-bold text-[#1C2420]">{singlePdf.name}</div>
                    <div className="text-xs text-[#56655C] font-mono tabular-nums">
                      {singlePdf.pageCount} trang · {formatBytes(singlePdf.sizeBytes)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[40px] px-3.5 rounded-xl bg-[#EEF3EC] text-xs font-semibold text-[#1C2420]"
                  >
                    Đổi tệp khác
                  </button>
                </div>

                {toolId === 'split' ? (
                  <div className="space-y-3.5">
                    {/* 3 Split Modes */}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {(
                        [
                          {
                            id: 'ranges',
                            title: 'Tách theo khoảng trang',
                            desc: 'Mỗi khoảng ra 1 file PDF riêng (VD: 1-3, 4-6)',
                          },
                          {
                            id: 'every-n',
                            title: 'Tách đều mỗi N trang',
                            desc: 'Tự động chia đều thành nhiều file PDF',
                          },
                          {
                            id: 'every-page',
                            title: 'Tách từng trang lẻ',
                            desc: `Xuất ${singlePdf.pageCount} file PDF (mỗi file 1 trang)`,
                          },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setSplitMode(m.id)}
                          className={`text-left p-3 rounded-2xl border transition-all ${
                            splitMode === m.id
                              ? 'border-[#2F855A] bg-[#F4FAF6] shadow-2xs'
                              : 'border-[#E2EAE0] bg-[#FAFBF9] hover:bg-white'
                          }`}
                        >
                          <div className="text-xs font-extrabold text-[#1C2420] flex items-center gap-1.5">
                            <Scissors className={`w-3.5 h-3.5 ${splitMode === m.id ? 'text-[#2F855A]' : 'text-[#56655C]'}`} />
                            <span>{m.title}</span>
                          </div>
                          <div className="text-[11px] text-[#56655C] mt-0.5 leading-snug">{m.desc}</div>
                        </button>
                      ))}
                    </div>

                    {splitMode === 'ranges' && (
                      <div className="space-y-2">
                        <label className="block space-y-1.5">
                          <span className="text-xs font-semibold text-[#56655C]">
                            Nhập các khoảng trang ngăn cách bằng dấu phẩy (mỗi khoảng = 1 file PDF riêng), hoặc chạm vào trang bên dưới để đặt vết cắt:
                          </span>
                          <input
                            type="text"
                            value={rangeInput}
                            onChange={(e) => {
                              const val = e.target.value;
                              setRangeInput(val);
                              const parsed = parseSplitRangeGroups(val, singlePdf.pageCount);
                              const derivedCuts: number[] = [];
                              for (let i = 0; i < parsed.length - 1; i++) {
                                const lastInGroup = parsed[i].indices[parsed[i].indices.length - 1];
                                if (typeof lastInGroup === 'number' && lastInGroup + 1 < singlePdf.pageCount) {
                                  derivedCuts.push(lastInGroup + 1);
                                }
                              }
                              setSplitCutPoints(derivedCuts);
                            }}
                            placeholder="Ví dụ: 1-3, 4-6, 7-10"
                            className="w-full min-h-[44px] rounded-xl border border-[#DCE5D9] px-3.5 text-sm font-mono text-[#1C2420] focus:outline-none focus:border-[#2F855A]"
                          />
                        </label>
                        {singlePdf.pageCount >= 2 && (
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                            <span className="text-[#56655C] font-semibold">Gợi ý nhanh:</span>
                            <button
                              type="button"
                              onClick={() => {
                                const mid = Math.ceil(singlePdf.pageCount / 2);
                                setSplitCutPoints([mid]);
                                setRangeInput(`1-${mid}, ${mid + 1}-${singlePdf.pageCount}`);
                              }}
                              className="px-2.5 py-1 rounded-lg bg-[#EEF3EC] hover:bg-[#E2EAE0] font-semibold text-[#1C2420]"
                            >
                              Chia đôi (2 file)
                            </button>
                            {singlePdf.pageCount >= 3 && (
                              <button
                                type="button"
                                onClick={() => {
                                  const groups = buildFixedChunkGroups(
                                    singlePdf.pageCount,
                                    Math.ceil(singlePdf.pageCount / 3)
                                  );
                                  const cuts = groups
                                    .slice(0, -1)
                                    .map((g) => g.indices[g.indices.length - 1] + 1);
                                  setSplitCutPoints(cuts);
                                  setRangeInput(groups.map((g) => g.label).join(', '));
                                }}
                                className="px-2.5 py-1 rounded-lg bg-[#EEF3EC] hover:bg-[#E2EAE0] font-semibold text-[#1C2420]"
                              >
                                Chia 3 phần
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setSplitCutPoints([]);
                                setRangeInput(`1-${singlePdf.pageCount}`);
                              }}
                              className="px-2.5 py-1 rounded-lg border border-[#DCE5D9] text-[#56655C] hover:bg-[#F7F9F5] font-semibold"
                            >
                              Xóa vết cắt
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {splitMode === 'every-n' && (
                      <div className="flex flex-wrap items-center gap-3 rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0] p-3.5">
                        <span className="text-xs font-bold text-[#1C2420]">Số trang mỗi file PDF:</span>
                        <div className="flex items-center gap-1.5">
                          {[1, 2, 3, 5, 10].map((n) => (
                            <button
                              key={n}
                              type="button"
                              onClick={() => setSplitChunkSize(n)}
                              className={`min-h-[34px] px-3 rounded-xl text-xs font-mono font-bold ${
                                splitChunkSize === n
                                  ? 'bg-[#2F855A] text-white'
                                  : 'bg-white border border-[#DCE5D9] text-[#1C2420]'
                              }`}
                            >
                              {n}
                            </button>
                          ))}
                          <input
                            type="number"
                            min={1}
                            max={Math.max(1, singlePdf.pageCount)}
                            value={splitChunkSize}
                            onChange={(e) =>
                              setSplitChunkSize(Math.max(1, Math.min(singlePdf.pageCount, Number(e.target.value) || 1)))
                            }
                            aria-label="Số trang mỗi file"
                            className="w-16 min-h-[34px] rounded-xl border border-[#DCE5D9] bg-white px-2.5 text-xs font-mono font-bold text-center text-[#1C2420]"
                          />
                        </div>
                      </div>
                    )}

                    {/* Live Preview Summary of Output PDF Files */}
                    <div className="rounded-2xl bg-[#F4FAF6] border border-[#CBE5D4] p-3.5 space-y-2">
                      <div className="text-xs font-extrabold text-[#1E563B] flex items-center justify-between gap-2 flex-wrap">
                        <span>
                          Kết quả dự kiến: <strong className="font-mono">{activeSplitGroups.length}</strong> tệp PDF riêng lẻ
                        </span>
                        <span className="text-[11px] font-medium text-[#2F855A]">
                          Cho phép tải lẻ từng tệp hoặc tải trọn bộ ZIP
                        </span>
                      </div>
                      {activeSplitGroups.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                          {activeSplitGroups.slice(0, 24).map((grp, idx) => {
                            const palette = SPLIT_GROUP_STYLES[idx % SPLIT_GROUP_STYLES.length];
                            return (
                              <span
                                key={`${grp.label}-${idx}`}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold ${palette.badge}`}
                              >
                                <FileText className="w-3 h-3" />
                                <span>
                                  Phần {idx + 1}: Tr {grp.label} ({grp.indices.length} tr)
                                </span>
                              </span>
                            );
                          })}
                          {activeSplitGroups.length > 24 && (
                            <span className="px-2.5 py-1 rounded-lg bg-white border border-[#DCE5D9] text-[11px] font-semibold text-[#56655C]">
                              +{activeSplitGroups.length - 24} tệp nữa...
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3">
                    <label className="block space-y-1.5">
                      <span className="text-xs font-semibold text-[#56655C]">
                        Nhập khoảng trang cần trích xuất (ví dụ: 1-3, 5) hoặc chạm trực tiếp từng trang bên dưới
                      </span>
                      <input
                        type="text"
                        value={rangeInput}
                        onChange={(e) => {
                          const val = e.target.value;
                          setRangeInput(val);
                          const parsed = parsePageRangeExpression(val, singlePdf.pageCount).map((idx) => idx + 1);
                          setSelectedPages(parsed);
                        }}
                        placeholder="1-3, 5"
                        className="w-full min-h-[44px] rounded-xl border border-[#DCE5D9] px-3.5 text-sm font-mono text-[#1C2420] focus:outline-none focus:border-[#2F855A]"
                      />
                    </label>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setExtractAsSeparateZip(false)}
                        className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold ${
                          !extractAsSeparateZip ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC]'
                        }`}
                      >
                        Gộp các trang đã chọn vào 1 PDF
                      </button>
                      <button
                        type="button"
                        onClick={() => setExtractAsSeparateZip(true)}
                        className={`min-h-[40px] px-3.5 rounded-xl text-xs font-semibold ${
                          extractAsSeparateZip ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC]'
                        }`}
                      >
                        Tách mỗi trang thành 1 file PDF riêng
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <span className="text-[#56655C] font-semibold">Chọn nhanh ({selectedPages.length}/{singlePdf.pageCount} trang):</span>
                      <button
                        type="button"
                        onClick={() => {
                          const all = Array.from({ length: singlePdf.pageCount }, (_, i) => i + 1);
                          setSelectedPages(all);
                          setRangeInput(`1-${singlePdf.pageCount}`);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[#EEF3EC] hover:bg-[#E2EAE0] font-semibold text-[#1C2420]"
                      >
                        Tất cả
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const odds = Array.from({ length: singlePdf.pageCount }, (_, i) => i + 1).filter((p) => p % 2 === 1);
                          setSelectedPages(odds);
                          setRangeInput(formatPageIndicesLabel(odds.map((p) => p - 1)));
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[#EEF3EC] hover:bg-[#E2EAE0] font-semibold text-[#1C2420]"
                      >
                        Trang lẻ
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const evens = Array.from({ length: singlePdf.pageCount }, (_, i) => i + 1).filter((p) => p % 2 === 0);
                          setSelectedPages(evens);
                          setRangeInput(formatPageIndicesLabel(evens.map((p) => p - 1)));
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[#EEF3EC] hover:bg-[#E2EAE0] font-semibold text-[#1C2420]"
                      >
                        Trang chẵn
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedPages([]);
                          setRangeInput('');
                        }}
                        className="px-2.5 py-1 rounded-lg border border-[#DCE5D9] text-[#56655C] hover:bg-[#F7F9F5] font-semibold"
                      >
                        Bỏ chọn
                      </button>
                    </div>
                  </div>
                )}

                {renderPageSliceControls(singlePdf.pageCount)}

                <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-7 gap-3">
                  {visiblePageNums.map((pageNum) => {
                    const thumbUrl = thumbMap[pageNum];
                    if (toolId === 'split') {
                      const gIdx = pageToGroupIdx.get(pageNum);
                      const palette =
                        gIdx !== undefined
                          ? SPLIT_GROUP_STYLES[gIdx % SPLIT_GROUP_STYLES.length]
                          : null;
                      const isCutAfter = splitMode === 'ranges' && splitCutPoints.includes(pageNum);
                      return (
                        <button
                          key={pageNum}
                          type="button"
                          onClick={() => {
                            if (splitMode === 'ranges') {
                              toggleSplitCutAfter(pageNum);
                            }
                          }}
                          title={
                            splitMode === 'ranges' && pageNum < singlePdf.pageCount
                              ? isCutAfter
                                ? `Bỏ vết cắt sau trang ${pageNum}`
                                : `Chạm để cắt thành file mới sau trang ${pageNum}`
                              : `Trang ${pageNum}`
                          }
                          className={`relative rounded-xl overflow-hidden border-2 p-1.5 transition-all text-left ${
                            palette
                              ? `${palette.border} ${palette.bg}`
                              : 'border-[#E2EAE0] bg-[#FAFBF9] opacity-55'
                          }`}
                        >
                          <div className="w-full aspect-[3/4] bg-white rounded-lg overflow-hidden flex items-center justify-center">
                            {thumbUrl ? (
                              <img src={thumbUrl} alt={`Trang ${pageNum}`} className="w-full h-full object-contain" />
                            ) : (
                              <span className="text-[11px] font-mono text-[#7E8D83]">Tr {pageNum}</span>
                            )}
                          </div>
                          {palette && gIdx !== undefined && (
                            <span
                              className={`absolute top-2 left-2 px-1.5 py-0.5 rounded-md text-[9px] font-extrabold shadow-xs ${palette.badge}`}
                            >
                              Phần {gIdx + 1}
                            </span>
                          )}
                          {isCutAfter && (
                            <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded-md bg-[#1C2420] text-white text-[9px] font-bold inline-flex items-center gap-0.5 shadow-xs">
                              <Scissors className="w-2.5 h-2.5" />
                              Cắt
                            </span>
                          )}
                          <div className="mt-1 flex items-center justify-between text-[11px] font-mono tabular-nums px-1 text-[#1C2420]">
                            <span>Tr {pageNum}</span>
                            {splitMode === 'ranges' && pageNum < singlePdf.pageCount && (
                              <span className="text-[9px] font-sans text-[#56655C]">
                                {isCutAfter ? 'Đang cắt' : '+Cắt'}
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    }

                    const selected = selectedPages.includes(pageNum);
                    return (
                      <button
                        key={pageNum}
                        type="button"
                        onClick={() => {
                          const next = selected
                            ? selectedPages.filter((p) => p !== pageNum)
                            : [...selectedPages, pageNum].sort((a, b) => a - b);
                          setSelectedPages(next);
                          setRangeInput(formatPageIndicesLabel(next.map((p) => p - 1)));
                        }}
                        className={`relative rounded-xl overflow-hidden border-2 p-1.5 transition-all ${
                          selected ? 'border-[#2F855A] bg-[#E6F4EC]' : 'border-[#E2EAE0] bg-[#FAFBF9] opacity-65'
                        }`}
                      >
                        <div className="w-full aspect-[3/4] bg-white rounded-lg overflow-hidden flex items-center justify-center">
                          {thumbUrl ? (
                            <img src={thumbUrl} alt={`Trang ${pageNum}`} className="w-full h-full object-contain" />
                          ) : (
                            <span className="text-[11px] font-mono text-[#7E8D83]">Tr {pageNum}</span>
                          )}
                        </div>
                        <div className="mt-1 flex items-center justify-between text-[11px] font-mono tabular-nums px-1">
                          <span>Tr {pageNum}</span>
                          {selected && <Check className="w-3.5 h-3.5 text-[#2F855A]" />}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* DELETE PAGES */}
          {toolId === 'delete-pages' && singlePdf && (() => {
            const totalSlices = Math.max(1, Math.ceil(singlePdf.pageCount / THUMB_PAGE_SIZE));
            const safeSlice = Math.min(thumbPageIndex, totalSlices - 1);
            const sliceStart = safeSlice * THUMB_PAGE_SIZE + 1;
            const sliceEnd = Math.min(singlePdf.pageCount, sliceStart + THUMB_PAGE_SIZE - 1);
            const visiblePageNums = Array.from(
              { length: Math.max(0, sliceEnd - sliceStart + 1) },
              (_, i) => sliceStart + i
            );
            return (
              <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-[#1C2420]">{singlePdf.name}</div>
                    <div className="text-xs text-[#56655C] tabular-nums">
                      Chạm vào các trang muốn xóa · Đang chọn xóa <strong className="text-[#8C3B2B]">{selectedPages.length}</strong> / {singlePdf.pageCount} trang
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedPages([])}
                    className="min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold"
                  >
                    Bỏ chọn tất cả
                  </button>
                </div>

                {renderPageSliceControls(singlePdf.pageCount)}

                <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-7 gap-3">
                  {visiblePageNums.map((pageNum) => {
                    const markedDelete = selectedPages.includes(pageNum);
                    const thumbUrl = thumbMap[pageNum];
                    return (
                      <button
                        key={pageNum}
                        type="button"
                        onClick={() =>
                          setSelectedPages((prev) =>
                            markedDelete ? prev.filter((p) => p !== pageNum) : [...prev, pageNum]
                          )
                        }
                        className={`relative rounded-xl overflow-hidden border-2 p-1.5 transition-all ${
                          markedDelete ? 'border-[#DC2626] bg-[#FEF2F2] opacity-75' : 'border-[#E2EAE0] bg-white'
                        }`}
                      >
                        <div className="w-full aspect-[3/4] bg-white rounded-lg overflow-hidden flex items-center justify-center">
                          {thumbUrl ? (
                            <img src={thumbUrl} alt={`Trang ${pageNum}`} className="w-full h-full object-contain" />
                          ) : (
                            <span className="text-[11px] font-mono text-[#7E8D83]">Tr {pageNum}</span>
                          )}
                        </div>
                        {markedDelete && (
                          <div className="absolute inset-0 flex items-center justify-center bg-red-600/20">
                            <span className="px-2 py-0.5 rounded bg-[#DC2626] text-white text-[10px] font-bold">
                              SẼ XÓA
                            </span>
                          </div>
                        )}
                        <div className="mt-1 text-center text-[11px] font-mono tabular-nums text-[#56655C]">
                          Tr {pageNum}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* ROTATE PDF */}
          {toolId === 'rotate' && singlePdf && (() => {
            const totalSlices = Math.max(1, Math.ceil(orgPages.length / THUMB_PAGE_SIZE));
            const safeSlice = Math.min(thumbPageIndex, totalSlices - 1);
            const sliceOffset = safeSlice * THUMB_PAGE_SIZE;
            const visibleOrgPages = orgPages.slice(sliceOffset, sliceOffset + THUMB_PAGE_SIZE);
            return (
              <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="text-sm font-bold text-[#1C2420]">
                    {singlePdf.name} · {orgPages.length} trang
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      type="button"
                      disabled={!orgPagesHistory.canUndo}
                      onClick={orgPagesHistory.undo}
                      aria-label="Hoàn tác"
                      title="Hoàn tác (Ctrl+Z)"
                      className="min-h-[40px] min-w-[40px] rounded-xl border border-[#DCE5D9] text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                    >
                      <Undo2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={!orgPagesHistory.canRedo}
                      onClick={orgPagesHistory.redo}
                      aria-label="Làm lại"
                      title="Làm lại (Ctrl+Y)"
                      className="min-h-[40px] min-w-[40px] rounded-xl border border-[#DCE5D9] text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                    >
                      <Redo2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setOrgPages((prev) => prev.map((p) => ({ ...p, rotationDelta: (p.rotationDelta + 90) % 360 })))
                      }
                      className="min-h-[40px] px-3 rounded-xl bg-[#2F855A] text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <RotateCw className="w-3.5 h-3.5" />
                      <span>Xoay tất cả +90°</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setOrgPages((prev) => prev.map((p) => ({ ...p, rotationDelta: (p.rotationDelta + 270) % 360 })))
                      }
                      className="min-h-[40px] px-3 rounded-xl bg-[#EEF3EC] text-[#1C2420] text-xs font-semibold inline-flex items-center gap-1.5"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Xoay tất cả -90°</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setOrgPages((prev) => prev.map((p) => ({ ...p, rotationDelta: 0 })))}
                      className="min-h-[40px] px-3 rounded-xl border border-[#DCE5D9] text-xs font-semibold"
                    >
                      Đặt lại
                    </button>
                  </div>
                </div>

                {renderPageSliceControls(orgPages.length)}

                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
                  {visibleOrgPages.map((p, localIdx) => {
                    const globalIdx = sliceOffset + localIdx;
                    const thumbUrl = thumbMap[p.pageNumber] || p.thumbnail;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() =>
                          setOrgPages((prev) =>
                            prev.map((item, i) =>
                              i === globalIdx ? { ...item, rotationDelta: (item.rotationDelta + 90) % 360 } : item
                            )
                          )
                        }
                        className="rounded-2xl border border-[#E2EAE0] p-2.5 bg-[#FAFBF9] hover:border-[#2F855A] space-y-2 text-center"
                      >
                        <div className="aspect-[3/4] bg-white rounded-xl overflow-hidden flex items-center justify-center border border-[#EEF3EC]">
                          {thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt={`Trang ${p.pageNumber}`}
                              style={{ transform: `rotate(${p.rotationDelta}deg)` }}
                              className="max-w-full max-h-full object-contain transition-transform duration-150"
                            />
                          ) : (
                            <span className="text-[11px] font-mono text-[#7E8D83]">Tr {p.pageNumber}</span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-[#56655C]">
                          Tr {p.pageNumber} · {p.rotationDelta}°
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* COMPRESS & OPTIMIZE FOR WEB */}
          {(toolId === 'compress' || toolId === 'optimize-web') && singlePdf && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-7 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold text-[#1C2420]">{singlePdf.name}</div>
                    <div className="text-xs text-[#56655C] font-mono tabular-nums">
                      Dung lượng gốc: {formatBytes(singlePdf.sizeBytes)} · {singlePdf.pageCount} trang
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[40px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold"
                  >
                    Đổi tệp
                  </button>
                </div>

                {/* Compression Mode Switch: Target Size (e-Gov/Email) vs Strong Raster vs Preserve Text */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => setCompressMode('target')}
                    className={`text-left p-3.5 rounded-2xl border transition-all ${
                      compressMode === 'target'
                        ? 'border-[#2F855A] bg-[#F4FAF6]'
                        : 'border-[#E2EAE0] hover:bg-[#FAFBF9]'
                    }`}
                  >
                    <div className="text-sm font-extrabold text-[#1C2420]">Theo dung lượng (&lt; 1MB / 2MB / 5MB)</div>
                    <div className="text-xs text-[#56655C] mt-0.5">
                      Chuẩn Dịch vụ công, Thuế, BHXH, Email — tự tính DPI &amp; giữ chữ nét.
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCompressMode('raster')}
                    className={`text-left p-3.5 rounded-2xl border transition-all ${
                      compressMode === 'raster'
                        ? 'border-[#2F855A] bg-[#F4FAF6]'
                        : 'border-[#E2EAE0] hover:bg-[#FAFBF9]'
                    }`}
                  >
                    <div className="text-sm font-bold text-[#1C2420]">Nén theo mức DPI</div>
                    <div className="text-xs text-[#56655C] mt-0.5">
                      Tự chọn DPI và chất lượng nén thủ công cho tệp scan / nhiều ảnh.
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCompressMode('lossless');
                      setWebGrayscale(false);
                    }}
                    className={`text-left p-3.5 rounded-2xl border transition-all ${
                      compressMode === 'lossless'
                        ? 'border-[#2F855A] bg-[#F4FAF6]'
                        : 'border-[#E2EAE0] hover:bg-[#FAFBF9]'
                    }`}
                  >
                    <div className="text-sm font-bold text-[#1C2420]">Giữ nguyên chữ</div>
                    <div className="text-xs text-[#56655C] mt-0.5">
                      Tối ưu cấu trúc PDF, giữ 100% văn bản bôi đen &amp; tìm kiếm sắc nét.
                    </div>
                  </button>
                </div>

                {compressMode === 'target' && (
                  <div className="rounded-2xl border border-[#CFE7D8] bg-[#F4FAF6] p-4 space-y-3.5">
                    <div className="text-xs font-extrabold text-[#246A47] uppercase tracking-wide">
                      Chọn hạn mức dung lượng tối đa (Dịch vụ công / Thuế / BHXH / Email)
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      {[
                        { mb: 0.5, label: '< 500 KB', hint: 'Cổng hồ sơ cực nhẹ' },
                        { mb: 1, label: '< 1 MB', hint: 'Thuế / Dịch vụ công' },
                        { mb: 2, label: '< 2 MB', hint: 'BHXH / Hải quan' },
                        { mb: 5, label: '< 5 MB', hint: 'Email / Zalo nét cao' },
                      ].map((p) => (
                        <button
                          key={p.mb}
                          type="button"
                          onClick={() => setTargetSizeMb(p.mb)}
                          className={`p-2.5 rounded-xl border text-left transition-all ${
                            targetSizeMb === p.mb
                              ? 'border-[#2F855A] bg-white shadow-xs'
                              : 'border-[#DCE5D9] bg-white/60 hover:bg-white'
                          }`}
                        >
                          <div className="text-sm font-extrabold text-[#1C2420] font-mono">{p.label}</div>
                          <div className="text-[11px] text-[#56655C]">{p.hint}</div>
                        </button>
                      ))}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#1C2420]">
                        <span>Hoặc nhập MB tùy chỉnh:</span>
                        <input
                          type="number"
                          min={0.2}
                          max={50}
                          step={0.1}
                          value={targetSizeMb}
                          onChange={(e) => setTargetSizeMb(Math.max(0.2, Number(e.target.value) || 1))}
                          className="w-24 min-h-[36px] px-2.5 rounded-xl bg-white border border-[#DCE5D9] font-mono font-bold text-[#1C2420]"
                        />
                        <span className="font-mono text-[#56655C]">MB</span>
                      </label>

                      <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#1C2420] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={targetAllowGray}
                          onChange={(e) => setTargetAllowGray(e.target.checked)}
                          className="w-4 h-4 accent-[#2F855A]"
                        />
                        <span>Tự chuyển thang xám nếu tệp quá nhiều trang</span>
                      </label>
                    </div>
                  </div>
                )}

                {compressMode === 'raster' && (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      {[
                        { label: 'Nhẹ gửi Zalo / Web nhanh', dpi: 100, q: 0.55, desc: 'Giảm tối đa dung lượng' },
                        { label: 'Cân bằng (Khuyên dùng)', dpi: 140, q: 0.7, desc: 'Chữ rõ, dung lượng gọn' },
                        { label: 'Chất lượng cao', dpi: 190, q: 0.82, desc: 'Giữ chi tiết ảnh sắc nét' },
                      ].map((preset) => (
                        <button
                          key={preset.label}
                          type="button"
                          onClick={() => {
                            setCompressDpi(preset.dpi);
                            setCompressQuality(preset.q);
                          }}
                          className={`text-left p-3.5 rounded-2xl border transition-all ${
                            compressDpi === preset.dpi
                              ? 'border-[#2F855A] bg-[#F4FAF6]'
                              : 'border-[#E2EAE0] hover:bg-[#FAFBF9]'
                          }`}
                        >
                          <div className="text-sm font-bold text-[#1C2420]">{preset.label}</div>
                          <div className="text-xs text-[#56655C] mt-0.5">{preset.desc}</div>
                        </button>
                      ))}
                    </div>

                    <label className="block space-y-1.5">
                      <div className="flex justify-between text-xs text-[#56655C]">
                        <span>Chất lượng ảnh nén</span>
                        <span className="font-mono tabular-nums">{Math.round(compressQuality * 100)}%</span>
                      </div>
                      <input
                        type="range"
                        min={0.35}
                        max={0.92}
                        step={0.05}
                        value={compressQuality}
                        onChange={(e) => setCompressQuality(Number(e.target.value))}
                        className="w-full accent-[#2F855A]"
                      />
                    </label>
                  </>
                )}

                {toolId === 'optimize-web' && (
                  <label className="flex items-center gap-3 p-3.5 rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={webGrayscale}
                      onChange={(e) => {
                        setWebGrayscale(e.target.checked);
                        if (e.target.checked && compressMode === 'lossless') setCompressMode('raster');
                      }}
                      className="w-4 h-4 accent-[#2F855A]"
                    />
                    <div>
                      <div className="text-sm font-bold text-[#1C2420]">Chuyển sang Thang xám (Grayscale)</div>
                      <div className="text-xs text-[#56655C]">Giảm thêm dung lượng tệp cho tài liệu văn bản tải lên web.</div>
                    </div>
                  </label>
                )}
              </div>

              <div className="lg:col-span-5">
                {renderLivePageFrame({
                  title: 'Xem trước trang sau khi nén',
                  grayscale: toolId === 'optimize-web' && webGrayscale,
                  badge:
                    compressMode === 'lossless'
                      ? 'GIỮ NGUYÊN CHỮ'
                      : compressMode === 'target'
                      ? `MỤC TIÊU < ${targetSizeMb} MB`
                      : `${compressDpi} DPI · ${Math.round(compressQuality * 100)}%`,
                })}
              </div>
            </div>
          )}

          {/* EXTRACT EMBEDDED IMAGES */}
          {toolId === 'extract-images' && singlePdf && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-7 bg-white border border-[#E2EAE0] rounded-3xl p-5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-bold text-[#1C2420]">{singlePdf.name}</div>
                  <div className="text-xs text-[#56655C] font-mono tabular-nums">
                    {singlePdf.pageCount} trang · {formatBytes(singlePdf.sizeBytes)} · Nhấn nút bên dưới để quét tìm ảnh nhúng
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[40px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold shrink-0"
                >
                  Đổi tệp
                </button>
              </div>
              <div className="lg:col-span-5">
                {renderLivePageFrame({ title: 'Xem trước tài liệu gốc' })}
              </div>
            </div>
          )}

          {/* PROTECT PDF WITH PASSWORD */}
          {toolId === 'protect' && singlePdf && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-7 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Lock className="w-4 h-4 text-[#8C3B2B]" />
                    <span className="text-sm font-bold text-[#1C2420]">{singlePdf.name}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold"
                  >
                    Đổi tệp
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-[#56655C]">Mật khẩu mở tệp PDF</span>
                    <div className="relative">
                      <input
                        type={showPass ? 'text' : 'password'}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="Nhập mật khẩu bảo vệ..."
                        className="w-full min-h-[44px] rounded-xl border border-[#DCE5D9] pl-3.5 pr-11 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPass((s) => !s)}
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-[#56655C]"
                        aria-label="Hiện hoặc ẩn mật khẩu"
                      >
                        {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-[#56655C]">Xác nhận mật khẩu</span>
                    <input
                      type={showPass ? 'text' : 'password'}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Nhập lại mật khẩu..."
                      className="w-full min-h-[44px] rounded-xl border border-[#DCE5D9] px-3.5 text-sm"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="flex items-center gap-2.5 p-3 rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0] cursor-pointer text-xs font-semibold text-[#1C2420]">
                    <input
                      type="checkbox"
                      checked={allowPrint}
                      onChange={(e) => setAllowPrint(e.target.checked)}
                      className="w-4 h-4 accent-[#2F855A]"
                    />
                    <span>Cho phép in ấn tài liệu</span>
                  </label>
                  <label className="flex items-center gap-2.5 p-3 rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0] cursor-pointer text-xs font-semibold text-[#1C2420]">
                    <input
                      type="checkbox"
                      checked={allowCopy}
                      onChange={(e) => setAllowCopy(e.target.checked)}
                      className="w-4 h-4 accent-[#2F855A]"
                    />
                    <span>Cấp quyền trích xuất (cờ PDF)</span>
                  </label>
                </div>

                <div className="rounded-2xl bg-[#FFFBEB] border border-[#FDE68A] px-3.5 py-2.5 text-[11px] text-[#78350F] leading-relaxed">
                  <strong>Lưu ý bảo mật ngoại tuyến:</strong> Để mã hóa trực tiếp trên máy (không tải tài liệu mật lên máy chủ), các trang sẽ được phẳng hóa thành ảnh bảo mật — ngăn chặn hoàn toàn việc bôi đen sao chép chữ trái phép.
                </div>
              </div>

              <div className="lg:col-span-5">
                {renderLivePageFrame({
                  title: 'Xem trước tài liệu được khóa',
                  badge: password.trim() ? 'ĐÃ ĐẶT MẬT KHẨU' : 'CHƯA ĐẶT MÃ',
                })}
              </div>
            </div>
          )}

          {/* UNLOCK PASSWORD-PROTECTED PDF */}
          {toolId === 'unlock' && singlePdf && (
            <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Unlock className="w-4 h-4 text-[#2F855A]" />
                  <span className="text-sm font-bold text-[#1C2420]">{singlePdf.name}</span>
                </div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold"
                >
                  Đổi tệp
                </button>
              </div>
              <label className="block space-y-1 max-w-md">
                <span className="text-xs font-semibold text-[#56655C]">
                  Nhập mật khẩu hiện tại của tệp để tạo bản PDF không còn khóa mật khẩu
                </span>
                <div className="relative">
                  <input
                    type={showPass ? 'text' : 'password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Nhập mật khẩu mở tệp..."
                    className="w-full min-h-[44px] rounded-xl border border-[#DCE5D9] pl-3.5 pr-11 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPass((s) => !s)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-[#56655C]"
                  >
                    {showPass ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </label>
              <div className="rounded-2xl bg-[#F4FAF6] border border-[#CBE5D4] px-3.5 py-2.5 text-[11px] text-[#1E563B] leading-relaxed max-w-xl">
                <strong>Xử lý 100% trên thiết bị:</strong> Mật khẩu và tài liệu chỉ giải mã ngay trong trình duyệt của bạn, rồi tạo bản PDF sạch (dạng trang ảnh độ nét cao) không cần nhập lại mật khẩu.
              </div>
            </div>
          )}

          {/* OVERLAY PDF */}
          {toolId === 'overlay' && singlePdf && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-7 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-2xl border border-[#E2EAE0] bg-[#FAFBF9] p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#56655C]">1. Tài liệu chính</div>
                      <div className="text-sm font-bold text-[#1C2420] truncate">{singlePdf.name}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[38px] px-3 rounded-xl bg-white border border-[#DCE5D9] text-xs font-semibold shrink-0"
                    >
                      Đổi tệp
                    </button>
                  </div>

                  <div className="rounded-2xl border border-[#2F855A]/40 bg-[#F4FAF6] p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#246A47] flex items-center gap-1">
                        <Layers className="w-3.5 h-3.5" />
                        <span>2. Tệp lớp phủ (Tiêu đề / Khung / Nền)</span>
                      </div>
                      <div className="text-sm font-bold text-[#1C2420] truncate">
                        {overlayFile ? overlayFile.name : 'Chưa chọn tệp lớp phủ'}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => overlayInputRef.current?.click()}
                        className="min-h-[38px] px-3 rounded-xl bg-[#2F855A] text-white text-xs font-bold"
                      >
                        Chọn tệp
                      </button>
                      {libraryDocs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setLibPickSlot('overlay');
                            setShowLibPicker(true);
                          }}
                          className="min-h-[38px] px-2.5 rounded-xl bg-white border border-[#DCE5D9] text-xs font-semibold"
                        >
                          Thư viện
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Kiểu phủ trang</span>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setOverlayMode('repeat-first')}
                        className={`min-h-[40px] rounded-xl text-xs font-semibold ${
                          overlayMode === 'repeat-first' ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC]'
                        }`}
                      >
                        Lặp trang 1 cho mọi trang
                      </button>
                      <button
                        type="button"
                        onClick={() => setOverlayMode('page-by-page')}
                        className={`min-h-[40px] rounded-xl text-xs font-semibold ${
                          overlayMode === 'page-by-page' ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC]'
                        }`}
                      >
                        Khớp từng trang 1-1
                      </button>
                    </div>
                  </div>
                  <label className="block space-y-1">
                    <div className="flex justify-between text-xs text-[#56655C]">
                      <span>Độ rõ lớp phủ</span>
                      <span className="font-mono tabular-nums">{Math.round(overlayOpacity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0.15}
                      max={1}
                      step={0.05}
                      value={overlayOpacity}
                      onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                      className="w-full accent-[#2F855A]"
                    />
                  </label>
                </div>
              </div>

              <div className="lg:col-span-5">
                {renderLivePageFrame({
                  title: 'Xem trực tiếp chồng lớp phủ',
                  overlayNode: overlayPagePreview ? (
                    <img
                      src={overlayPagePreview}
                      alt="Lớp phủ xem trước"
                      style={{ opacity: overlayOpacity }}
                      className="pointer-events-none absolute inset-0 w-full h-full object-contain mix-blend-multiply"
                    />
                  ) : null,
                })}
              </div>
            </div>
          )}

          {/* IMAGES TO PDF */}
          {toolId === 'images-to-pdf' && (
            <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-bold text-[#1C2420] tabular-nums">
                  {imageItems.length} hình ảnh đã chọn
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!imageItemsHistory.canUndo}
                    onClick={imageItemsHistory.undo}
                    aria-label="Hoàn tác"
                    title="Hoàn tác (Ctrl+Z)"
                    className="min-h-[38px] min-w-[38px] rounded-xl border border-[#DCE5D9] text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                  >
                    <Undo2 className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    disabled={!imageItemsHistory.canRedo}
                    onClick={imageItemsHistory.redo}
                    aria-label="Làm lại"
                    title="Làm lại (Ctrl+Y)"
                    className="min-h-[38px] min-w-[38px] rounded-xl border border-[#DCE5D9] text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                  >
                    <Redo2 className="w-4 h-4" />
                  </button>
                  <label
                    htmlFor={galleryInputId}
                    className="cursor-pointer min-h-[38px] px-3 rounded-xl bg-[#2F855A] text-white text-xs font-bold inline-flex items-center gap-1.5 hover:bg-[#246A47]"
                  >
                    <ImagePlus className="w-3.5 h-3.5" />
                    <span>+ Thư viện ảnh</span>
                  </label>
                  <label
                    htmlFor={cameraInputId}
                    className="cursor-pointer min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold text-[#1C2420] inline-flex items-center gap-1.5 hover:bg-[#E2EAE0]"
                  >
                    <Camera className="w-3.5 h-3.5 text-[#2F855A]" />
                    <span>Chụp</span>
                  </label>
                  <label
                    htmlFor={imageFilesInputId}
                    className="cursor-pointer min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold text-[#1C2420] inline-flex items-center gap-1.5 hover:bg-[#E2EAE0]"
                  >
                    <FolderOpen className="w-3.5 h-3.5 text-[#2F855A]" />
                    <span>Tệp</span>
                  </label>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
                {imageItems.map((img, idx) => (
                  <div key={img.id} className="rounded-xl border border-[#E2EAE0] p-1.5 bg-[#FAFBF9] space-y-1.5">
                    <div className="relative">
                      <img src={img.dataUrl} alt={img.name} className="w-full aspect-[3/4] object-contain p-0.5 rounded-lg bg-white border border-[#EEF3EC]" />
                      <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded-md bg-black/65 text-white text-[10px] font-mono tabular-nums">
                        #{idx + 1}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-0.5">
                      <div className="flex items-center gap-0.5">
                        <button
                          type="button"
                          disabled={idx === 0}
                          onClick={() =>
                            setImageItems((prev) => {
                              const next = [...prev];
                              [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                              return next;
                            })
                          }
                          className="p-1 rounded-md text-[#56655C] hover:bg-[#EEF3EC] disabled:opacity-30"
                          aria-label="Chuyển sang trái"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === imageItems.length - 1}
                          onClick={() =>
                            setImageItems((prev) => {
                              const next = [...prev];
                              [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                              return next;
                            })
                          }
                          className="p-1 rounded-md text-[#56655C] hover:bg-[#EEF3EC] disabled:opacity-30"
                          aria-label="Chuyển sang phải"
                        >
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            const rotated = await rotateImageDataUrl90(img.dataUrl);
                            setImageItems((prev) =>
                              prev.map((x) => (x.id === img.id ? { ...x, dataUrl: rotated } : x))
                            );
                          }}
                          className="p-1 rounded-md text-[#2F855A] hover:bg-[#EEF3EC]"
                          aria-label="Xoay ảnh 90 độ"
                        >
                          <RotateCw className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => setImageItems((prev) => prev.filter((x) => x.id !== img.id))}
                        className="p-1 rounded-md text-[#8C3B2B] hover:bg-[#FDECE8]"
                        aria-label="Xóa ảnh"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div className="space-y-3 pt-2 border-t border-[#EEF3EC]">
                <div>
                  <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Khổ giấy</span>
                  <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5">
                    {(
                      [
                        { id: 'a3', label: 'A3' },
                        { id: 'a4', label: 'A4' },
                        { id: 'a5', label: 'A5' },
                        { id: 'b4', label: 'B4' },
                        { id: 'b5', label: 'B5' },
                        { id: 'letter', label: 'Letter' },
                        { id: 'legal', label: 'Legal' },
                        { id: 'fit', label: 'Vừa ảnh' },
                      ] as const
                    ).map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onClick={() => setImgPageSize(s.id)}
                        className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                          imgPageSize === s.id ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                        }`}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Hướng giấy</span>
                    <div className="grid grid-cols-2 gap-1">
                      {(['portrait', 'landscape'] as const).map((o) => (
                        <button
                          key={o}
                          type="button"
                          onClick={() => setImgOrientation(o)}
                          className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                            imgOrientation === o ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC]'
                          }`}
                        >
                          {o === 'portrait' ? 'Dọc' : 'Ngang'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Khung & Lề</span>
                    <div className="grid grid-cols-4 gap-1">
                      {(
                        [
                          { id: 'fill', label: 'Tràn' },
                          { id: 'none', label: '0' },
                          { id: 'small', label: 'Nhỏ' },
                          { id: 'normal', label: 'Vừa' },
                        ] as const
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => setImgMargin(m.id)}
                          className={`min-h-[38px] rounded-lg text-xs font-semibold ${
                            imgMargin === m.id ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC]'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#56655C]">Mật độ điểm ảnh (DPI)</span>
                  {(() => {
                    const px = getTargetPixelsForPage(imgPageSize, imgOrientation, imgDpi);
                    return px ? (
                      <span className="text-[11px] font-mono tabular-nums text-[#2F855A] font-semibold">
                        {imgPageSize.toUpperCase()} · {px.width}×{px.height} px
                      </span>
                    ) : (
                      <span className="text-[11px] font-mono text-[#56655C]">Giữ nguyên ảnh</span>
                    );
                  })()}
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {PDF_DPI_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setImgDpi(opt.value)}
                      className={`min-h-[44px] py-1 px-1 rounded-xl flex flex-col items-center justify-center transition-colors ${
                        imgDpi === opt.value
                          ? 'bg-[#1C2420] text-white'
                          : 'bg-[#EEF3EC] text-[#1C2420]'
                      }`}
                    >
                      <span className="text-xs font-bold leading-tight tabular-nums">{opt.label}</span>
                      <span
                        className={`text-[9px] leading-tight mt-0.5 ${
                          imgDpi === opt.value ? 'text-white/75' : 'text-[#56655C]'
                        }`}
                      >
                        {opt.hint}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
              <label className="block space-y-1">
                <div className="flex justify-between text-xs text-[#56655C]">
                  <span>Chất lượng ảnh</span>
                  <span className="font-mono tabular-nums">{Math.round(imgQuality * 100)}%</span>
                </div>
                <input
                  type="range"
                  min={0.5}
                  max={0.95}
                  step={0.05}
                  value={imgQuality}
                  onChange={(e) => setImgQuality(Number(e.target.value))}
                  className="w-full accent-[#2F855A]"
                />
              </label>
            </div>
          )}

          {/* PDF TO IMAGES */}
          {toolId === 'pdf-to-images' && singlePdf && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-7 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-bold text-[#1C2420]">{singlePdf.name}</div>
                    <div className="text-xs text-[#56655C] font-mono tabular-nums">
                      {singlePdf.pageCount} trang · {formatBytes(singlePdf.sizeBytes)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[40px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold"
                  >
                    Đổi tệp
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Định dạng ảnh</span>
                    <div className="grid grid-cols-2 gap-2">
                      {(['png', 'jpeg'] as const).map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => setImgOutFormat(fmt)}
                          className={`min-h-[42px] rounded-xl text-xs font-semibold ${
                            imgOutFormat === fmt ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC]'
                          }`}
                        >
                          {fmt === 'png' ? 'PNG (Sắc nét)' : 'JPG (Nhẹ)'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Độ phân giải</span>
                    <div className="grid grid-cols-3 gap-2">
                      {[120, 160, 220].map((dpi) => (
                        <button
                          key={dpi}
                          type="button"
                          onClick={() => setImgOutDpi(dpi)}
                          className={`min-h-[42px] rounded-xl text-xs font-mono font-semibold ${
                            imgOutDpi === dpi ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC]'
                          }`}
                        >
                          {dpi} DPI
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              <div className="lg:col-span-5">
                {renderLivePageFrame({
                  title: 'Xem trước trang sẽ xuất ảnh',
                  badge: `${imgOutFormat.toUpperCase()} · ${imgOutDpi} DPI`,
                })}
              </div>
            </div>
          )}

          {/* ORGANIZE PAGES */}
          {toolId === 'organize' && singlePdf && (() => {
            const totalSlices = Math.max(1, Math.ceil(orgPages.length / THUMB_PAGE_SIZE));
            const safeSlice = Math.min(thumbPageIndex, totalSlices - 1);
            const sliceOffset = safeSlice * THUMB_PAGE_SIZE;
            const visibleOrgPages = orgPages.slice(sliceOffset, sliceOffset + THUMB_PAGE_SIZE);
            return (
              <div className="bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-sm font-bold text-[#1C2420] tabular-nums">
                    {singlePdf.name} · Còn {orgPages.length} trang
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={!orgPagesHistory.canUndo}
                      onClick={orgPagesHistory.undo}
                      aria-label="Hoàn tác"
                      title="Hoàn tác (Ctrl+Z)"
                      className="min-h-[38px] min-w-[38px] rounded-xl border border-[#DCE5D9] text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                    >
                      <Undo2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      disabled={!orgPagesHistory.canRedo}
                      onClick={orgPagesHistory.redo}
                      aria-label="Làm lại"
                      title="Làm lại (Ctrl+Y)"
                      className="min-h-[38px] min-w-[38px] rounded-xl border border-[#DCE5D9] text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 flex items-center justify-center"
                    >
                      <Redo2 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold"
                    >
                      Đổi tệp
                    </button>
                  </div>
                </div>

                {renderPageSliceControls(orgPages.length)}

                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
                  {visibleOrgPages.map((p, localIdx) => {
                    const idx = sliceOffset + localIdx;
                    const thumbUrl = thumbMap[p.pageNumber] || p.thumbnail;
                    return (
                      <div key={p.id} className="rounded-2xl border border-[#E2EAE0] p-2.5 bg-[#FAFBF9] space-y-2">
                        <div className="aspect-[3/4] bg-white rounded-xl overflow-hidden flex items-center justify-center border border-[#EEF3EC]">
                          {thumbUrl ? (
                            <img
                              src={thumbUrl}
                              alt={`Trang ${p.pageNumber}`}
                              style={{ transform: `rotate(${p.rotationDelta}deg)` }}
                              className="max-w-full max-h-full object-contain transition-transform duration-150"
                            />
                          ) : (
                            <span className="text-[11px] font-mono text-[#7E8D83]">Tr {p.pageNumber}</span>
                          )}
                        </div>
                        <div className="flex items-center justify-between text-[11px] font-mono tabular-nums text-[#56655C]">
                          <span>VT {idx + 1}</span>
                          <span>Gốc #{p.pageNumber}</span>
                        </div>
                        <div className="grid grid-cols-4 gap-1">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() =>
                              setOrgPages((prev) => {
                                const next = [...prev];
                                [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                                return next;
                              })
                            }
                            className="min-h-[34px] rounded-lg bg-white border border-[#DCE5D9] disabled:opacity-35 flex items-center justify-center"
                            aria-label="Sang trái"
                          >
                            <ArrowUp className="w-3.5 h-3.5 -rotate-90" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === orgPages.length - 1}
                            onClick={() =>
                              setOrgPages((prev) => {
                                const next = [...prev];
                                [next[idx + 1], next[idx]] = [next[idx], next[idx + 1]];
                                return next;
                              })
                            }
                            className="min-h-[34px] rounded-lg bg-white border border-[#DCE5D9] disabled:opacity-35 flex items-center justify-center"
                            aria-label="Sang phải"
                          >
                            <ArrowDown className="w-3.5 h-3.5 -rotate-90" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setOrgPages((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, rotationDelta: (item.rotationDelta + 90) % 360 } : item
                                )
                              )
                            }
                            className="min-h-[34px] rounded-lg bg-white border border-[#DCE5D9] flex items-center justify-center text-[#2F855A]"
                            aria-label="Xoay 90 độ"
                          >
                            <RotateCw className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setOrgPages((prev) => prev.filter((_, i) => i !== idx))}
                            className="min-h-[34px] rounded-lg bg-white border border-[#F3D2CA] flex items-center justify-center text-[#8C3B2B]"
                            aria-label="Xóa trang"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* SIGN PDF */}
          {toolId === 'sign' && singlePdf && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-8 bg-white border border-[#E2EAE0] rounded-3xl p-4 sm:p-5 space-y-3.5">
                {/* Top Stage Bar: Explicit Add Signature button + Page Switcher */}
                <div className="flex items-center justify-between gap-2.5 flex-wrap">
                  <button
                    type="button"
                    onClick={() => handleInsertSignatureToPage()}
                    className="min-h-[42px] px-4 rounded-xl bg-[#2F855A] hover:bg-[#246A47] active:scale-[0.98] text-white text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 shadow-xs transition-all whitespace-nowrap"
                  >
                    <Plus className="w-4 h-4 shrink-0" />
                    <span>Thêm chữ ký vào trang</span>
                  </button>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={signPageNum <= 1}
                      onClick={() => setSignPageNum((p) => Math.max(1, p - 1))}
                      className="min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] hover:bg-[#E2EAE0] text-xs font-semibold disabled:opacity-40 whitespace-nowrap"
                    >
                      Trang trước
                    </button>
                    <span className="text-xs font-mono tabular-nums px-2 text-[#1C2420] font-semibold">
                      {signPageNum} / {singlePdf.pageCount}
                    </span>
                    <button
                      type="button"
                      disabled={signPageNum >= singlePdf.pageCount}
                      onClick={() => setSignPageNum((p) => Math.min(singlePdf.pageCount, p + 1))}
                      className="min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] hover:bg-[#E2EAE0] text-xs font-semibold disabled:opacity-40 whitespace-nowrap"
                    >
                      Trang sau
                    </button>
                  </div>
                </div>

                <p className="text-xs text-[#56655C] flex items-center gap-1.5">
                  <Move className="w-3.5 h-3.5 text-[#2F855A] shrink-0" />
                  <span>
                    Bấm <strong>Thêm chữ ký vào trang</strong> để chèn, sau đó chạm vào chữ ký để kéo di chuyển hoặc kéo góc để phóng to/thu nhỏ.
                  </span>
                </p>

                {signPagePreview && (
                  <div className="overflow-auto rounded-2xl bg-[#F2F5F0] p-2.5 sm:p-4 border border-[#E2EAE0]">
                    <div
                      ref={signStageRef}
                      onPointerDown={() => setSelectedPlacementId(null)}
                      className="relative mx-auto w-fit max-w-full select-none rounded-lg bg-white border border-[#DCE5D9] shadow-sm"
                    >
                      <img
                        src={signPagePreview}
                        alt={`Trang ${signPageNum}`}
                        draggable={false}
                        className="max-h-[600px] w-auto block pointer-events-none rounded-lg"
                      />
                      {sigPlacements
                        .filter((p) => p.pageNumber === signPageNum)
                        .map((p) => {
                          const isSelected = p.id === selectedPlacementId;
                          return (
                            <div
                              key={p.id}
                              role="button"
                              tabIndex={0}
                              aria-label="Chữ ký đã chèn — kéo để di chuyển"
                              style={{
                                left: `${p.xNorm * 100}%`,
                                top: `${p.yNorm * 100}%`,
                                width: `${p.widthNorm * 100}%`,
                              }}
                              onPointerDown={(e) => handlePlacementPointerDown(e, p, 'move')}
                              onPointerMove={handlePlacementPointerMove}
                              onPointerUp={handlePlacementPointerEnd}
                              onPointerCancel={handlePlacementPointerEnd}
                              onKeyDown={(e) => {
                                if (e.key === 'Delete' || e.key === 'Backspace') {
                                  e.preventDefault();
                                  handleDeletePlacement(p.id);
                                }
                              }}
                              className={`absolute touch-none select-none rounded-md transition-shadow ${
                                isSelected
                                  ? 'z-20 cursor-grab active:cursor-grabbing border-2 border-[#2F855A] bg-[#2F855A]/10 ring-2 ring-[#2F855A]/25 shadow-md'
                                  : 'z-10 cursor-pointer border border-dashed border-[#2F855A]/65 hover:border-[#2F855A] hover:bg-[#2F855A]/5'
                              }`}
                            >
                              <img
                                src={p.signatureDataUrl}
                                alt="Chữ ký đã đặt"
                                draggable={false}
                                className="w-full h-auto block pointer-events-none select-none"
                              />

                              {isSelected && (
                                <>
                                  {/* Live size badge */}
                                  <span className="pointer-events-none absolute -top-6 left-0 px-1.5 py-0.5 rounded bg-[#1C2420] text-white text-[10px] font-mono tabular-nums whitespace-nowrap shadow-xs">
                                    {Math.round(p.widthNorm * 100)}%
                                  </span>

                                  {/* Delete individual signature button */}
                                  <button
                                    type="button"
                                    aria-label="Xóa chữ ký này"
                                    title="Xóa chữ ký này"
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleDeletePlacement(p.id);
                                    }}
                                    className="absolute -top-3.5 -right-3.5 w-7 h-7 rounded-full bg-[#DC2626] hover:bg-[#B91C1C] text-white shadow-md flex items-center justify-center border-2 border-white z-30"
                                  >
                                    <X className="w-3.5 h-3.5 stroke-[2.6]" />
                                  </button>

                                  {/* Bottom-left resize handle */}
                                  <div
                                    role="slider"
                                    aria-label="Kéo để thay đổi kích thước chữ ký (góc trái)"
                                    aria-valuenow={Math.round(p.widthNorm * 100)}
                                    onPointerDown={(e) => handlePlacementPointerDown(e, p, 'resize-bl')}
                                    onPointerMove={handlePlacementPointerMove}
                                    onPointerUp={handlePlacementPointerEnd}
                                    onPointerCancel={handlePlacementPointerEnd}
                                    className="absolute -bottom-3.5 -left-3.5 w-8 h-8 flex items-center justify-center cursor-nesw-resize touch-none z-30"
                                  >
                                    <span className="w-4 h-4 rounded-full bg-white border-2 border-[#2F855A] shadow-sm block" />
                                  </div>

                                  {/* Bottom-right resize handle */}
                                  <div
                                    role="slider"
                                    aria-label="Kéo để thay đổi kích thước chữ ký (góc phải)"
                                    aria-valuenow={Math.round(p.widthNorm * 100)}
                                    onPointerDown={(e) => handlePlacementPointerDown(e, p, 'resize-br')}
                                    onPointerMove={handlePlacementPointerMove}
                                    onPointerUp={handlePlacementPointerEnd}
                                    onPointerCancel={handlePlacementPointerEnd}
                                    className="absolute -bottom-3.5 -right-3.5 w-8 h-8 flex items-center justify-center cursor-nwse-resize touch-none z-30"
                                  >
                                    <span className="w-4 h-4 rounded-full bg-[#2F855A] border-2 border-white shadow-sm block" />
                                  </div>
                                </>
                              )}
                            </div>
                          );
                        })}
                    </div>
                  </div>
                )}
              </div>

              <div className="lg:col-span-4 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
                <div className="space-y-2.5">
                  <span className="block text-sm font-bold text-[#1C2420]">Kho chữ ký &amp; Con dấu của bạn</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setSigPadTab('draw');
                        setShowSigPad(true);
                      }}
                      className="min-h-[40px] px-2 rounded-xl bg-[#EEF3EC] hover:bg-[#E2EAE0] text-[#1C2420] text-[11px] font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap"
                    >
                      <PenTool className="w-3.5 h-3.5" />
                      <span>Vẽ tay</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSigPadTab('image');
                        setShowSigPad(true);
                      }}
                      className="min-h-[40px] px-2 rounded-xl bg-[#E6F4EC] hover:bg-[#D5ECDF] text-[#246A47] text-[11px] font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap"
                    >
                      <ImagePlus className="w-3.5 h-3.5" />
                      <span>Chụp/Ảnh</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSigPadTab('stamp');
                        setShowSigPad(true);
                      }}
                      className="min-h-[40px] px-2 rounded-xl bg-[#FBEAE6] hover:bg-[#F5DBD4] text-[#8C3B2B] text-[11px] font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap"
                    >
                      <Stamp className="w-3.5 h-3.5" />
                      <span>Con dấu</span>
                    </button>
                  </div>
                </div>

                {/* 1-Tap Quick Vietnamese Office Stamps */}
                <div className="rounded-2xl bg-[#FAFBF9] border border-[#E2EAE0] p-3 space-y-2">
                  <div className="text-[11px] font-extrabold text-[#56655C] uppercase tracking-wide">
                    Đóng dấu văn phòng 1 chạm (kèm ngày hôm nay)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {OFFICE_STAMP_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          const dataUrl = renderOfficeStampPng({
                            presetId: preset.id,
                            text: preset.defaultText,
                            subText: preset.defaultSubText,
                            includeDate: true,
                            shape: preset.defaultShape,
                            color: preset.defaultColor,
                          });
                          if (!dataUrl) return;
                          handleInsertSignatureToPage({
                            id: `quick_stamp_${preset.id}_${Date.now()}`,
                            name: `Dấu ${preset.label}`,
                            dataUrl,
                            createdAt: Date.now(),
                          });
                          onNotify(`Đã đóng dấu "${preset.label}" lên trang ${signPageNum} — kéo để đặt vị trí!`);
                        }}
                        style={{ color: preset.defaultColor, borderColor: `${preset.defaultColor}45` }}
                        className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-[#F4FAF6] border text-[11px] font-extrabold transition-all active:scale-95"
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {signatures.length === 0 ? (
                  <div className="rounded-2xl border-2 border-dashed border-[#C7D5C4] bg-[#FAFBF9] p-4 text-center space-y-2">
                    <p className="text-xs font-semibold text-[#56655C]">
                      Chưa có chữ ký nào. Chọn <strong>Vẽ tay mới</strong> hoặc <strong>Nạp ảnh ký</strong> (PNG / ảnh chụp trên giấy trắng).
                    </p>
                  </div>
                ) : (
                  <div className="space-y-2 max-h-[200px] overflow-y-auto pr-0.5">
                    {signatures.map((sig) => (
                      <button
                        key={sig.id}
                        type="button"
                        onClick={() => setSelectedSigId(sig.id)}
                        className={`w-full p-2.5 rounded-2xl border flex items-center gap-3 text-left transition-colors ${
                          selectedSigId === sig.id ? 'border-[#2F855A] bg-[#F4FAF6]' : 'border-[#E2EAE0] hover:bg-[#FAFBF9]'
                        }`}
                      >
                        <img src={sig.dataUrl} alt={sig.name} className="w-20 h-10 object-contain bg-white rounded-lg border border-[#EEF3EC] shrink-0" />
                        <span className="text-xs font-semibold text-[#1C2420] truncate">{sig.name}</span>
                      </button>
                    ))}
                  </div>
                )}

                {/* Selected placed signature interactive controls */}
                {selectedPlacement ? (
                  <div className="rounded-2xl border border-[#B8D7C4] bg-[#F4FAF6] p-3.5 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold text-[#246A47]">
                        Chữ ký đang chọn (Trang {selectedPlacement.pageNumber})
                      </span>
                      <span className="text-xs font-mono tabular-nums font-bold text-[#1C2420]">
                        {Math.round(selectedPlacement.widthNorm * 100)}%
                      </span>
                    </div>

                    <label className="block space-y-1">
                      <span className="text-[11px] font-semibold text-[#56655C]">
                        Phóng to / thu nhỏ chữ ký này
                      </span>
                      <input
                        type="range"
                        min={0.06}
                        max={0.75}
                        step={0.01}
                        value={selectedPlacement.widthNorm}
                        onPointerDown={() => sigPlacementsHistory.pushSnapshot()}
                        onChange={(e) => {
                          const nextW = Number(e.target.value);
                          sigPlacementsHistory.replacePresent((prev) =>
                            prev.map((item) =>
                              item.id === selectedPlacement.id
                                ? {
                                    ...item,
                                    widthNorm: nextW,
                                    xNorm: Math.min(item.xNorm, Math.max(0, 1 - nextW)),
                                  }
                                : item
                            )
                          );
                        }}
                        className="w-full accent-[#2F855A]"
                      />
                    </label>

                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={handleDuplicateSelectedPlacement}
                        className="min-h-[38px] px-2.5 rounded-xl bg-white border border-[#DCE5D9] hover:bg-[#EEF3EC] text-[#1C2420] text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                      >
                        <Copy className="w-3.5 h-3.5 text-[#2F855A]" />
                        <span>Nhân bản</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeletePlacement(selectedPlacement.id)}
                        className="min-h-[38px] px-2.5 rounded-xl bg-white border border-[#F3D2CA] hover:bg-[#FEF6F4] text-[#8C3B2B] text-xs font-semibold inline-flex items-center justify-center gap-1.5"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Xóa ký này</span>
                      </button>
                    </div>
                  </div>
                ) : (
                  <label className="block space-y-1">
                    <div className="flex justify-between text-xs text-[#56655C]">
                      <span>Cỡ mặc định khi chèn mới</span>
                      <span className="font-mono tabular-nums">{Math.round(sigWidthNorm * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0.1}
                      max={0.55}
                      step={0.02}
                      value={sigWidthNorm}
                      onChange={(e) => setSigWidthNorm(Number(e.target.value))}
                      className="w-full accent-[#2F855A]"
                    />
                  </label>
                )}

                {(sigPlacements.length > 0 || sigPlacementsHistory.canUndo || sigPlacementsHistory.canRedo) && (
                  <div className="space-y-2 pt-2 border-t border-[#EEF3EC]">
                    <div className="flex items-center justify-between text-xs text-[#56655C] tabular-nums">
                      <span>Đã đặt {sigPlacements.length} vị trí ký</span>
                      {sigPlacements.length > 0 && (
                        <button
                          type="button"
                          onClick={() => {
                            setSigPlacements([]);
                            setSelectedPlacementId(null);
                          }}
                          className="font-semibold text-[#8C3B2B] hover:underline"
                        >
                          Xóa hết
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={!sigPlacementsHistory.canUndo}
                        onClick={sigPlacementsHistory.undo}
                        title="Hoàn tác (Ctrl+Z)"
                        className="min-h-[38px] rounded-xl border border-[#DCE5D9] text-xs font-semibold text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 inline-flex items-center justify-center gap-1.5"
                      >
                        <Undo2 className="w-3.5 h-3.5" />
                        <span>Hoàn tác</span>
                      </button>
                      <button
                        type="button"
                        disabled={!sigPlacementsHistory.canRedo}
                        onClick={sigPlacementsHistory.redo}
                        title="Làm lại (Ctrl+Y)"
                        className="min-h-[38px] rounded-xl border border-[#DCE5D9] text-xs font-semibold text-[#1C2420] hover:bg-[#EEF3EC] disabled:opacity-35 inline-flex items-center justify-center gap-1.5"
                      >
                        <Redo2 className="w-3.5 h-3.5" />
                        <span>Làm lại</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* WATERMARK */}
          {toolId === 'watermark' && singlePdf && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-6 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-[#1C2420] truncate">{singlePdf.name}</span>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold shrink-0"
                  >
                    Đổi tệp
                  </button>
                </div>

                <label className="block space-y-1.5">
                  <span className="text-xs font-semibold text-[#56655C]">Nội dung đóng dấu (hỗ trợ tiếng Việt)</span>
                  <input
                    type="text"
                    value={wmText}
                    onChange={(e) => setWmText(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-[#DCE5D9] px-3.5 text-sm font-bold text-[#1C2420]"
                  />
                </label>

                <div className="flex flex-wrap gap-2">
                  {['BẢN SAO', 'TÀI LIỆU MẬT', 'ĐÃ KIỂM DUYỆT', 'CHỈ DÙNG NỘI BỘ'].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setWmText(preset)}
                      className="min-h-[36px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold text-[#1C2420] hover:bg-[#E2EAE0]"
                    >
                      {preset}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <label className="block space-y-1">
                    <div className="flex justify-between text-xs text-[#56655C]">
                      <span>Độ mờ</span>
                      <span className="font-mono tabular-nums">{Math.round(wmOpacity * 100)}%</span>
                    </div>
                    <input
                      type="range"
                      min={0.08}
                      max={0.65}
                      step={0.02}
                      value={wmOpacity}
                      onChange={(e) => setWmOpacity(Number(e.target.value))}
                      className="w-full accent-[#2F855A]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <div className="flex justify-between text-xs text-[#56655C]">
                      <span>Cỡ chữ</span>
                      <span className="font-mono tabular-nums">{wmFontSize}px</span>
                    </div>
                    <input
                      type="range"
                      min={20}
                      max={80}
                      value={wmFontSize}
                      onChange={(e) => setWmFontSize(Number(e.target.value))}
                      className="w-full accent-[#2F855A]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <div className="flex justify-between text-xs text-[#56655C]">
                      <span>Góc xoay</span>
                      <span className="font-mono tabular-nums">{wmAngle}°</span>
                    </div>
                    <input
                      type="range"
                      min={-60}
                      max={60}
                      step={5}
                      value={wmAngle}
                      onChange={(e) => setWmAngle(Number(e.target.value))}
                      className="w-full accent-[#2F855A]"
                    />
                  </label>
                </div>

                <div className="flex items-center justify-between flex-wrap gap-3">
                  <div className="flex items-center gap-2">
                    {[
                      { c: '#2F855A', n: 'Xanh tre' },
                      { c: '#B91C1C', n: 'Đỏ dấu' },
                      { c: '#1C2420', n: 'Xám đen' },
                    ].map((col) => (
                      <button
                        key={col.c}
                        type="button"
                        onClick={() => setWmColor(col.c)}
                        className={`min-h-[38px] px-3 rounded-xl text-xs font-semibold border ${
                          wmColor === col.c ? 'border-[#1C2420] bg-[#EEF3EC]' : 'border-[#E2EAE0]'
                        }`}
                      >
                        <span className="inline-block w-2.5 h-2.5 rounded-full mr-1.5" style={{ backgroundColor: col.c }} />
                        {col.n}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setWmTiled((t) => !t)}
                    className={`min-h-[38px] px-3.5 rounded-xl text-xs font-semibold ${
                      wmTiled ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420]'
                    }`}
                  >
                    {wmTiled ? 'Lặp kín trang: Bật' : 'Lặp kín trang: Tắt'}
                  </button>
                </div>
              </div>

              <div className="lg:col-span-6">
                {renderLivePageFrame({
                  title: 'Xem trực tiếp dấu chìm trên trang thật',
                  overlayNode: (
                    <div
                      className="pointer-events-none absolute inset-0 overflow-hidden"
                      style={{ opacity: wmOpacity, color: wmColor }}
                    >
                      {wmTiled ? (
                        <div className="w-full h-full grid grid-cols-2 grid-rows-3 place-items-center p-2">
                          {Array.from({ length: 6 }).map((_, idx) => (
                            <span
                              key={idx}
                              style={{
                                transform: `rotate(${wmAngle}deg)`,
                                fontSize: `${Math.max(11, Math.min(22, wmFontSize * 0.34))}px`,
                              }}
                              className="font-extrabold whitespace-nowrap select-none"
                            >
                              {wmText || 'BẢN SAO'}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <span
                            style={{
                              transform: `rotate(${wmAngle}deg)`,
                              fontSize: `${Math.max(14, Math.min(38, wmFontSize * 0.56))}px`,
                            }}
                            className="font-extrabold whitespace-nowrap select-none"
                          >
                            {wmText || 'BẢN SAO'}
                          </span>
                        </div>
                      )}
                    </div>
                  ),
                })}
              </div>
            </div>
          )}

          {/* PAGE NUMBERS */}
          {toolId === 'page-numbers' && singlePdf && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-6 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-[#1C2420] truncate">
                    {singlePdf.name} · {singlePdf.pageCount} trang
                  </span>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold shrink-0"
                  >
                    Đổi tệp
                  </button>
                </div>
                <div className="space-y-4">
                  <div>
                    <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Kiểu hiển thị</span>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'number', label: '1, 2, 3' },
                          { id: 'of-total', label: '1 / 5' },
                          { id: 'trang', label: 'Trang 1 / 5' },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setPnFormat(f.id)}
                          className={`min-h-[42px] rounded-xl text-xs font-semibold ${
                            pnFormat === f.id ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC]'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Vị trí đánh số</span>
                    <div className="grid grid-cols-2 gap-2">
                      {(
                        [
                          { id: 'bottom-center', label: 'Giữa dưới' },
                          { id: 'bottom-right', label: 'Phải dưới' },
                          { id: 'bottom-left', label: 'Trái dưới' },
                          { id: 'top-right', label: 'Phải trên' },
                        ] as const
                      ).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setPnPosition(p.id)}
                          className={`min-h-[40px] rounded-xl text-xs font-semibold ${
                            pnPosition === p.id ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC]'
                          }`}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-[#56655C]">Bắt đầu từ số</span>
                    <input
                      type="number"
                      min={1}
                      value={pnStart}
                      onChange={(e) => setPnStart(Math.max(1, Number(e.target.value) || 1))}
                      className="w-full min-h-[42px] rounded-xl border border-[#DCE5D9] px-3 text-sm font-mono"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-[#56655C]">Cỡ chữ (pt)</span>
                    <input
                      type="number"
                      min={9}
                      max={28}
                      value={pnFontSize}
                      onChange={(e) => setPnFontSize(Math.max(9, Number(e.target.value) || 13))}
                      className="w-full min-h-[42px] rounded-xl border border-[#DCE5D9] px-3 text-sm font-mono"
                    />
                  </label>
                </div>
              </div>

              <div className="lg:col-span-6">
                {renderLivePageFrame({
                  title: 'Xem trực tiếp vị trí số trang',
                  overlayNode: (() => {
                    const displayNum = pnStart + livePageNum - 1;
                    const totalNum = pnStart + singlePdf.pageCount - 1;
                    const label =
                      pnFormat === 'number'
                        ? String(displayNum)
                        : pnFormat === 'of-total'
                        ? `${displayNum} / ${totalNum}`
                        : `Trang ${displayNum} / ${totalNum}`;
                    const posClass =
                      pnPosition === 'bottom-center'
                        ? 'bottom-2.5 left-1/2 -translate-x-1/2'
                        : pnPosition === 'bottom-right'
                        ? 'bottom-2.5 right-3'
                        : pnPosition === 'bottom-left'
                        ? 'bottom-2.5 left-3'
                        : 'top-2.5 right-3';
                    return (
                      <span
                        style={{ fontSize: `${Math.max(9, Math.min(18, Math.round(pnFontSize * 0.8)))}px` }}
                        className={`pointer-events-none absolute ${posClass} px-2 py-0.5 rounded bg-white/90 border border-[#2F855A]/45 text-[#1C2420] font-semibold font-mono tabular-nums shadow-xs whitespace-nowrap`}
                      >
                        {label}
                      </span>
                    );
                  })(),
                })}
              </div>
            </div>
          )}

          {/* OCR */}
          {toolId === 'ocr' && ocrSourceUrl && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              <div className="lg:col-span-5 bg-white border border-[#E2EAE0] rounded-3xl p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#1C2420]">Ảnh / Trang cần nhận diện</span>
                  <div className="flex items-center gap-1.5">
                    <label
                      htmlFor={galleryInputId}
                      className="cursor-pointer min-h-[34px] px-2.5 rounded-xl bg-[#E6F4EC] text-[#1C2420] text-xs font-semibold inline-flex items-center gap-1"
                    >
                      <ImagePlus className="w-3.5 h-3.5 text-[#2F855A]" />
                      <span>Thư viện ảnh</span>
                    </label>
                    <label
                      htmlFor={fileInputId}
                      className="cursor-pointer min-h-[34px] px-2.5 rounded-xl bg-[#EEF3EC] text-[#1C2420] text-xs font-semibold inline-flex items-center"
                    >
                      Đổi tệp
                    </label>
                  </div>
                </div>
                {singlePdf && singlePdf.pageCount > 1 && (
                  <div className="space-y-2 rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0] p-2.5">
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setOcrScope('single')}
                        className={`min-h-[34px] rounded-xl text-xs font-semibold ${
                          ocrScope === 'single' ? 'bg-[#1C2420] text-white' : 'bg-white border border-[#DCE5D9] text-[#1C2420]'
                        }`}
                      >
                        Trang hiện tại (Tr {ocrPdfPage})
                      </button>
                      <button
                        type="button"
                        onClick={() => setOcrScope('all')}
                        className={`min-h-[34px] rounded-xl text-xs font-semibold ${
                          ocrScope === 'all' ? 'bg-[#2F855A] text-white' : 'bg-white border border-[#DCE5D9] text-[#1C2420]'
                        }`}
                      >
                        Toàn bộ ({singlePdf.pageCount} trang)
                      </button>
                    </div>
                    <div className="flex items-center justify-between text-xs px-1">
                      <span className="text-[#56655C]">Xem trước trang PDF:</span>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={ocrPdfPage <= 1}
                          onClick={() => setOcrPdfPage((p) => p - 1)}
                          className="px-2.5 py-1 rounded-lg bg-white border border-[#DCE5D9] disabled:opacity-40"
                        >
                          -
                        </button>
                        <span className="font-mono tabular-nums">
                          {ocrPdfPage}/{singlePdf.pageCount}
                        </span>
                        <button
                          type="button"
                          disabled={ocrPdfPage >= singlePdf.pageCount}
                          onClick={() => setOcrPdfPage((p) => p + 1)}
                          className="px-2.5 py-1 rounded-lg bg-white border border-[#DCE5D9] disabled:opacity-40"
                        >
                          +
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                <img
                  src={ocrSourceUrl}
                  alt="Tài liệu OCR"
                  className="w-full max-h-[380px] object-contain rounded-xl bg-[#FAFBF9] border border-[#E2EAE0]"
                />
                <div>
                  <span className="block text-xs font-semibold text-[#56655C] mb-1.5">Ngôn ngữ nhận diện</span>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        { id: 'vie+eng', label: 'Việt + Anh' },
                        { id: 'vie', label: 'Tiếng Việt' },
                        { id: 'eng', label: 'English' },
                      ] as const
                    ).map((l) => (
                      <button
                        key={l.id}
                        type="button"
                        onClick={() => setOcrLang(l.id)}
                        className={`min-h-[38px] rounded-xl text-xs font-semibold ${
                          ocrLang === l.id ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC]'
                        }`}
                      >
                        {l.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="lg:col-span-7 bg-white border border-[#E2EAE0] rounded-3xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-[#1C2420]">Văn bản đã trích xuất</span>
                  {ocrText && (
                    <div className="flex items-center flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(ocrText);
                          onNotify('Đã sao chép văn bản vào bộ nhớ tạm!');
                        }}
                        className="min-h-[38px] px-3 rounded-xl bg-[#EEF3EC] text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        <span>Sao chép</span>
                      </button>
                      {onSendToNote && (
                        <button
                          type="button"
                          onClick={() =>
                            onSendToNote({
                              title: `OCR · ${singlePdf?.name?.replace(/\.pdf$/i, '') || 'Tài liệu'}`,
                              text: ocrText,
                            })
                          }
                          className="min-h-[38px] px-3 rounded-xl bg-amber-100 hover:bg-amber-200/80 text-amber-900 text-xs font-bold inline-flex items-center gap-1.5"
                        >
                          <NotebookPen className="w-3.5 h-3.5" />
                          <span>Đưa vào Ghi chú</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          const blob = new Blob([ocrText], { type: 'text/plain;charset=utf-8' });
                          downloadBlob(blob, `van-ban-ocr-${Date.now().toString().slice(-4)}.txt`);
                        }}
                        className="min-h-[38px] px-3 rounded-xl bg-[#2F855A] text-white text-xs font-semibold inline-flex items-center gap-1.5"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Tải .TXT</span>
                      </button>
                    </div>
                  )}
                </div>
                <textarea
                  value={ocrText}
                  onChange={(e) => setOcrText(e.target.value)}
                  rows={12}
                  placeholder="Nhấn nút 'Bắt đầu nhận diện chữ OCR' bên dưới để trích xuất nội dung từ tài liệu..."
                  className="w-full rounded-2xl border border-[#DCE5D9] p-3.5 text-sm leading-relaxed text-[#1C2420] focus:outline-none focus:border-[#2F855A]"
                />
                {ocrStatus && <div className="text-xs font-semibold text-[#2F855A]">{ocrStatus}</div>}
              </div>
            </div>
          )}

          {/* NEXT TOOL BUTTON (Bấm vào mới mở Ma trận công cụ tiếp theo) */}
          {canChainNextPdf && (
            <button
              type="button"
              disabled={processing || loadingInput}
              onClick={openNextToolMatrix}
              className="w-full min-h-[54px] px-5 rounded-2xl bg-white border border-[#DCE5D9] hover:border-[#2F855A] hover:bg-[#F7FBF8] active:scale-[0.99] text-[#1C2420] font-bold text-sm transition-all disabled:opacity-50 flex items-center justify-between gap-3 shadow-2xs"
            >
              <span className="inline-flex items-center gap-3 min-w-0">
                <span className="w-9 h-9 rounded-xl bg-[#E6F4EC] text-[#2F855A] flex items-center justify-center shrink-0">
                  {chainingToolId ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <LayoutGrid className="w-4 h-4" />
                  )}
                </span>
                <span className="truncate">
                  {chainingToolId
                    ? `Đang chuyển sang ${PDF24_TOOLS.find((t) => t.id === chainingToolId)?.title ?? 'công cụ tiếp theo'}...`
                    : 'Công cụ tiếp theo'}
                </span>
              </span>
              <ArrowRight className="w-4 h-4 text-[#2F855A] shrink-0" />
            </button>
          )}

          {/* BOTTOM OF PAGE: EXPORT PDF BAR (Cuối trang là Xuất PDF) */}
          <div className="bg-white border border-[#2F855A]/35 rounded-3xl p-4 sm:p-5 space-y-3 shadow-xs">
            {(canChainNextPdf || toolId === 'split' || toolId === 'extract-pages') && (
              <div className="flex flex-col sm:flex-row sm:items-center gap-2">
                <label className="text-xs font-bold text-[#56655C] whitespace-nowrap shrink-0">
                  {toolId === 'split' && activeSplitGroups.length > 1
                    ? 'Tiền tố tên các tệp tách (tuỳ chọn):'
                    : 'Tên tệp xuất PDF (tuỳ chọn):'}
                </label>
                <input
                  type="text"
                  value={customExportName}
                  onChange={(e) => setCustomExportName(e.target.value)}
                  placeholder={
                    singlePdf
                      ? `${singlePdf.name.replace(/\.pdf$/i, '')}-${toolId}`
                      : `PandaPDF-${toolId}`
                  }
                  className="flex-1 min-h-[40px] rounded-xl border border-[#DCE5D9] bg-[#FAFBF9] px-3 text-xs sm:text-sm font-semibold text-[#1C2420] focus:outline-none focus:border-[#2F855A]"
                />
              </div>
            )}

            <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-between gap-2.5">
              <button
                type="button"
                disabled={processing}
                onClick={handleResetToStep1}
                className="min-h-[46px] px-4 rounded-xl border border-[#DCE5D9] bg-[#F7F9F5] text-[#1C2420] text-xs sm:text-sm font-bold hover:bg-[#EEF3EC] disabled:opacity-45 inline-flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-4 h-4 shrink-0" />
                <span>{toolId === 'images-to-pdf' ? 'Chọn lại ảnh' : 'Chọn tệp khác'}</span>
              </button>

              <div className="hidden md:block text-xs text-[#56655C] text-center px-2">
                {processing ? (
                  <span className="font-semibold text-[#2F855A] font-mono tabular-nums">
                    Đang xử lý... {progress > 0 ? `${progress}%` : ''}
                  </span>
                ) : (
                  <span>Chỉnh sửa trực tiếp &amp; Xuất tệp ngay trên thiết bị</span>
                )}
              </div>

              <button
                type="button"
                disabled={processing}
                onClick={handleExecuteTool}
                className="min-h-[48px] px-6 rounded-xl bg-[#2F855A] text-white text-sm font-bold hover:bg-[#246A47] active:scale-[0.98] transition-all disabled:opacity-50 inline-flex items-center justify-center gap-2 whitespace-nowrap shrink-0 shadow-xs"
              >
                {processing && !chainingToolId ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : toolId === 'split' && activeSplitGroups.length > 1 ? (
                  <Scissors className="w-4 h-4 shrink-0" />
                ) : (
                  <Download className="w-4 h-4 shrink-0" />
                )}
                <span>
                  {processing && !chainingToolId
                    ? `Đang xử lý${progress > 0 ? ` ${progress}%` : '...'}`
                    : toolId === 'ocr'
                    ? singlePdf && ocrScope === 'all' && singlePdf.pageCount > 1
                      ? `Nhận diện toàn bộ ${singlePdf.pageCount} trang`
                      : 'Bắt đầu nhận diện chữ OCR'
                    : toolId === 'pdf-to-images'
                    ? 'Xuất hình ảnh'
                    : toolId === 'extract-images'
                    ? 'Trích xuất hình ảnh'
                    : toolId === 'split' && activeSplitGroups.length > 1
                    ? `Tách thành ${activeSplitGroups.length} tệp PDF`
                    : toolId === 'extract-pages' && extractAsSeparateZip
                    ? `Xuất ${selectedPages.length || ''} tệp PDF riêng lẻ`
                    : toolId === 'protect'
                    ? 'Khóa & Xuất PDF'
                    : toolId === 'unlock'
                    ? 'Mở khóa & Xuất PDF'
                    : 'Xuất PDF ngay'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Step 3 Result Output Card (Completion Screen + Next-Tool Chaining) */}
      {hasResult && (
        <div className="bg-white border border-[#2F855A]/40 rounded-3xl p-5 sm:p-6 space-y-5">
          <div className="flex flex-col sm:flex-row items-center gap-5">
            <div className="w-24 h-24 rounded-2xl overflow-hidden bg-[#F7F9F5] border border-[#E2EAE0] shrink-0">
              <PandaImage
                src={PANDA_ASSETS.celebration}
                alt="Xử lý PDF thành công"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="flex-1 text-center sm:text-left space-y-1 min-w-0">
              <div className="text-xs font-bold uppercase tracking-wide text-[#2F855A]">
                {exportedPdfs.length > 0
                  ? `Đã tách thành ${exportedPdfs.length} tệp PDF thành công`
                  : 'Đã xuất tệp thành công'}
              </div>
              <div className="text-base font-extrabold text-[#1C2420] truncate">{resultName}</div>
              <div className="text-xs text-[#56655C] font-mono tabular-nums">{resultMeta}</div>
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => downloadBlob((resultBlob || exportedZip)!, resultName)}
                  className="min-h-[44px] px-4 rounded-xl bg-[#2F855A] text-white text-xs font-bold hover:bg-[#246A47] inline-flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4" />
                  <span>{exportedZip ? 'Tải tất cả (.ZIP)' : 'Tải lại PDF'}</span>
                </button>
                {exportedPdfs.length > 0 && (
                  <button
                    type="button"
                    disabled={savingAllSplitPdfs}
                    onClick={handleSaveAllSplitPdfsToLibrary}
                    className="min-h-[44px] px-4 rounded-xl bg-[#E6F4EC] border border-[#B8D7C4] text-[#246A47] text-xs font-bold hover:bg-[#D5ECDF] disabled:opacity-50 inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {savingAllSplitPdfs ? (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    ) : (
                      <Save className="w-4 h-4 text-[#2F855A]" />
                    )}
                    <span>
                      {savingAllSplitPdfs
                        ? 'Đang lưu vào Thư viện...'
                        : `Lưu cả ${exportedPdfs.length} tệp vào Thư viện`}
                    </span>
                  </button>
                )}
                {resultBlob && (
                  <>
                    {onOpenToolWithDoc && (
                      <button
                        type="button"
                        onClick={openNextToolMatrix}
                        className="min-h-[44px] px-4 rounded-xl bg-[#E6F4EC] border border-[#B8D7C4] text-[#246A47] text-xs font-bold hover:bg-[#D5ECDF] inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <LayoutGrid className="w-4 h-4 text-[#2F855A]" />
                        <span>Công cụ tiếp theo</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        setPendingReview({
                          blob: resultBlob,
                          filename: resultName,
                          extraNote: resultMeta,
                          password: toolId === 'protect' ? password : undefined,
                        })
                      }
                      className="min-h-[44px] px-4 rounded-xl bg-[#EEF3EC] text-[#1C2420] text-xs font-semibold hover:bg-[#E2EAE0] inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Eye className="w-4 h-4 text-[#2F855A]" />
                      <span>Xem toàn bộ trang</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => shareOrDownloadBlob(resultBlob, resultName)}
                      className="min-h-[44px] px-4 rounded-xl border border-[#DCE5D9] text-[#1C2420] text-xs font-semibold hover:bg-[#EEF3EC] inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Share2 className="w-4 h-4 text-[#2F855A]" />
                      <span>Chia sẻ</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>

          {/* Individual Split / Extracted PDF Files List */}
          {exportedPdfs.length > 0 && (
            <div className="pt-4 border-t border-[#EEF3EC] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold uppercase tracking-wide text-[#246A47]">
                  Danh sách {exportedPdfs.length} tệp PDF riêng lẻ
                </span>
                <span className="text-[11px] text-[#56655C]">
                  Bấm tải từng tệp hoặc mở xem trực tiếp
                </span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 max-h-[420px] overflow-y-auto pr-0.5">
                {exportedPdfs.map((item, idx) => {
                  const palette = SPLIT_GROUP_STYLES[idx % SPLIT_GROUP_STYLES.length];
                  return (
                    <div
                      key={item.id}
                      className="rounded-2xl border border-[#E2EAE0] bg-[#FAFBF9] p-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex items-center gap-1.5">
                          <span className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold shrink-0 ${palette.badge}`}>
                            {item.label}
                          </span>
                          <span className="text-xs font-bold text-[#1C2420] truncate" title={item.filename}>
                            {item.filename}
                          </span>
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-[#56655C]">
                          Trang {item.pageRange} · {item.pageCount} trang · {formatBytes(item.sizeBytes)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() =>
                            setPendingReview({
                              blob: item.blob,
                              filename: item.filename,
                              extraNote: `Trang ${item.pageRange} · ${formatBytes(item.sizeBytes)}`,
                            })
                          }
                          aria-label={`Xem ${item.filename}`}
                          title="Xem tệp PDF"
                          className="min-h-[36px] px-2.5 rounded-xl bg-white border border-[#DCE5D9] text-[#1C2420] text-xs font-semibold hover:bg-[#EEF3EC] inline-flex items-center gap-1"
                        >
                          <Eye className="w-3.5 h-3.5 text-[#2F855A]" />
                          <span className="hidden sm:inline">Xem</span>
                        </button>
                        {onOpenToolWithDoc && (
                          <button
                            type="button"
                            onClick={() =>
                              handleStudioChainNextTool(
                                item.blob,
                                item.filename,
                                `Trang ${item.pageRange} · ${formatBytes(item.sizeBytes)}`
                              )
                            }
                            aria-label={`Chuyển ${item.filename} sang công cụ khác`}
                            title="Dùng tiếp với công cụ khác"
                            className="min-h-[36px] px-2.5 rounded-xl bg-white border border-[#DCE5D9] text-[#246A47] text-xs font-semibold hover:bg-[#E6F4EC] inline-flex items-center"
                          >
                            <LayoutGrid className="w-3.5 h-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => downloadBlob(item.blob, item.filename)}
                          className="min-h-[36px] px-3 rounded-xl bg-[#2F855A] text-white text-xs font-bold hover:bg-[#246A47] inline-flex items-center gap-1"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>Tải PDF</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {exportedImages.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 pt-3 border-t border-[#EEF3EC]">
              {exportedImages.map((img, i) => (
                <div key={i} className="rounded-xl border border-[#E2EAE0] p-2 bg-[#FAFBF9] space-y-1.5">
                  <img src={img.dataUrl} alt={img.label || `Trang ${img.pageNumber}`} className="w-full aspect-[3/4] object-contain bg-white rounded-lg" />
                  <button
                    type="button"
                    onClick={() =>
                      downloadBlob(
                        img.blob,
                        `hinh-${i + 1}-tr${img.pageNumber}.${toolId === 'extract-images' || imgOutFormat === 'png' ? 'png' : 'jpg'}`
                      )
                    }
                    className="w-full min-h-[34px] rounded-lg bg-white border border-[#DCE5D9] text-[11px] font-semibold text-[#1C2420] hover:bg-[#EEF3EC] truncate px-1.5"
                  >
                    {img.label || `Tải trang ${img.pageNumber}`}
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Explicit Next / Back Navigation Row */}
          <div className="pt-4 border-t border-[#EEF3EC] flex flex-wrap items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={() => handleGoToToolStep(isBuilderTool ? 1 : 2)}
              className="min-h-[42px] px-4 rounded-xl border border-[#DCE5D9] bg-[#F7F9F5] text-[#1C2420] text-xs font-bold hover:bg-[#EEF3EC] inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <ArrowLeft className="w-4 h-4 text-[#2F855A]" />
              <span>{isBuilderTool ? 'Quay lại sửa nội dung' : 'Quay lại chỉnh sửa trực tiếp'}</span>
            </button>

            <div className="flex flex-wrap items-center gap-2">
              {!isBuilderTool && (
                <button
                  type="button"
                  onClick={handleResetToStep1}
                  className="min-h-[42px] px-4 rounded-xl bg-[#EEF3EC] text-[#1C2420] text-xs font-bold hover:bg-[#E2EAE0] inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <FilePlus2 className="w-4 h-4 text-[#2F855A]" />
                  <span>Xử lý tệp mới</span>
                </button>
              )}
              <button
                type="button"
                onClick={onBack}
                className="min-h-[42px] px-4 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-xs font-semibold hover:bg-[#F7F9F5] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <span>Về {backLabel}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Library Document Picker Modal */}
      {showLibPicker && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-0 sm:p-4"
          onClick={() => setShowLibPicker(false)}
        >
          <div
            className="w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl bg-white p-6 space-y-4 max-h-[82vh] overflow-y-auto animate-sheet-up"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-lg font-extrabold text-[#1C2420]">Chọn tệp từ Thư viện</h3>
            {libraryDocs.length === 0 ? (
              <p className="text-xs text-[#56655C]">Thư viện hiện chưa có tệp nào.</p>
            ) : (
              <div className="divide-y divide-[#EEF3EC]">
                {libraryDocs.map((doc) => (
                  <button
                    key={doc.id}
                    type="button"
                    onClick={() => handlePickFromLibrary(doc)}
                    className="w-full py-3 flex items-center gap-3 text-left hover:bg-[#F7F9F5] rounded-xl px-2"
                  >
                    {doc.thumbnailDataUrl ? (
                      <img src={doc.thumbnailDataUrl} alt={doc.name} className="w-10 aspect-[3/4] object-contain bg-white p-0.5 rounded-lg border border-[#E2EAE0] shrink-0" />
                    ) : (
                      <div className="w-10 aspect-[3/4] rounded-lg bg-[#EEF3EC] shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-[#1C2420] truncate">{doc.name}</div>
                      <div className="text-xs text-[#56655C] font-mono tabular-nums">
                        {doc.pageCount} trang · {formatBytes(doc.sizeBytes)}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Signature Drawing & Image Upload Modal */}
      <SignaturePadModal
        open={showSigPad}
        initialTab={sigPadTab}
        onClose={() => setShowSigPad(false)}
        onSave={(sig) => {
          onSaveSignature(sig);
          setSelectedSigId(sig.id);
          onNotify('Đã lưu chữ ký mới! Bấm "Thêm chữ ký vào trang" để chèn.');
        }}
      />

      {/* Next-Tool Matrix Modal (Ma trận công cụ tiếp theo) */}
      <NextToolMatrixModal
        open={showNextToolMatrix}
        currentToolId={toolId}
        busy={processing}
        onClose={() => {
          setShowNextToolMatrix(false);
          setPendingStudioChain(null);
        }}
        onSelectTool={(nextId) => handleChainToNextTool(nextId)}
      />

      {/* Universal PDF Review Modal Before Exporting (All PDF Tools) */}
      <PdfReviewBeforeExportModal
        pending={pendingReview}
        steps={toolSteps}
        currentStep={isBuilderTool ? 2 : 3}
        backButtonLabel={isBuilderTool ? 'Nội dung' : 'Tùy chỉnh'}
        onStepClick={handleGoToToolStep}
        onCancelBackToEdit={() => setPendingReview(null)}
        onConfirmExport={handleConfirmReviewedPdf}
        currentToolId={toolId}
        onSelectNextTool={onOpenToolWithDoc ? handleSelectNextToolFromReview : undefined}
      />
      {/* Bamboo Panda Progress Overlay while running any PDF tool */}
      <PandaProgressOverlay
        open={processing}
        percent={progress}
        label={ocrStatus || `Đang xử lý ${toolMeta.title.toLowerCase()}`}
      />
    </div>
  );
};

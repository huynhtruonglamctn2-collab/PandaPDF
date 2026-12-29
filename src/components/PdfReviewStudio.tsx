import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Copy,
  Crop,
  Download,
  Edit3,
  EyeOff,
  FileText,
  FlipHorizontal2,
  Highlighter,
  Layers,
  LayoutGrid,
  Loader2,
  PenTool,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Square,
  Stamp,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { loadImageFromUrl } from '../lib/imageProcessing';
import { getPdfPageCount, renderPdfPage, renderPdfThumbnails } from '../lib/pdfEngine';
import {
  CropBox,
  DEFAULT_PHOTO_EDIT,
  FOXIT_STAMPS,
  HIGHLIGHT_COLORS,
  PHOTO_FILTER_PRESETS,
  PagePhotoEdit,
  REVIEW_COLORS,
  ReviewAnnotation,
  ReviewPageSlot,
  ReviewPhotoFilter,
  ReviewTool,
  bakeReviewEditsIntoPdf,
  drawAnnotationOnContext,
  formatStampDate,
  hasAnyPhotoEdit,
  hasAnyReviewChanges,
  preloadSignatureImages,
  renderTransformedPageCanvas,
} from '../lib/pdfReviewEditor';
import { useUndoRedoHotkeys } from '../hooks/useHistoryState';
import { useBackHandler } from '../lib/appBackNav';
import { formatBytes, loadSignatures, saveSignatures } from '../lib/storage';
import { SavedSignature, ToolId } from '../types';
import { NextToolMatrixModal } from './NextToolMatrixModal';
import { PandaProgressBar } from './PandaProgressBar';
import { SignaturePadModal } from './SignaturePadModal';
import { StepFlowBar, StepItem } from './StepFlowBar';

export interface PdfReviewStudioProps {
  open: boolean;
  sourceBlob: Blob | null;
  sourceBuilding?: boolean;
  sourceProgress?: number;
  sourceError?: string | null;
  filename: string;
  onChangeFilename: (next: string) => void;
  extraNote?: string;
  password?: string;
  optionsButtonLabel?: string;
  backEditLabel?: string;
  backButtonLabel?: string;
  steps?: StepItem[];
  currentStep?: number;
  onStepClick?: (stepId: number) => void;
  onBackToEdit: (currentPageIndex?: number) => void;
  onBackToCropOriginal?: (currentPageIndex: number) => void;
  onConfirmExport: (result: {
    blob: Blob;
    cleanFileName: string;
    pageCount: number;
    firstThumb: string;
    wasEdited: boolean;
  }) => Promise<void>;
  currentToolId?: ToolId;
  onSelectNextTool?: (
    nextToolId: ToolId,
    result: {
      blob: Blob;
      cleanFileName: string;
      pageCount: number;
      firstThumb: string;
      wasEdited: boolean;
    }
  ) => Promise<void>;
  /** Optional extra settings content rendered inside the Options / Cỡ giấy slide-up sheet */
  renderExtraOptions?: () => React.ReactNode;
}

type DockMode = 'none' | 'annotate' | 'photo' | 'pages' | 'options';
type PhotoSubTab = 'crop' | 'filter' | 'light';

interface PageHistoryEntry {
  photoEdit: PagePhotoEdit;
  annotations: ReviewAnnotation[];
}

function createInitialSlots(count: number): ReviewPageSlot[] {
  return Array.from({ length: Math.max(1, count) }, (_, i) => ({
    slotId: `slot_${i + 1}_${Date.now()}`,
    sourcePageNumber: i + 1,
    photoEdit: { ...DEFAULT_PHOTO_EDIT },
    annotations: [],
  }));
}

export const PdfReviewStudio: React.FC<PdfReviewStudioProps> = ({
  open,
  sourceBlob,
  sourceBuilding = false,
  sourceProgress = 35,
  sourceError = null,
  filename,
  onChangeFilename,
  extraNote,
  password,
  optionsButtonLabel = 'Tùy chọn',
  backEditLabel = 'Sửa lại bản gốc',
  backButtonLabel = 'Quay lại',
  steps,
  currentStep = 3,
  onStepClick,
  onBackToEdit,
  onBackToCropOriginal,
  onConfirmExport,
  currentToolId,
  onSelectNextTool,
  renderExtraOptions,
}) => {
  const [originalPageCount, setOriginalPageCount] = useState(1);
  const [slots, setSlots] = useState<ReviewPageSlot[]>(() => createInitialSlots(1));
  const [currentIdx, setCurrentIdx] = useState(0);
  const [thumbnails, setThumbnails] = useState<Map<number, string>>(new Map());
  const [rawPageUrl, setRawPageUrl] = useState<string | null>(null);
  const [rawImageEl, setRawImageEl] = useState<HTMLImageElement | null>(null);
  const [loadingPage, setLoadingPage] = useState(false);
  const [renderFailed, setRenderFailed] = useState(false);
  const [zoomed, setZoomed] = useState(false);

  // Dock & tool states
  const [dockMode, setDockMode] = useState<DockMode>('none');
  const [activeTool, setActiveTool] = useState<ReviewTool>('view');
  const [photoSubTab, setPhotoSubTab] = useState<PhotoSubTab>(
    onBackToCropOriginal ? 'crop' : 'filter'
  );

  // Annotation style states
  const [strokeColor, setStrokeColor] = useState('#EF4444');
  const [highlightColor, setHighlightColor] = useState('#FDE047');
  const [strokeWidth, setStrokeWidth] = useState<number>(0.0055);
  const [redactMode, setRedactMode] = useState<'blur' | 'black'>('blur');
  const [textBg, setTextBg] = useState<'none' | 'white' | 'yellow'>('white');
  const [textSize, setTextSize] = useState<number>(0.026);
  const [selectedStampId, setSelectedStampId] = useState<string>(FOXIT_STAMPS[0].id);

  // Signatures
  const [signatures, setSignatures] = useState<SavedSignature[]>(() => loadSignatures());
  const [selectedSigId, setSelectedSigId] = useState<string>(() => loadSignatures()[0]?.id || '');
  const [showSigPad, setShowSigPad] = useState(false);

  // Live drawing / crop / text / selected object states
  const [draftAnn, setDraftAnn] = useState<ReviewAnnotation | null>(null);
  const [pendingTextPos, setPendingTextPos] = useState<{ x: number; y: number } | null>(null);
  const [pendingTextValue, setPendingTextValue] = useState('');
  const [selectedAnnId, setSelectedAnnId] = useState<string | null>(null);
  const [cropDraft, setCropDraft] = useState<CropBox | null>(null);
  const [exporting, setExporting] = useState(false);
  const [showNextToolMatrix, setShowNextToolMatrix] = useState(false);
  const [pendingLeaveAction, setPendingLeaveAction] = useState<
    null | { kind: 'back' } | { kind: 'step'; stepId: number }
  >(null);

  // Per-slot undo/redo stacks
  const [undoMap, setUndoMap] = useState<Record<string, PageHistoryEntry[]>>({});
  const [redoMap, setRedoMap] = useState<Record<string, PageHistoryEntry[]>>({});

  // Refs for 60fps canvas rendering & pointer interaction
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const sigCacheRef = useRef<Map<string, HTMLImageElement>>(new Map());
  const renderSeqRef = useRef(0);
  const touchStartXRef = useRef<number | null>(null);
  const dragModeRef = useRef<
    | null
    | { kind: 'draw' }
    | { kind: 'move-ann'; annId: string; offsetX: number; offsetY: number; moved: boolean }
    | {
        kind: 'crop-handle';
        handle: 'tl' | 'tr' | 'bl' | 'br' | 't' | 'r' | 'b' | 'l' | 'move';
        startX: number;
        startY: number;
        startBox: CropBox;
      }
  >(null);

  const currentSlot = slots[currentIdx] || slots[0];
  const hasEdits = useMemo(
    () => hasAnyReviewChanges(slots, originalPageCount),
    [slots, originalPageCount]
  );

  // Reset modal session cleanly when opened with a new blob
  useEffect(() => {
    if (!open || !sourceBlob) return;
    let cancelled = false;

    setZoomed(false);
    setDockMode('none');
    setActiveTool('view');
    setSelectedAnnId(null);
    setPendingTextPos(null);
    setCropDraft(null);
    setRenderFailed(false);

    (async () => {
      const count = Math.max(1, await getPdfPageCount(sourceBlob).catch(() => 1));
      if (cancelled) return;
      setOriginalPageCount(count);
      setSlots((prev) => {
        // Keep existing edits when only layout/quality changed on the same page count
        if (prev.length === count && prev.some((s) => s.annotations.length > 0 || hasAnyPhotoEdit(s.photoEdit))) {
          return prev;
        }
        return createInitialSlots(count);
      });
      setCurrentIdx((idx) => Math.min(idx, count - 1));

      if (!password) {
        const thumbs = await renderPdfThumbnails(sourceBlob, 150, 40).catch(() => []);
        if (cancelled) return;
        const map = new Map<number, string>();
        for (const t of thumbs) map.set(t.pageNumber, t.dataUrl);
        setThumbnails(map);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [open, sourceBlob, password]);

  // Clear undo/redo when modal closes completely
  useEffect(() => {
    if (!open) {
      setSlots(createInitialSlots(1));
      setUndoMap({});
      setRedoMap({});
      setRawPageUrl(null);
      setRawImageEl(null);
      setCurrentIdx(0);
      setPendingLeaveAction(null);
    }
  }, [open]);

  // Render raw PDF page whenever sourceBlob, active sourcePageNumber, or zoom changes
  useEffect(() => {
    if (!open || !sourceBlob || !currentSlot) return;
    const seq = ++renderSeqRef.current;
    setLoadingPage(true);
    setRenderFailed(false);

    renderPdfPage(sourceBlob, currentSlot.sourcePageNumber, zoomed ? 2.1 : 1.5, password)
      .then(async (res) => {
        if (seq !== renderSeqRef.current) return;
        setRawPageUrl(res.dataUrl);
        const img = await loadImageFromUrl(res.dataUrl);
        if (seq === renderSeqRef.current) {
          setRawImageEl(img);
        }
      })
      .catch(() => {
        if (seq === renderSeqRef.current) {
          setRenderFailed(true);
        }
      })
      .finally(() => {
        if (seq === renderSeqRef.current) {
          setLoadingPage(false);
        }
      });
  }, [open, sourceBlob, currentSlot?.sourcePageNumber, zoomed, password]);

  // Preload signature images into cache for crisp canvas rendering
  useEffect(() => {
    if (!currentSlot) return;
    preloadSignatureImages(currentSlot.annotations, sigCacheRef.current).then(() => {
      // Trigger redraw once images load
      paintCompositeCanvas();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentSlot?.annotations]);

  // Paint composite canvas (transformed base + annotations + draft annotation)
  const paintCompositeCanvas = useCallback(() => {
    const canvas = displayCanvasRef.current;
    const base = baseCanvasRef.current;
    if (!canvas || !base) return;
    if (canvas.width !== base.width || canvas.height !== base.height) {
      canvas.width = base.width;
      canvas.height = base.height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(base, 0, 0);

    if (!currentSlot || activeTool === 'crop') return;

    const allAnns = draftAnn ? [...currentSlot.annotations, draftAnn] : currentSlot.annotations;
    for (const ann of allAnns) {
      drawAnnotationOnContext(ctx, ann, canvas.width, canvas.height, sigCacheRef.current, false);

      // Subtle dashed highlight box on selected placed object
      if (selectedAnnId && ann.id === selectedAnnId) {
        ctx.save();
        ctx.strokeStyle = '#4ADE80';
        ctx.lineWidth = Math.max(2, canvas.width * 0.003);
        ctx.setLineDash([8, 6]);
        if (ann.type === 'signature' || ann.type === 'stamp') {
          ctx.strokeRect(
            ann.x * canvas.width - 4,
            ann.y * canvas.height - 4,
            ann.w * canvas.width + 8,
            ann.h * canvas.height + 8
          );
        } else if (ann.type === 'text') {
          const pxSize = Math.max(12, Math.round(ann.fontSize * canvas.height));
          ctx.font = `700 ${pxSize}px "Be Vietnam Pro", "Plus Jakarta Sans", system-ui, sans-serif`;
          const lines = ann.text.split('\n');
          const maxW = Math.max(...lines.map((l) => ctx.measureText(l).width), pxSize * 2);
          const boxW = maxW + pxSize * 0.9;
          const boxH = lines.length * pxSize * 1.28 + pxSize * 0.56;
          ctx.strokeRect(ann.x * canvas.width - 4, ann.y * canvas.height - 4, boxW + 8, boxH + 8);
        }
        ctx.restore();
      }
    }
  }, [activeTool, currentSlot, draftAnn, selectedAnnId]);

  // Recompute base photo-edited canvas when rawImageEl or photoEdit changes
  useEffect(() => {
    if (!rawImageEl || !currentSlot) return;
    const effectiveEdit: PagePhotoEdit =
      activeTool === 'crop' ? { ...currentSlot.photoEdit, crop: null } : currentSlot.photoEdit;
    baseCanvasRef.current = renderTransformedPageCanvas(rawImageEl, effectiveEdit);
    paintCompositeCanvas();
  }, [rawImageEl, currentSlot?.photoEdit, activeTool, paintCompositeCanvas]);

  // Repaint annotations whenever annotations, draftAnn, or selection changes
  useEffect(() => {
    paintCompositeCanvas();
  }, [paintCompositeCanvas]);

  // History helper: commit change to current slot
  const commitSlotUpdate = useCallback(
    (updater: (slot: ReviewPageSlot) => ReviewPageSlot) => {
      if (!currentSlot) return;
      const sid = currentSlot.slotId;
      const snapshot: PageHistoryEntry = {
        photoEdit: { ...currentSlot.photoEdit, crop: currentSlot.photoEdit.crop ? { ...currentSlot.photoEdit.crop } : null },
        annotations: [...currentSlot.annotations],
      };
      setUndoMap((prev) => ({
        ...prev,
        [sid]: [...(prev[sid] || []).slice(-29), snapshot],
      }));
      setRedoMap((prev) => ({ ...prev, [sid]: [] }));
      setSlots((prev) => prev.map((s, idx) => (idx === currentIdx ? updater(s) : s)));
    },
    [currentIdx, currentSlot]
  );

  // Silent update (for smooth slider dragging without spamming undo stack; pushes once on pointerDown)
  const patchPhotoEditDirect = useCallback(
    (patch: Partial<PagePhotoEdit>) => {
      setSlots((prev) =>
        prev.map((s, idx) =>
          idx === currentIdx ? { ...s, photoEdit: { ...s.photoEdit, ...patch } } : s
        )
      );
    },
    [currentIdx]
  );

  const pushUndoSnapshot = useCallback(() => {
    if (!currentSlot) return;
    const sid = currentSlot.slotId;
    const snapshot: PageHistoryEntry = {
      photoEdit: { ...currentSlot.photoEdit, crop: currentSlot.photoEdit.crop ? { ...currentSlot.photoEdit.crop } : null },
      annotations: [...currentSlot.annotations],
    };
    setUndoMap((prev) => ({
      ...prev,
      [sid]: [...(prev[sid] || []).slice(-29), snapshot],
    }));
    setRedoMap((prev) => ({ ...prev, [sid]: [] }));
  }, [currentSlot]);

  const handleUndo = () => {
    if (!currentSlot) return;
    const stack = undoMap[currentSlot.slotId] || [];
    if (stack.length === 0) return;
    const previous = stack[stack.length - 1];
    const currentSnap: PageHistoryEntry = {
      photoEdit: { ...currentSlot.photoEdit },
      annotations: [...currentSlot.annotations],
    };
    setUndoMap((prev) => ({ ...prev, [currentSlot.slotId]: stack.slice(0, -1) }));
    setRedoMap((prev) => ({
      ...prev,
      [currentSlot.slotId]: [...(prev[currentSlot.slotId] || []), currentSnap],
    }));
    setSlots((prev) =>
      prev.map((s, idx) =>
        idx === currentIdx
          ? { ...s, photoEdit: previous.photoEdit, annotations: previous.annotations }
          : s
      )
    );
    setSelectedAnnId(null);
  };

  const handleRedo = () => {
    if (!currentSlot) return;
    const stack = redoMap[currentSlot.slotId] || [];
    if (stack.length === 0) return;
    const nextEntry = stack[stack.length - 1];
    const currentSnap: PageHistoryEntry = {
      photoEdit: { ...currentSlot.photoEdit },
      annotations: [...currentSlot.annotations],
    };
    setRedoMap((prev) => ({ ...prev, [currentSlot.slotId]: stack.slice(0, -1) }));
    setUndoMap((prev) => ({
      ...prev,
      [currentSlot.slotId]: [...(prev[currentSlot.slotId] || []), currentSnap],
    }));
    setSlots((prev) =>
      prev.map((s, idx) =>
        idx === currentIdx
          ? { ...s, photoEdit: nextEntry.photoEdit, annotations: nextEntry.annotations }
          : s
      )
    );
    setSelectedAnnId(null);
  };

  const canUndo = !!currentSlot && (undoMap[currentSlot.slotId]?.length || 0) > 0;
  const canRedo = !!currentSlot && (redoMap[currentSlot.slotId]?.length || 0) > 0;

  useUndoRedoHotkeys({
    enabled: open && !showSigPad,
    canUndo,
    canRedo,
    onUndo: handleUndo,
    onRedo: handleRedo,
  });

  // Hit-test placed text / signature / stamp for dragging or deletion
  const hitTestMovableAnnotation = (nx: number, ny: number): ReviewAnnotation | null => {
    if (!currentSlot) return null;
    for (let i = currentSlot.annotations.length - 1; i >= 0; i--) {
      const a = currentSlot.annotations[i];
      if (a.type === 'signature' || a.type === 'stamp') {
        if (nx >= a.x && nx <= a.x + a.w && ny >= a.y && ny <= a.y + a.h) {
          return a;
        }
      } else if (a.type === 'text') {
        const estW = Math.min(0.5, Math.max(0.14, a.text.length * a.fontSize * 0.55));
        const estH = Math.max(0.055, a.text.split('\n').length * a.fontSize * 1.45);
        if (nx >= a.x - 0.01 && nx <= a.x + estW && ny >= a.y - 0.01 && ny <= a.y + estH) {
          return a;
        }
      }
    }
    return null;
  };

  const getNormalizedPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width))),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height))),
    };
  };

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!currentSlot || activeTool === 'crop') return;
    e.stopPropagation();
    const pt = getNormalizedPoint(e);

    // Check if tapping an existing movable object (in view/text/signature/stamp mode)
    if (
      activeTool === 'view' ||
      activeTool === 'text' ||
      activeTool === 'signature' ||
      activeTool === 'stamp'
    ) {
      const hit = hitTestMovableAnnotation(pt.x, pt.y);
      if (hit && (hit.type === 'signature' || hit.type === 'stamp' || hit.type === 'text')) {
        e.currentTarget.setPointerCapture(e.pointerId);
        setSelectedAnnId(hit.id);
        pushUndoSnapshot();
        dragModeRef.current = {
          kind: 'move-ann',
          annId: hit.id,
          offsetX: pt.x - hit.x,
          offsetY: pt.y - hit.y,
          moved: false,
        };
        return;
      }
      setSelectedAnnId(null);
    }

    if (activeTool === 'view') return;

    if (activeTool === 'text') {
      setPendingTextPos(pt);
      setPendingTextValue('');
      return;
    }

    if (activeTool === 'signature') {
      const sig = signatures.find((s) => s.id === selectedSigId) || signatures[0];
      if (!sig) {
        setShowSigPad(true);
        return;
      }
      const w = 0.28;
      const h = 0.11;
      const ann: ReviewAnnotation = {
        id: `sig_${Date.now()}`,
        type: 'signature',
        dataUrl: sig.dataUrl,
        x: Math.max(0.02, Math.min(1 - w - 0.02, pt.x - w / 2)),
        y: Math.max(0.02, Math.min(1 - h - 0.02, pt.y - h / 2)),
        w,
        h,
      };
      preloadSignatureImages([ann], sigCacheRef.current).then(() => {
        commitSlotUpdate((s) => ({ ...s, annotations: [...s.annotations, ann] }));
        setSelectedAnnId(ann.id);
      });
      return;
    }

    if (activeTool === 'stamp') {
      const preset = FOXIT_STAMPS.find((s) => s.id === selectedStampId) || FOXIT_STAMPS[0];
      const w = 0.3;
      const h = 0.1;
      const ann: ReviewAnnotation = {
        id: `stamp_${Date.now()}`,
        type: 'stamp',
        label: preset.label,
        subtext: formatStampDate(),
        color: preset.color,
        x: Math.max(0.03, Math.min(1 - w - 0.03, pt.x - w / 2)),
        y: Math.max(0.03, Math.min(1 - h - 0.03, pt.y - h / 2)),
        w,
        h,
      };
      commitSlotUpdate((s) => ({ ...s, annotations: [...s.annotations, ann] }));
      setSelectedAnnId(ann.id);
      return;
    }

    // Drawing tools: pen, highlight, arrow, rect, circle, redact
    e.currentTarget.setPointerCapture(e.pointerId);
    dragModeRef.current = { kind: 'draw' };
    const id = `ann_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`;

    if (activeTool === 'pen') {
      setDraftAnn({
        id,
        type: 'pen',
        color: strokeColor,
        width: strokeWidth,
        points: [pt],
      });
    } else if (activeTool === 'highlight') {
      setDraftAnn({
        id,
        type: 'highlight',
        color: highlightColor,
        width: Math.max(0.024, strokeWidth * 4.5),
        points: [pt],
      });
    } else if (activeTool === 'arrow' || activeTool === 'rect' || activeTool === 'circle') {
      setDraftAnn({
        id,
        type: activeTool,
        color: strokeColor,
        width: strokeWidth,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
      });
    } else if (activeTool === 'redact') {
      setDraftAnn({
        id,
        type: 'redact',
        mode: redactMode,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
      });
    }
  };

  const handleCanvasPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const drag = dragModeRef.current;
    if (!drag) return;
    const pt = getNormalizedPoint(e);

    if (drag.kind === 'move-ann') {
      drag.moved = true;
      setSlots((prev) =>
        prev.map((s, idx) => {
          if (idx !== currentIdx) return s;
          return {
            ...s,
            annotations: s.annotations.map((a) => {
              if (a.id !== drag.annId) return a;
              if (a.type === 'signature' || a.type === 'stamp') {
                return {
                  ...a,
                  x: Math.max(0, Math.min(1 - a.w, pt.x - drag.offsetX)),
                  y: Math.max(0, Math.min(1 - a.h, pt.y - drag.offsetY)),
                };
              }
              if (a.type === 'text') {
                return {
                  ...a,
                  x: Math.max(0.01, Math.min(0.92, pt.x - drag.offsetX)),
                  y: Math.max(0.01, Math.min(0.94, pt.y - drag.offsetY)),
                };
              }
              return a;
            }),
          };
        })
      );
      return;
    }

    if (drag.kind === 'draw') {
      setDraftAnn((prev) => {
        if (!prev) return null;
        if (prev.type === 'pen' || prev.type === 'highlight') {
          const last = prev.points[prev.points.length - 1];
          if (last && Math.hypot(pt.x - last.x, pt.y - last.y) < 0.0025) return prev;
          return { ...prev, points: [...prev.points, pt] };
        }
        if (
          prev.type === 'arrow' ||
          prev.type === 'rect' ||
          prev.type === 'circle' ||
          prev.type === 'redact'
        ) {
          return { ...prev, x2: pt.x, y2: pt.y };
        }
        return prev;
      });
    }
  };

  const handleCanvasPointerUp = () => {
    const drag = dragModeRef.current;
    dragModeRef.current = null;
    if (!drag) return;

    if (drag.kind === 'draw' && draftAnn) {
      let valid = true;
      if (
        draftAnn.type === 'arrow' ||
        draftAnn.type === 'rect' ||
        draftAnn.type === 'circle' ||
        draftAnn.type === 'redact'
      ) {
        if (Math.hypot(draftAnn.x2 - draftAnn.x1, draftAnn.y2 - draftAnn.y1) < 0.012) {
          valid = false;
        }
      }
      if (valid) {
        const finished = draftAnn;
        commitSlotUpdate((s) => ({ ...s, annotations: [...s.annotations, finished] }));
      }
      setDraftAnn(null);
    }
  };

  const handleInsertText = () => {
    const trimmed = pendingTextValue.trim();
    if (!trimmed || !pendingTextPos) {
      setPendingTextPos(null);
      return;
    }
    const ann: ReviewAnnotation = {
      id: `txt_${Date.now()}`,
      type: 'text',
      text: trimmed,
      color: strokeColor === '#FFFFFF' && textBg === 'white' ? '#111827' : strokeColor,
      bg: textBg,
      fontSize: textSize,
      x: Math.min(0.82, Math.max(0.02, pendingTextPos.x)),
      y: Math.min(0.9, Math.max(0.02, pendingTextPos.y)),
    };
    commitSlotUpdate((s) => ({ ...s, annotations: [...s.annotations, ann] }));
    setSelectedAnnId(ann.id);
    setPendingTextPos(null);
    setPendingTextValue('');
  };

  const deleteSelectedAnnotation = () => {
    if (!selectedAnnId) return;
    const idToDelete = selectedAnnId;
    commitSlotUpdate((s) => ({
      ...s,
      annotations: s.annotations.filter((a) => a.id !== idToDelete),
    }));
    setSelectedAnnId(null);
  };

  const resizeSelectedObject = (scaleFactor: number) => {
    if (!selectedAnnId) return;
    commitSlotUpdate((s) => ({
      ...s,
      annotations: s.annotations.map((a) => {
        if (a.id !== selectedAnnId) return a;
        if (a.type === 'signature' || a.type === 'stamp') {
          const nw = Math.max(0.12, Math.min(0.75, a.w * scaleFactor));
          const nh = Math.max(0.05, Math.min(0.45, a.h * scaleFactor));
          return {
            ...a,
            w: nw,
            h: nh,
            x: Math.max(0, Math.min(1 - nw, a.x - (nw - a.w) / 2)),
            y: Math.max(0, Math.min(1 - nh, a.y - (nh - a.h) / 2)),
          };
        }
        if (a.type === 'text') {
          return {
            ...a,
            fontSize: Math.max(0.015, Math.min(0.07, a.fontSize * scaleFactor)),
          };
        }
        return a;
      }),
    }));
  };

  // Crop overlay pointer dragging (supports 4 corners + 4 edges + move)
  const startCropDrag = (
    e: React.PointerEvent,
    handle: 'tl' | 'tr' | 'bl' | 'br' | 't' | 'r' | 'b' | 'l' | 'move'
  ) => {
    if (!cropDraft) return;
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragModeRef.current = {
      kind: 'crop-handle',
      handle,
      startX: e.clientX,
      startY: e.clientY,
      startBox: { ...cropDraft },
    };
  };

  const handleCropPointerMove = (e: React.PointerEvent) => {
    const drag = dragModeRef.current;
    if (!drag || drag.kind !== 'crop-handle' || !displayCanvasRef.current) return;
    const rect = displayCanvasRef.current.getBoundingClientRect();
    const dx = (e.clientX - drag.startX) / Math.max(1, rect.width);
    const dy = (e.clientY - drag.startY) / Math.max(1, rect.height);
    const b = drag.startBox;
    const minSize = 0.14;

    if (drag.handle === 'move') {
      setCropDraft({
        x: Math.max(0, Math.min(1 - b.w, b.x + dx)),
        y: Math.max(0, Math.min(1 - b.h, b.y + dy)),
        w: b.w,
        h: b.h,
      });
    } else if (drag.handle === 't') {
      const ny = Math.max(0, Math.min(b.y + b.h - minSize, b.y + dy));
      setCropDraft({ x: b.x, y: ny, w: b.w, h: b.y + b.h - ny });
    } else if (drag.handle === 'b') {
      const nh = Math.max(minSize, Math.min(1 - b.y, b.h + dy));
      setCropDraft({ x: b.x, y: b.y, w: b.w, h: nh });
    } else if (drag.handle === 'l') {
      const nx = Math.max(0, Math.min(b.x + b.w - minSize, b.x + dx));
      setCropDraft({ x: nx, y: b.y, w: b.x + b.w - nx, h: b.h });
    } else if (drag.handle === 'r') {
      const nw = Math.max(minSize, Math.min(1 - b.x, b.w + dx));
      setCropDraft({ x: b.x, y: b.y, w: nw, h: b.h });
    } else if (drag.handle === 'tl') {
      const nx = Math.max(0, Math.min(b.x + b.w - minSize, b.x + dx));
      const ny = Math.max(0, Math.min(b.y + b.h - minSize, b.y + dy));
      setCropDraft({ x: nx, y: ny, w: b.x + b.w - nx, h: b.y + b.h - ny });
    } else if (drag.handle === 'tr') {
      const ny = Math.max(0, Math.min(b.y + b.h - minSize, b.y + dy));
      const nw = Math.max(minSize, Math.min(1 - b.x, b.w + dx));
      setCropDraft({ x: b.x, y: ny, w: nw, h: b.y + b.h - ny });
    } else if (drag.handle === 'bl') {
      const nx = Math.max(0, Math.min(b.x + b.w - minSize, b.x + dx));
      const nh = Math.max(minSize, Math.min(1 - b.y, b.h + dy));
      setCropDraft({ x: nx, y: b.y, w: b.x + b.w - nx, h: nh });
    } else if (drag.handle === 'br') {
      const nw = Math.max(minSize, Math.min(1 - b.x, b.w + dx));
      const nh = Math.max(minSize, Math.min(1 - b.y, b.h + dy));
      setCropDraft({ x: b.x, y: b.y, w: nw, h: nh });
    }
  };

  const endCropDrag = () => {
    if (dragModeRef.current?.kind === 'crop-handle') {
      dragModeRef.current = null;
    }
  };

  // Page organization actions (Foxit Organize Pages)
  const moveSlot = (dir: -1 | 1) => {
    const target = currentIdx + dir;
    if (target < 0 || target >= slots.length) return;
    setSlots((prev) => {
      const next = [...prev];
      const [item] = next.splice(currentIdx, 1);
      next.splice(target, 0, item);
      return next;
    });
    setCurrentIdx(target);
  };

  const duplicateCurrentSlot = () => {
    if (!currentSlot) return;
    const copy: ReviewPageSlot = {
      slotId: `slot_copy_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      sourcePageNumber: currentSlot.sourcePageNumber,
      photoEdit: {
        ...currentSlot.photoEdit,
        crop: currentSlot.photoEdit.crop ? { ...currentSlot.photoEdit.crop } : null,
      },
      annotations: currentSlot.annotations.map((a) => ({
        ...a,
        id: `${a.id}_c_${Math.random().toString(36).slice(2, 5)}`,
      })),
    };
    setSlots((prev) => {
      const next = [...prev];
      next.splice(currentIdx + 1, 0, copy);
      return next;
    });
    setCurrentIdx(currentIdx + 1);
  };

  const deleteCurrentSlot = () => {
    if (slots.length <= 1) return;
    setSlots((prev) => prev.filter((_, i) => i !== currentIdx));
    setCurrentIdx((idx) => Math.max(0, Math.min(idx, slots.length - 2)));
  };

  // Stage swipe navigation when in view mode
  const handleStageTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (zoomed || activeTool !== 'view' || e.touches.length !== 1) return;
    touchStartXRef.current = e.touches[0].clientX;
  };

  const handleStageTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (zoomed || activeTool !== 'view' || touchStartXRef.current === null) return;
    const delta = e.changedTouches[0].clientX - touchStartXRef.current;
    touchStartXRef.current = null;
    if (Math.abs(delta) > 55) {
      if (delta < 0 && currentIdx < slots.length - 1) setCurrentIdx((i) => i + 1);
      if (delta > 0 && currentIdx > 0) setCurrentIdx((i) => i - 1);
    }
  };

  const cleanFileName = `${(filename.trim() || 'Tai-lieu-PandaPDF').replace(/\.pdf$/i, '')}.pdf`;

  const buildFinalizedPdfPayload = async () => {
    if (!sourceBlob) return null;
    const wasEdited = hasEdits;
    const finalBlob = wasEdited
      ? await bakeReviewEditsIntoPdf(sourceBlob, slots, originalPageCount, password)
      : sourceBlob;

    let firstThumb = thumbnails.get(slots[0]?.sourcePageNumber || 1) || rawPageUrl || '';
    if (wasEdited) {
      try {
        const thumbRender = await renderPdfPage(finalBlob, 1, 0.45, password);
        firstThumb = thumbRender.dataUrl;
      } catch {
        // Keep existing thumbnail fallback
      }
    }

    return {
      blob: finalBlob,
      cleanFileName,
      pageCount: slots.length,
      firstThumb,
      wasEdited,
    };
  };

  const handleConfirmExport = async () => {
    if (!sourceBlob || sourceBuilding || exporting) return;
    setExporting(true);
    try {
      const payload = await buildFinalizedPdfPayload();
      if (!payload) return;
      await onConfirmExport(payload);
    } finally {
      setExporting(false);
    }
  };

  const handleSelectNextTool = async (nextToolId: ToolId) => {
    if (!onSelectNextTool || !sourceBlob || sourceBuilding || exporting) return;
    setExporting(true);
    try {
      const payload = await buildFinalizedPdfPayload();
      if (!payload) return;
      setShowNextToolMatrix(false);
      await onSelectNextTool(nextToolId, payload);
    } finally {
      setExporting(false);
    }
  };

  const openDockMode = (target: DockMode) => {
    setSelectedAnnId(null);
    setPendingTextPos(null);
    if (dockMode === target) {
      setDockMode('none');
      setActiveTool('view');
      setCropDraft(null);
      return;
    }
    setDockMode(target);
    if (target === 'annotate') {
      setCropDraft(null);
      if (activeTool === 'view' || activeTool === 'crop') {
        setActiveTool('pen');
      }
    } else if (target === 'photo') {
      setActiveTool('view');
      setCropDraft(null);
    } else {
      setActiveTool('view');
      setCropDraft(null);
    }
  };

  const isAnnotatingOrEditing = dockMode === 'annotate' || dockMode === 'photo' || activeTool !== 'view';

  const requestBackToEdit = () => {
    if (activeTool === 'crop') {
      setActiveTool('view');
      setCropDraft(null);
      return;
    }
    if (hasEdits) {
      setPendingLeaveAction({ kind: 'back' });
      return;
    }
    onBackToEdit(currentIdx);
  };

  const requestStepJump = (stepId: number) => {
    if (!onStepClick) return;
    if (hasEdits) {
      setPendingLeaveAction({ kind: 'step', stepId });
      return;
    }
    onStepClick(stepId);
  };

  const confirmLeaveNow = () => {
    const action = pendingLeaveAction;
    setPendingLeaveAction(null);
    if (!action) return;
    if (action.kind === 'back') {
      onBackToEdit(currentIdx);
    } else if (action.kind === 'step') {
      onStepClick?.(action.stepId);
    }
  };

  useBackHandler(open && Boolean(pendingLeaveAction), () => setPendingLeaveAction(null), 65);
  useBackHandler(
    open && Boolean(pendingTextPos),
    () => {
      setPendingTextPos(null);
      setPendingTextValue('');
    },
    50
  );
  useBackHandler(
    open && dockMode !== 'none' && activeTool !== 'crop',
    () => {
      setDockMode('none');
      setActiveTool('view');
    },
    45
  );
  useBackHandler(open, requestBackToEdit, 40);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-[#121514] text-white flex flex-col select-none">
      {/* Unified Step Navigation Header: Left = Back Step, Center = File Info, Right = Export PDF */}
      <header className="bg-[#0B0D0C] border-b border-white/10 shrink-0">
        <div className="h-14 px-2.5 sm:px-5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={requestBackToEdit}
              aria-label={activeTool === 'crop' ? 'Hủy cắt khung' : backEditLabel}
              className="min-h-[40px] px-2.5 sm:px-3 rounded-xl bg-white/8 hover:bg-white/15 text-white text-xs font-bold flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap"
            >
              <ArrowLeft className="w-4 h-4 shrink-0" />
              <span>{activeTool === 'crop' ? 'Hủy cắt' : backButtonLabel}</span>
            </button>
            <button
              type="button"
              onClick={() => openDockMode('options')}
              className="text-left min-w-0 py-1 px-1.5 rounded-lg hover:bg-white/8 hidden sm:block"
            >
              <div className="text-sm font-bold text-white truncate max-w-[220px] lg:max-w-[340px]">
                {cleanFileName}
              </div>
              <div className="text-[11px] text-white/60 font-mono tabular-nums truncate">
                Trang {currentIdx + 1}/{slots.length}
                {sourceBlob ? ` · ${formatBytes(sourceBlob.size)}` : ''}
                {hasEdits ? ' · Đã chỉnh sửa' : extraNote ? ` · ${extraNote}` : ''}
              </div>
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {(canUndo || canRedo || isAnnotatingOrEditing) && (
              <>
                <button
                  type="button"
                  disabled={!canUndo}
                  onClick={handleUndo}
                  aria-label="Hoàn tác"
                  title="Hoàn tác"
                  className="min-h-[38px] min-w-[38px] rounded-xl text-white/85 hover:bg-white/10 disabled:opacity-30 flex items-center justify-center"
                >
                  <Undo2 className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={!canRedo}
                  onClick={handleRedo}
                  aria-label="Làm lại"
                  title="Làm lại"
                  className="min-h-[38px] min-w-[38px] rounded-xl text-white/85 hover:bg-white/10 disabled:opacity-30 flex items-center justify-center"
                >
                  <Redo2 className="w-4 h-4" />
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => setZoomed((z) => !z)}
              aria-label={zoomed ? 'Thu nhỏ' : 'Phóng to'}
              title={zoomed ? 'Thu nhỏ' : 'Phóng to'}
              className={`min-h-[38px] min-w-[38px] rounded-xl flex items-center justify-center transition-colors ${
                zoomed ? 'bg-[#2F855A]/30 text-[#4ADE80]' : 'text-white/85 hover:bg-white/10'
              }`}
            >
              {zoomed ? <ZoomOut className="w-4 h-4" /> : <ZoomIn className="w-4 h-4" />}
            </button>

            {activeTool === 'crop' ? (
              <button
                type="button"
                onClick={() => {
                  if (cropDraft) {
                    commitSlotUpdate((s) => ({
                      ...s,
                      photoEdit: { ...s.photoEdit, crop: { ...cropDraft } },
                    }));
                  }
                  setActiveTool('view');
                  setCropDraft(null);
                }}
                className="min-h-[40px] px-3.5 rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-white text-xs font-extrabold inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <Check className="w-4 h-4" />
                <span>Áp dụng</span>
              </button>
            ) : onSelectNextTool ? (
              <button
                type="button"
                disabled={sourceBuilding || exporting || !sourceBlob}
                onClick={() => setShowNextToolMatrix(true)}
                className="min-h-[40px] px-3 sm:px-4 rounded-xl bg-[#2F855A] hover:bg-[#246A47] active:scale-[0.98] disabled:opacity-45 text-white text-xs sm:text-sm font-extrabold inline-flex items-center gap-1.5 whitespace-nowrap transition-all"
              >
                {sourceBuilding || exporting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <LayoutGrid className="w-4 h-4" />
                )}
                <span>Công cụ tiếp theo</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={sourceBuilding || exporting || !sourceBlob}
                onClick={handleConfirmExport}
                className="min-h-[40px] px-3.5 sm:px-4 rounded-xl bg-[#2F855A] hover:bg-[#246A47] active:scale-[0.98] disabled:opacity-45 text-white text-xs sm:text-sm font-extrabold inline-flex items-center gap-1.5 whitespace-nowrap transition-all"
              >
                {sourceBuilding || exporting ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Download className="w-4 h-4" />
                )}
                <span>Xuất PDF</span>
              </button>
            )}
          </div>
        </div>

        {/* Always-Visible Compact 3-Step Indicator */}
        {steps && steps.length > 0 && activeTool !== 'crop' && (
          <div className="px-2.5 sm:px-5 border-t border-white/8 bg-[#0E1110]">
            <StepFlowBar
              steps={steps}
              currentStep={currentStep}
              onStepClick={onStepClick ? requestStepJump : undefined}
              tone="dark"
              compact
            />
          </div>
        )}
      </header>

      {/* Center Single-Frame Interactive PDF/Photo Canvas Stage */}
      <div
        onTouchStart={handleStageTouchStart}
        onTouchEnd={handleStageTouchEnd}
        onClick={() => {
          if (dockMode === 'pages' || dockMode === 'options') setDockMode('none');
          if (activeTool === 'view') setSelectedAnnId(null);
        }}
        className="relative flex-1 min-h-0 w-full overflow-auto flex items-center justify-center p-2.5 sm:p-5 bg-[#141716]"
      >
        {/* Mobile & Desktop Explicit Page Switcher */}
        {slots.length > 1 && activeTool === 'view' && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute top-2.5 left-1/2 -translate-x-1/2 z-10 flex items-center gap-1 rounded-xl bg-black/75 border border-white/15 px-1.5 py-1 backdrop-blur-md"
          >
            <button
              type="button"
              disabled={currentIdx === 0}
              onClick={() => setCurrentIdx((i) => Math.max(0, i - 1))}
              aria-label="Xem trang trước"
              className="min-h-[30px] min-w-[30px] rounded-lg hover:bg-white/15 disabled:opacity-30 text-white flex items-center justify-center"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => openDockMode('pages')}
              className="px-2 text-xs font-mono font-bold tabular-nums text-white whitespace-nowrap"
            >
              Trang {currentIdx + 1} / {slots.length}
            </button>
            <button
              type="button"
              disabled={currentIdx >= slots.length - 1}
              onClick={() => setCurrentIdx((i) => Math.min(slots.length - 1, i + 1))}
              aria-label="Xem trang sau"
              className="min-h-[30px] min-w-[30px] rounded-lg hover:bg-white/15 disabled:opacity-30 text-white flex items-center justify-center"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
        {/* Subtle Desktop Prev/Next Page Arrows */}
        {slots.length > 1 && currentIdx > 0 && activeTool === 'view' && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setCurrentIdx((i) => Math.max(0, i - 1));
            }}
            aria-label="Trang trước"
            className="hidden sm:flex absolute left-4 top-1/2 -translate-y-1/2 z-10 w-11 h-11 rounded-full bg-black/55 hover:bg-black/80 text-white border border-white/15 items-center justify-center"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
        )}

        {slots.length > 1 && currentIdx < slots.length - 1 && activeTool === 'view' && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setCurrentIdx((i) => Math.min(slots.length - 1, i + 1));
            }}
            aria-label="Trang sau"
            className="hidden sm:flex absolute right-4 top-1/2 -translate-y-1/2 z-10 w-11 h-11 rounded-full bg-black/55 hover:bg-black/80 text-white border border-white/15 items-center justify-center"
          >
            <ChevronRight className="w-5 h-5" />
          </button>
        )}

        {sourceError ? (
          <div className="rounded-2xl bg-[#2A1917] border border-[#7F2D22] px-5 py-4 text-sm text-[#FCA5A5] max-w-md text-center">
            {sourceError}
          </div>
        ) : renderFailed ? (
          <div className="rounded-2xl bg-[#1D2120] border border-white/12 p-6 text-center max-w-sm space-y-2">
            <FileText className="w-9 h-9 text-[#4ADE80] mx-auto" />
            <div className="text-sm font-bold text-white">
              Tệp PDF đã sẵn sàng {sourceBlob ? `(${formatBytes(sourceBlob.size)})` : ''}
            </div>
            <p className="text-xs text-white/65">
              Tệp có mã hóa bảo vệ hoặc định dạng đặc biệt nên không hiển thị xem trước trang, bạn vẫn có thể bấm Xuất PDF bên dưới.
            </p>
          </div>
        ) : rawImageEl ? (
          <div className="relative inline-flex items-center justify-center max-w-full max-h-full">
            <canvas
              ref={displayCanvasRef}
              onPointerDown={handleCanvasPointerDown}
              onPointerMove={handleCanvasPointerMove}
              onPointerUp={handleCanvasPointerUp}
              onPointerCancel={handleCanvasPointerUp}
              onDoubleClick={() => {
                if (activeTool === 'view') setZoomed((z) => !z);
              }}
              className={`bg-white shadow-2xl rounded-xs ${
                activeTool !== 'view' && activeTool !== 'crop'
                  ? 'touch-none cursor-crosshair'
                  : 'cursor-default'
              } ${
                zoomed
                  ? 'max-w-none w-[780px] sm:w-[960px] h-auto'
                  : dockMode === 'annotate' || dockMode === 'photo'
                    ? 'max-h-[calc(100dvh-260px)] max-w-full w-auto h-auto object-contain'
                    : 'max-h-[calc(100dvh-155px)] max-w-full w-auto h-auto object-contain'
              }`}
            />

            {/* Interactive 4-Corner Crop Overlay (Camera Photo Editor style) */}
            {activeTool === 'crop' && cropDraft && (
              <div
                onPointerMove={handleCropPointerMove}
                onPointerUp={endCropDrag}
                onPointerCancel={endCropDrag}
                className="absolute inset-0 touch-none"
              >
                {/* Darkened masks outside crop area */}
                <div
                  className="absolute inset-x-0 top-0 bg-black/55 pointer-events-none"
                  style={{ height: `${cropDraft.y * 100}%` }}
                />
                <div
                  className="absolute inset-x-0 bottom-0 bg-black/55 pointer-events-none"
                  style={{ height: `${(1 - cropDraft.y - cropDraft.h) * 100}%` }}
                />
                <div
                  className="absolute left-0 bg-black/55 pointer-events-none"
                  style={{
                    top: `${cropDraft.y * 100}%`,
                    height: `${cropDraft.h * 100}%`,
                    width: `${cropDraft.x * 100}%`,
                  }}
                />
                <div
                  className="absolute right-0 bg-black/55 pointer-events-none"
                  style={{
                    top: `${cropDraft.y * 100}%`,
                    height: `${cropDraft.h * 100}%`,
                    width: `${(1 - cropDraft.x - cropDraft.w) * 100}%`,
                  }}
                />

                {/* Active crop box with rule-of-thirds grid + 4 corner handles */}
                <div
                  onPointerDown={(e) => startCropDrag(e, 'move')}
                  style={{
                    left: `${cropDraft.x * 100}%`,
                    top: `${cropDraft.y * 100}%`,
                    width: `${cropDraft.w * 100}%`,
                    height: `${cropDraft.h * 100}%`,
                  }}
                  className="absolute border-2 border-[#4ADE80] cursor-move"
                >
                  <div className="absolute inset-0 grid grid-cols-3 grid-rows-3 pointer-events-none">
                    {Array.from({ length: 9 }).map((_, i) => (
                      <div key={i} className="border border-white/25" />
                    ))}
                  </div>
                  {(
                    [
                      { id: 'tl', pos: '-top-3.5 -left-3.5 cursor-nwse-resize' },
                      { id: 'tr', pos: '-top-3.5 -right-3.5 cursor-nesw-resize' },
                      { id: 'bl', pos: '-bottom-3.5 -left-3.5 cursor-nesw-resize' },
                      { id: 'br', pos: '-bottom-3.5 -right-3.5 cursor-nwse-resize' },
                    ] as const
                  ).map((h) => (
                    <div
                      key={h.id}
                      onPointerDown={(e) => startCropDrag(e, h.id)}
                      className={`absolute ${h.pos} w-8 h-8 flex items-center justify-center z-10`}
                    >
                      <span className="w-4 h-4 rounded-full bg-[#4ADE80] border-2 border-white shadow-md" />
                    </div>
                  ))}
                  {/* 4 Edge Midpoint Handles (Top, Bottom, Left, Right) */}
                  {(
                    [
                      { id: 't', pos: '-top-3.5 left-1/2 -translate-x-1/2 cursor-ns-resize', bar: 'w-7 h-2' },
                      { id: 'b', pos: '-bottom-3.5 left-1/2 -translate-x-1/2 cursor-ns-resize', bar: 'w-7 h-2' },
                      { id: 'l', pos: '-left-3.5 top-1/2 -translate-y-1/2 cursor-ew-resize', bar: 'w-2 h-7' },
                      { id: 'r', pos: '-right-3.5 top-1/2 -translate-y-1/2 cursor-ew-resize', bar: 'w-2 h-7' },
                    ] as const
                  ).map((h) => (
                    <div
                      key={h.id}
                      onPointerDown={(e) => startCropDrag(e, h.id)}
                      className={`absolute ${h.pos} w-8 h-8 flex items-center justify-center`}
                    >
                      <span className={`${h.bar} rounded-full bg-[#4ADE80] border-2 border-white shadow-md`} />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Selected Placed Object Floating Action Strip (Resize / Delete) */}
            {selectedAnnId && activeTool !== 'crop' && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute top-2.5 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 rounded-xl bg-[#0B0D0C]/92 border border-white/15 px-2 py-1 shadow-xl backdrop-blur-md"
              >
                <button
                  type="button"
                  onClick={() => resizeSelectedObject(0.86)}
                  className="min-h-[32px] px-2 rounded-lg text-xs font-bold text-white hover:bg-white/12 whitespace-nowrap"
                >
                  Thu nhỏ
                </button>
                <button
                  type="button"
                  onClick={() => resizeSelectedObject(1.16)}
                  className="min-h-[32px] px-2 rounded-lg text-xs font-bold text-white hover:bg-white/12 whitespace-nowrap"
                >
                  Phóng to
                </button>
                <button
                  type="button"
                  onClick={deleteSelectedAnnotation}
                  className="min-h-[32px] px-2 rounded-lg text-xs font-bold text-[#FCA5A5] hover:bg-red-500/20 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Xóa</span>
                </button>
              </div>
            )}

            {/* Inline Vietnamese Text Annotation Composer Popover */}
            {pendingTextPos && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute inset-x-3 bottom-3 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 sm:w-96 z-30 rounded-2xl bg-[#1D2120]/98 border border-white/15 p-3.5 shadow-2xl space-y-2.5 backdrop-blur-md"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-white">Chèn chữ / Ghi chú lên trang</span>
                  <button
                    type="button"
                    onClick={() => setPendingTextPos(null)}
                    className="w-7 h-7 rounded-lg text-white/70 hover:bg-white/10 flex items-center justify-center"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <textarea
                  rows={2}
                  autoFocus
                  value={pendingTextValue}
                  onChange={(e) => setPendingTextValue(e.target.value)}
                  placeholder="Nhập ghi chú (hỗ trợ đầy đủ tiếng Việt)..."
                  className="w-full rounded-xl bg-[#121514] border border-white/15 px-3 py-2 text-sm text-white placeholder:text-white/40 focus:outline-none focus:border-[#4ADE80]"
                />
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1">
                    {(
                      [
                        { id: 'white', label: 'Nền trắng' },
                        { id: 'yellow', label: 'Ghi chú' },
                        { id: 'none', label: 'Trong suốt' },
                      ] as const
                    ).map((bg) => (
                      <button
                        key={bg.id}
                        type="button"
                        onClick={() => setTextBg(bg.id)}
                        className={`px-2 py-1 rounded-lg text-[11px] font-semibold ${
                          textBg === bg.id ? 'bg-[#2F855A] text-white' : 'bg-white/8 text-white/75'
                        }`}
                      >
                        {bg.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={handleInsertText}
                    disabled={!pendingTextValue.trim()}
                    className="min-h-[34px] px-3.5 rounded-xl bg-[#2F855A] hover:bg-[#246A47] disabled:opacity-40 text-xs font-bold text-white inline-flex items-center gap-1"
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>Chèn</span>
                  </button>
                </div>
              </div>
            )}

            {(sourceBuilding || loadingPage) && (
              <div className="absolute inset-0 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4">
                <div className="w-full max-w-sm rounded-3xl bg-[#FAFDF9] border border-[#DCE8D8] px-4 py-4 shadow-2xl">
                  <PandaProgressBar
                    percent={sourceBuilding ? Math.max(12, sourceProgress) : 65}
                    label={sourceBuilding ? 'Đang dựng bản PDF' : 'Đang cập nhật trang'}
                    compact
                  />
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="w-full max-w-sm mx-4 rounded-3xl bg-[#FAFDF9] border border-[#DCE8D8] px-4 py-5 shadow-2xl">
            <PandaProgressBar
              percent={Math.max(15, sourceProgress)}
              label="Đang dựng bản xem trước PDF"
              compact
            />
          </div>
        )}
      </div>

      {/* DOCKED CONTEXT PANEL 1: Foxit Reader Annotation Tools (Non-Overlapping) */}
      {dockMode === 'annotate' && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="bg-[#181C1B] border-t border-white/10 px-3 py-2.5 space-y-2.5 shrink-0"
        >
          {/* Row 1: Tool Selector Strip */}
          <div className="max-w-3xl mx-auto flex items-center gap-1.5 overflow-x-auto no-scrollbar">
            {(
              [
                { id: 'pen', label: 'Bút vẽ', icon: PenTool },
                { id: 'highlight', label: 'Dạ quang', icon: Highlighter },
                { id: 'arrow', label: 'Mũi tên', icon: ArrowUpRight },
                { id: 'rect', label: 'Khung', icon: Square },
                { id: 'circle', label: 'Khoanh tròn', icon: Circle },
                { id: 'text', label: 'Chèn chữ', icon: Type },
                { id: 'redact', label: 'Che mờ', icon: EyeOff },
                { id: 'signature', label: 'Ký tên', icon: Edit3 },
                { id: 'stamp', label: 'Con dấu', icon: Stamp },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const active = activeTool === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setActiveTool(t.id);
                    setPendingTextPos(null);
                  }}
                  className={`min-h-[38px] px-2.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 shrink-0 whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-[#2F855A] text-white'
                      : 'bg-white/7 text-white/80 hover:bg-white/14'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {/* Row 2: Contextual Options for Selected Annotation Tool */}
          <div className="max-w-3xl mx-auto flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
            {(activeTool === 'pen' ||
              activeTool === 'arrow' ||
              activeTool === 'rect' ||
              activeTool === 'circle' ||
              activeTool === 'text') && (
              <>
                <div className="flex items-center gap-1.5 shrink-0">
                  {REVIEW_COLORS.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      onClick={() => setStrokeColor(c.hex)}
                      aria-label={c.label}
                      className={`w-6 h-6 rounded-full border-2 transition-transform ${
                        strokeColor === c.hex ? 'border-[#4ADE80] scale-115' : 'border-white/25'
                      }`}
                      style={{ backgroundColor: c.hex }}
                    />
                  ))}
                </div>
                {activeTool === 'text' ? (
                  <div className="flex items-center gap-1 shrink-0">
                    {[
                      { v: 0.02, l: 'Nhỏ' },
                      { v: 0.028, l: 'Vừa' },
                      { v: 0.038, l: 'Lớn' },
                    ].map((s) => (
                      <button
                        key={s.l}
                        type="button"
                        onClick={() => setTextSize(s.v)}
                        className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-bold ${
                          textSize === s.v ? 'bg-white text-[#121514]' : 'bg-white/10 text-white/80'
                        }`}
                      >
                        {s.l}
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="flex items-center gap-1 shrink-0">
                    {[
                      { v: 0.0032, l: 'Mảnh' },
                      { v: 0.0055, l: 'Vừa' },
                      { v: 0.0095, l: 'Đậm' },
                    ].map((w) => (
                      <button
                        key={w.l}
                        type="button"
                        onClick={() => setStrokeWidth(w.v)}
                        className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-bold ${
                          strokeWidth === w.v ? 'bg-white text-[#121514]' : 'bg-white/10 text-white/80'
                        }`}
                      >
                        {w.l}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}

            {activeTool === 'highlight' && (
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] text-white/60 whitespace-nowrap">Màu dạ quang:</span>
                {HIGHLIGHT_COLORS.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    onClick={() => setHighlightColor(c.hex)}
                    aria-label={c.label}
                    className={`w-6 h-6 rounded-full border-2 transition-transform ${
                      highlightColor === c.hex ? 'border-[#4ADE80] scale-115' : 'border-white/25'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  />
                ))}
              </div>
            )}

            {activeTool === 'redact' && (
              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] text-white/60 whitespace-nowrap">Kéo chọn vùng che:</span>
                <button
                  type="button"
                  onClick={() => setRedactMode('blur')}
                  className={`min-h-[30px] px-3 rounded-lg text-[11px] font-bold ${
                    redactMode === 'blur' ? 'bg-white text-[#121514]' : 'bg-white/10 text-white/80'
                  }`}
                >
                  Làm mờ (Mosaic)
                </button>
                <button
                  type="button"
                  onClick={() => setRedactMode('black')}
                  className={`min-h-[30px] px-3 rounded-lg text-[11px] font-bold ${
                    redactMode === 'black' ? 'bg-white text-[#121514]' : 'bg-white/10 text-white/80'
                  }`}
                >
                  Bôi đen
                </button>
              </div>
            )}

            {activeTool === 'signature' && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                <button
                  type="button"
                  onClick={() => setShowSigPad(true)}
                  className="min-h-[32px] px-2.5 rounded-lg bg-[#2F855A] text-white text-[11px] font-bold inline-flex items-center gap-1 shrink-0 whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Ký mới</span>
                </button>
                {signatures.length === 0 ? (
                  <span className="text-[11px] text-white/60 whitespace-nowrap">
                    Tạo chữ ký rồi chạm vào trang để đặt
                  </span>
                ) : (
                  signatures.map((sig) => (
                    <button
                      key={sig.id}
                      type="button"
                      onClick={() => setSelectedSigId(sig.id)}
                      className={`h-8 px-2 rounded-lg bg-white flex items-center justify-center border-2 shrink-0 ${
                        selectedSigId === sig.id ? 'border-[#4ADE80]' : 'border-transparent opacity-75'
                      }`}
                    >
                      <img src={sig.dataUrl} alt={sig.name} className="h-6 max-w-[72px] object-contain" />
                    </button>
                  ))
                )}
              </div>
            )}

            {activeTool === 'stamp' && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                <span className="text-[11px] text-white/60 whitespace-nowrap shrink-0">Chạm trang để đóng:</span>
                {FOXIT_STAMPS.map((st) => (
                  <button
                    key={st.id}
                    type="button"
                    onClick={() => setSelectedStampId(st.id)}
                    className={`min-h-[30px] px-2.5 rounded-lg text-[11px] font-extrabold border shrink-0 whitespace-nowrap ${
                      selectedStampId === st.id
                        ? 'bg-white text-[#121514] border-[#4ADE80]'
                        : 'bg-white/8 text-white/85 border-white/15'
                    }`}
                  >
                    {st.label}
                  </button>
                ))}
              </div>
            )}

            {currentSlot && currentSlot.annotations.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  commitSlotUpdate((s) => ({ ...s, annotations: [] }));
                  setSelectedAnnId(null);
                }}
                className="min-h-[30px] px-2.5 rounded-lg text-[11px] font-semibold text-[#FCA5A5] hover:bg-red-500/15 shrink-0 whitespace-nowrap ml-auto"
              >
                Xóa hết nét
              </button>
            )}
          </div>
        </div>
      )}

      {/* DOCKED CONTEXT PANEL 2: Camera Photo Editor (Crop, Rotate, Filters, Brightness/Sharpness) */}
      {dockMode === 'photo' && currentSlot && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="bg-[#181C1B] border-t border-white/10 px-3 py-2.5 space-y-2.5 shrink-0"
        >
          {/* Sub-tabs for Camera Editor */}
          <div className="max-w-2xl mx-auto flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 bg-white/6 p-1 rounded-xl">
              {(
                [
                  { id: 'crop', label: 'Cắt & Xoay' },
                  { id: 'filter', label: 'Bộ lọc màu' },
                  { id: 'light', label: 'Sáng & Nét' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setPhotoSubTab(tab.id);
                    if (tab.id !== 'crop' && activeTool === 'crop') {
                      setActiveTool('view');
                      setCropDraft(null);
                    }
                  }}
                  className={`min-h-[32px] px-3 rounded-lg text-xs font-bold whitespace-nowrap transition-colors ${
                    photoSubTab === tab.id ? 'bg-[#2F855A] text-white' : 'text-white/75 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {hasAnyPhotoEdit(currentSlot.photoEdit) && (
              <button
                type="button"
                onClick={() => {
                  setActiveTool('view');
                  setCropDraft(null);
                  commitSlotUpdate((s) => ({ ...s, photoEdit: { ...DEFAULT_PHOTO_EDIT } }));
                }}
                className="min-h-[32px] px-2.5 rounded-lg text-[11px] font-semibold text-[#4ADE80] hover:bg-white/8 inline-flex items-center gap-1 whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Đặt lại</span>
              </button>
            )}
          </div>

          {/* Sub-tab content */}
          <div className="max-w-2xl mx-auto">
            {photoSubTab === 'crop' && (
              <div className="flex items-center justify-center gap-2 flex-wrap">
                {activeTool === 'crop' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTool('view');
                        setCropDraft(null);
                      }}
                      className="min-h-[38px] px-4 rounded-xl bg-white/10 text-xs font-bold text-white"
                    >
                      Hủy cắt
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (cropDraft) {
                          commitSlotUpdate((s) => ({
                            ...s,
                            photoEdit: { ...s.photoEdit, crop: { ...cropDraft } },
                          }));
                        }
                        setActiveTool('view');
                        setCropDraft(null);
                      }}
                      className="min-h-[38px] px-4 rounded-xl bg-[#2F855A] text-xs font-bold text-white inline-flex items-center gap-1.5"
                    >
                      <Check className="w-4 h-4" />
                      <span>Áp dụng cắt khung</span>
                    </button>
                  </>
                ) : (
                  <>
                    {onBackToCropOriginal && (
                      <button
                        type="button"
                        onClick={() => onBackToCropOriginal(currentSlot.sourcePageNumber - 1)}
                        className="min-h-[38px] px-3.5 rounded-xl bg-[#2F855A]/25 border border-[#4ADE80]/45 hover:bg-[#2F855A]/40 text-xs font-bold text-[#86EFAC] inline-flex items-center gap-1.5 whitespace-nowrap"
                      >
                        <Crop className="w-4 h-4 text-[#4ADE80]" />
                        <span>Sửa mép ảnh gốc (4 góc)</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTool('crop');
                        setCropDraft(
                          currentSlot.photoEdit.crop
                            ? { ...currentSlot.photoEdit.crop }
                            : { x: 0.06, y: 0.06, w: 0.88, h: 0.88 }
                        );
                      }}
                      className="min-h-[38px] px-3.5 rounded-xl bg-white/10 hover:bg-white/16 text-xs font-bold text-white inline-flex items-center gap-1.5"
                    >
                      <Crop className="w-4 h-4 text-[#4ADE80]" />
                      <span>Cắt khung</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitSlotUpdate((s) => ({
                          ...s,
                          photoEdit: {
                            ...s.photoEdit,
                            rotation: (((s.photoEdit.rotation + 90) % 360) as 0 | 90 | 180 | 270),
                          },
                        }))
                      }
                      className="min-h-[38px] px-3.5 rounded-xl bg-white/10 hover:bg-white/16 text-xs font-bold text-white inline-flex items-center gap-1.5"
                    >
                      <RotateCw className="w-4 h-4" />
                      <span>Xoay 90°</span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        commitSlotUpdate((s) => ({
                          ...s,
                          photoEdit: { ...s.photoEdit, flipH: !s.photoEdit.flipH },
                        }))
                      }
                      className={`min-h-[38px] px-3.5 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 ${
                        currentSlot.photoEdit.flipH
                          ? 'bg-[#2F855A] text-white'
                          : 'bg-white/10 hover:bg-white/16 text-white'
                      }`}
                    >
                      <FlipHorizontal2 className="w-4 h-4" />
                      <span>Lật ngang</span>
                    </button>
                  </>
                )}
              </div>
            )}

            {photoSubTab === 'filter' && (
              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
                {PHOTO_FILTER_PRESETS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() =>
                      commitSlotUpdate((s) => ({
                        ...s,
                        photoEdit: { ...s.photoEdit, filter: f.id as ReviewPhotoFilter },
                      }))
                    }
                    className={`min-h-[38px] px-3.5 rounded-xl text-xs font-bold shrink-0 whitespace-nowrap transition-colors ${
                      currentSlot.photoEdit.filter === f.id
                        ? 'bg-[#2F855A] text-white'
                        : 'bg-white/8 text-white/80 hover:bg-white/15'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            )}

            {photoSubTab === 'light' && (
              <div className="grid grid-cols-3 gap-3">
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-white/75">
                    <span>Độ sáng</span>
                    <span className="font-mono tabular-nums">{currentSlot.photoEdit.brightness}</span>
                  </div>
                  <input
                    type="range"
                    min={-40}
                    max={40}
                    value={currentSlot.photoEdit.brightness}
                    onPointerDown={pushUndoSnapshot}
                    onChange={(e) => patchPhotoEditDirect({ brightness: Number(e.target.value) })}
                    className="w-full accent-[#4ADE80]"
                  />
                </label>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-white/75">
                    <span>Tương phản</span>
                    <span className="font-mono tabular-nums">{currentSlot.photoEdit.contrast}</span>
                  </div>
                  <input
                    type="range"
                    min={-40}
                    max={40}
                    value={currentSlot.photoEdit.contrast}
                    onPointerDown={pushUndoSnapshot}
                    onChange={(e) => patchPhotoEditDirect({ contrast: Number(e.target.value) })}
                    className="w-full accent-[#4ADE80]"
                  />
                </label>
                <label className="block space-y-1">
                  <div className="flex justify-between text-[11px] text-white/75">
                    <span>Độ nét</span>
                    <span className="font-mono tabular-nums">{currentSlot.photoEdit.sharpness}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={currentSlot.photoEdit.sharpness}
                    onPointerDown={pushUndoSnapshot}
                    onChange={(e) => patchPhotoEditDirect({ sharpness: Number(e.target.value) })}
                    className="w-full accent-[#4ADE80]"
                  />
                </label>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SLIDE-UP SHEET: Organize Pages (Foxit Organize Pages) */}
      {dockMode === 'pages' && (
        <div
          className="fixed inset-x-0 bottom-[68px] z-30 flex justify-center px-0 sm:px-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="w-full max-w-2xl rounded-t-3xl bg-[#1D2120] border-t border-x border-white/12 p-4 space-y-3 shadow-2xl animate-sheet-up">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h4 className="text-sm font-extrabold text-white">
                Sắp xếp trang ({slots.length}) · Đang chọn trang {currentIdx + 1}
              </h4>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  disabled={currentIdx === 0}
                  onClick={() => moveSlot(-1)}
                  className="min-h-[34px] px-2.5 rounded-lg bg-white/10 text-xs font-semibold disabled:opacity-35 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Đẩy lên</span>
                </button>
                <button
                  type="button"
                  disabled={currentIdx >= slots.length - 1}
                  onClick={() => moveSlot(1)}
                  className="min-h-[34px] px-2.5 rounded-lg bg-white/10 text-xs font-semibold disabled:opacity-35 inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <span>Đẩy xuống</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={duplicateCurrentSlot}
                  className="min-h-[34px] px-2.5 rounded-lg bg-white/10 hover:bg-white/18 text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>Nhân bản</span>
                </button>
                <button
                  type="button"
                  disabled={slots.length <= 1}
                  onClick={deleteCurrentSlot}
                  className="min-h-[34px] px-2.5 rounded-lg bg-red-500/15 text-[#FCA5A5] hover:bg-red-500/25 disabled:opacity-35 text-xs font-semibold inline-flex items-center gap-1"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Xóa</span>
                </button>
                <button
                  type="button"
                  onClick={() => setDockMode('none')}
                  className="min-h-[34px] min-w-[34px] rounded-lg text-white/70 hover:bg-white/10 flex items-center justify-center"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2.5 overflow-x-auto pb-1 no-scrollbar">
              {slots.map((slot, idx) => {
                const thumbUrl = thumbnails.get(slot.sourcePageNumber);
                const editedBadge = slot.annotations.length > 0 || hasAnyPhotoEdit(slot.photoEdit);
                return (
                  <button
                    key={slot.slotId}
                    type="button"
                    onClick={() => setCurrentIdx(idx)}
                    className={`relative shrink-0 w-16 aspect-[3/4] rounded-xl overflow-hidden border-2 bg-white transition-all ${
                      currentIdx === idx
                        ? 'border-[#4ADE80] ring-2 ring-[#4ADE80]/30'
                        : 'border-white/20 opacity-75 hover:opacity-100'
                    }`}
                  >
                    {thumbUrl ? (
                      <img
                        src={thumbUrl}
                        alt={`Trang ${idx + 1}`}
                        className="w-full h-full object-contain bg-white"
                        style={{
                          transform: `rotate(${slot.photoEdit.rotation}deg) scaleX(${
                            slot.photoEdit.flipH ? -1 : 1
                          })`,
                        }}
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs font-bold text-[#1C2420]">
                        {idx + 1}
                      </div>
                    )}
                    <span className="absolute bottom-1 right-1 rounded bg-black/80 text-white text-[10px] font-mono tabular-nums px-1.5 py-0.5">
                      {idx + 1}
                    </span>
                    {editedBadge && (
                      <span className="absolute top-1 left-1 rounded bg-[#2F855A] text-white text-[9px] font-bold px-1">
                        Sửa
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* SLIDE-UP SHEET: File Name, Layout/Quality Options & Back to Original */}
      {dockMode === 'options' && (
        <div
          className="fixed inset-x-0 bottom-[68px] z-30 flex justify-center px-0 sm:px-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="w-full max-w-2xl rounded-t-3xl bg-[#1D2120] border-t border-x border-white/12 p-5 space-y-4 shadow-2xl animate-sheet-up max-h-[68dvh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h4 className="text-sm font-extrabold text-white">Cấu hình tệp PDF</h4>
              <button
                type="button"
                onClick={() => setDockMode('none')}
                className="min-h-[34px] min-w-[34px] rounded-xl text-white/70 hover:bg-white/10 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <label className="block space-y-1.5">
              <span className="text-xs font-semibold text-white/65">Tên tệp PDF</span>
              <input
                type="text"
                value={filename}
                onChange={(e) => onChangeFilename(e.target.value)}
                placeholder="Nhập tên tài liệu..."
                className="w-full min-h-[42px] rounded-xl bg-[#121514] border border-white/15 px-3.5 text-sm text-white placeholder:text-white/35 focus:outline-none focus:border-[#4ADE80]"
              />
            </label>

            {renderExtraOptions?.()}

            <div className="pt-1 border-t border-white/10 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setDockMode('none')}
                className="min-h-[40px] px-5 rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-xs font-bold text-white"
              >
                Đóng bảng cấu hình
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bottom Dock: Tools + Export PDF cleanly placed at the bottom */}
      <footer className="relative z-40 bg-[#0B0D0C] border-t border-white/10 pb-safe shrink-0">
        <div
          className={`max-w-2xl mx-auto h-[64px] grid ${
            onSelectNextTool ? 'grid-cols-5' : 'grid-cols-4'
          } items-center px-1 sm:px-4`}
        >
          <button
            type="button"
            onClick={() => openDockMode('pages')}
            className={`flex flex-col items-center justify-center gap-1 py-2 rounded-xl transition-colors ${
              dockMode === 'pages' ? 'text-[#4ADE80]' : 'text-white/85 hover:text-white'
            }`}
          >
            <Layers className="w-5 h-5" />
            <span className="text-[11px] font-semibold tabular-nums whitespace-nowrap">
              Trang ({currentIdx + 1}/{slots.length})
            </span>
          </button>

          <button
            type="button"
            onClick={() => openDockMode('annotate')}
            className={`flex flex-col items-center justify-center gap-1 py-2 rounded-xl transition-colors ${
              dockMode === 'annotate' ? 'text-[#4ADE80]' : 'text-white/85 hover:text-white'
            }`}
          >
            <PenTool className="w-5 h-5" />
            <span className="text-[11px] font-semibold whitespace-nowrap">Chú thích</span>
          </button>

          <button
            type="button"
            onClick={() => openDockMode('photo')}
            className={`flex flex-col items-center justify-center gap-1 py-2 rounded-xl transition-colors ${
              dockMode === 'photo' ? 'text-[#4ADE80]' : 'text-white/85 hover:text-white'
            }`}
          >
            <Sparkles className="w-5 h-5" />
            <span className="text-[11px] font-semibold whitespace-nowrap">Sửa ảnh</span>
          </button>

          <button
            type="button"
            onClick={() => openDockMode('options')}
            className={`flex flex-col items-center justify-center gap-1 py-2 rounded-xl transition-colors ${
              dockMode === 'options' ? 'text-[#4ADE80]' : 'text-white/85 hover:text-white'
            }`}
          >
            <SlidersHorizontal className="w-5 h-5" />
            <span className="text-[11px] font-semibold whitespace-nowrap">{optionsButtonLabel}</span>
          </button>

          {onSelectNextTool && (
            <button
              type="button"
              disabled={sourceBuilding || exporting || !sourceBlob}
              onClick={handleConfirmExport}
              className="flex flex-col items-center justify-center gap-1 py-2 rounded-xl text-[#4ADE80] hover:bg-[#2F855A]/20 disabled:opacity-40 transition-colors"
            >
              {exporting ? (
                <Loader2 className="w-5 h-5 animate-spin" />
              ) : (
                <Download className="w-5 h-5" />
              )}
              <span className="text-[11px] font-bold whitespace-nowrap">Xuất PDF</span>
            </button>
          )}
        </div>
      </footer>

      {/* Confirm Guard When Stepping Back With Unsaved Review Annotations */}
      {pendingLeaveAction && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setPendingLeaveAction(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-2xl bg-[#1D2120] border border-white/15 p-5 space-y-4 shadow-2xl"
          >
            <div className="space-y-1.5">
              <h4 className="text-base font-extrabold text-white">Quay lại bước trước?</h4>
              <p className="text-xs text-white/75 leading-relaxed">
                Bạn vừa thêm chú thích hoặc chỉnh sửa ở bước xem trước này. Nếu quay lại ngay, các chỉnh sửa chưa xuất PDF sẽ không được giữ lại.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setPendingLeaveAction(null)}
                className="min-h-[42px] rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-white text-xs font-bold"
              >
                Ở lại xuất PDF
              </button>
              <button
                type="button"
                onClick={confirmLeaveNow}
                className="min-h-[42px] rounded-xl bg-white/10 hover:bg-white/18 text-white text-xs font-semibold"
              >
                Vẫn quay lại
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Next-Tool Matrix Modal triggered by top-right 'Công cụ tiếp theo' */}
      {onSelectNextTool && (
        <NextToolMatrixModal
          open={showNextToolMatrix}
          currentToolId={currentToolId}
          busy={sourceBuilding || exporting}
          onClose={() => setShowNextToolMatrix(false)}
          onSelectTool={handleSelectNextTool}
          onExportPdf={handleConfirmExport}
        />
      )}

      {/* Signature Creation Modal (callable right inside Review) */}
      <SignaturePadModal
        open={showSigPad}
        onClose={() => setShowSigPad(false)}
        onSave={(sig) => {
          const next = [sig, ...signatures];
          setSignatures(next);
          saveSignatures(next);
          setSelectedSigId(sig.id);
        }}
      />
    </div>
  );
};

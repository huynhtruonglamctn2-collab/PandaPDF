import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import JSZip from 'jszip';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  BookmarkPlus,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Columns2,
  Copy,
  Crop,
  Download,
  Edit3,
  Eraser,
  Eye,
  FileText,
  FileType,
  Flashlight,
  FolderArchive,
  FolderOpen,
  Grid,
  ImagePlus,
  Layers,
  LayoutGrid,
  Loader2,
  Magnet,
  Maximize2,
  MoreHorizontal,
  NotebookPen,
  Palette,
  Redo2,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScanLine,
  ScanText,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Wand2,
  X,
  ZapOff,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useHistoryState, useUndoRedoHotkeys } from '../hooks/useHistoryState';
import { createWorker } from 'tesseract.js';
import { PANDA_ASSETS, PDF24_TOOLS } from '../constants/assets';
import {
  DEFAULT_CORNERS,
  DEFAULT_INK_LAYER,
  DEFAULT_SCANNER_FLAGS,
  SCAN_ASPECT_PRESETS,
  ScanDetectionMode,
  ScannerPipelineFlags,
  TemporalCornerTracker,
  combineIdCardOnA4,
  combineImagesGridOnA4,
  detectDocumentCornersFromDataUrl,
  detectDocumentCornersWithFrame,
  detectMicroSkewAngle,
  generateFilterThumbnails,
  imageFileToNormalizedDataUrl,
  isImageFile,
  processScanPage,
  refineDocumentCornersHighRes,
  shrinkQuadInward,
  splitBookSpreadPage,
} from '../lib/imageProcessing';
import {
  SUBMIT_PRESETS,
  ScanPageQuality,
  SubmitPresetId,
  assessScanPageQuality,
  getSubmitPreset,
  prewarmCornerSnap,
  snapCropCornerToPaper,
} from '../lib/scanner';
import { dataUrlToDpiJpegBlob, imagesToPdf } from '../lib/pdfEngine';
import { PandaProgressBar, PandaProgressOverlay } from './PandaProgressBar';
import { useBackHandler } from '../lib/appBackNav';
import {
  ACTIVE_DRAFT_ID,
  deleteScanDraft,
  downloadBlob,
  formatBytes,
  formatDateVi,
  getAllNamedScanDrafts,
  loadActiveScanDraft,
  saveScanDraft,
  shareOrDownloadBlob,
} from '../lib/storage';
import {
  CornerPoint,
  DocCategory,
  FilterPreset,
  InkLayerOptions,
  MarginOption,
  PageOrientation,
  PageSizeOption,
  PdfDpiOption,
  SavedDocument,
  ScanAspectPreset,
  ScanDraft,
  ScanEraseStroke,
  ScanMode,
  ScanPage,
  ToolId,
  UserPreferences,
} from '../types';
import { NextToolMatrixModal } from './NextToolMatrixModal';
import { PandaImage } from './PandaImage';
import { PdfExportPreviewModal } from './PdfExportPreviewModal';
import { ScanPagesMatrixModal } from './ScanPagesMatrixModal';
import { StepFlowBar, StepItem } from './StepFlowBar';

interface ScannerWorkspaceProps {
  preferences: UserPreferences;
  onSaveDocument: (doc: SavedDocument) => Promise<void>;
  onOpenToolWithDoc: (tool: ToolId, doc: SavedDocument) => void;
  onSendToNote?: (payload: { title?: string; text?: string; imageDataUrl?: string }) => void;
  onDraftCountChange?: (count: number) => void;
  onNotify: (msg: string) => void;
}

const SCAN_MODES: { id: ScanMode; label: string; hint: string }[] = [
  { id: 'document', label: 'Tài liệu A3/A4', hint: 'Chế độ Tài liệu — ưu tiên vùng chữ/bảng biểu, bắt sát 4 góc & phân biệt bàn/vật thể.' },
  { id: 'screen', label: 'Màn hình / Slide', hint: 'Chế độ Màn hình — bắt chính xác 4 góc máy chiếu, màn hình PC/TV, khử chói & nắn phối cảnh slide.' },
  { id: 'plastic-sleeve', label: 'Bìa bóng / Plastic', hint: 'Tự tắt flash, khử lóa phản xạ đèn trên túi nilon/ép plastic & cứu chữ bị bạc.' },
  { id: 'book', label: 'Sách 2 trang', hint: 'Chụp 1 lần 2 trang mở liền, tự tách đôi thành 2 trang & xóa bóng gáy sách.' },
  { id: 'id-card', label: 'CCCD 2 mặt', hint: 'Chụp mặt trước & mặt sau, tự ghép chuẩn lên 1 trang A4.' },
  { id: 'receipt', label: 'Hóa đơn', hint: 'Tự làm trắng nền và tăng đậm chữ in nhiệt nhỏ.' },
  { id: 'whiteboard', label: 'Bảng trắng', hint: 'Nắn phẳng góc nghiêng và làm sáng sạch mặt bảng.' },
];

type FilterGroup = 'all' | 'color' | 'mono';

const FILTERS: {
  id: FilterPreset;
  label: string;
  desc: string;
  group: Exclude<FilterGroup, 'all'>;
}[] = [
  { id: 'whiten', label: 'Tự làm trắng', desc: 'Xóa bóng mờ, trắng nền giấy, giữ rõ con dấu & chữ ký', group: 'color' },
  { id: 'enhanced-color', label: 'Màu nâng cao', desc: 'Enhanced Color — tăng cường màu sắc, độ tương phản & làm sạch nền tự nhiên', group: 'color' },
  { id: 'shadow-removal', label: 'Xóa bóng đổ', desc: 'Shadow Removal — loại bỏ bóng tay/điện thoại đồng thời giữ trọn màu gốc', group: 'color' },
  { id: 'clahe', label: 'CLAHE cục bộ', desc: 'Tăng tương phản cục bộ cho bản vẽ kỹ thuật, bảng biểu & chữ nhỏ thiếu sáng', group: 'color' },
  { id: 'adaptive-threshold', label: 'Ngưỡng thích ứng', desc: 'Adaptive Threshold (Sauvola) — xử lý nền sáng không đều, chữ nhỏ & bảng siêu nét', group: 'mono' },
  { id: 'denoise', label: 'Khử nhiễu mịn', desc: 'Bilateral Denoising — khử hạt nhiễu thiếu sáng mà vẫn giữ sắc nét chữ nhỏ', group: 'color' },
  { id: 'screen-enhance', label: 'Tối ưu Màn hình', desc: 'Chuyên biệt cho slide máy chiếu & màn hình (giữ chuẩn cả slide nền tối & sáng)', group: 'color' },
  { id: 'anti-glare', label: 'Khử chói bìa bóng', desc: 'Chuyên trị bìa bóng/ép plastic — trừ lóa phản xạ đèn & phục hồi chữ đen, dấu đỏ', group: 'color' },
  { id: 'pro-clean', label: 'Magic Pro · Bảo vệ ảnh', desc: 'Khử bóng bảo vệ ảnh/logo/con dấu lớn + Black-Hat làm đen chữ, giữ rực mực xanh & dấu đỏ', group: 'color' },
  { id: 'no-handwriting', label: 'Xóa chữ viết tay', desc: 'Tẩy sạch ghi chú bút bi xanh/đỏ/highlight viết tay trên đề thi & bản nháp, giữ nguyên chữ in đen', group: 'color' },
  { id: 'no-watermark', label: 'Xóa Watermark mờ', desc: 'Tách & xóa lớp chữ chìm nền nhạt mà vẫn giữ nguyên chữ in đen và hình ảnh rõ nét', group: 'color' },
  { id: 'ink-saver', label: 'Tiết kiệm mực Eco', desc: 'Biến mảng đen đặc lớn thành đường viền rỗng, giữ chữ đen sắc nét để in siêu tiết kiệm mực', group: 'mono' },
  { id: 'magic', label: 'Magic Color Pro', desc: 'Kiểu CamScanner — nền trắng tinh 255, chữ đen đậm, rực dấu đỏ & bút màu', group: 'color' },
  { id: 'ink-layer', label: 'Lớp xanh & đỏ', desc: 'Nhận diện & tách lớp chữ ký bút xanh, dấu đỏ trên nền trắng chữ đen sắc nét', group: 'color' },
  { id: 'stamp-sign', label: 'Rõ dấu & Chữ ký', desc: 'Giữ đủ màu tự nhiên & làm rực dấu đỏ, nét chữ ký bút xanh', group: 'color' },
  { id: 'flat-clean', label: 'Flat Phẳng sạch', desc: 'Kiểu vFlat — san phẳng sáng đều, trắng tinh như máy in', group: 'color' },
  { id: 'vivid-doc', label: 'Màu tài liệu', desc: 'Rực rỡ, giữ chi tiết ảnh & biểu đồ màu sắc nét', group: 'color' },
  { id: 'lighten', label: 'Sáng nhẹ', desc: 'Cứu ảnh chụp thiếu sáng mềm mại, không gắt', group: 'color' },
  { id: 'warm-book', label: 'Sách dịu mắt', desc: 'Kiểu vFlat Book — nền giấy kem ấm chống chói khi đọc', group: 'color' },
  { id: 'bw', label: 'Trắng đen nét', desc: 'Black & White — chữ đen sắc sảo, nền trắng sạch chống răng cưa dấu', group: 'mono' },
  { id: 'bw-eco', label: 'B&W Nhẹ mực', desc: 'Kiểu B&W2 — lọc sạch nhiễu nền, tối ưu khi in giấy', group: 'mono' },
  { id: 'bw-bold', label: 'Đậm chữ hóa đơn', desc: 'Kéo đậm chữ mờ, hóa đơn in nhiệt & nét bút chì nhạt', group: 'mono' },
  { id: 'gray-clean', label: 'Xám xóa nền', desc: 'Kiểu vFlat Gray — xóa bóng nền trắng, chữ xám mượt', group: 'mono' },
  { id: 'grayscale', label: 'Thang xám', desc: 'Grayscale — đen trắng trung thực, giữ chuyển sắc ảnh chân dung', group: 'mono' },
  { id: 'original', label: 'Ảnh gốc', desc: 'Original Color — giữ nguyên màu gốc từ camera chưa qua bộ lọc', group: 'color' },
];

const ALL_FILTER_IDS: FilterPreset[] = FILTERS.map((f) => f.id);

type Quad = [CornerPoint, CornerPoint, CornerPoint, CornerPoint];

const CROP_EDGES: readonly [number, number][] = [
  [0, 1], // Top
  [1, 2], // Right
  [2, 3], // Bottom
  [3, 0], // Left
];

type CropDragTarget =
  | { kind: 'corner'; index: number }
  | { kind: 'edge'; edgeIndex: number; startX: number; startY: number; startCorners: Quad };

const FULL_FRAME_CORNERS: Quad = [
  { x: 0, y: 0 },
  { x: 1, y: 0 },
  { x: 1, y: 1 },
  { x: 0, y: 1 },
];

function lerpPoint(a: CornerPoint, b: CornerPoint, t: number): CornerPoint {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

function cornersDiffer(a: Quad, b: Quad): boolean {
  for (let i = 0; i < 4; i++) {
    if (Math.abs(a[i].x - b[i].x) > 0.002 || Math.abs(a[i].y - b[i].y) > 0.002) {
      return true;
    }
  }
  return false;
}

/**
 * Convert normalized video frame coordinates (0..1) into normalized display coordinates (0..1)
 * when a <video> is rendered with CSS object-fit: cover inside a container.
 */
function mapVideoCornersToCoverDisplay(
  corners: Quad,
  videoW: number,
  videoH: number,
  boxW: number,
  boxH: number
): Quad {
  if (!videoW || !videoH || !boxW || !boxH) return corners;
  const videoAspect = videoW / videoH;
  const boxAspect = boxW / boxH;

  let scaleX = 1;
  let scaleY = 1;
  let offsetX = 0;
  let offsetY = 0;

  if (videoAspect > boxAspect) {
    // Video wider than box -> cropped horizontally
    const renderedW = boxH * videoAspect;
    scaleX = renderedW / boxW;
    offsetX = (renderedW - boxW) / (2 * boxW);
  } else {
    // Video taller than box -> cropped vertically
    const renderedH = boxW / videoAspect;
    scaleY = renderedH / boxH;
    offsetY = (renderedH - boxH) / (2 * boxH);
  }

  return corners.map((pt) => ({
    x: pt.x * scaleX - offsetX,
    y: pt.y * scaleY - offsetY,
  })) as Quad;
}

/**
 * Exact inverse of `mapVideoCornersToCoverDisplay`: converts a user tap point (0..1 on cover-fitted
 * viewfinder) into normalized raw video frame coordinates (0..1) for Tap-to-Select Sheet targeting.
 */
function mapCoverDisplayPointToVideo(
  pt: CornerPoint,
  videoW: number,
  videoH: number,
  boxW: number,
  boxH: number
): CornerPoint {
  if (!videoW || !videoH || !boxW || !boxH) return pt;
  const videoAspect = videoW / videoH;
  const boxAspect = boxW / boxH;

  let scaleX = 1;
  let scaleY = 1;
  let offsetX = 0;
  let offsetY = 0;

  if (videoAspect > boxAspect) {
    const renderedW = boxH * videoAspect;
    scaleX = renderedW / boxW;
    offsetX = (renderedW - boxW) / (2 * boxW);
  } else {
    const renderedH = boxW / videoAspect;
    scaleY = renderedH / boxH;
    offsetY = (renderedH - boxH) / (2 * boxH);
  }

  return {
    x: Math.max(0.06, Math.min(0.94, (pt.x + offsetX) / scaleX)),
    y: Math.max(0.06, Math.min(0.94, (pt.y + offsetY) / scaleY)),
  };
}

export const ScannerWorkspace: React.FC<ScannerWorkspaceProps> = ({
  preferences,
  onSaveDocument,
  onOpenToolWithDoc,
  onSendToNote,
  onDraftCountChange,
  onNotify,
}) => {
  const [mode, setMode] = useState<ScanMode>('document');
  const [pages, setPages] = useState<ScanPage[]>([]);
  const [activeIndex, setActiveIndex] = useState<number>(0);

  // Smart Automation switches
  const [autoCornerCrop, setAutoCornerCrop] = useState(true);
  const [autoWhiten, setAutoWhiten] = useState(true);
  const [autoShutter, setAutoShutter] = useState(false);

  // CCCD 2-side temporary slots
  const [idFrontUrl, setIdFrontUrl] = useState<string | null>(null);
  const [idBackUrl, setIdBackUrl] = useState<string | null>(null);
  const [activeIdSide, setActiveIdSide] = useState<'front' | 'back'>('front');

  // Fullscreen Camera state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [streamTick, setStreamTick] = useState(0);
  const [batchMode, setBatchMode] = useState(true);
  const [cameraMoreOpen, setCameraMoreOpen] = useState(false);
  const [quickReviewIndex, setQuickReviewIndex] = useState<number | null>(null);
  const [pendingCaptureIds, setPendingCaptureIds] = useState<string[]>([]);
  const [badgeBump, setBadgeBump] = useState(false);
  const [cameraFacing, setCameraFacing] = useState<'environment' | 'user'>('environment');
  const [showGrid, setShowGrid] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  const [torchSupported, setTorchSupported] = useState(false);
  const [shutterFlash, setShutterFlash] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [rearLenses, setRearLenses] = useState<{ deviceId: string; label: string }[]>([]);
  const [activeLensId, setActiveLensId] = useState<string | null>(null);
  const [zoomCaps, setZoomCaps] = useState<{ min: number; max: number } | null>(null);
  const [cameraZoom, setCameraZoom] = useState(1);
  const [focusRing, setFocusRing] = useState<{ x: number; y: number; locked: boolean } | null>(null);

  // Live CV Corner Tracking, Temporal Stabilizer & 6-Gate Smart Quality Guard state
  const [cornerDetected, setCornerDetected] = useState(false);
  const [steadyProgress, setSteadyProgress] = useState(0); // 0..100 for auto-capture lock
  const [focusSharp, setFocusSharp] = useState(true);
  const [glareWarning, setGlareWarning] = useState(false);
  const [autoCaptureHint, setAutoCaptureHint] = useState<string>('');
  const [cvFlags, setCvFlags] = useState<ScannerPipelineFlags>(DEFAULT_SCANNER_FLAGS);
  const cvFlagsRef = useRef<ScannerPipelineFlags>(cvFlags);
  cvFlagsRef.current = cvFlags;
  const [selectedSheetSeed, setSelectedSheetSeed] = useState<{
    display: CornerPoint;
    video: CornerPoint;
  } | null>(null);
  const selectedSheetSeedRef = useRef<CornerPoint | null>(null);
  selectedSheetSeedRef.current = selectedSheetSeed?.video ?? null;
  const trackerRef = useRef<TemporalCornerTracker>(new TemporalCornerTracker());
  const [retakePageIndex, setRetakePageIndex] = useState<number | null>(null);
  const retakePageIdRef = useRef<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const videoContainerRef = useRef<HTMLDivElement | null>(null);
  const filmstripRef = useRef<HTMLDivElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scratchCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const focusTimerRef = useRef<number | null>(null);
  const focusLockTimerRef = useRef<number | null>(null);
  const shutterFlashTimerRef = useRef<number | null>(null);
  const badgeBumpTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);
  const cameraReqSeqRef = useRef(0);
  const pagesRef = useRef<ScanPage[]>(pages);
  pagesRef.current = pages;
  const latestCornersByIdRef = useRef<Map<string, Quad>>(new Map());
  const hasAutoLaunchedRef = useRef(false);
  const captureQueueRef = useRef<Promise<void>>(Promise.resolve());

  // 60fps silky smooth corner-tracking refs (zero React re-renders per animation frame)
  const targetVideoCornersRef = useRef<Quad | null>(null);
  const smoothedCornersRef = useRef<Quad | null>(null);
  const renderedDisplayCornersRef = useRef<Quad | null>(null);
  const quadOpacityRef = useRef<number>(0);
  const cornerDetectedRef = useRef<boolean>(false);
  const quadSvgGroupRef = useRef<SVGGElement | null>(null);
  const quadPolyRef = useRef<SVGPolygonElement | null>(null);
  const quadGlowRef = useRef<SVGPolygonElement | null>(null);
  const cornerAccentRefs = useRef<(SVGPathElement | null)[]>([null, null, null, null]);

  // Single-Frame vFlat Review Studio state
  const [studioOpen, setStudioOpen] = useState(false);
  const cameraReturnToStudioRef = useRef(false);
  const cameraStartCountRef = useRef(0);
  const [activeDrawer, setActiveDrawer] = useState<
    'none' | 'filters' | 'more' | 'adjust' | 'pages' | 'rename' | 'ocr'
  >('none');
  const [zoomed, setZoomed] = useState(false);
  const touchStartXRef = useRef<number | null>(null);
  const touchStartYRef = useRef<number | null>(null);
  const touchStartTimeRef = useRef<number>(0);
  const swipeLockedAxisRef = useRef<'x' | 'y' | null>(null);
  const [swipeOffsetX, setSwipeOffsetX] = useState(0);
  const [isSwiping, setIsSwiping] = useState(false);
  const [pageTransitionOffset, setPageTransitionOffset] = useState(0);
  const sheetTabsRef = useRef<HTMLDivElement | null>(null);
  const [importPickerOpen, setImportPickerOpen] = useState(false);

  // Inline OCR inside Review Studio
  const [ocrRunning, setOcrRunning] = useState(false);
  const [ocrProgress, setOcrProgress] = useState(0);
  const [ocrText, setOcrText] = useState('');

  // Edit & Preview state
  const [isCropping, setIsCropping] = useState(false);
  const cropHistory = useHistoryState<Quad>(DEFAULT_CORNERS, 40);
  const draftCorners = cropHistory.state;
  const [scanUndoStack, setScanUndoStack] = useState<{ pages: ScanPage[]; activeIndex: number }[]>([]);
  const [scanRedoStack, setScanRedoStack] = useState<{ pages: ScanPage[]; activeIndex: number }[]>([]);
  const [cropDragTarget, setCropDragTarget] = useState<CropDragTarget | null>(null);
  const cropBoxRef = useRef<HTMLDivElement | null>(null);
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [compareSplit, setCompareSplit] = useState(50); // 0..100 draggable CamScanner split compare
  const [compareOriginalUrl, setCompareOriginalUrl] = useState<string | null>(null);
  const [isErasing, setIsErasing] = useState(false);
  const [eraseBrushSize, setEraseBrushSize] = useState<'sm' | 'md' | 'lg'>('md');
  const [liveEraseStroke, setLiveEraseStroke] = useState<ScanEraseStroke | null>(null);
  const eraserBoxRef = useRef<HTMLDivElement | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportLabel, setExportLabel] = useState('Đang xuất tài liệu');
  const [filterGroup, setFilterGroup] = useState<FilterGroup>('all');
  const [filterApplyScope, setFilterApplyScope] = useState<'current' | 'all'>('current');
  const [filterThumbs, setFilterThumbs] = useState<Partial<Record<FilterPreset, string>>>({});

  // Export preview state
  const [showExportPreview, setShowExportPreview] = useState(false);
  const [docTitle, setDocTitle] = useState(() => {
    const now = new Date();
    const d = String(now.getDate()).padStart(2, '0');
    const m = String(now.getMonth() + 1).padStart(2, '0');
    return `Tai-lieu-scan-${d}-${m}`;
  });
  const [pageSize, setPageSize] = useState<PageSizeOption>(preferences.defaultPageSize);
  const [orientation, setOrientation] = useState<PageOrientation>('portrait');
  const [margin, setMargin] = useState<MarginOption>('fill');
  const [quality, setQuality] = useState<number>(preferences.defaultQuality);
  const [dpi, setDpi] = useState<PdfDpiOption>(preferences.defaultDpi ?? 200);
  const [exportedDoc, setExportedDoc] = useState<SavedDocument | null>(null);
  const [showExportedNextMatrix, setShowExportedNextMatrix] = useState(false);

  // Offline auto-save draft state (IndexedDB — survives tab switches, refreshes & app exits)
  const draftHydratedRef = useRef(false);
  const [draftHydrated, setDraftHydrated] = useState(false);
  const [draftSavedAt, setDraftSavedAt] = useState<number | null>(null);
  const [namedDrafts, setNamedDrafts] = useState<ScanDraft[]>([]);

  const inputUid = useId();
  const galleryInputId = `${inputUid}-gallery`;
  const nativeCameraInputId = `${inputUid}-camera`;
  const deviceFileInputId = `${inputUid}-files`;
  const activePage = pages[activeIndex] ?? null;

  // --- PDF Văn Phòng-inspired review upgrades -------------------------------------------
  const draftCornersRef = useRef<Quad>(draftCorners);
  draftCornersRef.current = draftCorners;
  const activePageIdRef = useRef<string | null>(activePage?.id ?? null);
  activePageIdRef.current = activePage?.id ?? null;
  const [magneticSnap, setMagneticSnap] = useState<boolean>(() => {
    try {
      return localStorage.getItem('panda.scan.magneticSnap') !== '0';
    } catch {
      return true;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('panda.scan.magneticSnap', magneticSnap ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, [magneticSnap]);
  const [snapPulse, setSnapPulse] = useState<{ index: number; at: number } | null>(null);
  useEffect(() => {
    if (!snapPulse) return;
    const t = window.setTimeout(() => setSnapPulse(null), 650);
    return () => window.clearTimeout(t);
  }, [snapPulse]);
  const [matrixOpen, setMatrixOpen] = useState(false);
  const [qualityMap, setQualityMap] = useState<Record<string, ScanPageQuality>>({});
  const [submitPreset, setSubmitPreset] = useState<SubmitPresetId>(() => {
    try {
      const v = localStorage.getItem('panda.scan.submitPreset') as SubmitPresetId | null;
      return v && SUBMIT_PRESETS.some((p) => p.id === v) ? v : 'custom';
    } catch {
      return 'custom';
    }
  });
  const [presetSearchable, setPresetSearchable] = useState(false);
  const [presetTargetMb, setPresetTargetMb] = useState<number>(0);

  const makeDefaultTitle = () => {
    const now = new Date();
    const d = String(now.getDate()).padStart(2, '0');
    const m = String(now.getMonth() + 1).padStart(2, '0');
    return `Tai-lieu-scan-${d}-${m}`;
  };

  const refreshNamedDrafts = useCallback(async () => {
    const list = await getAllNamedScanDrafts();
    setNamedDrafts(list);
  }, []);

  // Hydrate previously auto-saved draft on mount
  useEffect(() => {
    let cancelled = false;
    Promise.all([loadActiveScanDraft(), getAllNamedScanDrafts()]).then(([active, savedList]) => {
      if (cancelled) return;
      setNamedDrafts(savedList);
      if (active && (active.pages.length > 0 || active.idFrontUrl || active.idBackUrl)) {
        const hadFreshPages = pagesRef.current.length > 0;
        setPages((prev) => {
          if (prev.length === 0) return active.pages;
          const existingIds = new Set(prev.map((p) => p.id));
          const restoredUnique = active.pages.filter((p) => !existingIds.has(p.id));
          return [...restoredUnique, ...prev];
        });
        if (!hadFreshPages) {
          setActiveIndex(Math.max(0, Math.min(active.activeIndex, Math.max(0, active.pages.length - 1))));
          setDocTitle(active.title || makeDefaultTitle());
          setMode(active.mode || 'document');
          setPageSize(active.pageSize || preferences.defaultPageSize);
          setOrientation(active.orientation || 'portrait');
          setMargin(active.margin || 'fill');
          setQuality(active.quality || preferences.defaultQuality);
          setDpi(typeof active.dpi === 'number' ? active.dpi : (preferences.defaultDpi ?? 200));
          setIdFrontUrl(active.idFrontUrl ?? null);
          setIdBackUrl(active.idBackUrl ?? null);
        }
        setDraftSavedAt(active.updatedAt);
        const restoredCount =
          active.pages.length + (hadFreshPages ? pagesRef.current.length : 0) ||
          (active.idFrontUrl || active.idBackUrl ? 1 : 0);
        onDraftCountChange?.(restoredCount);
      } else if (pagesRef.current.length === 0) {
        onDraftCountChange?.(0);
      }
      draftHydratedRef.current = true;
      setDraftHydrated(true);
    });
    return () => {
      cancelled = true;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const pendingDraftRef = useRef<ScanDraft | null>(null);

  // Auto-save current scanning session to IndexedDB whenever anything changes
  useEffect(() => {
    if (!draftHydratedRef.current || !draftHydrated) return;

    const hasContent = pages.length > 0 || Boolean(idFrontUrl) || Boolean(idBackUrl);
    if (!hasContent) {
      pendingDraftRef.current = null;
      deleteScanDraft(ACTIVE_DRAFT_ID);
      setDraftSavedAt(null);
      onDraftCountChange?.(0);
      return;
    }

    const now = Date.now();
    const draft: ScanDraft = {
      id: ACTIVE_DRAFT_ID,
      title: docTitle,
      mode,
      pages,
      activeIndex,
      pageSize,
      orientation,
      margin,
      quality,
      dpi,
      idFrontUrl,
      idBackUrl,
      updatedAt: now,
    };
    pendingDraftRef.current = draft;
    onDraftCountChange?.(pages.length || 1);

    const timer = window.setTimeout(() => {
      pendingDraftRef.current = null;
      saveScanDraft(draft).then(() => {
        setDraftSavedAt(now);
      });
    }, 180);

    return () => window.clearTimeout(timer);
  }, [
    draftHydrated,
    pages,
    docTitle,
    mode,
    activeIndex,
    pageSize,
    orientation,
    margin,
    quality,
    dpi,
    idFrontUrl,
    idBackUrl,
    onDraftCountChange,
  ]);

  // Flush any pending draft immediately if the user navigates away or closes the component
  useEffect(() => {
    return () => {
      if (pendingDraftRef.current) {
        saveScanDraft(pendingDraftRef.current);
        pendingDraftRef.current = null;
      }
    };
  }, []);

  const handleDiscardActiveDraft = async () => {
    await deleteScanDraft(ACTIVE_DRAFT_ID);
    setPages([]);
    setActiveIndex(0);
    setIdFrontUrl(null);
    setIdBackUrl(null);
    setActiveIdSide('front');
    setStudioOpen(false);
    setActiveDrawer('none');
    setIsCropping(false);
    setCompareOriginal(false);
    setExportedDoc(null);
    setDraftSavedAt(null);
    setDocTitle(makeDefaultTitle());
    onDraftCountChange?.(0);
    onNotify('Đã dọn bản nháp để bắt đầu phiên quét mới.');
  };

  const handleSaveAsNamedDraft = async () => {
    if (pages.length === 0 && !idFrontUrl && !idBackUrl) return;
    const now = Date.now();
    const saved: ScanDraft = {
      id: `draft_${now}_${Math.random().toString(36).slice(2, 6)}`,
      title: docTitle.trim() || makeDefaultTitle(),
      mode,
      pages,
      activeIndex,
      pageSize,
      orientation,
      margin,
      quality,
      idFrontUrl,
      idBackUrl,
      updatedAt: now,
    };
    await saveScanDraft(saved);
    await deleteScanDraft(ACTIVE_DRAFT_ID);
    await refreshNamedDrafts();
    setPages([]);
    setActiveIndex(0);
    setIdFrontUrl(null);
    setIdBackUrl(null);
    setActiveIdSide('front');
    setStudioOpen(false);
    setActiveDrawer('none');
    setIsCropping(false);
    setCompareOriginal(false);
    setDraftSavedAt(null);
    setDocTitle(makeDefaultTitle());
    onDraftCountChange?.(0);
    onNotify(`Đã lưu tạm "${saved.title}" (${saved.pages.length} trang) để quét tiếp sau!`);
  };

  const handleResumeNamedDraft = async (draft: ScanDraft) => {
    // If there is already an active unsaved draft, stash it automatically so nothing is lost
    if (pages.length > 0) {
      await saveScanDraft({
        id: `draft_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        title: docTitle.trim() || makeDefaultTitle(),
        mode,
        pages,
        activeIndex,
        pageSize,
        orientation,
        margin,
        quality,
        idFrontUrl,
        idBackUrl,
        updatedAt: Date.now(),
      });
    }
    await deleteScanDraft(draft.id);
    setPages(draft.pages);
    setActiveIndex(Math.max(0, Math.min(draft.activeIndex, Math.max(0, draft.pages.length - 1))));
    setDocTitle(draft.title || makeDefaultTitle());
    setMode(draft.mode || 'document');
    setPageSize(draft.pageSize || preferences.defaultPageSize);
    setOrientation(draft.orientation || 'portrait');
    setMargin(draft.margin || 'fill');
    setQuality(draft.quality || preferences.defaultQuality);
    setIdFrontUrl(draft.idFrontUrl ?? null);
    setIdBackUrl(draft.idBackUrl ?? null);
    setDraftSavedAt(Date.now());
    if (draft.pages.length > 0) {
      setStudioOpen(true);
      setActiveDrawer('filters');
    }
    await refreshNamedDrafts();
    onNotify(`Đã mở lại bản nháp "${draft.title}"!`);
  };

  const handleDeleteNamedDraft = async (id: string) => {
    await deleteScanDraft(id);
    await refreshNamedDrafts();
    onNotify('Đã xóa bản nháp đã lưu.');
  };

  // Generate live 1:1 perspective-aligned original when Split-Screen Compare is active
  useEffect(() => {
    if (!compareOriginal || !activePage) {
      setCompareOriginalUrl(null);
      return;
    }
    let cancelled = false;
    processScanPage({
      originalDataUrl: activePage.originalDataUrl,
      corners: activePage.corners,
      filter: 'original',
      brightness: 0,
      contrast: 0,
      sharpness: 0,
      rotation: activePage.rotation,
      skewAngle: activePage.skewAngle ?? 0,
      maxDimension: 1400,
    })
      .then((res) => {
        if (!cancelled) setCompareOriginalUrl(res.dataUrl);
      })
      .catch(() => {
        if (!cancelled) setCompareOriginalUrl(activePage.originalDataUrl);
      });
    return () => {
      cancelled = true;
    };
  }, [
    compareOriginal,
    activePage?.id,
    activePage?.originalDataUrl,
    activePage?.corners,
    activePage?.rotation,
    activePage?.skewAngle,
  ]);

  // Generate live real-document mini thumbnails for all 12 scan filters whenever page geometry changes
  const activePageGeomKey = activePage
    ? `${activePage.id}|${activePage.rotation}|${activePage.corners.map((c) => `${c.x.toFixed(3)},${c.y.toFixed(3)}`).join(';')}`
    : '';

  useEffect(() => {
    if (!activePage) {
      setFilterThumbs({});
      return;
    }
    let cancelled = false;
    generateFilterThumbnails({
      originalDataUrl: activePage.originalDataUrl,
      corners: activePage.corners,
      rotation: activePage.rotation,
      presets: ALL_FILTER_IDS,
    })
      .then((thumbs) => {
        if (!cancelled) setFilterThumbs(thumbs);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [activePageGeomKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const stopCamera = useCallback(() => {
    cameraReqSeqRef.current += 1;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    setTorchOn(false);
    setTorchSupported(false);
    setCameraMoreOpen(false);
    setQuickReviewIndex(null);
    setCameraOpen(false);
    setCornerDetected(false);
    setSteadyProgress(0);
    targetVideoCornersRef.current = null;
    smoothedCornersRef.current = null;
    renderedDisplayCornersRef.current = null;
    quadOpacityRef.current = 0;
    cornerDetectedRef.current = false;
    setSelectedSheetSeed(null);
    trackerRef.current.reset();
  }, []);

  const startCamera = useCallback(
    async (
      facing: 'environment' | 'user' = cameraFacing,
      preferredDeviceId?: string,
      returnToStudio = false
    ) => {
      const reqSeq = ++cameraReqSeqRef.current;
      cameraReturnToStudioRef.current = returnToStudio;
      cameraStartCountRef.current = pagesRef.current.length;
      setCameraError(null);
      setCameraMoreOpen(false);
      setQuickReviewIndex(null);
      targetVideoCornersRef.current = null;
      smoothedCornersRef.current = null;
      cornerDetectedRef.current = false;
      setSelectedSheetSeed(null);
      trackerRef.current.reset();
      setCornerDetected(false);
      setSteadyProgress(0);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      try {
        // Balanced high-res 4:3 sensor constraints (sharp text + fast live preview without Android OOM stalls)
        const videoConstraints: MediaTrackConstraints = preferredDeviceId
          ? {
              deviceId: { exact: preferredDeviceId },
              width: { ideal: 2560 },
              height: { ideal: 1920 },
            }
          : {
              facingMode: { ideal: facing },
              width: { ideal: 2560 },
              height: { ideal: 1920 },
            };

        let stream = await navigator.mediaDevices.getUserMedia({
          video: videoConstraints,
          audio: false,
        });

        if (!mountedRef.current || reqSeq !== cameraReqSeqRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        // Enumerate rear lenses to avoid ultra-wide/macro lenses that focus poorly on text
        if (facing === 'environment' && navigator.mediaDevices.enumerateDevices) {
          try {
            const devices = await navigator.mediaDevices.enumerateDevices();
            if (!mountedRef.current || reqSeq !== cameraReqSeqRef.current) {
              stream.getTracks().forEach((t) => t.stop());
              return;
            }
            const cams = devices.filter((d) => d.kind === 'videoinput');
            const backCams = cams.filter((d) => !/front|user|trước|selfie/i.test(d.label || ''));
            const usableBack = backCams.length > 0 ? backCams : cams;

            if (usableBack.length > 0) {
              setRearLenses(
                usableBack.map((d, idx) => ({
                  deviceId: d.deviceId,
                  label: d.label || `Ống kính ${idx + 1}`,
                }))
              );

              const currentId = stream.getVideoTracks()[0]?.getSettings?.().deviceId || null;
              setActiveLensId(currentId);

              // If browser auto-picked an ultra-wide/macro/depth camera on first open, switch to main wide lens
              if (!preferredDeviceId && usableBack.length > 1) {
                const currentCam = usableBack.find((d) => d.deviceId === currentId);
                const isBadLens = /ultra|0\.5|macro|depth|tof/i.test(currentCam?.label || '');
                if (isBadLens) {
                  const mainCam =
                    usableBack.find(
                      (d) =>
                        /back|rear|sau|camera2 0|wide/i.test(d.label || '') &&
                        !/ultra|0\.5|macro|depth|tof|tele/i.test(d.label || '')
                    ) || usableBack[0];
                  if (mainCam && mainCam.deviceId && mainCam.deviceId !== currentId) {
                    stream.getTracks().forEach((t) => t.stop());
                    stream = await navigator.mediaDevices.getUserMedia({
                      video: {
                        deviceId: { exact: mainCam.deviceId },
                        width: { ideal: 2560 },
                        height: { ideal: 1920 },
                      },
                      audio: false,
                    });
                    if (!mountedRef.current || reqSeq !== cameraReqSeqRef.current) {
                      stream.getTracks().forEach((t) => t.stop());
                      return;
                    }
                    setActiveLensId(mainCam.deviceId);
                  }
                }
              }
            }
          } catch {
            // Keep initial stream safely
          }
        }

        if (!mountedRef.current || reqSeq !== cameraReqSeqRef.current) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;

        // Read hardware capabilities: torch, continuous autofocus & optical zoom
        const track = stream.getVideoTracks()[0];
        const caps = track?.getCapabilities?.() as MediaTrackCapabilities & {
          torch?: boolean;
          focusMode?: string[];
          zoom?: { min: number; max: number; step?: number };
        };
        setTorchSupported(!!caps?.torch);
        setTorchOn(false);

        if (caps?.zoom && caps.zoom.max > caps.zoom.min + 0.1) {
          setZoomCaps({ min: caps.zoom.min, max: Math.min(4, caps.zoom.max) });
          setCameraZoom(Math.max(caps.zoom.min, 1));
        } else {
          setZoomCaps(null);
          setCameraZoom(1);
        }

        if (track && Array.isArray(caps?.focusMode) && caps.focusMode.includes('continuous')) {
          track
            .applyConstraints({
              advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet],
            })
            .catch(() => {});
        }

        setCameraOpen(true);
        setStreamTick((t) => t + 1);
      } catch {
        if (!mountedRef.current || reqSeq !== cameraReqSeqRef.current) return;
        setCameraOpen(false);
        setCameraError(
          'Chưa mở được camera trực tiếp. Hãy cấp quyền camera hoặc dùng nút "Chụp HD (Camera máy)" hoặc "Thư viện ảnh" bên dưới.'
        );
      }
    },
    [cameraFacing]
  );

  // Reliably bind active MediaStream to <video> after React commits the camera DOM (prevents black screen)
  useEffect(() => {
    if (!cameraOpen) return;
    const video = videoRef.current;
    const stream = streamRef.current;
    if (video && stream && video.srcObject !== stream) {
      video.srcObject = stream;
      video.play().catch(() => {});
    }
  }, [cameraOpen, streamTick]);

  // Immediately open live multi-page camera scanner on entering "Quét tài liệu"
  useEffect(() => {
    if (hasAutoLaunchedRef.current) return;
    hasAutoLaunchedRef.current = true;
    if (typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getUserMedia === 'function') {
      startCamera('environment', undefined, false);
    }
  }, [startCamera]);

  // Auto-scroll bottom scanned-pages strip smoothly to the newest captured page
  useEffect(() => {
    if (cameraOpen && filmstripRef.current && pages.length > 0) {
      filmstripRef.current.scrollTo({
        left: filmstripRef.current.scrollWidth,
        behavior: 'smooth',
      });
    }
  }, [cameraOpen, pages.length]);

  const applyCameraZoom = async (targetZoom: number) => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !zoomCaps) return;
    const clamped = Math.max(zoomCaps.min, Math.min(zoomCaps.max, targetZoom));
    try {
      await track.applyConstraints({
        advanced: [{ zoom: clamped } as MediaTrackConstraintSet],
      });
      setCameraZoom(clamped);
      // Reset temporal lock state when FOV zooms so anchor-edge tracking snaps immediately
      targetVideoCornersRef.current = null;
      smoothedCornersRef.current = null;
      cornerDetectedRef.current = false;
      trackerRef.current.reset();
      setSteadyProgress(0);
    } catch {
      // Ignore unsupported zoom constraint
    }
  };

  const handleTapToFocus = async (e: React.MouseEvent<HTMLDivElement>) => {
    const box = videoContainerRef.current;
    const track = streamRef.current?.getVideoTracks()[0];
    if (!box || !track) return;

    const rect = box.getBoundingClientRect();
    const nx = Math.max(0.05, Math.min(0.95, (e.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0.05, Math.min(0.95, (e.clientY - rect.top) / Math.max(1, rect.height)));

    // Tap-to-Select Sheet: also target overlapping top-sheet detection at the exact tapped sheet!
    const video = videoRef.current;
    if (autoCornerCrop && video && video.videoWidth > 0 && video.videoHeight > 0) {
      const videoPt = mapCoverDisplayPointToVideo(
        { x: nx, y: ny },
        video.videoWidth,
        video.videoHeight,
        rect.width,
        rect.height
      );
      setSelectedSheetSeed({ display: { x: nx, y: ny }, video: videoPt });
      selectedSheetSeedRef.current = videoPt;
      // Release old quad lock immediately so the wireframe snaps cleanly onto the newly tapped sheet
      trackerRef.current.reset();
      smoothedCornersRef.current = null;
      targetVideoCornersRef.current = null;
    }

    setFocusRing({ x: nx, y: ny, locked: false });
    if (focusTimerRef.current) window.clearTimeout(focusTimerRef.current);
    if (focusLockTimerRef.current) window.clearTimeout(focusLockTimerRef.current);

    const caps = track.getCapabilities?.() as MediaTrackCapabilities & {
      focusMode?: string[];
    };

    try {
      // Trigger hardware point-of-interest + single-shot autofocus motor
      const adv: Record<string, unknown> = { pointsOfInterest: [{ x: nx, y: ny }] };
      if (Array.isArray(caps?.focusMode) && caps.focusMode.includes('single-shot')) {
        adv.focusMode = 'single-shot';
      }
      await track.applyConstraints({ advanced: [adv as MediaTrackConstraintSet] });
    } catch {
      // Fallback: pulse single-shot -> continuous to physically re-focus lens
      if (Array.isArray(caps?.focusMode) && caps.focusMode.includes('single-shot')) {
        track
          .applyConstraints({ advanced: [{ focusMode: 'single-shot' } as MediaTrackConstraintSet] })
          .catch(() => {});
      }
    }

    focusLockTimerRef.current = window.setTimeout(() => {
      focusLockTimerRef.current = null;
      if (!mountedRef.current) return;
      setFocusRing((prev) => (prev ? { ...prev, locked: true } : null));
      if (Array.isArray(caps?.focusMode) && caps.focusMode.includes('continuous')) {
        track
          .applyConstraints({ advanced: [{ focusMode: 'continuous' } as MediaTrackConstraintSet] })
          .catch(() => {});
      }
    }, 320);

    focusTimerRef.current = window.setTimeout(() => {
      focusTimerRef.current = null;
      if (!mountedRef.current) return;
      setFocusRing(null);
    }, 1450);
  };

  const cycleRearLens = () => {
    if (rearLenses.length < 2) return;
    const idx = rearLenses.findIndex((l) => l.deviceId === activeLensId);
    const nextLens = rearLenses[(idx + 1) % rearLenses.length];
    if (nextLens) {
      startCamera('environment', nextLens.deviceId);
    }
  };

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0];
    if (!track || !torchSupported) return;
    const next = !torchOn;
    try {
      await track.applyConstraints({
        advanced: [{ torch: next } as MediaTrackConstraintSet],
      });
      setTorchOn(next);
    } catch {
      setTorchSupported(false);
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      cameraReqSeqRef.current += 1;
      if (focusTimerRef.current) window.clearTimeout(focusTimerRef.current);
      if (focusLockTimerRef.current) window.clearTimeout(focusLockTimerRef.current);
      if (shutterFlashTimerRef.current) window.clearTimeout(shutterFlashTimerRef.current);
      if (badgeBumpTimerRef.current) window.clearTimeout(badgeBumpTimerRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
    };
  }, []);

  const resolveDetectionMode = useCallback(
    (m: ScanMode): ScanDetectionMode => (m === 'screen' || m === 'whiteboard' ? 'screen' : 'document'),
    []
  );

  const resolveFilterForMode = useCallback(
    (m: ScanMode): FilterPreset => {
      if (!autoWhiten) return 'original';
      if (m === 'screen') return 'screen-enhance';
      if (m === 'plastic-sleeve') return 'anti-glare';
      if (m === 'book') return 'whiten';
      if (m === 'receipt') return 'adaptive-threshold';
      if (m === 'id-card') return 'vivid-doc';
      if (m === 'whiteboard') return 'flat-clean';
      return preferences.defaultFilter === 'original' ? 'whiten' : preferences.defaultFilter;
    },
    [autoWhiten, preferences.defaultFilter]
  );

  // Automatically turn off camera flash/torch in Plastic-Sleeve & Screen mode so glare never blinds the capture
  useEffect(() => {
    if ((mode === 'plastic-sleeve' || mode === 'screen') && torchOn && streamRef.current) {
      const track = streamRef.current.getVideoTracks()[0];
      if (track) {
        track
          .applyConstraints({ advanced: [{ torch: false } as MediaTrackConstraintSet] })
          .catch(() => {});
      }
      setTorchOn(false);
      onNotify(
        mode === 'screen'
          ? 'Chế độ Màn hình: đã tự tắt flash để tránh lóa phản xạ trên màn chiếu/màn hình.'
          : 'Chế độ Bìa bóng: đã tự tắt đèn flash để tránh chói gương trên nilon.'
      );
    }
  }, [mode, torchOn, onNotify]);

  const addImageAsPage = useCallback(
    async (
      dataUrl: string,
      presetCorners?: Quad | null,
      label?: string,
      openStudioAfter = true
    ) => {
      setIsProcessing(true);
      try {
        const detMode = resolveDetectionMode(mode);
        let corners: Quad = FULL_FRAME_CORNERS;
        let wasAutoCropped = false;

        if (presetCorners) {
          corners = await refineDocumentCornersHighRes(dataUrl, presetCorners, {
            plasticSleeve: mode === 'plastic-sleeve',
            detectionMode: detMode,
            maxSearchPct: 0.032,
          });
          wasAutoCropped = true;
        } else if (autoCornerCrop) {
          const detected = await detectDocumentCornersFromDataUrl(dataUrl, {
            plasticSleeve: mode === 'plastic-sleeve',
            detectionMode: detMode,
            flags: cvFlagsRef.current,
          });
          if (detected.detected) {
            corners = await refineDocumentCornersHighRes(dataUrl, detected.corners, {
              plasticSleeve: mode === 'plastic-sleeve',
              detectionMode: detMode,
              maxSearchPct: 0.028,
            });
            wasAutoCropped = true;
          }
        }

        const filter = resolveFilterForMode(mode);
        const defaultSharpness = 68;
        const autoDenoise = cvFlagsRef.current.enableAutoDenoise;
        const processed = await processScanPage({
          originalDataUrl: dataUrl,
          corners,
          filter,
          brightness: 0,
          contrast: mode === 'receipt' ? 6 : 0,
          sharpness: defaultSharpness,
          rotation: 0,
          autoTrimBorder: detMode !== 'screen',
          aspectPreset: 'auto',
          detectionMode: detMode,
          autoDenoise,
        });

        const newPage: ScanPage = {
          id: `page_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          originalDataUrl: dataUrl,
          processedDataUrl: processed.dataUrl,
          corners,
          filter,
          inkLayer: filter === 'ink-layer' ? { ...DEFAULT_INK_LAYER } : undefined,
          brightness: 0,
          contrast: mode === 'receipt' ? 6 : 0,
          sharpness: defaultSharpness,
          rotation: 0,
          autoTrimBorder: detMode !== 'screen',
          aspectPreset: 'auto',
          detectionMode: detMode,
          autoDenoise,
          width: processed.width,
          height: processed.height,
          label,
        };

        const nextIndex = pagesRef.current.length;
        pagesRef.current = [...pagesRef.current, newPage];
        setPages((prev) => [...prev, newPage]);
        setActiveIndex(nextIndex);
        if (openStudioAfter) {
          cropHistory.reset(newPage.corners.map((c) => ({ ...c })) as Quad);
          setStudioOpen(true);
          setActiveDrawer('none');
          setIsCropping(true);
        }

        return { wasAutoCropped, filter, page: newPage };
      } finally {
        setIsProcessing(false);
      }
    },
    [autoCornerCrop, cropHistory, mode, resolveDetectionMode, resolveFilterForMode]
  );

  const openReviewStudioFromCamera = useCallback(
    async (focusIdx?: number, startInCrop = false) => {
      await captureQueueRef.current;
      stopCamera();
      const latestPages = pagesRef.current;
      if (latestPages.length > 0) {
        const targetIdx =
          typeof focusIdx === 'number'
            ? Math.max(0, Math.min(focusIdx, latestPages.length - 1))
            : Math.max(0, Math.min(cameraStartCountRef.current, latestPages.length - 1));
        const targetPage = latestPages[targetIdx];
        const resolvedCorners = latestCornersByIdRef.current.get(targetPage.id) ?? targetPage.corners;
        setActiveIndex(targetIdx);
        cropHistory.reset(resolvedCorners.map((c) => ({ ...c })) as Quad);
        setCompareOriginal(false);
        setZoomed(false);
        setStudioOpen(true);
        setIsCropping(startInCrop);
        setActiveDrawer(startInCrop ? 'none' : 'filters');
      }
    },
    [cropHistory, stopCamera]
  );

  const handleCaptureFrame = useCallback(async () => {
    const video = videoRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) return;

    // Instant tactile shutter flash + haptic feedback + stack counter pulse
    setShutterFlash(true);
    if (shutterFlashTimerRef.current) window.clearTimeout(shutterFlashTimerRef.current);
    shutterFlashTimerRef.current = window.setTimeout(() => {
      shutterFlashTimerRef.current = null;
      if (mountedRef.current) setShutterFlash(false);
    }, 140);
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(18);
      } catch {
        // Ignore vibrate restrictions
      }
    }

    // Grab crisp high-res frame synchronously straight from live stream (<20ms, zero preview stall!)
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.96);

    // Snapshot smoothed live corners at the exact shutter instant (exact same FOV as video frame!)
    const lockedCorners: Quad | null =
      autoCornerCrop && cornerDetectedRef.current && smoothedCornersRef.current
        ? (smoothedCornersRef.current.map((pt) => ({
            x: Math.max(0.005, Math.min(0.995, pt.x)),
            y: Math.max(0.005, Math.min(0.995, pt.y)),
          })) as Quad)
        : null;

    if (mode === 'id-card') {
      setIsProcessing(true);
      try {
        let finalSideUrl = dataUrl;
        const sideCorners =
          lockedCorners ||
          (autoCornerCrop ? (await detectDocumentCornersFromDataUrl(dataUrl)).corners : FULL_FRAME_CORNERS);
        if (autoCornerCrop || autoWhiten) {
          const res = await processScanPage({
            originalDataUrl: dataUrl,
            corners: sideCorners,
            filter: autoWhiten ? 'magic' : 'original',
            brightness: 0,
            contrast: 0,
            sharpness: 60,
            rotation: 0,
            maxDimension: 2600,
          });
          finalSideUrl = res.dataUrl;
        }

        if (activeIdSide === 'front') {
          setIdFrontUrl(finalSideUrl);
          setActiveIdSide('back');
          onNotify('Đã chụp mặt trước CCCD! Lật sang mặt sau để chụp tiếp.');
        } else {
          setIdBackUrl(finalSideUrl);
          stopCamera();
          onNotify('Đã đủ 2 mặt CCCD! Nhấn "Ghép lên 1 trang A4" để hoàn tất.');
        }
      } finally {
        setIsProcessing(false);
      }
      return;
    }

    // Non-blocking multi-page capture OR single-page in-place retake
    const retakingId = retakePageIdRef.current;
    const isRetakingNow = Boolean(retakingId && pagesRef.current.some((p) => p.id === retakingId));
    const pageId = isRetakingNow
      ? retakingId!
      : `page_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const filter = resolveFilterForMode(mode);
    const defaultSharpness = 68;
    const initialCorners: Quad = lockedCorners || FULL_FRAME_CORNERS;

    const placeholderPage: ScanPage = {
      id: pageId,
      originalDataUrl: dataUrl,
      processedDataUrl: dataUrl,
      corners: initialCorners,
      filter,
      inkLayer: filter === 'ink-layer' ? { ...DEFAULT_INK_LAYER } : undefined,
      brightness: 0,
      contrast: mode === 'receipt' ? 6 : 0,
      sharpness: defaultSharpness,
      rotation: 0,
      width: canvas.width,
      height: canvas.height,
    };

    if (isRetakingNow) {
      retakePageIdRef.current = null;
      setRetakePageIndex(null);
      const replaceIdx = pagesRef.current.findIndex((p) => p.id === pageId);
      const existingLabel = replaceIdx >= 0 ? pagesRef.current[replaceIdx].label : undefined;
      const replaced = { ...placeholderPage, label: existingLabel };
      pagesRef.current = pagesRef.current.map((p) => (p.id === pageId ? replaced : p));
      setPages((prev) => prev.map((p) => (p.id === pageId ? replaced : p)));
      if (replaceIdx >= 0) setActiveIndex(replaceIdx);
    } else {
      const nextIndex = pagesRef.current.length;
      pagesRef.current = [...pagesRef.current, placeholderPage];
      setPages((prev) => [...prev, placeholderPage]);
      setActiveIndex(nextIndex);
    }
    setPendingCaptureIds((prev) => [...prev, pageId]);
    setBadgeBump(true);
    if (badgeBumpTimerRef.current) window.clearTimeout(badgeBumpTimerRef.current);
    badgeBumpTimerRef.current = window.setTimeout(() => {
      badgeBumpTimerRef.current = null;
      if (mountedRef.current) setBadgeBump(false);
    }, 240);

    const captureAutoCrop = autoCornerCrop;
    const captureMode = mode;
    const captureDetMode = resolveDetectionMode(captureMode);
    const captureFlags = { ...cvFlagsRef.current };
    const shouldStopAfterSingle = !batchMode || isRetakingNow;

    // Run perspective warp & document whitening smoothly in background queue so shutter stays instant
    captureQueueRef.current = captureQueueRef.current
      .then(async () => {
        let finalCorners: Quad = initialCorners;
        if (captureAutoCrop) {
          try {
            if (lockedCorners) {
              // Post-Shutter High-Res 2D RANSAC Re-Refine (640px): eliminates low-res rounding drift & shutter hand-shake!
              finalCorners = await refineDocumentCornersHighRes(dataUrl, lockedCorners, {
                plasticSleeve: captureMode === 'plastic-sleeve',
                detectionMode: captureDetMode,
              });
            } else {
              const detected = await detectDocumentCornersFromDataUrl(dataUrl, {
                plasticSleeve: captureMode === 'plastic-sleeve',
                detectionMode: captureDetMode,
                flags: captureFlags,
              });
              if (detected.detected) {
                finalCorners = await refineDocumentCornersHighRes(dataUrl, detected.corners, {
                  plasticSleeve: captureMode === 'plastic-sleeve',
                  detectionMode: captureDetMode,
                  maxSearchPct: 0.028,
                });
              }
            }
          } catch {
            // Keep initial corners cleanly if refinement fails
          }
        }

        // Book 2-Page Spread Mode: auto-split 1 open book shot into 2 independent gutter-cleaned pages!
        if (captureMode === 'book' && !isRetakingNow) {
          const split = await splitBookSpreadPage({
            originalDataUrl: dataUrl,
            corners: finalCorners,
            filter,
            inkLayer: filter === 'ink-layer' ? { ...DEFAULT_INK_LAYER } : undefined,
            brightness: 0,
            contrast: 0,
            sharpness: defaultSharpness,
            rotation: 0,
          });
          const leftPage: ScanPage = {
            id: pageId,
            originalDataUrl: split.left.dataUrl,
            processedDataUrl: split.left.dataUrl,
            corners: FULL_FRAME_CORNERS,
            filter,
            brightness: 0,
            contrast: 0,
            sharpness: defaultSharpness,
            rotation: 0,
            autoTrimBorder: true,
            aspectPreset: 'auto',
            detectionMode: 'document',
            width: split.left.width,
            height: split.left.height,
            label: 'Sách — Trang trái',
          };
          const rightPage: ScanPage = {
            id: `page_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_r`,
            originalDataUrl: split.right.dataUrl,
            processedDataUrl: split.right.dataUrl,
            corners: FULL_FRAME_CORNERS,
            filter,
            brightness: 0,
            contrast: 0,
            sharpness: defaultSharpness,
            rotation: 0,
            autoTrimBorder: true,
            aspectPreset: 'auto',
            detectionMode: 'document',
            width: split.right.width,
            height: split.right.height,
            label: 'Sách — Trang phải',
          };
          const replaceWithSplit = (list: ScanPage[]) =>
            list.flatMap((p) => (p.id === pageId ? [leftPage, rightPage] : [p]));
          pagesRef.current = replaceWithSplit(pagesRef.current);
          if (mountedRef.current) {
            setPages((prev) => replaceWithSplit(prev));
          }
          return;
        }

        const processed = await processScanPage({
          originalDataUrl: dataUrl,
          corners: finalCorners,
          filter,
          inkLayer: filter === 'ink-layer' ? { ...DEFAULT_INK_LAYER } : undefined,
          brightness: 0,
          contrast: captureMode === 'receipt' ? 6 : 0,
          sharpness: defaultSharpness,
          rotation: 0,
          autoTrimBorder: captureDetMode !== 'screen',
          aspectPreset: 'auto',
          detectionMode: captureDetMode,
          autoDenoise: captureFlags.enableAutoDenoise,
        });

        latestCornersByIdRef.current.set(pageId, finalCorners);
        pagesRef.current = pagesRef.current.map((p) =>
          p.id === pageId
            ? {
                ...p,
                corners: finalCorners,
                processedDataUrl: processed.dataUrl,
                autoTrimBorder: captureDetMode !== 'screen',
                detectionMode: captureDetMode,
                autoDenoise: captureFlags.enableAutoDenoise,
                width: processed.width,
                height: processed.height,
              }
            : p
        );
        if (mountedRef.current) {
          setPages((prev) =>
            prev.map((p) =>
              p.id === pageId
                ? {
                    ...p,
                    corners: finalCorners,
                    processedDataUrl: processed.dataUrl,
                    autoTrimBorder: captureDetMode !== 'screen',
                    detectionMode: captureDetMode,
                    autoDenoise: captureFlags.enableAutoDenoise,
                    width: processed.width,
                    height: processed.height,
                  }
                : p
            )
          );
        }
      })
      .catch(() => {
        // Keep raw captured photo safely if background processing throws
      })
      .finally(() => {
        if (mountedRef.current) {
          setPendingCaptureIds((prev) => prev.filter((id) => id !== pageId));
        }
      });

    if (shouldStopAfterSingle) {
      await captureQueueRef.current;
      stopCamera();
      const latestPages = pagesRef.current;
      const idx = latestPages.findIndex((p) => p.id === pageId);
      if (idx >= 0) {
        const resolvedCorners = latestCornersByIdRef.current.get(pageId) ?? latestPages[idx].corners;
        setActiveIndex(idx);
        cropHistory.reset(resolvedCorners.map((c) => ({ ...c })) as Quad);
        setCompareOriginal(false);
        setZoomed(false);
        setStudioOpen(true);
        setActiveDrawer(captureMode === 'book' || isRetakingNow ? 'filters' : 'none');
        setIsCropping(captureMode !== 'book' && !isRetakingNow);
        if (isRetakingNow) {
          onNotify(`Đã chụp lại trang ${idx + 1} thành công!`);
        }
      }
    }
  }, [
    activeIdSide,
    autoCornerCrop,
    autoWhiten,
    batchMode,
    cropHistory,
    mode,
    onNotify,
    resolveDetectionMode,
    resolveFilterForMode,
    stopCamera,
  ]);

  // Decoupled Multi-Candidate CV detection (~15-18 Hz) + TemporalCornerTracker (6-gate auto-capture) + 60fps rAF SVG overlay
  useEffect(() => {
    if (!cameraOpen || !autoCornerCrop || quickReviewIndex !== null) {
      trackerRef.current.reset();
      setCornerDetected(false);
      setSteadyProgress(0);
      setGlareWarning(false);
      setAutoCaptureHint('');
      targetVideoCornersRef.current = null;
      smoothedCornersRef.current = null;
      renderedDisplayCornersRef.current = null;
      quadOpacityRef.current = 0;
      cornerDetectedRef.current = false;
      if (quadSvgGroupRef.current) {
        quadSvgGroupRef.current.style.opacity = '0';
      }
      return;
    }

    if (!scratchCanvasRef.current) {
      scratchCanvasRef.current = document.createElement('canvas');
    }

    const detMode = resolveDetectionMode(mode);
    trackerRef.current.reset();

    let cancelled = false;
    let cvTimer: number | null = null;
    let rafId = 0;
    let lastRafTime = performance.now();
    let trackCycle = 0;

    const runCvTick = () => {
      if (cancelled) return;
      const tickStart = performance.now();
      const video = videoRef.current;
      const box = videoContainerRef.current;

      if (video && box && video.readyState >= 2 && video.videoWidth > 0) {
        const activeFlags = cvFlagsRef.current;
        trackerRef.current.updateConfig({
          enableTemporalTracking: activeFlags.enableTemporalTracking,
          minBrightness: detMode === 'screen' ? 32 : 48,
          minDocumentScore: activeFlags.enableTextRegionScoring ? 0.34 : 0.2,
        });

        const lockedPrev =
          cornerDetectedRef.current && smoothedCornersRef.current
            ? smoothedCornersRef.current
            : undefined;
        const firmlyLocked =
          Boolean(lockedPrev) &&
          activeFlags.enableTemporalTracking &&
          trackerRef.current.isFirmlyLocked();
        const isTrackOnlyTick = firmlyLocked && trackCycle % 5 !== 4;
        trackCycle = firmlyLocked ? trackCycle + 1 : 0;

        const { result, frameRgba, frameW, frameH } = detectDocumentCornersWithFrame(
          video,
          scratchCanvasRef.current!,
          {
            maxSide: 240,
            seedPoint: selectedSheetSeedRef.current ?? undefined,
            prevCorners: lockedPrev,
            trackingLocked: firmlyLocked,
            trackOnly: isTrackOnlyTick,
            refineSearchPct: firmlyLocked ? 0.018 : 0.028,
            plasticSleeve: mode === 'plastic-sleeve',
            detectionMode: detMode,
            flags: activeFlags,
          }
        );

        const isSharpNow = (result.sharpness ?? 20) >= 12;
        setFocusSharp(isSharpNow);
        setGlareWarning((result.glareRatio ?? 0) > 0.16);

        const evalRes = trackerRef.current.update(result, {
          autoCaptureEnabled: autoShutter,
          nowMs: Date.now(),
          frameRgba,
          frameW,
          frameH,
        });

        smoothedCornersRef.current = evalRes.smoothedCorners;
        targetVideoCornersRef.current = evalRes.smoothedCorners;
        if (evalRes.locked !== cornerDetectedRef.current) {
          cornerDetectedRef.current = evalRes.locked;
          setCornerDetected(evalRes.locked);
        }
        setSteadyProgress(evalRes.progress);
        setAutoCaptureHint(evalRes.hintVi);

        if (evalRes.shouldCapture) {
          handleCaptureFrame();
        }
      }

      if (!cancelled) {
        const elapsed = performance.now() - tickStart;
        // Adaptive cadence (~14-18 Hz) that never starves UI/camera preview on mobile CPUs
        cvTimer = window.setTimeout(runCvTick, Math.max(28, Math.round(62 - elapsed)));
      }
    };

    const renderSmoothOverlay = (now: number) => {
      if (cancelled) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastRafTime) / 1000));
      lastRafTime = now;

      const video = videoRef.current;
      const box = videoContainerRef.current;
      const targetVideo = targetVideoCornersRef.current;

      const targetOpacity = targetVideo && cornerDetectedRef.current ? 1 : 0;
      const opFactor = 1 - Math.exp(-dt * (targetOpacity > quadOpacityRef.current ? 24 : 14));
      quadOpacityRef.current += (targetOpacity - quadOpacityRef.current) * opFactor;

      if (quadSvgGroupRef.current) {
        quadSvgGroupRef.current.style.opacity =
          quadOpacityRef.current < 0.01 ? '0' : quadOpacityRef.current.toFixed(3);
      }

      if (targetVideo && video && box && video.videoWidth > 0 && video.videoHeight > 0) {
        const rect = box.getBoundingClientRect();
        const displayTarget = mapVideoCornersToCoverDisplay(
          targetVideo,
          video.videoWidth,
          video.videoHeight,
          rect.width,
          rect.height
        );

        const curr = renderedDisplayCornersRef.current;
        let nextDisplay: Quad;
        if (!curr) {
          nextDisplay = displayTarget;
        } else {
          const avgDist =
            displayTarget.reduce(
              (sum, pt, i) => sum + Math.hypot(pt.x - curr[i].x, pt.y - curr[i].y),
              0
            ) / 4;
          // Sub-pixel deadband prevents visual shimmer when wireframe is locked steady
          if (avgDist < 0.0016) {
            nextDisplay = curr;
          } else {
            const speed = avgDist < 0.008 ? 6 : avgDist < 0.03 ? 14 : 24;
            const t = 1 - Math.exp(-dt * speed);
            nextDisplay = displayTarget.map((pt, i) => ({
              x: curr[i].x + (pt.x - curr[i].x) * t,
              y: curr[i].y + (pt.y - curr[i].y) * t,
            })) as Quad;
          }
        }

        renderedDisplayCornersRef.current = nextDisplay;
        const ptsAttr = nextDisplay
          .map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`)
          .join(' ');

        if (quadPolyRef.current) quadPolyRef.current.setAttribute('points', ptsAttr);
        if (quadGlowRef.current) quadGlowRef.current.setAttribute('points', ptsAttr);

        // Update crisp perspective-aligned corner L-brackets
        for (let i = 0; i < 4; i++) {
          const el = cornerAccentRefs.current[i];
          if (!el) continue;
          const p = nextDisplay[i];
          const pPrev = nextDisplay[(i + 3) % 4];
          const pNext = nextDisplay[(i + 1) % 4];
          const seg = 0.095;
          const aX = (p.x + (pPrev.x - p.x) * seg) * 100;
          const aY = (p.y + (pPrev.y - p.y) * seg) * 100;
          const bX = p.x * 100;
          const bY = p.y * 100;
          const cX = (p.x + (pNext.x - p.x) * seg) * 100;
          const cY = (p.y + (pNext.y - p.y) * seg) * 100;
          el.setAttribute(
            'd',
            `M ${aX.toFixed(2)} ${aY.toFixed(2)} L ${bX.toFixed(2)} ${bY.toFixed(2)} L ${cX.toFixed(2)} ${cY.toFixed(2)}`
          );
        }
      }

      rafId = requestAnimationFrame(renderSmoothOverlay);
    };

    cvTimer = window.setTimeout(runCvTick, 60);
    rafId = requestAnimationFrame(renderSmoothOverlay);

    return () => {
      cancelled = true;
      if (cvTimer !== null) window.clearTimeout(cvTimer);
      cancelAnimationFrame(rafId);
    };
  }, [
    autoCornerCrop,
    autoShutter,
    cameraOpen,
    handleCaptureFrame,
    mode,
    quickReviewIndex,
    resolveDetectionMode,
  ]);

  const handleFilesSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportPickerOpen(false);
    const rawFiles = Array.from(e.target.files || []);
    e.target.value = '';
    if (rawFiles.length === 0) return;

    const files = rawFiles.filter(isImageFile);
    const skippedNonImage = rawFiles.length - files.length;
    if (files.length === 0) {
      onNotify('Vui lòng chọn tệp hình ảnh hợp lệ (JPG, PNG, WebP...).');
      return;
    }

    if (mode === 'id-card') {
      const processSide = async (url: string) => {
        const det = autoCornerCrop ? await detectDocumentCornersFromDataUrl(url) : null;
        const processed = await processScanPage({
          originalDataUrl: url,
          corners: det?.detected ? det.corners : FULL_FRAME_CORNERS,
          filter: autoWhiten ? 'magic' : 'original',
          brightness: 0,
          contrast: 0,
          sharpness: 60,
          rotation: 0,
          maxDimension: 2600,
        });
        return processed.dataUrl;
      };

      setIsProcessing(true);
      try {
        const firstUrl = await imageFileToNormalizedDataUrl(files[0], 2600);
        const p1 = await processSide(firstUrl);
        if (activeIdSide === 'front') {
          setIdFrontUrl(p1);
          if (files[1]) {
            const p2 = await processSide(await imageFileToNormalizedDataUrl(files[1], 2600));
            setIdBackUrl(p2);
            onNotify('Đã tải và tự căn chỉnh cả 2 mặt CCCD!');
          } else {
            setActiveIdSide('back');
            onNotify('Đã tải mặt trước. Chọn tiếp mặt sau nhé!');
          }
        } else {
          setIdBackUrl(p1);
          onNotify('Đã tải mặt sau CCCD!');
        }
      } catch {
        onNotify('Không đọc được ảnh đã chọn. Hãy thử chọn ảnh JPG/PNG từ thư viện nhé.');
      } finally {
        setIsProcessing(false);
      }
      return;
    }

    stopCamera();
    setIsProcessing(true);
    try {
      const startIndex = pages.length;
      let autoCount = 0;
      const addedPages: ScanPage[] = [];
      for (const file of files) {
        try {
          const url = await imageFileToNormalizedDataUrl(file, 3400);
          const res = await addImageAsPage(url, undefined, undefined, false);
          addedPages.push(res.page);
          if (res.wasAutoCropped) autoCount++;
        } catch {
          // Continue importing remaining gallery images if one fails
        }
      }
      if (addedPages.length === 0) {
        onNotify('Không đọc được định dạng ảnh này. Hãy chọn ảnh JPG hoặc PNG trong thư viện.');
      } else {
        setActiveIndex(startIndex);
        cropHistory.reset(addedPages[0].corners.map((c) => ({ ...c })) as Quad);
        setCompareOriginal(false);
        setZoomed(false);
        setActiveDrawer('none');
        setStudioOpen(true);
        setIsCropping(true);
        const skipSuffix = skippedNonImage > 0 ? ` (bỏ qua ${skippedNonImage} tệp không phải ảnh)` : '';
        onNotify(
          addedPages.length === 1
            ? autoCount > 0
              ? `Đã tự nhận 4 góc giấy — hãy kiểm tra hoặc kéo mép, cạnh rồi bấm Áp dụng.${skipSuffix}`
              : `Kéo 4 góc hoặc 4 cạnh xanh để chọn vùng cần xuất PDF rồi bấm Áp dụng.${skipSuffix}`
            : `Đã tải ${addedPages.length} ảnh — kiểm tra mép & 4 góc từng trang rồi bấm Áp dụng.${skipSuffix}`
        );
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleCombineIdCard = async () => {
    if (!idFrontUrl || !idBackUrl) return;
    setIsProcessing(true);
    try {
      const combined = await combineIdCardOnA4(idFrontUrl, idBackUrl);
      const newPage: ScanPage = {
        id: `cccd_${Date.now()}`,
        originalDataUrl: combined.dataUrl,
        processedDataUrl: combined.dataUrl,
        corners: FULL_FRAME_CORNERS,
        filter: 'original',
        brightness: 0,
        contrast: 0,
        sharpness: 60,
        rotation: 0,
        width: combined.width,
        height: combined.height,
        label: 'CCCD 2 mặt (A4)',
      };
      setPages((prev) => {
        const next = [...prev, newPage];
        setActiveIndex(next.length - 1);
        return next;
      });
      setStudioOpen(true);
      setIdFrontUrl(null);
      setIdBackUrl(null);
      setActiveIdSide('front');
      setDocTitle('CCCD-2-mat-A4');
      onNotify('Đã ghép 2 mặt CCCD lên trang A4 sắc nét!');
    } finally {
      setIsProcessing(false);
    }
  };

  const pushScanHistory = useCallback(() => {
    setScanUndoStack((prev) => [...prev.slice(-29), { pages, activeIndex }]);
    setScanRedoStack([]);
  }, [pages, activeIndex]);

  const handleScanUndo = useCallback(() => {
    if (scanUndoStack.length === 0) return;
    const last = scanUndoStack[scanUndoStack.length - 1];
    setScanUndoStack((prev) => prev.slice(0, -1));
    setScanRedoStack((redo) => [{ pages, activeIndex }, ...redo.slice(0, 29)]);
    setPages(last.pages);
    setActiveIndex(Math.max(0, Math.min(last.activeIndex, Math.max(0, last.pages.length - 1))));
  }, [scanUndoStack, pages, activeIndex]);

  const handleScanRedo = useCallback(() => {
    if (scanRedoStack.length === 0) return;
    const next = scanRedoStack[0];
    setScanRedoStack((prev) => prev.slice(1));
    setScanUndoStack((undo) => [...undo.slice(-29), { pages, activeIndex }]);
    setPages(next.pages);
    setActiveIndex(Math.max(0, Math.min(next.activeIndex, Math.max(0, next.pages.length - 1))));
  }, [scanRedoStack, pages, activeIndex]);

  useUndoRedoHotkeys({
    enabled: studioOpen && !cameraOpen && !showExportPreview,
    canUndo: isCropping ? cropHistory.canUndo : scanUndoStack.length > 0,
    canRedo: isCropping ? cropHistory.canRedo : scanRedoStack.length > 0,
    onUndo: isCropping ? cropHistory.undo : handleScanUndo,
    onRedo: isCropping ? cropHistory.redo : handleScanRedo,
  });

  const updateActivePage = async (patch: Partial<ScanPage>) => {
    if (!activePage) return;
    pushScanHistory();
    const updated: ScanPage = { ...activePage, ...patch };
    setIsProcessing(true);
    try {
      const processed = await processScanPage({
        originalDataUrl: updated.originalDataUrl,
        corners: updated.corners,
        filter: updated.filter,
        inkLayer: updated.inkLayer,
        brightness: updated.brightness,
        contrast: updated.contrast,
        sharpness: updated.sharpness ?? 60,
        rotation: updated.rotation,
        skewAngle: updated.skewAngle ?? 0,
        eraseStrokes: updated.eraseStrokes,
        autoTrimBorder: updated.autoTrimBorder ?? true,
        aspectPreset: updated.aspectPreset ?? 'auto',
        detectionMode: updated.detectionMode ?? resolveDetectionMode(mode),
        autoDenoise: updated.autoDenoise ?? cvFlagsRef.current.enableAutoDenoise,
      });
      updated.processedDataUrl = processed.dataUrl;
      updated.width = processed.width;
      updated.height = processed.height;

      setPages((prev) => prev.map((p, idx) => (idx === activeIndex ? updated : p)));
    } finally {
      setIsProcessing(false);
    }
  };

  const applyFilterToAllPages = async (filter: FilterPreset, inkLayer?: InkLayerOptions) => {
    if (pages.length === 0) return;
    pushScanHistory();
    setIsProcessing(true);
    try {
      const updatedAll: ScanPage[] = [];
      for (const p of pages) {
        const nextInkLayer =
          filter === 'ink-layer' ? inkLayer ?? p.inkLayer ?? DEFAULT_INK_LAYER : p.inkLayer;
        const processed = await processScanPage({
          originalDataUrl: p.originalDataUrl,
          corners: p.corners,
          filter,
          inkLayer: nextInkLayer,
          brightness: p.brightness,
          contrast: p.contrast,
          sharpness: p.sharpness ?? 60,
          rotation: p.rotation,
          skewAngle: p.skewAngle ?? 0,
          eraseStrokes: p.eraseStrokes,
          autoTrimBorder: p.autoTrimBorder ?? true,
          aspectPreset: p.aspectPreset ?? 'auto',
          detectionMode: p.detectionMode ?? resolveDetectionMode(mode),
          autoDenoise: p.autoDenoise ?? cvFlagsRef.current.enableAutoDenoise,
        });
        updatedAll.push({
          ...p,
          filter,
          inkLayer: nextInkLayer,
          processedDataUrl: processed.dataUrl,
          width: processed.width,
          height: processed.height,
        });
      }
      setPages(updatedAll);
      const filterLabel = FILTERS.find((f) => f.id === filter)?.label || 'bộ lọc';
      onNotify(`Đã áp dụng "${filterLabel}" cho toàn bộ ${updatedAll.length} tờ!`);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleAutoDeskewPage = async () => {
    if (!activePage) return;
    setIsProcessing(true);
    try {
      // Measure skew on the un-deskewed warped page so repeated clicks stay accurate
      const base =
        activePage.skewAngle && Math.abs(activePage.skewAngle) >= 0.15
          ? await processScanPage({
              originalDataUrl: activePage.originalDataUrl,
              corners: activePage.corners,
              filter: activePage.filter,
              inkLayer: activePage.inkLayer,
              brightness: activePage.brightness,
              contrast: activePage.contrast,
              sharpness: activePage.sharpness ?? 60,
              rotation: activePage.rotation,
              skewAngle: 0,
              maxDimension: 900,
            })
          : { dataUrl: activePage.processedDataUrl };
      const res = await detectMicroSkewAngle(base.dataUrl);
      if (Math.abs(res.angleDeg) < 0.25) {
        onNotify('Các dòng chữ trên trang này đã thẳng hàng rồi!');
      } else {
        await updateActivePage({ skewAngle: res.angleDeg });
        onNotify(`Đã tự động căn thẳng chữ (${res.angleDeg > 0 ? '+' : ''}${res.angleDeg}°)!`);
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleSplitActiveBookSpread = async () => {
    if (!activePage) return;
    pushScanHistory();
    setIsProcessing(true);
    setActiveDrawer('none');
    try {
      const split = await splitBookSpreadPage({
        originalDataUrl: activePage.originalDataUrl,
        corners: activePage.corners,
        filter: activePage.filter,
        inkLayer: activePage.inkLayer,
        brightness: activePage.brightness,
        contrast: activePage.contrast,
        sharpness: activePage.sharpness ?? 68,
        rotation: activePage.rotation,
      });
      const leftPage: ScanPage = {
        ...activePage,
        id: `${activePage.id}_L`,
        originalDataUrl: split.left.dataUrl,
        processedDataUrl: split.left.dataUrl,
        corners: FULL_FRAME_CORNERS,
        rotation: 0,
        skewAngle: 0,
        eraseStrokes: undefined,
        width: split.left.width,
        height: split.left.height,
        label: 'Sách — Trang trái',
      };
      const rightPage: ScanPage = {
        ...activePage,
        id: `${activePage.id}_R_${Date.now()}`,
        originalDataUrl: split.right.dataUrl,
        processedDataUrl: split.right.dataUrl,
        corners: FULL_FRAME_CORNERS,
        rotation: 0,
        skewAngle: 0,
        eraseStrokes: undefined,
        width: split.right.width,
        height: split.right.height,
        label: 'Sách — Trang phải',
      };
      setPages((prev) => [
        ...prev.slice(0, activeIndex),
        leftPage,
        rightPage,
        ...prev.slice(activeIndex + 1),
      ]);
      onNotify('Đã tách đôi sách thành 2 trang độc lập & xóa bóng gáy sách!');
    } finally {
      setIsProcessing(false);
    }
  };

  const getBrushRadiusNorm = (size: 'sm' | 'md' | 'lg') =>
    size === 'sm' ? 0.022 : size === 'lg' ? 0.065 : 0.04;

  const handleErasePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isErasing || !eraserBoxRef.current) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const rect = eraserBoxRef.current.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const pt: CornerPoint = {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
    setLiveEraseStroke({ points: [pt], radius: getBrushRadiusNorm(eraseBrushSize) });
  };

  const handleErasePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isErasing || !liveEraseStroke || !eraserBoxRef.current) return;
    e.stopPropagation();
    const rect = eraserBoxRef.current.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const pt: CornerPoint = {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
    };
    setLiveEraseStroke((prev) => (prev ? { ...prev, points: [...prev.points, pt] } : null));
  };

  const handleErasePointerUp = async () => {
    if (!isErasing || !liveEraseStroke || !activePage) return;
    const strokeToCommit = liveEraseStroke;
    setLiveEraseStroke(null);
    const nextStrokes = [...(activePage.eraseStrokes ?? []), strokeToCommit];
    await updateActivePage({ eraseStrokes: nextStrokes });
  };

  const handleUpdateInkLayer = async (patch: Partial<InkLayerOptions>) => {
    if (!activePage) return;
    const current: InkLayerOptions = { ...DEFAULT_INK_LAYER, ...(activePage.inkLayer || {}) };
    const next: InkLayerOptions = { ...current, ...patch };
    if (!next.keepBlue && !next.keepRed && !next.keepBlack) {
      onNotify('Cần bật ít nhất 1 lớp (Chữ xanh, Dấu đỏ hoặc Chữ đen).');
      return;
    }
    if (filterApplyScope === 'all' && pages.length > 1) {
      await applyFilterToAllPages('ink-layer', next);
    } else {
      await updateActivePage({ filter: 'ink-layer', inkLayer: next });
    }
  };

  const openCropEditorForPage = (targetIdx?: number) => {
    const idx = typeof targetIdx === 'number' ? targetIdx : activeIndex;
    const page = pages[idx];
    if (!page) return;
    if (idx !== activeIndex) {
      setActiveIndex(idx);
    }
    setCompareOriginal(false);
    setIsErasing(false);
    setZoomed(false);
    setActiveDrawer('none');
    cropHistory.reset(page.corners.map((c) => ({ ...c })) as Quad);
    setIsCropping(true);
  };

  const openCropEditor = () => {
    openCropEditorForPage(activeIndex);
  };

  const handleAutoDetectInCropper = async () => {
    if (!activePage) return;
    setIsProcessing(true);
    try {
      const plastic = mode === 'plastic-sleeve' || activePage.filter === 'anti-glare';
      const detMode = activePage.detectionMode ?? resolveDetectionMode(mode);
      const det = await detectDocumentCornersFromDataUrl(activePage.originalDataUrl, {
        plasticSleeve: plastic,
        detectionMode: detMode,
        flags: cvFlagsRef.current,
      });
      if (det.detected) {
        const refined = await refineDocumentCornersHighRes(activePage.originalDataUrl, det.corners, {
          plasticSleeve: plastic,
          detectionMode: detMode,
          maxSearchPct: 0.028,
        });
        cropHistory.set(refined);
        onNotify(
          detMode === 'screen'
            ? 'Đã tự động khóa sát 4 góc màn hình (tinh chỉnh HD)!'
            : 'Đã tự động khóa sát 4 mép giấy (tinh chỉnh HD)!'
        );
      } else {
        cropHistory.set(DEFAULT_CORNERS.map((c) => ({ ...c })) as Quad);
        onNotify('Trang giấy khó tách nền — bạn kéo nhẹ 4 góc hoặc 4 cạnh xanh để căn chỉnh nhé.');
      }
    } finally {
      setIsProcessing(false);
    }
  };

  const handleShrinkCropInward = () => {
    cropHistory.set(shrinkQuadInward(draftCorners, 0.01));
    onNotify('Đã thu gọn cả 4 cạnh vào thêm 1% để cắt sạch viền thừa.');
  };

  const handleCropPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!cropDragTarget || !cropBoxRef.current) return;
    const rect = cropBoxRef.current.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;

    if (cropDragTarget.kind === 'corner') {
      const x = Math.max(0.005, Math.min(0.995, (e.clientX - rect.left) / rect.width));
      const y = Math.max(0.005, Math.min(0.995, (e.clientY - rect.top) / rect.height));
      cropHistory.replacePresent((prev) => {
        const next = prev.map((c) => ({ ...c })) as Quad;
        next[cropDragTarget.index] = { x, y };
        return next;
      });
      return;
    }

    // Dragging an entire edge/side (moves both endpoints smoothly while keeping them in bounds)
    const [iA, iB] = CROP_EDGES[cropDragTarget.edgeIndex];
    const pA = cropDragTarget.startCorners[iA];
    const pB = cropDragTarget.startCorners[iB];
    const rawDx = (e.clientX - cropDragTarget.startX) / rect.width;
    const rawDy = (e.clientY - cropDragTarget.startY) / rect.height;

    const minDx = Math.max(0.005 - pA.x, 0.005 - pB.x);
    const maxDx = Math.min(0.995 - pA.x, 0.995 - pB.x);
    const minDy = Math.max(0.005 - pA.y, 0.005 - pB.y);
    const maxDy = Math.min(0.995 - pA.y, 0.995 - pB.y);

    const dx = Math.max(minDx, Math.min(maxDx, rawDx));
    const dy = Math.max(minDy, Math.min(maxDy, rawDy));

    const next = cropDragTarget.startCorners.map((c) => ({ ...c })) as Quad;
    next[iA] = { x: pA.x + dx, y: pA.y + dy };
    next[iB] = { x: pB.x + dx, y: pB.y + dy };
    cropHistory.replacePresent(next);
  };

  /**
   * Magnetic Snap-to-Corner (learned from PDF Văn Phòng): when a corner handle is released near
   * the real sheet corner, it auto-attaches exactly onto the point where both paper edges meet.
   */
  const handleCropPointerUp = () => {
    const target = cropDragTarget;
    setCropDragTarget(null);
    if (!target || target.kind !== 'corner' || !magneticSnap || !activePage) return;
    const pageId = activePage.id;
    const releasedQuad = draftCornersRef.current.map((c) => ({ ...c })) as Quad;
    const idx = target.index;
    void snapCropCornerToPaper(activePage.originalDataUrl, releasedQuad, idx).then((res) => {
      if (!res.snapped || res.distancePx < 0.6) return;
      // Ignore if user already switched page or kept dragging in the meantime
      if (activePageIdRef.current !== pageId) return;
      const cur = draftCornersRef.current[idx];
      if (Math.abs(cur.x - releasedQuad[idx].x) > 1e-4 || Math.abs(cur.y - releasedQuad[idx].y) > 1e-4) return;
      cropHistory.replacePresent((prev) => {
        const nextQuad = prev.map((c) => ({ ...c })) as Quad;
        nextQuad[idx] = res.point;
        return nextQuad;
      });
      setSnapPulse({ index: idx, at: Date.now() });
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        try {
          navigator.vibrate(12);
        } catch {
          /* ignore */
        }
      }
    });
  };

  const applyPerspectiveCrop = async (advanceToNextPage = false) => {
    if (!activePage) return;
    await updateActivePage({ corners: draftCorners });
    if (advanceToNextPage && activeIndex < pages.length - 1) {
      const nextIdx = activeIndex + 1;
      setActiveIndex(nextIdx);
      cropHistory.reset(pages[nextIdx].corners.map((c) => ({ ...c })) as Quad);
      onNotify(`Đã lưu mép Trang ${activeIndex + 1} · Tiếp tục chỉnh Trang ${nextIdx + 1}/${pages.length}`);
      return;
    }
    setIsCropping(false);
    setActiveDrawer('filters');
    onNotify('Đã áp dụng vùng cắt & nắn phẳng tài liệu!');
  };

  const handleSwitchCropPage = async (targetIdx: number) => {
    if (targetIdx < 0 || targetIdx >= pages.length || targetIdx === activeIndex) return;
    if (activePage && cornersDiffer(activePage.corners, draftCorners)) {
      await updateActivePage({ corners: draftCorners });
    }
    setActiveIndex(targetIdx);
    cropHistory.reset(pages[targetIdx].corners.map((c) => ({ ...c })) as Quad);
  };

  const movePage = (dir: -1 | 1) => {
    const target = activeIndex + dir;
    if (target < 0 || target >= pages.length) return;
    pushScanHistory();
    setPages((prev) => {
      const next = [...prev];
      const [item] = next.splice(activeIndex, 1);
      next.splice(target, 0, item);
      return next;
    });
    setActiveIndex(target);
  };

  const deleteCurrentPage = () => {
    if (pages.length === 0) return;
    pushScanHistory();
    const remaining = pages.length - 1;
    setPages((prev) => prev.filter((_, idx) => idx !== activeIndex));
    setActiveIndex((idx) => Math.max(0, Math.min(idx, remaining - 1)));
    setIsCropping(false);
    setCompareOriginal(false);
    setActiveDrawer('none');
    if (remaining === 0) {
      setStudioOpen(false);
    }
    onNotify('Đã xóa trang khỏi phiên quét.');
  };

  // Pre-warm gradient field for instant Magnetic Snap-to-Corner as soon as Crop mode opens
  useEffect(() => {
    if (isCropping && magneticSnap && activePage?.originalDataUrl) {
      prewarmCornerSnap(activePage.originalDataUrl);
    }
  }, [isCropping, magneticSnap, activePage?.originalDataUrl]);

  // Background per-page quality assessment ("Nên chụp lại" for blur/glare/dark/low-res)
  const qualitySigRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    let cancelled = false;
    const activeIds = new Set(pages.map((p) => p.id));
    for (const id of Array.from(qualitySigRef.current.keys())) {
      if (!activeIds.has(id)) {
        qualitySigRef.current.delete(id);
      }
    }
    const queue = pages.filter((p) => {
      const sig = `${p.originalDataUrl.length}:${p.corners.map((c) => `${c.x.toFixed(3)},${c.y.toFixed(3)}`).join(';')}`;
      return qualitySigRef.current.get(p.id) !== sig;
    });
    if (queue.length === 0) return;

    (async () => {
      for (const p of queue) {
        if (cancelled) return;
        const sig = `${p.originalDataUrl.length}:${p.corners.map((c) => `${c.x.toFixed(3)},${c.y.toFixed(3)}`).join(';')}`;
        try {
          const result = await assessScanPageQuality(p.originalDataUrl, p.corners);
          if (cancelled) return;
          qualitySigRef.current.set(p.id, sig);
          setQualityMap((prev) => ({ ...prev, [p.id]: result }));
        } catch {
          /* ignore broken image */
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pages]);

  const handleReorderPages = (fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0 || fromIdx >= pages.length || toIdx >= pages.length) return;
    pushScanHistory();
    setPages((prev) => {
      const next = [...prev];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
    setActiveIndex(toIdx);
  };

  const handleRotatePageAt = async (idx: number) => {
    const target = pages[idx];
    if (!target) return;
    pushScanHistory();
    const updated: ScanPage = { ...target, rotation: (target.rotation + 90) % 360 };
    setIsProcessing(true);
    try {
      const processed = await processScanPage({
        originalDataUrl: updated.originalDataUrl,
        corners: updated.corners,
        filter: updated.filter,
        inkLayer: updated.inkLayer,
        brightness: updated.brightness,
        contrast: updated.contrast,
        sharpness: updated.sharpness ?? 60,
        rotation: updated.rotation,
        skewAngle: updated.skewAngle ?? 0,
        eraseStrokes: updated.eraseStrokes,
        autoTrimBorder: updated.autoTrimBorder ?? true,
        aspectPreset: updated.aspectPreset ?? 'auto',
        detectionMode: updated.detectionMode ?? resolveDetectionMode(mode),
        autoDenoise: updated.autoDenoise ?? cvFlagsRef.current.enableAutoDenoise,
      });
      updated.processedDataUrl = processed.dataUrl;
      updated.width = processed.width;
      updated.height = processed.height;
      setPages((prev) => prev.map((p, i) => (i === idx ? updated : p)));
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDeletePageAt = (idx: number) => {
    if (idx < 0 || idx >= pages.length) return;
    pushScanHistory();
    const remaining = pages.length - 1;
    setPages((prev) => prev.filter((_, i) => i !== idx));
    setActiveIndex((cur) => Math.max(0, Math.min(cur > idx ? cur - 1 : cur, Math.max(0, remaining - 1))));
    if (remaining === 0) {
      setStudioOpen(false);
      setMatrixOpen(false);
    }
    onNotify(`Đã xóa Trang ${idx + 1}.`);
  };

  const handleRetakePageAt = (idx: number) => {
    const target = pages[idx];
    if (!target) return;
    retakePageIdRef.current = target.id;
    setRetakePageIndex(idx);
    setActiveIndex(idx);
    setMatrixOpen(false);
    setActiveDrawer('none');
    setIsCropping(false);
    setIsErasing(false);
    setCompareOriginal(false);
    startCamera('environment', undefined, true);
    onNotify(`Đang chụp lại Trang ${idx + 1} — chụp 1 ảnh để thay thế.`);
  };

  const handleSelectSubmitPreset = async (presetId: SubmitPresetId) => {
    setSubmitPreset(presetId);
    try {
      localStorage.setItem('panda.scan.submitPreset', presetId);
    } catch {
      /* ignore */
    }
    const preset = getSubmitPreset(presetId);
    if (preset.dpi !== undefined) setDpi(preset.dpi);
    if (preset.pageSize !== undefined) setPageSize(preset.pageSize);
    if (preset.quality !== undefined) setQuality(preset.quality);
    if (preset.targetMb !== undefined) setPresetTargetMb(preset.targetMb);
    if (preset.searchable !== undefined) setPresetSearchable(preset.searchable);
    if (preset.style && pages.length > 0) {
      const targetFilter: FilterPreset =
        preset.style === 'bw'
          ? 'bw'
          : preset.style === 'gray'
          ? 'gray-clean'
          : preset.style === 'original'
          ? 'original'
          : 'whiten';
      const needsReprocess = pages.some((p) => p.filter !== targetFilter);
      if (needsReprocess) {
        await applyFilterToAllPages(targetFilter);
      }
    }
    onNotify(`Đã áp dụng chuẩn "${preset.label}" (${preset.short}).`);
  };

  const handleSaveCurrentImage = async () => {
    if (!activePage) return;
    const blob = await dataUrlToDpiJpegBlob(activePage.processedDataUrl, {
      pageSize,
      orientation,
      dpi,
      quality,
    });
    const cleanName = (docTitle.trim() || 'Tai-lieu-PandaPDF').replace(/\.pdf$/i, '');
    downloadBlob(blob, `${cleanName}-trang-${activeIndex + 1}.jpg`);
    setActiveDrawer('none');
    onNotify(
      `Đã lưu ảnh Trang ${activeIndex + 1}${dpi > 0 ? ` (${dpi} DPI)` : ''} về máy!`
    );
  };

  const handleExportZipImages = async () => {
    if (pages.length === 0) return;
    setIsProcessing(true);
    setExportLabel(`Đang nén ${pages.length} ảnh (.ZIP)`);
    setExportProgress(10);
    try {
      const zip = new JSZip();
      const cleanName = (docTitle.trim() || 'Tai-lieu-PandaPDF').replace(/\.pdf$/i, '');
      for (let i = 0; i < pages.length; i++) {
        const imgBlob = await dataUrlToDpiJpegBlob(pages[i].processedDataUrl, {
          pageSize,
          orientation,
          dpi,
          quality,
        });
        const buf = await imgBlob.arrayBuffer();
        zip.file(`${cleanName}-trang-${String(i + 1).padStart(2, '0')}.jpg`, buf);
        setExportProgress(Math.min(88, Math.round(14 + ((i + 1) / pages.length) * 74)));
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      setExportProgress(100);
      downloadBlob(zipBlob, `${cleanName}-anh.zip`);
      setActiveDrawer('none');
      onNotify(`Đã tải trọn bộ ${pages.length} ảnh (.ZIP)${dpi > 0 ? ` · ${dpi} DPI` : ''}!`);
    } finally {
      setIsProcessing(false);
      setExportProgress(0);
    }
  };

  const handleQuickSharePdf = async () => {
    if (pages.length === 0) return;
    setIsProcessing(true);
    setExportLabel('Đang tạo tệp PDF để chia sẻ');
    setExportProgress(10);
    try {
      const cleanName = (docTitle.trim() || 'Tai-lieu-PandaPDF').replace(/\.pdf$/i, '');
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
        (p) => setExportProgress(p)
      );
      setActiveDrawer('none');
      await shareOrDownloadBlob(blob, `${cleanName}.pdf`);
    } finally {
      setIsProcessing(false);
      setExportProgress(0);
    }
  };

  const handleRunOcrOnActivePage = async () => {
    if (!activePage || ocrRunning) return;
    setActiveDrawer('ocr');
    setOcrRunning(true);
    setOcrProgress(8);
    setOcrText('');
    try {
      const worker = await createWorker('vie+eng', 1, {
        logger: (m) => {
          if (typeof m.progress === 'number') {
            setOcrProgress(Math.max(10, Math.round(m.progress * 100)));
          }
        },
      });
      const {
        data: { text },
      } = await worker.recognize(activePage.processedDataUrl);
      await worker.terminate();
      setOcrText(text.trim() || '(Không phát hiện thấy ký tự văn bản rõ nét trên trang này)');
    } catch {
      onNotify('Không thể nhận dạng văn bản lúc này. Bạn hãy thử lại nhé.');
    } finally {
      setOcrRunning(false);
    }
  };

  const handleRetakeActivePage = () => {
    if (!activePage) return;
    retakePageIdRef.current = activePage.id;
    setRetakePageIndex(activeIndex);
    setActiveDrawer('none');
    setIsCropping(false);
    setIsErasing(false);
    setCompareOriginal(false);
    startCamera('environment', undefined, true);
    onNotify(`Đang chụp lại Trang ${activeIndex + 1} — chụp 1 ảnh để thay thế.`);
  };

  const handleCombinePagesGridOnA4 = async (layout: '2up' | '4up') => {
    if (pages.length < 2) {
      onNotify('Cần ít nhất 2 trang đã quét để ghép lên 1 tờ A4.');
      return;
    }
    const maxTake = layout === '4up' ? 4 : 2;
    const startIdx = Math.min(activeIndex, Math.max(0, pages.length - Math.min(pages.length, maxTake)));
    const selected = pages.slice(startIdx, startIdx + maxTake);
    setIsProcessing(true);
    setExportLabel(`Đang ghép ${selected.length} trang lên 1 tờ A4`);
    setExportProgress(25);
    try {
      const combined = await combineImagesGridOnA4(
        selected.map((p) => p.processedDataUrl),
        layout,
        selected.map((p, i) => p.label || `Trang ${startIdx + i + 1}`)
      );
      const newPage: ScanPage = {
        id: `collage_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        originalDataUrl: combined.dataUrl,
        processedDataUrl: combined.dataUrl,
        corners: FULL_FRAME_CORNERS,
        filter: 'original',
        brightness: 0,
        contrast: 0,
        sharpness: 40,
        rotation: 0,
        width: combined.width,
        height: combined.height,
        label: `Ghép ${selected.length} ảnh / A4`,
      };
      setPages((prev) => [...prev, newPage]);
      setActiveIndex(pages.length);
      setActiveDrawer('none');
      setExportProgress(100);
      onNotify(`Đã ghép ${selected.length} trang lên 1 tờ A4 chuẩn 300 DPI!`);
    } catch {
      onNotify('Không thể ghép trang lên A4. Bạn hãy thử lại.');
    } finally {
      setIsProcessing(false);
      setExportProgress(0);
    }
  };

  const switchReviewPage = useCallback(
    (nextIndex: number) => {
      const clamped = Math.max(0, Math.min(pages.length - 1, nextIndex));
      if (clamped === activeIndex) return;
      const dir = clamped > activeIndex ? 1 : -1;
      setCompareOriginal(false);
      setActiveIndex(clamped);
      setPageTransitionOffset(dir * 30);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          setPageTransitionOffset(0);
        });
      });
    },
    [activeIndex, pages.length]
  );

  // Smoothly keep the active "Tờ N" chip centered when swiping or switching sheets
  useEffect(() => {
    if (activeDrawer !== 'filters' || !sheetTabsRef.current) return;
    const activeChip = sheetTabsRef.current.children[activeIndex] as HTMLElement | undefined;
    if (activeChip && typeof activeChip.scrollIntoView === 'function') {
      activeChip.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
    }
  }, [activeIndex, activeDrawer]);

  // Keyboard Left/Right navigation in Step 2 preview
  useEffect(() => {
    if (!studioOpen || cameraOpen || isCropping || showExportPreview || activeDrawer === 'rename' || pages.length <= 1) {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'ArrowLeft' && activeIndex > 0) {
        e.preventDefault();
        switchReviewPage(activeIndex - 1);
      } else if (e.key === 'ArrowRight' && activeIndex < pages.length - 1) {
        e.preventDefault();
        switchReviewPage(activeIndex + 1);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [studioOpen, cameraOpen, isCropping, showExportPreview, activeDrawer, pages.length, activeIndex, switchReviewPage]);

  const handleStageTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (zoomed || isCropping || isErasing || compareOriginal || pages.length <= 1 || e.touches.length !== 1) return;
    touchStartXRef.current = e.touches[0].clientX;
    touchStartYRef.current = e.touches[0].clientY;
    touchStartTimeRef.current = performance.now();
    swipeLockedAxisRef.current = null;
    setIsSwiping(false);
  };

  const handleStageTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (
      zoomed ||
      isCropping ||
      pages.length <= 1 ||
      touchStartXRef.current === null ||
      touchStartYRef.current === null ||
      e.touches.length !== 1
    ) {
      return;
    }
    const dx = e.touches[0].clientX - touchStartXRef.current;
    const dy = e.touches[0].clientY - touchStartYRef.current;
    if (!swipeLockedAxisRef.current) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      swipeLockedAxisRef.current = Math.abs(dx) > Math.abs(dy) * 1.1 ? 'x' : 'y';
    }
    if (swipeLockedAxisRef.current !== 'x') return;

    const atStartEdge = activeIndex === 0 && dx > 0;
    const atEndEdge = activeIndex === pages.length - 1 && dx < 0;
    const damp = atStartEdge || atEndEdge ? 0.25 : 0.82;
    setIsSwiping(true);
    setSwipeOffsetX(Math.max(-140, Math.min(140, dx * damp)));
  };

  const handleStageTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (zoomed || isCropping || touchStartXRef.current === null) return;
    const dx = e.changedTouches[0].clientX - touchStartXRef.current;
    const dt = Math.max(1, performance.now() - touchStartTimeRef.current);
    const velocity = Math.abs(dx) / dt;
    const wasHorizontal = swipeLockedAxisRef.current === 'x' || (swipeLockedAxisRef.current === null && Math.abs(dx) > 48);

    touchStartXRef.current = null;
    touchStartYRef.current = null;
    swipeLockedAxisRef.current = null;
    setIsSwiping(false);
    setSwipeOffsetX(0);

    if (wasHorizontal && (Math.abs(dx) > 46 || (Math.abs(dx) > 22 && velocity > 0.35))) {
      if (dx < 0 && activeIndex < pages.length - 1) {
        switchReviewPage(activeIndex + 1);
      } else if (dx > 0 && activeIndex > 0) {
        switchReviewPage(activeIndex - 1);
      }
    }
  };

  const handleConfirmExportFromPreview = async (
    compiledBlob: Blob,
    cleanFileName: string,
    finalPageCount?: number,
    firstThumb?: string,
    extraMeta?: { category?: DocCategory; ocrText?: string }
  ) => {
    if (pages.length === 0) return;
    const category: DocCategory =
      extraMeta?.category ??
      (mode === 'id-card' ? 'CCCD / Thẻ' : mode === 'receipt' ? 'Hóa đơn' : 'Tài liệu');

    const docRecord: SavedDocument = {
      id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanFileName,
      category,
      pageCount: finalPageCount || pages.length,
      sizeBytes: compiledBlob.size,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      thumbnailDataUrl: firstThumb || pages[0].processedDataUrl,
      blob: compiledBlob,
      ocrText: extraMeta?.ocrText,
    };

    if (preferences.autoSaveToLibrary) {
      await onSaveDocument(docRecord);
    }
    downloadBlob(compiledBlob, docRecord.name);
    setExportedDoc(docRecord);
    setShowExportPreview(false);
    onNotify(`Đã xuất ${docRecord.name} (${formatBytes(compiledBlob.size)})`);
  };

  const handleSelectNextToolFromPreview = async (
    nextToolId: ToolId,
    compiledBlob: Blob,
    cleanFileName: string,
    finalPageCount?: number,
    firstThumb?: string
  ) => {
    if (pages.length === 0) return;
    const category: DocCategory =
      mode === 'id-card' ? 'CCCD / Thẻ' : mode === 'receipt' ? 'Hóa đơn' : 'Tài liệu';

    const docRecord: SavedDocument = {
      id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: cleanFileName,
      category,
      pageCount: finalPageCount || pages.length,
      sizeBytes: compiledBlob.size,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      thumbnailDataUrl: firstThumb || pages[0].processedDataUrl,
      blob: compiledBlob,
    };

    if (preferences.autoSaveToLibrary) {
      await onSaveDocument(docRecord);
    }
    setShowExportPreview(false);
    setStudioOpen(false);
    onOpenToolWithDoc(nextToolId, docRecord);
    const nextMeta = PDF24_TOOLS.find((t) => t.id === nextToolId);
    onNotify(`Đã chuyển tài liệu sang ${nextMeta?.title ?? 'công cụ tiếp theo'}!`);
  };

  const visibleFilters =
    filterGroup === 'all' ? FILTERS : FILTERS.filter((f) => f.group === filterGroup);
  const activeFilterMeta = FILTERS.find((f) => f.id === activePage?.filter);

  const activeDraggingPoint = !cropDragTarget
    ? null
    : cropDragTarget.kind === 'corner'
    ? draftCorners[cropDragTarget.index]
    : lerpPoint(
        draftCorners[CROP_EDGES[cropDragTarget.edgeIndex][0]],
        draftCorners[CROP_EDGES[cropDragTarget.edgeIndex][1]],
        0.5
      );

  const scannerSteps: StepItem[] = [
    { id: 1, label: 'Chụp / Chọn ảnh', shortLabel: '1. Chụp' },
    { id: 2, label: 'Chỉnh mép & Lọc', shortLabel: '2. Chỉnh', disabled: pages.length === 0 },
    { id: 3, label: 'Xem & Công cụ tiếp theo', shortLabel: '3. Tiếp theo', disabled: pages.length === 0 },
  ];

  const handleJumpScannerStep = (stepId: number) => {
    if (stepId === 1) {
      setShowExportPreview(false);
      setIsCropping(false);
      setActiveDrawer('none');
      setStudioOpen(false);
      return;
    }
    if (pages.length === 0) return;
    if (stepId === 2) {
      setShowExportPreview(false);
      setStudioOpen(true);
      setIsCropping(false);
      setActiveDrawer('none');
    } else if (stepId === 3) {
      setIsCropping(false);
      setActiveDrawer('none');
      setShowExportPreview(true);
    }
  };

  useBackHandler(Boolean(exportedDoc), () => setExportedDoc(null), 55);
  useBackHandler(importPickerOpen, () => setImportPickerOpen(false), 48);
  useBackHandler(cameraOpen && quickReviewIndex !== null, () => setQuickReviewIndex(null), 42);
  useBackHandler(cameraOpen && cameraMoreOpen, () => setCameraMoreOpen(false), 40);
  useBackHandler(cameraOpen, stopCamera, 36);
  useBackHandler(studioOpen && isCropping, () => setIsCropping(false), 32);
  useBackHandler(studioOpen && activeDrawer !== 'none', () => setActiveDrawer('none'), 28);
  useBackHandler(studioOpen && !isCropping, () => setStudioOpen(false), 24);

  return (
    <div className="space-y-4">
      {/* Accessible sr-only native pickers:
          1) galleryInputId (accept="image/*") -> Quick Phone Photo Gallery / Recent Albums
          2) nativeCameraInputId (capture="environment") -> Native HD System Camera
          3) deviceFileInputId (NO accept restriction!) -> Full System File & Folder Manager (Zalo, Download, DCIM, SD Card, full Gallery, Drive) */}
      <input
        id={galleryInputId}
        type="file"
        accept="image/*"
        multiple={mode !== 'id-card'}
        onChange={handleFilesSelected}
        className="sr-only"
      />
      <input
        id={nativeCameraInputId}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFilesSelected}
        className="sr-only"
      />
      <input
        id={deviceFileInputId}
        type="file"
        multiple={mode !== 'id-card'}
        onChange={handleFilesSelected}
        className="sr-only"
      />

      {/* =====================================================================
       * FULLSCREEN IMMERSIVE CAMERA SCANNER (CamScanner-Style Instant Multi-Shot)
       * ===================================================================== */}
      {cameraOpen && (
        <div className="fixed inset-0 z-50 bg-[#0D0F0E] flex flex-col select-none">
          {/* Huge Edge-to-Edge Live Viewfinder */}
          <div
            ref={videoContainerRef}
            onClick={(e) => {
              if (cameraMoreOpen) {
                setCameraMoreOpen(false);
                return;
              }
              handleTapToFocus(e);
            }}
            className="relative flex-1 w-full overflow-hidden bg-black cursor-crosshair"
          >
            <video
              ref={videoRef}
              playsInline
              muted
              autoPlay
              onLoadedMetadata={(e) => {
                e.currentTarget.play().catch(() => {});
              }}
              className="absolute inset-0 w-full h-full object-cover"
            />

            {/* Minimal Floating Top Scrim Bar */}
            <div
              onClick={(e) => e.stopPropagation()}
              className="absolute top-0 inset-x-0 z-20 px-2.5 sm:px-5 pt-[max(0.65rem,env(safe-area-inset-top))] pb-3 bg-gradient-to-b from-black/75 via-black/35 to-transparent flex items-center justify-between gap-2"
            >
              <button
                type="button"
                onClick={() => {
                  const backToStudio = cameraReturnToStudioRef.current && pages.length > 0;
                  stopCamera();
                  if (backToStudio) {
                    setStudioOpen(true);
                    setActiveDrawer('none');
                  }
                }}
                aria-label="Đóng camera"
                className="min-h-[42px] min-w-[42px] px-2.5 rounded-full bg-black/45 backdrop-blur-md text-white hover:bg-white/20 flex items-center justify-center gap-1 shrink-0 text-xs font-bold whitespace-nowrap"
              >
                <ArrowLeft className="w-4 h-4" />
                <span className="hidden sm:inline">Đóng</span>
              </button>

              {/* Compact Scan Mode Selector */}
              <div className="flex items-center gap-1 bg-black/45 backdrop-blur-md rounded-full p-1 overflow-x-auto no-scrollbar max-w-[68vw]">
                {SCAN_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMode(m.id)}
                    className={`min-h-[32px] px-2.5 rounded-full text-[11px] font-bold whitespace-nowrap shrink-0 transition-colors ${
                      mode === m.id
                        ? 'bg-[#2ED3A3] text-[#0B1612]'
                        : 'text-white/80 hover:text-white'
                    }`}
                  >
                    {m.id === 'document' ? 'Tài liệu' : m.id === 'id-card' ? 'CCCD' : m.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                {rearLenses.length > 1 && cameraFacing === 'environment' && (
                  <button
                    type="button"
                    onClick={cycleRearLens}
                    aria-label="Chuyển ống kính sau"
                    className="min-h-[42px] px-2.5 rounded-full bg-black/45 backdrop-blur-md text-white hover:bg-white/20 text-[11px] font-bold whitespace-nowrap"
                  >
                    Ống kính
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const nextFacing = cameraFacing === 'environment' ? 'user' : 'environment';
                    setCameraFacing(nextFacing);
                    startCamera(nextFacing);
                  }}
                  aria-label="Đổi camera"
                  className="min-h-[42px] min-w-[42px] rounded-full bg-black/45 backdrop-blur-md text-white hover:bg-white/20 flex items-center justify-center"
                >
                  <RefreshCw className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* Subtle 3x3 Alignment Guide Grid */}
            {showGrid && (
              <div className="pointer-events-none absolute inset-4 sm:inset-8 border border-white/20 rounded-xl">
                <div className="absolute inset-x-0 top-1/3 border-t border-white/15" />
                <div className="absolute inset-x-0 top-2/3 border-t border-white/15" />
                <div className="absolute inset-y-0 left-1/3 border-l border-white/15" />
                <div className="absolute inset-y-0 left-2/3 border-l border-white/15" />
              </div>
            )}

            {/* Tap-to-Select Sheet Pin + Quick Reset Pill (for messy overlapping paper piles) */}
            {selectedSheetSeed && autoCornerCrop && (
              <>
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 z-10"
                  style={{
                    left: `${selectedSheetSeed.display.x * 100}%`,
                    top: `${selectedSheetSeed.display.y * 100}%`,
                  }}
                >
                  <div className="w-4 h-4 rounded-full border-2 border-[#2ED3A3] bg-[#2ED3A3]/25 shadow-sm" />
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedSheetSeed(null);
                    selectedSheetSeedRef.current = null;
                    trackerRef.current.reset();
                  }}
                  className="absolute bottom-3.5 left-3.5 z-20 min-h-[34px] px-3 rounded-full bg-black/70 border border-[#2ED3A3]/55 text-[#6EE7C8] text-[11px] font-bold backdrop-blur-md inline-flex items-center gap-1.5 hover:bg-black/85"
                >
                  <span>Đang chọn tờ tại điểm chạm</span>
                  <X className="w-3.5 h-3.5" />
                </button>
              </>
            )}

            {/* Tap-to-Focus Reticle */}
            {focusRing && (
              <div
                className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 transition-transform duration-200"
                style={{
                  left: `${focusRing.x * 100}%`,
                  top: `${focusRing.y * 100}%`,
                  transform: `translate(-50%, -50%) scale(${focusRing.locked ? 0.88 : 1.08})`,
                }}
              >
                <div
                  className={`w-16 h-16 rounded-xl border-2 transition-colors ${
                    focusRing.locked ? 'border-[#2ED3A3]' : 'border-[#FACC15]'
                  }`}
                />
              </div>
            )}

            {/* Silky 60 FPS Smooth Document Corner Tracking Mesh (Direct rAF SVG DOM Refs) */}
            {autoCornerCrop && (
              <>
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className="pointer-events-none absolute inset-0 w-full h-full"
                >
                  <g ref={quadSvgGroupRef} style={{ opacity: 0 }}>
                    {/* Subtle emerald outer aura */}
                    <polygon
                      ref={quadGlowRef}
                      points="10,10 90,10 90,90 10,90"
                      fill="none"
                      stroke="rgba(46, 211, 163, 0.22)"
                      strokeWidth="0.95"
                      strokeLinejoin="round"
                    />
                    {/* Crisp clean scanner wireframe with ultra-light tint so document stays clear */}
                    <polygon
                      ref={quadPolyRef}
                      points="10,10 90,10 90,90 10,90"
                      fill="rgba(46, 211, 163, 0.06)"
                      stroke="#2ED3A3"
                      strokeWidth="0.46"
                      strokeLinejoin="round"
                    />
                    {/* Perspective-aligned crisp corner L-brackets */}
                    {[0, 1, 2, 3].map((idx) => (
                      <path
                        key={idx}
                        ref={(el) => {
                          cornerAccentRefs.current[idx] = el;
                        }}
                        d=""
                        fill="none"
                        stroke="#6EE7C8"
                        strokeWidth="0.82"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ))}
                  </g>
                </svg>

                {/* Minimal Center Aim Reticle (auto-fades out once document edges lock cleanly) */}
                <div
                  aria-hidden="true"
                  className={`pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center transition-all duration-200 ${
                    cornerDetected ? 'opacity-0 scale-75' : 'opacity-100 scale-100'
                  }`}
                >
                  <div className="relative w-7 h-7 rounded-full border border-white/45">
                    <span className="absolute left-1/2 -top-1.5 -translate-x-1/2 w-[1.5px] h-1.5 rounded-full bg-white/55" />
                    <span className="absolute left-1/2 -bottom-1.5 -translate-x-1/2 w-[1.5px] h-1.5 rounded-full bg-white/55" />
                    <span className="absolute top-1/2 -left-1.5 -translate-y-1/2 h-[1.5px] w-1.5 rounded-full bg-white/55" />
                    <span className="absolute top-1/2 -right-1.5 -translate-y-1/2 h-[1.5px] w-1.5 rounded-full bg-white/55" />
                    <span className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-1 h-1 rounded-full bg-white/75" />
                  </div>
                </div>
              </>
            )}

            {/* Book 2-Page Mode: Center Vertical Spine Guide Line */}
            {mode === 'book' && (
              <div className="pointer-events-none absolute inset-y-6 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center">
                <span className="rounded-full bg-black/70 border border-[#2ED3A3]/60 px-2.5 py-0.5 text-[10px] font-bold text-[#2ED3A3] backdrop-blur-md whitespace-nowrap">
                  Gáy sách
                </span>
                <div className="w-0 flex-1 border-l-2 border-dashed border-[#2ED3A3]/75 my-1" />
              </div>
            )}

            {/* Camera Shutter Flash Animation */}
            {shutterFlash && (
              <div className="pointer-events-none absolute inset-0 bg-white/75 transition-opacity duration-150" />
            )}

            {/* Quiet Contextual Hint (Retake, CCCD side, Smart 6-Gate Quality Guard, Screen Mode, Plastic Sleeve, Book, or auto-shutter) */}
            {(retakePageIndex !== null ||
              mode === 'id-card' ||
              mode === 'screen' ||
              mode === 'plastic-sleeve' ||
              mode === 'book' ||
              glareWarning ||
              (autoCornerCrop && cornerDetected && !focusSharp) ||
              (autoShutter && (steadyProgress > 0 || Boolean(autoCaptureHint)))) && (
              <div className="pointer-events-none absolute top-[max(4.25rem,calc(env(safe-area-inset-top)+3.5rem))] inset-x-0 flex justify-center px-4 z-10">
                <div
                  className={`rounded-full backdrop-blur-md px-3.5 py-1.5 text-[11px] font-semibold text-center whitespace-nowrap max-w-[92vw] truncate ${
                    retakePageIndex !== null
                      ? 'bg-[#2F855A]/90 text-white border border-[#4ADE80]/50'
                      : autoShutter && steadyProgress > 0
                      ? 'bg-[#2F855A]/90 text-white border border-[#4ADE80]/60'
                      : glareWarning && mode === 'plastic-sleeve'
                      ? 'bg-amber-600/85 text-white border border-amber-300/40'
                      : autoCornerCrop && cornerDetected && !focusSharp
                      ? 'bg-amber-600/85 text-white border border-amber-300/40'
                      : 'bg-black/65 text-white'
                  }`}
                >
                  {retakePageIndex !== null
                    ? `Đang chụp lại Trang ${retakePageIndex + 1} · Nhấn chụp để thay thế`
                    : mode === 'id-card'
                    ? activeIdSide === 'front'
                      ? 'Đưa MẶT TRƯỚC CCCD vào giữa khung'
                      : 'Đưa MẶT SAU CCCD vào giữa khung'
                    : autoShutter && steadyProgress > 0
                    ? `Giữ yên để tự chụp (${steadyProgress}%)`
                    : autoShutter && autoCaptureHint
                    ? autoCaptureHint
                    : glareWarning && mode === 'plastic-sleeve'
                    ? 'Cảnh báo lóa đèn lớn — nghiêng nhẹ máy 10–15°'
                    : autoCornerCrop && cornerDetected && !focusSharp
                    ? 'Ảnh đang mờ — giữ chắc tay hoặc chạm lấy nét'
                    : mode === 'screen'
                    ? 'Chế độ Màn hình · Bắt 4 góc máy chiếu/slide & nắn phẳng phối cảnh'
                    : mode === 'plastic-sleeve'
                    ? 'Bìa bóng · Tự tắt flash, nghiêng nhẹ máy 10° để giảm chói đèn'
                    : glareWarning
                    ? 'Vùng sáng chói cao — tránh nguồn đèn rọi trực tiếp'
                    : 'Sách 2 trang · Căn gáy sách theo đường nét đứt, tự tách 2 trang'}
                </div>
              </div>
            )}

            {/* Optical Zoom Presets (Bottom-Center of Viewfinder when hardware zoom supported) */}
            {zoomCaps && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 inline-flex items-center gap-1 rounded-full bg-black/60 border border-white/15 p-1 backdrop-blur-md"
              >
                {[1, 1.5, 2]
                  .filter((z) => z >= zoomCaps.min - 0.05 && z <= zoomCaps.max + 0.05)
                  .map((z) => (
                    <button
                      key={z}
                      type="button"
                      onClick={() => applyCameraZoom(z)}
                      className={`min-w-[36px] h-7 px-2 rounded-full text-[11px] font-bold tabular-nums transition-colors ${
                        Math.abs(cameraZoom - z) < 0.2
                          ? 'bg-[#2ED3A3] text-[#0B1612]'
                          : 'text-white/80 hover:text-white'
                      }`}
                    >
                      {z}x
                    </button>
                  ))}
              </div>
            )}

            {/* Floating Stacked Page Counter Card on Bottom-Right of Viewfinder (Matches Reference Screenshot!) */}
            {mode !== 'id-card' && pages.length > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  openReviewStudioFromCamera(pages.length - 1, false);
                }}
                aria-label={`Xem ${pages.length} trang đã quét`}
                className={`absolute bottom-3.5 right-3.5 z-20 group transition-transform duration-200 active:scale-95 ${
                  badgeBump ? 'scale-110' : 'scale-100'
                }`}
              >
                <div className="relative w-[52px] h-[64px]">
                  {pages.length > 1 && (
                    <div className="absolute inset-0 rounded-md bg-white/80 border border-black/15 rotate-[6deg] translate-x-0.5 translate-y-0.5 shadow-md" />
                  )}
                  <div className="relative w-full h-full rounded-md bg-white border border-white shadow-lg overflow-hidden flex items-center justify-center">
                    <img
                      src={pages[pages.length - 1].processedDataUrl}
                      alt={`Trang ${pages.length}`}
                      className="w-full h-full object-cover opacity-30"
                    />
                    <span className="absolute inset-0 flex items-center justify-center">
                      <span className="min-w-[26px] h-[26px] px-1.5 rounded-full bg-[#19A974] text-white text-xs font-extrabold font-mono tabular-nums flex items-center justify-center shadow-sm">
                        {pages.length}
                      </span>
                    </span>
                  </div>
                </div>
              </button>
            )}
          </div>

          {/* Dark Control Deck Below Viewfinder (CamScanner Ergonomic Structure) */}
          <div className="relative z-20 bg-[#181A19] border-t border-white/10">
            {/* Expandable Compact More Options Drawer inside Camera */}
            {cameraMoreOpen && (
              <div className="px-4 py-3 border-b border-white/10 bg-[#1E2220] space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setAutoWhiten((v) => !v)}
                      className={`min-h-[38px] px-3 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
                        autoWhiten
                          ? 'bg-[#2F855A] text-white'
                          : 'bg-white/10 text-white/75 hover:bg-white/15'
                      }`}
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>Tự làm trắng: {autoWhiten ? 'Bật' : 'Tắt'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => setShowGrid((g) => !g)}
                      className={`min-h-[38px] px-3 rounded-xl text-xs font-bold inline-flex items-center gap-1.5 transition-colors ${
                        showGrid
                          ? 'bg-[#2F855A] text-white'
                          : 'bg-white/10 text-white/75 hover:bg-white/15'
                      }`}
                    >
                      <Grid className="w-3.5 h-3.5" />
                      <span>Lưới 3×3: {showGrid ? 'Bật' : 'Tắt'}</span>
                    </button>

                    <label
                      htmlFor={nativeCameraInputId}
                      className="cursor-pointer min-h-[38px] px-3 rounded-xl bg-white/10 hover:bg-white/15 text-white text-xs font-bold inline-flex items-center gap-1.5"
                    >
                      <Camera className="w-3.5 h-3.5 text-[#2ED3A3]" />
                      <span>Camera gốc HD</span>
                    </label>
                  </div>

                  <button
                    type="button"
                    onClick={() => setCameraMoreOpen(false)}
                    aria-label="Đóng tùy chọn"
                    className="min-h-[36px] min-w-[36px] rounded-xl bg-white/10 text-white/80 hover:text-white flex items-center justify-center"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Toggleable CV Pipeline Modules (for side-by-side comparison & tuning) */}
                <div className="pt-2 border-t border-white/10 flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-white/50 mr-1">
                    Thuật toán CV:
                  </span>
                  {(
                    [
                      ['enableContourDetector', 'Contour DP'],
                      ['enableLineDetector', 'Hough Line'],
                      ['enableAnchorEdgeDetector', 'Mép giấy'],
                      ['enableTextRegionScoring', 'Nhận vùng chữ'],
                      ['enableTopSheetStackIsolation', 'Tách tờ trên cùng'],
                      ['enableSubpixelCornerRefinement', 'Khóa góc 2D'],
                      ['enableTemporalTracking', 'Chống rung khung'],
                      ['enableAutoDenoise', 'Khử nhiễu tự động'],
                    ] as const
                  ).map(([flagKey, label]) => {
                    const active = cvFlags[flagKey];
                    return (
                      <button
                        key={flagKey}
                        type="button"
                        onClick={() =>
                          setCvFlags((prev) => ({ ...prev, [flagKey]: !prev[flagKey] }))
                        }
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                          active
                            ? 'bg-[#2ED3A3]/20 text-[#6EE7C8] border border-[#2ED3A3]/45'
                            : 'bg-white/5 text-white/55 border border-white/10 hover:text-white/80'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Row 1: 5 Crisp Utility Icons (Matching Reference Layout) */}
            <div className="max-w-lg mx-auto grid grid-cols-5 items-center px-2 py-1.5 border-b border-white/[0.07]">
              <button
                type="button"
                onClick={() => setBatchMode((v) => !v)}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  batchMode ? 'text-[#2ED3A3]' : 'text-white/70 hover:text-white'
                }`}
                aria-label="Chuyển chế độ chụp nhiều trang hoặc đơn trang"
              >
                <Layers className="w-5 h-5" />
                <span className="text-[10px] font-semibold whitespace-nowrap">
                  {batchMode ? 'Nhiều trang' : '1 trang'}
                </span>
              </button>

              <button
                type="button"
                onClick={toggleTorch}
                disabled={!torchSupported}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors disabled:opacity-35 ${
                  torchOn ? 'text-[#FACC15]' : 'text-white/70 hover:text-white'
                }`}
                aria-label="Bật tắt đèn flash"
              >
                {torchOn ? <Flashlight className="w-5 h-5" /> : <ZapOff className="w-5 h-5" />}
                <span className="text-[10px] font-semibold whitespace-nowrap">
                  {torchOn ? 'Đèn bật' : 'Flash'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setAutoCornerCrop((v) => !v)}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  autoCornerCrop ? 'text-[#2ED3A3]' : 'text-white/70 hover:text-white'
                }`}
                aria-label="Bật tắt tự canh góc"
              >
                <ScanLine className="w-5 h-5" />
                <span className="text-[10px] font-semibold whitespace-nowrap">Canh góc</span>
              </button>

              <button
                type="button"
                onClick={() => setAutoShutter((v) => !v)}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  autoShutter ? 'text-[#FACC15]' : 'text-white/70 hover:text-white'
                }`}
                aria-label="Bật tắt tự động chụp"
              >
                <Sparkles className="w-5 h-5" />
                <span className="text-[10px] font-bold whitespace-nowrap">
                  {autoShutter ? 'AUTO bật' : 'Tự chụp'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setCameraMoreOpen((v) => !v)}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  cameraMoreOpen ? 'text-[#2ED3A3]' : 'text-white/70 hover:text-white'
                }`}
                aria-label="Tùy chọn thêm"
              >
                <MoreHorizontal className="w-5 h-5" />
                <span className="text-[10px] font-semibold whitespace-nowrap">Thêm</span>
              </button>
            </div>

            {/* Row 2: Live Scanned Pages Review Strip (Shows Temp Memory Pages Right Inside Camera!) */}
            {mode !== 'id-card' && pages.length > 0 && (
              <div className="max-w-2xl mx-auto px-3 pt-2 pb-1 space-y-1.5 border-b border-white/[0.06]">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <div className="text-white/75 font-medium flex items-center gap-1.5 min-w-0 truncate">
                    <span className="font-mono tabular-nums font-bold text-[#2ED3A3]">
                      Đã quét {pages.length} trang
                    </span>
                    <span aria-hidden="true" className="text-white/35">·</span>
                    <span className="text-white/55 truncate">
                      {pendingCaptureIds.length > 0
                        ? `Đang xử lý ${pendingCaptureIds.length} ảnh...`
                        : 'Chạm ảnh để xem nhanh'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => openReviewStudioFromCamera(pages.length - 1, false)}
                    className="text-[#2ED3A3] hover:text-[#6EE7C8] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <span>Chỉnh &amp; Xuất</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>

                <div
                  ref={filmstripRef}
                  className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar"
                >
                  {pages.map((p, idx) => {
                    const isWorking = pendingCaptureIds.includes(p.id);
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => setQuickReviewIndex(idx)}
                        className="relative shrink-0 w-[46px] h-[62px] rounded-lg overflow-hidden bg-white border border-white/25 hover:border-[#2ED3A3] active:scale-95 transition-all"
                        aria-label={`Xem nhanh trang ${idx + 1}`}
                      >
                        <img
                          src={p.processedDataUrl}
                          alt={`Trang ${idx + 1}`}
                          className="w-full h-full object-contain bg-white"
                        />
                        {isWorking && (
                          <span className="absolute inset-0 bg-black/45 flex items-center justify-center">
                            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#2ED3A3]" />
                          </span>
                        )}
                        <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 text-white text-[9px] font-mono tabular-nums font-bold px-1 leading-tight">
                          {idx + 1}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Row 3: Iconic 3-Slot Shutter Row (Left: Scanned Preview / Finish, Center: White Shutter, Right: Thư viện) */}
            <div className="max-w-lg mx-auto grid grid-cols-3 items-center px-4 pt-3 pb-[max(0.85rem,env(safe-area-inset-bottom))]">
              {/* Left Slot: Latest Scanned Thumbnail -> Review & Export */}
              <div className="flex items-center justify-start">
                {mode !== 'id-card' && pages.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => openReviewStudioFromCamera(pages.length - 1, false)}
                    className="group flex items-center gap-2.5 text-left active:scale-95 transition-transform"
                  >
                    <div className="relative w-12 h-[60px] rounded-lg overflow-hidden bg-white border-2 border-[#2ED3A3] shadow-md shrink-0">
                      <img
                        src={pages[pages.length - 1].processedDataUrl}
                        alt="Trang vừa quét"
                        className="w-full h-full object-contain bg-white"
                      />
                      <span className="absolute top-0.5 right-0.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#19A974] text-white text-[10px] font-mono tabular-nums font-extrabold flex items-center justify-center">
                        {pages.length}
                      </span>
                    </div>
                    <div className="flex flex-col min-w-0">
                      <span className="text-xs font-extrabold text-white whitespace-nowrap">
                        Xong ({pages.length})
                      </span>
                      <span className="text-[10px] text-[#2ED3A3] whitespace-nowrap">
                        Xem &amp; Xuất →
                      </span>
                    </div>
                  </button>
                ) : (
                  <label
                    htmlFor={nativeCameraInputId}
                    className="cursor-pointer min-h-[52px] px-2.5 rounded-2xl text-white/80 hover:text-white flex flex-col items-center justify-center gap-1"
                  >
                    <Camera className="w-5 h-5" />
                    <span className="text-[11px] font-semibold whitespace-nowrap">Chụp HD</span>
                  </label>
                )}
              </div>

              {/* Center Slot: Big Tactile White Circular Shutter Button */}
              <div className="flex items-center justify-center">
                <button
                  type="button"
                  onClick={handleCaptureFrame}
                  aria-label="Chụp trang tài liệu"
                  className="relative w-[74px] h-[74px] rounded-full flex items-center justify-center active:scale-[0.92] transition-transform"
                >
                  <svg className="absolute inset-0 w-full h-full -rotate-90" viewBox="0 0 80 80">
                    <circle
                      cx="40"
                      cy="40"
                      r="36"
                      fill="none"
                      stroke="rgba(255,255,255,0.32)"
                      strokeWidth="4.5"
                    />
                    <circle
                      cx="40"
                      cy="40"
                      r="36"
                      fill="none"
                      stroke="#2ED3A3"
                      strokeWidth="4.5"
                      strokeDasharray={226.2}
                      strokeDashoffset={
                        autoShutter && steadyProgress > 0
                          ? 226.2 * (1 - steadyProgress / 100)
                          : cornerDetected
                          ? 0
                          : 226.2
                      }
                      strokeLinecap="round"
                      className="transition-all duration-150"
                    />
                  </svg>
                  <span className="w-[60px] h-[60px] rounded-full bg-white shadow-inner flex items-center justify-center" />
                </button>
              </div>

              {/* Right Slot: Thư viện (Opens Dual Source Picker: Photo Gallery OR Full Device Folders) */}
              <div className="flex items-center justify-end">
                <button
                  type="button"
                  onClick={() => setImportPickerOpen(true)}
                  className="min-h-[52px] min-w-[64px] px-2 rounded-2xl text-white/85 hover:text-white active:scale-95 transition-transform flex flex-col items-center justify-center gap-1"
                >
                  <FolderOpen className="w-6 h-6 stroke-[1.75]" />
                  <span className="text-[11px] font-semibold whitespace-nowrap">Thư viện</span>
                </button>
              </div>
            </div>
          </div>

          {/* Instant In-Camera Quick Page Review Lightbox (Zero Camera Restart!) */}
          {quickReviewIndex !== null && pages[quickReviewIndex] && (
            <div className="absolute inset-0 z-40 bg-[#0D0F0E]/98 flex flex-col">
              <div className="h-14 px-3 sm:px-5 pt-[env(safe-area-inset-top)] border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setQuickReviewIndex(null)}
                  className="min-h-[40px] px-3 rounded-xl bg-white/10 hover:bg-white/18 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <ArrowLeft className="w-4 h-4" />
                  <span>Chụp tiếp</span>
                </button>

                <span className="text-xs sm:text-sm font-bold text-white font-mono tabular-nums">
                  Trang {quickReviewIndex + 1} / {pages.length}
                </span>

                <button
                  type="button"
                  onClick={() => {
                    const targetId = pages[quickReviewIndex].id;
                    const nextLen = pages.length - 1;
                    setPages((prev) => prev.filter((p) => p.id !== targetId));
                    if (nextLen <= 0) {
                      setQuickReviewIndex(null);
                      setActiveIndex(0);
                    } else {
                      const nextIdx = Math.min(quickReviewIndex, nextLen - 1);
                      setQuickReviewIndex(nextIdx);
                      setActiveIndex(nextIdx);
                    }
                    onNotify('Đã xóa trang vừa chọn.');
                  }}
                  className="min-h-[40px] px-3 rounded-xl bg-[#8C3B2B]/30 hover:bg-[#8C3B2B]/50 text-[#FCA5A5] text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Trash2 className="w-4 h-4" />
                  <span>Xóa</span>
                </button>
              </div>

              <div className="relative flex-1 min-h-0 flex items-center justify-center p-4 sm:p-6 overflow-hidden">
                {pages.length > 1 && quickReviewIndex > 0 && (
                  <button
                    type="button"
                    onClick={() => setQuickReviewIndex((i) => (i !== null ? Math.max(0, i - 1) : null))}
                    aria-label="Trang trước"
                    className="absolute left-3 z-10 w-10 h-10 rounded-full bg-black/60 border border-white/15 text-white flex items-center justify-center hover:bg-white/20"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                )}

                <img
                  src={pages[quickReviewIndex].processedDataUrl}
                  alt={`Xem nhanh trang ${quickReviewIndex + 1}`}
                  className="max-w-full max-h-full object-contain rounded-lg shadow-2xl bg-white"
                />

                {pages.length > 1 && quickReviewIndex < pages.length - 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      setQuickReviewIndex((i) => (i !== null ? Math.min(pages.length - 1, i + 1) : null))
                    }
                    aria-label="Trang sau"
                    className="absolute right-3 z-10 w-10 h-10 rounded-full bg-black/60 border border-white/15 text-white flex items-center justify-center hover:bg-white/20"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                )}
              </div>

              <div className="px-4 py-3 pb-[max(0.85rem,env(safe-area-inset-bottom))] bg-[#141716] border-t border-white/10 flex flex-col gap-3 shrink-0">
                <div className="flex items-center justify-center gap-2 overflow-x-auto no-scrollbar">
                  {pages.map((p, idx) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setQuickReviewIndex(idx)}
                      className={`relative shrink-0 w-11 h-14 rounded-lg overflow-hidden border-2 bg-white transition-all ${
                        idx === quickReviewIndex ? 'border-[#2ED3A3] scale-105' : 'border-white/20 opacity-65'
                      }`}
                    >
                      <img
                        src={p.processedDataUrl}
                        alt={`Trang ${idx + 1}`}
                        className="w-full h-full object-contain bg-white"
                      />
                      <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 text-white text-[9px] font-mono tabular-nums px-1">
                        {idx + 1}
                      </span>
                    </button>
                  ))}
                </div>

                <div className="max-w-md w-full mx-auto grid grid-cols-2 gap-2.5">
                  <button
                    type="button"
                    onClick={() => openReviewStudioFromCamera(quickReviewIndex, true)}
                    className="min-h-[44px] rounded-xl bg-white/12 hover:bg-white/18 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  >
                    <Crop className="w-4 h-4 text-[#2ED3A3]" />
                    <span>Chỉnh mép trang này</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openReviewStudioFromCamera(quickReviewIndex, false)}
                    className="min-h-[44px] rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
                  >
                    <span>Lọc màu &amp; Xuất PDF</span>
                    <ArrowRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Clear 3-Step Flow Indicator (Step 1 Active) */}
      {!studioOpen && !cameraOpen && (
        <div className="bg-white border border-[#E2EAE0] rounded-2xl px-3 sm:px-4 py-1.5">
          <StepFlowBar
            steps={scannerSteps}
            currentStep={1}
            onStepClick={handleJumpScannerStep}
            tone="light"
          />
        </div>
      )}

      {/* Compact Mode Selector + Quick Toggles Bar */}
      <div className="bg-white border border-[#E2EAE0] rounded-2xl p-3 sm:p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
        <div className="flex items-center gap-1 p-1 bg-[#EEF3EC] rounded-xl overflow-x-auto no-scrollbar">
          {SCAN_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => setMode(m.id)}
              className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition-all min-h-[34px] ${
                mode === m.id
                  ? 'bg-white text-[#1C2420] shadow-xs'
                  : 'text-[#56655C] hover:text-[#1C2420]'
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setAutoCornerCrop((v) => !v)}
            className={`min-h-[34px] px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors ${
              autoCornerCrop
                ? 'border-[#2F855A] bg-[#E6F4EC] text-[#246A47]'
                : 'border-[#DCE5D9] bg-[#FAFBF9] text-[#56655C]'
            }`}
          >
            <ScanLine className="w-3.5 h-3.5" />
            <span>Canh 4 góc: {autoCornerCrop ? 'Bật' : 'Tắt'}</span>
          </button>

          <button
            type="button"
            onClick={() => setAutoWhiten((v) => !v)}
            className={`min-h-[34px] px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors ${
              autoWhiten
                ? 'border-[#2F855A] bg-[#E6F4EC] text-[#246A47]'
                : 'border-[#DCE5D9] bg-[#FAFBF9] text-[#56655C]'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            <span>Làm trắng: {autoWhiten ? 'Bật' : 'Tắt'}</span>
          </button>

          <button
            type="button"
            onClick={() => setAutoShutter((v) => !v)}
            className={`min-h-[34px] px-3 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 border transition-colors ${
              autoShutter
                ? 'border-[#1C2420] bg-[#1C2420] text-white'
                : 'border-[#DCE5D9] bg-[#FAFBF9] text-[#56655C]'
            }`}
          >
            <Camera className="w-3.5 h-3.5" />
            <span>Tự chụp: {autoShutter ? 'Bật' : 'Tắt'}</span>
          </button>
        </div>
      </div>

      {cameraError && (
        <div className="rounded-2xl bg-[#FEF6F4] border border-[#F3D2CA] px-4 py-3 text-sm text-[#8C3B2B] flex items-start justify-between gap-3">
          <span>{cameraError}</span>
          <button
            type="button"
            onClick={() => setCameraError(null)}
            className="text-xs font-semibold underline shrink-0"
          >
            Đóng
          </button>
        </div>
      )}

      {/* CCCD 2-sided composer */}
      {mode === 'id-card' && (
        <div className="bg-white border border-[#E2EAE0] rounded-2xl p-4 space-y-3.5">
          <h3 className="text-sm font-extrabold text-[#1C2420]">
            Ghép 2 mặt CCCD / Thẻ (A4)
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {(['front', 'back'] as const).map((side) => {
              const url = side === 'front' ? idFrontUrl : idBackUrl;
              const isSelected = activeIdSide === side;
              return (
                <div
                  key={side}
                  className={`rounded-2xl border p-4 transition-colors ${
                    isSelected ? 'border-[#2F855A] bg-[#F4FAF6]' : 'border-[#E2EAE0] bg-[#FAFBF9]'
                  }`}
                >
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-sm font-bold text-[#1C2420]">
                      {side === 'front' ? '1. Mặt trước' : '2. Mặt sau'}
                    </span>
                    {url && (
                      <button
                        type="button"
                        onClick={() => (side === 'front' ? setIdFrontUrl(null) : setIdBackUrl(null))}
                        className="text-xs font-semibold text-[#8C3B2B] hover:underline"
                      >
                        Xóa ảnh
                      </button>
                    )}
                  </div>

                  {url ? (
                    <img
                      src={url}
                      alt={side === 'front' ? 'Mặt trước CCCD' : 'Mặt sau CCCD'}
                      className="w-full h-44 object-contain rounded-xl bg-white border border-[#E2EAE0]"
                    />
                  ) : (
                    <div className="h-44 rounded-xl border border-dashed border-[#C7D5C4] bg-white flex flex-col items-center justify-center gap-2 text-center p-3">
                      <ScanLine className="w-6 h-6 text-[#2F855A]" />
                      <span className="text-xs text-[#56655C]">
                        Chưa có ảnh {side === 'front' ? 'mặt trước' : 'mặt sau'}
                      </span>
                    </div>
                  )}

                  <div className="mt-3 grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveIdSide(side);
                        startCamera('environment');
                      }}
                      className="min-h-[44px] rounded-xl bg-[#1C2420] text-white text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-[#2F3B35]"
                    >
                      <Camera className="w-4 h-4" />
                      <span>Chụp toàn màn hình</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveIdSide(side);
                        setImportPickerOpen(true);
                      }}
                      className="min-h-[44px] rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-[#EEF3EC]"
                    >
                      <ImagePlus className="w-4 h-4 text-[#2F855A]" />
                      <span>Thư viện / Thư mục</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <button
            type="button"
            disabled={!idFrontUrl || !idBackUrl || isProcessing}
            onClick={handleCombineIdCard}
            className="w-full min-h-[48px] rounded-xl bg-[#2F855A] text-white text-sm font-bold disabled:opacity-45 hover:bg-[#246A47] transition-colors flex items-center justify-center gap-2"
          >
            {isProcessing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
            <span>Ghép 2 mặt lên 1 trang A4</span>
          </button>
        </div>
      )}

      {/* Active Session Bar (Always shows scanned pages + clear Next Step CTA when returning to Step 1) */}
      {activePage && !studioOpen && !cameraOpen && (
        <div className="bg-white border-2 border-[#2F855A]/45 rounded-3xl p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0">
              <div className="text-sm font-extrabold text-[#1C2420] truncate">
                {docTitle} · <span className="font-mono tabular-nums text-[#2F855A]">{pages.length} trang đã sẵn sàng</span>
              </div>
              <div className="text-xs text-[#56655C] mt-0.5">
                Bạn có thể chụp/chọn thêm trang bên dưới, hoặc chuyển sang Bước 2 để cắt góc & chỉnh bộ lọc.
                {draftSavedAt ? ` · Tự lưu lúc ${formatDateVi(draftSavedAt)}` : ''}
              </div>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleSaveAsNamedDraft}
                className="min-h-[38px] px-3 rounded-xl border border-[#DCE5D9] text-[#1C2420] text-xs font-semibold hover:bg-[#EEF3EC] inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <BookmarkPlus className="w-3.5 h-3.5 text-[#2F855A]" />
                <span>Cất nháp</span>
              </button>
              <button
                type="button"
                onClick={handleDiscardActiveDraft}
                className="min-h-[38px] px-3 rounded-xl border border-[#F2D5CF] text-[#8C3B2B] text-xs font-semibold hover:bg-[#FDECE8] inline-flex items-center gap-1 whitespace-nowrap"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Xóa nháp</span>
              </button>
            </div>
          </div>

          {/* Clickable Scanned Pages Filmstrip */}
          <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
            {pages.map((p, idx) => {
              const q = qualityMap[p.id];
              const warn = q && !q.ok;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setActiveIndex(idx);
                    setStudioOpen(true);
                    setActiveDrawer('filters');
                  }}
                  title={warn ? `Nên chụp lại: ${q.issues.map((i) => i.label).join(', ')}` : `Trang ${idx + 1}`}
                  className={`relative shrink-0 w-14 h-20 rounded-xl overflow-hidden border-2 bg-white transition-all ${
                    warn
                      ? 'border-amber-500'
                      : idx === activeIndex
                      ? 'border-[#2F855A]'
                      : 'border-[#DCE5D9] hover:border-[#2F855A]/60'
                  }`}
                >
                  <img
                    src={p.processedDataUrl}
                    alt={`Trang ${idx + 1}`}
                    className="w-full h-full object-contain bg-white"
                  />
                  {warn && (
                    <span className="absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-amber-500 text-black flex items-center justify-center shadow">
                      <AlertTriangle className="w-2.5 h-2.5" />
                    </span>
                  )}
                  <span className="absolute bottom-0.5 right-0.5 rounded bg-black/75 text-white text-[10px] font-mono tabular-nums px-1">
                    {idx + 1}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Primary Forward Step Actions */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-1 border-t border-[#EEF3EC] flex-wrap">
            <button
              type="button"
              onClick={() => setMatrixOpen(true)}
              className="min-h-[44px] px-4 rounded-xl border border-[#2F855A] bg-[#E8F8EF] text-[#14532D] text-xs sm:text-sm font-extrabold hover:bg-[#D5F2E2] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <LayoutGrid className="w-4 h-4 text-[#2F855A]" />
              <span>Ma trận trang ({pages.length})</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setStudioOpen(true);
                openCropEditorForPage(activeIndex);
              }}
              className="min-h-[44px] px-4 rounded-xl border border-[#2F855A]/45 bg-[#F2FBF6] text-[#1C2420] text-xs sm:text-sm font-bold hover:bg-[#E4F6EC] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <Crop className="w-4 h-4 text-[#2F855A]" />
              <span>Chỉnh mép & 4 góc</span>
            </button>
            <button
              type="button"
              onClick={() => setShowExportPreview(true)}
              className="min-h-[44px] px-4 rounded-xl border border-[#1C2420] bg-white text-[#1C2420] text-xs sm:text-sm font-bold hover:bg-[#EEF3EC] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <FileText className="w-4 h-4 text-[#2F855A]" />
              <span>Bước 3: Xem &amp; Công cụ tiếp theo</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setStudioOpen(true);
                setIsCropping(false);
                setActiveDrawer('filters');
              }}
              className="min-h-[44px] px-5 rounded-xl bg-[#2F855A] text-white text-xs sm:text-sm font-bold hover:bg-[#246A47] inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
            >
              <span>Tiếp theo: Lọc màu ({pages.length} trang)</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Always-Available Step 1 Capture / Import Launcher */}
      {!studioOpen && !cameraOpen && mode !== 'id-card' && (
        <div className="bg-white border border-[#E2EAE0] rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-extrabold text-[#1C2420]">
              {pages.length > 0
                ? 'Bước 1 · Chụp hoặc chọn thêm trang vào tài liệu'
                : 'Bước 1 · Chọn cách quét hoặc tải ảnh tài liệu'}
            </h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            <button
              type="button"
              onClick={() => startCamera('environment', undefined, false)}
              className="min-h-[64px] px-4 py-3 rounded-2xl bg-[#2F855A] text-white hover:bg-[#246A47] active:scale-[0.98] transition-all flex items-center justify-center sm:justify-start gap-3"
            >
              <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                <Maximize2 className="w-5 h-5" />
              </div>
              <span className="text-sm font-extrabold leading-tight">Mở Camera quét nhiều trang</span>
            </button>

            <label
              htmlFor={nativeCameraInputId}
              className="cursor-pointer min-h-[64px] px-4 py-3 rounded-2xl bg-[#1C2420] text-white hover:bg-[#2F3B35] active:scale-[0.98] transition-all flex items-center justify-center sm:justify-start gap-3"
            >
              <div className="w-10 h-10 rounded-xl bg-white/15 flex items-center justify-center shrink-0">
                <Camera className="w-5 h-5" />
              </div>
              <span className="text-sm font-extrabold leading-tight">Chụp siêu nét (Camera gốc)</span>
            </label>

            <label
              htmlFor={galleryInputId}
              className="cursor-pointer min-h-[64px] px-4 py-3 rounded-2xl border border-[#2F855A]/35 bg-[#F2FBF6] text-[#1C2420] hover:bg-[#E4F6EC] active:scale-[0.98] transition-all flex items-center justify-center sm:justify-start gap-3"
            >
              <div className="w-10 h-10 rounded-xl bg-[#2F855A]/15 text-[#2F855A] flex items-center justify-center shrink-0">
                <ImagePlus className="w-5 h-5" />
              </div>
              <span className="text-sm font-bold leading-tight">Thư viện ảnh</span>
            </label>

            <label
              htmlFor={deviceFileInputId}
              className="cursor-pointer min-h-[64px] px-4 py-3 rounded-2xl border border-[#DCE5D9] bg-[#FAFBF9] text-[#1C2420] hover:bg-[#EEF3EC] active:scale-[0.98] transition-all flex items-center justify-center sm:justify-start gap-3"
            >
              <div className="w-10 h-10 rounded-xl bg-[#EEF3EC] text-[#2F855A] flex items-center justify-center shrink-0">
                <FolderOpen className="w-5 h-5" />
              </div>
              <div className="text-left">
                <div className="text-sm font-bold leading-tight">Duyệt toàn bộ thư mục</div>
                <div className="text-[11px] text-[#56655C] leading-tight mt-0.5">
                  Zalo, Download, DCIM, Thẻ nhớ...
                </div>
              </div>
            </label>
          </div>
        </div>
      )}

      {/* Saved Multi-Draft List (Unsaved scans stashed for later continuation) */}
      {namedDrafts.length > 0 && !studioOpen && !cameraOpen && (
        <div className="bg-white border border-[#E2EAE0] rounded-3xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-extrabold text-[#1C2420] flex items-center gap-2">
              <Clock className="w-4 h-4 text-[#2F855A]" />
              <span>Bản nháp đang quét dở ({namedDrafts.length})</span>
            </h4>
            <span className="text-[11px] text-[#56655C]">Lưu ngoại tuyến trên máy</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {namedDrafts.map((draft) => {
              const thumb = draft.pages[0]?.processedDataUrl || draft.idFrontUrl || draft.idBackUrl;
              return (
                <div
                  key={draft.id}
                  className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-[#F7F9F5] border border-[#E2EAE0]"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={draft.title}
                        className="w-11 aspect-[3/4] rounded-lg object-contain p-0.5 border border-[#DCE5D9] bg-white shrink-0"
                      />
                    ) : (
                      <div className="w-11 h-14 rounded-lg bg-[#E6F4EC] flex items-center justify-center shrink-0">
                        <FileText className="w-5 h-5 text-[#2F855A]" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#1C2420] truncate">{draft.title}</div>
                      <div className="text-[11px] text-[#56655C] font-mono tabular-nums mt-0.5">
                        {draft.pages.length} trang · {formatDateVi(draft.updatedAt)}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => handleResumeNamedDraft(draft)}
                      className="min-h-[36px] px-3 rounded-xl bg-[#2F855A] text-white text-xs font-bold hover:bg-[#246A47]"
                    >
                      Quét tiếp
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteNamedDraft(draft.id)}
                      aria-label="Xóa bản nháp"
                      className="min-h-[36px] min-w-[36px] rounded-xl text-[#8C3B2B] hover:bg-[#FDECE8] flex items-center justify-center"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* =====================================================================
       * SINGLE-FRAME vFLAT-STYLE REVIEW & EDIT STUDIO (100% Full Viewport)
       * Everything fits cleanly inside 1 screen; tap bottom icons to open tools
       * ===================================================================== */}
      {activePage && studioOpen && !cameraOpen && (
        <div className="fixed inset-0 z-40 bg-[#121514] text-white flex flex-col select-none">
          {/* Unified Predictable Top Navigation Bar: Left = Back Step, Center = Doc Info, Right = Forward Step */}
          <header className="bg-[#0B0D0C] border-b border-white/10 shrink-0">
            <div className="h-14 px-2.5 sm:px-5 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    if (isCropping) {
                      setIsCropping(false);
                    } else {
                      setActiveDrawer('none');
                      setStudioOpen(false);
                    }
                  }}
                  aria-label={isCropping ? 'Hủy cắt góc' : 'Quay lại Bước 1 để thêm ảnh'}
                  className="min-h-[40px] px-2.5 sm:px-3 rounded-xl bg-white/8 hover:bg-white/15 text-white text-xs font-bold flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap"
                >
                  <ArrowLeft className="w-4 h-4 shrink-0" />
                  <span>{isCropping ? 'Hủy cắt' : 'Thêm ảnh'}</span>
                </button>

                <button
                  type="button"
                  onClick={() => !isCropping && setActiveDrawer((d) => (d === 'rename' ? 'none' : 'rename'))}
                  className={`text-left min-w-0 py-1 px-1.5 rounded-lg hover:bg-white/8 ${
                    isCropping ? 'block' : 'hidden sm:block'
                  }`}
                >
                  <div className="text-xs sm:text-sm font-bold text-white truncate max-w-[150px] sm:max-w-[260px] lg:max-w-[340px]">
                    {isCropping
                      ? `Chỉnh mép · Trang ${activeIndex + 1}/${pages.length}`
                      : docTitle || 'Tài liệu chưa đặt tên'}
                  </div>
                  {!isCropping && (
                    <div className="text-[11px] text-white/60 font-mono tabular-nums truncate">
                      Trang {activeIndex + 1}/{pages.length}
                      {activeFilterMeta ? ` · ${activeFilterMeta.label}` : ''}
                    </div>
                  )}
                </button>
              </div>

              <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
                {isCropping ? (
                  <>
                    <div className="flex items-center gap-0.5 rounded-xl bg-white/8 p-0.5">
                      <button
                        type="button"
                        disabled={!cropHistory.canUndo}
                        onClick={cropHistory.undo}
                        aria-label="Hoàn tác chỉnh mép"
                        title="Hoàn tác (Ctrl+Z)"
                        className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-white/15 disabled:opacity-30 text-white flex items-center justify-center"
                      >
                        <Undo2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={!cropHistory.canRedo}
                        onClick={cropHistory.redo}
                        aria-label="Làm lại chỉnh mép"
                        title="Làm lại (Ctrl+Y)"
                        className="min-h-[36px] min-w-[36px] rounded-lg hover:bg-white/15 disabled:opacity-30 text-white flex items-center justify-center"
                      >
                        <Redo2 className="w-4 h-4" />
                      </button>
                    </div>
                    <button
                      type="button"
                      disabled={isProcessing}
                      onClick={() => applyPerspectiveCrop(activeIndex < pages.length - 1)}
                      className="min-h-[40px] px-3.5 rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-white text-xs font-extrabold inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      {isProcessing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                      <span>
                        {activeIndex < pages.length - 1 ? 'Lưu & Trang tiếp' : 'Áp dụng & Tiếp tục'}
                      </span>
                      {!isProcessing && <ArrowRight className="w-3.5 h-3.5 shrink-0" />}
                    </button>
                  </>
                ) : (
                  <>
                    <div className="flex items-center gap-0.5 rounded-xl bg-white/8 p-0.5">
                      <button
                        type="button"
                        disabled={scanUndoStack.length === 0 || isProcessing}
                        onClick={handleScanUndo}
                        aria-label="Hoàn tác"
                        title="Hoàn tác (Ctrl+Z)"
                        className="min-h-[34px] min-w-[34px] rounded-lg hover:bg-white/15 disabled:opacity-30 text-white flex items-center justify-center"
                      >
                        <Undo2 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={scanRedoStack.length === 0 || isProcessing}
                        onClick={handleScanRedo}
                        aria-label="Làm lại"
                        title="Làm lại (Ctrl+Y)"
                        className="min-h-[34px] min-w-[34px] rounded-lg hover:bg-white/15 disabled:opacity-30 text-white flex items-center justify-center"
                      >
                        <Redo2 className="w-4 h-4" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveDrawer('none');
                        setMatrixOpen(true);
                      }}
                      title="Xem ma trận toàn bộ các trang đang scan"
                      className="min-h-[38px] px-2.5 rounded-xl bg-white/10 hover:bg-white/18 text-white text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <LayoutGrid className="w-4 h-4 text-[#4ADE80] shrink-0" />
                      <span className="hidden md:inline">Ma trận ({pages.length})</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveDrawer('none');
                        setZoomed(false);
                        openCropEditor();
                      }}
                      title="Sửa lại mép & 4 góc ảnh gốc"
                      className="min-h-[38px] px-2.5 rounded-xl bg-white/10 hover:bg-white/18 text-[#4ADE80] text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Crop className="w-4 h-4 shrink-0" />
                      <span className="hidden sm:inline">Chỉnh mép</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setCompareOriginal((v) => !v)}
                      aria-label="So sánh ảnh gốc"
                      title="So sánh ảnh gốc"
                      className={`min-h-[38px] min-w-[38px] rounded-xl flex items-center justify-center transition-colors ${
                        compareOriginal
                          ? 'bg-[#2F855A] text-white'
                          : 'text-white/80 hover:bg-white/10'
                      }`}
                    >
                      <Eye className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveDrawer('none');
                        startCamera('environment', undefined, true);
                      }}
                      aria-label="Quét thêm trang"
                      title="Quét thêm trang"
                      className="min-h-[38px] min-w-[38px] rounded-xl text-white/85 hover:bg-white/10 flex items-center justify-center"
                    >
                      <Camera className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveDrawer('none');
                        setShowExportPreview(true);
                      }}
                      className="min-h-[40px] px-3.5 sm:px-4 rounded-xl bg-[#2F855A] hover:bg-[#246A47] active:scale-[0.98] text-white text-xs sm:text-sm font-extrabold inline-flex items-center gap-1.5 whitespace-nowrap transition-all"
                    >
                      <span>Tiếp theo</span>
                      <ArrowRight className="w-4 h-4 shrink-0" />
                    </button>
                  </>
                )}
              </div>
            </div>

            {/* Always-Visible Compact 3-Step Indicator in Dark Studio */}
            {!isCropping && (
              <div className="px-2.5 sm:px-5 border-t border-white/8 bg-[#0E1110]">
                <StepFlowBar
                  steps={scannerSteps}
                  currentStep={2}
                  onStepClick={handleJumpScannerStep}
                  tone="dark"
                  compact
                />
              </div>
            )}
          </header>

          {/* Center Full-Bleed Document Stage (Maximized Preview Area + Direct Swipe Navigation) */}
          <div
            onTouchStart={handleStageTouchStart}
            onTouchMove={handleStageTouchMove}
            onTouchEnd={handleStageTouchEnd}
            onTouchCancel={handleStageTouchEnd}
            onClick={() => {
              if (activeDrawer !== 'none') setActiveDrawer('none');
            }}
            className={`relative flex-1 min-h-0 w-full flex items-center justify-center bg-[#141716] ${
              zoomed ? 'overflow-auto' : 'overflow-hidden'
            } ${activeDrawer === 'filters' ? 'p-1.5 sm:p-3.5' : 'p-2.5 sm:p-5'}`}
          >
            {/* Crop-Mode Only Page Switcher (Needed while dragging crop corners since swipe is disabled) */}
            {isCropping && pages.length > 1 && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute top-2.5 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1 rounded-xl bg-black/80 border border-white/15 px-1.5 py-1 backdrop-blur-md"
              >
                <button
                  type="button"
                  disabled={activeIndex === 0 || isProcessing}
                  onClick={() => handleSwitchCropPage(activeIndex - 1)}
                  aria-label="Xem trang trước"
                  className="min-h-[30px] min-w-[30px] rounded-lg hover:bg-white/15 disabled:opacity-30 text-white flex items-center justify-center"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <span className="px-2 text-xs font-mono font-bold tabular-nums text-white whitespace-nowrap">
                  Trang {activeIndex + 1} / {pages.length}
                </span>
                <button
                  type="button"
                  disabled={activeIndex === pages.length - 1 || isProcessing}
                  onClick={() => handleSwitchCropPage(activeIndex + 1)}
                  aria-label="Xem trang sau"
                  className="min-h-[30px] min-w-[30px] rounded-lg hover:bg-white/15 disabled:opacity-30 text-white flex items-center justify-center"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            {/* Desktop/Tablet Side Page Arrows */}
            {!isCropping && pages.length > 1 && activeIndex > 0 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  switchReviewPage(activeIndex - 1);
                }}
                aria-label="Trang trước"
                className="hidden sm:flex absolute left-4 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-black/50 hover:bg-black/80 text-white border border-white/15 items-center justify-center transition-colors"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            )}

            {!isCropping && pages.length > 1 && activeIndex < pages.length - 1 && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  switchReviewPage(activeIndex + 1);
                }}
                aria-label="Trang sau"
                className="hidden sm:flex absolute right-4 top-1/2 -translate-y-1/2 z-10 w-10 h-10 rounded-full bg-black/50 hover:bg-black/80 text-white border border-white/15 items-center justify-center transition-colors"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            )}

            {isCropping ? (
              /* Full Original-Photo 4-Corner & 4-Edge Perspective Cropper (No handle clipping, dark outside mask, 3x3 guide grid, loupe) */
              <div className="flex flex-col items-center justify-center gap-2 p-4 sm:p-6">
                <div className="flex items-center justify-center gap-2 flex-wrap text-[11px] font-semibold text-white/80 text-center">
                  <span>
                    {magneticSnap
                      ? 'Kéo chấm tới gần góc giấy rồi thả — máy tự bám sát vào góc'
                      : 'Kéo 4 chấm tròn (góc) hoặc 4 thanh (mép cạnh) để chọn vùng xuất PDF'}
                  </span>
                  <button
                    type="button"
                    onClick={() => setMagneticSnap((v) => !v)}
                    className={`min-h-[26px] px-2.5 rounded-full text-[11px] font-bold inline-flex items-center gap-1 border transition-colors ${
                      magneticSnap
                        ? 'bg-[#2F855A]/30 border-[#4ADE80]/80 text-[#86EFAC]'
                        : 'bg-white/8 border-white/15 text-white/60 hover:text-white'
                    }`}
                  >
                    <Magnet className="w-3 h-3" />
                    <span>Nam châm góc: {magneticSnap ? 'Bật' : 'Tắt'}</span>
                  </button>
                </div>
                <div
                  ref={cropBoxRef}
                  onPointerMove={handleCropPointerMove}
                  onPointerUp={handleCropPointerUp}
                  onPointerCancel={() => setCropDragTarget(null)}
                  className="relative mx-auto w-fit select-none touch-none shadow-2xl"
                >
                  <div className="relative rounded-lg overflow-hidden bg-black">
                    <img
                      src={activePage.originalDataUrl}
                      alt="Xem ảnh chụp gốc và chỉnh mép, 4 góc"
                      draggable={false}
                      className="max-h-[calc(100dvh-215px)] max-w-[86vw] w-auto block pointer-events-none"
                    />
                    {/* Darkened cut-off mask outside quad + bright inner region + 3x3 perspective alignment grid */}
                    <svg
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      className="absolute inset-0 w-full h-full pointer-events-none"
                    >
                      <path
                        d={`M 0 0 H 100 V 100 H 0 Z M ${(draftCorners[0].x * 100).toFixed(2)} ${(draftCorners[0].y * 100).toFixed(2)} L ${(draftCorners[1].x * 100).toFixed(2)} ${(draftCorners[1].y * 100).toFixed(2)} L ${(draftCorners[2].x * 100).toFixed(2)} ${(draftCorners[2].y * 100).toFixed(2)} L ${(draftCorners[3].x * 100).toFixed(2)} ${(draftCorners[3].y * 100).toFixed(2)} Z`}
                        fill="rgba(0, 0, 0, 0.56)"
                        fillRule="evenodd"
                      />
                      {/* Perspective 3x3 internal guide lines */}
                      {[1 / 3, 2 / 3].map((t) => {
                        const topPt = lerpPoint(draftCorners[0], draftCorners[1], t);
                        const botPt = lerpPoint(draftCorners[3], draftCorners[2], t);
                        const leftPt = lerpPoint(draftCorners[0], draftCorners[3], t);
                        const rightPt = lerpPoint(draftCorners[1], draftCorners[2], t);
                        return (
                          <g key={t} stroke="rgba(255,255,255,0.28)" strokeWidth="0.3">
                            <line
                              x1={topPt.x * 100}
                              y1={topPt.y * 100}
                              x2={botPt.x * 100}
                              y2={botPt.y * 100}
                            />
                            <line
                              x1={leftPt.x * 100}
                              y1={leftPt.y * 100}
                              x2={rightPt.x * 100}
                              y2={rightPt.y * 100}
                            />
                          </g>
                        );
                      })}
                      <polygon
                        points={draftCorners.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                        fill="none"
                        stroke="#4ADE80"
                        strokeWidth="0.75"
                        strokeLinejoin="round"
                      />
                    </svg>
                  </div>

                  {/* Pixel-Exact 2.6x Zoomed Magnifier Loupe (Crosshair locked 1:1 to dragged corner/edge) */}
                  {activeDraggingPoint && (() => {
                    const boxRect = cropBoxRef.current?.getBoundingClientRect();
                    const boxW = boxRect?.width || cropBoxRef.current?.clientWidth || 300;
                    const boxH = boxRect?.height || cropBoxRef.current?.clientHeight || 400;
                    const loupeZoom = 2.6;
                    const scaledW = boxW * loupeZoom;
                    const scaledH = boxH * loupeZoom;
                    const ptX = activeDraggingPoint.x * boxW;
                    const ptY = activeDraggingPoint.y * boxH;
                    const loupeLeft =
                      boxW <= 124 ? boxW / 2 : Math.min(boxW - 62, Math.max(62, ptX));
                    const hasRoomAbove = boxRect ? boxRect.top + ptY > 165 : ptY > 124;
                    const loupeTop = hasRoomAbove ? ptY - 96 : ptY + 96;
                    const dragBadge =
                      cropDragTarget?.kind === 'corner'
                        ? ['Góc trên-trái', 'Góc trên-phải', 'Góc dưới-phải', 'Góc dưới-trái'][
                            cropDragTarget.index
                          ]
                        : cropDragTarget?.kind === 'edge'
                        ? ['Cạnh trên', 'Cạnh phải', 'Cạnh dưới', 'Cạnh trái'][
                            cropDragTarget.edgeIndex
                          ]
                        : '';

                    return (
                      <div
                        style={{
                          left: `${loupeLeft}px`,
                          top: `${loupeTop}px`,
                        }}
                        className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 w-[120px] h-[120px] rounded-full border-[3px] border-white bg-[#111513] shadow-[0_12px_32px_rgba(0,0,0,0.7)] overflow-hidden z-30"
                      >
                        {/* Exact 2.6x magnified photo + crop boundary centered strictly on activeDraggingPoint */}
                        <div
                          style={{
                            width: `${scaledW}px`,
                            height: `${scaledH}px`,
                            transform: `translate3d(${(-activeDraggingPoint.x * scaledW).toFixed(2)}px, ${(-activeDraggingPoint.y * scaledH).toFixed(2)}px, 0)`,
                          }}
                          className="absolute left-1/2 top-1/2 will-change-transform"
                        >
                          <img
                            src={activePage.originalDataUrl}
                            alt=""
                            draggable={false}
                            className="w-full h-full block max-w-none select-none"
                          />
                          <svg
                            viewBox="0 0 100 100"
                            preserveAspectRatio="none"
                            className="absolute inset-0 w-full h-full"
                          >
                            <polygon
                              points={draftCorners.map((p) => `${p.x * 100},${p.y * 100}`).join(' ')}
                              fill="rgba(74, 222, 128, 0.08)"
                              stroke="#4ADE80"
                              strokeWidth="1.75"
                              vectorEffect="non-scaling-stroke"
                              strokeLinejoin="round"
                            />
                          </svg>
                        </div>

                        {/* Precision crosshair + hollow target ring so exact corner pixels stay fully visible */}
                        <div className="absolute inset-0 flex items-center justify-center">
                          <div className="w-full h-px bg-[#4ADE80]/85 shadow-[0_0_2px_rgba(0,0,0,0.9)]" />
                        </div>
                        <div className="absolute inset-0 flex items-center justify-center">
                          <div className="h-full w-px bg-[#4ADE80]/85 shadow-[0_0_2px_rgba(0,0,0,0.9)]" />
                        </div>
                        <div className="absolute inset-0 flex items-center justify-center">
                          <div className="w-3.5 h-3.5 rounded-full border-[1.5px] border-[#4ADE80] shadow-[0_0_0_1px_rgba(0,0,0,0.75)]" />
                        </div>
                        {dragBadge && (
                          <div className="absolute bottom-1.5 inset-x-0 flex justify-center">
                            <span className="rounded-full bg-black/75 px-2 py-0.5 text-[9px] font-bold text-[#4ADE80] whitespace-nowrap">
                              {dragBadge} · 2.6×
                            </span>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* 4 Edge/Side Midpoint Handles (Top, Right, Bottom, Left) */}
                  {CROP_EDGES.map(([iA, iB], edgeIdx) => {
                    const mid = lerpPoint(draftCorners[iA], draftCorners[iB], 0.5);
                    const isHorizontal = edgeIdx === 0 || edgeIdx === 2;
                    const edgeLabels = ['cạnh trên', 'cạnh phải', 'cạnh dưới', 'cạnh trái'];
                    return (
                      <button
                        key={`edge-${edgeIdx}`}
                        type="button"
                        aria-label={`Kéo ${edgeLabels[edgeIdx]}`}
                        onPointerDown={(e) => {
                          e.stopPropagation();
                          e.currentTarget.setPointerCapture(e.pointerId);
                          cropHistory.pushSnapshot();
                          setCropDragTarget({
                            kind: 'edge',
                            edgeIndex: edgeIdx,
                            startX: e.clientX,
                            startY: e.clientY,
                            startCorners: draftCorners.map((c) => ({ ...c })) as Quad,
                          });
                        }}
                        style={{
                          left: `${mid.x * 100}%`,
                          top: `${mid.y * 100}%`,
                        }}
                        className={`absolute -translate-x-1/2 -translate-y-1/2 w-11 h-11 flex items-center justify-center z-10 ${
                          isHorizontal ? 'cursor-ns-resize' : 'cursor-ew-resize'
                        }`}
                      >
                        <span
                          className={`rounded-full bg-[#4ADE80] border-2 border-white shadow-md ${
                            isHorizontal ? 'w-7 h-2.5' : 'w-2.5 h-7'
                          }`}
                        />
                      </button>
                    );
                  })}

                  {/* 4 Corner Handles */}
                  {draftCorners.map((pt, idx) => (
                    <button
                      key={`corner-${idx}`}
                      type="button"
                      aria-label={`Kéo góc ${idx + 1}`}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        e.currentTarget.setPointerCapture(e.pointerId);
                        cropHistory.pushSnapshot();
                        setCropDragTarget({ kind: 'corner', index: idx });
                      }}
                      style={{
                        left: `${pt.x * 100}%`,
                        top: `${pt.y * 100}%`,
                      }}
                      className="absolute -translate-x-1/2 -translate-y-1/2 w-12 h-12 flex items-center justify-center cursor-grab active:cursor-grabbing z-20"
                    >
                      {snapPulse?.index === idx && (
                        <span className="absolute w-11 h-11 rounded-full border-2 border-[#4ADE80] animate-ping pointer-events-none" />
                      )}
                      <span
                        className={`w-6 h-6 rounded-full border-[3px] border-white shadow-md transition-transform ${
                          snapPulse?.index === idx
                            ? 'bg-[#4ADE80] scale-125'
                            : 'bg-[#2F855A]'
                        }`}
                      />
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              /* Giant Crisp Document Preview (Swipeable + Minimalist Top-Right Page Badge) */
              <div
                className={`relative flex items-center justify-center ${
                  zoomed ? '' : 'w-full h-full'
                }`}
              >
                <div
                  ref={eraserBoxRef}
                  onPointerDown={isErasing ? handleErasePointerDown : undefined}
                  onPointerMove={isErasing ? handleErasePointerMove : undefined}
                  onPointerUp={isErasing ? handleErasePointerUp : undefined}
                  onPointerCancel={isErasing ? handleErasePointerUp : undefined}
                  style={{
                    transform:
                      zoomed || isErasing
                        ? undefined
                        : `translate3d(${(swipeOffsetX + pageTransitionOffset).toFixed(1)}px, 0, 0)`,
                    opacity: pageTransitionOffset !== 0 ? 0.72 : 1,
                  }}
                  className={`relative flex flex-col items-center justify-center ${
                    zoomed ? '' : 'max-w-full max-h-full min-h-0'
                  } ${isErasing ? 'touch-none cursor-crosshair select-none' : ''} ${
                    isSwiping ? '' : 'transition-all duration-200 ease-out'
                  }`}
                >
                  <img
                    src={activePage.processedDataUrl}
                    alt={`Trang quét ${activeIndex + 1}`}
                    draggable={false}
                    onDoubleClick={() => {
                      if (!isErasing && !compareOriginal) setZoomed((z) => !z);
                    }}
                    className={`bg-white shadow-2xl ${
                      zoomed
                        ? 'max-w-none w-[780px] sm:w-[960px] rounded-xs'
                        : 'min-h-0 max-h-full max-w-full w-auto h-auto object-contain rounded-xs'
                    }`}
                  />

                  {/* CamScanner-Style Interactive Split-Screen Before/After Comparison Slider */}
                  {compareOriginal && !isErasing && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (rect.width > 1) {
                          setCompareSplit(
                            Math.max(4, Math.min(96, ((e.clientX - rect.left) / rect.width) * 100))
                          );
                        }
                        e.currentTarget.setPointerCapture(e.pointerId);
                      }}
                      onPointerMove={(e) => {
                        if (e.buttons === 0 && e.pressure === 0) return;
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        if (rect.width > 1) {
                          setCompareSplit(
                            Math.max(4, Math.min(96, ((e.clientX - rect.left) / rect.width) * 100))
                          );
                        }
                      }}
                      className="absolute inset-0 z-15 overflow-hidden touch-none cursor-ew-resize select-none"
                    >
                      <img
                        src={compareOriginalUrl || activePage.originalDataUrl}
                        alt="Ảnh gốc"
                        draggable={false}
                        style={{ clipPath: `inset(0 ${(100 - compareSplit).toFixed(2)}% 0 0)` }}
                        className="absolute inset-0 w-full h-full object-fill pointer-events-none"
                      />
                      <div
                        style={{ left: `${compareSplit}%` }}
                        className="pointer-events-none absolute inset-y-0 -translate-x-1/2 w-[2.5px] bg-[#4ADE80] shadow-[0_0_8px_rgba(0,0,0,0.85)]"
                      >
                        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full bg-[#1C2420]/90 border-2 border-[#4ADE80] text-white flex items-center justify-center shadow-lg">
                          <Columns2 className="w-4 h-4 text-[#4ADE80]" />
                        </div>
                      </div>
                      <div className="pointer-events-none absolute top-2 left-2 rounded-full bg-black/75 px-2.5 py-0.5 text-[10px] font-bold text-white border border-white/15 backdrop-blur-md">
                        Ảnh gốc
                      </div>
                      <div className="pointer-events-none absolute top-2 right-2 rounded-full bg-[#19A974]/90 px-2.5 py-0.5 text-[10px] font-bold text-white border border-white/20 backdrop-blur-md">
                        Sau scan
                      </div>
                    </div>
                  )}

                  {/* Live Magic Eraser Brush Preview SVG Overlay */}
                  {isErasing && (
                    <svg
                      viewBox="0 0 100 100"
                      preserveAspectRatio="none"
                      className="pointer-events-none absolute inset-0 w-full h-full z-15"
                    >
                      {liveEraseStroke && liveEraseStroke.points.length > 0 && (
                        <polyline
                          points={liveEraseStroke.points
                            .map((pt) => `${(pt.x * 100).toFixed(2)},${(pt.y * 100).toFixed(2)}`)
                            .join(' ')}
                          fill="none"
                          stroke="rgba(74, 222, 128, 0.55)"
                          strokeWidth={(liveEraseStroke.radius * 200).toFixed(2)}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      )}
                    </svg>
                  )}

                  {isErasing && (
                    <div className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 z-20 rounded-full bg-black/75 border border-[#4ADE80]/50 px-3 py-1 text-[10px] font-bold text-[#4ADE80] backdrop-blur-md whitespace-nowrap">
                      Quẹt lên ngón tay, lỗ đục còng hoặc vết bẩn để xóa
                    </div>
                  )}

                  {/* Minimalist Semi-Transparent Page Badge on Top-Right Corner of the Image */}
                  {pages.length > 1 && !zoomed && !compareOriginal && !isErasing && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setActiveDrawer((d) => (d === 'pages' ? 'none' : 'pages'));
                      }}
                      aria-label={`Trang ${activeIndex + 1} trên ${pages.length}`}
                      className="absolute top-2 right-2 z-10 rounded-full bg-black/60 hover:bg-black/75 border border-white/15 backdrop-blur-md px-2 py-0.5 text-[11px] font-mono font-bold tabular-nums text-white/95 shadow-sm transition-colors"
                    >
                      {activeIndex + 1} / {pages.length}
                    </button>
                  )}
                </div>

                {isProcessing && (
                  <div className="absolute inset-0 bg-black/50 backdrop-blur-[1px] flex flex-col items-center justify-center gap-2 z-20">
                    <Loader2 className="w-7 h-7 animate-spin text-[#4ADE80]" />
                    <span className="text-xs font-semibold text-white">
                      Đang xử lý trang tài liệu...
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* Floating Quick Action Pills right above Bottom Dock (OCR + Magic Eraser) */}
            {!isCropping && !isErasing && activeDrawer === 'none' && (
              <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex items-center gap-2">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCompareOriginal(false);
                    setZoomed(false);
                    setIsErasing(true);
                  }}
                  className="min-h-[40px] px-3.5 rounded-full bg-[#242927]/92 hover:bg-[#2F3633] border border-white/15 backdrop-blur-md text-xs font-semibold text-white inline-flex items-center gap-1.5 shadow-lg whitespace-nowrap"
                >
                  <Eraser className="w-3.5 h-3.5 text-[#4ADE80]" />
                  <span>Tẩy vết bẩn</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRunOcrOnActivePage();
                  }}
                  className="min-h-[40px] px-3.5 rounded-full bg-[#242927]/92 hover:bg-[#2F3633] border border-white/15 backdrop-blur-md text-xs font-semibold text-white inline-flex items-center gap-1.5 shadow-lg whitespace-nowrap"
                >
                  <ScanText className="w-3.5 h-3.5 text-[#4ADE80]" />
                  <span>Nhận dạng chữ</span>
                </button>
              </div>
            )}
          </div>

          {/* ===============================================================
           * SLIDE-UP ON-DEMAND TOOL DRAWERS (Filters, More, Adjust, Pages, OCR, Rename)
           * =============================================================== */}

          {/* 1. Compact Docked Non-Overlapping Filter Studio (Maximizes Document Preview Above) */}
          {!isCropping && activeDrawer === 'filters' && (
            <div
              className="shrink-0 z-30 bg-[#181C1B] border-t border-white/12 px-3 sm:px-5 pt-2 pb-2.5 animate-sheet-up"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-full max-w-4xl mx-auto space-y-2">
                {/* Row 1: Category Filter Tabs + Close (Consolidated — Scope Moved to Bottom Bar) */}
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                    {(
                      [
                        { id: 'all', label: `Tất cả (${FILTERS.length})` },
                        { id: 'color', label: 'Trắng & Màu' },
                        { id: 'mono', label: 'Trắng đen' },
                      ] as { id: FilterGroup; label: string }[]
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => setFilterGroup(tab.id)}
                        className={`min-h-[28px] px-2.5 rounded-lg text-[11px] font-bold transition-colors whitespace-nowrap shrink-0 ${
                          filterGroup === tab.id
                            ? 'bg-white/20 text-white'
                            : 'bg-white/6 text-white/65 hover:text-white'
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveDrawer('none')}
                    aria-label="Thu gọn bộ lọc"
                    className="min-h-[28px] min-w-[28px] rounded-lg text-white/70 hover:bg-white/10 flex items-center justify-center shrink-0"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {/* Row 2 (Multi-page): Compact Horizontal "Tờ 1", "Tờ 2", "Tờ 3"... Pills with Green Filter Dot */}
                {pages.length > 1 && (
                  <div
                    ref={sheetTabsRef}
                    className="flex items-center gap-1.5 overflow-x-auto no-scrollbar scroll-smooth"
                  >
                    {pages.map((p, idx) => {
                      const isCurrent = idx === activeIndex;
                      const hasFilter = p.filter !== 'original';
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => switchReviewPage(idx)}
                          className={`shrink-0 min-h-[28px] px-3 rounded-lg text-[11px] font-bold flex items-center gap-1.5 border transition-colors whitespace-nowrap ${
                            isCurrent
                              ? 'border-[#4ADE80] bg-[#2F855A]/25 text-white'
                              : 'border-white/10 bg-white/5 text-white/75 hover:bg-white/10'
                          }`}
                        >
                          <span className="font-mono tabular-nums">Tờ {idx + 1}</span>
                          {hasFilter && (
                            <span
                              aria-hidden="true"
                              className="w-1.5 h-1.5 rounded-full bg-[#4ADE80] shrink-0"
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Row 3: Horizontal Swipeable Live-Thumbnail Filter Strip */}
                <div className="flex items-stretch gap-1.5 sm:gap-2 overflow-x-auto pb-0.5 no-scrollbar">
                  {visibleFilters.map((f) => {
                    const isSelected = activePage.filter === f.id;
                    const thumb = filterThumbs[f.id];
                    return (
                      <button
                        key={f.id}
                        type="button"
                        disabled={isProcessing}
                        onClick={() => {
                          if (filterApplyScope === 'all' && pages.length > 1) {
                            applyFilterToAllPages(f.id);
                          } else {
                            updateActivePage({ filter: f.id });
                          }
                        }}
                        className={`shrink-0 w-[68px] sm:w-[80px] rounded-xl p-1 sm:p-1.5 border transition-all flex flex-col gap-1 disabled:opacity-60 ${
                          isSelected
                            ? 'border-[#4ADE80] bg-[#2F855A]/25'
                            : 'border-white/10 bg-[#121514] hover:border-white/25'
                        }`}
                      >
                        <div className="relative w-full aspect-[3/4] rounded-lg overflow-hidden bg-white">
                          {thumb ? (
                            <img
                              src={thumb}
                              alt={f.label}
                              className="w-full h-full object-contain bg-white"
                            />
                          ) : (
                            <div className="w-full h-full bg-white/10 animate-pulse" />
                          )}
                          {isSelected && (
                            <span className="absolute top-1 right-1 w-4 h-4 rounded-full bg-[#2F855A] text-white flex items-center justify-center">
                              <Check className="w-2.5 h-2.5" />
                            </span>
                          )}
                        </div>
                        <span
                          className={`text-[10px] font-bold leading-tight text-center line-clamp-2 w-full ${
                            isSelected ? 'text-[#4ADE80]' : 'text-white/85'
                          }`}
                        >
                          {f.label}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Row 3.5: Selective Ink & Stamp Layer Controls (Visible when 'ink-layer' is active) */}
                {activePage.filter === 'ink-layer' && (() => {
                  const curLayer: InkLayerOptions = {
                    ...DEFAULT_INK_LAYER,
                    ...(activePage.inkLayer || {}),
                  };
                  return (
                    <div className="rounded-2xl bg-[#121514] border border-white/10 p-2.5 sm:p-3 space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-white/85">
                          Lớp chọn mực &amp; con dấu
                        </span>
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-white/55 mr-0.5">Nhận diện:</span>
                          {(
                            [
                              { val: 40, label: 'Vừa' },
                              { val: 65, label: 'Chuẩn' },
                              { val: 90, label: 'Cao' },
                            ] as const
                          ).map((lvl) => (
                            <button
                              key={lvl.val}
                              type="button"
                              disabled={isProcessing}
                              onClick={() => handleUpdateInkLayer({ sensitivity: lvl.val })}
                              className={`min-h-[26px] px-2 rounded-md text-[10px] font-bold transition-colors disabled:opacity-50 ${
                                Math.abs(curLayer.sensitivity - lvl.val) <= 12
                                  ? 'bg-[#2F855A] text-white'
                                  : 'bg-white/8 text-white/70 hover:text-white'
                              }`}
                            >
                              {lvl.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-1.5">
                        <button
                          type="button"
                          disabled={isProcessing}
                          onClick={() => handleUpdateInkLayer({ keepBlue: !curLayer.keepBlue })}
                          className={`min-h-[38px] px-2 rounded-xl border text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 ${
                            curLayer.keepBlue
                              ? 'border-[#3B82F6] bg-[#1D4ED8]/25 text-white'
                              : 'border-white/10 bg-white/5 text-white/45 line-through'
                          }`}
                        >
                          <span
                            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                              curLayer.keepBlue ? 'bg-[#3B82F6]' : 'bg-white/25'
                            }`}
                          />
                          <span className="truncate">Chữ xanh</span>
                        </button>

                        <button
                          type="button"
                          disabled={isProcessing}
                          onClick={() => handleUpdateInkLayer({ keepRed: !curLayer.keepRed })}
                          className={`min-h-[38px] px-2 rounded-xl border text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 ${
                            curLayer.keepRed
                              ? 'border-[#EF4444] bg-[#DC2626]/25 text-white'
                              : 'border-white/10 bg-white/5 text-white/45 line-through'
                          }`}
                        >
                          <span
                            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                              curLayer.keepRed ? 'bg-[#EF4444]' : 'bg-white/25'
                            }`}
                          />
                          <span className="truncate">Dấu đỏ</span>
                        </button>

                        <button
                          type="button"
                          disabled={isProcessing}
                          onClick={() => handleUpdateInkLayer({ keepBlack: !curLayer.keepBlack })}
                          className={`min-h-[38px] px-2 rounded-xl border text-[11px] font-bold flex items-center justify-center gap-1.5 transition-colors disabled:opacity-50 ${
                            curLayer.keepBlack
                              ? 'border-white/55 bg-white/15 text-white'
                              : 'border-white/10 bg-white/5 text-white/45 line-through'
                          }`}
                        >
                          <span
                            className={`w-2.5 h-2.5 rounded-full shrink-0 border border-white/40 ${
                              curLayer.keepBlack ? 'bg-[#111827]' : 'bg-white/20'
                            }`}
                          />
                          <span className="truncate">Chữ đen</span>
                        </button>
                      </div>
                    </div>
                  );
                })()}

                {/* Row 4: Consolidated Bottom Bar — Active Filter Info + Compact Scope Toggle & Apply-All */}
                {activeFilterMeta && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5 text-[11px] text-white/65">
                    <div className="min-w-0 flex-1 truncate">
                      <span className="font-bold text-white">{activeFilterMeta.label}:</span>{' '}
                      <span>{activeFilterMeta.desc}</span>
                    </div>
                    {pages.length > 1 && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <div
                          role="group"
                          aria-label="Phạm vi áp dụng bộ lọc"
                          className="inline-flex items-center p-0.5 rounded-lg bg-white/8 border border-white/10"
                        >
                          <button
                            type="button"
                            onClick={() => setFilterApplyScope('current')}
                            className={`min-h-[26px] px-2 rounded-md text-[10px] font-bold transition-colors whitespace-nowrap ${
                              filterApplyScope === 'current'
                                ? 'bg-[#2F855A] text-white'
                                : 'text-white/65 hover:text-white'
                            }`}
                          >
                            Chỉ tờ {activeIndex + 1}
                          </button>
                          <button
                            type="button"
                            onClick={() => setFilterApplyScope('all')}
                            className={`min-h-[26px] px-2 rounded-md text-[10px] font-bold transition-colors whitespace-nowrap ${
                              filterApplyScope === 'all'
                                ? 'bg-[#2F855A] text-white'
                                : 'text-white/65 hover:text-white'
                            }`}
                          >
                            Toàn bộ ({pages.length})
                          </button>
                        </div>

                        {filterApplyScope === 'current' && (
                          <button
                            type="button"
                            disabled={isProcessing}
                            onClick={() =>
                              applyFilterToAllPages(
                                activePage.filter,
                                activePage.filter === 'ink-layer' ? activePage.inkLayer : undefined
                              )
                            }
                            className="shrink-0 min-h-[28px] px-2.5 rounded-lg bg-[#2F855A]/25 hover:bg-[#2F855A]/40 border border-[#4ADE80]/30 text-[10px] sm:text-[11px] font-bold text-[#4ADE80] whitespace-nowrap disabled:opacity-50"
                          >
                            Áp dụng cả {pages.length} tờ
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 2. Slide-Up Drawer: vFlat-Style "Hơn" Tool Grid */}
          {!isCropping && activeDrawer === 'more' && (
            <div
              className="fixed inset-x-0 bottom-[68px] z-30 flex justify-center px-0 sm:px-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-full max-w-2xl rounded-t-3xl bg-[#1D2120] border-t border-x border-white/12 p-5 space-y-4 shadow-2xl animate-sheet-up max-h-[68dvh] overflow-y-auto">
                <div className="flex items-center justify-between">
                  <h4 className="text-base font-extrabold text-white">Hơn</h4>
                  <button
                    type="button"
                    onClick={() => setActiveDrawer('rename')}
                    aria-label="Đổi tên tài liệu"
                    className="min-h-[38px] min-w-[38px] rounded-xl text-white/85 hover:bg-white/10 flex items-center justify-center"
                  >
                    <Edit3 className="w-4 h-4" />
                  </button>
                </div>

                <div className="grid grid-cols-4 sm:grid-cols-5 gap-y-4 gap-x-2">
                  {[
                    {
                      label: 'Tẩy vết bẩn',
                      icon: Eraser,
                      action: () => {
                        setCompareOriginal(false);
                        setZoomed(false);
                        setActiveDrawer('none');
                        setIsErasing(true);
                      },
                    },
                    {
                      label: 'Tách sách 2 trang',
                      icon: BookOpen,
                      action: handleSplitActiveBookSpread,
                    },
                    {
                      label: 'Căn thẳng chữ',
                      icon: RotateCcw,
                      action: () => {
                        setActiveDrawer('none');
                        handleAutoDeskewPage();
                      },
                    },
                    {
                      label: 'Xoay 90°',
                      icon: RotateCw,
                      action: () => {
                        updateActivePage({ rotation: (activePage.rotation + 90) % 360 });
                        setActiveDrawer('none');
                      },
                    },
                    {
                      label: 'Sáng & Nét',
                      icon: SlidersHorizontal,
                      action: () => setActiveDrawer('adjust'),
                    },
                    {
                      label: compareOriginal ? 'Tắt so sánh' : 'So sánh trượt',
                      icon: Eye,
                      action: () => {
                        setIsErasing(false);
                        setCompareSplit(50);
                        setCompareOriginal((v) => !v);
                        setActiveDrawer('none');
                      },
                    },
                    {
                      label: zoomed ? 'Thu vừa' : 'Phóng to',
                      icon: zoomed ? ZoomOut : ZoomIn,
                      action: () => {
                        setZoomed((z) => !z);
                        setActiveDrawer('none');
                      },
                    },
                    {
                      label: 'Chụp lại trang',
                      icon: RefreshCw,
                      action: handleRetakeActivePage,
                    },
                    ...(pages.length >= 2
                      ? [
                          {
                            label: pages.length >= 4 ? 'Ghép 4 lên A4' : 'Ghép 2 lên A4',
                            icon: LayoutGrid,
                            action: () => handleCombinePagesGridOnA4(pages.length >= 4 ? '4up' : '2up'),
                          },
                        ]
                      : []),
                    ...(onSendToNote
                      ? [
                          {
                            label: 'Đưa vào Ghi chú',
                            icon: NotebookPen,
                            action: () => {
                              setActiveDrawer('none');
                              onSendToNote({
                                title: `${docTitle || 'Tài liệu scan'} - Trang ${activeIndex + 1}`,
                                imageDataUrl: activePage.processedDataUrl,
                              });
                            },
                          },
                        ]
                      : []),
                    {
                      label: 'Quét thêm',
                      icon: Camera,
                      action: () => {
                        setActiveDrawer('none');
                        startCamera('environment', undefined, true);
                      },
                    },
                    {
                      label: 'Thư viện ảnh',
                      icon: ImagePlus,
                      htmlFor: galleryInputId,
                      action: () => setActiveDrawer('none'),
                    },
                    {
                      label: 'Duyệt thư mục',
                      icon: FolderOpen,
                      htmlFor: deviceFileInputId,
                      action: () => setActiveDrawer('none'),
                    },
                    {
                      label: 'Sắp xếp trang',
                      icon: Layers,
                      action: () => setActiveDrawer('pages'),
                    },
                    {
                      label: 'Lưu ảnh JPG',
                      icon: Download,
                      action: handleSaveCurrentImage,
                    },
                    {
                      label: 'Tạo ZIP',
                      icon: FolderArchive,
                      action: handleExportZipImages,
                    },
                    {
                      label: 'Chia sẻ PDF',
                      icon: Share2,
                      action: handleQuickSharePdf,
                    },
                    {
                      label: 'Nhận dạng chữ',
                      icon: ScanText,
                      action: handleRunOcrOnActivePage,
                    },
                    {
                      label: 'Lọc mọi trang',
                      icon: Wand2,
                      action: () => {
                        applyFilterToAllPages(activePage.filter);
                        setActiveDrawer('none');
                      },
                    },
                    {
                      label: 'Cất nháp',
                      icon: BookmarkPlus,
                      action: handleSaveAsNamedDraft,
                    },
                  ].map((item) => {
                    const Icon = item.icon;
                    if ('htmlFor' in item && item.htmlFor) {
                      return (
                        <label
                          key={item.label}
                          htmlFor={item.htmlFor}
                          onClick={item.action}
                          className="cursor-pointer flex flex-col items-center justify-start gap-1.5 py-2 px-1 rounded-2xl hover:bg-white/8 active:scale-95 transition-all"
                        >
                          <span className="w-11 h-11 rounded-2xl bg-white/8 flex items-center justify-center text-white">
                            <Icon className="w-5 h-5" />
                          </span>
                          <span className="text-[11px] font-medium text-white/85 text-center leading-tight">
                            {item.label}
                          </span>
                        </label>
                      );
                    }
                    return (
                      <button
                        key={item.label}
                        type="button"
                        onClick={item.action}
                        className="flex flex-col items-center justify-start gap-1.5 py-2 px-1 rounded-2xl hover:bg-white/8 active:scale-95 transition-all"
                      >
                        <span className="w-11 h-11 rounded-2xl bg-white/8 flex items-center justify-center text-white">
                          <Icon className="w-5 h-5" />
                        </span>
                        <span className="text-[11px] font-medium text-white/85 text-center leading-tight">
                          {item.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* 3. Slide-Up Drawer: Brightness, Contrast & Sharpness Sliders */}
          {!isCropping && activeDrawer === 'adjust' && (
            <div
              className="fixed inset-x-0 bottom-[68px] z-30 flex justify-center px-0 sm:px-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-full max-w-xl rounded-t-3xl bg-[#1D2120] border-t border-x border-white/12 p-5 space-y-4 shadow-2xl animate-sheet-up">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-extrabold text-white">Tinh chỉnh sáng, tương phản & Độ nét</h4>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        updateActivePage({ brightness: 0, contrast: 0, sharpness: 60, skewAngle: 0 })
                      }
                      className="text-xs font-semibold text-[#4ADE80] hover:underline"
                    >
                      Đặt lại
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveDrawer('none')}
                      className="min-h-[34px] min-w-[34px] rounded-xl text-white/70 hover:bg-white/10 flex items-center justify-center"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>
                <label className="block space-y-1.5">
                  <div className="flex justify-between text-xs text-white/75">
                    <span>Độ sắc nét (Tăng nét chữ)</span>
                    <span className="font-mono tabular-nums">{activePage.sharpness ?? 60}%</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={5}
                    value={activePage.sharpness ?? 60}
                    onChange={(e) => updateActivePage({ sharpness: Number(e.target.value) })}
                    className="w-full accent-[#4ADE80]"
                  />
                </label>
                <label className="block space-y-1.5">
                  <div className="flex justify-between text-xs text-white/75">
                    <span>Độ sáng</span>
                    <span className="font-mono tabular-nums">{activePage.brightness}</span>
                  </div>
                  <input
                    type="range"
                    min={-35}
                    max={35}
                    value={activePage.brightness}
                    onChange={(e) => updateActivePage({ brightness: Number(e.target.value) })}
                    className="w-full accent-[#4ADE80]"
                  />
                </label>
                <label className="block space-y-1.5">
                  <div className="flex justify-between text-xs text-white/75">
                    <span>Tương phản</span>
                    <span className="font-mono tabular-nums">{activePage.contrast}</span>
                  </div>
                  <input
                    type="range"
                    min={-35}
                    max={35}
                    value={activePage.contrast}
                    onChange={(e) => updateActivePage({ contrast: Number(e.target.value) })}
                    className="w-full accent-[#4ADE80]"
                  />
                </label>
                <div className="space-y-1.5 pt-1 border-t border-white/10">
                  <div className="flex items-center justify-between text-xs text-white/75">
                    <span>Căn nghiêng dòng chữ</span>
                    <div className="flex items-center gap-2">
                      <span className="font-mono tabular-nums">
                        {(activePage.skewAngle ?? 0) > 0 ? '+' : ''}
                        {(activePage.skewAngle ?? 0).toFixed(2)}°
                      </span>
                      <button
                        type="button"
                        onClick={handleAutoDeskewPage}
                        disabled={isProcessing}
                        className="px-2 py-0.5 rounded-lg bg-[#2F855A]/25 text-[#4ADE80] hover:bg-[#2F855A]/40 text-[11px] font-bold"
                      >
                        Tự căn thẳng
                      </button>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={-8}
                    max={8}
                    step={0.25}
                    value={activePage.skewAngle ?? 0}
                    onChange={(e) => updateActivePage({ skewAngle: Number(e.target.value) })}
                    className="w-full accent-[#4ADE80]"
                  />
                </div>

                {/* Smart Border Trim & Diverse 13 Paper/Card Aspect Presets */}
                <div className="space-y-2.5 pt-2 border-t border-white/10">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <span className="block text-xs font-bold text-white/90">
                        Tự gọt sạch viền thừa &amp; tẩy rìa cong
                      </span>
                      <span className="block text-[10px] text-white/50">
                        Loại bỏ dải mặt bàn / bóng mép còn sót sau khi nắn phẳng
                      </span>
                    </div>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={activePage.autoTrimBorder ?? true}
                      onClick={() =>
                        updateActivePage({ autoTrimBorder: !(activePage.autoTrimBorder ?? true) })
                      }
                      className={`relative shrink-0 w-10 h-6 rounded-full transition-colors ${
                        (activePage.autoTrimBorder ?? true) ? 'bg-[#2F855A]' : 'bg-white/20'
                      }`}
                    >
                      <span
                        className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                          (activePage.autoTrimBorder ?? true) ? 'translate-x-4' : 'translate-x-0'
                        }`}
                      />
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs text-white/75">
                      <span>Loại giấy / Tỉ lệ khung ({SCAN_ASPECT_PRESETS.length} chuẩn)</span>
                      <span className="text-[10px] font-mono text-[#4ADE80]">
                        {SCAN_ASPECT_PRESETS.find((p) => p.id === (activePage.aspectPreset ?? 'auto'))
                          ?.sizeHint || 'Phối cảnh chuẩn'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                      {SCAN_ASPECT_PRESETS.map((preset) => {
                        const selected = (activePage.aspectPreset ?? 'auto') === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            onClick={() => updateActivePage({ aspectPreset: preset.id })}
                            className={`shrink-0 min-h-[34px] px-2.5 rounded-xl text-[11px] font-bold transition-colors whitespace-nowrap ${
                              selected
                                ? 'bg-[#2F855A] text-white'
                                : 'bg-white/8 text-white/80 hover:bg-white/15'
                            }`}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* 4. Slide-Up Drawer: Page Filmstrip & Reorder */}
          {!isCropping && activeDrawer === 'pages' && (
            <div
              className="fixed inset-x-0 bottom-[68px] z-30 flex justify-center px-0 sm:px-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-full max-w-2xl rounded-t-3xl bg-[#1D2120] border-t border-x border-white/12 p-4 space-y-3 shadow-2xl animate-sheet-up">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <h4 className="text-sm font-extrabold text-white">
                    Sắp xếp trang ({pages.length}) · Đang chọn trang {activeIndex + 1}
                  </h4>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => {
                        setActiveDrawer('none');
                        setMatrixOpen(true);
                      }}
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#2F855A] hover:bg-[#276749] text-white text-xs font-bold inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <LayoutGrid className="w-3.5 h-3.5" />
                      <span>Ma trận đầy đủ</span>
                    </button>
                    <button
                      type="button"
                      disabled={activeIndex === 0}
                      onClick={() => movePage(-1)}
                      className="min-h-[34px] px-2.5 rounded-lg bg-white/10 text-xs font-semibold disabled:opacity-35 inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <ArrowLeft className="w-3.5 h-3.5" />
                      <span>Đẩy lên</span>
                    </button>
                    <button
                      type="button"
                      disabled={activeIndex === pages.length - 1}
                      onClick={() => movePage(1)}
                      className="min-h-[34px] px-2.5 rounded-lg bg-white/10 text-xs font-semibold disabled:opacity-35 inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <span>Đẩy xuống</span>
                      <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={handleRetakeActivePage}
                      className="min-h-[34px] px-2.5 rounded-lg bg-[#2F855A]/25 text-[#4ADE80] hover:bg-[#2F855A]/35 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Chụp lại</span>
                    </button>
                    {pages.length >= 2 && (
                      <button
                        type="button"
                        onClick={() => handleCombinePagesGridOnA4(pages.length >= 4 ? '4up' : '2up')}
                        className="min-h-[34px] px-2.5 rounded-lg bg-white/10 hover:bg-white/18 text-white text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                      >
                        <LayoutGrid className="w-3.5 h-3.5 text-[#4ADE80]" />
                        <span>{pages.length >= 4 ? 'Ghép 4/A4' : 'Ghép 2/A4'}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={deleteCurrentPage}
                      className="min-h-[34px] px-2.5 rounded-lg bg-red-500/15 text-[#FCA5A5] hover:bg-red-500/25 text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Xóa trang</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveDrawer('none')}
                      className="min-h-[34px] min-w-[34px] rounded-lg text-white/70 hover:bg-white/10 flex items-center justify-center"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="flex items-center gap-2.5 overflow-x-auto pb-1 no-scrollbar">
                  {pages.map((p, idx) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setCompareOriginal(false);
                        setActiveIndex(idx);
                      }}
                      className={`relative shrink-0 w-16 aspect-[3/4] rounded-xl overflow-hidden border-2 bg-white transition-all ${
                        idx === activeIndex
                          ? 'border-[#4ADE80] ring-2 ring-[#4ADE80]/30'
                          : 'border-white/20 opacity-75 hover:opacity-100'
                      }`}
                    >
                      <img
                        src={p.processedDataUrl}
                        alt={`Trang ${idx + 1}`}
                        className="w-full h-full object-contain bg-white"
                      />
                      <span className="absolute bottom-1 right-1 rounded bg-black/80 text-white text-[10px] font-mono tabular-nums px-1.5 py-0.5">
                        {idx + 1}
                      </span>
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setActiveDrawer('none');
                      startCamera('environment', undefined, true);
                    }}
                    className="shrink-0 w-16 aspect-[3/4] rounded-xl border border-dashed border-white/30 bg-white/5 hover:bg-white/10 flex flex-col items-center justify-center gap-1 text-white/80"
                  >
                    <Camera className="w-5 h-5 text-[#4ADE80]" />
                    <span className="text-[10px] font-semibold">Chụp</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveDrawer('none');
                      setImportPickerOpen(true);
                    }}
                    className="shrink-0 w-16 aspect-[3/4] rounded-xl border border-dashed border-white/30 bg-white/5 hover:bg-white/10 flex flex-col items-center justify-center gap-1 text-white/80"
                  >
                    <FolderOpen className="w-5 h-5 text-[#4ADE80]" />
                    <span className="text-[10px] font-semibold">Thư viện</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 5. Slide-Up Drawer: Inline Rename */}
          {!isCropping && activeDrawer === 'rename' && (
            <div
              className="fixed inset-x-0 bottom-[68px] z-30 flex justify-center px-0 sm:px-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-full max-w-xl rounded-t-3xl bg-[#1D2120] border-t border-x border-white/12 p-5 space-y-3 shadow-2xl animate-sheet-up">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-extrabold text-white">Đổi tên tài liệu</h4>
                  <button
                    type="button"
                    onClick={() => setActiveDrawer('none')}
                    className="min-h-[34px] min-w-[34px] rounded-xl text-white/70 hover:bg-white/10 flex items-center justify-center"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <input
                  type="text"
                  value={docTitle}
                  onChange={(e) => setDocTitle(e.target.value)}
                  autoFocus
                  placeholder="Nhập tên tài liệu..."
                  className="w-full min-h-[44px] rounded-xl bg-[#121514] border border-white/15 px-3.5 text-sm text-white focus:outline-none focus:border-[#4ADE80]"
                />
                <button
                  type="button"
                  onClick={() => setActiveDrawer('none')}
                  className="w-full min-h-[42px] rounded-xl bg-[#2F855A] text-white text-xs font-bold hover:bg-[#246A47]"
                >
                  Lưu tên
                </button>
              </div>
            </div>
          )}

          {/* 6. Slide-Up Drawer: Inline OCR Text Recognition */}
          {!isCropping && activeDrawer === 'ocr' && (
            <div
              className="fixed inset-x-0 bottom-[68px] z-30 flex justify-center px-0 sm:px-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="w-full max-w-2xl rounded-t-3xl bg-[#1D2120] border-t border-x border-white/12 p-5 space-y-3 shadow-2xl animate-sheet-up max-h-[65dvh] flex flex-col">
                <div className="flex items-center justify-between shrink-0">
                  <h4 className="text-sm font-extrabold text-white flex items-center gap-2">
                    <ScanText className="w-4 h-4 text-[#4ADE80]" />
                    <span>Văn bản nhận dạng (Trang {activeIndex + 1})</span>
                  </h4>
                  <button
                    type="button"
                    onClick={() => setActiveDrawer('none')}
                    className="min-h-[34px] min-w-[34px] rounded-xl text-white/70 hover:bg-white/10 flex items-center justify-center"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                {ocrRunning ? (
                  <div className="rounded-2xl bg-[#FAFDF9] border border-[#DCE8D8] px-3 py-4">
                    <PandaProgressBar
                      percent={ocrProgress}
                      label="Đang đọc chữ tiếng Việt & Anh"
                      compact
                    />
                  </div>
                ) : (
                  <>
                    <textarea
                      value={ocrText}
                      onChange={(e) => setOcrText(e.target.value)}
                      rows={6}
                      className="w-full flex-1 rounded-xl bg-[#121514] border border-white/15 p-3 text-xs sm:text-sm text-white/95 leading-relaxed focus:outline-none focus:border-[#4ADE80]"
                    />
                    <div className={`grid gap-2 shrink-0 ${onSendToNote ? 'grid-cols-3' : 'grid-cols-2'}`}>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(ocrText).catch(() => {});
                          onNotify('Đã sao chép toàn bộ văn bản!');
                        }}
                        className="min-h-[42px] rounded-xl bg-[#2F855A] text-white text-xs font-bold hover:bg-[#246A47] inline-flex items-center justify-center gap-1.5"
                      >
                        <Copy className="w-4 h-4" />
                        <span>Sao chép</span>
                      </button>
                      {onSendToNote && (
                        <button
                          type="button"
                          onClick={() => {
                            setActiveDrawer('none');
                            onSendToNote({
                              title: `OCR · ${docTitle || 'Tài liệu scan'} (Trang ${activeIndex + 1})`,
                              text: ocrText,
                            });
                          }}
                          className="min-h-[42px] rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-200 border border-amber-400/30 text-xs font-bold inline-flex items-center justify-center gap-1.5"
                        >
                          <NotebookPen className="w-4 h-4" />
                          <span>Đưa vào Note</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          const blob = new Blob([ocrText], { type: 'text/plain;charset=utf-8' });
                          const clean = (docTitle.trim() || 'van-ban-ocr').replace(/\.pdf$/i, '');
                          downloadBlob(blob, `${clean}-trang-${activeIndex + 1}.txt`);
                          onNotify('Đã tải tệp văn bản (.TXT)!');
                        }}
                        className="min-h-[42px] rounded-xl bg-white/10 hover:bg-white/18 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
                      >
                        <FileType className="w-4 h-4 text-[#4ADE80]" />
                        <span>Tạo TXT</span>
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>
          )}

          {/* Bottom Bar: Switches cleanly between 4-Corner Crop Actions OR 5-Icon vFlat Main Dock */}
          <footer className="relative z-40 bg-[#0B0D0C] border-t border-white/10 pb-safe shrink-0">
            {isCropping ? (
              <div className="max-w-2xl mx-auto px-2.5 sm:px-4 py-2 space-y-2">
                {/* 13 Diverse Paper/Document Aspect Ratio Presets Strip */}
                <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                  <span className="shrink-0 text-[10px] font-bold text-white/55 pr-1 whitespace-nowrap">
                    Loại giấy:
                  </span>
                  {SCAN_ASPECT_PRESETS.map((preset) => {
                    const selected = (activePage.aspectPreset ?? 'auto') === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        title={preset.sizeHint}
                        onClick={() => {
                          setPages((prev) =>
                            prev.map((p, idx) =>
                              idx === activeIndex ? { ...p, aspectPreset: preset.id as ScanAspectPreset } : p
                            )
                          );
                        }}
                        className={`shrink-0 h-7 px-2.5 rounded-lg text-[11px] font-bold transition-colors whitespace-nowrap ${
                          selected
                            ? 'bg-[#2F855A] text-white'
                            : 'bg-white/8 text-white/75 hover:bg-white/15'
                        }`}
                      >
                        {preset.label}
                      </button>
                    );
                  })}
                </div>

                {/* Primary Crop Controls Row */}
                <div className="flex items-center justify-between gap-1.5 sm:gap-2">
                  <div className="flex items-center gap-1 sm:gap-1.5 overflow-x-auto no-scrollbar">
                    <button
                      type="button"
                      onClick={handleAutoDetectInCropper}
                      disabled={isProcessing}
                      className="min-h-[40px] px-2.5 sm:px-3 rounded-xl bg-white/10 hover:bg-white/18 text-xs font-bold text-[#4ADE80] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
                    >
                      <Wand2 className="w-3.5 h-3.5 shrink-0" />
                      <span>Tự nhận mép</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleShrinkCropInward}
                      title="Co đều cả 4 cạnh vào thêm 1% để cắt sạch viền thừa"
                      className="min-h-[40px] px-2.5 rounded-xl bg-white/10 hover:bg-white/18 text-xs font-bold text-white/90 inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                    >
                      <Crop className="w-3.5 h-3.5 text-[#4ADE80] shrink-0" />
                      <span>Thu gọn 1%</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        const next = !(activePage.autoTrimBorder ?? true);
                        setPages((prev) =>
                          prev.map((p, idx) =>
                            idx === activeIndex ? { ...p, autoTrimBorder: next } : p
                          )
                        );
                        onNotify(
                          next
                            ? 'Đã bật tự gọt viền nền thừa & tẩy rìa cong.'
                            : 'Đã tắt tự gọt viền — giữ đúng tuyệt đối khung bạn kéo.'
                        );
                      }}
                      className={`min-h-[40px] px-2.5 rounded-xl text-xs font-bold whitespace-nowrap shrink-0 transition-colors ${
                        (activePage.autoTrimBorder ?? true)
                          ? 'bg-[#2F855A]/30 text-[#4ADE80] border border-[#4ADE80]/35'
                          : 'bg-white/8 text-white/60 hover:bg-white/15'
                      }`}
                    >
                      Gọt viền: {(activePage.autoTrimBorder ?? true) ? 'Bật' : 'Tắt'}
                    </button>
                    <button
                      type="button"
                      onClick={() => cropHistory.set(FULL_FRAME_CORNERS.map((c) => ({ ...c })) as Quad)}
                      className="min-h-[40px] px-2.5 rounded-xl bg-white/8 hover:bg-white/15 text-xs font-semibold text-white/80 whitespace-nowrap shrink-0"
                    >
                      Toàn ảnh
                    </button>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => applyPerspectiveCrop(false)}
                      disabled={isProcessing}
                      className="min-h-[40px] px-3.5 sm:px-4 rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-xs font-bold text-white inline-flex items-center gap-1.5 whitespace-nowrap"
                    >
                      {isProcessing ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Check className="w-4 h-4 shrink-0" />
                      )}
                      <span>{pages.length > 1 ? 'Xong · Lọc màu' : 'Áp dụng'}</span>
                    </button>
                  </div>
                </div>
              </div>
            ) : isErasing ? (
              <div className="max-w-2xl mx-auto h-[68px] px-2.5 sm:px-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-[11px] font-semibold text-white/65 hidden sm:inline mr-1">
                    Cỡ cọ tẩy:
                  </span>
                  {(
                    [
                      { id: 'sm', label: 'Nhỏ' },
                      { id: 'md', label: 'Vừa' },
                      { id: 'lg', label: 'Lớn' },
                    ] as const
                  ).map((sz) => (
                    <button
                      key={sz.id}
                      type="button"
                      onClick={() => setEraseBrushSize(sz.id)}
                      className={`min-h-[38px] px-2.5 sm:px-3 rounded-xl text-xs font-bold transition-colors ${
                        eraseBrushSize === sz.id
                          ? 'bg-[#2F855A] text-white'
                          : 'bg-white/10 text-white/80 hover:bg-white/18'
                      }`}
                    >
                      {sz.label}
                    </button>
                  ))}
                  {(activePage.eraseStrokes?.length ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => updateActivePage({ eraseStrokes: [] })}
                      className="min-h-[38px] px-2.5 rounded-xl bg-red-500/20 hover:bg-red-500/30 text-[#FCA5A5] text-xs font-semibold whitespace-nowrap"
                    >
                      Xóa hết tẩy
                    </button>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setIsErasing(false)}
                  className="min-h-[42px] px-4 rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-xs font-bold text-white inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  <Check className="w-4 h-4" />
                  <span>Xong</span>
                </button>
              </div>
            ) : (
              <div className="max-w-2xl mx-auto h-[68px] grid grid-cols-5 items-center px-1 sm:px-4">
                <button
                  type="button"
                  onClick={() => {
                    setActiveDrawer('none');
                    setZoomed(false);
                    openCropEditor();
                  }}
                  className="flex flex-col items-center justify-center gap-1 py-2 rounded-xl text-[#4ADE80] hover:text-white transition-colors"
                >
                  <Crop className="w-5 h-5" />
                  <span className="text-[11px] font-bold whitespace-nowrap">Chỉnh mép</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveDrawer((d) => (d === 'filters' ? 'none' : 'filters'))}
                  className={`flex flex-col items-center justify-center gap-1 py-2 rounded-xl transition-colors ${
                    activeDrawer === 'filters' ? 'text-[#4ADE80]' : 'text-white/85 hover:text-white'
                  }`}
                >
                  <Palette className="w-5 h-5" />
                  <span className="text-[11px] font-semibold whitespace-nowrap">Bộ lọc</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveDrawer((d) => (d === 'adjust' ? 'none' : 'adjust'))}
                  className={`flex flex-col items-center justify-center gap-1 py-2 rounded-xl transition-colors ${
                    activeDrawer === 'adjust' ? 'text-[#4ADE80]' : 'text-white/85 hover:text-white'
                  }`}
                >
                  <SlidersHorizontal className="w-5 h-5" />
                  <span className="text-[11px] font-semibold whitespace-nowrap">Sáng & Nét</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveDrawer((d) => (d === 'pages' ? 'none' : 'pages'))}
                  className={`flex flex-col items-center justify-center gap-1 py-2 rounded-xl transition-colors ${
                    activeDrawer === 'pages' ? 'text-[#4ADE80]' : 'text-white/85 hover:text-white'
                  }`}
                >
                  <Layers className="w-5 h-5" />
                  <span className="text-[11px] font-semibold tabular-nums whitespace-nowrap">
                    Trang ({activeIndex + 1}/{pages.length})
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveDrawer((d) => (d === 'more' ? 'none' : 'more'))}
                  className={`flex flex-col items-center justify-center gap-1 py-2 rounded-xl transition-colors ${
                    activeDrawer === 'more' ? 'text-[#4ADE80]' : 'text-white/85 hover:text-white'
                  }`}
                >
                  <MoreHorizontal className="w-5 h-5" />
                  <span className="text-[11px] font-semibold whitespace-nowrap">Thêm</span>
                </button>
              </div>
            )}
          </footer>
        </div>
      )}

      {/* PDF Văn Phòng-style Full-Session Scanned Pages Matrix + Sidebar Presets */}
      <ScanPagesMatrixModal
        open={matrixOpen}
        pages={pages}
        activeIndex={activeIndex}
        qualityMap={qualityMap}
        docTitle={docTitle}
        pageSize={pageSize}
        dpi={dpi}
        quality={quality}
        submitPreset={submitPreset}
        searchablePdf={presetSearchable}
        targetMaxMb={presetTargetMb}
        canUndo={scanUndoStack.length > 0}
        isProcessing={isProcessing}
        onClose={() => setMatrixOpen(false)}
        onSelectPageForEdit={(idx) => {
          setMatrixOpen(false);
          setActiveIndex(idx);
          setStudioOpen(true);
          setIsCropping(false);
          setActiveDrawer('filters');
        }}
        onOpenCropForPage={(idx) => {
          setMatrixOpen(false);
          setStudioOpen(true);
          openCropEditorForPage(idx);
        }}
        onRetakePage={handleRetakePageAt}
        onRotatePage={handleRotatePageAt}
        onDeletePage={handleDeletePageAt}
        onReorderPages={handleReorderPages}
        onAddFromCamera={() => {
          setMatrixOpen(false);
          startCamera('environment', undefined, true);
        }}
        onAddFromNativeCamera={() => {
          setMatrixOpen(false);
          const input = document.getElementById(nativeCameraInputId) as HTMLInputElement | null;
          input?.click();
        }}
        onAddFromGallery={() => {
          setMatrixOpen(false);
          setImportPickerOpen(true);
        }}
        onOpenIdCardMode={() => {
          setMatrixOpen(false);
          setStudioOpen(false);
          setMode('id-card');
        }}
        onUndo={handleScanUndo}
        onClearAll={() => {
          setMatrixOpen(false);
          void handleDiscardActiveDraft();
        }}
        onChangeDocTitle={setDocTitle}
        onChangePageSize={setPageSize}
        onChangeDpi={setDpi}
        onChangeQuality={setQuality}
        onChangeSubmitPreset={handleSelectSubmitPreset}
        onApplyCoreStyleToAll={applyFilterToAllPages}
        onChangeSearchablePdf={setPresetSearchable}
        onChangeTargetMaxMb={setPresetTargetMb}
        onProceedExport={() => {
          setMatrixOpen(false);
          setShowExportPreview(true);
        }}
      />

      {/* Interactive Compiled PDF Export Preview Modal (Step 3: Review & Export PDF) */}
      <PdfExportPreviewModal
        open={showExportPreview}
        pages={pages}
        docTitle={docTitle}
        pageSize={pageSize}
        orientation={orientation}
        margin={margin}
        quality={quality}
        dpi={dpi}
        initialSearchablePdf={presetSearchable}
        initialTargetMaxMb={presetTargetMb}
        onChangeDocTitle={setDocTitle}
        onChangePageSize={setPageSize}
        onChangeOrientation={setOrientation}
        onChangeMargin={setMargin}
        onChangeQuality={setQuality}
        onChangeDpi={setDpi}
        onBackToCapture={() => {
          setShowExportPreview(false);
          setStudioOpen(false);
          setActiveDrawer('none');
          setIsCropping(false);
        }}
        onBackToEdit={(pageIdx) => {
          setShowExportPreview(false);
          setStudioOpen(true);
          setActiveDrawer('none');
          if (typeof pageIdx === 'number' && pageIdx >= 0 && pageIdx < pages.length) {
            setActiveIndex(pageIdx);
            setIsCropping(false);
            setCompareOriginal(false);
          }
        }}
        onBackToCropOriginal={(pageIdx) => {
          setShowExportPreview(false);
          setStudioOpen(true);
          openCropEditorForPage(
            typeof pageIdx === 'number' && pageIdx >= 0 && pageIdx < pages.length
              ? pageIdx
              : activeIndex
          );
        }}
        onConfirmExport={handleConfirmExportFromPreview}
        onSelectNextTool={handleSelectNextToolFromPreview}
      />

      {/* Cute Panda Celebration Modal after Export */}
      {exportedDoc && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={() => setExportedDoc(null)}
        >
          <div
            className="w-full max-w-md rounded-3xl bg-white p-6 text-center space-y-4 animate-sheet-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-36 h-36 mx-auto rounded-3xl overflow-hidden bg-[#F7F9F5] border border-[#E2EAE0]">
              <PandaImage
                src={PANDA_ASSETS.celebration}
                alt="Gấu trúc chúc mừng xuất PDF thành công"
                className="w-full h-full object-cover"
              />
            </div>
            <div>
              <h3 className="text-xl font-extrabold text-[#1C2420]">Xuất PDF thành công!</h3>
              <p className="text-xs text-[#56655C] mt-1 font-mono tabular-nums">
                {exportedDoc.name} · {exportedDoc.pageCount} trang · {formatBytes(exportedDoc.sizeBytes)}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => downloadBlob(exportedDoc.blob, exportedDoc.name)}
                className="min-h-[44px] rounded-xl bg-[#2F855A] text-white text-xs font-bold flex items-center justify-center gap-1.5 hover:bg-[#246A47]"
              >
                <Download className="w-4 h-4" />
                <span>Tải lại PDF</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  await shareOrDownloadBlob(exportedDoc.blob, exportedDoc.name);
                }}
                className="min-h-[44px] rounded-xl border border-[#DCE5D9] text-[#1C2420] text-xs font-semibold flex items-center justify-center gap-1.5 hover:bg-[#EEF3EC]"
              >
                <Share2 className="w-4 h-4 text-[#2F855A]" />
                <span>Chia sẻ</span>
              </button>
              <button
                type="button"
                onClick={() => setShowExportedNextMatrix(true)}
                className="col-span-2 min-h-[44px] rounded-xl bg-[#E6F4EC] border border-[#B8D7C4] text-[#246A47] text-xs font-bold hover:bg-[#D5ECDF] flex items-center justify-center gap-1.5"
              >
                <LayoutGrid className="w-4 h-4 text-[#2F855A]" />
                <span>Công cụ tiếp theo</span>
              </button>
            </div>

            <div className="flex flex-col gap-1.5 pt-1">
              <button
                type="button"
                onClick={handleDiscardActiveDraft}
                className="w-full min-h-[42px] rounded-xl border border-[#DCE5D9] text-xs font-bold text-[#1C2420] hover:bg-[#EEF3EC]"
              >
                Hoàn tất & Quét tài liệu mới
              </button>
              <button
                type="button"
                onClick={() => setExportedDoc(null)}
                className="w-full min-h-[38px] text-xs font-semibold text-[#56655C] hover:text-[#1C2420]"
              >
                Giữ lại các trang này để chỉnh tiếp
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Dual Image Source Picker Sheet (Photo Gallery + Full Device Folder Browser) */}
      {importPickerOpen && (
        <div
          onClick={() => setImportPickerOpen(false)}
          className="fixed inset-0 z-[60] bg-black/65 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-t-3xl sm:rounded-3xl bg-[#181C1B] border-t sm:border border-white/15 p-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:p-5 text-white shadow-2xl space-y-3 animate-sheet-up"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h4 className="text-sm sm:text-base font-extrabold text-white">Chọn nguồn tải ảnh</h4>
                <p className="text-[11px] text-white/60 mt-0.5">
                  Có thể chọn thêm ảnh từ nhiều thư mục khác nhau vào cùng tài liệu
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportPickerOpen(false)}
                aria-label="Đóng"
                className="min-h-[36px] min-w-[36px] rounded-xl text-white/70 hover:bg-white/10 flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5">
              <label
                htmlFor={galleryInputId}
                onClick={() => setImportPickerOpen(false)}
                className="cursor-pointer w-full min-h-[64px] px-4 py-3 rounded-2xl bg-[#2F855A]/20 hover:bg-[#2F855A]/30 border border-[#4ADE80]/40 active:scale-[0.98] transition-all flex items-center gap-3.5"
              >
                <div className="w-11 h-11 rounded-xl bg-[#2F855A] text-white flex items-center justify-center shrink-0">
                  <ImagePlus className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1 text-left">
                  <div className="text-sm font-extrabold text-white leading-tight">
                    Thư viện ảnh (Ảnh gần đây &amp; Album)
                  </div>
                  <div className="text-[11px] text-white/70 mt-0.5 leading-snug">
                    Mở nhanh ảnh mới chụp và các album phổ biến
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#4ADE80] shrink-0" />
              </label>

              <label
                htmlFor={deviceFileInputId}
                onClick={() => setImportPickerOpen(false)}
                className="cursor-pointer w-full min-h-[64px] px-4 py-3 rounded-2xl bg-white/8 hover:bg-white/14 border border-white/15 active:scale-[0.98] transition-all flex items-center gap-3.5"
              >
                <div className="w-11 h-11 rounded-xl bg-white/12 text-[#4ADE80] flex items-center justify-center shrink-0">
                  <FolderOpen className="w-5 h-5" />
                </div>
                <div className="min-w-0 flex-1 text-left">
                  <div className="text-sm font-extrabold text-white leading-tight">
                    Duyệt toàn bộ thư mục trên máy
                  </div>
                  <div className="text-[11px] text-white/70 mt-0.5 leading-snug">
                    Truy cập Zalo, Download, DCIM, Bộ sưu tập đầy đủ, Thẻ nhớ, Drive...
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-white/60 shrink-0" />
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Next-Tool Matrix Modal from Celebration screen */}
      <NextToolMatrixModal
        open={showExportedNextMatrix && Boolean(exportedDoc)}
        currentToolId="scan"
        onClose={() => setShowExportedNextMatrix(false)}
        onSelectTool={(nextToolId) => {
          if (!exportedDoc) return;
          const doc = exportedDoc;
          setShowExportedNextMatrix(false);
          setExportedDoc(null);
          onOpenToolWithDoc(nextToolId, doc);
        }}
      />

      {/* Bamboo Panda Progress Overlay during ZIP / Quick PDF Export */}
      <PandaProgressOverlay
        open={isProcessing && exportProgress > 0}
        percent={exportProgress}
        label={exportLabel}
      />
    </div>
  );
};

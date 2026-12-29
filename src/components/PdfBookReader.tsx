import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import {
  ArrowLeft,
  BookOpen,
  BookOpenText,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Loader2,
  Maximize2,
  Minimize2,
  Moon,
  Presentation,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Sun,
  Sunrise,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useBackHandler } from '../lib/appBackNav';
import { imagesToPdf } from '../lib/pdfEngine';
import {
  ParsedPresentation,
  isPresentationFilename,
  parsePresentationBlob,
  renderPresentationSlideToDataUrl,
} from '../lib/pptxReader';
import { downloadBlob, formatBytes, formatDateVi } from '../lib/storage';
import { SavedDocument } from '../types';
import { PandaProgressBar, PandaProgressOverlay } from './PandaProgressBar';

export interface PdfBookReaderProps {
  initialDoc?: SavedDocument | null;
  libraryDocs: SavedDocument[];
  onSaveDocument?: (doc: SavedDocument) => Promise<void>;
  onNotify: (msg: string) => void;
}

type LayoutMode = 'auto' | 'single' | 'double' | 'double-vertical';
type ReadingTheme = 'light' | 'sepia' | 'dark';

interface ActiveBook {
  id: string;
  name: string;
  blob: Blob;
  sizeBytes: number;
  kind: 'pdf' | 'ppt';
}

interface FlipAnimationState {
  dir: 'next' | 'prev';
  mode: 'single' | 'double';
  targetPage: number;
  underLeftPage: number | null;
  underRightPage: number | null;
  frontPage: number | null;
  backPage: number | null;
  singleUnderPage: number | null;
  singleFlipPage: number | null;
}

interface SpreadPages {
  left: number | null;
  right: number | null;
}

function getSpreadForPage(
  page: number,
  total: number,
  twoPage: boolean,
  coverSolo: boolean
): SpreadPages {
  if (total <= 0) return { left: null, right: null };
  const clamped = Math.max(1, Math.min(total, page));
  if (!twoPage) {
    return { left: clamped, right: null };
  }
  if (coverSolo) {
    if (clamped === 1) return { left: null, right: 1 };
    const left = clamped % 2 === 0 ? clamped : clamped - 1;
    const right = left + 1 <= total ? left + 1 : null;
    return { left, right };
  }
  const left = clamped % 2 === 1 ? clamped : clamped - 1;
  const right = left + 1 <= total ? left + 1 : null;
  return { left, right };
}

function getNextTargetPage(
  current: number,
  total: number,
  twoPage: boolean,
  coverSolo: boolean
): number | null {
  if (total <= 1) return null;
  if (!twoPage) {
    return current < total ? current + 1 : null;
  }
  const sp = getSpreadForPage(current, total, true, coverSolo);
  const highest = sp.right ?? sp.left ?? current;
  return highest < total ? highest + 1 : null;
}

function getPrevTargetPage(
  current: number,
  total: number,
  twoPage: boolean,
  coverSolo: boolean
): number | null {
  if (total <= 1) return null;
  if (!twoPage) {
    return current > 1 ? current - 1 : null;
  }
  const sp = getSpreadForPage(current, total, true, coverSolo);
  const lowest = sp.left ?? sp.right ?? current;
  if (lowest <= 1) return null;
  if (coverSolo && lowest === 2) return 1;
  return Math.max(1, lowest - 2);
}

const THEME_STYLES: Record<
  ReadingTheme,
  {
    deskBg: string;
    barBg: string;
    barBorder: string;
    textMain: string;
    textMuted: string;
    paperBg: string;
    paperBorder: string;
    btnBg: string;
    imgFilter: string;
  }
> = {
  light: {
    deskBg: 'bg-[#E9EFE7]',
    barBg: 'bg-white/95',
    barBorder: 'border-[#DCE5D9]',
    textMain: 'text-[#1C2420]',
    textMuted: 'text-[#56655C]',
    paperBg: 'bg-white',
    paperBorder: 'border-[#D4DFD1]',
    btnBg: 'bg-[#EEF3EC] hover:bg-[#E2EAE0]',
    imgFilter: '',
  },
  sepia: {
    deskBg: 'bg-[#E8DEC9]',
    barBg: 'bg-[#F5EEDB]/95',
    barBorder: 'border-[#DCCEA9]',
    textMain: 'text-[#3A2D1A]',
    textMuted: 'text-[#6E5A3C]',
    paperBg: 'bg-[#FBF6E8]',
    paperBorder: 'border-[#DFD1B2]',
    btnBg: 'bg-[#EBE0C6] hover:bg-[#E1D2B1]',
    imgFilter: 'sepia-[.16] contrast-[.98]',
  },
  dark: {
    deskBg: 'bg-[#111513]',
    barBg: 'bg-[#191F1C]/95',
    barBorder: 'border-[#2A332E]',
    textMain: 'text-[#EDF3EE]',
    textMuted: 'text-[#97A89E]',
    paperBg: 'bg-[#1F2522]',
    paperBorder: 'border-[#313B35]',
    btnBg: 'bg-[#252D29] hover:bg-[#313C36]',
    imgFilter: 'brightness-[.92] contrast-[1.04]',
  },
};

const READER_ACCEPT =
  'application/pdf,.pdf,.pptx,.ppt,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.ms-powerpoint';

export const PdfBookReader: React.FC<PdfBookReaderProps> = ({
  initialDoc,
  libraryDocs,
  onSaveDocument,
  onNotify,
}) => {
  const [activeBook, setActiveBook] = useState<ActiveBook | null>(() =>
    initialDoc
      ? {
          id: initialDoc.id,
          name: initialDoc.name,
          blob: initialDoc.blob,
          sizeBytes: initialDoc.sizeBytes,
          kind: isPresentationFilename(initialDoc.name) ? 'ppt' : 'pdf',
        }
      : null
  );
  const [pageCount, setPageCount] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageAspect, setPageAspect] = useState(0.707);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [loadProgress, setLoadProgress] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [legacyNotice, setLegacyNotice] = useState<string | null>(null);
  const [renderedVersion, setRenderedVersion] = useState(0);
  const [exportingPptPdf, setExportingPptPdf] = useState(false);
  const [pptExportProgress, setPptExportProgress] = useState(0);

  // Reading layout & display preferences
  const [layoutMode, setLayoutMode] = useState<LayoutMode>('auto');
  const [coverSolo, setCoverSolo] = useState(false);
  const [theme, setTheme] = useState<ReadingTheme>('light');
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isGestureActive, setIsGestureActive] = useState(false);
  const [zoomHudVisible, setZoomHudVisible] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [forceLandscape, setForceLandscape] = useState(false);
  const [fsExitBarVisible, setFsExitBarVisible] = useState(false);
  const [fsHintVisible, setFsHintVisible] = useState(false);
  const [showSettingsSheet, setShowSettingsSheet] = useState(false);
  const [dragOverFile, setDragOverFile] = useState(false);
  const [swipeDrag, setSwipeDrag] = useState<{ x: number; y: number }>({ x: 0, y: 0 });

  // Exact live stage inner content dimensions (ResizeObserver prevents ANY aspect-ratio distortion or cutoff)
  const [stageSize, setStageSize] = useState({ w: 0, h: 0 });
  const [viewportDims, setViewportDims] = useState(() =>
    typeof window !== 'undefined'
      ? { w: window.innerWidth, h: window.innerHeight }
      : { w: 390, h: 844 }
  );
  const isLandscapeViewport = viewportDims.w > viewportDims.h && viewportDims.w >= 560;
  const isPortraitViewport = viewportDims.h > viewportDims.w;
  const isVirtualRotated = isFullscreen && forceLandscape && isPortraitViewport;

  // 3D Page-flip animation state
  const [flipAnim, setFlipAnim] = useState<FlipAnimationState | null>(null);

  // Refs for persistent PDF proxy / PPTX model & page cache
  const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
  const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
  const pptModelRef = useRef<ParsedPresentation | null>(null);
  const pageCacheRef = useRef<Map<number, string>>(new Map());
  const pageAspectMapRef = useRef<Map<number, number>>(new Map());
  const inFlightRendersRef = useRef<Map<number, Promise<string | null>>>(new Map());
  const flipTimerRef = useRef<number | null>(null);
  const fsExitBarTimerRef = useRef<number | null>(null);
  const fsHintTimerRef = useRef<number | null>(null);
  const zoomHudTimerRef = useRef<number | null>(null);
  const usedNativeFsRef = useRef(false);
  const readerRootRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const bookAnchorRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Live synced refs for zero-latency 60fps wheel/pinch focal zoom & pan math
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const panRef = useRef(pan);
  panRef.current = pan;
  const isVirtualRotatedRef = useRef(isVirtualRotated);
  isVirtualRotatedRef.current = isVirtualRotated;
  const fitBoundsRef = useRef({ baseFitW: 360, baseFitH: 500, availW: 360, availH: 500 });

  // Multi-touch pointer tracking for 2-finger pinch zoom, 1-finger pan, swipe & double-tap
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{
    startDist: number;
    startMidLocal: { x: number; y: number };
    startZoom: number;
    startPan: { x: number; y: number };
  } | null>(null);
  const panStartRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    moved: boolean;
    time: number;
  } | null>(null);
  const justPinchedUntilRef = useRef(0);
  const lastTapRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const swipeStartRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    time: number;
    axis: 'x' | 'y' | null;
  } | null>(null);

  const flashZoomBadge = useCallback(() => {
    if (zoomHudTimerRef.current) window.clearTimeout(zoomHudTimerRef.current);
    setZoomHudVisible(true);
    zoomHudTimerRef.current = window.setTimeout(() => {
      setZoomHudVisible(false);
      zoomHudTimerRef.current = null;
    }, 1300);
  }, []);

  const clampPan = useCallback((px: number, py: number, z: number) => {
    if (z <= 1.005) return { x: 0, y: 0 };
    const { baseFitW: bw, baseFitH: bh, availW: aw, availH: ah } = fitBoundsRef.current;
    const maxX = Math.max(0, (bw * z - aw) / 2);
    const maxY = Math.max(0, (bh * z - ah) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, px)),
      y: Math.max(-maxY, Math.min(maxY, py)),
    };
  }, []);

  const clientToLocal = useCallback((clientX: number, clientY: number) => {
    const anchor = bookAnchorRef.current ?? stageRef.current;
    if (!anchor) return { x: 0, y: 0 };
    const rect = anchor.getBoundingClientRect();
    const rawX = clientX - (rect.left + rect.width / 2);
    const rawY = clientY - (rect.top + rect.height / 2);
    if (isVirtualRotatedRef.current) {
      return { x: rawY, y: -rawX };
    }
    return { x: rawX, y: rawY };
  }, []);

  const resetZoomPan = useCallback(() => {
    zoomRef.current = 1;
    panRef.current = { x: 0, y: 0 };
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const applyFocalZoom = useCallback(
    (targetZoom: number, clientX?: number, clientY?: number, minZoom = 1) => {
      const clampedZ = Math.max(minZoom, Math.min(4, Math.round(targetZoom * 1000) / 1000));
      const oldZ = zoomRef.current;
      const oldPan = panRef.current;

      let nextPan = { x: 0, y: 0 };
      if (clampedZ > 1.005) {
        const ratio = clampedZ / Math.max(0.1, oldZ);
        if (typeof clientX === 'number' && typeof clientY === 'number') {
          const focal = clientToLocal(clientX, clientY);
          const rawX = focal.x - (focal.x - oldPan.x) * ratio;
          const rawY = focal.y - (focal.y - oldPan.y) * ratio;
          nextPan = clampPan(rawX, rawY, clampedZ);
        } else {
          nextPan = clampPan(oldPan.x * ratio, oldPan.y * ratio, clampedZ);
        }
      }

      zoomRef.current = clampedZ;
      panRef.current = nextPan;
      setZoom(clampedZ);
      setPan(nextPan);
      flashZoomBadge();
    },
    [clampPan, clientToLocal, flashZoomBadge]
  );

  const unlockScreenOrientation = useCallback(() => {
    try {
      const ori = window.screen?.orientation as (ScreenOrientation & { unlock?: () => void }) | undefined;
      ori?.unlock?.();
    } catch {
      // Ignore unsupported orientation unlock
    }
  }, []);

  const tryLockLandscapeOrientation = useCallback(() => {
    try {
      const ori = window.screen?.orientation as
        | (ScreenOrientation & { lock?: (mode: string) => Promise<void> })
        | undefined;
      if (ori && typeof ori.lock === 'function') {
        ori.lock('landscape').catch(() => {});
      }
    } catch {
      // Virtual CSS 90deg landscape rotation handles iOS / locked phones automatically
    }
  }, []);

  const exitFullscreen = useCallback(() => {
    if (fsExitBarTimerRef.current) {
      window.clearTimeout(fsExitBarTimerRef.current);
      fsExitBarTimerRef.current = null;
    }
    if (fsHintTimerRef.current) {
      window.clearTimeout(fsHintTimerRef.current);
      fsHintTimerRef.current = null;
    }
    usedNativeFsRef.current = false;
    setFsExitBarVisible(false);
    setFsHintVisible(false);
    setSwipeDrag({ x: 0, y: 0 });
    resetZoomPan();
    setForceLandscape(false);
    setIsFullscreen(false);
    setChromeVisible(true);
    unlockScreenOrientation();
    if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  }, [resetZoomPan, unlockScreenOrientation]);

  const enterFullscreen = useCallback(
    (landscapeTwoPage = false) => {
      setShowSettingsSheet(false);
      resetZoomPan();
      setChromeVisible(false);
      setFsExitBarVisible(false);
      setSwipeDrag({ x: 0, y: 0 });
      setForceLandscape(landscapeTwoPage);
      setIsFullscreen(true);

      if (fsHintTimerRef.current) window.clearTimeout(fsHintTimerRef.current);
      setFsHintVisible(true);
      fsHintTimerRef.current = window.setTimeout(() => {
        setFsHintVisible(false);
        fsHintTimerRef.current = null;
      }, 2600);

      if (!document.fullscreenElement && readerRootRef.current?.requestFullscreen) {
        readerRootRef.current
          .requestFullscreen()
          .then(() => {
            usedNativeFsRef.current = true;
            if (landscapeTwoPage) tryLockLandscapeOrientation();
          })
          .catch(() => {
            // Graceful fallback: CSS fixed fullscreen overlay (+ 90deg virtual rotation if portrait) is active
            usedNativeFsRef.current = false;
          });
      } else if (landscapeTwoPage) {
        tryLockLandscapeOrientation();
      }
    },
    [resetZoomPan, tryLockLandscapeOrientation]
  );

  const toggleFullscreenOrientation = useCallback(() => {
    setSwipeDrag({ x: 0, y: 0 });
    resetZoomPan();
    setForceLandscape((prev) => {
      const next = !prev;
      if (next) {
        tryLockLandscapeOrientation();
      } else {
        unlockScreenOrientation();
      }
      return next;
    });
  }, [resetZoomPan, tryLockLandscapeOrientation, unlockScreenOrientation]);

  const revealFsExitBar = useCallback(() => {
    if (fsExitBarTimerRef.current) window.clearTimeout(fsExitBarTimerRef.current);
    setFsExitBarVisible(true);
    fsExitBarTimerRef.current = window.setTimeout(() => {
      setFsExitBarVisible(false);
      fsExitBarTimerRef.current = null;
    }, 3400);
  }, []);

  // Sync incoming initialDoc when user opens a PDF/PPT from Library or Tool chaining
  useEffect(() => {
    if (!initialDoc) return;
    setActiveBook({
      id: initialDoc.id,
      name: initialDoc.name,
      blob: initialDoc.blob,
      sizeBytes: initialDoc.sizeBytes,
      kind: isPresentationFilename(initialDoc.name) ? 'ppt' : 'pdf',
    });
  }, [initialDoc]);

  useBackHandler(showSettingsSheet, () => setShowSettingsSheet(false), 55);

  useBackHandler(isFullscreen, exitFullscreen, 45);

  useBackHandler(
    Boolean(activeBook) && !initialDoc,
    () => {
      setActiveBook(null);
      setLoadError(null);
      setLegacyNotice(null);
    },
    15
  );

  // Listen to screen rotation & resize
  useEffect(() => {
    const updateOrientation = () => {
      setViewportDims({ w: window.innerWidth, h: window.innerHeight });
    };
    updateOrientation();
    window.addEventListener('resize', updateOrientation);
    window.addEventListener('orientationchange', updateOrientation);
    return () => {
      window.removeEventListener('resize', updateOrientation);
      window.removeEventListener('orientationchange', updateOrientation);
    };
  }, []);

  // Measure live stage inner box (clientWidth/Height stays exact even under 90deg CSS rotation!)
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !activeBook) return;
    const updateSize = () => {
      const cs = window.getComputedStyle(el);
      const padL = parseFloat(cs.paddingLeft) || 0;
      const padR = parseFloat(cs.paddingRight) || 0;
      const padT = parseFloat(cs.paddingTop) || 0;
      const padB = parseFloat(cs.paddingBottom) || 0;
      const innerW = Math.max(0, el.clientWidth - padL - padR);
      const innerH = Math.max(0, el.clientHeight - padT - padB);
      if (innerW > 0 && innerH > 0) {
        setStageSize({ w: innerW, h: innerH });
      }
    };
    updateSize();
    const rafId = window.requestAnimationFrame(updateSize);
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(updateSize);
      ro.observe(el);
      return () => {
        window.cancelAnimationFrame(rafId);
        ro.disconnect();
      };
    }
    window.addEventListener('resize', updateSize);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', updateSize);
    };
  }, [activeBook, chromeVisible, isFullscreen, forceLandscape, isVirtualRotated]);

  // Lock body scroll while fullscreen reading overlay is active
  useEffect(() => {
    if (!isFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isFullscreen]);

  // Sync native Fullscreen API exits (e.g. desktop Esc or Android system gesture)
  useEffect(() => {
    const onFsChange = () => {
      if (document.fullscreenElement) {
        usedNativeFsRef.current = true;
      } else if (usedNativeFsRef.current) {
        exitFullscreen();
      }
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [exitFullscreen]);

  // Respect explicit user layout choices ('single' | 'double' | 'double-vertical') at ALL orientations (including rotated landscape!).
  // Only in 'auto' mode do we adapt automatically: portrait docs show 2 side-by-side in landscape, widescreen/PPT shows 1 (or user can tap 2 dọc/2 ngang anytime).
  const isWidescreenDoc = activeBook?.kind === 'ppt' || pageAspect > 1.18;
  const isVerticalTwoPage = layoutMode === 'double-vertical' && pageCount > 1;
  const isTwoPage =
    pageCount > 1 &&
    (layoutMode === 'double' ||
      layoutMode === 'double-vertical' ||
      (layoutMode === 'auto' &&
        ((forceLandscape && !isWidescreenDoc) || (isLandscapeViewport && !isWidescreenDoc))));

  // Unified page/slide renderer with caching & de-duplication
  const renderPageToCache = useCallback(async (pageNum: number): Promise<string | null> => {
    const cached = pageCacheRef.current.get(pageNum);
    if (cached) return cached;

    const existing = inFlightRendersRef.current.get(pageNum);
    if (existing) return existing;

    // PPT / PPTX Slide branch
    const ppt = pptModelRef.current;
    if (ppt) {
      if (pageNum < 1 || pageNum > ppt.slideCount) return null;
      const task = (async () => {
        try {
          const dpr = Math.min(window.devicePixelRatio || 1, 2);
          const targetWidth = Math.min(1920, Math.max(1280, Math.round(1120 * dpr)));
          const dataUrl = await renderPresentationSlideToDataUrl(ppt, pageNum, targetWidth);
          if (pptModelRef.current === ppt && dataUrl) {
            pageCacheRef.current.set(pageNum, dataUrl);
            if (pageCacheRef.current.size > 40) {
              const firstKey = pageCacheRef.current.keys().next().value;
              if (typeof firstKey === 'number') pageCacheRef.current.delete(firstKey);
            }
            setRenderedVersion((v) => v + 1);
          }
          return dataUrl || null;
        } catch {
          return null;
        } finally {
          inFlightRendersRef.current.delete(pageNum);
        }
      })();
      inFlightRendersRef.current.set(pageNum, task);
      return task;
    }

    // PDF Page branch
    const proxy = pdfDocRef.current;
    if (!proxy || pageNum < 1 || pageNum > proxy.numPages) return null;

    const task = (async () => {
      try {
        const page = await proxy.getPage(pageNum);
        const baseViewport = page.getViewport({ scale: 1 });
        if (baseViewport.width > 0 && baseViewport.height > 0) {
          pageAspectMapRef.current.set(
            pageNum,
            Math.max(0.45, Math.min(2.4, baseViewport.width / baseViewport.height))
          );
        }
        const maxEdge = Math.max(baseViewport.width, baseViewport.height);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const desiredMax = Math.min(2200, Math.max(1280, Math.round(1200 * dpr)));
        const scale = Math.max(1.2, Math.min(2.8, desiredMax / Math.max(1, maxEdge)));
        const viewport = page.getViewport({ scale });

        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        const ctx = canvas.getContext('2d');
        if (!ctx) return null;

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport, canvas }).promise;
        const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
        if (pdfDocRef.current === proxy) {
          pageCacheRef.current.set(pageNum, dataUrl);
          if (pageCacheRef.current.size > 40) {
            const firstKey = pageCacheRef.current.keys().next().value;
            if (typeof firstKey === 'number') pageCacheRef.current.delete(firstKey);
          }
          setRenderedVersion((v) => v + 1);
        }
        return dataUrl;
      } catch {
        return null;
      } finally {
        inFlightRendersRef.current.delete(pageNum);
      }
    })();

    inFlightRendersRef.current.set(pageNum, task);
    return task;
  }, []);

  // Load PDF or PPT/PPTX whenever activeBook changes
  useEffect(() => {
    if (flipTimerRef.current) {
      window.clearTimeout(flipTimerRef.current);
      flipTimerRef.current = null;
    }
    setFlipAnim(null);
    setZoom(1);
    setChromeVisible(true);
    setShowSettingsSheet(false);
    setLegacyNotice(null);
    pageCacheRef.current.clear();
    pageAspectMapRef.current.clear();
    inFlightRendersRef.current.clear();

    if (loadingTaskRef.current) {
      loadingTaskRef.current.destroy().catch(() => {});
      loadingTaskRef.current = null;
    }
    pdfDocRef.current = null;

    if (pptModelRef.current) {
      pptModelRef.current.revokeMedia();
      pptModelRef.current = null;
    }

    if (!activeBook) {
      setPageCount(0);
      setCurrentPage(1);
      setLoadError(null);
      return;
    }

    let cancelled = false;
    setLoadingDoc(true);
    setLoadProgress(12);
    setLoadError(null);

    (async () => {
      try {
        if (activeBook.kind === 'ppt') {
          setLoadProgress(28);
          const parsed = await parsePresentationBlob(activeBook.blob, activeBook.name);
          if (cancelled) {
            parsed.revokeMedia();
            return;
          }
          setLoadProgress(65);
          pptModelRef.current = parsed;
          setPageCount(parsed.slideCount);
          setCurrentPage(1);
          setPageAspect(Math.max(0.5, Math.min(2.2, parsed.aspectRatio)));
          if (parsed.legacyNotice) {
            setLegacyNotice(parsed.legacyNotice);
          }

          await Promise.all([
            renderPageToCache(1),
            parsed.slideCount >= 2 ? renderPageToCache(2) : Promise.resolve(null),
          ]);
          if (!cancelled) setLoadProgress(100);
        } else {
          const buffer = await activeBook.blob.arrayBuffer();
          if (cancelled) return;
          setLoadProgress(32);
          const loadingTask = pdfjsLib.getDocument({ data: buffer });
          loadingTaskRef.current = loadingTask;
          const proxy = await loadingTask.promise;
          if (cancelled) {
            loadingTask.destroy().catch(() => {});
            return;
          }
          setLoadProgress(65);
          pdfDocRef.current = proxy;
          setPageCount(proxy.numPages);
          setCurrentPage(1);

          const p1 = await proxy.getPage(1);
          const vp = p1.getViewport({ scale: 1 });
          if (!cancelled && vp.width > 0 && vp.height > 0) {
            setPageAspect(Math.max(0.5, Math.min(2.2, vp.width / vp.height)));
          }

          await Promise.all([
            renderPageToCache(1),
            proxy.numPages >= 2 ? renderPageToCache(2) : Promise.resolve(null),
          ]);
          if (!cancelled) setLoadProgress(100);
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof Error && activeBook.kind === 'ppt'
              ? err.message
              : activeBook.kind === 'ppt'
              ? 'Không thể mở tệp PowerPoint này. Vui lòng thử tệp .pptx hoặc xuất sang .pdf.'
              : 'Không thể mở tệp PDF này. Vui lòng kiểm tra xem tệp có bị khóa mật khẩu hoặc hỏng không.'
          );
        }
      } finally {
        if (!cancelled) {
          setLoadingDoc(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeBook, renderPageToCache]);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (flipTimerRef.current) window.clearTimeout(flipTimerRef.current);
      if (fsExitBarTimerRef.current) window.clearTimeout(fsExitBarTimerRef.current);
      if (fsHintTimerRef.current) window.clearTimeout(fsHintTimerRef.current);
      if (zoomHudTimerRef.current) window.clearTimeout(zoomHudTimerRef.current);
      if (loadingTaskRef.current) {
        loadingTaskRef.current.destroy().catch(() => {});
        loadingTaskRef.current = null;
      }
      pdfDocRef.current = null;
      if (pptModelRef.current) {
        pptModelRef.current.revokeMedia();
        pptModelRef.current = null;
      }
    };
  }, []);

  // Reset zoom/pan cleanly when switching pages
  useEffect(() => {
    resetZoomPan();
  }, [currentPage, isTwoPage, resetZoomPan]);

  // Non-passive mouse wheel & trackpad zoom anchored strictly at the cursor position
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !activeBook) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.deltaY === 0) return;
      const sensitivity = e.ctrlKey ? 0.01 : 0.0018;
      const factor = Math.exp(-e.deltaY * sensitivity);
      applyFocalZoom(zoomRef.current * factor, e.clientX, e.clientY, 1);
    };

    const preventGesture = (e: Event) => {
      e.preventDefault();
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    el.addEventListener('gesturestart', preventGesture, { passive: false });
    el.addEventListener('gesturechange', preventGesture, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      el.removeEventListener('gesturestart', preventGesture);
      el.removeEventListener('gesturechange', preventGesture);
    };
  }, [activeBook, applyFocalZoom]);

  const currentSpread = useMemo(
    () => getSpreadForPage(currentPage, pageCount, isTwoPage, coverSolo),
    [currentPage, pageCount, isTwoPage, coverSolo]
  );

  // Prefetch visible spread + neighbor pages (±2 spreads)
  useEffect(() => {
    if ((!pdfDocRef.current && !pptModelRef.current) || pageCount === 0) return;
    const targets = new Set<number>();
    if (currentSpread.left) targets.add(currentSpread.left);
    if (currentSpread.right) targets.add(currentSpread.right);

    const anchor = currentSpread.left ?? currentSpread.right ?? currentPage;
    for (let delta = -2; delta <= 4; delta++) {
      const p = anchor + delta;
      if (p >= 1 && p <= pageCount) targets.add(p);
    }

    let cancelled = false;
    (async () => {
      for (const p of targets) {
        if (cancelled) break;
        if (!pageCacheRef.current.has(p)) {
          await renderPageToCache(p);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentSpread, currentPage, pageCount, renderPageToCache]);

  const canGoPrev = useMemo(
    () => getPrevTargetPage(currentPage, pageCount, isTwoPage, coverSolo) !== null,
    [currentPage, pageCount, isTwoPage, coverSolo]
  );

  const canGoNext = useMemo(
    () => getNextTargetPage(currentPage, pageCount, isTwoPage, coverSolo) !== null,
    [currentPage, pageCount, isTwoPage, coverSolo]
  );

  // Execute 3D book page/slide turn
  const turnPage = useCallback(
    async (dir: 'next' | 'prev') => {
      if (flipAnim || pageCount <= 1) return;

      const targetPage =
        dir === 'next'
          ? getNextTargetPage(currentPage, pageCount, isTwoPage, coverSolo)
          : getPrevTargetPage(currentPage, pageCount, isTwoPage, coverSolo);

      if (targetPage === null) return;

      const reduceMotion =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;

      if (reduceMotion) {
        setCurrentPage(targetPage);
        return;
      }

      if (isTwoPage) {
        const curSp = getSpreadForPage(currentPage, pageCount, true, coverSolo);
        const nextSp = getSpreadForPage(targetPage, pageCount, true, coverSolo);
        const needed = [curSp.left, curSp.right, nextSp.left, nextSp.right].filter(
          (n): n is number => typeof n === 'number'
        );
        await Promise.all(needed.map((n) => renderPageToCache(n)));

        const animState: FlipAnimationState =
          dir === 'next'
            ? {
                dir: 'next',
                mode: 'double',
                targetPage,
                underLeftPage: curSp.left,
                underRightPage: nextSp.right,
                frontPage: curSp.right,
                backPage: nextSp.left,
                singleUnderPage: null,
                singleFlipPage: null,
              }
            : {
                dir: 'prev',
                mode: 'double',
                targetPage,
                underLeftPage: nextSp.left,
                underRightPage: curSp.right,
                frontPage: curSp.left,
                backPage: nextSp.right,
                singleUnderPage: null,
                singleFlipPage: null,
              };

        setFlipAnim(animState);
        flipTimerRef.current = window.setTimeout(() => {
          setCurrentPage(targetPage);
          setFlipAnim(null);
          flipTimerRef.current = null;
        }, 460);
      } else {
        await Promise.all([renderPageToCache(currentPage), renderPageToCache(targetPage)]);

        const animState: FlipAnimationState =
          dir === 'next'
            ? {
                dir: 'next',
                mode: 'single',
                targetPage,
                underLeftPage: null,
                underRightPage: null,
                frontPage: null,
                backPage: null,
                singleUnderPage: targetPage,
                singleFlipPage: currentPage,
              }
            : {
                dir: 'prev',
                mode: 'single',
                targetPage,
                underLeftPage: null,
                underRightPage: null,
                frontPage: null,
                backPage: null,
                singleUnderPage: currentPage,
                singleFlipPage: targetPage,
              };

        setFlipAnim(animState);
        flipTimerRef.current = window.setTimeout(() => {
          setCurrentPage(targetPage);
          setFlipAnim(null);
          flipTimerRef.current = null;
        }, 400);
      }
    },
    [flipAnim, pageCount, currentPage, isTwoPage, coverSolo, renderPageToCache]
  );

  // Keyboard navigation when open
  useEffect(() => {
    if (!activeBook) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;

      if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
        e.preventDefault();
        turnPage('next');
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        turnPage('prev');
      } else if (e.key === 'Home') {
        e.preventDefault();
        if (!flipAnim) setCurrentPage(1);
      } else if (e.key === 'End') {
        e.preventDefault();
        if (!flipAnim && pageCount > 0) setCurrentPage(pageCount);
      } else if (e.key === 'Escape') {
        if (isFullscreen) {
          e.preventDefault();
          exitFullscreen();
        } else {
          setChromeVisible(true);
          setShowSettingsSheet(false);
        }
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        if (isFullscreen) exitFullscreen();
        else enterFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeBook, turnPage, flipAnim, pageCount, isFullscreen, enterFullscreen, exitFullscreen]);

  const handleOpenFile = (file: File | undefined | null) => {
    if (!file) return;
    const lower = file.name.toLowerCase();
    const isPdf = lower.endsWith('.pdf') || file.type === 'application/pdf';
    const isPpt = isPresentationFilename(file.name);

    if (!isPdf && !isPpt) {
      onNotify('Vui lòng chọn tệp PDF (.pdf) hoặc PowerPoint (.pptx, .ppt).');
      return;
    }

    setActiveBook({
      id: `local_${Date.now()}`,
      name: file.name,
      blob: file,
      sizeBytes: file.size,
      kind: isPpt ? 'ppt' : 'pdf',
    });
  };

  const handleExportPptToPdf = async () => {
    const ppt = pptModelRef.current;
    if (!ppt || !activeBook || exportingPptPdf) return;
    setExportingPptPdf(true);
    setPptExportProgress(8);
    try {
      const slideUrls: string[] = [];
      for (let i = 1; i <= ppt.slideCount; i++) {
        const url = await renderPresentationSlideToDataUrl(ppt, i, 1440);
        if (url) slideUrls.push(url);
        setPptExportProgress(Math.min(68, Math.round(10 + (i / Math.max(1, ppt.slideCount)) * 58)));
      }
      if (slideUrls.length === 0) {
        onNotify('Không có slide nào để chuyển sang PDF.');
        return;
      }
      const pdfName = `${activeBook.name.replace(/\.(pptx|ppt)$/i, '')}.pdf`;
      const pdfBlob = await imagesToPdf(
        slideUrls,
        {
          pageSize: 'fit',
          orientation: 'landscape',
          margin: 'none',
          quality: 0.9,
          title: pdfName.replace(/\.pdf$/i, ''),
        },
        (p) => setPptExportProgress(Math.min(98, Math.round(68 + (p / 100) * 30)))
      );
      setPptExportProgress(100);
      if (onSaveDocument) {
        await onSaveDocument({
          id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: pdfName,
          category: 'Tài liệu',
          pageCount: slideUrls.length,
          sizeBytes: pdfBlob.size,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          thumbnailDataUrl: slideUrls[0],
          blob: pdfBlob,
        });
      }
      downloadBlob(pdfBlob, pdfName);
      onNotify(`Đã lưu ${pdfName} (${slideUrls.length} slide)`);
    } catch {
      onNotify('Không thể xuất slide sang PDF lúc này.');
    } finally {
      setExportingPptPdf(false);
      setPptExportProgress(0);
    }
  };

  const handleToggleFullscreen = () => {
    if (isFullscreen) {
      exitFullscreen();
    } else {
      enterFullscreen();
    }
  };

  // Unified multi-touch gesture handler:
  // - 2 fingers: smooth focal-point pinch zoom + pan anchored at finger midpoint
  // - 1 finger (when zoomed > 1x): smooth pan clamped to document edges
  // - 1 finger (when 100%): left/right swipe page turn + swipe-down to exit fullscreen
  // - Double tap: quick 2.2x focal zoom / reset to 100%
  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    if (flipAnim) return;

    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore pointer capture errors on synthetic events
    }

    if (activePointersRef.current.size === 2) {
      // Transition cleanly into 2-finger focal pinch-zoom
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      swipeStartRef.current = null;
      panStartRef.current = null;
      setSwipeDrag({ x: 0, y: 0 });
      setIsGestureActive(true);
      pinchStateRef.current = {
        startDist: Math.max(12, dist),
        startMidLocal: clientToLocal(midX, midY),
        startZoom: zoomRef.current,
        startPan: { ...panRef.current },
      };
      return;
    }

    if (activePointersRef.current.size === 1) {
      if (zoomRef.current > 1.02) {
        swipeStartRef.current = null;
        setIsGestureActive(true);
        panStartRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startPanX: panRef.current.x,
          startPanY: panRef.current.y,
          moved: false,
          time: Date.now(),
        };
      } else {
        panStartRef.current = null;
        swipeStartRef.current = {
          pointerId: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          time: Date.now(),
          axis: null,
        };
      }
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // 1. Two-finger focal pinch zoom + simultaneous 2-finger pan
    if (activePointersRef.current.size >= 2 && pinchStateRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const midX = (pts[0].x + pts[1].x) / 2;
      const midY = (pts[0].y + pts[1].y) / 2;
      const curMidLocal = clientToLocal(midX, midY);

      const { startDist, startMidLocal, startZoom, startPan } = pinchStateRef.current;
      const nextZ = Math.max(1, Math.min(4, startZoom * (dist / startDist)));
      const ratio = nextZ / Math.max(0.1, startZoom);

      const rawPanX = curMidLocal.x - (startMidLocal.x - startPan.x) * ratio;
      const rawPanY = curMidLocal.y - (startMidLocal.y - startPan.y) * ratio;
      const nextPan = clampPan(rawPanX, rawPanY, nextZ);

      zoomRef.current = nextZ;
      panRef.current = nextPan;
      setZoom(nextZ);
      setPan(nextPan);
      flashZoomBadge();
      return;
    }

    // 2. Single-finger / mouse-drag pan while zoomed in (> 100%)
    const panStart = panStartRef.current;
    if (panStart && panStart.pointerId === e.pointerId && zoomRef.current > 1.02) {
      const rawDx = e.clientX - panStart.startX;
      const rawDy = e.clientY - panStart.startY;
      if (Math.hypot(rawDx, rawDy) > 6) panStart.moved = true;
      const dx = isVirtualRotated ? rawDy : rawDx;
      const dy = isVirtualRotated ? -rawDx : rawDy;
      const nextPan = clampPan(panStart.startPanX + dx, panStart.startPanY + dy, zoomRef.current);
      panRef.current = nextPan;
      setPan(nextPan);
      return;
    }

    // 3. Single-finger swipe page turn / swipe-down exit at 100%
    const start = swipeStartRef.current;
    if (!start || start.pointerId !== e.pointerId || zoomRef.current > 1.02) return;

    const rawDx = e.clientX - start.x;
    const rawDy = e.clientY - start.y;
    const dx = isVirtualRotated ? rawDy : rawDx;
    const dy = isVirtualRotated ? -rawDx : rawDy;

    if (!start.axis) {
      if (Math.hypot(dx, dy) < 10) return;
      if (Math.abs(dx) >= Math.abs(dy) * 1.15) {
        start.axis = 'x';
        setIsGestureActive(true);
      } else if (isFullscreen && dy > 0 && Math.abs(dy) >= Math.abs(dx) * 1.25) {
        start.axis = 'y';
        setIsGestureActive(true);
      } else {
        return;
      }
    }

    if (start.axis === 'x') {
      const blockedEdge = (dx < 0 && !canGoNext) || (dx > 0 && !canGoPrev);
      const damp = blockedEdge ? 0.16 : 0.45;
      const clampedX = Math.max(-110, Math.min(110, dx * damp));
      setSwipeDrag({ x: clampedX, y: 0 });
    } else if (start.axis === 'y' && isFullscreen) {
      const clampedY = Math.max(0, Math.min(130, dy * 0.5));
      setSwipeDrag({ x: 0, y: clampedY });
    }
  };

  const handleStagePointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) pinchStateRef.current = null;
    if (activePointersRef.current.size === 0) {
      swipeStartRef.current = null;
      panStartRef.current = null;
      setSwipeDrag({ x: 0, y: 0 });
      setIsGestureActive(false);
    }
  };

  const handleStageTap = (e: React.PointerEvent<HTMLDivElement>, clientX: number, clientY: number) => {
    if (Date.now() < justPinchedUntilRef.current) return;

    if (showSettingsSheet) {
      setShowSettingsSheet(false);
      return;
    }

    // Double-tap / double-click -> smooth focal zoom to 2.2x or reset to 100%
    const now = Date.now();
    const prevTap = lastTapRef.current;
    if (prevTap && now - prevTap.time < 280 && Math.hypot(clientX - prevTap.x, clientY - prevTap.y) < 30) {
      lastTapRef.current = null;
      if (fsExitBarVisible) setFsExitBarVisible(false);
      if (zoomRef.current > 1.05) {
        resetZoomPan();
        flashZoomBadge();
      } else {
        applyFocalZoom(2.2, clientX, clientY, 1);
      }
      return;
    }
    lastTapRef.current = { x: clientX, y: clientY, time: now };

    const rect = e.currentTarget.getBoundingClientRect();
    const relX = isVirtualRotated
      ? (clientY - rect.top) / Math.max(1, rect.height)
      : (clientX - rect.left) / Math.max(1, rect.width);

    if (isFullscreen) {
      if (zoomRef.current <= 1.02 && relX < 0.18) {
        turnPage('prev');
      } else if (zoomRef.current <= 1.02 && relX > 0.82) {
        turnPage('next');
      } else if (fsExitBarVisible) {
        if (fsExitBarTimerRef.current) {
          window.clearTimeout(fsExitBarTimerRef.current);
          fsExitBarTimerRef.current = null;
        }
        setFsExitBarVisible(false);
      } else {
        revealFsExitBar();
      }
      return;
    }

    if (zoomRef.current <= 1.02 && relX < 0.22) {
      turnPage('prev');
    } else if (zoomRef.current <= 1.02 && relX > 0.78) {
      turnPage('next');
    } else {
      setChromeVisible((v) => !v);
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId);

    // Finishing a 2-finger pinch
    if (pinchStateRef.current) {
      if (activePointersRef.current.size < 2) {
        pinchStateRef.current = null;
        justPinchedUntilRef.current = Date.now() + 260;
        if (zoomRef.current <= 1.02) {
          resetZoomPan();
        }
        // Smoothly hand off remaining finger to pan if still zoomed in
        if (activePointersRef.current.size === 1 && zoomRef.current > 1.02) {
          const [remId, remPt] = Array.from(activePointersRef.current.entries())[0];
          panStartRef.current = {
            pointerId: remId,
            startX: remPt.x,
            startY: remPt.y,
            startPanX: panRef.current.x,
            startPanY: panRef.current.y,
            moved: true,
            time: Date.now(),
          };
          return;
        }
        setIsGestureActive(false);
      }
      return;
    }

    // Finishing a 1-finger pan while zoomed in
    const panStart = panStartRef.current;
    if (panStart && panStart.pointerId === e.pointerId) {
      panStartRef.current = null;
      setIsGestureActive(false);
      const elapsed = Date.now() - panStart.time;
      if (!panStart.moved && elapsed < 350) {
        handleStageTap(e, e.clientX, e.clientY);
      }
      return;
    }

    // Finishing a 1-finger swipe / tap at 100%
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    setSwipeDrag({ x: 0, y: 0 });
    setIsGestureActive(false);
    if (!start || start.pointerId !== e.pointerId) return;

    const rawDx = e.clientX - start.x;
    const rawDy = e.clientY - start.y;
    const dx = isVirtualRotated ? rawDy : rawDx;
    const dy = isVirtualRotated ? -rawDx : rawDy;
    const elapsed = Date.now() - start.time;

    // 1. Horizontal swipe left/right -> next/prev page
    const isHorizontalSwipe =
      zoomRef.current <= 1.02 &&
      Math.abs(dx) > Math.abs(dy) * 1.15 &&
      (Math.abs(dx) > 36 || (Math.abs(dx) > 22 && elapsed < 240)) &&
      elapsed < 800;

    if (isHorizontalSwipe) {
      if (dx < 0) turnPage('next');
      else turnPage('prev');
      return;
    }

    // 2. Vertical swipe down in fullscreen -> cleanly exit back to normal reader
    if (
      isFullscreen &&
      zoomRef.current <= 1.02 &&
      dy > 82 &&
      Math.abs(dy) > Math.abs(dx) * 1.4 &&
      elapsed < 800
    ) {
      exitFullscreen();
      return;
    }

    // 3. Clean tap
    if (Math.hypot(dx, dy) < 12 && elapsed < 350) {
      handleStageTap(e, e.clientX, e.clientY);
    }
  };

  const getPageUrl = (pageNum: number | null): string | null => {
    void renderedVersion;
    if (pageNum === null) return null;
    return pageCacheRef.current.get(pageNum) ?? null;
  };

  const themeStyle = THEME_STYLES[theme];
  const unitLabel = activeBook?.kind === 'ppt' ? 'Slide' : 'Trang';

  const pageDisplayLabel = useMemo(() => {
    if (pageCount === 0) return '0 / 0';
    if (isTwoPage) {
      if (currentSpread.left && currentSpread.right) {
        return `${unitLabel} ${currentSpread.left}–${currentSpread.right} / ${pageCount}`;
      }
      const solo = currentSpread.left ?? currentSpread.right ?? currentPage;
      return `${unitLabel} ${solo} / ${pageCount}`;
    }
    return `${unitLabel} ${currentPage} / ${pageCount}`;
  }, [pageCount, isTwoPage, currentSpread, currentPage, unitLabel]);

  const readingProgressPct = useMemo(() => {
    if (pageCount <= 1) return pageCount === 1 ? 100 : 0;
    const activeMax = isTwoPage
      ? currentSpread.right ?? currentSpread.left ?? currentPage
      : currentPage;
    return Math.round((activeMax / pageCount) * 100);
  }, [pageCount, isTwoPage, currentSpread, currentPage]);

  const renderPaperPage = (
    pageNum: number | null,
    side: 'single' | 'left' | 'right',
    isFlippingFace = false
  ) => {
    const url = getPageUrl(pageNum);
    const radiusClass = isFullscreen
      ? 'rounded-[2px]'
      : side === 'left'
      ? 'rounded-l-xl rounded-r-[2px]'
      : side === 'right'
      ? 'rounded-r-xl rounded-l-[2px]'
      : 'rounded-xl';
    const borderClass = isFullscreen ? 'border-0' : `border ${themeStyle.paperBorder}`;

    if (pageNum === null) {
      return (
        <div
          className={`w-full h-full ${themeStyle.paperBg} ${radiusClass} ${borderClass} flex flex-col items-center justify-center relative overflow-hidden`}
        >
          <BookOpen className={`w-7 h-7 opacity-15 ${themeStyle.textMuted}`} />
          {side === 'left' && (
            <div className="pointer-events-none absolute inset-y-0 right-0 w-9 book-gutter-left" />
          )}
          {side === 'right' && (
            <div className="pointer-events-none absolute inset-y-0 left-0 w-9 book-gutter-right" />
          )}
        </div>
      );
    }

    return (
      <div
        className={`w-full h-full ${themeStyle.paperBg} ${radiusClass} ${borderClass} relative overflow-hidden flex items-center justify-center select-none`}
      >
        {url ? (
          <img
            src={url}
            alt={`${unitLabel} ${pageNum}`}
            draggable={false}
            className={`w-full h-full object-contain pointer-events-none select-none ${
              activeBook?.kind === 'ppt' && theme === 'dark' ? '' : themeStyle.imgFilter
            }`}
          />
        ) : (
          <div className={`flex flex-col items-center gap-2 ${themeStyle.textMuted}`}>
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-[11px] font-mono tabular-nums">
              {unitLabel} {pageNum}
            </span>
          </div>
        )}

        {side === 'left' && (
          <div className="pointer-events-none absolute inset-y-0 right-0 w-8 book-gutter-left" />
        )}
        {side === 'right' && (
          <div className="pointer-events-none absolute inset-y-0 left-0 w-8 book-gutter-right" />
        )}

        {!isFlippingFace && !isFullscreen && (
          <span
            className={`pointer-events-none absolute bottom-1.5 ${
              side === 'left' ? 'left-2.5' : 'right-2.5'
            } text-[10px] font-mono tabular-nums opacity-45 ${themeStyle.textMain}`}
          >
            {pageNum}
          </span>
        )}
      </div>
    );
  };

  // EMPTY STATE — Clean Bookshelf & File Opener (PDF + PowerPoint)
  if (!activeBook) {
    return (
      <div className="space-y-4">
        <input
          ref={fileInputRef}
          type="file"
          accept={READER_ACCEPT}
          className="hidden"
          onChange={(e) => {
            handleOpenFile(e.target.files?.[0]);
            e.target.value = '';
          }}
        />

        <section
          onDragOver={(e) => {
            e.preventDefault();
            setDragOverFile(true);
          }}
          onDragLeave={() => setDragOverFile(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOverFile(false);
            handleOpenFile(e.dataTransfer.files?.[0]);
          }}
          className={`rounded-3xl border-2 border-dashed transition-colors p-5 sm:p-8 text-center space-y-4 ${
            dragOverFile ? 'border-[#2F855A] bg-[#E6F4EC]' : 'border-[#C9D8C5] bg-white'
          }`}
        >
          <div className="mx-auto w-14 h-14 rounded-2xl bg-[#E6F4EC] text-[#246A47] flex items-center justify-center">
            <BookOpenText className="w-7 h-7" />
          </div>

          <div className="max-w-xl mx-auto space-y-1.5">
            <h1 className="font-display text-xl sm:text-2xl font-extrabold tracking-tight text-[#1C2420]">
              Đọc PDF &amp; PowerPoint (PPT / PPTX)
            </h1>
            <p className="text-xs sm:text-sm text-[#56655C] leading-relaxed">
              Hiển thị chuẩn tỉ lệ gốc không cắt xén: tự động <strong className="text-[#1C2420]">1 trang</strong> khi cầm dọc,{' '}
              <strong className="text-[#1C2420]">2 trang mở sách</strong> khi xoay ngang (PDF) và trình chiếu slide{' '}
              <strong className="text-[#1C2420]">16:9 / 4:3</strong> sắc nét cho PowerPoint.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[46px] px-5 rounded-2xl bg-[#2F855A] hover:bg-[#246A47] active:scale-[0.98] text-white text-sm font-bold inline-flex items-center gap-2 shadow-xs transition-all"
            >
              <Upload className="w-4 h-4 shrink-0" />
              <span>Mở tệp PDF hoặc PPT</span>
            </button>
          </div>

          <div className="pt-1 flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-[11px] sm:text-xs text-[#56655C]">
            <span className="inline-flex items-center gap-1.5">
              <FileText className="w-3.5 h-3.5 text-[#2F855A]" />
              Hỗ trợ .PDF
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Presentation className="w-3.5 h-3.5 text-[#D97706]" />
              Hỗ trợ .PPTX &amp; .PPT
            </span>
            <span className="inline-flex items-center gap-1.5">
              <BookOpen className="w-3.5 h-3.5 text-[#2F855A]" />
              Vuốt / chạm mép để lật trang
            </span>
          </div>
        </section>

        {/* Bookshelf from Library — Object-Contain preserves exact cover ratio */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base sm:text-lg font-extrabold text-[#1C2420]">
              Kệ sách từ Thư viện
            </h2>
            <span className="text-xs font-mono tabular-nums text-[#56655C]">
              {libraryDocs.length} tài liệu
            </span>
          </div>

          {libraryDocs.length === 0 ? (
            <div className="rounded-2xl bg-white border border-[#E2EAE0] p-5 text-center text-xs sm:text-sm text-[#56655C]">
              Thư viện chưa có tài liệu nào. Bấm <strong>Mở tệp PDF hoặc PPT</strong> ở trên để đọc ngay.
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3">
              {libraryDocs.map((doc) => (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() =>
                    setActiveBook({
                      id: doc.id,
                      name: doc.name,
                      blob: doc.blob,
                      sizeBytes: doc.sizeBytes,
                      kind: isPresentationFilename(doc.name) ? 'ppt' : 'pdf',
                    })
                  }
                  className="group text-left bg-white border border-[#E2EAE0] hover:border-[#2F855A] rounded-2xl p-2.5 flex flex-col gap-2 transition-all hover:shadow-sm active:scale-[0.99]"
                >
                  <div className="relative aspect-[3/4] w-full rounded-xl overflow-hidden bg-white border border-[#E6ECE4] p-1 flex items-center justify-center">
                    {doc.thumbnailDataUrl ? (
                      <img
                        src={doc.thumbnailDataUrl}
                        alt={doc.name}
                        className="w-full h-full object-contain group-hover:scale-[1.02] transition-transform duration-200"
                      />
                    ) : (
                      <FileText className="w-8 h-8 text-[#2F855A]" />
                    )}
                    <div className="pointer-events-none absolute inset-y-0 left-0 w-2 bg-gradient-to-r from-black/10 to-transparent" />
                  </div>
                  <div className="space-y-0.5 min-w-0">
                    <div className="text-xs sm:text-sm font-bold text-[#1C2420] group-hover:text-[#2F855A] line-clamp-2 leading-snug">
                      {doc.name}
                    </div>
                    <div className="text-[11px] text-[#56655C] font-mono tabular-nums truncate">
                      {doc.pageCount} trang · {formatBytes(doc.sizeBytes)}
                    </div>
                    <div className="text-[10px] text-[#7E8D83] truncate">
                      {formatDateVi(doc.updatedAt)}
                    </div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>
    );
  }

  // ACTIVE PROPORTION-LOCKED PDF & PPT READER
  void renderedVersion;
  const activePageAspect = isTwoPage
    ? pageAspect
    : pageAspectMapRef.current.get(currentPage) ?? pageAspect;
  const effectiveAspect = isVerticalTwoPage
    ? activePageAspect * 0.5
    : isTwoPage
    ? activePageAspect * 2
    : activePageAspect;

  const fallbackW = isVirtualRotated
    ? Math.max(180, viewportDims.h - 16)
    : Math.max(180, viewportDims.w - (isFullscreen ? 12 : 48));
  const fallbackH = isVirtualRotated
    ? Math.max(150, viewportDims.w - 12)
    : Math.max(150, viewportDims.h - (isFullscreen ? 12 : 220));

  const availW = Math.max(160, stageSize.w || fallbackW);
  const availH = Math.max(140, stageSize.h || fallbackH);
  const baseFitW = Math.max(1, Math.floor(Math.min(availW, availH * effectiveAspect)));
  const baseFitH = Math.max(1, Math.floor(baseFitW / effectiveAspect));
  fitBoundsRef.current = { baseFitW, baseFitH, availW, availH };

  const normalPadX = isLandscapeViewport && stageSize.h < 480 ? 16 : 24;
  const normalPadY = isLandscapeViewport && stageSize.h < 480 ? 12 : 20;
  const dragScale = isFullscreen && swipeDrag.y > 0 ? Math.max(0.88, 1 - swipeDrag.y / 900) : 1;
  const totalTx = pan.x + swipeDrag.x;
  const totalTy = pan.y + swipeDrag.y;
  const totalScale = zoom * dragScale;
  const hasBookTransform =
    Math.abs(totalTx) > 0.1 || Math.abs(totalTy) > 0.1 || Math.abs(totalScale - 1) > 0.001;

  return (
    <div
      ref={readerRootRef}
      className={`flex flex-col overflow-hidden transition-colors duration-200 ${
        isFullscreen
          ? `fixed inset-0 z-[120] h-dvh w-screen rounded-none border-0 ${
              theme === 'dark' || activeBook.kind === 'ppt' ? 'bg-[#0B0E0D]' : themeStyle.deskBg
            }`
          : `relative rounded-2xl sm:rounded-3xl border border-[#DCE5D9] h-[calc(100dvh-124px)] md:h-[calc(100dvh-110px)] min-h-[260px] ${themeStyle.deskBg}`
      }`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept={READER_ACCEPT}
        className="hidden"
        onChange={(e) => {
          handleOpenFile(e.target.files?.[0]);
          e.target.value = '';
        }}
      />

      {/* Single-Row Compact Top Reader Bar — Completely hidden in Pure Content Fullscreen */}
      {!isFullscreen && (
        <header
          className={`z-30 shrink-0 border-b ${themeStyle.barBg} ${themeStyle.barBorder} backdrop-blur-md transition-all duration-200 ${
            chromeVisible
              ? 'opacity-100 translate-y-0'
              : 'opacity-0 -translate-y-full pointer-events-none absolute inset-x-0 top-0'
          }`}
        >
        <div className="h-12 px-2.5 sm:px-4 flex items-center justify-between gap-2">
          {/* Left: Back + Title + Format Badge */}
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <button
              type="button"
              onClick={() => setActiveBook(null)}
              aria-label="Quay lại kệ sách"
              className={`min-h-[36px] min-w-[36px] sm:px-2.5 rounded-xl ${themeStyle.btnBg} ${themeStyle.textMain} text-xs font-bold inline-flex items-center justify-center gap-1.5 shrink-0 whitespace-nowrap`}
            >
              <ArrowLeft className="w-4 h-4 text-[#2F855A]" />
              <span className="hidden sm:inline">Kệ sách</span>
            </button>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold shrink-0 ${
                    activeBook.kind === 'ppt'
                      ? 'bg-[#FEF3C7] text-[#B45309]'
                      : 'bg-[#E6F4EC] text-[#246A47]'
                  }`}
                >
                  {activeBook.kind === 'ppt' ? 'PPT' : 'PDF'}
                </span>
                <h2 className={`text-xs sm:text-sm font-extrabold truncate ${themeStyle.textMain}`}>
                  {activeBook.name}
                </h2>
              </div>
              <div className={`text-[10px] sm:text-[11px] font-mono tabular-nums ${themeStyle.textMuted} truncate`}>
                {pageDisplayLabel}
              </div>
            </div>
          </div>

          {/* Right: Desktop Full Controls + Mobile Single Settings Popover */}
          <div className="flex items-center gap-1.5 shrink-0">
            {/* Desktop Inline Controls */}
            <div className="hidden lg:flex items-center gap-1.5">
              <div className={`inline-flex items-center rounded-xl p-0.5 border ${themeStyle.barBorder} ${themeStyle.deskBg}`}>
                {(
                  [
                    { id: 'auto', label: 'Tự động' },
                    { id: 'single', label: '1 tờ' },
                    { id: 'double', label: '2 ngang' },
                    { id: 'double-vertical', label: '2 dọc' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setLayoutMode(m.id)}
                    className={`min-h-[32px] px-2.5 rounded-lg text-[11px] font-bold transition-colors whitespace-nowrap ${
                      layoutMode === m.id
                        ? 'bg-[#2F855A] text-white'
                        : `${themeStyle.textMuted} hover:${themeStyle.textMain}`
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              {isTwoPage && pageCount > 2 && (
                <button
                  type="button"
                  onClick={() => setCoverSolo((v) => !v)}
                  className={`min-h-[34px] px-2.5 rounded-xl text-[11px] font-bold border transition-colors whitespace-nowrap ${
                    coverSolo
                      ? 'bg-[#E6F4EC] border-[#2F855A] text-[#246A47]'
                      : `${themeStyle.btnBg} ${themeStyle.barBorder} ${themeStyle.textMuted}`
                  }`}
                >
                  Bìa riêng
                </button>
              )}

              <div className={`inline-flex items-center rounded-xl p-0.5 border ${themeStyle.barBorder} ${themeStyle.deskBg}`}>
                <button
                  type="button"
                  onClick={() => setTheme('light')}
                  title="Giấy sáng"
                  className={`min-h-[32px] min-w-[32px] rounded-lg flex items-center justify-center ${
                    theme === 'light' ? 'bg-white text-[#1C2420] shadow-xs' : themeStyle.textMuted
                  }`}
                >
                  <Sun className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('sepia')}
                  title="Giấy sách"
                  className={`min-h-[32px] min-w-[32px] rounded-lg flex items-center justify-center ${
                    theme === 'sepia' ? 'bg-[#F8ECCE] text-[#5C431C] shadow-xs' : themeStyle.textMuted
                  }`}
                >
                  <Sunrise className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setTheme('dark')}
                  title="Ban đêm"
                  className={`min-h-[32px] min-w-[32px] rounded-lg flex items-center justify-center ${
                    theme === 'dark' ? 'bg-[#2C3A33] text-white shadow-xs' : themeStyle.textMuted
                  }`}
                >
                  <Moon className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  disabled={zoom <= 0.75}
                  onClick={() => applyFocalZoom(zoom - 0.25, undefined, undefined, 0.75)}
                  aria-label="Thu nhỏ"
                  className={`min-h-[34px] min-w-[34px] rounded-xl ${themeStyle.btnBg} ${themeStyle.textMain} disabled:opacity-35 flex items-center justify-center`}
                >
                  <ZoomOut className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={resetZoomPan}
                  className={`min-h-[34px] px-2 rounded-xl text-[11px] font-mono tabular-nums font-bold ${themeStyle.btnBg} ${themeStyle.textMain}`}
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  disabled={zoom >= 4}
                  onClick={() => applyFocalZoom(zoom + 0.25, undefined, undefined, 0.75)}
                  aria-label="Phóng to"
                  className={`min-h-[34px] min-w-[34px] rounded-xl ${themeStyle.btnBg} ${themeStyle.textMain} disabled:opacity-35 flex items-center justify-center`}
                >
                  <ZoomIn className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* PPT -> Save PDF quick action */}
            {activeBook.kind === 'ppt' && pageCount > 0 && (
              <button
                type="button"
                disabled={exportingPptPdf}
                onClick={handleExportPptToPdf}
                className="min-h-[36px] px-2.5 sm:px-3 rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-white text-[11px] sm:text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
              >
                {exportingPptPdf ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span className="hidden sm:inline">Lưu PDF</span>
              </button>
            )}

            {/* Mobile/Tablet Display Settings Trigger */}
            <button
              type="button"
              onClick={() => setShowSettingsSheet((v) => !v)}
              aria-label="Tùy chỉnh hiển thị đọc"
              className={`lg:hidden min-h-[36px] min-w-[36px] sm:px-2.5 rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap ${
                showSettingsSheet
                  ? 'bg-[#2F855A] text-white'
                  : `${themeStyle.btnBg} ${themeStyle.textMain}`
              }`}
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span className="hidden sm:inline">Hiển thị</span>
            </button>

            {/* Rotate to Landscape 2-Page Fullscreen (Works even when phone Auto-Rotate is locked!) */}
            <button
              type="button"
              onClick={() => enterFullscreen(true)}
              aria-label="Xoay ngang xem 2 trang"
              title="Xoay ngang xem 2 trang cùng lúc"
              className={`min-h-[36px] px-2 sm:px-2.5 rounded-xl ${themeStyle.btnBg} ${themeStyle.textMain} text-[11px] font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap`}
            >
              <RotateCw className="w-3.5 h-3.5 text-[#2F855A]" />
              <span>Ngang</span>
            </button>

            {/* Fullscreen Toggle */}
            <button
              type="button"
              onClick={handleToggleFullscreen}
              aria-label={isFullscreen ? 'Thoát toàn màn hình' : 'Toàn màn hình'}
              title="Toàn màn hình"
              className={`min-h-[36px] min-w-[36px] rounded-xl ${themeStyle.btnBg} ${themeStyle.textMain} flex items-center justify-center`}
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Legacy .PPT Notice Banner (compact) */}
        {legacyNotice && (
          <div className="px-3 py-1.5 bg-[#FEF9E7] border-t border-[#F3DFB2] text-[#7A5615] text-[11px] font-medium flex items-center justify-between gap-2">
            <span className="line-clamp-1">{legacyNotice}</span>
            <button
              type="button"
              onClick={() => setLegacyNotice(null)}
              className="shrink-0 p-1 rounded hover:bg-black/5"
              aria-label="Đóng thông báo"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        </header>
      )}

      {/* Mobile/Tablet Compact Display Settings Popover */}
      {!isFullscreen && showSettingsSheet && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`lg:hidden absolute top-14 right-2.5 left-2.5 sm:left-auto sm:w-80 z-40 rounded-2xl border ${themeStyle.barBorder} ${themeStyle.barBg} p-4 shadow-2xl backdrop-blur-md space-y-3.5 animate-sheet-up`}
        >
          <div className="flex items-center justify-between">
            <span className={`text-xs font-extrabold ${themeStyle.textMain}`}>Tùy chỉnh hiển thị</span>
            <button
              type="button"
              onClick={() => setShowSettingsSheet(false)}
              className={`w-7 h-7 rounded-lg ${themeStyle.btnBg} ${themeStyle.textMain} flex items-center justify-center`}
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-1.5">
            <span className={`text-[11px] font-semibold ${themeStyle.textMuted}`}>
              Bố cục trang (PDF & PPT)
            </span>
            <div className="grid grid-cols-4 gap-1">
              {(
                [
                  { id: 'auto', label: 'Tự động' },
                  { id: 'single', label: '1 tờ' },
                  { id: 'double', label: '2 ngang' },
                  { id: 'double-vertical', label: '2 dọc' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setLayoutMode(m.id)}
                  className={`min-h-[38px] px-1 rounded-xl text-[11px] font-bold ${
                    layoutMode === m.id
                      ? 'bg-[#2F855A] text-white'
                      : `${themeStyle.btnBg} ${themeStyle.textMain}`
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => enterFullscreen(true)}
              className="w-full min-h-[40px] px-3 rounded-xl bg-[#E6F4EC] border border-[#2F855A]/35 text-[#1F5C3D] text-xs font-extrabold flex items-center justify-center gap-2 active:scale-[0.99] transition-all"
            >
              <RotateCw className="w-3.5 h-3.5" />
              <span>Xoay ngang toàn màn hình (tùy chọn 1 / 2 tờ)</span>
            </button>
          </div>

          {isTwoPage && pageCount > 2 && (
            <button
              type="button"
              onClick={() => setCoverSolo((v) => !v)}
              className={`w-full min-h-[38px] px-3 rounded-xl text-xs font-bold flex items-center justify-between border ${
                coverSolo
                  ? 'bg-[#E6F4EC] border-[#2F855A] text-[#246A47]'
                  : `${themeStyle.btnBg} ${themeStyle.barBorder} ${themeStyle.textMain}`
              }`}
            >
              <span>Tách trang 1 làm bìa riêng</span>
              <span>{coverSolo ? 'Bật' : 'Tắt'}</span>
            </button>
          )}

          <div className="space-y-1.5">
            <span className={`text-[11px] font-semibold ${themeStyle.textMuted}`}>Màu nền đọc</span>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: 'light', label: 'Sáng', icon: Sun },
                  { id: 'sepia', label: 'Giấy sách', icon: Sunrise },
                  { id: 'dark', label: 'Ban đêm', icon: Moon },
                ] as const
              ).map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setTheme(t.id)}
                    className={`min-h-[38px] rounded-xl text-xs font-bold inline-flex items-center justify-center gap-1 ${
                      theme === t.id
                        ? 'bg-[#2F855A] text-white'
                        : `${themeStyle.btnBg} ${themeStyle.textMain}`
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <span className={`text-[11px] font-semibold ${themeStyle.textMuted}`}>Phóng to / Thu nhỏ</span>
              <span className={`text-[11px] font-mono font-bold ${themeStyle.textMain}`}>
                {Math.round(zoom * 100)}%
              </span>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                disabled={zoom <= 0.75}
                onClick={() => applyFocalZoom(zoom - 0.25, undefined, undefined, 0.75)}
                className={`min-h-[38px] rounded-xl ${themeStyle.btnBg} ${themeStyle.textMain} disabled:opacity-35 flex items-center justify-center`}
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={resetZoomPan}
                className={`min-h-[38px] rounded-xl ${themeStyle.btnBg} ${themeStyle.textMain} text-xs font-bold`}
              >
                Vừa màn
              </button>
              <button
                type="button"
                disabled={zoom >= 4}
                onClick={() => applyFocalZoom(zoom + 0.25, undefined, undefined, 0.75)}
                className={`min-h-[38px] rounded-xl ${themeStyle.btnBg} ${themeStyle.textMain} disabled:opacity-35 flex items-center justify-center`}
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main Proportion-Locked Reading Stage (focal-point wheel/pinch zoom + pan + virtual 90deg landscape) */}
      <div
        ref={stageRef}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerCancel}
        className={`flex select-none overflow-hidden touch-none ${
          isVirtualRotated ? 'absolute' : 'relative flex-1 min-h-0 w-full'
        } ${zoom > 1.02 ? 'cursor-grab active:cursor-grabbing' : ''}`}
        style={
          isVirtualRotated
            ? {
                top: '50%',
                left: '50%',
                width: '100dvh',
                height: '100vw',
                transform: 'translate(-50%, -50%) rotate(90deg)',
                paddingTop: 'max(6px, env(safe-area-inset-right))',
                paddingBottom: 'max(6px, env(safe-area-inset-left))',
                paddingLeft: 'max(8px, env(safe-area-inset-top))',
                paddingRight: 'max(8px, env(safe-area-inset-bottom))',
              }
            : isFullscreen
            ? {
                paddingTop: 'max(6px, env(safe-area-inset-top))',
                paddingBottom: 'max(6px, env(safe-area-inset-bottom))',
                paddingLeft: 'max(6px, env(safe-area-inset-left))',
                paddingRight: 'max(6px, env(safe-area-inset-right))',
              }
            : { padding: `${normalPadY}px ${normalPadX}px` }
        }
      >
        {/* Temporary Minimal Exit & Rotate Pill in Fullscreen — ONLY appears on center tap, auto-hides in 3.4s */}
        {isFullscreen && fsExitBarVisible && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            className="absolute left-1/2 -translate-x-1/2 z-[130] flex items-center gap-1.5 rounded-full bg-black/78 border border-white/15 px-2.5 py-1.5 text-white shadow-xl backdrop-blur-md"
            style={{
              top: isVirtualRotated
                ? 'max(10px, env(safe-area-inset-right))'
                : 'max(14px, env(safe-area-inset-top))',
            }}
          >
            <span className="text-[11px] font-mono tabular-nums text-white/80 pl-1.5 whitespace-nowrap">
              {isTwoPage && currentSpread.left && currentSpread.right
                ? `${currentSpread.left}–${currentSpread.right} / ${pageCount}`
                : `${currentPage} / ${pageCount}`}
            </span>
            <span className="w-px h-3.5 bg-white/20" aria-hidden="true" />
            {zoom > 1.03 && (
              <button
                type="button"
                onClick={resetZoomPan}
                className="min-h-[32px] px-2 rounded-full bg-white/12 hover:bg-white/20 active:scale-95 text-white text-[11px] font-mono font-bold transition-all whitespace-nowrap"
              >
                {Math.round(zoom * 100)}% · 1:1
              </button>
            )}
            {pageCount > 1 && (
              <button
                type="button"
                onClick={() =>
                  setLayoutMode((m) =>
                    m === 'single' ? 'double' : m === 'double' ? 'double-vertical' : 'single'
                  )
                }
                className="min-h-[32px] px-2.5 rounded-full bg-white/12 hover:bg-white/20 active:scale-95 text-white text-xs font-bold inline-flex items-center gap-1 transition-all whitespace-nowrap"
              >
                <span>
                  {isVerticalTwoPage ? '2 dọc' : isTwoPage ? '2 ngang' : '1 tờ'}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={toggleFullscreenOrientation}
              className="min-h-[32px] px-2.5 rounded-full bg-white/12 hover:bg-white/20 active:scale-95 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-all whitespace-nowrap"
            >
              <RotateCw className="w-3.5 h-3.5" />
              <span>{forceLandscape ? 'Xoay dọc' : 'Xoay ngang'}</span>
            </button>
            <button
              type="button"
              onClick={exitFullscreen}
              className="min-h-[32px] px-2.5 rounded-full bg-[#2F855A] hover:bg-[#246A47] active:scale-95 text-white text-xs font-bold inline-flex items-center gap-1.5 transition-all whitespace-nowrap"
            >
              <Minimize2 className="w-3.5 h-3.5" />
              <span>Thoát</span>
            </button>
          </div>
        )}

        {/* Brief auto-fading Zoom % HUD while pinching or scrolling mouse wheel */}
        {zoomHudVisible && !fsExitBarVisible && (
          <button
            type="button"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              resetZoomPan();
              setZoomHudVisible(false);
            }}
            className="absolute right-3 z-[126] rounded-full bg-black/72 border border-white/15 px-3 py-1 text-[11px] font-mono tabular-nums font-bold text-white shadow-lg backdrop-blur-sm"
            style={{
              top: isVirtualRotated
                ? 'max(10px, env(safe-area-inset-right))'
                : isFullscreen
                ? 'max(14px, env(safe-area-inset-top))'
                : '12px',
            }}
          >
            {Math.round(zoom * 100)}%{zoom > 1.03 ? ' · Vừa màn' : ''}
          </button>
        )}

        {/* Brief auto-fading gesture hint right after entering Fullscreen */}
        {isFullscreen && fsHintVisible && !fsExitBarVisible && (
          <div
            className="pointer-events-none absolute left-1/2 -translate-x-1/2 z-[125] rounded-full bg-black/68 border border-white/10 px-3.5 py-1.5 text-[11px] font-medium text-white/90 shadow-lg backdrop-blur-sm whitespace-nowrap max-w-[92%] truncate"
            style={{
              bottom: isVirtualRotated
                ? 'max(10px, env(safe-area-inset-left))'
                : 'max(16px, env(safe-area-inset-bottom))',
            }}
          >
            {forceLandscape
              ? 'Ngang 2 tờ · Chụm 2 ngón phóng to · Vuốt trái/phải đổi trang · Vuốt xuống để thoát'
              : 'Chụm 2 ngón phóng to · Vuốt trái/phải đổi trang · Vuốt xuống hoặc chạm giữa để thoát'}
          </div>
        )}

        {loadingDoc ? (
          <div className="m-auto w-full max-w-sm px-4">
            <div className="rounded-3xl bg-[#FAFDF9] border border-[#DCE8D8] px-4 py-5 shadow-md">
              <PandaProgressBar
                percent={loadProgress}
                label={activeBook.kind === 'ppt' ? 'Đang tải trang trình chiếu' : 'Đang mở tài liệu PDF'}
                compact
              />
            </div>
          </div>
        ) : loadError ? (
          <div className="m-auto max-w-md rounded-3xl bg-white border border-[#F3D2CA] p-6 text-center space-y-3 shadow-sm">
            <p className="text-xs sm:text-sm font-semibold text-[#8C3B2B]">{loadError}</p>
            <button
              type="button"
              onClick={() => setActiveBook(null)}
              className="min-h-[42px] px-4 rounded-xl bg-[#EEF3EC] text-[#1C2420] text-xs font-bold inline-flex items-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Chọn tệp khác</span>
            </button>
          </div>
        ) : (
          <>
            {/* Desktop Side Prev Button (Hidden in Pure Content Fullscreen) */}
            {!isFullscreen && (
              <button
                type="button"
                disabled={!canGoPrev || Boolean(flipAnim)}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  turnPage('prev');
                }}
                aria-label="Trang trước"
                className={`hidden sm:flex absolute left-3 lg:left-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full ${themeStyle.barBg} border ${themeStyle.barBorder} ${themeStyle.textMain} shadow-md items-center justify-center transition-all hover:scale-105 active:scale-95 disabled:opacity-20 disabled:pointer-events-none ${
                  chromeVisible ? 'opacity-90' : 'opacity-0 hover:opacity-90'
                }`}
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
            )}

            {/* Fixed Anchor Box + GPU Focal-Zoomed Book / Slide Container (Zero Distortion, Exact Focal Point) */}
            <div
              ref={bookAnchorRef}
              className="relative m-auto shrink-0"
              style={{
                width: `${baseFitW}px`,
                height: `${baseFitH}px`,
              }}
            >
              <div
                className={`book-perspective relative w-full h-full ${
                  isGestureActive ? '' : 'transition-transform duration-150 ease-out'
                }`}
                style={{
                  transformOrigin: 'center center',
                  transform: hasBookTransform
                    ? `translate3d(${totalTx}px, ${totalTy}px, 0) scale(${totalScale})`
                    : undefined,
                  willChange: hasBookTransform || isGestureActive ? 'transform' : undefined,
                }}
              >
              {isVerticalTwoPage ? (
                <>
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-xl shadow-[0_14px_34px_-12px_rgba(15,23,18,0.28)]"
                  />
                  <div className="relative w-full h-full grid grid-rows-2 gap-1.5">
                    <div className="relative w-full h-full min-h-0">
                      {renderPaperPage(currentSpread.left, 'single')}
                    </div>
                    <div className="relative w-full h-full min-h-0">
                      {renderPaperPage(currentSpread.right, 'single')}
                    </div>
                  </div>
                </>
              ) : isTwoPage ? (
                <>
                  <div
                    aria-hidden="true"
                    className={`pointer-events-none absolute -bottom-1.5 inset-x-2 h-2 rounded-b-xl border-b border-x ${themeStyle.paperBorder} ${themeStyle.paperBg} opacity-70`}
                  />
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-xl shadow-[0_16px_36px_-12px_rgba(15,23,18,0.3)]"
                  />
                  <div className="relative w-full h-full grid grid-cols-2">
                    <div className="relative w-full h-full">
                      {renderPaperPage(
                        flipAnim?.mode === 'double' ? flipAnim.underLeftPage : currentSpread.left,
                        'left'
                      )}
                    </div>
                    <div className="relative w-full h-full">
                      {renderPaperPage(
                        flipAnim?.mode === 'double' ? flipAnim.underRightPage : currentSpread.right,
                        'right'
                      )}
                    </div>
                    <div
                      aria-hidden="true"
                      className="pointer-events-none absolute inset-y-1 left-1/2 -translate-x-1/2 w-[2px] bg-black/15 z-10"
                    />
                    {flipAnim?.mode === 'double' && (
                      <div
                        className={`book-sheet-3d pointer-events-none absolute top-0 bottom-0 w-1/2 z-30 ${
                          flipAnim.dir === 'next'
                            ? 'left-1/2 animate-book-flip-next'
                            : 'left-0 animate-book-flip-prev'
                        }`}
                      >
                        <div className="book-face absolute inset-0">
                          {renderPaperPage(
                            flipAnim.frontPage,
                            flipAnim.dir === 'next' ? 'right' : 'left',
                            true
                          )}
                          <div className="animate-flip-shadow absolute inset-0 rounded-xl bg-black pointer-events-none" />
                        </div>
                        <div className="book-face-back absolute inset-0">
                          {renderPaperPage(
                            flipAnim.backPage,
                            flipAnim.dir === 'next' ? 'left' : 'right',
                            true
                          )}
                          <div className="animate-flip-shadow absolute inset-0 rounded-xl bg-black pointer-events-none" />
                        </div>
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 rounded-xl shadow-[0_14px_34px_-12px_rgba(15,23,18,0.26)]"
                  />
                  <div className="relative w-full h-full">
                    <div className="relative w-full h-full">
                      {renderPaperPage(
                        flipAnim?.mode === 'single' ? flipAnim.singleUnderPage : currentPage,
                        'single'
                      )}
                    </div>
                    {flipAnim?.mode === 'single' && (
                      <div
                        className={`book-sheet-3d pointer-events-none absolute inset-0 z-30 ${
                          flipAnim.dir === 'next'
                            ? 'animate-single-flip-next'
                            : 'animate-single-flip-prev'
                        }`}
                      >
                        <div className="book-face absolute inset-0 shadow-2xl rounded-xl">
                          {renderPaperPage(flipAnim.singleFlipPage, 'single', true)}
                          <div className="animate-flip-shadow absolute inset-0 rounded-xl bg-black pointer-events-none" />
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}
              </div>
            </div>

            {/* Desktop Side Next Button (Hidden in Pure Content Fullscreen) */}
            {!isFullscreen && (
              <button
                type="button"
                disabled={!canGoNext || Boolean(flipAnim)}
                onPointerDown={(e) => e.stopPropagation()}
                onPointerUp={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  turnPage('next');
                }}
                aria-label="Trang sau"
                className={`hidden sm:flex absolute right-3 lg:right-5 top-1/2 -translate-y-1/2 z-20 w-10 h-10 rounded-full ${themeStyle.barBg} border ${themeStyle.barBorder} ${themeStyle.textMain} shadow-md items-center justify-center transition-all hover:scale-105 active:scale-95 disabled:opacity-20 disabled:pointer-events-none ${
                  chromeVisible ? 'opacity-90' : 'opacity-0 hover:opacity-90'
                }`}
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            )}
          </>
        )}
      </div>

      {/* Compact Bottom Scrubber Footer — Completely hidden in Pure Content Fullscreen */}
      {!isFullscreen && (
        <footer
          className={`z-30 shrink-0 border-t ${themeStyle.barBg} ${themeStyle.barBorder} backdrop-blur-md transition-all duration-200 ${
            chromeVisible
              ? 'opacity-100 translate-y-0'
              : 'opacity-0 translate-y-full pointer-events-none absolute inset-x-0 bottom-0'
          }`}
        >
          <div className="px-2.5 sm:px-5 py-2 flex items-center gap-2.5">
            <button
              type="button"
              disabled={!canGoPrev || Boolean(flipAnim)}
              onClick={() => turnPage('prev')}
              aria-label="Trang trước"
              className={`min-h-[38px] px-2.5 sm:px-3 rounded-xl ${themeStyle.btnBg} ${themeStyle.textMain} text-xs font-bold inline-flex items-center gap-1 disabled:opacity-35 whitespace-nowrap shrink-0`}
            >
              <ChevronLeft className="w-4 h-4" />
              <span className="hidden sm:inline">Trước</span>
            </button>

            <div className="flex-1 flex flex-col gap-0.5 min-w-0">
              <input
                type="range"
                min={1}
                max={Math.max(1, pageCount)}
                value={currentPage}
                disabled={pageCount <= 1 || Boolean(flipAnim)}
                onChange={(e) => setCurrentPage(Number(e.target.value))}
                aria-label="Chuyển nhanh trang"
                className="w-full accent-[#2F855A] cursor-pointer"
              />
              <div className={`flex items-center justify-between text-[10px] sm:text-[11px] font-mono tabular-nums ${themeStyle.textMuted}`}>
                <span>{pageDisplayLabel}</span>
                <span className="hidden md:inline font-sans">
                  Vuốt trái/phải để lật · Chạm giữa để ẩn thanh điều khiển
                </span>
                <span>{readingProgressPct}%</span>
              </div>
            </div>

            <button
              type="button"
              disabled={!canGoNext || Boolean(flipAnim)}
              onClick={() => turnPage('next')}
              aria-label="Trang sau"
              className={`min-h-[38px] px-2.5 sm:px-3 rounded-xl ${themeStyle.btnBg} ${themeStyle.textMain} text-xs font-bold inline-flex items-center gap-1 disabled:opacity-35 whitespace-nowrap shrink-0`}
            >
              <span className="hidden sm:inline">Sau</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </footer>
      )}
      <PandaProgressOverlay
        open={exportingPptPdf}
        percent={pptExportProgress}
        label="Đang xuất slide sang PDF"
      />
    </div>
  );
};

import {
  CornerPoint,
  FilterPreset,
  InkLayerOptions,
  ScanAspectPreset,
  ScanEraseStroke,
} from '../types';
import {
  DEFAULT_SCANNER_FLAGS,
  FrameQualityMetrics,
  ScanDetectionMode,
  ScannerDetectionResult,
  ScannerPipelineFlags,
  TemporalCornerTracker,
  applyEdgePreservingDenoise,
  applyProCvFilterRgba,
  applyTextSafeStainCleanup,
  applyTextStrokeSuperResSharpen,
  detectDocumentInRgba,
  refineQuadCornersInRgba,
  warpPerspectiveRgba,
} from './scanner';

export { DEFAULT_SCANNER_FLAGS, TemporalCornerTracker };
export type { FrameQualityMetrics, ScanDetectionMode, ScannerDetectionResult, ScannerPipelineFlags };

export const DEFAULT_INK_LAYER: InkLayerOptions = {
  keepBlue: true,
  keepRed: true,
  keepBlack: true,
  sensitivity: 65,
};

export const DEFAULT_CORNERS: [CornerPoint, CornerPoint, CornerPoint, CornerPoint] = [
  { x: 0.05, y: 0.05 },
  { x: 0.95, y: 0.05 },
  { x: 0.95, y: 0.95 },
  { x: 0.05, y: 0.95 },
];

export interface CornerDetectionResult {
  corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
  detected: boolean;
  confidence: number; // 0..1
  sharpness?: number; // Center Laplacian variance computed inline with zero extra GPU readback
  glareRatio?: number; // Fraction (0..1) of blown-out specular glare pixels in center region
  documentScore?: number; // Semantic document/screen likelihood (0..1)
  detectionMode?: ScanDetectionMode;
  winnerSource?: 'contour' | 'line-hough' | 'anchor-edge' | 'region-grow';
  quality?: FrameQualityMetrics;
  processingMs?: number;
}

export function loadImageFromUrl(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (e) => reject(e);
    img.src = src;
  });
}

export function fileToDataUrl(file: File | Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

const IMAGE_FILE_EXT_RE = /\.(jpe?g|png|webp|gif|bmp|heic|heif|avif|jfif)$/i;

/**
 * Reliable image detection for Android / Xiaomi / iOS gallery files where
 * `file.type` can occasionally be empty or `application/octet-stream`.
 */
export function isImageFile(file: File): boolean {
  if (file.type && file.type.startsWith('image/')) return true;
  return IMAGE_FILE_EXT_RE.test(file.name || '');
}

/**
 * Loads a photo picked from a mobile phone gallery or native camera (including 48MP/108MP),
 * respects EXIF orientation, and normalizes it to a memory-safe JPEG/PNG data URL.
 */
export async function imageFileToNormalizedDataUrl(
  file: File | Blob,
  maxDimension = 3600
): Promise<string> {
  const fileName = 'name' in file ? file.name : '';
  const isPng = file.type === 'image/png' || /\.png$/i.test(fileName || '');

  // Fast path: createImageBitmap with EXIF orientation support (Chrome/Android/Safari 15+)
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      try {
        const w = bitmap.width;
        const h = bitmap.height;
        const scale = Math.min(1, maxDimension / Math.max(w, h, 1));
        const outW = Math.max(1, Math.round(w * scale));
        const outH = Math.max(1, Math.round(h * scale));
        const canvas = document.createElement('canvas');
        canvas.width = outW;
        canvas.height = outH;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          if (!isPng) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, outW, outH);
          }
          ctx.drawImage(bitmap, 0, 0, outW, outH);
          return isPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.96);
        }
      } finally {
        bitmap.close();
      }
    } catch {
      // Fall through to object URL / FileReader fallback
    }
  }

  // Fallback path: Object URL -> HTMLImageElement -> downscaled canvas
  let objectUrl: string | null = null;
  try {
    objectUrl = URL.createObjectURL(file);
    const img = await loadImageFromUrl(objectUrl);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const scale = Math.min(1, maxDimension / Math.max(w, h, 1));
    const outW = Math.max(1, Math.round(w * scale));
    const outH = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      if (!isPng) {
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, outW, outH);
      }
      ctx.drawImage(img, 0, 0, outW, outH);
      return isPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.96);
    }
  } catch {
    // Final raw FileReader fallback
  } finally {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
  }

  return fileToDataUrl(file);
}

/**
 * Rotates an image data URL by 90 degrees clockwise.
 */
export async function rotateImageDataUrl90(dataUrl: string): Promise<string> {
  const img = await loadImageFromUrl(dataUrl);
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalHeight || img.height;
  canvas.height = img.naturalWidth || img.width;
  const ctx = canvas.getContext('2d');
  if (!ctx) return dataUrl;
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(img, -(img.naturalWidth || img.width) / 2, -(img.naturalHeight || img.height) / 2);
  return canvas.toDataURL('image/jpeg', 0.94);
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// Geometry, morphological closing, feature extraction, multi-candidate detection,
// and Hartley-normalized homography live in dedicated modules under ./scanner/

/**
 * Estimates optical focus sharpness of a live video frame or image using
 * center-weighted Laplacian Variance (~2ms). Higher values = sharper focus.
 */
export function estimateFrameSharpness(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  scratchCanvas?: HTMLCanvasElement
): number {
  const rawW =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
      ? source.naturalWidth || source.width
      : source.width;
  const rawH =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
      ? source.naturalHeight || source.height
      : source.height;
  if (rawW < 64 || rawH < 64) return 0;

  const w = 160;
  const h = Math.max(80, Math.round((rawH / rawW) * w));
  const canvas = scratchCanvas || document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return 0;

  const sx = Math.round(rawW * 0.2);
  const sy = Math.round(rawH * 0.2);
  const sw = Math.round(rawW * 0.6);
  const sh = Math.round(rawH * 0.6);
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  const gray = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    gray[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }

  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      const lap =
        gray[idx - w] + gray[idx + w] + gray[idx - 1] + gray[idx + 1] - 4 * gray[idx];
      sum += lap;
      sumSq += lap * lap;
      count++;
    }
  }
  if (count === 0) return 0;
  const mean = sum / count;
  return sumSq / count - mean * mean;
}

/**
 * Multi-Candidate Document & Screen Detector delegating to modular `./scanner/documentDetector.ts`.
 * Returns both the full detection result AND the downscaled RGBA frame buffer so the caller
 * (TemporalCornerTracker) can compute inter-frame motion MAD with zero extra GPU readback!
 */
export function detectDocumentCornersWithFrame(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  scratchCanvas?: HTMLCanvasElement,
  options?: {
    maxSide?: number;
    seedPoint?: CornerPoint;
    prevCorners?: [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
    trackingLocked?: boolean;
    trackOnly?: boolean;
    refineSearchPct?: number;
    plasticSleeve?: boolean;
    detectionMode?: ScanDetectionMode;
    flags?: Partial<ScannerPipelineFlags>;
  }
): {
  result: ScannerDetectionResult;
  frameRgba?: Uint8ClampedArray;
  frameW: number;
  frameH: number;
} {
  const rawW =
    source instanceof HTMLVideoElement
      ? source.videoWidth
      : source instanceof HTMLImageElement
      ? source.naturalWidth || source.width
      : source.width;
  const rawH =
    source instanceof HTMLVideoElement
      ? source.videoHeight
      : source instanceof HTMLImageElement
      ? source.naturalHeight || source.height
      : source.height;

  const detectionMode: ScanDetectionMode = options?.detectionMode ?? "document";
  if (rawW < 40 || rawH < 40) {
    return {
      result: {
        corners: DEFAULT_CORNERS,
        detected: false,
        confidence: 0,
        documentScore: 0,
        detectionMode,
        quality: {
          sharpness: 0,
          glareRatio: 0,
          meanBrightness: 0,
          motionScore: 0,
          occlusionRatio: 1,
          noiseLevel: 0,
        },
        processingMs: 0,
        sharpness: 0,
        glareRatio: 0,
      },
      frameW: 0,
      frameH: 0,
    };
  }

  const maxSide = options?.maxSide ?? 260;
  const scale = Math.min(1, maxSide / Math.max(rawW, rawH));
  const w = Math.max(60, Math.round(rawW * scale));
  const h = Math.max(60, Math.round(rawH * scale));

  const canvas = scratchCanvas || document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    return {
      result: {
        corners: DEFAULT_CORNERS,
        detected: false,
        confidence: 0,
        documentScore: 0,
        detectionMode,
        quality: {
          sharpness: 0,
          glareRatio: 0,
          meanBrightness: 0,
          motionScore: 0,
          occlusionRatio: 1,
          noiseLevel: 0,
        },
        processingMs: 0,
        sharpness: 0,
        glareRatio: 0,
      },
      frameW: 0,
      frameH: 0,
    };
  }

  ctx.drawImage(source, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const result = detectDocumentInRgba(data, w, h, {
    detectionMode,
    seedPoint: options?.seedPoint,
    prevCorners: options?.prevCorners,
    trackingLocked: options?.trackingLocked,
    trackOnly: options?.trackOnly,
    refineSearchPct: options?.refineSearchPct,
    plasticSleeve: options?.plasticSleeve,
    flags: options?.flags,
  });

  return { result, frameRgba: data, frameW: w, frameH: h };
}

/**
 * Backward-compatible document & screen 4-corner detector for live video/image/canvas sources.
 */
export function detectDocumentCornersFromSource(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  scratchCanvas?: HTMLCanvasElement,
  options?: {
    maxSide?: number;
    seedPoint?: CornerPoint;
    prevCorners?: [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
    plasticSleeve?: boolean;
    detectionMode?: ScanDetectionMode;
    flags?: Partial<ScannerPipelineFlags>;
  }
): CornerDetectionResult {
  const { result } = detectDocumentCornersWithFrame(source, scratchCanvas, options);
  return {
    corners: result.corners,
    detected: result.detected,
    confidence: result.confidence,
    sharpness: result.sharpness,
    glareRatio: result.glareRatio,
    documentScore: result.documentScore,
    detectionMode: result.detectionMode,
    winnerSource: result.winnerSource,
    quality: result.quality,
    processingMs: result.processingMs,
  };
}

export async function detectDocumentCornersFromDataUrl(
  dataUrl: string,
  options?: {
    plasticSleeve?: boolean;
    prevCorners?: [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
    detectionMode?: ScanDetectionMode;
    flags?: Partial<ScannerPipelineFlags>;
  }
): Promise<CornerDetectionResult> {
  const img = await loadImageFromUrl(dataUrl);
  return detectDocumentCornersFromSource(img, undefined, {
    maxSide: 440,
    plasticSleeve: options?.plasticSleeve,
    prevCorners: options?.prevCorners,
    detectionMode: options?.detectionMode,
    flags: options?.flags,
  });
}

/**
 * Post-Shutter High-Res 2D Trimmed-RANSAC Corner Refinement (640px):
 * Refits BOTH exact offset AND slope of all 4 sides directly on the captured high-res photo
 * while rejecting occluded/glare edge segments and snapping cleanly onto Shi-Tomasi corners!
 */
export async function refineDocumentCornersHighRes(
  dataUrl: string,
  initialCorners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint],
  options?: {
    plasticSleeve?: boolean;
    maxSearchPct?: number;
    detectionMode?: ScanDetectionMode;
  }
): Promise<[CornerPoint, CornerPoint, CornerPoint, CornerPoint]> {
  try {
    const img = await loadImageFromUrl(dataUrl);
    const maxSide = 640;
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height, 1));
    const w = Math.max(96, Math.round(img.width * scale));
    const h = Math.max(96, Math.round(img.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return initialCorners;
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);

    return refineQuadCornersInRgba(data, w, h, initialCorners, {
      detectionMode: options?.detectionMode ?? "document",
      plasticSleeve: options?.plasticSleeve,
      maxSearchPct: options?.maxSearchPct ?? 0.04,
    });
  } catch {
    return initialCorners;
  }
}

/**
 * Pulls all 4 edges of a crop quad cleanly inward by `insetRatio` (e.g. 0.01 = 1%)
 * along the quad's own perspective basis — ideal for 1-tap margin tightening!
 */
export function shrinkQuadInward(
  corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint],
  insetRatio = 0.012
): [CornerPoint, CornerPoint, CornerPoint, CornerPoint] {
  const bilinear = (u: number, v: number): CornerPoint => ({
    x: Math.max(
      0.002,
      Math.min(
        0.998,
        (1 - u) * (1 - v) * corners[0].x +
          u * (1 - v) * corners[1].x +
          u * v * corners[2].x +
          (1 - u) * v * corners[3].x
      )
    ),
    y: Math.max(
      0.002,
      Math.min(
        0.998,
        (1 - u) * (1 - v) * corners[0].y +
          u * (1 - v) * corners[1].y +
          u * v * corners[2].y +
          (1 - u) * v * corners[3].y
      )
    ),
  });
  const t = Math.max(0.003, Math.min(0.15, insetRatio));
  return [
    bilinear(t, t),
    bilinear(1 - t, t),
    bilinear(1 - t, 1 - t),
    bilinear(t, 1 - t),
  ];
}

export interface ScanAspectPresetMeta {
  id: ScanAspectPreset;
  label: string;
  sizeHint: string;
  /** Portrait (short / long) aspect ratio; null for 'auto' */
  shortOverLong: number | null;
  /** Natural orientation hint */
  defaultLandscape?: boolean;
}

export const SCAN_ASPECT_PRESETS: ScanAspectPresetMeta[] = [
  { id: 'auto', label: 'Tự động', sizeHint: 'Phối cảnh chuẩn', shortOverLong: null },
  { id: 'a4', label: 'A4', sizeHint: '210×297 mm', shortOverLong: 210 / 297 },
  { id: 'a3', label: 'A3', sizeHint: '297×420 mm', shortOverLong: 297 / 420 },
  { id: 'a5', label: 'A5', sizeHint: '148×210 mm', shortOverLong: 148 / 210 },
  { id: 'b5', label: 'B5 Sách/Vở', sizeHint: '176×250 mm', shortOverLong: 176 / 250 },
  { id: 'letter', label: 'Letter', sizeHint: '216×279 mm', shortOverLong: 215.9 / 279.4 },
  { id: 'legal', label: 'Legal', sizeHint: '216×356 mm', shortOverLong: 215.9 / 355.6 },
  { id: 'id-card', label: 'CCCD / Thẻ', sizeHint: '85.6×54 mm', shortOverLong: 54 / 85.6, defaultLandscape: true },
  { id: 'passport', label: 'Hộ chiếu', sizeHint: '125×88 mm', shortOverLong: 88 / 125, defaultLandscape: true },
  { id: 'business-card', label: 'Danh thiếp', sizeHint: '90×54 mm', shortOverLong: 54 / 90, defaultLandscape: true },
  { id: 'receipt', label: 'Hóa đơn K80', sizeHint: '80×180 mm', shortOverLong: 80 / 180 },
  { id: 'photo-4x6', label: 'Ảnh 10×15', sizeHint: '100×150 mm', shortOverLong: 100 / 150 },
  { id: 'square', label: 'Vuông 1:1', sizeHint: '1 : 1', shortOverLong: 1 },
];

function isFullFrameCorners(corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint]): boolean {
  const eps = 0.008;
  return (
    Math.abs(corners[0].x) < eps &&
    Math.abs(corners[0].y) < eps &&
    Math.abs(corners[1].x - 1) < eps &&
    Math.abs(corners[1].y) < eps &&
    Math.abs(corners[2].x - 1) < eps &&
    Math.abs(corners[2].y - 1) < eps &&
    Math.abs(corners[3].x) < eps &&
    Math.abs(corners[3].y - 1) < eps
  );
}

/**
 * Smooth Full-Page Illumination Surface Estimator (Zero-Halo Macro-Grid 90th-Percentile Field).
 *
 * Replaces small-radius box-mean division (which created fake white halos around text/drawings
 * and ruined photos). Divides the page into a coarse macro grid (~24×32 cells), takes the 90th
 * percentile of each RGB channel per cell (automatically ignoring dark text, stamps, and drawings),
 * runs 2 passes of Gaussian smoothing on the coarse grid, and bilinearly interpolates a silky-smooth
 * full-page lighting surface!
 */
interface IlluminationField {
  gw: number;
  gh: number;
  bgR: Float32Array;
  bgG: Float32Array;
  bgB: Float32Array;
  bgLuma: Float32Array;
  minLuma: Float32Array; // 5th-percentile local dark floor (used for plastic-sleeve glare haze recovery)
}

function smoothGrid3x3(src: Float32Array, gw: number, gh: number): Float32Array {
  const dst = new Float32Array(gw * gh);
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      let sum = 0;
      let wSum = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = Math.max(0, Math.min(gh - 1, y + dy));
        const wy = dy === 0 ? 3 : 1;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = Math.max(0, Math.min(gw - 1, x + dx));
          const wt = wy * (dx === 0 ? 3 : 1);
          sum += src[ny * gw + nx] * wt;
          wSum += wt;
        }
      }
      dst[y * gw + x] = sum / wSum;
    }
  }
  return dst;
}

function estimateIlluminationField(
  data: Uint8ClampedArray,
  w: number,
  h: number
): IlluminationField {
  // Dense adaptive illumination grid tracks sharp phone/hand shadow borders accurately without creating text halos
  const gw = Math.max(18, Math.min(48, Math.round(w / 42)));
  const gh = Math.max(18, Math.min(60, Math.round(h / 42)));
  const cellW = w / gw;
  const cellH = h / gh;

  let bgR: Float32Array = new Float32Array(gw * gh);
  let bgG: Float32Array = new Float32Array(gw * gh);
  let bgB: Float32Array = new Float32Array(gw * gh);
  let bgLuma: Float32Array = new Float32Array(gw * gh);
  let minLuma: Float32Array = new Float32Array(gw * gh);

  const histR = new Int32Array(256);
  const histG = new Int32Array(256);
  const histB = new Int32Array(256);
  const histL = new Int32Array(256);

  const pickPercentile = (hist: Int32Array, total: number, pct: number): number => {
    const target = Math.max(1, Math.floor(total * pct));
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 255;
  };

  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor(gy * cellH);
    const y1 = Math.min(h, Math.ceil((gy + 1) * cellH));
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor(gx * cellW);
      const x1 = Math.min(w, Math.ceil((gx + 1) * cellW));
      histR.fill(0);
      histG.fill(0);
      histB.fill(0);
      histL.fill(0);

      const stepX = Math.max(1, Math.floor((x1 - x0) / 14));
      const stepY = Math.max(1, Math.floor((y1 - y0) / 14));
      let count = 0;
      for (let y = y0; y < y1; y += stepY) {
        const row = y * w;
        for (let x = x0; x < x1; x += stepX) {
          const p = (row + x) * 4;
          const r = data[p];
          const g = data[p + 1];
          const b = data[p + 2];
          histR[r]++;
          histG[g]++;
          histB[b]++;
          histL[(0.299 * r + 0.587 * g + 0.114 * b) | 0]++;
          count++;
        }
      }

      const idx = gy * gw + gx;
      if (count > 0) {
        // 88th percentile isolates paper illumination cleanly even across dense tables & sharp shadow boundaries
        bgR[idx] = Math.max(26, pickPercentile(histR, count, 0.88));
        bgG[idx] = Math.max(26, pickPercentile(histG, count, 0.88));
        bgB[idx] = Math.max(26, pickPercentile(histB, count, 0.88));
        bgLuma[idx] = Math.max(26, pickPercentile(histL, count, 0.88));
        minLuma[idx] = pickPercentile(histL, count, 0.05);
      } else {
        bgR[idx] = bgG[idx] = bgB[idx] = bgLuma[idx] = 248;
        minLuma[idx] = 248;
      }
    }
  }

  // Deep shadow floor (down to 20% of global paper brightness) so heavy palm/phone shadows at bottom edges
  // whiten completely instead of getting clamped into cloudy gray stains!
  const sortedL = Array.from(bgLuma).sort((a, b) => a - b);
  const globalLuma = sortedL[Math.floor(sortedL.length * 0.78)] || 215;
  const minPaperFloor = Math.max(26, globalLuma * 0.2);
  for (let i = 0; i < bgLuma.length; i++) {
    if (bgLuma[i] < minPaperFloor) {
      const lift = minPaperFloor / Math.max(1, bgLuma[i]);
      bgR[i] = Math.min(255, bgR[i] * lift);
      bgG[i] = Math.min(255, bgG[i] * lift);
      bgB[i] = Math.min(255, bgB[i] * lift);
      bgLuma[i] = minPaperFloor;
    }
  }

  // Single center-weighted 3x3 Gaussian pass removes cell seams while preserving crisp shadow transitions
  bgR = smoothGrid3x3(bgR, gw, gh);
  bgG = smoothGrid3x3(bgG, gw, gh);
  bgB = smoothGrid3x3(bgB, gw, gh);
  bgLuma = smoothGrid3x3(bgLuma, gw, gh);
  minLuma = smoothGrid3x3(smoothGrid3x3(minLuma, gw, gh), gw, gh);

  return { gw, gh, bgR, bgG, bgB, bgLuma, minLuma };
}

function sampleFieldBilinear(
  grid: Float32Array,
  gw: number,
  gh: number,
  nx: number,
  ny: number
): number {
  const gx = Math.max(0, Math.min(gw - 1.001, nx * gw - 0.5));
  const gy = Math.max(0, Math.min(gh - 1.001, ny * gh - 0.5));
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = Math.min(gw - 1, x0 + 1);
  const y1 = Math.min(gh - 1, y0 + 1);
  const fx = gx - x0;
  const fy = gy - y0;
  const i00 = y0 * gw + x0;
  const i10 = y0 * gw + x1;
  const i01 = y1 * gw + x0;
  const i11 = y1 * gw + x1;
  return (
    grid[i00] * (1 - fx) * (1 - fy) +
    grid[i10] * fx * (1 - fy) +
    grid[i01] * (1 - fx) * fy +
    grid[i11] * fx * fy
  );
}

/**
 * Paper-balanced HSV + Chromaticity ink classifier for Vietnamese documents.
 * Runs AFTER per-channel local illumination white balancing so faint blue ballpoint
 * signatures (under warm indoor lighting) and dry red official stamps are detected
 * cleanly while rejecting yellow/beige paper, shadows, and black-text lens fringes.
 */
function classifyBlueRedInk(
  nr: number,
  ng: number,
  nb: number,
  sensitivity = 65
): { blue: number; red: number; inkDepth: number } {
  const maxC = nr > ng ? (nr > nb ? nr : nb) : ng > nb ? ng : nb;
  const minC = nr < ng ? (nr < nb ? nr : nb) : ng < nb ? ng : nb;
  const chroma = maxC - minC;
  const inkDepth = 1 - minC / 255;

  // Fast reject for neutral white paper and pure black/gray printed text (~85% of pixels)
  if (chroma < 6.5 || inkDepth < 0.05) {
    return { blue: 0, red: 0, inkDepth };
  }

  let hue = 0;
  if (maxC === nr) {
    hue = 60 * (((ng - nb) / chroma) % 6);
  } else if (maxC === ng) {
    hue = 60 * ((nb - nr) / chroma + 2);
  } else {
    hue = 60 * ((nr - ng) / chroma + 4);
  }
  if (hue < 0) hue += 360;

  const sat = maxC > 1 ? chroma / maxC : 0;
  const sens = (Math.max(0, Math.min(100, sensitivity)) - 50) / 50; // -1..+1
  const minChroma = Math.max(7.5, 14.5 - sens * 5.2);
  const minSat = Math.max(0.05, 0.095 - sens * 0.03);
  // Require cleaner saturation on very dark pixels so black printed text doesn't false-trigger from lens fringes
  const darkSatReq = minSat + (1 - smoothstep(26, 86, maxC)) * 0.16;

  // 1) Blue Ink (ballpoint pen, gel pen, navy/royal/cyan/indigo handwriting & signatures: 184°..276°)
  let blue = 0;
  if (hue > 180 && hue < 280 && nb > nr + 5) {
    const blueHueW = smoothstep(182, 198, hue) * (1 - smoothstep(260, 278, hue));
    const bMinusR = nb - nr;
    const bMinusG = nb - ng;
    const blueChromaW =
      smoothstep(minChroma * 0.72, minChroma * 2.1, bMinusR) *
      smoothstep(minChroma * 0.85, minChroma * 2.3, Math.max(bMinusR, bMinusG));
    const blueSatW = smoothstep(darkSatReq, darkSatReq + 0.13, sat);
    const blueInkW = smoothstep(0.055, 0.17, inkDepth);
    blue = blueHueW * blueChromaW * blueSatW * blueInkW;
  }

  // 2) Red Stamp / Red Ink (crimson, vermilion, scarlet, pink-red dried stamps: 326°..360° & 0°..24°; rejects yellow/brown 30°+)
  let red = 0;
  if ((hue >= 324 || hue <= 26) && nr > ng + 5) {
    const redHueW =
      hue > 180 ? 1 - smoothstep(20, 35, 360 - hue) : 1 - smoothstep(14, 25, hue);
    const rExcess = nr - (ng * 0.55 + nb * 0.45);
    const rMinusG = nr - ng;
    const redChromaW =
      smoothstep(minChroma * 0.85, minChroma * 2.3, rExcess) *
      smoothstep(minChroma * 0.55, minChroma * 1.75, rMinusG);
    const redSatW = smoothstep(darkSatReq, darkSatReq + 0.13, sat);
    const redInkW = smoothstep(0.055, 0.17, inkDepth);
    red = redHueW * redChromaW * redSatW * redInkW;
  }

  return { blue, red, inkDepth };
}

/**
 * Natural, smooth, zero-halo scanner filter suite inspired by vFlat Scan & Adobe Scan.
 * Uses smooth macro-grid 88th-percentile illumination leveling + continuous soft-knee tone mapping
 * (NO hard pixel cutoffs, NO fake neon color cliffs, NO white halos around text or stamps!).
 */
function applyDocumentFilter(
  imageData: ImageData,
  filter: FilterPreset,
  brightness: number,
  contrast: number,
  inkLayer?: InkLayerOptions
): ImageData {
  const data = imageData.data;
  const w = imageData.width;
  const h = imageData.height;

  // Dispatch specialized pro CV enhancement filters (CLAHE, Sauvola Adaptive Threshold,
  // Bilateral Denoise, Shadow Removal, Enhanced Color, Screen Enhance) via ./scanner/imageEnhancer.ts
  if (applyProCvFilterRgba(data, w, h, filter, brightness, contrast)) {
    return imageData;
  }

  const invW = 1 / Math.max(1, w);
  const invH = 1 / Math.max(1, h);

  const brightOffset = brightness * 1.7;
  const cVal = contrast * 2.0;
  const cFactor = (259 * (cVal + 255)) / (255 * (259 - cVal));

  // === SMOOTH FULL-PAGE FLAT-FIELD COLOR FILTERS (+ ANTI-GLARE PLASTIC SLEEVE & CAMSCANNER MAGIC COLOR PRO) ===
  if (
    filter === 'whiten' ||
    filter === 'anti-glare' ||
    filter === 'flat-clean' ||
    filter === 'stamp-sign' ||
    filter === 'magic' ||
    filter === 'vivid-doc' ||
    filter === 'warm-book' ||
    filter === 'gray-clean'
  ) {
    const field = estimateIlluminationField(data, w, h);
    const isAntiGlare = filter === 'anti-glare';

    // Measure page-wide paper color cast (yellow/pink/blue/green/ivory paper vs neutral white)
    // Using 72nd-percentile across illumination cells prevents a localized colored photo/banner
    // from falsely triggering full colored-paper neutralization.
    const pickGridPct = (arr: Float32Array, pct: number): number => {
      const sorted = Array.from(arr).sort((a, b) => a - b);
      return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * pct))] || 220;
    };
    const pageBgR = pickGridPct(field.bgR, 0.72);
    const pageBgG = pickGridPct(field.bgG, 0.72);
    const pageBgB = pickGridPct(field.bgB, 0.72);
    const pagePaperCast =
      Math.max(pageBgR, pageBgG, pageBgB) - Math.min(pageBgR, pageBgG, pageBgB);
    // Automatically ramps 0 -> 1 when scanning colored/tinted paper (yellow, pink, blue, green, kraft)
    const coloredPaperFactor = smoothstep(11, 38, pagePaperCast);

    // Base white-balance & leveling strengths (automatically boosted on colored paper & plastic glare!)
    const baseWb =
      filter === 'vivid-doc'
        ? 0.56
        : filter === 'warm-book'
        ? 0.68
        : filter === 'whiten'
        ? 0.88
        : isAntiGlare
        ? 0.96
        : 0.94;
    const wbStrength =
      filter === 'warm-book'
        ? Math.min(0.84, baseWb + coloredPaperFactor * 0.16)
        : baseWb + (1 - baseWb) * (coloredPaperFactor * (filter === 'vivid-doc' ? 0.68 : 0.92));

    const baseLevel =
      filter === 'vivid-doc'
        ? 0.72
        : filter === 'whiten'
        ? 0.9
        : filter === 'warm-book'
        ? 0.88
        : isAntiGlare
        ? 0.98
        : 0.96;
    const levelStrength = baseLevel + (1 - baseLevel) * (coloredPaperFactor * 0.72);

    // Clean bright white paper targets (~254-255, CamScanner Magic Color Pro hits spotless 255!)
    const paperNormCeiling = filter === 'warm-book' ? 242 : isAntiGlare || filter === 'magic' ? 254 : 252;
    const paperTargetR = filter === 'warm-book' ? 248 : filter === 'magic' || isAntiGlare ? 255 : 254;
    const paperTargetG = filter === 'warm-book' ? 243 : filter === 'magic' || isAntiGlare ? 255 : 254;
    const paperTargetB = filter === 'warm-book' ? 231 : filter === 'magic' || isAntiGlare ? 255 : 254;
    const gainCap = (isAntiGlare ? 4.6 : 4.4) + coloredPaperFactor * 0.65;

    const whiteKneeStart =
      filter === 'magic'
        ? 192
        : isAntiGlare
        ? 194
        : filter === 'flat-clean'
        ? 196
        : filter === 'stamp-sign'
        ? 196
        : filter === 'whiten'
        ? 198
        : filter === 'gray-clean'
        ? 196
        : filter === 'warm-book'
        ? 202
        : 216;

    // Selective ink-depth gamma (> 1.0 deepens ALL printed text & Vietnamese diacritics while keeping paper spotless!)
    const inkGamma =
      isAntiGlare
        ? 1.88
        : filter === 'magic'
        ? 1.78
        : filter === 'stamp-sign'
        ? 1.72
        : filter === 'flat-clean'
        ? 1.66
        : filter === 'gray-clean'
        ? 1.68
        : filter === 'whiten'
        ? 1.6
        : filter === 'warm-book'
        ? 1.48
        : 1.42;

    const colorVib =
      filter === 'magic'
        ? 1.36
        : isAntiGlare
        ? 1.32
        : filter === 'stamp-sign'
        ? 1.26
        : filter === 'vivid-doc'
        ? 1.16
        : filter === 'flat-clean'
        ? 1.08
        : filter === 'whiten'
        ? 1.06
        : 1.0;

    for (let y = 0; y < h; y++) {
      const ny = (y + 0.5) * invH;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const nx = (x + 0.5) * invW;
        const p = (row + x) * 4;

        const origR = data[p];
        const origG = data[p + 1];
        const origB = data[p + 2];

        // Sample silky-smooth local paper illumination (both RGB white balance & luminance)
        const locR = sampleFieldBilinear(field.bgR, field.gw, field.gh, nx, ny);
        const locG = sampleFieldBilinear(field.bgG, field.gw, field.gh, nx, ny);
        const locB = sampleFieldBilinear(field.bgB, field.gw, field.gh, nx, ny);
        const locL = sampleFieldBilinear(field.bgLuma, field.gw, field.gh, nx, ny);

        // Blend between luminance leveling and per-channel white-balance (automatically strong on colored paper!)
        const targetR = locL * (1 - wbStrength) + locR * wbStrength;
        const targetG = locL * (1 - wbStrength) + locG * wbStrength;
        const targetB = locL * (1 - wbStrength) + locB * wbStrength;

        // Equalize local paper background to crisp bright white (~252-254)
        const gainR = Math.min(gainCap, paperNormCeiling / Math.max(26, targetR));
        const gainG = Math.min(gainCap, paperNormCeiling / Math.max(26, targetG));
        const gainB = Math.min(gainCap, paperNormCeiling / Math.max(26, targetB));

        let r = origR * (1 - levelStrength + levelStrength * gainR);
        let g = origG * (1 - levelStrength + levelStrength * gainG);
        let b = origB * (1 - levelStrength + levelStrength * gainB);

        // === PLASTIC SLEEVE ANTI-GLARE VEIL SUBTRACTION & BLACK-POINT RECOVERY ===
        // Glossy plastic sleeves add specular white reflection (+V) over ink, turning black text
        // into washed-out pale gray & fading red/blue stamps. Subtracting the local additive veil
        // restores crisp black text & rich stamp colors while leaving clean paper regions spotless!
        if (isAntiGlare) {
          const locMin = sampleFieldBilinear(field.minLuma, field.gw, field.gh, nx, ny);
          const localRange = Math.max(0, locL - locMin);
          const normMin = (locMin / Math.max(42, locL)) * paperNormCeiling;
          // Only activate dehazing in regions that actually contain washed-out ink/stamps under haze
          const glareW =
            smoothstep(42, 108, normMin) * smoothstep(10, 28, localRange);
          if (glareW > 0.005) {
            const veil = Math.min(136, (normMin - 26) * 0.78) * glareW;
            const denom = Math.max(76, paperNormCeiling - veil);
            const invScale = paperNormCeiling / denom;
            r = Math.max(0, (r - veil) * invScale);
            g = Math.max(0, (g - veil) * invScale);
            b = Math.max(0, (b - veil) * invScale);
          }
        }

        // Clean Grayscale mode (deep rich ink + spotless bright white paper)
        if (filter === 'gray-clean') {
          let gray = 0.299 * r + 0.587 * g + 0.114 * b;
          const u = Math.max(0, Math.min(1, gray / paperNormCeiling));
          gray = Math.pow(u, inkGamma) * paperNormCeiling;
          const lift = smoothstep(whiteKneeStart, 244, gray);
          gray = gray + (paperTargetR - gray) * lift;
          if (brightness !== 0 || contrast !== 0) {
            gray = cFactor * (gray - 128) + 128 + brightOffset;
          }
          const out = clampByte(gray);
          data[p] = data[p + 1] = data[p + 2] = out;
          continue;
        }

        // Measure chromaticity AFTER paper white-balancing (& plastic glare subtraction):
        // Colored paper background now has near-zero chroma, while blue pens & red stamps stay vivid!
        const nrClamp = clampByte(r);
        const ngClamp = clampByte(g);
        const nbClamp = clampByte(b);
        const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
        const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
        const chroma = maxC - minC;
        const luma = 0.299 * r + 0.587 * g + 0.114 * b;

        const stampInk =
          filter === 'stamp-sign' || filter === 'magic' || isAntiGlare
            ? classifyBlueRedInk(nrClamp, ngClamp, nbClamp, isAntiGlare ? 76 : 70)
            : null;

        // On colored paper, raise chroma gate slightly so residual tinted grain still whitens cleanly
        const chromaLo = 14 + coloredPaperFactor * 8;
        const chromaHi = 46 + coloredPaperFactor * 12;
        let colorMask = smoothstep(chromaLo, chromaHi, chroma);
        if (stampInk) {
          colorMask = Math.max(colorMask, Math.min(1, (stampInk.blue + stampInk.red) * 1.15));
        }

        // Selective Ink & Text Deepening Curve anchored at paperNormCeiling:
        // Deepens faint strokes, printed text, and table lines while keeping paper pure white!
        const uNorm = Math.max(0, Math.min(1, luma / paperNormCeiling));
        if (uNorm < 0.96 && luma > 0.5) {
          // Slightly gentler gamma on vivid photos/stamps so colors stay rich rather than muddy
          const effGamma = 1 + (inkGamma - 1) * (1 - colorMask * 0.42);
          const targetLuma = Math.pow(uNorm, effGamma) * paperNormCeiling;
          const inkScale = targetLuma / luma;
          r *= inkScale;
          g *= inkScale;
          b *= inkScale;

          // Neutralize subtle residual tint on dark neutral printed text (black text stays crisp laser-black!)
          if ((coloredPaperFactor > 0.08 || isAntiGlare || filter === 'magic') && colorMask < 0.32) {
            const neutralStr =
              isAntiGlare || filter === 'magic' ? 0.58 : 0.55 * coloredPaperFactor;
            const darkNeutralW =
              (1 - colorMask / 0.32) * (1 - smoothstep(115, 200, targetLuma)) * neutralStr;
            r = r + (targetLuma - r) * darkNeutralW;
            g = g + (targetLuma - g) * darkNeutralW;
            b = b + (targetLuma - b) * darkNeutralW;
          }
        }

        // Smooth paper-whitening shoulder -> clean, spotless white paper (~254-255) with zero gray cast!
        const postLuma = 0.299 * r + 0.587 * g + 0.114 * b;
        const paperMask = (1 - colorMask * 0.94) * smoothstep(whiteKneeStart, 244, postLuma);
        if (paperMask > 0.001) {
          r = r + (paperTargetR - r) * paperMask;
          g = g + (paperTargetG - g) * paperMask;
          b = b + (paperTargetB - b) * paperMask;
        }

        // Vivid, natural color richness on genuine colored ink (red stamps / blue signatures / charts)
        if (colorVib > 1.005 && colorMask > 0.01) {
          const curL = 0.299 * r + 0.587 * g + 0.114 * b;
          const vib = 1 + (colorVib - 1) * colorMask;
          r = curL + (r - curL) * vib;
          g = curL + (g - curL) * vib;
          b = curL + (b - curL) * vib;

          // Deepen faint red stamps & blue signatures in stamp-sign, Magic Color Pro & Anti-Glare modes
          if (stampInk) {
            const boostScale = filter === 'stamp-sign' ? 1.0 : isAntiGlare ? 0.92 : 0.72;
            if (stampInk.red > 0.01) {
              const rw = stampInk.red * boostScale;
              r = r + (206 - r) * (0.32 * rw);
              g *= 1 - 0.28 * rw;
              b *= 1 - 0.28 * rw;
            }
            if (stampInk.blue > 0.01) {
              const bw = stampInk.blue * boostScale;
              r *= 1 - 0.32 * bw;
              g *= 1 - 0.18 * bw;
              b = b + (190 - b) * (0.26 * bw);
            }
          }
        }

        if (filter === 'warm-book') {
          r *= 0.996;
          g *= 0.985;
          b *= 0.955;
        }

        if (brightness !== 0 || contrast !== 0) {
          r = cFactor * (r - 128) + 128 + brightOffset;
          g = cFactor * (g - 128) + 128 + brightOffset;
          b = cFactor * (b - 128) + 128 + brightOffset;
        }

        data[p] = clampByte(r);
        data[p + 1] = clampByte(g);
        data[p + 2] = clampByte(b);
      }
    }
    // Sweep away any residual cloudy palm/phone shadow patches on blank paper while protecting thin text & signatures
    if (filter !== 'warm-book' && filter !== 'vivid-doc') {
      applyTextSafeStainCleanup(
        data,
        w,
        h,
        filter === 'magic' || isAntiGlare ? 0.94 : 0.86,
        paperTargetR
      );
    }
    return imageData;
  }

  // === SELECTIVE BLUE HANDWRITING & RED STAMP SCAN LAYER ('ink-layer') ===
  // Spotless bright white paper + deep crisp black printed text + independently toggleable
  // blue handwriting/signature ink layer & red official stamp layer!
  if (filter === 'ink-layer') {
    const field = estimateIlluminationField(data, w, h);
    const layer: InkLayerOptions = { ...DEFAULT_INK_LAYER, ...(inkLayer || {}) };
    const sens = (Math.max(0, Math.min(100, layer.sensitivity)) - 50) / 50;
    const bwCut = 196 + contrast * 0.55 - brightOffset * 0.35;
    const bwRamp = 24;
    const blackFloor = 6;
    const paperWhite = 254;

    for (let y = 0; y < h; y++) {
      const ny = (y + 0.5) * invH;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const nx = (x + 0.5) * invW;
        const p = (row + x) * 4;

        const origR = data[p];
        const origG = data[p + 1];
        const origB = data[p + 2];

        const locR = sampleFieldBilinear(field.bgR, field.gw, field.gh, nx, ny);
        const locG = sampleFieldBilinear(field.bgG, field.gw, field.gh, nx, ny);
        const locB = sampleFieldBilinear(field.bgB, field.gw, field.gh, nx, ny);

        // Full local per-channel paper white-balance (handles heavy shadows & colored paper!)
        const gainR = Math.min(4.4, 254 / Math.max(26, locR));
        const gainG = Math.min(4.4, 254 / Math.max(26, locG));
        const gainB = Math.min(4.4, 254 / Math.max(26, locB));

        const nr = clampByte(origR * gainR);
        const ng = clampByte(origG * gainG);
        const nb = clampByte(origB * gainB);
        const luma = 0.299 * nr + 0.587 * ng + 0.114 * nb;

        const { blue, red, inkDepth } = classifyBlueRedInk(nr, ng, nb, layer.sensitivity);

        // Base layer: deep anti-aliased black text on spotless white paper
        let baseVal = paperWhite;
        if (layer.keepBlack) {
          const t = smoothstep(bwCut - bwRamp, bwCut + bwRamp, luma);
          baseVal = blackFloor + t * (paperWhite - blackFloor);
        }

        let outR = baseVal;
        let outG = baseVal;
        let outB = baseVal;

        // Blue Handwriting / Signature Layer
        if (blue > 0.004) {
          if (layer.keepBlue) {
            const bDens = Math.min(
              1,
              smoothstep(0.05, 0.68, inkDepth) * (1.04 + sens * 0.28) + blue * 0.14
            );
            const targetR = paperWhite + (12 - paperWhite) * bDens;
            const targetG = paperWhite + (58 - paperWhite) * bDens;
            const targetB = paperWhite + (176 - paperWhite) * bDens;
            const mixR = targetR * 0.74 + nr * 0.26;
            const mixG = targetG * 0.74 + ng * 0.26;
            const mixB = targetB * 0.74 + Math.min(242, nb * 1.02) * 0.26;
            const wBlue = smoothstep(0.03, 0.6, blue);
            outR = outR + (mixR - outR) * wBlue;
            outG = outG + (mixG - outG) * wBlue;
            outB = outB + (mixB - outB) * wBlue;
          } else {
            const wErase = smoothstep(0.09, 0.45, blue);
            outR = outR + (paperWhite - outR) * wErase;
            outG = outG + (paperWhite - outG) * wErase;
            outB = outB + (paperWhite - outB) * wErase;
          }
        }

        // Red Official Stamp Layer
        if (red > 0.004) {
          if (layer.keepRed) {
            const rDens = Math.min(
              1,
              smoothstep(0.05, 0.64, inkDepth) * (1.06 + sens * 0.28) + red * 0.16
            );
            const targetR = paperWhite + (198 - paperWhite) * rDens;
            const targetG = paperWhite + (18 - paperWhite) * rDens;
            const targetB = paperWhite + (28 - paperWhite) * rDens;
            const mixR = targetR * 0.76 + Math.min(242, nr * 1.02) * 0.24;
            const mixG = targetG * 0.76 + ng * 0.24;
            const mixB = targetB * 0.76 + nb * 0.24;
            let wRed = smoothstep(0.03, 0.58, red);
            if (layer.keepBlack && luma < 78) {
              wRed *= 0.38 + 0.62 * smoothstep(28, 78, luma);
            }
            outR = outR + (mixR - outR) * wRed;
            outG = outG + (mixG - outG) * wRed;
            outB = outB + (mixB - outB) * wRed;
          } else {
            const wErase = smoothstep(0.09, 0.45, red);
            outR = outR + (paperWhite - outR) * wErase;
            outG = outG + (paperWhite - outG) * wErase;
            outB = outB + (paperWhite - outB) * wErase;
          }
        }

        if (brightness !== 0 || contrast !== 0) {
          outR = cFactor * (outR - 128) + 128 + brightOffset;
          outG = cFactor * (outG - 128) + 128 + brightOffset;
          outB = cFactor * (outB - 128) + 128 + brightOffset;
        }

        data[p] = clampByte(outR);
        data[p + 1] = clampByte(outG);
        data[p + 2] = clampByte(outB);
      }
    }
    applyTextSafeStainCleanup(data, w, h, 0.92, paperWhite);
    return imageData;
  }

  // === SHADOW-FREE BLACK & WHITE (bw, bw-eco, bw-bold) using smooth full-page field ===
  if (filter === 'bw' || filter === 'bw-eco' || filter === 'bw-bold') {
    const field = estimateIlluminationField(data, w, h);

    const cutCenter =
      filter === 'bw-eco' ? 180 : filter === 'bw-bold' ? 212 : 198;
    const adjustedCut = cutCenter + contrast * 0.6 - brightOffset * 0.4;
    const rampHalf = filter === 'bw-bold' ? 17 : filter === 'bw-eco' ? 21 : 22;
    const inkFloor = filter === 'bw-eco' ? 20 : filter === 'bw-bold' ? 2 : 6;
    const paperCeiling = 254;

    for (let y = 0; y < h; y++) {
      const ny = (y + 0.5) * invH;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        const nx = (x + 0.5) * invW;
        const p = (row + x) * 4;
        // Per-channel paper-relative luminance ensures dark text on colored/shadowed paper separates cleanly!
        const locR = sampleFieldBilinear(field.bgR, field.gw, field.gh, nx, ny);
        const locG = sampleFieldBilinear(field.bgG, field.gw, field.gh, nx, ny);
        const locB = sampleFieldBilinear(field.bgB, field.gw, field.gh, nx, ny);
        const normR = Math.min(255, (data[p] / Math.max(26, locR)) * 254);
        const normG = Math.min(255, (data[p + 1] / Math.max(26, locG)) * 254);
        const normB = Math.min(255, (data[p + 2] / Math.max(26, locB)) * 254);
        const norm = 0.299 * normR + 0.587 * normG + 0.114 * normB;

        const t = smoothstep(adjustedCut - rampHalf, adjustedCut + rampHalf, norm);
        const out = clampByte(inkFloor + t * (paperCeiling - inkFloor));
        data[p] = data[p + 1] = data[p + 2] = out;
      }
    }
    applyTextSafeStainCleanup(data, w, h, 0.94, paperCeiling);
    return imageData;
  }

  // === LIGHTEN / GRAYSCALE / ORIGINAL ===
  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];

    if (filter === 'lighten') {
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const u = Math.max(0, Math.min(1, l / 254));
      // Gently lift midtones while deepening dark text up to pure clean white
      const targetL = l < 130 ? Math.pow(u, 1.24) * 254 : Math.pow(u, 0.84) * 254;
      const sc = l > 1 ? targetL / l : 1;
      r = Math.min(254, r * sc);
      g = Math.min(254, g * sc);
      b = Math.min(254, b * sc);
    } else if (filter === 'grayscale') {
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      const u = Math.max(0, Math.min(1, gray / 254));
      const deepened = Math.pow(u, 1.44) * 254;
      r = g = b = deepened;
    }

    if (brightness !== 0 || contrast !== 0) {
      r = cFactor * (r - 128) + 128 + brightOffset;
      g = cFactor * (g - 128) + 128 + brightOffset;
      b = cFactor * (b - 128) + 128 + brightOffset;
    }

    data[i] = clampByte(r);
    data[i + 1] = clampByte(g);
    data[i + 2] = clampByte(b);
  }

  return imageData;
}

/**
 * Generates fast live mini-preview thumbnails of the user's current scanned page
 * across all requested FilterPresets.
 */
export async function generateFilterThumbnails(options: {
  originalDataUrl: string;
  corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
  rotation: number;
  presets: FilterPreset[];
  inkLayer?: InkLayerOptions;
}): Promise<Record<FilterPreset, string>> {
  const base = await processScanPage({
    originalDataUrl: options.originalDataUrl,
    corners: options.corners,
    filter: 'original',
    brightness: 0,
    contrast: 0,
    sharpness: 0,
    rotation: options.rotation,
    maxDimension: 180,
  });

  const img = await loadImageFromUrl(base.dataUrl);
  const w = img.width;
  const h = img.height;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return {} as Record<FilterPreset, string>;

  ctx.drawImage(img, 0, 0, w, h);
  const cleanPixels = ctx.getImageData(0, 0, w, h).data;

  const out = {} as Record<FilterPreset, string>;
  for (const preset of options.presets) {
    if (preset === 'original') {
      out[preset] = base.dataUrl;
      continue;
    }
    const copy = new ImageData(new Uint8ClampedArray(cleanPixels), w, h);
    applyDocumentFilter(copy, preset, 0, 0, options.inkLayer);
    ctx.putImageData(copy, 0, 0);
    out[preset] = canvas.toDataURL('image/jpeg', 0.82);
  }
  return out;
}

/**
 * Text-Aware 300-DPI Stroke Reconstruction & Multi-Scale Deconvolution Sharpening:
 * Detects active text/table/signature regions via local contrast span, steepens soft mobile-camera
 * stroke edges into razor-crisp laser print while keeping clean white paper 100% halo- and noise-free.
 */
export function applyAdaptiveSharpen(imageData: ImageData, amount: number): ImageData {
  if (amount <= 0.02) return imageData;
  applyTextStrokeSuperResSharpen(imageData.data, imageData.width, imageData.height, amount);
  return imageData;
}

/**
 * CamScanner-style Magic Eraser (Finger, Binder Hole & Stain Removal):
 * Samples the clean bright surrounding paper tone around each user brush stroke
 * and softly blends out thumbs, shadow corners, binder holes, or stray stains.
 */
function applyEraseStrokesToCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  strokes: ScanEraseStroke[]
): void {
  if (!strokes || strokes.length === 0) return;
  const minSide = Math.min(w, h);
  const imgData = ctx.getImageData(0, 0, w, h).data;

  const samplePaperColorNear = (cx: number, cy: number, radPx: number): string => {
    const rSamples: number[] = [];
    const gSamples: number[] = [];
    const bSamples: number[] = [];
    const ringR1 = Math.max(8, radPx * 1.35);
    const ringR2 = Math.max(16, radPx * 2.15);
    for (let k = 0; k < 24; k++) {
      const ang = (k / 24) * Math.PI * 2;
      for (const rr of [ringR1, ringR2]) {
        const sx = Math.round(cx + Math.cos(ang) * rr);
        const sy = Math.round(cy + Math.sin(ang) * rr);
        if (sx >= 1 && sx < w - 1 && sy >= 1 && sy < h - 1) {
          const p = (sy * w + sx) * 4;
          rSamples.push(imgData[p]);
          gSamples.push(imgData[p + 1]);
          bSamples.push(imgData[p + 2]);
        }
      }
    }
    if (rSamples.length < 4) return '#FFFFFF';
    rSamples.sort((a, b) => a - b);
    gSamples.sort((a, b) => a - b);
    bSamples.sort((a, b) => a - b);
    // 78th percentile picks clean bright paper tone (ignoring nearby ink strokes or thumb skin)
    const idx = Math.min(rSamples.length - 1, Math.floor(rSamples.length * 0.78));
    return `rgb(${rSamples[idx]}, ${gSamples[idx]}, ${bSamples[idx]})`;
  };

  for (const stroke of strokes) {
    if (!stroke.points || stroke.points.length === 0) continue;
    const radPx = Math.max(6, Math.round(stroke.radius * minSide));
    const midPt = stroke.points[Math.floor(stroke.points.length / 2)];
    const fillCol = samplePaperColorNear(midPt.x * w, midPt.y * h, radPx);

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = fillCol;
    ctx.fillStyle = fillCol;
    ctx.shadowColor = fillCol;
    ctx.shadowBlur = Math.max(3, Math.round(radPx * 0.25));

    if (stroke.points.length === 1) {
      const pt = stroke.points[0];
      ctx.beginPath();
      ctx.arc(pt.x * w, pt.y * h, radPx, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.lineWidth = radPx * 2;
      ctx.beginPath();
      ctx.moveTo(stroke.points[0].x * w, stroke.points[0].y * h);
      for (let i = 1; i < stroke.points.length; i++) {
        ctx.lineTo(stroke.points[i].x * w, stroke.points[i].y * h);
      }
      ctx.stroke();
    }
    ctx.restore();
  }
}

// Perspective aspect estimation lives in ./scanner/geometry.ts (estimateTrueRectAspect)

/**
 * Post-Warp Smart Border Rim Trimmer + Smart Curved Edge-Bleed Cleanup:
 * 1) Scans up to 5.5% inward from each of the 4 edges on the straightened scan to crop away
 *    any leftover dark desk / shadow / foreign-color strips while NEVER clipping printed text.
 * 2) Flood-cleans tiny curled-corner / bowed-edge desk slivers (<= 2.6% deep touching the rim)
 *    smoothly into the clean interior paper color so zero dark triangles remain at edges!
 */
function trimAndCleanPostWarpBorders(sourceCanvas: HTMLCanvasElement): HTMLCanvasElement {
  const w = sourceCanvas.width;
  const h = sourceCanvas.height;
  if (w < 160 || h < 160) return sourceCanvas;
  const ctx = sourceCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return sourceCanvas;

  const imgData = ctx.getImageData(0, 0, w, h);
  const data = imgData.data;

  // 1) Measure true clean-paper reference RGB & luminance from central 16%..84% body (78th percentile)
  const samples: { l: number; r: number; g: number; b: number }[] = [];
  const stepX = Math.max(4, Math.floor((w * 0.68) / 36));
  const stepY = Math.max(4, Math.floor((h * 0.68) / 36));
  for (let y = Math.floor(h * 0.16); y < Math.floor(h * 0.84); y += stepY) {
    for (let x = Math.floor(w * 0.16); x < Math.floor(w * 0.84); x += stepX) {
      const p = (y * w + x) * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      samples.push({ l, r, g, b });
    }
  }
  if (samples.length < 20) return sourceCanvas;
  samples.sort((a, b) => a.l - b.l);
  const refIdx = Math.floor(samples.length * 0.78);
  const ref = samples[refIdx];
  const paperL = ref.l;
  const paperR = ref.r;
  const paperG = ref.g;
  const paperB = ref.b;

  // If the scanned sheet itself is very dark (e.g. blackboard/dark card), skip white-paper rim trim
  if (paperL < 95) return sourceCanvas;

  const isForeignPixel = (p: number): boolean => {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const darkerBy = paperL - l;
    const chromaDist =
      (Math.abs(r - paperR) + Math.abs(g - paperG) + Math.abs(b - paperB)) / 3;
    return darkerBy > 26 || (chromaDist > 28 && Math.abs(r - b - (paperR - paperB)) > 20);
  };

  const isCleanPaperPixel = (p: number): boolean => {
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const diffL = Math.abs(l - paperL);
    const chromaDist =
      (Math.abs(r - paperR) + Math.abs(g - paperG) + Math.abs(b - paperB)) / 3;
    return diffL <= 24 && chromaDist <= 22;
  };

  // 2) Scan each of the 4 sides inward up to 5.5% to detect contiguous foreign outer strips
  const maxTrimY = Math.min(120, Math.floor(h * 0.055));
  const maxTrimX = Math.min(120, Math.floor(w * 0.055));
  const xSampleStep = Math.max(1, Math.floor(w / 180));
  const ySampleStep = Math.max(1, Math.floor(h / 180));

  const isForeignRow = (y: number): boolean => {
    let foreign = 0;
    let clean = 0;
    let total = 0;
    let lSum = 0;
    const x0 = Math.floor(w * 0.06);
    const x1 = Math.ceil(w * 0.94);
    for (let x = x0; x < x1; x += xSampleStep) {
      const p = (y * w + x) * 4;
      if (isForeignPixel(p)) foreign++;
      if (isCleanPaperPixel(p)) clean++;
      lSum += 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      total++;
    }
    if (total === 0) return false;
    const fFrac = foreign / total;
    const cFrac = clean / total;
    const meanL = lSum / total;
    // Printed text lines still have >= 65% clean white paper pixels!
    // Foreign desk/shadow rims have low cleanPaperRatio (< 0.42) & high foreign/darkness.
    return (fFrac >= 0.48 && cFrac <= 0.4) || (meanL < paperL - 24 && cFrac <= 0.44);
  };

  const isForeignCol = (x: number): boolean => {
    let foreign = 0;
    let clean = 0;
    let total = 0;
    let lSum = 0;
    const y0 = Math.floor(h * 0.06);
    const y1 = Math.ceil(h * 0.94);
    for (let y = y0; y < y1; y += ySampleStep) {
      const p = (y * w + x) * 4;
      if (isForeignPixel(p)) foreign++;
      if (isCleanPaperPixel(p)) clean++;
      lSum += 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      total++;
    }
    if (total === 0) return false;
    const fFrac = foreign / total;
    const cFrac = clean / total;
    const meanL = lSum / total;
    return (fFrac >= 0.48 && cFrac <= 0.4) || (meanL < paperL - 24 && cFrac <= 0.44);
  };

  const scanSideTrim = (maxD: number, checkFn: (d: number) => boolean): number => {
    let lastBad = -1;
    let consecutiveClean = 0;
    for (let d = 0; d < maxD; d++) {
      if (checkFn(d)) {
        lastBad = d;
        consecutiveClean = 0;
      } else {
        consecutiveClean++;
        if (consecutiveClean >= 3) break;
      }
    }
    if (lastBad < 0) return 0;
    // Add 2px clean safety shave right past the dark rim transition
    return Math.min(maxD, lastBad + 2);
  };

  const trimT = scanSideTrim(maxTrimY, (d) => isForeignRow(d));
  const trimB = scanSideTrim(maxTrimY, (d) => isForeignRow(h - 1 - d));
  const trimL = scanSideTrim(maxTrimX, (d) => isForeignCol(d));
  const trimR = scanSideTrim(maxTrimX, (d) => isForeignCol(w - 1 - d));

  let workCanvas = sourceCanvas;
  if (trimT > 0 || trimB > 0 || trimL > 0 || trimR > 0) {
    const nw = Math.max(80, w - trimL - trimR);
    const nh = Math.max(80, h - trimT - trimB);
    const trimmed = document.createElement('canvas');
    trimmed.width = nw;
    trimmed.height = nh;
    const tCtx = trimmed.getContext('2d', { willReadFrequently: true });
    if (tCtx) {
      tCtx.drawImage(sourceCanvas, trimL, trimT, nw, nh, 0, 0, nw, nh);
      workCanvas = trimmed;
    }
  }

  // 3) Smart Edge-Bleed Cleanup (Curved-Paper / Curled-Corner Desk Sliver Removal):
  // Flood-fills inward ONLY from foreign pixels touching the 4 outer edges, strictly capped
  // at 2.6% depth so curled dark corner triangles vanish cleanly into paper tone without touching text!
  const cw = workCanvas.width;
  const ch = workCanvas.height;
  const wCtx = workCanvas.getContext('2d', { willReadFrequently: true });
  if (!wCtx) return workCanvas;
  const cImg = wCtx.getImageData(0, 0, cw, ch);
  const cd = cImg.data;

  const maxBand = Math.max(6, Math.min(48, Math.round(Math.min(cw, ch) * 0.026)));
  const visited = new Uint8Array(cw * ch);
  const queue = new Int32Array(cw * ch);
  let qHead = 0;
  let qTail = 0;

  const isEdgeForeign = (idx: number): boolean => {
    const p = idx * 4;
    const r = cd[p];
    const g = cd[p + 1];
    const b = cd[p + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const darker = paperL - l;
    const cDist = (Math.abs(r - paperR) + Math.abs(g - paperG) + Math.abs(b - paperB)) / 3;
    const pixChroma = Math.max(r, g, b) - Math.min(r, g, b);
    const paperChroma = Math.max(paperR, paperG, paperB) - Math.min(paperR, paperG, paperB);
    const chromaShift = Math.abs(pixChroma - paperChroma) + Math.abs(r - b - (paperR - paperB)) * 0.6;
    // Strict foreign-desk guard: ignore soft neutral gray shadows on paper (let illumination leveling
    // & stain cleanup whiten them smoothly instead of creating jagged white cut-out patches at page rims!)
    return darker > 68 || (cDist > 38 && chromaShift > 24);
  };

  const trySeed = (x: number, y: number) => {
    const idx = y * cw + x;
    if (visited[idx]) return;
    if (isEdgeForeign(idx)) {
      visited[idx] = 1;
      queue[qTail++] = idx;
    }
  };

  for (let x = 0; x < cw; x++) {
    trySeed(x, 0);
    trySeed(x, ch - 1);
  }
  for (let y = 1; y < ch - 1; y++) {
    trySeed(0, y);
    trySeed(cw - 1, y);
  }

  while (qHead < qTail) {
    const cur = queue[qHead++];
    const cx = cur % cw;
    const cy = (cur / cw) | 0;
    const tryNext = (nx: number, ny: number) => {
      if (nx < 0 || nx >= cw || ny < 0 || ny >= ch) return;
      const distToRim = Math.min(nx, cw - 1 - nx, ny, ch - 1 - ny);
      if (distToRim > maxBand) return;
      const nIdx = ny * cw + nx;
      if (visited[nIdx]) return;
      if (isEdgeForeign(nIdx)) {
        visited[nIdx] = 1;
        queue[qTail++] = nIdx;
      }
    };
    tryNext(cx - 1, cy);
    tryNext(cx + 1, cy);
    tryNext(cx, cy - 1);
    tryNext(cx, cy + 1);
  }

  // Only replace if edge-bleed region is a realistic thin rim (< 2.4% of page area)
  if (qTail > 0 && qTail < cw * ch * 0.024) {
    const fillR = clampByte(Math.min(255, paperR + 8));
    const fillG = clampByte(Math.min(255, paperG + 8));
    const fillB = clampByte(Math.min(255, paperB + 8));
    for (let i = 0; i < qTail; i++) {
      const p = queue[i] * 4;
      cd[p] = fillR;
      cd[p + 1] = fillG;
      cd[p + 2] = fillB;
    }
    // 1px soft feather around cleaned edge-bleed boundary for zero jagged transitions
    for (let i = 0; i < qTail; i++) {
      const idx = queue[i];
      const cx = idx % cw;
      const cy = (idx / cw) | 0;
      const neighbors = [
        cx > 0 ? idx - 1 : -1,
        cx < cw - 1 ? idx + 1 : -1,
        cy > 0 ? idx - cw : -1,
        cy < ch - 1 ? idx + cw : -1,
      ];
      for (const nIdx of neighbors) {
        if (nIdx >= 0 && !visited[nIdx]) {
          const np = nIdx * 4;
          cd[np] = clampByte(cd[np] * 0.45 + fillR * 0.55);
          cd[np + 1] = clampByte(cd[np + 1] * 0.45 + fillG * 0.55);
          cd[np + 2] = clampByte(cd[np + 2] * 0.45 + fillB * 0.55);
        }
      }
    }
    wCtx.putImageData(cImg, 0, 0);
  }

  return workCanvas;
}

export async function processScanPage(options: {
  originalDataUrl: string;
  corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
  filter: FilterPreset;
  inkLayer?: InkLayerOptions;
  brightness: number;
  contrast: number;
  sharpness?: number; // 0..100 (default 68 — razor-crisp 300-DPI document text)
  rotation: number;
  skewAngle?: number; // fine deskew in degrees (-8..+8)
  eraseStrokes?: ScanEraseStroke[];
  autoTrimBorder?: boolean; // default true — smart post-warp foreign rim trim + curved edge cleanup
  aspectPreset?: ScanAspectPreset; // default 'auto' (perspective-corrected ratio) or any of 12 named paper sizes
  detectionMode?: ScanDetectionMode; // 'document' vs 'screen' (protects dark slide/bezel borders)
  autoDenoise?: boolean; // optional bilateral edge-preserving denoising before filtering/sharpening
  maxDimension?: number;
}): Promise<{ dataUrl: string; width: number; height: number }> {
  const {
    originalDataUrl,
    corners,
    filter,
    inkLayer,
    brightness,
    contrast,
    sharpness = 68,
    rotation,
    skewAngle = 0,
    eraseStrokes,
    autoTrimBorder = true,
    aspectPreset = 'auto',
    detectionMode = 'document',
    autoDenoise = false,
    maxDimension = 3200,
  } = options;

  const img = await loadImageFromUrl(originalDataUrl);

  const fullFrame = isFullFrameCorners(corners);
  const srcMax = fullFrame ? maxDimension : Math.min(4096, Math.max(maxDimension * 1.4, 3800));
  const rawMaxSide = Math.max(img.width, img.height, 1);
  // For full-frame low-res camera frames, gently super-sample up toward ~2400px before text sharpening
  let srcScale = Math.min(1, srcMax / rawMaxSide);
  if (fullFrame && maxDimension >= 1800 && rawMaxSide < 2400) {
    srcScale = Math.min(1.8, Math.min(maxDimension, 2400) / rawMaxSide);
  }
  const srcW = Math.max(1, Math.round(img.width * srcScale));
  const srcH = Math.max(1, Math.round(img.height * srcScale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = srcW;
  srcCanvas.height = srcH;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!srcCtx) throw new Error('Canvas context unavailable');
  srcCtx.imageSmoothingEnabled = true;
  srcCtx.imageSmoothingQuality = 'high';
  srcCtx.drawImage(img, 0, 0, srcW, srcH);

  let warpedCanvas: HTMLCanvasElement;

  if (fullFrame) {
    warpedCanvas = srcCanvas;
  } else {
    const srcData = srcCtx.getImageData(0, 0, srcW, srcH).data;
    const warped = warpPerspectiveRgba(srcData, srcW, srcH, {
      corners,
      aspectPreset,
      detectionMode,
      maxDimension,
      useBicubic: maxDimension > 300,
    });

    warpedCanvas = document.createElement('canvas');
    warpedCanvas.width = warped.width;
    warpedCanvas.height = warped.height;
    const warpCtx = warpedCanvas.getContext('2d');
    if (!warpCtx) throw new Error('Canvas context unavailable');
    const dstImgData = warpCtx.createImageData(warped.width, warped.height);
    dstImgData.data.set(warped.data);
    warpCtx.putImageData(dstImgData, 0, 0);

    // Post-Warp Smart Foreign Border Trimmer + Curved Edge-Bleed Cleanup
    // Disabled automatically in Screen Mode so dark-theme presentation slides never get trimmed!
    if (autoTrimBorder && detectionMode !== 'screen' && filter !== 'screen-enhance' && maxDimension > 300) {
      warpedCanvas = trimAndCleanPostWarpBorders(warpedCanvas);
    }
  }

  // Apply optional edge-preserving denoise + document/screen filter + 300-DPI text-aware stroke reconstruction
  const sharpenFactor =
    maxDimension <= 300
      ? 0
      : filter === 'original'
      ? Math.max(0, (sharpness - 20) / 80) * 0.96
      : filter === 'denoise'
      ? (sharpness / 100) * 0.65
      : filter === 'anti-glare'
      ? (sharpness / 100) * 1.85
      : (sharpness / 100) * 1.62;

  if (
    autoDenoise ||
    filter !== 'original' ||
    brightness !== 0 ||
    contrast !== 0 ||
    sharpenFactor > 0.02
  ) {
    const ctx = warpedCanvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      const imgData = ctx.getImageData(0, 0, warpedCanvas.width, warpedCanvas.height);
      if (autoDenoise && filter !== 'denoise' && maxDimension > 300) {
        applyEdgePreservingDenoise(imgData.data, imgData.width, imgData.height, 0.55);
      }
      if (filter !== 'original' || brightness !== 0 || contrast !== 0) {
        applyDocumentFilter(imgData, filter, brightness, contrast, inkLayer);
      }
      if (sharpenFactor > 0.02) {
        applyAdaptiveSharpen(imgData, sharpenFactor);
      }
      ctx.putImageData(imgData, 0, 0);
    }
  }

  // Apply 90° rotation steps
  const normRot = ((rotation % 360) + 360) % 360;
  let finalCanvas = warpedCanvas;
  if (normRot !== 0) {
    const rotCanvas = document.createElement('canvas');
    const swap = normRot === 90 || normRot === 270;
    rotCanvas.width = swap ? warpedCanvas.height : warpedCanvas.width;
    rotCanvas.height = swap ? warpedCanvas.width : warpedCanvas.height;
    const rCtx = rotCanvas.getContext('2d');
    if (rCtx) {
      rCtx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
      rCtx.rotate((normRot * Math.PI) / 180);
      rCtx.drawImage(warpedCanvas, -warpedCanvas.width / 2, -warpedCanvas.height / 2);
    }
    finalCanvas = rotCanvas;
  }

  // Apply fine micro-deskew rotation (-8°..+8°) filling exposed corners with clean paper white
  if (Math.abs(skewAngle) >= 0.15) {
    const clampedSkew = Math.max(-8, Math.min(8, skewAngle));
    const deskewCanvas = document.createElement('canvas');
    deskewCanvas.width = finalCanvas.width;
    deskewCanvas.height = finalCanvas.height;
    const dCtx = deskewCanvas.getContext('2d');
    if (dCtx) {
      dCtx.fillStyle = filter === 'warm-book' ? '#F8F3E7' : '#FFFFFF';
      dCtx.fillRect(0, 0, deskewCanvas.width, deskewCanvas.height);
      dCtx.imageSmoothingEnabled = true;
      dCtx.imageSmoothingQuality = 'high';
      dCtx.translate(deskewCanvas.width / 2, deskewCanvas.height / 2);
      dCtx.rotate((clampedSkew * Math.PI) / 180);
      dCtx.drawImage(finalCanvas, -finalCanvas.width / 2, -finalCanvas.height / 2);
    }
    finalCanvas = deskewCanvas;
  }

  // Replay CamScanner-style Magic Eraser strokes (fingers, binder holes, stains) in final display space
  if (eraseStrokes && eraseStrokes.length > 0) {
    const eCtx = finalCanvas.getContext('2d', { willReadFrequently: true });
    if (eCtx) {
      applyEraseStrokesToCanvas(eCtx, finalCanvas.width, finalCanvas.height, eraseStrokes);
    }
  }

  return {
    dataUrl: finalCanvas.toDataURL('image/jpeg', 0.96),
    width: finalCanvas.width,
    height: finalCanvas.height,
  };
}

/**
 * Automatic Text-Line Micro-Deskew Detector (-6°..+6° in 0.25° steps):
 * Maximizes the variance of horizontal ink projection profiles so tilted text rows snap dead-level.
 */
export async function detectMicroSkewAngle(
  dataUrl: string
): Promise<{ angleDeg: number; confidence: number }> {
  const img = await loadImageFromUrl(dataUrl);
  const maxSide = 360;
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
  const w = Math.max(80, Math.round(img.width * scale));
  const h = Math.max(80, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { angleDeg: 0, confidence: 0 };
  ctx.drawImage(img, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;

  // Extract dark ink pixel coordinates inside inner 84% body (ignoring outer margin borders)
  const xs: number[] = [];
  const ys: number[] = [];
  const x0 = Math.floor(w * 0.08);
  const x1 = Math.ceil(w * 0.92);
  const y0 = Math.floor(h * 0.08);
  const y1 = Math.ceil(h * 0.92);
  const cx = w * 0.5;
  const cy = h * 0.5;

  for (let y = y0; y < y1; y += 2) {
    const row = y * w;
    for (let x = x0; x < x1; x += 2) {
      const p = (row + x) * 4;
      const lum = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      if (lum < 155) {
        xs.push(x - cx);
        ys.push(y - cy);
      }
    }
  }

  if (xs.length < 120) {
    return { angleDeg: 0, confidence: 0 };
  }

  const bins = new Int32Array(h + 40);
  const evalAngle = (deg: number): number => {
    bins.fill(0);
    const rad = (deg * Math.PI) / 180;
    const sn = Math.sin(rad);
    const cs = Math.cos(rad);
    const off = Math.floor(cy) + 20;
    for (let i = 0; i < xs.length; i++) {
      const ry = Math.round(xs[i] * sn + ys[i] * cs) + off;
      if (ry >= 0 && ry < bins.length) bins[ry]++;
    }
    let sumSq = 0;
    for (let b = 0; b < bins.length; b++) {
      const v = bins[b];
      if (v > 0) sumSq += v * v;
    }
    return sumSq;
  };

  const zeroScore = evalAngle(0);
  let bestAngle = 0;
  let bestScore = zeroScore;

  // Coarse 0.5° sweep (-6°..+6°) then fine 0.25° polish around winner
  for (let deg = -6; deg <= 6; deg += 0.5) {
    const s = evalAngle(deg);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = deg;
    }
  }
  for (let dd = -0.5; dd <= 0.5; dd += 0.25) {
    const cand = Math.max(-6, Math.min(6, bestAngle + dd));
    const s = evalAngle(cand);
    if (s > bestScore) {
      bestScore = s;
      bestAngle = cand;
    }
  }

  const gainRatio = zeroScore > 0 ? (bestScore - zeroScore) / zeroScore : 0;
  if (Math.abs(bestAngle) < 0.25 || gainRatio < 0.035) {
    return { angleDeg: 0, confidence: 0 };
  }
  return {
    angleDeg: Math.round(bestAngle * 4) / 4,
    confidence: Math.min(1, gainRatio * 4),
  };
}

/**
 * CamScanner Book Spread Splitter (2-Page Book Mode):
/**
 * Warps an open 2-page book spread, auto-detects the exact dark text-free spine/gutter column
 * (or honors user-adjusted `customSpineRatio`), levels out deep curved book-spine shadows
 * across an 18% per-channel RGB gutter zone + stain cleanup, and returns 2 crisp 300-DPI pages!
 */
export async function splitBookSpreadPage(options: {
  originalDataUrl: string;
  corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
  filter: FilterPreset;
  inkLayer?: InkLayerOptions;
  brightness: number;
  contrast: number;
  sharpness?: number;
  rotation?: number;
  customSpineRatio?: number; // optional manual override 0.35..0.65
  reverseOrder?: boolean; // right-to-left reading order
}): Promise<{
  left: { dataUrl: string; width: number; height: number };
  right: { dataUrl: string; width: number; height: number };
  spineRatio: number;
}> {
  // 1) Warp the entire 2-page spread cleanly in original color first (high resolution)
  const rawSpread = await processScanPage({
    originalDataUrl: options.originalDataUrl,
    corners: options.corners,
    filter: 'original',
    brightness: 0,
    contrast: 0,
    sharpness: 0,
    rotation: options.rotation ?? 0,
    maxDimension: 3400,
  });

  const spreadImg = await loadImageFromUrl(rawSpread.dataUrl);
  const sw = spreadImg.width;
  const sh = spreadImg.height;

  const spreadCanvas = document.createElement('canvas');
  spreadCanvas.width = sw;
  spreadCanvas.height = sh;
  const sCtx = spreadCanvas.getContext('2d', { willReadFrequently: true });
  if (!sCtx) throw new Error('Canvas context unavailable');
  sCtx.drawImage(spreadImg, 0, 0, sw, sh);

  // 2) Auto-locate book spine/gutter column inside [38%..62%] using combined:
  //    (a) Vertical luminance valley (spine shadow darkness)
  //    (b) Low vertical text-edge transition density (never slices through printed columns!)
  let bestSpineX = Math.round(sw * 0.5);
  if (
    typeof options.customSpineRatio === 'number' &&
    options.customSpineRatio >= 0.3 &&
    options.customSpineRatio <= 0.7
  ) {
    bestSpineX = Math.round(sw * options.customSpineRatio);
  } else {
    const imgData = sCtx.getImageData(0, 0, sw, sh);
    const data = imgData.data;
    const xMin = Math.floor(sw * 0.38);
    const xMax = Math.ceil(sw * 0.62);
    const yStart = Math.floor(sh * 0.1);
    const yEnd = Math.ceil(sh * 0.9);
    const yStep = Math.max(1, Math.floor((yEnd - yStart) / 160));

    const span = xMax - xMin + 1;
    const colMeans = new Float32Array(span);
    const colTextVar = new Float32Array(span);

    for (let x = xMin; x <= xMax; x++) {
      let sum = 0;
      let diffSum = 0;
      let prevL = -1;
      let cnt = 0;
      for (let y = yStart; y < yEnd; y += yStep) {
        const p = (y * sw + x) * 4;
        const l = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
        sum += l;
        if (prevL >= 0) diffSum += Math.abs(l - prevL);
        prevL = l;
        cnt++;
      }
      colMeans[x - xMin] = cnt > 0 ? sum / cnt : 255;
      // High vertical luminance oscillation = text lines crossing this column -> penalize heavily!
      colTextVar[x - xMin] = cnt > 1 ? diffSum / (cnt - 1) : 0;
    }

    let lowestScore = 1e9;
    const halfWin = 5;
    for (let i = halfWin; i < span - halfWin; i++) {
      let mAcc = 0;
      let vAcc = 0;
      for (let k = -halfWin; k <= halfWin; k++) {
        mAcc += colMeans[i + k];
        vAcc += colTextVar[i + k];
      }
      const meanL = mAcc / (halfWin * 2 + 1);
      const meanTextOsc = vAcc / (halfWin * 2 + 1);
      // Spine gutter has lower brightness AND smooth vertical gradient (low text oscillation)
      const distFromCenterNorm = Math.abs(xMin + i - sw * 0.5) / (sw * 0.12);
      const score = meanL + meanTextOsc * 2.2 + distFromCenterNorm * 14;
      if (score < lowestScore) {
        lowestScore = score;
        bestSpineX = xMin + i;
      }
    }
  }

  // 3) Trim 0.7% dark inner spine crease on each side and crop Left & Right independent pages
  const seamTrim = Math.max(2, Math.round(sw * 0.007));
  const leftW = Math.max(120, bestSpineX - seamTrim);
  const rightX = Math.min(sw - 120, bestSpineX + seamTrim);
  const rightW = Math.max(120, sw - rightX);

  const renderHalf = async (
    sx: number,
    cropW: number,
    gutterSide: 'right' | 'left'
  ): Promise<{ dataUrl: string; width: number; height: number }> => {
    const c = document.createElement('canvas');
    c.width = cropW;
    c.height = sh;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Canvas context unavailable');
    ctx.drawImage(spreadCanvas, sx, 0, cropW, sh, 0, 0, cropW, sh);

    // 4) Per-channel RGB Curved Book-Spine Shadow Flattening across the inner 18% gutter band!
    const halfData = ctx.getImageData(0, 0, cropW, sh);
    const hd = halfData.data;
    const gutterBand = Math.max(16, Math.round(cropW * 0.18));

    // Measure clean paper RGB reference outside the curved spine zone (~22% from spine)
    const refSamplesR: number[] = [];
    const refSamplesG: number[] = [];
    const refSamplesB: number[] = [];
    const refX0 =
      gutterSide === 'right'
        ? Math.max(0, cropW - gutterBand - 24)
        : Math.min(cropW - 1, gutterBand + 8);
    const refX1 = Math.min(cropW - 1, refX0 + 16);
    for (let y = Math.floor(sh * 0.08); y < Math.floor(sh * 0.92); y += 6) {
      for (let rx = refX0; rx <= refX1; rx += 4) {
        const p = (y * cropW + rx) * 4;
        refSamplesR.push(hd[p]);
        refSamplesG.push(hd[p + 1]);
        refSamplesB.push(hd[p + 2]);
      }
    }
    const pick88 = (arr: number[], fb: number) => {
      if (arr.length < 6) return fb;
      arr.sort((a, b) => a - b);
      return arr[Math.floor(arr.length * 0.88)] || fb;
    };
    const refR = Math.max(130, pick88(refSamplesR, 224));
    const refG = Math.max(130, pick88(refSamplesG, 224));
    const refB = Math.max(130, pick88(refSamplesB, 220));

    // Compute smooth per-column background envelope inside the gutter band
    const colBgR = new Float32Array(gutterBand);
    const colBgG = new Float32Array(gutterBand);
    const colBgB = new Float32Array(gutterBand);

    for (let gx = 0; gx < gutterBand; gx++) {
      const x = gutterSide === 'right' ? cropW - 1 - gx : gx;
      const sr: number[] = [];
      const sg: number[] = [];
      const sb: number[] = [];
      for (let y = Math.floor(sh * 0.06); y < Math.floor(sh * 0.94); y += 6) {
        const p = (y * cropW + x) * 4;
        sr.push(hd[p]);
        sg.push(hd[p + 1]);
        sb.push(hd[p + 2]);
      }
      colBgR[gx] = Math.max(32, pick88(sr, refR));
      colBgG[gx] = Math.max(32, pick88(sg, refG));
      colBgB[gx] = Math.max(32, pick88(sb, refB));
    }

    // Smooth the 1D gutter shadow profile so illumination lifting is 100% banding-free
    const smooth1D = (arr: Float32Array): Float32Array => {
      const out = new Float32Array(arr.length);
      for (let i = 0; i < arr.length; i++) {
        let s = 0;
        let cnt = 0;
        for (let k = -3; k <= 3; k++) {
          const ni = Math.max(0, Math.min(arr.length - 1, i + k));
          s += arr[ni];
          cnt++;
        }
        out[i] = s / cnt;
      }
      return out;
    };
    const smR = smooth1D(colBgR);
    const smG = smooth1D(colBgG);
    const smB = smooth1D(colBgB);

    for (let gx = 0; gx < gutterBand; gx++) {
      const x = gutterSide === 'right' ? cropW - 1 - gx : gx;
      // Cosine-smooth blend down to 1.0 at the outer edge of the gutter band
      const tNorm = gx / Math.max(1, gutterBand - 1);
      const blendW = 0.5 * (1 + Math.cos(Math.PI * tNorm)); // 1.0 at spine -> 0.0 at band boundary
      const gR = 1 + (Math.min(3.4, refR / smR[gx]) - 1) * blendW;
      const gG = 1 + (Math.min(3.4, refG / smG[gx]) - 1) * blendW;
      const gB = 1 + (Math.min(3.4, refB / smB[gx]) - 1) * blendW;
      if (gR <= 1.01 && gG <= 1.01 && gB <= 1.01) continue;

      for (let y = 0; y < sh; y++) {
        const p = (y * cropW + x) * 4;
        hd[p] = clampByte(hd[p] * gR);
        hd[p + 1] = clampByte(hd[p + 1] * gG);
        hd[p + 2] = clampByte(hd[p + 2] * gB);
      }
    }

    if (options.filter !== 'original' || options.brightness !== 0 || options.contrast !== 0) {
      applyDocumentFilter(halfData, options.filter, options.brightness, options.contrast, options.inkLayer);
    }
    const sharp = options.sharpness ?? 68;
    const sf =
      options.filter === 'original'
        ? Math.max(0, (sharp - 20) / 80) * 0.96
        : options.filter === 'anti-glare'
        ? (sharp / 100) * 1.85
        : (sharp / 100) * 1.62;
    if (sf > 0.02) {
      applyAdaptiveSharpen(halfData, sf);
    }
    ctx.putImageData(halfData, 0, 0);
    return {
      dataUrl: c.toDataURL('image/jpeg', 0.96),
      width: cropW,
      height: sh,
    };
  };

  const firstHalf = await renderHalf(0, leftW, 'right');
  const secondHalf = await renderHalf(rightX, rightW, 'left');
  if (options.reverseOrder) {
    return { left: secondHalf, right: firstHalf, spineRatio: bestSpineX / sw };
  }
  return { left: firstHalf, right: secondHalf, spineRatio: bestSpineX / sw };
}

/**
 * Combine front and back ID card (CCCD) scans onto a clean 300-DPI A4 sheet
 */
export async function combineIdCardOnA4(
  frontDataUrl: string,
  backDataUrl: string
): Promise<{ dataUrl: string; width: number; height: number }> {
  const [frontImg, backImg] = await Promise.all([
    loadImageFromUrl(frontDataUrl),
    loadImageFromUrl(backDataUrl),
  ]);

  const a4W = 2480;
  const a4H = 3508;
  const canvas = document.createElement('canvas');
  canvas.width = a4W;
  canvas.height = a4H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, a4W, a4H);

  const cardMaxW = a4W * 0.72;
  const cardMaxH = a4H * 0.34;

  const drawCard = (img: HTMLImageElement, centerY: number, label: string) => {
    const scale = Math.min(cardMaxW / img.width, cardMaxH / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    const x = (a4W - w) / 2;
    const y = centerY - h / 2;

    ctx.save();
    ctx.strokeStyle = '#DCE4DA';
    ctx.lineWidth = 3;
    ctx.strokeRect(x - 6, y - 6, w + 12, h + 12);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, x, y, w, h);

    ctx.fillStyle = '#56655C';
    ctx.font = '600 36px "Plus Jakarta Sans", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, a4W / 2, y - 28);
    ctx.restore();
  };

  drawCard(frontImg, a4H * 0.29, 'Mặt trước');
  drawCard(backImg, a4H * 0.71, 'Mặt sau');

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.94),
    width: a4W,
    height: a4H,
  };
}

/**
 * Combine 2 or 4 scanned cards/receipts/IDs cleanly onto a single crisp 300-DPI A4 page
 * (2-up vertical stack or 4-up 2×2 grid with subtle cut-line borders).
 */
export async function combineImagesGridOnA4(
  dataUrls: string[],
  layout: '2up' | '4up' = '2up',
  labels?: string[]
): Promise<{ dataUrl: string; width: number; height: number }> {
  const slice = dataUrls.slice(0, layout === '4up' ? 4 : 2);
  if (slice.length === 0) throw new Error('Không có ảnh để ghép');
  const imgs = await Promise.all(slice.map((u) => loadImageFromUrl(u)));

  const a4W = 2480;
  const a4H = 3508;
  const canvas = document.createElement('canvas');
  canvas.width = a4W;
  canvas.height = a4H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, a4W, a4H);

  const cols = layout === '4up' ? 2 : 1;
  const rows = 2;
  const outerPadX = 110;
  const outerPadY = 130;
  const gapX = 76;
  const gapY = 96;
  const cellW = (a4W - outerPadX * 2 - gapX * (cols - 1)) / cols;
  const cellH = (a4H - outerPadY * 2 - gapY * (rows - 1)) / rows;

  imgs.forEach((img, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const cellX = outerPadX + col * (cellW + gapX);
    const cellY = outerPadY + row * (cellH + gapY);
    const labelSpace = labels?.[idx] ? 52 : 0;
    const maxW = cellW - 24;
    const maxH = cellH - labelSpace - 24;
    const scale = Math.min(maxW / Math.max(1, img.width), maxH / Math.max(1, img.height));
    const drawW = img.width * scale;
    const drawH = img.height * scale;
    const x = cellX + (cellW - drawW) / 2;
    const y = cellY + labelSpace + (cellH - labelSpace - drawH) / 2;

    ctx.save();
    ctx.strokeStyle = '#D5DFD5';
    ctx.lineWidth = 3;
    ctx.setLineDash([12, 8]);
    ctx.strokeRect(cellX, cellY, cellW, cellH);
    ctx.setLineDash([]);

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, x, y, drawW, drawH);

    if (labels?.[idx]) {
      ctx.fillStyle = '#4B5B51';
      ctx.font = '600 32px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(labels[idx], cellX + cellW / 2, cellY + 38);
    }
    ctx.restore();
  });

  return {
    dataUrl: canvas.toDataURL('image/jpeg', 0.94),
    width: a4W,
    height: a4H,
  };
}

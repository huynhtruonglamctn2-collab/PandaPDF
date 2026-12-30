import {
  CornerPoint,
  FilterPreset,
  InkLayerOptions,
  ScanAspectPreset,
  ScanEraseStroke,
} from '../types';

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

function quadArea(pts: [CornerPoint, CornerPoint, CornerPoint, CornerPoint]): number {
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(area) * 0.5;
}

function isConvexQuad(pts: [CornerPoint, CornerPoint, CornerPoint, CornerPoint]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const p0 = pts[i];
    const p1 = pts[(i + 1) % 4];
    const p2 = pts[(i + 2) % 4];
    const cross = (p1.x - p0.x) * (p2.y - p1.y) - (p1.y - p0.y) * (p2.x - p1.x);
    if (Math.abs(cross) < 1e-5) return false;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return false;
  }
  return true;
}

/**
 * Checks that all 4 interior angles of a candidate document quad are reasonable (52°..128°),
 * rejecting degenerate wedges and skewed triangles.
 */
function hasValidQuadAngles(pts: [CornerPoint, CornerPoint, CornerPoint, CornerPoint]): boolean {
  for (let i = 0; i < 4; i++) {
    const prev = pts[(i + 3) % 4];
    const curr = pts[i];
    const next = pts[(i + 1) % 4];
    const v1x = prev.x - curr.x;
    const v1y = prev.y - curr.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 0.16 || len2 < 0.16) return false;
    const cosAngle = (v1x * v2x + v1y * v2y) / (len1 * len2);
    // cos(52°) ≈ 0.615, cos(128°) ≈ -0.615
    if (Math.abs(cosAngle) > 0.64) return false;
  }
  return true;
}

function orderCornersTLTRBRBL(
  pts: CornerPoint[]
): [CornerPoint, CornerPoint, CornerPoint, CornerPoint] {
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
  // Sort clockwise around centroid
  const sorted = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
  );
  // Rotate array so top-left (minimum x + y) is index 0
  let tlIdx = 0;
  let bestSum = Infinity;
  for (let i = 0; i < 4; i++) {
    const s = sorted[i].x + sorted[i].y;
    if (s < bestSum) {
      bestSum = s;
      tlIdx = i;
    }
  }
  return [
    sorted[tlIdx],
    sorted[(tlIdx + 1) % 4],
    sorted[(tlIdx + 2) % 4],
    sorted[(tlIdx + 3) % 4],
  ];
}

/**
 * Separable Grayscale Morphological Closing (Dilate -> Erode).
 * Erases narrow dark printed text, ink lines, and thin table borders (1..4px) on paper
 * while keeping outer sheet boundaries (and large dark cards) at their exact pixel position.
 */
function morphCloseGray(src: Uint8Array, w: number, h: number, radius = 2): Uint8Array {
  const n = w * h;
  const tmp = new Uint8Array(n);
  const dil = new Uint8Array(n);
  const out = new Uint8Array(n);

  // Horizontal max
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = x > radius ? x - radius : 0;
      const x1 = x + radius < w ? x + radius : w - 1;
      let mx = 0;
      for (let k = x0; k <= x1; k++) {
        const v = src[row + k];
        if (v > mx) mx = v;
      }
      tmp[row + x] = mx;
    }
  }
  // Vertical max
  for (let y = 0; y < h; y++) {
    const y0 = y > radius ? y - radius : 0;
    const y1 = y + radius < h ? y + radius : h - 1;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let mx = 0;
      for (let k = y0; k <= y1; k++) {
        const v = tmp[k * w + x];
        if (v > mx) mx = v;
      }
      dil[row + x] = mx;
    }
  }
  // Horizontal min
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const x0 = x > radius ? x - radius : 0;
      const x1 = x + radius < w ? x + radius : w - 1;
      let mn = 255;
      for (let k = x0; k <= x1; k++) {
        const v = dil[row + k];
        if (v < mn) mn = v;
      }
      tmp[row + x] = mn;
    }
  }
  // Vertical min
  for (let y = 0; y < h; y++) {
    const y0 = y > radius ? y - radius : 0;
    const y1 = y + radius < h ? y + radius : h - 1;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let mn = 255;
      for (let k = y0; k <= y1; k++) {
        const v = tmp[k * w + x];
        if (v < mn) mn = v;
      }
      out[row + x] = mn;
    }
  }

  return out;
}

/**
 * Checks if a normalized point lies strictly inside a convex quad and returns
 * its minimum normalized distance to any of the 4 sides (-1 if outside).
 */
function pointInQuadMargin(
  pt: CornerPoint,
  quad: [CornerPoint, CornerPoint, CornerPoint, CornerPoint]
): number {
  let sign = 0;
  let minEdgeDist = Infinity;

  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const cross = ex * (pt.y - a.y) - ey * (pt.x - a.x);
    if (Math.abs(cross) < 1e-6) return -1;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (sign !== s) return -1;

    const len = Math.hypot(ex, ey);
    if (len > 1e-6) {
      const d = Math.abs(cross) / len;
      if (d < minEdgeDist) minEdgeDist = d;
    }
  }

  return Number.isFinite(minEdgeDist) ? minEdgeDist : -1;
}

interface OrientedLine {
  nx: number;
  ny: number;
  rho: number;
  d: number;
  score: number;
  surfaceStep: number;
  tilt: number;
}

function intersectOrientedLines(l1: OrientedLine, l2: OrientedLine): { x: number; y: number } | null {
  const det = l1.nx * l2.ny - l1.ny * l2.nx;
  if (Math.abs(det) < 0.28) return null; // near-parallel lines (< ~16° apart)
  return {
    x: (l1.rho * l2.ny - l2.rho * l1.ny) / det,
    y: (l1.nx * l2.rho - l2.nx * l1.rho) / det,
  };
}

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
 * Ultra-Fast Center-Outward Document Boundary & 4-Corner Detector (~3–6ms):
 * 1) Single-read luma + chromaticity + inline center sharpness (zero redundant GPU readbacks)
 * 2) Grayscale Morphological Closing erases printed text, table grids, and digit columns
 * 3) Saturated, non-maxMag-poisoned gradients (dark keyboards/clutter can't drown out paper edges)
 * 4) Coupled Center-Outward Coarse-to-Fine Projection + Perspective Tilt Fan with Corner-Cap Continuity
 * 5) Proportional First-Enclosure ranking (locks onto the top centered sheet even on white paper piles)
 * 6) Fast Center-Seeded Region-Grow backup for extreme perspective / heavily rotated sheets
 */
export function detectDocumentCornersFromSource(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  scratchCanvas?: HTMLCanvasElement,
  options?: {
    maxSide?: number;
    seedPoint?: CornerPoint;
    prevCorners?: [CornerPoint, CornerPoint, CornerPoint, CornerPoint];
    plasticSleeve?: boolean;
  }
): CornerDetectionResult {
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

  if (rawW < 40 || rawH < 40) {
    return { corners: DEFAULT_CORNERS, detected: false, confidence: 0, sharpness: 0 };
  }

  const maxSide = options?.maxSide ?? 280;
  const plasticSleeve = Boolean(options?.plasticSleeve);
  const scale = Math.min(1, maxSide / Math.max(rawW, rawH));
  const w = Math.max(60, Math.round(rawW * scale));
  const h = Math.max(60, Math.round(rawH * scale));

  const seed: CornerPoint = options?.seedPoint ?? { x: 0.5, y: 0.5 };
  const prevCorners = options?.prevCorners;
  const seedX = Math.max(4, Math.min(w - 5, Math.round(seed.x * w)));
  const seedY = Math.max(4, Math.min(h - 5, Math.round(seed.y * h)));

  const canvas = scratchCanvas || document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return { corners: DEFAULT_CORNERS, detected: false, confidence: 0, sharpness: 0 };

  ctx.drawImage(source, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const n = w * h;

  // Stage 1: Single-pass luma + R-B chromaticity extraction
  const luma = new Uint8Array(n);
  const chroma = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const r = data[p];
    const g = data[p + 1];
    const b = data[p + 2];
    luma[i] = (r * 77 + g * 150 + b * 29) >> 8;
    const cb = 128 + ((r - b) >> 1);
    chroma[i] = cb < 0 ? 0 : cb > 255 ? 255 : cb;
  }

  // Inline center Laplacian variance sharpness + specular glare ratio (~0.06ms, zero extra GPU readback!)
  let lapSum = 0;
  let lapSq = 0;
  let lapCnt = 0;
  let glareCnt = 0;
  const sy0 = Math.max(1, Math.round(h * 0.25));
  const sy1 = Math.min(h - 2, Math.round(h * 0.75));
  const sx0 = Math.max(1, Math.round(w * 0.25));
  const sx1 = Math.min(w - 2, Math.round(w * 0.75));
  for (let y = sy0; y <= sy1; y++) {
    const row = y * w;
    for (let x = sx0; x <= sx1; x++) {
      const idx = row + x;
      const centerL = luma[idx];
      if (centerL >= 246) glareCnt++;
      const lap =
        luma[idx - w] + luma[idx + w] + luma[idx - 1] + luma[idx + 1] - (centerL << 2);
      lapSum += lap;
      lapSq += lap * lap;
      lapCnt++;
    }
  }
  const sharpness =
    lapCnt > 0 ? lapSq / lapCnt - (lapSum / lapCnt) * (lapSum / lapCnt) : 0;
  const glareRatio = lapCnt > 0 ? glareCnt / lapCnt : 0;

  // Stage 1B: Light 3x3 Gaussian denoise + Sobel directional gradient map BEFORE morphological closing.
  // Preserves razor-thin 1-3px paper-on-paper contact shadows & sheet bevels that closing erases!
  const smL = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      smL[i] =
        (luma[i - w - 1] +
          luma[i - w] * 2 +
          luma[i - w + 1] +
          luma[i - 1] * 2 +
          luma[i] * 4 +
          luma[i + 1] * 2 +
          luma[i + w - 1] +
          luma[i + w] * 2 +
          luma[i + w + 1]) *
        0.0625;
    }
  }
  const gradX = new Float32Array(n);
  const gradY = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const gx =
        (smL[i - w + 1] + smL[i + 1] * 2 + smL[i + w + 1] - (smL[i - w - 1] + smL[i - 1] * 2 + smL[i + w - 1])) *
        0.25;
      const gy =
        (smL[i + w - 1] + smL[i + w] * 2 + smL[i + w + 1] - (smL[i - w - 1] + smL[i - w] * 2 + smL[i - w + 1])) *
        0.25;
      gradX[i] = gx;
      gradY[i] = gy;
    }
  }

  // Stage 2: Text-Free Paper Background via Grayscale Morphological Closing
  // Erases printed text, table grids, and digit columns while preserving sheet surface steps.
  const closeRad = Math.max(3, Math.min(5, Math.round(Math.min(w, h) / 36)));
  const bgL = morphCloseGray(luma, w, h, closeRad);
  const bgC = morphCloseGray(chroma, w, h, Math.max(2, closeRad - 1));

  // Sample target sheet surface tone at camera center
  let baseLSum = 0;
  let baseCSum = 0;
  let baseCnt = 0;
  const patchR = Math.max(5, Math.round(Math.min(w, h) * 0.06));
  const py0 = Math.max(2, seedY - patchR);
  const py1 = Math.min(h - 3, seedY + patchR);
  const px0 = Math.max(2, seedX - patchR);
  const px1 = Math.min(w - 3, seedX + patchR);
  for (let y = py0; y <= py1; y += 2) {
    const row = y * w;
    for (let x = px0; x <= px1; x += 2) {
      const idx = row + x;
      baseLSum += bgL[idx];
      baseCSum += bgC[idx];
      baseCnt++;
    }
  }
  const baseL = baseCnt > 0 ? baseLSum / baseCnt : 200;
  const baseC = baseCnt > 0 ? baseCSum / baseCnt : 128;

  // Stage 2B: Fast Center-Seeded Paper Envelope BFS (~0.25ms) with Paper-on-Paper Crease Barrier
  // Isolates the TOP sheet connected to center while stopping at both dark desk drops AND
  // thin directional paper-on-paper shadow creases (prevents flooding onto underlying white sheets!).
  const paperMask = new Uint8Array(n);
  const bfsQueue = new Int32Array(n);
  let bfsHead = 0;
  let bfsTail = 0;
  const seedIdx = seedY * w + seedX;
  paperMask[seedIdx] = 1;
  bfsQueue[bfsTail++] = seedIdx;
  while (bfsHead < bfsTail) {
    const cur = bfsQueue[bfsHead++];
    const cx = cur % w;
    const cy = (cur / w) | 0;
    const curL = bgL[cur];
    const tryGrowMask = (ni: number, isHoriz: boolean) => {
      if (paperMask[ni]) return;
      if (Math.abs(bgL[ni] - curL) > 7) return;
      if (Math.abs(bgL[ni] - baseL) + Math.abs(bgC[ni] - baseC) * 1.25 > 44) return;
      // Paper-on-paper crease barrier: stop flooding across a clean directional edge shadow
      const gPerp = isHoriz ? Math.abs(gradX[ni]) : Math.abs(gradY[ni]);
      const gTang = isHoriz ? Math.abs(gradY[ni]) : Math.abs(gradX[ni]);
      if (gPerp >= 6.5 && gPerp > gTang * 1.65 && smL[ni] < curL - 4.0) return;
      paperMask[ni] = 1;
      bfsQueue[bfsTail++] = ni;
    };
    if (cx > 1) tryGrowMask(cur - 1, true);
    if (cx < w - 2) tryGrowMask(cur + 1, true);
    if (cy > 1) tryGrowMask(cur - w, false);
    if (cy < h - 2) tryGrowMask(cur + w, false);
  }
  const useMask = bfsTail >= n * 0.04;
  const halfPi = Math.PI * 0.5;

  // Reusable zero-GC line evaluation buffers
  interface ScoredSideLine extends OrientedLine {
    signedStep: number;
    inPaperRatio: number;
    creaseSupport: number; // 0..1 continuous low-clutter paper-on-paper edge/shadow strength
  }
  const STEPS = 29;
  const rawInArr = new Float32Array(STEPS);
  const rawMidArr = new Float32Array(STEPS);
  const rawOutArr = new Float32Array(STEPS);
  const bgInArr = new Float32Array(STEPS);
  const bgInMaxArr = new Float32Array(STEPS);
  const bgOutArr = new Float32Array(STEPS);
  const bgCInArr = new Float32Array(STEPS);
  const cStepArr = new Float32Array(STEPS);
  const normGradArr = new Float32Array(STEPS);
  const tangGradArr = new Float32Array(STEPS);
  const validArr = new Uint8Array(STEPS);

  const evalLine = (
    d: number,
    ax: number,
    ay: number,
    tiltRad: number,
    spanNeg: number,
    spanPos: number
  ): ScoredSideLine => {
    const cs = Math.cos(tiltRad);
    const sn = Math.sin(tiltRad);
    const nx = ax * cs - ay * sn;
    const ny = ax * sn + ay * cs;
    const tx = -ny;
    const ty = nx;
    const bx = seedX + ax * d;
    const by = seedY + ay * d;
    const rho = bx * nx + by * ny;

    let valid = 0;
    const invSteps = 1 / (STEPS - 1);
    for (let k = 0; k < STEPS; k++) {
      const u = spanNeg + (spanPos - spanNeg) * (k * invSteps);
      const px = Math.round(bx + tx * u);
      const py = Math.round(by + ty * u);
      if (px < 3 || px >= w - 3 || py < 3 || py >= h - 3) {
        validArr[k] = 0;
        continue;
      }
      validArr[k] = 1;
      valid++;

      const in1X = Math.max(0, Math.min(w - 1, Math.round(px - nx * 2)));
      const in1Y = Math.max(0, Math.min(h - 1, Math.round(py - ny * 2)));
      const in2X = Math.max(0, Math.min(w - 1, Math.round(px - nx * 4)));
      const in2Y = Math.max(0, Math.min(h - 1, Math.round(py - ny * 4)));
      const out1X = Math.max(0, Math.min(w - 1, Math.round(px + nx * 2)));
      const out1Y = Math.max(0, Math.min(h - 1, Math.round(py + ny * 2)));
      const out2X = Math.max(0, Math.min(w - 1, Math.round(px + nx * 4)));
      const out2Y = Math.max(0, Math.min(h - 1, Math.round(py + ny * 4)));
      const m1X = Math.max(0, Math.min(w - 1, Math.round(px - nx)));
      const m1Y = Math.max(0, Math.min(h - 1, Math.round(py - ny)));
      const p1X = Math.max(0, Math.min(w - 1, Math.round(px + nx)));
      const p1Y = Math.max(0, Math.min(h - 1, Math.round(py + ny)));

      const iCur = py * w + px;
      const iIn1 = in1Y * w + in1X;
      const iIn2 = in2Y * w + in2X;
      const iOut1 = out1Y * w + out1X;
      const iOut2 = out2Y * w + out2X;
      const iM1 = m1Y * w + m1X;
      const iP1 = p1Y * w + p1X;

      // Symmetric inward/outward paper background (zero artificial bias on internal text lines)
      const lIn1 = bgL[iIn1];
      const lIn2 = bgL[iIn2];
      bgInArr[k] = (lIn1 + lIn2) * 0.5;
      bgInMaxArr[k] = lIn1 > lIn2 ? lIn1 : lIn2;
      bgCInArr[k] = (bgC[iIn1] + bgC[iIn2]) * 0.5;
      bgOutArr[k] = (bgL[iOut1] + bgL[iOut2]) * 0.5;
      cStepArr[k] = Math.abs(bgC[iIn2] - bgC[iOut2]);

      // Smoothed raw luma for multi-width paper-on-paper shadow valley detection
      rawInArr[k] = (smL[iIn1] + smL[iIn2]) * 0.5;
      rawOutArr[k] = (smL[iOut1] + smL[iOut2]) * 0.5;
      const curL = smL[iCur];
      const m1L = smL[iM1];
      const p1L = smL[iP1];
      rawMidArr[k] = curL < m1L ? (curL < p1L ? curL : p1L) : m1L < p1L ? m1L : p1L;

      // Directional Sobel projection: straight paper edges have high normal gradient & LOW tangential clutter
      // (printed characters have high tangential gradient, separating true sheet edges from text rows!)
      const nG0 = Math.abs(gradX[iCur] * nx + gradY[iCur] * ny);
      const nGm = Math.abs(gradX[iM1] * nx + gradY[iM1] * ny);
      const nGp = Math.abs(gradX[iP1] * nx + gradY[iP1] * ny);
      normGradArr[k] = nG0 > nGm ? (nG0 > nGp ? nG0 : nGp) : nGm > nGp ? nGm : nGp;
      tangGradArr[k] = Math.abs(gradX[iCur] * tx + gradY[iCur] * ty);
    }

    if (valid < 11) {
      return {
        nx,
        ny,
        rho,
        d,
        score: 0,
        surfaceStep: 0,
        signedStep: 0,
        inPaperRatio: 0,
        creaseSupport: 0,
        tilt: tiltRad,
      };
    }

    let startCap = 0;
    let endCap = 0;
    let sumSc = 0;
    let bgSignedSum = 0;
    let cStepSum = 0;
    let inPaperHits = 0;
    let creaseHits = 0;
    let creaseSum = 0;
    let curRun = 0;
    let maxRun = 0;

    for (let k = 0; k < STEPS; k++) {
      if (!validArr[k]) {
        curRun = 0;
        continue;
      }
      const bgIn = bgInArr[k];
      const bgOut = bgOutArr[k];
      const bgStep = bgIn - bgOut;
      const absBg = Math.abs(bgStep);

      // INSIDE-MUST-BE-PAPER CONSTRAINT (Shadow-Tolerant):
      // Phone/hand shadows darken paper luminance by up to 40-45% while keeping chromaticity neutral,
      // whereas wooden/colored desks shift chroma strongly. Weight downward luma softly (0.50) and chroma strictly (1.45).
      const dL = bgInMaxArr[k] - baseL;
      const lumaErr = dL < 0 ? -dL * 0.5 : dL;
      const chromaErr = Math.abs(bgCInArr[k] - baseC) * 1.45;
      const inToneErr = lumaErr + chromaErr;
      const inPaperW = inToneErr <= 44 ? 1.0 : inToneErr >= 72 ? 0.0 : (72 - inToneErr) / 28;
      if (inPaperW >= 0.45) inPaperHits++;

      bgSignedSum += bgStep * inPaperW;
      cStepSum += cStepArr[k] * inPaperW;

      // 3-point tangent-smoothed shadow profile (averages out text characters, preserves straight sheet shadows)
      const k0 = k > 0 && validArr[k - 1] ? k - 1 : k;
      const k2 = k + 1 < STEPS && validArr[k + 1] ? k + 1 : k;
      const smIn = (rawInArr[k0] + rawInArr[k] * 2 + rawInArr[k2]) * 0.25;
      const smMid = (rawMidArr[k0] + rawMidArr[k] * 2 + rawMidArr[k2]) * 0.25;
      const smOut = (rawOutArr[k0] + rawOutArr[k] * 2 + rawOutArr[k2]) * 0.25;
      const smValley = (smIn < smOut ? smIn : smOut) - smMid;
      const smMicroStep = Math.abs(smIn - smOut);

      // Directional straightness filter: paper edges are smooth along tangent, text strokes are noisy
      const nG = (normGradArr[k0] + normGradArr[k] * 2 + normGradArr[k2]) * 0.25;
      const tG = (tangGradArr[k0] + tangGradArr[k] * 2 + tangGradArr[k2]) * 0.25;
      const straightness = nG > 1.5 ? Math.max(0, 1 - (tG / (nG + 1.5)) * 1.15) : 0;

      let sc = 0;
      // Suppress false internal specular glare boundaries on glossy plastic sleeves
      // (lamp reflections create a bright >=240 patch over normal bright paper with zero color change and no shadow valley)
      const isPlasticGlareBorder =
        plasticSleeve &&
        ((bgIn >= 240 && bgOut >= baseL - 28 && bgOut <= 238) ||
          (bgOut >= 240 && bgIn >= baseL - 28 && bgIn <= 238)) &&
        cStepArr[k] < 9 &&
        smValley < 2.2;

      // 1) Bidirectional text-free paper-background surface step
      if (!isPlasticGlareBorder && absBg >= 2.8) {
        sc = Math.min(1.0, (absBg - 1.4) / 14);
      }
      // 2) Chromaticity tint step (cool white paper vs warm cream desk/sheet)
      if (!isPlasticGlareBorder && cStepArr[k] >= 3.4) {
        const csVal = Math.min(0.9, (cStepArr[k] - 2.0) / 10.5);
        if (csVal > sc) sc = csVal;
      }

      // 3) Paper-on-Paper Directional Contact Shadow & Hairline Edge Detector (Shadow-Tolerant, Text-Immune):
      // Works even when BOTH sides are bright white sheets OR darkened under a 40% phone shadow,
      // while strictly rejecting printed text rows & text-block margins!
      let creaseSc = 0;
      const bothPaperLike =
        bgIn >= Math.max(68, baseL * 0.45) &&
        bgOut >= Math.max(58, baseL * 0.4) &&
        Math.abs(bgCInArr[k] - baseC) <= 22 &&
        cStepArr[k] <= 24;
      // Both sides adjacent to a real paper-on-paper edge must be clean paper margins (not dark printed text!)
      const inIsCleanPaper = bgIn - smIn <= 15;
      const outIsCleanPaper = bgOut - smOut <= 15;
      // Paper contact shadow is gray (never jet-black printed ink < 46% of local paper brightness)
      const isShadowNotInk = smMid >= bgIn * 0.46;
      // Straight paper shadow varies smoothly along the border, whereas broken text words jump sharply
      const midJitter =
        Math.abs(rawMidArr[k] - rawMidArr[k0]) + Math.abs(rawMidArr[k] - rawMidArr[k2]);
      const smoothAlongEdge = midJitter <= 22;

      if (
        !isPlasticGlareBorder &&
        bothPaperLike &&
        inIsCleanPaper &&
        outIsCleanPaper &&
        isShadowNotInk &&
        smoothAlongEdge
      ) {
        // 3a) Smooth dark contact-shadow valley between two stacked clean sheets
        if (smValley >= 1.8 && smValley <= 48) {
          const vs = Math.min(0.98, (smValley - 1.1) / 7.2) * (0.48 + 0.52 * straightness);
          if (vs > creaseSc) creaseSc = vs;
        }
        // 3b) Clean straight step between two stacked sheets (uses TEXT-FREE bgL step, never text-margin!)
        if (absBg >= 3.2 && nG >= 2.8 && straightness >= 0.45) {
          const gs = Math.min(0.96, (Math.max(absBg, nG) - 2.0) / 11.0) * straightness;
          if (gs > creaseSc) creaseSc = gs;
        }
      }

      if (creaseSc > sc) sc = creaseSc;

      // Gate edge evidence strictly by inward paper validity
      sc *= inPaperW;
      const gatedCrease = creaseSc * inPaperW;

      if (gatedCrease >= 0.18) {
        creaseHits++;
        creaseSum += gatedCrease;
      }

      if (sc >= 0.16) {
        sumSc += sc;
        curRun++;
        if (curRun > maxRun) maxRun = curRun;
        // Rounded-corner friendly cap zones: inset slightly from extreme corners
        if (k >= 1 && k <= 6) startCap++;
        if (k >= STEPS - 7 && k <= STEPS - 2) endCap++;
      } else {
        curRun = 0;
      }
    }

    const inPaperRatio = inPaperHits / valid;
    if (inPaperRatio < 0.52) {
      return {
        nx,
        ny,
        rho,
        d,
        score: 0,
        surfaceStep: 0,
        signedStep: 0,
        inPaperRatio,
        creaseSupport: 0,
        tilt: tiltRad,
      };
    }

    const meanSc = sumSc / valid;
    const signedStep = bgSignedSum / valid;
    const consistentBgStep = Math.abs(signedStep);
    const avgCStep = cStepSum / valid;
    const surfaceStep = Math.max(consistentBgStep, avgCStep * 0.9);
    const runRatio = maxRun / valid;

    // Require high continuity + cap coverage for paper-on-paper crease to count as a real sheet edge
    // (rejects short internal text rows or dashed table lines!)
    const capOk = startCap >= 2 && endCap >= 2;
    const rawCreaseRatio = creaseHits / valid;
    const creaseSupport =
      capOk && rawCreaseRatio >= 0.46 && runRatio >= 0.36
        ? Math.min(1, (creaseSum / valid) * (0.85 + 0.5 * runRatio))
        : 0;

    const effectiveStep = Math.max(surfaceStep, creaseSupport * 11.5);
    const capMul =
      startCap >= 3 && endCap >= 3
        ? 1.42
        : startCap >= 2 && endCap >= 2
        ? 1.24
        : startCap >= 1 && endCap >= 1
        ? 0.9
        : 0.24;
    const surfMul = effectiveStep >= 3.2 ? 1.28 : effectiveStep >= 1.8 ? 1.04 : 0.62;
    const contMul = 0.82 + 0.32 * Math.min(1, runRatio * 1.4);
    const paperMul = 0.55 + 0.45 * inPaperRatio;

    return {
      nx,
      ny,
      rho,
      d,
      score: meanSc * capMul * surfMul * contMul * paperMul,
      surfaceStep,
      signedStep,
      inPaperRatio,
      creaseSupport,
      tilt: tiltRad,
    };
  };

  // Coarse-to-fine side scanner with configurable angular range
  const defaultCoarseTilts = [-0.085, 0, 0.085];
  const anchorCoarseTilts = [-0.24, -0.16, -0.08, 0, 0.08, 0.16, 0.24]; // 4.6° step catches thin tilted paper-on-paper rims cleanly
  const scanSide = (
    ax: number,
    ay: number,
    dMin: number,
    dMax: number,
    spanNeg: number,
    spanPos: number,
    coarseTiltsArr: number[] = defaultCoarseTilts,
    fineSpan = 0.05,
    fineStep = 0.025
  ): ScoredSideLine[] => {
    const prof: ScoredSideLine[] = [];
    for (let d = dMin; d <= dMax; d += 2) {
      let best: ScoredSideLine = {
        nx: ax,
        ny: ay,
        rho: 0,
        d,
        score: 0,
        surfaceStep: 0,
        signedStep: 0,
        inPaperRatio: 0,
        creaseSupport: 0,
        tilt: 0,
      };
      for (let t = 0; t < coarseTiltsArr.length; t++) {
        const ev = evalLine(d, ax, ay, coarseTiltsArr[t], spanNeg, spanPos);
        if (ev.score > best.score) best = ev;
      }
      prof.push(best);
    }

    const coarsePeaks: ScoredSideLine[] = [];
    for (let k = 1; k < prof.length - 1; k++) {
      const cur = prof[k];
      if (cur.score >= 0.15 && cur.score >= prof[k - 1].score && cur.score >= prof[k + 1].score) {
        coarsePeaks.push(cur);
      }
    }
    if (prof.length >= 2 && prof[prof.length - 1].score >= 0.26) {
      coarsePeaks.push(prof[prof.length - 1]);
    }
    coarsePeaks.sort((a, b) => b.score - a.score);

    const topCoarse: ScoredSideLine[] = [];
    for (let i = 0; i < coarsePeaks.length; i++) {
      const pk = coarsePeaks[i];
      if (topCoarse.every((c) => Math.abs(c.d - pk.d) >= 4)) {
        topCoarse.push(pk);
        if (topCoarse.length >= 5) break;
      }
    }

    const refined: ScoredSideLine[] = [];
    for (let i = 0; i < topCoarse.length; i++) {
      const pk = topCoarse[i];
      let best = pk;
      for (let dd = -1; dd <= 1; dd++) {
        const nd = pk.d + dd;
        if (nd < dMin || nd > dMax) continue;
        for (let dt = -fineSpan; dt <= fineSpan + 1e-4; dt += fineStep) {
          const ev = evalLine(nd, ax, ay, pk.tilt + dt, spanNeg, spanPos);
          if (ev.score > best.score) best = ev;
        }
      }
      refined.push(best);
    }

    refined.sort((a, b) => b.score - a.score);
    return refined.slice(0, 5);
  };

  // Measure the physical paper endpoints [uNeg, uPos] along an Anchor Edge's tangent from seed's orthogonal foot
  const measureAnchorExtent = (
    line: ScoredSideLine
  ): { uNeg: number; uPos: number; dPerp: number } => {
    const nx = line.nx;
    const ny = line.ny;
    const tx = -ny;
    const ty = nx;
    const dPerp = Math.max(6, line.rho - (seedX * nx + seedY * ny));
    const footX = seedX + nx * dPerp;
    const footY = seedY + ny * dPerp;
    const maxWalk = Math.round(Math.hypot(w, h) * 0.55);

    const walkDir = (dir: number): number => {
      let lastGood = 0;
      let misses = 0;
      for (let u = 2; u <= maxWalk; u += 2) {
        const px = Math.round(footX + tx * (u * dir));
        const py = Math.round(footY + ty * (u * dir));
        if (px < 3 || px >= w - 3 || py < 3 || py >= h - 3) break;

        const inX = Math.max(0, Math.min(w - 1, Math.round(px - nx * 2.5)));
        const inY = Math.max(0, Math.min(h - 1, Math.round(py - ny * 2.5)));
        const outX = Math.max(0, Math.min(w - 1, Math.round(px + nx * 2.5)));
        const outY = Math.max(0, Math.min(h - 1, Math.round(py + ny * 2.5)));
        const iIn = inY * w + inX;
        const iOut = outY * w + outX;
        const iCur = py * w + px;

        const dLWalk = bgL[iIn] - baseL;
        const inToneErr = (dLWalk < 0 ? -dLWalk * 0.5 : dLWalk) + Math.abs(bgC[iIn] - baseC) * 1.4;
        const absBg = Math.abs(bgL[iIn] - bgL[iOut]);
        const cStep = Math.abs(bgC[iIn] - bgC[iOut]);
        const rawIn = smL[iIn];
        const rawOut = smL[iOut];
        const rawMid = smL[iCur];
        const valley = (rawIn < rawOut ? rawIn : rawOut) - rawMid;
        const nG = Math.abs(gradX[iCur] * nx + gradY[iCur] * ny);

        const isPaperIn = inToneErr <= 58;
        const hasEdge =
          absBg >= 2.4 || cStep >= 3.2 || (valley >= 2.0 && valley <= 40) || nG >= 3.8;
        if (isPaperIn && hasEdge) {
          lastGood = u;
          misses = 0;
        } else {
          misses++;
          // Allow bridging up to 3 consecutive misses (spiral holes / rounded corner cutouts)
          if (misses > 3) break;
        }
      }
      return lastGood;
    };

    const negDist = walkDir(-1);
    const posDist = walkDir(1);
    const minExtent = Math.min(w, h) * 0.14;
    return {
      uNeg: -Math.max(minExtent, negDist),
      uPos: Math.max(minExtent, posDist),
      dPerp,
    };
  };

  const maxAxisDist = (ax: number, ay: number): number => {
    let md = Math.hypot(w, h);
    if (ax > 1e-4) md = Math.min(md, (w - 4 - seedX) / ax);
    else if (ax < -1e-4) md = Math.min(md, (seedX - 3) / -ax);
    if (ay > 1e-4) md = Math.min(md, (h - 4 - seedY) / ay);
    else if (ay < -1e-4) md = Math.min(md, (seedY - 3) / -ay);
    return Math.max(12, Math.floor(md));
  };

  // Strict 5x5 Interior + Inner-Border-Strip Purity Evaluator:
  // Rejects quads that enclose slabs of dark desk/mousepad/keyboard while tolerating natural phone shadows on paper!
  const evaluateQuadPurity = (
    q: [CornerPoint, CornerPoint, CornerPoint, CornerPoint]
  ): { meanPurity: number; badFrac: number; edgeBandBadMax: number } => {
    let purSum = 0;
    let badCnt = 0;
    let totalCnt = 0;
    let topBad = 0;
    let botBad = 0;
    let leftBad = 0;
    let rightBad = 0;
    const G = 5;
    for (let gy = 0; gy < G; gy++) {
      const v = 0.09 + (gy / (G - 1)) * 0.82;
      for (let gx = 0; gx < G; gx++) {
        const u = 0.09 + (gx / (G - 1)) * 0.82;
        const ix = Math.round(
          ((1 - u) * (1 - v) * q[0].x +
            u * (1 - v) * q[1].x +
            u * v * q[2].x +
            (1 - u) * v * q[3].x) *
            w
        );
        const iy = Math.round(
          ((1 - u) * (1 - v) * q[0].y +
            u * (1 - v) * q[1].y +
            u * v * q[2].y +
            (1 - u) * v * q[3].y) *
            h
        );
        if (ix >= 0 && ix < w && iy >= 0 && iy < h) {
          const idx = iy * w + ix;
          const dLP = bgL[idx] - baseL;
          const dTone = (dLP < 0 ? -dLP * 0.5 : dLP) + Math.abs(bgC[idx] - baseC) * 1.4;
          purSum += Math.max(0, 1 - dTone / 52);
          const isBad = dTone > 60 ? 1 : 0;
          badCnt += isBad;
          totalCnt++;
          if (gy === 0 && gx >= 1 && gx <= G - 2) topBad += isBad;
          if (gy === G - 1 && gx >= 1 && gx <= G - 2) botBad += isBad;
          if (gx === 0 && gy >= 1 && gy <= G - 2) leftBad += isBad;
          if (gx === G - 1 && gy >= 1 && gy <= G - 2) rightBad += isBad;
        }
      }
    }
    return {
      meanPurity: totalCnt > 0 ? purSum / totalCnt : 0,
      badFrac: totalCnt > 0 ? badCnt / totalCnt : 1,
      edgeBandBadMax: Math.max(topBad, botBad, leftBad, rightBad) / (G - 2),
    };
  };

  // Backwards-compatible scalar helper used by Stage 5 region-grow backup
  const computeInteriorPurity = (
    q: [CornerPoint, CornerPoint, CornerPoint, CornerPoint]
  ): number => evaluateQuadPurity(q).meanPurity;

  // Smart proportional first-enclosure skip check:
  // Strongly prefers the TOP sheet when stacked on other white sheets (both surface steps AND continuous creases!)
  // while ignoring internal dark-text-to-margin drops.
  const hasCloserRealSheetEdge = (
    candidates: ScoredSideLine[],
    outer: ScoredSideLine,
    minStep: number,
    scoreFrac: number
  ): boolean => {
    const reqStep = Math.max(minStep, Math.min(20, outer.surfaceStep) * 0.3);
    return candidates.some((p) => {
      if (p.d >= outer.d - 4) return false;
      if (p.signedStep < -5.5 && outer.signedStep > 20) return false;
      const strongStep =
        p.surfaceStep >= reqStep && p.score >= Math.max(0.42, outer.score * scoreFrac);
      const strongPaperCrease =
        p.creaseSupport >= 0.36 && p.score >= Math.max(0.36, outer.score * 0.34);
      return strongStep || strongPaperCrease;
    });
  };

  // Sub-sample paperMask points once to project tight initial spans for each candidate orientation
  const maskPts: number[] = [];
  if (useMask) {
    const step = Math.max(1, Math.floor(bfsTail / 300));
    for (let i = 0; i < bfsTail; i += step) {
      const idx = bfsQueue[i];
      maskPts.push((idx % w) - seedX, ((idx / w) | 0) - seedY);
    }
  }

  let bestQuad: [CornerPoint, CornerPoint, CornerPoint, CornerPoint] | null = null;
  let bestScore = 0.86; // calibrated confidence threshold (rejects blank walls & random clutter)

  const dMinAxis = Math.max(9, Math.round(Math.min(w, h) * 0.09));
  const cornerMargin = Math.max(w, h) * 0.06;

  // Shared quad combination scorer used by both Anchor-Edge (Stage 3A) and Rotated fallback (Stage 3B)
  const evaluateQuadGrid = (
    topCands: ScoredSideLine[],
    botCands: ScoredSideLine[],
    leftCands: ScoredSideLine[],
    rightCands: ScoredSideLine[],
    extraBonusFn?: (
      lt: ScoredSideLine,
      lb: ScoredSideLine,
      ll: ScoredSideLine,
      lr: ScoredSideLine
    ) => number
  ) => {
    for (let ti = 0; ti < topCands.length; ti++) {
      const lt = topCands[ti];
      for (let bi = 0; bi < botCands.length; bi++) {
        const lb = botCands[bi];
        for (let li = 0; li < leftCands.length; li++) {
          const ll = leftCands[li];
          for (let ri = 0; ri < rightCands.length; ri++) {
            const lr = rightCands[ri];
            const p1 = intersectOrientedLines(lt, ll);
            const p2 = intersectOrientedLines(lt, lr);
            const p3 = intersectOrientedLines(lb, lr);
            const p4 = intersectOrientedLines(lb, ll);
            if (!p1 || !p2 || !p3 || !p4) continue;

            if (
              p1.x < -cornerMargin ||
              p1.x > w + cornerMargin ||
              p1.y < -cornerMargin ||
              p1.y > h + cornerMargin ||
              p2.x < -cornerMargin ||
              p2.x > w + cornerMargin ||
              p2.y < -cornerMargin ||
              p2.y > h + cornerMargin ||
              p3.x < -cornerMargin ||
              p3.x > w + cornerMargin ||
              p3.y < -cornerMargin ||
              p3.y > h + cornerMargin ||
              p4.x < -cornerMargin ||
              p4.x > w + cornerMargin ||
              p4.y < -cornerMargin ||
              p4.y > h + cornerMargin
            ) {
              continue;
            }

            const q = orderCornersTLTRBRBL([
              {
                x: Math.max(0.004, Math.min(0.996, p1.x / w)),
                y: Math.max(0.004, Math.min(0.996, p1.y / h)),
              },
              {
                x: Math.max(0.004, Math.min(0.996, p2.x / w)),
                y: Math.max(0.004, Math.min(0.996, p2.y / h)),
              },
              {
                x: Math.max(0.004, Math.min(0.996, p3.x / w)),
                y: Math.max(0.004, Math.min(0.996, p3.y / h)),
              },
              {
                x: Math.max(0.004, Math.min(0.996, p4.x / w)),
                y: Math.max(0.004, Math.min(0.996, p4.y / h)),
              },
            ]);

            if (!isConvexQuad(q) || !hasValidQuadAngles(q)) continue;
            const ar = quadArea(q);
            if (ar < 0.1 || ar > 0.95) continue;
            const centerMargin = pointInQuadMargin(seed, q);
            if (centerMargin < 0) continue;

            const { meanPurity, badFrac, edgeBandBadMax } = evaluateQuadPurity(q);
            // Hard background-bleeding gate: reject quads enclosing slabs of mousepad/desk/keyboard
            if (badFrac > 0.35 || edgeBandBadMax > 0.7) continue;

            const sideAvg =
              (Math.min(1.75, lt.score) +
                Math.min(1.75, lb.score) +
                Math.min(1.75, ll.score) +
                Math.min(1.75, lr.score)) *
              0.25;
            const minSide = Math.min(lt.score, lb.score, ll.score, lr.score);
            // Give equal first-class credit to both high-contrast desk edges AND continuous paper-on-paper creases
            const realSurfSides =
              (lt.surfaceStep >= 3.0 || lt.creaseSupport >= 0.36 ? 1 : 0) +
              (lb.surfaceStep >= 3.0 || lb.creaseSupport >= 0.36 ? 1 : 0) +
              (ll.surfaceStep >= 3.0 || ll.creaseSupport >= 0.36 ? 1 : 0) +
              (lr.surfaceStep >= 3.0 || lr.creaseSupport >= 0.36 ? 1 : 0);
            const surfBonus = realSurfSides * 0.15;
            const framingBonus =
              ar < 0.22
                ? ar * 0.75
                : ar <= 0.72
                ? 0.165
                : Math.max(0, 0.165 - (ar - 0.72) * 0.65);

            // Decisive skip penalty: outer stack/desk border cannot outscore a closer real top-sheet edge!
            let skipPen = 0;
            if (hasCloserRealSheetEdge(leftCands, ll, 3.6, 0.58)) skipPen += 0.85;
            if (hasCloserRealSheetEdge(rightCands, lr, 3.6, 0.58)) skipPen += 0.85;
            if (hasCloserRealSheetEdge(topCands, lt, 4.0, 0.62)) skipPen += 0.85;
            if (hasCloserRealSheetEdge(botCands, lb, 4.0, 0.62)) skipPen += 0.85;

            const bgPen = badFrac * 2.1 + Math.max(0, edgeBandBadMax - 0.2) * 1.5;

            // Bounded temporal lock-prior bonus: once locked, prevents tie-break edge flipping
            // onto competing folds/background lines while still allowing smooth real movement
            let lockPrior = 0;
            if (prevCorners) {
              const prevDelta =
                (Math.hypot(q[0].x - prevCorners[0].x, q[0].y - prevCorners[0].y) +
                  Math.hypot(q[1].x - prevCorners[1].x, q[1].y - prevCorners[1].y) +
                  Math.hypot(q[2].x - prevCorners[2].x, q[2].y - prevCorners[2].y) +
                  Math.hypot(q[3].x - prevCorners[3].x, q[3].y - prevCorners[3].y)) *
                0.25;
              if (prevDelta < 0.14) {
                lockPrior = 0.28 * (1 - prevDelta / 0.14);
              }
            }

            const extraBonus = extraBonusFn ? extraBonusFn(lt, lb, ll, lr) : 0;

            const total =
              sideAvg * 1.15 +
              minSide * 0.45 +
              meanPurity * 0.8 +
              surfBonus +
              framingBonus +
              lockPrior +
              extraBonus -
              skipPen -
              bgPen;

            if (total > bestScore) {
              bestScore = total;
              bestQuad = q;
            }
          }
        }
      }
    }
  };

  // Stage 3A: Phone-Parallel Anchor-Edge ("Mép chuẩn") Discovery -> Derive Remaining 3 Edges
  // Prioritizes the crispest paper edge nearly parallel to the phone screen border (±17°),
  // measures its physical endpoints, and projects the opposite & 2 perpendicular edges from it.
  let cardSpanL = -w * 0.26;
  let cardSpanR = w * 0.26;
  let cardSpanT = -h * 0.28;
  let cardSpanB = h * 0.28;
  if (maskPts.length >= 40) {
    const xs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < maskPts.length; i += 2) {
      xs.push(maskPts[i]);
      ys.push(maskPts[i + 1]);
    }
    xs.sort((a, b) => a - b);
    ys.sort((a, b) => a - b);
    const p10 = Math.floor(xs.length * 0.1);
    const p90 = Math.min(xs.length - 1, Math.floor(xs.length * 0.9));
    cardSpanL = Math.min(-w * 0.12, Math.max(-w * 0.42, xs[p10] * 0.86));
    cardSpanR = Math.max(w * 0.12, Math.min(w * 0.42, xs[p90] * 0.86));
    cardSpanT = Math.min(-h * 0.12, Math.max(-h * 0.42, ys[p10] * 0.86));
    cardSpanB = Math.max(h * 0.12, Math.min(h * 0.42, ys[p90] * 0.86));
  }

  type CardinalSide = 'T' | 'B' | 'L' | 'R';
  interface AnchorCandidate {
    side: CardinalSide;
    line: ScoredSideLine;
    sameSideCands: ScoredSideLine[];
    anchorScore: number;
  }

  const cardSpecs: Array<{
    side: CardinalSide;
    ax: number;
    ay: number;
    spanNeg: number;
    spanPos: number;
  }> = [
    { side: 'T', ax: 0, ay: -1, spanNeg: cardSpanL, spanPos: cardSpanR },
    { side: 'B', ax: 0, ay: 1, spanNeg: cardSpanL, spanPos: cardSpanR },
    { side: 'L', ax: -1, ay: 0, spanNeg: cardSpanT, spanPos: cardSpanB },
    { side: 'R', ax: 1, ay: 0, spanNeg: cardSpanT, spanPos: cardSpanB },
  ];

  let bestHAnchor: AnchorCandidate | null = null;
  let bestVAnchor: AnchorCandidate | null = null;

  for (let si = 0; si < cardSpecs.length; si++) {
    const spec = cardSpecs[si];
    const maxD = maxAxisDist(spec.ax, spec.ay);
    const cands = scanSide(
      spec.ax,
      spec.ay,
      dMinAxis,
      maxD,
      spec.spanNeg,
      spec.spanPos,
      anchorCoarseTilts,
      0.06,
      0.03
    );
    for (let ci = 0; ci < cands.length; ci++) {
      const ln = cands[ci];
      if (ln.score < 0.42) continue;
      // Closer to parallel with phone border = stronger anchor authority
      const phoneAlignMul = 1 + 0.24 * Math.max(0, 1 - Math.abs(ln.tilt) / 0.35);
      const surfFactor = ln.surfaceStep >= 3.2 || ln.creaseSupport >= 0.36 ? 1.18 : 0.85;
      // Prefer innermost real top-sheet edge as Anchor so measureAnchorExtent measures the TOP sheet, not the stack below!
      const isOuterSkipped = hasCloserRealSheetEdge(cands, ln, 3.6, 0.48);
      const innerMul = isOuterSkipped ? 0.55 : 1.0;
      const anchorScore = ln.score * phoneAlignMul * surfFactor * innerMul;
      const cand: AnchorCandidate = {
        side: spec.side,
        line: ln,
        sameSideCands: cands,
        anchorScore,
      };
      if (spec.side === 'T' || spec.side === 'B') {
        if (!bestHAnchor || anchorScore > bestHAnchor.anchorScore) bestHAnchor = cand;
      } else {
        if (!bestVAnchor || anchorScore > bestVAnchor.anchorScore) bestVAnchor = cand;
      }
    }
  }

  const anchors: AnchorCandidate[] = [];
  if (bestHAnchor) anchors.push(bestHAnchor);
  if (bestVAnchor) anchors.push(bestVAnchor);
  anchors.sort((a, b) => b.anchorScore - a.anchorScore);

  for (let ai = 0; ai < anchors.length; ai++) {
    // Early exit when primary phone-parallel anchor already yields a rock-solid lock
    if (ai > 0 && bestScore >= 3.65) break;
    const anc = anchors[ai];
    const line = anc.line;
    const anx = line.nx;
    const any = line.ny;
    const atx = -any;
    const aty = anx;

    // 1) Measure physical paper endpoints [uNeg, uPos] along the Anchor Edge
    const { uNeg, uPos, dPerp } = measureAnchorExtent(line);
    const anchorLen = Math.max(20, uPos - uNeg);

    // 2) Scan the Opposite edge tightly across the anchor's physical span (note inverted tangent sign!)
    const maxOpp = maxAxisDist(-anx, -any);
    let oppCands = scanSide(
      -anx,
      -any,
      dMinAxis,
      maxOpp,
      -uPos * 0.92,
      -uNeg * 0.92,
      [-0.08, 0, 0.08],
      0.04,
      0.02
    );
    // Pick the innermost strong real sheet edge as opposite anchor (not an outer underlying sheet!)
    const realOppCands = oppCands
      .filter((p) => (p.surfaceStep >= 3.0 || p.creaseSupport >= 0.36) && p.score >= 0.42)
      .sort((a, b) => a.d - b.d);
    const oppAnchor = realOppCands[0] || oppCands[0];
    const estOppD = oppAnchor
      ? oppAnchor.d
      : anc.side === 'T' || anc.side === 'B'
      ? Math.min(maxOpp, h * 0.34)
      : Math.min(maxOpp, w * 0.34);

    // 3) Scan the 2 Perpendicular edges tightly between [Anchor, Opposite]
    // Along P+ (atx, aty), tangent is (-anx, -any) -> Anchor at -dPerp, Opposite at +estOppD
    const maxPPlus = maxAxisDist(atx, aty);
    const pPlusCands = scanSide(
      atx,
      aty,
      dMinAxis,
      maxPPlus,
      -dPerp * 0.92,
      estOppD * 0.92,
      [-0.09, 0, 0.09],
      0.045,
      0.0225
    );
    // Along P- (-atx, -aty), tangent is (+anx, +any) -> Opposite at -estOppD, Anchor at +dPerp
    const maxPMinus = maxAxisDist(-atx, -aty);
    const pMinusCands = scanSide(
      -atx,
      -aty,
      dMinAxis,
      maxPMinus,
      -estOppD * 0.92,
      dPerp * 0.92,
      [-0.09, 0, 0.09],
      0.045,
      0.0225
    );

    // 4) If Opposite side was initially weak, refine it tightly between the crisp perpendicular pair
    const oppWeak = !oppAnchor || (oppAnchor.surfaceStep < 3.5 && oppAnchor.creaseSupport < 0.45);
    if (
      oppWeak &&
      pPlusCands[0] &&
      pMinusCands[0] &&
      (pPlusCands[0].surfaceStep >= 3.0 || pPlusCands[0].creaseSupport >= 0.42) &&
      (pMinusCands[0].surfaceStep >= 3.0 || pMinusCands[0].creaseSupport >= 0.42)
    ) {
      const refOpp = scanSide(
        -anx,
        -any,
        dMinAxis,
        maxOpp,
        -pPlusCands[0].d * 0.92,
        pMinusCands[0].d * 0.92,
        [-0.08, 0, 0.08],
        0.04,
        0.02
      );
      if (refOpp.length > 0) oppCands = refOpp;
    }

    if (oppCands.length === 0 || pPlusCands.length === 0 || pMinusCands.length === 0) {
      continue;
    }

    // Reuse the discovered Anchor Edge directly alongside distinct peaks on its side
    const anchorSideCands: ScoredSideLine[] = [line];
    for (let k = 0; k < anc.sameSideCands.length; k++) {
      const sc = anc.sameSideCands[k];
      if (Math.abs(sc.d - line.d) >= 4) {
        anchorSideCands.push(sc);
        if (anchorSideCands.length >= 3) break;
      }
    }

    // Map (anchor, opp, pMinus, pPlus) to canonical (top, bot, left, right)
    // Verify tangent directions at tilt=0:
    //   T: n=(0,-1) -> t=(1,0)  => P+=R, P-=L
    //   B: n=(0,1)  -> t=(-1,0) => P+=L, P-=R
    //   L: n=(-1,0) -> t=(0,-1) => P+=T, P-=B
    //   R: n=(1,0)  -> t=(0,1)  => P+=B, P-=T
    let topCands: ScoredSideLine[];
    let botCands: ScoredSideLine[];
    let leftCands: ScoredSideLine[];
    let rightCands: ScoredSideLine[];
    if (anc.side === 'T') {
      topCands = anchorSideCands;
      botCands = oppCands;
      leftCands = pMinusCands;
      rightCands = pPlusCands;
    } else if (anc.side === 'B') {
      topCands = oppCands;
      botCands = anchorSideCands;
      leftCands = pPlusCands;
      rightCands = pMinusCands;
    } else if (anc.side === 'L') {
      topCands = pPlusCands;
      botCands = pMinusCands;
      leftCands = anchorSideCands;
      rightCands = oppCands;
    } else {
      topCands = pMinusCands;
      botCands = pPlusCands;
      leftCands = oppCands;
      rightCands = anchorSideCands;
    }

    const phoneAlignBonus = 0.09 * Math.max(0, 1 - Math.abs(line.tilt) / 0.35);
    const tol = Math.max(6, anchorLen * 0.16);
    const targetNegD = -uNeg;
    const targetPosD = uPos;

    evaluateQuadGrid(topCands, botCands, leftCands, rightCands, (lt, lb, ll, lr) => {
      // Endpoint Continuity Bonus: rewards perpendicular edges that snap near the anchor's physical corners
      const dPlus =
        anc.side === 'T' ? lr.d : anc.side === 'B' ? ll.d : anc.side === 'L' ? lt.d : lb.d;
      const dMinus =
        anc.side === 'T' ? ll.d : anc.side === 'B' ? lr.d : anc.side === 'L' ? lb.d : lt.d;
      const errPos = Math.abs(dPlus - targetPosD);
      const errNeg = Math.abs(dMinus - targetNegD);
      const contPos = errPos < tol ? 1 - errPos / tol : 0;
      const contNeg = errNeg < tol ? 1 - errNeg / tol : 0;
      return phoneAlignBonus + (contPos + contNeg) * 0.06;
    });
  }

  // Stage 3B: Rotated-Sheet Fallback (20°-45° diagonal documents or steeply tilted locked frames)
  // Only computes the 90-bin orientation histogram when Stage 3A did not achieve a strong lock!
  let prevSteepTilt = false;
  let prevPhiVal = 0;
  if (prevCorners) {
    const dx = (prevCorners[1].x - prevCorners[0].x) * w;
    const dy = (prevCorners[1].y - prevCorners[0].y) * h;
    if (Math.hypot(dx, dy) > 8) {
      prevPhiVal = ((Math.atan2(dy, dx) % halfPi) + halfPi) % halfPi;
      const tiltFromPhone = Math.min(prevPhiVal, halfPi - prevPhiVal);
      if (tiltFromPhone > 0.28) prevSteepTilt = true;
    }
  }

  if (bestScore < 1.95 || prevSteepTilt) {
    const bins = 90;
    const hist = new Float32Array(bins);
    for (let y = 4; y < h - 4; y += 2) {
      const row = y * w;
      for (let x = 4; x < w - 4; x += 2) {
        const i = row + x;
        if (
          useMask &&
          !paperMask[i - 2] &&
          !paperMask[i + 2] &&
          !paperMask[i - 2 * w] &&
          !paperMask[i + 2 * w]
        ) {
          continue;
        }
        const gx =
          bgL[i + 2 - 2 * w] +
          bgL[i + 2 - w] * 2 +
          bgL[i + 2] * 3 +
          bgL[i + 2 + w] * 2 +
          bgL[i + 2 + 2 * w] -
          (bgL[i - 2 - 2 * w] +
            bgL[i - 2 - w] * 2 +
            bgL[i - 2] * 3 +
            bgL[i - 2 + w] * 2 +
            bgL[i - 2 + 2 * w]);
        const gy =
          bgL[i + 2 * w - 2] +
          bgL[i + 2 * w - 1] * 2 +
          bgL[i + 2 * w] * 3 +
          bgL[i + 2 * w + 1] * 2 +
          bgL[i + 2 * w + 2] -
          (bgL[i - 2 * w - 2] +
            bgL[i - 2 * w - 1] * 2 +
            bgL[i - 2 * w] * 3 +
            bgL[i - 2 * w + 1] * 2 +
            bgL[i - 2 * w + 2]);
        const m = Math.hypot(gx, gy) * (1 / 9);
        if (m < 4) continue;
        const onOuterRim =
          paperMask[i - 2] !== paperMask[i + 2] || paperMask[i - 2 * w] !== paperMask[i + 2 * w];
        const sat = Math.min(1, (m - 3) / 14) * (onOuterRim ? 1.5 : 0.75);
        let ang = Math.atan2(gy, gx);
        ang = ((ang % halfPi) + halfPi) % halfPi;
        const b = Math.min(bins - 1, Math.floor((ang / halfPi) * bins));
        hist[b] += sat;
      }
    }

    const smHist = new Float32Array(bins);
    for (let b = 0; b < bins; b++) {
      smHist[b] =
        hist[(b + bins - 2) % bins] +
        hist[(b + bins - 1) % bins] * 2 +
        hist[b] * 3 +
        hist[(b + 1) % bins] * 2 +
        hist[(b + 2) % bins];
    }
    const refineBinAngle = (peakBin: number): number => {
      let wSum = 0;
      let offSum = 0;
      for (let db = -3; db <= 3; db++) {
        const wt = hist[(peakBin + db + bins) % bins];
        wSum += wt;
        offSum += db * wt;
      }
      const center = peakBin + 0.5 + (wSum > 0 ? offSum / wSum : 0);
      return ((((center / bins) * halfPi) % halfPi) + halfPi) % halfPi;
    };
    const peakBins: number[] = [];
    for (let p = 0; p < 2; p++) {
      let bestB = -1;
      for (let b = 0; b < bins; b++) {
        if (peakBins.some((pb) => Math.min(Math.abs(b - pb), bins - Math.abs(b - pb)) < 5)) {
          continue;
        }
        if (bestB < 0 || smHist[b] > smHist[bestB]) bestB = b;
      }
      if (bestB >= 0 && (p === 0 || smHist[bestB] > smHist[peakBins[0]] * 0.3)) {
        peakBins.push(bestB);
      }
    }
    const phis: number[] = peakBins.length > 0 ? peakBins.map(refineBinAngle) : [0];
    if (prevSteepTilt) {
      const alreadyNear = phis.some((p) => {
        const d = Math.abs(p - prevPhiVal);
        return Math.min(d, halfPi - d) < 0.07;
      });
      if (!alreadyNear) {
        phis.unshift(prevPhiVal);
        if (phis.length > 3) phis.pop();
      }
    }

    for (let pi = 0; pi < phis.length; pi++) {
      if (pi > 0 && bestScore >= 3.5) break;
      const phi = phis[pi];
      const u0x = Math.cos(phi);
      const u0y = Math.sin(phi);
      const u1x = -u0y;
      const u1y = u0x;

      let initSpanL = -w * 0.25;
      let initSpanR = w * 0.25;
      let initSpanT = -h * 0.28;
      let initSpanB = h * 0.28;
      if (maskPts.length >= 40) {
        const proj0: number[] = [];
        const proj1: number[] = [];
        for (let i = 0; i < maskPts.length; i += 2) {
          const dx = maskPts[i];
          const dy = maskPts[i + 1];
          proj0.push(dx * u0x + dy * u0y);
          proj1.push(dx * u1x + dy * u1y);
        }
        proj0.sort((a, b) => a - b);
        proj1.sort((a, b) => a - b);
        const p10 = Math.floor(proj0.length * 0.1);
        const p90 = Math.min(proj0.length - 1, Math.floor(proj0.length * 0.9));
        initSpanL = Math.min(-w * 0.12, Math.max(-w * 0.4, proj0[p10] * 0.84));
        initSpanR = Math.max(w * 0.12, Math.min(w * 0.4, proj0[p90] * 0.84));
        initSpanT = Math.min(-h * 0.12, Math.max(-h * 0.4, proj1[p10] * 0.84));
        initSpanB = Math.max(h * 0.12, Math.min(h * 0.4, proj1[p90] * 0.84));
      }

      const maxT = maxAxisDist(-u1x, -u1y);
      const maxB = maxAxisDist(u1x, u1y);
      const maxL = maxAxisDist(-u0x, -u0y);
      const maxR = maxAxisDist(u0x, u0y);

      const topP = scanSide(-u1x, -u1y, dMinAxis, maxT, initSpanL, initSpanR);
      const botP = scanSide(u1x, u1y, dMinAxis, maxB, initSpanL, initSpanR);
      const topAnchor =
        topP.find((p) => p.surfaceStep >= 3 || p.creaseSupport >= 0.42) || topP[0];
      const botAnchor =
        botP.find((p) => p.surfaceStep >= 3 || p.creaseSupport >= 0.42) || botP[0];
      const estTop = topAnchor ? -topAnchor.d * 0.92 : initSpanT;
      const estBot = botAnchor ? botAnchor.d * 0.92 : initSpanB;

      const leftP = scanSide(-u0x, -u0y, dMinAxis, maxL, estTop, estBot);
      const rightP = scanSide(u0x, u0y, dMinAxis, maxR, estTop, estBot);

      let finalTopP = topP;
      let finalBotP = botP;
      if (leftP[0] && rightP[0]) {
        const estLeft = -leftP[0].d * 0.92;
        const estRight = rightP[0].d * 0.92;
        const spanDiff = Math.abs(estLeft - initSpanL) + Math.abs(estRight - initSpanR);
        const topWeak = !topAnchor || (topAnchor.surfaceStep < 4 && topAnchor.creaseSupport < 0.45);
        const botWeak = !botAnchor || (botAnchor.surfaceStep < 4 && botAnchor.creaseSupport < 0.45);
        if (spanDiff > w * 0.12 || topWeak || botWeak) {
          const refT = scanSide(-u1x, -u1y, dMinAxis, maxT, estLeft, estRight);
          const refB = scanSide(u1x, u1y, dMinAxis, maxB, estLeft, estRight);
          if (refT.length > 0) finalTopP = refT;
          if (refB.length > 0) finalBotP = refB;
        }
      }

      evaluateQuadGrid(finalTopP, finalBotP, leftP, rightP);
    }
  }

  // Stage 5: Ultra-Fast Center-Seeded Region-Grow Backup (ONLY when projection confidence is low,
  // e.g. extreme 35° perspective keystone where opposite sides converge sharply)
  if (!bestQuad || bestScore < 1.35) {
    const visited = new Uint8Array(n);
    const queue = new Int32Array(n);
    const startIdx = seedY * w + seedX;
    let head = 0;
    let tail = 0;
    queue[tail++] = startIdx;
    visited[startIdx] = 1;

    while (head < tail) {
      const cur = queue[head++];
      const cx = cur % w;
      const cy = (cur / w) | 0;
      const curL = bgL[cur];

      const tryGrow = (nIdx: number) => {
        if (visited[nIdx]) return;
        if (Math.abs(bgL[nIdx] - curL) > 5) return;
        if (Math.abs(bgL[nIdx] - baseL) + Math.abs(bgC[nIdx] - baseC) > 28) return;
        visited[nIdx] = 1;
        queue[tail++] = nIdx;
      };

      if (cx > 1) tryGrow(cur - 1);
      if (cx < w - 2) tryGrow(cur + 1);
      if (cy > 1) tryGrow(cur - w);
      if (cy < h - 2) tryGrow(cur + w);
    }

    if (tail >= n * 0.12 && tail <= n * 0.9) {
      const boundary: [number, number][] = [];
      for (let i = 0; i < tail; i++) {
        const idx = queue[i];
        const x = idx % w;
        const y = (idx / w) | 0;
        if (
          x <= 2 ||
          x >= w - 3 ||
          y <= 2 ||
          y >= h - 3 ||
          !visited[idx - 1] ||
          !visited[idx + 1] ||
          !visited[idx - w] ||
          !visited[idx + w]
        ) {
          boundary.push([x, y]);
        }
      }

      if (boundary.length >= 24) {
        const pickExtreme = (scorer: (x: number, y: number) => number): CornerPoint => {
          const best: { s: number; x: number; y: number }[] = [];
          for (let i = 0; i < boundary.length; i++) {
            const [x, y] = boundary[i];
            const s = scorer(x, y);
            if (best.length < 5 || s > best[best.length - 1].s) {
              best.push({ s, x, y });
              best.sort((a, b) => b.s - a.s);
              if (best.length > 5) best.pop();
            }
          }
          const avgX = best.reduce((acc, p) => acc + p.x, 0) / best.length;
          const avgY = best.reduce((acc, p) => acc + p.y, 0) / best.length;
          return {
            x: Math.max(0.005, Math.min(0.995, avgX / w)),
            y: Math.max(0.005, Math.min(0.995, avgY / h)),
          };
        };

        const cand = orderCornersTLTRBRBL([
          pickExtreme((x, y) => -(x + y)),
          pickExtreme((x, y) => x - y),
          pickExtreme((x, y) => x + y),
          pickExtreme((x, y) => y - x),
        ]);

        if (
          isConvexQuad(cand) &&
          hasValidQuadAngles(cand) &&
          pointInQuadMargin(seed, cand) >= 0
        ) {
          const ar = quadArea(cand);
          if (ar >= 0.12 && ar <= 0.92) {
            // Verify real perimeter contrast on bgL so blank walls can never false-lock
            let stepHits = 0;
            let stepSamples = 0;
            const qCx = (cand[0].x + cand[1].x + cand[2].x + cand[3].x) * 0.25 * w;
            const qCy = (cand[0].y + cand[1].y + cand[2].y + cand[3].y) * 0.25 * h;
            for (let side = 0; side < 4; side++) {
              const p0 = cand[side];
              const p1 = cand[(side + 1) % 4];
              const x0 = p0.x * w;
              const y0 = p0.y * h;
              const x1 = p1.x * w;
              const y1 = p1.y * h;
              const len = Math.max(1, Math.hypot(x1 - x0, y1 - y0));
              let nx = -(y1 - y0) / len;
              let ny = (x1 - x0) / len;
              if (nx * (qCx - (x0 + x1) * 0.5) + ny * (qCy - (y0 + y1) * 0.5) < 0) {
                nx = -nx;
                ny = -ny;
              }
              for (let s = 1; s <= 12; s++) {
                const t = s / 13;
                const px = x0 + (x1 - x0) * t;
                const py = y0 + (y1 - y0) * t;
                const inX = Math.round(px + nx * 3);
                const inY = Math.round(py + ny * 3);
                const outX = Math.round(px - nx * 4);
                const outY = Math.round(py - ny * 4);
                if (
                  inX >= 0 &&
                  inX < w &&
                  inY >= 0 &&
                  inY < h &&
                  outX >= 0 &&
                  outX < w &&
                  outY >= 0 &&
                  outY < h
                ) {
                  stepSamples++;
                  const diff =
                    Math.abs(bgL[inY * w + inX] - bgL[outY * w + outX]) +
                    Math.abs(bgC[inY * w + inX] - bgC[outY * w + outX]);
                  if (diff >= 10) stepHits++;
                }
              }
            }
            const edgeRatio = stepSamples > 0 ? stepHits / stepSamples : 0;
            const backupScore = edgeRatio * 1.55 + computeInteriorPurity(cand) * 0.55;
            if (edgeRatio >= 0.45 && backupScore > bestScore) {
              bestScore = backupScore;
              bestQuad = cand;
            }
          }
        }
      }
    }
  }

  if (!bestQuad) {
    return { corners: DEFAULT_CORNERS, detected: false, confidence: 0, sharpness, glareRatio };
  }

  // Stage 6: Sub-Pixel ±3px Physical Edge Polish
  // Snaps each of the 4 sides tightly onto the exact peak gradient / paper-on-paper shadow crease
  // so no thin desk strip or underlying sheet border leaks into the warped scan!
  const sampleBilinearF = (arr: Float32Array, px: number, py: number): number => {
    const cx = Math.max(0, Math.min(w - 1.001, px));
    const cy = Math.max(0, Math.min(h - 1.001, py));
    const x0 = Math.floor(cx);
    const y0 = Math.floor(cy);
    const fx = cx - x0;
    const fy = cy - y0;
    const i00 = y0 * w + x0;
    return (
      arr[i00] * (1 - fx) * (1 - fy) +
      arr[i00 + 1] * fx * (1 - fy) +
      arr[i00 + w] * (1 - fx) * fy +
      arr[i00 + w + 1] * fx * fy
    );
  };

  const qCx = (bestQuad[0].x + bestQuad[1].x + bestQuad[2].x + bestQuad[3].x) * 0.25 * w;
  const qCy = (bestQuad[0].y + bestQuad[1].y + bestQuad[2].y + bestQuad[3].y) * 0.25 * h;
  const sideLines: Array<{ nx: number; ny: number; c: number }> = [];
  for (let s = 0; s < 4; s++) {
    const p0 = bestQuad[s];
    const p1 = bestQuad[(s + 1) % 4];
    const x0 = p0.x * w;
    const y0 = p0.y * h;
    const x1 = p1.x * w;
    const y1 = p1.y * h;
    const len = Math.max(1, Math.hypot(x1 - x0, y1 - y0));
    let nx = -(y1 - y0) / len;
    let ny = (x1 - x0) / len;
    // Ensure (nx, ny) points OUTWARD from quad center
    if (nx * ((x0 + x1) * 0.5 - qCx) + ny * ((y0 + y1) * 0.5 - qCy) < 0) {
      nx = -nx;
      ny = -ny;
    }
    const tx = -ny;
    const ty = nx;
    const baseC = nx * x0 + ny * y0;

    let bestDelta = 0;
    let bestEdgeVal = -1e9;
    let bestSideDarkDrop = 0;
    const SAMPLES = 21;
    for (let dStep = -8; dStep <= 5; dStep++) {
      const delta = dStep * 0.5;
      let acc = 0;
      let dropAcc = 0;
      let cnt = 0;
      for (let k = 0; k < SAMPLES; k++) {
        const t = 0.08 + (0.84 * k) / (SAMPLES - 1);
        const px = x0 + (x1 - x0) * t + nx * delta;
        const py = y0 + (y1 - y0) * t + ny * delta;
        if (px < 3 || px >= w - 3 || py < 3 || py >= h - 3) continue;
        const gx = sampleBilinearF(gradX, px, py);
        const gy = sampleBilinearF(gradY, px, py);
        const gNorm = Math.abs(gx * nx + gy * ny);
        const gTang = Math.abs(gx * tx + gy * ty);
        const midL = sampleBilinearF(smL, px, py);
        const inL = sampleBilinearF(smL, px - nx * 2.2, py - ny * 2.2);
        const outL = sampleBilinearF(smL, px + nx * 2.2, py + ny * 2.2);
        const valley = Math.max(0, Math.min(inL, outL) - midL);
        const stepL = Math.max(0, inL - outL);

        // Inward Paper-Edge Lock: when paper is brighter than desk/shadow,
        // penalize standing outside on the dark shadow/desk lip (midL << inL) so the cut line
        // stays cleanly inside the white paper edge rather than hugging the outer shadow border!
        const darkLipPenalty = stepL > 10 ? Math.max(0, inL - midL - 4) * 0.62 : 0;
        const local =
          Math.max(0, gNorm - gTang * 0.42) +
          valley * 1.1 +
          stepL * 0.45 -
          darkLipPenalty;
        acc += Math.max(-12, Math.min(28, local));
        dropAcc += stepL;
        cnt++;
      }
      if (cnt >= 8) {
        // Gentle anchor prior slightly favoring inward precision (delta <= 0) over outward spillover
        const anchorPenalty = delta > 0 ? delta * 0.72 : -delta * 0.42;
        const val = acc / cnt - anchorPenalty;
        if (val > bestEdgeVal) {
          bestEdgeVal = val;
          bestDelta = delta;
          bestSideDarkDrop = dropAcc / cnt;
        }
      }
    }
    // Subtle inward micro-inset (-0.45px in detection space) on high-contrast dark-desk borders
    // to eliminate sub-pixel bilinear dark-bleed halos along the outer rim.
    const inwardSafety = bestSideDarkDrop >= 16 ? -0.45 : 0;
    sideLines.push({ nx, ny, c: baseC + bestDelta + inwardSafety });
  }

  const intersectSide = (
    a: { nx: number; ny: number; c: number },
    b: { nx: number; ny: number; c: number }
  ): CornerPoint | null => {
    const det = a.nx * b.ny - a.ny * b.nx;
    if (Math.abs(det) < 1e-4) return null;
    const ix = (a.c * b.ny - a.ny * b.c) / det;
    const iy = (a.nx * b.c - a.c * b.nx) / det;
    if (!Number.isFinite(ix) || !Number.isFinite(iy)) return null;
    return {
      x: Math.max(0.002, Math.min(0.998, ix / w)),
      y: Math.max(0.002, Math.min(0.998, iy / h)),
    };
  };

  // Sides: 0=top(TL->TR), 1=right(TR->BR), 2=bottom(BR->BL), 3=left(BL->TL)
  const pTL = intersectSide(sideLines[0], sideLines[3]);
  const pTR = intersectSide(sideLines[0], sideLines[1]);
  const pBR = intersectSide(sideLines[2], sideLines[1]);
  const pBL = intersectSide(sideLines[2], sideLines[3]);
  if (pTL && pTR && pBR && pBL) {
    const polished: [CornerPoint, CornerPoint, CornerPoint, CornerPoint] = [pTL, pTR, pBR, pBL];
    const maxShift = Math.max(
      Math.hypot(pTL.x - bestQuad[0].x, pTL.y - bestQuad[0].y),
      Math.hypot(pTR.x - bestQuad[1].x, pTR.y - bestQuad[1].y),
      Math.hypot(pBR.x - bestQuad[2].x, pBR.y - bestQuad[2].y),
      Math.hypot(pBL.x - bestQuad[3].x, pBL.y - bestQuad[3].y)
    );
    if (
      maxShift <= 0.035 &&
      isConvexQuad(polished) &&
      hasValidQuadAngles(polished) &&
      quadArea(polished) >= 0.1
    ) {
      bestQuad = polished;
    }
  }

  return {
    corners: bestQuad,
    detected: true,
    confidence: Math.min(0.99, Math.max(0.55, bestScore / 3.2)),
    sharpness,
    glareRatio,
  };
}

export async function detectDocumentCornersFromDataUrl(
  dataUrl: string,
  options?: { plasticSleeve?: boolean; prevCorners?: [CornerPoint, CornerPoint, CornerPoint, CornerPoint] }
): Promise<CornerDetectionResult> {
  const img = await loadImageFromUrl(dataUrl);
  return detectDocumentCornersFromSource(img, undefined, {
    maxSide: 440,
    plasticSleeve: options?.plasticSleeve,
    prevCorners: options?.prevCorners,
  });
}

/**
 * Post-Shutter High-Res Corner Refinement (640px):
 * Takes the rough 220px live-viewfinder corners (or manual draft corners) and re-locks all 4 edges
 * directly onto the actual captured high-res photograph, eliminating shutter hand-shake & 220px rounding drift!
 */
export async function refineDocumentCornersHighRes(
  dataUrl: string,
  initialCorners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint],
  options?: { plasticSleeve?: boolean; maxSearchPct?: number }
): Promise<[CornerPoint, CornerPoint, CornerPoint, CornerPoint]> {
  try {
    const img = await loadImageFromUrl(dataUrl);
    const maxSide = 640;
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height, 1));
    const w = Math.max(96, Math.round(img.width * scale));
    const h = Math.max(96, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return initialCorners;
    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);
    const n = w * h;

    const luma = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = i * 4;
      luma[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
    }

    // Light 3x3 smooth + Sobel gradient
    const smL = new Float32Array(n);
    const gradX = new Float32Array(n);
    const gradY = new Float32Array(n);
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        smL[i] =
          (luma[i - w - 1] +
            luma[i - w] * 2 +
            luma[i - w + 1] +
            luma[i - 1] * 2 +
            luma[i] * 4 +
            luma[i + 1] * 2 +
            luma[i + w - 1] +
            luma[i + w] * 2 +
            luma[i + w + 1]) *
          0.0625;
      }
    }
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        gradX[i] =
          (smL[i - w + 1] +
            smL[i + 1] * 2 +
            smL[i + w + 1] -
            (smL[i - w - 1] + smL[i - 1] * 2 + smL[i + w - 1])) *
          0.25;
        gradY[i] =
          (smL[i + w - 1] +
            smL[i + w] * 2 +
            smL[i + w + 1] -
            (smL[i - w - 1] + smL[i - w] * 2 + smL[i - w + 1])) *
          0.25;
      }
    }

    const sampleF = (arr: Float32Array, px: number, py: number): number => {
      const cx = Math.max(0, Math.min(w - 1.001, px));
      const cy = Math.max(0, Math.min(h - 1.001, py));
      const x0 = Math.floor(cx);
      const y0 = Math.floor(cy);
      const fx = cx - x0;
      const fy = cy - y0;
      const i00 = y0 * w + x0;
      return (
        arr[i00] * (1 - fx) * (1 - fy) +
        arr[i00 + 1] * fx * (1 - fy) +
        arr[i00 + w] * (1 - fx) * fy +
        arr[i00 + w + 1] * fx * fy
      );
    };

    // Estimate interior paper brightness inside the initial quad
    const interiorSamples: number[] = [];
    for (let gy = 1; gy <= 5; gy++) {
      const v = 0.14 + (gy / 6) * 0.72;
      for (let gx = 1; gx <= 5; gx++) {
        const u = 0.14 + (gx / 6) * 0.72;
        const px =
          ((1 - u) * (1 - v) * initialCorners[0].x +
            u * (1 - v) * initialCorners[1].x +
            u * v * initialCorners[2].x +
            (1 - u) * v * initialCorners[3].x) *
          w;
        const py =
          ((1 - u) * (1 - v) * initialCorners[0].y +
            u * (1 - v) * initialCorners[1].y +
            u * v * initialCorners[2].y +
            (1 - u) * v * initialCorners[3].y) *
          h;
        interiorSamples.push(sampleF(smL, px, py));
      }
    }
    interiorSamples.sort((a, b) => a - b);
    const paperRefL = interiorSamples[Math.floor(interiorSamples.length * 0.75)] || 200;

    const qCx =
      (initialCorners[0].x + initialCorners[1].x + initialCorners[2].x + initialCorners[3].x) *
      0.25 *
      w;
    const qCy =
      (initialCorners[0].y + initialCorners[1].y + initialCorners[2].y + initialCorners[3].y) *
      0.25 *
      h;

    const maxSearchPx = Math.max(6, Math.round(Math.min(w, h) * (options?.maxSearchPct ?? 0.042)));
    const sideLines: Array<{ nx: number; ny: number; c: number }> = [];

    for (let s = 0; s < 4; s++) {
      const p0 = initialCorners[s];
      const p1 = initialCorners[(s + 1) % 4];
      const x0 = p0.x * w;
      const y0 = p0.y * h;
      const x1 = p1.x * w;
      const y1 = p1.y * h;
      const len = Math.max(1, Math.hypot(x1 - x0, y1 - y0));
      let nx = -(y1 - y0) / len;
      let ny = (x1 - x0) / len;
      // Outward normal
      if (nx * ((x0 + x1) * 0.5 - qCx) + ny * ((y0 + y1) * 0.5 - qCy) < 0) {
        nx = -nx;
        ny = -ny;
      }
      const tx = -ny;
      const ty = nx;
      const baseC = nx * x0 + ny * y0;

      let bestDelta = 0;
      let bestScore = -1e9;
      let bestDarkDrop = 0;
      const SAMPLES = 27;

      // Search more generously inward (-maxSearchPx) than outward (+maxSearchPx * 0.7)
      const minD = -maxSearchPx;
      const maxD = Math.round(maxSearchPx * 0.7);
      for (let delta = minD; delta <= maxD; delta += 0.75) {
        let acc = 0;
        let dropAcc = 0;
        let cnt = 0;
        for (let k = 0; k < SAMPLES; k++) {
          const t = 0.07 + (0.86 * k) / (SAMPLES - 1);
          const px = x0 + (x1 - x0) * t + nx * delta;
          const py = y0 + (y1 - y0) * t + ny * delta;
          if (px < 4 || px >= w - 4 || py < 4 || py >= h - 4) continue;
          const gx = sampleF(gradX, px, py);
          const gy = sampleF(gradY, px, py);
          const gNorm = Math.abs(gx * nx + gy * ny);
          const gTang = Math.abs(gx * tx + gy * ty);
          const midL = sampleF(smL, px, py);
          const inL = sampleF(smL, px - nx * 3.0, py - ny * 3.0);
          const outL = sampleF(smL, px + nx * 3.0, py + ny * 3.0);

          // Reject glare-blown lines in plastic-sleeve mode
          if (options?.plasticSleeve && midL > 246 && outL > 236) continue;

          const valley = Math.max(0, Math.min(inL, outL) - midL);
          const stepL = Math.max(0, inL - outL);
          const inPaperMatch = Math.max(0, 1 - Math.abs(inL - paperRefL) / 55);
          const darkLipPenalty = stepL > 10 ? Math.max(0, inL - midL - 4) * 0.65 : 0;
          const local =
            (Math.max(0, gNorm - gTang * 0.45) + valley * 1.1 + stepL * 0.42) *
              (0.45 + 0.55 * inPaperMatch) -
            darkLipPenalty;
          acc += Math.max(-12, Math.min(32, local));
          dropAcc += stepL;
          cnt++;
        }
        if (cnt >= 10) {
          const prior = delta > 0 ? delta * 0.32 : -delta * 0.16;
          const score = acc / cnt - prior;
          if (score > bestScore) {
            bestScore = score;
            bestDelta = delta;
            bestDarkDrop = dropAcc / cnt;
          }
        }
      }

      // Clean inward safety shave on high-contrast dark desk edges (~0.18% inward)
      const safetyInset = bestDarkDrop >= 16 ? -Math.max(1.0, Math.min(w, h) * 0.0022) : 0;
      sideLines.push({ nx, ny, c: baseC + bestDelta + safetyInset });
    }

    const intersect = (
      a: { nx: number; ny: number; c: number },
      b: { nx: number; ny: number; c: number }
    ): CornerPoint | null => {
      const det = a.nx * b.ny - a.ny * b.nx;
      if (Math.abs(det) < 1e-4) return null;
      const ix = (a.c * b.ny - a.ny * b.c) / det;
      const iy = (a.nx * b.c - a.c * b.nx) / det;
      if (!Number.isFinite(ix) || !Number.isFinite(iy)) return null;
      return {
        x: Math.max(0.002, Math.min(0.998, ix / w)),
        y: Math.max(0.002, Math.min(0.998, iy / h)),
      };
    };

    const pTL = intersect(sideLines[0], sideLines[3]);
    const pTR = intersect(sideLines[0], sideLines[1]);
    const pBR = intersect(sideLines[2], sideLines[1]);
    const pBL = intersect(sideLines[2], sideLines[3]);
    if (pTL && pTR && pBR && pBL) {
      const refined: [CornerPoint, CornerPoint, CornerPoint, CornerPoint] = [pTL, pTR, pBR, pBL];
      const maxShift = Math.max(
        Math.hypot(pTL.x - initialCorners[0].x, pTL.y - initialCorners[0].y),
        Math.hypot(pTR.x - initialCorners[1].x, pTR.y - initialCorners[1].y),
        Math.hypot(pBR.x - initialCorners[2].x, pBR.y - initialCorners[2].y),
        Math.hypot(pBL.x - initialCorners[3].x, pBL.y - initialCorners[3].y)
      );
      if (
        maxShift <= 0.055 &&
        isConvexQuad(refined) &&
        hasValidQuadAngles(refined) &&
        quadArea(refined) >= 0.08
      ) {
        return refined;
      }
    }
    return initialCorners;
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

// Solve 8x8 linear system A * h = b for planar homography (dest -> src)
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[maxRow][col])) {
        maxRow = row;
      }
    }
    const tmp = M[col];
    M[col] = M[maxRow];
    M[maxRow] = tmp;

    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-12) continue;

    for (let j = col; j <= n; j++) {
      M[col][j] /= pivot;
    }

    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j++) {
        M[row][j] -= factor * M[col][j];
      }
    }
  }

  return M.map((row) => (Number.isFinite(row[n]) ? row[n] : 0));
}

function computeHomography(
  dstPts: [number, number][],
  srcPts: [number, number][]
): number[] {
  const A: number[][] = [];
  const b: number[] = [];

  for (let i = 0; i < 4; i++) {
    const [dx, dy] = dstPts[i];
    const [sx, sy] = srcPts[i];
    A.push([dx, dy, 1, 0, 0, 0, -dx * sx, -dy * sx]);
    b.push(sx);
    A.push([0, 0, 0, dx, dy, 1, -dx * sy, -dy * sy]);
    b.push(sy);
  }

  const h = solveLinearSystem(A, b);
  return [...h, 1];
}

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
 * Catmull-Rom cubic kernel for razor-sharp perspective warping (eliminates bilinear blur on fine text).
 */
function cubicWeight(t: number): number {
  const a = Math.abs(t);
  if (a <= 1) return (1.5 * a - 2.5) * a * a + 1;
  if (a < 2) return ((-0.5 * a + 2.5) * a - 4) * a + 2;
  return 0;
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
        const wy = dy === 0 ? 2 : 1;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = Math.max(0, Math.min(gw - 1, x + dx));
          const wt = wy * (dx === 0 ? 2 : 1);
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
  // Finer macro grid tracks sharper phone/hand shadows & plastic glare hotspots tightly without text halos
  const gw = Math.max(16, Math.min(32, Math.round(w / 68)));
  const gh = Math.max(16, Math.min(40, Math.round(h / 68)));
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

      const stepX = Math.max(1, Math.floor((x1 - x0) / 18));
      const stepY = Math.max(1, Math.floor((y1 - y0) / 18));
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
        // 90th percentile isolates true paper background even across dense text paragraphs
        bgR[idx] = Math.max(45, pickPercentile(histR, count, 0.9));
        bgG[idx] = Math.max(45, pickPercentile(histG, count, 0.9));
        bgB[idx] = Math.max(45, pickPercentile(histB, count, 0.9));
        bgLuma[idx] = Math.max(45, pickPercentile(histL, count, 0.9));
        minLuma[idx] = pickPercentile(histL, count, 0.05);
      } else {
        bgR[idx] = bgG[idx] = bgB[idx] = bgLuma[idx] = 246;
        minLuma[idx] = 246;
      }
    }
  }

  // Clamp dark photo blocks gently while allowing strong hand/phone shadows (down to 44% luma) to whiten fully
  const sortedL = Array.from(bgLuma).sort((a, b) => a - b);
  const globalLuma = sortedL[Math.floor(sortedL.length * 0.78)] || 215;
  const minPaperFloor = Math.max(52, globalLuma * 0.44);
  for (let i = 0; i < bgLuma.length; i++) {
    if (bgLuma[i] < minPaperFloor) {
      const lift = minPaperFloor / Math.max(1, bgLuma[i]);
      bgR[i] = Math.min(255, bgR[i] * lift);
      bgG[i] = Math.min(255, bgG[i] * lift);
      bgB[i] = Math.min(255, bgB[i] * lift);
      bgLuma[i] = minPaperFloor;
    }
  }

  // Single 3x3 Gaussian pass keeps shadow boundaries tight while remaining completely smooth & halo-free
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
    const gainCap = (isAntiGlare ? 3.55 : 3.25) + coloredPaperFactor * 0.65;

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
        const gainR = Math.min(gainCap, paperNormCeiling / Math.max(42, targetR));
        const gainG = Math.min(gainCap, paperNormCeiling / Math.max(42, targetG));
        const gainB = Math.min(gainCap, paperNormCeiling / Math.max(42, targetB));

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
        const gainR = Math.min(3.25, 254 / Math.max(42, locR));
        const gainG = Math.min(3.25, 254 / Math.max(42, locG));
        const gainB = Math.min(3.25, 254 / Math.max(42, locB));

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
        const normR = Math.min(255, (data[p] / Math.max(42, locR)) * 254);
        const normG = Math.min(255, (data[p + 1] / Math.max(42, locG)) * 254);
        const normB = Math.min(255, (data[p + 2] / Math.max(42, locB)) * 254);
        const norm = 0.299 * normR + 0.587 * normG + 0.114 * normB;

        const t = smoothstep(adjustedCut - rampHalf, adjustedCut + rampHalf, norm);
        const out = clampByte(inkFloor + t * (paperCeiling - inkFloor));
        data[p] = data[p + 1] = data[p + 2] = out;
      }
    }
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
 * Dual-Scale Luminance-Only Edge-Aware Unsharp Mask + Local Stroke Clarity:
 * Combines a fine 3x3 detail pass (sharpens Vietnamese diacritics & thin serif strokes)
 * with a medium 5x5 local clarity pass (snaps slightly soft mobile-camera focus into crisp print)
 * strictly on Luminance (Y) so stamps, signatures, and clean white paper stay halo- and speckle-free.
 */
export function applyAdaptiveSharpen(imageData: ImageData, amount: number): ImageData {
  if (amount <= 0.02) return imageData;
  const { width: w, height: h, data } = imageData;
  if (w < 8 || h < 8) return imageData;

  const n = w * h;
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    luma[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }

  // Fast separable 5-tap Gaussian blur [1, 4, 6, 4, 1]/16 for medium-scale stroke clarity
  const tmpH = new Float32Array(n);
  const blur5 = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    tmpH[row] = luma[row];
    tmpH[row + 1] = luma[row + 1];
    tmpH[row + w - 2] = luma[row + w - 2];
    tmpH[row + w - 1] = luma[row + w - 1];
    for (let x = 2; x < w - 2; x++) {
      const i = row + x;
      tmpH[i] =
        (luma[i - 2] + luma[i - 1] * 4 + luma[i] * 6 + luma[i + 1] * 4 + luma[i + 2]) * 0.0625;
    }
  }
  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const i = row + x;
      blur5[i] =
        (tmpH[i - 2 * w] +
          tmpH[i - w] * 4 +
          tmpH[i] * 6 +
          tmpH[i + w] * 4 +
          tmpH[i + 2 * w]) *
        0.0625;
    }
  }

  // Crisp text-aware noise gate (4.0) keeps pure white paper noise-free while sharpening fine strokes
  const threshold = 4.0;

  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const i = row + x;
      const c = luma[i];
      if (c >= 247) continue;

      const blur3 =
        (luma[i - w - 1] +
          luma[i - w] * 2 +
          luma[i - w + 1] +
          luma[i - 1] * 2 +
          c * 4 +
          luma[i + 1] * 2 +
          luma[i + w - 1] +
          luma[i + w] * 2 +
          luma[i + w + 1]) *
        0.0625;

      const diffFine = c - blur3;
      const diffMed = c - blur5[i];
      const diff = diffFine * 0.72 + diffMed * 0.34;
      const absDiff = Math.abs(diff);
      if (absDiff < threshold) continue;

      // Strong asymmetric ink-edge deepening: darkens character strokes crisply (1.42x) while suppressing
      // bright ringing halos (0.45x) so small Vietnamese text reads like laser print
      const asym = diff < 0 ? 1.42 : 0.45;
      const gain = amount * asym * smoothstep(threshold, threshold + 14, absDiff);
      const delta = Math.max(-58, Math.min(28, diff * gain));

      const p = i * 4;
      data[p] = clampByte(data[p] + delta);
      data[p + 1] = clampByte(data[p + 1] + delta);
      data[p + 2] = clampByte(data[p + 2] + delta);
    }
  }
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

/**
 * Estimates true physical W/H aspect ratio of a perspective-foreshortened planar rectangle
 * (Zhang / White-Seitz principal-point formula) with safe fallback to side-length ratio.
 */
function estimatePerspectiveRectAspect(
  srcPts: [number, number][],
  imgW: number,
  imgH: number
): number {
  const topW = Math.hypot(srcPts[1][0] - srcPts[0][0], srcPts[1][1] - srcPts[0][1]);
  const botW = Math.hypot(srcPts[2][0] - srcPts[3][0], srcPts[2][1] - srcPts[3][1]);
  const leftH = Math.hypot(srcPts[3][0] - srcPts[0][0], srcPts[3][1] - srcPts[0][1]);
  const rightH = Math.hypot(srcPts[2][0] - srcPts[1][0], srcPts[2][1] - srcPts[1][1]);
  const avgW = (topW + botW) * 0.5;
  const avgH = (leftH + rightH) * 0.5;
  const naiveAspect = avgW / Math.max(1, avgH);

  // Use principal point at image center (u0, v0)
  const u0 = imgW * 0.5;
  const v0 = imgH * 0.5;
  const m1x = srcPts[0][0] - u0;
  const m1y = srcPts[0][1] - v0;
  const m2x = srcPts[1][0] - u0;
  const m2y = srcPts[1][1] - v0;
  const m4x = srcPts[2][0] - u0;
  const m4y = srcPts[2][1] - v0;
  const m3x = srcPts[3][0] - u0;
  const m3y = srcPts[3][1] - v0;

  // Cross products for projective depth ratios k2, k3
  const detBase = (m2x - m4x) * (m3y - m4y) - (m2y - m4y) * (m3x - m4x);
  if (Math.abs(detBase) < 1e-3) return naiveAspect;

  const k2 = ((m1x - m4x) * (m3y - m4y) - (m1y - m4y) * (m3x - m4x)) / detBase;
  const k3 = ((m2x - m4x) * (m1y - m4y) - (m2y - m4y) * (m1x - m4x)) / detBase;
  if (!Number.isFinite(k2) || !Number.isFinite(k3) || Math.abs(k2 - 1) + Math.abs(k3 - 1) < 0.04) {
    return naiveAspect;
  }

  const numF =
    -(
      (k2 * m2x - m1x) * (k3 * m3x - m1x) +
      (k2 * m2y - m1y) * (k3 * m3y - m1y)
    );
  const denF = (k2 - 1) * (k3 - 1);
  if (Math.abs(denF) < 1e-5) return naiveAspect;
  const fSq = numF / denF;
  const minF = Math.min(imgW, imgH) * 0.45;
  const maxF = Math.max(imgW, imgH) * 3.2;
  if (!Number.isFinite(fSq) || fSq < minF * minF || fSq > maxF * maxF) {
    return naiveAspect;
  }

  const wSq =
    (k2 * m2x - m1x) ** 2 + (k2 * m2y - m1y) ** 2 + (k2 - 1) ** 2 * fSq;
  const hSq =
    (k3 * m3x - m1x) ** 2 + (k3 * m3y - m1y) ** 2 + (k3 - 1) ** 2 * fSq;
  if (wSq <= 1 || hSq <= 1) return naiveAspect;

  const estAspect = Math.sqrt(wSq / hSq);
  // Sanity-guard against extreme noise: stay within [0.72x .. 1.38x] of naive ratio
  if (
    !Number.isFinite(estAspect) ||
    estAspect < naiveAspect * 0.72 ||
    estAspect > naiveAspect * 1.38
  ) {
    return naiveAspect;
  }
  return estAspect;
}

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
    return darker > 30 || cDist > 34;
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

  // Only replace if edge-bleed region is a realistic thin rim (< 3.5% of page area)
  if (qTail > 0 && qTail < cw * ch * 0.035) {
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
  sharpness?: number; // 0..100 (default 60 — razor-crisp document text)
  rotation: number;
  skewAngle?: number; // fine deskew in degrees (-8..+8)
  eraseStrokes?: ScanEraseStroke[];
  autoTrimBorder?: boolean; // default true — smart post-warp foreign rim trim + curved edge cleanup
  aspectPreset?: ScanAspectPreset; // default 'auto' (perspective-corrected ratio) or any of 12 named paper sizes
  maxDimension?: number;
}): Promise<{ dataUrl: string; width: number; height: number }> {
  const {
    originalDataUrl,
    corners,
    filter,
    inkLayer,
    brightness,
    contrast,
    sharpness = 60,
    rotation,
    skewAngle = 0,
    eraseStrokes,
    autoTrimBorder = true,
    aspectPreset = 'auto',
    maxDimension = 2800,
  } = options;

  const img = await loadImageFromUrl(originalDataUrl);

  const fullFrame = isFullFrameCorners(corners);
  const srcMax = fullFrame ? maxDimension : Math.min(4096, Math.max(maxDimension * 1.5, 3600));
  const srcScale = Math.min(1, srcMax / Math.max(img.width, img.height));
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
    const srcPts: [number, number][] = corners.map((p) => [p.x * srcW, p.y * srcH]);
    const topW = Math.hypot(srcPts[1][0] - srcPts[0][0], srcPts[1][1] - srcPts[0][1]);
    const botW = Math.hypot(srcPts[2][0] - srcPts[3][0], srcPts[2][1] - srcPts[3][1]);
    const leftH = Math.hypot(srcPts[3][0] - srcPts[0][0], srcPts[3][1] - srcPts[0][1]);
    const rightH = Math.hypot(srcPts[2][0] - srcPts[1][0], srcPts[2][1] - srcPts[1][1]);

    let outW = Math.max(120, Math.round(Math.max(topW, botW)));
    let outH = Math.max(120, Math.round(Math.max(leftH, rightH)));

    // Perspective-Corrected Aspect Ratio OR Explicit Paper/Card Preset (13 diverse document types!)
    const presetMeta = SCAN_ASPECT_PRESETS.find((p) => p.id === aspectPreset);
    const estAspect = estimatePerspectiveRectAspect(srcPts, srcW, srcH);
    let targetAspect = estAspect;
    if (presetMeta && presetMeta.shortOverLong !== null) {
      const isLandscape = estAspect > 1.04;
      targetAspect = isLandscape ? 1 / presetMeta.shortOverLong : presetMeta.shortOverLong;
    }
    const maxEdgeRaw = Math.max(outW, outH);
    if (targetAspect >= 1) {
      outW = Math.max(120, Math.round(maxEdgeRaw));
      outH = Math.max(120, Math.round(maxEdgeRaw / targetAspect));
    } else {
      outH = Math.max(120, Math.round(maxEdgeRaw));
      outW = Math.max(120, Math.round(maxEdgeRaw * targetAspect));
    }

    const rawLong = Math.max(outW, outH);

    // Upscale distant/small crops via Catmull-Rom bicubic (up to 2.2x, target >= 1800px long side)
    // so Vietnamese diacritics stay razor sharp instead of blurry when cropped from medium distance!
    const minTargetLong = maxDimension > 800 ? Math.min(maxDimension, 1800) : 0;
    let outScale = Math.min(1, maxDimension / rawLong);
    if (minTargetLong > 0 && rawLong < minTargetLong) {
      outScale = Math.min(2.2, minTargetLong / rawLong);
    }
    outW = Math.max(120, Math.round(outW * outScale));
    outH = Math.max(120, Math.round(outH * outScale));

    const dstPts: [number, number][] = [
      [0, 0],
      [outW - 1, 0],
      [outW - 1, outH - 1],
      [0, outH - 1],
    ];

    const H = computeHomography(dstPts, srcPts);
    const srcData = srcCtx.getImageData(0, 0, srcW, srcH).data;

    warpedCanvas = document.createElement('canvas');
    warpedCanvas.width = outW;
    warpedCanvas.height = outH;
    const warpCtx = warpedCanvas.getContext('2d');
    if (!warpCtx) throw new Error('Canvas context unavailable');
    const dstImgData = warpCtx.createImageData(outW, outH);
    const dstData = dstImgData.data;

    // Use Catmull-Rom Bicubic interpolation for final high-res scans (crisp text!), bilinear for tiny thumbs
    const useBicubic = maxDimension > 300;
    const wx = new Float32Array(4);
    const wy = new Float32Array(4);

    for (let y = 0; y < outH; y++) {
      for (let x = 0; x < outW; x++) {
        const denom = H[6] * x + H[7] * y + H[8];
        const dstIdx = (y * outW + x) * 4;
        if (Math.abs(denom) < 1e-6 || !Number.isFinite(denom)) {
          dstData[dstIdx] = 255;
          dstData[dstIdx + 1] = 255;
          dstData[dstIdx + 2] = 255;
          dstData[dstIdx + 3] = 255;
          continue;
        }
        const sx = (H[0] * x + H[1] * y + H[2]) / denom;
        const sy = (H[3] * x + H[4] * y + H[5]) / denom;

        const x0 = Math.floor(sx);
        const y0 = Math.floor(sy);

        if (useBicubic && x0 >= 1 && x0 < srcW - 2 && y0 >= 1 && y0 < srcH - 2) {
          const fx = sx - x0;
          const fy = sy - y0;
          wx[0] = cubicWeight(fx + 1);
          wx[1] = cubicWeight(fx);
          wx[2] = cubicWeight(1 - fx);
          wx[3] = cubicWeight(2 - fx);
          wy[0] = cubicWeight(fy + 1);
          wy[1] = cubicWeight(fy);
          wy[2] = cubicWeight(1 - fy);
          wy[3] = cubicWeight(2 - fy);

          let rr = 0;
          let gg = 0;
          let bb = 0;
          for (let j = 0; j < 4; j++) {
            const rowBase = ((y0 + j - 1) * srcW + (x0 - 1)) * 4;
            const wyj = wy[j];
            for (let i = 0; i < 4; i++) {
              const wt = wx[i] * wyj;
              const idx = rowBase + i * 4;
              rr += srcData[idx] * wt;
              gg += srcData[idx + 1] * wt;
              bb += srcData[idx + 2] * wt;
            }
          }
          dstData[dstIdx] = clampByte(rr);
          dstData[dstIdx + 1] = clampByte(gg);
          dstData[dstIdx + 2] = clampByte(bb);
          dstData[dstIdx + 3] = 255;
        } else if (x0 >= 0 && x0 < srcW - 1 && y0 >= 0 && y0 < srcH - 1) {
          const fx = sx - x0;
          const fy = sy - y0;
          const i00 = (y0 * srcW + x0) * 4;
          const i10 = i00 + 4;
          const i01 = i00 + srcW * 4;
          const i11 = i01 + 4;

          const w00 = (1 - fx) * (1 - fy);
          const w10 = fx * (1 - fy);
          const w01 = (1 - fx) * fy;
          const w11 = fx * fy;

          dstData[dstIdx] =
            srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11;
          dstData[dstIdx + 1] =
            srcData[i00 + 1] * w00 +
            srcData[i10 + 1] * w10 +
            srcData[i01 + 1] * w01 +
            srcData[i11 + 1] * w11;
          dstData[dstIdx + 2] =
            srcData[i00 + 2] * w00 +
            srcData[i10 + 2] * w10 +
            srcData[i01 + 2] * w01 +
            srcData[i11 + 2] * w11;
          dstData[dstIdx + 3] = 255;
        } else {
          dstData[dstIdx] = 255;
          dstData[dstIdx + 1] = 255;
          dstData[dstIdx + 2] = 255;
          dstData[dstIdx + 3] = 255;
        }
      }
    }

    warpCtx.putImageData(dstImgData, 0, 0);

    // Post-Warp Smart Foreign Border Trimmer + Curved Edge-Bleed Cleanup
    if (autoTrimBorder && maxDimension > 300) {
      warpedCanvas = trimAndCleanPostWarpBorders(warpedCanvas);
    }
  }

  // Apply natural document filter + dual-scale luminance text sharpening (extra clarity for anti-glare sleeve!)
  const sharpenFactor =
    maxDimension <= 300
      ? 0
      : filter === 'original'
      ? Math.max(0, (sharpness - 20) / 80) * 0.92
      : filter === 'anti-glare'
      ? (sharpness / 100) * 1.72
      : (sharpness / 100) * 1.48;

  if (filter !== 'original' || brightness !== 0 || contrast !== 0 || sharpenFactor > 0.02) {
    const ctx = warpedCanvas.getContext('2d', { willReadFrequently: true });
    if (ctx) {
      const imgData = ctx.getImageData(0, 0, warpedCanvas.width, warpedCanvas.height);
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
 * Warps an open 2-page book spread, auto-detects the exact dark spine/gutter column,
 * levels out the curved book-spine shadow along the inner seam, and returns 2 independent high-res pages!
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
    maxDimension: 3200,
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

  // 2) Auto-locate book spine/gutter column inside [43%..57%] via minimum vertical luminance
  const imgData = sCtx.getImageData(0, 0, sw, sh);
  const data = imgData.data;
  const xMin = Math.floor(sw * 0.43);
  const xMax = Math.ceil(sw * 0.57);
  const yStart = Math.floor(sh * 0.12);
  const yEnd = Math.ceil(sh * 0.88);
  const yStep = Math.max(1, Math.floor((yEnd - yStart) / 140));

  let bestSpineX = Math.round(sw * 0.5);
  let lowestColMean = 1e9;
  const colMeans = new Float32Array(xMax - xMin + 1);
  for (let x = xMin; x <= xMax; x++) {
    let sum = 0;
    let cnt = 0;
    for (let y = yStart; y < yEnd; y += yStep) {
      const p = (y * sw + x) * 4;
      sum += 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
      cnt++;
    }
    colMeans[x - xMin] = cnt > 0 ? sum / cnt : 255;
  }
  // Smooth column profile across ±4px window to ignore single stray characters
  for (let i = 4; i < colMeans.length - 4; i++) {
    let acc = 0;
    for (let k = -4; k <= 4; k++) acc += colMeans[i + k];
    const mean = acc / 9;
    // Slight preference toward exact center when flat (no strong spine shadow)
    const centerBias = Math.abs(xMin + i - sw * 0.5) * 0.08;
    if (mean + centerBias < lowestColMean) {
      lowestColMean = mean + centerBias;
      bestSpineX = xMin + i;
    }
  }

  // 3) Trim 0.8% dark inner spine crease on each side and crop Left & Right independent pages
  const seamTrim = Math.max(2, Math.round(sw * 0.008));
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

    // Pre-lift the curved book-spine shadow band (inner 10% edge) before main illumination leveling
    const halfData = ctx.getImageData(0, 0, cropW, sh);
    const hd = halfData.data;
    const gutterBand = Math.max(12, Math.round(cropW * 0.11));
    // Measure reference clean paper brightness just outside the gutter band
    let refSum = 0;
    let refCnt = 0;
    const refX = gutterSide === 'right' ? Math.max(0, cropW - gutterBand - 12) : Math.min(cropW - 1, gutterBand + 12);
    for (let y = Math.floor(sh * 0.1); y < Math.floor(sh * 0.9); y += 6) {
      const p = (y * cropW + refX) * 4;
      const l = 0.299 * hd[p] + 0.587 * hd[p + 1] + 0.114 * hd[p + 2];
      if (l > 130) {
        refSum += l;
        refCnt++;
      }
    }
    const refPaperL = refCnt > 10 ? refSum / refCnt : 210;

    for (let gx = 0; gx < gutterBand; gx++) {
      const x = gutterSide === 'right' ? cropW - 1 - gx : gx;
      let colP85 = 0;
      const samples: number[] = [];
      for (let y = Math.floor(sh * 0.08); y < Math.floor(sh * 0.92); y += 8) {
        const p = (y * cropW + x) * 4;
        samples.push(0.299 * hd[p] + 0.587 * hd[p + 1] + 0.114 * hd[p + 2]);
      }
      if (samples.length > 4) {
        samples.sort((a, b) => a - b);
        colP85 = samples[Math.floor(samples.length * 0.85)];
      }
      if (colP85 > 45 && colP85 < refPaperL - 6) {
        const tFalloff = 1 - gx / gutterBand;
        const gain = 1 + (Math.min(2.4, refPaperL / colP85) - 1) * (0.45 + 0.55 * tFalloff);
        for (let y = 0; y < sh; y++) {
          const p = (y * cropW + x) * 4;
          hd[p] = clampByte(hd[p] * gain);
          hd[p + 1] = clampByte(hd[p + 1] * gain);
          hd[p + 2] = clampByte(hd[p + 2] * gain);
        }
      }
    }

    if (options.filter !== 'original' || options.brightness !== 0 || options.contrast !== 0) {
      applyDocumentFilter(halfData, options.filter, options.brightness, options.contrast, options.inkLayer);
    }
    const sharp = options.sharpness ?? 60;
    const sf =
      options.filter === 'original'
        ? Math.max(0, (sharp - 20) / 80) * 0.92
        : options.filter === 'anti-glare'
        ? (sharp / 100) * 1.72
        : (sharp / 100) * 1.48;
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

  const left = await renderHalf(0, leftW, 'right');
  const right = await renderHalf(rightX, rightW, 'left');
  return { left, right, spineRatio: bestSpineX / sw };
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

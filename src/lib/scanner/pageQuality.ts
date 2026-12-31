/**
 * Per-page scan quality check ("Nên chụp lại" badges).
 *
 * Measures the ORIGINAL camera photo inside the crop quad (never the up-scaled output) for:
 *  - blur      : edge steepness = p99 |∇I| relative to local text/paper contrast
 *  - glare     : clipped specular highlights on a paper that is otherwise not pure white
 *  - dark      : paper median luminance too low (under-exposed)
 *  - lowres    : real source pixels per inch of the paper (no fake upscaling counted)
 */
import type { CornerPoint } from '../../types';

export type QualityIssueCode = 'blur' | 'glare' | 'dark' | 'lowres';

export interface QualityIssue {
  code: QualityIssueCode;
  label: string;
  hint: string;
}

export interface ScanPageQuality {
  ok: boolean;
  issues: QualityIssue[];
  /** Real source DPI of the paper inside the crop (A4-equivalent long edge by default) */
  sourceDpi: number;
  /** 0..1 edge steepness (higher = sharper) */
  sharpness: number;
  /** fraction of clipped highlight pixels */
  glareRatio: number;
  /** median paper luminance 0..255 */
  paperLuma: number;
}

export const QUALITY_ISSUE_TEXT: Record<QualityIssueCode, { label: string; hint: string }> = {
  blur: { label: 'Bị mờ', hint: 'Ảnh rung tay hoặc chưa lấy nét — giữ máy yên và chạm màn hình để lấy nét.' },
  glare: { label: 'Bị chói', hint: 'Có vệt lóa đèn — nghiêng máy nhẹ hoặc tắt đèn flash.' },
  dark: { label: 'Thiếu sáng', hint: 'Ảnh quá tối — ra chỗ sáng hơn hoặc bật đèn.' },
  lowres: { label: 'Ảnh quá nhỏ', hint: 'Độ phân giải thật thấp — đưa máy gần hơn hoặc dùng camera gốc của máy.' },
};

export interface QualityThresholds {
  minSharpness: number;
  maxGlareRatio: number;
  minPaperLuma: number;
  minSourceDpi: number;
}

export const DEFAULT_QUALITY_THRESHOLDS: QualityThresholds = {
  minSharpness: 0.19,
  maxGlareRatio: 0.018,
  minPaperLuma: 95,
  minSourceDpi: 150,
};

type Quad = [CornerPoint, CornerPoint, CornerPoint, CornerPoint];

function pointInQuad(x: number, y: number, q: Quad): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = q[i];
    const b = q[(i + 1) % 4];
    const cross = (b.x - a.x) * (y - a.y) - (b.y - a.y) * (x - a.x);
    if (Math.abs(cross) < 1e-9) continue;
    const s = cross > 0 ? 1 : -1;
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

function percentileFromHist(hist: Uint32Array, total: number, p: number): number {
  const target = total * p;
  let acc = 0;
  for (let i = 0; i < hist.length; i++) {
    acc += hist[i];
    if (acc >= target) return i;
  }
  return hist.length - 1;
}

/**
 * Pure analysis on an RGBA buffer (already downsampled to ≤ ~1000px long side, never up-scaled).
 * `quadPx` is the crop quad in buffer pixel coordinates; `sourceLongEdgePx` is the length of the
 * paper's long edge measured in ORIGINAL camera pixels.
 */
export function assessQualityFromRgba(
  rgba: Uint8ClampedArray | Uint8Array,
  w: number,
  h: number,
  quadPx: Quad,
  sourceLongEdgePx: number,
  options?: { pageLongInch?: number; thresholds?: Partial<QualityThresholds> }
): ScanPageQuality {
  const th = { ...DEFAULT_QUALITY_THRESHOLDS, ...(options?.thresholds ?? {}) };
  const pageLongInch = options?.pageLongInch ?? 11.69;

  // Shrink quad 6% toward centroid to stay clear of the paper border / background
  const cx = (quadPx[0].x + quadPx[1].x + quadPx[2].x + quadPx[3].x) / 4;
  const cy = (quadPx[0].y + quadPx[1].y + quadPx[2].y + quadPx[3].y) / 4;
  const inner = quadPx.map((p) => ({ x: cx + (p.x - cx) * 0.88, y: cy + (p.y - cy) * 0.88 })) as Quad;
  const minX = Math.max(1, Math.floor(Math.min(...inner.map((p) => p.x))));
  const maxX = Math.min(w - 2, Math.ceil(Math.max(...inner.map((p) => p.x))));
  const minY = Math.max(1, Math.floor(Math.min(...inner.map((p) => p.y))));
  const maxY = Math.min(h - 2, Math.ceil(Math.max(...inner.map((p) => p.y))));

  const lumHist = new Uint32Array(256);
  let total = 0;
  let clipped = 0;
  const lum = new Float32Array(w * h);
  for (let i = 0, p = 0; i < w * h; i++, p += 4) {
    lum[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }
  const mask = new Uint8Array(w * h);
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      if (!pointInQuad(x + 0.5, y + 0.5, inner)) continue;
      const i = y * w + x;
      mask[i] = 1;
      const p = i * 4;
      const mn = Math.min(rgba[p], rgba[p + 1], rgba[p + 2]);
      if (mn >= 250) clipped++;
      lumHist[Math.max(0, Math.min(255, Math.round(lum[i])))]++;
      total++;
    }
  }

  if (total < 64) {
    return { ok: true, issues: [], sourceDpi: 0, sharpness: 1, glareRatio: 0, paperLuma: 255 };
  }

  const p05 = percentileFromHist(lumHist, total, 0.05);
  const paperLuma = percentileFromHist(lumHist, total, 0.6); // paper dominates the page area
  const p95 = percentileFromHist(lumHist, total, 0.95);
  const contrast = Math.max(28, p95 - p05);

  // Gradient magnitude histogram inside region (central differences)
  const gHist = new Uint32Array(256);
  let gTotal = 0;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      const gx = (lum[i + 1] - lum[i - 1]) * 0.5;
      const gy = (lum[i + w] - lum[i - w]) * 0.5;
      const g = Math.min(255, Math.round(Math.hypot(gx, gy)));
      gHist[g]++;
      gTotal++;
    }
  }
  const g99 = percentileFromHist(gHist, gTotal, 0.995);
  // A blank page has no edges to judge — treat as sharp instead of false "blurry"
  const hasEdges = p95 - p05 > 40;
  const sharpness = hasEdges ? Math.min(1, g99 / contrast) : 1;
  const glareRatio = clipped / total;
  const sourceDpi = Math.round(sourceLongEdgePx / pageLongInch);

  const issues: QualityIssue[] = [];
  if (sharpness < th.minSharpness) issues.push({ code: 'blur', ...QUALITY_ISSUE_TEXT.blur });
  if (glareRatio > th.maxGlareRatio && paperLuma < 238) {
    issues.push({ code: 'glare', ...QUALITY_ISSUE_TEXT.glare });
  }
  if (paperLuma < th.minPaperLuma) issues.push({ code: 'dark', ...QUALITY_ISSUE_TEXT.dark });
  if (sourceDpi > 0 && sourceDpi < th.minSourceDpi) {
    issues.push({ code: 'lowres', ...QUALITY_ISSUE_TEXT.lowres });
  }

  return {
    ok: issues.length === 0,
    issues,
    sourceDpi,
    sharpness: Math.round(sharpness * 1000) / 1000,
    glareRatio: Math.round(glareRatio * 10000) / 10000,
    paperLuma,
  };
}

/** Length of the longest side of a normalized quad measured in original image pixels. */
export function quadLongEdgePx(quad: Quad, imgW: number, imgH: number): number {
  let best = 0;
  for (let i = 0; i < 4; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % 4];
    best = Math.max(best, Math.hypot((b.x - a.x) * imgW, (b.y - a.y) * imgH));
  }
  return best;
}

/** Browser wrapper: assesses the original photo of a scanned page within its crop quad. */
export async function assessScanPageQuality(
  originalDataUrl: string,
  corners: Quad,
  options?: { pageLongInch?: number; thresholds?: Partial<QualityThresholds> }
): Promise<ScanPageQuality> {
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = originalDataUrl;
  });
  const maxSide = 1000;
  const scale = Math.min(1, maxSide / Math.max(img.width, img.height, 1));
  const w = Math.max(32, Math.round(img.width * scale));
  const h = Math.max(32, Math.round(img.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('no-canvas');
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const quadPx = corners.map((c) => ({ x: c.x * (w - 1), y: c.y * (h - 1) })) as Quad;
  const longPx = quadLongEdgePx(corners, img.width, img.height);
  return assessQualityFromRgba(data, w, h, quadPx, longPx, options);
}

/**
 * Magnetic Snap-to-Corner ("Nam châm hút góc") for the manual crop editor.
 *
 * When the user releases a dragged corner handle near the real paper corner, we search a small
 * window around the finger for the pixel where BOTH paper edges meet — i.e. the point whose two
 * rays (towards the two neighbouring quad corners) both run along strong straight edges.
 *
 * Using L-shaped edge support (instead of a plain Harris/Shi-Tomasi response) means small text
 * glyph corners inside the page do not attract the handle: only a long straight edge on each side
 * scores high, which is exactly the geometry of a real sheet corner.
 */
import type { CornerPoint } from '../../types';

export type SnapQuad = [CornerPoint, CornerPoint, CornerPoint, CornerPoint];

export interface GradientField {
  w: number;
  h: number;
  gx: Float32Array;
  gy: Float32Array;
}

export interface CornerSnapResult {
  snapped: boolean;
  point: CornerPoint; // normalized 0..1
  score: number;
  distancePx: number;
}

/** Box-blurred grayscale → Sobel gradient field (values roughly in gray levels per pixel). */
export function buildGradientField(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): GradientField {
  const gray = new Float32Array(w * h);
  for (let i = 0, p = 0; i < gray.length; i++, p += 4) {
    gray[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }
  // 3x3 box blur to suppress JPEG noise / paper texture
  const blur = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          s += gray[yy * w + xx];
          n++;
        }
      }
      blur[y * w + x] = s / n;
    }
  }
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const a = blur[i - w - 1];
      const b = blur[i - w];
      const c = blur[i - w + 1];
      const d = blur[i - 1];
      const f = blur[i + 1];
      const g = blur[i + w - 1];
      const hh = blur[i + w];
      const k = blur[i + w + 1];
      gx[i] = (c + 2 * f + k - a - 2 * d - g) / 8;
      gy[i] = (g + 2 * hh + k - a - 2 * b - c) / 8;
    }
  }
  return { w, h, gx, gy };
}

function sampleField(arr: Float32Array, w: number, h: number, x: number, y: number): number {
  if (x < 0 || y < 0 || x > w - 1 || y > h - 1) return 0;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const a = arr[y0 * w + x0];
  const b = arr[y0 * w + x1];
  const c = arr[y1 * w + x0];
  const d = arr[y1 * w + x1];
  return a * (1 - fx) * (1 - fy) + b * fx * (1 - fy) + c * (1 - fx) * fy + d * fx * fy;
}

/**
 * Mean edge strength perpendicular to a ray starting at (cx,cy) heading towards (tx,ty).
 * Uses a trimmed mean (drops weakest 25%) so a finger/glare occluding part of the edge is tolerated.
 */
function raySupport(
  field: GradientField,
  cx: number,
  cy: number,
  tx: number,
  ty: number,
  lengthPx: number
): number {
  const dx = tx - cx;
  const dy = ty - cy;
  const len = Math.hypot(dx, dy);
  if (len < 4) return 0;
  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;
  const L = Math.min(lengthPx, len * 0.45);
  const steps = Math.max(8, Math.round(L / 1.5));
  const vals: number[] = [];
  for (let s = 2; s <= steps; s++) {
    const t = (s / steps) * L;
    const px = cx + ux * t;
    const py = cy + uy * t;
    const gxv = sampleField(field.gx, field.w, field.h, px, py);
    const gyv = sampleField(field.gy, field.w, field.h, px, py);
    vals.push(Math.abs(gxv * nx + gyv * ny));
  }
  if (vals.length === 0) return 0;
  vals.sort((a, b) => a - b);
  const start = Math.floor(vals.length * 0.25);
  let sum = 0;
  for (let i = start; i < vals.length; i++) sum += vals[i];
  return sum / Math.max(1, vals.length - start);
}

/**
 * Pure snap search in pixel space. `quadPx` is the current crop quad (TL,TR,BR,BL) in field pixels
 * with `index` being the corner the user just released.
 */
export function snapCornerInField(
  field: GradientField,
  quadPx: SnapQuad,
  index: number,
  options?: { radiusPx?: number; minScore?: number }
): { point: CornerPoint; score: number; snapped: boolean } {
  const { w, h } = field;
  const p = quadPx[index];
  const prev = quadPx[(index + 3) % 4];
  const next = quadPx[(index + 1) % 4];
  const radius = Math.max(6, options?.radiusPx ?? Math.round(Math.max(w, h) * 0.04));
  const minScore = options?.minScore ?? 9;
  const rayLen = Math.max(24, Math.round(Math.max(w, h) * 0.09));

  const backLen = Math.max(12, Math.round(rayLen * 0.45));
  const scoreAt = (x: number, y: number) => {
    const s1 = raySupport(field, x, y, prev.x, prev.y, rayLen);
    const s2 = raySupport(field, x, y, next.x, next.y, rayLen);
    const forward = Math.min(s1, s2);
    if (forward <= 0) return 0;
    // A true sheet corner is where BOTH edges terminate. Text rows / table lines keep going past
    // a glyph corner, so penalise edges that continue backwards beyond the candidate point.
    const b1 = raySupport(field, x, y, 2 * x - prev.x, 2 * y - prev.y, backLen);
    const b2 = raySupport(field, x, y, 2 * x - next.x, 2 * y - next.y, backLen);
    return forward - 0.85 * Math.max(b1, b2);
  };

  let best = { x: p.x, y: p.y, score: -1 };
  const step = radius > 28 ? 2 : 1;
  for (let dy = -radius; dy <= radius; dy += step) {
    for (let dx = -radius; dx <= radius; dx += step) {
      const d2 = dx * dx + dy * dy;
      if (d2 > radius * radius) continue;
      const x = p.x + dx;
      const y = p.y + dy;
      if (x < 1 || y < 1 || x > w - 2 || y > h - 2) continue;
      const raw = scoreAt(x, y);
      // Gentle distance prior: prefer the closest strong corner to the finger
      const s = raw * (1 - 0.3 * (d2 / (radius * radius)));
      if (s > best.score) best = { x, y, score: s };
    }
  }
  // Local 1px refinement when using coarse 2px grid
  if (step > 1 && best.score > 0) {
    const cx = best.x;
    const cy = best.y;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const s = scoreAt(cx + dx, cy + dy);
        if (s > best.score) best = { x: cx + dx, y: cy + dy, score: s };
      }
    }
  }

  const rawAtFinger = scoreAt(p.x, p.y);
  const snapped = best.score >= minScore && best.score > rawAtFinger * 1.05;
  return {
    point: snapped ? { x: best.x, y: best.y } : { x: p.x, y: p.y },
    score: best.score,
    snapped,
  };
}

// ---------------------------------------------------------------------------
// Browser wrapper with a small per-image gradient cache (crop editor re-uses same photo)
// ---------------------------------------------------------------------------
const FIELD_CACHE = new Map<string, Promise<GradientField | null>>();
const SNAP_FIELD_MAX_SIDE = 900;

function cacheKey(dataUrl: string): string {
  return `${dataUrl.length}:${dataUrl.slice(-64)}`;
}

function loadFieldFromDataUrl(dataUrl: string): Promise<GradientField | null> {
  const key = cacheKey(dataUrl);
  const cached = FIELD_CACHE.get(key);
  if (cached) return cached;
  const job = new Promise<GradientField | null>((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, SNAP_FIELD_MAX_SIDE / Math.max(img.width, img.height, 1));
        const w = Math.max(32, Math.round(img.width * scale));
        const h = Math.max(32, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return resolve(null);
        ctx.drawImage(img, 0, 0, w, h);
        const { data } = ctx.getImageData(0, 0, w, h);
        resolve(buildGradientField(data, w, h));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
  FIELD_CACHE.set(key, job);
  // Keep cache tiny (only a few recent photos)
  if (FIELD_CACHE.size > 4) {
    const firstKey = FIELD_CACHE.keys().next().value;
    if (firstKey !== undefined) FIELD_CACHE.delete(firstKey);
  }
  return job;
}

/** Pre-warm gradient field when the crop editor opens so the first snap feels instant. */
export function prewarmCornerSnap(dataUrl: string): void {
  void loadFieldFromDataUrl(dataUrl);
}

/**
 * Snap normalized corner `index` of `quad` onto the real paper corner near the user's finger.
 * Returns the original point unchanged when no convincing L-shaped paper corner is nearby.
 */
export async function snapCropCornerToPaper(
  dataUrl: string,
  quad: SnapQuad,
  index: number,
  options?: { radiusPct?: number }
): Promise<CornerSnapResult> {
  const field = await loadFieldFromDataUrl(dataUrl);
  if (!field) return { snapped: false, point: quad[index], score: 0, distancePx: 0 };
  const { w, h } = field;
  const quadPx = quad.map((c) => ({ x: c.x * (w - 1), y: c.y * (h - 1) })) as SnapQuad;
  const radiusPx = Math.round(Math.max(w, h) * (options?.radiusPct ?? 0.04));
  const res = snapCornerInField(field, quadPx, index, { radiusPx });
  const point = {
    x: Math.max(0.002, Math.min(0.998, res.point.x / (w - 1))),
    y: Math.max(0.002, Math.min(0.998, res.point.y / (h - 1))),
  };
  return {
    snapped: res.snapped,
    point,
    score: res.score,
    distancePx: Math.hypot(res.point.x - quadPx[index].x, res.point.y - quadPx[index].y),
  };
}

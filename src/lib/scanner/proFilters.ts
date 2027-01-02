/**
 * Package B — Pro Document Filter Suite (Clean-Room TypeScript)
 *
 * Implements four high-value scanner image filters optimized for browser Canvas:
 *  1. Protected Illumination Field (`estimateProtectedLightField`):
 *     Removes cast shadows & uneven lighting WITHOUT washing out printed photos, logos, or large stamps
 *     (interior dark regions not touching page borders are inpainted from surrounding paper).
 *  2. Chroma-Preserving Black-Hat Ink Finish (`applyBlackHatInkFinish`):
 *     Darkens only thin text strokes while keeping black print deep black, blue ink vibrant blue,
 *     and red stamps vivid red.
 *  3. Remove Colored Handwriting (`applyNoHandwritingFilter`):
 *     Erases thin colored pen/highlighter strokes (blue/red/green notes) while keeping black print
 *     and large colored photos intact.
 *  4. Remove Pale Watermark (`applyNoWatermarkFilter`) & Ink-Saver Eco (`applyInkSaverEcoFilter`):
 *     Divides out broad pale watermarks without hurting text, and hollows large solid black areas
 *     for toner/ink-saving prints.
 */
import { clamp, clampByte } from './geometry';

// ---------------------------------------------------------------------------
// Fast O(N) 1D sliding-window min/max (separable morphological operations)
// ---------------------------------------------------------------------------

function morph1D(
  src: Uint8Array,
  dst: Uint8Array,
  w: number,
  h: number,
  radius: number,
  isMax: boolean,
  horizontal: boolean
): void {
  if (radius <= 0) {
    dst.set(src);
    return;
  }
  const outer = horizontal ? h : w;
  const inner = horizontal ? w : h;
  const deq = new Int32Array(inner);
  const line = new Uint8Array(inner);

  for (let o = 0; o < outer; o++) {
    if (horizontal) {
      const base = o * w;
      for (let i = 0; i < inner; i++) line[i] = src[base + i];
    } else {
      for (let i = 0; i < inner; i++) line[i] = src[i * w + o];
    }

    let head = 0;
    let tail = 0;
    const push = (idx: number) => {
      const val = line[idx];
      if (isMax) {
        while (tail > head && line[deq[tail - 1]] <= val) tail--;
      } else {
        while (tail > head && line[deq[tail - 1]] >= val) tail--;
      }
      deq[tail++] = idx;
    };

    for (let i = 0; i < Math.min(inner, radius); i++) push(i);

    for (let i = 0; i < inner; i++) {
      const right = i + radius;
      if (right < inner) push(right);
      const left = i - radius;
      while (tail > head && deq[head] < left) head++;
      const outVal = line[deq[head]];
      if (horizontal) {
        dst[o * w + i] = outVal;
      } else {
        dst[i * w + o] = outVal;
      }
    }
  }
}

export function dilateU8(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  morph1D(src, tmp, w, h, radius, true, true);
  morph1D(tmp, out, w, h, radius, true, false);
  return out;
}

export function erodeU8(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  morph1D(src, tmp, w, h, radius, false, true);
  morph1D(tmp, out, w, h, radius, false, false);
  return out;
}

export function morphCloseU8(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  return erodeU8(dilateU8(src, w, h, radius), w, h, radius);
}

export function morphOpenU8(src: Uint8Array, w: number, h: number, radius: number): Uint8Array {
  return dilateU8(erodeU8(src, w, h, radius), w, h, radius);
}

function boxBlurF32(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  if (radius <= 0) return new Float32Array(src);
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    let sum = 0;
    let cnt = 0;
    for (let x = 0; x <= Math.min(w - 1, radius); x++) {
      sum += src[row + x];
      cnt++;
    }
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum / cnt;
      const addX = x + radius + 1;
      if (addX < w) {
        sum += src[row + addX];
        cnt++;
      }
      const remX = x - radius;
      if (remX >= 0) {
        sum -= src[row + remX];
        cnt--;
      }
    }
  }

  for (let x = 0; x < w; x++) {
    let sum = 0;
    let cnt = 0;
    for (let y = 0; y <= Math.min(h - 1, radius); y++) {
      sum += tmp[y * w + x];
      cnt++;
    }
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum / cnt;
      const addY = y + radius + 1;
      if (addY < h) {
        sum += tmp[addY * w + x];
        cnt++;
      }
      const remY = y - radius;
      if (remY >= 0) {
        sum -= tmp[remY * w + x];
        cnt--;
      }
    }
  }
  return out;
}

function gaussianApproxF32(src: Float32Array, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(1, Math.round(radius));
  return boxBlurF32(boxBlurF32(src, w, h, r), w, h, r);
}

interface SmallRgb {
  w: number;
  h: number;
  r: Uint8Array;
  g: Uint8Array;
  b: Uint8Array;
}

function downsampleRgbaToChannels(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  maxSide: number
): SmallRgb {
  const scale = Math.min(1, maxSide / Math.max(w, h, 1));
  const sw = Math.max(24, Math.round(w * scale));
  const sh = Math.max(24, Math.round(h * scale));
  const n = sw * sh;
  const r = new Uint8Array(n);
  const g = new Uint8Array(n);
  const b = new Uint8Array(n);

  for (let y = 0; y < sh; y++) {
    const sy = Math.min(h - 1, Math.floor(((y + 0.5) * h) / sh));
    for (let x = 0; x < sw; x++) {
      const sx = Math.min(w - 1, Math.floor(((x + 0.5) * w) / sw));
      const sp = (sy * w + sx) * 4;
      const dp = y * sw + x;
      r[dp] = rgba[sp];
      g[dp] = rgba[sp + 1];
      b[dp] = rgba[sp + 2];
    }
  }
  return { w: sw, h: sh, r, g, b };
}

function sampleBilinearU8(buf: Uint8Array, w: number, h: number, x: number, y: number): number {
  const cx = clamp(x, 0, w - 1);
  const cy = clamp(y, 0, h - 1);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const x1 = Math.min(w - 1, x0 + 1);
  const y1 = Math.min(h - 1, y0 + 1);
  const fx = cx - x0;
  const fy = cy - y0;
  const i00 = y0 * w + x0;
  const i10 = y0 * w + x1;
  const i01 = y1 * w + x0;
  const i11 = y1 * w + x1;
  return (
    buf[i00] * (1 - fx) * (1 - fy) +
    buf[i10] * fx * (1 - fy) +
    buf[i01] * (1 - fx) * fy +
    buf[i11] * fx * fy
  );
}

// ---------------------------------------------------------------------------
// 1. Protected Illumination Field (keeps photos, logos & stamps vivid!)
// ---------------------------------------------------------------------------

/**
 * Identifies dark interior printed areas (photos, logos, large stamps) that do NOT touch
 * the image border, and smoothly fills their background light estimate from surrounding paper.
 */
function fillInteriorPrintedAreas(bg: SmallRgb): void {
  const { w, h, r, g, b } = bg;
  const n = w * h;
  const side = Math.max(w, h);
  const wideR = Math.max(12, Math.round(side / 8));

  const paperR = morphCloseU8(r, w, h, wideR);
  const paperG = morphCloseU8(g, w, h, wideR);
  const paperB = morphCloseU8(b, w, h, wideR);

  const printed = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (r[i] < paperR[i] * 0.8 || g[i] < paperG[i] * 0.8 || b[i] < paperB[i] * 0.8) {
      printed[i] = 1;
    }
  }

  // Connected components via BFS: only protect components strictly inside the page (not touching border)
  const visited = new Uint8Array(n);
  let hole: Uint8Array = new Uint8Array(n);
  const queue = new Int32Array(n);
  const compPixels = new Int32Array(n);
  let anyHole = false;

  for (let start = 0; start < n; start++) {
    if (!printed[start] || visited[start]) continue;
    let qh = 0;
    let qt = 0;
    let compLen = 0;
    let touchesBorder = false;
    visited[start] = 1;
    queue[qt++] = start;

    while (qh < qt) {
      const idx = queue[qh++];
      compPixels[compLen++] = idx;
      const x = idx % w;
      const y = (idx - x) / w;
      if (x <= 1 || y <= 1 || x >= w - 2 || y >= h - 2) {
        touchesBorder = true;
      }
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          const nIdx = ny * w + nx;
          if (printed[nIdx] && !visited[nIdx]) {
            visited[nIdx] = 1;
            queue[qt++] = nIdx;
          }
        }
      }
    }

    if (!touchesBorder && compLen >= 16) {
      anyHole = true;
      for (let k = 0; k < compLen; k++) {
        hole[compPixels[k]] = 255;
      }
    }
  }

  if (!anyHole) return;

  hole = dilateU8(hole, w, h, 3);
  const weights = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    weights[i] = hole[i] ? 0 : 1;
  }

  const nearR = Math.max(4, Math.round(side / 24));
  const farR = Math.max(10, Math.round(side / 9));
  const wNear = gaussianApproxF32(weights, w, h, nearR);
  const wFar = gaussianApproxF32(weights, w, h, farR);

  const fillChannel = (ch: Uint8Array, base: Uint8Array) => {
    const weighted = new Float32Array(n);
    for (let i = 0; i < n; i++) weighted[i] = ch[i] * weights[i];
    const nearSum = gaussianApproxF32(weighted, w, h, nearR);
    const farSum = gaussianApproxF32(weighted, w, h, farR);
    for (let i = 0; i < n; i++) {
      if (!hole[i]) continue;
      const farVal = (farSum[i] + base[i] * 0.002) / (wFar[i] + 0.002);
      const nearVal = (nearSum[i] + farVal * 0.004) / (wNear[i] + 0.004);
      ch[i] = clampByte(Math.round(nearVal));
    }
  };

  fillChannel(r, paperR);
  fillChannel(g, paperG);
  fillChannel(b, paperB);
}

/**
 * Estimates a smooth, photo-protected RGB paper illumination field (downsampled for speed).
 */
export function estimateProtectedLightField(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): SmallRgb {
  const small = downsampleRgbaToChannels(rgba, w, h, 320);
  const { w: sw, h: sh } = small;
  const n = sw * sh;
  const closeR = Math.max(4, Math.round(Math.max(sw, sh) / 44));

  const bg: SmallRgb = {
    w: sw,
    h: sh,
    r: morphCloseU8(small.r, sw, sh, closeR),
    g: morphCloseU8(small.g, sw, sh, closeR),
    b: morphCloseU8(small.b, sw, sh, closeR),
  };

  fillInteriorPrintedAreas(bg);

  // Smooth lightly so hard shadow edges stay localized without dark halos
  const smoothCh = (ch: Uint8Array) => {
    const f = new Float32Array(n);
    for (let i = 0; i < n; i++) f[i] = ch[i];
    const b2 = boxBlurF32(f, sw, sh, 2);
    for (let i = 0; i < n; i++) ch[i] = clampByte(Math.round(b2[i]));
  };
  smoothCh(bg.r);
  smoothCh(bg.g);
  smoothCh(bg.b);

  // Check background color spread: if the entire page is a colorful photo/poster, blend toward
  // a wide neutral brightness envelope so photo colors are never washed out.
  let meanRG = 0;
  let meanYB = 0;
  for (let i = 0; i < n; i++) {
    meanRG += bg.r[i] - bg.g[i];
    meanYB += (bg.r[i] + bg.g[i]) * 0.5 - bg.b[i];
  }
  meanRG /= Math.max(1, n);
  meanYB /= Math.max(1, n);
  let spreadSum = 0;
  for (let i = 0; i < n; i++) {
    const drg = bg.r[i] - bg.g[i] - meanRG;
    const dyb = (bg.r[i] + bg.g[i]) * 0.5 - bg.b[i] - meanYB;
    spreadSum += Math.hypot(drg, dyb);
  }
  const colorSpread = spreadSum / Math.max(1, n);
  const pictureWeight = clamp((colorSpread - 18) / 18, 0, 1);

  if (pictureWeight > 0.02) {
    const maxCh = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      maxCh[i] = Math.max(bg.r[i], bg.g[i], bg.b[i]);
    }
    const wide = morphCloseU8(maxCh, sw, sh, Math.max(14, Math.round(Math.max(sw, sh) / 6)));
    const wideF = new Float32Array(n);
    for (let i = 0; i < n; i++) wideF[i] = wide[i];
    const smoothWide = gaussianApproxF32(wideF, sw, sh, Math.max(6, Math.round(Math.max(sw, sh) / 14)));
    for (let i = 0; i < n; i++) {
      const wv = smoothWide[i];
      bg.r[i] = clampByte(Math.round(wv * pictureWeight + bg.r[i] * (1 - pictureWeight)));
      bg.g[i] = clampByte(Math.round(wv * pictureWeight + bg.g[i] * (1 - pictureWeight)));
      bg.b[i] = clampByte(Math.round(wv * pictureWeight + bg.b[i] * (1 - pictureWeight)));
    }
  }

  return bg;
}

function divideRgbaByLight(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  light: SmallRgb,
  floor = 64
): void {
  const sxScale = (light.w - 1) / Math.max(1, w - 1);
  const syScale = (light.h - 1) / Math.max(1, h - 1);
  for (let y = 0; y < h; y++) {
    const ly = y * syScale;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const lx = x * sxScale;
      const p = (row + x) * 4;
      const lr = Math.max(floor, sampleBilinearU8(light.r, light.w, light.h, lx, ly));
      const lg = Math.max(floor, sampleBilinearU8(light.g, light.w, light.h, lx, ly));
      const lb = Math.max(floor, sampleBilinearU8(light.b, light.w, light.h, lx, ly));
      rgba[p] = clampByte(Math.round((rgba[p] * 255) / lr));
      rgba[p + 1] = clampByte(Math.round((rgba[p + 1] * 255) / lg));
      rgba[p + 2] = clampByte(Math.round((rgba[p + 2] * 255) / lb));
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Chroma-Preserving Black-Hat Ink Finish (deep black text, vivid stamps/ink)
// ---------------------------------------------------------------------------

export interface InkFinishOptions {
  black: number; // 0..1 lower clip
  white: number; // 0..1 upper clip
  ink: number; // stroke darkening gain (e.g. 1.25)
  saturation: number; // chroma boost for colored stamps/pens (e.g. 0.22)
}

export function applyBlackHatInkFinish(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  opts: InkFinishOptions = { black: 0.04, white: 0.90, ink: 1.25, saturation: 0.22 }
): void {
  const n = w * h;
  const rCh = new Uint8Array(n);
  const gCh = new Uint8Array(n);
  const bCh = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    rCh[i] = rgba[p];
    gCh[i] = rgba[p + 1];
    bCh[i] = rgba[p + 2];
  }

  // Stroke-sized closing kernel (~1/110 of long side -> radius ~1/220): only thin text responds!
  const strokeRadius = clamp(Math.round(Math.max(w, h) / 220), 1, 7);
  const closeR = morphCloseU8(rCh, w, h, strokeRadius);
  const closeG = morphCloseU8(gCh, w, h, strokeRadius);
  const closeB = morphCloseU8(bCh, w, h, strokeRadius);

  const lut = new Float32Array(256);
  const span = Math.max(0.05, opts.white - opts.black);
  for (let i = 0; i < 256; i++) {
    lut[i] = 255 * clamp((i / 255 - opts.black) / span, 0, 1);
  }

  const noiseFloor = 12;
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const vr = lut[rCh[i]];
    const vg = lut[gCh[i]];
    const vb = lut[bCh[i]];

    const dr = Math.max(0, closeR[i] - rCh[i] - noiseFloor);
    const dg = Math.max(0, closeG[i] - gCh[i] - noiseFloor);
    const db = Math.max(0, closeB[i] - bCh[i] - noiseFloor);

    const top = Math.max(vr, vg, vb, 1);
    const chroma = 1 - Math.min(vr, vg, vb) / top;
    const satGain = 1 + opts.saturation * clamp((chroma - 0.2) / 0.3, 0, 1);

    // Preserve colored ink hue: the channel a colored ink absorbs least is darkened least
    const most = Math.max(dr, dg, db, 1);
    const least = Math.min(dr, dg, db);
    const shared = (least * (most - least)) / most;

    rgba[p] = clampByte(Math.round(top - (top - vr) * satGain - opts.ink * (dr - shared)));
    rgba[p + 1] = clampByte(Math.round(top - (top - vg) * satGain - opts.ink * (dg - shared)));
    rgba[p + 2] = clampByte(Math.round(top - (top - vb) * satGain - opts.ink * (db - shared)));
  }
}

/**
 * Filter 1 (Upgraded Magic Pro · Photo & Stamp Protected):
 * Cleans shadows & uneven lighting while protecting printed photos/logos, then applies
 * Black-Hat ink darkening that keeps black text sharp and blue/red stamps vibrant.
 */
export function applyProtectedMagicProFilter(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): void {
  const light = estimateProtectedLightField(rgba, w, h);
  divideRgbaByLight(rgba, w, h, light, 72);
  applyBlackHatInkFinish(rgba, w, h, {
    black: 0.04,
    white: 0.90,
    ink: 1.25,
    saturation: 0.24,
  });
}

// ---------------------------------------------------------------------------
// 3. Remove Colored Handwriting / Pen Notes (keeps black print & large photos)
// ---------------------------------------------------------------------------

export function applyNoHandwritingFilter(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): void {
  const n = w * h;
  const light = estimateProtectedLightField(rgba, w, h);
  divideRgbaByLight(rgba, w, h, light, 72);

  const brightest = new Uint8Array(n);
  const inkMask = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
    const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
    brightest[i] = mx;
    if (mx - mn > 38) {
      inkMask[i] = 255;
    }
  }

  // Exclude large solid colored areas (photos, banners, charts) so only thin pen strokes are erased
  const solidR = clamp(Math.round(Math.max(w, h) / 140), 2, 10);
  const solidMask = dilateU8(morphOpenU8(inkMask, w, h, solidR), w, h, solidR + 2);
  for (let i = 0; i < n; i++) {
    if (solidMask[i]) inkMask[i] = 0;
  }

  // Gently dilate remaining thin pen strokes to eliminate colored fringes
  const fringeR = clamp(Math.round(Math.max(w, h) / 400), 1, 3);
  const eraseMask = dilateU8(inkMask, w, h, fringeR);

  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (!eraseMask[i]) continue;
    // Seen through its own brightest channel, colored pen ink vanishes to paper white while black print stays dark
    const stretched = clampByte(Math.round(((brightest[i] - 100) / 65) * 255));
    rgba[p] = stretched;
    rgba[p + 1] = stretched;
    rgba[p + 2] = stretched;
  }

  applyBlackHatInkFinish(rgba, w, h, {
    black: 0.04,
    white: 0.90,
    ink: 1.2,
    saturation: 0.15,
  });
}

// ---------------------------------------------------------------------------
// 4. Remove Pale Watermark (divides out wide faint watermark tint, keeps text)
// ---------------------------------------------------------------------------

export function applyNoWatermarkFilter(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): void {
  const n = w * h;
  const orig = new Uint8ClampedArray(rgba);
  const light = estimateProtectedLightField(rgba, w, h);
  divideRgbaByLight(rgba, w, h, light, 78);

  const flatR = new Uint8Array(n);
  const flatG = new Uint8Array(n);
  const flatB = new Uint8Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    flatR[i] = rgba[p];
    flatG[i] = rgba[p + 1];
    flatB[i] = rgba[p + 2];
  }

  // Closing with a kernel wider than text strokes removes black text and leaves the broader pale watermark
  const wideR = clamp(Math.round(Math.max(w, h) / 360), 2, 7);
  const closeMark = (ch: Uint8Array) => {
    const closed = morphCloseU8(ch, w, h, wideR);
    const grown = erodeU8(closed, w, h, wideR * 2);
    const merged = new Float32Array(n);
    for (let i = 0; i < n; i++) merged[i] = Math.max(grown[i], ch[i]);
    const blurred = boxBlurF32(merged, w, h, 1);
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = clampByte(Math.round(blurred[i]));
    return out;
  };

  const markR = closeMark(flatR);
  const markG = closeMark(flatG);
  const markB = closeMark(flatB);

  // Protect large solid tinted pictures from being treated as watermarks
  const tinted = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (Math.min(markR[i], markG[i], markB[i]) < 242) tinted[i] = 255;
  }
  const picR = clamp(Math.round(Math.max(w, h) / 32), 6, 28);
  const pictures = dilateU8(morphOpenU8(tinted, w, h, picR), w, h, Math.max(2, Math.round(picR / 3)));

  for (let i = 0, p = 0; i < n; i++, p += 4) {
    if (pictures[i]) {
      rgba[p] = orig[p];
      rgba[p + 1] = orig[p + 1];
      rgba[p + 2] = orig[p + 2];
      continue;
    }
    const tr = markR[i];
    const tg = markG[i];
    const tb = markB[i];
    const darkest = Math.min(tr, tg, tb) / 255;
    // Only lift pale-to-medium watermarks (0.35..0.96); dark content and pure paper are untouched
    const share = clamp((darkest - 0.35) / 0.15, 0, 1) * clamp((0.96 - darkest) / 0.04, 0, 1);
    rgba[p] = clampByte(Math.round(orig[p] * (1 + share * (255 / Math.max(77, tr) - 1))));
    rgba[p + 1] = clampByte(Math.round(orig[p + 1] * (1 + share * (255 / Math.max(77, tg) - 1))));
    rgba[p + 2] = clampByte(Math.round(orig[p + 2] * (1 + share * (255 / Math.max(77, tb) - 1))));
  }
}

// ---------------------------------------------------------------------------
// 5. Ink-Saver Eco B&W (hollows out large solid dark areas, keeps text sharp)
// ---------------------------------------------------------------------------

export function applyInkSaverEcoFilter(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): void {
  const n = w * h;
  const light = estimateProtectedLightField(rgba, w, h);
  divideRgbaByLight(rgba, w, h, light, 28);

  const gray = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    gray[i] = 0.299 * rgba[p] + 0.587 * rgba[p + 1] + 0.114 * rgba[p + 2];
  }

  const soft = boxBlurF32(gray, w, h, 1);
  const blockR = clamp(Math.round(Math.max(w, h) / 90), 5, 18);
  const localMean = boxBlurF32(soft, w, h, blockR);

  const ecoLevel = 255 * 0.72;
  const ecoGain = 3.5;

  for (let i = 0, p = 0; i < n; i++, p += 4) {
    const m = localMean[i];
    // Inside a large solid dark block, localMean drops well below ecoLevel -> threshold drops -> interior turns white!
    // Thin text strokes sit on bright paper (m ~ 220..250) -> threshold stays at ecoLevel -> text stays solid black!
    let limit = Math.min(m - 36, ecoLevel);
    limit = Math.max(limit, (28 - m) * 6);
    const val = clampByte(Math.round((soft[i] - limit) * ecoGain + 128));
    rgba[p] = val;
    rgba[p + 1] = val;
    rgba[p + 2] = val;
  }
}

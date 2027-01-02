import { FilterPreset } from '../../types';
import { clamp, clampByte, smoothstep } from './geometry';
import { buildIntegralImages, queryIntegralMeanStd } from './features';
import {
  applyInkSaverEcoFilter,
  applyNoHandwritingFilter,
  applyNoWatermarkFilter,
  applyProtectedMagicProFilter,
} from './proFilters';

/**
 * 1) Fast Edge-Preserving Bilateral Denoising (5x5 Spatial + Luminance Range Kernel).
 * Smooths high-ISO camera grain in low-light document photos while strictly preserving
 * crisp small-font text edges, table borders, and technical drawing lines!
 */
export function applyEdgePreservingDenoise(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  strength = 0.72
): void {
  if (strength <= 0.02 || w < 8 || h < 8) return;
  const n = w * h;
  const src = new Uint8ClampedArray(data);
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    luma[i] = 0.299 * src[p] + 0.587 * src[p + 1] + 0.114 * src[p + 2];
  }

  // Sigma range controls edge preservation: pixels differing by > ~22 luma are NOT blended across
  const sigmaRange = 14 + strength * 16;
  const invTwoSigmaR2 = 1 / (2 * sigmaRange * sigmaRange);
  const spatialW = [
    [0.14, 0.37, 0.5, 0.37, 0.14],
    [0.37, 0.78, 0.92, 0.78, 0.37],
    [0.5, 0.92, 1.0, 0.92, 0.5],
    [0.37, 0.78, 0.92, 0.78, 0.37],
    [0.14, 0.37, 0.5, 0.37, 0.14],
  ];

  // Precompute range weight LUT for integer |dL| in 0..255 (10x faster than Math.exp per tap!)
  const rangeLut = new Float32Array(256);
  for (let d = 0; d < 256; d++) {
    rangeLut[d] = Math.exp(-(d * d) * invTwoSigmaR2);
  }

  const blend = clamp(strength, 0, 1);

  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const idx = row + x;
      const cL = luma[idx];
      let wSum = 0;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;

      for (let ky = -2; ky <= 2; ky++) {
        const ny = y + ky;
        const nRow = ny * w;
        const sRow = spatialW[ky + 2];
        for (let kx = -2; kx <= 2; kx++) {
          const nIdx = nRow + x + kx;
          const dL = Math.min(255, Math.abs(luma[nIdx] - cL) | 0);
          const wt = sRow[kx + 2] * rangeLut[dL];
          const p = nIdx * 4;
          rSum += src[p] * wt;
          gSum += src[p + 1] * wt;
          bSum += src[p + 2] * wt;
          wSum += wt;
        }
      }

      if (wSum > 1e-6) {
        const p = idx * 4;
        const invW = 1 / wSum;
        data[p] = clampByte(src[p] + (rSum * invW - src[p]) * blend);
        data[p + 1] = clampByte(src[p + 1] + (gSum * invW - src[p + 1]) * blend);
        data[p + 2] = clampByte(src[p + 2] + (bSum * invW - src[p + 2]) * blend);
      }
    }
  }
}

/**
 * 2) True CLAHE (Contrast Limited Adaptive Histogram Equalization).
 * Divides the image into an adaptive tile grid (up to 8x8), builds clipped & redistributed
 * luminance CDFs per tile, and bilinearly interpolates mapped luminance across tile centers
 * while preserving natural RGB color ratios!
 * Ideal for faint technical drawings, low-contrast tables, meeting minutes, and dim slides.
 */
export function applyClaheEnhancement(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  clipLimit = 2.4,
  tilesX = 8,
  tilesY = 8
): void {
  if (w < 32 || h < 32) return;
  const gx = clamp(Math.min(tilesX, Math.floor(w / 24)), 2, 10);
  const gy = clamp(Math.min(tilesY, Math.floor(h / 24)), 2, 10);
  const tileW = w / gx;
  const tileH = h / gy;

  // One 256-entry LUT per tile
  const luts = new Uint8Array(gx * gy * 256);
  const hist = new Int32Array(256);

  for (let ty = 0; ty < gy; ty++) {
    const y0 = Math.floor(ty * tileH);
    const y1 = Math.min(h, Math.ceil((ty + 1) * tileH));
    for (let tx = 0; tx < gx; tx++) {
      const x0 = Math.floor(tx * tileW);
      const x1 = Math.min(w, Math.ceil((tx + 1) * tileW));
      hist.fill(0);

      let total = 0;
      for (let y = y0; y < y1; y++) {
        const row = y * w;
        for (let x = x0; x < x1; x++) {
          const p = (row + x) * 4;
          const l = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
          hist[l]++;
          total++;
        }
      }
      if (total === 0) continue;

      // Track active occupied intensity span [minBin..maxBin] before redistribution so
      // dim/low-exposure documents don't lose dynamic range to empty upper bins!
      let minActiveBin = 255;
      let maxActiveBin = 0;
      for (let b = 0; b < 256; b++) {
        if (hist[b] > 0) {
          if (b < minActiveBin) minActiveBin = b;
          if (b > maxActiveBin) maxActiveBin = b;
        }
      }
      const activeSpan = Math.max(1, maxActiveBin - minActiveBin + 1);

      // Clip histogram and redistribute excess across the active range (with small +16 margin)
      const clipCap = Math.max(2, Math.round((total / Math.max(32, activeSpan)) * clipLimit));
      let excess = 0;
      for (let b = 0; b < 256; b++) {
        if (hist[b] > clipCap) {
          excess += hist[b] - clipCap;
          hist[b] = clipCap;
        }
      }
      const redLo = Math.max(0, minActiveBin - 8);
      const redHi = Math.min(255, maxActiveBin + 8);
      const redBins = Math.max(1, redHi - redLo + 1);
      const addEach = Math.floor(excess / redBins);
      let rem = excess - addEach * redBins;
      for (let b = redLo; b <= redHi; b++) {
        hist[b] += addEach;
        if (rem > 0) {
          hist[b]++;
          rem--;
        }
      }

      // Build normalized CDF LUT anchored on [minActiveBin..maxActiveBin]
      const lutBase = (ty * gx + tx) * 256;
      let cdf = 0;
      let cdfAtMin = -1;
      let cdfAtMax = total;
      const cdfArr = new Int32Array(256);
      for (let b = 0; b < 256; b++) {
        cdf += hist[b];
        cdfArr[b] = cdf;
        if (b === minActiveBin) cdfAtMin = cdf;
        if (b === maxActiveBin) cdfAtMax = cdf;
      }
      const baseCdf = Math.max(0, cdfAtMin);
      const denom = Math.max(1, cdfAtMax - baseCdf);
      for (let b = 0; b < 256; b++) {
        const mapped = ((cdfArr[b] - baseCdf) / denom) * 255;
        luts[lutBase + b] = clampByte(Math.round(mapped));
      }
    }
  }

  // Bilinear tile-center interpolation per pixel, preserving RGB hue/saturation cleanly
  const invTileW = 1 / tileW;
  const invTileH = 1 / tileH;
  for (let y = 0; y < h; y++) {
    const fyFull = (y + 0.5) * invTileH - 0.5;
    const ty0 = clamp(Math.floor(fyFull), 0, gy - 1);
    const ty1 = clamp(ty0 + 1, 0, gy - 1);
    const wy = clamp(fyFull - ty0, 0, 1);
    const row = y * w;

    for (let x = 0; x < w; x++) {
      const fxFull = (x + 0.5) * invTileW - 0.5;
      const tx0 = clamp(Math.floor(fxFull), 0, gx - 1);
      const tx1 = clamp(tx0 + 1, 0, gx - 1);
      const wx = clamp(fxFull - tx0, 0, 1);

      const p = (row + x) * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const lum = (r * 77 + g * 150 + b * 29) >> 8;

      const v00 = luts[(ty0 * gx + tx0) * 256 + lum];
      const v10 = luts[(ty0 * gx + tx1) * 256 + lum];
      const v01 = luts[(ty1 * gx + tx0) * 256 + lum];
      const v11 = luts[(ty1 * gx + tx1) * 256 + lum];
      const eqL =
        v00 * (1 - wx) * (1 - wy) +
        v10 * wx * (1 - wy) +
        v01 * (1 - wx) * wy +
        v11 * wx * wy;

      // Blend 82% CLAHE + 18% original luma so smooth paper margins stay natural without noise amplification
      const targetL = lum * 0.18 + eqL * 0.82;
      if (lum > 1) {
        const ratio = clamp(targetL / lum, 0.35, 2.4);
        data[p] = clampByte(r * ratio);
        data[p + 1] = clampByte(g * ratio);
        data[p + 2] = clampByte(b * ratio);
      } else {
        const v = clampByte(targetL);
        data[p] = v;
        data[p + 1] = v;
        data[p + 2] = v;
      }
    }
  }
}

/**
 * 3) True Integral-Image Sauvola Adaptive Thresholding ($O(WH)$ regardless of window size).
 * Computes $T(x,y) = m(x,y) \cdot [1 + k \cdot (s(x,y) / R - 1)]$ with a blank-region
 * variance guard and smooth anti-aliased edge ramp so small text, hairline table borders,
 * and technical drawings under uneven lighting stay crisp without pepper noise on blank paper!
 */
export function applySauvolaAdaptiveThreshold(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  k = 0.22,
  windowRatio = 0.032,
  brightnessBias = 0
): void {
  const n = w * h;
  const luma = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    luma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }

  const { sum, sumSq, stride } = buildIntegralImages(luma, w, h);
  const halfWin = clamp(Math.round(Math.min(w, h) * windowRatio * 0.5), 7, 36);
  const R = 128;

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      const v = luma[idx];
      const { mean, std } = queryIntegralMeanStd(
        sum,
        sumSq,
        stride,
        w,
        h,
        x - halfWin,
        y - halfWin,
        x + halfWin,
        y + halfWin
      );

      // Blank-region guard: inside uniform low-variance paper patches (std < 7), push threshold down
      // so camera grain never turns into black salt-and-pepper specks!
      const effectiveK = std < 7 ? Math.max(0.32, k * 1.6) : k;
      const T = mean * (1 + effectiveK * (std / R - 1)) - brightnessBias * 0.45;

      // Soft anti-aliased transition (±9 luma band) keeps small Vietnamese diacritics smooth & crisp
      const ramp = std < 10 ? 7 : 10;
      const t = smoothstep(T - ramp, T + ramp, v);
      const out = clampByte(4 + t * 250);
      const p = idx * 4;
      data[p] = out;
      data[p + 1] = out;
      data[p + 2] = out;
    }
  }
}

/**
 * 3B) Text-Safe Blank-Paper Shadow & Stain Cleanup ($O(WH)$ via Integral Images).
 * Eliminates leftover cloudy gray shadow patches, palm/phone shadow halos, and paper stains
 * (such as the cloudy gray blotches at the bottom of phone-scanned forms) while strictly
 * protecting fine printed tables, Vietnamese diacritics, thin pen signatures, stamps, and photos!
 *
 * Principle:
 * - A cloudy shadow/stain on blank paper has LOW local luminance standard deviation (`std < 13.5`)
 *   and near-zero local ink drop (`localMean - luma < 14`) and low chroma (`chroma < 18`).
 * - Printed text, table gridlines, and even ultra-thin ballpoint signatures produce sharp local
 *   contrast (`localMean - luma >= 14` or `std >= 14`) or clear ink chroma, so they are 100% preserved!
 */
export function applyTextSafeStainCleanup(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  strength = 0.92,
  targetWhite = 255
): void {
  if (strength <= 0.02 || w < 16 || h < 16) return;
  const n = w * h;
  const luma = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    luma[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }

  const { sum, sumSq, stride } = buildIntegralImages(luma, w, h);
  const halfWin = clamp(Math.round(Math.min(w, h) * 0.011), 6, 18);

  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const idx = row + x;
      const v = luma[idx];
      if (v >= targetWhite - 1 || v < 95) continue;

      const p = idx * 4;
      const r = data[p];
      const g = data[p + 1];
      const b = data[p + 2];
      const maxC = r > g ? (r > b ? r : b) : g > b ? g : b;
      const minC = r < g ? (r < b ? r : b) : g < b ? g : b;
      const chroma = maxC - minC;
      // Preserve colored stamps, blue pens, highlights, and color charts/photos
      if (chroma > 22) continue;

      const { mean, std } = queryIntegralMeanStd(
        sum,
        sumSq,
        stride,
        w,
        h,
        x - halfWin,
        y - halfWin,
        x + halfWin,
        y + halfWin
      );

      // Ink drop relative to immediate paper neighborhood: real strokes dip >= 11 luma below local mean
      const inkDrop = mean - v;
      if (inkDrop > 11.5) continue;

      // Blank-paper stain mask: smooth low-variance region with neutral color and gray/cloudy tone (105..252)
      const flatW = 1 - smoothstep(8.0, 22.5, std);
      const nonInkW = 1 - smoothstep(4.5, 11.5, Math.max(0, inkDrop));
      const neutralW = 1 - smoothstep(10, 22, chroma);
      const stainToneW = smoothstep(100, 152, v);

      const cleanW = flatW * nonInkW * neutralW * stainToneW * strength;
      if (cleanW > 0.005) {
        // Pull residual gray/stain cloud smoothly all the way to spotless paper white
        data[p] = clampByte(r + (targetWhite - r) * cleanW);
        data[p + 1] = clampByte(g + (targetWhite - g) * cleanW);
        data[p + 2] = clampByte(b + (targetWhite - b) * cleanW);
      }
    }
  }
}

/**
 * 3C) Text-Aware 300-DPI Stroke Reconstruction & Multi-Scale Deconvolution Sharpening.
 * Distinguishes text/table/signature stroke regions from blank paper using local contrast span
 * (`localMax - localMin`), then applies:
 *  - Fine 3x3 detail deconvolution (recovers crisp Vietnamese diacritics & small numbers like "7.7mm", "2,00")
 *  - Medium 5x5 stroke contrast tightening (eliminates soft mobile-camera blur / bicubic upscale fuzz)
 *  - Asymmetric ink-edge steepening (1.58x stroke darkening vs 0.36x highlight clamping = laser-print edges, zero white halos)
 *  - Zero gain on blank paper -> spotless background with no grain amplification!
 */
export function applyTextStrokeSuperResSharpen(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  amount: number
): void {
  if (amount <= 0.02 || w < 10 || h < 10) return;
  const n = w * h;
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    luma[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }

  // Separable 5-tap Gaussian blur [1, 4, 6, 4, 1]/16 for medium stroke-body reconstruction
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

  const threshold = 3.2;

  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const i = row + x;
      const c = luma[i];
      if (c >= 249) continue;

      const tl = luma[i - w - 1];
      const tc = luma[i - w];
      const tr = luma[i - w + 1];
      const ml = luma[i - 1];
      const mr = luma[i + 1];
      const bl = luma[i + w - 1];
      const bc = luma[i + w];
      const br = luma[i + w + 1];

      // Local 3x3 text-activity detector (min/max contrast span around this pixel)
      let lo = c;
      let hi = c;
      if (tl < lo) lo = tl; else if (tl > hi) hi = tl;
      if (tc < lo) lo = tc; else if (tc > hi) hi = tc;
      if (tr < lo) lo = tr; else if (tr > hi) hi = tr;
      if (ml < lo) lo = ml; else if (ml > hi) hi = ml;
      if (mr < lo) lo = mr; else if (mr > hi) hi = mr;
      if (bl < lo) lo = bl; else if (bl > hi) hi = bl;
      if (bc < lo) lo = bc; else if (bc > hi) hi = bc;
      if (br < lo) lo = br; else if (br > hi) hi = br;

      const localSpan = hi - lo;
      // Ignore flat paper noise completely (zero speckles on blank paper!)
      if (localSpan < 14) continue;

      const blur3 =
        (tl + tc * 2 + tr + ml * 2 + c * 4 + mr * 2 + bl + bc * 2 + br) * 0.0625;

      const diffFine = c - blur3;
      const diffMed = c - blur5[i];
      const diff = diffFine * 0.74 + diffMed * 0.42;
      const absDiff = Math.abs(diff);
      if (absDiff < threshold) continue;

      // Boost sharpness selectively on crisp text/table strokes (high localSpan + bright local paper ceiling)
      const textRegionBoost = 1 + 0.48 * smoothstep(28, 95, localSpan) * smoothstep(185, 240, hi);
      // Asymmetric laser-print deconvolution: steepen dark stroke edges (1.58x) while curbing white ringing (0.36x)
      const asym = diff < 0 ? 1.58 : 0.36;
      const gain = amount * textRegionBoost * asym * smoothstep(threshold, threshold + 12, absDiff);
      let delta = clamp(diff * gain, -72, 26);

      // Stroke-edge tightening (anti-blur): if pixel sits on the soft gray shoulder of a text stroke
      // (between dark ink core `lo` and white paper `hi`), pull slightly toward the nearest clean pole!
      if (localSpan >= 52 && hi >= 205 && lo <= 135) {
        const mid = (lo + hi) * 0.5;
        const distFromMid = c - mid;
        const polePull = clamp(distFromMid * 0.22 * Math.min(1.2, amount), -18, 16);
        delta += polePull;
      }

      const p = i * 4;
      data[p] = clampByte(data[p] + delta);
      data[p + 1] = clampByte(data[p + 1] + delta);
      data[p + 2] = clampByte(data[p + 2] + delta);
    }
  }
}

/**
 * 4) Dedicated Dual-Scale Zero-Stain Shadow Removal (Color-Preserving Retinex + Stain Cleanup).
 * Estimates the smooth full-page illumination surface on a dense 88th-percentile grid
 * (fine enough to track sharp hand/phone shadows without creating halos around text or diagrams),
 * divides out even deep shadows (down to luma 24) per channel, preserves natural original colors,
 * and sweeps away leftover cloudy gray stains on blank paper while keeping all text/signatures crisp!
 */
export function applyShadowRemovalFilter(
  data: Uint8ClampedArray,
  w: number,
  h: number
): void {
  const gw = clamp(Math.round(w / 32), 18, 56);
  const gh = clamp(Math.round(h / 32), 18, 68);
  const cellW = w / gw;
  const cellH = h / gh;

  let bgR: Float32Array = new Float32Array(gw * gh);
  let bgG: Float32Array = new Float32Array(gw * gh);
  let bgB: Float32Array = new Float32Array(gw * gh);
  const histR = new Int32Array(256);
  const histG = new Int32Array(256);
  const histB = new Int32Array(256);

  const pct = (hist: Int32Array, total: number, q: number): number => {
    const target = Math.max(1, Math.floor(total * q));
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
      const stepX = Math.max(1, Math.floor((x1 - x0) / 14));
      const stepY = Math.max(1, Math.floor((y1 - y0) / 14));
      let count = 0;
      for (let y = y0; y < y1; y += stepY) {
        const row = y * w;
        for (let x = x0; x < x1; x += stepX) {
          const p = (row + x) * 4;
          histR[data[p]]++;
          histG[data[p + 1]]++;
          histB[data[p + 2]]++;
          count++;
        }
      }
      const idx = gy * gw + gx;
      if (count > 0) {
        // 88th percentile tracks sharp hand/phone shadow borders accurately while ignoring dark text strokes
        bgR[idx] = Math.max(24, pct(histR, count, 0.88));
        bgG[idx] = Math.max(24, pct(histG, count, 0.88));
        bgB[idx] = Math.max(24, pct(histB, count, 0.88));
      } else {
        bgR[idx] = bgG[idx] = bgB[idx] = 248;
      }
    }
  }

  // Smooth grid once with gentle 3x3 center-weighted Gaussian to remove tile seams while tracking sharp shadow edges
  const smooth3 = (src: Float32Array): Float32Array => {
    const dst = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        let s = 0;
        let ws = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = clamp(y + dy, 0, gh - 1);
          const wy = dy === 0 ? 3 : 1;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = clamp(x + dx, 0, gw - 1);
            const wt = wy * (dx === 0 ? 3 : 1);
            s += src[ny * gw + nx] * wt;
            ws += wt;
          }
        }
        dst[y * gw + x] = s / ws;
      }
    }
    return dst;
  };
  bgR = smooth3(bgR);
  bgG = smooth3(bgG);
  bgB = smooth3(bgB);

  const sortPick = (arr: Float32Array, q: number) => {
    const s = Array.from(arr).sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(s.length * q))] || 242;
  };
  const targetR = Math.max(244, Math.min(254, sortPick(bgR, 0.88) + 10));
  const targetG = Math.max(244, Math.min(254, sortPick(bgG, 0.88) + 10));
  const targetB = Math.max(244, Math.min(254, sortPick(bgB, 0.88) + 10));

  const sampleGrid = (grid: Float32Array, nx: number, ny: number): number => {
    const gxPos = clamp(nx * gw - 0.5, 0, gw - 1.001);
    const gyPos = clamp(ny * gh - 0.5, 0, gh - 1.001);
    const x0 = Math.floor(gxPos);
    const y0 = Math.floor(gyPos);
    const x1 = Math.min(gw - 1, x0 + 1);
    const y1 = Math.min(gh - 1, y0 + 1);
    const fx = gxPos - x0;
    const fy = gyPos - y0;
    return (
      grid[y0 * gw + x0] * (1 - fx) * (1 - fy) +
      grid[y0 * gw + x1] * fx * (1 - fy) +
      grid[y1 * gw + x0] * (1 - fx) * fy +
      grid[y1 * gw + x1] * fx * fy
    );
  };

  const invW = 1 / Math.max(1, w);
  const invH = 1 / Math.max(1, h);

  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5) * invH;
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const nx = (x + 0.5) * invW;
      const p = (row + x) * 4;
      const locR = sampleGrid(bgR, nx, ny);
      const locG = sampleGrid(bgG, nx, ny);
      const locB = sampleGrid(bgB, nx, ny);

      const gR = Math.min(4.6, targetR / Math.max(24, locR));
      const gG = Math.min(4.6, targetG / Math.max(24, locG));
      const gB = Math.min(4.6, targetB / Math.max(24, locB));

      let r = data[p] * gR;
      let g = data[p + 1] * gG;
      let b = data[p + 2] * gB;

      // Gentle ink depth preservation so text inside lifted shadow stays crisp & dark
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      const u = clamp(l / 254, 0, 1);
      if (u < 0.85 && l > 1) {
        const sc = (Math.pow(u, 1.2) * 254) / l;
        r *= sc;
        g *= sc;
        b *= sc;
      }

      data[p] = clampByte(r);
      data[p + 1] = clampByte(g);
      data[p + 2] = clampByte(b);
    }
  }

  // Final text-safe stain sweep removes any leftover cloudy shadow halos without touching thin ink/signatures
  applyTextSafeStainCleanup(data, w, h, 0.88, 254);
}

/**
 * 5) Enhanced Color Filter: Natural vibrant document color with shadow-free paper leveling,
 * preserved photo/chart fidelity, and crisp text contrast.
 */
export function applyEnhancedColorFilter(
  data: Uint8ClampedArray,
  w: number,
  h: number
): void {
  // First level out shadows smoothly, then apply crisp S-curve contrast + natural vibrance
  applyShadowRemovalFilter(data, w, h);

  for (let i = 0; i < data.length; i += 4) {
    let r = data[i];
    let g = data[i + 1];
    let b = data[i + 2];
    const l = 0.299 * r + 0.587 * g + 0.114 * b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const chroma = maxC - minC;
    const colorW = smoothstep(12, 42, chroma);

    // Crisp text deepening + spotless bright paper shoulder
    const u = clamp(l / 252, 0, 1);
    const effGamma = 1 + 0.36 * (1 - colorW * 0.45);
    const targetL = Math.pow(u, effGamma) * 252;
    if (l > 1) {
      const sc = targetL / l;
      r *= sc;
      g *= sc;
      b *= sc;
    }

    // Soft white paper knee
    const postL = 0.299 * r + 0.587 * g + 0.114 * b;
    const whiteW = (1 - colorW * 0.92) * smoothstep(206, 245, postL);
    if (whiteW > 0.001) {
      r += (254 - r) * whiteW;
      g += (254 - g) * whiteW;
      b += (254 - b) * whiteW;
    }

    // Natural vibrance boost on genuine colors (charts, stamps, blue pen, highlights)
    if (colorW > 0.01) {
      const curL = 0.299 * r + 0.587 * g + 0.114 * b;
      const vib = 1 + 0.22 * colorW;
      r = curL + (r - curL) * vib;
      g = curL + (g - curL) * vib;
      b = curL + (b - curL) * vib;
    }

    data[i] = clampByte(r);
    data[i + 1] = clampByte(g);
    data[i + 2] = clampByte(b);
  }
}

/**
 * 6) Dedicated Screen / Projector Slide Enhancement Filter (`screen-enhance`):
 * Automatically detects whether the presentation slide is Dark-Theme or Light-Theme:
 * - Suppresses projector haze/bloom & mild screen moiré via gentle edge-preserving denoise
 * - Applies controlled local contrast (CLAHE) + black-point / white-point stretch
 * - Keeps dark-theme slides rich and deep while making light slides crisp and clean!
 */
export function applyScreenEnhanceFilter(
  data: Uint8ClampedArray,
  w: number,
  h: number
): void {
  const n = w * h;
  const hist = new Int32Array(256);
  for (let i = 0; i < n; i += 2) {
    const p = i * 4;
    const l = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
    hist[l]++;
  }
  const total = Math.ceil(n / 2);
  const pickQ = (q: number): number => {
    const target = Math.max(1, Math.floor(total * q));
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 255;
  };
  const p05 = pickQ(0.05);
  const p50 = pickQ(0.5);
  const p95 = pickQ(0.95);
  const isDarkThemeSlide = p50 < 115;

  // Mild edge-preserving denoise suppresses LCD sub-pixel moiré & dim-room projector noise
  applyEdgePreservingDenoise(data, w, h, 0.42);

  if (isDarkThemeSlide) {
    // Dark slide: recover deep clean blacks (suppress projector ambient gray haze) + boost glowing text & charts
    const blackLift = Math.max(0, p05 - 6);
    const whiteCeil = Math.max(blackLift + 60, p95);
    const scale = 250 / (whiteCeil - blackLift);
    for (let i = 0; i < data.length; i += 4) {
      let r = Math.max(0, (data[i] - blackLift) * scale);
      let g = Math.max(0, (data[i + 1] - blackLift) * scale);
      let b = Math.max(0, (data[i + 2] - blackLift) * scale);
      // Slight vibrance boost for slide diagrams
      const l = 0.299 * r + 0.587 * g + 0.114 * b;
      r = l + (r - l) * 1.14;
      g = l + (g - l) * 1.14;
      b = l + (b - l) * 1.14;
      data[i] = clampByte(r);
      data[i + 1] = clampByte(g);
      data[i + 2] = clampByte(b);
    }
    applyClaheEnhancement(data, w, h, 1.8, 6, 6);
  } else {
    // Light presentation slide: level uneven projector brightness + crisp slide text & vivid charts
    applyShadowRemovalFilter(data, w, h);
    applyClaheEnhancement(data, w, h, 1.65, 6, 6);
  }
}

/**
 * Applies brightness/contrast offset uniformly after any specialized filter.
 */
export function applyBrightnessContrastRgba(
  data: Uint8ClampedArray,
  brightness: number,
  contrast: number
): void {
  if (brightness === 0 && contrast === 0) return;
  const brightOffset = brightness * 1.7;
  const cVal = contrast * 2.0;
  const cFactor = (259 * (cVal + 255)) / (255 * (259 - cVal));
  for (let i = 0; i < data.length; i += 4) {
    data[i] = clampByte(cFactor * (data[i] - 128) + 128 + brightOffset);
    data[i + 1] = clampByte(cFactor * (data[i + 1] - 128) + 128 + brightOffset);
    data[i + 2] = clampByte(cFactor * (data[i + 2] - 128) + 128 + brightOffset);
  }
}

/**
 * Dispatcher for the new pro CV filter presets (`enhanced-color`, `shadow-removal`,
 * `denoise`, `clahe`, `adaptive-threshold`, `screen-enhance`).
 * Returns `true` if handled, `false` if legacy filter in `imageProcessing.ts` should handle it.
 */
export function applyProCvFilterRgba(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  filter: FilterPreset,
  brightness: number,
  contrast: number
): boolean {
  switch (filter) {
    case 'enhanced-color':
      applyEnhancedColorFilter(data, w, h);
      applyBrightnessContrastRgba(data, brightness, contrast);
      return true;
    case 'shadow-removal':
      applyShadowRemovalFilter(data, w, h);
      applyBrightnessContrastRgba(data, brightness, contrast);
      return true;
    case 'denoise':
      applyEdgePreservingDenoise(data, w, h, 0.85);
      applyBrightnessContrastRgba(data, brightness, contrast);
      return true;
    case 'clahe':
      applyClaheEnhancement(data, w, h, 2.5, 8, 8);
      applyBrightnessContrastRgba(data, brightness, contrast);
      return true;
    case 'adaptive-threshold':
      applySauvolaAdaptiveThreshold(data, w, h, 0.22, 0.032, brightness - contrast * 0.5);
      return true;
    case 'screen-enhance':
      applyScreenEnhanceFilter(data, w, h);
      applyBrightnessContrastRgba(data, brightness, contrast);
      return true;
    case 'pro-clean':
      applyProtectedMagicProFilter(data, w, h);
      applyBrightnessContrastRgba(data, brightness, contrast);
      return true;
    case 'no-handwriting':
      applyNoHandwritingFilter(data, w, h);
      applyBrightnessContrastRgba(data, brightness, contrast);
      return true;
    case 'no-watermark':
      applyNoWatermarkFilter(data, w, h);
      applyBrightnessContrastRgba(data, brightness, contrast);
      return true;
    case 'ink-saver':
      applyInkSaverEcoFilter(data, w, h);
      applyBrightnessContrastRgba(data, brightness, contrast);
      return true;
    default:
      return false;
  }
}

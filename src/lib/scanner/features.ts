import { CornerPoint } from '../../types';
import { Quad } from './types';
import { clamp } from './geometry';

export interface ImageFeatureMaps {
  w: number;
  h: number;
  luma: Uint8Array;
  /** Opponent chroma R-B centered at 128 */
  chromaRB: Uint8Array;
  /** Opponent chroma R-G centered at 128 */
  chromaRG: Uint8Array;
  /** Smoothed luminance */
  smL: Float32Array;
  /** Multi-channel (luma + chroma fused) Sobel gradients */
  gradX: Float32Array;
  gradY: Float32Array;
  gradMag: Float32Array;
  /** Pure luminance Sobel gradients (for crisp edge-polarity analysis) */
  lumaGradX: Float32Array;
  lumaGradY: Float32Array;
  /** Text-erased morphological closing of luminance & chroma */
  bgL: Uint8Array;
  bgC: Uint8Array;
  /** Adaptive Canny edge binary map (0 or 1) */
  cannyEdges: Uint8Array;
  /** Directional paper-on-paper contact-shadow crease map (0..255, slices merged overlapping white sheets!) */
  creaseMap: Uint8Array;
  /** Shi-Tomasi / Harris corner response map */
  cornerResponse: Float32Array;
  /** Stroke/text transition energy map (high on printed text, tables & slide bullets; near 0 on blank surfaces) */
  textEnergy: Uint8Array;
  /** Inline quality diagnostics */
  sharpness: number;
  glareRatio: number;
  noiseLevel: number;
}

/**
 * Separable Grayscale Morphological Closing (Dilate -> Erode).
 * Erases printed text, table grids, and fine strokes while keeping sheet/screen borders exact.
 */
export function morphCloseGray(src: Uint8Array, w: number, h: number, radius = 3): Uint8Array {
  const n = w * h;
  const tmp = new Uint8Array(n);
  const dil = new Uint8Array(n);
  const out = new Uint8Array(n);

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
 * Computes integral sum & sum-of-squares images (`(w+1) x (h+1)`) in $O(WH)$
 * for $O(1)$ box mean/variance queries (Sauvola thresholding & local statistics).
 */
export function buildIntegralImages(
  luma: Uint8Array,
  w: number,
  h: number
): { sum: Float64Array; sumSq: Float64Array; stride: number } {
  const stride = w + 1;
  const sum = new Float64Array(stride * (h + 1));
  const sumSq = new Float64Array(stride * (h + 1));

  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    let rowSumSq = 0;
    const srcRow = y * w;
    const curRow = (y + 1) * stride;
    const prevRow = y * stride;
    for (let x = 0; x < w; x++) {
      const v = luma[srcRow + x];
      rowSum += v;
      rowSumSq += v * v;
      sum[curRow + x + 1] = sum[prevRow + x + 1] + rowSum;
      sumSq[curRow + x + 1] = sumSq[prevRow + x + 1] + rowSumSq;
    }
  }
  return { sum, sumSq, stride };
}

export function queryIntegralMeanStd(
  sum: Float64Array,
  sumSq: Float64Array,
  stride: number,
  w: number,
  h: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): { mean: number; std: number } {
  const ax = x0 < 0 ? 0 : x0;
  const ay = y0 < 0 ? 0 : y0;
  const bx = x1 >= w ? w - 1 : x1;
  const by = y1 >= h ? h - 1 : y1;
  const count = Math.max(1, (bx - ax + 1) * (by - ay + 1));

  const r0 = ay * stride;
  const r1 = (by + 1) * stride;
  const s = sum[r1 + bx + 1] - sum[r0 + bx + 1] - sum[r1 + ax] + sum[r0 + ax];
  const sq = sumSq[r1 + bx + 1] - sumSq[r0 + bx + 1] - sumSq[r1 + ax] + sumSq[r0 + ax];
  const mean = s / count;
  const variance = Math.max(0, sq / count - mean * mean);
  return { mean, std: Math.sqrt(variance) };
}

/**
 * Adaptive Canny Edge Detector with Non-Maximum Suppression & Dual-Threshold Hysteresis.
 * Automatically adapts thresholds from the image's gradient distribution so low-contrast
 * documents and high-contrast projector screens both yield crisp continuous boundaries.
 */
function computeAdaptiveCanny(
  gradX: Float32Array,
  gradY: Float32Array,
  gradMag: Float32Array,
  w: number,
  h: number
): Uint8Array {
  const n = w * h;
  const nms = new Float32Array(n);

  // 1) Non-Maximum Suppression along quantized 4-direction gradient normal
  let nonZeroCnt = 0;
  const hist = new Int32Array(128);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const m = gradMag[i];
      if (m < 2.2) continue;
      const gx = gradX[i];
      const gy = gradY[i];
      const ax = Math.abs(gx);
      const ay = Math.abs(gy);
      let m1 = 0;
      let m2 = 0;
      if (ax > ay * 2.414) {
        // Horizontal gradient (vertical edge)
        m1 = gradMag[i - 1];
        m2 = gradMag[i + 1];
      } else if (ay > ax * 2.414) {
        // Vertical gradient (horizontal edge)
        m1 = gradMag[i - w];
        m2 = gradMag[i + w];
      } else if (gx * gy > 0) {
        // +45 deg
        m1 = gradMag[i - w - 1];
        m2 = gradMag[i + w + 1];
      } else {
        // -45 deg
        m1 = gradMag[i - w + 1];
        m2 = gradMag[i + w - 1];
      }
      if (m >= m1 && m >= m2) {
        nms[i] = m;
        const bin = Math.min(127, Math.floor(m));
        hist[bin]++;
        nonZeroCnt++;
      }
    }
  }

  // 2) Adaptive high/low thresholds from upper tail of NMS magnitudes
  let highThr = 18;
  if (nonZeroCnt > 40) {
    const target = Math.floor(nonZeroCnt * 0.78);
    let acc = 0;
    for (let b = 0; b < 128; b++) {
      acc += hist[b];
      if (acc >= target) {
        highThr = Math.max(7.5, Math.min(34, b * 1.05));
        break;
      }
    }
  }
  const lowThr = Math.max(3.5, highThr * 0.42);

  // 3) Dual-threshold hysteresis BFS
  const edges = new Uint8Array(n);
  const stack = new Int32Array(n);
  let sp = 0;

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (nms[i] >= highThr) {
        edges[i] = 2; // strong
        stack[sp++] = i;
      } else if (nms[i] >= lowThr) {
        edges[i] = 1; // weak
      }
    }
  }

  while (sp > 0) {
    const cur = stack[--sp];
    const cx = cur % w;
    const cy = (cur / w) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      const ny = cy + dy;
      if (ny <= 0 || ny >= h - 1) continue;
      const nrow = ny * w;
      for (let dx = -1; dx <= 1; dx++) {
        if (dx === 0 && dy === 0) continue;
        const nx = cx + dx;
        if (nx <= 0 || nx >= w - 1) continue;
        const ni = nrow + nx;
        if (edges[ni] === 1) {
          edges[ni] = 2;
          stack[sp++] = ni;
        }
      }
    }
  }

  for (let i = 0; i < n; i++) {
    edges[i] = edges[i] === 2 ? 1 : 0;
  }
  return edges;
}

/**
 * Computes fast Shi-Tomasi minimum-eigenvalue corner response map using a 3x3 smoothed
 * structure tensor over the text-erased background gradient so document corners peak sharply
 * while printed characters inside the page don't drown them out.
 */
function computeCornerResponseMap(bgL: Uint8Array, w: number, h: number): Float32Array {
  const n = w * h;
  const ixx = new Float32Array(n);
  const iyy = new Float32Array(n);
  const ixy = new Float32Array(n);

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const gx =
        (bgL[i - w + 1] + 2 * bgL[i + 1] + bgL[i + w + 1] - (bgL[i - w - 1] + 2 * bgL[i - 1] + bgL[i + w - 1])) *
        0.25;
      const gy =
        (bgL[i + w - 1] + 2 * bgL[i + w] + bgL[i + w + 1] - (bgL[i - w - 1] + 2 * bgL[i - w] + bgL[i - w + 1])) *
        0.25;
      ixx[i] = gx * gx;
      iyy[i] = gy * gy;
      ixy[i] = gx * gy;
    }
  }

  const resp = new Float32Array(n);
  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const i = row + x;
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const r = (y + dy) * w + x;
        sxx += ixx[r - 1] + ixx[r] + ixx[r + 1];
        syy += iyy[r - 1] + iyy[r] + iyy[r + 1];
        sxy += ixy[r - 1] + ixy[r] + ixy[r + 1];
      }
      // Shi-Tomasi min eigenvalue: 0.5 * ((sxx + syy) - sqrt((sxx - syy)^2 + 4*sxy^2))
      const trace = sxx + syy;
      const diff = sxx - syy;
      const disc = Math.sqrt(diff * diff + 4 * sxy * sxy);
      const lambdaMin = 0.5 * (trace - disc);
      resp[i] = lambdaMin > 0 ? Math.sqrt(lambdaMin) : 0;
    }
  }
  return resp;
}

/**
 * Computes fast Stroke/Text Energy map by comparing raw luminance against the text-erased
 * morphological background (`|bgL - luma|`) gated by high local horizontal/vertical transitions.
 * Printed text, tables, handwriting, and slide typography produce strong concentrated energy,
 * whereas bare desks, walls, floor tiles, and vases produce low or diffuse response.
 */
function computeTextEnergyMap(
  luma: Uint8Array,
  bgL: Uint8Array,
  w: number,
  h: number
): Uint8Array {
  const n = w * h;
  const energy = new Uint8Array(n);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const inkDrop = bgL[i] - luma[i];
      // Also detect bright text on dark slides (Screen Mode dark theme!)
      const localMax = Math.max(luma[i - 1], luma[i + 1], luma[i - w], luma[i + w]);
      const localMin = Math.min(luma[i - 1], luma[i + 1], luma[i - w], luma[i + w]);
      const strokeSpan = localMax - localMin;
      const hDiff = Math.abs(luma[i + 1] - luma[i - 1]);
      const vDiff = Math.abs(luma[i + w] - luma[i - w]);
      // Text & table strokes have sharp local transitions over a narrow 1-3px width
      const darkInk = inkDrop >= 14 && strokeSpan >= 16 ? Math.min(255, (inkDrop - 10) * 3) : 0;
      const lightInk = strokeSpan >= 22 && (hDiff >= 18 || vDiff >= 18) ? Math.min(220, (strokeSpan - 16) * 2.5) : 0;
      const val = darkInk > lightInk ? darkInk : lightInk;
      energy[i] = val > 255 ? 255 : val;
    }
  }
  return energy;
}

/**
 * Directional Paper-on-Paper Contact-Shadow & Sheet-Bevel Detector (0..255).
 * Isolates razor-thin 1-3px contact shadow valleys & subtle step bevels between two overlapping
 * white sheets while rejecting broken printed text characters (which have dark jet-black ink &
 * strong tangential clutter).
 */
function computePaperCreaseMap(
  luma: Uint8Array,
  smL: Float32Array,
  bgL: Uint8Array,
  bgC: Uint8Array,
  gx: Float32Array,
  gy: Float32Array,
  w: number,
  h: number,
  noiseLevel: number
): Uint8Array {
  const n = w * h;
  const raw = new Uint8Array(n);
  // 4 perpendicular normal directions: H-edge (0,1), V-edge (1,0), diag+ (1,1), diag- (1,-1)
  const dirs: ReadonlyArray<[number, number]> = [
    [0, 3],
    [3, 0],
    [2, 2],
    [2, -2],
  ];

  // Noise-adaptive valley threshold: prevents high-ISO low-light grain from triggering fake creases
  const minValley = Math.max(3.6, noiseLevel * 1.25);

  for (let y = 4; y < h - 4; y++) {
    const row = y * w;
    for (let x = 4; x < w - 4; x++) {
      const i = row + x;
      const curL = smL[i];
      const bgHere = bgL[i];
      // Paper-on-paper contact shadows are soft gray (>= 66% of paper brightness in RAW luma!),
      // whereas 1px printed table borders & their immediate 1px Gaussian-blur neighbors have a dark
      // ink pixel (< 58% of paper brightness) right next to them -> 100% rejected!
      const inkFloor = bgHere * 0.58;
      if (
        bgHere < 85 ||
        luma[i] < bgHere * 0.66 ||
        curL < bgHere * 0.66 ||
        luma[i - 1] < inkFloor ||
        luma[i + 1] < inkFloor ||
        luma[i - w] < inkFloor ||
        luma[i + w] < inkFloor
      ) {
        continue;
      }

      let bestVal = 0;
      for (let d = 0; d < 4; d++) {
        const dx = dirs[d][0];
        const dy = dirs[d][1];
        const iA = (y - dy) * w + (x - dx);
        const iB = (y + dy) * w + (x + dx);
        // Both sides flanking a paper-on-paper crease must be relatively clean paper margins
        const bgA = bgL[iA];
        const bgB = bgL[iB];
        if (bgA < 85 || bgB < 85) continue;
        if (bgA - smL[iA] > 18 || bgB - smL[iB] > 18) continue;

        const flankMin = smL[iA] < smL[iB] ? smL[iA] : smL[iB];
        const valley = flankMin - curL;
        const bgStep = Math.abs(bgA - bgB);
        const cStep = Math.abs(bgC[iA] - bgC[iB]);

        // Directional normal vs tangential smoothness check
        const len = Math.hypot(dx, dy);
        const nx = dx / len;
        const ny = dy / len;
        const tx = -ny;
        const ty = nx;
        const nG = Math.abs(gx[i] * nx + gy[i] * ny);
        const tG = Math.abs(gx[i] * tx + gy[i] * ty);

        // 1) Thin soft contact shadow valley between overlapping white sheets
        if (valley >= minValley && valley <= 48 && tG <= nG * 1.15 + 3.0) {
          const vs = Math.min(255, Math.round(((valley - minValley * 0.6) / 14) * 255));
          if (vs > bestVal) bestVal = vs;
        }
        // 2) Clean subtle paper-to-paper brightness/tint bevel step
        if ((bgStep >= Math.max(4.5, noiseLevel * 1.1) || cStep >= 5.0) && nG >= 2.8 && tG <= nG * 0.72) {
          const ss = Math.min(255, Math.round(((Math.max(bgStep, cStep) - 3.0) / 16) * 255));
          if (ss > bestVal) bestVal = ss;
        }
      }
      raw[i] = bestVal;
    }
  }

  // Tangential continuity gate: keep pixels supported by at least 2 neighbors in 3x3 (drops isolated speckles)
  const out = new Uint8Array(n);
  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const i = row + x;
      const v = raw[i];
      if (v < 30) continue;
      let neighbors = 0;
      if (raw[i - 1] >= 26) neighbors++;
      if (raw[i + 1] >= 26) neighbors++;
      if (raw[i - w] >= 26) neighbors++;
      if (raw[i + w] >= 26) neighbors++;
      if (raw[i - w - 1] >= 26) neighbors++;
      if (raw[i - w + 1] >= 26) neighbors++;
      if (raw[i + w - 1] >= 26) neighbors++;
      if (raw[i + w + 1] >= 26) neighbors++;
      if (neighbors >= 2) out[i] = v;
    }
  }
  return out;
}

/**
 * Extracts all shared multi-scale CV feature maps from an RGBA buffer in a single pass (~2–4ms at 240px).
 */
export function extractImageFeatures(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  options?: {
    computeCanny?: boolean;
    computeCrease?: boolean;
    computeCorners?: boolean;
    computeText?: boolean;
  }
): ImageFeatureMaps {
  const n = w * h;
  const luma = new Uint8Array(n);
  const chromaRB = new Uint8Array(n);
  const chromaRG = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const r = rgba[p];
    const g = rgba[p + 1];
    const b = rgba[p + 2];
    luma[i] = (r * 77 + g * 150 + b * 29) >> 8;
    const crb = 128 + ((r - b) >> 1);
    const crg = 128 + ((r - g) >> 1);
    chromaRB[i] = crb < 0 ? 0 : crb > 255 ? 255 : crb;
    chromaRG[i] = crg < 0 ? 0 : crg > 255 ? 255 : crg;
  }

  // Center-weighted Laplacian sharpness + glare ratio + Immerkaer fast noise sigma
  let lapSum = 0;
  let lapSq = 0;
  let lapCnt = 0;
  let glareCnt = 0;
  let noiseAbsSum = 0;
  const sy0 = Math.max(1, Math.round(h * 0.2));
  const sy1 = Math.min(h - 2, Math.round(h * 0.8));
  const sx0 = Math.max(1, Math.round(w * 0.2));
  const sx1 = Math.min(w - 2, Math.round(w * 0.8));
  for (let y = sy0; y <= sy1; y++) {
    const row = y * w;
    for (let x = sx0; x <= sx1; x++) {
      const idx = row + x;
      const c = luma[idx];
      if (c >= 246) glareCnt++;
      const lap = luma[idx - w] + luma[idx + w] + luma[idx - 1] + luma[idx + 1] - (c << 2);
      lapSum += lap;
      lapSq += lap * lap;
      // Immerkaer 3x3 high-pass noise kernel [1 -2 1; -2 4 -2; 1 -2 1]
      const nResp =
        luma[idx - w - 1] -
        2 * luma[idx - w] +
        luma[idx - w + 1] -
        2 * luma[idx - 1] +
        4 * c -
        2 * luma[idx + 1] +
        luma[idx + w - 1] -
        2 * luma[idx + w] +
        luma[idx + w + 1];
      noiseAbsSum += Math.abs(nResp);
      lapCnt++;
    }
  }
  const sharpness = lapCnt > 0 ? lapSq / lapCnt - (lapSum / lapCnt) * (lapSum / lapCnt) : 0;
  const glareRatio = lapCnt > 0 ? glareCnt / lapCnt : 0;
  // Standard Immerkaer scaling: sigma ≈ sqrt(pi/2) / 6 * mean(|resp|) ≈ 0.2088 * mean(|resp|)
  const noiseLevel = lapCnt > 0 ? (noiseAbsSum / lapCnt) * 0.2088 : 0;

  // 3x3 Gaussian blur on luma & chroma
  const smL = new Float32Array(n);
  const smRB = new Float32Array(n);
  const smRG = new Float32Array(n);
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
      smRB[i] =
        (chromaRB[i - w] + chromaRB[i - 1] + chromaRB[i] * 4 + chromaRB[i + 1] + chromaRB[i + w]) *
        0.125;
      smRG[i] =
        (chromaRG[i - w] + chromaRG[i - 1] + chromaRG[i] * 4 + chromaRG[i + 1] + chromaRG[i + w]) *
        0.125;
    }
  }

  // Multi-channel Sobel gradients: fuses luminance + chromaticity so low-luma-contrast edges
  // (e.g. white sheet on warm wood or bright colored screen on light wall) are detected cleanly!
  const lumaGradX = new Float32Array(n);
  const lumaGradY = new Float32Array(n);
  const gradX = new Float32Array(n);
  const gradY = new Float32Array(n);
  const gradMag = new Float32Array(n);

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      const lgx =
        (smL[i - w + 1] + smL[i + 1] * 2 + smL[i + w + 1] - (smL[i - w - 1] + smL[i - 1] * 2 + smL[i + w - 1])) *
        0.25;
      const lgy =
        (smL[i + w - 1] + smL[i + w] * 2 + smL[i + w + 1] - (smL[i - w - 1] + smL[i - w] * 2 + smL[i - w + 1])) *
        0.25;
      lumaGradX[i] = lgx;
      lumaGradY[i] = lgy;

      const cgx1 = (smRB[i + 1] - smRB[i - 1]) * 0.65;
      const cgy1 = (smRB[i + w] - smRB[i - w]) * 0.65;
      const cgx2 = (smRG[i + 1] - smRG[i - 1]) * 0.65;
      const cgy2 = (smRG[i + w] - smRG[i - w]) * 0.65;

      // Pick dominant channel direction while boosting magnitude by chroma contrast
      const lMag = Math.hypot(lgx, lgy);
      const c1Mag = Math.hypot(cgx1, cgy1);
      const c2Mag = Math.hypot(cgx2, cgy2);
      if (lMag >= c1Mag && lMag >= c2Mag) {
        gradX[i] = lgx;
        gradY[i] = lgy;
        gradMag[i] = lMag + Math.max(c1Mag, c2Mag) * 0.25;
      } else if (c1Mag >= c2Mag) {
        gradX[i] = cgx1;
        gradY[i] = cgy1;
        gradMag[i] = c1Mag + lMag * 0.35;
      } else {
        gradX[i] = cgx2;
        gradY[i] = cgy2;
        gradMag[i] = c2Mag + lMag * 0.35;
      }
    }
  }

  // Morphological closing removes dark text/table ink while keeping paper & screen outlines crisp
  const closeRad = Math.max(3, Math.min(5, Math.round(Math.min(w, h) / 38)));
  const bgL = morphCloseGray(luma, w, h, closeRad);
  const bgC = morphCloseGray(chromaRB, w, h, Math.max(2, closeRad - 1));

  const cannyEdges =
    options?.computeCanny !== false
      ? computeAdaptiveCanny(gradX, gradY, gradMag, w, h)
      : new Uint8Array(n);

  const creaseMap =
    options?.computeCrease !== false
      ? computePaperCreaseMap(luma, smL, bgL, bgC, lumaGradX, lumaGradY, w, h, noiseLevel)
      : new Uint8Array(n);

  const cornerResponse =
    options?.computeCorners !== false ? computeCornerResponseMap(bgL, w, h) : new Float32Array(n);

  const textEnergy =
    options?.computeText !== false ? computeTextEnergyMap(luma, bgL, w, h) : new Uint8Array(n);

  return {
    w,
    h,
    luma,
    chromaRB,
    chromaRG,
    smL,
    gradX,
    gradY,
    gradMag,
    lumaGradX,
    lumaGradY,
    bgL,
    bgC,
    cannyEdges,
    creaseMap,
    cornerResponse,
    textEnergy,
    sharpness,
    glareRatio,
    noiseLevel,
  };
}

/**
 * Evaluates structured text/table/slide content density inside a candidate quad vs outside.
 * Samples an interior 14x14 projective grid and measures:
 *   1) Stroke energy fraction (density of printed/typed strokes inside the candidate)
 *   2) Horizontal text-row periodicity (variance across rows of interior stroke projection)
 *   3) Inside-to-outside contrast bonus (real document has organized ink/content inside a clean margin)
 * Returns a normalized score in [0..1].
 */
export function evaluateQuadTextStructure(
  feat: ImageFeatureMaps,
  quad: Quad,
  mode: 'document' | 'screen'
): number {
  const { w, h, textEnergy, luma } = feat;
  const ROWS = 14;
  const COLS = 14;
  const rowCounts = new Float32Array(ROWS);
  let activeCells = 0;
  let totalCells = 0;
  let energySum = 0;
  let minL = 255;
  let maxL = 0;
  let marginCleanHits = 0;
  let marginTotal = 0;

  for (let gy = 0; gy < ROWS; gy++) {
    const v = 0.08 + (gy / (ROWS - 1)) * 0.84;
    let rowEnergy = 0;
    for (let gx = 0; gx < COLS; gx++) {
      const u = 0.08 + (gx / (COLS - 1)) * 0.84;
      const px = Math.round(
        ((1 - u) * (1 - v) * quad[0].x +
          u * (1 - v) * quad[1].x +
          u * v * quad[2].x +
          (1 - u) * v * quad[3].x) *
          w
      );
      const py = Math.round(
        ((1 - u) * (1 - v) * quad[0].y +
          u * (1 - v) * quad[1].y +
          u * v * quad[2].y +
          (1 - u) * v * quad[3].y) *
          h
      );
      if (px < 2 || px >= w - 2 || py < 2 || py >= h - 2) continue;

      // Sample small 3x3 patch max so thin 1px text lines are never missed by grid stride
      let patchMax = 0;
      let patchL = luma[py * w + px];
      for (let dy = -1; dy <= 1; dy++) {
        const r = (py + dy) * w + px;
        for (let dx = -1; dx <= 1; dx++) {
          const e = textEnergy[r + dx];
          if (e > patchMax) patchMax = e;
        }
      }
      if (patchL < minL) minL = patchL;
      if (patchL > maxL) maxL = patchL;

      totalCells++;
      const isOuterMargin = gx === 0 || gx === COLS - 1 || gy === 0 || gy === ROWS - 1;
      if (isOuterMargin) {
        marginTotal++;
        if (patchMax < 40) marginCleanHits++;
      } else {
        if (patchMax >= 32) {
          activeCells++;
          energySum += Math.min(1, patchMax / 110);
          rowEnergy += Math.min(1, patchMax / 110);
        }
      }
    }
    rowCounts[gy] = rowEnergy;
  }

  if (totalCells < 24) return 0;
  const innerTotal = Math.max(1, totalCells - marginTotal);
  const density = activeCells / innerTotal;
  const avgEnergy = energySum / innerTotal;

  // Measure horizontal line/table periodicity: real text documents have alternating ink rows & whitespace
  let rowMean = 0;
  for (let r = 1; r < ROWS - 1; r++) rowMean += rowCounts[r];
  rowMean /= ROWS - 2;
  let rowVar = 0;
  for (let r = 1; r < ROWS - 1; r++) {
    const d = rowCounts[r] - rowMean;
    rowVar += d * d;
  }
  const rowStd = Math.sqrt(rowVar / (ROWS - 2));
  const rowStructure = clamp(rowStd / 2.2, 0, 1);

  // Sweet-spot density: documents have 4%..78% active text/table patches; solid chaotic clutter (>92%) is penalized slightly
  let densityScore = 0;
  if (density < 0.03) {
    densityScore = density * 5; // nearly blank sheet still gets small base credit
  } else if (density <= 0.78) {
    densityScore = 0.25 + 0.75 * clamp((density - 0.03) / 0.32, 0, 1);
  } else {
    densityScore = Math.max(0.45, 1.0 - (density - 0.78) * 1.6);
  }

  const marginCleanRatio = marginTotal > 0 ? marginCleanHits / marginTotal : 0.5;
  const dynamicRange = clamp((maxL - minL - 18) / 110, 0, 1);

  if (mode === 'screen') {
    // Projector slides & monitors have high dynamic range + organized typography/charts
    return clamp(
      densityScore * 0.38 +
        avgEnergy * 0.22 +
        rowStructure * 0.16 +
        dynamicRange * 0.24,
      0,
      1
    );
  }

  // Document mode rewards organized text rows, dynamic contrast, AND clean paper margins
  return clamp(
    densityScore * 0.36 +
      avgEnergy * 0.22 +
      rowStructure * 0.2 +
      marginCleanRatio * 0.12 +
      dynamicRange * 0.1,
    0,
    1
  );
}

/**
 * Computes fast sub-pixel bilinear sample on a Float32Array field.
 */
export function sampleBilinearF32(
  arr: Float32Array,
  w: number,
  h: number,
  px: number,
  py: number
): number {
  const cx = clamp(px, 0, w - 1.001);
  const cy = clamp(py, 0, h - 1.001);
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
}

/**
 * Estimates dominant text-line orientation modulo 90° (`angleMod90` in `[0, π/2)`) inside a
 * local neighborhood around `seed` using double-angle circular voting over ink gradients.
 * When messy documents overlap at different rotations, the top sheet's edges align cleanly
 * with the text lines inside it while underlying sheets rotated differently disagree!
 */
export function estimateLocalTextOrientation(
  feat: ImageFeatureMaps,
  seed: CornerPoint
): { angleMod90: number; confidence: number } {
  const { w, h, textEnergy, lumaGradX, lumaGradY } = feat;
  const cx = clamp(Math.round(seed.x * w), 8, w - 9);
  const cy = clamp(Math.round(seed.y * h), 8, h - 9);
  const rx = Math.max(14, Math.round(w * 0.22));
  const ry = Math.max(14, Math.round(h * 0.22));
  const x0 = Math.max(2, cx - rx);
  const x1 = Math.min(w - 3, cx + rx);
  const y0 = Math.max(2, cy - ry);
  const y1 = Math.min(h - 3, cy + ry);

  // 4-fold circular moment (cos(4θ), sin(4θ)) wraps every 90° (text baseline & vertical stems align!)
  let c4 = 0;
  let s4 = 0;
  let wSum = 0;
  for (let y = y0; y <= y1; y += 2) {
    const row = y * w;
    for (let x = x0; x <= x1; x += 2) {
      const i = row + x;
      if (textEnergy[i] < 36) continue;
      const gx = lumaGradX[i];
      const gy = lumaGradY[i];
      const mag = Math.hypot(gx, gy);
      if (mag < 6) continue;
      const ang = Math.atan2(gy, gx);
      const wt = Math.min(3, mag / 14);
      c4 += Math.cos(4 * ang) * wt;
      s4 += Math.sin(4 * ang) * wt;
      wSum += wt;
    }
  }

  if (wSum < 25) return { angleMod90: 0, confidence: 0 };
  const R = Math.hypot(c4, s4) / wSum;
  const halfPi = Math.PI * 0.5;
  const rawAng = Math.atan2(s4, c4) * 0.25;
  const angleMod90 = ((rawAng % halfPi) + halfPi) % halfPi;
  return { angleMod90, confidence: clamp((R - 0.14) / 0.45, 0, 1) };
}

/**
 * Physical Top-Sheet Law Evaluator (Gap-Free 32-Bin Projective Crease Scan):
 * A true TOP sheet has NO long continuous paper-on-paper crease slicing straight across its interior!
 * A merged stack (top + bottom sheet) or wrong outer pile WILL have a straight crease from the top
 * sheet cutting 38%-100% across its interior. Binning across 32 u-slices and 32 v-slices catches
 * ANY interior sheet boundary regardless of exact position with zero blind gaps!
 */
export function evaluateInternalCreaseCrossing(
  feat: ImageFeatureMaps,
  quad: Quad
): number {
  const { w, h, creaseMap } = feat;
  const BINS = 32;
  const uHits = new Uint16Array(BINS);
  const vHits = new Uint16Array(BINS);
  const uMaxConsec = new Uint16Array(BINS);
  const vMaxConsec = new Uint16Array(BINS);

  const projectPt = (u: number, v: number): [number, number] => [
    ((1 - u) * (1 - v) * quad[0].x +
      u * (1 - v) * quad[1].x +
      u * v * quad[2].x +
      (1 - u) * v * quad[3].x) *
      w,
    ((1 - u) * (1 - v) * quad[0].y +
      u * (1 - v) * quad[1].y +
      u * v * quad[2].y +
      (1 - u) * v * quad[3].y) *
      h,
  ];

  // Sample 32x32 interior projective grid (strictly inside 0.09..0.91 away from the candidate's own 4 edges)
  const gridHit = new Uint8Array(BINS * BINS);
  for (let bv = 0; bv < BINS; bv++) {
    const v = 0.09 + (bv / (BINS - 1)) * 0.82;
    for (let bu = 0; bu < BINS; bu++) {
      const u = 0.09 + (bu / (BINS - 1)) * 0.82;
      const [px, py] = projectPt(u, v);
      const ix = Math.round(px);
      const iy = Math.round(py);
      if (ix < 3 || ix >= w - 3 || iy < 3 || iy >= h - 3) continue;

      // 3x3 max on creaseMap so a 1px-thin shadow crease never slips between grid samples
      let peak = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const r = (iy + dy) * w + ix;
        const m0 = creaseMap[r - 1];
        const m1 = creaseMap[r];
        const m2 = creaseMap[r + 1];
        if (m0 > peak) peak = m0;
        if (m1 > peak) peak = m1;
        if (m2 > peak) peak = m2;
      }
      if (peak >= 40) {
        gridHit[bv * BINS + bu] = 1;
        uHits[bu]++;
        vHits[bv]++;
      }
    }
  }

  // Compute longest contiguous run along every u-column and every v-row (allowing 1-cell bridge)
  for (let bu = 0; bu < BINS; bu++) {
    let cur = 0;
    let miss = 0;
    let best = 0;
    for (let bv = 0; bv < BINS; bv++) {
      const hit =
        gridHit[bv * BINS + bu] ||
        (bu > 0 && gridHit[bv * BINS + bu - 1]) ||
        (bu + 1 < BINS && gridHit[bv * BINS + bu + 1]);
      if (hit) {
        cur++;
        miss = 0;
        if (cur > best) best = cur;
      } else {
        miss++;
        if (miss > 1) cur = 0;
      }
    }
    uMaxConsec[bu] = best;
  }

  for (let bv = 0; bv < BINS; bv++) {
    let cur = 0;
    let miss = 0;
    let best = 0;
    for (let bu = 0; bu < BINS; bu++) {
      const hit =
        gridHit[bv * BINS + bu] ||
        (bv > 0 && gridHit[(bv - 1) * BINS + bu]) ||
        (bv + 1 < BINS && gridHit[(bv + 1) * BINS + bu]);
      if (hit) {
        cur++;
        miss = 0;
        if (cur > best) best = cur;
      } else {
        miss++;
        if (miss > 1) cur = 0;
      }
    }
    vMaxConsec[bv] = best;
  }

  let worstFrac = 0;
  for (let i = 0; i < BINS; i++) {
    const fU = uMaxConsec[i] / BINS;
    const fV = vMaxConsec[i] / BINS;
    if (fU > worstFrac) worstFrac = fU;
    if (fV > worstFrac) worstFrac = fV;
  }

  // Only penalize long continuous interior creases (>= 38% of sheet width/height)
  return clamp((worstFrac - 0.36) / 0.42, 0, 1);
}


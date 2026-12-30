import { ScanAspectPreset } from '../../types';
import { PerspectiveWarpOptions, Quad, ScanDetectionMode } from './types';
import {
  catmullRomWeight,
  clamp,
  clampByte,
  computeNormalizedHomography,
  estimateTrueRectAspect,
  isFullFrameQuad,
} from './geometry';

export interface AspectPresetRatio {
  id: ScanAspectPreset;
  shortOverLong: number | null;
}

const ASPECT_RATIO_TABLE: Record<ScanAspectPreset, number | null> = {
  auto: null,
  a4: 210 / 297,
  a3: 297 / 420,
  a5: 148 / 210,
  b5: 176 / 250,
  letter: 215.9 / 279.4,
  legal: 215.9 / 355.6,
  'id-card': 54 / 85.6,
  passport: 88 / 125,
  'business-card': 54 / 90,
  receipt: 80 / 180,
  'photo-4x6': 100 / 150,
  square: 1,
};

export interface WarpedRgbaResult {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  homography: number[];
  estimatedAspect: number;
}

/**
 * Resolves ideal output pixel dimensions (width, height) from the 4 perspective corners,
 * preserving full resolution and automatically restoring the true physical W/H ratio
 * (using Zhang/White-Seitz projective focal recovery or explicit preset).
 */
export function resolveWarpOutputSize(
  srcW: number,
  srcH: number,
  corners: Quad,
  options?: {
    aspectPreset?: ScanAspectPreset;
    detectionMode?: ScanDetectionMode;
    maxDimension?: number;
  }
): { outW: number; outH: number; estimatedAspect: number } {
  const maxDimension = options?.maxDimension ?? 3508;
  const aspectPreset = options?.aspectPreset ?? 'auto';
  const mode = options?.detectionMode ?? 'document';

  const srcPts: [number, number][] = corners.map((p) => [p.x * srcW, p.y * srcH]);
  const topW = Math.hypot(srcPts[1][0] - srcPts[0][0], srcPts[1][1] - srcPts[0][1]);
  const botW = Math.hypot(srcPts[2][0] - srcPts[3][0], srcPts[2][1] - srcPts[3][1]);
  const leftH = Math.hypot(srcPts[3][0] - srcPts[0][0], srcPts[3][1] - srcPts[0][1]);
  const rightH = Math.hypot(srcPts[2][0] - srcPts[1][0], srcPts[2][1] - srcPts[1][1]);

  let outW = Math.max(120, Math.round(Math.max(topW, botW)));
  let outH = Math.max(120, Math.round(Math.max(leftH, rightH)));

  let estAspect = estimateTrueRectAspect(srcPts, srcW, srcH);

  // In Screen Mode under auto aspect, gently snap near standard 16:9 / 16:10 / 4:3 only if within 4%
  if (aspectPreset === 'auto' && mode === 'screen') {
    for (const std of [16 / 9, 16 / 10, 4 / 3]) {
      if (Math.abs(estAspect - std) / std < 0.04) {
        estAspect = estAspect * 0.45 + std * 0.55;
        break;
      }
    }
  }

  let targetAspect = estAspect;
  const fixedRatio = ASPECT_RATIO_TABLE[aspectPreset];
  if (fixedRatio !== null) {
    const isLandscape = estAspect > 1.04;
    targetAspect = isLandscape ? 1 / fixedRatio : fixedRatio;
  }

  // Clamp aspect ratio within physically sane bounds to prevent distorted strips
  targetAspect = clamp(targetAspect, 0.25, 3.8);

  const maxEdgeRaw = Math.max(outW, outH);
  if (targetAspect >= 1) {
    outW = Math.max(120, Math.round(maxEdgeRaw));
    outH = Math.max(120, Math.round(maxEdgeRaw / targetAspect));
  } else {
    outH = Math.max(120, Math.round(maxEdgeRaw));
    outW = Math.max(120, Math.round(maxEdgeRaw * targetAspect));
  }

  const rawLong = Math.max(outW, outH);
  // Target 250-300 DPI effective text density (~2560-3508px long edge for A4) via Catmull-Rom bicubic super-sampling
  // so small tables & Vietnamese diacritics from 1080p webcams reconstruct crisply!
  const minTargetLong = maxDimension > 1000 ? Math.min(maxDimension, 2560) : 0;
  let outScale = Math.min(1, maxDimension / rawLong);
  if (minTargetLong > 0 && rawLong < minTargetLong) {
    outScale = Math.min(2.4, minTargetLong / rawLong);
  }

  return {
    outW: Math.max(120, Math.round(outW * outScale)),
    outH: Math.max(120, Math.round(outH * outScale)),
    estimatedAspect: targetAspect,
  };
}

/**
 * Pure RGBA Perspective Correction using Hartley-Normalized DLT Homography +
 * Catmull-Rom Bicubic (high-res crisp text) / Bilinear (fast preview) resampling.
 * Guarantees edge-pixel clamping so zero content is lost along the 4 document/screen borders.
 */
export function warpPerspectiveRgba(
  srcData: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  options: PerspectiveWarpOptions
): WarpedRgbaResult {
  const { corners, maxDimension = 2800, aspectPreset = 'auto', detectionMode = 'document' } = options;

  if (isFullFrameQuad(corners)) {
    return {
      data: new Uint8ClampedArray(srcData),
      width: srcW,
      height: srcH,
      homography: [1, 0, 0, 0, 1, 0, 0, 0, 1],
      estimatedAspect: srcW / Math.max(1, srcH),
    };
  }

  const { outW, outH, estimatedAspect } = resolveWarpOutputSize(srcW, srcH, corners, {
    aspectPreset,
    detectionMode,
    maxDimension,
  });

  const srcPts: [number, number][] = corners.map((p) => [
    clamp(p.x * (srcW - 1), 0, srcW - 1),
    clamp(p.y * (srcH - 1), 0, srcH - 1),
  ]);
  const dstPts: [number, number][] = [
    [0, 0],
    [outW - 1, 0],
    [outW - 1, outH - 1],
    [0, outH - 1],
  ];

  const H = computeNormalizedHomography(dstPts, srcPts);
  const dstData = new Uint8ClampedArray(outW * outH * 4);
  const useBicubic = options.useBicubic ?? maxDimension > 300;
  const wx = new Float32Array(4);
  const wy = new Float32Array(4);

  const h0 = H[0],
    h1 = H[1],
    h2 = H[2];
  const h3 = H[3],
    h4 = H[4],
    h5 = H[5];
  const h6 = H[6],
    h7 = H[7],
    h8 = H[8];

  for (let y = 0; y < outH; y++) {
    const rowNumX = h1 * y + h2;
    const rowNumY = h4 * y + h5;
    const rowDen = h7 * y + h8;
    const dstRow = y * outW;

    for (let x = 0; x < outW; x++) {
      const denom = h6 * x + rowDen;
      const dstIdx = (dstRow + x) * 4;
      if (Math.abs(denom) < 1e-6 || !Number.isFinite(denom)) {
        dstData[dstIdx] = 255;
        dstData[dstIdx + 1] = 255;
        dstData[dstIdx + 2] = 255;
        dstData[dstIdx + 3] = 255;
        continue;
      }

      const sx = (h0 * x + rowNumX) / denom;
      const sy = (h3 * x + rowNumY) / denom;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);

      if (useBicubic && x0 >= 1 && x0 < srcW - 2 && y0 >= 1 && y0 < srcH - 2) {
        const fx = sx - x0;
        const fy = sy - y0;
        wx[0] = catmullRomWeight(fx + 1);
        wx[1] = catmullRomWeight(fx);
        wx[2] = catmullRomWeight(1 - fx);
        wx[3] = catmullRomWeight(2 - fx);
        wy[0] = catmullRomWeight(fy + 1);
        wy[1] = catmullRomWeight(fy);
        wy[2] = catmullRomWeight(1 - fy);
        wy[3] = catmullRomWeight(2 - fy);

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
      } else {
        // Clamped bilinear along boundary preserves edge text/lines with zero white border cutoff
        const cx = clamp(sx, 0, srcW - 1.001);
        const cy = clamp(sy, 0, srcH - 1.001);
        const bx = Math.floor(cx);
        const by = Math.floor(cy);
        const fx = cx - bx;
        const fy = cy - by;
        const i00 = (by * srcW + bx) * 4;
        const i10 = i00 + 4;
        const i01 = i00 + srcW * 4;
        const i11 = i01 + 4;

        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;

        dstData[dstIdx] = clampByte(
          srcData[i00] * w00 + srcData[i10] * w10 + srcData[i01] * w01 + srcData[i11] * w11
        );
        dstData[dstIdx + 1] = clampByte(
          srcData[i00 + 1] * w00 +
            srcData[i10 + 1] * w10 +
            srcData[i01 + 1] * w01 +
            srcData[i11 + 1] * w11
        );
        dstData[dstIdx + 2] = clampByte(
          srcData[i00 + 2] * w00 +
            srcData[i10 + 2] * w10 +
            srcData[i01 + 2] * w01 +
            srcData[i11 + 2] * w11
        );
        dstData[dstIdx + 3] = 255;
      }
    }
  }

  return { data: dstData, width: outW, height: outH, homography: H, estimatedAspect };
}

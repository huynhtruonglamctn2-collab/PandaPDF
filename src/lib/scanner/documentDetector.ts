import { CornerPoint } from '../../types';
import {
  CandidateQuad,
  CandidateScoreBreakdown,
  DEFAULT_SCANNER_FLAGS,
  FrameQualityMetrics,
  Quad,
  ScanDetectionMode,
  ScannerDetectionOptions,
  ScannerDetectionResult,
  ScannerPipelineFlags,
} from './types';
import {
  approxPolyDPClosed,
  clamp,
  computeQuadIoU,
  convexHull2D,
  fitQuadToConvexPolygon,
  hasValidQuadAngles,
  isConvexQuad,
  orderCornersTLTRBRBL,
  pointInQuadMargin,
  quadArea,
  quadCornerError,
  smoothstep,
} from './geometry';
import {
  ImageFeatureMaps,
  estimateLocalTextOrientation,
  evaluateInternalCreaseCrossing,
  evaluateQuadTextStructure,
  extractImageFeatures,
  sampleBilinearF32,
} from './features';
import {
  bestCurvedSideSupport,
  isPrintedPhotoOnWrittenPaper,
  recoverColoredHeader,
  trimBackgroundRim,
} from './edgeRefinements';

export const DEFAULT_FALLBACK_QUAD: Quad = [
  { x: 0.05, y: 0.05 },
  { x: 0.95, y: 0.05 },
  { x: 0.95, y: 0.95 },
  { x: 0.05, y: 0.95 },
];

interface RawCandidate {
  corners: Quad;
  source: CandidateScoreBreakdown['source'];
}

/**
 * Extracts 4-vertex quads from a binary foreground mask via 8-connected component tracing,
 * Andrew's Convex Hull, and multi-epsilon Douglas-Peucker polygon approximation.
 * Intentionally collects MULTIPLE valid components (never assumes the largest contour is the document).
 */
function extractQuadsFromBinaryMask(
  mask: Uint8Array,
  w: number,
  h: number,
  minAreaFrac = 0.06,
  maxAreaFrac = 0.92
): Quad[] {
  const n = w * h;
  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  const minPixels = Math.max(120, Math.floor(n * minAreaFrac));
  const maxPixels = Math.floor(n * maxAreaFrac);

  const quads: Quad[] = [];
  const components: Array<{ boundary: Array<{ x: number; y: number }>; size: number }> = [];

  for (let y = 1; y < h - 1; y += 2) {
    const row = y * w;
    for (let x = 1; x < w - 1; x += 2) {
      const start = row + x;
      if (!mask[start] || visited[start]) continue;

      let head = 0;
      let tail = 0;
      visited[start] = 1;
      queue[tail++] = start;

      const boundary: Array<{ x: number; y: number }> = [];
      let borderTouches = 0;

      while (head < tail) {
        const cur = queue[head++];
        const cx = cur % w;
        const cy = (cur / w) | 0;

        const onImageEdge = cx <= 1 || cx >= w - 2 || cy <= 1 || cy >= h - 2;
        if (onImageEdge) borderTouches++;

        const isBoundary =
          onImageEdge ||
          !mask[cur - 1] ||
          !mask[cur + 1] ||
          !mask[cur - w] ||
          !mask[cur + w];
        if (isBoundary) {
          boundary.push({ x: cx, y: cy });
        }

        if (cx > 0 && mask[cur - 1] && !visited[cur - 1]) {
          visited[cur - 1] = 1;
          queue[tail++] = cur - 1;
        }
        if (cx < w - 1 && mask[cur + 1] && !visited[cur + 1]) {
          visited[cur + 1] = 1;
          queue[tail++] = cur + 1;
        }
        if (cy > 0 && mask[cur - w] && !visited[cur - w]) {
          visited[cur - w] = 1;
          queue[tail++] = cur - w;
        }
        if (cy < h - 1 && mask[cur + w] && !visited[cur + w]) {
          visited[cur + w] = 1;
          queue[tail++] = cur + w;
        }
      }

      // Skip tiny noise blobs, full-frame backgrounds, or background touching >60% of frame perimeter
      if (tail >= minPixels && tail <= maxPixels && boundary.length >= 24) {
        if (borderTouches < (w + h) * 1.15) {
          components.push({ boundary, size: tail });
        }
      }
    }
  }

  // Evaluate up to 6 largest distinct non-background components (NOT just #1!)
  components.sort((a, b) => b.size - a.size);
  const topComps = components.slice(0, 6);

  for (const comp of topComps) {
    const hull = convexHull2D(comp.boundary);
    if (hull.length < 4) continue;

    let perim = 0;
    for (let i = 0; i < hull.length; i++) {
      const a = hull[i];
      const b = hull[(i + 1) % hull.length];
      perim += Math.hypot(b.x - a.x, b.y - a.y);
    }
    if (perim < Math.min(w, h) * 0.45) continue;

    // Try progressive Douglas-Peucker tolerances to recover crisp 4-vertex quad
    let fitted: Quad | null = null;
    for (const epsRatio of [0.022, 0.032, 0.045, 0.06]) {
      const approx = approxPolyDPClosed(hull, perim * epsRatio);
      if (approx.length === 4) {
        const q = orderCornersTLTRBRBL(
          approx.map((p) => ({
            x: clamp(p.x / w, 0.003, 0.997),
            y: clamp(p.y / h, 0.003, 0.997),
          }))
        );
        if (isConvexQuad(q) && hasValidQuadAngles(q, 0.75, 0.11)) {
          fitted = q;
          break;
        }
      } else if (approx.length >= 5 && approx.length <= 10 && !fitted) {
        const polyQuad = fitQuadToConvexPolygon(approx, w, h);
        if (polyQuad && hasValidQuadAngles(polyQuad, 0.75, 0.11)) {
          fitted = polyQuad;
        }
      }
    }

    if (fitted) {
      const ar = quadArea(fitted);
      if (ar >= 0.065 && ar <= 0.93) {
        quads.push(fitted);
      }
    }
  }

  return quads;
}

/**
 * Computes Otsu optimal threshold on a grayscale buffer.
 */
function computeOtsuThreshold(gray: Uint8Array): number {
  const hist = new Int32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const total = gray.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let bestT = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) * (mB - mF);
    if (v > maxVar) {
      maxVar = v;
      bestT = t;
    }
  }
  return bestT;
}

/**
 * Candidate Generator A: Multi-Mask Contour + Douglas-Peucker Detector.
 * Discovers documents & projector screens anywhere in the frame (off-center, tilted,
 * dark-room luminous screens, or multi-object cluttered scenes).
 */
function generateContourCandidates(
  feat: ImageFeatureMaps,
  mode: ScanDetectionMode,
  rgba?: Uint8ClampedArray
): RawCandidate[] {
  const { w, h, bgL, bgC, cannyEdges, luma } = feat;
  const n = w * h;
  const out: RawCandidate[] = [];

  const otsuBg = computeOtsuThreshold(bgL);
  // Compute upper brightness quantiles of bgL for adaptive bright-sheet / luminous-screen masks
  const hist = new Int32Array(256);
  for (let i = 0; i < n; i++) hist[bgL[i]]++;
  const quantile = (q: number): number => {
    const target = Math.floor(n * q);
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 255;
  };
  const p55 = quantile(0.55);
  const p70 = quantile(0.7);
  const p30 = quantile(0.3);

  // Mask 1: Otsu bright-foreground mask (paper on dark/medium desk, or bright screen in meeting room)
  const mask1 = new Uint8Array(n);
  const thr1 = Math.max(45, otsuBg);
  for (let i = 0; i < n; i++) {
    if (bgL[i] >= thr1) mask1[i] = 1;
  }
  for (const q of extractQuadsFromBinaryMask(mask1, w, h, 0.06, 0.92)) {
    out.push({ corners: q, source: 'contour' });
  }

  // Mask 2: Mode-adaptive high-percentile bright mask (handles shadows, low-light, or bright rooms)
  const mask2 = new Uint8Array(n);
  const thr2 =
    mode === 'screen'
      ? Math.max(otsuBg + 8, p70)
      : Math.max(55, Math.min(220, Math.round(p55 * 0.5 + otsuBg * 0.5 + 10)));
  for (let i = 0; i < n; i++) {
    if (bgL[i] >= thr2) mask2[i] = 1;
  }
  for (const q of extractQuadsFromBinaryMask(mask2, w, h, 0.06, 0.92)) {
    out.push({ corners: q, source: 'contour' });
  }

  // Mask 3: Canny-barrier interior regions (dilate Canny edges by 1px and invert -> finds dark slides,
  // low-contrast documents, and neutral-on-neutral sheets enclosed by clean edge loops!)
  const mask3 = new Uint8Array(n);
  mask3.fill(1);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const i = row + x;
      if (cannyEdges[i]) {
        mask3[i] = 0;
        mask3[i - 1] = 0;
        mask3[i + 1] = 0;
        mask3[i - w] = 0;
        mask3[i + w] = 0;
      }
    }
  }
  // Clear outer 1px border so background stays separated
  for (let x = 0; x < w; x++) {
    mask3[x] = 0;
    mask3[(h - 1) * w + x] = 0;
  }
  for (let y = 0; y < h; y++) {
    mask3[y * w] = 0;
    mask3[y * w + w - 1] = 0;
  }
  for (const q of extractQuadsFromBinaryMask(mask3, w, h, 0.07, 0.9)) {
    out.push({ corners: q, source: 'contour' });
  }

  // Mask 4: Neutral paper chromaticity + mid-luma OR Dark-slide luminous contrast mask
  const mask4 = new Uint8Array(n);
  if (mode === 'screen') {
    // Detect dark-bezel / dark-theme monitor or screen standing out from wall
    const thrDark = Math.max(20, Math.min(130, p30 + 12));
    for (let i = 0; i < n; i++) {
      if (luma[i] <= thrDark) mask4[i] = 1;
    }
  } else {
    // Neutral-chroma brighter-than-surround mask (separates white paper from warm wooden/colored desks even under shadow!)
    for (let i = 0; i < n; i++) {
      const chromaNeutral = Math.abs(bgC[i] - 128) <= 14;
      if (chromaNeutral && bgL[i] >= Math.max(48, p30 + 18)) mask4[i] = 1;
    }
  }
  for (const q of extractQuadsFromBinaryMask(mask4, w, h, 0.07, 0.9)) {
    out.push({ corners: q, source: 'contour' });
  }

  // Mask 5 (Document Mode — Overlapping White-Paper Stack Slicer):
  // Slices merged bright paper piles along thin paper-on-paper contact-shadow creases (`creaseMap`),
  // breaking stacked A4 sheets apart so the TOP sheet emerges as its own crisp 4-corner contour!
  if (mode === 'document') {
    const { creaseMap } = feat;
    const mask5 = new Uint8Array(n);
    const thrStack = Math.max(50, Math.min(thr1, p55));
    for (let i = 0; i < n; i++) {
      if (bgL[i] >= thrStack) mask5[i] = 1;
    }
    // Cut through every directional paper-on-paper crease (dilated 1px) so overlapping white sheets separate cleanly
    for (let y = 1; y < h - 1; y++) {
      const row = y * w;
      for (let x = 1; x < w - 1; x++) {
        const i = row + x;
        if (creaseMap[i] >= 44) {
          mask5[i] = 0;
          mask5[i - 1] = 0;
          mask5[i + 1] = 0;
          mask5[i - w] = 0;
          mask5[i + w] = 0;
        }
      }
    }
    for (const q of extractQuadsFromBinaryMask(mask5, w, h, 0.06, 0.9)) {
      out.push({ corners: q, source: 'contour' });
    }
  }

  // Mask 6 (Package A — HSV Saturation Separation):
  // White/neutral paper sitting on a pale tinted desk (cream, light wood, pastel mat) has almost
  // the same luminance as the desk, but much lower HSV saturation. Otsu-thresholding saturation
  // isolates the neutral sheet cleanly!
  if (mode === 'document' && rgba && rgba.length >= n * 4) {
    const sat = new Uint8Array(n);
    let satMax = 0;
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = rgba[p];
      const g = rgba[p + 1];
      const b = rgba[p + 2];
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      const s = mx > 12 ? Math.round(((mx - mn) * 255) / mx) : 0;
      sat[i] = s;
      if (s > satMax) satMax = s;
    }
    if (satMax >= 24) {
      const otsuSat = computeOtsuThreshold(sat);
      if (otsuSat >= 14 && otsuSat <= 165) {
        const mask6 = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          if (sat[i] <= otsuSat && bgL[i] >= Math.max(70, p30)) {
            mask6[i] = 1;
          }
        }
        for (const q of extractQuadsFromBinaryMask(mask6, w, h, 0.06, 0.92)) {
          out.push({ corners: q, source: 'contour' });
        }
      }
    }
  }

  return out;
}

/**
 * Candidate Generator B: Directional Hough Line Transform + Dominant Line-Pair Quad Constructor.
 * Resilient to partial edge occlusion (e.g. a finger/pen hiding 25-35% of one side) and works
 * at arbitrary tilt/rotation angles without requiring a closed contour!
 */
function generateHoughLineCandidates(
  feat: ImageFeatureMaps,
  mode: ScanDetectionMode
): RawCandidate[] {
  const { w, h, cannyEdges, gradX, gradY, gradMag, bgL, creaseMap, lumaGradX, lumaGradY } = feat;
  const diag = Math.ceil(Math.hypot(w, h));
  const rhoOffset = diag;
  const rhoBins = diag * 2 + 1;
  const angleSteps = 90; // 2° resolution across [0, π)
  const dTheta = Math.PI / angleSteps;

  const cosTbl = new Float32Array(angleSteps);
  const sinTbl = new Float32Array(angleSteps);
  for (let a = 0; a < angleSteps; a++) {
    const th = a * dTheta;
    cosTbl[a] = Math.cos(th);
    sinTbl[a] = Math.sin(th);
  }

  // Oriented gradient-guided Hough voting (2px stride at >=180px is ~3.5x faster on mobile CPUs with identical line accuracy)
  const acc = new Float32Array(angleSteps * rhoBins);
  const voteStride = w >= 180 ? 2 : 1;
  for (let y = 2; y < h - 2; y += voteStride) {
    const row = y * w;
    for (let x = 2; x < w - 2; x += voteStride) {
      const i = row + x;
      let gx: number;
      let gy: number;
      let mag: number;
      if (mode === 'document') {
        const bgGx =
          (bgL[i - w + 1] + 2 * bgL[i + 1] + bgL[i + w + 1] - (bgL[i - w - 1] + 2 * bgL[i - 1] + bgL[i + w - 1])) *
          0.25;
        const bgGy =
          (bgL[i + w - 1] + 2 * bgL[i + w] + bgL[i + w + 1] - (bgL[i - w - 1] + 2 * bgL[i - w] + bgL[i - w + 1])) *
          0.25;
        const bgMag = Math.hypot(bgGx, bgGy);
        const cr = creaseMap[i];
        if (bgMag >= 6.5) {
          gx = bgGx;
          gy = bgGy;
          mag = bgMag;
        } else if (cr >= 42) {
          // Thin white-on-white paper contact-shadow crease also votes in Hough!
          gx = lumaGradX[i];
          gy = lumaGradY[i];
          mag = Math.max(8, (cr / 255) * 24);
          if (Math.hypot(gx, gy) < 1.5) continue;
        } else {
          continue;
        }
      } else {
        if (!cannyEdges[i]) continue;
        gx = gradX[i];
        gy = gradY[i];
        mag = gradMag[i];
        if (mag < 4) continue;
      }
      let ang = Math.atan2(gy, gx);
      if (ang < 0) ang += Math.PI;
      if (ang >= Math.PI) ang -= Math.PI;
      const centerBin = Math.floor(ang / dTheta) % angleSteps;
      const weight = Math.min(3.5, mag / 12) * voteStride;

      for (let da = -2; da <= 2; da++) {
        const ab = (centerBin + da + angleSteps) % angleSteps;
        const rho = Math.round(x * cosTbl[ab] + y * sinTbl[ab]) + rhoOffset;
        if (rho >= 0 && rho < rhoBins) {
          const wAng = da === 0 ? 1.0 : Math.abs(da) === 1 ? 0.72 : 0.4;
          acc[ab * rhoBins + rho] += weight * wAng;
        }
      }
    }
  }

  // Extract top non-max-suppressed lines
  interface HoughLine {
    theta: number;
    nx: number;
    ny: number;
    rho: number;
    votes: number;
  }
  const rawPeaks: HoughLine[] = [];
  const minVotes = Math.max(14, Math.min(w, h) * 0.16);

  for (let a = 0; a < angleSteps; a++) {
    const base = a * rhoBins;
    for (let r = 3; r < rhoBins - 3; r++) {
      const v = acc[base + r];
      if (v < minVotes) continue;
      let isMax = true;
      for (let da = -1; da <= 1 && isMax; da++) {
        const ab = (a + da + angleSteps) % angleSteps;
        const rb = ab * rhoBins;
        for (let dr = -2; dr <= 2; dr++) {
          if (da === 0 && dr === 0) continue;
          if (acc[rb + r + dr] > v) {
            isMax = false;
            break;
          }
        }
      }
      if (isMax) {
        rawPeaks.push({
          theta: a * dTheta,
          nx: cosTbl[a],
          ny: sinTbl[a],
          rho: r - rhoOffset,
          votes: v,
        });
      }
    }
  }

  rawPeaks.sort((a, b) => b.votes - a.votes);
  const lines: HoughLine[] = [];
  const minRhoSep = Math.max(8, Math.min(w, h) * 0.08);
  for (const pk of rawPeaks) {
    const dup = lines.some((l) => {
      const dot = Math.abs(l.nx * pk.nx + l.ny * pk.ny);
      if (dot < 0.94) return false;
      const sameSign = l.nx * pk.nx + l.ny * pk.ny >= 0;
      const dr = Math.abs(l.rho - (sameSign ? pk.rho : -pk.rho));
      return dr < minRhoSep;
    });
    if (!dup) {
      lines.push(pk);
      if (lines.length >= 16) break;
    }
  }

  if (lines.length < 4) return [];

  // Try up to 2 distinct dominant orientation clusters (handles messy overlapping sheets at different angles!)
  const seedThetas: number[] = [lines[0].theta];
  for (const l of lines) {
    let diff = Math.abs(l.theta - seedThetas[0]);
    if (diff > Math.PI * 0.5) diff = Math.PI - diff;
    const distFromOrtho = Math.min(diff, Math.abs(diff - Math.PI * 0.5));
    if (distFromOrtho > 0.24) {
      seedThetas.push(l.theta);
      break;
    }
  }

  const intersect = (l1: HoughLine, l2: HoughLine): { x: number; y: number } | null => {
    const det = l1.nx * l2.ny - l1.ny * l2.nx;
    if (Math.abs(det) < 0.35) return null;
    return {
      x: (l1.rho * l2.ny - l2.rho * l1.ny) / det,
      y: (l1.nx * l2.rho - l2.nx * l1.rho) / det,
    };
  };

  const margin = Math.max(w, h) * 0.06;
  const out: RawCandidate[] = [];

  for (const baseTheta of seedThetas) {
    const famA: HoughLine[] = [];
    const famB: HoughLine[] = [];
    for (const l of lines) {
      let diff = Math.abs(l.theta - baseTheta);
      if (diff > Math.PI * 0.5) diff = Math.PI - diff;
      if (diff <= 0.44) {
        famA.push(l);
      } else if (Math.abs(diff - Math.PI * 0.5) <= 0.44) {
        famB.push(l);
      }
    }
    const topA = famA.slice(0, 4);
    const topB = famB.slice(0, 4);
    if (topA.length < 2 || topB.length < 2) continue;

    for (let i = 0; i < topA.length; i++) {
      for (let j = i + 1; j < topA.length; j++) {
        const a1 = topA[i];
        const a2 = topA[j];
        for (let k = 0; k < topB.length; k++) {
          for (let m = k + 1; m < topB.length; m++) {
            const b1 = topB[k];
            const b2 = topB[m];
            const p1 = intersect(a1, b1);
            const p2 = intersect(a1, b2);
            const p3 = intersect(a2, b2);
            const p4 = intersect(a2, b1);
            if (!p1 || !p2 || !p3 || !p4) continue;
            if (
              p1.x < -margin ||
              p1.x > w + margin ||
              p1.y < -margin ||
              p1.y > h + margin ||
              p2.x < -margin ||
              p2.x > w + margin ||
              p2.y < -margin ||
              p2.y > h + margin ||
              p3.x < -margin ||
              p3.x > w + margin ||
              p3.y < -margin ||
              p3.y > h + margin ||
              p4.x < -margin ||
              p4.x > w + margin ||
              p4.y < -margin ||
              p4.y > h + margin
            ) {
              continue;
            }
            const q = orderCornersTLTRBRBL([
              { x: clamp(p1.x / w, 0.003, 0.997), y: clamp(p1.y / h, 0.003, 0.997) },
              { x: clamp(p2.x / w, 0.003, 0.997), y: clamp(p2.y / h, 0.003, 0.997) },
              { x: clamp(p3.x / w, 0.003, 0.997), y: clamp(p3.y / h, 0.003, 0.997) },
              { x: clamp(p4.x / w, 0.003, 0.997), y: clamp(p4.y / h, 0.003, 0.997) },
            ]);
            if (!isConvexQuad(q) || !hasValidQuadAngles(q, 0.72, 0.14)) continue;
            const ar = quadArea(q);
            if (ar < 0.08 || ar > 0.92) continue;
            out.push({ corners: q, source: 'line-hough' });
          }
        }
      }
    }
  }

  return out;
}

/**
 * Candidate Generator C: Upgraded Center-Outward Anchor-Edge & Paper-on-Paper Crease Detector.
 * Specializes in white-paper-on-white-paper piles, glossy plastic sleeves, and receipts where
 * simple global thresholds merge the top sheet with underlying papers!
 */
function generateAnchorEdgeCandidates(
  feat: ImageFeatureMaps,
  seed: CornerPoint,
  plasticSleeve: boolean
): RawCandidate[] {
  const { w, h, bgL, bgC, smL, lumaGradX: gradX, lumaGradY: gradY } = feat;
  const seedX = clamp(Math.round(seed.x * w), 5, w - 6);
  const seedY = clamp(Math.round(seed.y * h), 5, h - 6);

  // Sample target surface tone at seed
  let baseLSum = 0;
  let baseCSum = 0;
  let baseCnt = 0;
  const patchR = Math.max(4, Math.round(Math.min(w, h) * 0.05));
  for (let y = Math.max(2, seedY - patchR); y <= Math.min(h - 3, seedY + patchR); y += 2) {
    const row = y * w;
    for (let x = Math.max(2, seedX - patchR); x <= Math.min(w - 3, seedX + patchR); x += 2) {
      baseLSum += bgL[row + x];
      baseCSum += bgC[row + x];
      baseCnt++;
    }
  }
  const baseL = baseCnt > 0 ? baseLSum / baseCnt : 200;
  const baseC = baseCnt > 0 ? baseCSum / baseCnt : 128;

  interface SideLine {
    nx: number;
    ny: number;
    rho: number;
    d: number;
    score: number;
    surfaceStep: number;
    creaseSupport: number;
    tilt: number;
  }

  const STEPS = 25;
  const evalSideLine = (
    d: number,
    ax: number,
    ay: number,
    tiltRad: number,
    spanNeg: number,
    spanPos: number
  ): SideLine => {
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
    let inHits = 0;
    let sumSc = 0;
    let bgStepSum = 0;
    let creaseHits = 0;
    const invS = 1 / (STEPS - 1);

    for (let k = 0; k < STEPS; k++) {
      const u = spanNeg + (spanPos - spanNeg) * (k * invS);
      const px = Math.round(bx + tx * u);
      const py = Math.round(by + ty * u);
      if (px < 4 || px >= w - 4 || py < 4 || py >= h - 4) continue;
      valid++;

      const inX = clamp(Math.round(px - nx * 3), 0, w - 1);
      const inY = clamp(Math.round(py - ny * 3), 0, h - 1);
      const outX = clamp(Math.round(px + nx * 3), 0, w - 1);
      const outY = clamp(Math.round(py + ny * 3), 0, h - 1);
      const iCur = py * w + px;
      const iIn = inY * w + inX;
      const iOut = outY * w + outX;

      const dL = bgL[iIn] - baseL;
      const toneErr = (dL < 0 ? -dL * 0.5 : dL) + Math.abs(bgC[iIn] - baseC) * 1.4;
      const inW = toneErr <= 44 ? 1 : toneErr >= 74 ? 0 : (74 - toneErr) / 30;
      if (inW >= 0.45) inHits++;

      const absBg = Math.abs(bgL[iIn] - bgL[iOut]);
      const cStep = Math.abs(bgC[iIn] - bgC[iOut]);
      const smIn = smL[iIn];
      const smOut = smL[iOut];
      const smMid = smL[iCur];
      const valley = Math.min(smIn, smOut) - smMid;
      const nG = Math.abs(gradX[iCur] * nx + gradY[iCur] * ny);
      const tG = Math.abs(gradX[iCur] * tx + gradY[iCur] * ty);
      const straight = nG > 1.5 ? Math.max(0, 1 - (tG / (nG + 1.5)) * 1.1) : 0;

      const isGlare =
        plasticSleeve &&
        ((bgL[iIn] >= 240 && bgL[iOut] >= baseL - 28) || (bgL[iOut] >= 240 && bgL[iIn] >= baseL - 28)) &&
        cStep < 9 &&
        valley < 2.2;

      let sc = 0;
      if (!isGlare) {
        if (absBg >= 3.0) sc = Math.min(1, (absBg - 1.5) / 14);
        if (cStep >= 3.5) sc = Math.max(sc, Math.min(0.9, (cStep - 2.0) / 10));
        if (valley >= 2.0 && valley <= 44 && straight >= 0.4 && smMid >= bgL[iIn] * 0.46) {
          const vs = Math.min(0.96, (valley - 1.2) / 7.5) * (0.5 + 0.5 * straight);
          if (vs >= 0.22) creaseHits++;
          sc = Math.max(sc, vs);
        }
      }
      sumSc += sc * inW;
      bgStepSum += absBg * inW;
    }

    if (valid < 10 || inHits / valid < 0.48) {
      return { nx, ny, rho, d, score: 0, surfaceStep: 0, creaseSupport: 0, tilt: tiltRad };
    }
    const meanSc = sumSc / valid;
    const surfaceStep = bgStepSum / valid;
    const creaseSupport = creaseHits / valid >= 0.42 ? Math.min(1, (creaseHits / valid) * 1.15) : 0;
    return {
      nx,
      ny,
      rho,
      d,
      score: meanSc * (0.65 + 0.35 * (inHits / valid)),
      surfaceStep,
      creaseSupport,
      tilt: tiltRad,
    };
  };

  const maxAxisDist = (ax: number, ay: number): number => {
    let md = Math.hypot(w, h);
    if (ax > 1e-4) md = Math.min(md, (w - 5 - seedX) / ax);
    else if (ax < -1e-4) md = Math.min(md, (seedX - 4) / -ax);
    if (ay > 1e-4) md = Math.min(md, (h - 5 - seedY) / ay);
    else if (ay < -1e-4) md = Math.min(md, (seedY - 4) / -ay);
    return Math.max(12, Math.floor(md));
  };

  const scanDir = (ax: number, ay: number, spanNeg: number, spanPos: number): SideLine[] => {
    const dMin = Math.max(10, Math.round(Math.min(w, h) * 0.1));
    const dMax = maxAxisDist(ax, ay);
    const tilts = [-0.2, -0.1, 0, 0.1, 0.2];
    const prof: SideLine[] = [];
    for (let d = dMin; d <= dMax; d += 2) {
      let best: SideLine = {
        nx: ax,
        ny: ay,
        rho: 0,
        d,
        score: 0,
        surfaceStep: 0,
        creaseSupport: 0,
        tilt: 0,
      };
      for (let t = 0; t < tilts.length; t++) {
        const ev = evalSideLine(d, ax, ay, tilts[t], spanNeg, spanPos);
        if (ev.score > best.score) best = ev;
      }
      prof.push(best);
    }
    const peaks: SideLine[] = [];
    for (let k = 1; k < prof.length - 1; k++) {
      if (prof[k].score >= 0.2 && prof[k].score >= prof[k - 1].score && prof[k].score >= prof[k + 1].score) {
        peaks.push(prof[k]);
      }
    }
    if (prof.length >= 2 && prof[prof.length - 1].score >= 0.28) peaks.push(prof[prof.length - 1]);
    peaks.sort((a, b) => b.score - a.score);
    const kept: SideLine[] = [];
    for (const pk of peaks) {
      if (kept.every((c) => Math.abs(c.d - pk.d) >= 5)) {
        kept.push(pk);
        if (kept.length >= 3) break;
      }
    }
    return kept;
  };

  const spanX = w * 0.28;
  const spanY = h * 0.28;
  const topC = scanDir(0, -1, -spanX, spanX);
  const botC = scanDir(0, 1, -spanX, spanX);
  const leftC = scanDir(-1, 0, -spanY, spanY);
  const rightC = scanDir(1, 0, -spanY, spanY);

  const intersect = (l1: SideLine, l2: SideLine): { x: number; y: number } | null => {
    const det = l1.nx * l2.ny - l1.ny * l2.nx;
    if (Math.abs(det) < 0.32) return null;
    return {
      x: (l1.rho * l2.ny - l2.rho * l1.ny) / det,
      y: (l1.nx * l2.rho - l2.nx * l1.rho) / det,
    };
  };

  const margin = Math.max(w, h) * 0.06;
  const out: RawCandidate[] = [];
  for (const lt of topC) {
    for (const lb of botC) {
      for (const ll of leftC) {
        for (const lr of rightC) {
          const p1 = intersect(lt, ll);
          const p2 = intersect(lt, lr);
          const p3 = intersect(lb, lr);
          const p4 = intersect(lb, ll);
          if (!p1 || !p2 || !p3 || !p4) continue;
          if (
            p1.x < -margin ||
            p1.x > w + margin ||
            p1.y < -margin ||
            p1.y > h + margin ||
            p2.x < -margin ||
            p2.x > w + margin ||
            p2.y < -margin ||
            p2.y > h + margin ||
            p3.x < -margin ||
            p3.x > w + margin ||
            p3.y < -margin ||
            p3.y > h + margin ||
            p4.x < -margin ||
            p4.x > w + margin ||
            p4.y < -margin ||
            p4.y > h + margin
          ) {
            continue;
          }
          const q = orderCornersTLTRBRBL([
            { x: clamp(p1.x / w, 0.003, 0.997), y: clamp(p1.y / h, 0.003, 0.997) },
            { x: clamp(p2.x / w, 0.003, 0.997), y: clamp(p2.y / h, 0.003, 0.997) },
            { x: clamp(p3.x / w, 0.003, 0.997), y: clamp(p3.y / h, 0.003, 0.997) },
            { x: clamp(p4.x / w, 0.003, 0.997), y: clamp(p4.y / h, 0.003, 0.997) },
          ]);
          if (!isConvexQuad(q) || !hasValidQuadAngles(q, 0.72, 0.14)) continue;
          const ar = quadArea(q);
          if (ar < 0.08 || ar > 0.93) continue;
          out.push({ corners: q, source: 'anchor-edge' });
        }
      }
    }
  }
  return out;
}

/**
 * Unified Multi-Feature Candidate Scorer (Document Mode vs Screen Mode).
 * Evaluates EVERY candidate across edge continuity (occlusion-trimmed!), Harris corner peaks,
 * text/table/slide structure energy, mode-specific interior coherence, geometric plausibility,
 * and temporal lock continuity — ensuring we NEVER blindly pick the largest rectangle!
 */
function scoreCandidateQuad(
  feat: ImageFeatureMaps,
  raw: RawCandidate,
  mode: ScanDetectionMode,
  flags: ScannerPipelineFlags,
  plasticSleeve: boolean,
  seed: CornerPoint,
  seedExplicit: boolean,
  textOrient: { angleMod90: number; confidence: number },
  prevCorners?: Quad,
  trackingLocked = false
): {
  breakdown: CandidateScoreBreakdown;
  meanInteriorLuma: number;
  occlusionRatio: number;
  internalCrossing: number;
} {
  const { w, h, gradX, gradY, bgL, bgC, smL, cornerResponse, cannyEdges, creaseMap, luma } = feat;
  const q = raw.corners;
  const qCx = (q[0].x + q[1].x + q[2].x + q[3].x) * 0.25 * w;
  const qCy = (q[0].y + q[1].y + q[2].y + q[3].y) * 0.25 * h;

  // 1) Robust 6x6 Interior & Outside Ring Sampling (median-anchored so center ink/charts never poison reference!)
  const inLumas: number[] = [];
  const inBgLumas: number[] = [];
  const inBgChromas: number[] = [];
  const G = 6;
  for (let gy = 0; gy < G; gy++) {
    const v = 0.1 + (gy / (G - 1)) * 0.8;
    for (let gx = 0; gx < G; gx++) {
      const u = 0.1 + (gx / (G - 1)) * 0.8;
      const ix = clamp(
        Math.round(
          ((1 - u) * (1 - v) * q[0].x +
            u * (1 - v) * q[1].x +
            u * v * q[2].x +
            (1 - u) * v * q[3].x) *
            w
        ),
        0,
        w - 1
      );
      const iy = clamp(
        Math.round(
          ((1 - u) * (1 - v) * q[0].y +
            u * (1 - v) * q[1].y +
            u * v * q[2].y +
            (1 - u) * v * q[3].y) *
            h
        ),
        0,
        h - 1
      );
      const idx = iy * w + ix;
      inLumas.push(luma[idx]);
      inBgLumas.push(bgL[idx]);
      inBgChromas.push(bgC[idx]);
    }
  }
  const sortedBgL = [...inBgLumas].sort((a, b) => a - b);
  const sortedBgC = [...inBgChromas].sort((a, b) => a - b);
  const refBgL = sortedBgL[Math.floor(sortedBgL.length * 0.72)] || 180;
  const refBgC = sortedBgC[Math.floor(sortedBgC.length * 0.5)] || 128;
  const meanInteriorLuma = inLumas.reduce((s, v) => s + v, 0) / Math.max(1, inLumas.length);

  // Measure interior coherence & shadow-tolerant purity
  let pureSum = 0;
  let foreignCnt = 0;
  for (let i = 0; i < inBgLumas.length; i++) {
    const dL = inBgLumas[i] - refBgL;
    const lErr = dL < 0 ? -dL * 0.48 : dL;
    const cErr = Math.abs(inBgChromas[i] - refBgC) * 1.35;
    const err = lErr + cErr;
    pureSum += clamp(1 - err / 56, 0, 1);
    if (err > 64) foreignCnt++;
  }
  const purity = pureSum / Math.max(1, inBgLumas.length);
  const foreignFrac = foreignCnt / Math.max(1, inBgLumas.length);

  // 2) Occlusion-Resilient Perimeter Edge Support (trimmed upper 75% per side!)
  const sideScores: number[] = [];
  const sideSteps: number[] = [];
  const sideCreases: number[] = [];
  let occludedSamples = 0;
  let totalEdgeSamples = 0;
  let frameClippedCorners = 0;
  let outLumaSum = 0;
  let outLumaCnt = 0;
  let samePaperOutsideHits = 0;

  for (let i = 0; i < 4; i++) {
    if (q[i].x <= 0.012 || q[i].x >= 0.988 || q[i].y <= 0.012 || q[i].y >= 0.988) {
      frameClippedCorners++;
    }
  }

  for (let s = 0; s < 4; s++) {
    const p0 = q[s];
    const p1 = q[(s + 1) % 4];
    const x0 = p0.x * w;
    const y0 = p0.y * h;
    const x1 = p1.x * w;
    const y1 = p1.y * h;
    const len = Math.max(1, Math.hypot(x1 - x0, y1 - y0));
    let nx = -(y1 - y0) / len;
    let ny = (x1 - x0) / len;
    if (nx * ((x0 + x1) * 0.5 - qCx) + ny * ((y0 + y1) * 0.5 - qCy) < 0) {
      nx = -nx;
      ny = -ny;
    }
    const tx = -ny;
    const ty = nx;

    const SAMPLES = 28;
    const sampleEvs: number[] = [];
    const stepEvs: number[] = [];
    const creaseEvs: number[] = [];
    for (let k = 0; k < SAMPLES; k++) {
      const t = 0.06 + (0.88 * k) / (SAMPLES - 1);
      const px = x0 + (x1 - x0) * t;
      const py = y0 + (y1 - y0) * t;
      totalEdgeSamples++;
      if (px < 3 || px >= w - 3 || py < 3 || py >= h - 3) {
        occludedSamples++;
        sampleEvs.push(0);
        stepEvs.push(0);
        creaseEvs.push(0);
        continue;
      }

      let bestLocal = 0;
      let bestStep = 0;
      let bestCrease = 0;
      for (const off of [-1.5, 0, 1.5]) {
        const sx = px + nx * off;
        const sy = py + ny * off;
        if (sx < 3 || sx >= w - 3 || sy < 3 || sy >= h - 3) continue;
        const gx = sampleBilinearF32(gradX, w, h, sx, sy);
        const gy = sampleBilinearF32(gradY, w, h, sx, sy);
        const gNorm = Math.abs(gx * nx + gy * ny);
        const gTang = Math.abs(gx * tx + gy * ty);
        const aligned = Math.max(0, gNorm - gTang * 0.42);

        const inX = clamp(Math.round(sx - nx * 3), 0, w - 1);
        const inY = clamp(Math.round(sy - ny * 3), 0, h - 1);
        const outX = clamp(Math.round(sx + nx * 3), 0, w - 1);
        const outY = clamp(Math.round(sy + ny * 3), 0, h - 1);
        const iIn = inY * w + inX;
        const iOut = outY * w + outX;

        const bgStep = Math.abs(bgL[iIn] - bgL[iOut]);
        const cStep = Math.abs(bgC[iIn] - bgC[iOut]);
        const midL = sampleBilinearF32(smL, w, h, sx, sy);
        const valley = Math.max(0, Math.min(smL[iIn], smL[iOut]) - midL);
        const rx = Math.round(sx);
        const ry = Math.round(sy);
        const cannyHit = cannyEdges[ry * w + rx] ? 0.24 : 0;
        const mapCrease = creaseMap[ry * w + rx] / 255;

        if (plasticSleeve && bgL[iIn] >= 242 && bgL[iOut] >= refBgL - 26 && cStep < 9 && valley < 2.2) {
          continue;
        }

        const gradScore = clamp((aligned - 2.2) / 14, 0, 1);
        const stepScore = clamp((Math.max(bgStep, cStep * 0.9) - 2.5) / 16, 0, 1);
        const smoothStraight = aligned > 2.0 && gTang < gNorm * 0.65;
        const valleyCrease =
          valley >= 2.0 && smoothStraight && midL >= bgL[iIn] * 0.46
            ? clamp((valley - 1.2) / 8, 0, 0.92)
            : 0;
        const creaseScore = Math.max(valleyCrease, mapCrease * 0.95);
        const loc =
          mode === 'document'
            ? clamp(
                Math.max(stepScore, creaseScore) * 0.78 +
                  gradScore * (stepScore > 0.14 || creaseScore > 0.18 ? 0.22 : 0.06) +
                  cannyHit * (stepScore > 0.12 || creaseScore > 0.18 ? 0.18 : 0.04),
                0,
                1
              )
            : clamp(Math.max(gradScore, stepScore, creaseScore) + cannyHit * 0.22, 0, 1);
        if (loc > bestLocal) {
          bestLocal = loc;
          bestStep = Math.max(bgStep, cStep * 0.9, valley * 1.4, mapCrease * 16);
          bestCrease = creaseScore;
        }
      }

      // Sample outside ring luminance & chromaticity for inside-vs-outside contrast AND sub-crop detection
      const ox = clamp(Math.round(px + nx * 5), 0, w - 1);
      const oy = clamp(Math.round(py + ny * 5), 0, h - 1);
      const oIdx = oy * w + ox;
      outLumaSum += bgL[oIdx];
      outLumaCnt++;
      // Only penalize same-paper-outside when there is NO genuine paper-on-paper crease separating the 2 sheets!
      if (
        mode === 'document' &&
        bestCrease < 0.25 &&
        Math.abs(bgL[oIdx] - refBgL) <= 16 &&
        Math.abs(bgC[oIdx] - refBgC) <= 10
      ) {
        samePaperOutsideHits++;
      }

      if (bestLocal < 0.16) occludedSamples++;
      sampleEvs.push(bestLocal);
      stepEvs.push(bestStep);
      creaseEvs.push(bestCrease);
    }

    sampleEvs.sort((a, b) => b - a);
    stepEvs.sort((a, b) => b - a);
    creaseEvs.sort((a, b) => b - a);
    const keepN = Math.max(6, Math.floor(SAMPLES * 0.75));
    let sSum = 0;
    let stSum = 0;
    let crSum = 0;
    for (let i = 0; i < keepN; i++) {
      sSum += sampleEvs[i];
      stSum += stepEvs[i];
      crSum += creaseEvs[i];
    }
    let sideScore = sSum / keepN;
    // Package A — Curved-Side Support: gently curled sheets or bowed book pages lose straight-line
    // edge hits near the midpoint; recover support along a mild parabolic arch (±1.6%..±3.2%).
    if (mode === 'document' && sideScore < 0.65) {
      const bent = bestCurvedSideSupport(feat, p0, p1);
      const bentScore = clamp(bent.edge - Math.abs(bent.bend) * 1.1, 0, 0.92);
      if (bentScore > sideScore) {
        sideScore = sideScore * 0.35 + bentScore * 0.65;
      }
    }
    sideScores.push(sideScore);
    sideSteps.push(stSum / keepN);
    sideCreases.push(crSum / keepN);
  }

  const avgSideEdge = (sideScores[0] + sideScores[1] + sideScores[2] + sideScores[3]) * 0.25;
  const minSideEdge = Math.min(...sideScores);
  const strongSides = sideScores.filter((v) => v >= 0.34).length;
  const edgeSupport = clamp(avgSideEdge * 0.7 + minSideEdge * 0.3, 0, 1);
  const avgStep = (sideSteps[0] + sideSteps[1] + sideSteps[2] + sideSteps[3]) * 0.25;
  const avgCrease = (sideCreases[0] + sideCreases[1] + sideCreases[2] + sideCreases[3]) * 0.25;
  const samePaperOutsideFrac = samePaperOutsideHits / Math.max(1, outLumaCnt);

  // 3) Harris / Shi-Tomasi Corner Feature Support at all 4 vertices
  let cornerSupport = 0.5;
  if (flags.enableCornerFeatureScoring) {
    let cSum = 0;
    let cHits = 0;
    const rad = Math.max(2, Math.round(Math.min(w, h) * 0.016));
    for (let i = 0; i < 4; i++) {
      const cx = Math.round(q[i].x * w);
      const cy = Math.round(q[i].y * h);
      let peak = 0;
      for (let dy = -rad; dy <= rad; dy++) {
        const yy = cy + dy;
        if (yy < 2 || yy >= h - 2) continue;
        const row = yy * w;
        for (let dx = -rad; dx <= rad; dx++) {
          const xx = cx + dx;
          if (xx < 2 || xx >= w - 2) continue;
          const v = cornerResponse[row + xx];
          if (v > peak) peak = v;
        }
      }
      const normPeak = clamp((peak - 3.5) / 22, 0, 1);
      if (normPeak >= 0.22) cHits++;
      cSum += normPeak;
    }
    const harrisScore = clamp((cSum * 0.25) * 0.75 + (cHits * 0.25) * 0.25, 0, 1);
    // White-on-white top sheets have crisp crease corners even when bgL contrast is subtle
    cornerSupport = mode === 'document' ? Math.max(harrisScore, avgCrease * 0.88) : harrisScore;
  }

  // 4) Text-Region & Document Structure Score (CRITICAL: rejects bare desks, floor tiles, placemats, vases!)
  const textStructureScore = flags.enableTextRegionScoring
    ? evaluateQuadTextStructure(feat, q, mode)
    : 0.5;

  // 5) Mode-Specific Interior Coherence & Luminance Contrast
  const meanOutLuma = outLumaCnt > 0 ? outLumaSum / outLumaCnt : 120;
  const lumContrast = meanInteriorLuma - meanOutLuma;
  let interiorCoherence = 0;
  if (mode === 'screen') {
    const brightScreenBonus = clamp((lumContrast - 8) / 55, 0, 1);
    const highContrastBorder = clamp((avgStep - 8) / 30, 0, 1);
    interiorCoherence = clamp(
      brightScreenBonus * 0.45 + highContrastBorder * 0.35 + purity * 0.2,
      0,
      1
    );
  } else {
    const brighterPaperBonus = Math.max(clamp((refBgL - meanOutLuma + 6) / 48, 0, 1), avgCrease * 0.95);
    const stepBonus = Math.max(clamp((avgStep - 4) / 22, 0, 1), avgCrease * 0.95);
    const paperBrightness = clamp((refBgL - 55) / 110, 0, 1);
    interiorCoherence = clamp(
      purity * 0.46 +
        brighterPaperBonus * 0.22 +
        stepBonus * 0.18 +
        paperBrightness * 0.14 -
        foreignFrac * 0.65 -
        Math.max(0, samePaperOutsideFrac - 0.15) * 0.75,
      0,
      1
    );
  }

  // 6) Geometry & Mode-Specific Aspect Plausibility
  const area = quadArea(q);
  const topW = Math.hypot((q[1].x - q[0].x) * w, (q[1].y - q[0].y) * h);
  const botW = Math.hypot((q[2].x - q[3].x) * w, (q[2].y - q[3].y) * h);
  const leftH = Math.hypot((q[3].x - q[0].x) * w, (q[3].y - q[0].y) * h);
  const rightH = Math.hypot((q[2].x - q[1].x) * w, (q[2].y - q[1].y) * h);
  const estRatio = ((topW + botW) * 0.5) / Math.max(1, (leftH + rightH) * 0.5);

  let aspectPrior = 0.7;
  if (mode === 'screen') {
    aspectPrior = estRatio >= 1.02 && estRatio <= 2.5 ? 1.0 : estRatio >= 0.85 ? 0.65 : 0.3;
  } else {
    aspectPrior = estRatio >= 0.34 && estRatio <= 2.25 ? 1.0 : 0.45;
  }
  const areaScore =
    area < 0.08
      ? 0.2
      : area < 0.16
      ? 0.65 + ((area - 0.08) / 0.08) * 0.35
      : area <= 0.78
      ? 1.0
      : Math.max(0.25, 1.0 - (area - 0.78) * 3.2);

  const wBalance = Math.min(topW, botW) / Math.max(1, Math.max(topW, botW));
  const hBalance = Math.min(leftH, rightH) / Math.max(1, Math.max(leftH, rightH));
  const balanceScore = clamp((Math.min(wBalance, hBalance) - 0.35) / 0.45, 0, 1);

  const frameHugPen = frameClippedCorners >= 3 ? 0.42 : frameClippedCorners === 2 ? 0.14 : 0;
  const geometryScore = clamp(
    aspectPrior * 0.36 + areaScore * 0.36 + balanceScore * 0.28 - frameHugPen,
    0,
    1
  );

  // 7) Overlapping Top-Sheet Isolation (Physical Law + Text-Line Orientation + Tap-to-Select Seed)
  let topSheetBonus = 0;
  let internalCrossing = 0;
  let internalCrossingPenalty = 0;
  const seedMargin = pointInQuadMargin(seed, q);
  const seedInside = seedMargin >= 0;

  if (mode === 'document' && flags.enableTopSheetStackIsolation) {
    // 7A) Physical Top-Sheet Law: penalize merged stacks where another sheet's straight crease cuts across interior!
    internalCrossing = evaluateInternalCreaseCrossing(feat, q);
    internalCrossingPenalty = internalCrossing * 1.15;

    // 7B) Text-Line Orientation Alignment: reward sheets whose edges align cleanly with printed text lines!
    if (textOrient.confidence >= 0.25 && seedInside) {
      const halfPi = Math.PI * 0.5;
      let errSum = 0;
      for (let s = 0; s < 4; s++) {
        const a = q[s];
        const b = q[(s + 1) % 4];
        const edgeAng = ((Math.atan2((b.y - a.y) * h, (b.x - a.x) * w) % halfPi) + halfPi) % halfPi;
        const diff = Math.abs(edgeAng - textOrient.angleMod90);
        const angErr = Math.min(diff, halfPi - diff);
        errSum += angErr;
      }
      const meanAngErr = errSum * 0.25;
      const alignScore = clamp(1 - meanAngErr / 0.24, 0, 1);
      topSheetBonus += alignScore * 0.32 * textOrient.confidence;
    }

    // 7C) Tap-to-Select / Center Aim Seed Enclosure Priority
    if (seedExplicit) {
      topSheetBonus += seedInside ? 0.65 : -0.6;
    } else if (seedInside) {
      topSheetBonus += 0.14;
    }
  }

  // 8) Temporal Continuity Prior (strong sticky hysteresis when firmly locked prevents A <-> B flicker)
  let temporalPrior = 0;
  if (prevCorners && !seedExplicit) {
    const err = quadCornerError(q, prevCorners).mean;
    const radius = trackingLocked ? 0.14 : 0.13;
    if (err < radius) {
      const peakPrior = trackingLocked ? 0.44 : 0.24;
      temporalPrior = peakPrior * (1 - err / radius);
    }
  }

  const occlusionRatio = clamp(
    (occludedSamples / Math.max(1, totalEdgeSamples)) * 0.75 + (frameClippedCorners / 4) * 0.35,
    0,
    1
  );
  const occlusionPenalty =
    (strongSides < 3 ? 0.38 : 0) +
    (foreignFrac > 0.32 && mode === 'document' ? (foreignFrac - 0.32) * 1.4 : 0) +
    internalCrossingPenalty;

  // Weighted fusion (calibrated so true text-bearing top sheets & meeting screens beat desks/placemats/merged stacks!)
  const wEdge = 1.25;
  const wCorner = flags.enableCornerFeatureScoring ? 0.48 : 0;
  const wText = flags.enableTextRegionScoring ? (mode === 'document' ? 0.88 : 0.62) : 0;
  const wInterior = mode === 'screen' ? 0.82 : 0.78;
  const wGeom = 0.45;

  const totalScore =
    edgeSupport * wEdge +
    cornerSupport * wCorner +
    textStructureScore * wText +
    interiorCoherence * wInterior +
    geometryScore * wGeom +
    temporalPrior +
    topSheetBonus -
    occlusionPenalty;

  return {
    breakdown: {
      source: raw.source,
      edgeSupport,
      cornerSupport,
      textStructureScore,
      interiorCoherence,
      geometryScore,
      temporalPrior,
      occlusionPenalty,
      totalScore,
    },
    meanInteriorLuma,
    occlusionRatio,
    internalCrossing,
  };
}

/**
 * 2D Iterative Trimmed-RANSAC Sub-Pixel Edge Refitting & Corner Intersection.
 * Unlike rigid 1D parallel shifting, this fits BOTH the exact offset AND slope of every side
 * using trimmed inlier edge peaks (ignoring 25-30% occluded/glare segments) and optionally
 * locks onto strong nearby Shi-Tomasi corners!
 */
export function refineQuadCornersInRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  initialCorners: Quad,
  options?: {
    detectionMode?: ScanDetectionMode;
    plasticSleeve?: boolean;
    maxSearchPct?: number;
    precomputedFeatures?: ImageFeatureMaps;
  }
): Quad {
  const mode = options?.detectionMode ?? 'document';
  const plasticSleeve = Boolean(options?.plasticSleeve);
  const feat =
    options?.precomputedFeatures ??
    extractImageFeatures(rgba, w, h, {
      computeCanny: false,
      computeCorners: true,
      computeText: false,
    });

  const { gradX, gradY, smL, cornerResponse } = feat;

  // Estimate interior reference luma
  const interiorL: number[] = [];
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
      interiorL.push(sampleBilinearF32(smL, w, h, px, py));
    }
  }
  interiorL.sort((a, b) => a - b);
  const paperRefL = interiorL[Math.floor(interiorL.length * 0.75)] || 200;

  const qCx =
    (initialCorners[0].x + initialCorners[1].x + initialCorners[2].x + initialCorners[3].x) * 0.25 * w;
  const qCy =
    (initialCorners[0].y + initialCorners[1].y + initialCorners[2].y + initialCorners[3].y) * 0.25 * h;

  const maxSearchPx = Math.max(4, Math.round(Math.min(w, h) * (options?.maxSearchPct ?? 0.036)));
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
    if (nx * ((x0 + x1) * 0.5 - qCx) + ny * ((y0 + y1) * 0.5 - qCy) < 0) {
      nx = -nx;
      ny = -ny;
    }
    const tx = -ny;
    const ty = nx;
    const baseC = nx * x0 + ny * y0;

    // Sample 32 transects along side and find sub-pixel edge peak on each transect
    const SAMPLES = 32;
    const peaks: Array<{ u: number; delta: number; weight: number; darkDrop: number }> = [];
    const step = maxSearchPx > 14 ? 0.75 : 0.5;
    const minD = -maxSearchPx;
    const maxD = mode === 'screen' ? maxSearchPx : Math.round(maxSearchPx * 0.78);

    for (let k = 0; k < SAMPLES; k++) {
      const t = 0.06 + (0.88 * k) / (SAMPLES - 1);
      const bx = x0 + (x1 - x0) * t;
      const by = y0 + (y1 - y0) * t;
      const u = (t - 0.5) * len;

      let bestVal = -1e9;
      let bestDelta = 0;
      let bestDrop = 0;
      const vals: number[] = [];
      const deltas: number[] = [];
      let bestIdx = -1;

      for (let d = minD; d <= maxD + 1e-4; d += step) {
        const px = bx + nx * d;
        const py = by + ny * d;
        if (px < 3 || px >= w - 3 || py < 3 || py >= h - 3) {
          vals.push(-1e9);
          deltas.push(d);
          continue;
        }
        const gx = sampleBilinearF32(gradX, w, h, px, py);
        const gy = sampleBilinearF32(gradY, w, h, px, py);
        const gNorm = Math.abs(gx * nx + gy * ny);
        const gTang = Math.abs(gx * tx + gy * ty);
        const midL = sampleBilinearF32(smL, w, h, px, py);
        const inL = sampleBilinearF32(smL, w, h, px - nx * 2.5, py - ny * 2.5);
        const outL = sampleBilinearF32(smL, w, h, px + nx * 2.5, py + ny * 2.5);

        if (plasticSleeve && midL > 246 && outL > 236) {
          vals.push(-1e9);
          deltas.push(d);
          continue;
        }

        const valley = Math.max(0, Math.min(inL, outL) - midL);
        const stepSigned = inL - outL;
        const stepAbs = Math.abs(stepSigned);

        let local: number;
        if (mode === 'screen') {
          // Screen mode accepts both bright-on-dark AND dark-bezel transitions symmetrically
          local = Math.max(0, gNorm - gTang * 0.4) + stepAbs * 0.42;
        } else {
          // Document mode: Inward Paper-Edge Lock penalizes standing on outer dark shadow lip
          const inPaperMatch = clamp(1 - Math.abs(inL - paperRefL) / 62, 0, 1);
          const darkLipPenalty = stepSigned > 10 ? Math.max(0, inL - midL - 4) * 0.6 : 0;
          local =
            (Math.max(0, gNorm - gTang * 0.45) + valley * 1.1 + Math.max(0, stepSigned) * 0.44) *
              (0.45 + 0.55 * inPaperMatch) -
            darkLipPenalty;
        }

        // Mild Gaussian distance prior keeps transects anchored to the true border
        const prior = (d * d) / (maxSearchPx * maxSearchPx + 1) * 1.8;
        const score = local - prior;
        vals.push(score);
        deltas.push(d);
        if (score > bestVal) {
          bestVal = score;
          bestDelta = d;
          bestDrop = Math.max(0, stepSigned);
          bestIdx = vals.length - 1;
        }
      }

      if (bestIdx >= 0 && bestVal > 2.2) {
        // Parabolic sub-pixel interpolation around peak
        let subDelta = bestDelta;
        if (bestIdx > 0 && bestIdx < vals.length - 1) {
          const vL = vals[bestIdx - 1];
          const vC = vals[bestIdx];
          const vR = vals[bestIdx + 1];
          const denom = vL - 2 * vC + vR;
          if (Math.abs(denom) > 1e-4 && vL > -1e8 && vR > -1e8) {
            const shift = clamp((0.5 * (vL - vR)) / denom, -0.5, 0.5);
            subDelta = bestDelta + shift * step;
          }
        }
        peaks.push({ u, delta: subDelta, weight: Math.min(24, bestVal), darkDrop: bestDrop });
      }
    }

    if (peaks.length < 8) {
      sideLines.push({ nx, ny, c: baseC });
      continue;
    }

    // 1D-RANSAC line fit in local (u, delta) coordinates: delta(u) = a * u + b
    // Rejects 25-35% occluded/outlier transects cleanly!
    const inlierTol = Math.max(1.2, maxSearchPx * 0.14);
    let bestInlierWeight = -1;
    let bestA = 0;
    let bestB = 0;

    // Deterministic pair sampling across well-separated transects (fast & 100% reproducible!)
    const stride = Math.max(1, Math.floor(peaks.length / 10));
    for (let i = 0; i < peaks.length; i += stride) {
      for (let j = i + 2; j < peaks.length; j += stride) {
        const du = peaks[j].u - peaks[i].u;
        if (Math.abs(du) < len * 0.22) continue;
        const a = (peaks[j].delta - peaks[i].delta) / du;
        // Clamp allowed slope refinement to ±9° so noise can never twist an edge wildly
        if (Math.abs(a) > 0.16) continue;
        const b = peaks[i].delta - a * peaks[i].u;
        let wSum = 0;
        for (let k = 0; k < peaks.length; k++) {
          const resid = Math.abs(peaks[k].delta - (a * peaks[k].u + b));
          if (resid <= inlierTol) {
            wSum += peaks[k].weight * (1 - resid / (inlierTol * 1.3));
          }
        }
        if (wSum > bestInlierWeight) {
          bestInlierWeight = wSum;
          bestA = a;
          bestB = b;
        }
      }
    }

    // Weighted Least Squares polish on RANSAC inliers
    let sw = 0;
    let su = 0;
    let sd = 0;
    let suu = 0;
    let sud = 0;
    let dropSum = 0;
    let dropCnt = 0;
    for (const pk of peaks) {
      const resid = Math.abs(pk.delta - (bestA * pk.u + bestB));
      if (resid <= inlierTol * 1.15) {
        const wt = pk.weight / (1 + resid);
        sw += wt;
        su += wt * pk.u;
        sd += wt * pk.delta;
        suu += wt * pk.u * pk.u;
        sud += wt * pk.u * pk.delta;
        dropSum += pk.darkDrop;
        dropCnt++;
      }
    }

    let fitA = bestA;
    let fitB = bestB;
    if (sw > 0 && dropCnt >= 6) {
      const det = sw * suu - su * su;
      if (Math.abs(det) > 1e-4) {
        const lsA = (sw * sud - su * sd) / det;
        const lsB = (suu * sd - su * sud) / det;
        if (Math.abs(lsA) <= 0.16 && Math.abs(lsB) <= maxSearchPx) {
          fitA = lsA;
          fitB = lsB;
        }
      }
    }

    // Convert fitted delta(u) = fitA * u + fitB back into normal line (nx', ny', c')
    const mx = (x0 + x1) * 0.5;
    const my = (y0 + y1) * 0.5;
    const avgDrop = dropCnt > 0 ? dropSum / dropCnt : 0;
    // Gentle inward micro-inset on dark-desk document borders to prevent sub-pixel dark rim bleed
    const inwardSafety = mode === 'document' && avgDrop >= 16 ? -Math.min(0.85, Math.min(w, h) * 0.002) : 0;
    const bAdj = fitB + inwardSafety;

    const pStartX = mx - tx * (len * 0.5) + nx * (bAdj - fitA * len * 0.5);
    const pStartY = my - ty * (len * 0.5) + ny * (bAdj - fitA * len * 0.5);
    const pEndX = mx + tx * (len * 0.5) + nx * (bAdj + fitA * len * 0.5);
    const pEndY = my + ty * (len * 0.5) + ny * (bAdj + fitA * len * 0.5);
    const newLen = Math.max(1, Math.hypot(pEndX - pStartX, pEndY - pStartY));
    let nnx = -(pEndY - pStartY) / newLen;
    let nny = (pEndX - pStartX) / newLen;
    if (nnx * nx + nny * ny < 0) {
      nnx = -nnx;
      nny = -nny;
    }
    sideLines.push({ nx: nnx, ny: nny, c: nnx * pStartX + nny * pStartY });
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

    // Gentle sub-pixel snap (<= 1.2px) toward local peak Shi-Tomasi corner if sharp vertex exists nearby
    let fx = ix;
    let fy = iy;
    const rix = Math.round(ix);
    const riy = Math.round(iy);
    if (rix >= 3 && rix < w - 3 && riy >= 3 && riy < h - 3) {
      let bestC = cornerResponse[riy * w + rix];
      let bx = rix;
      let by = riy;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const val = cornerResponse[(riy + dy) * w + (rix + dx)];
          if (val > bestC * 1.18 && val > 10) {
            bestC = val;
            bx = rix + dx;
            by = riy + dy;
          }
        }
      }
      if (bx !== rix || by !== riy) {
        fx = ix * 0.65 + bx * 0.35;
        fy = iy * 0.65 + by * 0.35;
      }
    }

    return {
      x: clamp(fx / w, 0.002, 0.998),
      y: clamp(fy / h, 0.002, 0.998),
    };
  };

  // Sides: 0=top(TL->TR), 1=right(TR->BR), 2=bottom(BR->BL), 3=left(BL->TL)
  const pTL = intersect(sideLines[0], sideLines[3]);
  const pTR = intersect(sideLines[0], sideLines[1]);
  const pBR = intersect(sideLines[2], sideLines[1]);
  const pBL = intersect(sideLines[2], sideLines[3]);
  if (pTL && pTR && pBR && pBL) {
    const refined: Quad = [pTL, pTR, pBR, pBL];
    const maxShift = quadCornerError(refined, initialCorners).max;
    const maxAllowed = Math.max(0.04, (options?.maxSearchPct ?? 0.036) * 1.65);
    if (
      maxShift <= maxAllowed &&
      isConvexQuad(refined) &&
      hasValidQuadAngles(refined, 0.75, 0.1) &&
      quadArea(refined) >= 0.07
    ) {
      return refined;
    }
  }
  return initialCorners;
}

/**
 * Full Multi-Candidate Document & Screen Detection Engine operating directly on RGBA pixel buffers.
 * Works identically in browser (Canvas/Video) and headless Node.js CV test suites!
 */
export function detectDocumentInRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  options?: ScannerDetectionOptions
): ScannerDetectionResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const detectionMode: ScanDetectionMode = options?.detectionMode ?? 'document';
  const plasticSleeve = Boolean(options?.plasticSleeve);
  const seedExplicit = Boolean(
    options?.seedPoint &&
      (Math.abs(options.seedPoint.x - 0.5) > 0.015 || Math.abs(options.seedPoint.y - 0.5) > 0.015)
  );
  const seed: CornerPoint = options?.seedPoint ?? { x: 0.5, y: 0.5 };
  const flags: ScannerPipelineFlags = { ...DEFAULT_SCANNER_FLAGS, ...(options?.flags ?? {}) };

  const makeEmptyQuality = (): FrameQualityMetrics => ({
    sharpness: 0,
    glareRatio: 0,
    meanBrightness: 0,
    motionScore: 0,
    occlusionRatio: 1,
    noiseLevel: 0,
  });

  if (w < 48 || h < 48) {
    return {
      corners: DEFAULT_FALLBACK_QUAD,
      detected: false,
      confidence: 0,
      documentScore: 0,
      detectionMode,
      quality: makeEmptyQuality(),
      processingMs: 0,
      sharpness: 0,
      glareRatio: 0,
    };
  }

  const trackingLocked = Boolean(options?.trackingLocked && options?.prevCorners && !seedExplicit);
  const wantTrackOnly = Boolean(
    options?.trackOnly &&
      options?.prevCorners &&
      isConvexQuad(options.prevCorners) &&
      !seedExplicit
  );

  // Calibrated acceptance threshold (rejects blank desks, cluttered non-document tables, walls, floors!)
  const minAcceptScore =
    detectionMode === 'screen'
      ? flags.enableTextRegionScoring
        ? 1.82
        : 1.48
      : flags.enableTextRegionScoring
      ? 1.92
      : 1.5;

  const maxPossible =
    1.25 +
    (flags.enableCornerFeatureScoring ? 0.48 : 0) +
    (flags.enableTextRegionScoring ? (detectionMode === 'document' ? 0.88 : 0.62) : 0) +
    (detectionMode === 'screen' ? 0.82 : 0.78) +
    0.45;

  const nowEnd = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;

  // Stage 1: Single-pass shared feature extraction
  // (Skip expensive Canny/Hough on fast Lock & Track frames unless we fall back to full Search)
  const feat = extractImageFeatures(rgba, w, h, {
    computeCanny: !wantTrackOnly && (flags.enableContourDetector || flags.enableLineDetector),
    computeCrease: detectionMode === 'document' && flags.enableTopSheetStackIsolation,
    computeCorners: flags.enableCornerFeatureScoring || flags.enableSubpixelCornerRefinement,
    computeText: flags.enableTextRegionScoring || flags.enableTopSheetStackIsolation,
  });

  const textOrient =
    detectionMode === 'document' && flags.enableTopSheetStackIsolation
      ? estimateLocalTextOrientation(feat, seed)
      : { angleMod90: 0, confidence: 0 };

  // === LOCK & TRACK FAST-PATH (CamScanner / Adobe Scan 2-State Architecture) ===
  // Once firmly locked on the document, refine the 4 locked edges locally (+/- 2.0%) instead of
  // re-running global Contour+Hough election every frame -> eliminates background jump jitter & cuts CPU by 70%!
  if (wantTrackOnly && options?.prevCorners) {
    const trackedQuad = flags.enableSubpixelCornerRefinement
      ? refineQuadCornersInRgba(rgba, w, h, options.prevCorners, {
          detectionMode,
          plasticSleeve,
          maxSearchPct: options?.refineSearchPct ?? 0.02,
          precomputedFeatures: feat,
        })
      : options.prevCorners;

    const trackedScore = scoreCandidateQuad(
      feat,
      { corners: trackedQuad, source: 'anchor-edge' },
      detectionMode,
      flags,
      plasticSleeve,
      seed,
      false,
      textOrient,
      options.prevCorners,
      true
    );

    const drift = quadCornerError(trackedQuad, options.prevCorners);
    const trackValid =
      isConvexQuad(trackedQuad) &&
      drift.max < 0.065 &&
      trackedScore.breakdown.totalScore >= minAcceptScore * 0.9 &&
      trackedScore.breakdown.edgeSupport >= 0.34 &&
      (detectionMode === 'screen' ||
        trackedScore.breakdown.interiorCoherence >= 0.34 ||
        trackedScore.breakdown.textStructureScore >= 0.42);

    if (trackValid) {
      const confidence = clamp(trackedScore.breakdown.totalScore / (maxPossible * 0.86), 0.5, 0.99);
      const documentScore = clamp(
        trackedScore.breakdown.textStructureScore * 0.52 +
          trackedScore.breakdown.interiorCoherence * 0.28 +
          trackedScore.breakdown.cornerSupport * 0.2,
        0,
        1
      );
      return {
        corners: trackedQuad,
        detected: true,
        confidence,
        documentScore,
        detectionMode,
        winnerSource: 'anchor-edge',
        quality: {
          sharpness: feat.sharpness,
          glareRatio: feat.glareRatio,
          meanBrightness: trackedScore.meanInteriorLuma,
          motionScore: 0,
          occlusionRatio: trackedScore.occlusionRatio,
          noiseLevel: feat.noiseLevel,
        },
        processingMs: nowEnd(),
        sharpness: feat.sharpness,
        glareRatio: feat.glareRatio,
      };
    }
    // Lock degraded (user moved sheet or panned away) -> fall through immediately to full Search Mode!
  }

  // Ensure Canny edges are computed if trackOnly fell back to full Search Mode
  const searchFeat =
    wantTrackOnly && (flags.enableContourDetector || flags.enableLineDetector)
      ? extractImageFeatures(rgba, w, h, {
          computeCanny: true,
          computeCrease: detectionMode === 'document' && flags.enableTopSheetStackIsolation,
          computeCorners: flags.enableCornerFeatureScoring || flags.enableSubpixelCornerRefinement,
          computeText: flags.enableTextRegionScoring || flags.enableTopSheetStackIsolation,
        })
      : feat;

  // Stage 2: Run enabled candidate generators
  const rawCandidates: RawCandidate[] = [];

  // PRIORITY #1: Always insert previously locked corners FIRST so they are NEVER evicted by the 64-slot cap!
  if (options?.prevCorners && isConvexQuad(options.prevCorners) && !seedExplicit) {
    rawCandidates.push({ corners: options.prevCorners, source: 'anchor-edge' });
    if (flags.enableSubpixelCornerRefinement) {
      const localSnapped = refineQuadCornersInRgba(rgba, w, h, options.prevCorners, {
        detectionMode,
        plasticSleeve,
        maxSearchPct: 0.022,
        precomputedFeatures: searchFeat,
      });
      if (isConvexQuad(localSnapped)) {
        rawCandidates.push({ corners: localSnapped, source: 'anchor-edge' });
      }
    }
  }

  if (flags.enableContourDetector) {
    rawCandidates.push(...generateContourCandidates(searchFeat, detectionMode, rgba));
  }
  if (flags.enableLineDetector) {
    rawCandidates.push(...generateHoughLineCandidates(searchFeat, detectionMode));
  }
  if (flags.enableAnchorEdgeDetector) {
    rawCandidates.push(...generateAnchorEdgeCandidates(searchFeat, seed, plasticSleeve));
    // Secondary seed at peak text-energy centroid when document is off-center (skip if user explicitly tapped a sheet!)
    if (!seedExplicit && flags.enableTextRegionScoring) {
      let txSum = 0;
      let tySum = 0;
      let twSum = 0;
      for (let y = 8; y < h - 8; y += 4) {
        const row = y * w;
        for (let x = 8; x < w - 8; x += 4) {
          const e = searchFeat.textEnergy[row + x];
          if (e >= 45) {
            txSum += x * e;
            tySum += y * e;
            twSum += e;
          }
        }
      }
      if (twSum > 800) {
        const altSeed: CornerPoint = {
          x: clamp(txSum / twSum / w, 0.15, 0.85),
          y: clamp(tySum / twSum / h, 0.15, 0.85),
        };
        if (Math.hypot(altSeed.x - seed.x, altSeed.y - seed.y) > 0.1) {
          rawCandidates.push(...generateAnchorEdgeCandidates(searchFeat, altSeed, plasticSleeve));
        }
      }
    }
  }

  // Fast pre-scoring deduplication (64-slot budget with prevCorners guaranteed at slots 0..1!)
  const dedupedRaw: RawCandidate[] = [];
  for (const raw of rawCandidates) {
    const isNearDup = dedupedRaw.some((existing) => quadCornerError(existing.corners, raw.corners).max < 0.026);
    if (!isNearDup) {
      dedupedRaw.push(raw);
      if (dedupedRaw.length >= 64) break;
    }
  }

  // Stage 3: Score unique candidates & rank cleanly
  const scored: Array<{
    cand: CandidateQuad;
    meanInteriorLuma: number;
    occlusionRatio: number;
    internalCrossing: number;
  }> = [];

  for (const raw of dedupedRaw) {
    const { breakdown, meanInteriorLuma, occlusionRatio, internalCrossing } = scoreCandidateQuad(
      searchFeat,
      raw,
      detectionMode,
      flags,
      plasticSleeve,
      seed,
      seedExplicit,
      textOrient,
      options?.prevCorners,
      trackingLocked
    );
    scored.push({
      cand: { corners: raw.corners, breakdown },
      meanInteriorLuma,
      occlusionRatio,
      internalCrossing,
    });
  }

  // Stage 3B: Smooth-Ramp First-Enclosure Top-Sheet Priority (Document Mode):
  // Uses a continuous smoothstep ramp instead of a binary 0.22 cliff so +/-1% camera noise
  // NEVER causes +/-0.65 score flip-flopping between inner & outer frames!
  if (detectionMode === 'document' && flags.enableTopSheetStackIsolation && scored.length >= 2) {
    for (let i = 0; i < scored.length; i++) {
      const outer = scored[i];
      if (outer.internalCrossing <= 0.18) continue;
      const qA = outer.cand.corners;
      if (pointInQuadMargin(seed, qA) < 0) continue;
      const areaA = quadArea(qA);

      let maxRampPen = 0;
      for (let j = 0; j < scored.length; j++) {
        if (i === j) continue;
        const inner = scored[j];
        if (inner.internalCrossing >= 0.2) continue;
        const qB = inner.cand.corners;
        const areaB = quadArea(qB);
        if (areaB >= areaA * 0.85 || areaB < 0.12) continue;
        if (pointInQuadMargin(seed, qB) < 0) continue;
        if (inner.cand.breakdown.edgeSupport < 0.52 || inner.cand.breakdown.interiorCoherence < 0.48) {
          continue;
        }
        let enclosedCount = 0;
        for (let c = 0; c < 4; c++) {
          if (pointInQuadMargin(qB[c], qA) >= -0.02) enclosedCount++;
        }
        if (enclosedCount === 4) {
          const outerW = smoothstep(0.18, 0.3, outer.internalCrossing);
          const innerCleanW = 1 - smoothstep(0.11, 0.2, inner.internalCrossing);
          const pen = 0.68 * outerW * innerCleanW;
          if (pen > maxRampPen) maxRampPen = pen;
        }
      }
      if (maxRampPen > 0.01) {
        outer.cand.breakdown.occlusionPenalty += maxRampPen;
        outer.cand.breakdown.totalScore -= maxRampPen;
      }
    }
  }

  scored.sort((a, b) => b.cand.breakdown.totalScore - a.cand.breakdown.totalScore);

  const uniqueRanked: typeof scored = [];
  for (const item of scored) {
    const dup = uniqueRanked.some((u) => computeQuadIoU(u.cand.corners, item.cand.corners) > 0.86);
    if (!dup) {
      uniqueRanked.push(item);
      if (uniqueRanked.length >= 8) break;
    }
  }

  // Package A — Printed-Photo-on-Paper Guard:
  // If a top-ranked small box is actually a dark photo/chart printed on a brighter written page,
  // skip it and pick the next valid enclosing document candidate instead.
  let winner: (typeof uniqueRanked)[number] | undefined = uniqueRanked[0];
  if (detectionMode === 'document' && !seedExplicit && uniqueRanked.length > 0) {
    const nonPhoto = uniqueRanked.find(
      (item) => !isPrintedPhotoOnWrittenPaper(searchFeat, item.cand.corners)
    );
    winner = nonPhoto;
  }

  const accepted =
    winner !== undefined &&
    winner.cand.breakdown.totalScore >= minAcceptScore &&
    winner.cand.breakdown.edgeSupport >= 0.34 &&
    (detectionMode === 'screen' ||
      winner.cand.breakdown.interiorCoherence >= 0.36 ||
      winner.cand.breakdown.textStructureScore >= 0.45);

  if (!accepted || !winner) {
    // Compute global brightness for quality hints even when no document is detected
    let lSum = 0;
    for (let i = 0; i < searchFeat.luma.length; i += 4) lSum += searchFeat.luma[i];
    const avgBright = lSum / Math.max(1, Math.ceil(searchFeat.luma.length / 4));
    return {
      corners: DEFAULT_FALLBACK_QUAD,
      detected: false,
      confidence: 0,
      documentScore: 0,
      detectionMode,
      quality: {
        sharpness: searchFeat.sharpness,
        glareRatio: searchFeat.glareRatio,
        meanBrightness: avgBright,
        motionScore: 0,
        occlusionRatio: 1,
        noiseLevel: searchFeat.noiseLevel,
      },
      processingMs: nowEnd(),
      sharpness: searchFeat.sharpness,
      glareRatio: searchFeat.glareRatio,
      candidates: options?.includeDiagnostics ? uniqueRanked.map((u) => u.cand) : undefined,
    };
  }

  // Stage 3C (Package A — Header Recovery & Background Rim Trimming):
  // Repairs the two classic single-side mis-crops in document mode:
  //  - trimBackgroundRim: pulls back a side that snapped onto a desk/folder behind the paper
  //  - recoverColoredHeader: expands a side that stopped at a colored banner on the top/side of the sheet
  let finalCorners = winner.cand.corners;
  if (detectionMode === 'document' && !trackingLocked && dedupedRaw.length >= 2) {
    const allCandQuads = dedupedRaw.map((r) => r.corners);
    finalCorners = trimBackgroundRim(finalCorners, allCandQuads, searchFeat);
    finalCorners = recoverColoredHeader(finalCorners, allCandQuads, searchFeat);
  }

  // Stage 4: 2D Trimmed-RANSAC Sub-Pixel Edge & Corner Refinement on the winning quad
  if (flags.enableSubpixelCornerRefinement) {
    finalCorners = refineQuadCornersInRgba(rgba, w, h, finalCorners, {
      detectionMode,
      plasticSleeve,
      maxSearchPct: options?.refineSearchPct ?? (trackingLocked ? 0.018 : 0.032),
      precomputedFeatures: searchFeat,
    });
  }

  const confidence = clamp(winner.cand.breakdown.totalScore / (maxPossible * 0.86), 0.5, 0.99);
  const documentScore = clamp(
    winner.cand.breakdown.textStructureScore * 0.52 +
      winner.cand.breakdown.interiorCoherence * 0.28 +
      winner.cand.breakdown.cornerSupport * 0.2,
    0,
    1
  );

  return {
    corners: finalCorners,
    detected: true,
    confidence,
    documentScore,
    detectionMode,
    winnerSource: winner.cand.breakdown.source,
    quality: {
      sharpness: searchFeat.sharpness,
      glareRatio: searchFeat.glareRatio,
      meanBrightness: winner.meanInteriorLuma,
      motionScore: 0,
      occlusionRatio: winner.occlusionRatio,
      noiseLevel: searchFeat.noiseLevel,
    },
    processingMs: nowEnd(),
    sharpness: searchFeat.sharpness,
    glareRatio: searchFeat.glareRatio,
    candidates: options?.includeDiagnostics ? uniqueRanked.map((u) => u.cand) : undefined,
  };
}

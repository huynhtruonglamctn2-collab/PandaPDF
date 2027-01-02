import { CornerPoint } from '../../types';
import { Quad } from './types';

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(1e-6, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Signed polygon area (positive for clockwise in image coords where +y is down).
 */
export function quadArea(pts: Quad): number {
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const j = (i + 1) % 4;
    area += pts[i].x * pts[j].y - pts[j].x * pts[i].y;
  }
  return Math.abs(area) * 0.5;
}

/**
 * Verifies strict convexity of a 4-point polygon in cyclic order.
 */
export function isConvexQuad(pts: Quad): boolean {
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
 * Checks whether all 4 interior angles lie inside a perspective-plausible range
 * (default ~45°..135°, relaxed slightly for steep oblique captures & projector keystones)
 * and all 4 side lengths exceed `minSideLen`.
 */
export function hasValidQuadAngles(
  pts: Quad,
  maxAbsCos = 0.72,
  minSideLen = 0.12
): boolean {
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
    if (len1 < minSideLen || len2 < minSideLen) return false;
    const cosAngle = (v1x * v2x + v1y * v2y) / (len1 * len2);
    if (Math.abs(cosAngle) > maxAbsCos) return false;
  }
  return true;
}

/**
 * Orders 4 corner points canonically as [Top-Left, Top-Right, Bottom-Right, Bottom-Left]
 * clockwise around centroid, robust to rotation and perspective skew.
 */
export function orderCornersTLTRBRBL(pts: CornerPoint[]): Quad {
  const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) * 0.25;
  const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) * 0.25;
  const sorted = [...pts].sort(
    (a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx)
  );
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
 * Checks if a point lies inside a convex quad and returns minimum distance to any side (-1 if outside).
 */
export function pointInQuadMargin(pt: CornerPoint, quad: Quad): number {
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

/**
 * Mean & maximum Euclidean corner distance between two canonically ordered quads (normalized 0..1 space).
 */
export function quadCornerError(a: Quad, b: Quad): { mean: number; max: number; rmse: number } {
  let sum = 0;
  let sumSq = 0;
  let max = 0;
  for (let i = 0; i < 4; i++) {
    const d = Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y);
    sum += d;
    sumSq += d * d;
    if (d > max) max = d;
  }
  return {
    mean: sum * 0.25,
    max,
    rmse: Math.sqrt(sumSq * 0.25),
  };
}

/**
 * Exact convex polygon intersection area via Sutherland-Hodgman clipping,
 * returning Intersection-over-Union (IoU) in [0..1] for deduplication & benchmarking.
 */
export function computeQuadIoU(a: Quad, b: Quad): number {
  const areaA = quadArea(a);
  const areaB = quadArea(b);
  if (areaA <= 1e-6 || areaB <= 1e-6) return 0;

  // Clip polygon `subject` against directed edge p1 -> p2 (keeping interior side matching centroid)
  const cxB = (b[0].x + b[1].x + b[2].x + b[3].x) * 0.25;
  const cyB = (b[0].y + b[1].y + b[2].y + b[3].y) * 0.25;

  let output: CornerPoint[] = [...a];
  for (let i = 0; i < 4; i++) {
    const cp1 = b[i];
    const cp2 = b[(i + 1) % 4];
    const input = output;
    output = [];
    if (input.length === 0) break;

    const ex = cp2.x - cp1.x;
    const ey = cp2.y - cp1.y;
    const refCross = ex * (cyB - cp1.y) - ey * (cxB - cp1.x);
    const insideSign = refCross >= 0 ? 1 : -1;

    const isInside = (p: CornerPoint) => (ex * (p.y - cp1.y) - ey * (p.x - cp1.x)) * insideSign >= -1e-9;

    const intersectSeg = (s: CornerPoint, e: CornerPoint): CornerPoint => {
      const dx = e.x - s.x;
      const dy = e.y - s.y;
      const denom = dx * ey - dy * ex;
      if (Math.abs(denom) < 1e-12) return e;
      const t = ((cp1.x - s.x) * ey - (cp1.y - s.y) * ex) / denom;
      return { x: s.x + t * dx, y: s.y + t * dy };
    };

    let s = input[input.length - 1];
    for (let j = 0; j < input.length; j++) {
      const e = input[j];
      const eIn = isInside(e);
      const sIn = isInside(s);
      if (eIn) {
        if (!sIn) output.push(intersectSeg(s, e));
        output.push(e);
      } else if (sIn) {
        output.push(intersectSeg(s, e));
      }
      s = e;
    }
  }

  if (output.length < 3) return 0;
  let interArea = 0;
  for (let i = 0; i < output.length; i++) {
    const j = (i + 1) % output.length;
    interArea += output[i].x * output[j].y - output[j].x * output[i].y;
  }
  interArea = Math.abs(interArea) * 0.5;
  const union = areaA + areaB - interArea;
  return union > 1e-6 ? clamp(interArea / union, 0, 1) : 0;
}

/**
 * Computes the convex hull of a 2D point set using Andrew's Monotone Chain ($O(N \log N)$).
 */
export function convexHull2D(points: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
  if (points.length <= 3) return [...points];
  const pts = [...points].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Array<{ x: number; y: number }> = [];
  for (const p of pts) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper: Array<{ x: number; y: number }> = [];
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Closed-polygon Douglas-Peucker simplification (`approxPolyDP`).
 */
export function approxPolyDPClosed(
  ring: Array<{ x: number; y: number }>,
  epsilon: number
): Array<{ x: number; y: number }> {
  const n = ring.length;
  if (n <= 4) return [...ring];

  // Find pair of farthest points to split closed loop into 2 open chains cleanly
  let idxA = 0;
  let idxB = Math.floor(n / 2);
  let maxDistSq = -1;
  const stride = Math.max(1, Math.floor(n / 48));
  for (let i = 0; i < n; i += stride) {
    for (let j = i + 1; j < n; j += stride) {
      const dx = ring[i].x - ring[j].x;
      const dy = ring[i].y - ring[j].y;
      const d2 = dx * dx + dy * dy;
      if (d2 > maxDistSq) {
        maxDistSq = d2;
        idxA = i;
        idxB = j;
      }
    }
  }

  const dpOpen = (chain: Array<{ x: number; y: number }>, eps: number): Array<{ x: number; y: number }> => {
    if (chain.length <= 2) return chain;
    const first = chain[0];
    const last = chain[chain.length - 1];
    const dx = last.x - first.x;
    const dy = last.y - first.y;
    const len = Math.hypot(dx, dy);
    let maxD = -1;
    let split = 0;
    for (let i = 1; i < chain.length - 1; i++) {
      const p = chain[i];
      const d =
        len > 1e-6
          ? Math.abs(dy * p.x - dx * p.y + last.x * first.y - last.y * first.x) / len
          : Math.hypot(p.x - first.x, p.y - first.y);
      if (d > maxD) {
        maxD = d;
        split = i;
      }
    }
    if (maxD > eps) {
      const left = dpOpen(chain.slice(0, split + 1), eps);
      const right = dpOpen(chain.slice(split), eps);
      return left.slice(0, -1).concat(right);
    }
    return [first, last];
  };

  const chain1: Array<{ x: number; y: number }> = [];
  for (let i = idxA; ; i = (i + 1) % n) {
    chain1.push(ring[i]);
    if (i === idxB) break;
  }
  const chain2: Array<{ x: number; y: number }> = [];
  for (let i = idxB; ; i = (i + 1) % n) {
    chain2.push(ring[i]);
    if (i === idxA) break;
  }

  const r1 = dpOpen(chain1, epsilon);
  const r2 = dpOpen(chain2, epsilon);
  return r1.slice(0, -1).concat(r2.slice(0, -1));
}

/**
 * Reduces a 5..12 vertex convex polygon (e.g. a document with a cut/occluded corner)
 * into a crisp 4-corner quad by intersecting its 4 longest/most dominant supporting edges!
 */
export function fitQuadToConvexPolygon(
  poly: Array<{ x: number; y: number }>,
  w: number,
  h: number
): Quad | null {
  if (poly.length < 4) return null;
  if (poly.length === 4) {
    return orderCornersTLTRBRBL(
      poly.map((p) => ({
        x: clamp(p.x / w, 0.002, 0.998),
        y: clamp(p.y / h, 0.002, 0.998),
      }))
    );
  }

  // Build edges sorted by length descending, pick 4 edges with distinct directions (~orthogonal pairs)
  interface PolyEdge {
    a: { x: number; y: number };
    b: { x: number; y: number };
    len: number;
    angle: number;
    nx: number;
    ny: number;
    c: number;
  }
  const edges: PolyEdge[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 6) continue;
    const nx = -dy / len;
    const ny = dx / len;
    const c = nx * a.x + ny * a.y;
    edges.push({ a, b, len, angle: Math.atan2(dy, dx), nx, ny, c });
  }
  edges.sort((u, v) => v.len - u.len);

  // Pick top 4 non-collinear edges (no two with same direction + close offset)
  const chosen: PolyEdge[] = [];
  for (const e of edges) {
    const duplicate = chosen.some((k) => {
      const dot = e.nx * k.nx + e.ny * k.ny;
      return dot > 0.92 && Math.abs(e.c - k.c) < Math.min(w, h) * 0.08;
    });
    if (!duplicate) {
      chosen.push(e);
      if (chosen.length === 4) break;
    }
  }
  if (chosen.length < 4) return null;

  // Sort the 4 edges cyclically by outward normal angle around polygon centroid
  const cx = poly.reduce((s, p) => s + p.x, 0) / poly.length;
  const cy = poly.reduce((s, p) => s + p.y, 0) / poly.length;
  const oriented = chosen
    .map((e) => {
      const mx = (e.a.x + e.b.x) * 0.5;
      const my = (e.a.y + e.b.y) * 0.5;
      const flip = e.nx * (mx - cx) + e.ny * (my - cy) < 0 ? -1 : 1;
      const nx = e.nx * flip;
      const ny = e.ny * flip;
      const c = e.c * flip;
      return { nx, ny, c, normAng: Math.atan2(ny, nx) };
    })
    .sort((u, v) => u.normAng - v.normAng);

  const corners: CornerPoint[] = [];
  const margin = Math.max(w, h) * 0.08;
  for (let i = 0; i < 4; i++) {
    const l1 = oriented[i];
    const l2 = oriented[(i + 1) % 4];
    const det = l1.nx * l2.ny - l1.ny * l2.nx;
    if (Math.abs(det) < 0.22) return null;
    const ix = (l1.c * l2.ny - l1.ny * l2.c) / det;
    const iy = (l1.nx * l2.c - l1.c * l2.nx) / det;
    if (
      !Number.isFinite(ix) ||
      !Number.isFinite(iy) ||
      ix < -margin ||
      ix > w + margin ||
      iy < -margin ||
      iy > h + margin
    ) {
      return null;
    }
    corners.push({
      x: clamp(ix / w, 0.002, 0.998),
      y: clamp(iy / h, 0.002, 0.998),
    });
  }
  const ordered = orderCornersTLTRBRBL(corners);
  return isConvexQuad(ordered) ? ordered : null;
}

/**
 * Partial-pivoting Gaussian elimination for 8x8 linear system A * x = b.
 */
function solveLinearSystem8(A: number[][], b: number[]): number[] {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let maxRow = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(M[row][col]) > Math.abs(M[maxRow][col])) maxRow = row;
    }
    const tmp = M[col];
    M[col] = M[maxRow];
    M[maxRow] = tmp;

    const pivot = M[col][col];
    if (Math.abs(pivot) < 1e-12) continue;

    for (let j = col; j <= n; j++) M[col][j] /= pivot;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = M[row][col];
      for (let j = col; j <= n; j++) M[row][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => (Number.isFinite(row[n]) ? row[n] : 0));
}

function mulMat3(A: number[], B: number[]): number[] {
  const C = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      C[r * 3 + c] =
        A[r * 3 + 0] * B[0 * 3 + c] +
        A[r * 3 + 1] * B[1 * 3 + c] +
        A[r * 3 + 2] * B[2 * 3 + c];
    }
  }
  return C;
}

function normalizePoints2D(pts: [number, number][]): {
  normPts: [number, number][];
  T: number[];
  Tinv: number[];
} {
  let mx = 0;
  let my = 0;
  for (let i = 0; i < pts.length; i++) {
    mx += pts[i][0];
    my += pts[i][1];
  }
  mx /= pts.length;
  my /= pts.length;

  let meanDist = 0;
  for (let i = 0; i < pts.length; i++) {
    meanDist += Math.hypot(pts[i][0] - mx, pts[i][1] - my);
  }
  meanDist /= pts.length;
  const s = meanDist > 1e-6 ? Math.SQRT2 / meanDist : 1;
  const invS = 1 / s;

  const normPts: [number, number][] = pts.map(([x, y]) => [(x - mx) * s, (y - my) * s]);
  const T = [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1];
  const Tinv = [invS, 0, mx, 0, invS, my, 0, 0, 1];
  return { normPts, T, Tinv };
}

/**
 * Hartley-Normalized Direct Linear Transform (DLT) Homography (`dst -> src`).
 * Isotropic coordinate normalization eliminates floating-point ill-conditioning
 * on high-resolution images (2000–4000px) and extreme perspective keystones.
 */
export function computeNormalizedHomography(
  dstPts: [number, number][],
  srcPts: [number, number][]
): number[] {
  const { normPts: nd, T: Td } = normalizePoints2D(dstPts);
  const { normPts: ns, Tinv: TsInv } = normalizePoints2D(srcPts);

  const A: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const [dx, dy] = nd[i];
    const [sx, sy] = ns[i];
    A.push([dx, dy, 1, 0, 0, 0, -dx * sx, -dy * sx]);
    b.push(sx);
    A.push([0, 0, 0, dx, dy, 1, -dx * sy, -dy * sy]);
    b.push(sy);
  }

  const hNorm = [...solveLinearSystem8(A, b), 1];
  const H = mulMat3(TsInv, mulMat3(hNorm, Td));
  const scale = Math.abs(H[8]) > 1e-12 ? H[8] : 1;
  return H.map((v) => v / scale);
}

/**
 * Estimates true physical W/H aspect ratio of a perspective-foreshortened planar rectangle
 * (Zhang / White-Seitz principal-point focal-length recovery) with safe geometric fallback.
 */
export function estimateTrueRectAspect(
  srcPts: [number, number][],
  imgW: number,
  imgH: number
): number {
  const topW = Math.hypot(srcPts[1][0] - srcPts[0][0], srcPts[1][1] - srcPts[0][1]);
  const botW = Math.hypot(srcPts[2][0] - srcPts[3][0], srcPts[2][1] - srcPts[3][1]);
  const leftH = Math.hypot(srcPts[3][0] - srcPts[0][0], srcPts[3][1] - srcPts[0][1]);
  const rightH = Math.hypot(srcPts[2][0] - srcPts[1][0], srcPts[2][1] - srcPts[1][1]);
  const maxW = Math.max(topW, botW);
  const maxH = Math.max(leftH, rightH);
  const naiveAspect = maxW / Math.max(1, maxH);

  const u0 = imgW * 0.5;
  const v0 = imgH * 0.5;
  // m1=TL, m2=TR, m3=BL, m4=BR (homogeneous rays with z=1)
  const m1x = srcPts[0][0] - u0;
  const m1y = srcPts[0][1] - v0;
  const m2x = srcPts[1][0] - u0;
  const m2y = srcPts[1][1] - v0;
  const m4x = srcPts[2][0] - u0;
  const m4y = srcPts[2][1] - v0;
  const m3x = srcPts[3][0] - u0;
  const m3y = srcPts[3][1] - v0;

  // Triple scalar products: (a × b) · c
  const triple = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    cx: number,
    cy: number
  ) => (ay - by) * cx + (bx - ax) * cy + (ax * by - ay * bx);

  const d2 = triple(m2x, m2y, m4x, m4y, m3x, m3y);
  const d3 = triple(m3x, m3y, m4x, m4y, m2x, m2y);
  if (Math.abs(d2) < 1e-4 || Math.abs(d3) < 1e-4) return naiveAspect;

  const k2 = triple(m1x, m1y, m4x, m4y, m3x, m3y) / d2;
  const k3 = triple(m1x, m1y, m4x, m4y, m2x, m2y) / d3;
  if (!Number.isFinite(k2) || !Number.isFinite(k3) || k2 <= 0 || k3 <= 0) {
    return naiveAspect;
  }

  // If the camera is virtually perpendicular, naive aspect is already exact
  if (Math.abs(k2 - 1) + Math.abs(k3 - 1) < 0.015) {
    return naiveAspect;
  }

  const n2x = k2 * m2x - m1x;
  const n2y = k2 * m2y - m1y;
  const n2z = k2 - 1;
  const n3x = k3 * m3x - m1x;
  const n3y = k3 * m3y - m1y;
  const n3z = k3 - 1;

  // Typical phone main camera focal length (~26-28mm eq ≈ 0.78 × image long edge).
  // Solving for f directly breaks down on single-axis tilts (k2≈1 or k3≈1), which is the
  // #1 real-world phone scanning pose! Only use solved f when BOTH axes tilt strongly and
  // the solved focal length falls inside realistic camera bounds.
  const longSide = Math.max(imgW, imgH, 1);
  let f = 0.78 * longSide;
  if (Math.abs(n2z) > 0.08 && Math.abs(n3z) > 0.08) {
    const fSqSolved = -(n2x * n3x + n2y * n3y) / (n2z * n3z);
    const minF = longSide * 0.55;
    const maxF = longSide * 1.85;
    if (Number.isFinite(fSqSolved) && fSqSolved >= minF * minF && fSqSolved <= maxF * maxF) {
      f = Math.sqrt(fSqSolved);
    }
  }

  const invFSq = 1 / (f * f);
  const wSq = (n2x * n2x + n2y * n2y) * invFSq + n2z * n2z;
  const hSq = (n3x * n3x + n3y * n3y) * invFSq + n3z * n3z;
  if (wSq <= 1e-9 || hSq <= 1e-9) return naiveAspect;

  const estAspect = Math.sqrt(wSq / hSq);
  // Allow steep oblique angles up to ~60° while rejecting degenerate wild quads
  if (
    !Number.isFinite(estAspect) ||
    estAspect < naiveAspect * 0.42 ||
    estAspect > naiveAspect * 2.35
  ) {
    return naiveAspect;
  }
  return estAspect;
}

/**
 * Catmull-Rom cubic interpolation weight (preserves fine Vietnamese diacritics & table lines).
 */
export function catmullRomWeight(t: number): number {
  const a = Math.abs(t);
  if (a <= 1) return (1.5 * a - 2.5) * a * a + 1;
  if (a < 2) return ((-0.5 * a + 2.5) * a - 4) * a + 2;
  return 0;
}

export function isFullFrameQuad(corners: Quad): boolean {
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

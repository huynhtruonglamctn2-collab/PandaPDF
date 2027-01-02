/**
 * Package A — Geometric Edge Refinements & Anti-Misdetection Guards
 *
 * Clean-room TypeScript implementations of four practical document-detection improvements:
 *  1. Bent-side edge support (tolerates gently curled sheets & bowed book edges)
 *  2. Colored-header recovery (expands a quad that stopped at a colored top/side banner)
 *  3. Background-rim trimming (pulls back a side that snapped onto a table/folder behind the sheet)
 *  4. Printed-photo-on-paper rejection (prevents locking onto a dark photo/chart printed on a page)
 */
import { Quad } from './types';
import { ImageFeatureMaps } from './features';
import { clamp, quadArea } from './geometry';

function dist2D(ax: number, ay: number, bx: number, by: number): number {
  return Math.hypot(bx - ax, by - ay);
}

/**
 * Measures aligned edge support along a straight or slightly curved (parabolic) segment
 * from normalized point `a` to normalized point `b` in `feat`.
 *
 * `bend` is the normal bow at the midpoint as a fraction of segment length (e.g. ±0.025).
 */
export function measureCurvedSideSupport(
  feat: ImageFeatureMaps,
  a: { x: number; y: number },
  b: { x: number; y: number },
  bend = 0
): { edge: number; border: number; support: number } {
  const { w, h, gradX, gradY, cannyEdges } = feat;
  const ax = a.x * (w - 1);
  const ay = a.y * (h - 1);
  const bx = b.x * (w - 1);
  const by = b.y * (h - 1);
  const len = dist2D(ax, ay, bx, by);
  if (len < 4) return { edge: 0, border: 0, support: 0 };

  const ux = (bx - ax) / len;
  const uy = (by - ay) / len;
  const nx = -uy;
  const ny = ux;

  const steps = Math.max(10, Math.min(36, Math.round(len / 4)));
  let edgeHits = 0;
  let borderHits = 0;

  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const arch = bend * len * 4 * t * (1 - t);
    const px = ax + (bx - ax) * t + nx * arch;
    const py = ay + (by - ay) * t + ny * arch;

    if (px <= 2.5 || py <= 2.5 || px >= w - 3.5 || py >= h - 3.5) {
      borderHits++;
      continue;
    }

    // Tangent of the parabolic curve at t: d/dt [arch] = bend * len * 4 * (1 - 2t)
    const dArch = bend * 4 * (1 - 2 * t);
    const tx = ux + nx * dArch;
    const ty = uy + ny * dArch;
    const tLen = Math.hypot(tx, ty) || 1;
    const lnx = -ty / tLen;
    const lny = tx / tLen;

    let hit = false;
    for (let d = -2; d <= 2; d++) {
      const ix = Math.round(px + lnx * d);
      const iy = Math.round(py + lny * d);
      if (ix < 1 || iy < 1 || ix >= w - 1 || iy >= h - 1) continue;
      const idx = iy * w + ix;
      const gx = gradX[idx];
      const gy = gradY[idx];
      const mag = Math.hypot(gx, gy);
      if (mag < 12 && !cannyEdges[idx]) continue;
      const align = mag > 1e-3 ? Math.abs(gx * lnx + gy * lny) / mag : 0;
      if (align >= 0.82 && (cannyEdges[idx] > 0 || mag >= 18)) {
        hit = true;
        break;
      }
    }
    if (hit) edgeHits++;
  }

  const denom = steps + 1;
  const edge = edgeHits / denom;
  const border = borderHits / denom;
  return { edge, border, support: edge + 0.55 * border };
}

/**
 * Evaluates a side across 5 mild bend values (0, ±1.5%, ±3%) so slightly curled paper edges
 * are scored accurately while flat edges retain a small natural preference.
 */
export function bestCurvedSideSupport(
  feat: ImageFeatureMaps,
  a: { x: number; y: number },
  b: { x: number; y: number }
): { edge: number; border: number; support: number; bend: number } {
  const straight = measureCurvedSideSupport(feat, a, b, 0);
  if (straight.support >= 0.78) {
    return { ...straight, bend: 0 };
  }
  let best = { ...straight, bend: 0 };
  let bestWorth = straight.support;
  for (const bend of [-0.016, 0.016, -0.032, 0.032]) {
    const cur = measureCurvedSideSupport(feat, a, b, bend);
    const worth = cur.support - Math.abs(bend) * 1.1;
    if (worth > bestWorth) {
      bestWorth = worth;
      best = { ...cur, bend };
    }
  }
  return best;
}

/**
 * Searches `candidates` for a quad sharing 3 sides with `base` whose 4th side lies either
 * further out (`outwards = true`, colored header recovery) or further in (`outwards = false`,
 * background rim trimming).
 */
function adjustSingleSide(
  base: Quad,
  candidates: Quad[],
  feat: ImageFeatureMaps,
  outwards: boolean,
  evaluate: (
    cand: Quad,
    sideIdx: number,
    stripA: { edge: number; border: number; support: number },
    stripB: { edge: number; border: number; support: number }
  ) => number
): Quad {
  const near = 0.034; // ~3.4% normalized corner proximity for the 2 anchored opposite corners
  const minShift = outwards ? 0.035 : 0.024;
  let best = base;
  let bestScore = 0;

  for (const cand of candidates) {
    for (let i = 0; i < 4; i++) {
      const next = (i + 1) % 4;
      const opposite = (i + 2) % 4;
      const prev = (i + 3) % 4;

      if (
        dist2D(cand[opposite].x, cand[opposite].y, base[opposite].x, base[opposite].y) > near ||
        dist2D(cand[prev].x, cand[prev].y, base[prev].x, base[prev].y) > near
      ) {
        continue;
      }

      const longer = outwards ? cand : base;
      const shorter = outwards ? base : cand;

      const longLenA = dist2D(longer[i].x, longer[i].y, longer[prev].x, longer[prev].y);
      const shortLenA = dist2D(shorter[i].x, shorter[i].y, shorter[prev].x, shorter[prev].y);
      const longLenB = dist2D(longer[next].x, longer[next].y, longer[opposite].x, longer[opposite].y);
      const shortLenB = dist2D(shorter[next].x, shorter[next].y, shorter[opposite].x, shorter[opposite].y);

      const shiftA = longLenA - shortLenA;
      const shiftB = longLenB - shortLenB;
      const baseLenA = Math.max(0.05, dist2D(base[i].x, base[i].y, base[prev].x, base[prev].y));
      if (shiftA < minShift || shiftB < minShift || shiftA > baseLenA * 0.36 || shiftB > baseLenA * 0.36) {
        continue;
      }

      // Measure edge support specifically along the two protruding side strips
      const stripStartA = {
        x: longer[i].x + (longer[prev].x - longer[i].x) * clamp(shiftA / Math.max(1e-4, longLenA), 0, 1),
        y: longer[i].y + (longer[prev].y - longer[i].y) * clamp(shiftA / Math.max(1e-4, longLenA), 0, 1),
      };
      const stripStartB = {
        x: longer[next].x + (longer[opposite].x - longer[next].x) * clamp(shiftB / Math.max(1e-4, longLenB), 0, 1),
        y: longer[next].y + (longer[opposite].y - longer[next].y) * clamp(shiftB / Math.max(1e-4, longLenB), 0, 1),
      };

      const stripA = measureCurvedSideSupport(feat, stripStartA, longer[i], 0);
      const stripB = measureCurvedSideSupport(feat, stripStartB, longer[next], 0);
      const score = evaluate(cand, i, stripA, stripB);
      if (score > bestScore) {
        bestScore = score;
        best = cand;
      }
    }
  }

  return best;
}

/**
 * Colored-Header Recovery:
 * If a document has a colored banner along one edge, contours often stop at the inner edge of
 * the banner. When both adjacent sides continue cleanly past that inner edge to an outer edge,
 * expand the quad to capture the full page including its header.
 */
export function recoverColoredHeader(
  page: Quad,
  candidates: Quad[],
  feat: ImageFeatureMaps
): Quad {
  return adjustSingleSide(page, candidates, feat, true, (cand, i, stripA, stripB) => {
    const next = (i + 1) % 4;
    const opposite = (i + 2) % 4;
    const prev = (i + 3) % 4;
    const outerEnd = bestCurvedSideSupport(feat, cand[i], cand[next]).edge;
    const minNeeded = Math.min(stripA.edge + stripA.border, stripB.edge + stripB.border, outerEnd);
    if (minNeeded < 0.56) return 0;
    return (
      outerEnd +
      measureCurvedSideSupport(feat, cand[prev], cand[i], 0).support +
      measureCurvedSideSupport(feat, cand[next], cand[opposite], 0).support
    );
  });
}

/**
 * Background-Rim Trimming:
 * If one side of `page` snapped onto a desk/folder edge behind the paper, the two side strips
 * sticking out past the real sheet have weak edge support while an inner candidate has a crisp
 * paper edge. Pull that side back to drop the extraneous background strip.
 */
export function trimBackgroundRim(
  page: Quad,
  candidates: Quad[],
  feat: ImageFeatureMaps
): Quad {
  return adjustSingleSide(page, candidates, feat, false, (cand, i, stripA, stripB) => {
    const next = (i + 1) % 4;
    const opposite = (i + 2) % 4;
    const prev = (i + 3) % 4;
    const visible = 2 - stripA.border - stripB.border;
    if (visible < 0.5) return 0;
    if ((stripA.edge + stripB.edge) / visible > 0.38) return 0;
    const innerEnd = bestCurvedSideSupport(feat, cand[i], cand[next]).edge;
    if (innerEnd < 0.66) return 0;
    return (
      innerEnd +
      bestCurvedSideSupport(feat, cand[prev], cand[i]).support +
      bestCurvedSideSupport(feat, cand[next], cand[opposite]).support
    );
  });
}

/**
 * Printed-Photo-on-Paper Guard:
 * A dark photo, chart, or colored box printed *on* a document page often has a sharper outline
 * than the page itself. Detects this case by checking whether the region immediately surrounding
 * `quad` is:
 *  (a) uniformly lit bright paper (significantly brighter than `quad` interior), AND
 *  (b) populated with printed text strokes (`textEnergy` / ink pixels).
 */
export function isPrintedPhotoOnWrittenPaper(
  feat: ImageFeatureMaps,
  quad: Quad
): boolean {
  const area = quadArea(quad);
  // Full-page documents leave very little surrounding area; only guard smaller inner boxes
  if (area < 0.06 || area > 0.64) return false;

  const { w, h, bgL, luma, textEnergy } = feat;
  const px = quad.map((p) => ({ x: p.x * (w - 1), y: p.y * (h - 1) }));

  // Fast point-in-convex-quad test in pixel space
  const insideQuad = (x: number, y: number, padPx: number): boolean => {
    for (let i = 0; i < 4; i++) {
      const a = px[i];
      const b = px[(i + 1) % 4];
      const ex = b.x - a.x;
      const ey = b.y - a.y;
      const len = Math.hypot(ex, ey) || 1;
      // Clockwise quad in screen coords (y down): interior has cross >= 0
      const cross = (ex * (y - a.y) - ey * (x - a.x)) / len;
      if (cross < -padPx) return false;
    }
    return true;
  };

  const innerBg: number[] = [];
  const outerBg: number[] = [];
  let outerTextHits = 0;
  let outerSamples = 0;

  // Stride 2px keeps this check < 0.4ms on 240..320px feature maps
  for (let y = 4; y < h - 4; y += 2) {
    const row = y * w;
    for (let x = 4; x < w - 4; x += 2) {
      const idx = row + x;
      if (insideQuad(x, y, -2)) {
        innerBg.push(luma[idx]);
      } else if (!insideQuad(x, y, 7)) {
        outerSamples++;
        outerBg.push(bgL[idx]);
        // Ink strokes sitting on brighter surrounding paper
        if (textEnergy[idx] >= 36 && luma[idx] < bgL[idx] * 0.78) {
          outerTextHits++;
        }
      }
    }
  }

  if (innerBg.length < 40 || outerBg.length < Math.floor(((w * h) / 4) * 0.1)) {
    return false;
  }

  innerBg.sort((a, b) => a - b);
  outerBg.sort((a, b) => a - b);

  const outerP05 = outerBg[Math.floor(outerBg.length * 0.05)];
  const outerMed = outerBg[Math.floor(outerBg.length * 0.5)];
  const outerP95 = outerBg[Math.floor(outerBg.length * 0.95)];
  const innerMed = innerBg[Math.floor(innerBg.length * 0.5)];

  // Surrounding paper must be fairly even and noticeably brighter than the dark printed photo
  if (outerMed < 145) return false;
  if (outerP05 < outerP95 * 0.78) return false;
  if (outerMed < innerMed * 1.12) return false;

  // Surrounding paper must actually carry printed text (distinguishes a photo on paper from a dark card on a white desk!)
  const textRatio = outerTextHits / Math.max(1, outerSamples);
  return outerTextHits >= 18 && textRatio >= 0.012;
}

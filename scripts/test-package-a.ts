/**
 * Package A — Edge Detection Upgrade Tests
 * Verifies:
 *  1. Mask 6 (HSV Saturation separation): white paper on pale warm/pastel desk (similar luma!)
 *  2. Curved-side support: gently bowed/curled sheet edge recovers high edge support
 *  3. Colored header recovery: invoice with dark blue top banner is expanded to full page
 *  4. Background rim trimming: quad that snapped onto a background desk rim is trimmed back
 *  5. Printed-photo-on-paper guard: dark photo printed inside a written A4 sheet is rejected
 *
 * Run: npx tsx scripts/test-package-a.ts
 */
import {
  Quad,
  bestCurvedSideSupport,
  computeQuadIoU,
  detectDocumentInRgba,
  extractImageFeatures,
  isPrintedPhotoOnWrittenPaper,
  measureCurvedSideSupport,
  recoverColoredHeader,
  trimBackgroundRim,
} from '../src/lib/scanner';

interface Buf {
  data: Uint8ClampedArray;
  w: number;
  h: number;
}

function createBuf(w: number, h: number, rgb: [number, number, number]): Buf {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = rgb[0];
    data[i * 4 + 1] = rgb[1];
    data[i * 4 + 2] = rgb[2];
    data[i * 4 + 3] = 255;
  }
  return { data, w, h };
}

function fillRect(b: Buf, x0: number, y0: number, x1: number, y1: number, rgb: [number, number, number]) {
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(b.h, Math.round(y1)); y++) {
    for (let x = Math.max(0, Math.round(x0)); x < Math.min(b.w, Math.round(x1)); x++) {
      const p = (y * b.w + x) * 4;
      b.data[p] = rgb[0];
      b.data[p + 1] = rgb[1];
      b.data[p + 2] = rgb[2];
    }
  }
}

function drawFakeText(b: Buf, x0: number, y0: number, x1: number, y1: number, rows = 14) {
  const w = x1 - x0;
  const h = y1 - y0;
  for (let r = 0; r < rows; r++) {
    const y = y0 + (r + 0.5) * (h / rows);
    let x = x0 + w * 0.08;
    for (let wd = 0; wd < 6; wd++) {
      const ww = w * (0.07 + ((r * 5 + wd * 3) % 4) * 0.015);
      if (x + ww > x1 - w * 0.08) break;
      fillRect(b, x, y, x + ww, y + Math.max(2, h * 0.016), [34, 38, 44]);
      x += ww + w * 0.028;
    }
  }
}

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail: string) {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? '✅' : '❌'} ${name} — ${detail}`);
}

const W = 240;
const H = 320;

// 1. Pale tinted desk (same luminance ~224 as white paper, different HSV saturation!)
{
  // Pale warm peach/cream desk: RGB(242, 224, 182) -> luma ~224, saturation ~25%
  const b = createBuf(W, H, [242, 224, 182]);
  const gt: Quad = [
    { x: 0.16, y: 0.14 },
    { x: 0.84, y: 0.14 },
    { x: 0.84, y: 0.86 },
    { x: 0.16, y: 0.86 },
  ];
  // Neutral white paper: RGB(236, 236, 236) -> luma ~236, saturation 0%
  fillRect(b, gt[0].x * W, gt[0].y * H, gt[2].x * W, gt[2].y * H, [236, 236, 236]);
  drawFakeText(b, gt[0].x * W, gt[0].y * H + 12, gt[2].x * W, gt[2].y * H - 12);
  const res = detectDocumentInRgba(b.data, W, H, { detectionMode: 'document' });
  const iou = computeQuadIoU(res.corners, gt);
  check('1. White paper on pale warm/cream desk (Mask 6 saturation)', res.detected && iou >= 0.88, `detected=${res.detected} iou=${iou.toFixed(3)}`);
}

// 2. Gently bowed/curled paper top edge
{
  const b = createBuf(W, H, [70, 62, 54]);
  // Draw paper whose top edge bows upward by 3% of its width (y = 0.18 - 0.03*4*t*(1-t))
  const x0 = Math.round(0.15 * W);
  const x1 = Math.round(0.85 * W);
  const yBot = Math.round(0.84 * H);
  for (let x = x0; x <= x1; x++) {
    const t = (x - x0) / (x1 - x0);
    const yTop = Math.round((0.18 - 0.03 * 0.7 * 4 * t * (1 - t)) * H);
    for (let y = yTop; y <= yBot; y++) {
      const p = (y * W + x) * 4;
      b.data[p] = 242;
      b.data[p + 1] = 241;
      b.data[p + 2] = 237;
    }
  }
  const feat = extractImageFeatures(b.data, W, H);
  const straight = measureCurvedSideSupport(feat, { x: 0.15, y: 0.18 }, { x: 0.85, y: 0.18 }, 0);
  const curved = bestCurvedSideSupport(feat, { x: 0.15, y: 0.18 }, { x: 0.85, y: 0.18 });
  check(
    '2. Curved-side support recovers gently bowed edge',
    curved.edge > straight.edge + 0.15 && curved.edge >= 0.75,
    `straight=${straight.edge.toFixed(2)} -> curved=${curved.edge.toFixed(2)} (bend=${curved.bend})`
  );
}

// 3. Colored header recovery
{
  const b = createBuf(W, H, [82, 66, 54]);
  const fullPage: Quad = [
    { x: 0.16, y: 0.12 },
    { x: 0.84, y: 0.12 },
    { x: 0.84, y: 0.88 },
    { x: 0.16, y: 0.88 },
  ];
  const bodyOnly: Quad = [
    { x: 0.16, y: 0.24 },
    { x: 0.84, y: 0.24 },
    { x: 0.84, y: 0.88 },
    { x: 0.16, y: 0.88 },
  ];
  // Full sheet white body + dark blue top header banner
  fillRect(b, 0.16 * W, 0.24 * H, 0.84 * W, 0.88 * H, [244, 243, 239]);
  fillRect(b, 0.16 * W, 0.12 * H, 0.84 * W, 0.24 * H, [34, 88, 166]);
  drawFakeText(b, 0.16 * W, 0.28 * H, 0.84 * W, 0.84 * H, 10);

  const feat = extractImageFeatures(b.data, W, H);
  const recovered = recoverColoredHeader(bodyOnly, [bodyOnly, fullPage], feat);
  const iou = computeQuadIoU(recovered, fullPage);
  check('3. Colored header banner recovery expands quad to full page', iou >= 0.96, `iou=${iou.toFixed(3)}`);
}

// 4. Background rim trimming
{
  const b = createBuf(W, H, [80, 68, 56]);
  const truePage: Quad = [
    { x: 0.16, y: 0.16 },
    { x: 0.84, y: 0.16 },
    { x: 0.84, y: 0.86 },
    { x: 0.16, y: 0.86 },
  ];
  const withRim: Quad = [
    { x: 0.16, y: 0.08 },
    { x: 0.84, y: 0.08 },
    { x: 0.84, y: 0.86 },
    { x: 0.16, y: 0.86 },
  ];
  // Horizontal desk edge across the whole top at y=0.08 (background rim behind paper)
  fillRect(b, 0, 0, W, 0.08 * H, [42, 36, 32]);
  // Paper sits cleanly below at y=0.16..0.86
  fillRect(b, 0.16 * W, 0.16 * H, 0.84 * W, 0.86 * H, [244, 243, 239]);
  drawFakeText(b, 0.16 * W, 0.2 * H, 0.84 * W, 0.82 * H, 10);

  const feat = extractImageFeatures(b.data, W, H);
  const trimmed = trimBackgroundRim(withRim, [withRim, truePage], feat);
  const iou = computeQuadIoU(trimmed, truePage);
  check('4. Background rim trimming drops extraneous top desk strip', iou >= 0.96, `iou=${iou.toFixed(3)}`);
}

// 5. Printed-photo-on-written-paper rejection
{
  // Entire frame is a close-up of a written white paper with a dark printed photo in the middle
  const b = createBuf(W, H, [244, 243, 239]);
  drawFakeText(b, 0.04 * W, 0.04 * H, 0.96 * W, 0.32 * H, 6);
  drawFakeText(b, 0.04 * W, 0.68 * H, 0.96 * W, 0.96 * H, 6);
  const photoBox: Quad = [
    { x: 0.22, y: 0.35 },
    { x: 0.78, y: 0.35 },
    { x: 0.78, y: 0.65 },
    { x: 0.22, y: 0.65 },
  ];
  fillRect(b, 0.22 * W, 0.35 * H, 0.78 * W, 0.65 * H, [52, 68, 92]);

  const feat = extractImageFeatures(b.data, W, H);
  const flagged = isPrintedPhotoOnWrittenPaper(feat, photoBox);
  check('5. Rejects dark photo printed on a written page', flagged, `flagged=${flagged}`);
}

console.log(`\n${fail === 0 ? '🎉 PACKAGE A ALL PASSED' : '⚠️ SOME FAILED'} — ${pass}/${pass + fail}`);
if (fail > 0) process.exit(1);

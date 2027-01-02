/**
 * Package B — Pro Filter Suite Verification Tests
 * Verifies:
 *  1. pro-clean (Protected Light-Field + Black-Hat Ink Finish):
 *     - Cleans cast border shadow to white paper
 *     - Protects interior printed photo/logo from being washed out
 *     - Deepens black text while preserving blue signature & red stamp hues
 *  2. no-handwriting:
 *     - Erases thin blue/red handwritten strokes
 *     - Preserves black printed text AND large solid colored photo/logo
 *  3. no-watermark:
 *     - Lifts wide pale watermark band while preserving black printed text
 *  4. ink-saver:
 *     - Hollows out interior of a large solid dark block while keeping thin text solid black
 *
 * Run: npx tsx scripts/test-package-b.ts
 */
import {
  applyInkSaverEcoFilter,
  applyNoHandwritingFilter,
  applyNoWatermarkFilter,
  applyProtectedMagicProFilter,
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

function meanRgb(b: Buf, x0: number, y0: number, x1: number, y1: number) {
  let r = 0;
  let g = 0;
  let bl = 0;
  let n = 0;
  for (let y = Math.round(y0); y < Math.round(y1); y++) {
    for (let x = Math.round(x0); x < Math.round(x1); x++) {
      const p = (y * b.w + x) * 4;
      r += b.data[p];
      g += b.data[p + 1];
      bl += b.data[p + 2];
      n++;
    }
  }
  return {
    r: r / Math.max(1, n),
    g: g / Math.max(1, n),
    b: bl / Math.max(1, n),
    luma: (0.299 * r + 0.587 * g + 0.114 * bl) / Math.max(1, n),
  };
}

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail: string) {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? '✅' : '❌'} ${name} — ${detail}`);
}

const W = 400;
const H = 520;

// 1. pro-clean: shadow removal + photo protection + Black-Hat ink hue preservation
{
  const b = createBuf(W, H, [232, 230, 224]);
  // Cast shadow along bottom-right border (attenuate by 0.55)
  for (let y = 340; y < H; y++) {
    for (let x = 200; x < W; x++) {
      const p = (y * W + x) * 4;
      b.data[p] = Math.round(b.data[p] * 0.55);
      b.data[p + 1] = Math.round(b.data[p + 1] * 0.55);
      b.data[p + 2] = Math.round(b.data[p + 2] * 0.55);
    }
  }
  // Interior dark printed photo block (away from borders)
  fillRect(b, 60, 80, 170, 180, [48, 86, 130]);
  // Thin black printed text stroke (3px tall)
  fillRect(b, 200, 110, 340, 113, [55, 58, 60]);
  // Thin blue pen signature (3px tall)
  fillRect(b, 60, 260, 180, 263, [35, 85, 205]);
  // Thin red official stamp bar (3px tall)
  fillRect(b, 210, 260, 330, 263, [205, 42, 46]);

  applyProtectedMagicProFilter(b.data, W, H);

  const shadowBg = meanRgb(b, 260, 410, 360, 480);
  const photo = meanRgb(b, 80, 100, 150, 160);
  const blackText = meanRgb(b, 210, 110, 330, 113);
  const bluePen = meanRgb(b, 70, 260, 170, 263);
  const redStamp = meanRgb(b, 220, 260, 320, 263);

  check('1a. pro-clean lifts cast border shadow to white', shadowBg.luma >= 235, `shadowBgLuma=${shadowBg.luma.toFixed(1)}`);
  check('1b. pro-clean protects interior printed photo (no washout)', photo.luma <= 140 && photo.b > photo.r + 35, `photoRGB=(${photo.r.toFixed(0)},${photo.g.toFixed(0)},${photo.b.toFixed(0)})`);
  check('1c. pro-clean deepens thin black text via Black-Hat', blackText.luma <= 45, `blackTextLuma=${blackText.luma.toFixed(1)}`);
  check('1d. pro-clean preserves blue pen hue & red stamp hue', bluePen.b > bluePen.r + 80 && redStamp.r > redStamp.b + 80, `blue=(${bluePen.r.toFixed(0)},${bluePen.g.toFixed(0)},${bluePen.b.toFixed(0)}) red=(${redStamp.r.toFixed(0)},${redStamp.g.toFixed(0)},${redStamp.b.toFixed(0)})`);
}

// 2. no-handwriting: erases blue/red pen notes, keeps black print + large colored logo
{
  const b = createBuf(W, H, [238, 237, 233]);
  // Thin black printed text
  fillRect(b, 50, 100, 340, 103, [38, 40, 42]);
  // Thin blue handwritten note
  fillRect(b, 50, 180, 260, 183, [30, 90, 220]);
  // Thin red pen note
  fillRect(b, 50, 230, 260, 233, [220, 45, 45]);
  // Large solid colored logo (must be preserved!)
  fillRect(b, 220, 300, 340, 420, [35, 130, 210]);

  applyNoHandwritingFilter(b.data, W, H);

  const blackText = meanRgb(b, 60, 100, 330, 103);
  const blueNote = meanRgb(b, 60, 180, 250, 183);
  const redNote = meanRgb(b, 60, 230, 250, 233);
  const logo = meanRgb(b, 240, 320, 320, 400);

  check('2a. no-handwriting erases thin blue & red pen strokes', blueNote.luma >= 225 && redNote.luma >= 225, `blueLuma=${blueNote.luma.toFixed(1)} redLuma=${redNote.luma.toFixed(1)}`);
  check('2b. no-handwriting keeps black printed text crisp', blackText.luma <= 45, `blackTextLuma=${blackText.luma.toFixed(1)}`);
  check('2c. no-handwriting preserves large colored logo', logo.b > logo.r + 60, `logoRGB=(${logo.r.toFixed(0)},${logo.g.toFixed(0)},${logo.b.toFixed(0)})`);
}

// 3. no-watermark: lifts wide pale watermark band while keeping black text crisp
{
  const b = createBuf(W, H, [242, 242, 240]);
  // Wide pale watermark stripe (26px tall, light gray-blue)
  fillRect(b, 40, 200, 360, 226, [188, 196, 206]);
  // Crisp thin black text crossing right over & near watermark
  fillRect(b, 60, 140, 320, 142, [28, 30, 32]);

  applyNoWatermarkFilter(b.data, W, H);

  const wm = meanRgb(b, 80, 206, 320, 220);
  const txt = meanRgb(b, 70, 140, 310, 142);

  check('3a. no-watermark lifts pale watermark band toward white', wm.luma >= 235, `watermarkLuma=${wm.luma.toFixed(1)}`);
  check('3b. no-watermark preserves crisp black printed text', txt.luma <= 55, `textLuma=${txt.luma.toFixed(1)}`);
}

// 4. ink-saver: hollows interior of large solid black block, keeps thin text solid black
{
  const b = createBuf(W, H, [242, 242, 240]);
  // Large solid dark header block (80px tall)
  fillRect(b, 40, 40, 360, 120, [32, 34, 36]);
  // Thin black printed text stroke (3px tall)
  fillRect(b, 50, 220, 340, 223, [32, 34, 36]);

  applyInkSaverEcoFilter(b.data, W, H);

  const blockInterior = meanRgb(b, 100, 65, 300, 95);
  const txt = meanRgb(b, 60, 220, 330, 223);

  check('4a. ink-saver hollows interior of large solid black block', blockInterior.luma >= 200, `blockInteriorLuma=${blockInterior.luma.toFixed(1)}`);
  check('4b. ink-saver keeps thin text strokes solid black', txt.luma <= 55, `textLuma=${txt.luma.toFixed(1)}`);
}

console.log(`\n${fail === 0 ? '🎉 PACKAGE B ALL PASSED' : '⚠️ SOME FAILED'} — ${pass}/${pass + fail}`);
if (fail > 0) process.exit(1);

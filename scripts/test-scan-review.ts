/**
 * Tests for PDF-Văn-Phòng-inspired scan review upgrades:
 *  - Magnetic Snap-to-Corner (L-shaped edge support)
 *  - Per-page quality check ("Nên chụp lại": blur / glare / dark / low-res)
 * Run: npx tsx scripts/test-scan-review.ts
 */
import { computeNormalizedHomography } from '../src/lib/scanner/geometry';
import { buildGradientField, snapCornerInField, SnapQuad } from '../src/lib/scanner/cornerSnap';
import { assessQualityFromRgba } from '../src/lib/scanner/pageQuality';

type Pt = { x: number; y: number };
type Quad = [Pt, Pt, Pt, Pt];
interface Buf {
  data: Uint8ClampedArray;
  w: number;
  h: number;
}

const clampByte = (v: number) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);

function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createBuffer(w: number, h: number, rgb: [number, number, number]): Buf {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    data[i * 4] = rgb[0];
    data[i * 4 + 1] = rgb[1];
    data[i * 4 + 2] = rgb[2];
    data[i * 4 + 3] = 255;
  }
  return { data, w, h };
}

function rect(b: Buf, x0: number, y0: number, x1: number, y1: number, rgb: [number, number, number]) {
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(b.h, Math.round(y1)); y++) {
    for (let x = Math.max(0, Math.round(x0)); x < Math.min(b.w, Math.round(x1)); x++) {
      const p = (y * b.w + x) * 4;
      b.data[p] = rgb[0];
      b.data[p + 1] = rgb[1];
      b.data[p + 2] = rgb[2];
    }
  }
}

function woodDesk(b: Buf) {
  for (let y = 0; y < b.h; y++) {
    const grain = Math.sin(y * 0.14) * 7 + Math.sin(y * 0.043) * 5;
    for (let x = 0; x < b.w; x++) {
      const wave = Math.sin((x + y * 0.25) * 0.03) * 4;
      const p = (y * b.w + x) * 4;
      b.data[p] = clampByte(110 + grain + wave);
      b.data[p + 1] = clampByte(82 + grain * 0.8 + wave * 0.8);
      b.data[p + 2] = clampByte(60 + grain * 0.55);
    }
  }
}

function docTexture(w: number, h: number): Buf {
  const b = createBuffer(w, h, [244, 243, 238]);
  rect(b, w * 0.16, h * 0.07, w * 0.84, h * 0.095, [32, 36, 40]);
  for (let row = 0; row < 18; row++) {
    const y = h * (0.16 + row * 0.042);
    let x = w * 0.1;
    for (let wd = 0; wd < 8; wd++) {
      const ww = w * (0.05 + ((row * 7 + wd * 3) % 5) * 0.012);
      if (x + ww > w * 0.9) break;
      rect(b, x, y, x + ww, y + Math.max(3, h * 0.011), [32, 36, 40]);
      x += ww + w * 0.02;
    }
  }
  return b;
}

function composite(scene: Buf, tex: Buf, quad: Quad) {
  const { w, h, data } = scene;
  const dst: [number, number][] = quad.map((p) => [p.x * (w - 1), p.y * (h - 1)]);
  const src: [number, number][] = [
    [0, 0],
    [tex.w - 1, 0],
    [tex.w - 1, tex.h - 1],
    [0, tex.h - 1],
  ];
  const H = computeNormalizedHomography(dst, src);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const den = H[6] * x + H[7] * y + H[8];
      const u = (H[0] * x + H[1] * y + H[2]) / den;
      const v = (H[3] * x + H[4] * y + H[5]) / den;
      if (u < 0 || v < 0 || u > tex.w - 1 || v > tex.h - 1) continue;
      const sp = (Math.round(v) * tex.w + Math.round(u)) * 4;
      const p = (y * w + x) * 4;
      data[p] = tex.data[sp];
      data[p + 1] = tex.data[sp + 1];
      data[p + 2] = tex.data[sp + 2];
    }
  }
}

function noise(b: Buf, sigma: number, seed: number) {
  const rng = makeRng(seed);
  for (let i = 0; i < b.data.length; i += 4) {
    const z = Math.sqrt(-2 * Math.log(Math.max(1e-6, rng()))) * Math.cos(2 * Math.PI * rng()) * sigma;
    b.data[i] = clampByte(b.data[i] + z);
    b.data[i + 1] = clampByte(b.data[i + 1] + z);
    b.data[i + 2] = clampByte(b.data[i + 2] + z);
  }
}

function boxBlur(b: Buf, r: number): Buf {
  const out = new Uint8ClampedArray(b.data.length);
  const { w, h } = b;
  // separable horizontal then vertical
  const tmp = new Float32Array(b.data.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let s = 0;
        let n = 0;
        for (let k = -r; k <= r; k++) {
          const xx = Math.min(w - 1, Math.max(0, x + k));
          s += b.data[(y * w + xx) * 4 + c];
          n++;
        }
        tmp[(y * w + x) * 4 + c] = s / n;
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 3; c++) {
        let s = 0;
        let n = 0;
        for (let k = -r; k <= r; k++) {
          const yy = Math.min(h - 1, Math.max(0, y + k));
          s += tmp[(yy * w + x) * 4 + c];
          n++;
        }
        out[(y * w + x) * 4 + c] = clampByte(s / n);
      }
      out[(y * w + x) * 4 + 3] = 255;
    }
  }
  return { data: out, w, h };
}

function cloneBuf(b: Buf): Buf {
  return { data: new Uint8ClampedArray(b.data), w: b.w, h: b.h };
}

const W = 720;
const H = 960;
const GT: Quad = [
  { x: 0.2, y: 0.13 },
  { x: 0.81, y: 0.1 },
  { x: 0.87, y: 0.86 },
  { x: 0.14, y: 0.89 },
];

function buildScene(): Buf {
  const s = createBuffer(W, H, [110, 82, 60]);
  woodDesk(s);
  composite(s, docTexture(600, 840), GT);
  noise(s, 4, 7);
  return s;
}

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail: string) {
  if (ok) pass++;
  else fail++;
  console.log(`${ok ? '✅' : '❌'} ${name} — ${detail}`);
}

// ---------------------------------------------------------------------------
console.log('\n=== Magnetic Snap-to-Corner ===');
const scene = buildScene();
const field = buildGradientField(scene.data, W, H);
const gtPx = GT.map((p) => ({ x: p.x * (W - 1), y: p.y * (H - 1) })) as SnapQuad;
const offsets: [number, number][] = [
  [22, 17],
  [-19, 24],
  [-24, -15],
  [18, -21],
];
for (let i = 0; i < 4; i++) {
  const q = gtPx.map((p) => ({ ...p })) as SnapQuad;
  q[i] = { x: q[i].x + offsets[i][0], y: q[i].y + offsets[i][1] };
  const res = snapCornerInField(field, q, i, { radiusPx: Math.round(Math.max(W, H) * 0.04) });
  const err = Math.hypot(res.point.x - gtPx[i].x, res.point.y - gtPx[i].y);
  check(
    `Snap corner ${['TL', 'TR', 'BR', 'BL'][i]} from ~${Math.round(Math.hypot(...offsets[i]))}px away`,
    res.snapped && err <= 3.2,
    `snapped=${res.snapped} err=${err.toFixed(2)}px score=${res.score.toFixed(1)}`
  );
}

// Finger released deep inside text area: must NOT jump to a text glyph corner far from finger
{
  const q = gtPx.map((p) => ({ ...p })) as SnapQuad;
  const inside = { x: W * 0.42, y: H * 0.42 };
  q[0] = inside;
  const res = snapCornerInField(field, q, 0, { radiusPx: Math.round(Math.max(W, H) * 0.04) });
  const moved = Math.hypot(res.point.x - inside.x, res.point.y - inside.y);
  check(
    'No false snap on text glyph corners inside page',
    !res.snapped || moved < 2,
    `snapped=${res.snapped} moved=${moved.toFixed(1)}px score=${res.score.toFixed(1)}`
  );
}

// Partial finger occlusion on one edge near TR corner
{
  const occ = cloneBuf(scene);
  const tr = gtPx[1];
  rect(occ, tr.x - 70, tr.y + 30, tr.x - 40, tr.y + 70, [205, 160, 140]); // fingertip blob on top edge region
  const f2 = buildGradientField(occ.data, W, H);
  const q = gtPx.map((p) => ({ ...p })) as SnapQuad;
  q[1] = { x: tr.x - 20, y: tr.y + 18 };
  const res = snapCornerInField(f2, q, 1, { radiusPx: Math.round(Math.max(W, H) * 0.04) });
  const err = Math.hypot(res.point.x - tr.x, res.point.y - tr.y);
  check('Snap tolerates partial finger occlusion', res.snapped && err <= 3.5, `err=${err.toFixed(2)}px`);
}

// Low-contrast: white paper on a light-grey desk (hard case PDF Văn Phòng warns about)
{
  const lc = createBuffer(W, H, [206, 205, 200]);
  composite(lc, docTexture(600, 840), GT);
  noise(lc, 3, 11);
  const f3 = buildGradientField(lc.data, W, H);
  let okCount = 0;
  const errs: string[] = [];
  for (let i = 0; i < 4; i++) {
    const q = gtPx.map((p) => ({ ...p })) as SnapQuad;
    q[i] = { x: q[i].x + offsets[i][0] * 0.8, y: q[i].y + offsets[i][1] * 0.8 };
    const res = snapCornerInField(f3, q, i, { radiusPx: Math.round(Math.max(W, H) * 0.04) });
    const err = Math.hypot(res.point.x - gtPx[i].x, res.point.y - gtPx[i].y);
    if (res.snapped && err <= 3.5) okCount++;
    errs.push(`${err.toFixed(1)}px/${res.score.toFixed(1)}`);
  }
  check('Snap works on low-contrast white-on-light-grey desk', okCount === 4, errs.join(' · '));
}

// ---------------------------------------------------------------------------
console.log('\n=== Per-page Quality Check (Nên chụp lại) ===');
const SRC_LONG_GOOD = 3000; // 12MP photo, paper long edge ~3000px → ~256 DPI
{
  const q = assessQualityFromRgba(scene.data, W, H, gtPx, SRC_LONG_GOOD);
  check('Sharp well-lit page → OK', q.ok, `sharp=${q.sharpness} glare=${q.glareRatio} luma=${q.paperLuma} dpi=${q.sourceDpi}`);
}
{
  const blurred = boxBlur(scene, 4);
  const q = assessQualityFromRgba(blurred.data, W, H, gtPx, SRC_LONG_GOOD);
  check('Shaky/out-of-focus page → "Bị mờ"', q.issues.some((i) => i.code === 'blur'), `sharp=${q.sharpness} issues=${q.issues.map((i) => i.code)}`);
}
{
  const mild = boxBlur(scene, 1);
  const q = assessQualityFromRgba(mild.data, W, H, gtPx, SRC_LONG_GOOD);
  check('Slight lens softness is NOT flagged blurry', !q.issues.some((i) => i.code === 'blur'), `sharp=${q.sharpness}`);
}
{
  const dark = cloneBuf(scene);
  for (let i = 0; i < dark.data.length; i += 4) {
    dark.data[i] = clampByte(dark.data[i] * 0.32);
    dark.data[i + 1] = clampByte(dark.data[i + 1] * 0.32);
    dark.data[i + 2] = clampByte(dark.data[i + 2] * 0.32);
  }
  const q = assessQualityFromRgba(dark.data, W, H, gtPx, SRC_LONG_GOOD);
  check('Under-exposed page → "Thiếu sáng"', q.issues.some((i) => i.code === 'dark'), `luma=${q.paperLuma}`);
}
{
  const glare = cloneBuf(scene);
  // dim paper a bit (typical indoor) and add a specular hotspot (plastic sleeve reflection)
  for (let i = 0; i < glare.data.length; i += 4) {
    glare.data[i] = clampByte(glare.data[i] * 0.86);
    glare.data[i + 1] = clampByte(glare.data[i + 1] * 0.86);
    glare.data[i + 2] = clampByte(glare.data[i + 2] * 0.86);
  }
  const cx = W * 0.5;
  const cy = H * 0.45;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = Math.hypot((x - cx) / 90, (y - cy) / 60);
      if (d < 1) {
        const p = (y * W + x) * 4;
        glare.data[p] = glare.data[p + 1] = glare.data[p + 2] = 255;
      }
    }
  }
  const q = assessQualityFromRgba(glare.data, W, H, gtPx, SRC_LONG_GOOD);
  check('Specular hotspot → "Bị chói"', q.issues.some((i) => i.code === 'glare'), `glare=${q.glareRatio} luma=${q.paperLuma}`);
}
{
  const q = assessQualityFromRgba(scene.data, W, H, gtPx, 1100); // tiny photo (~94 DPI)
  check('Tiny source photo → "Ảnh quá nhỏ" (no fake upscaling)', q.issues.some((i) => i.code === 'lowres'), `dpi=${q.sourceDpi}`);
}
{
  const blank = createBuffer(W, H, [110, 82, 60]);
  woodDesk(blank);
  composite(blank, createBuffer(600, 840, [246, 245, 241]), GT);
  noise(blank, 3, 3);
  const q = assessQualityFromRgba(blank.data, W, H, gtPx, SRC_LONG_GOOD);
  check('Blank page is not falsely flagged blurry', !q.issues.some((i) => i.code === 'blur'), `sharp=${q.sharpness}`);
}

console.log(`\n${fail === 0 ? '🎉 ALL PASSED' : '⚠️ SOME FAILED'} — ${pass}/${pass + fail}`);
if (fail > 0) process.exit(1);

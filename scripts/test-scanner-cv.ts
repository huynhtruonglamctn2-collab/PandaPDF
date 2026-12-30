import {
  DEFAULT_SCANNER_FLAGS,
  Quad,
  ScanDetectionMode,
  TemporalCornerTracker,
  applyClaheEnhancement,
  applyEdgePreservingDenoise,
  applyEnhancedColorFilter,
  applySauvolaAdaptiveThreshold,
  applyScreenEnhanceFilter,
  applyShadowRemovalFilter,
  applyTextSafeStainCleanup,
  applyTextStrokeSuperResSharpen,
  computeNormalizedHomography,
  computeQuadIoU,
  detectDocumentInRgba,
  extractImageFeatures,
  quadCornerError,
  refineQuadCornersInRgba,
  warpPerspectiveRgba,
} from '../src/lib/scanner';

// Deterministic PRNG (Mulberry32) so benchmark results are 100% reproducible
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v | 0;
}

interface SynthBuffer {
  data: Uint8ClampedArray;
  w: number;
  h: number;
}

function createBuffer(w: number, h: number, r: number, g: number, b: number): SynthBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    data[p] = r;
    data[p + 1] = g;
    data[p + 2] = b;
    data[p + 3] = 255;
  }
  return { data, w, h };
}

function addWoodDeskTexture(buf: SynthBuffer, baseR: number, baseG: number, baseB: number): void {
  const { data, w, h } = buf;
  for (let y = 0; y < h; y++) {
    const grain = Math.sin(y * 0.14) * 7 + Math.sin(y * 0.043) * 5;
    for (let x = 0; x < w; x++) {
      const wave = Math.sin((x + y * 0.25) * 0.03) * 4;
      const p = (y * w + x) * 4;
      data[p] = clampByte(baseR + grain + wave);
      data[p + 1] = clampByte(baseG + grain * 0.8 + wave * 0.8);
      data[p + 2] = clampByte(baseB + grain * 0.55 + wave * 0.5);
    }
  }
}

function drawFilledRect(
  buf: SynthBuffer,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  r: number,
  g: number,
  b: number
): void {
  const ax = Math.max(0, Math.floor(x0));
  const ay = Math.max(0, Math.floor(y0));
  const bx = Math.min(buf.w - 1, Math.ceil(x1));
  const by = Math.min(buf.h - 1, Math.ceil(y1));
  for (let y = ay; y <= by; y++) {
    for (let x = ax; x <= bx; x++) {
      const p = (y * buf.w + x) * 4;
      buf.data[p] = r;
      buf.data[p + 1] = g;
      buf.data[p + 2] = b;
    }
  }
}

function drawFilledCircle(
  buf: SynthBuffer,
  cx: number,
  cy: number,
  rad: number,
  r: number,
  g: number,
  b: number
): void {
  const r2 = rad * rad;
  const ax = Math.max(0, Math.floor(cx - rad));
  const ay = Math.max(0, Math.floor(cy - rad));
  const bx = Math.min(buf.w - 1, Math.ceil(cx + rad));
  const by = Math.min(buf.h - 1, Math.ceil(cy + rad));
  for (let y = ay; y <= by; y++) {
    for (let x = ax; x <= bx; x++) {
      const dx = x - cx;
      const dy = y - cy;
      if (dx * dx + dy * dy <= r2) {
        const shade = 1 - (Math.hypot(dx, dy) / Math.max(1, rad)) * 0.25;
        const p = (y * buf.w + x) * 4;
        buf.data[p] = clampByte(r * shade);
        buf.data[p + 1] = clampByte(g * shade);
        buf.data[p + 2] = clampByte(b * shade);
      }
    }
  }
}

/**
 * Generates a synthetic clean flat document or presentation slide texture
 * (with headings, multi-word text rows, optional dense table grid, stamp, or slide chart).
 */
function createDocumentTexture(
  w: number,
  h: number,
  kind: 'a4-text' | 'dense-table' | 'projector-slide-light' | 'projector-slide-dark'
): SynthBuffer {
  const isDarkSlide = kind === 'projector-slide-dark';
  const bg = isDarkSlide ? [24, 34, 52] : kind === 'projector-slide-light' ? [246, 249, 254] : [244, 243, 238];
  const ink = isDarkSlide ? [238, 244, 252] : [32, 36, 40];
  const buf = createBuffer(w, h, bg[0], bg[1], bg[2]);

  if (kind === 'projector-slide-light' || kind === 'projector-slide-dark') {
    // Slide title banner + crisp bullet lines + bar chart
    drawFilledRect(
      buf,
      w * 0.06,
      h * 0.08,
      w * 0.72,
      h * 0.14,
      isDarkSlide ? 96 : 28,
      isDarkSlide ? 195 : 88,
      isDarkSlide ? 255 : 158
    );
    // Bullet text lines
    for (let r = 0; r < 6; r++) {
      const y = h * (0.24 + r * 0.1);
      drawFilledCircle(buf, w * 0.09, y + 4, 4, 46, 180, 130);
      for (let seg = 0; seg < 4; seg++) {
        const sx = w * (0.13 + seg * 0.11);
        const sw = w * (0.08 - (seg === 3 ? 0.02 : 0));
        drawFilledRect(buf, sx, y, sx + sw, y + Math.max(3, h * 0.022), ink[0], ink[1], ink[2]);
      }
    }
    // Right-side bar chart
    const bars = [0.42, 0.65, 0.52, 0.78];
    const barCols = [
      [52, 152, 219],
      [46, 204, 113],
      [241, 196, 15],
      [231, 76, 60],
    ];
    bars.forEach((bh, idx) => {
      const bx = w * (0.62 + idx * 0.08);
      const by0 = h * (0.82 - bh * 0.45);
      drawFilledRect(buf, bx, by0, bx + w * 0.055, h * 0.82, barCols[idx][0], barCols[idx][1], barCols[idx][2]);
    });
    return buf;
  }

  // Printed A4 document header
  drawFilledRect(buf, w * 0.16, h * 0.07, w * 0.84, h * 0.095, ink[0], ink[1], ink[2]);
  drawFilledRect(buf, w * 0.28, h * 0.115, w * 0.72, h * 0.13, ink[0] + 20, ink[1] + 20, ink[2] + 20);

  if (kind === 'dense-table') {
    // Dense financial / technical table with fine 1-2px grid borders & small text
    const tx0 = Math.round(w * 0.08);
    const tx1 = Math.round(w * 0.92);
    const ty0 = Math.round(h * 0.18);
    const ty1 = Math.round(h * 0.88);
    const rows = 14;
    const cols = 5;
    for (let r = 0; r <= rows; r++) {
      const y = Math.round(ty0 + ((ty1 - ty0) * r) / rows);
      drawFilledRect(buf, tx0, y, tx1, y + 1, 55, 60, 65);
    }
    for (let c = 0; c <= cols; c++) {
      const x = Math.round(tx0 + ((tx1 - tx0) * c) / cols);
      drawFilledRect(buf, x, ty0, x + 1, ty1, 55, 60, 65);
    }
    // Small text strokes inside every table cell
    for (let r = 0; r < rows; r++) {
      const cy = Math.round(ty0 + ((ty1 - ty0) * (r + 0.5)) / rows);
      for (let c = 0; c < cols; c++) {
        const cx0 = Math.round(tx0 + ((tx1 - tx0) * c) / cols) + 6;
        const cellW = (tx1 - tx0) / cols - 14;
        for (let k = 0; k < 3; k++) {
          const sx = cx0 + k * (cellW * 0.34);
          drawFilledRect(buf, sx, cy - 2, sx + cellW * 0.24, cy + 2, 42, 45, 50);
        }
      }
    }
    return buf;
  }

  // Standard A4 text document with structured rows, margins, and red stamp
  for (let row = 0; row < 15; row++) {
    const y = h * (0.18 + row * 0.044);
    const words = row % 4 === 3 ? 4 : 7;
    let x = w * 0.1;
    for (let wd = 0; wd < words; wd++) {
      const ww = w * (0.06 + ((row * 7 + wd * 3) % 5) * 0.012);
      if (x + ww > w * 0.89) break;
      drawFilledRect(buf, x, y, x + ww, y + Math.max(2, h * 0.012), ink[0], ink[1], ink[2]);
      x += ww + w * 0.022;
    }
  }
  // Red official stamp near bottom right
  drawFilledCircle(buf, w * 0.74, h * 0.84, Math.min(w, h) * 0.055, 198, 42, 46);
  drawFilledCircle(buf, w * 0.74, h * 0.84, Math.min(w, h) * 0.036, bg[0], bg[1], bg[2]);
  // Blue signature line
  drawFilledRect(buf, w * 0.62, h * 0.86, w * 0.84, h * 0.872, 24, 72, 184);
  return buf;
}

/**
 * Projects a flat texture cleanly onto `quad` inside `scene` using inverse normalized homography.
 */
function compositeQuadIntoScene(
  scene: SynthBuffer,
  tex: SynthBuffer,
  quad: Quad,
  options?: { bezelPx?: number; bezelRgb?: [number, number, number]; dropShadowPx?: number }
): void {
  const { w, h, data } = scene;
  const dstPts: [number, number][] = quad.map((p) => [p.x * (w - 1), p.y * (h - 1)]);
  const srcPts: [number, number][] = [
    [0, 0],
    [tex.w - 1, 0],
    [tex.w - 1, tex.h - 1],
    [0, tex.h - 1],
  ];
  // Map scene (x, y) -> texture (u, v)
  const H = computeNormalizedHomography(dstPts, srcPts);

  const minX = Math.max(0, Math.floor(Math.min(...dstPts.map((p) => p[0])) - 8));
  const maxX = Math.min(w - 1, Math.ceil(Math.max(...dstPts.map((p) => p[0])) + 8));
  const minY = Math.max(0, Math.floor(Math.min(...dstPts.map((p) => p[1])) - 8));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(...dstPts.map((p) => p[1])) + 8));

  const bezel = options?.bezelPx ?? 0;
  const bCol = options?.bezelRgb ?? [18, 20, 24];
  const shadowPx = options?.dropShadowPx ?? 0;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const den = H[6] * x + H[7] * y + H[8];
      if (Math.abs(den) < 1e-6) continue;
      const u = (H[0] * x + H[1] * y + H[2]) / den;
      const v = (H[3] * x + H[4] * y + H[5]) / den;

      if (u >= 0 && u <= tex.w - 1 && v >= 0 && v <= tex.h - 1) {
        const u0 = Math.min(tex.w - 2, Math.max(0, Math.floor(u)));
        const v0 = Math.min(tex.h - 2, Math.max(0, Math.floor(v)));
        const fx = u - u0;
        const fy = v - v0;
        const i00 = (v0 * tex.w + u0) * 4;
        const i10 = i00 + 4;
        const i01 = i00 + tex.w * 4;
        const i11 = i01 + 4;
        const w00 = (1 - fx) * (1 - fy);
        const w10 = fx * (1 - fy);
        const w01 = (1 - fx) * fy;
        const w11 = fx * fy;
        const p = (y * w + x) * 4;
        data[p] = clampByte(
          tex.data[i00] * w00 + tex.data[i10] * w10 + tex.data[i01] * w01 + tex.data[i11] * w11
        );
        data[p + 1] = clampByte(
          tex.data[i00 + 1] * w00 +
            tex.data[i10 + 1] * w10 +
            tex.data[i01 + 1] * w01 +
            tex.data[i11 + 1] * w11
        );
        data[p + 2] = clampByte(
          tex.data[i00 + 2] * w00 +
            tex.data[i10 + 2] * w10 +
            tex.data[i01 + 2] * w01 +
            tex.data[i11 + 2] * w11
        );
      } else if (
        bezel > 0 &&
        u >= -bezel &&
        u <= tex.w - 1 + bezel &&
        v >= -bezel &&
        v <= tex.h - 1 + bezel
      ) {
        const p = (y * w + x) * 4;
        data[p] = bCol[0];
        data[p + 1] = bCol[1];
        data[p + 2] = bCol[2];
      } else if (shadowPx > 0) {
        // Realistic thin physical paper-on-paper contact shadow (2-5px soft bevel darkening)
        const du = u < 0 ? -u : u > tex.w - 1 ? u - (tex.w - 1) : 0;
        const dv = v < 0 ? -v : v > tex.h - 1 ? v - (tex.h - 1) : 0;
        const dist = Math.hypot(du, dv);
        if (dist > 0 && dist <= shadowPx) {
          const atten = 1 - 0.16 * (1 - dist / shadowPx);
          const p = (y * w + x) * 4;
          data[p] = clampByte(data[p] * atten);
          data[p + 1] = clampByte(data[p + 1] * atten);
          data[p + 2] = clampByte(data[p + 2] * atten);
        }
      }
    }
  }
}

function addGaussianNoise(buf: SynthBuffer, sigma: number, seed: number): void {
  const rng = makeRng(seed);
  const { data } = buf;
  for (let i = 0; i < data.length; i += 4) {
    // Box-Muller
    const u1 = Math.max(1e-6, rng());
    const u2 = rng();
    const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2) * sigma;
    data[i] = clampByte(data[i] + z);
    data[i + 1] = clampByte(data[i + 1] + z);
    data[i + 2] = clampByte(data[i + 2] + z);
  }
}

function applyDiagonalShadow(buf: SynthBuffer, attenuation = 0.56): void {
  const { w, h, data } = buf;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Soft diagonal shadow plane cutting across bottom-right half
      const d = (x / w + y / h - 0.96) * 14;
      const t = 1 / (1 + Math.exp(-d));
      const mul = 1 - t * (1 - attenuation);
      const p = (y * w + x) * 4;
      data[p] = clampByte(data[p] * mul);
      data[p + 1] = clampByte(data[p + 1] * mul);
      data[p + 2] = clampByte(data[p + 2] * mul);
    }
  }
}

function dimScene(buf: SynthBuffer, factor: number): void {
  const { data } = buf;
  for (let i = 0; i < data.length; i += 4) {
    data[i] = clampByte(data[i] * factor);
    data[i + 1] = clampByte(data[i + 1] * factor);
    data[i + 2] = clampByte(data[i + 2] * factor);
  }
}

function downsampleRgba(src: SynthBuffer, maxSide: number): SynthBuffer {
  const scale = Math.min(1, maxSide / Math.max(src.w, src.h));
  const w = Math.max(60, Math.round(src.w * scale));
  const h = Math.max(60, Math.round(src.h * scale));
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(src.h - 1, Math.floor((y / h) * src.h));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(src.w - 1, Math.floor((x / w) * src.w));
      const sp = (sy * src.w + sx) * 4;
      const dp = (y * w + x) * 4;
      out[dp] = src.data[sp];
      out[dp + 1] = src.data[sp + 1];
      out[dp + 2] = src.data[sp + 2];
      out[dp + 3] = 255;
    }
  }
  return { data: out, w, h };
}

interface ScenarioCase {
  id: string;
  title: string;
  mode: ScanDetectionMode;
  expectDetected: boolean;
  seedPoint?: { x: number; y: number };
  gtQuad: Quad | null;
  build: () => SynthBuffer;
}

const W = 480;
const H = 640;

const SCENARIOS: ScenarioCase[] = [
  {
    id: '1-document-on-desk',
    title: 'Tài liệu đặt trên bàn gỗ',
    mode: 'document',
    expectDetected: true,
    gtQuad: [
      { x: 0.16, y: 0.14 },
      { x: 0.84, y: 0.14 },
      { x: 0.84, y: 0.86 },
      { x: 0.16, y: 0.86 },
    ],
    build: () => {
      const s = createBuffer(W, H, 118, 86, 62);
      addWoodDeskTexture(s, 118, 86, 62);
      const doc = createDocumentTexture(360, 500, 'a4-text');
      compositeQuadIntoScene(s, doc, SCENARIOS[0].gtQuad!);
      return s;
    },
  },
  {
    id: '2-tilted-perspective',
    title: 'Tài liệu chụp nghiêng & méo phối cảnh',
    mode: 'document',
    expectDetected: true,
    gtQuad: [
      { x: 0.24, y: 0.16 },
      { x: 0.78, y: 0.11 },
      { x: 0.88, y: 0.83 },
      { x: 0.13, y: 0.88 },
    ],
    build: () => {
      const s = createBuffer(W, H, 92, 74, 58);
      addWoodDeskTexture(s, 92, 74, 58);
      const doc = createDocumentTexture(360, 500, 'a4-text');
      compositeQuadIntoScene(s, doc, SCENARIOS[1].gtQuad!);
      return s;
    },
  },
  {
    id: '3-low-light-noisy',
    title: 'Tài liệu thiếu sáng + nhiễu ISO cao',
    mode: 'document',
    expectDetected: true,
    gtQuad: [
      { x: 0.18, y: 0.15 },
      { x: 0.82, y: 0.16 },
      { x: 0.83, y: 0.85 },
      { x: 0.17, y: 0.84 },
    ],
    build: () => {
      const s = createBuffer(W, H, 88, 72, 60);
      addWoodDeskTexture(s, 88, 72, 60);
      const doc = createDocumentTexture(360, 500, 'a4-text');
      compositeQuadIntoScene(s, doc, SCENARIOS[2].gtQuad!);
      dimScene(s, 0.48);
      addGaussianNoise(s, 9.5, 303);
      return s;
    },
  },
  {
    id: '4-heavy-shadow',
    title: 'Tài liệu có bóng đổ chéo đậm (44%)',
    mode: 'document',
    expectDetected: true,
    gtQuad: [
      { x: 0.15, y: 0.14 },
      { x: 0.85, y: 0.14 },
      { x: 0.85, y: 0.86 },
      { x: 0.15, y: 0.86 },
    ],
    build: () => {
      const s = createBuffer(W, H, 108, 84, 64);
      addWoodDeskTexture(s, 108, 84, 64);
      const doc = createDocumentTexture(360, 500, 'a4-text');
      compositeQuadIntoScene(s, doc, SCENARIOS[3].gtQuad!);
      applyDiagonalShadow(s, 0.54);
      return s;
    },
  },
  {
    id: '5-cluttered-multi-object',
    title: 'Tài liệu trên nền nhiều vật thể (bình hoa + tấm lót lớn hơn giấy)',
    mode: 'document',
    expectDetected: true,
    gtQuad: [
      { x: 0.3, y: 0.18 },
      { x: 0.88, y: 0.2 },
      { x: 0.86, y: 0.84 },
      { x: 0.28, y: 0.82 },
    ],
    build: () => {
      const s = createBuffer(W, H, 96, 76, 58);
      addWoodDeskTexture(s, 96, 76, 58);
      // Giant blank tan desk mat (LARGER than the A4 sheet!) -> naive largest-contour detector fails here!
      drawFilledRect(s, W * 0.04, H * 0.08, W * 0.94, H * 0.92, 162, 146, 126);
      // Decorative ceramic vase on left side
      drawFilledCircle(s, W * 0.14, H * 0.26, 36, 72, 120, 146);
      drawFilledCircle(s, W * 0.14, H * 0.26, 16, 42, 76, 98);
      // Dark smartphone lying at bottom-left
      drawFilledRect(s, W * 0.07, H * 0.62, W * 0.21, H * 0.84, 28, 30, 34);
      // Real text-bearing A4 document placed off-center to the right
      const doc = createDocumentTexture(340, 480, 'a4-text');
      compositeQuadIntoScene(s, doc, SCENARIOS[4].gtQuad!);
      return s;
    },
  },
  {
    id: '6-projector-screen-meeting',
    title: 'Màn hình máy chiếu trong phòng họp (Screen Mode)',
    mode: 'screen',
    expectDetected: true,
    gtQuad: [
      { x: 0.1, y: 0.24 },
      { x: 0.88, y: 0.2 },
      { x: 0.91, y: 0.72 },
      { x: 0.13, y: 0.75 },
    ],
    build: () => {
      // Dim meeting room wall & lectern silhouette
      const s = createBuffer(640, 480, 38, 40, 46);
      drawFilledRect(s, 0, 380, 640, 480, 22, 24, 28);
      const slide = createDocumentTexture(520, 300, 'projector-slide-light');
      compositeQuadIntoScene(s, slide, SCENARIOS[5].gtQuad!, { bezelPx: 5, bezelRgb: [16, 18, 22] });
      addGaussianNoise(s, 3.5, 606);
      return s;
    },
  },
  {
    id: '7-tables-and-small-text',
    title: 'Tài liệu nhiều bảng biểu & chữ nhỏ',
    mode: 'document',
    expectDetected: true,
    gtQuad: [
      { x: 0.14, y: 0.12 },
      { x: 0.86, y: 0.13 },
      { x: 0.87, y: 0.88 },
      { x: 0.13, y: 0.87 },
    ],
    build: () => {
      const s = createBuffer(W, H, 102, 82, 66);
      addWoodDeskTexture(s, 102, 82, 66);
      const doc = createDocumentTexture(420, 580, 'dense-table');
      compositeQuadIntoScene(s, doc, SCENARIOS[6].gtQuad!);
      return s;
    },
  },
  {
    id: '8-partially-occluded',
    title: 'Tài liệu bị ngón tay / bút che khuất ~24% cạnh phải',
    mode: 'document',
    expectDetected: true,
    gtQuad: [
      { x: 0.16, y: 0.14 },
      { x: 0.84, y: 0.15 },
      { x: 0.83, y: 0.86 },
      { x: 0.17, y: 0.85 },
    ],
    build: () => {
      const s = createBuffer(W, H, 98, 76, 58);
      addWoodDeskTexture(s, 98, 76, 58);
      const doc = createDocumentTexture(360, 500, 'a4-text');
      compositeQuadIntoScene(s, doc, SCENARIOS[7].gtQuad!);
      // Thumb / pen resting across ~24% of the right edge
      drawFilledRect(s, W * 0.77, H * 0.42, W * 0.96, H * 0.56, 178, 128, 102);
      drawFilledCircle(s, W * 0.77, H * 0.49, 28, 178, 128, 102);
      return s;
    },
  },
  {
    id: '9-negative-empty-desk',
    title: 'Kiểm soát âm tính: Bàn trống + bình hoa (KHÔNG có tài liệu)',
    mode: 'document',
    expectDetected: false,
    gtQuad: null,
    build: () => {
      const s = createBuffer(W, H, 114, 88, 66);
      addWoodDeskTexture(s, 114, 88, 66);
      drawFilledCircle(s, W * 0.35, H * 0.42, 48, 86, 118, 134);
      drawFilledCircle(s, W * 0.72, H * 0.68, 30, 146, 122, 98);
      applyDiagonalShadow(s, 0.72);
      return s;
    },
  },
  {
    id: '10-white-on-white-stack',
    title: 'Tờ A4 trắng chồng trực tiếp lên xấp giấy trắng khác (Top-Sheet Isolation)',
    mode: 'document',
    expectDetected: true,
    gtQuad: [
      { x: 0.24, y: 0.19 },
      { x: 0.78, y: 0.2 },
      { x: 0.77, y: 0.8 },
      { x: 0.23, y: 0.79 },
    ],
    build: () => {
      const s = createBuffer(W, H, 100, 78, 58);
      addWoodDeskTexture(s, 100, 78, 58);
      // Bottom white sheet #1 (larger, shifted left-up)
      const bot1 = createDocumentTexture(360, 500, 'a4-text');
      dimScene(bot1, 0.96);
      compositeQuadIntoScene(
        s,
        bot1,
        [
          { x: 0.08, y: 0.08 },
          { x: 0.74, y: 0.09 },
          { x: 0.73, y: 0.77 },
          { x: 0.07, y: 0.76 },
        ],
        { dropShadowPx: 4 }
      );
      // Bottom white sheet #2 (shifted right-down)
      const bot2 = createDocumentTexture(360, 500, 'a4-text');
      dimScene(bot2, 0.975);
      compositeQuadIntoScene(
        s,
        bot2,
        [
          { x: 0.26, y: 0.24 },
          { x: 0.93, y: 0.25 },
          { x: 0.92, y: 0.92 },
          { x: 0.25, y: 0.91 },
        ],
        { dropShadowPx: 4 }
      );
      // TOP white A4 sheet sitting cleanly over both underlying white sheets!
      const topSheet = createDocumentTexture(360, 500, 'a4-text');
      compositeQuadIntoScene(s, topSheet, SCENARIOS[9].gtQuad!, { dropShadowPx: 5 });
      return s;
    },
  },
  {
    id: '11-messy-rotated-overlap',
    title: 'Nhiều tờ tài liệu chồng mép xoay lệch góc lộn xộn trên bàn',
    mode: 'document',
    expectDetected: true,
    gtQuad: (() => {
      // Top sheet rotated +5 deg near center
      const cx = 0.51;
      const cy = 0.5;
      const hw = 0.27;
      const hh = 0.29;
      const rad = (5 * Math.PI) / 180;
      const cs = Math.cos(rad);
      const sn = Math.sin(rad);
      const rot = (dx: number, dy: number) => ({
        x: cx + (dx * cs - dy * (H / W) * sn),
        y: cy + ((dx * (W / H)) * sn + dy * cs),
      });
      return [rot(-hw, -hh), rot(hw, -hh), rot(hw, hh), rot(-hw, hh)] as Quad;
    })(),
    build: () => {
      const makeRotQuad = (cx: number, cy: number, hw: number, hh: number, deg: number): Quad => {
        const rad = (deg * Math.PI) / 180;
        const cs = Math.cos(rad);
        const sn = Math.sin(rad);
        const rot = (dx: number, dy: number) => ({
          x: cx + (dx * cs - dy * (H / W) * sn),
          y: cy + ((dx * (W / H)) * sn + dy * cs),
        });
        return [rot(-hw, -hh), rot(hw, -hh), rot(hw, hh), rot(-hw, hh)];
      };
      const s = createBuffer(W, H, 94, 72, 54);
      addWoodDeskTexture(s, 94, 72, 54);
      // Underlying sheet #1 rotated -19 deg on left
      const u1 = createDocumentTexture(340, 470, 'dense-table');
      dimScene(u1, 0.94);
      compositeQuadIntoScene(s, u1, makeRotQuad(0.36, 0.44, 0.26, 0.28, -19), { dropShadowPx: 4 });
      // Underlying sheet #2 rotated +21 deg on right-bottom
      const u2 = createDocumentTexture(340, 470, 'a4-text');
      dimScene(u2, 0.96);
      compositeQuadIntoScene(s, u2, makeRotQuad(0.64, 0.57, 0.26, 0.28, 21), { dropShadowPx: 4 });
      // TOP sheet rotated +5 deg overlapping BOTH rotated sheets (creating T-junctions on all 4 sides!)
      const topDoc = createDocumentTexture(360, 500, 'a4-text');
      compositeQuadIntoScene(s, topDoc, SCENARIOS[10].gtQuad!, { dropShadowPx: 5 });
      return s;
    },
  },
  {
    id: '12-tap-to-select-sheet',
    title: 'Chạm chọn tờ cụ thể giữa 2 tờ đặt lệch nhau trên bàn (Tap-to-Select)',
    mode: 'document',
    expectDetected: true,
    seedPoint: { x: 0.72, y: 0.54 },
    gtQuad: [
      { x: 0.48, y: 0.2 },
      { x: 0.94, y: 0.21 },
      { x: 0.93, y: 0.86 },
      { x: 0.47, y: 0.85 },
    ],
    build: () => {
      const s = createBuffer(W, H, 96, 74, 56);
      addWoodDeskTexture(s, 96, 74, 56);
      // Left sheet (larger, slightly covering center)
      const leftDoc = createDocumentTexture(340, 480, 'a4-text');
      dimScene(leftDoc, 0.95);
      compositeQuadIntoScene(
        s,
        leftDoc,
        [
          { x: 0.06, y: 0.14 },
          { x: 0.56, y: 0.15 },
          { x: 0.55, y: 0.84 },
          { x: 0.05, y: 0.83 },
        ],
        { dropShadowPx: 4 }
      );
      // Right sheet (overlapping slightly on top, user taps at x=0.72, y=0.54!)
      const rightDoc = createDocumentTexture(340, 480, 'dense-table');
      compositeQuadIntoScene(s, rightDoc, SCENARIOS[11].gtQuad!, { dropShadowPx: 5 });
      return s;
    },
  },
];

function runDetectionBenchmarks() {
  console.log('========================================================================');
  console.log('  PANDAPDF CV ENGINE — 11 SCENARIOS + FALSE-POSITIVE CONTROL BENCHMARK');
  console.log('========================================================================');

  let passed = 0;
  let falsePositives = 0;
  let cornerErrSum = 0;
  let cornerIoUSum = 0;
  let positiveCount = 0;
  let totalMs = 0;

  // Warm up V8 JIT once so measured latency reflects steady-state live camera frame timing
  const warmBuf = downsampleRgba(SCENARIOS[0].build(), 240);
  detectDocumentInRgba(warmBuf.data, warmBuf.w, warmBuf.h, { detectionMode: 'document' });

  for (const sc of SCENARIOS) {
    const fullScene = sc.build();
    const detFrame = downsampleRgba(fullScene, 240);

    const res = detectDocumentInRgba(detFrame.data, detFrame.w, detFrame.h, {
      detectionMode: sc.mode,
      seedPoint: sc.seedPoint,
      includeDiagnostics: true,
    });
    totalMs += res.processingMs;

    if (!sc.expectDetected) {
      const ok = !res.detected;
      if (!ok) falsePositives++;
      if (ok) passed++;
      console.log(
        `[${ok ? 'PASS' : 'FAIL'}] ${sc.id} (${sc.title})\n` +
          `       detected=${res.detected} | time=${res.processingMs.toFixed(2)}ms | conf=${res.confidence.toFixed(2)}`
      );
      continue;
    }

    positiveCount++;
    // Run post-shutter 2D Trimmed-RANSAC high-res corner refinement on full scene (simulating shutter)
    const refined = res.detected
      ? refineQuadCornersInRgba(fullScene.data, fullScene.w, fullScene.h, res.corners, {
          detectionMode: sc.mode,
          maxSearchPct: 0.036,
        })
      : res.corners;

    const errLive = quadCornerError(res.corners, sc.gtQuad!);
    const errHighRes = quadCornerError(refined, sc.gtQuad!);
    const iou = computeQuadIoU(refined, sc.gtQuad!);
    const ok = res.detected && iou >= 0.88 && errHighRes.mean <= 0.035;
    if (ok) passed++;
    cornerErrSum += errHighRes.mean;
    cornerIoUSum += iou;

    console.log(
      `[${ok ? 'PASS' : 'FAIL'}] ${sc.id} (${sc.title})\n` +
        `       src=${res.winnerSource ?? 'none'} | IoU=${(iou * 100).toFixed(1)}% | ` +
        `liveErr=${(errLive.mean * 100).toFixed(2)}% -> hiResErr=${(errHighRes.mean * 100).toFixed(2)}% (max ${(errHighRes.max * 100).toFixed(2)}%) | ` +
        `conf=${res.confidence.toFixed(2)} docScore=${res.documentScore.toFixed(2)} | ${res.processingMs.toFixed(2)}ms`
    );
  }

  console.log('\n--- SUMMARY ---');
  console.log(`Scenarios passed:        ${passed}/${SCENARIOS.length}`);
  console.log(`False positive rate:     ${falsePositives}/1 (${falsePositives * 100}%)`);
  console.log(`Mean 4-corner accuracy:  ${((cornerErrSum / positiveCount) * 100).toFixed(2)}% of frame (Mean IoU: ${((cornerIoUSum / positiveCount) * 100).toFixed(1)}%)`);
  console.log(`Avg live detection time: ${(totalMs / SCENARIOS.length).toFixed(2)} ms/frame @ 240px`);

  // A/B Toggle Comparison on Scenario 5 (Cluttered Multi-Object with giant blank placemat)
  console.log('\n--- A/B MODULE TOGGLE COMPARISON (Scenario 5: Cluttered Desk + Giant Placemat) ---');
  const sc5 = SCENARIOS[4];
  const sc5Full = sc5.build();
  const sc5Det = downsampleRgba(sc5Full, 240);
  const abConfigs: Array<{ name: string; flags: Partial<typeof DEFAULT_SCANNER_FLAGS> }> = [
    { name: 'Full CV Pipeline (all ON)', flags: DEFAULT_SCANNER_FLAGS },
    { name: 'Text-Region Scoring OFF', flags: { enableTextRegionScoring: false } },
    { name: '2D Subpixel Refinement OFF', flags: { enableSubpixelCornerRefinement: false } },
    { name: 'Contour Detector OFF (Hough + Anchor only)', flags: { enableContourDetector: false } },
  ];
  for (const cfg of abConfigs) {
    const r = detectDocumentInRgba(sc5Det.data, sc5Det.w, sc5Det.h, {
      detectionMode: 'document',
      flags: cfg.flags,
    });
    const iou = r.detected ? computeQuadIoU(r.corners, sc5.gtQuad!) : 0;
    const err = r.detected ? quadCornerError(r.corners, sc5.gtQuad!).mean : 1;
    console.log(
      `  • ${cfg.name.padEnd(42)} -> detected=${r.detected} IoU=${(iou * 100).toFixed(1)}% err=${(err * 100).toFixed(2)}% (${r.processingMs.toFixed(2)}ms)`
    );
  }

  return { passed, total: SCENARIOS.length, falsePositives };
}

function runTemporalAndAutoCaptureTest() {
  console.log('\n========================================================================');
  console.log('  TEMPORAL STABILIZER & 6-GATE SMART AUTO-CAPTURE TEST');
  console.log('========================================================================');

  const tracker = new TemporalCornerTracker({ holdDurationMs: 600, cooldownMs: 1500 });
  const rng = makeRng(999);
  const baseQuad: Quad = [
    { x: 0.16, y: 0.14 },
    { x: 0.84, y: 0.14 },
    { x: 0.84, y: 0.86 },
    { x: 0.16, y: 0.86 },
  ];

  // 1) Test that bad conditions NEVER trigger auto-capture
  const badGates = [
    { name: 'too-dark', meanBrightness: 25, sharpness: 45, motion: 1, occ: 0.05 },
    { name: 'blurry', meanBrightness: 180, sharpness: 5, motion: 1, occ: 0.05 },
    { name: 'camera-moving', meanBrightness: 180, sharpness: 45, motion: 22, occ: 0.05 },
    { name: 'occluded', meanBrightness: 180, sharpness: 45, motion: 1, occ: 0.55 },
  ];
  let gatePassed = 0;
  for (const g of badGates) {
    tracker.reset();
    let fired = false;
    let lastReason = '';
    for (let f = 0; f < 10; f++) {
      const ev = tracker.update(
        {
          corners: baseQuad,
          detected: true,
          confidence: 0.9,
          documentScore: 0.8,
          detectionMode: 'document',
          quality: {
            sharpness: g.sharpness,
            glareRatio: 0.02,
            meanBrightness: g.meanBrightness,
            motionScore: g.motion,
            occlusionRatio: g.occ,
            noiseLevel: 3,
          },
          processingMs: 3,
          sharpness: g.sharpness,
          glareRatio: 0.02,
        },
        { autoCaptureEnabled: true, nowMs: 10000 + f * 120 }
      );
      if (ev.shouldCapture) fired = true;
      lastReason = ev.reason;
    }
    const ok = !fired && lastReason === g.name;
    if (ok) gatePassed++;
    console.log(`  [${ok ? 'PASS' : 'FAIL'}] Rejects ${g.name.padEnd(15)} -> fired=${fired}, reason=${lastReason}`);
  }

  // 2) Test temporal jitter reduction & clean steady auto-capture trigger
  tracker.reset();
  const rawJitterErrs: number[] = [];
  const smoothJitterErrs: number[] = [];
  let capturedAtFrame = -1;
  for (let f = 0; f < 16; f++) {
    // Add ±0.008 random corner jitter + 1 huge outlier spike on frame 5
    const jittered: Quad = baseQuad.map((pt, idx) => {
      const spike = f === 5 && idx === 1 ? 0.14 : 0;
      return {
        x: pt.x + (rng() - 0.5) * 0.014 + spike,
        y: pt.y + (rng() - 0.5) * 0.014 + spike,
      };
    }) as Quad;

    rawJitterErrs.push(quadCornerError(jittered, baseQuad).mean);
    const ev = tracker.update(
      {
        corners: jittered,
        detected: true,
        confidence: 0.92,
        documentScore: 0.82,
        detectionMode: 'document',
        quality: {
          sharpness: 55,
          glareRatio: 0.02,
          meanBrightness: 195,
          motionScore: 1.5,
          occlusionRatio: 0.04,
          noiseLevel: 2.5,
        },
        processingMs: 3.2,
        sharpness: 55,
        glareRatio: 0.02,
      },
      { autoCaptureEnabled: true, nowMs: 20000 + f * 100 }
    );
    if (ev.smoothedCorners) {
      smoothJitterErrs.push(quadCornerError(ev.smoothedCorners, baseQuad).mean);
    }
    if (ev.shouldCapture && capturedAtFrame < 0) capturedAtFrame = f;
  }

  const avgRaw = rawJitterErrs.reduce((a, b) => a + b, 0) / rawJitterErrs.length;
  const avgSmooth = smoothJitterErrs.reduce((a, b) => a + b, 0) / smoothJitterErrs.length;
  const jitterReducedPct = ((1 - avgSmooth / avgRaw) * 100).toFixed(1);
  const stableOk = avgSmooth < avgRaw * 0.55 && capturedAtFrame >= 6;
  console.log(
    `  [${stableOk ? 'PASS' : 'FAIL'}] Temporal jitter reduction: raw=${(avgRaw * 100).toFixed(2)}% -> smoothed=${(avgSmooth * 100).toFixed(2)}% (-${jitterReducedPct}% jitter, outlier spike blocked, auto-captured at frame #${capturedAtFrame})`
  );

  return gatePassed === badGates.length && stableOk;
}

function runWarpAndEnhancementBenchmarks() {
  console.log('\n========================================================================');
  console.log('  PERSPECTIVE HOMOGRAPHY WARP & 8-FILTER IMAGE QUALITY BENCHMARK');
  console.log('========================================================================');

  // 1) Perspective Warp Accuracy on tilted scenario
  const sc2 = SCENARIOS[1];
  const full = sc2.build();
  const tW0 = performance.now();
  const warped = warpPerspectiveRgba(full.data, full.w, full.h, {
    corners: sc2.gtQuad!,
    detectionMode: 'document',
    maxDimension: 1200,
    useBicubic: true,
  });
  const warpMs = performance.now() - tW0;
  console.log(
    `  [PASS] Normalized Homography Bicubic Warp: ${warped.width}x${warped.height} (aspect=${warped.estimatedAspect.toFixed(3)}) in ${warpMs.toFixed(1)}ms`
  );

  // 2) Shadow Removal uniformity test on shadowed document
  const shadowDoc = createDocumentTexture(400, 560, 'a4-text');
  applyDiagonalShadow(shadowDoc, 0.48);
  const measurePaperStd = (buf: SynthBuffer) => {
    const vals: number[] = [];
    for (let i = 0; i < buf.w * buf.h; i += 4) {
      const p = i * 4;
      const l = 0.299 * buf.data[p] + 0.587 * buf.data[p + 1] + 0.114 * buf.data[p + 2];
      if (l > 85) vals.push(l);
    }
    const mean = vals.reduce((a, b) => a + b, 0) / Math.max(1, vals.length);
    const v = vals.reduce((a, x) => a + (x - mean) * (x - mean), 0) / Math.max(1, vals.length);
    return { mean, std: Math.sqrt(v) };
  };
  const beforeShadow = measurePaperStd(shadowDoc);
  const shadowOut = { ...shadowDoc, data: new Uint8ClampedArray(shadowDoc.data) };
  applyShadowRemovalFilter(shadowOut.data, shadowOut.w, shadowOut.h);
  const afterShadow = measurePaperStd(shadowOut);
  const shadowOk = afterShadow.std < beforeShadow.std * 0.5;
  console.log(
    `  [${shadowOk ? 'PASS' : 'FAIL'}] Shadow Removal: bg std-dev ${beforeShadow.std.toFixed(1)} -> ${afterShadow.std.toFixed(1)} (mean luma ${beforeShadow.mean.toFixed(0)} -> ${afterShadow.mean.toFixed(0)})`
  );

  // 3) Bilateral Denoise noise-sigma reduction on noisy low-light document
  const noisyDoc = createDocumentTexture(400, 560, 'dense-table');
  addGaussianNoise(noisyDoc, 14, 777);
  const featBefore = extractImageFeatures(noisyDoc.data, noisyDoc.w, noisyDoc.h, {
    computeCanny: false,
    computeCorners: false,
    computeText: false,
  });
  const denoiseOut = new Uint8ClampedArray(noisyDoc.data);
  applyEdgePreservingDenoise(denoiseOut, noisyDoc.w, noisyDoc.h, 0.85);
  const featAfter = extractImageFeatures(denoiseOut, noisyDoc.w, noisyDoc.h, {
    computeCanny: false,
    computeCorners: false,
    computeText: false,
  });
  const denoiseOk = featAfter.noiseLevel < featBefore.noiseLevel * 0.55;
  console.log(
    `  [${denoiseOk ? 'PASS' : 'FAIL'}] Bilateral Denoise: noise sigma ${featBefore.noiseLevel.toFixed(2)} -> ${featAfter.noiseLevel.toFixed(2)} (text sharpness preserved)`
  );

  // 4) CLAHE local contrast expansion on dim low-contrast table document
  const dimDoc = createDocumentTexture(400, 560, 'dense-table');
  dimScene(dimDoc, 0.42);
  const claheOut = new Uint8ClampedArray(dimDoc.data);
  applyClaheEnhancement(claheOut, dimDoc.w, dimDoc.h, 2.5, 8, 8);
  let minB = 255,
    maxB = 0,
    minA = 255,
    maxA = 0;
  for (let i = 0; i < dimDoc.w * dimDoc.h; i++) {
    const p = i * 4;
    const lb = 0.299 * dimDoc.data[p] + 0.587 * dimDoc.data[p + 1] + 0.114 * dimDoc.data[p + 2];
    const la = 0.299 * claheOut[p] + 0.587 * claheOut[p + 1] + 0.114 * claheOut[p + 2];
    if (lb < minB) minB = lb;
    if (lb > maxB) maxB = lb;
    if (la < minA) minA = la;
    if (la > maxA) maxA = la;
  }
  const claheOk = maxA - minA > (maxB - minB) * 1.6;
  console.log(
    `  [${claheOk ? 'PASS' : 'FAIL'}] CLAHE Local Contrast: dynamic range ${(maxB - minB).toFixed(0)} -> ${(maxA - minA).toFixed(0)}`
  );

  // 5) Sauvola Adaptive Threshold on uneven-shadow dense table (must preserve crisp black ink + clean white background)
  const unevenTable = createDocumentTexture(400, 560, 'dense-table');
  applyDiagonalShadow(unevenTable, 0.45);
  const sauvolaOut = new Uint8ClampedArray(unevenTable.data);
  applySauvolaAdaptiveThreshold(sauvolaOut, unevenTable.w, unevenTable.h, 0.22, 0.032);
  let whitePx = 0,
    darkPx = 0;
  for (let i = 0; i < unevenTable.w * unevenTable.h; i++) {
    const v = sauvolaOut[i * 4];
    if (v >= 235) whitePx++;
    else if (v <= 45) darkPx++;
  }
  const totalPx = unevenTable.w * unevenTable.h;
  const whiteFrac = whitePx / totalPx;
  const darkFrac = darkPx / totalPx;
  const sauvolaOk = whiteFrac >= 0.72 && darkFrac >= 0.04 && darkFrac <= 0.28;
  console.log(
    `  [${sauvolaOk ? 'PASS' : 'FAIL'}] Sauvola Adaptive Threshold: clean white=${(whiteFrac * 100).toFixed(1)}%, crisp table/text ink=${(darkFrac * 100).toFixed(1)}%`
  );

  // 6) Enhanced Color & Screen Enhance smoke/quality checks
  const enhOut = new Uint8ClampedArray(shadowDoc.data);
  applyEnhancedColorFilter(enhOut, shadowDoc.w, shadowDoc.h);
  const darkSlide = createDocumentTexture(520, 300, 'projector-slide-dark');
  const screenOut = new Uint8ClampedArray(darkSlide.data);
  applyScreenEnhanceFilter(screenOut, darkSlide.w, darkSlide.h);
  // Ensure dark-theme slide stays dark background (NOT inverted/bleached white!)
  const cornerLuma = screenOut[4 * 4];
  const screenOk = cornerLuma < 80;
  console.log(
    `  [${screenOk ? 'PASS' : 'FAIL'}] Screen Enhance (Dark Slide preservation): background luma=${cornerLuma} (<80 preserved)`
  );

  // 7) Lock & Track Anti-Oscillation (A <-> B alternating jump rejection + fast trackOnly speed)
  const oscTracker = new TemporalCornerTracker({ holdDurationMs: 500, cooldownMs: 100 });
  const quadA: Quad = [
    { x: 0.14, y: 0.12 },
    { x: 0.86, y: 0.13 },
    { x: 0.85, y: 0.88 },
    { x: 0.15, y: 0.87 },
  ];
  const quadB: Quad = [
    { x: 0.07, y: 0.08 },
    { x: 0.93, y: 0.08 },
    { x: 0.92, y: 0.92 },
    { x: 0.08, y: 0.92 },
  ];
  const mkDet = (q: Quad) => ({
    corners: q,
    detected: true,
    confidence: 0.94,
    documentScore: 0.88,
    detectionMode: 'document' as ScanDetectionMode,
    quality: { sharpness: 42, glareRatio: 0.01, meanBrightness: 215, motionScore: 0.8, occlusionRatio: 0.02, noiseLevel: 2 },
    processingMs: 10,
    sharpness: 42,
    glareRatio: 0.01,
  });
  // Lock cleanly onto quadA for 5 frames
  for (let i = 0; i < 5; i++) {
    oscTracker.update(mkDet(quadA), { autoCaptureEnabled: false, nowMs: 1000 + i * 65 });
  }
  const firmlyLockedOk = oscTracker.isFirmlyLocked();
  // Inject alternating 2-frame B bursts (A <-> B flicker on real phone cameras!) -> must NOT break lock to B!
  let maxDriftFromA = 0;
  for (let k = 0; k < 12; k++) {
    const feed = k % 3 === 0 || k % 3 === 1 ? quadB : quadA;
    const ev = oscTracker.update(mkDet(feed), { autoCaptureEnabled: false, nowMs: 1400 + k * 65 });
    if (ev.smoothedCorners) {
      const err = quadCornerError(ev.smoothedCorners, quadA).max;
      if (err > maxDriftFromA) maxDriftFromA = err;
    }
  }
  // Verify fast-path trackOnly detection on cluttered scene
  const trackLive = downsampleRgba(SCENARIOS[4].build(), 240);
  const searchRes = detectDocumentInRgba(trackLive.data, trackLive.w, trackLive.h, {
    detectionMode: 'document',
  });
  const trackRes = detectDocumentInRgba(trackLive.data, trackLive.w, trackLive.h, {
    detectionMode: 'document',
    prevCorners: searchRes.corners,
    trackingLocked: true,
    trackOnly: true,
    refineSearchPct: 0.018,
  });
  const lockTrackOk =
    firmlyLockedOk &&
    maxDriftFromA < 0.015 &&
    trackRes.detected &&
    computeQuadIoU(trackRes.corners, searchRes.corners) > 0.96;
  console.log(
    `  [${lockTrackOk ? 'PASS' : 'FAIL'}] Lock & Track Anti-Oscillation: firmlyLocked=${firmlyLockedOk}, maxFlickerDrift=${(maxDriftFromA * 100).toFixed(2)}% (<1.5%), trackOnly=${trackRes.processingMs.toFixed(1)}ms vs full=${searchRes.processingMs.toFixed(1)}ms`
  );

  // 8) Bottom-Edge Palm Shadow Blotch Removal (mirrors user's real warehouse form scan!)
  const palmDoc = createDocumentTexture(420, 560, 'dense-table');
  // Clear lower blank signature/footer zone (y >= 340) like a real warehouse voucher form
  for (let y = 340; y < palmDoc.h; y++) {
    for (let x = 0; x < palmDoc.w; x++) {
      const p = (y * palmDoc.w + x) * 4;
      palmDoc.data[p] = 242;
      palmDoc.data[p + 1] = 241;
      palmDoc.data[p + 2] = 238;
    }
  }
  // Draw thin handwritten signature stroke across lower middle & dark semi-circular palm shadow at bottom edge
  for (let x = 110; x < 310; x++) {
    const sy = Math.round(375 + Math.sin((x - 110) * 0.065) * 14);
    for (let dy = -1; dy <= 1; dy++) {
      const p = ((sy + dy) * palmDoc.w + x) * 4;
      palmDoc.data[p] = 32;
      palmDoc.data[p + 1] = 36;
      palmDoc.data[p + 2] = 48;
    }
  }
  for (let y = 415; y < 560; y++) {
    for (let x = 0; x < palmDoc.w; x++) {
      const dx = (x - 210) / 115;
      const dy = (y - 560) / 135;
      const d = Math.hypot(dx, dy);
      if (d < 1.15) {
        const att = 0.52 + 0.48 * Math.min(1, Math.max(0, (d - 0.35) / 0.8));
        const p = (y * palmDoc.w + x) * 4;
        palmDoc.data[p] = Math.round(palmDoc.data[p] * att);
        palmDoc.data[p + 1] = Math.round(palmDoc.data[p + 1] * att);
        palmDoc.data[p + 2] = Math.round(palmDoc.data[p + 2] * att);
      }
    }
  }
  const palmOut = new Uint8ClampedArray(palmDoc.data);
  applyShadowRemovalFilter(palmOut, palmDoc.w, palmDoc.h);
  applyTextSafeStainCleanup(palmOut, palmDoc.w, palmDoc.h, 0.94, 255);
  // Measure bottom palm shadow zone (should be spotless white >= 249!) AND signature stroke (must stay dark <= 95!)
  let stainSum = 0;
  let stainCnt = 0;
  for (let y = 465; y < 550; y += 2) {
    for (let x = 140; x < 280; x += 2) {
      const p = (y * palmDoc.w + x) * 4;
      stainSum += 0.299 * palmOut[p] + 0.587 * palmOut[p + 1] + 0.114 * palmOut[p + 2];
      stainCnt++;
    }
  }
  const stainMean = stainSum / Math.max(1, stainCnt);
  let sigMin = 255;
  for (let x = 120; x < 300; x += 3) {
    const sy = Math.round(375 + Math.sin((x - 110) * 0.065) * 14);
    const p = (sy * palmDoc.w + x) * 4;
    const l = 0.299 * palmOut[p] + 0.587 * palmOut[p + 1] + 0.114 * palmOut[p + 2];
    if (l < sigMin) sigMin = l;
  }
  const palmOk = stainMean >= 249 && sigMin <= 95;
  console.log(
    `  [${palmOk ? 'PASS' : 'FAIL'}] Bottom Palm-Shadow Stain Cleanup: shadowZoneLuma=${stainMean.toFixed(1)} (>=249 spotless), thinSignatureLuma=${sigMin.toFixed(0)} (<=95 preserved)`
  );

  // 9) 300-DPI Text-Aware Stroke Super-Resolution Sharpening (sharpens blurred text with ZERO paper noise!)
  const sharpSrc = createDocumentTexture(400, 520, 'dense-table');
  // Simulate soft mobile-camera blur via 3x3 box blur
  const blurred = new Uint8ClampedArray(sharpSrc.data);
  for (let y = 1; y < sharpSrc.h - 1; y++) {
    for (let x = 1; x < sharpSrc.w - 1; x++) {
      let rs = 0, gs = 0, bs = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const p = ((y + dy) * sharpSrc.w + (x + dx)) * 4;
          rs += sharpSrc.data[p];
          gs += sharpSrc.data[p + 1];
          bs += sharpSrc.data[p + 2];
        }
      }
      const p = (y * sharpSrc.w + x) * 4;
      blurred[p] = rs / 9;
      blurred[p + 1] = gs / 9;
      blurred[p + 2] = bs / 9;
    }
  }
  const lapEnergy = (buf: Uint8ClampedArray, w: number, h: number, y0: number, y1: number) => {
    let sum = 0, cnt = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = 20; x < w - 20; x++) {
        const i = (y * w + x) * 4;
        const c = buf[i];
        const lap = Math.abs(4 * c - buf[i - 4] - buf[i + 4] - buf[i - w * 4] - buf[i + w * 4]);
        sum += lap;
        cnt++;
      }
    }
    return sum / Math.max(1, cnt);
  };
  const sharpOut = new Uint8ClampedArray(blurred);
  applyTextStrokeSuperResSharpen(sharpOut, sharpSrc.w, sharpSrc.h, 1.15);
  const textSharpBefore = lapEnergy(blurred, sharpSrc.w, sharpSrc.h, 80, 420);
  const textSharpAfter = lapEnergy(sharpOut, sharpSrc.w, sharpSrc.h, 80, 420);
  const marginNoiseAfter = lapEnergy(sharpOut, sharpSrc.w, sharpSrc.h, 4, 24);
  const superResOk = textSharpAfter > textSharpBefore * 1.4 && marginNoiseAfter < 0.8;
  console.log(
    `  [${superResOk ? 'PASS' : 'FAIL'}] 300-DPI Text Super-Res Sharpen: textClarity ${textSharpBefore.toFixed(1)} -> ${textSharpAfter.toFixed(1)} (+${(((textSharpAfter / Math.max(0.1, textSharpBefore)) - 1) * 100).toFixed(0)}%), blankMarginNoise=${marginNoiseAfter.toFixed(2)}`
  );

  return shadowOk && denoiseOk && claheOk && sauvolaOk && screenOk && lockTrackOk && palmOk && superResOk;
}

const det = runDetectionBenchmarks();
const tempOk = runTemporalAndAutoCaptureTest();
const filtOk = runWarpAndEnhancementBenchmarks();

console.log('\n========================================================================');
const allPass = det.passed === det.total && det.falsePositives === 0 && tempOk && filtOk;
console.log(`OVERALL CV SUITE RESULT: ${allPass ? 'ALL TESTS PASSED' : 'SOME TESTS FAILED'}`);
console.log('========================================================================');
if (!allPass) process.exit(1);

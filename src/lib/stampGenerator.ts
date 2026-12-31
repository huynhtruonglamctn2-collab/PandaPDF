export type SignatureInkTint = 'original' | 'blue' | 'black' | 'red';

export type OfficeStampPresetId =
  | 'approved'
  | 'certified-copy'
  | 'urgent'
  | 'paid'
  | 'confidential'
  | 'original'
  | 'custom';

export interface OfficeStampConfig {
  presetId: OfficeStampPresetId;
  text: string;
  subText?: string;
  includeDate: boolean;
  shape: 'rect' | 'round';
  color: string;
  tiltDeg?: number;
}

export const OFFICE_STAMP_PRESETS: {
  id: Exclude<OfficeStampPresetId, 'custom'>;
  label: string;
  defaultText: string;
  defaultSubText: string;
  defaultColor: string;
  defaultShape: 'rect' | 'round';
}[] = [
  {
    id: 'approved',
    label: 'ĐÃ DUYỆT',
    defaultText: 'ĐÃ DUYỆT',
    defaultSubText: 'APPROVED',
    defaultColor: '#15803D',
    defaultShape: 'rect',
  },
  {
    id: 'certified-copy',
    label: 'SAO Y BẢN CHÍNH',
    defaultText: 'SAO Y BẢN CHÍNH',
    defaultSubText: 'CERTIFIED COPY',
    defaultColor: '#B91C1C',
    defaultShape: 'rect',
  },
  {
    id: 'urgent',
    label: 'KHẨN',
    defaultText: 'HỎA TỐC / KHẨN',
    defaultSubText: 'URGENT',
    defaultColor: '#DC2626',
    defaultShape: 'rect',
  },
  {
    id: 'paid',
    label: 'ĐÃ THANH TOÁN',
    defaultText: 'ĐÃ THANH TOÁN',
    defaultSubText: 'PAID',
    defaultColor: '#1D4ED8',
    defaultShape: 'rect',
  },
  {
    id: 'confidential',
    label: 'MẬT',
    defaultText: 'TÀI LIỆU MẬT',
    defaultSubText: 'CONFIDENTIAL',
    defaultColor: '#B91C1C',
    defaultShape: 'round',
  },
  {
    id: 'original',
    label: 'BẢN GỐC',
    defaultText: 'BẢN GỐC',
    defaultSubText: 'ORIGINAL',
    defaultColor: '#1D4ED8',
    defaultShape: 'round',
  },
];

export function formatTodayStampVi(): string {
  const d = new Date();
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

/**
 * Adaptive Local-Background Transparent Signature Extractor:
 * Handles unevenly lit photos of handwritten signatures on white/yellowed paper!
 * 1) Estimates a smooth local 8x6 paper illumination grid (90th percentile per cell) so palm shadows
 *    or warm desk lamps NEVER leave dirty gray blocks around the signature!
 * 2) Divides out the local paper illumination -> maps clean paper to pure alpha=0 and crisp pen ink to rich alpha=255.
 * 3) Optionally re-tints the extracted ink to Blue Ballpoint, Deep Laser Black, or Official Stamp Red.
 * 4) Auto-crops transparent borders tightly.
 */
export function extractTransparentSignaturePro(
  img: HTMLImageElement,
  options: {
    removeWhiteBg: boolean;
    threshold: number; // 150..245 (higher removes more faint paper gray)
    boostInk: boolean;
    tint?: SignatureInkTint;
  }
): string {
  const maxDim = 1080;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = w;
  srcCanvas.height = h;
  const ctx = srcCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return img.src;

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, w, h);
  ctx.drawImage(img, 0, 0, w, h);

  const imgData = ctx.getImageData(0, 0, w, h);
  const d = imgData.data;

  // Build local paper background field (10x8 cells) when removing paper background
  const gw = Math.max(4, Math.min(12, Math.round(w / 72)));
  const gh = Math.max(4, Math.min(10, Math.round(h / 72)));
  const bgR = new Float32Array(gw * gh);
  const bgG = new Float32Array(gw * gh);
  const bgB = new Float32Array(gw * gh);

  if (options.removeWhiteBg) {
    const cellW = w / gw;
    const cellH = h / gh;
    const histR = new Int32Array(256);
    const histG = new Int32Array(256);
    const histB = new Int32Array(256);
    const pickPct = (hist: Int32Array, total: number, q: number): number => {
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
        let cnt = 0;
        const stepX = Math.max(1, Math.floor((x1 - x0) / 14));
        const stepY = Math.max(1, Math.floor((y1 - y0) / 14));
        for (let y = y0; y < y1; y += stepY) {
          const row = y * w;
          for (let x = x0; x < x1; x += stepX) {
            const p = (row + x) * 4;
            if (d[p + 3] < 20) continue;
            histR[d[p]]++;
            histG[d[p + 1]]++;
            histB[d[p + 2]]++;
            cnt++;
          }
        }
        const idx = gy * gw + gx;
        if (cnt > 4) {
          bgR[idx] = Math.max(48, pickPct(histR, cnt, 0.88));
          bgG[idx] = Math.max(48, pickPct(histG, cnt, 0.88));
          bgB[idx] = Math.max(48, pickPct(histB, cnt, 0.88));
        } else {
          bgR[idx] = bgG[idx] = bgB[idx] = 250;
        }
      }
    }
  }

  const sampleGrid = (grid: Float32Array, nx: number, ny: number): number => {
    const gx = Math.max(0, Math.min(gw - 1.001, nx * gw - 0.5));
    const gy = Math.max(0, Math.min(gh - 1.001, ny * gh - 0.5));
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const x1 = Math.min(gw - 1, x0 + 1);
    const y1 = Math.min(gh - 1, y0 + 1);
    const fx = gx - x0;
    const fy = gy - y0;
    return (
      grid[y0 * gw + x0] * (1 - fx) * (1 - fy) +
      grid[y0 * gw + x1] * fx * (1 - fy) +
      grid[y1 * gw + x0] * (1 - fx) * fy +
      grid[y1 * gw + x1] * fx * fy
    );
  };

  const thr = options.threshold;
  const feather = 30;
  const tint = options.tint ?? 'original';
  const invW = 1 / Math.max(1, w);
  const invH = 1 / Math.max(1, h);

  let minX = w;
  let minY = h;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5) * invH;
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      let a = d[i + 3];
      if (a === 0) continue;

      let r = d[i];
      let g = d[i + 1];
      let b = d[i + 2];

      if (options.removeWhiteBg) {
        const nx = (x + 0.5) * invW;
        const locR = sampleGrid(bgR, nx, ny);
        const locG = sampleGrid(bgG, nx, ny);
        const locB = sampleGrid(bgB, nx, ny);

        // Normalize pixel against local paper brightness (flattens paper shadows before alpha cutoff!)
        const nr = Math.min(255, (r / Math.max(48, locR)) * 255);
        const ng = Math.min(255, (g / Math.max(48, locG)) * 255);
        const nb = Math.min(255, (b / Math.max(48, locB)) * 255);

        const luma = 0.299 * nr + 0.587 * ng + 0.114 * nb;
        const chroma = Math.max(nr, ng, nb) - Math.min(nr, ng, nb);
        const effectiveThr = chroma > 28 ? Math.min(248, thr + 24) : thr;

        if (luma >= effectiveThr && chroma < 38) {
          a = 0;
        } else if (luma > effectiveThr - feather && chroma < 34) {
          const keepRatio = (effectiveThr - luma) / feather;
          a = Math.round(a * Math.max(0, Math.min(1, keepRatio)));
        }

        // Keep normalized vivid ink colors (eliminates yellowish cast from warm room lighting)
        if (a > 0) {
          r = Math.round(nr);
          g = Math.round(ng);
          b = Math.round(nb);
        }
      }

      if (a > 12) {
        if (options.boostInk) {
          r = Math.max(0, Math.round(r * 0.78));
          g = Math.max(0, Math.round(g * 0.78));
          b = Math.max(0, Math.round(b * 0.78));
          if (a < 255) a = Math.min(255, Math.round(a * 1.24));
        }

        if (tint === 'blue') {
          const inkDepth = 1 - Math.min(1, (0.299 * r + 0.587 * g + 0.114 * b) / 235);
          r = Math.round(20 + (1 - inkDepth) * 45);
          g = Math.round(58 + (1 - inkDepth) * 52);
          b = Math.round(184 + (1 - inkDepth) * 40);
          a = Math.min(255, Math.round(a * (0.85 + inkDepth * 0.35)));
        } else if (tint === 'black') {
          const inkDepth = 1 - Math.min(1, (0.299 * r + 0.587 * g + 0.114 * b) / 235);
          const v = Math.round(14 + (1 - inkDepth) * 32);
          r = v;
          g = v;
          b = v;
          a = Math.min(255, Math.round(a * (0.88 + inkDepth * 0.32)));
        } else if (tint === 'red') {
          const inkDepth = 1 - Math.min(1, (0.299 * r + 0.587 * g + 0.114 * b) / 235);
          r = Math.round(188 + (1 - inkDepth) * 32);
          g = Math.round(22 + (1 - inkDepth) * 36);
          b = Math.round(28 + (1 - inkDepth) * 36);
          a = Math.min(255, Math.round(a * (0.88 + inkDepth * 0.32)));
        }
      }

      d[i] = r;
      d[i + 1] = g;
      d[i + 2] = b;
      d[i + 3] = a;

      if (a > 14) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }

  ctx.putImageData(imgData, 0, 0);

  if (maxX >= minX && maxY >= minY) {
    const pad = 10;
    const cx = Math.max(0, minX - pad);
    const cy = Math.max(0, minY - pad);
    const cw = Math.min(w - cx, maxX - minX + 1 + pad * 2);
    const ch = Math.min(h - cy, maxY - minY + 1 + pad * 2);
    const outCanvas = document.createElement('canvas');
    outCanvas.width = cw;
    outCanvas.height = ch;
    const outCtx = outCanvas.getContext('2d');
    if (outCtx) {
      outCtx.drawImage(srcCanvas, cx, cy, cw, ch, 0, 0, cw, ch);
      return outCanvas.toDataURL('image/png');
    }
  }

  return srcCanvas.toDataURL('image/png');
}

/**
 * Generates a crisp, transparent-background Vietnamese office rubber stamp PNG
 * (rectangular double-border or official round stamp) with optional auto-date.
 */
export function renderOfficeStampPng(config: OfficeStampConfig): string {
  const mainText = (config.text || 'ĐÃ DUYỆT').trim().toUpperCase();
  const dateText = config.includeDate ? formatTodayStampVi() : '';
  const subText = (config.subText || '').trim().toUpperCase();
  const color = config.color || '#B91C1C';

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  if (config.shape === 'round') {
    const size = 440;
    canvas.width = size;
    canvas.height = size;
    const cx = size / 2;
    const cy = size / 2;
    const rOuter = 194;
    const rInner = 178;
    const rCore = 128;

    ctx.clearRect(0, 0, size, size);
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Double outer ring + subtle inner ring
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
    ctx.stroke();

    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
    ctx.stroke();

    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, rCore, 0, Math.PI * 2);
    ctx.stroke();

    // Decorative stars at left and right
    ctx.font = 'bold 26px system-ui, -apple-system, sans-serif';
    ctx.fillText('★', cx - 152, cy);
    ctx.fillText('★', cx + 152, cy);

    // Center ribbon lines
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx - 118, cy - 36);
    ctx.lineTo(cx + 118, cy - 36);
    ctx.moveTo(cx - 118, cy + 36);
    ctx.lineTo(cx + 118, cy + 36);
    ctx.stroke();

    // Main title in center (auto-fit font size)
    let fontSize = 36;
    ctx.font = `900 ${fontSize}px system-ui, -apple-system, sans-serif`;
    while (ctx.measureText(mainText).width > 224 && fontSize > 16) {
      fontSize -= 2;
      ctx.font = `900 ${fontSize}px system-ui, -apple-system, sans-serif`;
    }
    ctx.fillText(mainText, cx, dateText ? cy - 6 : cy);

    if (dateText) {
      ctx.font = '700 20px ui-monospace, SFMono-Regular, monospace';
      ctx.fillText(dateText, cx, cy + 20);
    }

    if (subText) {
      ctx.font = '800 18px system-ui, -apple-system, sans-serif';
      ctx.fillText(subText.slice(0, 18), cx, cy - 72);
      ctx.fillText('PANDAPDF', cx, cy + 76);
    }

    return canvas.toDataURL('image/png');
  }

  // Rectangular double-border official office stamp
  const w = 640;
  const h = dateText ? 228 : 186;
  canvas.width = w;
  canvas.height = h;
  ctx.clearRect(0, 0, w, h);

  ctx.save();
  const tilt = ((config.tiltDeg ?? -4) * Math.PI) / 180;
  ctx.translate(w / 2, h / 2);
  ctx.rotate(tilt);
  ctx.translate(-w / 2, -h / 2);

  const padX = 28;
  const padY = 24;
  const rw = w - padX * 2;
  const rh = h - padY * 2;

  const drawRoundRect = (x: number, y: number, bw: number, bh: number, rad: number) => {
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + bw - rad, y);
    ctx.quadraticCurveTo(x + bw, y, x + bw, y + rad);
    ctx.lineTo(x + bw, y + bh - rad);
    ctx.quadraticCurveTo(x + bw, y + bh, x + bw - rad, y + bh);
    ctx.lineTo(x + rad, y + bh);
    ctx.quadraticCurveTo(x, y + bh, x, y + bh - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  };

  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 7;
  drawRoundRect(padX, padY, rw, rh, 18);
  ctx.stroke();

  ctx.lineWidth = 2.5;
  drawRoundRect(padX + 10, padY + 10, rw - 20, rh - 20, 12);
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  let fontSize = 54;
  ctx.font = `900 ${fontSize}px system-ui, -apple-system, sans-serif`;
  while (ctx.measureText(mainText).width > rw - 64 && fontSize > 22) {
    fontSize -= 2;
    ctx.font = `900 ${fontSize}px system-ui, -apple-system, sans-serif`;
  }
  ctx.fillText(mainText, w / 2, dateText ? h / 2 - 22 : h / 2);

  if (dateText) {
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(padX + 36, h / 2 + 12);
    ctx.lineTo(w - padX - 36, h / 2 + 12);
    ctx.stroke();
    ctx.font = '800 26px ui-monospace, SFMono-Regular, monospace';
    ctx.fillText(`Ngày: ${dateText}`, w / 2, h / 2 + 40);
  }

  ctx.restore();
  return canvas.toDataURL('image/png');
}

import { PDFDocument, degrees } from 'pdf-lib';
import { applyAdaptiveSharpen, loadImageFromUrl } from './imageProcessing';
import { renderPdfPage } from './pdfEngine';

export type ReviewTool =
  | 'view'
  | 'pen'
  | 'highlight'
  | 'arrow'
  | 'rect'
  | 'circle'
  | 'text'
  | 'redact'
  | 'signature'
  | 'stamp'
  | 'crop';

export type ReviewPhotoFilter = 'none' | 'auto' | 'whiten' | 'vivid' | 'bw' | 'warm';

export interface CropBox {
  x: number; // 0..1
  y: number; // 0..1
  w: number; // 0..1
  h: number; // 0..1
}

export interface PagePhotoEdit {
  rotation: 0 | 90 | 180 | 270;
  flipH: boolean;
  crop: CropBox | null;
  filter: ReviewPhotoFilter;
  brightness: number; // -40..40
  contrast: number; // -40..40
  sharpness: number; // 0..100
}

export const DEFAULT_PHOTO_EDIT: PagePhotoEdit = {
  rotation: 0,
  flipH: false,
  crop: null,
  filter: 'none',
  brightness: 0,
  contrast: 0,
  sharpness: 0,
};

export type ReviewAnnotation =
  | {
      id: string;
      type: 'pen' | 'highlight';
      color: string;
      width: number; // normalized fraction of min(w,h), e.g. 0.004
      points: { x: number; y: number }[];
    }
  | {
      id: string;
      type: 'arrow' | 'rect' | 'circle';
      color: string;
      width: number;
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | {
      id: string;
      type: 'redact';
      mode: 'blur' | 'black';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
    }
  | {
      id: string;
      type: 'text';
      text: string;
      color: string;
      bg: 'none' | 'white' | 'yellow';
      fontSize: number; // normalized fraction of page height, e.g. 0.026
      x: number;
      y: number;
    }
  | {
      id: string;
      type: 'signature';
      dataUrl: string;
      x: number; // top-left normalized 0..1
      y: number;
      w: number;
      h: number;
    }
  | {
      id: string;
      type: 'stamp';
      label: string;
      subtext: string;
      color: string;
      x: number; // top-left normalized 0..1
      y: number;
      w: number;
      h: number;
    };

export interface ReviewPageSlot {
  slotId: string;
  sourcePageNumber: number; // 1-based page in source PDF blob
  photoEdit: PagePhotoEdit;
  annotations: ReviewAnnotation[];
}

export interface StampPreset {
  id: string;
  label: string;
  color: string;
}

export const FOXIT_STAMPS: StampPreset[] = [
  { id: 'approved', label: 'ĐÃ DUYỆT', color: '#DC2626' },
  { id: 'checked', label: 'ĐÃ KIỂM TRA', color: '#1D4ED8' },
  { id: 'copy', label: 'BẢN SAO', color: '#2563EB' },
  { id: 'urgent', label: 'KHẨN', color: '#B91C1C' },
  { id: 'internal', label: 'NỘI BỘ', color: '#15803D' },
];

export const REVIEW_COLORS = [
  { hex: '#EF4444', label: 'Đỏ' },
  { hex: '#2563EB', label: 'Xanh dương' },
  { hex: '#FACC15', label: 'Vàng' },
  { hex: '#16A34A', label: 'Xanh lá' },
  { hex: '#111827', label: 'Đen' },
  { hex: '#FFFFFF', label: 'Trắng' },
];

export const HIGHLIGHT_COLORS = [
  { hex: '#FDE047', label: 'Vàng' },
  { hex: '#86EFAC', label: 'Xanh lá' },
  { hex: '#93C5FD', label: 'Xanh dương' },
  { hex: '#FDA4AF', label: 'Hồng' },
];

export const PHOTO_FILTER_PRESETS: { id: ReviewPhotoFilter; label: string }[] = [
  { id: 'none', label: 'Gốc' },
  { id: 'auto', label: 'Tự động đẹp' },
  { id: 'whiten', label: 'Làm trắng' },
  { id: 'vivid', label: 'Rõ nét màu' },
  { id: 'bw', label: 'Đen trắng' },
  { id: 'warm', label: 'Ấm áp' },
];

export function formatStampDate(): string {
  const now = new Date();
  const dd = String(now.getDate()).padStart(2, '0');
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const yyyy = now.getFullYear();
  return `${dd}/${mm}/${yyyy}`;
}

export function isFullCrop(crop: CropBox | null): boolean {
  if (!crop) return true;
  return crop.x <= 0.004 && crop.y <= 0.004 && crop.w >= 0.992 && crop.h >= 0.992;
}

export function hasRasterPhotoEdit(edit: PagePhotoEdit): boolean {
  return (
    edit.flipH ||
    !isFullCrop(edit.crop) ||
    edit.filter !== 'none' ||
    edit.brightness !== 0 ||
    edit.contrast !== 0 ||
    edit.sharpness > 0
  );
}

export function hasAnyPhotoEdit(edit: PagePhotoEdit): boolean {
  return edit.rotation !== 0 || hasRasterPhotoEdit(edit);
}

export function hasAnyReviewChanges(slots: ReviewPageSlot[], originalPageCount: number): boolean {
  if (slots.length !== originalPageCount) return true;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (slot.sourcePageNumber !== i + 1) return true;
    if (hasAnyPhotoEdit(slot.photoEdit)) return true;
    if (slot.annotations.length > 0) return true;
  }
  return false;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function applyPhotoAdjustmentsToCanvas(canvas: HTMLCanvasElement, edit: PagePhotoEdit): void {
  const needsPixelPass =
    edit.filter !== 'none' || edit.brightness !== 0 || edit.contrast !== 0 || edit.sharpness > 0;
  if (!needsPixelPass) return;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;

  // Determine filter defaults combined with user sliders
  let brightOffset = edit.brightness * 1.9;
  let contrastFactor = (100 + edit.contrast * 1.45) / 100;
  let satBoost = 1;
  let warmR = 0;
  let warmB = 0;

  if (edit.filter === 'auto') {
    contrastFactor *= 1.12;
    brightOffset += 5;
    satBoost = 1.16;
  } else if (edit.filter === 'vivid') {
    contrastFactor *= 1.18;
    satBoost = 1.28;
  } else if (edit.filter === 'warm') {
    brightOffset += 4;
    contrastFactor *= 1.06;
    satBoost = 1.1;
    warmR = 12;
    warmB = -10;
  } else if (edit.filter === 'whiten') {
    contrastFactor *= 1.24;
    brightOffset += 18;
  } else if (edit.filter === 'bw') {
    contrastFactor *= 1.22;
  }

  for (let i = 0; i < d.length; i += 4) {
    let r = d[i];
    let g = d[i + 1];
    let b = d[i + 2];

    if (edit.filter === 'whiten') {
      // Gentle document background whitening while keeping red stamps & blue ink vibrant
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const chroma = maxC - minC;
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      if (chroma < 26 && luma > 168) {
        const lift = Math.min(1, (luma - 168) / 52);
        r = r + (255 - r) * lift;
        g = g + (255 - g) * lift;
        b = b + (255 - b) * lift;
      }
    }

    r = (r - 128) * contrastFactor + 128 + brightOffset + warmR;
    g = (g - 128) * contrastFactor + 128 + brightOffset;
    b = (b - 128) * contrastFactor + 128 + brightOffset + warmB;

    if (edit.filter === 'bw') {
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      r = gray;
      g = gray;
      b = gray;
    } else if (satBoost !== 1) {
      const gray = 0.299 * r + 0.587 * g + 0.114 * b;
      r = gray + (r - gray) * satBoost;
      g = gray + (g - gray) * satBoost;
      b = gray + (b - gray) * satBoost;
    }

    d[i] = clampByte(r);
    d[i + 1] = clampByte(g);
    d[i + 2] = clampByte(b);
  }

  const effectiveSharpness =
    edit.sharpness > 0 ? edit.sharpness : edit.filter === 'vivid' || edit.filter === 'whiten' ? 35 : 0;
  if (effectiveSharpness > 0) {
    applyAdaptiveSharpen(imgData, (effectiveSharpness / 100) * 1.1);
  }

  ctx.putImageData(imgData, 0, 0);
}

/**
 * Renders the transformed base page (rotation, flip, crop, filter, brightness/contrast/sharpness)
 * onto an offscreen canvas.
 */
export function renderTransformedPageCanvas(
  sourceImg: HTMLImageElement | HTMLCanvasElement,
  edit: PagePhotoEdit
): HTMLCanvasElement {
  const srcW = sourceImg instanceof HTMLImageElement ? sourceImg.naturalWidth || sourceImg.width : sourceImg.width;
  const srcH = sourceImg instanceof HTMLImageElement ? sourceImg.naturalHeight || sourceImg.height : sourceImg.height;

  // Step 1: Rotate & Flip
  const swap = edit.rotation === 90 || edit.rotation === 270;
  const rotCanvas = document.createElement('canvas');
  rotCanvas.width = swap ? srcH : srcW;
  rotCanvas.height = swap ? srcW : srcH;
  const rctx = rotCanvas.getContext('2d');
  if (!rctx) return rotCanvas;

  rctx.imageSmoothingEnabled = true;
  rctx.imageSmoothingQuality = 'high';
  rctx.save();
  rctx.translate(rotCanvas.width / 2, rotCanvas.height / 2);
  rctx.rotate((edit.rotation * Math.PI) / 180);
  if (edit.flipH) rctx.scale(-1, 1);
  rctx.drawImage(sourceImg, -srcW / 2, -srcH / 2, srcW, srcH);
  rctx.restore();

  // Step 2: Crop
  let outCanvas = rotCanvas;
  if (edit.crop && !isFullCrop(edit.crop)) {
    const cx = Math.max(0, Math.round(edit.crop.x * rotCanvas.width));
    const cy = Math.max(0, Math.round(edit.crop.y * rotCanvas.height));
    const cw = Math.max(24, Math.min(rotCanvas.width - cx, Math.round(edit.crop.w * rotCanvas.width)));
    const ch = Math.max(24, Math.min(rotCanvas.height - cy, Math.round(edit.crop.h * rotCanvas.height)));
    const cropCanvas = document.createElement('canvas');
    cropCanvas.width = cw;
    cropCanvas.height = ch;
    const cctx = cropCanvas.getContext('2d');
    if (cctx) {
      cctx.imageSmoothingEnabled = true;
      cctx.imageSmoothingQuality = 'high';
      cctx.drawImage(rotCanvas, cx, cy, cw, ch, 0, 0, cw, ch);
      outCanvas = cropCanvas;
    }
  }

  // Step 3: Camera filters / Brightness / Contrast / Sharpness
  applyPhotoAdjustmentsToCanvas(outCanvas, edit);
  return outCanvas;
}

/**
 * Pixelates a rectangular region on a canvas for true photo/PDF redaction blur.
 */
function applyMosaicBlur(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  const rx = Math.max(0, Math.floor(x));
  const ry = Math.max(0, Math.floor(y));
  const rw = Math.min(ctx.canvas.width - rx, Math.ceil(w));
  const rh = Math.min(ctx.canvas.height - ry, Math.ceil(h));
  if (rw <= 2 || rh <= 2) return;

  const blockSize = Math.max(8, Math.round(Math.min(ctx.canvas.width, ctx.canvas.height) * 0.015));
  const smallW = Math.max(2, Math.round(rw / blockSize));
  const smallH = Math.max(2, Math.round(rh / blockSize));

  const tiny = document.createElement('canvas');
  tiny.width = smallW;
  tiny.height = smallH;
  const tctx = tiny.getContext('2d');
  if (!tctx) return;

  tctx.imageSmoothingEnabled = true;
  tctx.drawImage(ctx.canvas, rx, ry, rw, rh, 0, 0, smallW, smallH);

  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tiny, 0, 0, smallW, smallH, rx, ry, rw, rh);
  ctx.restore();
}

/**
 * Draws a single annotation onto a target 2D canvas context.
 * When `isOverlayOnly` is true (transparent overlay over a vector PDF), blur redactions fall back to
 * frosted opaque masking since underlying pixels aren't on the overlay canvas.
 */
export function drawAnnotationOnContext(
  ctx: CanvasRenderingContext2D,
  ann: ReviewAnnotation,
  width: number,
  height: number,
  sigImageCache: Map<string, HTMLImageElement>,
  isOverlayOnly = false
): void {
  const minDim = Math.min(width, height);
  ctx.save();

  if (ann.type === 'pen' || ann.type === 'highlight') {
    if (ann.points.length === 0) {
      ctx.restore();
      return;
    }
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = ann.color;
    ctx.lineWidth = Math.max(2, ann.width * minDim);
    if (ann.type === 'highlight') {
      ctx.globalAlpha = 0.36;
      ctx.globalCompositeOperation = isOverlayOnly ? 'source-over' : 'multiply';
    }
    ctx.beginPath();
    ctx.moveTo(ann.points[0].x * width, ann.points[0].y * height);
    if (ann.points.length === 1) {
      ctx.lineTo(ann.points[0].x * width + 0.5, ann.points[0].y * height + 0.5);
    } else {
      for (let i = 1; i < ann.points.length; i++) {
        const prev = ann.points[i - 1];
        const curr = ann.points[i];
        const midX = ((prev.x + curr.x) / 2) * width;
        const midY = ((prev.y + curr.y) / 2) * height;
        ctx.quadraticCurveTo(prev.x * width, prev.y * height, midX, midY);
      }
      const last = ann.points[ann.points.length - 1];
      ctx.lineTo(last.x * width, last.y * height);
    }
    ctx.stroke();
  } else if (ann.type === 'arrow') {
    const x1 = ann.x1 * width;
    const y1 = ann.y1 * height;
    const x2 = ann.x2 * width;
    const y2 = ann.y2 * height;
    const lw = Math.max(2.5, ann.width * minDim);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.max(lw * 3.8, minDim * 0.024);

    ctx.strokeStyle = ann.color;
    ctx.fillStyle = ann.color;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Shorten shaft slightly so arrowhead point stays razor sharp
    const shaftX2 = x2 - Math.cos(angle) * (headLen * 0.65);
    const shaftY2 = y2 - Math.sin(angle) * (headLen * 0.65);

    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(shaftX2, shaftY2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6.5), y2 - headLen * Math.sin(angle - Math.PI / 6.5));
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6.5), y2 - headLen * Math.sin(angle + Math.PI / 6.5));
    ctx.closePath();
    ctx.fill();
  } else if (ann.type === 'rect') {
    const x = Math.min(ann.x1, ann.x2) * width;
    const y = Math.min(ann.y1, ann.y2) * height;
    const w = Math.abs(ann.x2 - ann.x1) * width;
    const h = Math.abs(ann.y2 - ann.y1) * height;
    ctx.strokeStyle = ann.color;
    ctx.lineWidth = Math.max(2.5, ann.width * minDim);
    ctx.lineJoin = 'round';
    ctx.strokeRect(x, y, w, h);
  } else if (ann.type === 'circle') {
    const cx = ((ann.x1 + ann.x2) / 2) * width;
    const cy = ((ann.y1 + ann.y2) / 2) * height;
    const rx = (Math.abs(ann.x2 - ann.x1) / 2) * width;
    const ry = (Math.abs(ann.y2 - ann.y1) / 2) * height;
    ctx.strokeStyle = ann.color;
    ctx.lineWidth = Math.max(2.5, ann.width * minDim);
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(1, rx), Math.max(1, ry), 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (ann.type === 'redact') {
    const x = Math.min(ann.x1, ann.x2) * width;
    const y = Math.min(ann.y1, ann.y2) * height;
    const w = Math.abs(ann.x2 - ann.x1) * width;
    const h = Math.abs(ann.y2 - ann.y1) * height;
    if (ann.mode === 'black') {
      ctx.fillStyle = '#0F1110';
      ctx.fillRect(x, y, w, h);
    } else if (!isOverlayOnly) {
      applyMosaicBlur(ctx, x, y, w, h);
    } else {
      ctx.fillStyle = 'rgba(226, 232, 240, 0.96)';
      ctx.fillRect(x, y, w, h);
    }
  } else if (ann.type === 'text') {
    const pxSize = Math.max(12, Math.round(ann.fontSize * height));
    ctx.font = `700 ${pxSize}px "Be Vietnam Pro", "Plus Jakarta Sans", system-ui, sans-serif`;
    ctx.textBaseline = 'top';
    const lines = ann.text.split('\n');
    const lineH = pxSize * 1.28;
    const padX = Math.round(pxSize * 0.45);
    const padY = Math.round(pxSize * 0.28);
    const maxW = Math.max(...lines.map((l) => ctx.measureText(l).width), pxSize * 2);
    const boxW = maxW + padX * 2;
    const boxH = lines.length * lineH + padY * 2;
    const tx = Math.min(width - boxW - 4, Math.max(4, ann.x * width));
    const ty = Math.min(height - boxH - 4, Math.max(4, ann.y * height));

    if (ann.bg !== 'none') {
      ctx.fillStyle = ann.bg === 'yellow' ? 'rgba(254, 240, 138, 0.94)' : 'rgba(255, 255, 255, 0.92)';
      const r = Math.max(4, pxSize * 0.22);
      ctx.beginPath();
      ctx.roundRect(tx, ty, boxW, boxH, r);
      ctx.fill();
      ctx.strokeStyle = ann.bg === 'yellow' ? 'rgba(202, 138, 4, 0.45)' : 'rgba(15, 23, 42, 0.16)';
      ctx.lineWidth = Math.max(1, pxSize * 0.06);
      ctx.stroke();
    }

    ctx.fillStyle = ann.color;
    lines.forEach((line, idx) => {
      ctx.fillText(line, tx + padX, ty + padY + idx * lineH);
    });
  } else if (ann.type === 'signature') {
    const img = sigImageCache.get(ann.dataUrl);
    if (img) {
      const sx = ann.x * width;
      const sy = ann.y * height;
      const sw = ann.w * width;
      const sh = ann.h * height;
      ctx.drawImage(img, sx, sy, sw, sh);
    }
  } else if (ann.type === 'stamp') {
    const sx = ann.x * width;
    const sy = ann.y * height;
    const sw = ann.w * width;
    const sh = ann.h * height;
    const cx = sx + sw / 2;
    const cy = sy + sh / 2;

    ctx.translate(cx, cy);
    ctx.rotate(-0.14); // authentic ~-8deg rubber stamp tilt
    ctx.globalAlpha = 0.88;

    const borderW = Math.max(2, sh * 0.055);
    const radius = Math.max(5, sh * 0.14);

    // Outer double rubber stamp border
    ctx.strokeStyle = ann.color;
    ctx.lineWidth = borderW;
    ctx.beginPath();
    ctx.roundRect(-sw / 2, -sh / 2, sw, sh, radius);
    ctx.stroke();

    const inset = borderW * 1.9;
    ctx.lineWidth = Math.max(1, borderW * 0.45);
    ctx.beginPath();
    ctx.roundRect(-sw / 2 + inset, -sh / 2 + inset, sw - inset * 2, sh - inset * 2, Math.max(2, radius * 0.6));
    ctx.stroke();

    // Stamp main label
    const mainFont = Math.max(11, Math.round(sh * 0.34));
    ctx.fillStyle = ann.color;
    ctx.font = `800 ${mainFont}px "Be Vietnam Pro", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(ann.label, 0, -sh * 0.11, sw - inset * 3.2);

    // Stamp date / subtext
    const subFont = Math.max(9, Math.round(sh * 0.2));
    ctx.font = `600 ${subFont}px "JetBrains Mono", monospace`;
    ctx.fillText(ann.subtext, 0, sh * 0.22, sw - inset * 3.2);
  }

  ctx.restore();
}

export async function preloadSignatureImages(
  annotations: ReviewAnnotation[],
  cache: Map<string, HTMLImageElement>
): Promise<void> {
  const urls = new Set<string>();
  for (const ann of annotations) {
    if (ann.type === 'signature' && !cache.has(ann.dataUrl)) {
      urls.add(ann.dataUrl);
    }
  }
  await Promise.all(
    Array.from(urls).map(async (url) => {
      try {
        const img = await loadImageFromUrl(url);
        cache.set(url, img);
      } catch {
        // Ignore broken signature data URL
      }
    })
  );
}

/**
 * Permanently bakes all Review edits (reordering, deletions, duplications, crops, rotations,
 * camera filters, brightness/contrast/sharpness, Foxit annotations, Vietnamese text notes,
 * mosaic blur redactions, signatures, and stamps) into a clean PDF Blob.
 */
export async function bakeReviewEditsIntoPdf(
  sourceBlob: Blob,
  slots: ReviewPageSlot[],
  originalPageCount: number,
  password?: string
): Promise<Blob> {
  if (!hasAnyReviewChanges(slots, originalPageCount)) {
    return sourceBlob;
  }

  const srcBytes = await sourceBlob.arrayBuffer();
  const sourcePdf = await PDFDocument.load(srcBytes, { ignoreEncryption: true });
  const outPdf = await PDFDocument.create();
  outPdf.setProducer('PandaPDF');
  outPdf.setCreator('PandaPDF');

  const sigCache = new Map<string, HTMLImageElement>();
  for (const slot of slots) {
    await preloadSignatureImages(slot.annotations, sigCache);
  }

  for (const slot of slots) {
    const srcIdx = Math.max(0, Math.min(sourcePdf.getPageCount() - 1, slot.sourcePageNumber - 1));
    const hasBlurRedact = slot.annotations.some((a) => a.type === 'redact' && a.mode === 'blur');
    const needsFullRaster = hasRasterPhotoEdit(slot.photoEdit) || hasBlurRedact;

    if (!needsFullRaster) {
      // Preserve crisp original vector PDF page + composite transparent PNG overlay if annotated!
      const [copiedPage] = await outPdf.copyPages(sourcePdf, [srcIdx]);
      outPdf.addPage(copiedPage);

      if (slot.photoEdit.rotation !== 0) {
        const currentAngle = copiedPage.getRotation().angle;
        const normalizedAngle = (((currentAngle + slot.photoEdit.rotation) % 360) + 360) % 360;
        copiedPage.setRotation(degrees(normalizedAngle));
      }

      if (slot.annotations.length > 0) {
        const { width: pdfW, height: pdfH } = copiedPage.getSize();
        const rotAngle = ((copiedPage.getRotation().angle % 360) + 360) % 360;
        const swap = rotAngle === 90 || rotAngle === 270;
        const visualW = swap ? pdfH : pdfW;
        const visualH = swap ? pdfW : pdfH;

        const scale = Math.min(2.5, 2200 / Math.max(visualW, visualH));
        const overlayCanvas = document.createElement('canvas');
        overlayCanvas.width = Math.max(100, Math.round(visualW * scale));
        overlayCanvas.height = Math.max(100, Math.round(visualH * scale));
        const octx = overlayCanvas.getContext('2d');
        if (octx) {
          for (const ann of slot.annotations) {
            drawAnnotationOnContext(octx, ann, overlayCanvas.width, overlayCanvas.height, sigCache, true);
          }

          // Counter-rotate overlay into unrotated PDF page coordinate space if page is rotated
          let finalOverlay = overlayCanvas;
          if (rotAngle !== 0) {
            const unrot = document.createElement('canvas');
            unrot.width = Math.max(100, Math.round(pdfW * scale));
            unrot.height = Math.max(100, Math.round(pdfH * scale));
            const uctx = unrot.getContext('2d');
            if (uctx) {
              uctx.translate(unrot.width / 2, unrot.height / 2);
              uctx.rotate((-rotAngle * Math.PI) / 180);
              uctx.drawImage(overlayCanvas, -overlayCanvas.width / 2, -overlayCanvas.height / 2);
              finalOverlay = unrot;
            }
          }

          const pngUrl = finalOverlay.toDataURL('image/png');
          const pngBytes = await (await fetch(pngUrl)).arrayBuffer();
          const pngImg = await outPdf.embedPng(pngBytes);
          copiedPage.drawImage(pngImg, {
            x: 0,
            y: 0,
            width: pdfW,
            height: pdfH,
          });
        }
      }
    } else {
      // High-res raster pass for camera photo filters, crops, flips, sharpness, or mosaic blur redaction
      const srcPage = sourcePdf.getPage(srcIdx);
      const { width: origPdfW, height: origPdfH } = srcPage.getSize();
      const origRot = ((srcPage.getRotation().angle % 360) + 360) % 360;
      const origVisualW = origRot === 90 || origRot === 270 ? origPdfH : origPdfW;
      const origVisualH = origRot === 90 || origRot === 270 ? origPdfW : origPdfH;

      const renderScale = Math.min(2.6, 2600 / Math.max(origVisualW, origVisualH));
      const rendered = await renderPdfPage(sourceBlob, slot.sourcePageNumber, Math.max(1.5, renderScale), password);
      const img = await loadImageFromUrl(rendered.dataUrl);
      const editedCanvas = renderTransformedPageCanvas(img, slot.photoEdit);
      const ectx = editedCanvas.getContext('2d');
      if (ectx && slot.annotations.length > 0) {
        for (const ann of slot.annotations) {
          drawAnnotationOnContext(ectx, ann, editedCanvas.width, editedCanvas.height, sigCache, false);
        }
      }

      // Compute resulting PDF page point dimensions preserving physical scale
      const swappedByEdit = slot.photoEdit.rotation === 90 || slot.photoEdit.rotation === 270;
      let targetW = swappedByEdit ? origVisualH : origVisualW;
      let targetH = swappedByEdit ? origVisualW : origVisualH;
      if (slot.photoEdit.crop && !isFullCrop(slot.photoEdit.crop)) {
        targetW = Math.max(72, targetW * slot.photoEdit.crop.w);
        targetH = Math.max(72, targetH * slot.photoEdit.crop.h);
      }

      const jpegUrl = editedCanvas.toDataURL('image/jpeg', 0.94);
      const jpegBytes = await (await fetch(jpegUrl)).arrayBuffer();
      const jpgImg = await outPdf.embedJpg(jpegBytes);
      const newPage = outPdf.addPage([targetW, targetH]);
      newPage.drawImage(jpgImg, {
        x: 0,
        y: 0,
        width: targetW,
        height: targetH,
      });
    }
  }

  const savedBytes = await outPdf.save();
  return new Blob([new Uint8Array(savedBytes)], { type: 'application/pdf' });
}

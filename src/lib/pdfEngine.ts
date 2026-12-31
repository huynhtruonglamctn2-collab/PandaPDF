import { BROWSER_POLYFILL_JS, installBrowserPolyfills } from './polyfills';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import { PDFDocument, PDFPage, StandardFonts, degrees, rgb } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { MarginOption, PageOrientation, PageSizeOption } from '../types';
import { ensureFontsLoaded, getFontCssStack, resolveFontInfo } from './fontManager';
import { loadImageFromUrl } from './imageProcessing';
import { applyTextStrokeSuperResSharpen } from './scanner';

installBrowserPolyfills();

function resolvePdfJsWorkerSrc(): string {
  if (typeof document !== 'undefined') {
    const inlineEl = document.getElementById('pandapdf-pdf-worker');
    const b64 = inlineEl?.textContent?.trim();
    if (b64) {
      try {
        const binary = atob(b64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }

        // On file:// / content:// / null-origin standalone HTML, browsers block Blob Web Workers.
        // Preload pdf.worker IIFE into globalThis.pdfjsWorker so pdfjs-dist runs seamlessly offline!
        const isLocalNullOrigin =
          typeof window !== 'undefined' &&
          (window.location.protocol === 'file:' ||
            window.location.protocol === 'content:' ||
            window.origin === 'null');
        if (isLocalNullOrigin && !(globalThis as { pdfjsWorker?: unknown }).pdfjsWorker) {
          try {
            const workerJs = new TextDecoder().decode(bytes);
            const script = document.createElement('script');
            script.textContent = `${BROWSER_POLYFILL_JS}\n${workerJs}`;
            (document.head || document.documentElement).appendChild(script);
            script.remove();
          } catch {
            // Fall through to Blob URL attempt
          }
        }

        return URL.createObjectURL(
          new Blob([BROWSER_POLYFILL_JS, '\n', bytes], { type: 'text/javascript' })
        );
      } catch {
        // Fallback to standard worker URL
      }
    }
  }

  // Wrap standard module worker so iOS Safari / WebKit gets ES2025/2026 polyfills
  // inside the Worker thread before pdf.worker.min.mjs evaluates.
  if (typeof window !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined') {
    try {
      const absUrl = new URL(pdfjsWorker, window.location.href).href;
      const bootstrap = `${BROWSER_POLYFILL_JS}
const __q = [];
const __buf = (ev) => __q.push(ev);
if (typeof self !== 'undefined' && typeof self.addEventListener === 'function') {
  self.addEventListener('message', __buf);
}
const __mod = await import(${JSON.stringify(absUrl)});
if (typeof self !== 'undefined' && typeof self.removeEventListener === 'function') {
  self.removeEventListener('message', __buf);
  for (const ev of __q) {
    self.dispatchEvent(new MessageEvent('message', { data: ev.data, ports: Array.from(ev.ports || []) }));
  }
  __q.length = 0;
}
export const WorkerMessageHandler = __mod.WorkerMessageHandler;
`;
      return URL.createObjectURL(new Blob([bootstrap], { type: 'text/javascript' }));
    } catch {
      // Fallback to direct worker URL
    }
  }

  return pdfjsWorker;
}

pdfjsLib.GlobalWorkerOptions.workerSrc = resolvePdfJsWorkerSrc();

const PAGE_DIMS: Record<Exclude<PageSizeOption, 'fit'>, [number, number]> = {
  a3: [841.89, 1190.55],
  a4: [595.28, 841.89],
  a5: [419.53, 595.28],
  b4: [708.66, 1000.63],
  b5: [498.9, 708.66],
  letter: [612, 792],
  legal: [612, 1008],
};

const MARGINS: Record<MarginOption, number> = {
  fill: 0,
  none: 0,
  small: 20,
  normal: 36,
};

export const PDF_DPI_OPTIONS: {
  value: 150 | 200 | 300 | 0;
  label: string;
  hint: string;
}[] = [
  { value: 150, label: '150 DPI', hint: 'Nhẹ · Gửi nhanh' },
  { value: 200, label: '200 DPI', hint: 'Chuẩn văn bản' },
  { value: 300, label: '300 DPI', hint: 'Chuẩn in ấn' },
  { value: 0, label: 'Gốc', hint: 'Giữ nguyên ảnh' },
];

export function getTargetPixelsForPage(
  pageSize: PageSizeOption,
  orientation: PageOrientation,
  dpi: number
): { width: number; height: number } | null {
  if (pageSize === 'fit' || !dpi || dpi <= 0) return null;
  const [baseW, baseH] = PAGE_DIMS[pageSize];
  const ptW = orientation === 'landscape' ? baseH : baseW;
  const ptH = orientation === 'landscape' ? baseW : baseH;
  return {
    width: Math.round((ptW / 72) * dpi),
    height: Math.round((ptH / 72) * dpi),
  };
}

/**
 * Stamps true X/Y DPI density into JPEG JFIF APP0 header so Acrobat, Photoshop,
 * Windows/macOS and e-government portals recognize the exact 150 / 200 / 300 DPI.
 */
export function injectJpegDpiMetadata(jpegBytes: Uint8Array, dpi: number): Uint8Array {
  const safeDpi = Math.max(72, Math.min(1200, Math.round(dpi)));
  if (jpegBytes.length < 4 || jpegBytes[0] !== 0xff || jpegBytes[1] !== 0xd8) {
    return jpegBytes;
  }

  // Inspect existing JFIF APP0 segment immediately after SOI (0xFF 0xD8)
  if (
    jpegBytes.length >= 20 &&
    jpegBytes[2] === 0xff &&
    jpegBytes[3] === 0xe0 &&
    jpegBytes[6] === 0x4a && // 'J'
    jpegBytes[7] === 0x46 && // 'F'
    jpegBytes[8] === 0x49 && // 'I'
    jpegBytes[9] === 0x46 && // 'F'
    jpegBytes[10] === 0x00
  ) {
    const out = new Uint8Array(jpegBytes);
    out[13] = 0x01; // units = pixels per inch (DPI)
    out[14] = (safeDpi >> 8) & 0xff;
    out[15] = safeDpi & 0xff;
    out[16] = (safeDpi >> 8) & 0xff;
    out[17] = safeDpi & 0xff;
    return out;
  }

  // Insert a standard 18-byte JFIF APP0 marker right after SOI
  const app0 = new Uint8Array([
    0xff, 0xe0, // APP0 marker
    0x00, 0x10, // length = 16 bytes
    0x4a, 0x46, 0x49, 0x46, 0x00, // "JFIF\0"
    0x01, 0x01, // version 1.1
    0x01, // units = DPI
    (safeDpi >> 8) & 0xff,
    safeDpi & 0xff,
    (safeDpi >> 8) & 0xff,
    safeDpi & 0xff,
    0x00, 0x00, // no thumbnail
  ]);

  const out = new Uint8Array(jpegBytes.length + app0.length);
  out[0] = 0xff;
  out[1] = 0xd8;
  out.set(app0, 2);
  out.set(jpegBytes.subarray(2), 2 + app0.length);
  return out;
}

async function dataUrlToJpegBytes(
  dataUrl: string,
  quality = 0.9,
  targetSize?: { width: number; height: number } | null,
  stampDpi?: number
): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const img = await loadImageFromUrl(dataUrl);
  const outW = targetSize ? Math.max(1, Math.round(targetSize.width)) : img.width;
  const outH = targetSize ? Math.max(1, Math.round(targetSize.height)) : img.height;
  const needsResize = Math.abs(outW - img.width) > 2 || Math.abs(outH - img.height) > 2;

  // Avoid double JPEG re-compression when exporting at Ultra-HD quality without resizing
  if (!needsResize && quality >= 0.94 && dataUrl.startsWith('data:image/jpeg;base64,')) {
    const res = await fetch(dataUrl);
    const buf = await res.arrayBuffer();
    let bytes: Uint8Array = new Uint8Array(buf);
    if (stampDpi && stampDpi > 0) {
      bytes = injectJpegDpiMetadata(bytes, stampDpi);
    }
    return { bytes, width: img.width, height: img.height };
  }

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, outW, outH);
  const jpegUrl = canvas.toDataURL('image/jpeg', quality);
  const res = await fetch(jpegUrl);
  const buf = await res.arrayBuffer();
  let bytes: Uint8Array = new Uint8Array(buf);
  if (stampDpi && stampDpi > 0) {
    bytes = injectJpegDpiMetadata(bytes, stampDpi);
  }
  return { bytes, width: outW, height: outH };
}

/**
 * Exports a single scanned image as a JPEG Blob stamped with exact JFIF DPI metadata
 * and optionally resampled to match the selected page size & DPI.
 */
export async function dataUrlToDpiJpegBlob(
  dataUrl: string,
  options: {
    pageSize?: PageSizeOption;
    orientation?: PageOrientation;
    dpi?: number;
    quality?: number;
  }
): Promise<Blob> {
  const dpi = options.dpi ?? 0;
  const quality = options.quality ?? 0.92;
  const img = await loadImageFromUrl(dataUrl);
  let targetSize: { width: number; height: number } | null = null;

  if (dpi > 0 && options.pageSize && options.pageSize !== 'fit') {
    const pagePx = getTargetPixelsForPage(
      options.pageSize,
      options.orientation || (img.width > img.height ? 'landscape' : 'portrait'),
      dpi
    );
    if (pagePx) {
      const scale = Math.min(pagePx.width / Math.max(1, img.width), pagePx.height / Math.max(1, img.height));
      const w = Math.min(4960, Math.max(1, Math.round(img.width * scale)));
      const h = Math.min(4960, Math.max(1, Math.round(img.height * scale)));
      targetSize = { width: w, height: h };
    }
  }

  const { bytes } = await dataUrlToJpegBytes(dataUrl, quality, targetSize, dpi > 0 ? dpi : undefined);
  return new Blob([bytes as BlobPart], { type: 'image/jpeg' });
}

export interface SearchableOcrWord {
  text: string;
  /** Normalized 0..1 coordinates inside the page image */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface SearchableOcrPageLayer {
  words: SearchableOcrWord[];
  fullText?: string;
}

function toPdfWinAnsiSafe(input: string): string {
  // Fold Vietnamese & non-WinAnsi glyphs cleanly so Helvetica StandardFont never throws
  return input
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function imagesToPdf(
  imageDataUrls: string[],
  options: {
    pageSize: PageSizeOption;
    orientation: PageOrientation;
    margin: MarginOption;
    quality: number;
    dpi?: number; // 0 or undefined = keep original image resolution
    title?: string;
    ocrLayers?: (SearchableOcrPageLayer | null)[];
  },
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(6);
  const pdfDoc = await PDFDocument.create();
  if (options.title) {
    pdfDoc.setTitle(options.title);
  }
  pdfDoc.setProducer('PandaPDF');
  pdfDoc.setCreator('PandaPDF Studio');

  const hasOcrLayers = Boolean(options.ocrLayers?.some((l) => l && l.words.length > 0));
  const ocrFont = hasOcrLayers ? await pdfDoc.embedFont(StandardFonts.Helvetica) : null;
  if (hasOcrLayers && options.ocrLayers) {
    const combinedKeywords = options.ocrLayers
      .map((l) => l?.fullText?.trim() || '')
      .filter(Boolean)
      .join(' ')
      .slice(0, 1200);
    if (combinedKeywords) {
      pdfDoc.setSubject('Searchable PDF (OCR by PandaPDF)');
      pdfDoc.setKeywords([combinedKeywords]);
    }
  }

  const margin = MARGINS[options.margin];
  const dpi = options.dpi && options.dpi > 0 ? options.dpi : 0;
  const total = Math.max(1, imageDataUrls.length);

  for (let idx = 0; idx < imageDataUrls.length; idx++) {
    const dataUrl = imageDataUrls[idx];
    const probeImg = await loadImageFromUrl(dataUrl);
    const srcW = Math.max(1, probeImg.width);
    const srcH = Math.max(1, probeImg.height);

    let pageW: number;
    let pageH: number;

    if (options.pageSize === 'fit') {
      if (dpi > 0) {
        // Convert image pixel dimensions to real physical PDF points at the chosen DPI
        pageW = (srcW / dpi) * 72 + margin * 2;
        pageH = (srcH / dpi) * 72 + margin * 2;
      } else {
        pageW = srcW + margin * 2;
        pageH = srcH + margin * 2;
      }
    } else {
      const [baseW, baseH] = PAGE_DIMS[options.pageSize];
      if (options.orientation === 'landscape') {
        pageW = baseH;
        pageH = baseW;
      } else {
        pageW = baseW;
        pageH = baseH;
      }
    }

    const availW = Math.max(10, pageW - margin * 2);
    const availH = Math.max(10, pageH - margin * 2);
    let drawW: number;
    let drawH: number;
    if (options.margin === 'fill' && options.pageSize !== 'fit') {
      // Full-bleed edge-to-edge fill ("Tràn khung"): maps the 4 cropped sheet edges directly to paper edges
      drawW = pageW;
      drawH = pageH;
    } else {
      const fitScale = Math.min(availW / srcW, availH / srcH);
      drawW = srcW * fitScale;
      drawH = srcH * fitScale;
    }

    let targetPixels: { width: number; height: number } | null = null;
    if (dpi > 0 && options.pageSize !== 'fit') {
      // Exact pixel count for drawn physical area at chosen DPI (clamped safely for mobile RAM)
      const desiredW = Math.round((drawW / 72) * dpi);
      const desiredH = Math.round((drawH / 72) * dpi);
      const maxEdge = Math.max(desiredW, desiredH);
      const capScale = maxEdge > 4960 ? 4960 / maxEdge : 1;
      targetPixels = {
        width: Math.max(1, Math.round(desiredW * capScale)),
        height: Math.max(1, Math.round(desiredH * capScale)),
      };
    }

    const { bytes } = await dataUrlToJpegBytes(
      dataUrl,
      options.quality,
      targetPixels,
      dpi > 0 ? dpi : undefined
    );
    const embedded = await pdfDoc.embedJpg(bytes);
    const page = pdfDoc.addPage([pageW, pageH]);
    const drawX = (pageW - drawW) / 2;
    const drawY = (pageH - drawH) / 2;

    page.drawImage(embedded, {
      x: drawX,
      y: drawY,
      width: drawW,
      height: drawH,
    });

    // Embed invisible Searchable OCR text layer aligned directly on top of scanned words
    const layer = options.ocrLayers?.[idx];
    if (ocrFont && layer && layer.words.length > 0) {
      for (const word of layer.words) {
        const cleanWord = toPdfWinAnsiSafe(word.text);
        if (!cleanWord) continue;
        const boxW = Math.max(4, (word.x1 - word.x0) * drawW);
        const boxH = Math.max(5, (word.y1 - word.y0) * drawH);
        const fontSize = Math.max(4.5, Math.min(44, boxH * 0.84));
        const tx = drawX + word.x0 * drawW;
        const ty = drawY + drawH - word.y1 * drawH + boxH * 0.14;
        if (!Number.isFinite(tx) || !Number.isFinite(ty) || !Number.isFinite(boxW)) continue;
        try {
          page.drawText(cleanWord, {
            x: Math.max(0, Math.min(pageW - 4, tx)),
            y: Math.max(0, Math.min(pageH - 4, ty)),
            size: fontSize,
            font: ocrFont,
            color: rgb(0, 0, 0),
            opacity: 0.001,
          });
        } catch {
          // Skip any malformed glyph gracefully
        }
      }
    }

    onProgress?.(Math.min(92, Math.round(10 + ((idx + 1) / total) * 82)));
  }

  const outBytes = await pdfDoc.save();
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

export async function getPdfPageCount(file: Blob): Promise<number> {
  const buf = await file.arrayBuffer();
  try {
    const doc = await PDFDocument.load(buf, { ignoreEncryption: true });
    return doc.getPageCount();
  } catch {
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
    const pdf = await loadingTask.promise;
    const count = pdf.numPages;
    await loadingTask.destroy();
    return count;
  }
}

export async function mergePdfs(
  files: Blob[],
  title?: string,
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(8);
  const merged = await PDFDocument.create();
  if (title) merged.setTitle(title);
  merged.setProducer('PandaPDF');

  const total = Math.max(1, files.length);
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const buf = await file.arrayBuffer();
    const src = await PDFDocument.load(buf, { ignoreEncryption: true });
    const indices = src.getPageIndices();
    const copied = await merged.copyPages(src, indices);
    copied.forEach((p) => merged.addPage(p));
    onProgress?.(Math.min(92, Math.round(12 + ((i + 1) / total) * 80)));
  }

  const outBytes = await merged.save();
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

export interface SplitPageGroup {
  label: string;
  indices: number[]; // 0-based page indices
}

export interface SplitPdfOutputFile {
  id: string;
  filename: string;
  label: string;
  pageRange: string;
  pageCount: number;
  blob: Blob;
  sizeBytes: number;
}

export function formatPageIndicesLabel(zeroBasedIndices: number[]): string {
  if (zeroBasedIndices.length === 0) return '';
  const nums = zeroBasedIndices.map((i) => i + 1);
  const ranges: string[] = [];
  let start = nums[0];
  let prev = nums[0];
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] === prev + 1) {
      prev = nums[i];
    } else {
      ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
      start = nums[i];
      prev = nums[i];
    }
  }
  ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
  return ranges.join(',');
}

/**
 * Parses comma/semicolon-separated range groups so each segment becomes its own PDF file.
 * Example: "1-3, 4-6, 7-10" -> 3 distinct SplitPageGroup entries.
 */
export function parseSplitRangeGroups(expr: string, maxPages: number): SplitPageGroup[] {
  const groups: SplitPageGroup[] = [];
  const parts = expr
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const part of parts) {
    const indices: number[] = [];
    const seen = new Set<number>();
    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-').map((s) => s.trim());
      const rawStart = parseInt(startStr, 10);
      const rawEnd = parseInt(endStr, 10);
      if (!Number.isNaN(rawStart) && !Number.isNaN(rawEnd)) {
        const start = Math.max(1, Math.min(maxPages, rawStart));
        const end = Math.max(1, Math.min(maxPages, rawEnd));
        if (start <= end) {
          for (let p = start; p <= end; p++) {
            if (!seen.has(p - 1)) {
              seen.add(p - 1);
              indices.push(p - 1);
            }
          }
        }
      }
    } else {
      const p = parseInt(part, 10);
      if (!Number.isNaN(p) && p >= 1 && p <= maxPages) {
        indices.push(p - 1);
      }
    }
    if (indices.length > 0) {
      groups.push({
        label: formatPageIndicesLabel(indices),
        indices,
      });
    }
  }
  return groups;
}

export function buildFixedChunkGroups(totalPages: number, chunkSize: number): SplitPageGroup[] {
  const safeChunk = Math.max(1, Math.floor(chunkSize));
  const groups: SplitPageGroup[] = [];
  for (let start = 0; start < totalPages; start += safeChunk) {
    const indices: number[] = [];
    const end = Math.min(totalPages, start + safeChunk);
    for (let i = start; i < end; i++) {
      indices.push(i);
    }
    groups.push({
      label: formatPageIndicesLabel(indices),
      indices,
    });
  }
  return groups;
}

export function buildCutPointGroups(totalPages: number, cutAfterPages: number[]): SplitPageGroup[] {
  const sortedCuts = Array.from(
    new Set(cutAfterPages.filter((p) => p >= 1 && p < totalPages))
  ).sort((a, b) => a - b);
  const groups: SplitPageGroup[] = [];
  let startPage = 1;
  for (const cutAfter of sortedCuts) {
    const indices: number[] = [];
    for (let p = startPage; p <= cutAfter; p++) {
      indices.push(p - 1);
    }
    if (indices.length > 0) {
      groups.push({ label: formatPageIndicesLabel(indices), indices });
    }
    startPage = cutAfter + 1;
  }
  if (startPage <= totalPages) {
    const indices: number[] = [];
    for (let p = startPage; p <= totalPages; p++) {
      indices.push(p - 1);
    }
    groups.push({ label: formatPageIndicesLabel(indices), indices });
  }
  return groups;
}

export async function splitPdf(
  file: Blob,
  zeroBasedPageIndices: number[],
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(15);
  const buf = await file.arrayBuffer();
  const src = await PDFDocument.load(buf, { ignoreEncryption: true });
  onProgress?.(40);
  const total = src.getPageCount();
  const valid = zeroBasedPageIndices.filter((i) => i >= 0 && i < total);
  if (valid.length === 0) {
    throw new Error('Không có trang hợp lệ nào được chọn.');
  }

  const out = await PDFDocument.create();
  out.setProducer('PandaPDF');
  const copied = await out.copyPages(src, valid);
  copied.forEach((p) => out.addPage(p));
  onProgress?.(82);

  const outBytes = await out.save();
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

export async function splitPdfIntoMultipleFiles(
  file: Blob,
  baseName: string,
  groups: SplitPageGroup[],
  onProgress?: (percent: number) => void
): Promise<{ files: SplitPdfOutputFile[]; zipBlob: Blob }> {
  onProgress?.(8);
  const buf = await file.arrayBuffer();
  const src = await PDFDocument.load(buf, { ignoreEncryption: true });
  const total = src.getPageCount();

  const validGroups = groups
    .map((g) => ({
      label: g.label,
      indices: g.indices.filter((i) => i >= 0 && i < total),
    }))
    .filter((g) => g.indices.length > 0);

  if (validGroups.length === 0) {
    throw new Error('Không có khoảng trang hợp lệ nào để tách.');
  }

  const cleanBase =
    baseName
      .replace(/\.pdf$/i, '')
      .replace(/[\\/:*?"<>|]+/g, '-')
      .trim() || 'PandaPDF';

  const zip = new JSZip();
  const files: SplitPdfOutputFile[] = [];
  const padWidth = Math.max(2, String(validGroups.length).length);

  for (let i = 0; i < validGroups.length; i++) {
    const group = validGroups[i];
    const partDoc = await PDFDocument.create();
    partDoc.setProducer('PandaPDF');
    const copied = await partDoc.copyPages(src, group.indices);
    copied.forEach((p) => partDoc.addPage(p));
    const bytes = await partDoc.save();
    const blob = new Blob([bytes as BlobPart], { type: 'application/pdf' });
    const rangeLabel = group.label || formatPageIndicesLabel(group.indices);
    const safeRange = rangeLabel.replace(/[^0-9a-zA-Z_-]+/g, '_');
    const filename =
      group.indices.length === 1
        ? `${cleanBase}-trang-${String(group.indices[0] + 1).padStart(padWidth, '0')}.pdf`
        : `${cleanBase}-phan-${String(i + 1).padStart(padWidth, '0')}-tr${safeRange}.pdf`;

    zip.file(filename, bytes);
    files.push({
      id: `split_${i}_${Date.now()}`,
      filename,
      label: `Phần ${i + 1}`,
      pageRange: rangeLabel,
      pageCount: group.indices.length,
      blob,
      sizeBytes: blob.size,
    });
    onProgress?.(Math.min(88, Math.round(12 + ((i + 1) / validGroups.length) * 76)));
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  onProgress?.(100);
  return { files, zipBlob };
}

export async function extractPagesAsSeparateZip(
  file: Blob,
  zeroBasedPageIndices: number[],
  onProgress?: (percent: number) => void
): Promise<Blob> {
  const groups: SplitPageGroup[] = zeroBasedPageIndices.map((idx) => ({
    label: `${idx + 1}`,
    indices: [idx],
  }));
  const { zipBlob } = await splitPdfIntoMultipleFiles(file, 'trang', groups, onProgress);
  return zipBlob;
}

export async function organizePdf(
  file: Blob,
  pages: { sourceIndex: number; rotationDelta: number }[],
  onProgress?: (percent: number) => void
): Promise<Blob> {
  if (pages.length === 0) {
    throw new Error('Cần giữ lại ít nhất 1 trang để xuất PDF.');
  }
  onProgress?.(15);
  const buf = await file.arrayBuffer();
  const src = await PDFDocument.load(buf, { ignoreEncryption: true });
  onProgress?.(38);
  const out = await PDFDocument.create();
  out.setProducer('PandaPDF');

  const copied = await out.copyPages(
    src,
    pages.map((p) => p.sourceIndex)
  );

  copied.forEach((page, idx) => {
    const existingAngle = page.getRotation().angle;
    const delta = pages[idx].rotationDelta;
    if (delta !== 0) {
      page.setRotation(degrees(normalizePdfRotation(existingAngle + delta)));
    }
    out.addPage(page);
    onProgress?.(Math.min(90, Math.round(45 + ((idx + 1) / copied.length) * 45)));
  });

  const outBytes = await out.save();
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

function normalizePdfRotation(angle: number): 0 | 90 | 180 | 270 {
  const norm = ((Math.round(angle) % 360) + 360) % 360;
  if (norm === 90 || norm === 180 || norm === 270) return norm;
  return 0;
}

function getVisualPageMetrics(page: PDFPage): {
  width: number;
  height: number;
  rot: 0 | 90 | 180 | 270;
  visW: number;
  visH: number;
} {
  const { width, height } = page.getSize();
  const rot = normalizePdfRotation(page.getRotation().angle);
  const isQuarterTurn = rot === 90 || rot === 270;
  return {
    width,
    height,
    rot,
    visW: isQuarterTurn ? height : width,
    visH: isQuarterTurn ? width : height,
  };
}

async function drawVisualCanvasOnPdfPage(
  pdfDoc: PDFDocument,
  page: PDFPage,
  visualCanvas: HTMLCanvasElement,
  scale: number
): Promise<void> {
  const { width, height, rot } = getVisualPageMetrics(page);
  let exportCanvas = visualCanvas;

  if (rot !== 0) {
    exportCanvas = document.createElement('canvas');
    exportCanvas.width = Math.max(1, Math.round(width * scale));
    exportCanvas.height = Math.max(1, Math.round(height * scale));
    const ectx = exportCanvas.getContext('2d');
    if (ectx) {
      ectx.save();
      if (rot === 90) {
        ectx.translate(0, exportCanvas.height);
        ectx.rotate(-Math.PI / 2);
      } else if (rot === 180) {
        ectx.translate(exportCanvas.width, exportCanvas.height);
        ectx.rotate(Math.PI);
      } else if (rot === 270) {
        ectx.translate(exportCanvas.width, 0);
        ectx.rotate(Math.PI / 2);
      }
      ectx.drawImage(visualCanvas, 0, 0);
      ectx.restore();
    }
  }

  const res = await fetch(exportCanvas.toDataURL('image/png'));
  const overlayBytes = new Uint8Array(await res.arrayBuffer());
  const embedded = await pdfDoc.embedPng(overlayBytes);
  page.drawImage(embedded, { x: 0, y: 0, width, height });
}

export async function renderPdfPage(
  file: Blob,
  pageNumber: number,
  scale = 1.5,
  password?: string
): Promise<{ dataUrl: string; width: number; height: number }> {
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf), password });
  const pdf = await loadingTask.promise;
  const page = await pdf.getPage(Math.min(Math.max(1, pageNumber), pdf.numPages));
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  const dataUrl = canvas.toDataURL('image/jpeg', 0.88);
  await loadingTask.destroy();

  return { dataUrl, width: canvas.width, height: canvas.height };
}

export async function renderPdfThumbnailRange(
  file: Blob,
  startPage: number,
  endPage: number,
  targetWidth = 220
): Promise<{ pageNumber: number; dataUrl: string; width: number; height: number }[]> {
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;
  const from = Math.max(1, Math.min(pdf.numPages, startPage));
  const to = Math.max(from, Math.min(pdf.numPages, endPage));
  const results: { pageNumber: number; dataUrl: string; width: number; height: number }[] = [];

  for (let i = from; i <= to; i++) {
    const page = await pdf.getPage(i);
    const baseVp = page.getViewport({ scale: 1 });
    const scale = Math.min(1.5, targetWidth / baseVp.width);
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      results.push({
        pageNumber: i,
        dataUrl: canvas.toDataURL('image/jpeg', 0.78),
        width: canvas.width,
        height: canvas.height,
      });
    }
  }

  await loadingTask.destroy();
  return results;
}

export async function renderPdfThumbnails(
  file: Blob,
  targetWidth = 220,
  maxPages = 60
): Promise<{ pageNumber: number; dataUrl: string; width: number; height: number }[]> {
  return renderPdfThumbnailRange(file, 1, maxPages, targetWidth);
}

/**
 * Lossless structural PDF optimization: preserves 100% vector text, links & sharpness
 * by rewriting cross-reference tables with compressed object streams.
 */
export async function compressPdfLossless(
  file: Blob,
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(18);
  const buf = await file.arrayBuffer();
  const srcDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
  onProgress?.(55);
  const outDoc = await PDFDocument.create();
  outDoc.setProducer('PandaPDF');
  const indices = srcDoc.getPageIndices();
  const copied = await outDoc.copyPages(srcDoc, indices);
  copied.forEach((p) => outDoc.addPage(p));
  onProgress?.(85);
  const outBytes = await outDoc.save({ useObjectStreams: true, addDefaultPage: false });
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

export async function compressPdf(
  file: Blob,
  options: { dpi: number; quality: number; grayscale?: boolean },
  onProgress?: (percent: number) => void
): Promise<Blob> {
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;
  const outDoc = await PDFDocument.create();
  outDoc.setProducer('PandaPDF Compressor');

  const scale = options.dpi / 72;

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const origVp = page.getViewport({ scale: 1 });
    const renderVp = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(renderVp.width));
    canvas.height = Math.max(1, Math.round(renderVp.height));
    const ctx = canvas.getContext('2d', { willReadFrequently: !!options.grayscale });
    if (!ctx) continue;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: renderVp, canvas }).promise;

    if (options.grayscale) {
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imgData.data;
      for (let p = 0; p < d.length; p += 4) {
        const g = 0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2];
        d[p] = d[p + 1] = d[p + 2] = g;
      }
      ctx.putImageData(imgData, 0, 0);
    }

    const jpegDataUrl = canvas.toDataURL('image/jpeg', options.quality);
    const res = await fetch(jpegDataUrl);
    const imgBytes = new Uint8Array(await res.arrayBuffer());
    const embedded = await outDoc.embedJpg(imgBytes);

    const outPage = outDoc.addPage([origVp.width, origVp.height]);
    outPage.drawImage(embedded, {
      x: 0,
      y: 0,
      width: origVp.width,
      height: origVp.height,
    });

    onProgress?.(Math.round((i / pdf.numPages) * 100));
  }

  await loadingTask.destroy();
  const outBytes = await outDoc.save({ useObjectStreams: true, addDefaultPage: false });
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

export async function compressPdfSmart(
  file: Blob,
  options: {
    mode: 'lossless' | 'raster';
    dpi: number;
    quality: number;
    grayscale?: boolean;
  },
  onProgress?: (percent: number) => void
): Promise<{
  blob: Blob;
  usedMode: 'lossless' | 'raster' | 'original';
  originalBytes: number;
  outputBytes: number;
}> {
  const originalBytes = file.size;

  if (options.mode === 'lossless' && !options.grayscale) {
    const losslessBlob = await compressPdfLossless(file, onProgress);
    if (losslessBlob.size <= originalBytes) {
      return {
        blob: losslessBlob,
        usedMode: 'lossless',
        originalBytes,
        outputBytes: losslessBlob.size,
      };
    }
    return {
      blob: file,
      usedMode: 'original',
      originalBytes,
      outputBytes: originalBytes,
    };
  }

  const rasterBlob = await compressPdf(
    file,
    { dpi: options.dpi, quality: options.quality, grayscale: options.grayscale },
    (p) => onProgress?.(Math.min(88, p))
  );

  // If user explicitly requested grayscale conversion, keep the grayscale rasterized output
  if (options.grayscale) {
    onProgress?.(100);
    return {
      blob: rasterBlob,
      usedMode: 'raster',
      originalBytes,
      outputBytes: rasterBlob.size,
    };
  }

  // Size guard: never bloat an already-compact vector/text PDF by forcing a larger raster output
  if (rasterBlob.size >= originalBytes) {
    try {
      const losslessBlob = await compressPdfLossless(file);
      onProgress?.(100);
      if (losslessBlob.size < originalBytes) {
        return {
          blob: losslessBlob,
          usedMode: 'lossless',
          originalBytes,
          outputBytes: losslessBlob.size,
        };
      }
    } catch {
      // Fall back to keeping original file
    }
    onProgress?.(100);
    return {
      blob: file,
      usedMode: 'original',
      originalBytes,
      outputBytes: originalBytes,
    };
  }

  onProgress?.(100);
  return {
    blob: rasterBlob,
    usedMode: 'raster',
    originalBytes,
    outputBytes: rasterBlob.size,
  };
}

export interface TargetSizeCompressResult {
  blob: Blob;
  originalBytes: number;
  outputBytes: number;
  targetBytes: number;
  achievedDpi: number;
  achievedQuality: number;
  usedGrayscale: boolean;
  metTarget: boolean;
  usedMode: 'original' | 'lossless' | 'target-raster';
}

/**
 * Target-Size Smart PDF Compressor (e.g. < 1MB, < 2MB, < 5MB for Vietnamese e-Government / Tax / BHXH / Email):
 * Uses a fast render-once-per-DPI + binary-search JPEG quality solver with light 300-DPI-style
 * text stroke sharpening so small text stays crisp & legible while fitting strictly under `targetBytes`!
 */
export async function compressPdfToTargetSize(
  file: Blob,
  options: {
    targetBytes: number;
    allowGrayscaleFallback?: boolean;
    preferGrayscale?: boolean;
  },
  onProgress?: (percent: number, note?: string) => void
): Promise<TargetSizeCompressResult> {
  const originalBytes = file.size;
  // Aim for 96% of strict limit so container overhead never pushes e.g. 1.00MB over 1.00MB portal cap
  const safeTarget = Math.max(48 * 1024, Math.floor(options.targetBytes * 0.96));

  // If file is already comfortably under target and user didn't force grayscale, try lossless first
  if (originalBytes <= safeTarget && !options.preferGrayscale) {
    onProgress?.(35, 'Tệp đã nhỏ hơn mức mục tiêu — đang tối ưu cấu trúc giữ nguyên chữ...');
    try {
      const lossless = await compressPdfLossless(file, (p) =>
        onProgress?.(35 + Math.round(p * 0.65))
      );
      if (lossless.size <= originalBytes) {
        return {
          blob: lossless,
          originalBytes,
          outputBytes: lossless.size,
          targetBytes: options.targetBytes,
          achievedDpi: 300,
          achievedQuality: 1,
          usedGrayscale: false,
          metTarget: true,
          usedMode: 'lossless',
        };
      }
    } catch {
      // Keep original
    }
    onProgress?.(100, 'Tệp gốc đã đạt chuẩn dung lượng mục tiêu');
    return {
      blob: file,
      originalBytes,
      outputBytes: originalBytes,
      targetBytes: options.targetBytes,
      achievedDpi: 300,
      achievedQuality: 1,
      usedGrayscale: false,
      metTarget: true,
      usedMode: 'original',
    };
  }

  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;
  const pageCount = Math.max(1, pdf.numPages);

  // Estimate smart DPI ladder from per-page byte budget so we converge in 1-2 render passes!
  const bytesPerPage = safeTarget / pageCount;
  const startDpi =
    bytesPerPage >= 320 * 1024
      ? 210
      : bytesPerPage >= 150 * 1024
      ? 165
      : bytesPerPage >= 80 * 1024
      ? 135
      : bytesPerPage >= 45 * 1024
      ? 110
      : 88;

  const dpiLadder = [startDpi, 150, 120, 96, 76, 60]
    .filter((d, idx, arr) => d <= startDpi && arr.indexOf(d) === idx);

  const buildPdfFromCanvases = async (
    renderedPages: { canvas: HTMLCanvasElement; origW: number; origH: number }[],
    quality: number
  ): Promise<Blob> => {
    const outDoc = await PDFDocument.create();
    outDoc.setProducer('PandaPDF Target-Size Compressor');
    for (const item of renderedPages) {
      const jpegDataUrl = item.canvas.toDataURL('image/jpeg', quality);
      const res = await fetch(jpegDataUrl);
      const imgBytes = new Uint8Array(await res.arrayBuffer());
      const embedded = await outDoc.embedJpg(imgBytes);
      const outPage = outDoc.addPage([item.origW, item.origH]);
      outPage.drawImage(embedded, {
        x: 0,
        y: 0,
        width: item.origW,
        height: item.origH,
      });
    }
    const outBytes = await outDoc.save({ useObjectStreams: true, addDefaultPage: false });
    return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
  };

  let bestResult: TargetSizeCompressResult | null = null;

  try {
    const modesToTry: boolean[] = options.preferGrayscale
      ? [true]
      : options.allowGrayscaleFallback !== false
      ? [false, true]
      : [false];

    let stepIdx = 0;
    const totalStepsEstimate = Math.max(2, dpiLadder.length + (modesToTry.length > 1 ? 1 : 0));

    for (const useGray of modesToTry) {
      const ladderForMode = useGray ? dpiLadder.slice(-3) : dpiLadder;
      for (const dpi of ladderForMode) {
        stepIdx++;
        const basePct = Math.min(82, Math.round((stepIdx / totalStepsEstimate) * 72));
        onProgress?.(
          basePct,
          `Đang tối ưu ${dpi} DPI${useGray ? ' (Thang xám)' : ''} cho ${pageCount} trang...`
        );

        const scale = dpi / 72;
        const renderedPages: { canvas: HTMLCanvasElement; origW: number; origH: number }[] = [];
        for (let i = 1; i <= pageCount; i++) {
          const page = await pdf.getPage(i);
          const origVp = page.getViewport({ scale: 1 });
          const renderVp = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(renderVp.width));
          canvas.height = Math.max(1, Math.round(renderVp.height));
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) continue;
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport: renderVp, canvas }).promise;

          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          if (useGray) {
            const d = imgData.data;
            for (let p = 0; p < d.length; p += 4) {
              const g = (d[p] * 77 + d[p + 1] * 150 + d[p + 2] * 29) >> 8;
              d[p] = d[p + 1] = d[p + 2] = g;
            }
          }
          // Gentle text-aware sharpening keeps small Vietnamese diacritics sharp even at compact 96-150 DPI!
          applyTextStrokeSuperResSharpen(imgData.data, canvas.width, canvas.height, dpi < 140 ? 0.65 : 0.42);
          ctx.putImageData(imgData, 0, 0);

          renderedPages.push({ canvas, origW: origVp.width, origH: origVp.height });
        }

        // First check min quality (0.36) to see if this DPI can meet target at all
        const minBlob = await buildPdfFromCanvases(renderedPages, 0.36);
        if (!bestResult || minBlob.size < bestResult.outputBytes) {
          bestResult = {
            blob: minBlob,
            originalBytes,
            outputBytes: minBlob.size,
            targetBytes: options.targetBytes,
            achievedDpi: dpi,
            achievedQuality: 0.36,
            usedGrayscale: useGray,
            metTarget: minBlob.size <= options.targetBytes,
            usedMode: 'target-raster',
          };
        }

        if (minBlob.size <= safeTarget) {
          // Binary search highest quality in [0.36 .. 0.90] that stays <= safeTarget!
          let lo = 0.36;
          let hi = 0.9;
          let bestQBlob = minBlob;
          let bestQ = 0.36;

          // Quick test at high quality 0.86 first
          const hiBlob = await buildPdfFromCanvases(renderedPages, 0.86);
          if (hiBlob.size <= safeTarget) {
            bestQBlob = hiBlob;
            bestQ = 0.86;
          } else {
            hi = 0.86;
            for (let iter = 0; iter < 4; iter++) {
              const mid = Number(((lo + hi) * 0.5).toFixed(2));
              const midBlob = await buildPdfFromCanvases(renderedPages, mid);
              if (midBlob.size <= safeTarget) {
                bestQBlob = midBlob;
                bestQ = mid;
                lo = mid;
              } else {
                hi = mid;
              }
            }
          }

          onProgress?.(100, `Đạt chuẩn ${dpi} DPI · chất lượng ${Math.round(bestQ * 100)}%`);
          return {
            blob: bestQBlob,
            originalBytes,
            outputBytes: bestQBlob.size,
            targetBytes: options.targetBytes,
            achievedDpi: dpi,
            achievedQuality: bestQ,
            usedGrayscale: useGray,
            metTarget: bestQBlob.size <= options.targetBytes,
            usedMode: 'target-raster',
          };
        }
      }
    }
  } finally {
    await loadingTask.destroy();
  }

  onProgress?.(100, 'Đã nén về mức dung lượng nhỏ nhất có thể');
  return (
    bestResult ?? {
      blob: file,
      originalBytes,
      outputBytes: originalBytes,
      targetBytes: options.targetBytes,
      achievedDpi: 72,
      achievedQuality: 0.4,
      usedGrayscale: false,
      metTarget: file.size <= options.targetBytes,
      usedMode: 'original',
    }
  );
}

/**
 * Fast embedded text extractor for offline Full-Text Search indexing when importing PDFs to Library.
 */
export async function extractPdfEmbeddedText(file: Blob, maxPages = 15): Promise<string> {
  try {
    const buf = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
    const pdf = await loadingTask.promise;
    const limit = Math.min(pdf.numPages, maxPages);
    const parts: string[] = [];
    for (let i = 1; i <= limit; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const pageStr = (content.items as Array<{ str?: string }>)
        .map((it) => it.str || '')
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (pageStr) parts.push(pageStr);
    }
    await loadingTask.destroy();
    return parts.join('\n').trim();
  } catch {
    return '';
  }
}

export async function pdfToImages(
  file: Blob,
  options: { format: 'png' | 'jpeg'; dpi: number },
  onProgress?: (percent: number) => void
): Promise<{ images: { pageNumber: number; dataUrl: string; blob: Blob }[]; zipBlob: Blob }> {
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;
  const scale = options.dpi / 72;
  const mime = options.format === 'png' ? 'image/png' : 'image/jpeg';
  const ext = options.format === 'png' ? 'png' : 'jpg';

  const zip = new JSZip();
  const images: { pageNumber: number; dataUrl: string; blob: Blob }[] = [];

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;

    const dataUrl = canvas.toDataURL(mime, options.format === 'jpeg' ? 0.92 : undefined);
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    images.push({ pageNumber: i, dataUrl, blob });
    zip.file(`trang-${String(i).padStart(2, '0')}.${ext}`, blob);

    onProgress?.(Math.round((i / pdf.numPages) * 100));
  }

  await loadingTask.destroy();
  const zipBlob = await zip.generateAsync({ type: 'blob' });
  return { images, zipBlob };
}

function getPdfObjectSafe<T>(
  store: { has?: (name: string) => boolean; get: (name: string, cb?: (obj: unknown) => void) => unknown },
  name: string,
  timeoutMs = 2500
): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val: T | null) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      resolve(val);
    };
    const timer = window.setTimeout(() => finish(null), timeoutMs);
    try {
      if (typeof store.has === 'function' && store.has(name)) {
        const direct = store.get(name);
        if (direct) {
          finish(direct as T);
          return;
        }
      }
      store.get(name, (obj: unknown) => finish((obj as T) ?? null));
    } catch {
      finish(null);
    }
  });
}

/**
 * Extract embedded image XObjects directly from inside PDF pages
 */
export async function extractImagesFromPdf(
  file: Blob,
  onProgress?: (percent: number) => void
): Promise<{ images: { id: string; pageNumber: number; width: number; height: number; dataUrl: string; blob: Blob }[]; zipBlob: Blob | null }> {
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;

  const zip = new JSZip();
  const extracted: { id: string; pageNumber: number; width: number; height: number; dataUrl: string; blob: Blob }[] = [];
  const seenNames = new Set<string>();

  type PdfJsImageObj = {
    width?: number;
    height?: number;
    data?: Uint8ClampedArray | Uint8Array;
    bitmap?: ImageBitmap;
    kind?: number;
  };

  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    // Trigger rendering onto a tiny offscreen canvas so all page image objects are decoded
    const vp = page.getViewport({ scale: 0.5 });
    const tmpCanvas = document.createElement('canvas');
    tmpCanvas.width = Math.max(1, Math.round(vp.width));
    tmpCanvas.height = Math.max(1, Math.round(vp.height));
    const tmpCtx = tmpCanvas.getContext('2d');
    if (tmpCtx) {
      await page.render({ canvasContext: tmpCtx, viewport: vp, canvas: tmpCanvas }).promise;
    }

    const opList = await page.getOperatorList();
    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      if (
        fn === pdfjsLib.OPS.paintImageXObject ||
        fn === pdfjsLib.OPS.paintImageXObjectRepeat ||
        fn === pdfjsLib.OPS.paintInlineImageXObject
      ) {
        try {
          const arg = opList.argsArray[i]?.[0];
          let imgObj: PdfJsImageObj | null = null;
          let key = `p${p}_idx${i}`;

          if (typeof arg === 'string') {
            const isCommon = arg.startsWith('g_');
            const dedupeKey = isCommon ? arg : `${p}_${arg}`;
            key = dedupeKey;
            if (seenNames.has(dedupeKey)) continue;
            seenNames.add(dedupeKey);

            if (isCommon && page.commonObjs) {
              imgObj = await getPdfObjectSafe<PdfJsImageObj>(page.commonObjs, arg);
            }
            if (!imgObj) {
              imgObj = await getPdfObjectSafe<PdfJsImageObj>(page.objs, arg);
            }
            if (!imgObj && !isCommon && page.commonObjs) {
              imgObj = await getPdfObjectSafe<PdfJsImageObj>(page.commonObjs, arg, 800);
            }
          } else if (arg && typeof arg === 'object') {
            imgObj = arg as PdfJsImageObj;
          }

          if (!imgObj || !imgObj.width || !imgObj.height || imgObj.width < 24 || imgObj.height < 24) {
            continue;
          }

          const canvas = document.createElement('canvas');
          canvas.width = imgObj.width;
          canvas.height = imgObj.height;
          const ctx = canvas.getContext('2d');
          if (!ctx) continue;

          if (imgObj.bitmap) {
            ctx.drawImage(imgObj.bitmap, 0, 0);
          } else if (imgObj.data) {
            const raw = imgObj.data;
            const pixelCount = imgObj.width * imgObj.height;
            const rgba = new Uint8ClampedArray(pixelCount * 4);

            if (raw.length === pixelCount * 4) {
              rgba.set(raw);
            } else if (raw.length === pixelCount * 3) {
              for (let k = 0, j = 0; k < raw.length; k += 3, j += 4) {
                rgba[j] = raw[k];
                rgba[j + 1] = raw[k + 1];
                rgba[j + 2] = raw[k + 2];
                rgba[j + 3] = 255;
              }
            } else if (raw.length === pixelCount) {
              for (let k = 0, j = 0; k < raw.length; k++, j += 4) {
                rgba[j] = rgba[j + 1] = rgba[j + 2] = raw[k];
                rgba[j + 3] = 255;
              }
            } else {
              continue;
            }
            ctx.putImageData(new ImageData(rgba, imgObj.width, imgObj.height), 0, 0);
          } else {
            continue;
          }

          const dataUrl = canvas.toDataURL('image/png');
          const res = await fetch(dataUrl);
          const blob = await res.blob();
          extracted.push({
            id: key,
            pageNumber: p,
            width: imgObj.width,
            height: imgObj.height,
            dataUrl,
            blob,
          });
          zip.file(`hinh-${String(extracted.length).padStart(2, '0')}-trang${p}.png`, blob);
        } catch {
          // Skip unreadable XObject
        }
      }
    }

    onProgress?.(Math.round((p / pdf.numPages) * 100));
  }

  await loadingTask.destroy();
  const zipBlob = extracted.length > 0 ? await zip.generateAsync({ type: 'blob' }) : null;
  return { images: extracted, zipBlob };
}

/**
 * Real password-protected PDF creation using jsPDF encryption (RC4-128)
 */
export async function protectPdfWithPassword(
  file: Blob,
  options: {
    userPassword: string;
    ownerPassword?: string;
    allowPrint: boolean;
    allowCopy: boolean;
    title?: string;
  },
  onProgress?: (percent: number) => void
): Promise<Blob> {
  if (!options.userPassword.trim()) {
    throw new Error('Vui lòng nhập mật khẩu mở tệp PDF.');
  }

  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;

  const permissions: ('print' | 'modify' | 'copy' | 'annot-forms')[] = [];
  if (options.allowPrint) permissions.push('print');
  if (options.allowCopy) permissions.push('copy');

  const firstPage = await pdf.getPage(1);
  const firstVp = firstPage.getViewport({ scale: 1 });
  const doc = new jsPDF({
    unit: 'pt',
    format: [firstVp.width, firstVp.height],
    orientation: firstVp.width > firstVp.height ? 'landscape' : 'portrait',
    encryption: {
      userPassword: options.userPassword,
      ownerPassword: options.ownerPassword?.trim() || `${options.userPassword}_owner`,
      userPermissions: permissions,
    },
  });

  if (options.title) {
    doc.setProperties({ title: options.title, creator: 'PandaPDF' });
  }

  const renderScale = 2.0;

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const baseVp = page.getViewport({ scale: 1 });
    const renderVp = page.getViewport({ scale: renderScale });

    if (i > 1) {
      doc.addPage(
        [baseVp.width, baseVp.height],
        baseVp.width > baseVp.height ? 'landscape' : 'portrait'
      );
    }

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(renderVp.width));
    canvas.height = Math.max(1, Math.round(renderVp.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: renderVp, canvas }).promise;

    const imgData = canvas.toDataURL('image/jpeg', 0.9);
    doc.addImage(imgData, 'JPEG', 0, 0, baseVp.width, baseVp.height);
    onProgress?.(Math.round((i / pdf.numPages) * 100));
  }

  await loadingTask.destroy();
  return doc.output('blob');
}

/**
 * Unlock a password-protected PDF using pdfjs-dist decryption + rebuild clean PDF
 */
export async function unlockPdfWithPassword(
  file: Blob,
  password: string,
  onProgress?: (percent: number) => void
): Promise<Blob> {
  const buf = await file.arrayBuffer();
  let pdf: pdfjsLib.PDFDocumentProxy;
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf), password });

  try {
    pdf = await loadingTask.promise;
  } catch {
    throw new Error('Mật khẩu không chính xác hoặc tệp PDF không thể giải mã.');
  }

  const outDoc = await PDFDocument.create();
  outDoc.setProducer('PandaPDF Unlocker');

  const scale = 2.0;
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const origVp = page.getViewport({ scale: 1 });
    const renderVp = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(renderVp.width));
    canvas.height = Math.max(1, Math.round(renderVp.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: renderVp, canvas }).promise;

    const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.92);
    const res = await fetch(jpegDataUrl);
    const imgBytes = new Uint8Array(await res.arrayBuffer());
    const embedded = await outDoc.embedJpg(imgBytes);

    const outPage = outDoc.addPage([origVp.width, origVp.height]);
    outPage.drawImage(embedded, { x: 0, y: 0, width: origVp.width, height: origVp.height });
    onProgress?.(Math.round((i / pdf.numPages) * 100));
  }

  await loadingTask.destroy();
  const outBytes = await outDoc.save();
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

/**
 * Vector PDF Overlay: Composite overlay PDF onto base PDF pages
 */
export async function overlayPdfs(
  baseFile: Blob,
  overlayFile: Blob,
  options: { mode: 'repeat-first' | 'page-by-page'; opacity: number },
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(10);
  const [baseBuf, overBuf] = await Promise.all([
    baseFile.arrayBuffer(),
    overlayFile.arrayBuffer(),
  ]);

  const baseDoc = await PDFDocument.load(baseBuf, { ignoreEncryption: true });
  const overDoc = await PDFDocument.load(overBuf, { ignoreEncryption: true });

  const basePages = baseDoc.getPages();
  const overPageCount = overDoc.getPageCount();
  if (overPageCount === 0) throw new Error('Tệp lớp phủ không có trang nào.');

  const embeddedFirst = await baseDoc.embedPage(overDoc.getPage(0));

  for (let i = 0; i < basePages.length; i++) {
    const targetPage = basePages[i];
    const { width, height, rot, visW, visH } = getVisualPageMetrics(targetPage);

    const embedded =
      options.mode === 'page-by-page' && i < overPageCount
        ? await baseDoc.embedPage(overDoc.getPage(i))
        : embeddedFirst;

    if (rot === 90) {
      targetPage.drawPage(embedded, {
        x: width,
        y: 0,
        width: visW,
        height: visH,
        rotate: degrees(90),
        opacity: options.opacity,
      });
    } else if (rot === 180) {
      targetPage.drawPage(embedded, {
        x: width,
        y: height,
        width: visW,
        height: visH,
        rotate: degrees(180),
        opacity: options.opacity,
      });
    } else if (rot === 270) {
      targetPage.drawPage(embedded, {
        x: 0,
        y: height,
        width: visW,
        height: visH,
        rotate: degrees(-90),
        opacity: options.opacity,
      });
    } else {
      targetPage.drawPage(embedded, {
        x: 0,
        y: 0,
        width,
        height,
        opacity: options.opacity,
      });
    }
    onProgress?.(Math.min(92, Math.round(18 + ((i + 1) / Math.max(1, basePages.length)) * 74)));
  }

  const outBytes = await baseDoc.save();
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

/**
 * Visual pixel-diff comparison between two PDF files for a given page
 */
export async function comparePdfPages(
  fileA: Blob,
  fileB: Blob,
  pageNumber: number,
  onProgress?: (percent: number) => void
): Promise<{
  imageA: string;
  imageB: string;
  diffImage: string;
  diffPercent: number;
  pagesA: number;
  pagesB: number;
}> {
  onProgress?.(12);
  const [bufA, bufB] = await Promise.all([fileA.arrayBuffer(), fileB.arrayBuffer()]);
  const taskA = pdfjsLib.getDocument({ data: new Uint8Array(bufA) });
  const taskB = pdfjsLib.getDocument({ data: new Uint8Array(bufB) });
  const [pdfA, pdfB] = await Promise.all([taskA.promise, taskB.promise]);
  onProgress?.(30);

  const pagesA = pdfA.numPages;
  const pagesB = pdfB.numPages;

  const renderToCanvas = async (pdf: pdfjsLib.PDFDocumentProxy, pNum: number, targetW?: number, targetH?: number) => {
    const canvas = document.createElement('canvas');
    if (pNum > pdf.numPages) {
      canvas.width = targetW || 720;
      canvas.height = targetH || 1000;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return canvas;
    }
    const page = await pdf.getPage(pNum);
    const vp1 = page.getViewport({ scale: 1 });
    const scale = targetW ? targetW / vp1.width : Math.min(1.5, 900 / vp1.width);
    const vp = page.getViewport({ scale });
    canvas.width = targetW || Math.round(vp.width);
    canvas.height = targetH || Math.round(vp.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
    return canvas;
  };

  const cA = await renderToCanvas(pdfA, pageNumber);
  onProgress?.(58);
  const cB = await renderToCanvas(pdfB, pageNumber, cA.width, cA.height);
  onProgress?.(82);

  const ctxA = cA.getContext('2d', { willReadFrequently: true })!;
  const ctxB = cB.getContext('2d', { willReadFrequently: true })!;
  const dA = ctxA.getImageData(0, 0, cA.width, cA.height).data;
  const dB = ctxB.getImageData(0, 0, cB.width, cB.height).data;

  const cDiff = document.createElement('canvas');
  cDiff.width = cA.width;
  cDiff.height = cA.height;
  const ctxDiff = cDiff.getContext('2d')!;
  const diffData = ctxDiff.createImageData(cA.width, cA.height);
  const out = diffData.data;

  let changedPixels = 0;
  const totalPixels = cA.width * cA.height;

  for (let i = 0; i < dA.length; i += 4) {
    const dr = Math.abs(dA[i] - dB[i]);
    const dg = Math.abs(dA[i + 1] - dB[i + 1]);
    const db = Math.abs(dA[i + 2] - dB[i + 2]);
    if (dr + dg + db > 42) {
      changedPixels++;
      out[i] = 225;
      out[i + 1] = 29;
      out[i + 2] = 72;
      out[i + 3] = 255;
    } else {
      // Soft faded grayscale context of unchanged content
      const gray = Math.round(0.299 * dB[i] + 0.587 * dB[i + 1] + 0.114 * dB[i + 2]);
      const soft = Math.min(255, Math.round(gray * 0.45 + 140));
      out[i] = soft;
      out[i + 1] = soft;
      out[i + 2] = soft;
      out[i + 3] = 255;
    }
  }
  ctxDiff.putImageData(diffData, 0, 0);

  const result = {
    imageA: cA.toDataURL('image/jpeg', 0.85),
    imageB: cB.toDataURL('image/jpeg', 0.85),
    diffImage: cDiff.toDataURL('image/png'),
    diffPercent: Number(((changedPixels / Math.max(1, totalPixels)) * 100).toFixed(2)),
    pagesA,
    pagesB,
  };

  await Promise.all([taskA.destroy(), taskB.destroy()]);
  onProgress?.(100);
  return result;
}

export interface RedactionBox {
  id: string;
  pageNumber: number; // 1-based
  kind?: 'rect' | 'brush';
  xNorm: number;
  yNorm: number;
  wNorm: number;
  hNorm: number;
  /** Optional freehand finger-swipe redaction stroke points (0..1) when kind === 'brush' */
  points?: { x: number; y: number }[];
  /** Brush stroke thickness normalized to page width (default 0.032) */
  brushRadiusNorm?: number;
  color: '#000000' | '#FFFFFF' | 'pixelate';
}

/**
 * True Irreversible PDF Redaction (Permanent Pixel Burn-In + Text Layer & Metadata Stripping):
 * Rasterizes every page at high resolution (~216 DPI), permanently overwrites/destroys all underlying
 * pixel data beneath every rectangular box AND freehand finger-swipe stroke (black, white, or
 * irreversible coarse mosaic pixelation), strips hidden text layers & original PDF metadata so
 * redacted CCCD/bank numbers/prices/signatures can NEVER be copied, selected, or un-masked!
 */
export async function applyRedactionsToPdf(
  file: Blob,
  redactions: RedactionBox[],
  onProgress?: (percent: number) => void
): Promise<Blob> {
  if (redactions.length === 0) {
    throw new Error('Vui lòng kéo khung hoặc quét ngón tay che ít nhất 1 vùng thông tin trước khi xuất.');
  }
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;
  const outDoc = await PDFDocument.create();
  // Strip all source document metadata (Author/Title/Subject/Keywords) for privacy safety
  outDoc.setProducer('PandaPDF Secure Redactor');
  outDoc.setCreator('');

  const scale = 2.6; // ~187-216 DPI crisp raster burn-in

  const pixelateRegion = (
    ctx: CanvasRenderingContext2D,
    rx: number,
    ry: number,
    rw: number,
    rh: number,
    cw: number,
    ch: number
  ) => {
    const x0 = Math.max(0, Math.floor(rx));
    const y0 = Math.max(0, Math.floor(ry));
    const x1 = Math.min(cw, Math.ceil(rx + rw));
    const y1 = Math.min(ch, Math.ceil(ry + rh));
    if (x1 <= x0 || y1 <= y0) return;
    const bw = x1 - x0;
    const bh = y1 - y0;
    const block = Math.max(12, Math.round(Math.min(cw, ch) * 0.016));
    const img = ctx.getImageData(x0, y0, bw, bh);
    const d = img.data;
    // Destroy original pixels completely by overwriting each coarse block with solid neutral mosaic + subtle gray jitter
    for (let by = 0; by < bh; by += block) {
      for (let bx = 0; bx < bw; bx += block) {
        const yEnd = Math.min(bh, by + block);
        const xEnd = Math.min(bw, bx + block);
        let rS = 0;
        let gS = 0;
        let bS = 0;
        let cnt = 0;
        for (let y = by; y < yEnd; y++) {
          for (let x = bx; x < xEnd; x++) {
            const p = (y * bw + x) * 4;
            rS += d[p];
            gS += d[p + 1];
            bS += d[p + 2];
            cnt++;
          }
        }
        // Quantize aggressively to 64-step levels so original digits/characters cannot be reconstructed by de-pixelation!
        const q = (v: number) => Math.min(240, Math.max(30, Math.round(v / 64) * 64));
        const rr = q(rS / Math.max(1, cnt));
        const gg = q(gS / Math.max(1, cnt));
        const bb = q(bS / Math.max(1, cnt));
        for (let y = by; y < yEnd; y++) {
          for (let x = bx; x < xEnd; x++) {
            const p = (y * bw + x) * 4;
            d[p] = rr;
            d[p + 1] = gg;
            d[p + 2] = bb;
            d[p + 3] = 255;
          }
        }
      }
    }
    ctx.putImageData(img, x0, y0);
  };

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const origVp = page.getViewport({ scale: 1 });
    const renderVp = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(renderVp.width));
    canvas.height = Math.max(1, Math.round(renderVp.height));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) continue;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: renderVp, canvas }).promise;

    const pageItems = redactions.filter((r) => r.pageNumber === i);
    for (const item of pageItems) {
      if (item.kind === 'brush' && item.points && item.points.length > 0) {
        const radPx = Math.max(8, (item.brushRadiusNorm ?? 0.026) * canvas.width);
        if (item.color === 'pixelate') {
          // Compute bounding box of brush stroke and pixelate along each stamp circle
          for (const pt of item.points) {
            pixelateRegion(
              ctx,
              pt.x * canvas.width - radPx,
              pt.y * canvas.height - radPx,
              radPx * 2,
              radPx * 2,
              canvas.width,
              canvas.height
            );
          }
        } else {
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          ctx.strokeStyle = item.color;
          ctx.fillStyle = item.color;
          ctx.lineWidth = radPx * 2;
          if (item.points.length === 1) {
            ctx.beginPath();
            ctx.arc(item.points[0].x * canvas.width, item.points[0].y * canvas.height, radPx, 0, Math.PI * 2);
            ctx.fill();
          } else {
            ctx.beginPath();
            ctx.moveTo(item.points[0].x * canvas.width, item.points[0].y * canvas.height);
            for (let k = 1; k < item.points.length; k++) {
              ctx.lineTo(item.points[k].x * canvas.width, item.points[k].y * canvas.height);
            }
            ctx.stroke();
          }
          ctx.restore();
        }
      } else {
        const rx = item.xNorm * canvas.width;
        const ry = item.yNorm * canvas.height;
        const rw = item.wNorm * canvas.width;
        const rh = item.hNorm * canvas.height;
        if (item.color === 'pixelate') {
          pixelateRegion(ctx, rx, ry, rw, rh, canvas.width, canvas.height);
        } else {
          ctx.fillStyle = item.color;
          ctx.fillRect(rx, ry, rw, rh);
        }
      }
    }

    const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.93);
    const res = await fetch(jpegDataUrl);
    const imgBytes = new Uint8Array(await res.arrayBuffer());
    const embedded = await outDoc.embedJpg(imgBytes);
    const outPage = outDoc.addPage([origVp.width, origVp.height]);
    outPage.drawImage(embedded, { x: 0, y: 0, width: origVp.width, height: origVp.height });

    onProgress?.(Math.round((i / pdf.numPages) * 100));
  }

  await loadingTask.destroy();
  const outBytes = await outDoc.save({ useObjectStreams: true, addDefaultPage: false });
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

export type PdfTextFontFamily = string;

export interface PdfEditableTextBlock {
  id: string;
  pageNumber: number;
  text: string;
  xNorm: number;
  yNorm: number;
  wNorm: number;
  hNorm: number;
  baselineNorm: number;
  fontSizePt: number;
  fontFamily: PdfTextFontFamily;
  bold: boolean;
  italic: boolean;
  bgColor: string;
  textColor: string;
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((v) => v.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function sampleBlockColorsFromCanvas(
  ctx: CanvasRenderingContext2D,
  canvasW: number,
  canvasH: number,
  xPx: number,
  yPx: number,
  wPx: number,
  hPx: number
): { bgColor: string; textColor: string } {
  const clampX = (v: number) => Math.max(0, Math.min(canvasW - 1, Math.round(v)));
  const clampY = (v: number) => Math.max(0, Math.min(canvasH - 1, Math.round(v)));

  const sx0 = clampX(xPx - 4);
  const sy0 = clampY(yPx - 4);
  const sx1 = clampX(xPx + wPx + 4);
  const sy1 = clampY(yPx + hPx + 4);
  const rw = Math.max(1, sx1 - sx0 + 1);
  const rh = Math.max(1, sy1 - sy0 + 1);

  let imgData: ImageData;
  try {
    imgData = ctx.getImageData(sx0, sy0, rw, rh);
  } catch {
    return { bgColor: '#FFFFFF', textColor: '#1C2420' };
  }

  const data = imgData.data;
  const getPixel = (lx: number, ly: number): [number, number, number] => {
    const cx = Math.max(0, Math.min(rw - 1, lx));
    const cy = Math.max(0, Math.min(rh - 1, ly));
    const idx = (cy * rw + cx) * 4;
    return [data[idx], data[idx + 1], data[idx + 2]];
  };

  // Sample perimeter pixels just outside the text box to find background color
  const borderSamples: { r: number; g: number; b: number; lum: number }[] = [];
  const stepX = Math.max(1, Math.floor(rw / 18));
  for (let lx = 0; lx < rw; lx += stepX) {
    for (const ly of [0, 1, rh - 2, rh - 1]) {
      const [r, g, b] = getPixel(lx, ly);
      borderSamples.push({ r, g, b, lum: 0.299 * r + 0.587 * g + 0.114 * b });
    }
  }
  const stepY = Math.max(1, Math.floor(rh / 8));
  for (let ly = 0; ly < rh; ly += stepY) {
    for (const lx of [0, 1, rw - 2, rw - 1]) {
      const [r, g, b] = getPixel(lx, ly);
      borderSamples.push({ r, g, b, lum: 0.299 * r + 0.587 * g + 0.114 * b });
    }
  }

  borderSamples.sort((a, b) => a.lum - b.lum);
  const bgPick = borderSamples[Math.min(borderSamples.length - 1, Math.floor(borderSamples.length * 0.72))] || {
    r: 255,
    g: 255,
    b: 255,
    lum: 255,
  };

  const bgR = bgPick.r >= 245 && bgPick.g >= 245 && bgPick.b >= 245 ? 255 : bgPick.r;
  const bgG = bgPick.r >= 245 && bgPick.g >= 245 && bgPick.b >= 245 ? 255 : bgPick.g;
  const bgB = bgPick.r >= 245 && bgPick.g >= 245 && bgPick.b >= 245 ? 255 : bgPick.b;
  const bgColor = rgbToHex(bgR, bgG, bgB);

  // Sample interior pixels farthest from background to estimate ink color
  const inkCandidates: { r: number; g: number; b: number; dist: number }[] = [];
  const inX0 = Math.min(rw - 1, 3);
  const inY0 = Math.min(rh - 1, 3);
  const inX1 = Math.max(inX0 + 1, rw - 3);
  const inY1 = Math.max(inY0 + 1, rh - 3);
  const ixStep = Math.max(1, Math.floor((inX1 - inX0) / 36));
  const iyStep = Math.max(1, Math.floor((inY1 - inY0) / 14));

  for (let ly = inY0; ly < inY1; ly += iyStep) {
    for (let lx = inX0; lx < inX1; lx += ixStep) {
      const [r, g, b] = getPixel(lx, ly);
      const dist = Math.hypot(r - bgR, g - bgG, b - bgB);
      if (dist > 48) {
        inkCandidates.push({ r, g, b, dist });
      }
    }
  }

  let textColor = bgPick.lum < 120 ? '#FFFFFF' : '#1C2420';
  if (inkCandidates.length >= 2) {
    inkCandidates.sort((a, b) => b.dist - a.dist);
    const topCount = Math.max(1, Math.floor(inkCandidates.length * 0.25));
    let sr = 0;
    let sg = 0;
    let sb = 0;
    for (let i = 0; i < topCount; i++) {
      sr += inkCandidates[i].r;
      sg += inkCandidates[i].g;
      sb += inkCandidates[i].b;
    }
    const avgR = sr / topCount;
    const avgG = sg / topCount;
    const avgB = sb / topCount;
    const spread = Math.max(avgR, avgG, avgB) - Math.min(avgR, avgG, avgB);
    if (avgR < 52 && avgG < 52 && avgB < 52 && spread < 18) {
      textColor = '#111827';
    } else {
      textColor = rgbToHex(avgR, avgG, avgB);
    }
  }

  return { bgColor, textColor };
}

function detectFontStyle(fontName: string, styleFamily?: string): {
  fontFamily: PdfTextFontFamily;
  bold: boolean;
  italic: boolean;
} {
  const desc = `${fontName || ''} ${styleFamily || ''}`.toLowerCase();
  const bold = /bold|black|heavy|semibold|demibold|extrabold|(?<![a-z])bd(?![a-z])|[-,]b(?![a-z])/.test(desc);
  const italic = /italic|oblique|slant|[-,]it(?![a-z])/.test(desc);

  // Try resolving the real PDF font name first (Times New Roman, Arial, Calibri, Roboto, etc.)
  const primaryCandidate = (fontName || '').trim() || (styleFamily || '').trim();
  let fontFamily: PdfTextFontFamily = resolveFontInfo(primaryCandidate).id;

  // Fallback to generic styleFamily hint if PDF used an opaque internal name like "g_d0_f1"
  if (/^(g_d\d+_f\d+|f\d+|t\d+|c\d+_\d+)$/i.test(primaryCandidate.replace(/^[A-Z]{6}\+/, ''))) {
    if (/courier|mono|consolas|menlo|code|fixed/.test(desc)) {
      fontFamily = 'Courier New';
    } else if (
      !desc.includes('sans') &&
      /times|serif|garamond|cambria|georgia|minion|palatino|baskerville|bookman|century/.test(desc)
    ) {
      fontFamily = 'Times New Roman';
    } else {
      fontFamily = 'Arial';
    }
  }
  return { fontFamily, bold, italic };
}

/**
 * Render a PDF page once AND extract clickable, grouped text lines/blocks for direct in-place editing
 * on digital (print-exported) PDFs, complete with sampled background and ink colors.
 */
export async function renderPdfPageWithTextBlocks(
  file: Blob,
  pageNumber: number,
  scale = 1.5
): Promise<{
  dataUrl: string;
  width: number;
  height: number;
  pageWidthPt: number;
  pageHeightPt: number;
  blocks: PdfEditableTextBlock[];
}> {
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;
  const safePage = Math.max(1, Math.min(pageNumber, pdf.numPages));
  const page = await pdf.getPage(safePage);

  const renderVp = page.getViewport({ scale });
  const ptVp = page.getViewport({ scale: 1 });

  const canvas = document.createElement('canvas');
  canvas.width = Math.round(renderVp.width);
  canvas.height = Math.round(renderVp.height);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvas, canvasContext: ctx, viewport: renderVp }).promise;
  const dataUrl = canvas.toDataURL('image/jpeg', 0.92);

  // Extract positioned text items
  const content = await page.getTextContent();
  const styles = (content.styles || {}) as Record<string, { fontFamily?: string }>;

  interface RawRun {
    str: string;
    x: number;
    right: number;
    top: number;
    bottom: number;
    baselineY: number;
    fontSizePt: number;
    fontFamily: PdfTextFontFamily;
    bold: boolean;
    italic: boolean;
  }

  const runs: RawRun[] = [];
  for (const rawItem of content.items) {
    if (!('str' in rawItem) || typeof rawItem.str !== 'string') continue;
    if (rawItem.str.trim().length === 0) continue;

    const tx = pdfjsLib.Util.transform(ptVp.transform, rawItem.transform);
    const fontSizePt = Math.max(
      5,
      Math.hypot(tx[2], tx[3]) || Math.abs(rawItem.height) || Math.hypot(tx[0], tx[1]) || 11
    );
    if (fontSizePt < 4.5 || fontSizePt > 160) continue;

    // Skip strongly rotated vertical text runs (e.g. side watermarks) to avoid overlapping horizontal lines
    const angle = Math.abs(Math.atan2(tx[1], tx[0]));
    if (angle > 0.25 && Math.abs(angle - Math.PI) > 0.25) continue;

    const x = tx[4];
    const baselineY = tx[5];
    const measuredW =
      typeof rawItem.width === 'number' && rawItem.width > 0
        ? rawItem.width
        : rawItem.str.length * fontSizePt * 0.52;
    const w = Math.max(measuredW, fontSizePt * 0.35);
    const top = baselineY - fontSizePt * 0.88;
    const bottom = baselineY + fontSizePt * 0.26;

    if (x + w < 0 || x > ptVp.width || bottom < 0 || top > ptVp.height) continue;

    const styleMeta = detectFontStyle(rawItem.fontName || '', styles[rawItem.fontName || '']?.fontFamily);
    runs.push({
      str: rawItem.str,
      x,
      right: x + w,
      top,
      bottom,
      baselineY,
      fontSizePt,
      ...styleMeta,
    });
  }

  // Group runs into visual lines by baseline proximity
  runs.sort((a, b) => a.baselineY - b.baselineY || a.x - b.x);
  const lineGroups: RawRun[][] = [];
  for (const run of runs) {
    let placed = false;
    for (let i = lineGroups.length - 1; i >= Math.max(0, lineGroups.length - 6); i--) {
      const grp = lineGroups[i];
      const ref = grp[0];
      const tol = Math.max(ref.fontSizePt, run.fontSizePt) * 0.42;
      if (Math.abs(run.baselineY - ref.baselineY) <= tol) {
        grp.push(run);
        placed = true;
        break;
      }
    }
    if (!placed) {
      lineGroups.push([run]);
    }
  }

  // Split each line into column/segment blocks on wide horizontal gaps or major font-size changes
  const blocks: PdfEditableTextBlock[] = [];
  let blockIndex = 0;

  for (const grp of lineGroups) {
    grp.sort((a, b) => a.x - b.x);
    const segments: RawRun[][] = [];
    let current: RawRun[] = [grp[0]];

    for (let i = 1; i < grp.length; i++) {
      const prev = current[current.length - 1];
      const next = grp[i];
      const gap = next.x - prev.right;
      const maxFs = Math.max(prev.fontSizePt, next.fontSizePt);
      const minFs = Math.min(prev.fontSizePt, next.fontSizePt);
      const bigGap = gap > maxFs * 1.45;
      const fontJump = Math.abs(prev.fontSizePt - next.fontSizePt) > minFs * 0.48;

      if (bigGap || fontJump) {
        segments.push(current);
        current = [next];
      } else {
        current.push(next);
      }
    }
    segments.push(current);

    for (const seg of segments) {
      let text = '';
      for (let i = 0; i < seg.length; i++) {
        const cur = seg[i];
        if (i === 0) {
          text = cur.str;
        } else {
          const prev = seg[i - 1];
          const gap = cur.x - prev.right;
          const spaceThresh = Math.min(prev.fontSizePt, cur.fontSizePt) * 0.16;
          if (gap > spaceThresh && !text.endsWith(' ') && !cur.str.startsWith(' ')) {
            text += ' ' + cur.str;
          } else {
            text += cur.str;
          }
        }
      }

      const trimmedText = text.replace(/\s+/g, ' ').trim();
      if (!trimmedText) continue;

      const minX = Math.max(0, Math.min(...seg.map((r) => r.x)));
      const maxR = Math.min(ptVp.width, Math.max(...seg.map((r) => r.right)));
      const minTop = Math.max(0, Math.min(...seg.map((r) => r.top)));
      const maxBottom = Math.min(ptVp.height, Math.max(...seg.map((r) => r.bottom)));

      const bw = Math.max(4, maxR - minX);
      const bh = Math.max(6, maxBottom - minTop);

      // Weighted dominant font properties by character count
      let totalChars = 0;
      let weightedFs = 0;
      let weightedBase = 0;
      let boldChars = 0;
      let italicChars = 0;
      const familyWeights = new Map<string, number>();

      for (const r of seg) {
        const len = Math.max(1, r.str.trim().length);
        totalChars += len;
        weightedFs += r.fontSizePt * len;
        weightedBase += r.baselineY * len;
        if (r.bold) boldChars += len;
        if (r.italic) italicChars += len;
        familyWeights.set(r.fontFamily, (familyWeights.get(r.fontFamily) || 0) + len);
      }

      const avgFs = Math.round((weightedFs / totalChars) * 10) / 10;
      const avgBase = weightedBase / totalChars;
      let dominantFamily: PdfTextFontFamily = 'Be Vietnam Pro';
      let bestWeight = -1;
      for (const [fam, wt] of familyWeights.entries()) {
        if (wt > bestWeight) {
          bestWeight = wt;
          dominantFamily = fam;
        }
      }

      const sampled = sampleBlockColorsFromCanvas(
        ctx,
        canvas.width,
        canvas.height,
        minX * scale,
        minTop * scale,
        bw * scale,
        bh * scale
      );

      blockIndex += 1;
      blocks.push({
        id: `p${safePage}_b${blockIndex}`,
        pageNumber: safePage,
        text: trimmedText,
        xNorm: minX / ptVp.width,
        yNorm: minTop / ptVp.height,
        wNorm: bw / ptVp.width,
        hNorm: bh / ptVp.height,
        baselineNorm: avgBase / ptVp.height,
        fontSizePt: avgFs,
        fontFamily: dominantFamily,
        bold: boldChars > totalChars * 0.5,
        italic: italicChars > totalChars * 0.5,
        bgColor: sampled.bgColor,
        textColor: sampled.textColor,
      });
    }
  }

  await loadingTask.destroy();

  // Preload detected fonts quietly so live overlays match the exact PDF typography
  if (blocks.length > 0) {
    ensureFontsLoaded(blocks.map((b) => b.fontFamily)).catch(() => {});
  }

  return {
    dataUrl,
    width: canvas.width,
    height: canvas.height,
    pageWidthPt: ptVp.width,
    pageHeightPt: ptVp.height,
    blocks,
  };
}

export type PdfEditElement =
  | {
      id: string;
      type: 'replace-text';
      blockId: string;
      pageNumber: number;
      originalText: string;
      coverXNorm: number;
      coverYNorm: number;
      coverWNorm: number;
      coverHNorm: number;
      baselineNorm: number;
      text: string;
      color: string;
      bgColor: string;
      fontSizePt: number;
      fontFamily: PdfTextFontFamily;
      bold?: boolean;
      italic?: boolean;
    }
  | {
      id: string;
      type: 'text';
      pageNumber: number;
      xNorm: number;
      yNorm: number;
      text: string;
      color: string;
      fontSize: number;
      fontFamily?: PdfTextFontFamily;
    }
  | {
      id: string;
      type: 'rect';
      pageNumber: number;
      xNorm: number;
      yNorm: number;
      wNorm: number;
      hNorm: number;
      color: string;
      fillOpacity: number;
    }
  | {
      id: string;
      type: 'stroke';
      pageNumber: number;
      points: { xNorm: number; yNorm: number }[];
      color: string;
      width: number;
      opacity: number;
    }
  | {
      id: string;
      type: 'image';
      pageNumber: number;
      xNorm: number;
      yNorm: number;
      wNorm: number;
      dataUrl: string;
    };

function getCanvasFontStack(family?: PdfTextFontFamily): string {
  return getFontCssStack(family);
}

export async function applyEditAnnotationsToPdf(
  file: Blob,
  elements: PdfEditElement[],
  onProgress?: (percent: number) => void
): Promise<Blob> {
  if (elements.length === 0) {
    throw new Error('Bạn chưa thêm nội dung chỉnh sửa nào lên trang PDF.');
  }

  // Ensure all fonts referenced in text edits / annotations are loaded before rendering to Canvas
  const usedFonts = elements
    .map((el) => (el.type === 'replace-text' || el.type === 'text' ? el.fontFamily : undefined))
    .filter((f): f is string => Boolean(f));
  if (usedFonts.length > 0) {
    await ensureFontsLoaded(usedFonts);
  }

  const buf = await file.arrayBuffer();
  const pdfDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
  const pages = pdfDoc.getPages();

  for (let i = 0; i < pages.length; i++) {
    const pageNum = i + 1;
    const pageEls = elements.filter((e) => e.pageNumber === pageNum);
    if (pageEls.length === 0) {
      onProgress?.(Math.round((pageNum / pages.length) * 100));
      continue;
    }

    const page = pages[i];
    const { visW, visH } = getVisualPageMetrics(page);

    const scale = 3; // 216 DPI for crisp Vietnamese typography & clean text patches
    const visualCanvas = document.createElement('canvas');
    visualCanvas.width = Math.round(visW * scale);
    visualCanvas.height = Math.round(visH * scale);
    const ctx = visualCanvas.getContext('2d')!;
    ctx.scale(scale, scale);

    // Draw in-place text replacements first so highlights/annotations remain on top
    const orderedEls = [
      ...pageEls.filter((e) => e.type === 'replace-text'),
      ...pageEls.filter((e) => e.type !== 'replace-text'),
    ];

    for (const el of orderedEls) {
      ctx.save();
      if (el.type === 'replace-text') {
        const cx = el.coverXNorm * visW;
        const cy = el.coverYNorm * visH;
        const cw = el.coverWNorm * visW;
        const ch = el.coverHNorm * visH;
        const padX = Math.max(1.6, el.fontSizePt * 0.14);
        const padY = Math.max(1.4, el.fontSizePt * 0.14);

        if (el.bgColor && el.bgColor !== 'transparent') {
          ctx.fillStyle = el.bgColor;
          ctx.fillRect(cx - padX, cy - padY, cw + padX * 2, ch + padY * 2);
        }

        if (el.text.length > 0) {
          const weight = el.bold ? '700' : '400';
          const style = el.italic ? 'italic ' : '';
          ctx.fillStyle = el.color;
          ctx.font = `${style}${weight} ${el.fontSizePt}px ${getCanvasFontStack(el.fontFamily)}`;
          ctx.textBaseline = 'alphabetic';
          const lines = el.text.split('\n');
          const baseY = el.baselineNorm * visH;
          lines.forEach((line, idx) => {
            ctx.fillText(line, cx, baseY + idx * el.fontSizePt * 1.25);
          });
        }
      } else if (el.type === 'text') {
        ctx.fillStyle = el.color;
        ctx.font = `700 ${el.fontSize}px ${getCanvasFontStack(el.fontFamily || 'Be Vietnam Pro')}`;
        ctx.textBaseline = 'top';
        const lines = el.text.split('\n');
        lines.forEach((line, idx) => {
          ctx.fillText(line, el.xNorm * visW, el.yNorm * visH + idx * el.fontSize * 1.35);
        });
      } else if (el.type === 'rect') {
        ctx.globalAlpha = el.fillOpacity;
        ctx.fillStyle = el.color;
        ctx.fillRect(el.xNorm * visW, el.yNorm * visH, el.wNorm * visW, el.hNorm * visH);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = el.color;
        ctx.lineWidth = 1.5;
        ctx.strokeRect(el.xNorm * visW, el.yNorm * visH, el.wNorm * visW, el.hNorm * visH);
      } else if (el.type === 'stroke' && el.points.length > 1) {
        ctx.globalAlpha = el.opacity;
        ctx.strokeStyle = el.color;
        ctx.lineWidth = el.width;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        ctx.moveTo(el.points[0].xNorm * visW, el.points[0].yNorm * visH);
        for (let k = 1; k < el.points.length; k++) {
          ctx.lineTo(el.points[k].xNorm * visW, el.points[k].yNorm * visH);
        }
        ctx.stroke();
      } else if (el.type === 'image') {
        const img = await loadImageFromUrl(el.dataUrl);
        const drawW = el.wNorm * visW;
        const drawH = drawW * (img.height / Math.max(1, img.width));
        ctx.drawImage(img, el.xNorm * visW, el.yNorm * visH, drawW, drawH);
      }
      ctx.restore();
    }

    // Map visual canvas back to unrotated MediaBox canvas if page has /Rotate
    await drawVisualCanvasOnPdfPage(pdfDoc, page, visualCanvas, scale);
    onProgress?.(Math.round((pageNum / pages.length) * 100));
  }

  const outBytes = await pdfDoc.save();
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

/**
 * Extract readable text from all PDF pages (PDF -> TXT)
 */
export async function extractTextFromPdf(
  file: Blob,
  onProgress?: (percent: number) => void
): Promise<string> {
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;
  const chunks: string[] = [];

  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    const lineText = content.items
      .map((item) => ('str' in item ? item.str : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    chunks.push(`--- Trang ${i} ---\n${lineText || '(Trang ảnh không chứa lớp chữ — hãy dùng công cụ PDF OCR)'}`);
    onProgress?.(Math.round((i / pdf.numPages) * 100));
  }

  await loadingTask.destroy();
  return chunks.join('\n\n');
}

/**
 * Render Vietnamese-safe rich text / HTML / Markdown / DOCX content into crisp multi-page PDF
 */
export async function renderDocumentTextToPdf(options: {
  title?: string;
  subtitle?: string;
  bodyText: string;
  pageSize?: Exclude<PageSizeOption, 'fit'>;
  fontSize?: number;
  attachedImages?: string[];
  footerNote?: string;
}): Promise<Blob> {
  const pageSize = options.pageSize || 'a4';
  const [ptW, ptH] = PAGE_DIMS[pageSize];
  const scale = 2; // 144 DPI crisp canvas typography
  const cW = Math.round(ptW * scale);
  const cH = Math.round(ptH * scale);
  const marginX = 54 * scale;
  const marginTop = 54 * scale;
  const marginBottom = 56 * scale;
  const maxW = cW - marginX * 2;
  const baseFont = (options.fontSize || 12) * scale;
  const lineH = Math.round(baseFont * 1.55);

  const pageDataUrls: string[] = [];

  const createCanvasPage = () => {
    const canvas = document.createElement('canvas');
    canvas.width = cW;
    canvas.height = cH;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, cW, cH);
    return { canvas, ctx };
  };

  let { canvas, ctx } = createCanvasPage();
  let y = marginTop;

  const pushPage = () => {
    if (options.footerNote) {
      ctx.save();
      ctx.fillStyle = '#7A887F';
      ctx.font = `500 ${9 * scale}px "Plus Jakarta Sans", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText(
        `${options.footerNote} · Trang ${pageDataUrls.length + 1}`,
        cW / 2,
        cH - 26 * scale
      );
      ctx.restore();
    }
    pageDataUrls.push(canvas.toDataURL('image/jpeg', 0.92));
    const next = createCanvasPage();
    canvas = next.canvas;
    ctx = next.ctx;
    y = marginTop;
  };

  const ensureSpace = (needed: number) => {
    if (y + needed > cH - marginBottom) {
      pushPage();
    }
  };

  const breakLongWord = (word: string, availW: number): string[] => {
    if (ctx.measureText(word).width <= availW) return [word];
    const parts: string[] = [];
    let chunk = '';
    for (const ch of word) {
      if (ctx.measureText(chunk + ch).width > availW && chunk) {
        parts.push(chunk);
        chunk = ch;
      } else {
        chunk += ch;
      }
    }
    if (chunk) parts.push(chunk);
    return parts;
  };

  const wrapTextLines = (text: string, font: string, availW: number): string[] => {
    ctx.font = font;
    const rawWords = text.split(/\s+/).filter(Boolean);
    const words: string[] = [];
    for (const w of rawWords) {
      words.push(...breakLongWord(w, availW));
    }
    const lines: string[] = [];
    let line = '';
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width > availW && line) {
        lines.push(line);
        line = word;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(line);
    return lines.length > 0 ? lines : [''];
  };

  const drawWrapped = (text: string, font: string, color: string, lh: number, indent = 0) => {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textBaseline = 'top';
    const availW = Math.max(40, maxW - indent);
    const lines = wrapTextLines(text, font, availW);
    for (const ln of lines) {
      ensureSpace(lh);
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.textBaseline = 'top';
      ctx.fillText(ln, marginX + indent, y);
      y += lh;
    }
  };

  const drawTableBlock = (rows: string[][]) => {
    if (rows.length === 0) return;
    const colCount = Math.max(1, Math.min(8, Math.max(...rows.map((r) => r.length))));
    const colW = maxW / colCount;
    const cellPadX = 7 * scale;
    const cellPadY = 6 * scale;
    const cellFontSize = Math.max(9 * scale, Math.round(baseFont * 0.88));
    const cellLineH = Math.round(cellFontSize * 1.4);

    y += 4 * scale;
    rows.forEach((rawRow, rIdx) => {
      const isHeader = rIdx === 0;
      const cellFont = `${isHeader ? '700' : '400'} ${cellFontSize}px "Plus Jakarta Sans", sans-serif`;
      const cells = Array.from({ length: colCount }, (_, c) => (rawRow[c] || '').trim());
      const wrappedCells = cells.map((cell) =>
        wrapTextLines(cell, cellFont, Math.max(24, colW - cellPadX * 2))
      );
      const maxLines = Math.max(1, ...wrappedCells.map((l) => l.length));
      const rowH = maxLines * cellLineH + cellPadY * 2;

      ensureSpace(rowH + 2 * scale);

      // Row background
      if (isHeader) {
        ctx.fillStyle = '#EEF3EC';
        ctx.fillRect(marginX, y, maxW, rowH);
      } else if (rIdx % 2 === 0) {
        ctx.fillStyle = '#FAFBF9';
        ctx.fillRect(marginX, y, maxW, rowH);
      }

      // Borders & cell text
      ctx.strokeStyle = '#DCE5D9';
      ctx.lineWidth = 1 * scale;
      ctx.strokeRect(marginX, y, maxW, rowH);
      for (let c = 0; c < colCount; c++) {
        const cx = marginX + c * colW;
        if (c > 0) {
          ctx.beginPath();
          ctx.moveTo(cx, y);
          ctx.lineTo(cx, y + rowH);
          ctx.stroke();
        }
        ctx.font = cellFont;
        ctx.fillStyle = isHeader ? '#1C2420' : '#26332B';
        ctx.textBaseline = 'top';
        wrappedCells[c].forEach((ln, li) => {
          ctx.fillText(ln, cx + cellPadX, y + cellPadY + li * cellLineH);
        });
      }
      y += rowH;
    });
    y += 10 * scale;
  };

  if (options.title?.trim()) {
    drawWrapped(
      options.title.trim(),
      `800 ${Math.round(baseFont * 1.65)}px "Nunito", "Plus Jakarta Sans", sans-serif`,
      '#1C2420',
      Math.round(baseFont * 2.0)
    );
    y += 4 * scale;
  }

  if (options.subtitle?.trim()) {
    drawWrapped(
      options.subtitle.trim(),
      `600 ${Math.round(baseFont * 0.95)}px "Plus Jakarta Sans", sans-serif`,
      '#56655C',
      Math.round(baseFont * 1.4)
    );
    y += 8 * scale;
  }

  if (options.title?.trim() || options.subtitle?.trim()) {
    ctx.strokeStyle = '#DCE5D9';
    ctx.lineWidth = 1.5 * scale;
    ctx.beginPath();
    ctx.moveTo(marginX, y);
    ctx.lineTo(cW - marginX, y);
    ctx.stroke();
    y += 16 * scale;
  }

  const rawLines = options.bodyText.replace(/\r\n/g, '\n').split('\n');
  let tableBuffer: string[][] = [];

  const flushTable = () => {
    if (tableBuffer.length > 0) {
      drawTableBlock(tableBuffer);
      tableBuffer = [];
    }
  };

  for (const rawLine of rawLines) {
    const trimmed = rawLine.trim();
    const isTableLine = trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length > 2;
    if (isTableLine) {
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());
      // Ignore markdown separator rows like |---|---|
      const isSeparator = cells.every((c) => /^:?-{2,}:?$/.test(c));
      if (!isSeparator) {
        tableBuffer.push(cells);
      }
      continue;
    }

    flushTable();

    if (!trimmed) {
      y += Math.round(lineH * 0.55);
      continue;
    }
    if (trimmed.startsWith('### ')) {
      y += 4 * scale;
      drawWrapped(
        trimmed.slice(4),
        `700 ${Math.round(baseFont * 1.12)}px "Plus Jakarta Sans", sans-serif`,
        '#1C2420',
        Math.round(lineH * 1.12)
      );
      y += 2 * scale;
    } else if (trimmed.startsWith('## ')) {
      y += 6 * scale;
      drawWrapped(
        trimmed.slice(3),
        `700 ${Math.round(baseFont * 1.25)}px "Plus Jakarta Sans", sans-serif`,
        '#246A47',
        Math.round(lineH * 1.2)
      );
      y += 3 * scale;
    } else if (trimmed.startsWith('# ')) {
      y += 8 * scale;
      drawWrapped(
        trimmed.slice(2),
        `800 ${Math.round(baseFont * 1.45)}px "Nunito", "Plus Jakarta Sans", sans-serif`,
        '#1C2420',
        Math.round(lineH * 1.35)
      );
      y += 4 * scale;
    } else if (trimmed.startsWith('- ') || trimmed.startsWith('• ')) {
      drawWrapped(
        `•  ${trimmed.slice(2).replace(/\*\*(.+?)\*\*/g, '$1')}`,
        `400 ${baseFont}px "Plus Jakarta Sans", sans-serif`,
        '#1C2420',
        lineH,
        12 * scale
      );
    } else if (/^\*\*.+\*\*$/.test(trimmed)) {
      drawWrapped(
        trimmed.slice(2, -2),
        `700 ${baseFont}px "Plus Jakarta Sans", sans-serif`,
        '#1C2420',
        lineH
      );
    } else {
      drawWrapped(
        trimmed.replace(/\*\*(.+?)\*\*/g, '$1'),
        `400 ${baseFont}px "Plus Jakarta Sans", sans-serif`,
        '#1C2420',
        lineH
      );
    }
  }
  flushTable();

  if (options.attachedImages && options.attachedImages.length > 0) {
    for (const imgUrl of options.attachedImages) {
      try {
        const img = await loadImageFromUrl(imgUrl);
        const imgScale = Math.min(maxW / img.width, (cH * 0.42) / img.height);
        const drawW = img.width * imgScale;
        const drawH = img.height * imgScale;
        ensureSpace(drawH + 20 * scale);
        ctx.drawImage(img, marginX + (maxW - drawW) / 2, y + 6 * scale, drawW, drawH);
        y += drawH + 18 * scale;
      } catch {
        // Ignore bad image
      }
    }
  }

  // Push last page
  if (options.footerNote) {
    ctx.save();
    ctx.fillStyle = '#7A887F';
    ctx.font = `500 ${9 * scale}px "Plus Jakarta Sans", sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(
      `${options.footerNote} · Trang ${pageDataUrls.length + 1}`,
      cW / 2,
      cH - 26 * scale
    );
    ctx.restore();
  }
  pageDataUrls.push(canvas.toDataURL('image/jpeg', 0.92));

  return imagesToPdf(pageDataUrls, {
    pageSize,
    orientation: 'portrait',
    margin: 'none',
    quality: 0.92,
    title: options.title || 'Tai-lieu-PandaPDF',
  });
}

export interface SignaturePlacement {
  pageNumber: number; // 1-based
  signatureDataUrl: string;
  xNorm: number; // 0..1 from left
  yNorm: number; // 0..1 from top
  widthNorm: number; // 0.08..0.6
}

/**
 * Draws an embedded PDFImage at visual top-left coordinates (vx, vy, vw, vh),
 * accounting cleanly for any page /Rotate (0, 90, 180, 270) without rendering a full-page overlay PNG.
 */
function drawVisualImageRectOnPdfPage(
  page: PDFPage,
  embeddedImg: Awaited<ReturnType<PDFDocument['embedPng']>>,
  vx: number,
  vy: number,
  vw: number,
  vh: number,
  opacity = 1
): void {
  const { width, height, rot } = getVisualPageMetrics(page);
  if (rot === 90) {
    page.drawImage(embeddedImg, {
      x: vy + vh,
      y: vx,
      width: vw,
      height: vh,
      rotate: degrees(90),
      opacity,
    });
  } else if (rot === 180) {
    page.drawImage(embeddedImg, {
      x: width - vx,
      y: vy + vh,
      width: vw,
      height: vh,
      rotate: degrees(180),
      opacity,
    });
  } else if (rot === 270) {
    page.drawImage(embeddedImg, {
      x: width - vy - vh,
      y: height - vx,
      width: vw,
      height: vh,
      rotate: degrees(-90),
      opacity,
    });
  } else {
    page.drawImage(embeddedImg, {
      x: vx,
      y: height - vy - vh,
      width: vw,
      height: vh,
      opacity,
    });
  }
}

async function embedDataUrlAsPdfImage(
  pdfDoc: PDFDocument,
  dataUrl: string
): Promise<{ embedded: Awaited<ReturnType<PDFDocument['embedPng']>>; width: number; height: number }> {
  const isJpeg = /^data:image\/jpe?g/i.test(dataUrl);
  const isPng = /^data:image\/png/i.test(dataUrl);
  if (isPng || isJpeg) {
    const res = await fetch(dataUrl);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const embedded = isJpeg ? await pdfDoc.embedJpg(bytes) : await pdfDoc.embedPng(bytes);
    return { embedded, width: embedded.width, height: embedded.height };
  }
  // Convert WebP/SVG/other image data URLs to crisp PNG before embedding
  const img = await loadImageFromUrl(dataUrl);
  const c = document.createElement('canvas');
  c.width = Math.max(1, img.width);
  c.height = Math.max(1, img.height);
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0);
  const pngRes = await fetch(c.toDataURL('image/png'));
  const pngBytes = new Uint8Array(await pngRes.arrayBuffer());
  const embedded = await pdfDoc.embedPng(pngBytes);
  return { embedded, width: embedded.width, height: embedded.height };
}

export async function signPdf(
  file: Blob,
  placements: SignaturePlacement[],
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(10);
  const buf = await file.arrayBuffer();
  const pdfDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
  const pages = pdfDoc.getPages();

  // Cache embedded signatures so signing multiple pages reuses the exact same lightweight PNG XObject
  const embeddedCache = new Map<
    string,
    { embedded: Awaited<ReturnType<PDFDocument['embedPng']>>; width: number; height: number }
  >();

  const totalItems = Math.max(1, placements.length);
  for (let i = 0; i < placements.length; i++) {
    const item = placements[i];
    const page = pages[item.pageNumber - 1];
    if (!page) continue;

    let cached = embeddedCache.get(item.signatureDataUrl);
    if (!cached) {
      cached = await embedDataUrlAsPdfImage(pdfDoc, item.signatureDataUrl);
      embeddedCache.set(item.signatureDataUrl, cached);
    }

    const { visW, visH } = getVisualPageMetrics(page);
    const drawW = visW * item.widthNorm;
    const aspect = cached.height / Math.max(1, cached.width);
    const drawH = drawW * aspect;

    const vx = Math.max(0, Math.min(Math.max(0, visW - drawW), item.xNorm * visW));
    const vy = Math.max(0, Math.min(Math.max(0, visH - drawH), item.yNorm * visH));

    drawVisualImageRectOnPdfPage(page, cached.embedded, vx, vy, drawW, drawH);
    onProgress?.(Math.min(92, Math.round(16 + ((i + 1) / totalItems) * 76)));
  }

  const outBytes = await pdfDoc.save({ useObjectStreams: true, addDefaultPage: false });
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

function renderTextOverlayCanvas(options: {
  text: string;
  fontSize: number;
  color: string;
  opacity: number;
  angleDeg: number;
  width: number;
  height: number;
  tiled?: boolean;
  scale?: number;
}): { canvas: HTMLCanvasElement; scale: number } {
  const scale = options.scale ?? 1.5;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(options.width * scale));
  canvas.height = Math.max(1, Math.round(options.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.scale(scale, scale);
  ctx.globalAlpha = options.opacity;
  ctx.fillStyle = options.color;
  ctx.font = `700 ${options.fontSize}px "Be Vietnam Pro", "Plus Jakarta Sans", sans-serif`;
  ctx.textBaseline = 'middle';

  if (options.tiled) {
    ctx.textAlign = 'center';
    const stepX = Math.max(180, options.width / 2.2);
    const stepY = Math.max(150, options.height / 3.4);
    for (let y = stepY * 0.5; y < options.height; y += stepY) {
      for (let x = stepX * 0.5; x < options.width; x += stepX) {
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate((options.angleDeg * Math.PI) / 180);
        ctx.fillText(options.text, 0, 0);
        ctx.restore();
      }
    }
  } else {
    ctx.textAlign = 'center';
    ctx.save();
    ctx.translate(options.width / 2, options.height / 2);
    ctx.rotate((options.angleDeg * Math.PI) / 180);
    ctx.fillText(options.text, 0, 0);
    ctx.restore();
  }

  return { canvas, scale };
}

/**
 * Renders ONLY a tightly cropped PNG badge for a page number label (a few KB instead of a full-page PNG).
 */
async function embedCompactLabelPng(
  pdfDoc: PDFDocument,
  text: string,
  fontSize: number,
  color: string,
  opacity: number
): Promise<{ embedded: Awaited<ReturnType<PDFDocument['embedPng']>>; ptW: number; ptH: number }> {
  const scale = 3; // Crisp 216 DPI text on a tiny ~150x30px canvas
  const measureCanvas = document.createElement('canvas');
  const mctx = measureCanvas.getContext('2d');
  if (!mctx) throw new Error('Canvas unavailable');
  const font = `700 ${fontSize}px "Be Vietnam Pro", "Plus Jakarta Sans", sans-serif`;
  mctx.font = font;
  const textW = Math.ceil(mctx.measureText(text).width);
  const padX = 6;
  const padY = 4;
  const ptW = Math.max(12, textW + padX * 2);
  const ptH = Math.max(12, Math.ceil(fontSize * 1.4) + padY * 2);

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(ptW * scale));
  canvas.height = Math.max(1, Math.round(ptH * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.globalAlpha = opacity;
  ctx.fillStyle = color;
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, ptW / 2, ptH / 2);

  const res = await fetch(canvas.toDataURL('image/png'));
  const bytes = new Uint8Array(await res.arrayBuffer());
  const embedded = await pdfDoc.embedPng(bytes);
  return { embedded, ptW, ptH };
}

export async function watermarkPdf(
  file: Blob,
  options: {
    text: string;
    color: string;
    opacity: number;
    fontSize: number;
    angleDeg: number;
    tiled: boolean;
  },
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(10);
  const buf = await file.arrayBuffer();
  const pdfDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
  const pages = pdfDoc.getPages();
  const total = Math.max(1, pages.length);

  // Cache one embedded watermark XObject per unique page dimension so multi-page PDFs stay lightweight
  const wmCache = new Map<string, Awaited<ReturnType<PDFDocument['embedPng']>>>();

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const { visW, visH } = getVisualPageMetrics(page);
    const dimKey = `${Math.round(visW)}x${Math.round(visH)}`;
    let embedded = wmCache.get(dimKey);
    if (!embedded) {
      const { canvas } = renderTextOverlayCanvas({
        text: options.text || 'BẢN SAO',
        fontSize: options.fontSize,
        color: options.color,
        opacity: options.opacity,
        angleDeg: options.angleDeg,
        width: visW,
        height: visH,
        tiled: options.tiled,
        scale: 1.5,
      });
      const res = await fetch(canvas.toDataURL('image/png'));
      const bytes = new Uint8Array(await res.arrayBuffer());
      embedded = await pdfDoc.embedPng(bytes);
      wmCache.set(dimKey, embedded);
    }
    drawVisualImageRectOnPdfPage(page, embedded, 0, 0, visW, visH);
    onProgress?.(Math.min(92, Math.round(14 + ((i + 1) / total) * 78)));
  }

  const outBytes = await pdfDoc.save({ useObjectStreams: true, addDefaultPage: false });
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

export async function addPageNumbersPdf(
  file: Blob,
  options: {
    format: 'number' | 'of-total' | 'trang';
    position: 'bottom-center' | 'bottom-right' | 'bottom-left' | 'top-right';
    fontSize: number;
    startFrom: number;
  },
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(10);
  const buf = await file.arrayBuffer();
  const pdfDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
  const pages = pdfDoc.getPages();
  const total = pages.length;

  for (let i = 0; i < total; i++) {
    const page = pages[i];
    const { visW, visH } = getVisualPageMetrics(page);
    const num = i + options.startFrom;
    const label =
      options.format === 'trang'
        ? `Trang ${num} / ${total + options.startFrom - 1}`
        : options.format === 'of-total'
        ? `${num} / ${total + options.startFrom - 1}`
        : `${num}`;

    const { embedded, ptW, ptH } = await embedCompactLabelPng(
      pdfDoc,
      label,
      options.fontSize,
      '#1C2420',
      0.88
    );

    const padX = 24;
    const padY = 18;
    let vx = (visW - ptW) / 2;
    let vy = visH - padY - ptH;
    if (options.position === 'bottom-right') {
      vx = visW - padX - ptW;
      vy = visH - padY - ptH;
    } else if (options.position === 'bottom-left') {
      vx = padX;
      vy = visH - padY - ptH;
    } else if (options.position === 'top-right') {
      vx = visW - padX - ptW;
      vy = padY;
    }

    drawVisualImageRectOnPdfPage(page, embedded, Math.max(0, vx), Math.max(0, vy), ptW, ptH);
    onProgress?.(Math.min(92, Math.round(14 + ((i + 1) / Math.max(1, total)) * 78)));
  }

  const outBytes = await pdfDoc.save({ useObjectStreams: true, addDefaultPage: false });
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

export function parsePageRangeExpression(expr: string, maxPages: number): number[] {
  const result: number[] = [];
  const seen = new Set<number>();
  const parts = expr.split(',').map((s) => s.trim()).filter(Boolean);

  for (const part of parts) {
    if (part.includes('-')) {
      const [startStr, endStr] = part.split('-').map((s) => s.trim());
      const start = Math.max(1, parseInt(startStr, 10));
      const end = Math.min(maxPages, parseInt(endStr, 10));
      if (!Number.isNaN(start) && !Number.isNaN(end) && start <= end) {
        for (let p = start; p <= end; p++) {
          if (!seen.has(p - 1)) {
            seen.add(p - 1);
            result.push(p - 1);
          }
        }
      }
    } else {
      const p = parseInt(part, 10);
      if (!Number.isNaN(p) && p >= 1 && p <= maxPages && !seen.has(p - 1)) {
        seen.add(p - 1);
        result.push(p - 1);
      }
    }
  }
  return result;
}

// ============================================================================
// 6 NEW ADVANCED PDF TOOLS (Crop, N-up, PDF->Word .docx, Resize, Remove Blank, Flatten)
// ============================================================================

/**
 * 1. Crop PDF Margins (Visual Crop Box) — Lossless vector cropping on all or chosen pages.
 * `cropNorm` uses normalized visual coordinates (0..1 from top-left of displayed page).
 */
export async function cropPdfPages(
  file: Blob,
  cropNorm: { left: number; top: number; right: number; bottom: number },
  scope: 'all' | number[] = 'all',
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(10);
  const buf = await file.arrayBuffer();
  const pdfDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
  const pages = pdfDoc.getPages();
  const targetSet = scope === 'all' ? null : new Set(scope);

  const normL = Math.max(0, Math.min(0.85, cropNorm.left));
  const normR = Math.max(normL + 0.08, Math.min(1, cropNorm.right));
  const normT = Math.max(0, Math.min(0.85, cropNorm.top));
  const normB = Math.max(normT + 0.08, Math.min(1, cropNorm.bottom));

  for (let i = 0; i < pages.length; i++) {
    if (targetSet && !targetSet.has(i)) continue;
    const page = pages[i];
    const baseBox = page.getCropBox() || page.getMediaBox();
    const rot = ((page.getRotation().angle % 360) + 360) % 360;

    // Map visual (top-left origin) crop rectangle back into raw PDF user-space (bottom-left origin)
    let x0 = baseBox.x + normL * baseBox.width;
    let x1 = baseBox.x + normR * baseBox.width;
    let y0 = baseBox.y + (1 - normB) * baseBox.height;
    let y1 = baseBox.y + (1 - normT) * baseBox.height;

    if (rot === 90) {
      x0 = baseBox.x + normT * baseBox.width;
      x1 = baseBox.x + normB * baseBox.width;
      y0 = baseBox.y + normL * baseBox.height;
      y1 = baseBox.y + normR * baseBox.height;
    } else if (rot === 180) {
      x0 = baseBox.x + (1 - normR) * baseBox.width;
      x1 = baseBox.x + (1 - normL) * baseBox.width;
      y0 = baseBox.y + normT * baseBox.height;
      y1 = baseBox.y + normB * baseBox.height;
    } else if (rot === 270) {
      x0 = baseBox.x + (1 - normB) * baseBox.width;
      x1 = baseBox.x + (1 - normT) * baseBox.width;
      y0 = baseBox.y + (1 - normR) * baseBox.height;
      y1 = baseBox.y + (1 - normL) * baseBox.height;
    }

    const w = Math.max(24, x1 - x0);
    const h = Math.max(24, y1 - y0);
    page.setCropBox(x0, y0, w, h);
    page.setMediaBox(x0, y0, w, h);
    onProgress?.(Math.min(92, Math.round(14 + ((i + 1) / Math.max(1, pages.length)) * 78)));
  }

  const outBytes = await pdfDoc.save({ useObjectStreams: true, addDefaultPage: false });
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

/**
 * 2. N-up PDF (2 / 4 / 6 pages per sheet) — Lossless vector imposition onto A4 / Letter sheets.
 */
export async function nupPdfPages(
  file: Blob,
  options: {
    perSheet: 2 | 4 | 6;
    orientation: 'portrait' | 'landscape';
    drawBorders: boolean;
    pageSize?: 'a4' | 'letter';
  },
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(8);
  const buf = await file.arrayBuffer();
  const srcDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
  const outDoc = await PDFDocument.create();
  outDoc.setProducer('PandaPDF');

  const [baseW, baseH] = PAGE_DIMS[options.pageSize || 'a4'];
  const sheetW = options.orientation === 'landscape' ? baseH : baseW;
  const sheetH = options.orientation === 'landscape' ? baseW : baseH;

  let cols = 1;
  let rows = 2;
  if (options.perSheet === 2) {
    cols = options.orientation === 'landscape' ? 2 : 1;
    rows = options.orientation === 'landscape' ? 1 : 2;
  } else if (options.perSheet === 4) {
    cols = 2;
    rows = 2;
  } else {
    cols = options.orientation === 'landscape' ? 3 : 2;
    rows = options.orientation === 'landscape' ? 2 : 3;
  }

  const margin = 18;
  const gap = 12;
  const cellW = (sheetW - margin * 2 - gap * (cols - 1)) / cols;
  const cellH = (sheetH - margin * 2 - gap * (rows - 1)) / rows;

  const srcPages = srcDoc.getPages();
  const embeddedPages = await outDoc.embedPages(srcPages);
  const totalSheets = Math.ceil(embeddedPages.length / options.perSheet);

  for (let s = 0; s < totalSheets; s++) {
    const outPage = outDoc.addPage([sheetW, sheetH]);
    for (let slot = 0; slot < options.perSheet; slot++) {
      const idx = s * options.perSheet + slot;
      if (idx >= embeddedPages.length) break;
      const emb = embeddedPages[idx];
      const col = slot % cols;
      const row = Math.floor(slot / cols);
      const cellX = margin + col * (cellW + gap);
      const cellY = sheetH - margin - (row + 1) * cellH - row * gap;

      const scale = Math.min(cellW / Math.max(1, emb.width), cellH / Math.max(1, emb.height));
      const drawW = emb.width * scale;
      const drawH = emb.height * scale;
      const drawX = cellX + (cellW - drawW) / 2;
      const drawY = cellY + (cellH - drawH) / 2;

      outPage.drawPage(emb, { x: drawX, y: drawY, width: drawW, height: drawH });
      if (options.drawBorders) {
        outPage.drawRectangle({
          x: cellX,
          y: cellY,
          width: cellW,
          height: cellH,
          borderColor: rgb(0.75, 0.8, 0.77),
          borderWidth: 0.75,
        });
      }
    }
    onProgress?.(Math.min(92, Math.round(16 + ((s + 1) / Math.max(1, totalSheets)) * 76)));
  }

  const outBytes = await outDoc.save({ useObjectStreams: true });
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

function escapeXmlText(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * 3. PDF to Real Word (.docx OOXML) — Extracts structured text lines/headings from PDF
 * with optional automatic OCR fallback for scanned image pages, then builds a genuine .docx archive.
 */
export async function convertPdfToDocx(
  file: Blob,
  options?: {
    useOcrFallback?: boolean;
    title?: string;
    onStatus?: (msg: string) => void;
  },
  onProgress?: (percent: number) => void
): Promise<{ blob: Blob; pageCount: number; ocrPagesUsed: number; totalChars: number }> {
  onProgress?.(6);
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;
  const pageCount = pdf.numPages;

  type DocxPara = { text: string; isHeading?: boolean };
  const pagesContent: DocxPara[][] = [];
  let ocrPagesUsed = 0;
  let totalChars = 0;
  let ocrWorker: Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>> | null = null;

  try {
    for (let p = 1; p <= pageCount; p++) {
      options?.onStatus?.(`Đang trích xuất nội dung trang ${p}/${pageCount}...`);
      const page = await pdf.getPage(p);
      const tc = await page.getTextContent();

      // Group PDF text items into visual lines sorted top-to-bottom, left-to-right
      const lineMap = new Map<number, { x: number; text: string; size: number }[]>();
      for (const item of tc.items as { str?: string; transform?: number[]; height?: number }[]) {
        const s = (item.str || '').trim();
        if (!s || !item.transform) continue;
        const yBucket = Math.round(item.transform[5] / 5) * 5;
        const x = item.transform[4];
        const size = Math.abs(item.height || item.transform[0] || 11);
        const list = lineMap.get(yBucket) || [];
        list.push({ x, text: s, size });
        lineMap.set(yBucket, list);
      }

      const sortedY = Array.from(lineMap.keys()).sort((a, b) => b - a);
      const paras: DocxPara[] = [];
      let pageCharCount = 0;

      for (const yKey of sortedY) {
        const parts = (lineMap.get(yKey) || []).sort((a, b) => a.x - b.x);
        const lineText = parts.map((pt) => pt.text).join(' ').replace(/\s+/g, ' ').trim();
        if (!lineText) continue;
        const avgSize = parts.reduce((acc, pt) => acc + pt.size, 0) / Math.max(1, parts.length);
        paras.push({ text: lineText, isHeading: avgSize >= 15.5 && lineText.length <= 120 });
        pageCharCount += lineText.length;
      }

      // Automatic OCR fallback for scanned PDF pages with little/no embedded text
      if (pageCharCount < 15 && options?.useOcrFallback) {
        options?.onStatus?.(`Trang ${p} là trang ảnh scan — đang chạy OCR tiếng Việt...`);
        const vp = page.getViewport({ scale: 2.0 });
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;
          if (!ocrWorker) {
            const { createWorker } = await import('tesseract.js');
            ocrWorker = await createWorker('vie+eng');
          }
          const rec = await ocrWorker.recognize(canvas.toDataURL('image/jpeg', 0.9));
          const ocrLines = (rec.data.text || '')
            .split(/\r?\n/)
            .map((l) => l.trim())
            .filter(Boolean);
          if (ocrLines.length > 0) {
            paras.length = 0;
            ocrLines.forEach((l) => {
              paras.push({ text: l, isHeading: false });
              pageCharCount += l.length;
            });
            ocrPagesUsed++;
          }
        }
      }

      totalChars += pageCharCount;
      pagesContent.push(paras);
      onProgress?.(Math.min(86, Math.round(10 + (p / Math.max(1, pageCount)) * 76)));
    }
  } finally {
    if (ocrWorker) {
      await ocrWorker.terminate().catch(() => {});
    }
    await loadingTask.destroy().catch(() => {});
  }

  options?.onStatus?.('Đang đóng gói tệp Word (.docx)...');
  const bodyParts: string[] = [];
  pagesContent.forEach((paras, pageIdx) => {
    if (paras.length === 0) {
      bodyParts.push('<w:p><w:r><w:t></w:t></w:r></w:p>');
    } else {
      paras.forEach((para) => {
        const safe = escapeXmlText(para.text);
        if (para.isHeading) {
          bodyParts.push(
            `<w:p><w:pPr><w:spacing w:before="180" w:after="100"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="28"/><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/></w:rPr><w:t xml:space="preserve">${safe}</w:t></w:r></w:p>`
          );
        } else {
          bodyParts.push(
            `<w:p><w:pPr><w:spacing w:after="80" w:line="276" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:sz w:val="24"/><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/></w:rPr><w:t xml:space="preserve">${safe}</w:t></w:r></w:p>`
          );
        }
      });
    }
    if (pageIdx < pagesContent.length - 1) {
      bodyParts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
    }
  });

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${bodyParts.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/>
    </w:sectPr>
  </w:body>
</w:document>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const docRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>`;

  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', rootRelsXml);
  zip.file('word/document.xml', documentXml);
  zip.file('word/_rels/document.xml.rels', docRelsXml);

  const blob = await zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  onProgress?.(100);
  return { blob, pageCount, ocrPagesUsed, totalChars };
}

/**
 * 4. Resize / Normalize PDF Page Sizes — Rescales mixed pages (A3, photos, Letter)
 * losslessly onto a uniform target paper size (A4 / A3 / A5 / Letter).
 */
export async function resizePdfPages(
  file: Blob,
  options: {
    targetSize: 'a4' | 'a3' | 'a5' | 'letter';
    orientation: 'portrait' | 'landscape' | 'auto';
    mode: 'fit' | 'fill';
  },
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(8);
  const buf = await file.arrayBuffer();
  const srcDoc = await PDFDocument.load(buf, { ignoreEncryption: true });
  const outDoc = await PDFDocument.create();
  outDoc.setProducer('PandaPDF');

  const srcPages = srcDoc.getPages();
  const embeddedPages = await outDoc.embedPages(srcPages);
  const [baseW, baseH] = PAGE_DIMS[options.targetSize];

  for (let i = 0; i < embeddedPages.length; i++) {
    const emb = embeddedPages[i];
    const isSrcLandscape = emb.width > emb.height * 1.04;
    const useLandscape =
      options.orientation === 'landscape' ||
      (options.orientation === 'auto' && isSrcLandscape);

    const outW = useLandscape ? baseH : baseW;
    const outH = useLandscape ? baseW : baseH;
    const page = outDoc.addPage([outW, outH]);

    const scale =
      options.mode === 'fill'
        ? Math.max(outW / Math.max(1, emb.width), outH / Math.max(1, emb.height))
        : Math.min(outW / Math.max(1, emb.width), outH / Math.max(1, emb.height));
    const drawW = emb.width * scale;
    const drawH = emb.height * scale;
    page.drawPage(emb, {
      x: (outW - drawW) / 2,
      y: (outH - drawH) / 2,
      width: drawW,
      height: drawH,
    });
    onProgress?.(Math.min(92, Math.round(14 + ((i + 1) / Math.max(1, embeddedPages.length)) * 78)));
  }

  const outBytes = await outDoc.save({ useObjectStreams: true });
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

export interface BlankPageAnalysisItem {
  pageIndex: number; // 0-based
  inkPercent: number; // % of non-white pixels inside the central 92% area
  isBlank: boolean;
  thumbnailDataUrl: string;
}

/**
 * 5. Detect Blank / Low-Ink PDF Pages — Renders fast compact thumbnails to measure real
 * dark-ink coverage (ignoring outer 4% scanner rim noise) and returns per-page analysis.
 */
export async function detectBlankPdfPages(
  file: Blob,
  inkThresholdPct = 0.45,
  onProgress?: (percent: number) => void
): Promise<BlankPageAnalysisItem[]> {
  onProgress?.(6);
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;
  const total = pdf.numPages;
  const results: BlankPageAnalysisItem[] = [];

  try {
    for (let p = 1; p <= total; p++) {
      const page = await pdf.getPage(p);
      const baseVp = page.getViewport({ scale: 1 });
      const scale = Math.min(0.45, 220 / Math.max(baseVp.width, baseVp.height, 1));
      const vp = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(24, Math.round(vp.width));
      canvas.height = Math.max(24, Math.round(vp.height));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) continue;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;

      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const padX = Math.max(2, Math.round(canvas.width * 0.04));
      const padY = Math.max(2, Math.round(canvas.height * 0.04));
      let inkPixels = 0;
      let sampleCount = 0;

      for (let y = padY; y < canvas.height - padY; y++) {
        const row = y * canvas.width;
        for (let x = padX; x < canvas.width - padX; x++) {
          const i = (row + x) * 4;
          const luma = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          if (luma < 228) inkPixels++;
          sampleCount++;
        }
      }

      const inkPercent = sampleCount > 0 ? (inkPixels / sampleCount) * 100 : 0;
      results.push({
        pageIndex: p - 1,
        inkPercent: Math.round(inkPercent * 100) / 100,
        isBlank: inkPercent <= inkThresholdPct,
        thumbnailDataUrl: canvas.toDataURL('image/jpeg', 0.72),
      });
      onProgress?.(Math.min(96, Math.round(8 + (p / Math.max(1, total)) * 88)));
    }
  } finally {
    await loadingTask.destroy().catch(() => {});
  }
  onProgress?.(100);
  return results;
}

/**
 * 6. Flatten PDF (Lock Annotations / Signatures / AcroForms) — Permanently bakes all
 * interactive form fields, stamps, signatures, and annotations into crisp fixed pages.
 */
export async function flattenPdfPages(
  file: Blob,
  options: {
    dpi: 150 | 200 | 300;
    quality: number;
  },
  onProgress?: (percent: number) => void
): Promise<Blob> {
  onProgress?.(6);
  const buf = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
  const pdf = await loadingTask.promise;
  const total = pdf.numPages;

  const outDoc = await PDFDocument.create();
  outDoc.setProducer('PandaPDF (Flattened)');
  outDoc.setCreator('PandaPDF Studio');

  try {
    const renderScale = options.dpi / 72;
    for (let p = 1; p <= total; p++) {
      const page = await pdf.getPage(p);
      const baseVp = page.getViewport({ scale: 1 });
      const cappedScale = Math.min(renderScale, 3200 / Math.max(baseVp.width, baseVp.height, 1));
      const vp = page.getViewport({ scale: cappedScale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp, canvas }).promise;

      const jpegUrl = canvas.toDataURL('image/jpeg', options.quality);
      const res = await fetch(jpegUrl);
      const jpegBytes = injectJpegDpiMetadata(new Uint8Array(await res.arrayBuffer()), options.dpi);
      const emb = await outDoc.embedJpg(jpegBytes);
      const outPage = outDoc.addPage([baseVp.width, baseVp.height]);
      outPage.drawImage(emb, { x: 0, y: 0, width: baseVp.width, height: baseVp.height });

      onProgress?.(Math.min(92, Math.round(10 + (p / Math.max(1, total)) * 82)));
    }
  } finally {
    await loadingTask.destroy().catch(() => {});
  }

  const outBytes = await outDoc.save({ useObjectStreams: true });
  onProgress?.(100);
  return new Blob([outBytes as BlobPart], { type: 'application/pdf' });
}

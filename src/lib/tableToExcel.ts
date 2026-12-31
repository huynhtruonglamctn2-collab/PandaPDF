import JSZip from 'jszip';
import { createWorker } from 'tesseract.js';
import { loadImageFromUrl } from './imageProcessing';

export interface OcrWordBox {
  text: string;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  confidence?: number;
}

export interface ExtractedTableResult {
  rows: string[][];
  colCount: number;
  rowCount: number;
  detectedGridLines: boolean;
  colDividersNorm: number[];
  rawText: string;
  previewImageUrl: string;
}

/**
 * Pure Grid-Line Detector on RGBA image buffer:
 * Detects strong vertical & horizontal printed table borders (e.g. warehouse vouchers,
 * invoices, material lists) using dark-ink run projection along columns and rows.
 */
export function detectTableGridLinesRgba(
  rgba: Uint8ClampedArray,
  w: number,
  h: number
): { colDividers: number[]; rowDividers: number[] } {
  if (w < 60 || h < 60) return { colDividers: [], rowDividers: [] };

  // Build adaptive binary dark-ink mask
  let lSum = 0;
  const stepSample = 4;
  let lCnt = 0;
  for (let y = 0; y < h; y += stepSample) {
    const row = y * w;
    for (let x = 0; x < w; x += stepSample) {
      const p = (row + x) * 4;
      lSum += (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
      lCnt++;
    }
  }
  const meanL = lCnt > 0 ? lSum / lCnt : 220;
  const inkThr = Math.max(70, Math.min(185, meanL - 42));

  const dark = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    const l = (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8;
    dark[i] = l < inkThr ? 1 : 0;
  }

  // Detect vertical lines: measure longest continuous dark run (bridging 3px gaps) in each column
  const minVertRun = Math.max(36, Math.round(h * 0.16));
  const rawCols: number[] = [];
  for (let x = 2; x < w - 2; x++) {
    let run = 0;
    let bestRun = 0;
    let gap = 0;
    for (let y = 2; y < h - 2; y++) {
      const hit = dark[y * w + x] || dark[y * w + x - 1] || dark[y * w + x + 1];
      if (hit) {
        run += 1 + gap;
        gap = 0;
        if (run > bestRun) bestRun = run;
      } else {
        gap++;
        if (gap > 3) {
          run = 0;
          gap = 0;
        }
      }
    }
    if (bestRun >= minVertRun) rawCols.push(x);
  }

  // Detect horizontal lines: longest continuous dark run along each row
  const minHorizRun = Math.max(48, Math.round(w * 0.28));
  const rawRows: number[] = [];
  for (let y = 2; y < h - 2; y++) {
    let run = 0;
    let bestRun = 0;
    let gap = 0;
    const rowBase = y * w;
    for (let x = 2; x < w - 2; x++) {
      const hit = dark[rowBase + x] || dark[(y - 1) * w + x] || dark[(y + 1) * w + x];
      if (hit) {
        run += 1 + gap;
        gap = 0;
        if (run > bestRun) bestRun = run;
      } else {
        gap++;
        if (gap > 4) {
          run = 0;
          gap = 0;
        }
      }
    }
    if (bestRun >= minHorizRun) rawRows.push(y);
  }

  // Cluster adjacent line coordinates into crisp single center positions
  const clusterPositions = (coords: number[], minGap: number): number[] => {
    if (coords.length === 0) return [];
    const out: number[] = [];
    let sum = coords[0];
    let cnt = 1;
    let prev = coords[0];
    for (let i = 1; i < coords.length; i++) {
      if (coords[i] - prev <= minGap) {
        sum += coords[i];
        cnt++;
      } else {
        out.push(Math.round(sum / cnt));
        sum = coords[i];
        cnt = 1;
      }
      prev = coords[i];
    }
    out.push(Math.round(sum / cnt));
    return out;
  };

  return {
    colDividers: clusterPositions(rawCols, Math.max(6, Math.round(w * 0.012))),
    rowDividers: clusterPositions(rawRows, Math.max(5, Math.round(h * 0.01))),
  };
}

/**
 * Pure Table Structure Reconstructor:
 * Converts OCR word bounding boxes + optional detected grid dividers into a clean 2D matrix.
 * Supports BOTH bordered tables (exact grid snapping) AND borderless tables (whitespace column clustering).
 */
export function reconstructTableFromWords(
  words: OcrWordBox[],
  imgW: number,
  imgH: number,
  grid?: { colDividers: number[]; rowDividers: number[] }
): { rows: string[][]; colDividers: number[]; usedGrid: boolean } {
  const cleanWords = words
    .map((w) => ({
      ...w,
      text: w.text.replace(/\s+/g, ' ').trim(),
    }))
    .filter((w) => w.text.length > 0 && w.x1 > w.x0 && w.y1 > w.y0);

  if (cleanWords.length === 0) {
    return { rows: [], colDividers: [], usedGrid: false };
  }

  // Compute median word height for robust row clustering
  const heights = cleanWords.map((w) => w.y1 - w.y0).sort((a, b) => a - b);
  const medianH = Math.max(8, heights[Math.floor(heights.length * 0.5)] || 16);

  // 1) Group words into horizontal rows (prefer explicit horizontal grid dividers when dense enough)
  const useRowGrid = Boolean(grid && grid.rowDividers.length >= 3);
  const groupedRows: OcrWordBox[][] = [];

  if (useRowGrid && grid) {
    const rowBounds = [...grid.rowDividers].sort((a, b) => a - b);
    const buckets: OcrWordBox[][] = Array.from({ length: rowBounds.length + 1 }, () => []);
    for (const w of cleanWords) {
      const cy = (w.y0 + w.y1) * 0.5;
      let rIdx = 0;
      while (rIdx < rowBounds.length && cy > rowBounds[rIdx]) rIdx++;
      buckets[rIdx].push(w);
    }
    for (const b of buckets) {
      if (b.length === 0) continue;
      // Split multi-line paragraphs outside the table grid gently by Y gap
      b.sort((a, c) => (a.y0 + a.y1) * 0.5 - (c.y0 + c.y1) * 0.5);
      const subRows: OcrWordBox[][] = [];
      for (const word of b) {
        const cy = (word.y0 + word.y1) * 0.5;
        const last = subRows[subRows.length - 1];
        if (!last) {
          subRows.push([word]);
        } else {
          const avgY = last.reduce((s, x) => s + (x.y0 + x.y1) * 0.5, 0) / last.length;
          if (Math.abs(cy - avgY) <= medianH * 0.85) {
            last.push(word);
          } else {
            subRows.push([word]);
          }
        }
      }
      // Inside a bordered cell row, keep wrapped lines together if bucket fits within 1 grid cell band
      if (subRows.length <= 2 && b[0].y0 >= rowBounds[0] - medianH && b[b.length - 1].y1 <= rowBounds[rowBounds.length - 1] + medianH) {
        groupedRows.push(b);
      } else {
        groupedRows.push(...subRows);
      }
    }
  } else {
    const byY = [...cleanWords].sort((a, b) => (a.y0 + a.y1) * 0.5 - (b.y0 + b.y1) * 0.5);
    for (const word of byY) {
      const cy = (word.y0 + word.y1) * 0.5;
      let placed = false;
      for (let i = groupedRows.length - 1; i >= Math.max(0, groupedRows.length - 3); i--) {
        const row = groupedRows[i];
        const avgY = row.reduce((s, x) => s + (x.y0 + x.y1) * 0.5, 0) / row.length;
        if (Math.abs(cy - avgY) <= medianH * 0.65) {
          row.push(word);
          placed = true;
          break;
        }
      }
      if (!placed) groupedRows.push([word]);
    }
    groupedRows.sort((a, b) => {
      const ya = a.reduce((s, x) => s + (x.y0 + x.y1) * 0.5, 0) / a.length;
      const yb = b.reduce((s, x) => s + (x.y0 + x.y1) * 0.5, 0) / b.length;
      return ya - yb;
    });
  }

  // 2) Determine column boundaries:
  //    a) Use detected vertical table lines when >= 3 lines exist (at least 2 bordered columns)
  //    b) Otherwise run horizontal occupancy valley projection across all words (borderless tables!)
  let colBoundaries: number[] = [];
  let usedGrid = false;

  if (grid && grid.colDividers.length >= 3) {
    // Filter out extreme outer margin borders that contain no words outside them
    const sortedCols = [...grid.colDividers].sort((a, b) => a - b);
    const minWordX = Math.min(...cleanWords.map((w) => w.x0));
    const maxWordX = Math.max(...cleanWords.map((w) => w.x1));
    const innerDividers = sortedCols.filter((x) => x > minWordX + 4 && x < maxWordX - 4);
    if (innerDividers.length >= 1) {
      colBoundaries = innerDividers;
      usedGrid = true;
    }
  }

  if (colBoundaries.length === 0) {
    // Borderless table column discovery via 1D horizontal ink occupancy projection
    const bins = Math.max(80, Math.min(400, Math.round(imgW / 3)));
    const occ = new Float32Array(bins);
    for (const row of groupedRows) {
      const rowSorted = [...row].sort((a, b) => a.x0 - b.x0);
      for (let i = 0; i < rowSorted.length; i++) {
        const w = rowSorted[i];
        const b0 = Math.max(0, Math.min(bins - 1, Math.floor((w.x0 / imgW) * bins)));
        const b1 = Math.max(0, Math.min(bins - 1, Math.ceil((w.x1 / imgW) * bins)));
        for (let b = b0; b <= b1; b++) occ[b] += 1;
        // Bridge normal single-space word gaps inside the same cell (< 1.35 * medianH)
        if (i + 1 < rowSorted.length) {
          const gapPx = rowSorted[i + 1].x0 - w.x1;
          if (gapPx > 0 && gapPx < medianH * 1.35) {
            const g1 = Math.max(0, Math.min(bins - 1, Math.floor((rowSorted[i + 1].x0 / imgW) * bins)));
            for (let b = b1; b <= g1; b++) occ[b] += 0.85;
          }
        }
      }
    }

    const lowThr = Math.max(0.5, groupedRows.length * 0.08);
    const minValleyBins = Math.max(2, Math.round((medianH * 1.15 / imgW) * bins));
    let inValley = false;
    let vStart = 0;
    const minWordBin = Math.floor((Math.min(...cleanWords.map((w) => w.x0)) / imgW) * bins);
    const maxWordBin = Math.ceil((Math.max(...cleanWords.map((w) => w.x1)) / imgW) * bins);

    for (let b = minWordBin + 1; b < maxWordBin; b++) {
      if (occ[b] <= lowThr) {
        if (!inValley) {
          inValley = true;
          vStart = b;
        }
      } else if (inValley) {
        const vLen = b - vStart;
        if (vLen >= minValleyBins) {
          const midBin = (vStart + b - 1) * 0.5;
          colBoundaries.push((midBin / bins) * imgW);
        }
        inValley = false;
      }
    }
  }

  // 3) Populate 2D table matrix
  const numCols = Math.max(1, colBoundaries.length + 1);
  const rawMatrix: string[][] = [];

  for (const row of groupedRows) {
    const cells: OcrWordBox[][] = Array.from({ length: numCols }, () => []);
    for (const w of row) {
      const cx = (w.x0 + w.x1) * 0.5;
      let cIdx = 0;
      while (cIdx < colBoundaries.length && cx > colBoundaries[cIdx]) cIdx++;
      cells[cIdx].push(w);
    }
    const rowStrings = cells.map((cellWords) => {
      if (cellWords.length === 0) return '';
      // Sort top-to-bottom (by line) then left-to-right
      cellWords.sort((a, b) => {
        const dy = (a.y0 + a.y1) * 0.5 - (b.y0 + b.y1) * 0.5;
        if (Math.abs(dy) > medianH * 0.65) return dy;
        return a.x0 - b.x0;
      });
      return cellWords
        .map((w) => w.text)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
    });
    if (rowStrings.some((s) => s.length > 0)) {
      rawMatrix.push(rowStrings);
    }
  }

  // 4) Prune completely empty columns
  const nonEmptyColIndices: number[] = [];
  for (let c = 0; c < numCols; c++) {
    if (rawMatrix.some((r) => (r[c] || '').length > 0)) {
      nonEmptyColIndices.push(c);
    }
  }
  const finalRows =
    nonEmptyColIndices.length > 0
      ? rawMatrix.map((r) => nonEmptyColIndices.map((ci) => r[ci] || ''))
      : rawMatrix;

  return {
    rows: finalRows,
    colDividers: colBoundaries,
    usedGrid,
  };
}

/**
 * Full Table Extraction Pipeline from an Image DataURL or PDF Blob + Page Number.
 */
export async function extractTableFromSource(
  source:
    | { kind: 'image'; dataUrl: string }
    | { kind: 'pdf'; blob: Blob; pageNumber: number },
  options?: {
    language?: string;
    onProgress?: (pct: number, statusText: string) => void;
  }
): Promise<ExtractedTableResult> {
  const onProgress = options?.onProgress;
  const lang = options?.language || 'vie+eng';

  onProgress?.(8, 'Đang chuẩn bị hình ảnh bảng biểu...');
  let imageUrl: string;
  if (source.kind === 'pdf') {
    const { renderPdfPage } = await import('./pdfEngine');
    const rendered = await renderPdfPage(source.blob, source.pageNumber, 2.5);
    imageUrl = rendered.dataUrl;
  } else {
    imageUrl = source.dataUrl;
  }

  const img = await loadImageFromUrl(imageUrl);
  const maxDim = 2200;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height, 1));
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('Không thể khởi tạo canvas xử lý bảng.');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, w, h);

  onProgress?.(18, 'Đang dò vạch kẻ hàng & cột của bảng...');
  const imgData = ctx.getImageData(0, 0, w, h);
  const grid = detectTableGridLinesRgba(imgData.data, w, h);

  onProgress?.(28, 'Đang tải bộ nhận diện chữ OCR (Tiếng Việt + Anh)...');
  const worker = await createWorker(lang, 1, {
    logger: (m) => {
      if (m.status === 'recognizing text' && typeof m.progress === 'number') {
        onProgress?.(32 + Math.round(m.progress * 58), `Đang OCR từng ô bảng (${Math.round(m.progress * 100)}%)...`);
      }
    },
  });

  try {
    const rec = await worker.recognize(canvas.toDataURL('image/png'));
    const words: OcrWordBox[] = [];
    const blocks = (
      rec.data as {
        blocks?: {
          paragraphs?: {
            lines?: {
              words?: {
                text?: string;
                confidence?: number;
                bbox?: { x0: number; y0: number; x1: number; y1: number };
              }[];
            }[];
          }[];
        }[];
      }
    ).blocks || [];

    for (const blk of blocks) {
      for (const para of blk.paragraphs || []) {
        for (const line of para.lines || []) {
          for (const wd of line.words || []) {
            const cleaned = (wd.text || '').replace(/^[|│┃║]+|[|│┃║]+$/g, '').trim();
            if (!cleaned || !wd.bbox) continue;
            words.push({
              text: cleaned,
              x0: wd.bbox.x0,
              y0: wd.bbox.y0,
              x1: wd.bbox.x1,
              y1: wd.bbox.y1,
              confidence: wd.confidence,
            });
          }
        }
      }
    }

    onProgress?.(94, 'Đang ghép dữ liệu vào từng ô bảng...');
    let recon = reconstructTableFromWords(words, w, h, grid);

    // Fallback if Tesseract didn't populate word blocks
    if (recon.rows.length === 0 && rec.data.text?.trim()) {
      const lines = rec.data.text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
      const fallbackRows = lines.map((line) =>
        line
          .split(/\s{2,}|\t|\|/)
          .map((c) => c.trim())
          .filter(Boolean)
      );
      const maxCols = Math.max(1, ...fallbackRows.map((r) => r.length));
      recon = {
        rows: fallbackRows.map((r) => {
          const padded = [...r];
          while (padded.length < maxCols) padded.push('');
          return padded;
        }),
        colDividers: [],
        usedGrid: false,
      };
    }

    onProgress?.(100, 'Hoàn tất trích xuất bảng!');
    const colCount = recon.rows.length > 0 ? Math.max(...recon.rows.map((r) => r.length)) : 0;
    return {
      rows: recon.rows,
      colCount,
      rowCount: recon.rows.length,
      detectedGridLines: recon.usedGrid,
      colDividersNorm: recon.colDividers.map((x) => x / w),
      rawText: rec.data.text?.trim() || '',
      previewImageUrl: imageUrl,
    };
  } finally {
    await worker.terminate().catch(() => {});
  }
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function excelColLetter(colIndex: number): string {
  let n = colIndex + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * Parses clean numeric cell values (supporting Vietnamese "2,00" or "1.250.000,50" & US "1,250.50")
 * while keeping leading-zero IDs / phone numbers ("0912345678", "001") safely as text!
 */
export function parseExcelNumericCell(raw: string): number | null {
  const s = raw.trim();
  if (!s || /^0\d+/.test(s)) return null; // preserve leading-zero phone numbers / item codes as text
  // Pure integer
  if (/^-?\d{1,12}$/.test(s)) return Number(s);
  // Vietnamese decimal format: 2,00 or 1.250.000,50
  if (/^-?\d{1,3}(\.\d{3})+(,\d{1,4})?$/.test(s)) {
    const num = Number(s.replace(/\./g, '').replace(',', '.'));
    return Number.isFinite(num) ? num : null;
  }
  if (/^-?\d+,\d{1,4}$/.test(s)) {
    const num = Number(s.replace(',', '.'));
    return Number.isFinite(num) ? num : null;
  }
  // US decimal format: 1,250.50 or 5.00
  if (/^-?\d{1,3}(,\d{3})+(\.\d{1,4})?$/.test(s)) {
    const num = Number(s.replace(/,/g, ''));
    return Number.isFinite(num) ? num : null;
  }
  if (/^-?\d+\.\d{1,4}$/.test(s)) {
    const num = Number(s);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

/**
 * Builds a genuine Standards-Compliant OOXML Excel (.xlsx) workbook using JSZip.
 * Includes styled header row, clean borders, auto-sized columns, full Vietnamese Unicode support,
 * and proper numeric cells so SUM/AVERAGE formulas work out-of-the-box in Excel & Google Sheets!
 */
export async function buildXlsxBlob(
  rows: string[][],
  options?: { sheetName?: string; hasHeaderRow?: boolean }
): Promise<Blob> {
  const safeRows = rows.length > 0 ? rows : [['']];
  const colCount = Math.max(1, ...safeRows.map((r) => r.length));
  const hasHeader = options?.hasHeaderRow ?? true;
  const sheetName = (options?.sheetName || 'BangDuLieu')
    .replace(/[\\/?*[\]:]/g, ' ')
    .trim()
    .slice(0, 31) || 'Sheet1';

  // Compute auto column widths
  const colWidths = new Array<number>(colCount).fill(10);
  for (const row of safeRows) {
    for (let c = 0; c < colCount; c++) {
      const len = (row[c] || '').length;
      if (len + 3 > colWidths[c]) colWidths[c] = Math.min(48, len + 4);
    }
  }

  const colsXml = colWidths
    .map((w, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${w}" customWidth="1"/>`)
    .join('');

  const sheetRowsXml = safeRows
    .map((row, rIdx) => {
      const rowNum = rIdx + 1;
      const isHeader = hasHeader && rIdx === 0;
      const cellsXml = Array.from({ length: colCount }, (_, cIdx) => {
        const ref = `${excelColLetter(cIdx)}${rowNum}`;
        const rawVal = (row[cIdx] ?? '').trim();
        const styleId = isHeader ? 1 : 2;
        if (!isHeader) {
          const numVal = parseExcelNumericCell(rawVal);
          if (numVal !== null) {
            return `<c r="${ref}" s="${styleId}"><v>${numVal}</v></c>`;
          }
        }
        return `<c r="${ref}" t="inlineStr" s="${styleId}"><is><t xml:space="preserve">${escapeXml(rawVal)}</t></is></c>`;
      }).join('');
      return `<row r="${rowNum}"${isHeader ? ' ht="24" customHeight="1"' : ''}>${cellsXml}</row>`;
    })
    .join('');

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="2">
    <font><sz val="11"/><name val="Calibri"/></font>
    <font><b/><sz val="11"/><color rgb="FF1C2420"/><name val="Calibri"/></font>
  </fonts>
  <fills count="3">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFE6F4EC"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="FFD2DDD0"/></left>
      <right style="thin"><color rgb="FFD2DDD0"/></right>
      <top style="thin"><color rgb="FFD2DDD0"/></top>
      <bottom style="thin"><color rgb="FFD2DDD0"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="3">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
  </cellXfs>
</styleSheet>`;

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <cols>${colsXml}</cols>
  <sheetData>${sheetRowsXml}</sheetData>
</worksheet>`;

  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypesXml);
  zip.file('_rels/.rels', rootRelsXml);
  zip.file('xl/workbook.xml', workbookXml);
  zip.file('xl/_rels/workbook.xml.rels', workbookRelsXml);
  zip.file('xl/styles.xml', stylesXml);
  zip.file('xl/worksheets/sheet1.xml', sheetXml);

  const uint8 = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
  return new Blob([uint8 as BlobPart], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}

/**
 * UTF-8 BOM CSV export (opens cleanly with Vietnamese diacritics in Microsoft Excel).
 */
export function buildCsvBlob(rows: string[][]): Blob {
  const csv = rows
    .map((row) =>
      row
        .map((cell) => {
          const v = String(cell ?? '');
          return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
        })
        .join(',')
    )
    .join('\r\n');
  return new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' });
}

/**
 * Tab-separated clipboard text for direct 1-click paste into Google Sheets or Microsoft Excel.
 */
export function buildTsvText(rows: string[][]): string {
  return rows
    .map((row) => row.map((cell) => String(cell ?? '').replace(/[\t\r\n]+/g, ' ').trim()).join('\t'))
    .join('\n');
}

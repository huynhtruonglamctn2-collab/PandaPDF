import { createWorker } from 'tesseract.js';
import { DocCategory } from '../types';
import { loadImageFromUrl } from './imageProcessing';

/**
 * Normalizes Vietnamese text (strips diacritics, maps đ/Đ -> d, lowercases, collapses spaces)
 * so offline Full-Text Search matches both accented ("Phiếu xuất kho") and unaccented ("phieu xuat") queries!
 */
export function normalizeVietnamese(input: string): string {
  return input
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function toPascalSlug(words: string): string {
  return normalizeVietnamese(words)
    .replace(/[^a-z0-9\s]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 5)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('');
}

function formatDateSlug(d = new Date()): string {
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const yyyy = d.getFullYear();
  return `${dd}-${mm}-${yyyy}`;
}

export interface SmartDocumentSuggestion {
  suggestedName: string; // without .pdf extension, e.g. "PhieuXuatKho_31-12-2026"
  suggestedCategory: DocCategory;
  detectedTypeLabel: string;
  extractedDate?: string;
  extractedText: string;
}

const DOC_TYPE_RULES: {
  keywords: string[];
  slug: string;
  label: string;
  category: DocCategory;
}[] = [
  {
    keywords: ['phieu xuat kho', 'xuat kho', 'phieu giao hang', 'bien ban giao nhan'],
    slug: 'PhieuXuatKho',
    label: 'Phiếu xuất kho',
    category: 'Kho vận',
  },
  {
    keywords: ['phieu nhap kho', 'nhap kho'],
    slug: 'PhieuNhapKho',
    label: 'Phiếu nhập kho',
    category: 'Kho vận',
  },
  {
    keywords: ['bang ke', 'danh muc vat tu', 'vat tu', 'phieu yeu cau'],
    slug: 'BangKeVatTu',
    label: 'Bảng kê / Vật tư',
    category: 'Kho vận',
  },
  {
    keywords: ['hoa don gia tri gia tang', 'hoa don gtgt', 'hoa don ban hang', 'hoa don', 'vat invoice', 'invoice', 'receipt'],
    slug: 'HoaDon',
    label: 'Hóa đơn',
    category: 'Hóa đơn',
  },
  {
    keywords: ['phieu thu', 'phieu chi', 'giay bao no', 'giay bao co', 'uy nhiem chi'],
    slug: 'ChungTuThuChi',
    label: 'Chứng từ thu chi',
    category: 'Hóa đơn',
  },
  {
    keywords: ['bao gia', 'bang bao gia', 'quotation'],
    slug: 'BaoGia',
    label: 'Báo giá',
    category: 'Hóa đơn',
  },
  {
    keywords: ['hop dong lao dong', 'hop dong kinh te', 'hop dong mua ban', 'hop dong thue', 'hop dong', 'phu luc hop dong', 'contract'],
    slug: 'HopDong',
    label: 'Hợp đồng',
    category: 'Hợp đồng',
  },
  {
    keywords: ['bien ban nghiem thu', 'bien ban thanh ly', 'bien ban hop', 'bien ban'],
    slug: 'BienBan',
    label: 'Biên bản',
    category: 'Hợp đồng',
  },
  {
    keywords: ['can cuoc cong dan', 'can cuoc', 'chung minh nhan dan', 'ho chieu', 'passport', 'giay phep lai xe'],
    slug: 'CCCD_GiayTo',
    label: 'CCCD / Giấy tờ tùy thân',
    category: 'CCCD / Thẻ',
  },
  {
    keywords: ['giay chung nhan quyen su dung dat', 'giay chung nhan', 'giay khai sinh', 'giay dang ky kinh doanh', 'giay phep'],
    slug: 'GiayChungNhan',
    label: 'Giấy chứng nhận',
    category: 'Tài liệu',
  },
  {
    keywords: ['don xin', 'to trinh', 'cong van', 'quyet dinh', 'thong bao', 'giay uy quyen'],
    slug: 'VanBanHanhChinh',
    label: 'Văn bản hành chính',
    category: 'Tài liệu',
  },
  {
    keywords: ['ghi chu', 'note', 'tom tat', 'bai giang'],
    slug: 'GhiChu',
    label: 'Ghi chú',
    category: 'Ghi chú',
  },
];

/**
 * Pure heuristic Vietnamese document classifier & smart filename generator from OCR text.
 */
export function analyzeOcrTextForDocument(rawText: string, nowDate = new Date()): SmartDocumentSuggestion {
  const cleanText = rawText.replace(/\r/g, '\n').trim();
  const normFull = normalizeVietnamese(cleanText);

  // Extract date inside text (e.g. "Ngày 30 tháng 12 năm 2026" or "30/12/2026" or "30-12-2026")
  let extractedDate: string | undefined;
  const viDateMatch = normFull.match(/ngay\s*(\d{1,2})\s*thang\s*(\d{1,2})\s*nam\s*(20\d{2}|19\d{2})/);
  const slashDateMatch = cleanText.match(/\b(\d{1,2})[\/.-](\d{1,2})[\/.-](20\d{2}|19\d{2})\b/);
  if (viDateMatch) {
    const dd = viDateMatch[1].padStart(2, '0');
    const mm = viDateMatch[2].padStart(2, '0');
    extractedDate = `${dd}-${mm}-${viDateMatch[3]}`;
  } else if (slashDateMatch) {
    const dd = slashDateMatch[1].padStart(2, '0');
    const mm = slashDateMatch[2].padStart(2, '0');
    const dNum = Number(dd);
    const mNum = Number(mm);
    if (dNum >= 1 && dNum <= 31 && mNum >= 1 && mNum <= 12) {
      extractedDate = `${dd}-${mm}-${slashDateMatch[3]}`;
    }
  }
  const datePart = extractedDate || formatDateSlug(nowDate);

  // Extract optional voucher/contract number (e.g. "Số: 0123/PXK" or "Số HD: 45")
  const codeMatch = normFull.match(/(?:so|ma so|so hd|so phieu)\s*[:.]?\s*([a-z0-9]{2,10})/);
  const codeSuffix = codeMatch && /\d/.test(codeMatch[1]) ? `_${codeMatch[1].toUpperCase()}` : '';

  // Match known Vietnamese office document types
  for (const rule of DOC_TYPE_RULES) {
    if (rule.keywords.some((kw) => normFull.includes(kw))) {
      return {
        suggestedName: `${rule.slug}${codeSuffix}_${datePart}`,
        suggestedCategory: rule.category,
        detectedTypeLabel: rule.label,
        extractedDate,
        extractedText: cleanText,
      };
    }
  }

  // Fallback: extract cleanest meaningful header line (ignoring boilerplate Republic header)
  const lines = cleanText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => {
      const nl = normalizeVietnamese(l);
      if (nl.length < 4) return false;
      if (nl.includes('cong hoa xa hoi') || nl.includes('doc lap') || nl.includes('hanh phuc')) return false;
      return /[a-z0-9]{3,}/.test(nl);
    });

  const bestHeader = lines[0] || '';
  const slug = toPascalSlug(bestHeader);
  const finalSlug = slug.length >= 3 ? slug : 'TaiLieuScan';

  return {
    suggestedName: `${finalSlug}${codeSuffix}_${datePart}`,
    suggestedCategory: 'Tài liệu',
    detectedTypeLabel: bestHeader ? bestHeader.slice(0, 36) : 'Tài liệu',
    extractedDate,
    extractedText: cleanText,
  };
}

/**
 * Fast header-only OCR smart file naming (crops top 42% of first page -> 2.5x faster than full-page OCR!).
 */
export async function smartSuggestDocumentFromImage(
  imageDataUrl: string,
  onStatus?: (msg: string) => void
): Promise<SmartDocumentSuggestion> {
  onStatus?.('Đang đọc tiêu đề đầu trang bằng OCR...');
  const img = await loadImageFromUrl(imageDataUrl);
  const cropH = Math.max(120, Math.round(img.height * 0.44));
  const maxW = 1400;
  const scale = Math.min(1, maxW / Math.max(img.width, 1));
  const cw = Math.max(100, Math.round(img.width * scale));
  const ch = Math.max(80, Math.round(cropH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    return analyzeOcrTextForDocument('');
  }
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, cw, ch);
  ctx.drawImage(img, 0, 0, img.width, cropH, 0, 0, cw, ch);

  const worker = await createWorker('vie+eng');
  try {
    const rec = await worker.recognize(canvas.toDataURL('image/png'));
    const text = rec.data.text?.trim() || '';
    return analyzeOcrTextForDocument(text);
  } finally {
    await worker.terminate().catch(() => {});
  }
}

/**
 * Multi-token accent-insensitive Vietnamese matcher:
 * Returns true if every whitespace-separated token in `query` appears in `haystack`
 * (e.g. "mat bich hdpe" matches "Mặt bích BU HDPE D110").
 */
export function matchesVietnameseTokens(haystack: string, query: string): boolean {
  const normQ = normalizeVietnamese(query);
  if (!normQ) return true;
  const normH = normalizeVietnamese(haystack);
  const tokens = normQ.split(' ').filter(Boolean);
  return tokens.every((tok) => normH.includes(tok));
}

/**
 * Finds a clean contextual snippet around a full-text search match inside `ocrText`
 * (works with both exact phrase AND multi-token accented/unaccented Vietnamese queries).
 */
export function findOcrMatchSnippet(ocrText: string | undefined, query: string): string | null {
  if (!ocrText || !query.trim()) return null;
  const normQ = normalizeVietnamese(query);
  if (!normQ) return null;
  const tokens = normQ.split(' ').filter(Boolean);

  const lines = ocrText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // 1) Prefer line containing exact phrase
  for (const line of lines) {
    if (normalizeVietnamese(line).includes(normQ)) {
      return line.length > 96 ? `${line.slice(0, 93)}...` : line;
    }
  }
  // 2) Next prefer line containing all query tokens (e.g. "mat bich hdpe" -> "11 Mặt bích BU HDPE D110")
  if (tokens.length > 1) {
    for (const line of lines) {
      const nl = normalizeVietnamese(line);
      if (tokens.every((t) => nl.includes(t))) {
        return line.length > 96 ? `${line.slice(0, 93)}...` : line;
      }
    }
  }
  // 3) Fallback: line containing the longest token if all tokens exist across the document
  const normFull = normalizeVietnamese(ocrText);
  if (!tokens.every((t) => normFull.includes(t))) return null;
  const anchorTok = [...tokens].sort((a, b) => b.length - a.length)[0];
  for (const line of lines) {
    if (normalizeVietnamese(line).includes(anchorTok)) {
      return line.length > 96 ? `${line.slice(0, 93)}...` : line;
    }
  }
  return ocrText.slice(0, 93).replace(/\s+/g, ' ').trim() + '…';
}

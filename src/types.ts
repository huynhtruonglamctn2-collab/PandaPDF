export type AppTab = 'tools' | 'reader' | 'scan' | 'library' | 'settings';

export type ToolId =
  | 'scan'
  | 'reader'
  | 'merge'
  | 'split'
  | 'compress'
  | 'edit-pdf'
  | 'sign'
  | 'converter'
  | 'images-to-pdf'
  | 'pdf-to-images'
  | 'extract-images'
  | 'protect'
  | 'unlock'
  | 'rotate'
  | 'delete-pages'
  | 'extract-pages'
  | 'organize'
  | 'webpage-to-pdf'
  | 'ocr'
  | 'watermark'
  | 'page-numbers'
  | 'overlay'
  | 'compare'
  | 'optimize-web'
  | 'redact'
  | 'create-pdf';

export type ToolCategory = 'all' | 'favorites' | 'scan' | 'edit' | 'convert' | 'security';

export interface ToolDefinition {
  id: ToolId;
  title: string;
  shortDesc: string;
  category: Exclude<ToolCategory, 'all' | 'favorites'>;
  accentBg: string;
  accentText: string;
}

export type ScanMode = 'document' | 'id-card' | 'receipt' | 'whiteboard';

export type FilterPreset =
  | 'whiten'
  | 'ink-layer'
  | 'stamp-sign'
  | 'flat-clean'
  | 'magic'
  | 'lighten'
  | 'vivid-doc'
  | 'bw'
  | 'bw-eco'
  | 'bw-bold'
  | 'grayscale'
  | 'gray-clean'
  | 'warm-book'
  | 'original';

export interface InkLayerOptions {
  keepBlue: boolean;
  keepRed: boolean;
  keepBlack: boolean;
  sensitivity: number; // 0..100 (default 65)
}

export interface CornerPoint {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface ScanPage {
  id: string;
  originalDataUrl: string;
  processedDataUrl: string;
  corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint]; // TL, TR, BR, BL
  filter: FilterPreset;
  inkLayer?: InkLayerOptions;
  brightness: number; // -40..40
  contrast: number; // -40..40
  sharpness?: number; // 0..100 (default 50)
  rotation: number; // 0, 90, 180, 270
  width: number;
  height: number;
  label?: string;
}

export type DocCategory = 'Tài liệu' | 'CCCD / Thẻ' | 'Hóa đơn' | 'Đã xử lý';

export interface SavedDocument {
  id: string;
  name: string;
  category: DocCategory;
  pageCount: number;
  sizeBytes: number;
  createdAt: number;
  updatedAt: number;
  thumbnailDataUrl: string;
  blob: Blob;
  ocrText?: string;
}

export interface SavedSignature {
  id: string;
  name: string;
  dataUrl: string;
  createdAt: number;
}

export type PageSizeOption = 'a3' | 'a4' | 'a5' | 'b4' | 'b5' | 'letter' | 'legal' | 'fit';
export type PageOrientation = 'portrait' | 'landscape';
export type MarginOption = 'fill' | 'none' | 'small' | 'normal';
export type PdfDpiOption = 150 | 200 | 300 | 0; // 0 = giữ nguyên độ phân giải gốc của ảnh

export interface UserPreferences {
  defaultPageSize: PageSizeOption;
  defaultFilter: FilterPreset;
  defaultQuality: number; // 0.6 | 0.8 | 0.9 | 0.96
  defaultDpi: PdfDpiOption;
  autoSaveToLibrary: boolean;
}

export interface ScanDraft {
  id: string; // 'active_scan_draft' for live auto-save, or 'draft_<ts>' for saved drafts
  title: string;
  mode: ScanMode;
  pages: ScanPage[];
  activeIndex: number;
  pageSize: PageSizeOption;
  orientation: PageOrientation;
  margin: MarginOption;
  quality: number;
  dpi?: PdfDpiOption;
  idFrontUrl: string | null;
  idBackUrl: string | null;
  updatedAt: number;
}

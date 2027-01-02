export type AppTab = 'tools' | 'reader' | 'scan' | 'note' | 'library' | 'settings';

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
  | 'create-pdf'
  | 'crop-pdf'
  | 'nup-pdf'
  | 'pdf-to-word'
  | 'resize-pdf'
  | 'remove-blank-pages'
  | 'flatten-pdf'
  | 'table-to-excel';

export type ToolCategory = 'all' | 'favorites' | 'scan' | 'edit' | 'convert' | 'security';

export interface ToolDefinition {
  id: ToolId;
  title: string;
  shortDesc: string;
  category: Exclude<ToolCategory, 'all' | 'favorites'>;
  accentBg: string;
  accentText: string;
}

export type ScanMode =
  | 'document'
  | 'screen'
  | 'plastic-sleeve'
  | 'book'
  | 'id-card'
  | 'receipt'
  | 'whiteboard';

export type FilterPreset =
  | 'whiten'
  | 'enhanced-color'
  | 'shadow-removal'
  | 'clahe'
  | 'adaptive-threshold'
  | 'denoise'
  | 'screen-enhance'
  | 'anti-glare'
  | 'ink-layer'
  | 'stamp-sign'
  | 'flat-clean'
  | 'magic'
  | 'pro-clean'
  | 'no-handwriting'
  | 'no-watermark'
  | 'ink-saver'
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

export interface ScanEraseStroke {
  points: CornerPoint[]; // normalized 0..1 coordinates on the final displayed page
  radius: number; // normalized brush radius relative to min(width, height), e.g. 0.02..0.07
}

export type ScanAspectPreset =
  | 'auto'
  | 'a4'
  | 'a3'
  | 'a5'
  | 'b5'
  | 'letter'
  | 'legal'
  | 'id-card'
  | 'passport'
  | 'business-card'
  | 'receipt'
  | 'photo-4x6'
  | 'square';

export interface ScanPage {
  id: string;
  originalDataUrl: string;
  processedDataUrl: string;
  corners: [CornerPoint, CornerPoint, CornerPoint, CornerPoint]; // TL, TR, BR, BL
  filter: FilterPreset;
  inkLayer?: InkLayerOptions;
  brightness: number; // -40..40
  contrast: number; // -40..40
  sharpness?: number; // 0..100 (default 68)
  rotation: number; // 0, 90, 180, 270
  skewAngle?: number; // fine auto-deskew angle in degrees (-8..+8)
  eraseStrokes?: ScanEraseStroke[]; // CamScanner-style Magic Eraser (finger/stain removal)
  autoTrimBorder?: boolean; // Post-warp automatic foreign border & curved-edge bleed cleanup (default true)
  aspectPreset?: ScanAspectPreset; // Target paper/card proportion (default 'auto' perspective-corrected)
  detectionMode?: 'document' | 'screen'; // Document Mode vs Screen Mode pipeline flag
  autoDenoise?: boolean; // Optional edge-preserving bilateral denoising before enhancement
  width: number;
  height: number;
  label?: string;
}

export type DocCategory =
  | 'Tài liệu'
  | 'Hóa đơn'
  | 'Hợp đồng'
  | 'Kho vận'
  | 'CCCD / Thẻ'
  | 'Ghi chú'
  | 'Đã xử lý';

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

// ============================================================================
// CollaNote-Style Digital Notebook Types
// ============================================================================

export type NotePaperTemplate =
  | 'blank'
  | 'lined-narrow'
  | 'lined-wide'
  | 'lined-margin'
  | 'grid'
  | 'carreau' // Vietnamese 4-square student notebook (Ô ly tập VN)
  | 'dot'
  | 'cornell'
  | 'todo';

export type NoteToolKind = 'pen' | 'fountain' | 'highlighter' | 'eraser' | 'line' | 'rect' | 'circle' | 'arrow' | 'text' | 'select';

export interface NoteStrokePoint {
  x: number; // normalized 0..1 on A4 page (1000 x 1414 logical units)
  y: number; // normalized 0..1
  p?: number; // pointer pressure 0.1..1.0
}

export interface NoteStroke {
  id: string;
  kind: 'pen' | 'fountain' | 'highlighter' | 'line' | 'rect' | 'circle' | 'arrow';
  color: string;
  width: number; // logical stroke width in px on 1000px-wide page
  opacity: number;
  points: NoteStrokePoint[];
}

export interface NoteTextItem {
  id: string;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  w: number; // normalized 0.12..0.96
  text: string;
  fontSize: number; // px on 1000px-wide page (e.g. 22..48)
  color: string;
  fontFamily?: 'sans' | 'serif' | 'handwriting' | 'mono';
  bold?: boolean;
}

export interface NoteImageItem {
  id: string;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
  w: number; // normalized 0.1..0.94
  h: number; // normalized 0.08..0.94
  dataUrl: string;
  label?: string;
}

export interface NotePage {
  id: string;
  template: NotePaperTemplate;
  paperColor: string; // Hex color (e.g. '#FFFFFF', '#FCF8EE', '#1C2024')
  lineOpacity: number; // 0.15..1.0
  lineSpacing: number; // 0.75..1.4 multiplier
  strokes: NoteStroke[];
  texts: NoteTextItem[];
  images: NoteImageItem[];
}

export interface NoteBook {
  id: string;
  title: string;
  coverColor: string;
  pages: NotePage[];
  activePageIndex: number;
  createdAt: number;
  updatedAt: number;
}

export interface IncomingNotePayload {
  id: number;
  title?: string;
  text?: string;
  imageDataUrl?: string;
}

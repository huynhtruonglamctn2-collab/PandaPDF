import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookMarked,
  Check,
  ChevronLeft,
  ChevronRight,
  Circle,
  Copy,
  Download,
  Eraser,
  FilePlus2,
  Highlighter,
  ImagePlus,
  Minus,
  MousePointer2,
  NotebookPen,
  Palette,
  Pen,
  PenTool,
  Plus,
  Redo2,
  Search,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
} from 'lucide-react';
import { imageFileToNormalizedDataUrl, loadImageFromUrl } from '../lib/imageProcessing';
import { imagesToPdf } from '../lib/pdfEngine';
import {
  deleteNotebook,
  downloadBlob,
  formatDateVi,
  getAllNotebooks,
  saveNotebook,
} from '../lib/storage';
import {
  IncomingNotePayload,
  NoteBook,
  NoteImageItem,
  NotePage,
  NotePaperTemplate,
  NoteStroke,
  NoteStrokePoint,
  NoteTextItem,
  NoteToolKind,
  SavedDocument,
} from '../types';
import { PandaProgressOverlay } from './PandaProgressBar';

interface CollaNoteStudioProps {
  incomingPayload?: IncomingNotePayload | null;
  onConsumeIncoming?: () => void;
  onSaveDocument: (doc: SavedDocument) => Promise<void>;
  onNotify: (msg: string) => void;
}

const LOGICAL_W = 1000;
const LOGICAL_H = 1414; // A4 exact √2 ratio

const PAPER_TEMPLATES: { id: NotePaperTemplate; label: string; desc: string }[] = [
  { id: 'lined-margin', label: 'Kẻ ngang lề đỏ', desc: 'Chuẩn sổ ghi chép học tập & văn phòng' },
  { id: 'carreau', label: 'Ô ly tập VN', desc: 'Vở 4 ô ly vuông nhỏ truyền thống' },
  { id: 'lined-narrow', label: 'Kẻ ngang hẹp', desc: 'Dòng hẹp 7mm viết được nhiều nội dung' },
  { id: 'lined-wide', label: 'Kẻ ngang rộng', desc: 'Dòng thoáng 9.5mm dễ đọc, viết tay lớn' },
  { id: 'grid', label: 'Lưới ô vuông', desc: 'Kẻ ô vuông đều cho Toán, bảng biểu & sơ đồ' },
  { id: 'dot', label: 'Lưới chấm bi', desc: 'Phong cách Bullet Journal gọn mắt' },
  { id: 'cornell', label: 'Mẫu Cornell', desc: 'Chia cột Từ khóa · Ghi chú · Tóm tắt cuối trang' },
  { id: 'todo', label: 'Checklist việc', desc: 'Dòng kẻ kèm ô vuông đánh dấu công việc' },
  { id: 'blank', label: 'Giấy trơn', desc: 'Không đường kẻ — vẽ tự do hoặc dán ảnh scan' },
];

const PAPER_COLORS: { hex: string; label: string; dark?: boolean }[] = [
  { hex: '#FFFFFF', label: 'Trắng tinh' },
  { hex: '#FCF8EE', label: 'Kem dịu mắt' },
  { hex: '#FDF3D0', label: 'Vàng cổ điển' },
  { hex: '#EEF8F2', label: 'Xanh bạc hà' },
  { hex: '#EEF5FD', label: 'Xanh trời' },
  { hex: '#FDF0F3', label: 'Hồng pastel' },
  { hex: '#1C2024', label: 'Tối CollaNote', dark: true },
];

const PEN_COLORS = [
  '#1C2420',
  '#1D4ED8',
  '#DC2626',
  '#15803D',
  '#7C3AED',
  '#D97706',
  '#EC4899',
  '#FFFFFF',
];

const HIGHLIGHTER_COLORS = [
  '#FDE047',
  '#86EFAC',
  '#93C5FD',
  '#F9A8D4',
  '#FDBA74',
  '#C4B5FD',
];

const COVER_COLORS = ['#2F855A', '#2563EB', '#D97706', '#7C3AED', '#DC2626', '#0D9488'];

function isDarkHex(hex: string): boolean {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  return luma < 115;
}

function makeBlankPage(
  template: NotePaperTemplate = 'lined-margin',
  paperColor = '#FCF8EE',
  lineOpacity = 0.55,
  lineSpacing = 1
): NotePage {
  return {
    id: `np_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    template,
    paperColor,
    lineOpacity,
    lineSpacing,
    strokes: [],
    texts: [],
    images: [],
  };
}

function makeDefaultNotebook(title = 'Sổ tay PandaPDF'): NoteBook {
  const now = Date.now();
  return {
    id: `nb_${now}_${Math.random().toString(36).slice(2, 6)}`,
    title,
    coverColor: COVER_COLORS[Math.floor(Math.random() * COVER_COLORS.length)],
    pages: [makeBlankPage('lined-margin', '#FCF8EE')],
    activePageIndex: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Draw paper background + crisp vector template lines onto any HTML5 2D Canvas
 * (used identically for live high-DPI display AND 200-DPI A4 PDF export!).
 */
function drawPaperTemplateOnCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  page: NotePage
) {
  const dark = isDarkHex(page.paperColor);
  ctx.save();
  ctx.fillStyle = page.paperColor || '#FFFFFF';
  ctx.fillRect(0, 0, w, h);

  if (page.template === 'blank') {
    ctx.restore();
    return;
  }

  const sx = w / LOGICAL_W;
  const sy = h / LOGICAL_H;
  const op = Math.max(0.12, Math.min(1, page.lineOpacity ?? 0.55));
  const spacingMul = Math.max(0.7, Math.min(1.45, page.lineSpacing ?? 1));

  const mainLineColor = dark
    ? `rgba(210, 224, 232, ${(op * 0.42).toFixed(3)})`
    : `rgba(116, 148, 174, ${(op * 0.62).toFixed(3)})`;
  const subLineColor = dark
    ? `rgba(180, 198, 212, ${(op * 0.2).toFixed(3)})`
    : `rgba(148, 178, 200, ${(op * 0.34).toFixed(3)})`;
  const marginRedColor = dark
    ? `rgba(248, 113, 113, ${(op * 0.55).toFixed(3)})`
    : `rgba(220, 82, 92, ${(op * 0.58).toFixed(3)})`;

  const topHeaderY = 96 * sy;

  if (
    page.template === 'lined-narrow' ||
    page.template === 'lined-wide' ||
    page.template === 'lined-margin'
  ) {
    const baseGap = page.template === 'lined-narrow' ? 34 : page.template === 'lined-wide' ? 48 : 40;
    const stepY = baseGap * spacingMul * sy;
    ctx.strokeStyle = mainLineColor;
    ctx.lineWidth = Math.max(1, 1.2 * sx);
    ctx.beginPath();
    for (let y = topHeaderY; y < h - 42 * sy; y += stepY) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    if (page.template === 'lined-margin') {
      const marginX = 122 * sx;
      ctx.strokeStyle = marginRedColor;
      ctx.lineWidth = Math.max(1.2, 1.8 * sx);
      ctx.beginPath();
      ctx.moveTo(marginX, 0);
      ctx.lineTo(marginX, h);
      ctx.stroke();
    }
  } else if (page.template === 'grid') {
    const step = 36 * spacingMul * sx;
    ctx.strokeStyle = mainLineColor;
    ctx.lineWidth = Math.max(0.9, 1.1 * sx);
    ctx.beginPath();
    for (let x = step; x < w; x += step) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = step; y < h; y += step) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
  } else if (page.template === 'carreau') {
    // Authentic Vietnamese 4-sub-square notebook (Vở ô ly học sinh)
    const major = 48 * spacingMul * sx;
    const minor = major / 4;
    const marginX = Math.round((118 * sx) / major) * major;
    const startY = Math.round((84 * sy) / major) * major;

    // Fine minor 4x4 sub-grid
    ctx.strokeStyle = subLineColor;
    ctx.lineWidth = Math.max(0.6, 0.75 * sx);
    ctx.beginPath();
    for (let x = minor; x < w; x += minor) {
      ctx.moveTo(x, startY);
      ctx.lineTo(x, h - 32 * sy);
    }
    for (let y = startY; y <= h - 32 * sy; y += minor) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    // Bold major squares
    ctx.strokeStyle = mainLineColor;
    ctx.lineWidth = Math.max(1.1, 1.45 * sx);
    ctx.beginPath();
    for (let x = major; x < w; x += major) {
      ctx.moveTo(x, startY);
      ctx.lineTo(x, h - 32 * sy);
    }
    for (let y = startY; y <= h - 32 * sy; y += major) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();

    // Classic red vertical margin line
    ctx.strokeStyle = marginRedColor;
    ctx.lineWidth = Math.max(1.4, 2.0 * sx);
    ctx.beginPath();
    ctx.moveTo(marginX, 0);
    ctx.lineTo(marginX, h);
    ctx.stroke();
  } else if (page.template === 'dot') {
    const step = 36 * spacingMul * sx;
    const radius = Math.max(1.1, 1.85 * sx);
    ctx.fillStyle = dark
      ? `rgba(210, 224, 232, ${(op * 0.55).toFixed(3)})`
      : `rgba(100, 128, 150, ${(op * 0.72).toFixed(3)})`;
    for (let y = step; y < h - step * 0.5; y += step) {
      for (let x = step; x < w - step * 0.5; x += step) {
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (page.template === 'cornell') {
    const headerY = 148 * sy;
    const summaryY = h - 220 * sy;
    const cueX = 285 * sx;
    const stepY = 40 * spacingMul * sy;

    // Horizontal lines inside main notes area
    ctx.strokeStyle = subLineColor;
    ctx.lineWidth = Math.max(0.9, 1.1 * sx);
    ctx.beginPath();
    for (let y = headerY + stepY; y < summaryY - 8 * sy; y += stepY) {
      ctx.moveTo(cueX, y);
      ctx.lineTo(w - 36 * sx, y);
    }
    for (let y = summaryY + stepY; y < h - 32 * sy; y += stepY) {
      ctx.moveTo(36 * sx, y);
      ctx.lineTo(w - 36 * sx, y);
    }
    ctx.stroke();

    // Structural Cornell dividers
    ctx.strokeStyle = marginRedColor;
    ctx.lineWidth = Math.max(1.4, 2.1 * sx);
    ctx.beginPath();
    ctx.moveTo(36 * sx, headerY);
    ctx.lineTo(w - 36 * sx, headerY);
    ctx.moveTo(cueX, headerY);
    ctx.lineTo(cueX, summaryY);
    ctx.moveTo(36 * sx, summaryY);
    ctx.lineTo(w - 36 * sx, summaryY);
    ctx.stroke();

    // Quiet section labels
    ctx.fillStyle = dark ? 'rgba(210,224,232,0.52)' : 'rgba(92,110,100,0.62)';
    ctx.font = `700 ${Math.round(15 * sx)}px "Plus Jakarta Sans", sans-serif`;
    ctx.fillText('CHỦ ĐỀ / NGÀY:', 44 * sx, 64 * sy);
    ctx.fillText('TỪ KHÓA / CÂU HỎI', 44 * sx, headerY + 26 * sy);
    ctx.fillText('GHI CHÚ CHI TIẾT', cueX + 18 * sx, headerY + 26 * sy);
    ctx.fillText('TÓM TẮT CUỐI TRANG', 44 * sx, summaryY + 26 * sy);
  } else if (page.template === 'todo') {
    const stepY = 48 * spacingMul * sy;
    const boxX = 64 * sx;
    const boxSize = 20 * sx;

    ctx.strokeStyle = mainLineColor;
    ctx.lineWidth = Math.max(1, 1.25 * sx);
    for (let y = topHeaderY + 12 * sy; y < h - 48 * sy; y += stepY) {
      // Checkbox square
      ctx.strokeRect(boxX, y - boxSize * 0.85, boxSize, boxSize);
      // Horizontal rule
      ctx.beginPath();
      ctx.moveTo(boxX + boxSize + 18 * sx, y + 4 * sy);
      ctx.lineTo(w - 52 * sx, y + 4 * sy);
      ctx.stroke();
    }
  }

  ctx.restore();
}

function drawStrokeOnCanvas(
  ctx: CanvasRenderingContext2D,
  stroke: NoteStroke,
  w: number,
  h: number
) {
  if (stroke.points.length === 0) return;
  const scale = w / LOGICAL_W;
  ctx.save();
  ctx.globalAlpha = stroke.opacity;
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (stroke.kind === 'highlighter') {
    ctx.globalCompositeOperation = 'multiply';
  }

  const pts = stroke.points;
  const toX = (p: NoteStrokePoint) => p.x * w;
  const toY = (p: NoteStrokePoint) => p.y * h;

  if (stroke.kind === 'line' && pts.length >= 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    ctx.lineWidth = Math.max(1, stroke.width * scale);
    ctx.beginPath();
    ctx.moveTo(toX(a), toY(a));
    ctx.lineTo(toX(b), toY(b));
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (stroke.kind === 'rect' && pts.length >= 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    ctx.lineWidth = Math.max(1, stroke.width * scale);
    ctx.strokeRect(toX(a), toY(a), toX(b) - toX(a), toY(b) - toY(a));
    ctx.restore();
    return;
  }

  if (stroke.kind === 'circle' && pts.length >= 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    const cx = (toX(a) + toX(b)) / 2;
    const cy = (toY(a) + toY(b)) / 2;
    const rx = Math.max(2, Math.abs(toX(b) - toX(a)) / 2);
    const ry = Math.max(2, Math.abs(toY(b) - toY(a)) / 2);
    ctx.lineWidth = Math.max(1, stroke.width * scale);
    ctx.beginPath();
    ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (stroke.kind === 'arrow' && pts.length >= 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    const x1 = toX(a);
    const y1 = toY(a);
    const x2 = toX(b);
    const y2 = toY(b);
    const lw = Math.max(1.5, stroke.width * scale);
    ctx.lineWidth = lw;
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = Math.max(12 * scale, lw * 4.2);
    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.stroke();
    ctx.restore();
    return;
  }

  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(toX(pts[0]), toY(pts[0]), Math.max(1, (stroke.width * scale) / 2), 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }

  if (stroke.kind === 'fountain') {
    // Variable pressure-sensitive calligraphy segments
    for (let i = 1; i < pts.length; i++) {
      const p0 = pts[i - 1];
      const p1 = pts[i];
      const pressure = p1.p ?? 0.6;
      const dist = Math.hypot((p1.x - p0.x) * LOGICAL_W, (p1.y - p0.y) * LOGICAL_H);
      const speedFactor = Math.max(0.55, Math.min(1.25, 1.18 - dist * 0.018));
      ctx.lineWidth = Math.max(1, stroke.width * scale * (0.55 + pressure * 0.75) * speedFactor);
      ctx.beginPath();
      ctx.moveTo(toX(p0), toY(p0));
      ctx.lineTo(toX(p1), toY(p1));
      ctx.stroke();
    }
    ctx.restore();
    return;
  }

  // Smooth quadratic Bezier curve for Pen & Highlighter
  ctx.lineWidth = Math.max(1, stroke.width * scale);
  ctx.beginPath();
  ctx.moveTo(toX(pts[0]), toY(pts[0]));
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (toX(pts[i]) + toX(pts[i + 1])) / 2;
    const my = (toY(pts[i]) + toY(pts[i + 1])) / 2;
    ctx.quadraticCurveTo(toX(pts[i]), toY(pts[i]), mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(toX(last), toY(last));
  ctx.stroke();
  ctx.restore();
}

function fontCssForItem(item: NoteTextItem, scale: number): string {
  const family =
    item.fontFamily === 'serif'
      ? '"Tinos", Georgia, serif'
      : item.fontFamily === 'handwriting'
      ? '"Patrick Hand", "Dancing Script", cursive'
      : item.fontFamily === 'mono'
      ? '"JetBrains Mono", monospace'
      : '"Plus Jakarta Sans", "Be Vietnam Pro", sans-serif';
  return `${item.bold ? '700' : '500'} ${Math.max(10, Math.round(item.fontSize * scale))}px ${family}`;
}

function drawWrappedTextOnCanvas(
  ctx: CanvasRenderingContext2D,
  item: NoteTextItem,
  w: number,
  h: number
) {
  const scale = w / LOGICAL_W;
  ctx.save();
  ctx.font = fontCssForItem(item, scale);
  ctx.fillStyle = item.color;
  ctx.textBaseline = 'top';

  const startX = item.x * w;
  let curY = item.y * h;
  const maxWidth = Math.max(60 * scale, item.w * w);
  const lineHeight = item.fontSize * scale * 1.42;

  const paragraphs = (item.text || '').split(/\r?\n/);
  for (const para of paragraphs) {
    if (!para) {
      curY += lineHeight;
      continue;
    }
    const words = para.split(' ');
    let line = '';
    for (let i = 0; i < words.length; i++) {
      const testLine = line ? `${line} ${words[i]}` : words[i];
      if (ctx.measureText(testLine).width > maxWidth && line) {
        ctx.fillText(line, startX, curY);
        line = words[i];
        curY += lineHeight;
      } else {
        line = testLine;
      }
    }
    if (line) {
      ctx.fillText(line, startX, curY);
      curY += lineHeight;
    }
  }
  ctx.restore();
}

export const CollaNoteStudio: React.FC<CollaNoteStudioProps> = ({
  incomingPayload,
  onConsumeIncoming,
  onSaveDocument,
  onNotify,
}) => {
  const [notebooks, setNotebooks] = useState<NoteBook[]>([]);
  const [activeBookId, setActiveBookId] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [shelfOpen, setShelfOpen] = useState(false);
  const [paperPanelOpen, setPaperPanelOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  // Drawing / Annotation tool state
  const [tool, setTool] = useState<NoteToolKind>('pen');
  const [penColor, setPenColor] = useState('#1C2420');
  const [highlighterColor, setHighlighterColor] = useState('#FDE047');
  const [strokeWidth, setStrokeWidth] = useState(4);
  const [textFont, setTextFont] = useState<'sans' | 'serif' | 'handwriting' | 'mono'>('sans');
  const [textSize, setTextSize] = useState(26);

  // Selection & live drawing
  const [selectedTextId, setSelectedTextId] = useState<string | null>(null);
  const [selectedImageId, setSelectedImageId] = useState<string | null>(null);
  const [liveStroke, setLiveStroke] = useState<NoteStroke | null>(null);
  const drawingRef = useRef<NoteStroke | null>(null);

  // Undo / Redo per session
  const [undoStack, setUndoStack] = useState<NotePage[][]>([]);
  const [redoStack, setRedoStack] = useState<NotePage[][]>([]);

  // Export state
  const [exporting, setExporting] = useState(false);
  const [exportPct, setExportPct] = useState(0);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const imageInputId = useId();
  const lastConsumedPayloadIdRef = useRef<number | null>(null);

  // Hydrate notebooks from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    getAllNotebooks().then((list) => {
      if (cancelled) return;
      if (list.length > 0) {
        setNotebooks(list);
        setActiveBookId(list[0].id);
      } else {
        const initial = makeDefaultNotebook('Sổ tay học tập & công việc');
        setNotebooks([initial]);
        setActiveBookId(initial.id);
        saveNotebook(initial);
      }
      setHydrated(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const activeBook = useMemo(
    () => notebooks.find((b) => b.id === activeBookId) ?? notebooks[0] ?? null,
    [notebooks, activeBookId]
  );

  const activePageIndex = activeBook
    ? Math.max(0, Math.min(activeBook.activePageIndex, activeBook.pages.length - 1))
    : 0;
  const activePage: NotePage | null = activeBook?.pages[activePageIndex] ?? null;

  // Debounced auto-save active notebook to IndexedDB
  useEffect(() => {
    if (!hydrated || !activeBook) return;
    const t = window.setTimeout(() => {
      saveNotebook(activeBook);
    }, 350);
    return () => window.clearTimeout(t);
  }, [hydrated, activeBook]);

  // Helper to mutate active notebook immutably with optional Undo checkpoint
  const mutateActiveBook = useCallback(
    (updater: (book: NoteBook) => NoteBook, pushUndo = false) => {
      if (!activeBook) return;
      if (pushUndo) {
        setUndoStack((prev) => [...prev.slice(-29), activeBook.pages]);
        setRedoStack([]);
      }
      setNotebooks((prev) =>
        prev.map((b) =>
          b.id === activeBook.id ? { ...updater(b), updatedAt: Date.now() } : b
        )
      );
    },
    [activeBook]
  );

  const mutateActivePage = useCallback(
    (updater: (page: NotePage) => NotePage, pushUndo = false) => {
      mutateActiveBook((book) => {
        const idx = Math.max(0, Math.min(book.activePageIndex, book.pages.length - 1));
        const nextPages = book.pages.map((p, i) => (i === idx ? updater(p) : p));
        return { ...book, pages: nextPages };
      }, pushUndo);
    },
    [mutateActiveBook]
  );

  // Handle incoming Scanned Page or OCR Text from Scanner / PDF OCR!
  useEffect(() => {
    if (!hydrated || !incomingPayload) return;
    if (lastConsumedPayloadIdRef.current === incomingPayload.id) return;
    lastConsumedPayloadIdRef.current = incomingPayload.id;

    const applyIncoming = async () => {
      const targetBook = activeBook ?? makeDefaultNotebook(incomingPayload.title || 'Ghi chú từ Scan');
      const curPage = targetBook.pages[targetBook.activePageIndex] ?? targetBook.pages[0];
      const darkPaper = isDarkHex(curPage?.paperColor || '#FCF8EE');

      const hasExistingContent =
        curPage &&
        (curPage.strokes.length > 0 || curPage.texts.length > 0 || curPage.images.length > 0);

      const newPage: NotePage = makeBlankPage(
        incomingPayload.imageDataUrl ? 'blank' : curPage?.template || 'lined-margin',
        curPage?.paperColor || '#FCF8EE',
        curPage?.lineOpacity ?? 0.55,
        curPage?.lineSpacing ?? 1
      );

      if (incomingPayload.imageDataUrl) {
        let aspect = 0.72;
        try {
          const img = await loadImageFromUrl(incomingPayload.imageDataUrl);
          aspect = Math.max(0.35, Math.min(2.2, img.width / Math.max(1, img.height)));
        } catch {
          // Keep default aspect
        }
        const imgW = 0.82;
        const imgH = Math.min(0.84, (imgW * LOGICAL_W) / (aspect * LOGICAL_H));
        const imgItem: NoteImageItem = {
          id: `nimg_${Date.now()}`,
          x: (1 - imgW) / 2,
          y: 0.06,
          w: imgW,
          h: Math.max(0.18, imgH),
          dataUrl: incomingPayload.imageDataUrl,
          label: incomingPayload.title,
        };
        newPage.images.push(imgItem);
        setSelectedImageId(imgItem.id);
      }

      if (incomingPayload.text?.trim()) {
        const textItem: NoteTextItem = {
          id: `ntxt_${Date.now()}`,
          x: 0.09,
          y: incomingPayload.imageDataUrl ? 0.55 : 0.08,
          w: 0.84,
          text: incomingPayload.text.trim(),
          fontSize: 25,
          color: darkPaper ? '#F8FAFC' : '#1C2420',
          fontFamily: 'sans',
        };
        newPage.texts.push(textItem);
        setSelectedTextId(textItem.id);
      }

      const nextTitle =
        !hasExistingContent && incomingPayload.title && targetBook.pages.length === 1
          ? incomingPayload.title
          : targetBook.title;

      const updatedBook: NoteBook = {
        ...targetBook,
        title: nextTitle,
        pages: hasExistingContent ? [...targetBook.pages, newPage] : [newPage],
        activePageIndex: hasExistingContent ? targetBook.pages.length : 0,
        updatedAt: Date.now(),
      };

      setNotebooks((prev) => {
        const exists = prev.some((b) => b.id === updatedBook.id);
        return exists ? prev.map((b) => (b.id === updatedBook.id ? updatedBook : b)) : [updatedBook, ...prev];
      });
      setActiveBookId(updatedBook.id);
      saveNotebook(updatedBook);
      onConsumeIncoming?.();
      onNotify(
        incomingPayload.imageDataUrl
          ? 'Đã chèn trang Scan vào sổ Ghi chú — bạn có thể viết, highlight hoặc xuất PDF!'
          : 'Đã chèn văn bản OCR vào sổ Ghi chú để chỉnh sửa & lưu!'
      );
    };

    applyIncoming();
  }, [hydrated, incomingPayload, activeBook, onConsumeIncoming, onNotify]);

  // Render high-DPI paper + strokes onto the interactive canvas
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !activePage) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const renderW = Math.round(LOGICAL_W * dpr);
    const renderH = Math.round(LOGICAL_H * dpr);
    if (canvas.width !== renderW || canvas.height !== renderH) {
      canvas.width = renderW;
      canvas.height = renderH;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    drawPaperTemplateOnCanvas(ctx, renderW, renderH, activePage);
    for (const s of activePage.strokes) {
      drawStrokeOnCanvas(ctx, s, renderW, renderH);
    }
    if (liveStroke) {
      drawStrokeOnCanvas(ctx, liveStroke, renderW, renderH);
    }
  }, [activePage, liveStroke]);

  // Undo / Redo handlers
  const handleUndo = () => {
    if (!activeBook || undoStack.length === 0) return;
    const prevPages = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r, activeBook.pages]);
    setNotebooks((list) =>
      list.map((b) =>
        b.id === activeBook.id
          ? {
              ...b,
              pages: prevPages,
              activePageIndex: Math.min(b.activePageIndex, Math.max(0, prevPages.length - 1)),
              updatedAt: Date.now(),
            }
          : b
      )
    );
  };

  const handleRedo = () => {
    if (!activeBook || redoStack.length === 0) return;
    const nextPages = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((s) => [...s, activeBook.pages]);
    setNotebooks((list) =>
      list.map((b) =>
        b.id === activeBook.id
          ? {
              ...b,
              pages: nextPages,
              activePageIndex: Math.min(b.activePageIndex, Math.max(0, nextPages.length - 1)),
              updatedAt: Date.now(),
            }
          : b
      )
    );
  };

  // Convert pointer event to normalized 0..1 coordinates on paper stage
  const getNormalizedPoint = (e: React.PointerEvent): NoteStrokePoint | null => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
      p: e.pressure && e.pressure > 0 ? Math.min(1, Math.max(0.15, e.pressure)) : 0.6,
    };
  };

  // Erase any stroke near normalized point
  const eraseNearPoint = (pt: NoteStrokePoint) => {
    if (!activePage || activePage.strokes.length === 0) return;
    const thresh = 0.028;
    const hit = activePage.strokes.some((s) =>
      s.points.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < thresh)
    );
    if (hit) {
      mutateActivePage(
        (page) => ({
          ...page,
          strokes: page.strokes.filter(
            (s) => !s.points.some((p) => Math.hypot(p.x - pt.x, p.y - pt.y) < thresh)
          ),
        }),
        true
      );
    }
  };

  const handleStagePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!activePage) return;
    const pt = getNormalizedPoint(e);
    if (!pt) return;

    if (tool === 'select') {
      setSelectedTextId(null);
      setSelectedImageId(null);
      return;
    }

    if (tool === 'text') {
      const dark = isDarkHex(activePage.paperColor);
      const newText: NoteTextItem = {
        id: `ntxt_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        x: Math.min(0.65, Math.max(0.05, pt.x)),
        y: Math.min(0.85, Math.max(0.05, pt.y)),
        w: 0.45,
        text: 'Nhập ghi chú...',
        fontSize: textSize,
        color: dark && penColor === '#1C2420' ? '#FFFFFF' : penColor,
        fontFamily: textFont,
      };
      mutateActivePage((p) => ({ ...p, texts: [...p.texts, newText] }), true);
      setSelectedTextId(newText.id);
      setSelectedImageId(null);
      setTool('select');
      return;
    }

    e.currentTarget.setPointerCapture(e.pointerId);
    setSelectedTextId(null);
    setSelectedImageId(null);

    if (tool === 'eraser') {
      eraseNearPoint(pt);
      return;
    }

    const isHighlighter = tool === 'highlighter';
    const stroke: NoteStroke = {
      id: `nstk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      kind: tool,
      color: isHighlighter ? highlighterColor : penColor,
      width: isHighlighter ? Math.max(18, strokeWidth * 4.2) : strokeWidth,
      opacity: isHighlighter ? 0.42 : 1,
      points: [pt],
    };
    drawingRef.current = stroke;
    setLiveStroke(stroke);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pt = getNormalizedPoint(e);
    if (!pt) return;

    if (tool === 'eraser' && e.buttons > 0) {
      eraseNearPoint(pt);
      return;
    }

    const cur = drawingRef.current;
    if (!cur) return;

    const isShape =
      cur.kind === 'line' || cur.kind === 'rect' || cur.kind === 'circle' || cur.kind === 'arrow';
    const nextPoints = isShape ? [cur.points[0], pt] : [...cur.points, pt];
    const updated: NoteStroke = { ...cur, points: nextPoints };
    drawingRef.current = updated;
    setLiveStroke(updated);
  };

  const handleStagePointerUp = () => {
    const finished = drawingRef.current;
    if (!finished) return;
    drawingRef.current = null;
    setLiveStroke(null);
    mutateActivePage((page) => ({ ...page, strokes: [...page.strokes, finished] }), true);
  };

  // Insert photo / scan sticker from device gallery
  const handleInsertImageFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f || !activePage) return;
    try {
      const dataUrl = await imageFileToNormalizedDataUrl(f, 2200);
      const img = await loadImageFromUrl(dataUrl);
      const aspect = Math.max(0.35, Math.min(2.5, img.width / Math.max(1, img.height)));
      const w = 0.56;
      const h = Math.min(0.68, (w * LOGICAL_W) / (aspect * LOGICAL_H));
      const item: NoteImageItem = {
        id: `nimg_${Date.now()}`,
        x: 0.22,
        y: 0.14,
        w,
        h: Math.max(0.14, h),
        dataUrl,
        label: f.name,
      };
      mutateActivePage((p) => ({ ...p, images: [...p.images, item] }), true);
      setSelectedImageId(item.id);
      setTool('select');
      onNotify('Đã chèn ảnh vào trang ghi chú!');
    } catch {
      onNotify('Không thể nạp ảnh này.');
    }
  };

  // Dragging & resizing text/image overlays
  const startDragOverlay = (
    e: React.PointerEvent,
    kind: 'text' | 'image' | 'image-resize',
    id: string,
    origX: number,
    origY: number,
    origW: number,
    origH: number
  ) => {
    e.stopPropagation();
    const startClientX = e.clientX;
    const startClientY = e.clientY;
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;

    const onMove = (mv: PointerEvent) => {
      const dx = (mv.clientX - startClientX) / rect.width;
      const dy = (mv.clientY - startClientY) / rect.height;

      mutateActivePage((page) => {
        if (kind === 'text') {
          return {
            ...page,
            texts: page.texts.map((t) =>
              t.id === id
                ? {
                    ...t,
                    x: Math.max(0.02, Math.min(0.92 - t.w * 0.4, origX + dx)),
                    y: Math.max(0.02, Math.min(0.94, origY + dy)),
                  }
                : t
            ),
          };
        }
        if (kind === 'image') {
          return {
            ...page,
            images: page.images.map((im) =>
              im.id === id
                ? {
                    ...im,
                    x: Math.max(0, Math.min(1 - im.w, origX + dx)),
                    y: Math.max(0, Math.min(1 - im.h, origY + dy)),
                  }
                : im
            ),
          };
        }
        return {
          ...page,
          images: page.images.map((im) =>
            im.id === id
              ? {
                  ...im,
                  w: Math.max(0.14, Math.min(0.96 - im.x, origW + dx)),
                  h: Math.max(0.1, Math.min(0.96 - im.y, origH + dy)),
                }
              : im
          ),
        };
      });
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // === NOTEBOOK & PAGE MANAGEMENT ===
  const handleCreateNotebook = () => {
    const nb = makeDefaultNotebook(`Sổ tay mới ${notebooks.length + 1}`);
    setNotebooks((prev) => [nb, ...prev]);
    setActiveBookId(nb.id);
    saveNotebook(nb);
    setUndoStack([]);
    setRedoStack([]);
    setShelfOpen(false);
    onNotify('Đã tạo sổ ghi chú mới!');
  };

  const handleDeleteBook = async (id: string) => {
    if (notebooks.length <= 1) {
      onNotify('Cần giữ lại ít nhất 1 sổ ghi chú.');
      return;
    }
    await deleteNotebook(id);
    const remaining = notebooks.filter((b) => b.id !== id);
    setNotebooks(remaining);
    if (activeBookId === id) {
      setActiveBookId(remaining[0]?.id ?? null);
    }
    onNotify('Đã xóa sổ ghi chú.');
  };

  const handleAddPage = () => {
    if (!activeBook || !activePage) return;
    const next = makeBlankPage(
      activePage.template,
      activePage.paperColor,
      activePage.lineOpacity,
      activePage.lineSpacing
    );
    mutateActiveBook(
      (b) => ({
        ...b,
        pages: [...b.pages, next],
        activePageIndex: b.pages.length,
      }),
      true
    );
  };

  const handleDuplicatePage = () => {
    if (!activeBook || !activePage) return;
    const copy: NotePage = {
      ...JSON.parse(JSON.stringify(activePage)),
      id: `np_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    };
    mutateActiveBook(
      (b) => {
        const nextPages = [...b.pages];
        nextPages.splice(activePageIndex + 1, 0, copy);
        return { ...b, pages: nextPages, activePageIndex: activePageIndex + 1 };
      },
      true
    );
    onNotify('Đã nhân bản trang hiện tại!');
  };

  const handleDeletePage = () => {
    if (!activeBook || activeBook.pages.length <= 1) {
      mutateActivePage((p) => ({ ...p, strokes: [], texts: [], images: [] }), true);
      onNotify('Đã xóa sạch nội dung trang!');
      return;
    }
    mutateActiveBook(
      (b) => {
        const nextPages = b.pages.filter((_, i) => i !== activePageIndex);
        return {
          ...b,
          pages: nextPages,
          activePageIndex: Math.min(activePageIndex, nextPages.length - 1),
        };
      },
      true
    );
  };

  // === EXPORT NOTEBOOK TO HIGH-RES A4 PDF & SAVE TO LIBRARY ===
  const handleExportNotebookPdf = async () => {
    if (!activeBook || exporting) return;
    setExporting(true);
    setExportPct(8);
    try {
      const exportW = 1654; // Crisp 200 DPI A4
      const exportH = 2339;
      const pageDataUrls: string[] = [];

      for (let i = 0; i < activeBook.pages.length; i++) {
        const pg = activeBook.pages[i];
        const c = document.createElement('canvas');
        c.width = exportW;
        c.height = exportH;
        const ctx = c.getContext('2d');
        if (!ctx) continue;

        // 1) Paper color + crisp vector lines/grids
        drawPaperTemplateOnCanvas(ctx, exportW, exportH, pg);

        // 2) Embedded scan / gallery images
        for (const im of pg.images) {
          try {
            const loaded = await loadImageFromUrl(im.dataUrl);
            ctx.drawImage(loaded, im.x * exportW, im.y * exportH, im.w * exportW, im.h * exportH);
          } catch {
            // Skip broken image cleanly
          }
        }

        // 3) Freehand strokes, highlighter & geometric shapes
        for (const st of pg.strokes) {
          drawStrokeOnCanvas(ctx, st, exportW, exportH);
        }

        // 4) Text & OCR boxes
        for (const txt of pg.texts) {
          drawWrappedTextOnCanvas(ctx, txt, exportW, exportH);
        }

        pageDataUrls.push(c.toDataURL('image/jpeg', 0.93));
        setExportPct(10 + Math.round(((i + 1) / activeBook.pages.length) * 65));
      }

      const cleanTitle = (activeBook.title.trim() || 'So-tay-PandaPDF').replace(/\.pdf$/i, '');
      const pdfBlob = await imagesToPdf(
        pageDataUrls,
        {
          pageSize: 'a4',
          orientation: 'portrait',
          margin: 'fill',
          quality: 0.92,
          dpi: 200,
          title: cleanTitle,
        },
        (p) => setExportPct(75 + Math.round(p * 0.25))
      );

      // Save to PandaPDF Library AND download immediately
      const now = Date.now();
      const ocrCombined = activeBook.pages
        .flatMap((p) => p.texts.map((t) => t.text))
        .join('\n')
        .trim();
      await onSaveDocument({
        id: `doc_note_${now}`,
        name: cleanTitle,
        category: 'Tài liệu',
        pageCount: activeBook.pages.length,
        sizeBytes: pdfBlob.size,
        createdAt: now,
        updatedAt: now,
        thumbnailDataUrl: pageDataUrls[0] || '',
        blob: pdfBlob,
        ocrText: ocrCombined || undefined,
      });
      downloadBlob(pdfBlob, `${cleanTitle}.pdf`);
      onNotify(`Đã xuất PDF "${cleanTitle}.pdf" và lưu vào Thư viện!`);
    } catch {
      onNotify('Không thể xuất PDF sổ ghi chú. Bạn hãy thử lại.');
    } finally {
      setExporting(false);
      setExportPct(0);
    }
  };

  const filteredBooks = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return notebooks;
    return notebooks.filter((b) => b.title.toLowerCase().includes(q));
  }, [notebooks, searchQuery]);

  if (!activeBook || !activePage) {
    return (
      <div className="bg-white border border-[#E2EAE0] rounded-3xl p-10 text-center text-sm text-[#56655C]">
        Đang mở sổ ghi chú...
      </div>
    );
  }

  const darkPaper = isDarkHex(activePage.paperColor);

  return (
    <div className="space-y-3">
      <input
        id={imageInputId}
        type="file"
        accept="image/*"
        className="sr-only"
        onChange={handleInsertImageFile}
      />

      <PandaProgressOverlay
        open={exporting}
        percent={exportPct}
        label="Đang xuất Sổ ghi chú sang PDF A4 sắc nét..."
      />

      {/* === TOP COLLANOTE STUDIO HEADER === */}
      <div className="bg-white border border-[#E2EAE0] rounded-2xl px-3 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shadow-2xs">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            onClick={() => setShelfOpen((v) => !v)}
            className={`min-h-[38px] px-3 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 shrink-0 transition-colors ${
              shelfOpen ? 'bg-[#1C2420] text-white' : 'bg-[#EEF3EC] text-[#1C2420] hover:bg-[#E2EAE0]'
            }`}
          >
            <BookMarked className="w-4 h-4 text-[#2F855A]" />
            <span>Sổ tay ({notebooks.length})</span>
          </button>

          <input
            type="text"
            value={activeBook.title}
            onChange={(e) => mutateActiveBook((b) => ({ ...b, title: e.target.value }))}
            aria-label="Tên sổ ghi chú"
            className="min-w-[120px] flex-1 max-w-xs min-h-[38px] px-2.5 rounded-xl bg-[#F7F9F5] border border-transparent hover:border-[#DCE5D9] focus:border-[#2F855A] focus:bg-white text-sm font-extrabold text-[#1C2420] focus:outline-none truncate"
          />
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            aria-label="Hoàn tác"
            className="w-9 h-9 rounded-xl bg-[#F7F9F5] border border-[#E2EAE0] flex items-center justify-center text-[#1C2420] disabled:opacity-35 hover:bg-[#EEF3EC]"
          >
            <Undo2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={handleRedo}
            disabled={redoStack.length === 0}
            aria-label="Làm lại"
            className="w-9 h-9 rounded-xl bg-[#F7F9F5] border border-[#E2EAE0] flex items-center justify-center text-[#1C2420] disabled:opacity-35 hover:bg-[#EEF3EC]"
          >
            <Redo2 className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setPaperPanelOpen((v) => !v)}
            className={`min-h-[38px] px-3 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors ${
              paperPanelOpen
                ? 'bg-[#2F855A] text-white'
                : 'bg-[#E6F4EC] text-[#246A47] hover:bg-[#D5ECDF]'
            }`}
          >
            <Palette className="w-4 h-4" />
            <span>Giấy &amp; Đường kẻ</span>
          </button>

          <button
            type="button"
            onClick={handleExportNotebookPdf}
            disabled={exporting}
            className="min-h-[38px] px-3.5 rounded-xl bg-[#2F855A] hover:bg-[#246A47] text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-xs"
          >
            <Download className="w-4 h-4" />
            <span>Xuất PDF</span>
          </button>
        </div>
      </div>

      {/* === SLIDE-DOWN NOTEBOOK SHELF === */}
      {shelfOpen && (
        <div className="bg-white border border-[#E2EAE0] rounded-2xl p-4 space-y-3 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-4 h-4 text-[#7E8D83] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Tìm sổ ghi chú..."
                className="w-full min-h-[38px] pl-9 pr-3 rounded-xl bg-[#F7F9F5] border border-[#DCE5D9] text-xs font-semibold focus:outline-none focus:border-[#2F855A]"
              />
            </div>
            <button
              type="button"
              onClick={handleCreateNotebook}
              className="min-h-[38px] px-3.5 rounded-xl bg-[#2F855A] text-white text-xs font-bold inline-flex items-center gap-1.5"
            >
              <Plus className="w-4 h-4" />
              <span>Tạo sổ mới</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 max-h-[34dvh] overflow-y-auto">
            {filteredBooks.map((nb) => {
              const isCur = nb.id === activeBook.id;
              return (
                <div
                  key={nb.id}
                  onClick={() => {
                    setActiveBookId(nb.id);
                    setUndoStack([]);
                    setRedoStack([]);
                    setShelfOpen(false);
                  }}
                  className={`cursor-pointer rounded-2xl border p-3 flex items-start justify-between gap-2 transition-all ${
                    isCur
                      ? 'border-[#2F855A] bg-[#F2FBF5] ring-2 ring-[#2F855A]/20'
                      : 'border-[#E2EAE0] bg-[#FAFBF9] hover:border-[#2F855A]/50'
                  }`}
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <span
                      className="w-9 h-11 rounded-lg shrink-0 flex items-center justify-center text-white shadow-xs"
                      style={{ backgroundColor: nb.coverColor }}
                    >
                      <NotebookPen className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="text-xs font-extrabold text-[#1C2420] truncate">{nb.title}</p>
                      <p className="text-[10px] text-[#56655C] mt-0.5">
                        {nb.pages.length} trang · {formatDateVi(nb.updatedAt)}
                      </p>
                    </div>
                  </div>
                  {notebooks.length > 1 && (
                    <button
                      type="button"
                      aria-label={`Xóa sổ ${nb.title}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleDeleteBook(nb.id);
                      }}
                      className="p-1.5 rounded-lg text-[#7E8D83] hover:text-red-600 hover:bg-red-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* === PAPER TEMPLATE & CUSTOM PAPER COLOR PANEL === */}
      {paperPanelOpen && (
        <div className="bg-white border border-[#E2EAE0] rounded-2xl p-4 space-y-4 shadow-sm">
          <div className="flex items-center justify-between">
            <h4 className="text-xs sm:text-sm font-extrabold text-[#1C2420]">
              Mẫu giấy có đường kẻ &amp; Màu giấy tùy chỉnh (kiểu CollaNote)
            </h4>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  mutateActiveBook(
                    (b) => ({
                      ...b,
                      pages: b.pages.map((p) => ({
                        ...p,
                        template: activePage.template,
                        paperColor: activePage.paperColor,
                        lineOpacity: activePage.lineOpacity,
                        lineSpacing: activePage.lineSpacing,
                      })),
                    }),
                    true
                  );
                  onNotify('Đã áp dụng mẫu giấy & màu giấy cho mọi trang trong sổ!');
                }}
                className="min-h-[32px] px-2.5 rounded-lg bg-[#EEF3EC] hover:bg-[#E2EAE0] text-[11px] font-bold text-[#1C2420]"
              >
                Áp dụng mọi trang
              </button>
              <button
                type="button"
                onClick={() => setPaperPanelOpen(false)}
                className="w-8 h-8 rounded-lg hover:bg-[#EEF3EC] flex items-center justify-center text-[#56655C]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* 9 Paper Templates */}
          <div>
            <span className="block text-[11px] font-bold text-[#56655C] mb-1.5">
              Chọn kiểu đường kẻ ({PAPER_TEMPLATES.length} mẫu)
            </span>
            <div className="grid grid-cols-3 sm:grid-cols-5 lg:grid-cols-9 gap-1.5">
              {PAPER_TEMPLATES.map((tpl) => {
                const active = activePage.template === tpl.id;
                return (
                  <button
                    key={tpl.id}
                    type="button"
                    title={tpl.desc}
                    onClick={() => mutateActivePage((p) => ({ ...p, template: tpl.id }), true)}
                    className={`min-h-[44px] px-2 py-1.5 rounded-xl text-[11px] font-bold leading-tight text-center transition-all border ${
                      active
                        ? 'bg-[#2F855A] text-white border-[#2F855A] shadow-xs'
                        : 'bg-[#F7F9F5] text-[#1C2420] border-[#DCE5D9] hover:border-[#2F855A]'
                    }`}
                  >
                    {tpl.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Paper Colors + Custom Color Picker + Sliders */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
            <div className="lg:col-span-7 space-y-1.5">
              <span className="block text-[11px] font-bold text-[#56655C]">
                Màu giấy (7 màu có sẵn + chọn màu bất kỳ)
              </span>
              <div className="flex items-center flex-wrap gap-2">
                {PAPER_COLORS.map((col) => {
                  const selected = activePage.paperColor.toLowerCase() === col.hex.toLowerCase();
                  return (
                    <button
                      key={col.hex}
                      type="button"
                      onClick={() => {
                        mutateActivePage((p) => ({ ...p, paperColor: col.hex }), true);
                        if (col.dark && penColor === '#1C2420') setPenColor('#FFFFFF');
                        if (!col.dark && penColor === '#FFFFFF') setPenColor('#1C2420');
                      }}
                      className={`min-h-[34px] pl-1.5 pr-2.5 rounded-full border inline-flex items-center gap-1.5 text-[11px] font-bold transition-all ${
                        selected
                          ? 'border-[#2F855A] ring-2 ring-[#2F855A]/25 bg-[#F2FBF5] text-[#1C2420]'
                          : 'border-[#DCE5D9] bg-white text-[#56655C] hover:border-[#2F855A]/50'
                      }`}
                    >
                      <span
                        className="w-5 h-5 rounded-full border border-black/15 flex items-center justify-center shrink-0"
                        style={{ backgroundColor: col.hex }}
                      >
                        {selected && (
                          <Check className={`w-3 h-3 ${col.dark ? 'text-white' : 'text-[#2F855A]'}`} />
                        )}
                      </span>
                      <span>{col.label}</span>
                    </button>
                  );
                })}

                <label className="min-h-[34px] px-2.5 rounded-full border border-dashed border-[#2F855A]/60 bg-[#FAFDF9] inline-flex items-center gap-1.5 text-[11px] font-bold text-[#246A47] cursor-pointer">
                  <input
                    type="color"
                    value={activePage.paperColor}
                    onChange={(e) => {
                      const hex = e.target.value;
                      mutateActivePage((p) => ({ ...p, paperColor: hex }));
                      if (isDarkHex(hex) && penColor === '#1C2420') setPenColor('#FFFFFF');
                    }}
                    className="w-5 h-5 rounded-full border-0 bg-transparent cursor-pointer"
                  />
                  <span>Màu tùy chỉnh</span>
                </label>
              </div>
            </div>

            <div className="lg:col-span-5 grid grid-cols-2 gap-3 text-[11px]">
              <label className="space-y-1">
                <span className="font-bold text-[#56655C]">
                  Độ đậm dòng kẻ: {Math.round((activePage.lineOpacity ?? 0.55) * 100)}%
                </span>
                <input
                  type="range"
                  min={0.15}
                  max={1}
                  step={0.05}
                  value={activePage.lineOpacity ?? 0.55}
                  onChange={(e) =>
                    mutateActivePage((p) => ({ ...p, lineOpacity: Number(e.target.value) }))
                  }
                  className="w-full accent-[#2F855A]"
                />
              </label>
              <label className="space-y-1">
                <span className="font-bold text-[#56655C]">
                  Cỡ dòng / ô ly: {Math.round((activePage.lineSpacing ?? 1) * 100)}%
                </span>
                <input
                  type="range"
                  min={0.75}
                  max={1.35}
                  step={0.05}
                  value={activePage.lineSpacing ?? 1}
                  onChange={(e) =>
                    mutateActivePage((p) => ({ ...p, lineSpacing: Number(e.target.value) }))
                  }
                  className="w-full accent-[#2F855A]"
                />
              </label>
            </div>
          </div>
        </div>
      )}

      {/* === COLLANOTE FLOATING TOOL DOCK (PENS, SHAPES, TEXT, IMAGE, COLORS) === */}
      <div className="bg-white border border-[#E2EAE0] rounded-2xl px-3 py-2 flex flex-wrap items-center justify-between gap-2 shadow-2xs">
        {/* Tool Buttons */}
        <div className="flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5">
          {(
            [
              { id: 'pen', label: 'Bút bi', icon: Pen },
              { id: 'fountain', label: 'Bút máy', icon: PenTool },
              { id: 'highlighter', label: 'Dạ quang', icon: Highlighter },
              { id: 'eraser', label: 'Tẩy nét', icon: Eraser },
              { id: 'text', label: 'Chữ', icon: Type },
              { id: 'line', label: 'Thẳng', icon: Minus },
              { id: 'arrow', label: 'Mũi tên', icon: ArrowRight },
              { id: 'rect', label: 'Khung', icon: Square },
              { id: 'circle', label: 'Tròn', icon: Circle },
              { id: 'select', label: 'Di chuyển', icon: MousePointer2 },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            const active = tool === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTool(t.id)}
                className={`min-h-[36px] px-2.5 rounded-xl text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap transition-colors ${
                  active
                    ? 'bg-[#1C2420] text-white shadow-xs'
                    : 'bg-[#F7F9F5] text-[#56655C] hover:bg-[#EEF3EC] hover:text-[#1C2420]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">{t.label}</span>
              </button>
            );
          })}

          <label
            htmlFor={imageInputId}
            className="cursor-pointer min-h-[36px] px-2.5 rounded-xl bg-[#E6F4EC] text-[#246A47] hover:bg-[#D5ECDF] text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap"
          >
            <ImagePlus className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Chèn ảnh</span>
          </label>
        </div>

        {/* Ink Colors & Stroke Width */}
        <div className="flex items-center gap-2 flex-wrap">
          <div className="flex items-center gap-1">
            {(tool === 'highlighter' ? HIGHLIGHTER_COLORS : PEN_COLORS).map((c) => {
              const curColor = tool === 'highlighter' ? highlighterColor : penColor;
              const isSelected = curColor.toLowerCase() === c.toLowerCase();
              return (
                <button
                  key={c}
                  type="button"
                  aria-label={`Màu ${c}`}
                  onClick={() => {
                    if (tool === 'highlighter') setHighlighterColor(c);
                    else setPenColor(c);
                    if (selectedTextId) {
                      mutateActivePage((p) => ({
                        ...p,
                        texts: p.texts.map((tx) => (tx.id === selectedTextId ? { ...tx, color: c } : tx)),
                      }));
                    }
                  }}
                  className={`w-6 h-6 rounded-full border transition-transform ${
                    isSelected ? 'scale-115 ring-2 ring-[#2F855A] border-white' : 'border-black/20'
                  }`}
                  style={{ backgroundColor: c }}
                />
              );
            })}
            <input
              type="color"
              aria-label="Chọn màu mực khác"
              value={tool === 'highlighter' ? highlighterColor : penColor}
              onChange={(e) => {
                if (tool === 'highlighter') setHighlighterColor(e.target.value);
                else setPenColor(e.target.value);
              }}
              className="w-6 h-6 rounded-full border-0 cursor-pointer"
            />
          </div>

          <div className="flex items-center gap-1.5 pl-1 border-l border-[#E2EAE0]">
            <span className="text-[10px] font-bold text-[#56655C] whitespace-nowrap">
              {tool === 'text' ? `Cỡ ${textSize}` : `Nét ${strokeWidth}`}
            </span>
            {tool === 'text' ? (
              <input
                type="range"
                min={16}
                max={54}
                value={textSize}
                onChange={(e) => setTextSize(Number(e.target.value))}
                className="w-16 accent-[#2F855A]"
              />
            ) : (
              <input
                type="range"
                min={1.5}
                max={14}
                step={0.5}
                value={strokeWidth}
                onChange={(e) => setStrokeWidth(Number(e.target.value))}
                className="w-16 accent-[#2F855A]"
              />
            )}
          </div>
        </div>
      </div>

      {/* === INTERACTIVE A4 PAPER CANVAS STAGE === */}
      <div className="bg-[#DCE4DA]/65 border border-[#D4DFD1] rounded-3xl p-2 sm:p-4 flex justify-center overflow-x-auto">
        <div
          ref={stageRef}
          className="relative w-full max-w-[760px] aspect-[1000/1414] rounded-xl overflow-hidden shadow-xl select-none"
          style={{ backgroundColor: activePage.paperColor }}
        >
          {/* Layer 1: Embedded Scan / Gallery Images (behind pen/highlighter ink so you can draw ON TOP of scans!) */}
          {activePage.images.map((im) => {
            const isSel = selectedImageId === im.id;
            return (
              <div
                key={im.id}
                onPointerDown={(e) => {
                  if (tool !== 'select') return;
                  setSelectedImageId(im.id);
                  setSelectedTextId(null);
                  startDragOverlay(e, 'image', im.id, im.x, im.y, im.w, im.h);
                }}
                style={{
                  left: `${im.x * 100}%`,
                  top: `${im.y * 100}%`,
                  width: `${im.w * 100}%`,
                  height: `${im.h * 100}%`,
                }}
                className={`absolute ${tool === 'select' ? 'z-20 cursor-move' : 'z-10 pointer-events-none'} ${
                  isSel ? 'ring-2 ring-[#2F855A] rounded-lg' : ''
                }`}
              >
                <img
                  src={im.dataUrl}
                  alt={im.label || 'Ảnh ghi chú'}
                  draggable={false}
                  className="w-full h-full object-contain rounded-md shadow-xs"
                />
                {isSel && tool === 'select' && (
                  <>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => {
                        mutateActivePage(
                          (p) => ({ ...p, images: p.images.filter((x) => x.id !== im.id) }),
                          true
                        );
                        setSelectedImageId(null);
                      }}
                      className="absolute -top-3 -right-3 w-7 h-7 rounded-full bg-red-600 text-white flex items-center justify-center shadow-md"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      aria-label="Kéo đổi kích thước ảnh"
                      onPointerDown={(e) =>
                        startDragOverlay(e, 'image-resize', im.id, im.x, im.y, im.w, im.h)
                      }
                      className="absolute -bottom-2.5 -right-2.5 w-6 h-6 rounded-full bg-[#2F855A] border-2 border-white shadow cursor-nwse-resize"
                    />
                  </>
                )}
              </div>
            );
          })}

          {/* Layer 2: High-DPI Paper Lines + Pen / Highlighter / Shape Ink Canvas */}
          <canvas
            ref={canvasRef}
            onPointerDown={handleStagePointerDown}
            onPointerMove={handleStagePointerMove}
            onPointerUp={handleStagePointerUp}
            onPointerCancel={handleStagePointerUp}
            className={`absolute inset-0 w-full h-full z-15 touch-none ${
              tool === 'select'
                ? 'cursor-default'
                : tool === 'text'
                ? 'cursor-text'
                : tool === 'eraser'
                ? 'cursor-cell'
                : 'cursor-crosshair'
            }`}
            style={{ mixBlendMode: activePage.images.length > 0 && !darkPaper ? 'multiply' : 'normal' }}
          />

          {/* Layer 3: Editable & Draggable Text / OCR Blocks */}
          {activePage.texts.map((item) => {
            const isSel = selectedTextId === item.id;
            return (
              <div
                key={item.id}
                onPointerDown={(e) => {
                  if (tool !== 'select' && tool !== 'text') return;
                  setSelectedTextId(item.id);
                  setSelectedImageId(null);
                  if ((e.target as HTMLElement).tagName !== 'TEXTAREA') {
                    startDragOverlay(e, 'text', item.id, item.x, item.y, item.w, 0.15);
                  }
                }}
                style={{
                  left: `${item.x * 100}%`,
                  top: `${item.y * 100}%`,
                  width: `${item.w * 100}%`,
                }}
                className={`absolute ${
                  tool === 'select' || tool === 'text' ? 'z-30' : 'z-20 pointer-events-none'
                } ${isSel ? 'ring-2 ring-[#2F855A] rounded-xl bg-black/5 backdrop-blur-[1px]' : ''}`}
              >
                {isSel && (tool === 'select' || tool === 'text') && (
                  <div
                    onPointerDown={(e) => startDragOverlay(e, 'text', item.id, item.x, item.y, item.w, 0.15)}
                    className="cursor-move flex items-center justify-between gap-1 px-2 py-1 rounded-t-xl bg-[#1C2420] text-white text-[10px] font-bold"
                  >
                    <div className="flex items-center gap-1">
                      <span>Kéo di chuyển</span>
                      <select
                        value={item.fontFamily || 'sans'}
                        onPointerDown={(e) => e.stopPropagation()}
                        onChange={(e) => {
                          const ff = e.target.value as NoteTextItem['fontFamily'];
                          setTextFont(ff || 'sans');
                          mutateActivePage((p) => ({
                            ...p,
                            texts: p.texts.map((t) => (t.id === item.id ? { ...t, fontFamily: ff } : t)),
                          }));
                        }}
                        className="bg-white/15 rounded px-1 py-0.5 text-[10px] text-white"
                      >
                        <option value="sans" className="text-black">Hiện đại</option>
                        <option value="serif" className="text-black">Có chân</option>
                        <option value="handwriting" className="text-black">Viết tay</option>
                        <option value="mono" className="text-black">Mono</option>
                      </select>
                      <button
                        type="button"
                        onPointerDown={(e) => e.stopPropagation()}
                        onClick={() =>
                          mutateActivePage((p) => ({
                            ...p,
                            texts: p.texts.map((t) => (t.id === item.id ? { ...t, bold: !t.bold } : t)),
                          }))
                        }
                        className={`px-1.5 py-0.5 rounded ${item.bold ? 'bg-[#2F855A]' : 'bg-white/15'}`}
                      >
                        B
                      </button>
                    </div>
                    <button
                      type="button"
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={() => {
                        mutateActivePage(
                          (p) => ({ ...p, texts: p.texts.filter((x) => x.id !== item.id) }),
                          true
                        );
                        setSelectedTextId(null);
                      }}
                      className="p-0.5 rounded hover:bg-red-500/80"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                <textarea
                  value={item.text}
                  onFocus={() => setSelectedTextId(item.id)}
                  onChange={(e) =>
                    mutateActivePage((p) => ({
                      ...p,
                      texts: p.texts.map((t) => (t.id === item.id ? { ...t, text: e.target.value } : t)),
                    }))
                  }
                  rows={Math.max(2, Math.min(18, item.text.split('\n').length + 1))}
                  style={{
                    color: item.color,
                    fontSize: `clamp(12px, ${(item.fontSize / LOGICAL_W) * 76}vw, ${Math.round(item.fontSize * 0.76)}px)`,
                    fontWeight: item.bold ? 700 : 500,
                    fontFamily:
                      item.fontFamily === 'serif'
                        ? '"Tinos", Georgia, serif'
                        : item.fontFamily === 'handwriting'
                        ? '"Patrick Hand", "Dancing Script", cursive'
                        : item.fontFamily === 'mono'
                        ? '"JetBrains Mono", monospace'
                        : '"Plus Jakarta Sans", "Be Vietnam Pro", sans-serif',
                  }}
                  className="w-full bg-transparent p-1.5 leading-snug resize focus:outline-none"
                />
              </div>
            );
          })}
        </div>
      </div>

      {/* === BOTTOM PAGE NAVIGATOR BAR === */}
      <div className="bg-white border border-[#E2EAE0] rounded-2xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 shadow-2xs">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={activePageIndex <= 0}
            onClick={() => mutateActiveBook((b) => ({ ...b, activePageIndex: Math.max(0, activePageIndex - 1) }))}
            className="w-9 h-9 rounded-xl bg-[#EEF3EC] flex items-center justify-center disabled:opacity-35 hover:bg-[#E2EAE0]"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="text-xs font-extrabold font-mono tabular-nums px-2 text-[#1C2420]">
            Trang {activePageIndex + 1} / {activeBook.pages.length}
          </span>
          <button
            type="button"
            disabled={activePageIndex >= activeBook.pages.length - 1}
            onClick={() =>
              mutateActiveBook((b) => ({
                ...b,
                activePageIndex: Math.min(b.pages.length - 1, activePageIndex + 1),
              }))
            }
            className="w-9 h-9 rounded-xl bg-[#EEF3EC] flex items-center justify-center disabled:opacity-35 hover:bg-[#E2EAE0]"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={handleAddPage}
            className="min-h-[36px] px-3 rounded-xl bg-[#E6F4EC] text-[#246A47] hover:bg-[#D5ECDF] text-xs font-extrabold inline-flex items-center gap-1.5"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
            <span>Thêm trang</span>
          </button>
          <button
            type="button"
            onClick={handleDuplicatePage}
            className="min-h-[36px] px-3 rounded-xl bg-[#EEF3EC] text-[#1C2420] hover:bg-[#E2EAE0] text-xs font-bold inline-flex items-center gap-1.5"
          >
            <Copy className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Nhân bản</span>
          </button>
          <button
            type="button"
            onClick={handleDeletePage}
            className="min-h-[36px] px-3 rounded-xl bg-red-50 text-red-700 hover:bg-red-100 text-xs font-bold inline-flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{activeBook.pages.length > 1 ? 'Xóa trang' : 'Xóa trắng'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};

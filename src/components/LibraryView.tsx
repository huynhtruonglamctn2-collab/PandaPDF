import React, { useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Camera,
  Download,
  Edit3,
  FilePlus2,
  FileText,
  Folder,
  Loader2,
  MoreHorizontal,
  QrCode,
  ScanText,
  Search,
  Share2,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { createWorker } from 'tesseract.js';
import { extractPdfEmbeddedText, getPdfPageCount, renderPdfPage } from '../lib/pdfEngine';
import {
  analyzeOcrTextForDocument,
  findOcrMatchSnippet,
  matchesVietnameseTokens,
} from '../lib/smartNaming';
import {
  downloadBlob,
  formatBytes,
  formatDateVi,
  shareOrDownloadBlob,
} from '../lib/storage';
import { useBackHandler } from '../lib/appBackNav';
import { DocCategory, SavedDocument, ToolId } from '../types';

interface LibraryViewProps {
  documents: SavedDocument[];
  onQuickScan: () => void;
  onImportDocument: (doc: SavedDocument) => Promise<void>;
  onDeleteDocument: (id: string) => Promise<void>;
  onRenameDocument: (id: string, newName: string) => Promise<void>;
  onUpdateDocumentMeta?: (
    id: string,
    patch: Partial<Pick<SavedDocument, 'name' | 'category' | 'ocrText'>>
  ) => Promise<void>;
  onOpenToolWithDoc: (tool: ToolId, doc: SavedDocument) => void;
  onOpenInReader?: (doc: SavedDocument) => void;
  onOpenP2P?: () => void;
  onSendViaP2P?: (doc: SavedDocument) => void;
  onNotify: (msg: string) => void;
}

const DOC_CATEGORIES: DocCategory[] = [
  'Tài liệu',
  'Hóa đơn',
  'Hợp đồng',
  'Kho vận',
  'CCCD / Thẻ',
  'Ghi chú',
  'Đã xử lý',
];

const CATEGORIES: ('Tất cả' | DocCategory)[] = ['Tất cả', ...DOC_CATEGORIES];

const QUICK_DOC_TOOLS: { id: Exclude<ToolId, 'scan' | 'reader'>; label: string }[] = [
  { id: 'table-to-excel', label: 'Bảng sang Excel' },
  { id: 'edit-pdf', label: 'Chỉnh sửa PDF' },
  { id: 'sign', label: 'Ký & Đóng dấu' },
  { id: 'redact', label: 'Che thông tin mật' },
  { id: 'protect', label: 'Khóa mật khẩu' },
  { id: 'compress', label: 'Nén < 1/2/5 MB' },
  { id: 'watermark', label: 'Đóng dấu chìm' },
  { id: 'rotate', label: 'Xoay PDF' },
  { id: 'delete-pages', label: 'Xóa trang' },
  { id: 'compare', label: 'So sánh PDF' },
  { id: 'ocr', label: 'PDF OCR' },
];

export const LibraryView: React.FC<LibraryViewProps> = ({
  documents,
  onQuickScan,
  onImportDocument,
  onDeleteDocument,
  onRenameDocument,
  onUpdateDocumentMeta,
  onOpenToolWithDoc,
  onOpenInReader,
  onOpenP2P,
  onSendViaP2P,
  onNotify,
}) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<'Tất cả' | DocCategory>('Tất cả');
  const [importing, setImporting] = useState(false);
  const [indexingDocId, setIndexingDocId] = useState<string | null>(null);

  // Built-in PDF viewer state
  const [viewerDoc, setViewerDoc] = useState<SavedDocument | null>(null);
  const [viewerPage, setViewerPage] = useState(1);
  const [viewerImage, setViewerImage] = useState<string | null>(null);
  const [viewerLoading, setViewerLoading] = useState(false);

  // Rename state
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  // Quick tool sheet & More action sheet
  const [toolSheetDoc, setToolSheetDoc] = useState<SavedDocument | null>(null);
  const [actionSheetDoc, setActionSheetDoc] = useState<SavedDocument | null>(null);

  useBackHandler(Boolean(actionSheetDoc), () => setActionSheetDoc(null), 58);
  useBackHandler(Boolean(toolSheetDoc), () => setToolSheetDoc(null), 55);
  useBackHandler(Boolean(viewerDoc), () => setViewerDoc(null), 45);

  const importInputRef = useRef<HTMLInputElement | null>(null);

  const filteredDocs = useMemo(() => {
    const q = query.trim();
    return documents.filter((d) => {
      const matchCat = category === 'Tất cả' || d.category === category;
      if (!matchCat) return false;
      if (!q) return true;
      const combined = `${d.name} ${d.category} ${d.ocrText || ''}`;
      return matchesVietnameseTokens(combined, q);
    });
  }, [documents, query, category]);

  const indexedCount = useMemo(
    () => documents.filter((d) => Boolean(d.ocrText && d.ocrText.trim().length > 0)).length,
    [documents]
  );

  const totalSize = useMemo(
    () => documents.reduce((acc, d) => acc + d.sizeBytes, 0),
    [documents]
  );

  const openViewer = async (doc: SavedDocument) => {
    setViewerDoc(doc);
    setViewerPage(1);
    setViewerLoading(true);
    try {
      const rendered = await renderPdfPage(doc.blob, 1, 1.5);
      setViewerImage(rendered.dataUrl);
    } catch {
      setViewerImage(doc.thumbnailDataUrl || null);
    } finally {
      setViewerLoading(false);
    }
  };

  const changeViewerPage = async (nextPage: number) => {
    if (!viewerDoc) return;
    const clamped = Math.min(Math.max(1, nextPage), viewerDoc.pageCount);
    setViewerPage(clamped);
    setViewerLoading(true);
    try {
      const rendered = await renderPdfPage(viewerDoc.blob, clamped, 1.5);
      setViewerImage(rendered.dataUrl);
    } finally {
      setViewerLoading(false);
    }
  };

  const handleIndexDocOcr = async (doc: SavedDocument) => {
    if (!onUpdateDocumentMeta || indexingDocId) return;
    setIndexingDocId(doc.id);
    setActionSheetDoc(null);
    onNotify(`Đang lập chỉ mục tìm kiếm cho "${doc.name}"...`);
    try {
      let text = await extractPdfEmbeddedText(doc.blob, 12);
      if (text.trim().length < 20) {
        // Scanned PDF without text layer -> run fast OCR on first up to 3 pages
        const maxOcrPages = Math.min(doc.pageCount, 3);
        const worker = await createWorker('vie+eng');
        const parts: string[] = [];
        try {
          for (let p = 1; p <= maxOcrPages; p++) {
            const rendered = await renderPdfPage(doc.blob, p, 1.8);
            const rec = await worker.recognize(rendered.dataUrl);
            if (rec.data.text?.trim()) parts.push(rec.data.text.trim());
          }
        } finally {
          await worker.terminate().catch(() => {});
        }
        text = parts.join('\n\n').trim();
      }
      if (!text) {
        onNotify('Không nhận diện được chữ rõ trong tệp này.');
        return;
      }
      const analysis = analyzeOcrTextForDocument(text);
      const nextCat =
        doc.category === 'Tài liệu' || doc.category === 'Đã xử lý'
          ? analysis.suggestedCategory
          : doc.category;
      await onUpdateDocumentMeta(doc.id, { ocrText: text, category: nextCat });
      onNotify(`Đã lập chỉ mục tìm kiếm xong (phân loại: "${nextCat}") — bạn có thể tìm từ khóa bên trong!`);
    } catch {
      onNotify('Lỗi khi lập chỉ mục OCR cho tài liệu.');
    } finally {
      setIndexingDocId(null);
    }
  };

  const handleImportPdfFiles = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (files.length === 0) return;

    setImporting(true);
    try {
      for (const file of files) {
        if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') continue;
        const pageCount = await getPdfPageCount(file);
        const [thumb, embeddedText] = await Promise.all([
          renderPdfPage(file, 1, 0.5).catch(() => ({ dataUrl: '' })),
          extractPdfEmbeddedText(file, 12).catch(() => ''),
        ]);
        const analysis = embeddedText ? analyzeOcrTextForDocument(embeddedText) : null;
        await onImportDocument({
          id: `imp_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          name: file.name,
          category: analysis ? analysis.suggestedCategory : 'Tài liệu',
          pageCount,
          sizeBytes: file.size,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          thumbnailDataUrl: thumb.dataUrl,
          blob: file,
          ocrText: embeddedText || undefined,
        });
      }
      onNotify(`Đã lưu ${files.length} tệp PDF vào Thư viện (tự lập chỉ mục tìm kiếm nội dung).`);
    } catch {
      onNotify('Không thể nhập tệp PDF này.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="space-y-5">
      <input
        ref={importInputRef}
        type="file"
        accept="application/pdf"
        multiple
        onChange={handleImportPdfFiles}
        className="hidden"
      />

      {/* Library Header Summary */}
      <div className="bg-white border border-[#E2EAE0] rounded-2xl p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div>
          <h2 className="text-lg font-extrabold text-[#1C2420]">Thư viện tài liệu offline</h2>
          <div className="text-xs text-[#56655C] font-mono tabular-nums">
            {documents.length} tệp · {formatBytes(totalSize)}
            {indexedCount > 0 ? ` · ${indexedCount} tệp tìm được nội dung` : ''}
          </div>
        </div>
        <div className="flex items-center flex-wrap gap-2">
          {onOpenP2P && (
            <button
              type="button"
              onClick={onOpenP2P}
              className="min-h-[44px] px-3.5 rounded-xl bg-[#E6F4EC] text-[#246A47] hover:bg-[#D5ECDF] text-xs font-extrabold inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <QrCode className="w-4 h-4 text-[#2F855A]" />
              <span>Chuyển QR</span>
            </button>
          )}
          <button
            type="button"
            disabled={importing}
            onClick={() => importInputRef.current?.click()}
            className="min-h-[44px] px-4 rounded-xl border border-[#DCE5D9] bg-[#F7F9F5] text-xs font-semibold text-[#1C2420] hover:bg-[#EEF3EC] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            {importing ? <Loader2 className="w-4 h-4 animate-spin" /> : <FilePlus2 className="w-4 h-4 text-[#2F855A]" />}
            <span>Nhập PDF</span>
          </button>
          <button
            type="button"
            onClick={onQuickScan}
            className="min-h-[44px] px-4 rounded-xl bg-[#2F855A] text-white text-xs font-bold hover:bg-[#246A47] inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <Camera className="w-4 h-4" />
            <span>Quét mới</span>
          </button>
        </div>
      </div>

      {/* Search & Category Filter */}
      {documents.length > 0 && (
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-[#56655C] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Tìm tên tệp hoặc từ khóa trong văn bản (có/không dấu)..."
              className="w-full min-h-[44px] pl-10 pr-4 rounded-xl bg-white border border-[#DCE5D9] text-sm text-[#1C2420] focus:outline-none focus:border-[#2F855A]"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#EEF3EC] rounded-xl overflow-x-auto no-scrollbar">
            {CATEGORIES.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategory(cat)}
                className={`px-3 py-2 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 min-h-[38px] transition-all ${
                  category === cat
                    ? 'bg-white text-[#1C2420] shadow-xs'
                    : 'text-[#56655C] hover:text-[#1C2420]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Empty Library State */}
      {documents.length === 0 ? (
        <div className="bg-white border border-[#E2EAE0] rounded-2xl p-6 text-center space-y-3">
          <h3 className="text-base font-extrabold text-[#1C2420]">Chưa có tài liệu nào</h3>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              onClick={onQuickScan}
              className="min-h-[44px] px-5 rounded-xl bg-[#2F855A] text-white text-sm font-bold hover:bg-[#246A47] inline-flex items-center gap-2"
            >
              <Camera className="w-4 h-4" />
              <span>Quét ngay</span>
            </button>
            <button
              type="button"
              onClick={() => importInputRef.current?.click()}
              className="min-h-[44px] px-5 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-sm font-semibold hover:bg-[#EEF3EC]"
            >
              Nhập PDF từ máy
            </button>
          </div>
        </div>
      ) : filteredDocs.length === 0 ? (
        <div className="bg-white border border-[#E2EAE0] rounded-3xl p-8 text-center text-sm text-[#56655C]">
          Không tìm thấy tài liệu nào khớp với bộ lọc hiện tại.
        </div>
      ) : (
        <div className="bg-white border border-[#E2EAE0] rounded-3xl divide-y divide-[#EEF3EC] overflow-hidden">
          {filteredDocs.map((doc) => {
            const snippet = query.trim() ? findOcrMatchSnippet(doc.ocrText, query) : null;
            const isIndexing = indexingDocId === doc.id;
            return (
            <div
              key={doc.id}
              className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 hover:bg-[#FCFDFB] transition-colors"
            >
              <div className="flex items-center gap-3.5 min-w-0 flex-1">
                <button
                  type="button"
                  onClick={() => (onOpenInReader ? onOpenInReader(doc) : openViewer(doc))}
                  className="w-14 aspect-[3/4] rounded-xl overflow-hidden border border-[#DCE5D9] bg-white p-0.5 flex items-center justify-center shrink-0"
                  aria-label={`Đọc ${doc.name}`}
                >
                  {doc.thumbnailDataUrl ? (
                    <img
                      src={doc.thumbnailDataUrl}
                      alt={doc.name}
                      className="w-full h-full object-contain"
                    />
                  ) : (
                    <FileText className="w-6 h-6 text-[#2F855A]" />
                  )}
                </button>

                <div className="min-w-0 flex-1 space-y-1">
                  {renamingId === doc.id ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        const finalName = renameDraft.trim().endsWith('.pdf')
                          ? renameDraft.trim()
                          : `${renameDraft.trim()}.pdf`;
                        await onRenameDocument(doc.id, finalName);
                        setRenamingId(null);
                      }}
                      className="flex items-center gap-2"
                    >
                      <input
                        type="text"
                        value={renameDraft}
                        onChange={(e) => setRenameDraft(e.target.value)}
                        autoFocus
                        className="flex-1 min-h-[38px] rounded-lg border border-[#2F855A] px-2.5 text-sm font-semibold text-[#1C2420]"
                      />
                      <button
                        type="submit"
                        className="min-h-[38px] px-3 rounded-lg bg-[#2F855A] text-white text-xs font-bold"
                      >
                        Lưu
                      </button>
                      <button
                        type="button"
                        onClick={() => setRenamingId(null)}
                        className="min-h-[38px] px-2.5 rounded-lg bg-[#EEF3EC] text-xs font-semibold"
                      >
                        Hủy
                      </button>
                    </form>
                  ) : (
                    <button
                      type="button"
                      onClick={() => (onOpenInReader ? onOpenInReader(doc) : openViewer(doc))}
                      className="text-left text-sm sm:text-base font-extrabold text-[#1C2420] hover:text-[#2F855A] truncate block max-w-full"
                    >
                      {doc.name}
                    </button>
                  )}

                  {/* Clean metadata + OCR indexed badge */}
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#56655C] tabular-nums">
                    <span className="font-semibold text-[#246A47]">{doc.category}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{doc.pageCount} trang</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{formatBytes(doc.sizeBytes)}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatDateVi(doc.updatedAt)}</span>
                    {doc.ocrText && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-0.5 text-[11px] font-bold text-[#2F855A]">
                          <Sparkles className="w-3 h-3" />
                          Tìm được chữ
                        </span>
                      </>
                    )}
                    {isIndexing && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold text-[#D97706]">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        Đang lập chỉ mục...
                      </span>
                    )}
                  </div>

                  {snippet && (
                    <div className="text-[11px] text-[#246A47] bg-[#F2FBF6] border border-[#CFE7D8] rounded-lg px-2.5 py-1 line-clamp-2">
                      <strong>Khớp nội dung:</strong> {snippet}
                    </div>
                  )}
                </div>
              </div>

              {/* Row Actions: Clean primary buttons + More sheet */}
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => (onOpenInReader ? onOpenInReader(doc) : openViewer(doc))}
                  aria-label="Đọc tệp"
                  className="min-h-[42px] px-3.5 rounded-xl bg-[#E6F4EC] text-[#246A47] text-xs font-bold hover:bg-[#D5ECDF] inline-flex items-center justify-center gap-1.5 whitespace-nowrap flex-1 sm:flex-initial"
                >
                  <BookOpen className="w-4 h-4 text-[#2F855A]" />
                  <span>Đọc</span>
                </button>
                <button
                  type="button"
                  onClick={() => setToolSheetDoc(doc)}
                  aria-label="Xử lý bằng công cụ PandaPDF"
                  className="min-h-[42px] px-3.5 rounded-xl border border-[#DCE5D9] text-[#1C2420] text-xs font-semibold hover:bg-[#EEF3EC] inline-flex items-center justify-center gap-1.5 whitespace-nowrap flex-1 sm:flex-initial"
                >
                  <Wrench className="w-4 h-4 text-[#2F855A]" />
                  <span>Công cụ</span>
                </button>
                {onSendViaP2P && (
                  <button
                    type="button"
                    onClick={() => onSendViaP2P(doc)}
                    aria-label="Gửi sang máy khác qua mã QR"
                    title="Gửi sang điện thoại / máy tính qua mã QR"
                    className="min-h-[42px] px-3 rounded-xl border border-[#DCE5D9] bg-[#FAFBF9] text-[#246A47] hover:bg-[#E6F4EC] text-xs font-bold inline-flex items-center justify-center gap-1 whitespace-nowrap shrink-0"
                  >
                    <QrCode className="w-4 h-4 text-[#2F855A]" />
                    <span className="hidden md:inline">Gửi QR</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => downloadBlob(doc.blob, doc.name)}
                  aria-label="Tải xuống"
                  className="hidden sm:flex min-h-[42px] min-w-[42px] rounded-xl border border-[#DCE5D9] text-[#1C2420] hover:bg-[#EEF3EC] items-center justify-center"
                >
                  <Download className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setActionSheetDoc(doc)}
                  aria-label="Thêm tùy chọn tài liệu"
                  className="min-h-[42px] min-w-[42px] rounded-xl border border-[#DCE5D9] bg-[#FAFBF9] text-[#56655C] hover:bg-[#EEF3EC] hover:text-[#1C2420] flex items-center justify-center shrink-0"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </button>
              </div>
            </div>
          );
          })}
        </div>
      )}

      {/* Built-in PDF Viewer Modal */}
      {viewerDoc && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-3 sm:p-6"
          onClick={() => setViewerDoc(null)}
        >
          <div
            className="w-full max-w-3xl max-h-[92vh] rounded-3xl bg-white flex flex-col overflow-hidden animate-sheet-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-3.5 border-b border-[#E2EAE0] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-base font-extrabold text-[#1C2420] truncate">{viewerDoc.name}</h3>
                <div className="text-xs text-[#56655C] font-mono tabular-nums">
                  Trang {viewerPage} / {viewerDoc.pageCount} · {formatBytes(viewerDoc.sizeBytes)}
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => downloadBlob(viewerDoc.blob, viewerDoc.name)}
                  className="min-h-[40px] px-3.5 rounded-xl bg-[#2F855A] text-white text-xs font-bold inline-flex items-center gap-1.5"
                >
                  <Download className="w-4 h-4" />
                  <span className="hidden sm:inline">Tải PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewerDoc(null)}
                  aria-label="Đóng trình xem"
                  className="min-h-[40px] min-w-[40px] rounded-xl bg-[#EEF3EC] flex items-center justify-center"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-auto bg-[#EEF3EC] p-4 flex items-center justify-center min-h-[360px]">
              {viewerLoading ? (
                <Loader2 className="w-7 h-7 animate-spin text-[#2F855A]" />
              ) : viewerImage ? (
                <img
                  src={viewerImage}
                  alt={`Trang ${viewerPage}`}
                  className="max-h-[68vh] w-auto object-contain rounded-xl shadow-sm bg-white"
                />
              ) : (
                <span className="text-sm text-[#56655C]">Không hiển thị được trang này.</span>
              )}
            </div>

            {viewerDoc.pageCount > 1 && (
              <div className="px-5 py-3 border-t border-[#E2EAE0] flex items-center justify-between bg-white">
                <button
                  type="button"
                  disabled={viewerPage <= 1}
                  onClick={() => changeViewerPage(viewerPage - 1)}
                  className="min-h-[42px] px-4 rounded-xl bg-[#EEF3EC] text-xs font-semibold disabled:opacity-40"
                >
                  Trang trước
                </button>
                <span className="text-xs font-mono tabular-nums text-[#56655C]">
                  {viewerPage} / {viewerDoc.pageCount}
                </span>
                <button
                  type="button"
                  disabled={viewerPage >= viewerDoc.pageCount}
                  onClick={() => changeViewerPage(viewerPage + 1)}
                  className="min-h-[42px] px-4 rounded-xl bg-[#EEF3EC] text-xs font-semibold disabled:opacity-40"
                >
                  Trang sau
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Quick Send Document to PDF24 Tool Sheet */}
      {toolSheetDoc && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-0 sm:p-4"
          onClick={() => setToolSheetDoc(null)}
        >
          <div
            className="w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl bg-white p-6 space-y-4 animate-sheet-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-[#DCE5D9] rounded-full mx-auto sm:hidden" />
            <div>
              <h3 className="text-base font-extrabold text-[#1C2420]">Mở bằng công cụ PandaPDF</h3>
              <p className="text-xs text-[#56655C] truncate mt-0.5">{toolSheetDoc.name}</p>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {QUICK_DOC_TOOLS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    const target = toolSheetDoc;
                    setToolSheetDoc(null);
                    onOpenToolWithDoc(t.id, target);
                  }}
                  className="min-h-[46px] px-3.5 rounded-xl bg-[#F7F9F5] border border-[#DCE5D9] text-xs font-bold text-[#1C2420] hover:border-[#2F855A] hover:bg-[#E6F4EC] transition-colors"
                >
                  {t.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setToolSheetDoc(null)}
              className="w-full min-h-[44px] rounded-xl bg-[#EEF3EC] text-xs font-semibold text-[#56655C]"
            >
              Đóng
            </button>
          </div>
        </div>
      )}

      {/* Document More Actions Bottom Sheet */}
      {actionSheetDoc && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-sm p-0 sm:p-4"
          onClick={() => setActionSheetDoc(null)}
        >
          <div
            className="w-full sm:max-w-sm rounded-t-3xl sm:rounded-3xl bg-white p-5 space-y-3 animate-sheet-up"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1.5 bg-[#DCE5D9] rounded-full mx-auto sm:hidden" />
            <div className="px-1">
              <h3 className="text-sm font-extrabold text-[#1C2420] truncate">
                {actionSheetDoc.name}
              </h3>
              <p className="text-[11px] text-[#56655C] font-mono tabular-nums mt-0.5">
                {actionSheetDoc.pageCount} trang · {formatBytes(actionSheetDoc.sizeBytes)}
              </p>
            </div>

            <div className="space-y-1.5">
              <button
                type="button"
                onClick={() => {
                  const target = actionSheetDoc;
                  setActionSheetDoc(null);
                  downloadBlob(target.blob, target.name);
                }}
                className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#F7F9F5] border border-[#E2EAE0] text-sm font-semibold text-[#1C2420] hover:bg-[#EEF3EC] flex items-center gap-3"
              >
                <Download className="w-4 h-4 text-[#2F855A] shrink-0" />
                <span>Tải xuống PDF</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const target = actionSheetDoc;
                  setActionSheetDoc(null);
                  shareOrDownloadBlob(target.blob, target.name);
                }}
                className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#F7F9F5] border border-[#E2EAE0] text-sm font-semibold text-[#1C2420] hover:bg-[#EEF3EC] flex items-center gap-3"
              >
                <Share2 className="w-4 h-4 text-[#2F855A] shrink-0" />
                <span>Chia sẻ tệp</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const target = actionSheetDoc;
                  setActionSheetDoc(null);
                  setRenamingId(target.id);
                  setRenameDraft(target.name.replace(/\.pdf$/i, ''));
                }}
                className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#F7F9F5] border border-[#E2EAE0] text-sm font-semibold text-[#1C2420] hover:bg-[#EEF3EC] flex items-center gap-3"
              >
                <Edit3 className="w-4 h-4 text-[#56655C] shrink-0" />
                <span>Đổi tên tài liệu</span>
              </button>

              {onUpdateDocumentMeta && (
                <>
                  <div className="rounded-xl bg-[#F7F9F5] border border-[#E2EAE0] p-3 space-y-2">
                    <div className="text-xs font-bold text-[#56655C] flex items-center gap-1.5">
                      <Folder className="w-3.5 h-3.5 text-[#2F855A]" />
                      <span>Phân loại thư mục</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {DOC_CATEGORIES.map((cat) => (
                        <button
                          key={cat}
                          type="button"
                          onClick={async () => {
                            await onUpdateDocumentMeta(actionSheetDoc.id, { category: cat });
                            setActionSheetDoc((prev) => (prev ? { ...prev, category: cat } : null));
                            onNotify(`Đã chuyển vào thư mục "${cat}".`);
                          }}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                            actionSheetDoc.category === cat
                              ? 'border-[#2F855A] bg-[#2F855A] text-white'
                              : 'border-[#DCE5D9] bg-white text-[#1C2420] hover:bg-[#E6F4EC]'
                          }`}
                        >
                          {cat}
                        </button>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleIndexDocOcr(actionSheetDoc)}
                    className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#E6F4EC] border border-[#CFE7D8] text-sm font-bold text-[#246A47] hover:bg-[#D5ECDF] flex items-center gap-3"
                  >
                    <ScanText className="w-4 h-4 text-[#2F855A] shrink-0" />
                    <span>
                      {actionSheetDoc.ocrText
                        ? 'Quét lại OCR tìm kiếm nội dung'
                        : 'Quét OCR lập chỉ mục tìm kiếm'}
                    </span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  const targetId = actionSheetDoc.id;
                  setActionSheetDoc(null);
                  onDeleteDocument(targetId);
                }}
                className="w-full min-h-[46px] px-3.5 rounded-xl bg-[#FEF6F4] border border-[#F3D2CA] text-sm font-bold text-[#8C3B2B] hover:bg-[#FDECE8] flex items-center gap-3"
              >
                <Trash2 className="w-4 h-4 shrink-0" />
                <span>Xóa tài liệu</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setActionSheetDoc(null)}
              className="w-full min-h-[44px] rounded-xl bg-[#EEF3EC] text-xs font-semibold text-[#56655C]"
            >
              Đóng
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

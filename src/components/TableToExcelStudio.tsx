import React, { useEffect, useId, useState } from 'react';
import {
  Camera,
  Check,
  Columns,
  Copy,
  Download,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  ImagePlus,
  Loader2,
  Plus,
  RefreshCw,
  Rows,
  Sparkles,
  Table2,
  Trash2,
} from 'lucide-react';
import { imageFileToNormalizedDataUrl, isImageFile } from '../lib/imageProcessing';
import { getPdfPageCount } from '../lib/pdfEngine';
import { downloadBlob } from '../lib/storage';
import {
  ExtractedTableResult,
  buildCsvBlob,
  buildTsvText,
  buildXlsxBlob,
  extractTableFromSource,
} from '../lib/tableToExcel';
import { SavedDocument } from '../types';

interface TableToExcelStudioProps {
  initialDoc?: SavedDocument | null;
  initialImageDataUrl?: string | null;
  pickedDocEvent?: { doc: SavedDocument; seq: number } | null;
  onOpenLibPicker?: () => void;
  onHasFileChange?: (has: boolean) => void;
  resetSeq?: number;
  onNotify: (msg: string) => void;
}

export const TableToExcelStudio: React.FC<TableToExcelStudioProps> = ({
  initialDoc,
  initialImageDataUrl,
  pickedDocEvent,
  onOpenLibPicker,
  onHasFileChange,
  resetSeq,
  onNotify,
}) => {
  const [sourceKind, setSourceKind] = useState<'none' | 'image' | 'pdf'>('none');
  const [sourceName, setSourceName] = useState<string>('BangDuLieu');
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [pdfBlob, setPdfBlob] = useState<Blob | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState<number>(1);
  const [pdfPageNum, setPdfPageNum] = useState<number>(1);

  const [extracting, setExtracting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState('');

  const [result, setResult] = useState<ExtractedTableResult | null>(null);
  const [rows, setRows] = useState<string[][]>([]);
  const [hasHeaderRow, setHasHeaderRow] = useState(true);
  const [copiedTsv, setCopiedTsv] = useState(false);
  const [showImagePreview, setShowImagePreview] = useState(true);

  const cameraInputId = useId();
  const fileInputId = useId();

  useEffect(() => {
    onHasFileChange?.(sourceKind !== 'none' || rows.length > 0);
  }, [sourceKind, rows.length, onHasFileChange]);

  const runExtraction = async (
    src: { kind: 'image'; dataUrl: string } | { kind: 'pdf'; blob: Blob; pageNumber: number }
  ) => {
    setExtracting(true);
    setProgress(5);
    setStatusText('Đang khởi tạo bộ quét bảng...');
    try {
      const res = await extractTableFromSource(src, {
        language: 'vie+eng',
        onProgress: (pct, txt) => {
          setProgress(pct);
          setStatusText(txt);
        },
      });
      setResult(res);
      setRows(res.rows.length > 0 ? res.rows.map((r) => [...r]) : [['Cột 1', 'Cột 2', 'Cột 3'], ['', '', '']]);
      if (res.rows.length > 0) {
        onNotify(
          `Đã nhận diện bảng ${res.rowCount} hàng × ${res.colCount} cột${res.detectedGridLines ? ' (bám đường kẻ bảng)' : ''}!`
        );
      } else {
        onNotify('Không đọc được chữ rõ trong ảnh. Bạn có thể tự nhập hoặc thử ảnh nét hơn.');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Lỗi khi nhận diện bảng biểu.');
    } finally {
      setExtracting(false);
    }
  };

  useEffect(() => {
    if (initialImageDataUrl) {
      setSourceKind('image');
      setSourceName('BangScan');
      setImageUrl(initialImageDataUrl);
      setPdfBlob(null);
      runExtraction({ kind: 'image', dataUrl: initialImageDataUrl });
    } else if (initialDoc?.blob) {
      loadPdfSource(initialDoc.blob, initialDoc.name);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (pickedDocEvent?.doc) {
      loadPdfSource(pickedDocEvent.doc.blob, pickedDocEvent.doc.name);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedDocEvent]);

  useEffect(() => {
    if (resetSeq && resetSeq > 0) {
      setSourceKind('none');
      setImageUrl(null);
      setPdfBlob(null);
      setResult(null);
      setRows([]);
    }
  }, [resetSeq]);

  const loadPdfSource = async (blob: Blob, name: string) => {
    try {
      const count = await getPdfPageCount(blob);
      setSourceKind('pdf');
      setSourceName(name.replace(/\.pdf$/i, '') || 'BangPDF');
      setPdfBlob(blob);
      setPdfPageCount(count);
      setPdfPageNum(1);
      setImageUrl(null);
      await runExtraction({ kind: 'pdf', blob, pageNumber: 1 });
    } catch {
      onNotify('Không đọc được tệp PDF này.');
    }
  };

  const handleFileInput = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
      await loadPdfSource(file, file.name);
      return;
    }
    if (isImageFile(file)) {
      try {
        const dataUrl = await imageFileToNormalizedDataUrl(file, 2600);
        setSourceKind('image');
        setSourceName(file.name.replace(/\.[^.]+$/, '') || 'BangAnh');
        setImageUrl(dataUrl);
        setPdfBlob(null);
        await runExtraction({ kind: 'image', dataUrl });
      } catch {
        onNotify('Không đọc được ảnh bảng biểu này.');
      }
      return;
    }
    onNotify('Vui lòng chọn ảnh (JPG, PNG) hoặc tệp PDF chứa bảng biểu.');
  };

  const colCount = rows.length > 0 ? Math.max(1, ...rows.map((r) => r.length)) : 0;

  const updateCell = (rIdx: number, cIdx: number, val: string) => {
    setRows((prev) =>
      prev.map((row, ri) => {
        if (ri !== rIdx) return row;
        const copy = [...row];
        while (copy.length <= cIdx) copy.push('');
        copy[cIdx] = val;
        return copy;
      })
    );
  };

  const addRow = () => {
    setRows((prev) => [...prev, Array.from({ length: Math.max(1, colCount) }, () => '')]);
  };

  const deleteRow = (rIdx: number) => {
    setRows((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== rIdx)));
  };

  const addCol = () => {
    setRows((prev) => prev.map((r, ri) => [...r, ri === 0 && hasHeaderRow ? `Cột ${r.length + 1}` : '']));
  };

  const deleteLastCol = () => {
    if (colCount <= 1) return;
    setRows((prev) => prev.map((r) => r.slice(0, colCount - 1)));
  };

  const handleExportXlsx = async () => {
    if (rows.length === 0) return;
    try {
      const blob = await buildXlsxBlob(rows, {
        sheetName: sourceName,
        hasHeaderRow,
      });
      downloadBlob(blob, `${sourceName || 'BangDuLieu'}.xlsx`);
      onNotify(`Đã xuất tệp Excel (${sourceName}.xlsx) — mở trực tiếp bằng Excel / WPS / Sheets!`);
    } catch {
      onNotify('Không thể tạo tệp Excel.');
    }
  };

  const handleExportCsv = () => {
    if (rows.length === 0) return;
    const blob = buildCsvBlob(rows);
    downloadBlob(blob, `${sourceName || 'BangDuLieu'}.csv`);
    onNotify(`Đã tải tệp CSV chuẩn UTF-8 tiếng Việt (${sourceName}.csv).`);
  };

  const handleCopySheets = async () => {
    if (rows.length === 0) return;
    const tsv = buildTsvText(rows);
    try {
      await navigator.clipboard.writeText(tsv);
      setCopiedTsv(true);
      onNotify('Đã sao chép bảng! Mở Google Sheets hoặc Excel rồi bấm Dán (Ctrl+V) là vào đúng từng ô.');
      window.setTimeout(() => setCopiedTsv(false), 2600);
    } catch {
      onNotify('Trình duyệt không cho copy tự động — hãy tải tệp Excel (.xlsx) hoặc CSV nhé.');
    }
  };

  return (
    <div className="space-y-4">
      <input
        id={cameraInputId}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleFileInput}
        className="sr-only"
      />
      <input
        id={fileInputId}
        type="file"
        accept="image/*,application/pdf"
        onChange={handleFileInput}
        className="sr-only"
      />

      {/* Empty upload card */}
      {sourceKind === 'none' && !extracting && (
        <div className="bg-white border-2 border-dashed border-[#C7D5C4] rounded-3xl p-6 sm:p-10 text-center space-y-5">
          <div className="w-16 h-16 rounded-2xl bg-[#E6F4EC] text-[#2F855A] flex items-center justify-center mx-auto">
            <FileSpreadsheet className="w-8 h-8" />
          </div>
          <div className="space-y-1.5 max-w-lg mx-auto">
            <h3 className="text-lg font-extrabold text-[#1C2420]">
              Quét bảng biểu → Xuất thẳng Excel (.xlsx / .csv)
            </h3>
            <p className="text-xs sm:text-sm text-[#56655C]">
              Tự động nhận diện hàng/cột trên phiếu xuất kho, bảng kê vật tư, hóa đơn, báo giá — OCR tiếng Việt từng ô, cho phép sửa trực tiếp rồi tải Excel hoặc copy dán thẳng vào Google Sheets.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <label
              htmlFor={cameraInputId}
              className="cursor-pointer min-h-[46px] px-5 rounded-2xl bg-[#2F855A] text-white text-sm font-bold hover:bg-[#246A47] inline-flex items-center gap-2"
            >
              <Camera className="w-4 h-4" />
              <span>Chụp bảng ngay</span>
            </label>
            <label
              htmlFor={fileInputId}
              className="cursor-pointer min-h-[46px] px-5 rounded-2xl bg-[#1C2420] text-white text-sm font-bold hover:bg-[#2E3A34] inline-flex items-center gap-2"
            >
              <ImagePlus className="w-4 h-4" />
              <span>Chọn Ảnh / PDF</span>
            </label>
            {onOpenLibPicker && (
              <button
                type="button"
                onClick={onOpenLibPicker}
                className="min-h-[46px] px-4 rounded-2xl border border-[#DCE5D9] bg-[#F7F9F5] text-sm font-semibold text-[#1C2420] hover:bg-[#EEF3EC] inline-flex items-center gap-2"
              >
                <FolderOpen className="w-4 h-4 text-[#2F855A]" />
                <span>Từ Thư viện</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Extraction progress banner */}
      {extracting && (
        <div className="bg-white border border-[#E2EAE0] rounded-3xl p-6 text-center space-y-3">
          <Loader2 className="w-8 h-8 text-[#2F855A] animate-spin mx-auto" />
          <div className="text-sm font-extrabold text-[#1C2420]">{statusText || 'Đang nhận diện bảng...'}</div>
          <div className="w-full max-w-md mx-auto h-2.5 rounded-full bg-[#EEF3EC] overflow-hidden">
            <div
              className="h-full bg-[#2F855A] transition-all duration-300"
              style={{ width: `${Math.max(8, progress)}%` }}
            />
          </div>
          <div className="text-xs text-[#56655C] font-mono tabular-nums">{progress}%</div>
        </div>
      )}

      {/* Active Result Workbench */}
      {!extracting && sourceKind !== 'none' && (
        <div className="space-y-4">
          {/* Top toolbar */}
          <div className="bg-white border border-[#E2EAE0] rounded-2xl p-3.5 flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#E6F4EC] text-[#246A47] text-xs font-extrabold">
                <Table2 className="w-4 h-4" />
                <span>
                  {rows.length} hàng × {colCount} cột
                </span>
              </div>
              {result?.detectedGridLines && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-[#F2FBF6] border border-[#CBE7D5] text-[11px] font-bold text-[#246A47]">
                  <Sparkles className="w-3.5 h-3.5" />
                  Khớp đường kẻ bảng
                </span>
              )}
              {sourceKind === 'pdf' && pdfBlob && pdfPageCount > 1 && (
                <div className="inline-flex items-center gap-1.5 bg-[#F7F9F5] border border-[#DCE5D9] rounded-xl px-2.5 py-1 text-xs">
                  <span className="text-[#56655C] font-semibold">Trang:</span>
                  <select
                    value={pdfPageNum}
                    onChange={(e) => {
                      const nextP = Number(e.target.value);
                      setPdfPageNum(nextP);
                      runExtraction({ kind: 'pdf', blob: pdfBlob, pageNumber: nextP });
                    }}
                    className="bg-transparent font-bold text-[#1C2420] focus:outline-none"
                  >
                    {Array.from({ length: pdfPageCount }, (_, i) => i + 1).map((p) => (
                      <option key={p} value={p}>
                        {p} / {pdfPageCount}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label
                htmlFor={cameraInputId}
                className="cursor-pointer min-h-[38px] px-3 rounded-xl border border-[#DCE5D9] bg-[#F7F9F5] text-xs font-bold text-[#1C2420] hover:bg-[#EEF3EC] inline-flex items-center gap-1.5"
              >
                <Camera className="w-3.5 h-3.5 text-[#2F855A]" />
                <span>Chụp lại</span>
              </label>
              <label
                htmlFor={fileInputId}
                className="cursor-pointer min-h-[38px] px-3 rounded-xl border border-[#DCE5D9] bg-[#F7F9F5] text-xs font-bold text-[#1C2420] hover:bg-[#EEF3EC] inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#2F855A]" />
                <span>Đổi tệp</span>
              </label>
              <button
                type="button"
                onClick={() => setShowImagePreview((v) => !v)}
                className="min-h-[38px] px-3 rounded-xl border border-[#DCE5D9] bg-white text-xs font-semibold text-[#56655C] hover:text-[#1C2420]"
              >
                {showImagePreview ? 'Ẩn ảnh gốc' : 'Hiện ảnh gốc'}
              </button>
            </div>
          </div>

          {/* Export action bar */}
          <div className="bg-[#F4FAF6] border border-[#CFE7D8] rounded-2xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 flex-1 min-w-[180px]">
              <FileText className="w-4 h-4 text-[#2F855A] shrink-0" />
              <input
                type="text"
                value={sourceName}
                onChange={(e) => setSourceName(e.target.value)}
                placeholder="Tên tệp Excel..."
                className="flex-1 min-h-[38px] px-3 rounded-xl bg-white border border-[#D4E2D7] text-xs sm:text-sm font-bold text-[#1C2420] focus:outline-none focus:border-[#2F855A]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleExportXlsx}
                className="min-h-[42px] px-4 rounded-xl bg-[#2F855A] text-white text-xs sm:text-sm font-extrabold hover:bg-[#246A47] inline-flex items-center gap-1.5"
              >
                <Download className="w-4 h-4" />
                <span>Tải Excel (.xlsx)</span>
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="min-h-[42px] px-3.5 rounded-xl bg-[#1C2420] text-white text-xs sm:text-sm font-bold hover:bg-[#2F3B35] inline-flex items-center gap-1.5"
              >
                <FileSpreadsheet className="w-4 h-4" />
                <span>Tải CSV</span>
              </button>
              <button
                type="button"
                onClick={handleCopySheets}
                className="min-h-[42px] px-3.5 rounded-xl border border-[#2F855A]/40 bg-white text-[#246A47] text-xs sm:text-sm font-bold hover:bg-[#E6F4EC] inline-flex items-center gap-1.5"
              >
                {copiedTsv ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                <span>{copiedTsv ? 'Đã sao chép!' : 'Copy dán Google Sheets'}</span>
              </button>
            </div>
          </div>

          {/* Side-by-side Source Image + Editable Spreadsheet Grid */}
          <div className={`grid grid-cols-1 ${showImagePreview ? 'lg:grid-cols-12' : ''} gap-4 items-start`}>
            {showImagePreview && (result?.previewImageUrl || imageUrl) && (
              <div className="lg:col-span-4 bg-white border border-[#E2EAE0] rounded-2xl p-3 space-y-2">
                <div className="text-xs font-extrabold text-[#56655C] uppercase tracking-wide">
                  Ảnh bảng gốc để đối chiếu
                </div>
                <div className="rounded-xl overflow-hidden border border-[#E2EAE0] bg-[#FAFBF9] max-h-[520px] overflow-y-auto">
                  <img
                    src={result?.previewImageUrl || imageUrl || ''}
                    alt="Ảnh bảng gốc"
                    className="w-full h-auto block"
                  />
                </div>
              </div>
            )}

            <div
              className={`${showImagePreview ? 'lg:col-span-8' : ''} bg-white border border-[#E2EAE0] rounded-2xl p-3.5 space-y-3`}
            >
              {/* Grid editing controls */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-[#1C2420] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={hasHeaderRow}
                    onChange={(e) => setHasHeaderRow(e.target.checked)}
                    className="w-4 h-4 accent-[#2F855A]"
                  />
                  <span>Hàng đầu là tiêu đề in đậm (Excel Header)</span>
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={addRow}
                    className="px-2.5 py-1.5 rounded-lg bg-[#EEF3EC] hover:bg-[#E1EAE0] text-xs font-bold text-[#1C2420] inline-flex items-center gap-1"
                  >
                    <Rows className="w-3.5 h-3.5 text-[#2F855A]" />
                    <Plus className="w-3 h-3" />
                    <span>Hàng</span>
                  </button>
                  <button
                    type="button"
                    onClick={addCol}
                    className="px-2.5 py-1.5 rounded-lg bg-[#EEF3EC] hover:bg-[#E1EAE0] text-xs font-bold text-[#1C2420] inline-flex items-center gap-1"
                  >
                    <Columns className="w-3.5 h-3.5 text-[#2F855A]" />
                    <Plus className="w-3 h-3" />
                    <span>Cột</span>
                  </button>
                  {colCount > 1 && (
                    <button
                      type="button"
                      onClick={deleteLastCol}
                      className="px-2.5 py-1.5 rounded-lg border border-[#E2EAE0] hover:bg-red-50 text-xs font-semibold text-[#8C3B2B]"
                      title="Xóa cột cuối"
                    >
                      Bớt cột
                    </button>
                  )}
                </div>
              </div>

              {/* Editable Spreadsheet Table */}
              <div className="overflow-x-auto border border-[#DCE5D9] rounded-xl">
                <table className="w-full border-collapse text-xs sm:text-sm">
                  <tbody>
                    {rows.map((row, rIdx) => {
                      const isHeader = hasHeaderRow && rIdx === 0;
                      return (
                        <tr
                          key={rIdx}
                          className={
                            isHeader
                              ? 'bg-[#E6F4EC] font-bold text-[#1C2420]'
                              : rIdx % 2 === 1
                              ? 'bg-white'
                              : 'bg-[#FAFBF9]'
                          }
                        >
                          <td className="w-9 px-2 py-1.5 text-center text-[11px] font-mono text-[#7E8D83] border-b border-r border-[#E2EAE0] select-none">
                            {rIdx + 1}
                          </td>
                          {Array.from({ length: colCount }, (_, cIdx) => (
                            <td
                              key={cIdx}
                              className="p-0 border-b border-r border-[#E2EAE0] min-w-[100px]"
                            >
                              <input
                                type="text"
                                value={row[cIdx] ?? ''}
                                onChange={(e) => updateCell(rIdx, cIdx, e.target.value)}
                                className={`w-full px-2.5 py-2 bg-transparent focus:outline-none focus:bg-[#FFFDF2] ${
                                  isHeader ? 'font-extrabold text-[#1C2420]' : 'text-[#1C2420]'
                                }`}
                              />
                            </td>
                          ))}
                          <td className="w-9 px-1 border-b border-[#E2EAE0] text-center">
                            <button
                              type="button"
                              onClick={() => deleteRow(rIdx)}
                              disabled={rows.length <= 1}
                              className="p-1.5 rounded-lg text-[#9AA89F] hover:text-red-600 hover:bg-red-50 disabled:opacity-30"
                              title="Xóa hàng này"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="text-[11px] text-[#56655C]">
                Mẹo: Các cột số liệu (vd: <code className="font-mono">2,00</code>, <code className="font-mono">1.250.000</code>) tự động chuyển thành định dạng số khi tải <strong>.xlsx</strong> để bạn dùng hàm <code className="font-mono">SUM()</code> ngay trên Excel.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

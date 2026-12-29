import React, { useEffect, useMemo, useState } from 'react';
import { Download, Search, X } from 'lucide-react';
import { PDF24_TOOLS, TOOL_CATEGORIES } from '../constants/assets';
import { useBackHandler } from '../lib/appBackNav';
import { ToolCategory, ToolId } from '../types';
import { TOOL_ICONS } from './ToolsHub';

const NON_PDF_CHAIN_TOOLS = new Set<ToolId>([
  'scan',
  'images-to-pdf',
  'create-pdf',
  'converter',
  'webpage-to-pdf',
]);

export interface NextToolMatrixModalProps {
  open: boolean;
  currentToolId?: ToolId;
  busy?: boolean;
  onClose: () => void;
  onSelectTool: (toolId: ToolId) => void;
  onExportPdf?: () => void;
}

export const NextToolMatrixModal: React.FC<NextToolMatrixModalProps> = ({
  open,
  currentToolId,
  busy = false,
  onClose,
  onSelectTool,
  onExportPdf,
}) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Exclude<ToolCategory, 'favorites'>>('all');

  useEffect(() => {
    if (open) {
      setQuery('');
      setCategory('all');
    }
  }, [open]);

  useBackHandler(open, onClose, 60);

  const matrixTools = useMemo(() => {
    const q = query.trim().toLowerCase();
    return PDF24_TOOLS.filter((t) => {
      if (t.id === currentToolId || NON_PDF_CHAIN_TOOLS.has(t.id)) return false;
      if (category !== 'all' && t.category !== category) return false;
      if (!q) return true;
      return t.title.toLowerCase().includes(q) || t.shortDesc.toLowerCase().includes(q);
    });
  }, [currentToolId, category, query]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/55 backdrop-blur-sm p-0 sm:p-4 text-[#1C2420]"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-3xl rounded-t-3xl sm:rounded-3xl bg-[#F7F9F5] border border-[#E2EAE0] p-4 sm:p-6 space-y-4 max-h-[86dvh] flex flex-col animate-sheet-up shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <h3 className="text-base sm:text-lg font-extrabold text-[#1C2420]">
              Chọn công cụ tiếp theo
            </h3>
            <p className="text-xs text-[#56655C]">
              Tự động lưu kết quả hiện tại và chuyển ngay sang công cụ bạn chọn.
            </p>
          </div>
          <button
            type="button"
            aria-label="Đóng ma trận công cụ"
            onClick={onClose}
            className="w-9 h-9 rounded-xl bg-white border border-[#DCE5D9] text-[#56655C] hover:text-[#1C2420] flex items-center justify-center shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Search & Category Filter */}
        <div className="flex flex-col sm:flex-row gap-2 shrink-0">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-[#56655C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Tìm nhanh công cụ..."
              className="w-full min-h-[40px] pl-9 pr-3 rounded-xl bg-white border border-[#DCE5D9] text-sm text-[#1C2420] placeholder:text-[#7E8D83] focus:outline-none focus:border-[#2F855A]"
            />
          </div>
          <div className="flex items-center gap-1 p-1 bg-[#EEF3EC] rounded-xl overflow-x-auto no-scrollbar">
            {TOOL_CATEGORIES.filter((c) => c.id !== 'favorites').map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id as Exclude<ToolCategory, 'favorites'>)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition-all min-h-[32px] ${
                  category === cat.id
                    ? 'bg-white text-[#1C2420] shadow-xs'
                    : 'text-[#56655C] hover:text-[#1C2420]'
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        {/* Tool Matrix Grid */}
        <div className="overflow-y-auto pr-0.5 flex-1">
          {matrixTools.length === 0 ? (
            <div className="bg-white border border-[#E2EAE0] rounded-2xl p-8 text-center text-sm font-semibold text-[#56655C]">
              Không tìm thấy công cụ phù hợp
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2.5 pb-1">
              {matrixTools.map((tool) => {
                const Icon = TOOL_ICONS[tool.id];
                return (
                  <button
                    key={tool.id}
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      onClose();
                      onSelectTool(tool.id);
                    }}
                    className="group bg-white border border-[#E2EAE0] hover:border-[#2F855A] hover:bg-[#FCFDFB] active:scale-[0.98] rounded-2xl p-3 text-center sm:text-left flex flex-col sm:flex-row items-center gap-2 sm:gap-2.5 transition-all disabled:opacity-50"
                  >
                    <div
                      className={`w-10 h-10 rounded-xl ${tool.accentBg} ${tool.accentText} flex items-center justify-center shrink-0`}
                    >
                      <Icon className="w-5 h-5" />
                    </div>
                    <span className="text-[13px] font-extrabold text-[#1C2420] group-hover:text-[#2F855A] transition-colors leading-snug line-clamp-2">
                      {tool.title}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Optional Bottom Export PDF Bar */}
        {onExportPdf && (
          <div className="pt-3 border-t border-[#E2EAE0] shrink-0">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                onClose();
                onExportPdf();
              }}
              className="w-full min-h-[46px] px-4 rounded-xl bg-[#2F855A] hover:bg-[#246A47] active:scale-[0.99] text-white text-sm font-bold inline-flex items-center justify-center gap-2 transition-all disabled:opacity-50"
            >
              <Download className="w-4 h-4" />
              <span>Xuất PDF ngay</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

import React, { useMemo, useState } from 'react';
import {
  ArrowUpDown,
  BookOpen,
  Camera,
  Combine,
  Crop,
  Eraser,
  EyeOff,
  FileDiff,
  FileImage,
  FileOutput,
  FilePenLine,
  FilePlus,
  FileSpreadsheet,
  FileText,
  Gauge,
  Globe,
  Hash,
  ImageDown,
  Images,
  Layers,
  LayoutGrid,
  Lock,
  Maximize2,
  Minimize2,
  PenLine,
  RefreshCw,
  RotateCw,
  ScanText,
  Scissors,
  Search,
  ShieldCheck,
  Stamp,
  Star,
  Table2,
  Trash2,
  Unlock,
} from 'lucide-react';
import { PDF24_TOOLS, TOOL_CATEGORIES } from '../constants/assets';
import { ToolCategory, ToolDefinition, ToolId } from '../types';

interface ToolsHubProps {
  docCount: number;
  favorites: ToolId[];
  onToggleFavorite: (tool: ToolId) => void;
  onSelectTool: (tool: ToolId) => void;
  onQuickScan: () => void;
  onOpenLibrary: () => void;
}

export const TOOL_ICONS: Record<ToolId, React.ComponentType<{ className?: string }>> = {
  scan: Camera,
  reader: BookOpen,
  merge: Combine,
  split: Scissors,
  compress: Minimize2,
  'edit-pdf': PenLine,
  sign: FilePenLine,
  converter: RefreshCw,
  'images-to-pdf': Images,
  'pdf-to-images': FileImage,
  'extract-images': ImageDown,
  protect: Lock,
  unlock: Unlock,
  rotate: RotateCw,
  'delete-pages': Trash2,
  'extract-pages': FileOutput,
  organize: ArrowUpDown,
  'webpage-to-pdf': Globe,
  ocr: ScanText,
  watermark: Stamp,
  'page-numbers': Hash,
  overlay: Layers,
  compare: FileDiff,
  'optimize-web': Gauge,
  redact: EyeOff,
  'create-pdf': FilePlus,
  'crop-pdf': Crop,
  'nup-pdf': LayoutGrid,
  'pdf-to-word': FileSpreadsheet,
  'resize-pdf': Maximize2,
  'remove-blank-pages': Eraser,
  'flatten-pdf': ShieldCheck,
  'table-to-excel': Table2,
};

export const ToolsHub: React.FC<ToolsHubProps> = ({
  docCount,
  favorites,
  onToggleFavorite,
  onSelectTool,
  onQuickScan,
  onOpenLibrary,
}) => {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<ToolCategory>('all');

  const favSet = useMemo(() => new Set(favorites), [favorites]);

  const pinnedTools = useMemo(
    () => PDF24_TOOLS.filter((t) => favSet.has(t.id)),
    [favSet]
  );

  const filteredTools = useMemo(() => {
    const q = query.trim().toLowerCase();
    return PDF24_TOOLS.filter((tool) => {
      const matchCat =
        category === 'all'
          ? true
          : category === 'favorites'
          ? favSet.has(tool.id)
          : tool.category === category;
      const matchQuery =
        !q ||
        tool.title.toLowerCase().includes(q) ||
        tool.shortDesc.toLowerCase().includes(q);
      return matchCat && matchQuery;
    });
  }, [query, category, favSet]);

  const renderToolCard = (tool: ToolDefinition) => {
    const Icon = TOOL_ICONS[tool.id];
    const isFav = favSet.has(tool.id);

    return (
      <div
        key={tool.id}
        className="group relative bg-white border border-[#E2EAE0] rounded-2xl hover:border-[#2F855A]/70 hover:bg-[#FCFDFB] transition-all flex flex-col"
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleFavorite(tool.id);
          }}
          aria-label={isFav ? `Bỏ ghim ${tool.title}` : `Ghim yêu thích ${tool.title}`}
          className="absolute top-1 right-1 z-10 w-8 h-8 flex items-center justify-center rounded-lg text-[#9AA89F] hover:text-[#D97706] transition-colors"
        >
          <Star
            className={`w-3.5 h-3.5 ${
              isFav ? 'fill-[#F59E0B] text-[#D97706]' : 'stroke-[1.9]'
            }`}
          />
        </button>

        <button
          type="button"
          onClick={() => onSelectTool(tool.id)}
          className="w-full h-full text-center sm:text-left px-3 py-3 sm:px-3.5 sm:py-3.5 flex flex-col sm:flex-row items-center gap-2 sm:gap-2.5 active:scale-[0.98] transition-transform rounded-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2F855A]"
        >
          <div
            className={`w-10 h-10 rounded-xl ${tool.accentBg} ${tool.accentText} flex items-center justify-center shrink-0`}
          >
            <Icon className="w-5 h-5" />
          </div>
          <span className="text-[13px] sm:text-[13.5px] font-extrabold text-[#1C2420] group-hover:text-[#2F855A] transition-colors leading-snug sm:pr-5 line-clamp-2">
            {tool.title}
          </span>
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-3.5">
      {/* Compact Action + Search + Category Toolbar */}
      <section className="space-y-2.5">
        <div className="flex flex-col md:flex-row md:items-center gap-2">
          <div className="hidden md:flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onQuickScan}
              className="min-h-[42px] px-4 rounded-xl bg-[#2F855A] text-white text-xs sm:text-sm font-bold hover:bg-[#246A47] active:scale-[0.98] transition-all inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Camera className="w-4 h-4" />
              <span>Quét ngay</span>
            </button>
            <button
              type="button"
              onClick={onOpenLibrary}
              className="min-h-[42px] px-3.5 rounded-xl border border-[#DCE5D9] bg-white text-[#1C2420] text-xs sm:text-sm font-semibold hover:bg-[#EEF3EC] active:scale-[0.98] transition-all inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <FileText className="w-4 h-4 text-[#2F855A]" />
              <span className="tabular-nums">Thư viện ({docCount})</span>
            </button>
          </div>

          <div className="relative flex-1 md:max-w-sm">
            <Search className="w-4 h-4 text-[#56655C] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Tìm công cụ PDF, đọc PPT..."
              className="w-full min-h-[42px] pl-9 pr-3.5 rounded-xl bg-white border border-[#DCE5D9] text-sm text-[#1C2420] placeholder:text-[#7E8D83] focus:outline-none focus:border-[#2F855A]"
            />
          </div>

          <div className="flex items-center gap-1 p-1 bg-[#EEF3EC] rounded-xl overflow-x-auto no-scrollbar md:ml-auto">
            {TOOL_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap shrink-0 transition-all min-h-[34px] ${
                  category === cat.id
                    ? 'bg-white text-[#1C2420] shadow-xs'
                    : 'text-[#56655C] hover:text-[#1C2420]'
                }`}
              >
                {cat.id === 'favorites' ? `Đã ghim (${pinnedTools.length})` : cat.label}
              </button>
            ))}
          </div>
        </div>

        {/* Pinned Favorites Strip */}
        {category === 'all' && !query.trim() && pinnedTools.length > 0 && (
          <div className="space-y-2">
            <h2 className="text-xs font-extrabold uppercase tracking-wide text-[#56655C]">
              Đã ghim
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2">
              {pinnedTools.map(renderToolCard)}
            </div>
          </div>
        )}

        {/* Full Responsive Button Grid */}
        <div className="space-y-2">
          {category === 'all' && !query.trim() && (
            <h2 className="text-xs font-extrabold uppercase tracking-wide text-[#56655C]">
              Tất cả {PDF24_TOOLS.length} công cụ
            </h2>
          )}
          {filteredTools.length === 0 ? (
            <div className="bg-white border border-[#E2EAE0] rounded-2xl p-6 text-center space-y-1.5">
              <FileOutput className="w-6 h-6 text-[#56655C] mx-auto" />
              <p className="text-sm font-semibold text-[#1C2420]">Không tìm thấy công cụ</p>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-2">
              {filteredTools.map(renderToolCard)}
            </div>
          )}
        </div>
      </section>
    </div>
  );
};

/**
 * "Nộp ở đâu" submission presets (inspired by PDF Văn Phòng) — one tap configures page style,
 * DPI, paper size, quality, max file size and searchable OCR for common Vietnamese destinations.
 */
import type { FilterPreset, PageSizeOption, PdfDpiOption } from '../../types';

export type SubmitPresetId = 'custom' | 'gov' | 'customs' | 'zalo';

/** 4 core page styles shown up-front (full filter library stays available in "Bộ lọc"). */
export type CorePageStyle = 'color' | 'gray' | 'bw' | 'original';

export const CORE_PAGE_STYLES: {
  id: CorePageStyle;
  label: string;
  filter: FilterPreset;
  hint: string;
}[] = [
  {
    id: 'color',
    label: 'Màu',
    filter: 'whiten',
    hint: 'Trắng nền, xóa bóng — giữ nguyên dấu đỏ & chữ ký mực xanh.',
  },
  { id: 'gray', label: 'Xám', filter: 'gray-clean', hint: 'Xóa nền, chữ xám mượt — nhẹ hơn bản màu.' },
  {
    id: 'bw',
    label: 'Trắng đen',
    filter: 'bw',
    hint: 'Nhẹ nhất, chữ đen sắc — hợp văn bản chữ. Nét bút chì rất mờ có thể mất.',
  },
  {
    id: 'original',
    label: 'Ảnh gốc',
    filter: 'original',
    hint: 'Chỉ cắt mép & nắn phẳng, không đổi màu — hợp giấy có hoa văn/hình nền.',
  },
];

export function corePageStyleOfFilter(filter: FilterPreset): CorePageStyle | null {
  const hit = CORE_PAGE_STYLES.find((s) => s.filter === filter);
  return hit ? hit.id : null;
}

export interface SubmitPreset {
  id: SubmitPresetId;
  label: string;
  short: string;
  desc: string;
  style?: CorePageStyle;
  dpi?: PdfDpiOption;
  pageSize?: PageSizeOption;
  quality?: number;
  targetMb?: number;
  searchable?: boolean;
  /** Minimum real source DPI expected for this destination (quality badge threshold) */
  minSourceDpi?: number;
}

export const SUBMIT_PRESETS: SubmitPreset[] = [
  {
    id: 'custom',
    label: 'Tự chọn',
    short: 'Tự chỉnh',
    desc: 'Tự chọn kiểu trang, khổ giấy, chất lượng và dung lượng bên dưới.',
  },
  {
    id: 'gov',
    label: 'Hồ sơ nhà nước',
    short: 'Màu · ≥200 DPI · A4',
    desc: 'Theo Nghị định 30/2020 về số hóa văn bản: bản màu, tối thiểu 200 DPI, khổ A4. Trang không đủ nét sẽ được cảnh báo thay vì phóng to giả.',
    style: 'color',
    dpi: 200,
    pageSize: 'a4',
    quality: 0.86,
    targetMb: 0,
    searchable: true,
    minSourceDpi: 200,
  },
  {
    id: 'customs',
    label: 'Hải quan',
    short: 'Trắng đen · 300 DPI',
    desc: 'Theo hướng dẫn hồ sơ hải quan điện tử: đen trắng 250–350 DPI. Dấu & chữ ký chuyển thành màu đen.',
    style: 'bw',
    dpi: 300,
    pageSize: 'a4',
    quality: 0.86,
    targetMb: 0,
    searchable: false,
    minSourceDpi: 200,
  },
  {
    id: 'zalo',
    label: 'Zalo, email',
    short: 'Màu · nhẹ · < 2 MB',
    desc: 'Bản màu dung lượng nhẹ để gửi nhanh qua Zalo, Messenger, email.',
    style: 'color',
    dpi: 150,
    pageSize: 'a4',
    quality: 0.72,
    targetMb: 2,
    searchable: false,
    minSourceDpi: 120,
  },
];

export function getSubmitPreset(id: SubmitPresetId): SubmitPreset {
  return SUBMIT_PRESETS.find((p) => p.id === id) ?? SUBMIT_PRESETS[0];
}

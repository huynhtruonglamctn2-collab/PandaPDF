/**
 * PandaPDF Dynamic Online + Offline Font Manager
 *
 * Automatically resolves and loads Vietnamese-ready Google Fonts and
 * metric-compatible Office equivalents (Times New Roman -> Tinos,
 * Arial -> Arimo, Calibri -> Carlito, Cambria -> Caladea,
 * Courier New -> Cousine, Georgia -> Gelasio, plus legacy UTM/VNI/SVN names)
 * so PDF and PPT/PPTX reading & editing render accurately on every phone and PC.
 *
 * Loaded stylesheets & font binaries are cached offline automatically by the
 * PWA Service Worker (`google-fonts-cache` & `gstatic-fonts-cache`).
 * Also supports optional user-uploaded `.ttf/.otf/.woff2` fonts persisted in IndexedDB.
 */

export type FontCategory = 'office' | 'sans' | 'serif' | 'handwriting' | 'mono' | 'custom';

export interface FontCatalogEntry {
  id: string;
  label: string;
  category: FontCategory;
  /** Primary CSS family name (e.g. 'Tinos' or 'Be Vietnam Pro') */
  cssFamily: string;
  /** Optional Google Fonts family name to fetch online */
  googleFamily?: string;
  /** Weight/italic spec for Google Fonts CSS2 */
  googleSpec?: string;
  /** CSS generic fallback */
  generic: 'sans-serif' | 'serif' | 'monospace' | 'cursive';
  /** Optional native desktop font placed before the web equivalent for exact desktop fidelity */
  nativePrefix?: string;
  /** Short hint shown in UI */
  hint?: string;
  /** Preload quietly on app startup for fast first-paint reading */
  essential?: boolean;
}

export interface CustomStoredFont {
  id: string;
  name: string;
  fileName: string;
  sizeBytes: number;
  createdAt: number;
  buffer: ArrayBuffer;
}

export const FONT_CATEGORY_LABELS: Record<FontCategory, string> = {
  office: 'Văn phòng / Office',
  sans: 'Hiện đại / Slide',
  serif: 'Có chân / Sách',
  handwriting: 'Viết tay / Chữ ký',
  mono: 'Kỹ thuật / Mono',
  custom: 'Font từ máy',
};

/**
 * 50+ Vietnamese-verified fonts covering Office/Administrative, Modern/Slide,
 * Editorial Serif, Handwriting/Signature, and Monospace.
 */
export const BUILTIN_FONT_CATALOG: FontCatalogEntry[] = [
  // --- Office & Metric-Compatible Equivalents ---
  {
    id: 'Times New Roman',
    label: 'Times New Roman',
    category: 'office',
    nativePrefix: 'Times New Roman',
    cssFamily: 'Tinos',
    googleFamily: 'Tinos',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
    hint: 'Chuẩn hành chính (Tinos)',
    essential: true,
  },
  {
    id: 'Arial',
    label: 'Arial',
    category: 'office',
    nativePrefix: 'Arial',
    cssFamily: 'Arimo',
    googleFamily: 'Arimo',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
    hint: 'Chuẩn phổ thông (Arimo)',
    essential: true,
  },
  {
    id: 'Calibri',
    label: 'Calibri',
    category: 'office',
    nativePrefix: 'Calibri',
    cssFamily: 'Carlito',
    googleFamily: 'Carlito',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'sans-serif',
    hint: 'Chuẩn Word / PPT (Carlito)',
    essential: true,
  },
  {
    id: 'Cambria',
    label: 'Cambria',
    category: 'office',
    nativePrefix: 'Cambria',
    cssFamily: 'Caladea',
    googleFamily: 'Caladea',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
    hint: 'Tiêu đề Office (Caladea)',
    essential: true,
  },
  {
    id: 'Georgia',
    label: 'Georgia',
    category: 'office',
    nativePrefix: 'Georgia',
    cssFamily: 'Gelasio',
    googleFamily: 'Gelasio',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
    hint: 'Báo cáo / In ấn (Gelasio)',
    essential: true,
  },
  {
    id: 'Tahoma',
    label: 'Tahoma / Verdana',
    category: 'office',
    nativePrefix: 'Tahoma',
    cssFamily: 'Noto Sans',
    googleFamily: 'Noto Sans',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
    hint: 'Rõ nét tiếng Việt',
    essential: true,
  },
  {
    id: 'Courier New',
    label: 'Courier New',
    category: 'office',
    nativePrefix: 'Courier New',
    cssFamily: 'Cousine',
    googleFamily: 'Cousine',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'monospace',
    hint: 'Đều chữ Office (Cousine)',
    essential: true,
  },

  // --- Modern Sans & Presentation Slides ---
  {
    id: 'Be Vietnam Pro',
    label: 'Be Vietnam Pro',
    category: 'sans',
    cssFamily: 'Be Vietnam Pro',
    googleFamily: 'Be Vietnam Pro',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
    hint: 'Tiếng Việt tối ưu',
    essential: true,
  },
  {
    id: 'Roboto',
    label: 'Roboto',
    category: 'sans',
    cssFamily: 'Roboto',
    googleFamily: 'Roboto',
    googleSpec: 'ital,wght@0,400;0,500;0,700;1,400;1,700',
    generic: 'sans-serif',
    essential: true,
  },
  {
    id: 'Open Sans',
    label: 'Open Sans',
    category: 'sans',
    cssFamily: 'Open Sans',
    googleFamily: 'Open Sans',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
    essential: true,
  },
  {
    id: 'Inter',
    label: 'Inter',
    category: 'sans',
    cssFamily: 'Inter',
    googleFamily: 'Inter',
    googleSpec: 'wght@400;500;600;700',
    generic: 'sans-serif',
    essential: true,
  },
  {
    id: 'Montserrat',
    label: 'Montserrat',
    category: 'sans',
    cssFamily: 'Montserrat',
    googleFamily: 'Montserrat',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
    essential: true,
  },
  {
    id: 'Plus Jakarta Sans',
    label: 'Plus Jakarta Sans',
    category: 'sans',
    cssFamily: 'Plus Jakarta Sans',
    googleFamily: 'Plus Jakarta Sans',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
    essential: true,
  },
  {
    id: 'Nunito',
    label: 'Nunito',
    category: 'sans',
    cssFamily: 'Nunito',
    googleFamily: 'Nunito',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
  },
  {
    id: 'Lexend',
    label: 'Lexend',
    category: 'sans',
    cssFamily: 'Lexend',
    googleFamily: 'Lexend',
    googleSpec: 'wght@400;600;700',
    generic: 'sans-serif',
    hint: 'Dễ đọc dài hạn',
  },
  {
    id: 'Source Sans 3',
    label: 'Source Sans 3',
    category: 'sans',
    cssFamily: 'Source Sans 3',
    googleFamily: 'Source Sans 3',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
  },
  {
    id: 'Roboto Condensed',
    label: 'Roboto Condensed',
    category: 'sans',
    cssFamily: 'Roboto Condensed',
    googleFamily: 'Roboto Condensed',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'sans-serif',
    hint: 'Thu gọn / Bảng biểu',
  },
  {
    id: 'Mulish',
    label: 'Mulish',
    category: 'sans',
    cssFamily: 'Mulish',
    googleFamily: 'Mulish',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'sans-serif',
  },
  {
    id: 'Barlow',
    label: 'Barlow',
    category: 'sans',
    cssFamily: 'Barlow',
    googleFamily: 'Barlow',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
  },
  {
    id: 'Quicksand',
    label: 'Quicksand',
    category: 'sans',
    cssFamily: 'Quicksand',
    googleFamily: 'Quicksand',
    googleSpec: 'wght@400;600;700',
    generic: 'sans-serif',
    hint: 'Bo tròn hiện đại',
  },
  {
    id: 'Oswald',
    label: 'Oswald',
    category: 'sans',
    cssFamily: 'Oswald',
    googleFamily: 'Oswald',
    googleSpec: 'wght@400;600;700',
    generic: 'sans-serif',
    hint: 'Tiêu đề đậm cao',
  },
  {
    id: 'Raleway',
    label: 'Raleway',
    category: 'sans',
    cssFamily: 'Raleway',
    googleFamily: 'Raleway',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'sans-serif',
  },
  {
    id: 'Josefin Sans',
    label: 'Josefin Sans',
    category: 'sans',
    cssFamily: 'Josefin Sans',
    googleFamily: 'Josefin Sans',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'sans-serif',
  },
  {
    id: 'Cabin',
    label: 'Cabin',
    category: 'sans',
    cssFamily: 'Cabin',
    googleFamily: 'Cabin',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'sans-serif',
  },
  {
    id: 'Work Sans',
    label: 'Work Sans',
    category: 'sans',
    cssFamily: 'Work Sans',
    googleFamily: 'Work Sans',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
  },
  {
    id: 'Manrope',
    label: 'Manrope',
    category: 'sans',
    cssFamily: 'Manrope',
    googleFamily: 'Manrope',
    googleSpec: 'wght@400;600;700',
    generic: 'sans-serif',
  },
  {
    id: 'Kanit',
    label: 'Kanit',
    category: 'sans',
    cssFamily: 'Kanit',
    googleFamily: 'Kanit',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
  },
  {
    id: 'Prompt',
    label: 'Prompt',
    category: 'sans',
    cssFamily: 'Prompt',
    googleFamily: 'Prompt',
    googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    generic: 'sans-serif',
  },
  {
    id: 'Saira',
    label: 'Saira',
    category: 'sans',
    cssFamily: 'Saira',
    googleFamily: 'Saira',
    googleSpec: 'wght@400;600;700',
    generic: 'sans-serif',
  },
  {
    id: 'Signika',
    label: 'Signika',
    category: 'sans',
    cssFamily: 'Signika',
    googleFamily: 'Signika',
    googleSpec: 'wght@400;600;700',
    generic: 'sans-serif',
  },
  {
    id: 'Exo 2',
    label: 'Exo 2',
    category: 'sans',
    cssFamily: 'Exo 2',
    googleFamily: 'Exo 2',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'sans-serif',
  },
  {
    id: 'Space Grotesk',
    label: 'Space Grotesk',
    category: 'sans',
    cssFamily: 'Space Grotesk',
    googleFamily: 'Space Grotesk',
    googleSpec: 'wght@400;600;700',
    generic: 'sans-serif',
  },
  {
    id: 'Anton',
    label: 'Anton (Impact)',
    category: 'sans',
    cssFamily: 'Anton',
    googleFamily: 'Anton',
    generic: 'sans-serif',
    hint: 'Poster / Tiêu đề lớn',
  },
  {
    id: 'Archivo Black',
    label: 'Archivo Black',
    category: 'sans',
    cssFamily: 'Archivo Black',
    googleFamily: 'Archivo Black',
    generic: 'sans-serif',
  },

  // --- Editorial & Book Serif ---
  {
    id: 'Noto Serif',
    label: 'Noto Serif',
    category: 'serif',
    cssFamily: 'Noto Serif',
    googleFamily: 'Noto Serif',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
    essential: true,
  },
  {
    id: 'Merriweather',
    label: 'Merriweather',
    category: 'serif',
    cssFamily: 'Merriweather',
    googleFamily: 'Merriweather',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
    essential: true,
  },
  {
    id: 'Lora',
    label: 'Lora',
    category: 'serif',
    cssFamily: 'Lora',
    googleFamily: 'Lora',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
    essential: true,
  },
  {
    id: 'Playfair Display',
    label: 'Playfair Display',
    category: 'serif',
    cssFamily: 'Playfair Display',
    googleFamily: 'Playfair Display',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
    hint: 'Trang trọng / Bìa sách',
  },
  {
    id: 'EB Garamond',
    label: 'EB Garamond',
    category: 'serif',
    cssFamily: 'EB Garamond',
    googleFamily: 'EB Garamond',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
  },
  {
    id: 'Source Serif 4',
    label: 'Source Serif 4',
    category: 'serif',
    cssFamily: 'Source Serif 4',
    googleFamily: 'Source Serif 4',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
  },
  {
    id: 'Crimson Pro',
    label: 'Crimson Pro',
    category: 'serif',
    cssFamily: 'Crimson Pro',
    googleFamily: 'Crimson Pro',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
  },
  {
    id: 'Bitter',
    label: 'Bitter',
    category: 'serif',
    cssFamily: 'Bitter',
    googleFamily: 'Bitter',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
  },
  {
    id: 'Cormorant Garamond',
    label: 'Cormorant Garamond',
    category: 'serif',
    cssFamily: 'Cormorant Garamond',
    googleFamily: 'Cormorant Garamond',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
  },
  {
    id: 'Spectral',
    label: 'Spectral',
    category: 'serif',
    cssFamily: 'Spectral',
    googleFamily: 'Spectral',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
  },
  {
    id: 'Prata',
    label: 'Prata',
    category: 'serif',
    cssFamily: 'Prata',
    googleFamily: 'Prata',
    generic: 'serif',
  },
  {
    id: 'Philosopher',
    label: 'Philosopher',
    category: 'serif',
    cssFamily: 'Philosopher',
    googleFamily: 'Philosopher',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'serif',
  },
  {
    id: 'Yeseva One',
    label: 'Yeseva One',
    category: 'serif',
    cssFamily: 'Yeseva One',
    googleFamily: 'Yeseva One',
    generic: 'serif',
  },

  // --- Handwriting & Display ---
  {
    id: 'Dancing Script',
    label: 'Dancing Script',
    category: 'handwriting',
    cssFamily: 'Dancing Script',
    googleFamily: 'Dancing Script',
    googleSpec: 'wght@500;700',
    generic: 'cursive',
    hint: 'Viết tay / Chữ ký mềm',
    essential: true,
  },
  {
    id: 'Pacifico',
    label: 'Pacifico',
    category: 'handwriting',
    cssFamily: 'Pacifico',
    googleFamily: 'Pacifico',
    generic: 'cursive',
  },
  {
    id: 'Patrick Hand',
    label: 'Patrick Hand',
    category: 'handwriting',
    cssFamily: 'Patrick Hand',
    googleFamily: 'Patrick Hand',
    generic: 'cursive',
    hint: 'Ghi chú / Comic Sans',
  },
  {
    id: 'Great Vibes',
    label: 'Great Vibes',
    category: 'handwriting',
    cssFamily: 'Great Vibes',
    googleFamily: 'Great Vibes',
    generic: 'cursive',
    hint: 'Chữ ký thanh lịch',
  },
  {
    id: 'Comfortaa',
    label: 'Comfortaa',
    category: 'handwriting',
    cssFamily: 'Comfortaa',
    googleFamily: 'Comfortaa',
    googleSpec: 'wght@400;700',
    generic: 'sans-serif',
  },
  {
    id: 'Pangolin',
    label: 'Pangolin',
    category: 'handwriting',
    cssFamily: 'Pangolin',
    googleFamily: 'Pangolin',
    generic: 'cursive',
  },
  {
    id: 'Amatic SC',
    label: 'Amatic SC',
    category: 'handwriting',
    cssFamily: 'Amatic SC',
    googleFamily: 'Amatic SC',
    googleSpec: 'wght@400;700',
    generic: 'cursive',
  },
  {
    id: 'Lobster',
    label: 'Lobster',
    category: 'handwriting',
    cssFamily: 'Lobster',
    googleFamily: 'Lobster',
    generic: 'cursive',
  },
  {
    id: 'Bungee',
    label: 'Bungee',
    category: 'handwriting',
    cssFamily: 'Bungee',
    googleFamily: 'Bungee',
    generic: 'sans-serif',
  },

  // --- Monospace ---
  {
    id: 'JetBrains Mono',
    label: 'JetBrains Mono',
    category: 'mono',
    cssFamily: 'JetBrains Mono',
    googleFamily: 'JetBrains Mono',
    googleSpec: 'wght@400;600;700',
    generic: 'monospace',
    essential: true,
  },
  {
    id: 'Roboto Mono',
    label: 'Roboto Mono',
    category: 'mono',
    cssFamily: 'Roboto Mono',
    googleFamily: 'Roboto Mono',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'monospace',
  },
  {
    id: 'Fira Code',
    label: 'Fira Code',
    category: 'mono',
    cssFamily: 'Fira Code',
    googleFamily: 'Fira Code',
    googleSpec: 'wght@400;600;700',
    generic: 'monospace',
  },
  {
    id: 'IBM Plex Mono',
    label: 'IBM Plex Mono',
    category: 'mono',
    cssFamily: 'IBM Plex Mono',
    googleFamily: 'IBM Plex Mono',
    googleSpec: 'ital,wght@0,400;0,700;1,400;1,700',
    generic: 'monospace',
  },
  {
    id: 'Source Code Pro',
    label: 'Source Code Pro',
    category: 'mono',
    cssFamily: 'Source Code Pro',
    googleFamily: 'Source Code Pro',
    googleSpec: 'wght@400;600;700',
    generic: 'monospace',
  },
];

const CATALOG_BY_LOWER = new Map<string, FontCatalogEntry>();
for (const entry of BUILTIN_FONT_CATALOG) {
  CATALOG_BY_LOWER.set(entry.id.toLowerCase(), entry);
  CATALOG_BY_LOWER.set(entry.cssFamily.toLowerCase(), entry);
  if (entry.googleFamily) {
    CATALOG_BY_LOWER.set(entry.googleFamily.toLowerCase(), entry);
  }
}

/**
 * Alias table mapping Windows / macOS / Office / Canva / Vietnamese UTM, VNI,
 * TCVN3 (.Vn), SVN font names to our metric-compatible or closest Vietnamese font.
 */
const FONT_ALIAS_MAP: Record<string, string> = {
  // Legacy generic ids used across PandaPDF
  sans: 'Be Vietnam Pro',
  serif: 'Times New Roman',
  mono: 'JetBrains Mono',

  // Standard Microsoft Office & Windows fonts
  'times new roman': 'Times New Roman',
  timesnewroman: 'Times New Roman',
  timesnewromanpsmt: 'Times New Roman',
  times: 'Times New Roman',
  tinos: 'Times New Roman',
  'liberation serif': 'Times New Roman',

  arial: 'Arial',
  arialmt: 'Arial',
  'arial unicode ms': 'Arial',
  'arial black': 'Archivo Black',
  'arial narrow': 'Roboto Condensed',
  helvetica: 'Arial',
  'helvetica neue': 'Arial',
  helveticaneue: 'Arial',
  arimo: 'Arial',
  'liberation sans': 'Arial',

  calibri: 'Calibri',
  'calibri light': 'Calibri',
  carlito: 'Calibri',

  cambria: 'Cambria',
  'cambria math': 'Cambria',
  caladea: 'Cambria',

  georgia: 'Georgia',
  gelasio: 'Georgia',

  tahoma: 'Tahoma',
  verdana: 'Tahoma',
  'segoe ui': 'Tahoma',
  'segoe ui light': 'Inter',
  'segoe ui semibold': 'Tahoma',
  'microsoft sans serif': 'Tahoma',
  'noto sans': 'Tahoma',

  'courier new': 'Courier New',
  couriernew: 'Courier New',
  courier: 'Courier New',
  cousine: 'Courier New',
  consolas: 'JetBrains Mono',
  'lucida console': 'JetBrains Mono',
  menlo: 'JetBrains Mono',
  monaco: 'JetBrains Mono',

  garamond: 'EB Garamond',
  palatino: 'EB Garamond',
  'palatino linotype': 'EB Garamond',
  'book antiqua': 'EB Garamond',
  'bookman old style': 'Lora',
  'century schoolbook': 'Lora',
  constantia: 'Merriweather',

  'century gothic': 'Quicksand',
  'tw cen mt': 'Quicksand',
  'trebuchet ms': 'Cabin',
  candara: 'Open Sans',
  corbel: 'Open Sans',
  'franklin gothic': 'Barlow',
  'franklin gothic medium': 'Barlow',
  'gill sans': 'Cabin',
  impact: 'Anton',
  'comic sans ms': 'Patrick Hand',
  'brush script mt': 'Great Vibes',
  'lucida handwriting': 'Dancing Script',

  // Popular Design / Canva / macOS fonts
  'sf pro': 'Inter',
  'sf pro display': 'Inter',
  'sf pro text': 'Inter',
  'proxima nova': 'Montserrat',
  gotham: 'Montserrat',
  futura: 'Montserrat',
  avenir: 'Plus Jakarta Sans',
  gilroy: 'Plus Jakarta Sans',
  poppins: 'Be Vietnam Pro',
  lato: 'Open Sans',
  ubuntu: 'Cabin',
  'pt sans': 'Open Sans',
  'pt serif': 'Noto Serif',
  'bebas neue': 'Oswald',
  'libre baskerville': 'Lora',

  // Vietnamese legacy / localized font packs (UTM, VNI, .Vn, SVN, iCiel, UVN)
  'utm avo': 'Quicksand',
  'utm times': 'Times New Roman',
  'utm helve': 'Arial',
  'utm helvetins': 'Arial',
  'utm bebas': 'Oswald',
  'utm impact': 'Anton',
  'utm alexander': 'Dancing Script',
  'utm edwardian': 'Great Vibes',
  'utm french vanilla': 'Great Vibes',
  'utm aptima': 'Plus Jakarta Sans',
  'utm neo sans intel': 'Inter',
  'utm daxline': 'Nunito',
  'utm bryantlg': 'Nunito',
  'utm cafeta': 'Barlow',
  'utm american sans': 'Oswald',
  'vni-times': 'Times New Roman',
  'vni times': 'Times New Roman',
  'vni-helve': 'Arial',
  'vni helve': 'Arial',
  'vni-avo': 'Quicksand',
  'vni-script': 'Dancing Script',
  '.vntime': 'Times New Roman',
  '.vntimeh': 'Times New Roman',
  '.vnarial': 'Arial',
  '.vnarialh': 'Arial',
  '.vnavant': 'Quicksand',
  '.vnhelvetins': 'Arial',
  'svn-gilroy': 'Plus Jakarta Sans',
  'svn-gotham': 'Montserrat',
  'svn-poppins': 'Be Vietnam Pro',
  'svn-arial': 'Arial',
  'svn-times new roman': 'Times New Roman',
  'svn-montserrat': 'Montserrat',
  'svn-be vietnam': 'Be Vietnam Pro',
  'svn-product sans': 'Plus Jakarta Sans',
  'uvn bay buom': 'Dancing Script',
  'uvn sach vo': 'Times New Roman',
};

// Runtime tracking
const loadedGoogleFamilies = new Set<string>(['Plus Jakarta Sans', 'Nunito', 'JetBrains Mono']);
const pendingGoogleLoads = new Map<string, Promise<boolean>>();
const failedGoogleFamilies = new Set<string>();
const customFontsMap = new Map<string, CustomStoredFont>();
const listeners = new Set<() => void>();

function notifyFontListeners() {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {
      // Ignore listener errors
    }
  });
}

export function subscribeFontChanges(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Clean raw PDF/PPTX font names (strips embedded subset prefixes like `ABCDEE+`,
 * style suffixes like `-BoldItalic`, `,Bold`, `PSMT`, `MT`).
 */
export function cleanRawFontName(raw?: string | null): string {
  if (!raw) return '';
  let name = raw.trim().replace(/^["']+|["']+$/g, '');
  // Strip PDF embedded subset tag e.g. "BCDFEE+TimesNewRomanPS-BoldMT"
  name = name.replace(/^[A-Z]{6}\+/, '');
  // Strip style suffix after comma or hyphen
  name = name.replace(/,(Bold|Italic|BoldItalic|Regular|Medium|Light|SemiBold)$/i, '');
  name = name.replace(
    /[-_](Bold|Italic|BoldItalic|Regular|Medium|Light|SemiBold|ExtraBold|Black|Oblique|MT|PSMT|PS|BoldMT|ItalicMT|BoldItalicMT)+$/i,
    ''
  );
  // Insert spaces into CamelCase PDF names like "TimesNewRoman" -> "Times New Roman"
  if (!name.includes(' ') && /[a-z][A-Z]/.test(name) && !/^\.Vn/i.test(name)) {
    name = name.replace(/([a-z])([A-Z])/g, '$1 $2');
  }
  return name.trim();
}

export interface ResolvedFontInfo {
  /** Catalog ID or custom/dynamic family name */
  id: string;
  /** CSS font-family stack safe for both DOM and Canvas 2D */
  cssStack: string;
  /** Google Fonts family to request online (if needed) */
  googleFamily?: string;
  googleSpec?: string;
  /** True if resolved from user-uploaded custom font */
  isCustom?: boolean;
}

/**
 * Resolve ANY font name (Office, PDF subset, PPTX typeface, UTM/VNI/SVN, Google Font,
 * or user custom font) into a reliable CSS stack + Google Fonts fetch target.
 */
export function resolveFontInfo(rawName?: string | null): ResolvedFontInfo {
  const cleaned = cleanRawFontName(rawName);
  if (!cleaned) {
    return {
      id: 'Be Vietnam Pro',
      cssStack: '"Be Vietnam Pro", "Plus Jakarta Sans", system-ui, sans-serif',
      googleFamily: 'Be Vietnam Pro',
      googleSpec: 'ital,wght@0,400;0,600;0,700;1,400;1,700',
    };
  }

  const lower = cleaned.toLowerCase();

  // 1. Check user-uploaded custom fonts first (exact match!)
  for (const cf of customFontsMap.values()) {
    if (cf.name.toLowerCase() === lower) {
      return {
        id: cf.name,
        cssStack: `"${cf.name}", "Be Vietnam Pro", system-ui, sans-serif`,
        isCustom: true,
      };
    }
  }

  // 2. Check alias map
  const aliasedId = FONT_ALIAS_MAP[lower];
  if (aliasedId) {
    const entry = CATALOG_BY_LOWER.get(aliasedId.toLowerCase());
    if (entry) return catalogEntryToResolved(entry);
  }

  // 3. Direct catalog hit
  const direct = CATALOG_BY_LOWER.get(lower);
  if (direct) return catalogEntryToResolved(direct);

  // 4. Strip Vietnamese pack prefixes (UTM / SVN- / VNI- / iCiel / DFVN / UVN) and retry
  const stripped = cleaned.replace(/^(UTM|SVN|VNI|iCiel|DFVN|UVN|SFU)[\s\-_]+/i, '').trim();
  if (stripped && stripped.toLowerCase() !== lower) {
    const strippedLower = stripped.toLowerCase();
    const viaAlias = FONT_ALIAS_MAP[strippedLower];
    if (viaAlias) {
      const entry = CATALOG_BY_LOWER.get(viaAlias.toLowerCase());
      if (entry) return catalogEntryToResolved(entry);
    }
    const viaCatalog = CATALOG_BY_LOWER.get(strippedLower);
    if (viaCatalog) return catalogEntryToResolved(viaCatalog);
  }

  // 5. Fuzzy keyword match for common families
  if (/times|tinos|roman|serif/.test(lower) && !/sans/.test(lower)) {
    return catalogEntryToResolved(CATALOG_BY_LOWER.get('times new roman')!);
  }
  if (/arial|helvetica|arimo/.test(lower)) {
    return catalogEntryToResolved(CATALOG_BY_LOWER.get('arial')!);
  }
  if (/calibri|carlito/.test(lower)) {
    return catalogEntryToResolved(CATALOG_BY_LOWER.get('calibri')!);
  }
  if (/cambria|caladea/.test(lower)) {
    return catalogEntryToResolved(CATALOG_BY_LOWER.get('cambria')!);
  }
  if (/courier|mono|consolas|code|fixed/.test(lower)) {
    return catalogEntryToResolved(CATALOG_BY_LOWER.get('courier new')!);
  }

  // 6. Unknown real font name -> dynamically try loading from Google Fonts by exact name!
  const candidate = stripped || cleaned;
  const isValidGoogleCandidate =
    candidate.length >= 2 &&
    candidate.length <= 42 &&
    /^[A-Za-z0-9\s\-]+$/.test(candidate) &&
    !/^(system-ui|sans-serif|serif|monospace|cursive|fantasy|inherit|initial|default|symbol|wingdings|webdings|marlett|ms gothic|simsun|mingliu|meiryo)$/i.test(
      candidate
    );

  if (isValidGoogleCandidate) {
    return {
      id: candidate,
      cssStack: `"${candidate}", "Be Vietnam Pro", "Plus Jakarta Sans", system-ui, sans-serif`,
      googleFamily: candidate,
    };
  }

  return catalogEntryToResolved(CATALOG_BY_LOWER.get('be vietnam pro')!);
}

function catalogEntryToResolved(entry: FontCatalogEntry): ResolvedFontInfo {
  const parts: string[] = [];
  if (entry.nativePrefix && entry.nativePrefix.toLowerCase() !== entry.cssFamily.toLowerCase()) {
    parts.push(`"${entry.nativePrefix}"`);
  }
  parts.push(`"${entry.cssFamily}"`);
  if (entry.generic === 'serif') {
    parts.push('"Tinos"', '"Noto Serif"', 'Georgia', 'serif');
  } else if (entry.generic === 'monospace') {
    parts.push('"Cousine"', '"JetBrains Mono"', 'monospace');
  } else if (entry.generic === 'cursive') {
    parts.push('"Dancing Script"', 'cursive');
  } else {
    parts.push('"Be Vietnam Pro"', '"Plus Jakarta Sans"', 'system-ui', 'sans-serif');
  }

  // Deduplicate stack items
  const unique = Array.from(new Set(parts));
  return {
    id: entry.id,
    cssStack: unique.join(', '),
    googleFamily: entry.googleFamily,
    googleSpec: entry.googleSpec,
  };
}

export function getFontCssStack(rawName?: string | null): string {
  return resolveFontInfo(rawName).cssStack;
}

/**
 * Inject a Google Fonts CSS2 stylesheet and wait briefly for glyphs to become ready.
 * Never throws and never hangs when offline.
 */
function loadGoogleFontSheet(googleFamily: string, googleSpec?: string, timeoutMs = 2400): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);
  if (loadedGoogleFamilies.has(googleFamily)) return Promise.resolve(true);
  if (failedGoogleFamilies.has(googleFamily)) return Promise.resolve(false);

  const existing = pendingGoogleLoads.get(googleFamily);
  if (existing) return existing;

  const task = (async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        // Still attempt load in case Service Worker already cached it, but with shorter timeout
        timeoutMs = Math.min(timeoutMs, 900);
      }

      const encoded = encodeURIComponent(googleFamily).replace(/%20/g, '+');
      const tryUrls = googleSpec
        ? [
            `https://fonts.googleapis.com/css2?family=${encoded}:${googleSpec}&display=swap`,
            `https://fonts.googleapis.com/css2?family=${encoded}&display=swap`,
          ]
        : [
            `https://fonts.googleapis.com/css2?family=${encoded}:ital,wght@0,400;0,700;1,400;1,700&display=swap`,
            `https://fonts.googleapis.com/css2?family=${encoded}:wght@400;700&display=swap`,
            `https://fonts.googleapis.com/css2?family=${encoded}&display=swap`,
          ];

      let sheetLoaded = false;
      for (const href of tryUrls) {
        const ok = await injectStylesheetWithTimeout(href, timeoutMs);
        if (ok) {
          sheetLoaded = true;
          break;
        }
      }

      if (!sheetLoaded) {
        if (typeof navigator === 'undefined' || navigator.onLine) {
          failedGoogleFamilies.add(googleFamily);
        }
        return false;
      }

      // Warm Vietnamese glyphs in the browser FontFaceSet so Canvas2D renders immediately
      if (document.fonts && typeof document.fonts.load === 'function') {
        await Promise.race([
          Promise.allSettled([
            document.fonts.load(`400 16px "${googleFamily}"`, 'Tiếng Việt 123 ABC'),
            document.fonts.load(`700 16px "${googleFamily}"`, 'Tiếng Việt 123 ABC'),
          ]),
          new Promise((res) => setTimeout(res, timeoutMs)),
        ]);
      }

      loadedGoogleFamilies.add(googleFamily);
      notifyFontListeners();
      return true;
    } catch {
      return false;
    } finally {
      pendingGoogleLoads.delete(googleFamily);
    }
  })();

  pendingGoogleLoads.set(googleFamily, task);
  return task;
}

function injectStylesheetWithTimeout(href: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLLinkElement>(`link[rel="stylesheet"][href="${href}"]`);
    if (existing) {
      resolve(true);
      return;
    }

    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.crossOrigin = 'anonymous';

    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!ok && link.parentNode) {
        link.parentNode.removeChild(link);
      }
      resolve(ok);
    };

    const timer = setTimeout(() => done(false), timeoutMs);
    link.onload = () => done(true);
    link.onerror = () => done(false);
    document.head.appendChild(link);
  });
}

/**
 * Ensure a single font (by catalog ID, Office name, or dynamic Google Font name)
 * is loaded before rendering on Canvas or previewing in DOM.
 */
export async function ensureFontLoaded(rawName?: string | null): Promise<ResolvedFontInfo> {
  const info = resolveFontInfo(rawName);
  if (info.googleFamily && !info.isCustom) {
    await loadGoogleFontSheet(info.googleFamily, info.googleSpec);
  }
  return info;
}

/**
 * Batch-ensure a list of font names are loaded in parallel (used before rendering PPTX slides
 * or exporting edited PDFs so every font is crisp on the very first draw).
 */
export async function ensureFontsLoaded(rawNames: (string | null | undefined)[]): Promise<void> {
  const uniqueTargets = new Map<string, string | undefined>();
  for (const raw of rawNames) {
    const info = resolveFontInfo(raw);
    if (info.googleFamily && !info.isCustom && !loadedGoogleFamilies.has(info.googleFamily)) {
      if (!uniqueTargets.has(info.googleFamily)) {
        uniqueTargets.set(info.googleFamily, info.googleSpec);
      }
    }
  }
  if (uniqueTargets.size === 0) return;

  await Promise.allSettled(
    Array.from(uniqueTargets.entries()).map(([family, spec]) => loadGoogleFontSheet(family, spec))
  );
}

/**
 * Quietly preload essential Vietnamese + Office metric-matched fonts on startup
 * in a single batched Google Fonts request (fast, light, cached offline by SW).
 */
let essentialsStarted = false;
export function preloadEssentialDocumentFonts(): void {
  if (essentialsStarted || typeof document === 'undefined') return;
  essentialsStarted = true;

  const essentials = BUILTIN_FONT_CATALOG.filter(
    (f) => f.essential && f.googleFamily && !loadedGoogleFamilies.has(f.googleFamily)
  );
  if (essentials.length === 0) return;

  const familyParams = essentials
    .map((f) => {
      const enc = encodeURIComponent(f.googleFamily!).replace(/%20/g, '+');
      return f.googleSpec ? `family=${enc}:${f.googleSpec}` : `family=${enc}`;
    })
    .join('&');

  const href = `https://fonts.googleapis.com/css2?${familyParams}&display=swap`;
  injectStylesheetWithTimeout(href, 5000).then((ok) => {
    if (!ok) return;
    essentials.forEach((f) => {
      if (f.googleFamily) loadedGoogleFamilies.add(f.googleFamily);
    });
    if (document.fonts && typeof document.fonts.load === 'function') {
      essentials.slice(0, 8).forEach((f) => {
        if (f.googleFamily) {
          document.fonts.load(`400 16px "${f.googleFamily}"`, 'Tiếng Việt').catch(() => {});
        }
      });
    }
    notifyFontListeners();
  });
}

/**
 * Preload & warm ALL 50+ built-in Vietnamese/Office fonts in chunks so they stay
 * cached inside the browser / PWA Service Worker for 100% offline reading.
 */
export async function preloadAllCatalogFonts(
  onProgress?: (loaded: number, total: number) => void
): Promise<{ loaded: number; total: number }> {
  const targets = BUILTIN_FONT_CATALOG.filter((f) => Boolean(f.googleFamily));
  const total = targets.length;
  let loaded = 0;

  // Batch 8 families per Google Fonts stylesheet request for speed & clean SW caching
  const chunkSize = 8;
  for (let i = 0; i < targets.length; i += chunkSize) {
    const chunk = targets.slice(i, i + chunkSize);
    const toFetch = chunk.filter((f) => f.googleFamily && !loadedGoogleFamilies.has(f.googleFamily));

    if (toFetch.length > 0) {
      const params = toFetch
        .map((f) => {
          const enc = encodeURIComponent(f.googleFamily!).replace(/%20/g, '+');
          return f.googleSpec ? `family=${enc}:${f.googleSpec}` : `family=${enc}`;
        })
        .join('&');
      const href = `https://fonts.googleapis.com/css2?${params}&display=swap`;
      const ok = await injectStylesheetWithTimeout(href, 6000);
      if (ok) {
        await Promise.allSettled(
          toFetch.map(async (f) => {
            if (!f.googleFamily) return;
            loadedGoogleFamilies.add(f.googleFamily);
            if (document.fonts && typeof document.fonts.load === 'function') {
              await Promise.race([
                document.fonts.load(`400 16px "${f.googleFamily}"`, 'Tiếng Việt 123'),
                new Promise((res) => setTimeout(res, 1500)),
              ]);
            }
          })
        );
      }
    }

    loaded = Math.min(total, i + chunk.length);
    onProgress?.(loaded, total);
  }

  notifyFontListeners();
  return { loaded: getLoadedCatalogCount(), total };
}

export function isCatalogFontLoaded(entry: FontCatalogEntry): boolean {
  if (!entry.googleFamily) return true;
  return loadedGoogleFamilies.has(entry.googleFamily);
}

export function getLoadedCatalogCount(): number {
  return BUILTIN_FONT_CATALOG.filter((f) => isCatalogFontLoaded(f)).length;
}

/* ============================================================================
 * Optional Custom Font Vault (IndexedDB + FontFace API for .ttf / .otf / .woff2)
 * ========================================================================== */

const FONT_DB_NAME = 'pandapdf_custom_fonts_db';
const FONT_STORE = 'fonts';

function openFontDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(FONT_DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(FONT_STORE)) {
        db.createObjectStore(FONT_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function registerCustomFontFace(font: CustomStoredFont): Promise<void> {
  if (typeof FontFace === 'undefined' || typeof document === 'undefined') return;
  try {
    const face = new FontFace(font.name, font.buffer.slice(0));
    const loaded = await face.load();
    document.fonts.add(loaded);
  } catch {
    // Skip corrupted font binary
  }
}

let customFontsInitialized = false;
export async function hydrateCustomFonts(): Promise<CustomStoredFont[]> {
  if (typeof indexedDB === 'undefined') return [];
  try {
    const db = await openFontDb();
    const list = await new Promise<CustomStoredFont[]>((resolve, reject) => {
      const tx = db.transaction(FONT_STORE, 'readonly');
      const req = tx.objectStore(FONT_STORE).getAll();
      req.onsuccess = () => resolve((req.result as CustomStoredFont[]) || []);
      req.onerror = () => reject(req.error);
    });
    customFontsMap.clear();
    for (const item of list) {
      customFontsMap.set(item.id, item);
      await registerCustomFontFace(item);
    }
    customFontsInitialized = true;
    notifyFontListeners();
    return list.sort((a, b) => b.createdAt - a.createdAt);
  } catch {
    return [];
  }
}

export function getCustomFontsSnapshot(): CustomStoredFont[] {
  return Array.from(customFontsMap.values()).sort((a, b) => b.createdAt - a.createdAt);
}

export async function addCustomFontFiles(files: File[]): Promise<CustomStoredFont[]> {
  if (!customFontsInitialized) {
    await hydrateCustomFonts();
  }
  const db = await openFontDb();
  const added: CustomStoredFont[] = [];

  for (const file of files) {
    if (!/\.(ttf|otf|woff2?|ttc)$/i.test(file.name)) continue;
    const buffer = await file.arrayBuffer();
    const baseName = file.name
      .replace(/\.(ttf|otf|woff2?|ttc)$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim();
    const cleanName = baseName || `CustomFont ${Date.now()}`;
    const entry: CustomStoredFont = {
      id: `cf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: cleanName,
      fileName: file.name,
      sizeBytes: file.size,
      createdAt: Date.now(),
      buffer,
    };

    await registerCustomFontFace(entry);
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(FONT_STORE, 'readwrite');
      tx.objectStore(FONT_STORE).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    customFontsMap.set(entry.id, entry);
    added.push(entry);
  }

  if (added.length > 0) {
    notifyFontListeners();
  }
  return added;
}

export async function removeCustomFont(id: string): Promise<void> {
  try {
    const db = await openFontDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(FONT_STORE, 'readwrite');
      tx.objectStore(FONT_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Ignore IDB delete error
  }
  customFontsMap.delete(id);
  notifyFontListeners();
}

/**
 * Combined list of all selectable fonts (Custom user fonts + 50+ built-in catalog).
 */
export function getAllSelectableFonts(): FontCatalogEntry[] {
  const customEntries: FontCatalogEntry[] = getCustomFontsSnapshot().map((cf) => ({
    id: cf.name,
    label: cf.name,
    category: 'custom',
    cssFamily: cf.name,
    generic: 'sans-serif',
    hint: cf.fileName,
  }));
  return [...customEntries, ...BUILTIN_FONT_CATALOG];
}

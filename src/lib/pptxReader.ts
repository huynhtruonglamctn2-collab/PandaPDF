import JSZip from 'jszip';
import { ensureFontsLoaded, getFontCssStack } from './fontManager';
import { loadImageFromUrl } from './imageProcessing';

export interface PptxThemeColors {
  [key: string]: string;
}

export interface PptxThemeFonts {
  majorFont: string;
  minorFont: string;
}

export interface PptxBox {
  x: number; // normalized 0..1
  y: number;
  w: number;
  h: number;
  rotDeg?: number;
}

export interface PptxTextRun {
  text: string;
  fontSizePt: number;
  bold: boolean;
  italic: boolean;
  color: string;
  fontFamily?: string;
}

export interface PptxParagraph {
  align: 'left' | 'center' | 'right';
  bullet: string;
  runs: PptxTextRun[];
  spaceAfterPt: number;
}

export type PptxSlideElement =
  | {
      kind: 'shape';
      box: PptxBox;
      preset: string;
      fillColor?: string;
      gradientColors?: [string, string];
      strokeColor?: string;
      strokeWidthPx?: number;
      valign: 'top' | 'middle' | 'bottom';
      paragraphs: PptxParagraph[];
    }
  | {
      kind: 'image';
      box: PptxBox;
      mediaPath: string;
    }
  | {
      kind: 'table';
      box: PptxBox;
      colFractions: number[];
      rows: {
        heightFraction: number;
        cells: {
          text: string;
          fillColor?: string;
          textColor: string;
          bold: boolean;
          fontFamily?: string;
          colSpan: number;
          rowSpan: number;
        }[];
      }[];
    };

export interface PptxSlideModel {
  slideNumber: number;
  backgroundColor: string;
  backgroundGradient?: [string, string];
  backgroundMediaPath?: string;
  elements: PptxSlideElement[];
  isLegacyFallback?: boolean;
}

export interface ParsedPresentation {
  format: 'pptx' | 'ppt-legacy';
  slideWidthEmu: number;
  slideHeightEmu: number;
  aspectRatio: number; // width / height (e.g. 16/9 = 1.777, 4/3 = 1.333)
  slideCount: number;
  slides: PptxSlideModel[];
  mediaUrls: Map<string, string>;
  revokeMedia: () => void;
  legacyNotice?: string;
}

const DEFAULT_THEME: PptxThemeColors = {
  dk1: '#1C2420',
  tx1: '#1C2420',
  lt1: '#FFFFFF',
  bg1: '#FFFFFF',
  dk2: '#2D3A34',
  tx2: '#3B4A42',
  lt2: '#F2F5F1',
  bg2: '#F2F5F1',
  accent1: '#2F855A',
  accent2: '#2563EB',
  accent3: '#D97706',
  accent4: '#7C3AED',
  accent5: '#0891B2',
  accent6: '#DC2626',
  hlink: '#1D4ED8',
  folHlink: '#6D28D9',
};

function parseXml(xmlText: string): Document {
  const parser = new DOMParser();
  return parser.parseFromString(xmlText, 'application/xml');
}

function getLocalChildren(parent: Element | Document | null | undefined, localName: string): Element[] {
  if (!parent) return [];
  const out: Element[] = [];
  const nodes = parent.childNodes;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.nodeType === 1 && (n as Element).localName === localName) {
      out.push(n as Element);
    }
  }
  return out;
}

function getFirstLocalChild(parent: Element | Document | null | undefined, localName: string): Element | null {
  if (!parent) return null;
  const nodes = parent.childNodes;
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (n.nodeType === 1 && (n as Element).localName === localName) {
      return n as Element;
    }
  }
  return null;
}

function getElementsByLocalName(root: Element | Document | null | undefined, localName: string): Element[] {
  if (!root) return [];
  const all = root.getElementsByTagName('*');
  const out: Element[] = [];
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === localName) out.push(all[i]);
  }
  return out;
}

function resolveZipPath(baseDir: string, target: string): string {
  const cleanTarget = target.replace(/\\/g, '/');
  if (cleanTarget.startsWith('/')) return cleanTarget.slice(1);
  const parts = (baseDir ? baseDir.split('/') : []).concat(cleanTarget.split('/'));
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

function applyColorMod(hex: string, colorEl: Element): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return hex;
  let r = parseInt(clean.slice(0, 2), 16);
  let g = parseInt(clean.slice(2, 4), 16);
  let b = parseInt(clean.slice(4, 6), 16);

  const lumMod = getFirstLocalChild(colorEl, 'lumMod');
  const lumOff = getFirstLocalChild(colorEl, 'lumOff');
  const tint = getFirstLocalChild(colorEl, 'tint');
  const shade = getFirstLocalChild(colorEl, 'shade');

  if (lumMod || lumOff) {
    const mod = lumMod ? Number(lumMod.getAttribute('val') || 100000) / 100000 : 1;
    const off = lumOff ? Number(lumOff.getAttribute('val') || 0) / 100000 : 0;
    r = Math.max(0, Math.min(255, Math.round(r * mod + 255 * off)));
    g = Math.max(0, Math.min(255, Math.round(g * mod + 255 * off)));
    b = Math.max(0, Math.min(255, Math.round(b * mod + 255 * off)));
  }
  if (tint) {
    const t = Number(tint.getAttribute('val') || 100000) / 100000;
    r = Math.round(r * t + 255 * (1 - t));
    g = Math.round(g * t + 255 * (1 - t));
    b = Math.round(b * t + 255 * (1 - t));
  }
  if (shade) {
    const s = Number(shade.getAttribute('val') || 100000) / 100000;
    r = Math.round(r * s);
    g = Math.round(g * s);
    b = Math.round(b * s);
  }

  return `#${[r, g, b].map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('')}`;
}

function extractColorFromFill(fillParent: Element | null, theme: PptxThemeColors): string | undefined {
  if (!fillParent) return undefined;
  const srgb = getFirstLocalChild(fillParent, 'srgbClr');
  if (srgb) {
    const val = srgb.getAttribute('val');
    if (val && /^[0-9a-fA-F]{6}$/.test(val)) {
      return applyColorMod(`#${val}`, srgb);
    }
  }
  const scheme = getFirstLocalChild(fillParent, 'schemeClr');
  if (scheme) {
    const key = scheme.getAttribute('val') || '';
    const base = theme[key] || DEFAULT_THEME[key];
    if (base) return applyColorMod(base, scheme);
  }
  const sys = getFirstLocalChild(fillParent, 'sysClr');
  if (sys) {
    const last = sys.getAttribute('lastClr');
    if (last && /^[0-9a-fA-F]{6}$/.test(last)) return `#${last}`;
  }
  return undefined;
}

function extractGradientFromFill(gradFill: Element | null, theme: PptxThemeColors): [string, string] | undefined {
  if (!gradFill) return undefined;
  const gsLst = getFirstLocalChild(gradFill, 'gsLst');
  if (!gsLst) return undefined;
  const stops = getLocalChildren(gsLst, 'gs');
  if (stops.length < 2) return undefined;
  const c1 = extractColorFromFill(stops[0], theme);
  const c2 = extractColorFromFill(stops[stops.length - 1], theme);
  if (c1 && c2) return [c1, c2];
  return undefined;
}

function parseThemeColors(xmlText: string | null): PptxThemeColors {
  const theme: PptxThemeColors = { ...DEFAULT_THEME };
  if (!xmlText) return theme;
  try {
    const doc = parseXml(xmlText);
    const clrScheme = getElementsByLocalName(doc, 'clrScheme')[0];
    if (!clrScheme) return theme;
    for (let i = 0; i < clrScheme.childNodes.length; i++) {
      const node = clrScheme.childNodes[i];
      if (node.nodeType !== 1) continue;
      const el = node as Element;
      const color = extractColorFromFill(el, theme);
      if (color) {
        theme[el.localName] = color;
      }
    }
    theme.tx1 = theme.dk1 || DEFAULT_THEME.tx1;
    theme.bg1 = theme.lt1 || DEFAULT_THEME.bg1;
    theme.tx2 = theme.dk2 || DEFAULT_THEME.tx2;
    theme.bg2 = theme.lt2 || DEFAULT_THEME.bg2;
  } catch {
    // Keep default theme colors
  }
  return theme;
}

function parseThemeFonts(themeXml: string | null): PptxThemeFonts {
  const defaults: PptxThemeFonts = {
    majorFont: 'Calibri',
    minorFont: 'Calibri',
  };
  if (!themeXml) return defaults;
  try {
    const doc = parseXml(themeXml);
    const fontScheme = getElementsByLocalName(doc, 'fontScheme')[0];
    if (!fontScheme) return defaults;
    const major = getFirstLocalChild(fontScheme, 'majorFont');
    const minor = getFirstLocalChild(fontScheme, 'minorFont');
    const majorLatin = getFirstLocalChild(major, 'latin')?.getAttribute('typeface')?.trim();
    const minorLatin = getFirstLocalChild(minor, 'latin')?.getAttribute('typeface')?.trim();
    return {
      majorFont: majorLatin || defaults.majorFont,
      minorFont: minorLatin || defaults.minorFont,
    };
  } catch {
    return defaults;
  }
}

function resolvePptxTypeface(
  rawTypeface: string | null | undefined,
  themeFonts: PptxThemeFonts,
  isTitle: boolean
): string {
  const tf = (rawTypeface || '').trim();
  if (!tf) return isTitle ? themeFonts.majorFont : themeFonts.minorFont;
  if (tf.startsWith('+mj')) return themeFonts.majorFont;
  if (tf.startsWith('+mn')) return themeFonts.minorFont;
  return tf;
}

function extractRunTypeface(
  rPr: Element | null | undefined,
  fallbackTypeface: string,
  themeFonts: PptxThemeFonts,
  isTitle: boolean
): string {
  if (!rPr) return fallbackTypeface;
  const latin = getFirstLocalChild(rPr, 'latin')?.getAttribute('typeface');
  const ea = getFirstLocalChild(rPr, 'ea')?.getAttribute('typeface');
  const cs = getFirstLocalChild(rPr, 'cs')?.getAttribute('typeface');
  const picked = latin || ea || cs;
  if (!picked) return fallbackTypeface;
  return resolvePptxTypeface(picked, themeFonts, isTitle);
}

async function parseRels(zip: JSZip, relsPath: string): Promise<Map<string, { target: string; type: string }>> {
  const map = new Map<string, { target: string; type: string }>();
  const file = zip.file(relsPath);
  if (!file) return map;
  try {
    const xml = parseXml(await file.async('string'));
    const rels = getElementsByLocalName(xml, 'Relationship');
    for (const r of rels) {
      const id = r.getAttribute('Id');
      const target = r.getAttribute('Target');
      const type = r.getAttribute('Type') || '';
      if (id && target) map.set(id, { target, type });
    }
  } catch {
    // Ignore malformed rels
  }
  return map;
}

function parseXfrmBox(
  xfrm: Element | null,
  slideW: number,
  slideH: number,
  parentXfrm?: {
    offX: number;
    offY: number;
    extX: number;
    extY: number;
    chOffX: number;
    chOffY: number;
    chExtX: number;
    chExtY: number;
  }
): PptxBox | null {
  if (!xfrm) return null;
  const off = getFirstLocalChild(xfrm, 'off');
  const ext = getFirstLocalChild(xfrm, 'ext');
  if (!off || !ext) return null;

  let x = Number(off.getAttribute('x') || 0);
  let y = Number(off.getAttribute('y') || 0);
  let w = Number(ext.getAttribute('cx') || 0);
  let h = Number(ext.getAttribute('cy') || 0);
  if (w <= 0 || h <= 0) return null;

  if (parentXfrm && parentXfrm.chExtX > 0 && parentXfrm.chExtY > 0) {
    const sx = parentXfrm.extX / parentXfrm.chExtX;
    const sy = parentXfrm.extY / parentXfrm.chExtY;
    x = parentXfrm.offX + (x - parentXfrm.chOffX) * sx;
    y = parentXfrm.offY + (y - parentXfrm.chOffY) * sy;
    w = w * sx;
    h = h * sy;
  }

  const rotAttr = xfrm.getAttribute('rot');
  const rotDeg = rotAttr ? Number(rotAttr) / 60000 : 0;

  return {
    x: x / slideW,
    y: y / slideH,
    w: w / slideW,
    h: h / slideH,
    rotDeg,
  };
}

function isDarkHex(hex: string): boolean {
  const c = hex.replace('#', '');
  if (c.length !== 6) return false;
  const r = parseInt(c.slice(0, 2), 16);
  const g = parseInt(c.slice(2, 4), 16);
  const b = parseInt(c.slice(4, 6), 16);
  return 0.299 * r + 0.587 * g + 0.114 * b < 130;
}

function parseParagraphs(
  txBody: Element | null,
  theme: PptxThemeColors,
  themeFonts: PptxThemeFonts,
  defaultColor: string,
  defaultFontSizePt: number,
  isTitlePlaceholder: boolean
): { valign: 'top' | 'middle' | 'bottom'; paragraphs: PptxParagraph[] } {
  if (!txBody) return { valign: 'top', paragraphs: [] };
  const bodyPr = getFirstLocalChild(txBody, 'bodyPr');
  const anchorAttr = bodyPr?.getAttribute('anchor');
  const valign: 'top' | 'middle' | 'bottom' =
    anchorAttr === 'ctr' ? 'middle' : anchorAttr === 'b' ? 'bottom' : 'top';

  const baseFont = isTitlePlaceholder ? themeFonts.majorFont : themeFonts.minorFont;
  const pNodes = getLocalChildren(txBody, 'p');
  const paragraphs: PptxParagraph[] = [];
  let autoNumCounter = 1;

  for (const p of pNodes) {
    const pPr = getFirstLocalChild(p, 'pPr');
    const defRPr = getFirstLocalChild(pPr, 'defRPr');
    const paraFont = extractRunTypeface(defRPr, baseFont, themeFonts, isTitlePlaceholder);
    const algn = pPr?.getAttribute('algn');
    const align: 'left' | 'center' | 'right' =
      algn === 'ctr' ? 'center' : algn === 'r' ? 'right' : isTitlePlaceholder && !algn ? 'left' : 'left';

    let bullet = '';
    if (pPr) {
      const buNone = getFirstLocalChild(pPr, 'buNone');
      if (!buNone) {
        const buChar = getFirstLocalChild(pPr, 'buChar');
        const buAutoNum = getFirstLocalChild(pPr, 'buAutoNum');
        if (buChar) {
          bullet = `${buChar.getAttribute('char') || '•'} `;
        } else if (buAutoNum) {
          bullet = `${autoNumCounter++}. `;
        }
      }
    }

    const spcAft = getFirstLocalChild(pPr, 'spcAft');
    const spcPts = getFirstLocalChild(spcAft, 'spcPts');
    const spaceAfterPt = spcPts ? Number(spcPts.getAttribute('val') || 400) / 100 : 5;

    const runs: PptxTextRun[] = [];
    for (let i = 0; i < p.childNodes.length; i++) {
      const child = p.childNodes[i];
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      if (el.localName === 'br') {
        runs.push({
          text: '\n',
          fontSizePt: defaultFontSizePt,
          bold: false,
          italic: false,
          color: defaultColor,
          fontFamily: paraFont,
        });
        continue;
      }
      if (el.localName !== 'r' && el.localName !== 'fld') continue;
      const tEl = getFirstLocalChild(el, 't');
      const text = tEl?.textContent ?? '';
      if (!text) continue;

      const rPr = getFirstLocalChild(el, 'rPr');
      const szAttr = rPr?.getAttribute('sz') || defRPr?.getAttribute('sz');
      const fontSizePt = szAttr ? Math.max(8, Math.min(96, Number(szAttr) / 100)) : defaultFontSizePt;
      const bold = rPr?.getAttribute('b') === '1' || rPr?.getAttribute('b') === 'true' || isTitlePlaceholder;
      const italic = rPr?.getAttribute('i') === '1' || rPr?.getAttribute('i') === 'true';
      const solidFill = getFirstLocalChild(rPr, 'solidFill') || getFirstLocalChild(defRPr, 'solidFill');
      const color = extractColorFromFill(solidFill, theme) || defaultColor;
      const fontFamily = extractRunTypeface(rPr, paraFont, themeFonts, isTitlePlaceholder);

      runs.push({ text, fontSizePt, bold, italic, color, fontFamily });
    }

    if (runs.length > 0) {
      paragraphs.push({ align, bullet, runs, spaceAfterPt });
    }
  }

  return { valign, paragraphs };
}

function getFallbackPlaceholderBox(phType: string | null, indexOnSlide: number): PptxBox {
  if (phType === 'ctrTitle') return { x: 0.08, y: 0.24, w: 0.84, h: 0.24 };
  if (phType === 'title') return { x: 0.06, y: 0.05, w: 0.88, h: 0.14 };
  if (phType === 'subTitle') return { x: 0.12, y: 0.52, w: 0.76, h: 0.2 };
  if (phType === 'body' || phType === 'obj') return { x: 0.06, y: 0.22, w: 0.88, h: 0.68 };
  if (phType === 'ftr') return { x: 0.3, y: 0.91, w: 0.4, h: 0.06 };
  if (phType === 'sldNum') return { x: 0.84, y: 0.91, w: 0.12, h: 0.06 };
  if (phType === 'dt') return { x: 0.05, y: 0.91, w: 0.22, h: 0.06 };
  // Generic non-overlapping vertical slot fallback
  const y = Math.min(0.75, 0.1 + indexOnSlide * 0.14);
  return { x: 0.06, y, w: 0.88, h: 0.2 };
}

async function parseLegacyBinaryPpt(blob: Blob): Promise<ParsedPresentation> {
  const buf = await blob.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const extractedLines: string[] = [];

  // Scan UTF-16LE readable runs (PowerPoint 97-2003 TextCharsAtom stores UTF-16LE Vietnamese text!)
  let current = '';
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    const code = bytes[i] | (bytes[i + 1] << 8);
    const isReadable =
      (code >= 0x20 && code <= 0x7e) ||
      (code >= 0x00c0 && code <= 0x024f) ||
      (code >= 0x1e00 && code <= 0x1eff) ||
      code === 0x0a ||
      code === 0x0d ||
      code === 0x09;
    if (isReadable) {
      current += code === 0x0d ? '\n' : String.fromCharCode(code);
    } else {
      const trimmed = current.replace(/\s+/g, ' ').trim();
      if (trimmed.length >= 6 && /[A-Za-zÀ-ỹ0-9]{3,}/.test(trimmed)) {
        if (
          !/^(PowerPoint|Microsoft|Times New Roman|Arial|Calibri|Tahoma|Cambria|Wingdings|Root Entry|Current User|Pictures)/i.test(
            trimmed
          )
        ) {
          extractedLines.push(trimmed);
        }
      }
      current = '';
    }
  }

  // Deduplicate consecutive identical strings
  const uniqueLines: string[] = [];
  for (const line of extractedLines) {
    if (uniqueLines[uniqueLines.length - 1] !== line) {
      uniqueLines.push(line);
    }
  }

  const linesPerSlide = 8;
  const slides: PptxSlideModel[] = [];
  const totalChunks = Math.max(1, Math.ceil(uniqueLines.length / linesPerSlide));

  for (let i = 0; i < totalChunks; i++) {
    const chunk = uniqueLines.slice(i * linesPerSlide, (i + 1) * linesPerSlide);
    const bodyText =
      chunk.length > 0
        ? chunk
        : [
            'Tệp .ppt này thuộc định dạng PowerPoint nhị phân cũ (Office 97–2003).',
            'Để hiển thị trọn vẹn bố cục, hình ảnh và đồ họa gốc, bạn hãy lưu tệp sang định dạng .PPTX hoặc .PDF rồi mở lại trong PandaPDF.',
          ];

    slides.push({
      slideNumber: i + 1,
      backgroundColor: '#FFFFFF',
      isLegacyFallback: true,
      elements: [
        {
          kind: 'shape',
          box: { x: 0.05, y: 0.06, w: 0.9, h: 0.13 },
          preset: 'roundRect',
          fillColor: '#E6F4EC',
          valign: 'middle',
          paragraphs: [
            {
              align: 'left',
              bullet: '',
              spaceAfterPt: 2,
              runs: [
                {
                  text: `Trang nội dung ${i + 1} (Định dạng .PPT cũ — Chế độ đọc nhanh văn bản)`,
                  fontSizePt: 18,
                  bold: true,
                  italic: false,
                  color: '#246A47',
                },
              ],
            },
          ],
        },
        {
          kind: 'shape',
          box: { x: 0.05, y: 0.23, w: 0.9, h: 0.7 },
          preset: 'rect',
          valign: 'top',
          paragraphs: bodyText.map((txt) => ({
            align: 'left' as const,
            bullet: chunk.length > 0 ? '• ' : '',
            spaceAfterPt: 10,
            runs: [
              {
                text: txt,
                fontSizePt: 17,
                bold: false,
                italic: false,
                color: '#1C2420',
              },
            ],
          })),
        },
      ],
    });
  }

  return {
    format: 'ppt-legacy',
    slideWidthEmu: 12192000,
    slideHeightEmu: 6858000,
    aspectRatio: 16 / 9,
    slideCount: slides.length,
    slides,
    mediaUrls: new Map(),
    revokeMedia: () => {},
    legacyNotice:
      'Tệp .ppt cũ (Office 97–2003) đang hiển thị ở chế độ đọc nhanh văn bản. Để xem đầy đủ hình ảnh & bố cục gốc, hãy chuyển tệp sang .pptx hoặc .pdf.',
  };
}

export function isPresentationFilename(name: string): boolean {
  return /\.(pptx|ppt)$/i.test(name);
}

export async function parsePresentationBlob(blob: Blob, filename = ''): Promise<ParsedPresentation> {
  // Check ZIP magic header ("PK\x03\x04")
  const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
  const isZip = head[0] === 0x50 && head[1] === 0x4b;

  if (!isZip) {
    if (/\.ppt$/i.test(filename) || (head[0] === 0xd0 && head[1] === 0xcf)) {
      return parseLegacyBinaryPpt(blob);
    }
    throw new Error('Tệp PowerPoint không hợp lệ hoặc bị hỏng.');
  }

  const zip = await JSZip.loadAsync(blob);

  // 1. Parse theme colors & theme fontScheme
  const themeFile = zip.file('ppt/theme/theme1.xml');
  const themeXmlText = themeFile ? await themeFile.async('string') : null;
  const theme = parseThemeColors(themeXmlText);
  const themeFonts = parseThemeFonts(themeXmlText);

  // 2. Parse presentation.xml for exact slide size (16:9 / 4:3 / custom) & exact slide order
  let slideW = 12192000; // Default 16:9 widescreen
  let slideH = 6858000;
  let slidePaths: string[] = [];

  const presFile = zip.file('ppt/presentation.xml');
  const presRels = await parseRels(zip, 'ppt/_rels/presentation.xml.rels');

  if (presFile) {
    const presDoc = parseXml(await presFile.async('string'));
    const sldSz = getElementsByLocalName(presDoc, 'sldSz')[0];
    if (sldSz) {
      const cx = Number(sldSz.getAttribute('cx') || 0);
      const cy = Number(sldSz.getAttribute('cy') || 0);
      if (cx > 0 && cy > 0) {
        slideW = cx;
        slideH = cy;
      }
    }

    const sldIds = getElementsByLocalName(presDoc, 'sldId');
    for (const sldId of sldIds) {
      const rId =
        sldId.getAttribute('r:id') ||
        sldId.getAttributeNS(
          'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
          'id'
        );
      if (rId && presRels.has(rId)) {
        slidePaths.push(resolveZipPath('ppt', presRels.get(rId)!.target));
      }
    }
  }

  if (slidePaths.length === 0) {
    slidePaths = Object.keys(zip.files)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = Number(a.match(/slide(\d+)\.xml/i)?.[1] || 0);
        const nb = Number(b.match(/slide(\d+)\.xml/i)?.[1] || 0);
        return na - nb;
      });
  }

  if (slidePaths.length === 0) {
    throw new Error('Không tìm thấy trang trình chiếu (slide) nào trong tệp PPTX.');
  }

  // 3. Extract all media assets as Object URLs lazily/upfront
  const mediaUrls = new Map<string, string>();
  const mediaKeys = Object.keys(zip.files).filter(
    (k) => k.startsWith('ppt/media/') && !zip.files[k].dir
  );
  await Promise.all(
    mediaKeys.map(async (key) => {
      try {
        const ext = key.split('.').pop()?.toLowerCase() || '';
        const mime =
          ext === 'png'
            ? 'image/png'
            : ext === 'gif'
            ? 'image/gif'
            : ext === 'webp'
            ? 'image/webp'
            : ext === 'svg'
            ? 'image/svg+xml'
            : 'image/jpeg';
        const data = await zip.files[key].async('arraybuffer');
        const url = URL.createObjectURL(new Blob([data], { type: mime }));
        mediaUrls.set(key, url);
      } catch {
        // Skip unsupported media formats (e.g. wmf/emf)
      }
    })
  );

  // Cache layout placeholder boxes + master/layout background
  const layoutCache = new Map<
    string,
    {
      bgColor?: string;
      bgGradient?: [string, string];
      bgMedia?: string;
      placeholders: Map<string, PptxBox>;
    }
  >();

  const loadLayoutInfo = async (layoutPath: string) => {
    if (layoutCache.has(layoutPath)) return layoutCache.get(layoutPath)!;
    const info = {
      bgColor: undefined as string | undefined,
      bgGradient: undefined as [string, string] | undefined,
      bgMedia: undefined as string | undefined,
      placeholders: new Map<string, PptxBox>(),
    };

    const file = zip.file(layoutPath);
    if (file) {
      const doc = parseXml(await file.async('string'));
      const baseDir = layoutPath.split('/').slice(0, -1).join('/');
      const relsPath = `${baseDir}/_rels/${layoutPath.split('/').pop()}.rels`;
      const rels = await parseRels(zip, relsPath);

      // Background on layout
      const bgPr = getElementsByLocalName(doc, 'bgPr')[0];
      if (bgPr) {
        const solid = getFirstLocalChild(bgPr, 'solidFill');
        const grad = getFirstLocalChild(bgPr, 'gradFill');
        const blipFill = getFirstLocalChild(bgPr, 'blipFill');
        if (solid) info.bgColor = extractColorFromFill(solid, theme);
        if (grad) info.bgGradient = extractGradientFromFill(grad, theme);
        const blip = getFirstLocalChild(blipFill, 'blip');
        const embed =
          blip?.getAttribute('r:embed') ||
          blip?.getAttributeNS(
            'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
            'embed'
          );
        if (embed && rels.has(embed)) {
          info.bgMedia = resolveZipPath(baseDir, rels.get(embed)!.target);
        }
      }

      // Inherit from master if layout has no bg
      if (!info.bgColor && !info.bgGradient && !info.bgMedia) {
        for (const rel of rels.values()) {
          if (rel.type.includes('slideMaster')) {
            const masterPath = resolveZipPath(baseDir, rel.target);
            const masterFile = zip.file(masterPath);
            if (masterFile) {
              const masterDoc = parseXml(await masterFile.async('string'));
              const mBgPr = getElementsByLocalName(masterDoc, 'bgPr')[0];
              if (mBgPr) {
                const solid = getFirstLocalChild(mBgPr, 'solidFill');
                const grad = getFirstLocalChild(mBgPr, 'gradFill');
                if (solid) info.bgColor = extractColorFromFill(solid, theme);
                if (grad) info.bgGradient = extractGradientFromFill(grad, theme);
              }
            }
            break;
          }
        }
      }

      // Placeholder boxes
      const shapes = getElementsByLocalName(doc, 'sp');
      for (const sp of shapes) {
        const ph = getElementsByLocalName(sp, 'ph')[0];
        if (!ph) continue;
        const key = `${ph.getAttribute('type') || 'obj'}:${ph.getAttribute('idx') || ''}`;
        const typeOnlyKey = ph.getAttribute('type') || 'obj';
        const spPr = getFirstLocalChild(sp, 'spPr');
        const xfrm = getFirstLocalChild(spPr, 'xfrm');
        const box = parseXfrmBox(xfrm, slideW, slideH);
        if (box) {
          info.placeholders.set(key, box);
          if (!info.placeholders.has(typeOnlyKey)) {
            info.placeholders.set(typeOnlyKey, box);
          }
        }
      }
    }

    layoutCache.set(layoutPath, info);
    return info;
  };

  // 4. Parse every slide
  const slides: PptxSlideModel[] = [];
  for (let i = 0; i < slidePaths.length; i++) {
    const slidePath = slidePaths[i];
    const slideFile = zip.file(slidePath);
    if (!slideFile) continue;

    const slideDoc = parseXml(await slideFile.async('string'));
    const baseDir = slidePath.split('/').slice(0, -1).join('/');
    const relsPath = `${baseDir}/_rels/${slidePath.split('/').pop()}.rels`;
    const rels = await parseRels(zip, relsPath);

    // Find linked slideLayout
    let layoutInfo: Awaited<ReturnType<typeof loadLayoutInfo>> | null = null;
    for (const rel of rels.values()) {
      if (rel.type.includes('slideLayout')) {
        layoutInfo = await loadLayoutInfo(resolveZipPath(baseDir, rel.target));
        break;
      }
    }

    // Slide background
    let backgroundColor = layoutInfo?.bgColor || '#FFFFFF';
    let backgroundGradient = layoutInfo?.bgGradient;
    let backgroundMediaPath = layoutInfo?.bgMedia;

    const cSld = getElementsByLocalName(slideDoc, 'cSld')[0];
    const bgEl = getFirstLocalChild(cSld, 'bg');
    const bgPr = getFirstLocalChild(bgEl, 'bgPr');
    if (bgPr) {
      const solid = getFirstLocalChild(bgPr, 'solidFill');
      const grad = getFirstLocalChild(bgPr, 'gradFill');
      const blipFill = getFirstLocalChild(bgPr, 'blipFill');
      if (solid) {
        const c = extractColorFromFill(solid, theme);
        if (c) {
          backgroundColor = c;
          backgroundGradient = undefined;
          backgroundMediaPath = undefined;
        }
      }
      if (grad) {
        const g = extractGradientFromFill(grad, theme);
        if (g) {
          backgroundGradient = g;
          backgroundMediaPath = undefined;
        }
      }
      const blip = getFirstLocalChild(blipFill, 'blip');
      const embed =
        blip?.getAttribute('r:embed') ||
        blip?.getAttributeNS(
          'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
          'embed'
        );
      if (embed && rels.has(embed)) {
        backgroundMediaPath = resolveZipPath(baseDir, rels.get(embed)!.target);
      }
    }

    const slideDefaultTextColor = isDarkHex(backgroundColor) ? '#FFFFFF' : theme.tx1 || '#1C2420';
    const elements: PptxSlideElement[] = [];
    let fallbackIndex = 0;

    const walkTree = (
      container: Element | null,
      parentXfrm?: {
        offX: number;
        offY: number;
        extX: number;
        extY: number;
        chOffX: number;
        chOffY: number;
        chExtX: number;
        chExtY: number;
      }
    ) => {
      if (!container) return;
      for (let k = 0; k < container.childNodes.length; k++) {
        const node = container.childNodes[k];
        if (node.nodeType !== 1) continue;
        const el = node as Element;

        if (el.localName === 'grpSp') {
          const grpSpPr = getFirstLocalChild(el, 'grpSpPr');
          const xfrm = getFirstLocalChild(grpSpPr, 'xfrm');
          const off = getFirstLocalChild(xfrm, 'off');
          const ext = getFirstLocalChild(xfrm, 'ext');
          const chOff = getFirstLocalChild(xfrm, 'chOff');
          const chExt = getFirstLocalChild(xfrm, 'chExt');
          if (off && ext && chOff && chExt) {
            walkTree(el, {
              offX: Number(off.getAttribute('x') || 0),
              offY: Number(off.getAttribute('y') || 0),
              extX: Number(ext.getAttribute('cx') || 1),
              extY: Number(ext.getAttribute('cy') || 1),
              chOffX: Number(chOff.getAttribute('x') || 0),
              chOffY: Number(chOff.getAttribute('y') || 0),
              chExtX: Number(chExt.getAttribute('cx') || 1),
              chExtY: Number(chExt.getAttribute('cy') || 1),
            });
          } else {
            walkTree(el, parentXfrm);
          }
          continue;
        }

        if (el.localName === 'pic') {
          const spPr = getFirstLocalChild(el, 'spPr');
          const xfrm = getFirstLocalChild(spPr, 'xfrm');
          const box = parseXfrmBox(xfrm, slideW, slideH, parentXfrm);
          const blipFill = getFirstLocalChild(el, 'blipFill');
          const blip = getFirstLocalChild(blipFill, 'blip');
          const embed =
            blip?.getAttribute('r:embed') ||
            blip?.getAttributeNS(
              'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
              'embed'
            );
          if (box && embed && rels.has(embed)) {
            const mediaPath = resolveZipPath(baseDir, rels.get(embed)!.target);
            if (mediaUrls.has(mediaPath)) {
              elements.push({ kind: 'image', box, mediaPath });
            }
          }
          continue;
        }

        if (el.localName === 'graphicFrame') {
          const xfrm = getFirstLocalChild(el, 'xfrm');
          const box = parseXfrmBox(xfrm, slideW, slideH, parentXfrm);
          const tbl = getElementsByLocalName(el, 'tbl')[0];
          if (box && tbl) {
            const gridCols = getElementsByLocalName(tbl, 'gridCol');
            const colWidths = gridCols.map((c) => Math.max(1, Number(c.getAttribute('w') || 1)));
            const totalColW = colWidths.reduce((a, b) => a + b, 0) || 1;
            const colFractions = colWidths.map((w) => w / totalColW);

            const trNodes = getLocalChildren(tbl, 'tr');
            const rowHeights = trNodes.map((tr) => Math.max(1, Number(tr.getAttribute('h') || 1)));
            const totalRowH = rowHeights.reduce((a, b) => a + b, 0) || 1;

            const rows = trNodes.map((tr, rIdx) => {
              const tcNodes = getLocalChildren(tr, 'tc');
              const cells = tcNodes.map((tc) => {
                const tcPr = getFirstLocalChild(tc, 'tcPr');
                const solid = getFirstLocalChild(tcPr, 'solidFill');
                const fillColor =
                  extractColorFromFill(solid, theme) || (rIdx === 0 ? '#E6F4EC' : '#FFFFFF');
                const textColor = isDarkHex(fillColor) ? '#FFFFFF' : '#1C2420';
                const txBody = getFirstLocalChild(tc, 'txBody');
                const texts = getElementsByLocalName(txBody, 't')
                  .map((t) => t.textContent || '')
                  .join(' ')
                  .trim();
                const firstRPr = getElementsByLocalName(txBody, 'rPr')[0];
                const cellFont = extractRunTypeface(firstRPr, themeFonts.minorFont, themeFonts, false);
                return {
                  text: texts,
                  fillColor,
                  textColor,
                  fontFamily: cellFont,
                  bold: rIdx === 0,
                  colSpan: Math.max(1, Number(tc.getAttribute('gridSpan') || 1)),
                  rowSpan: Math.max(1, Number(tc.getAttribute('rowSpan') || 1)),
                };
              });
              return {
                heightFraction: rowHeights[rIdx] / totalRowH,
                cells,
              };
            });

            elements.push({
              kind: 'table',
              box,
              colFractions: colFractions.length > 0 ? colFractions : [1],
              rows,
            });
          }
          continue;
        }

        if (el.localName === 'sp') {
          const nvSpPr = getFirstLocalChild(el, 'nvSpPr');
          const ph = getElementsByLocalName(nvSpPr, 'ph')[0];
          const phType = ph?.getAttribute('type') || null;
          const phKey = ph ? `${ph.getAttribute('type') || 'obj'}:${ph.getAttribute('idx') || ''}` : '';

          const spPr = getFirstLocalChild(el, 'spPr');
          const xfrm = getFirstLocalChild(spPr, 'xfrm');
          let box = parseXfrmBox(xfrm, slideW, slideH, parentXfrm);

          if (!box && layoutInfo) {
            box =
              layoutInfo.placeholders.get(phKey) ||
              (phType ? layoutInfo.placeholders.get(phType) : undefined) ||
              null;
          }
          const txBody = getFirstLocalChild(el, 'txBody');
          const hasAnyText = Boolean(txBody && (txBody.textContent || '').trim().length > 0);

          if (!box && hasAnyText) {
            box = getFallbackPlaceholderBox(phType, fallbackIndex++);
          }
          if (!box) continue;

          const prstGeom = getFirstLocalChild(spPr, 'prstGeom');
          const preset = prstGeom?.getAttribute('prst') || 'rect';
          const solidFill = getFirstLocalChild(spPr, 'solidFill');
          const gradFill = getFirstLocalChild(spPr, 'gradFill');
          const fillColor = extractColorFromFill(solidFill, theme);
          const gradientColors = extractGradientFromFill(gradFill, theme);
          const ln = getFirstLocalChild(spPr, 'ln');
          const lnSolid = getFirstLocalChild(ln, 'solidFill');
          const strokeColor = extractColorFromFill(lnSolid, theme);
          const strokeWidthPx = ln?.getAttribute('w')
            ? Math.max(1, Math.min(8, Number(ln.getAttribute('w')) / 12700))
            : strokeColor
            ? 1.5
            : undefined;

          const isTitle = phType === 'title' || phType === 'ctrTitle';
          const isSub = phType === 'subTitle';
          const defaultFontSizePt = isTitle ? 34 : isSub ? 22 : 18;
          const effectiveTextDefault = fillColor
            ? isDarkHex(fillColor)
              ? '#FFFFFF'
              : '#1C2420'
            : slideDefaultTextColor;

          const { valign, paragraphs } = parseParagraphs(
            txBody,
            theme,
            themeFonts,
            effectiveTextDefault,
            defaultFontSizePt,
            isTitle
          );

          if (!fillColor && !gradientColors && !strokeColor && paragraphs.length === 0) {
            continue;
          }

          elements.push({
            kind: 'shape',
            box,
            preset,
            fillColor,
            gradientColors,
            strokeColor,
            strokeWidthPx,
            valign,
            paragraphs,
          });
        }
      }
    };

    const spTree = getElementsByLocalName(cSld, 'spTree')[0];
    walkTree(spTree);

    slides.push({
      slideNumber: i + 1,
      backgroundColor,
      backgroundGradient,
      backgroundMediaPath,
      elements,
    });
  }

  // Kick off background online font prefetch for all fonts used across this presentation
  const allPresFonts: string[] = [themeFonts.majorFont, themeFonts.minorFont];
  for (const sl of slides) {
    for (const el of sl.elements) {
      if (el.kind === 'shape') {
        for (const p of el.paragraphs) {
          for (const r of p.runs) {
            if (r.fontFamily) allPresFonts.push(r.fontFamily);
          }
        }
      } else if (el.kind === 'table') {
        for (const row of el.rows) {
          for (const c of row.cells) {
            if (c.fontFamily) allPresFonts.push(c.fontFamily);
          }
        }
      }
    }
  }
  ensureFontsLoaded(allPresFonts).catch(() => {});

  return {
    format: 'pptx',
    slideWidthEmu: slideW,
    slideHeightEmu: slideH,
    aspectRatio: slideW / slideH,
    slideCount: slides.length,
    slides,
    mediaUrls,
    revokeMedia: () => {
      for (const url of mediaUrls.values()) {
        URL.revokeObjectURL(url);
      }
      mediaUrls.clear();
    },
  };
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export async function renderPresentationSlideToDataUrl(
  pres: ParsedPresentation,
  slideNumber: number,
  targetWidth = 1440
): Promise<string> {
  const slide = pres.slides[slideNumber - 1];
  if (!slide) return '';

  // Ensure every font referenced on this slide is loaded (online or cache) BEFORE painting
  const slideFonts: string[] = [];
  for (const el of slide.elements) {
    if (el.kind === 'shape') {
      for (const p of el.paragraphs) {
        for (const r of p.runs) {
          if (r.fontFamily) slideFonts.push(r.fontFamily);
        }
      }
    } else if (el.kind === 'table') {
      for (const row of el.rows) {
        for (const c of row.cells) {
          if (c.fontFamily) slideFonts.push(c.fontFamily);
        }
      }
    }
  }
  if (slideFonts.length > 0) {
    await ensureFontsLoaded(slideFonts);
  }

  const width = Math.max(640, Math.round(targetWidth));
  const height = Math.max(360, Math.round(width / pres.aspectRatio));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // 1. Background fill / gradient / image
  if (slide.backgroundGradient) {
    const grad = ctx.createLinearGradient(0, 0, width, height);
    grad.addColorStop(0, slide.backgroundGradient[0]);
    grad.addColorStop(1, slide.backgroundGradient[1]);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, width, height);
  } else {
    ctx.fillStyle = slide.backgroundColor || '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
  }

  if (slide.backgroundMediaPath && pres.mediaUrls.has(slide.backgroundMediaPath)) {
    try {
      const bgImg = await loadImageFromUrl(pres.mediaUrls.get(slide.backgroundMediaPath)!);
      ctx.drawImage(bgImg, 0, 0, width, height);
    } catch {
      // Keep solid background
    }
  }

  // Scale factor from PPT points (72pt per inch; 10in widescreen = 720pt width or 13.33in = 960pt)
  const slideWidthPt = pres.slideWidthEmu / 12700;
  const ptToPx = width / Math.max(480, slideWidthPt);

  // 2. Render each element in exact slide Z-order
  for (const el of slide.elements) {
    const x = el.box.x * width;
    const y = el.box.y * height;
    const w = el.box.w * width;
    const h = el.box.h * height;

    ctx.save();
    if (el.box.rotDeg && Math.abs(el.box.rotDeg) > 0.2) {
      ctx.translate(x + w / 2, y + h / 2);
      ctx.rotate((el.box.rotDeg * Math.PI) / 180);
      ctx.translate(-(x + w / 2), -(y + h / 2));
    }

    if (el.kind === 'image') {
      const url = pres.mediaUrls.get(el.mediaPath);
      if (url) {
        try {
          const img = await loadImageFromUrl(url);
          ctx.drawImage(img, x, y, w, h);
        } catch {
          // Skip broken image
        }
      }
      ctx.restore();
      continue;
    }

    if (el.kind === 'table') {
      let curY = y;
      for (const row of el.rows) {
        const rowH = row.heightFraction * h;
        let colCursor = 0;
        for (const cell of row.cells) {
          let cellW = 0;
          for (let s = 0; s < cell.colSpan; s++) {
            cellW += (el.colFractions[colCursor + s] || 0) * w;
          }
          const cellX =
            x +
            el.colFractions.slice(0, colCursor).reduce((sum, f) => sum + f, 0) * w;
          colCursor += cell.colSpan;

          ctx.fillStyle = cell.fillColor || '#FFFFFF';
          ctx.fillRect(cellX, curY, cellW, rowH);
          ctx.strokeStyle = '#CBD5CE';
          ctx.lineWidth = Math.max(1, width / 1200);
          ctx.strokeRect(cellX, curY, cellW, rowH);

          if (cell.text) {
            const fontPx = Math.max(12, Math.min(24, Math.round(13 * ptToPx)));
            ctx.fillStyle = cell.textColor;
            ctx.font = `${cell.bold ? '700' : '500'} ${fontPx}px ${getFontCssStack(cell.fontFamily)}`;
            ctx.textBaseline = 'middle';
            const padX = Math.max(6, width * 0.006);
            const maxW = Math.max(20, cellW - padX * 2);
            let display = cell.text;
            while (display.length > 3 && ctx.measureText(display).width > maxW) {
              display = `${display.slice(0, -2)}…`;
            }
            ctx.fillText(display, cellX + padX, curY + rowH / 2, maxW);
          }
        }
        curY += rowH;
      }
      ctx.restore();
      continue;
    }

    // Shape + Text
    if (el.fillColor || el.gradientColors || el.strokeColor) {
      if (el.preset === 'ellipse') {
        ctx.beginPath();
        ctx.ellipse(x + w / 2, y + h / 2, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
      } else if (el.preset.toLowerCase().includes('round')) {
        drawRoundedRectPath(ctx, x, y, w, h, Math.min(w, h) * 0.14);
      } else {
        ctx.beginPath();
        ctx.rect(x, y, w, h);
      }

      if (el.gradientColors) {
        const g = ctx.createLinearGradient(x, y, x + w, y + h);
        g.addColorStop(0, el.gradientColors[0]);
        g.addColorStop(1, el.gradientColors[1]);
        ctx.fillStyle = g;
        ctx.fill();
      } else if (el.fillColor) {
        ctx.fillStyle = el.fillColor;
        ctx.fill();
      }

      if (el.strokeColor) {
        ctx.strokeStyle = el.strokeColor;
        ctx.lineWidth = (el.strokeWidthPx || 1.5) * (width / 960);
        ctx.stroke();
      }
    }

    if (el.paragraphs.length > 0) {
      const padX = Math.max(8, Math.min(20, w * 0.025));
      const padY = Math.max(6, Math.min(16, h * 0.04));
      const innerW = Math.max(30, w - padX * 2);
      const innerH = Math.max(20, h - padY * 2);

      // Lay out wrapped lines (with gentle auto-fit scale if text overflows box height)
      const layoutLines = (scaleFactor: number) => {
        const lines: {
          text: string;
          font: string;
          color: string;
          lineH: number;
          align: 'left' | 'center' | 'right';
          spaceAfter: number;
        }[] = [];

        for (const p of el.paragraphs) {
          const fullText = `${p.bullet}${p.runs.map((r) => r.text).join('')}`;
          const lead = p.runs[0];
          const fontPx = Math.max(11, Math.round(lead.fontSizePt * ptToPx * scaleFactor));
          const font = `${lead.italic ? 'italic ' : ''}${lead.bold ? '700 ' : '500 '}${fontPx}px ${getFontCssStack(lead.fontFamily)}`;
          ctx.font = font;
          const lineH = fontPx * 1.28;

          const hardLines = fullText.split('\n');
          for (const hl of hardLines) {
            const words = hl.split(/\s+/).filter(Boolean);
            if (words.length === 0) continue;
            let cur = words[0];
            for (let wi = 1; wi < words.length; wi++) {
              const candidate = `${cur} ${words[wi]}`;
              if (ctx.measureText(candidate).width <= innerW) {
                cur = candidate;
              } else {
                lines.push({
                  text: cur,
                  font,
                  color: lead.color,
                  lineH,
                  align: p.align,
                  spaceAfter: 0,
                });
                cur = words[wi];
              }
            }
            lines.push({
              text: cur,
              font,
              color: lead.color,
              lineH,
              align: p.align,
              spaceAfter: Math.round(p.spaceAfterPt * ptToPx * 0.7 * scaleFactor),
            });
          }
        }
        return lines;
      };

      let scale = 1;
      let lines = layoutLines(scale);
      let totalH = lines.reduce((sum, l) => sum + l.lineH + l.spaceAfter, 0);
      while (totalH > innerH * 1.04 && scale > 0.58) {
        scale -= 0.08;
        lines = layoutLines(scale);
        totalH = lines.reduce((sum, l) => sum + l.lineH + l.spaceAfter, 0);
      }

      let cursorY =
        el.valign === 'middle'
          ? y + padY + Math.max(0, (innerH - totalH) / 2)
          : el.valign === 'bottom'
          ? y + padY + Math.max(0, innerH - totalH)
          : y + padY;

      ctx.textBaseline = 'top';
      for (const line of lines) {
        if (cursorY + line.lineH > y + h + 4) break;
        ctx.font = line.font;
        ctx.fillStyle = line.color;
        let drawX = x + padX;
        if (line.align === 'center') {
          ctx.textAlign = 'center';
          drawX = x + w / 2;
        } else if (line.align === 'right') {
          ctx.textAlign = 'right';
          drawX = x + w - padX;
        } else {
          ctx.textAlign = 'left';
        }
        ctx.fillText(line.text, drawX, cursorY, innerW);
        cursorY += line.lineH + line.spaceAfter;
      }
      ctx.textAlign = 'left';
    }

    ctx.restore();
  }

  return canvas.toDataURL('image/jpeg', 0.92);
}

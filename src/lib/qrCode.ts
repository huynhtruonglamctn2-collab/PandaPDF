/**
 * Self-contained ISO/IEC 18004 QR Code Generator (Byte Mode, Error Correction Level M, Versions 1..10).
 * Zero external dependencies, 100% offline-ready for PWA & standalone HTML.
 * Supports up to 213 UTF-8 bytes — plenty for PandaPDF deep-link QR URLs (~70 bytes = Version 4).
 */

export interface QrMatrix {
  size: number;
  modules: boolean[][];
}

// Capacity in bytes for Error Correction Level M (Versions 1..10)
const VERSION_CAP_M = [0, 14, 26, 42, 62, 84, 106, 122, 152, 180, 213];

// Total codewords, EC codewords per block, and block counts for Level M (Versions 1..10)
// [totalCodewords, ecPerBlock, g1Blocks, g1DataCw, g2Blocks, g2DataCw]
const EC_TABLE_M: [number, number, number, number, number, number][] = [
  [0, 0, 0, 0, 0, 0],
  [26, 10, 1, 16, 0, 0], // V1
  [44, 16, 1, 28, 0, 0], // V2
  [70, 26, 1, 44, 0, 0], // V3
  [100, 18, 2, 32, 0, 0], // V4
  [134, 24, 2, 43, 0, 0], // V5
  [172, 16, 4, 27, 0, 0], // V6
  [196, 18, 4, 31, 0, 0], // V7
  [242, 22, 2, 38, 2, 39], // V8
  [292, 22, 3, 36, 2, 37], // V9
  [346, 26, 4, 43, 1, 44], // V10
];

// Alignment pattern center coordinates for Versions 1..10
const ALIGNMENT_POS: number[][] = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
];

// Precomputed Version Information 18-bit BCH codes for Versions 7..10
const VERSION_INFO_BITS: Record<number, number> = {
  7: 0x07c94,
  8: 0x085bc,
  9: 0x09a99,
  10: 0x0a4d3,
};

// GF(256) log/exp tables with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function computeFormatBits(ecLevelBits: number, mask: number): number {
  // Level M = 0b00
  const data = (ecLevelBits << 3) | mask;
  let rem = data << 10;
  for (let i = 4; i >= 0; i--) {
    if (rem & (1 << (i + 10))) {
      rem ^= 0x537 << i;
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function evalMaskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function computePenalty(m: boolean[][], size: number): number {
  let penalty = 0;
  // Rule 1: Runs of 5+ identical modules in rows/cols
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (m[r][c] === m[r][c - 1]) {
        run++;
        if (run === 5) penalty += 3;
        else if (run > 5) penalty += 1;
      } else {
        run = 1;
      }
    }
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (m[r][c] === m[r - 1][c]) {
        run++;
        if (run === 5) penalty += 3;
        else if (run > 5) penalty += 1;
      } else {
        run = 1;
      }
    }
  }
  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }
  // Rule 4: Dark/light balance
  let dark = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) if (m[r][c]) dark++;
  }
  const pct = (dark * 100) / (size * size);
  penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return penalty;
}

export function generateQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= 10 && bytes.length > VERSION_CAP_M[version]) {
    version++;
  }
  if (version > 10) {
    throw new Error('QR payload exceeds supported length (213 bytes)');
  }

  const [, ecPerBlock, g1Blocks, g1DataCw, g2Blocks, g2DataCw] = EC_TABLE_M[version];
  const totalDataCw = g1Blocks * g1DataCw + g2Blocks * g2DataCw;

  // Build data bit stream: Mode(0100) + Length(8 bits for V1..V9, 16 bits for V10) + Payload + Terminator
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version >= 10 ? 16 : 8);
  for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);

  const totalDataBits = totalDataCw * 8;
  const termLen = Math.min(4, totalDataBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = new Uint8Array(totalDataCw);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k];
    dataCw[i] = b;
  }
  let padIdx = bits.length / 8;
  let toggle = true;
  while (padIdx < totalDataCw) {
    dataCw[padIdx++] = toggle ? 0xec : 0x11;
    toggle = !toggle;
  }

  // Split into RS blocks and compute EC codewords
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < g1Blocks; b++) {
    const slice = dataCw.subarray(offset, offset + g1DataCw);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeRemainder(slice, ecPerBlock));
    offset += g1DataCw;
  }
  for (let b = 0; b < g2Blocks; b++) {
    const slice = dataCw.subarray(offset, offset + g2DataCw);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeRemainder(slice, ecPerBlock));
    offset += g2DataCw;
  }

  // Interleave data codewords, then EC codewords
  const finalCw: number[] = [];
  const maxDataLen = Math.max(g1DataCw, g2DataCw);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) finalCw.push(blk[i]);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) {
      finalCw.push(blk[i]);
    }
  }

  const size = version * 4 + 17;
  const baseModules: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const isFunction: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    baseModules[r][c] = dark;
    isFunction[r][c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (tr: number, tc: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = tr + dr;
        const c = tc + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inBorder = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        setFunc(r, c, !inBorder && dist !== 2);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const alignCoords = ALIGNMENT_POS[version];
  for (const ar of alignCoords) {
    for (const ac of alignCoords) {
      if (isFunction[ar][ac]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFunc(ar + dr, ac + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Reserve format info areas & dark module
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = size - 8; i < size; i++) {
    setFunc(8, i, false);
    setFunc(i, 8, false);
  }
  setFunc(size - 8, 8, true);

  // Version info (V7..V10)
  if (version >= 7) {
    const vBits = VERSION_INFO_BITS[version];
    for (let i = 0; i < 18; i++) {
      const bit = Boolean((vBits >>> i) & 1);
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place final codeword bits in standard zigzag upward/downward columns
  const allBits: boolean[] = [];
  for (const cw of finalCw) {
    for (let b = 7; b >= 0; b--) allBits.push(Boolean((cw >>> b) & 1));
  }

  let bitIdx = 0;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col--; // skip timing column
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!isFunction[r][c]) {
          baseModules[r][c] = bitIdx < allBits.length ? allBits[bitIdx++] : false;
        }
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 masks and select the lowest-penalty pattern
  let bestMask = 0;
  let bestPenalty = Infinity;
  let bestModules = baseModules;

  for (let mask = 0; mask < 8; mask++) {
    const cand = baseModules.map((row, r) =>
      row.map((val, c) => (isFunction[r][c] ? val : evalMaskBit(mask, r, c) ? !val : val))
    );

    // Stamp format bits (EC Level M = 0b00)
    const fmt = computeFormatBits(0b00, mask);
    for (let i = 0; i <= 5; i++) cand[8][i] = Boolean((fmt >>> (14 - i)) & 1);
    cand[8][7] = Boolean((fmt >>> 8) & 1);
    cand[8][8] = Boolean((fmt >>> 7) & 1);
    cand[7][8] = Boolean((fmt >>> 6) & 1);
    for (let i = 9; i < 15; i++) cand[14 - i][8] = Boolean((fmt >>> (14 - i)) & 1);

    for (let i = 0; i < 8; i++) cand[8][size - 1 - i] = Boolean((fmt >>> i) & 1);
    for (let i = 0; i < 7; i++) cand[size - 1 - i][8] = Boolean((fmt >>> (14 - i)) & 1);
    cand[size - 8][8] = true;

    const pen = computePenalty(cand, size);
    if (pen < bestPenalty) {
      bestPenalty = pen;
      bestMask = mask;
      bestModules = cand;
    }
  }

  void bestMask;
  return { size, modules: bestModules };
}

/**
 * Generates an inline SVG path string representing all dark modules (with 4-module quiet zone)
 * so React can render a razor-sharp QR code at any DPI with a single <path> element.
 */
export function generateQrSvgPath(text: string): { viewBoxSize: number; pathD: string } {
  const { size, modules } = generateQrMatrix(text);
  const quiet = 4;
  const viewBoxSize = size + quiet * 2;
  const parts: string[] = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) {
        parts.push(`M${c + quiet},${r + quiet}h1v1h-1z`);
      }
    }
  }
  return { viewBoxSize, pathD: parts.join('') };
}

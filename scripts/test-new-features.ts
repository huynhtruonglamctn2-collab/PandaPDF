import JSZip from 'jszip';
import {
  buildCsvBlob,
  buildTsvText,
  buildXlsxBlob,
  detectTableGridLinesRgba,
  parseExcelNumericCell,
  reconstructTableFromWords,
} from '../src/lib/tableToExcel';
import {
  analyzeOcrTextForDocument,
  findOcrMatchSnippet,
  normalizeVietnamese,
} from '../src/lib/smartNaming';

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

async function runTests() {
  console.log('========================================================================');
  console.log('  PANDAPDF 6-FEATURE UPGRADE — AUTOMATED VERIFICATION SUITE');
  console.log('========================================================================');

  // 1) Table Grid-Line Detection on synthetic warehouse voucher RGBA
  const w = 600;
  const h = 400;
  const rgba = new Uint8ClampedArray(w * h * 4);
  rgba.fill(255);
  const vLines = [40, 110, 360, 440, 560];
  const hLines = [50, 100, 150, 200, 250, 300];
  for (const x of vLines) {
    for (let y = 50; y <= 300; y++) {
      for (let dx = -1; dx <= 1; dx++) {
        const p = (y * w + (x + dx)) * 4;
        rgba[p] = rgba[p + 1] = rgba[p + 2] = 28;
      }
    }
  }
  for (const y of hLines) {
    for (let x = 40; x <= 560; x++) {
      for (let dy = -1; dy <= 1; dy++) {
        const p = ((y + dy) * w + x) * 4;
        rgba[p] = rgba[p + 1] = rgba[p + 2] = 28;
      }
    }
  }
  const grid = detectTableGridLinesRgba(rgba, w, h);
  assert(grid.colDividers.length === 5, `Expected 5 vertical grid dividers, got ${grid.colDividers.length}`);
  assert(grid.rowDividers.length === 6, `Expected 6 horizontal grid dividers, got ${grid.rowDividers.length}`);
  console.log(`[PASS] Table Grid Detector: ${grid.colDividers.length} vertical & ${grid.rowDividers.length} horizontal lines locked`);

  // 2) Table Reconstruction (Bordered + Borderless)
  const words = [
    { text: 'STT', x0: 55, y0: 66, x1: 90, y1: 86 },
    { text: 'Tên', x0: 125, y0: 66, x1: 165, y1: 86 },
    { text: 'vật', x0: 172, y0: 66, x1: 205, y1: 86 },
    { text: 'tư', x0: 212, y0: 66, x1: 235, y1: 86 },
    { text: 'ĐVT', x0: 375, y0: 66, x1: 420, y1: 86 },
    { text: 'SL', x0: 480, y0: 66, x1: 515, y1: 86 },
    { text: '11', x0: 60, y0: 116, x1: 85, y1: 136 },
    { text: 'Mặt', x0: 125, y0: 116, x1: 165, y1: 136 },
    { text: 'bích', x0: 172, y0: 116, x1: 212, y1: 136 },
    { text: 'HDPE', x0: 220, y0: 116, x1: 280, y1: 136 },
    { text: 'Cái', x0: 378, y0: 116, x1: 416, y1: 136 },
    { text: '2,00', x0: 478, y0: 116, x1: 525, y1: 136 },
  ];
  const bordered = reconstructTableFromWords(words, w, h, grid);
  assert(bordered.usedGrid, 'Should use detected grid lines');
  assert(bordered.rows.length === 2 && bordered.rows[1][1] === 'Mặt bích HDPE' && bordered.rows[1][3] === '2,00', 'Bordered cell mismatch');

  const borderless = reconstructTableFromWords(words, w, h);
  assert(borderless.rows.length === 2 && borderless.rows[1].length >= 4, 'Borderless whitespace column clustering failed');
  console.log(`[PASS] Table Reconstruction: bordered (${bordered.rows.length}x${bordered.rows[0].length}) & borderless (${borderless.rows.length}x${borderless.rows[0].length})`);

  // 3) Numeric parsing + Genuine OOXML .xlsx / UTF-8 CSV / Google Sheets TSV
  assert(parseExcelNumericCell('2,00') === 2, 'Vietnamese decimal 2,00 failed');
  assert(parseExcelNumericCell('1.250.000,50') === 1250000.5, 'Vietnamese thousands 1.250.000,50 failed');
  assert(parseExcelNumericCell('0912345678') === null, 'Leading-zero phone number must remain text');

  const xlsxBlob = await buildXlsxBlob(bordered.rows, { sheetName: 'PhieuXuatKho', hasHeaderRow: true });
  const zip = await JSZip.loadAsync(await xlsxBlob.arrayBuffer());
  const sheetXml = await zip.file('xl/worksheets/sheet1.xml')?.async('string');
  assert(Boolean(sheetXml && sheetXml.includes('Mặt bích HDPE') && sheetXml.includes('<v>2</v>')), 'OOXML sheet1.xml invalid');

  const csvText = await buildCsvBlob(bordered.rows).text();
  assert(csvText.includes('Mặt bích HDPE') && csvText.includes('"2,00"'), 'UTF-8 CSV export mismatch');
  const tsvText = buildTsvText(bordered.rows);
  assert(tsvText.includes('11\tMặt bích HDPE\tCái\t2,00'), 'Google Sheets TSV mismatch');
  console.log(`[PASS] Excel OOXML (.xlsx ${xlsxBlob.size}B), UTF-8 CSV & Google Sheets TSV verified`);

  // 4) Smart OCR Naming, Auto-Categorization & Accent-Insensitive Full-Text Search
  const voucherOcr = `CÔNG TY TNHH VẬT TƯ KỸ THUẬT\nPHIẾU XUẤT KHO\nSố: 042\nNgày 30 tháng 12 năm 2026\n11 Mặt bích BU HDPE D110 Cái 2,00`;
  const sugg1 = analyzeOcrTextForDocument(voucherOcr);
  assert(sugg1.suggestedName === 'PhieuXuatKho_042_30-12-2026', `Unexpected name: ${sugg1.suggestedName}`);
  assert(sugg1.suggestedCategory === 'Kho vận', `Unexpected category: ${sugg1.suggestedCategory}`);

  const contractOcr = `CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM\nHỢP ĐỒNG MUA BÁN THIẾT BỊ\nNgày 15/11/2026`;
  const sugg2 = analyzeOcrTextForDocument(contractOcr);
  assert(sugg2.suggestedName === 'HopDong_15-11-2026' && sugg2.suggestedCategory === 'Hợp đồng', `Contract naming failed: ${sugg2.suggestedName}`);

  assert(normalizeVietnamese('Phiếu Xuất Kho Đã Duyệt') === 'phieu xuat kho da duyet', 'Vietnamese normalization failed');
  const snippet = findOcrMatchSnippet(voucherOcr, 'mat bich hdpe');
  assert(Boolean(snippet && snippet.includes('Mặt bích BU HDPE D110')), `Snippet search failed: ${snippet}`);
  console.log(`[PASS] Smart Naming (${sugg1.suggestedName} -> ${sugg1.suggestedCategory}) & Accent-Insensitive Search verified`);

  console.log('\n========================================================================');
  console.log('ALL 6-FEATURE VERIFICATION TESTS PASSED!');
  console.log('========================================================================');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});

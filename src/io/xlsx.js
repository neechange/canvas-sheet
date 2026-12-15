// .xlsx 导入 / 导出（依赖 vendor/xlsx.full.min.js 暴露的全局 XLSX）
import { createSheet, createWorkbook, normalizeMerge } from '../core/model.js';
import { isError, dateToExcelSerial } from '../formula/values.js';
import { pickSaveTarget, writeBlob, downloadBlob, XLSX_MIME } from './save.js';

const INVALID_SHEET_CHARS = /[[\]:*?/\\]/g;

export function sanitizeSheetName(name, fallback = 'Sheet') {
  let out = String(name ?? '').replace(INVALID_SHEET_CHARS, '_').trim();
  if (!out) out = fallback;
  if (out.length > 31) out = out.slice(0, 31);
  return out;
}

export function uniqueName(base, used) {
  let name = base;
  let i = 2;
  while (used.has(name.toLowerCase())) {
    const suffix = ` (${i})`;
    name = `${base.slice(0, 31 - suffix.length)}${suffix}`;
    i += 1;
  }
  used.add(name.toLowerCase());
  return name;
}

// CSV 文本解码：先按严格 UTF-8，失败再按 GB18030（Windows 导出的中文 CSV 常见），
// 最后兜底宽松 UTF-8；顺带去掉 BOM
export function decodeTextBytes(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(data);
  } catch {
    try {
      text = new TextDecoder('gb18030').decode(data);
    } catch {
      text = new TextDecoder('utf-8').decode(data);
    }
  }
  return text.replace(/^\uFEFF/, '');
}

function cellFromXLSX(cell) {
  if (!cell) return null;
  const out = {};
  if (cell.f) {
    out.f = `=${String(cell.f).replace(/_xlfn\./gi, '')}`;
  }
  if (cell.v !== undefined && cell.v !== null) {
    if (cell.v instanceof Date) {
      out.v = dateToExcelSerial(cell.v);
      if (!cell.z || /general/i.test(cell.z)) out.z = 'yyyy-mm-dd';
    } else if (typeof cell.v === 'number' || typeof cell.v === 'boolean' || typeof cell.v === 'string') {
      out.v = cell.v;
    } else {
      out.v = String(cell.v);
    }
  }
  if (cell.z && String(cell.z).toLowerCase() !== 'general') {
    out.z = String(cell.z);
  }
  if (cell.t === 'e') {
    out.v = cell.w || '#ERROR!';
    delete out.f;
  }
  if (out.f === undefined && out.v === undefined) return null;
  return out;
}

export function importWorkbookFromXLSX(XLSX, buffer, fileName = '导入的工作簿', inputType = 'array') {
  // cellStyles / cellNF 让 SheetJS 读取列宽、数字格式等表级信息
  const raw = XLSX.read(buffer, {
    type: inputType,
    cellDates: true,
    cellStyles: true,
    cellNF: true,
    dense: false,
  });
  const used = new Set();
  const sheets = raw.SheetNames.map((rawName) => {
    const name = uniqueName(sanitizeSheetName(rawName), used);
    const ws = raw.Sheets[rawName];
    const sheet = createSheet({ name, rowCount: 200, colCount: 26 });
    if (!ws) return sheet;

    // 合并单元格：SheetJS 的 !merges 是 [{s:{r,c}, e:{r,c}}]，统一转成 {r1,c1,r2,c2}
    for (const merge of ws['!merges'] || []) {
      if (!merge?.s || !merge?.e) continue;
      const { s, e } = merge;
      if (![s.r, s.c, e.r, e.c].every(Number.isFinite)) continue;
      sheet.merges.push(normalizeMerge(s.r, s.c, e.r, e.c));
    }

    let maxRow = -1;
    let maxCol = -1;
    for (const key of Object.keys(ws)) {
      if (key.startsWith('!')) continue;
      const pos = XLSX.utils.decode_cell(key);
      if (pos.r > maxRow) maxRow = pos.r;
      if (pos.c > maxCol) maxCol = pos.c;
    }
    if (maxRow < 0) return sheet;

    sheet.rowCount = Math.min(50000, Math.max(1000, maxRow + 30));
    sheet.colCount = Math.min(500, Math.max(50, maxCol + 3));

    for (let r = 0; r <= maxRow; r += 1) {
      for (let c = 0; c <= maxCol; c += 1) {
        const addr = XLSX.utils.encode_cell({ r, c });
        const source = ws[addr];
        if (!source) continue;
        const converted = cellFromXLSX(source);
        if (converted) sheet.cells.set(`${r},${c}`, converted);
      }
    }

    if (Array.isArray(ws['!cols'])) {
      ws['!cols'].forEach((col, index) => {
        if (!col) return;
        const px = col.wpx ?? (col.wch ? Math.round(col.wch * 7 + 5) : null);
        if (px) sheet.colWidths.set(index, Math.min(400, Math.max(40, px)));
      });
    }
    if (Array.isArray(ws['!rows'])) {
      ws['!rows'].forEach((row, index) => {
        if (!row) return;
        const px = row.hpx ?? (row.hpt ? Math.round(row.hpt * 96 / 72) : null);
        if (px) sheet.rowHeights.set(index, Math.min(200, Math.max(18, px)));
      });
    }
    return sheet;
  });

  const workbookName = String(fileName).replace(/\.xlsx?$/i, '') || '导入的工作簿';
  return createWorkbook({ name: workbookName, sheets });
}

function toXLSXCell(XLSX, value, formula, format) {
  const cell = {};
  if (formula) cell.f = formula.startsWith('=') ? formula.slice(1) : formula;

  // 错误值既可能是本模块的 XLError，也可能是跨包/缓存带来的同形对象（如 {code:'#DIV/0!'}）
  if (isError(value) || (value && typeof value === 'object' && typeof value.code === 'string' && value.code.startsWith('#'))) {
    cell.t = 's';
    cell.v = value.code;
  } else if (value === '' || value === undefined || value === null) {
    if (formula) {
      cell.t = 's';
      cell.v = '';
    } else {
      return null;
    }
  } else if (typeof value === 'number' && Number.isFinite(value)) {
    cell.t = 'n';
    cell.v = value;
  } else if (typeof value === 'boolean') {
    cell.t = 'b';
    cell.v = value;
  } else {
    cell.t = 's';
    cell.v = String(value);
  }
  if (format) cell.z = format;
  return cell;
}

export function buildXLSXWorkbook(XLSX, workbook, engine) {
  const out = XLSX.utils.book_new();
  const used = new Set();

  for (const sheet of workbook.sheets) {
    const ws = {};
    let maxRow = -1;
    let maxCol = -1;
    let hasCell = false;

    for (const [key, cell] of sheet.cells) {
      const [r, c] = key.split(',').map(Number);
      if (r > maxRow) maxRow = r;
      if (c > maxCol) maxCol = c;
      const addr = XLSX.utils.encode_cell({ r, c });

      let value;
      if (cell.f) {
        value = engine.getValue(sheet, r, c);
      } else {
        value = cell.v;
      }
      const converted = toXLSXCell(XLSX, value, cell.f, cell.z);
      if (!converted) continue;
      ws[addr] = converted;
      hasCell = true;
    }

    ws['!ref'] = hasCell
      ? XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxRow, c: maxCol } })
      : 'A1';

    if (sheet.colWidths.size) {
      const cols = [];
      for (const [index, width] of sheet.colWidths) {
        cols[index] = { wpx: Math.round(width) };
      }
      if (cols.length) ws['!cols'] = cols;
    }
    if (sheet.rowHeights.size) {
      const rows = [];
      for (const [index, height] of sheet.rowHeights) {
        rows[index] = { hpx: Math.round(height) };
      }
      if (rows.length) ws['!rows'] = rows;
    }

    const name = uniqueName(sanitizeSheetName(sheet.name), used);
    XLSX.utils.book_append_sheet(out, ws, name);
  }

  return out;
}

export async function downloadXLSX(XLSX, workbook, engine) {
  const fileName = `${sanitizeFileName(workbook.name || 'workbook')}.xlsx`;
  const target = await pickSaveTarget(fileName, { [XLSX_MIME]: ['.xlsx'] });
  if (target.canceled) return { status: 'canceled', fileName };

  const out = buildXLSXWorkbook(XLSX, workbook, engine);
  const data = XLSX.write(out, { type: 'array', compression: true, bookType: 'xlsx' });
  const blob = new Blob([data], { type: XLSX_MIME });

  if (target.handle) {
    const savedName = await writeBlob(target.handle, blob);
    return { status: 'saved', fileName: savedName || fileName };
  }
  return { status: await downloadBlob(blob, fileName), fileName };
}

export function sanitizeFileName(name) {
  return String(name).replace(/[\\/:*?"<>|]/g, '_').slice(0, 80) || 'workbook';
}

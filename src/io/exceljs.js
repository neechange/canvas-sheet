// .xlsx 导入 / 导出（ExcelJS）：完整保留字体、填充、边框、对齐、数字格式、
// 列宽、行高、合并单元格和冻结窗格。
import { createSheet, createWorkbook, normalizeMerge } from '../core/model.js';
import { parseA1, rangeLabel } from '../core/refs.js';
import { argbToCss, cssToArgb, sanitizeStyle } from '../core/style.js';
import { dateToExcelSerial, isError } from '../formula/values.js';
import { pickSaveTarget, writeBlob, downloadBlob, XLSX_MIME } from './save.js';
import { sanitizeFileName, sanitizeSheetName, uniqueName } from './xlsx.js';

function parseAddressRange(text) {
  const [left, right] = String(text).split(':');
  const start = parseA1(left);
  const end = parseA1(right || left);
  if (!start || !end) return null;
  return normalizeMerge(start.row, start.col, end.row, end.col);
}

function importStyle(cell) {
  const source = cell.style;
  if (!source) return null;
  const style = {};

  if (source.font) {
    const font = {};
    if (source.font.bold) font.bold = true;
    if (source.font.italic) font.italic = true;
    if (source.font.underline) font.underline = true;
    const color = argbToCss(source.font.color?.argb);
    if (color) font.color = color;
    if (Number.isFinite(source.font.size)) font.size = source.font.size;
    if (source.font.name) font.name = source.font.name;
    if (Object.keys(font).length) style.font = font;
  }

  if (source.fill && source.fill.type === 'pattern' && source.fill.pattern === 'solid') {
    const color = argbToCss(source.fill.fgColor?.argb || source.fill.bgColor?.argb);
    if (color) style.fill = { color };
  }

  if (source.alignment) {
    const alignment = {};
    if (source.alignment.horizontal) alignment.horizontal = source.alignment.horizontal;
    if (source.alignment.vertical) alignment.vertical = source.alignment.vertical;
    if (source.alignment.wrapText) alignment.wrapText = true;
    if (Object.keys(alignment).length) style.alignment = alignment;
  }

  if (source.border) {
    const borders = {};
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const item = source.border[side];
      if (!item?.style) continue;
      borders[side] = {
        style: item.style,
        color: argbToCss(item.color?.argb) || '#202124',
      };
    }
    if (Object.keys(borders).length) style.borders = borders;
  }

  return sanitizeStyle(style);
}

function importValue(cell, numFmt) {
  let raw = cell.value;
  let formula;
  let value;
  let format = numFmt && String(numFmt).toLowerCase() !== 'general' ? String(numFmt) : undefined;

  if (raw && typeof raw === 'object' && !(raw instanceof Date)) {
    if (raw.formula || raw.sharedFormula) {
      formula = `=${String(raw.formula || raw.sharedFormula).replace(/_xlfn\./gi, '')}`;
      raw = raw.result;
    } else if (Array.isArray(raw.richText)) {
      raw = raw.richText.map((part) => part.text || '').join('');
    } else if (raw.error) {
      raw = raw.error;
    } else if (raw.text !== undefined) {
      raw = raw.text;
    } else if (raw.hyperlink) {
      raw = raw.hyperlink;
    }
  }

  if (raw instanceof Date) {
    value = dateToExcelSerial(raw);
    if (!format) format = 'yyyy-mm-dd';
  } else if (raw === undefined || raw === null) {
    value = undefined;
  } else if (typeof raw === 'number' || typeof raw === 'boolean' || typeof raw === 'string') {
    value = raw;
  } else {
    value = String(raw);
  }

  const out = {};
  if (formula) out.f = formula;
  if (value !== undefined) out.v = value;
  if (format) out.z = format;
  const style = importStyle(cell);
  if (style) out.s = style;
  return Object.keys(out).length ? out : null;
}

export async function importWorkbookFromExcelJS(ExcelJS, buffer, fileName = '导入的工作簿') {
  const source = new ExcelJS.Workbook();
  await source.xlsx.load(buffer);

  const used = new Set();
  const sheets = [];
  for (const worksheet of source.worksheets) {
    const name = uniqueName(sanitizeSheetName(worksheet.name), used);
    const sheet = createSheet({ name, rowCount: 200, colCount: 26 });

    const lastRow = Math.max(0, worksheet.rowCount);
    const lastCol = Math.max(0, worksheet.columnCount);
    sheet.rowCount = Math.min(50000, Math.max(1000, lastRow + 30));
    sheet.colCount = Math.min(500, Math.max(50, lastCol + 3));

    worksheet.eachRow({ includeEmpty: true }, (row, rowNumber) => {
      const count = Math.max(row.cellCount, 0);
      for (let colNumber = 1; colNumber <= count; colNumber += 1) {
        const cell = row.getCell(colNumber);
        const converted = importValue(cell, cell.numFmt);
        if (converted) sheet.cells.set(`${rowNumber - 1},${colNumber - 1}`, converted);
      }
      if (row.height) {
        const px = Math.round((row.height * 96) / 72);
        if (px) sheet.rowHeights.set(rowNumber - 1, Math.min(400, Math.max(18, px)));
      }
    });

    for (let c = 1; c <= Math.min(lastCol, 500); c += 1) {
      const width = worksheet.getColumn(c).width;
      if (width) {
        const px = Math.round(width * 7 + 5);
        sheet.colWidths.set(c - 1, Math.min(400, Math.max(40, px)));
      }
    }

    for (const merge of worksheet.model?.merges || []) {
      const range = parseAddressRange(merge);
      if (range) sheet.merges.push(range);
    }

    const frozen = (worksheet.views || []).find((view) => view.state === 'frozen');
    if (frozen) {
      sheet.freezeRows = Math.max(0, Number(frozen.ySplit) || 0);
      sheet.freezeCols = Math.max(0, Number(frozen.xSplit) || 0);
    }

    sheets.push(sheet);
  }

  const workbookName = String(fileName).replace(/\.(xlsx|xlsm)$/i, '') || '导入的工作簿';
  return createWorkbook({ name: workbookName, sheets });
}

function exportStyle(style) {
  if (!style) return null;
  const out = {};
  if (style.font) {
    out.font = {};
    if (style.font.bold) out.font.bold = true;
    if (style.font.italic) out.font.italic = true;
    if (style.font.underline) out.font.underline = true;
    if (style.font.color) out.font.color = { argb: cssToArgb(style.font.color) };
    if (style.font.size) out.font.size = style.font.size;
    if (style.font.name) out.font.name = style.font.name;
  }
  if (style.fill?.color) {
    out.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: cssToArgb(style.fill.color) } };
  }
  if (style.alignment) {
    out.alignment = {};
    if (style.alignment.horizontal) out.alignment.horizontal = style.alignment.horizontal;
    if (style.alignment.vertical) out.alignment.vertical = style.alignment.vertical;
    if (style.alignment.wrapText) out.alignment.wrapText = true;
  }
  if (style.borders) {
    out.border = {};
    for (const side of ['top', 'right', 'bottom', 'left']) {
      const item = style.borders[side];
      if (!item) continue;
      out.border[side] = {
        style: item.style,
        color: { argb: cssToArgb(item.color || '#202124') },
      };
    }
  }
  return out;
}

function exportCellValue(XLSX, engine, sheet, row, col, cell) {
  let value = cell.f ? engine.getValue(sheet, row, col) : cell.v;
  // 错误值既可能是本模块的 XLError，也可能是跨包/缓存带来的同形对象（如 {code:'#DIV/0!'}）
  if (isError(value) || (value && typeof value === 'object' && typeof value.code === 'string' && value.code.startsWith('#'))) {
    value = value.code;
  }
  if (value == null) value = '';
  return value;
}

export function buildWorkbookWithExcelJS(ExcelJS, workbook, engine) {
  const out = new ExcelJS.Workbook();
  out.creator = 'Web Excel';
  out.created = new Date();
  const used = new Set();

  for (const sheet of workbook.sheets) {
    const name = uniqueName(sanitizeSheetName(sheet.name), used);
    const worksheet = out.addWorksheet(name);

    for (const [key, cell] of sheet.cells) {
      const [row, col] = key.split(',').map(Number);
      const target = worksheet.getCell(row + 1, col + 1);
      const value = exportCellValue(null, engine, sheet, row, col, cell);

      if (cell.f) {
        target.value = { formula: cell.f.replace(/^=/, ''), result: value };
      } else if (value !== '') {
        target.value = value;
      }
      const style = exportStyle(cell.s);
      if (style) target.style = style;
      // ExcelJS 的 style 赋值会覆盖 numFmt，因此数字格式最后设置
      if (cell.z) target.numFmt = cell.z;
    }

    for (const [index, width] of sheet.colWidths) {
      worksheet.getColumn(index + 1).width = Math.max(4, Math.min(100, (width - 5) / 7));
    }
    for (const [index, height] of sheet.rowHeights) {
      worksheet.getRow(index + 1).height = Math.max(10, (height * 72) / 96);
    }
    for (const merge of sheet.merges || []) {
      worksheet.mergeCells(rangeLabel(merge));
    }
    if (sheet.freezeRows || sheet.freezeCols) {
      worksheet.views = [{
        state: 'frozen',
        xSplit: sheet.freezeCols || 0,
        ySplit: sheet.freezeRows || 0,
      }];
    }
  }

  return out;
}

export async function downloadWorkbookWithExcelJS(ExcelJS, workbook, engine) {
  const fileName = `${sanitizeFileName(workbook.name || 'workbook')}.xlsx`;
  // 先弹出“另存为”，保证仍处于用户手势内；再生成工作簿内容
  const target = await pickSaveTarget(fileName, {
    [XLSX_MIME]: ['.xlsx'],
  });
  if (target.canceled) return { status: 'canceled', fileName };

  const out = buildWorkbookWithExcelJS(ExcelJS, workbook, engine);
  const buffer = await out.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: XLSX_MIME });

  if (target.handle) {
    const savedName = await writeBlob(target.handle, blob);
    return { status: 'saved', fileName: savedName || fileName };
  }
  return { status: await downloadBlob(blob, fileName), fileName };
}

// 工作簿 / 工作表数据模型
// 单元格 Map 以 "row,col" 为键，值为 { v?: any, f?: string, z?: string }

let seq = 0;

function nextId(prefix) {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}

export function cellKey(row, col) {
  return `${row},${col}`;
}

export function createSheet(options = {}) {
  return {
    id: options.id || nextId('sheet'),
    name: options.name || 'Sheet1',
    rowCount: options.rowCount || 1000,
    colCount: options.colCount || 50,
    cells: options.cells instanceof Map ? options.cells : new Map(),
    colWidths: options.colWidths instanceof Map ? options.colWidths : new Map(),
    rowHeights: options.rowHeights instanceof Map ? options.rowHeights : new Map(),
    merges: Array.isArray(options.merges) ? options.merges : [],
    freezeRows: Number.isFinite(options.freezeRows) ? options.freezeRows : 0,
    freezeCols: Number.isFinite(options.freezeCols) ? options.freezeCols : 0,
  };
}

export function createWorkbook(options = {}) {
  const sheets = options.sheets?.length ? options.sheets : [createSheet({ name: 'Sheet1' })];
  return {
    id: options.id || nextId('wb'),
    name: options.name || '未命名工作簿',
    sheets,
    activeId: options.activeId && sheets.some((s) => s.id === options.activeId)
      ? options.activeId
      : sheets[0].id,
  };
}

export function getCell(sheet, row, col) {
  return sheet.cells.get(cellKey(row, col));
}

export function setCell(sheet, row, col, cell) {
  const key = cellKey(row, col);
  if (cell == null) {
    sheet.cells.delete(key);
    return;
  }
  sheet.cells.set(key, cell);
}

export function isBlankCell(cell) {
  if (!cell) return true;
  if (cell.f) return false;
  return cell.v === undefined || cell.v === null || cell.v === '';
}

export function sheetByName(workbook, name) {
  const target = String(name ?? '').trim().toLowerCase();
  return workbook.sheets.find((s) => s.name.trim().toLowerCase() === target) || null;
}

export function uniqueSheetName(workbook, base = '工作表') {
  const names = new Set(workbook.sheets.map((s) => s.name.toLowerCase()));
  if (!names.has(base.toLowerCase())) return base;
  let i = 2;
  while (names.has(`${base}${i}`.toLowerCase())) i += 1;
  return `${base}${i}`;
}

export function colWidth(sheet, col, fallback = 88) {
  const w = sheet.colWidths.get(col);
  return Number.isFinite(w) ? w : fallback;
}

export function rowHeight(sheet, row, fallback = 26) {
  const h = sheet.rowHeights.get(row);
  return Number.isFinite(h) ? h : fallback;
}

export function usedBounds(sheet) {
  let maxRow = -1;
  let maxCol = -1;
  for (const key of sheet.cells.keys()) {
    const [r, c] = key.split(',').map(Number);
    if (isBlankCell(sheet.cells.get(key))) continue;
    if (r > maxRow) maxRow = r;
    if (c > maxCol) maxCol = c;
  }
  return { maxRow, maxCol };
}

export function activeSheet(workbook) {
  return workbook.sheets.find((s) => s.id === workbook.activeId) || workbook.sheets[0];
}

// ---------- 合并单元格 ----------

export function normalizeMerge(r1, c1, r2, c2) {
  return {
    r1: Math.min(r1, r2),
    c1: Math.min(c1, c2),
    r2: Math.max(r1, r2),
    c2: Math.max(c1, c2),
  };
}

export function rebuildMergeIndex(sheet) {
  const map = new Map();
  for (const merge of sheet.merges || []) {
    for (let r = merge.r1; r <= merge.r2; r += 1) {
      for (let c = merge.c1; c <= merge.c2; c += 1) {
        map.set(cellKey(r, c), { ...merge, anchor: r === merge.r1 && c === merge.c1 });
      }
    }
  }
  sheet._mergeIndex = map;
  return map;
}

export function getMergeAt(sheet, row, col) {
  const map = sheet._mergeIndex || rebuildMergeIndex(sheet);
  return map.get(cellKey(row, col)) || null;
}

export function addMerge(sheet, merge) {
  const next = normalizeMerge(merge.r1, merge.c1, merge.r2, merge.c2);
  if (next.r1 === next.r2 && next.c1 === next.c2) return false;
  // 合并区域不能与已有合并重叠
  for (const item of sheet.merges) {
    if (!(next.r2 < item.r1 || next.r1 > item.r2 || next.c2 < item.c1 || next.c1 > item.c2)) {
      return false;
    }
  }
  sheet.merges.push(next);
  rebuildMergeIndex(sheet);
  return true;
}

export function removeMergeAt(sheet, row, col) {
  const merge = getMergeAt(sheet, row, col);
  if (!merge) return false;
  const index = sheet.merges.findIndex(
    (item) => item.r1 === merge.r1 && item.c1 === merge.c1 && item.r2 === merge.r2 && item.c2 === merge.c2,
  );
  if (index < 0) return false;
  sheet.merges.splice(index, 1);
  rebuildMergeIndex(sheet);
  return true;
}

export function findMergesInRange(sheet, r1, c1, r2, c2) {
  return (sheet.merges || []).filter(
    (item) => !(item.r2 < r1 || item.r1 > r2 || item.c2 < c1 || item.c1 > c2),
  );
}

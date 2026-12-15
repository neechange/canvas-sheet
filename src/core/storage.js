// 本地自动保存
import { createSheet, createWorkbook, normalizeMerge } from './model.js';
import { sanitizeStyle } from './style.js';

const KEY = 'canvas-sheet.autosave.v1';
const LEGACY_KEY = 'web-excel.autosave.v1';

// 深拷贝单元格：快照（撤销用）必须与后续修改完全解耦，不能共享对象引用
function copyCellForSnapshot(cell) {
  const out = { ...cell };
  if (out.s) out.s = JSON.parse(JSON.stringify(out.s));
  return out;
}

export function serializeWorkbook(workbook) {
  return {
    v: 2,
    id: workbook.id,
    name: workbook.name,
    activeId: workbook.activeId,
    sheets: workbook.sheets.map((sheet) => ({
      id: sheet.id,
      name: sheet.name,
      rowCount: sheet.rowCount,
      colCount: sheet.colCount,
      cells: Object.fromEntries(Array.from(sheet.cells, ([key, cell]) => [key, copyCellForSnapshot(cell)])),
      colWidths: Object.fromEntries(sheet.colWidths),
      rowHeights: Object.fromEntries(sheet.rowHeights),
      merges: (sheet.merges || []).map((item) => ({ ...item })),
      freezeRows: sheet.freezeRows || 0,
      freezeCols: sheet.freezeCols || 0,
    })),
  };
}

export function deserializeWorkbook(data) {
  if (!data || !Array.isArray(data.sheets) || data.sheets.length === 0) return null;
  const sheets = [];
  for (const raw of data.sheets) {
    if (!raw || typeof raw.name !== 'string') continue;
    const sheet = createSheet({
      id: raw.id,
      name: raw.name,
      rowCount: clampInt(raw.rowCount, 100, 1, 50000),
      colCount: clampInt(raw.colCount, 26, 1, 500),
      colWidths: new Map(Object.entries(raw.colWidths || {}).map(([k, v]) => [Number(k), Number(v)])),
      rowHeights: new Map(Object.entries(raw.rowHeights || {}).map(([k, v]) => [Number(k), Number(v)])),
      merges: Array.isArray(raw.merges)
        ? raw.merges.filter((m) => m && Number.isFinite(m.r1)).map((m) => normalizeMerge(m.r1, m.c1, m.r2, m.c2))
        : [],
      freezeRows: clampInt(raw.freezeRows, 0, 0, 1000),
      freezeCols: clampInt(raw.freezeCols, 0, 0, 100),
    });
    const cells = raw.cells || {};
    for (const [key, cell] of Object.entries(cells)) {
      if (!/^\d+,\d+$/.test(key)) continue;
      if (!cell || typeof cell !== 'object') continue;
      const clean = {};
      if (cell.f !== undefined) clean.f = String(cell.f);
      if (cell.v !== undefined) clean.v = cell.v;
      if (cell.z !== undefined) clean.z = String(cell.z);
      const style = sanitizeStyle(cell.s);
      if (style) clean.s = style;
      if (clean.f !== undefined || clean.v !== undefined || clean.z !== undefined || clean.s) {
        sheet.cells.set(key, clean);
      }
    }
    sheets.push(sheet);
  }
  if (!sheets.length) return null;
  return createWorkbook({
    id: data.id,
    name: typeof data.name === 'string' ? data.name : '未命名工作簿',
    sheets,
    activeId: data.activeId,
  });
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

export function saveAutosave(workbook) {
  try {
    localStorage.setItem(KEY, JSON.stringify(serializeWorkbook(workbook)));
    return true;
  } catch (error) {
    console.warn('自动保存失败', error);
    return false;
  }
}

export function loadAutosave() {
  try {
    const text = localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY);
    if (!text) return null;
    return deserializeWorkbook(JSON.parse(text));
  } catch (error) {
    console.warn('读取本地存档失败', error);
    return null;
  }
}

export function clearAutosave() {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // ignore
  }
}

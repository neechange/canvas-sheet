import {
  activeSheet,
  addMerge,
  colWidth,
  createSheet,
  createWorkbook,
  findMergesInRange,
  getCell,
  getMergeAt,
  normalizeMerge,
  rebuildMergeIndex,
  removeMergeAt,
  rowHeight,
  setCell,
  uniqueSheetName,
  usedBounds,
} from './core/model.js';
import { formatA1, normalizeRange, parseA1, rangeLabel } from './core/refs.js';
import { createSampleWorkbook } from './core/sample.js';
import { loadAutosave, saveAutosave, serializeWorkbook, deserializeWorkbook } from './core/storage.js';
import { cloneStyle, sanitizeStyle, styleKey } from './core/style.js';
import { FormulaEngine, } from './formula/engine.js';
import { displayCellValue, formatNumber, isError, dateToExcelSerial } from './formula/values.js';
import { shiftFormula, transformRefsForStructure } from './formula/rewrite.js';
import { CanvasGridView } from './ui/canvas-grid.js';
import { render, h } from './ui/preact.js';
import { Shell } from './ui/shell.jsx';
import { WorkbookApi, rangeFromSelection } from './api/excel.js';
import { downloadXLSX, importWorkbookFromXLSX, decodeTextBytes } from './io/xlsx.js';
import { downloadWorkbookWithExcelJS, importWorkbookFromExcelJS } from './io/exceljs.js';

const byId = (id) => document.getElementById(id);

const ZOOM_KEY = 'canvas-sheet.zoom.v1';
const LEGACY_ZOOM_KEY = 'web-excel.zoom.v1';
const ZOOM_LEVELS = [0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2;

function clampZoom(value) {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(Number(value) * 100) / 100));
}

function loadZoom() {
  try {
    const raw = localStorage.getItem(ZOOM_KEY) ?? localStorage.getItem(LEGACY_ZOOM_KEY);
    const value = Number(raw);
    if (Number.isFinite(value) && value >= ZOOM_MIN && value <= ZOOM_MAX) return clampZoom(value);
  } catch {
    // 隐私模式下 localStorage 可能不可用
  }
  return 1;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
}

function cloneCell(cell) {
  return cell ? { ...cell, s: cloneStyle(cell.s) } : null;
}

function cellEquals(a, b) {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return Object.is(a.f ?? null, b.f ?? null)
    && Object.is(a.v ?? null, b.v ?? null) // Object.is 让 NaN === NaN，避免重复生成撤销记录
    && Object.is(a.z ?? null, b.z ?? null)
    && styleKey(a.s) === styleKey(b.s);
}

function normalizeInput(raw) {
  if (raw === '' || raw === undefined || raw === null) return null;
  const text = String(raw);
  if (text.startsWith('=')) return { f: text };
  if (text.startsWith("'")) return { v: text.slice(1) };

  const percent = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*%$/.exec(text);
  if (percent) {
    // 保留输入时的小数位（33.3% 不能显示成 33%）
    const decimals = (percent[1].split('.')[1] || '').length;
    return { v: Number(percent[1]) / 100, z: decimals ? `0.${'0'.repeat(decimals)}%` : '0%' };
  }

  const grouped = /^([+-]?\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/.exec(text);
  if (grouped) {
    const decimals = grouped[1].includes('.') ? grouped[1].split('.')[1].length : 0;
    return { v: Number(grouped[1].replace(/,/g, '')), z: decimals ? `#,##0.${'0'.repeat(decimals)}` : '#,##0' };
  }

  // 日期 / 时间输入转 Excel 序列值（与手工输入无关的 xlsx 导入同样按序列值存储）
  const dateMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (dateMatch) {
    const year = Number(dateMatch[1]);
    const month = Number(dateMatch[2]);
    const day = Number(dateMatch[3]);
    const hour = Number(dateMatch[4] ?? 0);
    const minute = Number(dateMatch[5] ?? 0);
    const second = Number(dateMatch[6] ?? 0);
    const valid = month >= 1 && month <= 12 && day >= 1 && day <= 31
      && hour <= 23 && minute <= 59 && second <= 59;
    if (valid) {
      const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
      if (!Number.isNaN(date.getTime())) {
        return {
          v: dateToExcelSerial(date),
          z: dateMatch[4] !== undefined ? 'yyyy-mm-dd hh:mm' : 'yyyy-mm-dd',
        };
      }
    }
  }
  const timeMatch = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(text);
  if (timeMatch) {
    const hour = Number(timeMatch[1]);
    const minute = Number(timeMatch[2]);
    const second = Number(timeMatch[3] ?? 0);
    if (hour <= 23 && minute <= 59 && second <= 59) {
      return { v: (hour * 3600 + minute * 60 + second) / 86400, z: 'hh:mm' };
    }
  }

  const numeric = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.exec(text);
  if (numeric) return { v: Number(text) };

  const lower = text.toLowerCase();
  if (lower === 'true') return { v: true };
  if (lower === 'false') return { v: false };

  return { v: text };
}

// Android 文档选择器有时拿不到扩展名，按文件头判断真实格式
async function detectFileKind(file) {
  const name = file.name || '';
  if (/\.csv$/i.test(name)) return 'csv';
  if (/\.xlsx$/i.test(name)) return 'xlsx';
  if (/\.xls$/i.test(name)) return 'xls';
  try {
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    if (head[0] === 0x50 && head[1] === 0x4b) return 'xlsx';
    if (head[0] === 0xd0 && head[1] === 0xcf) return 'xls';
  } catch (error) {
    // 读不到文件头就按 CSV 处理
  }
  return 'csv';
}

class App {
  constructor() {
    this.workbook = loadAutosave() || createSampleWorkbook();
    this.engine = new FormulaEngine(this.workbook);
    this.selection = { r1: 0, c1: 0, r2: 0, c2: 0, ar: 0, ac: 0 };
    this.selectionAnchor = { row: 0, column: 0 };
    this.editing = null;
    this.formulaEditing = false;
    this.history = [];
    this.redoStack = [];
    this.clipboard = null;
    this.saveTimer = 0;
    this.toastMessage = '';
    this.toastVisible = false;
    this.statusLeft = '';
    this.statusRight = '';
    this.zoom = loadZoom();
    this.dialog = null;
    this.find = null;
    this.excel = new WorkbookApi(this);

    for (const sheet of this.workbook.sheets) rebuildMergeIndex(sheet);

    this.renderShell();
    this.domRefs = {
      formulaInput: byId('formula-input'),
      fileInput: byId('file-input'),
      toast: byId('toast'),
    };

    this.grid = new CanvasGridView({
      host: byId('grid-host'),
      zoom: this.zoom,
      getSheet: () => this.sheet(),
      getSelection: () => this.selection,
      getCellInfo: (row, column) => this.cellInfo(row, column),
      getMergeAt: (row, column) => getMergeAt(this.sheet(), row, column),
      onSelect: (row, column, extend) => this.selectCell(row, column, extend),
      onSelectColumn: (column) => this.selectColumn(column),
      onSelectRow: (row) => this.selectRow(row),
      onSelectAll: () => this.selectAll(),
      onEditRequest: (row, column) => {
        this.selectCell(row, column, false);
        this.startEdit();
      },
      onZoomRequest: (delta) => (delta > 0 ? this.zoomIn() : this.zoomOut()),
      onHint: (message) => this.toast(message),
      onScroll: () => this.repositionEditor(),
      onGrowRows: () => this.growRows(),
      onColumnResize: (column, width) => this.setColumnWidth(column, width),
      onRowResize: (row, height) => this.setRowHeight(row, height),
      isBlankAt: (row, column) => {
        const cell = getCell(this.sheet(), row, column);
        return !cell || (!cell.f && (cell.v === undefined || cell.v === null || cell.v === ''));
      },
    });

    this.bindFormulaBar();
    this.bindKeyboard();
    this.bindFileInput();
    this.bindHostOpenFile();

    this.grid.layout();
    this.updateChrome();
    this.setupDiagnostics();
  }

  renderShell() {
    render(h(Shell, { app: this }), document.getElementById('root'));
  }

  setupDiagnostics() {
    window.addEventListener('error', (event) => {
      // ResizeObserver 的 loop 警告是浏览器规范行为，不代表应用出错
      if (/ResizeObserver loop/.test(String(event.message || ''))) return;
      const box = byId('boot-error');
      if (!box) return;
      box.hidden = false;
      box.textContent = `运行错误：${event.message}`;
    });
  }

  sheet() {
    return activeSheet(this.workbook);
  }

  selectionLabel() {
    return rangeLabel(this.selection);
  }

  activeRange() {
    return rangeFromSelection(this);
  }

  activeCellStyle() {
    const { ar, ac } = this.selection;
    const merge = getMergeAt(this.sheet(), ar, ac);
    const cell = getCell(this.sheet(), merge ? merge.r1 : ar, merge ? merge.c1 : ac);
    return cloneStyle(cell?.s) || {};
  }

  selectionFormat() {
    return this.activeCellStyle();
  }

  selectionNumberFormat() {
    const { ar, ac } = this.selection;
    const merge = getMergeAt(this.sheet(), ar, ac);
    const cell = getCell(this.sheet(), merge ? merge.r1 : ar, merge ? merge.c1 : ac);
    return cell?.z || 'General';
  }

  selectionMergeInfo() {
    return getMergeAt(this.sheet(), this.selection.ar, this.selection.ac);
  }

  cellInfo(row, column) {
    const sheet = this.sheet();
    const cell = getCell(sheet, row, column);
    if (!cell || (cell.v === undefined && !cell.f && !cell.s)) {
      return { text: '', type: 'text', value: '', style: null };
    }

    const value = cell.f ? this.engine.getValue(sheet, row, column) : cell.v;
    const text = displayCellValue(value, cell.z);
    let type = 'text';
    if (isError(value)) type = 'error';
    else if (typeof value === 'number') type = 'num';
    else if (typeof value === 'boolean') type = 'bool';
    return { text: text ?? '', type, value, style: cell.s || null };
  }

  rawAt(row, column) {
    const cell = getCell(this.sheet(), row, column);
    if (!cell) return '';
    if (cell.f) return cell.f;
    if (cell.v === undefined || cell.v === null) return '';
    if (typeof cell.v === 'boolean') return cell.v ? 'TRUE' : 'FALSE';
    return String(cell.v);
  }

  selectCell(targetRow, targetColumn, extend = false) {
    if (this.formulaEditing) this.domRefs.formulaInput.blur();
    if (this.editing) this.commitEdit(this.editing.input.value, null);

    const sheet = this.sheet();
    const merge = getMergeAt(sheet, targetRow, targetColumn);
    let row = merge ? merge.r1 : targetRow;
    let column = merge ? merge.c1 : targetColumn;
    row = Math.max(0, Math.min(sheet.rowCount - 1, row));
    column = Math.max(0, Math.min(sheet.colCount - 1, column));

    if (!extend) {
      this.selectionAnchor = { row, column };
      this.selection = { r1: row, c1: column, r2: row, c2: column, ar: row, ac: column };
    } else {
      const range = normalizeRange(this.selectionAnchor.row, this.selectionAnchor.column, row, column);
      this.selection = { ...range, ar: row, ac: column };
    }

    this.grid.updateSelection();
    this.updateChrome();
  }

  selectRange(r1, c1, r2, c2) {
    const range = normalizeRange(r1, c1, r2, c2);
    this.selectionAnchor = { row: range.r1, column: range.c1 };
    this.selection = { ...range, ar: range.r1, ac: range.c1 };
    this.grid.updateSelection();
    this.grid.scrollToCell(range.r1, range.c1);
    this.updateChrome();
  }

  selectColumn(column) {
    const sheet = this.sheet();
    this.selectRange(0, column, sheet.rowCount - 1, column);
    this.selection.ar = 0;
    this.selection.ac = column;
    this.grid.updateSelection();
    this.updateChrome();
  }

  selectRow(row) {
    const sheet = this.sheet();
    this.selectRange(row, 0, row, sheet.colCount - 1);
    this.selection.ar = row;
    this.selection.ac = 0;
    this.grid.updateSelection();
    this.updateChrome();
  }

  selectAll() {
    const sheet = this.sheet();
    this.selectRange(0, 0, sheet.rowCount - 1, sheet.colCount - 1);
  }

  // 滚到表格末尾时继续追加空行，避免停在 500 行
  growRows() {
    const sheet = this.sheet();
    if (!sheet || sheet.rowCount >= 50000) return;
    sheet.rowCount = Math.min(50000, sheet.rowCount + 200);
    this.grid.layout();
    this.scheduleSave();
  }

  moveActive(rowDelta, columnDelta, extend = false) {
    const sheet = this.sheet();
    const row = Math.max(0, Math.min(sheet.rowCount - 1, this.selection.ar + rowDelta));
    const column = Math.max(0, Math.min(sheet.colCount - 1, this.selection.ac + columnDelta));
    this.selectCell(row, column, extend);
    this.grid.scrollToCell(row, column);
  }

  startEdit(initialValue) {
    if (this.editing) return;
    const { ar, ac } = this.selection;
    const merge = getMergeAt(this.sheet(), ar, ac);
    const row = merge ? merge.r1 : ar;
    const column = merge ? merge.c1 : ac;
    const rect = this.grid.cellRect(row, column);
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'cell-editor';
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.style.left = `${rect.left}px`;
    input.style.top = `${rect.top}px`;
    input.style.width = `${Math.max(rect.width, 96 * (this.zoom || 1))}px`;
    input.style.height = `${rect.height}px`;
    input.style.fontSize = `${13 * (this.zoom || 1)}px`;

    const original = this.rawAt(row, column);
    input.value = initialValue !== undefined ? initialValue : original;

    this.grid.editorLayer.appendChild(input);
    this.editing = { row, column, input, original };

    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);

    input.addEventListener('input', () => {
      if (!this.editing) return;
      if (document.activeElement !== this.domRefs.formulaInput) {
        this.domRefs.formulaInput.value = input.value;
      }
    });

    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        this.commitEdit(input.value, event.shiftKey ? 'up' : 'down');
      } else if (event.key === 'Tab') {
        event.preventDefault();
        this.commitEdit(input.value, event.shiftKey ? 'left' : 'right');
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.cancelEdit();
      }
    });

    input.addEventListener('blur', () => {
      if (this.editing && this.editing.input === input) {
        this.commitEdit(input.value, null);
      }
    });
  }

  repositionEditor() {
    if (!this.editing) return;
    const { row, column, input } = this.editing;
    const rect = this.grid.cellRect(row, column);
    input.style.left = `${rect.left}px`;
    input.style.top = `${rect.top}px`;
    input.style.width = `${Math.max(rect.width, 96 * (this.zoom || 1))}px`;
    input.style.height = `${rect.height}px`;
  }

  cancelEdit() {
    if (!this.editing) return;
    const { input } = this.editing;
    this.editing = null;
    input.remove();
    this.updateChrome(true);
  }

  commitEdit(value, direction) {
    if (!this.editing) return;
    const { row, column, input } = this.editing;
    this.editing = null;
    input.remove();
    this.setCellRaw(row, column, value);

    if (direction === 'down') this.moveActive(1, 0, false);
    else if (direction === 'up') this.moveActive(-1, 0, false);
    else if (direction === 'right') this.moveActive(0, 1, false);
    else if (direction === 'left') this.moveActive(0, -1, false);
    else this.updateChrome(true);
  }

  setCellRaw(row, column, raw) {
    const sheet = this.sheet();
    if (row >= sheet.rowCount || column >= sheet.colCount) return false;
    const before = getCell(sheet, row, column) || null;
    let nextCell = normalizeInput(raw);
    if (!nextCell && before) {
      // 清除内容但保留格式（与 Excel 的 Delete 行为一致）
      if (before.s || before.z) nextCell = {};
      if (before.s) nextCell.s = before.s;
      if (before.z) nextCell.z = before.z;
    } else if (nextCell) {
      // 重新输入内容保留原有格式（Excel 行为：改内容不清格式）；
      // 数字格式只在输入本身产生新格式（百分比/千分位/日期）时覆盖
      if (before?.s) nextCell.s = before.s;
      if (before?.z && !nextCell.z) nextCell.z = before.z;
    }
    if (cellEquals(before, nextCell)) return false;
    this.applyChanges([{ sheet, row, column, cell: nextCell }]);
    return true;
  }

  applyChanges(changes) {
    if (!changes.length) return;
    const entry = [];
    for (const change of changes) {
      const before = cloneCell(getCell(change.sheet, change.row, change.column));
      setCell(change.sheet, change.row, change.column, cloneCell(change.cell));
      entry.push({
        sheet: change.sheet,
        row: change.row,
        column: change.column,
        before,
        after: cloneCell(change.cell),
      });
    }
    this.history.push(entry);
    if (this.history.length > 200) this.history.shift();
    this.redoStack = [];
    this.engine.invalidate();
    this.afterDataChange();
  }

  afterDataChange() {
    this.grid.layout();
    this.grid.updateSelection();
    this.updateChrome(true);
    this.scheduleSave();
  }

  undo() {
    const entry = this.history.pop();
    if (!entry) return;
    if (Array.isArray(entry)) {
      for (const change of entry) {
        if (!this.workbook.sheets.includes(change.sheet)) continue;
        setCell(change.sheet, change.row, change.column, cloneCell(change.before));
      }
    } else if (entry.kind === 'structure') {
      this.redoStack.push(entry);
      this.applyWorkbookSnapshot(entry.before);
      this.toast('已撤销');
      return;
    } else if (entry.kind === 'merges') {
      if (!this.workbook.sheets.includes(entry.sheet)) return;
      entry.sheet.merges = entry.before.map((m) => ({ ...m }));
      rebuildMergeIndex(entry.sheet);
      for (const change of entry.cellChanges || []) {
        setCell(entry.sheet, change.row, change.column, cloneCell(change.before));
      }
    } else if (entry.kind === 'freeze') {
      if (!this.workbook.sheets.includes(entry.sheet)) return;
      entry.sheet.freezeRows = entry.before.rows;
      entry.sheet.freezeCols = entry.before.cols;
    }
    this.redoStack.push(entry);
    this.engine.invalidate();
    this.afterDataChange();
    this.toast('已撤销');
  }

  redo() {
    const entry = this.redoStack.pop();
    if (!entry) return;
    if (Array.isArray(entry)) {
      for (const change of entry) {
        if (!this.workbook.sheets.includes(change.sheet)) continue;
        setCell(change.sheet, change.row, change.column, cloneCell(change.after));
      }
    } else if (entry.kind === 'structure') {
      this.history.push(entry);
      this.applyWorkbookSnapshot(entry.after);
      this.toast('已重做');
      return;
    } else if (entry.kind === 'merges') {
      if (!this.workbook.sheets.includes(entry.sheet)) return;
      entry.sheet.merges = entry.after.map((m) => ({ ...m }));
      rebuildMergeIndex(entry.sheet);
      for (const change of entry.cellChanges || []) {
        setCell(entry.sheet, change.row, change.column, cloneCell(change.after));
      }
    } else if (entry.kind === 'freeze') {
      if (!this.workbook.sheets.includes(entry.sheet)) return;
      entry.sheet.freezeRows = entry.after.rows;
      entry.sheet.freezeCols = entry.after.cols;
    }
    this.history.push(entry);
    this.engine.invalidate();
    this.afterDataChange();
    this.toast('已重做');
  }

  clearSelection(keepStyle = true) {
    const sheet = this.sheet();
    const { r1, c1, r2, c2 } = this.selection;
    if ((r2 - r1 + 1) * (c2 - c1 + 1) > 50000) {
      this.toast('选择区域过大');
      return;
    }
    const changes = [];
    for (let row = r1; row <= r2; row += 1) {
      for (let column = c1; column <= c2; column += 1) {
        const cell = getCell(sheet, row, column);
        if (!cell) continue;
        let nextCell = null;
        if (keepStyle) {
          nextCell = {};
          if (cell.s) nextCell.s = cloneStyle(cell.s);
          if (cell.z) nextCell.z = cell.z;
          if (!nextCell.s && !nextCell.z) nextCell = null;
        }
        changes.push({ sheet, row, column, cell: nextCell });
      }
    }
    if (!changes.length) return;
    this.applyChanges(changes);
    this.toast('已清除内容');
  }

  clearRange(sheet, range) {
    const changes = [];
    for (let row = range.r1; row <= range.r2; row += 1) {
      for (let column = range.c1; column <= range.c2; column += 1) {
        const cell = getCell(sheet, row, column);
        if (!cell) continue;
        const nextCell = {};
        if (cell.s) nextCell.s = cloneStyle(cell.s);
        if (cell.z) nextCell.z = cell.z;
        changes.push({ sheet, row, column, cell: Object.keys(nextCell).length ? nextCell : null });
      }
    }
    this.applyChanges(changes);
  }

  selectionRawMatrix() {
    const { r1, c1, r2, c2 } = this.selection;
    const sheet = this.sheet();
    const lines = [];
    for (let row = r1; row <= r2; row += 1) {
      const line = [];
      for (let column = c1; column <= c2; column += 1) {
        const cell = getCell(sheet, row, column);
        if (!cell) line.push('');
        else if (cell.f) line.push(cell.f);
        else if (cell.v === undefined || cell.v === null) line.push('');
        else if (typeof cell.v === 'boolean') line.push(cell.v ? 'TRUE' : 'FALSE');
        else line.push(String(cell.v));
      }
      lines.push(line);
    }
    return lines;
  }

  selectionStyleMatrix() {
    const { r1, c1, r2, c2 } = this.selection;
    const sheet = this.sheet();
    const out = [];
    for (let row = r1; row <= r2; row += 1) {
      const line = [];
      for (let column = c1; column <= c2; column += 1) {
        line.push(cloneStyle(getCell(sheet, row, column)?.s));
      }
      out.push(line);
    }
    return out;
  }

  copySelection(cut) {
    const matrix = this.selectionRawMatrix();
    const text = matrix.map((line) => line.join('\t')).join('\n');
    this.clipboard = {
      text,
      cut,
      styles: this.selectionStyleMatrix(),
      // 记录剪切源位置：复制粘贴时按位移平移公式里的相对引用（剪切不平移）
      origin: { row: this.selection.r1, column: this.selection.c1 },
    };
    this.writeClipboard(text, this.selectionHtml());
    if (cut) this.clearSelection(false);
    this.toast(cut ? '已剪切' : '已复制');
  }

  // 同时写 text/plain 与 text/html：粘到 Excel / Word / 飞书时保留表格结构
  async writeClipboard(text, html) {
    try {
      if (window.ClipboardItem && navigator.clipboard?.write) {
        const item = new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([html], { type: 'text/html' }),
        });
        await navigator.clipboard.write([item]);
        return;
      }
    } catch {
      // 浏览器拒绝多类型写入时退回纯文本
    }
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    } catch {
      // 内部剪贴板仍可用
    }
  }

  selectionHtml() {
    const { r1, c1, r2, c2 } = this.selection;
    const rows = [];
    for (let row = r1; row <= r2; row += 1) {
      const cells = [];
      for (let column = c1; column <= c2; column += 1) {
        const cellData = this.cellInfo(row, column);
        const style = cellData.style || {};
        const css = [];
        if (style.font?.bold) css.push('font-weight:bold');
        if (style.font?.italic) css.push('font-style:italic');
        if (style.font?.underline) css.push('text-decoration:underline');
        if (style.font?.color) css.push(`color:${style.font.color}`);
        if (style.font?.size) css.push(`font-size:${style.font.size}px`);
        if (style.fill?.color) css.push(`background-color:${style.fill.color}`);
        if (style.alignment?.wrapText) css.push('white-space:pre-wrap');
        if (style.alignment?.horizontal) css.push(`text-align:${style.alignment.horizontal}`);
        else if (cellData.type === 'num') css.push('text-align:right');
        else if (cellData.type === 'bool') css.push('text-align:center');
        const attr = css.length ? ` style="${css.join(';')}"` : '';
        cells.push(`<td${attr}>${escapeHtml(cellData.text)}</td>`);
      }
      rows.push(`<tr>${cells.join('')}</tr>`);
    }
    return '<table border="1" style="border-collapse:collapse;font-family:Calibri,\'Segoe UI\',sans-serif;font-size:13px">'
      + `<tbody>${rows.join('')}</tbody></table>`;
  }

  async paste() {
    let text = this.clipboard?.text || '';
    try {
      if (navigator.clipboard?.readText) {
        const fromClipboard = await navigator.clipboard.readText();
        if (fromClipboard) text = fromClipboard;
      }
    } catch {
      // 浏览器拒绝读取时退回内部剪贴板
    }
    if (!text) {
      this.toast('剪贴板为空');
      return;
    }
    this.pasteText(text);
  }

  pasteText(text) {
    const sheet = this.sheet();
    const { ar, ac } = this.selection;
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();

    let maxCols = 0;
    for (const line of lines) maxCols = Math.max(maxCols, line.split('\t').length);
    if (lines.length * maxCols > 50000) {
      this.toast('粘贴内容过大');
      return;
    }

    const internal = this.clipboard && this.clipboard.text === text ? this.clipboard.styles : null;
    // 复制（非剪切）粘贴到不同位置时，公式里的相对引用按位移平移（与 Excel 一致）
    const origin = internal && !this.clipboard.cut && this.clipboard.origin
      ? this.clipboard.origin
      : null;
    const rowDelta = origin ? ar - origin.row : 0;
    const columnDelta = origin ? ac - origin.column : 0;

    const changes = [];
    lines.forEach((line, i) => {
      const cells = line.split('\t');
      cells.forEach((raw, j) => {
        const row = ar + i;
        const column = ac + j;
        if (row >= sheet.rowCount || column >= sheet.colCount) return;
        const parsed = normalizeInput(raw);
        const style = internal?.[i]?.[j] ? cloneStyle(internal[i][j]) : null;
        let cell = parsed;
        if (cell?.f && (rowDelta || columnDelta)) {
          cell = { ...cell, f: shiftFormula(cell.f, rowDelta, columnDelta) };
        }
        const before = getCell(sheet, row, column) || null;
        if (style) {
          if (cell) cell.s = style;
          else cell = { s: style };
        } else if (!cell) {
          // 粘贴空值：清除内容但保留目标格格式
          if (before?.s || before?.z) {
            cell = {};
            if (before.s) cell.s = before.s;
            if (before.z) cell.z = before.z;
          }
        } else {
          // 外部文本粘贴不清目标格格式（Excel 的选择性粘贴-文本行为）
          if (before?.s) cell.s = before.s;
          if (before?.z && !cell.z) cell.z = before.z;
        }
        changes.push({ sheet, row, column, cell });
      });
    });

    this.applyChanges(changes);
    this.selectRange(ar, ac, Math.min(sheet.rowCount - 1, ar + lines.length - 1), Math.min(sheet.colCount - 1, ac + maxCols - 1));
    this.toast('已粘贴');
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      saveAutosave(this.workbook);
    }, 450);
  }

  updateChrome() {
    document.title = `${this.workbook.name || '未命名工作簿'} · Canvas Sheet`;

    if (!this.formulaEditing && document.activeElement !== this.domRefs.formulaInput) {
      if (this.editing) {
        this.domRefs.formulaInput.value = this.editing.input.value;
      } else {
        this.domRefs.formulaInput.value = this.rawAt(this.selection.ar, this.selection.ac);
      }
    }

    this.updateStatus();
    this.renderShell();
  }

  updateStatus() {
    const selection = this.selection;
    const { r1, c1, r2, c2 } = selection;
    const area = (r2 - r1 + 1) * (c2 - c1 + 1);
    const label = rangeLabel(selection);
    this.statusLeft = area > 1 ? `${label} · ${area} 个单元格` : `${label}`;

    if (this.grid && !this.editing && !this.formulaEditing) {
      const active = this.cellInfo(selection.ar, selection.ac);
      const target = area > 1 ? `${label}，共 ${area} 个单元格` : label;
      this.grid.announce(`${target}，${active.text ? `内容 ${active.text}` : '空白'}`);
    }

    if (area > 5000) {
      this.statusRight = '';
      return;
    }

    const sheet = this.sheet();
    let sum = 0;
    let count = 0;
    let nonEmpty = 0;
    for (let row = r1; row <= r2; row += 1) {
      for (let column = c1; column <= c2; column += 1) {
        const value = this.engine.getValue(sheet, row, column);
        if (typeof value === 'number' && Number.isFinite(value)) {
          sum += value;
          count += 1;
        }
        if (value !== '' && value !== undefined && value !== null) nonEmpty += 1;
      }
    }

    if (count === 0) {
      this.statusRight = nonEmpty ? `${nonEmpty} 个非空单元格` : '';
      return;
    }
    const avg = sum / count;
    this.statusRight = `求和: ${formatNumber(sum)}　平均值: ${formatNumber(avg)}　数值个数: ${count}`;
  }

  bindFormulaBar() {
    const input = this.domRefs.formulaInput;
    input.addEventListener('focus', () => {
      this.formulaEditing = true;
      this.formulaTarget = { row: this.selection.ar, column: this.selection.ac };
    });
    input.addEventListener('keydown', (event) => {
      if (event.isComposing) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        this.formulaEditing = false;
        const target = this.formulaTarget || { row: this.selection.ar, column: this.selection.ac };
        this.setCellRaw(target.row, target.column, input.value);
        input.blur();
        this.moveActive(1, 0, false);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        this.formulaEditing = false;
        this.updateChrome(true);
        input.blur();
      }
    });
    input.addEventListener('blur', () => {
      if (!this.formulaEditing) return;
      this.formulaEditing = false;
      const target = this.formulaTarget || { row: this.selection.ar, column: this.selection.ac };
      this.formulaTarget = null;
      this.setCellRaw(target.row, target.column, input.value);
      this.updateChrome(true);
    });
  }

  bindKeyboard() {
    document.addEventListener('keydown', (event) => {
      // 中文输入法组合期间不拦截按键，避免拼音字母被当成编辑内容
      if (event.isComposing || event.keyCode === 229) return;
      const target = event.target;
      if (target instanceof HTMLElement
        && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return;
      }

      const mod = event.ctrlKey || event.metaKey;
      const key = event.key;

      if (mod) {
        const lower = key.toLowerCase();
        if (lower === 'z') {
          event.preventDefault();
          if (event.shiftKey) this.redo();
          else this.undo();
        } else if (lower === 'y') {
          event.preventDefault();
          this.redo();
        } else if (lower === 'c') {
          event.preventDefault();
          this.copySelection(false);
        } else if (lower === 'x') {
          event.preventDefault();
          this.copySelection(true);
        } else if (lower === 'v') {
          event.preventDefault();
          this.paste();
        } else if (lower === 'a') {
          event.preventDefault();
          this.selectAll();
        } else if (lower === 's') {
          event.preventDefault();
          this.exportXLSX();
        } else if (lower === 'f' || lower === 'h') {
          event.preventDefault();
          this.openFind();
        } else if (lower === 'b') {
          event.preventDefault();
          this.toggleFont('bold');
        } else if (lower === 'i') {
          event.preventDefault();
          this.toggleFont('italic');
        } else if (lower === 'u') {
          event.preventDefault();
          this.toggleFont('underline');
        } else if (lower === 'o') {
          event.preventDefault();
          this.openFile();
        } else if (key === 'Home') {
          event.preventDefault();
          this.selectCell(0, 0, false);
          this.grid.scrollToCell(0, 0);
        } else if (key === 'End') {
          event.preventDefault();
          const { maxRow, maxCol } = usedBounds(this.sheet());
          const row = Math.max(0, maxRow);
          const column = Math.max(0, maxCol);
          this.selectCell(row, column, false);
          this.grid.scrollToCell(row, column);
        } else if (key === '=' || key === '+') {
          event.preventDefault();
          this.zoomIn();
        } else if (key === '-' || key === '_') {
          event.preventDefault();
          this.zoomOut();
        } else if (key === '0') {
          event.preventDefault();
          this.resetZoom();
        }
        return;
      }

      if (key === 'Escape' && this.dialog) {
        event.preventDefault();
        this.closeDialog();
        return;
      }

      if (key === 'ArrowUp') { event.preventDefault(); this.moveActive(-1, 0, event.shiftKey); }
      else if (key === 'ArrowDown') { event.preventDefault(); this.moveActive(1, 0, event.shiftKey); }
      else if (key === 'ArrowLeft') { event.preventDefault(); this.moveActive(0, -1, event.shiftKey); }
      else if (key === 'ArrowRight') { event.preventDefault(); this.moveActive(0, 1, event.shiftKey); }
      else if (key === 'PageUp') { event.preventDefault(); this.moveActive(-20, 0, event.shiftKey); }
      else if (key === 'PageDown') { event.preventDefault(); this.moveActive(20, 0, event.shiftKey); }
      else if (key === 'Home') { event.preventDefault(); this.selectCell(this.selection.ar, 0, event.shiftKey); }
      else if (key === 'Enter') { event.preventDefault(); this.moveActive(event.shiftKey ? -1 : 1, 0, false); }
      else if (key === 'Tab') { event.preventDefault(); this.moveActive(0, event.shiftKey ? -1 : 1, false); }
      else if (key === 'Delete' || key === 'Backspace') { event.preventDefault(); this.clearSelection(); }
      else if (key === 'F2') { event.preventDefault(); this.startEdit(); }
      else if (key === 'Escape') { this.grid.updateSelection(); this.updateChrome(true); }
      else if (key.length === 1 && !event.altKey && !event.metaKey) {
        this.startEdit(key);
        event.preventDefault();
      }
    });
  }

  // 优先用文件系统访问 API（Chrome/Edge），拿到真实 File 后走同一套导入逻辑；
  // 不支持或被策略拦截时回退到隐藏的 <input type=file>。
  async openFile() {
    if (typeof window.showOpenFilePicker === 'function') {
      try {
        const [handle] = await window.showOpenFilePicker({
          types: [{
            description: '表格文件',
            accept: {
              'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
              'application/vnd.ms-excel': ['.xls'],
              'text/csv': ['.csv'],
            },
          }],
          excludeAcceptAllOption: false,
          multiple: false,
        });
        const file = await handle.getFile();
        await this.loadFile(file);
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return; // 用户取消
        // SecurityError / 非安全上下文等：继续用 input 兜底
      }
    }
    this.domRefs.fileInput.click();
  }

  bindFileInput() {
    this.domRefs.fileInput.addEventListener('change', async () => {
      const file = this.domRefs.fileInput.files?.[0];
      this.domRefs.fileInput.value = '';
      if (!file) return;
      await this.loadFile(file);
    });
  }

  // Android 壳层：从文件管理器“用 Canvas Sheet 打开”传入的 content:// / file://
  // 壳层先把文件拷到缓存，再回调这里；页面 fetch 后按普通文件导入
  bindHostOpenFile() {
    window.__canvasSheetOpenFile = (payload) => this.openHostFile(payload);
    const host = window.AndroidHost;
    if (host && typeof host.appReady === 'function') {
      try {
        host.appReady();
      } catch (error) {
        console.warn('AndroidHost.appReady 调用失败', error);
      }
    }
  }

  async openHostFile(payload) {
    if (!payload || !payload.url) return;
    try {
      const response = await fetch(payload.url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      const name = payload.name || 'workbook.xlsx';
      const file = new File([blob], name, { type: payload.mime || blob.type || '' });
      await this.loadFile(file);
    } catch (error) {
      console.error(error);
      this.toast(`打开失败：${error.message || error}`);
    }
  }

  async loadFile(file) {
    try {
      const kind = await detectFileKind(file);
      const isCsv = kind === 'csv';
      const isXlsx = kind === 'xlsx';
      if (isXlsx && window.ExcelJS) {
        const buffer = await file.arrayBuffer();
        const imported = await importWorkbookFromExcelJS(window.ExcelJS, buffer, file.name);
        this.replaceWorkbook(imported);
      } else {
        const payload = isCsv ? decodeTextBytes(await file.arrayBuffer()) : await file.arrayBuffer();
        const imported = importWorkbookFromXLSX(
          window.XLSX,
          payload,
          file.name,
          isCsv ? 'string' : 'array',
        );
        this.replaceWorkbook(imported);
      }
      this.toast(`已打开 ${file.name}`);
    } catch (error) {
      console.error(error);
      this.toast(`打开失败：${error.message || error}`);
    }
  }

  // ---------- 格式 ----------

  updateRangeStyle(sheet, range, mutator) {
    const changes = [];
    for (let row = range.r1; row <= range.r2; row += 1) {
      for (let column = range.c1; column <= range.c2; column += 1) {
        const before = cloneCell(getCell(sheet, row, column));
        const nextCell = before ? { ...before } : {};
        const style = cloneStyle(nextCell.s) || {};
        mutator(style);
        const cleaned = sanitizeStyle(style);
        if (cleaned) nextCell.s = cleaned;
        else delete nextCell.s;
        if (nextCell.v === undefined && !nextCell.f && !nextCell.s && !nextCell.z) {
          if (cellEquals(before, null)) continue;
          changes.push({ sheet, row, column, cell: null });
        } else if (!cellEquals(before, nextCell)) {
          changes.push({ sheet, row, column, cell: nextCell });
        }
      }
    }
    this.applyChanges(changes);
  }

  updateRangeNumberFormat(sheet, range, format) {
    const changes = [];
    const z = format && format !== 'General' ? format : undefined;
    for (let row = range.r1; row <= range.r2; row += 1) {
      for (let column = range.c1; column <= range.c2; column += 1) {
        const before = cloneCell(getCell(sheet, row, column));
        const nextCell = before ? { ...before } : {};
        if (z) nextCell.z = z;
        else delete nextCell.z;
        if (nextCell.v === undefined && !nextCell.f && !nextCell.s && !nextCell.z) {
          if (cellEquals(before, null)) continue;
          changes.push({ sheet, row, column, cell: null });
        } else if (!cellEquals(before, nextCell)) {
          changes.push({ sheet, row, column, cell: nextCell });
        }
      }
    }
    this.applyChanges(changes);
  }

  setRangeValues(sheet, range, matrix) {
    const changes = [];
    for (let row = range.r1; row <= range.r2; row += 1) {
      for (let column = range.c1; column <= range.c2; column += 1) {
        const raw = matrix?.[row - range.r1]?.[column - range.c1];
        const before = cloneCell(getCell(sheet, row, column));
        // 与 Excel 一致：改内容保留原格式（字体/填充等）与数字格式
        let cell = raw === '' || raw === undefined || raw === null ? null : { v: raw };
        if (cell) {
          if (before?.s) cell.s = before.s;
          if (before?.z) cell.z = before.z;
        } else if (before?.s || before?.z) {
          cell = {};
          if (before.s) cell.s = before.s;
          if (before.z) cell.z = before.z;
        }
        if (!cellEquals(before, cell)) changes.push({ sheet, row, column, cell });
      }
    }
    this.applyChanges(changes);
  }

  setRangeFormulas(sheet, range, matrix) {
    const changes = [];
    for (let row = range.r1; row <= range.r2; row += 1) {
      for (let column = range.c1; column <= range.c2; column += 1) {
        const raw = matrix?.[row - range.r1]?.[column - range.c1];
        const before = cloneCell(getCell(sheet, row, column));
        let cell = null;
        if (raw !== '' && raw !== undefined && raw !== null) {
          const text = String(raw);
          cell = { f: text.startsWith('=') ? text : `=${text}` };
          if (before?.s) cell.s = before.s;
          if (before?.z) cell.z = before.z;
        } else if (before?.s || before?.z) {
          cell = {};
          if (before.s) cell.s = before.s;
          if (before.z) cell.z = before.z;
        }
        if (!cellEquals(before, cell)) changes.push({ sheet, row, column, cell });
      }
    }
    this.applyChanges(changes);
  }

  toggleFont(prop) {
    const nextCell = !this.activeCellStyle().font?.[prop];
    this.activeRange().format.font[prop] = nextCell;
  }

  setFontSize(size) {
    this.activeRange().format.font.size = size;
  }

  setFontColor(color) {
    this.activeRange().format.font.color = color;
  }

  setFillColor(color) {
    this.activeRange().format.fill.color = color;
  }

  setAlignment(horizontal) {
    this.activeRange().format.alignment.horizontal = horizontal;
  }

  setVerticalAlignment(vertical) {
    this.activeRange().format.alignment.vertical = vertical;
  }

  toggleWrap() {
    this.activeRange().format.alignment.wrapText = !this.activeCellStyle().alignment?.wrapText;
  }

  setBorders(kind) {
    const range = this.activeRange();
    if (kind === 'none') range.format.borders.setAll('none');
    else if (kind === 'all-medium') range.format.borders.setAll('medium');
    else range.format.borders.setAll('thin');
  }

  setNumberFormat(format) {
    if (format === '__custom') return;
    this.activeRange().numberFormat = format;
  }

  clearFormatting() {
    this.updateRangeStyle(this.sheet(), this.selection, (style) => {
      for (const key of Object.keys(style)) delete style[key];
    });
  }

  // ---------- 合并 / 冻结 ----------

  mergeRange(sheet, range) {
    const merge = normalizeMerge(range.r1, range.c1, range.r2, range.c2);
    if (merge.r1 === merge.r2 && merge.c1 === merge.c2) return false;
    const before = sheet.merges.map((item) => ({ ...item }));
    for (const existing of findMergesInRange(sheet, merge.r1, merge.c1, merge.r2, merge.c2)) {
      removeMergeAt(sheet, existing.r1, existing.c1);
    }
    if (!addMerge(sheet, merge)) {
      sheet.merges = before;
      rebuildMergeIndex(sheet);
      return false;
    }
    // Excel 合并只保留左上角的值：其余格子的内容丢弃（格式保留）
    const cellChanges = [];
    for (let row = merge.r1; row <= merge.r2; row += 1) {
      for (let column = merge.c1; column <= merge.c2; column += 1) {
        if (row === merge.r1 && column === merge.c1) continue;
        const beforeCell = cloneCell(getCell(sheet, row, column));
        if (!beforeCell || (!beforeCell.f && beforeCell.v === undefined)) continue;
        const afterCell = {};
        if (beforeCell.s) afterCell.s = beforeCell.s;
        if (beforeCell.z) afterCell.z = beforeCell.z;
        setCell(sheet, row, column, Object.keys(afterCell).length ? afterCell : null);
        cellChanges.push({ row, column, before: beforeCell, after: Object.keys(afterCell).length ? cloneCell(afterCell) : null });
      }
    }
    const after = sheet.merges.map((item) => ({ ...item }));
    this.history.push({ kind: 'merges', sheet, before, after, cellChanges });
    this.redoStack = [];
    this.engine.invalidate();
    this.afterDataChange();
    this.toast('已合并单元格');
    return true;
  }

  unmergeRange(sheet, range) {
    const affected = findMergesInRange(sheet, range.r1, range.c1, range.r2, range.c2);
    if (!affected.length) return false;
    const before = sheet.merges.map((item) => ({ ...item }));
    for (const merge of affected) removeMergeAt(sheet, merge.r1, merge.c1);
    const after = sheet.merges.map((item) => ({ ...item }));
    this.history.push({ kind: 'merges', sheet, before, after });
    this.redoStack = [];
    this.afterDataChange();
    this.toast('已取消合并');
    return true;
  }

  toggleMerge() {
    const sheet = this.sheet();
    const merge = getMergeAt(sheet, this.selection.ar, this.selection.ac);
    if (merge) this.unmergeRange(sheet, merge);
    else this.mergeRange(sheet, this.selection);
  }

  setFreeze(sheet, rows, cols) {
    const before = { rows: sheet.freezeRows || 0, cols: sheet.freezeCols || 0 };
    const after = { rows, cols };
    if (before.rows === after.rows && before.cols === after.cols) return;
    sheet.freezeRows = rows;
    sheet.freezeCols = cols;
    this.history.push({ kind: 'freeze', sheet, before, after });
    this.redoStack = [];
    this.grid.updateSelection();
    this.grid.scrollToCell(this.selection.ar, this.selection.ac);
    this.updateChrome(true);
    this.scheduleSave();
  }

  toggleFreeze() {
    const sheet = this.sheet();
    if (sheet.freezeRows || sheet.freezeCols) this.setFreeze(sheet, 0, 0);
    else this.setFreeze(sheet, this.selection.ar, this.selection.ac);
  }

  // ---------- 行高 / 列宽 ----------

  setColumnWidth(column, width) {
    const sheet = this.sheet();
    sheet.colWidths.set(column, Math.max(24, Math.round(width)));
    this.grid.layout();
    this.scheduleSave();
  }

  setRowHeight(row, height) {
    const sheet = this.sheet();
    sheet.rowHeights.set(row, Math.max(12, Math.round(height)));
    this.grid.layout();
    this.scheduleSave();
  }

  setSelectionColumnWidth() {
    const sheet = this.sheet();
    const { c1, c2 } = this.selection;
    const current = colWidth(sheet, c1);
    const input = window.prompt('列宽（像素，24-400）', String(current));
    if (input === null) return;
    const width = Number(input);
    if (!Number.isFinite(width) || width < 24 || width > 400) {
      this.toast('列宽无效');
      return;
    }
    for (let column = c1; column <= c2; column += 1) sheet.colWidths.set(column, Math.round(width));
    this.grid.layout();
    this.scheduleSave();
    this.toast('已设置列宽');
  }

  setSelectionRowHeight() {
    const sheet = this.sheet();
    const { r1, r2 } = this.selection;
    const current = rowHeight(sheet, r1);
    const input = window.prompt('行高（像素，12-400）', String(current));
    if (input === null) return;
    const height = Number(input);
    if (!Number.isFinite(height) || height < 12 || height > 400) {
      this.toast('行高无效');
      return;
    }
    for (let row = r1; row <= r2; row += 1) sheet.rowHeights.set(row, Math.round(height));
    this.grid.layout();
    this.scheduleSave();
    this.toast('已设置行高');
  }

  // ---------- 插入 / 删除行列 ----------

  insertRowsAbove() {
    const { r1, r2 } = this.selection;
    this.structureOp({ axis: 'row', at: r1, count: r2 - r1 + 1, deleting: false });
  }

  deleteSelectedRows() {
    const sheet = this.sheet();
    const { r1, r2 } = this.selection;
    const count = Math.min(r2 - r1 + 1, sheet.rowCount - r1);
    this.structureOp({ axis: 'row', at: r1, count, deleting: true });
  }

  insertColumnsLeft() {
    const { c1, c2 } = this.selection;
    this.structureOp({ axis: 'col', at: c1, count: c2 - c1 + 1, deleting: false });
  }

  deleteSelectedColumns() {
    const sheet = this.sheet();
    const { c1, c2 } = this.selection;
    const count = Math.min(c2 - c1 + 1, sheet.colCount - c1);
    this.structureOp({ axis: 'col', at: c1, count, deleting: true });
  }

  // 结构操作：搬移单元格、平移整簿公式引用、维护行高列宽/合并/冻结，快照式撤销
  structureOp({ axis, at, count, deleting }) {
    if (count <= 0) return;
    const target = this.sheet();
    const targetName = target.name.trim().toLowerCase();
    const rowAxis = axis === 'row';
    const before = serializeWorkbook(this.workbook);

    const shiftValue = (value) => {
      if (!deleting) return value >= at ? value + count : value;
      if (value >= at + count) return value - count;
      if (value >= at) return at;
      return value;
    };
    const isDead = (value) => deleting && value >= at && value < at + count;
    const shiftIndexMap = (map) => {
      const next = new Map();
      for (const [index, value] of map) {
        if (isDead(index)) continue;
        next.set(shiftValue(index), value);
      }
      return next;
    };

    // 1) 目标表：搬移单元格（被删除行/列的内容随 Excel 语义丢弃）
    const nextCells = new Map();
    for (const [key, cell] of target.cells) {
      const [row, column] = key.split(',').map(Number);
      const rowIndex = rowAxis ? row : column;
      if (isDead(rowIndex)) continue;
      const moved = shiftValue(rowIndex);
      const nextKey = rowAxis ? `${moved},${column}` : `${row},${moved}`;
      nextCells.set(nextKey, cell);
    }
    target.cells = nextCells;
    if (rowAxis) target.rowHeights = shiftIndexMap(target.rowHeights);
    else target.colWidths = shiftIndexMap(target.colWidths);

    // 2) 合并区域平移/收缩，退化为单格的丢弃
    const merges = [];
    for (const merge of target.merges) {
      const a = rowAxis ? merge.r1 : merge.c1;
      const b = rowAxis ? merge.r2 : merge.c2;
      const na = shiftValue(a);
      const nb = shiftValue(b);
      const next = rowAxis
        ? { ...merge, r1: na, r2: nb }
        : { ...merge, c1: na, c2: nb };
      if (next.r1 === next.r2 && next.c1 === next.c2) continue;
      merges.push(next);
    }
    target.merges = merges;

    // 3) 冻结边界跟随
    if (rowAxis) {
      const boundary = target.freezeRows || 0;
      if (!deleting && at <= boundary) target.freezeRows = boundary + count;
      else if (deleting) {
        const removedAbove = Math.max(0, Math.min(boundary, at + count) - Math.min(boundary, at));
        target.freezeRows = Math.max(0, boundary - removedAbove);
      }
    } else {
      const boundary = target.freezeCols || 0;
      if (!deleting && at <= boundary) target.freezeCols = boundary + count;
      else if (deleting) {
        const removedAbove = Math.max(0, Math.min(boundary, at + count) - Math.min(boundary, at));
        target.freezeCols = Math.max(0, boundary - removedAbove);
      }
    }

    // 4) 整簿公式引用平移（含其他表对目标表的引用）；克隆后再改，避免动到撤销快照里的对象
    for (const sheet of this.workbook.sheets) {
      rebuildMergeIndex(sheet);
      for (const [key, cell] of sheet.cells) {
        if (!cell.f) continue;
        const nextFormula = transformRefsForStructure(cell.f, {
          axis,
          at,
          count,
          deleting,
          isTargetSheet: (name) => (name
            ? name.trim().toLowerCase() === targetName
            : sheet === target),
        });
        if (nextFormula !== cell.f) sheet.cells.set(key, { ...cell, f: nextFormula });
      }
    }

    // 5) 选区钳制
    const maxRow = target.rowCount - 1;
    const maxCol = target.colCount - 1;
    const clamp = (v, max) => Math.max(0, Math.min(v, max));
    this.selection = {
      r1: clamp(this.selection.r1, maxRow),
      c1: clamp(this.selection.c1, maxCol),
      r2: clamp(this.selection.r2, maxRow),
      c2: clamp(this.selection.c2, maxCol),
      ar: clamp(this.selection.ar, maxRow),
      ac: clamp(this.selection.ac, maxCol),
    };

    this.history.push({ kind: 'structure', before, after: serializeWorkbook(this.workbook) });
    this.redoStack = [];
    this.engine.invalidate();
    this.afterDataChange();
    this.toast(deleting
      ? `已删除${rowAxis ? `${count} 行` : `${count} 列`}`
      : `已插入${rowAxis ? `${count} 行` : `${count} 列`}`);
  }

  applyWorkbookSnapshot(data) {
    const workbook = deserializeWorkbook(data);
    if (!workbook) return;
    this.workbook = workbook;
    for (const sheet of workbook.sheets) rebuildMergeIndex(sheet);
    this.engine = new FormulaEngine(workbook);
    const sheet = this.sheet();
    const maxRow = sheet.rowCount - 1;
    const maxCol = sheet.colCount - 1;
    const clamp = (v, max) => Math.max(0, Math.min(v, max));
    this.selection = {
      r1: clamp(this.selection.r1, maxRow),
      c1: clamp(this.selection.c1, maxCol),
      r2: clamp(this.selection.r2, maxRow),
      c2: clamp(this.selection.c2, maxCol),
      ar: clamp(this.selection.ar, maxRow),
      ac: clamp(this.selection.ac, maxCol),
    };
    this.grid.layout();
    this.updateChrome(true);
    this.scheduleSave();
  }

  // ---------- 查找 / 替换 ----------

  openFind() {
    this.find = {
      open: true,
      query: '',
      replacement: '',
      matchCase: false,
      message: '',
    };
    this.renderShell();
  }

  closeFind() {
    if (!this.find?.open) return;
    this.find = null;
    this.renderShell();
  }

  findCells(query, matchCase) {
    const sheet = this.sheet();
    const needle = matchCase ? query : query.toLowerCase();
    const hits = [];
    for (const key of sheet.cells.keys()) {
      const [row, column] = key.split(',').map(Number);
      const texts = [this.cellInfo(row, column).text, this.rawAt(row, column)];
      const found = texts.some((text) => {
        const haystack = matchCase ? String(text) : String(text).toLowerCase();
        return haystack.includes(needle);
      });
      if (found) hits.push({ row, column });
    }
    hits.sort((a, b) => (a.row - b.row) || (a.column - b.column));
    return hits;
  }

  findNext() {
    const state = this.find;
    if (!state || !state.query) return;
    const hits = this.findCells(state.query, state.matchCase);
    if (!hits.length) {
      state.message = '没有找到匹配项';
      this.renderShell();
      return;
    }
    const { ar, ac } = this.selection;
    const next = hits.find((hit) => hit.row > ar || (hit.row === ar && hit.column > ac)) || hits[0];
    state.message = `共 ${hits.length} 处匹配`;
    this.selectCell(next.row, next.column, false);
    this.grid.scrollToCell(next.row, next.column);
  }

  findReplace() {
    const state = this.find;
    if (!state || !state.query) return;
    const { ar, ac } = this.selection;
    const info = this.cellInfo(ar, ac);
    const raw = this.rawAt(ar, ac);
    const flags = state.matchCase ? 'g' : 'gi';
    const pattern = state.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matched = new RegExp(pattern, flags).test(info.text) || new RegExp(pattern, flags).test(raw);
    if (!matched) {
      this.findNext();
      return;
    }
    this.setCellRaw(ar, ac, raw.replace(new RegExp(pattern, flags), state.replacement));
    this.findNext();
  }

  findReplaceAll() {
    const state = this.find;
    if (!state || !state.query) return;
    const sheet = this.sheet();
    const flags = state.matchCase ? 'g' : 'gi';
    const pattern = state.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const changes = [];
    for (const key of sheet.cells.keys()) {
      const [row, column] = key.split(',').map(Number);
      const cell = getCell(sheet, row, column);
      if (!cell) continue;
      const source = cell.f ?? (cell.v === undefined || cell.v === null ? '' : String(cell.v));
      if (!source) continue;
      const replaced = source.replace(new RegExp(pattern, flags), state.replacement);
      if (replaced === source) continue;
      const nextCell = { ...cell };
      if (cell.f) nextCell.f = replaced;
      else {
        const parsed = normalizeInput(replaced);
        nextCell.v = parsed && parsed.v !== undefined ? parsed.v : replaced;
        if (parsed?.z) nextCell.z = parsed.z;
        delete nextCell.f;
      }
      changes.push({ sheet, row, column, cell: nextCell });
    }
    if (!changes.length) {
      state.message = '没有找到匹配项';
      this.renderShell();
      return;
    }
    this.applyChanges(changes);
    state.message = `已替换 ${changes.length} 处`;
    this.renderShell();
    this.toast(`已替换 ${changes.length} 处`);
  }

  // ---------- 名称框跳转 ----------

  gotoAddress(text) {
    const [left, right] = String(text || '').trim().split(':');
    const start = parseA1(left);
    const end = right ? parseA1(right) : start;
    if (!start || !end) {
      this.toast('无效的地址，例如 B12 或 B12:D20');
      this.updateChrome(true);
      return;
    }
    this.selectRange(start.row, start.col, end.row, end.col);
    this.grid.scrollToCell(start.row, start.col);
  }

  // ---------- 工作表 ----------

  activateSheet(id) {
    if (this.editing) this.commitEdit(this.editing.input.value, null);
    if (this.workbook.activeId === id) {
      this.updateChrome(true);
      return;
    }
    this.workbook.activeId = id;
    this.selection = { r1: 0, c1: 0, r2: 0, c2: 0, ar: 0, ac: 0 };
    this.selectionAnchor = { row: 0, column: 0 };
    this.grid.layout();
    this.grid.viewport.scrollTop = 0;
    this.grid.viewport.scrollLeft = 0;
    this.updateChrome(true);
    this.scheduleSave();
  }

  addSheet(name) {
    const base = name ? String(name).trim() : '工作表';
    const sheet = createSheet({ name: uniqueSheetName(this.workbook, base || '工作表') });
    this.workbook.sheets.push(sheet);
    this.activateSheet(sheet.id);
    this.toast('已新建工作表');
    return sheet;
  }

  renameSheetTo(sheet, value) {
    const name = String(value ?? '').trim();
    if (!name || /[[\]:*?/\\]/.test(name) || name.length > 31) {
      this.toast('工作表名无效（1-31 字符，不能含 []:*?/\\）');
      this.renderShell();
      return false;
    }
    if (this.workbook.sheets.some((item) => item !== sheet && item.name.toLowerCase() === name.toLowerCase())) {
      this.toast('工作表名已存在');
      this.renderShell();
      return false;
    }
    sheet.name = name;
    this.scheduleSave();
    this.updateChrome(true);
    return true;
  }

  deleteSheet(sheet) {
    if (this.workbook.sheets.length <= 1) return false;
    if (!window.confirm(`删除工作表“${sheet.name}”？`)) return false;
    this.workbook.sheets = this.workbook.sheets.filter((item) => item.id !== sheet.id);
    if (this.workbook.activeId === sheet.id) {
      this.workbook.activeId = this.workbook.sheets[0].id;
      this.selection = { r1: 0, c1: 0, r2: 0, c2: 0, ar: 0, ac: 0 };
      this.grid.layout();
    }
    this.engine.invalidate();
    this.updateChrome(true);
    this.scheduleSave();
    this.toast('已删除工作表');
    return true;
  }

  newWorkbook() {
    if (!window.confirm('新建工作簿？当前内容会被替换。')) return;
    const sheet = createSheet({ name: 'Sheet1' });
    this.replaceWorkbook(createWorkbook({ name: '未命名工作簿', sheets: [sheet] }));
    this.toast('已新建工作簿');
  }

  replaceWorkbook(workbook) {
    if (this.editing) {
      this.editing.input.remove();
      this.editing = null;
    }
    this.workbook = workbook;
    for (const sheet of workbook.sheets) rebuildMergeIndex(sheet);
    this.engine = new FormulaEngine(workbook);
    this.selection = { r1: 0, c1: 0, r2: 0, c2: 0, ar: 0, ac: 0 };
    this.selectionAnchor = { row: 0, column: 0 };
    this.history = [];
    this.redoStack = [];
    this.clipboard = null;
    this.grid.layout();
    this.grid.viewport.scrollTop = 0;
    this.grid.viewport.scrollLeft = 0;
    this.updateChrome(true);
    this.scheduleSave();
  }

  async exportXLSX() {
    try {
      if (window.ExcelJS) {
        const result = await downloadWorkbookWithExcelJS(window.ExcelJS, this.workbook, this.engine);
        this.reportSave(result);
      } else if (window.XLSX) {
        const result = await downloadXLSX(window.XLSX, this.workbook, this.engine);
        this.reportSave(result, true);
      } else {
        this.toast('导出库未加载');
      }
    } catch (error) {
      console.error(error);
      this.toast(`导出失败：${error.message || error}`);
    }
  }

  reportSave(result, noStyle = false) {
    if (!result || result.status === 'canceled') {
      this.toast('已取消保存');
      return;
    }
    const prefix = result.status === 'saved' ? '已保存' : '已下载';
    this.toast(`${prefix} ${result.fileName}${noStyle ? '（未保留样式）' : ''}`);
  }

  // ---------- 缩放 ----------

  setZoom(value) {
    const nextZoom = clampZoom(value);
    if (Math.abs(nextZoom - this.zoom) < 0.001) return;
    this.zoom = nextZoom;
    try {
      localStorage.setItem(ZOOM_KEY, String(nextZoom));
    } catch {
      // 忽略存储失败
    }
    if (this.grid) {
      this.grid.setZoom(nextZoom);
      this.grid.scrollToCell(this.selection.ar, this.selection.ac);
    }
    this.updateChrome(true);
  }

  zoomIn() {
    const nextZoom = ZOOM_LEVELS.find((level) => level > this.zoom + 0.001) || ZOOM_MAX;
    this.setZoom(nextZoom);
  }

  zoomOut() {
    const nextZoom = [...ZOOM_LEVELS].reverse().find((level) => level < this.zoom - 0.001) || ZOOM_MIN;
    this.setZoom(nextZoom);
  }

  resetZoom() {
    this.setZoom(1);
  }

  // ---------- 菜单辅助 ----------

  renameActiveSheetPrompt() {
    const sheet = this.sheet();
    const name = window.prompt('工作表名称（1-31 个字符，不能含 []:*?/\\ ）', sheet.name);
    if (name === null) return;
    this.renameSheetTo(sheet, name);
  }

  deleteActiveSheet() {
    this.deleteSheet(this.sheet());
  }

  showInfo(title, lines) {
    this.dialog = { title, lines };
    this.renderShell();
  }

  closeDialog() {
    if (!this.dialog) return;
    this.dialog = null;
    this.renderShell();
  }

  showShortcuts() {
    this.showInfo('快捷键', [
      '方向键 / Shift + 方向键：移动 / 扩展选区',
      'Enter / Tab：提交并向下 / 向右移动',
      'F2：编辑当前单元格；直接键入也可编辑',
      'Delete：清除内容（保留格式）',
      'Ctrl/⌘ + B / I / U：加粗 / 斜体 / 下划线',
      'Ctrl/⌘ + C / X / V：复制 / 剪切 / 粘贴',
      'Ctrl/⌘ + Z / Y：撤销 / 重做',
      'Ctrl/⌘ + A：全选；Ctrl/⌘ + S：保存 xlsx',
      'Ctrl/⌘ + F / H：查找 / 替换',
      'Ctrl/⌘ + Home / End：跳到 A1 / 数据末尾',
      'Ctrl/⌘ + = / - / 0：放大 / 缩小 / 100%',
      'Ctrl/⌘ + 滚轮：缩放',
      '触屏：拖动右下角手柄扩展选区，双击编辑；表头边缘拖动调行高列宽',
      '工具栏 ⋯ 菜单：插入/删除行列、行高列宽、合并、冻结等操作',
    ]);
  }

  showAbout() {
    this.showInfo('关于 Canvas Sheet', [
      '桌面优先的网页电子表格。',
      'UI：Preact 11 + JSX（esbuild 打包）',
      'xlsx 读写：ExcelJS；公式与表格内核为自研。',
      '数据自动保存在浏览器 localStorage。',
    ]);
  }

  toast(message) {
    this.toastMessage = message;
    this.toastVisible = true;
    this.renderShell();
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.toastVisible = false;
      this.renderShell();
    }, 1800);
  }
}

function boot() {
  try {
    const app = new App();
    window.__app = app;
    document.documentElement.dataset.ready = 'true';
  } catch (error) {
    console.error(error);
    const box = document.getElementById('boot-error');
    if (box) {
      box.hidden = false;
      box.textContent = `启动失败：${error.message}\n${error.stack || ''}`;
    }
  }
}

boot();

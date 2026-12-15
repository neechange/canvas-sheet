// 轻量版 Excel JavaScript API 门面，便于按微软 Excel 的对象模型扩展。
// 已覆盖：worksheets / getRange / values / formulas / numberFormat /
// format.font / format.fill / format.alignment / format.borders / merge / freezePanes
import { getCell, getMergeAt, normalizeMerge } from '../core/model.js';
import { formatA1, normalizeRange, parseA1, rangeLabel } from '../core/refs.js';

function parseAddress(address) {
  const text = String(address || '').trim();
  const [left, right] = text.split(':');
  const start = parseA1(left);
  const end = parseA1(right || left);
  if (!start || !end) throw new Error(`无效的区域地址：${address}`);
  return normalizeRange(start.row, start.col, end.row, end.col);
}

export class WorkbookApi {
  constructor(app) {
    this.app = app;
  }

  get worksheets() {
    return this.app.workbook.sheets.map((sheet) => new WorksheetApi(this.app, sheet));
  }

  getActiveWorksheet() {
    return new WorksheetApi(this.app, this.app.sheet());
  }

  getWorksheet(name) {
    const key = String(name ?? '').trim().toLowerCase();
    const sheet = this.app.workbook.sheets.find((item) => item.name.toLowerCase() === key);
    if (!sheet) throw new Error(`找不到工作表：${name}`);
    return new WorksheetApi(this.app, sheet);
  }

  addWorksheet(name) {
    return new WorksheetApi(this.app, this.app.addSheet(name));
  }
}

export class WorksheetApi {
  constructor(app, sheet) {
    this.app = app;
    this.sheet = sheet;
  }

  get name() {
    return this.sheet.name;
  }

  set name(value) {
    this.app.renameSheetTo(this.sheet, value);
  }

  get freezePanes() {
    return new FreezePanesApi(this.app, this.sheet);
  }

  getRange(address) {
    return new RangeApi(this.app, this.sheet, parseAddress(address));
  }

  getRangeByIndexes(startRow, startColumn, rowCount, columnCount) {
    if (rowCount <= 0 || columnCount <= 0) {
      // 空区域：r2 < r1 且 c2 < c1，下游按 r1..r2 / c1..c2 的循环自然不执行
      return new RangeApi(this.app, this.sheet, {
        r1: startRow,
        c1: startColumn,
        r2: startRow - 1,
        c2: startColumn - 1,
      });
    }
    const range = normalizeRange(
      startRow,
      startColumn,
      startRow + Math.max(0, rowCount - 1),
      startColumn + Math.max(0, columnCount - 1),
    );
    return new RangeApi(this.app, this.sheet, range);
  }

  getCell(row, column) {
    return new RangeApi(this.app, this.sheet, normalizeRange(row, column, row, column));
  }

  mergeCells(address) {
    this.getRange(address).merge();
  }
}

export class FreezePanesApi {
  constructor(app, sheet) {
    this.app = app;
    this.sheet = sheet;
  }

  freezeRows(count) {
    this.app.setFreeze(this.sheet, Math.max(0, Math.round(count)), this.sheet.freezeCols || 0);
  }

  freezeColumns(count) {
    this.app.setFreeze(this.sheet, this.sheet.freezeRows || 0, Math.max(0, Math.round(count)));
  }

  unfreeze() {
    this.app.setFreeze(this.sheet, 0, 0);
  }
}

export class RangeApi {
  constructor(app, sheet, range) {
    this.app = app;
    this.sheet = sheet;
    this.range = range;
  }

  get address() {
    return rangeLabel(this.range);
  }

  get rowCount() {
    return this.range.r2 - this.range.r1 + 1;
  }

  get columnCount() {
    return this.range.c2 - this.range.c1 + 1;
  }

  get values() {
    const out = [];
    for (let r = this.range.r1; r <= this.range.r2; r += 1) {
      const line = [];
      for (let c = this.range.c1; c <= this.range.c2; c += 1) {
        // 直接按 this.sheet 读值，避免走 cellInfo 固定读活动工作表导致跨表取错数据；
        // 引擎空白返回 null（也可能 undefined），统一转空串保持二维数组形状
        line.push(this.app.engine.getValue(this.sheet, r, c) ?? '');
      }
      out.push(line);
    }
    return out;
  }

  set values(matrix) {
    this.app.setRangeValues(this.sheet, this.range, matrix);
  }

  get formulas() {
    const out = [];
    for (let r = this.range.r1; r <= this.range.r2; r += 1) {
      const line = [];
      for (let c = this.range.c1; c <= this.range.c2; c += 1) {
        const cell = getCell(this.sheet, r, c);
        line.push(cell?.f || cell?.v || '');
      }
      out.push(line);
    }
    return out;
  }

  set formulas(matrix) {
    this.app.setRangeFormulas(this.sheet, this.range, matrix);
  }

  get numberFormat() {
    const cell = getCell(this.sheet, this.range.r1, this.range.c1);
    return cell?.z || 'General';
  }

  set numberFormat(value) {
    this.app.updateRangeNumberFormat(this.sheet, this.range, value);
  }

  get format() {
    return new FormatApi(this);
  }

  getCell(row, column) {
    return new RangeApi(
      this.app,
      this.sheet,
      normalizeRange(this.range.r1 + row, this.range.c1 + column, this.range.r1 + row, this.range.c1 + column),
    );
  }

  merge() {
    return this.app.mergeRange(this.sheet, this.range);
  }

  unmerge() {
    return this.app.unmergeRange(this.sheet, this.range);
  }

  clearContent() {
    this.app.clearRange(this.sheet, this.range);
  }

  _mutateStyle(mutator) {
    this.app.updateRangeStyle(this.sheet, this.range, mutator);
  }
}

export class FormatApi {
  constructor(range) {
    this.range = range;
  }

  get font() {
    return new FontApi(this.range);
  }

  get fill() {
    return new FillApi(this.range);
  }

  get alignment() {
    return new AlignmentApi(this.range);
  }

  get borders() {
    return new BordersApi(this.range);
  }

  get numberFormat() {
    return this.range.numberFormat;
  }

  set numberFormat(value) {
    this.range.numberFormat = value;
  }
}

class FontApi {
  constructor(range) {
    this.range = range;
  }

  _get(prop) {
    const cell = getCell(this.range.sheet, this.range.range.r1, this.range.range.c1);
    return cell?.s?.font?.[prop];
  }

  _set(prop, value) {
    this.range._mutateStyle((style) => {
      style.font ||= {};
      if (value === undefined || value === null || value === false) delete style.font[prop];
      else style.font[prop] = value;
      if (!Object.keys(style.font).length) delete style.font;
    });
  }

  get bold() { return Boolean(this._get('bold')); }
  set bold(value) { this._set('bold', Boolean(value)); }

  get italic() { return Boolean(this._get('italic')); }
  set italic(value) { this._set('italic', Boolean(value)); }

  get underline() { return Boolean(this._get('underline')); }
  set underline(value) { this._set('underline', Boolean(value)); }

  get color() { return this._get('color') || '#202124'; }
  set color(value) { this._set('color', value); }

  get size() { return this._get('size') || 13; }
  set size(value) { this._set('size', Number(value)); }

  get name() { return this._get('name') || 'system-ui'; }
  set name(value) { this._set('name', value); }
}

class FillApi {
  constructor(range) {
    this.range = range;
  }

  get color() {
    const cell = getCell(this.range.sheet, this.range.range.r1, this.range.range.c1);
    return cell?.s?.fill?.color || '#ffffff';
  }

  set color(value) {
    this.range._mutateStyle((style) => {
      if (!value) delete style.fill;
      else style.fill = { color: value };
    });
  }
}

class AlignmentApi {
  constructor(range) {
    this.range = range;
  }

  _get(prop) {
    const cell = getCell(this.range.sheet, this.range.range.r1, this.range.range.c1);
    return cell?.s?.alignment?.[prop];
  }

  _set(prop, value) {
    this.range._mutateStyle((style) => {
      style.alignment ||= {};
      if (value === undefined || value === null) delete style.alignment[prop];
      else style.alignment[prop] = value;
      if (!Object.keys(style.alignment).length) delete style.alignment;
    });
  }

  get horizontal() { return this._get('horizontal') || 'general'; }
  set horizontal(value) { this._set('horizontal', value === 'general' ? null : value); }

  get vertical() { return this._get('vertical') || 'bottom'; }
  set vertical(value) { this._set('vertical', value); }

  get wrapText() { return Boolean(this._get('wrapText')); }
  set wrapText(value) { this._set('wrapText', Boolean(value) || null); }
}

class BordersApi {
  constructor(range) {
    this.range = range;
  }

  setAll(style, color = '#202124') {
    this.range._mutateStyle((target) => {
      if (!style || style === 'none') {
        delete target.borders;
        return;
      }
      target.borders = {};
      for (const side of ['top', 'right', 'bottom', 'left']) {
        target.borders[side] = { style, color };
      }
    });
  }

  getItem(side) {
    const cell = getCell(this.range.sheet, this.range.range.r1, this.range.range.c1);
    return cell?.s?.borders?.[String(side).toLowerCase()] || { style: 'none', color: '#202124' };
  }
}

export function rangeFromSelection(app) {
  const sel = app.selection;
  return new RangeApi(app, app.sheet(), normalizeRange(sel.r1, sel.c1, sel.r2, sel.c2));
}

export function rangeAddress(range) {
  return rangeLabel(range);
}

export function cellAddress(row, col) {
  return formatA1(row, col);
}

export function mergeAt(sheet, row, col) {
  return getMergeAt(sheet, row, col);
}

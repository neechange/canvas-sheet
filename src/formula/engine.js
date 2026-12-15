// 公式引擎：AST 缓存、单元格求值、跨表引用、循环检测
import { getCell } from '../core/model.js';
import { sheetByName } from '../core/model.js';
import { tokenize } from './tokenizer.js';
import { parse } from './parser.js';
import { FUNCTIONS, firstError } from './functions.js';
import {
  ERR, XLError, isError, isMatrix, matrix, topLeft, toNumber, toText, toBool,
} from './values.js';

const MAX_RANGE_CELLS = 100000;

export class FormulaEngine {
  constructor(workbook) {
    this.workbook = workbook;
    this.astCache = new Map();
    this.valueCache = new Map();
    this.visiting = new Set();
  }

  invalidate() {
    this.valueCache.clear();
  }

  resolveSheet(name) {
    if (!name) return null;
    return sheetByName(this.workbook, name);
  }

  getAst(formula) {
    const text = formula.startsWith('=') ? formula.slice(1) : formula;
    let ast = this.astCache.get(text);
    if (ast) return ast;
    try {
      ast = parse(tokenize(text));
    } catch (error) {
      ast = { type: 'error', code: error?.code || '#ERROR!' };
    }
    this.astCache.set(text, ast);
    return ast;
  }

  getValue(sheet, row, col) {
    if (!sheet) return ERR('#REF!');
    if (row < 0 || col < 0 || row > 1048575 || col > 16383) return ERR('#REF!');
    const cell = getCell(sheet, row, col);
    if (!cell) return null;
    if (cell.f) return this.evalFormulaCell(sheet, row, col, cell.f);
    // 区分空白（null）与空字符串（''）：公式求值结果的 '' 保持 ''
    return cell.v ?? null;
  }

  evalFormulaCell(sheet, row, col, formula) {
    const key = `${sheet.id}!${row},${col}`;
    const cached = this.valueCache.get(key);
    if (cached !== undefined) return cached;

    if (this.visiting.has(key)) return ERR('#CYCLE!');
    this.visiting.add(key);

    let value;
    try {
      const ast = this.getAst(formula);
      value = ast.type === 'error' ? ERR(ast.code) : this.evaluate(ast, sheet);
      if (isMatrix(value)) value = topLeft(value);
      if (isError(value)) {
        // 错误也缓存，避免重复计算
      }
    } catch (error) {
      value = error instanceof XLError ? error : ERR('#ERROR!');
    } finally {
      this.visiting.delete(key);
    }

    this.valueCache.set(key, value);
    return value;
  }

  evaluate(node, sheet) {
    switch (node.type) {
      case 'num':
      case 'str':
      case 'bool':
        return node.value;
      case 'error':
        return ERR(node.code);
      case 'blank':
        return null;
      case 'err':
        return ERR(node.value);
      case 'name':
        return ERR('#NAME?');
      case 'ref': {
        const target = node.sheet ? this.resolveSheet(node.sheet) : sheet;
        if (!target) return ERR('#REF!');
        return this.getValue(target, node.row, node.col);
      }
      case 'range': {
        const target = node.sheet ? this.resolveSheet(node.sheet) : sheet;
        if (!target) return ERR('#REF!');
        const height = node.r2 - node.r1 + 1;
        const width = node.c2 - node.c1 + 1;
        if (height <= 0 || width <= 0 || height * width > MAX_RANGE_CELLS) return ERR('#REF!');
        const cells = [];
        for (let r = node.r1; r <= node.r2; r += 1) {
          const line = [];
          for (let c = node.c1; c <= node.c2; c += 1) {
            line.push(this.getValue(target, r, c));
          }
          cells.push(line);
        }
        return matrix(height, width, cells);
      }
      case 'unary': {
        const value = toNumber(this.evaluate(node.operand, sheet));
        if (isError(value)) return value;
        return node.op === '-' ? -value : value;
      }
      case 'percent': {
        const value = toNumber(this.evaluate(node.operand, sheet));
        return isError(value) ? value : value / 100;
      }
      case 'bin':
        return this.evalBinary(node, sheet);
      case 'func':
        return this.callFunction(node.name, node.args, sheet);
      default:
        return ERR('#ERROR!');
    }
  }

  evalBinary(node, sheet) {
    const left = this.evaluate(node.left, sheet);
    const right = this.evaluate(node.right, sheet);
    if (isError(left)) return left;
    if (isError(right)) return right;

    const op = node.op;
    if (op === '&') return toText(left) + toText(right);

    if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
      return compareValues(left, right, op);
    }

    const a = toNumber(left);
    const b = toNumber(right);
    if (isError(a)) return a;
    if (isError(b)) return b;

    switch (op) {
      case '+': return a + b;
      case '-': return a - b;
      case '*': return a * b;
      case '/': return b === 0 ? ERR('#DIV/0!') : a / b;
      case '^': {
        const result = a ** b;
        return Number.isFinite(result) ? result : ERR('#NUM!');
      }
      default: return ERR('#ERROR!');
    }
  }

  callFunction(rawName, argNodes, sheet) {
    const name = rawName.toUpperCase();

    if (name === 'IF') {
      const condition = this.evaluate(argNodes[0] ?? { type: 'blank' }, sheet);
      const test = toBool(condition);
      if (isError(test)) return test;
      if (test) return this.evaluate(argNodes[1] ?? { type: 'blank' }, sheet);
      return this.evaluate(argNodes[2] ?? { type: 'bool', value: false }, sheet);
    }

    if (name === 'IFERROR') {
      const value = this.evaluate(argNodes[0] ?? { type: 'blank' }, sheet);
      return isError(value) ? this.evaluate(argNodes[1] ?? { type: 'blank' }, sheet) : value;
    }

    if (name === 'IFNA') {
      const value = this.evaluate(argNodes[0] ?? { type: 'blank' }, sheet);
      if (isError(value) && value.code === '#N/A') {
        return this.evaluate(argNodes[1] ?? { type: 'blank' }, sheet);
      }
      return value;
    }

    if (name === 'AND' || name === 'OR') {
      let result = name === 'AND';
      for (const arg of argNodes) {
        const value = toBool(this.evaluate(arg, sheet));
        if (isError(value)) return value;
        if (name === 'AND' && !value) return false;
        if (name === 'OR' && value) return true;
      }
      return result;
    }

    const def = FUNCTIONS[name];
    if (!def) return ERR('#NAME?');

    const args = argNodes.map((arg) => this.evaluate(arg, sheet));
    const error = firstError(args);
    if (error) return error;
    return def.fn(args, this);
  }
}

function compareValues(left, right, op) {
  const a = normalizeComparable(left, right);
  const b = normalizeComparable(right, left);
  if (isError(a)) return a;
  if (isError(b)) return b;

  let cmp;
  if (typeof a === 'number' && typeof b === 'number') {
    cmp = a === b ? 0 : a < b ? -1 : 1;
  } else if (typeof a === 'string' && typeof b === 'string') {
    const x = a.toLowerCase();
    const y = b.toLowerCase();
    cmp = x === y ? 0 : x < y ? -1 : 1;
  } else {
    const rank = (v) => (typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) cmp = ra < rb ? -1 : 1;
    else cmp = a === b ? 0 : a < b ? -1 : 1;
  }

  switch (op) {
    case '=': return cmp === 0;
    case '<>': return cmp !== 0;
    case '<': return cmp < 0;
    case '>': return cmp > 0;
    case '<=': return cmp <= 0;
    case '>=': return cmp >= 0;
    default: return ERR('#ERROR!');
  }
}

function normalizeComparable(value, other) {
  const v = topLeft(value);
  // 空白单元格（null）与空字符串一样参与比较：对数字当 0，其余当 ''
  const blank = v === '' || v === undefined || v === null;
  if (blank && typeof other === 'number') return 0;
  if (blank) return '';
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

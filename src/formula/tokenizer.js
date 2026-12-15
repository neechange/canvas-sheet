// 公式词法分析
import { nameToCol } from '../core/refs.js';

export class SyntaxErrorXL extends Error {
  constructor(message = '公式语法错误') {
    super(message);
    this.code = '#ERROR!';
  }
}

const CELL_PREFIX = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})(?![\w(])/;
const IDENT = /^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_.\u4e00-\u9fa5]*/;
const NUMBER = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/;
const ERROR_LITERAL = /^#(?:DIV\/0!|N\/A|NAME\?|NULL!|NUM!|REF!|VALUE!|CYCLE!)/i;

function readCellRef(src, pos) {
  const m = CELL_PREFIX.exec(src.slice(pos));
  if (!m) return null;
  const col = nameToCol(m[1]);
  const row = Number(m[2]) - 1;
  if (col < 0 || col > 16383 || row < 0 || row > 1048575) return null;
  return { row, col, end: pos + m[0].length };
}

export function tokenize(src) {
  const tokens = [];
  let i = 0;
  const s = String(src);

  while (i < s.length) {
    const ch = s[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    // 错误字面量
    if (ch === '#') {
      const m = ERROR_LITERAL.exec(s.slice(i));
      if (!m) throw new SyntaxErrorXL(`无法识别的错误值：${s.slice(i, i + 8)}`);
      tokens.push({ type: 'err', value: m[0].toUpperCase() });
      i += m[0].length;
      continue;
    }

    // 字符串
    if (ch === '"') {
      let j = i + 1;
      let value = '';
      let closed = false;
      while (j < s.length) {
        if (s[j] === '"') {
          if (s[j + 1] === '"') {
            value += '"';
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        value += s[j];
        j += 1;
      }
      if (!closed) throw new SyntaxErrorXL('字符串缺少右引号');
      tokens.push({ type: 'str', value });
      i = j;
      continue;
    }

    // 带工作表前缀的引用：Sheet1!A1 / '我的表'!A1:B2
    let sheetName = null;
    let refStart = i;
    if (ch === "'") {
      let j = i + 1;
      let name = '';
      let closed = false;
      while (j < s.length) {
        if (s[j] === "'") {
          if (s[j + 1] === "'") {
            name += "'";
            j += 2;
            continue;
          }
          closed = true;
          j += 1;
          break;
        }
        name += s[j];
        j += 1;
      }
      if (!closed || s[j] !== '!') throw new SyntaxErrorXL('工作表名缺少右引号或感叹号');
      sheetName = name;
      refStart = j + 1;
    } else if (/[A-Za-z_\u4e00-\u9fa5]/.test(ch)) {
      const m = IDENT.exec(s.slice(i));
      if (m) {
        let j = i + m[0].length;
        while (s[j] === ' ') j += 1;
        if (s[j] === '!') {
          sheetName = m[0];
          refStart = j + 1;
        }
      }
    }

    if (sheetName !== null) {
      const first = readCellRef(s, refStart);
      if (!first) throw new SyntaxErrorXL(`工作表 ${sheetName} 后的单元格引用无效`);
      let token = {
        type: 'ref',
        sheet: sheetName,
        row: first.row,
        col: first.col,
        row2: null,
        col2: null,
      };
      let end = first.end;
      if (s[end] === ':') {
        const second = readCellRef(s, end + 1);
        if (!second) throw new SyntaxErrorXL('区域引用无效');
        token.row2 = second.row;
        token.col2 = second.col;
        end = second.end;
      }
      tokens.push(token);
      i = end;
      continue;
    }

    // 普通单元格 / 区域引用
    const ref = readCellRef(s, i);
    if (ref) {
      let token = { type: 'ref', sheet: null, row: ref.row, col: ref.col, row2: null, col2: null };
      let end = ref.end;
      if (s[end] === ':') {
        const second = readCellRef(s, end + 1);
        if (!second) throw new SyntaxErrorXL('区域引用无效');
        token.row2 = second.row;
        token.col2 = second.col;
        end = second.end;
      }
      tokens.push(token);
      i = end;
      continue;
    }

    // 数字
    if (/[0-9.]/.test(ch)) {
      const m = NUMBER.exec(s.slice(i));
      if (!m) throw new SyntaxErrorXL(`无法识别的数字：${ch}`);
      tokens.push({ type: 'num', value: Number(m[0]) });
      i += m[0].length;
      continue;
    }

    // 标识符 / 函数名 / 布尔值
    if (/[A-Za-z_\u4e00-\u9fa5]/.test(ch)) {
      const m = IDENT.exec(s.slice(i));
      if (!m) throw new SyntaxErrorXL(`无法识别的字符：${ch}`);
      const word = m[0];
      const upper = word.toUpperCase();
      if (upper === 'TRUE' || upper === 'FALSE') {
        tokens.push({ type: 'bool', value: upper === 'TRUE' });
      } else {
        tokens.push({ type: 'ident', value: upper });
      }
      i += word.length;
      continue;
    }

    // 双字符运算符
    const two = s.slice(i, i + 2);
    if (two === '<>' || two === '<=' || two === '>=') {
      tokens.push({ type: 'op', value: two });
      i += 2;
      continue;
    }

    if ('+-*/^&=<>%'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      i += 1;
      continue;
    }
    if (ch === ',' || ch === '，') {
      tokens.push({ type: 'comma' });
      i += 1;
      continue;
    }

    throw new SyntaxErrorXL(`无法识别的字符：${ch}`);
  }

  return tokens;
}

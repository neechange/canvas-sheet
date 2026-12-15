// 公式引用改写：扫描公式文本里的 A1 引用并按需替换，
// 用于插入/删除行列、复制粘贴时的相对引用平移。
// 扫描规则与 tokenizer.js 保持一致：跳过字符串、识别带表名前缀的引用。

const CELL_PREFIX = /^(\$?)([A-Za-z]{1,3})(\$?)(\d{1,7})(?![\w(])/;
const IDENT = /^[A-Za-z_\u4e00-\u9fa5][A-Za-z0-9_.\u4e00-\u9fa5]*/;

function readCellRef(src, pos) {
  const m = CELL_PREFIX.exec(src.slice(pos));
  if (!m) return null;
  const col = colNameToIndex(m[2]);
  const row = Number(m[4]) - 1;
  if (col < 0 || col > 16383 || row < 0 || row > 1048575) return null;
  return {
    colAbs: m[1] === '$',
    rowAbs: m[3] === '$',
    row,
    col,
    end: pos + m[0].length,
    start: pos,
  };
}

function colNameToIndex(name) {
  let n = 0;
  for (const ch of name.toUpperCase()) {
    const code = ch.charCodeAt(0) - 64;
    if (code < 1 || code > 26) return -1;
    n = n * 26 + code;
  }
  return n - 1;
}

function formatRef(row, col, colAbs, rowAbs) {
  return `${colAbs ? '$' : ''}${colIndexToName(col)}${rowAbs ? '$' : ''}${row + 1}`;
}

function colIndexToName(col) {
  let name = '';
  let n = col + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/**
 * 遍历公式文本中的引用 token，按回调结果重写。
 * 回调收到：
 *   { sheet, sheetToken, single: {row,col,colAbs,rowAbs}, range: {row2,col2,col2Abs,row2Abs} | null }
 * 返回：
 *   null            不改
 *   { single, range }  改坐标（range 为 null 表示单格引用）
 *   '#REF!'         替换为 #REF!
 */
export function mapFormulaRefs(text, fn) {
  const s = String(text);
  let out = '';
  let i = 0;

  while (i < s.length) {
    const ch = s[i];

    // 字符串字面量原样保留
    if (ch === '"') {
      let j = i + 1;
      while (j < s.length) {
        if (s[j] === '"') {
          if (s[j + 1] === '"') {
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        j += 1;
      }
      out += s.slice(i, j);
      i = j;
      continue;
    }

    // 带表名前缀的引用：'表 名'!A1 或 表名!A1
    let sheetName = null;
    let sheetToken = null;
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
      if (closed && s[j] === '!') {
        sheetName = name;
        sheetToken = s.slice(i, j + 1);
        refStart = j + 1;
      }
    } else if (/[A-Za-z_\u4e00-\u9fa5]/.test(ch)) {
      const m = IDENT.exec(s.slice(i));
      if (m) {
        let j = i + m[0].length;
        while (s[j] === ' ') j += 1;
        if (s[j] === '!') {
          sheetName = m[0];
          sheetToken = s.slice(i, j + 1);
          refStart = j + 1;
        }
      }
    }

    const first = readCellRef(s, refStart);
    if (first) {
      let end = first.end;
      let range = null;
      if (s[end] === ':') {
        const second = readCellRef(s, end + 1);
        if (second) {
          range = {
            row2: second.row,
            col2: second.col,
            col2Abs: second.colAbs,
            row2Abs: second.rowAbs,
          };
          end = second.end;
        }
      }
      const result = fn({
        sheet: sheetName,
        single: { row: first.row, col: first.col, colAbs: first.colAbs, rowAbs: first.rowAbs },
        range,
      });
      if (result === null || result === undefined) {
        out += s.slice(i, end);
      } else if (result === '#REF!') {
        out += `${sheetToken || ''}#REF!`;
      } else {
        out += sheetToken || '';
        out += formatRef(result.single.row, result.single.col, result.single.colAbs, result.single.rowAbs);
        if (result.range) {
          out += ':';
          out += formatRef(result.range.row2, result.range.col2, result.range.col2Abs, result.range.row2Abs);
        }
      }
      i = end;
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

/**
 * 平移公式里的相对引用（绝对引用 $ 不动），用于复制粘贴。
 * 平移后行/列越界（负数）替换为 #REF!。
 */
export function shiftFormula(text, rowDelta, colDelta) {
  if (!rowDelta && !colDelta) return text;
  return mapFormulaRefs(text, ({ single, range }) => {
    const shift = (row, col, colAbs, rowAbs) => ({
      row: rowAbs ? row : row + rowDelta,
      col: colAbs ? col : col + colDelta,
      colAbs,
      rowAbs,
    });
    const next = shift(single.row, single.col, single.colAbs, single.rowAbs);
    if (next.row < 0 || next.col < 0) return '#REF!';
    if (!range) return { single: next, range: null };
    const next2 = shift(range.row2, range.col2, range.col2Abs, range.row2Abs);
    if (next2.row < 0 || next2.col < 0) return '#REF!';
    return {
      single: next,
      range: { row2: next2.row, col2: next2.col, col2Abs: next2.colAbs, row2Abs: next2.rowAbs },
    };
  });
}

/**
 * 插入/删除行列时改写引用。参数：
 *   axis: 'row' | 'col'，at: 起始索引，count: 数量（删除时为负的绝对值语义，用 deleting 区分）
 *   deleting: false=插入（>= at 的引用后移 count），true=删除
 *   isTargetSheet(sheetName): 该引用指向的工作表是否受影响（null 表示公式所在表）
 * 规则（对齐 Excel）：
 *   插入：端点 >= at 的行/列 +count（区域端点各自平移，插入点落在区域中间时区域自动扩大）
 *   删除：端点 >= at+count 的 -count；落在 [at, at+count) 的端点钳到 at；
 *         单格引用或整个区域都落在删除范围内 → #REF!
 */
export function transformRefsForStructure(text, { axis, at, count, deleting, isTargetSheet }) {
  return mapFormulaRefs(text, ({ sheet, single, range }) => {
    if (isTargetSheet && !isTargetSheet(sheet)) return null;

    const shiftOne = (value, abs, role) => {
      if (!deleting) {
        return { value: value >= at ? value + count : value, dead: false };
      }
      if (value >= at + count) return { value: value - count, dead: false };
      if (value >= at) {
        // 起点缩到删除块所在行，终点缩到删除块上一行（Excel 的区域收缩语义）
        return { value: role === 'end' ? at - 1 : at, dead: true };
      }
      return { value, dead: false };
    };

    const apply = (row, col, colAbs, rowAbs, role) => {
      const r = axis === 'row' ? shiftOne(row, rowAbs, role) : { value: row, dead: false };
      const c = axis === 'col' ? shiftOne(col, colAbs, role) : { value: col, dead: false };
      return { ref: { row: r.value, col: c.value, colAbs, rowAbs }, dead: r.dead || c.dead };
    };

    const a = apply(single.row, single.col, single.colAbs, single.rowAbs, 'start');
    if (!range) {
      return a.dead ? '#REF!' : { single: a.ref, range: null };
    }
    const b = apply(range.row2, range.col2, range.col2Abs, range.row2Abs, 'end');
    if (a.dead && b.dead) return '#REF!';
    return {
      single: a.ref,
      range: {
        row2: b.ref.row,
        col2: b.ref.col,
        col2Abs: b.ref.colAbs,
        row2Abs: b.ref.rowAbs,
      },
    };
  });
}

// A1 记法与区域工具
// 行、列均从 0 开始，对外展示时 +1

const CELL_RE = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/;

export function colToName(col) {
  let name = '';
  let n = col + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

export function nameToCol(name) {
  let n = 0;
  for (const ch of name.toUpperCase()) {
    const code = ch.charCodeAt(0) - 64;
    if (code < 1 || code > 26) return -1;
    n = n * 26 + code;
  }
  return n - 1;
}

export function formatA1(row, col) {
  return colToName(col) + (row + 1);
}

export function parseA1(text) {
  const m = CELL_RE.exec(String(text).trim());
  if (!m) return null;
  const col = nameToCol(m[1]);
  const row = Number(m[2]) - 1;
  if (col < 0 || col > 16383 || row < 0 || row > 1048575) return null;
  return { row, col };
}

export function normalizeRange(r1, c1, r2, c2) {
  return {
    r1: Math.min(r1, r2),
    c1: Math.min(c1, c2),
    r2: Math.max(r1, r2),
    c2: Math.max(c1, c2),
  };
}

export function rangeLabel(range) {
  if (!range) return '';
  if (range.r1 === range.r2 && range.c1 === range.c2) {
    return formatA1(range.r1, range.c1);
  }
  return `${formatA1(range.r1, range.c1)}:${formatA1(range.r2, range.c2)}`;
}

export function quoteSheetName(name) {
  return /^[A-Za-z_\u4e00-\u9fa5][\w.\u4e00-\u9fa5]*$/.test(name)
    ? name
    : `'${String(name).replace(/'/g, "''")}'`;
}

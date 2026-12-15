// 公式值类型：number | string | boolean | XLError | Matrix

export class XLError {
  constructor(code) {
    this.code = code;
  }
}

export const ERR = (code) => new XLError(code);
export const isError = (v) => v instanceof XLError;

export const isMatrix = (v) => Boolean(v && v.__matrix === true);

export function matrix(rows, cols, cells) {
  return { __matrix: true, rows, cols, cells };
}

export function topLeft(v) {
  if (!isMatrix(v)) return v;
  return v.cells[0]?.[0] ?? '';
}

export function formatNumber(n) {
  if (!Number.isFinite(n)) return '#NUM!';
  if (n === 0) return '0';
  const abs = Math.abs(n);
  if (abs >= 1e15 || abs < 1e-9) {
    return n.toExponential(6).replace(/(\.\d*?)0+e/, '$1e').replace(/\.e/, 'e');
  }
  // 规避 0.1 + 0.2 这类浮点噪声
  return String(Number(n.toPrecision(12)));
}

export function formatValue(v) {
  if (isError(v)) return v.code;
  if (isMatrix(v)) return formatValue(topLeft(v));
  if (v === undefined || v === null) return '';
  if (typeof v === 'number') return formatNumber(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

export function toNumber(v) {
  if (isError(v)) return v;
  if (isMatrix(v)) return toNumber(topLeft(v));
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === undefined || v === null) return 0;
  const s = String(v).trim();
  if (s === '') return 0;
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) return Number(s);
  return ERR('#VALUE!');
}

export function toText(v) {
  if (isError(v)) return v.code;
  if (isMatrix(v)) return toText(topLeft(v));
  if (v === undefined || v === null) return '';
  if (typeof v === 'number') return formatNumber(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  return String(v);
}

export function toBool(v) {
  if (isError(v)) return v;
  if (isMatrix(v)) return toBool(topLeft(v));
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (v === undefined || v === null) return false;
  const s = String(v).trim();
  if (s === '') return false;
  const lower = s.toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  const n = toNumber(s);
  if (isError(n)) return ERR('#VALUE!');
  return n !== 0;
}

export function displayCellValue(value, format) {
  if (format) {
    const formatted = applyNumberFormat(value, format);
    if (formatted !== null) return formatted;
  }
  return formatValue(value);
}

// 只支持常见的 xlsx 数字格式子集：百分比、千分位、小数位、货币、日期
export function applyNumberFormat(value, format) {
  if (isError(value) || value === '' || value === undefined || value === null) return null;
  if (typeof value !== 'number') return null;
  const z = String(format).trim();
  if (!z || z === 'General') return null;

  if (isDateFormat(z)) {
    return formatExcelDate(value, z);
  }

  const percent = z.includes('%');
  const decimalMatch = z.match(/0\.(0+)/);
  const decimals = decimalMatch ? decimalMatch[1].length : 0;
  const grouped = /#,##/.test(z);
  const currency = pickCurrency(z);

  if (!/[0#]/.test(z) && !percent && !currency) return null;

  let n = percent ? value * 100 : value;
  let text = Math.abs(n).toFixed(decimals);
  let [intPart, fracPart] = text.split('.');
  if (grouped) intPart = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  text = fracPart ? `${intPart}.${fracPart}` : intPart;
  const sign = n < 0 ? '-' : '';
  if (percent) return `${sign}${text}%`;
  if (currency) return `${sign}${currency.prefix}${text}${currency.suffix}`;
  return `${sign}${text}`;
}

function pickCurrency(z) {
  const m = z.match(/"([^"]*[¥$€£][^"]*)"/);
  if (m) {
    const sym = m[1];
    return { prefix: sym, suffix: '' };
  }
  const bare = z.match(/([¥$€£])/);
  if (bare) return { prefix: bare[1], suffix: '' };
  if (/\u00a5|CNY/.test(z)) return { prefix: '¥', suffix: '' };
  return null;
}

const DATE_TOKENS = /(^|[^\\])[ymdhs]/i;

function isDateFormat(z) {
  const cleaned = z
    .replace(/"[^"]*"/g, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\\./g, '');
  if (/[%0#]/.test(cleaned.replace(/[ymdhs]/gi, ''))) return false;
  return DATE_TOKENS.test(cleaned) && /[ymd]/i.test(cleaned);
}

// Excel 序列日期以 1899-12-30 为 0（兼容 1900 闰年 bug 的常见实现）
export function excelSerialToDate(serial) {
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  return new Date(ms);
}

export function dateToExcelSerial(date) {
  return date.getTime() / 86400000 + 25569;
}

// 把本地墙钟时间当作 UTC 时间的序列号（供 TODAY/NOW 使用，UTC 约定本身不变）
export function localWallSerial(date) {
  return (date.getTime() - date.getTimezoneOffset() * 60000) / 86400000 + 25569;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

// 把日期格式解析成 token 列表：
// { type: 'y'|'m'|'d'|'h'|'s', len } 为同字母连续串；
// { type: 'ampm' } 为 AM/PM；{ type: 'text', value } 为字面量；[...] 直接丢弃
function parseDatePattern(pattern) {
  const tokens = [];
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern[i];
    const lower = ch.toLowerCase();
    if (ch === '"') {
      let j = i + 1;
      let value = '';
      while (j < pattern.length && pattern[j] !== '"') {
        value += pattern[j];
        j += 1;
      }
      tokens.push({ type: 'text', value });
      i = j + 1;
    } else if (ch === '\\') {
      tokens.push({ type: 'text', value: pattern[i + 1] ?? '' });
      i += 2;
    } else if (ch === '[') {
      const end = pattern.indexOf(']', i);
      i = end < 0 ? pattern.length : end + 1;
    } else if ('ymdhs'.includes(lower)) {
      let j = i;
      while (j < pattern.length && pattern[j].toLowerCase() === lower) j += 1;
      tokens.push({ type: lower, len: j - i });
      i = j;
    } else if (lower === 'a' && /^am\/pm/i.test(pattern.slice(i))) {
      tokens.push({ type: 'ampm' });
      i += 5;
    } else {
      tokens.push({ type: 'text', value: ch });
      i += 1;
    }
  }
  return tokens;
}

function formatExcelDate(serial, pattern) {
  const date = excelSerialToDate(serial);
  if (Number.isNaN(date.getTime())) return null;
  const pad = (n, len = 2) => String(n).padStart(len, '0');
  const y = date.getUTCFullYear();
  const mo = date.getUTCMonth() + 1;
  const d = date.getUTCDate();
  const h24 = date.getUTCHours();
  const mi = date.getUTCMinutes();
  const s = date.getUTCSeconds();
  const weekday = date.getUTCDay();

  const tokens = parseDatePattern(pattern);
  const hasAmPm = tokens.some((token) => token.type === 'ampm');

  let out = '';
  tokens.forEach((token, index) => {
    switch (token.type) {
      case 'text':
        out += token.value;
        return;
      case 'ampm':
        out += h24 < 12 ? 'AM' : 'PM';
        return;
      case 'y':
        out += token.len <= 2 ? pad(y % 100) : String(y);
        return;
      case 'd':
        if (token.len === 1) out += String(d);
        else if (token.len === 2) out += pad(d);
        else if (token.len === 3) out += WEEKDAYS[weekday].slice(0, 3);
        else out += WEEKDAYS[weekday];
        return;
      case 'h': {
        // 有 AM/PM 时按 12 小时制显示
        const hour = hasAmPm ? ((h24 + 11) % 12) + 1 : h24;
        out += token.len === 1 ? String(hour) : pad(hour);
        return;
      }
      case 's':
        out += token.len === 1 ? String(s) : pad(s);
        return;
      case 'm': {
        // m 紧跟在 h/hh 之后或紧邻 s/ss 之前时是分钟，否则是月份；
        // 判定邻接时跳过分隔符与字面量（如 hh:mm、hh"时"mm 都按分钟）
        let prev = index - 1;
        while (prev >= 0 && tokens[prev].type === 'text') prev -= 1;
        let next = index + 1;
        while (next < tokens.length && tokens[next].type === 'text') next += 1;
        const isMinute = (prev >= 0 && tokens[prev].type === 'h') || (next < tokens.length && tokens[next].type === 's');
        if (isMinute) {
          out += token.len === 1 ? String(mi) : pad(mi);
        } else if (token.len === 3) {
          out += MONTHS[mo - 1].slice(0, 3);
        } else if (token.len >= 4) {
          out += MONTHS[mo - 1];
        } else {
          out += token.len === 1 ? String(mo) : pad(mo);
        }
        return;
      }
      default:
    }
  });
  return out;
}

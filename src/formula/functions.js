// 内置函数实现（参数已求值）
import {
  ERR, isError, isMatrix, matrix, toNumber, toText, toBool,
  formatValue, applyNumberFormat, excelSerialToDate, dateToExcelSerial, localWallSerial,
} from './values.js';

export function firstError(value) {
  if (isError(value)) return value;
  if (isMatrix(value)) {
    for (const row of value.cells) {
      for (const cell of row) {
        if (isError(cell)) return cell;
      }
    }
  }
  return null;
}

function eachValue(args, fn) {
  for (const arg of args) {
    if (isMatrix(arg)) {
      for (const row of arg.cells) for (const cell of row) fn(cell);
    } else {
      fn(arg);
    }
  }
}

function numbers(args) {
  const out = [];
  eachValue(args, (v) => {
    if (typeof v === 'number') out.push(v);
    else if (typeof v === 'boolean') out.push(v ? 1 : 0);
  });
  return out;
}

function textOf(v) {
  return isMatrix(v) ? toText(v) : toText(v);
}

function scalar(v) {
  if (!isMatrix(v)) return v;
  // 保留空白（null）与空字符串的区别
  const cell = v.cells[0]?.[0];
  return cell === undefined ? '' : cell;
}

function roundTo(x, digits, mode = 'round') {
  const f = 10 ** digits;
  const scaled = Math.abs(x) * f;
  const eps = scaled * Number.EPSILON;
  let rounded;
  if (mode === 'up') rounded = Math.ceil(scaled - eps);
  else if (mode === 'down') rounded = Math.floor(scaled + eps);
  else rounded = Math.floor(scaled + 0.5 + eps);
  return (Math.sign(x) * rounded) / f;
}

// Excel 式松散比较：布尔只与布尔相等，数字与数字比较，其余按字符串（忽略大小写）
// 样本方差（除以 n-1），样本数不足返回 #DIV/0!
function varianceOf(args) {
  const nums = numbers(args);
  if (nums.length < 2) return ERR('#DIV/0!');
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  return nums.reduce((acc, v) => acc + (v - mean) ** 2, 0) / (nums.length - 1);
}

function looseEqual(a, b) {
  if (typeof a === 'boolean' || typeof b === 'boolean') {
    return typeof a === 'boolean' && typeof b === 'boolean' && a === b;
  }
  if (typeof a === 'number' && typeof b === 'number') return a === b;
  return String(a ?? '').toLowerCase() === String(b ?? '').toLowerCase();
}

// 混合类型排序按 Excel 规则：number < text < boolean
function looseLessEqual(a, b) {
  const rank = (v) => (typeof v === 'number' ? 0 : typeof v === 'boolean' ? 2 : 1);
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra < rb;
  if (ra === 0) return a <= b;
  if (ra === 2) return (a ? 1 : 0) <= (b ? 1 : 0);
  return String(a ?? '').toLowerCase() <= String(b ?? '').toLowerCase();
}

// 三值比较，供查找函数的近似匹配使用
function looseCompare(a, b) {
  if (looseEqual(a, b)) return 0;
  return looseLessEqual(a, b) ? -1 : 1;
}

function wildcardRegExp(text) {
  let source = '';
  for (const character of text) {
    if (character === '*') source += '.*';
    else if (character === '?') source += '.';
    else source += character.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, 'i');
}

// 把 SUMIF/COUNTIF 的条件编译成判定函数：
// 支持 = <> < <= > >=、数字比较、文本忽略大小写、* ? 通配符、空值条件
function compileCriterion(criteria) {
  let text = String(scalar(criteria) ?? '');
  let operator = '=';
  const operatorMatch = /^(<=|>=|<>|<|>|=)\s*([\s\S]*)$/.exec(text);
  if (operatorMatch) {
    operator = operatorMatch[1];
    text = operatorMatch[2];
  }
  const numericTarget = text !== '' && !Number.isNaN(Number(text)) ? Number(text) : null;
  const wildcard = /[*?]/.test(text) ? wildcardRegExp(text) : null;
  const isBlank = (value) => value === '' || value === undefined || value === null;

  const equal = (value) => {
    if (isBlank(value)) return text === '';
    if (typeof value === 'number' && numericTarget !== null) return value === numericTarget;
    if (wildcard) return wildcard.test(String(value));
    if (typeof value === 'number') return String(value) === text;
    return String(value).toLowerCase() === text.toLowerCase();
  };

  const compare = (value) => {
    const left = isBlank(value) ? '' : value;
    if (typeof left === 'number' && numericTarget !== null) return left - numericTarget;
    const a = String(left).toLowerCase();
    const b = text.toLowerCase();
    if (a === b) return 0;
    return a < b ? -1 : 1;
  };

  return (value) => {
    if (operator === '=') return equal(value);
    if (operator === '<>') return !equal(value);
    const difference = compare(value);
    if (operator === '<') return difference < 0;
    if (operator === '<=') return difference <= 0;
    if (operator === '>') return difference > 0;
    return difference >= 0;
  };
}

function asMatrix(value) {
  if (isMatrix(value)) return value;
  return { __matrix: true, rows: 1, cols: 1, cells: [[value]] };
}

// 收集 *IFS 系列的匹配坐标：args 从第一个条件区域起 critRange/crit 成对出现，
// 以第一个条件区域为锚点截断（与 SUMIF 的 sum_range 处理一致），全部条件满足才算匹配
function ifsPositions(args, start) {
  const tests = [];
  for (let i = start; i + 1 < args.length; i += 2) {
    tests.push({ range: asMatrix(args[i]), matches: compileCriterion(args[i + 1]) });
  }
  const anchor = tests.length ? tests[0].range : { rows: 0, cols: 0 };
  const positions = [];
  for (let row = 0; row < anchor.rows; row += 1) {
    for (let column = 0; column < anchor.cols; column += 1) {
      if (tests.every((test) => test.matches(test.range.cells[row]?.[column]))) {
        positions.push([row, column]);
      }
    }
  }
  return positions;
}

export const FUNCTIONS = {
  SUM: {
    fn: (args) => numbers(args).reduce((a, b) => a + b, 0),
  },
  PRODUCT: {
    fn: (args) => {
      const nums = numbers(args);
      return nums.length ? nums.reduce((a, b) => a * b, 1) : 0;
    },
  },
  AVERAGE: {
    fn: (args) => {
      const nums = numbers(args);
      return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : ERR('#DIV/0!');
    },
  },
  MIN: {
    fn: (args) => {
      const nums = numbers(args);
      return nums.length ? Math.min(...nums) : 0;
    },
  },
  MAX: {
    fn: (args) => {
      const nums = numbers(args);
      return nums.length ? Math.max(...nums) : 0;
    },
  },
  COUNT: {
    fn: (args) => {
      let count = 0;
      eachValue(args, (v) => {
        if (typeof v === 'number') count += 1;
      });
      return count;
    },
  },
  COUNTA: {
    fn: (args) => {
      let count = 0;
      eachValue(args, (v) => {
        if (v !== '' && v !== undefined && v !== null) count += 1;
      });
      return count;
    },
  },
  COUNTBLANK: {
    fn: (args) => {
      let count = 0;
      eachValue(args, (v) => {
        if (v === '' || v === undefined || v === null) count += 1;
      });
      return count;
    },
  },
  SUMIF: {
    fn: ([rangeValue, criteriaValue, sumValue]) => {
      const range = asMatrix(rangeValue);
      const matches = compileCriterion(criteriaValue);
      const sum = sumValue === undefined ? range : asMatrix(sumValue);
      let total = 0;
      for (let row = 0; row < range.rows; row += 1) {
        for (let column = 0; column < range.cols; column += 1) {
          if (!matches(range.cells[row][column])) continue;
          const addend = sum.cells[row]?.[column];
          if (isError(addend)) return addend;
          if (typeof addend === 'number') total += addend;
          else if (typeof addend === 'boolean') total += addend ? 1 : 0;
        }
      }
      return total;
    },
  },
  COUNTIF: {
    fn: ([rangeValue, criteriaValue]) => {
      const range = asMatrix(rangeValue);
      const matches = compileCriterion(criteriaValue);
      let count = 0;
      for (let row = 0; row < range.rows; row += 1) {
        for (let column = 0; column < range.cols; column += 1) {
          if (matches(range.cells[row][column])) count += 1;
        }
      }
      return count;
    },
  },
  AVERAGEIF: {
    fn: ([rangeValue, criteriaValue, averageValue]) => {
      const range = asMatrix(rangeValue);
      const matches = compileCriterion(criteriaValue);
      const averageRange = averageValue === undefined ? range : asMatrix(averageValue);
      let total = 0;
      let count = 0;
      for (let row = 0; row < range.rows; row += 1) {
        for (let column = 0; column < range.cols; column += 1) {
          if (!matches(range.cells[row][column])) continue;
          const value = averageRange.cells[row]?.[column];
          if (isError(value)) return value;
          if (typeof value === 'number') {
            total += value;
            count += 1;
          }
        }
      }
      return count ? total / count : ERR('#DIV/0!');
    },
  },
  ABS: { fn: ([x]) => {
    const n = toNumber(x);
    return isError(n) ? n : Math.abs(n);
  } },
  INT: { fn: ([x]) => {
    const n = toNumber(x);
    return isError(n) ? n : Math.floor(n);
  } },
  MOD: { fn: ([a, b]) => {
    const x = toNumber(a);
    const y = toNumber(b);
    if (isError(x)) return x;
    if (isError(y)) return y;
    if (y === 0) return ERR('#DIV/0!');
    return x - y * Math.floor(x / y);
  } },
  POWER: { fn: ([a, b]) => {
    const x = toNumber(a);
    const y = toNumber(b);
    if (isError(x)) return x;
    if (isError(y)) return y;
    const r = x ** y;
    return Number.isFinite(r) ? r : ERR('#NUM!');
  } },
  SQRT: { fn: ([x]) => {
    const n = toNumber(x);
    if (isError(n)) return n;
    return n < 0 ? ERR('#NUM!') : Math.sqrt(n);
  } },
  EXP: { fn: ([x]) => {
    const n = toNumber(x);
    return isError(n) ? n : Math.exp(n);
  } },
  LN: { fn: ([x]) => {
    const n = toNumber(x);
    if (isError(n)) return n;
    return n <= 0 ? ERR('#NUM!') : Math.log(n);
  } },
  LOG10: { fn: ([x]) => {
    const n = toNumber(x);
    if (isError(n)) return n;
    return n <= 0 ? ERR('#NUM!') : Math.log10(n);
  } },
  PI: { fn: () => Math.PI },
  RAND: { fn: () => Math.random() },
  RANDBETWEEN: { fn: ([a, b]) => {
    // 先 toNumber 判错再取整，避免错误对象被 Math 吞成 NaN
    const lowValue = toNumber(a);
    const highValue = toNumber(b);
    if (isError(lowValue)) return lowValue;
    if (isError(highValue)) return highValue;
    const low = Math.ceil(lowValue);
    const high = Math.floor(highValue);
    if (low > high) return ERR('#NUM!');
    return low + Math.floor(Math.random() * (high - low + 1));
  } },
  ROUND: { fn: ([x, d]) => {
    const n = toNumber(x);
    const digits = d === undefined ? 0 : toNumber(d);
    if (isError(n)) return n;
    if (isError(digits)) return digits;
    return roundTo(n, Math.trunc(digits), 'round');
  } },
  ROUNDUP: { fn: ([x, d]) => {
    const n = toNumber(x);
    const digits = d === undefined ? 0 : toNumber(d);
    if (isError(n)) return n;
    if (isError(digits)) return digits;
    return roundTo(n, Math.trunc(digits), 'up');
  } },
  ROUNDDOWN: { fn: ([x, d]) => {
    const n = toNumber(x);
    const digits = d === undefined ? 0 : toNumber(d);
    if (isError(n)) return n;
    if (isError(digits)) return digits;
    return roundTo(n, Math.trunc(digits), 'down');
  } },
  NOT: { fn: ([x]) => {
    const b = toBool(x);
    return isError(b) ? b : !b;
  } },
  LEN: { fn: ([x]) => textOf(x).length },
  LEFT: { fn: ([x, n]) => {
    const count = n === undefined ? 1 : Math.trunc(toNumber(n));
    if (isError(count)) return count;
    return textOf(x).slice(0, Math.max(0, count));
  } },
  RIGHT: { fn: ([x, n]) => {
    const text = textOf(x);
    const count = n === undefined ? 1 : Math.trunc(toNumber(n));
    if (isError(count)) return count;
    return count <= 0 ? '' : text.slice(-count);
  } },
  MID: { fn: ([x, start, len]) => {
    const s = Math.trunc(toNumber(start));
    const l = Math.trunc(toNumber(len));
    if (isError(s)) return s;
    if (isError(l)) return l;
    if (s < 1 || l < 0) return ERR('#VALUE!');
    return textOf(x).slice(s - 1, s - 1 + l);
  } },
  UPPER: { fn: ([x]) => textOf(x).toUpperCase() },
  LOWER: { fn: ([x]) => textOf(x).toLowerCase() },
  TRIM: { fn: ([x]) => textOf(x).trim().replace(/\s+/g, ' ') },
  SUBSTITUTE: { fn: ([x, oldText, newText, occurrence]) => {
    const text = textOf(x);
    const from = textOf(oldText);
    const to = textOf(newText);
    if (!from) return text;
    if (occurrence === undefined) return text.split(from).join(to);
    const n = Math.trunc(toNumber(occurrence));
    if (isError(n)) return n;
    if (n <= 0) return ERR('#VALUE!');
    let count = 0;
    return text.replaceAll(from, (match) => {
      count += 1;
      return count === n ? to : match;
    });
  } },
  REPT: { fn: ([x, n]) => {
    const count = Math.trunc(toNumber(n));
    if (isError(count)) return count;
    if (count < 0) return ERR('#VALUE!');
    return textOf(x).repeat(Math.min(count, 10000));
  } },
  CONCAT: {
    fn: (args) => {
      let out = '';
      eachValue(args, (v) => { out += toText(v); });
      return out;
    },
  },
  CONCATENATE: {
    fn: (args) => {
      let out = '';
      eachValue(args, (v) => { out += toText(v); });
      return out;
    },
  },
  TEXTJOIN: {
    fn: (args) => {
      const [delim, ignoreEmpty, ...rest] = args;
      const sep = toText(delim);
      const skip = toBool(ignoreEmpty);
      if (isError(skip)) return skip;
      const parts = [];
      eachValue(rest, (v) => {
        const text = toText(v);
        if (skip && text === '') return;
        parts.push(text);
      });
      return parts.join(sep);
    },
  },
  VALUE: { fn: ([x]) => toNumber(x) },
  TEXT: { fn: ([x, fmt]) => {
    const value = scalar(x);
    if (isError(value)) return value;
    const pattern = toText(fmt);
    const formatted = applyNumberFormat(value, pattern);
    return formatted ?? formatValue(value);
  } },
  ISNUMBER: { fn: ([x]) => typeof scalar(x) === 'number' },
  // Excel：ISTEXT("") 为 TRUE，空白单元格为 FALSE
  ISTEXT: { fn: ([x]) => typeof scalar(x) === 'string' },
  // Excel：含 ="" 公式的格子 ISBLANK 为 FALSE，只有真正空白才是 TRUE
  ISBLANK: { fn: ([x]) => {
    const v = scalar(x);
    return v === undefined || v === null;
  } },
  ISERROR: { fn: ([x]) => isError(scalar(x)) },

  VLOOKUP: { fn: ([needle, table, colArg, approxArg]) => {
    if (!isMatrix(table)) return ERR('#VALUE!');
    const col = toNumber(colArg);
    if (isError(col)) return col;
    if (col < 1 || col > table.cols) return ERR('#REF!');
    if (!table.rows) return ERR('#N/A');
    const key = scalar(needle);
    const approximate = approxArg === undefined ? true : toBool(approxArg);
    if (isError(approximate)) return approximate;
    let found = -1;
    for (let i = 0; i < table.rows; i += 1) {
      const candidate = table.cells[i][0];
      if (looseEqual(candidate, key)) {
        found = i;
        break;
      }
      if (approximate && looseLessEqual(candidate, key)) found = i;
    }
    if (found < 0) return ERR('#N/A');
    return table.cells[found][col - 1] ?? '';
  } },

  MATCH: { fn: ([needle, array, matchType]) => {
    if (!isMatrix(array)) return ERR('#N/A');
    const values = array.rows === 1
      ? array.cells[0]
      : array.cells.map((line) => line[0]);
    const key = scalar(needle);
    const mode = matchType === undefined ? 1 : toNumber(matchType);
    if (isError(mode)) return mode;
    let found = -1;
    for (let i = 0; i < values.length; i += 1) {
      if (looseEqual(values[i], key)) {
        found = i + 1;
        if (mode === 0) break;
      } else if (mode > 0 && looseLessEqual(values[i], key)) {
        found = i + 1;
      }
    }
    return found > 0 ? found : ERR('#N/A');
  } },

  INDEX: { fn: ([array, rowArg, colArg]) => {
    if (!isMatrix(array)) return ERR('#VALUE!');
    const row = toNumber(rowArg);
    if (isError(row)) return row;
    const col = colArg === undefined ? (array.rows === 1 ? row : 1) : toNumber(colArg);
    if (isError(col)) return col;
    if (row < 1 || col < 1 || row > array.rows || col > array.cols) return ERR('#REF!');
    return array.cells[row - 1][col - 1] ?? '';
  } },

  // TODAY/NOW 用本地墙钟序列号，避免 UTC 约定导致差 8 小时
  TODAY: { fn: () => Math.floor(localWallSerial(new Date())) },

  NOW: { fn: () => localWallSerial(new Date()) },

  DATE: { fn: ([y, m, d]) => {
    const year = toNumber(y);
    const month = toNumber(m);
    const day = toNumber(d);
    if (isError(year)) return year;
    if (isError(month)) return month;
    if (isError(day)) return day;
    const date = new Date(Date.UTC(1900, 0, 1));
    date.setUTCFullYear(year, month - 1, day);
    return dateToExcelSerial(date);
  } },

  YEAR: { fn: ([serial]) => {
    const n = toNumber(serial);
    if (isError(n)) return n;
    return excelSerialToDate(n).getUTCFullYear();
  } },

  MONTH: { fn: ([serial]) => {
    const n = toNumber(serial);
    if (isError(n)) return n;
    return excelSerialToDate(n).getUTCMonth() + 1;
  } },

  DAY: { fn: ([serial]) => {
    const n = toNumber(serial);
    if (isError(n)) return n;
    return excelSerialToDate(n).getUTCDate();
  } },

  SUMIFS: { fn: (args) => {
    const sum = asMatrix(args[0]);
    let total = 0;
    for (const [row, column] of ifsPositions(args, 1)) {
      const addend = sum.cells[row]?.[column];
      if (isError(addend)) return addend;
      if (typeof addend === 'number') total += addend;
      else if (typeof addend === 'boolean') total += addend ? 1 : 0;
    }
    return total;
  } },

  COUNTIFS: { fn: (args) => ifsPositions(args, 0).length },

  AVERAGEIFS: { fn: (args) => {
    const sum = asMatrix(args[0]);
    let total = 0;
    let count = 0;
    for (const [row, column] of ifsPositions(args, 1)) {
      const value = sum.cells[row]?.[column];
      if (isError(value)) return value;
      if (typeof value === 'number') {
        total += value;
        count += 1;
      }
    }
    return count ? total / count : ERR('#DIV/0!');
  } },

  MAXIFS: { fn: (args) => {
    const sum = asMatrix(args[0]);
    let result = null;
    for (const [row, column] of ifsPositions(args, 1)) {
      const value = sum.cells[row]?.[column];
      if (isError(value)) return value;
      const n = typeof value === 'number' ? value : typeof value === 'boolean' ? (value ? 1 : 0) : null;
      if (n !== null && (result === null || n > result)) result = n;
    }
    return result ?? 0;
  } },

  MINIFS: { fn: (args) => {
    const sum = asMatrix(args[0]);
    let result = null;
    for (const [row, column] of ifsPositions(args, 1)) {
      const value = sum.cells[row]?.[column];
      if (isError(value)) return value;
      const n = typeof value === 'number' ? value : typeof value === 'boolean' ? (value ? 1 : 0) : null;
      if (n !== null && (result === null || n < result)) result = n;
    }
    return result ?? 0;
  } },

  HLOOKUP: { fn: ([needle, table, rowArg, approxArg]) => {
    if (!isMatrix(table)) return ERR('#VALUE!');
    const row = toNumber(rowArg);
    if (isError(row)) return row;
    if (row < 1 || row > table.rows) return ERR('#REF!');
    if (!table.cols) return ERR('#N/A');
    const key = scalar(needle);
    const approximate = approxArg === undefined ? true : toBool(approxArg);
    if (isError(approximate)) return approximate;
    let found = -1;
    for (let i = 0; i < table.cols; i += 1) {
      const candidate = table.cells[0][i];
      if (looseEqual(candidate, key)) {
        found = i;
        break;
      }
      if (approximate && looseLessEqual(candidate, key)) found = i;
    }
    if (found < 0) return ERR('#N/A');
    return table.cells[row - 1][found] ?? '';
  } },

  XLOOKUP: { fn: ([needle, lookupArray, returnArray, ifNotFound, matchMode, searchMode]) => {
    if (!isMatrix(lookupArray)) return ERR('#VALUE!');
    const key = scalar(needle);
    const mode = matchMode === undefined ? 0 : Math.trunc(toNumber(matchMode));
    if (isError(mode)) return mode;
    const search = searchMode === undefined ? 1 : Math.trunc(toNumber(searchMode));
    if (isError(search)) return search;
    const alongRow = lookupArray.rows === 1;
    const size = alongRow ? lookupArray.cols : lookupArray.rows;
    const at = (i) => (alongRow ? lookupArray.cells[0][i] : lookupArray.cells[i][0]);
    const exact = (candidate) => (mode === 2
      ? wildcardRegExp(String(key ?? '')).test(String(candidate ?? ''))
      : looseEqual(candidate, key));
    const order = [];
    for (let i = 0; i < size; i += 1) order.push(i);
    if (search < 0) order.reverse();
    let found = -1;
    let fallback = -1;
    for (const i of order) {
      const candidate = at(i);
      if (exact(candidate)) {
        found = i;
        break;
      }
      if (mode === -1 || mode === 1) {
        // 近似匹配：-1 取小于等于的最大值，1 取大于等于的最小值
        const cmp = looseCompare(candidate, key);
        if (mode === -1 ? cmp < 0 : cmp > 0) {
          if (fallback < 0 || (mode === -1 ? looseCompare(at(fallback), candidate) < 0 : looseCompare(at(fallback), candidate) > 0)) {
            fallback = i;
          }
        }
      }
    }
    if (found < 0) found = fallback;
    if (found < 0) return ifNotFound === undefined || ifNotFound === null ? ERR('#N/A') : ifNotFound;
    if (!isMatrix(returnArray)) return returnArray;
    return (alongRow ? returnArray.cells[0]?.[found] : returnArray.cells[found]?.[0]) ?? '';
  } },

  LARGE: { fn: ([array, k]) => {
    const nth = Math.trunc(toNumber(k));
    if (isError(nth)) return nth;
    const nums = numbers([array]).sort((a, b) => b - a);
    if (nth < 1 || nth > nums.length) return ERR('#NUM!');
    return nums[nth - 1];
  } },

  SMALL: { fn: ([array, k]) => {
    const nth = Math.trunc(toNumber(k));
    if (isError(nth)) return nth;
    const nums = numbers([array]).sort((a, b) => a - b);
    if (nth < 1 || nth > nums.length) return ERR('#NUM!');
    return nums[nth - 1];
  } },

  RANK: { fn: ([numberArg, ref, orderArg]) => {
    const target = toNumber(numberArg);
    if (isError(target)) return target;
    const order = orderArg === undefined ? 0 : toNumber(orderArg);
    if (isError(order)) return order;
    const nums = numbers([ref]);
    if (!nums.includes(target)) return ERR('#N/A');
    // order 为 0 或省略按降序排名（最大为 1），否则升序
    const better = order === 0
      ? nums.filter((v) => v > target).length
      : nums.filter((v) => v < target).length;
    return better + 1;
  } },

  MEDIAN: { fn: (args) => {
    const nums = numbers(args).sort((a, b) => a - b);
    if (!nums.length) return ERR('#NUM!');
    const mid = nums.length >> 1;
    return nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  } },

  STDEV: { fn: (args) => {
    const v = varianceOf(args);
    return isError(v) ? v : Math.sqrt(v);
  } },

  VAR: { fn: (args) => varianceOf(args) },

  FIND: { fn: ([find, within, start]) => {
    const needle = textOf(find);
    const text = textOf(within);
    const from = start === undefined ? 1 : Math.trunc(toNumber(start));
    if (isError(from)) return from;
    if (from < 1 || from > text.length + 1) return ERR('#VALUE!');
    // 区分大小写
    const index = text.indexOf(needle, from - 1);
    return index < 0 ? ERR('#VALUE!') : index + 1;
  } },

  SEARCH: { fn: ([find, within, start]) => {
    const pattern = textOf(find);
    const text = textOf(within);
    const from = start === undefined ? 1 : Math.trunc(toNumber(start));
    if (isError(from)) return from;
    if (from < 1 || from > text.length + 1) return ERR('#VALUE!');
    // 不区分大小写，支持 * ? 通配符
    let source = '';
    for (const character of pattern) {
      if (character === '*') source += '.*';
      else if (character === '?') source += '.';
      else source += character.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    const match = new RegExp(source, 'i').exec(text.slice(from - 1));
    return match ? match.index + from : ERR('#VALUE!');
  } },

  REPLACE: { fn: ([oldText, start, len, newText]) => {
    const text = textOf(oldText);
    const from = Math.trunc(toNumber(start));
    const count = Math.trunc(toNumber(len));
    if (isError(from)) return from;
    if (isError(count)) return count;
    if (from < 1 || count < 0) return ERR('#VALUE!');
    return text.slice(0, from - 1) + textOf(newText) + text.slice(from - 1 + count);
  } },

  PROPER: { fn: ([x]) => {
    const text = textOf(x);
    let out = '';
    let newWord = true;
    for (const character of text) {
      if (/[A-Za-z]/.test(character)) {
        out += newWord ? character.toUpperCase() : character.toLowerCase();
        newWord = false;
      } else {
        out += character;
        newWord = true;
      }
    }
    return out;
  } },

  CHAR: { fn: ([n]) => {
    const code = Math.trunc(toNumber(n));
    if (isError(code)) return code;
    if (code < 1 || code > 255) return ERR('#VALUE!');
    return String.fromCharCode(code);
  } },

  CODE: { fn: ([x]) => {
    const text = textOf(x);
    if (!text.length) return ERR('#VALUE!');
    return text.charCodeAt(0);
  } },

  NA: { fn: () => ERR('#N/A') },
};

export const FUNCTION_NAMES = Object.keys(FUNCTIONS);

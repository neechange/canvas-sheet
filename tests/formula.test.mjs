import test from 'node:test';
import assert from 'node:assert/strict';

import { colToName, nameToCol, parseA1, formatA1, rangeLabel } from '../src/core/refs.js';
import { createWorkbook, createSheet, setCell, getCell } from '../src/core/model.js';
import { FormulaEngine } from '../src/formula/engine.js';
import { isError, formatValue, applyNumberFormat, excelSerialToDate, localWallSerial } from '../src/formula/values.js';

function makeEngine() {
  const sheet = createSheet({ name: 'Sheet1' });
  const sheet2 = createSheet({ name: '参数' });
  const wb = createWorkbook({ sheets: [sheet, sheet2] });
  return { engine: new FormulaEngine(wb), sheet, sheet2, wb };
}

function evalFormula(engine, sheet, formula) {
  const ast = engine.getAst(formula);
  if (ast.type === 'error') return { error: ast.code };
  return engine.evaluate(ast, sheet);
}

test('A1 引用转换', () => {
  assert.equal(colToName(0), 'A');
  assert.equal(colToName(25), 'Z');
  assert.equal(colToName(26), 'AA');
  assert.equal(colToName(701), 'ZZ');
  assert.equal(colToName(702), 'AAA');
  assert.equal(nameToCol('A'), 0);
  assert.equal(nameToCol('aa'), 26);
  assert.equal(nameToCol('XFD'), 16383);
  assert.deepEqual(parseA1('B3'), { row: 2, col: 1 });
  assert.deepEqual(parseA1('$AA$10'), { row: 9, col: 26 });
  assert.equal(parseA1('A0'), null);
  assert.equal(formatA1(9, 26), 'AA10');
  assert.equal(rangeLabel({ r1: 0, c1: 0, r2: 1, c2: 1 }), 'A1:B2');
});

test('单元格读写', () => {
  const sheet = createSheet();
  setCell(sheet, 1, 2, { v: 42 });
  assert.deepEqual(getCell(sheet, 1, 2), { v: 42 });
  setCell(sheet, 1, 2, null);
  assert.equal(getCell(sheet, 1, 2), undefined);
});

test('四则运算与优先级', () => {
  const { engine, sheet } = makeEngine();
  assert.equal(evalFormula(engine, sheet, '=1+2*3'), 7);
  assert.equal(evalFormula(engine, sheet, '=(1+2)*3'), 9);
  assert.equal(evalFormula(engine, sheet, '=-2^2'), 4);
  assert.equal(evalFormula(engine, sheet, '=2^3^2'), 512);
  assert.equal(evalFormula(engine, sheet, '=10/4'), 2.5);
  assert.equal(evalFormula(engine, sheet, '=1/0').code, '#DIV/0!');
  assert.equal(evalFormula(engine, sheet, '=50%*2'), 1);
  assert.equal(evalFormula(engine, sheet, '=1+50%'), 1.5);
});

test('字符串与比较', () => {
  const { engine, sheet } = makeEngine();
  assert.equal(evalFormula(engine, sheet, '="a"&"b"'), 'ab');
  assert.equal(evalFormula(engine, sheet, '="a"&1'), 'a1');
  assert.equal(evalFormula(engine, sheet, '=1<2'), true);
  assert.equal(evalFormula(engine, sheet, '="a"="A"'), true);
  assert.equal(evalFormula(engine, sheet, '=1<>2'), true);
  assert.equal(evalFormula(engine, sheet, '=2>=2'), true);
  assert.equal(evalFormula(engine, sheet, '=TRUE'), true);
});

test('SUMIF / COUNTIF / AVERAGEIF', () => {
  const { engine, sheet } = makeEngine();
  const rows = [
    ['苹果', 10],
    ['香蕉', 20],
    ['苹果', 30],
    ['橙子', 40],
    ['苹果', ''],
  ];
  rows.forEach(([name, amount], index) => {
    setCell(sheet, index, 0, { v: name });
    if (amount !== '') setCell(sheet, index, 1, { v: amount });
  });
  assert.equal(evalFormula(engine, sheet, '=SUMIF(A1:A5,"苹果",B1:B5)'), 40);
  assert.equal(evalFormula(engine, sheet, '=SUMIF(B1:B5,">15")'), 90);
  assert.equal(evalFormula(engine, sheet, '=SUMIF(A1:A5,"<>苹果",B1:B5)'), 60);
  assert.equal(evalFormula(engine, sheet, '=SUMIF(B1:B5,">15",B1:B5)'), 90);
  assert.equal(evalFormula(engine, sheet, '=SUMIF(B1:B5,">=20",B1:B5)'), 90);
  assert.equal(evalFormula(engine, sheet, '=SUMIF(B1:B5,"<20",B1:B5)'), 10);
  assert.equal(evalFormula(engine, sheet, '=COUNTIF(A1:A5,"苹果")'), 3);
  assert.equal(evalFormula(engine, sheet, '=COUNTIF(B1:B5,">0")'), 4);
  assert.equal(evalFormula(engine, sheet, '=COUNTIF(A1:A5,"*果")'), 3);
  assert.equal(evalFormula(engine, sheet, '=COUNTIF(A1:A5,"?果")'), 3);
  assert.equal(evalFormula(engine, sheet, '=AVERAGEIF(A1:A5,"苹果",B1:B5)'), 20);
  assert.equal(evalFormula(engine, sheet, '=AVERAGEIF(A1:A5,"西瓜",B1:B5)').code, '#DIV/0!');
});

test('区域引用与聚合函数', () => {
  const { engine, sheet } = makeEngine();
  setCell(sheet, 0, 0, { v: 1 });
  setCell(sheet, 1, 0, { v: 2 });
  setCell(sheet, 2, 0, { v: 3 });
  setCell(sheet, 0, 1, { v: 10 });
  setCell(sheet, 1, 1, { v: 20 });
  assert.equal(evalFormula(engine, sheet, '=SUM(A1:A3)'), 6);
  assert.equal(evalFormula(engine, sheet, '=SUM(A1:B2)'), 33);
  assert.equal(evalFormula(engine, sheet, '=AVERAGE(A1:A3)'), 2);
  assert.equal(evalFormula(engine, sheet, '=MAX(A1:B2)'), 20);
  assert.equal(evalFormula(engine, sheet, '=MIN(A1:B2)'), 1);
  assert.equal(evalFormula(engine, sheet, '=COUNT(A1:B3)'), 5);
  assert.equal(evalFormula(engine, sheet, '=COUNTA(A1:B3)'), 5);
  assert.equal(evalFormula(engine, sheet, '=SUM(1,2,3)'), 6);
  assert.equal(evalFormula(engine, sheet, '=SUM(A1,A2)'), 3);
});

test('逻辑函数是惰性求值', () => {
  const { engine, sheet } = makeEngine();
  assert.equal(evalFormula(engine, sheet, '=IF(TRUE,1,1/0)'), 1);
  assert.equal(evalFormula(engine, sheet, '=IF(1/0,1,2)').code, '#DIV/0!');
  assert.equal(evalFormula(engine, sheet, '=IF(FALSE,1)'), false);
  assert.equal(evalFormula(engine, sheet, '=IFERROR(1/0,"x")'), 'x');
  assert.equal(evalFormula(engine, sheet, '=AND(TRUE,1)'), true);
  assert.equal(evalFormula(engine, sheet, '=AND(TRUE,FALSE)'), false);
  assert.equal(evalFormula(engine, sheet, '=OR(FALSE,1/0)').code, '#DIV/0!');
  assert.equal(evalFormula(engine, sheet, '=OR(TRUE,1/0)'), true);
});

test('文本函数', () => {
  const { engine, sheet } = makeEngine();
  assert.equal(evalFormula(engine, sheet, '=LEN("hello")'), 5);
  assert.equal(evalFormula(engine, sheet, '=LEFT("hello",2)'), 'he');
  assert.equal(evalFormula(engine, sheet, '=RIGHT("hello",2)'), 'lo');
  assert.equal(evalFormula(engine, sheet, '=MID("hello",2,3)'), 'ell');
  assert.equal(evalFormula(engine, sheet, '=UPPER("ab")'), 'AB');
  assert.equal(evalFormula(engine, sheet, '=SUBSTITUTE("a-b-c","-","+")'), 'a+b+c');
  assert.equal(evalFormula(engine, sheet, '=SUBSTITUTE("a-b-c","-","+",1)'), 'a+b-c');
  assert.equal(evalFormula(engine, sheet, '=TRIM("  a   b  ")'), 'a b');
  assert.equal(evalFormula(engine, sheet, '=TEXTJOIN("-",TRUE,"a","","b")'), 'a-b');
});

test('单元格公式、依赖与循环引用', () => {
  const { engine, sheet } = makeEngine();
  setCell(sheet, 0, 0, { v: 10 });
  setCell(sheet, 1, 0, { f: '=A1*2' });
  setCell(sheet, 2, 0, { f: '=A2+5' });
  assert.equal(engine.getValue(sheet, 1, 0), 20);
  assert.equal(engine.getValue(sheet, 2, 0), 25);

  setCell(sheet, 0, 2, { f: '=C1' });
  assert.equal(engine.getValue(sheet, 0, 2).code, '#CYCLE!');
});

test('跨工作表引用', () => {
  const { engine, sheet, sheet2 } = makeEngine();
  setCell(sheet2, 0, 1, { v: 0.06 });
  setCell(sheet, 0, 0, { v: 100 });
  setCell(sheet, 0, 1, { f: '=A1*(1-参数!B1)' });
  setCell(sheet, 0, 2, { f: "=A1*(1-'参数'!$B$1)" });
  assert.equal(engine.getValue(sheet, 0, 1), 94);
  assert.equal(engine.getValue(sheet, 0, 2), 94);
  setCell(sheet, 0, 3, { f: '=不存在!A1' });
  assert.equal(engine.getValue(sheet, 0, 3).code, '#REF!');
});

test('未知名称与语法错误', () => {
  const { engine, sheet } = makeEngine();
  const unknown = evalFormula(engine, sheet, '=FOO(1)');
  assert.ok(isError(unknown));
  assert.equal(unknown.code, '#NAME?');
  assert.equal(engine.getAst('=1+').type, 'error');
  assert.equal(engine.getAst('=SUM(1,2').type, 'error');
  assert.equal(evalFormula(engine, sheet, '=IFNA(NA(),1)'), 1);
  assert.equal(evalFormula(engine, sheet, '=IFNA(1/0,2)').code, '#DIV/0!');
  assert.equal(evalFormula(engine, sheet, '=IFNA(#N/A,2)'), 2);
});

test('数字格式显示', () => {
  assert.equal(applyNumberFormat(0.0612, '0.00%'), '6.12%');
  assert.equal(applyNumberFormat(1234567.891, '#,##0.00'), '1,234,567.89');
  assert.equal(applyNumberFormat(42, '0'), '42');
  assert.equal(applyNumberFormat(-5, '0.00'), '-5.00');
  assert.equal(applyNumberFormat(-1234.5, '¥#,##0.00'), '-¥1,234.50');
  assert.equal(applyNumberFormat(1234.5, '¥#,##0.00'), '¥1,234.50');
  assert.equal(formatValue(0.1 + 0.2), '0.3');
  assert.equal(formatValue(1e16), '1e+16');
});

test('Excel 日期序列', () => {
  const d = excelSerialToDate(45292); // 2024-01-01
  assert.equal(d.getUTCFullYear(), 2024);
  assert.equal(d.getUTCMonth(), 0);
  assert.equal(d.getUTCDate(), 1);
  assert.equal(applyNumberFormat(45292, 'yyyy-mm-dd'), '2024-01-01');
  assert.equal(applyNumberFormat(45292, 'yyyy/m/d'), '2024/1/1');
});

test('空值契约：空白单元格与空字符串', () => {
  const { engine, sheet } = makeEngine();
  setCell(sheet, 0, 0, { f: '=""' });
  // A1 是空字符串，B1 是空白
  assert.equal(evalFormula(engine, sheet, '=ISBLANK(A1)'), false);
  assert.equal(evalFormula(engine, sheet, '=ISBLANK(B1)'), true);
  assert.equal(evalFormula(engine, sheet, '=ISBLANK("")'), false);
  assert.equal(evalFormula(engine, sheet, '=ISTEXT(A1)'), true);
  assert.equal(evalFormula(engine, sheet, '=ISTEXT("")'), true);
  assert.equal(evalFormula(engine, sheet, '=ISTEXT(B1)'), false);
  assert.equal(evalFormula(engine, sheet, '=COUNTBLANK(A1:B1)'), 2);
  assert.equal(evalFormula(engine, sheet, '=B1'), null);
  assert.equal(evalFormula(engine, sheet, '=B1&"x"'), 'x');
  assert.equal(evalFormula(engine, sheet, '=B1=0'), true);
  assert.equal(evalFormula(engine, sheet, '=SUM(B1)'), 0);
});

test('日期时间格式渲染', () => {
  const serial = 45292 + 0.6041666666666666; // 2024-01-01 14:30:00
  // m 在 h 之后 / s 之前是分钟
  assert.equal(applyNumberFormat(serial, 'hh:mm'), '14:30');
  assert.equal(applyNumberFormat(serial, 'h:m:s'), '14:30:0');
  assert.equal(applyNumberFormat(serial, 'm:ss'), '30:00');
  assert.equal(applyNumberFormat(serial, 'mm:ss'), '30:00');
  // 大小写不敏感
  assert.equal(applyNumberFormat(45292, 'yyyy-MM-dd'), '2024-01-01');
  assert.equal(applyNumberFormat(45292, 'MM/dd/yyyy'), '01/01/2024');
  assert.equal(applyNumberFormat(45292, 'YYYY-M-D'), '2024-1-1');
  // AM/PM 与 12 小时制
  assert.equal(applyNumberFormat(serial, 'h:mm AM/PM'), '2:30 PM');
  assert.equal(applyNumberFormat(45292 + 0.010416666666666666, 'hh:mm AM/PM'), '12:15 AM');
  // 星期、引号字面量、转义、方括号丢弃
  assert.equal(applyNumberFormat(45292, 'ddd'), 'Mon');
  assert.equal(applyNumberFormat(45292, 'dddd'), 'Monday');
  assert.equal(applyNumberFormat(45292, '"日期："yyyy'), '日期：2024');
  assert.equal(applyNumberFormat(45292, 'yyyy\\-mm'), '2024-01');
  assert.equal(applyNumberFormat(45292, '[红色]yyyy-mm-dd'), '2024-01-01');
});

test('RANDBETWEEN 错误参数', () => {
  const { engine, sheet } = makeEngine();
  assert.equal(evalFormula(engine, sheet, '=RANDBETWEEN("a",5)').code, '#VALUE!');
  assert.equal(evalFormula(engine, sheet, '=RANDBETWEEN(5,"x")').code, '#VALUE!');
  assert.equal(evalFormula(engine, sheet, '=RANDBETWEEN(5,1)').code, '#NUM!');
  assert.equal(evalFormula(engine, sheet, '=RANDBETWEEN(3,3)'), 3);
  const value = evalFormula(engine, sheet, '=RANDBETWEEN(1,3)');
  assert.ok(Number.isInteger(value) && value >= 1 && value <= 3);
});

test('查找比较：布尔与数字不混淆', () => {
  const { engine, sheet } = makeEngine();
  setCell(sheet, 0, 0, { v: 2 });
  setCell(sheet, 1, 0, { v: 3 });
  setCell(sheet, 0, 1, { v: 'a' });
  setCell(sheet, 1, 1, { v: 'b' });
  assert.equal(evalFormula(engine, sheet, '=VLOOKUP(3,A1:B2,2,FALSE)'), 'b');
  assert.equal(evalFormula(engine, sheet, '=VLOOKUP("3",A1:B2,2,FALSE)'), 'b');
  assert.equal(evalFormula(engine, sheet, '=VLOOKUP(TRUE,A1:B2,1,FALSE)').code, '#N/A');
  assert.equal(evalFormula(engine, sheet, '=VLOOKUP(FALSE,A1:B2,1,FALSE)').code, '#N/A');
  assert.equal(evalFormula(engine, sheet, '=MATCH(TRUE,A1:A2,0)').code, '#N/A');
  assert.equal(evalFormula(engine, sheet, '=MATCH(3,A1:A2,0)'), 2);
});

test('SUMIFS / COUNTIFS / AVERAGEIFS / MAXIFS / MINIFS', () => {
  const { engine, sheet } = makeEngine();
  const rows = [
    ['苹果', '甲', 10],
    ['香蕉', '甲', 20],
    ['苹果', '乙', 30],
    ['橙子', '乙', 40],
    ['苹果', '甲', 50],
  ];
  rows.forEach(([name, group, amount], index) => {
    setCell(sheet, index, 0, { v: name });
    setCell(sheet, index, 1, { v: group });
    setCell(sheet, index, 2, { v: amount });
  });
  assert.equal(evalFormula(engine, sheet, '=SUMIFS(C1:C5,A1:A5,"苹果",B1:B5,"甲")'), 60);
  assert.equal(evalFormula(engine, sheet, '=SUMIFS(C1:C5,A1:A5,"苹果")'), 90);
  assert.equal(evalFormula(engine, sheet, '=SUMIFS(C1:C5,A1:A5,"西瓜")'), 0);
  assert.equal(evalFormula(engine, sheet, '=COUNTIFS(A1:A5,"苹果",B1:B5,"甲")'), 2);
  assert.equal(evalFormula(engine, sheet, '=COUNTIFS(C1:C5,">20")'), 3);
  assert.equal(evalFormula(engine, sheet, '=AVERAGEIFS(C1:C5,A1:A5,"苹果")'), 30);
  assert.equal(evalFormula(engine, sheet, '=AVERAGEIFS(C1:C5,A1:A5,"西瓜")').code, '#DIV/0!');
  assert.equal(evalFormula(engine, sheet, '=MAXIFS(C1:C5,A1:A5,"苹果",B1:B5,"甲")'), 50);
  assert.equal(evalFormula(engine, sheet, '=MINIFS(C1:C5,A1:A5,"苹果")'), 10);
});

test('HLOOKUP / XLOOKUP', () => {
  const { engine, sheet } = makeEngine();
  // 第一行是键、第二行是值（横向查找）
  setCell(sheet, 0, 0, { v: 10 });
  setCell(sheet, 0, 1, { v: 20 });
  setCell(sheet, 0, 2, { v: 30 });
  setCell(sheet, 1, 0, { v: 'a' });
  setCell(sheet, 1, 1, { v: 'b' });
  setCell(sheet, 1, 2, { v: 'c' });
  // A5:A7 是键、B5:B7 是值（纵向查找）
  setCell(sheet, 4, 0, { v: 10 });
  setCell(sheet, 5, 0, { v: 20 });
  setCell(sheet, 6, 0, { v: 30 });
  setCell(sheet, 4, 1, { v: 'x' });
  setCell(sheet, 5, 1, { v: 'y' });
  setCell(sheet, 6, 1, { v: 'z' });
  assert.equal(evalFormula(engine, sheet, '=HLOOKUP(20,A1:C2,2,FALSE)'), 'b');
  assert.equal(evalFormula(engine, sheet, '=HLOOKUP(99,A1:C2,2,FALSE)').code, '#N/A');
  assert.equal(evalFormula(engine, sheet, '=HLOOKUP(25,A1:C2,2)'), 'b'); // 近似匹配取最大不超过
  assert.equal(evalFormula(engine, sheet, '=XLOOKUP(20,A1:C1,A2:C2)'), 'b');
  assert.equal(evalFormula(engine, sheet, '=XLOOKUP(30,A5:A7,B5:B7)'), 'z');
  assert.equal(evalFormula(engine, sheet, '=XLOOKUP(99,A5:A7,B5:B7)').code, '#N/A');
  assert.equal(evalFormula(engine, sheet, '=XLOOKUP(99,A5:A7,B5:B7,"none")'), 'none');
  assert.equal(evalFormula(engine, sheet, '=XLOOKUP(25,A5:A7,B5:B7,,-1)'), 'y');
  assert.equal(evalFormula(engine, sheet, '=XLOOKUP(15,A5:A7,B5:B7,,1)'), 'y');
  assert.equal(evalFormula(engine, sheet, '=XLOOKUP("z",B5:B7,A5:A7)'), 30);
});

test('统计函数 LARGE / SMALL / RANK / MEDIAN / STDEV / VAR', () => {
  const { engine, sheet } = makeEngine();
  [1, 2, 3, 4].forEach((value, index) => setCell(sheet, index, 0, { v: value }));
  assert.equal(evalFormula(engine, sheet, '=LARGE(A1:A4,1)'), 4);
  assert.equal(evalFormula(engine, sheet, '=LARGE(A1:A4,2)'), 3);
  assert.equal(evalFormula(engine, sheet, '=SMALL(A1:A4,2)'), 2);
  assert.equal(evalFormula(engine, sheet, '=LARGE(A1:A4,5)').code, '#NUM!');
  assert.equal(evalFormula(engine, sheet, '=SMALL(A1:A4,0)').code, '#NUM!');
  assert.equal(evalFormula(engine, sheet, '=RANK(4,A1:A4)'), 1);
  assert.equal(evalFormula(engine, sheet, '=RANK(3,A1:A4)'), 2);
  assert.equal(evalFormula(engine, sheet, '=RANK(1,A1:A4,1)'), 1);
  assert.equal(evalFormula(engine, sheet, '=RANK(9,A1:A4)').code, '#N/A');
  assert.equal(evalFormula(engine, sheet, '=MEDIAN(A1:A4)'), 2.5);
  assert.equal(evalFormula(engine, sheet, '=MEDIAN(1,3,5)'), 3);
  assert.equal(evalFormula(engine, sheet, '=MEDIAN()').code, '#NUM!');
  const variance = evalFormula(engine, sheet, '=VAR(A1:A4)');
  assert.ok(Math.abs(variance - 5 / 3) < 1e-12);
  const stdev = evalFormula(engine, sheet, '=STDEV(A1:A4)');
  assert.ok(Math.abs(stdev - Math.sqrt(5 / 3)) < 1e-12);
  assert.equal(evalFormula(engine, sheet, '=VAR(1)').code, '#DIV/0!');
});

test('补充文本函数', () => {
  const { engine, sheet } = makeEngine();
  assert.equal(evalFormula(engine, sheet, '=FIND("B","aBc")'), 2);
  assert.equal(evalFormula(engine, sheet, '=FIND("b","aBc")').code, '#VALUE!');
  assert.equal(evalFormula(engine, sheet, '=FIND("b","aBc",3)').code, '#VALUE!');
  assert.equal(evalFormula(engine, sheet, '=SEARCH("b","aBc")'), 2);
  assert.equal(evalFormula(engine, sheet, '=SEARCH("b*","aBc")'), 2);
  assert.equal(evalFormula(engine, sheet, '=SEARCH("?c","aBc")'), 2);
  assert.equal(evalFormula(engine, sheet, '=SEARCH("x","aBc")').code, '#VALUE!');
  assert.equal(evalFormula(engine, sheet, '=REPLACE("abcdef",3,2,"XY")'), 'abXYef');
  assert.equal(evalFormula(engine, sheet, '=PROPER("hello world")'), 'Hello World');
  assert.equal(evalFormula(engine, sheet, '=CHAR(65)'), 'A');
  assert.equal(evalFormula(engine, sheet, '=CODE("A")'), 65);
  assert.equal(evalFormula(engine, sheet, '=CODE("")').code, '#VALUE!');
  assert.equal(evalFormula(engine, sheet, '=NA()').code, '#N/A');
});

test('TODAY / NOW 使用本地墙钟时间', () => {
  const { engine, sheet } = makeEngine();
  const today = evalFormula(engine, sheet, '=TODAY()');
  assert.equal(today, Math.floor(localWallSerial(new Date())));
  const now = evalFormula(engine, sheet, '=NOW()');
  // 与本地时间相差不超过一分钟
  assert.ok(Math.abs(now - localWallSerial(new Date())) < 1 / 1440);
  // 按本地墙钟显示小时（isDateFormat 保持原判定，用 hh:mm 验证）
  const hour = String(new Date().getHours()).padStart(2, '0');
  assert.ok(applyNumberFormat(evalFormula(engine, sheet, '=NOW()'), 'hh:mm').startsWith(`${hour}:`));
});

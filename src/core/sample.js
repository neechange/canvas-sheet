// 生成 / 读取示例工作簿
import { createSheet, createWorkbook, setCell } from './model.js';

export function createSampleWorkbook() {
  const data = createSheet({ name: '销售数据', rowCount: 500, colCount: 50 });
  const params = createSheet({ name: '参数', rowCount: 200, colCount: 30 });

  data.colWidths.set(0, 96);
  data.colWidths.set(1, 120);
  data.colWidths.set(2, 120);
  data.colWidths.set(3, 110);
  data.colWidths.set(4, 100);
  data.colWidths.set(5, 120);

  const headers = ['月份', '销售额', '成本', '利润', '利润率', '含税收入'];
  headers.forEach((text, c) => setCell(data, 0, c, { v: text }));

  const months = ['一月', '二月', '三月', '四月', '五月', '六月'];
  const sales = [128000, 142500, 98600, 173200, 156800, 188400];
  const costs = [76000, 83200, 61400, 95000, 88900, 102300];

  months.forEach((month, i) => {
    const r = i + 1;
    setCell(data, r, 0, { v: month });
    setCell(data, r, 1, { v: sales[i] });
    setCell(data, r, 2, { v: costs[i] });
    setCell(data, r, 3, { f: `=B${r + 1}-C${r + 1}` });
    setCell(data, r, 4, { f: `=IF(B${r + 1}=0,0,D${r + 1}/B${r + 1})`, z: '0.0%' });
    setCell(data, r, 5, { f: `=B${r + 1}*(1-参数!B1)` });
  });

  const totalRow = 7;
  setCell(data, totalRow, 0, { v: '合计' });
  for (let c = 1; c <= 5; c += 1) {
    const col = ['B', 'C', 'D', 'E', 'F'][c - 1];
    setCell(data, totalRow, c, {
      f: c === 4
        ? `=IF(B8=0,0,D8/B8)`
        : `=SUM(${col}2:${col}7)`,
      z: c === 4 ? '0.0%' : undefined,
    });
  }

  setCell(data, 9, 0, { v: '说明' });
  setCell(data, 9, 1, { v: '双击单元格或在编辑栏输入公式，例如 =SUM(B2:B7)' });
  setCell(data, 10, 1, { v: '支持跨表引用：=参数!B1；支持常用函数：SUM / AVERAGE / IF / IFERROR …' });
  setCell(data, 11, 1, { v: 'Ctrl+C / Ctrl+V 可复制粘贴区域，右键工作表标签可重命名或删除' });

  setCell(params, 0, 0, { v: '税率' });
  setCell(params, 0, 1, { v: 0.06, z: '0.0%' });
  setCell(params, 1, 0, { v: '目标销售额' });
  setCell(params, 1, 1, { v: 600000, z: '¥#,##0' });
  setCell(params, 3, 0, { v: '提示' });
  setCell(params, 3, 1, { v: '修改这里的税率，销售数据表的“含税收入”会自动重算' });

  params.colWidths.set(0, 110);
  params.colWidths.set(1, 180);

  return createWorkbook({ name: '销售分析示例', sheets: [data, params] });
}

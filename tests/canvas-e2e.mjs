// Canvas 版表格的端到端测试（CDP）
// 用法：先启动 http 服务与 headless chrome，然后 node tests/canvas-e2e.mjs [port]
import fs from 'node:fs';

const CDP_PORT = Number(process.argv[2]) || 9334;
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:8766/';

const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
const page = targets.find((t) => t.type === 'page');
if (!page) throw new Error('没有可用的页面目标');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const errors = [];

ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
    return;
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
  } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
    errors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
  }
};
await new Promise((resolve) => { ws.onopen = resolve; });

const send = (method, params = {}) => new Promise((resolve, reject) => {
  const i = ++id;
  pending.set(i, { resolve, reject });
  ws.send(JSON.stringify({ id: i, method, params }));
});

const evaluate = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
  }
  return res.result.value;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frame = () => evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');

const results = [];
function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  results.push({ name, ok, actual, expected });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ` → 实际=${JSON.stringify(actual)} 期望=${JSON.stringify(expected)}`}`);
}

await send('Runtime.enable');
await send('Page.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });
await send('Page.navigate', { url: `${APP_URL}?v=${Date.now()}` });
await sleep(1600);
await evaluate('localStorage.clear()');
await send('Page.reload', { ignoreCache: true });
await sleep(1600);

// ---------- 启动与图层 ----------
const boot = await evaluate(`(() => {
  const size = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left), top: Math.round(r.top) };
  };
  const host = document.querySelector('.grid-host');
  const cell = document.querySelector('.grid-canvas');
  return {
    ready: document.documentElement.dataset.ready,
    bootHidden: document.getElementById('boot-error')?.hidden,
    host: { w: host.clientWidth, h: host.clientHeight },
    canvas: size('.grid-canvas'),
    corner: size('.grid-corner'),
    viewport: size('.grid-viewport'),
    editorLayer: !!document.querySelector('.grid-editor-layer'),
    handle: !!document.querySelector('.grid-handle'),
    cellNodes: document.querySelectorAll('.grid-cell').length,
    dpr: window.devicePixelRatio,
    backing: cell ? { w: cell.width, h: cell.height } : null,
  };
})()`);
check('应用启动完成', boot.ready, 'true');
check('无启动错误', boot.bootHidden, true);
check('单张 canvas 覆盖整个网格容器', [boot.canvas.w, boot.canvas.h], [boot.host.w, boot.host.h]);
check('角标尺寸', [boot.corner.w, boot.corner.h], [46, 26]);
check('编辑层已挂载', boot.editorLayer, true);
check('不存在逐格 DOM', boot.cellNodes, 0);
check('canvas 按 DPR 放大', boot.backing.w, Math.round(boot.canvas.w * boot.dpr));

// ---------- 可视区渲染规模 ----------
const scale = await evaluate(`(() => {
  const grid = __app.grid;
  const info = grid.getDebugInfo();
  const sheet = __app.sheet();
  return { ...info, rows: sheet.rowCount, cols: sheet.colCount };
})()`);
check('渲染单元数远少于总格子数', scale.renderedCells < scale.rows * scale.cols / 4, true);
check('渲染单元数 = 可视窗口面积', scale.renderedCells, (scale.visible.lastRow - scale.visible.firstRow + 1) * (scale.visible.lastColumn - scale.visible.firstColumn + 1));

// 画布上确实有内容（非纯白像素）
const painted = await evaluate(`(() => {
  const grid = __app.grid;
  const win = grid.visibleWindow(false);
  let target = null;
  for (let r = win.firstRow; r <= win.lastRow && !target; r += 1) {
    for (let c = win.firstColumn; c <= win.lastColumn; c += 1) {
      if (__app.cellInfo(r, c).text) { target = { r, c }; break; }
    }
  }
  if (!target) return { text: '', nonWhite: 0 };
  const info = __app.cellInfo(target.r, target.c);
  const rect = grid.cellRect(target.r, target.c);
  const ctx = document.querySelector('.grid-canvas').getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const x = Math.max(0, Math.round(rect.left * dpr));
  const y = Math.max(0, Math.round(rect.top * dpr));
  const data = ctx.getImageData(x, y, Math.max(1, Math.round(rect.width * dpr)), Math.max(1, Math.round(rect.height * dpr))).data;
  let nonWhite = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] < 240 || data[i + 1] < 240 || data[i + 2] < 240) nonWhite += 1;
  }
  return { text: info.text, nonWhite };
})()`);
check('canvas 绘制了文本像素', [painted.text.length > 0, painted.nonWhite > 20], [true, true]);

// ---------- 鼠标选择与拖动 ----------
async function cellCenter(r, c) {
  return evaluate(`(() => {
    const grid = __app.grid;
    const rect = grid.cellRect(${r}, ${c});
    const box = grid.viewport.getBoundingClientRect();
    return { x: box.left + rect.left - 46 + rect.width / 2, y: box.top + rect.top - 26 + rect.height / 2 };
  })()`);
}
async function mouse(type, pt, extra = {}) {
  await send('Input.dispatchMouseEvent', { type, x: pt.x, y: pt.y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: extra.clickCount || 1 });
}
async function tap(pt) {
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: pt.x, y: pt.y, id: 1 }] });
  await sleep(40);
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
}

let pt = await cellCenter(3, 4);
await mouse('mousePressed', pt);
await mouse('mouseReleased', pt);
await frcheckSelection(3, 4);
async function frcheckSelection(r, c) {
  const sel = await evaluate('({ ...__app.selection })');
  check(`鼠标点选 (${r},${c})`, [sel.r1, sel.c1, sel.r2, sel.c2], [r, c, r, c]);
}

const dragFrom = await cellCenter(2, 2);
const dragTo = await cellCenter(5, 4);
await mouse('mousePressed', dragFrom);
await mouse('mouseMoved', dragTo);
await mouse('mouseReleased', dragTo);
const dragged = await evaluate('({ ...__app.selection })');
check('鼠标拖动扩展选区', [dragged.r1, dragged.c1, dragged.r2, dragged.c2], [2, 2, 5, 4]);

// ---------- 选区手柄 ----------
await frame();
const handle = await evaluate(`(() => {
  const el = document.querySelector('.grid-handle');
  const grid = __app.grid;
  const b = el.getBoundingClientRect();
  const sel = __app.selection;
  const cell = grid.cellRect(sel.r2, sel.c2);
  const host = grid.host.getBoundingClientRect();
  return {
    display: getComputedStyle(el).display,
    center: { x: b.left + b.width / 2, y: b.top + b.height / 2 },
    expected: { x: host.left + cell.left + cell.width, y: host.top + cell.top + cell.height },
    size: { w: Math.round(b.width), h: Math.round(b.height) },
  };
})()`);
check('选区手柄可见', handle.display, 'block');
check('手柄尺寸足够触屏点击', handle.size.w >= 12, true);
check('手柄贴近选区右下角', [
  Math.abs(handle.center.x - handle.expected.x) <= 3,
  Math.abs(handle.center.y - handle.expected.y) <= 3,
], [true, true]);

// 用鼠标拖手柄扩大选区
const handleEnd = await cellCenter(8, 6);
await mouse('mousePressed', handle.center);
await mouse('mouseMoved', handleEnd);
await mouse('mouseReleased', handleEnd);
const handleSel = await evaluate('({ ...__app.selection })');
check('手柄拖动扩大选区', [handleSel.r2, handleSel.c2], [8, 6]);

// 拖到边缘后手指不动，也应持续滚动
await frame();
const edge = await evaluate(`(() => {
  const grid = __app.grid;
  const box = grid.viewport.getBoundingClientRect();
  const h = document.querySelector('.grid-handle').getBoundingClientRect();
  return {
    start: { x: h.left + h.width / 2, y: h.top + h.height / 2 },
    edge: { x: box.right - 6, y: box.top + box.height / 2 },
    before: grid.viewport.scrollLeft,
  };
})()`);
await mouse('mousePressed', edge.start);
await mouse('mouseMoved', edge.edge);
await sleep(360);
const edgeScrolled = await evaluate("__app.grid.viewport.scrollLeft");
await mouse('mouseReleased', edge.edge);
await sleep(60);
check('手柄拖到边缘持续滚动', edgeScrolled > edge.before + 20, true);
check('松手停止边缘滚动', await evaluate("__app.grid.edgeScrollFrame"), 0);
const edgeSel = await evaluate('({ ...__app.selection })');
check('边缘滚动时选区跟随', edgeSel.c2 > 6, true);
await evaluate("__app.grid.viewport.scrollLeft = 0");

// ---------- 触屏拖动页面应原生滚动，而不是进入选区 ----------
await evaluate("__app.grid.viewport.scrollTop = 0; __app.grid.viewport.scrollLeft = 0; __app.selectCell(0, 0)");
await frame();
const panStart = await cellCenter(8, 2);
await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: panStart.x, y: panStart.y, id: 1 }] });
for (let i = 1; i <= 6; i += 1) {
  await send('Input.dispatchTouchEvent', {
    type: 'touchMove',
    touchPoints: [{ x: panStart.x, y: panStart.y - i * 22, id: 1 }],
  });
  await sleep(16);
}
await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await sleep(250);
const panned = await evaluate("({ top: __app.grid.viewport.scrollTop, sel: { ...__app.selection } })");
check('触屏拖动产生原生滚动', panned.top > 40, true);
check('触屏滚动不误改选区', [panned.sel.r1, panned.sel.c1], [0, 0]);

// ---------- 触屏：不用长按，扩展选区走右下角手柄 ----------
await evaluate("__app.grid.viewport.scrollTop = 0; __app.grid.viewport.scrollLeft = 0; __app.selectCell(1, 1, false)");
await frame();
const touchHandle = await evaluate(`(() => {
  const b = document.querySelector('.grid-handle').getBoundingClientRect();
  return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
})()`);
const touchTo = await cellCenter(4, 3);
await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: touchHandle.x, y: touchHandle.y, id: 1 }] });
await sleep(40);
await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: touchTo.x, y: touchTo.y, id: 1 }] });
await sleep(60);
const touchSel = await evaluate('({ ...__app.selection })');
check('触屏拖手柄扩展选区', [touchSel.r1, touchSel.c1, touchSel.r2, touchSel.c2], [1, 1, 4, 3]);
await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
await sleep(80);
check('没有长按选择模式', await evaluate("typeof __app.grid.isTouchSelecting"), 'undefined');
check('没有长按拖选样式', await evaluate("__app.grid.host.classList.contains('is-select-drag')"), false);

// 触屏单击只选中
const tapPt = await cellCenter(6, 2);
await tap(tapPt);
await sleep(120);
const tapped = await evaluate('({ ...__app.selection })');
check('触屏单击选中单元格', [tapped.r1, tapped.c1], [6, 2]);

// ---------- 触屏双击进入编辑 ----------
await tap(tapPt);
await sleep(300);
const editing = await evaluate(`(() => {
  const input = document.querySelector('.grid-editor-layer .cell-editor');
  if (!input) return null;
  const grid = __app.grid;
  const rect = grid.cellRect(__app.editing.row, __app.editing.column);
  const r = input.getBoundingClientRect();
  return {
    cell: [__app.editing.row, __app.editing.column],
    focused: document.activeElement === input,
    insideLayer: input.parentElement.className,
    left: Math.round(r.left),
    top: Math.round(r.top),
    expectedLeft: Math.round(grid.host.getBoundingClientRect().left + rect.left),
    expectedTop: Math.round(grid.host.getBoundingClientRect().top + rect.top),
  };
})()`);
check('双击进入编辑', editing && editing.cell, [6, 2]);
check('编辑器挂在编辑层', editing && editing.insideLayer, 'grid-editor-layer');
check('编辑器获得焦点', editing && editing.focused, true);
check('编辑器对齐单元格', [editing.left - editing.expectedLeft, editing.top - editing.expectedTop], [0, 0]);

// 输入内容并回车提交
await evaluate("document.querySelector('.cell-editor').select()");
await send('Input.insertText', { text: 'canvas42' });
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
await sleep(150);
const committed = await evaluate("({ text: __app.cellInfo(6, 2).text, editing: !!__app.editing, active: [__app.selection.ar, __app.selection.ac] })");
check('编辑内容写入单元格', committed.text, 'canvas42');
check('回车后退出编辑并下移', [committed.editing, committed.active[0]], [false, 7]);

// ---------- 编辑时滚动跟随 ----------
await evaluate('__app.selectCell(20, 8); __app.startEdit()');
await sleep(80);
const beforeScroll = await evaluate("document.querySelector('.cell-editor').getBoundingClientRect().top");
await evaluate("__app.grid.viewport.scrollTop += 120");
await frame();
const afterScroll = await evaluate(`(() => {
  const grid = __app.grid;
  const rect = grid.cellRect(__app.editing.row, __app.editing.column);
  const input = document.querySelector('.cell-editor');
  return {
    top: Math.round(input.getBoundingClientRect().top),
    expected: Math.round(grid.host.getBoundingClientRect().top + rect.top),
    moved: Math.round(document.querySelector('.cell-editor').getBoundingClientRect().top) !== ${Math.round(beforeScroll)},
  };
})()`);
check('滚动后编辑器跟随单元格', [afterScroll.top - afterScroll.expected, afterScroll.moved], [0, true]);
await evaluate('__app.cancelEdit()');

// ---------- 公式与数字 ----------
const formula = await evaluate(`(() => {
  __app.setCellRaw(0, 1, '=SUM(1,2,3)');
  __app.setCellRaw(1, 1, '0.25');
  const f = __app.cellInfo(0, 1);
  const n = __app.cellInfo(1, 1);
  __app.selectCell(1, 3);
  __app.setCellRaw(1, 3, '=B1*2');
  return { f: [f.type, f.text], n: [n.type, n.text], linked: __app.cellInfo(1, 3).text };
})()`);
check('公式求值', formula.f, ['num', '6']);
check('数字类型', formula.n, ['num', '0.25']);
check('公式引用其它单元格', formula.linked, '12');

// ---------- 合并单元格 ----------
const merged = await evaluate(`(() => {
  const grid = __app.grid;
  grid.viewport.scrollLeft = 0;
  grid.viewport.scrollTop = 0;
  __app.selectCell(3, 1);
  __app.selectCell(4, 2, true);
  __app.toggleMerge();
  __app.selectCell(4, 2);
  const whole = grid.cellRect(4, 2);
  const anchor = grid.cellRect(3, 1);
  const bounds = grid.selectionBounds(__app.selection);
  return {
    merges: __app.sheet().merges.length,
    whole,
    anchor,
    bounds,
    merge: __app.sheet().merges[0],
  };
})()`);
check('合并后记录一条合并区域', merged.merges, 1);
check('合并区域尺寸覆盖两行两列', [merged.whole.width, merged.whole.height], [merged.anchor.width, merged.anchor.height]);
check('合并区域宽 = 两列之和', merged.whole.width > 180, true);
check('合并区域高 = 两行之和', merged.whole.height, 52);
check('选区扩展到整个合并区域', [merged.bounds.firstRow, merged.bounds.firstColumn, merged.bounds.lastRow, merged.bounds.lastColumn], [3, 1, 4, 2]);
await frame();
const mergeHandle = await evaluate(`(() => {
  const grid = __app.grid;
  const cell = grid.cellRect(4, 2);
  const host = grid.host.getBoundingClientRect();
  const b = document.querySelector('.grid-handle').getBoundingClientRect();
  return { dx: Math.abs(b.left + b.width / 2 - (host.left + cell.left + cell.width)), dy: Math.abs(b.top + b.height / 2 - (host.top + cell.top + cell.height)) };
})()`);
check('合并后手柄在区域右下角', [mergeHandle.dx <= 3, mergeHandle.dy <= 3], [true, true]);
await evaluate("__app.toggleMerge(); __app.selectCell(0, 0)");
check('拆分后合并区域清空', await evaluate("__app.sheet().merges.length"), 0);

// ---------- 缩放 ----------
const zoom = await evaluate(`(async () => {
  const base = { col: __app.grid.colX[1], cell: __app.grid.cellRect(1, 1).width };
  __app.setZoom(1.5);
  await new Promise((r) => requestAnimationFrame(r));
  const scaled = { col: __app.grid.colX[1], cell: __app.grid.cellRect(1, 1).width, zoom: __app.grid.zoom };
  __app.setZoom(0.5);
  await new Promise((r) => requestAnimationFrame(r));
  const small = { col: __app.grid.colX[1], cell: __app.grid.cellRect(1, 1).width };
  __app.setZoom(1);
  await new Promise((r) => requestAnimationFrame(r));
  return { base, scaled, small, restored: __app.grid.cellRect(1, 1).width };
})()`);
check('150% 放大列宽与单元格', [
  Math.abs(zoom.scaled.col - zoom.base.col * 1.5) <= 1,
  Math.abs(zoom.scaled.cell - zoom.base.cell * 1.5) <= 1,
], [true, true]);
check('50% 缩小列宽与单元格', [
  Math.abs(zoom.small.col - zoom.base.col * 0.5) <= 1,
  Math.abs(zoom.small.cell - zoom.base.cell * 0.5) <= 1,
], [true, true]);
check('缩放恢复 100%', Math.abs(zoom.restored - zoom.base.cell) <= 1, true);

// ---------- 滚动与重绘 ----------
const scroll = await evaluate(`(async () => {
  const grid = __app.grid;
  const vp = grid.viewport;
  const before = grid.getDebugInfo();
  vp.scrollLeft = 2400;
  vp.scrollTop = 900;
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const after = grid.getDebugInfo();
  return { before, after, header: grid.colX.length };
})()`);
check('横向滚动偏移生效', scroll.after.scrollLeft, 2400);
check('纵向滚动偏移生效', scroll.after.scrollTop, 900);
check('滚动后可视窗口前移', scroll.after.visible.firstColumn > scroll.before.visible.firstColumn && scroll.after.visible.firstRow > scroll.before.visible.firstRow, true);
check('滚动后渲染量仍有界', scroll.after.renderedCells < 2000, true);

// 滚动区外点击不会误选
const staleHandle = await evaluate("getComputedStyle(document.querySelector('.grid-handle')).display");
check('滚动后手柄跟随或隐藏', ['block', 'none'].includes(staleHandle), true);

// ---------- 表头点击 ----------
await evaluate("__app.grid.viewport.scrollLeft = 0; __app.grid.viewport.scrollTop = 0");
await frame();
const colHead = await evaluate(`(() => {
  const grid = __app.grid;
  const vp = grid.viewport;
  const box = vp.getBoundingClientRect();
  const x = box.left + (grid.colX[3] + grid.colX[4]) / 2;
  return { x, y: box.top - 13 };
})()`);
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: colHead.x, y: colHead.y, button: 'left', buttons: 1, clickCount: 1 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: colHead.x, y: colHead.y, button: 'left', buttons: 0, clickCount: 1 });
await sleep(100);
const colSelected = await evaluate('({ ...__app.selection })');
check('点击列头选中整列', [colSelected.c1, colSelected.c2], [3, 3]);
check('整列选区覆盖所有行', [colSelected.r1, colSelected.r2], [0, 499]);

// ---------- 工具栏：div 模拟下拉与展开折叠（按实测宽度折叠，非固定断点） ----------
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 860, deviceScaleFactor: 1, mobile: false });
await evaluate('__app.selectCell(40, 6)');
await sleep(300);
const ribbon = await evaluate(`(() => {
  const bar = document.querySelector('.ribbon');
  return {
    exists: !!bar,
    nativeSelects: document.querySelectorAll('select').length,
    buttons: bar ? bar.querySelectorAll('.tool-btn').length : 0,
    dropdowns: bar ? bar.querySelectorAll('.dd-trigger').length : 0,
    height: bar ? Math.round(bar.getBoundingClientRect().height) : 0,
    overflow: bar ? bar.scrollWidth <= bar.clientWidth + 1 : false,
    more: !!document.querySelector('.ribbon-more'),
  };
})()`);
check('工具栏已渲染', ribbon.exists, true);
check('下拉全部用 div 模拟（无原生 select）', ribbon.nativeSelects, 0);
check('工具栏含格式按钮', ribbon.buttons >= 12, true);
check('工具栏含下拉控件', ribbon.dropdowns >= 3, true);
check('工具栏不横向溢出', ribbon.overflow, true);
check('宽度足够时不折叠', ribbon.more, false);

const formulaBar = await evaluate(`(() => {
  const border = (el) => {
    const style = getComputedStyle(el);
    return [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth];
  };
  return {
    input: border(document.getElementById('formula-input')),
    inputRadius: getComputedStyle(document.getElementById('formula-input')).borderRadius,
    nameBox: border(document.getElementById('name-box')),
    fxRight: getComputedStyle(document.querySelector('.fx-label')).borderRightWidth,
  };
})()`);
check('公式输入框无边框', formulaBar.input, ['0px', '0px', '0px', '0px']);
check('公式输入框直角', formulaBar.inputRadius, '0px');
check('名称框无边框', formulaBar.nameBox, ['0px', '0px', '0px', '0px']);
check('fx 后用分隔线代替边框', formulaBar.fxRight, '1px');

await evaluate("document.querySelector('.dd-size .dd-trigger').click()");
await sleep(150);
const sizeMenu = await evaluate(`(() => {
  const menu = document.querySelector('.popup-menu[role="listbox"]');
  return {
    open: !!menu,
    options: menu ? menu.querySelectorAll('[role="option"]').length : 0,
    focused: document.activeElement?.getAttribute('role'),
    inBody: menu ? menu.parentElement === document.body : false,
  };
})()`);
check('字号下拉打开', sizeMenu.open, true);
check('字号下拉挂到 body 避免被裁剪', sizeMenu.inBody, true);
check('字号下拉选项数', sizeMenu.options, 11);
check('字号下拉键盘可聚焦', sizeMenu.focused, 'option');

await evaluate(`(() => {
  const item = [...document.querySelectorAll('.popup-menu [role="option"]')].find((el) => el.textContent.trim() === '18');
  item.click();
})()`);
await sleep(150);
const afterPick = await evaluate(`({ size: __app.selectionFormat().font?.size || 13, open: !!document.querySelector('.popup-menu') })`);
check('选择字号写入格式', afterPick.size, 18);
check('选择后浮层关闭', afterPick.open, false);

await evaluate("document.querySelector('.dd-size .dd-trigger').click()");
await sleep(150);
await evaluate("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
await sleep(150);
check('Esc 关闭下拉', await evaluate("!!document.querySelector('.popup-menu')"), false);

await evaluate("document.querySelectorAll('.color-tool .tool-btn')[1].click()");
await sleep(150);
const colorMenu = await evaluate(`(() => {
  const menu = document.querySelector('.popup-menu[role="menu"]');
  return {
    swatches: menu ? menu.querySelectorAll('.color-swatch').length : 0,
    actions: menu ? menu.querySelectorAll('.color-actions button').length : 0,
  };
})()`);
check('颜色色板已渲染', colorMenu.swatches >= 14, true);
check('色板含清除与自定义入口', colorMenu.actions >= 2, true);

await evaluate(`(() => {
  [...document.querySelectorAll('.color-swatch')].find((el) => el.title === '#c00000').click();
})()`);
await sleep(150);
check('选择填充色写入格式', await evaluate("__app.selectionFormat().fill?.color"), '#c00000');
await evaluate("document.querySelectorAll('.color-tool .tool-btn')[1].click()");
await sleep(150);
await evaluate(`(() => {
  [...document.querySelectorAll('.color-actions button')].find((el) => el.textContent.includes('无填充')).click();
})()`);
await sleep(150);
check('无填充清除填充色', await evaluate("Boolean(__app.selectionFormat().fill)"), false);

// 窄宽度：一行放不下时才把放不下的组挪进折叠区
await send('Emulation.setDeviceMetricsOverride', { width: 640, height: 860, deviceScaleFactor: 1, mobile: false });
await sleep(300);
const folded = await evaluate(`(() => {
  const bar = document.querySelector('.ribbon');
  return {
    more: !!document.querySelector('.ribbon-more'),
    extra: !!document.querySelector('.ribbon-extra'),
    overflow: bar.scrollWidth <= bar.clientWidth + 1,
    mainButtons: document.querySelectorAll('.ribbon-main .tool-btn').length,
    height: Math.round(bar.getBoundingClientRect().height),
  };
})()`);
check('宽度不足时出现折叠按钮', folded.more, true);
check('默认收起第二行', folded.extra, false);
check('折叠后工具栏仍不横向溢出', folded.overflow, true);
check('折叠后主行按钮变少', folded.mainButtons < ribbon.buttons, true);
await evaluate("document.querySelector('.ribbon-more').click()");
await sleep(150);
const expanded = await evaluate(`(() => {
  const bar = document.querySelector('.ribbon');
  const extra = document.querySelector('.ribbon-extra');
  return {
    exists: !!extra,
    dropdowns: extra ? extra.querySelectorAll('.dd-trigger').length : 0,
    aria: document.querySelector('.ribbon-more').getAttribute('aria-expanded'),
    height: Math.round(bar.getBoundingClientRect().height),
  };
})()`);
check('展开后出现第二行', expanded.exists, true);
check('第二行含边框下拉', expanded.dropdowns, 1);
check('展开按钮 aria-expanded', expanded.aria, 'true');
check('展开后工具栏变高', expanded.height > folded.height, true);

await evaluate("document.querySelector('.dd-borders .dd-trigger').click()");
await sleep(150);
await evaluate(`(() => {
  [...document.querySelectorAll('.popup-item')].find((el) => el.textContent.includes('所有边框')).click();
})()`);
await sleep(150);
check('边框下拉写入四边框', await evaluate("Object.keys(__app.selectionFormat().borders || {}).length"), 4);
await evaluate('__app.clearFormatting()');

// 相邻单元格共用同一条边框像素，不应叠成双线
const sharedBorder = await evaluate(`(async () => {
  const grid = __app.grid;
  __app.selectRange(20, 20, 21, 21);
  __app.setBorders('all-thin');
  grid.scrollToCell(20, 20);
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const scale = grid.dpr;
  const boundaryX = Math.round((grid.colX[21] - grid.viewport.scrollLeft + 46) * scale);
  const sampleY = Math.round((grid.rowY[21] + 10 - grid.viewport.scrollTop + 26) * scale);
  const pixels = grid.context.getImageData(boundaryX - 3 * scale, sampleY, 7 * scale, 1).data;
  let darkPixels = 0;
  for (let index = 0; index < pixels.length; index += 4) {
    const luminance = 0.299 * pixels[index] + 0.587 * pixels[index + 1] + 0.114 * pixels[index + 2];
    if (luminance < 120) darkPixels += 1;
  }
  __app.clearFormatting();
  return { darkPixels, scale };
})()`);
check('相邻单元格边框不叠加成双线', sharedBorder.darkPixels, sharedBorder.scale);
await evaluate("document.querySelector('.ribbon-more').click()");
await sleep(150);
check('再次点击收起第二行', await evaluate("!!document.querySelector('.ribbon-extra')"), false);

// 手机宽度：折叠区单行排列、互不重叠、可横向滑动（不许堆叠换行）
await send('Emulation.setDeviceMetricsOverride', { width: 393, height: 780, deviceScaleFactor: 2, mobile: true });
await sleep(300);
check('手机宽度出现折叠按钮', await evaluate("!!document.querySelector('.ribbon-more')"), true);
await evaluate("document.querySelector('.ribbon-more').click()");
await sleep(250);
const mobileFold = await evaluate(`(() => {
  const extra = document.querySelector('.ribbon-extra');
  if (!extra) return { extra: false };
  const boxes = [...extra.querySelectorAll('.ribbon-group')].map((el) => {
    const r = el.getBoundingClientRect();
    return { label: el.getAttribute('aria-label'), left: r.left, right: r.right, top: r.top, bottom: r.bottom, h: r.height };
  });
  const overlaps = [];
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i]; const b = boxes[j];
      if (a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom) {
        overlaps.push([a.label, b.label]);
      }
    }
  }
  return {
    extra: true,
    wrapped: boxes.some((b) => b.h > 34),
    overlaps,
    mainOverflow: document.querySelector('.ribbon-main').scrollWidth > document.querySelector('.ribbon-main').clientWidth + 1,
  };
})()`);
check('手机宽度：折叠区展开', mobileFold.extra, true);
check('手机宽度：折叠区各组单行不堆叠', mobileFold.wrapped, false);
check('手机宽度：折叠区各组互不重叠', mobileFold.overlaps, []);
check('手机宽度：主行不溢出', mobileFold.mainOverflow, false);
await evaluate("document.querySelector('.ribbon-more').click()");
await sleep(150);

// 恢复宽窗口，后续工具栏按钮按全量渲染检查
await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 860, deviceScaleFactor: 1, mobile: false });
await sleep(250);

// ---------- 无障碍播报 ----------
await evaluate('__app.selectCell(40, 6)');
await sleep(450);
const announceEmpty = await evaluate("document.querySelector('.sr-announcer')?.textContent || ''");
check('空白单元格播报地址与空白', announceEmpty.includes('G41') && announceEmpty.includes('空白'), true);

await evaluate('__app.selectCell(0, 0)');
await sleep(450);
const announceCell = await evaluate("document.querySelector('.sr-announcer')?.textContent || ''");
check('播报包含单元格地址', announceCell.includes('A1'), true);
check('播报包含单元格内容', announceCell.includes('月份'), true);

await evaluate('__app.selectRange(0, 0, 1, 2)');
await sleep(450);
const announceRange = await evaluate("document.querySelector('.sr-announcer')?.textContent || ''");
check('播报选区范围与数量', announceRange.includes('A1:C2') && announceRange.includes('6 个单元格'), true);

// ---------- 垂直对齐 ----------
await evaluate('__app.selectCell(40, 6)');
const toolbarTitles = await evaluate(`[...document.querySelectorAll('.ribbon .tool-btn')].map((el) => el.title)`);
check('工具栏含垂直对齐按钮', ['顶端对齐', '垂直居中', '底端对齐'].every((title) => toolbarTitles.includes(title)), true);
await evaluate(`(() => { [...document.querySelectorAll('.ribbon .tool-btn')].find((el) => el.title === '顶端对齐').click(); })()`);
await sleep(100);
check('顶端对齐写入格式', await evaluate("__app.selectionFormat().alignment?.vertical"), 'top');
await evaluate(`(() => { [...document.querySelectorAll('.ribbon .tool-btn')].find((el) => el.title === '底端对齐').click(); })()`);
await sleep(100);
check('底端对齐写入格式', await evaluate("__app.selectionFormat().alignment?.vertical"), 'bottom');
await evaluate('__app.clearFormatting()');

// ---------- 冻结行列 ----------
const frozen = await evaluate(`(() => {
  const grid = __app.grid;
  grid.viewport.scrollLeft = 0;
  grid.viewport.scrollTop = 0;
  __app.selectCell(1, 1);
  __app.setFreeze(__app.sheet(), 2, 1);
  grid.viewport.scrollLeft = 260;
  grid.viewport.scrollTop = 260;
  grid.drawNow();
  const box = grid.viewport.getBoundingClientRect();
  const metrics = grid.frozenMetrics();
  const fixedRect = grid.cellRect(0, 0);
  const bodyRect = grid.cellRect(6, 4);
  return {
    metrics,
    fixedRect,
    bodyOffset: [bodyRect.left, bodyRect.top],
    expectedOffset: [46 + grid.colX[4] - 260, 26 + grid.rowY[6] - 260],
    hitFrozen: grid.pointToCell(box.left + 30, box.top + 30),
    hitBody: grid.pointToCell(box.left + metrics.frozenWidth + 50, box.top + metrics.frozenHeight + 50),
  };
})()`);
check('冻结行列尺寸', [frozen.metrics.frozenRows, frozen.metrics.frozenColumns, frozen.metrics.frozenHeight, frozen.metrics.frozenWidth], [2, 1, 52, 96]);
check('冻结单元格不随滚动移动', [frozen.fixedRect.left, frozen.fixedRect.top], [46, 26]);
check('滚动区单元格按滚动偏移', frozen.bodyOffset, frozen.expectedOffset);
check('命中冻结区映射到固定行列', frozen.hitFrozen, { row: 1, column: 0 });
check('命中滚动区加上滚动偏移', [frozen.hitBody.row, frozen.hitBody.column], [13, 3]);
await evaluate('__app.setFreeze(__app.sheet(), 0, 0); __app.grid.viewport.scrollLeft = 0; __app.grid.viewport.scrollTop = 0;');

// ---------- 滚到底部自动扩展行数 ----------
const growth = await evaluate(`(async () => {
  const grid = __app.grid;
  const sheet = __app.sheet();
  const before = { rows: sheet.rowCount, height: parseInt(grid.spacer.style.height, 10) };
  grid.viewport.scrollTop = 1e7;
  await new Promise((resolve) => setTimeout(resolve, 400));
  const after = { rows: sheet.rowCount, height: parseInt(grid.spacer.style.height, 10) };
  grid.viewport.scrollTop = 0;
  grid.viewport.scrollLeft = 0;
  return { before, after };
})()`);
check('滚到底部自动扩展行数', growth.after.rows > growth.before.rows, true);
check('扩展后滚动范围变长', growth.after.height > growth.before.height, true);

// ---------- 冻结区里的选区手柄 ----------
const handleCases = await evaluate(`(() => {
  const grid = __app.grid;
  __app.selectCell(1, 1);
  __app.setFreeze(__app.sheet(), 1, 1);
  const read = () => ({ display: grid.handle.style.display, left: grid.handle.style.left, top: grid.handle.style.top });
  __app.selectCell(1, 1);
  grid.viewport.scrollLeft = 0;
  grid.viewport.scrollTop = 0;
  grid.drawNow();
  const visible = read();
  grid.viewport.scrollLeft = 300;
  grid.drawNow();
  const hiddenByColumn = read();
  grid.viewport.scrollLeft = 0;
  grid.viewport.scrollTop = 260;
  grid.drawNow();
  const hiddenByRow = read();
  __app.selectCell(0, 0);
  grid.viewport.scrollLeft = 500;
  grid.viewport.scrollTop = 500;
  grid.drawNow();
  const frozenCell = read();
  __app.setFreeze(__app.sheet(), 0, 0);
  grid.viewport.scrollLeft = 0;
  grid.viewport.scrollTop = 0;
  return { visible, hiddenByColumn, hiddenByRow, frozenCell };
})()`);
check('选区手柄在滚动区正常显示', handleCases.visible.display, 'block');
check('手柄滚进冻结列后隐藏', handleCases.hiddenByColumn.display, 'none');
check('手柄滚进冻结行后隐藏', handleCases.hiddenByRow.display, 'none');
check('冻结区选区的手柄固定不随滚动', [handleCases.frozenCell.display, handleCases.frozenCell.left, handleCases.frozenCell.top], ['block', '136px', '46px']);

// ---------- canvas 尺寸不变与 DPR ----------
const idleResize = await evaluate(`(() => {
  const grid = __app.grid;
  grid.context.fillStyle = '#123456';
  const before = { w: grid.canvas.width, h: grid.canvas.height };
  grid.resizeCanvases();
  return {
    same: before.w === grid.canvas.width && before.h === grid.canvas.height,
    fill: grid.context.fillStyle,
  };
})()`);
check('尺寸未变时不重设 canvas', idleResize.same, true);
check('尺寸未变时保留画布状态', idleResize.fill, '#123456');

const dprSwap = await evaluate(`(() => {
  const grid = __app.grid;
  const original = window.devicePixelRatio;
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => 2 });
  grid.resizeCanvases();
  const at2 = { dpr: grid.dpr, width: grid.canvas.width, expected: Math.round(grid.hostWidth * 2) };
  Object.defineProperty(window, 'devicePixelRatio', { configurable: true, get: () => original });
  grid.resizeCanvases();
  return { at2, back: { dpr: grid.dpr, width: grid.canvas.width }, original };
})()`);
check('DPR 变化后按新比例重设 backing store', [dprSwap.at2.dpr, dprSwap.at2.width === dprSwap.at2.expected], [2, true]);
check('DPR 恢复后同步回原尺寸', dprSwap.back.dpr, dprSwap.original);

// 拖拽缓存的视口矩形在 pointerdown 时刷新
const rectCache = await evaluate(`(() => {
  const grid = __app.grid;
  const box = grid.viewport.getBoundingClientRect();
  grid.cachedViewportRect = { left: -5000, top: -5000, right: -4900, bottom: -4900, width: 100, height: 100 };
  const x = box.left + (grid.colX[2] + grid.colX[3]) / 2;
  const y = box.top + (grid.rowY[2] + grid.rowY[3]) / 2;
  grid.viewport.dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: y, bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, buttons: 1 }));
  grid.viewport.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: y, bubbles: true, pointerId: 7, pointerType: 'mouse', button: 0, buttons: 0 }));
  return { r: __app.selection.r1, c: __app.selection.c1, rectLeft: Math.round(grid.cachedViewportRect.left), boxLeft: Math.round(box.left) };
})()`);
check('pointerdown 刷新缓存的视口矩形', rectCache.rectLeft, rectCache.boxLeft);
check('缓存矩形不影响命中测试', [rectCache.r, rectCache.c], [2, 2]);

// ---------- 剪贴板 HTML ----------
const clip = await evaluate(`(async () => {
  __app.selectRange(0, 0, 1, 1);
  const html = __app.selectionHtml();
  const savedItem = window.ClipboardItem;
  const clipboard = navigator.clipboard;
  const savedWrite = clipboard && clipboard.write;
  const captured = [];
  if (clipboard) {
    window.ClipboardItem = class { constructor(data) { this.data = data; } };
    clipboard.write = async (items) => { for (const item of items) captured.push(Object.keys(item.data).sort()); };
  }
  __app.copySelection(false);
  await new Promise((resolve) => setTimeout(resolve, 40));
  if (clipboard) {
    clipboard.write = savedWrite;
    window.ClipboardItem = savedItem;
  }
  return { html, captured };
})()`);
check('复制生成表格 HTML', clip.html.includes('<table') && clip.html.includes('<td'), true);
check('HTML 保留文本内容', clip.html.includes('月份'), true);
check('剪贴板同时写入 text/html', clip.captured[0], ['text/html', 'text/plain']);


// ---------- 打开文件：showOpenFilePicker 优先 ----------
const openedFile = await evaluate(`(async () => {
  const originalWorkbook = __app.workbook;
  const originalPicker = window.showOpenFilePicker;
  window.showOpenFilePicker = async () => [{
    getFile: async () => new File(['名称,金额\\n苹果,10\\n香蕉,20'], 'demo.csv', { type: 'text/csv' }),
  }];
  try {
    await __app.openFile();
    const sheet = __app.sheet();
    return {
      firstName: sheet.cells.get('0,0')?.v,
      banana: sheet.cells.get('2,1')?.v,
      restored: false,
    };
  } finally {
    __app.replaceWorkbook(originalWorkbook);
    if (originalPicker) window.showOpenFilePicker = originalPicker;
    else delete window.showOpenFilePicker;
  }
})()`);
check('showOpenFilePicker 读取文件', openedFile.firstName, '名称');
check('CSV 内容写入单元格', openedFile.banana, 20);

// GBK 编码的 CSV（Windows Excel 常见）
const gbkCsv = await evaluate(`(async () => {
  const originalWorkbook = __app.workbook;
  const originalPicker = window.showOpenFilePicker;
  const bytes = Uint8Array.from(atob('w/uzxiy98LbuCsa7ufssMTAKz+O9tiwyMAo='), (character) => character.charCodeAt(0));
  window.showOpenFilePicker = async () => [{
    getFile: async () => new File([bytes], 'gbk.csv', { type: 'text/csv' }),
  }];
  try {
    await __app.openFile();
    const sheet = __app.sheet();
    return {
      header: sheet.cells.get('0,0')?.v,
      apple: sheet.cells.get('1,0')?.v,
      amount: sheet.cells.get('1,1')?.v,
    };
  } finally {
    __app.replaceWorkbook(originalWorkbook);
    if (originalPicker) window.showOpenFilePicker = originalPicker;
    else delete window.showOpenFilePicker;
  }
})()`);
check('GBK 编码 CSV 中文不乱码', [gbkCsv.header, gbkCsv.apple], ['名称', '苹果']);
check('GBK 编码 CSV 数值解析', gbkCsv.amount, 10);

// ---------- xlsx 保存选择器 ----------
// 先制造一个错误值单元格，确认导出不会因为错误值中断
await evaluate("__app.setCellRaw(2, 3, '=A1*2')");
const save = await evaluate(`(async () => {
  const io = await import('/src/io/exceljs.js');
  const original = window.showSaveFilePicker;
  let size = 0;
  try {
    window.showSaveFilePicker = async () => ({
      name: 'canvas.xlsx',
      createWritable: async () => ({ write: async (blob) => { size = blob.size; }, close: async () => {} }),
    });
    const saved = await io.downloadWorkbookWithExcelJS(window.ExcelJS, __app.workbook, __app.engine);
    window.showSaveFilePicker = async () => { throw new DOMException('canceled', 'AbortError'); };
    const canceled = await io.downloadWorkbookWithExcelJS(window.ExcelJS, __app.workbook, __app.engine);
    return { saved, size, canceled: canceled.status };
  } catch (error) {
    return { error: String(error) };
  } finally {
    window.showSaveFilePicker = original;
  }
})()`);
check('保存走文件选择器', save.saved?.status, 'saved');
check('保存文件非空', save.size > 1000, true);
check('取消保存', save.canceled, 'canceled');
check('含错误值仍可导出', Boolean(save.error), false);

// ---------- APK 壳层桥：导出交给原生保存对话框 ----------
const androidSave = await evaluate(`(async () => {
  // Android WebView 没有 File System Access API，模拟成完全没有
  const originalPicker = window.showSaveFilePicker;
  window.showSaveFilePicker = undefined;
  window.__savedFiles = [];
  window.AndroidHost = {
    platform: () => 'android',
    saveFile: (name, mime, base64) => {
      window.__savedFiles.push({ name, mime, length: base64.length });
      setTimeout(() => window.__canvasSheetSaveResult && window.__canvasSheetSaveResult('saved'), 10);
    },
  };
  try {
    await __app.exportXLSX();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const savedToast = document.querySelector('.toast')?.textContent || '';
    window.AndroidHost.saveFile = () => setTimeout(
      () => window.__canvasSheetSaveResult && window.__canvasSheetSaveResult('canceled'), 10);
    await __app.exportXLSX();
    await new Promise((resolve) => setTimeout(resolve, 60));
    return {
      files: window.__savedFiles,
      savedToast,
      canceledToast: document.querySelector('.toast')?.textContent || '',
    };
  } finally {
    delete window.AndroidHost;
    delete window.__canvasSheetSaveResult;
    if (originalPicker) window.showSaveFilePicker = originalPicker;
    else delete window.showSaveFilePicker;
  }
})()`);
check('Android 桥收到导出文件', androidSave.files.length, 1);
check('Android 桥文件名与 MIME', [androidSave.files[0].name.endsWith('.xlsx'), androidSave.files[0].mime], [true, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);
check('Android 桥内容非空', androidSave.files[0].length > 1000, true);
check('原生保存完成后提示已保存', androidSave.savedToast.includes('已保存'), true);
check('原生取消保存后提示已取消', androidSave.canceledToast.includes('已取消'), true);

// ---------- 没有扩展名的文件按文件头识别 ----------
const noExtension = await evaluate(`(async () => {
  const originalWorkbook = __app.workbook;
  const originalPicker = window.showOpenFilePicker;
  window.showOpenFilePicker = async () => [{
    getFile: async () => new File(['名称,金额\\n苹果,10'], 'download', { type: '' }),
  }];
  try {
    await __app.openFile();
    return { header: __app.sheet().cells.get('0,0')?.v, amount: __app.sheet().cells.get('1,1')?.v };
  } finally {
    __app.replaceWorkbook(originalWorkbook);
    if (originalPicker) window.showOpenFilePicker = originalPicker;
    else delete window.showOpenFilePicker;
  }
})()`);
check('无扩展名文本按 CSV 打开', [noExtension.header, noExtension.amount], ['名称', 10]);

// ---------- Android 壳层桥：从文件管理器“用 Canvas Sheet 打开”传入文件 ----------
const hostOpen = await evaluate(`(async () => {
  const originalWorkbook = __app.workbook;
  const csv = '城市,数量\\n北京,7\\n上海,9';
  const url = 'data:text/csv;base64,' + btoa(unescape(encodeURIComponent(csv)));
  __app.toast = () => {};
  try {
    const maybe = window.__canvasSheetOpenFile({ name: '外部.csv', mime: 'text/csv', url });
    if (maybe && typeof maybe.then === 'function') await maybe;
    else await new Promise((r) => setTimeout(r, 120));
    return { a1: __app.sheet().cells.get('0,0')?.v, b3: __app.sheet().cells.get('2,1')?.v, name: __app.workbook.name };
  } finally {
    __app.replaceWorkbook(originalWorkbook);
  }
})()`);
check('宿主传入的 CSV 被导入', [hostOpen.a1, hostOpen.b3], ['城市', 9]);
check('宿主传入的文件名保留为工作簿名', hostOpen.name, '外部.csv');

const hostReady = await evaluate(`(() => {
  const calls = [];
  window.AndroidHost = { appReady: () => calls.push('ready') };
  try {
    __app.bindHostOpenFile();
    return calls;
  } finally {
    delete window.AndroidHost;
  }
})()`);
check('Android 桥注册 appReady 通知', hostReady, ['ready']);

// ---------- 合并区锚点滚出视口仍渲染 / 换行行高自适应 ----------
const mergeOffscreen = await evaluate(`(async () => {
  const grid = __app.grid;
  const sheet = __app.sheet();
  sheet.cells.clear();
  sheet.merges = [];
  __app.selectRange(0, 0, 0, 4);
  __app.toggleMerge();
  __app.selectCell(0, 0);
  __app.setCellRaw(0, 0, '合并区域');
  __app.selectCell(30, 20); // 选区移开，避免选区底色影响采样
  grid.viewport.scrollLeft = 320;
  grid.viewport.scrollTop = 0;
  grid.drawNow();
  await new Promise((r) => requestAnimationFrame(r));
  // 可视部分（右侧列）中，原本网格线所在像素应被合并区的白底覆盖
  const scale = grid.dpr;
  const sampleX = Math.round((grid.colX[4] - grid.viewport.scrollLeft + 46) * scale);
  const sampleY = Math.round((grid.rowY[0] + 12 + 26) * scale);
  const pixel = grid.context.getImageData(sampleX, sampleY, 1, 1).data;
  grid.viewport.scrollLeft = 0;
  __app.toggleMerge();
  return { pixel: [pixel[0], pixel[1], pixel[2]] };
})()`);
check('合并区锚点滚出视口仍渲染', mergeOffscreen.pixel[0] >= 250 && mergeOffscreen.pixel[1] >= 250, true);

const wrapGrow = await evaluate(`(() => {
  const grid = __app.grid;
  __app.selectCell(5, 8);
  __app.setCellRaw(5, 8, '这是一段很长的自动换行文本，用来验证行高会按内容自动增高而不是溢出到相邻行');
  __app.toggleWrap();
  grid.layout();
  return { before: grid.rowY[6] - grid.rowY[5], after: grid.rowY[6] - grid.rowY[5] };
})()`);
check('换行行高按内容自适应', wrapGrow.after > 26, true);

// ---------- 表头分隔线与网格线同一晶格（回归：线被底色覆盖 / 角标边框偏 1px） ----------
const lattice = await evaluate(`(() => {
  const grid = __app.grid;
  grid.viewport.scrollLeft = 0;
  grid.viewport.scrollTop = 0;
  grid.drawNow();
  const ctx = grid.context;
  const dpr = grid.dpr;
  const hex = (x, y) => {
    const d = ctx.getImageData(Math.floor(x * dpr), Math.floor(y * dpr), 1, 1).data;
    return d[0] * 65536 + d[1] * 256 + d[2];
  };
  const b = 46 + grid.colX[1]; // A|B 列边界所在的晶格 x（host 坐标）
  return {
    headerLine: hex(b + 0.5, 13),
    contentLine: hex(b + 0.5, 200),
    rowHeaderLine: hex(23, 26 + grid.rowY[1] + 0.5),
    contentRowLine: hex(200, 26 + grid.rowY[1] + 0.5),
    topDivider: hex(200, 26.5),
    leftDivider: hex(46.5, 200),
    cornerDivider: hex(20, 26.5),
  };
})()`);
const GRID_LINE_RGB = 0xdbe4e6;
const CHROME_BORDER_RGB = 0xbfc8ca;
check('列头分隔线与内容网格线同位同色', [lattice.headerLine, lattice.contentLine], [GRID_LINE_RGB, GRID_LINE_RGB]);
check('行头分隔线与内容网格线同位同色', [lattice.rowHeaderLine, lattice.contentRowLine], [GRID_LINE_RGB, GRID_LINE_RGB]);
check('表头/行头分隔线为深色且贯穿角标', [lattice.topDivider, lattice.leftDivider, lattice.cornerDivider], [CHROME_BORDER_RGB, CHROME_BORDER_RGB, CHROME_BORDER_RGB]);

// ---------- 回归：Bug 修复验证 ----------

// Ctrl+C 快捷键复制（回归：曾误写成 'column' 导致永不触发）
await evaluate('__app.selectCell(0, 0); __app.clipboard = null;');
await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'c', code: 'KeyC', modifiers: 2 });
await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', modifiers: 2 });
await sleep(80);
check('Ctrl+C 触发复制', await evaluate("Boolean(__app.clipboard)"), true);

// 编辑内容保留原格式与数字格式（回归：重新输入曾清掉格式）
const fmtKeep = await evaluate(`(() => {
  __app.selectCell(30, 3);
  __app.setCellRaw(30, 3, '50%');
  __app.toggleFont('bold');
  __app.setCellRaw(30, 3, '0.75');
  const cell = __app.sheet().cells.get('30,3');
  return { bold: cell?.s?.font?.bold, z: cell?.z, text: __app.cellInfo(30, 3).text };
})()`);
check('编辑内容保留格式', fmtKeep.bold, true);
check('编辑内容保留数字格式', [fmtKeep.z, fmtKeep.text], ['0%', '75%']);

// 名称框跳转
const jumped = await evaluate(`(() => {
  const box = document.getElementById('name-box');
  box.focus();
  box.value = 'D9';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  return { ...__app.selection };
})()`);
check('名称框输入地址跳转', [jumped.ar, jumped.ac], [8, 3]);
const rangeJump = await evaluate(`(() => {
  const box = document.getElementById('name-box');
  box.focus();
  box.value = 'B2:C3';
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  return { ...__app.selection };
})()`);
check('名称框支持区域地址', [rangeJump.r1, rangeJump.c1, rangeJump.r2, rangeJump.c2], [1, 1, 2, 2]);

// ⋯ 操作菜单（触摸友好，替代右键 / 长按）
await evaluate(`(() => {
  const btn = [...document.querySelectorAll('.titlebar .tb-btn')].find((el) => el.getAttribute('aria-label') === '更多操作');
  btn.click();
})()`);
await sleep(150);
const actionMenu = await evaluate(`(() => ({
  open: !!document.querySelector('.action-menu'),
  items: [...document.querySelectorAll('.action-menu [role="menuitem"]')].map((el) => el.textContent),
}))()`);
check('⋯ 菜单可打开', actionMenu.open, true);
check('⋯ 菜单含行列操作', ['插入行（上方）', '删除行', '插入列（左侧）', '删除列'].every((t) => actionMenu.items.includes(t)), true);
check('⋯ 菜单含行列尺寸与查找', ['行高…', '列宽…', '查找 / 替换…'].every((t) => actionMenu.items.includes(t)), true);
await evaluate("document.querySelector('.action-menu [role=\"menuitem\"]').focus(); document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))");
await sleep(150);
check('Esc 关闭 ⋯ 菜单', await evaluate("!!document.querySelector('.action-menu')"), false);

// ---------- 插入 / 删除行列与公式引用平移 ----------
const struct = await evaluate(`(() => {
  const sheet = __app.sheet();
  sheet.cells.clear();
  __app.selectCell(0, 0);
  __app.setCellRaw(0, 0, '1');
  __app.selectCell(1, 0);
  __app.setCellRaw(1, 0, '=A1+1');
  __app.selectCell(2, 0);
  __app.setCellRaw(2, 0, '=SUM(A1:A2)');
  __app.selectCell(1, 0);
  __app.insertRowsAbove();
  return {
    moved: sheet.cells.get('2,0')?.f,
    range: sheet.cells.get('3,0')?.f,
    blankRow: !sheet.cells.get('1,0'),
  };
})()`);
check('插入行后公式下移', struct.moved, '=A1+1');
check('插入点在区域内时区域扩大', struct.range, '=SUM(A1:A3)');
check('插入的行为空', struct.blankRow, true);

const structUndo = await evaluate(`(() => {
  __app.undo();
  const sheet = __app.sheet();
  return { a2: sheet.cells.get('1,0')?.f, a3: sheet.cells.get('2,0')?.f, rows: sheet.cells.size };
})()`);
check('撤销插入行恢复公式', [structUndo.a2, structUndo.a3], ['=A1+1', '=SUM(A1:A2)']);

const structDel = await evaluate(`(() => {
  const sheet = __app.sheet();
  __app.selectCell(1, 0);
  __app.deleteSelectedRows();
  return { a2: sheet.cells.get('1,0')?.f, a3: sheet.cells.get('2,0')?.f };
})()`);
check('删除行后公式上移且区域收缩', [structDel.a2, structDel.a3], ['=SUM(A1:A1)', null]);

// 复制粘贴平移相对引用
const pasteRef = await evaluate(`(() => {
  __app.selectCell(0, 0);
  __app.setCellRaw(0, 0, '=B10');
  __app.selectRange(0, 0, 0, 0);
  __app.copySelection(false);
  __app.selectCell(2, 0);
  __app.pasteText(__app.clipboard.text);
  return __app.sheet().cells.get('2,0')?.f;
})()`);
check('粘贴平移相对引用', pasteRef, '=B12');

// 查找定位
const findRes = await evaluate(`(() => {
  __app.openFind();
  __app.find.query = 'SUM';
  __app.selectCell(5, 5);
  __app.findNext();
  const sel = { ...__app.selection };
  __app.closeFind();
  return sel;
})()`);
check('查找定位到匹配单元格', [findRes.ar, findRes.ac], [1, 0]);

// ---------- 截图 ----------
await evaluate('window.scrollTo(0, 0); __app.grid.viewport.scrollLeft = 0; __app.grid.viewport.scrollTop = 0; __app.selectCell(0, 0); __app.grid.refreshVisible(); __app.toastVisible = false; __app.renderShell();');
await sleep(300);
const shot = await send('Page.captureScreenshot', { format: 'png' });
fs.mkdirSync(new URL('./artifacts/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('./artifacts/canvas-app.png', import.meta.url), Buffer.from(shot.data, 'base64'));

check('无运行时错误', errors, []);

const failed = results.filter((r) => !r.ok);
console.log(`\n共 ${results.length} 项，失败 ${failed.length} 项`);
ws.close();
if (failed.length) process.exitCode = 1;

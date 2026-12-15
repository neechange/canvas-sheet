// 性能对比：Canvas 版 vs DOM 版，同样的滚动步数下每帧刷新耗时
import fs from 'node:fs';

const CDP_PORT = Number(process.argv[2]) || 9334;
const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
const page = targets.find((t) => t.type === 'page');
const ws = new WebSocket(page.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
ws.onmessage = (event) => {
  const msg = JSON.parse(event.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  }
};
await new Promise((r) => { ws.onopen = r; });
const send = (method, params = {}) => new Promise((resolve, reject) => {
  const i = ++id;
  pending.set(i, { resolve, reject });
  ws.send(JSON.stringify({ id: i, method, params }));
});
const evaluate = async (expression) => {
  const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text);
  return res.result.value;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await send('Runtime.enable');
await send('Page.enable');
await send('Network.enable');
await send('Network.setCacheDisabled', { cacheDisabled: true });

async function load(url) {
  await send('Page.navigate', { url: `${url}?p=${Date.now()}` });
  await sleep(1600);
  await evaluate('localStorage.clear()');
  await send('Page.reload', { ignoreCache: true });
  await sleep(1700);
}

const scrollBench = `(async (wrapName) => {
  const grid = __app.grid;
  const vp = grid.viewport;
  const times = [];
  const original = grid[wrapName].bind(grid);
  grid[wrapName] = (...args) => {
    const t0 = performance.now();
    const out = original(...args);
    times.push(performance.now() - t0);
    return out;
  };
  vp.scrollTop = 0;
  vp.scrollLeft = 0;
  await new Promise((r) => requestAnimationFrame(r));
  const frames = 90;
  for (let i = 0; i < frames; i += 1) {
    vp.scrollLeft = (i % 45) * 80;
    vp.scrollTop = Math.floor(i / 45) * 600;
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  }
  grid[wrapName] = original;
  times.sort((a, b) => a - b);
  const avg = times.reduce((s, v) => s + v, 0) / times.length;
  return {
    samples: times.length,
    avg: Number(avg.toFixed(2)),
    p50: Number(times[Math.floor(times.length * 0.5)].toFixed(2)),
    p95: Number(times[Math.floor(times.length * 0.95)].toFixed(2)),
    max: Number(times[times.length - 1].toFixed(2)),
  };
})`;

await load('http://127.0.0.1:8766/');
const canvas = await evaluate(`(async () => {
  const info = __app.grid.getDebugInfo();
  const dom = document.querySelectorAll('#grid-host *').length;
  const bench = await ${scrollBench}('draw');
  return { ...bench, dom, renderedCells: info.renderedCells, totalCells: __app.sheet().rowCount * __app.sheet().colCount, dpr: info.dpr };
})()`);

await load('http://127.0.0.1:8767/');
const dom = await evaluate(`(async () => {
  const dom = document.querySelectorAll('#grid-host *').length;
  const bench = await ${scrollBench}('syncScroll');
  return { ...bench, dom, cells: document.querySelectorAll('.grid-cell').length };
})()`);

console.log(JSON.stringify({ canvas, dom }, null, 2));
ws.close();

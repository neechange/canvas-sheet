// Canvas 表格视图：单张 canvas 绘制表头与可视单元格，虚拟滚动 + 原生滚动惯性。
// 不创建逐单元格 DOM；滚动时只重绘一帧，触摸用原生滚动 + 右下角选区手柄扩选。
// 表头与内容同在一张画布上，靠裁剪区域区分：每帧本来就整体重绘，分层没有收益。
import { colToName } from '../core/refs.js';
import { colWidth, rowHeight } from '../core/model.js';

const HEADER_WIDTH = 46;
const HEADER_HEIGHT = 26;
const ROW_BUFFER = 2;
const COLUMN_BUFFER = 2;
const MAX_SPILL_COLUMNS = 15;
const MAX_WRAP_CELLS = 8000;
const RESIZE_HIT = 6;
const MIN_COLUMN_WIDTH = 24;
const MIN_ROW_HEIGHT = 12;

const COLORS = {
  chrome: '#eff5f7',
  chromeBorder: '#bfc8ca',
  gridLine: '#dbe4e6',
  text: '#191c1d',
  muted: '#3f484a',
  accent: '#006876',
  accentSoft: '#cde7ed',
  white: '#ffffff',
  danger: '#ba1a1a',
};

// 选区底色：primary #006876 的 10% 透明度
const SELECTION_FILL = 'rgba(0, 104, 118, 0.10)';

const BORDER_WIDTH = { thin: 1, medium: 2, thick: 3, dashed: 1, dotted: 1, double: 3 };
const DEFAULT_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans SC", sans-serif';

// 在递增的行高/列宽偏移表里二分查找某个位置所属的索引
function findOffsetIndex(offsets, position) {
  if (position < 0) return 0;
  const lastIndex = offsets.length - 2;
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (offsets[middle] <= position) low = middle + 1;
    else high = middle;
  }
  return Math.min(lastIndex, Math.max(0, low - 1));
}

function crispLine(value) {
  return Math.round(value) + 0.5;
}

export class CanvasGridView {
  constructor(options) {
    this.host = options.host;
    this.getSheet = options.getSheet;
    this.getCellInfo = options.getCellInfo;
    this.getMergeAt = options.getMergeAt;
    this.getSelection = options.getSelection;
    this.onSelect = options.onSelect;
    this.onSelectColumn = options.onSelectColumn;
    this.onSelectRow = options.onSelectRow;
    this.onSelectAll = options.onSelectAll;
    this.onEditRequest = options.onEditRequest;
    this.isBlankAt = options.isBlankAt;
    this.onZoomRequest = options.onZoomRequest;
    this.onHint = options.onHint;
    this.onScroll = options.onScroll;
    this.onGrowRows = options.onGrowRows;
    // 表头拖动调行高 / 列宽（指针事件，触摸屏同样可用）
    this.onColumnResize = options.onColumnResize || null;
    this.onRowResize = options.onRowResize || null;
    this.zoom = Number(options.zoom) > 0 ? Number(options.zoom) : 1;

    this.textWidthCache = new Map();
    this.renderFrame = 0;
    this.isMouseSelecting = false;
    this.isHandleDragging = false;
    this.hoverCell = null;
    this.lastTapCell = null;
    this.lastTouchTime = 0;
    this.cachedViewportRect = null;
    this.announceTimer = 0;
    this.lastAnnouncement = '';
    this.lastGrowTime = 0;
    this.resizing = null;

    this.build();
    this.bind();
    this.bindEnvironment();
    this.observer = new ResizeObserver(() => this.handleResize());
    this.observer.observe(this.host);
  }

  build() {
    this.host.innerHTML = '';

    const createLayer = (className, tag = 'div') => {
      const element = document.createElement(tag);
      element.className = className;
      this.host.appendChild(element);
      return element;
    };

    this.canvas = createLayer('grid-canvas', 'canvas');
    this.corner = createLayer('grid-corner');
    this.corner.textContent = '◢';

    this.viewport = createLayer('grid-viewport');
    this.spacer = document.createElement('div');
    this.spacer.className = 'grid-spacer';
    this.viewport.appendChild(this.spacer);

    this.handle = createLayer('grid-handle');
    this.editorLayer = createLayer('grid-editor-layer');
    this.announcer = createLayer('sr-announcer');
    this.announcer.setAttribute('aria-live', 'polite');
    this.announcer.setAttribute('aria-atomic', 'true');

    this.context = this.canvas.getContext('2d');

    this.resizeCanvases();
  }

  setZoom(value) {
    const nextZoom = Math.max(0.4, Math.min(3, Number(value) || 1));
    if (Math.abs(nextZoom - this.zoom) < 0.001) return this.zoom;
    this.zoom = nextZoom;
    this.layout();
    return this.zoom;
  }

  resizeCanvases() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.dpr = dpr;
    this.hostWidth = Math.max(0, this.host.clientWidth);
    this.hostHeight = Math.max(0, this.host.clientHeight);
    this.viewportWidth = Math.max(0, this.hostWidth - HEADER_WIDTH);
    this.viewportHeight = Math.max(0, this.hostHeight - HEADER_HEIGHT);
    this.cachedViewportRect = null;

    // 像素尺寸没变就不重设 canvas.width/height：赋值会清空画布并重新分配显存
    const canvas = this.canvas;
    const context = this.context;
    canvas.style.width = `${this.hostWidth}px`;
    canvas.style.height = `${this.hostHeight}px`;
    const pixelWidth = Math.max(1, Math.round(this.hostWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(this.hostHeight * dpr));
    if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
      canvas.width = pixelWidth;
      canvas.height = pixelHeight;
    }
    context.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  // DPR 变化（跨屏拖动、浏览器缩放）与回到前台时重新分配 canvas 并重绘
  bindEnvironment() {
    const watch = () => {
      if (typeof window.matchMedia !== 'function') return;
      const query = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
      this.devicePixelRatioQuery = query;
      const onChange = () => {
        if (query.removeEventListener) query.removeEventListener('change', onChange);
        else if (query.removeListener) query.removeListener(onChange);
        this.resizeCanvases();
        this.requestRender();
        this.positionHandle();
        watch();
      };
      if (query.addEventListener) query.addEventListener('change', onChange, { once: true });
      else if (query.addListener) query.addListener(onChange);
    };
    watch();

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      this.resizeCanvases();
      this.requestRender();
    });
  }

  // 拖拽期间复用视口矩形：pointerdown 时刷新一次，move 里不再触发布局计算
  viewRect(refresh = false) {
    if (refresh || !this.cachedViewportRect) {
      this.cachedViewportRect = this.viewport.getBoundingClientRect();
    }
    return this.cachedViewportRect;
  }

  announce(message) {
    if (!message || !this.announcer) return;
    if (message === this.lastAnnouncement) return;
    this.lastAnnouncement = message;
    clearTimeout(this.announceTimer);
    this.announceTimer = setTimeout(() => {
      if (this.announcer) this.announcer.textContent = message;
    }, 260);
  }

  handleResize() {
    if (!this.colX) {
      this.resizeCanvases();
      return;
    }
    this.resizeCanvases();
    this.requestRender();
    this.positionHandle();
  }

  bind() {
    // 滚动事件在每帧绘制前派发，同步绘制可让内容与滚动位置同帧更新
    this.viewport.addEventListener('scroll', () => {
      this.drawNow();
      this.maybeGrowRows();
      if (this.onScroll) this.onScroll();
    }, { passive: true });

    // Ctrl / ⌘ + 滚轮缩放
    this.viewport.addEventListener('wheel', (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      if (this.onZoomRequest) this.onZoomRequest(event.deltaY > 0 ? -1 : 1);
    }, { passive: false });

    // 不提供右键菜单（触屏没有右键），只屏蔽浏览器默认菜单
    this.viewport.addEventListener('contextmenu', (event) => event.preventDefault());

    this.viewport.addEventListener('pointerdown', (event) => this.handlePointerDown(event));
    this.viewport.addEventListener('pointermove', (event) => this.handlePointerMove(event));
    this.viewport.addEventListener('pointerup', (event) => this.handlePointerUp(event));
    this.viewport.addEventListener('pointercancel', () => this.resetTouch());

    this.viewport.addEventListener('dblclick', (event) => {
      if (performance.now() - this.lastTouchTime < 700) return;
      const cell = this.pointToCell(event.clientX, event.clientY);
      if (cell) this.onEditRequest(cell.row, cell.column);
    });

    this.bindHeaders();
    this.corner.addEventListener('pointerup', (event) => {
      event.preventDefault();
      this.onSelectAll();
    });

    // 右下角选区手柄：触屏扩大选区的主力交互
    this.handle.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      this.viewRect(true);
      this.isHandleDragging = true;
      this.hoverCell = { row: this.getSelection().r2, column: this.getSelection().c2 };
      this.host.classList.add('is-extending');
      try {
        this.handle.setPointerCapture(event.pointerId);
      } catch {
        // 某些浏览器不允许捕获时忽略
      }
    });
    this.handle.addEventListener('pointermove', (event) => {
      if (!this.isHandleDragging) return;
      event.preventDefault();
      this.updateHandleDrag(event.clientX, event.clientY);
    });
    const endHandle = (event) => {
      if (!this.isHandleDragging) return;
      this.isHandleDragging = false;
      this.hoverCell = null;
      this.stopEdgeScroll();
      this.host.classList.remove('is-extending');
      try {
        this.handle.releasePointerCapture(event.pointerId);
      } catch {
        // 忽略
      }
    };
    this.handle.addEventListener('pointerup', endHandle);
    this.handle.addEventListener('pointercancel', endHandle);
  }

  // 列头 / 行头（与内容同一张 canvas，按坐标区分区域）：
  // 单击整列/整行选择；按住表头边界拖动调列宽/行高（指针事件，触摸同样可用）
  bindHeaders() {
    const canvas = this.canvas;
    let dragStart = null;

    const region = (event) => {
      const rect = this.viewRect();
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;
      // 表头在 viewport 矩形之外（负坐标区）：上边条为列头、左边条为行头
      if (x < -HEADER_WIDTH || y < -HEADER_HEIGHT) return null;
      if (x < 0 && y < 0) return 'corner';
      if (y < 0) return 'col';
      if (x < 0) return 'row';
      return null;
    };

    // 表头边界热区比 1px 网格线宽，触摸也好命中
    const boundaryAt = (event, kind) => {
      const viewportRect = this.viewRect();
      const metrics = this.frozenMetrics();
      if (kind === 'col') {
        const viewX = event.clientX - viewportRect.left;
        const sheetX = viewX < metrics.frozenWidth ? viewX : viewX + this.viewport.scrollLeft;
        return this.boundaryColumnAt(sheetX);
      }
      const viewY = event.clientY - viewportRect.top;
      const sheetY = viewY < metrics.frozenHeight ? viewY : viewY + this.viewport.scrollTop;
      return this.boundaryRowAt(sheetY);
    };

    canvas.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      this.viewRect(true);
      const kind = region(event);
      if (!kind || kind === 'corner') return;
      const canResize = kind === 'col' ? this.onColumnResize : this.onRowResize;
      const hit = canResize ? boundaryAt(event, kind) : -1;
      if (hit >= 0) {
        event.preventDefault();
        this.resizing = {
          kind,
          index: hit,
          start: kind === 'col' ? event.clientX : event.clientY,
          startSize: kind === 'col'
            ? this.colX[hit + 1] - this.colX[hit]
            : this.rowY[hit + 1] - this.rowY[hit],
        };
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          // 忽略
        }
        return;
      }
      dragStart = { x: event.clientX, y: event.clientY };
    });

    canvas.addEventListener('pointermove', (event) => {
      if (this.resizing) {
        event.preventDefault();
        const delta = (this.resizing.kind === 'col' ? event.clientX : event.clientY) - this.resizing.start;
        const min = this.resizing.kind === 'col' ? MIN_COLUMN_WIDTH : MIN_ROW_HEIGHT;
        const nextSize = Math.max(min, Math.round(this.resizing.startSize + delta));
        if (this.resizing.kind === 'col') this.onColumnResize(this.resizing.index, nextSize);
        else this.onRowResize(this.resizing.index, nextSize);
        return;
      }
      // 悬停在边界附近时显示调整光标
      const kind = region(event);
      let cursor = '';
      if (kind === 'col' && this.onColumnResize && boundaryAt(event, 'col') >= 0) cursor = 'col-resize';
      else if (kind === 'row' && this.onRowResize && boundaryAt(event, 'row') >= 0) cursor = 'row-resize';
      if (this.canvas.style.cursor !== cursor) this.canvas.style.cursor = cursor;
    });

    canvas.addEventListener('pointerup', (event) => {
      if (this.resizing) {
        this.resizing = null;
        try {
          canvas.releasePointerCapture(event.pointerId);
        } catch {
          // 忽略
        }
        return;
      }
      if (!dragStart) return;
      const movedDistance = Math.hypot(event.clientX - dragStart.x, event.clientY - dragStart.y);
      dragStart = null;
      if (movedDistance > 12) return;
      const kind = region(event);
      if (!kind || kind === 'corner') return;
      const headerIndex = kind === 'col'
        ? this.pointToColumn(event.clientX)
        : this.pointToRow(event.clientY);
      if (headerIndex < 0) return;
      if (kind === 'col') this.onSelectColumn(headerIndex);
      else this.onSelectRow(headerIndex);
    });
    canvas.addEventListener('pointercancel', () => {
      dragStart = null;
      this.resizing = null;
    });
  }

  // 距列头右边界 RESIZE_HIT 像素内返回该列（找不到返回 -1）
  boundaryColumnAt(sheetX) {
    if (!this.colX) return -1;
    for (let column = 0; column < this.colX.length - 1; column += 1) {
      const boundary = this.colX[column + 1];
      if (Math.abs(sheetX - boundary) <= RESIZE_HIT) return column;
    }
    return -1;
  }

  boundaryRowAt(sheetY) {
    if (!this.rowY) return -1;
    for (let row = 0; row < this.rowY.length - 1; row += 1) {
      const boundary = this.rowY[row + 1];
      if (Math.abs(sheetY - boundary) <= RESIZE_HIT) return row;
    }
    return -1;
  }

  resetTouch() {
    this.touchStartPoint = null;
    this.hoverCell = null;
    this.stopEdgeScroll();
    this.host.classList.remove('is-select-drag');
  }

  updateHandleDrag(clientX, clientY) {
    const cell = this.pointToCell(clientX, clientY, true);
    if (cell && (cell.row !== this.hoverCell?.row || cell.column !== this.hoverCell?.column)) {
      this.hoverCell = cell;
      this.onSelect(cell.row, cell.column, true);
    }
    this.startEdgeScroll(clientX, clientY);
  }

  handlePointerDown(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.pointerType === 'mouse' && performance.now() - this.lastTouchTime < 700) return;
    this.viewRect(true);

    if (event.pointerType === 'touch') {
      // 触屏：单击选中、双击编辑，拖动交给原生滚动；
      // 扩展选区用右下角手柄（不依赖长按，避免与系统手势/文本选择冲突）
      this.touchStartPoint = { x: event.clientX, y: event.clientY, time: performance.now() };
      return;
    }

    const cell = this.pointToCell(event.clientX, event.clientY);
    if (!cell) return;
    event.preventDefault();
    this.isMouseSelecting = true;
    this.onSelect(cell.row, cell.column, event.shiftKey);
    try {
      this.viewport.setPointerCapture(event.pointerId);
    } catch {
      // 部分浏览器不允许捕获指针，忽略即可
    }
  }

  handlePointerMove(event) {
    if (event.pointerType === 'touch') return;
    if (!this.isMouseSelecting) return;
    const cell = this.pointToCell(event.clientX, event.clientY, true);
    if (!cell) return;
    if (cell.row === this.hoverCell?.row && cell.column === this.hoverCell?.column) return;
    this.hoverCell = cell;
    this.onSelect(cell.row, cell.column, true);
  }

  handlePointerUp(event) {
    if (event.pointerType !== 'touch') {
      if (this.isMouseSelecting) {
        this.isMouseSelecting = false;
        this.hoverCell = null;
        try {
          this.viewport.releasePointerCapture(event.pointerId);
        } catch {
          // 忽略
        }
      }
      return;
    }

    this.lastTouchTime = performance.now();
    const touchStart = this.touchStartPoint;
    this.touchStartPoint = null;
    this.stopEdgeScroll();
    this.host.classList.remove('is-select-drag');
    if (!touchStart) return;
    if (Math.hypot(event.clientX - touchStart.x, event.clientY - touchStart.y) > 10) return;

    const cell = this.pointToCell(event.clientX, event.clientY);
    if (!cell) return;
    const tapTime = performance.now();
    const previousTap = this.lastTapCell;
    if (
      previousTap
      && previousTap.row === cell.row
      && previousTap.column === cell.column
      && tapTime - previousTap.time < 350
    ) {
      this.lastTapCell = null;
      this.onEditRequest(cell.row, cell.column);
    } else {
      this.lastTapCell = { row: cell.row, column: cell.column, time: tapTime };
      this.onSelect(cell.row, cell.column, false);
    }
  }

  // 手指/指针停在边缘时持续滚动：每帧滚动一小步，并同步扩展选区
  startEdgeScroll(clientX, clientY) {
    this.edgeScrollPoint = { x: clientX, y: clientY };
    if (this.edgeScrollFrame) return;
    const scrollStep = () => {
      this.edgeScrollFrame = 0;
      const pointerPosition = this.edgeScrollPoint;
      if (!pointerPosition) return;
      const didScroll = this.edgeScrollStep(pointerPosition.x, pointerPosition.y);
      if (!didScroll) return;
      const nextCell = this.pointToCell(pointerPosition.x, pointerPosition.y, true);
      if (nextCell && (nextCell.row !== this.hoverCell?.row || nextCell.column !== this.hoverCell?.column)) {
        this.hoverCell = nextCell;
        this.onSelect(nextCell.row, nextCell.column, true);
      }
      this.edgeScrollFrame = requestAnimationFrame(scrollStep);
    };
    this.edgeScrollFrame = requestAnimationFrame(scrollStep);
  }

  stopEdgeScroll() {
    this.edgeScrollPoint = null;
    if (this.edgeScrollFrame) {
      cancelAnimationFrame(this.edgeScrollFrame);
      this.edgeScrollFrame = 0;
    }
  }

  edgeScrollStep(clientX, clientY) {
    const viewportRect = this.viewRect();
    const edgeMargin = 32;
    const maxScrollSpeed = 26;
    let deltaX = 0;
    let deltaY = 0;
    if (clientX < viewportRect.left + edgeMargin) {
      deltaX = -Math.ceil(
        maxScrollSpeed * Math.min(1, (viewportRect.left + edgeMargin - clientX) / edgeMargin),
      );
    } else if (clientX > viewportRect.right - edgeMargin) {
      deltaX = Math.ceil(
        maxScrollSpeed * Math.min(1, (clientX - (viewportRect.right - edgeMargin)) / edgeMargin),
      );
    }
    if (clientY < viewportRect.top + edgeMargin) {
      deltaY = -Math.ceil(
        maxScrollSpeed * Math.min(1, (viewportRect.top + edgeMargin - clientY) / edgeMargin),
      );
    } else if (clientY > viewportRect.bottom - edgeMargin) {
      deltaY = Math.ceil(
        maxScrollSpeed * Math.min(1, (clientY - (viewportRect.bottom - edgeMargin)) / edgeMargin),
      );
    }
    if (!deltaX && !deltaY) return false;
    const previousScrollLeft = this.viewport.scrollLeft;
    const previousScrollTop = this.viewport.scrollTop;
    this.viewport.scrollLeft = previousScrollLeft + deltaX;
    this.viewport.scrollTop = previousScrollTop + deltaY;
    return this.viewport.scrollLeft !== previousScrollLeft
      || this.viewport.scrollTop !== previousScrollTop;
  }

  pointToCell(clientX, clientY, clampToSheet = false) {
    const viewportRect = this.viewRect();
    const metrics = this.frozenMetrics();
    const viewX = clientX - viewportRect.left;
    const viewY = clientY - viewportRect.top;
    if (viewX < 0 || viewY < 0) return null;

    // 冻结区域用视图坐标，滚动区域加上滚动偏移
    let sheetX = viewX < metrics.frozenWidth ? viewX : viewX + this.viewport.scrollLeft;
    let sheetY = viewY < metrics.frozenHeight ? viewY : viewY + this.viewport.scrollTop;
    if (clampToSheet) {
      sheetX = Math.max(0, Math.min(sheetX, this.colX[this.colX.length - 1] - 1));
      sheetY = Math.max(0, Math.min(sheetY, this.rowY[this.rowY.length - 1] - 1));
    }
    const sheet = this.getSheet();
    const column = findOffsetIndex(this.colX, sheetX);
    const row = findOffsetIndex(this.rowY, sheetY);
    if (row >= sheet.rowCount || column >= sheet.colCount) return null;
    return { row, column };
  }

  pointToColumn(clientX) {
    const viewportRect = this.viewRect();
    const metrics = this.frozenMetrics();
    const viewX = clientX - viewportRect.left;
    if (viewX < 0) return -1;
    const sheetX = viewX < metrics.frozenWidth ? viewX : viewX + this.viewport.scrollLeft;
    const column = findOffsetIndex(this.colX, sheetX);
    return column < this.getSheet().colCount ? column : -1;
  }

  pointToRow(clientY) {
    const viewportRect = this.viewRect();
    const metrics = this.frozenMetrics();
    const viewY = clientY - viewportRect.top;
    if (viewY < 0) return -1;
    const sheetY = viewY < metrics.frozenHeight ? viewY : viewY + this.viewport.scrollTop;
    const row = findOffsetIndex(this.rowY, sheetY);
    return row < this.getSheet().rowCount ? row : -1;
  }

  layout() {
    const sheet = this.getSheet();
    const zoom = this.zoom || 1;
    this.colX = [0];
    for (let column = 0; column < sheet.colCount; column += 1) {
      this.colX.push(this.colX[column] + Math.max(MIN_COLUMN_WIDTH, Math.round(colWidth(sheet, column) * zoom)));
    }
    // 自动换行的行按内容增高（手动行高取较大者，不会把内容裁掉）
    const wrapNeeds = this.computeWrapNeeds(sheet, zoom);
    this.rowY = [0];
    for (let row = 0; row < sheet.rowCount; row += 1) {
      const base = Math.max(MIN_ROW_HEIGHT, Math.round(rowHeight(sheet, row) * zoom));
      const needed = wrapNeeds.get(row) || 0;
      this.rowY.push(this.rowY[row] + Math.max(base, Math.round(needed)));
    }
    this.spacer.style.width = `${this.colX[this.colX.length - 1]}px`;
    this.spacer.style.height = `${this.rowY[this.rowY.length - 1]}px`;
    this.requestRender();
    this.positionHandle();
  }

  // 自动换行单元格所需的行高（像素，含缩放）；只统计含 wrapText 的格子，数量有上限
  computeWrapNeeds(sheet, zoom) {
    const needs = new Map();
    let processed = 0;
    for (const key of sheet.cells.keys()) {
      const [row, col] = key.split(',').map(Number);
      const cell = sheet.cells.get(key);
      if (!cell?.s?.alignment?.wrapText) continue;
      if (processed >= MAX_WRAP_CELLS) break;
      processed += 1;
      const info = this.getCellInfo(row, col);
      const text = info.text;
      if (!text) continue;
      const style = info.style;
      const font = this.fontString(style);
      const size = (style?.font?.size || 13) * (zoom || 1);
      const padding = Math.max(4, Math.round(6 * zoom));
      const merge = this.getMergeAt ? this.getMergeAt(row, col) : null;
      const firstColumn = merge ? merge.c1 : col;
      const lastColumn = merge ? merge.c2 : col;
      const width = this.colX[lastColumn + 1] - this.colX[firstColumn];
      const innerWidth = Math.max(8, width - padding * 2);
      const lines = this.wrapTextLines(text, font, innerWidth).length;
      const height = lines * size * 1.45 + padding * 2 + 4;
      if (height > (needs.get(row) || 0)) needs.set(row, height);
    }
    return needs;
  }

  // 冻结行列的像素尺寸：冻结区域固定在左上角，不随滚动移动
  frozenMetrics() {
    const sheet = this.getSheet();
    const frozenRows = Math.min(sheet.freezeRows || 0, sheet.rowCount);
    const frozenColumns = Math.min(sheet.freezeCols || 0, sheet.colCount);
    return {
      frozenRows,
      frozenColumns,
      frozenHeight: this.rowY ? this.rowY[frozenRows] || 0 : 0,
      frozenWidth: this.colX ? this.colX[frozenColumns] || 0 : 0,
    };
  }

  visibleWindow(withBuffer = true) {
    const metrics = this.frozenMetrics();
    const { scrollLeft, scrollTop } = this.viewport;
    const viewportWidth = this.viewportWidth || this.viewport.clientWidth;
    const viewportHeight = this.viewportHeight || this.viewport.clientHeight;
    const sheet = this.getSheet();

    let firstColumn = findOffsetIndex(this.colX, scrollLeft + metrics.frozenWidth);
    let lastColumn = findOffsetIndex(this.colX, scrollLeft + viewportWidth - 1);
    let firstRow = findOffsetIndex(this.rowY, scrollTop + metrics.frozenHeight);
    let lastRow = findOffsetIndex(this.rowY, scrollTop + viewportHeight - 1);

    firstColumn = Math.max(firstColumn, metrics.frozenColumns);
    firstRow = Math.max(firstRow, metrics.frozenRows);

    if (withBuffer) {
      firstColumn = Math.max(metrics.frozenColumns, firstColumn - COLUMN_BUFFER);
      lastColumn = Math.min(sheet.colCount - 1, lastColumn + COLUMN_BUFFER);
      firstRow = Math.max(metrics.frozenRows, firstRow - ROW_BUFFER);
      lastRow = Math.min(sheet.rowCount - 1, lastRow + ROW_BUFFER);
    }
    return { firstRow, lastRow, firstColumn, lastColumn };
  }

  requestRender() {
    if (this.renderFrame) return;
    this.renderFrame = requestAnimationFrame(() => {
      this.renderFrame = 0;
      this.draw();
      this.positionHandle();
    });
  }

  refreshVisible() {
    this.requestRender();
  }

  // 跳过 rAF 直接重绘：滚动事件里调用，避免内容比滚动条慢一帧
  drawNow() {
    if (this.renderFrame) {
      cancelAnimationFrame(this.renderFrame);
      this.renderFrame = 0;
    }
    this.draw();
    this.positionHandle();
  }

  // 滚到接近末尾时请求上层扩充行数，避免 500 行就到底
  maybeGrowRows() {
    if (!this.onGrowRows || !this.rowY) return;
    if (performance.now() - this.lastGrowTime < 200) return;
    const totalHeight = this.rowY[this.rowY.length - 1];
    if (this.viewport.scrollTop + this.viewportHeight < totalHeight - 2 * (this.rowY[1] || 26)) return;
    this.lastGrowTime = performance.now();
    this.onGrowRows();
  }

  updateSelection() {
    this.requestRender();
    this.positionHandle();
  }

  getDebugInfo() {
    const visibleRange = this.visibleWindow(false);
    const renderedCells = (visibleRange.lastRow - visibleRange.firstRow + 1)
      * (visibleRange.lastColumn - visibleRange.firstColumn + 1);
    return {
      zoom: this.zoom,
      scrollLeft: this.viewport.scrollLeft,
      scrollTop: this.viewport.scrollTop,
      visible: visibleRange,
      renderedCells: Math.max(0, renderedCells),
      totalWidth: this.colX?.[this.colX.length - 1] || 0,
      totalHeight: this.rowY?.[this.rowY.length - 1] || 0,
      dpr: this.dpr,
    };
  }

  // ---------- 绘制 ----------

  fontString(style) {
    const font = style?.font;
    const size = (font?.size || 13) * (this.zoom || 1);
    const weight = font?.bold ? '600' : '400';
    const italic = font?.italic ? 'italic ' : '';
    const family = font?.name ? `"${font.name}", ${DEFAULT_FONT}` : DEFAULT_FONT;
    return `${italic}${weight} ${size}px ${family}`;
  }

  measureText(text, font) {
    const cacheKey = `${font}\u0000${text}`;
    let width = this.textWidthCache.get(cacheKey);
    if (width === undefined) {
      this.context.save();
      this.context.font = font;
      width = this.context.measureText(text).width;
      this.context.restore();
      if (this.textWidthCache.size > 6000) this.textWidthCache.clear();
      this.textWidthCache.set(cacheKey, width);
    }
    return width;
  }

  draw() {
    if (!this.colX || !this.context || !this.viewport) return;
    const context = this.context;
    const metrics = this.frozenMetrics();
    const { scrollLeft, scrollTop } = this.viewport;
    const visibleRange = this.visibleWindow(false);

    context.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    context.fillStyle = COLORS.white;
    context.fillRect(0, 0, this.hostWidth, this.hostHeight);

    // 表格内容（表头留出的边距）
    context.save();
    context.translate(HEADER_WIDTH, HEADER_HEIGHT);
    for (const quadrant of this.buildQuadrants(metrics, visibleRange)) {
      this.drawQuadrant(context, quadrant);
    }

    if (metrics.frozenWidth > 0) {
      context.fillStyle = COLORS.chromeBorder;
      context.fillRect(Math.round(metrics.frozenWidth), 0, 1, this.viewportHeight);
    }
    if (metrics.frozenHeight > 0) {
      context.fillStyle = COLORS.chromeBorder;
      context.fillRect(0, Math.round(metrics.frozenHeight), this.viewportWidth, 1);
    }
    context.restore();

    this.drawHeaders(scrollLeft, scrollTop);

    // 表头 / 行头 / 角标与内容之间的分隔线：画在网格线晶格上（与内容网格线同位），
    // 贯穿左上角标，颜色比普通网格线深一档
    context.fillStyle = COLORS.chromeBorder;
    context.fillRect(0, HEADER_HEIGHT, this.hostWidth, 1);
    context.fillRect(HEADER_WIDTH, 0, 1, this.hostHeight);
  }

  // 冻结把画布切成最多四块：冻结行/列固定，其余随滚动偏移
  buildQuadrants(metrics, visibleRange) {
    const { scrollLeft, scrollTop } = this.viewport;
    const rows = [];
    const columns = [];

    if (metrics.frozenRows > 0) {
      rows.push({
        start: 0,
        end: metrics.frozenRows - 1,
        offsetY: 0,
        top: 0,
        bottom: metrics.frozenHeight,
      });
    }
    rows.push({
      start: Math.max(visibleRange.firstRow, metrics.frozenRows),
      end: visibleRange.lastRow,
      offsetY: scrollTop,
      top: metrics.frozenHeight,
      bottom: this.viewportHeight,
    });

    if (metrics.frozenColumns > 0) {
      columns.push({
        start: 0,
        end: metrics.frozenColumns - 1,
        offsetX: 0,
        left: 0,
        right: metrics.frozenWidth,
      });
    }
    columns.push({
      start: Math.max(visibleRange.firstColumn, metrics.frozenColumns),
      end: visibleRange.lastColumn,
      offsetX: scrollLeft,
      left: metrics.frozenWidth,
      right: this.viewportWidth,
    });

    const quadrants = [];
    for (const rowBand of rows) {
      for (const columnBand of columns) {
        quadrants.push({
          rows: { start: rowBand.start, end: rowBand.end },
          columns: { start: columnBand.start, end: columnBand.end },
          offsetX: columnBand.offsetX,
          offsetY: rowBand.offsetY,
          clip: {
            left: columnBand.left,
            top: rowBand.top,
            width: columnBand.right - columnBand.left,
            height: rowBand.bottom - rowBand.top,
          },
        });
      }
    }
    return quadrants;
  }

  drawQuadrant(context, quadrant) {
    const { rows, columns, clip } = quadrant;
    if (rows.start > rows.end || columns.start > columns.end) return;
    if (clip.width <= 0 || clip.height <= 0) return;

    context.save();
    context.beginPath();
    context.rect(clip.left, clip.top, clip.width, clip.height);
    context.clip();

    this.drawGridLines(context, rows, columns, quadrant.offsetX, quadrant.offsetY);

    const sheet = this.getSheet();
    for (let row = rows.start; row <= rows.end; row += 1) {
      for (let column = columns.start; column <= columns.end; column += 1) {
        this.drawCell(context, row, column, quadrant.offsetX, quadrant.offsetY, sheet);
      }
    }

    // 合并区锚点在视口外时也要画：只画与本象限裁剪区相交、且锚点不在本象限循环里的部分
    for (const merge of sheet.merges || []) {
      if (merge.r1 >= rows.start && merge.r1 <= rows.end
        && merge.c1 >= columns.start && merge.c1 <= columns.end) {
        continue; // 锚点在本象限的单元格循环里画过了
      }
      const bounds = this.cellBounds(merge.r1, merge.c1, quadrant.offsetX, quadrant.offsetY);
      if (bounds.left + bounds.width <= clip.left || bounds.left >= clip.left + clip.width) continue;
      if (bounds.top + bounds.height <= clip.top || bounds.top >= clip.top + clip.height) continue;
      this.drawCell(context, merge.r1, merge.c1, quadrant.offsetX, quadrant.offsetY, sheet);
    }

    this.drawSelection(context, quadrant);
    context.restore();
  }

  drawGridLines(context, rows, columns, offsetX, offsetY) {
    context.strokeStyle = COLORS.gridLine;
    context.lineWidth = 1;
    context.beginPath();
    const lastColumnBoundary = Math.min(columns.end + 1, this.colX.length - 1);
    for (let column = columns.start; column <= lastColumnBoundary; column += 1) {
      const x = crispLine(this.colX[column] - offsetX);
      if (x < -1 || x > this.viewportWidth + 1) continue;
      context.moveTo(x, 0);
      context.lineTo(x, this.viewportHeight);
    }
    const lastRowBoundary = Math.min(rows.end + 1, this.rowY.length - 1);
    for (let row = rows.start; row <= lastRowBoundary; row += 1) {
      const y = crispLine(this.rowY[row] - offsetY);
      if (y < -1 || y > this.viewportHeight + 1) continue;
      context.moveTo(0, y);
      context.lineTo(this.viewportWidth, y);
    }
    context.stroke();
  }

  cellBounds(row, column, offsetX, offsetY) {
    const merge = this.getMergeAt ? this.getMergeAt(row, column) : null;
    const firstRow = merge ? merge.r1 : row;
    const firstColumn = merge ? merge.c1 : column;
    const lastRow = merge ? merge.r2 : row;
    const lastColumn = merge ? merge.c2 : column;
    return {
      merge,
      left: this.colX[firstColumn] - offsetX,
      top: this.rowY[firstRow] - offsetY,
      width: this.colX[lastColumn + 1] - this.colX[firstColumn],
      height: this.rowY[lastRow + 1] - this.rowY[firstRow],
    };
  }

  drawCell(context, row, column, offsetX, offsetY, sheet) {
    const cellInfo = this.getCellInfo(row, column);
    const bounds = this.cellBounds(row, column, offsetX, offsetY);
    if (bounds.merge && !bounds.merge.anchor) return;

    const style = cellInfo.style;
    const text = cellInfo.text;
    const zoom = this.zoom || 1;
    const font = this.fontString(style);
    const padding = Math.max(4, Math.round(6 * zoom));
    const shouldWrap = Boolean(style?.alignment?.wrapText);
    const textWidth = text ? this.measureText(text, font) : 0;
    let clipWidth = bounds.width;

    // 文本跨空列溢出
    if (!bounds.merge && text && cellInfo.type === 'text' && this.isBlankAt) {
      const neededWidth = textWidth + padding * 2;
      if (neededWidth > bounds.width) {
        let lastColumn = column;
        const columnLimit = Math.min(sheet.colCount - 1, column + MAX_SPILL_COLUMNS);
        while (lastColumn + 1 <= columnLimit && this.isBlankAt(row, lastColumn + 1)) {
          const nextMerge = this.getMergeAt ? this.getMergeAt(row, lastColumn + 1) : null;
          if (nextMerge) break;
          lastColumn += 1;
          clipWidth = this.colX[lastColumn + 1] - this.colX[column];
          if (clipWidth >= neededWidth) break;
        }
        if (clipWidth > this.colX[column + 1] - this.colX[column]) {
          context.fillStyle = COLORS.white;
          context.fillRect(bounds.left, bounds.top, clipWidth, bounds.height);
        }
      }
    }

    if (style?.fill?.color) {
      context.fillStyle = style.fill.color;
      context.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);
    } else if (bounds.merge) {
      // 合并区域先铺白，遮住内部网格线
      context.fillStyle = COLORS.white;
      context.fillRect(bounds.left, bounds.top, bounds.width, bounds.height);
    }

    if (text) {
      // 换行文本必须裁剪到格子内（行高已按内容自适应，超高部分不再溢出到邻行）；
      // 非换行只有真的溢出才建立裁剪：省掉绝大多数单元格的 save/clip/restore
      const needsClip = shouldWrap || textWidth > Math.max(1, clipWidth - padding * 2);
      if (needsClip) {
        context.save();
        context.beginPath();
        context.rect(bounds.left, bounds.top, Math.max(1, clipWidth), bounds.height);
        context.clip();
      }
      this.drawText(context, text, cellInfo, style, font, bounds, clipWidth, padding, textWidth);
      if (needsClip) context.restore();
    }

    if (style?.borders) this.drawBorders(context, style.borders, bounds);
  }

  drawText(context, text, cellInfo, style, font, bounds, clipWidth, padding, textWidth) {
    const fontSize = (style?.font?.size || 13) * (this.zoom || 1);
    const horizontal = style?.alignment?.horizontal
      || (cellInfo.type === 'num' ? 'right' : cellInfo.type === 'bool' ? 'center' : 'left');
    const vertical = style?.alignment?.vertical || 'middle';
    const shouldWrap = Boolean(style?.alignment?.wrapText);

    context.font = font;
    context.fillStyle = style?.font?.color
      || (cellInfo.type === 'error' ? COLORS.danger : COLORS.text);
    context.textBaseline = 'middle';

    const innerWidth = Math.max(8, clipWidth - padding * 2);

    if (shouldWrap) {
      const lines = this.wrapTextLines(text, font, innerWidth);
      const lineHeight = fontSize * 1.45;
      const blockHeight = lines.length * lineHeight;
      let blockTop = bounds.top + (bounds.height - blockHeight) / 2;
      if (vertical === 'top') blockTop = bounds.top + padding;
      else if (vertical === 'bottom') blockTop = bounds.top + bounds.height - blockHeight - padding;
      context.textAlign = horizontal === 'right' ? 'right' : horizontal === 'center' ? 'center' : 'left';
      const textX = horizontal === 'right' ? bounds.left + bounds.width - padding
        : horizontal === 'center' ? bounds.left + bounds.width / 2 : bounds.left + padding;
      lines.forEach((line, lineIndex) => {
        const textY = blockTop + lineHeight * lineIndex + lineHeight / 2;
        context.fillText(line, textX, textY);
        if (style?.font?.underline) {
          this.underline(context, textX, textY, this.measureText(line, font), horizontal, fontSize);
        }
      });
      return;
    }

    context.textAlign = 'left';
    let textX = bounds.left + padding;
    if (horizontal === 'right') textX = bounds.left + bounds.width - padding - textWidth;
    else if (horizontal === 'center') textX = bounds.left + (bounds.width - textWidth) / 2;

    let textY = bounds.top + bounds.height / 2;
    if (vertical === 'top') textY = bounds.top + padding + fontSize * 0.7;
    else if (vertical === 'bottom') textY = bounds.top + bounds.height - padding - fontSize * 0.35;

    context.fillText(text, textX, textY);
    if (style?.font?.underline) this.underline(context, textX, textY, textWidth, 'left', fontSize);
  }

  underline(context, textX, textY, width, align, fontSize) {
    let startX = textX;
    if (align === 'right') startX = textX - width;
    else if (align === 'center') startX = textX - width / 2;
    context.fillRect(startX, textY + fontSize * 0.42, width, Math.max(1, fontSize / 13));
  }

  wrapTextLines(text, font, maxWidth) {
    const lines = [];
    for (const paragraph of String(text).split('\n')) {
      let currentLine = '';
      for (const character of paragraph) {
        const candidate = currentLine + character;
        if (currentLine && this.measureText(candidate, font) > maxWidth) {
          lines.push(currentLine);
          currentLine = character;
        } else {
          currentLine = candidate;
        }
      }
      lines.push(currentLine);
    }
    return lines;
  }

  // 边框以格子边界为锚点：相邻单元格画在同一像素上，不会叠成双倍线宽。
  // 实线用整数坐标 fillRect（无抗锯齿），虚线/点线用 stroke + 半像素对齐。
  drawBorders(context, borders, bounds) {
    const zoom = this.zoom || 1;
    const left = Math.round(bounds.left);
    const top = Math.round(bounds.top);
    const right = Math.round(bounds.left + bounds.width);
    const bottom = Math.round(bounds.top + bounds.height);

    for (const side of ['top', 'right', 'bottom', 'left']) {
      const border = borders[side];
      if (!border) continue;
      const thickness = Math.max(1, Math.round((BORDER_WIDTH[border.style] || 1) * zoom));
      const color = border.color || COLORS.text;

      if (border.style === 'dashed' || border.style === 'dotted') {
        context.save();
        context.strokeStyle = color;
        context.lineWidth = thickness;
        context.setLineDash(border.style === 'dashed' ? [4, 3] : [1, 3]);
        context.beginPath();
        if (side === 'top' || side === 'bottom') {
          const lineY = crispLine(side === 'top' ? top : bottom);
          context.moveTo(left, lineY);
          context.lineTo(right, lineY);
        } else {
          const lineX = crispLine(side === 'left' ? left : right);
          context.moveTo(lineX, top);
          context.lineTo(lineX, bottom);
        }
        context.stroke();
        context.restore();
        continue;
      }

      const offset = Math.floor(thickness / 2);
      context.fillStyle = color;
      if (side === 'top') {
        context.fillRect(left, top - offset, right - left, thickness);
      } else if (side === 'bottom') {
        context.fillRect(left, bottom - offset, right - left, thickness);
      } else if (side === 'left') {
        context.fillRect(left - offset, top, thickness, bottom - top);
      } else {
        context.fillRect(right - offset, top, thickness, bottom - top);
      }
    }
  }

  selectionBounds(selection) {
    if (!selection) return null;
    let firstRow = selection.r1;
    let firstColumn = selection.c1;
    let lastRow = selection.r2;
    let lastColumn = selection.c2;
    const merge = this.getMergeAt ? this.getMergeAt(firstRow, firstColumn) : null;
    if (merge && firstRow === lastRow && firstColumn === lastColumn) {
      firstRow = merge.r1;
      firstColumn = merge.c1;
      lastRow = merge.r2;
      lastColumn = merge.c2;
    }
    return { firstRow, firstColumn, lastRow, lastColumn };
  }

  // 选区边框画在格子内。
  // 用整数坐标 fillRect 而不是 strokeRect，避免 2px 线在半像素上发虚或外溢。
  // 选区按象限拆分绘制：跨冻结边界时也不会画到错误的偏移上
  drawSelection(context, quadrant) {
    const selectionRange = this.selectionBounds(this.getSelection());
    if (!selectionRange) return;
    const { rows, columns, offsetX, offsetY } = quadrant;

    const firstRow = Math.max(selectionRange.firstRow, rows.start);
    const lastRow = Math.min(selectionRange.lastRow, rows.end);
    const firstColumn = Math.max(selectionRange.firstColumn, columns.start);
    const lastColumn = Math.min(selectionRange.lastColumn, columns.end);
    if (firstRow > lastRow || firstColumn > lastColumn) return;

    const left = Math.round(this.colX[firstColumn] - offsetX);
    const top = Math.round(this.rowY[firstRow] - offsetY);
    const right = Math.round(this.colX[lastColumn + 1] - offsetX);
    const bottom = Math.round(this.rowY[lastRow + 1] - offsetY);
    const width = right - left;
    const height = bottom - top;
    if (width <= 0 || height <= 0) return;

    context.fillStyle = SELECTION_FILL;
    context.fillRect(left, top, width, height);

    const borderWidth = 2;
    context.fillStyle = COLORS.accent;
    if (firstRow === selectionRange.firstRow) context.fillRect(left, top, width, borderWidth);
    if (lastRow === selectionRange.lastRow) context.fillRect(left, bottom - borderWidth, width, borderWidth);
    if (firstColumn === selectionRange.firstColumn) context.fillRect(left, top, borderWidth, height);
    if (lastColumn === selectionRange.lastColumn) context.fillRect(right - borderWidth, top, borderWidth, height);

    const activeCell = this.getSelection();
    if (!activeCell) return;
    if (firstRow === lastRow && firstColumn === lastColumn) return;
    const activeRow = Math.min(activeCell.ar, this.getSheet().rowCount - 1);
    const activeColumn = Math.min(activeCell.ac, this.getSheet().colCount - 1);
    if (activeRow < rows.start || activeRow > rows.end) return;
    if (activeColumn < columns.start || activeColumn > columns.end) return;
    const activeBounds = this.cellBounds(activeRow, activeColumn, offsetX, offsetY);
    const activeLeft = Math.round(activeBounds.left);
    const activeTop = Math.round(activeBounds.top);
    const activeWidth = Math.round(activeBounds.width);
    const activeHeight = Math.round(activeBounds.height);
    context.fillStyle = COLORS.accent;
    context.fillRect(activeLeft, activeTop, activeWidth, 1);
    context.fillRect(activeLeft, activeTop + activeHeight - 1, activeWidth, 1);
    context.fillRect(activeLeft, activeTop, 1, activeHeight);
    context.fillRect(activeLeft + activeWidth - 1, activeTop, 1, activeHeight);
  }

  drawHeaders(scrollLeft, scrollTop) {
    const metrics = this.frozenMetrics();
    const selectionRange = this.selectionBounds(this.getSelection());
    const visibleRange = this.visibleWindow(false);
    const sheet = this.getSheet();
    this.drawColumnHeaders(metrics, selectionRange, visibleRange, scrollLeft, sheet);
    this.drawRowHeaders(metrics, selectionRange, visibleRange, scrollTop, sheet);
  }

  drawColumnHeaders(metrics, selectionRange, visibleRange, scrollLeft, sheet) {
    const context = this.context;
    context.save();
    context.translate(HEADER_WIDTH, 0);
    context.beginPath();
    context.rect(0, 0, this.viewportWidth, HEADER_HEIGHT);
    context.clip();
    context.fillStyle = COLORS.chrome;
    context.fillRect(0, 0, this.viewportWidth, HEADER_HEIGHT);
    context.textAlign = 'center';
    context.textBaseline = 'middle';

    const drawColumns = (start, end, offsetX, clipLeft, clipRight) => {
      if (start > end || clipRight <= clipLeft) return;
      context.save();
      context.beginPath();
      context.rect(clipLeft, 0, clipRight - clipLeft, HEADER_HEIGHT);
      context.clip();
      for (let column = start; column <= end; column += 1) {
        if (column >= sheet.colCount) break;
        const columnLeft = Math.round(this.colX[column] - offsetX);
        const columnWidth = Math.round(this.colX[column + 1] - this.colX[column]);
        const isActive = selectionRange
          && column >= selectionRange.firstColumn
          && column <= selectionRange.lastColumn;
        context.fillStyle = isActive ? COLORS.accentSoft : COLORS.chrome;
        context.fillRect(columnLeft, 0, columnWidth, HEADER_HEIGHT);
        context.fillStyle = isActive ? COLORS.accent : COLORS.muted;
        context.font = isActive
          ? '600 11px system-ui, -apple-system, sans-serif'
          : '11px system-ui, -apple-system, sans-serif';
        context.fillText(colToName(column), columnLeft + columnWidth / 2, HEADER_HEIGHT / 2 + 0.5);
      }
      // 分隔线最后统一画：先画会被下一列底色覆盖；
      // 坐标与内容网格线同一个晶格公式，两侧天然对齐
      context.strokeStyle = COLORS.gridLine;
      context.lineWidth = 1;
      context.beginPath();
      for (let column = start; column <= end + 1; column += 1) {
        if (column > sheet.colCount || column >= this.colX.length) continue;
        const x = crispLine(this.colX[column] - offsetX);
        if (x < clipLeft - 1 || x > clipRight + 1) continue;
        context.moveTo(x, 0);
        context.lineTo(x, HEADER_HEIGHT);
      }
      context.stroke();
      context.restore();
    };

    if (metrics.frozenColumns > 0) {
      drawColumns(0, metrics.frozenColumns - 1, 0, 0, metrics.frozenWidth);
    }
    drawColumns(
      Math.max(visibleRange.firstColumn, metrics.frozenColumns),
      visibleRange.lastColumn,
      scrollLeft,
      metrics.frozenWidth,
      this.viewportWidth,
    );

    if (metrics.frozenWidth > 0) {
      context.fillStyle = COLORS.chromeBorder;
      context.fillRect(Math.round(metrics.frozenWidth), 0, 1, HEADER_HEIGHT);
    }
    context.restore();

    // 左上角底色（边框线由 draw() 的统一分隔线画，与网格线同一晶格）
    this.context.fillStyle = COLORS.chrome;
    this.context.fillRect(0, 0, HEADER_WIDTH, HEADER_HEIGHT);
  }

  drawRowHeaders(metrics, selectionRange, visibleRange, scrollTop, sheet) {
    const context = this.context;
    context.save();
    context.translate(0, HEADER_HEIGHT);
    context.beginPath();
    context.rect(0, 0, HEADER_WIDTH, this.viewportHeight);
    context.clip();
    context.fillStyle = COLORS.chrome;
    context.fillRect(0, 0, HEADER_WIDTH, this.viewportHeight);
    context.textAlign = 'center';
    context.textBaseline = 'middle';

    const drawRows = (start, end, offsetY, clipTop, clipBottom) => {
      if (start > end || clipBottom <= clipTop) return;
      context.save();
      context.beginPath();
      context.rect(0, clipTop, HEADER_WIDTH, clipBottom - clipTop);
      context.clip();
      for (let row = start; row <= end; row += 1) {
        if (row >= sheet.rowCount) break;
        const rowTop = Math.round(this.rowY[row] - offsetY);
        const rowHeightValue = Math.round(this.rowY[row + 1] - this.rowY[row]);
        const isActive = selectionRange
          && row >= selectionRange.firstRow
          && row <= selectionRange.lastRow;
        context.fillStyle = isActive ? COLORS.accentSoft : COLORS.chrome;
        context.fillRect(0, rowTop, HEADER_WIDTH, rowHeightValue);
        context.fillStyle = isActive ? COLORS.accent : COLORS.muted;
        context.font = isActive
          ? '600 11px system-ui, -apple-system, sans-serif'
          : '11px system-ui, -apple-system, sans-serif';
        context.fillText(String(row + 1), HEADER_WIDTH / 2, rowTop + rowHeightValue / 2 + 0.5);
      }
      // 分隔线最后统一画，坐标与内容网格线同一晶格
      context.strokeStyle = COLORS.gridLine;
      context.lineWidth = 1;
      context.beginPath();
      for (let row = start; row <= end + 1; row += 1) {
        if (row > sheet.rowCount || row >= this.rowY.length) continue;
        const y = crispLine(this.rowY[row] - offsetY);
        if (y < clipTop - 1 || y > clipBottom + 1) continue;
        context.moveTo(0, y);
        context.lineTo(HEADER_WIDTH, y);
      }
      context.stroke();
      context.restore();
    };

    if (metrics.frozenRows > 0) {
      drawRows(0, metrics.frozenRows - 1, 0, 0, metrics.frozenHeight);
    }
    drawRows(
      Math.max(visibleRange.firstRow, metrics.frozenRows),
      visibleRange.lastRow,
      scrollTop,
      metrics.frozenHeight,
      this.viewportHeight,
    );

    if (metrics.frozenHeight > 0) {
      context.fillStyle = COLORS.chromeBorder;
      context.fillRect(0, Math.round(metrics.frozenHeight), HEADER_WIDTH, 1);
    }
    context.restore();
  }

  positionHandle() {
    if (!this.handle || !this.colX) return;
    const metrics = this.frozenMetrics();
    const selectionRange = this.selectionBounds(this.getSelection());
    if (!selectionRange) {
      this.handle.style.display = 'none';
      return;
    }
    // 冻结区固定不动，滚动区跟着滚动偏移；分界线之外的部分要被剪掉
    const inFrozenColumn = selectionRange.lastColumn < metrics.frozenColumns;
    const inFrozenRow = selectionRange.lastRow < metrics.frozenRows;
    const handleLeft = HEADER_WIDTH + this.colX[selectionRange.lastColumn + 1]
      - (inFrozenColumn ? 0 : this.viewport.scrollLeft);
    const handleTop = HEADER_HEIGHT + this.rowY[selectionRange.lastRow + 1]
      - (inFrozenRow ? 0 : this.viewport.scrollTop);
    const minLeft = HEADER_WIDTH + (inFrozenColumn ? 0 : metrics.frozenWidth);
    const minTop = HEADER_HEIGHT + (inFrozenRow ? 0 : metrics.frozenHeight);
    const maxLeft = this.host.clientWidth - 2;
    const maxTop = this.host.clientHeight - 2;
    // 手柄滚进冻结区或被表头遮住时不显示，否则会浮在冻结单元格上面
    if (handleLeft < minLeft + 2 || handleTop < minTop + 2 || handleLeft > maxLeft || handleTop > maxTop) {
      this.handle.style.display = 'none';
      return;
    }
    this.handle.style.display = 'block';
    this.handle.style.left = `${handleLeft - 6}px`;
    this.handle.style.top = `${handleTop - 6}px`;
  }

  // ---------- 与 DOM 版保持一致的对外接口 ----------

  cellRect(row, column) {
    const zoom = this.zoom || 1;
    const metrics = this.frozenMetrics();
    const merge = this.getMergeAt ? this.getMergeAt(row, column) : null;
    const firstRow = merge ? merge.r1 : row;
    const firstColumn = merge ? merge.c1 : column;
    const lastRow = merge ? merge.r2 : row;
    const lastColumn = merge ? merge.c2 : column;
    const offsetX = firstColumn >= metrics.frozenColumns ? this.viewport.scrollLeft : 0;
    const offsetY = firstRow >= metrics.frozenRows ? this.viewport.scrollTop : 0;
    return {
      left: HEADER_WIDTH + this.colX[firstColumn] - offsetX,
      top: HEADER_HEIGHT + this.rowY[firstRow] - offsetY,
      width: this.colX[lastColumn + 1] - this.colX[firstColumn],
      height: this.rowY[lastRow + 1] - this.rowY[firstRow],
      zoom,
    };
  }

  // 让单元格完整进入视口：只补足缺少的一侧，避免整屏跳动
  scrollToCell(row, column) {
    const metrics = this.frozenMetrics();
    const viewportWidth = this.viewport.clientWidth;
    const viewportHeight = this.viewport.clientHeight;
    const { scrollLeft, scrollTop } = this.viewport;

    if (column >= metrics.frozenColumns) {
      const cellLeft = this.colX[column] - scrollLeft;
      const cellRight = this.colX[column + 1] - scrollLeft;
      if (cellLeft < metrics.frozenWidth) {
        this.viewport.scrollLeft = this.colX[column] - metrics.frozenWidth;
      } else if (cellRight > viewportWidth) {
        this.viewport.scrollLeft = this.colX[column + 1] - viewportWidth;
      }
    }
    if (row >= metrics.frozenRows) {
      const cellTop = this.rowY[row] - scrollTop;
      const cellBottom = this.rowY[row + 1] - scrollTop;
      if (cellTop < metrics.frozenHeight) {
        this.viewport.scrollTop = this.rowY[row] - metrics.frozenHeight;
      } else if (cellBottom > viewportHeight) {
        this.viewport.scrollTop = this.rowY[row + 1] - viewportHeight;
      }
    }
  }

  getViewportMetrics() {
    return {
      width: this.viewport.clientWidth,
      height: this.viewport.clientHeight,
      scrollLeft: this.viewport.scrollLeft,
      scrollTop: this.viewport.scrollTop,
    };
  }
}

export const GRID_METRICS = { HEADER_WIDTH, HEADER_HEIGHT };

import { h, Fragment, useState, useEffect, useLayoutEffect, useRef } from './preact.js';
import { FONT_SIZES } from '../core/style.js';
import { MenuBar, InfoDialog } from './menu.jsx';
import { Dropdown, ColorTool, PopupMenu } from './controls.jsx';
import {
  AlignLeftIcon,
  AlignCenterIcon,
  AlignRightIcon,
  VerticalAlignTopIcon,
  VerticalAlignMiddleIcon,
  VerticalAlignBottomIcon,
  WrapIcon,
  MergeIcon,
  SplitIcon,
  BordersIcon,
  FreezeIcon,
  ClearFormatIcon,
  ChevronDownIcon,
  NewFileIcon,
  OpenIcon,
  DownloadIcon,
  UndoIcon,
  RedoIcon,
} from './icons.jsx';

const NUMBER_FORMATS = [
  ['General', '常规'],
  ['0', '整数'],
  ['0.00', '两位小数'],
  ['#,##0', '千分位'],
  ['0%', '百分比'],
  ['¥#,##0.00', '人民币'],
  ['yyyy-mm-dd', '日期'],
];

const FONT_SIZE_OPTIONS = FONT_SIZES.map((size) => ({ value: String(size), label: `${size}` }));

const BORDER_OPTIONS = [
  { value: 'all-thin', label: '所有边框' },
  { value: 'all-medium', label: '粗边框' },
  { value: 'none', label: '无边框' },
];

// Office 常用色板：一行灰阶 + 两行主题/标准色
const COLOR_PALETTE = [
  '#000000', '#404040', '#595959', '#7f7f7f', '#a6a6a6', '#d9d9d9', '#ffffff',
  '#c00000', '#ff0000', '#ffc000', '#ffff00', '#92d050', '#00b050', '#00b0f0',
  '#0070c0', '#002060', '#7030a0', '#e7e6e6', '#44546a', '#4472c4', '#ed7d31',
];

const TOOLBAR_KEY = 'canvas-sheet.toolbar.expanded.v1';
const LEGACY_TOOLBAR_KEY = 'sheet-canvas.toolbar.expanded.v1';

// 功能区组的顺序（从左到右），折叠时从最右边的组开始挪进折叠区
const GROUP_IDS = ['font', 'align', 'valign', 'number', 'cell'];

function loadToolbarExpanded() {
  try {
    const value = localStorage.getItem(TOOLBAR_KEY) ?? localStorage.getItem(LEGACY_TOOLBAR_KEY);
    return value === '1';
  } catch {
    return false;
  }
}

function formatState(app) {
  const style = app.selectionFormat();
  const sheet = app.sheet();
  return {
    style,
    bold: Boolean(style.font?.bold),
    italic: Boolean(style.font?.italic),
    underline: Boolean(style.font?.underline),
    fontColor: style.font?.color || '#202124',
    fontSize: style.font?.size || 13,
    fillColor: style.fill?.color || '#ffffff',
    align: style.alignment?.horizontal || 'general',
    valign: style.alignment?.vertical || 'middle',
    wrap: Boolean(style.alignment?.wrapText),
    numberFormat: app.selectionNumberFormat(),
    merged: app.selectionMergeInfo(),
    bordered: Boolean(style.borders && Object.keys(style.borders).length),
    frozen: Boolean(sheet.freezeRows || sheet.freezeCols),
  };
}

function ToolButton({ active, title, onClick, disabled, className = '', children }) {
  return (
    <button
      type="button"
      class={`tool-btn${active ? ' is-active' : ''}${className ? ` ${className}` : ''}`}
      title={title}
      aria-label={title}
      aria-pressed={active ? 'true' : undefined}
      disabled={disabled}
      onClick={onClick}
    >{children}</button>
  );
}

export function Shell({ app }) {
  return (
    <div class="app-shell">
      <TitleBar app={app} />
      <MenuBar app={app} />
      <FormatBar app={app} />
      <FormulaBar app={app} />
      <main class="grid-host" id="grid-host"></main>
      <SheetBar app={app} />
      <StatusBar app={app} />
      <Toast app={app} />
      <InfoDialog app={app} />
      <FindDialog app={app} />
    </div>
  );
}

function TitleBar({ app }) {
  return (
    <header class="titlebar">
      <div class="brand">
        <span class="brand-mark">▦</span>
        <span class="brand-name">Canvas Sheet</span>
      </div>
      <div class="doc-name" id="doc-name">{app.workbook.name || '未命名工作簿'}</div>
      <div class="toolbar">
        <button type="button" class="tb-btn" onClick={() => app.newWorkbook()}>
          <NewFileIcon /><span>新建</span>
        </button>
        <button type="button" class="tb-btn" onClick={() => app.openFile()}>
          <OpenIcon /><span>打开</span>
        </button>
        <button type="button" class="tb-btn tb-primary" onClick={() => app.exportXLSX()}>
          <DownloadIcon /><span>导出 xlsx</span>
        </button>
        <span class="tb-sep"></span>
        <button
          type="button"
          class="tb-btn tb-icon"
          title="撤销 (Ctrl+Z)"
          aria-label="撤销"
          disabled={!app.history.length}
          onClick={() => app.undo()}
        ><UndoIcon /></button>
        <button
          type="button"
          class="tb-btn tb-icon"
          title="重做 (Ctrl+Y)"
          aria-label="重做"
          disabled={!app.redoStack.length}
          onClick={() => app.redo()}
        ><RedoIcon /></button>
        <ActionsMenu app={app} />
      </div>
    </header>
  );
}

// 触摸友好的操作菜单：不依赖右键 / 长按，所有单元格与行列操作都从这里进入
function ActionsMenu({ app }) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef(null);
  const fmt = formatState(app);

  const items = [
    { label: '剪切', action: () => app.copySelection(true) },
    { label: '复制', action: () => app.copySelection(false) },
    { label: '粘贴', action: () => app.paste() },
    { label: '清除内容', action: () => app.clearSelection() },
    { sep: true },
    { label: '插入行（上方）', action: () => app.insertRowsAbove() },
    { label: '插入列（左侧）', action: () => app.insertColumnsLeft() },
    { label: '删除行', action: () => app.deleteSelectedRows() },
    { label: '删除列', action: () => app.deleteSelectedColumns() },
    { sep: true },
    { label: '行高…', action: () => app.setSelectionRowHeight() },
    { label: '列宽…', action: () => app.setSelectionColumnWidth() },
    { sep: true },
    { label: fmt.merged ? '拆分单元格' : '合并单元格', action: () => app.toggleMerge() },
    { label: fmt.frozen ? '取消冻结窗格' : '冻结窗格', action: () => app.toggleFreeze() },
    { sep: true },
    { label: '查找 / 替换…', action: () => app.openFind() },
    { label: '全选', action: () => app.selectAll() },
  ];

  return (
    <Fragment>
      <button
        type="button"
        class="tb-btn tb-icon"
        ref={buttonRef}
        title="更多操作（行列、合并、查找等）"
        aria-label="更多操作"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      ><span class="tb-more-glyph" aria-hidden="true">⋯</span></button>
      <PopupMenu
        open={open}
        anchorRef={buttonRef}
        onClose={() => setOpen(false)}
        role="menu"
        label="更多操作"
        align="end"
        minWidth={188}
        className="action-menu"
      >
        {items.map((item, index) => (item.sep ? (
          <div class="menu-sep" key={`sep-${index}`} role="separator" />
        ) : (
          <button
            type="button"
            class="menu-item"
            role="menuitem"
            key={item.label}
            onClick={() => {
              setOpen(false);
              item.action();
            }}
          >{item.label}</button>
        )))}
      </PopupMenu>
    </Fragment>
  );
}

function FormatBar({ app }) {
  const fmt = formatState(app);
  const [expanded, setExpanded] = useState(loadToolbarExpanded);
  const [foldCount, setFoldCount] = useState(0);
  const barRef = useRef(null);
  const moreRef = useRef(null);
  const groupEls = useRef(new Map());
  const widthCache = useRef(new Map());

  const registerGroup = (id) => (el) => {
    if (el) groupEls.current.set(id, el);
    else groupEls.current.delete(id);
  };

  // 按实测内容宽度决定折叠：一行放得下就全部放一行，
  // 超宽才把放不下的组从最右开始挪进折叠区（不做固定断点换行）
  const measureAndFold = () => {
    const bar = barRef.current;
    if (!bar) return;
    for (const [id, el] of groupEls.current) {
      if (el.offsetWidth) widthCache.current.set(id, el.offsetWidth);
    }
    const moreWidth = moreRef.current ? moreRef.current.offsetWidth + 8 : 34;
    const available = bar.clientWidth - moreWidth - 12;
    let used = 0;
    let keep = 1;
    for (let i = 0; i < GROUP_IDS.length; i += 1) {
      const width = (widthCache.current.get(GROUP_IDS[i]) || 170) + 10;
      if (i > 0 && used + width > available) break;
      used += width;
      keep = i + 1;
    }
    const fold = GROUP_IDS.length - keep;
    setFoldCount((prev) => (prev === fold ? prev : fold));
  };

  useLayoutEffect(measureAndFold);

  useEffect(() => {
    const el = barRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => {
      // ResizeObserver 回调里同步改布局会触发 loop 警告，推迟到下一帧
      requestAnimationFrame(measureAndFold);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const toggleExpanded = () => {
    const next = !expanded;
    setExpanded(next);
    try {
      localStorage.setItem(TOOLBAR_KEY, next ? '1' : '0');
    } catch {
      // 隐私模式下忽略
    }
  };

  const numberValue = NUMBER_FORMATS.some(([value]) => value === fmt.numberFormat)
    ? fmt.numberFormat
    : '__custom';
  const numberOptions = NUMBER_FORMATS.map(([value, label]) => ({ value, label }));
  if (numberValue === '__custom') {
    numberOptions.push({ value: '__custom', label: fmt.numberFormat });
  }

  const groups = [
    {
      id: 'font',
      node: (
        <div class="ribbon-group" role="group" aria-label="字体" ref={registerGroup('font')}>
          <Dropdown
            className="dd-size"
            value={String(fmt.fontSize)}
            options={FONT_SIZE_OPTIONS}
            onChange={(value) => app.setFontSize(Number(value))}
            title="字号"
            matchWidth
            minWidth={64}
          />
          <ToolButton title="加粗 (Ctrl+B)" active={fmt.bold} onClick={() => app.toggleFont('bold')}>
            <span class="glyph-bold" aria-hidden="true">B</span>
          </ToolButton>
          <ToolButton title="斜体 (Ctrl+I)" active={fmt.italic} onClick={() => app.toggleFont('italic')}>
            <span class="glyph-italic" aria-hidden="true">I</span>
          </ToolButton>
          <ToolButton title="下划线 (Ctrl+U)" active={fmt.underline} onClick={() => app.toggleFont('underline')}>
            <span class="glyph-underline" aria-hidden="true">U</span>
          </ToolButton>
          <ColorTool
            kind="font"
            title="字体颜色"
            value={fmt.fontColor}
            palette={COLOR_PALETTE}
            onChange={(color) => app.setFontColor(color)}
          />
          <ColorTool
            kind="fill"
            title="填充颜色"
            value={fmt.fillColor}
            palette={COLOR_PALETTE}
            onChange={(color) => app.setFillColor(color)}
          />
        </div>
      ),
    },
    {
      id: 'align',
      node: (
        <div class="ribbon-group" role="group" aria-label="对齐" ref={registerGroup('align')}>
          <ToolButton title="左对齐" active={fmt.align === 'left'} onClick={() => app.setAlignment('left')}>
            <AlignLeftIcon />
          </ToolButton>
          <ToolButton title="居中" active={fmt.align === 'center'} onClick={() => app.setAlignment('center')}>
            <AlignCenterIcon />
          </ToolButton>
          <ToolButton title="右对齐" active={fmt.align === 'right'} onClick={() => app.setAlignment('right')}>
            <AlignRightIcon />
          </ToolButton>
          <ToolButton title="自动换行" active={fmt.wrap} onClick={() => app.toggleWrap()}>
            <WrapIcon />
          </ToolButton>
        </div>
      ),
    },
    {
      id: 'valign',
      node: (
        <div class="ribbon-group" role="group" aria-label="垂直对齐" ref={registerGroup('valign')}>
          <ToolButton
            title="顶端对齐"
            active={fmt.valign === 'top'}
            onClick={() => app.setVerticalAlignment('top')}
          ><VerticalAlignTopIcon /></ToolButton>
          <ToolButton
            title="垂直居中"
            active={fmt.valign !== 'top' && fmt.valign !== 'bottom'}
            onClick={() => app.setVerticalAlignment('middle')}
          ><VerticalAlignMiddleIcon /></ToolButton>
          <ToolButton
            title="底端对齐"
            active={fmt.valign === 'bottom'}
            onClick={() => app.setVerticalAlignment('bottom')}
          ><VerticalAlignBottomIcon /></ToolButton>
        </div>
      ),
    },
    {
      id: 'number',
      node: (
        <div class="ribbon-group" role="group" aria-label="数字" ref={registerGroup('number')}>
          <Dropdown
            className="dd-number"
            value={numberValue}
            options={numberOptions}
            onChange={(value) => app.setNumberFormat(value)}
            title="数字格式"
            minWidth={150}
          />
        </div>
      ),
    },
    {
      id: 'cell',
      node: (
        <div class="ribbon-group" role="group" aria-label="单元格" ref={registerGroup('cell')}>
          <Dropdown
            className="dd-borders"
            value=""
            label="边框"
            options={BORDER_OPTIONS}
            onChange={(value) => app.setBorders(value)}
            title="边框"
            minWidth={150}
            align="start"
          />
          <ToolButton
            title={fmt.merged ? '取消合并' : '合并单元格'}
            active={Boolean(fmt.merged)}
            onClick={() => app.toggleMerge()}
          >
            {fmt.merged ? <SplitIcon /> : <MergeIcon />}
            <span class="tool-text">{fmt.merged ? '拆分' : '合并'}</span>
          </ToolButton>
          <ToolButton
            title={fmt.frozen ? '取消冻结窗格' : '冻结窗格'}
            active={fmt.frozen}
            onClick={() => app.toggleFreeze()}
          >
            <FreezeIcon />
            <span class="tool-text">冻结</span>
          </ToolButton>
          <ToolButton title="清除格式" onClick={() => app.clearFormatting()}>
            <ClearFormatIcon />
            <span class="tool-text">清除格式</span>
          </ToolButton>
        </div>
      ),
    },
  ];

  const mainGroups = foldCount > 0 ? groups.slice(0, groups.length - foldCount) : groups;
  const foldedGroups = foldCount > 0 ? groups.slice(groups.length - foldCount) : [];
  const hiddenActive = foldCount > 0 && !expanded
    && (fmt.bordered || Boolean(fmt.merged) || fmt.frozen);

  return (
    <div class="ribbon" ref={barRef} role="toolbar" aria-label="格式工具栏">
      <div class="ribbon-main">
        {mainGroups.map((group, index) => (
          <Fragment key={group.id}>
            {index > 0 && <span class="ribbon-sep" aria-hidden="true" />}
            {group.node}
          </Fragment>
        ))}
      </div>

      {foldCount > 0 && expanded ? (
        <div class="ribbon-extra">
          {foldedGroups.map((group) => (
            <Fragment key={group.id}>{group.node}</Fragment>
          ))}
        </div>
      ) : null}

      {foldCount > 0 ? (
        <button
          type="button"
          class={`ribbon-more${expanded ? ' is-open' : ''}${hiddenActive ? ' has-active' : ''}`}
          title={expanded ? '收起更多格式工具' : '展开更多格式工具'}
          aria-label={expanded ? '收起更多格式工具' : '展开更多格式工具'}
          aria-expanded={expanded}
          onClick={toggleExpanded}
        >
          <ChevronDownIcon />
        </button>
      ) : null}
    </div>
  );
}

function FormulaBar({ app }) {
  const label = app.selectionLabel();
  const [nameValue, setNameValue] = useState(label);
  const focused = useRef(false);

  // 选区变化时同步名称框；正在输入时不覆盖
  useEffect(() => {
    if (!focused.current) setNameValue(label);
  }, [label]);

  return (
    <div class="formula-bar">
      <div class="name-box-slot">
        <input
          id="name-box"
          class="name-box"
          value={nameValue}
          title="名称框：输入单元格地址（如 B12 或 B12:D20）后回车跳转"
          aria-label="名称框，输入单元格地址后回车跳转"
          spellCheck={false}
          autoComplete="off"
          onFocus={() => { focused.current = true; }}
          onInput={(event) => setNameValue(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.isComposing) return;
            if (event.key === 'Enter') {
              event.preventDefault();
              focused.current = false;
              app.gotoAddress(event.currentTarget.value);
              event.currentTarget.blur();
            } else if (event.key === 'Escape') {
              event.preventDefault();
              focused.current = false;
              setNameValue(app.selectionLabel());
              event.currentTarget.blur();
            }
          }}
          onBlur={(event) => {
            if (!focused.current) return;
            focused.current = false;
            const value = event.currentTarget.value;
            if (value !== app.selectionLabel()) app.gotoAddress(value);
            else setNameValue(app.selectionLabel());
          }}
        />
      </div>
      <span class="fx-label">fx</span>
      <input
        id="formula-input"
        class="formula-input"
        spellCheck={false}
        autoComplete="off"
        placeholder="输入内容或以 = 开头的公式"
      />
    </div>
  );
}

function SheetBar({ app }) {
  const [renaming, setRenaming] = useState(null);
  const inputRef = useRef(null);
  const renameDone = useRef(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef(null);

  useEffect(() => {
    if (renaming && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [renaming?.id]);

  const startRename = (sheet) => {
    renameDone.current = false;
    setRenaming({ id: sheet.id, value: sheet.name });
    setMenuOpen(false);
  };

  const commitRename = (sheet) => {
    if (renameDone.current || !renaming) return;
    renameDone.current = true;
    const value = renaming.value;
    setRenaming(null);
    app.renameSheetTo(sheet, value);
  };

  const cancelRename = () => {
    renameDone.current = true;
    setRenaming(null);
  };

  const activeSheetData = app.workbook.sheets.find((item) => item.id === app.workbook.activeId);

  return (
    <Fragment>
      <div class="sheet-bar">
        <div class="sheet-tabs" id="sheet-tabs">
          {app.workbook.sheets.map((sheet) => {
            if (renaming?.id === sheet.id) {
              return (
                <input
                  key={sheet.id}
                  ref={inputRef}
                  class="sheet-rename"
                  value={renaming.value}
                  onInput={(event) => setRenaming({ id: sheet.id, value: event.currentTarget.value })}
                  onBlur={() => commitRename(sheet)}
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => {
                    if (event.isComposing) return;
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitRename(sheet);
                    } else if (event.key === 'Escape') {
                      event.preventDefault();
                      cancelRename();
                    }
                  }}
                />
              );
            }
            return (
              <div
                key={sheet.id}
                class={`sheet-tab${sheet.id === app.workbook.activeId ? ' is-active' : ''}`}
                onClick={() => app.activateSheet(sheet.id)}
                onDblClick={() => startRename(sheet)}
              >{sheet.name}</div>
            );
          })}
        </div>
        <button type="button" class="sheet-add" title="新建工作表" onClick={() => app.addSheet()}>+</button>
        {/* 工作表操作菜单：触摸友好，不依赖右键 / 长按 */}
        <button
          type="button"
          class="sheet-menu-btn"
          ref={menuButtonRef}
          title="工作表操作（重命名、删除）"
          aria-label="工作表操作"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen(!menuOpen)}
        >⋯</button>
        <PopupMenu
          open={menuOpen}
          anchorRef={menuButtonRef}
          onClose={() => setMenuOpen(false)}
          role="menu"
          label="工作表操作"
          align="end"
          minWidth={150}
          className="action-menu"
        >
          <button
            type="button"
            class="menu-item"
            role="menuitem"
            disabled={!activeSheetData}
            onClick={() => {
              setMenuOpen(false);
              if (activeSheetData) startRename(activeSheetData);
            }}
          >重命名工作表</button>
          <button
            type="button"
            class="menu-item is-danger"
            role="menuitem"
            disabled={!activeSheetData || app.workbook.sheets.length <= 1}
            onClick={() => {
              setMenuOpen(false);
              if (activeSheetData) app.deleteSheet(activeSheetData);
            }}
          >删除工作表</button>
        </PopupMenu>
      </div>
    </Fragment>
  );
}

// 查找 / 替换（Ctrl+F / Ctrl+H）
function FindDialog({ app }) {
  const state = app.find;
  const [query, setQuery] = useState(state?.query || '');
  const [replacement, setReplacement] = useState(state?.replacement || '');
  const [matchCase, setMatchCase] = useState(Boolean(state?.matchCase));
  const inputRef = useRef(null);

  useEffect(() => {
    if (state?.open && inputRef.current) inputRef.current.focus();
  }, [state?.open]);

  if (!state?.open) return null;

  const sync = () => {
    state.query = query;
    state.replacement = replacement;
    state.matchCase = matchCase;
  };

  return (
    <div
      class="dialog-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) app.closeFind();
      }}
    >
      <div class="dialog find-dialog" role="dialog" aria-modal="true" aria-label="查找和替换">
        <h3>查找和替换</h3>
        <div class="find-row">
          <label for="find-input">查找</label>
          <input
            id="find-input"
            ref={inputRef}
            type="text"
            value={query}
            spellCheck={false}
            onInput={(event) => {
              setQuery(event.currentTarget.value);
              state.query = event.currentTarget.value;
            }}
            onKeyDown={(event) => {
              if (event.isComposing) return;
              if (event.key === 'Enter') {
                event.preventDefault();
                sync();
                app.findNext();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                app.closeFind();
              }
            }}
          />
        </div>
        <div class="find-row">
          <label for="replace-input">替换为</label>
          <input
            id="replace-input"
            type="text"
            value={replacement}
            spellCheck={false}
            onInput={(event) => {
              setReplacement(event.currentTarget.value);
              state.replacement = event.currentTarget.value;
            }}
            onKeyDown={(event) => {
              if (event.isComposing) return;
              if (event.key === 'Escape') {
                event.preventDefault();
                app.closeFind();
              }
            }}
          />
        </div>
        <label class="find-check">
          <input
            type="checkbox"
            checked={matchCase}
            onChange={(event) => {
              setMatchCase(event.currentTarget.checked);
              state.matchCase = event.currentTarget.checked;
            }}
          />
          区分大小写
        </label>
        <p class="find-message">{state.message || ''}</p>
        <div class="find-actions">
          <button
            type="button"
            class="is-primary"
            onClick={() => {
              sync();
              app.findNext();
            }}
          >查找下一个</button>
          <button
            type="button"
            onClick={() => {
              sync();
              app.findReplace();
            }}
          >替换</button>
          <button
            type="button"
            onClick={() => {
              sync();
              app.findReplaceAll();
            }}
          >全部替换</button>
          <button type="button" onClick={() => app.closeFind()}>关闭</button>
        </div>
      </div>
    </div>
  );
}

function StatusBar({ app }) {
  return (
    <footer class="status-bar">
      <span id="status-left">{app.statusLeft}</span>
      <div class="status-tail">
        <span id="status-right">{app.statusRight}</span>
        <span class="status-zoom" role="group" aria-label="缩放">
          <button type="button" class="status-zoom-btn" title="缩小 (Ctrl+-)" onClick={() => app.zoomOut()}>−</button>
          <button
            type="button"
            class="status-zoom-value"
            title="重置为 100%"
            onClick={() => app.resetZoom()}
          >{Math.round((app.zoom || 1) * 100)}%</button>
          <button type="button" class="status-zoom-btn" title="放大 (Ctrl+=)" onClick={() => app.zoomIn()}>+</button>
        </span>
      </div>
    </footer>
  );
}

function Toast({ app }) {
  return (
    <div id="toast" class="toast" hidden={!app.toastVisible}>{app.toastMessage}</div>
  );
}

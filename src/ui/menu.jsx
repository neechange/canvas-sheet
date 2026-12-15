// 顶部菜单栏 + 通用信息对话框
import { h, useState, useEffect, useRef } from './preact.js';

const IS_MAC = typeof navigator !== 'undefined'
  && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
const MOD = IS_MAC ? '⌘' : 'Ctrl+';

function buildMenus(app) {
  const style = app.selectionFormat();
  const horizontal = style.alignment?.horizontal;
  const vertical = style.alignment?.vertical;
  const merge = app.selectionMergeInfo();
  const frozen = Boolean(app.sheet().freezeRows || app.sheet().freezeCols);

  return [
    {
      label: '文件',
      items: [
        { label: '新建工作簿', action: () => app.newWorkbook() },
        { label: '打开…', shortcut: `${MOD}O`, action: () => app.openFile() },
        { sep: true },
        { label: '保存为 xlsx…', shortcut: `${MOD}S`, action: () => app.exportXLSX() },
      ],
    },
    {
      label: '编辑',
      items: [
        { label: '撤销', shortcut: `${MOD}Z`, disabled: !app.history.length, action: () => app.undo() },
        { label: '重做', shortcut: `${MOD}Y`, disabled: !app.redoStack.length, action: () => app.redo() },
        { sep: true },
        { label: '剪切', shortcut: `${MOD}X`, action: () => app.copySelection(true) },
        { label: '复制', shortcut: `${MOD}C`, action: () => app.copySelection(false) },
        { label: '粘贴', shortcut: `${MOD}V`, action: () => app.paste() },
        { label: '清除内容', shortcut: 'Delete', action: () => app.clearSelection() },
        { sep: true },
        { label: '全选', shortcut: `${MOD}A`, action: () => app.selectAll() },
      ],
    },
    {
      label: '格式',
      items: [
        { label: '加粗', shortcut: `${MOD}B`, checked: Boolean(style.font?.bold), action: () => app.toggleFont('bold') },
        { label: '斜体', shortcut: `${MOD}I`, checked: Boolean(style.font?.italic), action: () => app.toggleFont('italic') },
        { label: '下划线', shortcut: `${MOD}U`, checked: Boolean(style.font?.underline), action: () => app.toggleFont('underline') },
        { sep: true },
        { label: '左对齐', checked: horizontal === 'left', action: () => app.setAlignment('left') },
        { label: '居中', checked: horizontal === 'center', action: () => app.setAlignment('center') },
        { label: '右对齐', checked: horizontal === 'right', action: () => app.setAlignment('right') },
        { label: '自动换行', checked: Boolean(style.alignment?.wrapText), action: () => app.toggleWrap() },
        { sep: true },
        { label: '顶端对齐', checked: vertical === 'top', action: () => app.setVerticalAlignment('top') },
        { label: '垂直居中', checked: vertical !== 'top' && vertical !== 'bottom', action: () => app.setVerticalAlignment('middle') },
        { label: '底端对齐', checked: vertical === 'bottom', action: () => app.setVerticalAlignment('bottom') },
        { sep: true },
        { label: merge ? '拆分单元格' : '合并单元格', checked: Boolean(merge), action: () => app.toggleMerge() },
        { label: '清除格式', action: () => app.clearFormatting() },
      ],
    },
    {
      label: '插入',
      items: [
        { label: '新建工作表', action: () => app.addSheet() },
        { label: '重命名工作表…', action: () => app.renameActiveSheetPrompt() },
        {
          label: '删除当前工作表',
          disabled: app.workbook.sheets.length <= 1,
          action: () => app.deleteActiveSheet(),
        },
      ],
    },
    {
      label: '视图',
      items: [
        { label: '放大', shortcut: `${MOD}=`, action: () => app.zoomIn() },
        { label: '缩小', shortcut: `${MOD}-`, action: () => app.zoomOut() },
        { label: `重置缩放（100%）`, shortcut: `${MOD}0`, disabled: app.zoom === 1, action: () => app.resetZoom() },
        { sep: true },
        { label: frozen ? '取消冻结窗格' : '冻结窗格', checked: frozen, action: () => app.toggleFreeze() },
      ],
    },
    {
      label: '帮助',
      items: [
        { label: '快捷键说明', action: () => app.showShortcuts() },
        { label: '关于 Web Excel', action: () => app.showAbout() },
      ],
    },
  ];
}

export function MenuBar({ app }) {
  const [open, setOpen] = useState(null);
  const rootRef = useRef(null);

  useEffect(() => {
    if (open === null) return undefined;
    const onPointerDown = (event) => {
      if (!rootRef.current || !rootRef.current.contains(event.target)) setOpen(null);
    };
    const onKeyDown = (event) => {
      if (event.key === 'Escape') setOpen(null);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const menus = buildMenus(app);

  return (
    <nav class="menu-bar" ref={rootRef} role="menubar" aria-label="主菜单">
      {menus.map((menu, index) => (
        <div class="menu" key={menu.label}>
          <button
            type="button"
            class={`menu-title${open === index ? ' is-open' : ''}`}
            role="menuitem"
            aria-haspopup="true"
            aria-expanded={open === index}
            onClick={() => setOpen(open === index ? null : index)}
            onMouseEnter={() => { if (open !== null && open !== index) setOpen(index); }}
          >{menu.label}</button>
          {open === index && (
            <div class="menu-popup" role="menu">
              {menu.items.map((item, itemIndex) => (item.sep ? (
                <div class="menu-sep" key={`sep-${itemIndex}`} role="separator"></div>
              ) : (
                <button
                  type="button"
                  class="menu-item"
                  role="menuitem"
                  key={item.label}
                  disabled={item.disabled}
                  onClick={() => {
                    setOpen(null);
                    item.action();
                  }}
                >
                  <span class="menu-check">{item.checked ? '✓' : ''}</span>
                  <span class="menu-label">{item.label}</span>
                  <span class="menu-shortcut">{item.shortcut || ''}</span>
                </button>
              )))}
            </div>
          )}
        </div>
      ))}
    </nav>
  );
}

export function InfoDialog({ app }) {
  if (!app.dialog) return null;
  return (
    <div class="dialog-backdrop" onMouseDown={() => app.closeDialog()}>
      <div class="dialog" role="dialog" aria-modal="true" onMouseDown={(event) => event.stopPropagation()}>
        <h3>{app.dialog.title}</h3>
        <div class="dialog-body">
          {app.dialog.lines.map((line) => <p key={line}>{line}</p>)}
        </div>
        <button type="button" class="dialog-close" onClick={() => app.closeDialog()}>关闭</button>
      </div>
    </div>
  );
}

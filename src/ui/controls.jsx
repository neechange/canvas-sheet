// 基于 div 的轻量浮层控件：下拉选择（替代原生 select）与锚点菜单。
// 交互参考 Material 3 的 Select/Menu：锚点定位、视口翻转、键盘导航、点击外部关闭。
import { h, createPortal, useState, useEffect, useLayoutEffect, useRef } from './preact.js';
import { ChevronDownIcon, CheckIcon, FillIcon } from './icons.jsx';

const MARGIN = 8; // 浮层与视口边缘的最小距离

function focusables(node) {
  if (!node) return [];
  return Array.from(node.querySelectorAll('[role="option"], [role="menuitem"], button'))
    .filter((el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true');
}

// 锚点浮层：position: fixed + portal，避免被工具栏的裁剪/滚动容器切掉。
export function PopupMenu({
  open,
  anchorRef,
  onClose,
  children,
  className = '',
  label,
  role = 'menu',
  align = 'start',
  gap = 4,
  minWidth = 160,
  matchWidth = false,
  autoFocus = true,
}) {
  const menuRef = useRef(null);
  const [pos, setPos] = useState(null);
  const didFocus = useRef(false);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      didFocus.current = false;
      return undefined;
    }
    const anchor = anchorRef.current;
    const node = menuRef.current;
    if (!anchor || !node) return undefined;

    const update = () => {
      const a = anchor.getBoundingClientRect();
      const rect = node.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      let left = align === 'end' ? a.right - rect.width : a.left;
      left = Math.max(MARGIN, Math.min(left, vw - rect.width - MARGIN));
      let top = a.bottom + gap;
      if (top + rect.height > vh - MARGIN) {
        const flipped = a.top - gap - rect.height;
        top = flipped >= MARGIN ? flipped : Math.max(MARGIN, vh - rect.height - MARGIN);
      }
      setPos({
        top,
        left,
        width: matchWidth ? Math.round(a.width) : 0,
      });
    };

    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, align, gap, matchWidth, anchorRef]);

  useEffect(() => {
    if (!open || !pos || !autoFocus || didFocus.current) return;
    didFocus.current = true;
    const node = menuRef.current;
    if (!node) return;
    const target = node.querySelector('[aria-selected="true"]') || focusables(node)[0] || node;
    target.focus?.({ preventScroll: true });
  }, [open, pos, autoFocus]);

  useEffect(() => {
    if (!open) return undefined;
    const handler = (event) => {
      const node = menuRef.current;
      const anchor = anchorRef.current;
      if (node?.contains(event.target) || anchor?.contains(event.target)) return;
      onCloseRef.current?.('backdrop');
    };
    document.addEventListener('pointerdown', handler, true);
    return () => document.removeEventListener('pointerdown', handler, true);
  }, [open, anchorRef]);

  const onKeyDown = (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onCloseRef.current?.('escape');
      return;
    }
    if (event.key === 'Tab') {
      onCloseRef.current?.('tab');
      return;
    }
    const items = focusables(menuRef.current);
    if (!items.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const delta = event.key === 'ArrowDown' ? 1 : -1;
      const index = items.indexOf(document.activeElement);
      const start = index < 0 ? (delta === 1 ? -1 : 0) : index;
      items[(start + delta + items.length) % items.length].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus();
    }
  };

  if (!open) return null;

  const style = pos
    ? {
      position: 'fixed',
      top: `${pos.top}px`,
      left: `${pos.left}px`,
      minWidth: pos.width ? `${pos.width}px` : `${minWidth}px`,
    }
    : {
      position: 'fixed',
      top: '0px',
      left: '0px',
      minWidth: `${minWidth}px`,
      visibility: 'hidden',
    };

  return createPortal(
    <div
      ref={menuRef}
      class={`popup-menu${className ? ` ${className}` : ''}`}
      role={role}
      aria-label={label}
      tabIndex={-1}
      style={style}
      onKeyDown={onKeyDown}
    >{children}</div>,
    document.body,
  );
}

// 用 div/button 模拟的下拉选择：触发按钮 + 浮层选项列表。
export function Dropdown({
  value,
  options,
  onChange,
  title,
  ariaLabel,
  className = '',
  label,
  minWidth = 140,
  matchWidth = false,
  align = 'start',
  disabled = false,
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  const current = options.find((option) => option.value === value);
  const display = label !== undefined ? label : current ? current.label : value;

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus?.({ preventScroll: true });
  };

  return (
    <div class={`dd${className ? ` ${className}` : ''}`}>
      <button
        ref={triggerRef}
        type="button"
        class="dd-trigger"
        title={title}
        aria-label={ariaLabel || title}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        <span class="dd-value">{display}</span>
        <span class="dd-caret" aria-hidden="true"><ChevronDownIcon /></span>
      </button>
      <PopupMenu
        open={open}
        anchorRef={triggerRef}
        role="listbox"
        label={title}
        align={align}
        minWidth={minWidth}
        matchWidth={matchWidth}
        onClose={close}
      >
        {options.map((option) => (
          <button
            key={String(option.value)}
            type="button"
            role="option"
            class={`popup-item${option.value === value ? ' is-selected' : ''}`}
            aria-selected={option.value === value}
            disabled={option.disabled}
            onClick={() => {
              setOpen(false);
              triggerRef.current?.focus?.({ preventScroll: true });
              onChange(option.value);
            }}
          >
            <span class="popup-item-label">{option.label}</span>
            {option.value === value ? <span class="popup-item-check"><CheckIcon /></span> : null}
          </button>
        ))}
      </PopupMenu>
    </div>
  );
}

// 颜色按钮：色板浮层 + 原生取色器兜底。
export function ColorTool({ value, onChange, title, kind = 'font', palette = [] }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  const inputRef = useRef(null);
  const normalized = String(value || '').toLowerCase();

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus?.({ preventScroll: true });
  };

  return (
    <div class="color-tool">
      <button
        ref={triggerRef}
        type="button"
        class="tool-btn color-tool-btn"
        title={title}
        aria-label={title}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        {kind === 'fill' ? <FillIcon /> : <span class="color-glyph" aria-hidden="true">A</span>}
        <span class="color-bar" style={{ background: value || 'transparent' }} aria-hidden="true"></span>
      </button>
      <PopupMenu open={open} anchorRef={triggerRef} role="menu" label={title} minWidth={196} onClose={close}>
        <div class="color-grid">
          {palette.map((color) => (
            <button
              key={color}
              type="button"
              role="menuitem"
              class={`color-swatch${normalized === color.toLowerCase() ? ' is-active' : ''}`}
              style={{ background: color }}
              title={color}
              aria-label={`颜色 ${color}`}
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus?.({ preventScroll: true });
                onChange(color);
              }}
            ></button>
          ))}
        </div>
        <div class="color-actions">
          {kind === 'fill' ? (
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus?.({ preventScroll: true });
                onChange('');
              }}
            >无填充</button>
          ) : null}
          <button type="button" onClick={() => {
            inputRef.current?.click();
            setOpen(false);
            triggerRef.current?.focus?.({ preventScroll: true });
          }}>自定义…</button>
        </div>
      </PopupMenu>
      <input
        ref={inputRef}
        type="color"
        class="color-native"
        tabIndex={-1}
        value={/^#[0-9a-f]{6}$/i.test(String(value || '')) ? String(value) : '#202124'}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </div>
  );
}

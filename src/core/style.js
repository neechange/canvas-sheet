// 单元格格式：结构与 Microsoft Excel JavaScript API 的 range.format 保持相近
// s = {
//   font: { bold, italic, underline, color, size, name },
//   fill: { color },
//   alignment: { horizontal, vertical, wrapText },
//   borders: { top|right|bottom|left: { style, color } }
// }

export const FONT_SIZES = [10, 11, 12, 13, 14, 16, 18, 20, 24, 28, 36];

export const FONT_NAMES = [
  'system-ui',
  'Arial',
  'Calibri',
  'Times New Roman',
  'Courier New',
  'Noto Sans SC',
];

const H_ALIGN = new Set(['left', 'center', 'right']);
const V_ALIGN = new Set(['top', 'middle', 'bottom']);
const BORDER_STYLES = new Set(['thin', 'medium', 'thick', 'dashed', 'dotted', 'double']);
const SIDES = ['top', 'right', 'bottom', 'left'];

export function cloneStyle(style) {
  return style ? JSON.parse(JSON.stringify(style)) : null;
}

export function isEmptyStyle(style) {
  return !style || Object.keys(style).length === 0;
}

export function styleKey(style) {
  return JSON.stringify(style || null);
}

function cleanColor(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (/^#[0-9a-f]{6}$/i.test(text)) return text.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(text)) {
    return `#${text.slice(1).split('').map((ch) => ch + ch).join('')}`.toLowerCase();
  }
  return null;
}

export function sanitizeStyle(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const style = {};

  if (raw.font && typeof raw.font === 'object') {
    const font = {};
    if (raw.font.bold) font.bold = true;
    if (raw.font.italic) font.italic = true;
    if (raw.font.underline) font.underline = true;
    const color = cleanColor(raw.font.color);
    if (color) font.color = color;
    const size = Number(raw.font.size);
    if (Number.isFinite(size) && size >= 6 && size <= 96) font.size = size;
    if (typeof raw.font.name === 'string' && raw.font.name.trim()) {
      font.name = raw.font.name.trim().slice(0, 64);
    }
    if (Object.keys(font).length) style.font = font;
  }

  if (raw.fill && typeof raw.fill === 'object') {
    const color = cleanColor(raw.fill.color);
    if (color) style.fill = { color };
  }

  if (raw.alignment && typeof raw.alignment === 'object') {
    const alignment = {};
    if (H_ALIGN.has(raw.alignment.horizontal)) alignment.horizontal = raw.alignment.horizontal;
    if (V_ALIGN.has(raw.alignment.vertical)) alignment.vertical = raw.alignment.vertical;
    if (raw.alignment.wrapText) alignment.wrapText = true;
    if (Object.keys(alignment).length) style.alignment = alignment;
  }

  if (raw.borders && typeof raw.borders === 'object') {
    const borders = {};
    for (const side of SIDES) {
      const item = raw.borders[side];
      if (!item || typeof item !== 'object') continue;
      if (!BORDER_STYLES.has(item.style)) continue;
      const color = cleanColor(item.color) || '#202124';
      borders[side] = { style: item.style, color };
    }
    if (Object.keys(borders).length) style.borders = borders;
  }

  return Object.keys(style).length ? style : null;
}

export function argbToCss(argb) {
  if (typeof argb !== 'string') return null;
  let text = argb.replace(/^#/, '');
  if (text.length === 8) text = text.slice(2);
  if (text.length === 3) text = text.split('').map((ch) => ch + ch).join('');
  if (!/^[0-9a-f]{6}$/i.test(text)) return null;
  return `#${text.toLowerCase()}`;
}

export function cssToArgb(css) {
  const color = cleanColor(css);
  if (!color) return null;
  return `FF${color.slice(1).toUpperCase()}`;
}

const BORDER_CSS = {
  thin: '1px solid',
  medium: '2px solid',
  thick: '3px solid',
  dashed: '1px dashed',
  dotted: '1px dotted',
  double: '3px double',
};

export function borderToCss(border) {
  if (!border) return '';
  const base = BORDER_CSS[border.style];
  if (!base) return '';
  return `${base} ${border.color || '#202124'}`;
}

export function applyStyleToElement(el, style, rowHeight = 26, zoom = 1) {
  // 复用单元格节点时先清掉上一次的内联格式
  el.style.fontWeight = '';
  el.style.fontStyle = '';
  el.style.textDecoration = '';
  el.style.color = '';
  el.style.backgroundColor = '';
  el.style.textAlign = '';
  el.style.fontSize = '';
  el.style.fontFamily = '';
  el.style.whiteSpace = '';
  el.style.wordBreak = '';
  el.style.lineHeight = '';
  el.style.paddingTop = '';
  el.style.borderTop = '';
  el.style.borderRight = '';
  el.style.borderBottom = '';
  el.style.borderLeft = '';

  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const fontPx = (style?.font?.size || 13) * scale;
  // 默认让单行文本在单元格内垂直居中；缩放时行高同步变化
  el.style.fontSize = `${fontPx}px`;
  el.style.lineHeight = `${Math.max(12, Math.round(rowHeight - 1))}px`;

  if (!style) return;

  if (style.font) {
    if (style.font.bold) el.style.fontWeight = '600';
    if (style.font.italic) el.style.fontStyle = 'italic';
    if (style.font.underline) el.style.textDecoration = 'underline';
    if (style.font.color) el.style.color = style.font.color;
    if (style.font.size) el.style.fontSize = `${style.font.size * scale}px`;
    if (style.font.name) el.style.fontFamily = `"${style.font.name}", system-ui, sans-serif`;
  }

  if (style.fill?.color) el.style.backgroundColor = style.fill.color;

  if (style.alignment) {
    if (style.alignment.horizontal) el.style.textAlign = style.alignment.horizontal;
    if (style.alignment.wrapText) {
      el.style.whiteSpace = 'normal';
      el.style.wordBreak = 'break-word';
      el.style.lineHeight = `${Math.round(fontPx * 1.45)}px`;
    }
    const vertical = style.alignment.vertical;
    if (vertical === 'top') {
      el.style.lineHeight = `${Math.round(18 * scale)}px`;
      el.style.paddingTop = `${Math.round(3 * scale)}px`;
    } else if (vertical === 'bottom') {
      el.style.lineHeight = `${Math.round(18 * scale)}px`;
      el.style.paddingTop = `${Math.max(0, rowHeight - Math.round(22 * scale))}px`;
    } else if (vertical === 'middle') {
      el.style.lineHeight = `${Math.max(18, rowHeight - 1)}px`;
    }
  }

  if (style.borders) {
    for (const side of SIDES) {
      const css = borderToCss(style.borders[side]);
      if (css) el.style[`border${side[0].toUpperCase()}${side.slice(1)}`] = css;
    }
  }
}

// 工具栏图标取自 Lucide（ISC 许可），24×24 线性图标，按 16px 渲染。
// 只保留本项目用到的形状，路径数据与 Lucide 原图一致。
import { h, Fragment } from './preact.js';

const SVG_PROPS = {
  viewBox: '0 0 24 24',
  width: 16,
  height: 16,
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': 'true',
  focusable: 'false',
};

function svg(children) {
  return <svg {...SVG_PROPS}>{children}</svg>;
}

export const ChevronDownIcon = () => svg(<path d="m6 9 6 6 6-6" />);
export const CheckIcon = () => svg(<path d="M20 6 9 17l-5-5" />);

// align-left / align-center / align-right
export const AlignLeftIcon = () => svg(
  <>
    <line x1="21" x2="3" y1="6" y2="6" />
    <line x1="15" x2="3" y1="12" y2="12" />
    <line x1="17" x2="3" y1="18" y2="18" />
  </>,
);
export const AlignCenterIcon = () => svg(
  <>
    <line x1="21" x2="3" y1="6" y2="6" />
    <line x1="17" x2="7" y1="12" y2="12" />
    <line x1="19" x2="5" y1="18" y2="18" />
  </>,
);
export const AlignRightIcon = () => svg(
  <>
    <line x1="21" x2="3" y1="6" y2="6" />
    <line x1="21" x2="9" y1="12" y2="12" />
    <line x1="21" x2="7" y1="18" y2="18" />
  </>,
);

// align-vertical-top / middle / bottom：方框内文本块的垂直位置
export const VerticalAlignTopIcon = () => svg(
  <>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M7 7h10" />
    <path d="M7 11h6" />
  </>,
);
export const VerticalAlignMiddleIcon = () => svg(
  <>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M7 10h10" />
    <path d="M7 14h6" />
  </>,
);
export const VerticalAlignBottomIcon = () => svg(
  <>
    <rect x="3" y="3" width="18" height="18" rx="2" />
    <path d="M7 13h10" />
    <path d="M7 17h6" />
  </>,
);

// wrap-text
export const WrapIcon = () => svg(
  <>
    <line x1="3" x2="21" y1="6" y2="6" />
    <path d="M3 12h15a3 3 0 1 1 0 6h-4" />
    <polyline points="16 16 14 19 16 22" />
    <line x1="3" x2="10" y1="18" y2="18" />
  </>,
);

// minimize-2 / maximize-2：向内收拢表示合并，向外展开表示拆分
export const MergeIcon = () => svg(
  <>
    <polyline points="4 14 10 14 10 20" />
    <polyline points="20 10 14 10 14 4" />
    <line x1="14" x2="21" y1="10" y2="3" />
    <line x1="3" x2="10" y1="21" y2="14" />
  </>,
);
export const SplitIcon = () => svg(
  <>
    <polyline points="15 3 21 3 21 9" />
    <polyline points="9 21 3 21 3 15" />
    <line x1="21" x2="14" y1="3" y2="10" />
    <line x1="3" x2="10" y1="21" y2="14" />
  </>,
);

// table
export const BordersIcon = () => svg(
  <>
    <path d="M12 3v18" />
    <rect width="18" height="18" x="3" y="3" rx="2" />
    <path d="M3 9h18" />
    <path d="M3 15h18" />
  </>,
);

// lock
export const FreezeIcon = () => svg(
  <>
    <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
    <path d="M7 11V7a5 5 0 0 1 10 0v4" />
  </>,
);

// eraser
export const ClearFormatIcon = () => svg(
  <>
    <path d="m7 21-4.3-4.3c-1-1-1-2.5 0-3.4l9.6-9.6c1-1 2.5-1 3.4 0l5.6 5.6c1 1 1 2.5 0 3.4L13 21" />
    <path d="M22 21H7" />
    <path d="m5 11 9 9" />
  </>,
);

// paint-bucket
export const FillIcon = () => svg(
  <>
    <path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z" />
    <path d="m5 2 5 5" />
    <path d="M2 13h15" />
    <path d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z" />
  </>,
);

// file-plus
export const NewFileIcon = () => svg(
  <>
    <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
    <path d="M14 2v4a2 2 0 0 0 2 2h4" />
    <path d="M9 15h6" />
    <path d="M12 18v-6" />
  </>,
);

// folder-open
export const OpenIcon = () => svg(
  <path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2" />,
);

// download
export const DownloadIcon = () => svg(
  <>
    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
    <polyline points="7 10 12 15 17 10" />
    <line x1="12" x2="12" y1="15" y2="3" />
  </>,
);

// undo-2 / redo-2
export const UndoIcon = () => svg(
  <>
    <path d="M9 14 4 9l5-5" />
    <path d="M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5v0a5.5 5.5 0 0 1-5.5 5.5H11" />
  </>,
);
export const RedoIcon = () => svg(
  <>
    <path d="m15 14 5-5-5-5" />
    <path d="M20 9H9.5A5.5 5.5 0 0 0 4 14.5v0A5.5 5.5 0 0 0 9.5 20H13" />
  </>,
);

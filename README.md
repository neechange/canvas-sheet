# Canvas Sheet — Android Excel

Canvas Sheet 是一个 **Android Excel 表格应用**，支持直接打开、**预览和编辑**
`.xlsx` / `.xls` / `.csv` 文件：查看和修改单元格内容与公式、调整格式、合并单元格、
冻结窗格、切换工作表、查找替换、撤销重做，也可以另存为新的 xlsx 文件。

**Android APK 下载**：[Releases](https://github.com/neechange/canvas-sheet/releases/latest)

底层是 Canvas 渲染的网页电子表格，并附带轻量 Android WebView 壳层。表格区域用
canvas 绘制可视单元格，滚动交给浏览器原生滚动容器，保留桌面端滚动条和触屏惯性；
界面（菜单、工具栏、标签）仍是 **Preact 11 + JSX**，由 esbuild 打包。表格内核、
公式引擎、Excel 风格对象模型沿用 Web Excel，xlsx 样式读写用 **ExcelJS**。

相比逐单元格 DOM 版本：同样窗口下 DOM 节点从约 500 个降到 9 个，
滚动时单帧刷新耗时从约 19ms 降到约 2ms（本机无头 Chrome 实测，见“性能”）。
界面采用 Material You 色板（`:root` 亮色、`.dark-theme` 暗色两套令牌，语义仍是
`--primary / --surface-* / --outline*`），布局压缩到接近 Office 在线版的密度；
功能区按组排布，下拉选择、颜色色板都用 div 浮层实现，工具多时折叠进“更多”第二行。

## 运行

```bash
cd /sdcard/d/agent/canvas-sheet
npm run build                 # 输出 dist/app.js
python3 -m http.server 8080 --bind 127.0.0.1
```

浏览器打开 `http://127.0.0.1:8080/`（不要用 `file://`）。
改完源码后重新 `npm run build`；开发时可用 `npm run watch`。

`esbuild` 需要在本机可用（当前环境已全局安装）。换机器时执行：

```bash
npm install          # 只安装 esbuild
npm run build
```

## 功能

- Canvas 渲染：单张 canvas 绘制可视单元格，横向、纵向都虚拟滚动，
  行列标题同步，文本跨空列溢出，支持填充、字体、边框、合并、换行
- 单元格编辑：双击 / F2 / 直接键入，Enter、Tab 提交并移动；编辑框浮在 canvas 上
- 顶部菜单栏：文件、编辑、格式、插入、视图、帮助，含快捷键提示与勾选状态
- 功能区（Ribbon）：字号、加粗、斜体、下划线、字体颜色、填充色、
  左/中/右对齐、自动换行、数字格式；右侧“⌄”展开第二行放边框、合并/拆分、
  冻结窗格、清除格式。下拉与色板都是 div 浮层（无原生 `select`），
  支持方向键 / Home / End / Esc，浮层贴边自动翻转；
  **折叠按实测内容宽度计算**：一行放得下就全部放一行，
  超宽才把放不下的组从最右开始挪进折叠区（无固定断点换行）
- 颜色工具：Office 常用色板 + “自定义…”（原生取色器），填充色支持“无填充”
- 图标取自 Lucide（ISC），24×24 线性路径按 16px 渲染；`input` / `select`
  统一无圆角，紧凑行高（顶栏 40、菜单 28、功能区 30、编辑栏 32、标签栏 32）
- 编辑栏输入框自身不画边框，只用名称框、fx 两条竖向分隔线和底部一条横线分隔
- 合并单元格：选区合并、拆分，跨虚拟滚动区渲染
- 数字格式：百分比、千分位、小数、货币、日期
- 垂直对齐：顶端 / 垂直居中 / 底端，工具栏与“格式”菜单都可切换
- 冻结行列：按当前单元格冻结上方行、左侧列；冻结区固定不动，滚动、命中测试、
  编辑框、选区手柄、行列表头都按冻结偏移计算；选区手柄滚进冻结区时自动隐藏，
  不会浮在冻结单元格上面
- 行数自动扩展：滚动到接近末尾时自动追加 200 行（上限 50000），不会停在示例的 500 行
- 缩放：状态栏 − / % / +、视图菜单、`Ctrl + = / - / 0`、`Ctrl + 滚轮`，
  50%–200%，刷新后保持
- xlsx 导入 / 导出：值、公式、字体、填充、边框、对齐、数字格式、
  列宽、行高、合并单元格、冻结窗格设置
- 打开文件：优先 `showOpenFilePicker`（Chrome/Edge 文件选择器），
  不支持或被策略拦截时回退隐藏的 `<input type=file>`；CSV 自动识别 UTF-8 /
  GB18030（Windows 导出的中文 CSV），没有扩展名时按文件头判断格式
- 保存文件：支持 `showSaveFilePicker`（Chrome/Edge 另存为对话框），
  不可用时自动回退浏览器下载
- 撤销 / 重做：单元格编辑、格式、合并、清除、粘贴、插入/删除行列（快照式）
- 插入 / 删除行列：工具栏 ⋯ 菜单或 API；整簿公式引用自动平移，
  删除范围内的引用转 `#REF!`，跨表引用同步调整，区域端点按 Excel 语义收缩/扩大
- 复制 / 粘贴：同时写入 `text/plain` 与 `text/html` 表格，粘到 Excel、
  Word、飞书可保留行列与基础样式；应用内粘贴携带单元格格式，
  且**公式里的相对引用按粘贴位移自动平移**（绝对引用不动，剪切粘贴不平移）
- 多工作表：新建、双击重命名、⋯ 菜单删除
- 自动保存：编辑后 450ms 写入 `localStorage`，刷新恢复（含格式与合并）
- 查找 / 替换：`Ctrl+F` / `Ctrl+H` 或 ⋯ 菜单，支持区分大小写、全部替换
- 名称框：输入 `B12` 或 `B12:D20` 回车跳转（原来只读）
- 行高 / 列宽：拖动表头边界（触摸可用）或 ⋯ 菜单输入像素值；
  自动换行的行按内容自动增高（手动行高取较大者）
- 日期 / 时间输入：`2024-01-05`、`2024/1/5 13:30`、`13:30` 自动转序列值并套日期格式
- 触屏：原生惯性滚动；单击选中，双击进入编辑并唤起软键盘；
  拖右下角选区手柄扩展选区，拖到网格边缘会持续滚动并继续扩展（用于合并单元格）；
  **不依赖右键 / 长按**，全部操作都在工具栏 ⋯ 菜单里
- 状态栏实时显示选区求和 / 平均值 / 数值个数
- 无障碍：选区与当前单元格内容通过 `aria-live` 区域播报（如“A1:C2，共 6 个单元格”）

## 快捷键

| 按键 | 作用 |
| --- | --- |
| 方向键 / Shift + 方向键 | 移动 / 扩展选区 |
| Enter / Tab | 提交并向下 / 向右移动 |
| F2 | 编辑当前单元格 |
| Delete / Backspace | 清除内容（保留格式） |
| Ctrl/Cmd + B / I / U | 加粗 / 斜体 / 下划线 |
| Ctrl/Cmd + C / X / V | 复制 / 剪切 / 粘贴 |
| Ctrl/Cmd + Z / Y | 撤销 / 重做 |
| Ctrl/Cmd + A | 全选 |
| Ctrl/Cmd + O | 打开文件 |
| Ctrl/Cmd + S | 另存为 xlsx |
| Ctrl/Cmd + F / H | 查找 / 替换 |
| Ctrl/Cmd + Home / End | 跳到 A1 / 数据末尾 |
| Ctrl/Cmd + = / - / 0 | 放大 / 缩小 / 恢复 100% |
| Ctrl/Cmd + 滚轮 | 缩放 |
| 触屏拖右下角手柄 | 选择区域 |

## 架构

```
index.html                页面骨架，加载 ExcelJS / SheetJS / dist/app.js
style.css                 全部样式
src/
  main.jsx                App 控制器：状态、编辑、剪贴板、撤销、导入导出
  api/
    excel.js              微软 Excel JavaScript API 风格门面
  core/
    model.js              工作簿 / 工作表 / 单元格 / 合并 / 冻结
    style.js              单元格格式模型与 CSS 渲染
    refs.js               A1 记法、区域、表名转义
    storage.js            localStorage 序列化（深拷贝，兼作结构操作的撤销快照）
  formula/                词法、语法、函数、求值
    rewrite.js            公式引用改写：行列插入/删除、粘贴相对引用平移
  io/
    exceljs.js            xlsx 样式完整往返（ExcelJS）
    xlsx.js               CSV / xls / 旧格式兼容（SheetJS）
    save.js               showSaveFilePicker / 下载回退
  ui/
    shell.jsx             Preact 组件：标题栏、功能区、标签、状态栏
    menu.jsx              顶部菜单栏与信息对话框
    controls.jsx          div 模拟的下拉选择、锚点浮层、颜色色板
    icons.jsx             Lucide 线性 SVG 图标（24×24 路径，16px 渲染）
    canvas-grid.js        Canvas 表格：单画布绘制表头+网格、命中测试、选区、手柄、触屏手势
    preact.js             本地 Preact / hooks 导出
tests/
  formula.test.mjs        Node 单元测试
  canvas-e2e.mjs          Canvas 版 Chrome CDP 端到端测试
  perf-compare.mjs        Canvas 与 DOM 版滚动刷新耗时对比
vendor/
  preact.module.js        Preact 11.3.0（MIT）
  preact-hooks.module.js
  exceljs.min.js          ExcelJS 4.4.0（MIT）
  xlsx.full.min.js        SheetJS 0.20.3（Apache-2.0）
```

渲染策略：外层 chrome 由 Preact 声明式渲染；表格区域完全绕开 DOM 和 VDOM，
用命令式 canvas 绘制。表头与网格内容画在**同一张 canvas** 上（每帧本来就整体
重绘，分层没有收益），靠裁剪区域区分冻结象限、列头、行头。滚动容器是一层透明的
原生滚动层（`.grid-viewport`），只负责滚动位置和触摸惯性，滚动事件合并到一次
`requestAnimationFrame` 重绘。列宽 / 行高 / 字体 / 缩放都在进入绘制前算好；
自动换行的行按内容自动增高；文本宽度测量有缓存（key 带分隔符）。
表头内部的行列分隔线与表头/内容分隔线都画在**同一像素晶格**上（与网格线
同一坐标公式），先铺底色后画线，避免被相邻底色覆盖；左上角标的边框也由
canvas 按同一晶格绘制，不另用 CSS 边框（避免偏 1px）。

两条只在高频路径上生效的优化：

- 视口矩形在 pointerdown 时缓存，拖选与边缘滚动的每帧里不再调用
  `getBoundingClientRect()`，避免反复触发布局
- 滚动事件里同步绘制（`drawNow()`），内容与滚动位置同一帧更新，不再落后一帧；
  同时去掉多余的 `clearRect`，文本不溢出时跳过 `save/clip/restore`，DPR 上限 2
- `resizeCanvases()` 在 CSS 尺寸与 DPR 都没变时直接返回；重设
  `canvas.width/height` 会清空画布并重新分配显存，窗口不变时不值得。
  DPR 变化（跨屏拖动、浏览器缩放）用 `matchMedia('(resolution: Xdppx)')`
  监听后重新分配，`visibilitychange` 回到前台时补一次重绘

## Excel 风格 API

`window.__app.excel` 提供接近微软 Excel JavaScript API 的门面：

```js
const ws = __app.excel.getActiveWorksheet();

// 区域与值
const range = ws.getRange('A1:B2');
range.values = [[1, 2], [3, 4]];
range.formulas = [['=A1+B1', '=SUM(A1:A2)']];

// 格式
range.format.font.bold = true;
range.format.font.color = '#c00000';
range.format.font.size = 14;
range.format.fill.color = '#fff2cc';
range.format.alignment.horizontal = 'center';
range.format.alignment.wrapText = true;
range.format.numberFormat = '0.00%';
range.format.borders.setAll('thin', '#999999');

// 合并与冻结（冻结设置会保留在 xlsx 中）
range.merge();
ws.freezePanes.freezeRows(1);
```

工作簿级：

```js
__app.excel.worksheets;                 // WorksheetApi[]
__app.excel.getWorksheet('销售数据');
__app.excel.addWorksheet('新表');
```

## 公式

引用与运算符：

```
=A1+B1
=SUM(B2:B7)
=IF(B2=0,0,D2/B2)
=B2*(1-参数!B1)
='带 空格 的表名'!$A$1
```

函数：

- 数学：`SUM` `PRODUCT` `AVERAGE` `MIN` `MAX` `ABS` `INT` `MOD` `POWER`
  `SQRT` `EXP` `LN` `LOG10` `PI` `RAND` `RANDBETWEEN` `ROUND` `ROUNDUP` `ROUNDDOWN`
- 查找：`VLOOKUP` `HLOOKUP` `XLOOKUP` `MATCH` `INDEX`
- 日期：`TODAY` `NOW` `DATE` `YEAR` `MONTH` `DAY`
- 统计：`COUNT` `COUNTA` `COUNTBLANK` `SUMIF` `COUNTIF` `AVERAGEIF`
  `SUMIFS` `COUNTIFS` `AVERAGEIFS` `MAXIFS` `MINIFS`
  `LARGE` `SMALL` `RANK` `MEDIAN` `STDEV` `VAR`
  （条件支持 `= <> < <= > >=`、数字比较、`*` `?` 通配符、空值）
- 逻辑：`IF` `IFERROR` `IFNA` `AND` `OR` `NOT` `ISNUMBER` `ISTEXT` `ISBLANK` `ISERROR` `NA`
- 文本：`LEN` `LEFT` `RIGHT` `MID` `UPPER` `LOWER` `TRIM` `SUBSTITUTE`
  `REPT` `CONCAT` `CONCATENATE` `TEXTJOIN` `VALUE` `TEXT`
  `FIND` `SEARCH` `REPLACE` `PROPER` `CHAR` `CODE`

错误值：`#DIV/0!` `#VALUE!` `#NAME?` `#REF!` `#NUM!` `#N/A` `#CYCLE!` `#ERROR!`。

求值方式：数据变化后清空缓存，按需惰性求值；公式 AST 缓存，访问栈检测循环引用。

## xlsx 样式往返

导入 `.xlsx` 时走 ExcelJS，读取并恢复：

- 字体：粗体、斜体、下划线、颜色、字号、字体名
- 填充色、单元格边框（四边样式与颜色）
- 水平/垂直对齐、自动换行
- 数字格式（`numFmt`）、列宽、行高
- 合并单元格、冻结窗格
- 公式与缓存值（打开后由本地引擎重算）

导出时同样写入以上信息。CSV 与旧版 `.xls` 仍走 SheetJS 兼容路径，
不保留样式（会保留合并单元格）。手工输入日期 / 时间会自动转序列值并套日期格式。

## Android APK

`android/` 是一个很薄的 WebView 壳层，把 `index.html`、`style.css`、`dist/app.js`
和 `vendor/` 原样打进 assets，用自定义域名 `http://app.local` 拦截请求读取
（所以 ES module、`fetch`、`localStorage` 都能用，不会踩 `file://` 的跨源限制）。

```bash
cd /sdcard/d/agent/canvas-sheet
bash scripts/build-apk.sh     # 输出 dist/CanvasSheet.apk
```

打包流程全部用系统里已有的工具，不依赖 Gradle / Android Studio：

| 步骤 | 工具 |
| --- | --- |
| 编译资源与清单 | `aapt2 compile` / `aapt2 link`（Debian android-sdk） |
| 编译 Java | `javac -classpath android.jar` |
| 转成 dex | `d8`（`/usr/local/lib/r8.jar`） |
| 对齐、签名 | `zipalign -p -f 4`、`apksigner` |

- 包名 `app.canvassheet`，minSdk 29（Android 10），targetSdk 33，自签名证书
  `android/canvassheet.keystore`（口令 `canvassheet`，只用于本地安装；
  仓库不提交 keystore，首次构建时脚本会自动生成，要覆盖安装请保留同一份）
- 打开文件：`WebChromeClient.onShowFileChooser` 转给系统文档选择器，
  回到页面时按扩展名或文件头判断 xlsx / xls / csv
- 文件关联：Manifest 声明 xlsx / xls / csv 的 `ACTION_VIEW`
  （content:// 按 MIME、file:// 按扩展名），可从文件管理器或浏览器下载项
  直接“用 Canvas Sheet 打开”。壳层把外部文件拷到缓存目录，通过
  `http://app.local/__opened/<token>` 交给页面 fetch 导入；应用已启动时
  走 `onNewIntent` 直接切换工作簿
- 保存文件：页面没有 `showSaveFilePicker`，导出的 Blob 转 base64 交给
  `AndroidHost.saveFile`，壳层用 `ACTION_CREATE_DOCUMENT` 弹系统“保存到”，
  写完再回调页面，提示和真实结果一致
- 壳层通过 `save.js` 的保存通道、`main.jsx` 的 `openHostFile` 与
  `index.html` 里隐藏 input 协作，浏览器版行为不变

首次安装需要在手机上允许“安装未知来源应用”。APK 用自签证书，
后续版本必须用同一个 keystore 覆盖安装，否则会提示签名冲突。
包名从 `app.sheetcanvas` 改为 `app.canvassheet`，旧版不会自动覆盖，
会作为两个应用并存，需要的话先卸载旧版。

## 测试

```bash
cd /sdcard/d/agent/canvas-sheet
node tests/formula.test.mjs
node tests/canvas-e2e.mjs 9334        # 需要 http 服务和调试端口 9334 的 Chrome
node tests/perf-compare.mjs 9334      # 需要同时提供 Canvas 版和 DOM 版页面
```

`canvas-e2e.mjs` 覆盖 155 项：单画布图层尺寸、DPR 重设、可视区渲染规模、canvas 文本像素、
鼠标点选/拖选、选区手柄、边缘持续滚动、触屏单击/双击/手柄拖选（无长按手势）、
编辑器定位与滚动跟随、公式、缩放、横纵滚动、列头选择、
功能区按实测宽度折叠（宽窗口不折叠、窄窗口折叠、展开收起）、
下拉（键盘、Esc、选值、色板）、编辑栏无边框分隔线、名称框跳转、
相邻单元格边框像素宽度、垂直对齐、冻结行列命中与固定偏移、
冻结区手柄隐藏、滚到底部自动扩展行数、`showOpenFilePicker` 导入、
GBK / 无扩展名 CSV、Android 壳层保存桥与文件关联打开桥、`aria-live` 播报、
视口矩形缓存、剪贴板 `text/html`、保存选择器、错误值导出，
以及回归项：Ctrl+C 快捷键、编辑保留格式、⋯ 操作菜单、
插入/删除行的公式平移与撤销、粘贴相对引用平移、查找定位。
公式单元测试 22 项。

## 性能

本机无头 Chrome、1366×860、示例工作簿（500 行 × 50 列）实测，
连续 90 次滚动、统计每次刷新耗时：

| 版本 | 网格内 DOM 节点 | 平均 | p95 | 最大 |
| --- | --- | --- | --- | --- |
| Canvas 版 | 9 | 1.85 ms | 4.00 ms | 6.3 ms |
| DOM 虚拟滚动版 | 467（512 个单元格） | 16.59 ms | 23.2 ms | 71.3 ms |

Canvas 版仍保留 `devicePixelRatio` 高清绘制；命中测试用二分查找行列偏移，
不依赖 DOM 布局，所以缩放后也不需要重新排版。

选区边框用整数坐标 `fillRect` 画在选区**内侧**（2px），几何高度已经包含最后一行
（`rowY[r2 + 1] - rowY[r1]`），因此不需要 +1 或 +2。若改用 `strokeRect`，线宽会
以路径为中心向两侧各溢出 `lineWidth / 2`，正确做法是把宽高减去线宽，而不是加。

单元格边框同理：四条边都锚在格子**边界**所在的像素（`boundary`，1px 时正好覆盖
网格线像素），相邻两个单元格的边框因此画在同一像素上，不会出现 2px 双线。
实线用整数坐标 `fillRect`，虚线/点线用 `stroke` + 半像素对齐。

## 已知限制

- 冻结行列不改变滚动条的取值范围（滚动范围仍按整表计算），滚动条比例与 Excel 略有差异
- 单元格内富文本、旋转文字、条件格式暂不绘制
- 不提供右键菜单与长按手势（触屏一致性考虑）；单元格/行列操作统一走工具栏 ⋯ 菜单，
  扩展选区用右下角手柄
- 右下角选区手柄只做选区扩展，不做序列填充 / 公式自动填充
- 表格本身没有 DOM 语义，屏幕阅读器只能通过 `aria-live` 播报选区与
  当前单元格，无法用虚拟光标逐格浏览
- 暗色令牌（`.dark-theme`）已嵌入，但工具栏与 canvas 仍固定用亮色配色，
  还没有切换入口
- 没有筛选、排序、图表、数据验证、打印
- 行数只在滚动到底部时自动追加，不能直接跳到任意远处的新行
- `showSaveFilePicker` 只在安全上下文（HTTPS 或 localhost）可用；
  通过局域网 http 访问时自动回退为下载
- APK 依赖系统 WebView（Android System WebView / Chrome），系统版本太旧
  （minSdk 29 以下）装不上；已关联 xls / xlsx / csv，可从文件管理器或浏览器下载项直接“用 Canvas Sheet 打开”
- 复制粘贴会平移公式的相对引用（与 Excel 一致），但剪切粘贴不平移；
  插入/删除行列不改写其他簿外链（本簿内跨表引用会改写）
- 公式是子集：没有数组公式、命名区域
- 新建 / 删除工作表不可撤销（单元格、格式、合并、插入/删除行列均可撤销）
- 自动换行的行高自适应与手动行高取较大者（Excel 手动行高会裁剪内容）
- 自动保存使用 `localStorage`，容量约 5MB；大表建议导出 xlsx
- 无协同、无后端、无账号体系

## 许可

本项目代码可自由修改使用。
`vendor/xlsx.full.min.js` 为 SheetJS Community Edition（Apache-2.0，
见 `vendor/XLSX-LICENSE`）；`vendor/preact*.js` 为 Preact 11.3.0（MIT，
见 `vendor/PREACT-LICENSE`）；`vendor/exceljs.min.js` 为 ExcelJS 4.4.0
（MIT，见 `vendor/EXCELJS-LICENSE`）。

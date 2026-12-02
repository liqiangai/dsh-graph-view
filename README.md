# dsh-graph-view

在 DeepSeek Harness Web 的**右侧栏**里打开一张 Obsidian 风格的**关系图谱**：扫描一个 Markdown 仓库里的 `[[双链]]`，用 Canvas 2D 力导向布局把笔记画成可缩放、可搜索、可过滤的图，点击笔记看详情、双击打开预览。

插件只读仓库，不写入任何文件；浏览器半只用 `react` 与浏览器 API，无构建步骤；样式只使用 DSH 主题变量（`--dsw-alias-*`），深浅色随宿主。

## 功能

- **右侧栏标签页**：在右侧栏的引导页里新增「关系图谱」卡片，点击即打开；标签页在切换会话/面板时保留（`keepMounted`）。
- **仓库扫描**（Host）：递归扫描配置的仓库目录，跳过 `.obsidian`、`.trash`、`.git`、`node_modules` 以及其它点开头目录/文件，只收 `.md`；上限 4000 个文件 / 32 MB（超出置 `truncated: true`）。5 秒内存缓存，`?refresh=1` 强制重扫。
- **链接解析**：支持 `[[target]]`、`[[target|alias]]`、`[[target#heading]]`、`[[target^block]]`、`[[folder/note]]` 与嵌入 `![[file]]`（`kind: 'embed'`）；代码围栏（``` / ~~~）和行内代码里的链接一律忽略。目标解析顺序：仓库相对路径 + `.md` 精确 → 源笔记同级相对 → basename 唯一；解析不到的目标记为未解析（图谱里以小写灰色虚线 `?target` 节点表示），同名笔记不猜。
- **标签**：frontmatter `tags:`（`[a, b]`、`a b`、多行 `- a` 列表）与正文 `#tag`（排除标题行、代码、Markdown 链接锚点与 URL 片段）。
- **图谱渲染参数对齐 Obsidian 1.15.1**（见 [对齐报告](docs/rea/obsidian-graph.md)）：
  - 节点半径 `max(8, min(sqrt(degree+1)*3, 30))`（degree = 出链 + 入链）；按一级目录 10 色着色。
  - 节点文字 `fontSize = 14 + size/4`；选中节点文字再下移 15px；文字透明度 `clamp(log2(scale)+1, 0, 1)`。
  - 力导向：`forceX/forceY(0.1)` 居中、`forceLink(distance 250, strength 1)`、`forceManyBody(-1000, distanceMin 30)`、`velocityDecay 0.6`；alpha 从 1 按 300 帧衰减到 0.001，rAF 每帧一次。
  - 连线：宽度 `2*sqrt(lineSizeMultiplier)/scale`，两端裁剪到节点边缘；箭头可选，尺寸随节点半径。
  - 布局稳定后自动缩放到视口（用户一旦滚轮/拖拽就交还手动控制）。
  - 缩放：`[1/128, 8]`；滚轮每格 ×1.5、以光标为中心；节点视觉缩放 `sqrt(1/scale)`。
  - 高亮：hover/选中时非邻居节点降到 0.2 透明度，按 Obsidian 的 0.9 平滑系数过渡。
  - 未解析链接：灰色虚线节点与虚线连线。
  - 画布位图按容器尺寸 × `devicePixelRatio` 设置，绘制用 CSS 像素并交给 2D 上下文缩放；`ResizeObserver`（不可用时回退 `window.resize`）跟随侧栏尺寸，高 DPI 屏清晰、命中与投影仍用同一坐标系。
- **工具栏**：搜索（标题 / 路径 / 标签，命中高亮、其余降透明）、全局 ↔ 局部、局部深度 1/2、显示未解析、显示孤立节点、箭头、显示附件、标签过滤下拉、重新扫描、统计（笔记 / 链接 / 标签 / 附件已隐藏 / truncated）。四个开关（未解析 / 孤立 / 箭头 / 附件）在切换后约 300 ms 防抖 `POST /settings`，只提交变化的字段，刷新后保持；写入失败静默、不阻塞视图（仓库路径仍单独保存）。
- **局部图谱**：以选中笔记为根，出链 + 入链都走，深度默认 1；只保留相邻层之间的连线（层内互链不保留，对齐 `localInterlinks:false`）；根权重 30、逐层递减。
- **详情面板**：标题、相对路径、目录、标签 chips（点击即按该标签过滤）、出链 / 入链（点击跳转选中）、打开预览。
- **笔记预览**：双击节点或点「打开预览」，面板内显示笔记正文与其中的链接 chips。
- **仓库根路径**：输入绝对路径、「浏览…」（调用 DSH 的 `uiWorkspace.pickDirectory()` 原生目录选择器，选中后直接保存并重扫；Web-only 等无选择器环境按钮禁用）、「使用工作区」（**当前会话的 cwd**，来自槽位的标准 `sessionId` / `useSessions` 属性；取不到会话目录时按钮禁用并提示）或从 Obsidian 已注册仓库下拉选择；保存到插件设置后自动重扫。`/info.defaultRoot`（Host 进程 cwd）只作为输入框的回退展示。
- **i18n**：中 / 英两套字典逐键对称。

## 安装

```bash
git clone https://github.com/liqiangai/dsh-graph-view.git
```

在 DSH 会话里让 Agent 安装这个本地目录：

```
plugin_manager  action: install_bundle  target: <克隆目录的绝对路径>
```

安装返回 `application: applied`（或 `restart-required` 时重启 DSH）后，打开右侧栏（会话右上角的侧栏按钮，或 `Ctrl/Cmd+Shift+B`）→ 在引导页点「关系图谱」。刚安装完看不到时先刷新页面。

卸载：`plugin_manager` 的 `remove_bundle`，`target` 传 `dsh-graph-view`。

## 使用

1. 右侧栏引导页 → 「关系图谱」。
2. 首次使用点顶部仓库路径栏，填入 Obsidian 仓库的绝对路径（例如 `D:\阿里云盘同步盘\my_vault`），或点「浏览…」用系统目录选择器挑一个目录（选中即保存并重扫），或从「已注册的 Obsidian 仓库」里选一个，或点「使用工作区」用**当前会话目录**（会话没有 cwd 时该按钮为禁用状态，悬停有说明）。
3. 图里每个点是一篇 `.md`：拖节点可固定/释放，拖空白平移，滚轮缩放；单击看详情，双击打开预览。
4. 工具栏：搜索框过滤并高亮；「全局 / 局部」切换，局部模式可选深度 1/2；「未解析」显示不存在的链接目标，「孤立」显示零链接笔记；「附件」默认关闭（对齐 Obsidian `showAttachments:false`），关闭时 `![[…]]` 嵌入与图片/音频等附件目标不进入图谱，统计栏显示「附件 N 已隐藏」，勾选后恢复；「箭头」显示连线方向；标签下拉按标签过滤；「重新扫描」忽略缓存重扫。
5. 详情面板里点出链/入链跳到对应笔记，点标签 chips 直接过滤，点「打开预览」读正文。
6. 仓库里 `truncated` 为真时统计栏会显示「已截断」（超过 4000 文件或 32 MB）。

## 本机 HTTP 接口

前缀 `/plugins/dsh-graph-view`，所有请求显式带 `root`（绝对路径，且必须是存在的目录）；笔记路径被限制在 root 内（拒绝 `..`，realpath 校验，防符号链接逃逸）。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/info` | 插件名、版本、路由前缀、回退 root（Host 进程 `process.cwd()`，客户端只作展示回退）、扫描上限、Obsidian 配置路径 |
| GET | `/graph?root=&refresh=` | 扫描并返回 `{ root, nodes, links, unresolved, stats, truncated }`；`refresh=1` 绕过 5 秒缓存 |
| GET | `/note?root=&path=` | 读取单篇 `.md`（≤300 KB）：越界 403、非 md 400、不存在 404、过大 413；返回原始换行（CRLF 不改写） |
| GET | `/vaults` | 读 `%APPDATA%\obsidian\obsidian.json`，只返回目录真实存在的仓库；配置缺失/损坏返回空列表 |
| GET/POST | `/settings` | GET 读 `{ vaultRoot, showUnresolved, showOrphans, showArrows, showAttachments }` + 校验结果；POST 按字段校验后合并保存，非法类型返回 400 `invalid-settings`，未知字段忽略 |

> 安全：`/settings` 的 POST 必须证明同源。带 `Origin` 时它必须与服务器 origin（或请求 `Host`）同源，跨源、`Origin: null`、非 http(s) `Origin` 一律 403 `origin-rejected`；不带 `Origin` 时只接受 **DSH Desktop 的受信转发**——桌面壳把 `dsh-app://app` 渲染器的 API 调用代理到 Host 时会剥离 `Origin`，这类请求必须同时带有 Host 认证 cookie（`dsh-auth-*`）与「同源才能发出」的证明：插件自己的 `x-dsh-graph-view-csrf` 标记头，或 Chromium 的 `Sec-Fetch-Mode` + `Sec-Fetch-Dest`。裸 `curl`、跨站表单与 sandbox frame 仍然 403。GET 不要求 `Origin`。请求体上限 16 KiB（413）。

设置文件：`$DSH_HOME/plugin-data/dsh-graph-view/settings.json`（`DSH_HOME` 默认 `~/.dsh`），原子写入（临时文件 + rename）。`showAttachments` 默认 `false`，与 Obsidian 一致。四个显示开关由面板在切换后防抖 PATCH（只带变化字段），因此刷新后保持上次选择。

`/graph` 返回结构：

- `nodes: [{ id, title, folder, tags, degree, out, in }]`，`id` 是仓库相对路径（含 `.md`），稳定排序。
- `links: [{ source, target, kind }]`，`kind` 为 `'link'` 或 `'embed'`（嵌入）。
- `unresolved: [{ source, target, kind }]`；图谱里的幽灵节点 id 是 `?` + `target`。
- `stats: { notes, links, tags, files }` 与 `truncated`（超过 4000 文件 / 32 MB 时为 `true`，`notes` 可能少于 `files`）。

## 插件使用到的 DSH 扩展点

| 半边 | 内容 |
| --- | --- |
| Host | `index.js` + `lib/*`：`webServer` 上的同源图谱接口（`/plugins/dsh-graph-view/*`），只读扫描 |
| Client | `client.js`：`ctx.sidebarRightTabs.register({ id, kind, title, guide, keepMounted })` 注册标签类型；`sidebar.right.pane.tab` / `sidebar.right.pane.tab.title` 键控槽位挂载面板与标签标题；`ctx.locale` 注册中英字典 |

## 变更

- **0.1.1**：仓库路径新增「浏览…」按钮，调用 DSH Desktop 的目录选择服务（uiWorkspace.pickDirectory）挑任意 Obsidian 仓库；选择器不可用时按钮置灰、仍可手输或从已注册仓库下拉选择。目录选择服务为**可选获取**，不影响插件标签挂载。

## 已知限制（v1 未做）

- 不解析 `.canvas` 画布文件，不画 3D 图谱，不做图片缩略图、插件图谱、拖拽建链接。
- 只扫描 `.md`：附件（图片/PDF/音频等）**默认不显示**（`showAttachments:false`，对齐 Obsidian 默认）。关闭时 `![[image.png]]` 之类的嵌入既不产生连线也不产生幽灵节点，非 `.md` 的未解析目标同样隐藏，统计栏提示隐藏数量；打开工具栏「附件」后它们以灰色虚线幽灵节点出现。v1 也没有标签节点（`showTags`），不渲染真实的附件文件节点。
- 「浏览…」按钮依赖 DSH 客户端的 `uiWorkspace.pickDirectory()`（Desktop 原生目录对话框；服务或环境不支持时按钮禁用，手输路径与已注册仓库下拉仍可用）。该服务用可选方式获取，不进入硬 `inject`，缺失时不会影响标签挂载。
- CRLF 换行的 Markdown 在扫描前统一规范为 LF 解析（frontmatter `tags`、正文 `#tag`、`[[链接]]` 都按 LF 处理），但 `/note` 预览返回原文换行。
- 不支持 Obsidian 的颜色组合查询（`tag:` / `path:` / `file:`），颜色只按一级目录分组。
- 局部图谱用「全局 ↔ 局部」切换代替 Obsidian 的独立 `local graph` 视图。
- 布局是 O(n²) 斥力的近似实现：没有 Barnes-Hut、没有 `forceCollide(60)` 碰撞半径，也没有 WASM 模拟器 / SharedArrayBuffer / 视口裁剪；节点超过 1200 个时按度数截断只画最重要的一部分，8000 节点以上不保证流畅。
- 没有平移惯性、时间轴动画（`graph:animate`）、复制为图片、右键菜单。
- 缩放小于 0.5× 时节点文字会淡出（与 Obsidian 的 `textAlpha` 一致）；标签显示条件为 `zoom ≥ 1.15` 或 `degree ≥ 5` 或 hover/选中。
- 高亮淡化按帧缓动；无头测试直接校验缓动公式。

## 测试

四个命令，Node 直接运行，无构建、无三方依赖：

```bash
node scripts/check-files.mjs   # 仓库卫生：无 BOM、JSON 可解析、清单/入口/槽位/样式约束
node scripts/test-host.mjs     # 临时仓库 fixture：链接变体、代码围栏、标签、未解析、同名、上限、缓存、readNote、路由
node scripts/test-client.mjs   # 最小 React + Canvas 桩：注册、渲染、搜索、模式、详情、预览、设置、缩放/平移/拖拽、纯函数
node scripts/verify.mjs        # 依次跑上面三个并汇总计数，任一失败退出码非 0
```

`test-client.mjs` 的 canvas 桩会断言位图尺寸 = CSS 尺寸 × `devicePixelRatio`、容器 resize 后重设、DPR=2 时中心绘制仍落在位图内，并覆盖附件开关、开关防抖持久化（只 PATCH 变化字段 / 快速连点合并 / 失败静默 / 初始化按服务端）、会话 cwd 与「浏览…」目录选择（调用/取消/抛错/服务缺失禁用/与下拉和「使用工作区」并存）；`test-host.mjs` 覆盖 CRLF frontmatter、POST 的 Origin/DSH Desktop 转发判定、`/settings` 字段级校验（非法 400、未知字段忽略）与 `showAttachments` 默认值。

测试使用系统临时目录里的 fixture，不依赖本机 Obsidian 仓库路径。

## 开发约定

- 浏览器半禁止 `@deepseek-ai/*` 与第三方库；`require('react')` 是唯一依赖。
- 无构建：`client.js` 通过 `window.__ModuleLoader__.load({ id, factory(require) })` 自注册。
- 样式只用 `--dsw-alias-*` 变量；Canvas 颜色在运行时从这些变量读取，取不到时用内置回退。
- 新增行为先在 `__test` 暴露纯函数，再在 `scripts/test-*.mjs` 里覆盖。

## 许可证

MIT，见 [LICENSE](LICENSE)。

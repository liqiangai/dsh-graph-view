# Obsidian 关系图谱 REA 报告（1.15.1）

> 目的：为 `dsh-graph-view` 插件提供图谱行为的对齐依据。
> 目标版本：Obsidian **1.15.1**（2026-11-12 发布，`obsidianmd/obsidian-releases` 的 latest）。
> 结论：**REA 可行且成本低**——官方 release 直接提供 `obsidian-<ver>.asar.gz`（8.56 MB），无需下载 340 MB 安装包；解压后是 24.7 MB 的 app.asar（368 个文件），图谱实现全部在其中（`app.js` 3.3 MB + `sim.js` 17.8 KB + `lib/pixi.min.js`）。

## 1. 取样与校验

| 项 | 值 |
| --- | --- |
| 资产 | `obsidian-1.15.1.asar.gz`（8,562,390 B） |
| SHA-256 | `3F6808C14204063349D5A7A59B9F2F637958063FA85EEEBE767E13E06D314C0F` |
| 解压后 | `obsidian.asar` 24,715,194 B，368 个文件 |
| 关键文件 | `app.js` 3,365,654 B；`sim.js` 17,868 B；`lib/pixi.min.js` 487,134 B；`worker.js` 197,865 B（元数据缓存，**不是**图谱模拟） |
| 图谱视图 | `graph` 视图类 + `Graph3D`(?)/`local graph` 视图类；UI 文案在 `i18n/*.txt` |
| 资源 | 本地工作目录 `D:\workspace_ai\dsh-test\_rea\obsidian\`（asar、inventory、切片与探针脚本都在这里） |

方法：用 Node 直接解 gzip → 解析 ASAR header（header 长度在 offset 12，数据区 = 16 + headerSize + 对齐 1 字节）→ 按偏移取文件文本；再 grep 关键标识符与切片阅读。未启动 Obsidian、未执行其代码。

## 2. 架构（REA 证据）

- **渲染**：PixiJS **7.2.4**（`Cd("/lib/pixi.min.js?7.2.4")`，WebGL/canvas 精灵），节点是圆形贴图（基础半径 100px，按 `size/100 * nodeScale` 缩放），文字是 `PIXI.Text`（resolution=2）。证据：`app.js` @2106860–2111500。
- **布局**：独立 Web Worker `new Worker("/sim.js",{name:"Graph Worker"})`（证据 @2113800 附近），每帧（`kt = 1000/60` ms）跑一次 `simulate(...)`；优先用内嵌 **WASM**（`sim.wasm`，`i.simulate(0, n, links, alpha, centerStrength, linkStrength, linkDistance, repelStrength, 0.9, 0.5)`），无 WASM 时回退到打包的 **d3-force**（`forceX(.1) + forceY(.1) + forceLink(distance 250) + forceManyBody(-1000, distanceMin 30) + forceCollide(radius 60)`）。证据：`sim.js` 尾部 @15400–17868、@10000–10350。
- **渲染与模拟解耦**：worker 用 `SharedArrayBuffer`（可用时）或 transferable `ArrayBuffer` 回传坐标；渲染层按视口剔除（`viewport` 外节点不 init/渲染）与「最近 50 个待渲染节点」优先。

## 3. 图谱参数（对齐用）

### 3.1 力导向默认值
证据：`app.js` @2384895（`eEe={centerStrength:..., repelStrength:10, linkStrength:..., linkDistance:250}`）、@2385532（`repelStrength` 滑杆 0–20，实际下发 `r*r*r` 立方）、@2385268（center 0–1 直接）、@2385787（link 0–1 直接）、@2386047（distance 30–500）；`sim.js` @10000（`q=1,Et=.001,Ft=1-.001^(1/300),Z=.6,O=.1,V=1,$=250,J=-1000,vt=.5`）。

| 参数 | 默认 | 备注 |
| --- | --- | --- |
| centerStrength | 0.1 | 滑杆 0–1 |
| repelStrength | 10 | 滑杆 0–20，下发 `r^3`（即 10→1000），worker 内取负（`J=-r`） |
| linkStrength | 1 | 滑杆 0–1 |
| linkDistance | 250 | 滑杆 30–500 |
| velocityDecay | 0.6 | worker 固定 |
| alpha 衰减 | `1 - 0.001^(1/300)` ≈ 0.0222/帧 | 300 帧衰减到 0.001 |
| tick | 1000/60 ms | 约 60fps |
| 拖拽时 | `{alpha:0.3, alphaTarget:0.3}` + `forceNode:{id,x,y}` 固定（fx/fy） | 松开清空 fx/fy + `alphaTarget:0` |
| 初始布局 | `alpha:0.3` 重新模拟 | 数据变化时 |

### 3.2 节点尺寸与文字
- `getSize() = nodeSizeMultiplier * max(8, min(sqrt(weight+1)*3, 30))`（证据 @2109740）。**weight = 该节点出链+入链数**（含 tag/附件边）。
- 文字：`fontSize = 14 + size/4`，`wordWrapWidth: 300`，`anchor(0.5, 0)`（文字在节点下方），focused 节点文字再下移 15px（证据 @2107853、@2108354）。
- `nodeScale = sqrt(1/scale)`：放大视图时节点变大的速度慢于画布（证据 @2125615）。

### 3.3 颜色与颜色组
- 颜色全部来自主题 CSS 变量名（证据 @2106095）：`color-fill`、`color-fill-focused`、`color-fill-tag`、`color-fill-unresolved`、`color-fill-attachment`、`color-line`、`color-arrow`、`color-text`、`color-circle`、`color-fill-highlight`、`color-line-highlight`。
- 颜色组（color groups）：每条 = `{type, color, query}`；节点类型：`file`（默认）、`tag`、`unresolved`、`attachment`、`focused`。查询支持 `tag:`、`path:`、`file:`（`matchTag/matchFilename/matchFilepath`，证据 @1308119）。颜色按查询命中覆盖默认填充。
- 高亮：hover/选中节点时，非邻居节点淡出到 `0.2`，平滑系数 `0.9`（证据 @2105166：`C3=.2, ike=.9, bo=(o,t,e=.9)=>o*.9+t*.1`）。

### 3.4 连线
- 颜色 `color-line`；宽度 `2 * sqrt(lineSizeMultiplier) / scale`（证据 @2111463 附近 `i.scale.x=i.scale.y=2*Math.sqrt(r.fLineSizeMult)/r.scale`）；
- 箭头可选（`showArrow`，颜色 `color-arrow`），箭头尺寸随节点半径；连线在两端节点边缘之间（`C - M - I` 截断）。

### 3.5 缩放/平移/文字淡入
- 缩放范围 `[1/128, 8]`；滚轮因子 **1.5^(−deltaY/120)**（`J2e=1.5`，证据 @2105166）；缩放以光标为中心。
- 平移惯性：`eke=40`、`tke=800`（证据同上）。
- 文字透明度 `textAlpha = clamp(log2(scale) + 1 − textFadeMultiplier, 0, 1)`（证据 @2125675）；`textFadeMultiplier` 滑杆 −3…3（默认 0）。
- 渲染剔除：节点在视口外不渲染；文字仅在放大到阈值或选中时渲染（`v>.001` 且视口内）。

### 3.6 过滤与局部图谱
- 全局开关默认（证据 @2105740）：`showAttachments:false, hideUnresolved:false, showOrphans:true, showTags:false`。
- 局部图谱选项（同上）：`localFile`、`localJumps:1`、`localInterlinks:false`、`localForelinks:true`、`localBacklinks:true`。
- 局部子图算法（证据 @2126684 `function oN`）：从 `localFile` 起，根权重 30，按 `depth` 逐层扩散，每层权重递减 `30 - 30/depth`；`localForelinks` 沿出链、`localBacklinks` 沿入链，`localInterlinks` 额外保留层内互链；保留节点类型非 `tag`。
- 孤立节点：`showOrphans` 为 false 时移除（`ine()`）。

### 3.7 动画
- `graph:animate` 命令/按钮：`renderProgression()`，速度 `clamp(0.5 * sqrt(linkCount), 5, 100)`（证据 @2373796）。作用是让节点按链接数从 0 逐步出现（时间线动画）。

### 3.8 其他图谱交互（证据 @2106860–2116600）
- 单击节点 = 打开笔记 / 聚焦；右键 = 上下文菜单；拖拽节点 = 固定并重排；hover = 高亮邻居；`graph` 视图与 `local graph` 视图共用渲染器（`v1` 为局部图谱视图类）。
- 复制图谱为图片（`copyToClipboard` 渲染 canvas → PNG，证据 @2126684 前）。

## 4. 对 `dsh-graph-view` v1 的对齐建议

**采纳（成本低、手感差异明显）**
1. 节点半径改为 `max(8, min(sqrt(degree+1)*3, 30))`（我们初版是 `3+sqrt(deg)*1.8`，明显偏小）；
2. 文字 `fontSize = 14 + r/4`，选中节点文字下移 15px；
3. 力参数默认 `center 0.1 / link 1 / distance 250 / repel 1000`（滑杆 0–20 用立方映射），阻尼 0.6、alpha 按 300 帧衰减到 0.001、60fps；
4. 缩放范围 `[1/128, 8]`、滚轮 1.5 倍/格、`nodeScale = sqrt(1/scale)`、文字 `clamp(log2(scale)+1, 0, 1)` 淡入；
5. 连线宽 `2*sqrt(lineMult)/scale`，两端截断到节点边缘，箭头可选；
6. 高亮：非邻居淡化到 0.2；局部图谱默认深度 1、出链+入链、不保留层内互链；
7. 过滤默认：显示未解析、显示孤立节点、不显示附件/标签节点。

**暂缓（v1 不做）**
- 颜色组查询语法（`tag:/path:/file:`）——v1 用「按目录着色 + 标签过滤」即可；
- WASM 模拟器、SharedArrayBuffer 传输、视口/最近 50 节点优先渲染（89 篇笔记规模用不上）；
- 时间线动画（`renderProgression`）、图谱复制为图片、右键菜单、`local graph` 独立视图（v1 用全局/局部切换代替）；
- 标签节点（`showTags`）与附件节点（`showAttachments`）。

**平台差异**
- Obsidian 用 CSS 变量 `--color-fill` 等；我们映射到 DSH 主题 token（`--dsw-alias-*`），颜色数值会不同，但层级/透明度语义保持一致；
- 我们不需要 PixiJS：89–4000 节点用 Canvas 2D 足够，参数照搬即可获得接近的布局手感。

## 5. 证据索引

| 主题 | 位置 |
| --- | --- |
| 图谱视图入口/命令 `graph:animate` | `app.js` @2365xxx–2370xxx |
| graph 视图选项默认值 `nN` | `app.js` @2105740 |
| 力滑杆与默认值 `eEe`/`Jke` | `app.js` @2384895 / @2383448 |
| 节点尺寸 `getSize`、文字样式、渲染 | `app.js` @2107853、@2109740、@2108354 |
| 颜色变量名、颜色组 | `app.js` @2106095、@2105920 |
| 连线宽度/箭头 | `app.js` @2111463 |
| 缩放/平移/文字淡入 | `app.js` @2105166、@2125615 |
| 局部图谱 `oN()` | `app.js` @2126684 |
| 图谱数据构建 `tEe()`、过滤 | `app.js` @2386189 |
| 广播/worker 创建 `/sim.js` | `app.js` @2113800 附近 |
| 模拟器默认值与 WASM 调用 | `sim.js` @10000、@15900–16400、@16319 |
| 图形渲染库 | `app.js` @1780194（`/lib/pixi.min.js?7.2.4`） |

## 6. 限制与盲区

- 代码是 minified + 变量名重写；上述语义来自字符串、常量、调用参数与切片阅读，未做动态运行验证（未启动 Obsidian）。
- 版本绑定 **1.15.1**；后续版本参数可能变化，升级时重跑本报告脚本即可（脚本在 `_rea/obsidian/*.mjs`）。
- 颜色数值本身来自主题 CSS（light/dark 各一套），本报告只确认变量名与使用位置，未逐一取色。
- `sim.wasm` 内部实现未展开（与 d3-force 语义一致，参数已从调用处取得）。

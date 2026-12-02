# dsh-graph-view 0.1.0 修复复验报告（task-3 → task-4）

- 复验对象：`D:\workspace_ai\dsh-test\dsh-graph-view`（0.1.0，desktop profile `link:` 安装，宿主 `http://127.0.0.1:61601`，Host 已重载新 `lib/`）
- 复验时间：2026-12-02（Asia/Shanghai）
- 冻结基线：`client.js` sha256 = `c1ec4da92bcbe4dca6316c0e79580fb6a9c8b725c2885738bbaf95e9ba322007`
- 上一轮结论（修复前）：不通过，P0 画布空白（D3）、P1 附件幽灵节点（D1）、P2 CRLF tags（D2）、P3 ×3（D4/D5/D6）。本报告复验 task-3 的修复。

---

## 0. 结论

**6 项缺陷全部已修复并独立复验通过；0.1.0 可以进入 commit / 发布流程。** 关键 UI 证据已从真实 DSH 侧栏取得：修复前空白画布（`live-sidebar-graph-loaded.png`）→ 修复后节点/连线完整可见（`live-sidebar-graph-fixed.png`）。

| 项 | 结果 |
| --- | --- |
| 实现方四套件 | **27 / 110 / 145 / 282**，全 PASS（独立重跑一致） |
| 我的 HTTP 验收 | **56/56 PASS**（stats：87 笔记 / 126 链接 / **23 标签** / 32 未解析 / truncated false） |
| 我的对抗测试 | **76/76 PASS，0 已知缺陷**（在 task-4 的 65 项上新增 C15–C17：CRLF 原文、settings 字段校验、附件判定） |
| 实机 UI | 标签可打开；**画布已显示节点/连线/标签**；附件默认隐藏 32、打开后幽灵节点出现；仓库与「使用工作区」写入持久化 |
| 新发现 | **GAP-1（P3）**：工具栏开关（附件/未解析/孤立/箭头）不持久化到 `/settings`，仅 `vaultRoot` 持久化 → 刷新/重开面板后开关回到服务端保存值 |
| 残余 | R1 passive wheel 未实机确认；R2 桌面转发信任仅校验 cookie 前缀（本地可伪造）；R3 UIA 读不到实时 `canvas.width`（用截图+repro 替代）；R4 `![[note]]` 笔记嵌入边被附件开关一并隐藏（Obsidian 语义待对齐）；R5 4000 文件规模未压测 |

> GAP-1 不阻断本次 6 项修复的验收，但 task-4 第 3 条“从 UI 保存仓库/开关 → GET /settings 反映”中“仓库”通过、“开关”不通过，发布前请决定是否补（或写入发布说明为会话内状态）。

---

## 1. 冻结、基线与仓库状态

### 1.1 当前 SHA-256（复验时）

| 文件 | SHA-256 |
| --- | --- |
| `client.js`（冻结值，一致） | `c1ec4da92bcbe4dca6316c0e79580fb6a9c8b725c2885738bbaf95e9ba322007` |
| `index.js`（未变） | `9207492bcd3d49bcd9ac487dcf5f14114542ac93e6203f982f666c247b47548a` |
| `lib/graph.js` | `5902aa58c4a190acf0ca8863c4db1cd7b01aa518a6e79f0ddf13060c832897db` |
| `lib/routes.js` | `1fe2be9f76e179651094a6517f1c7d726542ef400b5d76bb3e9e6670d3178553` |
| `lib/settings.js` | `20f9520fe3ec72c1a5f66c60b9244a860819ceca150ec610c5388e53069131a9` |
| `package.json` | `5de1ecc24cd9c2c2102b57b5232a7762f71e3fbd2fc24af5bd6dc20083028e20`（新增 repository/homepage/bugs） |
| `README.md` | `98b344859c1801f4d5a0c041c56ad7d294c0c3ad0b7a12aad9d6a0b355e56278` |

### 1.2 Git

- 分支 `master`，**仍无任何 commit**；16 个文件 staged，其中 8 个为 `A`+`M`（README、client.js、lib/graph.js、lib/routes.js、lib/settings.js、package.json、scripts/test-client.mjs、scripts/test-host.mjs）。
- `docs/qa/` 未跟踪（本报告、测试、截图与日志都在这里）；本轮**未修改** `lib/`、`client.js`、`scripts/` 的任何实现内容，只写 `docs/qa/`。

### 1.3 四套件独立重跑

| 命令 | 实现方 | 独立重跑 |
| --- | --- | --- |
| `node scripts/check-files.mjs` | 27 | **27 pass / 0 fail** |
| `node scripts/test-host.mjs` | 110 | **110 pass / 0 fail** |
| `node scripts/test-client.mjs` | 145 | **145 pass / 0 fail** |
| `node scripts/verify.mjs` | 282 | **282 pass / 0 fail**（27+110+145） |

---

## 2. HTTP 复验（61601，56/56 PASS，日志 `docs/qa/http-acceptance-0.1.0.log`）

### 2.1 数据面

| 项 | 实测 |
| --- | --- |
| `GET /graph?root=<vault>&refresh=1` | `stats={notes:87, links:126, tags:23, files:87}`、`unresolved=32`、`truncated:false` |
| 标签 21→23 | 真实 vault 有 **20 个 CRLF 文件**；CRLF frontmatter 解析修复后多出 2 个标签（活数据，非回归；实测现为 23） |
| 冷扫描 / 缓存 | **176 ms**（refresh=1）/ **2.6 ms**（缓存命中，负载逐字节一致） |
| 未解析构成 | 30 jpg + 1 png + 1 mp3；`embed=31 / link=1`，全部为非 md 附件 |
| 5 条真实链接样本 | 中文路径、表格 `[[note\|alias]]`、`![[png]]` 未解析、重复 embed 去重、frontmatter tags 全部与预期一致 |
| 排序/一致性 | nodes / links / unresolved 稳定排序；nodes.length=stats.notes、links.length=stats.links |

### 2.2 Origin 矩阵（全部通过）

| 请求 | 结果 |
| --- | --- |
| 同源 `Origin: http://127.0.0.1:61601` | **200**（保存生效） |
| 跨源 Origin | **403 `origin-rejected`** |
| 无 Origin + 裸 HTTP | **403** |
| `Origin: null` | **403** |
| 非 http(s) Origin | **403** |
| 无 Origin + 伪造 `dsh-auth-*` cookie 但无渲染器元数据 | **403** |
| 无 Origin + 认证 cookie + `x-dsh-graph-view-csrf`（桌面转发形态） | **200**（仅此形态被信任） |
| 真实桌面 UI 保存仓库（Electron 转发，无 Origin） | **200 且持久化**（见 §3.3） |

### 2.3 `/settings` 校验与 `/note`

- 非法字段类型 → **400 `invalid-settings`**（`vaultRoot must be a string; showUnresolved must be a boolean; showArrows must be a boolean`），且**原值保持**；未知字段忽略；`showAttachments` 可写入；空 body 为 no-op；>16 KiB → 413。
- 方法契约：`POST /graph`、`DELETE /note`、`PUT /info`、`POST /vaults` → 405 + `Allow: GET`；`PUT /settings` → 405 + `Allow: GET, POST`。
- `/note`：正常/绝对内路径 200；`../`、`..\`、绝对外路径 403；非 md 400；不存在 404；空 path 400。
- **CRLF 预览原文**：真实 CRLF 笔记（`IP课/01/学浪销售额10万以上课程.md`）`GET /note` 200，返回文本仍含 `\r\n`（扫描归一化只发生在 Host 解析层）。

---

## 3. UI Automation 实机复验（关键）

### 3.1 方法

上一轮已确认外部浏览器打不开 Web UI（launch token 不落盘），本轮继续用 **Windows UI Automation** 直接操作真实 DSH 桌面窗口（进程 45556，标题「DSH 插件：obsidian功能插件 — DeepSeek Harness」）：

- 用 `SelectionItemPattern.Select()` 切换右侧栏 Tab；
- 用 `InvokePattern` / 鼠标点击 `dsh-gv-vault`、`应用`、`使用工作区` 等按钮；
- 用 `TogglePattern` 切换「附件」；
- 用 `System.Drawing.CopyFromScreen` 截取右侧栏区域；
- 读无障碍控件树中的统计文本与控件状态。

复验时渲染进程已是新 `client.js`（面板出现 `dsh-gv-attachments`「附件」复选框，旧版没有）。

### 3.2 画布：修复前空白 → 修复后可见

| 证据 | 说明 |
| --- | --- |
| `docs/qa/live-sidebar-graph-loaded.png` | **修复前**：统计 87/126/21，画布整块空白（30,315 B） |
| `docs/qa/live-sidebar-graph-fixed.png` | **修复后**：默认视图，节点/连线/标签完整显示，统计 `笔记 87 / 链接 126 / 标签 23 / 附件 32 已隐藏`，画布 1243×1273（CSS px，节点为正圆，说明位图与 CSS 同比例）；截图 279,938 B |
| `docs/qa/canvas-backing-store-fixed.html` + `canvas-backing-store-fixed.png`（+ 我独立重跑，字节一致 `28d9d241…`） | 真浏览器 repro：`bitmap = CSS 900×560 × DPR`、CSS box pinned、视口中心像素 `rgba(242,153,74,255)`、全位图 7293 个绘制像素，5/5 PASS |

静态：`client.js:1313-1360` 的 `devicePixelRatioOf/cssSizeOf/resizeBackingStore` 设置 `canvas.width = CSS×DPR`、`style.width/height` 固定 CSS 盒；`paint()` 每帧 `setTransform(dpr…)` 后仍用 CSS 像素绘制；`ResizeObserver`（回退 `window.resize`）跟随容器（`client.js:1362-1470`）。**D3 已修复并实机确认。**

### 3.3 附件开关与统计

| 操作 | 实测 |
| --- | --- |
| 默认（附件 unchecked） | `附件 state=Off`；统计 `笔记 87 / 链接 126 / 标签 23 / 附件 32 已隐藏`；无 jpg/png/mp3 幽灵节点（离线 `buildGraphView`：nodes=87、ghosts=0、hidden=32） |
| 勾选「附件」 | `state=On`；「附件 32 已隐藏」消失；画布出现 32 个灰色虚线幽灵节点（`live-sidebar-graph-attachments-on.png`，319,046 B）；离线同一管线：nodes=119、ghosts=32 |
| 再关闭 | 回到 87 节点/隐藏 32 |

### 3.4 设置持久化（桌面无 Origin 转发）

| 操作 | `GET /settings` |
| --- | --- |
| UI 点击已注册仓库 `liqiang_obsidan` | `vaultRoot="D:\阿里云盘同步盘\liqiang_obsidan"` ✅（证明桌面转发在真实 Renderer 中可用） |
| UI 点「使用工作区」 | `vaultRoot="D:\workspace_ai\dsh-test"` ✅ = **当前会话 cwd**（控件 HelpText 也显示该路径；Host 的 `defaultRoot` 仍是 profile 目录，仅作回退展示）→ **D5 修复成立** |
| UI 勾选「附件」为 On | `GET /settings.showAttachments` 仍为 **false** ❌ → **GAP-1**（见 §6）；同理未解析/孤立/箭头也不持久化 |

### 3.5 收尾

- 通过 UI 清空仓库并应用 → 面板回到「未选择仓库 / 还没有选择仓库」；「附件」关闭；选中 Tab 切回 `REPORT.md`（测试前状态）。
- 其后通过 HTTP 把 `/settings` 恢复为默认并删除运行期生成的 `settings.json` 与空的 `plugin-data/dsh-graph-view` 目录；最终 `GET /settings` 为默认值、settings 文件不存在。

---

## 4. 六项缺陷逐项复验

| ID | 原级别 | 修复位置 | 复验证据 | 结论 |
| --- | --- | --- | --- | --- |
| **D3** | P0 | `client.js:1313-1360`（DPR/尺寸）、`1362-1470`（paint/ResizeObserver） | 实机截图 `live-sidebar-graph-fixed.png` 画布可见；`canvas-backing-store-fixed` 真浏览器 5/5 PASS；旧 `live-sidebar-graph-loaded.png` 空白对照 | **已修复并实机复验** |
| **D1** | P1 | `client.js:344`（isAttachmentTarget）、`467`（withoutAttachments）、`492`（buildGraphView）；`settings.js:12`（showAttachments 默认 false） | 默认 87 节点/隐藏 32/无附件幽灵；打开附件 119 节点/32 幽灵；实机统计与截图一致；README 已同步 | **已修复并实机复验** |
| **D2** | P2 | `lib/graph.js:98`（normalizeLineEndings）+ `splitFrontmatter/parseFrontmatterTags/parseLinks/stripFencedBlocks` | 真实 vault 有 20 个 CRLF 文件，标签 21→23；C4/C15：CRLF frontmatter tag、正文 tag、链接均解析；`/note` 原文 CRLF 保留（真实 CRLF 笔记 200 且含 `\r\n`） | **已修复复验** |
| **D4** | P3 | `lib/routes.js:64-130`（hostOrigin/desktopForwardedRequest/requestAllowed）、`235`（requireSameOrigin） | Origin 矩阵 7 种形态全部符合（§2.2）；裸 POST/无 Origin/null/跨源全 403；真实桌面 UI 保存成功 | **已修复复验** |
| **D5** | P3 | `client.js:1624-1636`（槽位 sessionId/useSessions）、`1799-1803`（useWorkspace） | UI「使用工作区」HelpText=`D:\workspace_ai\dsh-test`；点击后 `settings.vaultRoot` 即会话 cwd；不可用时按钮禁用+提示 | **已修复并实机复验** |
| **D6** | P3 | `lib/settings.js:49`（validateSettingsPatch）、`lib/routes.js:298` | 非法类型 400 `invalid-settings` 且原值保留；合法 patch/未知字段/空 body 行为正确（HTTP 56 项内） | **已修复复验** |

> 修复前证据仍保留：`docs/qa/live-sidebar-graph-loaded.png`（空白画布）、`docs/qa/canvas-backing-store-repro.html/.png`（300×150 位图被拉伸的软件复现）。

---

## 5. 本轮测试与证据文件

| 文件 | 内容 | 结果 |
| --- | --- | --- |
| `docs/qa/http-acceptance-0.1.0.mjs` | 真实宿主 56 项：路由、stats 区间、缓存、真实链接样本、`/note` 全部边界（含真实 CRLF 预览）、Origin 矩阵、settings 往返/非法体/400 保留/桌面转发、405 | **56/56 PASS** |
| `docs/qa/adversarial-0.1.0.mjs` | 17 组（C1–C17）76 条断言：task-4 的 C1–C14 + 我新增 **C15 CRLF 扫描/readNote 原文**、**C16 settings 字段级校验/默认值**、**C17 附件目标判定** | **76/76 PASS，0 defect** |
| `docs/qa/http-acceptance-0.1.0.log` / `adversarial-0.1.0.log` | 两次运行的完整输出（含数字） | 证据 |
| `docs/qa/live-sidebar-graph-fixed.png` | 修复后实机：画布可见、87/126/23、附件 32 已隐藏 | 主证据 |
| `docs/qa/live-sidebar-graph-attachments-on.png` | 打开附件后：幽灵节点出现、隐藏计数消失 | 主证据 |
| `docs/qa/live-sidebar-graph.png` / `live-sidebar-graph-loaded.png` | 修复前：空状态 / 空白画布 | 对照 |
| `docs/qa/canvas-backing-store-fixed.html/.png` | 真浏览器 D3 复验（5/5 PASS，可重复） | 软件证据 |
| `docs/qa/canvas-backing-store-repro.html/.png` | 修复前 300×150 位图裁剪复现 | 历史对照 |
| `docs/qa/vault-graph-snapshot.json` | 修复后真实 `/graph` 快照（87 节点/126 链接/23 标签/32 未解析），供离线复算 | 数据 |

运行：

```bash
node scripts/verify.mjs
node docs/qa/http-acceptance-0.1.0.mjs   # 需 61601 在跑
node docs/qa/adversarial-0.1.0.mjs       # 离线 fixture
```

---

## 6. 残余 GAP 与风险

### GAP-1（P3）工具栏开关不持久化

- 复现：UI 勾选「附件」为 On → `GET /settings` 的 `showAttachments` 仍为 `false`；未解析/孤立/箭头同理。
- 根因：客户端只有保存仓库时 POST `/settings`，body 仅 `{ vaultRoot }`（`client.js:1764-1782`）；四个开关是 `useState` 本地状态，没有保存 effect。
- 影响：刷新页面/重开面板后开关回到服务端保存值；`/settings` API 虽已支持这四个字段，但 UI 不会写。task-4 第 3 条“仓库/开关 → GET /settings”中**仓库通过、开关不通过**。
- 建议：开关变更时做防抖 PATCH（或统一保存按钮），或明确写成“会话内状态”并在 README 标注。**不改变本次 6 项修复的验收结论。**

### R1（未实机确认）滚轮 `preventDefault` 的 passive 风险

`client.js` 的 `onWheel`（React 根节点 passive 委托）内 `preventDefault()` 可能无效并产生 Console 警告；尚无 DevTools 通道确认。建议真机滚轮观察。

### R2（低风险）桌面转发信任仅校验 cookie 前缀

`routes.js:76` 的 `hasAuthCookie` 只看 `dsh-auth-` 前缀；我用本地 HTTP 请求伪造 `Cookie: dsh-auth-forged=1` + `x-dsh-graph-view-csrf: 1`、无 Origin，得到 **200**。浏览器跨源仍被挡住（自定义头需 preflight、cookie `SameSite=Strict`、无 CORS），且本地进程本来就可用 Origin 头；属残余观察，非浏览器可利用漏洞。

### R3（方法学）UIA 读不到实时 `canvas.width/height`

实机只能证明“画布已绘制且节点为正圆、覆盖整个区域”，结合静态审计与真浏览器 repro 判定 D3 修复；如需 100% 数值确认，可在 DSH 窗口 `Ctrl+Shift+I` 执行 `document.querySelector('.dsh-gv-canvas').width/height`。

### R4（观察）`![[note]]` 笔记嵌入边被附件开关一并隐藏

`withoutAttachments` 会过滤所有 `kind:'embed'` 的**已解析**边（`client.js:467-489`），因此 `![[另一篇笔记]]` 在附件关闭时也不显示（fixture 复现：`links:[]`；打开后恢复）。Obsidian 的 `showAttachments` 通常只影响附件节点，笔记嵌入边语义待对齐；真实 vault 当前 0 条已解析 embed，影响为 0，但建议后续核对。另：边被过滤后节点 `degree` 仍按原始图计算，节点大小与可见边略有出入。

### R5（范围）容量与性能

87 篇/约 20 个 CRLF 文件的扫描 176 ms、缓存 2.6 ms；4000 文件/32 MB 上限与 1200 节点截断仍未在真实大仓库压测。

---

## 7. 安全与性能结论

- **安全**：路径包含/越界/symlink/非 md/300 KB 限制保持通过；POST 同源矩阵收紧为“Origin 或受信桌面转发”，裸客户端一律 403；`/settings` 字段级校验、400 不落库；请求体 16 KiB 上限。残余仅 R2（前缀信任）与本地任意绝对目录扫描（设计如此）。
- **性能**：真实 vault 冷扫 176 ms / 缓存 2.6 ms，满足日常；CRLF 归一化没有明显回退（同量级）。容量上限未压测。
- **可用性**：画布 P0 修复已实机确认；附件默认隐藏并提示隐藏数；「使用工作区」绑定会话 cwd；仅开关持久化为 GAP-1。

---

## 8. 保持原状声明

- 未修改 `lib/`、`client.js`、`index.js`、`package.json`、`scripts/` 的实现内容；本轮新增/修改仅 `docs/qa/`（测试、报告、截图、日志）。
- 未修改 `dsh-code-editor`；未 commit。
- 测试期间通过 UI 写入的 `vaultRoot`、开关状态已还原；`/settings` 最终为默认值，运行期生成的 `%USERPROFILE%\.dsh\plugin-data\dsh-graph-view\settings.json` 与空目录已删除；右侧栏 Tab 已切回 `REPORT.md`，面板回到「未选择仓库」。
- 未做整页刷新（因此当前窗口内仍保留本次操作后的空面板状态；下一次刷新会按已删除的设置文件读取默认值）。

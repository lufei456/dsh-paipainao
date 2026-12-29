# feat: add Google Antigravity plugin support, chat history toggle, and UI interaction fixes

## 概述（Summary）

在保持原有 DeepSeek Harness（DSH）插件 100% 兼容的前提下，本次 PR 为「拍拍脑」仓库新增 **Google Antigravity** 官方插件适配，并同步修复/增强双平台共享的交互与视觉体验：

1. **新增 Google Antigravity 插件适配（`antigravity/`）**：通过 MCP App 在 Antigravity 左侧边栏（`global`）与右侧辅助面板（`aux_pane`）注册「拍拍脑」入口，点开即可进入完整四季书房。
2. **交流模块自动调用 Gemini（免 API Key + 可选直连兜底）**：通过 Antigravity 官方插件 Sidecar 桥接复用本机已登录的 Gemini，同时在设置页提供可选 Gemini API Key 直连配置。
3. **设置模块新增「保存交流记录」开关**：支持使用者自主选择是否本地持久化保存交流记录（默认关闭，DSH 与 Antigravity 双平台同步生效）。
4. **多处界面与隔离环境问题修复**：
   - 修复首页底部任务输入框遮挡铅笔橡皮端的问题；
   - 修复按钮底边悬停时因 `transform: translateY()` 导致光标在手型与箭头之间闪烁跳变的问题；
   - 修复小脑袋及全部 SVG 轮廓热区在 Chromium/Electron（Linux/Mesa）下因双层 `drop-shadow` 产生的虚线/碎片外圈伪影；
   - 修复首页输入框聚焦默认黑框、左侧栏「交流」底色色差；
   - 修复 Antigravity 隔离 iframe 下原生 `confirm()` / `prompt()` / `location.reload()` 失效的问题。

---

## 改动详情（Changes）

### 1. Antigravity 插件与 MCP App（新增 `antigravity/`）

- **插件清单与入口**：
  - `antigravity/plugin.json`、`antigravity/mcp_config.json`、`antigravity/package.json`、`antigravity/assets/logo.png`：独立管理 Antigravity 插件元数据与依赖，不污染根目录 DSH 零依赖结构。
  - `antigravity/src/server.mjs`：基于 `@modelcontextprotocol/sdk` 注册 `ui://paipainao/app.html`（`text/html;profile=mcp-app`）、主入口工具 `open_paipainao`（声明 `com.google.antigravity/ui` 的 `global` 与 `aux_pane` 入口，`hideFloatingComposer: true`），以及 5 个仅限界面调用的 `visibility: ["app"]` 工具（`paipainao_get_config`、`paipainao_save_gemini_config`、`paipainao_chat`、`paipainao_load_state`、`paipainao_save_state`）。
- **大体积资源与 4K 正念视频适配**：
  - `antigravity/src/build-ag-ui.mjs`：将 `web/index.html`（38.11 MB）中 21 处内嵌 base64 图片/音频抽离为 17 个去重静态文件，生成约 **506.6 KB** 的 `antigravity/dist/app.html`（远低于 MCP App 10 MiB 上限），并用 `esbuild` 将 `@modelcontextprotocol/ext-apps` 桥接打包内联。
  - `antigravity/src/media.mjs`：启动仅绑定 `127.0.0.1` 随机端口、带随机 `/t/<token>/` 前缀的环回媒体服务，通过资源 CSP `resourceDomains` 仅放行该本机 origin，同时直接复用根目录 `web/media/` 的单文件与分片 `.part` 4K 视频 HTTP `Range 206` 流式播放。
- **Gemini 多通道自动调用**：
  - `antigravity/sidecars/gemini_bridge/sidecar.json` & `main.mjs`：官方插件 Sidecar，启动仅本机访问且带随机 token 鉴权的环回桥接服务（发现文件 `sidecar-bridge.json` 权限 `0600`），合法获取 Antigravity 会话环境以实现免 API Key 复用本地 Gemini。
  - `antigravity/src/gemini.mjs`：统一输入校验与提示词，按优先级自动调度：`GEMINI_API_KEY` REST 直连加速 → MCP `sampling/createMessage` → 官方 Sidecar 桥接（`ConversationService` 创建会话 → 兼容顶层/嵌套 `state.runState` 轮询 → 读取 `transcript.jsonl`/`transcript_full.jsonl` → `finally` 中自动 `DeleteConversation` 清理临时会话）→ 直接 `ConversationService`。密钥保存使用 `0600` 权限，接口仅返回脱敏 `apiKeyMasked`。
- **前端 MCP App 桥接与数据持久化**：
  - `antigravity/src/bridge.ts`：使用 `@modelcontextprotocol/ext-apps` 的 `App` 类挂载 `window.__PPN_HOST__`；持久化状态落盘到 `${PLUGIN_DATA}/state.json`（解决隔离 iframe 丢失 `localStorage` 的问题），采用 80 ms 防抖 + 串行 `inFlight` 写队列 + `visibilitychange(hidden)` / `pagehide` 自动刷盘，并转发 `http(s)` 外链到 `app.openLink`。
- **一键安装脚本**：
  - `antigravity/scripts/install.mjs`：安全软链到 `~/.gemini/config/plugins/paipainao`（目标存在且非本仓库时不覆盖）。

### 2. 公共前端功能增强与问题修复（双平台同步生效）

涉及文件：`web/index.html`、`tools/runtime-prefix.js`、`tools/chat-page.js`、`tools/send-ai.js`、`tools/settings-ai.js`、`tools/build-app.mjs`、`package.json`、`README.md`

- **宿主适配抽象（`window.__PPN_HOST__`）**：
  - DSH 环境下默认继续走同源 `fetch('api/config')`、`fetch('api/chat')` 与 `localStorage`，行为与界面文案保持不变。
  - Antigravity 环境下由 `bridge.ts` 预挂载适配器，交流页与设置页文案自动显示 `Antigravity · Gemini`，并在设置页「AI 学习伙伴」内渲染可选的直连模型与 Gemini API Key 配置表单（DSH 下不显示）。
- **设置页「保存交流记录」开关**：
  - `fresh()` 新增 `saveChat: false` 与 `chatHistory: []`（上限 200 条）。
  - 设置页新增「保存交流记录」复选框（默认关闭）；开启后实时同步对话并在关闭书房弹窗（`desk.onclose`）时保留、重开自动恢复；关闭时不保存新对话且关闭弹窗清空内存对话（不静默删除已有历史）；点击「清空对话」或「清空个人数据」时同步清空已保存历史。
- **UI / 交互修复**：
  - **首页画笔遮挡**：基于 `1586×992` 底图像素测量（铅笔 `21.56%..24.53%`，占位文字 `25.98%..41.93%`，分割线 `58.07%`），将 `#home #task` 由 `left:24%; width:32%` 调整为 `left:25.2%; width:31.5%`，并补充 `#home #task:focus{outline:2px solid #c99768;outline-offset:1px}` 消除默认黑框。
  - **按钮底边悬停光标跳变**：移除 `#buttons button:hover, #pat:hover, dialog button:hover`、`.card:hover`、`.action:hover`、`.method:hover` 上的 `transform: translateY(...)`（避免上移命中框导致高频进出循环），并限定按钮悬停效果仅作用于 `:enabled:hover`。
  - **小脑袋及 SVG 轮廓热区高亮伪影**：移除 `.outlined .edge` 的双层 `filter: drop-shadow(...)`，改为纯矢量三层叠加发光描边（`.glow` + `.glow2` + `.edge`），覆盖 `#brainPat`、`#deskBook`、`#deskNote`、`#tuner`、`#lamp`、`#mug` 全部轮廓热区，并将 `fill-rule="evenodd"` 同步到 `tuner` / `mug` 的全部路径层。
  - **左侧栏「交流」底色色差**：按底图像素采样将 `#home #talk` 背景由 `linear-gradient(100deg,#faefde,#fbefde)` 调整为 `linear-gradient(100deg,#fdeddd,#fdecdc)`。
  - **隔离 iframe 模态弹窗兼容**：新增书房风格 `<dialog id="ppnModal">` 封装的 `ppnConfirm()` / `ppnPrompt()`，替换全部 3 处原生 `confirm()`（删除便条、删除记录、清空数据）与 1 处 `prompt()`（设置下一步）；Antigravity 下「清空个人数据」改为原地重置状态与 UI，避免 `location.reload()` 中断 MCP 握手。

---

## 变更文件统计（File Summary）

- **修改（9 个文件）**：
  - `.gitignore`（补充 `*.tmp`、`*.deb`、`*.exe`、`拍拍脑-免安装体验版.html`、`antigravity/dist/`）
  - `README.md`（+18）
  - `package.json`（+4 / -1，新增 `build:ag`、`test:ag`、`install:ag`）
  - `tools/build-app.mjs`（+116 / -4）
  - `tools/runtime-prefix.js`（+142 / -13）
  - `tools/chat-page.js`（+14 / -5）
  - `tools/send-ai.js`（+15 / -8）
  - `tools/settings-ai.js`（+44 / -3）
  - `web/index.html`（同步应用以上全部补丁并通过 JS 语法校验）
- **新增**：
  - `docs/PR-antigravity-adaptation.md`（本说明文档）
  - `antigravity/plugin.json`、`antigravity/mcp_config.json`、`antigravity/package.json`、`antigravity/package-lock.json`
  - `antigravity/assets/logo.png`
  - `antigravity/src/{server.mjs,gemini.mjs,media.mjs,bridge.ts,build-ag-ui.mjs}`
  - `antigravity/sidecars/gemini_bridge/{sidecar.json,main.mjs}`
  - `antigravity/scripts/install.mjs`
  - `antigravity/test/antigravity.test.mjs`

> 说明：`antigravity/dist/` 已加入 `.gitignore`，拉取仓库后执行 `npm --prefix antigravity install && npm run build:ag && npm run install:ag` 即可本地构建并安装。

---

## 测试与验证（Verification）

### 自动化测试
```bash
npm run build:ag
npm test
npm run test:ag
```
- `npm run build:ag`：抽离 21 处内嵌资源为 17 个文件，生成 `antigravity/dist/app.html`（**506.6 KB** < 1 MiB），通过主脚本语法校验。
- `npm test`（DSH 原有回归套件）：**9/9 通过**（输入清洗、配置、流式对话、错误映射、鉴权 401/403、HEAD/ETag/304、4K 分片 Range 206、路由注册）。
- `npm run test:ag`（Antigravity 单元与 stdio E2E 套件）：**9/9 通过**，覆盖：
  - 构建产物体积与补丁完整性；
  - 环回媒体 token 隔离（404）、资产 200/304、分片视频 Range 206/416；
  - Gemini 输入校验、`transcript.jsonl` / `transcript_full.jsonl` 解析、ConversationService / REST API / MCP Sampling / Sidecar 桥接；
  - MCP Server stdio 端到端：`open_paipainao` 注册 `global` + `aux_pane`、5 个 `app-only` 工具、`paipainao_save_state` / `paipainao_load_state` 持久化、`paipainao_save_gemini_config` `0600` 权限与密钥脱敏；
  - 静态回归断言：禁止 `:hover` `translateY`、禁止 `drop-shadow`、禁止原生 `confirm`/`prompt`、包含 `left:25.2%` 与 `saveChat` 逻辑。

### 实机与浏览器验证
- **Antigravity 插件加载**：安装到 `~/.gemini/config/plugins/paipainao` 后，`GetAllPlugins` 与 `GetMcpServerStates` 确认插件 `disabled: false`、MCP 服务状态 `MCP_SERVER_STATUS_READY`，左侧边栏「拍拍脑」入口与书房界面正常打开。
- **免 Key 本地 Gemini 对话实测**：Sidecar 桥接就绪（`mode: "sidecar"`, `provider: "Antigravity Sidecar"`, `model: "flash"`），真实消息成功收到本机 Gemini 回复且临时会话自动清理。
- **浏览器视觉与交互检查（`1280×800`）**：
  - 首页底部铅笔橡皮端完整露出，聚焦输入框显示柔和暖木色轮廓；
  - 左侧栏「交流」底色与上下区域无缝融合；
  - 「便条 → 钉到板上」按钮底边 `rect.bottom - 1` 处停留 300 ms + 5 次连续采样（间隔 80 ms），位置偏移 `0 px`，`:hover` 与 `pointer` 光标无跳变；
  - 便条删除触发自定义 `#ppnModal` 对话框并成功删除；
  - 悬停小脑袋（`#brainPat`）白光轮廓平滑连续、无虚线碎片伪影；
  - 设置页「保存交流记录」开关默认未勾选；全程零控制台报错。

---

## 兼容性与安全说明（Compatibility & Security）

- **DSH 零破坏**：根目录 `index.js`、`client.js`、`cordis.patch.yml` 未做破坏性改动，DSH 全部 9 项测试全绿。
- **最小权限与隔离**：
  - 环回媒体服务仅监听 `127.0.0.1` 随机端口并校验随机 token；
  - `gemini-config.json` 与 `sidecar-bridge.json` 均以 `0600` 权限原子写入，接口不回传明文 API Key；
  - 不读取或绕过 Antigravity 私有进程或缓存，全部通过官方文档化机制实现。

---

## 提交前检查清单（Checklist）

- [x] `npm test` 全部通过（9/9）
- [x] `npm run build:ag && npm run test:ag` 全部通过（9/9）
- [x] 浏览器实测视觉与交互无回归、零控制台报错
- [x] `README.md` 已补充 Antigravity 安装与验证步骤
- [x] `.gitignore` 已忽略本地体验包/安装包（`拍拍脑-免安装体验版.html`、`*.deb`、`*.exe`）、临时文件（`*.tmp`）与构建产物（`antigravity/dist/`）

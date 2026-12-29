# dsh-paipainao · 拍拍脑的 DeepSeek Harness 侧栏插件

把「拍拍脑 · 我的书房」放进 DSH Web 的左侧栏。点击 **拍拍脑** 即进入完整的四季书房；交流页的 AI 直接使用 DSH 当前接入的模型与账号，不再单独填写 API 地址、模型或密钥。

## 安装

- 在 DSH 的插件市场 / 插件页搜索 `dsh-paipainao`（收录后可见）。
- 也可以把下面这个自定义索引源添加到 **插件 → 发现 → 索引源**：

```text
https://raw.githubusercontent.com/lufei456/dsh-paipainao/main/market/index.json
```

- 或直接安装固定 Git 提交：

```bash
dsh plugin --profile web add 'git+https://github.com/lufei456/dsh-paipainao.git'
```

仓库：https://github.com/lufei456/dsh-paipainao

## 已安装位置

- 插件源码：`/home/fat-dragon/文档/deepseek-harness/default-workspace/dsh-paipainao`
- DSH Web profile：`~/.dsh/profiles/web`
  - `package.json` 依赖：`dsh-paipainao: link:.../dsh-paipainao`
  - `dsh.profile.bundles` 已包含 `dsh-paipainao`

打开或刷新 `http://127.0.0.1:3080`，左侧栏会出现 **拍拍脑** 入口。入口图标取自拍拍脑软件图标 `拍拍脑/内测/Linux/icon.png`，以透明蒙版随侧栏深浅主题变色。

## AI 是怎么复用的

1. 页面里的聊天请求发到同源的 `POST /paipainao/api/chat`。
2. 宿主插件的 `index.js` 读取 `ctx.agentDefaultModel.currentSelection()`，也就是 DSH 当前设置的默认模型。
3. 通过 `ctx.llm.stream()` 调用 DSH 已配置的模型适配器（如 `deepseek-account`），不保存第二份密钥。
4. 设置页只显示当前模型状态；原拍拍脑里的 AI 配置教学与密钥输入已不再出现在界面中。

页面入口和视频同样先经过 DSH 的 `ctx.connection.requestRejection()` 鉴权，沿用现有浏览器会话，不新增公开端口；校验抛错时按拒绝处理。

## 离开面板后继续运行

拍拍脑的 iframe 不再挂载在会随 DSH 主面板卸载的 React 分支里，而是由插件页面内的常驻容器托管：

- 切到 DSH 对话、其他插件、设置或其他主面板时，iframe 只变为透明、不接收点击，**不销毁**。
- 专注计时、收音机/音乐、正念练习、当前打开的工具页和输入内容继续保留；回来时按主面板的实时矩形重新显示。
- 刷新 DSH 页面或退出 DSH 时，这个 iframe 才会结束。
- 音乐测试：播放「午后和弦」时切到 DSH 对话再切回，仍显示「播放中」；计时测试：专注从 `24:59` 切出约 8 秒后回到 `24:43`。
- 常驻层的 `z-index` 高于 DSH 的 `shell.overlay`，避免 DSH 透明浮层截获「返回」等点击。

## 内容与适配

- `web/index.html` 由原项目 `~/文档/拍拍脑/拍拍脑-第一版.html` 生成，保留原书房的全部交互与视觉。
- 四段 4K 正念影片不再嵌进 DOM，由插件路由以 `video/mp4` 支持 HTTP Range 按需读取。大于 48 MB 的影片以 `web/media/<id>/000.part…` 分片保存（每片 12 MB），路由按字节区间跨片连续输出，视频内容与 4K 规格不变；这样公共仓库的每次 Git 上传都保持在代理超时范围内。
- AI 的 `chatPage()`、`sendAI()` 和设置页 AI 卡片做了适配；其余原功能未改。
- 拍拍脑自己的数据仍保存在浏览器 `localStorage` 的 `paipainao.first.1` / `paipainao.motion.v1` 下。因为它现在运行在 `http://127.0.0.1:3080/paipainao/` 源下，原来的 `file://` 或独立桌面版记录不会自动迁移过来。

## 修改拍拍脑后重新生成

在拍拍脑源码目录里修改并构建，然后运行插件生成脚本：

```bash
cd "/home/fat-dragon/文档/拍拍脑"
node 首版/build.cjs
node 首版/验证文案.cjs

cd /home/fat-dragon/文档/deepseek-harness/default-workspace/dsh-paipainao
node tools/build-app.mjs
```

也可以直接：

```bash
node tools/build-app.mjs --rebuild
```

生成脚本会重新抽取四个影片文件、替换内嵌影片、应用 AI 适配并做脚本语法检查。如果原构建的匹配文本变了，脚本会报出具体缺失的标记，不会静默生成坏页面。

## 自检

```bash
cd /home/fat-dragon/文档/deepseek-harness/default-workspace/dsh-paipainao
npm test
```

测试覆盖：请求输入清洗、`ctx.llm.stream()` 调用参数、上游失败转为 502、未登录 401、页面 HEAD、视频 Range 与侧栏/主面板路由注册。

## 已手动验证

- 侧栏入口与侧栏选中态正常。
- 完整书房页面、交流页与设置页在 DSH iframe 中正常显示。
- 交流页显示的模型来自 DSH：`deepseek-flash (deepseek-account)`。
- 发出真实消息后收到模型回复，未使用拍拍脑自己的 API 配置。
- 正念练习能加载并播放 `media/bled.mp4`。
- 切到 DSH 对话后计时继续（`24:59` → `24:43`）；音乐切出后仍为「播放中」。
- 媒体 Range 返回 206；页面由 373 MB 缩到 38 MB。

## Antigravity 适配版

仓库同时提供 [`antigravity/`](./antigravity/) 目录，可将「拍拍脑」作为 MCP App 插件挂进 **Google Antigravity** 左侧边栏（`global`）与右侧辅助面板 `+` 菜单（`aux_pane`）：

- **自动调用 Gemini**：优先复用当前 Antigravity 登录的 Gemini（`ConversationService`，免 Key）；若配置了 `GEMINI_API_KEY` / `GOOGLE_API_KEY` 则自动切换为 Gemini REST API 直连加速。
- **体积与持久化适配**：构建脚本自动抽离 21 处内嵌静态资源并通过本机带随机 token 的环回服务提供（4K 正念视频直接复用 `web/media/` 支持 Range 206），`dist/app.html` 约 500 KB；书房数据与开启后的交流记录持久化到 `${PLUGIN_DATA}/state.json`。
- **保存交流记录开关**：设置页新增「保存交流记录」开关（默认关闭），DSH 与 Antigravity 均支持自主选择是否保存交流记录。
- **首页画笔修复**：调整 `#home #task` 为 `left:25.2%; width:31.5%`，消除输入框左边缘遮挡铅笔的问题。

安装与验证：

```bash
npm --prefix antigravity install
npm run build:ag
npm run test:ag
npm run install:ag
```

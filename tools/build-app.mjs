// 从用户原始「拍拍脑」构建产物生成插件用的页面：
//   - 四段 4K 正念视频从 HTML 内嵌 base64 改为 /paipainao/media/*.mp4（支持 Range）；
//   - 交流页的 AI 请求从自带 URL/模型/密钥改为 `/paipainao/api/chat`；
//   - 设置页说明 AI 由 DSH 提供；
//   - 保留拍拍脑其余交互、数据与视觉不变。
//
// 用法：
//   node tools/build-app.mjs            读取 拍拍脑-第一版.html（不存在时会先构建）
//   node tools/build-app.mjs --rebuild  先运行原项目的 首版/build.cjs

import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = resolve(HERE, '..')
const APP_ROOT = process.env.PPN_APP_ROOT || '/home/fat-dragon/文档/拍拍脑'
const SOURCE_HTML = process.env.PPN_SOURCE_HTML || join(APP_ROOT, '拍拍脑-第一版.html')
const OUT_WEB = join(PLUGIN_ROOT, 'web')
const OUT_MEDIA = join(OUT_WEB, 'media')
const OUT_HTML = join(OUT_WEB, 'index.html')
const FILMS = ['bled', 'pines', 'snow', 'aurora']

if (process.argv.includes('--rebuild') || !existsSync(SOURCE_HTML)) {
  console.log('→ 运行拍拍脑原构建脚本')
  const result = spawnSync(process.execPath, ['首版/build.cjs'], { cwd: APP_ROOT, stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status || 1)
}

if (!existsSync(SOURCE_HTML)) {
  console.error(`找不到原始构建产物：${SOURCE_HTML}\n可在拍拍脑项目目录运行 node 首版/build.cjs，或设置 PPN_SOURCE_HTML。`)
  process.exit(1)
}

function readSnippet(name) {
  return readFileSync(join(HERE, name), 'utf8').trim()
}

function mustReplaceRange(source, startMarker, endMarker, replacement, label) {
  const start = source.indexOf(startMarker)
  if (start < 0) throw new Error(`没有找到 ${label} 的起点：${startMarker}`)
  const end = source.indexOf(endMarker, start + startMarker.length)
  if (end < 0) throw new Error(`没有找到 ${label} 的终点：${endMarker}`)
  return source.slice(0, start) + replacement + source.slice(end)
}

console.log('→ 读取', SOURCE_HTML, `(${(statSync(SOURCE_HTML).size / 1048576).toFixed(1)} MB)`)
let html = readFileSync(SOURCE_HTML, 'utf8')

// 1) 移出四段 4K 视频，不再塞进 HTML 的 DOM。
for (const id of FILMS) {
  const marker = `<script type="application/octet-stream" id="film-${id}">`
  const start = html.indexOf(marker)
  if (start < 0) throw new Error(`找不到内嵌影片 film-${id}`)
  const close = html.indexOf('</script>', start)
  if (close < 0) throw new Error(`影片 film-${id} 的脚本没有闭合`)
  html = html.slice(0, start) + html.slice(close + '</script>'.length)
}

// 2) 视频地址改为同源的静态媒体文件。
html = mustReplaceRange(
  html,
  'function mediaURL(id){',
  'function mindfulness(){',
  "function mediaURL(id){return 'media/'+id+'.mp4'}\n",
  'mediaURL',
)

// 3) 交流页与发送逻辑：全部走 DSH 路由，不再读取拍拍脑里的 AI 配置。
html = mustReplaceRange(
  html,
  'function chatPage(){',
  'function clearChat(){',
  readSnippet('chat-page.js') + '\n',
  'chatPage',
)
html = mustReplaceRange(
  html,
  'async function sendAI(){',
  'function settings(){',
  readSnippet('send-ai.js') + '\n',
  'sendAI',
)

// 4) 设置页：原“保存 AI 设置”表单替换为 DSH 模型状态。
html = mustReplaceRange(
  html,
  ' const ai=paper(box)',
  ' const l=row(box)',
  readSnippet('settings-ai.js') + '\n',
  'AI 设置表单',
)

// 5) 在主脚本最前面注入 DSH 状态读取函数。
const scriptOpen = html.indexOf('<script>')
if (scriptOpen < 0) throw new Error('找不到主脚本')
const afterOpen = scriptOpen + '<script>'.length
html = html.slice(0, afterOpen) + '\n' + readSnippet('runtime-prefix.js') + '\n' + html.slice(afterOpen)

// 6) 主脚本末尾启动一次状态读取。
const scriptClose = html.indexOf('</script>', afterOpen)
if (scriptClose < 0) throw new Error('主脚本没有闭合')
html = html.slice(0, scriptClose) + '\nrefreshDshAI(false)\n' + html.slice(scriptClose)

// 语法检查：只解析，不执行。
{
  const js = html.slice(afterOpen, html.indexOf('</script>', afterOpen))
  try {
    new Function(js)
  } catch (error) {
    console.error('生成的页面脚本有语法错误：', error)
    process.exit(1)
  }
}
if (!html.includes("fetch('api/chat'") || !html.includes("fetch('api/config'")) {
  throw new Error('AI 路由补丁没有生效')
}

mkdirSync(OUT_MEDIA, { recursive: true })
const SPLIT_THRESHOLD = 48 * 1024 * 1024
const CHUNK_BYTES = 12 * 1024 * 1024
for (const id of FILMS) {
  const from = join(APP_ROOT, '首版/正念影像', `${id}.mp4`)
  const single = join(OUT_MEDIA, `${id}.mp4`)
  const parts = join(OUT_MEDIA, id)
  rmSync(single, { force: true })
  rmSync(parts, { recursive: true, force: true })
  const size = statSync(from).size
  if (size <= SPLIT_THRESHOLD) {
    copyFileSync(from, single)
    console.log(`→ 复制媒体 ${id}.mp4 (${(size / 1048576).toFixed(0)} MB)`)
    continue
  }
  // 大文件分成 12 MB 分片：浏览器仍拿连续的 video/mp4 字节流（宿主支持 Range）。
  // 这样公共仓库的单次 Git 上传请求保持在代理的超时范围内，视频保持原 4K 字节不变。
  mkdirSync(parts, { recursive: true })
  const fd = openSync(from, 'r')
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES)
  let index = 0
  try {
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null)
      if (read <= 0) break
      writeFileSync(join(parts, `${String(index).padStart(3, '0')}.part`), buffer.subarray(0, read))
      index += 1
    }
  } finally {
    closeSync(fd)
  }
  console.log(`→ 分片媒体 ${id}：${index} 片 / ${(size / 1048576).toFixed(0)} MB（保持原 4K）`)
}

const temporary = OUT_HTML + '.tmp'
writeFileSync(temporary, html)
renameSync(temporary, OUT_HTML)
console.log(`✓ 页面已生成：${OUT_HTML} (${(statSync(OUT_HTML).size / 1048576).toFixed(1)} MB)`)

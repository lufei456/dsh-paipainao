import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'

const HERE = dirname(fileURLToPath(import.meta.url))
const AG_ROOT = resolve(HERE, '..')
const REPO_ROOT = resolve(AG_ROOT, '..')
const SOURCE_HTML = process.env.PPN_SOURCE_WEB_HTML || join(REPO_ROOT, 'web', 'index.html')
const DIST_DIR = join(AG_ROOT, 'dist')
const ASSETS_DIR = join(DIST_DIR, 'assets')
const OUT_HTML = join(DIST_DIR, 'app.html')
const MEDIA_BASE_PLACEHOLDER = '__PPN_MEDIA_BASE__'

const MIME_TO_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'audio/mpeg': 'mp3',
  'image/webp': 'webp',
}

console.log(`→ 读取 ${SOURCE_HTML} (${(statSync(SOURCE_HTML).size / 1048576).toFixed(2)} MB)`)
let html = readFileSync(SOURCE_HTML, 'utf8')

// 1) 抽离所有内嵌 base64 图片与音频，避免超过 MCP App 10 MiB 资源上限。
rmSync(ASSETS_DIR, { recursive: true, force: true })
mkdirSync(ASSETS_DIR, { recursive: true })

const assetFiles = new Map()
const dataUriRe = /data:(image\/png|image\/jpeg|audio\/mpeg|image\/webp);base64,([A-Za-z0-9+/=]+)/g
let extractedCount = 0
html = html.replace(dataUriRe, (_match, mime, b64) => {
  const buf = Buffer.from(b64, 'base64')
  const hash = createHash('sha256').update(buf).digest('hex').slice(0, 12)
  const ext = MIME_TO_EXT[mime] || 'bin'
  const filename = `${hash}.${ext}`
  if (!assetFiles.has(filename)) {
    writeFileSync(join(ASSETS_DIR, filename), buf)
    assetFiles.set(filename, buf.length)
  }
  extractedCount += 1
  return `${MEDIA_BASE_PLACEHOLDER}/assets/${filename}`
})
console.log(`→ 抽离 ${extractedCount} 处内嵌资源为 ${assetFiles.size} 个独立文件`)

// 2) 将 4K 正念视频地址指向环回媒体服务。
const mediaMarker = "function mediaURL(id){return 'media/'+id+'.mp4'}"
if (!html.includes(mediaMarker)) {
  throw new Error(`找不到 mediaURL 定义：${mediaMarker}`)
}
html = html.replace(mediaMarker, `function mediaURL(id){return '${MEDIA_BASE_PLACEHOLDER}/media/'+id+'.mp4'}`)

// 3) 打包 @modelcontextprotocol/ext-apps 桥接脚本为单文件 IIFE，内联到主脚本之前。
const bundled = await esbuild.build({
  entryPoints: [join(HERE, 'bridge.ts')],
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2022',
  minify: true,
  legalComments: 'none',
})
const bridgeCode = bundled.outputFiles[0].text
const bridgeTag = `<script>${bridgeCode}</script>\n`

// Ensure valid HTML5 document wrapper & inject bridge script before main <script>
const mainScriptIdx = html.indexOf('<script>')
if (mainScriptIdx < 0) throw new Error('找不到主 <script> 标签')
html = html.slice(0, mainScriptIdx) + bridgeTag + html.slice(mainScriptIdx)

if (!/<!doctype html>/i.test(html.trimStart())) {
  html = '<!doctype html>\n<html lang="zh-CN">\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>\n<body>\n' + html + '\n</body>\n</html>\n'
}

// 4) 自检：语法校验 + 体积上限 + 关键修复存在性。
const afterBridge = html.indexOf('<script>', html.indexOf(bridgeTag) + bridgeTag.length)
const scriptClose = html.indexOf('</script>', afterBridge)
if (afterBridge < 0 || scriptClose < 0) throw new Error('无法定位主脚本范围')
const mainJs = html.slice(afterBridge + '<script>'.length, scriptClose)
new Function(mainJs)

if (html.includes('data:image/png;base64,') || html.includes('data:audio/mpeg;base64,')) {
  throw new Error('仍有未抽离的 PNG/MP3 base64 数据')
}
if (!html.includes('left:25.2%')) throw new Error('缺少首页画笔遮挡修复（left:25.2%）')
if (!html.includes('id="saveChat"')) throw new Error('缺少设置页保存交流记录开关（saveChat）')
if (!html.includes('__PPN_HOST__')) throw new Error('缺少宿主桥接引用（__PPN_HOST__）')

const htmlBytes = Buffer.byteLength(html, 'utf8')
if (htmlBytes >= 1024 * 1024) {
  throw new Error(`dist/app.html 过大：${(htmlBytes / 1048576).toFixed(2)} MiB（要求 < 1 MiB）`)
}

mkdirSync(DIST_DIR, { recursive: true })
const tmp = OUT_HTML + '.tmp'
writeFileSync(tmp, html, 'utf8')
renameSync(tmp, OUT_HTML)
console.log(`✓ Antigravity 页面已生成：${OUT_HTML} (${(htmlBytes / 1024).toFixed(1)} KB)`)

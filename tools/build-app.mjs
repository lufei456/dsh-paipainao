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

// 3) 交流页、发送逻辑、保存交流记录开关与宿主适配层：兼容 DSH 与 Antigravity。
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

// 4) 设置页：原“保存 AI 设置”表单替换为宿主模型状态，并补充“保存交流记录”开关。
html = mustReplaceRange(
  html,
  ' const ai=paper(box)',
  ' const l=row(box)',
  readSnippet('settings-ai.js') + '\n',
  'AI 设置表单',
)

// 4b) 修复首页任务输入框遮挡铅笔图标（底图铅笔在 x=342..389 / 1586 = 21.56%..24.53%）。
html = html.replace(
  '#home #task{position:absolute;left:24%;top:85.4%;width:32%;height:7.5%;border:none;background:#fff8ee;color:#563729;font:1.95cqw "Noto Sans CJK SC";padding-left:.3em;border-radius:.6em}',
  '#home #task{position:absolute;left:25.2%;top:85.4%;width:31.5%;height:7.5%;border:none;background:#fff8ee;color:#563729;font:1.95cqw "Noto Sans CJK SC";padding-left:.3em;border-radius:.6em}',
)

// 4b2) 修复悬停时 transform:translateY() 上移自身命中框导致按钮底边光标在手型与箭头之间闪烁跳变。
html = html.replace(
  '#buttons button:hover,#pat:hover,dialog button:hover{filter:brightness(1.04);transform:translateY(-2px)}',
  '#buttons button:enabled:hover,#pat:hover,dialog button:enabled:hover{filter:brightness(1.04)}',
)
html = html.replace(
  '.card:hover,.card:focus-visible{background:#fff0d2;border-color:#dfac62;transform:translateY(-2px);box-shadow:0 4px 10px #a65e2822}',
  '.card:hover,.card:focus-visible{background:#fff0d2;border-color:#dfac62;box-shadow:0 4px 10px #a65e2822}',
)
html = html.replace(
  '.action:hover{filter:brightness(1.04);transform:translateY(-2px)}',
  '.action:hover{filter:brightness(1.04)}',
)
html = html.replace(
  '.method:hover{background:#ffefdb;transform:translateY(-3px)}',
  '.method:hover{background:#ffefdb;box-shadow:0 4px 10px #a65e2822}',
)

// 4b3) 修复 SVG 轮廓热区双层 drop-shadow 虚线碎片伪影，改为纯矢量三层发光描边；同步修复输入框聚焦黑框与左侧「交流」底色色差。
html = html.replace(
  '.outlined .edge{pointer-events:all;cursor:pointer;fill:transparent;stroke:white;stroke-width:4;stroke-linejoin:round;opacity:0;filter:drop-shadow(0 0 3px #fff) drop-shadow(0 0 7px #fffc);transition:opacity .15s ease,stroke-width .12s ease}\n.outlined:is(:hover,:focus-visible,:active) .edge{opacity:1}\n.outlined:active .edge{stroke-width:6;transition:none}\nhtml[data-effects="off"] .outlined .edge{transition:none}',
  '.outlined .glow,.outlined .glow2{pointer-events:none;fill:none;stroke-linejoin:round;stroke-linecap:round;opacity:0;transition:opacity .15s ease}\n.outlined .glow{stroke:#ffffff5c;stroke-width:11}\n.outlined .glow2{stroke:#ffffff94;stroke-width:6.5}\n.outlined .edge{pointer-events:all;cursor:pointer;fill:transparent;stroke:#fff;stroke-width:3.2;stroke-linejoin:round;stroke-linecap:round;opacity:0;transition:opacity .15s ease,stroke-width .12s ease}\n.outlined:is(:hover,:focus-visible,:active) :is(.edge,.glow,.glow2){opacity:1}\n.outlined:active .edge{stroke-width:5;transition:none}\nhtml[data-effects="off"] .outlined :is(.edge,.glow,.glow2){transition:none}',
)
html = html.replace(
  "brain.classList.add('outlined')\nbrain.querySelector('path').classList.add('edge')",
  "brain.classList.add('outlined')\n{const bp=brain.querySelector('path');bp.classList.add('edge');for(const cls of ['glow','glow2']){const g=bp.cloneNode(false);g.setAttribute('class',cls);g.setAttribute('aria-hidden','true');bp.before(g)}}",
)
html = html.replace(
  'b.innerHTML=\'<svg aria-hidden="true" viewBox="0 0 \'+w+\' \'+h+\'" preserveAspectRatio="none">\'+art+\'<path class="edge" d="\'+outline+\'"/></svg>\'',
  'b.innerHTML=\'<svg aria-hidden="true" viewBox="0 0 \'+w+\' \'+h+\'" preserveAspectRatio="none">\'+art+\'<path class="glow" d="\'+outline+\'"/><path class="glow2" d="\'+outline+\'"/><path class="edge" d="\'+outline+\'"/></svg>\'',
)
html = html.replace(
  'b.innerHTML=`<svg aria-hidden="true" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path class="edge" style="stroke-width:2.8" d="${path}"/></svg>`',
  'b.innerHTML=`<svg aria-hidden="true" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><path class="glow" style="stroke-width:7.5" d="${path}"/><path class="glow2" style="stroke-width:4.5" d="${path}"/><path class="edge" style="stroke-width:2.4" d="${path}"/></svg>`',
)
html = html.replaceAll(
  ".querySelector('path').setAttribute('fill-rule','evenodd')",
  ".querySelectorAll('path').forEach(p=>p.setAttribute('fill-rule','evenodd'))",
)
html = html.replace(
  '#home #task{position:absolute;left:25.2%;top:85.4%;width:31.5%;height:7.5%;border:none;background:#fff8ee;color:#563729;font:1.95cqw "Noto Sans CJK SC";padding-left:.3em;border-radius:.6em}',
  '#home #task{position:absolute;left:25.2%;top:85.4%;width:31.5%;height:7.5%;border:none;background:#fff8ee;color:#563729;font:1.95cqw "Noto Sans CJK SC";padding-left:.3em;border-radius:.6em}\n#home #task:focus{outline:2px solid #c99768;outline-offset:1px}',
)
html = html.replace(
  '#home #talk{background:linear-gradient(100deg,#faefde,#fbefde);',
  '#home #talk{background:linear-gradient(100deg,#fdeddd,#fdecdc);',
)

// 4b4) 将原生 confirm()/prompt() 替换为兼容隔离 iframe 的自定义弹窗 ppnConfirm/ppnPrompt；Antigravity 清空数据原地重置不 reload。
html = html.replace(
  "function nextAfterWork(){const val=prompt('下次从哪里继续？',db.next);if(val!==null){setNext(val);notice('已保存下次起点')}}",
  "async function nextAfterWork(){const val=await ppnPrompt('下次从哪里继续？',db.next);if(val!==null){setNext(val);notice('已保存下次起点')}}",
)
html = html.replace(
  "add(line,'删除',()=>{if(confirm('删除这张便条？')){db.notes=db.notes.filter(x=>x!==a);save();draw()}})",
  "add(line,'删除',async()=>{if(await ppnConfirm('删除这张便条？')){db.notes=db.notes.filter(x=>x!==a);save();draw()}})",
)
html = html.replace(
  "add(l,'删除',()=>{if(confirm('删除这条记录？')){db.log=db.log.filter(x=>x!==a);save();openTool('回顾')}},'danger')",
  "add(l,'删除',async()=>{if(await ppnConfirm('删除这条记录？')){db.log=db.log.filter(x=>x!==a);save();openTool('回顾')}},'danger')",
)
html = html.replace(
  "if(!confirm('删除本浏览器里的任务、便条、记录和设置，并结束当前计时？此操作无法撤销。'))return",
  "if(!(await ppnConfirm('删除本地保存的任务、便条、记录和设置，并结束当前计时？此操作无法撤销。')))return",
)
html = html.replace(
  "clearChat();player.pause();clearing=true;db=fresh();state='home';try{Promise.resolve(ppnHost().clearState()).catch(()=>{})}catch{}try{localStorage.removeItem(dbKey);localStorage.removeItem('paipainao.motion.v1')}catch{notice('存储访问受限，未能确认清除。')}location.reload()",
  "clearChat(true);player.pause();clearing=true;const isRemote=Boolean(ppnHost().hasRemoteStorage);db=fresh();state='home';if(isRemote){try{await ppnHost().clearState()}catch{}try{localStorage.removeItem(dbKey);localStorage.removeItem('paipainao.motion.v1')}catch{}task.value='';refreshNext();mode=db.mode;goal=db.goal;breakMs=db.rest;$('#setup').textContent=fmt(goal)+' ⌄';player.volume=db.volume;clearing=false;desk.close();notice('已清空个人数据')}else{try{localStorage.removeItem(dbKey);localStorage.removeItem('paipainao.motion.v1')}catch{notice('存储访问受限，未能确认清除。')}location.reload()}",
)

// 4c) 持久化模型与设置页新增“保存交流记录”开关（默认关闭）。
html = html.replace(
  "const fresh=()=>({history:true,notes:[],log:[],task:'',next:'',mode:'down',goal:1500000,rest:300000,volume:.42,track:0,session:null,ai:false,url:'',model:'',chime:true})",
  "const fresh=()=>({history:true,notes:[],log:[],task:'',next:'',mode:'down',goal:1500000,rest:300000,volume:.42,track:0,session:null,ai:false,url:'',model:'',chime:true,saveChat:false,chatHistory:[]})",
)
html = html.replace(
  "function save(){try{localStorage.setItem(dbKey,JSON.stringify(db));return true}catch{notice('浏览器无法保存，请先导出数据。');return false}}",
  "function save(){const host=ppnHost();if(host.hasRemoteStorage){try{localStorage.setItem(dbKey,JSON.stringify(db))}catch{}Promise.resolve(host.saveState(db)).catch(()=>{});return true}try{localStorage.setItem(dbKey,JSON.stringify(db));return true}catch{notice('浏览器无法保存，请先导出数据。');return false}}",
)
html = html.replace(
  "function clearChat(){controller?.abort();controller=null;busy=false;draft='';chat=[]}",
  "function clearChat(alsoSaved=false){controller?.abort();controller=null;busy=false;draft='';chat=[];if(alsoSaved){db.chatHistory=[];save()}}",
)
html = html.replace(
  "desk.onclose=()=>{onLeave();onLeave=()=>{};clearChat();box.replaceChildren();tab=''}",
  "desk.onclose=()=>{onLeave();onLeave=()=>{};if(db.saveChat){controller?.abort();controller=null;busy=false}else{clearChat(false)};box.replaceChildren();tab=''}",
)
html = html.replace(
  '<label>保存新记录<input type="checkbox" id="history"></label><label>完成时提示音<input type="checkbox" id="chime"></label>',
  '<label>保存新记录<input type="checkbox" id="history"></label><label>保存交流记录<input type="checkbox" id="saveChat"></label><label>完成时提示音<input type="checkbox" id="chime"></label>',
)
html = html.replace(
  "for(const k of ['history','chime']){const x=$('#'+k);x.checked=db[k];x.onchange=()=>{db[k]=x.checked;if(!db.history){episode=null;lastRound=null};save()}}",
  "for(const k of ['history','chime','saveChat']){const x=$('#'+k);x.checked=Boolean(db[k]);x.onchange=()=>{db[k]=x.checked;if(k==='history'&&!db.history){episode=null;lastRound=null}if(k==='saveChat'&&db.saveChat&&chat.length)syncChatHistory();save()}}",
)
html = html.replace(
  "关闭记录后，已有记录仍可回顾。当前任务和便条独立保存在本浏览器。",
  "关闭记录后，已有记录仍可回顾。开启“保存交流记录”后，交流对话会随书房数据保存在本地；关闭后不再保存新对话。当前任务和便条独立保存。",
)

// 5) 在主脚本最前面注入宿主适配层与状态读取函数。
const scriptOpen = html.indexOf('<script>')
if (scriptOpen < 0) throw new Error('找不到主脚本')
const afterOpen = scriptOpen + '<script>'.length
html = html.slice(0, afterOpen) + '\n' + readSnippet('runtime-prefix.js') + '\n' + html.slice(afterOpen)

// 6) 主脚本末尾异步拉取远端持久化状态并读取模型状态。
const scriptClose = html.indexOf('</script>', afterOpen)
if (scriptClose < 0) throw new Error('主脚本没有闭合')
html = html.slice(0, scriptClose) + '\nhydrateHostState().finally(()=>refreshDshAI(false))\n' + html.slice(scriptClose)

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

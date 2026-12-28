// dsh-paipainao — 把「拍拍脑」书房挂进 DSH Web 的侧栏。
//
// 浏览器半边只负责一个全局面板和侧栏图标；本文件负责：
//   1. 在 /paipainao/ 提供拍拍脑的页面和四段正念视频（支持 Range）；
//   2. 让拍拍脑的 AI 对话走 ctx.llm.stream()，复用 DSH 已接入的模型服务；
//   3. 所有路由先经过 ctx.connection.requestRejection()，沿用 DSH 的 Host/Origin 与登录校验。

import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

export const name = 'dsh-paipainao'
export const inject = ['webServer', 'llm', 'agentDefaultModel', 'connection']

export const ROUTE_PREFIX = '/paipainao'
const WEB_ROOT = fileURLToPath(new URL('./web/', import.meta.url))
const FILMS = new Set(['bled', 'pines', 'snow', 'aurora'])
const INTENTS = new Set(['倾诉', '调整', '卡点', '排序', '目标'])
const MAX_BODY_BYTES = 96 * 1024
const MAX_HISTORY = 10
const MAX_MESSAGE_CHARS = 4000

/** 与拍拍脑原有的系统提示保持一致，只把模型调用改到 DSH。 */
function systemPrompt(intent) {
  return `你是拍拍脑里的学习伙伴。用简短自然的中文，先共情，避免评判。当前用途是${intent}。倾诉时先听，调整时最多问一两个问题再给两三个可执行选择，卡点只提示下一步，排序考虑期限和影响。不要诊断，不超过160字。`
}

function json(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(body)
}

function text(res, status, message) {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(message),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(message)
}

async function readJson(req) {
  let size = 0
  const parts = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) {
      const error = new Error('请求内容过长')
      error.status = 413
      throw error
    }
    parts.push(chunk)
  }
  if (size === 0) {
    const error = new Error('请求内容为空')
    error.status = 400
    throw error
  }
  try {
    const parsed = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object')
    return parsed
  } catch {
    const error = new Error('请求不是有效的 JSON')
    error.status = 400
    throw error
  }
}

/** 只接收拍拍脑聊天页允许的那几种角色与长度，避免把任意内容塞进模型请求。 */
export function normalizeChatRequest(body) {
  const intent = INTENTS.has(body?.intent) ? body.intent : '倾诉'
  if (!Array.isArray(body?.messages)) {
    const error = new Error('缺少 messages')
    error.status = 400
    throw error
  }
  const messages = []
  for (const item of body.messages.slice(-MAX_HISTORY)) {
    if (!item || (item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') {
      const error = new Error('messages 里有无效条目')
      error.status = 400
      throw error
    }
    const content = item.content.trim()
    if (!content) continue
    if (content.length > MAX_MESSAGE_CHARS) {
      const error = new Error('单条消息过长')
      error.status = 413
      throw error
    }
    messages.push({ role: item.role, content })
  }
  if (messages.length === 0 || messages.at(-1).role !== 'user') {
    const error = new Error('最后一条消息必须来自用户')
    error.status = 400
    throw error
  }
  return { intent, messages }
}

/** 请求只带请求级 user 输入；历史以文字记录注入，避免伪造 DSH 的持久消息身份。 */
export function promptFromHistory(messages) {
  const transcript = messages
    .map((message) => `${message.role === 'user' ? '用户' : '学习伙伴'}：${message.content}`)
    .join('\n\n')
  return `以下是拍拍脑里的最近对话，只用于理解上下文：\n\n${transcript}\n\n请回复最后一条用户消息。`
}

function publicFailure(error) {
  const code = error?.code || error?.failure?.code || ''
  const status = error?.status
  if (code === 'MISSING_CREDENTIAL' || code === 'INVALID_CREDENTIAL' || code === 'AUTH' || status === 401 || status === 403) {
    return 'DSH 模型认证未通过，请检查 DSH 的模型设置与登录状态'
  }
  if (code === 'RATE_LIMIT' || code === 'QUOTA' || code === 'ACCOUNT_QUOTA' || status === 429) {
    return 'DSH 模型服务当前繁忙或额度不足，请稍后再试'
  }
  if (code === 'NO_ADAPTER') return 'DSH 当前选中的模型服务尚未接入'
  if (code === 'CONTEXT_WINDOW_EXCEEDED') return '本次对话超出当前模型的上下文长度'
  const original = error?.failure?.message || error?.message
  return original ? String(original).slice(0, 300) : 'DSH 模型没有返回回复'
}

async function streamReply(ctx, payload, signal) {
  let selection
  try {
    selection = ctx.agentDefaultModel.currentSelection()
  } catch (error) {
    const failure = new Error('DSH 还没有可用的默认模型：' + publicFailure(error))
    failure.status = 503
    throw failure
  }
  const { provider, model, reasoningEffort } = selection || {}
  if (!provider || !model) {
    const failure = new Error('DSH 还没有可用的默认模型')
    failure.status = 503
    throw failure
  }

  let output = ''
  let terminal
  try {
    for await (const chunk of ctx.llm.stream({
      provider,
      model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      system: systemPrompt(payload.intent),
      messages: [{ role: 'user', content: [{ type: 'text', text: promptFromHistory(payload.messages) }] }],
      maxTokens: 900,
      temperature: 0.6,
      signal,
    })) {
      if (chunk.type === 'text-delta') output += chunk.text
      if (chunk.type === 'finish') terminal = chunk.reason
    }
  } catch (error) {
    const failure = new Error(publicFailure(error))
    failure.status = 502
    throw failure
  }

  if (terminal?.kind === 'aborted') {
    const failure = new Error('DSH 已中止本次回复')
    failure.status = 499
    throw failure
  }
  if (terminal?.kind === 'error') {
    const failure = new Error('DSH 回复失败：' + publicFailure({ failure: terminal.failure }))
    failure.status = 502
    throw failure
  }
  const reply = output.trim()
  if (!reply) {
    const failure = new Error('DSH 模型返回了空回复')
    failure.status = 502
    throw failure
  }
  return { reply: reply.slice(0, 6000), provider, model }
}

function parseRange(header, size) {
  if (!header) return null
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim())
  if (!match || (match[1] === '' && match[2] === '')) return 'invalid'
  let start
  let end
  if (match[1] === '') {
    const suffix = Number(match[2])
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid'
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(match[1])
    end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= size) return 'invalid'
  return { start, end }
}

async function serveFile(req, res, filePath, { contentType, cacheControl, allowRange = false } = {}) {
  let info
  try {
    info = await stat(filePath)
  } catch {
    text(res, 404, 'not found')
    return
  }
  if (!info.isFile()) {
    text(res, 404, 'not found')
    return
  }
  const source = {
    kind: 'file',
    path: filePath,
    size: info.size,
    etag: `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`,
  }
  await serveMedia(req, res, source, { contentType, cacheControl, allowRange })
}

/**
 * 4K 影片可以是一整个 mp4，也可以拆成 media/<id>/000.part…，以便通过
 * 有单次请求大小限制的 Git 代理上传。对浏览器始终是一个连续的 mp4 字节流。
 */
async function resolveMediaSource(mediaDir, id) {
  const single = join(mediaDir, `${id}.mp4`)
  try {
    const info = await stat(single)
    if (info.isFile()) {
      return {
        kind: 'file',
        path: single,
        size: info.size,
        etag: `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`,
      }
    }
  } catch {
    // 继续尝试分片目录
  }

  const dir = join(mediaDir, id)
  let names
  try {
    names = (await readdir(dir)).filter((name) => /^\d{3}\.part$/.test(name)).sort()
  } catch {
    return null
  }
  const chunks = []
  let offset = 0
  let newest = 0
  for (const name of names) {
    let info
    try {
      info = await stat(join(dir, name))
    } catch {
      return null
    }
    if (!info.isFile()) continue
    chunks.push({ path: join(dir, name), start: offset, size: info.size })
    offset += info.size
    newest = Math.max(newest, info.mtimeMs)
  }
  if (chunks.length === 0) return null
  return {
    kind: 'parts',
    chunks,
    size: offset,
    etag: `W/"parts-${offset.toString(16)}-${Math.floor(newest).toString(16)}"`,
  }
}

async function pipeChunks(res, chunks, start, end) {
  let current
  const stop = () => current?.destroy()
  res.on('close', stop)
  try {
    for (const chunk of chunks) {
      if (res.destroyed) return
      const from = Math.max(start, chunk.start)
      const to = Math.min(end, chunk.start + chunk.size - 1)
      if (from > to) continue
      await new Promise((resolve, reject) => {
        const stream = createReadStream(chunk.path, { start: from - chunk.start, end: to - chunk.start })
        current = stream
        stream.once('error', reject)
        stream.once('end', resolve)
        stream.once('close', resolve)
        stream.pipe(res, { end: false })
      })
    }
    if (!res.destroyed) res.end()
  } catch {
    if (!res.destroyed) res.destroy()
  } finally {
    res.off('close', stop)
  }
}

async function serveMedia(req, res, source, { contentType, cacheControl = 'public, max-age=86400', allowRange = true } = {}) {
  if (!source) {
    text(res, 404, 'not found')
    return
  }
  const headers = {
    'Content-Type': contentType,
    'Accept-Ranges': allowRange ? 'bytes' : 'none',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    ETag: source.etag,
  }
  let range = null
  if (allowRange && req.headers.range) {
    range = parseRange(req.headers.range, source.size)
    if (range === 'invalid') {
      res.writeHead(416, {
        'Content-Range': `bytes */${source.size}`,
        'Content-Length': '0',
        'Accept-Ranges': 'bytes',
      })
      res.end()
      return
    }
  } else if (req.headers['if-none-match'] === source.etag) {
    res.writeHead(304, { ETag: source.etag, 'Cache-Control': cacheControl })
    res.end()
    return
  }
  if (req.method === 'HEAD') {
    headers['Content-Length'] = source.size
    res.writeHead(200, headers)
    res.end()
    return
  }
  if (req.method !== 'GET') {
    res.writeHead(405, { Allow: 'GET, HEAD', 'Content-Length': '0' })
    res.end()
    return
  }
  const { start, end } = range || { start: 0, end: source.size - 1 }
  if (range) {
    headers['Content-Range'] = `bytes ${start}-${end}/${source.size}`
    headers['Content-Length'] = end - start + 1
    res.writeHead(206, headers)
  } else {
    headers['Content-Length'] = source.size
    res.writeHead(200, headers)
  }
  if (source.kind === 'file') {
    const stream = createReadStream(source.path, { start, end })
    res.on('close', () => stream.destroy())
    stream.on('error', () => {
      if (!res.destroyed) res.destroy()
    })
    stream.pipe(res)
    return
  }
  await pipeChunks(res, source.chunks, start, end)
}

function configPayload(ctx) {
  try {
    const selection = ctx.agentDefaultModel.currentSelection()
    if (!selection?.provider || !selection?.model) return { ready: false, message: 'DSH 还没有可用的默认模型' }
    return {
      ready: true,
      provider: selection.provider,
      model: selection.model,
      reasoningEffort: selection.reasoningEffort || null,
      app: '拍拍脑 · DSH 插件版',
    }
  } catch (error) {
    return { ready: false, message: 'DSH 模型配置尚未就绪：' + publicFailure(error) }
  }
}

/** 构建路由处理函数；导出给测试使用，正式运行时由 apply() 注册。 */
export function createPaipainaoHandler(ctx, { webRoot = WEB_ROOT } = {}) {
  const indexFile = join(webRoot, 'index.html')
  const mediaDir = join(webRoot, 'media')
  return async function handlePaipainao(req, res) {
    // 市场审查要求：webServer 路由用 requestRejection 接入宿主认证；
    // connection 不可用或校验抛错时直接拒绝，不退回本机地址判断。
    let rejection
    try {
      rejection = ctx.connection.requestRejection(req)
    } catch {
      rejection = 403
    }
    if (rejection) {
      text(res, rejection, rejection === 401 ? 'unauthorized' : 'forbidden')
      return
    }

    let url
    try {
      url = new URL(req.url || '/', 'http://localhost')
    } catch {
      text(res, 400, 'bad request')
      return
    }
    const pathname = decodeURIComponent(url.pathname)

    if (pathname === ROUTE_PREFIX) {
      res.writeHead(308, { Location: ROUTE_PREFIX + '/' + url.search, 'Content-Length': '0' })
      res.end()
      return
    }

    if (pathname === ROUTE_PREFIX + '/api/config') {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        json(res, 405, { ok: false, message: '只支持 GET' })
        return
      }
      json(res, 200, configPayload(ctx))
      return
    }

    if (pathname === ROUTE_PREFIX + '/api/chat') {
      if (req.method !== 'POST') {
        json(res, 405, { ok: false, message: '只支持 POST' })
        return
      }
      let payload
      try {
        payload = normalizeChatRequest(await readJson(req))
      } catch (error) {
        json(res, error.status || 400, { ok: false, message: error.message })
        return
      }

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 120_000)
      const abort = () => controller.abort()
      req.on('aborted', abort)
      res.on('close', () => {
        if (!res.writableEnded) controller.abort()
      })
      try {
        const result = await streamReply(ctx, payload, controller.signal)
        json(res, 200, { ok: true, ...result })
      } catch (error) {
        if (!res.destroyed) json(res, error.status || 502, { ok: false, message: error.message })
      } finally {
        clearTimeout(timer)
        req.off('aborted', abort)
      }
      return
    }

    if (pathname === ROUTE_PREFIX + '/' || pathname === ROUTE_PREFIX + '/index.html') {
      await serveFile(req, res, indexFile, {
        contentType: 'text/html; charset=utf-8',
        cacheControl: 'no-cache',
      })
      return
    }

    const media = /^\/paipainao\/media\/([a-z]+)\.mp4$/.exec(pathname)
    if (media && FILMS.has(media[1])) {
      const source = await resolveMediaSource(mediaDir, media[1])
      await serveMedia(req, res, source, {
        contentType: 'video/mp4',
        cacheControl: 'public, max-age=86400',
      })
      return
    }

    if (pathname === '/paipainao/favicon.ico') {
      res.writeHead(204, { 'Content-Length': '0' })
      res.end()
      return
    }

    text(res, 404, 'not found')
  }
}

export function apply(ctx) {
  const handler = createPaipainaoHandler(ctx)
  ctx.effect(
    () => ctx.webServer.register({ kind: 'prefix', path: ROUTE_PREFIX, handler }),
    'dsh-paipainao: /paipainao routes',
  )
}

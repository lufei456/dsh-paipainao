import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { extname, join } from 'node:path'

const FILMS = new Set(['bled', 'pines', 'snow', 'aurora'])
const ASSET_NAME_RE = /^[a-z0-9_-]+\.(png|jpg|jpeg|mp3|webp)$/i
const MIME_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp3': 'audio/mpeg',
  '.webp': 'image/webp',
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

function sendText(res, status, message) {
  if (res.writableEnded || res.destroyed) return
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(message),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(message)
}

async function resolveSingleFile(filePath) {
  let info
  try {
    info = await stat(filePath)
  } catch {
    return null
  }
  if (!info.isFile()) return null
  return {
    kind: 'file',
    path: filePath,
    size: info.size,
    etag: `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`,
  }
}

async function resolveMediaSource(mediaDir, id) {
  const single = await resolveSingleFile(join(mediaDir, `${id}.mp4`))
  if (single) return single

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

async function serveSource(req, res, source, contentType) {
  if (!source) {
    sendText(res, 404, 'not found')
    return
  }
  const cacheControl = 'public, max-age=86400'
  const headers = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    ETag: source.etag,
  }
  let range = null
  if (req.headers.range) {
    range = parseRange(req.headers.range, source.size)
    if (range === 'invalid') {
      res.writeHead(416, {
        'Content-Range': `bytes */${source.size}`,
        'Content-Length': '0',
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
      })
      res.end()
      return
    }
  } else if (req.headers['if-none-match'] === source.etag) {
    res.writeHead(304, { ETag: source.etag, 'Cache-Control': cacheControl, 'Access-Control-Allow-Origin': '*' })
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

export async function startMediaServer({ assetsDir, mediaDir, token = randomBytes(16).toString('hex') }) {
  const prefix = `/t/${token}`
  const server = createServer((req, res) => {
    ;(async () => {
      let url
      try {
        url = new URL(req.url || '/', 'http://127.0.0.1')
      } catch {
        sendText(res, 400, 'bad request')
        return
      }
      const pathname = decodeURIComponent(url.pathname)
      if (!pathname.startsWith(prefix + '/')) {
        sendText(res, 404, 'not found')
        return
      }
      const rel = pathname.slice(prefix.length)

      if (rel.startsWith('/assets/')) {
        const name = rel.slice('/assets/'.length)
        if (!ASSET_NAME_RE.test(name)) {
          sendText(res, 404, 'not found')
          return
        }
        const source = await resolveSingleFile(join(assetsDir, name))
        const mime = MIME_TYPES[extname(name).toLowerCase()] || 'application/octet-stream'
        await serveSource(req, res, source, mime)
        return
      }

      const mediaMatch = /^\/media\/([a-z]+)\.mp4$/.exec(rel)
      if (mediaMatch && FILMS.has(mediaMatch[1])) {
        const source = await resolveMediaSource(mediaDir, mediaMatch[1])
        await serveSource(req, res, source, 'video/mp4')
        return
      }

      sendText(res, 404, 'not found')
    })().catch(() => {
      sendText(res, 500, 'internal error')
    })
  })

  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  const origin = `http://127.0.0.1:${address.port}`
  return {
    origin,
    token,
    baseUrl: `${origin}${prefix}`,
    close: () =>
      new Promise((resolve) => {
        server.close(() => resolve())
      }),
  }
}

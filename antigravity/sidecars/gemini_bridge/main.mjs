import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createGeminiClient } from '../../src/gemini.mjs'

const execFileAsync = promisify(execFile)

const DATA_DIR = process.env.PLUGIN_DATA || process.env.PPN_DATA_DIR || join(homedir(), '.gemini', 'antigravity', 'plugin_data', 'paipainao')
mkdirSync(DATA_DIR, { recursive: true })
const BRIDGE_FILE = join(DATA_DIR, 'sidecar-bridge.json')

const hasLsEnv = Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN)
const hasAgentApiExe = Boolean(process.env.ANTIGRAVITY_AGENTAPI_EXE && existsSync(process.env.ANTIGRAVITY_AGENTAPI_EXE))
const agModel = String(process.env.PPN_AG_MODEL || 'flash').trim()

let hasAgentApiCli = false
try {
  await execFileAsync('which', ['agentapi'], { timeout: 3000 })
  hasAgentApiCli = true
} catch {}

const gemini = createGeminiClient({ dataDir: DATA_DIR, env: process.env })
const token = randomBytes(16).toString('hex')

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > 96 * 1024) {
        reject(new Error('请求体过大'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'))
      } catch {
        reject(new Error('无效的 JSON'))
      }
    })
    req.on('error', reject)
  })
}

function writeJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

const server = createServer((req, res) => {
  ;(async () => {
    const auth = String(req.headers['x-ppn-bridge-token'] || '')
    if (auth !== token) {
      writeJson(res, 403, { ok: false, message: 'forbidden' })
      return
    }
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (req.method === 'GET' && url.pathname === '/health') {
      writeJson(res, 200, {
        ok: true,
        available: hasLsEnv,
        hasLsEnv,
        hasAgentApiExe,
        hasAgentApiCli,
        provider: hasLsEnv ? 'Antigravity Sidecar' : '',
        model: hasLsEnv ? agModel : '',
      })
      return
    }
    if (req.method === 'POST' && url.pathname === '/chat') {
      if (!hasLsEnv) {
        writeJson(res, 503, { ok: false, message: 'Sidecar 未收到 Antigravity 会话环境变量' })
        return
      }
      const body = await readJson(req)
      const result = await gemini.chat(body)
      writeJson(res, 200, { ok: true, ...result })
      return
    }
    writeJson(res, 404, { ok: false, message: 'not found' })
  })().catch((err) => {
    writeJson(res, 500, { ok: false, message: err instanceof Error ? err.message : String(err) })
  })
})

await new Promise((resolve, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', resolve)
})

const port = server.address().port
const bridgeInfo = {
  at: new Date().toISOString(),
  url: `http://127.0.0.1:${port}`,
  token,
  pid: process.pid,
  hasLsEnv,
  hasAgentApiExe,
  hasAgentApiCli,
}
const tmp = BRIDGE_FILE + '.tmp'
writeFileSync(tmp, JSON.stringify(bridgeInfo, null, 2), { encoding: 'utf8', mode: 0o600 })
try {
  chmodSync(tmp, 0o600)
} catch {}
renameSync(tmp, BRIDGE_FILE)
try {
  chmodSync(BRIDGE_FILE, 0o600)
} catch {}

function shutdown() {
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 1000).unref()
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

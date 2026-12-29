import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { z } from 'zod'
import { createGeminiClient, createSidecarBridgeAdapter, saveGeminiConfig } from './gemini.mjs'
import { startMediaServer } from './media.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = resolve(HERE, '..')
const DIST_DIR = join(PLUGIN_ROOT, 'dist')
const ASSETS_DIR = join(DIST_DIR, 'assets')
const APP_HTML_PATH = process.env.PPN_AG_APP_HTML || join(DIST_DIR, 'app.html')
const APP_URI = 'ui://paipainao/app.html'
const MEDIA_BASE_PLACEHOLDER = '__PPN_MEDIA_BASE__'
const MAX_STATE_BYTES = 2 * 1024 * 1024

function parseDataDir(argv) {
  for (const arg of argv) {
    if (arg.startsWith('--data-dir=')) {
      const value = arg.slice('--data-dir='.length).trim()
      if (value) return value
    }
  }
  return process.env.PPN_DATA_DIR || join(homedir(), '.gemini', 'config', 'plugin-data', 'paipainao')
}

function resolveMediaDir() {
  const candidates = [
    process.env.PPN_MEDIA_DIR,
    resolve(PLUGIN_ROOT, '..', 'web', 'media'),
    resolve(PLUGIN_ROOT, 'media'),
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return candidates[0]
}

const dataDir = parseDataDir(process.argv.slice(2))
mkdirSync(dataDir, { recursive: true })
const stateFile = join(dataDir, 'state.json')
const mediaDir = resolveMediaDir()

function loadState() {
  if (!existsSync(stateFile)) return null
  try {
    const parsed = JSON.parse(readFileSync(stateFile, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
  } catch {
    return null
  }
}

function saveState(state) {
  if (state === null || state === undefined) {
    rmSync(stateFile, { force: true })
    return
  }
  if (typeof state !== 'object' || Array.isArray(state)) {
    throw new Error('state 必须是对象或 null')
  }
  const encoded = JSON.stringify(state)
  if (Buffer.byteLength(encoded, 'utf8') > MAX_STATE_BYTES) {
    throw new Error('书房数据超过 2 MiB 上限')
  }
  const tmp = stateFile + '.tmp'
  writeFileSync(tmp, encoded, 'utf8')
  renameSync(tmp, stateFile)
}

const media = await startMediaServer({ assetsDir: ASSETS_DIR, mediaDir })

const server = new McpServer({
  name: 'paipainao',
  version: '0.1.2',
})

const capabilitiesFile = join(dataDir, 'capabilities.json')
server.server.oninitialized = () => {
  try {
    const caps = server.server.getClientCapabilities() || {}
    const info = {
      at: new Date().toISOString(),
      clientVersion: server.server.getClientVersion() || null,
      capabilityKeys: Object.keys(caps),
      hasSampling: Boolean(caps.sampling),
      hasLsEnv: Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN),
      hasGeminiApiKeyEnv: Boolean(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY),
    }
    const tmp = capabilitiesFile + '.tmp'
    writeFileSync(tmp, JSON.stringify(info, null, 2), 'utf8')
    renameSync(tmp, capabilitiesFile)
  } catch {}
}

const samplingAdapter = {
  isSupported() {
    try {
      return Boolean(server.server.getClientCapabilities()?.sampling)
    } catch {
      return false
    }
  },
  async createMessage({ systemPrompt, messages, maxTokens, temperature }, signal) {
    const result = await server.server.createMessage(
      {
        systemPrompt,
        messages: messages.map((m) => ({
          role: m.role,
          content: { type: 'text', text: m.content },
        })),
        maxTokens: maxTokens || 900,
        temperature: typeof temperature === 'number' ? temperature : 0.6,
        modelPreferences: {
          hints: [{ name: 'gemini' }],
          speedPriority: 0.7,
        },
      },
      signal ? { signal } : undefined,
    )
    const content = result?.content
    let reply = ''
    if (Array.isArray(content)) {
      reply = content.map((b) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : '')).join('\n').trim()
    } else if (content?.type === 'text' && typeof content.text === 'string') {
      reply = content.text.trim()
    }
    return { reply, model: result?.model || 'gemini' }
  },
}

const bridgeAdapter = createSidecarBridgeAdapter({ dataDir })
const gemini = createGeminiClient({ dataDir, samplingAdapter, bridgeAdapter })

function renderAppHtml() {
  const raw = readFileSync(APP_HTML_PATH, 'utf8')
  return raw.replaceAll(MEDIA_BASE_PLACEHOLDER, media.baseUrl)
}

server.registerResource(
  'paipainao_app',
  APP_URI,
  {
    title: '拍拍脑 · 我的书房',
    description: '拍拍脑四季专注书房、便条、音乐、正念影像与学习伙伴界面。',
    mimeType: 'text/html;profile=mcp-app',
    _meta: {
      ui: {
        prefersBorder: false,
        csp: {
          resourceDomains: [media.origin],
        },
      },
    },
  },
  async () => ({
    contents: [
      {
        uri: APP_URI,
        mimeType: 'text/html;profile=mcp-app',
        text: renderAppHtml(),
        _meta: {
          ui: {
            prefersBorder: false,
            csp: {
              resourceDomains: [media.origin],
            },
          },
        },
      },
    ],
  }),
)

server.registerTool(
  'open_paipainao',
  {
    title: '拍拍脑',
    description: '打开「拍拍脑 · 我的书房」（专注计时、便条、音乐、正念影像与 Gemini 学习伙伴）。',
    inputSchema: {},
    _meta: {
      ui: {
        resourceUri: APP_URI,
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'global', title: '拍拍脑' },
          { type: 'aux_pane', title: '拍拍脑', hideFloatingComposer: true },
        ],
      },
    },
  },
  async () => ({
    content: [{ type: 'text', text: '已打开「拍拍脑 · 我的书房」。' }],
    structuredContent: {
      app: 'paipainao',
      gemini: gemini.getConfig(),
    },
  }),
)

server.registerTool(
  'paipainao_get_config',
  {
    title: '获取拍拍脑 Gemini 状态',
    description: '读取当前 Gemini 调用模式与模型可用状态（仅供拍拍脑界面调用）。',
    inputSchema: {},
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async () => {
    const config = await gemini.probeConfig()
    return {
      content: [{ type: 'text', text: JSON.stringify(config) }],
      structuredContent: config,
    }
  },
)

server.registerTool(
  'paipainao_save_gemini_config',
  {
    title: '保存拍拍脑 Gemini 配置',
    description: '在插件数据目录保存可选的 Gemini API Key 与模型设置（仅供拍拍脑界面调用）。',
    inputSchema: {
      apiKey: z.string().optional(),
      model: z.string().optional(),
      clearApiKey: z.boolean().optional(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async ({ apiKey, model, clearApiKey }) => {
    try {
      saveGeminiConfig(dataDir, { apiKey, model, clearApiKey })
      const config = await gemini.probeConfig()
      return {
        content: [{ type: 'text', text: JSON.stringify(config) }],
        structuredContent: config,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        isError: true,
        content: [{ type: 'text', text: message }],
        structuredContent: { ok: false, message },
      }
    }
  },
)

server.registerTool(
  'paipainao_chat',
  {
    title: '拍拍脑 Gemini 对话',
    description: '向 Gemini 学习伙伴发送对话消息（仅供拍拍脑界面调用）。',
    inputSchema: {
      intent: z.enum(['倾诉', '调整', '卡点', '排序', '目标']).optional(),
      messages: z.array(
        z.object({
          role: z.enum(['user', 'assistant']),
          content: z.string(),
        }),
      ),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async ({ intent, messages }) => {
    try {
      const result = await gemini.chat({ intent: intent || '倾诉', messages })
      const payload = { ok: true, ...result }
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        structuredContent: payload,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        isError: true,
        content: [{ type: 'text', text: message }],
        structuredContent: { ok: false, message },
      }
    }
  },
)

server.registerTool(
  'paipainao_load_state',
  {
    title: '读取拍拍脑持久化数据',
    description: '从插件数据目录读取书房设置、便条、记录与交流历史（仅供拍拍脑界面调用）。',
    inputSchema: {},
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async () => {
    const state = loadState()
    const payload = { ok: true, state }
    return {
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      structuredContent: payload,
    }
  },
)

server.registerTool(
  'paipainao_save_state',
  {
    title: '保存拍拍脑持久化数据',
    description: '保存或清空书房设置、便条、记录与交流历史（仅供拍拍脑界面调用）。',
    inputSchema: {
      state: z.record(z.unknown()).nullable(),
    },
    _meta: {
      ui: { visibility: ['app'] },
    },
  },
  async ({ state }) => {
    try {
      saveState(state)
      const payload = { ok: true }
      return {
        content: [{ type: 'text', text: JSON.stringify(payload) }],
        structuredContent: payload,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        isError: true,
        content: [{ type: 'text', text: message }],
        structuredContent: { ok: false, message },
      }
    }
  },
)

let closed = false
async function shutdown() {
  if (closed) return
  closed = true
  await media.close().catch(() => {})
  process.exit(0)
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
process.stdin.on('close', shutdown)

const transport = new StdioServerTransport()
await server.connect(transport)

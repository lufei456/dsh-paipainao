import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps'

interface ToolResultLike {
  isError?: boolean
  structuredContent?: Record<string, unknown>
  content?: Array<{ type?: string; text?: string }>
}

function parseStructured(result: ToolResultLike): Record<string, unknown> {
  if (result?.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent
  }
  const text = result?.content?.find((item) => item?.type === 'text' && typeof item.text === 'string')?.text
  if (text) {
    try {
      const parsed = JSON.parse(text)
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>
    } catch {}
  }
  return {}
}

function extractError(result: ToolResultLike, fallback: string): string {
  const data = parseStructured(result)
  if (typeof data.message === 'string' && data.message.trim()) return data.message
  const text = result?.content?.find((item) => item?.type === 'text' && typeof item.text === 'string')?.text
  return text?.trim() || fallback
}

const app = new App({ name: '拍拍脑', version: '0.1.2' }, {})

// Register handlers before connect() so no initial host notifications are missed.
app.ontoolinput = () => {}
app.ontoolresult = () => {}
app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme)
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables)
}

const connectPromise = app
  .connect()
  .then(() => {
    const ctx = app.getHostContext()
    if (ctx?.theme) applyDocumentTheme(ctx.theme)
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables)
  })
  .catch((error) => {
    console.warn('MCP App connect failed:', error)
    throw error
  })

let saveTimer: ReturnType<typeof setTimeout> | null = null
let pendingState: unknown = undefined
let saveInFlight = false

async function flushSave(): Promise<void> {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
  }
  if (saveInFlight || pendingState === undefined) return
  saveInFlight = true
  try {
    await connectPromise
    while (pendingState !== undefined) {
      const snapshot = pendingState
      pendingState = undefined
      await app.callServerTool({
        name: 'paipainao_save_state',
        arguments: { state: snapshot },
      })
    }
  } finally {
    saveInFlight = false
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    flushSave().catch((err) => console.warn('flushSave on hidden failed:', err))
  }
})
window.addEventListener('pagehide', () => {
  flushSave().catch((err) => console.warn('flushSave on pagehide failed:', err))
})
document.addEventListener('click', (event) => {
  const target = event.target as HTMLElement | null
  const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null
  if (!anchor) return
  const href = anchor.getAttribute('href') || ''
  if (!/^https?:\/\//i.test(href)) return
  if (!app.getHostCapabilities()?.openLinks) return
  event.preventDefault()
  app.openLink({ url: anchor.href }).catch(() => {})
})

const host = {
  hasRemoteStorage: true,
  supportsGeminiConfig: true,
  hostLabel: 'Antigravity · Gemini',
  async getConfig() {
    await connectPromise
    const result = (await app.callServerTool({
      name: 'paipainao_get_config',
      arguments: {},
    })) as ToolResultLike
    const data = parseStructured(result)
    if (result?.isError) {
      throw new Error(extractError(result, 'Gemini 暂不可用'))
    }
    return data
  },
  async saveGeminiConfig(cfg: { apiKey?: string; model?: string; clearApiKey?: boolean }) {
    await connectPromise
    const result = (await app.callServerTool({
      name: 'paipainao_save_gemini_config',
      arguments: cfg,
    })) as ToolResultLike
    const data = parseStructured(result)
    if (result?.isError) {
      throw new Error(extractError(result, '保存 Gemini 配置失败'))
    }
    return data
  },
  async chat(payload: { intent: string; messages: Array<{ role: string; content: string }> }) {
    await connectPromise
    const result = (await app.callServerTool({
      name: 'paipainao_chat',
      arguments: payload,
    })) as ToolResultLike
    const data = parseStructured(result)
    if (result?.isError || !data.ok) {
      throw new Error(extractError(result, 'Gemini 调用失败'))
    }
    return data
  },
  async loadState() {
    await connectPromise
    const result = (await app.callServerTool({
      name: 'paipainao_load_state',
      arguments: {},
    })) as ToolResultLike
    if (result?.isError) return null
    const data = parseStructured(result)
    return data.state ?? null
  },
  async saveState(state: unknown) {
    pendingState = state
    if (saveTimer) clearTimeout(saveTimer)
    saveTimer = setTimeout(() => {
      flushSave().catch((err) => console.warn('saveState failed:', err))
    }, 80)
  },
  async clearState() {
    if (saveTimer) {
      clearTimeout(saveTimer)
      saveTimer = null
    }
    pendingState = undefined
    await connectPromise
    await app.callServerTool({
      name: 'paipainao_save_state',
      arguments: { state: null },
    })
  },
}

;(window as unknown as Record<string, unknown>).__PPN_HOST__ = host
;(window as unknown as Record<string, unknown>).__PPN_MCP_APP__ = app

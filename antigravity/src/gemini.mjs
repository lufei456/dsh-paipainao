import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const INTENTS = new Set(['倾诉', '调整', '卡点', '排序', '目标'])
const MAX_HISTORY = 10
const MAX_MESSAGE_CHARS = 4000
const DEFAULT_REST_MODEL = 'gemini-2.5-flash'
const DEFAULT_AG_MODEL = 'flash'

export function maskApiKey(key) {
  const s = String(key || '').trim()
  if (!s) return ''
  if (s.length <= 8) return '****'
  return `${s.slice(0, 4)}...${s.slice(-4)}`
}

export function saveGeminiConfig(dataDir, { apiKey, model, clearApiKey } = {}) {
  if (!dataDir) throw new Error('缺少数据目录')
  mkdirSync(dataDir, { recursive: true })
  const file = join(dataDir, 'gemini-config.json')
  const current = readOptionalConfigFile(dataDir)
  const next = { ...current }
  if (clearApiKey) {
    delete next.apiKey
  } else if (typeof apiKey === 'string' && apiKey.trim()) {
    next.apiKey = apiKey.trim()
  }
  if (typeof model === 'string' && model.trim()) {
    next.model = model.trim()
  }
  const tmp = file + '.tmp'
  writeFileSync(tmp, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 })
  try {
    chmodSync(tmp, 0o600)
  } catch {}
  renameSync(tmp, file)
  try {
    chmodSync(file, 0o600)
  } catch {}
  return next
}

export function systemPrompt(intent) {
  return `你是拍拍脑里的学习伙伴。用简短自然的中文，先共情，避免评判。当前用途是${intent}。倾诉时先听，调整时最多问一两个问题再给两三个可执行选择，卡点只提示下一步，排序考虑期限和影响。不要诊断，不超过160字。`
}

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

export function promptFromHistory(messages) {
  const transcript = messages
    .map((message) => `${message.role === 'user' ? '用户' : '学习伙伴'}：${message.content}`)
    .join('\n\n')
  return `以下是拍拍脑里的最近对话，只用于理解上下文：\n\n${transcript}\n\n请回复最后一条用户消息。`
}

export function buildConversationPrompt(intent, messages) {
  return [
    systemPrompt(intent),
    '重要要求：这是一次纯文字陪伴对话。不要调用任何工具、不要读写任何文件、不要执行任何命令，直接输出给用户的简短中文回复。',
    promptFromHistory(messages),
  ].join('\n\n')
}

export function extractReplyFromTranscript(jsonlText, fullJsonlText = '') {
  const lines = String(jsonlText || '').split('\n').filter(Boolean)
  let reply = ''
  let model = ''
  let targetStep = null
  let contentTruncated = false

  for (const line of lines) {
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const hasToolCalls = Array.isArray(entry?.tool_calls) ? entry.tool_calls.length > 0 : Boolean(entry?.tool_calls)
    if (entry?.type === 'PLANNER_RESPONSE' && !hasToolCalls && typeof entry.content === 'string' && entry.content.trim()) {
      reply = entry.content.trim()
      model = entry.model || model
      targetStep = entry.step_index
      contentTruncated = Array.isArray(entry.truncated_fields) && entry.truncated_fields.includes('content')
    }
  }

  if (contentTruncated && fullJsonlText) {
    for (const line of String(fullJsonlText).split('\n').filter(Boolean)) {
      let entry
      try {
        entry = JSON.parse(line)
      } catch {
        continue
      }
      if (entry?.step_index === targetStep && typeof entry.content === 'string' && entry.content.trim()) {
        reply = entry.content.trim()
        model = entry.model || model
        break
      }
    }
  }

  return { reply, model }
}

function readOptionalConfigFile(dataDir) {
  if (!dataDir) return {}
  const file = join(dataDir, 'gemini-config.json')
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function createSidecarBridgeAdapter({ dataDir = '', fetchImpl = globalThis.fetch } = {}) {
  let state = { available: false, url: '', token: '', provider: '', model: '' }

  async function refresh() {
    if (!dataDir) {
      state = { available: false, url: '', token: '', provider: '', model: '' }
      return state
    }
    const bridgeFile = join(dataDir, 'sidecar-bridge.json')
    if (!existsSync(bridgeFile)) {
      state = { available: false, url: '', token: '', provider: '', model: '' }
      return state
    }
    let info
    try {
      info = JSON.parse(readFileSync(bridgeFile, 'utf8'))
    } catch {
      state = { available: false, url: '', token: '', provider: '', model: '' }
      return state
    }
    if (!info?.url || !info?.token || !info?.hasLsEnv) {
      state = { available: false, url: '', token: '', provider: '', model: '' }
      return state
    }
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 1500)
      try {
        const resp = await fetchImpl(`${info.url}/health`, {
          method: 'GET',
          signal: controller.signal,
          headers: { 'x-ppn-bridge-token': info.token },
        })
        if (!resp.ok) throw new Error('health failed')
        const health = await resp.json()
        if (!health?.available) throw new Error('bridge unavailable')
        state = {
          available: true,
          url: info.url,
          token: info.token,
          provider: health.provider || 'Antigravity Gemini (Sidecar)',
          model: health.model || DEFAULT_AG_MODEL,
        }
      } finally {
        clearTimeout(timer)
      }
    } catch {
      state = { available: false, url: '', token: '', provider: '', model: '' }
    }
    return state
  }

  async function chat({ intent, messages }, signal) {
    if (!state.available) await refresh()
    if (!state.available) throw new Error('Sidecar 桥接当前不可用')
    const resp = await fetchImpl(`${state.url}/chat`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-ppn-bridge-token': state.token,
      },
      body: JSON.stringify({ intent, messages }),
    })
    let data = {}
    try {
      data = await resp.json()
    } catch {}
    if (!resp.ok || !data?.ok) {
      throw new Error(data?.message || `Sidecar 桥接调用失败（HTTP ${resp.status}）`)
    }
    return data
  }

  return {
    isAvailable: () => state.available,
    getInfo: () => ({ provider: state.provider, model: state.model }),
    refresh,
    chat,
  }
}

export function createGeminiClient({
  dataDir = '',
  env = process.env,
  fetchImpl = globalThis.fetch,
  readFileImpl = readFile,
  samplingAdapter = null,
  bridgeAdapter = null,
  pollIntervalMs = 350,
  timeoutMs = 90_000,
} = {}) {
  function resolveEnv() {
    const fileCfg = readOptionalConfigFile(dataDir)
    const apiKey = String(env.GEMINI_API_KEY || env.GOOGLE_API_KEY || fileCfg.apiKey || '').trim()
    const restModel = String(env.PPN_GEMINI_MODEL || fileCfg.model || DEFAULT_REST_MODEL).trim()
    const lsAddress = String(env.ANTIGRAVITY_LS_ADDRESS || '').trim()
    const csrfToken = String(env.ANTIGRAVITY_CSRF_TOKEN || '').trim()
    const appDataDir = String(env.ANTIGRAVITY_APP_DATA_DIR || join(homedir(), '.gemini', 'antigravity')).trim()
    const agModel = String(env.PPN_AG_MODEL || DEFAULT_AG_MODEL).trim()
    const projectId = String(env.ANTIGRAVITY_PROJECT_ID || '').trim()
    return { apiKey, restModel, lsAddress, csrfToken, appDataDir, agModel, projectId }
  }

  function getConfig() {
    const { apiKey, restModel, lsAddress, csrfToken, agModel } = resolveEnv()
    const base = {
      hostLabel: 'Antigravity · Gemini',
      app: '拍拍脑 · Antigravity 插件版',
      hasApiKey: Boolean(apiKey),
      apiKeyMasked: maskApiKey(apiKey),
      restModel,
      hasSampling: Boolean(samplingAdapter?.isSupported?.()),
    }
    if (apiKey) {
      return {
        ...base,
        ready: true,
        mode: 'rest',
        provider: 'Gemini API',
        model: restModel,
      }
    }
    if (samplingAdapter?.isSupported?.()) {
      return {
        ...base,
        ready: true,
        mode: 'sampling',
        provider: 'Antigravity Gemini (MCP Sampling)',
        model: 'gemini',
      }
    }
    if (bridgeAdapter?.isAvailable?.()) {
      const bridgeInfo = bridgeAdapter.getInfo?.() || {}
      return {
        ...base,
        ready: true,
        mode: 'sidecar',
        provider: bridgeInfo.provider || 'Antigravity Sidecar',
        model: bridgeInfo.model || agModel,
      }
    }
    if (lsAddress && csrfToken) {
      return {
        ...base,
        ready: true,
        mode: 'antigravity',
        provider: 'Antigravity Gemini',
        model: agModel,
      }
    }
    return {
      ...base,
      ready: false,
      mode: 'none',
      provider: '',
      model: '',
      message: '当前 Antigravity 未向插件开放免 Key 会话通道（sampling/环境变量）。可在「设置 → AI 学习伙伴」填入 Gemini API Key 直连使用。',
    }
  }

  async function probeConfig() {
    if (bridgeAdapter?.refresh) {
      try {
        await bridgeAdapter.refresh()
      } catch {}
    }
    return getConfig()
  }

  async function chatViaSampling({ intent, messages }, signal) {
    if (signal?.aborted) throw new Error('请求已取消')
    const result = await samplingAdapter.createMessage(
      {
        systemPrompt: systemPrompt(intent),
        messages,
        maxTokens: 900,
        temperature: 0.6,
      },
      signal,
    )
    const reply = String(result?.reply || '').trim()
    if (!reply) throw new Error('MCP Sampling 返回了空回复')
    return {
      reply: reply.slice(0, 6000),
      provider: 'Antigravity Gemini (MCP Sampling)',
      model: result?.model || 'gemini',
      mode: 'sampling',
    }
  }

  async function chatViaBridge({ intent, messages }, signal) {
    const result = await bridgeAdapter.chat({ intent, messages }, signal)
    const reply = String(result?.reply || '').trim()
    if (!reply) throw new Error('Sidecar 桥接返回了空回复')
    return {
      reply: reply.slice(0, 6000),
      provider: result?.provider || 'Antigravity Sidecar',
      model: result?.model || DEFAULT_AG_MODEL,
      mode: 'sidecar',
    }
  }

  async function chatViaRest({ intent, messages }, { apiKey, restModel }, signal) {
    const contents = messages.map((m) => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }],
    }))
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(restModel)}:generateContent`
    const response = await fetchImpl(url, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt(intent) }] },
        contents,
        generationConfig: { temperature: 0.6, maxOutputTokens: 900 },
      }),
    })
    let data = {}
    try {
      data = await response.json()
    } catch {}
    if (!response.ok) {
      const msg = data?.error?.message || `HTTP ${response.status}`
      if (response.status === 401 || response.status === 403) {
        throw new Error('Gemini API 密钥无效或无权限：' + msg)
      }
      if (response.status === 429) {
        throw new Error('Gemini API 当前繁忙或额度不足，请稍后再试')
      }
      throw new Error('Gemini API 调用失败：' + msg)
    }
    const parts = data?.candidates?.[0]?.content?.parts || []
    const reply = parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('').trim()
    if (!reply) throw new Error('Gemini API 返回了空回复')
    return { reply: reply.slice(0, 6000), provider: 'Gemini API', model: restModel, mode: 'rest' }
  }

  async function callConversationService(lsAddress, csrfToken, method, body, signal) {
    const response = await fetchImpl(`http://${lsAddress}/product.v1.ConversationService/${method}`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'Connect-Protocol-Version': '1',
        'x-antigravity-csrf-token': csrfToken,
      },
      body: JSON.stringify(body),
    })
    let data = {}
    try {
      data = await response.json()
    } catch {}
    if (!response.ok) {
      throw new Error(`ConversationService.${method} 失败（HTTP ${response.status}）${data?.message ? '：' + data.message : ''}`)
    }
    return data
  }

  async function chatViaAntigravity({ intent, messages }, { lsAddress, csrfToken, appDataDir, agModel, projectId }, signal) {
    const createBody = {
      title: '拍拍脑临时对话',
      model: agModel,
      tags: ['paipainao-chat'],
      prompt: [{ text: buildConversationPrompt(intent, messages) }],
    }
    if (projectId) createBody.projectId = projectId
    const created = await callConversationService(
      lsAddress,
      csrfToken,
      'CreateConversation',
      createBody,
      signal,
    )
    const conversationId = created?.conversation?.id
    if (!conversationId) {
      throw new Error('Antigravity 未返回临时会话 ID')
    }

    const deadline = Date.now() + timeoutMs
    try {
      let runState = created?.conversation?.state?.runState || created?.state?.runState || 'RUN_STATE_RUNNING'
      while (runState !== 'RUN_STATE_IDLE') {
        if (signal?.aborted) throw new Error('请求已取消')
        if (Date.now() > deadline) throw new Error('等待 Gemini 回复超时')
        await sleep(pollIntervalMs)
        const status = await callConversationService(
          lsAddress,
          csrfToken,
          'GetConversation',
          { conversationId },
          signal,
        )
        const nextState = status?.conversation?.state?.runState || status?.state?.runState || ''
        if (nextState) runState = nextState
      }

      const logsDir = join(appDataDir, 'brain', conversationId, '.system_generated', 'logs')
      let reply = ''
      let model = ''
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          const transcriptText = await readFileImpl(join(logsDir, 'transcript.jsonl'), 'utf8')
          let fullText = ''
          try {
            fullText = await readFileImpl(join(logsDir, 'transcript_full.jsonl'), 'utf8')
          } catch {}
          const parsed = extractReplyFromTranscript(transcriptText, fullText)
          if (parsed.reply) {
            reply = parsed.reply
            model = parsed.model
            break
          }
        } catch {}
        if (attempt < 4) await sleep(250)
      }
      if (!reply) throw new Error('Gemini 未生成文本回复')
      return {
        reply: reply.slice(0, 6000),
        provider: 'Antigravity Gemini',
        model: model || agModel,
        mode: 'antigravity',
      }
    } finally {
      callConversationService(lsAddress, csrfToken, 'DeleteConversation', { conversationId }).catch(() => {})
    }
  }

  async function chat(rawBody, signal) {
    const payload = normalizeChatRequest(rawBody)
    const cfg = resolveEnv()
    if (cfg.apiKey) {
      return await chatViaRest(payload, cfg, signal)
    }
    if (samplingAdapter?.isSupported?.()) {
      return await chatViaSampling(payload, signal)
    }
    if (bridgeAdapter) {
      if (bridgeAdapter.refresh) {
        try {
          await bridgeAdapter.refresh()
        } catch {}
      }
      if (bridgeAdapter.isAvailable?.()) {
        return await chatViaBridge(payload, signal)
      }
    }
    if (cfg.lsAddress && cfg.csrfToken) {
      return await chatViaAntigravity(payload, cfg, signal)
    }
    const err = new Error('当前 Antigravity 未开放免 Key 会话通道，请在「设置 → AI 学习伙伴」填入 Gemini API Key。')
    err.status = 503
    throw err
  }

  return { getConfig, probeConfig, chat }
}

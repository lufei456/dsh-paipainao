import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import {
  buildConversationPrompt,
  createGeminiClient,
  createSidecarBridgeAdapter,
  extractReplyFromTranscript,
  maskApiKey,
  normalizeChatRequest,
  saveGeminiConfig,
} from '../src/gemini.mjs'
import { startMediaServer } from '../src/media.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const AG_ROOT = resolve(HERE, '..')
const DIST_HTML = join(AG_ROOT, 'dist', 'app.html')
const DIST_ASSETS = join(AG_ROOT, 'dist', 'assets')

test('build output app.html is compact, syntax-clean, and contains required patches', () => {
  assert.ok(existsSync(DIST_HTML), 'dist/app.html should exist')
  const size = statSync(DIST_HTML).size
  assert.ok(size < 1024 * 1024, `dist/app.html should be < 1 MiB, got ${size}`)

  const html = readFileSync(DIST_HTML, 'utf8')
  assert.ok(!html.includes('data:image/png;base64,'), 'no inline PNG base64 should remain')
  assert.ok(!html.includes('data:audio/mpeg;base64,'), 'no inline MP3 base64 should remain')
  assert.ok(html.includes('left:25.2%'), 'pencil occlusion fix should be present')
  assert.ok(html.includes('id="saveChat"'), 'saveChat toggle should be present')
  assert.ok(html.includes('__PPN_MEDIA_BASE__'), 'media placeholder should be present')
  assert.ok(html.includes('__PPN_HOST__'), 'host bridge hook should be present')

  const assets = readdirSync(DIST_ASSETS)
  assert.ok(assets.length >= 15, `expected extracted assets, got ${assets.length}`)
})

test('media server enforces token prefix, serves assets, and streams chunked Range 206', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ppn-ag-media-'))
  const assetsDir = join(root, 'assets')
  const mediaDir = join(root, 'media')
  mkdirSync(assetsDir, { recursive: true })
  mkdirSync(join(mediaDir, 'snow'), { recursive: true })
  writeFileSync(join(assetsDir, 'sample123.png'), Buffer.from([137, 80, 78, 71]))
  writeFileSync(join(mediaDir, 'snow', '000.part'), 'abcd')
  writeFileSync(join(mediaDir, 'snow', '001.part'), 'efgh')
  writeFileSync(join(mediaDir, 'snow', '002.part'), 'ijkl')

  const media = await startMediaServer({ assetsDir, mediaDir, token: 'testtoken' })
  try {
    const noToken = await fetch(`${media.origin}/assets/sample123.png`)
    assert.equal(noToken.status, 404)

    const wrongToken = await fetch(`${media.origin}/t/wrong/assets/sample123.png`)
    assert.equal(wrongToken.status, 404)

    const asset = await fetch(`${media.baseUrl}/assets/sample123.png`)
    assert.equal(asset.status, 200)
    assert.equal(asset.headers.get('content-type'), 'image/png')
    assert.equal(asset.headers.get('access-control-allow-origin'), '*')
    assert.deepEqual(new Uint8Array(await asset.arrayBuffer()), new Uint8Array([137, 80, 78, 71]))

    const etag = asset.headers.get('etag')
    const notModified = await fetch(`${media.baseUrl}/assets/sample123.png`, {
      headers: { 'If-None-Match': etag },
    })
    assert.equal(notModified.status, 304)

    const head = await fetch(`${media.baseUrl}/media/snow.mp4`, { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-length'), '12')

    const range = await fetch(`${media.baseUrl}/media/snow.mp4`, {
      headers: { Range: 'bytes=2-9' },
    })
    assert.equal(range.status, 206)
    assert.equal(range.headers.get('content-range'), 'bytes 2-9/12')
    assert.equal(await range.text(), 'cdefghij')

    const invalid = await fetch(`${media.baseUrl}/media/snow.mp4`, {
      headers: { Range: 'bytes=99-120' },
    })
    assert.equal(invalid.status, 416)
  } finally {
    await media.close()
    rmSync(root, { recursive: true, force: true })
  }
})

test('gemini client validates input and extracts replies from transcript jsonl', () => {
  const payload = normalizeChatRequest({
    intent: '卡点',
    messages: [{ role: 'user', content: '  这一步没懂  ' }],
  })
  assert.equal(payload.intent, '卡点')
  assert.match(buildConversationPrompt('卡点', payload.messages), /不要调用任何工具/)
  assert.throws(() => normalizeChatRequest({ messages: [{ role: 'system', content: 'x' }] }), /无效条目/)

  const jsonl = [
    JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'hi' }),
    JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', tool_calls: [{ name: 'x' }], content: 'ignore' }),
    JSON.stringify({ step_index: 2, type: 'PLANNER_RESPONSE', model: 'gemini-flash', content: '先休息一分钟。' }),
  ].join('\n')
  assert.deepEqual(extractReplyFromTranscript(jsonl), {
    reply: '先休息一分钟。',
    model: 'gemini-flash',
  })

  const truncated = JSON.stringify({
    step_index: 3,
    type: 'PLANNER_RESPONSE',
    model: 'gemini-flash',
    content: '截断...',
    truncated_fields: ['content'],
  })
  const full = JSON.stringify({
    step_index: 3,
    type: 'PLANNER_RESPONSE',
    model: 'gemini-flash',
    content: '完整回复内容。',
  })
  assert.deepEqual(extractReplyFromTranscript(truncated, full), {
    reply: '完整回复内容。',
    model: 'gemini-flash',
  })
})

test('gemini client supports ConversationService auto mode and cleans up temp conversation', async () => {
  const calls = []
  let pollCount = 0
  const client = createGeminiClient({
    env: {
      ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999',
      ANTIGRAVITY_CSRF_TOKEN: 'csrf-test',
      ANTIGRAVITY_APP_DATA_DIR: '/fake/app',
    },
    pollIntervalMs: 5,
    fetchImpl: async (url, init) => {
      calls.push({ url, headers: init.headers, body: JSON.parse(init.body) })
      if (url.endsWith('/CreateConversation')) {
        return new Response(
          JSON.stringify({ conversation: { id: 'conv-123', state: { runState: 'RUN_STATE_RUNNING' } } }),
          { status: 200 },
        )
      }
      if (url.endsWith('/GetConversation')) {
        pollCount += 1
        return new Response(
          JSON.stringify({
            conversation: {
              id: 'conv-123',
              state: { runState: pollCount >= 2 ? 'RUN_STATE_IDLE' : 'RUN_STATE_RUNNING' },
            },
          }),
          { status: 200 },
        )
      }
      if (url.endsWith('/DeleteConversation')) {
        return new Response('{}', { status: 200 })
      }
      throw new Error('Unexpected URL: ' + url)
    },
    readFileImpl: async (path) => {
      if (path.endsWith('transcript.jsonl')) {
        return JSON.stringify({
          step_index: 1,
          type: 'PLANNER_RESPONSE',
          model: 'gemini-flash',
          content: '我在呢，先做最小的一步吧。',
        })
      }
      throw new Error('ENOENT')
    },
  })

  assert.equal(client.getConfig().ready, true)
  assert.equal(client.getConfig().mode, 'antigravity')
  const result = await client.chat({ intent: '倾诉', messages: [{ role: 'user', content: '有点累' }] })
  assert.equal(result.reply, '我在呢，先做最小的一步吧。')
  assert.equal(result.mode, 'antigravity')
  assert.equal(result.model, 'gemini-flash')
  assert.ok(calls.some((c) => c.url.endsWith('/DeleteConversation') && c.body.conversationId === 'conv-123'))
})

test('gemini client supports GEMINI_API_KEY REST mode and maps errors', async () => {
  const client = createGeminiClient({
    env: { GEMINI_API_KEY: 'test-key', PPN_GEMINI_MODEL: 'gemini-2.5-flash' },
    fetchImpl: async (url, init) => {
      assert.match(url, /gemini-2\.5-flash:generateContent$/)
      assert.equal(init.headers['x-goog-api-key'], 'test-key')
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '喝口水，慢慢来。' }] } }],
        }),
        { status: 200 },
      )
    },
  })
  assert.equal(client.getConfig().mode, 'rest')
  const res = await client.chat({ intent: '调整', messages: [{ role: 'user', content: '走神了' }] })
  assert.equal(res.reply, '喝口水，慢慢来。')
  assert.equal(res.mode, 'rest')

  const badClient = createGeminiClient({
    env: { GEMINI_API_KEY: 'bad-key' },
    fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'API key invalid' } }), { status: 403 }),
  })
  await assert.rejects(
    () => badClient.chat({ intent: '倾诉', messages: [{ role: 'user', content: 'hi' }] }),
    /密钥无效或无权限/,
  )
})

test('MCP server exposes global/aux_pane entrypoints, live media URLs, and persists saveChat state', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'ppn-ag-data-'))
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [join(AG_ROOT, 'src', 'server.mjs'), `--data-dir=${dataDir}`],
  })
  const client = new Client({ name: 'test-client', version: '1.0.0' })
  try {
    await client.connect(transport)

    const toolsResp = await client.listTools()
    const openTool = toolsResp.tools.find((t) => t.name === 'open_paipainao')
    assert.ok(openTool, 'open_paipainao tool should be registered')
    assert.equal(openTool._meta?.ui?.resourceUri, 'ui://paipainao/app.html')
    const entrypoints = openTool._meta?.['com.google.antigravity/ui']?.entrypoints || []
    assert.ok(entrypoints.some((e) => e.type === 'global' && e.title === '拍拍脑'))
    assert.ok(entrypoints.some((e) => e.type === 'aux_pane' && e.hideFloatingComposer === true))

    for (const appOnlyName of ['paipainao_get_config', 'paipainao_save_gemini_config', 'paipainao_chat', 'paipainao_load_state', 'paipainao_save_state']) {
      const tool = toolsResp.tools.find((t) => t.name === appOnlyName)
      assert.ok(tool, `${appOnlyName} should exist`)
      assert.deepEqual(tool._meta?.ui?.visibility, ['app'])
    }

    // Verify optional Gemini config persistence returns masked key only
    const cfgSave = await client.callTool({
      name: 'paipainao_save_gemini_config',
      arguments: { apiKey: 'AIzaTestSecretKey1234', model: 'gemini-2.5-pro' },
    })
    assert.equal(cfgSave.isError, undefined)
    assert.equal(cfgSave.structuredContent.ready, true)
    assert.equal(cfgSave.structuredContent.mode, 'rest')
    assert.equal(cfgSave.structuredContent.model, 'gemini-2.5-pro')
    assert.equal(cfgSave.structuredContent.hasApiKey, true)
    assert.equal(cfgSave.structuredContent.apiKeyMasked, 'AIza...1234')
    assert.ok(!JSON.stringify(cfgSave.structuredContent).includes('AIzaTestSecretKey1234'))
    const cfgPath = join(dataDir, 'gemini-config.json')
    assert.equal(statSync(cfgPath).mode & 0o777, 0o600)

    const cfgClear = await client.callTool({
      name: 'paipainao_save_gemini_config',
      arguments: { clearApiKey: true },
    })
    assert.equal(cfgClear.structuredContent.hasApiKey, false)
    assert.equal(cfgClear.structuredContent.apiKeyMasked, '')

    const resResp = await client.readResource({ uri: 'ui://paipainao/app.html' })
    const item = resResp.contents[0]
    assert.equal(item.mimeType, 'text/html;profile=mcp-app')
    assert.ok(!item.text.includes('__PPN_MEDIA_BASE__'), 'placeholder must be replaced')
    const match = /(http:\/\/127\.0\.0\.1:\d+\/t\/[0-9a-f]+)\/assets\/([a-z0-9_-]+\.(png|jpg|mp3))/.exec(item.text)
    assert.ok(match, 'HTML should contain live loopback asset URL')

    const liveAsset = await fetch(`${match[1]}/assets/${match[2]}`)
    assert.equal(liveAsset.status, 200)

    const liveVideo = await fetch(`${match[1]}/media/bled.mp4`, { headers: { Range: 'bytes=0-3' } })
    assert.equal(liveVideo.status, 206)
    assert.equal((await liveVideo.arrayBuffer()).byteLength, 4)

    // Save & load state including saveChat + chatHistory
    const state = {
      saveChat: true,
      chatHistory: [
        { role: 'user', content: '今天状态一般' },
        { role: 'assistant', content: '先做一件小事就好。' },
      ],
      notes: [],
    }
    const saveRes = await client.callTool({ name: 'paipainao_save_state', arguments: { state } })
    assert.equal(saveRes.isError, undefined)

    const loadRes = await client.callTool({ name: 'paipainao_load_state', arguments: {} })
    assert.deepEqual(loadRes.structuredContent.state, state)

    // Clear state
    await client.callTool({ name: 'paipainao_save_state', arguments: { state: null } })
    const cleared = await client.callTool({ name: 'paipainao_load_state', arguments: {} })
    assert.equal(cleared.structuredContent.state, null)
  } finally {
    await client.close()
    rmSync(dataDir, { recursive: true, force: true })
  }
})

test('hover styles do not shift element hitboxes with translateY', () => {
  for (const file of [join(AG_ROOT, '..', 'web', 'index.html'), DIST_HTML]) {
    const html = readFileSync(file, 'utf8')
    const style = html.slice(0, html.indexOf('</style>'))
    const hoverTranslate = style.match(/:hover[^{]*\{[^}]*translateY\([^)]*\)/g) || []
    assert.deepEqual(hoverTranslate, [], `unexpected hover translateY in ${file}: ${hoverTranslate.join('; ')}`)
    assert.ok(!style.includes('drop-shadow'), `unexpected drop-shadow filter in ${file}`)
    assert.ok(style.includes('.outlined .glow'), `missing vector .glow layer in ${file}`)
    assert.ok(style.includes('#home #task:focus'), `missing #home #task:focus style in ${file}`)
    assert.ok(style.includes('linear-gradient(100deg,#fdeddd,#fdecdc)'), `missing matched #talk bg in ${file}`)
    const mainScript = html.slice(html.lastIndexOf('<script>'), html.lastIndexOf('</script>'))
    assert.ok(!/\b(?:confirm|prompt)\s*\(/.test(mainScript), `unexpected native confirm/prompt in ${file}`)
    assert.ok(mainScript.includes('ppnConfirm('), `missing ppnConfirm usage in ${file}`)
    assert.ok(mainScript.includes('ppnPrompt('), `missing ppnPrompt usage in ${file}`)
  }
})

test('saveChat toggle logic preserves history when enabled and clears when disabled', () => {
  const html = readFileSync(join(AG_ROOT, '..', 'web', 'index.html'), 'utf8')
  assert.ok(html.includes('saveChat:false,chatHistory:[]'), 'saveChat should default to false')
  assert.ok(html.includes('if(db.saveChat){controller?.abort();controller=null;busy=false}else{clearChat(false)}'), 'desk.onclose should honor saveChat')
  assert.ok(html.includes("clearChat(true);chatPage()"), 'Clear Chat button should clear saved history')
  assert.ok(html.includes("k==='saveChat'&&db.saveChat&&chat.length"), 'enabling saveChat should sync current chat')
})

test('gemini client supports MCP sampling adapter and sidecar bridge fallback order', async () => {
  const samplingCalls = []
  const samplingClient = createGeminiClient({
    env: {},
    samplingAdapter: {
      isSupported: () => true,
      async createMessage(params) {
        samplingCalls.push(params)
        return { reply: '我在听，慢慢说就好。', model: 'gemini-sampled' }
      },
    },
  })
  assert.equal(samplingClient.getConfig().mode, 'sampling')
  const sRes = await samplingClient.chat({ intent: '倾诉', messages: [{ role: 'user', content: '有点焦虑' }] })
  assert.equal(sRes.reply, '我在听，慢慢说就好。')
  assert.equal(sRes.mode, 'sampling')
  assert.equal(samplingCalls.length, 1)

  // Sidecar bridge adapter test
  const dir = mkdtempSync(join(tmpdir(), 'ppn-bridge-'))
  try {
    writeFileSync(
      join(dir, 'sidecar-bridge.json'),
      JSON.stringify({ url: 'http://127.0.0.1:45555', token: 'tok123', hasLsEnv: true }),
      'utf8',
    )
    const bridgeAdapter = createSidecarBridgeAdapter({
      dataDir: dir,
      fetchImpl: async (url, init) => {
        assert.equal(init.headers['x-ppn-bridge-token'], 'tok123')
        if (url.endsWith('/health')) {
          return new Response(JSON.stringify({ ok: true, available: true, provider: 'Antigravity Sidecar', model: 'flash' }), { status: 200 })
        }
        if (url.endsWith('/chat')) {
          return new Response(JSON.stringify({ ok: true, reply: '从 sidecar 回复你啦。', provider: 'Antigravity Sidecar', model: 'gemini-flash' }), { status: 200 })
        }
        throw new Error('Unexpected URL: ' + url)
      },
    })
    const client = createGeminiClient({ dataDir: dir, env: {}, bridgeAdapter })
    const probed = await client.probeConfig()
    assert.equal(probed.ready, true)
    assert.equal(probed.mode, 'sidecar')
    const bRes = await client.chat({ intent: '调整', messages: [{ role: 'user', content: '困了' }] })
    assert.equal(bRes.reply, '从 sidecar 回复你啦。')
    assert.equal(bRes.mode, 'sidecar')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  assert.equal(maskApiKey('AIza1234567890wxyz'), 'AIza...wxyz')
  assert.equal(maskApiKey('short'), '****')
  const cfgDir = mkdtempSync(join(tmpdir(), 'ppn-cfg-'))
  try {
    saveGeminiConfig(cfgDir, { apiKey: 'AIzaTestKey9999', model: 'gemini-2.5-flash' })
    assert.equal(statSync(join(cfgDir, 'gemini-config.json')).mode & 0o777, 0o600)
  } finally {
    rmSync(cfgDir, { recursive: true, force: true })
  }
})

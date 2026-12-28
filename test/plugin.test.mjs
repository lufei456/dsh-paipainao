import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply, createPaipainaoHandler, normalizeChatRequest, promptFromHistory } from '../index.js'

function mockContext({ admitted = true, selection = { provider: 'deepseek-account', model: 'deepseek-flash', reasoningEffort: 'high' }, stream } = {}) {
  const calls = { llm: [], registered: [] }
  return {
    calls,
    connection: {
      requestRejection() {
        return admitted ? undefined : 401
      },
    },
    webServer: {
      register(route) {
        calls.registered.push(route)
        return () => {}
      },
    },
    agentDefaultModel: {
      currentSelection() {
        if (!selection) throw new Error('no default model')
        return selection
      },
    },
    llm: {
      async *stream(options) {
        calls.llm.push(options)
        if (stream) {
          yield* stream(options)
          return
        }
        yield { type: 'text-delta', index: 0, text: '先喝口水，回来我们只看第一行。' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
    effect(fn) {
      fn()
      return () => {}
    },
  }
}

async function withServer(ctx, callback, options) {
  const handler = createPaipainaoHandler(ctx, options)
  const server = createServer((req, res) => {
    handler(req, res).catch((error) => {
      res.writeHead(500)
      res.end(String(error))
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    await callback(base)
  } finally {
    server.close()
    await once(server, 'close')
  }
}

test('normalizeChatRequest keeps only valid roles and the last user turn', () => {
  const payload = normalizeChatRequest({
    intent: '卡点',
    messages: [
      { role: 'assistant', content: '你卡在哪一步？' },
      { role: 'user', content: '  从第二行开始不懂  ' },
    ],
  })
  assert.equal(payload.intent, '卡点')
  assert.deepEqual(payload.messages.at(-1), { role: 'user', content: '从第二行开始不懂' })
  assert.match(promptFromHistory(payload.messages), /学习伙伴：你卡在哪一步？/)
  assert.throws(() => normalizeChatRequest({ messages: [{ role: 'system', content: 'x' }] }), /无效条目/)
  assert.throws(() => normalizeChatRequest({ messages: [{ role: 'assistant', content: 'x' }] }), /最后一条/)
})

test('config reports the DSH default model', async () => {
  const ctx = mockContext()
  await withServer(ctx, async (base) => {
    const response = await fetch(base + '/paipainao/api/config')
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), {
      ready: true,
      provider: 'deepseek-account',
      model: 'deepseek-flash',
      reasoningEffort: 'high',
      app: '拍拍脑 · DSH 插件版',
    })
  })
})

test('chat streams through ctx.llm and returns a tidy JSON reply', async () => {
  const ctx = mockContext()
  await withServer(ctx, async (base) => {
    const response = await fetch(base + '/paipainao/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: '调整',
        messages: [{ role: 'user', content: '又想玩手机了' }],
      }),
    })
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    assert.equal(body.reply, '先喝口水，回来我们只看第一行。')
    assert.equal(body.model, 'deepseek-flash')
    assert.equal(ctx.calls.llm.length, 1)
    const call = ctx.calls.llm[0]
    assert.equal(call.provider, 'deepseek-account')
    assert.equal(call.model, 'deepseek-flash')
    assert.equal(call.reasoningEffort, 'high')
    assert.match(call.system, /当前用途是调整/)
    assert.match(call.messages[0].content[0].text, /又想玩手机了/)
  })
})

test('chat turns upstream failures into a clear 502 payload', async () => {
  const ctx = mockContext({
    stream: () => (async function* () {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', status: 401, message: 'bad key' } } }
    })(),
  })
  await withServer(ctx, async (base) => {
    const response = await fetch(base + '/paipainao/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intent: '倾诉', messages: [{ role: 'user', content: '在吗' }] }),
    })
    assert.equal(response.status, 502)
    const body = await response.json()
    assert.match(body.message, /认证未通过/)
  })
})

test('routes reject unauthenticated requests before serving anything', async () => {
  const ctx = mockContext({ admitted: false })
  await withServer(ctx, async (base) => {
    const response = await fetch(base + '/paipainao/api/config')
    assert.equal(response.status, 401)
    assert.equal(await response.text(), 'unauthorized')
  })
})

test('a throwing connection check rejects the route instead of falling open', async () => {
  const ctx = mockContext()
  ctx.connection.requestRejection = () => {
    throw new Error('connection unavailable')
  }
  await withServer(ctx, async (base) => {
    const response = await fetch(base + '/paipainao/api/config')
    assert.equal(response.status, 403)
    assert.equal(await response.text(), 'forbidden')
  })
})

test('page HEAD and video Range requests are served with the right headers', async () => {
  const ctx = mockContext()
  await withServer(ctx, async (base) => {
    const head = await fetch(base + '/paipainao/', { method: 'HEAD' })
    assert.equal(head.status, 200)
    assert.equal(head.headers.get('content-type'), 'text/html; charset=utf-8')
    assert.ok(Number(head.headers.get('content-length')) > 10_000_000)

    const etag = head.headers.get('etag')
    assert.ok(etag)
    const cached = await fetch(base + '/paipainao/', { headers: { 'If-None-Match': etag } })
    assert.equal(cached.status, 304)

    const range = await fetch(base + '/paipainao/media/bled.mp4', {
      headers: { Range: 'bytes=0-3' },
    })
    assert.equal(range.status, 206)
    assert.equal(range.headers.get('content-type'), 'video/mp4')
    assert.match(range.headers.get('content-range'), /^bytes 0-3\/\d+$/)
    assert.equal((await range.arrayBuffer()).byteLength, 4)
  })
})

test('apply registers one prefix route under /paipainao', () => {
  const ctx = mockContext()
  apply(ctx)
  assert.equal(ctx.calls.registered.length, 1)
  assert.equal(ctx.calls.registered[0].kind, 'prefix')
  assert.equal(ctx.calls.registered[0].path, '/paipainao')
  assert.equal(typeof ctx.calls.registered[0].handler, 'function')
})

test('chunked 4K media is served as one continuous byte stream across parts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ppn-media-'))
  mkdirSync(join(root, 'media', 'snow'), { recursive: true })
  writeFileSync(join(root, 'media', 'snow', '000.part'), 'abcd')
  writeFileSync(join(root, 'media', 'snow', '001.part'), 'efgh')
  writeFileSync(join(root, 'media', 'snow', '002.part'), 'ijkl')
  const ctx = mockContext()
  try {
    await withServer(ctx, async (base) => {
      const whole = await fetch(base + '/paipainao/media/snow.mp4')
      assert.equal(whole.status, 200)
      assert.equal(whole.headers.get('content-length'), '12')
      assert.equal(await whole.text(), 'abcdefghijkl')

      const range = await fetch(base + '/paipainao/media/snow.mp4', { headers: { Range: 'bytes=2-9' } })
      assert.equal(range.status, 206)
      assert.equal(range.headers.get('content-range'), 'bytes 2-9/12')
      assert.equal(await range.text(), 'cdefghij')
    }, { webRoot: root })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

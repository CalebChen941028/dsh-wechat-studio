import test from 'node:test'
import assert from 'node:assert/strict'
import { callHostStream } from '../src/bridge.mjs'

test('a streaming request reads a JSON rejection from an older host without retrying', async t => {
  const originalLocation = globalThis.location
  globalThis.location = new URL('http://localhost')
  t.after(() => {
    if (originalLocation === undefined) delete globalThis.location
    else globalThis.location = originalLocation
  })
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({
    ok: false, code: 'unknown-action', message: '不支持的动作：initialDesignBrief',
  }))

  await assert.rejects(callHostStream('initialDesignBrief'), { code: 'unknown-action', message: /重启 DeepSeek Harness/ })
  assert.equal(request.mock.callCount(), 1)
})

test('a streaming request honors its timeout even with an external cancel signal', async t => {
  const originalLocation = globalThis.location
  globalThis.location = new URL('http://localhost')
  t.after(() => {
    if (originalLocation === undefined) delete globalThis.location
    else globalThis.location = originalLocation
  })
  const caller = new AbortController()
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  }))
  await assert.rejects(callHostStream('aiEditStream', {}, { signal: caller.signal, timeoutMs: 15 }), { code: 'host-timeout' })
  assert.equal(caller.signal.aborted, false)
})

test('the browser handles phase events and keeps progress private', async t => {
  const originalLocation = globalThis.location
  globalThis.location = new URL('http://localhost')
  t.after(() => {
    if (originalLocation === undefined) delete globalThis.location
    else globalThis.location = originalLocation
  })
  const phases = []
  const sizes = []
  t.mock.method(globalThis, 'fetch', async () => new Response([
    { type: 'phase', phase: 'reasoning' }, { type: 'progress', chars: 250 }, { type: 'phase', phase: 'retry' },
    { type: 'done', value: { reply: '完成' } },
  ].map(event => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } }))
  const reply = await callHostStream('aiEditStream', {}, { onPhase: phase => phases.push(phase), onProgress: length => sizes.push(length) })
  assert.deepEqual(reply, { reply: '完成' })
  assert.deepEqual(phases, ['reasoning', 'retry'])
  assert.deepEqual(sizes, [250])
})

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

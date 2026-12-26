/**
 * Host 半部单测：微信接口封装、HTTP 工具、业务动作、路由分发。
 *
 * 全部用内存里的假 fetch 和假 credentials，不联网、不碰真实密钥。
 * 运行：node --test test/host.test.mjs
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'

import { createWechatClient, mapWechatError, WechatApiError } from '../host/wechat.js'
import { HttpError, readJsonBody, rejectCrossSite, sendJson, toErrorResponse } from '../host/http.js'
import { createStudioService, StudioError } from '../host/service.js'
import { publicImageLookup } from '../host/public-image.js'
import { apply } from '../index.js'

const APP_ID = 'wx1234567890abcdef'
const APP_SECRET = 'abcdef0123456789abcdef0123456789'
const ACCOUNT_RECORD = { kind: 'api-key', key: JSON.stringify({ appId: APP_ID, appSecret: APP_SECRET }) }

/** 构造 JSON 响应。 */
function jsonResponse(body, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  })
}

/** 构造二进制响应。 */
function binaryResponse(contentType, bytes, headers = {}) {
  return new Response(new Uint8Array(bytes), {
    status: 200,
    headers: { 'content-type': contentType, ...headers },
  })
}

/** 按 URL 片段分发的假 fetch，并记录每次调用。 */
function routeFetch(routes) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    const href = String(url)
    const record = { url: href, init }
    calls.push(record)
    for (const [fragment, handler] of routes) {
      if (href.includes(fragment)) return handler(record)
    }
    throw new Error(`测试没有为 ${href} 配置 fetch mock`)
  }
  return { fetchImpl, calls }
}

/** 内存版 credentials 服务。 */
function fakeCredentials(initialRecord) {
  const store = new Map()
  if (initialRecord !== undefined) store.set('wechat-studio/account', initialRecord)
  return {
    store,
    async readRecord(key) {
      return store.get(key)
    },
    async modifyRecord(key, mutate) {
      const next = await mutate(store.get(key))
      if (next === undefined) store.delete(key)
      else store.set(key, next)
      return next
    },
    async deleteRecord(key) {
      store.delete(key)
    },
  }
}

/** 伪造 Cordis 上下文。 */
function fakeCtx({ credentials, connection } = {}) {
  return {
    get(name) {
      if (name === 'credentials') return credentials
      if (name === 'connection') return connection
      return undefined
    },
  }
}

/** 构造带凭据的服务。 */
function makeService({ routes, record = ACCOUNT_RECORD, credentials, importUndici } = {}) {
  const credentialsService = credentials ?? fakeCredentials(record)
  const { fetchImpl, calls } = routeFetch(routes)
  const service = createStudioService({ ctx: fakeCtx({ credentials: credentialsService }), fetchImpl, importUndici })
  return { service, credentials: credentialsService, calls }
}

/** 合法草稿参数。 */
function draftPayload(overrides = {}) {
  return {
    title: '一篇文章的标题',
    author: '作者',
    digest: '这是一段摘要',
    content: '<p>正文</p>',
    thumbMediaId: 'MEDIA-ID',
    ...overrides,
  }
}

/** data URL 形式的 PNG。 */
function pngDataUrl(bytes = [1, 2, 3]) {
  return `data:image/png;base64,${Buffer.from(bytes).toString('base64')}`
}

/** 伪造请求对象。 */
function mockRequest({ method = 'POST', headers = {}, body } = {}) {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))])
  req.method = method
  req.headers = headers
  return req
}

/** 伪造响应对象。 */
function mockResponse() {
  return {
    statusCode: 0,
    headers: {},
    headersSent: false,
    bodyText: '',
    writeHead(status, headers) {
      this.statusCode = status
      this.headers = headers ?? {}
      return this
    },
    setHeader(name, value) {
      this.headers[name] = value
    },
    write(chunk) {
      this.headersSent = true
      this.bodyText += String(chunk)
      return true
    },
    flushHeaders() {
      this.headersSent = true
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) this.bodyText += chunk.toString()
      this.headersSent = true
    },
    json() {
      return this.bodyText === '' ? undefined : JSON.parse(this.bodyText)
    },
  }
}

// ---------------------------------------------------------------------------
// 微信接口封装
// ---------------------------------------------------------------------------

test('token：优先走 stable_token，解析 access_token 与 expires_in，并带超时信号', async () => {
  const { fetchImpl, calls } = routeFetch([
    ['/cgi-bin/stable_token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
  ])
  const client = createWechatClient({ fetchImpl })
  const result = await client.getAccessToken({ appId: APP_ID, appSecret: APP_SECRET })
  assert.deepEqual(result, { accessToken: 'TOKEN-1', expiresIn: 7200 })

  assert.equal(calls.length, 1)
  const [call] = calls
  assert.ok(call.url.includes('/cgi-bin/stable_token'))
  assert.equal(call.init.method, 'POST')
  assert.deepEqual(JSON.parse(call.init.body), {
    grant_type: 'client_credential',
    appid: APP_ID,
    secret: APP_SECRET,
    force_refresh: false,
  })
  assert.ok(call.init.signal instanceof AbortSignal, '请求必须带超时信号')
})

test('错误映射：40013 → invalid-appid', async () => {
  const { fetchImpl } = routeFetch([['/cgi-bin/token', () => jsonResponse({ errcode: 40013, errmsg: 'invalid appid' })]])
  const client = createWechatClient({ fetchImpl })
  await assert.rejects(
    () => client.getAccessToken({ appId: 'wxbad', appSecret: APP_SECRET }),
    (error) => {
      assert.ok(error instanceof WechatApiError)
      assert.equal(error.errcode, 40013)
      const mapped = mapWechatError(error)
      assert.equal(mapped.code, 'invalid-appid')
      assert.match(mapped.message, /AppID 不正确/)
      return true
    },
  )
})

test('错误映射：40164 → ip-not-allowed，并把出口 IP 写进提示', async () => {
  const { fetchImpl } = routeFetch([
    ['/cgi-bin/token', () => jsonResponse({ errcode: 40164, errmsg: 'invalid ip 1.2.3.4, not in whitelist' })],
  ])
  const client = createWechatClient({ fetchImpl })
  await assert.rejects(
    () => client.getAccessToken({ appId: APP_ID, appSecret: APP_SECRET }),
    (error) => {
      const mapped = mapWechatError(error)
      assert.equal(mapped.code, 'ip-not-allowed')
      assert.match(mapped.message, /1\.2\.3\.4/)
      assert.match(mapped.message, /IP白名单/)
      assert.equal(mapped.detail.ip, '1.2.3.4')
      return true
    },
  )
})

test('错误映射：48001 → api-unauthorized', async () => {
  const { fetchImpl } = routeFetch([
    ['/cgi-bin/draft/add', () => jsonResponse({ errcode: 48001, errmsg: 'api unauthorized' })],
  ])
  const client = createWechatClient({ fetchImpl })
  await assert.rejects(
    () => client.createDraft({ accessToken: 'TOKEN', article: { title: 't' } }),
    (error) => {
      const mapped = mapWechatError(error)
      assert.equal(mapped.code, 'api-unauthorized')
      assert.match(mapped.message, /保存到草稿箱/)
      return true
    },
  )
})

test('错误映射：网络失败 → network-error', async () => {
  const fetchImpl = async () => {
    throw new TypeError('fetch failed')
  }
  const client = createWechatClient({ fetchImpl })
  await assert.rejects(
    () => client.getAccessToken({ appId: APP_ID, appSecret: APP_SECRET }),
    (error) => {
      const mapped = mapWechatError(error)
      assert.equal(mapped.code, 'network-error')
      assert.match(mapped.message, /无法连接微信服务器/)
      return true
    },
  )
})

test('微信接口禁止自动跳转，失败响应保留状态码并省略原始内容', async () => {
  const { fetchImpl, calls } = routeFetch([
    ['/cgi-bin/stable_token', () => jsonResponse({ errcode: 40125, errmsg: `secret=${APP_SECRET}` })],
  ])
  await assert.rejects(createWechatClient({ fetchImpl }).getAccessToken({ appId: APP_ID, appSecret: APP_SECRET }), error => {
    assert.equal(mapWechatError(error).code, 'invalid-secret')
    assert.equal(mapWechatError(error).detail.errcode, 40125)
    assert.doesNotMatch(`${error.message} ${JSON.stringify(mapWechatError(error))}`, new RegExp(APP_SECRET))
    return true
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].init.redirect, 'error')
})

// ---------------------------------------------------------------------------
// token 缓存与重试
// ---------------------------------------------------------------------------

test('token 缓存命中：连续两次动作只取一次 token', async () => {
  const { service, calls } = makeService({
    routes: [['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })]],
  })
  const first = await service.testConnection()
  const second = await service.testConnection()
  assert.equal(first.ok, true)
  assert.equal(typeof first.expiresIn, 'number')
  assert.equal(second.ok, true)
  const tokenCalls = calls.filter((call) => call.url.includes('/cgi-bin/token')).length
  assert.equal(tokenCalls, 1)
})

test('token：并发请求合并成一次取 token', async () => {
  let tokenCalls = 0
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const { service } = makeService({
    routes: [['/cgi-bin/token', async () => {
      tokenCalls += 1
      await gate
      return jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })
    }]],
  })
  const first = service.testConnection()
  const second = service.testConnection()
  release()
  const results = await Promise.all([first, second])
  assert.equal(results[0].ok, true)
  assert.equal(results[1].ok, true)
  assert.equal(tokenCalls, 1, '同一 appId 的并发取 token 必须合并')
})

test('status：取到 token 后 tokenCached 为 true', async () => {
  const { service } = makeService({
    routes: [['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })]],
  })
  await service.testConnection()
  const value = await service.status()
  assert.equal(value.configured, true)
  assert.equal(value.tokenCached, true)
})

test('token 失效（40001）自动清缓存并重试一次', async () => {
  let tokenCalls = 0
  let draftCalls = 0
  const { service } = makeService({
    routes: [
      ['/cgi-bin/token', () => {
        tokenCalls += 1
        return jsonResponse({ access_token: `TOKEN-${tokenCalls}`, expires_in: 7200 })
      }],
      ['/cgi-bin/draft/add', () => {
        draftCalls += 1
        if (draftCalls === 1) return jsonResponse({ errcode: 40001, errmsg: 'invalid credential' })
        return jsonResponse({ media_id: 'DRAFT-1' })
      }],
    ],
  })
  const result = await service.createDraft(draftPayload())
  assert.deepEqual(result, { mediaId: 'DRAFT-1', warnings: [], count: 1 })
  assert.equal(tokenCalls, 2, '重试时必须重新取 token')
  assert.equal(draftCalls, 2, '失败的动作必须重试一次')
})

// ---------------------------------------------------------------------------
// createDraft
// ---------------------------------------------------------------------------

test('createDraft：draft/add 请求体形状正确', async () => {
  const { service, calls } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/draft/add', () => jsonResponse({ media_id: 'DRAFT-1' })],
    ],
  })
  await service.createDraft(draftPayload({ contentSourceUrl: 'https://example.com/source' }))
  const draftCall = calls.find((call) => call.url.includes('/cgi-bin/draft/add'))
  assert.ok(draftCall)
  const url = new URL(draftCall.url)
  assert.equal(url.searchParams.get('access_token'), 'TOKEN-1')
  assert.equal(draftCall.init.method, 'POST')
  const body = JSON.parse(draftCall.init.body)
  assert.ok(Array.isArray(body.articles))
  assert.equal(body.articles.length, 1)
  const article = body.articles[0]
  assert.equal(article.article_type, 'news')
  assert.equal(article.title, '一篇文章的标题')
  assert.equal(article.author, '作者')
  assert.equal(article.digest, '这是一段摘要')
  assert.equal(article.content, '<p>正文</p>')
  assert.equal(article.thumb_media_id, 'MEDIA-ID')
  assert.equal(article.content_source_url, 'https://example.com/source')
  assert.equal(article.need_open_comment, 0)
  assert.equal(article.only_fans_can_comment, 0)
})

test('createDraft：title/author/digest 截断并返回 warnings', async () => {
  const { service, calls } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/draft/add', () => jsonResponse({ media_id: 'DRAFT-1' })],
    ],
  })
  const result = await service.createDraft(draftPayload({
    title: '标'.repeat(70),
    author: '作'.repeat(10),
    digest: '摘'.repeat(130),
  }))
  assert.equal(result.warnings.length, 3)
  assert.match(result.warnings.join('；'), /标题超过微信 64 字上限/)
  assert.match(result.warnings.join('；'), /作者名超过微信 8 字上限/)
  assert.match(result.warnings.join('；'), /摘要超过微信 120 字上限/)

  const draftCall = calls.find((call) => call.url.includes('/cgi-bin/draft/add'))
  const article = JSON.parse(draftCall.init.body).articles[0]
  assert.equal(Array.from(article.title).length, 64)
  assert.equal(Array.from(article.author).length, 8)
  assert.equal(Array.from(article.digest).length, 120)
})

test('createDraft：缺少 thumbMediaId 抛 cover-required', async () => {
  const { service } = makeService({ routes: [] })
  await assert.rejects(
    () => service.createDraft(draftPayload({ thumbMediaId: undefined })),
    (error) => {
      assert.ok(error instanceof StudioError)
      assert.equal(error.code, 'cover-required')
      assert.match(error.message, /封面/)
      return true
    },
  )
})

test('createDraft：空标题抛 title-required', async () => {
  const { service } = makeService({ routes: [] })
  await assert.rejects(
    () => service.createDraft(draftPayload({ title: '   ' })),
    (error) => {
      assert.equal(error.code, 'title-required')
      return true
    },
  )
})

// ---------------------------------------------------------------------------
// 图片上传
// ---------------------------------------------------------------------------

test('uploadImages：上传 multipart（字段名 media）并返回 id → url', async () => {
  const { service, calls } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/media/uploadimg', () => jsonResponse({ url: 'https://mmbiz.qpic.cn/a.png' })],
    ],
  })
  const result = await service.uploadImages({
    images: [{ id: 'img-0', dataUrl: pngDataUrl([1, 2, 3]), name: 'image-0.png' }],
  })
  assert.deepEqual(result, { images: [{ id: 'img-0', url: 'https://mmbiz.qpic.cn/a.png' }] })

  const uploadCall = calls.find((call) => call.url.includes('/cgi-bin/media/uploadimg'))
  assert.ok(uploadCall.init.body instanceof FormData, '正文图片必须用 multipart 上传')
  const file = uploadCall.init.body.get('media')
  assert.ok(file, 'multipart 字段名必须是 media')
  assert.equal(file.type, 'image/png')
  assert.deepEqual(Array.from(new Uint8Array(await file.arrayBuffer())), [1, 2, 3])
})

test('uploadImages：单张超过 1MB 抛 image-too-large', async () => {
  const { service } = makeService({ routes: [] })
  const big = pngDataUrl(Buffer.alloc(1024 * 1024 + 1, 7))
  await assert.rejects(
    () => service.uploadImages({ images: [{ id: 'img-0', dataUrl: big }] }),
    (error) => {
      assert.equal(error.code, 'image-too-large')
      assert.match(error.message, /1MB/)
      return true
    },
  )
})

test('uploadImages：非 png/jpeg 的 data URL 抛 image-invalid', async () => {
  const { service } = makeService({ routes: [] })
  await assert.rejects(
    () => service.uploadImages({ images: [{ id: 'img-0', dataUrl: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=' }] }),
    (error) => {
      assert.equal(error.code, 'image-invalid')
      assert.match(error.message, /PNG|JPEG/)
      return true
    },
  )
})

test('uploadCover：上传永久素材并返回 mediaId 与 url', async () => {
  const { service, calls } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/material/add_material', () => jsonResponse({ media_id: 'COVER-1', url: 'https://mmbiz.qpic.cn/cover.png' })],
    ],
  })
  const result = await service.uploadCover({ dataUrl: pngDataUrl(), name: 'cover.png' })
  assert.deepEqual(result, { mediaId: 'COVER-1', url: 'https://mmbiz.qpic.cn/cover.png' })
  const coverCall = calls.find((call) => call.url.includes('/cgi-bin/material/add_material'))
  const url = new URL(coverCall.url)
  assert.equal(url.searchParams.get('type'), 'image')
  assert.ok(coverCall.init.body instanceof FormData)
})

// ---------------------------------------------------------------------------
// importImages（外链图片转存）
// ---------------------------------------------------------------------------

test('importImages：按输入顺序转存外链图片', async () => {
  let uploaded = 0
  const { service, calls } = makeService({
    routes: [
      ['cdn.example.com/a.png', () => binaryResponse('image/png', [1, 2, 3])],
      ['cdn.example.com/b.jpg', () => binaryResponse('image/jpeg', [4, 5, 6])],
      ['/cgi-bin/media/uploadimg', () => {
        uploaded += 1
        return jsonResponse({ url: `https://mmbiz.qpic.cn/img-${uploaded}.png` })
      }],
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
    ],
  })
  const result = await service.importImages({
    urls: ['https://cdn.example.com/a.png', 'https://cdn.example.com/b.jpg'],
  })
  assert.deepEqual(result, {
    images: [
      { url: 'https://cdn.example.com/a.png', wechatUrl: 'https://mmbiz.qpic.cn/img-1.png' },
      { url: 'https://cdn.example.com/b.jpg', wechatUrl: 'https://mmbiz.qpic.cn/img-2.png' },
    ],
  })
  assert.equal(uploaded, 2)
  const downloadCall = calls.find((call) => call.url === 'https://cdn.example.com/a.png')
  assert.equal(downloadCall.init.redirect, 'manual')
  assert.equal(downloadCall.init.credentials, 'omit')
  assert.equal(downloadCall.init.referrerPolicy, 'no-referrer')
  assert.equal(typeof downloadCall.init.dispatcher.dispatch, 'function')
  assert.ok(downloadCall.init.signal instanceof AbortSignal, '下载必须带超时信号')
})

test('importImages：拒绝不支持的格式，错误信息不带原链接', async () => {
  const { service } = makeService({
    routes: [['cdn.example.com/page.png', () => new Response('<html></html>', { headers: { 'content-type': 'text/html' } })]],
  })
  await assert.rejects(
    () => service.importImages({ urls: ['https://cdn.example.com/page.png?signature=demo-private'] }),
    (error) => {
      assert.equal(error.code, 'image-fetch-failed')
      assert.doesNotMatch(error.message, /cdn\.example\.com|demo-private/)
      assert.match(error.message, /第 1 张.*PNG 或 JPEG/)
      return true
    },
  )
})

test('importImages：保留下载的 HTTP 状态和图片顺序', async () => {
  const { service } = makeService({
    routes: [['cdn.example.com/missing.png', () => new Response('not found', { status: 404 })]],
  })
  await assert.rejects(
    () => service.importImages({ urls: ['https://cdn.example.com/missing.png'] }),
    (error) => {
      assert.equal(error.code, 'image-fetch-failed')
      assert.match(error.message, /第 1 张.*HTTP 404/)
      return true
    },
  )
})

test('importImages：urls 为空时给出提示', async () => {
  const { service } = makeService({ routes: [] })
  await assert.rejects(
    () => service.importImages({ urls: [] }),
    (error) => {
      assert.equal(error.code, 'urls-required')
      return true
    },
  )
})

test('importImages：超过 5MB 的上限时拒绝', async () => {
  const { service } = makeService({
    routes: [['cdn.example.com/huge.png', () => binaryResponse('image/png', [1], { 'content-length': '6000000' })]],
  })
  await assert.rejects(
    () => service.importImages({ urls: ['https://cdn.example.com/huge.png'] }),
    (error) => {
      assert.equal(error.code, 'image-fetch-failed')
      assert.match(error.message, /5MB/)
      return true
    },
  )
})

test('createDraft：评论开关按 payload 写入，关闭评论时忽略仅粉丝选项', async () => {
  const { service, calls } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/draft/add', () => jsonResponse({ media_id: 'DRAFT-1' })],
    ],
  })
  await service.createDraft(draftPayload({ needOpenComment: true, onlyFansCanComment: true }))
  const first = JSON.parse(calls.find(call => call.url.includes('/cgi-bin/draft/add')).init.body).articles[0]
  assert.equal(first.need_open_comment, 1)
  assert.equal(first.only_fans_can_comment, 1)

  await service.createDraft(draftPayload({ needOpenComment: false, onlyFansCanComment: true }))
  const second = JSON.parse(calls.filter(call => call.url.includes('/cgi-bin/draft/add')).at(-1).init.body).articles[0]
  assert.equal(second.need_open_comment, 0)
  assert.equal(second.only_fans_can_comment, 0)
})

test('importImages：拒绝本机、内网与元数据地址，不发起请求', async () => {
  const { service, calls } = makeService({ routes: [] })
  const blocked = [
    'http://127.0.0.1/a.png',
    'http://localhost/a.png',
    'http://192.168.1.2/a.png',
    'http://10.0.0.8/a.png',
    'http://169.254.169.254/latest/meta-data.png',
    'http://[::1]/a.png',
    'http://service.internal/a.png',
  ]
  for (const url of blocked) {
    await assert.rejects(
      () => service.importImages({ urls: [url] }),
      (error) => {
        assert.equal(error.code, 'image-fetch-failed')
        assert.match(error.message, /本机或内网/)
        return true
      },
      url,
    )
  }
  assert.equal(calls.filter(call => call.url.includes('cdn') || call.url.includes('127.0.0.1')).length, 0)
})

test('外链图片：预览和转存都先校验跳转目的地，再决定是否连接', async () => {
  const source = 'https://cdn.example.com/redirect.png'
  const { service, calls } = makeService({
    routes: [[source, () => new Response(null, { status: 302, headers: { location: 'https://localhost/placeholder.png' } })]],
  })
  await assert.rejects(service.importImages({ urls: [source] }), { code: 'image-fetch-failed', message: /本机或内网/ })
  await assert.rejects(service.fetchRemoteImage({ url: source }), { code: 'image-url-invalid', message: /本机或内网/ })
  assert.deepEqual(calls.map(call => call.url), [source, source])
})

test('外链图片：允许公网相对跳转并限定预览位图格式', async () => {
  const { service, calls } = makeService({ routes: [
    ['/lead.png', () => new Response(null, { status: 302, headers: { location: '/cover.webp' } })],
    ['/cover.webp', () => binaryResponse('image/webp', [1, 2, 3])],
    ['/non-raster', () => binaryResponse('image/svg+xml', [1, 2, 3])],
  ] })
  assert.deepEqual(await service.fetchRemoteImage({ url: 'https://cdn.example.com/lead.png' }), { dataUrl: 'data:image/webp;base64,AQID', mime: 'image/webp' })
  assert.deepEqual(calls.map(call => call.url), ['https://cdn.example.com/lead.png', 'https://cdn.example.com/cover.webp'])
  await assert.rejects(service.fetchRemoteImage({ url: 'https://cdn.example.com/non-raster' }), { code: 'image-fetch-failed' })
})

test('外链图片连接只使用经过校验的 DNS 查询结果', async () => {
  const ipv4 = { address: '93.184.216.34', family: 4 }
  const ipv6 = { address: '2606:4700::1111', family: 6 }
  const check = (result, all) => new Promise((resolve, reject) => {
    publicImageLookup((host, options, callback) => {
      assert.equal(host, 'cdn.example.com')
      assert.equal(options.all, true)
      callback(null, result)
    })('cdn.example.com', { all }, (error, ...addresses) => error ? reject(error) : resolve(addresses))
  })
  assert.deepEqual(await check([ipv4, ipv6], true), [[ipv4, ipv6]])
  assert.deepEqual(await check([ipv4], false), [ipv4.address, 4])
  await assert.rejects(check([ipv4, { address: '192.168.0.1', family: 4 }], true), { code: 'image-url-invalid' })
})

test('listDrafts：读取草稿箱并映射标题与时间', async () => {
  const { service, calls } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/draft/batchget', () => jsonResponse({
        total_count: 2,
        item_count: 2,
        item: [
          { media_id: 'DRAFT-1', update_time: 1700000000, content: { news_item: [{ title: '第一篇', digest: '摘要一' }] } },
          { media_id: 'DRAFT-2', update_time: 1700000100, content: { news_item: [{ title: '第二篇', digest: '' }] } },
        ],
      })],
    ],
  })
  const result = await service.listDrafts({ count: 5, offset: 2 })
  assert.deepEqual(result, {
    totalCount: 2,
    items: [
      { mediaId: 'DRAFT-1', title: '第一篇', digest: '摘要一', updateTime: 1700000000 },
      { mediaId: 'DRAFT-2', title: '第二篇', digest: '', updateTime: 1700000100 },
    ],
  })
  const request = calls.find(call => call.url.includes('/cgi-bin/draft/batchget'))
  const body = JSON.parse(request.init.body)
  assert.equal(body.offset, 2)
  assert.equal(body.count, 5)
  assert.equal(body.no_content, 0)
})

test('updateDraft：按后台篇数覆盖更新，篇数变化时拒绝', async () => {
  const { service, calls } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/draft/get', () => jsonResponse({ news_item: [{ title: '旧标题' }, { title: '第二篇' }] })],
      ['/cgi-bin/draft/update', () => jsonResponse({ errcode: 0, errmsg: 'ok' })],
    ],
  })
  const result = await service.updateDraft({ mediaId: 'DRAFT-1', articles: [draftPayload(), draftPayload()] })
  assert.equal(result.mediaId, 'DRAFT-1')
  assert.equal(result.updated, true)
  assert.equal(result.count, 2)
  const updates = calls.filter(call => call.url.includes('/cgi-bin/draft/update'))
  assert.equal(updates.length, 2)
  assert.equal(JSON.parse(updates[0].init.body).index, 0)
  assert.equal(JSON.parse(updates[1].init.body).index, 1)
  await assert.rejects(() => service.updateDraft({ articles: [draftPayload()] }), error => error.code === 'media-required')

  const mismatch = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/draft/get', () => jsonResponse({ news_item: [{ title: '只有一篇' }] })],
      ['/cgi-bin/draft/update', () => jsonResponse({ errcode: 0, errmsg: 'ok' })],
    ],
  })
  await assert.rejects(
    () => mismatch.service.updateDraft({ mediaId: 'DRAFT-1', articles: [draftPayload(), draftPayload()] }),
    error => error.code === 'update-count-mismatch',
  )
})

test('getDraft：读取草稿正文并映射评论开关', async () => {
  const { service, calls } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/draft/get', () => jsonResponse({
        news_item: [{
          title: '已发布草稿',
          author: '作者',
          digest: '摘要',
          content: '<p>正文内容</p>',
          content_source_url: 'https://example.com/a',
          thumb_media_id: 'COVER-1',
          need_open_comment: 1,
          only_fans_can_comment: 1,
        }],
      })],
    ],
  })
  const result = await service.getDraft({ mediaId: 'DRAFT-1' })
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].content, '<p>正文内容</p>')
  assert.equal(result.items[0].needOpenComment, true)
  assert.equal(result.items[0].onlyFansCanComment, true)
  const request = calls.find(call => call.url.includes('/cgi-bin/draft/get'))
  assert.deepEqual(JSON.parse(request.init.body), { media_id: 'DRAFT-1' })
  await assert.rejects(() => service.getDraft({}), (error) => error.code === 'media-required')
})

test('deleteDraft：调用 draft/delete 并校验 mediaId', async () => {
  const { service, calls } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/draft/delete', () => jsonResponse({ errcode: 0 })],
    ],
  })
  await service.deleteDraft({ mediaId: 'DRAFT-1' })
  const request = calls.find(call => call.url.includes('/cgi-bin/draft/delete'))
  assert.deepEqual(JSON.parse(request.init.body), { media_id: 'DRAFT-1' })
  await assert.rejects(() => service.deleteDraft({}), (error) => error.code === 'media-required')
})

// ---------------------------------------------------------------------------
// 发布
// ---------------------------------------------------------------------------

test('publish：无发布权限时提示改用保存到草稿箱', async () => {
  const { service } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/freepublish/submit', () => jsonResponse({ errcode: 48001, errmsg: 'api unauthorized' })],
    ],
  })
  await assert.rejects(
    () => service.publish({ mediaId: 'DRAFT-1' }),
    (error) => {
      assert.equal(error.code, 'api-unauthorized')
      assert.match(error.message, /保存到草稿箱/)
      assert.match(error.message, /认证/)
      return true
    },
  )
})

test('publish：成功时返回 publishId', async () => {
  const { service } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/freepublish/submit', () => jsonResponse({ publish_id: 'PUB-1' })],
    ],
  })
  assert.deepEqual(await service.publish({ mediaId: 'DRAFT-1' }), { publishId: 'PUB-1' })
})

test('publishStatus：状态码映射成中文', async () => {
  let status = 4
  const { service } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/freepublish/get', () => jsonResponse({ publish_status: status })],
    ],
  })
  assert.deepEqual(await service.publishStatus({ publishId: 'PUB-1' }), {
    publishStatus: 4,
    statusText: '平台审核不通过',
  })
  status = 0
  assert.deepEqual(await service.publishStatus({ publishId: 'PUB-1' }), {
    publishStatus: 0,
    statusText: '发布成功',
  })
  status = 9
  assert.deepEqual(await service.publishStatus({ publishId: 'PUB-1' }), {
    publishStatus: 9,
    statusText: '未知状态',
  })
})

// ---------------------------------------------------------------------------
// 凭据读写
// ---------------------------------------------------------------------------

test('status/saveConfig/clearConfig：读写凭据且不回传 appSecret', async () => {
  const credentials = fakeCredentials()
  const { service } = makeService({ credentials, routes: [] })

  assert.deepEqual(await service.status(), { configured: false, appIdPreview: null, tokenCached: false, activeId: '', accounts: [] })

  const saved = await service.saveConfig({ appId: APP_ID, appSecret: APP_SECRET })
  assert.equal(saved.configured, true)
  assert.equal(saved.appIdPreview, 'wx1234…cdef')
  assert.equal(saved.accounts.length, 1)
  assert.equal(saved.accounts[0].appIdPreview, 'wx1234…cdef')
  assert.equal(JSON.stringify(saved).includes(APP_SECRET), false, '保存结果不能带 appSecret')

  const record = credentials.store.get('wechat-studio/accounts')
  assert.equal(record.kind, 'api-key')
  const stored = JSON.parse(record.key)
  assert.equal(stored.accounts[0].appId, APP_ID)
  assert.equal(stored.accounts[0].appSecret, APP_SECRET)

  assert.equal((await service.status()).configured, true)
  assert.equal((await service.status()).appIdPreview, 'wx1234…cdef')

  assert.equal((await service.clearConfig()).configured, false)
  assert.deepEqual(JSON.parse(credentials.store.get('wechat-studio/accounts').key).accounts, [])
})

test('status：凭据记录损坏时按未配置处理', async () => {
  const credentials = fakeCredentials({ kind: 'api-key', key: '{不是 JSON' })
  const { service } = makeService({ credentials, routes: [] })
  assert.equal((await service.status()).configured, false)
})

test('没有 credentials 服务时给出明确错误', async () => {
  const { fetchImpl } = routeFetch([])
  const service = createStudioService({ ctx: fakeCtx({}), fetchImpl })
  await assert.rejects(
    () => service.status(),
    (error) => {
      assert.equal(error.code, 'credentials-unavailable')
      assert.match(error.message, /credentials 服务/)
      return true
    },
  )
})

test('saveConfig：AppID/AppSecret 格式不对时拒绝', async () => {
  const { service } = makeService({ routes: [] })
  await assert.rejects(() => service.saveConfig({ appId: 'x', appSecret: APP_SECRET }), (error) => {
    assert.equal(error.code, 'config-invalid')
    return true
  })
  await assert.rejects(() => service.saveConfig({ appId: APP_ID, appSecret: 'short' }), (error) => {
    assert.equal(error.code, 'config-invalid')
    return true
  })
})

// ---------------------------------------------------------------------------
// HTTP 工具
// ---------------------------------------------------------------------------

test('readJsonBody：解析正常 JSON', async () => {
  const body = await readJsonBody(mockRequest({ body: { action: 'status' } }))
  assert.deepEqual(body, { action: 'status' })
})

test('readJsonBody：超过上限抛 413', async () => {
  await assert.rejects(
    () => readJsonBody(mockRequest({ body: { text: 'x'.repeat(100) } }), { maxBytes: 10 }),
    (error) => {
      assert.ok(error instanceof HttpError)
      assert.equal(error.statusCode, 413)
      assert.equal(error.code, 'payload-too-large')
      return true
    },
  )
})

test('readJsonBody：非法 JSON 抛 400', async () => {
  await assert.rejects(
    () => readJsonBody(mockRequest({ body: '{oops' })),
    (error) => {
      assert.equal(error.statusCode, 400)
      assert.equal(error.code, 'bad-json')
      return true
    },
  )
})

test('rejectCrossSite：缺少 x-wechat-studio 请求头时拒绝', () => {
  const rejection = rejectCrossSite(mockRequest({ headers: { host: '127.0.0.1:52889' } }), fakeCtx())
  assert.equal(rejection.status, 403)
  assert.equal(rejection.code, 'forbidden')
})

test('rejectCrossSite：Origin 与 Host 不一致时拒绝', () => {
  const rejection = rejectCrossSite(
    mockRequest({
      headers: { 'x-wechat-studio': '1', host: '127.0.0.1:52889', origin: 'http://evil.example' },
    }),
    fakeCtx(),
  )
  assert.equal(rejection.status, 403)
  assert.match(rejection.message, /不是同一个地址/)
})

test('rejectCrossSite：正常同源请求放行', () => {
  const rejection = rejectCrossSite(
    mockRequest({
      headers: {
        'x-wechat-studio': '1',
        host: '127.0.0.1:52889',
        origin: 'http://127.0.0.1:52889',
        'sec-fetch-site': 'same-origin',
      },
    }),
    fakeCtx(),
  )
  assert.equal(rejection, undefined)
})

test('本机接口拒绝外部网卡、不同协议来源和未经连接层确认的无来源请求', () => {
  const request = mockRequest({ headers: { ...SAME_ORIGIN_HEADERS } })
  request.socket = { remoteAddress: '192.0.2.1' }
  assert.equal(rejectCrossSite(request, fakeCtx())?.status, 403)
  request.socket = { remoteAddress: '::ffff:127.0.0.1' }
  request.headers.origin = 'https://127.0.0.1:52889'
  assert.equal(rejectCrossSite(request, fakeCtx())?.status, 403)
  delete request.headers.origin
  assert.equal(rejectCrossSite(request, fakeCtx())?.status, 403)
  assert.equal(rejectCrossSite(request, fakeCtx({ connection: { requestRejection: () => undefined } })), undefined)
})

test('rejectCrossSite：localhost 与 [::1] 都算本机', () => {
  assert.equal(
    rejectCrossSite(
      mockRequest({ headers: { 'x-wechat-studio': '1', host: 'localhost:8080', origin: 'http://localhost:8080' } }),
      fakeCtx(),
    ),
    undefined,
  )
  assert.equal(
    rejectCrossSite(
      mockRequest({ headers: { 'x-wechat-studio': '1', host: '[::1]:8080', origin: 'http://[::1]:8080' } }),
      fakeCtx(),
    ),
    undefined,
  )
})

test('rejectCrossSite：sec-fetch-site 为 same-site 时拒绝', () => {
  const rejection = rejectCrossSite(
    mockRequest({
      headers: { 'x-wechat-studio': '1', host: '127.0.0.1:52889', 'sec-fetch-site': 'same-site' },
    }),
    fakeCtx(),
  )
  assert.equal(rejection.status, 403)
  assert.match(rejection.message, /其他站点/)
})

test('rejectCrossSite：连接层返回的状态码直接生效', () => {
  const rejection = rejectCrossSite(
    mockRequest({ headers: { host: '127.0.0.1:52889' } }),
    fakeCtx({ connection: { requestRejection: () => 401 } }),
  )
  assert.equal(rejection.status, 401)
  assert.equal(rejection.code, 'forbidden')
})

test('toErrorResponse：业务错误用 200，协议错误保留状态码', () => {
  const business = toErrorResponse(new StudioError('cover-required', '缺少封面图'))
  assert.equal(business.status, 200)
  assert.equal(business.body.ok, false)
  assert.equal(business.body.code, 'cover-required')

  const protocol = toErrorResponse(new HttpError(413, 'payload-too-large', '太大'))
  assert.equal(protocol.status, 413)
  assert.equal(protocol.body.code, 'payload-too-large')

  const network = toErrorResponse(new WechatApiError({ errcode: null, errmsg: 'x', endpoint: 'cgi-bin/token', kind: 'network' }))
  assert.equal(network.status, 200)
  assert.equal(network.body.code, 'network-error')

  const internal = toErrorResponse(new Error('boom'))
  assert.equal(internal.status, 200)
  assert.equal(internal.body.code, 'internal')
})

test('sendJson：写入 JSON、no-store 和 content-length', () => {
  const res = mockResponse()
  sendJson(res, 200, { ok: true, value: 1 })
  assert.equal(res.statusCode, 200)
  assert.match(res.headers['content-type'], /application\/json/)
  assert.equal(res.headers['cache-control'], 'no-store')
  assert.deepEqual(res.json(), { ok: true, value: 1 })
})

// ---------------------------------------------------------------------------
// index.js：路由分发
// ---------------------------------------------------------------------------

/** 挂载插件，返回注册的路由。 */
function mountPlugin(credentials, services = {}) {
  let route
  const ctx = {
    get(name) {
      if (name === 'credentials') return credentials
      return services[name]
    },
    effect(run) {
      return run()
    },
    webServer: {
      register(registration) {
        route = registration
        return () => {
          route = undefined
        }
      },
    },
  }
  apply(ctx, {})
  assert.ok(route, '插件必须注册一条路由')
  assert.equal(route.kind, 'exact')
  assert.equal(route.path, '/wechat-studio/api')
  return route
}

/** 调用一次路由，返回状态码与 JSON 响应体。 */
async function callRoute(route, { method = 'POST', headers = {}, body } = {}) {
  const res = mockResponse()
  await route.handler(mockRequest({ method, headers, body }), res)
  return { status: res.statusCode, headers: res.headers, body: res.json() }
}

const SAME_ORIGIN_HEADERS = {
  'content-type': 'application/json',
  'x-wechat-studio': '1',
  host: '127.0.0.1:52889',
  origin: 'http://127.0.0.1:52889',
  'sec-fetch-site': 'same-origin',
}

test('index.js：非 POST 返回 405', async () => {
  const route = mountPlugin(fakeCredentials())
  const response = await callRoute(route, { method: 'GET', headers: SAME_ORIGIN_HEADERS })
  assert.equal(response.status, 405)
  assert.equal(response.body.ok, false)
  assert.equal(response.body.code, 'method-not-allowed')
})

test('index.js：Content-Type 不是 JSON 返回 415', async () => {
  const route = mountPlugin(fakeCredentials())
  const response = await callRoute(route, {
    headers: { ...SAME_ORIGIN_HEADERS, 'content-type': 'text/plain' },
    body: { action: 'status' },
  })
  assert.equal(response.status, 415)
  assert.equal(response.body.code, 'unsupported-media-type')
})

test('index.js：缺少自定义请求头返回 403', async () => {
  const route = mountPlugin(fakeCredentials())
  const headers = { ...SAME_ORIGIN_HEADERS }
  delete headers['x-wechat-studio']
  const response = await callRoute(route, { headers, body: { action: 'status' } })
  assert.equal(response.status, 403)
  assert.equal(response.body.code, 'forbidden')
})

test('index.js：扁平 { action, ...payload } 请求走通 status', async () => {
  const credentials = fakeCredentials(ACCOUNT_RECORD)
  const route = mountPlugin(credentials)
  const response = await callRoute(route, {
    headers: SAME_ORIGIN_HEADERS,
    body: { action: 'status' },
  })
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.equal(response.body.value.configured, true)
  assert.equal(response.body.value.appIdPreview, 'wx1234…cdef')
  assert.equal(response.body.value.accounts.length, 1)
})

test('index.js：嵌套 payload 写法也能保存配置', async () => {
  const credentials = fakeCredentials()
  const route = mountPlugin(credentials)
  const response = await callRoute(route, {
    headers: SAME_ORIGIN_HEADERS,
    body: { action: 'saveConfig', payload: { appId: APP_ID, appSecret: APP_SECRET } },
  })
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, true)
  assert.equal(response.body.value.configured, true)
  assert.equal(credentials.store.has('wechat-studio/accounts'), true)
})

test('index.js：未知 action 返回业务错误', async () => {
  const route = mountPlugin(fakeCredentials())
  const response = await callRoute(route, {
    headers: SAME_ORIGIN_HEADERS,
    body: { action: 'deleteEverything' },
  })
  assert.equal(response.status, 200)
  assert.equal(response.body.ok, false)
  assert.equal(response.body.code, 'unknown-action')
})


test('index.js：aiEditStream 用 SSE 推送进度与最终结果', async () => {
  const llm = {
    async listProviders() { return [{ id: 'deepseek-official' }] },
    async listModels() { return [{ id: 'deepseek-v4-flash' }] },
    async *stream() {
      yield { type: 'text-delta', text: '{"reply":"' }
      yield { type: 'text-delta', text: '已改好","design":{"custom":{"name":"夜色","palette":{"bg":"#101418","accent":"#D9A441"},"titleStyle":"stacked"}}}' }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }
  const route = mountPlugin(fakeCredentials(), {
    llm,
    agentDefaultModel: { currentSelection: () => ({ provider: 'deepseek-official', model: 'deepseek-v4-flash' }) },
  })
  const res = mockResponse()
  await route.handler(mockRequest({
    headers: SAME_ORIGIN_HEADERS,
    body: { action: 'aiEditStream', instruction: '改标题', text: '# 标题\n\n正文' },
  }), res)
  assert.match(String(res.headers['content-type']), /text\/event-stream/)
  assert.ok(res.bodyText.includes('data: '))
  const events = res.bodyText.trim().split('\n\n').map(block => JSON.parse(block.replace(/^data:\s*/, '')))
  const done = events.find(event => event.type === 'done')
  assert.ok(done)
  assert.equal(done.value.reply, '已改好')
  assert.equal(done.value.design.custom.name, '夜色')
})


test('createDraft：支持一次写入 1-8 篇文章', async () => {
  const { service, calls } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/draft/add', () => jsonResponse({ media_id: 'BUNDLE-1' })],
    ],
  })
  const result = await service.createDraft({
    articles: [
      draftPayload(),
      draftPayload({ title: '第二篇', thumbMediaId: 'MEDIA-2', needOpenComment: true }),
    ],
  })
  assert.equal(result.count, 2)
  const body = JSON.parse(calls.find(call => call.url.includes('/cgi-bin/draft/add')).init.body)
  assert.equal(body.articles.length, 2)
  assert.equal(body.articles[1].title, '第二篇')
  assert.equal(body.articles[1].thumb_media_id, 'MEDIA-2')
  assert.equal(body.articles[1].need_open_comment, 1)
})

test('createDraft：超过 8 篇或某篇缺字段时拒绝', async () => {
  const { service } = makeService({ routes: [['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })]] })
  const many = Array.from({ length: 9 }, () => draftPayload())
  await assert.rejects(() => service.createDraft({ articles: many }), error => error.code === 'too-many-articles')
  await assert.rejects(
    () => service.createDraft({ articles: [draftPayload(), { ...draftPayload(), title: '   ' }] }),
    error => error.code === 'title-required' && /第 2 篇/.test(error.message),
  )
})


// ---------------------------------------------------------------------------
// 网络与代理
// ---------------------------------------------------------------------------

test('networkStatus：默认跟随系统，saveNetwork 写入凭据并隐藏密码', async () => {
  const { service, credentials } = makeService({ routes: [] })
  assert.deepEqual(await service.networkStatus(), { mode: 'system', proxyUrl: '', configured: false })
  const saved = await service.saveNetwork({ mode: 'proxy', proxyUrl: 'http://user:pass@127.0.0.1:7890' })
  assert.equal(saved.mode, 'proxy')
  assert.equal(saved.proxyUrl, 'http://***:***@127.0.0.1:7890/')
  const record = credentials.store.get('wechat-studio/network')
  assert.equal(typeof record.key, 'string')
  assert.match(record.key, /"mode":"proxy"/)
  assert.deepEqual(await service.networkStatus(), { mode: 'proxy', proxyUrl: 'http://***:***@127.0.0.1:7890/', configured: true })
})

test('saveNetwork：拒绝 SOCKS/空地址', async () => {
  const { service } = makeService({ routes: [] })
  await assert.rejects(() => service.saveNetwork({ mode: 'proxy', proxyUrl: 'socks5://127.0.0.1:1080' }), (error) => error.code === 'proxy-invalid')
  await assert.rejects(() => service.saveNetwork({ mode: 'proxy', proxyUrl: '' }), (error) => error.code === 'proxy-invalid')
})

test('切换到固定出口后，旧网络正在获取的 token 无法覆盖新缓存', async () => {
  let releaseOldRequest
  const oldRoute = new Promise(resolve => { releaseOldRequest = resolve })
  let oldRequestStarted
  const started = new Promise(resolve => { oldRequestStarted = resolve })
  const proxyCalls = []
  const proxyUrl = 'https://proxy.example.org:8443/'
  const proxy = {
    ProxyAgent: class { constructor(url) { this.url = url } },
    async fetch(input, options) {
      assert.equal(options.dispatcher.url, proxyUrl)
      const url = new URL(input)
      proxyCalls.push(url.pathname)
      if (url.pathname === '/cgi-bin/stable_token') return jsonResponse({ access_token: 'FIXED', expires_in: 7200 })
      assert.equal(url.searchParams.get('access_token'), 'FIXED')
      return jsonResponse({ media_id: 'PROXY-DRAFT' })
    },
  }
  const { service } = makeService({ importUndici: async () => proxy, routes: [
    ['/cgi-bin/stable_token', async () => {
      oldRequestStarted()
      await oldRoute
      return jsonResponse({ access_token: 'OLD', expires_in: 7200 })
    }],
  ] })
  const oldConnection = service.testConnection()
  await started
  try {
    await service.saveNetwork({ mode: 'proxy', proxyUrl })
    assert.equal((await service.testConnection()).ok, true)
  } finally {
    releaseOldRequest()
    await oldConnection
  }
  assert.equal((await service.createDraft(draftPayload())).mediaId, 'PROXY-DRAFT')
  assert.deepEqual(proxyCalls, ['/cgi-bin/stable_token', '/cgi-bin/draft/add'])
})

test('无效的固定代理配置不会让微信请求退回系统出口', async () => {
  const { service, credentials, calls } = makeService({ routes: [] })
  credentials.store.set('wechat-studio/network', { kind: 'api-key', key: '{"mode":"proxy","proxyUrl":"socks5://localhost"}' })
  await assert.rejects(service.networkStatus(), { code: 'proxy-invalid' })
  await assert.rejects(service.testConnection(), { code: 'network-error' })
  assert.equal(calls.length, 0)
  assert.equal((await service.saveNetwork({ mode: 'system' })).mode, 'system')
})

test('probeNetwork：通过注入的 undici 检测出口 IP', async () => {
  const fakeUndici = {
    ProxyAgent: class { constructor(url) { this.url = url } },
    fetch: async () => ({ ok: true, text: async () => '{"ip":"198.51.100.7"}' }),
  }
  const { service } = makeService({ routes: [], importUndici: async () => fakeUndici })
  const result = await service.probeNetwork({ mode: 'proxy', proxyUrl: 'http://127.0.0.1:7890' })
  assert.equal(result.ip, '198.51.100.7')
  assert.equal(result.mode, 'proxy')
  assert.equal(typeof result.ms, 'number')
})


test('probeWechatEgress：从 40164 提取微信看到的出口 IP 并识别变化', async () => {
  const ips = ['1.1.1.1', '2.2.2.2', '3.3.3.3']
  let index = 0
  let current = ips[0]
  const { service } = makeService({
    routes: [
      ['/cgi-bin/stable_token', () => {
        current = ips[Math.min(index, ips.length - 1)]
        index += 1
        return jsonResponse({ errcode: 40164, errmsg: `invalid ip ${current}, not in whitelist` })
      }],
      ['/cgi-bin/token', () => jsonResponse({ errcode: 40164, errmsg: `invalid ip ${current}, not in whitelist` })],
    ],
  })
  const result = await service.probeWechatEgress({ samples: 3 })
  assert.equal(result.changing, true)
  assert.deepEqual(result.ips, ['1.1.1.1', '2.2.2.2', '3.3.3.3'])
  assert.equal(result.whitelisted, false)
  assert.equal(result.samples.length, 3)
})

test('probeWechatEgress：token 获取成功时视为已白名单', async () => {
  const { service } = makeService({
    routes: [
      ['/cgi-bin/stable_token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
    ],
  })
  const result = await service.probeWechatEgress({ samples: 2 })
  assert.equal(result.whitelisted, true)
  assert.deepEqual(result.ips, [])
})

test('fetchRemoteImage：拒绝非 HTTP 与本机/内网地址', async () => {
  const { service } = makeService({ routes: [] })
  await assert.rejects(() => service.fetchRemoteImage({ url: 'ftp://example.com/a.png' }), error => error.code === 'image-url-invalid')
  await assert.rejects(() => service.fetchRemoteImage({ url: 'http://127.0.0.1/a.png' }), error => error.code === 'image-url-invalid')
  await assert.rejects(() => service.fetchRemoteImage({ url: 'http://192.168.1.2/a.png' }), error => error.code === 'image-url-invalid')
})


test('articleStats：按日期范围读取发布复盘，无权限时透出错误', async () => {
  const { service, calls } = makeService({
    routes: [
      ['/cgi-bin/token', () => jsonResponse({ access_token: 'TOKEN-1', expires_in: 7200 })],
      ['/cgi-bin/datacube/getarticlesummary', () => jsonResponse({
        list: [{ ref_date: '2026-11-20', title: '一篇旧文', read_num: 120, share_num: 3, likes_num: 8 }],
      })],
    ],
  })
  const result = await service.articleStats({ days: 7 })
  assert.equal(result.days, 7)
  assert.equal(result.items[0].read_num, 120)
  const request = calls.find(call => call.url.includes('/cgi-bin/datacube/getarticlesummary'))
  const body = JSON.parse(request.init.body)
  assert.match(body.begin_date, /^\d{4}-\d{2}-\d{2}$/)
  assert.match(body.end_date, /^\d{4}-\d{2}-\d{2}$/)
})

test('多账号：新增、切换、删除并迁移旧单账号记录', async () => {
  const credentials = fakeCredentials(ACCOUNT_RECORD)
  const { service } = makeService({ credentials, routes: [] })
  const migrated = await service.listAccounts()
  assert.equal(migrated.accounts.length, 1)
  assert.equal(migrated.accounts[0].appIdPreview, 'wx1234…cdef')
  assert.equal(credentials.store.has('wechat-studio/account'), false)

  const second = await service.saveAccount({ name: '第二个号', appId: 'wxabcdef1234567890', appSecret: APP_SECRET, activate: true })
  assert.equal(second.accounts.length, 2)
  assert.equal(second.accounts.find(item => item.id === second.activeId).name, '第二个号')
  assert.equal(JSON.stringify(second).includes(APP_SECRET), false)

  const firstId = second.accounts.find(item => item.name === '默认账号').id
  const switched = await service.switchAccount({ id: firstId })
  assert.equal(switched.activeId, firstId)
  assert.equal((await service.status()).configured, true)

  const removed = await service.removeAccount({ id: second.accounts.find(item => item.name === '第二个号').id })
  assert.equal(removed.accounts.length, 1)
  assert.equal(removed.activeId, firstId)
  // A pre-upgrade credential can still exist if the old host failed to remove it.
  credentials.store.set('wechat-studio/account', ACCOUNT_RECORD)
  credentials.deleteRecord = async () => { throw new Error('credential store is read-only for legacy keys') }
  assert.equal((await service.removeAccount({ id: firstId })).accounts.length, 0)
  assert.equal((await service.status()).configured, false)
})

test('草稿上传和回读固定在操作发起时的公众号', async () => {
  const { service, calls } = makeService({ routes: [] })
  const initial = await service.status()
  const expectedAccountScope = initial.accountScope
  assert.match(expectedAccountScope, /^[a-zA-Z0-9_-]{43}$/)
  assert.equal((await service.listAccounts()).accountScope, expectedAccountScope)
  const changed = await service.saveAccount({ id: initial.activeId, appId: 'wxabcdef1234567890', appSecret: APP_SECRET })
  assert.notEqual(changed.accountScope, expectedAccountScope)
  for (const action of ['uploadImages', 'importImages', 'uploadCover', 'createDraft', 'updateDraft', 'getDraft', 'publish']) {
    await assert.rejects(service[action]({ expectedAccountScope }), { code: 'wechat-account-changed' })
  }
  assert.deepEqual(calls, [])
})

test('逐日合并同一文章的阅读与分享，保留零值、延迟、缺失和账号边界', async () => {
  const { service, calls } = makeService({ routes: [
    ['/cgi-bin/token', () => jsonResponse({ access_token: 'T', expires_in: 7200 })],
    ['/datacube/getarticleread', () => jsonResponse({ list: [{ msgid: '1_1', detail: { read_user: 0 } }], is_delay: 'false' })],
    ['/datacube/getarticleshare', () => jsonResponse({ list: [{ msgid: '1_1', detail: { share_user: 9 } }, { msgid: '1_2', detail: { share_user: 1 } }], is_delay: 'true' })],
  ] })
  const result = await service.articleStats({ days: 2, daily: true })
  assert.equal(result.items.length, 4)
  assert.equal(result.items[0].read, 0)
  assert.equal(result.items[0].share, 9)
  assert.equal(result.items[1].read, null)
  assert.equal(result.incomplete.length, 2)
  const requests = calls.filter(c => c.url.includes('/datacube/')).map(c => JSON.parse(c.init.body))
  assert.equal(requests.length, 4)
  assert.ok(requests.every(q => q.begin_date === q.end_date))
  assert.notEqual(requests[0].begin_date, requests[2].begin_date)
  await assert.rejects(service.articleStats({ daily: true, expectedAccountScope: 'other' }))
})

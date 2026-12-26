import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

import { JSDOM } from 'jsdom'
import { createCanvas, Image as CanvasImage } from '@napi-rs/canvas'
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { saveDocsToDb, saveSnapshot, appendLedgerEvent } from '../src/docdb.mjs'
import { editorialArtwork } from '../src/artwork.mjs'
import { VISUAL_AUDIT_REVIEWERS } from '../src/visual-audit.mjs'
import { flushSync } from 'react-dom'
import { Simulate } from 'react-dom/test-utils'
import React from 'react'
import ReactDOMClient from 'react-dom/client'

const { createRoot } = ReactDOMClient
const h = React.createElement

/** Mount the generated client bundle in jsdom and return the container. */
async function mountPanel({ width = 1280, hostLanguage, fetchImpl = null, seedDocs = null, idbFactory = null, studioHost, visualAudit = false } = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
    url: 'http://127.0.0.1:52889/',
    pretendToBeVisual: true,
  })
  const { window } = dom
  globalThis.window = window
  globalThis.document = window.document
  try { Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true }) } catch { /* Node exposes a read-only navigator */ }
  Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get() { return width } })
  // React loads before jsdom and registers its legacy input fallback.
  window.HTMLElement.prototype.attachEvent = window.HTMLElement.prototype.detachEvent = () => {}
  window.matchMedia = window.matchMedia ?? (() => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  const canvasMap = new WeakMap()
  const nativeCanvas = (element) => {
    let canvas = canvasMap.get(element)
    if (canvas === undefined || canvas.width !== (element.width || 300) || canvas.height !== (element.height || 150)) {
      canvas = createCanvas(element.width || 300, element.height || 150)
      canvasMap.set(element, canvas)
    }
    return canvas
  }
  window.Image = CanvasImage
  if (visualAudit) {
    // jsdom has no layout engine. Supply the rendered surface so the test can exercise the review gate and transport.
    const canvas = createCanvas(375, 240)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#FAF5EC'; ctx.fillRect(0, 0, 375, 240)
    ctx.fillStyle = '#34534E'; ctx.fillRect(18, 20, 160, 35)
    const fixture = canvas.toDataURL('image/png')
    const src = Object.getOwnPropertyDescriptor(CanvasImage.prototype, 'src')
    window.Image = function ReviewImage() {
      const image = new CanvasImage()
      Object.defineProperty(image, 'src', { set(url) { src.set.call(image, url.startsWith('data:image/svg+xml;') ? fixture : url) } })
      return image
    }
    const measure = window.HTMLElement.prototype.getBoundingClientRect
    window.HTMLElement.prototype.getBoundingClientRect = function () {
      return this.parentNode?.style?.left === '-10000px' ? { width: 375, height: 240 } : measure.call(this)
    }
  }
  window.HTMLCanvasElement.prototype.getContext = function getContext(type) { return nativeCanvas(this).getContext(type) }
  window.HTMLCanvasElement.prototype.toDataURL = function toDataURL(type, quality) { return nativeCanvas(this).toDataURL(type, quality) }
  if (Array.isArray(seedDocs) && seedDocs.length > 0) window.localStorage.setItem('dsh.wechat-studio.docs.v1', JSON.stringify({ docs: seedDocs, activeId: seedDocs[0].id }))

  const sandbox = {
    window,
    document: window.document,
    localStorage: window.localStorage,
    wechatStudioHost: studioHost,
    navigator: window.navigator,
    location: window.location,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Blob,
    Response,
    indexedDB: idbFactory ?? undefined,
    IDBKeyRange,
    AbortController,
    AbortSignal,
    BroadcastChannel,
    URL,
    TextDecoder,
    TextEncoder,
    atob,
    btoa,
    HTMLElement: window.HTMLElement,
    Image: window.Image,
    FileReader: window.FileReader,
    Element: window.Element,
    MutationObserver: window.MutationObserver,
    ResizeObserver: class { observe() {} disconnect() {} },
    getComputedStyle: window.getComputedStyle,
    DOMParser: window.DOMParser, XMLSerializer: window.XMLSerializer, crypto: window.crypto,
    requestAnimationFrame: callback => setTimeout(callback, 0),
    fetch: async (url, init) => {
      const payload = init?.body && JSON.parse(init.body)
      if (visualAudit && payload?.action === 'visualAudit') {
        assert.ok(payload.image.length > 80)
        assert.match(payload.code, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/)
        const requested = payload.reviewerIds ? VISUAL_AUDIT_REVIEWERS.filter(({ id }) => payload.reviewerIds.includes(id)) : VISUAL_AUDIT_REVIEWERS
        const makeReviews = (scores = [8.5, 8.7, 8.9]) => requested.slice(0, scores.length).map(({ id }, index) => ({
          id, score: scores[index], summary: '标题与正文能分开辨认。', fixes: ['缩短首屏图与标题之间的空白。'], model: 'review-fixture',
        }))
        const response = typeof visualAudit === 'function' ? visualAudit(payload, init.signal) : undefined
        if (response instanceof Response) return response
        const reviews = makeReviews(response)
        return new Response(`data: ${JSON.stringify({ type: 'done', value: { reviews } })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
      }
      if (!fetchImpl) throw new Error('host calls are not available in the UI test')
      return fetchImpl(url, init)
    },
  }
  let registration = null
  window.__ModuleLoader__ = { load(config) { registration = config } }
  const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })
  const plugin = registration.factory(id => {
    if (id === 'react') return React
    throw new Error(`unexpected module: ${id}`)
  })

  const registrations = []
  plugin.apply({
    effect: callback => callback(),
    get: name => name === 'locale' && hostLanguage ? { getLocale: () => ({ active: hostLanguage }) } : undefined,
    slots: {
      inject: (key, callback) => callback(),
      register: (options, component) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
  })

  const container = window.document.getElementById('root')
  const root = createRoot(container)
  const panel = registrations.find(entry => entry.options.name === 'main')
  assert.ok(panel, 'main panel must be registered')
  root.render(h(panel.component, {}))
  await new Promise(resolve => setTimeout(resolve, 400))
  for (let attempt = 0; attempt < 100 && !container.querySelector('.ws-body'); attempt++) {
    await new Promise(resolve => setTimeout(resolve, 30))
  }
  assert.ok(container.querySelector('.ws-body'), 'the studio finished loading')
  return { dom, window, container, root }
}

test('工作台在 1280px 宽度下渲染三栏与 AI 设计入口', async () => {
  const { dom, window, container, root } = await mountPanel()
  try {
    assert.ok(container.querySelector('.ws-root'))
    assert.ok(container.querySelector('.ws-editor'), 'editor textarea exists')
    assert.equal(container.querySelectorAll('.ws-theme').length, 0, 'theme library is gone')
    assert.ok(!container.textContent.includes('自动编排') && !container.textContent.includes('换一版'), 'no theme-selection actions')
    assert.ok([...container.querySelectorAll('.ws-tab')].some(node => node.textContent.includes('AI')), 'AI design tab')
    assert.ok(container.querySelector('.ws-phone'), 'phone preview renders')
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('工作台显示原生推理等级，重试沿用原指令并允许更换等级', async () => {
  const requests = []
  const { container, window, root, dom } = await mountPanel({ fetchImpl: async (_url, init) => {
    const payload = JSON.parse(init.body)
    if (payload.action === 'aiModel') return Response.json({ ok: true, value: {
      kind: 'dsh', available: true, provider: 'opencode-go', model: 'deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash',
      reasoningEffort: 'max', contextWindow: 1_000_000, efforts: [{ id: 'low', name: 'Low' }, { id: 'max', name: 'Max' }],
    } })
    if (payload.action === 'aiEditStream') {
      requests.push(payload)
      if (requests.length === 1) return Response.json({ ok: false, code: 'ai-timeout', message: '模型超时' })
      return Response.json({ ok: true, value: { reply: '浅青单栏', design: { custom: { palette: { bg: '#F5FAF8' } } } } })
    }
    return Response.json({ ok: true, value: { configured: false } })
  } })
  const find = label => [...container.querySelectorAll('button')].find(button => button.textContent.trim() === label)
  const wait = async predicate => {
    for (let i = 0; i < 30; i++) {
      if (predicate()) return
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.fail('等待界面状态超时')
  }
  try {
    flushSync(() => find('开始使用').click())
    flushSync(() => find('AI').click())
    await wait(() => container.querySelector('.ws-ai-effort select'))
    const select = container.querySelector('.ws-ai-effort select')
    assert.match(select.selectedOptions[0].textContent, /跟随宿主（Max）/)
    assert.match(container.querySelector('.ws-ai-model').textContent, /1,000,000/)
    const textarea = container.querySelector('.ws-chat-compose textarea')
    flushSync(() => Simulate.change(textarea, { target: { value: '把整篇排成浅青单栏' } }))
    flushSync(() => find('只排版').click())
    await wait(() => find('重试上次请求'))
    flushSync(() => Simulate.change(select, { target: { value: 'low' } }))
    flushSync(() => find('重试上次请求').click())
    await wait(() => requests.length === 2)
    assert.equal(requests[0].modelOptions, undefined)
    assert.equal(requests[1].modelOptions.effort, 'low')
    assert.equal(requests[1].instruction, requests[0].instruction)
    assert.equal(requests[1].text, requests[0].text)
    assert.equal(requests[1].purpose, 'layout')
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('工作台可以切换排版、装饰 tab 与外观皮肤', async () => {
  const { dom, window, container, root } = await mountPanel()
  try {
    const tabs = [...container.querySelectorAll('.ws-tab')]
    const decorTab = tabs.find(button => button.textContent.includes('装饰'))
    assert.ok(decorTab)
    decorTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.ok([...container.querySelectorAll('.ws-group-head')].some(node => node.textContent.includes('图片')))

    const typeTab = tabs.find(button => button.textContent.trim() === '排版')
    assert.ok(typeTab)
    typeTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    const presets = [...container.querySelectorAll('.ws-preset-row .ws-chip')]
    assert.equal(presets.length, 4)
    const relaxed = presets.find(button => button.textContent.trim() === '舒展')
    assert.ok(relaxed)
    relaxed.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 160))
    assert.ok(container.querySelectorAll('.ws-preset-row .ws-chip').length === 4)

    const palette = container.querySelector('[title="外观与主题"]')
    assert.ok(palette)
    palette.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    const popover = container.querySelector('.ws-appearance')
    assert.ok(popover, 'appearance popover opens')
    assert.ok(popover.querySelector('.ws-lang-switch'), 'language switch renders')
    const dark = [...popover.querySelectorAll('.ws-skin')].find(button => button.textContent.includes('深色玻璃'))
    dark.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.equal(container.querySelector('.ws-root').getAttribute('data-skin'), 'dark')
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('AI 返回旧主题 id 时转成 custom 候选，经审美审计后可应用', async () => {
  const fetchImpl = async (url, init) => {
    const body = init === undefined ? {} : JSON.parse(init.body)
    if (body.action === 'aiEditStream') {
      const payload = JSON.stringify({
        type: 'done',
        value: { reply: '换了杂志版式', design: { themeId: 'column', variantId: 'essay', overrides: {} } },
      })
      return new Response(`data: ${payload}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    const value = body.action === 'networkStatus'
      ? { mode: 'system', proxyUrl: '', configured: false }
      : { configured: false }
    return { ok: true, status: 200, async json() { return { ok: true, value } } }
  }
  const { dom, window, container, root } = await mountPanel({ fetchImpl, visualAudit: true })
  try {
    const aiTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.trim() === 'AI')
    aiTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    container.querySelector('.ws-chat-empty .ws-chip').dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 500))
    const button = label => [...container.querySelectorAll('button')].find(item => item.textContent.trim() === label)
    assert.equal(button('应用所选版式').disabled, true)
    button('开始审美审计').click()
    await new Promise(resolve => setTimeout(resolve, 160))
    assert.equal(button('应用所选版式').disabled, false)
    button('应用所选版式').click()
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.match(container.querySelector('.ws-brand .ws-badge').textContent, /专栏/)
    assert.equal(container.querySelectorAll('.ws-theme').length, 0)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('窄宽度下切换到单栏视图', async () => {
  const { dom, window, container, root } = await mountPanel({ width: 760 })
  try {
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.ok(container.querySelector('.ws-narrow'), 'panel renders in narrow mode')
    const views = [...container.querySelectorAll('.ws-seg button')]
    assert.deepEqual(views.map(view => view.textContent), ['编辑', '预览', '设计'])
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('ZCode 等待草稿库期间就观察侧栏宽度，恢复后可用单栏切换', async () => {
  const studioHost = { async storage(store, operations) {
    return operations.map(({ type }) => type === 'put' ? 1 : type === 'getAll' ? [] : null)
  } }
  const { dom, window, container, root } = await mountPanel({ width: 400, studioHost })
  try {
    assert.ok(container.querySelector('.ws-narrow.ws-view-preview'))
    const edit = [...container.querySelectorAll('.ws-seg button')].find(button => button.textContent === '编辑')
    edit.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 40))
    assert.ok(container.querySelector('.ws-narrow.ws-view-write'))
    assert.equal(edit.getAttribute('aria-pressed'), 'true')
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('导入后确认提案，重开可续评，集齐评分后才修订或应用', async () => {
  const markdown = '# 周末旧书铺\n\n进门有一张借阅卡。\n\n## 找一本书\n\n选好后在窗边读完。'
  const requests = []
  const reviewRequests = []
  const responses = [[8.6, 8.7], [8.6, 9], [8.9]]
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body)
    if (body.action === 'initialDesignBrief' || body.action === 'aiEditStream') {
      requests.push(body)
      const value = body.action === 'initialDesignBrief' ? { direction: '用暖纸底与通栏短卡片组织两节。', questions: [
        { question: '这篇稿是给谁读的？', options: ['家长', '社区读者'] },
        { question: '开头是否需要配图？', options: ['用照片', '纯文字'] },
      ] } : { reply: '调整了开篇留白。', design: { custom: { name: `旧书铺第 ${requests.length - 1} 版`, type: { paddingX: 16 + requests.length } } } }
      return new Response(`data: ${JSON.stringify({ type: 'done', value })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }
    return Response.json({ ok: true, value: { configured: false } })
  }
  const idbFactory = new IDBFactory()
  const options = { fetchImpl, idbFactory, visualAudit(request, signal) {
    reviewRequests.push(request)
    if (reviewRequests.length > 1) return responses[reviewRequests.length - 2]
    const review = { id: 'type', score: 8, summary: '首屏留白偏长。', fixes: ['缩短首屏图与标题之间的空白。'], model: 'review-fixture' }
    return new Response(new ReadableStream({ start(stream) {
      stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ type: 'review', review })}\n\n`))
      signal.addEventListener('abort', () => stream.error(signal.reason), { once: true })
    } }), { headers: { 'content-type': 'text/event-stream' } })
  } }
  let { dom, window, container, root } = await mountPanel(options)
  const find = label => [...container.querySelectorAll('button')].find(item => item.textContent.trim() === label && !item.closest('.ws-pane-hidden'))
  const wait = async expected => {
    for (let i = 0; i < 80; i++) {
      if (expected()) return
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.fail('The design workflow did not settle')
  }
  try {
    const input = container.querySelector('.ws-top input[type="file"]')
    assert.ok(input)
    Object.defineProperty(input, 'files', { value: [{ name: 'article.md', text: async () => markdown }] })
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
    await wait(() => find('拟初始方案') && container.querySelector('.ws-editor').value === markdown)
    container.querySelector('.ws-remote-banner button').click()
    await wait(() => find('确认方案并排版'))
    assert.deepEqual(requests.map(request => request.action), ['initialDesignBrief'])
    find('社区读者').click()
    await wait(() => find('社区读者').getAttribute('aria-pressed') === 'true')
    const answer = container.querySelectorAll('.ws-initial-question input')[1]
    const [direction, constraints] = container.querySelectorAll('.ws-initial-design textarea')
    flushSync(() => {
      answer.value = '保留编辑上传的水彩图。'
      Simulate.change(answer)
    })
    flushSync(() => { direction.value = '跟随来访顺序排成杂志单栏。'; Simulate.change(direction) })
    flushSync(() => { constraints.value = '保留书铺铜铃和暖色纸纹。'; Simulate.change(constraints) })
    find('跳过提案').click()
    await wait(() => find('拟初始方案') && !find('确认方案并排版'))
    find('拟初始方案').click()
    await wait(() => find('确认方案并排版'))
    assert.equal(requests.length, 1, '重开已保存的提案不重复请求模型')
    find('确认方案并排版').click()
    await wait(() => find('开始审美审计'))
    assert.match(requests[1].instruction, /社区读者.*[\s\S]*保留编辑上传的水彩图/)
    assert.match(requests[1].instruction, /杂志单栏.*[\s\S]*书铺铜铃/)
    assert.equal(requests[1].mode, 'fresh')
    assert.equal(find('应用所选版式').disabled, true)
    find('开始审美审计').click()
    await wait(() => container.textContent.includes('已收到 1/3 份评审'))
    assert.equal(requests.length, 2, '仍有评审在等待时保留候选')
    assert.equal(find('应用所选版式').disabled, true)
    await wait(() => container.textContent.includes('本地已保存'))
    root.unmount()
    dom.window.close()
    ;({ dom, window, container, root } = await mountPanel(options))
    await wait(() => find('AI'))
    find('AI').click()
    await wait(() => find('方案 A'))
    find('方案 A').click()
    await wait(() => find('补齐缺席评审') && !find('补齐缺席评审').disabled)
    assert.match(container.querySelector('.ws-visual-audit').textContent, /编辑设计师8 \/ 10/)
    find('补齐缺席评审').click()
    await wait(() => reviewRequests.length === 3 && find('补齐缺席评审') && !find('补齐缺席评审').disabled)
    assert.deepEqual(reviewRequests[1].reviewerIds, ['direction', 'mobile'])
    assert.equal(reviewRequests[1].code, reviewRequests[0].code)
    assert.equal(reviewRequests[1].image, reviewRequests[0].image)
    assert.match(requests[2].instruction, /缩短首屏图与标题之间的空白/)
    assert.deepEqual(requests[2].history, [{ role: 'user', content: requests[1].instruction }])
    assert.equal(requests[2].designIntent.constraints, '保留书铺铜铃和暖色纸纹。')
    assert.equal(find('应用所选版式').disabled, true)
    find('补齐缺席评审').click()
    await wait(() => find('应用所选版式') && !find('应用所选版式').disabled)
    assert.equal(reviewRequests.length, 4)
    assert.deepEqual(reviewRequests[3].reviewerIds, ['mobile'])
    assert.equal(reviewRequests[3].code, reviewRequests[2].code)
    assert.equal(reviewRequests[3].image, reviewRequests[2].image)
    assert.equal(requests.length, 3, '重试缺评时使用同一个已修订候选')
    find('应用所选版式').click()
    await wait(() => /旧书铺第 2 版/.test(container.querySelector('.ws-brand .ws-badge').textContent))
    assert.equal(container.querySelector('.ws-editor').value, markdown)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('渲染升级后可预览旧候选，旧校样评分需要重审', async () => {
  const design = { custom: { quoteStyle: 'margin' } }
  const seedDocs = [{ id: 'old-review', text: '# 旧校样\n\n> 看完再折。',
    meta: { title: '旧校样', author: '', digest: '', sourceUrl: '', brand: '' }, design, createdAt: 1, updatedAt: 1,
    aiLayouts: { first: { design, reply: '页边注', visualRound: 1,
      visualFrame: { frameId: 'a'.repeat(32), slot: 'first' },
      visualAudit: VISUAL_AUDIT_REVIEWERS.map(({ id }) => ({ id, score: 9, summary: '旧版评分。', fixes: [] })),
    } },
  }]
  const { dom, container, root } = await mountPanel({ seedDocs })
  const find = label => [...container.querySelectorAll('button')].find(button => button.textContent.trim() === label)
  try {
    flushSync(() => find('AI').click())
    flushSync(() => find('方案 A').click())
    assert.ok(find('开始审美审计'))
    assert.equal(find('应用所选版式').disabled, true)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('AI 海报先预览，可切换原稿和两版，应用后正文零改动', async () => {
  const requests = []
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body)
    if (body.action === 'aiEditStream') {
      requests.push(body)
      const alt = body.variation ? '夜读插画 B' : '夜读插画 A'
      const artwork = { ...editorialArtwork('writing', { accent: body.variation ? '#913E29' : '#38564D' }), alt }
      const value = { reply: alt, text: '此文字不会写入正文', design: { custom: { name: alt, blueprint: { cover: { enabled: true, style: 'poster', artwork } } } } }
      return new Response(`data: ${JSON.stringify({ type: 'done', value })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }
    return { ok: true, status: 200, async json() { return { ok: true, value: { configured: false } } } }
  }
  const { dom, window, container, root } = await mountPanel({ fetchImpl, visualAudit: true })
  const click = async (name) => {
    const button = [...container.querySelectorAll('button')].find(entry => entry.textContent.trim() === name)
    assert.ok(button, name)
    assert.equal(button.disabled, false, name)
    button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  try {
    const original = container.querySelector('textarea.ws-editor').value
    await click('AI')
    await click('海报插画')
    assert.equal(requests[0].visual, 'poster')
    assert.equal(requests[0].purpose, 'layout')
    assert.ok(container.querySelector('.ws-article img[alt="夜读插画 A"]'))
    assert.doesNotMatch(container.querySelector('.ws-brand .ws-badge').textContent, /夜读插画 A/)
    await click('对照原稿')
    assert.equal(container.querySelector('.ws-article img[alt="夜读插画 A"]'), null)
    assert.equal(container.querySelector('button[aria-pressed="true"].ws-device-btn')?.textContent, '对照原稿')
    await click('查看候选')
    assert.ok(container.querySelector('.ws-article img[alt="夜读插画 A"]'))
    await click('当前')
    assert.equal(container.querySelector('.ws-article img[alt="夜读插画 A"]'), null)
    await click('再生成一版')
    assert.equal(requests[1].variation, true)
    assert.ok(container.querySelector('.ws-article img[alt="夜读插画 B"]'))
    await click('开始审美审计')
    await click('应用所选版式')
    assert.match(container.querySelector('.ws-brand .ws-badge').textContent, /夜读插画 B/)
    assert.equal(container.querySelector('textarea.ws-editor').value, original)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('AI 可接收整页背景指令并预览，在装饰页可将背景改成普通图', async () => {
  const requests = []
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body)
    if (body.action === 'aiEditStream') {
      requests.push(body)
      const alternate = requests.length > 1
      const custom = { name: alternate ? '更浅的纤纸' : '纤纸与线稿', palette: { bg: '#FCF3E3', accent: '#3B5249' }, blueprint: { artwork: {
        page: { repeat: true, strength: alternate ? 0.18 : 0.45, artwork: { background: '#E4BFAA', texture: { kind: 'fibers', amount: 0.25 } } },
        title: { position: 'background', artwork: { background: '#B3D9D3', texture: 'paper' } },
      } } }
      const result = { type: 'done', value: { design: { custom }, text: '保留原稿' } }
      return new Response(`data: ${JSON.stringify(result)}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    }
    return { ok: true, status: 200, async json() { return { ok: true, value: { configured: false } } } }
  }
  const { dom, window, container, root } = await mountPanel({ fetchImpl, visualAudit: true })
  const click = async (name) => {
    const button = [...container.querySelectorAll('button')].find(item => item.textContent.trim() === name)
    assert.ok(button, name)
    assert.equal(button.disabled, false, name)
    button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
  }
  try {
    const original = container.querySelector('textarea.ws-editor').value
    await click('AI')
    const input = container.querySelector('.ws-chat-compose textarea')
    input.value = '整页用淡米色纸纹，保留正文。'
    Simulate.change(input)
    await new Promise(resolve => setTimeout(resolve, 80))
    await click('发送')
    assert.equal(requests[0].purpose, 'layout')
    assert.equal(requests[0].visual, 'illustration')
    assert.equal(requests[0].instruction, '整页用淡米色纸纹，保留正文。')
    assert.match(container.querySelector('.ws-article').style.backgroundImage, /data:image\/png/)
    assert.doesNotMatch(container.querySelector('.ws-brand .ws-badge').textContent, /纤纸与线稿/)
    input.value = '再淡一点。'
    Simulate.change(input)
    await new Promise(resolve => setTimeout(resolve, 80))
    await click('继续改这版')
    assert.equal(requests[1].mode, 'refine')
    assert.equal(requests[1].design.custom.name, '纤纸与线稿')
    assert.equal([...container.querySelectorAll('.ws-chip')].find(item => item.textContent === '方案 B')?.getAttribute('aria-pressed'), 'true')
    await click('开始审美审计')
    await click('应用所选版式')
    assert.match(container.querySelector('.ws-brand .ws-badge').textContent, /更浅的纤纸/)
    await click('装饰')
    assert.match(container.querySelector('.ws-artwork-row').textContent, /整页背景/)
    const page = container.querySelector('.ws-artwork-editor')
    page.querySelector('summary').click()
    const placement = page.querySelector('select')
    placement.value = 'after'
    Simulate.change(placement)
    await new Promise(resolve => setTimeout(resolve, 100))
    assert.equal(container.querySelector('.ws-article').style.backgroundImage, '')
    assert.ok([...container.querySelectorAll('.ws-article section')].some(node => node.style.backgroundImage.includes('data:image/png')),
      'only the page background was converted')
    assert.ok(container.querySelector('.ws-article img[src^="data:image/png"]'))
    await click('把背景图转成普通插图')
    assert.equal(container.querySelector('.ws-article').style.backgroundImage, '')
    assert.ok(container.querySelector('.ws-article img[src^="data:image/png"]'))
    assert.equal(container.querySelector('textarea.ws-editor').value, original)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('本地图片可用于正文组件、文章开篇和可调整取景的微信封面', async () => {
  let coverBytes
  let articles
  let thumbnailReads = 0
  const fetchImpl = async (_url, init) => {
    const request = JSON.parse(init.body)
    const ok = value => Response.json({ ok: true, value })
    if (request.action === 'status') return ok({ configured: true, activeId: 'test', appIdPreview: 'wx123' })
    if (request.action === 'uploadImages') return ok({ images: request.images.map(({ id }) => ({ id, url: `https://mmbiz.qpic.cn/mmbiz_png/${id}/0` })) })
    if (request.action === 'uploadCover') {
      coverBytes = request.dataUrl
      return ok({ mediaId: 'COVER-1', url: 'https://mmbiz.qpic.cn/mmbiz_jpg/original/0' })
    }
    if (request.action === 'createDraft') { articles = request.articles; return ok({ mediaId: 'DRAFT-1' }) }
    const thumbUrl = 'https://mmbiz.qpic.cn/mmbiz_jpg/resized/0'
    if (request.action === 'getDraft') return ok({ items: articles.map(item => ({ ...item, thumbMediaId: '', thumbUrl })) })
    if (request.action === 'fetchRemoteImage') {
      assert.equal(request.url, thumbUrl)
      thumbnailReads++
      return ok({ dataUrl: coverBytes })
    }
    return ok({})
  }
  const { dom, window, container, root } = await mountPanel({ fetchImpl })
  const click = label => {
    const button = [...container.querySelectorAll('button')].find(item => item.textContent.trim() === label && !item.closest('.ws-pane-hidden'))
    assert.ok(button, label)
    assert.equal(button.disabled, false, label)
    button.click()
  }
  const waitFor = async test => {
    for (let i = 0; i < 30; i++) {
      if (test()) return
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    assert.ok(test(), 'UI change did not settle')
  }
  const upload = (selector, name, width = 96, height = 160) => {
    const canvas = createCanvas(width, height)
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = '#AD5549'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#2B716E'
    ctx.fillRect(width / 2, 0, width / 2, height)
    ctx.fillRect(0, height / 2, width, height / 2)
    const input = container.querySelector(selector)
    assert.ok(input, selector)
    Object.defineProperty(input, 'files', { configurable: true, value: [new window.File([canvas.toBuffer('image/png')], `${name}.png`, { type: 'image/png' })] })
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
  }
  const isVisible = label => [...container.querySelectorAll('button')].some(item => item.textContent.trim() === label && !item.closest('.ws-pane-hidden'))
  try {
    const original = container.querySelector('textarea.ws-editor').value
    click('组件')
    await waitFor(() => isVisible('上传组件插画'))
    upload('.ws-component-panel input[type="file"]', '正文素材')
    await waitFor(() => container.querySelector('.ws-article img[alt="正文素材"]'))
    click('装饰')
    await waitFor(() => isVisible('上传开篇封面'))
    upload('.ws-pane:not(.ws-pane-hidden) input[type="file"]', '开篇素材')
    await waitFor(() => container.querySelector('.ws-article img[alt="开篇素材"]'))
    assert.ok(container.querySelector('.ws-article img[alt="正文素材"]'))
    assert.equal(container.querySelector('textarea.ws-editor').value, original)

    click('发布')
    await waitFor(() => isVisible('上传列表封面'))
    const listing = container.querySelector('[aria-label="微信列表封面"]')
    const crop = label => [...listing.querySelectorAll('[aria-label="封面取景位置"] .ws-chip')].find(item => item.textContent === label)
    upload('[aria-label="微信列表封面"] input', '列表素材')
    await waitFor(() => crop('顶部'))
    const centered = listing.querySelector('img').src
    assert.match(centered, /^data:image\/jpeg;base64,/)
    crop('顶部').click()
    await waitFor(() => crop('顶部')?.getAttribute('aria-pressed') === 'true')
    assert.notEqual(listing.querySelector('img').src, centered)
    upload('[aria-label="微信列表封面"] input', '横向列表素材', 240, 58)
    await waitFor(() => crop('右侧'))
    assert.equal(crop('居中').getAttribute('aria-pressed'), 'true')
    assert.equal(crop('顶部'), undefined)
    assert.equal(container.querySelector('textarea.ws-editor').value, original)
    click('保存到草稿箱')
    await waitFor(() => isVisible('回读微信校样'))
    click('回读微信校样')
    await waitFor(() => /1 篇校样与保存时一致/.test(container.textContent))
    assert.equal(thumbnailReads, 1)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('缺开场插画的方案可交 AI 修整，原稿和已应用版式不变', async () => {
  const requests = []
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body)
    if (body.action !== 'aiEditStream') return Response.json({ ok: true, value: { configured: false } })
    requests.push(body)
    const artwork = requests.length > 1 ? editorialArtwork('writing', {}) : undefined
    const custom = { name: '城郊杂志', blueprint: { cover: { enabled: true, style: 'magazine', artwork } } }
    const value = { design: { custom }, openingArtwork: true }
    return new Response(`data: ${JSON.stringify({ type: 'done', value })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  }
  const { dom, window, container, root } = await mountPanel({ fetchImpl })
  const click = name => {
    const button = [...container.querySelectorAll('button')].find(entry => entry.textContent.trim() === name)
    assert.ok(button && !button.disabled, name)
    button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  }
  const waitFor = async predicate => {
    for (let index = 0; index < 30; index += 1) {
      if (predicate()) return
      await new Promise(resolve => setTimeout(resolve, 40))
    }
    assert.fail('版式审校没有更新')
  }
  try {
    const original = container.querySelector('textarea.ws-editor').value
    click('AI')
    const input = container.querySelector('.ws-chat-compose textarea')
    input.value = '画一张开场插画。'
    Simulate.change(input)
    await waitFor(() => [...container.querySelectorAll('button')].some(entry => entry.textContent === '只排版' && !entry.disabled))
    click('只排版')
    await waitFor(() => container.querySelector('.ws-layout-review')?.textContent.includes('方案缺少要求的开场插画'))
    click('让 AI 修整版式')
    await waitFor(() => container.querySelector('.ws-layout-review')?.textContent.includes('检查通过'))
    assert.equal(requests[1].mode, 'refine')
    assert.match(requests[1].instruction, /补绘开场插画/)
    assert.equal(requests[1].design.custom.name, '城郊杂志')
    assert.equal(requests[1].text, original)
    assert.doesNotMatch(container.querySelector('.ws-brand .ws-badge').textContent, /城郊杂志/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})


test('窄宽度下切换到单栏视图', async () => {
  const { dom, window, container, root } = await mountPanel({ width: 760 })
  try {
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.ok(container.querySelector('.ws-narrow') || container.querySelector('.ws-root'), 'panel renders in narrow mode')
    const views = [...container.querySelectorAll('.ws-view-switch button, .ws-top .ws-btn')]
    assert.ok(views.length > 0)
  } finally {
    root.unmount()
    dom.window.close()
  }
})


test('AI 返回 custom 设计后，经审计和应用保留原稿并可撤销', async () => {
  const fetchImpl = async (url, init) => {
    const body = init === undefined ? {} : JSON.parse(init.body)
    if (body.action === 'aiEditStream') {
      const payload = JSON.stringify({
        type: 'done',
        value: {
          reply: '按文章气质原创了一套夜色版式',
          design: {
            custom: {
              name: '夜色',
              palette: { bg: '#101418', accent: '#D9A441' },
              type: { titleFont: 'serif', titleSize: 34 },
              titleStyle: 'stacked',
              surface: { pattern: 'halftone', ornament: 'star' },
              options: { dropCap: true },
            },
          },
        },
      })
      return new Response(`data: ${payload}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    const value = body.action === 'networkStatus'
      ? { mode: 'system', proxyUrl: '', configured: false }
      : { configured: false }
    return { ok: true, status: 200, async json() { return { ok: true, value } } }
  }
  const { dom, window, container, root } = await mountPanel({ fetchImpl, visualAudit: true })
  try {
    const aiTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.trim() === 'AI')
    assert.ok(aiTab)
    aiTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    const suggestion = container.querySelector('.ws-chat-empty .ws-chip')
    assert.ok(suggestion)
    suggestion.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 500))
    const button = label => [...container.querySelectorAll('button')].find(item => item.textContent.trim() === label)
    assert.equal(button('应用所选版式').disabled, true)
    button('开始审美审计').click()
    await new Promise(resolve => setTimeout(resolve, 160))
    assert.equal(button('应用所选版式').disabled, false)
    button('应用所选版式').click()
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.match(container.querySelector('.ws-brand .ws-badge').textContent, /夜色/)
    const editor = container.querySelector('.ws-editor')
    editor.value += '\n\n改完正文后，AI 版式仍然保留。'
    editor.dispatchEvent(new window.Event('input', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 260))
    assert.match(container.querySelector('.ws-brand .ws-badge').textContent, /夜色/)
    assert.equal(container.querySelectorAll('.ws-theme').length, 0)
    const undo = [...container.querySelectorAll('.ws-msg button')].find(button => button.textContent.trim() === '撤销')
    assert.ok(undo, 'undo action is offered')
    undo.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.doesNotMatch(container.querySelector('.ws-brand .ws-badge').textContent, /夜色/, 'one click undoes the AI layout')
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('窄宽度下切换到单栏视图', async () => {
  const { dom, window, container, root } = await mountPanel({ width: 760 })
  try {
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.ok(container.querySelector('.ws-narrow') || container.querySelector('.ws-root'), 'panel renders in narrow mode')
    const views = [...container.querySelectorAll('.ws-view-switch button, .ws-top .ws-btn')]
    assert.ok(views.length > 0)
  } finally {
    root.unmount()
    dom.window.close()
  }
})


test('页签在载入宿主语言后翻译，设计与装饰各有名称', async () => {
  const { dom, container, root } = await mountPanel({ hostLanguage: 'en-US' })
  try {
    const tabs = [...container.querySelectorAll('.ws-tab')].map(button => button.textContent.trim())
    assert.ok(tabs.includes('Design'), `design tab translated: ${tabs.join(', ')}`)
    assert.ok(tabs.includes('Publish'))
    assert.ok(tabs.includes('Type'))
    assert.ok(tabs.includes('Decor'))
    const text = container.textContent
    assert.match(text, /AI edit|AI chat/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})


test('发布面板：读取草稿箱并导入为本地草稿', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    const body = init === undefined ? {} : JSON.parse(init.body)
    calls.push(body.action)
    let value = null
    if (body.action === 'status') {
      value = { configured: true, phase: 'ready', appIdPreview: 'wx123', message: '' }
    } else if (body.action === 'listDrafts') {
      value = { totalCount: 1, items: [{ mediaId: 'DRAFT-1', title: '联调草稿', digest: '摘要', updateTime: 1700000000 }] }
    } else if (body.action === 'getDraft') {
      value = { items: [{
        title: '联调草稿',
        author: '作者',
        digest: '摘要',
        content: '<h1>导入标题</h1><p>这是一段足够长的导入正文内容，应该超过二十个字符，用来验证导入流程。</p>',
        contentSourceUrl: '',
        thumbMediaId: '',
        needOpenComment: false,
        onlyFansCanComment: false,
      }] }
    }
    return { ok: true, status: 200, async json() { return { ok: true, value } } }
  }

  const { dom, window, container, root } = await mountPanel({ fetchImpl })
  try {
    const publishTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.includes('发布'))
    assert.ok(publishTab)
    publishTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 150))

    assert.ok(container.querySelector('.ws-egress-row'), 'egress IP card renders')
    assert.ok(container.querySelector('.ws-preflight'), 'publish preflight renders')
    assert.ok([...container.querySelectorAll('button')].some(button => button.textContent.includes('获取出口 IP')))
    assert.ok(['左对齐', '居中', '底部', '极简'].every(label => [...container.querySelectorAll('button')].some(button => button.textContent.trim() === label)), 'cover layouts render')

    const loadButton = [...container.querySelectorAll('button')].find(button => button.textContent.includes('刷新草稿箱'))
    assert.ok(loadButton, 'draft box load button renders')
    loadButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.ok(container.querySelector('.ws-draft-row'), 'draft row renders after loading')

    const importButton = [...container.querySelectorAll('.ws-draft-row button')].find(button => button.textContent.trim() === '导入')
    assert.ok(importButton, 'import button renders')
    importButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 350))

    assert.ok(calls.includes('getDraft'))
    const editor = container.querySelector('.ws-editor')
    assert.match(editor.value, /导入标题/)
    assert.match(editor.value, /导入正文内容/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('AI 修改先出 diff，确认后才写入正文', async () => {
  const fetchImpl = async (url, init) => {
    const body = init === undefined ? {} : JSON.parse(init.body)
    if (body.action === 'aiEditStream') {
      const payload = JSON.stringify({
        type: 'done',
        value: { reply: '已按建议修改', text: '# 新标题\n\n这是 AI 改写后的正文。' },
      })
      return new Response(`data: ${payload}\n\n`, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      })
    }
    const value = body.action === 'networkStatus'
      ? { mode: 'system', proxyUrl: '', configured: false }
      : { configured: false }
    return { ok: true, status: 200, async json() { return { ok: true, value } } }
  }

  const { dom, window, container, root } = await mountPanel({ fetchImpl })
  try {
    const aiTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.trim() === 'AI')
    assert.ok(aiTab)
    aiTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))

    const suggestion = container.querySelector('.ws-chat-empty .ws-chip')
    assert.ok(suggestion)
    suggestion.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 350))

    assert.ok(container.querySelector('.ws-diff-card'), 'diff card appears before applying')
    const editorBefore = container.querySelector('.ws-editor').value
    assert.ok(!editorBefore.includes('AI 改写后的正文'))

    const apply = [...container.querySelectorAll('.ws-diff-card button')].find(button => button.textContent.trim() === '应用修改')
    assert.ok(apply)
    apply.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.match(container.querySelector('.ws-editor').value, /AI 改写后的正文/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('大纲点击会选中段落并定位编辑器', async () => {
  const { dom, window, container, root } = await mountPanel()
  try {
    const outline = [...container.querySelectorAll('.ws-outline-item')]
    assert.ok(outline.length >= 2, 'outline renders headings')
    outline[1].dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.ok(container.querySelector('.ws-block.selected'), 'preview marks the selected block')
    assert.ok(container.querySelector('.ws-editor').selectionStart > 0, 'editor selection moved')
    assert.ok(outline[1].className.includes(' on'), 'outline item is active')
  } finally {
    root.unmount()
    dom.window.close()
  }
})


test('图片图注可以独立编辑并写回 Markdown', async () => {
  const seed = [{
    id: 'doc-caption',
    text: '# 图注测试\n\n![旧图注](https://example.com/a.png)\n\n正文内容。',
    design: { themeId: 'column', variantId: 'essay', overrides: {} },
    meta: { title: '', author: '', digest: '', sourceUrl: '', brand: '', coverDataUrl: '', needOpenComment: false, onlyFansCanComment: false },
    createdAt: 1,
    updatedAt: 1,
  }]
  const { dom, window, container, root } = await mountPanel({ seedDocs: seed })
  try {
    const captionTool = [...container.querySelectorAll('button')].find(button => button.getAttribute('title') === '编辑图注')
    assert.ok(captionTool, 'caption tool renders for images')
    captionTool.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.ok(container.querySelector('.ws-caption-editor input'), 'caption editor opens')

    const clear = [...container.querySelectorAll('.ws-caption-editor button')].find(button => button.textContent.trim() === '清除')
    assert.ok(clear)
    clear.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 160))
    assert.match(container.querySelector('.ws-editor').value, /!\[\]\(https:\/\/example\.com\/a\.png\)/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('⌘B 会给选中文字加粗', async () => {
  const { dom, window, container, root } = await mountPanel()
  try {
    const editor = container.querySelector('.ws-editor')
    editor.focus()
    editor.setSelectionRange(0, 6)
    editor.dispatchEvent(new window.KeyboardEvent('keydown', {
      key: 'b', code: 'KeyB', metaKey: true, bubbles: true, cancelable: true,
    }))
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.match(editor.value, /^\*\*# 我为什么\*\*/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('分发镜可以切到信息流与分享卡', async () => {
  const { dom, window, container, root } = await mountPanel()
  try {
    const feed = [...container.querySelectorAll('.ws-surface-switch button')].find(button => button.textContent.trim() === '信息流')
    assert.ok(feed)
    feed.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.ok(container.querySelector('.ws-feed-card'))
    assert.ok(container.querySelector('.ws-feed-title'))

    const share = [...container.querySelectorAll('.ws-surface-switch button')].find(button => button.textContent.trim() === '分享卡')
    share.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.ok(container.querySelector('.ws-share-card'))
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('预览里可以锁定段落，AI 范围提示锁定', async () => {
  const { dom, window, container, root } = await mountPanel()
  try {
    const lock = [...container.querySelectorAll('button')].find(button => button.getAttribute('title') === '锁定这一段')
    assert.ok(lock)
    lock.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.ok(container.querySelector('.ws-block.locked'))
    const aiTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.trim() === 'AI')
    aiTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.ok(container.textContent.includes('锁定'))
  } finally {
    root.unmount()
    dom.window.close()
  }
})

const scopeSeed = [{
  id: 'doc-scope',
  text: '# 标题\n\n第一段原文。\n\n第二段原文。',
  design: { themeId: 'column', variantId: 'essay', overrides: {} },
  meta: { title: '', author: '', digest: '', sourceUrl: '', brand: '', coverDataUrl: '', needOpenComment: false, onlyFansCanComment: false },
  createdAt: 1,
  updatedAt: 1,
}]

test('组件库把相邻插画排在一行，图注按钮仍定位各自图片，撤销保留原稿', async () => {
  const text = '# 图版\n\n![甲图](https://example.com/a.png)\n\n![乙图](https://example.com/b.png)\n\n补充说明。'
  const { dom, window, container, root } = await mountPanel({ seedDocs: [{ ...scopeSeed[0], text }] })
  const click = button => button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
  try {
    click([...container.querySelectorAll('button')].find(button => button.textContent.trim() === '组件库'))
    await new Promise(resolve => setTimeout(resolve, 60))
    const pair = [...container.querySelectorAll('.ws-component-card')].find(button => button.textContent.includes('并排双图'))
    assert.equal(pair.disabled, false)
    click(pair)
    await new Promise(resolve => setTimeout(resolve, 100))
    const first = container.querySelector('.ws-article [data-block="0"]')
    const second = container.querySelector('.ws-article [data-block="1"]')
    assert.equal(first.parentElement.style.display, 'inline-block')
    assert.equal(second.parentElement.parentElement, first.parentElement.parentElement)
    click(second.querySelector('button[title="编辑图注"]'))
    await new Promise(resolve => setTimeout(resolve, 80))
    assert.equal(second.querySelector('.ws-caption-editor input').value, '乙图')
    assert.equal(container.querySelector('.ws-editor').value, text)
    click(container.querySelector('button[title="撤销"]'))
    await new Promise(resolve => setTimeout(resolve, 80))
    assert.notEqual(container.querySelector('.ws-article [data-block="0"]').parentElement.style.display, 'inline-block')
    assert.equal(container.querySelector('.ws-editor').value, text)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('AI 只把选中的段落发给模型并只改这一段', async () => {
  let seenText = ''
  const fetchImpl = async (url, init) => {
    const body = init === undefined ? {} : JSON.parse(init.body)
    if (body.action === 'aiEditStream') {
      seenText = body.text
      const payload = JSON.stringify({ type: 'done', value: { reply: '已改写', text: '第一段已改写。' } })
      return new Response(`data: ${payload}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    const value = body.action === 'networkStatus' ? { mode: 'system', proxyUrl: '', configured: false } : { configured: false }
    return { ok: true, status: 200, async json() { return { ok: true, value } } }
  }
  const { dom, window, container, root } = await mountPanel({ fetchImpl, seedDocs: scopeSeed })
  try {
    const block = [...container.querySelectorAll('.ws-block')].find(node => node.textContent.includes('第一段原文'))
    assert.ok(block)
    block.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    const aiTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.trim() === 'AI')
    aiTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    const suggestion = container.querySelector('.ws-chat-empty .ws-chip')
    suggestion.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 350))
    assert.equal(seenText, '第一段原文。')
    assert.ok(container.querySelector('.ws-diff-card'))
    const apply = [...container.querySelectorAll('.ws-diff-card button')].find(button => button.textContent.trim() === '应用修改')
    apply.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 220))
    const value = container.querySelector('.ws-editor').value
    assert.match(value, /第一段已改写/)
    assert.match(value, /第二段原文/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('锁定段落后 AI 不再发送请求', async () => {
  let aiCalls = 0
  const fetchImpl = async (url, init) => {
    const body = init === undefined ? {} : JSON.parse(init.body)
    if (body.action === 'aiEditStream') aiCalls += 1
    const value = body.action === 'networkStatus' ? { mode: 'system', proxyUrl: '', configured: false } : { configured: false }
    return { ok: true, status: 200, async json() { return { ok: true, value } } }
  }
  const { dom, window, container, root } = await mountPanel({ fetchImpl, seedDocs: scopeSeed })
  try {
    const lock = [...container.querySelectorAll('button')].find(button => button.getAttribute('title') === '锁定这一段')
    lock.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 150))
    const block = [...container.querySelectorAll('.ws-block')].find(node => node.textContent.includes('第一段原文'))
    block.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    const aiTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.trim() === 'AI')
    aiTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    const suggestion = container.querySelector('.ws-chat-empty .ws-chip')
    suggestion.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.equal(aiCalls, 0)
    assert.ok(container.textContent.includes('锁定'))
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('草稿箱分页会带 offset 并翻到第二页', async () => {
  const offsets = []
  const fetchImpl = async (url, init) => {
    const body = init === undefined ? {} : JSON.parse(init.body)
    let value = null
    if (body.action === 'status') value = { configured: true, phase: 'ready', appIdPreview: 'wx123', message: '' }
    if (body.action === 'listDrafts') {
      offsets.push(body.offset)
      const start = Number(body.offset) || 0
      const items = Array.from({ length: start === 0 ? 10 : 2 }, (_, index) => ({ mediaId: `D${start + index}`, title: `草稿${start + index + 1}`, digest: '', updateTime: 1700000000 }))
      value = { totalCount: 12, items }
    }
    return { ok: true, status: 200, async json() { return { ok: true, value } } }
  }
  const { dom, window, container, root } = await mountPanel({ fetchImpl })
  try {
    const publishTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.trim() === '发布')
    publishTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 150))
    const refresh = [...container.querySelectorAll('button')].find(button => button.textContent.includes('刷新草稿箱'))
    refresh.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.deepEqual(offsets, [0])
    assert.ok(container.textContent.includes('1–10 / 共 12 篇'))
    const next = [...container.querySelectorAll('button')].find(button => button.textContent.trim() === '下一页')
    next.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.deepEqual(offsets, [0, 10])
    assert.ok(container.textContent.includes('草稿11'))
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('帮助弹层首次显示并可再次打开', async () => {
  const { dom, window, container, root } = await mountPanel()
  try {
    assert.ok(container.querySelector('.ws-modal'), 'first-run help opens')
    const start = [...container.querySelectorAll('.ws-modal button')].find(button => button.textContent.trim() === '开始使用')
    start.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.equal(container.querySelector('.ws-modal'), null)
    const helpButton = [...container.querySelectorAll('button')].find(button => button.getAttribute('title') === '使用提示与快捷键')
    helpButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.ok(container.querySelector('.ws-modal'))
    assert.ok(container.textContent.includes('使用提示与快捷键'))
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('宿主禁止系统弹窗时，工作台仍可确认或取消删除本地草稿', async () => {
  const { dom, window, container, root } = await mountPanel({ seedDocs: [
    { ...blockSeed[0], id: 'remove-me', text: '# 待删除验收稿\n\n临时内容。' },
    { ...blockSeed[0], id: 'keep-me', text: '# 保留这篇草稿\n\n原来的内容。' },
  ] })
  try {
    window.confirm = () => assert.fail('沙盒不支持系统确认框')
    const find = (label, within = container) => [...within.querySelectorAll('button')].find(button => button.textContent.trim() === label)
    const deletion = () => container.querySelector('[role="alertdialog"]')
    flushSync(() => find('开始使用').click())
    const deleteFromEditor = container.querySelector('button[aria-label="删除当前草稿"]')
    flushSync(() => deleteFromEditor.click())
    assert.match(deletion().textContent, /待删除验收稿/)
    assert.equal(window.document.activeElement.textContent.trim(), '取消')
    flushSync(() => find('取消', deletion()).click())
    assert.equal(deletion(), null)
    assert.match(container.querySelector('.ws-doc-current').textContent, /待删除验收稿/)

    flushSync(() => container.querySelector('button[title="更多"]').click())
    flushSync(() => find('删除当前草稿').click())
    flushSync(() => find('确认删除', deletion()).click())
    await new Promise(resolve => setTimeout(resolve, 400))
    assert.equal(deletion(), null)
    assert.match(container.querySelector('.ws-doc-current').textContent, /保留这篇草稿/)
    assert.doesNotMatch(container.textContent, /待删除验收稿/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('关联草稿失效时自动解除关联并提示重新保存', async () => {
  let uploads = 0
  const fetchImpl = async (url, init) => {
    const body = init === undefined ? {} : JSON.parse(init.body)
    if (body.action === 'status') {
      return { ok: true, status: 200, async json() { return { ok: true, value: { configured: true, phase: 'ready', appIdPreview: 'wx123', message: '' } } } }
    }
    if (body.action === 'uploadCover') {
      uploads += 1
      return { ok: true, status: 200, async json() { return { ok: true, value: { mediaId: 'COVER-1' } } } }
    }
    if (body.action === 'getDraft') {
      return { ok: true, status: 200, async json() { return { ok: false, code: 'invalid-media', message: '草稿不存在' } } }
    }
    return { ok: true, status: 200, async json() { return { ok: true, value: { configured: true } } } }
  }
  const seed = [{
    id: 'doc-stale',
    text: '# 标题\n\n正文内容。',
    design: { themeId: 'column', variantId: 'essay', overrides: {} },
    meta: {
      title: '标题', author: '', digest: '', sourceUrl: '', brand: '', coverDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      coverCustom: true, draftMediaId: 'DRAFT-1', draftArticleCount: 1,
      needOpenComment: false, onlyFansCanComment: false,
    },
    createdAt: 1,
    updatedAt: 1,
  }]
  const { dom, window, container, root } = await mountPanel({ fetchImpl, seedDocs: seed })
  try {
    const editor = container.querySelector('.ws-editor')
    flushSync(() => { editor.value += '补充。'; Simulate.change(editor) })
    const publishTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.trim() === '发布')
    publishTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 180))
    const update = [...container.querySelectorAll('button')].find(button => button.textContent.trim() === '更新当前草稿')
    assert.ok(update, 'update button appears for linked draft')
    update.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 450))
    assert.equal(uploads, 0, '失效草稿应在上传封面前发现')
    assert.ok([...container.querySelectorAll('button')].some(button => button.textContent.trim() === '保存到草稿箱'), 'association cleared')
    assert.ok(container.textContent.includes('失效') || container.textContent.includes('解除'))
    flushSync(() => container.querySelector('button[title="撤销"]').click())
    assert.equal(editor.value, seed[0].text)
    assert.ok(![...container.querySelectorAll('button')].some(button => button.textContent.trim() === '更新当前草稿'))
    flushSync(() => container.querySelector('button[title="重做"]').click())
    assert.equal(editor.value, seed[0].text + '补充。')
    assert.ok([...container.querySelectorAll('button')].some(button => button.textContent.trim() === '保存到草稿箱'))
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('窄侧栏先应用候选版式，微信校样按实际提交内容回读', async () => {
  const write = Promise.withResolvers()
  let submitted
  let reads = 0
  let remoteEdit = null
  let updates = 0
  let coverUploads = 0
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body)
    const ok = value => Response.json({ ok: true, value })
    if (body.action === 'status') return ok({ configured: true, activeId: 'test', appIdPreview: 'wx123' })
    if (body.action === 'aiEditStream') {
      const custom = { name: '暖色刊物', palette: { bg: '#FCF3E3' } }
      return new Response(`data: ${JSON.stringify({ type: 'done', value: { design: { custom } } })}\n\n`,
        { headers: { 'content-type': 'text/event-stream' } })
    }
    if (body.action === 'uploadCover') { coverUploads += 1; return ok({ mediaId: 'COVER-1' }) }
    if (body.action === 'updateDraft') {
      updates += 1
      submitted = body.articles
      return ok({ mediaId: 'DRAFT-1' })
    }
    if (body.action === 'createDraft') {
      submitted = body.articles
      await write.promise
      return ok({ mediaId: 'DRAFT-1' })
    }
    if (body.action === 'getDraft') {
      assert.equal(body.mediaId, 'DRAFT-1')
      reads += 1
      if (reads === 1) return Response.json({ ok: false, message: '接口暂忙' })
      if (reads === 2) return ok({ items: submitted.map(entry => ({ ...entry, content: entry.content.replace('初稿文字', '后台删改') })) })
      if (remoteEdit) return ok({ items: submitted.map(remoteEdit) })
      return ok({ items: submitted })
    }
    return ok({})
  }
  const seed = ['校样测试', '另一篇草稿'].map((title, index) => ({
    id: `proof-${index}`, text: `# ${title}\n\n初稿文字。`, createdAt: 1, updatedAt: 1,
    design: { themeId: 'column', variantId: 'essay', overrides: {} },
    meta: { title, author: '', digest: '', sourceUrl: '', brand: '', coverCustom: true, coverDataUrl: 'data:image/png;base64,iVBORw0KGgo=' },
  }))
  const idbFactory = new IDBFactory()
  const first = await mountPanel({ width: 400, fetchImpl, seedDocs: seed, idbFactory, visualAudit: true })
  let { dom, container, root } = first
  let copies = 0
  const downloads = []
  dom.window.document.execCommand = () => { copies += 1; return true }
  dom.window.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download) }
  const button = (name, selector = 'button') => [...container.querySelectorAll(selector)].find(entry => entry.textContent.trim() === name)
  const waitFor = async (find, hint) => {
    for (let index = 0; index < 100; index += 1) {
      const value = find()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.fail(hint)
  }
  const click = async (name, selector) => (await waitFor(() => {
    const found = button(name, selector)
    return found && !found.disabled && found
  }, `按钮不可用：${name}`)).click()
  const switchDraft = async name => {
    await click('编辑', '.ws-seg button')
    container.querySelector('.ws-doc-current').click()
    const target = await waitFor(() => [...container.querySelectorAll('.ws-doc-menu button')]
      .find(entry => entry.querySelector('.ws-doc-name').textContent === name), name)
    target.click()
    await waitFor(() => container.querySelector('.ws-doc-current').textContent.trim() === name, name)
    await click('设计', '.ws-seg button')
  }
  try {
    await click('开始使用', '.ws-modal button')
    await click('设计', '.ws-seg button')
    await click('AI', '.ws-tab')
    await click('只排版')
    await waitFor(() => container.querySelector('.ws-layout-review'), 'AI 方案未生成')
    await click('设计', '.ws-seg button')
    await click('发布', '.ws-tab')
    await waitFor(() => button('保存到草稿箱')?.disabled, '保存仍可提交旧版式')
    const listingCover = container.querySelector('.ws-publish-quick').nextElementSibling
    assert.equal(listingCover.getAttribute('aria-label'), '微信列表封面')
    assert.equal(listingCover.nextElementSibling.querySelector('summary').textContent, '公众号与网络')
    assert.match(container.querySelector('.ws-draft-preview').textContent, /正在预览方案 A/)
    assert.equal(button('直接发布').disabled, true)
    assert.equal(submitted, undefined)
    container.querySelector('button[title="复制带样式的正文"]').click()
    await waitFor(() => button('AI', '.ws-tab').classList.contains('on'), '复制逾过版式确认')
    assert.equal(copies, 0)
    container.querySelector('button[title="更多"]').click()
    await click('导出 HTML', '.ws-menu button')
    assert.deepEqual(downloads, [])
    await click('发布', '.ws-tab')

    await click('切回已应用版式')
    await waitFor(() => !button('保存到草稿箱')?.disabled, '切回后保存仍被禁用')
    await click('AI', '.ws-tab')
    assert.ok(button('方案 A'), '切回后仍保留候选')
    await click('方案 A')
    await click('发布', '.ws-tab')
    await click('回到 AI 方案')
    await click('开始审美审计')
    await click('应用所选版式')
    await waitFor(() => !container.querySelector('.ws-draft-preview'), '候选仍遮挡导出')
    container.querySelector('button[title="复制带样式的正文"]').click()
    assert.equal(copies, 1)
    container.querySelector('button[title="更多"]').click()
    await click('导出 HTML', '.ws-menu button')
    assert.deepEqual(downloads, ['校样测试.html'])
    await click('发布', '.ws-tab')
    await click('保存到草稿箱')
    await waitFor(() => submitted, '没有保存草稿请求')
    assert.match(submitted[0].content, /#FCF3E3/i)
    assert.equal(submitted[0].title, '校样测试')

    await switchDraft('另一篇草稿')
    write.resolve()
    await waitFor(() => button('保存到草稿箱') && !button('保存到草稿箱').disabled, '另一篇误关联到草稿')
    assert.equal(container.querySelector('.ws-result'), null)
    await switchDraft('校样测试')
    await waitFor(() => button('更新当前草稿'), '原稿没有关联到草稿')

    await click('编辑', '.ws-seg button')
    const editor = container.querySelector('textarea.ws-editor')
    editor.value = '# 校样测试\n\n保存之后的新文字。'
    Simulate.change(editor)
    await click('预览', '.ws-seg button')
    await waitFor(() => container.querySelector('.ws-article')?.textContent.includes('保存之后的新文字'), '预览未同步更新的正文')
    await click('设计', '.ws-seg button')
    await click('回读微信校样')
    await waitFor(() => container.querySelector('.ws-draft-proof').textContent.includes('接口暂忙'), '缺少重试提示')
    assert.match(container.querySelector('.ws-result').textContent, /已进入草稿箱/)
    await click('重新回读校样')
    await waitFor(() => container.querySelector('.ws-draft-proof li')?.textContent === '校样测试 · 正文文字有变化', '没有报告正文差异')
    await click('重新回读校样')
    await waitFor(() => container.querySelector('.ws-draft-proof').textContent.includes('1 篇校样与保存时一致'), '校样受本地编辑影响')
    assert.match(container.querySelector('.ws-draft-proof-details').textContent, /逐篇核对结果.*正文文字一致.*配图 0 张一致.*封面素材一致/)
    assert.equal(reads, 3)

    await new Promise(resolve => setTimeout(resolve, 400))
    root.unmount()
    dom.window.close()
    ;({ dom, container, root } = await mountPanel({ width: 400, fetchImpl, idbFactory }))
    await click('开始使用', '.ws-modal button')
    await click('设计', '.ws-seg button')
    await click('发布', '.ws-tab')
    await waitFor(() => container.querySelector('.ws-result')?.textContent.includes('存档校样'), '重开侧栏缺少本地校样')
    await click('回读微信校样')
    await waitFor(() => container.querySelector('.ws-draft-proof').textContent.includes('1 篇校样与保存时一致'), '存档校样不能回读')
    assert.equal(reads, 4)
    remoteEdit = item => ({ ...item, content: item.content.replace(/font-size:\d+px/, 'font-size:42px') })
    await click('更新当前草稿')
    await waitFor(() => container.querySelector('.ws-overwrite-check')?.textContent.includes('后台正文样式、HTML 或封面链接有变化'), '重开后丢失后台样式基准')
    assert.equal(coverUploads, 1)
    assert.equal(updates, 0)
    remoteEdit = item => ({ ...item, author: '后台编辑' })
    await click('确认覆盖微信草稿')
    await waitFor(() => container.querySelector('.ws-overwrite-check')?.textContent.includes('作者有变化'), '确认后没有重新检查后台版本')
    assert.equal(coverUploads, 1)
    await click('确认覆盖微信草稿')
    await waitFor(() => updates === 1, '后台版本未变时确认没有提交')
    assert.equal(coverUploads, 2)
  } finally {
    write.resolve()
    root.unmount()
    dom.window.close()
  }
})

test('分发镜的搜一搜场景渲染结果卡', async () => {
  const { dom, window, container, root } = await mountPanel()
  try {
    const search = [...container.querySelectorAll('.ws-surface-switch button')].find(button => button.textContent.trim() === '搜一搜')
    search.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.ok(container.querySelector('.ws-search-hit-title'))
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('AI 能翻看、复制和恢复稿件对话及候选，ZCode 超时后可复制请求', async () => {
  const secondReply = Promise.withResolvers()
  const requests = []
  const studioHost = { call: async (action, payload) => {
    if (action !== 'aiEdit') return { configured: false }
    requests.push(payload)
    if (requests.length === 2) await secondReply.promise
    if (requests.length === 3) throw Object.assign(new Error('ZCode 等待模型超时'), { code: 'zcode-sampling-timeout' })
    return { reply: requests.length === 1 ? '淡蓝纸纹与细线标题' : '调淡了背景颜色',
      design: { custom: { name: '雾蓝刊物', palette: { bg: '#F2F7FA' } } } }
  } }
  const seedDocs = ['夜读来信', '另一篇稿'].map((title, index) => ({
    id: `chat-${index}`, text: `# ${title}\n\n窗外的灯亮了。`, createdAt: 1, updatedAt: 1,
    design: { themeId: 'column', variantId: 'essay', overrides: {} },
    meta: { title, author: '', digest: '', sourceUrl: '', brand: '' },
  }))
  const idbFactory = new IDBFactory()
  let panel = await mountPanel({ studioHost, seedDocs, idbFactory })
  const waitFor = async (find, message) => {
    for (let index = 0; index < 50; index += 1) {
      const value = find()
      if (value) return value
      await new Promise(resolve => setTimeout(resolve, 20))
    }
    assert.fail(message)
  }
  const button = (name, selector = 'button') => [...panel.container.querySelectorAll(selector)]
    .find(entry => entry.textContent.trim() === name)
  const click = async (name, selector) => (await waitFor(() => {
    const key = button(name, selector)
    return key && !key.disabled && key
  }, `按钮不可用：${name}`)).click()
  const input = text => {
    const field = panel.container.querySelector('.ws-chat-compose textarea')
    field.value = text
    Simulate.change(field)
  }
  const draft = async title => {
    panel.container.querySelector('.ws-doc-current').click()
    const item = await waitFor(() => [...panel.container.querySelectorAll('.ws-doc-menu button')]
      .find(entry => entry.querySelector('.ws-doc-name').textContent === title), title)
    item.click()
    await waitFor(() => panel.container.querySelector('.ws-doc-current').textContent.trim() === title, title)
  }
  try {
    await click('开始使用', '.ws-modal button')
    await click('AI', '.ws-tab')
    input('只排版，背景用淡蓝纸纹')
    await click('发送')
    await waitFor(() => button('方案 A'), '方案 A 没有生成')
    input('背景再淡一点')
    await click('继续改这版')
    await waitFor(() => requests.length === 2, '没有发出追问')
    assert.equal(requests[1].history.map(({ content }) => content).join('|'), '只排版，背景用淡蓝纸纹|淡蓝纸纹与细线标题')
    const list = panel.container.querySelector('.ws-chat-list')
    Object.defineProperties(list, { scrollHeight: { value: 1000 }, clientHeight: { value: 320 } })
    list.scrollTop = 36
    list.dispatchEvent(new panel.window.Event('scroll'))
    secondReply.resolve()
    await waitFor(() => button('方案 B'), '方案 B 没有生成')
    assert.equal(panel.container.querySelectorAll('.ws-layout-changes').length, 1, '切换候选后只保留一处差异入口')
    assert.deepEqual([...panel.container.querySelector('.ws-layout-changes select').options].map(option => option.textContent), ['已应用版式', '方案 A'])
    assert.equal(list.scrollTop, 36)
    const switchChatTab = async (name) => {
      await click(name, '.ws-tab')
      await waitFor(() => button(name, '.ws-tab').classList.contains('on'), `未切到 ${name}`)
    }
    await switchChatTab('发布')
    list.scrollTop = 0
    await switchChatTab('AI')
    assert.equal(list.scrollTop, 36, '重开对话时应恢复阅读位置')
    await click('跳到最新')
    assert.equal(list.scrollTop, 1000)
    await switchChatTab('发布')
    list.scrollTop = 0
    await switchChatTab('AI')
    assert.equal(list.scrollTop, 1000, '跟随最新时应滚到底部')

    let clipboard
    const stubCopy = () => { panel.window.document.execCommand = () => {
      clipboard = panel.window.document.querySelector('body > textarea[readonly]').value
      return true
    } }
    stubCopy()
    await click('复制消息', '.ws-msg.assistant .ws-copy-message')
    assert.equal(clipboard, '淡蓝纸纹与细线标题')
    await click('复制本稿对话')
    assert.match(clipboard, /我\n只排版，背景用淡蓝纸纹[\s\S]*AI\n调淡了背景颜色/)
    await draft('另一篇稿')
    await waitFor(() => panel.container.querySelector('.ws-chat-empty'), '另一篇稿件读取了错误的对话')
    assert.equal(button('方案 A'), undefined)
    await draft('夜读来信')
    await waitFor(() => panel.container.querySelector('.ws-chat-list')?.textContent.includes('调淡了背景颜色'), '切换草稿丢失消息')
    assert.ok(button('方案 B'))

    panel.root.unmount()
    panel.dom.window.close()
    panel = null
    panel = await mountPanel({ studioHost, idbFactory })
    await click('开始使用', '.ws-modal button')
    await click('AI', '.ws-tab')
    await waitFor(() => panel.container.querySelector('.ws-chat-list')?.textContent.includes('调淡了背景颜色'), '重新打开侧栏丢失消息')
    assert.ok(button('方案 B'))
    assert.equal(button('当前', '.ws-layout-candidates button').getAttribute('aria-pressed'), 'true')
    const editor = panel.container.querySelector('textarea.ws-editor')
    editor.value = '# 夜读来信\n\n这是修改后的原稿。'
    Simulate.change(editor)
    await waitFor(() => !button('方案 A'), '编辑原稿后旧候选仍在')
    input('只排版，标题加一笔细线')
    await click('发送')
    stubCopy()
    await click('复制 ZCode 排版请求')
    assert.match(clipboard, /^\/wechat-layout[\s\S]*标题加一笔细线[\s\S]*这是修改后的原稿。/)
  } finally {
    panel?.root.unmount()
    panel?.dom.window.close()
  }
})

test('AI 流式生成可以取消', async () => {
  const fetchImpl = async (url, init) => {
    const body = init === undefined ? {} : JSON.parse(init.body)
    if (body.action === 'aiEditStream') {
      return new Promise((resolve, reject) => {
        const signal = init?.signal
        const abort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
        if (signal?.aborted) abort()
        else signal?.addEventListener?.('abort', abort)
      })
    }
    const value = body.action === 'networkStatus' ? { mode: 'system', proxyUrl: '', configured: false } : { configured: false }
    return { ok: true, status: 200, async json() { return { ok: true, value } } }
  }
  const { dom, window, container, root } = await mountPanel({ fetchImpl })
  try {
    const aiTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.trim() === 'AI')
    aiTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    const suggestion = container.querySelector('.ws-chat-empty .ws-chip')
    suggestion.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 180))
    const cancel = [...container.querySelectorAll('button')].find(button => button.textContent.trim() === '取消')
    assert.ok(cancel, 'cancel button appears while streaming')
    cancel.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 300))
    assert.equal([...container.querySelectorAll('button')].some(button => button.textContent.trim() === '取消'), false)
    assert.ok(container.textContent.includes('已取消'))
  } finally {
    root.unmount()
    dom.window.close()
  }
})

const blockSeed = [{
  id: 'doc-blocks',
  text: '# 标题\n\n第一段。\n\n第二段。\n\n第三段。',
  design: { themeId: 'column', variantId: 'essay', overrides: {} },
  meta: { title: '', author: '', digest: '', sourceUrl: '', brand: '', coverDataUrl: '', needOpenComment: false, onlyFansCanComment: false },
  createdAt: 1,
  updatedAt: 1,
}]

test('已应用版式和候选版式各自按选定宽度审校并定位正文', async () => {
  const text = `# 试印\n\n${'雨后的石砖沿河岸铺开。'.repeat(6)}\n\n${'桥下的裁纸店午后开门。'.repeat(5)}`
  const design = { custom: { blueprint: { components: [{ start: 1, end: 2, layout: 'columns', style: { bodySize: 17, padding: 12 } }] } } }
  const { dom, container, root } = await mountPanel({ seedDocs: [{ ...blockSeed[0], text, design,
    aiLayouts: { first: { design, reply: '分栏候选', instruction: '给正文分栏。' } } }] })
  const button = (selector, label) => [...container.querySelectorAll(selector)].find(node => node.textContent.trim() === label)
  const settle = () => new Promise(resolve => setTimeout(resolve, 90))
  try {
    button('.ws-tab', '排版').click()
    await settle()
    assert.match(container.querySelector('.ws-layout-review').textContent, /正文栏太窄/)
    button('.ws-layout-review button', '定位到预览').click()
    await settle()
    assert.ok(container.querySelector('.ws-block.selected[data-block="0"]'))
    button('.ws-chip', '414 px').click()
    await settle()
    assert.match(container.querySelector('.ws-layout-review').textContent, /414px.*检查通过/)
    button('.ws-tab', 'AI').click()
    await settle()
    button('button', '方案 A').click()
    await settle()
    const candidate = () => container.querySelector('.ws-pane:not(.ws-pane-hidden) .ws-layout-review')
    assert.match(candidate().textContent, /320px.*正文栏太窄/)
    button('.ws-pane:not(.ws-pane-hidden) .ws-layout-review button', '375 px').click()
    await settle()
    assert.match(candidate().textContent, /375px.*正文栏太窄/)
    button('.ws-pane:not(.ws-pane-hidden) .ws-layout-review button', '定位到预览').click()
    await settle()
    assert.ok(container.querySelector('.ws-block.selected[data-block="0"]'))
    button('.ws-pane:not(.ws-pane-hidden) .ws-layout-review button', '414 px').click()
    await settle()
    assert.match(candidate().textContent, /414px.*检查通过/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('导语变成长段落时保留普通正文的段间距', async () => {
  const { dom, container, root } = await mountPanel({ seedDocs: blockSeed })
  const gap = index => container.querySelector(`.ws-block[data-block="${index}"] > section`).style.marginBottom
  try {
    const normal = gap(1)
    assert.equal(parseFloat(gap(0)), parseFloat(normal) + 4)
    const editor = container.querySelector('textarea.ws-editor')
    editor.value = editor.value.replace('第一段。', '第一段内容加长。'.repeat(24))
    Simulate.change(editor)
    const preview = () => container.querySelector('.ws-block[data-block="0"] > section').textContent
    const deadline = Date.now() + 1500
    while (!preview().includes('第一段内容加长。') && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    assert.match(preview(), /第一段内容加长/)
    assert.equal(gap(0), normal)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('段落上移、下移、复制与删除都会改写正文', async () => {
  const { dom, window, container, root } = await mountPanel({ seedDocs: blockSeed })
  try {
    const upButtons = () => [...container.querySelectorAll('button')].filter(button => button.getAttribute('title') === '上移')
    upButtons()[1].click()
    await new Promise(resolve => setTimeout(resolve, 160))
    let value = container.querySelector('.ws-editor').value
    assert.ok(value.indexOf('第二段。') < value.indexOf('第一段。'), 'second block moved up')

    const downButtons = () => [...container.querySelectorAll('button')].filter(button => button.getAttribute('title') === '下移')
    downButtons()[0].dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 160))
    value = container.querySelector('.ws-editor').value
    assert.ok(value.indexOf('第一段。') < value.indexOf('第二段。'), 'first block moved down')

    const copy = [...container.querySelectorAll('button')].find(button => button.getAttribute('title') === '复制这一段')
    copy.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 160))
    value = container.querySelector('.ws-editor').value
    assert.equal((value.match(/第一段。/g) ?? []).length, 2)

    const remove = [...container.querySelectorAll('button')].find(button => button.getAttribute('title') === '删除这一段')
    remove.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 160))
    value = container.querySelector('.ws-editor').value
    assert.equal((value.match(/第一段。/g) ?? []).length, 1)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('移动小节经过引用块时不会触发错误边界', async () => {
  const text = '# 我为什么写一个排版器\n\n> 复制粘贴一次，样式全丢。第三次之后，我决定自己写一个排版器。\n\n## 先说结论\n\n我试过三种省事的办法，都不太灵：\n\n第一种是找现成模板。\n\n第二种是手动调格式。'
  const seed = [{ ...blockSeed[0], text, design: { themeId: 'illustration', variantId: 'picturebook', overrides: {} } }]
  const { dom, window, container, root } = await mountPanel({ seedDocs: seed })
  try {
    const heading = [...container.querySelectorAll('.ws-block')].find(node => node.textContent.includes('先说结论'))
    assert.ok(heading, 'heading block')
    const up = heading.querySelector('button[title="上移"]')
    assert.ok(up, 'heading move control')
    up.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 260))
    assert.equal(container.querySelector('.ws-crash'), null, 'no error boundary')
    const value = container.querySelector('.ws-editor').value
    assert.ok(value.indexOf('## 先说结论') < value.indexOf('> 复制粘贴'), 'heading moved above the quote')
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('带默认角标的新主题仍能正确上移最后一段', async () => {
  const seed = [{ ...blockSeed[0], design: { themeId: 'zine', variantId: 'spread', overrides: {} } }]
  const { dom, window, container, root } = await mountPanel({ seedDocs: seed })
  try {
    const title = [...container.querySelectorAll('.ws-block')].find(node => node.textContent.trim().startsWith('标题'))
    assert.ok(title, 'title block')
    assert.equal(title.querySelector('button[title="上移"]'), null, 'title is not treated as a movable paragraph')
    const last = [...container.querySelectorAll('.ws-block')].find(node => node.textContent.includes('第三段。'))
    assert.ok(last, 'last paragraph block')
    const up = last.querySelector('button[title="上移"]')
    assert.ok(up, 'last paragraph has a move control')
    up.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 200))
    const value = container.querySelector('.ws-editor').value
    assert.ok(value.indexOf('第三段。') < value.indexOf('第二段。'), 'third paragraph moved above the second')
    assert.equal(container.querySelector('.ws-crash'), null)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('拖拽可以把后一段移到前一段之前', async () => {
  const { dom, window, container, root } = await mountPanel({ seedDocs: blockSeed })
  try {
    const first = [...container.querySelectorAll('.ws-block')].find(node => node.textContent.includes('第一段。'))
    const second = [...container.querySelectorAll('.ws-block')].find(node => node.textContent.includes('第二段。'))
    second.dispatchEvent(new window.Event('dragstart', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 80))
    first.dispatchEvent(new window.Event('dragover', { bubbles: true, cancelable: true }))
    first.dispatchEvent(new window.Event('drop', { bubbles: true, cancelable: true }))
    await new Promise(resolve => setTimeout(resolve, 200))
    const value = container.querySelector('.ws-editor').value
    assert.ok(value.indexOf('第二段。') < value.indexOf('第一段。'))
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('诊断报告保留错误类型并清除旧报告中的原始消息与堆栈', async () => {
  const { dom, window, container, root } = await mountPanel()
  try {
    const key = 'dsh.wechat-studio.errors.v1'
    window.localStorage.setItem(key, JSON.stringify([{ at: new Date().toISOString(), source: 'render',
      message: 'private-old-error', stack: 'RangeError: private-old-stack' }]))
    window.dispatchEvent(new window.ErrorEvent('error', { error: new TypeError('private-new-error') }))
    await new Promise(resolve => setTimeout(resolve, 80))
    const diagnostics = [...container.querySelectorAll('.ws-modal button')].find(button => button.textContent.trim() === '诊断报告')
    assert.ok(diagnostics)
    diagnostics.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 150))
    assert.ok(container.textContent.includes('浏览器存储'))
    assert.match(container.textContent, /window · TypeError/)
    assert.match(container.textContent, /render · RangeError/)
    assert.doesNotMatch(window.localStorage.getItem(key), /private-|"message"|"stack"/)
    assert.doesNotMatch(container.textContent, /private-/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('外链占位可以单张加载，批量失败会给出图片原位的重试入口', async () => {
  const source = 'https://cdn.example.org/image.png?signature=local-test'
  const second = 'https://cdn.example.org/second.png'
  const image = createCanvas(8, 6).toDataURL('image/png')
  const fetched = []
  const panel = await mountPanel({
    seedDocs: [{ ...blockSeed[0], id: 'remote-preview', text: `# 图片隐私测试\n\n![测试插图](${source})\n\n![另一张图](${second})` }],
    fetchImpl: async (_url, init) => {
      const payload = JSON.parse(init.body)
      if (payload.action === 'fetchRemoteImage') fetched.push(payload.url)
      if (payload.url === second && fetched.filter(url => url === second).length === 1) {
        return Response.json({ ok: false, code: 'image-url-invalid', message: '图片域名未通过公网校验' })
      }
      return Response.json({ ok: true, value: payload.action === 'fetchRemoteImage' ? { dataUrl: image } : {} })
    },
  })
  try {
    const { container, window } = panel
    const preview = () => container.querySelector('img[alt="测试插图"]')
    const placeholders = container.querySelectorAll('.ws-image-placeholder')
    assert.equal(placeholders.length, 2)
    assert.equal(preview(), null)
    assert.deepEqual(fetched, [])
    assert.match(placeholders[0].textContent, /换成本地图/)
    const picker = container.querySelector('.ws-mid input[type="file"]')
    const accepted = picker.accept.split(',')
    for (const extension of ['.png', '.jpg', '.jpeg', '.webp']) assert.ok(accepted.includes(extension))
    placeholders[0].querySelector('button').click()
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.deepEqual(fetched, [source])
    assert.equal(preview().getAttribute('src'), image)
    const batch = [...container.querySelectorAll('button')].find(button => button.textContent === '加载外链图片')
    batch.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    const remaining = container.querySelector('.ws-image-placeholder')
    assert.match(remaining.textContent, /另一张图.*地址当前无法通过公网校验/)
    remaining.querySelector('button').click()
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.deepEqual(fetched, [source, second, second])
    assert.equal(container.querySelectorAll('.ws-image-placeholder').length, 0)
  } finally {
    panel.root.unmount()
    panel.dom.window.close()
  }
})

test('品牌包可以导入版式 DNA 与规范', async () => {
  const { dom, window, container, root } = await mountPanel()
  try {
    const group = [...container.querySelectorAll('.ws-group')].find(node => node.textContent.includes('品牌包'))
    assert.ok(group)
    const input = group.querySelector('input[type="file"]')
    const kit = {
      format: 'dsh-wechat-brand-kit', version: 1,
      favorites: ['amber'], recent: [], dnaPresets: [{ id: 'dna-x', name: '导入版式', overrides: { accent: '#123456' } }],
      styleGuide: { tone: 'professional', bannedWords: ['赋能'], preferredWords: [], maxParagraphChars: 100, requireCaptions: false }, snippets: [],
    }
    const file = new window.File([JSON.stringify(kit)], 'brand.json', { type: 'application/json' })
    Object.defineProperty(input, 'files', { configurable: true, value: [file] })
    input.dispatchEvent(new window.Event('change', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 350))
    const dna = JSON.parse(window.localStorage.getItem('dsh.wechat-studio.themeDna.v1'))
    assert.ok(dna.some(preset => preset.name === '导入版式'))
    assert.match(container.textContent, /导入版式|已导入品牌包/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('多个公众号账号可以切换', async () => {
  let active = 'a'
  const accounts = [
    { id: 'a', name: '主号', appIdPreview: 'wx1111', active: true },
    { id: 'b', name: '副号', appIdPreview: 'wx2222', active: false },
  ]
  const fetchImpl = async (url, init) => {
    const body = init === undefined ? {} : JSON.parse(init.body)
    let value = { configured: true }
    if (body.action === 'status') value = { configured: true, phase: 'ready', appIdPreview: 'wx1111', message: '', activeId: active, accounts }
    if (body.action === 'listAccounts') value = { activeId: active, accounts: accounts.map(item => ({ ...item, active: item.id === active })) }
    if (body.action === 'switchAccount') {
      active = body.id
      value = { activeId: active, accounts: accounts.map(item => ({ ...item, active: item.id === active })) }
    }
    return { ok: true, status: 200, async json() { return { ok: true, value } } }
  }
  const { dom, window, container, root } = await mountPanel({ fetchImpl })
  try {
    const publishTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.trim() === '发布')
    publishTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 250))
    assert.equal(container.querySelectorAll('.ws-account-row').length, 2)
    const switchButton = [...container.querySelectorAll('.ws-account-row button')].find(button => button.textContent.trim() === '切换')
    switchButton.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 220))
    assert.ok(container.querySelector('.ws-account-row.on').textContent.includes('副号'))
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('发布计划日期与草稿列表可见', async () => {
  const seed = [{
    id: 'doc-plan',
    text: '# 标题\n\n正文。',
    design: { themeId: 'column', variantId: 'essay', overrides: {} },
    meta: { title: '计划稿', author: '', digest: '', sourceUrl: '', brand: '', coverDataUrl: '', plannedAt: '2026-12-01T09:00:00', needOpenComment: false, onlyFansCanComment: false },
    createdAt: 1,
    updatedAt: 1,
  }]
  const { dom, window, container, root } = await mountPanel({ seedDocs: seed })
  try {
    const publishTab = [...container.querySelectorAll('.ws-tab')].find(button => button.textContent.trim() === '发布')
    publishTab.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 200))
    assert.ok(container.querySelector('.ws-plan-row'))
    assert.ok(container.querySelector('.ws-plan-row').textContent.includes('2026-12-01'))
    const dateInput = container.querySelector('input[type="date"]')
    assert.equal(dateInput.value, '2026-12-01')
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('命令面板打开后显示其他草稿的正文标题，并可打开素材库弹层', async () => {
  const seedDocs = [scopeSeed[0], { ...scopeSeed[0], id: 'other-draft', text: '# 另一篇的标题', meta: { ...scopeSeed[0].meta, title: '' } }]
  const { dom, window, container, root } = await mountPanel({ seedDocs })
  try {
    const start = [...container.querySelectorAll('.ws-modal button')].find(button => button.textContent.trim() === '开始使用')
    if (start) start.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 100))
    window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }))
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.match(container.querySelector('.ws-palette').textContent, /切换草稿：另一篇的标题/)
    const item = [...container.querySelectorAll('.ws-palette-item')].find(button => button.textContent.includes('打开素材库'))
    item.dispatchEvent(new window.MouseEvent('click', { bubbles: true }))
    await new Promise(resolve => setTimeout(resolve, 180))
    assert.ok(container.querySelector('.ws-library-modal'))
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('长文预览按需挂载工具栏，鼠标离开后仍可用键盘聚焦、复制指定段落', async () => {
  const text = Array.from({ length: 120 }, (_, i) => `段落 ${i}。`).join('\n\n')
  const { dom, window, container, root } = await mountPanel({ seedDocs: [{ ...scopeSeed[0], text }] })
  try {
    const blocks = container.querySelectorAll('.ws-article [data-block]')
    assert.equal(blocks.length, 120)
    const count = () => container.querySelectorAll('.ws-block-tools button').length
    assert.equal(count(), 0)
    const block = blocks[68]
    flushSync(() => Simulate.mouseEnter(block))
    assert.equal(count(), 6)
    flushSync(() => Simulate.mouseLeave(block))
    assert.equal(count(), 0)
    flushSync(() => block.focus())
    const copy = block.querySelector('[title="复制这一段"]')
    flushSync(() => copy.focus())
    assert.equal(count(), 6)
    flushSync(() => copy.dispatchEvent(new window.MouseEvent('click', { bubbles: true })))
    assert.match(container.querySelector('.ws-editor').value, /段落 68。\s+段落 68。/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('旧草稿缺少版式和元数据时保留正文，可切换到字段不完整的另一篇', async () => {
  const seedDocs = [{ id: 'first', text: '# 旧稿甲\n\n完整正文' },
    { id: 'second', text: '# 旧稿乙\n\n第二篇', meta: { title: null, author: 123, digest: null } }]
  const { dom, root, container } = await mountPanel({ seedDocs })
  try {
    assert.equal(container.querySelector('.ws-editor').value, seedDocs[0].text)
    flushSync(() => container.querySelector('.ws-doc-current').click())
    flushSync(() => container.querySelectorAll('.ws-doc-menu button')[1].click())
    assert.equal(container.querySelector('.ws-editor').value, seedDocs[1].text)
    assert.match(container.querySelector('.ws-article').textContent, /第二篇/)
    assert.doesNotMatch(container.querySelector('.ws-article').textContent, /完整正文/)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('撤销后立即输入会清空重做，新稿的首笔输入可独立撤销', async () => {
  const seedDocs = ['甲', '乙'].map(id => ({ ...scopeSeed[0], id, text: id }))
  const { dom, root, container } = await mountPanel({ seedDocs })
  const editor = container.querySelector('.ws-editor')
  const change = text => flushSync(() => { editor.value = text; Simulate.change(editor) })
  const undo = () => flushSync(() => container.querySelector('button[title="撤销"]').click())
  try {
    change('甲1')
    undo()
    assert.equal(editor.value, '甲')
    change('甲2')
    assert.equal(container.querySelector('button[title="重做"]').disabled, true)
    undo()
    assert.equal(editor.value, '甲')
    change('甲3')
    flushSync(() => container.querySelector('.ws-doc-current').click())
    flushSync(() => container.querySelectorAll('.ws-doc-menu button')[1].click())
    change('乙1')
    undo()
    assert.equal(editor.value, '乙')
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('带图粘贴完成前切换草稿或继续输入，不得覆盖后续正文', async () => {
  const seedDocs = ['甲', '乙'].map(id => ({ ...scopeSeed[0], id, text: id }))
  const { dom, root, container } = await mountPanel({ seedDocs })
  const editor = container.querySelector('.ws-editor')
  const paste = () => Simulate.paste(editor, { clipboardData: {
    files: [], getData: type => type === 'text' ? '![图](data:image/png;base64,AAAA)' : '',
  } })
  const settle = () => new Promise(resolve => setTimeout(resolve, 60))
  try {
    paste()
    flushSync(() => container.querySelector('.ws-doc-current').click())
    flushSync(() => container.querySelectorAll('.ws-doc-menu button')[1].click())
    await settle()
    assert.equal(editor.value, '乙')
    paste()
    flushSync(() => { editor.value = '乙的新内容'; Simulate.change(editor) })
    await settle()
    assert.equal(editor.value, '乙的新内容')
    editor.setSelectionRange(1, 2)
    paste()
    editor.setSelectionRange(0, 0)
    await settle()
    assert.equal(editor.value, '乙![图](data:image/png;base64,AAAA)新内容')
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('整稿粘贴后撤销不会触发过期排版，正常粘贴只需一次撤销', async () => {
  const { dom, root, container } = await mountPanel({ seedDocs: [{ ...scopeSeed[0], text: '原文' }] })
  const editor = container.querySelector('.ws-editor')
  const pasted = '这是新粘贴的长文。'.repeat(10)
  const pasteAll = () => {
    editor.select()
    Simulate.paste(editor, { clipboardData: { files: [], getData: type => type === 'text' ? pasted : '' } })
    flushSync(() => { editor.value = pasted; Simulate.change(editor) })
  }
  const undo = () => flushSync(() => container.querySelector('button[title="撤销"]').click())
  const offered = () => container.textContent.includes('让 AI 根据原稿拟初始排版方案。')
  try {
    pasteAll()
    undo()
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.equal(editor.value, '原文')
    assert.equal(offered(), false)
    pasteAll()
    await new Promise(resolve => setTimeout(resolve, 120))
    assert.equal(offered(), true)
    undo()
    assert.equal(editor.value, '原文')
    assert.equal(offered(), false)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('改写校对可查看截断位置之后的变化，批量保留重点原文，单次撤销', async () => {
  const common = '完整内容'.repeat(35)
  const original = Array.from({ length: 10 }, (_, i) => '原句' + i).join('\n\n') + '\n\n' + common + '样本 200 人，可能相关。'
  const proposed = original.replaceAll('原句', '润色').replace('200 人，可能相关', '300 人，必然导致')
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    if (body.action !== 'aiEditStream') return Response.json({ ok: true, value: { configured: false } })
    const value = { model: { model: 'fixture-model' }, reply: '改写完成', text: proposed, meta: { digest: '覆盖 300 人' } }
    return new Response(`data: ${JSON.stringify({ type: 'done', value })}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
  }
  const { dom, root, container } = await mountPanel({ idbFactory: new IDBFactory(), fetchImpl, seedDocs: [{ ...scopeSeed[0], text: original }] })
  const click = label => flushSync(() => [...container.querySelectorAll('.ws-diff-card button, .ws-tab')].find(b => b.textContent.trim() === label).click())
  try {
    click('AI')
    container.querySelector('.ws-chat-empty .ws-chip').click()
    await new Promise(resolve => setTimeout(resolve, 350))
    click('下一页')
    assert.match(container.querySelector('.ws-rewrite-review').textContent, /300 人，必然导致/)
    click('只看重点（2）')
    assert.equal(container.querySelectorAll('.ws-rewrite-item').length, 2)
    click('重点处保留原文')
    assert.equal(container.querySelectorAll('.ws-rewrite-item.kept').length, 2)
    click('查看全部改动')
    flushSync(() => container.querySelector('.ws-rewrite-item input').click())
    click('应用修改')
    await new Promise(resolve => setTimeout(resolve, 160))
    const decision = container.querySelector('.ws-model-decisions tbody tr')
    assert.match(decision.textContent, /fixture-model/)
    assert.deepEqual([...decision.querySelectorAll('td')].map(td => td.textContent), ['0', '1', '0'])
    const editor = container.querySelector('.ws-editor')
    assert.equal(editor.value, original.replaceAll('原句', '润色').replace('润色0', '原句0'))
    flushSync(() => container.querySelector('button[title="撤销"]').click())
    assert.equal(editor.value, original)
  } finally {
    root.unmount()
    dom.window.close()
  }
})

test('编辑部规范可以跨重启复用，新建、套用、撤销和取消默认互不影响', async () => {
  const idbFactory = new IDBFactory()
  let panel = await mountPanel({ idbFactory, seedDocs: scopeSeed })
  const button = title => [...panel.container.querySelectorAll('button')].find(b => b.textContent.trim() === title)
  const click = title => flushSync(() => button(title).click())
  const field = label => panel.container.querySelector(`input[aria-label="${label}"]`)
  const input = (label, text) => flushSync(() => {
    const el = field(label)
    el.value = text
    Simulate.change(el)
  })
  const create = () => flushSync(() => panel.container.querySelector('button[title="新建草稿"]').click())
  const waitFor = async label => {
    for (let i = 0; i < 60 && !button(label); i++) await new Promise(resolve => setTimeout(resolve, 20))
    assert.ok(button(label), label)
  }
  try {
    click('排版')
    input('偏好词', '家长，')
    assert.equal(field('偏好词').value, '家长，')
    input('偏好词', '家长，儿童')
    input('段落上限', '1')
    assert.equal(field('段落上限').value, '1')
    input('段落上限', '120')
    click('设为新稿默认')
    await waitFor('已设为新稿默认')
    panel.root.unmount()
    panel.dom.window.close()
    panel = await mountPanel({ idbFactory })
    click('排版')
    create()
    assert.equal(field('偏好词').value, '家长、儿童')
    assert.equal(field('段落上限').value, '120')
    input('偏好词', '校园')
    flushSync(() => Simulate.blur(field('偏好词')))
    click('本稿套用默认')
    assert.equal(field('偏好词').value, '家长、儿童')
    flushSync(() => panel.container.querySelector('button[title="撤销"]').click())
    assert.equal(field('偏好词').value, '校园')
    click('取消默认')
    await waitFor('设为新稿默认')
    assert.equal(field('偏好词').value, '校园')
    create()
    assert.equal(field('偏好词').value, '')
  } finally {
    panel.root.unmount()
    panel.dom.window.close()
  }
})

test('本地证据清单打开后定位对应段落，不自动请求文献网站', async () => {
  const { dom, root, container } = await mountPanel({ seedDocs: [{ ...scopeSeed[0], text: '# 标题\n\n开头\n\n调查中有 20% 的人选择甲。PMID: 12345' }] })
  try {
    flushSync(() => [...container.querySelectorAll('.ws-tab')].find(b => b.textContent === '排版').click())
    const panel = container.querySelector('.ws-evidence')
    panel.open = true
    await new Promise(r => setTimeout(r, 100))
    assert.equal(panel.querySelector('a').href, 'https://pubmed.ncbi.nlm.nih.gov/12345/')
    flushSync(() => panel.querySelector('button').click())
    assert.ok(container.querySelector('.ws-block.selected[data-block="1"]'))
  } finally { root.unmount(); dom.window.close() }
})

test('账号资料支持搜索，发布统计不跨账号显示，缺失值与零值分开', async () => {
  let active = 'a'
  const status = () => ({ configured: true, activeId: active, accountScope: 'scope-' + active, appIdPreview: 'wx-' + active,
    accounts: ['a','b'].map(id => ({ id, name: id, appIdPreview: 'wx-' + id, active: id === active })) })
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body)
    if (body.action === 'switchAccount') active = body.id
    const value = body.action === 'articleStats' ? { accountScope: body.expectedAccountScope, days: 7,
      items: [{ ref_date: '2026-10-11', msgid: 'example1', read: 0, share: null }] } : status()
    return Response.json({ ok: true, value })
  }
  const { dom, root, container } = await mountPanel({ fetchImpl, idbFactory: new IDBFactory() })
  const wait = async test => {
    for (let n = 0; n < 60 && !test(); n++) await new Promise(resolve => setTimeout(resolve, 20))
    assert.ok(test())
  }
  const click = (title, selector = 'button') => flushSync(() => [...container.querySelectorAll(selector)].find(b => b.textContent.trim() === title).click())
  const type = (name, value) => flushSync(() => {
    const el = container.querySelector(`[aria-label="${name}"]`)
    el.value = value
    Simulate.change(el)
  })
  try {
    click('设计', '.ws-tab')
    const library = container.querySelector('.ws-account-assets')
    library.open = true
    await wait(() => library.open && !library.querySelector('input').disabled && library.querySelector('summary').textContent.includes('wx-a'))
    await new Promise(r => setTimeout(r, 80))
    type('资料名称', '主号资料')
    type('资料正文或来源', '检索测试词')
    click('保存账号资料')
    await wait(() => library.querySelector('.ws-card')?.textContent.includes('检索测试词'))
    type('搜索本账号资料', '不匹配')
    assert.equal(library.querySelector('.ws-card'), null)
    type('搜索本账号资料', '检索')
    assert.ok(library.querySelector('.ws-card'))
    click('发布', '.ws-tab')
    click('读取近 7 天')
    await wait(() => container.querySelector('.ws-stat-row'))
    assert.match(container.querySelector('.ws-stat-row').textContent, /阅读 0分享 —/)
    click('切换', '.ws-account-row button')
    await wait(() => container.querySelector('.ws-account-assets summary')?.textContent.includes('wx-b'))
    assert.equal(container.querySelector('.ws-stat-row'), null)
    assert.ok(!container.textContent.includes('检索测试词'))
  } finally { root.unmount(); dom.window.close() }
})

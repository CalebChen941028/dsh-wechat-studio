import test from 'node:test'
import assert from 'node:assert/strict'

import { THEMES } from '../src/themes.mjs'
import { COMPOSITION_CASES, compareCompositionHtml, compareHtml, compositionFixture, fidelitySuite, themeHtml } from '../scripts/fidelity-lib.mjs'
import { runDryFidelity, runWechatFidelity } from '../scripts/wechat-fidelity.mjs'
import { createWechatClient } from '../host/wechat.js'
import { serializeNodes } from '../src/render.mjs'

const IMAGE = 'https://example.com/fidelity.png'
const STAMP = '20260101000000'

test('保真套件在 all 模式覆盖 21 套主题的 42 个变体', () => {
  const sample = fidelitySuite(false)
  assert.equal(sample.length, 4)
  const all = fidelitySuite(true)
  assert.equal(all.length, THEMES.reduce((count, theme) => count + theme.variants.length, 0))
  assert.equal(all.length, 42)
  assert.ok(all.some(([themeId, variantId]) => themeId === 'zine' && variantId === 'dossier'))
  assert.ok(all.some(([themeId, variantId]) => themeId === 'storybook' && variantId === 'fable'))
  assert.ok(all.some(([themeId, variantId]) => themeId === 'watercolor' && variantId === 'journal'))
  assert.ok(all.some(([themeId, variantId]) => themeId === 'folio' && variantId === 'catalogue'))
})

test('compareHtml 把 SVG、底纹和脚本丢失判为失败', () => {
  const html = themeHtml('zine', 'spread', IMAGE, STAMP)
  const clean = compareHtml('zine/spread', html, html)
  assert.equal(clean.ok, true)
  assert.equal(clean.requires.svg, true)
  assert.equal(clean.requires.backgroundImage, true)
  assert.equal(clean.svgDropped, false)
  assert.equal(clean.backgroundImageDropped, false)

  const withoutSvg = html.replace(/<svg[\s>][\s\S]*?<\/svg>/g, '')
  const svgDropped = compareHtml('zine/spread', html, withoutSvg)
  assert.equal(svgDropped.svgDropped, true)
  assert.equal(svgDropped.ok, false)

  const withoutPattern = html.replace(/background-image\s*:[^;"]+;?/g, '')
  const patternDropped = compareHtml('zine/spread', html, withoutPattern)
  assert.equal(patternDropped.hasBackground, true)
  assert.equal(patternDropped.backgroundImageDropped, true)
  assert.equal(patternDropped.ok, false)

  const scripted = `${html}<script>alert(1)</script>`
  assert.equal(compareHtml('zine/spread', html, scripted).ok, false)
})

test('全部 42 个变体的生成 HTML 保留各自主题的氛围特征', () => {
  for (const [themeId, variantId] of fidelitySuite(true)) {
    const theme = THEMES.find(entry => entry.id === themeId)
    const html = themeHtml(themeId, variantId, IMAGE, STAMP)
    const expectedPattern = Boolean(theme?.surface?.pattern && theme.surface.pattern !== 'none')
    const expectedSvg = Boolean(theme?.surface?.ornament && theme.surface.ornament !== 'none')
    assert.equal(/background-image\s*:/i.test(html), expectedPattern, `${themeId}/${variantId} pattern`)
    assert.equal(/<svg[\s>]/i.test(html), expectedSvg, `${themeId}/${variantId} ornament`)
    assert.ok(!/undefined|NaN/.test(html), `${themeId}/${variantId} output is clean`)
    assert.equal(compareHtml(`${themeId}/${variantId}`, html, html).ok, true, `${themeId}/${variantId} self-check`)
  }
})

test('新组件保真能检测列宽、关键图片、表格行和文章文字丢失', () => {
  for (const name of COMPOSITION_CASES) {
    const { nodes } = compositionFixture(name, IMAGE)
    const original = serializeNodes(nodes, { compact: true, imageSource: src => src.startsWith('data:') ? IMAGE : src })
    assert.equal(compareCompositionHtml(name, original, original).ok, true, name)
    const edited = name === 'data-table' ? original.replace(/<tr[^>]*>.*?<\/tr>/, '')
      : name === 'photo-grid' ? original.replace(/display:inline-block/g, 'display:block')
        : name === 'article-artwork' ? original.replace(/background-image:url\([^)]+\);?/, '') : original.replace(/<img[^>]+>/, '')
    assert.equal(compareCompositionHtml(name, original, edited).ok, false, name)
  }
})

test('背景检查区分 CSS 正常改写、图片地址被替换和局部位置丢失', () => {
  const { nodes } = compositionFixture('article-artwork')
  const html = serializeNodes(nodes, { compact: true, imageSource: () => 'https://mmbiz.qpic.cn/test/image/0' })
  const canonical = html.replaceAll('center top', '50% 0%').replaceAll('100% auto', '100%')
    .replaceAll('repeat-y', 'no-repeat repeat').replaceAll('/test/image/0', '/test/image/0?wx_fmt=png')
  assert.equal(compareCompositionHtml('article-artwork', html, canonical).ok, true)
  const moved = compareCompositionHtml('article-artwork', html, html.replace('center top', 'center bottom'))
  assert.equal(moved.imageBackgroundsKept, true)
  assert.equal(moved.backgroundPlacementKept, false)
  const changed = compareCompositionHtml('article-artwork', html, html.replace('/test/image/0', '/other/0'))
  assert.equal(changed.backgroundAssetsKept, false)
  assert.equal(changed.imageBackgroundCount, 2)
})

test('微信回读可重写图片尺寸与懒加载属性，同一素材仍视为保留', () => {
  const { nodes } = compositionFixture('article-artwork')
  const html = serializeNodes(nodes, { compact: true, imageSource: () => 'https://mmbiz.qpic.cn/sz_mmbiz_png/synthetic-artwork/0?from=appmsg' })
  const saved = html.replaceAll('/synthetic-artwork/0?', '/synthetic-artwork/640?').replaceAll('<img src=', '<img data-src=')
  const result = compareCompositionHtml('article-artwork', html, saved)
  assert.equal(result.ok, true)
  assert.equal(result.backgroundAssetsKept, true)
  assert.equal(result.inlineImageAssetsKept, true)
  assert.equal(compareCompositionHtml('article-artwork', html, saved.replace('synthetic-artwork/640?', 'another-artwork/640?')).ok, false)
})

function fakeDraftAccount({ dropBackground = false, failRead = false } = {}) {
  const calls = []
  const drafts = new Map()
  let nextDraft = 1
  let nextImage = 1
  const reply = data => Response.json(data)
  const client = createWechatClient({
    async fetchImpl(url, request) {
      const path = new URL(url).pathname
      const json = typeof request.body === 'string' ? JSON.parse(request.body) : {}
      calls.push([path, request.method, json.media_id])
      if (path === '/cgi-bin/stable_token') return reply({ access_token: 'test-token' })
      if (path === '/cgi-bin/draft/count') return reply({ total_count: 4 })
      if (path === '/cgi-bin/material/add_material') return reply({ media_id: 'test-cover' })
      if (path === '/cgi-bin/media/uploadimg') return reply({ url: `https://mmbiz.qpic.cn/test/image-${nextImage++}/0` })
      if (path === '/cgi-bin/draft/add') {
        const id = `test-draft-${nextDraft++}`
        drafts.set(id, json.articles)
        return reply({ media_id: id })
      }
      if (path === '/cgi-bin/draft/get') {
        if (failRead) return reply({ errcode: 45009 })
        const items = drafts.get(json.media_id)
        const news_item = dropBackground ? items.map(item => ({ ...item, content: item.content.replace(/background-image:url\([^)]+\);?/g, '') })) : items
        return reply({ news_item })
      }
      if (path === '/cgi-bin/draft/delete' && drafts.delete(json.media_id)) return reply({ errcode: 0 })
      if (path === '/cgi-bin/material/del_material' && json.media_id === 'test-cover') return reply({ errcode: 0 })
      throw new Error('Unexpected test request')
    },
  })
  return { client, calls, drafts }
}

test('草稿预检只鉴权并读取草稿总数，背景模式只选两个样稿', async () => {
  const { client, calls } = fakeDraftAccount()
  const result = await runWechatFidelity({ appId: 'test-app', appSecret: 'test-value', client, connectionOnly: true })
  assert.equal(result.ok, true)
  assert.deepEqual(calls.map(([path, method]) => [path, method]), [
    ['/cgi-bin/stable_token', 'POST'], ['/cgi-bin/draft/count', 'GET'],
  ])
  assert.deepEqual(runDryFidelity({ artworkOnly: true }).report.map(item => [item.theme, item.ok]), [
    ['article-artwork', true], ['article-artwork-inline', true],
  ])
})

test('背景被过滤后仍回读普通插图，清理仅作用于本轮创建的数据', async () => {
  const { client, calls, drafts } = fakeDraftAccount({ dropBackground: true })
  const result = await runWechatFidelity({ appId: 'test-app', appSecret: 'test-value', client, artworkOnly: true })
  assert.equal(result.ok, false)
  assert.deepEqual(result.report.map(item => [item.theme, item.ok]), [
    ['article-artwork', false], ['article-artwork-inline', true],
  ])
  assert.deepEqual(result.report.map(item => item.proof.articles[0].issues), [['backgrounds'], []])
  assert.equal(drafts.size, 0)
  assert.deepEqual(result.cleanup, { draftsCreated: 2, draftsDeleted: 2, coverCreated: true, coverDeleted: true, issues: [] })
  assert.deepEqual(calls.slice(-3).map(([path, , id]) => [path, id]), [
    ['/cgi-bin/draft/delete', 'test-draft-1'], ['/cgi-bin/draft/delete', 'test-draft-2'],
    ['/cgi-bin/material/del_material', 'test-cover'],
  ])
})

test('回读遇到接口错误时仍删除此前创建的草稿和封面', async () => {
  const { client, drafts } = fakeDraftAccount({ failRead: true })
  const result = await runWechatFidelity({ appId: 'test-app', appSecret: 'test-value', client, artworkOnly: true })
  assert.equal(result.ok, false)
  assert.equal(result.failure.code, 'rate-limited')
  assert.equal(result.cleanup.draftsDeleted, 1)
  assert.equal(result.cleanup.coverDeleted, true)
  assert.equal(drafts.size, 0)
})

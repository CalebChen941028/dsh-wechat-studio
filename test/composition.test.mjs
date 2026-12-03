import assert from 'node:assert/strict'
import test from 'node:test'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import { JSDOM } from 'jsdom'
import { componentBlocks, composeDesign, contrastRatio, defaultDesign, parseArticle } from '../src/engine.mjs'
import { editorialArtwork, encodeArtworkImage, normalizeArtwork, renderArtworkPng } from '../src/artwork.mjs'
import { reconcileEditedComponents, rebindComponentImages, resolveComponents } from '../src/composition.mjs'
import { buildArticle, collectArticleImages, collectDataImages, collectRemoteImages, estimateWechatDraft, measureDraftHtml,
  rewriteImageSources, serializeNodes } from '../src/render.mjs'
import { prepareAiEdit, readAiEditResult } from '../host/ai.js'

const article = '# 图册\n\n引言。\n\n![近景](wsimg://a)\n\n![远景](wsimg://b)\n\n注释。'
const component = { start: 2, end: 3, layout: 'columns', split: 60, style: { gap: 12, padding: 10, background: '#193A45', ink: '#193A45' } }

test('插图组合保留正文与两个独立图注，预览和微信 HTML 使用相同布局', () => {
  const design = composeDesign({ custom: { blueprint: { cover: { enabled: true, image: 'first' }, components: [component] } } })
  const images = new Map([['wsimg://a', 'https://example.org/near.png'], ['wsimg://b', 'https://example.org/far.png']])
  const tree = buildArticle({ blocks: parseArticle(article).blocks, design, resolveImage: src => images.get(src) })
  const parent = tree.nodes[0].children.find(node => node?.component)
  assert.deepEqual(parent.children[0].children[0].children.map(cell => cell.children[0].sourceIndex), [1, 2])
  assert.notEqual(parent.style.color, parent.style.backgroundColor)
  const html = serializeNodes(tree.nodes)
  assert.doesNotMatch(html, /sourceIndex|data-block|<(?:style|script)\b/)
  const body = new JSDOM(html).window.document.body
  assert.deepEqual([...body.querySelectorAll('img')].map(img => img.alt), ['近景', '远景'])
  assert.equal(body.querySelector('img').parentElement.parentElement.style.width, '57.6%')
  assert.ok(body.textContent.indexOf('引言。') < body.textContent.indexOf('近景'))
  assert.ok(body.textContent.indexOf('远景') < body.textContent.indexOf('注释。'))
  assert.deepEqual(collectArticleImages(tree.nodes), [...images.values()])
})

test('组件锚点跟随原图，校验相邻关系与重复段落，素材库引用转换后仍保留编排', () => {
  const original = componentBlocks(article)
  const bound = resolveComponents(original, [component, { ...component, start: 3, end: 4 }]).map(place => place.component)
  assert.equal(bound.length, 1)
  const shift = componentBlocks(article.replace('引言。', '新段落。\n\n引言。').replace('近景', '新图注'))
  assert.deepEqual(resolveComponents(shift, bound)[0].indexes, [2, 3])
  assert.deepEqual(resolveComponents(componentBlocks(article.replace('![远景]', '插入一段。\n\n![远景]')), bound), [])
  const duplicate = componentBlocks(article.replace('注释。', '![新近景](wsimg://a)\n\n注释。'))
  assert.deepEqual(resolveComponents(duplicate, bound), [])
  const updated = componentBlocks(article.replace('wsimg://a', 'data:image/png;base64,aGVsbG8='))
  const design = rebindComponentImages({ custom: { blueprint: { components: bound } } }, original, updated)
  assert.deepEqual(resolveComponents(updated, design.custom.blueprint.components)[0].indexes, [1, 2])
})

test('仅排版的模型输出只应用设计，过滤非法 CSS 且不会将内嵌图片字节送给模型', () => {
  const source = article.replace('wsimg://a', 'data:image/png;base64,YXNzZXQ=')
  const request = prepareAiEdit({ instruction: '把两张照片做成跨页图版', text: source, purpose: 'layout', mode: 'fresh' })
  assert.match(request.prompt, /2 IMAGE 近景/)
  assert.doesNotMatch(request.prompt, /YXNzZXQ=/)
  const response = readAiEditResult(JSON.stringify({
    text: '改写后的正文', meta: { title: '替换标题' },
    design: { custom: { blueprint: { components: [{ ...component, style: { background: 'url(https://example.org/a)', padding: 900, arbitrary: '<script>' } }] } } },
  }), request, {})
  assert.equal(response.text, undefined)
  assert.equal(response.meta, undefined)
  assert.deepEqual(response.design.custom.blueprint.components[0].style, { padding: 28 })
  assert.ok(response.design.custom.blueprint.components[0].targets)
})

test('草稿 HTML 校验按字符和 UTF-8 字节计数，图片域名必须匹配微信 CDN', () => {
  assert.deepEqual(measureDraftHtml('A图🖼'), { characters: 3, bytes: 8, tooLarge: false })
  assert.equal(measureDraftHtml('图'.repeat(19999)).tooLarge, false)
  assert.equal(measureDraftHtml('图'.repeat(20000)).tooLarge, true)
  const source = '# 图片\n\n![](data:image/svg+xml;base64,AA==)\n\n![](https://not-mmbiz.qpic.cn.example.org/a)\n\n![](https://mmbiz.qpic.cn/a)'
  const tree = buildArticle({ blocks: parseArticle(source).blocks, design: composeDesign({}) })
  assert.doesNotMatch(serializeNodes(tree.nodes), /data:image\/svg/)
  assert.deepEqual(collectRemoteImages(tree.nodes), ['https://not-mmbiz.qpic.cn.example.org/a'])
})

test('改写同一处文字保留组件，拆段需要重新选择范围', () => {
  const original = '# 标题\n\n开头\n\n## 标记\n\n原始说明。\n\n> 引用文字。\n\n尾声。'
  const before = componentBlocks(original)
  const design = { custom: { blueprint: { components: resolveComponents(before, [{ start: 2, end: 3, layout: 'stack' }]).map(entry => entry.component) } } }
  const edited = componentBlocks(original.replace('原始说明。', '更新后的说明。'))
  const rebound = reconcileEditedComponents(design, before, edited)
  assert.equal(rebound.needsReview, 0)
  assert.deepEqual(resolveComponents(edited, rebound.design.custom.blueprint.components)[0].indexes, [1, 2])
  const split = reconcileEditedComponents(design, before, componentBlocks(original.replace('原始说明。', '第一段。\n\n第二段。')))
  assert.equal(split.needsReview, 1)
  assert.deepEqual(split.design.custom.blueprint.components, [])
})

test('模型插画可在封面和正文复用为可解码的 PNG，原图和文字均保留', async () => {
  const artwork = editorialArtwork('writing', { accent: '#38564D' })
  const png = renderArtworkPng(artwork)
  const decoded = await loadImage(Buffer.from(png.dataUrl.split(',')[1], 'base64'))
  assert.deepEqual([decoded.width, decoded.height], [640, 400])
  assert.equal(renderArtworkPng(normalizeArtwork(artwork)).dataUrl, png.dataUrl)
  assert.equal(normalizeArtwork({ layers: [{ type: 'svg', color: '#FFFFFF' }, { type: 'ellipse', color: 'url(example.com)' }] }), null)
  const design = composeDesign({ custom: { blueprint: {
    cover: { enabled: true, style: 'poster', image: 'first', artwork },
    components: [{ start: 4, layout: 'stack', artwork: editorialArtwork('nature', {}), artworkPlacement: 'after' }],
  } } })
  const tree = buildArticle({ blocks: parseArticle(article).blocks, design, resolveImage: src => `https://mmbiz.qpic.cn/${src.at(-1)}.png` })
  const html = serializeNodes(tree.nodes, { compact: true })
  const { window } = new JSDOM(html)
  const { document } = window
  try {
    const pictures = [...document.querySelectorAll('img')]
    assert.deepEqual(pictures.map(img => img.alt), [artwork.alt, '近景', '远景', '纸纹底上的枝叶和日轮插画'])
    assert.match(document.body.textContent, /图册.*引言。.*近景.*远景.*注释。/s)
    assert.doesNotMatch(html, /<(?:svg|script|style|canvas)\b/)
    assert.equal(estimateWechatDraft(tree.nodes).estimate.tooLarge, false)
  } finally { window.close() }
})

test('海报缺少图形时补全插画，局部重排保留锁定范围和全局配色', () => {
  const poster = prepareAiEdit({ instruction: '做成海报', text: article, purpose: 'layout', visual: 'poster' })
  const result = readAiEditResult(JSON.stringify({ design: { custom: { name: '画册', palette: { accent: '#38564D' } } } }), poster, {})
  assert.equal(result.localArtwork, true)
  assert.equal(result.design.custom.blueprint.cover.style, 'poster')
  assert.ok(result.design.custom.blueprint.cover.artwork.layers.length > 0)
  const modelArtwork = { layers: [{ type: 'ellipse', color: '#F4AC6F' }], alt: '模型绘制的橙色日轮' }
  const drawn = readAiEditResult(JSON.stringify({ design: { custom: { blueprint: { cover: { artwork: modelArtwork } } } } }), poster, {})
  assert.equal(drawn.localArtwork, false)
  assert.equal(drawn.design.custom.blueprint.cover.artwork.alt, modelArtwork.alt)

  const opening = prepareAiEdit({ instruction: '画一张开场插画，保留正文。', text: article, purpose: 'layout' })
  assert.match(opening.prompt, /用户明确要求开场插画/)
  const incomplete = readAiEditResult(JSON.stringify({ design: { custom: { palette: { accent: '#38564D' } } } }), opening, {})
  assert.equal(incomplete.openingArtwork, true)
  assert.equal(incomplete.text, undefined)

  const prior = { custom: { name: '画册', palette: { accent: '#38564D' }, blueprint: { components: [component] } } }
  const scope = prepareAiEdit({ instruction: '只重排第四块', text: article, purpose: 'layout', design: prior,
    layoutScope: { start: 3, end: 4 }, lockedBlocks: [3] })
  const scoped = readAiEditResult(JSON.stringify({ design: { custom: { palette: { accent: '#861234' }, blueprint: {
    components: [{ start: 3, layout: 'stack' }, { start: 4, layout: 'steps' }],
  } } } }), scope, {})
  assert.equal(scoped.skippedComponents, 1)
  assert.equal(scoped.design.custom.palette.accent, composeDesign(prior).colors.accent)
  const placements = resolveComponents(componentBlocks(article), scoped.design.custom.blueprint.components)
  assert.deepEqual(placements.map(entry => [entry.component.layout, entry.indexes]), [['columns', [1, 2]], ['steps', [3]]])
})

test('压缩内联样式保住 60 段样稿，正文文字和必要样式保留', () => {
  const draft = '# 城市笔记\n\n' + Array.from({ length: 60 }, (_, index) => '小路沿着河边延伸，早晨时常有人停下片刻。'.repeat(5) + index).join('\n\n')
  const { blocks } = parseArticle(draft)
  const { nodes } = buildArticle({ blocks, design: composeDesign(defaultDesign(blocks, draft)) })
  const full = serializeNodes(nodes)
  const compact = serializeNodes(nodes, { compact: true })
  assert.equal(measureDraftHtml(full).tooLarge, true)
  assert.equal(estimateWechatDraft(nodes).estimate.tooLarge, false)
  const before = new JSDOM(full).window
  const after = new JSDOM(compact).window
  try {
    assert.equal(after.document.body.textContent, before.document.body.textContent)
    assert.equal(after.document.querySelector('section').style.lineHeight, before.document.querySelector('section').style.lineHeight)
  } finally { before.close(); after.close() }
})

const paperArtwork = {
  aspect: 'landscape', grain: false, background: '#FFFFEE',
  gradient: { type: 'linear', angle: 90, stops: [{ at: 0, color: '#FFFFFF' }, { at: 100, color: '#202040' }] },
}
const inkOrnament = { aspect: 'strip', background: 'transparent', grain: false,
  layers: [{ type: 'ellipse', opacity: 0.5, color: '#305879', x: 50, y: 52, w: 38, h: 48 }] }

async function artworkContext(dataUrl) {
  const png = await loadImage(Buffer.from(dataUrl.split(',')[1], 'base64'))
  const context = createCanvas(png.width, png.height).getContext('2d')
  context.drawImage(png, 0, 0)
  return { context, width: png.width, height: png.height }
}

test('上传图片保留透明像素，同一图可减淡为可读背景并转存到微信', async () => {
  const data = new Uint8Array([15, 65, 105, 255, 0, 0, 0, 0, 15, 65, 105, 255, 240, 230, 210, 255])
  const artwork = encodeArtworkImage({ width: 2, height: 2, data }, '封面边角')
  const original = await artworkContext(renderArtworkPng(artwork).dataUrl)
  assert.deepEqual([...original.context.getImageData(0, 0, 2, 2).data], [...data])
  assert.equal(renderArtworkPng({ raster: { ...artwork.raster, data: 'AAAA' } }), null)
  const { blocks } = parseArticle('# 工坊\n\n正文原样保留。')
  const design = composeDesign({ custom: { palette: { bg: '#FFFFFF', text: '#111111', accent: '#18263B', secondary: '#1A2430' },
    blueprint: { artwork: { page: { artwork, repeat: true, strength: 0.3 } } },
  } })
  const tree = buildArticle({ blocks, design })
  const sources = collectDataImages(tree.nodes)
  assert.equal(sources.length, 1)
  const blended = await artworkContext(sources[0])
  const [red, , , alpha] = blended.context.getImageData(0, 0, 1, 1).data
  assert.ok(red > 15 && red < 255)
  assert.equal(alpha, 255)
  const cdn = 'https://mmbiz.qpic.cn/mmbiz_png/local-artwork/0'
  rewriteImageSources(tree.nodes, new Map([[sources[0], cdn]]))
  assert.deepEqual(collectArticleImages(tree.nodes), [cdn])
  assert.match(serializeNodes(tree.nodes), /正文原样保留。/)
})

test('渐变填色、透明背景与半透明图层能输出为小体积的 PNG', async () => {
  const fading = renderArtworkPng({ ...paperArtwork, texture: { kind: 'fibers', amount: 0.25 } })
  const gradient = await artworkContext(fading.dataUrl)
  assert.ok(gradient.context.getImageData(12, 25, 1, 1).data[0] > gradient.context.getImageData(12, 300, 1, 1).data[0] + 80)
  assert.ok(Buffer.from(fading.dataUrl.split(',')[1], 'base64').length < 140000)
  assert.equal(renderArtworkPng(paperArtwork).width, 640)
  const transparent = await artworkContext(renderArtworkPng(inkOrnament).dataUrl)
  const middle = [...transparent.context.getImageData(transparent.width / 2, transparent.height / 2, 1, 1).data]
  assert.deepEqual([...transparent.context.getImageData(1, 1, 1, 1).data], [0, 0, 0, 0])
  assert.ok(middle[3] >= 127 && middle[3] <= 129)
  assert.ok(middle[2] > middle[0])
})

test('整页和局部背景共用正文图片上传流程，可转成普通图且原文不变', async () => {
  const markdown = '# 夜间手记\n\n## 第一节\n\n慢些读。\n\n---\n\n## 第二节\n\n> 泡一壶茶。'
  const custom = { palette: { bg: '#F7EEDB', text: '#373339', accent: '#60543F', secondary: '#4A4A41' },
    options: { showFooter: false }, blueprint: {
      artwork: {
        page: { artwork: paperArtwork, strength: 0.7, repeat: true },
        headings: { artwork: inkOrnament, width: 31 },
        divider: { artwork: inkOrnament, width: 75 },
      },
      components: [{ start: 5, layout: 'stack', artwork: { ...paperArtwork, aspect: 'wide' }, artworkPlacement: 'background' }],
    } }
  const build = overrides => buildArticle({ blocks: parseArticle(markdown).blocks, design: composeDesign({ custom, overrides }) })
  const view = build({})
  const sources = collectDataImages(view.nodes)
  assert.equal(sources.length, 4)
  const background = await artworkContext(view.nodes[0].artworkBackground.src)
  const darkPixel = [...background.context.getImageData(30, 360, 1, 1).data].slice(0, 3)
  const hex = '#' + darkPixel.map(channel => channel.toString(16).padStart(2, '0')).join('')
  assert.ok(contrastRatio(hex, composeDesign({ custom }).colors.accent) >= 4.5)
  assert.ok(estimateWechatDraft(view.nodes).estimate.characters < 7000)
  rewriteImageSources(view.nodes, new Map(sources.map((value, index) => [value, `https://mmbiz.qpic.cn/test/${index}.png`])))
  const html = serializeNodes(view.nodes, { compact: true })
  assert.match(html, /background-repeat:repeat-y/)
  assert.doesNotMatch(html, /data:image|<(?:svg|canvas|script)\b/)
  const original = new JSDOM(html).window
  const images = new JSDOM(serializeNodes(build({ artworkAsImages: true }).nodes)).window
  try {
    assert.equal(original.document.querySelectorAll('[style*="background-image:url"]').length, 2)
    assert.equal(original.document.querySelectorAll('img').length, 3)
    assert.equal(images.document.querySelectorAll('[style*="background-image:url"]').length, 0)
    assert.equal(images.document.querySelectorAll('img').length, 5)
    assert.equal(images.document.body.textContent, original.document.body.textContent)
    assert.match(images.document.body.textContent, /夜间手记.*第一节.*慢些读。.*第二节.*泡一壶茶。/s)
  } finally { original.close(); images.close() }
})

test('对话识别装饰意图，微调时保留未提及的绘图和组件，并允许移除一个版位', () => {
  const text = '# 标题\n\n第一段。\n\n## 章节\n\n第三段。\n\n最后一段。'
  const design = { overrides: { paddingX: 24 }, custom: {
    palette: { bg: '#FEF5E6' }, blueprint: {
      artwork: { page: { artwork: paperArtwork, strength: 0.4 }, headings: { artwork: inkOrnament } },
      components: [{ start: 1, layout: 'stack', style: { padding: 12 } },
        { start: 3, layout: 'stack', artwork: paperArtwork, artworkPlacement: 'background' }],
    },
  } }
  const request = prepareAiEdit({ instruction: '背景淡一点，去掉章首线稿，保留原文', text, design, mode: 'refine' })
  assert.equal(request.layoutOnly, true)
  assert.equal(request.illustrated, true)
  const reply = readAiEditResult(JSON.stringify({ text: '不应覆盖', meta: { title: '不要改' }, design: { custom: { blueprint: {
    artwork: { page: { strength: 0.14 }, headings: null },
    components: [{ start: 3, artworkStrength: 0.15 }],
  } } } }), request, {})
  const blueprint = reply.design.custom.blueprint
  assert.equal(reply.text, undefined)
  assert.equal(reply.meta, undefined)
  assert.equal(reply.design.overrides.paddingX, 24)
  assert.equal(reply.design.custom.palette.bg, '#FEF5E6')
  assert.equal(blueprint.artwork.page.artwork.gradient.stops[1].color, '#202040')
  assert.equal(blueprint.artwork.page.strength, 0.14)
  assert.equal(blueprint.artwork.headings, undefined)
  const components = resolveComponents(componentBlocks(text), blueprint.components)
  assert.deepEqual(components.map(entry => entry.indexes), [[0], [2]])
  assert.equal(components[1].component.artworkPlacement, 'background')
  assert.equal(components[1].component.artworkStrength, 0.15)
  assert.equal(prepareAiEdit({ instruction: '润色段落，并换成水彩背景', text }).layoutOnly, false)
})

test('章首图案和引文可分别在文字左右并排', () => {
  const custom = { options: { showFooter: false }, blueprint: {
    artwork: { headings: { artwork: inkOrnament, width: 24, position: 'right' } },
    components: [{ start: 2, layout: 'stack', artwork: { ...inkOrnament, alt: '青墨印章' }, artworkWidth: 35, artworkPlacement: 'left' }],
  } }
  const { nodes } = buildArticle({ blocks: parseArticle('# 夜读\n\n## 纸灯\n\n> 书页还温热。').blocks, design: composeDesign({ custom }) })
  const [heading, quote] = nodes[0].children.filter(item => item.sourceIndex === 0 || item.component)
  assert.equal(heading.children[1].children[0].tag, 'img')
  assert.equal(quote.children[0].children[0].attrs.alt, '青墨印章')
  assert.match(serializeNodes(nodes), /夜读.*纸灯.*青墨印章.*书页还温热。/s)
})

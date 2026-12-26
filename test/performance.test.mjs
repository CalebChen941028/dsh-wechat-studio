import test from 'node:test'
import assert from 'node:assert/strict'
import { parseArticle, composeDesign, measure, analyzeContent, currentArticleStats, autoCompose, defaultDesign } from '../src/engine.mjs'
import { buildArticle, serializeNodes, nodesToReact } from '../src/render.mjs'

test('长文解析与渲染保持在可接受预算内', () => {
  const paragraph = '这是一段用于压力测试的正文，包含标点、数字 123 和中英文混排。'
  const text = `# 长文压力测试\n\n${Array.from({ length: 3000 }, (_, index) => `## 小节 ${index + 1}\n\n${paragraph.repeat(2)}`).join('\n\n')}`
  const started = Date.now()
  const parsed = parseArticle(text)
  const design = composeDesign({ themeId: 'column', variantId: 'essay', overrides: {} })
  const article = buildArticle({ blocks: parsed.blocks, design, meta: { title: '长文压力测试', author: '', date: '2026-11-21', readingMinutes: 20 } })
  const html = serializeNodes(article.nodes)
  const elapsed = Date.now() - started
  assert.ok(parsed.blocks.length > 3000)
  assert.ok(html.length > 100000)
  assert.ok(elapsed < 5000, `parse+build took ${elapsed}ms`)
})

test('预览图片带 lazy/async 属性，复制 HTML 仍保持原样', () => {
  const article = buildArticle({
    blocks: [{ type: 'image', src: 'https://example.com/a.png', alt: '图', lines: [0, 0], text: '' }],
    design: composeDesign({ themeId: 'column', variantId: 'essay', overrides: {} }),
    meta: { title: 't', author: '', date: '2026-11-21', readingMinutes: 1 },
  })
  const h = (type, props, ...children) => ({ type, props, children })
  const react = nodesToReact(article.nodes, h)
  const findImage = (nodes) => {
    for (const node of nodes) {
      if (node?.type === 'img') return node
      if (Array.isArray(node?.children)) { const found = findImage(node.children); if (found) return found }
    }
    return null
  }
  const image = findImage(react)
  assert.equal(image.props.loading, 'lazy')
  assert.equal(image.props.decoding, 'async')
  assert.ok(!serializeNodes(article.nodes).includes('loading="lazy"'))
})

test('预览未追上输入时，导出使用最新正文与阅读时长，追上后复用解析结果', () => {
  const parsed = parseArticle('旧稿')
  const features = measure(parsed.blocks, '旧稿')
  const latest = currentArticleStats('新'.repeat(1260), '旧稿', parsed, features)
  assert.equal(latest.features.readingMinutes, 3)
  assert.equal(latest.parsed.blocks[0].text, '新'.repeat(1260))
  const same = currentArticleStats('旧稿', '旧稿', parsed, features)
  assert.equal(same.parsed, parsed)
  assert.equal(same.features, features)
})

test('图片编码不改变主题、字数和阅读时长，自动排版与单独分析一致', () => {
  const text = '# 标题\n\n![图](data:image/png;base64,' + 'AI'.repeat(3000) + ')\n\n正文'
  const { blocks } = parseArticle(text)
  const result = autoCompose(blocks, text)
  assert.deepEqual(result.analysis, analyzeContent(blocks, text.replace('AI'.repeat(3000), 'AAAA')))
  assert.deepEqual(result.design, defaultDesign(blocks, text))
  assert.equal(result.analysis.matches.tech, 0)
  assert.equal(result.analysis.features.images, 1)
  assert.equal(result.analysis.features.readingMinutes, 1)
})

test('混排统计保留全角空白、表情和标点的计数规则', () => {
  const text = '中　文 A9%！!😀\n'
  const stats = measure(parseArticle(text).blocks, text)
  assert.equal(stats.chars, 9)
  assert.equal(stats.cjk, 2)
  assert.equal(stats.latinRatio, 0.11)
  assert.equal(stats.exclamations, 2)
  assert.equal(stats.percent, 1)
  assert.equal(stats.digits, 1)
})

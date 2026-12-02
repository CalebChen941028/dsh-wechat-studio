import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewLayoutInput } from '../src/layout-review.mjs'

test('审校按实际排版识别过窄的正文栏，并精确定位', () => {
  const markdown = `# 试印\n\n${'雨后的石砖沿河岸铺开。'.repeat(6)}\n\n${'桥下的裁纸店午后开门。'.repeat(5)}`
  const design = layout => ({ blueprint: { components: [{ start: 1, end: 2, layout, style: { bodySize: 18, padding: 20 } }] } })
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design('columns') }).issues.map(issue => [issue.code, issue.block]), [
    ['narrow-text', 1], ['narrow-text', 2],
  ])
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design('panel') }).issues, [])
})

test('无插画的杂志封面可以审校，并检查明确要求的开场插画', () => {
  const markdown = '# 一本小刊\n\n正文保持原样。'
  const direction = '开场画一张靛青线描插画，画出树影。'
  const design = artwork => ({ blueprint: { cover: { enabled: true, style: 'magazine', artwork } } })
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design(), direction }).issues.map(issue => issue.code), ['missing-opening-art'])
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design(), direction: '删掉开场插画，保留其他版式。' }).issues, [])
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design({ layers: [{ type: 'line', color: '#38556F', points: [[4, 54], [37, 14]] }] }), direction }).issues, [])
})

test('缩小候选表格的列宽时提示折行，保留短数字表格', () => {
  const table = cell => `# 图书清单\n\n| 一 | 二 | 三 | 四 |\n|---|---|---|---|\n| 12 | ${cell} | 18 | 10 |`
  assert.deepEqual(reviewLayoutInput({ markdown: table('20') }).issues, [])
  assert.deepEqual(reviewLayoutInput({ markdown: table('这一栏包含较长的文字说明，需要多次换行后才能看完整。') }).issues.map(issue => [issue.code, issue.block]), [['dense-table', 1]])
})

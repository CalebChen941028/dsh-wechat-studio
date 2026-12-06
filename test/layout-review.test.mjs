import assert from 'node:assert/strict'
import test from 'node:test'
import { compareLayoutDesigns, reviewLayoutInput } from '../src/layout-review.mjs'
import { layoutSections } from '../src/composition.mjs'
import { parseArticle } from '../src/engine.mjs'

test('章节范围包含下级小节，候选差异按有效版式计算', () => {
  const { blocks } = parseArticle('# 刊首\n\n开头。\n\n## 车站\n\n车站正文。\n\n### 售票处\n\n售票处正文。\n\n## 书店\n\n书店正文。')
  const body = blocks.filter(block => block.type !== 'title')
  assert.deepEqual(layoutSections(body).map(({ start, end }) => [start, end]), [[1, 1], [2, 5], [4, 5], [6, 7]])
  const before = { custom: { name: '杂志', palette: { bg: '#F8F0DD' }, type: { bodySize: 15 } } }
  const after = { custom: { ...before.custom, type: { bodySize: 17.5 }, blueprint: {
    components: [{ start: 7, layout: 'stack', style: { fill: 'soft' } }],
    artwork: { title: { artwork: { texture: 'wash' } } },
  } }, overrides: { paddingX: 27 } }
  const changes = compareLayoutDesigns(before, after, body)
  assert.deepEqual(changes.palette, [])
  assert.deepEqual(changes.typography, [{ key: 'bodySize', before: 15, after: 17.5 }])
  assert.deepEqual(changes.components, ['7'])
  assert.deepEqual(changes.artwork, ['title'])
  assert.ok(changes.spacing.some(({ key, after }) => key === 'paddingX' && after === 27))
})

test('审校按实际排版识别过窄的正文栏，并精确定位', () => {
  const markdown = `# 试印\n\n${'雨后的石砖沿河岸铺开。'.repeat(6)}\n\n${'桥下的裁纸店午后开门。'.repeat(5)}`
  const design = layout => ({ blueprint: { components: [{ start: 1, end: 2, layout, style: { bodySize: 18, padding: 20 } }] } })
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design('columns') }).issues.map(issue => [issue.code, issue.block]), [
    ['narrow-text', 1], ['narrow-text', 2],
  ])
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design('panel') }).issues, [])

  const shortChapter = '# 留一页给下一个读者\n\n## 留一盏灯\n\n书架尽头是张窄桌。小灯照亮的范围刚够摊开两本书。读完手边这一页再起身。'
  const split = { type: { bodySize: 16, paddingX: 20 }, blueprint: { components: [{ start: 1, end: 2, layout: 'columns', split: 62 }] } }
  assert.deepEqual(reviewLayoutInput({ markdown: shortChapter, custom: split }).issues.map(({ code, block }) => [code, block]), [['narrow-text', 2]])
  assert.deepEqual(reviewLayoutInput({ markdown: shortChapter, custom: {} }).issues, [])
})

test('审校指出第三处同款强调卡片，保留只用一处强调的稿件', () => {
  const markdown = '# 晚灯\n\n读者推门。\n\n书灯忽然亮了。\n\n桌面很静。'
  const style = { fill: 'soft', radius: 8, padding: 14 }
  const check = indices => reviewLayoutInput({ markdown, custom: { blueprint: {
    components: indices.map(start => ({ start, layout: 'stack', style })),
  } } })
  assert.deepEqual(check([2]).issues, [])
  assert.deepEqual(check([1, 2, 3]).issues.map(({ code, block, level }) => [code, block, level]), [['repeated-cards', 3, 'warning']])
})

test('无插画的杂志封面可以审校，并检查明确要求的开场插画', () => {
  const markdown = '# 一本小刊\n\n正文保持原样。'
  const direction = '开场画一张靛青线描插画，画出树影。'
  const design = artwork => ({ blueprint: { cover: { enabled: true, style: 'magazine', artwork } } })
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design(), direction }).issues.map(issue => issue.code), ['missing-opening-art'])
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design(), direction: '删掉开场插画，保留其他版式。' }).issues, [])
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design(), direction: '保留两张原图。全篇单栏，关闭新增眉题、页脚、海报封面和标题插画。' }).issues, [])
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design(), direction: '关闭旧海报封面，首屏加一张线描插画。' }).issues.map(issue => issue.code), ['missing-opening-art'])
  assert.deepEqual(reviewLayoutInput({ markdown, custom: design({ layers: [{ type: 'line', color: '#38556F', points: [[4, 54], [37, 14]] }] }), direction }).issues, [])
})

test('短标题的左右分栏插画封面可以审校', () => {
  const markdown = '# 周末旧书铺\n\n今早在柜台读了两页。'
  const artwork = { layers: [{ type: 'line', color: '#38556F', points: [[4, 54], [37, 14]] }] }
  const custom = { blueprint: { cover: { enabled: true, style: 'split', artwork } } }
  assert.deepEqual(reviewLayoutInput({ markdown, custom }).issues, [])
})

test('缩小候选表格的列宽时提示折行，保留短数字表格', () => {
  const table = cell => `# 图书清单\n\n| 一 | 二 | 三 | 四 |\n|---|---|---|---|\n| 12 | ${cell} | 18 | 10 |`
  assert.deepEqual(reviewLayoutInput({ markdown: table('20') }).issues, [])
  assert.deepEqual(reviewLayoutInput({ markdown: table('这一栏包含较长的文字说明，需要多次换行后才能看完整。') }).issues.map(issue => [issue.code, issue.block]), [['dense-table', 1]])
})

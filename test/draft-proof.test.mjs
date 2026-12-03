import test from 'node:test'
import assert from 'node:assert/strict'
import { JSDOM } from 'jsdom'

import { compareSavedDraft } from '../src/draft-proof.mjs'

const poster = 'https://mmbiz.qpic.cn/mmbiz_png/printed-art/0'
const texture = 'https://mmbiz.qpic.cn/mmbiz_png/printed-paper/0'
const content = `<section style="background-image:url(${texture});background-position:left top;background-size:40% auto;background-repeat:repeat-y"><p>排版 校对</p><img src="${poster}"></section>`

test('微信草稿校样接受 CDN 尺寸、懒加载、等义样式和标题截断', (context) => {
  const { window } = new JSDOM()
  context.after(() => window.close())
  const headline = '字'.repeat(62) + '📖'
  const submitted = { title: `${headline} 余字`, content, thumbMediaId: 'COVER-1' }
  const returnedHtml = content.replaceAll('/0', '/640?wx_fmt=png').replace('img src=', 'img data-src=')
    .replace('left top', '0% 0%').replace('40% auto', '40%').replace('repeat-y', 'no-repeat repeat')
    .replace('排版 校对', '排版&nbsp;校对')

  const proof = compareSavedDraft([submitted], [{ ...submitted, title: `${headline} `, content: returnedHtml }], window.document)
  assert.deepEqual(proof, { expectedCount: 1, returnedCount: 1, articles: [{ title: headline, issues: [] }], ok: true })
})

test('微信草稿校样按篇区分丢失、内容改动与背景位置变更', (context) => {
  const { window } = new JSDOM()
  context.after(() => window.close())
  const first = { title: '甲篇', content, thumbMediaId: 'COVER-1' }
  const second = { title: '乙篇', content: `<table><tr><td>表格内容</td></tr></table><img src="${poster}">`, thumbMediaId: 'COVER-2' }
  const submitted = [first, second, { ...first, title: '丙篇' }]
  const returned = [
    { ...first, content: content.replace('left top', 'left bottom') },
    { title: '乙篇新标题', content: `<p>另有内容</p><img src="${texture}">`, thumbMediaId: 'COVER-3' },
  ]

  const proof = compareSavedDraft(submitted, returned, window.document)
  assert.deepEqual(proof, {
    expectedCount: 3, returnedCount: 2, ok: false,
    articles: [
      { title: '甲篇', issues: ['placement'] },
      { title: '乙篇', issues: ['title', 'text', 'images', 'structure', 'cover'] },
      { title: '丙篇', issues: ['missing'] },
    ],
  })
  const removed = compareSavedDraft([first], [{ ...first, content: content.replace(/ style="[^"]+"/, '') }], window.document)
  assert.deepEqual(removed.articles[0].issues, ['backgrounds'])
})

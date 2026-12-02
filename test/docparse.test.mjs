import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { JSDOM } from 'jsdom'
import { parseArticle } from '../src/engine.mjs'

// docparse uses the browser DOMParser for HTML/Word XML; supply jsdom's.
const { DOMParser } = new JSDOM('').window
globalThis.DOMParser = DOMParser

const { readDocumentFile, htmlToMarkdown, docxToMarkdown, docxXmlToMarkdown, normalizeMarkdown, markdownFromClipboard } = await import('../src/docparse.mjs')

/** Build the minimal File-like object readDocumentFile expects. */
function fileLike(name, bytes) {
  return {
    name,
    async text() {
      return new TextDecoder('utf-8').decode(bytes)
    },
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
    },
  }
}

test('normalizeMarkdown 去掉行尾空格并压缩多余空行', () => {
  const input = '第一段   \r\n\r\n\r\n\r\n第二段\t\n'
  assert.equal(normalizeMarkdown(input), '第一段\n\n第二段')
})

test('Word 与富文本表格保留空单元格、列顺序和正文中的竖线', () => {
  const cell = value => `<w:tc><w:p><w:r><w:t>${value}</w:t></w:r></w:p></w:tc>`
  const markup = `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr>${cell('项目')}${cell('备注')}</w:tr><w:tr>${cell('A|B')}${cell('')}</w:tr></w:tbl></w:body></w:document>`
  const word = docxXmlToMarkdown(markup)
  const html = htmlToMarkdown('<table><tr><th>项目</th><th>备注</th></tr><tr><td>A|B</td><td></td></tr></table>')
  for (const source of [word, html]) {
    const table = parseArticle(source).blocks[0]
    assert.equal(table.type, 'table')
    assert.deepEqual(table.header, ['项目', '备注'])
    assert.deepEqual(table.rows, [['A|B', '']])
  }
})

test('htmlToMarkdown 保留标题、列表、引用、代码和图片', () => {
  const html = `
    <h1>标题</h1>
    <p>第一段 <strong>加粗</strong>。</p>
    <ul><li>一项</li><li>二项</li></ul>
    <blockquote>一句引用</blockquote>
    <pre>const a = 1;</pre>
    <img src="https://example.com/a.png" alt="配图">
    <hr>
  `
  const markdown = htmlToMarkdown(html)
  assert.match(markdown, /^# 标题/m)
  assert.match(markdown, /- 一项/)
  assert.match(markdown, /- 二项/)
  assert.match(markdown, /> 一句引用/)
  assert.match(markdown, /```\nconst a = 1;\n```/)
  assert.match(markdown, /!\[配图\]\(https:\/\/example\.com\/a\.png\)/)
  assert.match(markdown, /^---/m)
})

test('从微信草稿回读保留 section 中的正文与 data-src 插画', () => {
  const html = '<section><section>雨停了，<strong>石阶</strong>还是湿的。</section>' +
    '<section><img data-src="https://mmbiz.qpic.cn/mmbiz_png/test-divider/640?from=appmsg"></section>' +
    '<figure><img src="https://example.org/placeholder.png" data-src="//mmbiz.qpic.cn/sz_mmbiz_png/test-leaf/640"><figcaption>一片叶子</figcaption></figure>' +
    '<section>顺着河边走回庭院。</section></section>'
  assert.equal(htmlToMarkdown(html), [
    '雨停了，**石阶**还是湿的。',
    '![](https://mmbiz.qpic.cn/mmbiz_png/test-divider/640?from=appmsg)',
    '![一片叶子](https://mmbiz.qpic.cn/sz_mmbiz_png/test-leaf/640)',
    '顺着河边走回庭院。',
  ].join('\n\n'))
})

test('readDocumentFile 读取 Markdown 并按规范归一化', async () => {
  const result = await readDocumentFile(fileLike('note.md', new TextEncoder().encode('# 标题\n\n\n正文  ')))
  assert.equal(result.source, 'markdown')
  assert.equal(result.text, '# 标题\n\n正文')
})

test('readDocumentFile 解析真实 docx 的标题、列表与内嵌图片', async () => {
  const bytes = readFileSync(new URL('./fixtures/sample.docx', import.meta.url))
  const result = await readDocumentFile(fileLike('sample.docx', new Uint8Array(bytes)))
  assert.equal(result.source, 'docx')
  assert.equal(result.images, 1)
  assert.match(result.text, /^# 带图的测试文稿/m)
  assert.match(result.text, /^## 小节标题/m)
  assert.match(result.text, /!\[图片 1\]\(data:image\/png;base64,/)
  assert.match(result.text, /^[-\d]/m)
  assert.match(result.text, /小节正文/)
})

test('docxToMarkdown 对缺失正文的压缩包给出明确错误', async () => {
  await assert.rejects(
    () => docxToMarkdown(new Uint8Array([0, 1, 2, 3]).buffer),
    (error) => {
      assert.match(error.message, /zip|docx|压缩|正文/i)
      return true
    },
  )
})

test('readDocumentFile 拒绝不支持的 PDF，并提示可用格式', async () => {
  await assert.rejects(
    () => readDocumentFile(fileLike('a.pdf', new Uint8Array([1]))),
    (error) => {
      assert.match(error.message, /PDF/)
      assert.match(error.message, /Markdown|Word/)
      return true
    },
  )
})


test('markdownFromClipboard：有结构的 HTML 优先，纯文本回退', () => {
  const rich = markdownFromClipboard('<h2>小标题</h2><p>正文<strong>加粗</strong></p><ul><li>一项</li></ul>', '小标题 正文 加粗 一项')
  assert.equal(rich.converted, true)
  assert.match(rich.markdown, /^## 小标题/m)
  assert.match(rich.markdown, /- 一项/)
  const plain = markdownFromClipboard('<div>普通文字</div>', '保留纯文本')
  assert.equal(plain.converted, false)
  assert.equal(plain.markdown, '保留纯文本')
  const image = markdownFromClipboard('<img src="https://example.com/a.png" alt="图">', '')
  assert.equal(image.converted, true)
  assert.match(image.markdown, /!\[图\]/)
})

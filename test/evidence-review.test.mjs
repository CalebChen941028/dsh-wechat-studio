import test from 'node:test'
import assert from 'node:assert/strict'
import { parseArticle } from '../src/engine.mjs'
import { evidenceChecklist } from '../src/evidence-review.mjs'

test('文献去重、定位和年龄提示不受标题或代码块干扰', () => {
  const { references, findings } = evidenceChecklist(parseArticle('# 文稿\n\n成人数据能证明儿童有效吗？PMID: 12345\n\n> PMID：12345\n\n- 12% [参考](https://doi.org/10.1234/Ab(1))\n\n~~~\nPMID: 678\n~~~').blocks)
  assert.deepEqual(references[0].blocks, [0, 1])
  assert.equal(references[1].id, '10.1234/Ab(1)')
  assert.equal(references.length, 2)
  assert.deepEqual(findings.map(f => f.flags), [['claim', 'age'], ['number']])
  assert.equal(findings[1].index, 2)
})
test('只生成固定域名入口，缺少来源时不编造文献', () => {
  const { findings, references } = evidenceChecklist(parseArticle('剂量 3 mg。\n\nhttps://pubmed.ncbi.nlm.nih.gov/12345/\n\nDOI: 10.1234/abc.').blocks)
  assert.deepEqual(findings[0].ids, [])
  assert.deepEqual(findings[0].flags, ['dose'])
  assert.deepEqual(references.map(r => r.url), ['https://pubmed.ncbi.nlm.nih.gov/12345/', 'https://doi.org/10.1234/abc'])
})

test('链接后紧接的中文结论和加粗数值仍可核对，网址内的数字不计入正文', () => {
  const { findings } = evidenceChecklist(parseArticle('[来源](https://example.org/a(1))证明有效，剂量为**3**毫克。\n\nhttps://example.org/20%25，样本共**30**人。\n\nhttps://example.org/20%25').blocks)
  assert.deepEqual(findings.map(row => row.flags), [['dose', 'claim'], ['number']])
})

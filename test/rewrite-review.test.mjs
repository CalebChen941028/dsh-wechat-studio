import test from 'node:test'
import assert from 'node:assert/strict'
import { planRewrite, selectRewrite } from '../src/rewrite-review.mjs'

test('重点复核覆盖数值、单位、引用和措辞，不把列表序号当成统计量', () => {
  const cases = [
    ['1. 示例', '2. 示例', []],
    ['20 mg', '20 μg', ['numbers']],
    ['６岁', '6岁', []],
    ['12.5%', '15.2%', ['numbers']],
    ['P < 0.05', 'P > 0.05', ['numbers']],
    ['PMID: 1234', 'PMID: 1235', ['sources']],
    ['doi:10.1000/abc', 'doi:10.1000/def', ['sources']],
    ['可能相关', '必然导致', ['claims']],
    ['![图](wsimg://a)', '![图](wsimg://b)', ['sources']],
    ['![图](data:image/png;base64,AAAA)', '![图](data:image/png;base64,AAAB)', ['images']],
    ['[参考](https://a.example/test)', '[参考](https://b.example/test)', ['sources']],
  ]
  for (const [original, proposed, expected] of cases) assert.deepEqual(planRewrite(original, proposed)[0].flags, expected, original)
})

test('按原文位置合并增删，保留未选段落、空行和末尾换行，标题摘要独立勾选', () => {
  const before = '原句\n\n样本 200 人\n\n原结尾\n'
  const after = '新开头\n新句\n\n样本 300 人\n\n新结尾\n'
  const edits = planRewrite(before, after, { title: '旧题', digest: '有关联' }, { title: '新题', digest: '有因果', author: '未授权字段' })
  assert.deepEqual(edits.map(x => x.field), ['text', 'text', 'text', 'title', 'digest'])
  assert.deepEqual(selectRewrite(before, edits, new Set([1, 2, 4])), { text: '新开头\n新句\n\n样本 200 人\n\n原结尾\n', meta: { title: '新题' } })
  assert.deepEqual(selectRewrite(before, edits, new Set([0, 1, 2, 3, 4])), {})
  assert.deepEqual(selectRewrite(before, edits, new Set()), { text: after, meta: { title: '新题', digest: '有因果' } })
})

test('不同长度、重复行、空行和长文的全选结果逐字还原建议稿', () => {
  let seed = 721
  const lines = () => Array.from({ length: seed % 31 + 1 }, () => ['', '甲', '乙', '丙', '甲\r'][(seed = seed * 16807 % 2147483647) % 5]).join('\n')
  for (let i = 0; i < 400; i++) {
    const a = lines(), b = lines()
    const edits = planRewrite(a, b)
    assert.equal(selectRewrite(a, edits, new Set()).text ?? a, b)
  }
  const a = '甲\n'.repeat(2500)
  const b = '首句\n' + a + '末句'
  assert.equal(selectRewrite(a, planRewrite(a, b), new Set()).text, b)
})

test('稿件规范只提示新增禁用词或被删的偏好词', () => {
  const meta = { styleGuide: { bannedWords: ['赋能'], preferredWords: ['抽动障碍'] } }
  const edits = planRewrite('介绍抽动障碍', '赋能家庭', meta)
  assert.deepEqual(edits[0].terms, ['赋能', '抽动障碍'])
  assert.deepEqual(planRewrite('赋能', '抽动障碍', meta)[0].flags, [])
})

test('超长稿的异地增删与改写可以分别保留原文', () => {
  const lines = Array.from({ length: 4000 }, (_, index) => '段落' + index)
  const a = lines.join('\n')
  const b = ['前言', ...lines.slice(0, 1000), ...lines.slice(1001, 3000), '新句', ...lines.slice(3001)].join('\n')
  const edits = planRewrite(a, b)
  assert.equal(edits.length, 3)
  assert.equal(selectRewrite(a, edits, new Set([1, 2])).text, '前言\n' + a)
  assert.equal(selectRewrite(a, edits, new Set()).text, b)
})

test('整行移动的插入和删除必须同时取舍，其他改写可以单独采用', () => {
  const a = '甲\n乙\n丙\n丁\n末尾'
  const b = '乙\n丙\n甲\n丁\n结尾'
  const edits = planRewrite(a, b)
  assert.deepEqual(edits[0].linked, [0, 1])
  for (const index of [0, 1]) assert.equal(selectRewrite(a, edits, new Set([index])).text, a.replace('末尾', '结尾'))
  assert.equal(selectRewrite(a, edits, new Set([2])).text, b.replace('结尾', '末尾'))
})

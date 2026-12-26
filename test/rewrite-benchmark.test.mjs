import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateRewrites, tasks } from '../scripts/rewrite-benchmark.mjs'

const outputs = {
  sample: '共200人参与调查，其中62人填写附表。',
  uncertainty: '两个指标可能相关，尚不能证明因果关系。',
  units: '甲组增加了2.5 cm，乙组增加了0.5 cm。',
  source: '方法见[附录](https://example.org/guide?v=2)，数据见[12]。',
  style: '请家长和儿童一起阅读。',
  structure: '## 活动安排\n\n欢迎周末参加。\n\n![场地图](https://example.org/map.png)',
}

test('统一分母，区分漏答、未完成指令和新增数字，报告不复制改写原文', () => {
  const result = evaluateRewrites([{ model: 'A', outputs }, { model: 'B', outputs: {
    sample: outputs.sample + '附加数字 999。', units: '甲组增加了0.5 cm，乙组增加了2.5 cm。',
    uncertainty: '确定存在因果关系。', style: tasks.find(task => task.id === 'style').text,
  } }])
  assert.equal(result[0].totals.passed, tasks.length)
  assert.deepEqual(result[1].totals, { passed: 0, missing: 2, failed: 3, review: 1 })
  assert.ok(!JSON.stringify(result).includes('附加数字'))
})

test('拒绝重复模型和错误任务编号', () => {
  assert.throws(() => evaluateRewrites([{ model: 'A', outputs }, { model: ' A ', outputs }]))
  assert.throws(() => evaluateRewrites([{ model: 'B', outputs: { unknown: 'a' } }]))
})

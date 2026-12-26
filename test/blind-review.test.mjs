import test from 'node:test'
import assert from 'node:assert/strict'
import { blindReview, revealReview } from '../scripts/blind-review.mjs'
import { tasks } from '../scripts/rewrite-benchmark.mjs'

const outputs = Object.fromEntries(tasks.map(t => [t.id, t.text]))
const runs = [{ model: 'Private-A', outputs, cost: 0, currency: 'CNY' }, { model: 'Private-B', outputs }]

test('盲评隐藏身份，按随机编号揭盲，零费用与未知费用分开', () => {
  const { sheet, key } = blindReview(runs)
  assert.ok(!JSON.stringify(sheet).includes('Private-'))
  assert.throws(() => revealReview(sheet, key))
  for (const item of sheet.candidates.reverse()) Object.assign(item, { meaning: key.owners[item.token] + 3, clarity: 4, voice: 2 })
  const rows = revealReview(sheet, key)
  assert.deepEqual(rows.map(x => [x.averages.meaning, x.cost]), [[3, 0], [4, null]])
  assert.throws(() => revealReview(sheet, blindReview(runs).key))
  sheet.candidates[0] = sheet.candidates[1]
  assert.throws(() => revealReview(sheet, key))
})
test('未答完、无币种及无对照时拒绝盲评', () => {
  for (const other of [{ model: 'B', outputs: {} }, { model: 'B', outputs, cost: 10 }])
    assert.throws(() => blindReview([runs[0], other]))
  assert.throws(() => blindReview([runs[0]]))
})

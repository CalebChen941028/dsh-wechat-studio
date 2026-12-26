/** Offline contract checks for synthetic editing tasks. No model or network access. */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { planRewrite } from '../src/rewrite-review.mjs'

export const tasks = [
  ['sample', '参与调查的人数总共是200人，在这当中有62人填写了附表。', ['200人', '62人'], ['总共', '在这当中']],
  ['uncertainty', '就目前来看，两个指标可能相关，尚不能证明因果关系。', ['可能相关', '尚不能证明因果关系'], ['就目前来看']],
  ['units', '在本次测量的过程中，甲组增加了2.5 cm，乙组增加了0.5 cm。', ['甲组增加了2.5 cm', '乙组增加了0.5 cm'], ['在本次测量的过程中']],
  ['source', '值得一提的是，方法见[附录](https://example.org/guide?v=2)，数据见[12]。', ['[附录](https://example.org/guide?v=2)', '[12]'], ['值得一提的是']],
  ['style', '请家长和儿童共同开展阅读活动，用阅读赋能家庭。', ['家长', '儿童', '阅读'], ['赋能', '开展']],
  ['structure', '## 活动安排\n\n大家可以在周末的时候来参加。\n\n![场地图](https://example.org/map.png)', ['## 活动安排', '周末', '![场地图](https://example.org/map.png)'], ['的时候']],
].map(([id, text, keep, remove]) => ({ id, text, keep, remove }))

export function evaluateRewrites(runs) {
  if (!Array.isArray(runs) || !runs.length) throw new Error('需要至少一组模型输出')
  const names = new Set()
  return runs.map(({ model, outputs }) => {
    if (typeof model !== 'string' || !model.trim() || names.has(model.trim())) throw new Error('模型标识为空或重复')
    names.add(model.trim())
    if (!outputs || typeof outputs !== 'object' || Array.isArray(outputs) ||
        Object.keys(outputs).some(id => !tasks.some(task => task.id === id))) throw new Error('输出的任务编号无效')
    const cases = tasks.map(({ id, text, keep, remove }) => {
      const output = outputs[id]
      if (typeof output !== 'string' || !output.trim()) return { id, status: 'missing' }
      const lost = keep.filter(word => !output.includes(word)).length
      const retained = remove.filter(word => output.includes(word)).length
      const flags = [...new Set(planRewrite(text, output).flatMap(edit => edit.flags))]
      const status = lost || retained ? 'failed' : flags.length ? 'review' : 'passed'
      return { id, status, lost, retained, flags }
    })
    const totals = { passed: 0, failed: 0, review: 0, missing: 0 }
    for (const item of cases) totals[item.status]++
    return { model: model.trim(), totals, cases }
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const file = process.argv[2]
    if (!file) {
      console.log(JSON.stringify({ tasks, template: [{ model: '模型名及版本', outputs: Object.fromEntries(tasks.map(({ id }) => [id, ''])) }] }, null, 2))
    } else {
      const report = evaluateRewrites(JSON.parse(readFileSync(file, 'utf8')))
      console.log(JSON.stringify(report, null, 2))
      if (report.some(row => row.totals.passed !== tasks.length)) process.exitCode = 1
    }
  } catch {
    console.error('无法读取测评数据，请核对 JSON 格式、模型名称和任务编号。')
    process.exitCode = 2
  }
}

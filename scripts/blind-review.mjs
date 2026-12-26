/** Offline, single-reviewer comparison of complete benchmark runs. */
import { randomInt, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { evaluateRewrites, tasks } from './rewrite-benchmark.mjs'

const fields = ['meaning', 'clarity', 'voice']
export function blindReview(runs) {
  const checks = evaluateRewrites(runs)
  if (checks.length < 2 || checks.some(row => row.totals.missing)) throw Error('incomplete')
  const session = randomUUID()
  const owners = {}
  const candidates = []
  for (const { id, text } of tasks) {
    const order = runs.map((_, i) => i)
    for (let i = order.length - 1; i > 0; i--) {
      const j = randomInt(i + 1)
      ;[order[i], order[j]] = [order[j], order[i]]
    }
    for (const i of order) {
      const token = randomUUID()
      owners[token] = i
      candidates.push({ id, token, original: text, rewrite: runs[i].outputs[id], meaning: null, clarity: null, voice: null })
    }
  }
  const models = checks.map(({ model, totals }, i) => {
    const { cost, currency } = runs[i]
    if (cost !== undefined && (!Number.isFinite(cost) || cost < 0 || !/^[A-Z]{3}$/.test(currency ?? ''))) throw Error('cost')
    return { model, totals, cost: cost ?? null, currency: cost === undefined ? null : currency }
  })
  return { sheet: { session, candidates }, key: { session, owners, models } }
}

export function revealReview({ session, candidates }, key) {
  const tokens = new Map(Object.entries(key.owners))
  if (!session || session !== key.session || candidates.length !== tokens.size || tokens.size !== key.models.length * tasks.length) throw Error('session')
  const scores = key.models.map(() => ({ meaning: 0, clarity: 0, voice: 0, count: 0 }))
  for (const item of candidates) {
    const row = scores[tokens.get(item.token)]
    if (!tokens.delete(item.token) || !row) throw Error('token')
    for (const name of fields) {
      const value = item[name]
      if (!Number.isInteger(value) || value < 1 || value > 5) throw Error('score')
      row[name] += value
    }
    row.count++
  }
  return scores.map(({ count, ...values }, i) => {
    if (count !== tasks.length) throw Error('count')
    return { ...key.models[i], count, averages: Object.fromEntries(fields.map(k => [k, +(values[k] / count).toFixed(2)])) }
  })
}

if (fileURLToPath(import.meta.url) === process.argv[1]) {
  const [, , command, file, target] = process.argv
  const read = path => JSON.parse(readFileSync(path, 'utf8'))
  try {
    if (command === 'prepare') {
      const { sheet, key } = blindReview(read(file))
      mkdirSync(target, { mode: 0o700 })
      for (const [name, data] of Object.entries({ sheet, key })) {
        writeFileSync(join(target, name + '.json'), JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' })
      }
    } else if (command === 'reveal') console.log(JSON.stringify(revealReview(read(file), read(target)), null, 2))
    else throw Error('usage')
  } catch {
    console.error('请检查完整模型输出、金额与币种、新目录、配对密钥及每项 1–5 分的整数评分。')
    process.exitCode = 2
  }
}

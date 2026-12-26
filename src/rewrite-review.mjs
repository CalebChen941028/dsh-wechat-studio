import { diffTextLines, normalizeStyleGuide } from './engine.mjs'

// These are differences to inspect, not judgments about which claim is true.
const REVIEW_PATTERNS = {
  numbers: /(?:[<>≤≥≈=±＋+−-]\s*)?\d+(?:,\d{3})*(?:\.\d+)?(?:\s*(?:%|‰|mg\/kg|mmHg|kg|mg|μg|mcg|ml|mm|cm|岁|个月|分钟|小时|人|例|倍|次|年|天|周|克|毫克|万|亿))?/giu,
  sources: /(?:https?:\/\/|wsimg:\/\/)[^\s<>）。，；！？\]]+|\b10\.\d{4,9}\/[^\s<>）。，；！？\]]+|\bPMID\s*:?\s*\d+|\[\d+(?:[-,，]\d+)*\]/gi,
  claims: /不能排除|尚不确定|尚无|未发现|无证据|不建议|不应|不宜|禁止|不得|无需|可能|或许|相关|关联|提示|导致|引起|证明|一定|必然|显著|有效|无效|治愈|增加|减少|上升|下降|降低|提高|不|未|\b(?:no|not|never|may|might|could|associated|causes?|proves?|significant|increased?|decreased?)\b/gi,
}

function reviewSignals(lines) {
  const signals = { numbers: [], sources: [], claims: [], images: [] }
  for (const line of lines) {
    const body = line.replace(/^\s*\d+[.)、]\s+/, '')
      .replace(/data:image\/[\w.+-]+;base64,[a-z0-9+/=]+/gi, url => { signals.images.push(url); return ' ' })
      .replace(REVIEW_PATTERNS.sources, url => { signals.sources.push(url); return ' ' })
    for (const name of ['numbers', 'claims']) {
      for (const match of body.normalize('NFKC').matchAll(REVIEW_PATTERNS[name])) signals[name].push(match[0].replace(/\s/g, ''))
    }
    for (const match of body.matchAll(/!\[[^\]]*\]\(([^)]*)\)/g)) signals.images.push(match[1])
  }
  return signals
}

function reviewChange(field, line, before, after, guide) {
  const left = reviewSignals(before)
  const right = reviewSignals(after)
  const flags = Object.keys(left).filter(key => left[key].length !== right[key].length ||
    left[key].some((value, index) => value !== right[key][index]))
  const terms = []
  if (guide.bannedWords.length || guide.preferredWords.length) {
    const original = before.join('\n'), proposed = after.join('\n')
    for (const word of guide.bannedWords) {
      if (proposed.split(word).length > original.split(word).length) terms.push(word)
    }
    for (const word of guide.preferredWords) {
      if (proposed.split(word).length < original.split(word).length) terms.push(word)
    }
    if (terms.length) flags.push('terms')
  }
  return { field, line, before, after, flags, terms }
}

// Keep blank lines as real array entries. A deletion has zero replacement lines.
export function planRewrite(original, proposed, meta = {}, proposedMeta = {}) {
  const changes = []
  const guide = normalizeStyleGuide(meta.styleGuide)
  if (proposed !== undefined && proposed !== original) {
    let line = 0
    let before = [], after = []
    const flush = () => {
      if (before.length || after.length) changes.push(reviewChange('text', line - before.length, before, after, guide))
      before = []
      after = []
    }
    for (const op of diffTextLines(original, proposed)) {
      if (op.type === 'same') flush()
      else if (op.type === 'add') after.push(op.text)
      else before.push(op.text)
      if (op.type !== 'add') line++
    }
    flush()
  }
  for (const key of ['title', 'digest']) {
    if (typeof proposedMeta?.[key] === 'string' && proposedMeta[key] !== meta[key]) {
      changes.push(reviewChange(key, 0, [meta[key] ?? ''], [proposedMeta[key]], guide))
    }
  }
  // A moved line appears once as a deletion and once as an insertion.
  // Link both edits so partial acceptance cannot lose or duplicate that line.
  const removed = new Map()
  const parent = changes.map((_, index) => index)
  function root(index) {
    while (index !== parent[index]) {
      parent[index] = parent[parent[index]]
      index = parent[index]
    }
    return index
  }
  changes.forEach((edit, index) => {
    if (edit.field !== 'text') return
    for (const line of edit.before) {
      if (!line.trim()) continue
      if (!removed.has(line)) removed.set(line, [])
      removed.get(line).push(index)
    }
  })
  changes.forEach((edit, index) => {
    if (edit.field !== 'text') return
    for (const line of edit.after) {
      const from = removed.get(line)?.pop()
      if (from !== undefined) parent[root(from)] = root(index)
    }
  })
  const groups = new Map()
  changes.forEach((edit, index) => {
    const id = root(index)
    if (!groups.has(id)) groups.set(id, [])
    groups.get(id).push(index)
  })
  for (const group of groups.values()) {
    if (group.length > 1) for (const index of group) changes[index].linked = group
  }
  return changes
}

export function linkedRewriteSkips(changes, skipped) {
  const result = new Set(skipped)
  const visited = new Set()
  for (const index of skipped) {
    const group = changes[index]?.linked
    if (!group || visited.has(group)) continue
    visited.add(group)
    for (const member of group) result.add(member)
  }
  return result
}

export function selectRewrite(original, changes, skipped) {
  skipped = linkedRewriteSkips(changes, skipped)
  const lines = original.split('\n')
  const output = []
  const patch = {}
  let cursor = 0, edited = false
  changes.forEach((change, index) => {
    if (skipped.has(index)) return
    if (change.field !== 'text') {
      patch.meta ??= {}
      patch.meta[change.field] = change.after[0]
      return
    }
    edited = true
    while (cursor < change.line) output.push(lines[cursor++])
    cursor += change.before.length
    for (const line of change.after) output.push(line)
  })
  if (edited) {
    while (cursor < lines.length) output.push(lines[cursor++])
    patch.text = output.join('\n')
  }
  return patch
}

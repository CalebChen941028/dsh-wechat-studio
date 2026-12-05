export const AI_HOST_TIMEOUT_MS = 510_000
export const AI_ARTICLE_CHAR_LIMIT = 360_000

const DEFAULT_CONTEXT_TOKENS = 32_768
const MAX_STUDIO_INPUT_TOKENS = 120_000
const MAX_STUDIO_OUTPUT_TOKENS = 32_768

export function aiCapacity(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : undefined
}

export function estimateAiTokens(value) {
  let ascii = 0
  let other = 0
  for (const char of value) {
    if (/^[\x20-\x7e]$/.test(char)) ascii++
    else other += char.length
  }
  return Math.ceil(ascii / 3) + other
}

export function aiRequestBudget(runtime = {}, usefulTokens = 4096) {
  const contextWindow = aiCapacity(runtime.contextWindow ?? runtime.contextBudget) ?? DEFAULT_CONTEXT_TOKENS
  const outputLimit = aiCapacity(runtime.outputLimit) ?? (runtime.contextWindow ? MAX_STUDIO_OUTPUT_TOKENS : 8192)
  const effort = typeof runtime.reasoningEffort === 'string' ? runtime.reasoningEffort.toLowerCase() : ''
  const effortIndex = runtime.efforts?.findIndex(item => item.id === runtime.reasoningEffort) ?? -1
  const highest = effortIndex > 0 && effortIndex === runtime.efforts.length - 1 && runtime.efforts.length >= 3
  const heavy = ['max', 'maximum', 'ultra', 'xhigh'].includes(effort) || (highest && effort !== 'high')
  const deliberate = heavy || ['medium', 'high'].includes(effort) || effortIndex > 1
  const reasoningTokens = heavy ? 14_336 : deliberate ? 6144 : runtime.kind === 'zcode' || effort === 'low' ? 2048 : 0
  const maxOutputTokens = Math.max(1, Math.min(outputLimit, MAX_STUDIO_OUTPUT_TOKENS, Math.floor(contextWindow * 0.6)))
  const reserve = Math.min(reasoningTokens, Math.floor(maxOutputTokens * 0.55))
  const maxTokens = Math.min(maxOutputTokens, usefulTokens + reserve)
  const inputLimit = Math.min(MAX_STUDIO_INPUT_TOKENS, Math.floor(contextWindow * 0.92) - maxTokens)
  const timeoutMs = runtime.kind === 'zcode' ? 65_000 : heavy ? 235_000 : deliberate ? 175_000 : 120_000
  return { inputLimit, maxTokens, maxOutputTokens, usefulOutputTokens: maxOutputTokens - reserve, timeoutMs }
}

export function aiOutlineBudget(available, articleTokens) {
  return Math.min(available, 12_000, Math.max(512, Math.floor(articleTokens / 3)))
}

const blockExcerpt = block => (block.alt ?? block.text ?? block.paragraphs?.join(' ') ?? block.items?.join(' ') ?? block.header?.join(' / ') ?? '')
  .replace(/\s+/g, ' ')

/** Retain whole-document structure when the prompt cannot hold the full source. */
export function aiArticleIndex(blocks, budget, { images = [], scope, detailed = false } = {}) {
  const sizes = new Map(images.filter(entry => entry.width).map(entry => [entry.index, ` [${entry.width}×${entry.height}]`]))
  const rows = blocks.map((block, index) => ({ index: index + 1, type: block.type, excerpt: blockExcerpt(block) }))
    .filter(row => !scope || row.index >= scope.start && row.index <= scope.end)
  const chosen = new Map()
  let remaining = budget
  const put = (row, size) => {
    const line = `${row.index} ${row.type.toUpperCase()} ${row.excerpt.slice(0, size)}${sizes.get(row.index) ?? ''}`
    const cost = estimateAiTokens(line) + 1
    if (cost > remaining || chosen.has(row.index)) return
    chosen.set(row.index, line)
    remaining -= cost
  }
  const primary = rows.filter(row => row.type === 'heading' || row.type === 'image')
  const others = rows.filter(row => row.type !== 'heading' && row.type !== 'image')
  const sprinkle = (group, allowance, size) => {
    const count = Math.min(group.length, Math.max(1, Math.floor(allowance / (size + 12))))
    for (let n = 0; n < count; n++) put(group[Math.round(n * (group.length - 1) / Math.max(1, count - 1))], size)
  }
  // Preserve every heading and caption if they fit. With a small budget, keep both ends and the middle.
  const fullPrimaryCost = primary.reduce((sum, row) => sum + estimateAiTokens(row.excerpt.slice(0, 72)) + 19, 0)
  if (fullPrimaryCost <= remaining) primary.forEach(row => put(row, 72))
  else if (primary.length > 0) sprinkle(primary, remaining, 36)
  if (others.length > 0) sprinkle(others, remaining, detailed ? 120 : 28)
  return [...chosen.entries()].sort((a, b) => a[0] - b[0]).map(([, line]) => line).join('\n')
}

export function aiRequestError(code, message) {
  return Object.assign(new Error(message), { code })
}

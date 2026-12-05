import { normalizeArtworkPlacement } from './artwork.mjs'

/** Components describe how to present source blocks. They never supply article text or HTML. */
export const COMPONENT_LAYOUTS = ['stack', 'columns', 'feature', 'steps']
export const MAX_COMPONENTS = 80
export const MAX_COMPONENT_BLOCKS = 8

/** Inclusive, 1-based section ranges over body blocks. A parent contains its nested sections. */
export function layoutSections(blocks) {
  const ranges = []
  const open = []
  for (const [index, block] of blocks.entries()) {
    if (block.type !== 'heading') continue
    const level = block.level ?? 2
    if (ranges.length === 0 && index > 0) ranges.push({ start: 1, end: index, level: 1, label: '' })
    while (open.length > 0 && open.at(-1).level >= level) open.pop().end = index
    const section = { start: index + 1, end: blocks.length, level, label: block.text }
    ranges.push(section)
    open.push(section)
  }
  return ranges
}

const COMPONENT_STYLES = {
  align: ['left', 'center', 'right'],
  edge: ['none', 'all', 'top', 'left', 'ends'],
  line: ['solid', 'dashed', 'dotted'],
  marker: ['none', 'rule', 'dots', 'diamond', 'arch'],
  heading: ['plain', 'bar', 'rule', 'tag', 'numbered', 'line', 'dot', 'ghost', 'brush', 'band', 'folio'],
  quote: ['bar', 'pull', 'card', 'center', 'tint', 'stamp', 'poster', 'margin'],
  list: ['dot', 'num', 'square', 'arrow', 'dash'],
  image: ['plain', 'rounded', 'shadow', 'frame', 'polaroid', 'full', 'plate'],
}

export const COMPONENT_RECIPES = [
  { id: 'note', label: '侧栏提示', layout: 'stack', count: 1, style: { edge: 'left', stroke: 3, padding: 15, radius: 6, fill: 'soft' } },
  { id: 'band', label: '反白色带', layout: 'stack', count: 1, style: { fill: 'accent', align: 'center', padding: 20, heading: 'dot', marker: 'rule' } },
  { id: 'extract', label: '居中摘句', layout: 'stack', count: 1, style: { edge: 'ends', padding: 12, align: 'center', marker: 'diamond', bodySize: 18, quote: 'center' } },
  { id: 'chapter', label: '章节卡片', layout: 'stack', count: 2, style: { edge: 'all', padding: 16, gap: 10, radius: 12, fill: 'card', heading: 'dot' } },
  { id: 'timeline', label: '时间线', layout: 'steps', count: 3, style: { gap: 12, fill: 'card', padding: 13, radius: 8 } },
  { id: 'comparison', label: '双栏对照', layout: 'columns', count: 2, style: { edge: 'ends', padding: 10, gap: 13, heading: 'dot' } },
  { id: 'plate', label: '插画图版', layout: 'stack', count: 1, media: true, style: { edge: 'top', padding: 10, fill: 'card', image: 'plain', marker: 'dots' } },
  { id: 'diptych', label: '并排双图', layout: 'columns', count: 2, media: true, style: { image: 'rounded', gap: 9 } },
  { id: 'mosaic', label: '四宫格', layout: 'columns', count: 4, media: true, style: { image: 'plain', gap: 10 } },
  { id: 'gallery', label: '主图与小图', layout: 'feature', count: 3, media: true, style: { image: 'rounded', gap: 12, padding: 10, fill: 'card', radius: 9 } },
  { id: 'spread', label: '图文双栏', layout: 'columns', count: 2, mixed: true, split: 56, style: { image: 'plain', gap: 10, padding: 10, fill: 'card', radius: 8 } },
]

const componentRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value) ? value : {}

export function normalizeComponentStyle(raw) {
  const input = componentRecord(raw)
  const style = {}
  for (const [key, options] of Object.entries(COMPONENT_STYLES)) {
    if (options.includes(input[key])) style[key] = input[key]
  }
  if (['paper', 'card', 'soft', 'accent'].includes(input.fill)) style.fill = input.fill
  for (const key of ['background', 'ink', 'accent', 'border']) {
    if (typeof input[key] === 'string' && /^#[0-9a-f]{6}$/i.test(input[key])) style[key] = input[key]
  }
  for (const [key, min, max] of [['padding', 0, 28], ['gap', 0, 30], ['radius', 0, 30], ['stroke', 1, 6], ['bodySize', 13, 22], ['imageWidth', 40, 100]]) {
    if (typeof input[key] === 'number' && Number.isFinite(input[key])) style[key] = Math.round(Math.min(max, Math.max(min, input[key])))
  }
  return style
}

export function normalizeComponents(raw) {
  if (!Array.isArray(raw)) return []
  const components = []
  for (const entry of raw.slice(0, MAX_COMPONENTS)) {
    if (!COMPONENT_LAYOUTS.includes(entry?.layout)) continue
    const component = { layout: entry.layout, style: normalizeComponentStyle(entry.style) }
    const placement = normalizeArtworkPlacement({
      artwork: entry.artwork, position: entry.artworkPlacement, align: entry.artworkAlign,
      width: entry.artworkWidth ?? 100, strength: entry.artworkStrength, edge: entry.artworkEdge,
    })
    if (placement !== null) {
      component.artwork = placement.artwork
      component.artworkPlacement = placement.position
      component.artworkAlign = placement.align
      component.artworkWidth = placement.width
      if (placement.position === 'background') {
        component.artworkStrength = placement.strength
        component.artworkEdge = placement.edge
      }
    }
    if (entry.columns === 3) component.columns = 3
    if (Number.isInteger(entry.split) && entry.split >= 34 && entry.split <= 66) component.split = entry.split
    if (COMPONENT_RECIPES.some(recipe => recipe.id === entry.recipe)) component.recipe = entry.recipe
    if (Array.isArray(entry.targets)) {
      if (entry.targets.length < 1 || entry.targets.length > MAX_COMPONENT_BLOCKS || !entry.targets.every(target => (
        typeof target?.key === 'string' && /^[a-z]+:[a-z0-9]{1,7}$/.test(target.key)
        && Number.isInteger(target.total) && Number.isInteger(target.occurrence) && target.occurrence >= 1 && target.occurrence <= target.total
      ))) continue
      component.targets = entry.targets.map(({ key, occurrence, total }) => ({ key, occurrence, total }))
    } else {
      const end = entry.end ?? entry.start
      if (!Number.isInteger(entry.start) || !Number.isInteger(end) || entry.start < 1 || end < entry.start || end - entry.start >= MAX_COMPONENT_BLOCKS) continue
      component.start = entry.start
      component.end = end
    }
    components.push(component)
  }
  return components
}

function componentFingerprint(block) {
  const source = block.type === 'image' ? block.src : null
  // Sample large inline image payloads. Captions can change without moving an illustration.
  const content = block.type === 'table' ? JSON.stringify([block.header, block.rows, block.align])
    : source === null ? JSON.stringify([block.level, block.ordered, block.text, block.paragraphs, block.items])
      : `${source.length}:${source.slice(0, 160)}:${source.slice(Math.floor(source.length / 2), Math.floor(source.length / 2) + 160)}:${source.slice(-160)}`
  let hash = 2166136261
  for (let offset = 0; offset < content.length; offset += 1) hash = Math.imul(hash ^ content.charCodeAt(offset), 16777619)
  return `${block.type}:${(hash >>> 0).toString(36)}`
}

function indexComponents(blocks) {
  const keys = []
  const positions = new Map()
  blocks.forEach((block, index) => {
    const key = componentFingerprint(block)
    const matches = positions.get(key) ?? []
    matches.push(index)
    positions.set(key, matches)
    keys.push({ key, occurrence: matches.length })
  })
  return { positions, keys }
}

/** Carry the bindings through text edits, keeping identical moved blocks anchored. */
export function reconcileEditedComponents(design, before, after) {
  const saved = design?.custom?.blueprint?.components
  if (!Array.isArray(saved) || saved.length === 0) return { design, needsReview: 0 }
  const placements = resolveComponents(before, saved)
  if (placements.length === 0) return { design, needsReview: 0 }
  const old = indexComponents(before)
  const current = indexComponents(after)
  const mapped = old.keys.map(({ key, occurrence }) => {
    const matches = current.positions.get(key)
    return matches?.length === old.positions.get(key).length ? matches[occurrence - 1] : -1
  })
  const used = new Set(mapped.filter(index => index >= 0))
  // A single edited block between the same neighbours still belongs to its
  // component. Splits, merges and unmatched sequences leave the range for review.
  for (let index = 0; index < before.length; index += 1) {
    if (mapped[index] !== -1) continue
    const left = index === 0 ? -1 : mapped[index - 1]
    const right = index === before.length - 1 ? after.length : mapped[index + 1]
    if ((index > 0 && left < 0) || right !== left + 2 || used.has(left + 1)) continue
    if (before[index].type !== after[left + 1]?.type) continue
    mapped[index] = left + 1
    used.add(left + 1)
  }

  const ranges = []
  for (const { component, indexes } of placements) {
    const adjusted = indexes.map(index => mapped[index]).sort((a, b) => a - b)
    if (adjusted[0] < 0 || adjusted.some((value, offset) => value !== adjusted[0] + offset)) continue
    const { targets, ...recipe } = component
    ranges.push({ ...recipe, start: adjusted[0] + 1, end: adjusted.at(-1) + 1 })
  }
  const rebound = resolveComponents(after, ranges).map(entry => entry.component)
  const needsReview = placements.length - rebound.length
  if (needsReview === 0 && JSON.stringify(rebound) === JSON.stringify(saved)) return { design, needsReview }
  return {
    design: { ...design, custom: { ...design.custom, blueprint: { ...design.custom.blueprint, components: rebound } } },
    needsReview,
  }
}

/** Resolve source blocks in order. Invalidated or overlapping components leave the original blocks visible. */
export function resolveComponents(sourceBlocks, components, canUseIndex) {
  const normalized = normalizeComponents(components)
  if (normalized.length === 0) return []
  const { positions, keys } = indexComponents(sourceBlocks)
  const occupied = new Set()
  const resolved = []
  for (const component of normalized) {
    const { start, end, targets, ...design } = component
    let indexes
    if (targets === undefined) {
      if (end > sourceBlocks.length) continue
      indexes = Array.from({ length: end - start + 1 }, (_, offset) => start + offset - 1)
    } else {
      indexes = targets.map(({ key, total, occurrence }) => {
        const matches = positions.get(key)
        return matches?.length === total ? matches[occurrence - 1] : -1
      })
      if (indexes.some((value, offset) => value < 0 || value !== indexes[0] + offset)) continue
    }
    if (indexes.some(index => occupied.has(index) || (canUseIndex && !canUseIndex(index)))) continue
    for (const index of indexes) occupied.add(index)
    resolved.push({
      indexes,
      component: {
        ...design,
        targets: indexes.map(index => ({ ...keys[index], total: positions.get(keys[index].key).length })),
      },
    })
  }
  return resolved.sort((a, b) => a.indexes[0] - b.indexes[0])
}

/** Rebind designs across an image re-encoding or a format conversion that preserves block order. */
export function rebindComponentImages(design, before, after) {
  const original = design?.custom?.blueprint?.components
  if (!Array.isArray(original) || original.length === 0 || before.length !== after.length) return design
  if (before.some((block, index) => block.type !== after[index].type)) return design
  const moved = resolveComponents(before, original).map(({ component, indexes }) => {
    const { targets, ...rest } = component
    return { ...rest, start: indexes[0] + 1, end: indexes.at(-1) + 1 }
  })
  return {
    ...design,
    custom: { ...design.custom, blueprint: { ...design.custom.blueprint, components: resolveComponents(after, moved).map(entry => entry.component) } },
  }
}

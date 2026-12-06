import { composeDesign, parseArticle, sectionHeadingSize } from './engine.mjs'
import { buildArticle, estimateWechatDraft } from './render.mjs'
import { requestsOpeningArtwork } from './artwork.mjs'
import { resolveComponents } from './composition.mjs'

const REVIEW_VIEWPORT = 320

export function compareLayoutDesigns(left, right, blocks) {
  const before = composeDesign(left)
  const after = composeDesign(right)
  const changed = (group, keys) => keys.filter(key => before[group][key] !== after[group][key])
    .map(key => ({ key, before: before[group][key], after: after[group][key] }))
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const oldArtwork = before.blueprint?.artwork ?? {}
  const newArtwork = after.blueprint?.artwork ?? {}
  const artKeys = [...new Set([...Object.keys(oldArtwork), ...Object.keys(newArtwork)])]
  const componentMap = design => new Map(resolveComponents(blocks, design.blueprint?.components)
    .map(({ indexes, component }) => [indexes.length === 1 ? String(indexes[0] + 1) : `${indexes[0] + 1}–${indexes.at(-1) + 1}`, component]))
  const oldComponents = componentMap(before)
  const newComponents = componentMap(after)
  const components = [...new Set([...oldComponents.keys(), ...newComponents.keys()])]
    .filter(key => !equal(oldComponents.get(key), newComponents.get(key)))
  const headingSizes = [['sectionSize', 2], ['subheadingSize', 3]].map(([key, level]) => ({ key,
    before: sectionHeadingSize(before.type, before.decor.sectionStyle, level),
    after: sectionHeadingSize(after.type, after.decor.sectionStyle, level),
  })).filter(change => change.before !== change.after)
  return {
    palette: changed('colors', ['bg', 'card', 'text', 'secondary', 'accent', 'accentSoft', 'border']),
    typography: [...changed('type', ['titleFont', 'bodyFont', 'titleSize', 'titleWeight', 'bodySize', 'lineHeight', 'letterSpacing', 'titleTracking', 'paraGap']), ...headingSizes],
    spacing: changed('layout', ['paddingX', 'sectionGap', 'titleGap']),
    decoration: !equal(before.decor, after.decor) || !equal(before.surface, after.surface),
    cover: !equal(before.blueprint?.cover, after.blueprint?.cover)
      && (before.blueprint?.cover?.enabled || after.blueprint?.cover?.enabled || false),
    artwork: artKeys.filter(key => !equal(oldArtwork[key], newArtwork[key])),
    contents: Boolean(before.blueprint?.contents) !== Boolean(after.blueprint?.contents),
    components,
  }
}
const layoutFindings = {
  'narrow-text': ['正文栏太窄，文字会频繁折行', '改用单栏，或缩小侧边插画、增加文字栏宽度。'],
  'dense-table': ['表格在窄屏上会频繁折行', '合并次要列，或改用保留全部文字的逐项对照。'],
  'invalid-image': ['图片缺少有效地址', '等待本地素材载入，或在编辑区重新插入图片。'],
  'missing-opening-art': ['方案缺少要求的开场插画', '补绘开场插画，可放在封面内或主标题旁。'],
  'repeated-cards': ['多处正文使用同款强调卡片', '保留承载重点的一张卡片，其余恢复为通栏正文。'],
  'html-limit': ['正文 HTML 已超过草稿接口限制', '简化嵌套组件或装饰样式，保留正文。'],
  'html-near-limit': ['正文 HTML 接近草稿接口上限', '缩减重复装饰后再检查可用空间。'],
}

function layoutPaddingX(style) {
  const values = String(style.padding ?? 0).trim().split(/\s+/)
  const left = style.paddingLeft ?? values[3] ?? values[1] ?? values[0]
  const right = style.paddingRight ?? values[1] ?? values[0]
  const px = value => /^\d+(?:\.\d+)?(?:px)?$/.test(String(value)) ? parseFloat(value) : 0
  return px(left) + px(right)
}

function layoutTextUnits(node) {
  if (node == null) return 0
  if (typeof node === 'string') {
    let units = 0
    for (const char of node) {
      if (!/\s/.test(char)) units += char.codePointAt(0) < 128 ? 0.55 : 1
    }
    return units
  }
  return (node.children ?? []).reduce((sum, child) => sum + layoutTextUnits(child), 0)
}

/** Inspect the same inline-style tree used for preview and draft export. Block numbers are 1-based, excluding the title. */
export function reviewArticleLayout(article, blocks, { design, openingArtwork = false, viewport = REVIEW_VIEWPORT } = {}) {
  const body = blocks.filter(block => block.type !== 'title')
  const found = new Map()
  const add = (code, sourceIndex, level = 'warning') => {
    const block = Number.isInteger(sourceIndex) ? sourceIndex + 1 : null
    const [message, suggestion] = layoutFindings[code]
    found.set(`${code}:${block}`, { code, block, level, message, suggestion, designFix: code !== 'invalid-image' && code !== 'dense-table' })
  }

  const visit = (node, parentWidth, parentSize, sourceIndex, inColumn) => {
    if (node == null || typeof node === 'string') return
    const { style = {}, tag, children = [] } = node
    const blockIndex = node.sourceIndex ?? sourceIndex
    const isColumn = style.display === 'inline-block' && /^\d+(?:\.\d+)?%$/.test(style.width)
    const outerWidth = isColumn ? parentWidth * parseFloat(style.width) / 100 : parentWidth
    const width = Math.max(0, outerWidth - layoutPaddingX(style))
    const fontSize = parseFloat(style.fontSize) || parentSize
    if (tag === 'img' && !node.attrs?.src) add('invalid-image', blockIndex, 'error')

    const lineCapacity = Math.max(1, width / fontSize)
    if (node.sourceIndex !== undefined && (inColumn || isColumn) && lineCapacity < 9
      && ['paragraph', 'quote', 'list'].includes(body[blockIndex]?.type)
      && layoutTextUnits(node) >= Math.min(42, lineCapacity * 5)) {
      add('narrow-text', blockIndex)
    }
    if (tag === 'table' && body[blockIndex]?.columns >= 4) {
      const columns = body[blockIndex].columns
      const dense = children.some(group => group.children.some(row => row.children.some(cell => {
        const cellCapacity = Math.max(1, (width / columns - layoutPaddingX(cell.style)) / fontSize)
        return layoutTextUnits(cell) > cellCapacity * 3
      })))
      if (dense) add('dense-table', blockIndex)
    }
    for (const child of children) visit(child, width, fontSize, blockIndex, inColumn || isColumn)
  }
  for (const root of article.nodes) visit(root, viewport, 16, null, false)

  if (openingArtwork) {
    const blueprint = design?.blueprint
    const coverArtwork = blueprint?.cover?.enabled === true && blueprint.cover.artwork
    if (!coverArtwork && !(article.title && blueprint?.artwork?.title)) add('missing-opening-art', null)
  }

  const cardStyles = new Map()
  for (const { indexes, component } of resolveComponents(body, design?.blueprint?.components)) {
    const style = component.style
    if (component.layout !== 'stack' || component.artwork || !indexes.some(index => body[index].type === 'paragraph')) continue
    if (style.edge !== 'all' && !style.background && !['card', 'soft', 'accent'].includes(style.fill)) continue
    const key = JSON.stringify([style.background ?? style.fill, style.edge, style.radius, style.marker, style.padding])
    const repeats = (cardStyles.get(key) ?? 0) + 1
    cardStyles.set(key, repeats)
    if (repeats === 3) add('repeated-cards', indexes[0])
  }

  const html = estimateWechatDraft(article.nodes)
  if (html.minimum.tooLarge) add('html-limit', null, 'error')
  else if (html.estimate.characters >= 18000 || html.estimate.bytes >= 1024 * 1024) add('html-near-limit', null)

  return { viewport, html, issues: [...found.values()].sort((a, b) => Number(b.level === 'error') - Number(a.level === 'error')) }
}

export function reviewLayoutInput({ markdown, title, custom, direction }) {
  const { blocks } = parseArticle(markdown)
  const design = composeDesign({ custom })
  return reviewArticleLayout(buildArticle({ blocks, design, meta: { title } }), blocks, { design, openingArtwork: requestsOpeningArtwork(direction) })
}

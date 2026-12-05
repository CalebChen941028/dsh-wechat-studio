/**
 * Article renderer.
 *
 * Builds one plain node tree and exposes two projections of it: React elements
 * for the live preview, and an HTML string for the clipboard. Both must stay
 * identical, so the tree never carries class names, stylesheets, or anything
 * the WeChat editor would drop.
 */

import { contrastRatio, ensureReadable, mixHex, parseInline, plainText, readableOn } from './engine.mjs'
import { resolveComponents } from './composition.mjs'
import { renderArtworkPng } from './artwork.mjs'

const FONT_STACK = {
  sans: "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', 'Helvetica Neue', sans-serif",
  serif: "'Songti SC', 'STSong', 'Noto Serif SC', 'Source Han Serif SC', SimSun, Georgia, serif",
  round: "'PingFang SC', 'Hiragino Sans GB', 'Yuanti SC', 'Microsoft YaHei', sans-serif",
}

const MONO_STACK = "'SF Mono', 'JetBrains Mono', Menlo, Consolas, 'Courier New', monospace"

const UNITLESS = new Set(['lineHeight', 'fontWeight', 'opacity', 'zIndex', 'order', 'flexGrow', 'flexShrink'])

const node = (tag, style, children = [], attrs = {}) => ({
  tag,
  style: style ?? {},
  children: typeof children === 'string' ? [children] : (children ?? []),
  attrs,
})
const text = value => String(value ?? '')
const span = (style, children, attrs) => node('span', style, children, attrs)
const section = (style, children, attrs) => node('section', style, children, attrs)
const image = (attrs, style) => node('img', style, [], { ...attrs, src: safeImageSource(attrs.src), referrerPolicy: 'no-referrer' })

export function localImageSource(source) {
  return typeof source === 'string' && /^data:image\/(?:png|jpe?g|gif|webp|avif|bmp);base64,[a-z0-9+/=]+$/i.test(source) ? source : ''
}

export function safeImageSource(source) {
  if (typeof source !== 'string') return ''
  if (localImageSource(source)) return source
  try {
    const url = new URL(source)
    if (['https:', 'http:'].includes(url.protocol) && url.username === '' && url.password === '') return source
  } catch { /* unusable URL */ }
  return ''
}

/** rgba() string from a hex colour and alpha. */
function rgba(hex, alpha) {
  const value = typeof hex === 'string' ? hex.replace('#', '') : ''
  if (!/^[0-9a-fA-F]{6}$/.test(value)) return `rgba(0,0,0,${alpha})`
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r},${g},${b},${alpha})`
}

/** Page background: solid tone plus one restrained pattern layer. */
function surfaceBackground(surface) {
  const ink = surface.ink ?? '17,17,17'
  const style = { backgroundColor: surface.bg }
  switch (surface.pattern) {
    case 'paper':
      style.backgroundImage = `repeating-linear-gradient(45deg, rgba(${ink},0.02) 0px, rgba(${ink},0.02) 1px, transparent 1px, transparent 4px)`
      break
    case 'grid':
      style.backgroundImage = `repeating-linear-gradient(0deg, rgba(${ink},0.028) 0px, rgba(${ink},0.028) 1px, transparent 1px, transparent 24px), repeating-linear-gradient(90deg, rgba(${ink},0.028) 0px, rgba(${ink},0.028) 1px, transparent 1px, transparent 24px)`
      break
    case 'dots':
      style.backgroundImage = `radial-gradient(rgba(${ink},0.06) 1px, transparent 1.2px)`
      style.backgroundSize = '14px 14px'
      break
    case 'lines':
      style.backgroundImage = `repeating-linear-gradient(90deg, rgba(${ink},0.028) 0px, rgba(${ink},0.028) 1px, transparent 1px, transparent 30px)`
      break
    case 'wash':
      style.backgroundImage = `linear-gradient(180deg, ${rgba(surface.wash, 0.12)} 0%, ${rgba(surface.wash, 0)} 240px)`
      break
    case 'watercolor':
      style.backgroundImage = [
        `radial-gradient(120% 55% at 8% -8%, ${rgba(surface.wash, 0.24)} 0%, ${rgba(surface.wash, 0)} 62%)`,
        `radial-gradient(80% 42% at 88% -6%, ${rgba(surface.wash, 0.16)} 0%, ${rgba(surface.wash, 0)} 58%)`,
        'radial-gradient(55% 26% at 54% 0%, rgba(245,206,122,0.18) 0%, rgba(245,206,122,0) 70%)',
      ].join(', ')
      style.backgroundRepeat = 'no-repeat'
      style.backgroundSize = '100% 320px'
      break
    case 'halftone':
      style.backgroundImage = `radial-gradient(rgba(${ink},0.14) 1.4px, transparent 1.6px)`
      style.backgroundSize = '10px 10px'
      break
    default:
      break
  }
  return style
}

/** Small vector mark above the title; kept optional and quiet. */
function ornamentNode(surface, colors) {
  const accent = colors.accent
  const shape = (tag, attrs, style) => node(tag, style ?? {}, [], attrs)
  let children = []
  let viewBox = '0 0 54 22'
  switch (surface.ornament) {
    case 'corner':
      children = [
        shape('rect', { x: '30', y: '0', width: '24', height: '1.5' }, { fill: accent, opacity: 0.75 }),
        shape('rect', { x: '52.5', y: '0', width: '1.5', height: '16' }, { fill: accent, opacity: 0.75 }),
        shape('rect', { x: '26', y: '5', width: '3', height: '3' }, { fill: accent, opacity: 0.35 }),
      ]
      break
    case 'column':
      children = [
        shape('rect', { x: '2', y: '0', width: '1.2', height: '18' }, { fill: accent, opacity: 0.7 }),
        shape('rect', { x: '7', y: '8', width: '4', height: '4' }, { fill: accent, opacity: 0.55 }),
      ]
      viewBox = '0 0 20 22'
      break
    case 'seal':
      children = [
        shape('circle', { cx: '11', cy: '10', r: '9' }, { fill: accent, opacity: 0.12 }),
        shape('circle', { cx: '11', cy: '10', r: '3.4' }, { fill: accent, opacity: 0.85 }),
        shape('circle', { cx: '11', cy: '1.6', r: '1.1' }, { fill: accent, opacity: 0.45 }),
      ]
      viewBox = '0 0 22 20'
      break
    case 'leaf':
      children = [
        shape('path', { d: 'M2 20C8 14 13 8 21 2c-1 8-7 14-15 18z' }, { fill: accent, opacity: 0.55 }),
        shape('rect', { x: '3', y: '19', width: '17', height: '0.8' }, { fill: accent, opacity: 0.25 }),
      ]
      viewBox = '0 0 24 22'
      break
    case 'sprig':
      children = [
        shape('path', { d: 'M2 20C8 17 14 12 19 3c0 7-5 13-14 17z' }, { fill: accent, opacity: 0.24 }),
        shape('path', { d: 'M9 17C13 14 16 10 18 5c-1 5-4 9-9 12z' }, { fill: accent, opacity: 0.45 }),
        shape('circle', { cx: '22', cy: '4', r: '1.2' }, { fill: accent, opacity: 0.45 }),
        shape('circle', { cx: '26', cy: '9', r: '0.9' }, { fill: accent, opacity: 0.3 }),
      ]
      viewBox = '0 0 28 22'
      break
    case 'star':
      children = [
        shape('path', { d: 'M14 1l2.7 8.3L25 12l-8.3 2.7L14 23l-2.7-8.3L3 12l8.3-2.7z' }, { fill: accent, opacity: 0.7 }),
        shape('circle', { cx: '14', cy: '12', r: '1.4' }, { fill: accent, opacity: 0.35 }),
      ]
      viewBox = '0 0 28 24'
      break
    default:
      return null
  }
  const svg = node('svg', { display: 'block', ...(surface.ornament === 'sprig' ? { marginRight: 'auto' } : { marginLeft: 'auto' }) }, children, {
    width: '54', height: '22', viewBox, fill: 'none', 'aria-hidden': 'true',
  })
  return section({ margin: '0 0 6px', lineHeight: 0 }, [svg])
}

/** Magazine-style opening block, using only inline styles WeChat keeps. */
function renderCoverBlock(title, cover, ctx, meta, imageBlock) {
  const { colors, type, layout, titleFont } = ctx
  const illustration = cover.artwork ? renderArtworkPng(cover.artwork) : null
  if (illustration !== null) return renderIllustratedCover(title, cover, ctx, meta, illustration)
  const ink = colors.accentInk
  const padding = `${layout.paddingX}px`
  const imageNode = imageBlock === null
    ? null
    : image({ src: imageBlock.src, alt: imageBlock.alt ?? '' }, { width: '100%', display: 'block', margin: '0' })
  const imageCaption = imageBlock !== null && String(imageBlock.alt ?? '').trim() !== ''
    ? section({ fontFamily: titleFont, fontStyle: 'italic', fontSize: '11px', lineHeight: 1.6, color: colors.secondary, marginTop: '8px' }, text(imageBlock.alt))
    : null
  const label = color => !cover.masthead && !cover.issue ? null : section({ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: '12px', fontSize: '10px', lineHeight: 1.4, letterSpacing: '0.16em', marginBottom: '12px', color }, [
    cover.masthead === '' ? null : span({}, text(cover.masthead)),
    cover.issue === '' ? null : span({}, text(cover.issue)),
  ])
  const kicker = cover.kicker === '' ? null : section({ fontSize: '11px', lineHeight: 1.6, letterSpacing: '0.14em', color: cover.style === 'poster' ? ink : colors.accent, textTransform: 'uppercase', margin: '18px 0 8px' }, text(cover.kicker))
  const lineList = cover.lines.length === 0 ? null : section({ marginTop: '18px', borderTop: `1px solid ${colors.border}`, paddingTop: '12px' }, cover.lines.map((line, index) => section({ display: 'flex', alignItems: 'baseline', gap: '10px', marginBottom: '7px' }, [
    span({ color: colors.accent, fontSize: '10px', letterSpacing: '0.08em' }, text(String(index + 1).padStart(2, '0'))),
    span({ color: colors.secondary, fontSize: '12px', lineHeight: 1.6 }, text(line)),
  ])))
  const titleLength = Array.from(title).length
  const coverGap = layout.titleGap
  const titleBlock = (size, color = colors.text) => section({ fontFamily: titleFont,
    fontSize: `${Math.min(size, titleLength > 20 ? 36 : 52)}px`, fontWeight: type.titleWeight, lineHeight: 1.17,
    letterSpacing: type.titleTracking, textWrap: 'balance', margin: '0 0 14px', color }, text(title))

  if (cover.style === 'poster') {
    return section({ margin: `0 -${padding} ${coverGap}px`, background: colors.accent, padding: `24px ${padding} 28px`, textAlign: cover.align }, [
      label(ink),
      kicker,
      titleBlock(type.titleSize + 12, ink),
      cover.lines.length === 0 ? null : section({ textAlign: 'left', color: ink }, cover.lines.map((line, index) => section({ display: 'flex', gap: '10px', marginBottom: '7px', fontSize: '12px', lineHeight: 1.6 }, [
        span({ opacity: 0.6 }, text(String(index + 1).padStart(2, '0'))),
        span({}, text(line)),
      ]))),
      imageNode === null ? null : section({ margin: `20px -${padding} -28px` }, [imageNode, imageCaption]),
    ])
  }

  if (cover.style === 'split' && titleLength <= 16 && imageNode !== null) {
    return section({ margin: `0 -${padding} ${coverGap}px`, background: colors.card, padding: '18px' }, [
      section({ display: 'flex', alignItems: 'stretch', gap: '14px' }, [
        section({ flex: '1', minWidth: 0 }, [
          label(colors.secondary),
          kicker,
          titleBlock(Math.min(40, type.titleSize + 4)),
          lineList,
        ]),
        section({ width: '44%', flexShrink: 0 }, [imageNode, imageCaption]),
      ]),
    ])
  }

  if (cover.style === 'minimal') {
    return section({ margin: `0 -${padding} ${coverGap}px`, background: colors.bg, padding: `18px ${padding} 0`, textAlign: cover.align === 'center' ? 'center' : 'left' }, [
      label(colors.secondary),
      kicker,
      titleBlock(Math.min(44, type.titleSize + 6)),
      section({ width: '52px', height: '2px', background: colors.accent, margin: cover.align === 'center' ? '4px auto 16px' : '4px 0 16px' }),
      lineList,
      imageNode === null ? null : section({ marginTop: '20px' }, [imageNode, imageCaption]),
    ])
  }

  return section({ margin: `0 -${padding} ${coverGap}px`, background: colors.card, padding: `22px ${padding} 24px`, borderTop: `2px solid ${colors.accent}` }, [
    label(colors.secondary),
    kicker,
    titleBlock(Math.min(52, type.titleSize + 10)),
    lineList,
    imageNode === null ? null : section({ margin: '20px 0 0' }, [imageNode, imageCaption]),
  ])
}

function artworkImage(illustration, extraStyle = {}) {
  return image({ src: illustration.dataUrl, alt: illustration.alt }, {
    width: '100%', maxWidth: '100%', height: 'auto', display: 'block', border: 0, ...extraStyle,
  })
}

function artworkFigure(placement, { decorative = false, gap = 0, side = 'bottom', radius, fillWidth = false } = {}) {
  const { width, align } = placement
  const illustration = renderArtworkPng(placement.artwork, { width: Math.round(640 * width / 100) })
  if (illustration === null) return null
  const left = align === 'left' ? 0 : 'auto'
  const right = align === 'right' ? 0 : 'auto'
  return artworkImage({ ...illustration, alt: decorative ? '' : illustration.alt }, {
    width: fillWidth ? '100%' : `${width}%`, marginLeft: left, marginRight: right, borderRadius: radius,
    ...(side === 'top' ? { marginTop: gap } : { marginBottom: gap }),
  })
}

function artworkBeside(placement, content, { decorative = false, gap = 10, radius } = {}) {
  const share = Math.max(14, Math.min(44, placement.width))
  const picture = artworkFigure({ ...placement, width: share }, { decorative, fillWidth: true, radius })
  const left = placement.position === 'left'
  return renderComponentRow(left ? [picture, content] : [content, picture], gap, left ? share : 100 - share, 'middle')
}

/** Make the darkest and lightest possible pixels safe before baking the underlay. */
function readableArtworkStrength(requested, base, colors) {
  const inks = [...new Set([colors.text, colors.secondary, colors.accent])]
    .filter(ink => contrastRatio(ink, base) >= 4.5)
  const readable = value => ['#000000', '#FFFFFF'].every(extreme => {
    const background = mixHex(base, extreme, value)
    return inks.every(ink => contrastRatio(ink, background) >= 4.5)
  })
  if (readable(requested)) return requested
  let low = 0
  let high = requested
  for (let index = 0; index < 8; index += 1) {
    const midpoint = (low + high) / 2
    if (readable(midpoint)) low = midpoint
    else high = midpoint
  }
  return low
}

function addArtworkBackground(owner, placement, colors) {
  const color = owner.style.backgroundColor || colors.bg
  const strength = readableArtworkStrength(placement.strength, color, colors)
  const fade = placement.repeat ? undefined : placement.edge === 'top' ? 'bottom' : placement.edge === 'bottom' ? 'top' : 'both'
  const art = renderArtworkPng(placement.artwork, { width: Math.round(640 * placement.width / 100), underlay: { color, strength, fade } })
  if (art === null) return owner
  return {
    ...owner, style: { ...owner.style, backgroundColor: color },
    artworkBackground: {
      src: art.dataUrl, size: `${placement.width}% auto`, position: `${placement.align} ${placement.edge}`,
      repeat: placement.repeat ? 'repeat-y' : 'no-repeat', alt: art.alt,
    },
  }
}

/** An illustration may flank a text node or sit behind it without changing the text. */
function illustrateBlock(child, placement, ctx) {
  if (!placement) return child
  const { margin, marginTop, marginBottom, ...inside } = child.style
  const outer = { margin, marginTop, marginBottom }
  const content = { ...child, style: inside }
  if (placement.position === 'background' && !ctx.design.decor.artworkAsImages) {
    return addArtworkBackground(section({ ...outer, padding: '12px 14px' }, [content]), placement, ctx.colors)
  }
  if (placement.position === 'left' || placement.position === 'right') {
    return section(outer, artworkBeside(placement, content, { decorative: true }))
  }
  const after = placement.position === 'after' || (placement.position === 'background' && placement.edge === 'bottom')
  const art = artworkFigure(placement, { decorative: true, gap: 8, side: after ? 'top' : 'bottom' })
  return section(outer, after ? [content, art] : [art, content])
}

/** Poster typography stays selectable. Only the illustration is rasterized. */
function renderIllustratedCover(title, cover, ctx, meta, illustration) {
  const { colors, type, layout, titleFont } = ctx
  const spread = cover.style === 'split' && Array.from(title).length <= 16
  const minimal = cover.style === 'minimal'
  const colorField = cover.style === 'poster' ? colors.accent : minimal ? colors.bg : colors.card
  const ink = ensureReadable(colors.text, colorField)
  const captionInk = ensureReadable(colors.secondary, colorField)
  const titleLength = Array.from(title).length
  const titleSize = spread ? Math.min(32, Math.max(24, type.titleSize))
    : Math.min(titleLength > 28 || minimal ? 38 : 52, Math.max(28, type.titleSize + 9))
  const headline = section({ padding: spread ? '16px 12px 16px 16px' : `23px ${layout.paddingX + 5}px 21px`, textAlign: cover.align }, [
    cover.masthead ? section({ marginBottom: '16px', fontSize: '11px', letterSpacing: '0.16em', color: captionInk }, text(cover.masthead)) : null,
    section({ fontFamily: titleFont, fontSize: `${titleSize}px`, fontWeight: type.titleWeight, lineHeight: 1.16,
      letterSpacing: '-0.025em', color: ink, wordBreak: 'break-word', textWrap: 'balance' }, text(title)),
    cover.kicker ? section({ marginTop: '10px', color: captionInk, fontSize: '13px' }, text(cover.kicker)) : null,
    ctx.design.decor.showMeta && meta.author ? section({ marginTop: '12px', fontSize: '12px', color: captionInk }, text(meta.author)) : null,
  ])
  const picture = artworkImage(illustration, minimal ? { width: '85%', margin: '0 auto 12px' } : {})
  const deck = cover.lines.length === 0 ? null : section({ padding: `13px ${layout.paddingX + 5}px`, color: captionInk, fontSize: '13px', lineHeight: 1.6 },
    cover.lines.map(line => section({ margin: '3px 0' }, text(line))))
  const frame = { margin: `0 ${minimal ? 0 : -layout.paddingX}px ${layout.titleGap}px`, backgroundColor: colorField,
    borderTop: `${minimal ? 1 : 3}px solid ${ensureReadable(colors.accent, colorField)}`, boxSizing: 'border-box' }
  if (spread) {
    const side = width => ({ display: 'inline-block', width, verticalAlign: 'middle', boxSizing: 'border-box' })
    return section(frame, [section({ fontSize: 0 }, [
      section(side('52%'), [headline]), section({ ...side('48%'), padding: '10px 10px 10px 0' }, [picture]),
    ]), deck])
  }
  return section(frame, cover.style === 'magazine' ? [picture, headline, deck] : [headline, picture, deck])
}

/** Contents strip generated from the article headings. */
function renderContentsBlock(blocks, ctx) {
  const { colors, titleFont } = ctx
  const headings = blocks.filter(block => block.type === 'heading').slice(0, 8)
  if (headings.length === 0) return null
  return section({ margin: '0 0 30px', borderTop: `1px solid ${colors.border}`, paddingTop: '13px' }, [
    section({ display: 'flex', justifyContent: 'space-between', fontSize: '10px', letterSpacing: '0.24em', color: colors.accent, marginBottom: '10px' }, [
      span({}, text('CONTENTS')),
      span({}, text(String(headings.length).padStart(2, '0'))),
    ]),
    ...headings.map((heading, index) => section({ display: 'flex', alignItems: 'baseline', gap: '10px', padding: '5px 0', borderBottom: `1px solid ${colors.border}` }, [
      span({ color: colors.accent, fontSize: '10px', minWidth: '18px' }, text(String(index + 1).padStart(2, '0'))),
      span({ fontFamily: titleFont, fontSize: '14px', lineHeight: 1.5, color: colors.text }, text(plainText(heading.text))),
    ])),
  ])
}

/**
 * Build the article node tree.
 * @param {object} input blocks, design spec, and document metadata.
 * @returns {{ nodes: any[], title: string, wordCount: number }} render tree and derived facts.
 */
export function buildArticle(input) {
  const blocks = input.blocks ?? []
  const design = input.design
  const meta = input.meta ?? {}
  const colors = design.colors
  const type = design.type
  const layout = design.layout

  const titleBlock = blocks.find(block => block.type === 'title')
  // The publish title field is authoritative when set; otherwise the source H1.
  const titleText = plainText(meta.title || titleBlock?.text || '').trim()

  const bodyFont = FONT_STACK[type.bodyFont] ?? FONT_STACK.sans
  const titleFont = FONT_STACK[type.titleFont] ?? FONT_STACK.sans
  const baseStyle = {
    color: colors.text,
    fontFamily: bodyFont,
    fontSize: `${type.bodySize}px`,
    lineHeight: type.lineHeight,
    letterSpacing: `${type.letterSpacing}em`,
    wordBreak: 'break-word',
    textAlign: 'left',
  }
  const bodyInline = (value) => styledRuns(parseInline(value), design)

  const ctx = { design, colors, type, layout, titleFont, bodyFont, baseStyle, bodyInline }
  const surface = design.surface ?? { bg: colors.bg, pattern: 'none', ornament: 'none', ink: '17,17,17', wash: colors.accent }

  let headingIndex = 0
  const children = []
  const blockMap = []
  const push = (child, sourceIndex = null) => {
    children.push(child)
    blockMap.push(sourceIndex)
  }
  const blueprint = design.blueprint ?? null
  const drawings = blueprint?.artwork
  const pageArtwork = drawings?.page
  const inlinePageArtwork = pageArtwork && (pageArtwork.position !== 'background' || design.decor.artworkAsImages)
  const artworkAtEnd = pageArtwork?.position === 'after' || pageArtwork?.edge === 'bottom'
  if (inlinePageArtwork && !artworkAtEnd) {
    push(artworkFigure(pageArtwork, { decorative: true, gap: 12 }))
  }
  const mark = drawings?.title ? null : ornamentNode(surface, colors)
  if (mark !== null) push(mark)

  const cover = blueprint?.cover?.enabled === true && (titleText !== '' || blueprint.cover.artwork) ? blueprint.cover : null
  const sourceBlocks = blocks.filter(block => block.type !== 'title')
  const components = resolveComponents(sourceBlocks, blueprint?.components)
  const placements = new Map()
  for (const placement of components) {
    const state = { ...placement, nodes: [], context: componentContext(ctx, placement.component) }
    for (const index of placement.indexes) placements.set(index, state)
  }
  const firstImageIndex = cover !== null && cover.image === 'first' && !cover.artwork ? sourceBlocks.findIndex(block => block.type === 'image') : -1
  const coverImageBlock = placements.has(firstImageIndex) ? null : sourceBlocks[firstImageIndex]
  const resolvedImage = block => block === undefined ? null : { ...block, src: input.resolveImage?.(block.src) ?? block.src }

  if (cover !== null) push(illustrateBlock(renderCoverBlock(titleText, cover, ctx, meta, resolvedImage(coverImageBlock ?? undefined)), drawings?.title, ctx))
  else if (titleText !== '') push(illustrateBlock(renderTitle(titleText, ctx, meta), drawings?.title, ctx))
  if (blueprint?.contents === true) {
    const contents = renderContentsBlock(sourceBlocks, ctx)
    if (contents !== null) push(contents)
  }
  const blockStart = children.length

  const paragraphs = sourceBlocks.filter(block => block.type === 'paragraph')
  const firstParagraph = paragraphs[0]
  let didLead = false
  let didDropCap = false

  for (let sourceIndex = 0; sourceIndex < sourceBlocks.length; sourceIndex += 1) {
    const block = sourceBlocks[sourceIndex]
    if (block === coverImageBlock) continue
    const placement = placements.get(sourceIndex)
    const local = placement?.context ?? ctx
    let child
    switch (block.type) {
      case 'heading':
        if (block.level !== 3) headingIndex += 1
        child = illustrateBlock(renderHeading(block, headingIndex, local), drawings?.headings, local)
        break
      case 'paragraph': {
        const isLead = design.decor.lead && !didLead && block === firstParagraph && paragraphs.length >= 3 && block.text.length <= 140
        if (isLead) didLead = true
        const useDropCap = design.decor.dropCap === true && !didDropCap
        if (useDropCap) didDropCap = true
        child = renderParagraph(block, local, isLead, useDropCap)
        break
      }
      case 'quote':
        child = renderQuote(block, local)
        break
      case 'list':
        child = renderList(block, local)
        break
      case 'image':
        child = renderImage(resolvedImage(block), local)
        break
      case 'table':
        child = renderDataTable(block, local)
        break
      case 'code':
        child = renderCode(block, local)
        break
      case 'divider':
        child = !drawings?.divider || drawings.divider.position === 'background'
          ? illustrateBlock(renderDivider(local), drawings?.divider, local)
          : section({ margin: `0 0 ${type.paraGap}px` }, [artworkFigure(drawings.divider, { decorative: true })])
        break
      default:
        break
    }
    if (child === undefined) continue
    child.sourceIndex = sourceIndex
    if (placement === undefined) push(child, sourceIndex)
    else {
      child.style = { ...child.style, margin: 0, marginBottom: 0 }
      placement.nodes.push(child)
      if (sourceIndex === placement.indexes.at(-1)) push(renderComponent(placement, ctx))
    }
  }

  if (design.decor.showFooter && children.length > 1) push(illustrateBlock(renderFooter(ctx, meta), drawings?.end, ctx))
  else if (drawings?.end) push(artworkFigure(drawings.end, { decorative: true, gap: 12, side: 'top' }))
  if (inlinePageArtwork && artworkAtEnd) {
    push(artworkFigure(pageArtwork, { decorative: true, gap: 12, side: 'top' }))
  }

  let root = section(
    {
      ...baseStyle,
      ...surfaceBackground(surface),
      padding: `4px ${layout.paddingX}px 10px`,
      maxWidth: '100%',
      boxSizing: 'border-box',
      margin: '0 auto',
    },
    children,
  )
  if (pageArtwork && !inlinePageArtwork) root = addArtworkBackground(root, pageArtwork, colors)

  return { nodes: [root], title: titleText, blockStart, blockMap }
}

function componentContext(ctx, { style, layout }) {
  const theme = ctx.colors
  const fills = { paper: theme.bg, card: theme.card, soft: theme.accentSoft, accent: theme.accent }
  const background = style.background ?? fills[style.fill]
  const bg = background ?? theme.bg
  const accent = ensureReadable(style.accent ?? theme.accent, bg)
  const colors = {
    ...theme, bg, accent,
    text: ensureReadable(style.ink ?? theme.text, bg),
    secondary: ensureReadable(theme.secondary, bg),
    card: mixHex(bg, accent, 0.07),
    accentSoft: mixHex(bg, accent, 0.12),
    border: style.border ?? mixHex(bg, accent, 0.4),
    accentInk: ensureReadable(readableOn(accent), accent),
  }
  const compact = layout === 'columns' || layout === 'feature'
  const type = { ...ctx.type, bodySize: style.bodySize ?? ctx.type.bodySize }
  const decor = {
    ...ctx.design.decor,
    sectionStyle: style.heading ?? ctx.design.decor.sectionStyle,
    quoteStyle: style.quote ?? ctx.design.decor.quoteStyle,
    listStyle: style.list ?? ctx.design.decor.listStyle,
    imageStyle: style.image ?? ctx.design.decor.imageStyle,
    imageWidth: style.imageWidth ?? (compact ? 100 : ctx.design.decor.imageWidth),
  }
  if (decor.imageStyle === 'full') decor.imageStyle = 'plain'
  const design = { ...ctx.design, type, colors, decor }
  return {
    ...ctx, design, colors, type, background,
    baseStyle: { ...ctx.baseStyle, textAlign: style.align ?? 'left', color: colors.text, fontSize: `${type.bodySize}px` },
    bodyInline: value => styledRuns(parseInline(value), design),
  }
}

function renderComponent({ component, nodes, context, indexes }, ctx) {
  const { style, layout, split } = component
  const { colors, background } = context
  const gap = style.gap ?? 12
  const border = `${style.stroke ?? 1}px ${style.line ?? 'solid'} ${style.border ?? colors.accent}`
  const box = {
    margin: `0 0 ${ctx.type.paraGap}px`, backgroundColor: background,
    color: colors.text, padding: style.padding, borderRadius: style.radius,
    border: style.edge === 'all' ? border : undefined,
    borderTop: style.edge === 'top' || style.edge === 'ends' ? border : undefined,
    borderBottom: style.edge === 'ends' ? border : undefined,
    borderLeft: style.edge === 'left' ? border : undefined,
    textAlign: style.align,
  }
  const marker = renderComponentMarker(style.marker, colors.accent, gap)
  const space = (child, index) => section({ marginTop: index > 0 ? gap : undefined }, [child])
  let body
  if ((layout === 'columns' || layout === 'feature') && !nodes.some(child => child.tag === 'table')) {
    const width = component.columns ?? 2
    const hasHero = layout === 'feature' && nodes.length > 1
    body = hasHero ? [nodes[0]] : []
    for (let offset = hasHero ? 1 : 0; offset < nodes.length; offset += width) {
      const row = nodes.slice(offset, offset + width)
      const cells = row.length === 1 ? row : renderComponentRow(row, gap, split)
      body.push(space(section({}, cells), offset))
    }
  } else if (layout === 'steps' && nodes.length > 1) {
    body = nodes.map((child, index) => space(section({ borderLeft: `2px solid ${colors.border}`, paddingLeft: '12px' }, [
      section({ fontSize: '11px', color: colors.accent, fontWeight: 700, marginBottom: '6px' }, text(String(index + 1).padStart(2, '0'))),
      child,
    ]), index))
  } else {
    body = nodes.map(space)
  }
  if (component.artwork) {
    const placement = { artwork: component.artwork, align: component.artworkAlign, width: component.artworkWidth,
      edge: component.artworkEdge, strength: component.artworkStrength, position: component.artworkPlacement }
    if (component.artworkPlacement === 'background' && !ctx.design.decor.artworkAsImages) {
      const frame = section({ ...box, padding: box.padding ?? 14 }, marker === null ? body : [marker, ...body])
      return { ...addArtworkBackground(frame, placement, colors), component: true, componentSpec: component, componentRange: indexes }
    }
    if ((placement.position === 'left' || placement.position === 'right') && !nodes.some(child => child.tag === 'table')) {
      body = artworkBeside(placement, section({}, body), { gap, radius: style.radius })
    } else {
      const after = placement.position === 'after' || placement.edge === 'bottom'
      const picture = artworkFigure(placement, { gap, side: after ? 'top' : 'bottom', radius: style.radius })
      if (after) body.push(picture)
      else body.unshift(picture)
    }
  }
  return { ...section(box, marker === null ? body : [marker, ...body]), component: true, componentSpec: component, componentRange: indexes }
}

function renderComponentRow(row, gap, split, verticalAlign = 'top') {
  // Percent widths with explicit gutters survive paste without a stylesheet.
  const gutter = Math.round(gap / 3)
  const usable = 100 - gutter * (row.length - 1)
  return row.map((child, index) => {
    const width = row.length === 2 && split !== undefined
      ? usable * (index === 0 ? split : 100 - split) / 100
      : Math.floor(usable * 100 / row.length) / 100
    return section({
      display: 'inline-block', verticalAlign, width: `${width}%`,
      marginRight: index < row.length - 1 && gutter > 0 ? `${gutter}%` : undefined,
    }, [child])
  })
}

function renderComponentMarker(marker, accent, gap) {
  const style = { display: 'inline-block', backgroundColor: accent }
  const shapes = {
    rule: [{ width: '32px', height: '2px' }],
    dots: [0, 1, 2].map(() => ({ width: '4px', height: '4px', borderRadius: '50%', margin: '0 2px' })),
    diamond: [{ width: '6px', height: '6px', transform: 'rotate(45deg)' }],
    arch: [{ width: '18px', height: '9px', borderRadius: '9px 9px 0 0' }],
  }[marker]
  if (!Array.isArray(shapes)) return null
  return section({ textAlign: 'center', lineHeight: 1, marginBottom: gap }, shapes.map(shape => span({ ...style, ...shape })), { 'aria-hidden': 'true' })
}

/* ------------------------------------------------------------------ *
 * Title
 * ------------------------------------------------------------------ */

function renderTitle(title, ctx, meta) {
  const { design, colors, type, layout, titleFont } = ctx
  const titleBase = {
    color: colors.text,
    fontFamily: titleFont,
    fontSize: `${type.titleSize}px`,
    fontWeight: type.titleWeight,
    lineHeight: 1.32,
    letterSpacing: type.titleTracking,
    textWrap: 'balance',
    margin: 0,
  }
  const metaLine = metaLineText(meta)
  const eyebrowText = design.decor.showEyebrow ? design.decor.eyebrow : ''
  const metaStyle = {
    fontSize: '12px',
    lineHeight: 1.7,
    letterSpacing: '0.08em',
    color: colors.secondary,
    marginTop: '12px',
  }
  const eyebrow = () => span(
    { display: 'inline-block', fontSize: '11px', letterSpacing: '0.24em', color: colors.accent, marginBottom: '10px' },
    text(eyebrowText),
  )
  const bar = (width = '34px', height = '3px', margin = '14px 0 0') => section({
    width, height, background: colors.accent, borderRadius: '2px',
  })

  let inner = null
  switch (design.decor.titleStyle) {
    case 'plain':
      inner = section({ paddingTop: '12px' }, [
        eyebrowText === '' ? null : eyebrow(),
        section(titleBase, text(title)),
        metaLine !== '' && design.decor.showMeta ? section(metaStyle, text(metaLine)) : null,
      ])
      break
    case 'kicker':
      inner = section({ borderTop: `1px solid ${colors.border}`, paddingTop: '16px' }, [
        ...(eyebrowText !== '' ? [section({
          fontSize: '10.5px', letterSpacing: '0.3em', color: colors.accent, marginBottom: '10px',
        }, text(eyebrowText))] : []),
        section({ ...titleBase, fontSize: `${type.titleSize}px`, lineHeight: 1.24 }, text(title)),
        ...(metaLine !== '' && design.decor.showMeta ? [section({ ...metaStyle, marginTop: '14px' }, text(metaLine))] : []),
      ])
      break
    case 'rule':
      inner = section(
        { textAlign: 'center', borderTop: `1px solid ${colors.border}`, borderBottom: `1px solid ${colors.border}`, padding: '24px 6px 22px' },
        [
          ...(eyebrowText !== '' ? [span({
            display: 'inline-block', fontSize: '11px', letterSpacing: '0.26em', color: colors.accent, marginBottom: '12px',
          }, text(eyebrowText))] : []),
          section({ ...titleBase, textAlign: 'center', lineHeight: 1.38 }, text(title)),
          ...(metaLine !== '' && design.decor.showMeta ? [section({ ...metaStyle, textAlign: 'center' }, text(metaLine))] : []),
        ],
      )
      break
    case 'ribbon': {
      const ink = colors.accentInk
      inner = section(
        { background: colors.accent, borderRadius: '12px', padding: '26px 22px 22px' },
        [
          ...(eyebrowText !== '' ? [section({
            display: 'inline-block', fontSize: '11px', letterSpacing: '0.24em', color: ink, opacity: 0.72, marginBottom: '10px',
          }, text(eyebrowText))] : []),
          section({ ...titleBase, color: ink, fontSize: `${type.titleSize + 1}px` }, text(title)),
          ...(metaLine !== '' && design.decor.showMeta ? [section({ ...metaStyle, color: ink, opacity: 0.72 }, text(metaLine))] : []),
        ],
      )
      break
    }
    case 'poster': {
      const ink = colors.accentInk
      inner = section({ background: colors.accent, padding: '28px 22px 24px', borderBottom: `6px solid ${colors.text}` }, [
        ...(eyebrowText !== '' ? [section({
          fontSize: '10.5px', letterSpacing: '0.3em', color: ink, opacity: 0.8, marginBottom: '12px', textTransform: 'uppercase',
        }, text(eyebrowText))] : []),
        section({ ...titleBase, color: ink, fontSize: `${type.titleSize + 2}px`, lineHeight: 1.08, letterSpacing: '-0.01em' }, text(title)),
        ...(metaLine !== '' && design.decor.showMeta ? [section({ ...metaStyle, color: ink, opacity: 0.72 }, text(metaLine))] : []),
        section({ width: '52px', height: '4px', background: colors.text, marginTop: '16px' }),
      ])
      break
    }
    case 'stacked':
      inner = section({ borderLeft: `9px solid ${colors.accent}`, paddingLeft: '18px' }, [
        ...(eyebrowText !== '' ? [eyebrow()] : []),
        section({ ...titleBase, fontSize: `${type.titleSize + 4}px`, lineHeight: 1.05, letterSpacing: '-0.01em' }, text(title)),
        ...(metaLine !== '' && design.decor.showMeta ? [section(metaStyle, text(metaLine))] : []),
      ])
      break
    case 'tag':
      inner = section({}, [
        ...(eyebrowText !== '' ? [section({
          display: 'inline-block', background: colors.accentSoft, color: colors.accent,
          fontSize: '11px', letterSpacing: '0.2em', padding: '5px 10px', borderRadius: '4px', marginBottom: '13px',
        }, text(eyebrowText))] : []),
        section(titleBase, text(title)),
        bar('38px', '3px', '15px 0 0'),
        ...(metaLine !== '' && design.decor.showMeta ? [section(metaStyle, text(metaLine))] : []),
      ])
      break
    case 'boxed':
      inner = section(
        { border: `1.5px solid ${colors.accent}`, borderRadius: '12px', padding: '24px 20px 20px', background: colors.bg },
        [
          bar('26px', '3px', '0 0 16px'),
          ...(eyebrowText !== '' ? [section({
            fontSize: '11px', letterSpacing: '0.22em', color: colors.accent, marginBottom: '9px',
          }, text(eyebrowText))] : []),
          section(titleBase, text(title)),
          ...(metaLine !== '' && design.decor.showMeta ? [section(metaStyle, text(metaLine))] : []),
        ],
      )
      break
    case 'vertical':
      inner = section({ borderLeft: `4px solid ${colors.accent}`, paddingLeft: '16px' }, [
        ...(eyebrowText !== '' ? [section({
          fontSize: '11px', letterSpacing: '0.24em', color: colors.accent, marginBottom: '9px',
        }, text(eyebrowText))] : []),
        section(titleBase, text(title)),
        ...(metaLine !== '' && design.decor.showMeta ? [section(metaStyle, text(metaLine))] : []),
      ])
      break
    case 'underline':
      inner = section({}, [
        ...(eyebrowText !== '' ? [eyebrow()] : []),
        section({ ...titleBase, fontSize: `${type.titleSize + 2}px`, lineHeight: 1.28 }, text(title)),
        bar('46px', '4px', '16px 0 0'),
        ...(metaLine !== '' && design.decor.showMeta ? [section(metaStyle, text(metaLine))] : []),
      ])
      break
    case 'centered':
      inner = section({ textAlign: 'center' }, [
        section({ textAlign: 'center', margin: '0 0 18px' }, [
          span({ display: 'inline-block', width: '28px', height: '3px', background: colors.accent, borderRadius: '2px' }),
        ]),
        ...(eyebrowText !== '' ? [section({
          fontSize: '11px', letterSpacing: '0.24em', color: colors.accent, marginBottom: '12px', textAlign: 'center',
        }, text(eyebrowText))] : []),
        section({ ...titleBase, textAlign: 'center', lineHeight: 1.36 }, text(title)),
        ...(metaLine !== '' && design.decor.showMeta ? [section({ ...metaStyle, textAlign: 'center' }, text(metaLine))] : []),
      ])
      break
    case 'eyebrow':
    default:
      inner = section({}, [
        ...(eyebrowText !== '' ? [section({
          fontSize: '11px', letterSpacing: '0.3em', color: colors.accent, marginBottom: '12px',
        }, text(eyebrowText))] : []),
        section({ ...titleBase, fontSize: `${type.titleSize + 2}px`, fontWeight: 800, lineHeight: 1.24, letterSpacing: '0.01em' }, text(title)),
        bar('30px', '3px', '16px 0 0'),
        ...(metaLine !== '' && design.decor.showMeta ? [section(metaStyle, text(metaLine))] : []),
      ])
      break
  }

  return section({ marginBottom: `${design.layout.titleGap}px` }, [inner])
}

function metaLineText(meta) {
  const parts = []
  if (typeof meta.author === 'string' && meta.author.trim() !== '') parts.push(meta.author.trim())
  if (typeof meta.date === 'string' && meta.date.trim() !== '') parts.push(meta.date.trim())
  if (typeof meta.readingMinutes === 'number' && meta.readingMinutes > 0) parts.push(`约 ${meta.readingMinutes} 分钟`)
  return parts.join(' · ')
}

/* ------------------------------------------------------------------ *
 * Headings, paragraphs, lists
 * ------------------------------------------------------------------ */

function renderHeading(block, index, ctx) {
  const { design, colors, type, layout } = ctx
  const level = block.level ?? 2
  const style = design.decor.sectionStyle
  const gap = `${layout.sectionGap}px 0 ${level === 3 ? '10px' : '14px'}`
  const headingStyle = level === 3
    ? { fontSize: '16px', fontWeight: 600, lineHeight: 1.7, letterSpacing: '0.02em', color: colors.text }
    : { fontSize: '19px', fontWeight: 700, lineHeight: 1.6, letterSpacing: '0.02em', color: colors.text }

  if (style === 'plain') {
    const nested = level === 3
    const top = nested ? Math.max(12, Math.round(layout.sectionGap * 0.62)) : layout.sectionGap
    return section({ margin: `${top}px 0 ${nested ? 8 : 12}px` }, [
      section({ ...headingStyle, fontFamily: nested ? ctx.bodyFont : ctx.titleFont,
        fontSize: `${nested ? Math.max(15, type.bodySize) : Math.max(19, type.bodySize + 3)}px`,
        lineHeight: 1.48, fontWeight: nested ? 600 : type.titleWeight, letterSpacing: type.titleTracking }, text(plainText(block.text))),
    ])
  }

  if (level === 3) {
    if (style === 'rule' || style === 'numbered') {
      return section({ margin: gap }, [
        section({ ...headingStyle, fontFamily: ctx.titleFont, fontSize: '16.5px', fontWeight: 600, letterSpacing: '0.03em' }, text(plainText(block.text))),
      ])
    }
    if (style === 'brush') {
      return section({ margin: gap, textAlign: 'center' }, [
        section({ ...headingStyle, color: colors.accent, fontFamily: ctx.titleFont, fontSize: '16.5px', fontWeight: 600, letterSpacing: '0.06em' }, text(plainText(block.text))),
      ])
    }
    if (style === 'band') {
      return section({ margin: gap, background: colors.text, padding: '7px 12px' }, [
        span({ ...headingStyle, color: colors.bg, fontSize: '16px' }, text(plainText(block.text))),
      ])
    }
    if (style === 'folio') {
      return section({ margin: gap }, [
        span({ ...headingStyle, color: colors.accent, fontFamily: ctx.titleFont, fontSize: '16px', letterSpacing: '0.05em' }, text(plainText(block.text))),
      ])
    }
    return section({ margin: gap }, [
      span({ color: colors.accent, marginRight: '6px' }, text('▍')),
      span(headingStyle, text(plainText(block.text))),
    ])
  }

  switch (style) {
    case 'brush':
      return section({ margin: gap, textAlign: 'center' }, [
        section({
          display: 'inline-block',
          background: `linear-gradient(90deg, ${rgba(colors.accent, 0.04)} 0%, ${rgba(colors.accent, 0.22)} 50%, ${rgba(colors.accent, 0.04)} 100%)`,
          borderRadius: '999px',
          padding: '7px 24px',
        }, [
          section({ ...headingStyle, color: colors.accent, fontFamily: ctx.titleFont, fontSize: '18px', fontWeight: 700, letterSpacing: '0.08em', textAlign: 'center' }, text(plainText(block.text))),
        ]),
        section({ width: '54px', height: '2px', background: rgba(colors.accent, 0.35), borderRadius: '2px', margin: '10px auto 0' }),
      ])
    case 'band':
      return section({ margin: gap, background: colors.text, padding: '10px 14px' }, [
        span({ display: 'inline-block', color: ensureReadable(colors.accent, colors.text), fontSize: '11px', fontWeight: 700, letterSpacing: '0.18em', marginRight: '10px', verticalAlign: 'middle' }, text(String(index).padStart(2, '0'))),
        span({ ...headingStyle, color: colors.bg, fontSize: '18px', verticalAlign: 'middle' }, text(plainText(block.text))),
      ])
    case 'folio':
      return section({ margin: gap, borderTop: `1px solid ${colors.border}`, paddingTop: '12px' }, [
        span({ display: 'inline-block', color: colors.accent, fontSize: '11px', letterSpacing: '0.14em', marginRight: '10px', verticalAlign: 'top' }, text(String(index).padStart(2, '0'))),
        span({ ...headingStyle, display: 'inline-block', fontFamily: ctx.titleFont, fontSize: '19px', letterSpacing: '0.04em', verticalAlign: 'top' }, text(plainText(block.text))),
      ])
    case 'tag':
      return section({ margin: gap }, [
        section({
          display: 'inline-block', background: colors.accentSoft, color: colors.accent,
          padding: '6px 12px', borderRadius: '6px', ...headingStyle, fontSize: '15.5px',
        }, text(plainText(block.text))),
      ])
    case 'rule':
      return section({ margin: gap, borderTop: `1px solid ${colors.border}`, paddingTop: '13px' }, [
        section({ fontSize: '10.5px', letterSpacing: '0.26em', color: colors.accent, marginBottom: '7px' }, text(String(index).padStart(2, '0'))),
        section({ ...headingStyle, fontSize: '18px', fontWeight: 600, letterSpacing: '0.03em' }, text(plainText(block.text))),
      ])
    case 'numbered':
      return section({ margin: gap }, [
        span({
          display: 'inline-block', minWidth: '24px', color: colors.accent,
          fontSize: '12px', fontWeight: 700, letterSpacing: '0.08em', verticalAlign: 'middle', marginRight: '8px',
        }, text(String(index).padStart(2, '0'))),
        span({ ...headingStyle, verticalAlign: 'middle' }, text(plainText(block.text))),
      ])
    case 'line':
      return section({ margin: gap, textAlign: 'center' }, [
        span({ display: 'inline-block', width: '22px', height: '1px', background: colors.border, verticalAlign: 'middle', marginRight: '10px' }),
        span({ ...headingStyle, fontSize: '17px', verticalAlign: 'middle' }, text(plainText(block.text))),
        span({ display: 'inline-block', width: '22px', height: '1px', background: colors.border, verticalAlign: 'middle', marginLeft: '10px' }),
      ])
    case 'dot':
      return section({ margin: gap }, [
        span({ display: 'inline-block', width: '7px', height: '7px', borderRadius: '50%', background: colors.accent, verticalAlign: 'middle', marginRight: '10px' }),
        span({ ...headingStyle, verticalAlign: 'middle' }, text(plainText(block.text))),
      ])
    case 'ghost':
      return section({ margin: gap }, [
        section({ fontSize: '34px', fontWeight: 800, lineHeight: 1, color: colors.accentSoft, fontFamily: ctx.titleFont }, text(String(index).padStart(2, '0'))),
        section({ ...headingStyle, marginTop: '6px' }, text(plainText(block.text))),
      ])
    case 'bar':
    default:
      return section({ margin: gap, borderLeft: `4px solid ${colors.accent}`, paddingLeft: '11px' }, [
        section(headingStyle, text(plainText(block.text))),
      ])
  }
}

function renderParagraph(block, ctx, isLead, dropCap = false) {
  const { design, colors, type, baseStyle, bodyInline } = ctx
  void design
  const style = {
    ...baseStyle,
    margin: `0 0 ${type.paraGap + (isLead ? 4 : 0)}px`,
    textAlign: baseStyle.textAlign,
  }
  if (isLead) {
    style.fontSize = `${type.bodySize + 1}px`
    style.lineHeight = Math.round((type.lineHeight + 0.05) * 100) / 100
    style.color = colors.secondary
  }
  const firstChar = Array.from(String(block.text ?? ''))[0] ?? ''
  const canDropCap = dropCap && /^[\u4e00-\u9fffA-Za-z0-9]$/.test(firstChar)
  const content = canDropCap
    ? [
      span({
        display: 'inline-block', fontFamily: ctx.titleFont, fontSize: '52px', fontWeight: 700,
        lineHeight: '0.86', color: colors.accent, marginRight: '8px', verticalAlign: '-0.06em',
      }, text(firstChar)),
      ...bodyInline(String(block.text).slice(firstChar.length)),
    ]
    : bodyInline(block.text)
  return section(style, content)
}

function renderQuote(block, ctx) {
  const { design, colors, type } = ctx
  const paragraphs = block.paragraphs ?? [block.text ?? '']
  const gap = `0 0 ${type.paraGap}px`
  const quoteText = {
    fontSize: `${type.bodySize + 0.5}px`,
    lineHeight: Math.round((type.lineHeight + 0.05) * 100) / 100,
    letterSpacing: `${type.letterSpacing}em`,
    textWrap: 'balance',
    margin: 0,
  }
  const paragraphNodes = (style) => paragraphs.map((paragraph, index) => section(
    { ...style, margin: index === paragraphs.length - 1 ? '0' : '0 0 8px' },
    ctx.bodyInline(paragraph),
  ))

  switch (design.decor.quoteStyle) {
    case 'card':
      return section({ background: colors.card, borderRadius: '10px', padding: '16px 18px 14px', margin: gap }, [
        section({ color: colors.accent, fontSize: '26px', lineHeight: 1, fontFamily: ctx.titleFont, marginBottom: '4px' }, text('“')),
        ...paragraphNodes({ ...quoteText, color: colors.text }),
      ])
    case 'center':
      return section({ textAlign: 'center', padding: '6px 10px', margin: `0 0 ${type.paraGap + 4}px` }, [
        section({ color: colors.accent, fontSize: '30px', lineHeight: 1, fontFamily: ctx.titleFont, marginBottom: '2px' }, text('“')),
        ...paragraphNodes({ ...quoteText, color: colors.secondary, textAlign: 'center', fontSize: `${type.bodySize + 1}px`, letterSpacing: '0.04em' }),
      ])
    case 'pull':
      return section({
        borderTop: `1px solid ${colors.border}`, borderBottom: `1px solid ${colors.border}`,
        padding: '17px 6px', margin: gap, textAlign: 'center',
      }, paragraphNodes({
        ...quoteText, color: colors.text, textAlign: 'center', fontFamily: ctx.titleFont,
        fontSize: `${type.bodySize + 2}px`, lineHeight: 1.8, letterSpacing: '0.02em',
      }))
    case 'tint':
      return section({ background: colors.accentSoft, borderRadius: '8px', padding: '15px 17px', margin: gap }, paragraphNodes({
        ...quoteText, color: colors.text,
      }))
    case 'stamp':
      return section({ border: `1px solid ${colors.accent}`, borderRadius: '8px', padding: '13px 15px', margin: gap }, [
        section({ fontSize: '11px', letterSpacing: '0.22em', color: colors.accent, marginBottom: '7px' }, text('摘 录')),
        ...paragraphNodes({ ...quoteText, color: colors.text }),
      ])
    case 'poster':
      return section({ background: colors.text, padding: '20px 18px', margin: gap }, [
        section({ color: colors.accent, fontSize: '36px', lineHeight: 1, fontFamily: ctx.titleFont, marginBottom: '6px' }, text('“')),
        ...paragraphNodes({ ...quoteText, color: colors.bg, fontSize: `${type.bodySize + 2}px`, fontWeight: 700, lineHeight: 1.5 }),
      ])
    case 'margin':
      if (design.themeId === 'custom') {
        return section({ margin: gap, paddingLeft: '17px', borderLeft: `1px solid ${colors.accent}` }, paragraphNodes({
          ...quoteText, color: colors.secondary, fontFamily: ctx.titleFont,
        }))
      }
      return section({ margin: gap, paddingLeft: '18px', borderLeft: `1px solid ${colors.border}` }, [
        section({ fontSize: '10.5px', letterSpacing: '0.24em', color: colors.accent, marginBottom: '8px' }, text('NOTE')),
        ...paragraphNodes({ ...quoteText, color: colors.secondary, fontStyle: 'italic' }),
      ])
    case 'bar':
    default:
      return section({ borderLeft: `3px solid ${colors.accent}`, paddingLeft: '14px', margin: gap }, paragraphNodes({
        ...quoteText, color: colors.secondary,
      }))
  }
}

function renderList(block, ctx) {
  const { design, colors, type } = ctx
  const marker = (index) => {
    switch (design.decor.listStyle) {
      case 'num':
        return span({
          display: 'inline-block', width: '18px', height: '18px', lineHeight: '18px', borderRadius: '50%',
          background: colors.accentSoft, color: colors.accent, fontSize: '11px', textAlign: 'center',
          verticalAlign: 'middle', marginRight: '9px',
        }, text(String(index + 1)))
      case 'square':
        return span({ display: 'inline-block', width: '4px', height: '4px', background: colors.accent, verticalAlign: 'middle', marginRight: '10px' })
      case 'dash':
        return span({ color: colors.accent, verticalAlign: 'middle', marginRight: '9px', fontSize: '12px' }, text('—'))
      case 'arrow':
        return span({ color: colors.accent, verticalAlign: 'middle', marginRight: '7px', fontSize: '13px' }, text('▸'))
      case 'dot':
      default:
        return span({ display: 'inline-block', width: '5px', height: '5px', borderRadius: '50%', background: colors.accent, verticalAlign: 'middle', marginRight: '10px' })
    }
  }

  const items = block.items.map((item, index) => section(
    { margin: index === block.items.length - 1 ? '0' : '0 0 9px', ...ctx.baseStyle },
    [
      block.ordered
        ? span({ color: colors.accent, fontWeight: 700, marginRight: '7px' }, text(`${index + 1}.`))
        : marker(index),
      ...ctx.bodyInline(item),
    ],
  ))
  return section({ margin: `0 0 ${type.paraGap}px` }, items)
}

/* ------------------------------------------------------------------ *
 * Media, divider, footer
 * ------------------------------------------------------------------ */

function renderDataTable(block, ctx) {
  const { colors, type } = ctx
  const narrow = block.columns >= 5
  const row = (values, head) => node('tr', {}, Array.from({ length: block.columns }, (_, index) => node(head ? 'th' : 'td', {
    padding: narrow ? '7px 3px' : '9px 7px', textAlign: block.align[index] ?? 'left', verticalAlign: 'top',
    borderBottom: `1px solid ${colors.border}`, wordBreak: 'break-word',
    ...(head ? { fontWeight: 700, backgroundColor: colors.card, color: ensureReadable(colors.text, colors.card) } : {}),
  }, ctx.bodyInline(values[index] ?? ''), head ? { scope: 'col' } : {})))
  return node('table', {
    width: '100%', tableLayout: 'fixed', borderCollapse: 'collapse', boxSizing: 'border-box',
    margin: `0 0 ${type.paraGap}px`, fontSize: `${narrow ? 12 : Math.min(type.bodySize, 15)}px`, lineHeight: 1.55,
    borderTop: `2px solid ${colors.accent}`, borderBottom: `2px solid ${colors.accent}`,
  }, [node('thead', {}, [row(block.header, true)]), node('tbody', {}, block.rows.map(values => row(values, false)))])
}

function renderImage(block, ctx) {
  const { design, colors, type, layout } = ctx
  const alt = plainText(block.alt ?? '').trim()
  const citation = /^(.*?)\s*[｜|]\s*(来源[:：]\s*.+)$/.exec(alt)
  const width = design.decor.imageStyle === 'full' ? 100 : design.decor.imageWidth
  const align = design.decor.imageAlign
  const imagePlacement = { width: `${width}%`, marginLeft: align === 'left' ? '0' : 'auto', marginRight: align === 'right' ? '0' : 'auto' }
  const captionBackground = ['frame', 'polaroid'].includes(design.decor.imageStyle) ? '#FFFFFF'
    : design.decor.imageStyle === 'plate' ? colors.card : colors.bg
  const captionColor = design.decor.captionColor ? ensureReadable(design.decor.captionColor, captionBackground) : colors.secondary
  const renderCaption = (style = {}) => {
    if (alt === '') return []
    const captionStyle = { ...imagePlacement, fontFamily: ctx.bodyFont, fontSize: `${Math.max(12, Math.round(type.bodySize * 0.85))}px`, lineHeight: 1.6,
      color: captionColor, textAlign: design.decor.captionAlign ?? align, marginTop: '8px', ...style,
      ...(design.decor.captionSize && { fontSize: `${design.decor.captionSize}px` }) }
    if (citation === null) return [section(captionStyle, text(alt))]
    return [section(captionStyle, text(citation[1])), section({ ...captionStyle,
      fontFamily: ctx.bodyFont, fontStyle: 'normal', fontSize: '11px', letterSpacing: '0em', marginTop: '3px', textTransform: undefined,
    }, text(citation[2]))]
  }
  const caption = renderCaption()
  const base = {
    ...imagePlacement,
    display: 'block',
    boxSizing: 'border-box',
  }
  const wrap = (style, children) => section({ margin: `0 0 ${type.paraGap + 2}px`, textAlign: align, ...style }, children)

  switch (design.decor.imageStyle) {
    case 'rounded':
      return wrap({}, [image({ src: block.src, alt }, { ...base, borderRadius: '10px' }), ...caption])
    case 'shadow':
      return wrap({}, [image({ src: block.src, alt }, { ...base, borderRadius: '8px', boxShadow: '0 10px 26px rgba(0, 0, 0, 0.14)' }), ...caption])
    case 'frame':
      return wrap({ border: `1px solid ${colors.border}`, padding: '6px', background: '#FFFFFF', borderRadius: '6px' }, [
        image({ src: block.src, alt }, base),
        ...caption,
      ])
    case 'polaroid':
      return wrap({ background: '#FFFFFF', padding: '10px 10px 12px', boxShadow: '0 8px 22px rgba(0, 0, 0, 0.12)', borderRadius: '4px' }, [
        image({ src: block.src, alt }, base),
        ...renderCaption({ marginTop: '10px', letterSpacing: undefined }),
      ])
    case 'plate':
      return wrap({ background: colors.card, padding: '10px 10px 12px', borderTop: `3px solid ${colors.accent}`, borderBottom: `1px solid ${colors.border}` }, [
        image({ src: block.src, alt }, base),
        ...renderCaption({ fontFamily: ctx.bodyFont, fontStyle: 'normal', fontSize: '11px', marginTop: '10px', letterSpacing: '0.12em', textTransform: 'uppercase' }),
      ])
    case 'full':
      return section({ margin: `0 ${-layout.paddingX}px ${type.paraGap + 2}px` }, [
        image({ src: block.src, alt }, { ...base, display: 'block' }),
        ...renderCaption({ letterSpacing: undefined }),
      ])
    case 'plain':
    default:
      return wrap({}, [image({ src: block.src, alt }, base), ...caption])
  }
}

function renderCode(block, ctx) {
  const { colors, type } = ctx
  return section({
    background: '#F6F8FA',
    borderRadius: '8px',
    padding: '13px 15px',
    margin: `0 0 ${type.paraGap}px`,
    overflowX: 'auto',
  }, [
    node('pre', {
      margin: 0,
      fontFamily: MONO_STACK,
      fontSize: '12.5px',
      lineHeight: 1.65,
      color: '#2B3138',
      whiteSpace: 'pre-wrap',
      wordBreak: 'break-word',
    }, [text(block.text)]),
  ])
}

function renderDivider(ctx) {
  const { design, colors } = ctx
  const hue = { color: colors.accent, verticalAlign: 'middle' }
  const line = (margin) => span({
    display: 'inline-block', width: '26px', height: '1px', background: colors.border, verticalAlign: 'middle', ...margin,
  })
  switch (design.decor.dividerStyle) {
    case 'dots':
      return section({ textAlign: 'center', margin: '2px 0 24px' }, [
        span({ display: 'inline-block', width: '4px', height: '4px', borderRadius: '50%', background: colors.accent, opacity: 0.55, margin: '0 4px' }),
        span({ display: 'inline-block', width: '4px', height: '4px', borderRadius: '50%', background: colors.accent, opacity: 0.8, margin: '0 4px' }),
        span({ display: 'inline-block', width: '4px', height: '4px', borderRadius: '50%', background: colors.accent, opacity: 0.55, margin: '0 4px' }),
      ])
    case 'diamond':
      return section({ textAlign: 'center', margin: '2px 0 26px' }, [
        line({ marginRight: '10px' }),
        span({ ...hue, fontSize: '8px' }, text('◆')),
        line({ marginLeft: '10px' }),
      ])
    case 'ornament':
      return section({ textAlign: 'center', margin: '2px 0 26px' }, [
        line({ marginRight: '10px' }),
        span({ ...hue, fontSize: '10px' }, text('✦')),
        line({ marginLeft: '10px' }),
      ])
    case 'star':
      return section({ textAlign: 'center', margin: '2px 0 26px' }, [
        line({ marginRight: '10px' }),
        span({ ...hue, fontSize: '12px' }, text('✳')),
        line({ marginLeft: '10px' }),
      ])
    case 'dash':
      return section({ borderTop: `1px dashed ${colors.border}`, margin: '6px 0 26px' })
    case 'line':
      return section({ textAlign: 'center', margin: '4px 0 26px' }, [
        span({ display: 'inline-block', width: '42px', height: '1px', background: colors.border }),
      ])
    case 'none':
    default:
      return section({ height: '10px' })
  }
}

function renderFooter(ctx, meta) {
  const { design, colors } = ctx
  const hasSign = design.decor.footerSign.trim() !== ''
  const rule = { display: 'inline-block', width: '38px', height: '1px', background: colors.border, verticalAlign: 'middle' }
  return section({ marginTop: '34px', paddingTop: '26px', textAlign: 'center' }, [
    section({ marginBottom: '18px', lineHeight: 1 }, [
      span({ ...rule, marginRight: '12px' }),
      span({ display: 'inline-block', fontFamily: ctx.titleFont, fontSize: '11px', letterSpacing: '0.32em', color: colors.accent, verticalAlign: 'middle' }, text('END')),
      span({ ...rule, marginLeft: '12px' }),
    ]),
    section({
      fontSize: '13px',
      lineHeight: 1.85,
      color: colors.secondary,
      letterSpacing: '0.03em',
      padding: '0 6px',
    }, text(design.decor.footerText)),
    ...(hasSign
      ? [section({ fontSize: '12px', letterSpacing: '0.1em', color: colors.accent, marginTop: '12px' }, text(design.decor.footerSign))]
      : []),
  ])
}

/* ------------------------------------------------------------------ *
 * Inline runs
 * ------------------------------------------------------------------ */

function styledRuns(runs, design) {
  const out = []
  for (const run of runs) {
    if (run.kind === 'text') out.push(text(run.text))
    else if (run.kind === 'strong') out.push(span({ fontWeight: 700,
      borderBottom: design.decor.strongStyle === 'weight' ? undefined : `2px solid ${design.colors.accent}` }, text(run.text)))
    else if (run.kind === 'em') out.push(span({ color: design.colors.accent }, text(run.text)))
    else if (run.kind === 'del') out.push(span({ textDecoration: 'line-through', color: design.colors.secondary }, text(run.text)))
    else if (run.kind === 'mark') out.push(span({
      background: design.colors.accentSoft, color: design.colors.text, padding: '1px 4px', borderRadius: '3px',
    }, text(run.text)))
    else if (run.kind === 'code') out.push(span({
      fontFamily: MONO_STACK,
      background: design.colors.card,
      color: design.colors.text,
      padding: '1px 5px',
      borderRadius: '4px',
      fontSize: `${Math.max(12, design.type.bodySize - 1)}px`,
    }, text(run.text)))
    else if (run.kind === 'link') out.push(span({ color: design.colors.accent, textDecoration: 'none' }, text(run.text)))
    else out.push(text(run.text))
  }
  return out
}

/* ------------------------------------------------------------------ *
 * Projections
 * ------------------------------------------------------------------ */

/**
 * Serialize the node tree to an HTML string with inline styles only.
 * @param {any[]} nodes render tree.
 * @returns {string} self-contained HTML.
 */
export function serializeNodes(nodes, options = {}) {
  return nodes.map(node => serializeNode(node, options)).join('')
}

/** Resolve only the typed illustration source into inline CSS. */
export function articleNodeStyle(current, imageSource = value => value) {
  const artwork = current.artworkBackground
  if (!artwork) return current.style
  const { backgroundImage, backgroundRepeat, backgroundSize, backgroundPosition, ...style } = current.style
  const source = safeImageSource(imageSource(artwork.src))
  if (!source) return style
  const cssSource = source.startsWith('data:') ? source : new URL(source).href
  return {
    ...style, backgroundImage: `url("${cssSource}")`,
    backgroundRepeat: artwork.repeat, backgroundSize: artwork.size, backgroundPosition: artwork.position,
  }
}

const INHERITED_DRAFT_STYLES = ['color', 'fontFamily', 'fontSize', 'lineHeight', 'textAlign', 'wordBreak']

function serializeNode(current, options, inherited = {}) {
  if (typeof current === 'string') return escapeHtml(current)
  if (current === null || current === undefined) return ''
  if (current.tag === 'br') return '<br>'
  let style = articleNodeStyle(current, options.imageSource)
  let nextInherited = inherited
  if (options.compact === true) {
    style = { ...style }
    nextInherited = { ...inherited }
    const inheritsDefaults = current.tag === 'section' || current.tag === 'span'
    for (const key of INHERITED_DRAFT_STYLES) {
      const value = style[key]
      if (value === undefined || value === null || value === '') continue
      if (inheritsDefaults && value === inherited[key]) delete style[key]
      nextInherited[key] = value
    }
  }
  const css = styleToCss(style)
  const styleAttr = options.compact && css === '' ? '' : ` style="${escapeHtml(css)}"`
  const attributes = current.tag === 'img' && options.imageSource !== undefined
    ? { ...current.attrs, src: options.imageSource(current.attrs?.src) } : current.attrs
  const attrs = Object.entries(attributes ?? {})
    .filter(([key, value]) => value !== undefined && value !== null && (value !== '' || (key === 'alt' && current.tag === 'img')))
    .map(([key, value]) => ` ${key}="${escapeHtml(value)}"`)
    .join('')
  if (current.tag === 'img') return `<img${attrs}${styleAttr}>`
  const children = current.children.map(child => serializeNode(child, options, nextInherited)).join('')
  return `<${current.tag}${attrs}${styleAttr}>${children}</${current.tag}>`
}

/**
 * Convert the node tree to React elements for the live preview.
 * @param {any[]} nodes render tree.
 * @param {Function} h React.createElement.
 * @returns {any[]} React children.
 */
export function nodesToReact(nodes, h, decorate, imageSource = safeImageSource, imagePlaceholder) {
  const render = (list, parentIndex) => list.map((current, index) => {
    if (typeof current === 'string') return current
    if (current === null || current === undefined) return null
    const props = { key: index, ...(current.attrs ?? {}), style: reactStyle(articleNodeStyle(current, imageSource)) }
    const sourceIndex = current.sourceIndex ?? parentIndex
    let element
    if (current.tag === 'img') {
      const source = imageSource(props.src)
      element = (!source && imagePlaceholder?.(props, sourceIndex))
        || h('img', { ...props, src: source || undefined, loading: 'lazy', decoding: 'async' })
    } else element = h(current.tag, props, ...render(current.children, sourceIndex))
    return Number.isInteger(current.sourceIndex) && decorate !== undefined ? decorate(element, current.sourceIndex) : element
  })
  return render(nodes, undefined)
}

function reactStyle(style) {
  const out = {}
  for (const [key, value] of Object.entries(style ?? {})) {
    if (value === undefined || value === null || value === '') continue
    out[key] = value
  }
  return out
}

/**
 * Convert a camelCase style object into a CSS declaration list.
 * @param {object} style style object.
 * @returns {string} `a:b;c:d` text.
 */
export function styleToCss(style) {
  const parts = []
  for (const [key, value] of Object.entries(style ?? {})) {
    if (value === undefined || value === null || value === '') continue
    const prop = key.replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)
    const rendered = typeof value === 'number' && !UNITLESS.has(key) ? `${value}px` : String(value)
    parts.push(`${prop}:${rendered}`)
  }
  return parts.join(';')
}

/** HTML-escape text content and attribute values. */
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Collect base64 image sources from a render tree so the Host can upload them
 * to the WeChat CDN and rewrite each one to the returned URL.
 * @param {any[]} nodes render tree.
 * @returns {string[]} data URLs in document order.
 */
export function collectDataImages(nodes) {
  return collectArticleImages(nodes).filter(src => src.startsWith('data:image/'))
}

export function isWechatImage(source) {
  try {
    return ['mmbiz.qpic.cn', 'mmbiz.qlogo.cn', 'wx.qlogo.cn'].includes(new URL(source).hostname)
  } catch { return false }
}

export function collectRemoteImages(nodes) {
  return collectArticleImages(nodes).filter(src => /^https?:\/\//i.test(src) && !isWechatImage(src))
}

export function collectArticleImages(nodes) {
  const found = new Set()
  const walk = list => {
    for (const current of list) {
      if (typeof current === 'string' || !current) continue
      if (current.tag === 'img') {
        found.add(current.attrs?.src || '')
      }
      if (current.artworkBackground) found.add(current.artworkBackground.src)
      walk(current.children ?? [])
    }
  }
  walk(nodes)
  return [...found]
}

/** The draft API measures the serialized HTML, including tags and styles. */
export function measureDraftHtml(html) {
  let characters = 0
  for (const _character of html) characters += 1
  const bytes = new TextEncoder().encode(html).length
  return { characters, bytes, tooLarge: characters >= 20000 || bytes >= 1024 * 1024 }
}

/** Lower bound and a typical CDN estimate, before making any upload request. */
export function estimateWechatDraft(nodes) {
  const count = imageSource => measureDraftHtml(serializeNodes(nodes, { compact: true, imageSource }))
  const minimum = count(src => isWechatImage(src) ? src : '')
  const estimate = count(src => !src || isWechatImage(src) ? src : `https://mmbiz.qpic.cn/mmbiz_jpg/${'0'.repeat(120)}/0`)
  return { minimum, estimate }
}

/**
 * Replace data URL image sources in place with the URLs returned by the Host.
 * @param {any[]} nodes render tree (mutated).
 * @param {Map<string, string>} mapping data URL to CDN URL.
 */
export function rewriteImageSources(nodes, mapping) {
  const walk = list => {
    for (const current of list) {
      if (typeof current === 'string' || !current) continue
      if (current.tag === 'img') {
        const src = current.attrs?.src
        if (typeof src === 'string' && mapping.has(src)) current.attrs.src = mapping.get(src)
      }
      if (mapping.has(current.artworkBackground?.src)) {
        current.artworkBackground.src = mapping.get(current.artworkBackground.src)
      }
      walk(current.children ?? [])
    }
  }
  walk(nodes)
}

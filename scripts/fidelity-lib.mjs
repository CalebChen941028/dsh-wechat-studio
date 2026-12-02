/**
 * Pure helpers for the optional real-account fidelity check.
 *
 * Keeping HTML generation and comparison out of the network script lets the
 * suite run locally in dry-run mode and lets tests simulate a sanitizer that
 * drops SVG or background images.
 */
import { createHash } from 'node:crypto'
import { JSDOM } from 'jsdom'
import { parseArticle, composeDesign } from '../src/engine.mjs'
import { editorialArtwork } from '../src/artwork.mjs'
import { THEMES } from '../src/themes.mjs'
import { buildArticle, isWechatImage, serializeNodes } from '../src/render.mjs'

/** Small sample used when WX_FIDELITY_ALL is not set. */
export const LEAN_THEMES = [
  ['column', 'essay'],
  ['ink', 'index'],
  ['pine', 'clean'],
  ['magazine', 'cover'],
]

/** @param {boolean} all include every theme variant. */
export function fidelitySuite(all = false) {
  if (!all) return LEAN_THEMES.map(pair => [...pair])
  return THEMES.flatMap(theme => theme.variants.map(variant => [theme.id, variant.id]))
}

function stampNow() {
  return new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)
}

/** WeChat rewrites the final size segment when saving a draft. */
function wechatArtworkId(url) {
  const match = /^\/((?:sz_)?mmbiz_[a-z0-9]+)\/([^/]+)\/\d+$/.exec(url.pathname)
  return match ? `${match[1]}/${match[2]}` : null
}

/** Build the Markdown fixture rendered for one theme variant. */
export function themeHtml(themeId, variantId, imageUrl, stamp = stampNow()) {
  const text = `# 回归测试标题 ${stamp}\n\n开头段落，用来检查正文字体与行高是否保留。\n\n## 第一节\n\n这是第二节之前的正文，包含**加粗**与==高亮==。\n\n> 一句引文，检查引用样式是否保留。\n\n- 列表第一项\n- 列表第二项\n\n![测试配图](${imageUrl})\n\n## 第二节\n\n结尾段落，检查分割线与段落间距。`
  const parsed = parseArticle(text)
  const design = composeDesign({ themeId, variantId, overrides: {} })
  return serializeNodes(buildArticle({
    blocks: parsed.blocks,
    design,
    meta: { title: `回归测试标题 ${stamp}`, author: 'DSH', date: stamp.slice(0, 8), readingMinutes: 1 },
  }).nodes)
}

export const COMPOSITION_CASES = ['illustrated-poster', 'magazine-cover', 'diptych', 'photo-grid', 'data-table', 'article-artwork', 'article-artwork-inline']

export function compositionFixture(name, imageUrl) {
  const imageRows = count => Array.from({ length: count }, (_, index) => `![配图 ${index + 1}](${imageUrl})`).join('\n\n')
  let markdown = '# 夜读花园\n\n## 借一页书给晚风\n\n沿着花园小径走到阅览室。把未读完的一页夹上书签，留待下次。'
  let blueprint
  if (name === 'illustrated-poster') {
    blueprint = { cover: { enabled: true, style: 'poster', image: 'none', artwork: editorialArtwork('writing', { accent: '#38564D' }) },
      components: [{ start: 2, layout: 'stack', style: { fill: 'soft', edge: 'left', padding: 14 } }] }
    markdown += '\n\n## 时间和地点\n\n| 环节 | 地点 |\n| --- | --- |\n| 阅读 | 阅览室 |\n| 交流 | 庭院 |'
  } else if (name === 'magazine-cover') {
    blueprint = { cover: { enabled: true, style: 'magazine', image: 'first' } }
    markdown += '\n\n' + imageRows(1)
  } else if (name === 'diptych' || name === 'photo-grid') {
    const count = name === 'diptych' ? 2 : 4
    blueprint = { components: [{ start: 3, end: 2 + count, layout: 'columns', style: { gap: 9 } }] }
    markdown += '\n\n' + imageRows(count)
  } else if (name === 'article-artwork' || name === 'article-artwork-inline') {
    const artwork = { aspect: 'wide', background: '#D8E4DB', texture: { kind: 'fibers', amount: 0.25 } }
    const line = { aspect: 'strip', background: 'transparent', grain: false,
      layers: [{ type: 'curve', color: '#38564D', points: [[12, 60], [35, 15], [65, 85], [88, 42]], weight: 0.26 }] }
    blueprint = {
      artwork: { page: { artwork, repeat: true }, divider: { artwork: line, width: 56 } },
      components: [{ start: 2, layout: 'stack', artwork: { ...artwork, background: '#F3DDB6' }, artworkPlacement: 'background' }],
    }
    markdown += '\n\n---\n\n沿原路返回庭院。'
  } else {
    markdown += '\n\n## 记录表\n\n| 项目 | 记录 |\n| --- | ---: |\n| 阅读组 | 12 |\n| 交流组 | 8 |\n\n' + `![记录图｜来源：活动登记表](${imageUrl})`
  }
  const custom = { name: '夜读花园', palette: { bg: '#FCF6EA', accent: '#214940', card: '#EEE4D3', text: '#202B26' },
    type: { titleFont: 'serif', titleWeight: 700, titleSize: 35 }, options: {
      showFooter: false, artworkAsImages: name === 'article-artwork-inline',
    }, blueprint }
  return { markdown, custom, nodes: buildArticle({ blocks: parseArticle(markdown).blocks, design: composeDesign({ custom }) }).nodes }
}

export function compareCompositionHtml(name, original, returned) {
  const inspect = value => {
    const view = new JSDOM(value).window
    const body = view.document.body
    const images = [...body.querySelectorAll('img')]
    const styled = [...body.querySelectorAll('[style]')]
    const imageBackgrounds = styled.flatMap(node => {
      const style = node.style
      const asset = /^url\(\s*["']?(.*?)["']?\s*\)$/.exec(style.backgroundImage)?.[1]
      if (!asset) return []
      const position = style.backgroundPosition.replace(/\b(left|top|center|right|bottom)\b/g, point => ({
        left: '0%', top: '0%', center: '50%', right: '100%', bottom: '100%',
      })[point])
      const rawRepeat = (style.backgroundRepeat || /(?:^|;)\s*background-repeat\s*:\s*([^;]+)/i.exec(node.getAttribute('style'))?.[1] || '')
        .trim().replace(/\s+/g, ' ')
      const repeat = { 'no-repeat repeat': 'repeat-y', 'repeat no-repeat': 'repeat-x' }[rawRepeat] ?? rawRepeat
      return [{ asset, position, repeat, area: node.textContent.replace(/\s+/g, ''),
        size: style.backgroundSize.replace(/ auto$/, '') }]
    })
    const checks = {
      images: images.map(node => [node.getAttribute('src'), node.getAttribute('data-src')].filter(Boolean)),
      imageBackgrounds,
      columns: styled.filter(node => node.style.display === 'inline-block' && node.style.width.endsWith('%')).length,
      rows: body.querySelectorAll('table tr').length,
      text: body.textContent.replace(/\s+/g, ''),
    }
    view.close()
    return checks
  }
  const base = compareHtml(name, original, returned)
  const source = inspect(original)
  const destination = inspect(returned)
  const expected = {
    'illustrated-poster': [1, 0, 3, 0], 'magazine-cover': [1, 0, 0, 0], 'diptych': [2, 2, 0, 0],
    'photo-grid': [4, 4, 0, 0], 'data-table': [1, 0, 3, 0], 'article-artwork': [1, 0, 0, 2], 'article-artwork-inline': [3, 0, 0, 0],
  }[name]
  const matchAsset = (originalUrl, nextUrl) => {
    if (originalUrl === nextUrl) return true
    try {
      const from = new URL(originalUrl, 'https://mp.weixin.qq.com')
      const to = new URL(nextUrl, 'https://mp.weixin.qq.com')
      if (isWechatImage(from.href) && isWechatImage(to.href)) {
        const identity = wechatArtworkId(from)
        return from.pathname === to.pathname || (identity !== null && identity === wechatArtworkId(to))
      }
      return from.href === to.href
    } catch { return false }
  }
  const asCount = [source.images.length, source.columns, source.rows, source.imageBackgrounds.length]
  const imageCountKept = source.images.length === destination.images.length
  const imageBackgroundsKept = source.imageBackgrounds.length === destination.imageBackgrounds.length
  const backgroundAssetsKept = imageBackgroundsKept && source.imageBackgrounds.every((before, index) =>
    matchAsset(before.asset, destination.imageBackgrounds[index].asset))
  const backgroundPlacementKept = imageBackgroundsKept && source.imageBackgrounds.every((before, index) => {
    const after = destination.imageBackgrounds[index]
    return ['area', 'size', 'position', 'repeat'].every(key => before[key] === after[key])
  })
  const checks = {
    fixtureIntact: expected === undefined || expected.every((count, index) => count === asCount[index]),
    imageCountKept,
    inlineImageAssetsKept: imageCountKept && source.images.every((sources, index) => sources.some(value =>
      destination.images[index].some(next => matchAsset(value, next)))),
    columnsKept: source.columns === destination.columns,
    tableRowsKept: source.rows === destination.rows, articleTextKept: source.text === destination.text,
    imageBackgroundsKept, backgroundAssetsKept, backgroundPlacementKept,
  }
  return { ...base, ...checks, imageBackgroundCount: destination.imageBackgrounds.length, inlineImageCount: destination.images.length,
    ok: base.ok && Object.values(checks).every(Boolean) }
}

/**
 * Compare the renderer output with the HTML returned by WeChat.
 *
 * A theme is only faithful when the features present in the source survive:
 * SVG ornaments and background-image patterns are now part of the default
 * new-theme look, so they are hard failures rather than report-only flags.
 * @returns {object} checks and a final `ok` verdict.
 */
export function compareHtml(theme, original, returned) {
  const source = String(original ?? '')
  const result = String(returned ?? '')
  const requires = {
    background: /background/i.test(source),
    backgroundImage: /background-image\s*:/i.test(source),
    fontFamily: /font-family/i.test(source),
    section: /<section/i.test(source),
    image: /<img/i.test(source),
    svg: /<svg[\s>]/i.test(source),
  }
  const checks = {
    lengthRatio: source.length === 0 ? 0 : result.length / source.length,
    hasBackground: /background/i.test(result),
    hasBackgroundImage: /background-image\s*:/i.test(result),
    hasFontFamily: /font-family/i.test(result),
    hasSection: /<section/i.test(result),
    hasImage: /<img/i.test(result),
    svgDropped: requires.svg && !/<svg[\s>]/i.test(result),
    backgroundImageDropped: requires.backgroundImage && !/background-image\s*:/i.test(result),
    scriptFree: !/<script/i.test(result),
    sameHash: createHash('sha1').update(source).digest('hex') === createHash('sha1').update(result).digest('hex'),
  }
  const ok = checks.scriptFree
    && checks.lengthRatio > 0.8
    && checks.lengthRatio < 1.25
    && (!requires.background || checks.hasBackground)
    && (!requires.fontFamily || checks.hasFontFamily)
    && (!requires.section || checks.hasSection)
    && (!requires.image || checks.hasImage)
    && !checks.svgDropped
    && !checks.backgroundImageDropped
  return { theme, ...checks, requires, ok }
}

/** Shape the machine-readable report written by the network script. */
export function summarizeFidelity(report, suite, generatedAt = new Date().toISOString()) {
  return { generatedAt, suite, ok: report.every(item => item.ok), report }
}

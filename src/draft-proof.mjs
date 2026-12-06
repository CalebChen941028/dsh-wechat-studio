import { isWechatImage } from './render.mjs'
import { hashBlock } from './engine.mjs'

const draftProofText = value => String(value ?? '').normalize('NFC').replace(/[\s\u200B]+/gu, '')
export const DRAFT_COVER_SAMPLE_WIDTH = 24
export const DRAFT_COVER_SAMPLE_HEIGHT = 10
const DRAFT_COVER_SAMPLE_SIZE = DRAFT_COVER_SAMPLE_WIDTH * DRAFT_COVER_SAMPLE_HEIGHT

export function encodeDraftCoverSample(pixels) {
  let colors = ''
  for (let i = 0; i < pixels.length; i += 4) colors += String.fromCharCode(pixels[i], pixels[i + 1], pixels[i + 2])
  return btoa(colors)
}

function compareCoverSamples(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string') return false
  try {
    const a = atob(expected)
    const b = atob(actual)
    if (a.length !== DRAFT_COVER_SAMPLE_SIZE * 3 || a.length !== b.length) return false
    let difference = 0
    let patches = 0
    for (let i = 0; i < a.length; i += 3) {
      const red = Math.abs(a.charCodeAt(i) - b.charCodeAt(i))
      const green = Math.abs(a.charCodeAt(i + 1) - b.charCodeAt(i + 1))
      const blue = Math.abs(a.charCodeAt(i + 2) - b.charCodeAt(i + 2))
      difference += red + green + blue
      if (Math.max(red, green, blue) > 26) patches++
    }
    return difference <= a.length * 5 && patches <= DRAFT_COVER_SAMPLE_SIZE * 0.08
  } catch { return false }
}

// Parse in a detached template so the returned markup is never mounted.
export function inspectDraftHtml(html, owner = document) {
  const template = owner.createElement('template')
  template.innerHTML = String(html ?? '')
  const body = template.content
  for (const node of body.querySelectorAll('script, style, template, noscript')) node.remove()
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
    return [{ asset, position, repeat, area: draftProofText(node.textContent), size: style.backgroundSize.replace(/ auto$/, '') }]
  })
  return {
    images: [...body.querySelectorAll('img')].map(node => [node.getAttribute('src'), node.getAttribute('data-src')].filter(Boolean)),
    imageBackgrounds,
    columns: styled.filter(node => node.style.display === 'inline-block' && node.style.width.endsWith('%')).length,
    rows: body.querySelectorAll('table tr').length,
    text: draftProofText(body.textContent),
  }
}

// The final segment of a WeChat CDN image is its requested size.
function draftArtifactId(url) {
  const match = /^\/((?:sz_)?mmbiz_[a-z0-9]+)\/([^/]+)\/\d+$/.exec(url.pathname)
  return match ? `${match[1]}/${match[2]}` : null
}

function sameDraftImage(originalUrl, nextUrl) {
  if (originalUrl === nextUrl) return true
  try {
    const from = new URL(originalUrl, 'https://mp.weixin.qq.com')
    const to = new URL(nextUrl, 'https://mp.weixin.qq.com')
    if (isWechatImage(from.href) && isWechatImage(to.href)) {
      const id = draftArtifactId(from)
      return from.pathname === to.pathname || (id !== null && id === draftArtifactId(to))
    }
    return from.href === to.href
  } catch { return false }
}

export function compareDraftParts(source, destination) {
  const imageCountKept = source.images.length === destination.images.length
  const imageBackgroundsKept = source.imageBackgrounds.length === destination.imageBackgrounds.length
  return {
    imageCountKept,
    inlineImageAssetsKept: imageCountKept && source.images.every((sources, index) => sources.some(value =>
      destination.images[index].some(next => sameDraftImage(value, next)))),
    columnsKept: source.columns === destination.columns,
    tableRowsKept: source.rows === destination.rows,
    articleTextKept: source.text === destination.text,
    imageBackgroundsKept,
    backgroundAssetsKept: imageBackgroundsKept && source.imageBackgrounds.every((before, index) =>
      sameDraftImage(before.asset, destination.imageBackgrounds[index].asset)),
    backgroundPlacementKept: imageBackgroundsKept && source.imageBackgrounds.every((before, index) => {
      const after = destination.imageBackgrounds[index]
      return ['area', 'size', 'position', 'repeat'].every(key => before[key] === after[key])
    }),
  }
}

const draftMetaText = (value, maximum) => Array.from(String(value ?? '').trim()).slice(0, maximum).join('').trimEnd().normalize('NFC')

function draftMetadata(article) {
  return {
    author: draftMetaText(article.author, 8), digest: draftMetaText(article.digest, 120),
    source: String(article.contentSourceUrl ?? '').trim(),
    comments: article.needOpenComment === true ? (article.onlyFansCanComment === true ? 'fans' : 'open') : 'closed',
  }
}

/** Compare two reads from WeChat, including markup that the submission comparison ignores. */
export function fingerprintWechatDraft(items) {
  return items.map(item => hashBlock(JSON.stringify([
    item.title, item.content, item.thumbMediaId || (isWechatImage(item.thumbUrl) ? item.thumbUrl : ''), draftMetadata(item),
  ]))).join('.')
}

/** Keep only the fields checked by readback, without the submitted HTML. */
export function createDraftProof(submitted, owner = document) {
  return {
    version: 1,
    articles: submitted.map(article => ({
      // The same 64 code-point truncation as the draft service.
      title: draftMetaText(article.title, 64),
      thumbMediaId: article.thumbMediaId.trim(),
      ...(isWechatImage(article.thumbUrl) ? { thumbUrl: article.thumbUrl } : {}),
      ...(typeof article.thumbSample === 'string' ? { thumbSample: article.thumbSample } : {}),
      parts: inspectDraftHtml(article.content, owner),
      metadata: draftMetadata(article),
    })),
  }
}

export function compareDraftProof(proof, returned, owner = document) {
  const articles = proof.articles.map((before, index) => {
    const { title } = before
    const after = returned[index]
    if (after == null) return { title, issues: ['missing'] }
    const returnedParts = inspectDraftHtml(after.content, owner)
    const checks = compareDraftParts(before.parts, returnedParts)
    const issues = []
    if (title.normalize('NFC') !== String(after.title ?? '').trim().normalize('NFC')) issues.push('title')
    if (!checks.articleTextKept) issues.push('text')
    if (!checks.inlineImageAssetsKept) issues.push('images')
    if (!checks.backgroundAssetsKept) issues.push('backgrounds')
    else if (!checks.backgroundPlacementKept) issues.push('placement')
    if (!checks.columnsKept || !checks.tableRowsKept) issues.push('structure')
    let coverCheck = before.thumbMediaId ? 'material' : 'none'
    if (before.thumbMediaId !== after.thumbMediaId) {
      // WeChat sometimes returns only a resized or re-encoded thumbnail URL.
      const fallback = !after.thumbMediaId && isWechatImage(after.thumbUrl)
      const sameUrl = fallback && isWechatImage(before.thumbUrl) && sameDraftImage(before.thumbUrl, after.thumbUrl)
      if (sameUrl) coverCheck = 'url'
      else if (fallback && compareCoverSamples(before.thumbSample, after.thumbSample)) coverCheck = 'crop'
      else {
        const unverified = !after.thumbMediaId && before.thumbSample && !after.thumbSample
        coverCheck = unverified ? 'unverified' : 'changed'
        issues.push(unverified ? 'cover-unverified' : 'cover')
      }
    }
    if (before.metadata) {
      const metadata = draftMetadata(after)
      for (const key of ['author', 'digest', 'source', 'comments']) if (before.metadata[key] !== metadata[key]) issues.push(key)
    }
    return { title, issues, coverCheck,
      images: { expected: before.parts.images.length, returned: returnedParts.images.length },
      backgrounds: { expected: before.parts.imageBackgrounds.length, returned: returnedParts.imageBackgrounds.length },
    }
  })
  return { expectedCount: articles.length, returnedCount: returned.length, articles,
    ok: articles.length === returned.length && articles.every(item => item.issues.length === 0) }
}

/** Compare the payload sent to the draft API with its returned articles. */
export function compareSavedDraft(submitted, returned, owner = document) {
  return compareDraftProof(createDraftProof(submitted, owner), returned, owner)
}

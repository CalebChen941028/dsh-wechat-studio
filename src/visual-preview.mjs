import { callHost, loadImage } from './bridge.mjs'
import { composeDesign, measure, parseArticle } from './engine.mjs'
import { collectArticleImages, buildArticle, rewriteImageSources, serializeNodes } from './render.mjs'

const VISUAL_PAGE_WIDTH = 375
const VISUAL_PAGE_HEIGHT = 680
const VISUAL_MARGIN = 12
const VISUAL_SHEET_FOOTER = 60

/** Capture the actual rendered article at phone width, without workbench chrome. */
export async function makeVisualAuditSheet(doc, candidate, resolveImage, { date, signal } = {}) {
  const design = composeDesign(candidate.design)
  const source = candidate.text ?? doc.text
  const parsed = parseArticle(source)
  const meta = { ...doc.meta, ...candidate.meta }
  const tree = buildArticle({ blocks: parsed.blocks, design, resolveImage,
    meta: { title: meta.title, author: meta.author, date, readingMinutes: measure(parsed.blocks, source).readingMinutes } })
  const remote = collectArticleImages(tree.nodes).filter(url => /^https?:\/\//i.test(url))
  const images = new Map()
  for (let i = 0; i < remote.length; i += 4) {
    signal?.throwIfAborted()
    for (const [url, dataUrl] of await Promise.all(remote.slice(i, i + 4).map(async url => {
      const value = await callHost('fetchRemoteImage', { url }, { timeoutMs: 20000, signal })
      return [url, value.dataUrl]
    }))) images.set(url, dataUrl)
  }
  rewriteImageSources(tree.nodes, images)
  const sources = collectArticleImages(tree.nodes)
  if (sources.some(url => !/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(url))) {
    throw new Error('有图片无法载入审计图。请先在预览里检查配图。')
  }

  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-10000px;top:0;visibility:hidden;pointer-events:none;'
  const frame = document.createElement('div')
  frame.style.cssText = `width:${VISUAL_PAGE_WIDTH}px;overflow:hidden;background:${design.colors.bg};`
  frame.innerHTML = serializeNodes(tree.nodes)
  host.setAttribute('aria-hidden', 'true')
  host.append(frame)
  document.body.append(host)
  try {
    await Promise.all([...frame.querySelectorAll('img')].map(async node => {
      node.loading = 'eager'
      if (typeof node.decode === 'function') await node.decode()
    }))
    signal?.throwIfAborted()
    const total = Math.ceil(frame.getBoundingClientRect().height)
    if (total < 1) throw new Error('预览还未排好，无法生成审计图。')
    const pageCount = total <= VISUAL_PAGE_HEIGHT * 2 ? 1 : 3
    const height = pageCount === 1 ? total : Math.min(VISUAL_PAGE_HEIGHT, Math.ceil(total / pageCount))
    const offsets = total <= VISUAL_PAGE_HEIGHT * 3
      ? Array.from({ length: pageCount }, (_, index) => index * height)
      : [0, Math.round((total - height) / 2), total - height]
    const html = new XMLSerializer().serializeToString(frame)
    const canvas = document.createElement('canvas')
    canvas.width = offsets.length * (VISUAL_PAGE_WIDTH + VISUAL_MARGIN) + VISUAL_MARGIN
    canvas.height = height + VISUAL_SHEET_FOOTER + VISUAL_MARGIN
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('当前环境无法绘制审计图。')
    ctx.fillStyle = '#ECEFEF'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'
    const random = globalThis.crypto.getRandomValues(new Uint8Array(4))
    const code = Array.from(random, byte => alphabet[byte % alphabet.length]).join('')
    ctx.fillStyle = '#132C2B'
    ctx.font = 'bold 42px monospace'
    ctx.fillText(code, VISUAL_MARGIN + 88, height + 54)
    ctx.font = '600 16px sans-serif'
    ctx.fillText('审计码', VISUAL_MARGIN + 6, height + 50)
    for (const [index, offset] of offsets.entries()) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${VISUAL_PAGE_WIDTH}" height="${height}"><foreignObject x="0" y="${-offset}" width="${VISUAL_PAGE_WIDTH}" height="${total}">${html}</foreignObject></svg>`
      const page = await loadImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`)
      signal?.throwIfAborted()
      ctx.drawImage(page, VISUAL_MARGIN + index * (VISUAL_PAGE_WIDTH + VISUAL_MARGIN), VISUAL_MARGIN)
    }
    const pixels = ctx.getImageData(VISUAL_MARGIN, VISUAL_MARGIN, VISUAL_PAGE_WIDTH, height).data
    let detail = 0
    for (let i = 4; i < pixels.length && detail < 40; i += 4) {
      if (Math.max(Math.abs(pixels[i] - pixels[0]), Math.abs(pixels[i + 1] - pixels[1]), Math.abs(pixels[i + 2] - pixels[2])) >= 40) detail++
    }
    if (detail < 40) throw new Error('预览截图没有绘出文章，请刷新工作台后重试。')
    return { code, dataUrl: canvas.toDataURL('image/jpeg', 0.86) }
  } finally {
    host.remove()
  }
}

import { unzlibSync, zlibSync } from 'fflate'

/** Shared raster output for model-designed illustrations. Coordinates are on a 0–100 canvas. */
const ARTWORK_HEX = /^#[0-9a-f]{6}$/i
const ARTWORK_RATIOS = { strip: 6, wide: 2.35, landscape: 1.6, square: 1, portrait: 0.8 }
const ARTWORK_TEXTURES = ['paper', 'grain', 'fibers', 'halftone', 'wash']
const ARTWORK_CACHE = new Map()
export const MAX_ARTWORK_IMAGE_EDGE = 480
const MAX_ARTWORK_IMAGE_BYTES = 144000

function artworkBase64(bytes) {
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192))
  return btoa(binary)
}

function validArtworkImageSize(width, height) {
  return [width, height].every(edge => Number.isInteger(edge) && edge >= 1 && edge <= MAX_ARTWORK_IMAGE_EDGE)
}

export function encodeArtworkImage({ width, height, data }, alt = '') {
  if (!validArtworkImageSize(width, height) || data.length !== width * height * 4) return null
  const deltas = new Uint8Array(data.length)
  const stride = width * 4
  for (let index = 0; index < deltas.length; index += 1) {
    deltas[index] = index % stride < 4 ? data[index] : data[index] - data[index - 4]
  }
  const compressed = zlibSync(deltas, { level: 6 })
  return compressed.length <= MAX_ARTWORK_IMAGE_BYTES
    ? { raster: { width, height, data: artworkBase64(compressed) }, alt } : null
}

function normalizeArtworkImage(raster) {
  if (!validArtworkImageSize(raster?.width, raster?.height)) return null
  const { width, height, data } = raster
  return typeof data === 'string' && data.length <= MAX_ARTWORK_IMAGE_BYTES * 4 / 3 && /^[A-Za-z0-9+/]+={0,2}$/.test(data)
    ? { width, height, data } : null
}

function artworkNumber(value, fallback, min, max) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback
}

function artworkPoints(value, min, max) {
  if (!Array.isArray(value) || value.length < min) return []
  return value.slice(0, max).filter(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite))
    .map(point => point.map(coordinate => artworkNumber(coordinate, 0, -50, 150)))
}

export function normalizeArtwork(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null
  const alt = typeof raw.alt === 'string' ? raw.alt.replace(/\s+/g, ' ').trim().slice(0, 88) : ''
  const raster = normalizeArtworkImage(raw.raster)
  if (raster !== null) return { raster, alt }
  const gradient = normalizeArtworkGradient(raw.gradient)
  const textureInput = typeof raw.texture === 'string' ? { kind: raw.texture } : raw.texture
  const texture = ARTWORK_TEXTURES.includes(textureInput?.kind)
    ? { kind: textureInput.kind, amount: artworkNumber(textureInput.amount, 0.4, 0, 1) } : undefined
  const layers = []
  for (const layer of Array.isArray(raw.layers) ? raw.layers.slice(0, 28) : []) {
    if (typeof layer?.color !== 'string' || !ARTWORK_HEX.test(layer.color)) continue
    const { type, color } = layer
    const opacity = artworkNumber(layer.opacity, 1, 0, 1)
    const stroke = typeof layer.stroke === 'string' && ARTWORK_HEX.test(layer.stroke)
      ? { stroke: layer.stroke, strokeWidth: artworkNumber(layer.strokeWidth, 0.45, 0.15, 8) } : {}
    const appearance = { color, ...(opacity < 1 ? { opacity } : {}), ...stroke }
    if (type === 'ellipse' || type === 'rect') {
      const x = artworkNumber(layer.x, 50, -50, 150)
      const y = artworkNumber(layer.y, 50, -50, 150)
      const w = artworkNumber(layer.w, 30, 1, 180)
      const h = artworkNumber(layer.h, 30, 1, 180)
      const angle = artworkNumber(layer.angle, 0, -360, 360)
      layers.push({ type, ...appearance, x, y, w, h, angle, ...(layer.fill === false ? { fill: false } : {}) })
    } else if (type === 'polygon' || type === 'line' || type === 'curve') {
      const min = type === 'curve' ? 4 : type === 'polygon' ? 3 : 2
      const points = artworkPoints(layer.points, min, type === 'curve' ? 19 : 32)
      if (points.length < min || (type === 'curve' && (points.length - 1) % 3 !== 0)) continue
      const closed = type === 'polygon' || (type === 'curve' && layer.closed === true)
      layers.push({ type, ...appearance, points, closed, weight: artworkNumber(layer.weight, 1, 0.15, 8),
        ...(layer.fill === false ? { fill: false } : {}) })
    }
  }
  if (layers.length === 0 && gradient === undefined && texture === undefined) return null
  return {
    aspect: typeof raw.aspect === 'string' && Object.hasOwn(ARTWORK_RATIOS, raw.aspect) ? raw.aspect : 'landscape',
    background: raw.background === 'transparent' || (typeof raw.background === 'string' && ARTWORK_HEX.test(raw.background)) ? raw.background : '#F5EBD9',
    grain: raw.grain !== false,
    ...(gradient ? { gradient } : {}),
    ...(texture ? { texture } : {}),
    ...(Number.isFinite(raw.seed) ? { seed: Math.round(artworkNumber(raw.seed, 104729, 1, 2147483647)) } : {}),
    alt,
    layers,
  }
}

function normalizeArtworkGradient(raw) {
  if (!['linear', 'radial'].includes(raw?.type) || !Array.isArray(raw.stops)) return undefined
  const source = raw.stops.slice(0, 6)
  const stops = source.flatMap((stop, index) => typeof stop?.color === 'string' && ARTWORK_HEX.test(stop.color)
    ? [{ color: stop.color, at: artworkNumber(stop.at, index * 100 / (source.length - 1 || 1), 0, 100) }] : [])
    .sort((a, b) => a.at - b.at)
  if (stops.length < 2) return undefined
  return raw.type === 'linear'
    ? { type: 'linear', stops, angle: artworkNumber(raw.angle, 90, -360, 360) }
    : { type: 'radial', stops, x: artworkNumber(raw.x, 50, -50, 150), y: artworkNumber(raw.y, 50, -50, 150),
      radius: artworkNumber(raw.radius, 75, 8, 180) }
}

const ARTWORK_ALIGNS = ['left', 'center', 'right']

/** A decorative placement can share visual grammar with a cover or a component. */
export function normalizeArtworkPlacement(raw, page = false) {
  const artwork = normalizeArtwork(raw?.artwork)
  if (artwork === null) return null
  const positions = page ? ['background', 'before', 'after'] : ['before', 'after', 'left', 'right', 'background']
  const position = positions.includes(raw.position) ? raw.position : page ? 'background' : 'before'
  return {
    artwork, position,
    align: ARTWORK_ALIGNS.includes(raw.align) ? raw.align : 'center',
    width: Math.round(artworkNumber(raw.width, page ? 100 : position === 'background' ? 100 : 42, 8, 100)),
    ...(position === 'background' ? {
      strength: artworkNumber(raw.strength, page ? 0.24 : 0.38, 0.05, 0.7),
      edge: raw.edge === 'bottom' ? 'bottom' : raw.edge === 'center' ? 'center' : 'top',
      ...(page && raw.repeat === true ? { repeat: true } : {}),
    } : {}),
  }
}

export const ARTICLE_ARTWORK_SLOTS = ['page', 'title', 'headings', 'divider', 'end']

export function normalizeArticleArtwork(raw) {
  const placements = {}
  for (const key of ARTICLE_ARTWORK_SLOTS) {
    const placement = normalizeArtworkPlacement(raw?.[key], key === 'page')
    if (placement !== null) placements[key] = placement
  }
  return placements
}

/** Keep positions in the brief and leave uploaded pixels and filenames in the studio. */
export function designArtworkBrief(design, { compact = false } = {}) {
  const custom = design?.custom
  if (!custom?.blueprint) return design
  const art = artwork => {
    if (artwork?.raster) return { uploaded: true }
    if (!compact || !artwork) return artwork
    return { aspect: artwork.aspect, alt: artwork.alt, background: artwork.background }
  }
  const placement = item => ({ ...item, artwork: art(item.artwork) })
  const blueprint = { ...custom.blueprint }
  if (blueprint.cover?.artwork) blueprint.cover = placement(blueprint.cover)
  if (blueprint.artwork) blueprint.artwork = Object.fromEntries(Object.entries(blueprint.artwork).map(([key, item]) => [key, item ? placement(item) : item]))
  if (Array.isArray(blueprint.components)) blueprint.components = blueprint.components.map(item => item?.artwork ? placement(item) : item)
  return { ...design, custom: { ...custom, blueprint } }
}

export function describesArtwork(instruction) {
  return /插[画图]|(?:整页|页面)背景|背景(?:图|插画|上|换|画|为|改|加|淡)|底[图纹]|纸纹|纸张质感|纹理|章首|花纹|花边|图案|水彩|肌理|剪纸|版画|线稿|木刻|手绘|水墨|胶片颗粒|分隔(?:图|插画|装饰)|几何(?:图|形|装饰)|illustrat|watercolo[u]?r|line art|paper texture|background (?:image|art)|motif/i.test(instruction)
}

export function requestsOpeningArtwork(instruction = '') {
  const opening = /(?:开场|开头|题头|封面|首屏)(?:图|[^，、,.。；\n]{0,12}(?:主视觉|插[图画]|横幅|线描))|(?:插画|线描|线稿|水彩画)[^，、,.。；\n]{0,18}(?:放在|置于|用作|作)\s*(?:开场|开头|封面|首屏)|(?:opening|cover|hero) (?:illustration|artwork)/i
  for (const phrase of instruction.split(/[。；;，,\n]/)) {
    if (!opening.test(phrase)) continue
    if (/(?:不要|不用|无需|不加|去掉|删掉|删除|移除|取消|关闭|隐藏|不显示).{0,32}(?:开场|开头|题头|封面|首屏|标题插[图画])|(?:remove|skip|hide|disable|without|no) (?:the )?(?:opening|cover|hero)/i.test(phrase)) continue
    return true
  }
  return false
}

export function openingCoverVisibility(instruction) {
  const field = /\b(?:blueprint\.)?cover\.enabled\s*[:=]\s*(true|false)\b/i.exec(instruction)
  if (field) return field[1].toLowerCase() === 'true'
  const chinese = /(?:^|[，。！？；、：,.!?;:\n])\s*(?:请\s*)?(关闭|隐藏|取消|移除|去掉|启用|显示|恢复(?:显示)?)\s*(?:额外(?:的)?\s*)?(?:文章开篇|开篇|正文(?:开篇)?|海报)封面/.exec(instruction)
  if (chinese) return /^(?:启用|显示|恢复)/.test(chinese[1])
  const english = /(?:^|[,.!?;:\n])\s*(?:please\s+)?(disable|hide|remove|enable|show|restore)\s+(?:the\s+)?(?:opening|hero|poster)\s+cover\b/i.exec(instruction)
  return english ? /^(?:enable|show|restore)$/i.test(english[1]) : null
}

export function isLayoutInstruction(instruction) {
  const request = instruction.replace(/(?:不(?:要|用|必)?|别|无需)(?:再)?(?:改写|改动|修改|更改|重写|改)(?:正文|文案|内容)|保留(?:原文|正文|文案)|keep (?:the )?(?:copy|text) unchanged/gi, '')
  const editsCopy = /改写|润色|重写|扩写|精简|缩写|摘要改|删(?:掉|减|除)(?:正文|文案|段落|小节)|改(?:一下|短|长)(?:标题|文案|正文)|标题改(?:短|长|为|成)|rewrite|shorten|summari[sz]e/i.test(request)
  return !editsCopy && (openingCoverVisibility(request) !== null || describesArtwork(request) || /排版|版式|版面|装饰|字号|配色|字体|行距|留白|海报|画册|杂志(?:感|风|版式)|layout|typography|decorat/i.test(request))
}

function artworkShape(layer) {
  if (layer.type === 'polygon' || layer.type === 'line') return layer.points
  if (layer.type === 'curve') {
    const points = [layer.points[0]]
    for (let index = 1; index < layer.points.length; index += 3) {
      const start = layer.points[index - 1]
      const [a, b, end] = layer.points.slice(index, index + 3)
      for (let step = 1; step <= 20; step += 1) {
        const t = step / 20
        const s = 1 - t
        points.push(start.map((value, axis) => s ** 3 * value + 3 * s * s * t * a[axis] + 3 * s * t * t * b[axis] + t ** 3 * end[axis]))
      }
    }
    return points
  }
  const corners = layer.type === 'rect' ? [[-1, -1], [1, -1], [1, 1], [-1, 1]]
    : Array.from({ length: 72 }, (_, i) => [Math.cos(i * Math.PI / 36), Math.sin(i * Math.PI / 36)])
  const radians = layer.angle * Math.PI / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return corners.map(([x, y]) => {
    const dx = x * layer.w / 2
    const dy = y * layer.h / 2
    return [layer.x + dx * cos - dy * sin, layer.y + dx * sin + dy * cos]
  })
}

function fillArtworkPolygon(pixels, width, height, points, color) {
  const from = Math.max(0, Math.floor(Math.min(...points.map(point => point[1]))))
  const to = Math.min(height, Math.ceil(Math.max(...points.map(point => point[1]))))
  for (let y = from; y < to; y += 1) {
    const scan = y + 0.5
    const edges = []
    for (let index = 0; index < points.length; index += 1) {
      const [x1, y1] = points[index]
      const [x2, y2] = points[(index + 1) % points.length]
      if ((y1 > scan) !== (y2 > scan)) edges.push(x1 + (scan - y1) * (x2 - x1) / (y2 - y1))
    }
    edges.sort((a, b) => a - b)
    for (let index = 0; index + 1 < edges.length; index += 2) {
      const left = Math.max(0, Math.ceil(edges[index] - 0.5))
      const right = Math.min(width, Math.ceil(edges[index + 1] - 0.5))
      if (left < right) pixels.fill(color, y * width + left, y * width + right)
    }
  }
}

function strokeArtworkPath(pixels, width, height, points, color, radius) {
  for (let index = 1; index < points.length; index += 1) {
    const [ax, ay] = points[index - 1]
    const [bx, by] = points[index]
    const dx = bx - ax
    const dy = by - ay
    const lengthSquared = dx * dx + dy * dy || 1
    const right = Math.min(width, Math.ceil(Math.max(ax, bx) + radius))
    const bottom = Math.min(height, Math.ceil(Math.max(ay, by) + radius))
    for (let y = Math.max(0, Math.floor(Math.min(ay, by) - radius)); y < bottom; y += 1) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx) - radius)); x < right; x += 1) {
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / lengthSquared))
        if ((x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= radius ** 2) pixels[y * width + x] = color
      }
    }
  }
}

const artworkPixel = color => 0xFF000000 | Number.parseInt(color.slice(1), 16)
const artworkByte = value => Math.round(Math.max(0, Math.min(255, value)))
const packArtworkPixel = (r, g, b, a) => (a << 24) | (r << 16) | (g << 8) | b

function mixArtworkPixels(base, paint, ratio, alpha = 255) {
  const channel = shift => {
    const start = (base >>> shift) & 255
    return Math.round(start + (((paint >>> shift) & 255) - start) * ratio)
  }
  return packArtworkPixel(channel(16), channel(8), channel(0), alpha)
}

function paintArtworkLayer(pixels, mask, width, height, points, color, opacity, radius) {
  if (opacity <= 0) return
  const target = opacity === 1 ? pixels : mask
  const value = opacity === 1 ? color : 1
  if (radius > 0) strokeArtworkPath(target, width, height, points, value, radius)
  else fillArtworkPolygon(target, width, height, points, value)
  if (target === pixels) return
  for (let index = 0; index < mask.length; index += 1) {
    if (mask[index] === 0) continue
    const pixel = pixels[index]
    const alpha = opacity + (1 - opacity) * (pixel >>> 24) / 255
    pixels[index] = mixArtworkPixels(pixel, color, opacity / alpha, Math.round(255 * alpha))
    mask[index] = 0
  }
}

function paintArtworkGradient(pixels, width, height, gradient) {
  const palette = new Uint32Array(513)
  const { stops } = gradient
  let cursor = 0
  for (let index = 0; index < palette.length; index += 1) {
    const percent = index * 100 / (palette.length - 1)
    while (cursor + 1 < stops.length - 1 && percent > stops[cursor + 1].at) cursor += 1
    const [a, b] = [stops[cursor], stops[cursor + 1]]
    const ratio = artworkNumber((percent - a.at) / Math.max(0.001, b.at - a.at), 0, 0, 1)
    palette[index] = mixArtworkPixels(artworkPixel(a.color), artworkPixel(b.color), ratio)
  }
  const angle = (gradient.angle ?? 0) * Math.PI / 180
  const dx = Math.cos(angle)
  const dy = Math.sin(angle)
  const length = Math.abs(dx) + Math.abs(dy)
  for (let y = 0; y < height; y += 1) {
    const vertical = y / height
    for (let x = 0; x < width; x += 1) {
      const horizontal = x / width
      const distance = gradient.type === 'linear'
        ? 0.5 + ((horizontal - 0.5) * dx + (vertical - 0.5) * dy) / length
        : Math.hypot(horizontal * 100 - gradient.x, vertical * 100 - gradient.y) / gradient.radius
      const index = Math.round(Math.max(0, Math.min(1, distance)) * (palette.length - 1))
      pixels[y * width + x] = palette[index]
    }
  }
}

function textureArtworkPixels(pixels, width, kind, amount, seed) {
  if (amount <= 0) return
  let random = seed
  for (let index = 0; index < pixels.length; index += 1) {
    const color = pixels[index]
    const alpha = color >>> 24
    if (alpha === 0) continue
    random ^= random << 13
    random ^= random >>> 17
    random ^= random << 5
    const sample = (random & 255) / 255 - 0.5
    const x = index % width
    const y = Math.floor(index / width)
    let shade
    switch (kind) {
      case 'grain':
        shade = sample * 57
        break
      case 'fibers':
        shade = sample * 10 + (x % 7 === 0 ? -23 : 0) + (y % 11 === 0 ? 14 : 0)
        break
      case 'halftone': {
        const radius = Math.hypot((x + y * 0.32) % 9 - 4.5, y % 8 - 4)
        shade = radius < 2 ? -44 : sample * 7
        break
      }
      case 'wash':
        shade = sample * 13 + 11 * Math.sin(x * 0.061 + y * 0.047) + 7 * Math.cos(x * 0.137 - y * 0.021)
        break
      default:
        shade = Math.abs(sample) > 0.41 ? sample * 56 : sample * 9
        break
    }
    shade *= amount
    pixels[index] = packArtworkPixel(artworkByte(((color >>> 16) & 255) + shade),
      artworkByte(((color >>> 8) & 255) + shade), artworkByte((color & 255) + shade), alpha)
  }
}

function rasterizeArtwork(art, width, height) {
  const pixels = new Uint32Array(width * height)
  if (art.gradient) paintArtworkGradient(pixels, width, height, art.gradient)
  else if (art.background !== 'transparent') pixels.fill(artworkPixel(art.background))
  const mask = new Uint8Array(pixels.length)
  for (const layer of art.layers) {
    const points = artworkShape(layer).map(([x, y]) => [x * width / 100, y * height / 100])
    const open = layer.type === 'line' || (layer.type === 'curve' && !layer.closed)
    const factor = width / 200
    if (layer.fill !== false) {
      paintArtworkLayer(pixels, mask, width, height, points, artworkPixel(layer.color),
        layer.opacity ?? 1, open ? Math.max(0.62, layer.weight * factor) : 0)
    }
    if (layer.stroke) {
      const path = open ? points : [...points, points[0]]
      paintArtworkLayer(pixels, mask, width, height, path, artworkPixel(layer.stroke),
        layer.opacity ?? 1, Math.max(0.62, layer.strokeWidth * factor))
    }
  }
  const texture = art.texture ?? (art.grain ? { kind: 'paper', amount: 0.34 } : null)
  if (texture !== null) textureArtworkPixels(pixels, width, texture.kind, texture.amount, art.seed ?? 104729 + art.layers.length)
  return pixels
}

function readArtworkImage(raster, width, height) {
  const stride = raster.width * 4
  const expected = stride * raster.height
  let bytes
  try {
    const compressed = Uint8Array.from(atob(raster.data), value => value.charCodeAt(0))
    bytes = unzlibSync(compressed, { out: new Uint8Array(expected + 1) })
  } catch { return null }
  if (bytes.length !== expected) return null
  for (let row = 0; row < expected; row += stride) {
    for (let index = row + 4; index < row + stride; index += 1) bytes[index] += bytes[index - 4]
  }
  const pixels = new Uint32Array(width * height)
  for (let y = 0; y < height; y += 1) {
    const row = Math.floor(y * raster.height / height) * stride
    for (let x = 0; x < width; x += 1) {
      const index = row + 4 * Math.floor(x * raster.width / width)
      pixels[y * width + x] = packArtworkPixel(bytes[index], bytes[index + 1], bytes[index + 2], bytes[index + 3])
    }
  }
  return pixels
}

function blendArtworkUnderlay(pixels, width, height, underlay) {
  const base = artworkPixel(underlay.color)
  for (let row = 0; row < height; row += 1) {
    const y = row / Math.max(1, height - 1)
    const distance = underlay.fade === 'top' ? y : underlay.fade === 'bottom' ? 1 - y
      : underlay.fade === 'both' ? Math.min(y, 1 - y) : 1
    const fade = Math.min(1, distance / 0.26)
    const strength = underlay.strength * fade * fade * (3 - 2 * fade)
    for (let index = row * width; index < (row + 1) * width; index += 1) {
      pixels[index] = mixArtworkPixels(base, pixels[index], (pixels[index] >>> 24) / 255 * strength)
    }
  }
}

function artworkChunk(type, payload) {
  const bytes = new Uint8Array(payload.length + 12)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, payload.length)
  bytes.set(Array.from(type, character => character.charCodeAt(0)), 4)
  bytes.set(payload, 8)
  let crc = -1
  for (let index = 4; index < bytes.length - 4; index += 1) {
    crc ^= bytes[index]
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0)
  }
  view.setUint32(bytes.length - 4, ~crc)
  return bytes
}

export function renderArtworkPng(artwork, options = {}) {
  const art = normalizeArtwork(artwork)
  if (art === null) return null
  const underlay = typeof options.underlay?.color === 'string' && ARTWORK_HEX.test(options.underlay.color)
    ? { color: options.underlay.color, strength: artworkNumber(options.underlay.strength, 0.25, 0, 1), fade: options.underlay.fade } : null
  const channels = underlay === null && (art.raster || (art.background === 'transparent' && !art.gradient)) ? 4 : 3
  const ratio = art.raster ? art.raster.width / art.raster.height : ARTWORK_RATIOS[art.aspect]
  // Keep the worst-case scanlines below the draft API's image limit.
  const width = Math.max(1, Math.min(Math.round(artworkNumber(options.width, 640, 64, 640)), art.raster?.width ?? 640,
    Math.floor(Math.sqrt(910000 / channels * ratio))))
  const height = Math.max(1, Math.round(width / ratio))
  const key = JSON.stringify([art, width, underlay])
  if (ARTWORK_CACHE.has(key)) return ARTWORK_CACHE.get(key)
  const pixels = art.raster ? readArtworkImage(art.raster, width, height) : rasterizeArtwork(art, width, height)
  if (pixels === null) return null
  if (underlay !== null) blendArtworkUnderlay(pixels, width, height, underlay)
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header.set([8, channels === 4 ? 6 : 2], 8)
  const stride = width * channels + 1
  const scanlines = new Uint8Array(stride * height)
  const shifts = channels === 4 ? [16, 8, 0, 24] : [16, 8, 0]
  for (let y = 0; y < height; y += 1) {
    let row = y * stride
    scanlines[row++] = 1 // Subtract the pixel on the left to compress smooth colour fields.
    let previous = 0
    for (let x = 0; x < width; x += 1) {
      const pixel = pixels[y * width + x]
      for (const shift of shifts) scanlines[row++] = ((pixel >>> shift) & 255) - ((previous >>> shift) & 255)
      previous = pixel
    }
  }
  const chunks = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), artworkChunk('IHDR', header),
    artworkChunk('IDAT', zlibSync(scanlines, { level: 5 })), artworkChunk('IEND', new Uint8Array())]
  const png = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.length, 0))
  let offset = 0
  for (const chunk of chunks) {
    png.set(chunk, offset)
    offset += chunk.length
  }
  const result = { dataUrl: `data:image/png;base64,${artworkBase64(png)}`, width, height, alt: art.alt }
  if (ARTWORK_CACHE.size >= 28) ARTWORK_CACHE.delete(ARTWORK_CACHE.keys().next().value)
  ARTWORK_CACHE.set(key, result)
  return result
}

/** A local illustration when a model supplies typography but omits the picture. */
export function editorialArtwork(topic, colors) {
  const accent = ARTWORK_HEX.test(colors?.accent) ? colors.accent : '#3C5A50'
  const ellipse = (x, y, w, h, angle, color) => ({ type: 'ellipse', x, y, w, h, angle, color })
  const polygon = (color, points) => ({ type: 'polygon', color, points })
  const curve = (color, points, closed = false, weight = 0.45) => ({ type: 'curve', color, points, closed, weight })
  const line = (color, points, weight = 0.35) => ({ type: 'line', color, points, weight })
  if (['academic', 'tech', 'finance', 'business'].includes(topic)) {
    return {
      aspect: 'landscape', background: '#EDE7DC', grain: true, alt: '由圆弧和透视色块构成的几何插画',
      layers: [
        ellipse(66, 48, 45, 72, 0, '#BD5E45'), ellipse(66, 48, 36, 58, 0, '#EDE7DC'),
        ellipse(66, 48, 23, 36, 0, accent),
        polygon('#172E31', [[0, 76], [37, 29], [47, 42], [26, 76], [72, 76], [82, 100], [0, 100]]),
        polygon(accent, [[27, 74], [47, 42], [56, 55], [41, 73]]),
        ...[24, 29, 34, 39].map(y => line('#A58F70', [[8, y], [24, y]], 0.34)),
        ...[18, 24, 30, 36].map(x => ellipse(x, 63, 0.9, 1.45, 0, '#BC5C46')),
        curve('#F9EACD', [[9, 92], [42, 82], [60, 105], [90, 79]]),
      ],
    }
  }
  if (['writing', 'education', 'culture', 'general'].includes(topic)) {
    return {
      aspect: 'landscape', background: '#F4EADC', grain: true, alt: '晚霞下展开的书页插画',
      layers: [
        ellipse(68, 32, 33, 50, 0, '#C8644A'), ellipse(68, 32, 26, 40, 0, '#D5825B'),
        curve('#B5B8A1', [[-8, 84], [27, 25], [34, 69], [59, 54], [81, 41], [85, 93], [109, 62], [109, 133], [-5, 133], [-8, 84]], true),
        curve(accent, [[-4, 91], [28, 64], [77, 76], [103, 47], [103, 101], [103, 117], [100, 117], [4, 118], [-3, 114], [-4, 91]], true),
        polygon('#283434', [[15, 67], [45, 61], [52, 75], [79, 60], [91, 87], [52, 99], [10, 87]]),
        curve('#DEB879', [[16, 65], [28, 64], [45, 65], [52, 73], [53, 84], [53, 94], [51, 96], [38, 82], [20, 88], [12, 84], [14, 78], [15, 70], [16, 65]], true),
        curve('#F9EBD1', [[52, 73], [64, 62], [67, 63], [80, 58], [81, 67], [87, 78], [88, 84], [70, 85], [59, 87], [51, 96], [52, 89], [53, 82], [52, 73]], true),
        ...[0, 4.4, 8.8].map(y => curve('#97795A', [[57, 74 + y], [65, 70 + y], [72, 70 + y], [78, 67 + y]], false, 0.28)),
        ...[0, 4, 8].map(y => curve('#8A684E', [[20, 71 + y], [30, 70 + y], [42, 73 + y], [46, 78 + y]], false, 0.26)),
        curve('#7C6C56', [[18, 26], [22, 21], [22, 26], [25, 26], [28, 22], [32, 22], [35, 26]], false, 0.3),
      ],
    }
  }
  return {
    aspect: 'landscape', background: '#EEE7D5', grain: true, alt: '纸纹底上的枝叶和日轮插画',
    layers: [
      ellipse(73, 36, 34, 54, 0, '#C87051'),
      curve('#B7AF92', [[-5, 83], [32, 65], [58, 104], [105, 69], [102, 105], [88, 113], [-5, 113], [-5, 102], [-5, 93], [-5, 83]], true),
      curve('#294A40', [[32, 108], [46, 69], [38, 40], [58, 11]], false, 0.75),
      curve('#294A40', [[48, 79], [58, 68], [65, 62], [79, 58]], false, 0.48),
      ellipse(42, 28, 11, 34, -35, '#284D43'), ellipse(61, 22, 12, 28, 57, accent),
      ellipse(42, 52, 12, 30, -49, '#B88A47'), ellipse(60, 47, 16, 30, 62, '#557358'),
      ellipse(75, 57, 13, 26, 52, '#2C4A41'), ellipse(60, 64, 10, 24, 43, '#66806A'),
      ellipse(30, 69, 15, 26, -32, '#4C6E59'), ellipse(73, 78, 14, 21, 51, '#B48047'),
      curve('#E8DFCA', [[20, 72], [31, 73], [34, 74], [43, 82]], false, 0.26),
      ...[[21, 28], [83, 15], [16, 51], [86, 58], [25, 17]].map(([x, y]) => ellipse(x, y, 1, 1.55, 0, '#887952')),
    ],
  }
}

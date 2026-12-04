const REFERENCE_CUES = {
  opening: { hero: '图片先行的开篇', headline: '标题先行的开篇' },
  flow: { columns: '局部并排分栏', cards: '重复的章节卡片', single: '单栏叙事' },
  spacing: { airy: '宽松的段间留白', compact: '紧凑的段落间距', regular: '匀称的段落间距' },
  margin: { wide: '较宽的两侧留白', narrow: '较窄的两侧留白' },
}

export function normalizeReferenceLayout(raw) {
  const cues = Object.fromEntries(Object.entries(REFERENCE_CUES).flatMap(([key, values]) =>
    typeof raw?.[key] === 'string' && Object.hasOwn(values, raw[key]) ? [[key, raw[key]]] : []))
  return Object.keys(cues).length > 0 ? cues : null
}

export function referenceLayoutLabels(layout) {
  return Object.entries(normalizeReferenceLayout(layout) ?? {}).map(([key, value]) => REFERENCE_CUES[key][value])
}

function rowPattern(pixels, width, y, background) {
  const row = { ink: 0, left: 0, right: 0, gutter: 0, first: width, last: -1 }
  for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4
    if (pixels[i + 3] < 160 || !background.some((channel, c) => Math.abs(pixels[i + c] - channel) >= 24)) continue
    row.ink++
    row.first = Math.min(row.first, x)
    row.last = x
    if (x < width * 0.46) row.left++
    else if (x >= width * 0.54) row.right++
    else row.gutter++
  }
  return row
}

function rowBands(rows, containsInk, joinGap) {
  const bands = []
  rows.forEach((row, y) => {
    if (!containsInk(row)) return
    const last = bands.at(-1)
    if (last && y - last.end <= joinGap + 1) last.end = y
    else bands.push({ start: y, end: y })
  })
  return bands
}

function referenceMedian(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/** Infer visible geometry from a small, aspect-preserving sample of a page. */
export function analyzeReferenceLayout(pixels, width, height, background) {
  if (width < 24 || height < 32 || pixels.length !== width * height * 4 || !/^#[0-9a-f]{6}$/i.test(background)) return null
  const surface = background.slice(1).match(/../g).map(channel => Number.parseInt(channel, 16))
  const rows = Array.from({ length: height }, (_, y) => rowPattern(pixels, width, y, surface))
  const containsInk = row => row.ink >= Math.max(2, width * 0.028)
  const bands = rowBands(rows, containsInk, Math.round(width * 0.013))
  if (bands.length < 3) return null

  const filled = rowBands(rows, row => row.ink >= width * 0.49, 1)
    .filter(band => band.end - band.start + 1 >= width * 0.085)
  const first = bands[0]
  const hero = filled.find(band => band.start <= first.end + width * 0.045
    && band.start < height * 0.4 && band.end - band.start >= width * 0.16)
  const bodyStart = hero ? hero.end + 1 : first.end + 1
  const body = rows.slice(bodyStart).filter(containsInk)
  if (body.length === 0) return null
  const split = body.filter(row => row.left >= width * 0.085 && row.right >= width * 0.085 && row.gutter <= 1)
  const hasColumns = split.length >= Math.max(width * 0.14, body.length * 0.28)
  const panels = filled.filter(band => band.start >= bodyStart)
  const maxPanel = Math.max(...panels.map(band => band.end - band.start), 0)
  const hasCards = panels.filter(band => band.end - band.start >= maxPanel * 0.55).length >= 2
  const gaps = bands.slice(1).map((band, index) => band.start - bands[index].end - 1)
  const whitespace = gaps.reduce((sum, gap) => sum + gap, 0) / (bands.at(-1).end - first.start + 1)
  const margin = referenceMedian(body.map(row => Math.min(row.first, width - 1 - row.last))) / width
  return {
    opening: hero ? 'hero' : 'headline',
    flow: hasColumns ? 'columns' : hasCards ? 'cards' : 'single',
    spacing: whitespace > 0.48 || referenceMedian(gaps) / width > 0.11 ? 'airy' : whitespace < 0.23 ? 'compact' : 'regular',
    margin: margin >= 0.09 ? 'wide' : 'narrow',
  }
}

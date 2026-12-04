import test from 'node:test'
import assert from 'node:assert/strict'
import { createCanvas } from '@napi-rs/canvas'
import { analyzeReferenceLayout } from '../src/reference-layout.mjs'
import { normalizeStyleReference } from '../src/engine.mjs'

function analyze(draw) {
  const canvas = createCanvas(120, 300)
  const context = canvas.getContext('2d')
  context.fillStyle = '#FCF9F2'
  context.fillRect(0, 0, 120, 300)
  context.fillStyle = '#2A6260'
  draw(context)
  return analyzeReferenceLayout(context.getImageData(0, 0, 120, 300).data, 120, 300, '#FCF9F2')
}

test('reference geometry distinguishes an image-led card layout from a headline-led spread', () => {
  const cards = analyze(ctx => {
    ctx.fillRect(10, 8, 100, 60)
    ctx.fillRect(26, 86, 68, 4)
    ctx.fillRect(16, 143, 88, 36)
    ctx.fillRect(16, 240, 88, 38)
  })
  assert.deepEqual(cards, { opening: 'hero', flow: 'cards', spacing: 'airy', margin: 'wide' })

  const columns = analyze(ctx => {
    ctx.fillRect(8, 10, 100, 9)
    for (const y of [35, 43, 51, 59, 67, 75, 83, 91]) {
      ctx.fillRect(8, y, 45, 4)
      ctx.fillRect(68, y, 43, 4)
    }
  })
  assert.equal(columns.opening, 'headline')
  assert.equal(columns.flow, 'columns')
  assert.equal(columns.margin, 'narrow')
  assert.equal(analyze(ctx => ctx.fillRect(0, 0, 120, 300)), null)
})

test('reference settings preserve legacy palettes and restrict layout cues to a fixed vocabulary', () => {
  const palette = { background: '#FCF9F2', accent: '#2A6260', palette: ['#2A6260'] }
  assert.deepEqual(normalizeStyleReference(palette), palette)
  assert.deepEqual(normalizeStyleReference({ ...palette, layout: { opening: 'hero', spacing: 'inject text', margin: 'wide', file: 'data:image/png;base64,…' }, layoutEnabled: false }),
    { ...palette, layout: { opening: 'hero', margin: 'wide' }, layoutEnabled: false })
})

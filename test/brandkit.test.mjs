import test from 'node:test'
import assert from 'node:assert/strict'
import { createBrandKit, parseBrandKit, mergeBrandKits, createDesignStyle, applyDesignStyle } from '../src/brandkit.mjs'
import { composeDesign } from '../src/engine.mjs'

test('收藏风格复用实际配色与留白，保留目标稿的封面、组件和刊首文案', () => {
  const preset = createDesignStyle(' 雾蓝刊物 ', {
    custom: {
      palette: { bg: '#F2F7FA', accent: '#114466' },
      type: { bodySize: 18 },
      surface: { pattern: 'wash' },
      blueprint: { cover: { enabled: true, masthead: '来源刊首' } },
    },
    overrides: { sectionGap: 32, paddingX: 28 },
  })
  const destination = {
    custom: {
      palette: { bg: '#FFFFFF' },
      options: { eyebrow: '目标文章导语' },
      blueprint: { cover: { enabled: true, masthead: '目标刊首' }, contents: true,
        components: [{ layout: 'stack', recipe: 'note', start: 1 }] },
    },
    overrides: { bg: '#FAEEE1', bodySize: 14, artworkAsImages: true },
  }
  const original = composeDesign(destination)
  const applied = composeDesign(applyDesignStyle(destination, preset))
  assert.equal(preset.name, '雾蓝刊物')
  assert.equal(applied.colors.bg, '#F2F7FA')
  assert.equal(applied.type.bodySize, 18)
  assert.equal(applied.layout.paddingX, 28)
  assert.equal(applied.layout.sectionGap, 32)
  assert.equal(applied.surface.pattern, 'wash')
  assert.equal(applied.decor.eyebrow, '目标文章导语')
  assert.equal(applied.decor.artworkAsImages, true)
  assert.deepEqual(applied.blueprint.cover, original.blueprint.cover)
  assert.equal(applied.blueprint.contents, true)
  assert.equal(original.blueprint.components?.length, 1)
  assert.deepEqual(applied.blueprint.components, original.blueprint.components)
})

test('brand kit round-trips and merges presets/snippets', () => {
  const kit = createBrandKit({
    favorites: ['column', 'ink', 'column'],
    recent: ['pine'],
    dnaPresets: [{ id: 'dna-1', name: '参考', overrides: { accent: '#123456' } }],
    styleGuide: { tone: 'spoken', bannedWords: ['赋能'] },
    snippets: [{ id: 'snip-1', name: '简介', text: '你好' }],
  })
  assert.equal(kit.favorites.length, 2)
  assert.equal(parseBrandKit(kit).styleGuide.tone, 'spoken')
  const merged = mergeBrandKits(kit, {
    format: 'dsh-wechat-brand-kit', version: 1, favorites: ['amber'], recent: [], dnaPresets: [{ id: 'dna-2', name: '二', overrides: {} }],
    styleGuide: null, snippets: [{ id: 'snip-2', name: '二', text: '二' }],
  })
  assert.deepEqual(merged.favorites, ['column', 'ink', 'amber'])
  assert.equal(merged.dnaPresets.length, 2)
  assert.equal(merged.snippets.length, 2)
})

test('parseBrandKit rejects foreign JSON', () => {
  assert.equal(parseBrandKit(null), null)
  assert.equal(parseBrandKit({ foo: 1 }), null)
})

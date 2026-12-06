/** Brand kit: portable theme presets, favorites, house style and snippets. */

import { composeDesign, customDesignFromLegacy, normalizeCustomDesign } from './engine.mjs'

export const BRAND_KIT_VERSION = 1

const REUSABLE_ARTWORK = ['page', 'headings', 'divider']
const REUSABLE_DECOR = ['titleStyle', 'sectionStyle', 'quoteStyle', 'dividerStyle', 'listStyle', 'imageStyle']
const REUSABLE_OPTIONS = ['dropCap', 'lead', 'imageWidth', 'imageAlign', 'captionColor', 'captionAlign', 'captionSize', 'strongStyle']
const REUSABLE_GAPS = ['sectionGap', 'titleGap']
const STYLE_OVERRIDES = new Set(['accent', 'bg', 'bgStyle', 'ornament', 'titleSize', 'sectionSize', 'subheadingSize', 'titleTracking', 'bodySize', 'lineHeight',
  'letterSpacing', 'paraGap', 'paddingX', ...REUSABLE_GAPS, ...REUSABLE_DECOR, ...REUSABLE_OPTIONS])

function pickDesignFields(source, keys) {
  return Object.fromEntries(keys.filter(key => source?.[key] !== undefined).map(key => [key, source[key]]))
}

export function createDesignStyle(name, stored) {
  const design = composeDesign(stored)
  const createdAt = Date.now()
  return {
    id: `design-${createdAt.toString(36)}-${Math.random().toString(36).slice(2, 9)}`,
    createdAt, name: name.trim().slice(0, 24),
    gaps: pickDesignFields(design.layout, REUSABLE_GAPS),
    spec: {
      palette: pickDesignFields(design.colors, ['bg', 'card', 'text', 'secondary', 'accent', 'accentSoft', 'border']),
      type: { ...design.type, paddingX: design.layout.paddingX },
      surface: pickDesignFields(design.surface, ['pattern', 'ornament']),
      ...pickDesignFields(design.decor, REUSABLE_DECOR),
      options: pickDesignFields(design.decor, REUSABLE_OPTIONS),
      blueprint: { artwork: pickDesignFields(design.blueprint?.artwork, REUSABLE_ARTWORK) },
    },
  }
}

export function applyDesignStyle(stored, preset) {
  const style = normalizeCustomDesign(preset?.spec)
  if (style === null) return stored
  const current = normalizeCustomDesign(customDesignFromLegacy(stored))
  const currentArtwork = Object.entries(current.blueprint.artwork ?? {}).filter(([key]) => !REUSABLE_ARTWORK.includes(key))
  return {
    custom: { ...current, name: preset.name, palette: style.palette, type: style.type, surface: style.surface,
      ...pickDesignFields(style, REUSABLE_DECOR),
      options: { ...current.options, ...pickDesignFields(style.options, REUSABLE_OPTIONS) },
      blueprint: { ...current.blueprint, artwork: { ...Object.fromEntries(currentArtwork), ...pickDesignFields(style.blueprint.artwork, REUSABLE_ARTWORK) } },
    },
    overrides: {
      ...Object.fromEntries(Object.entries(stored?.overrides ?? {}).filter(([key]) => !STYLE_OVERRIDES.has(key))),
      ...pickDesignFields(preset.gaps, REUSABLE_GAPS),
    },
  }
}

/** Build a stable, serializable brand kit from app state. */
export function createBrandKit({ favorites = [], recent = [], dnaPresets = [], styleGuide = null, snippets = [] } = {}) {
  return {
    format: 'dsh-wechat-brand-kit',
    version: BRAND_KIT_VERSION,
    exportedAt: new Date().toISOString(),
    favorites: [...new Set(favorites.filter(id => typeof id === 'string'))].slice(0, 30),
    recent: [...new Set(recent.filter(id => typeof id === 'string'))].slice(0, 10),
    dnaPresets: dnaPresets.filter(item => item && typeof item.id === 'string' && item.overrides).slice(0, 20),
    styleGuide: styleGuide ?? null,
    snippets: snippets.filter(item => item && typeof item.name === 'string' && typeof item.text === 'string').slice(0, 50),
  }
}

/** Validate an imported kit; returns null when the file is not a brand kit. */
export function parseBrandKit(raw) {
  if (raw === null || typeof raw !== 'object' || raw.format !== 'dsh-wechat-brand-kit') return null
  const kit = createBrandKit(raw)
  if (kit.favorites.length === 0 && kit.recent.length === 0 && kit.dnaPresets.length === 0 && kit.snippets.length === 0 && kit.styleGuide === null) return null
  return kit
}

/** Merge two kits without duplicating favorite ids, presets or snippets. */
export function mergeBrandKits(current, incoming) {
  if (incoming === null) return current
  if (current === null) return incoming
  const presetIds = new Set(current.dnaPresets.map(item => item.id))
  const snippetIds = new Set(current.snippets.map(item => item.id))
  return createBrandKit({
    favorites: [...current.favorites, ...incoming.favorites],
    recent: [...incoming.recent, ...current.recent],
    dnaPresets: [...current.dnaPresets, ...incoming.dnaPresets.filter(item => !presetIds.has(item.id))],
    styleGuide: incoming.styleGuide ?? current.styleGuide,
    snippets: [...current.snippets, ...incoming.snippets.filter(item => !snippetIds.has(item.id))],
  })
}

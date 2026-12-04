// Stable aliases let a copy edit keep links without sharing their destinations.
export function maskAiSources(original) {
  const aliases = new Map()
  const sources = new Map()
  const pattern = /data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+|(?:https?:\/\/|wsimg:\/\/)[^\s<>()\[\]{}"'`，。！？；、]+/gi

  const mask = text => text.replace(pattern, source => {
    if (sources.has(source)) return source
    const known = aliases.get(source)
    if (known) return known
    const index = aliases.size + 1
    let alias = /^https?:/i.test(source) ? `https://redacted.invalid/link-${index}` : `wsimg://inline-${index}`
    while (original.includes(alias) || sources.has(alias)) alias += '-'
    aliases.set(source, alias)
    sources.set(alias, source)
    return alias
  })
  const text = mask(original)
  const originalSources = new Map(sources)
  const restore = value => value.replace(pattern, alias => originalSources.get(alias) ?? alias)
  return { text, mask, restore }
}

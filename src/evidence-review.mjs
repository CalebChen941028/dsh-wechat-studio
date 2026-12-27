/** Local editorial prompts only. Identifiers are extracted, never resolved automatically. */
export function evidenceChecklist(blocks) {
  const references = new Map()
  const findings = []
  let index = -1
  for (const block of blocks) {
    if (block.type === 'title') continue
    index++
    if (block.type === 'code' || block.type === 'image') continue
    const raw = block.type === 'table' ? [block.header, ...block.rows].flat().join(' ')
      : (block.items ?? block.paragraphs)?.join(' ') ?? block.text ?? ''
    const ids = []
    const source = raw.replace(/`[^`]*`/g, ' ').replace(/\bPMID\s*[:：]?\s*(\d{1,9})(?!\d)|pubmed\.ncbi\.nlm\.nih\.gov\/(\d{1,9})(?!\d)|\b10\.\d{4,9}\/[-._;()/:A-Z0-9]+/gi,
      (match, pmid, pathId) => {
        const kind = pmid || pathId ? 'PMID' : 'DOI'
        let id = pmid || pathId || match.replace(/[.;]+$/, '')
        if (!id || id.length > 250) return ' '
        while (id.endsWith(')') && id.split(')').length > id.split('(').length) id = id.slice(0, -1)
        const key = kind + ':' + id.toLowerCase()
        if (!references.has(key)) {
          const url = kind === 'PMID' ? 'https://pubmed.ncbi.nlm.nih.gov/' + id + '/'
            : 'https://doi.org/' + id.split('/').map(encodeURIComponent).join('/')
          references.set(key, { kind, id, url, blocks: [] })
        }
        const entry = references.get(key)
        if (entry.blocks.at(-1) !== index) entry.blocks.push(index)
        if (!ids.includes(key)) ids.push(key)
        return ' '
      })
      .replace(/\]\(https?:\/\/(?:[^()\s]|\([^()\s]*\))*\)/gi, ']')
      .replace(/https?:\/\/[^\s，。；！？、）\u3400-\u9fff]+/gi, ' ')
      .replace(/\*\*|__|~~/g, '')
    const flags = []
    if (/\d(?:\.\d+)?\s*(?:mg|μg|mcg|毫克|微克|毫升|mL|片\/天)|停药|加量|减量|用药剂量/i.test(source)) flags.push('dose')
    if (/\d\s*(?:[%％‰]|人|例|倍)|置信区间|显著|\b(?:OR|RR|HR|P)\s*[=<>＜＞]/i.test(source)) flags.push('number')
    if (/证明|导致|治愈|保证有效|一定会|绝对安全|零风险|不会复发|\b(?:causes?|cures?|guaranteed)\b/i.test(source)) flags.push('claim')
    if (/成人|成年人/.test(source) && /儿童|婴幼儿|青少年|孩子/.test(source)) flags.push('age')
    if (flags.length) findings.push({ index, flags, ids, excerpt: source.trim().slice(0, 90) })
  }
  return { references: [...references.values()], findings }
}

const ARTICLE_ARTWORK_LABELS = { page: '整页背景', title: '标题区', headings: '章节标题', divider: '分隔插画', end: '文末装饰' }

function DesignPanel(props) {
  const { store, design, doc, analysis, features, hostStatus, setHostStatus, tab, setTab, toast, parsed, article, selectedBlock, showClose, onClose, takeSnapshot, snapshotVersion } = props
  return h('aside', { className: 'ws-right' },
    h('div', { className: 'ws-tabs' },
      TABS.map(entry => h('button', {
        key: entry.id,
        type: 'button',
        className: 'ws-tab' + (tab === entry.id ? ' on' : ''),
        onClick: () => setTab(entry.id),
      }, t(entry.label))),
      showClose ? h('button', { type: 'button', className: 'ws-tab-close', title: t('收起设计面板'), onClick: onClose }, h(Icon, { name: 'close', size: 14 })) : null,
    ),
    h('div', { className: 'ws-panel' },
      h('div', { className: 'ws-pane' + (tab === 'ai' ? '' : ' ws-pane-hidden') },
        h(AiSection, { key: doc.id, store, design, doc, parsed, hostStatus, toast, selectedBlock, takeSnapshot, onLayoutPreview: props.onLayoutPreview,
          visible: props.visible && tab === 'ai', initialDesignRequest: props.initialDesignRequest,
          onShowPreview: props.onShowPreview, candidateReview: props.candidateReview, onCandidateReviewWidth: props.onCandidateReviewWidth,
          onLocateReviewBlock: props.onLocateReviewBlock })),
      h('div', { className: 'ws-pane' + (tab === 'theme' ? '' : ' ws-pane-hidden') },
        h(ThemeSection, { store, design, analysis, doc, toast, hostStatus, activePreview: props.activePreview })),
      h('div', { className: 'ws-pane' + (tab === 'type' ? '' : ' ws-pane-hidden') },
        h(TypeSection, { store, design, doc, parsed, article, toast, visible: tab === 'type', onLocateReviewBlock: index => {
          props.activePreview?.showApplied()
          props.onLocateReviewBlock(index)
        } })),
      tab === 'components' ? h('div', { className: 'ws-pane' },
        h(ComponentSection, { store, design, doc, selectedBlock, markedBlocks: props.markedBlocks, toast })) : null,
      h('div', { className: 'ws-pane' + (tab === 'decor' ? '' : ' ws-pane-hidden') },
        h(DecorSection, { store, design, toast })),
      h('div', { className: 'ws-pane' + (tab === 'publish' ? '' : ' ws-pane-hidden') },
        h(PublishSection, {
          store, design, doc, parsed, article, features, hostStatus, setHostStatus, toast, takeSnapshot, snapshotVersion,
          activePreview: props.activePreview, onReviewPreview: () => setTab('ai'),
        })),
    ),
  )
}

const SAVED_COMPONENTS_KEY = 'dsh.wechat-studio.savedComponents.v1'

function loadSavedComponents() {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_COMPONENTS_KEY) || '[]')
    return Array.isArray(saved) ? saved.filter(entry => typeof entry?.label === 'string' && typeof entry?.id === 'string'
      && [1, 2, 3, 4, 5, 6, 7, 8].includes(entry.count) && COMPONENT_LAYOUTS.includes(entry.layout)).slice(0, 24) : []
  } catch { return [] }
}

function ComponentSection({ store, design, doc, selectedBlock, markedBlocks, toast }) {
  const blocks = React.useMemo(() => componentBlocks(doc.text), [doc.text])
  const placements = React.useMemo(() => resolveComponents(blocks, design.blueprint?.components), [blocks, design.blueprint])
  const [manualStart, setManualStart] = React.useState(null)
  const [count, setCount] = React.useState(0)
  const [saved, setSaved] = React.useState(loadSavedComponents)
  const [saveName, setSaveName] = React.useState(null)
  React.useEffect(() => {
    setManualStart(markedBlocks?.[0] ?? null)
    setCount(markedBlocks ? markedBlocks[1] - markedBlocks[0] + 1 : 0)
    setSaveName(null)
  }, [doc.id, selectedBlock, markedBlocks])
  const start = Math.min(Math.max(manualStart ?? selectedBlock ?? 0, 0), blocks.length - 1)
  const active = placements.find(place => place.indexes.includes(start))
  const activeStyle = active?.component.style ?? {}
  const describe = block => block?.alt || block?.text || block?.paragraphs?.[0] || block?.items?.[0] || block?.header?.join(' / ') || t(block?.type === 'image' ? '图片' : '分割线')

  const update = (replacement, indexes) => {
    const current = store.getDoc()
    if (current.id !== doc.id || current.text !== doc.text) return
    const components = placements.filter(place => !place.indexes.some(index => indexes.includes(index))).map(place => place.component)
    if (replacement) components.push(replacement)
    store.updateDoc(entry => {
      const custom = normalizeCustomDesign(entry.design.custom) ?? customDesignFromLegacy(entry.design)
      const bound = resolveComponents(blocks, components).map(place => place.component)
      return { ...entry, design: { ...entry.design, custom: { ...custom, blueprint: { ...custom.blueprint, components: bound } } } }
    })
  }
  const rangeFor = recipe => blocks.slice(start, start + (count || recipe.count))
  const available = recipe => {
    const range = rangeFor(recipe)
    if (start < 0 || range.length < (count || recipe.count)) return false
    if (recipe.media) return range.every(block => block.type === 'image') && range.length >= recipe.count
    if (recipe.mixed) return range.length === 2 && range.filter(block => block.type === 'image').length === 1
    return range.length >= recipe.count
  }
  const apply = recipe => {
    const indexes = rangeFor(recipe).map((_, index) => start + index)
    update({ start: start + 1, end: indexes.at(-1) + 1, layout: recipe.layout, style: recipe.style, split: recipe.split, columns: recipe.columns,
      artwork: recipe.artwork, artworkPlacement: recipe.artworkPlacement, recipe: recipe.id }, indexes)
    toast(t('已应用「{name}」', { name: t(recipe.label) }), 'success')
  }
  const styleChange = patch => active && update({ ...active.component, style: { ...activeStyle, ...patch } }, active.indexes)
  const insertArtwork = artwork => {
    const current = store.getDoc()
    if (current.id !== doc.id || current.text !== doc.text || current.design !== doc.design) {
      throw new Error(t('草稿已改动，请重新选择插画'))
    }
    const indexes = active?.indexes ?? blocks.slice(start, start + (count || 1)).map((_, index) => start + index)
    const component = active?.component ?? { start: start + 1, end: indexes.at(-1) + 1, layout: 'stack', style: {} }
    if (!active && placements.length >= MAX_COMPONENTS && !placements.some(place => place.indexes.some(index => indexes.includes(index)))) {
      throw new Error(t('组件已满，请先移除一个组件'))
    }
    update({ ...component, artwork, artworkPlacement: component.artworkPlacement ?? 'before' }, indexes)
    toast(t('已添加组件插画'), 'success')
  }
  const saveComponents = items => {
    try { localStorage.setItem(SAVED_COMPONENTS_KEY, JSON.stringify(items)); setSaved(items) }
    catch { toast(t('组件保存失败'), 'error') }
  }
  const saveComponent = () => {
    const label = saveName?.trim().slice(0, 30)
    if (!label || !active) return
    const { targets, recipe, ...appearance } = active.component
    const entry = { ...appearance, id: `saved-${Date.now()}`, label, count: active.indexes.length,
      media: active.indexes.every(index => blocks[index].type === 'image') }
    saveComponents([entry, ...saved.filter(item => item.label !== label)].slice(0, 24))
    setSaveName(null)
  }

  return h('div', { className: 'ws-component-panel' },
    h('div', { className: 'ws-card-head' }, h(Icon, { name: 'palette', size: 16 }), h('span', null, t('组件库'))),
    blocks.length === 0 ? h('p', { className: 'ws-hint' }, t('写一段正文或插入图片后，给选中的内容设置组件。')) : h(React.Fragment, null,
      h('div', { className: 'ws-component-range' },
        h('label', null, t('起始段落'), h('select', { className: 'ws-input', value: start, onChange: event => { setManualStart(Number(event.target.value)); setCount(0) } },
          blocks.map((block, index) => h('option', { key: index, value: index }, `${index + 1} · ${describe(block).replace(/\s+/g, ' ').slice(0, 38)}`)))),
        h('label', null, t('范围'), h('select', { className: 'ws-input', value: count, onChange: event => setCount(Number(event.target.value)) },
          h('option', { value: 0 }, t('跟随组件')),
          Array.from({ length: Math.min(MAX_COMPONENT_BLOCKS, blocks.length - start) }, (_, index) => h('option', { key: index, value: index + 1 }, t('{count} 个内容块', { count: index + 1 }))))),
      ),
      h(LocalArtworkUpload, { label: active?.component.artwork ? '替换组件插画' : '上传组件插画', onLoad: insertArtwork, toast }),
      h('div', { className: 'ws-component-cards' }, COMPONENT_RECIPES.map(recipe => h('button', {
        key: recipe.id, className: 'ws-component-card' + (active?.component.recipe === recipe.id ? ' on' : ''),
        type: 'button', disabled: !available(recipe), onClick: () => apply(recipe),
        title: recipe.media ? t('需要相邻图片') : recipe.mixed ? t('需要相邻的一张图与一段文字') : undefined,
      }, h('span', { className: `ws-component-swatch ${recipe.id}`, 'aria-hidden': true },
        h('i'), h('i'), h('i'), h('i')), h('span', null, t(recipe.label))))),
      saved.length > 0 ? h('div', { className: 'ws-component-style' },
        h('div', { className: 'ws-card-head' }, h('span', null, t('收藏的组件'))),
        saved.map(recipe => h('div', { key: recipe.id, className: 'ws-row' },
          h(Button, { disabled: !available(recipe), onClick: () => apply(recipe) }, recipe.label),
          h(Button, { variant: 'ghost', onClick: () => saveComponents(saved.filter(item => item.id !== recipe.id)) }, t('移除收藏'))))) : null,
      active ? h('div', { className: 'ws-component-style' },
        h('div', { className: 'ws-card-head' },
          h('span', null, t('当前组件')), h('button', { type: 'button', className: 'ws-link', onClick: () => update(null, active.indexes) }, t('移除组件'))),
        h('div', { className: 'ws-component-range' },
          h('label', null, t('底色'), h('input', { type: 'color', value: activeStyle.background ?? componentBackground(activeStyle.fill, design.colors), onChange: event => styleChange({ background: event.target.value }) })),
          h('label', null, t('边框'), h('select', { className: 'ws-input', value: activeStyle.edge ?? 'none', onChange: event => styleChange({ edge: event.target.value }) },
            [['none', '无'], ['all', '四边'], ['left', '左侧'], ['top', '顶部'], ['ends', '上下']].map(([value, label]) => h('option', { key: value, value }, t(label))))),
          h('label', null, t('内边距'), h('input', { className: 'ws-input', type: 'number', min: 0, max: 28, value: activeStyle.padding ?? 0, onChange: event => styleChange({ padding: Number(event.target.value) }) })),
        ),
        active.component.artwork ? h('details', { className: 'ws-artwork-editor' },
          h('summary', { className: 'ws-artwork-row' }, h('img', { src: renderArtworkPng(active.component.artwork, { width: 128 })?.dataUrl, alt: '' }), t('组件插画位置')),
          h(ArtworkPlacementControls, {
            item: { position: active.component.artworkPlacement, width: active.component.artworkWidth,
              align: active.component.artworkAlign, edge: active.component.artworkEdge, strength: active.component.artworkStrength },
            positions: ARTWORK_POSITIONS.filter(([position]) => !['left', 'right'].includes(position) || !active.indexes.some(index => blocks[index]?.type === 'table')),
            backgroundsAsImages: design.decor.artworkAsImages,
            onChange: (key, value) => {
              const field = key === 'position' ? 'artworkPlacement' : `artwork${key[0].toUpperCase()}${key.slice(1)}`
              update({ ...active.component, [field]: value }, active.indexes)
            },
          }),
          h(Button, { variant: 'ghost', onClick: () => update({ ...active.component, artwork: null }, active.indexes) }, t('移除组件插画')),
        ) : null,
        saveName === null ? h(Button, { variant: 'ghost', onClick: () => setSaveName(t(COMPONENT_RECIPES.find(recipe => recipe.id === active.component.recipe)?.label || '我的组件')) }, t('收藏组件'))
          : h('div', { className: 'ws-row' }, h('input', { className: 'ws-input', 'aria-label': t('组件名称'), maxLength: 30, value: saveName, onChange: event => setSaveName(event.target.value) }),
            h(Button, { variant: 'primary', disabled: !saveName.trim(), onClick: saveComponent }, t('保存'))),
      ) : null,
    ),
  )
}

function componentBackground(fill, colors) {
  return { accent: colors.accent, card: colors.card, soft: colors.accentSoft }[fill] ?? colors.bg
}

async function layoutImageHints(blocks, selectedImage) {
  const selected = blocks[selectedImage]?.type === 'image' ? selectedImage : -1
  const candidates = blocks.map((block, index) => ({ block, index })).filter(({ block }) => block.type === 'image')
  candidates.sort((a, b) => Number(b.index === selected) - Number(a.index === selected))
  const hints = await Promise.all(candidates.slice(0, 24).map(async ({ block, index }) => {
    let image = document.querySelector(`.ws-article [data-block="${index}"] img`)
    const src = expandImageRefs(block.src)
    if (!image?.naturalWidth && /^data:image\//i.test(src)) {
      let timer
      try {
        image = await Promise.race([loadImage(src), new Promise(resolve => { timer = setTimeout(() => resolve(null), 1000) })])
      } catch { return null } finally { clearTimeout(timer) }
    }
    const width = image?.naturalWidth || image?.width
    const height = image?.naturalHeight || image?.height
    if (!width || !height || image.complete === false) return null
    const hint = { index: index + 1, width, height }
    if (index === selected && /^data:image\//i.test(src)) {
      try {
        const canvas = document.createElement('canvas')
        const scale = Math.min(1, 256 / Math.max(width, height))
        canvas.width = Math.max(1, Math.round(width * scale))
        canvas.height = Math.max(1, Math.round(height * scale))
        const context = canvas.getContext('2d')
        context.fillStyle = '#FFFFFF'
        context.fillRect(0, 0, canvas.width, canvas.height)
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        hint.thumbnail = canvas.toDataURL('image/jpeg', 0.74)
      } catch { /* Dimensions still inform the layout. */ }
    }
    return hint
  }))
  return hints.filter(Boolean)
}

function LayoutReviewCard({ review, busy, onWidth, onLocate, onRepair }) {
  const [expanded, setExpanded] = React.useState(false)
  const { issues, viewport } = review
  const visible = expanded ? issues : issues.slice(0, 4)
  return h('div', { className: 'ws-layout-review' },
    h('strong', null, t('版式审校 · {width}px', { width: viewport })),
    onWidth ? h('div', { className: 'ws-row', role: 'group', 'aria-label': t('审校宽度') },
      [320, 375, 414].map(width => h('button', { key: width, type: 'button', className: 'ws-chip' + (width === viewport ? ' on' : ''),
        'aria-pressed': width === viewport, onClick: () => onWidth(width) }, `${width} px`))) : null,
    issues.length === 0 ? h('p', { className: 'ws-hint' }, t('窄屏、图片地址和 HTML 体积检查通过。')) : null,
    visible.length === 0 ? null : h('ul', null, visible.map(issue => h('li', { key: `${issue.code}:${issue.block}` },
      h('div', { className: issue.level === 'error' ? 'ws-error-text' : undefined },
        `${issue.block === null ? '' : `${t('正文第 {block} 块', { block: issue.block })} · `}${t(issue.message)}`),
      h('span', { className: 'ws-hint' }, t(issue.suggestion)),
      issue.block === null ? null : h('button', { type: 'button', className: 'ws-link', onClick: () => onLocate(issue.block - 1) }, t('定位到预览')),
    ))),
    issues.length > 4 ? h('button', { type: 'button', className: 'ws-link', onClick: () => setExpanded(value => !value) },
      expanded ? t('收起检查项') : t('查看全部 {count} 项', { count: issues.length })) : null,
    onRepair && issues.some(issue => issue.designFix) ? h(Button, { disabled: busy, onClick: onRepair }, t('让 AI 修整版式')) : null,
  )
}

const LAYOUT_CHANGE_LABELS = {
  bg: '纸色', card: '卡片底色', text: '正文颜色', secondary: '次要文字颜色', accent: '强调色', accentSoft: '浅强调色', border: '边框色',
  titleFont: '标题字体', bodyFont: '正文字体', titleSize: '标题字号', titleWeight: '标题字重', bodySize: '正文字号', lineHeight: '行高',
  sectionSize: '章节标题字号', subheadingSize: '小标题字号',
  letterSpacing: '字间距', titleTracking: '标题字距', paraGap: '段间距', paddingX: '左右留白', sectionGap: '章节间距', titleGap: '标题间距',
}

function LayoutChanges({ current, candidate, other, otherLabel, blocks }) {
  const [compareOther, setCompareOther] = React.useState(false)
  const baseline = compareOther && other ? other : current
  const changes = React.useMemo(() => compareLayoutDesigns(baseline, candidate, blocks), [baseline, candidate, blocks])
  const font = value => ({ serif: t('衬线'), sans: t('无衬线'), round: t('圆体') })[value] ?? value
  const visibleChanges = changes.palette.length || changes.typography.length || changes.spacing.length
    || changes.artwork.length || changes.components.length || changes.decoration || changes.contents || changes.cover
  return h('details', { className: 'ws-layout-changes' },
    h('summary', null, t('查看版式差异')),
    other ? h('label', { className: 'ws-field' },
      h('span', { className: 'ws-field-label' }, t('对比基准')),
      h('select', { className: 'ws-input', value: compareOther ? 'other' : 'current', onChange: event => setCompareOther(event.target.value === 'other') },
        h('option', { value: 'current' }, t('已应用版式')), h('option', { value: 'other' }, otherLabel))) : null,
    visibleChanges ? h('ul', null,
      changes.palette.map(({ key, before, after }) => h('li', { key }, t(LAYOUT_CHANGE_LABELS[key]),
        h('span', { className: 'ws-reference-colors' },
          h('span', { style: { backgroundColor: before } }), `${before} → `, h('span', { style: { backgroundColor: after } }), after))),
      [...changes.typography, ...changes.spacing].map(({ key, before, after }) => h('li', { key },
        t(LAYOUT_CHANGE_LABELS[key]), h('span', null, `${font(before)} → ${font(after)}`))),
      changes.artwork.length > 0 ? h('li', null, t('插画变化'), h('span', null, changes.artwork.map(key => t(ARTICLE_ARTWORK_LABELS[key])).join(' / '))) : null,
      changes.components.length > 0 ? h('li', null, t('正文组件'), h('span', null,
        `${t('{count} 处有变化', { count: changes.components.length })} · ${t('正文块 {ranges}', { ranges: changes.components.slice(0, 4).join(', ') })}`)) : null,
      changes.decoration ? h('li', null, t('底纹或装饰有变化')) : null,
      changes.cover ? h('li', null, t('封面有变化')) : null,
      changes.contents ? h('li', null, t('目录有变化')) : null,
    ) : h('p', { className: 'ws-hint' }, t('两版的排版设置一致。')),
  )
}

function RewriteReview({ suggestion, onSkip, busy }) {
  const [onlyFlags, setOnlyFlags] = React.useState(false)
  const [page, setPage] = React.useState(0)
  const { edits, skipped } = suggestion
  const flagged = edits.flatMap((edit, index) => edit.flags.length ? [index] : [])
  const shown = onlyFlags ? flagged : edits.map((_, index) => index)
  const perPage = 8
  const pages = Math.ceil(shown.length / perPage)
  const names = { numbers: t('数字或单位'), sources: t('链接或引文'), claims: t('结论措辞'), images: t('图片变化'), terms: t('用词规范') }
  const text = lines => lines.join('\n').replace(/data:image\/[\w.+-]+;base64,[a-z0-9+/=]+/gi, t('〔内嵌图片〕'))
  if (!edits.length) return null
  return h('div', { className: 'ws-rewrite-review' },
    h('div', { className: 'ws-row' },
      h('strong', { 'aria-live': 'polite' }, t('已选 {count}/{total} 处', { count: edits.length - skipped.size, total: edits.length })),
      flagged.length ? h('button', { type: 'button', className: 'ws-link', 'aria-pressed': onlyFlags,
        onClick: () => { setOnlyFlags(!onlyFlags); setPage(0) } },
      onlyFlags ? t('查看全部改动') : t('只看重点（{count}）', { count: flagged.length })) : null,
    ),
    flagged.length ? h('div', { className: 'ws-hint' }, t('标记仅提示原文与改写的差异，请核实后再应用。')) : null,
    h('div', { className: 'ws-diff-lines', key: String(onlyFlags) + page },
      shown.slice(page * perPage, (page + 1) * perPage).map(index => {
        const edit = edits[index]
        const label = edit.field === 'text' ? t('原稿第 {line} 行', { line: edit.line + 1 })
          : edit.field === 'title' ? t('标题') : t('摘要')
        const keep = skipped.has(index)
        return h('div', { key: index, className: 'ws-rewrite-item' + (keep ? ' kept' : '') },
          h('label', null,
            h('input', { type: 'checkbox', checked: !keep, disabled: busy, onChange: () => {
              const next = new Set(skipped)
              for (const member of edit.linked ?? [index]) {
                if (keep) next.delete(member)
                else next.add(member)
              }
              onSkip(next)
            } }),
            label, h('span', null, keep ? t('保留原文') : t('采用改写'))),
          edit.linked ? h('small', { className: 'ws-hint' }, t('移行涉及 {count} 处，将一并选择', { count: edit.linked.length })) : null,
          edit.flags.length ? h('div', { className: 'ws-rewrite-flags' }, edit.flags.map(key => names[key]).concat(edit.terms).join(' · ')) : null,
          edit.before.length ? h('div', { className: 'ws-diff-line remove' }, '− ' + text(edit.before)) : null,
          edit.after.length ? h('div', { className: 'ws-diff-line add' }, '+ ' + text(edit.after)) : null,
        )
      }),
    ),
    pages > 1 ? h('div', { className: 'ws-row' },
      h(Button, { disabled: page === 0, onClick: () => setPage(page - 1) }, t('上一页')),
      h('span', null, (page + 1) + ' / ' + pages),
      h(Button, { disabled: page + 1 >= pages, onClick: () => setPage(page + 1) }, t('下一页')),
    ) : null,
    h('div', { className: 'ws-row' },
      flagged.length ? h('button', { type: 'button', className: 'ws-link', disabled: busy,
        onClick: () => onSkip(new Set([...skipped, ...flagged])) }, t('重点处保留原文')) : null,
      skipped.size ? h('button', { type: 'button', className: 'ws-link', disabled: busy,
        onClick: () => onSkip(new Set()) }, t('全选改动')) : null,
    ),
  )
}

function PresetSuggestion({ docId, onSelect }) {
  const [result, setResult] = React.useState(undefined)
  const [loading, setLoading] = React.useState(false)
  const check = async () => {
    setLoading(true)
    try { setResult(suggestRewritePreset(await listStyleEvents(60), docId)) }
    finally { setLoading(false) }
  }
  if (result === undefined) return h('button', { type: 'button', className: 'ws-link', disabled: loading,
    onClick: check }, t('参考其他稿件的语气选择'))
  const names = { concise: t('更克制'), spoken: t('更口语'), shorter: t('更短') }
  return h('div', { className: 'ws-scope-row' },
    h('span', { className: 'ws-hint' }, result ? t('另有 {count} 篇采用了「{tone}」', {
      count: result.count, tone: names[result.preset],
    }) : t('暂时没有一致的语气偏好')),
    result ? h(Button, { onClick: () => { onSelect(result.preset); setResult(undefined) } }, t('本稿使用')) : null,
    h('button', { type: 'button', className: 'ws-link', onClick: () => setResult(undefined) }, t('关闭')),
  )
}

function AiSection(props) {
  const { store, design, doc, parsed, hostStatus, toast, selectedBlock, takeSnapshot, visible } = props
  const [messages, setMessages] = React.useState([])
  const [input, setInput] = React.useState('')
  const [modelInfo, setModelInfo] = React.useState(null)
  const [modelRevision, refreshModel] = React.useReducer(value => value + 1, 0)
  const [modelChoice, setModelChoice] = React.useState(null)
  const [failedRequest, setFailedRequest] = React.useState(null)
  const [working, setBusy] = React.useState(false)
  const [historyLoading, setHistoryLoading] = React.useState(true)
  const [historyError, setHistoryError] = React.useState(false)
  const [followLatest, setFollowLatest] = React.useState(true)
  const [progress, setProgress] = React.useState(0)
  const [phase, setPhase] = React.useState('')
  const [chunked, setChunked] = React.useState(false)
  const [rewrite, setRewrite] = React.useState(null)
  const [layoutChoice, setLayoutChoice] = React.useState(() => doc.aiLayouts?.first ? 'current' : 'first')
  const [handoff, setHandoff] = React.useState(null)
  const [handoffText, setHandoffText] = React.useState('')
  const [thumbnailConsent, setThumbnailConsent] = React.useState(null)
  const [scopeMode, setScopeMode] = React.useState('selection')
  const [layoutTarget, setLayoutTarget] = React.useState(null)
  const [referenceBusy, setReferenceBusy] = React.useState(false)
  const [stylePreset, setStylePreset] = React.useState('')
  const [fresh, setFresh] = React.useState(() => doc.design?.custom?.source !== 'ai')
  const [memoryEvents, setMemoryEvents] = React.useState([])
  const [visualProgress, setVisualProgress] = React.useState(null)
  const [visualSheet, setVisualSheet] = React.useState(null)
  const [briefRunning, setBriefRunning] = React.useState(false)
  const [briefOpen, setBriefOpen] = React.useState(false)
  const live = React.useRef(false)
  const follow = React.useRef(true)
  const lastScrollTop = React.useRef(0)
  const abortRef = React.useRef(null)
  const visualAbort = React.useRef(null)
  const briefAbort = React.useRef(null)
  const handledBriefRequest = React.useRef(null)
  const [savingEdit, setSavingEdit] = React.useState(false)
  const busy = savingEdit || working || historyLoading || briefRunning || visualProgress !== null
  const refreshMemory = React.useCallback(() => {
    listStyleEvents(30, doc.id).then(items => setMemoryEvents(items)).catch(() => setMemoryEvents([]))
  }, [doc.id])
  React.useEffect(() => { refreshMemory() }, [refreshMemory])
  const listRef = React.useRef(null)
  const inputRef = React.useRef(null)
  const referenceInput = React.useRef(null)

  React.useEffect(() => {
    if (!visible) return undefined
    const controller = new AbortController()
    callHost('aiModel', {}, { timeoutMs: 10_000, signal: controller.signal }).then(value => {
      if (!controller.signal.aborted) setModelInfo(value)
    }).catch(() => {
      if (!controller.signal.aborted) setModelInfo(null)
    })
    return () => controller.abort()
  }, [visible, modelRevision])
  const modelOptions = modelChoice && modelInfo && modelChoice.provider === modelInfo.provider && modelChoice.model === modelInfo.model
    && modelInfo.efforts?.some(item => item.id === modelChoice.effort) ? modelChoice : undefined

  const showModelPhase = phase => {
    setProgress(0)
    setPhase(t(phase === 'retry' ? '正在重试模型请求…' : '模型正在推理…'))
  }

  React.useEffect(() => {
    live.current = true
    listAiMessages(doc.id).then(items => {
      if (!live.current) return
      if (items === null) setHistoryError(true)
      else setMessages(items)
      setHistoryLoading(false)
    })
    return () => { live.current = false; abortRef.current?.abort(); visualAbort.current?.abort(); briefAbort.current?.abort() }
  }, [doc.id])

  const appendMessage = ({ canUndo, ...message }) => {
    const recorded = createAiMessage(doc.id, message)
    if (live.current) setMessages(items => [...items, { ...recorded, canUndo }])
    saveAiMessage(recorded).then(saved => { if (!saved && live.current) setHistoryError(true) })
  }
  const scrollToLatest = () => {
    follow.current = true
    setFollowLatest(true)
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }
  const trackScroll = event => {
    const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
    if (!visible || clientHeight === 0) return
    lastScrollTop.current = scrollTop
    follow.current = scrollHeight - scrollTop - clientHeight <= 24
    setFollowLatest(follow.current)
  }
  React.useLayoutEffect(() => {
    if (visible && listRef.current && !follow.current) listRef.current.scrollTop = lastScrollTop.current
  }, [visible])
  React.useLayoutEffect(() => {
    if (visible && follow.current && listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }, [visible, messages, working, progress, phase])

  const copyMessage = async text => {
    try { await copyPlainText(text); toast(t('已复制消息'), 'success') }
    catch { toast(t('复制失败，请选中文本后手动复制。'), 'error') }
  }

  const sourceBlocks = React.useMemo(() => parsed.blocks.filter(block => block.type !== 'title'), [parsed.blocks])
  const chapters = React.useMemo(() => layoutSections(sourceBlocks), [sourceBlocks])
  React.useEffect(() => { setLayoutTarget(null) }, [doc.text])
  const selectedEntry = selectedBlock !== null ? sourceBlocks[selectedBlock] : undefined
  const includeThumbnail = selectedEntry?.type === 'image' && thumbnailConsent?.docId === doc.id
    && thumbnailConsent.index === selectedBlock && thumbnailConsent.src === selectedEntry.src
  const canScope = selectedEntry !== undefined && ['paragraph', 'heading', 'quote', 'list'].includes(selectedEntry.type)
  const selectedPreview = selectedEntry === undefined
    ? ''
    : typeof selectedEntry.text === 'string'
      ? selectedEntry.text
      : Array.isArray(selectedEntry.paragraphs)
        ? selectedEntry.paragraphs.join(' ')
        : Array.isArray(selectedEntry.items) ? selectedEntry.items.join(' ') : ''
  React.useEffect(() => {
    if (canScope) setScopeMode('selection')
  }, [selectedBlock, canScope])
  const nearestChapter = selectedEntry && chapters.findLast(({ start, end }) => selectedBlock + 1 >= start && selectedBlock + 1 <= end)
  const sectionRange = nearestChapter ? [nearestChapter.start - 1, nearestChapter.end - 1]
    : selectedEntry ? [0, sourceBlocks.length - 1] : [0, -1]
  const effectiveScope = !canScope || scopeMode === 'document'
    ? null
    : scopeMode === 'section' ? sectionRange : [selectedBlock, selectedBlock]
  const scopeLines = effectiveScope === null ? null : doc.text.split('\n').slice(
    sourceBlocks[effectiveScope[0]].lines[0],
    sourceBlocks[effectiveScope[1]].lines[1] + 1,
  )
  const scopeText = scopeLines === null ? '' : scopeLines.join('\n')
  const sourceEstimate = React.useMemo(() => visible ? estimateAiTokens(maskAiSources(scopeLines === null ? doc.text : scopeText).text) : 0,
    [visible, scopeLines === null, doc.text, scopeText])
  const lockedHashes = Array.isArray(doc.meta.lockedHashes) ? doc.meta.lockedHashes : []
  const isLockedBlock = (block) => lockedHashes.includes(hashBlock(block.text))
  const scopeLocked = effectiveScope !== null && sourceBlocks.slice(effectiveScope[0], effectiveScope[1] + 1).some(isLockedBlock)
  const documentLocked = sourceBlocks.some(isLockedBlock)
  const pinnedSections = Array.isArray(doc.meta.pinnedLayoutSections) ? doc.meta.pinnedLayoutSections : []
  const sectionKey = block => block?.type === 'heading' ? `heading:${hashBlock(block.text)}` : 'intro'
  const activeSectionKey = selectedEntry === undefined ? '' : sectionKey(sourceBlocks[sectionRange[0]])
  const lockLayout = () => store.updateMeta({ pinnedLayoutSections: pinnedSections.includes(activeSectionKey)
    ? pinnedSections.filter(value => value !== activeSectionKey) : [...pinnedSections, activeSectionKey] })
  const locks = layoutLocks(doc)
  const { pending, alternate } = React.useMemo(() => {
    const restore = saved => {
      if (!saved?.design) return null
      const audited = saved.visualFrame?.revision === VISUAL_AUDIT_REVISION
      return { ...saved, layoutOnly: true, baseId: doc.id, baseText: doc.text, baseDesign: doc.design, locks,
        ...(audited ? {} : { visualFrame: undefined, visualAudit: undefined, visualRound: 0 }) }
    }
    return { pending: restore(doc.aiLayouts?.first) ?? rewrite, alternate: restore(doc.aiLayouts?.second) }
  }, [doc.aiLayouts, doc.id, doc.text, doc.design, locks, rewrite])
  const hasLockedLayout = documentLocked || pinnedSections.length > 0
  const activeSuggestion = layoutChoice === 'second' && alternate !== null ? alternate : pending
  const frameReference = activeSuggestion?.visualFrame
  const currentSheet = visualSheet?.frameId === frameReference?.frameId ? visualSheet : null
  React.useEffect(() => {
    if (!frameReference || currentSheet) return
    let cancelled = false
    readAuditSheet(doc.id, frameReference).then(sheet => {
      if (sheet && !cancelled) setVisualSheet(sheet)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [doc.id, frameReference, currentSheet])
  const canRefinePreview = activeSuggestion?.layoutOnly === true && layoutChoice !== 'current'
    && activeSuggestion.baseId === doc.id && activeSuggestion.baseText === doc.text
    && activeSuggestion.baseDesign === doc.design && activeSuggestion.locks === locks
  const candidateReview = canRefinePreview && props.candidateReview?.design === activeSuggestion.design
    ? props.candidateReview.report : null
  const inheritedScope = canRefinePreview ? activeSuggestion.layoutScope : undefined
  const layoutChapter = layoutTarget === null
    ? chapters.find(({ start, end }) => start === inheritedScope?.start && end === inheritedScope?.end)
    : chapters.find(({ start }) => String(start) === layoutTarget)
  const styleReference = normalizeStyleReference(doc.meta.designReference)
  const referenceCues = referenceLayoutLabels(styleReference?.layout)
  const readReference = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || referenceBusy) return
    setReferenceBusy(true)
    try {
      const reference = await extractDnaPalette(await readEditorialImage(file), true)
      if (!live.current || store.getDoc().id !== doc.id) return
      store.updateMeta({ designReference: normalizeStyleReference(reference) })
      toast(t(reference.layout ? '已识别参考版式和配色' : '已提取参考配色'), 'success')
    } catch (error) { if (live.current) toast(error.message || t('参考图读取失败'), 'error') }
    finally { if (live.current) setReferenceBusy(false) }
  }
  React.useEffect(() => {
    if (!canRefinePreview) {
      props.onLayoutPreview?.(null)
      return
    }
    props.onLayoutPreview?.({ id: doc.id, text: doc.text, baseDesign: doc.design, design: activeSuggestion.design,
      openingArtwork: activeSuggestion.openingArtwork,
      showApplied: () => setLayoutChoice('current'),
      label: layoutChoice === 'second' ? t('方案 B') : t('方案 A') })
  }, [activeSuggestion, canRefinePreview, layoutChoice, doc.id, doc.text, doc.design, props.onLayoutPreview])
  const clearPending = () => {
    setRewrite(null)
    if (doc.aiLayouts) store.setAiLayouts(doc, undefined)
  }
  React.useEffect(() => { setThumbnailConsent(null) }, [doc.id, selectedBlock, selectedEntry?.src])
  const styleInstruction = stylePreset === 'concise' ? '语气更克制，删掉套话与重复。'
    : stylePreset === 'spoken' ? '语气更口语，像在跟朋友说话。'
      : stylePreset === 'shorter' ? '尽量压缩篇幅，保留信息，不删事实。' : ''

  const initialBriefKey = hashBlock(`${doc.meta.title}\n${doc.text}`)
  const briefRecord = doc.meta.initialDesignBrief?.source === initialBriefKey ? doc.meta.initialDesignBrief : null
  const savedBrief = normalizeInitialDesignBrief(briefRecord?.data)
  const updateBriefDraft = patch => {
    store.updateMeta({ initialDesignBrief: { ...briefRecord, draft: { ...briefRecord?.draft, ...patch } } }, { history: false })
  }
  const startInitialBrief = async () => {
    if (working || historyLoading || briefAbort.current || pending || doc.text.trim() === '') return
    setBriefOpen(true)
    if (savedBrief) return
    const controller = new AbortController()
    briefAbort.current = controller
    setBriefRunning(true)
    try {
      const value = await callHostStream('initialDesignBrief', { title: doc.meta.title, text: doc.text, modelOptions },
        { timeoutMs: AI_HOST_TIMEOUT_MS, signal: controller.signal, onPhase: showModelPhase })
      if (!live.current || controller.signal.aborted) return
      const current = store.getDoc()
      if (current.id !== doc.id || current.text !== doc.text || current.meta.title !== doc.meta.title) throw new Error(t('草稿在生成期间有改动，请重新生成'))
      const brief = normalizeInitialDesignBrief(value)
      if (!brief) throw new Error(t('模型没有返回完整提案，请重新拟方案。'))
      store.updateMeta({ initialDesignBrief: { source: initialBriefKey, data: brief, articleContext: value.articleContext } }, { history: false })
    } catch (error) {
      if (!controller.signal.aborted && live.current) {
        if (['model-selection-changed', 'reasoning-unavailable'].includes(error.code)) refreshModel()
        toast(t(error.message || '初始设计提案失败'), 'error')
      }
    } finally {
      briefAbort.current = null
      if (live.current) { setBriefRunning(false); setPhase('') }
    }
  }
  React.useEffect(() => {
    const request = props.initialDesignRequest
    if (!visible || historyLoading || request?.id !== doc.id || request === handledBriefRequest.current) return
    handledBriefRequest.current = request
    startInitialBrief()
  }, [props.initialDesignRequest, doc.id, historyLoading, visible])

  const lockedLayoutIndexes = () => {
    const locked = []
    const sections = []
    sourceBlocks.forEach((block, index) => {
      if (block.type === 'heading') {
        const level = block.level ?? 2
        while (sections.at(-1)?.level >= level) sections.pop()
        sections.push({ level, pinned: pinnedSections.includes(sectionKey(block)) })
      }
      if (isLockedBlock(block) || (sections.length === 0 ? pinnedSections.includes('intro') : sections.some(item => item.pinned))) locked.push(index + 1)
    })
    return locked
  }

  const send = async (override, layoutRequested = false, settings = {}) => {
    const instruction = String(override ?? input).trim()
    if (instruction === '' || busy) return
    const layoutOnly = layoutRequested || isLayoutInstruction(instruction)
    const refiningPreview = settings.refinePreview === true && canRefinePreview
    const revising = settings.variation || refiningPreview
    if (pending !== null && !revising) { toast(t('先应用或放弃当前建议')); return }
    if (revising && (pending?.baseId !== doc.id || pending?.baseText !== doc.text || pending?.baseDesign !== doc.design || pending?.locks !== locks)) {
      clearPending()
      toast(t('草稿在生成期间有改动，请重新生成'), 'error')
      return
    }
    if (doc.text.trim() === '') {
      toast('编辑区还是空的，先写点内容', 'error')
      return
    }
    if (!layoutOnly && scopeLocked) { toast(t('改写范围里有锁定段落，先在预览里解锁')); return }
    if (!layoutOnly && effectiveScope === null && documentLocked) { toast(t('全文里有锁定段落，先解锁或只改选中段/本节')); return }
    const selectionLines = layoutOnly ? null : scopeLines
    const styleMemory = memoryEvents.filter(item => item.docId === doc.id && item.type === 'accepted').slice(0, 3).map(item => item.instruction)
    const lockedBlocks = layoutOnly ? lockedLayoutIndexes() : []
    const thisSection = settings.section || (layoutOnly && /本节|这一节|当前(?:小节|章节)|this section/i.test(instruction))
    const selectedScope = thisSection && sectionRange[1] >= sectionRange[0]
      ? { start: sectionRange[0] + 1, end: sectionRange[1] + 1 } : undefined
    const chapterScope = layoutChapter ? { start: layoutChapter.start, end: layoutChapter.end } : undefined
    const layoutScope = layoutOnly && settings.initial !== true ? settings.range
      ?? (settings.section ? selectedScope : chapterScope ?? (layoutTarget === null ? inheritedScope ?? selectedScope : undefined)) : undefined
    if (layoutScope && lockedBlocks.filter(index => index >= layoutScope.start && index <= layoutScope.end).length === layoutScope.end - layoutScope.start + 1) {
      toast(t('所选章节已锁定，请先解锁版式。'), 'error')
      return
    }
    setInput('')
    const sentText = doc.text
    scrollToLatest()
    if (!settings.retry) appendMessage({ role: 'user', content: instruction })
    setFailedRequest(null)
    setHandoff(null)
    setHandoffText('')
    setBusy(true)
    setProgress(0)
    setPhase('')
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    abortRef.current = controller
    try {
      let value
      const modelRequest = (payload, onProgress) => callHostStream('aiEditStream', { ...payload, modelOptions },
        { timeoutMs: AI_HOST_TIMEOUT_MS, signal: controller?.signal, onProgress, onPhase: onProgress ? showModelPhase : undefined })
      const useChunks = !layoutOnly && selectionLines === null && (settings.chunked || chunked && doc.text.length > LONG_TEXT_CHUNK_THRESHOLD)
      if (useChunks) {
        const chunks = splitMarkdownChunks(doc.text, 3200)
        if (chunks.length === 0) throw Object.assign(new Error(t('文章为空，无法分段')), { code: 'text-required' })
        if (chunks.length > 8) throw Object.assign(new Error(`文章会拆成 ${chunks.length} 段，超过 8 段上限；先手动拆成几篇再改`), { code: 'too-many-chunks' })
        const rewritten = []
        const chunkModels = new Set()
        for (let index = 0; index < chunks.length; index += 1) {
          if (controller?.signal.aborted) return
          setPhase(t('第 {index}/{total} 段改写中', { index: index + 1, total: chunks.length }))
          const part = await modelRequest({
            draftId: doc.id,
            instruction: `${instruction}\n\n${styleInstruction}\n\n（这是全文第 ${index + 1}/${chunks.length} 段。只改写这一段，保持 Markdown 结构；不要输出 design；不要添加原文没有的事实。）`,
            text: chunks[index],
            purpose: 'copy',
            title: doc.meta.title,
            design: doc.design,
            meta: { author: doc.meta.author, digest: doc.meta.digest },
            history: [],
            styleGuide: doc.meta.styleGuide ?? DEFAULT_STYLE_GUIDE,
            styleMemory,
          })
          chunkModels.add(part.model?.model ?? '')
          if (part.textUnchanged === true) rewritten.push(chunks[index])
          else if (typeof part.text === 'string' && part.text.trim() !== '') rewritten.push(part.text.trim())
          else {
            throw Object.assign(new Error(`第 ${index + 1} 段没有返回改写结果，已取消，正文未改。`), { code: 'chunk-missing' })
          }
        }
        value = { model: { model: chunkModels.size === 1 ? [...chunkModels][0] : '' }, reply: `分段改写完成（${chunks.length} 段），版式未改。`, text: rewritten.join('\n\n') }
      } else {
        setPhase(t('模型生成中'))
        const effectiveInstruction = [
          instruction,
          layoutOnly ? '' : styleInstruction,
          selectionLines === null ? '' : '（只改写下面这部分，保持 Markdown 结构。）',
        ].filter(Boolean).join('\n\n')
        const imageHints = layoutOnly ? await layoutImageHints(sourceBlocks, includeThumbnail ? selectedBlock : -1) : []
        if (controller?.signal.aborted) return
        value = await modelRequest({
          draftId: doc.id,
          instruction: effectiveInstruction,
          text: selectionLines === null ? doc.text : scopeText,
          purpose: layoutOnly ? 'layout' : selectionLines !== null ? 'copy' : undefined,
          title: doc.meta.title,
          design: refiningPreview ? activeSuggestion.design : doc.design,
          meta: { author: doc.meta.author, digest: doc.meta.digest },
          history: messages.filter(message => !message.notice && ['user', 'assistant'].includes(message.role))
            .slice(-12).map(({ role, content }) => ({ role, content })),
          styleGuide: doc.meta.styleGuide ?? DEFAULT_STYLE_GUIDE,
          styleMemory,
          mode: layoutScope || refiningPreview ? 'refine' : fresh || settings.initial ? 'fresh' : 'refine',
          ...(layoutOnly ? { imageHints, layoutScope, lockedBlocks, styleReference,
            designIntent: settings.initial ? undefined : doc.meta.designIntent,
            visual: settings.poster ? 'poster' : describesArtwork(instruction) ? 'illustration' : undefined,
            variation: settings.variation === true } : {}),
        }, setProgress)
      }

      if (controller?.signal.aborted || !live.current) return
      const current = store.getDoc()
      if (current.id !== doc.id || current.text !== sentText || layoutLocks(current) !== locks || ((layoutOnly || value.design || value.meta) && !sameLayoutSource(current, doc))) {
        throw new Error(t('草稿在生成期间有改动，请重新生成'))
      }
      let nextText
      if (selectionLines !== null && value.textUnchanged !== true) {
        if (typeof value.text !== 'string' || value.text.trim() === '') {
          throw Object.assign(new Error(t('AI 没有返回选中段落的改写结果')), { code: 'selection-empty' })
        }
        const currentLines = current.text.split('\n')
        nextText = [
          ...currentLines.slice(0, sourceBlocks[effectiveScope[0]].lines[0]),
          ...value.text.trim().split('\n'),
          ...currentLines.slice(sourceBlocks[effectiveScope[1]].lines[1] + 1),
        ].join('\n')
      } else if (!layoutOnly && typeof value.text === 'string' && value.text.trim() !== '' && value.text !== current.text) {
        nextText = value.text
      }
      if (nextText === current.text) nextText = undefined
      let nextDesign
      if (selectionLines === null && value.design && typeof value.design === 'object') {
        if (value.design.custom !== undefined && value.design.custom !== null) {
          nextDesign = {
            custom: value.design.custom,
            overrides: value.design.overrides ?? {},
          }
        } else if (typeof value.design.themeId === 'string') {
          // Compatibility for an older Host still returning a theme id.
          nextDesign = { custom: customDesignFromLegacy(value.design), overrides: {} }
        }
      }
      const metaChanges = {}
      if (!layoutOnly && selectionLines === null) {
        for (const key of ['title', 'digest']) {
          if (typeof value.meta?.[key] === 'string' && value.meta[key] !== current.meta[key]) metaChanges[key] = value.meta[key]
        }
      }
      const nextMeta = Object.keys(metaChanges).length ? metaChanges : undefined

      const changes = []
      if (nextText !== undefined) changes.push(t('正文'))
      if (nextDesign !== undefined) changes.push(t('版式'))
      if (nextMeta !== undefined) changes.push(t('标题/摘要'))

      if (nextText !== undefined || nextDesign !== undefined || nextMeta !== undefined) {
        const layoutProposal = nextDesign !== undefined && (layoutOnly || (nextText === undefined && nextMeta === undefined))
        const proposal = {
          instruction,
          design: nextDesign,
          reply: selectionLines === null ? (value.reply || t('已修改')) : (value.reply ? `${scopeMode === 'section' ? t('已改写本节') : t('已改写选中段落')}。${value.reply}` : (scopeMode === 'section' ? t('已改写本节') : t('已改写选中段落'))),
          model: value.model?.model ?? '',
          parseError: value.parseError === true,
          layoutOnly: layoutProposal,
          stylePreset, scope: scopeMode,
          layoutScope,
          poster: settings.poster === true,
          skippedComponents: value.skippedComponents ?? 0,
          localArtwork: value.localArtwork === true,
          openingArtwork: value.openingArtwork === true,
          usedThumbnails: value.usedThumbnails,
          articleContext: value.articleContext,
          changes,
        }
        if (layoutProposal) {
          store.setAiLayouts(current, revising && doc.aiLayouts?.first
            ? { first: doc.aiLayouts.first, second: proposal }
            : { first: proposal })
          setLayoutChoice(revising ? 'second' : 'first')
        } else {
          setRewrite({ ...proposal, baseText: sentText, baseId: current.id, baseDesign: current.design, locks: layoutLocks(current),
            baseMeta: current.meta, text: nextText, meta: nextMeta, edits: planRewrite(sentText, nextText, current.meta, nextMeta),
            skipped: new Set() })
        }
        appendMessage({ role: 'assistant', content: proposal.reply, model: proposal.model, parseError: proposal.parseError })
        return true
      } else {
        const designRequest = layoutOnly || /设计|版式|排版|风格|海报|画册|杂志|创意|审美|模板|好看|丑/.test(instruction)
        appendMessage({
          role: 'assistant',
          content: designRequest && selectionLines === null
            ? `${value.reply || t('已修改')}（${t('模型只回了说明，没有返回可应用的版式；请再试一次，或直接说「改版式」。')}）`
            : (value.reply || t('已修改')),
          applied: changes,
          canUndo: false,
          model: value.model?.model ?? '',
          parseError: value.parseError === true,
        })
        if (value.skippedComponents > 0) toast(t('模型没有返回范围内可用的组件'), 'error')
        else if (designRequest && selectionLines === null) toast(t('模型没有返回版式，请再试一次'), 'error')
      }
    } catch (error) {
      if (!controller?.signal.aborted && live.current) {
        appendMessage({ role: 'error', content: t(error.message || '修改失败'), code: error.code })
        if (['model-selection-changed', 'reasoning-unavailable'].includes(error.code)) refreshModel()
        if (!settings.initial && ['model-failed', 'ai-timeout', 'host-timeout', 'host-unreachable', 'zcode-sampling-timeout',
          'response-truncated', 'invalid-layout-response', 'rewrite-limit', 'context-limit', 'model-selection-changed', 'reasoning-unavailable'].includes(error.code)) {
          setFailedRequest({ doc, instruction, layoutOnly, settings, selectionLines, selectedBlock, scopeMode, layoutTarget, layoutChoice, activeSuggestion, code: error.code })
        }
        if (layoutOnly && globalThis.wechatStudioHost?.call && ['zcode-sampling-timeout', 'no-llm', 'invalid-layout-response', 'response-truncated', 'context-limit'].includes(error.code)) {
          setHandoff({ source: doc, instruction, layoutScope, lockedBlocks, styleReference,
            design: refiningPreview ? activeSuggestion.design : doc.design,
            refine: Boolean(layoutScope || refiningPreview || lockedBlocks.length || !fresh), poster: settings.poster === true })
        }
      }
    } finally {
      abortRef.current = null
      if (live.current) {
        if (controller?.signal.aborted) appendMessage({ role: 'assistant', content: t('已取消'), notice: true })
        setBusy(false)
        setPhase('')
        requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }))
      }
    }
  }

  const canRetry = failedRequest && sameLayoutSource(failedRequest.doc, doc) && failedRequest.doc.id === doc.id
    && failedRequest.selectedBlock === selectedBlock && failedRequest.scopeMode === scopeMode && failedRequest.layoutTarget === layoutTarget
    && failedRequest.layoutChoice === layoutChoice && failedRequest.activeSuggestion === activeSuggestion
  const retryLastRequest = chunkedRetry => send(failedRequest.instruction, failedRequest.layoutOnly,
    { ...failedRequest.settings, retry: true, ...(chunkedRetry && { chunked: true }) })

  const submit = () => canRefinePreview ? send(input, true, { refinePreview: true }) : send(input, layoutChapter !== undefined)
  const confirmInitialBrief = async (draft) => {
    if (!savedBrief || busy) return
    const intent = normalizeDesignIntent(draft)
    if (!intent.direction) return
    const details = savedBrief.questions.flatMap(({ question }, index) => {
      const answer = typeof draft.answers?.[index] === 'string' ? draft.answers[index].trim().slice(0, 160) : ''
      return answer ? [`${question.slice(0, 90)} ${answer}`] : []
    })
    const instruction = ['按用户确认的初始方案只做排版，保留原文与已有图片。', intent.direction,
      intent.constraints ? `必须保留 ${intent.constraints}` : '', ...details].filter(Boolean).join('\n')
    if (await send(instruction, true, { initial: true })) {
      if (store.getDoc().id !== doc.id) return
      store.updateMeta({ initialDesignOffer: false, initialDesignClosed: true, designIntent: intent }, { history: false })
      setBriefOpen(false)
    }
  }

  const runAudit = async () => {
    if (!activeSuggestion?.design || busy || visualAbort.current || (activeSuggestion.layoutOnly && layoutChoice === 'current')) return
    const base = store.getDoc()
    const controller = new AbortController()
    visualAbort.current = controller
    const { signal } = controller
    let candidate = activeSuggestion
    let layouts = base.aiLayouts
    let selected = layoutChoice
    let round = Number.isInteger(candidate.visualRound) ? candidate.visualRound : 0
    const lockedBlocks = lockedLayoutIndexes()
    const checkSource = () => {
      signal.throwIfAborted()
      const current = store.getDoc()
      if (!live.current || current.id !== base.id || !sameLayoutSource(base, current)) throw new Error(t('草稿在生成期间有改动，请重新生成'))
    }
    const keepCandidate = revision => {
      if (!candidate.layoutOnly) { setRewrite(candidate); return }
      if (revision) selected = 'second'
      layouts = { ...layouts, [selected]: candidate }
      store.setAiLayouts(base, layouts, { flush: true })
      if (revision) setLayoutChoice(selected)
    }
    try {
      for (let count = 0; count < 3; count++) {
        checkSource()
        const previous = normalizeVisualAudit(candidate.visualAudit)
        const needsRevision = !previous.includes(null) && visualAuditNeedsRevision(previous)
        if (needsRevision) {
          setVisualProgress({ phase: 'revision', round: round + 1 })
          const fixes = previous.filter(review => review && review.score <= VISUAL_AUDIT_PASS_SCORE)
            .map(review => `- ${review.summary.slice(0, 100)}\n${review.fixes.map(fix => `  - ${fix.slice(0, 140)}`).join('\n')}`).join('\n')
          const revised = await callHostStream('aiEditStream', {
            draftId: base.id, text: candidate.text ?? base.text, purpose: 'layout', mode: 'refine',
            instruction: `按未过线的评审意见修订本版。沿用生成候选时的用户要求，评审意见与用户要求冲突时以用户要求为准。保留标题、原文、已上传图片、锁定范围和原有章节层级。节标题与本节正文保持在同一阅读列。优先解决阅读问题，只改意见涉及的字段和组件。\n${fixes}`,
            design: candidate.design, meta: { title: candidate.meta?.title ?? base.meta.title, author: base.meta.author, digest: candidate.meta?.digest ?? base.meta.digest },
            history: candidate.instruction ? [{ role: 'user', content: candidate.instruction }] : [],
            layoutScope: candidate.layoutScope, lockedBlocks, styleReference, styleGuide: base.meta.styleGuide,
            designIntent: base.meta.designIntent, adjustArtworkPlacement: true, modelOptions,
          }, { timeoutMs: AI_HOST_TIMEOUT_MS, signal })
          checkSource()
          if (!revised?.design?.custom || JSON.stringify(revised.design) === JSON.stringify(candidate.design)) {
            throw new Error(t('模型没有交付新版式，当前方案仍待通过审计。'))
          }
          candidate = { ...candidate, design: { custom: revised.design.custom, overrides: revised.design.overrides ?? {} },
            reply: revised.reply || candidate.reply, model: revised.model?.model ?? candidate.model, visualAudit: undefined, visualFrame: undefined }
          keepCandidate(true)
        }
        let sheet = null
        if (count === 0 && !needsRevision && previous.includes(null) && candidate.visualFrame) {
          sheet = currentSheet?.frameId === candidate.visualFrame.frameId ? currentSheet : await readAuditSheet(base.id, candidate.visualFrame)
          checkSource()
        }
        const sameSheet = Boolean(sheet)
        const reviewerIds = sameSheet ? VISUAL_AUDIT_REVIEWERS.filter((_, index) => previous[index] === null).map(({ id }) => id) : undefined
        if (!sameSheet) round++
        setVisualProgress({ phase: 'review', round })
        if (!sameSheet) {
          setVisualSheet(null)
          const rendered = await makeVisualAuditSheet(base, candidate, expandImageRefs, { date: formatDate(base.updatedAt), signal })
          checkSource()
          const frameId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
          const visualFrame = { frameId, slot: selected === 'second' ? 'second' : 'first', revision: VISUAL_AUDIT_REVISION }
          sheet = { ...visualFrame, ...rendered }
          if (candidate.layoutOnly) await saveAuditSheet(base.id, sheet).catch(() => false)
          checkSource()
          candidate = { ...candidate, visualFrame, visualRound: round, visualAudit: undefined }
          keepCandidate(false)
        }
        checkSource()
        setVisualSheet(sheet)
        const recordReviews = returned => {
          const current = store.getDoc()
          if (signal.aborted || !live.current || current?.id !== base.id || !sameLayoutSource(base, current)) return
          const existing = candidate.visualAudit ?? []
          const reviews = normalizeVisualAudit([...existing, ...returned]).filter(Boolean)
          if (reviews.length === existing.length) return
          candidate = { ...candidate, visualAudit: reviews, visualRound: round }
          keepCandidate(false)
        }
        const result = await callHostStream('visualAudit', { code: sheet.code, image: sheet.dataUrl.split(',')[1], reviewerIds, modelOptions },
          { timeoutMs: AI_HOST_TIMEOUT_MS, signal, onReview: review => recordReviews([review]) })
        checkSource()
        recordReviews(Array.isArray(result?.reviews) ? result.reviews : [])
        const reviews = candidate.visualAudit ?? []
        if (reviews.length < VISUAL_AUDIT_REVIEWERS.length) {
          toast(t(reviews.length > 0 ? '有评审未返回。补评会沿用这张校样和已有评分。' : '评审结果不齐。请用支持图片输入的模型重试审美审计。'), 'error')
          break
        }
        const scores = reviews.map(review => review.score).join(' / ')
        appendMessage({ role: 'assistant', notice: true,
          content: t('审美审计第 {round} 轮 · {scores}', { round, scores }) })
        if (visualAuditPassed(reviews)) { toast(t('三位评审均高于 8 分，可以应用版式。'), 'success'); break }
      }
    } catch (error) {
      if (!signal.aborted && live.current) toast(t(error.message || '审美审计失败'), 'error')
    } finally {
      visualAbort.current = null
      if (live.current) setVisualProgress(null)
    }
  }

  const reviewCard = activeSuggestion?.design && (!activeSuggestion.layoutOnly || layoutChoice !== 'current')
    ? h(VisualAuditCard, { proposal: activeSuggestion, busy, progress: visualProgress, onReview: runAudit,
      canResume: Boolean(currentSheet), onCancel: () => visualAbort.current?.abort(), onDownload: currentSheet ? () => {
        const bytes = Uint8Array.from(atob(currentSheet.dataUrl.split(',')[1]), char => char.charCodeAt(0))
        downloadFile('wechat-visual-audit.jpg', bytes, 'image/jpeg')
      } : null }) : null

  const applying = React.useRef(false)
  const recordDecision = (candidate, type) => {
    const task = candidate.layoutOnly ? 'layout' : candidate.design || candidate.offeredDesign ? 'mixed' : 'rewrite'
    appendStyleEvent({ docId: doc.id, type, task, model: candidate.model, instruction: candidate.instruction,
      stylePreset: candidate.stylePreset, scope: candidate.scope }).then(refreshMemory).catch(() => {})
  }
  const applyPending = async () => {
    const pending = activeSuggestion
    if (pending === null || (pending.layoutOnly && layoutChoice === 'current')) return
    if (applying.current || (pending.design && !visualAuditPassed(pending.visualAudit))) return
    if (!pending.layoutOnly && !pending.design && pending.edits.length === pending.skipped.size) return
    applying.current = true
    setSavingEdit(true)
    try {
      await commitSuggestion(pending)
    } finally {
      applying.current = false
      if (live.current) setSavingEdit(false)
    }
  }

  const commitSuggestion = async pending => {
    if (typeof takeSnapshot === 'function') {
      try { await takeSnapshot('before-ai') } catch { /* snapshot is best-effort */ }
    }
    const applied = []
    const patch = {}
    const current = store.getDoc()
    if (!live.current) return
    const stale = pending.layoutOnly ? !sameLayoutSource(doc, current)
      : current.text !== pending.baseText || layoutLocks(current) !== pending.locks
        || current.meta.styleGuide !== pending.baseMeta.styleGuide
        || (pending.design && current.design !== pending.baseDesign)
        || (pending.meta || pending.design) && ['title', 'author', 'digest'].some(key => current.meta[key] !== pending.baseMeta[key])
    if (current.id !== pending.baseId || stale) {
      clearPending()
      toast(t('草稿在生成期间有改动，请重新生成'), 'error')
      return
    }
    if (!pending.layoutOnly) {
      const selected = selectRewrite(current.text, pending.edits, pending.skipped)
      if (selected.text !== undefined) { patch.text = selected.text; applied.push(t('正文')) }
      if (selected.meta) { patch.meta = { ...current.meta, ...selected.meta }; applied.push(t('标题/摘要')) }
    }
    if (pending.design !== undefined) { patch.design = pending.design; applied.push(t('版式')); setFresh(false) }
    if (patch.text !== undefined) {
      const beforeBlocks = parseArticle(current.text).blocks
      const afterBlocks = parseArticle(patch.text).blocks
      const beforeHashes = new Set(beforeBlocks.map(block => hashBlock(block.text)))
      const afterHashes = new Set(afterBlocks.map(block => hashBlock(block.text)))
      const changed = afterBlocks.map(block => hashBlock(block.text)).filter(hash => !beforeHashes.has(hash))
      const known = Array.isArray(current.meta.aiHashes) ? current.meta.aiHashes : []
      patch.meta = {
        ...current.meta,
        ...(patch.meta ?? {}),
        aiHashes: [...new Set([...known, ...changed])].filter(hash => afterHashes.has(hash)),
      }
    }
    if (Object.keys(patch).length > 0) store.updateDoc(state => ({ ...state, ...patch }))
    recordDecision(pending, pending.skipped?.size ? 'partial' : 'accepted')
    appendMessage({
      role: 'assistant',
      content: t('已应用所选修改'),
      notice: true,
      applied,
      canUndo: Object.keys(patch).length > 0,
      model: pending.model,
      parseError: pending.parseError,
    })
    if (Object.keys(patch).length > 0) toast(t('已应用 AI 修改：{parts}', { parts: applied.join('、') }), 'success')
    clearPending()
  }

  const discardPending = () => {
    if (pending === null) return
    appendMessage({ role: 'assistant', content: t('已放弃这次 AI 修改'), notice: true })
    recordDecision(activeSuggestion, 'discarded')
    clearPending()
  }

  const copyPrompts = [t('压缩措辞，保留原意'), t('标题更有冲击力'), t('加一个小节标题')]
  const designPrompts = [t('按内容重新精排'), t('雾蓝水彩背景，章节配细线手绘'), t('仿活字刊物，加纸张纹理和几何分隔'), t('做成画册感'), t('做成海报感')]
  const suggestions = canScope && scopeMode !== 'document' ? copyPrompts : [...copyPrompts.slice(0, 1), ...designPrompts, ...copyPrompts.slice(1)]
  const handoffReady = handoff !== null && !busy && sameLayoutSource(handoff.source, doc)
  const copyHandoff = async () => {
    const request = [
      '/wechat-layout',
      '只做版式设计。保留原稿的标题、正文、段落顺序和图片引用。先用排版审校工具检查，最后把原稿和版式送回工作台，供我作为新草稿预览。',
      handoff.poster ? '开场用插画海报。' : '',
      doc.meta.title ? `使用文章标题「${doc.meta.title}」。` : '',
      handoff.layoutScope ? `只调整正文第 ${handoff.layoutScope.start} 至 ${handoff.layoutScope.end} 块。` : '',
      handoff.lockedBlocks.length ? `保留这些锁定正文块的编排：${handoff.lockedBlocks.join('、')}。` : '',
      handoff.refine ? `沿用当前版式和范围外的组件。当前版式 JSON 为 ${JSON.stringify(designArtworkBrief(handoff.design))}。` : '',
      handoff.styleReference ? `参考图配色：${[handoff.styleReference.background, handoff.styleReference.accent, ...handoff.styleReference.palette].filter(Boolean).join('、')}。` : '',
      handoff.styleReference?.layoutEnabled ? `参考图版式：${referenceLayoutLabels(handoff.styleReference.layout).join('、')}。按原稿的篇幅和内容选择适用的版式。` : '',
      `排版要求\n${handoff.instruction}`,
      `原稿 Markdown\n${doc.text}`,
    ].filter(Boolean).join('\n\n')
    try {
      await copyPlainText(request)
      toast(t('已复制排版请求，可粘贴到 ZCode 对话。'), 'success')
    } catch { setHandoffText(request) }
  }

  return h('div', { className: 'ws-chat' },
    h('div', { className: 'ws-card-head' },
      h(Icon, { name: 'chat', size: 14 }),
      h('span', null, t('AI 对话修改')),
      working ? h('span', { className: 'ws-badge' }, t('修改中')) : null,
    ),
    h(AiModelControls, { model: modelInfo, choice: modelOptions?.effort ?? '', busy,
      onRefresh: refreshModel, onEffort: effort => setModelChoice(effort ? { provider: modelInfo.provider, model: modelInfo.model, effort } : null) }),
    pending === null && doc.text.trim() !== '' ? (
      briefOpen ? h(InitialDesignCard, { key: initialBriefKey, brief: savedBrief, draft: briefRecord?.draft, onEdit: updateBriefDraft, working: briefRunning, busy,
        phase, articleContext: briefRecord?.articleContext,
        onStart: startInitialBrief, onConfirm: confirmInitialBrief,
        onSkip: () => { briefAbort.current?.abort(); setBriefOpen(false); store.updateMeta({ initialDesignClosed: true }, { history: false }) } })
        : h(Button, { icon: 'sparkles', variant: 'ghost', disabled: busy, onClick: startInitialBrief }, t('拟初始方案'))
    ) : null,
    historyError ? h('p', { className: 'ws-hint danger', role: 'status' }, t('对话记录未能写入或读取，可先复制当前消息。')) : null,
    historyLoading ? h('p', { className: 'ws-hint', role: 'status' }, t('正在读取对话记录…'))
      : messages.length === 0
      ? h('div', { className: 'ws-chat-empty' },
        h('p', null, t('告诉 AI 想用的画风，以及图案放在整页、标题旁还是某一节。')),
        h('div', { className: 'ws-chips' },
          suggestions.map(text => h('button', {
            key: text,
            type: 'button',
            className: 'ws-chip',
            onClick: () => send(text, designPrompts.includes(text), { poster: text === t('做成海报感') }),
          }, text)),
        ),
      )
      : h('div', { className: 'ws-chat-history' },
        h('div', { className: 'ws-chat-history-actions' },
          h('button', { type: 'button', className: 'ws-link', onClick: () => copyMessage(messages.map(message =>
            `${t(message.role === 'user' ? '我' : message.role === 'error' ? '错误' : 'AI')}\n${message.content}`).join('\n\n')) }, t('复制本稿对话')),
          !followLatest ? h('button', { type: 'button', className: 'ws-link', onClick: scrollToLatest }, t('跳到最新')) : null,
        ),
        h('div', { className: 'ws-chat-list', ref: listRef, onScroll: trackScroll, role: 'region', tabIndex: 0, 'aria-label': t('AI 对话记录') },
        messages.map((message, index) => h('div', { key: message.id, className: 'ws-msg ' + message.role },
          h('div', { className: 'ws-msg-body' }, message.content),
          h('button', { type: 'button', className: 'ws-link ws-copy-message', onClick: () => copyMessage(message.content) }, t('复制消息')),
          message.applied && message.applied.length > 0
            ? h('div', { className: 'ws-msg-tags' },
              message.applied.map(tag => h('span', { key: tag, className: 'ws-msg-tag' }, tag)),
              message.canUndo && index === messages.length - 1 && store.canUndo ? h('button', {
                type: 'button',
                className: 'ws-link',
                onClick: () => { store.undo(); toast('已撤销这次修改') },
              }, t('撤销')) : null,
            )
            : null,
          message.model ? h('div', { className: 'ws-msg-model' }, message.model) : null,
          message.parseError ? h('div', { className: 'ws-msg-model' }, t('模型没有按结构返回，只显示了说明')) : null,
        )),
        working ? h('div', { className: 'ws-msg assistant typing', role: 'status' },
          h('span', { className: 'ws-typing-dot' }), h('span', { className: 'ws-typing-dot' }), h('span', { className: 'ws-typing-dot' }),
          h('span', { className: 'ws-msg-body' }, progress > 0 ? t('模型已生成 {chars} 字…', { chars: progress }) : (phase === '' ? t('正在按你的要求修改…') : phase)),
        ) : null,
        ),
      ),
    h('div', { className: 'ws-chat-compose' },
      canRetry ? h('div', { className: 'ws-row ws-ai-retry' },
        h(Button, { variant: 'ghost', disabled: busy, onClick: () => retryLastRequest(false) }, t('重试上次请求')),
        !failedRequest.layoutOnly && failedRequest.selectionLines === null && doc.text.length > LONG_TEXT_CHUNK_THRESHOLD
          ? h(Button, { variant: 'ghost', disabled: busy, onClick: () => retryLastRequest(true) }, t('分段重试')) : null,
      ) : null,
      h('textarea', {
        ref: inputRef,
        className: 'ws-input ws-textarea',
        rows: 2,
        value: input,
        placeholder: canRefinePreview ? t('例如：把这版的背景再淡一点') : t('例如：整页用米白纸纹，第二节引文后画一条细墨线'),
        onChange: event => setInput(event.target.value),
        onKeyDown: event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent?.isComposing && event.keyCode !== 229) {
            event.preventDefault()
            submit()
          }
        },
      }),
      h('div', { className: 'ws-row' },
        h(Button, { variant: 'primary', disabled: busy || (pending !== null && !canRefinePreview) || input.trim() === '', onClick: submit },
          busy ? t('修改中…') : canRefinePreview ? t('继续改这版') : t('发送')),
        h(Button, { icon: 'palette', disabled: busy || referenceBusy || pending !== null || doc.text.trim() === '',
          onClick: () => send(input.trim() || t(styleReference?.layoutEnabled ? '按参考图的结构和配色排版，保留原稿文字' : '按内容重新精排'), true) }, t('只排版')),
        h(Button, { icon: 'image', disabled: busy || pending !== null || hasLockedLayout || layoutChapter !== undefined || doc.text.trim() === '', onClick: () => send(input.trim() || t('做成插画海报，配色和构图贴合文章'), true, { poster: true }) }, t('海报插画')),
        selectedEntry !== undefined ? h(Button, { disabled: busy || pending !== null, onClick: () => send(input.trim() || t('重排本节，让标题、正文和配图区分清楚'), true, { section: true }) }, t('重排本节')) : null,
        selectedEntry !== undefined ? h(Button, { variant: 'ghost', disabled: busy, onClick: lockLayout }, pinnedSections.includes(activeSectionKey) ? t('解锁本节版式') : t('锁定本节版式')) : null,
        working ? h(Button, { variant: 'ghost', onClick: () => abortRef.current?.abort() }, t('取消')) : null,
        h('span', { className: 'ws-hint' }, t('Enter 发送，Shift+Enter 换行')),
      ),
      h('div', { className: 'ws-ai-brief' },
        chapters.length > 0 ? h('label', { className: 'ws-field' },
          h('span', { className: 'ws-field-label' }, t('排版范围')),
          h('select', { className: 'ws-input', value: String(layoutChapter?.start ?? 'all'), disabled: busy,
            onChange: event => setLayoutTarget(event.target.value) },
          h('option', { value: 'all' }, t('整篇')),
          chapters.map(({ start, level, label }) => h('option', { key: start, value: String(start) },
            label === '' ? t('开头段落') : `${level > 2 ? '↳ ' : ''}${label}`)))) : null,
        h('input', { type: 'file', ref: referenceInput, accept: EDITORIAL_IMAGE_TYPES, onChange: readReference, hidden: true }),
        h(Button, { icon: 'image', disabled: busy || referenceBusy, onClick: () => referenceInput.current?.click() },
          t(referenceBusy ? '读取中…' : styleReference ? '替换风格参考图' : '上传风格参考图')),
        styleReference ? h('div', { className: 'ws-reference' },
          h('div', { className: 'ws-reference-colors' }, [...new Set([styleReference.background, styleReference.accent, ...styleReference.palette].filter(Boolean))]
            .map(color => h('span', { key: color, style: { backgroundColor: color }, title: color, 'aria-label': color }))),
          h('span', { className: 'ws-hint' }, t('参考图在本机分析')),
          h('button', { type: 'button', className: 'ws-link', disabled: busy, onClick: () => store.updateMeta({ designReference: null }) }, t('移除参考')),
          referenceCues.length > 0 ? h('div', { className: 'ws-reference-layout' },
            h(Toggle, { label: t('参考版式结构'), checked: styleReference.layoutEnabled, disabled: busy || referenceBusy,
              onChange: layoutEnabled => store.updateMeta({ designReference: { ...styleReference, layoutEnabled } }) }),
            h('p', { className: 'ws-hint' }, referenceCues.map(label => t(label)).join(' · ')),
          ) : h('p', { className: 'ws-hint ws-reference-layout' }, t('已提取配色。带标题和正文的整页截图能提供更多版式线索。')),
        ) : null,
      ),
    ),
    handoffReady ? h('div', { className: 'ws-card ws-zcode-handoff' },
      h(Button, { icon: 'copy', onClick: copyHandoff }, t('复制 ZCode 排版请求')),
      h('p', { className: 'ws-hint' }, t('将请求粘贴到 ZCode 对话，新方案会送回工作台。')),
      handoffText ? h('textarea', { className: 'ws-input ws-textarea', 'aria-label': t('ZCode 排版请求'),
        readOnly: true, rows: 5, value: handoffText, onFocus: event => event.currentTarget.select() }) : null,
    ) : null,
    pending?.layoutOnly === true
      ? h('div', { className: 'ws-diff-card ws-layout-candidates' },
        h('div', { className: 'ws-diff-head' }, h(Icon, { name: 'palette', size: 14 }), h('span', null, t('预览 AI 版式'))),
        h('div', { className: 'ws-row', role: 'group', 'aria-label': t('对比版式') },
          [['current', t('当前')], ['first', t('方案 A')], ...(alternate ? [['second', t('方案 B')]] : [])].map(([key, label]) => h('button', {
            key, type: 'button', className: 'ws-chip' + (layoutChoice === key ? ' on' : ''), 'aria-pressed': layoutChoice === key,
            disabled: visualProgress !== null,
            onClick: () => setLayoutChoice(key),
          }, label))),
        layoutChoice === 'current' ? null : h('div', { className: 'ws-layout-description' },
          h('p', null, activeSuggestion.reply),
          activeSuggestion.articleContext === 'outline' ? h('p', { className: 'ws-hint' }, t('本轮按全稿提纲和摘句排版。')) : null,
          activeSuggestion.localArtwork ? h('p', { className: 'ws-hint' }, t('主视觉由本地插画补全')) : null,
          activeSuggestion.skippedComponents ? h('p', { className: 'ws-hint' }, t('{count} 个组件范围无效或触及锁定内容，已略过', { count: activeSuggestion.skippedComponents })) : null,
          activeSuggestion.usedThumbnails === false ? h('p', { className: 'ws-hint' }, t('当前模型使用了图片尺寸和图注')) : null,
        ),
        layoutChoice === 'current' ? null : h(LayoutChanges, { key: `changes-${layoutChoice}`, current: doc.design, candidate: activeSuggestion.design,
          other: alternate ? (layoutChoice === 'first' ? alternate.design : pending.design) : null,
          otherLabel: t(layoutChoice === 'first' ? '方案 B' : '方案 A'), blocks: sourceBlocks }),
        candidateReview === null ? null : h(LayoutReviewCard, {
          key: layoutChoice, review: candidateReview, busy, onWidth: props.onCandidateReviewWidth, onLocate: props.onLocateReviewBlock,
          onRepair: () => {
            const notes = candidateReview.issues.filter(issue => issue.designFix).slice(0, 12).map(issue =>
              `${issue.block === null ? '整篇' : `正文第 ${issue.block} 块`} ${issue.message}。${issue.suggestion}`)
            send(`修整当前方案在 ${candidateReview.viewport} px 手机宽度下的问题。保留标题、正文、图片及锁定范围。\n${notes.join('\n')}`, true, { refinePreview: true })
          },
        }),
        reviewCard,
        h('div', { className: 'ws-row' },
          h(Button, { variant: 'primary', disabled: busy || layoutChoice === 'current' || !visualAuditPassed(activeSuggestion.visualAudit), onClick: applyPending }, t('应用所选版式')),
          h(Button, { variant: 'ghost', disabled: busy, onClick: () => send(pending.instruction, true, {
            variation: true, range: pending.layoutScope, poster: pending.poster,
          }) }, t('再生成一版')),
          props.onShowPreview ? h(Button, { variant: 'ghost', onClick: props.onShowPreview }, t('看手机预览')) : null,
          h(Button, { variant: 'ghost', disabled: busy, onClick: discardPending }, t('放弃')),
        ),
      ) : pending !== null
      ? h('div', { className: 'ws-diff-card' },
        h('div', { className: 'ws-diff-head' },
          h(Icon, { name: 'sparkles', size: 14 }),
          h('span', null, t('AI 建议修改')),
        ),
        h(RewriteReview, { suggestion: pending, busy, onSkip: skipped => {
          // A visual audit covers exactly one version of the copy.
          skipped = linkedRewriteSkips(pending.edits, skipped)
          const originalDesign = pending.offeredDesign ?? pending.design
          setRewrite({ ...pending, skipped, offeredDesign: originalDesign,
            design: skipped.size ? undefined : originalDesign,
            visualAudit: undefined, visualFrame: undefined, visualRound: 0 })
        } }),
        pending.offeredDesign && pending.skipped.size ? h('p', { className: 'ws-hint' },
          t('部分采用时沿用当前版式。全选后可重新审查建议版式。')) : null,
        pending.design !== undefined
          ? h('p', { className: 'ws-hint' }, t('版式：{theme}', { theme: (() => {
            return t(pending.design.custom?.name || 'AI 自定义')
          })() }))
          : null,
        reviewCard,
        h('div', { className: 'ws-row' },
          h(Button, { variant: 'primary', disabled: busy || (!pending.design && pending.edits.length === pending.skipped.size) || (pending.design && !visualAuditPassed(pending.visualAudit)), onClick: applyPending }, t('应用修改')),
          h(Button, { variant: 'ghost', disabled: busy, onClick: discardPending }, t('放弃')),
        ),
      )
      : null,
    canScope || stylePreset !== '' || doc.text.trim() !== ''
      ? h('div', { className: 'ws-chat-compose-option' },
        canScope
          ? h('div', { className: 'ws-scope-row' },
            h('span', { className: 'ws-hint' }, `${t('当前选中')}：${selectedPreview.slice(0, 20)}${selectedPreview.length > 20 ? '…' : ''}`),
            h('button', { type: 'button', className: 'ws-chip' + (scopeMode === 'selection' ? ' on' : ''), onClick: () => setScopeMode('selection') }, t('选中段')),
            h('button', { type: 'button', className: 'ws-chip' + (scopeMode === 'section' ? ' on' : ''), onClick: () => setScopeMode('section') }, t('本节')),
            h('button', { type: 'button', className: 'ws-chip' + (scopeMode === 'document' ? ' on' : ''), onClick: () => setScopeMode('document') }, t('整篇')),
          )
          : null,
        h('div', { className: 'ws-scope-row' },
          h(Toggle, { label: t('全新设计（不沿用当前版式）'), checked: fresh, onChange: setFresh }),
        ),
        selectedEntry?.type === 'image' && expandImageRefs(selectedEntry.src).startsWith('data:image/') ? h('div', { className: 'ws-scope-row' },
          h(Toggle, { label: t('将当前选图的缩略图发给模型'), checked: includeThumbnail,
            onChange: checked => setThumbnailConsent(checked ? { docId: doc.id, index: selectedBlock, src: selectedEntry.src } : null) })) : null,
        h('div', { className: 'ws-scope-row' },
          h('span', { className: 'ws-hint' }, t('语气')),
          [['', t('原样')], ['concise', t('更克制')], ['spoken', t('更口语')], ['shorter', t('更短')]].map(([id, label]) => h('button', {
            key: id || 'default',
            type: 'button',
            className: 'ws-chip' + (stylePreset === id ? ' on' : ''),
            onClick: () => setStylePreset(id),
          }, label)),
        ),
        h(PresetSuggestion, { docId: doc.id, onSelect: setStylePreset }),
        scopeLocked || (effectiveScope === null && documentLocked)
          ? h('p', { className: 'ws-hint ws-error-text' }, scopeLocked ? t('范围里有锁定段落；先在预览里解锁') : t('全文有锁定段落；先解锁或只改选中段/本节'))
          : null,
        h('p', { className: 'ws-hint' }, t('预估约 {tokens} tokens（按字符粗算）', {
          tokens: (sourceEstimate + estimateAiTokens(input)).toLocaleString(),
        })),
      )
      : null,
    doc.text.length > LONG_TEXT_CHUNK_THRESHOLD
      ? h('div', { className: 'ws-chat-compose-option' },
        h(Toggle, {
          label: `长文分段改写（约 ${splitMarkdownChunks(doc.text, 3200).length} 段，只改正文）`,
          checked: chunked,
          onChange: setChunked,
        }),
        chunked ? h('p', { className: 'ws-hint' }, t('会按小节拆成多段分别调用模型，耗时和费用更高；版式不会变。')) : null,
      )
      : null,
    messages.length > 0
      ? h('div', { className: 'ws-chips' }, suggestions.slice(0, 4).map(text => h('button', {
        key: text,
        type: 'button',
        className: 'ws-chip',
          onClick: () => send(text, designPrompts.includes(text), { poster: text === t('做成海报感') }),
      }, text)))
      : null,
    memoryEvents.length > 0
      ? h('div', { className: 'ws-memory' },
        h('div', { className: 'ws-memory-head' },
          h(Icon, { name: 'sparkles', size: 12 }),
          h('span', null, t('本稿 AI 风格记忆')),
          h('span', { className: 'ws-badge' }, t('最近 {count} 次', { count: memoryEvents.length })),
        ),
        h('details', { className: 'ws-model-decisions' },
          h('summary', null, t('按模型查看采用情况')),
          h('table', null,
            h('thead', null, h('tr', null, [t('模型与任务'), t('全部采用'), t('部分采用'), t('放弃')].map(label => h('th', { key: label }, label)))),
            h('tbody', null, summarizeStyleEvents(memoryEvents).map((row, index) => h('tr', { key: index },
              h('th', { scope: 'row' }, row.model || t('模型未记录'), h('small', null,
                row.task === 'layout' ? t('排版') : row.task === 'rewrite' ? t('改写') : row.task === 'mixed' ? t('改写与排版') : t('任务未记录'))),
              h('td', null, row.accepted), h('td', null, row.partial), h('td', null, row.discarded),
            ))),
          ),
          h('p', { className: 'ws-hint' }, t('按本稿最近的操作统计，撤销不回退计数。仅全部采用的指令会用于后续生成。')),
        ),
        h('p', { className: 'ws-hint' }, memoryEvents.filter(item => item.type === 'accepted').slice(0, 3).map(item => item.instruction).join(' / ') || t('还没有采用记录')),
        h('button', { type: 'button', className: 'ws-link', onClick: () => { clearStyleEvents(doc.id).then(refreshMemory).catch(() => {}) } }, t('清空本稿记忆')),
      )
      : null,
  )
}

function AiModelControls({ model, choice, busy, onRefresh, onEffort }) {
  const efforts = model?.efforts ?? []
  const currentEffort = efforts.find(entry => entry.id === model?.reasoningEffort)
  const name = model?.available === false ? t('当前宿主没有可用模型')
    : model?.kind === 'zcode' ? t('ZCode 当前任务模型') : model?.name ?? t('宿主默认模型')
  return h('section', { className: 'ws-ai-model', 'aria-label': t('模型与上下文') },
    h('div', { className: 'ws-ai-model-head' },
      h('strong', { title: name }, name),
      h('button', { type: 'button', className: 'ws-link', disabled: busy, onClick: onRefresh }, t('刷新模型信息')),
    ),
    model?.contextWindow ? h('p', { className: 'ws-hint' }, t('模型上下文 {count} tokens', { count: model.contextWindow.toLocaleString() })) : null,
    efforts.length > 0 ? h('label', { className: 'ws-ai-effort' },
      h('span', null, t('工作台推理等级')),
      h('select', { className: 'ws-input', value: choice, disabled: busy, onChange: event => onEffort(event.target.value) },
        h('option', { value: '' }, currentEffort ? t('跟随宿主（{level}）', { level: currentEffort.name }) : t('跟随宿主')),
        efforts.map(entry => h('option', { value: entry.id, key: entry.id }, entry.name)),
      ),
    ) : model?.kind === 'zcode' ? h('p', { className: 'ws-hint' }, t('推理等级随 ZCode 任务的模型设置。')) : null,
  )
}

const THEME_DNA_KEY = 'dsh.wechat-studio.themeDna.v1'

function loadDnaPresets() {
  try {
    const parsed = JSON.parse(localStorage.getItem(THEME_DNA_KEY) ?? '[]')
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item.id === 'string' && item.overrides) : []
  } catch {
    return []
  }
}

function InitialDesignCard({ brief, draft, onEdit, working, busy, phase, articleContext, onStart, onConfirm, onSkip }) {
  const direction = draft?.direction ?? brief?.direction ?? ''
  const constraints = draft?.constraints ?? ''
  const answers = draft?.answers ?? {}
  const setAnswer = (index, value) => onEdit({ answers: { ...answers, [index]: value } })
  return h('section', { className: 'ws-visual-audit ws-initial-design', 'aria-label': t('初始排版提案') },
    h('div', { className: 'ws-card-head' }, h(Icon, { name: 'sparkles', size: 14 }), h('strong', null, t('初始排版提案'))),
    working ? h('p', { className: 'ws-hint', role: 'status' }, phase || t('AI 正在读稿并拟定方案…')) : null,
    brief ? h(React.Fragment, null,
      articleContext === 'outline' ? h('p', { className: 'ws-hint' }, t('本提案依据全稿提纲和摘句。')) : null,
      h('label', { className: 'ws-field' }, h('span', null, t('设计方向')),
        h('textarea', { className: 'ws-input ws-initial-direction', value: direction, rows: 3, maxLength: 650, disabled: busy,
          onChange: event => onEdit({ direction: event.target.value }) })),
      h('label', { className: 'ws-field' }, h('span', null, t('必须保留的要求')),
        h('textarea', { className: 'ws-input', value: constraints, rows: 2, maxLength: 360, disabled: busy,
          placeholder: t('例如保留两张原图，正文用单栏'), onChange: event => onEdit({ constraints: event.target.value }) })),
      ...brief.questions.map(({ question, options }, index) => h('div', { key: question, className: 'ws-initial-question' },
        h('label', { htmlFor: `ws-initial-answer-${index}` }, question),
        h('div', { className: 'ws-chips' }, options.map(option => h('button', { type: 'button', key: option,
          className: 'ws-chip' + (answers[index] === option ? ' on' : ''), 'aria-pressed': answers[index] === option, disabled: busy,
          onClick: () => setAnswer(index, answers[index] === option ? '' : option) }, option))),
        h('input', { className: 'ws-input', id: `ws-initial-answer-${index}`, value: answers[index] ?? '', maxLength: 160, disabled: busy,
          placeholder: t('也可填写自己的要求'), onChange: event => setAnswer(index, event.target.value) }),
      )),
    ) : null,
    h('div', { className: 'ws-row' },
      brief ? h(Button, { variant: 'primary', disabled: busy || !direction.trim(), onClick: () => onConfirm({ direction, constraints, answers }) }, t('确认方案并排版'))
        : !working ? h(Button, { variant: 'primary', disabled: busy, onClick: onStart }, t('重新拟方案')) : null,
      h(Button, { variant: 'ghost', onClick: onSkip, disabled: busy && !working }, t('跳过提案')),
    ),
  )
}

function VisualAuditCard({ proposal, busy, progress, canResume, onReview, onCancel, onDownload }) {
  const reviews = normalizeVisualAudit(proposal.visualAudit)
  const passed = visualAuditPassed(reviews)
  const begun = proposal.visualRound > 0
  const completed = reviews.filter(Boolean).length
  return h('section', { className: 'ws-visual-audit', 'aria-label': t('视觉审美审计') },
    h('div', { className: 'ws-card-head' }, h(Icon, { name: 'sparkles', size: 14 }),
      h('strong', null, t('视觉审美审计')),
      begun ? h('span', { className: 'ws-badge' + (passed ? ' ok' : '') }, t(passed ? '已通过' : '待通过')) : null),
    progress ? h('p', { className: 'ws-hint', role: 'status' }, progress.phase === 'revision'
      ? t('按评审意见修订第 {round} 版…', progress)
      : t('第 {round} 轮 · 已收到 {count}/{total} 份评审', { ...progress, count: completed, total: reviews.length })) : null,
    begun ? h('ul', { className: 'ws-visual-reviews' }, VISUAL_AUDIT_REVIEWERS.map(({ id, title }, index) => {
      const review = reviews[index]
      return h('li', { key: id },
        h('div', null, h('strong', null, t(title)), h('span', null, review ? `${review.score} / 10` : t('评审未返回'))),
        review ? h('p', null, review.summary) : null,
        review?.fixes.length ? h('ul', null, review.fixes.map((fix, index) => h('li', { key: index }, fix))) : null,
      )
    })) : h('p', { className: 'ws-hint' }, t('审计会把手机预览图发给评审模型。三位独立评审都高于 8 分，才可应用版式。')),
    h('div', { className: 'ws-row' },
      progress ? h(Button, { onClick: onCancel }, t('停止审计'))
        : !passed ? h(Button, { variant: 'primary', disabled: busy, onClick: onReview },
          t(canResume && begun && reviews.includes(null) ? '补齐缺席评审' : begun ? '继续修订与审计' : '开始审美审计')) : null,
      onDownload ? h(Button, { variant: 'ghost', onClick: onDownload }, t('保存审计图')) : null,
    ),
  )
}

/** Sample the palette and, for layout references, the visible page geometry. */
function extractDnaPalette(dataUrl, includeLayout = false) {
  return loadImage(dataUrl).then(image => {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 160 / image.width, 640 / image.height)
    canvas.width = includeLayout ? Math.max(1, Math.round(image.width * scale)) : 96
    canvas.height = includeLayout ? Math.max(1, Math.round(image.height * scale)) : 96
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (context === null) throw new Error(t('当前环境无法读取参考图'))
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data
    const colors = paletteFromPixels(pixels)
    return includeLayout ? { ...colors, layout: analyzeReferenceLayout(pixels, canvas.width, canvas.height, colors.background) } : colors
  })
}

function AccountAssets({ store, scope, label, toast, activePreview }) {
  const [items, setItems] = React.useState([])
  const [name, setName] = React.useState('')
  const [note, setNote] = React.useState('')
  const [query, setQuery] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const [confirm, setConfirm] = React.useState(null)
  const [open, setOpen] = React.useState(false)
  const [error, setError] = React.useState(false)
  React.useEffect(() => {
    if (!open) return
    let active = true
    setBusy(true)
    listAccountAssets(scope).then(rows => {
      if (!active) return
      setError(!rows)
      setItems(rows ?? [])
    }).catch(() => { if (active) setError(true) }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [scope, open])
  const save = async () => {
    if (busy || !name.trim()) return
    setBusy(true)
    try {
      const doc = store.getDoc()
      const row = await saveAccountAsset(scope, note.trim() ? { name, note } :
        { name, preset: createDesignStyle(name, doc.design), guide: doc.meta.styleGuide })
      if (!row) { toast(t('风格未能写入本机。'), 'error'); return }
      setItems(list => [row, ...list])
      setName('')
      setNote('')
      setQuery('')
      setConfirm(null)
    } finally { setBusy(false) }
  }
  const remove = async id => {
    setBusy(true)
    try {
      if (await removeAccountAsset(scope, id)) setItems(list => list.filter(item => item.id !== id))
      else toast(t('未能删除本地资料'), 'error')
      setConfirm(null)
    } finally { setBusy(false) }
  }
  const shown = items.filter(row => [row.name, row.note ?? ''].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  return h('details', { className: 'ws-account-assets', onToggle: event => setOpen(event.currentTarget.open) },
    h('summary', { className: 'ws-link' }, t('本账号品牌与资料') + ' · ' + label),
    h('p', { className: 'ws-hint' }, t('填写资料可保存笔记。留空则保存本稿通用版式和编辑规范。笔记不会自动发给模型。')),
    h('input', { className: 'ws-input', maxLength: 48, placeholder: t('资料名称'), 'aria-label': t('资料名称'), value: name, disabled: busy, onChange: e => setName(e.target.value) }),
    h('textarea', { className: 'ws-input', rows: 3, maxLength: 4000, placeholder: t('资料正文或来源'), 'aria-label': t('资料正文或来源'), value: note, disabled: busy, onChange: e => setNote(e.target.value) }),
    h(Button, { onClick: save, disabled: busy || error || !name.trim() || (!note.trim() && Boolean(activePreview)) },
      note.trim() ? t('保存账号资料') : t('保存账号风格')),
    error ? h('p', { className: 'ws-error-text' }, t('本地资料读取失败，请重新打开。')) : null,
    h('input', { className: 'ws-input', placeholder: t('搜索本账号资料'), 'aria-label': t('搜索本账号资料'), value: query, onChange: e => setQuery(e.target.value) }),
    h('div', { style: { maxHeight: '260px', overflow: 'auto' } }, shown.map(row => h('div', { key: row.id, className: 'ws-card' },
      h('strong', null, row.name),
      row.note ? h('p', { className: 'ws-hint', style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' } }, row.note) : null,
      h('div', { className: 'ws-row' },
        row.preset ? h(Button, { disabled: busy || Boolean(activePreview), onClick: () => {
          store.updateDoc(doc => ({ ...doc, design: applyDesignStyle(doc.design, row.preset),
            meta: { ...doc.meta, styleGuide: normalizeStyleGuide(row.guide) } }))
        } }, t('套用风格与规范')) : h(Button, { onClick: async () => {
          try { await copyPlainText(row.note); toast(t('已复制'), 'success') }
          catch { toast(t('复制失败，请选中文本后手动复制。'), 'error') }
        } }, t('复制')),
        confirm === row.id ? h(Button, { disabled: busy, onClick: () => remove(row.id) }, t('确认删除')) : null,
        h(Button, { disabled: busy, onClick: () => setConfirm(confirm === row.id ? null : row.id) }, confirm === row.id ? t('取消') : t('删除')),
      )))),
  )
}

function ThemeSection(props) {
  const { store, design, analysis, doc, toast, activePreview } = props
  const [styleName, setStyleName] = React.useState('')
  const [savedStyles, setSavedStyles] = React.useState([])
  const [styleBusy, setStyleBusy] = React.useState(false)
  const [dna, setDna] = React.useState(null)
  const [dnaCandidates, setDnaCandidates] = React.useState([])
  const [dnaName, setDnaName] = React.useState('')
  const [dnaPresets, setDnaPresets] = React.useState(() => loadDnaPresets())
  const [dnaBusy, setDnaBusy] = React.useState(false)
  const dnaInputRef = React.useRef(null)
  const brandInputRef = React.useRef(null)
  React.useEffect(() => {
    let active = true
    listDesignStyles().then(styles => { if (active && styles !== null) setSavedStyles(styles) })
    return () => { active = false }
  }, [])
  const saveStyle = async () => {
    if (!styleName.trim() || activePreview || styleBusy) return
    const preset = createDesignStyle(styleName, doc.design)
    setStyleBusy(true)
    try {
      if (!await saveDesignStyle(preset)) throw new Error(t('风格未能写入本机。'))
      setSavedStyles(items => [preset, ...items])
      setStyleName('')
      toast(t('已收藏风格'), 'success')
    } catch (failure) { toast(failure.message, 'error') }
    finally { setStyleBusy(false) }
  }
  const saveDnaPreset = (candidate) => {
    const preset = {
      id: `dna-${Date.now().toString(36)}`,
      name: dnaName.trim() || `${t('参考图')} ${dnaPresets.length + 1}`,
      overrides: candidate.overrides,
    }
    setDnaPresets((list) => {
      const next = [preset, ...list].slice(0, 12)
      try { localStorage.setItem(THEME_DNA_KEY, JSON.stringify(next)) } catch { /* private mode */ }
      return next
    })
    setDnaName('')
    toast(t('已存为我的版式'), 'success')
  }
  const removeDnaPreset = (id) => {
    setDnaPresets((list) => {
      const next = list.filter(item => item.id !== id)
      try { localStorage.setItem(THEME_DNA_KEY, JSON.stringify(next)) } catch { /* private mode */ }
      return next
    })
  }
  const exportBrandKit = async () => {
    const snippets = await listSnippets().catch(() => [])
    const kit = createBrandKit({
      favorites: [],
      recent: [],
      dnaPresets,
      styleGuide: normalizeStyleGuide(doc.meta.styleGuide),
      snippets,
    })
    downloadFile('wechat-studio-brand-kit.json', JSON.stringify(kit, null, 2), 'application/json;charset=utf-8')
    toast(t('品牌包已导出'), 'success')
  }
  const importBrandKit = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const text = typeof file.text === 'function'
        ? await file.text()
        : await new Promise((resolve, reject) => {
          const reader = new FileReader()
          reader.onload = () => resolve(String(reader.result ?? ''))
          reader.onerror = () => reject(new Error(t('品牌包读取失败')))
          reader.readAsText(file)
        })
      const raw = JSON.parse(text)
      const incoming = parseBrandKit(raw)
      if (incoming === null) throw new Error(t('这不是公众号排版工作台的品牌包'))
      const current = createBrandKit({
        favorites: [],
        recent: [],
        dnaPresets,
        styleGuide: normalizeStyleGuide(doc.meta.styleGuide),
        snippets: await listSnippets().catch(() => []),
      })
      const merged = mergeBrandKits(current, incoming)
      setDnaPresets(merged.dnaPresets)
      try {
        localStorage.setItem(THEME_DNA_KEY, JSON.stringify(merged.dnaPresets))
      } catch { /* private mode */ }
      if (merged.styleGuide !== null) store.updateMeta({ styleGuide: merged.styleGuide })
      for (const snippet of merged.snippets) await saveSnippet(snippet).catch(() => false)
      toast(t('已导入品牌包'), 'success')
    } catch (error) {
      toast(error.message || t('品牌包导入失败'), 'error')
    }
  }

  const applyDnaOverrides = (overrides) => {
    store.updateDesign(current => ({ ...current, overrides: { ...(current.overrides ?? {}), ...overrides } }))
  }
  const readDnaFile = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setDnaBusy(true)
    try {
      const dataUrl = await readFileAsDataUrl(file)
      const palette = await extractDnaPalette(dataUrl)
      const baseBackground = palette.background
      const accent = palette.accent === '' ? design.colors.accent : palette.accent
      const candidates = [
        { id: 'source', label: t('参考原色'), overrides: { accent, bg: baseBackground } },
        { id: 'deep', label: t('深色纸面'), overrides: { accent, bg: palette.dark ? baseBackground : mixHex(accent, '#111111', 0.72) } },
        { id: 'warm', label: t('低饱和'), overrides: { accent: mixHex(accent, baseBackground, 0.32), bg: baseBackground } },
      ]
      setDna({ ...palette, accent })
      setDnaCandidates(candidates)
      toast(t('已从参考图提取配色，挑一个配方试试'), 'success')
    } catch (failure) {
      toast(failure.message || t('参考图读取失败'), 'error')
    } finally {
      setDnaBusy(false)
    }
  }
  const setAccent = (accent) => store.updateDesign(current => ({
    ...current,
    overrides: { ...(current.overrides ?? {}), accent },
  }))

  return h('div', { className: 'ws-sections' },
    h('div', { className: 'ws-group' },
      props.hostStatus.accountScope ? h(AccountAssets, { key: props.hostStatus.accountScope,
        scope: props.hostStatus.accountScope, label: props.hostStatus.appIdPreview || props.hostStatus.activeId,
        store, toast, activePreview: props.activePreview }) : null,
      h('div', { className: 'ws-group-head' }, h('span', null, t('收藏风格'))),
      h('div', { className: 'ws-row ws-style-name' },
        h('input', { className: 'ws-input', value: styleName, maxLength: 24, 'aria-label': t('风格名称'), placeholder: t('风格名称'),
          onChange: event => setStyleName(event.target.value), onKeyDown: event => { if (event.key === 'Enter') saveStyle() } }),
        h(Button, { disabled: styleBusy || !!activePreview || styleName.trim() === '', onClick: saveStyle }, t('收藏已应用风格')),
      ),
      activePreview ? h('p', { className: 'ws-hint' }, t('先应用方案或切回已应用版式。')) : null,
      savedStyles.map(style => h('div', { key: style.id, className: 'ws-dna-preset' },
        h('span', { className: 'ws-style-swatch', style: { background: style.spec?.palette?.accent } }),
        h('span', { className: 'ws-dna-preset-name' }, style.name),
        h('button', { type: 'button', className: 'ws-link', onClick: () => {
          store.updateDesign(current => applyDesignStyle(current, style))
          toast(t('已套用「{name}」风格', { name: style.name }), 'success')
        } }, t('套用风格')),
        h('button', { type: 'button', className: 'ws-link', onClick: async () => {
          if (await deleteDesignStyle(style.id)) setSavedStyles(items => items.filter(item => item.id !== style.id))
          else toast(t('风格未能从本机移除。'), 'error')
        } }, t('移除')),
      )),
    ),
    h('div', { className: 'ws-card ws-analyze' },
      h('div', { className: 'ws-card-head' },
        h(Icon, { name: 'sparkles', size: 14 }),
        h('span', null, t('内容分析')),
        h('span', { className: 'ws-badge' }, analysis.label),
      ),
      h('ul', { className: 'ws-reasons' },
        analysis.reasons.slice(0, 3).map((reason, index) => h('li', { key: index }, reason)),
        h('li', { key: 'current' }, `当前版式：「${t(design.themeName)}」`),
      ),
      h('p', { className: 'ws-hint' }, t('这份分析只看标题、结构、关键词与篇幅，不联网，也不改动你的正文。')),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' },
        h('span', null, t('版式 DNA')),
        h('button', { type: 'button', className: 'ws-link', onClick: () => dnaInputRef.current?.click(), disabled: dnaBusy }, dnaBusy ? t('提取中…') : t('从参考图提取')),
      ),
      h('input', {
        ref: dnaInputRef,
        type: 'file',
        accept: LOCAL_IMAGE_ACCEPT,
        style: { display: 'none' },
        onChange: readDnaFile,
      }),
      h('p', { className: 'ws-hint' }, t('传一张喜欢的文章截图，提取纸色、强调色和明暗，生成三个可套用的配方。')),
      dnaCandidates.length > 0
        ? h('div', { className: 'ws-dna-candidates' },
          dnaCandidates.map(candidate => h('div', {
            key: candidate.id,
            role: 'button',
            tabIndex: 0,
            className: 'ws-dna-card',
            onClick: () => applyDnaOverrides(candidate.overrides),
            onKeyDown: event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); applyDnaOverrides(candidate.overrides) } },
          },
          h('span', { className: 'ws-dna-swatch', style: { background: candidate.overrides.bg, borderColor: candidate.overrides.accent } },
            h('i', { style: { background: candidate.overrides.accent } }),
          ),
          h('span', { className: 'ws-dna-name' }, candidate.label),
          h('span', { className: 'ws-dna-actions' },
            h('button', { type: 'button', className: 'ws-link', onClick: event => { event.stopPropagation(); saveDnaPreset(candidate) } }, t('存为我的版式')),
          ),
          )),
          h('input', { className: 'ws-input ws-dna-name-input', value: dnaName, placeholder: t('给这套版式起个名字（可选）'), onChange: event => setDnaName(event.target.value) }),
        )
        : null,
      dnaPresets.length > 0
        ? h('div', { className: 'ws-dna-presets' },
          dnaPresets.map(preset => h('div', { key: preset.id, className: 'ws-dna-preset' },
            h('span', { className: 'ws-dna-preset-name' }, preset.name),
            h('button', { type: 'button', className: 'ws-link', onClick: () => applyDnaOverrides(preset.overrides) }, t('套用')),
            h('button', { type: 'button', className: 'ws-link danger', onClick: () => removeDnaPreset(preset.id) }, t('删除')),
          )),
        )
        : null,
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('品牌包'))),
      h('p', { className: 'ws-hint' }, t('把版式 DNA、写作规范和片段一起导出，换机器时导入即可。')),
      h('div', { className: 'ws-row' },
        h(Button, { onClick: exportBrandKit }, t('导出品牌包')),
        h(Button, { onClick: () => brandInputRef.current?.click() }, t('导入品牌包')),
        h('input', { ref: brandInputRef, type: 'file', accept: '.json,application/json', style: { display: 'none' }, onChange: importBrandKit }),
      ),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('主色'))),
      h('div', { className: 'ws-swatches' },
        ACCENT_SWATCHES.map(color => h('button', {
          key: color,
          type: 'button',
          className: 'ws-swatch' + (color.toLowerCase() === design.colors.accent.toLowerCase() ? ' on' : ''),
          style: { background: color },
          title: color,
          onClick: () => setAccent(color),
        })),
        h('label', { className: 'ws-swatch ws-swatch-custom', title: t('自定义颜色') },
          h('input', { type: 'color', value: design.colors.accent, onChange: event => setAccent(event.target.value) }),
          h(Icon, { name: 'plus', size: 12 }),
        ),
      ),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('话题标签'))),
      h('input', {
        className: 'ws-input',
        value: doc.design?.overrides?.eyebrow ?? '',
        placeholder: t('例如：科技 / 生活 / 深度'),
        onChange: event => store.updateDesign(current => ({
          ...current,
          overrides: { ...(current.overrides ?? {}), eyebrow: event.target.value },
        })),
      }),
      h('p', { className: 'ws-hint' }, t('显示在标题上方的标签位：封面、环形与居中版式会用到。')),
    ),
  )
}

/** Translate a stored "theme · variant" label while keeping the stored form stable. */
function localizeThemeLabel(label) {
  const [themeName, variantName] = String(label ?? '').split(' · ')
  if (themeName === '') return ''
  return [t(themeName), variantName === undefined ? '' : t(variantName)].filter(Boolean).join(' · ')
}

function formatSlider(value) {
  if (typeof value !== 'number') return String(value)
  return Number.isInteger(value) ? String(value) : value.toFixed(value < 0.1 ? 3 : 2)
}

const TYPE_OVERRIDE_KEYS = ['titleSize', 'sectionSize', 'subheadingSize', 'bodySize', 'lineHeight', 'letterSpacing', 'paraGap', 'paddingX', 'sectionGap', 'titleGap', 'titleTracking']
const DECOR_OVERRIDE_KEYS = [
  'bg', 'bgStyle', 'ornament',
  'titleStyle', 'sectionStyle', 'quoteStyle', 'dividerStyle', 'listStyle', 'imageStyle',
  'imageWidth', 'imageAlign', 'captionSize', 'strongStyle', 'artworkAsImages',
]

/** Remove only the given override keys, leaving accent/type/decor/display intact. */
function withoutOverrideKeys(design, keys) {
  const overrides = { ...(design?.overrides ?? {}) }
  for (const key of keys) delete overrides[key]
  return { ...design, overrides }
}

function EditorialField({ value, label, placeholder, onChange, numeric }) {
  // Preserve separators and partial numbers while typing. The draft always
  // receives a normalized value, including before a click on Save.
  const [raw, setRaw] = React.useState(null)
  return h('div', { className: 'ws-field-row' },
    h('span', { className: 'ws-field-label' }, label),
    h('input', {
      className: 'ws-input' + (numeric ? ' ws-input-narrow' : ''),
      'aria-label': label, placeholder, value: raw ?? value,
      ...(numeric ? { type: 'number', min: 60, max: 400 } : {}),
      onChange: event => {
        const next = event.target.value
        setRaw(next)
        if (!numeric || next !== '') onChange(numeric ? Number(next) : next)
      },
      onBlur: () => setRaw(null),
    }),
    numeric ? h('span', { className: 'ws-hint' }, t('字')) : null,
  )
}

function EditorialDefaults({ store, guide, toast }) {
  const { defaultGuide, guideBusy } = store
  const matches = defaultGuide && JSON.stringify(defaultGuide) === JSON.stringify(guide)
  const save = async value => {
    const ok = await store.changeDefaultGuide(value)
    if (!ok) toast(t('未能保存默认规范，请检查本地存储。'), 'error')
    else toast(value ? t('新稿将沿用这套规范') : t('已取消新稿默认规范'), 'success')
  }
  return h('div', { className: 'ws-guide-defaults' },
    h('p', { className: 'ws-hint' }, t('默认规范用于本工作台各账号的新稿。已有稿件和自带规范的导入稿不受影响。')),
    h('div', { className: 'ws-row' },
      h(Button, { disabled: guideBusy || Boolean(matches), onClick: () => save(guide) },
        matches ? t('已设为新稿默认') : defaultGuide ? t('更新新稿默认') : t('设为新稿默认')),
      defaultGuide && !matches ? h(Button, { disabled: guideBusy, onClick: () => {
        store.updateMeta({ styleGuide: normalizeStyleGuide(defaultGuide) }, { coalesce: undefined })
      } }, t('本稿套用默认')) : null,
      defaultGuide ? h('button', { type: 'button', className: 'ws-link', disabled: guideBusy, onClick: () => save(null) }, t('取消默认')) : null,
    ),
  )
}

function EvidencePanel({ parsed, onLocate }) {
  const [open, setOpen] = React.useState(false)
  const report = React.useMemo(() => open ? evidenceChecklist(parsed.blocks) : null, [parsed.blocks, open])
  const names = { dose: t('复核剂量与用药条件'), number: t('查原始数值与分母'),
    claim: t('核对结论强度'), age: t('区分成人和儿童证据') }
  return h('details', { className: 'ws-group ws-evidence', onToggle: event => setOpen(event.currentTarget.open) },
    h('summary', { className: 'ws-link' }, t('科普证据核对')),
    report ? h('div', { style: { maxHeight: '340px', overflow: 'auto', overflowWrap: 'anywhere' } },
      h('p', { className: 'ws-hint' }, t('只扫描正文关键词和文献编号，不判断真伪。点击编号才打开外部网站。')),
      h('strong', null, t('待核对 {count} 处', { count: report.findings.length })),
      report.findings.map(row => h('p', { key: row.index, className: 'ws-hint' },
        h('button', { type: 'button', className: 'ws-link', onClick: () => onLocate(row.index) },
          '#' + (row.index + 1) + ' ' + row.flags.map(key => names[key]).join(' · ')),
        h('br'), row.excerpt,
        h('br'), row.ids.length ? row.ids.join(' · ') : t('同段未识别到 DOI 或 PMID'))),
      h('strong', null, t('文献入口 {count} 条', { count: report.references.length })),
      report.references.map(ref => h('p', { key: ref.url, className: 'ws-hint' },
        h('a', { href: ref.url, target: '_blank', rel: 'noreferrer noopener', className: 'ws-link' }, ref.kind + ' ' + ref.id),
        ' ', ref.blocks.map(index => h('button', { key: index, type: 'button', className: 'ws-chip',
          onClick: () => onLocate(index) }, '#' + (index + 1))))),
    ) : null,
  )
}

function TypeSection(props) {
  const { store, design, doc, parsed, article, toast, visible, onLocateReviewBlock } = props
  const [reviewWidth, setReviewWidth] = React.useState(320)
  const review = React.useMemo(() => visible && doc.text.trim() !== ''
    ? reviewArticleLayout(article, parsed.blocks, { design, viewport: reviewWidth }) : null,
  [visible, doc.text, article, parsed.blocks, design, reviewWidth])
  const set = (patch) => store.updateDesign(current => ({ ...current, overrides: { ...(current.overrides ?? {}), ...patch } }))
  const guide = normalizeStyleGuide(doc.meta.styleGuide)
  const updateGuide = (patch) => store.updateMeta({ styleGuide: normalizeStyleGuide({ ...guide, ...patch }) })
  const rows = [
    { key: 'titleSize', label: t('标题字号'), value: design.type.titleSize, min: 20, max: 40, step: 1, unit: 'px' },
    { key: 'sectionSize', label: t('章节标题字号'), value: sectionHeadingSize(design.type, design.decor.sectionStyle, 2), min: 15, max: 28, step: 0.5, unit: 'px' },
    { key: 'subheadingSize', label: t('小标题字号'), value: sectionHeadingSize(design.type, design.decor.sectionStyle, 3), min: 13, max: 22, step: 0.5, unit: 'px' },
    { key: 'bodySize', label: t('正文字号'), value: design.type.bodySize, min: 13, max: 20, step: 0.5, unit: 'px' },
    { key: 'lineHeight', label: t('正文行高'), value: design.type.lineHeight, min: 1.5, max: 2.4, step: 0.05, unit: '' },
    { key: 'letterSpacing', label: t('字间距'), value: design.type.letterSpacing, min: 0, max: 0.06, step: 0.005, unit: 'em' },
    { key: 'paraGap', label: t('段间距'), value: design.type.paraGap, min: 10, max: 40, step: 1, unit: 'px' },
    { key: 'sectionGap', label: t('章节间距'), value: design.layout.sectionGap, min: 12, max: 48, step: 1, unit: 'px' },
    { key: 'titleGap', label: t('标题间距'), value: design.layout.titleGap, min: 8, max: 40, step: 1, unit: 'px' },
    { key: 'paddingX', label: t('左右留白'), value: design.layout.paddingX, min: 8, max: 28, step: 1, unit: 'px' },
  ]
  const reset = () => {
    store.updateDesign(current => withoutOverrideKeys(current, TYPE_OVERRIDE_KEYS))
    toast(t('已恢复当前版式的默认排版'))
  }
  const base = design.type
  const round2 = value => Math.round(value * 100) / 100
  const presetSpecs = [
    {
      id: 'compact',
      label: t('紧凑'),
      values: {
        bodySize: base.bodySize,
        lineHeight: round2(Math.max(1.5, base.lineHeight - 0.08)),
        letterSpacing: parseFloat(base.letterSpacing) || 0,
        paraGap: Math.max(10, base.paraGap - 4),
        paddingX: Math.max(8, base.paddingX - 2),
      },
    },
    { id: 'standard', label: t('标准'), values: null },
    {
      id: 'relaxed',
      label: t('舒展'),
      values: {
        bodySize: base.bodySize,
        lineHeight: round2(Math.min(2.4, base.lineHeight + 0.12)),
        letterSpacing: parseFloat(base.letterSpacing) || 0,
        paraGap: Math.min(40, base.paraGap + 6),
        paddingX: Math.min(28, base.paddingX + 2),
      },
    },
    {
      id: 'magazine',
      label: t('杂志'),
      values: {
        titleSize: Math.min(40, base.titleSize + 2),
        bodySize: Math.min(20, base.bodySize + 0.5),
        lineHeight: round2(Math.min(2.4, base.lineHeight + 0.18)),
        letterSpacing: parseFloat(base.letterSpacing) || 0,
        paraGap: Math.min(40, base.paraGap + 10),
        paddingX: Math.min(28, base.paddingX + 2),
      },
    },
  ]
  const rawOverrides = store.doc.design?.overrides ?? {}
  const matchesPreset = (values) => {
    if (values === null) return TYPE_OVERRIDE_KEYS.every(key => !(key in rawOverrides))
    return Object.entries(values).every(([key, value]) => {
      const current = key === 'paddingX' ? design.layout.paddingX : design.type[key]
      return Math.abs(Number(current) - Number(value)) < 0.011
    })
  }
  const applyPreset = (spec) => {
    if (spec.values === null) {
      store.updateDesign(current => withoutOverrideKeys(current, TYPE_OVERRIDE_KEYS))
    } else {
      store.updateDesign(current => ({ ...current, overrides: { ...(current.overrides ?? {}), ...spec.values } }))
    }
    toast(t('已应用排版预设：{name}', { name: spec.label }))
  }
  const audit = React.useMemo(() => auditTypography(parsed.blocks, doc.text), [parsed.blocks, doc.text])
  const fixable = audit.longParagraphs > 0 || audit.halfWidthPunctuation > 0 || audit.extraBlankLines > 0
  const applyTextFix = (next, message) => {
    if (next === doc.text) { toast(t('没有需要修正的内容')); return }
    store.updateDoc(current => ({ ...current, text: next }))
    toast(message)
  }
  const fixLong = () => applyTextFix(splitLongParagraphs(doc.text), t('已拆分长段落'))
  const fixPunctuation = () => applyTextFix(normalizeCjkPunctuation(doc.text), t('已统一中文标点'))
  const fixBlank = () => applyTextFix(tidyMarkdown(doc.text), t('已整理多余空行'))
  const fixAll = () => applyTextFix(tidyMarkdown(normalizeCjkPunctuation(splitLongParagraphs(doc.text))), t('已整理正文'))
  return h('div', { className: 'ws-sections' },
    review ? h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('已应用版式审校'))),
      h(LayoutReviewCard, { review, onWidth: setReviewWidth, onLocate: onLocateReviewBlock }),
    ) : null,
    h('div', { className: 'ws-group' },
      h(EvidencePanel, { parsed, onLocate: onLocateReviewBlock }),
      h('div', { className: 'ws-group-head' }, h('span', null, t('排版预设'))),
      h('div', { className: 'ws-preset-row' },
        presetSpecs.map(spec => h('button', {
          key: spec.id,
          type: 'button',
          className: 'ws-chip' + (matchesPreset(spec.values) ? ' on' : ''),
          onClick: () => applyPreset(spec),
        }, spec.label)),
      ),
      h('p', { className: 'ws-hint' }, t('按当前版式比例一键切换字号、行高、段距与留白，下面仍可继续微调。')),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' },
        h('span', null, t('排版体检')),
        fixable ? h('button', { type: 'button', className: 'ws-link', onClick: fixAll }, t('一键整理')) : null,
      ),
      h('div', { className: 'ws-audit-list' },
        h('div', { className: 'ws-audit-row' + (audit.longParagraphs > 0 ? ' warn' : '') },
          h('span', null, t('长段落')),
          h('span', { className: 'ws-audit-count' }, audit.longParagraphs),
          audit.longParagraphs > 0 ? h('button', { type: 'button', className: 'ws-link', onClick: fixLong }, t('拆分')) : null,
        ),
        h('div', { className: 'ws-audit-row' + (audit.halfWidthPunctuation > 0 ? ' warn' : '') },
          h('span', null, t('半角标点')),
          h('span', { className: 'ws-audit-count' }, audit.halfWidthPunctuation),
          audit.halfWidthPunctuation > 0 ? h('button', { type: 'button', className: 'ws-link', onClick: fixPunctuation }, t('统一')) : null,
        ),
        h('div', { className: 'ws-audit-row' + (audit.extraBlankLines > 0 ? ' warn' : '') },
          h('span', null, t('多余空行')),
          h('span', { className: 'ws-audit-count' }, audit.extraBlankLines),
          audit.extraBlankLines > 0 ? h('button', { type: 'button', className: 'ws-link', onClick: fixBlank }, t('整理')) : null,
        ),
        h('div', { className: 'ws-audit-row' + (audit.highlights > 8 ? ' warn' : '') },
          h('span', null, t('高亮标记')),
          h('span', { className: 'ws-audit-count' }, audit.highlights),
        ),
        h('div', { className: 'ws-audit-row' + (audit.missingCaptions > 0 ? ' warn' : '') },
          h('span', null, t('缺图注')),
          h('span', { className: 'ws-audit-count' }, audit.missingCaptions),
        ),
        h('div', { className: 'ws-audit-row' + (audit.headingSkips > 0 ? ' warn' : '') },
          h('span', null, t('标题层级跳级')),
          h('span', { className: 'ws-audit-count' }, audit.headingSkips),
        ),
      ),
      h('p', { className: 'ws-hint' }, t('图注即图片说明（alt），标题层级跳级需要手动调整。')),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('编辑部规范')), h('span', { className: 'ws-group-note' }, t('随文档保存'))),
      h('div', { className: 'ws-chips' },
        [['restrained', t('克制')], ['spoken', t('口语')], ['professional', t('专业')], ['story', t('故事')]].map(([id, label]) => h('button', {
          key: id,
          type: 'button',
          className: 'ws-chip' + (guide.tone === id ? ' on' : ''),
          onClick: () => updateGuide({ tone: id }),
        }, label)),
      ),
      h(EditorialField, { key: doc.id + '-banned', label: t('禁用词'), value: guide.bannedWords.join('、'),
        placeholder: t('用逗号分隔，例如：赋能、抓手'), onChange: bannedWords => updateGuide({ bannedWords }) }),
      h(EditorialField, { key: doc.id + '-preferred', label: t('偏好词'), value: guide.preferredWords.join('、'),
        placeholder: t('希望出现的称呼或术语'), onChange: preferredWords => updateGuide({ preferredWords }) }),
      h(EditorialField, { key: doc.id + '-length', label: t('段落上限'), numeric: true, value: guide.maxParagraphChars,
        onChange: maxParagraphChars => updateGuide({ maxParagraphChars }) }),
      h(Toggle, { label: t('正文图片必须带图注'), checked: guide.requireCaptions, onChange: value => updateGuide({ requireCaptions: value }) }),
      h('p', { className: 'ws-hint' }, t('规范会随文档保存，AI 修改和发布检查都会读取。')),
      h(EditorialDefaults, { store, guide, toast }),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('字号与节奏')), h('button', { type: 'button', className: 'ws-link', onClick: reset }, t('恢复默认'))),
      rows.map(row => h('div', { key: row.key, className: 'ws-slider-row' },
        h('span', { className: 'ws-slider-label' }, row.label),
        h('input', {
          type: 'range',
          'aria-label': row.label,
          min: row.min,
          max: row.max,
          step: row.step,
          value: row.value,
          onChange: event => set({ [row.key]: Number(event.target.value) }),
        }),
        h('span', { className: 'ws-slider-value' }, formatSlider(row.value) + row.unit),
      )),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('阅读体验'))),
      h('ul', { className: 'ws-checklist' },
        h('li', null, `正文 ${design.type.bodySize}px，在手机上大约每行 ${Math.round(300 / design.type.bodySize)} 个字`),
        h('li', null, `行高 ${design.type.lineHeight}，段间距 ${design.type.paraGap}px`),
        h('li', null, t('字号超过 17px 后，列表和图片建议同步放大')),
      ),
    ),
  )
}

const DECOR_OPTIONS = {
  titleStyle: [
    ['plain', t('素排')], ['rule', t('通栏细线')], ['kicker', t('刊头 + 大标题')], ['ribbon', t('色块标题')], ['tag', t('标签 + 标题')], ['boxed', t('边框卡片')],
    ['vertical', t('左侧竖线')], ['underline', t('下划短线')], ['centered', t('居中 + 短线')], ['eyebrow', t('眉标 + 大标题')], ['poster', t('整版海报')], ['stacked', t('错位叠排')],
  ],
  sectionStyle: [
    ['plain', t('素排')], ['bar', t('左侧色条')], ['rule', t('横线 + 编号')], ['tag', t('色块标签')], ['numbered', t('章节编号')], ['line', t('居中细线')], ['dot', t('圆点')], ['ghost', t('大号数字')], ['brush', t('水彩横幅')], ['band', t('反白色带')], ['folio', t('页眉编号')],
  ],
  quoteStyle: [
    ['bar', t('左侧竖线')], ['pull', t('上下细线')], ['card', t('卡片')], ['center', t('居中引号')], ['tint', t('浅色底')], ['stamp', t('描边摘录')], ['poster', t('海报引文')], ['margin', t('页边注')],
  ],
  dividerStyle: [
    ['dots', t('三点')], ['diamond', t('菱形')], ['ornament', t('花饰')], ['line', t('细线')], ['dash', t('虚线')], ['star', t('星号')], ['none', t('留白')],
  ],
  listStyle: [
    ['dot', t('圆点')], ['num', t('序号')], ['square', t('方块')], ['arrow', t('箭头')], ['dash', t('短横线')],
  ],
  imageStyle: [
    ['plain', t('直角')], ['rounded', t('圆角')], ['shadow', t('投影')], ['frame', t('细框')], ['polaroid', t('拍立得')], ['full', t('通栏出血')], ['plate', t('图版')],
  ],
  strongStyle: [['weight', t('仅字重')], ['underline', t('字重加下划线')]],
}

const ARTWORK_POSITIONS = [
  ['before', '文字上方'], ['after', '文字下方'], ['left', '文字左侧'], ['right', '文字右侧'], ['background', '文字背后'],
]

function ArtworkPlacementControls({ item, positions, onChange, page = false, backgroundsAsImages }) {
  const shownPosition = positions?.some(([value]) => value === item.position) ? item.position : positions?.[0][0]
  const background = shownPosition === 'background' && !backgroundsAsImages
  const beside = shownPosition === 'left' || shownPosition === 'right'
  const width = beside ? Math.max(14, Math.min(44, item.width)) : item.width
  const select = (label, key, current, options) => h('label', { className: 'ws-field' },
    h('span', { className: 'ws-field-label' }, t(label)),
    h('select', { className: 'ws-input', value: current, onChange: event => onChange(key, event.target.value) },
      options.map(([value, name]) => h('option', { key: value, value }, t(name)))))
  const slider = (label, key, value, min, max, step, displayed) => h('label', { className: 'ws-field' },
    h('span', { className: 'ws-field-label' }, `${t(label)} · ${displayed}%`),
    h('input', { type: 'range', 'aria-label': t(label), min, max, step, value, onChange: event => onChange(key, Number(event.target.value)) }))
  return h('div', { className: 'ws-artwork-controls' },
    positions ? select('放置位置', 'position', shownPosition, positions) : null,
    beside ? null : select('对齐', 'align', item.align, [['left', '左对齐'], ['center', '居中'], ['right', '右对齐']]),
    slider('宽度', 'width', width, beside ? 14 : 8, beside ? 44 : 100, 1, width),
    background ? select('背景纵向位置', 'edge', item.edge, [['top', '顶部'], ['center', '居中'], ['bottom', '底部']]) : null,
    background ? slider('背景浓淡', 'strength', item.strength, 0.05, 0.7, 0.01, Math.round(item.strength * 100)) : null,
    background && page ? h(Toggle, { label: t('纵向平铺'), checked: item.repeat === true, onChange: value => onChange('repeat', value) }) : null,
  )
}

function LocalArtworkUpload({ label, onLoad, toast }) {
  const input = React.useRef(null)
  const [busy, setBusy] = React.useState(false)
  const read = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file || busy) return
    setBusy(true)
    try { onLoad(await loadArtworkImage(file)) }
    catch (error) { toast(error.message || t('装饰图片读取失败'), 'error') }
    finally { setBusy(false) }
  }
  return h(React.Fragment, null,
    h('input', { ref: input, type: 'file', accept: EDITORIAL_IMAGE_TYPES, hidden: true, onChange: read }),
    h(Button, { icon: 'image', disabled: busy, onClick: () => input.current?.click() }, t(busy ? '读取中…' : label)),
  )
}

function DecorSection(props) {
  const { store, design, toast } = props
  const [artworkSlot, setArtworkSlot] = React.useState('page')
  const set = (patch) => store.updateDesign(current => ({ ...current, overrides: { ...(current.overrides ?? {}), ...patch } }))
  const resetDecor = () => {
    store.updateDesign(current => withoutOverrideKeys(current, DECOR_OVERRIDE_KEYS))
    toast('已恢复当前版式默认装饰')
  }
  const surface = design.surface ?? { bg: design.themeBg, pattern: 'none', ornament: 'none' }
  const bgValue = surface.bg === design.themeBg ? '' : surface.bg
  const blueprint = design.blueprint
  const openingArtwork = blueprint?.cover?.enabled ? blueprint.cover.artwork : null
  const drawingSlots = ARTICLE_ARTWORK_SLOTS.flatMap(key => blueprint?.artwork?.[key]
    ? [{ key, label: t(ARTICLE_ARTWORK_LABELS[key]), ...blueprint.artwork[key] }] : [])
  const hasDrawnBackground = drawingSlots.some(item => item.position === 'background')
    || blueprint?.components?.some(item => item.artworkPlacement === 'background')
  const updateDrawing = (slot, key, value) => store.updateDesign(current => {
    const custom = current.custom
    const artwork = custom?.blueprint?.artwork
    if (!artwork?.[slot]) return current
    return { ...current, custom: { ...custom, blueprint: { ...custom.blueprint, artwork: {
      ...artwork, [slot]: { ...artwork[slot], [key]: value },
    } } } }
  })
  const changeArtwork = (slot, artwork) => store.updateDesign(current => {
    const custom = normalizeCustomDesign(customDesignFromLegacy(current))
    const placements = { ...custom.blueprint.artwork }
    if (artwork === null) delete placements[slot]
    else placements[slot] = normalizeArtworkPlacement({ ...placements[slot], artwork }, slot === 'page')
    return { ...current, custom: { ...custom, blueprint: { ...custom.blueprint, artwork: placements } } }
  })
  const changeOpeningArtwork = artwork => {
    if (store.getDoc().id !== store.doc.id) return
    store.updateDesign(current => {
      const custom = normalizeCustomDesign(customDesignFromLegacy(current))
      const { artwork: oldArtwork, ...cover } = custom.blueprint.cover
      const next = artwork === null ? cover : { ...cover, enabled: true, style: cover.enabled ? cover.style : 'magazine', image: 'none', artwork }
      return { ...current, custom: { ...custom, blueprint: { ...custom.blueprint, cover: next } } }
    })
    toast(t(artwork ? '已换成你上传的开篇封面' : '已移除开篇图片'), 'success')
  }
  return h('div', { className: 'ws-sections' },
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('文章开篇封面'))),
      h('p', { className: 'ws-hint' }, t('放在正文开头，标题仍可选中与复制。')),
      openingArtwork ? h('div', { className: 'ws-artwork-row' },
        h('img', { src: renderArtworkPng(openingArtwork, { width: 128 })?.dataUrl, alt: t('开篇图片预览') })) : null,
      h('div', { className: 'ws-row' },
        h(LocalArtworkUpload, { label: openingArtwork ? '替换开篇封面' : '上传开篇封面', onLoad: changeOpeningArtwork, toast }),
        openingArtwork ? h(Button, { variant: 'ghost', onClick: () => changeOpeningArtwork(null) }, t('移除开篇图片')) : null,
      ),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('背景与图形'))),
      h('div', { className: 'ws-bg-row' },
        BG_CHOICES.map(([value, label]) => h('button', {
          key: label,
          type: 'button',
          className: 'ws-bg-swatch' + (bgValue === value ? ' on' : ''),
          title: label,
          style: { background: value === '' ? design.themeBg : value },
          onClick: () => set({ bg: value === '' ? null : value }),
        })),
      ),
      h('label', { className: 'ws-field' },
        h('span', { className: 'ws-field-label' }, t('底纹')),
        h('select', { className: 'ws-input', value: surface.pattern, onChange: event => set({ bgStyle: event.target.value }) },
          BG_PATTERNS.map(([value, label]) => h('option', { key: value, value }, label))),
      ),
      h('label', { className: 'ws-field' },
        h('span', { className: 'ws-field-label' }, t('矢量角标')),
        h('select', { className: 'ws-input', value: surface.ornament, onChange: event => set({ ornament: event.target.value }) },
          ORNAMENTS.map(([value, label]) => h('option', { key: value, value }, label))),
      ),
      h('div', { className: 'ws-hint' }, t('底纹与角标都会写进复制/发布的 HTML；深色背景会自动换成浅色文字。')),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('文章插画'))),
      h('label', { className: 'ws-field' },
        h('span', { className: 'ws-field-label' }, t('装饰图片位置')),
        h('select', { className: 'ws-input', value: artworkSlot, onChange: event => setArtworkSlot(event.target.value) },
          ARTICLE_ARTWORK_SLOTS.map(key => h('option', { key, value: key }, t(ARTICLE_ARTWORK_LABELS[key]))))),
      h(LocalArtworkUpload, { label: blueprint?.artwork?.[artworkSlot] ? '替换装饰图片' : '上传装饰图片', toast, onLoad: artwork => {
        if (store.getDoc().id !== store.doc.id) return
        changeArtwork(artworkSlot, artwork)
        toast(t('已添加装饰图片'), 'success')
      } }),
      drawingSlots.map(item => {
        const { key, label, artwork } = item
        const positions = key === 'page' ? [['background', '整页背景'], ['before', '页首插图'], ['after', '页尾插图']]
          : key === 'divider' ? [['before', '普通插图'], ['background', '背景图']]
            : key === 'end' && !design.decor.showFooter ? null : ARTWORK_POSITIONS
        return h('details', { key, className: 'ws-artwork-editor' },
          h('summary', { className: 'ws-artwork-row' },
            h('img', { src: renderArtworkPng(artwork, { width: 128 })?.dataUrl, alt: '' }), h('span', null, label)),
          h(ArtworkPlacementControls, { item, positions, page: key === 'page', backgroundsAsImages: design.decor.artworkAsImages,
            onChange: (field, value) => updateDrawing(key, field, value) }),
          h(Button, { icon: 'download', variant: 'ghost', onClick: () => {
            const image = renderArtworkPng(artwork)
            if (image) downloadPng(`wechat-${key}.png`, image.dataUrl)
          } }, t('下载「{name}」', { name: label })),
          h(Button, { variant: 'ghost', onClick: () => changeArtwork(key, null) }, t('移除「{name}」', { name: label })),
        )
      }),
      hasDrawnBackground ? h(Toggle, { label: t('把背景图转成普通插图'), checked: design.decor.artworkAsImages,
        onChange: value => set({ artworkAsImages: value }) }) : null,
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('形状与装饰')), h('button', { type: 'button', className: 'ws-link', onClick: resetDecor }, t('恢复默认'))),
      Object.entries(DECOR_OPTIONS).map(([key, options]) => h('label', { key, className: 'ws-field' },
        h('span', { className: 'ws-field-label' }, ({
          titleStyle: t('标题样式'), sectionStyle: t('章节样式'), quoteStyle: t('引用样式'),
          dividerStyle: t('分割线'), listStyle: t('列表符号'), imageStyle: t('图片样式'), strongStyle: t('加粗样式'),
        })[key]),
        h('select', {
          className: 'ws-input',
          value: design.decor[key],
          onChange: event => set({ [key]: event.target.value }),
        }, options.map(([value, label]) => h('option', { key: value, value }, label))),
      )),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('图片'))),
      h('label', { className: 'ws-field' },
        h('span', { className: 'ws-field-label' }, t('宽度')),
        h('select', { className: 'ws-input', value: String(design.decor.imageWidth), onChange: event => set({ imageWidth: Number(event.target.value) }) },
          [['100', t('通栏')], ['85', t('大图')], ['70', t('中等')], ['50', t('小图')]].map(([value, label]) => h('option', { key: value, value }, label))),
      ),
      h('label', { className: 'ws-field' },
        h('span', { className: 'ws-field-label' }, t('对齐')),
        h('select', { className: 'ws-input', value: design.decor.imageAlign, onChange: event => set({ imageAlign: event.target.value }) },
          [['center', t('居中')], ['left', t('左对齐')], ['right', t('右对齐')]].map(([value, label]) => h('option', { key: value, value }, label))),
      ),
      h('label', { className: 'ws-field' },
        h('span', { className: 'ws-field-label' }, t('图注字号')),
        h('select', { className: 'ws-input', value: design.decor.captionSize ?? '', onChange: event => set({ captionSize: event.target.value === '' ? null : Number(event.target.value) }) },
          h('option', { value: '' }, t('自动')), [11, 12, 13, 14, 15, 16].map(value => h('option', { key: value, value }, `${value} px`)))),
      h('p', { className: 'ws-hint' }, t('图片样式选「通栏」时会忽略宽度。悬停图片可以点工具条里的图标换图。')),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('显示项'))),
      h(Toggle, { label: t('标题下方显示作者与日期'), checked: design.decor.showMeta, onChange: value => set({ showMeta: value }) }),
      h(Toggle, { label: t('话题标签'), checked: design.decor.showEyebrow, onChange: value => set({ showEyebrow: value }) }),
      h(Toggle, { label: t('首段作为导语放大'), checked: design.decor.lead, onChange: value => set({ lead: value }) }),
      h(Toggle, { label: t('显示文末引导'), checked: design.decor.showFooter, onChange: value => set({ showFooter: value }) }),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' }, h('span', null, t('文末签名'))),
      h('textarea', {
        className: 'ws-input ws-textarea',
        rows: 2,
        value: design.decor.footerText,
        onChange: event => set({ footerText: event.target.value }),
        placeholder: t('写给读者的结束语'),
      }),
      h('input', {
        className: 'ws-input',
        value: design.decor.footerSign,
        placeholder: t('署名，例如：文 / 张三'),
        onChange: event => set({ footerSign: event.target.value }),
      }),
    ),
  )
}

/* ------------------------------------------------------------------ *
 * Publish flow
 * ------------------------------------------------------------------ */

const DRAFT_PROOF_LABELS = {
  missing: '微信少返回了这一篇', title: '标题有变化', text: '正文文字有变化', images: '配图有变化',
  backgrounds: '背景图有变化', placement: '背景图的位置、尺寸或平铺有变化', structure: '分栏或表格有变化', cover: '封面素材有变化',
  'cover-unverified': '微信封面暂未核对成功',
  author: '作者有变化', digest: '摘要有变化', source: '原文链接有变化', comments: '评论设置有变化',
}

const DRAFT_COVER_CHECK_LABELS = {
  material: '封面素材一致', url: '微信封面图一致', crop: '封面取景一致',
  unverified: '微信封面暂未核对成功', changed: '封面素材有变化',
}

async function draftCoverSample(dataUrl) {
  try {
    const image = await loadImage(dataUrl)
    const canvas = document.createElement('canvas')
    canvas.width = DRAFT_COVER_SAMPLE_WIDTH
    canvas.height = DRAFT_COVER_SAMPLE_HEIGHT
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (ctx === null) return undefined
    ctx.fillStyle = '#FFFFFF'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return encodeDraftCoverSample(ctx.getImageData(0, 0, canvas.width, canvas.height).data)
  } catch { return undefined }
}

async function readWechatDraftForProof(mediaId, proof, expectedAccountScope) {
  const value = await callHost('getDraft', { mediaId, expectedAccountScope }, { timeoutMs: 60000 })
  if (!Array.isArray(value?.items)) throw new Error(t('草稿回读结果格式异常'))
  return Promise.all(value.items.map(async (item, index) => {
    const expected = proof?.articles[index]
    if (item.thumbMediaId || !expected?.thumbSample || !isWechatImage(item.thumbUrl) || item.thumbUrl === expected.thumbUrl) return item
    try {
      const { dataUrl } = await callHost('fetchRemoteImage', { url: item.thumbUrl }, { timeoutMs: 20000 })
      return { ...item, thumbSample: await draftCoverSample(dataUrl) }
    } catch { return item }
  }))
}

function DraftProofDifferences({ report }) {
  return h(React.Fragment, null,
    report.expectedCount !== report.returnedCount ? h('p', null, t('保存 {expected} 篇，读回 {actual} 篇。', { expected: report.expectedCount, actual: report.returnedCount })) : null,
    h('ul', null, report.articles.map((item, index) => item.issues.length === 0 ? null :
      h('li', { key: index }, `${item.title} · ${item.issues.map(issue => t(DRAFT_PROOF_LABELS[issue])).join(uiLanguage() === 'en' ? ', ' : '、')}`))),
  )
}

function DraftProofReadback({ report }) {
  return h('details', { className: 'ws-draft-proof-details' },
    h('summary', null, t('逐篇核对结果')),
    report.articles.map((item, index) => {
      const { title, issues, images, backgrounds, coverCheck } = item
      const facts = images && backgrounds ? [
        issues.includes('text') ? t('正文文字有变化') : t('正文文字一致'),
        issues.includes('images') ? t('配图有变化（回读 {returned} 张，保存 {expected} 张）', images) : t('配图 {count} 张一致', { count: images.returned }),
        ...(issues.includes('backgrounds') ? [t('背景图有变化（回读 {returned} 张，保存 {expected} 张）', backgrounds)]
          : issues.includes('placement') ? [t(DRAFT_PROOF_LABELS.placement)]
            : backgrounds.expected > 0 ? [t('背景图与摆放位置一致（{count} 张）', { count: backgrounds.returned })] : []),
        issues.includes('structure') ? t(DRAFT_PROOF_LABELS.structure) : t('分栏与表格一致'),
        ...(DRAFT_COVER_CHECK_LABELS[coverCheck] ? [t(DRAFT_COVER_CHECK_LABELS[coverCheck])] : []),
      ] : [t(DRAFT_PROOF_LABELS.missing)]
      return h('section', { key: index }, h('strong', null, title),
        h('ul', null, facts.map(fact => h('li', { key: fact }, fact))))
    }),
  )
}

function DraftProofPanel({ result, canRead, busy, accountScope, onMatched }) {
  const [state, setState] = React.useState({ phase: 'idle' })
  const read = async () => {
    setState({ phase: 'reading' })
    try {
      const items = await readWechatDraftForProof(result.mediaId, result.proof, result.accountScope ?? accountScope)
      const report = compareDraftProof(result.proof, items)
      setState({ phase: 'done', report })
      if (report.ok && !result.remoteFingerprint) onMatched(fingerprintWechatDraft(items))
    } catch (failure) {
      setState({ phase: 'error', message: localizeError(failure.code, failure.message || t('校样读取失败')) })
    }
  }
  const report = state.report
  return h('div', { className: 'ws-draft-proof' },
    h('div', { className: 'ws-row' },
      h(Button, { variant: 'ghost', disabled: !canRead || busy || state.phase === 'reading', onClick: read },
        t(state.phase === 'reading' ? '正在回读校样…' : state.phase === 'idle' ? '回读微信校样' : '重新回读校样')),
    ),
    canRead ? h('div', { 'aria-live': 'polite' },
      state.phase === 'error' ? h('p', { className: 'ws-error-text' }, t('草稿已保存，仍可重试回读。{reason}', { reason: state.message })) : null,
      report?.ok ? h('p', null, t('{count} 篇校样与保存时一致。', { count: report.expectedCount })) : null,
      report && !report.ok ? h('div', null,
        h('p', { className: 'ws-error-text' }, t('微信草稿与保存时有差异')),
        h(DraftProofDifferences, { report }),
      ) : null,
      report ? h(DraftProofReadback, { report }) : null,
    ) : h('p', { className: 'ws-hint' }, t('切回保存时使用的公众号，再回读校样。')),
  )
}

function LayoutRegression({ event, article, parsed, design }) {
  const summary = React.useMemo(() => {
    const original = parseArticle(event.text)
    const stored = composeDesign(event.design)
    const tree = buildArticle({ blocks: original.blocks, design: stored, resolveImage: expandImageRefs,
      meta: { title: event.title, author: event.meta?.author ?? '', date: formatDate(event.at),
        readingMinutes: measure(original.blocks, event.text).readingMinutes } })
    return [320, 375, 414].map(viewport => {
      const before = reviewArticleLayout(tree, original.blocks, { design: stored, viewport }).issues
      const after = reviewArticleLayout(article, parsed.blocks, { design, viewport }).issues
      return viewport + ' px · ' + before.length + ' → ' + after.length
    }).join(' / ')
  }, [event, article, parsed, design])
  return h('p', { className: 'ws-hint' }, t('版式提示数（历史稿 → 当前预览）'), ' ', summary)
}

function PublishSection(props) {
  const { store, design, doc, parsed, article, features, hostStatus, setHostStatus, toast, takeSnapshot, snapshotVersion, activePreview, onReviewPreview } = props
  const [configOpen, setConfigOpen] = React.useState(false)
  const [appId, setAppId] = React.useState('')
  const [appSecret, setAppSecret] = React.useState('')
  const [configBusy, setConfigBusy] = React.useState(false)
  const [accounts, setAccounts] = React.useState({ items: [], activeId: '' })
  const [accountName, setAccountName] = React.useState('')
  const [steps, setSteps] = React.useState([])
  const [busy, setBusy] = React.useState(false)
  const [lastResult, setResult] = React.useState(null)
  const [operationDocId, setOperationDocId] = React.useState('')
  const [error, setError] = React.useState(null)
  const [confirmPublish, setConfirmPublish] = React.useState('')
  const [overwriteCheck, setOverwriteCheck] = React.useState(null)
  const [coverBusy, setCoverBusy] = React.useState(false)
  const [bundleIds, setBundleIds] = React.useState([])
  const [draftBox, setDraftBox] = React.useState({ phase: 'idle', items: [], total: 0, offset: 0, error: '' })
  const [draftQuery, setDraftQuery] = React.useState('')
  const [draftBusy, setDraftBusy] = React.useState(false)
  const [deleteArm, setDeleteArm] = React.useState('')
  const [importingDraft, setImportingDraft] = React.useState('')
  const [snapshots, setSnapshots] = React.useState([])
  const [snapshotBusy, setSnapshotBusy] = React.useState(false)
  const [compareSnapshot, setCompareSnapshot] = React.useState(null)
  const [ledger, setLedger] = React.useState([])
  const [ledgerVersion, setLedgerVersion] = React.useState(0)
  const [compareLedger, setCompareLedger] = React.useState(null)
  const [statsResult, setStats] = React.useState({ phase: 'idle', items: [], days: 7, error: '' })
  const [statsBusy, setStatsBusy] = React.useState(false)
  const [networkState, setNetworkState] = React.useState({ phase: 'loading', mode: 'system', proxyUrl: '', error: '' })
  const [networkMode, setNetworkMode] = React.useState('system')
  const [networkProxy, setNetworkProxy] = React.useState('')
  const [networkBusy, setNetworkBusy] = React.useState(false)
  const [egress, setEgress] = React.useState(null)
  const [networkAdvanced, setNetworkAdvanced] = React.useState(false)
  const [wechatProbe, setWechatProbe] = React.useState(null)
  const [wechatBusy, setWechatBusy] = React.useState(false)
  const networkSettingsRef = React.useRef(null)
  React.useEffect(() => {
    let cancelled = false
    callHost('networkStatus')
      .then((value) => {
        if (cancelled) return
        const mode = value?.mode === 'proxy' ? 'proxy' : 'system'
        setNetworkState({ phase: 'ready', mode, proxyUrl: typeof value?.proxyUrl === 'string' ? value.proxyUrl : '', error: '' })
        setNetworkMode(mode)
      })
      .catch((failure) => {
        if (cancelled) return
        setNetworkState({ phase: 'error', mode: 'system', proxyUrl: '', error: failure.message || '' })
      })
    return () => { cancelled = true }
  }, [])
  const deleteArmTimer = React.useRef(undefined)
  React.useEffect(() => () => clearTimeout(deleteArmTimer.current), [])
  const coverInputRef = React.useRef(null)
  const publishing = React.useRef(false)
  const title = (doc.meta.title.trim() || parsed.title || '').trim()
  const savedMediaId = typeof doc.meta.draftMediaId === 'string' ? doc.meta.draftMediaId.trim() : ''
  const savedArticleCount = Number(doc.meta.draftArticleCount) || 0
  const author = doc.meta.author.trim()
  const digest = doc.meta.digest.trim() || deriveDigest(parsed.blocks)
  const coverDataUrl = localImageSource(doc.meta.coverDataUrl)
  const hasCustomCover = doc.meta.coverCustom === true
  const coverSource = hasCustomCover ? localImageSource(doc.meta.coverSource) : ''
  const coverAnchor = doc.meta.coverAnchor === 0 || doc.meta.coverAnchor === 1 ? doc.meta.coverAnchor : 0.5
  const cropChoices = doc.meta.coverCropAxis === 'x' ? ['左侧', '居中', '右侧'] : doc.meta.coverCropAxis === 'y' ? ['顶部', '居中', '底部'] : null
  const coverLayout = typeof doc.meta.coverLayout === 'string' ? doc.meta.coverLayout : 'left'
  const savedProof = savedMediaId === '' ? null : ledger.find(event => event.docId === doc.id
    && event.mediaId === savedMediaId && event.proof?.version === 1 && Array.isArray(event.proof.articles))
  const result = (operationDocId === doc.id ? lastResult : null) ?? (savedProof && { ...savedProof, kind: 'archived' })
  const targetAccount = JSON.stringify([hostStatus.activeId ?? '', hostStatus.appIdPreview ?? ''])
  const matchesTarget = saved => saved.accountScope ? saved.accountScope === hostStatus.accountScope : saved.targetAccount === targetAccount
  const overwriteWarning = overwriteCheck?.docId === doc.id && overwriteCheck.mediaId === savedMediaId && matchesTarget(overwriteCheck)
    ? overwriteCheck : null
  const accountBusy = configBusy || busy
  const networkControlsBusy = accountBusy || networkBusy || wechatBusy
  const saveDisabled = networkControlsBusy || coverBusy || hostStatus.phase === 'error' || activePreview != null

  const refreshSnapshots = React.useCallback(async () => {
    try { setSnapshots(await listSnapshots(doc.id, 8)) } catch { setSnapshots([]) }
  }, [doc.id])
  React.useEffect(() => { refreshSnapshots() }, [refreshSnapshots, snapshotVersion])
  React.useEffect(() => {
    let cancelled = false
    listLedgerEvents(doc.id, 20).then(items => { if (!cancelled) setLedger(items) }).catch(() => { if (!cancelled) setLedger([]) })
    return () => { cancelled = true }
  }, [doc.id, ledgerVersion])
  const stats = statsResult.scope && statsResult.scope === hostStatus.accountScope ? statsResult : { phase: 'idle', items: [] }
  const loadArticleStats = async () => {
    const scope = hostStatus.accountScope
    if (!scope) return
    setStatsBusy(true)
    try {
      const value = await callHost('articleStats', { days: 7, daily: true, expectedAccountScope: scope }, { timeoutMs: 60000 })
      if (value.accountScope !== scope) return
      setStats({ scope, incomplete: value.incomplete?.length, phase: 'ready', items: Array.isArray(value.items) ? value.items : [], days: value.days ?? 7, error: '' })
    } catch (failure) {
      setStats({ scope, phase: 'error', items: [], days: 7, error: localizeError(failure.code, failure.message || t('读取发布数据失败')) })
    } finally {
      setStatsBusy(false)
    }
  }

  const recordLedger = async (type, extra = {}) => {
    const saved = await appendLedgerEvent({
      docId: doc.id,
      type,
      title,
      theme: `${design.themeName} · ${design.variantName}`,
      text: doc.text,
      design: doc.design,
      meta: { ...doc.meta, draftMediaId: extra.mediaId, draftArticleCount: extra.count },
      ...extra,
    })
    if (saved) setLedgerVersion(value => value + 1)
    return saved
  }
  const keepRemoteBaseline = async fingerprint => {
    const id = result?.ledgerId ?? result?.id
    if (await rememberDraftFingerprint(id, fingerprint)) {
      setResult(previous => previous?.ledgerId === id ? { ...previous, remoteFingerprint: fingerprint } : previous)
      setLedgerVersion(value => value + 1)
    }
  }
  const saveManualSnapshot = async () => {
    if (typeof takeSnapshot !== 'function') return
    setSnapshotBusy(true)
    try {
      await takeSnapshot('manual', true)
      await refreshSnapshots()
    } finally {
      setSnapshotBusy(false)
    }
  }
  const restoreSnapshot = async (snapshot) => {
    if (typeof takeSnapshot === 'function') await takeSnapshot('before-restore')
    store.updateDoc(current => ({
      ...current,
      text: snapshot.text,
      design: snapshot.design,
      meta: { ...current.meta, ...snapshot.meta },
    }))
    setCompareSnapshot(null)
    toast(t('已恢复快照'))
  }

  const ledgerLabel = (type) => type === 'published' ? t('已发布') : type === 'updated' ? t('草稿更新') : t('草稿保存')
  const restoreLedger = (event) => {
    store.updateDoc(current => ({
      ...current,
      text: event.text,
      design: event.design,
      meta: { ...current.meta, ...event.meta },
    }))
    setCompareLedger(null)
    toast(t('已恢复到这条发布记录'))
  }

  const previewHtmlSize = React.useMemo(() => estimateWechatDraft(article.nodes), [article])

  const houseStyle = React.useMemo(() => auditHouseStyle(parsed.blocks, doc.text, doc.meta.styleGuide), [parsed.blocks, doc.text, doc.meta.styleGuide])

  const preflight = React.useMemo(() => {
    const checks = []
    const push = (level, label, detail) => checks.push({ level, label, detail })
    const formatSize = (bytes) => bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)}MB` : `${Math.round(bytes / 1024)}KB`
    if (title === '') push('error', t('标题为空'), t('先填标题再保存或发布'))
    else if (title.length > 64) push('warn', t('标题超过 64 字，保存时会被截断'), `${title.length}/64`)
    if (author.length > 8) push('warn', t('作者超过 8 字，保存时会被截断'), `${author.length}/8`)
    if (digest.length > 120) push('warn', t('摘要超过 120 字，保存时会被截断'), `${digest.length}/120`)
    if (!hostStatus.configured) push('warn', t('公众号还没配置'), t('保存/发布前先填写 AppID 和 AppSecret'))
    if (hasUnresolvedImageRefs(doc.text)) push('error', t('有图片还没从本地图库加载完'), t('等一秒再试'))
    else if (collectArticleImages(article.nodes).includes('')) push('error', t('正文有无效图片'), t('换成公开图片链接或上传图片'))
    const dataImages = collectDataImages(article.nodes)
    if (dataImages.length > 0) {
      const bytes = dataImages.reduce((sum, url) => sum + Math.floor((url.length * 3) / 4), 0)
      if (bytes > 6 * 1024 * 1024) push('warn', t('图片原始体积约 {size}，发布前会压缩', { size: formatSize(bytes) }), t('建议删减几张'))
      else push('ok', t('正文图片 {count} 张', { count: dataImages.length }), t('发布时自动上传'))
    }
    const remoteImages = collectRemoteImages(article.nodes)
    if (remoteImages.length > 0) {
      if (remoteImages.some(url => !/^https:/i.test(url))) push('warn', t('外链图片建议使用 HTTPS'), `${remoteImages.length}`)
      else push('ok', t('外链图片 {count} 张，发布时会转存', { count: remoteImages.length }), '')
    }
    if (previewHtmlSize.minimum.tooLarge) push('error', t('正文 HTML 须少于 20,000 字符且小于 1MB'), `${previewHtmlSize.minimum.characters} / 20,000`)
    else if (previewHtmlSize.estimate.characters >= 18000) push('warn', t('正文 HTML 估计 {count} 字符，草稿接口上限为 20,000 字符', { count: previewHtmlSize.estimate.characters }), formatSize(previewHtmlSize.estimate.bytes))
    if (houseStyle.bannedHits.length > 0) push('warn', t('禁用词出现 {count} 次', { count: houseStyle.bannedHits.reduce((sum, item) => sum + item.count, 0) }), houseStyle.bannedHits.map(item => item.word).join('、'))
    if (houseStyle.longParagraphs > 0) push('warn', t('超过段落上限 {count} 段', { count: houseStyle.longParagraphs }), `${houseStyle.guide.maxParagraphChars} ${t('字')}`)
    if (houseStyle.missingCaptions > 0) push('warn', t('缺图注 {count} 张', { count: houseStyle.missingCaptions }), t('规范要求正文图片带图注'))
    if (coverDataUrl !== '' || doc.meta.coverCustom === true) push('ok', t('封面已就绪'), '')
    else push('warn', t('封面还在生成'), t('等封面出现或手动上传'))
    if (bundleIds.length > 0) push('ok', t('合集共 {count} 篇', { count: bundleIds.length + 1 }), t('保存时会逐篇上传'))
    return checks
  }, [previewHtmlSize, article, title, author, digest, hostStatus.configured, coverDataUrl, doc.text, doc.meta.coverCustom, bundleIds.length, houseStyle])

  const qa = React.useMemo(() => {
    const errors = preflight.filter(item => item.level === 'error').length
    const warnings = preflight.filter(item => item.level === 'warn').length
    const aiHashes = Array.isArray(doc.meta.aiHashes) ? doc.meta.aiHashes : []
    const lockedHashes = Array.isArray(doc.meta.lockedHashes) ? doc.meta.lockedHashes : []
    const aiCount = parsed.blocks.filter(block => aiHashes.includes(hashBlock(block.text))).length
    const lockedCount = parsed.blocks.filter(block => lockedHashes.includes(hashBlock(block.text))).length
    const titleText = title
    const digestText = digest
    const distributionCount = (titleText.length > 36 ? 1 : 0) + (digestText.length > 54 ? 1 : 0) + (coverDataUrl === '' ? 1 : 0)
    const issues = errors + warnings + houseStyle.violations + distributionCount
    const status = errors > 0 ? 'blocked' : issues > 0 ? 'review' : 'ready'
    return { errors, warnings, aiCount, lockedCount, distributionCount, issues, status }
  }, [preflight, parsed.blocks, doc.meta.aiHashes, doc.meta.lockedHashes, title, digest, coverDataUrl, houseStyle])

  React.useEffect(() => {
    // Keep the generated cover in step with the current theme; a cover the user
    // uploaded themselves stays untouched.
    if (doc.meta.coverCustom === true) return
    let cancelled = false
    renderCover({ title, design, layout: coverLayout }).then(generated => {
      const active = store.getDoc()
      if (!cancelled && active.id === doc.id && active.design === doc.design && active.meta.coverCustom !== true && generated !== active.meta.coverDataUrl) {
        store.updateMeta({ coverDataUrl: generated }, { history: false })
      }
    }).catch(() => { /* The publish step reports canvas failures. */ })
    return () => { cancelled = true }
  }, [title, design, doc.id, doc.meta.coverCustom, coverLayout])

  const regenerateCover = async () => {
    setCoverBusy(true)
    try {
      const generated = await renderCover({ title, design, layout: coverLayout })
      const active = store.getDoc()
      if (active.id !== doc.id || active.design !== doc.design) return
      store.updateMeta({ coverDataUrl: generated, coverCustom: false, coverSource: null, coverAnchor: null, coverCropAxis: null })
      toast('已按新版式重绘封面')
    } catch (failure) {
      toast(failure.message || t('封面生成失败'), 'error')
    } finally {
      setCoverBusy(false)
    }
  }

  const updateCoverCrop = async (file, anchor = 0.5) => {
    if (coverBusy || accountBusy) return
    setCoverBusy(true)
    try {
      const source = file ? (await compressImage(await readEditorialImage(file), 1280)).dataUrl : coverSource
      const crop = await cropToCover(source, anchor)
      const active = store.getDoc()
      if (active.id !== doc.id || (file === null && active.meta.coverSource !== coverSource)) return
      store.updateMeta({ coverDataUrl: crop.dataUrl, coverCustom: true, coverSource: source, coverAnchor: anchor, coverCropAxis: crop.axis })
      toast(t(file ? '已换成你上传的封面' : '已调整封面取景'), 'success')
    } catch (failure) {
      toast(failure.message || t('封面处理失败'), 'error')
    } finally {
      setCoverBusy(false)
    }
  }

  const loadAccounts = async () => {
    try {
      const value = await callHost('listAccounts')
      setAccounts({ items: Array.isArray(value.accounts) ? value.accounts : [], activeId: value.activeId ?? '' })
    } catch {
      setAccounts({ items: [], activeId: '' })
    }
  }
  React.useEffect(() => { if (hostStatus.configured) loadAccounts() }, [hostStatus.configured])

  const makeActive = (value) => {
    const active = (value.accounts ?? []).find(item => item.active) ?? (value.accounts ?? []).find(item => item.id === value.activeId)
    setAccounts({ items: Array.isArray(value.accounts) ? value.accounts : [], activeId: value.activeId ?? '' })
    setHostStatus(current => ({
      ...current,
      phase: 'ready',
      configured: active !== undefined,
      activeId: value.activeId ?? '',
      appIdPreview: active?.appIdPreview ?? null,
      accountScope: value.accountScope,
      message: '',
    }))
  }

  const switchAccount = async (id) => {
    setConfigBusy(true)
    try {
      const value = await callHost('switchAccount', { id })
      makeActive(value)
      setWechatProbe(null)
      toast(t('已切换公众号账号'), 'success')
    } catch (failure) {
      toast(failure.message || t('切换账号失败'), 'error')
    } finally {
      setConfigBusy(false)
    }
  }

  const removeAccount = async (id) => {
    setConfigBusy(true)
    try {
      const value = await callHost('removeAccount', { id })
      makeActive(value)
      toast(t('账号已删除'))
    } catch (failure) {
      toast(failure.message || t('删除账号失败'), 'error')
    } finally {
      setConfigBusy(false)
    }
  }

  const saveConfig = async () => {
    setConfigBusy(true)
    try {
      const value = await callHost('saveAccount', { name: accountName.trim(), appId: appId.trim(), appSecret: appSecret.trim(), activate: true })
      makeActive(value)
      setWechatProbe(null)
      setConfigOpen(false)
      setAccountName('')
      setAppId('')
      setAppSecret('')
      toast(t('公众号账号已保存到本机凭据库'), 'success')
    } catch (failure) {
      toast(failure.message || t('保存失败'), 'error')
    } finally {
      setConfigBusy(false)
    }
  }

  const showNetworkSettings = () => {
    const details = networkSettingsRef.current
    if (!details) return
    details.open = true
    if (!hostStatus.externalCredentials) setNetworkAdvanced(true)
    details.scrollIntoView?.({ block: 'nearest' })
  }

  const saveNetworkSettings = async () => {
    setNetworkBusy(true)
    try {
      const value = await callHost('saveNetwork', { mode: networkMode, proxyUrl: networkProxy })
      const mode = value?.mode === 'proxy' ? 'proxy' : 'system'
      setNetworkState({ phase: 'ready', mode, proxyUrl: typeof value?.proxyUrl === 'string' ? value.proxyUrl : '', error: '' })
      setNetworkMode(mode)
      setNetworkProxy('')
      setEgress(null)
      setWechatProbe(null)
      toast(t('代理设置已保存'), 'success')
      if (hostStatus.configured) await probeWechatEgress(1)
    } catch (failure) {
      toast(localizeError(failure.code, failure.message || t('代理设置保存失败')), 'error')
    } finally {
      setNetworkBusy(false)
    }
  }

  const probeWechatEgress = async (samples = 3) => {
    setWechatBusy(true)
    try {
      const value = await callHost('probeWechatEgress', { samples }, { timeoutMs: 65000 })
      setWechatProbe(value)
      if (value?.changing === true) toast(t('微信出口 IP 在变化，白名单会一直失效'), 'error')
      else if (value?.whitelisted === true) toast(t('微信接口连接正常，当前出口已在白名单'), 'success')
      else toast(t('微信连接验证未通过，见网络与出口。'), 'error')
    } catch (failure) {
      setWechatProbe(null)
      toast(localizeError(failure.code, failure.message || t('检测微信出口失败')), 'error')
    } finally {
      setWechatBusy(false)
    }
  }

  const copyWechatIp = async () => {
    const ips = (wechatProbe?.ips ?? []).join('\n')
    if (ips === '') return
    try {
      await copyPlainText(ips)
      toast(t('已复制出口 IP'), 'success')
    } catch {
      toast(t('复制失败，请手动选中 IP'), 'error')
    }
  }

  const probeNetworkEgress = async () => {
    setNetworkBusy(true)
    setEgress(null)
    try {
      const value = await callHost('probeNetwork')
      setEgress(value)
    } catch (failure) {
      toast(localizeError(failure.code, failure.message || t('出口检测失败')), 'error')
    } finally {
      setNetworkBusy(false)
    }
  }

  const clearConfig = async () => {
    setConfigBusy(true)
    try {
      await callHost('clearConfig')
      setAccounts({ items: [], activeId: '' })
      setHostStatus({ phase: 'ready', configured: false, appIdPreview: null, message: '' })
      setWechatProbe(null)
      toast('已清除本机保存的公众号密钥')
    } catch (failure) {
      toast(failure.message || t('清除失败'), 'error')
    } finally {
      setConfigBusy(false)
    }
  }

  const loadDrafts = async (offset = 0) => {
    setDraftBusy(true)
    try {
      const value = await callHost('listDrafts', { count: 10, offset })
      setDraftBox({
        phase: 'ready',
        items: Array.isArray(value.items) ? value.items : [],
        total: Number(value.totalCount) || 0,
        offset,
        error: '',
      })
    } catch (failure) {
      setDraftBox({ phase: 'error', items: [], total: 0, offset, error: failure.message || t('读取草稿箱失败') })
    } finally {
      setDraftBusy(false)
    }
  }

  const removeDraft = async (mediaId) => {
    if (deleteArm !== mediaId) {
      setDeleteArm(mediaId)
      clearTimeout(deleteArmTimer.current)
      deleteArmTimer.current = setTimeout(() => setDeleteArm(''), 4000)
      return
    }
    clearTimeout(deleteArmTimer.current)
    setDeleteArm('')
    try {
      await callHost('deleteDraft', { mediaId })
      setDraftBox(current => ({ ...current, items: current.items.filter(item => item.mediaId !== mediaId), total: Math.max(0, current.total - 1) }))
      toast(t('草稿已删除'))
    } catch (failure) {
      toast(failure.message || t('删除失败'), 'error')
    }
  }

  const importDraft = async (item) => {
    setImportingDraft(item.mediaId)
    try {
      const value = await callHost('getDraft', { mediaId: item.mediaId }, { timeoutMs: 60000 })
      const articles = Array.isArray(value.items) ? value.items : []
      let imported = 0
      for (const article of articles) {
        const markdown = htmlToMarkdown(article.content ?? '').trim()
        if (markdown.length < 20) continue
        const parsedImport = parseArticle(markdown)
        const designImport = autoCompose(parsedImport.blocks, markdown, 0).design
        store.addDoc(markdown, designImport, {
          title: article.title || parsedImport.title || '',
          author: article.author || '',
          digest: article.digest || '',
          sourceUrl: article.contentSourceUrl || '',
          needOpenComment: article.needOpenComment === true,
          onlyFansCanComment: article.onlyFansCanComment === true,
        })
        imported += 1
      }
      if (imported === 0) throw Object.assign(new Error(t('这篇草稿里没有可导入的正文')), { code: 'draft-empty' })
      toast(t('已导入 {count} 篇草稿', { count: imported }), 'success')
    } catch (failure) {
      toast(localizeError(failure.code, failure.message || t('草稿导入失败')), 'error')
    } finally {
      setImportingDraft('')
    }
  }

  const runPublish = async (mode, confirmedFingerprint = null) => {
    if (saveDisabled || publishing.current) return
    if (hasUnresolvedImageRefs(doc.text)) { toast('正文图片还在从本地图库读取，等一秒再发布。', 'error'); return }
    if (title === '') { toast('先填文章标题', 'error'); return }
    publishing.current = true
    const accountScope = hostStatus.accountScope
    const callWechat = (action, payload, options) => callHost(action, { ...payload, expectedAccountScope: accountScope }, options)
    setBusy(true)
    setOperationDocId(doc.id)
    setConfirmPublish('')
    setOverwriteCheck(null)
    setResult(null)
    setError(null)
    setSteps([])
    const push = (label, state, detail) => setSteps(list => [...list, { label, state, detail }])
    const markLastDone = () => setSteps(list => list.map((step, index) => (index === list.length - 1 ? { ...step, state: 'done' } : step)))

    try {
      if (typeof takeSnapshot === 'function') await takeSnapshot('before-publish')
      if (!hostStatus.configured) {
        throw Object.assign(new Error(t('还没有配置公众号 AppID / AppSecret')), { code: 'not-configured' })
      }
      push(t('检查公众号配置'), 'done')

      const extras = bundleIds
        .map(id => store.docs.find(entry => entry.id === id))
        .filter(entry => entry !== undefined && entry.id !== doc.id)
        .slice(0, 7)
      const entries = [doc, ...extras]
      const preparedArticles = []
      if (mode === 'update' && savedMediaId === '') throw new Error(t('当前草稿还没有关联公众号草稿，请先另存为新草稿'))
      if (mode === 'update' && savedArticleCount > 0 && savedArticleCount !== entries.length) {
        throw new Error(t('合集篇数从 {old} 篇变成 {next} 篇，无法覆盖更新；请另存为新草稿', { old: savedArticleCount, next: entries.length }))
      }
      if (mode === 'update') {
        const baseline = result?.mediaId === savedMediaId && result.proof ? result : savedProof
        if (baseline && !matchesTarget(baseline)) throw new Error(t('切回保存草稿时使用的公众号再更新。'))
        push(t('核对微信后台草稿'), 'running')
        let items
        try { items = await readWechatDraftForProof(savedMediaId, baseline?.proof, accountScope) }
        catch (failure) {
          if (failure?.code !== 'invalid-media') throw failure
          store.linkWechatDraft(doc.id, savedMediaId, '', 0)
          throw new Error(t('关联的公众号草稿已失效，已解除关联；请点「保存到草稿箱」重新建立。'))
        }
        const fingerprint = fingerprintWechatDraft(items)
        const report = baseline?.proof ? compareDraftProof(baseline.proof, items) : null
        const otherEdits = Boolean(baseline?.remoteFingerprint && baseline.remoteFingerprint !== fingerprint)
        const canOverwrite = items.length === entries.length
        markLastDone()
        if (!canOverwrite || (confirmedFingerprint !== fingerprint && (!report?.ok || otherEdits))) {
          setOverwriteCheck({ docId: doc.id, mediaId: savedMediaId, targetAccount, accountScope, fingerprint, report, otherEdits, canOverwrite,
            expected: entries.length, actual: items.length })
          return
        }
      }
      const drafts = entries.map((entry, index) => {
        const prefix = entries.length > 1 ? `第 ${index + 1} 篇：` : ''
        const parsedEntry = parseArticle(entry.text)
        const designEntry = composeDesign(entry.design)
        const entryTitle = (entry.meta.title.trim() || parsedEntry.title || '').trim()
        if (entryTitle === '') throw new Error(`${prefix}标题为空，先填标题再发布`)
        const entryAuthor = entry.meta.author.trim()
        const entryDigest = entry.meta.digest.trim() || deriveDigest(parsedEntry.blocks)
        const readingMinutes = measure(parsedEntry.blocks, entry.text).readingMinutes
        const tree = buildArticle({
          blocks: parsedEntry.blocks,
          design: designEntry,
          meta: { title: entryTitle, author: entryAuthor, date: formatDate(entry.updatedAt), readingMinutes },
          resolveImage: expandImageRefs,
        })
        if (collectArticleImages(tree.nodes).includes('')) throw new Error(`${prefix}${t('正文有无效图片')}`)
        if (estimateWechatDraft(tree.nodes).minimum.tooLarge) throw new Error(`${prefix}${t('正文 HTML 须少于 20,000 字符且小于 1MB')}`)
        return { entry, prefix, designEntry, entryTitle, entryAuthor, entryDigest, tree }
      })
      push(t('检查正文与合集长度'), 'done')

      const transferredImages = new Map()
      const coverProof = []
      for (const [index, { entry, prefix, designEntry, entryTitle, entryAuthor, entryDigest, tree }] of drafts.entries()) {
        rewriteImageSources(tree.nodes, transferredImages)
        const dataImages = collectDataImages(tree.nodes)
        if (dataImages.length > 0) {
          push(`${prefix}压缩并上传正文图片（${dataImages.length} 张）`, 'running')
          const preparedImages = []
          const originalById = new Map()
          for (let imageIndex = 0; imageIndex < dataImages.length; imageIndex += 1) {
            const original = dataImages[imageIndex]
            const id = `img-${index}-${imageIndex}`
            const compressed = await compressImage(original)
            preparedImages.push({ id, dataUrl: compressed.dataUrl, name: `image-${imageIndex}.jpg` })
            originalById.set(id, original)
          }
          for (let offset = 0; offset < preparedImages.length; offset += 3) {
            const value = await callWechat('uploadImages', { images: preparedImages.slice(offset, offset + 3) }, { timeoutMs: 180000 })
            for (const image of value.images ?? []) {
              const original = originalById.get(image.id)
              if (original && image.url) transferredImages.set(original, image.url)
            }
          }
          rewriteImageSources(tree.nodes, transferredImages)
          markLastDone()
        }

        const remoteImages = collectRemoteImages(tree.nodes)
        if (remoteImages.length > 0) {
          push(`${prefix}转存外链图片（${remoteImages.length} 张）`, 'running')
          const value = await callWechat('importImages', { urls: remoteImages }, { timeoutMs: 180000 })
          for (const image of value.images ?? []) {
            if (image.url && image.wechatUrl) transferredImages.set(image.url, image.wechatUrl)
          }
          rewriteImageSources(tree.nodes, transferredImages)
          markLastDone()
        }

        if (collectArticleImages(tree.nodes).some(src => !isWechatImage(src))) throw new Error(`${prefix}${t('有正文图片未能转存到微信 CDN')}`)
        const html = serializeNodes(tree.nodes, { compact: true })
        const size = measureDraftHtml(html)
        if (size.tooLarge) throw new Error(`${prefix}${t('正文 HTML 须少于 20,000 字符且小于 1MB')}`)
        push(`${prefix}生成内联样式正文`, 'done', `${Math.round(size.bytes / 1024)}KB`)

        push(`${prefix}上传封面到素材库`, 'running')
        const cover = entry.meta.coverCustom === true && typeof entry.meta.coverDataUrl === 'string' && entry.meta.coverDataUrl !== ''
          ? entry.meta.coverDataUrl
          : await renderCover({ title: entryTitle, design: designEntry, layout: entry.meta.coverLayout })
        const coverValue = await callWechat('uploadCover', { dataUrl: cover, name: 'cover.png' }, { timeoutMs: 120000 })
        const thumbSample = entry.meta.coverCustom === true ? await draftCoverSample(cover) : undefined
        coverProof.push({ thumbUrl: coverValue.url, thumbSample })
        markLastDone()

        preparedArticles.push({
          title: entryTitle,
          author: entryAuthor === '' ? undefined : entryAuthor,
          digest: entryDigest,
          content: html,
          thumbMediaId: coverValue.mediaId,
          contentSourceUrl: entry.meta.sourceUrl.trim() || undefined,
          needOpenComment: entry.meta.needOpenComment === true,
          onlyFansCanComment: entry.meta.needOpenComment === true && entry.meta.onlyFansCanComment === true,
        })
      }

      const proof = createDraftProof(preparedArticles.map((article, index) => ({ ...article, ...coverProof[index] })))
      const confirmDraftSaved = async (value, type) => {
        const { mediaId } = value
        const warnings = Array.isArray(value.warnings) ? value.warnings : []
        const at = Date.now()
        setSteps(list => list.map((step, index) => (index === list.length - 1 ? { ...step, state: 'done', detail: warnings.join('；') || mediaId } : step)))
        store.linkWechatDraft(doc.id, savedMediaId, mediaId, preparedArticles.length)
        const saved = await recordLedger(type, { mediaId, count: preparedArticles.length,
          ...(mode === 'publish' ? {} : { targetAccount, accountScope, proof }),
        }).catch(() => false)
        setResult({ kind: 'draft', mediaId, at, warnings, count: preparedArticles.length, proof, targetAccount, accountScope, saved: !!saved, ledgerId: saved || '' })
      }

      if (mode === 'update') {
        push(t('更新公众号草稿'), 'running')
        try {
          const updated = await callWechat('updateDraft', { mediaId: savedMediaId, articles: preparedArticles }, { timeoutMs: 120000 })
          await confirmDraftSaved(updated, 'updated')
          toast(t('已更新公众号草稿'), 'success')
        } catch (failure) {
          if (failure?.code === 'invalid-media') {
            store.linkWechatDraft(doc.id, savedMediaId, '', 0)
            throw new Error(t('关联的公众号草稿已失效，已解除关联；请点「保存到草稿箱」重新建立。'))
          }
          throw failure
        }
        return
      }
      push(`写入公众号草稿箱${preparedArticles.length > 1 ? `（${preparedArticles.length} 篇）` : ''}`, 'running')
      const draft = await callWechat('createDraft', { articles: preparedArticles }, { timeoutMs: 120000 })
      await confirmDraftSaved(draft, 'draft')

      if (mode === 'publish') {
        push(t('提交发布'), 'running')
        const published = await callWechat('publish', { mediaId: draft.mediaId }, { timeoutMs: 120000 })
        setSteps(list => list.map((step, index) => (index === list.length - 1 ? { ...step, state: 'done', detail: published.publishId } : step)))
        let status = null
        try {
          for (let attempt = 0; attempt < 6; attempt += 1) {
            await new Promise(resolve => setTimeout(resolve, 2500))
            status = await callWechat('publishStatus', { publishId: published.publishId })
            if (status.publishStatus !== 1) break
          }
        } catch {
          status = { publishStatus: -1, statusText: t('状态查询失败，发布可能仍在继续，稍后到公众号后台确认') }
        }
        if (status?.publishStatus === 0) {
          const saved = await recordLedger('published', { mediaId: draft.mediaId, publishId: published.publishId,
            count: preparedArticles.length, targetAccount, accountScope, proof }).catch(() => false)
          if (!saved) toast(t('微信已发布，本地发布记录未能保存。'), 'error')
        }
        setResult({ kind: 'published', mediaId: draft.mediaId, publishId: published.publishId, status, count: preparedArticles.length })
        push(
          t('发布结果'),
          status?.publishStatus === 0 || status?.publishStatus === 1 ? 'done' : status?.publishStatus === -1 ? 'running' : 'error',
          status?.statusText ?? t('状态未知'),
        )
      }
      toast(mode === 'publish' ? t('已提交发布，结果见下方状态') : t('已保存到公众号草稿箱'), 'success')
    } catch (failure) {
      setError({ message: failure.message || t('发布失败'), code: failure.code })
      if (failure.code === 'ip-not-allowed') {
        setWechatProbe({ whitelisted: false, ips: failure.detail?.ip ? [failure.detail.ip] : [] })
      }
      if (failure.code === 'wechat-account-changed') await callHost('listAccounts').then(makeActive).catch(() => {})
      toast(failure.message || t('发布失败'), 'error')
      setSteps(list => list.map((step, index) => (index === list.length - 1 && step.state === 'running' ? { ...step, state: 'error' } : step)))
    } finally {
      publishing.current = false
      setBusy(false)
    }
  }

  const blocked = preflight.find(item => item.level === 'error')
  const quickSaveDisabled = saveDisabled || !hostStatus.configured || blocked !== undefined
  return h('div', { className: 'ws-sections' },
    h('section', { className: 'ws-card ws-publish-quick', 'aria-label': t('保存与校样') },
      h('div', { className: 'ws-card-head' }, h(Icon, { name: 'save', size: 14 }), h('strong', null, t('保存与校样'))),
      hostStatus.phase === 'loading' ? h('p', { className: 'ws-hint' }, t('正在连接公众号…')) : null,
      hostStatus.phase === 'ready' && !hostStatus.configured ? h('p', { className: 'ws-hint' }, t('打开「公众号与网络」完成配置。')) : null,
      hostStatus.phase === 'error' ? h('p', { className: 'ws-hint danger' }, hostStatus.message) : null,
      hostStatus.configured && hostStatus.appIdPreview ? h('p', { className: 'ws-hint' }, t('当前公众号 {account}', { account: hostStatus.appIdPreview })) : null,
      blocked ? h('p', { className: 'ws-hint danger' }, blocked.label + (blocked.detail ? '。' + blocked.detail : '')) : null,
      activePreview ? h('div', { className: 'ws-confirm ws-draft-preview' },
        h('p', null, t('正在预览{label}。请先应用方案，或切回已应用版式再保存。', { label: activePreview.label })),
        h(Button, { onClick: onReviewPreview }, t('回到 AI 方案')),
        h(Button, { variant: 'ghost', onClick: activePreview.showApplied }, t('切回已应用版式')),
      ) : null,
      h('div', { className: 'ws-publish-actions' },
        savedMediaId !== ''
          ? h(Button, { icon: 'save', variant: 'primary', disabled: quickSaveDisabled, onClick: () => runPublish('update') }, busy ? t('处理中…') : t('更新当前草稿'))
          : h(Button, { icon: 'save', variant: 'primary', disabled: quickSaveDisabled, onClick: () => runPublish('draft') }, busy ? t('处理中…') : t('保存到草稿箱')),
        savedMediaId !== ''
          ? h(Button, { disabled: quickSaveDisabled, onClick: () => runPublish('draft') }, t('另存新草稿'))
          : null,
      ),
      savedMediaId !== ''
        ? h('p', { className: 'ws-hint' }, savedArticleCount > 0 ? t('已关联公众号草稿（{count} 篇）；更新会覆盖后台对应文章。', { count: savedArticleCount }) : t('这篇已关联公众号草稿；更新会覆盖后台那一篇。'))
        : null,
      overwriteWarning ? h('div', { className: 'ws-confirm ws-overwrite-check', role: 'status' },
        h('strong', null, t(overwriteWarning.report === null ? '这篇草稿缺少保存时的校样' : '微信后台草稿已有改动')),
        overwriteWarning.report && !overwriteWarning.report.ok ? h(DraftProofDifferences, { report: overwriteWarning.report }) : null,
        overwriteWarning.otherEdits && overwriteWarning.report?.ok ? h('p', null, t('后台正文样式、HTML 或封面链接有变化。')) : null,
        !overwriteWarning.canOverwrite ? h('p', null, t('本机准备 {expected} 篇，后台有 {actual} 篇。请另存新草稿。', overwriteWarning)) : null,
        h('div', { className: 'ws-row' },
          overwriteWarning.canOverwrite ? h(Button, { variant: 'danger', disabled: quickSaveDisabled, onClick: () => runPublish('update', overwriteWarning.fingerprint) },
            t('确认覆盖微信草稿')) : null,
          h(Button, { disabled: quickSaveDisabled, onClick: () => runPublish('draft') }, t('保留后台稿并另存')),
          h(Button, { variant: 'ghost', onClick: () => setOverwriteCheck(null) }, t('取消')),
        ),
      ) : null,
      operationDocId === doc.id && steps.length > 0
        ? h('div', { className: 'ws-steps' }, steps.map((step, index) => h('div', { key: index, className: 'ws-step ' + step.state },
          h('span', { className: 'ws-step-dot' }),
          h('span', { className: 'ws-step-label' }, step.label),
          step.detail ? h('span', { className: 'ws-step-detail' }, step.detail) : null,
        )))
        : null,
      operationDocId === doc.id && error
        ? h('div', { className: 'ws-error' },
          h('strong', null, error.message),
          error.code === 'ip-not-allowed' ? h(Button, { onClick: showNetworkSettings }, t('检查出口或设置固定代理')) : null,
          error.code === 'api-unauthorized' ? h('p', null, t('未认证的订阅号通常没有发布接口，改用「保存到草稿箱」或「复制 HTML」。')) : null,
          error.code === 'not-configured' ? h('p', null, t('打开「公众号与网络」完成配置。')) : null,
        )
        : null,
      result
        ? h('div', { className: 'ws-result' },
          h('strong', null, result.kind === 'archived' ? t('存档校样') : result.kind === 'published' ? t('已提交发布') : t('已进入草稿箱')),
          result.kind === 'draft' ? h('p', null, result.count > 1 ? t('已写入 {count} 篇多图文草稿，到公众号后台「内容管理 → 草稿箱」查看。', { count: result.count }) : t('到公众号后台「内容管理 → 草稿箱」就能看到这篇，手机预览后手动发布。')) : null,
          result.kind === 'archived' ? h('p', null, t('对照 {time} 的保存版本。', { time: new Date(result.at).toLocaleString() })) : null,
          result.saved === false ? h('p', { className: 'ws-hint' }, t('校样基准未能写入本机，本次打开期间仍可回读。')) : null,
          result.kind === 'published'
            ? h('p', null, t('发布状态：{status}', { status: result.status?.statusText ?? t('发布中，稍后可在后台查看') }))
            : null,
          result.warnings && result.warnings.length > 0 ? h('p', null, t('提示：{warnings}', { warnings: result.warnings.join('；') })) : null,
          result.proof ? h(DraftProofPanel, { key: `${result.mediaId}:${result.at}`, result, onMatched: keepRemoteBaseline,
            accountScope: hostStatus.accountScope, canRead: hostStatus.configured && matchesTarget(result), busy: accountBusy }) : null,
          h('a', { className: 'ws-link', href: 'https://mp.weixin.qq.com/', target: '_blank', rel: 'noreferrer' }, t('打开公众号后台')),
        )
        : null,
    ),
    h('section', { className: 'ws-group', 'aria-label': t('微信列表封面') },
      h('div', { className: 'ws-group-head' }, h('span', null, t('微信列表封面')), h('span', { className: 'ws-group-note' }, '2.35:1')),
      coverDataUrl !== ''
        ? h('img', { className: 'ws-cover', src: coverDataUrl, alt: t('封面预览') })
        : h('div', { className: 'ws-cover ws-cover-empty' }, t('封面生成中…')),
      h('div', { className: 'ws-row' },
        h(Button, { icon: 'image', onClick: () => coverInputRef.current?.click(), disabled: coverBusy || accountBusy },
          t(coverBusy ? '处理中…' : hasCustomCover ? '替换列表封面' : '上传列表封面')),
        h('input', { ref: coverInputRef, type: 'file', accept: EDITORIAL_IMAGE_TYPES, hidden: true, onChange: event => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) updateCoverCrop(file)
        } }),
        h(Button, { onClick: regenerateCover, disabled: coverBusy || accountBusy }, t('按版式重绘')),
        coverDataUrl.startsWith('data:image/png;base64,') ? h(Button, { onClick: () => downloadPng('wechat-cover.png', coverDataUrl) }, t('下载封面'))
          : coverDataUrl.startsWith('data:image/jpeg;base64,') ? h(Button, { onClick: () => downloadFile('wechat-cover.jpg',
            Uint8Array.from(atob(coverDataUrl.split(',')[1]), character => character.charCodeAt(0)), 'image/jpeg') }, t('下载封面')) : null,
      ),
      hasCustomCover ? (coverSource && cropChoices ? h('div', { className: 'ws-chips ws-cover-layouts', role: 'group', 'aria-label': t('封面取景位置') },
        cropChoices.map((label, index) => h('button', { key: label, type: 'button', disabled: coverBusy || accountBusy,
          className: 'ws-chip' + (coverAnchor === index / 2 ? ' on' : ''), 'aria-pressed': coverAnchor === index / 2,
          onClick: () => updateCoverCrop(null, index / 2),
        }, t(label)))) : null)
        : h('div', { className: 'ws-chips ws-cover-layouts', role: 'group', 'aria-label': t('自动封面版式') },
          [['left', '左对齐'], ['center', '居中'], ['bottom', '底部'], ['minimal', '极简']].map(([value, label]) => h('button', {
            key: value, type: 'button', disabled: coverBusy || accountBusy, 'aria-pressed': coverLayout === value,
            className: 'ws-chip' + (coverLayout === value ? ' on' : ''), onClick: () => store.updateMeta({ coverLayout: value }),
          }, t(label)))),
    ),
    h('details', { className: 'ws-publish-settings', ref: networkSettingsRef, open: hostStatus.phase !== 'loading' && !hostStatus.configured },
      h('summary', null, t('公众号与网络')),
      h('div', { className: 'ws-sections' },
        h('div', { className: 'ws-card' },
          h('div', { className: 'ws-card-head' },
            h(Icon, { name: 'key', size: 14 }),
            h('span', null, t('公众号配置')),
            h('span', { className: 'ws-badge ' + (hostStatus.configured ? 'ok' : '') }, hostStatus.configured ? t('已配置') : hostStatus.phase === 'error' ? t('服务未响应') : t('未配置')),
          ),
          hostStatus.phase === 'error'
            ? h('p', { className: 'ws-hint danger' }, hostStatus.message)
            : null,
          hostStatus.configured
            ? h('p', { className: 'ws-hint' }, `AppID：${hostStatus.appIdPreview ?? t('（已保存）')}。密钥只在本机凭据库，页面拿不到明文。`)
            : h('p', { className: 'ws-hint' }, hostStatus.externalCredentials
              ? t('在 ZCode 插件详情的「配置」中填写公众号 AppID 与 AppSecret，再重新打开工作台。')
              : t('在公众号后台「设置与开发 → 基本配置」拿到 AppID 与 AppSecret。还需要把本机出口 IP 加进白名单。')),
          accounts.items.length > 0
            ? h('div', { className: 'ws-accounts' },
              accounts.items.map(item => h('div', { key: item.id, className: 'ws-account-row' + (item.active ? ' on' : '') },
                h('span', { className: 'ws-account-name' }, item.name),
                h('span', { className: 'ws-account-id' }, item.appIdPreview),
                item.active
                  ? h('span', { className: 'ws-badge ok' }, t('当前'))
                  : h('button', { type: 'button', className: 'ws-link', disabled: networkControlsBusy, onClick: () => switchAccount(item.id) }, t('切换')),
                accounts.items.length > 1 && !item.active
                  ? h('button', { type: 'button', className: 'ws-link danger', disabled: networkControlsBusy, onClick: () => removeAccount(item.id) }, t('删除'))
                  : null,
              )),
            )
            : null,
          configOpen
            ? h('div', { className: 'ws-config' },
              h('label', { className: 'ws-field' }, h('span', { className: 'ws-field-label' }, t('账号名称')), h('input', { className: 'ws-input', value: accountName, placeholder: t('例如：品牌主号'), onChange: event => setAccountName(event.target.value) })),
              h('label', { className: 'ws-field' }, h('span', { className: 'ws-field-label' }, 'AppID'), h('input', { className: 'ws-input', value: appId, placeholder: t('wx 开头的一串字符'), onChange: event => setAppId(event.target.value) })),
              h('label', { className: 'ws-field' }, h('span', { className: 'ws-field-label' }, 'AppSecret'), h('input', { className: 'ws-input', type: 'password', value: appSecret, placeholder: t('32 位密钥，保存后不再显示'), onChange: event => setAppSecret(event.target.value) })),
              h('div', { className: 'ws-row' },
                h(Button, { variant: 'primary', disabled: networkControlsBusy || appId.trim() === '' || appSecret.trim() === '', onClick: saveConfig }, configBusy ? t('保存中…') : t('保存')),
                h(Button, { onClick: () => setConfigOpen(false) }, t('取消')),
              ),
            )
            : h('div', { className: 'ws-row' },
              !hostStatus.externalCredentials ? h(Button, { variant: hostStatus.configured ? 'ghost' : 'primary', onClick: () => { setConfigOpen(true); setAccountName(''); setAppId(''); setAppSecret('') }, disabled: hostStatus.phase === 'error' }, hostStatus.configured ? t('新增账号') : t('填写密钥')) : null,
              hostStatus.configured ? h(Button, { onClick: () => probeWechatEgress(1), disabled: networkControlsBusy }, wechatBusy ? t('测试中…') : t('测试连接')) : null,
              hostStatus.configured && !hostStatus.externalCredentials ? h(Button, { onClick: clearConfig, disabled: networkControlsBusy, variant: 'ghost' }, t('清除全部')) : null,
            ),
        ),
        h('div', { className: 'ws-card' },
          h('div', { className: 'ws-card-head' },
            h(Icon, { name: 'send', size: 14 }),
            h('span', null, t('网络与出口')),
            h('span', { className: 'ws-badge ' + (networkState.mode === 'proxy' ? 'ok' : '') }, networkState.mode === 'proxy' ? t('固定代理') : t('跟随系统')),
          ),
          h('p', { className: 'ws-hint' }, t('经常换网时，请使用有固定公网 IP 的代理。在公众号白名单中添加代理的出口 IP。')),
          networkState.phase === 'error' ? h('p', { className: 'ws-hint danger' }, networkState.error) : null,
          h('div', { className: 'ws-egress-row' },
            h('span', { className: 'ws-egress-label' }, t('普通出口 IP')),
            h('strong', { className: 'ws-egress-ip' }, egress?.ip ?? t('未检测')),
            h(Button, { disabled: networkControlsBusy, onClick: probeNetworkEgress }, egress === null ? t('获取出口 IP') : t('重新检测')),
          ),
          h('div', { className: 'ws-row' },
            h(Button, { disabled: networkControlsBusy || !hostStatus.configured, onClick: () => probeWechatEgress() }, wechatBusy ? t('检测中…') : t('检测微信出口')),
            wechatProbe?.ips?.length > 0 ? h(Button, { onClick: copyWechatIp }, t('复制微信 IP')) : null,
          ),
          wechatProbe !== null && Array.isArray(wechatProbe.ips) && wechatProbe.ips.length > 0
            ? h('p', { className: 'ws-hint danger' }, t('微信拒绝了出口 {ips}。把固定出口 IP 加到公众号白名单后重试。', { ips: wechatProbe.ips.join(' / ') }))
            : null,
          wechatProbe !== null && wechatProbe.changing === true
            ? h('p', { className: 'ws-hint danger' }, t('多次请求的出口 IP 不同，请切换到固定出口代理。'))
            : null,
          wechatProbe?.samples?.length > 0 && !wechatProbe.whitelisted && wechatProbe.ips?.length === 0
            ? h('p', { className: 'ws-hint danger' }, wechatProbe.samples.find(sample => !sample.ok)?.message || t('检测微信出口失败'))
            : null,
          wechatProbe !== null && egress !== null && Array.isArray(wechatProbe.ips) && wechatProbe.ips.length > 0 && wechatProbe.ips[0] !== egress.ip
            ? h('p', { className: 'ws-hint danger' }, t('微信走的出口和普通流量不同：微信是 {wechat}，普通流量是 {general}。IP 白名单必须填微信那个。', { wechat: wechatProbe.ips[0], general: egress.ip }))
            : null,
          wechatProbe !== null && wechatProbe.whitelisted === true
            ? h('p', { className: 'ws-hint' }, t('微信接口已能正常调用，当前出口已在白名单。'))
            : null,
          hostStatus.externalCredentials
            ? h('p', { className: 'ws-hint' }, t('在 ZCode「插件市场 → 个人 → 公众号排版 → 配置」填写「微信固定出口代理」，再重新打开工作台。'))
            : h('button', {
              type: 'button',
              className: 'ws-link',
              'aria-expanded': networkAdvanced,
              onClick: () => setNetworkAdvanced(value => !value),
            }, networkAdvanced ? t('收起固定出口设置') : t('设置固定出口代理')),
          networkAdvanced
            ? h('div', { className: 'ws-advanced' },
              h('div', { className: 'ws-device-switch' },
                [['system', t('跟随系统')], ['proxy', t('固定代理')]].map(([value, label]) => h('button', {
                  key: value,
                  type: 'button',
                  className: 'ws-device-btn' + (networkMode === value ? ' on' : ''),
                  disabled: networkControlsBusy,
                  'aria-pressed': networkMode === value,
                  onClick: () => setNetworkMode(value),
                }, label)),
              ),
              networkMode === 'proxy'
                ? h('label', { className: 'ws-field' },
                  h('span', { className: 'ws-field-label' }, t('代理地址')),
                  h('input', {
                    className: 'ws-input',
                    type: 'password',
                    autoComplete: 'off',
                    value: networkProxy,
                    placeholder: networkState.proxyUrl || 'http://127.0.0.1:7890',
                    onChange: event => setNetworkProxy(event.target.value),
                    spellCheck: false,
                  }),
                )
                : null,
              h('div', { className: 'ws-row' },
                h(Button, { variant: 'primary', disabled: networkControlsBusy, onClick: saveNetworkSettings }, networkBusy ? t('保存中…') : t('保存代理设置')),
              ),
              networkState.mode === 'proxy' && networkState.proxyUrl !== ''
                ? h('p', { className: 'ws-hint' }, `${t('当前代理')}：${networkState.proxyUrl}`)
                : null,
              h('p', { className: 'ws-hint' }, t('代理只作用于微信接口请求，地址存在本机凭据库，密码不会回传页面。')),
            )
            : null,
        ),
      ),
    ),
    h('details', { className: 'ws-publish-settings' },
      h('summary', null, t('文章与发布设置')),
      h('div', { className: 'ws-sections' },
        h('div', { className: 'ws-group' },
          h('div', { className: 'ws-group-head' }, h('span', null, t('文章信息')), h('span', { className: 'ws-group-note' }, `标题 ${title.length}/64 · 摘要 ${digest.length}/120`)),
          h('label', { className: 'ws-field' }, h('span', { className: 'ws-field-label' }, t('标题')), h('input', { className: 'ws-input', value: doc.meta.title, placeholder: title || t('文章标题'), maxLength: 64, onChange: event => store.updateMeta({ title: event.target.value }) })),
          h('label', { className: 'ws-field' }, h('span', { className: 'ws-field-label' }, t('公众号名称')), h('input', { className: 'ws-input', value: doc.meta.brand ?? '', placeholder: t('预览顶栏显示；留空显示“公众号”'), maxLength: 30, onChange: event => store.updateMeta({ brand: event.target.value }) })),
          h('label', { className: 'ws-field' }, h('span', { className: 'ws-field-label' }, t('作者')), h('input', { className: 'ws-input', value: doc.meta.author, placeholder: t('留空则用公众号主体名'), maxLength: 8, onChange: event => store.updateMeta({ author: event.target.value }) })),
          h('label', { className: 'ws-field' }, h('span', { className: 'ws-field-label' }, t('摘要')), h('textarea', { className: 'ws-input ws-textarea', rows: 2, value: doc.meta.digest, placeholder: digest || t('留空自动取首段'), maxLength: 120, onChange: event => store.updateMeta({ digest: event.target.value }) })),
          h('label', { className: 'ws-field' }, h('span', { className: 'ws-field-label' }, t('原文链接')), h('input', { className: 'ws-input', value: doc.meta.sourceUrl, placeholder: t('可选，https://'), onChange: event => store.updateMeta({ sourceUrl: event.target.value }) })),
        ),
        h('div', { className: 'ws-group' },
          h('div', { className: 'ws-group-head' }, h('span', null, t('发布选项'))),
          h(Toggle, {
            label: t('允许读者评论'),
            checked: doc.meta.needOpenComment === true,
            onChange: value => store.updateMeta(value ? { needOpenComment: true } : { needOpenComment: false, onlyFansCanComment: false }),
          }),
          doc.meta.needOpenComment === true
            ? h(Toggle, {
              label: t('仅关注者可评论'),
              checked: doc.meta.onlyFansCanComment === true,
              onChange: value => store.updateMeta({ onlyFansCanComment: value }),
            })
            : null,
          h('p', { className: 'ws-hint' }, t('评论设置会写进草稿；公众号后台仍可再改。')),
        ),
        h('div', { className: 'ws-group' },
          h('div', { className: 'ws-group-head' },
            h('span', null, t('合集（可选）')),
            h('span', { className: 'ws-group-note' }, `${Math.min(8, bundleIds.length + 1)}/8 篇`),
          ),
          (() => {
            const candidates = store.docs.filter(entry => entry.id !== doc.id)
            if (candidates.length === 0) return h('p', { className: 'ws-hint' }, t('只有当前草稿。新建几篇本地草稿后，可以把它们一起保存成多图文草稿。'))
            return h(React.Fragment, null,
              h('p', { className: 'ws-hint' }, t('把其他本地草稿加入，一起保存成公众号多图文草稿（最多 8 篇，含当前这篇）。')),
              candidates.map((entry) => {
                const checked = bundleIds.includes(entry.id)
                const heading = (entry.text.match(/^#\s+(.+)$/m) ?? [])[1] ?? ''
                const label = entry.meta.title.trim() || heading || t('未命名草稿')
                return h('button', {
                  key: entry.id,
                  type: 'button',
                  className: 'ws-bundle-row' + (checked ? ' on' : ''),
                  onClick: () => setBundleIds(list => (list.includes(entry.id) ? list.filter(id => id !== entry.id) : (list.length >= 7 ? list : [...list, entry.id]))),
                }, h('span', { className: 'ws-bundle-check' }, checked ? '✓' : ''), h('span', { className: 'ws-bundle-title' }, label))
              }),
            )
          })(),
        ),
        h('div', { className: 'ws-group' },
          h('div', { className: 'ws-group-head' }, h('span', null, t('发布计划'))),
          h('div', { className: 'ws-field-row' },
            h('span', { className: 'ws-field-label' }, t('计划日期')),
            h('input', {
              className: 'ws-input',
              type: 'date',
              value: typeof doc.meta.plannedAt === 'string' ? doc.meta.plannedAt.slice(0, 10) : '',
              onChange: event => store.updateMeta({ plannedAt: event.target.value === '' ? '' : `${event.target.value}T09:00:00` }),
            }),
          ),
          store.docs.filter(entry => typeof entry.meta.plannedAt === 'string' && entry.meta.plannedAt !== '').slice(0, 6).map(entry => h('div', { key: entry.id, className: 'ws-plan-row' + (entry.id === doc.id ? ' on' : '') },
            h('span', { className: 'ws-plan-date' }, entry.meta.plannedAt.slice(0, 10)),
            h('span', { className: 'ws-plan-title' }, entry.meta.title.trim() || parseArticle(entry.text).title || t('未命名草稿')),
            entry.id === doc.id ? h('span', { className: 'ws-badge' }, t('当前')) : h('button', { type: 'button', className: 'ws-link', onClick: () => store.selectDoc(entry.id) }, t('打开')),
          )),
          h('p', { className: 'ws-hint' }, t('计划日期只是本地排期，不会自动发布；到时间在发布面板手动发送。')),
        ),
        h('div', { className: 'ws-group' },
          h('div', { className: 'ws-group-head' },
            h('span', null, t('发布复盘')),
            h('button', { type: 'button', className: 'ws-link', disabled: statsBusy || !hostStatus.accountScope || hostStatus.configured !== true, onClick: loadArticleStats }, statsBusy ? t('读取中…') : t('读取近 7 天')),
          ),
          stats.phase === 'error' ? h('p', { className: 'ws-hint ws-error-text' }, stats.error) : null,
          stats.phase === 'ready' && stats.items.length === 0 ? h('p', { className: 'ws-hint' }, t('近 {days} 天没有读到发布数据；公众号可能还没有数据统计权限。', { days: stats.days })) : null,
          stats.incomplete ? h('p', { className: 'ws-hint' }, t('部分数据延迟或读取失败，缺失值显示为横线。')) : null,
          stats.items.length ? h('div', { style: { maxHeight: '260px', overflow: 'auto' } },
            h('p', { className: 'ws-hint' }, t('北京时间截至昨日，按日显示人数，跨日未去重。')),
            stats.items.map(item => h('div', { key: item.ref_date + '/' + item.msgid, className: 'ws-stat-row' },
              h('span', { className: 'ws-stat-title', title: item.msgid }, item.ref_date + ' ' + (item.title || item.msgid)),
              h('span', { className: 'ws-stat-num' }, t('阅读') + ' ' + (item.read ?? '—')),
              h('span', { className: 'ws-stat-num' }, t('分享') + ' ' + (item.share ?? '—')),
            ))) : null,
          h('p', { className: 'ws-hint' }, t('需要公众号的数据统计权限；没有权限时只显示发布对账单。')),
        ),
        h('div', { className: 'ws-group' },
          h('div', { className: 'ws-group-head' },
            h('span', null, t('发布对账单')),
            h('span', { className: 'ws-group-note' }, ledger.length === 0 ? t('还没有发布记录') : t('最近 {count} 条', { count: ledger.length })),
          ),
          ledger.length === 0
            ? h('p', { className: 'ws-hint' }, t('保存草稿或发布后，这里会记录每一版与当前正文的差异。'))
            : (() => {
              const latest = ledger[0]
              const drift = latest.text === '' ? null : diffTextLines(doc.text, latest.text)
              const added = drift === null ? 0 : drift.filter(item => item.type === 'add').length
              const removed = drift === null ? 0 : drift.filter(item => item.type === 'remove').length
              const currentTheme = `${design.themeName} · ${design.variantName}`
              return h('div', { className: 'ws-ledger' },
                h('div', { className: 'ws-ledger-summary' },
                  h('strong', null, t('当前与「{type}」的差异', { type: ledgerLabel(latest.type) })),
                  h('span', null, t('新增 {added} 行 · 删除 {removed} 行', { added, removed })),
                  latest.theme !== '' && latest.theme !== currentTheme ? h('span', null, t('版式已从 {old} 改为 {now}', { old: localizeThemeLabel(latest.theme), now: localizeThemeLabel(currentTheme) })) : null,
                ),
                ledger.map(event => h(React.Fragment, { key: event.id },
                  h('div', { className: 'ws-ledger-row' },
                    h('span', { className: 'ws-ledger-time' }, new Date(event.at).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })),
                    h('span', { className: 'ws-ledger-type' }, ledgerLabel(event.type)),
                    h('span', { className: 'ws-ledger-media' }, event.mediaId === '' ? event.publishId.slice(-8) : event.mediaId.slice(-8)),
                    h('button', { type: 'button', className: 'ws-link', onClick: () => setCompareLedger(value => value?.id === event.id ? null : event) }, t('对比')),
                    h('button', { type: 'button', className: 'ws-link', onClick: () => restoreLedger(event) }, t('恢复')),
                  ),
                  compareLedger?.id === event.id
                    ? h('div', { className: 'ws-snapshot-diff' },
                      h(LayoutRegression, { event, article, parsed, design }),
                      h('div', { className: 'ws-diff-lines' },
                        diffTextLines(doc.text, event.text).filter(item => item.type !== 'same').slice(0, 24).map((item, index) => h('div', {
                          key: index,
                          className: 'ws-diff-line ' + item.type,
                        }, `${item.type === 'add' ? '+' : '-'} ${item.text.length > 90 ? `${item.text.slice(0, 90)}…` : item.text || ' '}`)),
                      ),
                    )
                    : null,
                )),
              )
            })(),
        ),
        h('div', { className: 'ws-group' },
          h('div', { className: 'ws-group-head' },
            h('span', null, t('历史版本')),
            h('button', { type: 'button', className: 'ws-link', disabled: snapshotBusy, onClick: saveManualSnapshot }, snapshotBusy ? t('保存中…') : t('保存快照')),
          ),
          snapshots.length === 0
            ? h('p', { className: 'ws-hint' }, t('暂无历史版本；AI 修改前和发布前会自动保存快照。'))
            : h('div', { className: 'ws-snapshot-list' },
              snapshots.map(snapshot => {
                const reason = snapshot.reason === 'before-ai' ? t('AI 修改前') : snapshot.reason === 'before-publish' ? t('发布前') : snapshot.reason === 'before-restore' ? t('恢复前') : t('手动')
                return h(React.Fragment, { key: snapshot.id },
                  h('div', { className: 'ws-snapshot-row' },
                    h('span', { className: 'ws-snapshot-time' }, new Date(snapshot.createdAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })),
                    h('span', { className: 'ws-snapshot-reason' }, reason),
                    h('span', { className: 'ws-snapshot-chars' }, `${snapshot.text.length} ${t('字')}`),
                    h('button', { type: 'button', className: 'ws-link', onClick: () => setCompareSnapshot(value => value?.id === snapshot.id ? null : snapshot) }, t('对比')),
                    h('button', { type: 'button', className: 'ws-link', onClick: () => restoreSnapshot(snapshot) }, t('恢复')),
                  ),
                  compareSnapshot?.id === snapshot.id
                    ? h('div', { className: 'ws-snapshot-diff' },
                      h('p', { className: 'ws-hint' }, t('当前正文 → 快照；绿色为快照新增，红色为当前有而快照没有。')),
                      h('div', { className: 'ws-diff-lines' },
                        diffTextLines(doc.text, snapshot.text).filter(item => item.type !== 'same').slice(0, 24).map((item, index) => h('div', {
                          key: index,
                          className: 'ws-diff-line ' + item.type,
                        }, `${item.type === 'add' ? '+' : '-'} ${item.text.length > 90 ? `${item.text.slice(0, 90)}…` : item.text || ' '}`)),
                      ),
                    )
                    : null,
                )
              }),
            ),
          h('p', { className: 'ws-hint' }, t('快照存在浏览器 IndexedDB，最多保留最近 20 个版本。')),
        ),
        h('div', { className: 'ws-card ws-qa' },
          h('div', { className: 'ws-card-head' },
            h('span', null, t('发布前质检')),
            h('span', { className: 'ws-badge ' + qa.status }, qa.status === 'blocked' ? t('先别发') : qa.status === 'review' ? t('建议改 {count} 处', { count: qa.issues }) : t('可以发')),
          ),
          h('div', { className: 'ws-qa-grid' },
            h('div', { className: 'ws-qa-item' },
              h('span', { className: 'ws-qa-label' }, t('AI 改写 / 锁定')),
              h('strong', null, `${qa.aiCount} / ${qa.lockedCount}`),
            ),
            h('div', { className: 'ws-qa-item' },
              h('span', { className: 'ws-qa-label' }, t('规范违规')),
              h('strong', null, houseStyle.violations),
            ),
            h('div', { className: 'ws-qa-item' },
              h('span', { className: 'ws-qa-label' }, t('分发提示')),
              h('strong', null, qa.distributionCount),
            ),
            h('div', { className: 'ws-qa-item' },
              h('span', { className: 'ws-qa-label' }, t('发布检查')),
              h('strong', null, `${qa.errors} ${t('错误')} · ${qa.warnings} ${t('提醒')}`),
            ),
          ),
          qa.issues > 0
            ? h('div', { className: 'ws-qa-issues' }, preflight.filter(item => item.level !== 'ok').slice(0, 4).map((item, index) => h('span', { key: index, className: 'ws-qa-issue ' + item.level }, item.label)))
            : h('p', { className: 'ws-hint' }, t('没有发现会阻断发布的问题。')),
          h('p', { className: 'ws-hint' }, t('质检汇总发布检查、AI 来源、段落锁与分发场景；下面的细节仍可逐条查看。')),
        ),
        h('div', { className: 'ws-card ws-preflight' },
          h('div', { className: 'ws-card-head' },
            h(Icon, { name: 'check', size: 14 }),
            h('span', null, t('发布检查')),
            h('span', { className: 'ws-badge ' + (preflight.some(item => item.level === 'error') ? 'danger' : preflight.some(item => item.level === 'warn') ? '' : 'ok') },
              preflight.some(item => item.level === 'error')
                ? t('{count} 个问题', { count: preflight.filter(item => item.level === 'error').length })
                : preflight.some(item => item.level === 'warn')
                  ? t('{count} 项提醒', { count: preflight.filter(item => item.level === 'warn').length })
                  : t('可以发布')),
          ),
          h('div', { className: 'ws-preflight-list' },
            preflight.map((item, index) => h('div', { key: `${item.label}-${index}`, className: 'ws-preflight-row ' + item.level },
              h('span', { className: 'ws-preflight-dot' }),
              h('span', { className: 'ws-preflight-label' }, item.label),
              item.detail !== '' ? h('span', { className: 'ws-preflight-detail' }, item.detail) : null,
            )),
          ),
        ),
        h('div', { className: 'ws-publish-actions' },
        confirmPublish === doc.id && !activePreview
          ? h('div', { className: 'ws-confirm' },
            h('span', null, t('直接发布会占用当天发布次数，确认？')),
            h(Button, { variant: 'danger', onClick: () => runPublish('publish'), disabled: saveDisabled }, t('确认发布')),
            h(Button, { variant: 'ghost', onClick: () => setConfirmPublish('') }, t('再想想')),
          )
          : h(Button, { icon: 'send', variant: 'solid', disabled: quickSaveDisabled, onClick: () => setConfirmPublish(doc.id) }, t('直接发布')),
        ),
      ),
    ),
    h('div', { className: 'ws-group' },
      h('div', { className: 'ws-group-head' },
        h('span', null, t('公众号草稿箱')),
        h('button', { type: 'button', className: 'ws-link', onClick: () => loadDrafts(draftBox.offset), disabled: draftBusy || hostStatus.configured !== true }, draftBusy ? t('读取中…') : t('刷新草稿箱')),
      ),
      h('input', {
        className: 'ws-input ws-draft-search',
        value: draftQuery,
        placeholder: t('在已加载的草稿里搜索标题'),
        onChange: event => setDraftQuery(event.target.value),
      }),
      draftBox.phase === 'error' ? h('p', { className: 'ws-hint ws-error-text' }, draftBox.error) : null,
      draftBox.phase === 'ready' && draftBox.items.length === 0 ? h('p', { className: 'ws-hint' }, t('草稿箱是空的。')) : null,
      draftBox.phase === 'ready' && draftBox.items.length > 0 && draftBox.items.filter(item => item.title.toLowerCase().includes(draftQuery.trim().toLowerCase())).length === 0
        ? h('p', { className: 'ws-hint' }, t('当前页没有匹配标题。'))
        : null,
      draftBox.items.filter(item => draftQuery.trim() === '' || item.title.toLowerCase().includes(draftQuery.trim().toLowerCase())).map(item => h('div', { key: item.mediaId, className: 'ws-draft-row' },
        h('div', { className: 'ws-draft-main' },
          h('span', { className: 'ws-draft-title' }, item.title === '' ? t('（无标题）') : item.title),
          h('span', { className: 'ws-draft-meta' }, item.updateTime > 0 ? new Date(item.updateTime * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : t('时间未知')),
        ),
        h('div', { className: 'ws-draft-actions' },
          h('button', { type: 'button', className: 'ws-link', disabled: importingDraft === item.mediaId, onClick: () => importDraft(item) }, importingDraft === item.mediaId ? t('导入中…') : t('导入')),
          h('button', { type: 'button', className: 'ws-link danger', onClick: () => removeDraft(item.mediaId) }, deleteArm === item.mediaId ? t('确认删除') : t('删除')),
        ),
      )),
      draftBox.phase === 'ready' && draftBox.total > 0
        ? h('div', { className: 'ws-draft-pager' },
          h('button', { type: 'button', className: 'ws-link', disabled: draftBusy || draftBox.offset <= 0, onClick: () => loadDrafts(Math.max(0, draftBox.offset - 10)) }, t('上一页')),
          h('span', { className: 'ws-hint' }, t('{from}–{to} / 共 {total} 篇', {
            from: draftBox.offset + 1,
            to: Math.min(draftBox.offset + 10, draftBox.total),
            total: draftBox.total,
          })),
          h('button', { type: 'button', className: 'ws-link', disabled: draftBusy || draftBox.offset + 10 >= draftBox.total, onClick: () => loadDrafts(draftBox.offset + 10) }, t('下一页')),
        )
        : null,
      h('p', { className: 'ws-hint' }, t('删除会直接移除公众号后台的草稿，不影响已发布的文章。')),
    ),
  )
}

function deriveDigest(blocks) {
  const first = blocks.find(block => block.type === 'paragraph')
  if (!first) return ''
  const plain = plainText(first.text).replace(/\s+/g, ' ').trim()
  return plain.length > 110 ? `${plain.slice(0, 110)}…` : plain
}

/* Cover generation ------------------------------------------------- */

function wrapCoverTitle(context, title, maxWidth) {
  const lines = []
  let line = ''
  for (const character of title) {
    const candidate = line + character
    if (context.measureText(candidate).width > maxWidth && line !== '') {
      lines.push(line)
      line = character
    } else {
      line = candidate
    }
    if (lines.length === 3) break
  }
  if (lines.length < 3 && line !== '') lines.push(line)
  if (lines.length === 3 && lines.join('').length < title.length) lines[2] = `${lines[2].slice(0, Math.max(1, lines[2].length - 1))}…`
  return lines
}

async function renderCover({ title, design, layout = 'left' }) {
  const canvas = document.createElement('canvas')
  canvas.width = 900
  canvas.height = 383
  const context = canvas.getContext('2d')
  if (context === null) throw new Error(t('当前环境无法生成封面'))
  const accent = design.colors.accent
  const ink = design.colors.accentInk
  const out = ['left', 'center', 'bottom', 'minimal'].includes(layout) ? layout : 'left'
  const artwork = design.blueprint?.cover?.enabled ? renderArtworkPng(design.blueprint.cover.artwork) : null
  if (artwork) {
    const picture = await loadImage(artwork.dataUrl)
    const central = out === 'center'
    const fieldWidth = central ? 900 : 464
    const fieldHeight = central ? 154 : 383
    const pictureArea = central ? [0, 0, 900, 383 - fieldHeight] : [fieldWidth, 0, 900 - fieldWidth, 383]
    const [, , width, height] = pictureArea
    const scale = Math.max(width / picture.width, height / picture.height)
    const sourceWidth = width / scale
    const sourceHeight = height / scale
    context.drawImage(picture, (picture.width - sourceWidth) / 2, (picture.height - sourceHeight) / 2, sourceWidth, sourceHeight, ...pictureArea)
    const background = out === 'minimal' ? design.colors.card : accent
    const foreground = ensureReadable(design.colors.text, background)
    const top = central ? 383 - fieldHeight : 0
    context.fillStyle = background
    context.fillRect(0, top, fieldWidth, fieldHeight)
    context.fillStyle = foreground
    context.fillRect(central ? 414 : 44, top + (central ? 20 : 39), 56, 3)
    const size = central ? 36 : title.length > 30 ? 36 : title.length > 18 ? 45 : 53
    const family = design.type.titleFont === 'serif' ? '"Songti SC", Georgia, serif' : '"PingFang SC", "Microsoft YaHei", sans-serif'
    context.font = `${design.type.titleWeight} ${size}px ${family}`
    context.textAlign = central ? 'center' : 'left'
    const lines = wrapCoverTitle(context, title || t('未命名文章'), fieldWidth - 84)
    const leading = Math.round(size * 1.16)
    const baseline = out === 'bottom' ? top + fieldHeight - 40 - (lines.length - 1) * leading
      : top + (fieldHeight - leading * lines.length) / 2 + size * 0.9 + (central ? 6 : 0)
    lines.forEach((line, index) => context.fillText(line, central ? 450 : 44, baseline + leading * index))
    return canvas.toDataURL('image/png')
  }
  if (out === 'minimal') {
    context.fillStyle = mixHex(accent, '#000000', 0.12)
    context.fillRect(0, 0, 900, 383)
  } else {
    const gradient = context.createLinearGradient(0, 0, 900, 383)
    gradient.addColorStop(0, mixHex(accent, '#000000', 0.05))
    gradient.addColorStop(0.55, accent)
    gradient.addColorStop(1, mixHex(accent, '#000000', 0.42))
    context.fillStyle = gradient
    context.fillRect(0, 0, 900, 383)
  }

  if (out !== 'minimal') {
    context.globalAlpha = 0.08
    context.fillStyle = ink
    context.beginPath()
    context.arc(760, 90, 150, 0, Math.PI * 2)
    context.fill()
    context.beginPath()
    context.arc(845, 330, 110, 0, Math.PI * 2)
    context.fill()
    context.globalAlpha = 1
  }

  const x = out === 'center' ? 450 : 64
  context.textAlign = out === 'center' ? 'center' : 'left'
  if (out !== 'minimal') {
    context.strokeStyle = ink
    context.globalAlpha = 0.35
    context.lineWidth = 2
    context.beginPath()
    context.moveTo(out === 'center' ? 428 : 64, 118)
    context.lineTo(out === 'center' ? 472 : 108, 118)
    context.stroke()
    context.globalAlpha = 1
    context.fillStyle = ink
    context.globalAlpha = 0.78
    context.font = '600 20px "PingFang SC", "Microsoft YaHei", sans-serif'
    context.fillText(t(design.decor.eyebrow || design.themeName), x, 100)
    context.globalAlpha = 1
  }

  const size = out === 'minimal' ? (title.length > 26 ? 50 : title.length > 16 ? 58 : 66) : title.length > 26 ? 44 : title.length > 16 ? 52 : 58
  context.font = `700 ${size}px "PingFang SC", "Microsoft YaHei", sans-serif`
  const maxWidth = out === 'minimal' ? 760 : 700
  const lines = wrapCoverTitle(context, title || t('未命名文章'), maxWidth)
  const lineHeight = Math.round(size * 1.32)
  const baseY = out === 'bottom' ? 238 : out === 'minimal' ? 220 : 118
  const startY = baseY + (3 - lines.length) * lineHeight * 0.5
  context.fillStyle = ink
  lines.forEach((line, index) => {
    context.fillText(line, x, startY + lineHeight * (index + 1))
  })

  if (out !== 'minimal') {
    context.globalAlpha = 0.7
    context.font = '400 18px "PingFang SC", "Microsoft YaHei", sans-serif'
    context.fillText(t(design.themeName) + ' · ' + t(design.variantName), x, 348)
    context.globalAlpha = 1
  }
  return canvas.toDataURL('image/png')
}

/** Crop into the 900x383 cover frame, taking the requested side of the source. */
function cropToCover(dataUrl, anchor) {
  return loadImage(dataUrl).then(image => {
    const canvas = document.createElement('canvas')
    canvas.width = 900
    canvas.height = 383
    const context = canvas.getContext('2d')
    if (context === null) throw new Error(t('当前环境无法处理封面'))
    const targetRatio = 900 / 383
    const sourceWidth = Math.min(image.width, image.height * targetRatio)
    const sourceHeight = Math.min(image.height, image.width / targetRatio)
    const excessX = image.width - sourceWidth
    const excessY = image.height - sourceHeight
    const sourceX = excessX * anchor
    const sourceY = excessY * anchor
    context.fillStyle = '#FFFFFF'
    context.fillRect(0, 0, 900, 383)
    context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, 900, 383)
    return { dataUrl: canvas.toDataURL('image/jpeg', 0.92), axis: excessX > 1 ? 'x' : excessY > 1 ? 'y' : null }
  })
}

/* ------------------------------------------------------------------ *
 * Primitives
 * ------------------------------------------------------------------ */

function Button({ children, icon, variant = 'default', ...rest }) {
  const className = `ws-btn ${variant}`
  return h('button', { type: 'button', className, ...rest },
    icon ? h(Icon, { name: icon, size: 14 }) : null,
    h('span', null, children),
  )
}

function IconButton({ icon, title, disabled, onClick }) {
  return h('button', { type: 'button', className: 'ws-icon-btn', title, disabled, onClick, 'aria-label': title },
    h(Icon, { name: icon, size: 15 }),
  )
}


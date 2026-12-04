/**
 * 对话式修改：把当前文章、排版和用户指令发给当前默认模型，收回结构化修改。
 *
 * 模型通过 `ctx.llm` 调用（不需要 Session），模型选择来自
 * `ctx.agentDefaultModel.currentSelection()`。输出要求是严格 JSON，
 * 解析失败时退化成一句可读的说明，不让前端白屏。
 */

/** 模型响应上限，留足整篇正文重写的空间。 */
const MIN_MAX_TOKENS = 4096
const MAX_MAX_TOKENS = 8192
/** 超过这个长度时只允许改版式，避免正文被截断。 */
const LONG_TEXT_DESIGN_ONLY = 7000

/** 单次对话的超时时间。 */
const TIMEOUT_MS = 120000

/** 主题目录。直接从浏览器端 themes.mjs 生成，保持单一数据源。 */
import { customDesignFromLegacy, defaultDesign, detectTopic, measure, normalizeCustomDesign, normalizeStyleGuide, normalizeStyleReference, parseArticle } from '../src/engine.mjs'
import { MAX_COMPONENTS, resolveComponents } from '../src/composition.mjs'
import { ARTICLE_ARTWORK_SLOTS, describesArtwork, designArtworkBrief, editorialArtwork, isLayoutInstruction, normalizeArtworkPlacement, openingCoverVisibility, requestsOpeningArtwork } from '../src/artwork.mjs'
import { referenceLayoutLabels } from '../src/reference-layout.mjs'
import { createVisualAuditRequest, runVisualReviewers } from '../src/visual-audit.mjs'
import { normalizeDesignIntent, parseInitialDesignBrief, prepareInitialDesignBrief } from '../src/initial-design.mjs'
import { maskAiSources } from '../src/ai-source.mjs'

/** 装饰选项。与浏览器端 render/decor 选项一致。 */
const DECOR_OPTIONS = {
  titleStyle: ['rule', 'kicker', 'ribbon', 'tag', 'boxed', 'vertical', 'underline', 'centered', 'eyebrow', 'poster', 'stacked'],
  sectionStyle: ['bar', 'rule', 'tag', 'numbered', 'line', 'dot', 'ghost', 'brush', 'band', 'folio'],
  quoteStyle: ['bar', 'pull', 'card', 'center', 'tint', 'stamp', 'poster', 'margin'],
  dividerStyle: ['dots', 'diamond', 'ornament', 'line', 'dash', 'none', 'star'],
  listStyle: ['dot', 'num', 'square', 'arrow', 'dash'],
  imageStyle: ['plain', 'rounded', 'shadow', 'frame', 'polaroid', 'full', 'plate'],
  imageAlign: ['left', 'center', 'right'],
}

const SYSTEM_PROMPT = `你是「公众号排版工作台」的编辑助手。用户会用自然语言要求修改文章或版式。

一、改文案。可以改写标题与小节标题、调整段落措辞、删减或合并段落、移动段落顺序、补一句过渡、改文末引导。硬规则：
- 不新增原文没有的事实、数字、人名、时间、引语；用户没要求扩写就不要扩写。
- 不改变原文的断言强度，「可能」不能改成「一定」，结论不能升级。
- 保留 Markdown 结构：# 标题、## 小节、### 小标题、> 引用、- 列表、1. 有序列表、![说明](url)、--- 分割线、**加粗**、==高亮==、行内代码。
- 中文句子自然平实，不用「赋能、闭环、底层逻辑、全方位、抓手」这类黑话，不加「让我们」式煽情排比。

二、改版式。你是独立美术指导。先依据题材、读者、内容层次和已有配图，决定读者在首屏和各节该先看到什么。不同小节可以采用不同的结构与配色。长段保持通栏，分栏适合图片、短说明和短对照。短文不必加目录。
- 原创优先。系统没有主题库供模型选择，请结合这篇文章直接设计。
- 只改版式时，逐字保留正文、图注和摘要，使用已有素材。圈出原文关键段落，避免自编摘要、数字、署名、引语、图注或图片网址。使用封面时，保留首图所在段落的语境，只有正文开头的图片适合作为封面首图。
- 开篇只突出一次主标题。小眉题、封面摘句和文末引导各有用途，章标题或导语已在紧邻正文出现时，省掉重复的装饰文字。相邻章节保留一致的标题左缘和层级，插图大小体现它在文章中的作用。
- design.custom 结构：
  * name / tagline：版式名与一句话气质，可省略。
  * palette：bg、card、text、secondary、accent、accentSoft、border，均为 #RRGGBB；accent 和 secondary 对 bg 至少 4.5:1。
  * type：titleFont/bodyFont 取 serif|sans|round；titleSize 20-40、titleWeight 400-800、titleTracking "-0.01em" 这类字符串、bodySize 15-18、lineHeight 1.7-2.05、letterSpacing "0.01em" 这类字符串、paraGap 18-30、paddingX 16-24。
  * surface：pattern 取 none|paper|grid|dots|lines|wash|watercolor|halftone；ornament 取 none|corner|column|seal|leaf|sprig|star。
  * titleStyle、sectionStyle、quoteStyle、dividerStyle、listStyle、imageStyle：取值见用户消息里的「可用装饰」。
  * options：dropCap/lead/showMeta/showFooter/showEyebrow 布尔；eyebrow/footerText/footerSign 文本；imageWidth 40-100；imageAlign 取 left|center|right。单独调整正文图注时，用 captionColor（#RRGGBB）和 captionAlign（left|center|right），不必改动图片的位置或全局配色。设为 null 可恢复跟随版式。用户希望把背景转成普通配图时设 artworkAsImages=true。
  * blueprint.cover 可选。{ enabled, style（magazine|poster|split|minimal）, masthead, issue, kicker, lines（最多 3 条原文短句）, image（first|none）, align（left|center）, artwork? }。blueprint.contents 为布尔，按小节生成目录。
  * blueprint.components 是局部编排数组。每项 { start, end, layout, columns?, split?, style? }，start/end 是下方正文索引，从 1 数起，不含主标题，含两端。单项最多 8 块，范围连续、互不重叠。正文顺序固定。若同时返回改写正文，则索引以返回的 Markdown 为准。
  * layout: stack（通栏卡片或摘句），columns（并排，每行 2 列；columns=3 可三列；split=34-66 可调双栏比例），feature（首图大图，其余图片并排），steps（按原文顺序作时间线）。可以在不同范围任意组合。
  * style 可选。background/ink/accent/border 为 #RRGGBB；fill 为 paper|card|soft|accent；padding 0-28、gap 0-30、radius 0-30、stroke 1-6、bodySize 13-22、imageWidth 40-100；edge 为 none|all|top|left|ends；line 为 solid|dashed|dotted；align 为 left|center|right；marker 为 none|rule|dots|diamond|arch；heading/quote/list/image 分别使用可用装饰的对应值。仅返回用到的字段。
  * 示例片段："components":[{"start":2,"end":2,"layout":"stack","style":{"background":"#F7EFE3","edge":"left","accent":"#84452D","padding":14}},{"start":5,"end":7,"layout":"feature","style":{"image":"plain","gap":10}}]。示例编号仅用于说明语法。
- 可根据用户描述原创纸纹、水彩、剪纸、线稿、几何装饰等。先选需要画的位置，再按同一视觉语言组织配色、字形和留白。只有文章确实需要时才加封面。所有正文保留为文字，插画只绘制图形。纪实、研究和科普的图示数据由作者提供。
  * blueprint.artwork 可含 page（整页背景）、title（标题区）、headings（每个章节标题）、divider（替换原有分隔线）、end（文末）。每项 { artwork, position?: "before"|"after"|"left"|"right"|"background", width?: 8–100, align?: "left"|"center"|"right", edge?: "top"|"center"|"bottom", strength?: 0.05–0.7, repeat?: true }。page 总是背景，repeat=true 仅用于可重复的整页纹理。左右并排适合短标题或短句。正文背后的图会按字色减淡。
  * 只装饰某一小节、段落、引文或图组时，在对应 component 添加 artwork 与 artworkPlacement，版位和可选参数 artworkWidth（百分比）、artworkAlign、artworkEdge、artworkStrength 取值同上。文章开头的封面则用 blueprint.cover.artwork。
  * artwork = { aspect: "strip"|"wide"|"landscape"|"square"|"portrait", background: "#RRGGBB"|"transparent", alt?: "实际画面描述", layers: [...] }。strip 是 6:1 横向细条，适合分隔线；小装饰可用透明底。layers 从底到顶最多 28 项，坐标以左上为 0,0，右下为 100,100。
  * 可加 gradient：{type:"linear",angle:90,stops:[{at:0,color:"#F5EAD8"},{at:100,color:"#D6CBB6"}]}。径向用 type:"radial" 与 x,y,radius。可加 texture：{kind:"paper"|"grain"|"fibers"|"halftone"|"wash",amount:0–1}。纯底纹或渐变可省略 layers，清爽线稿设 grain=false。
  * rect / ellipse: {type,color,x,y,w,h,angle?}，x,y 为中心。polygon: {type,color,points:[[x,y],...]}。line: 同 polygon，可加 weight。curve: {type,color,points:[[起点x,起点y],[控制点1x,控制点1y],[控制点2x,控制点2y],[终点x,终点y],...],weight?,closed?}，每增加一段补 3 个点，closed=true 闭合。图层可加 opacity（0–1）、stroke 和 strokeWidth，fill=false 可只描边。颜色为 #RRGGBB。不要返回 CSS、SVG 或自编图片地址。
- 微调时只写需要变动的 custom 字段，省略原有属性即可沿用；从 blueprint.artwork 移除某个版位时将该键设为 null。
- 只要用户要求改版式，就必须返回 design.custom；只回一句说明、不返回 custom，视为没有完成设计任务。
- 版式用 design = { "custom": { ... } }。全新设计时，把正文组件用于真正需要分栏、提炼、分步或配图的位置。组件内容由原稿提供。所有值等候渲染器校验。

只输出一个 JSON 对象，不要代码围栏、不要解释文字。字段：
- reply：一句话说明改了什么，直接说，不客套。
- text：修改后的完整 Markdown 全文（不是 diff）。没改正文就省略。
- design：{ "custom": { ... } }。没改版式就省略。
- meta：{ "title": "...", "digest": "..." }。没改就省略。

用户只要求改版式时，不要动 text；只要求改文案时，不要动 design。`

/** 对话式修改失败。 */
class AiError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'AiError'
    this.code = code
  }
}

/**
 * 读取当前默认模型；没有默认选择时退回第一个可用 provider 的第一个模型。
 * @param {object} ctx Cordis 上下文。
 * @returns {Promise<{ provider: string, model: string, reasoningEffort?: string }>}
 */
async function resolveModel(ctx, llm) {
  const owner = ctx.get('agentDefaultModel')
  if (owner !== undefined && owner !== null && typeof owner.currentSelection === 'function') {
    try {
      const selection = owner.currentSelection()
      if (selection && typeof selection.provider === 'string' && typeof selection.model === 'string') {
        return {
          provider: selection.provider,
          model: selection.model,
          reasoningEffort: typeof selection.reasoningEffort === 'string' ? selection.reasoningEffort : undefined,
        }
      }
    } catch {
      // Fall through to the provider catalog.
    }
  }
  const providers = await llm.listProviders()
  if (!Array.isArray(providers) || providers.length === 0) {
    throw new AiError('no-model', '当前没有可用的模型。到「设置 → 模型」里配置一个后，再回来对话。')
  }
  for (const provider of providers) {
    const models = await llm.listModels(provider.id)
    if (Array.isArray(models) && models.length > 0 && typeof models[0].id === 'string') {
      return { provider: provider.id, model: models[0].id }
    }
  }
  throw new AiError('no-model', '当前没有可用的模型。到「设置 → 模型」里配置一个后，再回来对话。')
}

/**
 * 找一个 live Session id。
 *
 * 已打开聊天时沿用宿主会话 id。工作台独立打开时由排版服务提供路由键。
 * @param {object} ctx Cordis 上下文。
 * @returns {string|undefined} 可用的 Session id。
 */
function pickSessionId(ctx) {
  const agents = ctx.get('agents')
  if (agents === undefined || agents === null || typeof agents.list !== 'function') return undefined
  try {
    const list = agents.list()
    if (!Array.isArray(list) || list.length === 0) return undefined
    const running = list.find(agent => agent?.status === 'running')
    const chosen = running ?? list[list.length - 1]
    const id = chosen?.id ?? chosen?.session?.id
    return typeof id === 'string' && id !== '' ? id : undefined
  } catch {
    return undefined
  }
}

/** 文章太长时保留头尾，避免把上下文塞爆。 */
function clipArticle(text, limit = 14000) {
  if (text.length <= limit) return { text, clipped: false }
  const head = text.slice(0, Math.round(limit * 0.7))
  const tail = text.slice(-Math.round(limit * 0.25))
  return { text: `${head}\n\n……（中间省略 ${text.length - head.length - tail.length} 字）……\n\n${tail}`, clipped: true }
}

/** 拼用户消息。 */
function buildUserPrompt(payload, sourceText, options) {
  const text = typeof payload?.text === 'string' ? payload.text : ''
  const instruction = typeof payload?.instruction === 'string' ? payload.instruction.trim() : ''
  const design = payload?.design && typeof payload.design === 'object' ? payload.design : {}
  const meta = payload?.meta && typeof payload.meta === 'object' ? payload.meta : {}
  const history = Array.isArray(payload?.history) ? payload.history.slice(-6) : []
  const article = clipArticle(text)
  const designOnly = payload.purpose === 'layout' || article.clipped || text.length > LONG_TEXT_DESIGN_ONLY
  const lines = []
  lines.push(`用户指令：${instruction}`)
  if (payload.purpose === 'layout') {
    const intent = normalizeDesignIntent(payload.designIntent)
    if (intent.direction) lines.push(`本稿已确认的设计方向：${intent.direction}`)
    if (intent.constraints) lines.push(`本稿必须保留：${intent.constraints}。只有用户本次明确要求变更时才调整。`)
  }
  lines.push('')
  const parsed = parseArticle(text)
  const sourceBlocks = parsed.blocks.filter(block => block.type !== 'title')
  const topic = detectTopic(text)
  const features = measure(parsed.blocks, text)
  const titleLength = (parsed.title ?? '').length
  lines.push('内容分析：')
  lines.push(`- 主题：${topic.label}（${topic.topic}）`)
  lines.push(`- 结构：${features.headings} 个小节 / ${features.paragraphs} 段 / ${features.quotes} 段引用 / ${features.listItems} 条列表 / ${features.images} 张图 / ${features.codeBlocks} 段代码`)
  lines.push(`- 篇幅：${features.chars} 字，约 ${features.readingMinutes} 分钟；平均段长 ${features.avgParagraph} 字；标题 ${titleLength} 字`)
  lines.push('')
  const title = meta.title ?? payload.title
  lines.push(`当前标题：${typeof title === 'string' && title.trim() !== '' ? title.trim() : '（正文第一行 # 标题）'}`)
  lines.push(`当前作者：${typeof meta.author === 'string' && meta.author.trim() !== '' ? meta.author.trim() : '（未填）'}`)
  const style = normalizeStyleGuide(payload?.styleGuide)
  const memory = Array.isArray(payload?.styleMemory) ? payload.styleMemory.filter(item => typeof item === 'string' && item.trim() !== '').slice(0, 3) : []
  const toneLabel = style.tone === 'spoken' ? '口语' : style.tone === 'professional' ? '专业' : style.tone === 'story' ? '故事' : '克制'
  const reference = payload.purpose === 'layout' ? normalizeStyleReference(payload.styleReference) : null
  if (reference) {
    lines.push(`用户给出的参考图配色：底色 ${reference.background}；强调色 ${reference.accent || '未指定'}；参考色 ${reference.palette.join('、') || reference.background}。结合正文选色，优先保证阅读对比度。`)
    if (reference.layoutEnabled) lines.push(`参考图识别出的版式结构：${referenceLayoutLabels(reference.layout).join('、')}。按这些线索重排原稿，把适用的结构写进 cover、type 和 components。分栏限短块和配图，长正文用单栏。遵守用户选定的范围，原稿文字和图片顺序照旧。`)
  }
  lines.push(`写作规范：语气 ${toneLabel}；段落不超过 ${style.maxParagraphChars} 字${style.requireCaptions ? '；正文图片必须带图注' : ''}`)
  if (style.bannedWords.length > 0) lines.push(`禁用词（不要出现）：${style.bannedWords.join('、')}`)
  if (style.preferredWords.length > 0) lines.push(`偏好词（优先使用）：${style.preferredWords.join('、')}`)
  if (memory.length > 0) lines.push(`最近采用的改法：${memory.join('；')}`)
  const mode = payload?.mode === 'fresh' ? 'fresh' : 'refine'
  if (mode === 'fresh') {
    lines.push('设计模式：全新设计。不要沿用当前版式、主题或旧配色；先为这篇文章重新定封面、字体、层级、留白和节奏，再给完整 custom 设计。')
  } else if (design.custom !== undefined && design.custom !== null && typeof design.custom === 'object') {
    const custom = normalizeCustomDesign(design.custom)
    const components = resolveComponents(parseArticle(sourceText).blocks.filter(block => block.type !== 'title'), custom?.blueprint?.components)
      .filter(({ indexes }) => !options.scope || indexes.every(index => index + 1 >= options.scope.start && index + 1 <= options.scope.end))
      .map(({ component, indexes }) => {
        const { targets, ...style } = component
        return { ...style, start: indexes[0] + 1, end: indexes.at(-1) + 1 }
      })
    const blueprint = options.scope ? { components } : { ...custom?.blueprint, components }
    const brief = designArtworkBrief({ custom: { ...custom, blueprint } }).custom
    lines.push(`当前是 AI 自定义版式，可在此基础上微调：${JSON.stringify(brief)}`)
  } else if (typeof design.themeId === 'string') {
    lines.push(`当前是旧版预设版式（${design.themeId}）；请把它转换成完整的 custom 设计，不要引用主题 id。`)
  } else {
    lines.push('当前没有自定义版式；请按内容原创一套 custom 设计。')
  }
  if (mode !== 'fresh') lines.push(`当前手动微调：${JSON.stringify(design.overrides ?? {})}`)
  if (Object.keys(options.uploadedArtwork).length > 0) lines.push(`已上传的本机装饰图片版位：${Object.keys(options.uploadedArtwork).join('、')}。沿用原图，可按要求调整其位置或浓淡。`)
  if (options.coverEnabled === false) lines.push('用户要求隐藏正文开篇封面。设 blueprint.cover.enabled=false，保留原文中的图片。')
  else if (options.coverEnabled === true) lines.push('用户要求显示正文开篇封面。设 blueprint.cover.enabled=true，沿用已上传的封面图。')
  else if (options.uploadedCover?.enabled) lines.push('开篇已有本机上传的封面图。沿用这张图，可以调整标题、构图和版式。')
  else if (options.uploadedCover) lines.push('本机上传的正文开篇封面已隐藏。用户要求显示时再启用，并沿用原图。')
  if (options.uploadedComponents.length > 0) {
    const originalBlocks = parseArticle(sourceText).blocks.filter(block => block.type !== 'title')
    const ranges = resolveComponents(originalBlocks, options.uploadedComponents).map(({ indexes }) => `${indexes[0] + 1}–${indexes.at(-1) + 1}`)
    if (ranges.length > 0) lines.push(`正文这些组件含本机插画：${ranges.join('、')}。使用相同的起止索引并保留原图。${options.adjustArtworkPlacement ? '可按评审意见调整图宽、对齐或图文先后。' : '保留插画摆放位置。'}`)
  }
  if (options.scope) lines.push(`这次只重排正文索引 ${options.scope.start}–${options.scope.end}（含两端）。返回范围内的 components，封面、其他章节和全局样式沿用原稿。`)
  if (options.locked.length > 0) lines.push(`已锁定正文索引 ${options.locked.join('、')}。新组件避开这些块，保留全局版式。`)
  if (options.poster) lines.push('视觉方向是带原创插画的海报。启用 blueprint.cover，优先 style=poster。用符合文章主题的图形构图写 blueprint.cover.artwork，并把高对比标题、主视觉与正文节奏协调起来。')
  else if (options.illustrated) lines.push('按指令设计明确的画面或纹理，并指定它放在哪一层。留出阅读空间。局部改动优先使用对应 component；无需新开海报封面。')
  if (options.openingArtwork) lines.push('用户明确要求开场插画。交付可直接绘制的图层，写入启用的 blueprint.cover.artwork 或 blueprint.artwork.title.artwork。回复前检查该字段确实存在。')
  if (payload.variation === true) lines.push('这是同一稿件的另一版方案。改变构图视线、主次关系和颜色组合，避免微调原方案。')
  lines.push(`可用装饰：${Object.entries(DECOR_OPTIONS).map(([key, values]) => `${key}=${values.join('/')}`).join('；')}`)
  if (payload.purpose !== 'copy' && sourceBlocks.length > 0) {
    lines.push('正文索引（组件引用此行开头的编号，IMAGE 表示可用配图）：')
    for (let index = 0; index < sourceBlocks.length; index += 1) {
      const block = sourceBlocks[index]
    if (index >= 320 && block.type !== 'heading' && block.type !== 'image') continue
    const excerpt = block.alt ?? block.text ?? block.paragraphs?.[0] ?? block.items?.[0] ?? block.header?.join(' / ') ?? ''
      const info = options.images.find(item => item.index === index + 1)
      const dimensions = info?.width ? ` [${info.width}×${info.height}，${info.width > info.height ? '横图' : info.width < info.height ? '竖图' : '方图'}]` : ''
      lines.push(`${index + 1} ${block.type.toUpperCase()} ${excerpt.replace(/\s+/g, ' ').slice(0, 54)}${dimensions}`)
    }
  }
  if (history.length > 0) {
    lines.push('')
    lines.push('最近对话：')
    for (const turn of history) {
      const role = turn?.role === 'assistant' ? '助手' : '用户'
      const content = typeof turn?.content === 'string' ? turn.content.slice(0, 300) : ''
      if (content !== '') lines.push(`${role}：${content}`)
    }
  }
  lines.push('')
  lines.push(`当前文章（Markdown${article.clipped ? '，已省略中间部分' : ''}）：`)
  lines.push('<<<ARTICLE')
  lines.push(article.text)
  lines.push('ARTICLE>>>')
  if (payload.purpose === 'layout') {
    lines.push('本次任务只更新版式。返回 reply 和 design.custom，省略 text 和 meta。')
  } else if (payload.purpose === 'copy') {
    lines.push('本次任务只改正文，省略 design 和 meta。')
  }
  if (article.clipped) {
    lines.push('')
    lines.push('注意：这篇文章过长，上面只是节选。本次只允许修改 design，不要返回 text，否则正文会丢失。')
  } else if (designOnly && payload.purpose !== 'layout') {
    lines.push('')
    lines.push('注意：这篇文章较长，本次只允许修改 design，不要返回 text，避免长文被截断。')
  }
  return { prompt: lines.join('\n'), clipped: article.clipped, designOnly }
}

function layoutOptions(payload, blocks) {
  const scope = payload.layoutScope
  const range = payload.purpose === 'layout' && Number.isInteger(scope?.start) && Number.isInteger(scope?.end)
    && scope.start >= 1 && scope.end >= scope.start && scope.end <= blocks.length ? { start: scope.start, end: scope.end } : null
  if (payload.purpose === 'layout' && scope !== undefined && scope !== null && range === null) throw new AiError('layout-scope', '排版范围无效，请重新选择正文。')
  const locked = payload.purpose === 'layout' && Array.isArray(payload.lockedBlocks)
    ? [...new Set(payload.lockedBlocks)].filter(index => Number.isInteger(index) && index >= 1 && index <= blocks.length) : []
  const images = []
  let thumbnails = 0
  for (const entry of Array.isArray(payload.imageHints) ? payload.imageHints.slice(0, 24) : []) {
    if (!Number.isInteger(entry?.index) || blocks[entry.index - 1]?.type !== 'image') continue
    if (images.some(item => item.index === entry.index)) continue
    const hint = { index: entry.index }
    if ([entry.width, entry.height].every(value => Number.isInteger(value) && value > 0 && value <= 24000)) {
      hint.width = entry.width
      hint.height = entry.height
    }
    if (thumbnails < 3 && typeof entry.thumbnail === 'string' && entry.thumbnail.length <= 100000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(entry.thumbnail)) {
      hint.data = entry.thumbnail.slice('data:image/jpeg;base64,'.length)
      thumbnails += 1
    }
    images.push(hint)
  }
  const wholeArticle = payload.purpose === 'layout' && range === null && locked.length === 0
  const coverEnabled = wholeArticle ? openingCoverVisibility(payload.instruction) : null
  return {
    scope: range, locked, images,
    coverEnabled,
    poster: wholeArticle && coverEnabled !== false && payload.visual === 'poster',
    illustrated: payload.purpose === 'layout' && (payload.visual === 'illustration' || describesArtwork(payload.instruction ?? '')),
    openingArtwork: wholeArticle && coverEnabled !== false && requestsOpeningArtwork(payload.instruction),
  }
}

/** Shared request and response contract for DSH streaming and ZCode sampling. */
export function prepareAiEdit(payload) {
  const instruction = typeof payload?.instruction === 'string' ? payload.instruction.trim() : ''
  if (instruction === '') throw new AiError('instruction-required', '先说一句想怎么改，例如「标题更有冲击力」「这段压缩到两行」。')
  if (instruction.length > 2000) throw new AiError('instruction-too-long', '指令太长，压缩到 2000 字以内再发。')
  if (payload.purpose === undefined && isLayoutInstruction(instruction)) payload = { ...payload, purpose: 'layout' }
  const sourceText = typeof payload?.text === 'string' ? payload.text : ''
  if (sourceText.trim() === '') throw new AiError('text-required', '编辑区还是空的，先写点内容再让模型改。')
  const { text, mask, restore } = maskAiSources(sourceText)
  if (text.length > 120000) throw new AiError('text-too-long', '正文字数超出上限，先拆分文章再对话修改。')
  const parsed = parseArticle(sourceText)
  const options = layoutOptions(payload, parsed.blocks.filter(block => block.type !== 'title'))
  const storedCustom = normalizeCustomDesign(payload.design?.custom)
  options.uploadedArtwork = Object.fromEntries(Object.entries(storedCustom?.blueprint.artwork ?? {}).filter(([, placement]) => placement.artwork?.raster))
  const cover = storedCustom?.blueprint.cover
  options.uploadedCover = cover?.artwork?.raster ? cover : null
  options.uploadedComponents = (storedCustom?.blueprint.components ?? []).filter(component => component.artwork?.raster)
  options.adjustArtworkPlacement = payload.purpose === 'layout' && payload.adjustArtworkPlacement === true
  const partial = options.scope !== null || options.locked.length > 0
  const mode = partial ? 'refine' : payload.mode
  const priorCustom = mode === 'fresh' ? null : storedCustom
  const { prompt, designOnly } = buildUserPrompt({ ...payload, text, mode }, sourceText, options)
  const creativeBrief = payload.purpose === 'layout' || /设计|版式|排版|风格|海报|画册|杂志|创意|审美|模板|好看|丑/.test(instruction)
  const draftTokens = Math.min(MAX_MAX_TOKENS, Math.max(MIN_MAX_TOKENS, Math.ceil(text.length * 1.8) + 600))
  return {
    system: SYSTEM_PROMPT, prompt: `${mask(prompt)}\n若正文含链接或图片地址占位符，请照原样保留。`, sourceText, restore, designOnly,
    layoutOnly: payload.purpose === 'layout', copyOnly: payload.purpose === 'copy',
    ...options, priorCustom, priorOverrides: mode === 'fresh' ? {} : asAiRecord(payload.design?.overrides),
    originalDesign: partial ? {
      ...(payload.design?.overrides ? { overrides: payload.design.overrides } : {}),
      custom: priorCustom ?? (payload.design?.themeId ? customDesignFromLegacy(payload.design) : defaultDesign(parsed.blocks, sourceText).custom),
    } : null,
    maxTokens: options.poster ? 6144 : options.illustrated ? MAX_MAX_TOKENS
      : !designOnly || payload.purpose === 'layout' ? draftTokens : 2048,
    temperature: creativeBrief ? 0.5 : 0.3,
  }
}

export function readAiEditResult(output, request, model) {
  if (output.trim() === '') throw new AiError('empty-response', '模型没有返回内容，换一句指令再试。')
  const parsed = parseModelJson(output)
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { reply: output.trim().slice(0, 500), model, parseError: true }

  const result = { reply: typeof parsed.reply === 'string' && parsed.reply.trim() !== '' ? parsed.reply.trim().slice(0, 500) : '已按你的要求修改。', model }
  if (!request.designOnly && typeof parsed.text === 'string' && parsed.text.trim() !== '') {
    const text = request.restore(parsed.text)
    if (text !== request.sourceText) result.text = text
  }
  if (!request.copyOnly) {
    const design = asAiRecord(parsed.design)
    const unwrapped = request.layoutOnly && design.custom === undefined && design.themeId === undefined
    readAiDesign(unwrapped ? { custom: parsed.custom ?? design } : design, request, result)
  }
  if (!request.designOnly && !request.copyOnly && parsed.meta && typeof parsed.meta === 'object' && !Array.isArray(parsed.meta)) {
    const meta = {}
    if (typeof parsed.meta.title === 'string' && parsed.meta.title.length <= 120) meta.title = parsed.meta.title
    if (typeof parsed.meta.digest === 'string' && parsed.meta.digest.length <= 200) meta.digest = parsed.meta.digest
    if (Object.keys(meta).length > 0) result.meta = meta
  }
  if (!request.layoutOnly && request.designOnly && typeof parsed.text === 'string' && parsed.text.trim() !== '' && parsed.text !== request.sourceText) {
    result.reply = `${result.reply}（文章较长，这次只应用了版式修改，正文没有替换）`
  }
  if (result.text === undefined && result.design === undefined && result.meta === undefined) result.reply = `${result.reply}（这次没有产生实际修改）`
  return result
}

export async function requestAiEdit(request, generate) {
  const read = async attempt => {
    const { output, model } = await generate(attempt)
    return readAiEditResult(output, request, model)
  }
  try {
    const result = await read(request)
    if (!request.layoutOnly || result.design !== undefined) return result
  } catch (error) {
    if (!request.layoutOnly || !['response-truncated', 'empty-response'].includes(error.code)) throw error
  }
  const retry = await read({ ...request, temperature: 0.3,
    prompt: `${request.prompt}\n上次返回的版式无效。请重新输出完整的 JSON。只写需要改动的字段，原有字段会沿用。\n格式示例（内容按本次要求填写）：{"reply":"调浅纸色","design":{"custom":{"palette":{"bg":"#F5F4EF"}}}}` })
  if (retry.design === undefined) throw new AiError('invalid-layout-response', '模型重试后仍未返回可用版式。请缩小改动范围后重试。')
  return retry
}

const asAiRecord = value => value && typeof value === 'object' && !Array.isArray(value) ? value : {}

function mergeAiDesign(prior, update) {
  const next = { ...prior, ...update }
  for (const field of ['palette', 'type', 'surface', 'options']) {
    if (update[field] !== undefined) next[field] = { ...prior[field], ...asAiRecord(update[field]) }
  }
  const changed = asAiRecord(update.blueprint)
  const old = prior.blueprint
  const blueprint = { ...old, ...changed }
  if (changed.cover && typeof changed.cover === 'object') blueprint.cover = { ...old.cover, ...asAiRecord(changed.cover) }
  if (changed.artwork && typeof changed.artwork === 'object') {
    blueprint.artwork = { ...old.artwork }
    for (const key of ARTICLE_ARTWORK_SLOTS) {
      if (Object.hasOwn(changed.artwork, key)) {
        const slot = changed.artwork[key]
        blueprint.artwork[key] = slot === null ? null : { ...old.artwork?.[key], ...asAiRecord(slot) }
      }
    }
  }
  return { ...next, blueprint }
}

function refineAiComponents(requested, previous, adjustArtworkPlacement) {
  const illustrated = previous.filter(entry => entry.component.artwork?.raster)
  return requested.slice(0, MAX_COMPONENTS).map(entry => {
    const { targets: _targets, ...proposal } = asAiRecord(entry)
    const same = previous.find(({ indexes }) => proposal.start === indexes[0] + 1
      && (proposal.end === undefined || proposal.end === indexes.at(-1) + 1))
    if (!same) {
      const end = proposal.end ?? proposal.start
      const overlaps = illustrated.some(({ indexes }) => proposal.start <= indexes.at(-1) + 1 && end >= indexes[0] + 1)
      return overlaps ? null : proposal
    }
    const { targets, ...component } = same.component
    const merged = { ...component, end: same.indexes.at(-1) + 1, ...proposal,
      style: { ...component.style, ...asAiRecord(proposal.style) } }
    if (component.artwork?.raster) {
      merged.artwork = component.artwork
      if (!adjustArtworkPlacement) {
        for (const key of ['artworkPlacement', 'artworkAlign', 'artworkWidth', 'artworkStrength', 'artworkEdge']) merged[key] = component[key]
      }
    }
    return merged
  }).filter(Boolean)
}

function readAiDesign(design, request, result) {
  let custom = normalizeCustomDesign(design.custom)
  if (custom !== null && request.priorCustom !== null) {
    custom = normalizeCustomDesign(mergeAiDesign(request.priorCustom, design.custom))
  }
  if (custom === null && typeof design.themeId === 'string') custom = customDesignFromLegacy(design)
  if (custom === null) return
  const raw = design.custom?.blueprint
  const previous = request.priorCustom?.blueprint
  const requested = Array.isArray(raw?.components) ? raw.components : null
  const blocks = parseArticle(result.text ?? request.sourceText).blocks.filter(block => block.type !== 'title')
  const options = request.originalDesign
  const allowed = index => (request.scope === null || (index + 1 >= request.scope.start && index + 1 <= request.scope.end))
    && !request.locked.includes(index + 1)
  const existing = resolveComponents(blocks, options?.custom.blueprint?.components ?? previous?.components ?? request.uploadedComponents)
  if (options !== null && requested === null) return
  let placements = existing
  if (requested !== null) {
    const protectedPlaces = existing.filter(entry => !entry.indexes.every(allowed))
    const reserved = new Set(protectedPlaces.flatMap(entry => entry.indexes))
    const unoccupied = resolveComponents(blocks, refineAiComponents(requested, existing, request.adjustArtworkPlacement), index => allowed(index) && !reserved.has(index))
    const fixed = existing.filter(entry => !entry.indexes.every(allowed) || entry.component.artwork?.raster)
    const fixedStarts = new Set(fixed.map(entry => entry.indexes[0]))
    let available = MAX_COMPONENTS - fixed.length
    const accepted = unoccupied.filter(entry => {
      if (fixedStarts.has(entry.indexes[0])) return true
      if (available === 0) return false
      available--
      return true
    })
    if (requested.length > accepted.length) result.skippedComponents = requested.length - accepted.length
    if (options !== null && requested.length > 0 && accepted.length === 0) return
    const occupied = new Set(accepted.flatMap(entry => entry.indexes))
    const preserved = fixed.filter(entry => !occupied.has(entry.indexes[0]))
    const untouched = requested.length === 0 ? [] : existing.filter(entry => !fixed.includes(entry) && entry.indexes.every(index => !occupied.has(index)))
    placements = [...preserved, ...accepted, ...untouched].slice(0, MAX_COMPONENTS).sort((a, b) => a.indexes[0] - b.indexes[0])
  }
  if (options !== null) {
    result.design = { ...options, custom: { ...options.custom, blueprint: {
      ...options.custom.blueprint, components: placements.map(entry => entry.component),
    } } }
    return
  }
  const blueprint = {
    ...custom.blueprint,
    components: placements.map(entry => entry.component),
  }
  for (const [key, placement] of Object.entries(request.uploadedArtwork ?? {})) {
    blueprint.artwork ??= {}
    blueprint.artwork[key] = normalizeArtworkPlacement({ ...placement, ...asAiRecord(raw?.artwork?.[key]), artwork: placement.artwork }, key === 'page')
  }
  if (request.uploadedCover) {
    const cover = raw?.cover
    blueprint.cover = { ...request.uploadedCover, ...(cover && typeof cover === 'object' ? blueprint.cover : {}),
      enabled: request.uploadedCover.enabled || (request.openingArtwork && cover?.enabled === true),
      image: 'none', artwork: request.uploadedCover.artwork }
  }
  if (request.poster) {
    blueprint.cover ??= normalizeCustomDesign({ blueprint: {} }).blueprint.cover
    const artwork = blueprint.cover.artwork ?? editorialArtwork(detectTopic(request.sourceText).topic, custom.palette)
    result.localArtwork = blueprint.cover.artwork === undefined
    const style = ['poster', 'magazine', 'split', 'minimal'].includes(raw?.cover?.style) ? raw.cover.style : 'poster'
    blueprint.cover = { ...blueprint.cover, enabled: true, style, image: 'none', artwork }
  }
  if (typeof request.coverEnabled === 'boolean') blueprint.cover = { ...blueprint.cover, enabled: request.coverEnabled }
  if (blueprint.components.length === 0) delete blueprint.components
  const update = asAiRecord(design.custom)
  const directStyles = ['titleStyle', 'sectionStyle', 'dividerStyle', 'quoteStyle', 'listStyle', 'imageStyle'].filter(key => Object.hasOwn(update, key))
  const changed = new Set([...directStyles, ...Object.keys(asAiRecord(update.palette)), ...Object.keys(asAiRecord(update.type)),
    ...Object.keys(asAiRecord(update.options)), ...(update.surface?.pattern !== undefined ? ['bgStyle'] : []),
    ...(update.surface?.ornament !== undefined ? ['ornament'] : [])])
  const overrides = Object.fromEntries(Object.entries(request.priorOverrides).filter(([key]) => !changed.has(key)))
  result.design = { custom: { ...custom, source: 'ai', blueprint }, ...(Object.keys(overrides).length ? { overrides } : {}) }
  if (request.openingArtwork) result.openingArtwork = true
}

async function modelImageContent(ctx, llm, model, images) {
  const thumbnails = images.filter(item => item.data)
  if (thumbnails.length === 0 || typeof llm.listModels !== 'function') return []
  const attachments = ctx.get('attachments')
  if (typeof attachments?.saveImages !== 'function') return []
  try {
    const catalog = await llm.listModels(model.provider)
    const supportsImages = catalog?.some(entry => entry.id === model.model && entry.inputModalities?.includes('image'))
    if (!supportsImages) return []
    const refs = await attachments.saveImages(thumbnails.map(entry => ({ data: Buffer.from(entry.data, 'base64'), mediaType: 'image/jpeg' })))
    return refs.flatMap((ref, index) => [
      { type: 'text', text: `正文第 ${thumbnails[index].index} 块的缩略图` }, { type: 'image', attachment: ref },
    ])
  } catch {
    // Dimensions remain available when this host cannot attach images.
    return []
  }
}

/** 从模型输出里取出 JSON；容忍代码围栏和前后说明文字。 */
function parseModelJson(raw) {
  const trimmed = raw.trim()
  const candidates = [trimmed, ...Array.from(trimmed.matchAll(/(?:^|\n)```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```(?=[ \t]*(?:\r?\n|$))/gi), match => match[1])]
  for (const candidate of candidates) {
    const first = candidate.indexOf('{')
    const last = candidate.lastIndexOf('}')
    if (first === -1 || last <= first) continue
    try {
      return JSON.parse(candidate.slice(first, last + 1))
    } catch { /* Try the next complete candidate. */ }
  }
  return null
}

function didModelTimeOut(failure) {
  return failure?.code === 'TIMEOUT' || /\b(?:timed?\s+out|timeout)\b/i.test(failure?.message ?? '')
}

/**
 * 创建对话式修改器。每次调用重新读模型选择，切换模型后不用重启。
 * @param {{ ctx: object }} options
 * @returns {{ edit: (payload: object) => Promise<object> }}
 */
export function createAiEditor({ ctx }) {
  const studioSessionId = `wechat-studio-${globalThis.crypto.randomUUID()}`
  const isolatedText = async (llm, model, request, hooks, content) => {
    let output = ''
    const timeout = AbortSignal.timeout(TIMEOUT_MS)
    const signal = hooks.signal ? AbortSignal.any([timeout, hooks.signal]) : timeout
    for await (const chunk of llm.stream({
      provider: model.provider, model: model.model, system: request.system, signal, maxTokens: 3000,
      ...(model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }),
      sessionId: `${studioSessionId}-request-${globalThis.crypto.randomUUID()}`,
      messages: [{ role: 'user', content: [{ type: 'text', text: request.prompt }, ...content] }],
    })) {
      if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') output += chunk.text
      else if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') {
        const failure = chunk.reason.failure
        if (didModelTimeOut(failure)) throw new AiError('ai-timeout', '模型响应超时，请重试。')
        throw new AiError('model-failed', '模型调用失败，请重试。')
      }
    }
    return { output, model: model.model }
  }
  return {
    async initialBrief(payload, hooks = {}) {
      const llm = ctx.get('llm')
      if (typeof llm?.stream !== 'function') throw new AiError('no-llm', '当前运行环境没有可用的模型服务。')
      const request = prepareInitialDesignBrief(payload)
      const model = await resolveModel(ctx, llm)
      const { output } = await isolatedText(llm, model, request, hooks, [])
      const brief = parseInitialDesignBrief(output)
      if (!brief) throw new AiError('invalid-design-brief', '模型没有返回完整提案，请重新拟方案。')
      return brief
    },
    async audit(payload, hooks = {}) {
      const llm = ctx.get('llm')
      const attachments = ctx.get('attachments')
      if (typeof llm?.stream !== 'function' || typeof attachments?.saveImages !== 'function') {
        throw new AiError('visual-audit-unavailable', '当前宿主无法把预览图发送给评审模型。')
      }
      const { image, code, reviewerIds } = createVisualAuditRequest(payload)
      const selected = await resolveModel(ctx, llm)
      const catalog = typeof llm.listModels === 'function' ? await llm.listModels(selected.provider) : []
      const selectedModel = catalog?.find(entry => entry.id === selected.model)
      const canSee = entry => entry?.inputModalities?.includes('image')
      const visual = canSee(selectedModel) ? selectedModel : catalog?.find(canSee)
      if (!visual && Array.isArray(selectedModel?.inputModalities)) {
        throw new AiError('visual-audit-model', '当前模型提供方没有可用的图片输入模型。请选择支持图片输入的模型后重试。')
      }
      const model = visual && visual.id !== selected.model ? { provider: selected.provider, model: visual.id } : selected
      const [attachment] = await attachments.saveImages([{ data: Buffer.from(image, 'base64'), mediaType: 'image/jpeg' }])
      if (!attachment) throw new AiError('visual-audit-unavailable', '预览图未能加载到评审模型。')
      return runVisualReviewers(request => isolatedText(llm, model, request, hooks, [{ type: 'image', attachment }]), code, { reviewerIds, signal: hooks.signal })
    },
    /**
     * 执行一次对话修改。
     * @param {{ instruction: string, text: string, design?: object, meta?: object, history?: object[] }} payload
     * @returns {Promise<{ reply: string, text?: string, design?: object, meta?: object, model: object, parseError?: true }>}
     */
    async edit(payload, hooks = {}) {
      const llm = ctx.get('llm')
      if (llm === undefined || llm === null || typeof llm.stream !== 'function') {
        throw new AiError('no-llm', '当前运行环境没有可用的模型服务，没法进行对话修改。')
      }
      const request = prepareAiEdit(payload)
      const model = await resolveModel(ctx, llm)
      const imageContent = await modelImageContent(ctx, llm, model, request.images)
      const liveSession = pickSessionId(ctx)
      const draftId = typeof payload.draftId === 'string' && /^[a-z0-9_-]{1,80}$/i.test(payload.draftId)
        ? payload.draftId : ''
      const sessionId = liveSession ?? (model.provider === 'opencode-go'
        ? (draftId === '' ? studioSessionId : `${studioSessionId}-${draftId}`) : undefined)
      const timeout = AbortSignal.timeout(TIMEOUT_MS)
      const timeoutError = () => new AiError('ai-timeout', model.provider === 'opencode-go'
        ? 'OpenCode Go 模型响应超时。可以降低推理等级或稍后重试。'
        : '模型响应超时。可以再试一次，或把文章拆短一点。')
      const signal = hooks.signal ? AbortSignal.any([timeout, hooks.signal]) : timeout
      const result = await requestAiEdit(request, async attempt => {
        let output = ''
        let truncated = false
        if (attempt !== request) hooks.onDelta?.(0)
        try {
          signal.throwIfAborted()
          for await (const chunk of llm.stream({
            provider: model.provider,
            model: model.model,
            ...(model.reasoningEffort === undefined ? {} : { reasoningEffort: model.reasoningEffort }),
            ...(sessionId === undefined ? {} : { sessionId }),
            system: attempt.system,
            messages: [{ role: 'user', content: [{ type: 'text', text: attempt.prompt }, ...imageContent] }],
            temperature: attempt.temperature,
            maxTokens: attempt.maxTokens,
            signal,
          })) {
            if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
              output += chunk.text
              hooks.onDelta?.(output.length)
            } else if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') {
              const failure = chunk.reason.failure
              if (didModelTimeOut(failure)) throw timeoutError()
              throw new AiError('model-failed', '模型调用失败，请检查提供方配置或稍后重试。')
            } else if (chunk?.type === 'finish' && chunk.reason?.kind === 'aborted') {
              if (timeout.aborted && !hooks.signal?.aborted) throw timeoutError()
              throw new AiError('ai-aborted', '这次修改被中止了，重新发一次即可。')
            } else if (chunk?.type === 'finish' && ['max-tokens', 'length', 'max_tokens'].includes(chunk.reason?.kind)) {
              truncated = true
            }
          }
        } catch (error) {
          if (error instanceof AiError) throw error
          if (hooks.signal?.aborted) throw new AiError('ai-aborted', '这次修改已取消。')
          if (timeout.aborted || didModelTimeOut(error)) throw timeoutError()
          throw new AiError('model-failed', '模型调用失败，请检查提供方配置或稍后重试。')
        }
        if (truncated) throw new AiError('response-truncated', '模型输出被截断。可以缩小排版范围，或把文章拆成两段再试。')
        return { output, model }
      })
      return { ...result, ...(request.images.some(item => item.data) ? { usedThumbnails: imageContent.length > 0 } : {}) }
    },
  }
}

export { AiError }

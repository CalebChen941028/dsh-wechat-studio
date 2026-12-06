import test from 'node:test'
import assert from 'node:assert/strict'

import { createAiEditor, prepareAiEdit, readAiEditResult, requestAiEdit } from '../host/ai.js'
import { createStudioService } from '../host/service.js'
import { encodeArtworkImage } from '../src/artwork.mjs'
import { composeDesign, defaultDesign, parseArticle } from '../src/engine.mjs'
import { buildArticle, serializeNodes } from '../src/render.mjs'

/** Build a fake Cordis context with just the services the AI editor reads. */
function fakeContext({ selection = { provider: 'deepseek-official', model: 'deepseek-v4-flash' }, exactModel, chunks = [], failAt = -1 } = {}) {
  const calls = []
  const llm = {
    async listProviders() {
      return [{ id: 'deepseek-official', name: 'DeepSeek' }]
    },
    async listModels() {
      return [{ id: 'deepseek-v4-flash', name: 'Flash' }]
    },
    async *stream(options) {
      calls.push(options)
      const response = typeof chunks === 'function' ? chunks(calls.length) : chunks
      for (let index = 0; index < response.length; index += 1) {
        if (index === failAt) throw new Error('socket hang up')
        yield response[index]
      }
    },
  }
  if (exactModel) llm.resolveModelInfo = async () => exactModel
  const ctx = {
    get(name) {
      if (name === 'llm') return llm
      if (name === 'agentDefaultModel') {
        return { currentSelection: () => (selection === null ? undefined : selection) }
      }
      if (name === 'agents') {
        return {
          list: () => [
            { id: 'session-idle', status: 'idle' },
            { id: 'session-running', status: 'running' },
          ],
        }
      }
      return undefined
    },
  }
  return { ctx, calls }
}

const ARTICLE = '# 旧标题\n\n第一段内容。\n\n## 小节\n\n正文。'

test('新 AI 版式用干净首屏并让晚出现的图片留在正文', () => {
  const text = '# 插画笔记\n\n昨晚试了一次套色。\n\n## 上墨\n\n![滚筒](https://example.org/roller.png)\n\n收笔时留一片暖灰。'
  const { blocks } = parseArticle(text)
  const reply = JSON.stringify({ design: { custom: { options: { eyebrow: '插画笔记', showEyebrow: true }, blueprint: { cover: { enabled: true, masthead: '插画笔记', image: 'first',
    lines: ['昨晚试了一次套色。', '收笔时留一片暖灰。', '虚构的引语'] } } } } })
  const result = readAiEditResult(reply, prepareAiEdit({ purpose: 'layout', instruction: '按手记的方式印排', text, design: defaultDesign(blocks, text) }), null)
  const { cover } = result.design.custom.blueprint
  assert.equal(cover.image, 'none')
  assert.equal(cover.masthead, '')
  assert.deepEqual(cover.lines, ['收笔时留一片暖灰。'])
  assert.equal(result.design.custom.options.showFooter, false)
  assert.equal(result.design.custom.options.showEyebrow, false)
  assert.equal(result.design.custom.options.dropCap, false)
  assert.equal(result.design.custom.options.strongStyle, 'weight')
  assert.equal(result.design.custom.titleStyle, 'plain')
  assert.equal(result.design.custom.sectionStyle, 'plain')
  const article = buildArticle({ blocks, design: composeDesign(result.design) })
  assert.ok(article.blockMap.includes(2))
  assert.doesNotMatch(serializeNodes(article.nodes), /EDITION|>END<|虚构的引语/)
})

test('AI 可单独去掉范围内的卡片，保留范围外与含本地图的组件', () => {
  const art = encodeArtworkImage({ width: 1, height: 1, data: new Uint8Array([14, 91, 103, 255]) }, '本地图')
  const text = '# 印刷\n\n墨是昨天开的。\n\n## 压印\n\n滚筒贴上纸面。\n\n木刻干透了。'
  const design = { custom: { blueprint: { components: [
    { start: 1, layout: 'stack', style: { fill: 'card' } },
    { start: 3, layout: 'stack', style: { fill: 'soft' } },
    { start: 4, layout: 'stack', artwork: art },
  ] } } }
  const request = prepareAiEdit({ purpose: 'layout', instruction: '压印一节只保留有图的装饰', text, design, layoutScope: { start: 2, end: 4 } })
  const output = JSON.stringify({ design: { custom: { blueprint: { removeComponents: [1, 3, 4] } } } })
  const result = readAiEditResult(output, request, null)
  const components = result.design.custom.blueprint.components
  assert.equal(components.length, 2)
  assert.equal(components[0].style.fill, 'card')
  assert.deepEqual(components[1].artwork, art)
  assert.equal(result.text, undefined)
})

test('参考图可只发送配色，局部排版保留上传背景和范围外组件', async () => {
  const art = encodeArtworkImage({ width: 2, height: 1, data: new Uint8Array([14, 91, 103, 255, 250, 240, 215, 255]) }, '仅供本机的文件名')
  const custom = { palette: { bg: '#F8F0DD' }, blueprint: { artwork: { page: { artwork: art } }, components: [
    { layout: 'stack', start: 1, style: { fill: 'soft' } },
  ] } }
  const {ctx, calls} = fakeContext({ chunks: jsonReply({ reply: '只改小节', design: { custom: {
    palette: { bg: '#000000' }, blueprint: { components: [
      { layout: 'stack', start: 1, style: { fill: 'accent' } }, { layout: 'stack', start: 3, style: { fill: 'card' } },
    ] },
  } } }) })
  const result = await createAiEditor({ctx}).edit({ purpose: 'layout', mode: 'refine', instruction: '小节末尾改成浅青卡片',
    text: ARTICLE, layoutScope: { start: 2, end: 3 }, design: { custom },
    styleReference: { background: '#F2E8D5', accent: '#285C54', palette: ['#B26347', '私有文件内容'], layout: { opening: 'hero' }, layoutEnabled: false } })
  const prompt = calls[0].messages[0].content[0].text
  assert.match(prompt, /底色 #F2E8D5.*#285C54.*#B26347/)
  assert.doesNotMatch(prompt, /私有文件|仅供本机|"raster"|识别出的版式结构/)
  assert.equal(result.design.custom.palette.bg, '#F8F0DD')
  assert.deepEqual(result.design.custom.blueprint.artwork.page.artwork, art)
  assert.equal(result.skippedComponents, 1)
  assert.deepEqual(result.design.custom.blueprint.components.map(({ style }) => style.fill), ['soft', 'card'])
  assert.equal(result.text, undefined)
})

test('全新排版按参考结构设计，保留开篇图、装饰图和正文组件插画', () => {
  const artwork = encodeArtworkImage({ width: 2, height: 1, data: new Uint8Array([14, 91, 103, 255, 250, 240, 215, 255]) }, '仅供本机的文件名')
  const request = prepareAiEdit({ purpose: 'layout', mode: 'fresh', instruction: '按参考图重新设计', text: ARTICLE,
    styleReference: { background: '#F2E8D5', layout: { opening: 'hero', flow: 'cards', spacing: 'airy', margin: 'wide' } },
    design: { custom: { blueprint: { cover: { enabled: true, artwork }, artwork: { end: { artwork } }, components: [
      { layout: 'stack', start: 1, end: 2, artwork, artworkPlacement: 'after', artworkWidth: 50 },
      { layout: 'stack', start: 3, style: { fill: 'soft' } },
    ] } } },
  })
  assert.match(request.prompt, /图片先行的开篇、重复的章节卡片、宽松的段间留白、较宽的两侧留白/)
  assert.match(request.prompt, /正文这些组件含本机插画：1–2/)
  assert.doesNotMatch(request.prompt, /仅供本机|"raster"/)
  const replyWith = components => readAiEditResult(JSON.stringify({ reply: '版式已生成', text: '此处不能替换原稿', design: { custom: {
    blueprint: { cover: { enabled: false, align: 'center', artwork: null }, artwork: { end: null }, components },
  } } }), request, null)
  for (const components of [undefined, [], [{ layout: 'columns', start: 1, end: 3 }]]) {
    const result = replyWith(components)
    const { blueprint } = result.design.custom
    assert.equal(result.text, undefined)
    assert.equal(blueprint.cover.enabled, true)
    assert.equal(blueprint.cover.align, 'center')
    assert.deepEqual(blueprint.cover.artwork, artwork)
    assert.deepEqual(blueprint.artwork.end.artwork, artwork)
    assert.equal(blueprint.components.length, 1)
    assert.deepEqual(blueprint.components[0].artwork, artwork)
    assert.equal(blueprint.components[0].artworkPlacement, 'after')
  }
  const edited = replyWith([{ layout: 'stack', start: 1, end: 2, style: { fill: 'card' }, artwork: null, artworkPlacement: 'before', artworkWidth: 100 }])
  const [component] = edited.design.custom.blueprint.components
  assert.equal(component.style.fill, 'card')
  assert.equal(component.artworkWidth, 50)
  assert.equal(component.artworkPlacement, 'after')
  assert.deepEqual(component.artwork, artwork)
  const revised = readAiEditResult(JSON.stringify({ design: { custom: { blueprint: { components: [
    { layout: 'stack', start: 1, end: 2, artwork: null, artworkPlacement: 'before', artworkWidth: 70 },
  ] } } } }), { ...request, adjustArtworkPlacement: true }, null)
  assert.equal(revised.design.custom.blueprint.components[0].artworkPlacement, 'before')
  assert.equal(revised.design.custom.blueprint.components[0].artworkWidth, 70)
  assert.deepEqual(revised.design.custom.blueprint.components[0].artwork, artwork)
})

test('AI 按用户指令隐藏或恢复开篇封面，保留用户上传的原图', () => {
  const artwork = encodeArtworkImage({ width: 1, height: 1, data: new Uint8Array([14, 91, 103, 255]) }, '开篇铜铃')
  const stored = { custom: { blueprint: { cover: { enabled: true, artwork } } } }
  const output = JSON.stringify({ design: { custom: { blueprint: { cover: { enabled: true }, components: [] } } } })
  const fresh = prepareAiEdit({ mode: 'fresh', instruction: '隐藏开篇封面', text: ARTICLE, design: stored })
  assert.equal(fresh.layoutOnly, true)
  assert.match(fresh.prompt, /blueprint\.cover\.enabled=false/)
  assert.doesNotMatch(fresh.prompt, /开篇铜铃|"raster"/)
  const hidden = readAiEditResult(output, fresh, null).design
  assert.equal(hidden.custom.blueprint.cover.enabled, false)
  assert.deepEqual(hidden.custom.blueprint.cover.artwork, artwork)

  const update = (instruction) => readAiEditResult(output, prepareAiEdit({
    purpose: 'layout', mode: 'refine', instruction, text: ARTICLE, design: hidden,
  }), null).design.custom.blueprint.cover
  assert.equal(update('调整正文字号').enabled, false)
  assert.deepEqual(update('恢复显示开篇封面').artwork, artwork)
  assert.equal(update('恢复显示开篇封面').enabled, true)

  const scope = prepareAiEdit({ purpose: 'layout', instruction: '关闭额外海报封面（blueprint.cover.enabled=false）',
    text: ARTICLE, layoutScope: { start: 2, end: 3 }, design: stored })
  assert.equal(scope.coverEnabled, null)
  assert.equal(readAiEditResult(output, scope, null).design.custom.blueprint.cover.enabled, true)
})

test('模型提示隐藏签名链接和本地图引用，改写后按原稿恢复', () => {
  const picture = 'https://assets.example.org/image.png?token=original-signature'
  const local = 'wsimg://library-photo'
  const unrelated = 'https://notes.example.org/attachment?key=conversation-signature'
  const source = `${ARTICLE}\n\n![照片](${picture})\n\n![本地图](${local})`
  const request = prepareAiEdit({ instruction: '把第一段改顺一些', text: source, purpose: 'copy',
    history: [{ role: 'assistant', content: `补充链接 ${unrelated}` }] })
  const edited = request.prompt.split('<<<ARTICLE\n')[1].split('\nARTICLE>>>')[0].replace('第一段内容。', '第一段修订完成。')
  assert.doesNotMatch(request.prompt, /assets\.example|notes\.example|signature|library-photo/)
  assert.match(edited, /!\[照片\]\(https:\/\/redacted\.invalid\/link-1\)/)
  assert.match(edited, /!\[本地图\]\(wsimg:\/\/inline-2\)/)
  assert.equal(readAiEditResult(JSON.stringify({ text: edited }), request, null).text, source.replace('第一段内容。', '第一段修订完成。'))
  assert.doesNotMatch(readAiEditResult(JSON.stringify({ text: `${edited} https://redacted.invalid/link-3` }), request, null).text, /conversation-signature/)
})

function jsonReply(value) {
  return [{ type: 'text-delta', text: JSON.stringify(value) }, { type: 'finish', reason: { kind: 'stop' } }]
}

test('aiEdit sends the article and returns a structured text change', async () => {
  const { ctx, calls } = fakeContext({
    chunks: jsonReply({ reply: '把标题改短了', text: '# 新标题\n\n第一段内容。\n\n## 小节\n\n正文。' }),
  })
  const editor = createAiEditor({ ctx })
  const result = await editor.edit({
    instruction: '标题改短一点',
    text: ARTICLE,
    design: { themeId: 'ink', variantId: 'editorial', overrides: { bodySize: 15.5 } },
    meta: { title: '', author: '张三' },
  })
  assert.equal(result.reply, '把标题改短了')
  assert.match(result.text, /^# 新标题/)
  assert.equal(result.design, undefined)
  assert.equal(result.model.provider, 'deepseek-official')
  assert.equal(calls.length, 1)
  assert.ok(calls[0].messages[0].content[0].text.includes('标题改短一点'))
  assert.equal(calls[0].sessionId, 'session-running', 'active session id routes OpenCode requests')
  assert.ok(calls[0].messages[0].content[0].text.includes('旧标题'))
  assert.ok(calls[0].system.includes('JSON'))
})

test('OpenCode Go 在工作台独立打开时为同一草稿使用稳定的会话标识', async () => {
  const { ctx, calls } = fakeContext({
    selection: { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
    chunks: jsonReply({ reply: '已完成' }),
  })
  const editor = createAiEditor({ ctx: { get: name => name === 'agents' ? { list: () => [] } : ctx.get(name) } })
  const request = { instruction: '标题改短一点', text: ARTICLE }
  await editor.edit({ ...request, draftId: 'draft-a' })
  await editor.edit({ ...request, draftId: 'draft-a' })
  await editor.edit({ ...request, draftId: 'draft-b' })
  await editor.edit(request)
  assert.match(calls[0].sessionId, /^wechat-studio-/)
  assert.equal(calls[0].sessionId, calls[1].sessionId)
  assert.notEqual(calls[0].sessionId, calls[2].sessionId)
  assert.notEqual(calls[0].sessionId, calls[3].sessionId)
})

test('OpenCode Go 上游超时显示可重试的推理等级提示', async () => {
  const { ctx } = fakeContext({
    selection: { provider: 'opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'max' },
    chunks: [{ type: 'finish', reason: { kind: 'error', failure: { message: 'Request timed out.' } } }],
  })
  await assert.rejects(createAiEditor({ ctx }).edit({ instruction: '标题改短一点', text: ARTICLE }),
    { code: 'ai-timeout', message: /降低推理等级/ })
})

test('aiEdit converts a legacy theme reply into custom tokens as fallback', async () => {
  const { ctx } = fakeContext({
    chunks: jsonReply({
      reply: '换成暖色',
      design: { themeId: 'amber', variantId: 'warm', overrides: { accent: '#C0603A', bodySize: 16 } },
    }),
  })
  const result = await createAiEditor({ ctx }).edit({ instruction: '换成暖色主题', text: ARTICLE })
  assert.equal(result.design.custom.name, '暖橙')
  assert.equal(result.design.custom.palette.accent, '#C0603A')
  assert.equal(result.text, undefined)
})

test('aiEdit ignores an unchanged text field', async () => {
  const { ctx } = fakeContext({ chunks: jsonReply({ reply: '不用改', text: ARTICLE }) })
  const result = await createAiEditor({ ctx }).edit({ instruction: '看看就行', text: ARTICLE })
  assert.equal(result.text, undefined)
  assert.match(result.reply, /没有产生实际修改/)
})

test('aiEdit falls back to plain reply when the model does not return JSON', async () => {
  const { ctx } = fakeContext({ chunks: [{ type: 'text-delta', text: '我觉得这篇文章可以再短一点。' }] })
  const result = await createAiEditor({ ctx }).edit({ instruction: '给点建议', text: ARTICLE })
  assert.equal(result.parseError, true)
  assert.match(result.reply, /再短一点/)
})

test('排版输出不完整时自动重试一次，继续使用原稿与视觉要求', async () => {
  const instruction = '只排版，整页加青色纸纹。'
  const { ctx, calls } = fakeContext({ chunks: attempt => attempt === 1
    ? [{ type: 'text-delta', text: '{"reply":"已绘制","design":{"custom":{' }]
    : jsonReply({ reply: '加了浅青色纸纹', text: '模型不应覆盖原稿', design: { custom: { surface: { pattern: 'paper' } } } }) })
  const result = await createAiEditor({ ctx }).edit({ purpose: 'layout', instruction, text: ARTICLE })
  assert.equal(calls.length, 2)
  assert.match(calls[1].messages[0].content[0].text, /上次未能交付版式/)
  assert.ok(calls[1].messages[0].content[0].text.includes(instruction))
  assert.match(calls[1].messages[0].content[0].text, /1 PARAGRAPH 第一段内容。\n2 HEADING 小节\n3 PARAGRAPH 正文。/)
  assert.doesNotMatch(calls[1].messages[0].content[0].text, /<<<ARTICLE/)
  assert.equal(result.design.custom.surface.pattern, 'paper')
  assert.equal(result.text, undefined)

  const broken = fakeContext({ chunks: jsonReply({ reply: '没有设计' }) })
  await assert.rejects(createAiEditor(broken).edit({ purpose: 'layout', instruction, text: ARTICLE }), { code: 'invalid-layout-response' })
  assert.equal(broken.calls.length, 2)
})

test('识别少一层封装的版式，微调时沿用现有正文和装饰', async () => {
  const prior = { surface: { pattern: 'paper' }, titleStyle: 'ribbon', palette: { bg: '#E5E7E1' } }
  for (const partial of [{ custom: { palette: { bg: '#F5F4EF' } } }, { design: { palette: { bg: '#F5F4EF' } } }]) {
    const { ctx, calls } = fakeContext({ chunks: jsonReply({ reply: '调浅了纸色', ...partial }) })
    const result = await createAiEditor({ ctx }).edit({ purpose: 'layout', mode: 'refine', instruction: '版式背景调浅', text: ARTICLE, design: { custom: prior } })
    assert.equal(result.design.custom.palette.bg, '#F5F4EF')
    assert.equal(result.design.custom.surface.pattern, 'paper')
    assert.equal(result.design.custom.titleStyle, 'ribbon')
    assert.equal(result.text, undefined)
    assert.equal(calls.length, 1)
  }
})

test('AI 精修可单独调整正文图注的字号、颜色与对齐', async () => {
  const text = '# 小记\n\n![原图说明](https://example.com/image.png)'
  const prior = { custom: { palette: { bg: '#F4F1E9', secondary: '#624E3F' }, imageStyle: 'plain', options: { imageWidth: 70, imageAlign: 'right' } } }
  const { ctx, calls } = fakeContext({ chunks: jsonReply({ reply: '图注改成 15px 深灰绿并左齐', design: {
    custom: { options: { captionColor: '#384B40', captionAlign: 'left', captionSize: 15 } },
  } }) })
  const result = await createAiEditor({ ctx }).edit({ purpose: 'layout', mode: 'refine', instruction: '只把图注改为 15px 深灰绿并左齐', text, design: prior })
  assert.match(calls[0].system, /captionColor.*captionAlign.*captionSize/)
  assert.equal(result.text, undefined)
  const design = composeDesign(result.design)
  assert.deepEqual(design.colors, composeDesign(prior).colors)
  const article = buildArticle({ blocks: parseArticle(text).blocks, design })
  const [image, caption] = article.nodes[0].children.find(node => node.sourceIndex === 0).children
  assert.equal(image.style.width, '70%')
  assert.equal(image.style.marginRight, '0')
  assert.deepEqual(caption.children, ['原图说明'])
  assert.equal(caption.style.color, '#384B40')
  assert.equal(caption.style.textAlign, 'left')
  assert.equal(caption.style.fontSize, '15px')
  assert.equal(composeDesign({ ...result.design, overrides: { captionSize: null } }).decor.captionSize, undefined)
})

test('解析正文里保留 Markdown 代码围栏的完整 JSON 回复', async () => {
  const markdown = '# 代码示例\n\n```js\nconst count = 1\n```'
  const { ctx } = fakeContext({ chunks: jsonReply({ reply: '缩短标题', text: markdown }) })
  const result = await createAiEditor({ ctx }).edit({ instruction: '缩短标题', text: ARTICLE })
  assert.equal(result.text, markdown)
})

test('aiEdit reports an actionable error when the model fails', async () => {
  const { ctx } = fakeContext({ chunks: [{ type: 'text-delta', text: 'x' }, { type: 'text-delta', text: 'y' }], failAt: 1 })
  await assert.rejects(() => createAiEditor({ ctx }).edit({ instruction: '改标题', text: ARTICLE }), error => {
    assert.equal(error.code, 'model-failed')
    assert.match(error.message, /检查提供方配置/)
    assert.doesNotMatch(error.message, /socket hang up/)
    return true
  })
})

test('aiEdit rejects empty instructions and empty articles', async () => {
  const { ctx } = fakeContext({ chunks: jsonReply({ reply: 'ok' }) })
  const editor = createAiEditor({ ctx })
  await assert.rejects(() => editor.edit({ instruction: '  ', text: ARTICLE }), error => error.code === 'instruction-required')
  await assert.rejects(() => editor.edit({ instruction: '改', text: '   ' }), error => error.code === 'text-required')
})

test('aiEdit reports a missing model service instead of throwing an unknown error', async () => {
  const ctx = { get: () => undefined }
  await assert.rejects(() => createAiEditor({ ctx }).edit({ instruction: '改', text: ARTICLE }), error => error.code === 'no-llm')
})

test('aiEdit falls back to the first registered provider when no default selection exists', async () => {
  const { ctx, calls } = fakeContext({ selection: null, chunks: jsonReply({ reply: 'ok' }) })
  const result = await createAiEditor({ ctx }).edit({ instruction: '改标题', text: ARTICLE })
  assert.equal(calls[0].provider, 'deepseek-official')
  assert.equal(calls[0].model, 'deepseek-v4-flash')
  assert.deepEqual(result.model, { provider: 'deepseek-official', model: 'deepseek-v4-flash' })
})

test('service.aiEdit converts AI failures into StudioError with the same code', async () => {
  const { ctx } = fakeContext({ chunks: [{ type: 'text-delta', text: 'x' }, { type: 'text-delta', text: 'y' }], failAt: 1 })
  const service = createStudioService({ ctx })
  await assert.rejects(() => service.aiEdit({ instruction: '改', text: ARTICLE }), error => {
    assert.equal(error.name, 'StudioError')
    assert.equal(error.code, 'model-failed')
    return true
  })
})


test('aiEdit prompt carries content analysis and a custom-only design brief', async () => {
  const { ctx, calls } = fakeContext({
    chunks: jsonReply({
      reply: '按文化评论处理',
      design: { custom: { name: '文化评论', palette: { bg: '#F7F4EE', accent: '#8E5E2F' }, surface: { pattern: 'paper', ornament: 'corner' }, options: { bodySize: 16 } } },
    }),
  })
  const result = await createAiEditor({ ctx }).edit({
    instruction: '按内容重新精排，做得有设计感',
    text: '# 一篇长文\n\n## 小节\n\n正文内容。',
    design: { themeId: 'ink', variantId: 'editorial' },
  })
  const prompt = calls[0].messages[0].content[0].text
  assert.match(prompt, /内容分析/)
  assert.match(prompt, /当前是旧版预设版式/)
  assert.match(calls[0].system, /独立美术指导/)
  assert.match(calls[0].system, /系统没有主题库/)
  assert.match(calls[0].system, /blueprint/)
  assert.match(calls[0].system, /ornament/)
  assert.equal(result.design.themeId, undefined)
  assert.equal(result.design.custom.name, '文化评论')
  assert.equal(result.design.custom.palette.bg, '#F7F4EE')
})

const LONG_ARTICLE = `# 山间步道试稿\n\n${'起点路牌注明了路线。'.repeat(900)}\n\n## 中段石桥\n\n${'桥下能听见水声。'.repeat(800)}\n\n## 终点石屋\n\n终点标记在门边。`

test('按原生等级预留推理输出，并拒绝已失效的模型选择', async () => {
  const exactModel = { name: '测试模型', context: { contextWindow: 1_000_000 }, defaultMaxTokens: 24_000,
    reasoning: { efforts: [{ id: 'low', name: '低' }, { id: 'high', name: '高' }, { id: 'max', name: '最高' }], defaultEffort: 'low' } }
  const selection = { provider: 'opencode-go', model: 'deepseek-v4.1-flash', reasoningEffort: 'low' }
  const phases = []
  const { ctx, calls } = fakeContext({ selection, exactModel, chunks: [{ type: 'reasoning-delta', text: '内部推理不进入工作台' },
    ...jsonReply({ reply: '用浅纸色', design: { custom: { palette: { bg: '#F8F4EC' } } } })] })
  const editor = createAiEditor({ ctx })
  const profile = await editor.modelInfo()
  assert.equal(profile.contextWindow, 1_000_000)
  assert.equal(profile.reasoningEffort, 'low')
  assert.deepEqual(profile.efforts.map(item => item.id), ['low', 'high', 'max'])
  const request = { purpose: 'layout', instruction: '用纸色排版', text: LONG_ARTICLE }
  const result = await editor.edit({ ...request, modelOptions: { ...selection, effort: 'max' } }, { onPhase: phase => phases.push(phase) })
  assert.equal(calls[0].reasoningEffort, 'max')
  assert.ok(calls[0].maxTokens > 8192 && calls[0].maxTokens <= 24_000)
  assert.ok(calls[0].messages[0].content[0].text.includes(LONG_ARTICLE))
  assert.equal(result.articleContext, 'full')
  assert.doesNotMatch(JSON.stringify(result), /内部推理不进入工作台/)
  assert.deepEqual(phases, ['reasoning'])
  await assert.rejects(editor.edit({ ...request, modelOptions: { ...selection, model: 'other', effort: 'max' } }), { code: 'model-selection-changed' })
  await assert.rejects(editor.edit({ ...request, modelOptions: { ...selection, effort: 'invented' } }), { code: 'reasoning-unavailable' })
  assert.equal(calls.length, 1)
})

test('长稿可用大上下文改写，小模型会明确提示分段', async () => {
  const request = { purpose: 'copy', instruction: '润色全文', text: LONG_ARTICLE }
  const insufficient = fakeContext()
  await assert.rejects(createAiEditor(insufficient).edit(request), { code: 'rewrite-limit' })
  assert.equal(insufficient.calls.length, 0)

  const rewritten = LONG_ARTICLE.replace('中段石桥', '步道中段的石桥')
  const sufficient = fakeContext({ exactModel: { context: { contextWindow: 1_000_000 }, defaultMaxTokens: 32_000 },
    chunks: jsonReply({ reply: '调整了小标题', text: rewritten }) })
  const result = await createAiEditor(sufficient).edit(request)
  assert.equal(result.text, rewritten)
  assert.ok(sufficient.calls[0].messages[0].content[0].text.includes(LONG_ARTICLE))
  assert.ok(sufficient.calls[0].maxTokens > 8192)
  assert.equal(result.articleContext, 'full')
})

test('长稿超出上下文时保留中段小节、全文块号和图注', () => {
  const request = prepareAiEdit({ purpose: 'layout', instruction: '调一下手机排版', text: `${LONG_ARTICLE}\n\n![终点门牌](https://image.test/file?signature=private)` },
    { contextWindow: 8200, outputLimit: 2000 })
  assert.equal(request.articleContext, 'outline')
  assert.match(request.prompt, /2 HEADING 中段石桥/)
  assert.match(request.prompt, /4 HEADING 终点石屋/)
  assert.match(request.prompt, /6 IMAGE 终点门牌/)
  assert.doesNotMatch(request.prompt, /signature=private|<<<ARTICLE/)
  assert.ok(request.maxTokens <= 2000)
})

test('ZCode 长稿收到无效版式后缩短请求并保留中段标题和用户约束', async () => {
  const instruction = '保留全文，给中段石桥做浅青通栏卡'
  const request = prepareAiEdit({ purpose: 'layout', instruction, text: LONG_ARTICLE,
    designIntent: { constraints: '正文使用单栏' } }, { kind: 'zcode', contextBudget: 65_536, outputLimit: 8192 })
  const attempts = []
  const result = await requestAiEdit(request, async attempt => {
    attempts.push(attempt)
    const output = attempts.length === 1 ? '{"reply":"版式说明"}'
      : JSON.stringify({ reply: '用浅青底标出中段石桥', design: { custom: { palette: { bg: '#E9F2F1' } } } })
    return { output, model: 'test' }
  })
  assert.equal(attempts.length, 2)
  assert.ok(attempts[0].prompt.includes(LONG_ARTICLE))
  assert.ok(attempts[1].prompt.length < attempts[0].prompt.length * 0.7)
  assert.match(attempts[1].prompt, /2 HEADING 中段石桥/)
  assert.match(attempts[1].prompt, /正文使用单栏/)
  assert.ok(attempts[1].prompt.includes(instruction))
  assert.equal(result.articleContext, 'outline')
  assert.equal(result.design.custom.palette.bg, '#E9F2F1')
  assert.equal(result.text, undefined)
})

test('短稿精修失败后保留章号和当前要求，省去旧对话与插画坐标', async () => {
  const text = '# 门牌\n\n进门有一张借阅卡。\n\n## 石阶\n\n![窗边小灯](https://example.test/private.jpg)\n\n### 还书时\n\n把书放回门边。'
  const instruction = '把章节字号改成 22 px，小标题改成 15.5 px。'
  const design = { custom: { titleStyle: 'plain', type: { sectionSize: 20 }, blueprint: { artwork: {
    title: { artwork: { aspect: 'strip', alt: '页边线描', layers: [{ type: 'line', points: [[2, 3], [18, 4]], color: '#554433' }] } },
  } } }, overrides: { sectionSize: 19, bodySize: 16.5 } }
  const request = prepareAiEdit({ purpose: 'layout', mode: 'refine', text, design, instruction,
    designIntent: { direction: '章节沿用 20 px', constraints: '沿用原图' }, history: [
      { role: 'user', content: '已经作废的黑色草案' }, { role: 'assistant', content: '保留现有背景' },
      { role: 'user', content: '导语位置保持原样' },
    ] }, { kind: 'zcode', contextBudget: 65_536, outputLimit: 8192 })
  const attempts = []
  const result = await requestAiEdit(request, async attempt => {
    attempts.push(attempt)
    return { output: attempts.length === 1 ? '{"reply":"未能改好"}'
      : JSON.stringify({ design: { custom: { type: { sectionSize: 22, subheadingSize: 15.5 } } } }), model: 'test' }
  })
  assert.ok(attempts[0].prompt.includes('已经作废的黑色草案'))
  assert.ok(attempts[1].prompt.length < attempts[0].prompt.length)
  assert.match(attempts[1].prompt, /沿用原图[\s\S]*导语位置保持原样[\s\S]*2 HEADING 石阶[\s\S]*3 IMAGE 窗边小灯[\s\S]*4 HEADING 还书时/)
  assert.doesNotMatch(attempts[1].prompt, /<<<ARTICLE|private\.jpg|已经作废|"layers"/)
  for (const { prompt } of attempts) {
    assert.match(prompt, /早先确认的设计方向（用于本轮未指定的部分）：章节沿用 20 px/)
    assert.match(prompt, /导语位置保持原样[\s\S]*本轮用户指令：把章节字号改成 22 px，小标题改成 15\.5 px。[\s\S]*本轮明确要求优先/)
  }
  assert.equal(result.text, undefined)
  assert.equal(result.design.custom.blueprint.artwork.title.artwork.layers.length, 1)
  assert.deepEqual(result.design.overrides, { bodySize: 16.5 })
  assert.equal(composeDesign(result.design).type.sectionSize, 22)
  assert.equal(composeDesign(result.design).type.subheadingSize, 15.5)
})

test('aiEdit 在模型 max-tokens 截断时给出可执行的错误', async () => {
  const { ctx, calls } = fakeContext({
    chunks: [
      { type: 'text-delta', text: '{"reply":"写到一半' },
      { type: 'finish', reason: { kind: 'max-tokens' } },
    ],
  })
  await assert.rejects(
    () => createAiEditor({ ctx }).edit({ instruction: '改正文', text: ARTICLE }),
    (error) => {
      assert.equal(error.code, 'response-truncated')
      assert.match(error.message, /推理等级|缩小改动范围/)
      return true
    },
  )
  assert.equal(calls.length, 2)
  assert.ok(calls[1].maxTokens > calls[0].maxTokens)
})

test('截断后只采用新返回的完整结果', async () => {
  const edited = ARTICLE.replace('第一段内容', '修订后的第一段')
  const { ctx, calls } = fakeContext({ chunks: turn => turn === 1
    ? [{ type: 'text-delta', text: `{"text":"${edited.slice(0, 12)}` }, { type: 'finish', reason: { kind: 'max-tokens' } }]
    : jsonReply({ reply: '全文精修完成', text: edited }) })
  const result = await createAiEditor({ ctx }).edit({ purpose: 'copy', instruction: '润色原文', text: ARTICLE })
  assert.equal(result.text, edited)
  assert.equal(calls.length, 2)
  assert.ok(calls[1].maxTokens > calls[0].maxTokens)
})


test('aiEdit 接受 custom 设计里的图片宽度与对齐', async () => {
  const { ctx } = fakeContext({
    chunks: jsonReply({ reply: '图片调窄', design: { custom: { name: '窄图', options: { imageWidth: 70, imageAlign: 'left' } } } }),
  })
  const result = await createAiEditor({ ctx }).edit({ instruction: '图片窄一点，左对齐', text: ARTICLE })
  assert.equal(result.design.custom.options.imageWidth, 70)
  assert.equal(result.design.custom.options.imageAlign, 'left')
})


test('aiEdit 通过 onDelta 汇报生成进度', async () => {
  const { ctx } = fakeContext({ chunks: jsonReply({ reply: '好', design: { themeId: 'column' } }) })
  const sizes = []
  await createAiEditor({ ctx }).edit({ instruction: '改版式', text: ARTICLE }, { onDelta: chars => sizes.push(chars) })
  assert.ok(sizes.length >= 1)
  assert.equal(sizes.at(-1), JSON.stringify({ reply: '好', design: { themeId: 'column' } }).length)
})

test('aiEdit prompt carries the house style', async () => {
  const { ctx, calls } = fakeContext({ chunks: jsonReply({ reply: '好' }) })
  await createAiEditor({ ctx }).edit({
    instruction: '润色',
    text: ARTICLE,
    styleGuide: { tone: 'spoken', bannedWords: ['赋能'], preferredWords: ['读者'], maxParagraphChars: 90, requireCaptions: true },
  })
  const prompt = calls[0].messages[0].content[0].text
  assert.match(prompt, /语气 口语/)
  assert.match(prompt, /禁用词（不要出现）：赋能/)
  assert.match(prompt, /偏好词（优先使用）：读者/)
  assert.match(prompt, /段落不超过 90 字/)
  assert.match(prompt, /正文图片必须带图注/)
})

test('aiEdit prompt carries recent adopted edits', async () => {
  const { ctx, calls } = fakeContext({ chunks: jsonReply({ reply: '好' }) })
  await createAiEditor({ ctx }).edit({ instruction: '润色', text: ARTICLE, styleMemory: ['标题改短', '第二段压到两行'] })
  const prompt = calls[0].messages[0].content[0].text
  assert.match(prompt, /最近采用的改法：标题改短；第二段压到两行/)
})

test('aiEdit 接受 AI 原创 custom 设计而不是只选主题', async () => {
  const { ctx, calls } = fakeContext({
    chunks: jsonReply({
      reply: '设计了一套夜色版式',
      design: {
        custom: {
          name: '夜色',
          palette: { bg: '#101418', accent: '#D9A441' },
          type: { titleFont: 'serif', titleSize: 34, bodySize: 16 },
          surface: { pattern: 'halftone', ornament: 'star' },
          titleStyle: 'stacked', sectionStyle: 'folio', quoteStyle: 'margin', imageStyle: 'plate',
          options: { dropCap: true },
        },
      },
    }),
  })
  const result = await createAiEditor({ ctx }).edit({ instruction: '随便发挥你的审美，不要用模板', text: ARTICLE })
  assert.equal(result.design.custom.name, '夜色')
  assert.equal(result.design.custom.palette.bg, '#101418')
  assert.equal(result.design.custom.titleStyle, 'stacked')
  assert.equal(result.design.custom.options.dropCap, true)
  assert.match(calls[0].system, /原创优先/)
  assert.match(calls[0].system, /系统没有主题库/)
  assert.match(calls[0].system, /blueprint/)
  assert.match(calls[0].system, /design\.custom/)
  assert.match(calls[0].messages[0].content[0].text, /当前没有自定义版式/)
  await createAiEditor({ ctx }).edit({ instruction: '再暗一点', text: ARTICLE, design: { custom: { name: '夜色' } } })
  assert.match(calls[1].messages[0].content[0].text, /当前是 AI 自定义版式/)
  await createAiEditor({ ctx }).edit({ instruction: '全部重做', text: ARTICLE, mode: 'fresh', design: { custom: { name: '夜色' } } })
  assert.match(calls[2].messages[0].content[0].text, /设计模式：全新设计/)
  assert.doesNotMatch(calls[2].messages[0].content[0].text, /可在此基础上微调/)
})

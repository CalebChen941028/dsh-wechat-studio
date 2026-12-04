import test from 'node:test'
import assert from 'node:assert/strict'

import { createAiEditor, prepareAiEdit, readAiEditResult } from '../host/ai.js'
import { createStudioService } from '../host/service.js'
import { encodeArtworkImage } from '../src/artwork.mjs'
import { composeDesign, parseArticle } from '../src/engine.mjs'
import { buildArticle } from '../src/render.mjs'

/** Build a fake Cordis context with just the services the AI editor reads. */
function fakeContext({ selection = { provider: 'deepseek-official', model: 'deepseek-v4-flash' }, chunks = [], failAt = -1 } = {}) {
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
  assert.match(calls[1].messages[0].content[0].text, /上次返回的版式无效/)
  assert.ok(calls[1].messages[0].content[0].text.includes(instruction))
  assert.ok(calls[1].messages[0].content[0].text.includes(ARTICLE))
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

test('AI 精修可只更改正文图注的颜色与对齐', async () => {
  const text = '# 小记\n\n![原图说明](https://example.com/image.png)'
  const prior = { custom: { palette: { bg: '#F4F1E9', secondary: '#624E3F' }, imageStyle: 'plain', options: { imageWidth: 70, imageAlign: 'right' } } }
  const { ctx, calls } = fakeContext({ chunks: jsonReply({ reply: '图注改成深灰绿并左齐', design: {
    custom: { options: { captionColor: '#384B40', captionAlign: 'left' } },
  } }) })
  const result = await createAiEditor({ ctx }).edit({ purpose: 'layout', mode: 'refine', instruction: '只把图注改为深灰绿并左齐', text, design: prior })
  assert.match(calls[0].system, /captionColor.*captionAlign/)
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

const MIN_EXPECTED = 4096

test('aiEdit scales maxTokens with article length, capped at 8192', async () => {
  const short = await (async () => {
    const { ctx, calls } = fakeContext({ chunks: jsonReply({ reply: 'ok', design: { themeId: 'ink', overrides: { bodySize: 16 } } }) })
    await createAiEditor({ ctx }).edit({ instruction: '只改版式', text: ARTICLE })
    return calls[0].maxTokens
  })()
  assert.equal(short, MIN_EXPECTED)

  const { ctx, calls } = fakeContext({ chunks: jsonReply({ reply: 'ok', design: { themeId: 'ink', overrides: { bodySize: 16 } } }) })
  const medium = '# 长文\n\n' + '字'.repeat(3000)
  await createAiEditor({ ctx }).edit({ instruction: '只改版式', text: medium })
  assert.ok(calls[0].maxTokens > 4096, `got ${calls[0].maxTokens}`)
  assert.ok(calls[0].maxTokens <= 8192, `got ${calls[0].maxTokens}`)
})

test('aiEdit 对长文只允许改版式并丢弃返回的正文', async () => {
  const { ctx, calls } = fakeContext({
    chunks: jsonReply({ reply: '按长文处理', text: '# 新的标题\n\n被截断的正文', design: { themeId: 'column', variantId: 'essay' } }),
  })
  const longText = '# 长文\n\n' + '字'.repeat(8000)
  const result = await createAiEditor({ ctx }).edit({ instruction: '改一下标题', text: longText })
  assert.equal(calls[0].maxTokens, 2048)
  assert.match(calls[0].messages[0].content[0].text, /只允许修改 design/)
  assert.equal(result.text, undefined)
  assert.match(result.reply, /只应用了版式修改/)
})

test('aiEdit 在模型 max-tokens 截断时给出可执行的错误', async () => {
  const { ctx } = fakeContext({
    chunks: [
      { type: 'text-delta', text: '{"reply":"写到一半' },
      { type: 'finish', reason: { kind: 'max-tokens' } },
    ],
  })
  await assert.rejects(
    () => createAiEditor({ ctx }).edit({ instruction: '改正文', text: ARTICLE }),
    (error) => {
      assert.equal(error.code, 'response-truncated')
      assert.match(error.message, /拆成两段/)
      return true
    },
  )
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

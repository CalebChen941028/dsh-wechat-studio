import test from 'node:test'
import assert from 'node:assert/strict'
import { createAiEditor } from '../host/ai.js'
import { prepareInitialDesignBrief, parseInitialDesignBrief } from '../src/initial-design.mjs'
import { VISUAL_AUDIT_REVIEWERS, parseVisualReview, runVisualReviewers, visualAuditPassed } from '../src/visual-audit.mjs'
import { visualAuditViews } from '../src/visual-preview.mjs'

const response = (seen, score) => JSON.stringify({ seen, score, summary: '标题与插画的左边线一致。', fixes: ['略收紧标题下方留白。'] })

test('中等长度用连续手机校样，长文从首屏、中段和末段取样', () => {
  assert.deepEqual(visualAuditViews(1640), { height: 1640, offsets: [0] })
  assert.deepEqual(visualAuditViews(2440), { height: 680, offsets: [0, 880, 1760] })
})

test('审核逐位验证实际画面验证码，必须有三位评审且每位严格高于 8', async () => {
  const code = '6R9G'
  const withoutImage = parseVisualReview(VISUAL_AUDIT_REVIEWERS[0], response('', 10), code, 'vision')
  assert.equal(withoutImage, null)
  let requested = 0
  const result = await runVisualReviewers(async ({ prompt }) => {
    assert.ok(!prompt.includes(code), '图上验证码不写进文字提示')
    assert.match(prompt, /底部审计码和截图边框属于工作台/)
    const score = requested++ === 0 ? 8 : 9
    return { output: response(code, score), model: 'vision' }
  }, code)
  assert.equal(result.reviews.length, 3)
  assert.equal(visualAuditPassed(result.reviews), false)
  assert.equal(visualAuditPassed(result.reviews.map(review => ({ ...review, score: 8.1 }))), true)
  assert.equal(visualAuditPassed([result.reviews[1], result.reviews[2], result.reviews[2]]), false)
})

test('ZCode 可依次调用三位评审，单次请求失败仍会收集其他意见', async () => {
  let active = 0
  let peak = 0
  const arrivals = []
  const result = await runVisualReviewers(async ({ prompt }) => {
    active++
    peak = Math.max(peak, active)
    await new Promise(resolve => setImmediate(resolve))
    active--
    if (prompt.includes('编辑设计师')) {
      assert.deepEqual(arrivals, ['direction'])
      throw new Error('temporary failure')
    }
    return { output: response('6R9G', 8.9), model: 'vision' }
  }, '6R9G', { sequential: true, onReview: review => arrivals.push(review.id) })
  assert.equal(peak, 1)
  assert.deepEqual(result.reviews.map(review => review.id), ['direction', 'mobile'])
  assert.deepEqual(arrivals, ['direction', 'mobile'])
  assert.equal(visualAuditPassed(result.reviews), false)
})

test('DSH 每位评审单独调用同一视觉模型，各用独立会话和同一张审计图', async () => {
  const requests = []
  let selection = { provider: 'configured', model: 'text-only', reasoningEffort: 'low' }
  const calls = {
    agentDefaultModel: { currentSelection: () => selection },
    attachments: { saveImages: async images => { assert.equal(images[0].mediaType, 'image/jpeg'); return ['attached-sheet'] } },
    llm: {
      listModels: async provider => {
        assert.equal(provider, 'configured')
        return [{ id: 'text-only', inputModalities: ['text'] }, { id: 'visual', inputModalities: ['text', 'image'] }]
      },
      async *stream(request) { requests.push(request); yield { type: 'text-delta', text: response('6R9G', 8.9) } },
    },
  }
  const editor = createAiEditor({ ctx: { get: name => calls[name] } })
  const returned = []
  const result = await editor.audit({ image: '/9j/abcd', code: '6R9G' }, { onReview: review => returned.push(review.id) })
  assert.equal(visualAuditPassed(result.reviews), true)
  assert.deepEqual(returned.sort(), ['direction', 'mobile', 'type'])
  assert.equal(new Set(requests.map(item => item.sessionId)).size, 3)
  assert.equal(new Set(requests.map(item => item.messages[0].content[0].text)).size, 3)
  assert.ok(requests.every(item => item.model === 'visual' && item.messages.length === 1 && item.messages[0].content[1].attachment === 'attached-sheet'))
  assert.ok(requests.every(item => item.reasoningEffort === undefined))

  selection = { ...selection, model: 'visual' }
  await editor.audit({ image: '/9j/abcd', code: '6R9G' })
  assert.equal(requests.length, 6)
  assert.ok(requests.slice(3).every(item => item.reasoningEffort === 'low'))

  const missing = await editor.audit({ image: '/9j/abcd', code: '6R9G', reviewerIds: ['type'] })
  assert.deepEqual(missing.reviews.map(review => review.id), ['type'])
  assert.equal(requests.length, 7)
})

test('初始排版模型只读文稿文字，不接收图片字节或链接，问题须有效且互异', () => {
  const req = prepareInitialDesignBrief({ text: '# 周末小书铺\n\n![孩子做的书签](data:image/png;base64,abcd)\n\n![店面](https://example.org/private.png)' })
  assert.match(req.system, /提案和每个选项都保留全部原文、原图、图注和先后顺序/)
  assert.match(req.prompt, /孩子做的书签/)
  assert.doesNotMatch(req.prompt, /private\.png|data:image|abcd/)
  const mockQuestion = { question: '读者是谁？', options: ['家长', '社区读者'] }
  assert.equal(parseInitialDesignBrief(JSON.stringify({ direction: '用短卡片。', questions: [mockQuestion, mockQuestion] })), null)
  const brief = parseInitialDesignBrief(JSON.stringify({ direction: '用短卡片。', questions: [mockQuestion, { question: '首屏用图吗？', options: ['保留照片', '纯文字'] }] }))
  assert.equal(brief.questions.length, 2)
})

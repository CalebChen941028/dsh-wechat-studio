import React from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@modelcontextprotocol/ext-apps'
import { AiError, prepareAiEdit, requestAiEdit } from '../host/ai.js'
import { createVisualAuditRequest, runVisualReviewers } from '../src/visual-audit.mjs'
import { parseInitialDesignBrief, prepareInitialDesignBrief } from '../src/initial-design.mjs'
import { READ_ACTIONS, READ_TOOL, STORAGE_TOOL, WRITE_TOOL } from './protocol.mjs'

const app = new App({ name: 'wechat-studio', version: STUDIO_VERSION }, {}, { autoResize: false })
const drafts = new Set()
const previewImages = new Map()
let stagedDraft = null
let Panel
let locale = 'zh-CN'
const root = createRoot(document.getElementById('studio'))

function syncHostContext() {
  const context = app.getHostContext()
  locale = context?.locale ?? locale
  document.documentElement.lang = locale
  document.documentElement.dataset.theme = context?.theme ?? 'light'
}

app.onhostcontextchanged = syncHostContext
app.ontoolresult = result => {
  const draft = result?.structuredContent?.draft
  if (typeof draft?.markdown !== 'string') return
  stagedDraft = draft
  for (const receive of drafts) receive(draft)
}

const connection = app.connect().then(syncHostContext)
connection.catch(error => {
  document.getElementById('connection-status').textContent = `ZCode 连接失败：${error.message}`
})

globalThis.wechatStudioHost = {
  async storage(store, operations) {
    await connection
    const result = await app.callServerTool({ name: STORAGE_TOOL, arguments: { store, operations } })
    const response = result.structuredContent
    if (response?.ok !== true) throw new AiError(response?.code ?? 'storage-unavailable', '无法访问本地草稿库。')
    return response.values
  },
  onDraft(receive) {
    drafts.add(receive)
    if (stagedDraft !== null) receive(stagedDraft)
    return () => drafts.delete(receive)
  },
  dismissDraft(draft) { if (stagedDraft === draft) stagedDraft = null },
  previewImageFallback(source) {
    if (!previewImages.has(source)) {
      if (previewImages.size >= 12) previewImages.delete(previewImages.keys().next().value)
      const image = globalThis.wechatStudioHost.call('fetchRemoteImage', { url: source }, { timeoutMs: 30000 })
        .then(value => value.dataUrl)
        .catch(error => {
          if (previewImages.get(source) === image) previewImages.delete(source)
          throw error
        })
      previewImages.set(source, image)
    }
    return previewImages.get(source)
  },
  async call(action, payload, options = {}) {
    await connection
    const requestOptions = { timeout: options.timeoutMs ?? 45000, signal: options.signal }
    if (action === 'visualAudit' || action === 'initialDesignBrief') {
      if (!app.getHostCapabilities()?.sampling) throw new AiError('no-llm', '当前 ZCode 任务无法从侧栏调用模型。')
      const sample = async ({ system, prompt }, image) => {
        const text = { type: 'text', text: prompt }
        const content = image ? [text, { type: 'image', mimeType: 'image/jpeg', data: image }] : text
        const result = await app.createSamplingMessage({
          systemPrompt: system, messages: [{ role: 'user', content }], maxTokens: 3000, includeContext: 'none',
        }, requestOptions)
        const reply = Array.isArray(result.content) ? result.content : [result.content]
        return { output: reply.filter(item => item?.type === 'text').map(item => item.text).join(''), model: result.model }
      }
      if (action === 'visualAudit') {
        const { image, code, reviewerIds } = createVisualAuditRequest(payload)
        return runVisualReviewers(request => sample(request, image), code, { sequential: true, signal: requestOptions.signal, reviewerIds })
      }
      const { output } = await sample(prepareInitialDesignBrief(payload))
      const brief = parseInitialDesignBrief(output)
      if (!brief) throw new AiError('invalid-design-brief', '模型没有返回完整提案，请重新拟方案。')
      return brief
    }
    if (action === 'aiEdit') {
      if (!app.getHostCapabilities()?.sampling) {
        throw new AiError('no-llm', '当前 ZCode 任务无法从侧栏调用模型。可在 ZCode 对话中用 /wechat-layout 排版。')
      }
      const request = prepareAiEdit(payload)
      const thumbnails = request.images.filter(item => item.data).flatMap(item => [
        { type: 'text', text: `正文第 ${item.index} 块的缩略图` },
        { type: 'image', mimeType: 'image/jpeg', data: item.data },
      ])
      const sample = async (attempt, content) => {
        try {
          return await app.createSamplingMessage({
            systemPrompt: attempt.system,
            messages: [{ role: 'user', content }],
            maxTokens: attempt.maxTokens, includeContext: 'none',
          }, requestOptions)
        } catch (failure) {
          if (!requestOptions.signal?.aborted && /timed out|timeout|deadline exceeded/i.test(failure.message)) {
            throw new AiError('zcode-sampling-timeout', 'ZCode 侧栏等待模型超时。可降低当前任务的思考强度后重试，或在对话中用 /wechat-layout 排版。')
          }
          throw failure
        }
      }
      let usedThumbnails = thumbnails.length > 0
      const edited = await requestAiEdit(request, async attempt => {
        const prompt = { type: 'text', text: attempt.prompt }
        let result
        try {
          result = await sample(attempt, usedThumbnails ? [prompt, ...thumbnails] : prompt)
        } catch (failure) {
          if (!usedThumbnails || requestOptions.signal?.aborted || !/image|vision|modality|图片|视觉|多模态/i.test(failure.message)) throw failure
          usedThumbnails = false
          result = await sample(attempt, prompt)
        }
        if (result.stopReason === 'maxTokens') throw new AiError('response-truncated', '模型输出被截断，请缩小排版范围后重试。')
        const content = Array.isArray(result.content) ? result.content : [result.content]
        return { output: content.filter(item => item?.type === 'text').map(item => item.text).join(''), model: { model: result.model } }
      })
      return { ...edited, ...(thumbnails.length > 0 ? { usedThumbnails } : {}) }
    }
    const name = READ_ACTIONS.includes(action) ? READ_TOOL : WRITE_TOOL
    const response = await app.callServerTool({ name, arguments: { action, payload } }, requestOptions)
    const envelope = response.structuredContent
    if (envelope?.ok !== true) throw new AiError(envelope?.code ?? 'host-error', envelope?.message ?? response.content?.[0]?.text ?? '排版服务未返回结果。')
    return envelope.value
  },
  async download(filename, content, mimeType) {
    try {
      await connection
      if (app.getHostCapabilities()?.downloadFile) {
        const data = typeof content === 'string' ? { text: content }
          : { blob: btoa(Array.from(content, byte => String.fromCharCode(byte)).join('')) }
        await app.downloadFile({ contents: [{ type: 'resource', resource: { uri: `file:///${encodeURIComponent(filename)}`, mimeType, ...data } }] })
        return
      }
      const url = URL.createObjectURL(new Blob([content], { type: mimeType }))
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (error) {
      await app.sendLog({ level: 'warning', data: `导出失败: ${error.message}` }).catch(() => {})
    }
  },
}

window.__ModuleLoader__ = {
  load(registration) {
    const studio = registration.factory(() => React)
    studio.apply({
      get: name => name === 'locale' ? { getLocale: () => ({ active: locale }) } : undefined,
      effect: callback => callback(),
      slots: {
        inject: (key, callback) => callback(),
        register: (options, component) => { if (options.name === 'main') Panel = component },
      },
    })
    if (Panel) root.render(React.createElement(Panel))
  },
}

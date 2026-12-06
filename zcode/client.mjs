import React from 'react'
import { createRoot } from 'react-dom/client'
import { App } from '@modelcontextprotocol/ext-apps'
import { AiError, prepareAiEdit, requestAiEdit } from '../host/ai.js'
import { aiRequestBudget } from '../src/ai-runtime.mjs'
import { createVisualAuditRequest, runVisualReviewers } from '../src/visual-audit.mjs'
import { prepareInitialDesignBrief, requestInitialDesignBrief } from '../src/initial-design.mjs'
import { READ_ACTIONS, READ_TOOL, STORAGE_TOOL, WRITE_TOOL } from './protocol.mjs'

const app = new App({ name: 'wechat-studio', version: STUDIO_VERSION }, {}, { autoResize: false })
const taskModel = { kind: 'zcode', contextBudget: 65_536, outputLimit: 8192 }
const drafts = new Set()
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
connection.catch(() => {
  document.getElementById('connection-status').textContent = 'ZCode 连接失败，请重新打开工作台。'
})

async function sampleWithZCode(request, content, options) {
  const { system } = request
  const budget = aiRequestBudget(taskModel, 3000)
  try {
    const result = await app.createSamplingMessage({
      systemPrompt: system, messages: [{ role: 'user', content }], maxTokens: request.maxTokens ?? budget.maxTokens, includeContext: 'none',
    }, { signal: options.signal, timeout: request.timeoutMs ?? budget.timeoutMs })
    if (result.stopReason === 'maxTokens') throw new AiError('response-truncated', '模型输出触及上限。可降低任务的思考强度，或缩小改动范围。')
    return result
  } catch (error) {
    if (options.signal?.aborted) throw new AiError('ai-aborted', '这次修改已取消。')
    if (error instanceof AiError) throw error
    if (/timed out|timeout|deadline exceeded/i.test(error?.message)) {
      throw new AiError('zcode-sampling-timeout', 'ZCode 侧栏等待模型超时。可降低当前任务的思考强度后重试，或在对话中用 /wechat-layout 排版。')
    }
    if (Array.isArray(content) && content.some(item => item.type === 'image') && /image|vision|modality|图片|视觉|多模态/i.test(error?.message)) {
      throw new AiError('image-model-unsupported', '当前模型没有读取图片，请检查模型的图片输入能力。')
    }
    if (/context(?: window| length).{0,32}(?:exceeded|limit|overflow)|maximum context length/i.test(error?.message ?? '')) {
      throw new AiError('context-limit', '模型报告上下文超限，请缩小改动范围后重试。')
    }
    throw new AiError('model-failed', '模型调用失败，请检查提供方配置或稍后重试。')
  }
}

function sampledText(result) {
  const reply = Array.isArray(result.content) ? result.content : [result.content]
  return reply.filter(item => item?.type === 'text').map(item => item.text).join('')
}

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
  async call(action, payload, options = {}) {
    await connection
    const requestOptions = { timeout: options.timeoutMs ?? 45000, signal: options.signal }
    if (action === 'aiModel') return { ...taskModel, available: Boolean(app.getHostCapabilities()?.sampling) }
    if (action === 'visualAudit' || action === 'initialDesignBrief') {
      if (!app.getHostCapabilities()?.sampling) throw new AiError('no-llm', '当前 ZCode 任务无法从侧栏调用模型。')
      const sample = async (request, image) => {
        const text = { type: 'text', text: request.prompt }
        const content = image ? [text, { type: 'image', mimeType: 'image/jpeg', data: image }] : text
        const result = await sampleWithZCode(request, content, requestOptions)
        return { output: sampledText(result), model: result.model }
      }
      if (action === 'visualAudit') {
        const { image, code, reviewerIds } = createVisualAuditRequest(payload)
        return runVisualReviewers(request => sample(request, image), code,
          { sequential: true, signal: requestOptions.signal, reviewerIds, onReview: options.onReview })
      }
      return requestInitialDesignBrief(prepareInitialDesignBrief(payload, taskModel), sample, () => options.onPhase?.('retry'))
    }
    if (action === 'aiEdit') {
      if (!app.getHostCapabilities()?.sampling) {
        throw new AiError('no-llm', '当前 ZCode 任务无法从侧栏调用模型。可在 ZCode 对话中用 /wechat-layout 排版。')
      }
      const request = prepareAiEdit(payload, taskModel)
      const thumbnails = request.images.filter(item => item.data).flatMap(item => [
        { type: 'text', text: `正文第 ${item.index} 块的缩略图` },
        { type: 'image', mimeType: 'image/jpeg', data: item.data },
      ])
      let usedThumbnails = thumbnails.length > 0
      const edited = await requestAiEdit(request, async attempt => {
        const prompt = { type: 'text', text: attempt.prompt }
        let result
        try {
          result = await sampleWithZCode(attempt, usedThumbnails ? [prompt, ...thumbnails] : prompt, requestOptions)
        } catch (failure) {
          if (!usedThumbnails || failure.code !== 'image-model-unsupported') throw failure
          usedThumbnails = false
          result = await sampleWithZCode(attempt, prompt, requestOptions)
        }
        return { output: sampledText(result), model: { model: result.model } }
      }, () => options.onPhase?.('retry'))
      return { ...edited, ...(thumbnails.length > 0 ? { usedThumbnails } : {}) }
    }
    const name = READ_ACTIONS.includes(action) ? READ_TOOL : WRITE_TOOL
    let response
    try {
      response = await app.callServerTool({ name, arguments: { action, payload } }, requestOptions)
    } catch {
      if (requestOptions.signal?.aborted) throw new AiError('cancelled', '已取消')
      throw new AiError('host-error', '无法完成排版服务请求，请重新打开工作台后重试。')
    }
    const envelope = response.structuredContent
    if (envelope?.ok !== true) throw new AiError(envelope?.code ?? 'host-error', envelope?.message ?? '排版服务未返回结果。')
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
    } catch {
      await app.sendLog({ level: 'warning', data: '排版稿件导出失败' }).catch(() => {})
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

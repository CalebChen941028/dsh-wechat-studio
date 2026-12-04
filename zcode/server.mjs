import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import { z } from 'zod'
import { createStudioService, StudioError } from '../host/service.js'
import { prepareAiEdit } from '../host/ai.js'
import { componentBlocks, normalizeCustomDesign } from '../src/engine.mjs'
import { resolveComponents } from '../src/composition.mjs'
import { reviewLayoutInput } from '../src/layout-review.mjs'
import { READ_ACTIONS, READ_TOOL, STUDIO_URI, STORAGE_TOOL, WRITE_ACTIONS, WRITE_TOOL } from './protocol.mjs'
import { createZCodeStorage, STUDIO_STORES } from './storage.mjs'

const server = new McpServer({ name: 'wechat-studio', version: STUDIO_VERSION })
const appId = process.env.WS_WECHAT_APP_ID?.trim() ?? ''
const secret = process.env.WS_WECHAT_APP_SECRET?.trim() ?? ''
const proxy = process.env.WS_WECHAT_PROXY?.trim() ?? ''
delete process.env.WS_WECHAT_APP_SECRET
delete process.env.WS_WECHAT_PROXY
const account = /^[0-9A-Za-z]{6,64}$/.test(appId) && /^[0-9A-Za-z]{16,128}$/.test(secret)
  ? { activeId: 'zcode', accounts: [{ id: 'zcode', name: 'ZCode', appId, appSecret: secret }] } : null
const credentials = {
  async readRecord(key) {
    if (key === 'wechat-studio/accounts' && account) return { kind: 'api-key', key: JSON.stringify(account) }
    if (key === 'wechat-studio/network' && proxy && !proxy.startsWith('${')) return { kind: 'api-key', key: JSON.stringify({ mode: 'proxy', proxyUrl: proxy }) }
    return undefined
  },
  async modifyRecord() { throw new Error('在 ZCode 插件详情中修改配置。') },
  async deleteRecord() { throw new Error('在 ZCode 插件详情中清除配置。') },
}
const service = createStudioService({ ctx: { get: name => name === 'credentials' ? credentials : undefined } })
const accessStorage = createZCodeStorage(process.env.WS_STUDIO_DATA_DIR, process.env.WS_STUDIO_WORKSPACE)
const storageId = z.string().min(1).max(160)
const storageOperation = z.discriminatedUnion('type', [
  z.object({ type: z.literal('get'), id: storageId }),
  z.object({ type: z.literal('getAll') }),
  z.object({ type: z.literal('getAllByPrefix'), prefix: storageId }),
  z.object({ type: z.literal('count') }),
  z.object({ type: z.literal('put'), row: z.object({ id: storageId }).passthrough() }),
  z.object({ type: z.literal('delete'), id: storageId }),
  z.object({ type: z.literal('clear') }),
])

registerAppTool(server, STORAGE_TOOL, {
  description: 'Read and save the panel’s local draft library and associated assets.',
  inputSchema: { store: z.enum(STUDIO_STORES), operations: z.array(storageOperation).min(1).max(500) },
  _meta: { ui: { visibility: ['app'] } },
}, async input => {
  try {
    return { content: [], structuredContent: { ok: true, values: accessStorage(input) } }
  } catch (error) {
    const code = ['storage-conflict', 'storage-limit'].includes(error.message) ? error.message : 'storage-unavailable'
    return { content: [], structuredContent: { ok: false, code }, isError: true }
  }
})
registerAppResource(server, 'WeChat Studio', STUDIO_URI, {}, async () => ({
  contents: [{
    uri: STUDIO_URI, mimeType: RESOURCE_MIME_TYPE,
    text: await readFile(join(dirname(process.argv[1]), 'studio.html'), 'utf8'),
    _meta: { ui: { csp: {} } },
  }],
}))

registerAppTool(server, 'wechat_studio_open', {
  title: '公众号排版',
  description: 'Open WeChat Studio with an optional Markdown draft and custom design. The user can import the result in the panel. This tool does not contact WeChat.',
  inputSchema: {
    markdown: z.string().max(120000).optional(), title: z.string().max(120).optional(),
    custom: z.record(z.string(), z.unknown()).optional(),
  },
  annotations: { readOnlyHint: true },
  _meta: { ui: { resourceUri: STUDIO_URI, surface: 'studio', visibility: ['model', 'app'] } },
}, async ({ markdown, title, custom }) => {
  const normalized = normalizeCustomDesign(custom)
  if (normalized?.blueprint?.components) {
    normalized.blueprint.components = resolveComponents(componentBlocks(markdown ?? ''), normalized.blueprint.components).map(place => place.component)
  }
  const draft = markdown?.trim() ? { markdown, design: normalized ? { custom: normalized } : undefined, meta: title ? { title } : {} } : null
  return {
    content: [{ type: 'text', text: draft === null ? '公众号排版工作台已打开。' : '草稿已送至工作台。点击「作为新草稿打开」导入。' }],
    structuredContent: { draft },
  }
})

server.registerTool('wechat_studio_review_layout', {
  description: 'Check rendered HTML size, image sources and narrow-screen layout before handing a design to the user. Returns 1-based body block numbers excluding the title. Makes no WeChat requests.',
  inputSchema: { markdown: z.string().min(1).max(120000), title: z.string().max(120).optional(), custom: z.record(z.string(), z.unknown()).optional(), direction: z.string().max(1500).optional() },
  annotations: { readOnlyHint: true },
}, async input => {
  const report = reviewLayoutInput(input)
  return { content: [{ type: 'text', text: JSON.stringify(report) }], structuredContent: report }
})

server.registerTool('wechat_studio_design_brief', {
  description: 'Get the WeChat design schema and numbered source blocks for an original layout. Generate design.custom from the brief and pass custom and the original Markdown to wechat_studio_open.',
  inputSchema: { markdown: z.string().min(1).max(120000), direction: z.string().max(1500).optional(), visual: z.enum(['illustration', 'poster']).optional() },
  annotations: { readOnlyHint: true },
}, async ({ markdown, direction, visual }) => {
  const request = prepareAiEdit({ text: markdown, instruction: direction?.trim() || '按内容重新精排', purpose: 'layout', mode: 'fresh', visual })
  return { content: [{ type: 'text', text: `${request.system}\n\n${request.prompt}` }] }
})

async function callStudio({ action, payload }) {
  try {
    let value = await service[action](payload ?? {})
    if (action === 'status') value = { ...value, externalCredentials: true }
    return { content: [], structuredContent: { ok: true, value: value ?? null } }
  } catch (error) {
    const expected = error instanceof StudioError
    const failure = { ok: false, code: expected ? error.code : 'studio-failed', message: expected ? error.message : '排版操作失败，请重试。' }
    return { content: [{ type: 'text', text: failure.message }], structuredContent: failure, isError: true }
  }
}

registerAppTool(server, READ_TOOL, {
  description: 'Read WeChat Studio status or preview data.',
  inputSchema: { action: z.enum(READ_ACTIONS), payload: z.record(z.string(), z.unknown()).optional() },
  annotations: { readOnlyHint: true },
  _meta: { ui: { visibility: ['app'] } },
}, callStudio)

registerAppTool(server, WRITE_TOOL, {
  description: 'Upload an image or change a WeChat draft from the studio panel.',
  inputSchema: { action: z.enum(WRITE_ACTIONS), payload: z.record(z.string(), z.unknown()).optional() },
  _meta: { ui: { visibility: ['app'] } },
}, callStudio)

server.connect(new StdioServerTransport()).catch(() => {
  console.error('WeChat Studio MCP connection failed')
  process.exitCode = 1
})

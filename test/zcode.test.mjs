import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolve } from 'node:path'
import test from 'node:test'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'

test('ZCode 安装目录提供独立的 MCP Apps 页面、Agent 工具和发布状态', async () => {
  execFileSync('node', ['zcode/build.mjs'], { stdio: 'pipe' })
  const server = resolve('dist/zcode-marketplace/plugins/wechat-studio/server.cjs')
  const client = new Client({ name: 'wechat-studio-test', version: '1.0.0' })
  const transport = new StdioClientTransport({ command: 'node', args: [server], stderr: 'inherit' })
  try {
    await client.connect(transport)
    const { tools } = await client.listTools()
    const open = tools.find(tool => tool.name === 'wechat_studio_open')
    const uri = open._meta.ui.resourceUri
    const { contents: [page] } = await client.readResource({ uri })
    assert.equal(page.mimeType, 'text/html;profile=mcp-app')
    assert.match(page.text, /ws-component-card/)
    assert.doesNotMatch(page.text, /<script src=/)
    assert.equal(open._meta.ui.surface, 'studio')

    const markdown = '# 试印页\n\n第一段。\n\n第二段。'
    const opened = await client.callTool({ name: open.name, arguments: { markdown, custom: { blueprint: { components: [{ start: 1, end: 2, layout: 'steps' }] } } } })
    assert.equal(opened.structuredContent.draft.markdown, markdown)
    assert.equal(opened.structuredContent.draft.design.custom.blueprint.components[0].targets.length, 2)

    const review = tools.find(tool => tool.name === 'wechat_studio_review_layout')
    assert.equal(review.annotations.readOnlyHint, true)
    const reviewed = await client.callTool({ name: review.name, arguments: { markdown: `${markdown}\n\n![待补图](./missing.png)` } })
    assert.equal(reviewed.structuredContent.viewport, 320)
    assert.deepEqual(reviewed.structuredContent.issues.map(issue => [issue.code, issue.block, issue.level]), [['invalid-image', 3, 'error']])

    const action = tools.find(tool => tool.name === 'wechat_studio_action')
    assert.deepEqual(action._meta.ui.visibility, ['app'])
    const status = await client.callTool({ name: 'wechat_studio_read', arguments: { action: 'status' } })
    assert.equal(status.structuredContent.value.configured, false)
    assert.equal(status.structuredContent.value.externalCredentials, true)
  } finally {
    await client.close()
  }
})

test('ZCode 侧栏重建后恢复草稿、图片、对话和收藏风格，旧面板无法覆盖新修订', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'wechat-studio-zcode-'))
  const server = resolve('dist/zcode-marketplace/plugins/wechat-studio/server.cjs')
  const connect = async () => {
    const client = new Client({ name: 'wechat-studio-storage-test', version: '1.0.0' })
    await client.connect(new StdioClientTransport({ command: 'node', args: [server], stderr: 'pipe',
      env: { WS_STUDIO_DATA_DIR: directory, WS_STUDIO_WORKSPACE: directory } }))
    return client
  }
  const call = (client, store, ...operations) => client.callTool({ name: 'wechat_studio_storage', arguments: { store, operations } })
  let first, second
  try {
    first = await connect()
    const { tools } = await first.listTools()
    assert.deepEqual(tools.find(tool => tool.name === 'wechat_studio_storage')._meta.ui.visibility, ['app'])
    const doc = { id: 'docs', activeId: 'single', items: [{ id: 'single', text: '![插画](wsimg://stored)' }], revision: 0 }
    assert.deepEqual((await call(first, 'state', { type: 'put', row: doc })).structuredContent.values, [1])
    const image = { id: 'stored', dataUrl: 'data:image/png;base64,aW1hZ2U=' }
    await call(first, 'images', { type: 'put', row: image })
    const instruction = { id: 'single/1', role: 'user', content: '改成淡蓝纸纹' }
    const reply = { id: 'single/2', role: 'assistant', content: '标题改用青色线条' }
    const other = { id: 'single-copy/1', role: 'user', content: '另一篇稿件' }
    await call(first, 'aiMessages', ...[reply, other, instruction].map(row => ({ type: 'put', row })))
    const style = { id: 'style-a', name: '淡蓝纸纹', spec: { palette: { bg: '#EDF4FA' } } }
    await call(first, 'designStyles', { type: 'put', row: style })
    await first.close()
    first = undefined
    second = await connect()
    assert.deepEqual((await call(second, 'images', { type: 'get', id: image.id })).structuredContent.values, [image])
    assert.deepEqual((await call(second, 'aiMessages', { type: 'getAllByPrefix', prefix: 'single/' })).structuredContent.values, [[instruction, reply]])
    assert.deepEqual((await call(second, 'designStyles', { type: 'getAll' })).structuredContent.values, [[style]])
    assert.deepEqual((await call(second, 'state', { type: 'get', id: doc.id })).structuredContent.values, [{ ...doc, revision: 1 }])
    const stale = await call(second, 'state', { type: 'put', row: { ...doc, items: [], removedDrafts: ['single'] } })
    assert.equal(stale.structuredContent.code, 'storage-conflict')
    assert.deepEqual((await call(second, 'state', { type: 'get', id: doc.id })).structuredContent.values, [{ ...doc, revision: 1 }])
    assert.deepEqual((await call(second, 'aiMessages', { type: 'getAllByPrefix', prefix: 'single/' })).structuredContent.values, [[instruction, reply]])
    await call(second, 'ledger', { type: 'put', row: { id: 'ledger-one', docId: 'single' } }, { type: 'put', row: { id: 'ledger-two', docId: 'single-copy' } })
    const removed = await call(second, 'state', { type: 'put', row: { ...doc, items: [], revision: 1, removedDrafts: ['single'] } })
    assert.deepEqual(removed.structuredContent.values, [2])
    assert.deepEqual((await call(second, 'aiMessages', { type: 'getAll' })).structuredContent.values, [[other]])
    assert.deepEqual((await call(second, 'ledger', { type: 'getAll' })).structuredContent.values, [[{ id: 'ledger-two', docId: 'single-copy' }]])
  } finally {
    await first?.close()
    await second?.close()
    await rm(directory, { force: true, recursive: true })
  }
})

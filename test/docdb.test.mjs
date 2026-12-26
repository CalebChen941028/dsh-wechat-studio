import test from 'node:test'
import assert from 'node:assert/strict'

import { indexedDB as fakeIndexedDB, IDBKeyRange } from 'fake-indexeddb'

globalThis.indexedDB = fakeIndexedDB
globalThis.IDBKeyRange = IDBKeyRange

const { saveDocsToDb, loadDocsFromDb, saveSnapshot, listSnapshots, clearSnapshots, appendLedgerEvent, listLedgerEvents, saveSnippet, listSnippets, deleteSnippet, appendStyleEvent, listStyleEvents, clearStyleEvents, createAiMessage, listAiMessages, saveAiMessage } = await import('../src/docdb.mjs')

test('saveDocsToDb / loadDocsFromDb 保留顺序与长正文', async () => {
  const longText = '长文正文。'.repeat(12000)
  const docs = [
    { id: 'doc-a', text: longText, meta: { title: 'A' }, design: {}, updatedAt: 1 },
    { id: 'doc-b', text: '# B', meta: { title: 'B' }, design: {}, updatedAt: 2 },
  ]
  assert.equal(await saveDocsToDb(docs), true)
  const loaded = await loadDocsFromDb()
  assert.ok(Array.isArray(loaded))
  assert.deepEqual(loaded.map(doc => doc.id), ['doc-a', 'doc-b'])
  assert.equal(loaded[0].text.length, longText.length)
  assert.equal(loaded[1].meta.title, 'B')

  const updated = [{ ...docs[1], text: '# B 的微信校样', meta: { title: 'B', draftMediaId: 'saved-draft' } }, docs[0]]
  assert.equal(await saveDocsToDb(updated, 'doc-b'), true)
  assert.deepEqual(await loadDocsFromDb(), updated)
})

test('saveDocsToDb 拒绝非数组输入', async () => {
  assert.equal(await saveDocsToDb(null), false)
  assert.equal(await saveDocsToDb({ id: 'x' }), false)
})

test('对话按稿件读取，同毫秒内的消息按创建顺序排列', async () => {
  const instruction = createAiMessage('draft-a', { role: 'user', content: '背景用淡蓝纸纹' })
  const reply = createAiMessage('draft-a', { role: 'assistant', content: '已改为淡蓝纸纹' })
  const other = createAiMessage('draft-a1', { role: 'user', content: '另一篇稿件的排版要求' })
  assert.equal(await saveAiMessage(reply), true)
  await Promise.all([saveAiMessage(other), saveAiMessage(instruction)])
  assert.deepEqual(await listAiMessages('draft-a'), [instruction, reply])
  assert.deepEqual(await listAiMessages('draft-a1'), [other])
})


test('saveSnapshot / listSnapshots / clearSnapshots 按文档保存版本', async () => {
  await saveSnapshot({ docId: 'doc-a', text: '第一版', reason: 'manual' })
  await new Promise(resolve => setTimeout(resolve, 5))
  await saveSnapshot({ docId: 'doc-a', text: '第二版', reason: 'before-ai' })
  await saveSnapshot({ docId: 'doc-b', text: '别的文档', reason: 'manual' })
  const list = await listSnapshots('doc-a')
  assert.equal(list.length, 2)
  assert.equal(list[0].text, '第二版')
  assert.equal(list[0].reason, 'before-ai')
  await clearSnapshots('doc-a')
  assert.deepEqual(await listSnapshots('doc-a'), [])
  assert.equal((await listSnapshots('doc-b')).length, 1)
})


test('appendLedgerEvent / listLedgerEvents 保留发布事件', async () => {
  await appendLedgerEvent({ docId: 'doc-a', type: 'draft', text: '第一版', mediaId: 'M1', title: '标题' })
  await new Promise(resolve => setTimeout(resolve, 5))
  await appendLedgerEvent({ docId: 'doc-a', type: 'published', text: '第二版', publishId: 'P1', title: '标题2' })
  await appendLedgerEvent({ docId: 'doc-b', type: 'draft', text: '别的文档' })
  const list = await listLedgerEvents('doc-a')
  assert.equal(list.length, 2)
  assert.equal(list[0].type, 'published')
  assert.equal(list[0].publishId, 'P1')
  assert.equal(list[0].text, '第二版')
})


test('snippet 增删查', async () => {
  const snippet = { id: 'snip-1', name: '作者简介', text: '{{author}} 是一名写作者。' }
  assert.equal(await saveSnippet(snippet), true)
  const list = await listSnippets()
  assert.equal(list.length, 1)
  assert.equal(list[0].name, '作者简介')
  assert.equal(await deleteSnippet('snip-1'), true)
  assert.deepEqual(await listSnippets(), [])
})


test('style memory 记录采用与放弃', async () => {
  await appendStyleEvent({ docId: 'doc-a', type: 'accepted', instruction: '标题改短', stylePreset: 'concise' })
  await new Promise(resolve => setTimeout(resolve, 5))
  await appendStyleEvent({ docId: 'doc-a', type: 'discarded', instruction: '改口语', stylePreset: 'spoken' })
  const list = await listStyleEvents()
  assert.equal(list.length, 2)
  assert.equal(list[0].type, 'discarded')
  await clearStyleEvents()
  assert.deepEqual(await listStyleEvents(), [])
})

test('删除本地稿件时同时清理该稿的版本、校样和对话', async () => {
  const deleted = { id: 'remove-a', text: '本地试稿' }
  const survivor = { id: 'remove-a1', text: '另一篇本地试稿' }
  assert.equal(await saveDocsToDb([deleted, survivor], deleted.id), true)
  for (const doc of [deleted, survivor]) {
    const docId = doc.id
    await saveSnapshot({ docId, text: doc.text })
    await appendLedgerEvent({ docId, text: doc.text })
    await appendStyleEvent({ docId, instruction: doc.text })
    await saveAiMessage(createAiMessage(docId, { role: 'user', content: doc.text }))
  }
  assert.equal(await saveDocsToDb([deleted, survivor], deleted.id, [deleted.id]), false)
  assert.equal((await listAiMessages(deleted.id)).length, 1)
  assert.equal(await saveDocsToDb([survivor], survivor.id, [deleted.id]), true)
  assert.deepEqual(await loadDocsFromDb(), [survivor])
  for (const list of [listAiMessages, listSnapshots, listLedgerEvents]) {
    assert.deepEqual(await list(deleted.id), [])
    assert.equal((await list(survivor.id)).length, 1)
  }
  assert.deepEqual((await listStyleEvents()).map(item => item.docId), [survivor.id])
})

test('新稿默认只持久化编辑规范，删除默认不影响草稿或已有规范', async () => {
  const { saveDefaultGuide, loadDefaultGuide } = await import('../src/docdb.mjs')
  const docs = await loadDocsFromDb()
  assert.equal(await saveDefaultGuide({ tone: 'professional', preferredWords: ['抽动障碍', '抽动障碍'],
    bannedWords: ['根治'], requireCaptions: true, maxParagraphChars: 110, title: '私有标题', history: ['不共享'] }), true)
  assert.deepEqual(await loadDefaultGuide(), { tone: 'professional', preferredWords: ['抽动障碍'],
    bannedWords: ['根治'], requireCaptions: true, maxParagraphChars: 110 })
  assert.equal(await saveDefaultGuide(null), true)
  assert.equal(await loadDefaultGuide(), null)
  assert.deepEqual(await loadDocsFromDb(), docs)
})

test('采用记录按稿件过滤后再截取，清空一篇不影响其他稿件', async () => {
  await appendStyleEvent({ docId: 'a', instruction: '只改甲' })
  await appendStyleEvent({ docId: 'b', instruction: '只改乙' })
  assert.deepEqual((await listStyleEvents(1, 'b')).map(e => e.instruction), ['只改乙'])
  await clearStyleEvents('b')
  assert.deepEqual(await listStyleEvents(1, 'b'), [])
  assert.equal((await listStyleEvents(1, 'a'))[0].instruction, '只改甲')
})

test('按模型和任务区分采用情况，未完整采用的建议不保存指令', async () => {
  const { summarizeStyleEvents } = await import('../src/docdb.mjs')
  const docId = 'decision-test'
  for (const type of ['accepted', 'partial', 'discarded']) {
    assert.equal(await appendStyleEvent({ docId, type, model: 'A', task: 'rewrite', instruction: '仅本稿' }), true)
  }
  const rows = await listStyleEvents(30, docId)
  assert.deepEqual(rows.filter(x => x.instruction).map(x => x.type), ['accepted'])
  assert.deepEqual(summarizeStyleEvents(rows), [{ model: 'A', task: 'rewrite', accepted: 1, partial: 1, discarded: 1 }])
  assert.equal(summarizeStyleEvents([...rows, { model: 'A', task: 'layout', type: 'accepted' },
    { model: 'B', task: 'layout', type: 'accepted' }, { type: 'accepted' }]).length, 4)
})

test('语气推荐按其他稿件最近一次改写决定投票，撤回偏好和并列不推荐', async () => {
  const { suggestRewritePreset } = await import('../src/docdb.mjs')
  const vote = (docId, stylePreset = 'spoken', type = 'accepted') => ({ docId, stylePreset, type, task: 'rewrite', instruction: '不得返回' })
  const a = [vote('a'), vote('a'), vote('b'), vote('c', 'shorter'), vote('d', 'spoken', 'partial')]
  assert.deepEqual(suggestRewritePreset(a, 'draft'), { preset: 'spoken', count: 2 })
  assert.equal(suggestRewritePreset(a, 'a'), null)
  assert.equal(suggestRewritePreset([vote('b', '', 'discarded'), ...a], 'draft'), null)
  assert.equal(suggestRewritePreset([vote('e', 'shorter'), ...a], 'draft'), null)
})

test('账号资料隔离读取与删除，不带入其他草稿数据', async () => {
  const { saveAccountAsset, removeAccountAsset, listAccountAssets } = await import('../src/docdb.mjs')
  const a = await saveAccountAsset('channel', { name: '来源', note: '文献索引', text: '不要保存' })
  const b = await saveAccountAsset('channel2', { name: '风格', preset: { spec: { name: '稿件' } }, guide: { tone: 'spoken', author: '不要保存' } })
  assert.deepEqual((await listAccountAssets('channel')).map(row => row.id), [a.id])
  assert.equal(await removeAccountAsset('channel', b.id), false)
  assert.ok(!JSON.stringify([a,b]).includes('不要保存'))
  assert.equal((await listAccountAssets('channel2'))[0].guide.tone, 'spoken')
  assert.equal(await removeAccountAsset('channel', a.id), true)
  assert.deepEqual(await listAccountAssets('channel'), [])
  await assert.rejects(listAccountAssets(''))
})

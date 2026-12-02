import test from 'node:test'
import assert from 'node:assert/strict'
import { IDBFactory } from 'fake-indexeddb'

globalThis.indexedDB = new IDBFactory()
const { materializeImage, listImages, deleteImage, expandImageRefs, pruneImages } = await import('../src/images.mjs')
const { saveDocsToDb, saveSnapshot, appendLedgerEvent, saveSnippet, readRetainedImageTexts } = await import('../src/docdb.mjs')

test('素材库可以列出和删除已存图片', async () => {
  const ref = await materializeImage('data:image/png;base64,AAAA', { kind: 'library' })
  assert.match(ref, /^wsimg:\/\//)
  const list = await listImages()
  assert.equal(list.length, 1)
  assert.equal(list[0].kind, 'library')
  assert.equal(await deleteImage(list[0].id), true)
  assert.deepEqual(await listImages(), [])
})

test('素材清理保护历史快照、发布账本、片段、当前稿和手动上传的图库', async () => {
  const image = 'data:image/png;base64,AAAA'
  const [draft, snapshot, ledger, snippet, library, orphan] = await Promise.all(
    ['draft', 'snapshot', 'ledger', 'snippet', 'library', 'orphan'].map(kind => materializeImage(image, { kind })),
  )
  await saveDocsToDb([{ id: 'draft', text: `![已保存](${draft})` }])
  await saveSnapshot({ docId: 'deleted', text: `![快照](${snapshot})` })
  await appendLedgerEvent({ docId: 'draft', text: `![已发布](${ledger})` })
  await saveSnippet({ id: 'snip', name: '片段', text: `![片段](${snippet})` })
  const references = await readRetainedImageTexts()
  assert.equal(await pruneImages(references, { olderThan: 0 }), 0)
  assert.equal(await pruneImages(references), 1)
  assert.deepEqual([draft, snapshot, ledger, snippet, library].map(expandImageRefs), Array(5).fill(image))
  assert.equal(expandImageRefs(orphan), orphan)
})

/**
 * Document body persistence (IndexedDB).
 *
 * localStorage keeps preferences and small UI state; draft bodies live here so
 * long articles and many drafts do not hit the ~5 MB localStorage quota.
 * Falls back to the caller's localStorage path when IndexedDB is unavailable.
 */

import { normalizeStyleGuide } from './engine.mjs'
import { hasStudioStorage, withStudioStorage } from './studio-storage.mjs'

const DOC_DB_NAME = 'dsh-wechat-studio-docs'
const DOC_STORE_NAME = 'state'
const DOC_SNAPSHOT_STORE = 'snapshots'
const DOC_LEDGER_STORE = 'ledger'
const DOC_SNIPPET_STORE = 'snippets'
const DOC_STYLE_STORE = 'styleEvents'
const DOC_CHAT_STORE = 'aiMessages'
const DOC_DESIGN_STYLE_STORE = 'designStyles'
const DOC_AUDIT_STORE = 'auditSheets'
const DOC_ROW_ID = 'docs'
const DRAFT_HISTORY_STORES = [DOC_SNAPSHOT_STORE, DOC_LEDGER_STORE, DOC_STYLE_STORE, DOC_CHAT_STORE, DOC_AUDIT_STORE]

let docDbPromise
let studioDocRevision
let studioActiveId = ''
let docStateUpdatedAt = 0
let studioDocWrite = Promise.resolve()

function hasDocIndexedDb() {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null
  } catch {
    return false
  }
}

function openDocDb() {
  if (docDbPromise !== undefined) return docDbPromise
  docDbPromise = new Promise((resolve) => {
    if (!hasDocIndexedDb()) { resolve(null); return }
    let request
    try { request = indexedDB.open(DOC_DB_NAME, 7) } catch { resolve(null); return }
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(DOC_STORE_NAME)) db.createObjectStore(DOC_STORE_NAME, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(DOC_SNAPSHOT_STORE)) db.createObjectStore(DOC_SNAPSHOT_STORE, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(DOC_LEDGER_STORE)) db.createObjectStore(DOC_LEDGER_STORE, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(DOC_SNIPPET_STORE)) db.createObjectStore(DOC_SNIPPET_STORE, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(DOC_STYLE_STORE)) db.createObjectStore(DOC_STYLE_STORE, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(DOC_CHAT_STORE)) db.createObjectStore(DOC_CHAT_STORE, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(DOC_DESIGN_STYLE_STORE)) db.createObjectStore(DOC_DESIGN_STYLE_STORE, { keyPath: 'id' })
      if (!db.objectStoreNames.contains(DOC_AUDIT_STORE)) db.createObjectStore(DOC_AUDIT_STORE, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => resolve(null)
    request.onblocked = () => resolve(null)
  })
  return docDbPromise
}

function withLocalDocStore(mode, run, storeName = DOC_STORE_NAME) {
  return openDocDb().then(db => {
    if (db === null) return null
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(storeName, mode)
        const request = run(tx.objectStore(storeName))
        let result = null
        if (request !== undefined && request !== null) {
          request.onsuccess = () => { result = request.result }
          request.onerror = () => { result = null }
        }
        tx.oncomplete = () => resolve(result)
        tx.onerror = tx.onabort = () => resolve(null)
      } catch {
        resolve(null)
      }
    })
  }).catch(() => null)
}

function withDocStore(mode, run, storeName = DOC_STORE_NAME) {
  if (hasStudioStorage()) return withStudioStorage(storeName, run).catch(() => null)
  return withLocalDocStore(mode, run, storeName)
}

export function studioDocLocation() {
  return { activeId: studioActiveId, exists: studioDocRevision > 0, updatedAt: docStateUpdatedAt }
}

/** Load stored drafts; null when IndexedDB is unavailable or empty. */
export async function loadDocsFromDb() {
  const hosted = hasStudioStorage()
  if (hosted) await studioDocWrite
  let row = await withDocStore('readonly', store => store.get(DOC_ROW_ID))
  if (hosted && row !== null) {
    studioDocRevision = row?.revision ?? 0
    if (row === undefined) row = await withLocalDocStore('readonly', store => store.get(DOC_ROW_ID))
  }
  studioActiveId = row?.activeId ?? ''
  docStateUpdatedAt = Number(row?.updatedAt) || 0
  if (!Array.isArray(row?.items)) return null
  const items = row.items.filter(entry => entry && typeof entry.id === 'string' && typeof entry.text === 'string')
  return items.length === 0 ? null : items
}

async function saveLocalDraftDeletion(row, removedDrafts) {
  const db = await openDocDb()
  if (db === null) return false
  return new Promise(resolve => {
    const tx = db.transaction([DOC_STORE_NAME, ...DRAFT_HISTORY_STORES], 'readwrite')
    tx.oncomplete = () => resolve(true)
    tx.onabort = tx.onerror = () => resolve(false)
    tx.objectStore(DOC_STORE_NAME).put(row)
    const removed = new Set(removedDrafts)
    for (const name of DRAFT_HISTORY_STORES) {
      const cursor = tx.objectStore(name).openCursor()
      cursor.onsuccess = () => {
        const entry = cursor.result
        if (entry === null) return
        const id = name === DOC_CHAT_STORE ? String(entry.key).split('/', 1)[0] : entry.value?.docId
        if (removed.has(id)) entry.delete()
        entry.continue()
      }
    }
  }).catch(() => false)
}

/** Commit a draft and its related history deletion in one storage transaction. */
export async function saveDocsToDb(items, activeId, removedDrafts = []) {
  if (!Array.isArray(items) || removedDrafts.some(id => typeof id !== 'string' || items.some(item => item?.id === id))) return false
  const row = { id: DOC_ROW_ID, items, activeId, updatedAt: Date.now() }
  if (hasStudioStorage()) {
    const write = studioDocWrite.then(async () => {
      if (studioDocRevision === undefined) return false
      const next = await withDocStore('readwrite', store => store.put({ ...row, revision: studioDocRevision, ...(removedDrafts.length ? { removedDrafts } : {}) }))
      if (!Number.isSafeInteger(next)) return false
      studioDocRevision = next
      studioActiveId = activeId ?? ''
      return true
    })
    studioDocWrite = write
    return write
  }
  if (removedDrafts.length > 0) return saveLocalDraftDeletion(row, removedDrafts)
  const result = await withDocStore('readwrite', store => store.put(row))
  return result !== null && result !== undefined
}

// This preference is independent of the revisioned draft row. Persist only
// the normalized editorial fields, never the draft, prompt history or account.
const DEFAULT_GUIDE_ROW = 'defaultEditorialGuide'
export async function loadDefaultGuide() {
  const row = await withDocStore('readonly', store => store.get(DEFAULT_GUIDE_ROW))
  return row?.guide ? normalizeStyleGuide(row.guide) : null
}

export async function saveDefaultGuide(value) {
  const guide = value === null ? null : normalizeStyleGuide(value)
  const result = await withDocStore('readwrite', store => {
    if (guide) return store.put({ id: DEFAULT_GUIDE_ROW, guide })
    store.delete(DEFAULT_GUIDE_ROW)
    return store.count()
  })
  return result !== null && result !== undefined
}

/** Remove the stored draft array (not used by normal flows). */
export async function clearDocsDb() {
  await withDocStore('readwrite', store => store.delete(DOC_ROW_ID))
}

let aiMessageSequence = 0

export function createAiMessage(docId, message) {
  const time = Date.now().toString(36).padStart(9, '0')
  const sequence = (aiMessageSequence++).toString(36).padStart(5, '0')
  const nonce = Math.random().toString(36).slice(2, 9)
  return { ...message, id: `${docId}/${time}-${sequence}-${nonce}` }
}

export async function listAiMessages(docId) {
  const prefix = `${docId}/`
  const rows = await withDocStore('readonly', store => hasStudioStorage()
    ? store.getAllByPrefix(prefix)
    : store.getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`)), DOC_CHAT_STORE)
  return Array.isArray(rows) ? rows : null
}

export async function saveAiMessage(message) {
  return Boolean(await withDocStore('readwrite', store => store.put(message), DOC_CHAT_STORE))
}

function validAuditSheet(sheet) {
  return typeof sheet?.frameId === 'string' && /^[0-9a-f]{32}$/.test(sheet.frameId)
    && ['first', 'second'].includes(sheet.slot) && /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/.test(sheet.code)
    && typeof sheet.dataUrl === 'string' && sheet.dataUrl.length <= 1_400_023
    && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(sheet.dataUrl)
}

export async function saveAuditSheet(docId, sheet) {
  if (!validAuditSheet(sheet)) return false
  const row = { ...sheet, id: `${docId}/${sheet.slot}`, docId }
  return Boolean(await withDocStore('readwrite', store => store.put(row), DOC_AUDIT_STORE))
}

export async function readAuditSheet(docId, reference) {
  if (!reference?.frameId || !['first', 'second'].includes(reference.slot)) return null
  const row = await withDocStore('readonly', store => store.get(`${docId}/${reference.slot}`), DOC_AUDIT_STORE)
  return row?.docId === docId && row.frameId === reference.frameId && validAuditSheet(row)
    ? { frameId: row.frameId, slot: row.slot, code: row.code, dataUrl: row.dataUrl } : null
}

export async function listDesignStyles() {
  const rows = await withDocStore('readonly', store => store.getAll(), DOC_DESIGN_STYLE_STORE)
  return Array.isArray(rows) ? rows.sort((a, b) => b.createdAt - a.createdAt) : null
}

export async function saveDesignStyle(style) {
  return Boolean(await withDocStore('readwrite', store => store.put(style), DOC_DESIGN_STYLE_STORE))
}

export async function deleteDesignStyle(id) {
  return (await withDocStore('readwrite', store => store.delete(id), DOC_DESIGN_STYLE_STORE)) !== null
}

/** Markdown that can still be opened or restored, including in another tab. */
export async function readRetainedImageTexts() {
  const [current, snapshots, ledger, snippets] = await Promise.all([
    withDocStore('readonly', store => store.get(DOC_ROW_ID)),
    withDocStore('readonly', store => store.getAll(), DOC_SNAPSHOT_STORE),
    withDocStore('readonly', store => store.getAll(), DOC_LEDGER_STORE),
    withDocStore('readonly', store => store.getAll(), DOC_SNIPPET_STORE),
  ])
  // When any store could not be read, a reference might still exist there.
  if ((current !== undefined && !Array.isArray(current?.items)) || ![snapshots, ledger, snippets].every(Array.isArray)) return null
  return [...(current?.items ?? []), ...snapshots, ...ledger, ...snippets]
    .map(item => item?.text).filter(value => typeof value === 'string')
}


/** Save one version snapshot for a document; keeps the newest 20 per doc. */
export async function saveSnapshot(snapshot) {
  if (snapshot === null || typeof snapshot !== 'object' || typeof snapshot.docId !== 'string') return false
  const entry = {
    id: `snap-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    docId: snapshot.docId,
    createdAt: Date.now(),
    reason: typeof snapshot.reason === 'string' ? snapshot.reason : 'manual',
    text: typeof snapshot.text === 'string' ? snapshot.text : '',
    design: snapshot.design ?? {},
    meta: snapshot.meta ?? {},
  }
  const saved = await withDocStore('readwrite', store => store.put(entry), DOC_SNAPSHOT_STORE)
  if (saved === null || saved === undefined) return false
  const all = await withDocStore('readonly', store => store.getAll(), DOC_SNAPSHOT_STORE)
  if (Array.isArray(all)) {
    const mine = all.filter(item => item.docId === entry.docId).sort((a, b) => b.createdAt - a.createdAt)
    const stale = mine.slice(20)
    if (stale.length > 0) {
      await withDocStore('readwrite', store => {
        for (const item of stale) store.delete(item.id)
      }, DOC_SNAPSHOT_STORE)
    }
  }
  return true
}

/** List recent snapshots for one document, newest first. */
export async function listSnapshots(docId, limit = 8) {
  const all = await withDocStore('readonly', store => store.getAll(), DOC_SNAPSHOT_STORE)
  if (!Array.isArray(all)) return []
  return all
    .filter(item => item.docId === docId)
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit)
}

/** Delete all snapshots for one document. */
export async function clearSnapshots(docId) {
  const all = await withDocStore('readonly', store => store.getAll(), DOC_SNAPSHOT_STORE)
  if (!Array.isArray(all)) return
  await withDocStore('readwrite', store => {
    for (const item of all) if (item.docId === docId) store.delete(item.id)
  }, DOC_SNAPSHOT_STORE)
}


/** Append one publish-ledger event; keeps the newest 40 per document. */
export async function appendLedgerEvent(event) {
  if (event === null || typeof event !== 'object' || typeof event.docId !== 'string') return false
  const entry = {
    id: `ledger-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    docId: event.docId,
    type: typeof event.type === 'string' ? event.type : 'draft',
    at: Date.now(),
    title: typeof event.title === 'string' ? event.title : '',
    theme: typeof event.theme === 'string' ? event.theme : '',
    mediaId: typeof event.mediaId === 'string' ? event.mediaId : '',
    publishId: typeof event.publishId === 'string' ? event.publishId : '',
    status: typeof event.status === 'string' ? event.status : '',
    count: Number(event.count) || 0,
    text: typeof event.text === 'string' ? event.text : '',
    design: event.design ?? {},
    meta: event.meta ?? {},
    ...(event.proof?.version === 1 && typeof event.targetAccount === 'string' ? { proof: event.proof, targetAccount: event.targetAccount,
      ...(typeof event.accountScope === 'string' ? { accountScope: event.accountScope } : {}) } : {}),
  }
  const saved = await withDocStore('readwrite', store => store.put(entry), DOC_LEDGER_STORE)
  if (saved === null || saved === undefined) return false
  const all = await withDocStore('readonly', store => store.getAll(), DOC_LEDGER_STORE)
  if (Array.isArray(all)) {
    const mine = all.filter(item => item.docId === entry.docId).sort((a, b) => b.at - a.at)
    const stale = mine.slice(40)
    if (stale.length > 0) {
      await withDocStore('readwrite', store => {
        for (const item of stale) store.delete(item.id)
      }, DOC_LEDGER_STORE)
    }
  }
  return entry.id
}

export async function rememberDraftFingerprint(id, fingerprint) {
  if (typeof id !== 'string' || id === '') return false
  const event = await withDocStore('readonly', store => store.get(id), DOC_LEDGER_STORE)
  if (!event?.proof || event.remoteFingerprint) return false
  return Boolean(await withDocStore('readwrite', store => store.put({ ...event, remoteFingerprint: fingerprint }), DOC_LEDGER_STORE))
}

/** List recent ledger events for one document, newest first. */
export async function listLedgerEvents(docId, limit = 20) {
  const all = await withDocStore('readonly', store => store.getAll(), DOC_LEDGER_STORE)
  if (!Array.isArray(all)) return []
  return all.filter(item => item.docId === docId).sort((a, b) => b.at - a.at).slice(0, limit)
}


/** Save a reusable snippet. */
export async function saveSnippet(snippet) {
  if (snippet === null || typeof snippet !== 'object' || typeof snippet.name !== 'string' || typeof snippet.text !== 'string') return false
  const id = typeof snippet.id === 'string' && snippet.id !== '' ? snippet.id : `snippet-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  const now = Date.now()
  const entry = { id, name: snippet.name.trim().slice(0, 60), text: snippet.text, createdAt: Number(snippet.createdAt) || now, updatedAt: now }
  const saved = await withDocStore('readwrite', store => store.put(entry), DOC_SNIPPET_STORE)
  return saved !== null && saved !== undefined
}

/** List saved snippets, newest first. */
export async function listSnippets() {
  const all = await withDocStore('readonly', store => store.getAll(), DOC_SNIPPET_STORE)
  if (!Array.isArray(all)) return []
  return all.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Delete one snippet. */
export async function deleteSnippet(id) {
  const deleted = await withDocStore('readwrite', store => store.delete(id), DOC_SNIPPET_STORE)
  return deleted !== null
}


/** Group decisions by the reported model and task, without returning instructions. */
export function summarizeStyleEvents(events) {
  const rows = new Map()
  for (const event of events) {
    if (!['accepted', 'partial', 'discarded'].includes(event.type)) continue
    const model = event.model || ''
    const task = event.task || ''
    const key = JSON.stringify([model, task])
    if (!rows.has(key)) rows.set(key, { model, task, accepted: 0, partial: 0, discarded: 0 })
    rows.get(key)[event.type]++
  }
  return [...rows.values()]
}

/** Only fully accepted instructions are eligible for later model prompts. */
export async function appendStyleEvent(event) {
  if (event === null || typeof event !== 'object') return false
  const type = event.type ?? 'accepted'
  if (!['accepted', 'partial', 'discarded'].includes(type)) return false
  const entry = {
    id: `style-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    docId: typeof event.docId === 'string' ? event.docId : '',
    type,
    model: typeof event.model === 'string' ? event.model.trim().slice(0, 160) : '',
    task: ['layout', 'rewrite', 'mixed'].includes(event.task) ? event.task : '',
    instruction: type === 'accepted' && typeof event.instruction === 'string' ? event.instruction.slice(0, 300) : '',
    stylePreset: typeof event.stylePreset === 'string' ? event.stylePreset : '',
    scope: typeof event.scope === 'string' ? event.scope : '',
    at: Date.now(),
  }
  const saved = await withDocStore('readwrite', store => store.put(entry), DOC_STYLE_STORE)
  if (saved === null || saved === undefined) return false
  const all = await withDocStore('readonly', store => store.getAll(), DOC_STYLE_STORE)
  if (Array.isArray(all)) {
    const stale = all.sort((a, b) => b.at - a.at).slice(60)
    if (stale.length > 0) await withDocStore('readwrite', store => { for (const item of stale) store.delete(item.id) }, DOC_STYLE_STORE)
  }
  return true
}

/** List recent style-memory events, newest first. */
export async function listStyleEvents(limit = 30, docId) {
  const all = await withDocStore('readonly', store => store.getAll(), DOC_STYLE_STORE)
  if (!Array.isArray(all)) return []
  return all.filter(item => docId === undefined || item.docId === docId).sort((a, b) => b.at - a.at).slice(0, limit)
}

/** Clear style memory. */
export async function clearStyleEvents(docId) {
  const events = docId === undefined ? null : await listStyleEvents(Infinity, docId)
  return withDocStore('readwrite', store => {
    if (events === null) store.clear()
    else for (const event of events) store.delete(event.id)
    return store.count()
  }, DOC_STYLE_STORE)
}

// One vote per other draft: the most recent explicit rewrite decision wins.
// No titles, prompts or article content cross into the recommendation.
export function suggestRewritePreset(events, currentId) {
  const seen = new Set([currentId])
  const votes = new Map()
  for (const item of events) {
    if (!item.docId || seen.has(item.docId) || item.task !== 'rewrite') continue
    seen.add(item.docId)
    if (item.type !== 'accepted' || !['concise', 'spoken', 'shorter'].includes(item.stylePreset)) continue
    votes.set(item.stylePreset, (votes.get(item.stylePreset) ?? 0) + 1)
  }
  const [best, second] = [...votes].sort((a, b) => b[1] - a[1])
  if (!best || best[1] < 2 || best[1] === second?.[1]) return null
  return { preset: best[0], count: best[1] }
}

// Account-specific assets live outside the shared snippets, document and brand-export rows.
function assetPrefix(scope) {
  if (typeof scope !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(scope)) throw new Error('invalid-account-scope')
  return 'assets/' + scope + '/'
}

export async function listAccountAssets(scope) {
  const prefix = assetPrefix(scope)
  const rows = await withDocStore('readonly', store => hasStudioStorage()
    ? store.getAllByPrefix(prefix)
    : store.getAll(IDBKeyRange.bound(prefix, prefix + '\uffff')))
  if (!Array.isArray(rows)) return null
  return rows.filter(item => typeof item?.id === 'string' && item.id.startsWith(prefix) && typeof item.name === 'string')
    .sort((a, b) => b.createdAt - a.createdAt)
}

export async function saveAccountAsset(scope, { name, note, preset, guide }) {
  const prefix = assetPrefix(scope)
  if (typeof name !== 'string' || !name.trim()) return null
  const id = prefix + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
  const row = { id, name: name.trim().slice(0, 48), createdAt: Date.now() }
  if (preset?.spec) {
    row.preset = { name: row.name, spec: preset.spec, gaps: preset.gaps }
    row.guide = normalizeStyleGuide(guide)
  } else {
    if (typeof note !== 'string' || !note.trim() || note.length > 4000) return null
    row.note = note.trim()
  }
  const saved = await withDocStore('readwrite', store => store.put(row))
  return saved === id ? row : null
}

export async function removeAccountAsset(scope, id) {
  if (typeof id !== 'string' || !id.startsWith(assetPrefix(scope))) return false
  const result = await withDocStore('readwrite', store => { store.delete(id); return store.count() })
  return typeof result === 'number'
}

import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const STUDIO_STORES = ['state', 'snapshots', 'ledger', 'snippets', 'styleEvents', 'images', 'aiMessages', 'designStyles', 'auditSheets']

export function createZCodeStorage(dataDir, workspace) {
  let db
  const open = () => {
    if (db !== undefined) return db
    if (!dataDir || !isAbsolute(dataDir)) throw new Error('storage-unavailable')
    mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    const namespace = createHash('sha256').update(workspace || '').digest('hex').slice(0, 24)
    const database = join(dataDir, `studio-${namespace}.sqlite`)
    const connection = new DatabaseSync(database)
    try {
      chmodSync(database, 0o600)
      connection.exec(`PRAGMA busy_timeout = 4000;
        PRAGMA secure_delete = ON;
        CREATE TABLE IF NOT EXISTS entries (
          store TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (store, id)
        );`)
      db = connection
      return db
    } catch (error) {
      connection.close()
      throw error
    }
  }
  return ({ store, operations }) => {
    const connection = open()
    const write = operations.some(({ type }) => type === 'put' || type === 'delete' || type === 'clear')
    const get = id => {
      const row = connection.prepare('SELECT value FROM entries WHERE store = ? AND id = ?').get(store, id)
      return row ? JSON.parse(row.value) : null
    }
    if (write) connection.exec('BEGIN IMMEDIATE')
    try {
      const values = operations.map(operation => {
        switch (operation.type) {
          case 'get': return get(operation.id)
          case 'getAll': return connection.prepare('SELECT value FROM entries WHERE store = ?').all(store).map(row => JSON.parse(row.value))
          case 'getAllByPrefix': return connection.prepare('SELECT value FROM entries WHERE store = ? AND id >= ? AND id < ? ORDER BY id')
            .all(store, operation.prefix, `${operation.prefix}\uffff`).map(row => JSON.parse(row.value))
          case 'count': return connection.prepare('SELECT count(*) AS total FROM entries WHERE store = ?').get(store).total
          case 'delete':
            connection.prepare('DELETE FROM entries WHERE store = ? AND id = ?').run(store, operation.id)
            return null
          case 'clear':
            connection.prepare('DELETE FROM entries WHERE store = ?').run(store)
            return null
          case 'put': {
            const { id } = operation.row
            let row = operation.row
            if (store === 'state' && id === 'docs') {
              const revision = get(id)?.revision ?? 0
              if (row.revision !== revision) throw new Error('storage-conflict')
              const { removedDrafts = [], ...data } = row
              if (!Array.isArray(removedDrafts) || removedDrafts.some(docId => typeof docId !== 'string' || !docId || docId.includes('/')
                || data.items?.some(item => item.id === docId))) throw new Error('storage-operation')
              for (const docId of removedDrafts) {
                const prefix = `${docId}/`
                connection.prepare("DELETE FROM entries WHERE store = 'aiMessages' AND id >= ? AND id < ?").run(prefix, `${prefix}\uffff`)
                connection.prepare("DELETE FROM entries WHERE store IN ('snapshots', 'ledger', 'styleEvents', 'auditSheets') AND json_extract(value, '$.docId') = ?").run(docId)
              }
              row = { ...data, revision: revision + 1 }
            }
            const value = JSON.stringify(row)
            if (Buffer.byteLength(value) > 24 * 1024 * 1024) throw new Error('storage-limit')
            connection.prepare('INSERT OR REPLACE INTO entries (store, id, value) VALUES (?, ?, ?)').run(store, id, value)
            return store === 'state' && id === 'docs' ? row.revision : id
          }
          default: throw new Error('storage-operation')
        }
      })
      if (write) connection.exec('COMMIT')
      return values
    } catch (error) {
      if (write) connection.exec('ROLLBACK')
      throw error
    }
  }
}

/** Use the ZCode plugin data directory when the host supplies a storage bridge. */
export function hasStudioStorage() {
  return typeof globalThis.wechatStudioHost?.storage === 'function'
}

export async function withStudioStorage(store, run) {
  const operations = []
  const record = (type, fields = {}) => operations.push({ type, ...fields }) - 1
  const selected = run({
    get: id => record('get', { id }), getAll: () => record('getAll'), count: () => record('count'),
    getAllByPrefix: prefix => record('getAllByPrefix', { prefix }),
    put: row => record('put', { row }), delete: id => record('delete', { id }), clear: () => record('clear'),
  })
  if (operations.length === 0) return undefined
  const results = await globalThis.wechatStudioHost.storage(store, operations)
  return selected === undefined ? undefined : results[selected] ?? undefined
}

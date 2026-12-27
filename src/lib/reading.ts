export type Position = { source: boolean; preview?: boolean; caret: number; top: number }
type Entry = { key: string; position?: Position }
const storageKey = 'sidelight.reading.v1'
const limit = 80

export function readHistory(): Entry[] {
  try {
    const items = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    return Array.isArray(items) ? items.filter(item => typeof item?.key === 'string').slice(0, limit) : []
  } catch { return [] }
}

export function remember(key: string, position?: Position) {
  if (!key) return
  const list = readHistory()
  const item = list.find(entry => entry.key === key) ?? { key }
  if (position) item.position = position
  const next = position && list.includes(item) ? list : [item, ...list.filter(entry => entry !== item)]
  try { localStorage.setItem(storageKey, JSON.stringify(next.slice(0, limit))) } catch { /* 无存储权限仍可打开 */ }
}

export function clearHistory() {
  try { localStorage.removeItem(storageKey) } catch { /* 存储已禁用 */ }
}

export function byRecency<T extends { path: string }>(files: T[], root: string, current?: string) {
  const list = readHistory()
  const rank = (path: string) => {
    if (path === current) return limit + 1
    const index = root ? list.findIndex(item => item.key === readingKey(root, path)) : -1
    return index < 0 ? limit : index
  }
  return files.map(file => ({ file, rank: rank(file.path) }))
    .sort((a, b) => a.rank - b.rank || a.file.path.localeCompare(b.file.path)).map(({ file }) => file)
}

export function readingKey(root: string, path: string) {
  return root ? JSON.stringify([root, path]) : ''
}

export function positionFor(key: string): Position | undefined {
  const p = readHistory().find(entry => entry.key === key)?.position
  return p && Number.isSafeInteger(p.caret) && p.caret >= 0 && Number.isFinite(p.top) && p.top >= 0 &&
    typeof p.source === 'boolean' ? p : undefined
}

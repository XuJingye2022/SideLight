export type CacheKind = 'draft' | 'annotations'

/** 缓存目录名，固定 .sidelight */
export const CACHE_DIR = '.sidelight'

// kind 对应的子目录
const SUBDIRS: Record<CacheKind, string> = {
  draft: 'drafts',
  annotations: 'annotations',
}

// kind 对应的文件扩展名，草稿是正文，批注是 JSON
const EXTENSIONS: Record<CacheKind, string> = {
  draft: 'md',
  annotations: 'json',
}

// 键里只留这些字符，其余一律换成 -
const UNSAFE_KEY = /[^a-zA-Z0-9\u4e00-\u9fa5_-]/g

// 旧版键的长度上限。
const MAX_KEY_LENGTH = 40

const DEFAULT_KEY = 'untitled'

/** 4 位十六进制哈希（FNV-1a，UTF-8 字节，与宿主 CacheKey 逐字节一致） */
function shortHash(text: string): string {
  const bytes = new TextEncoder().encode(text)
  let hash = 2166136261
  for (let index = 0; index < bytes.length; index += 1) {
    hash ^= bytes[index]
    hash = Math.imul(hash, 16777619)
  }
  return (hash & 0xffff).toString(16).padStart(4, '0')
}

function cleanKey(fileName: string): string {
  const dot = fileName.lastIndexOf('.')
  const body = dot > 0 ? fileName.slice(0, dot) : fileName
  return body
    .replace(UNSAFE_KEY, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/**
 * 把文件名变成缓存键：去扩展名、非法字符换 -、连续 - 合并、首尾 - 去掉。
 * 清洗后 ≤40 字符的键与旧算法逐字节相同（既有草稿/批注不搬家）；
 * 超过 40 字符才取前 36 位 + `-<4 位哈希>`，与宿主 `CacheKey` 逐字节一致。
 */
function previousKey(fileName: string): string {
  const cleaned = cleanKey(fileName)
  if (!cleaned) return DEFAULT_KEY
  if (cleaned.length <= MAX_KEY_LENGTH) return cleaned
  // 与宿主一致：前 36 位（去尾部 -）+ - + 4 位哈希
  const base = cleaned.slice(0, 36).replace(/-+$/g, '')
  return `${base}-${shortHash(cleaned)}`
}

/** 旧算法（40 位截断、不加哈希）：只用于读旧键与迁移 */
export function legacyCacheKey(fileName: string): string {
  const cleaned = cleanKey(fileName)
    .slice(0, MAX_KEY_LENGTH)
    .replace(/-+$/g, '')
  return cleaned || DEFAULT_KEY
}

/** 以完整文件名的 UTF-8 字节算 FNV-1a 64。~ 在旧键中不可能出现。 */
export function cacheKey(fileName: string): string {
  let hash = 14695981039346656037n
  for (const byte of new TextEncoder().encode(fileName)) {
    hash = BigInt.asUintN(64, (hash ^ BigInt(byte)) * 1099511628211n)
  }
  const label = cleanKey(fileName).slice(0, 20) || DEFAULT_KEY
  return `${label}~${hash.toString(16).padStart(16, '0')}`
}

async function readCacheFile(
  parent: FileSystemDirectoryHandle,
  kind: CacheKind,
  key: string,
  fileName?: string | null,
): Promise<File | null> {
  const dir = await findCacheDir(parent, kind)
  if (!dir) return null
  const read = async (candidate: string) => (await dir.getFileHandle(cacheFileName(kind, candidate))).getFile()
  try {
    return await read(key)
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) return null
  }
  if (!fileName || cacheKey(fileName) !== key) return null
  // 旧缓存只读、不搬不删。目录不可枚举、原件缺失、同名异扩展或清洗后有歧义时放弃。
  for (const old of new Set([previousKey(fileName), legacyCacheKey(fileName)])) {
    try {
      const candidate = await read(old)
      try {
        await dir.getFileHandle(`${cacheFileName(kind, key)}.dismissed`)
        return null
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) return null
      }
      let found = false
      for await (const [name, handle] of parent.entries()) {
        if (handle.kind !== 'file') continue
        if (name === fileName) found = true
        else if ([previousKey(name), legacyCacheKey(name)].some((k) => k.toLowerCase() === old.toLowerCase())) {
          return null
        }
      }
      if (found) return candidate
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'NotFoundError')) return null
    }
  }
  return null
}

// 缓存文件名：草稿 .md，批注 .json
function cacheFileName(kind: CacheKind, key: string): string {
  return `${key}.${EXTENSIONS[kind]}`
}

/**
 * 缓存文件的相对路径：草稿是 .sidelight/drafts/<key>.md，批注是 .sidelight/annotations/<key>.json。
 */
export function cachePath(kind: CacheKind, key: string): string {
  return `${CACHE_DIR}/${SUBDIRS[kind]}/${cacheFileName(kind, key)}`
}

/**
 * 在给定目录下取出或创建 .sidelight（以及 kind 子目录）。
 * 失败返回 null，不抛。
 */
export async function ensureCacheDir(
  parent: FileSystemDirectoryHandle,
  kind: CacheKind,
): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await parent.getDirectoryHandle(CACHE_DIR, { create: true })
    return await root.getDirectoryHandle(SUBDIRS[kind], { create: true })
  } catch {
    return null
  }
}

// 读与删都走这里：只取目录，不创建，没有就返回 null
async function findCacheDir(
  parent: FileSystemDirectoryHandle,
  kind: CacheKind,
): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await parent.getDirectoryHandle(CACHE_DIR)
    return await root.getDirectoryHandle(SUBDIRS[kind])
  } catch {
    return null
  }
}

/**
 * 写缓存。成功 true；无权限、配额用尽、目录建不出来都返回 false，不抛。
 */
export async function writeCache(
  parent: FileSystemDirectoryHandle,
  kind: CacheKind,
  key: string,
  text: string,
): Promise<boolean> {
  const dir = await ensureCacheDir(parent, kind)
  if (!dir) return false

  try {
    const file = await dir.getFileHandle(cacheFileName(kind, key), { create: true })
    const writable = await file.createWritable()
    try {
      await writable.write(text)
      await writable.close()
    } catch {
      // 写一半失败时放弃这次写入，免得留下半截缓存
      await writable.abort().catch(() => undefined)
      return false
    }
    return true
  } catch {
    return false
  }
}

/** 唯有传入原始文件名、且归属无歧义时，才回读旧格式。 */
export async function readCache(
  parent: FileSystemDirectoryHandle,
  kind: CacheKind,
  key: string,
  fileName?: string | null,
): Promise<string | null> {
  return (await readCacheText(parent, kind, key, fileName))?.text ?? null
}

export async function readCacheText(
  parent: FileSystemDirectoryHandle,
  kind: CacheKind,
  key: string,
  fileName?: string | null,
): Promise<{ text: string; mtime: number } | null> {
  try {
    const file = await readCacheFile(parent, kind, key, fileName)
    return file ? { text: await file.text(), mtime: file.lastModified } : null
  } catch {
    return null
  }
}

/** 删缓存；文件不存在算成功。 */
export async function removeCache(
  parent: FileSystemDirectoryHandle,
  kind: CacheKind,
  key: string,
  fileName?: string,
): Promise<void> {
  const dir = await findCacheDir(parent, kind)
  if (!dir) return

  try {
    await dir.removeEntry(cacheFileName(kind, key))
  } catch {
    // NotFoundError 说明缓存本来就不在；别的错误也不往上抛
  }
  // 显式丢弃或清空批注后忽略旧缓存，保留原件以便手动找回。
  if (fileName && (await readCacheFile(parent, kind, key, fileName))) {
    await dir.getFileHandle(`${cacheFileName(kind, key)}.dismissed`, { create: true }).catch(() => undefined)
  }
}

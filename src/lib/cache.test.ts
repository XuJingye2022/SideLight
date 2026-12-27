import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CACHE_DIR,
  cacheKey,
  cachePath,
  ensureCacheDir,
  legacyCacheKey,
  readCache,
  removeCache,
  writeCache,
} from './cache.ts'

// ---------- cacheKey ----------

test('缓存键与两端宿主的 UTF-8 FNV-1a 64 向量一致', () => {
  assert.equal(cacheKey('周记.md'), '周记~fea43d6127e26868')
  assert.equal(cacheKey('甲📝.md'), '甲~182fcaa26da94c1c')
  assert.equal(cacheKey('屏幕 截图（2）.markdown'), '屏幕-截图-2~4cd39f347610d9d9')
  assert.equal(cacheKey(`${'中'.repeat(50)}.md`), `${'中'.repeat(20)}~4a47ff268dd508ca`)
})

test('扩展名、大小写、标点、空格、长篇名与清洗后空名均能区分', () => {
  const names = ['周记.md', '周记.markdown', '周记.MD', '周 记.md', '周-记.md', '周--记.md',
    '😸.md', '😹.md', 'A.md', 'a.md', '中'.repeat(100) + '甲.md', '中'.repeat(100) + '乙.md']
  const keys = names.map((name) => cacheKey(name).toLowerCase())
  assert.equal(new Set(keys).size, names.length)
  assert.ok(keys.every((key) => key.length <= 37 && key.includes('~')))
})

// ---------- cachePath ----------

test('草稿路径是 .sidelight/drafts/<key>.md', () => {
  assert.equal(cachePath('draft', '周记'), '.sidelight/drafts/周记.md')
})

test('批注路径是 .sidelight/annotations/<key>.json', () => {
  assert.equal(cachePath('annotations', '周记'), '.sidelight/annotations/周记.json')
})

// ---------- 内存里的假目录句柄 ----------

type FakeFile = {
  text: string
}

type FakeDir = {
  name: string
  dirs: Map<string, FakeDir>
  files: Map<string, FakeFile>
  handle: FileSystemDirectoryHandle
}

function notFound(name: string): DOMException {
  return new DOMException(`找不到 ${name}`, 'NotFoundError')
}

function fakeFileHandle(name: string, file: FakeFile): FileSystemFileHandle {
  const handle = {
    name,
    kind: 'file',
    async getFile(): Promise<File> {
      return { name, text: async () => file.text } as unknown as File
    },
    async createWritable(): Promise<FileSystemWritableFileStream> {
      // 真实句柄也是 close 之后才落盘，这里先放缓冲区
      let buffer = file.text
      return {
        async write(chunk: string) {
          buffer = chunk
        },
        async close() {
          file.text = buffer
        },
        async abort() {
          // 放弃这次写入，原内容不变
        },
      } as unknown as FileSystemWritableFileStream
    },
  }

  return handle as unknown as FileSystemFileHandle
}

function fakeDir(name = ''): FakeDir {
  const dirs = new Map<string, FakeDir>()
  const files = new Map<string, FakeFile>()

  const handle = {
    name,
    kind: 'directory',
    async getDirectoryHandle(child: string, options?: { create?: boolean }): Promise<FileSystemDirectoryHandle> {
      const existing = dirs.get(child)
      if (existing) return existing.handle
      if (!options?.create) throw notFound(child)
      const created = fakeDir(child)
      dirs.set(child, created)
      return created.handle
    },
    async getFileHandle(child: string, options?: { create?: boolean }): Promise<FileSystemFileHandle> {
      let existing = files.get(child)
      if (!existing) {
        if (!options?.create) throw notFound(child)
        existing = { text: '' }
        files.set(child, existing)
      }
      return fakeFileHandle(child, existing)
    },
    async *entries() {
      for (const [name, file] of files) yield [name, fakeFileHandle(name, file)]
    },
    async removeEntry(child: string): Promise<void> {
      if (files.delete(child)) return
      if (dirs.delete(child)) return
      throw notFound(child)
    },
  }

  return { name, dirs, files, handle: handle as unknown as FileSystemDirectoryHandle }
}

// 每次取目录都失败，模拟没有权限
function deniedDir(): FileSystemDirectoryHandle {
  const denied = async (): Promise<never> => {
    throw new DOMException('已拒绝', 'NotAllowedError')
  }

  const handle = {
    getDirectoryHandle: denied,
    getFileHandle: denied,
    removeEntry: denied,
  }

  return handle as unknown as FileSystemDirectoryHandle
}

// 目录能建出来，但写文件时抛配额错误
function quotaDir(): FileSystemDirectoryHandle {
  const kindDir = {
    async getFileHandle(): Promise<FileSystemFileHandle> {
      throw new DOMException('超出配额', 'QuotaExceededError')
    },
  } as unknown as FileSystemDirectoryHandle

  const parent = {
    async getDirectoryHandle(): Promise<FileSystemDirectoryHandle> {
      return kindDir
    },
  }

  return parent as unknown as FileSystemDirectoryHandle
}

// ---------- ensureCacheDir ----------

test('缓存目录建两层并复用', async () => {
  const root = fakeDir('工作区')

  const first = await ensureCacheDir(root.handle, 'draft')
  assert.ok(first)
  assert.equal(first.name, 'drafts')
  assert.equal(root.dirs.get(CACHE_DIR)?.dirs.get('drafts')?.name, 'drafts')

  const second = await ensureCacheDir(root.handle, 'annotations')
  assert.ok(second)
  assert.equal(root.dirs.get(CACHE_DIR)?.dirs.get('annotations')?.name, 'annotations')

  const again = await ensureCacheDir(root.handle, 'draft')
  assert.ok(again)
  assert.equal(again.name, 'drafts')
  // 复用已有的两层目录，不重复创建
  assert.equal(root.dirs.size, 1)
  assert.equal(root.dirs.get(CACHE_DIR)?.dirs.size, 2)
})

test('目录建不出来时 ensureCacheDir 返回 null，不抛', async () => {
  assert.equal(await ensureCacheDir(deniedDir(), 'draft'), null)
})

// ---------- 往返 ----------

test('草稿写入后能读出，文件落在 drafts 子目录', async () => {
  const root = fakeDir('工作区')
  const key = cacheKey('周记.md')

  assert.equal(await writeCache(root.handle, 'draft', key, '# 周记\n\n这周读完了。'), true)

  const file = root.dirs.get(CACHE_DIR)?.dirs.get('drafts')?.files.get(`${key}.md`)
  assert.ok(file)
  assert.equal(file.text, '# 周记\n\n这周读完了。')
  assert.equal(await readCache(root.handle, 'draft', key), '# 周记\n\n这周读完了。')
})

test('批注写入后能读出，文件落在 annotations 子目录且是 .json', async () => {
  const root = fakeDir('工作区')
  const key = cacheKey('周记.md')
  const json = JSON.stringify({ quote: '这周读完了。', note: '删掉量词' })

  assert.equal(await writeCache(root.handle, 'annotations', key, json), true)

  const file = root.dirs.get(CACHE_DIR)?.dirs.get('annotations')?.files.get(`${key}.json`)
  assert.ok(file)
  assert.equal(file.text, json)
  assert.equal(await readCache(root.handle, 'annotations', key), json)
})

test('重复写同一键会覆盖旧内容', async () => {
  const root = fakeDir('工作区')

  assert.equal(await writeCache(root.handle, 'draft', '周记', '第一版'), true)
  assert.equal(await writeCache(root.handle, 'draft', '周记', '第二版'), true)
  assert.equal(await readCache(root.handle, 'draft', '周记'), '第二版')
})

test('目录还不存在时 readCache 返回 null，也不创建目录', async () => {
  const root = fakeDir('工作区')

  assert.equal(await readCache(root.handle, 'draft', '周记'), null)
  assert.equal(root.dirs.size, 0)
})

test('文件不存在时 readCache 返回 null', async () => {
  const root = fakeDir('工作区')
  assert.equal(await writeCache(root.handle, 'draft', '周记', '正文'), true)

  assert.equal(await readCache(root.handle, 'draft', '不存在的键'), null)
})

test('旧缓存只有唯一候选时回读，保留原件且新键优先', async () => {
  const root = fakeDir('工作区')
  const name = '第一章 初稿.md'
  const key = cacheKey(name)
  const old = legacyCacheKey(name)
  root.files.set(name, { text: '磁盘' })
  await writeCache(root.handle, 'draft', old, '旧草稿')
  assert.equal(await readCache(root.handle, 'draft', key, name), '旧草稿')
  root.files.set('第一章-初稿.markdown', { text: '另一篇' })
  assert.equal(await readCache(root.handle, 'draft', key, name), null)
  await writeCache(root.handle, 'draft', key, '本篇的新草稿')
  assert.equal(await readCache(root.handle, 'draft', key, name), '本篇的新草稿')
  assert.equal(await readCache(root.handle, 'draft', old), '旧草稿')
})

test('显式丢弃旧稿后不再提示，保留原件也不遮住新稿', async () => {
  const root = fakeDir('工作区')
  const name = '周记.md'
  const key = cacheKey(name)
  root.files.set(name, { text: '磁盘' })
  await writeCache(root.handle, 'draft', '周记', '旧稿')
  await removeCache(root.handle, 'draft', key, name)
  assert.equal(await readCache(root.handle, 'draft', key, name), null)
  assert.equal(await readCache(root.handle, 'draft', '周记'), '旧稿')
  await writeCache(root.handle, 'draft', key, '新稿')
  assert.equal(await readCache(root.handle, 'draft', key, name), '新稿')
})

test('仅有旧键或缺少原文件时不推断旧缓存归属', async () => {
  const root = fakeDir('工作区')
  await writeCache(root.handle, 'annotations', '周记', '{}')
  assert.equal(await readCache(root.handle, 'annotations', cacheKey('周记.md'), '周记.md'), null)
  assert.equal(await readCache(root.handle, 'annotations', cacheKey('周记.md'), '周记'), null)
})

// ---------- 失败路径 ----------

test('父句柄取目录失败时 writeCache 返回 false', async () => {
  assert.equal(await writeCache(deniedDir(), 'draft', '周记', '正文'), false)
})

test('文件句柄抛配额错误时 writeCache 返回 false', async () => {
  assert.equal(await writeCache(quotaDir(), 'draft', '周记', '正文'), false)
})

test('句柄抛错时 readCache 返回 null', async () => {
  assert.equal(await readCache(deniedDir(), 'draft', '周记'), null)
})

// ---------- removeCache ----------

test('删除后读不到，文件从目录里消失', async () => {
  const root = fakeDir('工作区')
  assert.equal(await writeCache(root.handle, 'annotations', '周记', '{}'), true)

  await removeCache(root.handle, 'annotations', '周记')

  assert.equal(root.dirs.get(CACHE_DIR)?.dirs.get('annotations')?.files.size, 0)
  assert.equal(await readCache(root.handle, 'annotations', '周记'), null)
})

test('删不存在的文件不抛，也不创建目录', async () => {
  const empty = fakeDir('工作区')
  await removeCache(empty.handle, 'draft', '周记')
  assert.equal(empty.dirs.size, 0)

  const root = fakeDir('工作区')
  assert.equal(await writeCache(root.handle, 'draft', '周记', '正文'), true)
  await removeCache(root.handle, 'draft', '别的键')
  await removeCache(root.handle, 'draft', '周记')
  await removeCache(root.handle, 'draft', '周记')
})

test('句柄抛错时 removeCache 不抛', async () => {
  await removeCache(deniedDir(), 'draft', '周记')
})

test('清空批注后不可再次载入旧批注，旧件仍在', async () => {
  const root = fakeDir('工作区')
  const name = '初稿.md'
  const key = cacheKey(name)
  root.files.set(name, { text: '正文' })
  await writeCache(root.handle, 'annotations', '初稿', '[]')
  assert.equal(await readCache(root.handle, 'annotations', key, name), '[]')
  await removeCache(root.handle, 'annotations', key, name)
  assert.equal(await readCache(root.handle, 'annotations', key, name), null)
  assert.equal(await readCache(root.handle, 'annotations', '初稿'), '[]')
})

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import type { HostTransport } from './hostBridge.ts'
import {
  HOST_WORKSPACE_SESSION_KEY,
  HostWorkspaceClient,
  base64ToBytes,
  bytesToBase64,
  clearHostWorkspaceSession,
  createWorkspaceWriter,
  createFreshFile,
  hostErrorCode,
  hostWorkspaceIdOf,
  recycleWorkspaceFile,
  hostDirectoryHandle,
  hostError,
  hostTokenOf,
  isHostBackedHandle,
  isValidHostEntryName,
  isValidHostRelativePath,
  joinHostRelativePath,
  loadHostWorkspaceSession,
  openHostWorkspace,
  parentOfHostPath,
  restoreHostWorkspace,
  saveHostWorkspaceSession,
} from './hostWorkspace.ts'
import { cacheKey, readCache, writeCache } from './cache.ts'
import { renameFile } from './rename.ts'
import { deleteDocumentToTrash, deleteFileToTrash, restoreDocumentFromTrash } from './trash.ts'
import {
  flattenFiles,
  parentDirectory,
  readNode,
  refreshWorkspace,
  workspaceFromHandle,
  writeNode,
  type WorkspaceFileNode,
} from './workspace.ts'

/* ------------------------------------------------------------------ */
/* 假宿主：按协议在内存文件系统上回包，模拟 JSON 往返与异步投递            */
/* ------------------------------------------------------------------ */

type FakeFile = { bytes: Uint8Array; mtime: number }

class FakeWorkspaceHost {
  private static hostSeq = 0
  readonly token: string
  readonly name = '测试 工作区'
  readonly dirs = new Set<string>([''])
  readonly files = new Map<string, FakeFile>()
  readonly received: Array<Record<string, unknown>> = []
  readonly listeners = new Set<(payload: unknown) => void>()
  readonly transport: HostTransport
  openMode: 'ok' | 'cancel' = 'ok'
  restoreMode: 'ok' | 'gone' = 'ok'
  slowReply = false
  private clock = 1_700_000_000_000

  constructor() {
    FakeWorkspaceHost.hostSeq += 1
    this.token = `${'a'.repeat(60)}${FakeWorkspaceHost.hostSeq.toString(16).padStart(4, '0')}`
    this.transport = {
      postMessage: (message) => {
        const wire = JSON.parse(JSON.stringify(message)) as Record<string, unknown>
        this.received.push(wire)
        const deliver = () => this.handle(wire)
        if (this.slowReply) setTimeout(deliver, 0)
        else queueMicrotask(deliver)
      },
      addEventListener: (listener) => {
        this.listeners.add(listener)
        return () => {
          this.listeners.delete(listener)
        }
      },
    }
  }

  addDirectory(path: string): void {
    const parts = path.split('/')
    for (let index = 1; index <= parts.length; index += 1) this.dirs.add(parts.slice(0, index).join('/'))
  }

  addFile(path: string, content: string | Uint8Array): void {
    const cut = path.lastIndexOf('/')
    if (cut > 0) this.addDirectory(path.slice(0, cut))
    const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : content.slice()
    this.clock += 1000
    this.files.set(path, { bytes, mtime: this.clock })
  }

  text(path: string): string | null {
    const file = this.getFile(path)
    return file ? new TextDecoder().decode(file.bytes) : null
  }

  getFile(path: string): FakeFile | null {
    const exact = this.files.get(path)
    if (exact) return exact
    // 模拟 Windows 默认大小写不敏感（仅文件；目录用精确匹配）
    const lower = path.toLowerCase()
    for (const [key, value] of this.files) if (key.toLowerCase() === lower) return value
    return null
  }

  private fileKey(path: string): string | null {
    if (this.files.has(path)) return path
    const lower = path.toLowerCase()
    for (const key of this.files.keys()) if (key.toLowerCase() === lower) return key
    return null
  }

  private emit(reply: Record<string, unknown>): void {
    const wire = JSON.parse(JSON.stringify(reply)) as Record<string, unknown>
    for (const listener of this.listeners) listener(wire)
  }

  private reply(type: string, id: unknown, error: string | null, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { v: 1, type: `${type}-result`, id, ok: error === null, ...(error === null ? {} : { error }), ...extra }
  }

  private children(path: string): string[] {
    const prefix = path === '' ? '' : `${path}/`
    const names = new Set<string>()
    for (const dir of this.dirs) {
      if (dir === path || !dir.startsWith(prefix)) continue
      const rest = dir.slice(prefix.length)
      if (rest.length > 0) names.add(rest.split('/')[0])
    }
    for (const file of this.files.keys()) {
      if (!file.startsWith(prefix)) continue
      const rest = file.slice(prefix.length)
      if (rest.length > 0) names.add(rest.split('/')[0])
    }
    return [...names].sort()
  }

  private handle(msg: Record<string, unknown>): void {
    const type = String(msg.type)
    const id = msg.id
    if (type === 'workspace-open') {
      if (this.openMode === 'cancel') return this.emit(this.reply(type, id, 'CANCELLED'))
      return this.emit(this.reply(type, id, null, { token: this.token, name: this.name }))
    }
    if (msg.token !== this.token) return this.emit(this.reply(type, id, 'BAD_TOKEN'))
    const path = typeof msg.path === 'string' ? msg.path : null
    const needPath = (allowRoot: boolean): string | null => {
      if (path === null) {
        this.emit(this.reply(type, id, 'BAD_REQUEST'))
        return null
      }
      if (!isValidHostRelativePath(path) || (!allowRoot && path === '')) {
        this.emit(this.reply(type, id, 'INVALID_PATH'))
        return null
      }
      return path
    }
    switch (type) {
      case 'workspace-restore':
        if (this.restoreMode === 'gone') return this.emit(this.reply(type, id, 'WORKSPACE_GONE'))
        return this.emit(this.reply(type, id, null, { token: this.token, name: this.name }))
      case 'workspace-list': {
        const rel = needPath(true)
        if (rel === null) return
        if (!this.dirs.has(rel)) return this.emit(this.reply(type, id, this.files.has(rel) ? 'NOT_A_DIRECTORY' : 'NOT_FOUND'))
        const entries = this.children(rel).map((name) => {
          const child = rel === '' ? name : `${rel}/${name}`
          return { name, kind: this.dirs.has(child) ? 'directory' : 'file' }
        })
        return this.emit(this.reply(type, id, null, { entries }))
      }
      case 'workspace-stat': {
        const rel = needPath(true)
        if (rel === null) return
        if (this.dirs.has(rel)) return this.emit(this.reply(type, id, null, { kind: 'directory', size: 0, mtime: 0 }))
        const file = this.getFile(rel)
        if (file) return this.emit(this.reply(type, id, null, { kind: 'file', size: file.bytes.byteLength, mtime: file.mtime }))
        return this.emit(this.reply(type, id, 'NOT_FOUND'))
      }
      case 'workspace-read': {
        const rel = needPath(false)
        if (rel === null) return
        if (this.dirs.has(rel)) return this.emit(this.reply(type, id, 'NOT_A_FILE'))
        const file = this.getFile(rel)
        if (!file) return this.emit(this.reply(type, id, 'NOT_FOUND'))
        if (file.bytes.byteLength > 24 * 1024 * 1024) return this.emit(this.reply(type, id, 'TOO_LARGE'))
        if (msg.encoding !== 'base64' && msg.encoding !== 'text') return this.emit(this.reply(type, id, 'BAD_REQUEST'))
        let data: string
        if (msg.encoding === 'text') {
          data = new TextDecoder().decode(file.bytes)
          if (data.startsWith('\uFEFF')) data = data.slice(1)
        } else {
          data = bytesToBase64(file.bytes)
        }
        return this.emit(this.reply(type, id, null, { encoding: msg.encoding, data, size: file.bytes.byteLength, mtime: file.mtime }))
      }
      case 'workspace-recycle':
        return this.emit(this.reply(type, id, 'RECYCLE_UNAVAILABLE'))
      case 'workspace-write': {
        if (msg.expectedMtime !== undefined && msg.expectedMtime !== this.files.get(String(path))?.mtime) {
          return this.emit(this.reply(type, id, 'PATH_CHANGED'))
        }
        const rel = needPath(false)
        if (rel === null) return
        if (msg.encoding !== 'text' && msg.encoding !== 'base64') return this.emit(this.reply(type, id, 'BAD_REQUEST'))
        let bytes: Uint8Array
        if (msg.encoding === 'text') {
          if (typeof msg.data !== 'string') return this.emit(this.reply(type, id, 'BAD_REQUEST'))
          bytes = new TextEncoder().encode(msg.data)
        } else {
          try {
            bytes = base64ToBytes(String(msg.data))
          } catch {
            return this.emit(this.reply(type, id, 'BAD_REQUEST'))
          }
        }
        if (bytes.byteLength > 24 * 1024 * 1024) return this.emit(this.reply(type, id, 'TOO_LARGE'))
        if (this.dirs.has(rel)) return this.emit(this.reply(type, id, 'NOT_A_FILE'))
        const parent = parentOfHostPath(rel)
        if (!this.dirs.has(parent)) return this.emit(this.reply(type, id, 'NOT_FOUND'))
        this.clock += 1000
        const existing = this.fileKey(rel)
        if (existing !== null && existing !== rel) this.files.delete(existing)
        this.files.set(rel, { bytes, mtime: this.clock })
        return this.emit(this.reply(type, id, null, { size: bytes.byteLength, mtime: this.clock }))
      }
      case 'workspace-create': {
        const rel = needPath(false)
        if (rel === null) return
        if (msg.kind === 'directory') {
          if (this.fileKey(rel) !== null) return this.emit(this.reply(type, id, 'NOT_A_DIRECTORY'))
          if (!this.dirs.has(rel)) {
            if (!this.dirs.has(parentOfHostPath(rel))) return this.emit(this.reply(type, id, 'NOT_FOUND'))
            this.dirs.add(rel)
          }
          return this.emit(this.reply(type, id, null, { kind: 'directory' }))
        }
        if (msg.kind === 'file') {
          if (msg.exclusive && (this.dirs.has(rel) || this.fileKey(rel) !== null)) return this.emit(this.reply(type, id, 'EXISTS'))
          if (this.dirs.has(rel)) return this.emit(this.reply(type, id, 'NOT_A_FILE'))
          if (this.fileKey(rel) === null) {
            if (!this.dirs.has(parentOfHostPath(rel))) return this.emit(this.reply(type, id, 'NOT_FOUND'))
            this.clock += 1000
            this.files.set(rel, { bytes: new Uint8Array(0), mtime: this.clock })
          }
          return this.emit(this.reply(type, id, null, { kind: 'file', created: msg.exclusive === true }))
        }
        return this.emit(this.reply(type, id, 'BAD_REQUEST'))
      }
      case 'workspace-delete': {
        const rel = needPath(false)
        if (rel === null) return
        if (this.dirs.has(rel)) {
          const hasChildren = [...this.dirs].some((dir) => dir.startsWith(`${rel}/`)) || [...this.files.keys()].some((file) => file.startsWith(`${rel}/`))
          if (hasChildren && msg.recursive !== true) return this.emit(this.reply(type, id, 'DIRECTORY_NOT_EMPTY'))
          for (const dir of [...this.dirs]) if (dir.startsWith(`${rel}/`)) this.dirs.delete(dir)
          for (const file of [...this.files.keys()]) if (file.startsWith(`${rel}/`)) this.files.delete(file)
          this.dirs.delete(rel)
          return this.emit(this.reply(type, id, null))
        }
        const key = this.fileKey(rel)
        if (key === null) return this.emit(this.reply(type, id, 'NOT_FOUND'))
        this.files.delete(key)
        return this.emit(this.reply(type, id, null))
      }
      case 'workspace-rename': {
        const from = msg.from
        const to = msg.to
        if (typeof from !== 'string' || typeof to !== 'string') return this.emit(this.reply(type, id, 'BAD_REQUEST'))
        if (!isValidHostRelativePath(from) || !isValidHostRelativePath(to) || from === '' || to === '') {
          return this.emit(this.reply(type, id, 'INVALID_PATH'))
        }
        if (this.dirs.has(from)) {
          if (to.startsWith(`${from}/`)) return this.emit(this.reply(type, id, 'INVALID_PATH'))
          if (this.dirs.has(to) || this.fileKey(to) !== null) return this.emit(this.reply(type, id, 'EXISTS'))
          if (!this.dirs.has(parentOfHostPath(to))) return this.emit(this.reply(type, id, 'NOT_FOUND'))
          for (const dir of [...this.dirs]) {
            if (dir === from || dir.startsWith(`${from}/`)) {
              this.dirs.delete(dir)
              this.dirs.add(to + dir.slice(from.length))
            }
          }
          for (const file of [...this.files.keys()]) {
            if (file.startsWith(`${from}/`)) {
              const value = this.files.get(file)!
              this.files.delete(file)
              this.files.set(to + file.slice(from.length), value)
            }
          }
          return this.emit(this.reply(type, id, null))
        }
        const key = this.fileKey(from)
        if (key === null) return this.emit(this.reply(type, id, 'NOT_FOUND'))
        const sameIgnoringCase = key.toLowerCase() === to.toLowerCase()
        if (!sameIgnoringCase && (this.fileKey(to) !== null || this.dirs.has(to))) return this.emit(this.reply(type, id, 'EXISTS'))
        if (!this.dirs.has(parentOfHostPath(to))) return this.emit(this.reply(type, id, 'NOT_FOUND'))
        const file = this.files.get(key)!
        this.files.delete(key)
        if (this.fileKey(to) !== null && !sameIgnoringCase) return this.emit(this.reply(type, id, 'EXISTS'))
        this.files.set(to, file)
        return this.emit(this.reply(type, id, null))
      }
      case 'workspace-same': {
        if (typeof msg.a !== 'string' || typeof msg.b !== 'string') return this.emit(this.reply(type, id, 'BAD_REQUEST'))
        if (!isValidHostRelativePath(msg.a) || !isValidHostRelativePath(msg.b)) return this.emit(this.reply(type, id, 'INVALID_PATH'))
        return this.emit(this.reply(type, id, null, { same: msg.a.toLowerCase() === msg.b.toLowerCase() }))
      }
      default:
        return this.emit(this.reply(type, id, 'BAD_REQUEST'))
    }
  }
}

async function openFake(fake: FakeWorkspaceHost) {
  const root = hostDirectoryHandle({ token: fake.token, name: fake.name }, fake.transport)
  const workspace = await workspaceFromHandle(root)
  return { root, workspace }
}

/* ------------------------------------------------------------------ */
/* 纯函数：路径校验、错误映射、base64                                    */
/* ------------------------------------------------------------------ */

test('相对路径校验：中文/空格合法，越界与危险写法拒绝', () => {
  assert.equal(isValidHostRelativePath(''), true)
  assert.equal(isValidHostRelativePath('中文 目录/笔记 一.md'), true)
  assert.equal(isValidHostRelativePath('a/b c.md'), true)
  assert.equal(isValidHostEntryName('中文 目录'), true)
  assert.equal(isValidHostEntryName(''), false)
  assert.equal(isValidHostEntryName('.'), false)
  assert.equal(isValidHostEntryName('..'), false)
  assert.equal(isValidHostEntryName('a/b'), false)
  assert.equal(isValidHostEntryName('a\\b'), false)
  assert.equal(isValidHostEntryName('a:b'), false)
  assert.equal(isValidHostEntryName('a\u0000b'), false)
  assert.equal(isValidHostEntryName('a'.repeat(256)), false)
  assert.equal(isValidHostEntryName('a'.repeat(255)), true)
  for (const bad of ['..', '../x', 'a/../b', 'a/..', '/abs', 'a/', 'a//b', 'a\\b', 'C:/x', 'c:x', 'a\u0000b', 'a\u001fb', 'a/'.repeat(600)]) {
    assert.equal(isValidHostRelativePath(bad), false, `应拒绝：${JSON.stringify(bad)}`)
  }
  assert.equal(joinHostRelativePath('中文 目录', '笔记 一.md'), '中文 目录/笔记 一.md')
  assert.equal(joinHostRelativePath('', 'a.md'), 'a.md')
  assert.equal(joinHostRelativePath('..', 'a.md'), null)
  assert.equal(joinHostRelativePath('a', '../b'), null)
  assert.equal(parentOfHostPath('a/b/c.md'), 'a/b')
  assert.equal(parentOfHostPath('c.md'), '')
})

test('hostError：宿主错误码映射成现有代码按 name 判断的 DOMException/TypeError', () => {
  const notFound = hostError('NOT_FOUND')
  assert.ok(notFound instanceof DOMException)
  assert.equal(notFound.name, 'NotFoundError')
  assert.equal(hostError('EXISTS').name, 'InvalidModificationError')
  assert.equal(hostError('NOT_A_DIRECTORY').name, 'TypeMismatchError')
  assert.equal(hostError('NOT_A_FILE').name, 'TypeMismatchError')
  assert.equal(hostError('DIRECTORY_NOT_EMPTY').name, 'InvalidModificationError')
  assert.equal(hostError('NOT_ALLOWED').name, 'NotAllowedError')
  assert.equal(hostError('SYMLINK').name, 'NotAllowedError')
  assert.equal(hostError('FILE_LOCKED').name, 'NoModificationAllowedError')
  assert.equal(hostError('DISK_FULL').name, 'QuotaExceededError')
  assert.equal(hostError('CANCELLED').name, 'AbortError')
  assert.equal(hostError('BAD_TOKEN').name, 'NotFoundError')
  assert.equal(hostError('WORKSPACE_GONE').name, 'NotFoundError')
  assert.equal(hostError('TOO_LARGE').name, 'NotReadableError')
  assert.ok(hostError('TOO_LARGE').message.includes('文件太大'))
  assert.ok(hostError('INVALID_PATH') instanceof TypeError)
  assert.equal(hostError('IO').name, 'InvalidStateError')
})

test('base64 往返对 0–255 全部字节与中文文本逐字节保真', () => {
  const all = new Uint8Array(256)
  for (let index = 0; index < 256; index += 1) all[index] = index
  assert.deepEqual(base64ToBytes(bytesToBase64(all)), all)
  assert.equal(bytesToBase64(new Uint8Array(0)), '')
  assert.deepEqual(base64ToBytes(''), new Uint8Array(0))
  const text = '# 标题\n中文 with space 😀\n'
  const encoded = new TextEncoder().encode(text)
  assert.equal(new TextDecoder().decode(base64ToBytes(bytesToBase64(encoded))), text)
  // 大数组分块路径：超过 0x8000 字节
  const large = new Uint8Array(70_000)
  for (let index = 0; index < large.length; index += 1) large[index] = index % 251
  assert.deepEqual(base64ToBytes(bytesToBase64(large)), large)
})

/* ------------------------------------------------------------------ */
/* 打开 / 恢复 / 客户端                                                  */
/* ------------------------------------------------------------------ */

test('openHostWorkspace：workspace-open 只发 v/type/id；取消返回 null；恢复按 token', async () => {
  const fake = new FakeWorkspaceHost()
  const opened = await openHostWorkspace(fake.transport)
  assert.deepEqual(opened, { token: fake.token, name: fake.name })
  assert.deepEqual(Object.keys(fake.received[0]).sort(), ['id', 'type', 'v'])
  assert.equal(fake.received[0].type, 'workspace-open')
  assert.equal(typeof fake.received[0].id, 'string')

  fake.openMode = 'cancel'
  assert.equal(await openHostWorkspace(fake.transport), null)

  const restored = await restoreHostWorkspace(fake.token, fake.transport)
  assert.deepEqual(restored, { token: fake.token, name: fake.name })
  const restoreMessage = fake.received[fake.received.length - 1]
  assert.deepEqual(Object.keys(restoreMessage).sort(), ['id', 'token', 'type', 'v'])
  assert.equal(restoreMessage.type, 'workspace-restore')

  fake.restoreMode = 'gone'
  assert.equal(await restoreHostWorkspace(fake.token, fake.transport), null)
  // 没有宿主时不实例化、不抛（按 token 恢复直接 null）；open 明确报错
  assert.equal(await restoreHostWorkspace(fake.token, null), null)
  await assert.rejects(() => openHostWorkspace(null), /桌面宿主/)
})

test('HostWorkspaceClient：超时拒绝；dispose 后拒绝在飞请求；无监听传输不崩', async () => {
  const silent: HostTransport = {
    postMessage: () => undefined,
    addEventListener: () => () => undefined,
  }
  const client = new HostWorkspaceClient(silent, { timeoutMs: 15 })
  await assert.rejects(() => client.request('workspace-list', { token: 't', path: '' }), /宿主没有响应/)
  const pending = client.request('workspace-read', { token: 't', path: 'a.md', encoding: 'base64' }, { timeoutMs: null })
  client.dispose()
  await assert.rejects(() => pending, /宿主连接已关闭/)
  await assert.rejects(() => client.request('workspace-list', { token: 't', path: '' }), /宿主连接已关闭/)
})

/* ------------------------------------------------------------------ */
/* 适配器读、写、建、删、改名                                           */
/* ------------------------------------------------------------------ */

test('workspaceFromHandle：宿主工作区带 hostToken，name 取 Handle.name，树跳过隐藏项与非 Markdown', async () => {
  const fake = new FakeWorkspaceHost()
  fake.addFile('中文 目录/笔记 一.md', '# 标题\n正文\n')
  fake.addFile('根 文件.md', 'root')
  fake.addFile('.git/config', 'x')
  fake.addFile('.隐藏.md', 'hidden')
  fake.addFile('图.png', Uint8Array.of(1, 2, 3))
  fake.addDirectory('空 文件夹')
  const { root, workspace } = await openFake(fake)

  assert.equal(root.name, fake.name)
  assert.equal(workspace.name, fake.name)
  assert.equal(workspace.rootHandle, root)
  assert.equal(workspace.hostToken, fake.token)
  assert.equal(isHostBackedHandle(root), true)
  assert.equal(isHostBackedHandle({ hostToken: '', hostPath: '' }), false)
  assert.equal(hostTokenOf(root), fake.token)
  assert.equal(hostTokenOf({}), null)

  assert.deepEqual(
    flattenFiles(workspace.root).map((file) => file.path),
    [`${fake.name}/中文 目录/笔记 一.md`, `${fake.name}/根 文件.md`],
  )
  if (!workspace.root || workspace.root.kind !== 'dir') throw new Error('root 不是目录节点')
  const firstDir = workspace.root.children.find((child) => child.name === '中文 目录')
  assert.ok(firstDir)
  assert.equal(firstDir.kind, 'dir')
  assert.equal(firstDir.path, `${fake.name}/中文 目录`)

  // refreshWorkspace 保留 hostToken 与 name 同步
  fake.addFile('新 文件.md', 'new')
  const refreshed = await refreshWorkspace(workspace)
  assert.ok(refreshed)
  assert.equal(refreshed.hostToken, fake.token)
  assert.equal(refreshed.name, fake.name)
  assert.equal(flattenFiles(refreshed.root).some((file) => file.path === `${fake.name}/新 文件.md`), true)

  // FSA 风格的普通对象没有 token
  const fsaRoot = {
    kind: 'directory',
    name: 'fsa',
    async *entries() {
      // 空目录
    },
  } as unknown as FileSystemDirectoryHandle
  const fsaWorkspace = await workspaceFromHandle(fsaRoot)
  assert.equal(fsaWorkspace.hostToken, null)
  assert.equal(isHostBackedHandle(fsaRoot), false)
})

test('readNode / writeNode：中文路径文本往返、字体与二进制逐字节保真、abort 不写盘', async () => {
  const fake = new FakeWorkspaceHost()
  fake.addFile('中文 目录/笔记 一.md', '# 标题\n第一行\n')
  fake.addFile('中文 目录/数据.bin', Uint8Array.of(0, 1, 2, 255, 254, 10, 13))
  const { root, workspace } = await openFake(fake)
  const files = flattenFiles(workspace.root)
  const note = files.find((file) => file.name === '笔记 一.md')
  assert.ok(note)
  assert.equal(await readNode(note), '# 标题\n第一行\n')
  const snapshot = await note.handle!.getFile()
  assert.equal(snapshot.name, '笔记 一.md')
  assert.equal(snapshot.size, new TextEncoder().encode('# 标题\n第一行\n').byteLength)
  assert.equal(snapshot.lastModified, fake.files.get('中文 目录/笔记 一.md')!.mtime)

  assert.equal(await writeNode(note, '# 新标题\n第二段 中文\n'), true)
  assert.equal(fake.text('中文 目录/笔记 一.md'), '# 新标题\n第二段 中文\n')
  assert.equal(await readNode(note), '# 新标题\n第二段 中文\n')

  const noteDir = await root.getDirectoryHandle('中文 目录')
  const binary = await noteDir.getFileHandle('数据.bin')
  const binaryFile = await binary.getFile()
  assert.deepEqual(new Uint8Array(await binaryFile.arrayBuffer()), Uint8Array.of(0, 1, 2, 255, 254, 10, 13))

  // createWritable：write 多个 chunk（文本 + 二进制）后 close 才写宿主；abort 丢弃
  const target = await (await root.getDirectoryHandle('中文 目录')).getFileHandle('二进制 新.bin', { create: true })
  const writable = await target.createWritable()
  await writable.write('前')
  await writable.write(new Uint8Array([1, 2, 3]))
  await writable.write(new Blob(['尾']))
  await writable.abort()
  assert.equal(fake.files.get('中文 目录/二进制 新.bin')?.bytes.byteLength, 0, 'abort 后宿主文件保持 create 时的空内容')
  await assert.rejects(() => writable.close(), /中止/)
  await assert.rejects(() => writable.write('x'), /关闭/)

  const second = await target.createWritable()
  await second.write('前')
  await second.write(new Uint8Array([1, 2, 3]))
  await second.write(new Blob(['尾']))
  await second.close()
  const expected = new Uint8Array([...new TextEncoder().encode('前'), 1, 2, 3, ...new TextEncoder().encode('尾')])
  assert.deepEqual(fake.files.get('中文 目录/二进制 新.bin')!.bytes, expected)
  await assert.rejects(() => second.close(), /关闭/)
  await assert.rejects(() => second.write('again'), /关闭/)

  // writeNode 的 guard 回调在 abort 时不写宿主：磁盘仍是旧正文
  const oldFakeBytes = fake.text('中文 目录/笔记 一.md')
  assert.equal(await writeNode(note, '不应写入', () => false), false)
  assert.equal(fake.text('中文 目录/笔记 一.md'), oldFakeBytes)

  // 请求字段白名单：每条消息只有 v/type/id/token/path/encoding/data 等相对字段
  const allowed = new Set(['v', 'type', 'id', 'token', 'path', 'encoding', 'data', 'kind', 'recursive', 'from', 'to', 'a', 'b'])
  for (const message of fake.received) {
    for (const key of Object.keys(message)) assert.equal(allowed.has(key), true, `消息带了意外字段 ${key}`)
  }
  const wire = JSON.stringify(fake.received)
  assert.equal(wire.includes('C:\\'), false)
  assert.equal(wire.includes('/Users/'), false)
})

test('创建/读取/列表/存在性：getFileHandle/getDirectoryHandle 的 create 与 NotFound/TypeMismatch', async () => {
  const fake = new FakeWorkspaceHost()
  fake.addFile('a.md', 'A')
  fake.addDirectory('子 目录')
  const { root } = await openFake(fake)

  const createdDir = await root.getDirectoryHandle('新 文件夹', { create: true })
  assert.equal(createdDir.name, '新 文件夹')
  assert.equal(fake.dirs.has('新 文件夹'), true)
  const createdFile = await createdDir.getFileHandle('新 文件.md', { create: true })
  assert.equal(createdFile.name, '新 文件.md')
  assert.equal(fake.files.has('新 文件夹/新 文件.md'), true)
  // create:true 不截断已有文件
  const again = await root.getFileHandle('a.md', { create: true })
  assert.equal(await (await again.getFile()).text(), 'A')

  await assert.rejects(() => root.getFileHandle('不存在.md', { create: false }), (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError')
  await assert.rejects(() => root.getDirectoryHandle('不存在', { create: false }), (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError')
  await assert.rejects(() => root.getDirectoryHandle('a.md', { create: false }), (error: unknown) => error instanceof DOMException && error.name === 'TypeMismatchError')
  await assert.rejects(() => root.getFileHandle('子 目录', { create: false }), (error: unknown) => error instanceof DOMException && error.name === 'TypeMismatchError')
  await assert.rejects(() => root.getFileHandle('子 目录', { create: true }), (error: unknown) => error instanceof DOMException && error.name === 'TypeMismatchError')
  await assert.rejects(() => root.getDirectoryHandle('a.md', { create: true }), (error: unknown) => error instanceof DOMException && error.name === 'TypeMismatchError')

  // entries / values / keys 异步迭代与 Symbol.asyncIterator
  const names: string[] = []
  for await (const [name, handle] of root.entries()) {
    assert.equal(typeof name, 'string')
    names.push(name)
    assert.equal(handle.kind === 'directory' || handle.kind === 'file', true)
  }
  assert.deepEqual(names.sort(), ['a.md', '子 目录', '新 文件夹'].sort())
  const valueKinds: string[] = []
  for await (const handle of root.values()) valueKinds.push(handle.kind)
  assert.equal(valueKinds.length, 3)
  const keyNames: string[] = []
  for await (const key of root.keys()) keyNames.push(key)
  assert.deepEqual(keyNames.sort(), names.sort())
  const iterNames: string[] = []
  for await (const [name] of root) iterNames.push(name)
  assert.deepEqual(iterNames.sort(), names.sort())
  assert.deepEqual(await root.resolve(createdFile), ['新 文件夹', '新 文件.md'])
  assert.deepEqual(await root.resolve(root), [])

  // 中文与空格的目录路径都按相对路径发给宿主
  const nested = await root.getDirectoryHandle('子 目录')
  const leaf = await nested.getFileHandle('叶 子.md', { create: true })
  assert.equal(fake.files.has('子 目录/叶 子.md'), true)
  assert.equal(leaf.kind, 'file')
})

test('删除：文件、非空目录不递归拒绝、递归删除、缺失 NotFound；临时名文件也在工作区内', async () => {
  const fake = new FakeWorkspaceHost()
  fake.addFile('a.md', 'A')
  fake.addFile('锁 目录/子/文件.md', 'x')
  fake.addFile('锁 目录/另一个.md', 'y')
  const { root } = await openFake(fake)

  await root.removeEntry('a.md')
  assert.equal(fake.files.has('a.md'), false)
  await assert.rejects(() => root.removeEntry('a.md'), (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError')

  await assert.rejects(() => root.removeEntry('锁 目录'), (error: unknown) => error instanceof DOMException && error.name === 'InvalidModificationError')
  assert.equal(fake.dirs.has('锁 目录'), true, '拒绝后目录仍在')
  await root.removeEntry('锁 目录', { recursive: true })
  assert.equal(fake.dirs.has('锁 目录'), false)
  assert.equal([...fake.files.keys()].some((key) => key.startsWith('锁 目录/')), false)

  // 文件名里出现 / 或 ..：页面先拒，不发宿主消息
  const before = fake.received.length
  await assert.rejects(() => root.removeEntry('../x'), TypeError)
  await assert.rejects(() => root.removeEntry('a/b'), TypeError)
  await assert.rejects(() => root.getDirectoryHandle('..', { create: true }), TypeError)
  await assert.rejects(() => root.getFileHandle('a/b', { create: true }), TypeError)
  assert.equal(fake.received.length, before, '非法名字不应发出宿主请求')
})

test('renameFile：已有同名拒绝、正常改名、仅大小写两步改名；move 只能在同一工作区', async () => {
  const fake = new FakeWorkspaceHost()
  fake.addFile('a.md', 'A')
  fake.addFile('b.md', 'B')
  fake.addFile('Case.md', 'C')
  fake.addFile('子 目录/keep.md', 'K')
  const { root, workspace } = await openFake(fake)
  const fileA = flattenFiles(workspace.root).find((file) => file.name === 'a.md')!
  const parent = await parentDirectory(workspace, fileA.path)
  assert.ok(parent)

  const taken = await renameFile(parent, fileA.handle!, 'a.md', 'b.md')
  assert.equal(taken.ok, false)
  assert.match(taken.ok ? '' : taken.error, /已有同名文件/)
  assert.equal(fake.text('a.md'), 'A')
  assert.equal(fake.text('b.md'), 'B')

  const moved = await renameFile(parent, fileA.handle!, 'a.md', '改名 后.md')
  assert.deepEqual(moved, { ok: true, name: '改名 后.md' })
  assert.equal(fake.text('改名 后.md'), 'A')
  assert.equal(fake.files.has('a.md'), false)
  assert.equal((fileA.handle as unknown as { name: string }).name, '改名 后.md')

  // 仅大小写：Case.md → cASE.md（假宿主大小写不敏感，same=true → 临时名两步）
  const caseFile = await parent.getFileHandle('Case.md')
  const caseRenamed = await renameFile(parent, caseFile, 'Case.md', 'cASE.md')
  assert.deepEqual(caseRenamed, { ok: true, name: 'cASE.md' })
  const caseKeys = [...fake.files.keys()].filter((key) => key.toLowerCase() === 'case.md')
  assert.deepEqual(caseKeys, ['cASE.md'])
  assert.equal(fake.text('cASE.md'), 'C')

  // 文件移动到子目录；目录改名
  const movedInto = await (fileA.handle as unknown as { move: (dir: FileSystemDirectoryHandle, name?: string) => Promise<void> }).move(
    await root.getDirectoryHandle('子 目录'),
    '移入.md',
  )
  assert.equal(movedInto, undefined)
  assert.equal(fake.text('子 目录/移入.md'), 'A')
  assert.equal((fileA.handle as unknown as { name: string }).name, '移入.md')
  assert.equal(await (await (await root.getDirectoryHandle('子 目录')).getFileHandle('移入.md')).getFile().then((file) => file.text()), 'A')

  const sub = await root.getDirectoryHandle('子 目录')
  await (sub as unknown as { move: (name: string) => Promise<void> }).move('子 目录 改')
  assert.equal(fake.dirs.has('子 目录 改'), true)
  assert.equal(fake.dirs.has('子 目录'), false)
  assert.equal(fake.text('子 目录 改/移入.md'), 'A')
  assert.equal((sub as unknown as { name: string }).name, '子 目录 改')

  // 跨工作区 move 被适配器拒绝（不发宿主消息）
  const otherFake = new FakeWorkspaceHost()
  otherFake.addDirectory('别处')
  const otherRoot = hostDirectoryHandle({ token: otherFake.token, name: otherFake.name }, otherFake.transport)
  const otherDir = await otherRoot.getDirectoryHandle('别处')
  const before = fake.received.length
  await assert.rejects(() => (sub as unknown as { move: (dir: FileSystemDirectoryHandle, name?: string) => Promise<void> }).move(otherDir, 'x'), (error: unknown) => error instanceof DOMException && error.name === 'NotAllowedError')
  assert.equal(fake.received.length, before)
})

test('trash.ts：适配器上删除进 .sidelight/trash（复制校验/移动）并可恢复；缓存读写走适配器', async () => {
  const fake = new FakeWorkspaceHost()
  fake.addFile('笔记.md', '磁盘旧正文')
  fake.addFile('待移动.md', '移动内容')
  const { root, workspace } = await openFake(fake)
  const files = flattenFiles(workspace.root)
  const note = files.find((file) => file.name === '笔记.md')!
  const parent = await parentDirectory(workspace, note.path)
  assert.ok(parent)

  // 缓存读写在适配器上工作（.sidelight/drafts、annotations）
  const noteKey = cacheKey(note.name)
  assert.equal(await writeCache(parent, 'draft', noteKey, '草稿 正文'), true)
  assert.equal(await readCache(parent, 'draft', noteKey), '草稿 正文')
  assert.equal(fake.text(`.sidelight/drafts/${noteKey}.md`), '草稿 正文')

  // 删除脏文档：备份 + .current.md 写入并校验后删原文件
  const deleted = await deleteDocumentToTrash(root, note, '编辑器里的新正文')
  assert.equal(deleted.ok, true, deleted.error ?? '')
  assert.equal(deleted.mode, 'copy')
  assert.ok(deleted.trashName)
  assert.equal(fake.files.has('笔记.md'), false)
  assert.equal(fake.text(`.sidelight/trash/${deleted.trashName}`), '磁盘旧正文')
  assert.equal(fake.text(`.sidelight/trash/${deleted.trashName}.current.md`), '编辑器里的新正文')
  assert.equal(fake.files.has(`.sidelight/trash/${deleted.trashName}.draft`), true, '缓存搬进 trash')

  const restored = await restoreDocumentFromTrash(root, { name: '笔记.md', path: `${fake.name}/笔记.md` }, deleted.trashName)
  assert.equal(restored.ok, true, restored.error ?? '')
  assert.equal(fake.text('笔记.md'), '编辑器里的新正文')
  assert.equal(fake.files.has(`.sidelight/trash/${deleted.trashName}`), false)
  assert.equal(fake.files.has(`.sidelight/trash/${deleted.trashName}.current.md`), false)
  assert.equal(fake.text(`.sidelight/drafts/${noteKey}.md`), '草稿 正文', '撤销后缓存搬回原键')

  // deleteFileToTrash：优先 move() 到 trash 目录
  const toMove = flattenFiles((await refreshWorkspace(workspace))!.root).find((file) => file.name === '待移动.md')!
  const moved = await deleteFileToTrash(root, toMove)
  assert.equal(moved.ok, true, moved.error ?? '')
  assert.equal(moved.mode, 'move')
  assert.equal(fake.files.has('待移动.md'), false)
  assert.equal(fake.text(`.sidelight/trash/${moved.trashName}`), '移动内容')
})

test('宿主回包错误与越界：INVALID_PATH 变 TypeError，ENOENT 变 NotFoundError，晚到/错 type 回包不串请求', async () => {
  const fake = new FakeWorkspaceHost()
  fake.addFile('a.md', 'A')
  const client = new HostWorkspaceClient(fake.transport, { timeoutMs: 500 })
  // 绕过页面侧校验直接发危险相对路径：假宿主按协议拒 INVALID_PATH
  await assert.rejects(
    () => client.request('workspace-read', { token: fake.token, path: '../secret.md', encoding: 'base64' }),
    (error: unknown) => error instanceof TypeError && /路径不合法/.test(error.message),
  )
  await assert.rejects(
    () => client.request('workspace-read', { token: fake.token, path: 'a.md', encoding: 'text' }).then((reply) => {
      assert.equal(reply.data, 'A')
      return client.request('workspace-stat', { token: fake.token, path: '缺失.md' })
    }),
    (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError',
  )
  // 未知 token → BAD_TOKEN → NotFoundError
  await assert.rejects(() => client.request('workspace-list', { token: 'b'.repeat(64), path: '' }), (error: unknown) => error instanceof DOMException && error.name === 'NotFoundError')

  // 乱序/错误 type/未知 id 的回包被忽略，正确回包仍能配对
  let capturedId = ''
  const listeners = new Set<(payload: unknown) => void>()
  const transport: HostTransport = {
    postMessage: (message) => {
      const msg = message as { id: string; type: string; token: string; path: string }
      capturedId = msg.id
      queueMicrotask(() => {
        for (const listener of listeners) {
          listener({ v: 1, type: 'workspace-list-result', id: 'not-this-id', ok: true, entries: [] })
          listener({ v: 1, type: 'workspace-read-result', id: msg.id, ok: true, data: 'wrong-type' })
          listener({ v: 1, type: 'workspace-stat-result', id: msg.id, ok: true, kind: 'file', size: 1, mtime: 2 })
          listener({ v: 1, type: 'workspace-stat-result', id: msg.id, ok: true, kind: 'directory' })
        }
      })
    },
    addEventListener: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const client2 = new HostWorkspaceClient(transport, { timeoutMs: 500 })
  const reply = await client2.request('workspace-stat', { token: 't', path: 'a.md' })
  assert.equal(reply.kind, 'file')
  assert.ok(capturedId.startsWith('ws-'))
  client.dispose()
  client2.dispose()
})

/* ------------------------------------------------------------------ */
/* 会话持久化（localStorage 假实现）                                     */
/* ------------------------------------------------------------------ */

test('宿主会话：localStorage 只存 token/显示名/树内路径，能读回、清除并忽略坏数据', () => {
  const memory = new Map<string, string>()
  const holder = globalThis as { localStorage?: unknown }
  const previous = holder.localStorage
  holder.localStorage = {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => void memory.set(key, String(value)),
    removeItem: (key: string) => void memory.delete(key),
  }
  try {
    assert.equal(loadHostWorkspaceSession(), null)
    saveHostWorkspaceSession({ token: 't'.repeat(64), name: '测试 工作区', path: '测试 工作区/中文 目录/笔记 一.md' })
    assert.deepEqual(loadHostWorkspaceSession(), {
      token: 't'.repeat(64),
      name: '测试 工作区',
      path: '测试 工作区/中文 目录/笔记 一.md',
    })
    const raw = memory.get(HOST_WORKSPACE_SESSION_KEY) ?? ''
    assert.equal(raw.includes('C:\\'), false)
    assert.equal(raw.includes('/Users/'), false)
    assert.equal(JSON.parse(raw).v, 1)
    clearHostWorkspaceSession()
    assert.equal(loadHostWorkspaceSession(), null)

    memory.set(HOST_WORKSPACE_SESSION_KEY, '{坏 json')
    assert.equal(loadHostWorkspaceSession(), null)
    memory.set(HOST_WORKSPACE_SESSION_KEY, JSON.stringify({ v: 2, token: 'x', name: 'y' }))
    assert.equal(loadHostWorkspaceSession(), null)
    memory.set(HOST_WORKSPACE_SESSION_KEY, JSON.stringify({ v: 1, token: 'x', name: 'y' }))
    assert.deepEqual(loadHostWorkspaceSession(), { token: 'x', name: 'y', path: '' })
  } finally {
    if (previous === undefined) delete holder.localStorage
    else holder.localStorage = previous
  }
})

test('Workspace 类型兼容：旧 FSA 形状不要求 hostToken；hostToken 可选', () => {
  const legacy: import('./workspace.ts').Workspace = { name: 'ws', root: null, rootHandle: null }
  assert.equal(legacy.hostToken, undefined)
  const withToken: import('./workspace.ts').Workspace = { name: 'ws', root: null, rootHandle: null, hostToken: 't' }
  assert.equal(withToken.hostToken, 't')
  const node: WorkspaceFileNode = { kind: 'file', name: 'a.md', path: 'ws/a.md', handle: null }
  assert.equal(node.handle, null)
})

test('两个宿主与页面使用同一组 workspace-* 固定消息（静态门；macOS 未编译）', () => {
  const cs = readFileSync('host/Program.cs', 'utf8')
  const swift = readFileSync('host-mac/Sources/SidelightMac/Workspace.swift', 'utf8')
  const appSwift = readFileSync('host-mac/Sources/SidelightMac/App.swift', 'utf8')
  const types = [
    'workspace-open',
    'workspace-restore',
    'workspace-restore-last',
    'workspace-list',
    'workspace-read',
    'workspace-write',
    'workspace-create',
    'workspace-delete',
    'workspace-recycle',
    'workspace-rename',
    'workspace-stat',
    'workspace-same',
    'workspace-touch',
  ]
  for (const type of types) {
    assert.ok(cs.includes(`"${type}"`), `Windows 宿主缺 ${type}`)
    assert.ok(swift.includes(`"${type}"`), `macOS 宿主缺 ${type}`)
  }
  assert.ok(cs.includes('dialog.Description = "选择工作区文件夹"'), 'Windows 缺原生文件夹选择器描述')
  assert.ok(cs.includes('FileAttributes.ReparsePoint'), 'Windows 缺 reparse point 检查')
  assert.ok(swift.includes('panel.canChooseDirectories = true'), 'macOS NSOpenPanel 不能选目录')
  assert.ok(swift.includes('destinationOfSymbolicLink'), 'macOS 缺符号链接检查')
  assert.ok(appSwift.includes(types.map((type) => `"${type}"`).join(', ')), 'macOS App.swift 没有把 workspace-* 接到 MacWorkspace.handle')
  // 固定操作处理器不接收任何绝对路径字段：宿主只读 token 与相对路径名。
  // （宿主自己的 workspaces.json last 记录在宿主内部读写 root 字段，见行首的 last["root"]/row["root"]，不来自页面消息。）
  for (const forbidden of ['["absolutePath"]', '["cwd"]', 'msg["root"]', 'body["root"]']) {
    assert.equal(cs.includes(forbidden), false, `Windows 宿主不应读取 ${forbidden}`)
    assert.equal(swift.includes(forbidden), false, `macOS 宿主不应读取 ${forbidden}`)
  }
})

test('稳定工作区身份随目录和文件句柄传递，令牌轮换不改变标识', async () => {
  const workspaceId = '0011223344556677'
  for (const fake of [new FakeWorkspaceHost(), new FakeWorkspaceHost()]) {
    fake.addFile('目录/同名.md', '当前')
    const root = hostDirectoryHandle({ token: fake.token, name: fake.name, workspaceId }, fake.transport)
    const dir = await root.getDirectoryHandle('目录')
    const file = await dir.getFileHandle('同名.md')
    for (const handle of [root, dir, file]) assert.equal(hostWorkspaceIdOf(handle), workspaceId)
    const workspace = await workspaceFromHandle(root)
    assert.equal(hostWorkspaceIdOf(flattenFiles(workspace.root)[0].handle), workspaceId)
    assert.equal(hostWorkspaceIdOf(hostDirectoryHandle(fake, fake.transport)), fake.token)
  }
  assert.equal(hostWorkspaceIdOf({ name: '本机目录' }), null)
})

test('宿主写入在 close 时核对预期修改时间，冲突后外部版本仍在', async () => {
  const fake = new FakeWorkspaceHost()
  fake.addFile('草稿.md', '旧稿')
  const file = await hostDirectoryHandle(fake, fake.transport).getFileHandle('草稿.md')
  const writer = await createWorkspaceWriter(file, (await file.getFile()).lastModified)
  await writer.write('本地')
  fake.addFile('草稿.md', '外部')
  await assert.rejects(writer.close(), (error: unknown) => hostErrorCode(error) === 'PATH_CHANGED')
  assert.equal(fake.text('草稿.md'), '外部')
  const retry = await createWorkspaceWriter(file, (await file.getFile()).lastModified)
  await retry.write('重新确认')
  await retry.close()
  assert.equal(fake.text('草稿.md'), '重新确认')
})

test('系统回收失败与浏览器无回收支持均不退回永久删除', async () => {
  const fake = new FakeWorkspaceHost()
  fake.addFile('稿.md', '原件')
  const file = await hostDirectoryHandle(fake, fake.transport).getFileHandle('稿.md')
  await assert.rejects(recycleWorkspaceFile(file), /系统回收站/)
  assert.equal(fake.received.at(-1)?.type, 'workspace-recycle')
  assert.equal(fake.received.some((msg) => msg.type === 'workspace-delete'), false)
  assert.equal(fake.text('稿.md'), '原件')
  await assert.rejects(recycleWorkspaceFile({ kind: 'file' } as FileSystemFileHandle), /系统回收站/)
})

test('工作区排他新建拒绝重名和既有空文件，缓存仍可重复打开', async () => {
  const fake = new FakeWorkspaceHost()
  const root = hostDirectoryHandle(fake, fake.transport)
  fake.addFile('文章.md', '保留原稿')
  const taken = (error: unknown) => error instanceof DOMException && error.name === 'InvalidModificationError' && error.message.includes('已存在')
  await assert.rejects(createFreshFile(root, '文章.md'), taken)
  assert.equal(fake.received.at(-1)?.exclusive, true)
  assert.equal(fake.text('文章.md'), '保留原稿')
  assert.equal((await createFreshFile(root, '新文件.md')).name, '新文件.md')
  await assert.rejects(createFreshFile(root, '新文件.md'), taken)
  assert.equal((await root.getFileHandle('文章.md', { create: true })).name, '文章.md')
})

test('FSA 新建前先查重，权限错误不能当作新文件，返回非空文件也拒绝', async () => {
  for (const mode of ['exists', 'denied', 'raced', 'ok']) {
    let created = false
    const root = {
      async getFileHandle(name: string, options?: { create?: boolean }) {
        if (!options?.create) {
          if (mode === 'exists') return { name }
          throw new DOMException('查重失败', mode === 'denied' ? 'NotAllowedError' : 'NotFoundError')
        }
        created = true
        return { name, getFile: async () => ({ size: mode === 'raced' ? 12 : 0 }) }
      },
    } as unknown as FileSystemDirectoryHandle
    if (mode === 'ok') assert.equal((await createFreshFile(root, '稿.md')).name, '稿.md')
    else await assert.rejects(createFreshFile(root, '稿.md'), { name: mode === 'denied' ? 'NotAllowedError' : 'InvalidModificationError' })
    assert.equal(created, mode === 'ok' || mode === 'raced')
  }
})

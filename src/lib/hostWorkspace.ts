/**
 * 桌面宿主工作区适配器（「让工作区拥有宿主路径」第一部分）。
 *
 * 桌面端由宿主的原生文件夹选择器选工作区（Windows FolderBrowserDialog / macOS NSOpenPanel）。
 * 页面只拿随机 token 与显示名，不拿宿主绝对路径；所有读写删改名都发固定消息给宿主，
 * 由宿主 canonicalize 后在工作区根内执行（Windows: host/Program.cs；macOS: host-mac/.../Workspace.swift）。
 *
 * 这里实现现有代码用到的 File System Access（FSA）子集：目录/文件句柄、getFile、createWritable、
 * entries/values/keys、removeEntry、queryPermission/requestPermission、isSameEntry、move。
 * workspace.ts / cache.ts / annotations.ts / revisions.ts / trash.ts / rename.ts 的类型仍写
 * FileSystem*Handle，所以适配器实例在这些边界用 cast 交给它们（TypeScript 的 DOM 类型还要求
 * 完整的 WritableStream 等用不到的成员，这里只做运行时用到的子集）。
 *
 * 浏览器里没有宿主：workspace.ts 的 pickWorkspace 继续走 showDirectoryPicker，
 * 本模块的客户端与适配器都不会被实例化。
 */
import { getHostTransport, type HostTransport } from './hostBridge.ts'

/** 宿主单次读取/写入的上限（与 Windows/macOS 宿主的常量一致）。 */
export const MAX_HOST_WORKSPACE_FILE_BYTES = 24 * 1024 * 1024
/** 单次列目录最多返回的条目数（与宿主一致）。 */
export const MAX_HOST_LIST_ENTRIES = 5000
/** 工作区内相对路径（/ 分隔）的最大字符数。 */
export const HOST_WORKSPACE_PATH_LIMIT = 1024
/** 普通请求的默认超时；workspace-open 等用户操作不设超时。 */
export const HOST_WORKSPACE_TIMEOUT_MS = 30_000

/** 宿主会话只存 token + 显示名 + 打开的文件在树里的路径（不含宿主绝对路径）。 */
export const HOST_WORKSPACE_SESSION_KEY = 'sidelight.hostWorkspace.v1'

export type HostWorkspaceInfo = { token: string; name: string; workspaceId?: string }
export type HostWorkspaceSession = HostWorkspaceInfo & { path: string }
/** `workspace-restore-last` 的页面侧结果：last 记录在宿主，不依赖 localStorage 或最近 8 个 token。 */
export type RestoreLastHostWorkspaceResult =
  | ({ ok: true } & HostWorkspaceSession)
  | { ok: false; reason: 'none' | 'gone' | 'unavailable' | 'failed' }
export type HostEntryKind = 'file' | 'directory'

const HOST_UNAVAILABLE = '桌面宿主才能使用这个文件夹。'
const INVALID_PATH_MESSAGE = '路径不合法：只能使用工作区内的相对路径。'

/* ------------------------------------------------------------------ */
/* 页面侧纯函数：相对路径与名称校验（与宿主规则同口径的第一道门）         */
/* ------------------------------------------------------------------ */

/**
 * 一个路径分段（文件名/目录名）能不能安全地拼进工作区相对路径。
 * 拒绝空名、`.`/`..`、含 `/` `\` `:` 或控制字符、超过 255 字符。
 * 中文与空格合法。Windows 的保留设备名、尾部点/空格由 Windows 宿主再拒。
 */
export function isValidHostEntryName(name: unknown): name is string {
  if (typeof name !== 'string' || name.length === 0 || name.length > 255) return false
  if (name === '.' || name === '..') return false
  for (let index = 0; index < name.length; index += 1) {
    const code = name.charCodeAt(index)
    if (code < 0x20 || code === 0x7f) return false
    const char = name[index]
    if (char === '/' || char === '\\' || char === ':') return false
  }
  return true
}

/**
 * 工作区相对路径是否合法：空串代表工作区根；否则是 `/` 分隔的相对路径，
 * 不允许以 `/` 开头或结尾、不允许空段、`.`、`..`、反斜杠、冒号、NUL/控制字符。
 */
export function isValidHostRelativePath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > HOST_WORKSPACE_PATH_LIMIT) return false
  if (path === '') return true
  if (path.startsWith('/') || path.endsWith('/')) return false
  return path.split('/').every((part) => isValidHostEntryName(part))
}

/** 拼出 parent + name；任一段不合法或越界返回 null。 */
export function joinHostRelativePath(parent: string, name: string): string | null {
  if (!isValidHostRelativePath(parent) || !isValidHostEntryName(name)) return null
  return parent === '' ? name : `${parent}/${name}`
}

export function parentOfHostPath(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut >= 0 ? path.slice(0, cut) : ''
}

export function baseNameOfHostPath(path: string): string {
  const cut = path.lastIndexOf('/')
  return cut >= 0 ? path.slice(cut + 1) : path
}

/* ------------------------------------------------------------------ */
/* base64（读文件固定回 base64，保证二进制与文本字节都逐字节保真）         */
/* ------------------------------------------------------------------ */

export function bytesToBase64(bytes: Uint8Array): string {
  const chunk = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk))
  }
  return btoa(binary)
}

/** 返回独立 ArrayBuffer 支撑的 Uint8Array（可直接作为 BlobPart）。 */
export function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text)
  const out = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index)
  return out
}

function concatBytes(chunks: Uint8Array[], total: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(total))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

/* ------------------------------------------------------------------ */
/* 错误码 → DOMException（与 FSA 同名的错误，现有代码按 name 分支）        */
/* ------------------------------------------------------------------ */

const HOST_ERRORS: Record<string, { name: string; message: string }> = {
  CANCELLED: { name: 'AbortError', message: '已取消选择文件夹。' },
  NOT_FOUND: { name: 'NotFoundError', message: '这个位置已经不存在。' },
  PATH_CHANGED: { name: 'InvalidModificationError', message: '文件已在其他地方改动，未写入。' },
  RECYCLE_UNAVAILABLE: { name: 'NotSupportedError', message: '无法移到系统回收站，请在系统文件管理器中处理。' },
  EXISTS: { name: 'InvalidModificationError', message: '目标已存在，没有覆盖它。' },
  NOT_A_DIRECTORY: { name: 'TypeMismatchError', message: '同名位置不是文件夹。' },
  NOT_A_FILE: { name: 'TypeMismatchError', message: '同名位置不是文件。' },
  DIRECTORY_NOT_EMPTY: { name: 'InvalidModificationError', message: '文件夹不是空的，不能直接删除。' },
  NOT_ALLOWED: { name: 'NotAllowedError', message: '没有权限操作这个文件或文件夹。' },
  SYMLINK: { name: 'NotAllowedError', message: '这个位置是符号链接或目录联接，已拒绝访问。' },
  TOO_LARGE: { name: 'NotReadableError', message: '文件太大，暂不支持（上限 24 MiB）。' },
  TOO_MANY_ENTRIES: { name: 'UnknownError', message: '文件夹里的项目太多，无法列出。' },
  FILE_LOCKED: { name: 'NoModificationAllowedError', message: '文件被其他程序占用，无法写入。' },
  DISK_FULL: { name: 'QuotaExceededError', message: '磁盘空间不足。' },
  IO: { name: 'InvalidStateError', message: '文件操作失败。' },
  BAD_TOKEN: { name: 'NotFoundError', message: '这个文件夹已经不可用，请重新打开。' },
  WORKSPACE_GONE: { name: 'NotFoundError', message: '这个文件夹已经不存在，请重新打开。' },
  NO_LAST_WORKSPACE: { name: 'NotFoundError', message: '没有上次的工作区记录。' },
  BUSY: { name: 'InvalidStateError', message: '上一个文件夹选择还没有结束，请稍候。' },
  BAD_REQUEST: { name: 'InvalidStateError', message: '请求无效。' },
  BAD_RESPONSE: { name: 'InvalidStateError', message: '宿主返回了无法识别的结果。' },
}

/** 把宿主错误码翻成现有代码认识的 DOMException/TypeError（不把任何宿主路径带出来）。 */
export function hostError(code: string, message?: string): Error {
  let error: Error
  if (code === 'INVALID_PATH') error = new TypeError(message || INVALID_PATH_MESSAGE)
  else {
    const mapped = HOST_ERRORS[code]
    error = mapped
      ? new DOMException(mapped.message, mapped.name)
      : new DOMException('宿主报告了未知错误。', 'InvalidStateError')
  }
  // 保留原始错误码：调用方仍按 name 分支，restoreLastHostWorkspace 还要分清「无记录 / 目录不在 / 其他失败」。
  try {
    ;(error as Error & { hostCode?: string }).hostCode = code
  } catch {
    // 极少数环境冻结 Error 对象：不影响按 name/message 的既有处理
  }
  return error
}

/** 取 hostError 留下的原始宿主错误码；不是宿主错误返回 null。 */
export function hostErrorCode(error: unknown): string | null {
  if (!error || typeof error !== 'object') return null
  const code = (error as { hostCode?: unknown }).hostCode
  return typeof code === 'string' ? code : null
}

/* ------------------------------------------------------------------ */
/* 请求客户端：一条 HostTransport 上复用一个监听，按 id + 期望回包 type 配对   */
/* ------------------------------------------------------------------ */

type HostReply = Record<string, unknown>
type PendingRequest = {
  resultType: string
  resolve: (reply: HostReply) => void
  reject: (error: unknown) => void
  timer: ReturnType<typeof setTimeout> | null
}

export class HostWorkspaceClient {
  private readonly transport: HostTransport
  private readonly timeoutMs: number
  private readonly pending = new Map<string, PendingRequest>()
  private seq = 0
  private off: (() => void) | null
  private closed = false

  constructor(transport: HostTransport, options?: { timeoutMs?: number }) {
    this.transport = transport
    this.timeoutMs = options?.timeoutMs ?? HOST_WORKSPACE_TIMEOUT_MS
    this.off = transport.addEventListener((payload) => this.receive(payload))
  }

  private receive(payload: unknown): void {
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return
    const data = payload as Record<string, unknown>
    if (data.v !== 1 || typeof data.type !== 'string' || typeof data.id !== 'string') return
    const pending = this.pending.get(data.id)
    if (!pending || pending.resultType !== data.type) return
    this.pending.delete(data.id)
    if (pending.timer !== null) clearTimeout(pending.timer)
    if (data.ok === true) {
      pending.resolve(data)
      return
    }
    pending.reject(hostError(typeof data.error === 'string' && data.error.length > 0 ? data.error : 'IO'))
  }

  /**
   * 发一条固定 type 的请求。fields 只由本文件按操作白名单填（token + 相对路径 + 内容）；
   * timeoutMs 传 null 表示等用户操作的请求（workspace-open）不设超时。
   */
  request(type: string, fields: Record<string, unknown>, options?: { timeoutMs?: number | null }): Promise<HostReply> {
    if (this.closed) return Promise.reject(new Error('宿主连接已关闭。'))
    this.seq += 1
    const id = `ws-${this.seq.toString(36)}-${Date.now().toString(36)}`
    const resultType = `${type}-result`
    const timeout = options && 'timeoutMs' in options ? options.timeoutMs : this.timeoutMs
    return new Promise<HostReply>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null
      if (timeout !== null && timeout !== undefined && timeout > 0) {
        timer = setTimeout(() => {
          if (!this.pending.delete(id)) return
          reject(new Error('宿主没有响应，请重试。'))
        }, timeout)
      }
      this.pending.set(id, { resultType, resolve, reject, timer })
      try {
        this.transport.postMessage({ v: 1, type, id, ...fields })
      } catch {
        this.pending.delete(id)
        if (timer !== null) clearTimeout(timer)
        reject(new Error('无法连接桌面宿主，请重新启动 Sidelight 后再试。'))
      }
    })
  }

  /** 只给测试/卸载用：拒绝所有在飞请求并摘掉监听。 */
  dispose(): void {
    if (this.closed) return
    this.closed = true
    this.off?.()
    this.off = null
    const pending = Array.from(this.pending.values())
    this.pending.clear()
    for (const request of pending) {
      if (request.timer !== null) clearTimeout(request.timer)
      request.reject(new Error('宿主连接已关闭。'))
    }
  }
}

const clients = new WeakMap<HostTransport, HostWorkspaceClient>()

/** 一条 transport 一个客户端（工作区里每个句柄共用，避免树里每个文件都挂一个监听）。 */
export function hostWorkspaceClient(transport: HostTransport): HostWorkspaceClient {
  let client = clients.get(transport)
  if (!client) {
    client = new HostWorkspaceClient(transport)
    clients.set(transport, client)
  }
  return client
}

/* ------------------------------------------------------------------ */
/* 打开 / 恢复 / 会话                                                  */
/* ------------------------------------------------------------------ */

function readWorkspaceInfo(reply: HostReply): HostWorkspaceInfo | null {
  const token = typeof reply.token === 'string' ? reply.token.trim() : ''
  const rawName = typeof reply.name === 'string' ? reply.name.trim() : ''
  if (!token || token.length > 128) return null
  const info: HostWorkspaceInfo = { token, name: rawName || '工作区' }
  if (typeof reply.workspaceId === 'string' && /^[a-f0-9]{16,64}$/.test(reply.workspaceId)) {
    info.workspaceId = reply.workspaceId
  }
  return info
}

/**
 * 让宿主弹出原生文件夹选择器。用户取消返回 null；没有宿主时抛错。
 * 选择成功后页面只拿 { token, name }，不拿宿主绝对路径。
 */
export async function openHostWorkspace(transport: HostTransport | null = getHostTransport()): Promise<HostWorkspaceInfo | null> {
  if (!transport) throw new Error(HOST_UNAVAILABLE)
  try {
    const reply = await hostWorkspaceClient(transport).request('workspace-open', {}, { timeoutMs: null })
    const info = readWorkspaceInfo(reply)
    if (!info) throw new DOMException('宿主返回了无法识别的工作区信息。', 'InvalidStateError')
    return info
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return null
    throw error
  }
}

/** 按 token 恢复宿主工作区（宿主查自己保存的 token → root 表）；不可恢复返回 null。 */
export async function restoreHostWorkspace(
  token: string,
  transport: HostTransport | null = getHostTransport(),
): Promise<HostWorkspaceInfo | null> {
  if (!transport || typeof token !== 'string' || token.length < 16 || token.length > 128) return null
  try {
    const reply = await hostWorkspaceClient(transport).request('workspace-restore', { token })
    const info = readWorkspaceInfo(reply)
    return info && info.token === token ? info : null
  } catch {
    return null
  }
}

/**
 * 恢复宿主记住的上次工作区（不需要页面 token）：`workspace-restore-last`。
 * `none` = 没有记录；`gone` = 目录已被移走/删除（宿主已清失效 last）；`failed` = 超时/坏回包等；
 * `unavailable` = 当前不是桌面宿主。绝不抛错，调用方据此退回 localStorage token / FSA 会话并给中文提示。
 */
export async function restoreLastHostWorkspace(
  transport: HostTransport | null = getHostTransport(),
): Promise<RestoreLastHostWorkspaceResult> {
  if (!transport) return { ok: false, reason: 'unavailable' }
  try {
    const reply = await hostWorkspaceClient(transport).request('workspace-restore-last', {})
    const rawToken = typeof reply.token === 'string' ? reply.token : ''
    if (rawToken.length < 16 || rawToken.length > 128) return { ok: false, reason: 'failed' }
    const info = readWorkspaceInfo(reply)
    if (!info) return { ok: false, reason: 'failed' }
    const rawPath = typeof reply.path === 'string' ? reply.path : ''
    return { ok: true, ...info, path: isValidHostRelativePath(rawPath) ? rawPath : '' }
  } catch (error) {
    const code = hostErrorCode(error)
    if (code === 'NO_LAST_WORKSPACE') return { ok: false, reason: 'none' }
    if (code === 'WORKSPACE_GONE') return { ok: false, reason: 'gone' }
    return { ok: false, reason: 'failed' }
  }
}

/**
 * 更新宿主 last 的当前文件路径：`workspace-touch` 只带 token 与树内相对路径（空 = 工作区根）。
 * 页面先校验路径语法，非法路径不发请求；任何失败都吞掉返回 false（记录更新不能打断编辑/保存）。
 */
export async function touchHostWorkspace(
  transport: HostTransport | null = getHostTransport(),
  token: string,
  path: string,
): Promise<boolean> {
  if (!transport || typeof token !== 'string' || token.length < 16 || token.length > 128) return false
  if (!isValidHostRelativePath(path)) return false
  try {
    await hostWorkspaceClient(transport).request('workspace-touch', { token, path })
    return true
  } catch {
    return false
  }
}

/** 桌面宿主会话存 localStorage：只含随机 token、显示名与树内路径；FSA 会话仍只存 IndexedDB。 */
export function saveHostWorkspaceSession(session: HostWorkspaceSession): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(
      HOST_WORKSPACE_SESSION_KEY,
      JSON.stringify({ v: 1, token: session.token, name: session.name, path: session.path }),
    )
  } catch {
    // 配额满/隐私模式：会话恢复降级，不影响当前工作区
  }
}

// 拖入的目录只有 FSA 句柄，宿主 last 仍指向之前用选择器打开的目录。
// 与宿主镜像共用一个键，下次选择宿主目录时自然覆盖。
export function markFsaWorkspace(): void {
  try {
    localStorage.setItem(HOST_WORKSPACE_SESSION_KEY, JSON.stringify({ v: 1, kind: 'fsa' }))
  } catch {
    // 存储不可用时仍可使用当前目录
  }
}

export function prefersFsaWorkspace(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(HOST_WORKSPACE_SESSION_KEY) ?? 'null')
    return saved?.v === 1 && saved.kind === 'fsa'
  } catch {
    return false
  }
}

export function clearHostWorkspaceSession(): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.removeItem(HOST_WORKSPACE_SESSION_KEY)
  } catch {
    // 清不掉就算了，下次恢复失败会自然退回
  }
}

export function loadHostWorkspaceSession(): HostWorkspaceSession | null {
  try {
    if (typeof localStorage === 'undefined') return null
    const raw = localStorage.getItem(HOST_WORKSPACE_SESSION_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as Record<string, unknown> | null
    if (!data || data.v !== 1 || typeof data.token !== 'string' || typeof data.name !== 'string') return null
    if (!data.token || data.token.length > 128 || !data.name) return null
    const path = typeof data.path === 'string' ? data.path : ''
    return { token: data.token, name: data.name, path }
  } catch {
    return null
  }
}

/* ------------------------------------------------------------------ */
/* 适配器：HostDirectoryHandle / HostFileHandle / HostWritableFile      */
/* ------------------------------------------------------------------ */

/** 宿主工作区句柄上的标记字段（workspace.ts 用它填 Workspace.hostToken 与判断后端）。 */
export type HostBackedHandle = { hostToken: string; hostPath: string }

/** 这个句柄是不是宿主工作区适配器（不是 FSA 句柄）。 */
export function isHostBackedHandle(handle: unknown): handle is HostBackedHandle {
  if (!handle || typeof handle !== 'object') return false
  const value = handle as { hostToken?: unknown; hostPath?: unknown }
  return typeof value.hostToken === 'string' && value.hostToken.length > 0 && typeof value.hostPath === 'string'
}

/** 取宿主工作区 token；FSA 句柄/空值返回 null。 */
export function hostTokenOf(handle: unknown): string | null {
  if (!isHostBackedHandle(handle)) return null
  return (handle as { hostToken: string }).hostToken
}

function requireEntryName(name: unknown): string {
  if (!isValidHostEntryName(name)) throw new TypeError(INVALID_PATH_MESSAGE)
  return name
}

function invalidResponse(): DOMException {
  return new DOMException('宿主返回了无法识别的结果。', 'InvalidStateError')
}

async function statHostPath(
  client: HostWorkspaceClient,
  token: string,
  path: string,
): Promise<{ kind: HostEntryKind; size: number; mtime: number }> {
  const reply = await client.request('workspace-stat', { token, path })
  if (reply.kind !== 'file' && reply.kind !== 'directory') throw invalidResponse()
  return {
    kind: reply.kind,
    size: typeof reply.size === 'number' && Number.isFinite(reply.size) ? reply.size : 0,
    mtime: typeof reply.mtime === 'number' && Number.isFinite(reply.mtime) ? reply.mtime : 0,
  }
}

/** 浏览器 File System Access 的 createWritable() 返回值的子集：write / close / abort。 */
export class HostWritableFile {
  private readonly client: HostWorkspaceClient
  private readonly token: string
  private readonly path: string
  private pendingText: string | null = ''
  private chunks: Uint8Array[] = []
  private byteLength = 0
  private state: 'open' | 'closed' | 'aborted' = 'open'

  private readonly expectedMtime?: number

  constructor(client: HostWorkspaceClient, token: string, path: string, expectedMtime?: number) {
    this.expectedMtime = expectedMtime
    this.client = client
    this.token = token
    this.path = path
  }

  private appendBytes(bytes: Uint8Array): void {
    if (this.pendingText !== null) {
      // pendingText 的字节数在 write(string) 时已经算进 byteLength，这里只搬进 chunks
      if (this.pendingText.length > 0) this.chunks.push(new TextEncoder().encode(this.pendingText))
      this.pendingText = null
    }
    if (bytes.byteLength === 0) return
    this.chunks.push(bytes.slice())
    this.byteLength += bytes.byteLength
  }

  /** 与 FSA 一样按写入顺序累积；文本与二进制（BufferSource/Blob）都收。 */
  async write(data: unknown): Promise<void> {
    if (this.state !== 'open') throw new TypeError('可写流已经关闭。')
    if (typeof data === 'string') {
      const encoded = new TextEncoder().encode(data)
      if (this.pendingText !== null) this.pendingText += data
      else this.chunks.push(encoded)
      this.byteLength += encoded.byteLength
    } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
      this.appendBytes(new Uint8Array(await data.arrayBuffer()))
    } else if (data instanceof ArrayBuffer) {
      this.appendBytes(new Uint8Array(data))
    } else if (ArrayBuffer.isView(data)) {
      this.appendBytes(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
    } else {
      throw new TypeError('可写流只收文本、Blob 或字节数组。')
    }
    if (this.byteLength > MAX_HOST_WORKSPACE_FILE_BYTES) {
      this.state = 'aborted'
      this.chunks = []
      this.pendingText = null
      throw hostError('TOO_LARGE')
    }
  }

  /** 页面只在这里把内容交给宿主；宿主在同目录写临时文件后原子替换。 */
  async close(): Promise<void> {
    if (this.state === 'aborted') throw new TypeError('可写流已经中止。')
    if (this.state === 'closed') throw new TypeError('可写流已经关闭。')
    this.state = 'closed'
    let encoding: 'text' | 'base64'
    let payload: string
    if (this.pendingText !== null) {
      encoding = 'text'
      payload = this.pendingText
    } else {
      encoding = 'base64'
      payload = bytesToBase64(concatBytes(this.chunks, this.byteLength))
    }
    this.pendingText = null
    this.chunks = []
    await this.client.request('workspace-write', {
      token: this.token,
      path: this.path,
      encoding,
      data: payload,
      ...(this.expectedMtime === undefined ? {} : { expectedMtime: this.expectedMtime }),
    })
  }

  /** 放弃这次写入：什么都不发给宿主（宿主只在 close 时写盘）。 */
  async abort(): Promise<void> {
    this.state = 'aborted'
    this.chunks = []
    this.pendingText = null
    this.byteLength = 0
  }
}

function moveTargetPath(
  source: { hostToken: string; hostPath: string; name: string },
  destination: FileSystemDirectoryHandle | string,
  newName?: string,
): string {
  if (typeof destination === 'string') {
    const name = requireEntryName(destination)
    const target = joinHostRelativePath(parentOfHostPath(source.hostPath), name)
    if (target === null) throw new TypeError(INVALID_PATH_MESSAGE)
    return target
  }
  const dir = destination as Partial<HostBackedHandle> | null
  if (!dir || dir.hostToken !== source.hostToken || typeof dir.hostPath !== 'string' || !isValidHostRelativePath(dir.hostPath)) {
    throw new DOMException('不能移到另一个工作区或未知位置。', 'NotAllowedError')
  }
  const finalName = newName === undefined ? source.name : requireEntryName(newName)
  const target = joinHostRelativePath(dir.hostPath, finalName)
  if (target === null) throw new TypeError(INVALID_PATH_MESSAGE)
  return target
}

async function sameHostEntry(
  self: { kind: 'file' | 'directory'; hostToken: string; hostPath: string },
  client: HostWorkspaceClient,
  other: unknown,
): Promise<boolean> {
  if (!other || typeof other !== 'object') return false
  const handle = other as Partial<HostBackedHandle & { kind?: unknown }>
  if (handle.hostToken !== self.hostToken || handle.kind !== self.kind || typeof handle.hostPath !== 'string') return false
  if (!isValidHostRelativePath(handle.hostPath)) return false
  if (handle.hostPath === self.hostPath) return true
  try {
    const reply = await client.request('workspace-same', {
      token: self.hostToken,
      a: self.hostPath,
      b: handle.hostPath,
    })
    return reply.same === true
  } catch {
    return false
  }
}

/** 宿主工作区文件句柄：实现现有代码用到的 FSA 文件子集。 */
export class HostFileHandle {
  readonly kind = 'file' as const
  readonly hostToken: string
  hostPath: string
  private displayName: string
  private readonly client: HostWorkspaceClient

  readonly workspaceId: string

  constructor(client: HostWorkspaceClient, token: string, name: string, path: string, workspaceId = token) {
    this.workspaceId = workspaceId
    this.client = client
    this.hostToken = token
    this.displayName = name
    this.hostPath = path
  }

  get name(): string {
    return this.displayName
  }

  /** 取一份磁盘快照（真 File）：读宿主返回的 base64 字节，保证二进制不被文本解码改坏。 */
  async getFile(): Promise<File> {
    const reply = await this.client.request('workspace-read', {
      token: this.hostToken,
      path: this.hostPath,
      encoding: 'base64',
    })
    if (typeof reply.data !== 'string') throw invalidResponse()
    let bytes: Uint8Array<ArrayBuffer>
    try {
      bytes = base64ToBytes(reply.data)
    } catch {
      throw invalidResponse()
    }
    const mtime = typeof reply.mtime === 'number' && Number.isFinite(reply.mtime) ? reply.mtime : Date.now()
    return new File([bytes], this.displayName, { lastModified: mtime })
  }

  async createWritable(expectedMtime?: number): Promise<HostWritableFile> {
    return new HostWritableFile(this.client, this.hostToken, this.hostPath, expectedMtime)
  }

  async recycle(): Promise<void> {
    await this.client.request('workspace-recycle', { token: this.hostToken, path: this.hostPath })
  }

  async queryPermission(): Promise<PermissionState> {
    return 'granted'
  }

  async requestPermission(): Promise<PermissionState> {
    return 'granted'
  }

  async isSameEntry(other: FileSystemHandle): Promise<boolean> {
    return sameHostEntry(this, this.client, other)
  }

  /** move(name) 同目录改名；move(dirHandle, name?) 移到同一个工作区的另一个目录。 */
  async move(destination: FileSystemDirectoryHandle | string, newName?: string): Promise<void> {
    const target = moveTargetPath(this, destination, newName)
    await this.client.request('workspace-rename', {
      token: this.hostToken,
      from: this.hostPath,
      to: target,
    })
    this.hostPath = target
    this.displayName = baseNameOfHostPath(target)
  }
}

/** 宿主工作区目录句柄：实现现有代码用到的 FSA 目录子集。 */
export class HostDirectoryHandle {
  readonly kind = 'directory' as const
  readonly hostToken: string
  hostPath: string
  private displayName: string
  private readonly client: HostWorkspaceClient

  readonly workspaceId: string

  constructor(client: HostWorkspaceClient, token: string, name: string, path: string, workspaceId = token) {
    this.workspaceId = workspaceId
    this.client = client
    this.hostToken = token
    this.displayName = name
    this.hostPath = path
  }

  get name(): string {
    return this.displayName
  }

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FileSystemDirectoryHandle> {
    const entry = requireEntryName(name)
    const child = joinHostRelativePath(this.hostPath, entry)
    if (child === null) throw new TypeError(INVALID_PATH_MESSAGE)
    if (options?.create) {
      await this.client.request('workspace-create', { token: this.hostToken, path: child, kind: 'directory' })
    } else {
      const stat = await statHostPath(this.client, this.hostToken, child)
      if (stat.kind !== 'directory') throw hostError('NOT_A_DIRECTORY')
    }
    return new HostDirectoryHandle(this.client, this.hostToken, entry, child, this.workspaceId) as unknown as FileSystemDirectoryHandle
  }

  async getFileHandle(name: string, options?: { create?: boolean; exclusive?: boolean }): Promise<FileSystemFileHandle> {
    const entry = requireEntryName(name)
    const child = joinHostRelativePath(this.hostPath, entry)
    if (child === null) throw new TypeError(INVALID_PATH_MESSAGE)
    if (options?.create) {
      const reply = await this.client.request('workspace-create', {
        token: this.hostToken,
        path: child,
        kind: 'file',
        ...(options.exclusive ? { exclusive: true } : {}),
      })
      // 旧宿主忽略 exclusive 时也不能把既有文件当成新建成功。
      if (options.exclusive && reply.created !== true) throw hostError('EXISTS')
    } else {
      const stat = await statHostPath(this.client, this.hostToken, child)
      if (stat.kind !== 'file') throw hostError('NOT_A_FILE')
    }
    return new HostFileHandle(this.client, this.hostToken, entry, child, this.workspaceId) as unknown as FileSystemFileHandle
  }

  async removeEntry(name: string, options?: { recursive?: boolean }): Promise<void> {
    const entry = requireEntryName(name)
    const child = joinHostRelativePath(this.hostPath, entry)
    if (child === null) throw new TypeError(INVALID_PATH_MESSAGE)
    await this.client.request('workspace-delete', {
      token: this.hostToken,
      path: child,
      recursive: options?.recursive === true,
    })
  }

  /** 异步迭代 [name, handle]；每次迭代读一次宿主目录列表（与 FSA 的活句柄一致）。 */
  async *entries(): AsyncGenerator<[string, FileSystemDirectoryHandle | FileSystemFileHandle], void, void> {
    const reply = await this.client.request('workspace-list', { token: this.hostToken, path: this.hostPath })
    if (!Array.isArray(reply.entries)) throw invalidResponse()
    for (const raw of reply.entries) {
      if (!raw || typeof raw !== 'object') continue
      const row = raw as { name?: unknown; kind?: unknown }
      if (typeof row.name !== 'string' || !isValidHostEntryName(row.name)) continue
      const child = joinHostRelativePath(this.hostPath, row.name)
      if (child === null) continue
      if (row.kind === 'directory') {
        const handle = new HostDirectoryHandle(this.client, this.hostToken, row.name, child, this.workspaceId)
        yield [row.name, handle as unknown as FileSystemDirectoryHandle]
      } else if (row.kind === 'file') {
        const handle = new HostFileHandle(this.client, this.hostToken, row.name, child, this.workspaceId)
        yield [row.name, handle as unknown as FileSystemFileHandle]
      }
    }
  }

  async *values(): AsyncGenerator<FileSystemDirectoryHandle | FileSystemFileHandle, void, void> {
    for await (const [, handle] of this.entries()) yield handle
  }

  async *keys(): AsyncGenerator<string, void, void> {
    for await (const [name] of this.entries()) yield name
  }

  [Symbol.asyncIterator](): AsyncGenerator<[string, FileSystemDirectoryHandle | FileSystemFileHandle], void, void> {
    return this.entries()
  }

  async resolve(possibleDescendant: FileSystemHandle): Promise<string[] | null> {
    const handle = possibleDescendant as unknown as Partial<HostBackedHandle>
    if (!handle || handle.hostToken !== this.hostToken || typeof handle.hostPath !== 'string') return null
    if (!isValidHostRelativePath(handle.hostPath)) return null
    if (handle.hostPath === this.hostPath) return []
    if (this.hostPath === '') return handle.hostPath.split('/')
    if (handle.hostPath.startsWith(`${this.hostPath}/`)) {
      return handle.hostPath.slice(this.hostPath.length + 1).split('/')
    }
    return null
  }

  async queryPermission(): Promise<PermissionState> {
    return 'granted'
  }

  async requestPermission(): Promise<PermissionState> {
    return 'granted'
  }

  async isSameEntry(other: FileSystemHandle): Promise<boolean> {
    return sameHostEntry(this, this.client, other)
  }

  /** move(name) 同目录改名；move(dirHandle, name?) 移到同一个工作区的另一个目录。 */
  async move(destination: FileSystemDirectoryHandle | string, newName?: string): Promise<void> {
    const target = moveTargetPath(this, destination, newName)
    await this.client.request('workspace-rename', {
      token: this.hostToken,
      from: this.hostPath,
      to: target,
    })
    this.hostPath = target
    this.displayName = baseNameOfHostPath(target)
  }
}

/** 用已有客户端构造根目录适配器（测试用；生产走 hostDirectoryHandle）。 */
export function createHostWorkspaceDirectoryHandle(client: HostWorkspaceClient, info: HostWorkspaceInfo): HostDirectoryHandle {
  return new HostDirectoryHandle(client, info.token, info.name, '', info.workspaceId)
}

/**
 * 给 workspaceFromHandle 用的根句柄：返回类型是 FileSystemDirectoryHandle，
 * 运行时是 HostDirectoryHandle（带 hostToken / hostPath 标记）。
 */
export function hostDirectoryHandle(
  info: HostWorkspaceInfo,
  transport: HostTransport | null = getHostTransport(),
): FileSystemDirectoryHandle {
  if (!transport) throw new Error(HOST_UNAVAILABLE)
  return createHostWorkspaceDirectoryHandle(hostWorkspaceClient(transport), info) as unknown as FileSystemDirectoryHandle
}

/** 与访问令牌分开，重新选中同一目录也能找回阅读位置。旧宿主只能在原令牌内恢复。 */
export function hostWorkspaceIdOf(handle: unknown): string | null {
  if (!isHostBackedHandle(handle)) return null
  return (handle as HostBackedHandle & { workspaceId?: string }).workspaceId || handle.hostToken
}

export async function recycleWorkspaceFile(handle: FileSystemFileHandle): Promise<void> {
  if (!(handle instanceof HostFileHandle)) throw hostError('RECYCLE_UNAVAILABLE')
  await handle.recycle()
}

export async function createWorkspaceWriter(
  handle: FileSystemFileHandle,
  expectedMtime?: number,
): Promise<FileSystemWritableFileStream> {
  if (!(handle instanceof HostFileHandle)) return handle.createWritable()
  return (await handle.createWritable(expectedMtime)) as unknown as FileSystemWritableFileStream
}

/** 桌面宿主采用原子排他新建。FSA 没有排他创建，先拒绝已占用名称，再核实返回文件为空。 */
export async function createFreshFile(root: FileSystemDirectoryHandle, name: string): Promise<FileSystemFileHandle> {
  if (root instanceof HostDirectoryHandle) return root.getFileHandle(name, { create: true, exclusive: true })
  try {
    await root.getFileHandle(name)
    throw hostError('EXISTS')
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TypeMismatchError') throw hostError('EXISTS')
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
  }
  const file = await root.getFileHandle(name, { create: true })
  if ((await file.getFile()).size !== 0) throw hostError('EXISTS')
  return file
}

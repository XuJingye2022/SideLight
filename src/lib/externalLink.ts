import { getHostTransport, type HostTransport } from './hostBridge.ts'

/** 来源链接长度上限（与 Windows / macOS 宿主的校验一致） */
export const MAX_EXTERNAL_URL_LENGTH = 4096

/** 宿主 open-result 等多久还算本次请求的回包 */
const PENDING_TTL_MS = 30_000
/** 还没回包的请求最多留这么多条：旧宿主不认 openExternal 时也不会只增不减 */
const PENDING_LIMIT = 32

export type ExternalOpenError = 'INVALID_URL' | 'OPEN_FAILED' | 'POPUP_BLOCKED'

export type OpenExternalResult =
  | { ok: true; via: 'host'; id: string; url: string }
  | { ok: true; via: 'browser'; url: string }
  | { ok: false; error: ExternalOpenError; url?: string }

export type OpenResult = { ok: true } | { ok: false; error: string }

export type OpenExternalDeps = {
  /** 覆盖宿主探测（测试用）；传 null 强制走浏览器分支 */
  transport?: HostTransport | null
  /** 覆盖 window.open（测试用） */
  openWindow?: (url: string, target: string, features: string) => unknown
}

const pendingOpenIds = new Map<string, number>()
const failureListeners = new Set<(text: string) => void>()
let externalSeq = 0

/**
 * 只放行 http/https 的绝对地址，返回规范化后的 href。
 * 空值、非字符串、超长、控制字符、相对地址与其他协议（javascript: / file: / data: 等）一律返回 null。
 */
export function normalizeExternalUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_EXTERNAL_URL_LENGTH) return null
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return null
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
  if (parsed.hostname.length === 0) return null
  return parsed.href
}

/** 给按钮的无障碍名字用：来源域名；非法地址返回空串 */
export function externalDomain(raw: unknown): string {
  const url = normalizeExternalUrl(raw)
  if (!url) return ''
  try {
    return new URL(url).hostname
  } catch {
    return ''
  }
}

/** 失败码 → 给用户看的中文（不把宿主错误码原样丢给用户） */
export function externalOpenErrorCopy(code: unknown): string {
  if (code === 'INVALID_URL') return '无法打开网页：链接地址无效，只支持 http 或 https 地址。'
  if (code === 'POPUP_BLOCKED') return '无法打开网页：浏览器拦截了新窗口，请允许弹出窗口后重试。'
  return '无法打开网页：系统没有启动默认浏览器，请稍后重试。'
}

/** 订阅打开失败（宿主回包、浏览器环境失败都走这里；成功不通知） */
export function onExternalOpenFailure(listener: (text: string) => void): () => void {
  failureListeners.add(listener)
  return () => {
    failureListeners.delete(listener)
  }
}

function notifyOpenFailure(code: string): void {
  const text = externalOpenErrorCopy(code)
  for (const listener of [...failureListeners]) listener(text)
}

function hostTransport(): HostTransport | null {
  if (typeof window === 'undefined') return null
  return getHostTransport()
}

function prunePending(now: number): void {
  for (const [id, at] of pendingOpenIds) {
    if (now - at > PENDING_TTL_MS) pendingOpenIds.delete(id)
  }
  while (pendingOpenIds.size >= PENDING_LIMIT) {
    const oldest = pendingOpenIds.keys().next().value
    if (oldest === undefined) break
    pendingOpenIds.delete(oldest)
  }
}

/**
 * 打开一个外部网页。
 * - 宿主存在：发 `{v:1,type:'openExternal',id,url}`，由宿主用默认浏览器打开；失败由 `open-result` 回包走 toast。
 * - 浏览器：`window.open(url, '_blank', 'noopener,noreferrer')`。
 * 非法地址与宿主发送异常立即返回 `{ok:false}` 并通知失败订阅者。
 */
export function openExternalUrl(raw: unknown, deps: OpenExternalDeps = {}): OpenExternalResult {
  const url = normalizeExternalUrl(raw)
  if (!url) {
    notifyOpenFailure('INVALID_URL')
    return { ok: false, error: 'INVALID_URL' }
  }
  const transport = deps.transport !== undefined ? deps.transport : hostTransport()
  if (transport) {
    const now = Date.now()
    prunePending(now)
    externalSeq += 1
    const id = `external-${now.toString(36)}-${externalSeq.toString(36)}`
    pendingOpenIds.set(id, now)
    try {
      transport.postMessage({ v: 1, type: 'openExternal', id, url })
    } catch {
      pendingOpenIds.delete(id)
      notifyOpenFailure('OPEN_FAILED')
      return { ok: false, error: 'OPEN_FAILED', url }
    }
    return { ok: true, via: 'host', id, url }
  }
  const openWindow =
    deps.openWindow ??
    (typeof window !== 'undefined'
      ? (target: string, name: string, features: string) => window.open(target, name, features)
      : null)
  if (!openWindow) {
    notifyOpenFailure('OPEN_FAILED')
    return { ok: false, error: 'OPEN_FAILED', url }
  }
  // 带 noopener 时 window.open 按规范返回 null，所以这里不能把返回值当作「被拦截」。
  try {
    openWindow(url, '_blank', 'noopener,noreferrer')
  } catch {
    notifyOpenFailure('OPEN_FAILED')
    return { ok: false, error: 'OPEN_FAILED', url }
  }
  return { ok: true, via: 'browser', url }
}

/**
 * App 的宿主监听器把每条 `open-result` 交进来：
 * 只认本次发出去、还没过期的 id；成功静默，失败通知 `onExternalOpenFailure`。
 * 不是 open-result 或对不上号时返回 null（丢弃，不弹提示）。
 */
export function consumeOpenResult(payload: unknown): OpenResult | null {
  if (!payload || typeof payload !== 'object') return null
  const data = payload as { v?: unknown; type?: unknown; id?: unknown; ok?: unknown; error?: unknown }
  if (data.v !== 1 || data.type !== 'open-result' || typeof data.id !== 'string') return null
  const at = pendingOpenIds.get(data.id)
  if (at === undefined) return null
  pendingOpenIds.delete(data.id)
  if (Date.now() - at > PENDING_TTL_MS) return null
  if (data.ok === true) return { ok: true }
  const error = typeof data.error === 'string' && data.error.length > 0 ? data.error : 'OPEN_FAILED'
  notifyOpenFailure(error)
  return { ok: false, error }
}

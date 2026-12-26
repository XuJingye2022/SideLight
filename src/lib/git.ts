import { useCallback, useEffect, useRef, useState } from 'react'

import { getHostTransport, type HostTransport } from './hostBridge.ts'

/** issue #5：本地 Git 的最小白名单。页面只能发这五个动作，不能传任意命令、路径或远程地址。 */
export type GitAction = 'open' | 'status' | 'commit' | 'pull' | 'push'
export type GitBusy = GitAction | null
export type GitBranchState = 'branch' | 'unborn' | 'detached' | 'unknown'

export type GitFile = {
  path: string
  /** `git status --porcelain=v1` 的两位数 XY 码，例如 ` M`、`??`、`R ` */
  status: string
  originalPath?: string
}

export type GitStatus = {
  repoName: string
  branch: string | null
  branchState: GitBranchState
  upstream: string | null
  ahead: number
  behind: number
  files: GitFile[]
}

export type GitRepo = { name: string }

export type GitUiError = {
  code: string
  message: string
  detail?: string
}

export type GitRequest =
  | { v: 1; type: 'git-open-repo' | 'git-status' | 'git-pull' | 'git-push'; id: string }
  | { v: 1; type: 'git-commit'; id: string; message: string }

type GitResponse = {
  action: GitAction
  ok: boolean
  error?: string
  detail?: string
  data: Record<string, unknown>
}

type PendingGitRequest = {
  action: GitAction
  resolve: (response: GitResponse) => void
  timer: ReturnType<typeof setTimeout>
}

export const MAX_COMMIT_MESSAGE_LENGTH = 4000
export const GIT_REQUEST_TIMEOUT_MS = 40_000

let gitRequestSeq = 0

function nextGitId(action: GitAction): string {
  gitRequestSeq += 1
  return `git-${action}-${Date.now().toString(36)}-${gitRequestSeq.toString(36)}`
}

function recordOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

/** 白名单请求构造：未知动作、非法 id、空/超长/含 NUL 的提交信息一律拒绝；不夹带任何其他字段。 */
export function buildGitRequest(action: GitAction, id: string, rawMessage?: unknown): GitRequest | null {
  if (typeof id !== 'string' || id.length === 0 || id.length > 128) return null
  if (action === 'open') return { v: 1, type: 'git-open-repo', id }
  if (action === 'status') return { v: 1, type: 'git-status', id }
  if (action === 'pull') return { v: 1, type: 'git-pull', id }
  if (action === 'push') return { v: 1, type: 'git-push', id }
  if (action === 'commit') {
    const message = normalizeCommitMessage(rawMessage)
    if (!message || message.length > MAX_COMMIT_MESSAGE_LENGTH || message.includes('\0')) return null
    return { v: 1, type: 'git-commit', id, message }
  }
  return null
}

/** 请求 type → 唯一期望的回包 type */
export function gitResultTypeFor(action: GitAction): string {
  switch (action) {
    case 'open':
      return 'git-repo-result'
    case 'status':
      return 'git-status-result'
    case 'commit':
      return 'git-commit-result'
    case 'pull':
      return 'git-pull-result'
    case 'push':
      return 'git-push-result'
    default:
      return ''
  }
}

/**
 * 提交信息：非字符串视为空；统一换行并去掉首尾空白，保留内部换行。
 * 页面按字符计上限 4000（宿主再按 4096 字符复核），避免 Windows 命令行过长。
 */
export function normalizeCommitMessage(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw.replace(/\r\n?/g, '\n').trim()
}

export type CommitMessageProblem = 'UNSAVED' | 'EMPTY_MESSAGE' | 'MESSAGE_TOO_LONG' | 'BAD_MESSAGE'

/** 提交前的页面侧闸门：未保存优先于空消息；真正的禁用提交由组件对空/超长文案处理。 */
export function commitMessageProblem(raw: unknown, hasUnsavedChanges: boolean): CommitMessageProblem | null {
  if (hasUnsavedChanges) return 'UNSAVED'
  const message = normalizeCommitMessage(raw)
  if (!message) return 'EMPTY_MESSAGE'
  if (message.length > MAX_COMMIT_MESSAGE_LENGTH) return 'MESSAGE_TOO_LONG'
  if (message.includes('\0')) return 'BAD_MESSAGE'
  return null
}

export function parseGitRepoResult(payload: unknown): GitRepo | null {
  const data = recordOf(payload)
  if (!data || data.ok !== true) return null
  const name = typeof data.repoName === 'string' ? data.repoName.trim() : ''
  return name ? { name } : null
}

function parseCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.max(0, Math.floor(value))
}

/** 解析宿主 `git-status-result`；字段缺失/类型不对时返回 null，坏文件条目丢弃。 */
export function parseGitStatusResult(payload: unknown): GitStatus | null {
  const data = recordOf(payload)
  if (!data || data.ok !== true) return null
  const repoName = typeof data.repoName === 'string' ? data.repoName.trim() : ''
  if (!repoName) return null
  const branchState: GitBranchState =
    data.branchState === 'branch' || data.branchState === 'unborn' || data.branchState === 'detached'
      ? data.branchState
      : 'unknown'
  const rawBranch = typeof data.branch === 'string' ? data.branch.trim() : ''
  const branch = branchState === 'detached' ? null : rawBranch || null
  const rawUpstream = typeof data.upstream === 'string' ? data.upstream.trim() : ''
  const files: GitFile[] = []
  if (Array.isArray(data.files)) {
    for (const item of data.files) {
      const row = recordOf(item)
      if (!row || typeof row.path !== 'string' || row.path.length === 0) continue
      if (typeof row.status !== 'string') continue
      const status = row.status.slice(0, 2).padEnd(2, ' ')
      if (status.trim() === '') continue
      const file: GitFile = { path: row.path, status }
      if (typeof row.originalPath === 'string' && row.originalPath.length > 0) file.originalPath = row.originalPath
      files.push(file)
    }
  }
  return {
    repoName,
    branch,
    branchState,
    upstream: rawUpstream || null,
    ahead: parseCount(data.ahead),
    behind: parseCount(data.behind),
    files,
  }
}

/** 文件状态标签：冲突优先，其次重命名/复制/删除/新增/类型变更/修改/未跟踪。 */
export function gitFileStatusLabel(status: string): string {
  const xy = typeof status === 'string' ? status.slice(0, 2) : ''
  if (xy === '??') return '未跟踪'
  if (xy.includes('U') || xy === 'AA' || xy === 'DD') return '冲突'
  if (xy.includes('R')) return '重命名'
  if (xy.includes('C')) return '复制'
  if (xy.includes('D')) return '已删除'
  if (xy.includes('A')) return '新增'
  if (xy.includes('T')) return '类型变更'
  if (xy.includes('M')) return '已修改'
  return '有改动'
}

export function gitBranchLabel(status: Pick<GitStatus, 'branch' | 'branchState'>): string {
  if (status.branchState === 'detached') return '分离的 HEAD'
  if (status.branchState === 'unborn') return `${status.branch || '当前分支'}（尚无提交）`
  return status.branch || '未知分支'
}

/** ahead/behind 文案：没有上游时明确说没有，不把 0/0 误报成同步。 */
export function gitSyncLabel(status: Pick<GitStatus, 'branchState' | 'upstream' | 'ahead' | 'behind'>): string {
  if (status.branchState !== 'branch') return '未关联远程'
  if (!status.upstream) return '未设置上游'
  const counts = `领先 ${status.ahead} · 落后 ${status.behind}`
  return status.ahead === 0 && status.behind === 0 ? `${counts}（与 ${status.upstream} 同步）` : `${counts}（${status.upstream}）`
}

const ERROR_COPY: Record<string, string> = {
  GIT_NOT_FOUND: '没有找到本机 Git。请安装 Git 并加入 PATH；打开终端运行 git --version 能看到版本号即可。Sidelight 不打包、不下载、不安装 Git。',
  NOT_A_REPO: '所选文件夹不是 Git 仓库。请选择 Git 仓库根目录或其中的文件夹。',
  NO_REPO: '还没有选择 Git 仓库。请先点击「选择 Git 仓库…」。',
  NO_HOST: '桌面宿主才能使用 Git。',
  HOST_UNAVAILABLE: '无法连接桌面宿主。请重新启动 Sidelight 后再试。',
  CANCELLED: '已取消选择仓库。',
  BUSY: '上一项 Git 操作还在进行，请稍候。',
  TIMEOUT: 'Git 操作超过 30 秒，已停止。请检查网络和凭据后重试。',
  BAD_REQUEST: 'Git 请求无效。请重新打开窗口后重试。',
  BAD_RESPONSE: 'Git 返回了无法识别的结果。请更新 Sidelight 后重试。',
  OUTPUT_TOO_LARGE: 'Git 输出过长，无法在应用内显示。请先在终端处理部分改动，再刷新。',
  EXCLUDE_FAILED: '无法写入 .git/info/exclude，已停止提交，避免提交 .sidelight 缓存。请检查仓库权限后重试。',
  SIDELIGHT_TRACKED: '仓库已经跟踪 .sidelight 缓存，已停止提交。请先在终端把 .sidelight 移出版本控制，再重试。',
  UNSAVED: '当前文档还有未保存的改动。请先关闭此窗口，按 Ctrl+S 保存，再重新打开 Git 窗口后提交。未保存的内容不会被提交。',
  EMPTY_MESSAGE: '请先填写提交信息。',
  MESSAGE_TOO_LONG: `提交信息过长，最多 ${MAX_COMMIT_MESSAGE_LENGTH} 个字符。`,
  BAD_MESSAGE: '提交信息无效，请修改后重试。',
  NOTHING_TO_COMMIT: '没有可提交的改动。',
  ADD_FAILED: '暂存改动失败。请查看下方的 Git 错误信息，处理后再试。',
  COMMIT_FAILED: '提交失败。请查看下方的 Git 错误信息，处理后再试。',
  FF_ONLY_FAILED: '拉取失败：本地分支和远程分支已分叉，不能快进。请先在终端手动合并或变基；Sidelight 不会自动合并、重置或强制推送。',
  NO_REMOTE: '操作失败：仓库没有配置远程地址。请先在终端添加远程仓库。',
  PUSH_REJECTED: '推送被拒绝：远程包含本地没有的新提交。请先拉取并手动处理，再推送。Sidelight 不会强制推送。',
  AUTH_FAILED: 'Git 认证失败。请在终端完成系统凭据管理器的登录，或检查 SSH 密钥后重试。',
  NETWORK_FAILED: '无法访问远程仓库。请检查网络、远程地址和凭据后重试。',
  PULL_FAILED: '拉取失败。请查看下方的 Git 错误信息，处理后再试。',
  PUSH_FAILED: '推送失败。请查看下方的 Git 错误信息，处理后再试。',
  GIT_FAILED: 'Git 操作失败。请查看下方的 Git 错误信息，在终端处理后再试。',
}

/** 宿主错误码 → 中文可操作提示。不把英文错误码直接给用户，也不把原始 git 输出拼进主句。 */
export function gitErrorCopy(code: unknown, _detail?: unknown, action?: GitAction): string {
  if (typeof code !== 'string' || code.length === 0) return ERROR_COPY.GIT_FAILED
  if (code === 'NO_UPSTREAM') {
    if (action === 'push') return '推送失败：当前分支没有上游分支。请先在终端为该分支设置上游，再回到这里推送。'
    if (action === 'pull') return '拉取失败：当前分支没有上游分支。请先在终端为该分支设置上游，再回到这里拉取。'
    return '当前分支没有上游分支。请先在终端设置上游。'
  }
  if (code === 'GIT_FAILED' && action === 'status') {
    return '读取仓库状态失败。请确认文件夹仍是 Git 仓库，并查看下方的 Git 错误信息。'
  }
  return ERROR_COPY[code] ?? ERROR_COPY.GIT_FAILED
}

/** 错误详情只用于可展开的诊断文本；再次遮蔽 URL 内嵌凭据，去掉 NUL，限制长度。 */
export function redactGitDetail(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  let text = raw.replace(/\0/g, '').replace(/\r\n?/g, '\n').trim()
  if (!text) return undefined
  text = text.replace(/([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s/@]+@/g, '$1***@')
  if (text.length > 2400) text = `${text.slice(0, 2400)}\n…`
  return text
}

function localFailure(action: GitAction, code: string): GitResponse {
  return { action, ok: false, error: code, data: {} }
}

function uiError(response: GitResponse, action: GitAction): GitUiError {
  const code = typeof response.error === 'string' && response.error.length > 0 ? response.error : 'GIT_FAILED'
  const detail = redactGitDetail(response.detail)
  const error: GitUiError = { code, message: gitErrorCopy(code, detail, action) }
  if (detail) error.detail = detail
  return error
}

export type UseGitResult = {
  hostAvailable: boolean
  repoName: string | null
  status: GitStatus | null
  busy: GitBusy
  error: GitUiError | null
  notice: string | null
  openRepo: () => Promise<boolean>
  refresh: () => Promise<boolean>
  commit: (message: string, hasUnsavedChanges: boolean) => Promise<boolean>
  pull: () => Promise<boolean>
  push: () => Promise<boolean>
  clearError: (code?: string) => void
}

/**
 * Git 对话框的请求表：每个组件实例自己订阅宿主回包，只接受请求表里配对的 id 与结果 type。
 * 挂载时订阅、卸载时取消并清掉计时器；不碰 App 的 save-result / open-result 分支。
 */
export function useGit(): UseGitResult {
  const [transport] = useState<HostTransport | null>(() =>
    typeof window === 'undefined' ? null : getHostTransport(),
  )
  const [repoName, setRepoName] = useState<string | null>(null)
  const [status, setStatus] = useState<GitStatus | null>(null)
  const [busy, setBusy] = useState<GitBusy>(null)
  const [error, setError] = useState<GitUiError | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const pendingRef = useRef(new Map<string, PendingGitRequest>())
  const aliveRef = useRef(true)
  const busyRef = useRef<GitBusy>(null)

  useEffect(() => {
    aliveRef.current = true
    if (!transport) {
      return () => {
        aliveRef.current = false
      }
    }
    const off = transport.addEventListener((payload: unknown) => {
      const data = recordOf(payload)
      if (!data || data.v !== 1 || typeof data.type !== 'string' || typeof data.id !== 'string') return
      const pending = pendingRef.current.get(data.id)
      if (!pending) return
      if (data.type !== gitResultTypeFor(pending.action)) return
      pendingRef.current.delete(data.id)
      clearTimeout(pending.timer)
      const ok = data.ok === true
      const errorCode = typeof data.error === 'string' && data.error.length > 0 ? data.error : ok ? undefined : 'GIT_FAILED'
      const detail = typeof data.detail === 'string' ? data.detail : undefined
      pending.resolve({ action: pending.action, ok, error: errorCode, detail, data })
    })
    return () => {
      aliveRef.current = false
      busyRef.current = null
      off()
      const pending = Array.from(pendingRef.current.values())
      pendingRef.current.clear()
      for (const request of pending) {
        clearTimeout(request.timer)
        request.resolve(localFailure(request.action, 'CANCELLED'))
      }
    }
  }, [transport])

  const request = useCallback(
    (action: GitAction, rawMessage?: unknown): Promise<GitResponse> => {
      if (!transport) return Promise.resolve(localFailure(action, 'NO_HOST'))
      const id = nextGitId(action)
      const message = buildGitRequest(action, id, rawMessage)
      if (!message) return Promise.resolve(localFailure(action, 'BAD_MESSAGE'))
      return new Promise<GitResponse>((resolve) => {
        const timer = setTimeout(() => {
          if (!pendingRef.current.delete(id)) return
          resolve(localFailure(action, 'TIMEOUT'))
        }, GIT_REQUEST_TIMEOUT_MS)
        pendingRef.current.set(id, { action, resolve, timer })
        try {
          transport.postMessage(message)
        } catch {
          pendingRef.current.delete(id)
          clearTimeout(timer)
          resolve(localFailure(action, 'HOST_UNAVAILABLE'))
        }
      })
    },
    [transport],
  )

  const begin = useCallback((action: GitAction): boolean => {
    if (!aliveRef.current || busyRef.current !== null) return false
    busyRef.current = action
    setBusy(action)
    return true
  }, [])

  const end = useCallback(() => {
    busyRef.current = null
    if (aliveRef.current) setBusy(null)
  }, [])

  const fetchStatus = useCallback(
    async (fallbackName?: string): Promise<boolean> => {
      const response = await request('status')
      if (!aliveRef.current) return false
      if (!response.ok) {
        setError(uiError(response, 'status'))
        return false
      }
      const parsed = parseGitStatusResult(response.data)
      if (!parsed) {
        setError({ code: 'BAD_RESPONSE', message: gitErrorCopy('BAD_RESPONSE', undefined, 'status') })
        return false
      }
      setRepoName(parsed.repoName || fallbackName || 'Git 仓库')
      setStatus(parsed)
      setError(null)
      return true
    },
    [request],
  )

  const openRepo = useCallback(async (): Promise<boolean> => {
    if (!transport) {
      setError({ code: 'NO_HOST', message: gitErrorCopy('NO_HOST') })
      return false
    }
    if (!begin('open')) return false
    setError(null)
    setNotice(null)
    const response = await request('open')
    if (!aliveRef.current) return false
    if (!response.ok) {
      if (response.error !== 'CANCELLED') setError(uiError(response, 'open'))
      end()
      return false
    }
    const repo = parseGitRepoResult(response.data)
    if (!repo) {
      setError({ code: 'BAD_RESPONSE', message: gitErrorCopy('BAD_RESPONSE', undefined, 'open') })
      end()
      return false
    }
    setRepoName(repo.name)
    setStatus(null)
    busyRef.current = 'status'
    setBusy('status')
    await fetchStatus(repo.name)
    if (!aliveRef.current) return false
    end()
    return true
  }, [transport, begin, request, fetchStatus, end])

  const refresh = useCallback(async (): Promise<boolean> => {
    if (!transport) {
      setError({ code: 'NO_HOST', message: gitErrorCopy('NO_HOST') })
      return false
    }
    if (!repoName) {
      setError({ code: 'NO_REPO', message: gitErrorCopy('NO_REPO') })
      return false
    }
    if (!begin('status')) return false
    setError(null)
    setNotice(null)
    const ok = await fetchStatus(repoName)
    if (!aliveRef.current) return false
    end()
    return ok
  }, [transport, repoName, begin, fetchStatus, end])

  const commit = useCallback(
    async (rawMessage: string, hasUnsavedChanges: boolean): Promise<boolean> => {
      if (!transport) {
        setError({ code: 'NO_HOST', message: gitErrorCopy('NO_HOST') })
        return false
      }
      if (busyRef.current !== null) return false
      const problem = commitMessageProblem(rawMessage, hasUnsavedChanges)
      if (problem) {
        setNotice(null)
        setError({ code: problem, message: gitErrorCopy(problem, undefined, 'commit') })
        return false
      }
      if (!repoName) {
        setError({ code: 'NO_REPO', message: gitErrorCopy('NO_REPO') })
        return false
      }
      if (!begin('commit')) return false
      setError(null)
      setNotice(null)
      const response = await request('commit', rawMessage)
      if (!aliveRef.current) return false
      if (!response.ok) {
        setError(uiError(response, 'commit'))
        end()
        return false
      }
      setNotice('已提交。')
      const refreshed = await fetchStatus(repoName)
      if (!aliveRef.current) return false
      if (!refreshed) setNotice('已提交，但刷新状态失败。请点击「刷新」。')
      end()
      return true
    },
    [transport, repoName, begin, request, fetchStatus, end],
  )

  const remote = useCallback(
    async (action: 'pull' | 'push'): Promise<boolean> => {
      if (!transport) {
        setError({ code: 'NO_HOST', message: gitErrorCopy('NO_HOST') })
        return false
      }
      if (!repoName) {
        setError({ code: 'NO_REPO', message: gitErrorCopy('NO_REPO') })
        return false
      }
      if (!begin(action)) return false
      setError(null)
      setNotice(null)
      const response = await request(action)
      if (!aliveRef.current) return false
      if (!response.ok) {
        setError(uiError(response, action))
        end()
        return false
      }
      const doneNotice = action === 'pull' ? '拉取完成。' : '推送完成。'
      setNotice(doneNotice)
      const refreshed = await fetchStatus(repoName)
      if (!aliveRef.current) return false
      if (!refreshed) setNotice(`${doneNotice}但刷新状态失败，请点击「刷新」。`)
      end()
      return true
    },
    [transport, repoName, begin, request, fetchStatus, end],
  )

  const pull = useCallback(() => remote('pull'), [remote])
  const push = useCallback(() => remote('push'), [remote])
  const clearError = useCallback((code?: string) => {
    setError((current) => (current && (!code || current.code === code) ? null : current))
  }, [])

  return {
    hostAvailable: transport !== null,
    repoName,
    status,
    busy,
    error,
    notice,
    openRepo,
    refresh,
    commit,
    pull,
    push,
    clearError,
  }
}

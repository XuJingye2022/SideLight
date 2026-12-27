/**
 * 本地 Git 的页面侧协议（工作区 token 版）。
 *
 * 页面只发固定动作 + 当前工作区的随机 token（`Workspace.hostToken`）；宿主按 token 查自己的工作区根表，
 * 页面不能传仓库路径、命令、参数或远程地址。Git 目标永远是当前工作区。
 * 这里的 `GitClient` 不依赖 React：App 层只建一个控制器（`gitController.ts`），状态栏与 Git 对话框共用。
 */
import type { HostTransport } from './hostBridge.ts'

export type GitAction = 'inspect' | 'init' | 'commit' | 'pull' | 'push'
export type GitBusy = GitAction | null
export type GitBranchState = 'branch' | 'unborn' | 'detached' | 'unknown'

export type GitFile = {
  path: string
  /** 与 git porcelain 同形的两位 XY 码（v2 的 `.` 已换算成空格），例如 ` M`、`??`、`R `、`UU` */
  status: string
  originalPath?: string
}

/** `git-inspect` 的解析结果。`installed=false` 时后面的字段都没有意义。 */
export type GitInspect = {
  installed: boolean
  isRepo: boolean
  workspaceName: string | null
  repoName: string | null
  insideParent: boolean
  bare: boolean
  branch: string | null
  branchState: GitBranchState
  /** 已配置的上游（如 `origin/main`）；`upstreamGone=true` 表示配置还在但远程跟踪引用不见了 */
  upstream: string | null
  upstreamGone: boolean
  ahead: number
  behind: number
  merging: boolean
  rebasing: boolean
  cherryPicking: boolean
  /** 所有改动（冲突 + 修改 + 暂存 + 未跟踪；同一文件只出现一次） */
  files: GitFile[]
  conflicts: GitFile[]
  staged: GitFile[]
  modified: GitFile[]
  untracked: GitFile[]
  remotes: string[]
}

export type GitUiError = {
  code: string
  message: string
  detail?: string
  /** 哪一类请求失败；用于「失败 → 重试」把动作送回原来的按钮 */
  action?: GitAction
}

export type GitRequest =
  | { v: 1; type: 'git-inspect' | 'git-init' | 'git-pull' | 'git-push'; id: string; token: string }
  | { v: 1; type: 'git-commit'; id: string; token: string; message: string }

export type GitResponse = {
  action: GitAction
  ok: boolean
  error?: string
  detail?: string
  data: Record<string, unknown>
}

export type GitInitResult = { initialized: boolean; already: boolean; repoName: string }

type PendingGitRequest = {
  action: GitAction
  resultType: string
  resolve: (response: GitResponse) => void
  timer: ReturnType<typeof setTimeout>
}

export const MAX_COMMIT_MESSAGE_LENGTH = 4000
export const GIT_REQUEST_TIMEOUT_MS = 40_000
/** inspect 依次跑几条只读命令，给它比单次写操作略长的页面侧预算。 */
export const GIT_INSPECT_TIMEOUT_MS = 60_000
export const GIT_ACTIONS: readonly GitAction[] = ['inspect', 'init', 'commit', 'pull', 'push']

let gitRequestSeq = 0

function nextGitId(action: GitAction): string {
  gitRequestSeq += 1
  return `git-${action}-${Date.now().toString(36)}-${gitRequestSeq.toString(36)}`
}

function recordOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

/** 宿主签发的 token 形如 64 位十六进制（见 hostWorkspace.ts 的随机 token）。 */
export function isValidGitToken(token: unknown): token is string {
  return typeof token === 'string' && /^[0-9a-fA-F]{64}$/.test(token)
}

/**
 * 白名单请求构造：只允许五种动作与一个合法 token；只有提交信息是页面提供的文本。
 * 不携带路径、命令、参数、分支、远程地址或 force 标志。
 */
export function buildGitRequest(action: GitAction, id: string, token: string, rawMessage?: unknown): GitRequest | null {
  if (typeof id !== 'string' || id.length === 0 || id.length > 128) return null
  if (!isValidGitToken(token)) return null
  if (action === 'inspect') return { v: 1, type: 'git-inspect', id, token }
  if (action === 'init') return { v: 1, type: 'git-init', id, token }
  if (action === 'pull') return { v: 1, type: 'git-pull', id, token }
  if (action === 'push') return { v: 1, type: 'git-push', id, token }
  if (action === 'commit') {
    const message = normalizeCommitMessage(rawMessage)
    if (!message || message.length > MAX_COMMIT_MESSAGE_LENGTH || message.includes('\0')) return null
    return { v: 1, type: 'git-commit', id, token, message }
  }
  return null
}

/** 请求 type → 唯一期望的回包 type */
export function gitResultTypeFor(action: GitAction): string {
  return GIT_ACTIONS.includes(action) ? `git-${action}-result` : ''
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

function parseCount(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.max(0, Math.floor(value))
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function parseGitFiles(value: unknown): GitFile[] {
  const out: GitFile[] = []
  if (!Array.isArray(value)) return out
  for (const item of value) {
    const row = recordOf(item)
    if (!row || typeof row.path !== 'string' || row.path.length === 0) continue
    if (typeof row.status !== 'string') continue
    const status = row.status.slice(0, 2).padEnd(2, ' ')
    if (status.trim() === '') continue
    const file: GitFile = { path: row.path, status }
    if (typeof row.originalPath === 'string' && row.originalPath.length > 0) file.originalPath = row.originalPath
    out.push(file)
  }
  return out
}

function isConflictStatus(status: string): boolean {
  return status.includes('U') || status === 'AA' || status === 'DD'
}

/**
 * 解析宿主 `git-inspect-result`。缺字段/类型不对时返回 null；坏文件条目丢弃。
 * 未安装与「不是仓库」都是 ok:true 的正常检查结果，不是错误。
 */
export function parseGitInspectResult(payload: unknown): GitInspect | null {
  const data = recordOf(payload)
  if (!data || data.ok !== true) return null
  if (typeof data.installed !== 'boolean') return null
  const empty: GitInspect = {
    installed: data.installed,
    isRepo: false,
    workspaceName: text(data.workspaceName) || null,
    repoName: null,
    insideParent: false,
    bare: false,
    branch: null,
    branchState: 'unknown',
    upstream: null,
    upstreamGone: false,
    ahead: 0,
    behind: 0,
    merging: false,
    rebasing: false,
    cherryPicking: false,
    files: [],
    conflicts: [],
    staged: [],
    modified: [],
    untracked: [],
    remotes: [],
  }
  if (!data.installed) return empty
  if (typeof data.isRepo !== 'boolean') return null
  if (!data.isRepo) return empty
  const repoName = text(data.repoName)
  if (!repoName) return null
  const files = parseGitFiles(data.files)
  const conflicts = Array.isArray(data.conflicts) ? parseGitFiles(data.conflicts) : files.filter((file) => isConflictStatus(file.status))
  const untracked = Array.isArray(data.untracked) ? parseGitFiles(data.untracked) : files.filter((file) => file.status === '??')
  const staged = Array.isArray(data.staged)
    ? parseGitFiles(data.staged)
    : files.filter((file) => file.status !== '??' && !isConflictStatus(file.status) && file.status[0] !== ' ')
  const modified = Array.isArray(data.modified)
    ? parseGitFiles(data.modified)
    : files.filter((file) => file.status !== '??' && !isConflictStatus(file.status) && file.status[1] !== ' ')
  const rawBranchState = data.branchState
  const branchState: GitBranchState =
    rawBranchState === 'branch' || rawBranchState === 'unborn' || rawBranchState === 'detached' || rawBranchState === 'unknown'
      ? rawBranchState
      : 'unknown'
  const branch = branchState === 'detached' ? null : text(data.branch) || null
  const remotes: string[] = []
  if (Array.isArray(data.remotes)) {
    for (const item of data.remotes) {
      if (typeof item === 'string' && item.trim().length > 0) remotes.push(item.trim())
    }
  }
  return {
    ...empty,
    isRepo: true,
    repoName,
    insideParent: data.insideParent === true,
    bare: data.bare === true,
    branch,
    branchState,
    upstream: text(data.upstream) || null,
    upstreamGone: data.upstreamGone === true && text(data.upstream).length > 0,
    ahead: parseCount(data.ahead),
    behind: parseCount(data.behind),
    merging: data.merging === true,
    rebasing: data.rebasing === true,
    cherryPicking: data.cherryPicking === true,
    files,
    conflicts,
    staged,
    modified,
    untracked,
    remotes,
  }
}

/** 解析宿主 `git-init-result`。 */
export function parseGitInitResult(payload: unknown): GitInitResult | null {
  const data = recordOf(payload)
  if (!data || data.ok !== true) return null
  const repoName = text(data.repoName)
  if (!repoName) return null
  return {
    initialized: data.initialized === true,
    already: data.already === true,
    repoName,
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

export function gitBranchLabel(status: Pick<GitInspect, 'branch' | 'branchState'>): string {
  if (status.branchState === 'detached') return '分离的 HEAD'
  if (status.branchState === 'unborn') return `${status.branch || '当前分支'}（尚无提交）`
  if (status.branchState === 'unknown') return '未知分支'
  return status.branch || '未知分支'
}

/** ahead/behind 文案：没有上游时明确说没有，不把 0/0 误报成同步；上游已删除单独说。 */
export function gitSyncLabel(status: Pick<GitInspect, 'branchState' | 'upstream' | 'upstreamGone' | 'ahead' | 'behind'>): string {
  if (status.branchState !== 'branch') return '未关联远程'
  if (!status.upstream) return '未设置上游'
  if (status.upstreamGone) return `上游 ${status.upstream} 已删除`
  const counts = `领先 ${status.ahead} · 落后 ${status.behind}`
  return status.ahead === 0 && status.behind === 0 ? `${counts}（与 ${status.upstream} 同步）` : `${counts}（${status.upstream}）`
}

export type GitRemotePlan =
  | { kind: 'origin'; remote: 'origin' }
  | { kind: 'single'; remote: string }
  | { kind: 'none' }
  | { kind: 'ambiguous' }

/** 首次发布推到哪里：有 origin 用 origin；只有一个远程用它；零个/多个且无 origin 不猜。 */
export function gitPublishRemote(remotes: readonly string[]): GitRemotePlan {
  const unique = Array.from(new Set(remotes.map((name) => name.trim()).filter((name) => name.length > 0)))
  if (unique.includes('origin')) return { kind: 'origin', remote: 'origin' }
  if (unique.length === 0) return { kind: 'none' }
  if (unique.length === 1) return { kind: 'single', remote: unique[0] }
  return { kind: 'ambiguous' }
}

const ERROR_COPY: Record<string, string> = {
  GIT_NOT_FOUND: '没有找到本机 Git。请先安装 Git 并加入 PATH，再确认终端里运行 git --version 能看到版本号。Sidelight 不打包、不下载、不安装 Git。',
  NOT_A_REPO: '当前文件夹不是 Git 仓库。可以点击「初始化 Git」在这里新建仓库。',
  NO_HOST: '桌面宿主才能使用 Git。请在 Windows 或 macOS 桌面应用中打开文件夹。',
  HOST_UNAVAILABLE: '无法连接桌面宿主。请重新启动 Sidelight 后再试。',
  BAD_TOKEN: '当前文件夹的会话已失效。请重新打开文件夹后再试。',
  WORKSPACE_GONE: '当前文件夹已经不存在。请重新打开文件夹后再试。',
  INSIDE_PARENT_REPO: '当前文件夹位于上级 Git 仓库内，不是独立的仓库。Sidelight 不会在这里初始化嵌套仓库，也不会改动上级仓库。请在终端处理，或打开仓库根文件夹。',
  BARE_REPO: '当前文件夹是裸仓库，没有可编辑的工作区文件。',
  ALREADY_REPO: '当前文件夹已经是 Git 仓库，无需重复初始化。',
  INIT_FAILED: '初始化 Git 仓库失败。请查看下方的 Git 错误信息，在终端处理后再试。',
  BUSY: '上一项 Git 操作还在进行，请稍候。',
  TIMEOUT: 'Git 操作超过 30 秒，已停止。请检查网络和凭据后重试。',
  BAD_REQUEST: 'Git 请求无效。请重新打开窗口后重试。',
  BAD_RESPONSE: 'Git 返回了无法识别的结果。请更新 Sidelight 后重试。',
  OUTPUT_TOO_LARGE: 'Git 输出过长，无法在应用内显示。请先在终端处理部分改动，再刷新。',
  EXCLUDE_FAILED: '无法写入 .git/info/exclude，已停止提交，避免提交 .sidelight 缓存。请检查仓库权限后重试。',
  SIDELIGHT_TRACKED: '仓库已经跟踪 .sidelight 缓存，已停止提交。请先在终端把 .sidelight 移出版本控制，再重试。',
  IDENTITY_MISSING: 'Git 还没有配置提交者身份。请在终端设置 user.name 与 user.email 后重试，例如：git config --global user.name "你的名字"、git config --global user.email "you@example.com"。',
  UNSAVED: '当前文档还有未保存的改动。保存成功后才能提交；请先保存文档再重试。',
  EMPTY_MESSAGE: '请先填写提交信息。',
  MESSAGE_TOO_LONG: `提交信息过长，最多 ${MAX_COMMIT_MESSAGE_LENGTH} 个字符。`,
  BAD_MESSAGE: '提交信息无效，请修改后重试。',
  NOTHING_TO_COMMIT: '没有可提交的改动。',
  ADD_FAILED: '暂存改动失败。请查看下方的 Git 错误信息，处理后再试。',
  COMMIT_FAILED: '提交失败。请查看下方的 Git 错误信息，处理后再试。',
  FF_ONLY_FAILED: '拉取失败：本地分支和远程分支已分叉，不能快进。请先在终端手动合并或变基；Sidelight 不会自动合并、重置或强制推送。',
  NO_REMOTE: '仓库没有配置远程地址。请先在终端添加远程仓库，再回来发布分支。',
  MULTIPLE_REMOTES: '仓库有多个远程地址，且没有名为 origin 的远程。Sidelight 不猜测推送目标；请先在终端为当前分支设置上游。',
  DETACHED_HEAD: '当前处于分离的 HEAD 状态，不能提交或推送。请先在终端切换到一个分支。',
  UNBORN_BRANCH: '当前分支还没有提交，无法推送。请先提交至少一次。',
  PUSH_REJECTED: '推送被拒绝：远程包含本地没有的新提交。请先拉取并手动处理，再推送。Sidelight 不会强制推送。',
  AUTH_FAILED: 'Git 认证失败。请在终端完成系统凭据管理器的登录，或检查 SSH 密钥后重试。',
  NETWORK_FAILED: '无法访问远程仓库。请检查网络、远程地址和凭据后重试。',
  PULL_FAILED: '拉取失败。请查看下方的 Git 错误信息，处理后再试。',
  PUSH_FAILED: '推送失败。请查看下方的 Git 错误信息，处理后再试。',
  GIT_FAILED: 'Git 操作失败。请查看下方的 Git 错误信息，在终端处理后再试。',
  INSTALL_COPY: 'Sidelight 不打包、不下载、不安装 Git。请从 Git 官网安装 Git，再确认终端里运行 git --version 能看到版本号。安装后重新打开 Sidelight。',
}

/** 宿主错误码 → 中文可操作提示。不把英文错误码直接给用户，也不把原始 git 输出拼进主句。 */
export function gitErrorCopy(code: unknown, _detail?: unknown, action?: GitAction): string {
  if (typeof code !== 'string' || code.length === 0) return ERROR_COPY.GIT_FAILED
  if (code === 'NO_UPSTREAM') {
    if (action === 'push') return '推送失败：当前分支没有上游分支，也没有可用的远程。请先在终端为当前分支设置上游，再回来推送。'
    if (action === 'pull') return '拉取失败：当前分支没有上游分支。请先在终端为该分支设置上游，再回来拉取。'
    return '当前分支没有上游分支。请先在终端设置上游。'
  }
  if (code === 'GIT_FAILED' && action === 'inspect') {
    return '读取 Git 状态失败。请确认文件夹仍是 Git 仓库，并查看下方的 Git 错误信息。'
  }
  if (code === 'GIT_FAILED' && action === 'init') return ERROR_COPY.INIT_FAILED
  return ERROR_COPY[code] ?? ERROR_COPY.GIT_FAILED
}

/** 安装说明（Git 对话框里显示；不执行任何安装命令、不下载）。 */
export const GIT_INSTALL_GUIDE = [
  ERROR_COPY.INSTALL_COPY,
  'Windows：从 https://git-scm.com/download/win 下载安装，安装选项保持默认即可。',
  'macOS：在终端运行 xcode-select --install，或从 https://git-scm.com/download/mac 安装。',
  '安装完成后，在终端运行 git --version。能看到版本号后，回到 Sidelight 点击「刷新」。',
].join('\n')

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

/** 宿主回包 → 页面错误对象（含脱敏后的 detail 与失败的动作）。 */
export function gitUiError(response: GitResponse, action: GitAction = response.action): GitUiError {
  const code = typeof response.error === 'string' && response.error.length > 0 ? response.error : 'GIT_FAILED'
  const detail = redactGitDetail(response.detail)
  const error: GitUiError = { code, message: gitErrorCopy(code, detail, action), action }
  if (detail) error.detail = detail
  return error
}

/**
 * 一条 HostTransport 上的 Git 请求客户端：按 id + 期望回包 type 配对；超时按动作给默认失败。
 * 始终 resolve（不 reject），调用方只需判断 ok；销毁时把在飞请求以 CANCELLED 结束并摘监听。
 */
export class GitClient {
  private readonly transport: HostTransport
  private readonly pending = new Map<string, PendingGitRequest>()
  private off: (() => void) | null = null
  private closed = false

  constructor(transport: HostTransport) {
    this.transport = transport
    this.off = transport.addEventListener((payload: unknown) => this.receive(payload))
  }

  private receive(payload: unknown): void {
    const data = recordOf(payload)
    if (!data || data.v !== 1 || typeof data.type !== 'string' || typeof data.id !== 'string') return
    const pending = this.pending.get(data.id)
    if (!pending || pending.resultType !== data.type) return
    this.pending.delete(data.id)
    clearTimeout(pending.timer)
    const ok = data.ok === true
    const error = typeof data.error === 'string' && data.error.length > 0 ? data.error : ok ? undefined : 'GIT_FAILED'
    const detail = typeof data.detail === 'string' ? data.detail : undefined
    pending.resolve({ action: pending.action, ok, error, detail, data })
  }

  request(action: GitAction, token: string, rawMessage?: string): Promise<GitResponse> {
    if (this.closed) return Promise.resolve(localFailure(action, 'CANCELLED'))
    if (!isValidGitToken(token)) return Promise.resolve(localFailure(action, 'BAD_TOKEN'))
    const id = nextGitId(action)
    const message = buildGitRequest(action, id, token, rawMessage)
    if (!message) return Promise.resolve(localFailure(action, 'BAD_MESSAGE'))
    const timeoutMs = action === 'inspect' ? GIT_INSPECT_TIMEOUT_MS : GIT_REQUEST_TIMEOUT_MS
    return new Promise<GitResponse>((resolve) => {
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return
        resolve(localFailure(action, 'TIMEOUT'))
      }, timeoutMs)
      this.pending.set(id, { action, resultType: `${action === 'commit' ? 'git-commit' : `git-${action}`}-result`, resolve, timer })
      try {
        this.transport.postMessage(message)
      } catch {
        this.pending.delete(id)
        clearTimeout(timer)
        resolve(localFailure(action, 'HOST_UNAVAILABLE'))
      }
    })
  }

  dispose(): void {
    if (this.closed) return
    this.closed = true
    this.off?.()
    this.off = null
    const pending = Array.from(this.pending.values())
    this.pending.clear()
    for (const request of pending) {
      clearTimeout(request.timer)
      request.resolve(localFailure(request.action, 'CANCELLED'))
    }
  }
}

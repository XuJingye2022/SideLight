/**
 * Git 状态栏的纯状态机：输入宿主 inspect 结果、文档保存态与当前操作，输出状态标签、主按钮、禁用与色调。
 * 不读时钟、不发请求、不碰 DOM；控制器（App 层）与测试共用它。
 *
 * 优先顺序（高 → 低）：
 *  1. 没有桌面工作区/旧工作区没有 hostToken：隐藏，或显示一次性「重新打开文件夹以启用 Git」提示。
 *  2. 没有检查结果：检查中，或检查失败 → 重试。
 *  3. 未找到 Git → 安装说明。
 *  4. 正在执行的写操作（初始化/提交/拉取/推送）→ 全部禁用；手动刷新中保留旧状态，只禁用。
 *  5. 上一次写操作失败 → 重试（沿用旧标签以外单独显示失败状态，直到重试/手动刷新）。
 *  6. 不是仓库 → 初始化 Git。
 *  7. 裸仓库 / 位于上级仓库 → 查看。
 *  8. 合并、变基、拣选提交、冲突 → 查看且禁用（不自动解决）。
 *  9. 分离的 HEAD → 查看。
 * 10. 有未保存改动且仓库干净 → 保存并提交；仓库有改动 → 提交 N。
 * 11. 上游已删除 → 发布分支；分叉 → 查看（拉取与推送停用）；仅落后 → 拉取 N；仅领先 → 推送 N。
 * 12. 无上游：有 origin 或唯一远程 → 发布分支；无远程 → 未配置远程（查看）；多远程且无 origin → 未设置上游（查看）。
 * 13. 已初始化、无提交、无改动且文档已保存 → 已初始化 · 无提交（刷新）。
 * 14. 其余干净且同步 → 刷新。
 */
import { gitPublishRemote, type GitAction, type GitBusy, type GitInspect, type GitUiError } from './git.ts'

export type GitWorkspaceKind = 'none' | 'fsa' | 'host'
export type GitTone = 'ok' | 'warn' | 'error' | 'info' | 'muted'
export type GitUiAction =
  | 'install'
  | 'init'
  | 'commit'
  | 'save-and-commit'
  | 'push'
  | 'pull'
  | 'publish'
  | 'refresh'
  | 'view'
  | 'retry'
  | 'reopen'

export type GitUiStateName =
  | 'hidden'
  | 'missing-token'
  | 'checking'
  | 'inspect-failed'
  | 'not-installed'
  | 'not-repo'
  | 'inside-parent'
  | 'bare'
  | 'rebase'
  | 'merge'
  | 'cherry-pick'
  | 'conflict'
  | 'detached'
  | 'busy'
  | 'failed'
  | 'unsaved-clean'
  | 'dirty'
  | 'diverged'
  | 'behind'
  | 'ahead'
  | 'no-upstream-publish'
  | 'no-remote'
  | 'no-upstream-ambiguous'
  | 'upstream-gone-publish'
  | 'synced'
  | 'unborn-clean'

export type GitUiInput = {
  /** none=没有打开文件夹；fsa=浏览器/旧 FSA 工作区没有宿主 token；host=桌面宿主工作区 */
  workspace: GitWorkspaceKind
  /** 最近一次成功的 inspect；刷新失败/刷新中仍保留旧值 */
  status: GitInspect | null
  /** 当前进行中的请求（含 inspect） */
  busy: GitBusy
  /** 最近一次失败；写操作失败会给出「重试」，inspect 失败且旧状态还在时只标记陈旧 */
  error: GitUiError | null
  /** 当前文档有未保存改动 */
  unsaved: boolean
  /** 当前文档正在保存（宿主写回） */
  saving?: boolean
  /** 当前工作区至少完成过一次检查（成功或失败） */
  checked: boolean
}

export type GitUiPrimary = {
  action: GitUiAction
  label: string
  disabled: boolean
}

export type GitUiState = {
  visible: boolean
  state: GitUiStateName
  label: string
  tone: GitTone
  primary: GitUiPrimary
  /** 有旧状态时的后台刷新：标签保留，主按钮禁用 */
  refreshing: boolean
  /** 最近一次刷新失败，界面仍显示上次状态 */
  stale: boolean
  /** 工具提示：解释状态或失败原因 */
  hint?: string
  /** 主按钮失败后应按下的动作（retry 状态下有效）：inspect/init/commit/pull/push */
  retry?: GitAction
  /** 脏文件数量（files 里不同路径数） */
  changed: number
  error: GitUiError | null
  dismissible?: boolean
}

const TONE_BY_BUSY: Record<Exclude<GitBusy, null>, GitTone> = {
  inspect: 'info',
  init: 'info',
  commit: 'info',
  pull: 'info',
  push: 'info',
}

function base(
  state: GitUiStateName,
  label: string,
  tone: GitTone,
  action: GitUiAction,
  primaryLabel: string,
  extra: Partial<GitUiState> = {},
): GitUiState {
  return {
    visible: true,
    state,
    label,
    tone,
    primary: { action, label: primaryLabel, disabled: false },
    refreshing: false,
    stale: false,
    changed: 0,
    error: null,
    ...extra,
  }
}

function hidden(): GitUiState {
  return {
    visible: false,
    state: 'hidden',
    label: '',
    tone: 'muted',
    primary: { action: 'view', label: '', disabled: true },
    refreshing: false,
    stale: false,
    changed: 0,
    error: null,
  }
}

function withPrimary(state: GitUiState, patch: Partial<GitUiPrimary>): GitUiState {
  return { ...state, primary: { ...state.primary, ...patch } }
}

function inspectFailure(error: GitUiError | null): GitUiState {
  return base('inspect-failed', '读取 Git 状态失败', 'error', 'retry', '重试', {
    retry: 'inspect',
    hint: error?.message,
    error,
  })
}

function blockedByOperation(status: GitInspect): GitUiState | null {
  const conflicts = status.conflicts.length > 0
  if (status.rebasing) {
    return base('rebase', conflicts ? '正在变基 · 有冲突' : '正在变基', conflicts ? 'error' : 'warn', 'view', '查看', {
      primary: { action: 'view', label: '查看', disabled: true },
      hint: '正在变基。请在终端完成或中止变基；Sidelight 不会自动继续、重置或合并。',
    })
  }
  if (status.merging) {
    return base('merge', conflicts ? '正在合并 · 有冲突' : '正在合并', conflicts ? 'error' : 'warn', 'view', '查看', {
      primary: { action: 'view', label: '查看', disabled: true },
      hint: '正在合并。请在终端解决冲突并完成提交；Sidelight 不会自动合并或提交。',
    })
  }
  if (status.cherryPicking) {
    return base('cherry-pick', conflicts ? '正在拣选提交 · 有冲突' : '正在拣选提交', conflicts ? 'error' : 'warn', 'view', '查看', {
      primary: { action: 'view', label: '查看', disabled: true },
      hint: '正在拣选提交。请在终端完成或中止；Sidelight 不会自动继续。',
    })
  }
  if (conflicts) {
    return base('conflict', '有合并冲突', 'error', 'view', '查看', {
      primary: { action: 'view', label: '查看', disabled: true },
      hint: '仓库里有冲突文件。请在终端解决冲突并提交；Sidelight 不会自动解决。',
    })
  }
  return null
}

/** 纯函数：deriveGitUi(input) → 状态栏要显示的状态、主按钮与禁用。 */
export function deriveGitUi(input: GitUiInput): GitUiState {
  const { status, busy, error, checked } = input

  if (input.workspace === 'none') return hidden()
  if (input.workspace === 'fsa') {
    return base('missing-token', '重新打开文件夹以启用 Git', 'info', 'reopen', '重新打开…', {
      dismissible: true,
      hint: '这个文件夹没有桌面宿主的工作区凭据。用「打开文件夹…」重新打开它即可启用 Git；不需要选择 Git 仓库。',
    })
  }

  // 还没有成功结果：检查中，或检查失败 → 重试。
  if (!status) {
    if (busy === 'inspect' || (!checked && !error)) {
      return {
        ...base('checking', '正在检查 Git…', 'muted', 'refresh', '检查中…', { refreshing: true }),
        primary: { action: 'refresh', label: '检查中…', disabled: true },
      }
    }
    if (error && error.action && error.action !== 'inspect') return failedState(error)
    return inspectFailure(error)
  }

  const changed = status.files.length
  const counts = { changed }

  if (!status.installed) {
    return base('not-installed', '未找到 Git', 'error', 'install', '安装说明', {
      hint: error?.message ?? '需要先安装本机 Git。点击「安装说明」查看步骤。',
      error,
    })
  }

  // 正在执行的写操作：状态名 busy，全部禁用。
  if (busy && busy !== 'inspect') return busyState(busy, status, error)

  // 刷新保留旧状态：读取中仍显示旧标签，只禁用主按钮。
  if (busy === 'inspect') {
    const current = { ...deriveStable(input, counts), changed }
    return {
      ...current,
      refreshing: true,
      error,
      primary: { ...current.primary, disabled: true },
    }
  }

  // 上一次写操作失败 → 重试（直到重试或手动刷新清掉 error）。
  if (error && error.action && error.action !== 'inspect') return failedState(error, counts, status)

  const stable = { ...deriveStable(input, counts), changed }
  if (error) return { ...stable, stale: true, error }
  return stable
}

function failedState(error: GitUiError, counts = { changed: 0 }, status: GitInspect | null = null): GitUiState {
  const action = error.action && error.action !== 'inspect' ? error.action : null
  const label =
    action === 'init'
      ? '初始化失败'
      : action === 'commit'
        ? '提交失败'
        : action === 'pull'
          ? '拉取失败'
          : action === 'push'
            ? '推送失败'
            : 'Git 操作失败'
  return base('failed', label, 'error', 'retry', '重试', {
    retry: action ?? 'inspect',
    hint: error.message,
    error,
    ...counts,
    ...(status ? { stale: false } : {}),
  })
}

function busyState(busy: Exclude<GitBusy, null | 'inspect'>, status: GitInspect, error: GitUiError | null): GitUiState {
  const pendingLabel =
    busy === 'init' ? '正在初始化 Git…' : busy === 'commit' ? '正在提交…' : busy === 'pull' ? '正在拉取…' : '正在推送…'
  const buttonLabel = busy === 'init' ? '初始化中…' : busy === 'commit' ? '提交中…' : busy === 'pull' ? '拉取中…' : '推送中…'
  const state = base('busy', pendingLabel, TONE_BY_BUSY[busy], busy, buttonLabel, {
    changed: status.files.length,
    error,
    hint: 'Git 操作进行中，完成前按钮不可用。',
  })
  return withPrimary(state, { disabled: true })
}

function deriveStable(input: GitUiInput, counts: { changed: number }): GitUiState {
  const status = input.status as GitInspect
  const { error } = input
  const hasUnsaved = input.unsaved || input.saving === true
  const { changed } = counts
  const hintFromError = error?.message

  if (!status.isRepo) {
    return base('not-repo', '不是 Git 仓库', 'info', 'init', '初始化 Git', {
      hint: '点击「初始化 Git」只在当前文件夹新建仓库。不会自动提交、添加远程或修改 .gitignore。',
      error,
    })
  }
  if (status.bare) {
    return base('bare', '裸仓库', 'warn', 'view', '查看', {
      hint: '当前文件夹是裸仓库，没有可编辑的工作区文件。Sidelight 不会在这里提交、拉取或推送。',
      error,
    })
  }
  if (status.insideParent) {
    return base('inside-parent', '位于上级仓库', 'warn', 'view', '查看', {
      hint: `当前文件夹位于上级 Git 仓库「${status.repoName ?? 'Git 仓库'}」内。Sidelight 不会在这里初始化嵌套仓库，也不会改动上级仓库。`,
      error,
    })
  }
  const blocked = blockedByOperation(status)
  if (blocked) return { ...blocked, changed, error }

  if (status.branchState === 'detached') {
    return base('detached', '分离的 HEAD', 'warn', 'view', '查看', {
      hint: '当前不在任何分支上。请在终端切换到一个分支后再提交或推送。',
      error,
    })
  }

  // 以下分支可操作：仓库改动 → 提交；文档未保存且仓库干净 → 保存并提交。
  if (changed > 0) {
    return base('dirty', '有未提交的改动', 'warn', 'commit', `提交 ${changed}`, {
      hint: hasUnsaved ? '提交前会先保存当前文档。' : `暂存全部改动并提交到本地仓库；不会自动推送。`,
      error,
    })
  }
  if (hasUnsaved) {
    return base('unsaved-clean', '文档有未保存改动', 'info', 'save-and-commit', '保存并提交', {
      hint: '点击后先保存当前文档；保存成功后再提交。保存取消或失败时不会提交。',
      error,
    })
  }
  if (status.branchState === 'unborn') {
    return base('unborn-clean', '已初始化 · 无提交', 'muted', 'refresh', '刷新', {
      hint: hintFromError ?? '仓库已初始化，还没有提交。新增或修改文件后就可以提交。',
      error,
    })
  }
  if (status.upstream && status.upstreamGone) {
    return base('upstream-gone-publish', '上游已删除', 'warn', 'publish', '发布分支', {
      hint: status.upstream
        ? `上游 ${status.upstream} 已不存在。点击「发布分支」会把当前分支推送到可用的远程并重新设置上游。`
        : undefined,
      error,
    })
  }

  const { ahead, behind } = status
  if (ahead > 0 && behind > 0) {
    return base('diverged', `分叉 · 领先 ${ahead} · 落后 ${behind}`, 'warn', 'view', '查看', {
      hint: '本地和远程都有新提交。拉取和推送已停用；请在终端处理分叉。Sidelight 不会自动合并、变基或强制推送。',
      error,
    })
  }
  if (behind > 0) {
    return base('behind', `落后 ${behind}`, 'warn', 'pull', `拉取 ${behind}`, {
      hint: '从上游拉取新提交（只快进）。分叉时不会自动合并。',
      error,
    })
  }
  if (ahead > 0) {
    const upstream = status.upstream ? `到 ${status.upstream}` : '到远程'
    return base('ahead', `领先 ${ahead}`, 'info', 'push', `推送 ${ahead}`, {
      hint: `把本地提交推送${upstream}。不会强制推送。`,
      error,
    })
  }

  if (!status.upstream) {
    const plan = gitPublishRemote(status.remotes)
    if (plan.kind === 'none') {
      return base('no-remote', '未配置远程', 'warn', 'view', '查看', {
        hint: hintFromError ?? '仓库没有配置远程地址。请先在终端添加远程仓库，再回来发布分支。',
        error,
      })
    }
    if (plan.kind === 'ambiguous') {
      return base('no-upstream-ambiguous', '未设置上游', 'warn', 'view', '查看', {
        hint: hintFromError ?? '仓库有多个远程地址且没有 origin。Sidelight 不会猜测推送目标；请先在终端为当前分支设置上游。',
        error,
      })
    }
    return base('no-upstream-publish', '分支尚未发布', 'info', 'publish', '发布分支', {
      hint: `首次发布：推送到 ${plan.remote} 并为当前分支设置上游。不会强制推送。`,
      error,
    })
  }

  return base('synced', '已同步', 'ok', 'refresh', '刷新', {
    hint: status.upstream ? `与 ${status.upstream} 同步。点「刷新」重新读取本地状态；不会在后台联网 fetch。` : undefined,
    error,
  })
}

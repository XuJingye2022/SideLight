import { useRef, useState, type FormEvent } from 'react'

import {
  GIT_INSTALL_GUIDE,
  MAX_COMMIT_MESSAGE_LENGTH,
  commitMessageProblem,
  gitBranchLabel,
  gitErrorCopy,
  gitFileStatusLabel,
  gitPublishRemote,
  gitSyncLabel,
  type GitBusy,
  type GitInspect,
  type GitUiError,
} from '../lib/git.ts'
import type { GitUiState, GitWorkspaceKind } from '../lib/gitState.ts'
import { useDialogFocus } from './useDialogFocus.ts'
import type { GitCommitOutcome } from './GitCommitBox.tsx'

type Props = {
  open: boolean
  onClose: () => void
  /** 当前工作区形态：none=没有打开文件夹；fsa=旧 FSA 工作区没有宿主 token；host=桌面宿主工作区 */
  workspace: GitWorkspaceKind
  workspaceName?: string | null
  /** App 层状态控制器推导出的状态（与状态栏同一份） */
  ui: GitUiState
  status: GitInspect | null
  error: GitUiError | null
  notice: string | null
  hasUnsavedChanges: boolean
  busy: GitBusy
  onRefresh: () => void | Promise<unknown>
  onInit: () => void | Promise<unknown>
  onPull: () => void | Promise<unknown>
  onPush: () => void | Promise<unknown>
  onRetry: () => void
  /** 与状态栏提交框同一入口：若文档有未保存改动，先保存成功再提交 */
  onCommit: (message: string) => Promise<GitCommitOutcome>
}

const BUSY_COPY: Record<Exclude<GitBusy, null>, string> = {
  inspect: '正在读取 Git 状态…',
  init: '正在初始化 Git 仓库…',
  commit: '正在提交改动…',
  pull: '正在从远程拉取…',
  push: '正在推送到远程…',
}

/**
 * Git 对话框：从「文件 → Git…」或状态栏「Git…」打开，按需懒加载。
 * 不再选择仓库：目标永远是当前打开的工作区（宿主按 token 解析）。状态、轮询与操作全部来自 App 层控制器。
 */
export function GitDialog({
  open,
  onClose,
  workspace,
  workspaceName,
  ui,
  status,
  error,
  notice,
  hasUnsavedChanges,
  busy,
  onRefresh,
  onInit,
  onPull,
  onPush,
  onRetry,
  onCommit,
}: Props) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const messageRef = useRef<HTMLTextAreaElement | null>(null)
  const [message, setMessage] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  useDialogFocus(open, dialogRef)

  if (!open) return null

  const working = busy !== null || submitting
  const normalized = message.replace(/\r\n?/g, '\n').trim()
  const isRepo = Boolean(status && status.isRepo)
  const realRepo = isRepo && !(status?.bare ?? false)
  const insideParent = Boolean(status?.insideParent)
  const blockedOps = Boolean(
    status && (status.merging || status.rebasing || status.cherryPicking || status.conflicts.length > 0),
  )
  const unborn = status?.branchState === 'unborn'
  const detached = status?.branchState === 'detached'
  const hasChanges = Boolean(status && status.files.length > 0)
  const upstreamOk = Boolean(status && status.upstream && !status.upstreamGone)
  const plan = status ? gitPublishRemote(status.remotes) : { kind: 'none' as const }
  const publishable = Boolean(!upstreamOk && status && (status.upstreamGone || plan.kind === 'origin' || plan.kind === 'single'))
  const repoReady = Boolean(realRepo && !insideParent && !blockedOps && !detached)
  const canCommit =
    repoReady &&
    !working &&
    (hasChanges || hasUnsavedChanges) &&
    normalized.length > 0 &&
    normalized.length <= MAX_COMMIT_MESSAGE_LENGTH &&
    !normalized.includes('\0')
  const canPull = Boolean(
    realRepo && !insideParent && !blockedOps && status?.branchState === 'branch' && upstreamOk && status.ahead === 0,
  )
  const canPush = Boolean(
    realRepo &&
      !insideParent &&
      !blockedOps &&
      status &&
      status.branchState === 'branch' &&
      ((upstreamOk && status.ahead > 0 && status.behind === 0) || (!upstreamOk && publishable)),
  )
  const canInit = Boolean(status && status.installed && !status.isRepo)
  const canRefresh = workspace === 'host'
  const canRetry = ui.state === 'failed'
  const showCommitForm = workspace === 'host' && realRepo && !insideParent && !blockedOps && !detached

  const submit = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault()
    if (submittingRef.current || working) return
    const bare = commitMessageProblem(message, false)
    if (bare) {
      setLocalError(gitErrorCopy(bare, undefined, 'commit'))
      return
    }
    if (!canCommit) return
    submittingRef.current = true
    setSubmitting(true)
    setLocalError(null)
    let outcome: GitCommitOutcome
    try {
      outcome = await onCommit(normalized)
    } catch {
      outcome = { ok: false, error: '提交失败。请重试。' }
    }
    submittingRef.current = false
    setSubmitting(false)
    // 提交中 textarea 被 disabled，焦点会掉到 body；等它重新启用后还回输入框（焦点陷阱才不会漏）。
    window.setTimeout(() => {
      const area = messageRef.current
      if (area && !area.disabled) area.focus()
    }, 0)
    if (outcome.ok) {
      setMessage('')
      setLocalError(null)
    } else if (outcome.error) {
      setLocalError(outcome.error)
    }
  }

  const reload = () => {
    if (!working) void onRefresh()
  }

  const shownError = error ?? (localError ? { code: 'LOCAL', message: localError } : null)

  return (
    <div
      className="overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="dialog git-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="git-dialog-title"
        aria-busy={working}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.stopPropagation()
            if (!submittingRef.current) onClose()
          }
        }}
      >
        <h2 id="git-dialog-title">Git 版本管理</h2>
        <p className="dialog-note">
          使用本机 Git 手动提交、拉取和推送。Sidelight 不打包、不下载、不安装 Git，也不保存凭据；不会自动同步、自动合并或强制推送。
        </p>

        {shownError && (
          <div className="git-error" role="alert">
            <p>{shownError.message}</p>
            {shownError.detail && (
              <pre className="git-detail" tabIndex={0} aria-label="Git 错误详情">
                {shownError.detail}
              </pre>
            )}
          </div>
        )}
        {notice && (
          <p className="git-notice" role="status">
            {notice}
          </p>
        )}
        {busy && (
          <p className="git-busy" role="status" aria-live="polite">
            {BUSY_COPY[busy]}
          </p>
        )}

        {workspace === 'none' && (
          <div className="git-empty">
            <p className="git-empty-title">还没有打开文件夹。</p>
            <p className="dialog-note">
              请先用「文件 → 打开文件夹…」打开一个文件夹。Git 只对当前打开的文件夹生效，不需要另外选择仓库。
            </p>
          </div>
        )}

        {workspace === 'fsa' && (
          <div className="git-empty">
            <p className="git-empty-title">这个文件夹没有启用桌面 Git。</p>
            <p className="dialog-note">
              它是在浏览器里打开的旧工作区，没有桌面宿主的工作区凭据。请用「文件 → 打开文件夹…」重新打开它；Sidelight 不会弹出第二个仓库选择器。
            </p>
          </div>
        )}

        {workspace === 'host' && (
          <>
            <div className="git-context" aria-label="Git 目标">
              <div className="git-context-row">
                <span className="git-context-key">当前文件夹</span>
                <span className="git-context-val">{status?.workspaceName ?? workspaceName ?? '当前文件夹'}</span>
              </div>
              {isRepo && status?.repoName && (
                <div className="git-context-row">
                  <span className="git-context-key">仓库根</span>
                  <span className="git-context-val">
                    {status.repoName}
                    {insideParent && <span className="git-flag git-flag-warn">上级仓库</span>}
                    {status.bare && <span className="git-flag git-flag-warn">裸仓库</span>}
                    {isRepo && !insideParent && !stateIsBlocked(ui.state) && <span className="git-flag">当前文件夹</span>}
                  </span>
                </div>
              )}
            </div>

            {!status && !error && (
              <p className="git-status-placeholder dialog-note">正在检查 Git…</p>
            )}
            {!status && error && (
              <p className="dialog-note git-status-placeholder">还没有读到 Git 状态。修复上面的问题后点「重试」或「刷新」。</p>
            )}

            {status && !status.installed && (
              <div className="git-install" role="note">
                <h3 className="git-section-title">安装 Git</h3>
                {GIT_INSTALL_GUIDE.split('\n').map((line) => (
                  <p key={line} className="dialog-note git-install-line">
                    {line}
                  </p>
                ))}
              </div>
            )}

            {status && status.installed && !status.isRepo && (
              <div className="git-empty">
                <p className="git-empty-title">当前文件夹不是 Git 仓库。</p>
                <p className="dialog-note">
                  点击「初始化 Git」只在当前文件夹新建仓库。不会自动提交、添加远程或修改 .gitignore；.sidelight/ 只写进 .git/info/exclude。
                </p>
              </div>
            )}

            {status && isRepo && (
              <>
                <div className="git-state-line">
                  <span className="git-context-key">状态</span>
                  <span className={`git-state-chip git-tone-${ui.tone}`} data-git-state={ui.state}>
                    <span className="git-dot" aria-hidden="true" />
                    {ui.label}
                    {ui.stale && <span className="git-stale">上次</span>}
                  </span>
                </div>

                {insideParent && (
                  <p className="git-warning" role="note">
                    当前文件夹位于上级 Git 仓库「{status.repoName}」内，不是独立的仓库。Sidelight 不会在这里初始化嵌套仓库，也不会提交、拉取或推送上级仓库。下面只读显示上级仓库的状态；请在终端处理，或打开仓库根文件夹。
                  </p>
                )}
                {status.bare && (
                  <p className="git-warning" role="note">
                    当前文件夹是裸仓库，没有可编辑的工作区文件。Sidelight 不会在这里提交、拉取或推送。
                  </p>
                )}
                {blockedOps && !insideParent && (
                  <p className="git-warning" role="note">
                    仓库正在合并、变基或拣选提交，或存在未解决的冲突。Sidelight 不会自动合并、继续变基、重置或提交；请在终端处理，下面的按钮已停用。
                  </p>
                )}
                {detached && !insideParent && (
                  <p className="git-warning" role="note">
                    当前处于分离的 HEAD 状态，不能从这里提交或推送。请在终端切换到一个分支后再回来。
                  </p>
                )}

                {!status.bare && (
                  <div className="git-summary">
                    <span className="git-summary-item">
                      <strong>分支</strong>
                      {gitBranchLabel(status)}
                    </span>
                    <span className="git-summary-item">
                      <strong>同步</strong>
                      {gitSyncLabel(status)}
                    </span>
                  </div>
                )}

                {status.files.length > 0 && (
                  <section className="git-files-section" aria-labelledby="git-files-title">
                    <h3 id="git-files-title" className="git-section-title">
                      {insideParent ? '上级仓库的修改文件' : '修改文件'} <span className="git-count">{status.files.length}</span>
                    </h3>
                    <p className="git-groups dialog-note">
                      冲突 {status.conflicts.length} · 已暂存 {status.staged.length} · 未暂存修改 {status.modified.length} · 未跟踪{' '}
                      {status.untracked.length}
                    </p>
                    <ul className="git-files" aria-label="修改文件列表">
                      {status.files.map((file, index) => (
                        <li key={`${file.status}:${file.path}:${index}`} className="git-file">
                          <span className="git-file-path" title={file.path}>
                            {file.originalPath ? `${file.originalPath} → ${file.path}` : file.path}
                          </span>
                          <span className="git-file-tag">{gitFileStatusLabel(file.status)}</span>
                        </li>
                      ))}
                    </ul>
                  </section>
                )}
                {status.files.length === 0 && !status.bare && !insideParent && (
                  <p className="git-clean">
                    {unborn ? '仓库已初始化，还没有提交。' : '工作区干净，没有待提交的改动。'}
                  </p>
                )}

                {hasUnsavedChanges && showCommitForm && (
                  <p className="git-warning" role="note">
                    当前文档还有未保存的改动。点「提交」时会先保存当前文档；保存取消或失败时不会提交。
                  </p>
                )}

                {showCommitForm && (
                  <form id="git-commit-form" className="git-commit" onSubmit={(event) => void submit(event)} noValidate>
                    <label className="git-field-label" htmlFor="git-commit-message">
                      提交信息
                    </label>
                    <textarea
                      ref={messageRef}
                      id="git-commit-message"
                      className="dialog-textarea git-message"
                      rows={3}
                      maxLength={MAX_COMMIT_MESSAGE_LENGTH}
                      value={message}
                      placeholder="简要说明这次改动"
                      spellCheck={false}
                      disabled={working}
                      aria-describedby="git-commit-hint"
                      onChange={(event) => {
                        setMessage(event.target.value)
                        if (localError) setLocalError(null)
                      }}
                    />
                    <p id="git-commit-hint" className="dialog-note git-commit-hint">
                      提交会先暂存全部改动（git add -A），再提交到本地仓库；不会自动推送。.sidelight/ 不进入版本控制。
                      {hasUnsavedChanges ? ' 当前文档有未保存改动，提交前会先保存。' : ''}
                    </p>
                  </form>
                )}
              </>
            )}

            {workspace === 'host' && (
              <div className="git-actions" role="group" aria-label="Git 操作">
                <button
                  type="submit"
                  form="git-commit-form"
                  className="primary"
                  data-git-op="commit"
                  disabled={!canCommit}
                  title={!repoReady ? '只有独立、干净可操作的分支才能提交' : !hasChanges && !hasUnsavedChanges ? '没有可提交的改动' : undefined}
                >
                  {busy === 'commit' || submitting ? '提交中…' : '提交'}
                </button>
                <button type="button" data-git-op="pull" onClick={() => void onPull()} disabled={working || !canPull}>
                  {busy === 'pull' ? '拉取中…' : '拉取'}
                </button>
                <button type="button" data-git-op="push" onClick={() => void onPush()} disabled={working || !canPush}>
                  {busy === 'push' ? '推送中…' : !upstreamOk && publishable ? '发布分支' : '推送'}
                </button>
                <button type="button" data-git-op="refresh" onClick={reload} disabled={working || !canRefresh}>
                  {busy === 'inspect' ? '刷新中…' : '刷新'}
                </button>
                <button type="button" data-git-op="init" onClick={() => void onInit()} disabled={working || !canInit}>
                  {busy === 'init' ? '初始化中…' : '初始化 Git'}
                </button>
                <button type="button" data-git-op="retry" onClick={onRetry} disabled={working || !canRetry}>
                  重试
                </button>
              </div>
            )}
          </>
        )}

        <div className="dialog-actions git-dialog-footer">
          <button type="button" onClick={onClose} disabled={submitting}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}

function stateIsBlocked(state: GitUiState['state']): boolean {
  return state === 'rebase' || state === 'merge' || state === 'cherry-pick' || state === 'conflict'
}

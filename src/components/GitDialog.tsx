import { useEffect, useRef, useState, type FormEvent } from 'react'

import {
  MAX_COMMIT_MESSAGE_LENGTH,
  gitBranchLabel,
  gitFileStatusLabel,
  gitSyncLabel,
  normalizeCommitMessage,
  useGit,
  type GitBusy,
} from '../lib/git.ts'
import { useDialogFocus } from './useDialogFocus.ts'

type Props = {
  open: boolean
  /** 当前文档未保存或正在保存：提交请求在页面上就被拦住，不交给宿主。 */
  hasUnsavedChanges: boolean
  onClose: () => void
}

const BUSY_COPY: Record<Exclude<GitBusy, null>, string> = {
  open: '正在等待选择仓库…',
  status: '正在读取仓库状态…',
  commit: '正在提交改动…',
  pull: '正在从远程拉取…',
  push: '正在推送到远程…',
}

/**
 * Git 对话框：独立于右栏，从「文件 → Git…」按需加载。
 * 全程手动：打开仓库、刷新状态、提交、拉取（仅快进）、推送。没有自动同步。
 */
export function GitDialog({ open, hasUnsavedChanges, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const [message, setMessage] = useState('')
  const {
    hostAvailable,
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
  } = useGit()
  useDialogFocus(open, dialogRef)

  // 保存完成后，之前点「提交」留下的 UNSAVED 提示不再成立，立即收起。
  useEffect(() => {
    if (!hasUnsavedChanges && error?.code === 'UNSAVED') clearError('UNSAVED')
  }, [hasUnsavedChanges, error?.code, clearError])

  if (!open) return null

  const normalized = normalizeCommitMessage(message)
  const canCommit = busy === null && status !== null && normalized.length > 0 && normalized.length <= MAX_COMMIT_MESSAGE_LENGTH

  const chooseRepo = async () => {
    const opened = await openRepo()
    if (opened) setMessage('')
  }

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canCommit) return
    const ok = await commit(message, hasUnsavedChanges)
    if (ok) setMessage('')
  }

  return (
    <div
      className="overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        className="dialog git-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="git-dialog-title"
        aria-busy={busy !== null}
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            event.stopPropagation()
            onClose()
          }
        }}
      >
        <h2 id="git-dialog-title">Git 版本管理</h2>
        <p className="dialog-note">
          使用本机 Git 手动提交、拉取和推送。Sidelight 不打包、不下载、不安装 Git，也不保存凭据；不会自动同步或强制推送。
        </p>

        {error && (
          <div className="git-error" role="alert">
            <p>{error.message}</p>
            {error.detail && (
              <pre className="git-detail" tabIndex={0} aria-label="Git 错误详情">
                {error.detail}
              </pre>
            )}
          </div>
        )}
        {notice && (
          <p className="git-notice" role="status">
            {notice}
          </p>
        )}
        {busy && !notice && (
          <p className="git-busy" role="status" aria-live="polite">
            {BUSY_COPY[busy]}
          </p>
        )}

        {!hostAvailable && (
          <div className="git-empty">
            <p className="git-empty-title">桌面宿主才能使用 Git。</p>
            <p className="dialog-note">浏览器预览不能访问本机 Git。请使用 Windows 或 macOS 桌面应用。</p>
          </div>
        )}

        {hostAvailable && !repoName && (
          <div className="git-empty">
            <p className="git-empty-title">还没有选择 Git 仓库。</p>
            <p className="dialog-note">请选择一个本机文件夹。Sidelight 会用本机 Git 找到它所在的仓库；认证由系统凭据管理器负责。</p>
            <button type="button" className="primary git-pick" onClick={() => void chooseRepo()} disabled={busy !== null}>
              {busy === 'open' ? '等待选择…' : '选择 Git 仓库…'}
            </button>
          </div>
        )}

        {hostAvailable && repoName && (
          <>
            <div className="git-repo-head">
              <h3 className="git-repo-name">{repoName}</h3>
              <button type="button" className="git-change-repo" onClick={() => void chooseRepo()} disabled={busy !== null}>
                更换仓库…
              </button>
            </div>

            {status ? (
              <>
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

                {status.files.length === 0 ? (
                  <p className="git-clean">工作区干净，没有待提交的改动。</p>
                ) : (
                  <section className="git-files-section" aria-labelledby="git-files-title">
                    <h3 id="git-files-title" className="git-section-title">
                      修改文件 <span className="git-count">{status.files.length}</span>
                    </h3>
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
              </>
            ) : (
              <p className="dialog-note git-status-placeholder">
                {busy === 'status' ? '正在读取仓库状态…' : '还没有读取到仓库状态。请点击「刷新」重试。'}
              </p>
            )}

            {hasUnsavedChanges && error?.code !== 'UNSAVED' && (
              <p className="git-warning" role="alert">
                当前文档还有未保存的改动。请先关闭此窗口，按 Ctrl+S 保存，再重新打开后提交。未保存的内容不会被提交。
              </p>
            )}

            <form className="git-commit" onSubmit={(event) => void submit(event)}>
              <label className="git-field-label" htmlFor="git-commit-message">
                提交信息
              </label>
              <textarea
                id="git-commit-message"
                className="dialog-textarea git-message"
                rows={3}
                maxLength={MAX_COMMIT_MESSAGE_LENGTH}
                value={message}
                placeholder="简要说明这次改动"
                spellCheck={false}
                disabled={busy !== null}
                aria-describedby="git-commit-hint"
                onChange={(event) => setMessage(event.target.value)}
              />
              <p id="git-commit-hint" className="dialog-note git-commit-hint">
                提交会先暂存全部改动（git add -A），再提交到本地仓库；不会自动推送。.sidelight/ 不进入版本控制。
              </p>
              <div className="git-actions">
                <button type="submit" className="primary" disabled={!canCommit}>
                  {busy === 'commit' ? '提交中…' : '提交'}
                </button>
                <button type="button" onClick={() => void pull()} disabled={busy !== null || status === null}>
                  {busy === 'pull' ? '拉取中…' : '拉取'}
                </button>
                <button type="button" onClick={() => void push()} disabled={busy !== null || status === null}>
                  {busy === 'push' ? '推送中…' : '推送'}
                </button>
                <button type="button" onClick={() => void refresh()} disabled={busy !== null}>
                  {busy === 'status' ? '刷新中…' : '刷新'}
                </button>
              </div>
            </form>
          </>
        )}

        <div className="dialog-actions git-dialog-footer">
          <button type="button" onClick={onClose}>
            关闭
          </button>
        </div>
      </div>
    </div>
  )
}

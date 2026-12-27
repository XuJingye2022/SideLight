import type { GitUiAction, GitUiState } from '../lib/gitState.ts'

type Props = {
  ui: GitUiState
  /** 旧 FSA 工作区的一次性提示已被手动收起（仅当前工作区有效） */
  hintDismissed?: boolean
  onAction: (action: GitUiAction) => void
  onOpenDialog: () => void
  onDismissHint?: () => void
}

/**
 * 状态栏右侧的 Git 区域：状态标签 + 主按钮 + 「Git…」。
 * 纯展示，所有状态来自 App 层的 deriveGitUi；点击只把动作交回 App。
 * 24px 点击口径见 styles.css 的 `.status-git button`；窄窗下标签可截断，按钮不换行不溢出。
 */
export function StatusGit({ ui, hintDismissed = false, onAction, onOpenDialog, onDismissHint }: Props) {
  if (!ui.visible) return null
  if (ui.state === 'missing-token' && hintDismissed) return null
  const primaryDisabled = ui.primary.disabled || ui.refreshing || ui.state === 'busy'
  return (
    <span
      className={`status-git git-tone-${ui.tone}`}
      data-git-state={ui.state}
      data-git-tone={ui.tone}
      data-git-action={ui.primary.action}
    >
      <span className="git-status-label" title={ui.hint ?? ui.label}>
        <span className="git-dot" aria-hidden="true" />
        <span className="git-status-text">{ui.label}</span>
        {ui.refreshing && ui.state !== 'checking' && (
          <span className="git-refreshing" title="正在读取最新状态；下面仍显示上次结果">
            刷新中…
          </span>
        )}
        {ui.stale && (
          <span className="git-stale" title="刷新失败，下面显示的是上次读取的状态">
            上次
          </span>
        )}
      </span>
      <button
        type="button"
        className={`git-primary${ui.state === 'missing-token' ? ' git-primary-hint' : ''}`}
        data-git-action={ui.primary.action}
        disabled={primaryDisabled}
        title={ui.hint ?? undefined}
        onClick={() => onAction(ui.primary.action)}
      >
        {ui.primary.label}
      </button>
      <button
        type="button"
        className="git-more"
        aria-label="打开 Git 窗口"
        aria-haspopup="dialog"
        title="打开 Git 窗口：查看分支、文件列表与手动操作"
        onClick={onOpenDialog}
      >
        Git…
      </button>
      {ui.state === 'missing-token' && (
        <button
          type="button"
          className="git-hint-dismiss"
          aria-label="关闭提示：重新打开文件夹以启用 Git"
          title="关闭提示（当前文件夹不再显示）"
          onClick={onDismissHint}
        >
          ×
        </button>
      )}
      {/* 只在离散操作状态播报；定时静默刷新不会重复打扰屏幕阅读器。 */}
      <span className="git-live" role="status" aria-live="polite">
        {ui.state === 'busy' || ui.state === 'failed' || ui.state === 'not-installed' || ui.state === 'inspect-failed'
          ? ui.label
          : ''}
      </span>
    </span>
  )
}

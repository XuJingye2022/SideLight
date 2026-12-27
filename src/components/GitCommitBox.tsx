import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react'

import { MAX_COMMIT_MESSAGE_LENGTH, commitMessageProblem, gitErrorCopy, normalizeCommitMessage } from '../lib/git.ts'

export type GitCommitOutcome = { ok: boolean; error?: string }

type Props = {
  /** 当前分支（显示用） */
  branchLabel: string
  /** 仓库已有的改动文件数 */
  changed: number
  /** 当前文档还有未保存改动：确认时会先保存 */
  needsSave: boolean
  /** 上一次 Git 提交失败的原因（保存在控制器里） */
  error?: string | null
  onCancel: () => void
  /** App 负责：先保存当前文档，成功后再提交；保存取消/失败返回 { ok:false, error } 且不提交。 */
  onSubmit: (message: string) => Promise<GitCommitOutcome>
}

/**
 * 锚定在状态栏上的小提交框（不遮住正文）：分支/改动数、textarea、取消/提交。
 * Esc 关闭、Ctrl/Cmd+Enter 提交、Tab 在框内循环；打开时焦点进 textarea，关闭后回原按钮。
 * 只在打开时挂载，所以每次打开都是一份空草稿。
 */
export function GitCommitBox({ branchLabel, changed, needsSave, error, onCancel, onSubmit }: Props) {
  const [message, setMessage] = useState('')
  const [localError, setLocalError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const submittingRef = useRef(false)
  const onSubmitRef = useRef(onSubmit)
  onSubmitRef.current = onSubmit
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const timer = window.setTimeout(() => {
      const area = textareaRef.current
      if (area) {
        area.focus()
        const end = area.value.length
        try {
          area.setSelectionRange(end, end)
        } catch {
          // 极旧浏览器不支持 selection API 时只聚焦
        }
      }
    }, 0)
    return () => {
      window.clearTimeout(timer)
      submittingRef.current = false
      // 关闭后焦点回触发按钮；若它在提交成功后恰好禁用，退到状态栏可用的 Git 按钮。
      window.requestAnimationFrame(() => {
        const fallback =
          document.querySelector<HTMLElement>('.status-bar .git-primary:not([disabled])') ??
          document.querySelector<HTMLElement>('.status-bar .git-more')
        if (opener && opener !== document.body && document.contains(opener) && !(opener as HTMLButtonElement).disabled) {
          opener.focus()
        } else {
          fallback?.focus()
        }
      })
    }
  }, [])

  // 焦点不在框内（例如点过页面别处）时，Esc 也先关闭这个小提交框；模态保存确认框开着时让给确认框。
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return
      if (submittingRef.current) return
      if (document.querySelector('.overlay')) return
      const root = rootRef.current
      const active = document.activeElement
      if (root && active instanceof HTMLElement && root.contains(active)) return
      event.preventDefault()
      event.stopPropagation()
      onCancelRef.current()
    }
    window.addEventListener('keydown', onWindowKeyDown)
    return () => window.removeEventListener('keydown', onWindowKeyDown)
  }, [])

  const focusMessageSoon = () => {
    // 提交中 textarea 被 disabled，浏览器会把焦点丢到 body；等 React 重新启用它后再聚焦。
    window.setTimeout(() => {
      const area = textareaRef.current
      if (area && !area.disabled) area.focus()
    }, 0)
  }

  const submit = async (event?: FormEvent<HTMLFormElement>) => {
    event?.preventDefault()
    if (submittingRef.current) return
    const problem = commitMessageProblem(message, false)
    if (problem) {
      setLocalError(gitErrorCopy(problem, undefined, 'commit'))
      textareaRef.current?.focus()
      return
    }
    const normalized = normalizeCommitMessage(message)
    submittingRef.current = true
    setSubmitting(true)
    setLocalError(null)
    let outcome: GitCommitOutcome
    try {
      outcome = await onSubmitRef.current(normalized)
    } catch {
      outcome = { ok: false, error: '提交失败。请重试。' }
    }
    submittingRef.current = false
    setSubmitting(false)
    if (outcome.ok) {
      setMessage('')
      setLocalError(null)
    } else if (outcome.error) {
      setLocalError(outcome.error)
      focusMessageSoon()
    } else {
      // Git 错误由 App 的控制器带回来（error prop）；把焦点还给输入框方便重试。
      focusMessageSoon()
    }
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault()
      event.stopPropagation()
      if (!submittingRef.current) onCancelRef.current()
      return
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.nativeEvent.isComposing) {
      event.preventDefault()
      void submit()
      return
    }
    if (event.key !== 'Tab') return
    const root = rootRef.current
    if (!root) return
    const items = Array.from(root.querySelectorAll<HTMLElement>('textarea:not([disabled]), button:not([disabled])'))
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    const active = document.activeElement
    if (event.shiftKey && (active === first || !(active instanceof HTMLElement) || !root.contains(active))) {
      event.preventDefault()
      last.focus()
    } else if (!event.shiftKey && (active === last || !(active instanceof HTMLElement) || !root.contains(active))) {
      event.preventDefault()
      first.focus()
    }
  }

  const shownError = localError ?? error ?? null
  const summary = `${branchLabel}${changed > 0 ? ` · ${changed} 个改动` : needsSave ? ' · 先保存文档' : ''}`
  const canSubmit = !submitting && normalizeCommitMessage(message).length > 0

  return (
    <div
      ref={rootRef}
      className="git-commit-pop"
      role="dialog"
      aria-modal="false"
      aria-labelledby="git-commit-pop-title"
      aria-describedby="git-commit-pop-hint"
      aria-busy={submitting}
      onKeyDown={onKeyDown}
    >
      <div className="git-commit-pop-head">
        <h3 id="git-commit-pop-title" className="git-commit-pop-title">
          提交改动
        </h3>
        <span className="git-commit-pop-summary" title="提交目标是当前文件夹的仓库">
          {summary}
        </span>
      </div>
      <form onSubmit={(event) => void submit(event)}>
        <label className="git-field-label" htmlFor="git-commit-box-message">
          提交信息
        </label>
        <textarea
          ref={textareaRef}
          id="git-commit-box-message"
          className="dialog-textarea git-message git-commit-pop-message"
          rows={3}
          maxLength={MAX_COMMIT_MESSAGE_LENGTH}
          value={message}
          placeholder="简要说明这次改动"
          spellCheck={false}
          disabled={submitting}
          aria-describedby="git-commit-pop-hint"
          onChange={(event) => {
            setMessage(event.target.value)
            if (localError) setLocalError(null)
          }}
        />
        <p id="git-commit-pop-hint" className="dialog-note git-commit-hint">
          {needsSave ? '先保存当前文档，保存成功后再提交。' : '暂存全部改动并提交到本地。'}
          不会自动推送；.sidelight/ 不进入版本控制。Ctrl+Enter 提交，Esc 取消。
        </p>
        {shownError && (
          <p className="git-pop-error" role="alert">
            {shownError}
          </p>
        )}
        <div className="git-commit-pop-actions">
          <button type="button" onClick={() => !submitting && onCancel()} disabled={submitting}>
            取消
          </button>
          <button type="submit" className="primary" disabled={!canSubmit}>
            {submitting ? '提交中…' : '提交'}
          </button>
        </div>
      </form>
    </div>
  )
}

/**
 * App 层的 Git 状态控制器（唯一一套状态与轮询；状态栏和 Git 对话框共用）。
 *
 * - 请求只带当前工作区 token；每次操作取一个序号，回包时 token 或序号变了就丢弃（旧回包不落状态）。
 * - 刷新时机：token/宿主变化、每次 Git 操作结束、保存成功（saveTick）、窗口 focus、页面可见时每 25 秒。
 *   不在每次按键或文档 dirty 翻转时刷新；不后台 fetch（ahead/behind 来自本地跟踪引用）。
 * - 刷新保留旧状态：inspect 进行中/失败不会把旧 status 清空，只有 token 变化才清空。
 * - 失败保持到下一次手动动作/手动刷新（自动刷新在错误态下跳过，避免把「重试」冲掉）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import type { HostTransport } from './hostBridge.ts'
import {
  GitClient,
  commitMessageProblem,
  gitErrorCopy,
  gitUiError,
  isValidGitToken,
  normalizeCommitMessage,
  parseGitInitResult,
  parseGitInspectResult,
  type GitAction,
  type GitBusy,
  type GitInspect,
  type GitUiError,
} from './git.ts'

export const GIT_AUTO_REFRESH_MS = 25_000
/** focus + visibilitychange 常一起触发，合并成一次刷新。 */
export const GIT_AUTO_MIN_GAP_MS = 1_200

export type GitController = {
  /** 最近一次成功的 inspect（刷新失败时保留旧值） */
  status: GitInspect | null
  busy: GitBusy
  error: GitUiError | null
  notice: string | null
  checked: boolean
  refresh: () => Promise<boolean>
  init: () => Promise<boolean>
  /** 调用方负责先保存当前文档（保存成功后才可调用 commit）。 */
  commit: (message: string) => Promise<boolean>
  pull: () => Promise<boolean>
  push: () => Promise<boolean>
}

type ActionWithoutInspect = Exclude<GitAction, 'inspect'>

export function useGitController(args: {
  host: HostTransport | null
  /** 当前桌面工作区的 hostToken；FSA/未打开为 null */
  token: string | null
  /** 每次保存成功后 +1 的计数器（App 的 finishSaved / 宿主写回成功会推它） */
  saveTick?: number
}): GitController {
  const host = args.host
  const rawToken = args.token
  const token = rawToken && isValidGitToken(rawToken) ? rawToken : null
  const saveTick = args.saveTick ?? 0

  const [status, setStatus] = useState<GitInspect | null>(null)
  const [busy, setBusyState] = useState<GitBusy>(null)
  const [error, setErrorState] = useState<GitUiError | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [checked, setChecked] = useState(false)

  const statusRef = useRef<GitInspect | null>(null)
  const errorRef = useRef<GitUiError | null>(null)
  const busyRef = useRef<GitBusy>(null)
  const tokenRef = useRef<string | null>(token)
  const clientRef = useRef<GitClient | null>(null)
  const seqRef = useRef(0)
  const mountedRef = useRef(true)
  const lastAutoAtRef = useRef(0)
  const tickRef = useRef(saveTick)
  tokenRef.current = token
  statusRef.current = status
  errorRef.current = error
  void host

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      seqRef.current += 1
      busyRef.current = null
    }
  }, [])

  // 一条 transport 一个客户端；组件卸载或宿主变化时摘监听、结束在飞请求。
  useEffect(() => {
    if (!host) {
      clientRef.current = null
      return
    }
    const client = new GitClient(host)
    clientRef.current = client
    return () => {
      client.dispose()
      if (clientRef.current === client) clientRef.current = null
    }
  }, [host])

  const runInspect = useCallback(async (reason: 'manual' | 'auto'): Promise<boolean> => {
    const client = clientRef.current
    const currentToken = tokenRef.current
    if (!client || !currentToken) return false
    if (busyRef.current !== null) return false
    if (reason === 'auto') {
      if (errorRef.current !== null) return false
      const now = Date.now()
      if (lastAutoAtRef.current > 0 && now - lastAutoAtRef.current < GIT_AUTO_MIN_GAP_MS) return false
      lastAutoAtRef.current = now
    }
    const seq = (seqRef.current += 1)
    busyRef.current = 'inspect'
    setBusyState('inspect')
    if (reason === 'manual') {
      errorRef.current = null
      setErrorState(null)
    }
    // 每次重新读取都把上一次操作的提示收起，避免旧「已发布分支。」留在新状态旁边。
    setNotice(null)
    const response = await client.request('inspect', currentToken)
    if (!mountedRef.current || seq !== seqRef.current || tokenRef.current !== currentToken) return false
    let ok = false
    if (response.ok) {
      const parsed = parseGitInspectResult(response.data)
      if (parsed) {
        ok = true
        statusRef.current = parsed
        setStatus(parsed)
      } else {
        const failure: GitUiError = {
          code: 'BAD_RESPONSE',
          message: gitErrorCopy('BAD_RESPONSE', undefined, 'inspect'),
          action: 'inspect',
        }
        errorRef.current = failure
        setErrorState(failure)
      }
    } else {
      const failure = gitUiError(response, 'inspect')
      errorRef.current = failure
      setErrorState(failure)
    }
    setChecked(true)
    busyRef.current = null
    setBusyState(null)
    return ok
  }, [])

  // 工作区（token/宿主）变化：清空旧状态并立即检查新工作区。
  useEffect(() => {
    seqRef.current += 1
    tokenRef.current = token
    statusRef.current = null
    errorRef.current = null
    busyRef.current = null
    lastAutoAtRef.current = 0
    setStatus(null)
    setBusyState(null)
    setErrorState(null)
    setNotice(null)
    setChecked(false)
    if (host && token) void runInspect('auto')
  }, [host, token, runInspect])

  // 窗口重新获得焦点 / 回到可见 / 可见时低频刷新。
  useEffect(() => {
    if (!host || !token) return
    const onFocus = () => {
      if (document.visibilityState === 'visible') void runInspect('auto')
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void runInspect('auto')
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void runInspect('auto')
    }, GIT_AUTO_REFRESH_MS)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
      clearInterval(timer)
    }
  }, [host, token, runInspect])

  // 保存成功：只推一次状态，不随每次按键刷新。
  useEffect(() => {
    if (saveTick === tickRef.current) return
    tickRef.current = saveTick
    if (saveTick > 0) void runInspect('auto')
  }, [saveTick, runInspect])

  const runAction = useCallback(async (action: ActionWithoutInspect, rawMessage?: string): Promise<boolean> => {
    const client = clientRef.current
    const currentToken = tokenRef.current
    if (!client || !currentToken) return false
    if (busyRef.current !== null) return false
    let message: string | undefined
    if (action === 'commit') {
      const problem = commitMessageProblem(rawMessage, false)
      if (problem) {
        const failure: GitUiError = { code: problem, message: gitErrorCopy(problem, undefined, 'commit'), action: 'commit' }
        errorRef.current = failure
        setErrorState(failure)
        return false
      }
      message = normalizeCommitMessage(rawMessage)
    }
    const seq = (seqRef.current += 1)
    busyRef.current = action
    setBusyState(action)
    errorRef.current = null
    setErrorState(null)
    setNotice(null)
    const hadUpstream = Boolean(statusRef.current?.upstream && !statusRef.current.upstreamGone)
    const response = await client.request(action, currentToken, message)
    if (!mountedRef.current || seq !== seqRef.current || tokenRef.current !== currentToken) return false
    let ok = response.ok
    let failure: GitUiError | null = null
    if (ok && action === 'init' && !parseGitInitResult(response.data)) {
      ok = false
      failure = { code: 'BAD_RESPONSE', message: gitErrorCopy('BAD_RESPONSE', undefined, 'init'), action: 'init' }
    }
    if (!ok) failure = failure ?? gitUiError(response, action)
    if (ok) {
      setNotice(
        action === 'init'
          ? '已初始化 Git 仓库。'
          : action === 'commit'
            ? '已提交。'
            : action === 'pull'
              ? '拉取完成。'
              : hadUpstream
                ? '推送完成。'
                : '已发布分支。',
      )
    } else {
      errorRef.current = failure
      setErrorState(failure)
      setNotice(null)
    }
    // 操作结束立即刷新（与动作连成同一个序号，期间不插入其它请求）。
    const inspected = await client.request('inspect', currentToken)
    if (mountedRef.current && seq === seqRef.current && tokenRef.current === currentToken) {
      if (inspected.ok) {
        const parsed = parseGitInspectResult(inspected.data)
        if (parsed) {
          statusRef.current = parsed
          setStatus(parsed)
        } else if (ok) {
          const refreshFailure: GitUiError = {
            code: 'BAD_RESPONSE',
            message: gitErrorCopy('BAD_RESPONSE', undefined, 'inspect'),
            action: 'inspect',
          }
          errorRef.current = refreshFailure
          setErrorState(refreshFailure)
        }
      } else if (ok) {
        const refreshFailure = gitUiError(inspected, 'inspect')
        errorRef.current = refreshFailure
        setErrorState(refreshFailure)
      }
      setChecked(true)
      busyRef.current = null
      setBusyState(null)
    }
    return ok
  }, [])

  const refresh = useCallback(() => runInspect('manual'), [runInspect])
  const init = useCallback(() => runAction('init'), [runAction])
  const commit = useCallback((message: string) => runAction('commit', message), [runAction])
  const pull = useCallback(() => runAction('pull'), [runAction])
  const push = useCallback(() => runAction('push'), [runAction])

  return { status, busy, error, notice, checked, refresh, init, commit, pull, push }
}

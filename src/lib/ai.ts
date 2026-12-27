import type { ContextPayload } from './context.ts'
import { ANALYSIS_SYSTEM_PROMPT, DEFAULT_USER_PROMPT, buildUserMessage } from './prompt.ts'
import type { Settings } from './settings.ts'

export type StreamOptions = {
  settings: Settings
  context: ContextPayload
  onDelta: (delta: string) => void
  signal?: AbortSignal
  mode?: 'local' | 'full'
  /** 「生成批注」带的一句话指令：优先于设置里的作者偏好（第 96 轮 B-223） */
  instruction?: string
}

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export function buildMessages(
  context: ContextPayload,
  prompt: string = DEFAULT_USER_PROMPT,
  mode: 'local' | 'full' = 'local',
): ChatMessage[] {
  return [
    // system 固定内置：格式协议与安全规则不可被作者偏好覆盖
    { role: 'system', content: ANALYSIS_SYSTEM_PROMPT },
    { role: 'user', content: buildUserMessage(context, prompt.trim() ? prompt : DEFAULT_USER_PROMPT, mode) },
  ]
}

/**
 * 批注请求的消息组：有指令就把指令放进 userPrompt 槽，没有才回落到设置里的作者偏好。
 * 槽位标签仍由 prompt.ts 的 `作者偏好与检查重点：` 给，这里不多造一层。
 * 指令为空白 / 缺省 / 非字符串一律当没有（事件对象误传进来也不改行为）。
 */
export function annotationMessages(
  context: ContextPayload,
  settings: Settings,
  mode: 'local' | 'full' = 'local',
  instruction?: string,
): ChatMessage[] {
  const given = typeof instruction === 'string' ? instruction.trim() : ''
  return buildMessages(context, given || settings.userPrompt, mode)
}

export function messageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return '请求失败，原因未知。'
}

export type ModelErrorKind = 'auth' | 'rate' | 'network' | 'server' | 'unknown'

/** 模型请求失败：kind 决定给用户看的话，status / detail 只作调试信息 */
export class ModelRequestError extends Error {
  readonly kind: ModelErrorKind
  readonly status?: number
  readonly detail?: string

  constructor(kind: ModelErrorKind, message: string, status?: number, detail?: string) {
    super(message)
    this.name = 'ModelRequestError'
    this.kind = kind
    this.status = status
    this.detail = detail
  }
}

export type ErrorCopy = { text: string; action?: 'settings' | 'retry' }

function kindOfStatus(status: number): ModelErrorKind {
  if (status === 401 || status === 403) return 'auth'
  if (status === 429) return 'rate'
  if (status >= 500) return 'server'
  return 'unknown'
}

function looksLikeNetwork(error: unknown): boolean {
  if (error instanceof TypeError) return true
  const message = error instanceof Error ? error.message : String(error ?? '')
  return /Failed to fetch|NetworkError|fetch failed|network|连不上/i.test(message)
}

/**
 * 把错误翻成「原因 + 下一步」的纯函数（不碰 DOM，可单测）。
 * action 表示该给用户哪个按钮：打开设置，或重试。
 */
export function errorCopy(error: unknown): ErrorCopy {
  const kind = error instanceof ModelRequestError ? error.kind : looksLikeNetwork(error) ? 'network' : 'unknown'
  const status = error instanceof ModelRequestError ? error.status : undefined
  if (kind === 'auth') {
    return { text: 'API Key 无效或没有权限。下一步：打开设置检查 Key 和接口地址。', action: 'settings' }
  }
  if (kind === 'rate') {
    return { text: '请求被限流了。下一步：等一会儿再重试，或换个模型。', action: 'retry' }
  }
  if (kind === 'network') {
    return { text: '连不上接口地址。下一步：检查网络，或确认设置里的「接口地址」没填错。', action: 'settings' }
  }
  if (kind === 'server') {
    return { text: `模型接口返回 ${status ?? '错误'}。下一步：稍后重试；还不行就换模型或接口地址。`, action: 'retry' }
  }
  return { text: '操作没成功。下一步：再试一次；还不行请把这句话发给开发者。', action: 'retry' }
}

async function requestChat(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, { ...init, redirect: 'error' })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error
    throw new ModelRequestError('network', '连不上接口地址', undefined, messageOf(error))
  }
}


export async function streamAnnotations(options: StreamOptions): Promise<void> {
  if (!options.settings.apiKey.trim()) {
    throw new ModelRequestError('auth', '请先配置模型密钥。')
  }
  await remoteStream(options)
}

async function remoteStream({ settings, context, onDelta, signal, mode, instruction }: StreamOptions): Promise<void> {
  const url = `${settings.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const response = await requestChat(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model: settings.model,
      temperature: 0.3,
      stream: true,
      messages: annotationMessages(context, settings, mode, instruction),
    }),
    signal,
  })

  await readSse(response, onDelta)
}

/** 读 OpenAI 兼容的 SSE 流，逐段回调内容 */
async function readSse(response: Response, onDelta: (delta: string) => void): Promise<void> {
  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => '')
    throw new ModelRequestError(
      kindOfStatus(response.status),
      `模型接口返回 ${response.status}`,
      response.status,
      detail.slice(0, 300),
    )
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>
    try {
      chunk = await reader.read()
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') throw error
      throw new ModelRequestError('network', '连不上接口地址', undefined, messageOf(error))
    }
    const { done, value } = chunk
    if (done) break
    buffer += decoder.decode(value, { stream: true })

    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')

      if (!line.startsWith('data:')) continue
      const payload = line.slice(5).trim()
      if (payload === '[DONE]') return
      try {
        const parsed = JSON.parse(payload) as {
          choices?: Array<{ delta?: { content?: string } }>
        }
        const delta = parsed.choices?.[0]?.delta?.content
        if (delta) onDelta(delta)
      } catch {
        // 半截的行留到下一次读取再拼
      }
    }
  }
}

export type ChatOptions = {
  settings: Settings
  messages: ChatMessage[]
  onDelta: (delta: string) => void
  signal?: AbortSignal
}

/** 普通多轮对话，用于「和这条批注讨论」 */
export async function streamChat({ settings, messages, onDelta, signal }: ChatOptions): Promise<void> {
  if (!settings.apiKey.trim()) {
    throw new ModelRequestError('auth', '请先配置模型密钥。')
  }

  const url = `${settings.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const response = await requestChat(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${settings.apiKey.trim()}`,
    },
    body: JSON.stringify({
      model: settings.model,
      temperature: 0.4,
      stream: true,
      messages,
    }),
    signal,
  })

  await readSse(response, onDelta)
}

/**
 * Local Font Access API：读取本机已安装字体族名，供自定义正文字体选择。
 * `window.queryLocalFonts` 尚未进入 TS 标准 DOM lib，且仅部分 Chromium 支持；
 * 这里只在调用处用局部类型断言，不新增依赖、不改全局声明。
 *
 * 读取字体需要安全上下文与用户手势：listLocalFontFamilies 必须在 async 函数的
 * 第一个 await 前直接调用 queryLocalFonts，不能先 await 别的东西或 setTimeout。
 */

type LocalFontRecord = { family?: unknown }
type QueryLocalFonts = () => Promise<ReadonlyArray<LocalFontRecord>>
type LocalFontsWindow = Window & { queryLocalFonts?: QueryLocalFonts }

const PERMISSION_ERROR_MESSAGE = '没有获得读取本机字体的许可。请重试并允许，或直接输入字体族名。'
const UNSUPPORTED_ERROR_MESSAGE = '当前环境不支持读取本机字体。'
const MAX_ERROR_REASON_LENGTH = 120

// 与 readingFont.ts 同口径：控制字符一律不进入字体族名或提示文案。
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/

/** 当前环境是否可能提供 Local Font Access：必须存在 window、安全上下文与 queryLocalFonts 函数 */
export function localFontsSupported(): boolean {
  if (typeof window === 'undefined') return false
  const host = window as LocalFontsWindow
  return host.isSecureContext === true && typeof host.queryLocalFonts === 'function'
}

/**
 * 从 queryLocalFonts 返回的字体项里抽字体族名：
 * 只取 string family，trim 后过滤空串和含控制字符的项，去重，
 * 按 UTF-16 码点顺序稳定排序（不依赖运行环境的 ICU 中文排序规则）。
 */
export function uniqueFontFamilies(fonts: ReadonlyArray<{ family?: unknown }>): string[] {
  const families = new Set<string>()
  for (const font of fonts) {
    const family = font?.family
    if (typeof family !== 'string') continue
    const trimmed = family.trim()
    if (trimmed.length === 0 || CONTROL_CHARACTER.test(trimmed)) continue
    families.add(trimmed)
  }
  return [...families].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * 读取本机字体族名。不支持或非安全上下文立即抛中文 Error；
 * 其余拒绝（如用户不给许可）原样向上抛，交给 localFontsErrorMessage 转成短文案。
 */
export async function listLocalFontFamilies(): Promise<string[]> {
  if (!localFontsSupported()) throw new Error(UNSUPPORTED_ERROR_MESSAGE)
  // 必须在第一个 await 前同步调用：这里直接调 window.queryLocalFonts()，不做任何前置等待。
  const fonts = await (window as LocalFontsWindow).queryLocalFonts!()
  return uniqueFontFamilies(Array.isArray(fonts) ? fonts : [])
}

function errorName(error: unknown): string {
  if (typeof error !== 'object' || error === null) return ''
  const name = (error as { name?: unknown }).name
  return typeof name === 'string' ? name : ''
}

/** 从任意 Error / DOMException 里取一行短原因；不读 stack，不把多行英文堆栈丢给用户 */
function conciseErrorReason(error: unknown): string {
  let raw = ''
  if (typeof error === 'string') {
    raw = error
  } else if (typeof error === 'object' && error !== null) {
    const message = (error as { message?: unknown }).message
    if (typeof message === 'string') raw = message
  }
  const firstLine = raw.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? ''
  const reason = firstLine.replace(/\s+/g, ' ').replace(/[。.!！?？]+$/u, '').trim()
  if (reason.length === 0) return '未知错误'
  return reason.length > MAX_ERROR_REASON_LENGTH ? `${reason.slice(0, MAX_ERROR_REASON_LENGTH)}…` : reason
}

/**
 * 把 queryLocalFonts 的异常转成给用户看的中文提示：
 * 未许可（NotAllowedError / SecurityError）给明确的重试许可指引；
 * 其他错误只带一行截短原因，并提醒仍可直接输入字体族名。
 */
export function localFontsErrorMessage(error: unknown): string {
  const name = errorName(error)
  if (name === 'NotAllowedError' || name === 'SecurityError') return PERMISSION_ERROR_MESSAGE
  return `读取本机字体列表失败：${conciseErrorReason(error)}。仍可直接输入字体族名。`
}

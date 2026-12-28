/**
 * 阅读与代码字体：默认栈属于样式，设置里只存用户选的字体族。
 * 中文、英文、代码各有一个选择；空串表示用该角色的默认栈。
 */

/** 西文字体默认用 Latin-only 字体，避免中文字体（通常也含拉丁字母）抢走英文与数字。 */
export const DEFAULT_LATIN_FONT_STACK = 'Georgia, "Times New Roman"'
export const DEFAULT_CHINESE_FONT_STACK =
  '"Noto Serif SC", "思源宋体 CN", "Songti SC", "SimSun", "Source Han Serif SC"'
export const DEFAULT_READING_FONT_STACK = `${DEFAULT_LATIN_FONT_STACK}, ${DEFAULT_CHINESE_FONT_STACK}, serif`
export const DEFAULT_CODE_FONT_STACK = 'ui-monospace, "Cascadia Code", Consolas, monospace'

export const MAX_FONT_FAMILY_LENGTH = 120

// C0 / DEL / C1 控制字符与 Unicode 行/段分隔符。换行、制表符也在内，必须先于空白折叠拒绝，
// 否则内部换行会被折叠成空格变成「合法」字体名。
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/

/**
 * 归一化用户输入的字体族名：
 * 非字符串 / trim 后为空 / 超长 / 含 `<`、`>` 或控制字符 → ''（空表示用默认）；
 * 合法值去掉首尾空白，内部连续空白压成一个普通空格。
 */
export function normalizeFontFamily(value: unknown): string {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_FONT_FAMILY_LENGTH) return ''
  if (trimmed.includes('<') || trimmed.includes('>') || CONTROL_CHARACTER.test(trimmed)) return ''
  return trimmed.replace(/\s+/g, ' ')
}

/** 拼进 CSS `"..."` 前的转义：反斜杠和双引号都要加反斜杠，避免提前闭合引号或吞掉闭合引号 */
function escapeCssString(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function selectedFont(value: unknown): string | null {
  const font = normalizeFontFamily(value)
  return font.length === 0 ? null : `"${escapeCssString(font)}"`
}

/**
 * 生成 --font-read：英文字体在前、中文字体在后、各自默认继续兜底。
 * 顺序是关键：中文字体通常也带拉丁字母，若放前面会吞掉英文字体。
 */
export function readingFontStack(choice: { chineseFont?: unknown; latinFont?: unknown } = {}): string {
  const latin = selectedFont(choice.latinFont)
  const chinese = selectedFont(choice.chineseFont)
  const latinPart = latin === null ? DEFAULT_LATIN_FONT_STACK : `${latin}, ${DEFAULT_LATIN_FONT_STACK}`
  const chinesePart = chinese === null ? DEFAULT_CHINESE_FONT_STACK : `${chinese}, ${DEFAULT_CHINESE_FONT_STACK}`
  return `${latinPart}, ${chinesePart}, serif`
}

/** 生成 --font-mono：所选代码字体在前，完整等宽默认栈在后。空 / 非法值直接返回默认栈。 */
export function codeFontStack(value: unknown): string {
  const font = selectedFont(value)
  return font === null ? DEFAULT_CODE_FONT_STACK : `${font}, ${DEFAULT_CODE_FONT_STACK}`
}

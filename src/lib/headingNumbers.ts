import type { Node as ProseMirrorNode } from '@tiptap/pm/model'

/**
 * issue #4：标题编号的纯逻辑——分级模板校验、计数器、编号文字、HTML 注入。
 *
 * 这里不碰编辑器状态与 DOM：编辑视图的装饰在 headingMarks.ts，导出与预览各自调用同一套纯函数。
 * 编号只是显示：不写进 ProseMirror 文档，也不进 Markdown 序列化。
 *
 * 0.35.0 反馈后的模型：H1–H6 各有一条独立模板（headingNumberTemplates[0..5]）。
 * 旧版单条模板 headingNumberTemplate 的迁移在 settings.ts（旧默认 → 六级默认，自定义 → 复制到六级）。
 */

/** 0.32.3–0.35.0 单条模板的默认值；只用于旧存档迁移，不再作为任何一级的默认 */
export const LEGACY_DEFAULT_HEADING_TEMPLATE = '{1}.{2}.{3}.{4}.{5}.{6}'
/** 六级模板（H1…H6 各一条）。默认 H1 `{1}`、H2 `{1}.{2}`、…、H6 `{1}.{2}.{3}.{4}.{5}.{6}` */
export type HeadingNumberTemplates = [string, string, string, string, string, string]
export const DEFAULT_HEADING_TEMPLATES: HeadingNumberTemplates = [
  '{1}',
  '{1}.{2}',
  '{1}.{2}.{3}',
  '{1}.{2}.{3}.{4}',
  '{1}.{2}.{3}.{4}.{5}',
  '{1}.{2}.{3}.{4}.{5}.{6}',
]
/** 单条模板长度上限（去掉首尾空白后） */
export const MAX_HEADING_TEMPLATE_LENGTH = 40
/** 标题级别数：H1–H6 */
export const HEADING_LEVEL_COUNT = 6

const PLACEHOLDER = /\{([1-6])\}/g
/** 悬空的分隔符：去掉占位符后留下的 . 、 - 空白等，从两端收掉 */
const SEPARATOR = /[\s.。,，、:：;；\-–—_/／\\|｜·•>]/

export type HeadingTemplateToken = { kind: 'text'; text: string } | { kind: 'slot'; level: number }

/**
 * 单级模板合法性：
 * - `allowEmpty`（设置界面 / 已存的六级模板）时空串或全空白是合法的「这一级不显示编号」；
 *   不传时（旧模板值、必须出编号的场合）空串非法。
 * - 非空：去掉首尾空白后 ≤40 字符、不含控制字符、至少一个 `{1}`–`{6}` 占位符；
 *   去掉合法占位符后不能再有花括号（`{0}` / `{7}` / `{a}` / `{{1}}` / 落单花括号都算非法）。
 */
export function isValidHeadingTemplate(value: unknown, options: { allowEmpty?: boolean } = {}): value is string {
  if (typeof value !== 'string') return false
  const text = value.trim()
  if (text.length === 0) return options.allowEmpty === true
  if (text.length > MAX_HEADING_TEMPLATE_LENGTH) return false
  // 模板是一行文字：换行 / 制表 / 其他控制字符不算普通文字
  if (/[\u0000-\u001f\u007f]/.test(text)) return false
  if (!/\{[1-6]\}/.test(text)) return false
  return !/[{}]/.test(text.replace(PLACEHOLDER, ''))
}

export function clampHeadingLevel(level: number): number {
  if (!Number.isFinite(level)) return 1
  return Math.min(HEADING_LEVEL_COUNT, Math.max(1, Math.round(level)))
}

/** 某一级的默认模板（level 1..6） */
export function defaultHeadingTemplate(level: number): string {
  return DEFAULT_HEADING_TEMPLATES[clampHeadingLevel(level) - 1]
}

/**
 * 单级模板归一（级别默认回退到该级默认模板）：
 * - 空串 / 全空白：合法的「这一级不显示编号」，返回 ''；
 * - 合法非空：去掉首尾空白后返回；
 * - 非法（非字符串 / 非法占位符 / 超长 / 无占位符）：回退该级默认模板。
 */
export function normalizeHeadingTemplate(value: unknown, level: number = 1): string {
  if (typeof value === 'string') {
    const text = value.trim()
    if (text.length === 0) return ''
    if (isValidHeadingTemplate(text)) return text
  }
  return defaultHeadingTemplate(level)
}

/** 六级模板来源：长度 6 的数组，或键为 1–6 的对象（也接受 null / undefined / 残缺值） */
export type HeadingTemplateSource = readonly unknown[] | Record<string | number, unknown> | null | undefined

/**
 * 把任意来源归一成新的六级数组：缺项、非字符串、非法模板逐级回退该级默认；
 * 空串保留为空串（这一级不显示编号，但计数器照常递增）。不修改输入。
 */
export function normalizeHeadingNumberTemplates(value: unknown): HeadingNumberTemplates {
  const list = [...DEFAULT_HEADING_TEMPLATES] as HeadingNumberTemplates
  for (let level = 1; level <= HEADING_LEVEL_COUNT; level += 1) {
    let candidate: unknown
    if (Array.isArray(value)) {
      candidate = value[level - 1]
    } else if (value !== null && typeof value === 'object') {
      const record = value as Record<string, unknown>
      candidate = record[String(level)] ?? record[level]
    }
    list[level - 1] = normalizeHeadingTemplate(candidate, level)
  }
  return list
}

/** 把模板切成普通文字与占位符两类 token；假定模板已经过校验 */
export function parseHeadingTemplate(template: string): HeadingTemplateToken[] {
  const tokens: HeadingTemplateToken[] = []
  let last = 0
  for (const match of template.matchAll(PLACEHOLDER)) {
    const at = match.index ?? 0
    if (at > last) tokens.push({ kind: 'text', text: template.slice(last, at) })
    tokens.push({ kind: 'slot', level: Number(match[1]) })
    last = at + match[0].length
  }
  if (last < template.length) tokens.push({ kind: 'text', text: template.slice(last) })
  return tokens
}

function trimLeadingSeparators(text: string): string {
  let start = 0
  while (start < text.length && SEPARATOR.test(text[start])) start += 1
  return text.slice(start)
}

function trimTrailingSeparators(text: string): string {
  let end = text.length
  while (end > 0 && SEPARATOR.test(text[end - 1])) end -= 1
  return text.slice(0, end)
}

/** 用一条已归一的单级模板渲染当前级别的编号文字（内部函数：numberHeadings 只归一一次模板） */
function renderHeadingTemplate(template: string, counters: readonly number[], level: number): string {
  if (template.length === 0) return ''
  const tokens = parseHeadingTemplate(template)
  const current = clampHeadingLevel(level)
  let out = ''
  /** 上一个 token 是被丢掉的占位符（或它留下的空文字）：下一段文字的悬空分隔符要收掉 */
  let dropped = false
  for (const token of tokens) {
    if (token.kind === 'text') {
      const literal = dropped ? trimLeadingSeparators(token.text) : token.text
      if (literal.length === 0) continue
      out += literal
      dropped = false
      continue
    }
    const value = token.level <= current ? Math.max(0, Math.trunc(counters[token.level - 1] ?? 0)) : 0
    if (value > 0) {
      out += String(value)
      dropped = false
    } else {
      dropped = true
    }
  }
  return trimTrailingSeparators(out)
}

/**
 * 用一份计数器快照渲染某一级标题的编号文字（取六级模板里对应该级的那一条）。
 *
 * 规则：
 * - 第 L 级只看 templates[L-1]；空串表示这一级不显示编号（返回 ''）。
 * - `{k}` 在 k ≤ 当前级别且第 k 级计数器 > 0 时换成十进制数字；否则这个占位符被丢掉。
 * - 被丢掉的占位符旁边的分隔符一起清理：输出开头 / 结尾的空白与标点收掉；中间相邻的两段分隔符
 *   在丢弃处合并（例：H1 → H3 时 `{1}.{2}.{3}` 的 {2} 为 0，输出 `1.1` 而不是 `1..1`）。
 * - 跳过层级时缺的计数器是 0：不输出 0，编号按已出现的级数压缩。例如 H1 → H3 得 `1.1`。
 * - 尾随分隔符始终清理：默认 H1 模板 `{1}` 输出 `1`，H2 `{1}.{2}` 输出 `1.1`。
 */
export function formatHeadingNumber(
  counters: readonly number[],
  level: number,
  templates: HeadingTemplateSource = DEFAULT_HEADING_TEMPLATES,
): string {
  const list = normalizeHeadingNumberTemplates(templates)
  const current = clampHeadingLevel(level)
  return renderHeadingTemplate(list[current - 1], counters, current)
}

/**
 * 按文档顺序给一串标题级别算编号，每级用各自的模板。
 * 每遇到一个 L 级标题：第 L 级计数器 +1，比它更深的所有计数器归零；更浅的计数器保留。
 * 某级模板留空只让这一级不显示编号，计数器照常递增（下级不跳号）。
 * 例（默认六级模板）：H1→H2→H2→H1→H2 得 `1`、`1.1`、`1.2`、`2`、`2.1`。
 */
export function numberHeadings(levels: readonly number[], templates: HeadingTemplateSource = DEFAULT_HEADING_TEMPLATES): string[] {
  const list = normalizeHeadingNumberTemplates(templates)
  const counters = [0, 0, 0, 0, 0, 0]
  return levels.map((raw) => {
    const level = clampHeadingLevel(raw)
    counters[level - 1] += 1
    for (let index = level; index < HEADING_LEVEL_COUNT; index += 1) counters[index] = 0
    return renderHeadingTemplate(list[level - 1], counters, level)
  })
}

export type HeadingEntry = {
  /** 标题节点在文档里的起始位置（节点前，与 outline 的 pos 同口径） */
  from: number
  /** 标题节点结束位置（节点后） */
  to: number
  /** 1..6 */
  level: number
}

/**
 * 文档顺序里的全部标题节点（含引用块 / 列表里嵌套的标题；代码块里的 `#` 是 codeBlock 的文本，不是标题）。
 * 与大纲不同：大纲只收顶层标题；编号按「文档内标题顺序」算，嵌套标题也占一级编号。
 */
export function collectHeadingEntries(doc: ProseMirrorNode): HeadingEntry[] {
  const entries: HeadingEntry[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'heading') {
      entries.push({ from: pos, to: pos + node.nodeSize, level: clampHeadingLevel(Number(node.attrs?.level ?? 1)) })
      return false
    }
    return true
  })
  return entries
}

export type NumberedHeading = HeadingEntry & { number: string }

/** 文档里每个标题的节点区间、级别与编号文字（按文档顺序，逐级模板） */
export function numberHeadingsInDoc(doc: ProseMirrorNode, templates: HeadingTemplateSource = DEFAULT_HEADING_TEMPLATES): NumberedHeading[] {
  const entries = collectHeadingEntries(doc)
  const numbers = numberHeadings(
    entries.map((entry) => entry.level),
    templates,
  )
  return entries.map((entry, index) => ({ ...entry, number: numbers[index] ?? '' }))
}

function escapeHeadingText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 导出 / 预览用：正文 HTML 里所有 `<h1>`–`<h6>` 开标签（含属性）按出现顺序命中，代码块里的字面 `<h1>` 是转义文本不命中 */
const HEADING_OPEN_TAG = /<h([1-6])(?=[\s>])[^>]*>/gi

/**
 * 给一段 HTML 正文里的每个标题开头插入编号：`<h2>…` → `<h2><span class="sl-hnumber">1.1</span> …`。
 * 纯字符串函数：导出与（经 DOM 处理的）预览共用同一套计数器与逐级模板规则；返回新串，不修改输入。
 * 某级算出空编号时不插 span / 空格，标题原样保留；编号文字会做 HTML 转义。
 */
export function applyHeadingNumberHtml(bodyHtml: string, templates: HeadingTemplateSource = DEFAULT_HEADING_TEMPLATES): string {
  if (bodyHtml.indexOf('<') < 0) return bodyHtml
  const levels: number[] = []
  for (const match of bodyHtml.matchAll(HEADING_OPEN_TAG)) levels.push(Number(match[1]))
  if (levels.length === 0) return bodyHtml
  const numbers = numberHeadings(levels, templates)
  let index = 0
  return bodyHtml.replace(HEADING_OPEN_TAG, (openingTag) => {
    const number = numbers[index] ?? ''
    index += 1
    return number.length > 0 ? `${openingTag}<span class="sl-hnumber">${escapeHeadingText(number)}</span> ` : openingTag
  })
}

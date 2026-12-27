import type { TextIndex } from './annotations.ts'

export type FindOptions = { caseSensitive: boolean; wholeWord: boolean }

/** 文档里的一处命中，from/to 是文档位置，可直接用作 ProseMirror 选区 */
export type Match = { from: number; to: number }

/** 块与块之间的分隔符，命中跨过它就不算 */
const BLOCK_SEPARATOR = '\n'
/** 整词判定只认 ASCII 词字符：中文没有词边界，整词开关对纯中文等于不生效 */
const WORD_CHAR = /[A-Za-z0-9_]/

function isWholeWord(haystack: string, start: number, length: number): boolean {
  const before = start > 0 ? haystack[start - 1] : ''
  const after = start + length < haystack.length ? haystack[start + length] : ''
  return !WORD_CHAR.test(before) && !WORD_CHAR.test(after)
}

/**
 * 找出全文所有命中。查询为空或全是空白时没有命中。
 * 不区分大小写使用字面正则的 i 标志，保留原始文本坐标。
 * 整词开关只看命中两端的字符是不是 ASCII 词字符：`state` 不命中 `states`，中文不受影响。
 * 可重叠：每次命中后从下一个字符继续找，'aaa' 里查 'aa' 得到两处。
 * 命中区间带块分隔符的跳过，也从下一个字符继续找，引文就不会跨段误匹配。
 */
export function findAll(index: TextIndex, query: string, options: FindOptions): Match[] {
  if (query.trim() === '') return []

  return findText(index.text, query, options, index.positions)
}

/** 正则只做字面匹配，避免 İ 等字符转小写后改变 UTF-16 偏移。 */
export function findText(text: string, query: string, options: FindOptions, positions?: number[]): Match[] {
  if (!query.trim() || query.includes(BLOCK_SEPARATOR)) return []
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(escaped, options.caseSensitive ? 'g' : 'gi')
  const matches: Match[] = []
  for (let hit = pattern.exec(text); hit; hit = pattern.exec(text)) {
    const start = hit.index
    pattern.lastIndex = start + 1
    if (options.wholeWord && !isWholeWord(text, start, query.length)) continue
    const end = start + query.length - 1
    const from = positions ? positions[start] : start
    const last = positions ? positions[end] : end
    if (from !== undefined && last !== undefined) matches.push({ from, to: last + 1 })
  }
  return matches
}

export function disjointMatches(matches: Match[]): Match[] {
  let end = 0
  return matches.filter((match) => {
    if (match.from < end) return false
    end = match.to
    return true
  })
}

/** 磁盘行列是 Markdown 位置。仅在呈现前后命中数相同的情况下按出现次序定位。 */
export function globalMatchIndex(
  markdown: string, term: string, hit: { line: number; column: number }, visibleCount: number,
): number {
  const text = markdown.replace(/\r\n?/g, '\n')
  let offset = 0
  for (let line = 1; line < hit.line; line++) {
    offset = text.indexOf('\n', offset) + 1
    if (!offset) return -1
  }
  const found = findText(text, term, { caseSensitive: false, wholeWord: false })
  return found.length === visibleCount ? found.findIndex(({ from }) => from === offset + hit.column - 1) : -1
}

/**
 * 下一处命中的下标：第一个 from 不小于传入位置的命中。
 * 传入位置在最后一处之后时回到第一处，没有命中返回 -1。
 * 传进来的 matches 按 from 递增，findAll 的输出就是这个顺序。
 */
export function findNext(matches: Match[], from: number): number {
  if (matches.length === 0) return -1
  const next = matches.findIndex((match) => match.from >= from)
  return next >= 0 ? next : 0
}

/**
 * 上一处命中的下标：最后一个 from 小于传入位置的命中。
 * 传入位置在第一处之前时回到最后一处，没有命中返回 -1。
 */
export function findPrevious(matches: Match[], from: number): number {
  for (let i = matches.length - 1; i >= 0; i--) {
    if (matches[i].from < from) return i
  }
  return matches.length - 1
}

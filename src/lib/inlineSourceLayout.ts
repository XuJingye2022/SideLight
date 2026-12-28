/**
 * 可编辑行内 Markdown 源码片段的纯布局计算。
 *
 * `tokens` 是 marked / Tiptap MarkdownManager 从 `source` 开头起切出的行内 token 树（也接受
 * 同形的手工 token）。本模块不 import 任何依赖，不依赖 DOM，只做源码下标到样式区间的映射。
 */

export type InlineSourceToken = {
  type: string
  raw: string
  text?: string
  href?: string
  tokens?: readonly InlineSourceToken[]
}

export type InlineSourceSegment = {
  from: number
  to: number
  classes: string[]
  marker: boolean
}

export type InlineSourceLayout = {
  positions: number[]
  segments: InlineSourceSegment[]
}

export const MARKER_CLASS = 'sl-source-marker'

const BOLD_CLASS = 'sl-source-bold'
const ITALIC_CLASS = 'sl-source-italic'
const STRIKE_CLASS = 'sl-source-strike'
const CODE_CLASS = 'sl-source-code'
const LINK_CLASS = 'sl-source-link'

/** @tiptap/core decodeHtmlEntities 只认这四个命名实体；数字实体也解码。 */
const NAMED_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot'])

type StyleRange = {
  from: number
  to: number
  className: string
}

type TokenFrame = {
  tokens: readonly InlineSourceToken[]
  index: number
  cursor: number
  limit: number
}

/** raw 内的反引号 run 长度；不是 codespan 的开头就返回 0。 */
function leadingBacktickRun(raw: string): number {
  let length = 0
  while (length < raw.length && raw[length] === '`') length += 1
  return length
}

/** 从 `from` 起找长度正好为 `runLength` 的反引号 run，跳过不同长度的 run。 */
function findClosingBacktickRun(raw: string, from: number, runLength: number): number {
  let index = from
  while (index < raw.length) {
    if (raw[index] !== '`') {
      index += 1
      continue
    }
    let length = 1
    while (index + length < raw.length && raw[index + length] === '`') length += 1
    if (length === runLength) return index
    index += length
  }
  return -1
}

/**
 * 找与 raw[0] 的 `[` 配对的 `]`。跳过反斜杠转义和行内代码里的括号，避免链接文字里含
 * `` `a](b)` `` 或嵌套图片/链接时过早截断。
 */
function findClosingBracket(raw: string): number {
  if (raw[0] !== '[') return -1
  let depth = 0
  let index = 0
  while (index < raw.length) {
    const char = raw[index]
    if (char === '\\') {
      index += 2
      continue
    }
    if (char === '`') {
      let runLength = 1
      while (index + runLength < raw.length && raw[index + runLength] === '`') runLength += 1
      const close = findClosingBacktickRun(raw, index + runLength, runLength)
      index = close >= 0 ? close + runLength : index + runLength
      continue
    }
    if (char === '[') depth += 1
    else if (char === ']') {
      depth -= 1
      if (depth === 0) return index
      if (depth < 0) return -1
    }
    index += 1
  }
  return -1
}

function hasSameClasses(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false
  }
  return true
}

/**
 * 把一段源码切成覆盖全长的 segments，并给出所有映射到富文本内容的源下标。
 *
 * - `segments` 相邻、连续、不重叠，marker 段只带 `sl-source-marker`；内容段同时带命中它的
 *   全部 mark 类（外层 token 的类在前，内层在后）。
 * - `positions` 升序，排除 marker、codespan 的 CommonMark padding 与可解码 named entity 的续位。
 * - `tokens[].raw` 之和不等于 `source.length` 时也不抛错：少了按普通内容补齐，多了或嵌套
 *   越界都夹在 [0, source.length] 内。
 */
export function inlineSourceLayout(
  source: string,
  tokens: readonly InlineSourceToken[],
): InlineSourceLayout {
  const sourceLength = source.length
  if (sourceLength === 0) return { positions: [], segments: [] }

  const styleRanges: StyleRange[] = []
  const markerRanges: Array<readonly [number, number]> = []
  const continuationRanges: Array<readonly [number, number]> = []

  const clampRange = (from: number, to: number): readonly [number, number] => [
    Math.max(0, Math.min(sourceLength, from)),
    Math.max(0, Math.min(sourceLength, to)),
  ]
  const addMarker = (from: number, to: number): void => {
    const [start, end] = clampRange(from, to)
    if (end > start) markerRanges.push([start, end])
  }
  const addContinuation = (from: number, to: number): void => {
    const [start, end] = clampRange(from, to)
    if (end > start) continuationRanges.push([start, end])
  }
  const addStyle = (from: number, to: number, className: string): void => {
    const [start, end] = clampRange(from, to)
    if (end > start) styleRanges.push({ from: start, to: end, className })
  }

  const stack: TokenFrame[] = [
    {
      tokens: Array.isArray(tokens) ? tokens : [],
      index: 0,
      cursor: 0,
      limit: sourceLength,
    },
  ]
  const pushChildren = (token: InlineSourceToken, from: number, to: number): void => {
    if (!Array.isArray(token.tokens) || token.tokens.length === 0 || to <= from) return
    stack.push({ tokens: token.tokens, index: 0, cursor: from, limit: to })
  }
  const addWrapped = (
    token: InlineSourceToken,
    from: number,
    to: number,
    markerLength: number,
    className: string,
  ): void => {
    addMarker(from, Math.min(from + markerLength, to))
    addMarker(Math.max(from, to - markerLength), to)
    if (to - from <= markerLength * 2) return
    const contentFrom = from + markerLength
    const contentTo = to - markerLength
    addStyle(contentFrom, contentTo, className)
    pushChildren(token, contentFrom, contentTo)
  }

  while (stack.length > 0) {
    const frame = stack[stack.length - 1]
    if (frame.index >= frame.tokens.length || frame.cursor >= frame.limit) {
      stack.pop()
      continue
    }

    const token = frame.tokens[frame.index]
    frame.index += 1
    const raw = typeof token?.raw === 'string' ? token.raw : ''
    const available = frame.limit - frame.cursor
    if (raw.length === 0 || available <= 0) continue

    const from = frame.cursor
    const spanLength = Math.min(raw.length, available)
    const to = from + spanLength
    const spanRaw = raw.slice(0, spanLength)
    frame.cursor = to

    switch (token.type) {
      case 'strong':
        addWrapped(token, from, to, 2, BOLD_CLASS)
        break
      case 'em':
        addWrapped(token, from, to, 1, ITALIC_CLASS)
        break
      case 'del':
        addWrapped(token, from, to, 2, STRIKE_CLASS)
        break
      case 'eqHighlight':
        addWrapped(token, from, to, 2, 'sl-eq')
        break
      case 'caretSup':
        addWrapped(token, from, to, 1, 'sl-sup')
        break
      case 'tildeSub':
        addWrapped(token, from, to, 1, 'sl-sub')
        break
      case 'escape':
      case 'eqEscaped':
        addMarker(from, Math.min(from + 1, to))
        break
      case 'codespan': {
        const openingLength = leadingBacktickRun(spanRaw)
        if (openingLength === 0) break
        let closingLength = 0
        while (
          closingLength < spanRaw.length &&
          spanRaw[spanRaw.length - 1 - closingLength] === '`'
        ) {
          closingLength += 1
        }
        // 两端 run 不等长（或只有一枚开引号）不是正常 codespan：保守地当普通内容。
        if (closingLength !== openingLength || spanLength < openingLength * 2) break

        let contentFrom = openingLength
        let contentTo = spanLength - openingLength
        if (contentTo - contentFrom >= 2) {
          const first = spanRaw[contentFrom]
          const last = spanRaw[contentTo - 1]
          let hasNonPadding = false
          for (let index = contentFrom; index < contentTo; index += 1) {
            if (spanRaw[index] !== ' ' && spanRaw[index] !== '\n') {
              hasNonPadding = true
              break
            }
          }
          // marked 先把换行归一成空格；两端都是空格且不全是空格时，CommonMark 各移除一枚。
          if (
            hasNonPadding &&
            (first === ' ' || first === '\n') &&
            (last === ' ' || last === '\n')
          ) {
            contentFrom += 1
            contentTo -= 1
          }
        }
        // padding 也映射不到富文本字符，与反引号一起归入 marker，避免 positions 多出空位。
        addMarker(from, from + contentFrom)
        addMarker(from + contentTo, to)
        addStyle(from + contentFrom, from + contentTo, CODE_CLASS)
        break
      }
      case 'link': {
        const angle = /^<([^<>\n]+)>$/.exec(spanRaw)
        if (angle) {
          // 自动链接：尖括号是语法，真正的文字只有里面的地址/邮箱。
          addMarker(from, from + 1)
          addMarker(to - 1, to)
          if (to - from > 2) addStyle(from + 1, to - 1, LINK_CLASS)
          break
        }
        const closingBracket = spanRaw[0] === '[' ? findClosingBracket(spanRaw) : -1
        if (closingBracket > 0) {
          const textFrom = from + 1
          const textTo = from + closingBracket
          addMarker(from, textFrom)
          addMarker(textTo, to)
          if (textTo > textFrom) {
            addStyle(textFrom, textTo, LINK_CLASS)
            pushChildren(token, textFrom, textTo)
          }
        } else {
          // 自动链接、裸链接或其他非 `[...]` 形状：不猜 marker，整段作为带链接样式的内容。
          addStyle(from, to, LINK_CLASS)
          pushChildren(token, from, to)
        }
        break
      }
      case 'text': {
        // 必须与 @tiptap/core 的 decodeHtmlEntities 同一口径：只解 amp/lt/gt/quot
        // 与数字实体；把 &nbsp; 等当成已解码会让 positions 比真实正文多算续位。
        const entityPattern = /&(?:#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|([a-zA-Z]+));/g
        let match: RegExpExecArray | null
        while ((match = entityPattern.exec(spanRaw)) !== null) {
          if (match[1] !== undefined && !NAMED_ENTITIES.has(match[1])) continue
          const entityStart = from + match.index
          addContinuation(entityStart + 1, entityStart + match[0].length)
        }
        break
      }
      default:
        // 未知 token 整段都是原样内容；不解析其子 token，也就不会误把子标记当定界符。
        break
    }
  }

  // breakpoint 合并：同一格内 marker 优先，内容类按原遍历顺序去重，相邻同样式段再并起来。
  const points = new Set<number>([0, sourceLength])
  const styleStarts = new Map<number, number[]>()
  const styleEnds = new Map<number, number[]>()
  const markerDelta = new Map<number, number>()
  for (let index = 0; index < styleRanges.length; index += 1) {
    const range = styleRanges[index]
    points.add(range.from)
    points.add(range.to)
    const starts = styleStarts.get(range.from)
    if (starts) starts.push(index)
    else styleStarts.set(range.from, [index])
    const ends = styleEnds.get(range.to)
    if (ends) ends.push(index)
    else styleEnds.set(range.to, [index])
  }
  for (const [from, to] of markerRanges) {
    points.add(from)
    points.add(to)
    markerDelta.set(from, (markerDelta.get(from) ?? 0) + 1)
    markerDelta.set(to, (markerDelta.get(to) ?? 0) - 1)
  }
  const sortedPoints = Array.from(points).sort((left, right) => left - right)
  const activeStyles = new Set<number>()
  let activeMarkers = 0
  const segments: InlineSourceSegment[] = []

  for (let index = 0; index < sortedPoints.length - 1; index += 1) {
    const from = sortedPoints[index]
    const to = sortedPoints[index + 1]
    if (to <= from) continue

    for (const styleIndex of styleEnds.get(from) ?? []) activeStyles.delete(styleIndex)
    for (const styleIndex of styleStarts.get(from) ?? []) activeStyles.add(styleIndex)
    activeMarkers += markerDelta.get(from) ?? 0

    let marker = false
    let classes: string[] = []
    if (activeMarkers > 0) {
      marker = true
      classes = [MARKER_CLASS]
    } else {
      const seen = new Set<string>()
      for (const styleIndex of Array.from(activeStyles).sort((left, right) => left - right)) {
        const className = styleRanges[styleIndex].className
        if (seen.has(className)) continue
        seen.add(className)
        classes.push(className)
      }
    }

    const previous = segments[segments.length - 1]
    if (
      previous &&
      previous.to === from &&
      previous.marker === marker &&
      hasSameClasses(previous.classes, classes)
    ) {
      previous.to = to
    } else {
      segments.push({ from, to, classes, marker })
    }
  }

  // positions 是 marker 与实体续位之外的全部源下标；两套排除区间先并集，再单遍铺开。
  const exclusions = [...markerRanges, ...continuationRanges].sort(
    (left, right) => left[0] - right[0] || left[1] - right[1],
  )
  const positions: number[] = []
  let coveredUntil = 0
  for (const [from, to] of exclusions) {
    const start = Math.max(from, coveredUntil)
    for (let index = coveredUntil; index < start; index += 1) positions.push(index)
    if (to > coveredUntil) coveredUntil = to
  }
  for (let index = coveredUntil; index < sourceLength; index += 1) positions.push(index)

  return { positions, segments }
}

function layoutSourceLength(layout: InlineSourceLayout): number {
  // 由 inlineSourceLayout 产出的 layout 中 segments 恒覆盖 [0, source.length]。
  return layout.segments.length === 0 ? 0 : layout.segments[layout.segments.length - 1].to
}

function clampIntegerOffset(offset: number, maximum: number): number {
  if (!Number.isFinite(offset)) return offset === Number.POSITIVE_INFINITY ? maximum : 0
  return Math.max(0, Math.min(maximum, Math.trunc(offset)))
}

/**
 * 把富文本内容边界（前 `contentOffset` 个内容字符之后）映射到源码边界。
 *
 * 0 映射到源码开头（首个开 marker 之前），`positions.length` 映射到源码末尾（末个闭 marker
 * 之后），中间的内容边界用下一个内容字符的源码起点，因此实体、嵌套格式的 marker 会被整段
 * 跨过。越界夹到 [0, source.length]；空内容时 offset<=0 映射 0，正 offset 映射源码末尾。
 */
export function sourceOffsetForContentOffset(
  layout: InlineSourceLayout,
  contentOffset: number,
): number {
  const sourceLength = layoutSourceLength(layout)
  const count = layout.positions.length
  if (!Number.isFinite(contentOffset)) {
    return contentOffset === Number.POSITIVE_INFINITY ? sourceLength : 0
  }
  const offset = Math.trunc(contentOffset)
  if (offset <= 0) return 0
  if (offset >= count) return sourceLength
  return layout.positions[offset]
}

/**
 * 把任意源码边界映射回富文本内容边界：统计起点严格在 `sourceOffset` 之前的内容字符数。
 * marker / 实体续位内部会落到相邻的富文本边界；越界夹到 [0, source.length]，结果在
 * [0, positions.length]。
 */
export function contentOffsetForSourceOffset(
  layout: InlineSourceLayout,
  sourceOffset: number,
): number {
  const offset = clampIntegerOffset(sourceOffset, layoutSourceLength(layout))
  const positions = layout.positions
  let low = 0
  let high = positions.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (positions[middle] < offset) low = middle + 1
    else high = middle
  }
  return low
}

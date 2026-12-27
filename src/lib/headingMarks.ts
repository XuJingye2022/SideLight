import { Extension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

import {
  DEFAULT_HEADING_TEMPLATES,
  collectHeadingEntries,
  normalizeHeadingNumberTemplates,
  numberHeadings,
  type HeadingEntry,
  type HeadingTemplateSource,
} from './headingNumbers.ts'

/**
 * issue #4：编辑视图里的标题级别标记（H1–H6）与可选自动编号。
 *
 * 两种文档装饰，都是纯视图层，不改 schema、不改节点属性、不进 Markdown 序列化：
 * - `Decoration.node(from, to, { class: 'sl-heading-leveled' })`：给标题挂类（position: relative 作为
 *   药丸的定位参照）。**不给标题加 padding、不占文档流**：行内编号与标题文字都从正文列同一条左边缘开始。
 * - `Decoration.widget(from + 1, …, { side: -1 })`：标题内容开头的一枚 `contenteditable=false`、
 *   `aria-hidden=true`、`user-select:none` 的装饰 DOM。里面两个 span：`.sl-heading-level`（H1–H6，
 *   绝对定位在标题块左侧的页边空白里：right: calc(100% + gap)，是否可见由 App 实测页边空间后挂的
 *   `.sl-heading-gutter` 类决定）与 `.sl-hnumber`（编号，行内排在标题文字前，看起来像标题前缀）。
 *   它不在文档里、不进 getText/getHTML/getMarkdown，复制时 ProseMirror 按文档切片序列化也不会带上。
 *
 * 性能：逐键不全量重建。只有「改到标题边界 / 插入片段里有块级节点 / 新范围里出现标题」
 * 才重扫文档（headingStructureTouched）；普通正文打字、标题内改字只把位置映射过去。
 * 设置变化由 App 派一条带 refresh meta 的事务触发重建；选区变化直接返回上一个 state。
 */

export type HeadingMarksOptions = {
  /** 显示 H1–H6 级别标记 */
  showLevels: boolean
  /** 显示自动编号 */
  numbering: boolean
  /** 六级编号模板（H1…H6 各一条；空串 = 该级不显示编号，非法值逐级回退该级默认） */
  templates: readonly string[]
}

export type HeadingMarksState = {
  set: DecorationSet
  /** 当前文档里的标题区间与级别（按文档顺序，含嵌套标题） */
  headings: HeadingEntry[]
  /** 设置指纹：showLevels | numbering | normalized template */
  signature: string
  /** 是否挂着装饰（级别或非空编号至少一个） */
  active: boolean
  /** 诊断计数：真正重扫文档、重建装饰的次数（单测用它证明逐键不重建） */
  builds: number
}

export const headingMarksKey = new PluginKey<HeadingMarksState>('sidelightHeadingMarks')

/** 设置指纹：六级模板先逐级归一，非法模板与显式写默认模板视为同一份设置，不触发多余重建 */
export function headingOptionsSignature(options: HeadingMarksOptions): string {
  return `${options.showLevels ? 1 : 0}|${options.numbering ? 1 : 0}|${normalizeHeadingNumberTemplates(options.templates).join('\u001f')}`
}

/** 装饰 DOM：只在视图挂载时由 ProseMirror 调 toDOM 创建（Node 单测不碰 document） */
function makeHeadingMarkDom(level: number, levelText: string, number: string): HTMLElement {
  const mark = document.createElement('span')
  mark.className = 'sl-heading-mark'
  mark.setAttribute('contenteditable', 'false')
  mark.setAttribute('aria-hidden', 'true')
  mark.dataset.level = String(level)
  if (levelText) {
    const badge = document.createElement('span')
    badge.className = 'sl-heading-level'
    badge.textContent = levelText
    mark.append(badge)
  }
  if (number) {
    const label = document.createElement('span')
    label.className = 'sl-hnumber'
    label.textContent = number
    mark.append(label)
    // 编号与标题文字之间的一个空格（与预览 / 导出插入的文本节点同形）；属于装饰 DOM，不进文档与复制
    mark.append(document.createTextNode(' '))
  }
  return mark
}

/**
 * 纯函数：从文档算出标题装饰（不改 doc）。单测直接调它，不建 Editor。
 * 顺序：标题区间 + 编号 → 节点类装饰 + 每标题一枚 widget。
 */
export function buildHeadingMarks(
  doc: ProseMirrorNode,
  options: HeadingMarksOptions,
  previous?: HeadingMarksState,
): HeadingMarksState {
  const showLevels = Boolean(options.showLevels)
  const numbering = Boolean(options.numbering)
  const templates = normalizeHeadingNumberTemplates(options.templates)
  const signature = headingOptionsSignature(options)
  const headings = collectHeadingEntries(doc)
  const numbers = numbering ? numberHeadings(headings.map((heading) => heading.level), templates) : []
  const decorations: Decoration[] = []
  headings.forEach((heading, index) => {
    const number = numbering ? numbers[index] ?? '' : ''
    if (!showLevels && number.length === 0) return
    if (showLevels) {
      decorations.push(
        Decoration.node(heading.from, heading.to, { class: 'sl-heading-leveled' }, { slHeadingNode: true }),
      )
    }
    const levelText = showLevels ? `H${heading.level}` : ''
    const spec = {
      side: -1,
      ignoreSelection: true,
      marks: [],
      // 键带上位置、级别与显示文字：任何一个变了都换 DOM；同一文档里也不会撞键
      key: `sl-heading@${heading.from}:${heading.level}:${levelText}:${number}`,
      // 测试与排障读数（WidgetType.spec 原样保留自定义字段）
      level: heading.level,
      levelText,
      number,
    }
    decorations.push(
      Decoration.widget(heading.from + 1, () => makeHeadingMarkDom(heading.level, levelText, number), spec),
    )
  })
  return {
    set: decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty,
    headings,
    signature,
    active: decorations.length > 0,
    builds: (previous?.builds ?? 0) + 1,
  }
}

type SliceLike = { content: { forEach: (callback: (node: ProseMirrorNode) => void) => void } }

/** 这一步替换进去的是不是纯行内内容（打字 / 行内粘贴 / 删除文字）；块级片段一律当结构改动 */
function stepSliceInline(step: unknown): boolean {
  const slice = (step as { slice?: SliceLike }).slice
  if (!slice) return false
  let inline = true
  slice.content.forEach((node) => {
    if (node.isBlock) inline = false
  })
  return inline
}

/** 旧区间有没有碰到标题节点本身：严格落在标题内容里的替换不算（标题内改字不改变编号） */
function touchesHeadingBoundary(oldStart: number, oldEnd: number, headings: readonly HeadingEntry[]): boolean {
  for (const heading of headings) {
    if (oldStart >= heading.from + 1 && oldEnd <= heading.to - 1) continue
    if (oldStart === oldEnd) {
      if (oldStart === heading.from || oldStart === heading.to) return true
    } else if (oldStart < heading.to && oldEnd > heading.from) {
      return true
    }
  }
  return false
}

/**
 * 这次事务有没有可能改变标题的个数、顺序或级别。
 * 逐键快路径返回 false：纯行内、不碰标题边界、新范围里没有标题节点。
 */
export function headingStructureTouched(
  transaction: Transaction,
  newDoc: ProseMirrorNode,
  headings: readonly HeadingEntry[],
): boolean {
  for (let index = 0; index < transaction.steps.length; index += 1) {
    const step = transaction.steps[index]
    if (!stepSliceInline(step)) return true
    let ranges = 0
    let touched = false
    step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
      ranges += 1
      if (touched) return
      if (touchesHeadingBoundary(oldStart, oldEnd, headings)) {
        touched = true
        return
      }
      // 新范围（映射到最终文档）里出现 heading：段落变标题、粘贴标题等都不碰旧标题区间，靠这一步抓
      const rest = transaction.mapping.slice(index + 1)
      const from = Math.max(0, Math.min(newDoc.content.size, rest.map(newStart, 1)))
      const to = Math.max(from, Math.min(newDoc.content.size, rest.map(newEnd, -1)))
      if (to <= from) return
      newDoc.nodesBetween(from, to, (node, pos) => {
        // 只认「起点落在新范围里」的标题：nodesBetween 会把包含 from 的外层标题也交出来
        // （标题末尾打字时 from 落在标题内容末尾，外层标题起点在 from 之前，不算新标题）
        if (node.type.name === 'heading' && pos >= from) {
          touched = true
          return false
        }
        return !touched
      })
    })
    if (ranges === 0 || touched) return true
  }
  return false
}

/** 插件：单测可单独用 `EditorState.create({ schema, doc, plugins: [plugin] })` 验重建判据 */
export function createHeadingMarksPlugin(getOptions: () => HeadingMarksOptions): Plugin<HeadingMarksState> {
  return new Plugin<HeadingMarksState>({
    key: headingMarksKey,
    state: {
      init: (_config, state) => buildHeadingMarks(state.doc, getOptions()),
      apply(transaction, previous, _oldState, newState) {
        const options = getOptions()
        const signature = headingOptionsSignature(options)
        const refresh = (transaction.getMeta(headingMarksKey) as { refresh?: boolean } | undefined)?.refresh === true
        if (refresh || signature !== previous.signature) {
          // 设置没变（例如初始挂载 / StrictMode 多派一次）只回上一个 state，不白扫文档
          if (signature === previous.signature) return previous
          return buildHeadingMarks(newState.doc, options, previous)
        }
        if (!transaction.docChanged) {
          // 光标进标题 / 换选区：编号与级别一直显示，装饰不变 → 同一个 state
          return previous
        }
        if (headingStructureTouched(transaction, newState.doc, previous.headings)) {
          return buildHeadingMarks(newState.doc, options, previous)
        }
        // 只改文字：标题区间、编号都不变，位置映射过去即可（TOC 同一套快路径）
        const headings = previous.headings.map((heading) => ({
          ...heading,
          from: transaction.mapping.map(heading.from, 1),
          to: transaction.mapping.map(heading.to, -1),
        }))
        return {
          ...previous,
          headings,
          set: previous.set.map(transaction.mapping, newState.doc),
        }
      },
    },
    props: {
      decorations: (state) => headingMarksKey.getState(state)?.set ?? null,
    },
  })
}

/** App 挂的扩展：只挂装饰，不改正文、不进序列化 */
export function createHeadingMarks(getOptions: () => HeadingMarksOptions): Extension {
  return Extension.create({
    name: 'sidelightHeadingMarks',
    addProseMirrorPlugins() {
      return [createHeadingMarksPlugin(getOptions)]
    },
  })
}

export type HeadingNumberWrite = {
  /** 要插入的位置：标题内容开头（from + 1） */
  pos: number
  /** 要插入的文字：编号 + 一个空格 */
  prefix: string
  /** 计算出来的编号（未带空格） */
  number: string
  level: number
  from: number
  to: number
}

export type HeadingNumberWritePlan = {
  writes: HeadingNumberWrite[]
  /** 已有编号或算不出编号而跳过的标题数 */
  skipped: number
  /** 其中因为「当前级别模板留空 / 算不出编号」而跳过的标题数（用于区分提示文案） */
  noNumber: number
  /** 文档里的标题总数 */
  total: number
}

/**
 * 显式「把标题编号写入正文」的执行计划（纯函数）：
 * 按当前六级模板算出每个标题的编号；标题文字已经以「编号 + 空格」开头（或整段就是编号）的跳过，
 * 所以连续执行两次不会重复叠加。调用方在同一个事务里从后往前插入 writes。
 */
export function planHeadingNumberWrites(
  doc: ProseMirrorNode,
  templates: HeadingTemplateSource = DEFAULT_HEADING_TEMPLATES,
): HeadingNumberWritePlan {
  const entries = collectHeadingEntries(doc)
  const numbers = numberHeadings(
    entries.map((entry) => entry.level),
    templates,
  )
  const writes: HeadingNumberWrite[] = []
  let skipped = 0
  let noNumber = 0
  entries.forEach((entry, index) => {
    const number = numbers[index] ?? ''
    if (number.length === 0) {
      skipped += 1
      noNumber += 1
      return
    }
    const text = doc.nodeAt(entry.from)?.textContent ?? ''
    if (text.startsWith(`${number} `) || text === number) {
      skipped += 1
      return
    }
    writes.push({
      pos: entry.from + 1,
      prefix: `${number} `,
      number,
      level: entry.level,
      from: entry.from,
      to: entry.to,
    })
  })
  return { writes, skipped, noNumber, total: entries.length }
}

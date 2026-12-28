import { Extension, getMarkRange, type Editor, type Range } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type EditorState, type Selection } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'
import { inlineSourceLayout, type InlineSourceLayout, type InlineSourceToken } from './inlineSourceLayout.ts'

/**
 * 光标进入行内 mark 时，把这一小段富文本换成可编辑的 Markdown 源码。
 *
 * widget 没有文档光标位置（side 只决定它在光标前还是后）。要让 `**`、`~~`、`==`
 * 能逐字符经过和删除，只能让它们暂时成为真实的文本：这里用 Decoration 藏起富文本，
 * 在原位放一个 contenteditable 的源码片段，输入再用同一套 Markdown 解析器写回 mark。
 * 片段只在视图层存在，不改文档结构；进入/离开不写盘、不进撤销。
 */
const SOURCE_MARK_NAMES = new Set(['bold', 'italic', 'strike', 'code', 'link'])
const SYNTAX_SOURCE_MARK_NAMES = new Set(['eqHighlight', 'caretSup', 'tildeSub'])

type ActiveInlineSource = { id: number; from: number; to: number; source: string }

export type InlineSourceTarget = { from: number; to: number }

const inlineSourceKey = new PluginKey<ActiveInlineSource | undefined>('sidelightInlineMarkdownSource')

const widest = (ranges: readonly Range[]): Range | undefined =>
  ranges.reduce<Range | undefined>((best, range) => (!best || range.to - range.from > best.to - best.from ? range : best), undefined)

/**
 * 当前空光标该进入哪一段源码。只有确实是「移动到了 mark」才返回：输入规则刚转换完
 * （docChanged）不自动铺开；移动到边界时也要有上一笔选区，避免程序设置光标就露源码。
 */
export function inlineSourceTarget(
  doc: ProseMirrorNode,
  selection: Selection,
  previous: Selection | null,
  docChanged: boolean,
  inlineSyntax = true,
): InlineSourceTarget | null {
  if (!selection.empty || docChanged) return null
  const $from = selection.$from
  if (!$from.parent.isTextblock || $from.parent.type.spec.code) return null
  const seen = new Set<string>()
  const ranges: Range[] = []
  const allowed = (name: string) =>
    SOURCE_MARK_NAMES.has(name) || (inlineSyntax && SYNTAX_SOURCE_MARK_NAMES.has(name))
  for (const mark of [...$from.marks(), ...($from.nodeAfter?.marks ?? [])]) {
    if (!allowed(mark.type.name)) continue
    const range = getMarkRange($from, mark.type, mark.attrs)
    if (!range || !canSourceRange(doc, range.from, range.to, allowed)) continue
    const id = `${range.from}:${range.to}`
    if (seen.has(id)) continue
    seen.add(id)
    ranges.push(range)
  }
  if (ranges.length === 0) return null
  const inside = ranges.filter((range) => selection.from > range.from && selection.from < range.to)
  if (inside.length > 0) return widest(inside) ?? null
  if (!previous || !previous.empty || previous.from === selection.from) return null
  const starts = ranges.filter((range) => range.from === selection.from)
  const ends = ranges.filter((range) => range.to === selection.from)
  // 相邻两个 mark 共用边界：朝哪边移动就进哪一边，不能只按宽窄猜。
  const boundary =
    previous.from < selection.from
      ? starts.length > 0
        ? starts
        : ends
      : ends.length > 0
        ? ends
        : starts
  return widest(boundary) ?? null
}

/** 含行内 HTML mark 或图片/公式等 atom 的区间不能用源码片段：布局与真实解析对不上。 */
function canSourceRange(doc: ProseMirrorNode, from: number, to: number, allowed: (name: string) => boolean): boolean {
  let ok = true
  doc.nodesBetween(from, to, (node) => {
    if (!ok) return false
    if (node.isInline && !node.isText) ok = false
    if (node.isText && node.marks.some((mark) => !allowed(mark.type.name))) ok = false
    return ok
  })
  return ok
}

function markdownManager(editor: Editor) {
  return editor.markdown ?? editor.storage.markdown?.manager
}

/** 把一段同段文本的富文本 mark 序列化回规范 Markdown；含 atom 或跨段则不做源码视图片段。 */
function fragmentSource(editor: Editor, doc: ProseMirrorNode, from: number, to: number): string | null {
  const manager = markdownManager(editor)
  if (!manager || from >= to) return null
  const $from = doc.resolve(from)
  const $to = doc.resolve(to)
  if (!$from.sameParent($to) || !$from.parent.isTextblock) return null
  let textOnly = true
  doc.nodesBetween(from, to, (node) => {
    if (node.isInline && !node.isText) textOnly = false
  })
  if (!textOnly) return null
  const slice = doc.slice(from, to)
  try {
    const source = manager.serialize({
      type: 'doc',
      content: [{ type: 'paragraph', content: slice.content.toJSON() }],
    })
    const trimmed = source.replace(/\n+$/, '')
    return trimmed || null
  } catch {
    return null
  }
}

function sourceLayout(editor: Editor, source: string): InlineSourceLayout {
  const manager = markdownManager(editor)
  const tokens = manager?.instance.Lexer.lexInline(source) ?? []
  return inlineSourceLayout(source, tokens as unknown as InlineSourceToken[])
}

/** 把源码片段里的源码偏移还原为富文本位置；marker 与实体续位不占正文位置。 */
function sourceToRichOffset(layout: InlineSourceLayout, offset: number): number {
  let rich = 0
  while (rich < layout.positions.length && layout.positions[rich] < offset) rich += 1
  return rich
}

class InlineSourceController {
  private source: HTMLSpanElement | undefined
  private rendered: string | undefined
  private frame: number | undefined
  private composing = false
  private nextId = 0
  private suppressed: number | undefined
  private pending: { previous: Selection; docChanged: boolean } | null = null

  private readonly view: EditorView
  private readonly editor: Editor
  private readonly inlineSyntax: () => boolean

  constructor(view: EditorView, editor: Editor, inlineSyntax: () => boolean) {
    this.view = view
    this.editor = editor
    this.inlineSyntax = inlineSyntax
    this.document.addEventListener('pointerdown', this.pointerDown, true)
    this.document.addEventListener('focusout', this.schedule)
    this.document.addEventListener('focusin', this.schedule)
    this.window.addEventListener('blur', this.schedule)
  }

  private get document() {
    return this.view.dom.ownerDocument
  }

  private get window() {
    return this.document.defaultView!
  }

  update(_view: EditorView, previous: EditorState) {
    // ProseMirror 偶尔会在同一选区上再派一次 selection 事务；它不能把「上一次移动」抹掉。
    // 只有真换选区或真改文档时，才更新进入源码片段所依据的那一笔。
    if (previous.doc !== this.view.state.doc || !previous.selection.eq(this.view.state.selection)) {
      this.pending = { previous: previous.selection, docChanged: previous.doc !== this.view.state.doc }
    }
    const active = inlineSourceKey.getState(this.view.state)
    if (active && this.source) {
      if (!this.composing) this.render(active.source)
    } else if (!active && this.source) {
      this.source = undefined
      this.rendered = undefined
    }
    this.schedule()
  }

  destroy() {
    this.document.removeEventListener('pointerdown', this.pointerDown, true)
    this.document.removeEventListener('focusout', this.schedule)
    this.document.removeEventListener('focusin', this.schedule)
    this.window.removeEventListener('blur', this.schedule)
    if (this.frame !== undefined) this.window.cancelAnimationFrame(this.frame)
  }

  private pointerDown = (event: PointerEvent) => {
    if (event.button !== 0 || !event.isPrimary) return
    if (
      this.source !== undefined &&
      event.target instanceof Node &&
      this.view.dom.contains(event.target) &&
      !this.source.contains(event.target)
    ) {
      // 嵌套 contenteditable 会抢住焦点；先交回编辑器，让正常鼠标处理放新选区。
      this.source.blur()
      this.view.dom.focus()
    }
  }

  private schedule = () => {
    if (this.frame !== undefined) return
    this.frame = this.window.requestAnimationFrame(() => {
      this.frame = undefined
      if (!this.composing) this.reconcile()
    })
  }

  private reconcile() {
    let state = this.view.state
    const active = inlineSourceKey.getState(state)
    if (active) {
      if (this.source?.contains(this.document.activeElement)) return
      // 焦点去了工具栏等地方：收起片段，但保留进入前选区，不把源码控件留在页面上。
      this.source = undefined
      this.rendered = undefined
      this.view.dispatch(state.tr.setMeta(inlineSourceKey, { active: undefined }))
      return
    }
    if (!this.view.editable) return
    this.syncNativeSelection()
    state = this.view.state
    if (!this.view.hasFocus() || !state.selection.empty) return
    const from = state.selection.from
    if (from === this.suppressed) {
      this.pending = null
      return
    }
    this.suppressed = undefined
    const pending = this.pending
    this.pending = null
    if (pending === null) return
    const target = inlineSourceTarget(state.doc, state.selection, pending.previous, pending.docChanged, this.inlineSyntax())
    if (!target) return
    const source = fragmentSource(this.editor, state.doc, target.from, target.to)
    if (source === null) return
    const layout = sourceLayout(this.editor, source)
    let offset: number
    if (from === target.to) offset = source.length
    else if (from === target.from) {
      offset = pending.previous.empty && pending.previous.from < from ? 0 : (layout.positions[0] ?? 0)
    } else offset = layout.positions[from - target.from] ?? source.length
    const next: ActiveInlineSource = { id: ++this.nextId, ...target, source }
    this.view.dispatch(state.tr.setMeta(inlineSourceKey, { active: next }))
    this.source?.focus()
    this.selectSource(offset)
  }

  /** Chromium 有时先把 selectionchange 落到 DOM，再轮到 ProseMirror 更新 state；取稳定的 DOM 选区补上。 */
  private syncNativeSelection() {
    const selection = this.document.getSelection()
    if (
      !this.view.hasFocus() ||
      !selection?.anchorNode ||
      !selection.focusNode ||
      !this.view.dom.contains(selection.anchorNode) ||
      !this.view.dom.contains(selection.focusNode) ||
      this.source?.contains(selection.anchorNode) ||
      this.source?.contains(selection.focusNode) ||
      !(this.view.state.selection instanceof TextSelection)
    )
      return
    try {
      const anchor = this.view.posAtDOM(selection.anchorNode, selection.anchorOffset)
      const head = this.view.posAtDOM(selection.focusNode, selection.focusOffset)
      const state = this.view.state
      if (anchor === state.selection.anchor && head === state.selection.head) return
      this.view.dispatch(
        state.tr.setSelection(TextSelection.between(state.doc.resolve(anchor), state.doc.resolve(head))),
      )
    } catch {
      // DOM 与文档在切换竞态中暂时对不上，等下一次选区事件。
    }
  }

  createSourceElement(): HTMLElement {
    const wrapper = this.document.createElement('span')
    wrapper.className = 'sl-inline-source-wrap'
    const source = this.document.createElement('span')
    source.className = 'sl-inline-source'
    source.setAttribute('contenteditable', 'plaintext-only')
    source.tabIndex = -1
    source.setAttribute('role', 'textbox')
    source.setAttribute('aria-label', '行内 Markdown 源码')
    source.spellcheck = false
    wrapper.append(source)
    this.source = source
    this.rendered = undefined
    source.addEventListener('compositionstart', () => {
      this.composing = true
    })
    source.addEventListener('compositionend', () => {
      this.composing = false
      this.input()
    })
    source.addEventListener('input', () => {
      if (!this.composing) this.input()
    })
    source.addEventListener('keydown', this.keyDown)
    source.addEventListener('paste', this.paste)
    const active = inlineSourceKey.getState(this.view.state)
    if (active) this.render(active.source)
    return wrapper
  }

  private render(value: string) {
    if (!this.source || this.rendered === value) return
    const selection = this.sourceSelection()
    const layout = sourceLayout(this.editor, value)
    const children = layout.segments.map((segment) => {
      const span = this.document.createElement('span')
      span.className = segment.classes.join(' ')
      span.textContent = value.slice(segment.from, segment.to)
      return span
    })
    this.source.replaceChildren(...children)
    this.rendered = value
    if (selection) this.selectSource(selection.anchor, selection.head)
  }

  private sourceSelection(): { anchor: number; head: number } | undefined {
    if (!this.source) return undefined
    const selection = this.document.getSelection()
    if (!selection || !this.source.contains(selection.anchorNode) || !this.source.contains(selection.focusNode)) return undefined
    const offset = (node: Node, end: number) => {
      const range = this.document.createRange()
      range.selectNodeContents(this.source!)
      range.setEnd(node, end)
      return range.toString().length
    }
    return {
      anchor: offset(selection.anchorNode!, selection.anchorOffset),
      head: offset(selection.focusNode!, selection.focusOffset),
    }
  }

  private selectSource(anchor: number, head = anchor) {
    if (!this.source) return
    const point = (offset: number): [Node, number] => {
      const walker = this.document.createTreeWalker(this.source!, NodeFilter.SHOW_TEXT)
      let remaining = offset
      let node = walker.nextNode()
      while (node !== null) {
        const text = node.textContent ?? ''
        if (remaining <= text.length) return [node, remaining]
        remaining -= text.length
        node = walker.nextNode()
      }
      return [this.source!, this.source!.childNodes.length]
    }
    this.document.getSelection()?.setBaseAndExtent(...point(anchor), ...point(head))
  }

  private parseSource(source: string): Fragment {
    const manager = markdownManager(this.editor)
    const prefix = 'x '
    if (manager) {
      try {
        const parsed = this.editor.schema.nodeFromJSON(manager.parse(prefix + source))
        const first = parsed.firstChild
        if (parsed.childCount === 1 && first?.isTextblock && first.content.size >= prefix.length) {
          return first.content.cut(prefix.length)
        }
      } catch {
        // 残缺 Markdown 不应吞字：退回普通文本。
      }
    }
    return source ? Fragment.from(this.editor.schema.text(source)) : Fragment.empty
  }

  private input() {
    const active = inlineSourceKey.getState(this.view.state)
    if (!active || !this.source) return
    const selection = this.sourceSelection()
    const source = this.source.textContent ?? ''
    const content = this.parseSource(source)
    const tr = this.view.state.tr.replaceWith(active.from, active.to, content)
    if (tr.doc.eq(this.view.state.doc)) tr.setMeta('addToHistory', false).setMeta('preventUpdate', true)
    else closeHistory(tr)
    tr.setMeta(inlineSourceKey, { active: { ...active, to: active.from + content.size, source } })
    this.view.dispatch(tr)
    this.render(source)
    this.source.focus()
    if (selection) this.selectSource(selection.anchor, selection.head)
  }

  private exitSource() {
    const active = inlineSourceKey.getState(this.view.state)
    if (!active) return
    const layout = sourceLayout(this.editor, active.source)
    const selection = this.sourceSelection()
    const richOffset = (offset: number) => active.from + sourceToRichOffset(layout, offset)
    const anchor = selection ? Math.min(active.to, richOffset(selection.anchor)) : active.from
    const head = selection ? Math.min(active.to, richOffset(selection.head)) : anchor
    this.suppressed = head
    this.source = undefined
    this.rendered = undefined
    const tr = this.view.state.tr.setMeta(inlineSourceKey, { active: undefined })
    tr.setSelection(TextSelection.create(tr.doc, anchor, head))
    this.view.dispatch(tr)
    this.view.focus()
  }

  private keyDown = (event: KeyboardEvent) => {
    if (this.composing || event.isComposing) return
    const mod = event.metaKey || event.ctrlKey
    const key = event.key.toLowerCase()
    if (mod && key === 'z') {
      event.preventDefault()
      this.exitSource()
      if (event.shiftKey) this.editor.commands.redo()
      else this.editor.commands.undo()
      return
    }
    if (mod && key === 'y') {
      event.preventDefault()
      this.exitSource()
      this.editor.commands.redo()
      return
    }
    if (mod && key === 'a') {
      event.preventDefault()
      this.exitSource()
      this.editor.commands.selectAll()
      return
    }
    const selection = this.sourceSelection()
    const boundary =
      selection !== undefined &&
      selection.anchor === selection.head &&
      ((['ArrowLeft', 'Backspace'].includes(event.key) && selection.head === 0) ||
        (['ArrowRight', 'Delete'].includes(event.key) && selection.head === this.source?.textContent?.length))
    if (
      event.key === 'Escape' ||
      event.key === 'Enter' ||
      event.key === 'Tab' ||
      event.key === 'ArrowUp' ||
      event.key === 'ArrowDown' ||
      boundary ||
      (mod && ['b', 'i', 'e'].includes(key)) ||
      (mod && event.shiftKey && key === 'x')
    ) {
      this.exitSource()
      if (event.key === 'Escape') {
        // 这一下只退出源码片段；别再冒泡到页面的 Esc（那会顺手把焦点挪到状态栏）。
        event.preventDefault()
        event.stopPropagation()
      } else if (this.view.someProp('handleKeyDown', (handler) => handler(this.view, event))) {
        event.preventDefault()
      }
      // 未处理的移动键留浏览器默认动作，在还原后的富文本选区上继续走。
    }
  }

  private paste = (event: ClipboardEvent) => {
    if (event.clipboardData === null) return
    const data = event.clipboardData
    if (data.files.length === 0 && !data.getData('text/html') && !/[\r\n]/.test(data.getData('text/plain'))) return
    event.preventDefault()
    this.exitSource()
    this.view.dom.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
    )
  }
}

export type InlineMarkdownSourceOptions = { inlineSyntax: () => boolean }

export const InlineMarkdownSource = Extension.create<InlineMarkdownSourceOptions>({
  name: 'sidelightInlineMarkdownSource',
  addOptions() {
    return { inlineSyntax: () => true }
  },
  addProseMirrorPlugins() {
    let controller: InlineSourceController | undefined
    const editor = this.editor
    const inlineSyntax = this.options.inlineSyntax
    return [
      new Plugin<ActiveInlineSource | undefined>({
        key: inlineSourceKey,
        state: {
          init: () => undefined,
          apply(transaction, active) {
            const meta = transaction.getMeta(inlineSourceKey) as { active: ActiveInlineSource | undefined } | undefined
            if (meta) return meta.active
            if (!active || !transaction.docChanged) return active
            const from = transaction.mapping.map(active.from, -1)
            const to = transaction.mapping.map(active.to, 1)
            if (from < 1 || to > transaction.doc.content.size) return undefined
            const source = fragmentSource(editor, transaction.doc, from, to)
            if (source === null) return undefined
            return { ...active, from, to, source }
          },
        },
        props: {
          decorations(state) {
            const active = inlineSourceKey.getState(state)
            if (!active || !controller) return DecorationSet.empty
            return DecorationSet.create(state.doc, [
              ...(active.from === active.to
                ? []
                : [Decoration.inline(active.from, active.to, { class: 'sl-inline-source-hidden' })]),
              Decoration.widget(active.from, () => controller!.createSourceElement(), {
                key: `sl-inline-source-${active.id}`,
                side: -1,
                marks: [],
                stopEvent: () => true,
                ignoreSelection: true,
              }),
            ])
          },
        },
        view(view) {
          controller = new InlineSourceController(view, editor, inlineSyntax)
          return controller
        },
      }),
    ]
  },
})

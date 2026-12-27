import type { Match } from './find.ts'

type Span = { node: Text; from: number; to: number }

/** 预览沿可见文字做索引，不重复计算 KaTeX 的无障碍副本。 */
export function previewIndex(root: HTMLElement) {
  const spans: Span[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let text = ''
  let block: Element | null = null
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    const parent = node.parentElement
    if (!parent || parent.closest('script,style,[hidden],.katex-mathml') || !parent.getClientRects().length) continue
    const current = parent.closest('p,li,td,th,h1,h2,h3,h4,h5,h6,pre,button,div')
    if (block !== current && text) text += '\n'
    block = current
    const from = text.length
    text += node.data
    spans.push({ node, from, to: text.length })
  }
  return {
    text,
    reveal(match: Match) {
      const start = spans.find(({ to }) => to > match.from)
      const end = spans.find(({ to }) => to >= match.to)
      if (!start?.node.isConnected || !end?.node.isConnected) return
      const range = document.createRange()
      range.setStart(start.node, match.from - start.from)
      range.setEnd(end.node, match.to - end.from)
      const scroller = root.closest('.doc-scroll')
      if (scroller) {
        const box = scroller.getBoundingClientRect()
        const top = range.getBoundingClientRect().top
        if (top < box.top || top + 32 > box.bottom) scroller.scrollTop += top - box.top - box.height / 2
      }
      if (typeof Highlight === 'function' && CSS.highlights) {
        CSS.highlights.set('sl-preview-match', new Highlight(range))
        return () => { CSS.highlights.delete('sl-preview-match') }
      }
      const selection = window.getSelection()
      selection?.removeAllRanges()
      selection?.addRange(range)
      return () => {
        if (selection?.rangeCount && selection.getRangeAt(0) === range) selection.removeAllRanges()
      }
    },
  }
}

export function revealSource(match: Match) {
  const box = document.querySelector<HTMLTextAreaElement>('textarea.source-editor')
  if (!box) return
  box.setSelectionRange(match.from, match.to)
  // 查找框持有焦点时 textarea 不会自动滚动；用相同宽度测量折行后的行高。
  const mirror = box.cloneNode(false) as HTMLTextAreaElement
  mirror.style.cssText = `position:fixed;visibility:hidden;min-height:0;height:1px;width:${box.offsetWidth}px;overflow-y:${box.scrollHeight > box.clientHeight ? 'scroll' : 'hidden'}`
  mirror.value = box.value.slice(0, match.to)
  box.after(mirror)
  box.scrollTop = mirror.scrollHeight - box.clientHeight / 2
  mirror.remove()
}

/** 保持浏览器原生撤销栈。只执行一次编辑，全部替换也能一步撤销。 */
export function replaceSourceText(before: string, after: string) {
  const box = document.querySelector<HTMLTextAreaElement>('textarea.source-editor')
  if (!box || box.value !== before) return false
  if (before === after) return true
  box.focus({ preventScroll: true })
  box.select()
  document.execCommand(after ? 'insertText' : 'delete', false, after)
  return box.value === after
}

/** 离焦的 textarea 不绘制选区。用等宽的只读镜像把高亮投到匹配位置，不改正文或焦点。 */
export function sourceHighlight(match: Match) {
  const box = document.querySelector<HTMLTextAreaElement>('textarea.source-editor')
  if (!box) return
  const layer = document.createElement('div')
  layer.className = 'source-match-layer'
  layer.setAttribute('aria-hidden', 'true')
  const mark = document.createElement('mark')
  const text = box.value
  mark.textContent = text.slice(match.from, match.to)
  const lineEnd = text.indexOf('\n', match.to)
  layer.append(text.slice(0, match.from), mark, text.slice(match.to, lineEnd < 0 ? undefined : lineEnd))
  const tail = document.createElement('div')
  tail.style.height = box.scrollHeight + 'px'
  layer.append(tail)
  box.after(layer)
  const align = () => {
    const style = getComputedStyle(box)
    Object.assign(layer.style, {
      left: box.offsetLeft + box.clientLeft + 'px', top: box.offsetTop + box.clientTop + 'px',
      width: box.clientWidth + 'px', height: box.clientHeight + 'px',
      padding: style.padding, fontFamily: style.fontFamily, fontSize: style.fontSize,
      lineHeight: style.lineHeight, tabSize: style.tabSize, letterSpacing: style.letterSpacing,
    })
    layer.scrollTop = box.scrollTop
  }
  const scroll = () => { layer.scrollTop = box.scrollTop }
  const observer = new ResizeObserver(align)
  observer.observe(box)
  box.addEventListener('scroll', scroll)
  align()
  return () => {
    observer.disconnect()
    box.removeEventListener('scroll', scroll)
    layer.remove()
  }
}

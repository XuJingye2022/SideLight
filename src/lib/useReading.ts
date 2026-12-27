import { useEffect, useRef, useState, type RefObject } from 'react'
import type { Editor } from '@tiptap/core'
import { hostWorkspaceIdOf } from './hostWorkspace.ts'
import { readingIdentity } from './session.ts'
import { positionFor, readingKey, remember } from './reading.ts'
import type { WorkspaceFileNode } from './workspace.ts'

export function useReading(editor: Editor | null, scroller: RefObject<HTMLElement | null>, root?: FileSystemDirectoryHandle | null) {
  const [rootId, setRootId] = useState('')
  const active = useRef('')
  const generation = useRef(0)
  const skipNext = useRef(false)
  useEffect(() => {
    let disposed = false
    setRootId(hostWorkspaceIdOf(root) ?? '')
    if (root && !hostWorkspaceIdOf(root)) void readingIdentity(root).then(id => {
      if (!disposed) setRootId(id)
    })
    return () => { disposed = true }
  }, [root])

  const capture = () => {
    if (!active.current || !editor || editor.isDestroyed) return
    const box = document.querySelector<HTMLTextAreaElement>('textarea.source-editor')
    const selection = window.getSelection()
    let caret = editor.state.selection.head
    if (!box && selection?.focusNode && editor.view.dom.contains(selection.focusNode)) {
      const fromDOM = editor.view.posAtDOM(selection.focusNode, selection.focusOffset)
      if (fromDOM >= 0) caret = fromDOM
    } else if (!box && !editor.isFocused) {
      const saved = positionFor(active.current)
      if (saved && !saved.source) caret = saved.caret
    }
    remember(active.current, {
      source: !!box,
      preview: !!document.querySelector(".preview-pane"),
      caret: box?.selectionStart ?? caret,
      top: box?.scrollTop ?? scroller.current?.scrollTop ?? 0,
    })
  }
  useEffect(() => {
    if (!editor) return
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      clearTimeout(timer)
      timer = setTimeout(capture, 400)
    }
    const beforeBlur = (event: FocusEvent) => {
      if (event.target === editor.view.dom) capture()
    }
    document.addEventListener('focusout', beforeBlur)
    window.addEventListener('pagehide', capture)
    window.addEventListener('blur', capture)
    document.addEventListener('scroll', schedule, true)
    document.addEventListener('selectionchange', schedule)
    editor.on('selectionUpdate', schedule)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('focusout', beforeBlur)
      window.removeEventListener('pagehide', capture)
      window.removeEventListener('blur', capture)
      document.removeEventListener('scroll', schedule, true)
      document.removeEventListener('selectionchange', schedule)
      editor.off('selectionUpdate', schedule)
    }
  }, [editor])

  const start = (file: WorkspaceFileNode | null, directory?: FileSystemDirectoryHandle | null, standalone?: string,
    resume?: (mode: 'source' | 'preview') => void) => {
    capture()
    active.current = ''
    const ticket = ++generation.current
    const skip = skipNext.current
    skipNext.current = false
    if (!editor) return
    // 载入事务同步完成。句柄异步识别返回时若已有输入，不能用旧快照切回源码。
    let loaded = editor.state.doc
    queueMicrotask(() => { if (!editor.isDestroyed) loaded = editor.state.doc })
    const show = (key: string) => {
      if (!key || ticket !== generation.current) return
      active.current = key
      const saved = positionFor(key)
      remember(key)
      if (skip) return
      let attempts = 0
      const restore = () => {
        if (ticket !== generation.current || editor.isDestroyed || skipNext.current || loaded !== editor.state.doc) return
        if (saved && resume && (saved.source || saved.preview === true)) {
          if (attempts++ === 0) resume(saved.source ? 'source' : 'preview')
          const target = saved.source ? 'textarea.source-editor' : '.preview-pane'
          if (!document.querySelector(target)) {
            if (attempts < 60) requestAnimationFrame(restore)
            return
          }
        }
        const box = document.querySelector<HTMLTextAreaElement>('textarea.source-editor')
        if (!saved || !!box !== saved.source) {
          if (scroller.current) scroller.current.scrollTop = 0
          return
        }
        if (box) {
          box.setSelectionRange(saved.caret, saved.caret)
          box.scrollTop = saved.top
        } else {
          editor.commands.setTextSelection(Math.min(saved.caret, editor.state.doc.content.size))
          if (scroller.current) scroller.current.scrollTop = saved.top
        }
      }
      requestAnimationFrame(restore)
    }
    const handle = file?.handle
    const id = hostWorkspaceIdOf(handle)
    if (file && id) show(readingKey(id, file.path))
    else if (standalone) show(readingKey('host', standalone))
    else if (handle && file) {
      void readingIdentity((file.path.includes('/') && directory) || handle)
        .then(key => show(readingKey(key, file.path)))
    }
  }
  return { rootId, start, capture, skipNext, active }
}

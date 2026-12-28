import assert from 'node:assert/strict'
import test from 'node:test'

import { Schema, type Mark, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'

import { inlineSourceTarget } from './inlineMarkdownSource.ts'

const markSpec = { attrs: { href: { default: '' } } }
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    text: { group: 'inline' },
  },
  marks: {
    bold: {},
    italic: {},
    strike: {},
    code: {},
    link: markSpec,
    htmlMark: {},
    eqHighlight: {},
    caretSup: {},
    tildeSub: {},
  },
})

const bold = schema.marks.bold.create()
const italic = schema.marks.italic.create()
const eq = schema.marks.eqHighlight.create()

const para = (...content: ProseMirrorNode[]) => schema.node('paragraph', null, content)
const doc = (...content: ProseMirrorNode[]) => schema.node('doc', null, [para(...content)])
const text = (value: string, marks: readonly Mark[] = []) => schema.text(value, marks)
const select = (document: ProseMirrorNode, from: number, to = from) => TextSelection.create(document, from, to)

test('光标从区间外向右走到粗体开头：返回进入源码片段的目标', () => {
  const document = doc(text('a'), text('bold', [bold]), text('z'))
  assert.deepEqual(inlineSourceTarget(document, select(document, 2), select(document, 1), false), { from: 2, to: 6 })
  // 到达粗体内部（仍空选区）也进入
  assert.deepEqual(inlineSourceTarget(document, select(document, 3), select(document, 2), false), { from: 2, to: 6 })
})

test('从区间外向左走到结尾也返回目标；向右离开到结尾也仍可进入', () => {
  const document = doc(text('a'), text('bold', [bold]), text('z'))
  assert.deepEqual(inlineSourceTarget(document, select(document, 6), select(document, 7), false), { from: 2, to: 6 })
  assert.deepEqual(inlineSourceTarget(document, select(document, 6), select(document, 5), false), { from: 2, to: 6 })
})

test('输入规则刚改完文档、光标没动或非空选区都不自动打开源码', () => {
  const document = doc(text('a'), text('bold', [bold]), text('z'))
  assert.equal(inlineSourceTarget(document, select(document, 2), select(document, 1), true), null)
  assert.equal(inlineSourceTarget(document, select(document, 2), select(document, 2), false), null)
  assert.equal(inlineSourceTarget(document, select(document, 2, 4), select(document, 1), false), null)
})

test('两个 mark 共用一个边界时按移动方向选要进入的那一个', () => {
  const document = doc(text('A', [bold]), text('B', [italic]), text('z'))
  const right = inlineSourceTarget(document, select(document, 2), select(document, 1), false)
  const left = inlineSourceTarget(document, select(document, 2), select(document, 3), false)
  assert.deepEqual(right, { from: 2, to: 3 })
  assert.deepEqual(left, { from: 1, to: 2 })
})

test('重叠 mark 取最宽的区间，单个字符的 mark 边界也能进入', () => {
  const document = doc(text('ab', [bold]), text('c', [bold, italic]), text('z'))
  assert.deepEqual(inlineSourceTarget(document, select(document, 2), select(document, 1), false), { from: 1, to: 4 })
  const one = doc(text('a'), text('b', [italic]), text('z'))
  assert.deepEqual(inlineSourceTarget(one, select(one, 2), select(one, 1), false), { from: 2, to: 3 })
  assert.deepEqual(inlineSourceTarget(one, select(one, 2), select(one, 3), false), { from: 2, to: 3 })
})

test('非行内 mark 与没有选区移动时不进入；`==` 等快捷 mark 也识别', () => {
  const missing = doc(text('a'), text('z'))
  assert.equal(inlineSourceTarget(missing, select(missing, 2), select(missing, 1), false), null)

  const eqDoc = doc(text('a'), text('高亮', [eq]), text('z'))
  assert.deepEqual(inlineSourceTarget(eqDoc, select(eqDoc, 3), select(eqDoc, 2), false), { from: 2, to: 4 })
  assert.equal(inlineSourceTarget(eqDoc, select(eqDoc, 3), select(eqDoc, 2), false, false), null)
})

test('含行内 HTML mark（不在源码布局的 mark 集合里）的区间退回富文本编辑', () => {
  const html = schema.marks.htmlMark.create()
  const document = doc(text('a'), text('高亮', [bold, html]), text('z'))
  assert.equal(inlineSourceTarget(document, select(document, 3), select(document, 2), false), null)
  assert.equal(inlineSourceTarget(document, select(document, 2), select(document, 1), false), null)
})

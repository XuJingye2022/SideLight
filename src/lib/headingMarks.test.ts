import assert from 'node:assert/strict'
import test from 'node:test'

import { getSchema } from '@tiptap/core'
import { MarkdownManager } from '@tiptap/markdown'
import { Schema, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import { StarterKit } from '@tiptap/starter-kit'

import {
  buildHeadingMarks,
  createHeadingMarksPlugin,
  headingMarksKey,
  headingOptionsSignature,
  headingStructureTouched,
  planHeadingNumberWrites,
  type HeadingMarksOptions,
  type HeadingMarksState,
} from './headingMarks.ts'
import {
  DEFAULT_HEADING_TEMPLATES,
  collectHeadingEntries,
  numberHeadingsInDoc,
  type HeadingNumberTemplates,
} from './headingNumbers.ts'

/** 轻量 schema：不建 Editor、不碰 DOM；widget 的 DOM 只在真实视图里由 toDOM 创建 */
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    heading: { attrs: { level: { default: 1 } }, content: 'inline*', group: 'block' },
    blockquote: { content: 'block+', group: 'block' },
    codeBlock: { content: 'text*', group: 'block', code: true, marks: '' },
    text: { group: 'inline' },
  },
})

const para = (text: string) => schema.node('paragraph', null, text ? [schema.text(text)] : [])
const heading = (level: number, text: string) =>
  schema.node('heading', { level }, text ? [schema.text(text)] : [])
const docOf = (...nodes: ProseMirrorNode[]) => schema.node('doc', null, nodes)

const six = (template: string): HeadingNumberTemplates => [template, template, template, template, template, template]
const ZH_TEMPLATES: HeadingNumberTemplates = [
  '第{1}章',
  '第{1}.{2}节',
  '第{1}.{2}.{3}节',
  DEFAULT_HEADING_TEMPLATES[3],
  DEFAULT_HEADING_TEMPLATES[4],
  DEFAULT_HEADING_TEMPLATES[5],
]

const OPTIONS: HeadingMarksOptions = { showLevels: true, numbering: true, templates: DEFAULT_HEADING_TEMPLATES }
const LEVELS_ONLY: HeadingMarksOptions = { showLevels: true, numbering: false, templates: DEFAULT_HEADING_TEMPLATES }

const widgetsOf = (state: HeadingMarksState) =>
  state.set.find().filter((decoration) => decoration.spec.key !== undefined && String(decoration.spec.key).startsWith('sl-heading@'))
const nodeDecosOf = (state: HeadingMarksState) =>
  state.set.find().filter((decoration) => decoration.spec?.slHeadingNode === true)
const widgetSummary = (state: HeadingMarksState) =>
  widgetsOf(state).map((decoration) => ({
    from: decoration.from,
    level: decoration.spec.level,
    levelText: decoration.spec.levelText,
    number: decoration.spec.number,
  }))

/* ── 纯函数 buildHeadingMarks ───────────────────────────────────────── */

test('级别标记：每个 heading 一枚 H1–H6 widget + 一个 sl-heading-leveled 节点类；不把文字写进文档', () => {
  const doc = docOf(...[1, 2, 3, 4, 5, 6].map((level) => heading(level, `标题${level}`)))
  const before = doc.toJSON()
  const state = buildHeadingMarks(doc, LEVELS_ONLY)
  assert.equal(state.active, true)
  assert.equal(state.builds, 1)
  assert.equal(state.headings.length, 6)
  const widgets = widgetSummary(state)
  assert.equal(widgets.length, 6)
  assert.deepEqual(
    widgets.map((widget) => widget.levelText),
    ['H1', 'H2', 'H3', 'H4', 'H5', 'H6'],
  )
  assert.deepEqual(
    widgets.map((widget) => widget.level),
    [1, 2, 3, 4, 5, 6],
  )
  assert.deepEqual(
    widgets.map((widget) => widget.number),
    ['', '', '', '', '', ''],
  )
  // widget 在标题内容开头（from + 1）
  assert.deepEqual(
    widgets.map((widget) => widget.from),
    state.headings.map((entry) => entry.from + 1),
  )
  // 节点类装饰一一对应，不包住非标题；类里不带 padding / 缩进（padding 在 CSS 里已删，位置交给绝对定位）
  assert.equal(nodeDecosOf(state).length, 6)
  assert.deepEqual(
    nodeDecosOf(state).map((decoration) => [decoration.from, decoration.to]),
    state.headings.map((entry) => [entry.from, entry.to]),
  )
  assert.equal(new Set(widgetsOf(state).map((decoration) => decoration.spec.key)).size, 6)
  // 纯函数不改文档
  assert.deepEqual(doc.toJSON(), before)
  assert.equal(doc.textContent.includes('H1'), false)
})

test('编号开、级别开：默认六级模板下 widget.number 按标题顺序为 1、1.1、1.2、2、2.1', () => {
  const doc = docOf(heading(1, '一'), heading(2, '二'), heading(2, '三'), heading(1, '四'), heading(2, '五'))
  const state = buildHeadingMarks(doc, OPTIONS)
  assert.deepEqual(
    widgetSummary(state).map((widget) => widget.number),
    ['1', '1.1', '1.2', '2', '2.1'],
  )
  assert.deepEqual(
    widgetSummary(state).map((widget) => widget.levelText),
    ['H1', 'H2', 'H2', 'H1', 'H2'],
  )
  // 编号不在文档文字里（doc.textContent / 文档 JSON 都看不到编号与标记）
  assert.equal(doc.textContent, '一二三四五')
  assert.equal(JSON.stringify(doc.toJSON()).includes('sl-heading'), false)
  assert.equal(JSON.stringify(doc.toJSON()).includes('sl-hnumber'), false)
})

test('编号关 + 级别关：不挂任何装饰（空集），但仍记下标题区间', () => {
  const doc = docOf(heading(1, '一'), heading(2, '二'))
  const state = buildHeadingMarks(doc, { showLevels: false, numbering: false, templates: DEFAULT_HEADING_TEMPLATES })
  assert.equal(state.active, false)
  assert.equal(state.set.find().length, 0)
  assert.equal(state.headings.length, 2)
  assert.equal(state.builds, 1)
})

test('只开编号（隐藏级别）：没有节点类（药丸不显示），只有带编号的 widget', () => {
  const doc = docOf(heading(1, '一'), heading(2, '二'))
  const state = buildHeadingMarks(doc, { showLevels: false, numbering: true, templates: DEFAULT_HEADING_TEMPLATES })
  assert.equal(state.active, true)
  assert.equal(nodeDecosOf(state).length, 0)
  const widgets = widgetSummary(state)
  assert.deepEqual(
    widgets.map((widget) => widget.levelText),
    ['', ''],
  )
  assert.deepEqual(
    widgets.map((widget) => widget.number),
    ['1', '1.1'],
  )
})

test('0.35.0 逐级模板：H1 第{1}章 / H2 第{1}.{2}节 / H3 第{1}.{2}.{3}节 的 widget.number 独立成形', () => {
  const doc = docOf(heading(1, '甲'), heading(2, '乙'), heading(2, '丙'), heading(3, '丁'), heading(1, '戊'), heading(2, '己'))
  const state = buildHeadingMarks(doc, { showLevels: true, numbering: true, templates: ZH_TEMPLATES })
  assert.deepEqual(
    widgetSummary(state).map((widget) => widget.number),
    ['第1章', '第1.1节', '第1.2节', '第1.2.1节', '第2章', '第2.1节'],
  )
  assert.deepEqual(
    widgetSummary(state).map((widget) => widget.levelText),
    ['H1', 'H2', 'H2', 'H3', 'H1', 'H2'],
  )
})

test('0.35.0 留空一级：H2 不显示编号（无编号的 widget 仍可带级别药丸）；H3 仍按计数器 1.1.1 显示、不跳号', () => {
  const templates: HeadingNumberTemplates = ['{1}', '', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}']
  const doc = docOf(heading(1, '甲'), heading(2, '乙'), heading(3, '丙'), heading(2, '丁'), heading(3, '戊'))
  const withLevels = buildHeadingMarks(doc, { showLevels: true, numbering: true, templates })
  assert.deepEqual(
    widgetSummary(withLevels).map((widget) => [widget.levelText, widget.number]),
    [
      ['H1', '1'],
      ['H2', ''],
      ['H3', '1.1.1'],
      ['H2', ''],
      ['H3', '1.2.1'],
    ],
  )
  // 只开编号（隐藏级别）时：H2 那一级算出空编号 → 不挂 widget（没有药丸也没有编号，不占任何空间）
  const numberingOnly = buildHeadingMarks(doc, { showLevels: false, numbering: true, templates })
  assert.deepEqual(
    widgetSummary(numberingOnly).map((widget) => [widget.level, widget.number]),
    [
      [1, '1'],
      [3, '1.1.1'],
      [3, '1.2.1'],
    ],
  )
})

test('非法单级模板回退该级默认；签名把非法 / 带首尾空白的同级值视为同一份设置', () => {
  const doc = docOf(heading(1, '一'), heading(2, '二'), heading(2, '三'), heading(3, '四'))
  const invalid = buildHeadingMarks(doc, { showLevels: true, numbering: true, templates: ['{7}', '{1}.{2}', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'] })
  assert.deepEqual(
    widgetSummary(invalid).map((widget) => widget.number),
    ['1', '1.1', '1.2', '1.2.1'],
  )
  const custom = buildHeadingMarks(doc, { showLevels: true, numbering: true, templates: six('{1}-{2}') })
  assert.deepEqual(
    widgetSummary(custom).map((widget) => widget.number),
    ['1', '1-1', '1-2', '1-2'],
  )
  assert.equal(
    headingOptionsSignature({ showLevels: true, numbering: true, templates: ['{9}', '{1}.{2}', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'] }),
    headingOptionsSignature(OPTIONS),
  )
  const spaced = six('  {1}.{2}  ')
  assert.equal(
    headingOptionsSignature({ showLevels: true, numbering: true, templates: spaced }),
    headingOptionsSignature({ showLevels: true, numbering: true, templates: six('{1}.{2}') }),
  )
  // 只改某一级（H1 换模板）签名就不同 → 设置刷新会重建
  assert.notEqual(
    headingOptionsSignature({ showLevels: true, numbering: true, templates: ['第{1}章', '{1}.{2}', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'] }),
    headingOptionsSignature(OPTIONS),
  )
  assert.notEqual(
    headingOptionsSignature({ showLevels: false, numbering: true, templates: DEFAULT_HEADING_TEMPLATES }),
    headingOptionsSignature(OPTIONS),
  )
  // 空串是「不显示」的合法值，不能和默认模板混为同一签名
  assert.notEqual(
    headingOptionsSignature({ showLevels: true, numbering: true, templates: ['', '{1}.{2}', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'] }),
    headingOptionsSignature(OPTIONS),
  )
})

test('跳过层级与重置：H1→H3→H3→H1→H2 的 widget 编号是 1、1.1、1.2、2、2.1', () => {
  const doc = docOf(heading(1, '一'), heading(3, '甲'), heading(3, '乙'), heading(1, '二'), heading(2, '丙'))
  const state = buildHeadingMarks(doc, OPTIONS)
  assert.deepEqual(
    widgetSummary(state).map((widget) => widget.number),
    ['1', '1.1', '1.2', '2', '2.1'],
  )
})

test('代码块 / 行内代码 / 普通段落里的 # 不生成级别标记或编号；嵌套标题按文档顺序编号', () => {
  const doc = docOf(
    heading(1, '一'),
    para('# 不是标题'),
    schema.node('codeBlock', null, [schema.text('# 代码块里不是标题')]),
    schema.node('blockquote', null, [heading(2, '引用里的标题')]),
    heading(2, '二'),
  )
  const state = buildHeadingMarks(doc, OPTIONS)
  const widgets = widgetSummary(state)
  assert.equal(widgets.length, 3)
  assert.deepEqual(
    widgets.map((widget) => [widget.level, widget.levelText, widget.number]),
    [
      [1, 'H1', '1'],
      [2, 'H2', '1.1'],
      [2, 'H2', '1.2'],
    ],
  )
})

/* ── 插件逐键快路径（只映射、不重建）与结构改动重建 ─────────────────── */

const makeState = (doc: ProseMirrorNode, getOptions: () => HeadingMarksOptions = () => OPTIONS) =>
  EditorState.create({ schema, doc, plugins: [createHeadingMarksPlugin(getOptions)] })
const marksOf = (state: EditorState) => {
  const value = headingMarksKey.getState(state)
  assert.ok(value)
  return value
}

test('选区变化（光标进标题 / 离开）返回同一个 state，不重建装饰', () => {
  const doc = docOf(heading(1, '一'), para('正文'), heading(2, '二'))
  let state = makeState(doc)
  const first = marksOf(state)
  assert.equal(first.builds, 1)
  // 光标进标题、进段落、选中标题文字
  for (const selection of [
    TextSelection.create(doc, 2),
    TextSelection.create(doc, 5),
    TextSelection.create(doc, 1, 2),
    TextSelection.create(doc, 0, doc.content.size),
  ]) {
    state = state.apply(state.tr.setSelection(selection))
    assert.equal(marksOf(state), first, '选区变化不得重建装饰（同一个 state 引用）')
  }
  assert.equal(marksOf(state).builds, 1)
})

test('正文打字（不在标题里）：只映射位置，不重扫；后面的标题 widget 位置跟着平移', () => {
  const doc = docOf(heading(1, '一'), para('正文'), heading(2, '二'), heading(2, '三'))
  let state = makeState(doc)
  const before = marksOf(state)
  assert.deepEqual(
    widgetSummary(before).map((widget) => widget.from),
    [1, 8, 11],
  )
  // 在段落（位置 3..7）中间插一个字：正文段多 1 个位置，后面两个标题整体后移 1
  state = state.apply(state.tr.insertText('字', 5))
  const after = marksOf(state)
  assert.equal(after.builds, 1, '正文打字不重扫文档')
  assert.notEqual(after.set, before.set, '装饰集要映射到新位置')
  assert.deepEqual(
    widgetSummary(after).map((widget) => widget.from),
    [1, 9, 12],
  )
  assert.deepEqual(
    widgetSummary(after).map((widget) => widget.number),
    ['1', '1.1', '1.2'],
  )
  assert.deepEqual(
    after.headings.map((entry) => [entry.from, entry.to]),
    [
      [0, 3],
      [8, 11],
      [11, 14],
    ],
  )
})

test('标题内改字（开头 / 中间 / 末尾）：不重建，编号不变；标题内容确实改了', () => {
  const doc = docOf(heading(1, '一二三'), heading(2, '二'))
  let state = makeState(doc)
  const first = marksOf(state)
  assert.equal(first.builds, 1)
  // 开头（正文内容位置 1）、中间（2）、末尾（4 = to - 1）
  for (const pos of [1, 2, 4]) {
    state = state.apply(state.tr.insertText('字', pos))
  }
  const after = marksOf(state)
  assert.equal(after.builds, 1, '标题内打字只映射，不重扫全篇')
  assert.equal(state.doc.child(0).textContent.length, 6)
  assert.deepEqual(
    widgetSummary(after).map((widget) => [widget.from, widget.levelText, widget.number]),
    [
      [1, 'H1', '1'],
      [9, 'H2', '1.1'],
    ],
  )
})

test('段落变标题（setNodeMarkup）：重建装饰并把新标题纳入编号', () => {
  const doc = docOf(heading(1, '甲'), para('正文'), heading(2, '乙'), heading(2, '丙'))
  let state = makeState(doc)
  assert.equal(marksOf(state).builds, 1)
  state = state.apply(state.tr.setNodeMarkup(3, schema.nodes.heading, { level: 2 }))
  const after = marksOf(state)
  assert.equal(after.builds, 2)
  assert.deepEqual(
    widgetSummary(after).map((widget) => [widget.levelText, widget.number]),
    [
      ['H1', '1'],
      ['H2', '1.1'],
      ['H2', '1.2'],
      ['H2', '1.3'],
    ],
  )
  assert.equal(after.headings.length, 4)
  assert.equal(nodeDecosOf(after).length, 4)
})

test('插入标题（开头 / 中间）：重建并重算后续编号；删除标题：重建并回收编号', () => {
  const doc = docOf(heading(1, '甲'), para('正文'), heading(2, '乙'), heading(2, '丙'))
  let state = makeState(doc)
  // 在文首插一枚 H1
  state = state.apply(state.tr.insert(0, heading(1, '序')))
  let after = marksOf(state)
  assert.equal(after.builds, 2)
  assert.deepEqual(
    widgetSummary(after).map((widget) => widget.number),
    ['1', '2', '2.1', '2.2'],
  )
  // 在第一个标题后插一枚 H2（位置 = 序 的节点末尾 3）：应得 1.1，原来的 H1 仍为 2
  state = state.apply(state.tr.insert(3, heading(2, '插')))
  after = marksOf(state)
  assert.equal(after.builds, 3)
  assert.deepEqual(
    widgetSummary(after).map((widget) => widget.number),
    ['1', '1.1', '2', '2.1', '2.2'],
  )
  // 删除最后一枚标题
  const last = after.headings[after.headings.length - 1]
  state = state.apply(state.tr.delete(last.from, last.to))
  after = marksOf(state)
  assert.equal(after.builds, 4)
  assert.deepEqual(
    widgetSummary(after).map((widget) => widget.number),
    ['1', '1.1', '2', '2.1'],
  )
  assert.equal(after.headings.length, 4)
})

test('改标题级别（H1→H2）：重建并重算编号（逐级模板下改用 H2 的格式）', () => {
  const doc = docOf(heading(1, '甲'), heading(2, '乙'), heading(2, '丙'))
  let state = makeState(doc, () => ({ showLevels: true, numbering: true, templates: ZH_TEMPLATES }))
  state = state.apply(state.tr.setNodeMarkup(0, schema.nodes.heading, { level: 2 }))
  const after = marksOf(state)
  assert.equal(after.builds, 2)
  // 全是 H2 之后 H1 计数器为 0：H2 模板「第{1}.{2}节」里的 {1} 被省略（值为 0 的占位符不输出），得 第1节 / 第2节 / 第3节
  assert.deepEqual(
    widgetSummary(after).map((widget) => [widget.levelText, widget.number]),
    [
      ['H2', '第1节'],
      ['H2', '第2节'],
      ['H2', '第3节'],
    ],
  )
})

test('跨标题边界的删除（Backspace 合并等）重建；整篇替换（载入文档）重建', () => {
  const doc = docOf(heading(1, '甲'), para('正文'), heading(2, '乙'))
  let state = makeState(doc)
  state = state.apply(state.tr.delete(6, 9))
  let after = marksOf(state)
  assert.ok(after.builds >= 2, '跨标题边界的删除必须重建')
  const replacement = docOf(heading(1, '新一'), heading(3, '新二'))
  state = state.apply(state.tr.replaceWith(0, state.doc.content.size, replacement.content))
  after = marksOf(state)
  assert.equal(after.builds, 3)
  assert.deepEqual(
    widgetSummary(after).map((widget) => [widget.levelText, widget.number]),
    [
      ['H1', '1'],
      ['H3', '1.1'],
    ],
  )
})

test('headingStructureTouched 判据：纯行内改动 false，块级片段 / 碰标题边界 true', () => {
  const doc = docOf(heading(1, '甲'), para('正文'), heading(2, '乙'))
  // 区域：H1 0..3，段落 3..7，H2 7..10
  assert.equal(headingStructureTouchedEditor(doc, (tr) => tr.insertText('x', 5)), false)
  assert.equal(headingStructureTouchedEditor(doc, (tr) => tr.insertText('x', 1)), false)
  assert.equal(headingStructureTouchedEditor(doc, (tr) => tr.insertText('x', 7)), true, '在标题开头插入算碰边界')
  assert.equal(headingStructureTouchedEditor(doc, (tr) => tr.delete(2, 5)), true, '跨出标题边界')
  assert.equal(headingStructureTouchedEditor(doc, (tr) => tr.delete(1, 2)), false, '只删标题里的字')
  assert.equal(
    headingStructureTouchedEditor(doc, (tr) => tr.insert(0, heading(2, '新'))),
    true,
    '插入片段里有块级节点',
  )
})

/** 辅助：在一个带插件的 state 上跑 modify，读 headingStructureTouched 的判定（不改真实 state） */
function headingStructureTouchedEditor(doc: ProseMirrorNode, modify: (tr: EditorState['tr']) => unknown): boolean {
  const base = EditorState.create({ schema, doc })
  const tr = base.tr
  modify(tr)
  const newDoc = tr.doc
  return headingStructureTouched(tr, newDoc, collectHeadingEntries(doc))
}

test('设置刷新：refresh meta 在签名变化时重建；签名没变时返回同一个 state；逐级模板改动触发重建', () => {
  const doc = docOf(heading(1, '一'), heading(2, '二'), heading(2, '三'))
  let options: HeadingMarksOptions = { showLevels: true, numbering: false, templates: DEFAULT_HEADING_TEMPLATES }
  let state = makeState(doc, () => options)
  const first = marksOf(state)
  assert.equal(first.builds, 1)
  assert.deepEqual(
    widgetSummary(first).map((widget) => widget.number),
    ['', '', ''],
  )

  options = { showLevels: true, numbering: true, templates: DEFAULT_HEADING_TEMPLATES }
  state = state.apply(state.tr.setMeta(headingMarksKey, { refresh: true }).setMeta('addToHistory', false))
  const second = marksOf(state)
  assert.equal(second.builds, 2)
  assert.deepEqual(
    widgetSummary(second).map((widget) => widget.number),
    ['1', '1.1', '1.2'],
  )

  // 同一份设置再刷新一次：不重建（初始挂载 / StrictMode 多发一次不白扫）
  state = state.apply(state.tr.setMeta(headingMarksKey, { refresh: true }))
  assert.equal(marksOf(state), second)
  assert.equal(marksOf(state).builds, 2)

  // 只改 H2 的模板（签名变化）→ 重建，H1 格式不动
  options = { showLevels: true, numbering: true, templates: ['{1}', '第{1}.{2}节', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'] }
  state = state.apply(state.tr.setMeta(headingMarksKey, { refresh: true }))
  const custom = marksOf(state)
  assert.equal(custom.builds, 3)
  assert.deepEqual(
    widgetSummary(custom).map((widget) => widget.number),
    ['1', '第1.1节', '第1.2节'],
  )

  // 关掉编号（签名变化）→ 下一次事务重建，编号消失、级别仍在
  options = { showLevels: true, numbering: false, templates: DEFAULT_HEADING_TEMPLATES }
  state = state.apply(state.tr.setMeta(headingMarksKey, { refresh: true }))
  const third = marksOf(state)
  assert.equal(third.builds, 4)
  assert.deepEqual(
    widgetSummary(third).map((widget) => widget.number),
    ['', '', ''],
  )
  assert.equal(nodeDecosOf(third).length, 3)
})

test('设置 ref 先变、refresh 还没派：下一次正文改动按新签名重建（不丢新设置）', () => {
  const doc = docOf(heading(1, '一'), heading(2, '二'))
  let options: HeadingMarksOptions = { showLevels: true, numbering: false, templates: DEFAULT_HEADING_TEMPLATES }
  let state = makeState(doc, () => options)
  options = { showLevels: false, numbering: true, templates: six('{1}-{2}') }
  state = state.apply(state.tr.insertText('x', 2))
  const after = marksOf(state)
  assert.equal(after.builds, 2)
  assert.equal(nodeDecosOf(after).length, 0)
  assert.deepEqual(
    widgetSummary(after).map((widget) => [widget.levelText, widget.number]),
    [
      ['', '1'],
      ['', '1-1'],
    ],
  )
})

/* ── 不改 Markdown（Tiptap / ProseMirror 序列化往返） ─────────────────── */

test('往返证明：带装饰的文档与原始 Markdown 逐字节一致；标题内打字后只多那个字，没有标记 / 编号', () => {
  const manager = new MarkdownManager({ extensions: [StarterKit] })
  const starterSchema = getSchema([StarterKit])
  const markdown =
    '# 一级\n\n正文里的 `# 不是标题`。\n\n```\n# 代码块里不是标题\n```\n\n## 二级\n\n### 三级\n\n## 第二个二级\n\n# 第二个一级\n\n## 2.1 已编号二级'
  const doc = starterSchema.nodeFromJSON(manager.parse(markdown))
  // 先确认夹具本身能往返（无装饰时）
  assert.equal(manager.serialize(doc.toJSON()), markdown)
  // 文档里只有 6 个真标题：代码块、行内代码、段落里的 # 都不是
  assert.equal(collectHeadingEntries(doc).length, 6)
  assert.deepEqual(
    numberHeadingsInDoc(doc).map((entry) => entry.number),
    ['1', '1.1', '1.1.1', '1.2', '2', '2.1'],
  )

  // 在编辑器 state 上挂插件并重建装饰（级别 + 编号全开、逐级模板）
  let state = EditorState.create({
    schema: starterSchema,
    doc,
    plugins: [createHeadingMarksPlugin(() => ({ showLevels: true, numbering: true, templates: ZH_TEMPLATES }))],
  })
  const marked = marksOf(state)
  assert.equal(widgetsOf(marked).length, 6)
  assert.deepEqual(
    widgetSummary(marked).map((widget) => widget.number),
    ['第1章', '第1.1节', '第1.1.1节', '第1.2节', '第2章', '第2.1节'],
  )
  // 挂上装饰后序列化仍是原 Markdown（装饰不进 doc，标题文字没有编号）
  assert.equal(manager.serialize(state.doc.toJSON()), markdown)

  // 在第一个标题末尾打字（位置 3 = 一级 之后）：只映射，不重建
  state = state.apply(state.tr.insertText('新', 3))
  assert.equal(marksOf(state).builds, 1)
  assert.equal(manager.serialize(state.doc.toJSON()), markdown.replace('# 一级', '# 一级新'))
  assert.equal(state.doc.textContent.includes('H1'), false)
  assert.equal(state.doc.textContent.includes('第1章'), false, '编号只存在于装饰里，不能进入文档文字')
})

test('往返证明：带级别 / 编号装饰时，标题节点 JSON 与 getMarkdown 的输入完全一致', () => {
  const manager = new MarkdownManager({ extensions: [StarterKit] })
  const starterSchema = getSchema([StarterKit])
  const markdown = '# 甲\n\n## 乙\n\n正文\n\n### 丙'
  const doc = starterSchema.nodeFromJSON(manager.parse(markdown))
  const plain = JSON.stringify(doc.toJSON())
  buildHeadingMarks(doc, OPTIONS)
  buildHeadingMarks(doc, LEVELS_ONLY)
  buildHeadingMarks(doc, { showLevels: true, numbering: true, templates: ZH_TEMPLATES })
  assert.equal(JSON.stringify(doc.toJSON()), plain, 'buildHeadingMarks 不改文档节点 / 属性 / 文字')
  assert.equal(manager.serialize(doc.toJSON()), markdown)
  // 节点 attrs 里只有 level，没有编号 / class 之类被写进去
  const attrs: unknown[] = []
  doc.descendants((node) => {
    if (node.type.name === 'heading') attrs.push({ level: node.attrs.level })
    return true
  })
  assert.deepEqual(attrs, [{ level: 1 }, { level: 2 }, { level: 3 }])
})

/* ── 显式写入命令的纯计划函数 ─────────────────────────────────────── */

const applyPlan = (doc: ProseMirrorNode, plan: ReturnType<typeof planHeadingNumberWrites>) => {
  let state = EditorState.create({ schema, doc })
  const tr = state.tr
  for (let index = plan.writes.length - 1; index >= 0; index -= 1) {
    const write = plan.writes[index]
    tr.insert(write.pos, schema.text(write.prefix))
  }
  state = state.apply(tr)
  return state.doc
}

test('planHeadingNumberWrites：按当前六级编号在标题文字开头加「编号 + 空格」，位置是标题内容开头', () => {
  const doc = docOf(heading(1, '甲'), para('正文'), heading(2, '乙'), heading(2, '丙'))
  const entries = collectHeadingEntries(doc)
  const plan = planHeadingNumberWrites(doc)
  assert.equal(plan.total, 3)
  assert.equal(plan.skipped, 0)
  assert.equal(plan.noNumber, 0)
  assert.deepEqual(
    plan.writes.map((write) => ({ pos: write.pos, prefix: write.prefix, level: write.level })),
    [
      { pos: entries[0].from + 1, prefix: '1 ', level: 1 },
      { pos: entries[1].from + 1, prefix: '1.1 ', level: 2 },
      { pos: entries[2].from + 1, prefix: '1.2 ', level: 2 },
    ],
  )
  // 计划本身不改文档
  assert.deepEqual(
    collectHeadingEntries(doc).map((entry) => doc.nodeAt(entry.from)?.textContent),
    ['甲', '乙', '丙'],
  )
  const next = applyPlan(doc, plan)
  assert.deepEqual(
    collectHeadingEntries(next).map((entry) => next.nodeAt(entry.from)?.textContent),
    ['1 甲', '1.1 乙', '1.2 丙'],
  )
  // 再跑一次：全部跳过，不能重复叠加
  const again = planHeadingNumberWrites(next)
  assert.equal(again.total, 3)
  assert.equal(again.writes.length, 0)
  assert.equal(again.skipped, 3)
  assert.equal(again.noNumber, 0)
  const afterAgain = applyPlan(next, again)
  assert.deepEqual(
    collectHeadingEntries(afterAgain).map((entry) => afterAgain.nodeAt(entry.from)?.textContent),
    ['1 甲', '1.1 乙', '1.2 丙'],
  )
})

test('planHeadingNumberWrites：已有前缀的标题跳过，其余照写（部分已编号）', () => {
  const doc = docOf(heading(1, '1 甲'), heading(2, '乙'), heading(2, '1.2 丙'))
  const plan = planHeadingNumberWrites(doc)
  assert.equal(plan.total, 3)
  assert.equal(plan.skipped, 2)
  assert.equal(plan.noNumber, 0)
  assert.deepEqual(
    plan.writes.map((write) => write.prefix),
    ['1.1 '],
  )
  const next = applyPlan(doc, plan)
  assert.deepEqual(
    collectHeadingEntries(next).map((entry) => next.nodeAt(entry.from)?.textContent),
    ['1 甲', '1.1 乙', '1.2 丙'],
  )
  assert.equal(planHeadingNumberWrites(next).writes.length, 0)
  assert.equal(planHeadingNumberWrites(next).skipped, 3)
  // 标题文字正好等于编号（没有空格）也算已写
  assert.equal(planHeadingNumberWrites(docOf(heading(1, '1'))).writes.length, 0)
})

test('planHeadingNumberWrites：逐级模板写进正文（第1章 / 第1.1节）；留空命中的级不写、其余级照写', () => {
  const doc = docOf(heading(1, '甲'), heading(2, '乙'), heading(3, '丙'))
  const zh = planHeadingNumberWrites(doc, ZH_TEMPLATES)
  assert.deepEqual(
    zh.writes.map((write) => write.prefix),
    ['第1章 ', '第1.1节 ', '第1.1.1节 '],
  )
  const next = applyPlan(doc, zh)
  assert.deepEqual(
    collectHeadingEntries(next).map((entry) => next.nodeAt(entry.from)?.textContent),
    ['第1章 甲', '第1.1节 乙', '第1.1.1节 丙'],
  )
  assert.equal(planHeadingNumberWrites(next, ZH_TEMPLATES).writes.length, 0, '写完再算：全部跳过，不重复叠加')

  // H2 留空：H1 与 H3 照写（H3 用 1.1.1），H2 不写（noNumber 计 1）
  const h2Empty: HeadingNumberTemplates = ['{1}', '', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}']
  const partial = planHeadingNumberWrites(doc, h2Empty)
  assert.equal(partial.total, 3)
  assert.equal(partial.skipped, 1)
  assert.equal(partial.noNumber, 1)
  assert.deepEqual(
    partial.writes.map((write) => [write.level, write.prefix]),
    [
      [1, '1 '],
      [3, '1.1.1 '],
    ],
  )
  const partialNext = applyPlan(doc, partial)
  assert.deepEqual(
    collectHeadingEntries(partialNext).map((entry) => partialNext.nodeAt(entry.from)?.textContent),
    ['1 甲', '乙', '1.1.1 丙'],
  )
  // 再跑：都跳过；乙因为算不出编号继续计 noNumber
  const again = planHeadingNumberWrites(partialNext, h2Empty)
  assert.equal(again.writes.length, 0)
  assert.equal(again.noNumber, 1)
})

test('planHeadingNumberWrites：没有标题、自定义旧式六级、算不出编号的标题、非法模板回退', () => {
  const plain = docOf(para('没有标题'))
  const none = planHeadingNumberWrites(plain)
  assert.deepEqual(none, { writes: [], skipped: 0, noNumber: 0, total: 0 })

  const doc = docOf(heading(1, '甲'), heading(2, '乙'))
  const custom = planHeadingNumberWrites(doc, six('第{1}章'))
  assert.deepEqual(
    custom.writes.map((write) => write.prefix),
    ['第1章 ', '第1章 '],
  )
  // 六级都只有 {2}：H1 算不出编号（noNumber），H2 写 "1 "
  const partial = planHeadingNumberWrites(doc, six('{2}'))
  assert.equal(partial.total, 2)
  assert.equal(partial.skipped, 1)
  assert.equal(partial.noNumber, 1)
  assert.deepEqual(
    partial.writes.map((write) => [write.pos, write.prefix]),
    [[collectHeadingEntries(doc)[1].from + 1, '1 ']],
  )
  // 全留空：都不写，且都计入 noNumber（App 据此提示「模板都没有算出编号」）
  const empty = planHeadingNumberWrites(doc, ['', '', '', '', '', ''])
  assert.equal(empty.writes.length, 0)
  assert.equal(empty.noNumber, 2)
  assert.equal(empty.skipped, 2)
  // 非法模板逐级回退默认（与编号显示一致）
  const invalid = planHeadingNumberWrites(doc, ['{7}', '{1}.{2}', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'])
  assert.deepEqual(
    invalid.writes.map((write) => write.prefix),
    ['1 ', '1.1 '],
  )
})

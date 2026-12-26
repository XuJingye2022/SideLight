import assert from 'node:assert/strict'
import test from 'node:test'

import { Schema } from '@tiptap/pm/model'

import {
  DEFAULT_HEADING_TEMPLATE,
  HEADING_LEVEL_COUNT,
  MAX_HEADING_TEMPLATE_LENGTH,
  applyHeadingNumberHtml,
  clampHeadingLevel,
  collectHeadingEntries,
  formatHeadingNumber,
  isValidHeadingTemplate,
  normalizeHeadingTemplate,
  numberHeadings,
  numberHeadingsInDoc,
  parseHeadingTemplate,
} from './headingNumbers.ts'

/* ── issue #4：模板校验与归一 ─────────────────────────────────────── */

test('默认模板是 {1}.{2}.{3}.{4}.{5}.{6}，上限 40，级别 6 档', () => {
  assert.equal(DEFAULT_HEADING_TEMPLATE, '{1}.{2}.{3}.{4}.{5}.{6}')
  assert.equal(MAX_HEADING_TEMPLATE_LENGTH, 40)
  assert.equal(HEADING_LEVEL_COUNT, 6)
})

test('模板合法性：只允许 {1}–{6} 占位符与普通文字，至少一个占位符，1–40 字符', () => {
  // 合法
  for (const value of [
    DEFAULT_HEADING_TEMPLATE,
    '{1}',
    '{6}',
    '第{1}章',
    '第{1}章 第{2}节',
    '{1} - {2}',
    '{1}、{2}',
    '（{1}）',
    '{1}.{1}',
    '{1}.{2}.{3}.{4}.{5}.{6}',
    '{1}' + 'a'.repeat(37), // 恰好 40 字符
    '  {1}.{2}  ', // 首尾空白去掉后合法
  ]) {
    assert.equal(isValidHeadingTemplate(value), true, `应合法：${JSON.stringify(value)}`)
  }
  // 非法：空串、非字符串、未知占位符、花括号、没有占位符、超长
  for (const value of [
    '',
    '   ',
    '{0}',
    '{7}',
    '{a}',
    '{}',
    '{{1}}',
    '{1',
    '1}',
    '{1}{7}',
    '{1}{8}',
    '{1}}}',
    '第章',
    '普通文字',
    'a'.repeat(40), // 40 字但没有占位符
    'a'.repeat(41) + '{1}',
    '{1}' + 'a'.repeat(38), // 41 字符
    '{1}\n{2}', // 控制字符 / 换行
    '{1}\t{2}', // 中间夹制表符
    null,
    undefined,
    42,
    {},
    ['{1}'],
  ]) {
    assert.equal(isValidHeadingTemplate(value), false, `应非法：${JSON.stringify(value)}`)
  }
})

test('normalizeHeadingTemplate：非法值回退默认，合法值去首尾空白', () => {
  assert.equal(normalizeHeadingTemplate('  {1}-{2}  '), '{1}-{2}')
  assert.equal(normalizeHeadingTemplate('第{1}章'), '第{1}章')
  for (const bad of ['', '   ', '{9}', '{1', '{1}' + 'x'.repeat(38), null, 3, undefined]) {
    assert.equal(normalizeHeadingTemplate(bad), DEFAULT_HEADING_TEMPLATE, `应回退默认：${JSON.stringify(bad)}`)
  }
})

test('parseHeadingTemplate 把模板切成文字与占位符 token', () => {
  assert.deepEqual(parseHeadingTemplate('第{1}章·{2}节'), [
    { kind: 'text', text: '第' },
    { kind: 'slot', level: 1 },
    { kind: 'text', text: '章·' },
    { kind: 'slot', level: 2 },
    { kind: 'text', text: '节' },
  ])
  assert.deepEqual(parseHeadingTemplate('{1}.{2}'), [
    { kind: 'slot', level: 1 },
    { kind: 'text', text: '.' },
    { kind: 'slot', level: 2 },
  ])
})

test('clampHeadingLevel 把级别夹到 1–6', () => {
  assert.equal(clampHeadingLevel(1), 1)
  assert.equal(clampHeadingLevel(6), 6)
  assert.equal(clampHeadingLevel(0), 1)
  assert.equal(clampHeadingLevel(99), 6)
  assert.equal(clampHeadingLevel(Number.NaN), 1)
  assert.equal(clampHeadingLevel(2.6), 3)
})

/* ── issue #4：编号规则（默认模板下 H1 → 1、H2 → 1.1，固定口径） ───── */

test('默认模板固定口径：H1 输出 1（无尾随点），H2 输出 1.1，H3 输出 1.1.1', () => {
  assert.deepEqual(numberHeadings([1, 2, 2, 1, 2]), ['1', '1.1', '1.2', '2', '2.1'])
  assert.deepEqual(numberHeadings([1, 2, 3]), ['1', '1.1', '1.1.1'])
  // 尾随分隔符被清理：H1 是 `1` 而不是 `1.`；H2 是 `1.1` 而不是 `1.1.`
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1), '1')
  assert.equal(formatHeadingNumber([1, 1, 0, 0, 0, 0], 2), '1.1')
  assert.equal(formatHeadingNumber([1, 1, 1, 0, 0, 0], 3), '1.1.1')
})

test('遇到更深层标题时，更深的计数器归零（同级继续累加）', () => {
  // H1 H2 H3 H2 H3 H1 H2 H3
  assert.deepEqual(numberHeadings([1, 2, 3, 2, 3, 1, 2, 3]), [
    '1',
    '1.1',
    '1.1.1',
    '1.2',
    '1.2.1',
    '2',
    '2.1',
    '2.1.1',
  ])
  // 更深层回到 H1 后，旧的 H2 计数不能残留
  assert.deepEqual(numberHeadings([1, 2, 3, 1, 2]), ['1', '1.1', '1.1.1', '2', '2.1'])
})

test('H1–H6 六档都有编号：走满 6 级再同级 +1', () => {
  assert.deepEqual(numberHeadings([1, 2, 3, 4, 5, 6]), ['1', '1.1', '1.1.1', '1.1.1.1', '1.1.1.1.1', '1.1.1.1.1.1'])
  assert.deepEqual(numberHeadings([1, 2, 3, 4, 5, 6, 6]), [
    '1',
    '1.1',
    '1.1.1',
    '1.1.1.1',
    '1.1.1.1.1',
    '1.1.1.1.1.1',
    '1.1.1.1.1.2',
  ])
  // 从 H4 开始：缺的上级计数器是 0，不输出 0
  assert.deepEqual(numberHeadings([4, 4, 5]), ['1', '2', '2.1'])
})

test('跳过层级：缺的计数器不输出 0，编号按已出现的级数压缩（H1→H3 得 1、1.1）', () => {
  assert.deepEqual(numberHeadings([1, 3, 3]), ['1', '1.1', '1.2'])
  assert.deepEqual(numberHeadings([1, 3, 3, 2, 3]), ['1', '1.1', '1.2', '1.1', '1.1.1'])
  assert.deepEqual(numberHeadings([3]), ['1'])
  assert.deepEqual(numberHeadings([3, 3]), ['1', '2'])
  assert.deepEqual(numberHeadings([2, 2, 3]), ['1', '2', '2.1'])
  // 直接看计数器快照：H1 → H3 时 [1,0,1] 在第三级渲染为 1.1（中间的空级被省略）
  assert.equal(formatHeadingNumber([1, 0, 1, 0, 0, 0], 3), '1.1')
  // 与完整层级对照：H1 → H2 → H3 是 1.1.1
  assert.equal(formatHeadingNumber([1, 1, 1, 0, 0, 0], 3), '1.1.1')
})

test('numberHeadings 遇到非法模板回退默认模板', () => {
  assert.deepEqual(numberHeadings([1, 2, 2], '{9}'), ['1', '1.1', '1.2'])
  assert.deepEqual(numberHeadings([1, 2], ''), ['1', '1.1'])
  assert.deepEqual(numberHeadings([1, 2], '第{1}章'), ['第1章', '第1章'])
  // 合法但只含更深层占位符：浅层算不出编号 → 空串，不显示编号
  assert.deepEqual(numberHeadings([1, 2], '{2}'), ['', '1'])
})

/* ── issue #4：模板控制编号文字，高于当前级别的占位符与尾随分隔符清理 ── */

test('模板只保留不高于当前级别的占位符：{1}.{2}.{3} 在 H1/H2/H3 分别输出 1 / 1.1 / 1.1.1', () => {
  assert.deepEqual(numberHeadings([1, 2, 3, 2], '{1}.{2}.{3}'), ['1', '1.1', '1.1.1', '1.2'])
  // 显式三段模板在 H2 也把 {3} 丢掉，尾随点清理
  assert.equal(formatHeadingNumber([1, 1, 0, 0, 0, 0], 2, '{1}.{2}.{3}'), '1.1')
})

test('自定义模板：普通文字、不同分隔符、只有部分占位符', () => {
  assert.deepEqual(numberHeadings([1, 2, 2], '第{1}章'), ['第1章', '第1章', '第1章'])
  assert.deepEqual(numberHeadings([1, 2, 2], '{1}-{2}'), ['1', '1-1', '1-2'])
  assert.deepEqual(numberHeadings([1, 2, 2], '{1}、{2}'), ['1', '1、1', '1、2'])
  assert.deepEqual(numberHeadings([1, 2, 2], '{1} - {2}'), ['1', '1 - 1', '1 - 2'])
  assert.deepEqual(numberHeadings([1, 2], '{1}.{2}.'), ['1', '1.1'], '用户写在末尾的分隔符也收掉')
  assert.deepEqual(numberHeadings([1, 2], '{2}.{1}'), ['1', '1.1'])
  assert.deepEqual(numberHeadings([1, 2], '{1}.{1}'), ['1.1', '1.1'], '同一占位符可重复使用：两处都取 {1} 的计数器')
  assert.deepEqual(numberHeadings([1], '.{1}'), ['.1'], '模板开头的普通标点是用户写的，保留')
})

test('模板中高于当前级别的占位符被丢掉时，相邻的悬空分隔符一起清理', () => {
  // {2}.{1} 在 H1：{2} 丢掉后留下前导点，不能输出 `.1`
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1, '{2}.{1}'), '1')
  assert.equal(formatHeadingNumber([1, 1, 0, 0, 0, 0], 2, '{2}.{1}'), '1.1')
  // 占位符后面直接跟分隔符：H1 的 `{1} - {2}` 不能输出 `1 - `
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1, '{1} - {2}'), '1')
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1, '{1} - {2} - {3}'), '1')
  assert.equal(formatHeadingNumber([1, 1, 0, 0, 0, 0], 2, '{1} - {2} - {3}'), '1 - 1')
  // 模板里根本没有这一级：结果为空串（不显示编号，而不是显示一个孤零零的分隔符）
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1, '{2}.{3}'), '')
  assert.deepEqual(numberHeadings([1, 2], '{2}.{3}'), ['', '1'])
})

test('模板普通文字里的 HTML 特殊字符在 HTML 注入时被转义', () => {
  const out = applyHeadingNumberHtml('<h1>甲</h1><h2>标题</h2>', '{1}<b>{2}')
  assert.ok(out.includes('<span class="sl-hnumber">1&lt;b&gt;1</span>'), out)
  assert.ok(!out.includes('<b>1'))
})

/* ── issue #4：文档里取标题与 HTML 注入（预览 / 导出用） ─────────────── */

const testSchema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { content: 'inline*', group: 'block' },
    heading: { attrs: { level: { default: 1 } }, content: 'inline*', group: 'block' },
    blockquote: { content: 'block+', group: 'block' },
    codeBlock: { content: 'text*', group: 'block', code: true, marks: '' },
    text: { group: 'inline' },
  },
})

const para = (text: string) => testSchema.node('paragraph', null, text ? [testSchema.text(text)] : [])
const heading = (level: number, text: string) =>
  testSchema.node('heading', { level }, text ? [testSchema.text(text)] : [])

test('collectHeadingEntries 只认 heading 节点：代码块 / 普通段落里的 # 不算标题，嵌套标题按文档顺序算', () => {
  const doc = testSchema.node('doc', null, [
    heading(1, '一'),
    para('# 不是标题'),
    testSchema.node('codeBlock', null, [testSchema.text('# 代码块里不是标题')]),
    testSchema.node('blockquote', null, [heading(2, '引用里的标题')]),
    heading(2, '二'),
  ])
  const entries = collectHeadingEntries(doc)
  assert.deepEqual(
    entries.map((entry) => entry.level),
    [1, 2, 2],
  )
  // 每个区间的 from/to 包住对应节点：第一枚标题在位置 0；引用块占 1 个边界 + 引号节点
  assert.equal(entries[0].from, 0)
  assert.equal(entries[0].to, doc.child(0).nodeSize)
  // 文本内容里没有编号（编号只是装饰）
  assert.equal(doc.textContent.includes('1.1'), false)
})

test('numberHeadingsInDoc 与 numberHeadings(级别序列) 给出同一套编号，嵌套标题占一级', () => {
  const doc = testSchema.node('doc', null, [
    heading(1, '甲'),
    testSchema.node('blockquote', null, [heading(2, '引')]),
    heading(2, '乙'),
  ])
  const numbered = numberHeadingsInDoc(doc)
  assert.deepEqual(
    numbered.map((entry) => entry.number),
    ['1', '1.1', '1.2'],
  )
  // 顶层标题「乙」的编号是 1.2：引用里的 H2 先占了 1.1（与预览 / 导出的 DOM 顺序一致）
  assert.equal(numbered[2].number, '1.2')
})

test('applyHeadingNumberHtml：每个标题开标签后插入 sl-hnumber span + 空格，保留属性，不碰非标题', () => {
  const input =
    '<h1>一</h1><p>正文 <code># 不是标题</code></p><blockquote><h2>引</h2></blockquote><h2 id="sl-toc-0">二</h2><h2>三</h2><h1>四</h1>'
  const out = applyHeadingNumberHtml(input)
  assert.equal(
    out,
    '<h1><span class="sl-hnumber">1</span> 一</h1><p>正文 <code># 不是标题</code></p><blockquote><h2><span class="sl-hnumber">1.1</span> 引</h2></blockquote><h2 id="sl-toc-0"><span class="sl-hnumber">1.2</span> 二</h2><h2><span class="sl-hnumber">1.3</span> 三</h2><h1><span class="sl-hnumber">2</span> 四</h1>',
  )
})

test('applyHeadingNumberHtml：没有标题、hr/header 不误标，字符串原样返回', () => {
  const plain = '<p>无标题</p><hr><header>不是标题</header>'
  assert.equal(applyHeadingNumberHtml(plain), plain)
  assert.equal(applyHeadingNumberHtml('<p>纯文字</p>', '{bad'), '<p>纯文字</p>')
})

test('applyHeadingNumberHtml：H1–H6 全覆盖，自定义模板与非法模板回退', () => {
  const html = '<h1>a</h1><h2>b</h2><h3>c</h3><h4>d</h4><h5>e</h5><h6>f</h6><h6>g</h6>'
  const out = applyHeadingNumberHtml(html)
  for (const [tag, number] of [
    ['h1', '1'],
    ['h2', '1.1'],
    ['h3', '1.1.1'],
    ['h4', '1.1.1.1'],
    ['h5', '1.1.1.1.1'],
    ['h6', '1.1.1.1.1.1'],
  ]) {
    assert.ok(out.includes(`<${tag}><span class="sl-hnumber">${number}</span>`), `${tag} 应有 ${number}`)
  }
  assert.ok(out.includes('<span class="sl-hnumber">1.1.1.1.1.2</span> g'))

  const custom = applyHeadingNumberHtml('<h1>a</h1><h2>b</h2><h2>c</h2>', '第{1}章')
  assert.ok(custom.includes('<h1><span class="sl-hnumber">第1章</span> a</h1>'))
  assert.ok(custom.includes('<h2><span class="sl-hnumber">第1章</span> b</h2>'))

  const fallback = applyHeadingNumberHtml('<h1>a</h1><h2>b</h2>', '{7}')
  assert.ok(fallback.includes('<h1><span class="sl-hnumber">1</span> a</h1>'))
  assert.ok(fallback.includes('<h2><span class="sl-hnumber">1.1</span> b</h2>'))
})

test('applyHeadingNumberHtml 不修改输入串，连续调用结果稳定（纯函数）', () => {
  const input = '<h1>一</h1><h2>二</h2>'
  const first = applyHeadingNumberHtml(input)
  const second = applyHeadingNumberHtml(input)
  assert.equal(first, second)
  assert.equal(input, '<h1>一</h1><h2>二</h2>')
  assert.equal((first.match(/sl-hnumber/g) ?? []).length, 2)
})

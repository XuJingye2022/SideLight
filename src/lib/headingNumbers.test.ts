import assert from 'node:assert/strict'
import test from 'node:test'

import { Schema } from '@tiptap/pm/model'

import {
  DEFAULT_HEADING_TEMPLATES,
  HEADING_LEVEL_COUNT,
  LEGACY_DEFAULT_HEADING_TEMPLATE,
  MAX_HEADING_TEMPLATE_LENGTH,
  applyHeadingNumberHtml,
  clampHeadingLevel,
  collectHeadingEntries,
  defaultHeadingTemplate,
  formatHeadingNumber,
  isValidHeadingTemplate,
  normalizeHeadingNumberTemplates,
  normalizeHeadingTemplate,
  numberHeadings,
  numberHeadingsInDoc,
  parseHeadingTemplate,
  type HeadingNumberTemplates,
} from './headingNumbers.ts'

/** 把一条模板复制到六级（旧版「一条模板管所有级别」的行为；旧存档迁移的等价写法） */
const six = (template: string): HeadingNumberTemplates => [template, template, template, template, template, template]

/** 常用测试模板：H1 第{1}章、H2 第{1}.{2}节、H3 第{1}.{2}.{3}节，H4–H6 默认 */
const ZH_TEMPLATES: HeadingNumberTemplates = [
  '第{1}章',
  '第{1}.{2}节',
  '第{1}.{2}.{3}节',
  DEFAULT_HEADING_TEMPLATES[3],
  DEFAULT_HEADING_TEMPLATES[4],
  DEFAULT_HEADING_TEMPLATES[5],
]

/* ── 0.35.0 反馈②：六级模板默认值、单级校验与归一 ─────────────────── */

test('默认六级模板：H1 {1}、H2 {1}.{2}、…、H6 {1}.{2}.{3}.{4}.{5}.{6}；旧默认常量只用于迁移', () => {
  assert.deepEqual(DEFAULT_HEADING_TEMPLATES, ['{1}', '{1}.{2}', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'])
  assert.equal(DEFAULT_HEADING_TEMPLATES.length, 6)
  assert.equal(LEGACY_DEFAULT_HEADING_TEMPLATE, '{1}.{2}.{3}.{4}.{5}.{6}')
  assert.equal(MAX_HEADING_TEMPLATE_LENGTH, 40)
  assert.equal(HEADING_LEVEL_COUNT, 6)
  assert.equal(defaultHeadingTemplate(1), '{1}')
  assert.equal(defaultHeadingTemplate(6), '{1}.{2}.{3}.{4}.{5}.{6}')
  assert.equal(defaultHeadingTemplate(0), '{1}')
  assert.equal(defaultHeadingTemplate(99), '{1}.{2}.{3}.{4}.{5}.{6}')
})

test('单级模板合法性：非空时至少一个 {1}–{6} 占位符、无其它花括号、≤40 字符；allowEmpty 时空白也合法', () => {
  // 合法（默认不允许空）
  for (const value of [
    '{1}',
    '{1}.{2}',
    LEGACY_DEFAULT_HEADING_TEMPLATE,
    '第{1}章',
    '第{1}.{2}节',
    '第{1}.{2}.{3}节',
    '{1} - {2}',
    '{1}、{2}',
    '（{1}）',
    '{1}.{1}',
    '{1}' + 'a'.repeat(37), // 恰好 40 字符
    '  {1}.{2}  ', // 首尾空白去掉后合法
  ]) {
    assert.equal(isValidHeadingTemplate(value), true, `应合法：${JSON.stringify(value)}`)
  }
  // 非法：空串（allowEmpty 未开）、非字符串、未知占位符、花括号、没有占位符、超长、控制字符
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
    'a'.repeat(40),
    'a'.repeat(41) + '{1}',
    '{1}' + 'a'.repeat(38),
    '{1}\n{2}',
    '{1}\t{2}',
    null,
    undefined,
    42,
    {},
    ['{1}'],
  ]) {
    assert.equal(isValidHeadingTemplate(value), false, `应非法：${JSON.stringify(value)}`)
  }
  // 设置界面按级校验：空串 / 全空白是「这一级不显示编号」的合法输入
  for (const empty of ['', '   ', '\t']) {
    assert.equal(isValidHeadingTemplate(empty, { allowEmpty: true }), true)
  }
  assert.equal(isValidHeadingTemplate('{7}', { allowEmpty: true }), false)
  assert.equal(isValidHeadingTemplate(42, { allowEmpty: true }), false)
})

test('单级归一 normalizeHeadingTemplate(value, level)：空串保留为不显示，非法回退该级默认，合法去首尾空白', () => {
  assert.equal(normalizeHeadingTemplate('  {1}-{2}  ', 2), '{1}-{2}')
  assert.equal(normalizeHeadingTemplate('第{1}章', 1), '第{1}章')
  assert.equal(normalizeHeadingTemplate('', 1), '', '空串 = 该级不显示编号')
  assert.equal(normalizeHeadingTemplate('   ', 3), '', '全空白同样')
  for (const bad of ['{9}', '{1', '{1}' + 'x'.repeat(38), null, 3, undefined, '普通文字']) {
    assert.equal(normalizeHeadingTemplate(bad, 1), '{1}', `H1 回退：${JSON.stringify(bad)}`)
    assert.equal(normalizeHeadingTemplate(bad, 2), '{1}.{2}', `H2 回退：${JSON.stringify(bad)}`)
    assert.equal(normalizeHeadingTemplate(bad, 6), '{1}.{2}.{3}.{4}.{5}.{6}', `H6 回退：${JSON.stringify(bad)}`)
  }
})

test('normalizeHeadingNumberTemplates：数组逐级归一（空串保留、非法回退该级默认、缺项默认），不修改输入', () => {
  const input = ['第{1}章', '', '{7}', '  第{1}、{2}  ', undefined, '第{1}章 第{2}节']
  const normalized = normalizeHeadingNumberTemplates(input)
  assert.deepEqual(normalized, ['第{1}章', '', '{1}.{2}.{3}', '第{1}、{2}', '{1}.{2}.{3}.{4}.{5}', '第{1}章 第{2}节'])
  // 输入不变，返回新数组
  assert.deepEqual(input, ['第{1}章', '', '{7}', '  第{1}、{2}  ', undefined, '第{1}章 第{2}节'])
  assert.notEqual(normalized, input)

  // 缺键 / 非数组 / null / undefined → 六级默认；短数组后面补默认
  assert.deepEqual(normalizeHeadingNumberTemplates(undefined), [...DEFAULT_HEADING_TEMPLATES])
  assert.deepEqual(normalizeHeadingNumberTemplates(null), [...DEFAULT_HEADING_TEMPLATES])
  assert.deepEqual(normalizeHeadingNumberTemplates('{1}'), [...DEFAULT_HEADING_TEMPLATES])
  assert.deepEqual(normalizeHeadingNumberTemplates([10, 20]), [...DEFAULT_HEADING_TEMPLATES])
  assert.deepEqual(normalizeHeadingNumberTemplates(['第{1}章']), ['第{1}章', '{1}.{2}', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'])

  // 也接受键为 1–6 的对象（缺项默认）
  assert.deepEqual(normalizeHeadingNumberTemplates({ 1: '第{1}章', 2: '第{1}.{2}节', 3: '', 4: '{bad' }), [
    '第{1}章',
    '第{1}.{2}节',
    '',
    '{1}.{2}.{3}.{4}',
    '{1}.{2}.{3}.{4}.{5}',
    '{1}.{2}.{3}.{4}.{5}.{6}',
  ])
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

/* ── 编号规则（六级默认模板下 H1 → 1、H2 → 1.1，固定口径） ───────────── */

test('默认六级模板固定口径：H1 输出 1，H2 输出 1.1，H3 输出 1.1.1（无尾随点）', () => {
  assert.deepEqual(numberHeadings([1, 2, 2, 1, 2]), ['1', '1.1', '1.2', '2', '2.1'])
  assert.deepEqual(numberHeadings([1, 2, 3]), ['1', '1.1', '1.1.1'])
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1), '1')
  assert.equal(formatHeadingNumber([1, 1, 0, 0, 0, 0], 2), '1.1')
  assert.equal(formatHeadingNumber([1, 1, 1, 0, 0, 0], 3), '1.1.1')
})

test('遇到更深层标题时，更深的计数器归零（同级继续累加）', () => {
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
  // 计数器快照：H1 → H3 时 [1,0,1] 在第三级（默认模板 {1}.{2}.{3}）渲染为 1.1
  assert.equal(formatHeadingNumber([1, 0, 1, 0, 0, 0], 3), '1.1')
  assert.equal(formatHeadingNumber([1, 1, 1, 0, 0, 0], 3), '1.1.1')
})

/* ── 0.35.0 反馈②：每级独立格式 ───────────────────────────────────── */

test('每级独立模板：H1 第{1}章、H2 第{1}.{2}节、H3 第{1}.{2}.{3}节 → 第1章 / 第1.1节 / 第1.1.1节', () => {
  assert.deepEqual(numberHeadings([1, 2, 2, 3, 3, 1, 2], ZH_TEMPLATES), [
    '第1章',
    '第1.1节',
    '第1.2节',
    '第1.2.1节',
    '第1.2.2节',
    '第2章',
    '第2.1节',
  ])
  // 直接按级渲染：H1 只用模板 1，H2 只用模板 2，H3 只用模板 3
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1, ZH_TEMPLATES), '第1章')
  assert.equal(formatHeadingNumber([1, 1, 0, 0, 0, 0], 2, ZH_TEMPLATES), '第1.1节')
  assert.equal(formatHeadingNumber([1, 1, 1, 0, 0, 0], 3, ZH_TEMPLATES), '第1.1.1节')
  // 旧版单模板的坏例子（第{1}章.第{2}节用在 H1 会剩「第1章.第节」）不再存在：H1 只读 H1 的模板
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1, ['第{1}章', '第{1}.{2}节', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}']), '第1章')
  // 也接受键为 1–6 的对象
  assert.deepEqual(numberHeadings([1, 2, 2, 3], { 1: '第{1}章', 2: '第{1}.{2}节', 3: '第{1}.{2}.{3}节' }), [
    '第1章',
    '第1.1节',
    '第1.2节',
    '第1.2.1节',
  ])
})

test('某级模板留空：该级不显示编号，但计数器仍递增（下级不跳号）', () => {
  // H1 留空、其余默认：第一个 H2 仍是 1.1（H1 计数器已 +1），H1 本身不显示编号
  const h1Empty: HeadingNumberTemplates = ['', '{1}.{2}', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}']
  assert.deepEqual(numberHeadings([1, 2, 2, 3], h1Empty), ['', '1.1', '1.2', '1.2.1'])
  assert.deepEqual(numberHeadings([1, 1, 2], h1Empty), ['', '', '2.1'], '两个 H1 都空，H2 用第 2 章计数')
  // H2 留空：H3 仍是 1.1.1（第 2 级计数照常 +1，下级不跳号）
  const h2Empty: HeadingNumberTemplates = ['{1}', '', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}']
  assert.deepEqual(numberHeadings([1, 2, 3, 2, 3], h2Empty), ['1', '', '1.1.1', '', '1.2.1'])
  // 留空的一级在 formatHeadingNumber 里就是空串（调用方不输出编号 / 不插 span）
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1, h1Empty), '')
  assert.equal(formatHeadingNumber([1, 1, 0, 0, 0, 0], 2, h2Empty), '')
  // 全部留空：所有标题都不显示编号
  assert.deepEqual(numberHeadings([1, 2, 3], ['', '', '', '', '', '']), ['', '', ''])
})

test('非法单级模板回退该级默认，不影响其它级；空串合法不受回退影响', () => {
  const mixed = ['{7}', '{1}.{2}', '', '普通文字', '第{5}节', '{1}' + 'a'.repeat(40)]
  // H1 回退默认 {1}；H2 合法；H3 空串保留（不显示）；H4 回退默认 {1}.{2}.{3}.{4}；H5 合法（只含更高占位符，结果看计数器）；H6 超长回退默认
  assert.deepEqual(numberHeadings([1, 2, 3, 4, 5, 6], mixed), [
    '1',
    '1.1',
    '',
    '1.1.1.1',
    '第1节',
    '1.1.1.1.1.1',
  ])
})

test('一条模板复制到六级（旧版行为）：旧测试口径在六级数组下保持不变', () => {
  assert.deepEqual(numberHeadings([1, 2, 2], '{9}' as unknown as string[]), ['1', '1.1', '1.2'], '非数组按默认处理（运行时防御）')
  assert.deepEqual(numberHeadings([1, 2], six('')), ['', ''], '六级全空 → 全不显示（不是回退默认）')
  assert.deepEqual(numberHeadings([1, 2, 2], six('第{1}章')), ['第1章', '第1章', '第1章'])
  assert.deepEqual(numberHeadings([1, 2, 2], six('{1}-{2}')), ['1', '1-1', '1-2'])
  assert.deepEqual(numberHeadings([1, 2, 2], six('{1}、{2}')), ['1', '1、1', '1、2'])
  assert.deepEqual(numberHeadings([1, 2, 2], six('{1} - {2}')), ['1', '1 - 1', '1 - 2'])
  assert.deepEqual(numberHeadings([1, 2], six('{1}.{2}.')), ['1', '1.1'], '用户写在末尾的分隔符也收掉')
  assert.deepEqual(numberHeadings([1, 2], six('{2}.{1}')), ['1', '1.1'])
  assert.deepEqual(numberHeadings([1, 2], six('{1}.{1}')), ['1.1', '1.1'], '同一占位符可重复使用')
  assert.deepEqual(numberHeadings([1], six('.{1}')), ['.1'], '模板开头的普通标点是用户写的，保留')
  assert.deepEqual(numberHeadings([1, 2], six('{2}.{3}')), ['', '1'])
})

test('模板只保留不高于当前级别的占位符：{1}.{2}.{3} 在 H1/H2/H3 分别输出 1 / 1.1 / 1.1.1', () => {
  assert.deepEqual(numberHeadings([1, 2, 3, 2], six('{1}.{2}.{3}')), ['1', '1.1', '1.1.1', '1.2'])
  assert.equal(formatHeadingNumber([1, 1, 0, 0, 0, 0], 2, six('{1}.{2}.{3}')), '1.1')
})

test('模板中高于当前级别的占位符被丢掉时，相邻的悬空分隔符一起清理', () => {
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1, six('{2}.{1}')), '1')
  assert.equal(formatHeadingNumber([1, 1, 0, 0, 0, 0], 2, six('{2}.{1}')), '1.1')
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1, six('{1} - {2}')), '1')
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1, six('{1} - {2} - {3}')), '1')
  assert.equal(formatHeadingNumber([1, 1, 0, 0, 0, 0], 2, six('{1} - {2} - {3}')), '1 - 1')
  assert.equal(formatHeadingNumber([1, 0, 0, 0, 0, 0], 1, six('{2}.{3}')), '')
  assert.deepEqual(numberHeadings([1, 2], six('{2}.{3}')), ['', '1'])
})

test('模板普通文字里的 HTML 特殊字符在 HTML 注入时被转义', () => {
  const out = applyHeadingNumberHtml('<h1>甲</h1><h2>标题</h2>', six('{1}<b>{2}'))
  assert.ok(out.includes('<span class="sl-hnumber">1&lt;b&gt;1</span>'), out)
  assert.ok(!out.includes('<b>1'))
})

/* ── 文档里取标题与 HTML 注入（预览 / 导出用） ─────────────────────── */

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
  assert.equal(entries[0].from, 0)
  assert.equal(entries[0].to, doc.child(0).nodeSize)
  assert.equal(doc.textContent.includes('1.1'), false)
})

test('numberHeadingsInDoc 与 numberHeadings(级别序列) 给出同一套逐级编号，嵌套标题占一级', () => {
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
  assert.equal(numbered[2].number, '1.2')
  assert.deepEqual(
    numberHeadingsInDoc(doc, ZH_TEMPLATES).map((entry) => entry.number),
    ['第1章', '第1.1节', '第1.2节'],
  )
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
  assert.equal(applyHeadingNumberHtml('<p>纯文字</p>', six('{bad')), '<p>纯文字</p>')
})

test('applyHeadingNumberHtml：H1–H6 全覆盖，逐级模板与单级留空', () => {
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

  // 逐级模板：第1章 / 第1.1节 / 第1.1.1节
  const zh = applyHeadingNumberHtml('<h1>a</h1><h2>b</h2><h3>c</h3><h2>d</h2>', ZH_TEMPLATES)
  assert.ok(zh.includes('<h1><span class="sl-hnumber">第1章</span> a</h1>'), zh)
  assert.ok(zh.includes('<h2><span class="sl-hnumber">第1.1节</span> b</h2>'), zh)
  assert.ok(zh.includes('<h3><span class="sl-hnumber">第1.1.1节</span> c</h3>'), zh)
  assert.ok(zh.includes('<h2><span class="sl-hnumber">第1.2节</span> d</h2>'), zh)

  // H2 留空：H2 原样不插 span；H1 与 H3 仍编号，H3 的计数器含被隐藏的 H2（不跳号：1.1.1）
  const h2Empty: HeadingNumberTemplates = ['{1}', '', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}']
  const gap = applyHeadingNumberHtml('<h1>a</h1><h2>b</h2><h3>c</h3>', h2Empty)
  assert.ok(gap.includes('<h1><span class="sl-hnumber">1</span> a</h1>'), gap)
  assert.ok(gap.includes('<h2>b</h2>'), `H2 留空不应插 span：${gap}`)
  assert.ok(gap.includes('<h3><span class="sl-hnumber">1.1.1</span> c</h3>'), gap)

  // 非法项回退该级默认
  const fallback = applyHeadingNumberHtml('<h1>a</h1><h2>b</h2>', ['{7}', '{1}.{2}', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'])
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

import assert from 'node:assert/strict'
import test from 'node:test'

import { Lexer, marked } from 'marked'

import {
  contentOffsetForSourceOffset,
  inlineSourceLayout,
  sourceOffsetForContentOffset,
  type InlineSourceLayout,
  type InlineSourceToken,
} from './inlineSourceLayout.ts'

function lex(source: string): InlineSourceToken[] {
  return new Lexer(marked.defaults).inlineTokens(source) as InlineSourceToken[]
}

function layoutFromMarked(source: string): InlineSourceLayout {
  return inlineSourceLayout(source, lex(source))
}

function classesAt(layout: InlineSourceLayout, offset: number): string[] {
  const segment = layout.segments.find((item) => item.from <= offset && offset < item.to)
  assert.ok(segment, `源码下标 ${offset} 应落在某个 segment 内`)
  return segment.classes
}

function sourceForPositions(source: string, layout: InlineSourceLayout): string {
  return layout.positions.map((index) => source[index]).join('')
}

function assertWellFormed(source: string, layout: InlineSourceLayout): void {
  let cursor = 0
  for (const segment of layout.segments) {
    assert.equal(segment.from, cursor, 'segments 必须从 0 开始连续衔接')
    assert.ok(segment.to > segment.from, 'segments 不能有零长度或倒序区间')
    assert.ok(segment.to <= source.length, 'segments 不能越出源码')
    if (segment.marker) {
      assert.deepEqual(segment.classes, ['sl-source-marker'], 'marker 只能带 marker 类')
    } else {
      assert.ok(!segment.classes.includes('sl-source-marker'), '内容段不能混入 marker 类')
    }
    cursor = segment.to
  }
  assert.equal(cursor, source.length, 'segments 必须覆盖 [0, source.length]')
  assert.equal(layout.segments.length === 0, source.length === 0)

  let previous = -1
  for (const position of layout.positions) {
    assert.ok(Number.isInteger(position), 'positions 必须是整数源下标')
    assert.ok(position > previous, 'positions 必须严格升序且无重复')
    assert.ok(position >= 0 && position < source.length, 'positions 不能越出源码')
    previous = position
  }
}

test('空源码返回全空布局', () => {
  assert.deepEqual(inlineSourceLayout('', []), { positions: [], segments: [] })
  assertWellFormed('', { positions: [], segments: [] })
})

test('strong：** 定界符为 marker，positions 与 segments 精确覆盖', () => {
  const source = '**专家社区**'
  const layout = layoutFromMarked(source)
  assert.deepEqual(layout, {
    positions: [2, 3, 4, 5],
    segments: [
      { from: 0, to: 2, classes: ['sl-source-marker'], marker: true },
      { from: 2, to: 6, classes: ['sl-source-bold'], marker: false },
      { from: 6, to: 8, classes: ['sl-source-marker'], marker: true },
    ],
  })
  assertWellFormed(source, layout)
})

test('strong 的 __、em 的星号/下划线、del 的 ~~ 各用对应 class', () => {
  const source = '__粗__ *斜* _斜二_ ~~删~~'
  const layout = layoutFromMarked(source)
  assertWellFormed(source, layout)
  assert.equal(sourceForPositions(source, layout), '粗 斜 斜二 删')
  assert.deepEqual(classesAt(layout, source.indexOf('粗')), ['sl-source-bold'])
  assert.deepEqual(classesAt(layout, source.indexOf('*斜*') + 1), ['sl-source-italic'])
  assert.deepEqual(classesAt(layout, source.indexOf('_斜二_') + 1), ['sl-source-italic'])
  assert.deepEqual(classesAt(layout, source.indexOf('删')), ['sl-source-strike'])
  for (const marker of [
    source.indexOf('__粗__'),
    source.indexOf('_斜二_'),
    source.indexOf('~~删~~'),
  ]) {
    assert.deepEqual(classesAt(layout, marker), ['sl-source-marker'])
  }
  const starMarker = source.indexOf('*斜*')
  assert.deepEqual(classesAt(layout, starMarker), ['sl-source-marker'])
  assert.deepEqual(classesAt(layout, starMarker + 2), ['sl-source-marker'])
})

test('codespan：多反引号、内部反引号及 CommonMark 单空格 padding', () => {
  const cases = [
    { source: '`code`', content: 'code' },
    { source: '`` `x` ``', content: '`x`' },
    { source: '`` spaced ``', content: 'spaced' },
    { source: '``  spaced  ``', content: ' spaced ' },
    { source: '`   `', content: '   ' },
    { source: '`\nx\n`', content: 'x' },
  ]
  for (const { source, content } of cases) {
    const tokens = lex(source)
    assert.equal(tokens.length, 1, `${source} 应只切出一个 token`)
    assert.equal(tokens[0].type, 'codespan')
    assert.equal(tokens[0].text, content)
    const layout = inlineSourceLayout(source, tokens)
    assertWellFormed(source, layout)

    assert.equal(sourceForPositions(source, layout), content)
    assert.deepEqual(
      layout.positions,
      Array.from({ length: content.length }, (_, index) => layout.positions[0] + index),
      'codespan 的内容字符在源码中连续',
    )
    const contentFrom = layout.positions[0]
    const contentTo = layout.positions[layout.positions.length - 1] + 1
    assert.deepEqual(
      layout.segments.map((segment) => [segment.from, segment.to, segment.marker]),
      [
        [0, contentFrom, true],
        [contentFrom, contentTo, false],
        [contentTo, source.length, true],
      ],
      '反引号与 padding 都在 marker 段，内容段覆盖同一个 class',
    )
    assert.ok(layout.segments[1].classes.every((className) => className === 'sl-source-code'))
  }
})

test('codespan：多反引号的 padding 归 marker，内容 class 为 sl-source-code', () => {
  const source = '`` `x` ``'
  const layout = layoutFromMarked(source)
  assert.deepEqual(layout, {
    positions: [3, 4, 5],
    segments: [
      { from: 0, to: 3, classes: ['sl-source-marker'], marker: true },
      { from: 3, to: 6, classes: ['sl-source-code'], marker: false },
      { from: 6, to: 9, classes: ['sl-source-marker'], marker: true },
    ],
  })
})

test('link：只隐藏 [ 与 ](…)，链接文字带 sl-source-link 并可递归 strong', () => {
  const source = '看 [文档 **粗**](https://example.com/a "标题") 完'
  const tokens = lex(source)
  const link = tokens.find((token) => token.type === 'link')
  assert.ok(link, 'marked 应切出 link token')
  const layout = inlineSourceLayout(source, tokens)
  assertWellFormed(source, layout)

  const start = source.indexOf('[')
  const end = start + link.raw.length
  assert.deepEqual(classesAt(layout, start), ['sl-source-marker'])
  assert.deepEqual(classesAt(layout, start + 1), ['sl-source-link'])
  assert.deepEqual(classesAt(layout, source.indexOf('粗')), ['sl-source-link', 'sl-source-bold'])
  assert.deepEqual(classesAt(layout, source.indexOf('**', start)), ['sl-source-marker'])
  const closing = source.indexOf('](', start)
  for (let index = closing; index < end; index += 1) {
    assert.deepEqual(classesAt(layout, index), ['sl-source-marker'], `闭标记的 ${index} 处`)
  }
  assert.equal(sourceForPositions(source, layout), '看 文档 粗 完')
})

test('link：文字里的行内代码含 ]( 时不会提前截断括号', () => {
  const source = '[`a](b)`](u)'
  const layout = layoutFromMarked(source)
  assertWellFormed(source, layout)
  assert.deepEqual(layout.positions, [2, 3, 4, 5, 6])
  assert.equal(sourceForPositions(source, layout), 'a](b)')
  assert.deepEqual(classesAt(layout, 2), ['sl-source-link', 'sl-source-code'])
  assert.deepEqual(classesAt(layout, 3), ['sl-source-link', 'sl-source-code'])
  for (const marker of [0, 1, 7, 8, 9, 10, 11]) {
    assert.deepEqual(classesAt(layout, marker), ['sl-source-marker'], `marker 位置 ${marker}`)
  }
})

test('link：尖括号自动链接的 <> 是 marker，不占正文内容位', () => {
  const source = '看 <https://example.com> 与 <a@b.test> 完'
  const layout = layoutFromMarked(source)
  assertWellFormed(source, layout)
  assert.equal(sourceForPositions(source, layout), '看 https://example.com 与 a@b.test 完')
  assert.deepEqual(classesAt(layout, 2), ['sl-source-marker'])
  assert.deepEqual(classesAt(layout, 3), ['sl-source-link'])
  assert.deepEqual(classesAt(layout, source.indexOf('>', 2)), ['sl-source-marker'])
  assert.deepEqual(classesAt(layout, source.indexOf('<a@') + 1), ['sl-source-link'])
})

test('三种快捷语法：eqHighlight/caretSup/tildeSub 的定界符长度和 class', () => {
  const source = '==高亮== ^上^ ~下~'
  const tokens: InlineSourceToken[] = [
    {
      type: 'eqHighlight',
      raw: '==高亮==',
      tokens: [{ type: 'text', raw: '高亮', text: '高亮' }],
    },
    { type: 'text', raw: ' ' },
    { type: 'caretSup', raw: '^上^', tokens: [{ type: 'text', raw: '上', text: '上' }] },
    { type: 'text', raw: ' ' },
    { type: 'tildeSub', raw: '~下~', tokens: [{ type: 'text', raw: '下', text: '下' }] },
  ]
  const layout = inlineSourceLayout(source, tokens)
  assertWellFormed(source, layout)
  assert.equal(sourceForPositions(source, layout), '高亮 上 下')
  assert.deepEqual(classesAt(layout, 0), ['sl-source-marker'])
  assert.deepEqual(classesAt(layout, 1), ['sl-source-marker'])
  assert.deepEqual(classesAt(layout, source.indexOf('高')), ['sl-eq'])
  assert.deepEqual(classesAt(layout, source.indexOf('上')), ['sl-sup'])
  assert.deepEqual(classesAt(layout, source.indexOf('下')), ['sl-sub'])
  assert.deepEqual(classesAt(layout, source.indexOf('^')), ['sl-source-marker'])
  assert.deepEqual(classesAt(layout, source.indexOf('~')), ['sl-source-marker'])
})

test('快捷语法递归子 token：==高**亮**== 的 亮 同时带 sl-eq 与粗体', () => {
  const source = '==高**亮**=='
  const layout = inlineSourceLayout(source, [
    {
      type: 'eqHighlight',
      raw: source,
      tokens: [
        { type: 'text', raw: '高' },
        {
          type: 'strong',
          raw: '**亮**',
          tokens: [{ type: 'text', raw: '亮', text: '亮' }],
        },
      ],
    },
  ])
  assertWellFormed(source, layout)
  assert.equal(sourceForPositions(source, layout), '高亮')
  assert.deepEqual(classesAt(layout, source.indexOf('高')), ['sl-eq'])
  assert.deepEqual(classesAt(layout, source.indexOf('亮')), ['sl-eq', 'sl-source-bold'])
  assert.deepEqual(classesAt(layout, source.indexOf('**')), ['sl-source-marker'])
})

test('escape 与 eqEscaped：反斜杠是 marker，后一字符是内容', () => {
  const source = '\\* \\= \\\\'
  const tokens: InlineSourceToken[] = [
    { type: 'escape', raw: '\\*', text: '*' },
    { type: 'text', raw: ' ' },
    {
      type: 'eqEscaped',
      raw: '\\=',
      tokens: [{ type: 'text', raw: '=', text: '=' }],
    },
    { type: 'text', raw: ' ' },
    { type: 'escape', raw: '\\\\', text: '\\' },
  ]
  const layout = inlineSourceLayout(source, tokens)
  assertWellFormed(source, layout)
  assert.equal(sourceForPositions(source, layout), '* = \\')
  assert.deepEqual(classesAt(layout, 0), ['sl-source-marker'])
  assert.deepEqual(classesAt(layout, 1), [])
  assert.deepEqual(classesAt(layout, source.indexOf('\\=')), ['sl-source-marker'])
  assert.deepEqual(classesAt(layout, source.indexOf('\\=') + 1), [])
  assert.deepEqual(classesAt(layout, source.length - 2), ['sl-source-marker'])
  assert.deepEqual(classesAt(layout, source.length - 1), [])
})

test('HTML 实体：只折叠 Tiptap 会解码的 amp/lt/gt/quot 与数字实体', () => {
  const source = '&amp; &lt; &gt; &quot; &nbsp; &copy; &hellip; &AMP; &TRADE; &unknown; &#65;'
  const layout = layoutFromMarked(source)
  assertWellFormed(source, layout)
  const names = ['amp', 'lt', 'gt', 'quot']
  const excluded = new Set<number>()
  for (const name of names) {
    const start = source.indexOf(`&${name};`)
    const length = name.length + 2
    assert.equal(layout.positions.includes(start), true, `&${name}; 的 & 仍是内容字符`)
    for (let offset = 1; offset < length; offset += 1) excluded.add(start + offset)
  }
  const numericStart = source.indexOf('&#65;')
  for (let offset = 1; offset < '&#65;'.length; offset += 1) excluded.add(numericStart + offset)
  const expected = Array.from({ length: source.length }, (_, index) => index).filter(
    (index) => !excluded.has(index),
  )
  assert.deepEqual(layout.positions, expected)
  assert.deepEqual(layout.segments, [
    { from: 0, to: source.length, classes: [], marker: false },
  ])
})

test('实体只在 text 中折叠；strong 内的实体续位仍带父级 class，codespan 内不折叠', () => {
  const source = '**A &amp; B**'
  const layout = layoutFromMarked(source)
  assertWellFormed(source, layout)
  assert.equal(sourceForPositions(source, layout), 'A & B')
  const ampersand = source.indexOf('&')
  assert.deepEqual(classesAt(layout, ampersand), ['sl-source-bold'])
  assert.deepEqual(classesAt(layout, ampersand + 1), ['sl-source-bold'])
  assert.equal(
    layout.segments.find((segment) => segment.from <= ampersand && ampersand < segment.to)?.marker,
    false,
  )

  const codeSource = '`&amp;`'
  const codeLayout = layoutFromMarked(codeSource)
  assert.deepEqual(codeLayout.positions, [1, 2, 3, 4, 5])
  assert.equal(sourceForPositions(codeSource, codeLayout), '&amp;')
})

test('嵌套 strong 里 em：合并的内容段同时有两类，marker 只带 marker 类', () => {
  const source = '**甲 *乙* 丙**'
  const layout = layoutFromMarked(source)
  assertWellFormed(source, layout)
  assert.equal(sourceForPositions(source, layout), '甲 乙 丙')
  assert.deepEqual(classesAt(layout, source.indexOf('甲')), ['sl-source-bold'])
  assert.deepEqual(classesAt(layout, source.indexOf('乙')), ['sl-source-bold', 'sl-source-italic'])
  assert.deepEqual(classesAt(layout, source.indexOf('丙')), ['sl-source-bold'])
  assert.deepEqual(classesAt(layout, source.indexOf('*乙*')), ['sl-source-marker'])
  assert.deepEqual(classesAt(layout, source.indexOf('*乙*') + 2), ['sl-source-marker'])
})

test('marked 的 ***both***：外层 em + 内层 strong 的 raw 偏移错位仍能递归对齐', () => {
  const source = '***both***'
  const tokens = lex(source)
  assert.equal(tokens[0].type, 'em')
  assert.equal(tokens[0].tokens?.[0].type, 'strong')
  const layout = inlineSourceLayout(source, tokens)
  assertWellFormed(source, layout)
  assert.deepEqual(layout.positions, [3, 4, 5, 6])
  assert.deepEqual(classesAt(layout, 3), ['sl-source-italic', 'sl-source-bold'])
  assert.deepEqual(classesAt(layout, 2), ['sl-source-marker'])
})

test('未知 token 整段当内容且不递归子 token，不产生 marker 或样式', () => {
  const source = '![替代 *字*](img.png) <mark>重点</mark>'
  const tokens = lex(source)
  assert.ok(tokens.some((token) => token.type === 'image'))
  assert.ok(tokens.some((token) => token.type === 'html'))
  const layout = inlineSourceLayout(source, tokens)
  assertWellFormed(source, layout)
  assert.deepEqual(layout.positions, Array.from({ length: source.length }, (_, index) => index))
  assert.deepEqual(layout.segments, [
    { from: 0, to: source.length, classes: [], marker: false },
  ])

  const manual = inlineSourceLayout('**x**', [
    {
      type: 'mystery',
      raw: '**x**',
      tokens: [
        { type: 'strong', raw: '**x**', tokens: [{ type: 'text', raw: 'x', text: 'x' }] },
      ],
    },
  ])
  assert.deepEqual(manual, {
    positions: [0, 1, 2, 3, 4],
    segments: [{ from: 0, to: 5, classes: [], marker: false }],
  })
})

test('raw 不足/超出、空 raw 与越界子 token：不抛错、不越界、仍全覆盖', () => {
  const short = '**x**tail'
  const shortLayout = inlineSourceLayout(short, [
    { type: 'strong', raw: '**x**', tokens: [{ type: 'text', raw: 'x', text: 'x' }] },
  ])
  assertWellFormed(short, shortLayout)
  assert.deepEqual(shortLayout, {
    positions: [2, 5, 6, 7, 8],
    segments: [
      { from: 0, to: 2, classes: ['sl-source-marker'], marker: true },
      { from: 2, to: 3, classes: ['sl-source-bold'], marker: false },
      { from: 3, to: 5, classes: ['sl-source-marker'], marker: true },
      { from: 5, to: 9, classes: [], marker: false },
    ],
  })

  const cases: Array<{ source: string; tokens: InlineSourceToken[] }> = [
    { source: 'abc', tokens: [] },
    { source: 'abc', tokens: [{ type: 'unknown', raw: 'abcdef' }] },
    {
      source: '|',
      tokens: [
        { type: 'text', raw: '' },
        { type: 'unknown', raw: '' },
        { type: 'text', raw: '|' },
      ],
    },
    {
      source: '**x**',
      tokens: [
        {
          type: 'strong',
          raw: '**x**',
          tokens: [
            { type: 'em', raw: '*x***', tokens: [{ type: 'text', raw: 'x', text: 'x' }] },
          ],
        },
      ],
    },
  ]
  for (const { source, tokens } of cases) {
    assertWellFormed(source, inlineSourceLayout(source, tokens))
  }
  assert.deepEqual(inlineSourceLayout('abc', []), {
    positions: [0, 1, 2],
    segments: [{ from: 0, to: 3, classes: [], marker: false }],
  })
})

test('内容/源码偏移 helper：边界、实体续位、往返与越界夹取', () => {
  const source = '**专家社区**'
  const layout = layoutFromMarked(source)
  assert.deepEqual(
    [-9, 0, 1, 2, 3, 4, 5, 99].map((offset) =>
      sourceOffsetForContentOffset(layout, offset),
    ),
    [0, 0, 3, 4, 5, 8, 8, 8],
  )
  assert.deepEqual(
    [-9, 0, 1, 2, 3, 4, 5, 6, 8, 99].map((offset) =>
      contentOffsetForSourceOffset(layout, offset),
    ),
    [0, 0, 0, 0, 1, 2, 3, 4, 4, 4],
  )
  for (let contentOffset = 0; contentOffset <= layout.positions.length; contentOffset += 1) {
    const sourceOffset = sourceOffsetForContentOffset(layout, contentOffset)
    assert.equal(contentOffsetForSourceOffset(layout, sourceOffset), contentOffset)
  }

  const entitySource = 'x&amp;y'
  const entityLayout = layoutFromMarked(entitySource)
  assert.deepEqual(entityLayout.positions, [0, 1, 6])
  assert.deepEqual(
    [0, 1, 2, 3].map((offset) => sourceOffsetForContentOffset(entityLayout, offset)),
    [0, 1, 6, 7],
  )
  assert.equal(contentOffsetForSourceOffset(entityLayout, 2), 2, '实体续位中落到实体之后')
  assert.equal(contentOffsetForSourceOffset(entityLayout, 5), 2)
  for (let contentOffset = 0; contentOffset <= entityLayout.positions.length; contentOffset += 1) {
    const sourceOffset = sourceOffsetForContentOffset(entityLayout, contentOffset)
    assert.equal(contentOffsetForSourceOffset(entityLayout, sourceOffset), contentOffset)
  }

  const empty = inlineSourceLayout('', [])
  assert.equal(sourceOffsetForContentOffset(empty, 10), 0)
  assert.equal(contentOffsetForSourceOffset(empty, 10), 0)
  const markersOnly = inlineSourceLayout('****', [{ type: 'strong', raw: '****' }])
  assert.deepEqual(markersOnly.positions, [])
  assert.equal(sourceOffsetForContentOffset(markersOnly, 0), 0)
  assert.equal(sourceOffsetForContentOffset(markersOnly, 3), 4)
  assert.equal(contentOffsetForSourceOffset(markersOnly, 4), 0)
})

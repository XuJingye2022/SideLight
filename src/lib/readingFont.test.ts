import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  DEFAULT_CHINESE_FONT_STACK,
  DEFAULT_CODE_FONT_STACK,
  DEFAULT_LATIN_FONT_STACK,
  DEFAULT_READING_FONT_STACK,
  MAX_FONT_FAMILY_LENGTH,
  codeFontStack,
  normalizeFontFamily,
  readingFontStack,
} from './readingFont.ts'
import {
  listLocalFontFamilies,
  localFontsErrorMessage,
  localFontsSupported,
  uniqueFontFamilies,
} from './localFonts.ts'
import { buildHtmlDocument } from './export.ts'

const css = readFileSync('src/styles.css', 'utf8')
const cssFontRead = /--font-read\s*:\s*([^;]+);/.exec(css)?.[1]?.trim()
const cssFontMono = /--font-mono\s*:\s*([^;]+);/.exec(css)?.[1]?.trim()
const PERMISSION_MESSAGE = '没有获得读取本机字体的许可。请重试并允许，或直接输入字体族名。'
const cssRules = [...css.replace(/\/\*[\s\S]*?\*\//g, ' ').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(
  (match) => ({ selector: match[1].replace(/\s+/g, ' ').trim(), body: match[2] }),
)
const ruleBody = (selector: string): string =>
  cssRules.find((rule) => rule.selector.split(',').map((part) => part.trim()).includes(selector))?.body ?? ''

/* ── 默认字体栈与 styles.css ─────────────────────────────────────────── */

test('默认中英文字体栈与 --font-read 一致，默认代码栈与 --font-mono 一致', () => {
  assert.equal(DEFAULT_LATIN_FONT_STACK, 'Georgia, "Times New Roman"')
  assert.equal(
    DEFAULT_CHINESE_FONT_STACK,
    '"Noto Serif SC", "思源宋体 CN", "Songti SC", "SimSun", "Source Han Serif SC"',
  )
  assert.equal(
    DEFAULT_READING_FONT_STACK,
    `${DEFAULT_LATIN_FONT_STACK}, ${DEFAULT_CHINESE_FONT_STACK}, serif`,
  )
  assert.equal(DEFAULT_CODE_FONT_STACK, 'ui-monospace, "Cascadia Code", Consolas, monospace')
  // 两份样式变量是页面默认；这里读磁盘对照，防止两边漂移
  assert.equal(cssFontRead, DEFAULT_READING_FONT_STACK)
  assert.equal(cssFontMono, DEFAULT_CODE_FONT_STACK)
})

test('默认栈顺序：英文默认 Georgia 在前、中文 Noto 在后；Source Han 排在 SimSun 后，不硬编码 Heavy / 华文中宋', () => {
  const quotedFamilies = [...DEFAULT_READING_FONT_STACK.matchAll(/"([^"]+)"/g)].map((match) => match[1])
  assert.ok(DEFAULT_READING_FONT_STACK.indexOf('Georgia') < DEFAULT_READING_FONT_STACK.indexOf('"Noto Serif SC"'))
  assert.equal(quotedFamilies[0], 'Times New Roman')
  assert.ok(quotedFamilies.indexOf('Source Han Serif SC') > quotedFamilies.indexOf('SimSun'))
  assert.ok(DEFAULT_READING_FONT_STACK.endsWith(', serif'))
  assert.doesNotMatch(DEFAULT_READING_FONT_STACK, /Heavy|华文中宋/)
})

test('阅读字体只用于正文、编辑占位符和批注引文/修订；侧栏界面标题仍用界面字体', () => {
  const readingSelectors = cssRules
    .filter((rule) => /font-family\s*:\s*var\(--font-read\)/.test(rule.body))
    .map((rule) => rule.selector)
    .sort()
  assert.deepEqual(readingSelectors, ['.doc-body', '.editor-placeholder', '.note-diff', '.note-quote'].sort())
  for (const selector of ['.rail-empty-title', '.rail-snap-title', '.rail-diff-title', '.rail-chat-title']) {
    assert.match(ruleBody(selector), /font-family\s*:\s*var\(--font-ui\)/, `${selector} 应留在界面字体`)
  }
})

/* ── normalizeFontFamily ───────────────────────────────────────────── */

test('normalizeFontFamily：非字符串、空白、超长、控制字符、尖括号都回空串', () => {
  for (const bad of [undefined, null, 0, 42, true, {}, [], Symbol('font')]) {
    assert.equal(normalizeFontFamily(bad), '', `非字符串 ${String(bad)} 应读成空串`)
  }
  assert.equal(normalizeFontFamily(''), '')
  assert.equal(normalizeFontFamily(' \t\r\n '), '', '只有首尾空白时 trim 后为空')
  for (const bad of [
    'Noto < Sans',
    'Noto > Sans',
    '</style><script>alert(1)</script>',
    'Bad\nFont',
    'Bad\rFont',
    'Bad\tFont',
    'Bad\u0000Font',
    'Bad\u007FFont',
    'Bad\u0085Font',
    'Bad\u2028Font',
    'Bad\u2029Font',
  ]) {
    assert.equal(normalizeFontFamily(bad), '', `${JSON.stringify(bad)} 不能成为字体名`)
  }
  assert.equal(normalizeFontFamily('a'.repeat(MAX_FONT_FAMILY_LENGTH)), 'a'.repeat(MAX_FONT_FAMILY_LENGTH))
  assert.equal(normalizeFontFamily('a'.repeat(MAX_FONT_FAMILY_LENGTH + 1)), '')
  assert.equal(
    normalizeFontFamily(`  ${'a'.repeat(MAX_FONT_FAMILY_LENGTH)}  `),
    'a'.repeat(MAX_FONT_FAMILY_LENGTH),
    '先 trim 再按长度上限判，首尾空白不占长度',
  )
})

test('normalizeFontFamily：合法值 trim 并把内部连续空白压成一个普通空格，保留引号', () => {
  assert.equal(normalizeFontFamily('  LXGW   文楷  '), 'LXGW 文楷')
  assert.equal(normalizeFontFamily('Noto\u3000\u3000Serif   SC'), 'Noto Serif SC')
  assert.equal(normalizeFontFamily('  My "Serif" Font  '), 'My "Serif" Font')
  assert.equal(normalizeFontFamily('思源宋体 CN'), '思源宋体 CN')
})

/* ── readingFontStack / codeFontStack ───────────────────────────────── */

test('readingFontStack：空或非法字段回退对应默认；两个字段互不污染', () => {
  const badValues = ['', '   ', undefined, null, 42, 'Bad\nFont', 'a'.repeat(MAX_FONT_FAMILY_LENGTH + 1), '</style><script>']
  for (const value of badValues) {
    assert.equal(readingFontStack({ chineseFont: value, latinFont: value }), DEFAULT_READING_FONT_STACK)
  }
  assert.equal(readingFontStack({}), DEFAULT_READING_FONT_STACK)
  const badChinese = readingFontStack({ chineseFont: 'Bad\nFont', latinFont: 'Roboto Slab' })
  assert.ok(badChinese.startsWith(`"Roboto Slab", ${DEFAULT_LATIN_FONT_STACK}, ${DEFAULT_CHINESE_FONT_STACK}, serif`))
  assert.equal(badChinese.includes('Bad'), false)
})

test('readingFontStack：英文在前、中文在后，各自默认仍留在后面', () => {
  const chineseOnly = readingFontStack({ chineseFont: '  LXGW   WenKai  ' })
  assert.equal(chineseOnly, `${DEFAULT_LATIN_FONT_STACK}, "LXGW WenKai", ${DEFAULT_CHINESE_FONT_STACK}, serif`)
  assert.ok(chineseOnly.indexOf('"LXGW WenKai"') < chineseOnly.indexOf('"Noto Serif SC"'))

  const latinOnly = readingFontStack({ latinFont: 'Roboto Slab' })
  assert.equal(latinOnly, `"Roboto Slab", ${DEFAULT_LATIN_FONT_STACK}, ${DEFAULT_CHINESE_FONT_STACK}, serif`)

  const both = readingFontStack({ chineseFont: 'LXGW WenKai', latinFont: 'Roboto Slab' })
  assert.equal(
    both,
    `"Roboto Slab", ${DEFAULT_LATIN_FONT_STACK}, "LXGW WenKai", ${DEFAULT_CHINESE_FONT_STACK}, serif`,
  )
  assert.ok(both.indexOf('"Roboto Slab"') < both.indexOf('Georgia'))
  assert.ok(both.indexOf('"Times New Roman"') < both.indexOf('"LXGW WenKai"'), '中文自选字体不能抢到英文前面')
})

test('字体族名中的双引号与反斜杠按 CSS 字符串转义，不提前闭合引号', () => {
  assert.equal(
    readingFontStack({ chineseFont: 'My "Quoted" Font' }),
    `${DEFAULT_LATIN_FONT_STACK}, "My \\"Quoted\\" Font", ${DEFAULT_CHINESE_FONT_STACK}, serif`,
  )
  assert.equal(
    readingFontStack({ latinFont: 'A\\B' }),
    `"A\\\\B", ${DEFAULT_LATIN_FONT_STACK}, ${DEFAULT_CHINESE_FONT_STACK}, serif`,
  )
  // 字体名结尾的反斜杠也必须转义，否则会把 CSS 字符串的闭合引号转义掉、吃掉后面的默认栈
  assert.equal(
    codeFontStack('End\\'),
    `"End\\\\", ${DEFAULT_CODE_FONT_STACK}`,
  )
  assert.ok(codeFontStack('x"; color:red; /*').startsWith('"x\\"; color:red; /*", '))
})

test('拒绝 HTML 结束标签：阅读与代码字体栈都不能闭合 <style> 或带入脚本', () => {
  const evil = '</style><script>alert(1)</script>'
  const reading = readingFontStack({ chineseFont: evil, latinFont: 'Arial' })
  assert.equal(reading, `"Arial", ${DEFAULT_LATIN_FONT_STACK}, ${DEFAULT_CHINESE_FONT_STACK}, serif`)
  assert.equal(reading.includes('</style>'), false)
  assert.equal(reading.includes('<script'), false)
  const code = codeFontStack(evil)
  assert.equal(code, DEFAULT_CODE_FONT_STACK)
  assert.equal(code.includes('<script'), false)
})

test('codeFontStack：空/非法值用默认，合法字体在前并保留完整等宽默认栈', () => {
  for (const value of ['', '   ', undefined, null, 42, 'Bad\nFont', 'a'.repeat(MAX_FONT_FAMILY_LENGTH + 1)]) {
    assert.equal(codeFontStack(value), DEFAULT_CODE_FONT_STACK)
  }
  assert.equal(
    codeFontStack('  Fira   Code  '),
    `"Fira Code", ${DEFAULT_CODE_FONT_STACK}`,
  )
  assert.ok(codeFontStack('Fira Code').indexOf('"Fira Code"') < codeFontStack('Fira Code').indexOf('ui-monospace'))
})

test('HTML 导出默认用同一套阅读/代码字体，显式传 fontFamily / codeFontFamily 仍覆盖', () => {
  const plain = buildHtmlDocument({ title: '默认.md', bodyHtml: '<p>正文</p>' })
  const bodyFontRules = (html: string): string[] =>
    [...html.matchAll(/body\s*\{([^}]*)\}/g)]
      .map((match) => match[1])
      .filter((body) => /font-family\s*:/.test(body))
  const plainRules = bodyFontRules(plain)
  assert.equal(plainRules.length, 1, 'body 的 font-family 只能有一条，后面不能再被 inherit 盖掉')
  assert.ok(plainRules[0].includes(`font-family: ${DEFAULT_READING_FONT_STACK};`))
  assert.ok(plain.includes(`--export-code-font: ${DEFAULT_CODE_FONT_STACK};`))
  assert.ok(plain.includes('font-family: var(--export-code-font);'))
  const customStack = readingFontStack({ chineseFont: 'LXGW WenKai', latinFont: 'Roboto Slab' })
  const customCode = codeFontStack('Fira Code')
  const custom = buildHtmlDocument({
    title: '自定义.md',
    bodyHtml: '<p>正文</p>',
    fontFamily: customStack,
    codeFontFamily: customCode,
  })
  const customRules = bodyFontRules(custom)
  assert.equal(customRules.length, 1)
  assert.ok(customRules[0].includes(`font-family: ${customStack};`))
  assert.ok(custom.includes(`--export-code-font: ${customCode};`))
  assert.ok(custom.includes(`"Fira Code", ${DEFAULT_CODE_FONT_STACK}`))
  assert.ok(customStack.includes(DEFAULT_LATIN_FONT_STACK), '英文自选字体不存在时仍有默认西文栈兜底')
  assert.ok(customStack.includes(DEFAULT_CHINESE_FONT_STACK), '中文自选字体不存在时仍有默认中文栈兜底')
})

/* ── uniqueFontFamilies ────────────────────────────────────────────── */

test('uniqueFontFamilies：只留字符串 family，trim 后去重、过滤空/控制字符，稳定排序', () => {
  const input = [
    { family: '思源宋体' },
    { family: 'Arial' },
    { family: '  微软雅黑  ' },
    { family: 'Arial' },
    { family: '   ' },
    { family: '' },
    { family: 42 },
    { family: null },
    {},
    { family: 'Bad\nFont' },
    { family: 'Bad\u0000Font' },
    { family: 'Noto Serif SC' },
    { family: ' Arial ' },
  ]
  const expected = ['Arial', 'Noto Serif SC', '微软雅黑', '思源宋体']
  assert.deepEqual(uniqueFontFamilies(input), expected)
  // 输入顺序反过来结果不变：排序是确定的，不靠调用方先排好
  assert.deepEqual(uniqueFontFamilies([...input].reverse()), expected)
  assert.deepEqual(uniqueFontFamilies([]), [])
})

/* ── localFontsErrorMessage ────────────────────────────────────────── */

test('localFontsErrorMessage：NotAllowedError / SecurityError 给许可指引', () => {
  for (const name of ['NotAllowedError', 'SecurityError']) {
    const error = Object.assign(new Error('Permission denied'), { name })
    assert.equal(localFontsErrorMessage(error), PERMISSION_MESSAGE)
    assert.equal(localFontsErrorMessage({ name, message: 'blocked' }), PERMISSION_MESSAGE)
  }
  assert.equal(PERMISSION_MESSAGE, '没有获得读取本机字体的许可。请重试并允许，或直接输入字体族名。')
})

test('localFontsErrorMessage：其他错误只给一行短原因，不把整段英文堆栈给用户', () => {
  assert.equal(
    localFontsErrorMessage(new Error('字体列表不可用')),
    '读取本机字体列表失败：字体列表不可用。仍可直接输入字体族名。',
  )
  const multiline = new Error('字体列表不可用\n    at queryLocalFonts (window-query-local-fonts.js:1:1)')
  const message = localFontsErrorMessage(multiline)
  assert.equal(message, '读取本机字体列表失败：字体列表不可用。仍可直接输入字体族名。')
  assert.equal(message.includes('at queryLocalFonts'), false)
  assert.ok(message.endsWith('仍可直接输入字体族名。'))
  const long = localFontsErrorMessage(new Error('x'.repeat(500)))
  assert.ok(long.startsWith('读取本机字体列表失败：'))
  assert.ok(long.endsWith('。仍可直接输入字体族名。'))
  assert.ok(long.length < 200, '长消息必须截短')
  assert.equal(
    localFontsErrorMessage(new Error('字体服务失败。')),
    '读取本机字体列表失败：字体服务失败。仍可直接输入字体族名。',
    '原因末尾已有句号时不要叠出两个句号',
  )
  assert.equal(localFontsErrorMessage(null), '读取本机字体列表失败：未知错误。仍可直接输入字体族名。')
  assert.equal(localFontsErrorMessage(''), '读取本机字体列表失败：未知错误。仍可直接输入字体族名。')
  assert.equal(localFontsErrorMessage('网络断开'), '读取本机字体列表失败：网络断开。仍可直接输入字体族名。')
})

/* ── localFontsSupported / listLocalFontFamilies（假 window，不依赖浏览器） ── */

const setWindow = (value: unknown) => {
  const holder = globalThis as { window?: unknown }
  if (value === undefined) delete holder.window
  else holder.window = value
}

test('localFontsSupported：Node 没有 window 时为 false；需安全上下文 + queryLocalFonts 函数', () => {
  setWindow(undefined)
  try {
    assert.equal(localFontsSupported(), false)
    setWindow({ isSecureContext: true, queryLocalFonts: async () => [] })
    assert.equal(localFontsSupported(), true)
    setWindow({ isSecureContext: false, queryLocalFonts: async () => [] })
    assert.equal(localFontsSupported(), false)
    setWindow({ isSecureContext: true })
    assert.equal(localFontsSupported(), false)
    setWindow({ isSecureContext: true, queryLocalFonts: 'not-a-function' })
    assert.equal(localFontsSupported(), false)
    setWindow({ queryLocalFonts: async () => [] })
    assert.equal(localFontsSupported(), false, '没有 isSecureContext 不算安全上下文')
  } finally {
    setWindow(undefined)
  }
})

test('listLocalFontFamilies：第一个 await 前同步调用 queryLocalFonts，返回去重排序后的族名', async () => {
  let called = false
  setWindow({
    isSecureContext: true,
    queryLocalFonts: () => {
      called = true
      return Promise.resolve([
        { family: '思源宋体' },
        { family: 'Arial' },
        { family: ' Arial ' },
        { family: '' },
        { family: 42 },
        { family: '微软雅黑' },
      ])
    },
  })
  try {
    const pending = listLocalFontFamilies()
    assert.equal(called, true, '必须同步调用 queryLocalFonts，不能先 await 别的东西丢掉用户手势')
    assert.deepEqual(await pending, ['Arial', '微软雅黑', '思源宋体'])
  } finally {
    setWindow(undefined)
  }
})

test('listLocalFontFamilies：不支持 / 非安全上下文直接抛中文 Error', async () => {
  setWindow(undefined)
  try {
    await assert.rejects(listLocalFontFamilies(), /不支持/)
    setWindow({ isSecureContext: false, queryLocalFonts: async () => [] })
    await assert.rejects(listLocalFontFamilies(), /不支持/)
    setWindow({ isSecureContext: true })
    await assert.rejects(listLocalFontFamilies(), /不支持/)
  } finally {
    setWindow(undefined)
  }
})

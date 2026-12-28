import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AdjacentInlineMarks,
  adjacentMarkMatch,
  type AdjacentInlineMarkKind,
  type AdjacentInlineMarkMatch,
} from './adjacentInlineMarks.ts'

const KINDS: readonly AdjacentInlineMarkKind[] = ['bold', 'italic', 'strike']

const OPENERS: Record<AdjacentInlineMarkKind, string> = {
  bold: '**',
  italic: '*',
  strike: '~~',
}

test('中文紧贴：粗体、斜体、删除线各命中，index 在定界符、replaceWith 等于内容', () => {
  assert.deepEqual(adjacentMarkMatch('bold', '通过**专家社区**'), {
    index: 2,
    text: '**专家社区**',
    replaceWith: '专家社区',
  })
  assert.deepEqual(adjacentMarkMatch('italic', '通过*专家社区*'), {
    index: 2,
    text: '*专家社区*',
    replaceWith: '专家社区',
  })
  assert.deepEqual(adjacentMarkMatch('strike', '通过~~专家社区~~'), {
    index: 2,
    text: '~~专家社区~~',
    replaceWith: '专家社区',
  })
})

test('返回对象：text 等于 text.slice(index)、从定界符开始且包含 replaceWith（不删前字）', () => {
  const cases: Array<[AdjacentInlineMarkKind, string, string]> = [
    ['bold', '通过**专家社区**', '专家社区'],
    ['italic', '通过*专家社区*', '专家社区'],
    ['strike', '通过~~专家社区~~', '专家社区'],
    ['bold', 'a**b**', 'b'],
    ['italic', 'a*b*', 'b'],
    ['strike', 'a~~b~~', 'b'],
  ]
  for (const [kind, text, content] of cases) {
    const hit = adjacentMarkMatch(kind, text)
    assert.ok(hit, `${kind} 应命中 ${text}`)
    assert.equal(hit.text, text.slice(hit.index), `${kind} 的 text 必须正好是 index 起的后缀`)
    assert.ok(hit.text.startsWith(OPENERS[kind]), `${kind} 的 text 必须从定界符开始`)
    assert.ok(hit.text.includes(hit.replaceWith), `${kind} 的 text 必须包含 replaceWith`)
    assert.equal(hit.replaceWith, content)
  }
})

test('行首 / 空格后不接管：默认规则负责，三种格式都返回 null', () => {
  const cases: Array<[AdjacentInlineMarkKind, string]> = [
    ['bold', '**专家社区**'],
    ['bold', ' **专家社区**'],
    ['bold', '通过 **专家社区**'],
    ['italic', '*专家社区*'],
    ['italic', ' *专家社区*'],
    ['italic', '通过 *专家社区*'],
    ['strike', '~~专家社区~~'],
    ['strike', ' ~~专家社区~~'],
    ['strike', '通过 ~~专家社区~~'],
  ]
  for (const [kind, text] of cases) {
    assert.equal(adjacentMarkMatch(kind, text), null, `${kind} 不该接管：${JSON.stringify(text)}`)
  }
  // JS 的 \s 也包括制表符与全角空格，两者都交给默认规则
  assert.equal(adjacentMarkMatch('bold', '\t**专家社区**'), null)
  assert.equal(adjacentMarkMatch('italic', '\u3000*专家社区*'), null)
})

test('尾锚定：收尾符后还有字（光标没停在收尾符上）不命中', () => {
  assert.equal(adjacentMarkMatch('bold', '通过**专家社区**后面'), null)
  assert.equal(adjacentMarkMatch('italic', '通过*专家社区*后面'), null)
  assert.equal(adjacentMarkMatch('strike', '通过~~专家社区~~后面'), null)
})

test('不扩下划线：通过__专家社区__ 与 通过_专家社区_ 都不命中', () => {
  assert.equal(adjacentMarkMatch('bold', '通过__专家社区__'), null)
  assert.equal(adjacentMarkMatch('italic', '通过_专家社区_'), null)
  // 行首的 __…__ / _…_ 同样不归这张补充表，归 Tiptap 默认规则
  assert.equal(adjacentMarkMatch('bold', '__专家社区__'), null)
  assert.equal(adjacentMarkMatch('italic', '_专家社区_'), null)
})

test('反斜杠转义：单、双反斜杠后的定界符都不命中', () => {
  assert.equal(adjacentMarkMatch('bold', '\\**专家**'), null, '单反斜杠 + 双星号')
  assert.equal(adjacentMarkMatch('bold', '\\\\**专家**'), null, '双反斜杠 + 双星号')
  assert.equal(adjacentMarkMatch('bold', '通过\\**专家**'), null, '汉字后单反斜杠')
  assert.equal(adjacentMarkMatch('italic', '通过\\*专家*'), null, '斜体开定界符被转义')
  assert.equal(adjacentMarkMatch('strike', '通过\\~~专家~~'), null, '删除线开定界符被转义')
})

test('mixed / wrong kinds：粗体、斜体、删除线互不串台', () => {
  assert.equal(adjacentMarkMatch('bold', '通过*专家社区*'), null)
  assert.equal(adjacentMarkMatch('bold', '通过~~专家社区~~'), null)
  assert.equal(adjacentMarkMatch('italic', '通过**专家社区**'), null)
  assert.equal(adjacentMarkMatch('italic', '通过~~专家社区~~'), null)
  assert.equal(adjacentMarkMatch('strike', '通过**专家社区**'), null)
  assert.equal(adjacentMarkMatch('strike', '通过*专家社区*'), null)
  // 单星号与双星号在英文紧贴时也不能互认
  assert.equal(adjacentMarkMatch('bold', 'a*b*'), null)
  assert.equal(adjacentMarkMatch('italic', 'a**b**'), null)
})

test('==== 不命中；~~删除线~~ 不被误当斜体，相邻删除线正常命中', () => {
  for (const kind of KINDS) {
    assert.equal(adjacentMarkMatch(kind, '===='), null, `${kind} 不该把 ==== 当定界符`)
    assert.equal(adjacentMarkMatch(kind, '通过===='), null, `${kind} 不该把 ==== 当定界符`)
  }
  assert.equal(adjacentMarkMatch('italic', '~~删除线~~'), null)
  assert.equal(adjacentMarkMatch('bold', '~~删除线~~'), null)
  // 行首的 ~~删除线~~ 由 Tiptap 默认规则处理；紧贴汉字时由本补充规则正常命中删除线
  assert.equal(adjacentMarkMatch('strike', '~~删除线~~'), null)
  assert.deepEqual(adjacentMarkMatch('strike', '通过~~删除线~~'), {
    index: 2,
    text: '~~删除线~~',
    replaceWith: '删除线',
  })
  assert.equal(adjacentMarkMatch('italic', '通过~~删除线~~'), null)
})

test('英文紧贴也可命中：a*b*、a**b**、a~~b~~（CommonMark 允许词内 * 强调）', () => {
  assert.deepEqual(adjacentMarkMatch('italic', 'a*b*'), { index: 1, text: '*b*', replaceWith: 'b' })
  assert.deepEqual(adjacentMarkMatch('bold', 'a**b**'), { index: 1, text: '**b**', replaceWith: 'b' })
  assert.deepEqual(adjacentMarkMatch('strike', 'a~~b~~'), { index: 1, text: '~~b~~', replaceWith: 'b' })
})

test('***x*** 不命中：默认规则不认三重星号，相邻规则也不凭空扩', () => {
  for (const text of ['***x***', '通过***x***']) {
    for (const kind of KINDS) {
      assert.equal(adjacentMarkMatch(kind, text), null, `${kind} 不该命中 ${text}`)
    }
  }
})

type Rule = { find: unknown; handler?: unknown }
type RulesContext = { editor: { schema: { marks: Record<string, unknown> } } }
type AddInputRules = (this: RulesContext) => Rule[]

function extensionAddInputRules(): AddInputRules {
  const add = (AdjacentInlineMarks.config as unknown as { addInputRules?: unknown }).addInputRules
  assert.equal(typeof add, 'function', 'AdjacentInlineMarks 应提供 addInputRules')
  if (typeof add !== 'function') throw new Error('AdjacentInlineMarks 缺少 addInputRules')
  return add as AddInputRules
}

function rulesWith(marks: Record<string, unknown>): Rule[] {
  return extensionAddInputRules().call({ editor: { schema: { marks } } })
}

function finderOf(rule: Rule): (text: string) => AdjacentInlineMarkMatch | null {
  assert.equal(typeof rule.find, 'function', '补充规则应是函数式 find（返回 replaceWith）')
  return rule.find as (text: string) => AdjacentInlineMarkMatch | null
}

test('extension：名字唯一，静态提供 addInputRules', () => {
  assert.equal(AdjacentInlineMarks.name, 'adjacentInlineMarks')
  assert.equal(
    typeof (AdjacentInlineMarks.config as unknown as { addInputRules?: unknown }).addInputRules,
    'function',
  )
})

test('addInputRules：给 schema 里的 bold/italic/strike 各补一条，find 与纯函数一致', () => {
  const rules = rulesWith({ bold: {}, italic: {}, strike: {} })
  assert.equal(rules.length, 3, '三枚 mark 应各有一条补充规则')
  const samples: Record<AdjacentInlineMarkKind, string> = {
    bold: '通过**专家社区**',
    italic: '通过*专家社区*',
    strike: '通过~~专家社区~~',
  }
  rules.forEach((rule, index) => {
    const kind = KINDS[index]
    assert.equal(typeof rule.handler, 'function', `${kind} 的补充规则应带 markInputRule 的 handler`)
    const find = finderOf(rule)
    assert.deepEqual(find(samples[kind]), adjacentMarkMatch(kind, samples[kind]), `${kind} 的 find 应与纯函数一致`)
    assert.equal(find('字面文本'), null)
    // 行首样例交回默认规则
    assert.equal(find(OPENERS[kind] + '专家社区' + OPENERS[kind]), null)
  })
})

test('addInputRules：缺某枚 mark 类型时跳过该条，不崩也不拿别的类型顶替', () => {
  assert.deepEqual(rulesWith({}), [])
  const onlyItalic = rulesWith({ italic: {} })
  assert.equal(onlyItalic.length, 1)
  const italicFind = finderOf(onlyItalic[0])
  assert.deepEqual(italicFind('通过*专家社区*'), adjacentMarkMatch('italic', '通过*专家社区*'))
  assert.equal(italicFind('通过**专家社区**'), null)
  assert.equal(italicFind('通过~~专家社区~~'), null)

  const noStrike = rulesWith({ bold: {}, italic: {} })
  assert.equal(noStrike.length, 2)
  assert.deepEqual(finderOf(noStrike[0])('通过**专家社区**'), adjacentMarkMatch('bold', '通过**专家社区**'))
  assert.deepEqual(finderOf(noStrike[1])('通过*专家社区*'), adjacentMarkMatch('italic', '通过*专家社区*'))
})

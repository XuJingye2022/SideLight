import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  CHAT_CONTEXT_LIMIT,
  CHAT_HISTORY_LIMIT,
  CHAT_STICK_SLACK,
  CHAT_SYSTEM_PROMPT,
  appendDelta,
  buildChatMessages,
  chatContextFor,
  chatContextOf,
  chatNearBottom,
  chatRefocusAfterStream,
  chatScrollOnUpdate,
  chatSpeaker,
  dropEmptyAssistantTail,
  pushTurn,
  type ChatTurn,
} from './chat.ts'
import type { Block } from './context.ts'

const turns = (...pairs: ChatTurn[]): ChatTurn[] => pairs

test('文档节选去掉首尾空白，空文档回空串', () => {
  assert.equal(chatContextOf('  正文一句  \n\n'), '正文一句')
  assert.equal(chatContextOf('   '), '')
  assert.equal(chatContextOf(''), '')
})

test('文档节选超长按上限截断并留省略号，长度正好等于上限', () => {
  const long = '甲'.repeat(CHAT_CONTEXT_LIMIT + 500)
  const clipped = chatContextOf(long)
  assert.equal(clipped.length, CHAT_CONTEXT_LIMIT)
  assert.ok(clipped.endsWith('…'))
  assert.equal(chatContextOf(long, 10), '甲'.repeat(9) + '…')
})

test('system 带角色提示词与「当前文档节选：」', () => {
  const [system] = buildChatMessages('正文甲乙', [])
  assert.equal(system.role, 'system')
  assert.match(system.content, /Sidelight 的侧灯/)
  assert.match(system.content, /当前文档节选：\n正文甲乙/)
  assert.doesNotMatch(system.content, /还没有正文/)
})

test('空文档的 system 写「（当前文档还没有正文）」，不出现空节选标题', () => {
  const [system] = buildChatMessages('   \n', [])
  assert.match(system.content, /（当前文档还没有正文）/)
  assert.doesNotMatch(system.content, /当前文档节选/)
})

test('只留最近 12 轮，更早的丢掉', () => {
  const many = Array.from({ length: 20 }, (_, index): ChatTurn => ({
    role: index % 2 === 0 ? 'user' : 'assistant',
    text: `第${index}句`,
  }))
  const messages = buildChatMessages('正文', many)
  assert.equal(messages.length, 1 + CHAT_HISTORY_LIMIT)
  assert.equal(messages[1].content, '第8句')
  assert.equal(messages[messages.length - 1].content, '第19句')
})

test('切片第一条是 assistant 就丢掉，直到第一个 user', () => {
  const messages = buildChatMessages(
    '正文',
    turns({ role: 'assistant', text: '旧回答' }, { role: 'user', text: '新问题' }, { role: 'assistant', text: '新回答' }),
  )
  assert.deepEqual(
    messages.map((message) => message.role),
    ['system', 'user', 'assistant'],
  )
  assert.equal(messages[1].content, '新问题')
})

test('空 turns 只有 system 一条', () => {
  const messages = buildChatMessages('正文', [])
  assert.equal(messages.length, 1)
  assert.deepEqual(messages.map((message) => message.role), ['system'])
})

test('末条 user 原样进消息（角色与文本逐条对上）', () => {
  const messages = buildChatMessages('正文', turns({ role: 'user', text: '帮我看这段' }))
  assert.deepEqual(messages[1], { role: 'user', content: '帮我看这段' })
})

test('pushTurn 不合并同角色：连着两次提问是两条', () => {
  const first = pushTurn([], 'user', '甲')
  const second = pushTurn(first, 'user', '乙')
  assert.equal(second.length, 2)
  assert.deepEqual(second[1], { role: 'user', text: '乙' })
  // 原数组不动（React 状态要拿新引用）
  assert.equal(first.length, 1)
})

test('appendDelta 只补末条 assistant，前面的条目不变', () => {
  const before = turns({ role: 'user', text: '问' }, { role: 'assistant', text: '答' })
  const once = appendDelta(before, '复')
  const twice = appendDelta(once, '：补')
  assert.deepEqual(twice, [
    { role: 'user', text: '问' },
    { role: 'assistant', text: '答复：补' },
  ])
  assert.notEqual(once, before, '要返回新数组，否则 React 不重渲染')
  assert.deepEqual(before[1], { role: 'assistant', text: '答' }, '原数组不能被改')
})

test('appendDelta 末条不是 assistant 或没有条目时原样返回', () => {
  const onlyUser = turns({ role: 'user', text: '问' })
  assert.equal(appendDelta(onlyUser, '字'), onlyUser)
  const empty: ChatTurn[] = []
  assert.equal(appendDelta(empty, '字'), empty)
})

/**
 * 第 113 轮 B-243：401 失败收尾不能留一条空 assistant 气泡。
 *
 * `send()` 先塞空占位等流式落字（`MarginRail.tsx:196`）；失败时它从没被填过，
 * 改前留成 16 px 空框（`.tmp/r112-finder-ui2.json` 的 `error401.turns` 末条 `text:""`）。
 * 这个函数就是那处收尾的纯逻辑：末条空 assistant 撤掉，其余返回同一引用。
 */
test('dropEmptyAssistantTail：末条空 assistant 撤成原前缀，其余情况返回同一引用', () => {
  const asked = turns({ role: 'user', text: '问' })
  const failed = turns({ role: 'user', text: '问' }, { role: 'assistant', text: '' })
  assert.equal(dropEmptyAssistantTail(failed).length, 1, '[user]+[assistant,""] 要撤成 1 条')
  assert.deepEqual(dropEmptyAssistantTail(failed), asked, '撤掉后必须与原前缀逐项相等')

  // 无需删时必须返回同一引用：React 直接 bail out，否则每次收尾都多一次渲染
  const answered = turns({ role: 'user', text: '问' }, { role: 'assistant', text: '答' })
  assert.equal(dropEmptyAssistantTail(answered), answered, '有字的末条不能删')
  const empty: ChatTurn[] = []
  assert.equal(dropEmptyAssistantTail(empty), empty, '空数组原样返回')
  const tailUser = turns({ role: 'assistant', text: '旧答' }, { role: 'user', text: '再问' })
  assert.equal(dropEmptyAssistantTail(tailUser), tailUser, '末条是 user 原样返回')
})

/**
 * 第 117 轮 B-243 回归夹具：按 r112 证据的**真实形状**固化被撤的那一条。
 *
 * `.tmp/r112-finder-ui2.json` 的 `error401.turns` 是 4 条：user「把结论提前」／assistant 14 行有字的
 * 回答／user「这一问会 401」／assistant `text:""`（h 16）。只测 `[user,[assistant,""]]` 两元素
 * 覆盖不到「记录里已经有成功回答」这一路——撤错位置会把成功那句一起丢掉。
 */
test('dropEmptyAssistantTail：历史形状 [问, 答, 再问, 空答] 只撤末条，前三条逐项相等', () => {
  const history = turns(
    { role: 'user', text: '把结论提前' },
    { role: 'assistant', text: '第 1 行：回答内容' },
    { role: 'user', text: '这一问会 401' },
    { role: 'assistant', text: '' },
  )
  const cleaned = dropEmptyAssistantTail(history)
  assert.equal(cleaned.length, 3, '4 条要撤成 3 条')
  assert.equal(cleaned[cleaned.length - 1].role, 'user', '撤完末条必须是 user（错误文案另走 .rail-chat-error）')
  assert.deepEqual(cleaned, history.slice(0, 3), '前三条（含成功回答）必须逐项相等，不能被连带撤掉')
})

/**
 * 第 113 轮 B-243 静态门：撤空占位只能挂在失败收尾上，且必须函数式调用。
 *
 * 闭包写 `setTurns(dropEmptyAssistantTail(turns))` 用的是这次渲染的 `turns` 快照：
 * 连续失败两次会把上一轮提问一起吞掉（A3 场景 b 会红）。渲染侧两条也要留住——
 * 删掉 `turn.text ||` 会丢正常回答，删掉 busy 的「…」会让 200 空流的占位变成空白。
 */
test('RailChat 的失败收尾（静态门）：撤空占位恰 1 处、在 catch (error) 后、函数式', () => {
  const source = readFileSync('src/components/RailChat.tsx', 'utf8')
  assert.equal(source.match(/dropEmptyAssistantTail\(/g)?.length, 1, 'dropEmptyAssistantTail( 全文件必须恰 1 处')

  const at = source.indexOf('catch (error)')
  assert.ok(at >= 0, '找不到 catch (error)')
  const around = source.slice(at, at + 400)
  assert.ok(around.includes('dropEmptyAssistantTail('), 'catch (error) 后 ≤400 字符必须含撤空占位')
  assert.match(
    around,
    /setTurns\(\(previous\) => dropEmptyAssistantTail\(previous\)\)/,
    '必须函数式写，闭包快照会吞掉上一轮提问',
  )
  assert.doesNotMatch(source, /setTurns\(dropEmptyAssistantTail\(turns\)\)/, '闭包写法必须 0 处')

  const renderAt = source.indexOf('rail-chat-turn is-')
  assert.ok(renderAt >= 0, '找不到 .rail-chat-turn 的渲染')
  const render = source.slice(renderAt, renderAt + 240)
  assert.ok(render.includes('turn.text ||'), '渲染仍要 turn.text ||，否则正常回答不显示')
  assert.match(render, /busy && turn\.role === 'assistant' \? '…'/, 'busy 期间的「…」占位不能被顺手删掉')
})

test('对话提示词短，并指向「生成批注」而要求不编造', () => {
  assert.ok(CHAT_SYSTEM_PROMPT.length <= 400, String(CHAT_SYSTEM_PROMPT.length))
  assert.match(CHAT_SYSTEM_PROMPT, /生成批注/)
  assert.match(CHAT_SYSTEM_PROMPT, /不编造/)
  assert.match(CHAT_SYSTEM_PROMPT, /采纳/)
  assert.doesNotMatch(CHAT_SYSTEM_PROMPT, /JSON/)
})

/**
 * 第 108 轮 A1：流式期间关 live、收流再开，加一条行作用域机械门。
 *
 * `npm test` 里没有 DOM，只能读源码断那一行开标签（照 `touchTargets.test.ts` 的静态做法）。
 * 切片从 `className="rail-chat-log"` 的那个 `<div>` 取：`role="log"` 在它**后面**，
 * 从 `role="log"` 起切会漏掉 className（第 108 轮计划审查 H-1）。`role="log"` 全文件恰 1，
 * 否则切片可能选错标签、断言假绿。浏览器侧（characterData 条数与属性按时间线切换）见
 * `.tmp/e2e-r108-a1-live.mjs` 与 `docs/iteration/round-108/`。
 */
test('对话记录开标签：流式 aria-live=off，收流回 polite，另带 aria-busy={busy}', () => {
  const source = readFileSync('src/components/RailChat.tsx', 'utf8')
  assert.equal(source.match(/role="log"/g)?.length, 1, 'role="log" 全文件必须恰 1 处')
  assert.equal(source.match(/className="rail-chat-log"/g)?.length, 1, 'className="rail-chat-log" 全文件必须恰 1 处')
  const tag = /<div\b[^>]*className="rail-chat-log"[^>]*>/.exec(source)?.[0]
  assert.ok(tag, 'RailChat.tsx 里找不到 .rail-chat-log 的开标签')
  assert.match(tag, /aria-live=\{busy\s*\?\s*'off'\s*:\s*'polite'\}/, '流式期间必须 off、收流回 polite')
  assert.match(tag, /aria-busy=\{busy\}/, '流式期间要给读屏一个 busy 标记')
  assert.doesNotMatch(tag, /aria-live="polite"/, '静态 polite 会让流式逐字播报（本缺陷原形）')
  assert.match(tag, /role="log"/)
  assert.match(tag, /aria-label="对话记录"/, '可访问名不能顺手丢掉')
})

/**
 * 第 111 轮 B-240：流式中止抢焦点。
 *
 * 浏览器侧四条场景（A 普通收流回焦 / B 点文件树换文档 / B2 快速打开换文档 / C 焦点进正文）
 * 见 `.tmp/e2e-r111-a1-focus.mjs` 与 `.tmp/r111-a1-{before,after}.json`。
 * 这里只覆盖二维真值表与本修法在源码里的唯一落点。
 */
test('chatRefocusAfterStream：只有「没中止且焦点还在对话面板」才回焦', () => {
  assert.equal(chatRefocusAfterStream(false, true), true, '普通收流且读者还在输入框：回焦')
  assert.equal(chatRefocusAfterStream(true, true), false, '中止（换文档 / 卸载）不回焦')
  assert.equal(chatRefocusAfterStream(false, false), false, '焦点已被读者移出面板：不回焦')
  assert.equal(chatRefocusAfterStream(true, false), false, '两样都占：不回焦')
})

test('RailChat 的两处回焦：先移焦再置灰，收尾必过 chatRefocusAfterStream（静态门）', () => {
  const source = readFileSync('src/components/RailChat.tsx', 'utf8')
  const focusLines = source.split('\n').filter((line) => line.includes('inputRef.current?.focus()'))
  assert.equal(focusLines.length, 2, `inputRef.current?.focus() 全文件必须恰 2 处（发送前先移焦 + 收尾回焦；本缺陷原形是无条件回焦）`)
  // 第 134 轮 A1（B-264）：鼠标点亮「发送」会让钮 disabled，Chromium 把焦点还给 body；先移焦必须早于置灰
  assert.ok(
    source.indexOf('inputRef.current?.focus()') < source.indexOf('setBusy(true)'),
    '先移焦必须在 setBusy(true)（置灰）之前，挪到后面焦点已经掉了',
  )
  assert.match(focusLines[1], /chatRefocusAfterStream\(/, '回焦必须挂在谓词上，删掉条件就红')
  assert.match(focusLines[1], /controller\.signal\.aborted/, '判据要读本轮的 signal，不能读别的状态')
  const panelLine = source.split('\n').find((line) => line.includes('const focusInPanel'))
  assert.ok(panelLine, '找不到 focusInPanel 那一行')
  assert.match(
    panelLine,
    /document\.activeElement === document\.body/,
    '点「发送」丢焦点时 activeElement 是 body，要按「焦点没落地」豁免；否则本缺陷原样重现',
  )
})

/**
 * 第 134 轮 A1（B-264）：追问的「发送」同样因置灰把焦点还给 body，且收尾还要把焦点还回那条线程。
 * 浏览器侧（鼠标点发送后 180 ms 与 [AGENT] 到齐、状态转 in-progress 后的 activeElement）
 * 见 `.tmp/e2e-r134-focus.mjs` 与 `.tmp/r134-{before,after}.json`。
 */
test('MarginRail 的追问回焦（静态门）：先移焦、记意图、只回本线程', () => {
  const source = readFileSync('src/components/MarginRail.tsx', 'utf8')
  const declares = source.match(/const threadInputRef = useRef<HTMLInputElement \| null>\(null\)/g) ?? []
  assert.equal(declares.length, 1, 'threadInputRef 必须声明 1 处')
  assert.equal((source.match(/ref=\{threadInputRef\}/g) ?? []).length, 1, '追问 input 必须挂 ref={threadInputRef}')
  assert.equal(
    (source.match(/threadInputRef\.current\?\.focus\(\)/g) ?? []).length,
    2,
    'threadInputRef.current?.focus() 必须恰 2 处：点击时先移焦 + 收尾回焦',
  )
  assert.equal(
    (source.match(/threadRefocusRef\.current = annotation\.id/g) ?? []).length,
    1,
    '点击追问发送时要记下这条线程的 id（意图），否则收尾不知道该回哪条',
  )
  const effect = /useEffect\(\(\)\s*=>\s*\{(?:(?!useEffect\()[\s\S])*?\}, \[discussingId\]\)/.exec(source)?.[0]
  assert.ok(effect, '缺少依赖 [discussingId] 的 effect：线程收尾没有回焦触发点')
  assert.match(effect, /openThread/, '回焦要认意图 id 与当前打开的线程是同一条')
  assert.match(effect, /threadInputRef\.current\?\.focus\(\)/, '回焦落点必须是线程输入框')
})

/**
 * 第 112 轮 A1：流式每来一个 delta 都把记录拽回底部，读者上翻看不了历史。
 *
 * 判据是纯函数（现场读三个数），浏览器侧三段（上翻不被拽回 / 正向下跟 / 回到底恢复跟读）
 * 见 `.tmp/r112-a1-e2e.mjs` 与 `.tmp/r112-a1-{before,after}.json`：改前 `afterDeltas 344`、
 * `settledTop 386`，改后两者 ≤3。
 */
test('chatNearBottom：距底 < slack 才算贴底（0/31 true，32 false，顶端 false）', () => {
  // 记录区 500 高、可视 200：最大 scrollTop = 300，距底 = 300 − scrollTop
  const box = (scrollTop: number) => ({ scrollTop, scrollHeight: 500, clientHeight: 200 })
  assert.equal(CHAT_STICK_SLACK, 32, '余量是公开常量，改它要同时改这条断言')
  assert.equal(chatNearBottom(box(300)), true, '正好在底部（距底 0）')
  assert.equal(chatNearBottom(box(269)), true, '距底 31 < 32：仍算贴底')
  assert.equal(chatNearBottom(box(268)), false, '距底 32：不算贴底（边界是开区间）')
  assert.equal(chatNearBottom(box(0)), false, '翻到顶端（距底 300）不贴底')
  assert.equal(chatNearBottom(box(260), 64), true, '自定义 slack 64：距底 40 在范围内')
  assert.equal(chatNearBottom(box(269), 24), false, '自定义 slack 24：距底 31 超出')
  assert.equal(chatNearBottom({ scrollTop: 0, scrollHeight: 120, clientHeight: 120 }), true, '内容没溢出（距底 0）')
})

test('chatScrollOnUpdate：整轮变化无条件贴底，delta 只在本来就贴底时跟', () => {
  assert.equal(chatScrollOnUpdate(true, true), true, '整轮 +1 且贴底')
  assert.equal(chatScrollOnUpdate(true, false), true, '整轮 +1（新提问 / 切回页签）必须贴底，否则看不见刚发的那句')
  assert.equal(chatScrollOnUpdate(false, true), true, 'delta 且读者贴着底部：继续跟')
  assert.equal(chatScrollOnUpdate(false, false), false, 'delta 且读者上翻了：不拽回（本缺陷原形）')
})

test('RailChat 的贴底判据（静态门）：单点写入、现场读、不加 onScroll', () => {
  const source = readFileSync('src/components/RailChat.tsx', 'utf8')
  const writeLines = source.split('\n').filter((line) => line.includes('log.scrollTop = log.scrollHeight'))
  assert.equal(writeLines.length, 1, 'log.scrollTop = log.scrollHeight 全文件必须恰 1 处')
  assert.equal(source.match(/scrollTop\s*=/g)?.length, 1, 'scrollTop = 全文件必须恰 1 处（不留第二份状态）')

  const at = source.indexOf('log.scrollTop = log.scrollHeight')
  const around = source.slice(Math.max(0, at - 400), at + 400)
  for (const token of ['chatScrollOnUpdate(', 'chatNearBottom(log)', 'prevTabRef', 'turnCountRef']) {
    assert.ok(around.includes(token), `贴底那一行的 ±400 字符必须含 ${token}（判据要现场读、只认整轮变化）`)
  }

  const compared = around.indexOf('prevTabRef.current !== tabActive')
  const guarded = around.indexOf('if (!tabActive) return')
  const wroteBack = around.indexOf('prevTabRef.current = tabActive')
  assert.ok(compared >= 0, '必须有 prevTabRef 的页签比较（第 139 轮起面板按 tabActive 判）')
  assert.ok(wroteBack >= 0, '必须写回 prevTabRef（否则每次重新渲染都当成切页签、B-232 变假）')
  assert.ok(guarded > compared, 'prevTabRef 比较必须先于 tabActive 守卫')
  assert.ok(guarded > wroteBack, 'prevTabRef 写回也必须先于守卫')

  const tag = /<div\b[^>]*className="rail-chat-log"[^>]*>/.exec(source)?.[0]
  assert.ok(tag, 'RailChat.tsx 里找不到 .rail-chat-log 的开标签')
  assert.doesNotMatch(tag, /onScroll=/, '滚动位置只现场读，不挂 onScroll（不许缓存第二份状态）')
})

/**
 * 第 116 轮 B-242：对话记录里用户与侧灯两条消息没有可读的发言者标识（WCAG 1.3.1 / 1.4.1）。
 *
 * issue #6 起署名从 sr-only 改成可见抬头：用户「你」、助手「侧灯」。`turn.text` 仍不动
 * （进模型历史、流式拼接与 401 收尾的都是原文）。这里断纯函数与读源码的机械门
 * （按块切 `styles.css`，照 `touchTargets.test.ts` 的做法）。
 */
test('对话发言者署名：用户「你」、助手「侧灯」，互不相同且不带隐藏式冒号', () => {
  assert.equal(chatSpeaker('user'), '你')
  assert.equal(chatSpeaker('assistant'), '侧灯')
  assert.notEqual(chatSpeaker('user'), chatSpeaker('assistant'), '两枚署名必须分得清，否则读屏还是听不出谁在说')
})

/**
 * 静态门 ②：署名只能挂在 `.rail-chat-turn` 那一行的渲染里，且条件限定「有字或流式中」。
 * 从 `rail-chat-turn is-` 切 400 字（`:605` 的批注线程 `turn.text ?` 在切片外）：
 * 恰 1 处 `rail-chat-speaker`、条件在 span 前、span 在正文表达式前，正文与 busy 的「…」不动
 * ——删掉 `turn.text ||` 会丢正常回答，把 200 零 delta 的空 assistant 也标上署名会让 B-246 扩大。
 */
test('RailChat 的署名渲染（静态门）：每 turn 恰 1 枚、条件是「有字或流式中」、正文表达式不动', () => {
  const source = readFileSync('src/components/RailChat.tsx', 'utf8')
  const at = source.indexOf('rail-chat-turn is-')
  assert.ok(at >= 0, '找不到 .rail-chat-turn 的渲染')
  const render = source.slice(at, at + 400)

  const spanAt = render.indexOf('rail-chat-speaker')
  assert.ok(spanAt >= 0, '400 字切片里找不到 .rail-chat-speaker：署名没落到 turn 的渲染上')
  assert.equal(render.match(/rail-chat-speaker/g)?.length, 1, '每 turn 恰 1 枚署名（400 字切片里必须恰 1 处）')

  const condAt = render.indexOf('(turn.text || busy)')
  assert.ok(condAt >= 0, '署名条件必须是「有字或流式中」：200 零 delta 的空 assistant 不该标发言者（B-246 范围不变）')
  assert.ok(condAt < spanAt, '条件必须包住 span，不能无条件渲染')

  const textAt = render.indexOf('{turn.text ||')
  assert.ok(textAt > spanAt, 'span 必须在正文表达式之前：先署名后正文，复制出来的前缀顺序才对')
  assert.match(render, /chatSpeaker\(turn\.role\)/, 'span 里要调 chatSpeaker(turn.role)，不能写死一枚')
  assert.match(render, /busy && turn\.role === 'assistant' \? '…'/, 'busy 期间的「…」占位不能被顺手删掉')
})

type CssBlock = { selector: string; declarations: Map<string, string> }

const cssBlocks = (): CssBlock[] => {
  const css = readFileSync('src/styles.css', 'utf8')
  const blocks: CssBlock[] = []
  for (const match of css.matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    const selector = match[1]
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
    if (selector.length === 0) continue
    const declarations = new Map<string, string>()
    for (const part of match[2].replace(/\s+/g, ' ').split(';')) {
      const at = part.indexOf(':')
      if (at < 0) continue
      declarations.set(part.slice(0, at).trim(), part.slice(at + 1).trim())
    }
    blocks.push({ selector, declarations })
  }
  return blocks
}

const singleBlock = (blocks: CssBlock[], selector: string): Map<string, string> => {
  const found = blocks.filter((block) => block.selector === selector)
  assert.equal(found.length, 1, `styles.css 里 ${selector} 规则块必须恰 1 条，实际 ${found.length}`)
  return found[0].declarations
}

/** 静态门 ③（issue #6）：发言者标签是可见真文本，不再是 sr-only；两种角色的标签与气泡分开。 */
test('发言者标签可见（静态门）：不再藏成 1px，用户与侧灯不靠颜色单独区分', () => {
  const blocks = cssBlocks()
  const speaker = singleBlock(blocks, '.rail-chat-speaker')
  assert.equal(speaker.get('display'), 'block', '发言者标签要可见，不能回到 sr-only')
  assert.equal(speaker.get('position'), undefined, '不许再用绝对定位把标签藏成 1px')
  assert.equal(speaker.get('clip-path'), undefined, '不许再裁掉标签')
  assert.notEqual(speaker.get('overflow'), 'hidden', '不许再裁剪标签')
  assert.equal(speaker.get('color'), 'var(--ink-soft)', '用户标签用现有主题 token')
  for (const forbidden of ['display:none', 'visibility:hidden', 'user-select:none']) {
    assert.ok(![...speaker].some(([key, value]) => `${key}:${value}`.replace(/\s+/g, '') === forbidden), `署名块里不许写 ${forbidden}`)
  }

  const user = singleBlock(blocks, '.rail-chat-turn.is-user')
  assert.equal(user.get('width'), 'fit-content', '用户气泡宽度随内容')
  assert.equal(user.get('max-width'), '85%', '用户气泡最宽 85%')
  assert.equal(user.get('margin-left'), 'auto', '用户气泡靠右对齐')
  assert.equal(user.get('background'), 'var(--panel)', '用户气泡吃主题中性底')
  assert.match(user.get('border') ?? '', /^1px solid var\(--line-strong\)$/, '用户气泡有完整轮廓')
  assert.equal(user.get('border-radius'), '14px 14px 4px 14px', '用户气泡右下收尖的圆角')

  const assistant = singleBlock(blocks, '.rail-chat-turn.is-assistant')
  assert.equal(assistant.get('width'), '100%', '侧灯消息是通栏卡片')
  assert.equal(assistant.get('background'), 'var(--accent-wash)', '侧灯卡片吃主题浅强调底')
  assert.equal(assistant.get('border-left'), '3px solid var(--accent)', '侧灯卡片左侧 3px 强调线')
  assert.equal(assistant.get('border-radius'), '3px 10px 10px 3px', '侧灯卡片左侧小圆角，与用户气泡形状不同')

  const userLabel = singleBlock(blocks, '.rail-chat-turn.is-user .rail-chat-speaker')
  assert.equal(userLabel.get('text-align'), 'right', '用户标签随气泡靠右')

  const assistantLabel = blocks.find(
    (block) =>
      block.selector.includes('.rail-chat-turn.is-assistant .rail-chat-speaker') &&
      block.selector.includes('.thread-turn.thread-assistant .rail-chat-speaker'),
  )
  assert.ok(assistantLabel, '侧灯标签的强调色与强调线共用同一条规则（对话页签 + 批注追问）')
  assert.equal(assistantLabel.declarations.get('color'), 'var(--accent-ink)')

  const assistantDot = blocks.find(
    (block) =>
      block.selector.includes('.rail-chat-turn.is-assistant .rail-chat-speaker::before') &&
      block.selector.includes('.thread-turn.thread-assistant .rail-chat-speaker::before'),
  )
  assert.ok(assistantDot, '侧灯标签的小圆点在两种场景共用')
  assert.equal(assistantDot.declarations.get('background'), 'var(--accent)')
  assert.equal(assistantDot.declarations.get('content'), "''")
})

/** 静态门 ④（issue #6）：页边批注的追问记录有明确 role，复用同一对身份标签与气泡语言。 */
test('批注追问复用身份语言（静态门）：按 turn.role 渲染「你 / 侧灯」，用户与侧灯样式分开', () => {
  const rail = readFileSync('src/components/MarginRail.tsx', 'utf8')
  const at = rail.indexOf('className={`thread-turn thread-${turn.role}`}')
  assert.ok(at >= 0, '找不到批注追问条目的渲染')
  const render = rail.slice(at, at + 600)
  assert.ok(render.indexOf('rail-chat-speaker') > 0, '追问条目要带可见身份标签')
  assert.match(render, /turn\.role === 'user' \? '你' : '侧灯'/, '追问标签与对话页签同一对文案')
  assert.ok(render.includes('<InlineText text={threadText(turn)} />'), '追问正文与 [AGENT] 前缀不改')

  const blocks = cssBlocks()
  const user = singleBlock(blocks, '.thread-turn.thread-user')
  assert.equal(user.get('align-self'), 'flex-end')
  assert.equal(user.get('width'), 'fit-content')
  assert.equal(user.get('max-width'), '85%')
  assert.equal(user.get('background'), 'var(--panel)')
  assert.equal(user.get('border'), '1px solid var(--line-strong)')
  const assistant = singleBlock(blocks, '.thread-turn.thread-assistant')
  assert.equal(assistant.get('align-self'), 'stretch')
  assert.equal(assistant.get('background'), 'var(--accent-wash)')
  assert.equal(assistant.get('border-left'), '3px solid var(--accent)')
  const label = singleBlock(blocks, '.thread-turn .rail-chat-speaker')
  assert.equal(label.get('display'), 'inline', '批注卡里标签与正文同一行，省高度')
})

/**
 * 第 118 轮 B-244：对话记录不能聚焦，键盘 / 读屏用户看完新消息后回看不了历史。
 *
 * `overflow-y:auto` 只给滚，不给 Tab 落点：本机 Edge 对**正在溢出**的滚动容器有原生
 * Tab 落点，但空态 / 未溢出时 `Shift+Tab` 落到页签（`.tmp/r118-b244-before.json` 的 S0：
 * `activeDesc=BUTTON#rail-tab-chat.is-active`），换浏览器或旧 WebView2 就没了。
 * 显式 `tabIndex={0}` 让 Tab 站数与内容多少无关。不写 `tabIndex={turns.length ? 0 : -1}`：
 * 流式中条数会变，Tab 站数跟着跳，读者按 Tab 会踩空。浏览器侧前后对照见
 * `.tmp/e2e-r118-b244.mjs` 与 `.tmp/r118-b244-{before,after}.json`。
 */
test('对话记录开标签：显式 tabIndex={0}，且不许给 -1 或按轮数条件化', () => {
  const source = readFileSync('src/components/RailChat.tsx', 'utf8')
  assert.equal(source.match(/className="rail-chat-log"/g)?.length, 1, 'className="rail-chat-log" 全文件必须恰 1 处')
  const tag = /<div\b[^>]*className="rail-chat-log"[^>]*>/.exec(source)?.[0]
  assert.ok(tag, 'RailChat.tsx 里找不到 .rail-chat-log 的开标签')
  assert.match(
    tag,
    /tabIndex=\{0\}/,
    '记录区要显式进 Tab 序：删掉这个属性，记录没溢出时键盘就落不进来（B-244 原形）',
  )
  assert.doesNotMatch(tag, /tabIndex=\{-1\}/, '不能给 -1：那等于把这个落点移出 Tab 序')
  assert.doesNotMatch(tag, /turns\.length/, 'Tab 落点不能随轮数变：流式中条数会变，Tab 站数跟着跳')
})

/**
 * 第 125 轮 A1：对话上下文跟选区/光标走（不再永远是正文开头 2000 字）。
 *
 * 夹具按计划写死块偏移（0 基）：p0 0–2,600（含「开头标记甲」）、p1 2,600–3,000、
 * p2 3,000–4,905（含「结尾标记乙」）。注意 2,600 属 p0（`context.ts:43-55` 的 `>=`/`<=`
 * 先命中 p0），所以光标位置逐条写死，不落在块边界上。
 */
const chatBlocks = (): Block[] => {
  const p0 = `开头标记甲${'甲'.repeat(2600 - '开头标记甲'.length)}`
  const p1 = '乙'.repeat(400)
  const p2 = `${'丙'.repeat(1905 - '结尾标记乙'.length)}结尾标记乙`
  return [
    { from: 0, to: 2600, text: p0 },
    { from: 2600, to: 3000, text: p1 },
    { from: 3000, to: 4905, text: p2 },
  ]
}

/** 静态门切片：按两个 prop/函数锚点取整段，不按行（prettier 换行不改结论） */
const between = (source: string, start: string, end: string): string => {
  const at = source.indexOf(start)
  assert.ok(at >= 0, `找不到锚点 ${start}`)
  const until = source.indexOf(end, at)
  assert.ok(until > at, `找不到锚点 ${end}`)
  return source.slice(at, until)
}

test('chatContextFor：选区优先，取所选块（含尾标记、不含头标记），长度超 1,500', () => {
  const context = chatContextFor(chatBlocks(), 3000, 4905)
  assert.ok(context.includes('结尾标记乙'), '选区落在末段：system 必须含末段的字')
  assert.ok(!context.includes('开头标记甲'), '选区优先：不能再把开头整段塞进去')
  // limit 默认 2,000（不是 buildContext 的 1,500）：漏传会正好 1,500 且 is 不 > 1,500
  assert.ok(context.length > 1500, `节选要吃到 2,000 上限附近，实际 ${context.length}`)
  assert.ok(context.length <= CHAT_CONTEXT_LIMIT, String(context.length))
  assert.ok(!context.endsWith('…'), '这段不超上限，不该被截断')
})

test('chatContextFor：光标在中间段，带出前后各一段（两段都非空）且长度超 1,500', () => {
  const context = chatContextFor(chatBlocks(), 2700, 2700)
  assert.ok(context.length > 1500, `段±1 要接近 2,000，实际 ${context.length}`)
  assert.ok(context.includes('乙'), '中间段本体要带上')
  assert.ok(context.includes('甲'), '光标段之前那段（before）必须非空')
  assert.ok(context.includes('丙'), '光标段之后那段（after）必须非空')
})

test('chatContextFor：光标在末段，长度超 1,500，且带出上一段', () => {
  const context = chatContextFor(chatBlocks(), 4100, 4100)
  assert.ok(context.includes('结尾标记乙'), '光标在末段：要含末段的字')
  assert.ok(!context.includes('开头标记甲'), '段±1 不是整篇：开头那 2,600 字不该进来')
  assert.ok(context.length > 1500, `末段本体 1,905 字要整段带上，实际 ${context.length}`)
  assert.ok(context.includes('乙'), '上一段（before）非空，不是从文首切')
})

test('chatContextFor：3,000 字跨两块的选区截到 CHAT_CONTEXT_LIMIT 并以省略号收尾', () => {
  const context = chatContextFor(chatBlocks(), 1, 3000)
  assert.equal(context.length, CHAT_CONTEXT_LIMIT, '超过上限要正好截到 2,000（buildContext 默认 1,500 会红）')
  assert.ok(context.endsWith('…'), '截断要留省略号')
})

/**
 * 默认路径（打开即问）与空文档：C-1 补的「开头切片」口径在这里断死。
 * 全文 = 块文本以 `\n\n` 连接（与 App 改前的拼法一致），`from<=1` 或光标落在第一块内都走它。
 */
test('chatContextFor：文首/第一块内取开头切片，空文档与全空白回空串', () => {
  const blocks = chatBlocks()
  const head = chatContextFor(blocks, 1, 1)
  assert.equal(head.length, CHAT_CONTEXT_LIMIT, '默认路径也要吃满 2,000 上限')
  assert.ok(head.endsWith('…'))
  assert.ok(head.includes('开头标记甲'), '开头切片要含文首那块的字')
  assert.ok(!head.includes('结尾标记乙'), '开头切片不含末段（默认路径本来就这样）')
  // 光标落在第一块内同样取开头：否则点一下第一段就从 2,000 掉到一二百字
  assert.equal(chatContextFor(blocks, 100, 100), head, '第一块内（非文首）也走开头切片')
  // 空文档 / 全空白：交给 buildChatMessages 走「还没有正文」那一支
  assert.equal(chatContextFor([], 1, 1), '')
  assert.equal(chatContextFor([{ from: 0, to: 10, text: '   \n' }], 3, 3), '')
})

/**
 * 接线静态门（C-1/C-2 的可自动化部分）：App 只传块与位置、不 import chatContextFor
 * （它在常驻懒 chunk 里，App 引进来会破坏体积口径）；MarginRail 的发送路径恰调 1 处。
 * 按 prop 段取，不按行：prettier 换行不改结论。HEAD 版 `getChatSource` 0 命中
 * （`git show HEAD:src/App.tsx` 的 `indexOf` 为 −1）。
 */
test('对话上下文的接线（静态门）：App 传选区+viewMode 守卫，RailChat 调 chatContextFor 恰 1 处', () => {
  const app = readFileSync('src/App.tsx', 'utf8')
  // 第 140 轮 A2：`getDiff` 已搬进 App 的全宽对比模式，App 里不再有 `getDiff=` 这个 prop 段，
  // 段尾锚点改用下一个仍在的 prop `getReviewWorkspace=`（断言本身不放宽）
  const prop = between(app, 'getChatSource=', 'getReviewWorkspace=')
  assert.ok(prop.includes(`viewMode === 'edit'`), '非编辑视图要把 from/to 压成文首')
  assert.ok(prop.includes('state.selection'), '要给的是编辑器当前选区/光标')
  assert.ok(prop.includes('readBlocks('), '块要现读，不能缓存')
  assert.equal(prop.match(/chatContextFor\(/g)?.length ?? 0, 0, 'App 不许调 chatContextFor（会把常驻 chunk 的代码拉进主包）')

  const rail = readFileSync('src/components/RailChat.tsx', 'utf8')
  const send = between(rail, 'const send = async', 'const generateNotes')
  assert.equal(send.match(/chatContextFor\(/g)?.length, 1, '发送路径必须恰 1 处拼上下文')
  assert.ok(send.includes('buildChatMessages(docText'), '拼出的节选要原样交给 buildChatMessages')
})

/**
 * 第 139 轮 B-229：对话页签拆成按开合加载的 lazy chunk。
 *
 * ① `chat.ts` 随组件走：MarginRail 0 命中、RailChat 恰 1 处静态引入（否则常驻 chunk 还不降）；
 * ② `#rail-panel-chat` 与 B-230 的焦点交接留在 MarginRail（面板拆出去也不能丢这两个接线点）；
 * ③ 首开挂载、之后 `hidden` 保 turns：`chatMounted` 一旦为真就不再回去。
 * 负向证据见 `docs/iteration/round-139/impl.md`。
 */
test('第 139 轮 B-229 接线（静态门）：chat.ts 随 RailChat 走，#rail-panel-chat 与 B-230 交接留原处', () => {
  const rail = readFileSync('src/components/MarginRail.tsx', 'utf8')
  const chat = readFileSync('src/components/RailChat.tsx', 'utf8')
  assert.equal(rail.match(/lib\/chat\.ts/g)?.length ?? 0, 0, 'MarginRail 不许再引 chat.ts：要随面板搬走')
  assert.equal(chat.match(/lib\/chat\.ts/g)?.length, 1, 'RailChat 要恰 1 处静态引入 chat.ts')
  assert.equal(rail.match(/id="rail-panel-chat"/g)?.length, 1, '#rail-panel-chat 仍要留原处（B-230 按 id 找它）')
  assert.equal(
    rail.match(/document\.getElementById\('rail-tab-notes'\)\?\.focus\(\)/g)?.length,
    1,
    'B-230 的焦点交接（生成批注后 rAF 聚焦批注页签）必须留原处',
  )
  assert.ok(rail.includes('const [chatMounted, setChatMounted] = useState(railTab === \'chat\')'), '首开 chat 才挂载')
  assert.ok(rail.includes('hidden={railTab !== \'chat\'}'), '之后保持挂载、用 hidden 保 turns')
  assert.ok(rail.includes('<RailChat'), '对话面板要以 <RailChat> 挂载')
})

import assert from 'node:assert/strict'
import test from 'node:test'

import { DEFAULT_USER_PROMPT } from './prompt.ts'
import { numberHeadings } from './headingNumbers.ts'
import { promptFingerprint, LEGACY_PROMPT_FINGERPRINT, LEGACY_PROMPT_FINGERPRINT_V2 } from './settings.ts'

// 第 26–34 轮的默认提示词（795 字，整段当 system 用）：从 `git show HEAD:src/lib/prompt.ts` 原样拷来。
// 测试文件不进 bundle，不占首屏。
const V2_DEFAULT_PROMPT = "你是 Sidelight 的批注员。作者在页边要的是判断，不是代笔。\n\n输入用 <前文> <选区> <后文> 标出。只批注 <选区>，前后文只用来判断意图。先判断作者想让读者明白什么、做什么，再按这个目标检查。判断依据：标题措辞、结构、数字与出处、人称、收尾要求；三处以上指向同一件事才算有把握，否则只写 meta。\n\n硬规则：\n- 至少一条指出论证、结构、证据或读者动作的问题；只改字词不算。\n- 最多 1 条 revision；其余用 evaluation。\n- 没有值得说的，只写 meta，不凑数。\n- note 写「判断 + 依据」，不写「建议优化」。\n- quote 逐字取自选区，8–25 字，不跨段、不跨换行、不跨图片或公式；同一 quote 只用一次，几条 quote 不重叠。\n- revision 必须带非空 replacement，只替换 quote 那一段；evaluation 不带 replacement。\n- 不编事实、不换语体、不加作者没下的结论。\n\n只输出 JSON Lines，一行一个对象，不要代码围栏、解释或空行。第一行只一条意图：\n{\"kind\":\"meta\",\"note\":\"我判断这段的意图是：……\"}\n之后 2–3 条批注，按原文先后：\n{\"kind\":\"evaluation\",\"quote\":\"原文逐字片段\",\"note\":\"判断 + 依据\"}\n{\"kind\":\"revision\",\"quote\":\"原文逐字片段\",\"note\":\"判断 + 依据\",\"replacement\":\"改后文字\"}\n\n全文模式在分段批注后追加一条不锚定的总评（不写正文）：\n{\"kind\":\"overall\",\"note\":\"全文最值得改的一处，80 字内\"}\n再给最多 2 条带 quote 的 evaluation，quote 必须能在全文里逐字找到。"

const KEY = 'sidelight.settings.v1'

const makeStorage = () => {
  const map = new Map<string, string>()
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => map.set(key, value),
    removeItem: (key: string) => map.delete(key),
    clear: () => map.clear(),
  }
}

const setup = async (stored: unknown) => {
  const storage = makeStorage()
  ;(globalThis as { localStorage?: unknown }).localStorage = storage
  if (stored !== undefined) storage.setItem(KEY, JSON.stringify(stored))
  const module = await import('./settings.ts')
  return { storage, ...module }
}

test('两个旧默认指纹形状正确，v2 常量确实对应 795 字旧默认', () => {
  assert.match(LEGACY_PROMPT_FINGERPRINT, /^\d+:[0-9a-f]+$/)
  assert.match(LEGACY_PROMPT_FINGERPRINT_V2, /^\d+:[0-9a-f]+$/)
  // 自证：抄错指纹会让老用户一直看到旧的 795 字整段文本，且格式规则被拼进 user 消息
  assert.equal(promptFingerprint(V2_DEFAULT_PROMPT), LEGACY_PROMPT_FINGERPRINT_V2)
  assert.equal(promptFingerprint(DEFAULT_USER_PROMPT) === LEGACY_PROMPT_FINGERPRINT_V2, false)
  assert.equal(promptFingerprint(DEFAULT_USER_PROMPT) === LEGACY_PROMPT_FINGERPRINT, false, '新默认不能撞 v1 指纹')
})

test('v2 旧默认升级成新默认，版本记 3', async () => {
  const { loadSettings } = await setup({ analysisPrompt: V2_DEFAULT_PROMPT, promptVersion: 2 })
  const next = loadSettings()
  assert.equal(next.userPrompt, DEFAULT_USER_PROMPT)
  assert.equal(next.promptVersion, 3)
})

test('自定义提示词原样保留，伪旧默认不被误升级', async () => {
  const custom = await setup({ analysisPrompt: '我的自定义', promptVersion: 2 })
  assert.equal(custom.loadSettings().userPrompt, '我的自定义')
  assert.equal(custom.loadSettings().promptVersion, 2)

  // 长度对、指纹不对的伪旧默认不能动
  const fake = 'x'.repeat(5967)
  const { loadSettings } = await setup({ analysisPrompt: fake })
  assert.equal(loadSettings().userPrompt, fake)
})

test('新键优先于旧键', async () => {
  const { loadSettings } = await setup({ userPrompt: '新自定义', analysisPrompt: '旧自定义' })
  assert.equal(loadSettings().userPrompt, '新自定义')
})

test('空值与缺键都回落默认，版本记 3', async () => {
  const blank = await setup({ userPrompt: '   ' })
  assert.equal(blank.loadSettings().userPrompt, DEFAULT_USER_PROMPT)
  assert.equal(blank.loadSettings().promptVersion, 3)

  const empty = await setup({})
  assert.equal(empty.loadSettings().userPrompt, DEFAULT_USER_PROMPT)
  assert.equal(empty.loadSettings().promptVersion, 3)
})

test('落盘只有新键，迁移后不再写旧键', async () => {
  const { storage, loadSettings, saveSettings } = await setup({ analysisPrompt: '我的自定义' })
  saveSettings(loadSettings())
  const saved = JSON.parse(storage.getItem(KEY) as string) as Record<string, unknown>
  assert.equal(saved.userPrompt, '我的自定义')
  assert.equal('analysisPrompt' in saved, false)
})

test('旧存档没有智能标点键时读出来是开，明确写 false 才关', async () => {
  const old = await setup({ autoSave: false })
  assert.equal(old.loadSettings().smartPunctuation, true)
  assert.equal(old.loadSettings().autoSave, false)

  const off = await setup({ smartPunctuation: false })
  assert.equal(off.loadSettings().smartPunctuation, false)
})

test('整页缩放：旧存档没有这个键读出来是 100，超出范围夹到 50–200', async () => {
  const old = await setup({ fontSize: 17 })
  assert.equal(old.loadSettings().pageZoom, 100)

  const big = await setup({ pageZoom: 320 })
  assert.equal(big.loadSettings().pageZoom, 200)

  const small = await setup({ pageZoom: 10 })
  assert.equal(small.loadSettings().pageZoom, 50)
})

test('clampPageZoom 与正文字号是两条独立的链', async () => {
  const { clampPageZoom, clampFontSize, DEFAULT_SETTINGS } = await setup({})
  assert.equal(DEFAULT_SETTINGS.pageZoom, 100)
  assert.equal(clampPageZoom(DEFAULT_SETTINGS.pageZoom + 10), 110)
  assert.equal(clampPageZoom(Number.NaN), 100)
  // 字号的上限 26 不能把整页缩放也压到 26
  assert.equal(clampFontSize(110), 26)
  assert.equal(clampPageZoom(110), 110)
})

/* ── `==高亮==` 默认开 + 旧存档一次性迁移（第 75 轮 B-158）────────────── */

test('inlineSyntax：没有存档时是开（第 75 轮起默认开）', async () => {
  const { loadSettings, DEFAULT_SETTINGS, SETTINGS_VERSION } = await setup(undefined)
  assert.equal(DEFAULT_SETTINGS.inlineSyntax, true)
  assert.equal(DEFAULT_SETTINGS.settingsVersion, SETTINGS_VERSION)
  assert.equal(loadSettings().inlineSyntax, true)
})

test('inlineSyntax：空存档 {} 也读成开', async () => {
  const { loadSettings } = await setup({})
  assert.equal(loadSettings().inlineSyntax, true)
})

test('inlineSyntax：旧存档的 false（无 settingsVersion）迁成开', async () => {
  // 第 55–74 轮的默认值是关：存下来的 false 不算用户选择
  const { loadSettings } = await setup({ inlineSyntax: false })
  assert.equal(loadSettings().inlineSyntax, true)
})

test('inlineSyntax：版本 >= 2 的 false 是显式关闭，原样保留', async () => {
  const v2 = await setup({ inlineSyntax: false, settingsVersion: 2 })
  assert.equal(v2.loadSettings().inlineSyntax, false)
  // 以后版本推到 3 也不能再把这批用户翻回开（critic P2-3）
  const v3 = await setup({ inlineSyntax: false, settingsVersion: 3 })
  assert.equal(v3.loadSettings().inlineSyntax, false)
})

test('saveSettings 恒写 settingsVersion：显式关掉的档保存后不回弹', async () => {
  const { storage, loadSettings, saveSettings } = await setup({ inlineSyntax: false, settingsVersion: 2 })
  const loaded = loadSettings()
  assert.equal(loaded.inlineSyntax, false)
  saveSettings(loaded)
  const saved = JSON.parse(storage.getItem(KEY) as string) as Record<string, unknown>
  assert.equal(saved.settingsVersion, 2)
  assert.equal(saved.inlineSyntax, false)
})

/* ── 自定义快捷键持久化（第 89 轮 B-107）────────────────────────────── */

test('keybindings：没有存档时读出来是 8 条默认键位', async () => {
  const { loadSettings, DEFAULT_SETTINGS } = await setup(undefined)
  const kb = loadSettings().keybindings
  assert.equal(Object.keys(kb).length, 8)
  assert.equal(kb.save, 'Ctrl+S')
  assert.equal(kb.quickOpen, 'Ctrl+P')
  assert.deepEqual(kb, DEFAULT_SETTINGS.keybindings)
})

test('keybindings：缺键保留默认，非法值回默认', async () => {
  const { loadSettings } = await setup({ keybindings: { save: 'Ctrl+Alt+W', find: 42 } })
  const kb = loadSettings().keybindings
  assert.equal(kb.save, 'Ctrl+Alt+W')
  assert.equal(kb.find, 'Ctrl+F', '数字不是键位 → 回默认')
  assert.equal(kb.quickOpen, 'Ctrl+P', '缺键 → 默认')
})

test('keybindings：未知 id 不落进设置，撞固定键回默认', async () => {
  const { loadSettings } = await setup({ keybindings: { save: 'Ctrl+H', nope: 'Ctrl+Alt+Q' } })
  const kb = loadSettings().keybindings
  assert.equal(kb.save, 'Ctrl+S', 'Ctrl+H 是固定的查找别名')
  assert.deepEqual(Object.keys(kb).sort(), Object.keys(loadSettings().keybindings).sort())
  assert.equal('nope' in kb, false)
})

test('keybindings：{save:"Ctrl+P"} 读回默认，quickOpen 保住 Ctrl+P', async () => {
  const { loadSettings } = await setup({ keybindings: { save: 'Ctrl+P' } })
  const kb = loadSettings().keybindings
  assert.equal(kb.save, 'Ctrl+S')
  assert.equal(kb.quickOpen, 'Ctrl+P')
})

test('keybindings：落盘带 keybindings，读回仍是同一份', async () => {
  const { storage, loadSettings, saveSettings } = await setup(undefined)
  const loaded = loadSettings()
  loaded.keybindings = { ...loaded.keybindings, save: 'Ctrl+Alt+W' }
  saveSettings(loaded)
  const saved = JSON.parse(storage.getItem(KEY) as string) as { keybindings: Record<string, string> }
  assert.equal(saved.keybindings.save, 'Ctrl+Alt+W')
  assert.equal(Object.keys(saved.keybindings).length, 8)
  // 再读一遍不回弹（版本仍是 2，不需要迁移）
  const again = await setup(saved)
  assert.equal(again.loadSettings().keybindings.save, 'Ctrl+Alt+W')
  assert.equal(again.loadSettings().settingsVersion, 2)
})

/* ── 左栏宽度持久化（第 146 轮 B1）────────────────────────────────── */

test('sidebarWidth：没有存档时是 218，不升 SETTINGS_VERSION', async () => {
  const { loadSettings, DEFAULT_SETTINGS, SETTINGS_VERSION, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH } = await setup(undefined)
  assert.equal(DEFAULT_SETTINGS.sidebarWidth, 218)
  assert.equal(loadSettings().sidebarWidth, 218)
  assert.equal(MIN_SIDEBAR_WIDTH, 200)
  assert.equal(MAX_SIDEBAR_WIDTH, 480)
  assert.equal(SETTINGS_VERSION, 2)
})

test('sidebarWidth：旧存档缺键读成 218，存过的宽度原样读回', async () => {
  const old = await setup({ fontSize: 17, settingsVersion: 2 })
  assert.equal(old.loadSettings().sidebarWidth, 218)
  const saved = await setup({ sidebarWidth: 320 })
  assert.equal(saved.loadSettings().sidebarWidth, 320)
})

test('sidebarWidth：越界夹进 200–480，非法值回 218', async () => {
  const { clampSidebarWidth, MIN_SIDEBAR_WIDTH, MAX_SIDEBAR_WIDTH } = await setup({})
  assert.equal(clampSidebarWidth(500), MAX_SIDEBAR_WIDTH)
  assert.equal(clampSidebarWidth(100), MIN_SIDEBAR_WIDTH)
  assert.equal(clampSidebarWidth(320), 320)
  assert.equal(clampSidebarWidth(Number.NaN), 218)
  const high = await setup({ sidebarWidth: 999 })
  assert.equal(high.loadSettings().sidebarWidth, 480)
  const low = await setup({ sidebarWidth: -20 })
  assert.equal(low.loadSettings().sidebarWidth, 200)
})

test('sidebarWidth：落盘后读回同一值，不影响整页缩放那两条链', async () => {
  const { storage, loadSettings, saveSettings } = await setup(undefined)
  const loaded = loadSettings()
  loaded.sidebarWidth = 300
  saveSettings(loaded)
  const saved = JSON.parse(storage.getItem(KEY) as string) as Record<string, unknown>
  assert.equal(saved.sidebarWidth, 300)
  assert.equal(saved.pageZoom, 100)
  assert.equal(loadSettings().sidebarWidth, 300)
})

/* ── issue #4 + 0.35.0 反馈②：标题级别显示 / 自动编号 / 六级模板（默认、迁移、校验） ── */

const DEFAULT_TEMPLATES = ['{1}', '{1}.{2}', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}']
const LEGACY_DEFAULT = '{1}.{2}.{3}.{4}.{5}.{6}'

test('标题设置：默认显示级别、不自动编号、六级默认模板；不升 SETTINGS_VERSION（仍 2）', async () => {
  const { loadSettings, DEFAULT_SETTINGS, SETTINGS_VERSION } = await setup(undefined)
  assert.equal(DEFAULT_SETTINGS.showHeadingLevels, true)
  assert.equal(DEFAULT_SETTINGS.headingNumbering, false)
  assert.deepEqual(DEFAULT_SETTINGS.headingNumberTemplates, DEFAULT_TEMPLATES)
  assert.equal('headingNumberTemplate' in DEFAULT_SETTINGS, false, '旧单条键不再是设置字段')
  const loaded = loadSettings()
  assert.equal(loaded.showHeadingLevels, true)
  assert.equal(loaded.headingNumbering, false)
  assert.deepEqual(loaded.headingNumberTemplates, DEFAULT_TEMPLATES)
  assert.equal(SETTINGS_VERSION, 2, '按 headingNumberTemplates 键是否存在迁移，不升设置版本')
  assert.equal(loaded.settingsVersion, 2)
  // loadSettings 返回的模板数组是独立副本：改它不会污染 DEFAULT_SETTINGS
  loaded.headingNumberTemplates[0] = '被改了{1}'
  assert.equal(DEFAULT_SETTINGS.headingNumberTemplates[0], '{1}')
})

test('标题设置：更老存档（两个模板键都没有）读成六级默认；明确保存的六级数组原样读回', async () => {
  const old = await setup({ fontSize: 17, settingsVersion: 2 })
  assert.equal(old.loadSettings().showHeadingLevels, true)
  assert.equal(old.loadSettings().headingNumbering, false)
  assert.deepEqual(old.loadSettings().headingNumberTemplates, DEFAULT_TEMPLATES)

  const custom = ['第{1}章', '第{1}.{2}节', '', '{1}.{2}.{3}.{4}', '  {1}、{2}、{3}、{4}、{5}  ', '{1}']
  const saved = await setup({
    showHeadingLevels: false,
    headingNumbering: true,
    headingNumberTemplates: custom,
    settingsVersion: 2,
  })
  const loaded = saved.loadSettings()
  assert.equal(loaded.showHeadingLevels, false, '显式关掉级别显示要保留')
  assert.equal(loaded.headingNumbering, true)
  assert.deepEqual(loaded.headingNumberTemplates, [
    '第{1}章',
    '第{1}.{2}节',
    '',
    '{1}.{2}.{3}.{4}',
    '{1}、{2}、{3}、{4}、{5}',
    '{1}',
  ])
  assert.equal(loaded.settingsVersion, 2)
})

test('旧单条模板迁移：旧默认 → 六级默认；自定义旧模板 → 复制到六级（保留旧行为）', async () => {
  // 0.32.3–0.35.0 的旧默认（没有 headingNumberTemplates 键）
  const fromOldDefault = await setup({ headingNumberTemplate: LEGACY_DEFAULT, headingNumbering: true, settingsVersion: 2 })
  assert.deepEqual(fromOldDefault.loadSettings().headingNumberTemplates, DEFAULT_TEMPLATES)
  assert.equal(fromOldDefault.loadSettings().headingNumbering, true)

  // 旧默认带首尾空白：同样识别为旧默认
  const spacedDefault = await setup({ headingNumberTemplate: `  ${LEGACY_DEFAULT}  ` })
  assert.deepEqual(spacedDefault.loadSettings().headingNumberTemplates, DEFAULT_TEMPLATES)

  // 自定义旧模板：复制到六级，输出与旧版「一条模板管所有级别」一致
  const custom = await setup({ headingNumberTemplate: '第{1}章', headingNumbering: true })
  const migrated = custom.loadSettings()
  assert.deepEqual(migrated.headingNumberTemplates, ['第{1}章', '第{1}章', '第{1}章', '第{1}章', '第{1}章', '第{1}章'])
  // 旧行为对照：旧版单模板「第{1}章」在 H1/H2/H2 上给 第1章 / 第1章 / 第1章；复制到六级后结果相同
  assert.deepEqual(numberHeadings([1, 2, 2], migrated.headingNumberTemplates), ['第1章', '第1章', '第1章'])

  const custom2 = await setup({ headingNumberTemplate: '  {1}-{2}  ' })
  const migrated2 = custom2.loadSettings()
  assert.deepEqual(migrated2.headingNumberTemplates, ['{1}-{2}', '{1}-{2}', '{1}-{2}', '{1}-{2}', '{1}-{2}', '{1}-{2}'])
  // 旧行为在 H3+ 上：旧版单模板 '{1}-{2}' 没有 {3}，H3 只取 {1}、{2}（H1=1、H2=1）给 1-1；
  // 复制到六级后 H3/H4 用同一模板也仍是 1-1，与旧版输出一致
  assert.deepEqual(numberHeadings([1, 2, 3], migrated2.headingNumberTemplates), ['1', '1-1', '1-1'])
  assert.deepEqual(numberHeadings([1, 2, 3, 4], migrated2.headingNumberTemplates), ['1', '1-1', '1-1', '1-1'])
})

test('旧单条模板迁移：旧逻辑会回退成旧默认的空 / 非法值 → 六级默认；新键存在时优先于旧键', async () => {
  for (const bad of ['', '   ', '{0}', '{7}', '{a}', '{}', '{{1}}', '{1', '第章', 'x'.repeat(41), 42, null, { t: 1 }]) {
    const mod = await setup({ headingNumberTemplate: bad, settingsVersion: 2 })
    assert.deepEqual(mod.loadSettings().headingNumberTemplates, DEFAULT_TEMPLATES, `旧模板 ${JSON.stringify(bad)} 应迁成六级默认`)
  }
  const trimmed = await setup({ headingNumberTemplate: '  （{1}）  ' })
  assert.deepEqual(trimmed.loadSettings().headingNumberTemplates, ['（{1}）', '（{1}）', '（{1}）', '（{1}）', '（{1}）', '（{1}）'])

  // 新键（六级数组）存在：逐级归一；旧键不再参与
  const both = await setup({
    headingNumberTemplates: ['第{1}章', '第{1}.{2}节', '', '{bad', '{1}.{2}', '{1}.{2}.{3}.{4}.{5}.{6}'],
    headingNumberTemplate: '旧键{1}',
  })
  assert.deepEqual(both.loadSettings().headingNumberTemplates, [
    '第{1}章',
    '第{1}.{2}节',
    '',
    '{1}.{2}.{3}.{4}',
    '{1}.{2}',
    '{1}.{2}.{3}.{4}.{5}.{6}',
  ])
})

test('六级数组存档：空串保留（该级不显示），非法项只回退该级默认，短数组 / 坏类型不崩', async () => {
  // 空串 / 全空白是合法值，不能回退默认；非法项回退该级默认，不牵连其它级
  const mixed = await setup({ headingNumberTemplates: ['', '   ', '{7}', '普通文字', 'x'.repeat(41), '第{6}节'] })
  assert.deepEqual(mixed.loadSettings().headingNumberTemplates, ['', '', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '第{6}节'])
  // 短数组：缺的级补默认
  const short = await setup({ headingNumberTemplates: ['第{1}章', '第{1}.{2}节'] })
  assert.deepEqual(short.loadSettings().headingNumberTemplates, ['第{1}章', '第{1}.{2}节', '{1}.{2}.{3}', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'])
  // 非数组（也不是旧键）：回退六级默认，不崩
  for (const bad of ['第{1}章', 42, { 1: '第{1}章' }, null]) {
    const mod = await setup({ headingNumberTemplates: bad })
    assert.deepEqual(mod.loadSettings().headingNumberTemplates, DEFAULT_TEMPLATES)
  }
})

test('标题设置：编号开关只认布尔 true；非真值不算打开（序列化/旧档脏值不误开）', async () => {
  for (const dirty of ['true', 1, {}, null]) {
    const mod = await setup({ headingNumbering: dirty })
    assert.equal(mod.loadSettings().headingNumbering, false, `headingNumbering=${JSON.stringify(dirty)} 不能当真`)
  }
  // 缺键 / 非 false 的级别显示都按开处理，只有显式 false 才关
  for (const value of [undefined, true, 'false', 0, null]) {
    const mod = await setup(value === undefined ? {} : { showHeadingLevels: value })
    assert.equal(mod.loadSettings().showHeadingLevels, true, `showHeadingLevels=${JSON.stringify(value)} 应读成开`)
  }
})

test('标题设置：落盘写 headingNumberTemplates（旧键不再写），读回同一份，SETTINGS_VERSION 仍为 2', async () => {
  const { storage, loadSettings, saveSettings } = await setup({ headingNumberTemplate: '旧{1}', headingNumbering: true })
  const loaded = loadSettings()
  loaded.showHeadingLevels = false
  loaded.headingNumbering = true
  loaded.headingNumberTemplates = ['第{1}章', '第{1}.{2}节', '', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}']
  saveSettings(loaded)
  const saved = JSON.parse(storage.getItem(KEY) as string) as Record<string, unknown>
  assert.equal(saved.settingsVersion, 2)
  assert.equal(saved.showHeadingLevels, false)
  assert.equal(saved.headingNumbering, true)
  assert.deepEqual(saved.headingNumberTemplates, ['第{1}章', '第{1}.{2}节', '', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'])
  assert.equal('headingNumberTemplate' in saved, false, '落盘只留新键，不再写旧单条模板')

  const again = await setup(saved)
  const read = again.loadSettings()
  assert.equal(read.showHeadingLevels, false)
  assert.equal(read.headingNumbering, true)
  assert.deepEqual(read.headingNumberTemplates, ['第{1}章', '第{1}.{2}节', '', '{1}.{2}.{3}.{4}', '{1}.{2}.{3}.{4}.{5}', '{1}.{2}.{3}.{4}.{5}.{6}'])
  assert.equal(read.settingsVersion, 2)
  // 不影响既有设置链
  assert.equal(read.pageZoom, 100)
  assert.equal(read.sidebarWidth, 218)
})

/* ── 自定义中文字体 / 英文字体 / 代码字体 ───────────────────────────── */

test('字体设置：三项默认都是空串，不升 SETTINGS_VERSION', async () => {
  const { DEFAULT_SETTINGS, SETTINGS_VERSION, loadSettings } = await setup(undefined)
  assert.equal(DEFAULT_SETTINGS.chineseFont, '')
  assert.equal(DEFAULT_SETTINGS.latinFont, '')
  assert.equal(DEFAULT_SETTINGS.codeFont, '')
  const loaded = loadSettings()
  assert.equal(loaded.chineseFont, '')
  assert.equal(loaded.latinFont, '')
  assert.equal(loaded.codeFont, '')
  assert.equal(SETTINGS_VERSION, 2)
})

test('字体设置：旧存档缺键读空；第一版 readingFont 迁成中文字体', async () => {
  const old = await setup({ fontSize: 17, settingsVersion: 2 })
  const loaded = old.loadSettings()
  assert.equal(loaded.chineseFont, '')
  assert.equal(loaded.latinFont, '')
  assert.equal(loaded.codeFont, '')
  assert.equal(loaded.settingsVersion, 2)

  const legacy = await setup({ readingFont: 'STZhongsong' })
  const migrated = legacy.loadSettings()
  assert.equal(migrated.chineseFont, 'STZhongsong')
  assert.equal(migrated.latinFont, '')
  assert.equal(migrated.codeFont, '')
  assert.equal('readingFont' in migrated, false, '旧字段不再进入当前设置形状')

  const explicit = await setup({ readingFont: 'STZhongsong', chineseFont: '  Noto   Serif SC  ' })
  assert.equal(explicit.loadSettings().chineseFont, 'Noto Serif SC', '新的中文字体优先于旧字段')
})

test('字体设置：三项自定义字体落盘后读回保留，读取时把连续空白归一', async () => {
  const { storage, loadSettings, saveSettings } = await setup(undefined)
  const loaded = loadSettings()
  loaded.chineseFont = 'LXGW WenKai'
  loaded.latinFont = 'Roboto Slab'
  loaded.codeFont = 'JetBrains Mono'
  saveSettings(loaded)
  const saved = JSON.parse(storage.getItem(KEY) as string) as Record<string, unknown>
  assert.equal(saved.chineseFont, 'LXGW WenKai')
  assert.equal(saved.latinFont, 'Roboto Slab')
  assert.equal(saved.codeFont, 'JetBrains Mono')
  assert.equal('readingFont' in saved, false)
  assert.equal(saved.settingsVersion, 2)
  assert.equal(loadSettings().chineseFont, 'LXGW WenKai')
  assert.equal(loadSettings().latinFont, 'Roboto Slab')
  assert.equal(loadSettings().codeFont, 'JetBrains Mono')

  storage.setItem(KEY, JSON.stringify({ ...saved, chineseFont: '  霞鹜   文楷  ', latinFont: '  Georgia   Serif ', codeFont: '  Fira   Code ' }))
  const spaced = loadSettings()
  assert.equal(spaced.chineseFont, '霞鹜 文楷')
  assert.equal(spaced.latinFont, 'Georgia Serif')
  assert.equal(spaced.codeFont, 'Fira Code')
})

test('字体设置：非法值（含尖括号、控制字符、超长、非字符串）逐项读成空串', async () => {
  const badValues: unknown[] = [
    '</style><script>alert(1)</script>',
    'Noto < Sans',
    'Noto > Sans',
    'Bad\nFont',
    'Bad\tFont',
    42,
    null,
    'x'.repeat(121),
  ]
  for (const bad of badValues) {
    const { loadSettings } = await setup({ chineseFont: bad, latinFont: bad, codeFont: bad })
    const loaded = loadSettings()
    assert.equal(loaded.chineseFont, '', `chineseFont=${JSON.stringify(bad)} 应读成空串`)
    assert.equal(loaded.latinFont, '', `latinFont=${JSON.stringify(bad)} 应读成空串`)
    assert.equal(loaded.codeFont, '', `codeFont=${JSON.stringify(bad)} 应读成空串`)
  }
  const valid = await setup({ chineseFont: '  Noto   Serif SC  ', latinFont: '  Georgia  ', codeFont: '  Consolas  ' })
  const loaded = valid.loadSettings()
  assert.equal(loaded.chineseFont, 'Noto Serif SC')
  assert.equal(loaded.latinFont, 'Georgia')
  assert.equal(loaded.codeFont, 'Consolas')
  assert.equal(loaded.settingsVersion, 2)
})

// issue #4「看不了标题的层级」E2E：H1–H6 标记、编号开关、模板、实时更新、预览/导出、窄窗/主题/打印、显式写入命令。
// 用法：先起 dev（npx vite --port 5191 --strictPort），再 node .tmp/e2e-issue4.mjs
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const URL = 'http://localhost:5191/'
const SHOT_DIR = 'shots/issue-4'
mkdirSync(SHOT_DIR, { recursive: true })

const state = JSON.parse(readFileSync(join(process.env.LOCALAPPDATA, 'ego-lite-linux', 'browser.json'), 'utf8'))
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${state.port}`, { timeout: 20000 })
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await ctx.newPage()
const pageErrors = []
page.on('pageerror', (e) => pageErrors.push(`pageerror:${String(e).slice(0, 300)}`))
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('favicon')) pageErrors.push(`console:${m.text().slice(0, 240)}`)
})

const results = []
const check = (label, ok, extra) => {
  results.push({ label, ok: Boolean(ok), extra })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}${extra !== undefined ? ' :: ' + JSON.stringify(extra).slice(0, 600) : ''}`)
}
const wait = (ms) => page.waitForTimeout(ms)
const viewport = async (width, height) => {
  await page.setViewportSize({ width, height })
  await wait(350)
}
const ED = '.ProseMirror:not(.preview-pane)'
const SETTINGS_KEY = 'sidelight.settings.v1'
const DEFAULT_TEMPLATE = '{1}.{2}.{3}.{4}.{5}.{6}'

const FRAME = [
  '# 第一章 开头',
  '',
  '[TOC]',
  '',
  '这是正文，含 `# 行内不是标题`。',
  '',
  '```js',
  '// # 代码块里的井号不是标题',
  'const x = 1',
  '```',
  '',
  '## 第一节',
  '',
  '### 细节甲',
  '',
  '#### 第四级',
  '',
  '##### 第五级',
  '',
  '###### 第六级',
  '',
  '## 第二节',
  '',
  '### 细节乙',
  '',
  '# 第二章 结尾',
  '',
  '## 2.1 已手工带号的节',
  '',
  '| 列一 | 列二 |',
  '| --- | --- |',
  '| # 表格里不是标题 | 值 |',
  '',
  '结尾段落。',
].join('\n')

const SKIP = ['# 一', '', '### 跳级', '', '### 再跳', '', '# 二', '', '## 二一', '', '正文'].join('\n')

const DEFAULT_NUMBERS = ['1', '1.1', '1.1.1', '1.1.1.1', '1.1.1.1.1', '1.1.1.1.1.1', '1.2', '1.2.1', '2', '2.1']
const DEFAULT_LEVELS = ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'H2', 'H3', 'H1', 'H2']

const headingLines = (md) => md.split('\n').filter((line) => /^#{1,6} /.test(line))

/* ---------- 通用动作 ---------- */
const openFileMenu = async () => {
  await page.locator('.file-menu-trigger').click()
  await wait(220)
}
const openSettings = async () => {
  await openFileMenu()
  await page.locator('.file-menu [role="menuitem"]', { hasText: '设置' }).click()
  await page.waitForSelector('.dialog[role="dialog"]', { timeout: 8000 })
  await wait(350)
}
const headingGroup = () => page.locator('.dialog details.settings-group', { hasText: '标题与编号' })
const openHeadingGroup = async () => {
  const group = headingGroup()
  const isOpen = await group.evaluate((el) => el.hasAttribute('open'))
  if (!isOpen) await group.locator('summary').click()
  await wait(150)
}
const saveSettings = async () => {
  await page.locator('.dialog .dialog-actions button.primary').click()
  await page.waitForFunction(() => !document.querySelector('.dialog[role="dialog"]'), null, { timeout: 8000 })
  await wait(450)
}
const readStoredSettings = () => page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null'), SETTINGS_KEY)

const marksInfo = () =>
  page.evaluate(() => {
    const ed = document.querySelector('.ProseMirror:not(.preview-pane)')
    const heads = [...ed.querySelectorAll('h1,h2,h3,h4,h5,h6')]
    const marks = [...ed.querySelectorAll('.sl-heading-mark')]
    return {
      headingCount: heads.length,
      marks: marks.map((m) => ({
        level: m.dataset.level,
        levelText: m.querySelector('.sl-heading-level')?.textContent ?? '',
        number: m.querySelector('.sl-hnumber')?.textContent ?? '',
        ce: m.getAttribute('contenteditable'),
        aria: m.getAttribute('aria-hidden'),
        levelDisplay: m.querySelector('.sl-heading-level') ? getComputedStyle(m.querySelector('.sl-heading-level')).display : null,
        numberDisplay: m.querySelector('.sl-hnumber') ? getComputedStyle(m.querySelector('.sl-hnumber')).display : null,
      })),
      headingTags: heads.map((h) => h.tagName),
      headingTexts: heads.map((h) => h.innerText.replace(/\s+/g, ' ').trim()),
      levelFontSizes: heads.slice(0, 6).map((h) => getComputedStyle(h).fontSize),
      pads: [...new Set(heads.map((h) => getComputedStyle(h).paddingLeft))],
      wrongMarksInCodeOrTable: ed.querySelectorAll('pre .sl-heading-mark, code .sl-heading-mark, table .sl-heading-mark, pre .sl-hnumber, table .sl-hnumber').length,
      inCodeBlockCount: [...ed.querySelectorAll('pre')].filter((pre) => pre.textContent.includes('# 代码块里的井号不是标题')).length,
      inlineCodeText: [...ed.querySelectorAll('code')].map((c) => c.textContent).filter((t) => t.includes('# 行内不是标题')).length,
      tableHasText: [...ed.querySelectorAll('table td, table th')].some((c) => c.textContent.includes('# 表格里不是标题')),
    }
  })

const loadViaSource = async (md) => {
  await page.keyboard.press('Control+/')
  await page.waitForSelector('textarea.source-editor', { state: 'visible', timeout: 8000 })
  await page.locator('textarea.source-editor').fill(md)
  await wait(160)
  await page.keyboard.press('Control+/')
  await page.waitForFunction(() => !document.querySelector('textarea.source-editor'), null, { timeout: 20000 })
  await page.waitForSelector(ED, { state: 'visible', timeout: 8000 })
  await wait(1000)
}

const readEditorMarkdown = async () => {
  await page.keyboard.press('Control+/')
  await page.waitForSelector('textarea.source-editor', { state: 'visible', timeout: 8000 })
  const text = await page.locator('textarea.source-editor').inputValue()
  await page.keyboard.press('Control+/')
  await page.waitForFunction(() => !document.querySelector('textarea.source-editor'), null, { timeout: 20000 })
  await page.waitForSelector(ED, { state: 'visible', timeout: 8000 })
  await wait(650)
  return text
}

const setCheckbox = async (labelText, checked) => {
  const box = headingGroup().locator('label.field-check', { hasText: labelText }).locator('input')
  if ((await box.isChecked()) !== checked) await box.click()
}
const fillTemplate = async (value) => {
  const input = headingGroup().locator('input[aria-describedby="heading-template-hint"]')
  await input.fill(value)
  await wait(100)
}
const setTheme = async (theme) => {
  // 通过设置面板切主题（与用户路径一致；只点选 + 保存）
  await openSettings()
  await page.locator('.dialog .theme-options [role="radio"]', { hasText: theme }).click()
  await wait(200)
  await saveSettings()
}
const calm = async () => {
  // 把光标放到正文段落（收起选中气泡与 [TOC] 标记的露出态），并把阅读位置滚回顶部，便于截图
  // 点一个离 [TOC] 段落不挨着的标题：目录标记段收起，也不出现选中气泡
  await page.locator('.ProseMirror:not(.preview-pane) h2', { hasText: '第二节' }).first().click()
  await wait(300)
  await page.evaluate(() => { const s = document.querySelector('.doc-scroll'); if (s) s.scrollTop = 0 })
  await wait(200)
}

const EXPECTED_WRITTEN = [
  '# 1 第一章 开头',
  '## 1.1 第一节',
  '### 1.1.1 细节甲',
  '#### 1.1.1.1 第四级',
  '##### 1.1.1.1.1 第五级',
  '###### 1.1.1.1.1.1 第六级',
  '## 1.2 第二节',
  '### 1.2.1 细节乙',
  '# 2 第二章 结尾',
  '## 2.1 已手工带号的节',
]
const FRAME_HEADING_LINES = [
  '# 第一章 开头',
  '## 第一节',
  '### 细节甲',
  '#### 第四级',
  '##### 第五级',
  '###### 第六级',
  '## 第二节',
  '### 细节乙',
  '# 第二章 结尾',
  '## 2.1 已手工带号的节',
]

try {
  /* ---------- 0. 干净开局 + 载入夹具 ---------- */
  await viewport(1440, 900)
  await page.goto(URL, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector(ED, { timeout: 20000 })
  await page.evaluate(async () => {
    try { localStorage.clear(); sessionStorage.clear() } catch {}
    try { for (const db of await indexedDB.databases()) indexedDB.deleteDatabase(db.name) } catch {}
  })
  await page.reload({ waitUntil: 'domcontentloaded' })
  await page.waitForSelector(ED, { timeout: 20000 })
  await wait(700)
  await loadViaSource(FRAME)

  /* ---------- 1. 默认：H1–H6 级别标记，编号关 ---------- */
  let info = await marksInfo()
  check('夹具载入：10 个标题（H1–H6 都有）', info.headingCount === 10, info.headingTags)
  check('默认挂 10 枚装饰标记，且只在标题上', info.marks.length === 10)
  check('每枚标记显示对应 H1–H6', JSON.stringify(info.marks.map((m) => m.levelText)) === JSON.stringify(DEFAULT_LEVELS), info.marks.map((m) => m.levelText))
  check('默认不显示编号（编号关）', info.marks.every((m) => m.number === ''))
  check('装饰 DOM contenteditable=false + aria-hidden=true（不成为正文可编辑文本）', info.marks.every((m) => m.ce === 'false' && m.aria === 'true'))
  check('代码块 / 行内代码 / 表格里的 # 不误标', info.wrongMarksInCodeOrTable === 0 && info.inCodeBlockCount === 1 && info.inlineCodeText === 1 && info.tableHasText === true, { wrong: info.wrongMarksInCodeOrTable, code: info.inCodeBlockCount, inline: info.inlineCodeText, table: info.tableHasText })
  // h5 / h6 沿用改前 UA 默认（h1–h4 有自有规则），本轮不改标题样式
  check('标题保留原有字号阶梯（h1 31.45 / h2 22.44 / h3 18.7 / h4 18.36 / h5 14.11 / h6 11.39）', JSON.stringify(info.levelFontSizes) === JSON.stringify(['31.45px', '22.44px', '18.7px', '18.36px', '14.11px', '11.39px']), info.levelFontSizes)
  check('级别显示时标题留出 46.4px 缩进槽', info.pads.length === 1 && info.pads[0] === '46.4px', info.pads)
  check('默认级别标记可见', info.marks.every((m) => m.levelDisplay !== 'none'))

  const geom = await page.evaluate(() => {
    const ed = document.querySelector('.ProseMirror:not(.preview-pane)')
    const h1 = ed.querySelector('h1')
    const badge = h1.querySelector('.sl-heading-level')
    const mark = h1.querySelector('.sl-heading-mark')
    const col = document.querySelector('.doc-column')
    const r = (el) => el.getBoundingClientRect().toJSON()
    const scroll = document.querySelector('.doc-scroll')
    return {
      h1: r(h1), badge: r(badge), mark: r(mark), col: r(col),
      pad: parseFloat(getComputedStyle(h1).paddingLeft),
      badgeColor: getComputedStyle(badge).color,
      badgeBg: getComputedStyle(badge).backgroundColor,
      badgeFont: getComputedStyle(badge).fontSize,
      scrollOverflow: scroll.scrollWidth - scroll.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      badgeUserSelect: getComputedStyle(mark).userSelect,
      markPointerEvents: getComputedStyle(mark).pointerEvents,
    }
  })
  check('标记放在标题左侧缩进槽里，不压正文、不出列', geom.badge.left >= geom.h1.left - 0.5 && geom.badge.right + 4 <= geom.h1.left + geom.pad && geom.badge.right <= geom.mark.right + 0.5, { badge: [Math.round(geom.badge.left), Math.round(geom.badge.right)], h1Left: Math.round(geom.h1.left), pad: geom.pad })
  check('标记不造成横向溢出（1440）', geom.scrollOverflow <= 1 && geom.docOverflow <= 1, { scrollOverflow: geom.scrollOverflow, docOverflow: geom.docOverflow })
  check('标记 user-select:none + pointer-events:none', geom.badgeUserSelect === 'none' && geom.markPointerEvents === 'none')
  check('级别药丸有可见配色与字号', geom.badgeColor !== 'rgb(0, 0, 0)' && geom.badgeBg !== 'rgba(0, 0, 0, 0)' && geom.badgeFont === '12px', { color: geom.badgeColor, bg: geom.badgeBg, font: geom.badgeFont })

  let md = await readEditorMarkdown()
  check('默认状态：源码模式文本不含标记 / 编号，标题行逐字等于输入', JSON.stringify(headingLines(md)) === JSON.stringify(FRAME_HEADING_LINES), headingLines(md))
  check('源码模式里编辑块隐藏（.source-hidden）', await page.evaluate(() => !document.querySelector('.source-editor') && !!document.querySelector('.ProseMirror:not(.preview-pane)')))

  // 复制：选中第一个标题的文字（不含装饰）
  await page.evaluate(() => {
    window.__copied = null
    if (!window.__copyListener) {
      window.__copyListener = true
      document.addEventListener('copy', (event) => {
        window.__copied = event.clipboardData?.getData('text/plain') ?? ''
      })
    }
  })
  await page.locator('.ProseMirror:not(.preview-pane) h1').first().click()
  await wait(220)
  await page.keyboard.press('Home')
  await page.keyboard.press('Shift+End')
  await wait(120)
  await page.keyboard.press('Control+c')
  await wait(250)
  const copied = await page.evaluate(() => window.__copied)
  check('复制标题文字不含 H1 标记 / 编号', copied === '第一章 开头', copied)

  /* ---------- 2. 设置面板：默认值、非法模板、持久化、Esc ---------- */
  await openSettings()
  await openHeadingGroup()
  const group = headingGroup()
  const levelsBox = group.locator('label.field-check', { hasText: 'H1–H6' }).locator('input')
  const numberBox = group.locator('label.field-check', { hasText: '标题自动编号' }).locator('input')
  const tplInput = group.locator('input[aria-describedby="heading-template-hint"]')
  check('设置：级别显示默认勾选', (await levelsBox.isChecked()) === true)
  check('设置：自动编号默认不勾选', (await numberBox.isChecked()) === false)
  check('设置：模板默认值 + maxlength=40', (await tplInput.inputValue()) === DEFAULT_TEMPLATE && (await tplInput.getAttribute('maxlength')) === '40')
  const hintDefault = await page.locator('#heading-template-hint').innerText()
  check('设置：模板有说明文字（占位符 / 上限）', hintDefault.includes('{1}–{6}') && hintDefault.includes('40'), hintDefault.slice(0, 80))

  await tplInput.fill('{7}')
  check('非法模板实时提示 + aria-invalid', (await tplInput.getAttribute('aria-invalid')) === 'true' && (await page.locator('#heading-template-hint').innerText()).includes('模板不合法'))
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.querySelector('.dialog[role="dialog"]'), null, { timeout: 5000 })
  await wait(250)
  check('Esc 关闭设置面板（现有键盘行为不变）', (await page.locator('.dialog[role="dialog"]').count()) === 0)

  await openSettings()
  await openHeadingGroup()
  check('取消后重开：模板仍是原值（草稿不落盘）', (await headingGroup().locator('input[aria-describedby="heading-template-hint"]').inputValue()) === DEFAULT_TEMPLATE)
  await fillTemplate('{7}')
  await saveSettings()
  let stored = await readStoredSettings()
  check('保存非法模板 → 回退默认模板并落盘；编号仍关；版本仍 2', stored.headingNumberTemplate === DEFAULT_TEMPLATE && stored.headingNumbering === false && stored.showHeadingLevels === true && stored.settingsVersion === 2, { tpl: stored.headingNumberTemplate, numbering: stored.headingNumbering, ver: stored.settingsVersion })

  // 开启编号 + 自定义模板
  await openSettings()
  await openHeadingGroup()
  await setCheckbox('标题自动编号', true)
  await fillTemplate('{1}-{2}')
  await saveSettings()
  stored = await readStoredSettings()
  check('保存自定义模板 {1}-{2} 与编号开', stored.headingNumberTemplate === '{1}-{2}' && stored.headingNumbering === true && stored.settingsVersion === 2)
  info = await marksInfo()
  check('自定义模板 {1}-{2}：只有两级占位符，H3 以上也只有两段（模板控制展开级数）', JSON.stringify(info.marks.map((m) => m.number)) === JSON.stringify(['1', '1-1', '1-1', '1-1', '1-1', '1-1', '1-2', '1-2', '2', '2-1']), info.marks.map((m) => m.number))
  check('编号开时级别标记仍在（H1–H6）', JSON.stringify(info.marks.map((m) => m.levelText)) === JSON.stringify(DEFAULT_LEVELS))

  // 回到默认模板 + 编号开
  await openSettings()
  await openHeadingGroup()
  await fillTemplate(DEFAULT_TEMPLATE)
  await saveSettings()
  info = await marksInfo()
  check('默认模板 + 编号开：1、1.1、1.1.1、…、2.1', JSON.stringify(info.marks.map((m) => m.number)) === JSON.stringify(DEFAULT_NUMBERS), info.marks.map((m) => m.number))
  check('编号在每枚标记的行内 span 里可见', info.marks.every((m) => m.numberDisplay !== 'none' && m.numberDisplay !== undefined))
  await calm()
  await page.screenshot({ path: `${SHOT_DIR}/1440-light-numbering.png` })
  md = await readEditorMarkdown()
  check('编号开着时源码 /  Markdown 仍没有编号与标记', JSON.stringify(headingLines(md)) === JSON.stringify(FRAME_HEADING_LINES), headingLines(md))

  // 级别显示开关：关掉后 H 药丸与缩进槽消失、编号保留；重新打开恢复
  await openSettings()
  await openHeadingGroup()
  await setCheckbox('H1–H6', false)
  await saveSettings()
  info = await marksInfo()
  check('关闭级别显示：H 药丸消失、缩进槽归零，编号仍在', info.marks.every((m) => m.levelDisplay === null) && info.pads.length === 1 && info.pads[0] === '0px' && JSON.stringify(info.marks.map((m) => m.number)) === JSON.stringify(DEFAULT_NUMBERS), { pads: info.pads, levels: info.marks.map((m) => m.levelDisplay), numbers: info.marks.map((m) => m.number) })
  await openSettings()
  await openHeadingGroup()
  await setCheckbox('H1–H6', true)
  await saveSettings()
  info = await marksInfo()
  check('重新打开级别显示：H1–H6 药丸与缩进槽恢复', JSON.stringify(info.marks.map((m) => m.levelText)) === JSON.stringify(DEFAULT_LEVELS) && info.pads[0] === '46.4px' && JSON.stringify(info.marks.map((m) => m.number)) === JSON.stringify(DEFAULT_NUMBERS), { pads: info.pads })

  /* ---------- 3. 实时更新：标题内改字 / 改级别 / 插入标题 / 撤销 ---------- */
  const h3 = page.locator('.ProseMirror:not(.preview-pane) h3', { hasText: '细节甲' }).first()
  await h3.click({ position: { x: 80, y: 14 } })
  await wait(220)
  await page.keyboard.press('End')
  await page.keyboard.type('改')
  await wait(350)
  info = await marksInfo()
  const afterTypeMd = await readEditorMarkdown()
  check('标题内改字：文字改了，编号不变（实时）', afterTypeMd.includes('### 细节甲改') && JSON.stringify((await marksInfo()).marks.map((m) => m.number)) === JSON.stringify(DEFAULT_NUMBERS), headingLines(afterTypeMd).slice(0, 4))
  await page.keyboard.press('Control+z')
  await wait(400)
  check('撤销标题内改字：恢复原文', (await readEditorMarkdown()).includes('### 细节甲\n') || (await readEditorMarkdown()).includes('### 细节甲'))

  // 改级别 Ctrl+2（H3 → H2）
  await page.locator('.ProseMirror:not(.preview-pane) h3', { hasText: '细节甲' }).first().click({ position: { x: 80, y: 14 } })
  await wait(220)
  await page.keyboard.press('Control+2')
  await wait(450)
  info = await marksInfo()
  const afterLevel = ['1', '1.1', '1.2', '1.2.1', '1.2.1.1', '1.2.1.1.1', '1.3', '1.3.1', '2', '2.1']
  check('改级别 H3→H2：立即重算编号并更新 H 标记', info.headingTags[2] === 'H2' && JSON.stringify(info.marks.map((m) => m.number)) === JSON.stringify(afterLevel) && info.marks[2].levelText === 'H2', { tags: info.headingTags.slice(0, 4), numbers: info.marks.map((m) => m.number) })
  await page.keyboard.press('Control+z')
  await wait(500)
  info = await marksInfo()
  check('撤销改级别：回到 H3 与默认编号', info.headingTags[2] === 'H3' && JSON.stringify(info.marks.map((m) => m.number)) === JSON.stringify(DEFAULT_NUMBERS), { tag: info.headingTags[2], numbers: info.marks.map((m) => m.number) })

  // 文末追加段落里输入 `# 新章 ` → 新 H1；编号应重算为 3
  await page.locator('.ProseMirror:not(.preview-pane)').click({ position: { x: 420, y: 760 } }).catch(() => {})
  await page.locator('.ProseMirror:not(.preview-pane) p', { hasText: '结尾段落。' }).click()
  await wait(220)
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await page.keyboard.type('# 新章 ')
  await wait(500)
  info = await marksInfo()
  check('插入标题：新 H1 出现、后续编号实时重算', info.headingCount === 11 && info.marks[10]?.levelText === 'H1' && info.marks[10]?.number === '3', { count: info.headingCount, last: info.marks[10] })
  let undone = false
  for (let i = 0; i < 4; i += 1) {
    await page.keyboard.press('Control+z')
    await wait(450)
    const now = await marksInfo()
    if (now.headingCount === 10 && JSON.stringify(now.marks.map((m) => m.number)) === JSON.stringify(DEFAULT_NUMBERS)) {
      undone = true
      break
    }
  }
  check('撤销插入标题：回到 10 个标题与原编号', undone)

  /* ---------- 4. 跳过层级 ---------- */
  await loadViaSource(SKIP)
  info = await marksInfo()
  check('跳过层级 H1→H3→H3→H1→H2：编号 1、1.1、1.2、2、2.1（不输出 0）', JSON.stringify(info.marks.map((m) => m.number)) === JSON.stringify(['1', '1.1', '1.2', '2', '2.1']), info.marks.map((m) => m.number))
  check('跳过层级时 H 标记仍按实际级别 H1/H3/H1/H2', JSON.stringify(info.marks.map((m) => m.levelText)) === JSON.stringify(['H1', 'H3', 'H3', 'H1', 'H2']))

  /* ---------- 5. 预览 + 导出（编号开；重新载入夹具） ---------- */
  await loadViaSource(FRAME)
  await page.keyboard.press('Control+Shift+P')
  await page.waitForSelector('.preview-pane', { state: 'visible', timeout: 8000 })
  await wait(700)
  const preview = await page.evaluate(() => {
    const pane = document.querySelector('.preview-pane')
    const heads = [...pane.querySelectorAll('h1,h2,h3,h4,h5,h6')]
    return {
      numbers: [...pane.querySelectorAll('.sl-hnumber')].map((n) => n.textContent),
      marks: pane.querySelectorAll('.sl-heading-mark, .sl-heading-level').length,
      texts: heads.map((h) => h.textContent.replace(/\s+/g, ' ').trim()),
      toc: [...pane.querySelectorAll('.sl-toc-item')].map((b) => b.textContent.trim()),
      h1Font: getComputedStyle(heads[0]).fontSize,
      numberColor: getComputedStyle(pane.querySelector('.sl-hnumber')).color,
    }
  })
  check('预览：10 个标题都显示同一套编号', preview.numbers.length === 10 && JSON.stringify(preview.numbers) === JSON.stringify(DEFAULT_NUMBERS), preview.numbers)
  check('预览：标题文字前缀为「1 第一章 开头」「1.1.1.1.1.1 第六级」…', preview.texts[0] === '1 第一章 开头' && preview.texts[5] === '1.1.1.1.1.1 第六级' && preview.texts[9] === '2.1 2.1 已手工带号的节', preview.texts)
  check('预览：不显示编辑视图的 H 标记', preview.marks === 0)
  check('预览：目录条目也带同一套编号（10 个顶层标题）', JSON.stringify(preview.toc) === JSON.stringify(preview.texts), preview.toc)
  await page.screenshot({ path: `${SHOT_DIR}/1440-light-preview.png` })
  await page.keyboard.press('Control+Shift+P')
  await page.waitForSelector(ED, { state: 'visible', timeout: 8000 })
  await wait(600)
  md = await readEditorMarkdown()
  check('退出预览：源码 Markdown 仍没有编号（预览只改输出）', JSON.stringify(headingLines(md)) === JSON.stringify(FRAME_HEADING_LINES), headingLines(md))

  // 导出 HTML
  await openFileMenu()
  const [downloadHtml] = await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }),
    page.getByRole('menuitem', { name: 'HTML', exact: true }).click(),
  ])
  const exportPath = join('.tmp', 'e2e-issue4-export.html')
  await downloadHtml.saveAs(exportPath)
  const exportedHtml = readFileSync(exportPath, 'utf8')
  writeFileSync(exportPath, exportedHtml, 'utf8')
  await wait(400)
  const exportNumbers = [...exportedHtml.matchAll(/<span class="sl-hnumber">([^<]*)<\/span>/g)].map((m) => m[1])
  check('HTML 导出：正文 10 个标题带同一套编号', JSON.stringify(exportNumbers) === JSON.stringify(DEFAULT_NUMBERS), exportNumbers)
  check('HTML 导出：各级标题在正文里都编号，目录条目同步编号', exportedHtml.includes('<h2 id="sl-toc-1"><span class="sl-hnumber">1.1</span> 第一节</h2>') && exportedHtml.includes('href="#sl-toc-0">1 第一章 开头</a>') && exportedHtml.includes('href="#sl-toc-9">2.1 2.1 已手工带号的节</a>'))
  check('HTML 导出：不带编辑视图的级别药丸；代码块里的 # 仍是原文', !exportedHtml.includes('sl-heading-level') && exportedHtml.includes('// # 代码块里的井号不是标题'))
  check('HTML 导出：样式含 .sl-hnumber', exportedHtml.includes('.sl-hnumber {'))

  // 导出 Markdown 不带编号
  await openFileMenu()
  const [downloadMd] = await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }),
    page.getByRole('menuitem', { name: 'Markdown', exact: true }).click(),
  ])
  const exportMdPath = join('.tmp', 'e2e-issue4-export.md')
  await downloadMd.saveAs(exportMdPath)
  const exportedMd = readFileSync(exportMdPath, 'utf8')
  await wait(400)
  check('Markdown 导出不带自动编号（源不变）', JSON.stringify(headingLines(exportedMd)) === JSON.stringify(FRAME_HEADING_LINES), headingLines(exportedMd))

  /* ---------- 6. 主题：深色 / 暖纸（编号开、级别开） + 打印媒体 ---------- */
  await page.evaluate(() => { const s = document.querySelector('.doc-scroll'); if (s) s.scrollTop = 0 })
  await setTheme('深色')
  await wait(300)
  let themeInfo = await page.evaluate(() => {
    const ed = document.querySelector('.ProseMirror:not(.preview-pane)')
    const badge = ed.querySelector('.sl-heading-level')
    const num = ed.querySelector('.sl-hnumber')
    return { theme: document.documentElement.dataset.theme, badgeColor: getComputedStyle(badge).color, badgeBg: getComputedStyle(badge).backgroundColor, numColor: getComputedStyle(num).color, marks: ed.querySelectorAll('.sl-heading-mark').length, paper: getComputedStyle(document.body).backgroundColor }
  })
  check('深色主题：标记与编号仍在、配色切到深色档', themeInfo.theme === 'dark' && themeInfo.marks === 10 && themeInfo.badgeColor !== 'rgb(35, 84, 77)' && themeInfo.numColor !== 'rgb(102, 108, 114)', themeInfo)
  await calm()
  await page.screenshot({ path: `${SHOT_DIR}/1440-dark-numbering.png` })
  await setTheme('暖纸')
  await wait(300)
  themeInfo = await page.evaluate(() => {
    const ed = document.querySelector('.ProseMirror:not(.preview-pane)')
    const badge = ed.querySelector('.sl-heading-level')
    const num = ed.querySelector('.sl-hnumber')
    return { theme: document.documentElement.dataset.theme, badgeColor: getComputedStyle(badge).color, badgeBg: getComputedStyle(badge).backgroundColor, numColor: getComputedStyle(num).color, marks: ed.querySelectorAll('.sl-heading-mark').length }
  })
  check('暖纸主题：标记与编号仍在、配色切到暖纸档', themeInfo.theme === 'sepia' && themeInfo.marks === 10 && themeInfo.badgeColor !== 'rgb(35, 84, 77)', themeInfo)
  await calm()
  await page.screenshot({ path: `${SHOT_DIR}/1440-sepia-numbering.png` })

  // 打印媒体：药丸隐藏、缩进归零、编号保留
  await page.emulateMedia({ media: 'print' })
  await wait(300)
  const printInfo = await page.evaluate(() => {
    const ed = document.querySelector('.ProseMirror:not(.preview-pane)')
    const level = ed.querySelector('.sl-heading-level')
    const number = ed.querySelector('.sl-hnumber')
    const h1 = ed.querySelector('h1')
    return { levelDisplay: getComputedStyle(level).display, pad: getComputedStyle(h1).paddingLeft, numberDisplay: getComputedStyle(number).display, numberColor: getComputedStyle(number).color, marks: ed.querySelectorAll('.sl-heading-mark').length }
  })
  check('打印媒体：级别药丸隐藏、缩进槽收回、编号保留', printInfo.levelDisplay === 'none' && printInfo.pad === '0px' && printInfo.numberDisplay !== 'none' && printInfo.marks === 10, printInfo)
  await page.emulateMedia({ media: 'screen' })
  await wait(250)
  await setTheme('浅色')
  await wait(250)

  /* ---------- 7. 窄窗 1024：隐藏级别标记、保留标题样式与编号、不溢出 ---------- */
  await viewport(1024, 700)
  await calm()
  await wait(400)
  const narrow = await page.evaluate(() => {
    const ed = document.querySelector('.ProseMirror:not(.preview-pane)')
    const heads = [...ed.querySelectorAll('h1,h2,h3,h4,h5,h6')]
    const levels = [...ed.querySelectorAll('.sl-heading-level')]
    const numbers = [...ed.querySelectorAll('.sl-hnumber')]
    const scroll = document.querySelector('.doc-scroll')
    return {
      levelDisplay: [...new Set(levels.map((l) => getComputedStyle(l).display))],
      numberDisplay: [...new Set(numbers.map((l) => getComputedStyle(l).display))],
      pads: [...new Set(heads.map((h) => getComputedStyle(h).paddingLeft))],
      h1Font: getComputedStyle(heads[0]).fontSize, h2Font: getComputedStyle(heads[1]).fontSize, h1Weight: getComputedStyle(heads[0]).fontWeight,
      marks: ed.querySelectorAll('.sl-heading-mark').length,
      scrollOverflow: scroll.scrollWidth - scroll.clientWidth,
      docOverflow: document.documentElement.scrollWidth - window.innerWidth,
      col: Math.round(document.querySelector('.doc-column').getBoundingClientRect().left),
    }
  })
  check('1024 窄窗：H 级别药丸隐藏', JSON.stringify(narrow.levelDisplay) === JSON.stringify(['none']), narrow.levelDisplay)
  check('1024 窄窗：标题缩进槽收回（padding-left 0）', JSON.stringify(narrow.pads) === JSON.stringify(['0px']), narrow.pads)
  check('1024 窄窗：标题样式保留（h1 31.45px / h2 22.44px / 600）', narrow.h1Font === '31.45px' && narrow.h2Font === '22.44px' && narrow.h1Weight === '600', [narrow.h1Font, narrow.h2Font, narrow.h1Weight])
  check('1024 窄窗：编号作为行内前缀仍可见', narrow.numberDisplay.every((d) => d !== 'none') && narrow.marks === 10, narrow.numberDisplay)
  check('1024 窄窗：无横向溢出', narrow.scrollOverflow <= 1 && narrow.docOverflow <= 1, { scroll: narrow.scrollOverflow, doc: narrow.docOverflow })
  await page.screenshot({ path: `${SHOT_DIR}/1024-numbering.png` })
  await viewport(1440, 900)
  await wait(350)

  /* ---------- 8. 显式写入命令：文件菜单 → 把标题编号写入正文 ---------- */
  const { headingNumbering: beforeNumbering } = await readStoredSettings()
  check('写入前编号显示为开', beforeNumbering === true)
  await openFileMenu()
  const writeItem = page.locator('.file-menu [role="menuitem"]', { hasText: '把标题编号写入正文' })
  check('文件菜单有「把标题编号写入正文」入口', (await writeItem.count()) === 1)
  await writeItem.click()
  await wait(700)
  stored = await readStoredSettings()
  check('写入后：自动编号显示自动关闭（避免与正文编号重复）', stored.headingNumbering === false)
  const toastAfterWrite = await page.locator('.toast-text').innerText().catch(() => '')
  check('写入提示：9 处（已手工带 2.1 的那条跳过）且说明可撤销', toastAfterWrite.includes('9 处') && toastAfterWrite.includes('可撤销'), toastAfterWrite)
  info = await marksInfo()
  check('写入后编辑视图：级别标记仍在，装饰编号消失', info.marks.length === 10 && info.marks.every((m) => m.number === '') && info.marks.every((m) => m.levelDisplay !== 'none'))
  md = await readEditorMarkdown()
  check('写入结果：每个标题开头加「编号 + 空格」，已带同编号的 2.1 不重复叠加', JSON.stringify(headingLines(md)) === JSON.stringify(EXPECTED_WRITTEN), headingLines(md))
  await calm()
  await page.screenshot({ path: `${SHOT_DIR}/1440-written-literals.png` })

  // 撤销一次 = 全部还原
  await page.locator(ED).click({ position: { x: 30, y: 40 } })
  await wait(200)
  await page.keyboard.press('Control+z')
  await wait(600)
  md = await readEditorMarkdown()
  const afterUndoWrite = headingLines(md)
  check('Ctrl+Z 一次撤销整次写入（回到原 Markdown）', JSON.stringify(afterUndoWrite) === JSON.stringify(FRAME_HEADING_LINES), afterUndoWrite)

  // 再写一次（此时自动编号显示已经关）→ 再执行一次不重复
  await openFileMenu()
  await page.locator('.file-menu [role="menuitem"]', { hasText: '把标题编号写入正文' }).click()
  await wait(700)
  md = await readEditorMarkdown()
  check('编号显示关闭时仍可显式写入，结果相同（9 处）', JSON.stringify(headingLines(md)) === JSON.stringify(EXPECTED_WRITTEN), headingLines(md))
  const toastWrite2 = await page.locator('.toast-text').innerText().catch(() => '')
  await openFileMenu()
  await page.locator('.file-menu [role="menuitem"]', { hasText: '把标题编号写入正文' }).click()
  await wait(650)
  const toastAgain = await page.locator('.toast-text').innerText().catch(() => '')
  md = await readEditorMarkdown()
  check('连续第二次执行：提示已带编号、不再叠加', toastAgain.includes('未重复写入') && JSON.stringify(headingLines(md)) === JSON.stringify(EXPECTED_WRITTEN), { first: toastWrite2, again: toastAgain, headings: headingLines(md) })

  // 收尾：撤销回原样，重新开启自动编号（便于留下干净状态；仅本 E2E 的 context）
  await page.locator(ED).click({ position: { x: 30, y: 40 } })
  await wait(200)
  await page.keyboard.press('Control+z')
  await wait(500)
  await openSettings()
  await openHeadingGroup()
  await setCheckbox('标题自动编号', true)
  await saveSettings()
  info = await marksInfo()
  check('收尾：撤销后重新打开自动编号，恢复 10 个编号', JSON.stringify(info.marks.map((m) => m.number)) === JSON.stringify(DEFAULT_NUMBERS), info.marks.map((m) => m.number))

  check('整个流程零 pageerror / console error', pageErrors.length === 0, pageErrors.slice(0, 5))
} catch (error) {
  console.log('E2E 脚本异常：', error?.stack ?? String(error))
  await page.screenshot({ path: `${SHOT_DIR}/error-state.png` }).catch(() => {})
  results.push({ label: 'script completed without exception', ok: false, extra: String(error).slice(0, 400) })
}

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} PASS; failed=${failed.length}; pageErrors=${pageErrors.length}`)
writeFileSync('.tmp/e2e-issue4-result.json', JSON.stringify({ results, pageErrors }, null, 2))
await page.close().catch(() => {})
process.exit(failed.length ? 1 : 0)

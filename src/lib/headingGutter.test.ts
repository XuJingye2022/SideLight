import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  HEADING_GUTTER_CLEARANCE_PX,
  HEADING_GUTTER_MIN_VIEWPORT,
  HEADING_GUTTER_ROOT_FONT_PX,
  HEADING_PILL_GAP_PX,
  HEADING_PILL_WIDTH_REM,
  headingGutterFits,
  headingGutterNeed,
} from './headingGutter.ts'

/* ── 0.35.0 反馈①：页边药丸的可用空间门（纯函数 + 静态回归门） ───────── */

test('药丸需求 = 2.15rem 宽 + 6px 间隙 + 2px 余量 = 42.4px（根字号 16）；宽屏阈值 1120', () => {
  assert.equal(HEADING_PILL_WIDTH_REM, 2.15)
  assert.equal(HEADING_PILL_GAP_PX, 6)
  assert.equal(HEADING_GUTTER_CLEARANCE_PX, 2)
  assert.equal(HEADING_GUTTER_ROOT_FONT_PX, 16)
  assert.equal(HEADING_GUTTER_MIN_VIEWPORT, 1120)
  assert.equal(headingGutterNeed(), 42.4)
  assert.ok(Math.abs(headingGutterNeed(16) - (2.15 * 16 + 6 + 2)) < 1e-9)
  assert.equal(headingGutterNeed(20), 51)
  // 根字号非法时退回 16px
  assert.equal(headingGutterNeed(Number.NaN), 42.4)
  assert.equal(headingGutterNeed(0), 42.4)
  assert.equal(headingGutterNeed(-3), 42.4)
})

test('空格子：可用 43px 的 1440 宽窗放得下（≥42.4），42.3px 放不下；1024 / 480 一律不显示', () => {
  assert.equal(headingGutterFits(43, 1440), true)
  assert.equal(headingGutterFits(42.4, 1440), true, '恰好等于需求（42.4px）也算放下')
  assert.equal(headingGutterFits(42.39, 1440), false)
  assert.equal(headingGutterFits(0, 1440), false)
  assert.equal(headingGutterFits(-100, 1440), false)
  assert.equal(headingGutterFits(Number.NaN, 1440), false)
  // 窄窗：哪怕可用空间很多（1024 居中列左侧约 115px）也不显示
  assert.equal(headingGutterFits(115, 1024), false)
  assert.equal(headingGutterFits(300, 480), false)
  assert.equal(headingGutterFits(200, 1119), false)
  // 断点边沿：1120 及以上的宽窗 + 空间够 → 显示
  assert.equal(headingGutterFits(43, 1119.5), false)
  assert.equal(headingGutterFits(43, 1120), true)
  assert.equal(headingGutterFits(43, 1200), true)
  // 窗口宽度非法 → 不显示
  assert.equal(headingGutterFits(43, Number.NaN), false)
})

test('根字号变大（rem 变宽）时需求跟着变大；字号 20px 时 45px 的余量放不下', () => {
  assert.equal(headingGutterNeed(20), 2.15 * 20 + 6 + 2)
  assert.equal(headingGutterFits(45, 1440, 20), false)
  assert.equal(headingGutterFits(51, 1440, 20), true)
  assert.equal(headingGutterFits(45, 1440, 16), true)
})

const css = readFileSync('src/styles.css', 'utf8')
const cssCode = css.replace(/\/\*[\s\S]*?\*\//g, '')
const app = readFileSync('src/App.tsx', 'utf8')

/** 取 styles.css 里某条规则（按 `选择器 {…}` 字面；简单正则，够静态门用） */
const cssRule = (selector: string): string => {
  const at = css.indexOf(`${selector} {`)
  assert.ok(at >= 0, `styles.css 里找不到规则「${selector}」`)
  const open = css.indexOf('{', at)
  const close = css.indexOf('}', open)
  return css.slice(open + 1, close)
}

test('静态门：标题不再有 padding-left / 缩进槽，也不再用 lh 算药丸 top', () => {
  const leveled = cssRule('.doc-body :is(h1, h2, h3, h4, h5, h6).sl-heading-leveled')
  assert.match(leveled, /position:\s*relative/)
  assert.equal(/padding-left|padding-inline|padding:/.test(leveled), false, '标题不得再靠 padding 给缩进槽')
  assert.equal(css.includes('padding-left: 2.9rem'), false, '旧的缩进槽 padding 必须删干净')
  assert.equal(css.includes('padding-left: 2.9rem;'), false)
  assert.equal(cssCode.includes('container-type: inline-size'), false, '旧的容器查询已由实测空间门取代')
  assert.equal(cssCode.includes('@container'), false)
  const badge = cssRule('.doc-body .sl-heading-level')
  assert.match(badge, /display:\s*none/, '默认不显示，空间够才由 .sl-heading-gutter 打开')
  assert.match(badge, /position:\s*absolute/, '药丸脱离文档流')
  assert.match(badge, /right:\s*calc\(100% \+ var\(--sl-heading-gap, 6px\)\)/, '挂在标题块左侧的页边空白')
  assert.match(badge, /top:\s*calc\(var\(--sl-heading-line, 2\.5em\) \/ 2\)/, '垂直中心取标题第一行行框的一半')
  assert.match(badge, /transform:\s*translateY\(-50%\)/, '再把自己中心移到第一行中心')
  assert.match(badge, /width:\s*2\.15rem/, '宽度固定 2.15rem，与 headingGutter.ts 的需求一致')
  assert.equal(/1lh/.test(cssCode), false, '不能用 lh（会按药丸自己的小字号算——上一版的 bug）')
})

test('静态门：各级标题按自己的字号 × 行高算 --sl-heading-line（H1–H6 全有，含 h5/h6 显式字号）', () => {
  const expected: Array<[string, string]> = [
    ['h1', '1.85 * 1.35'],
    ['h2', '1.32 * 1.35'],
    ['h3', '1.1 * 1.4'],
    ['h4', '1.08 * 1.45'],
    ['h5', '0.83 * 1.95'],
    ['h6', '0.67 * 1.95'],
  ]
  for (const [tag, factor] of expected) {
    const rule = cssRule(`.doc-body ${tag}`)
    assert.ok(
      rule.includes(`--sl-heading-line: calc(var(--editor-size, 17px) * ${factor})`),
      `${tag} 的 --sl-heading-line 应按 --editor-size × ${factor} 计算`,
    )
  }
  // 药丸只在宽屏且 App 测得空间够（.sl-heading-gutter）时显示；打印 / 窄窗没有显示规则
  const showAt = css.indexOf('@media screen and (min-width: 1120px)')
  assert.ok(showAt > 0, '缺少宽屏显示规则')
  const showBlock = css.slice(showAt, css.indexOf('}\n}', showAt) + 3)
  assert.ok(showBlock.includes('.doc-layout.sl-heading-gutter .doc-body .sl-heading-level'))
  assert.match(showBlock, /display:\s*inline-flex/)
  assert.ok(css.indexOf('.sl-heading-gutter') > 0)
  assert.equal(css.includes('@media print {\n  .topbar'), true, '打印块仍在（药丸默认 display:none，不在打印里打开）')
})

test('静态门：App 用 ResizeObserver 实测列左缘到编辑区可视左缘，按结果挂 sl-heading-gutter', () => {
  assert.ok(app.includes('new ResizeObserver(measure)'), '应有 ResizeObserver 实测')
  assert.ok(app.includes('headingGutterFits('), '使用纯函数判定')
  assert.ok(app.includes('getBoundingClientRect()'), '实际测量矩形')
  assert.ok(app.includes("layout.querySelector<HTMLElement>('.doc-column')"))
  assert.ok(app.includes("layout.querySelector<HTMLElement>('.margin-rail')"), '右栏拖动也要重新量')
  assert.ok(app.includes("attributeFilter: ['style', 'class']"), '拖拽只改 style 变量时也要重新量')
  assert.ok(app.includes("headingGutter ? ' sl-heading-gutter' : ''"), '给编辑布局加可见类')
  assert.ok(app.includes('scrollRef.current'), '以编辑区滚动容器左缘为可视左边缘')
  assert.ok(app.includes("getPropertyValue('--page-zoom')"), '整页缩放的 rect 要除回 --page-zoom 再比较')
  // 不再给标题加 padding / 使用 container query
  assert.equal(app.includes('container-type'), false)
})

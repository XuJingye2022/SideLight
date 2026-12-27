/**
 * 0.35.0 反馈①：标题级别药丸放在标题块左侧的页边空白（绝对定位、脱离文档流）。
 * 药丸宽度、与标题的间隙与贴边余量写在这里；styles.css 的 `--sl-heading-gap` 与药丸 `width` 跟这里保持同值：
 *   .doc-layout { --sl-heading-gap: 6px; }   药丸 width: 2.15rem（= HEADING_PILL_WIDTH_REM * 根字号）
 * 是否显示由 App 实测「正文列左缘 − 编辑区可视左缘」的可用空间后决定（ResizeObserver），
 * 不用容器的 container query，也不给标题加 padding，所以隐藏时不会缩进正文。
 */

/** 窄窗 / 抽屉断点：小于该视口宽度一律不显示药丸（1024 / 480 都隐藏，与既有 max-width:1119px 一致） */
export const HEADING_GUTTER_MIN_VIEWPORT = 1120
/** 药丸宽度（rem；根字号通常 16px → 34.4px），与 styles.css 的 .sl-heading-level width 一致 */
export const HEADING_PILL_WIDTH_REM = 2.15
/** 药丸右缘到正文列左缘的间隙（px），与 styles.css 的 --sl-heading-gap 一致 */
export const HEADING_PILL_GAP_PX = 6
/** 药丸左缘离编辑区可视左边缘至少留的余量（px） */
export const HEADING_GUTTER_CLEARANCE_PX = 2
/** getComputedStyle(html).fontSize 读不到时的根字号兜底 */
export const HEADING_GUTTER_ROOT_FONT_PX = 16

/** 放下药丸至少需要的左侧可用空间（布局 CSS px）：药丸宽 + 间隙 + 贴边余量 = 34.4 + 6 + 2 = 42.4px */
export function headingGutterNeed(rootFontSize: number = HEADING_GUTTER_ROOT_FONT_PX): number {
  const base = Number.isFinite(rootFontSize) && rootFontSize > 0 ? rootFontSize : HEADING_GUTTER_ROOT_FONT_PX
  return HEADING_PILL_WIDTH_REM * base + HEADING_PILL_GAP_PX + HEADING_GUTTER_CLEARANCE_PX
}

/**
 * 左侧可用空间够不够显示药丸。
 * @param availableLayoutPx 正文列左缘 − 编辑区可视左缘（已换算回布局 CSS px，抵消整页 zoom）
 * @param viewportWidth 视口宽度（CSS px，媒体查询口径）：< 1120 一律 false
 * @param rootFontSize 根字号（px），决定 rem 药丸宽度
 */
export function headingGutterFits(
  availableLayoutPx: number,
  viewportWidth: number,
  rootFontSize: number = HEADING_GUTTER_ROOT_FONT_PX,
): boolean {
  if (!Number.isFinite(availableLayoutPx) || availableLayoutPx <= 0) return false
  if (!Number.isFinite(viewportWidth) || viewportWidth < HEADING_GUTTER_MIN_VIEWPORT) return false
  // 只留浮点误差容差（1e-6px）：可用空间恰好等于需求（如 42.4px）时算放下，42.39px 不算
  return availableLayoutPx + 1e-6 >= headingGutterNeed(rootFontSize)
}

import { DEFAULT_KEYBINDINGS, resolveKeybindings, type Keybindings } from './keybindings.ts'
import { DEFAULT_USER_PROMPT } from './prompt.ts'
import { normalizeFontFamily } from './readingFont.ts'
import type { SearchProvider } from './search.ts'
import { isThemeChoice, type ThemeChoice } from './themes.ts'
import {
  DEFAULT_HEADING_TEMPLATES,
  LEGACY_DEFAULT_HEADING_TEMPLATE,
  isValidHeadingTemplate,
  normalizeHeadingNumberTemplates,
  type HeadingNumberTemplates,
} from './headingNumbers.ts'

/** 三档模式 + 内置主题 id（清单在 themes.ts） */
export type ThemeMode = ThemeChoice

export type Settings = {
  baseUrl: string
  apiKey: string
  model: string
  /** 正文字号，像素 */
  fontSize: number
  /** 中文字体族名；空串 = 用默认中文字体栈 */
  chineseFont: string
  /** 英文字体族名；空串 = 用默认西文字体栈（Georgia 等） */
  latinFont: string
  /** 代码与等宽文本字体族名；空串 = 用默认等宽栈 */
  codeFont: string
  /** 整页缩放，百分比：只缩界面与正文，不改 --editor-size（第 51 轮 B-001） */
  pageZoom: number
  /** 浅色 / 深色 / 跟随系统 */
  theme: ThemeMode
  /** 联网核对用的搜索服务；off 表示不启用 */
  searchProvider: SearchProvider
  searchApiKey: string
  /** 作者偏好与检查重点，设置里可改；格式与安全规则在 prompt.ts 的内置 system 里，改不到 */
  userPrompt: string
  /** 默认 user 提示词版本：用于把旧默认升级成新默认，不碰自定义 */
  promptVersion: number
  /** 停笔 2 秒自动保存（默认开；有结构损失时只提示，不写） */
  autoSave: boolean
  /** 键盘输入把直引号 / -- / ... / 中文后半角标点换成排版符，并自动配对括号引号 */
  smartPunctuation: boolean
  /** `==高亮==` / `^上标^` / `~下标~` 快捷语法（默认开；只改解析与写回，不重建编辑器） */
  inlineSyntax: boolean
  /** 8 条可改命令的当前键位（第 89 轮 B-107）；读出来时已按默认表逐个归一 */
  keybindings: Keybindings
  /** 左栏宽度，像素（第 146 轮 B1）：拖宽后记忆，收起时仍是 44px 不读这个值 */
  sidebarWidth: number
  /** issue #4：编辑视图里每个标题左侧显示 H1–H6 级别标记（默认开；只是视图装饰，不写进 Markdown） */
  showHeadingLevels: boolean
  /** issue #4：编辑视图 / 预览 / HTML 导出里给标题加自动编号（默认关；不改源 Markdown） */
  headingNumbering: boolean
  /**
   * issue #4：H1–H6 各自的编号模板（六级）。空串 = 这一级不显示编号但计数器照常递增；
   * 非法值逐级回退该级默认。旧版单条 `headingNumberTemplate` 只在 loadSettings 里读一次做迁移。
   */
  headingNumberTemplates: HeadingNumberTemplates
  /** 设置结构版本：用来区分「旧存档的默认值」与「用户显式选择」，见 SETTINGS_VERSION */
  settingsVersion: number
}

const STORAGE_KEY = 'sidelight.settings.v1'

/**
 * 设置结构版本（第 75 轮 B-158）。
 * 2 = `==高亮==` 默认开：版本 < 2 的存档里 `inlineSyntax:false` 是第 55–74 轮那个默认值，
 * 不算用户选择，一次性迁成开；版本 >= 2 的 false 才是显式关，原样保留。
 * 以后改默认值就 +1，并在 `loadSettings` 里写对应的迁移。
 */
export const SETTINGS_VERSION = 2

export const MIN_FONT_SIZE = 12
export const MAX_FONT_SIZE = 26

/** 整页缩放范围与步长（百分比）；与正文字号的 12–26 px 是两条独立的链 */
export const MIN_PAGE_ZOOM = 50
export const MAX_PAGE_ZOOM = 200
export const PAGE_ZOOM_STEP = 10

/** 左栏宽度范围与默认值（第 146 轮 B1）；默认 218 与 styles.css 的缺省值一致 */
export const MIN_SIDEBAR_WIDTH = 200
export const MAX_SIDEBAR_WIDTH = 480
export const DEFAULT_SIDEBAR_WIDTH = 218

export const DEFAULT_SETTINGS: Settings = {
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  fontSize: 17,
  // 第 147 轮：默认字体交给 --font-read / --font-mono 的 CSS 栈；旧存档缺键读成空串，不升版本
  chineseFont: '',
  latinFont: '',
  codeFont: '',
  pageZoom: 100,
  theme: 'system',
  searchProvider: 'off',
  searchApiKey: '',
  userPrompt: DEFAULT_USER_PROMPT,
  promptVersion: 3,
  autoSave: true,
  smartPunctuation: true,
  // 第 75 轮：`==高亮==` 与 Typora 一致，默认开；显式关掉的存档仍保留关
  inlineSyntax: true,
  // 第 89 轮 B-107：8 条可改命令的默认键位（设置面板里逐条改，冲突在 bindKey 里拒）
  keybindings: { ...DEFAULT_KEYBINDINGS },
  // 第 146 轮 B1：左栏默认 218（旧存档缺这个键也读成 218，不升 SETTINGS_VERSION）
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  // issue #4：级别标记默认开、自动编号默认关；旧存档缺键走这两个默认，不升 SETTINGS_VERSION
  showHeadingLevels: true,
  headingNumbering: false,
  headingNumberTemplates: [...DEFAULT_HEADING_TEMPLATES] as HeadingNumberTemplates,
  settingsVersion: SETTINGS_VERSION,
}

/** 旧默认提示词的指纹（v1）：长度 + FNV-1a；命中才升级，用户改过的不动 */
export const LEGACY_PROMPT_FINGERPRINT = '5967:3d38bf01'
/** 第 26–34 轮的默认提示词指纹（v2，795 字，整段当 system 用）；拆分后命中就换成新的默认 user 提示词 */
export const LEGACY_PROMPT_FINGERPRINT_V2 = '795:ebaf07b2'

export function promptFingerprint(text: string): string {
  let hash = 2166136261
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 16777619) >>> 0
  }
  return `${text.length}:${hash.toString(16)}`
}

export function clampFontSize(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.fontSize
  return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(value)))
}

export function clampPageZoom(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS.pageZoom
  return Math.min(MAX_PAGE_ZOOM, Math.max(MIN_PAGE_ZOOM, Math.round(value)))
}

/** 左栏宽度夹取：缺键/非法值回默认，越界进 200–480（第 146 轮 B1） */
export function clampSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_SIDEBAR_WIDTH
  return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, Math.round(value)))
}

/**
 * 落盘形状：新键 userPrompt；旧版把字段叫 analysisPrompt，读的时候兼容一次。
 * headingNumberTemplate 是 0.32.3–0.35.0 的单条模板旧键，只在 loadSettings 里迁移。
 */
type StoredSettings = Partial<Omit<Settings, 'headingNumberTemplates'>> & {
  analysisPrompt?: string
  headingNumberTemplates?: unknown
  headingNumberTemplate?: unknown
  /** 第 147 轮第一版的单字体设置：现在迁到中文字体，旧值不丢 */
  readingFont?: unknown
}

/** 没有存档 / 读到坏 JSON 时也返回独立的模板数组，调用方改返回值不会污染 DEFAULT_SETTINGS */
function freshDefaultSettings(): Settings {
  return { ...DEFAULT_SETTINGS, headingNumberTemplates: [...DEFAULT_HEADING_TEMPLATES] as HeadingNumberTemplates }
}

/**
 * 0.35.0 反馈②：单条旧模板 → 六级模板。不升 SETTINGS_VERSION：
 * - 存档已有 headingNumberTemplates（六级数组）→ 逐级归一（空串保留为「不显示」，非法回退该级默认）；
 * - 否则看旧键 headingNumberTemplate：旧默认（以及旧逻辑会回退成旧默认的空 / 非法值）→ 六级默认；
 *   自定义合法旧模板 → 复制到六级，保留旧版「一条模板管所有级别」的输出；
 * - 两个键都没有（更老的存档 / 新用户）→ 六级默认。
 */
function migrateHeadingNumberTemplates(parsed: StoredSettings): HeadingNumberTemplates {
  if (Array.isArray(parsed.headingNumberTemplates)) {
    return normalizeHeadingNumberTemplates(parsed.headingNumberTemplates)
  }
  const legacy = parsed.headingNumberTemplate
  if (typeof legacy === 'string') {
    const text = legacy.trim()
    if (isValidHeadingTemplate(text) && text !== LEGACY_DEFAULT_HEADING_TEMPLATE) {
      return normalizeHeadingNumberTemplates([text, text, text, text, text, text])
    }
  }
  return normalizeHeadingNumberTemplates(undefined)
}

export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return freshDefaultSettings()
    const parsed = JSON.parse(raw) as StoredSettings
    const savedPrompt =
      typeof parsed.userPrompt === 'string'
        ? parsed.userPrompt
        : typeof parsed.analysisPrompt === 'string'
          ? parsed.analysisPrompt
          : ''
    const savedVersion = typeof parsed.promptVersion === 'number' ? parsed.promptVersion : 0
    const fingerprint = savedPrompt.trim().length > 0 ? promptFingerprint(savedPrompt) : ''
    const legacyDefault = fingerprint === LEGACY_PROMPT_FINGERPRINT || fingerprint === LEGACY_PROMPT_FINGERPRINT_V2
    // 空值回落默认；旧默认（v1/v2）升级成新默认；自定义原样保留，绝不覆盖
    const userPrompt =
      savedPrompt.trim().length === 0 || (savedVersion < 3 && legacyDefault) ? DEFAULT_USER_PROMPT : savedPrompt
    const legacyReadingFont = normalizeFontFamily(parsed.readingFont)
    return {
      baseUrl: parsed.baseUrl?.trim() || DEFAULT_SETTINGS.baseUrl,
      apiKey: parsed.baseUrl?.trim() ? parsed.apiKey ?? '' : '',
      model: parsed.model?.trim() || DEFAULT_SETTINGS.model,
      fontSize: clampFontSize(parsed.fontSize ?? DEFAULT_SETTINGS.fontSize),
      // 旧存档没有这些键 → ''；第一版的单字体 readingFont 迁成中文字体，其他两项回默认。
      chineseFont: normalizeFontFamily(parsed.chineseFont) || legacyReadingFont,
      latinFont: normalizeFontFamily(parsed.latinFont),
      codeFont: normalizeFontFamily(parsed.codeFont),
      // 旧存档没有这个键：读出来必须是 100，不能把整页放大成别倍
      pageZoom: clampPageZoom(parsed.pageZoom ?? DEFAULT_SETTINGS.pageZoom),
      // 三档模式或内置主题 id（第 55 轮 B-105）；不认识的写回默认，不白屏
      theme: isThemeChoice(parsed.theme) ? parsed.theme : DEFAULT_SETTINGS.theme,
      searchProvider:
        parsed.searchProvider === 'tavily' || parsed.searchProvider === 'bocha' || parsed.searchProvider === 'deepseek' ? parsed.searchProvider : 'off',
      searchApiKey: parsed.searchApiKey ?? '',
      userPrompt,
      promptVersion: userPrompt === DEFAULT_USER_PROMPT ? 3 : savedVersion || 0,
      autoSave: parsed.autoSave !== false,
      // 旧存档没有这个键，读出来必须是开（不能把老用户的功能默认关掉）
      smartPunctuation: parsed.smartPunctuation !== false,
      // 第 75 轮 B-158：新功能默认开。版本 < 2 的存档里 false 是旧默认值，迁成开；
      // 版本 >= 2 起 false 才是用户显式关掉，原样保留（版本往 3 推也不会再翻一次）
      inlineSyntax: parsed.settingsVersion !== undefined && parsed.settingsVersion >= SETTINGS_VERSION ? parsed.inlineSyntax !== false : true,
      // 第 89 轮 B-107：缺键、非法值、未知 id、撞固定键都回默认；不升版本
      keybindings: resolveKeybindings(parsed.keybindings),
      // 第 146 轮 B1：旧存档没有这个键 → 218；越界（用户改过 localStorage）夹进 200–480
      sidebarWidth: clampSidebarWidth(parsed.sidebarWidth ?? DEFAULT_SETTINGS.sidebarWidth),
      // issue #4：缺键按默认（级别显示开、编号关）；非布尔真值不算打开编号
      showHeadingLevels: parsed.showHeadingLevels !== false,
      headingNumbering: parsed.headingNumbering === true,
      // issue #4：六级模板；旧单条 headingNumberTemplate 在这里一次性迁移（新键优先）
      headingNumberTemplates: migrateHeadingNumberTemplates(parsed),
      // 读出来就带当前版本：下次 save 落盘即是已迁移的形状
      settingsVersion: SETTINGS_VERSION,
    }
  } catch {
    return freshDefaultSettings()
  }
}

export function saveSettings(settings: Settings): void {
  // 版本恒写当前值：调用方手里的对象可能是旧形状（迁移前读出来的），别把版本写丢
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...settings, settingsVersion: SETTINGS_VERSION }))
}

export function hasKey(settings: Settings): boolean {
  return settings.apiKey.trim().length > 0
}

/** 凭证只跟随同源模型地址和同一搜索服务。换服务后须重新输入。 */
export function updateProviderSettings(current: Settings, patch: Partial<Settings>): Settings {
  const next = { ...current, ...patch }
  if (next.searchProvider !== current.searchProvider) next.searchApiKey = ''
  if (next.baseUrl !== current.baseUrl) {
    try {
      const old = new URL(current.baseUrl)
      const target = new URL(next.baseUrl)
      if (old.origin !== target.origin || target.origin === 'null') next.apiKey = ''
    } catch {
      next.apiKey = ''
    }
  }
  return next
}

export function validModelAddress(address: string): boolean {
  try {
    const target = new URL(address)
    return (target.protocol === 'https:' || target.protocol === 'http:') &&
      !target.username && !target.password && !target.search && !target.hash
  } catch {
    return false
  }
}

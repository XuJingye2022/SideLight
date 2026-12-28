import { updateProviderSettings, validModelAddress } from '../lib/settings.ts'
import {
  MAX_FONT_FAMILY_LENGTH,
  codeFontStack,
  normalizeFontFamily,
  readingFontStack,
} from '../lib/readingFont.ts'
import { listLocalFontFamilies, localFontsErrorMessage, localFontsSupported } from '../lib/localFonts.ts'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'

import {
  bindKey,
  bindingFromEvent,
  DEFAULT_KEYBINDINGS,
  KEYBINDING_COMMANDS,
  type KeyBindingId,
} from '../lib/keybindings.ts'
import { DEFAULT_USER_PROMPT } from '../lib/prompt.ts'
import { nextRadioIndex, rovingTabIndex } from '../lib/radioGroup.ts'
import { MAX_FONT_SIZE, MIN_FONT_SIZE, type Settings } from '../lib/settings.ts'
import {
  DEFAULT_HEADING_TEMPLATES,
  MAX_HEADING_TEMPLATE_LENGTH,
  formatHeadingNumber,
  isValidHeadingTemplate,
  normalizeHeadingNumberTemplates,
  type HeadingNumberTemplates,
} from '../lib/headingNumbers.ts'
import { BUILTIN_THEMES, type ThemeChoice } from '../lib/themes.ts'
import { useDialogFocus } from './useDialogFocus.ts'

type ThemeChoiceItem = { value: ThemeChoice; label: string; themeId?: string }

/**
 * 主题单选组：三档模式 + 内置主题清单（第 55 轮 B-105），数组序 = DOM 序 = 方向键索引。
 * 合成一段渲染是为了 roving tabindex 只维护一个索引（B-109）：两段 map 各算各的会串位。
 */
const THEME_CHOICES: readonly ThemeChoiceItem[] = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' },
  ...BUILTIN_THEMES.map((theme) => ({ value: theme.id, label: theme.name, themeId: theme.id })),
]

type Props = {
  open: boolean
  settings: Settings
  onSave: (settings: Settings) => void
  onClose: () => void
  onShowShortcuts: () => void
}

/** 空串（含只输空白）合法；非空但归一化后为空，说明超长或含 `<`、`>`、控制字符 */
function invalidFontName(value: string): boolean {
  return value.trim().length > 0 && normalizeFontFamily(value) === ''
}

export function SettingsDialog({ open, settings, onSave, onClose, onShowShortcuts }: Props) {
  const [draft, setDraft] = useState<Settings>(settings)
  /** 正在录制的命令；只由点击（或按钮上的 Enter 触发 click）进入，Tab 聚焦不进入 */
  const [recording, setRecording] = useState<KeyBindingId | null>(null)
  /** 录制结果/拒绝理由，role=status 播报 */
  const [keyMessage, setKeyMessage] = useState('')
  /** 本机字体族名只保存在组件内存里，不写 localStorage */
  const [localFontFamilies, setLocalFontFamilies] = useState<readonly string[]>([])
  const [fontsLoading, setFontsLoading] = useState(false)
  const [fontsMessage, setFontsMessage] = useState('')
  /** 每次重开/设置变化、开始读取时递增；迟到的 Promise 结果对不上纪元就丢弃 */
  const fontEpochRef = useRef(0)
  const dialogRef = useRef<HTMLDivElement | null>(null)
  const chineseFontInputRef = useRef<HTMLInputElement | null>(null)
  const themeOptionsRef = useRef<HTMLDivElement | null>(null)
  useDialogFocus(open, dialogRef)

  // 对话框常驻，每次打开都把草稿同步成当前设置，避免保存时把刚改的值盖回去
  useEffect(() => {
    fontEpochRef.current += 1
    if (open) setDraft(settings)
    setRecording(null)
    setKeyMessage('')
    // 本机字体列表只在组件内存里：每次开合/设置变化都清空加载态与结果
    setLocalFontFamilies([])
    setFontsLoading(false)
    setFontsMessage('')
    // 关闭或卸载后才结束的读取不再写入状态
    return () => {
      fontEpochRef.current += 1
    }
  }, [open, settings])

  if (!open) return null

  const invalidEndpoint = !!draft.apiKey.trim() && !validModelAddress(draft.baseUrl)
  const invalidChineseFont = invalidFontName(draft.chineseFont)
  const invalidLatinFont = invalidFontName(draft.latinFont)
  const invalidCodeFont = invalidFontName(draft.codeFont)
  const invalidFonts = invalidChineseFont || invalidLatinFont || invalidCodeFont
  const hasCustomFonts = draft.chineseFont !== '' || draft.latinFont !== '' || draft.codeFont !== ''
  const fontDescribedBy = `reading-font-hint reading-font-privacy reading-font-status${
    invalidFonts ? ' reading-font-error' : ''
  }`
  const canListLocalFonts = localFontsSupported()
  const fontsStatus = !canListLocalFonts
    ? '当前宿主不能列出本机字体，可以直接输入字体族名。'
    : fontsLoading
      ? '正在读取本机字体名称…'
      : fontsMessage
  const update = (patch: Partial<Settings>) => setDraft((current) => updateProviderSettings(current, patch))
  const clearFonts = () => {
    update({ chineseFont: '', latinFont: '', codeFont: '' })
    // 按钮会随三项清空而消失：先把焦点放到始终存在的输入框，避免掉到 body
    chineseFontInputRef.current?.focus()
  }

  // 点击里同步发起读取，不先 await 任何东西，保住用户手势
  const readLocalFonts = () => {
    if (fontsLoading) return
    const epoch = ++fontEpochRef.current
    setFontsLoading(true)
    setFontsMessage('')
    let request: Promise<readonly string[]>
    try {
      request = listLocalFontFamilies()
    } catch (error) {
      setFontsLoading(false)
      setFontsMessage(localFontsErrorMessage(error))
      return
    }
    void request.then(
      (families) => {
        if (fontEpochRef.current !== epoch) return
        setLocalFontFamilies(families)
        setFontsLoading(false)
        setFontsMessage(`已读取 ${families.length} 个字体族。点任一输入框可筛选选择。`)
      },
      (error) => {
        if (fontEpochRef.current !== epoch) return
        setFontsLoading(false)
        setFontsMessage(localFontsErrorMessage(error))
      },
    )
  }

  const setBinding = (id: KeyBindingId, keys: string) => {
    setDraft((current) => ({ ...current, keybindings: { ...current.keybindings, [id]: keys } }))
  }

  // 录制态：所有键都拦下（不让面板的 Tab 环/App 的窗口快捷键接走），Esc 取消、Backspace 回默认
  const onRecordingKeyDown = (event: KeyboardEvent<HTMLButtonElement>, id: KeyBindingId) => {
    if (recording !== id) return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      setRecording(null)
      setKeyMessage('已取消，键位不变')
      return
    }
    if (event.key === 'Backspace') {
      const keys = DEFAULT_KEYBINDINGS[id]
      setBinding(id, keys)
      setRecording(null)
      setKeyMessage(`已恢复默认：${keys}`)
      return
    }
    const pressed = bindingFromEvent(event)
    if (pressed === null) {
      setKeyMessage('这个键位不支持：用 Ctrl 或 Alt 加字母、数字或 /')
      return
    }
    const bound = bindKey(draft.keybindings, id, pressed)
    if (!bound.ok) {
      // 冲突是明确结论：结束录制、保留旧键，理由留在状态行
      setRecording(null)
      setKeyMessage(bound.reason)
      return
    }
    setBinding(id, bound.keys)
    setRecording(null)
    setKeyMessage(`已改为 ${bound.keys}`)
  }

  const selectedTheme = THEME_CHOICES.findIndex((choice) => choice.value === draft.theme)
  // 六级模板：每行按自己的级别校验与预览（示例计数器每级都是 1：H1 `第1章`、H2 `第1.1节`…）
  const headingTemplates = normalizeHeadingNumberTemplates(draft.headingNumberTemplates)
  const headingExampleCounters = [1, 1, 1, 1, 1, 1]
  const setHeadingTemplate = (index: number, value: string) => {
    setDraft((current) => {
      const next = [...current.headingNumberTemplates] as HeadingNumberTemplates
      next[index] = value
      return { ...current, headingNumberTemplates: next }
    })
  }
  // 改选与预览合成一条路径：键盘与鼠标走同一处，取消时 App 仍按已保存主题还原
  const chooseTheme = (value: ThemeChoice) => {
    update({ theme: value })
    document.documentElement.setAttribute('data-theme', value)
  }
  const onThemeKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = nextRadioIndex(event.key, selectedTheme, THEME_CHOICES.length)
    if (next === null) return
    event.preventDefault()
    chooseTheme(THEME_CHOICES[next].value)
    // 只在组内取下一项：将来出现第二组 [role=radio] 也不会串到别的组
    themeOptionsRef.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus()
  }

  return (
    <div className="overlay" role="presentation" onMouseDown={onClose}>
      <div
        ref={dialogRef}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        aria-labelledby="settings-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="settings-title">设置</h2>
        <p className="dialog-note">密钥以明文保存在本机，发请求时交给对应服务。切换模型站点或搜索服务须重填相应密钥。</p>

        <div className="field theme-field" role="radiogroup" aria-label="主题">
          <span>主题</span>
          <div className="theme-options" ref={themeOptionsRef} onKeyDown={onThemeKeyDown}>
            {THEME_CHOICES.map((choice, index) => (
              <button
                key={choice.value}
                type="button"
                role="radio"
                aria-checked={draft.theme === choice.value}
                className={draft.theme === choice.value ? 'is-on' : ''}
                data-theme-id={choice.themeId}
                tabIndex={rovingTabIndex(index, selectedTheme)}
                onClick={() => chooseTheme(choice.value)}
              >
                {choice.label}
              </button>
            ))}
          </div>
          <p className="field-hint">点一下就预览；保存后记住，取消会还原。</p>
        </div>

        <label className="field field-check">
          <input
            type="checkbox"
            checked={draft.autoSave}
            onChange={(event) => update({ autoSave: event.target.checked })}
          />
          <span>自动保存（停笔 2 秒）</span>
        </label>
        <p className="field-hint">只写回已打开的文件；宿主文档另存草稿。有格式损失时只提示，不写。</p>

        <label className="field field-check">
          <input
            type="checkbox"
            checked={draft.smartPunctuation}
            onChange={(event) => update({ smartPunctuation: event.target.checked })}
          />
          <span>智能标点与自动配对括号</span>
        </label>
        <p className="field-hint">只作用于键盘输入，不改已有正文；代码块内不转换。</p>

        <label className="field field-check">
          <input
            type="checkbox"
            checked={draft.inlineSyntax}
            onChange={(event) => update({ inlineSyntax: event.target.checked })}
          />
          <span>快捷行内语法（`==高亮==` / `^上标^` / `~下标~`）</span>
        </label>
        <p className="field-hint">
          默认开（第 75 轮起）：关掉后这些符号按字面保存。改这项只作用在下次打开或拖入的文档上，已打开的正文不重排；成对且不贴空白才解析。
        </p>

        {/* 字号上移常显：它是最常改的一项，折叠在分组里会多一次点击（第 80 轮 A3） */}
        <label className="field">
          <span>正文字号（{MIN_FONT_SIZE}–{MAX_FONT_SIZE}）</span>
          <input
            type="number"
            min={MIN_FONT_SIZE}
            max={MAX_FONT_SIZE}
            value={draft.fontSize}
            onChange={(event) => update({ fontSize: Number(event.target.value) })}
          />
        </label>

        {/* 第 147 轮：中文 / 英文 / 代码三个字体角色同块常显；英文在前，中文补汉字，代码字体独立。 */}
        <div className="field reading-font-field">
          <div className="reading-font-head">
            <span className="reading-font-title">字体</span>
            {canListLocalFonts && (
              <button
                type="button"
                className="reading-font-read"
                aria-disabled={fontsLoading}
                onClick={readLocalFonts}
              >
                {fontsLoading ? '正在读取…' : '读取本机字体…'}
              </button>
            )}
          </div>
          <div className="reading-font-rows">
            <div className="reading-font-row">
              <label className="reading-font-label" htmlFor="chinese-font">
                中文字体
              </label>
              <input
                ref={chineseFontInputRef}
                id="chinese-font"
                list="reading-font-options"
                value={draft.chineseFont}
                maxLength={MAX_FONT_FAMILY_LENGTH}
                spellCheck={false}
                placeholder="默认（Noto Serif SC / 思源宋体 CN）"
                aria-invalid={invalidChineseFont}
                aria-describedby={fontDescribedBy}
                onChange={(event) => update({ chineseFont: event.target.value })}
              />
            </div>
            <div className="reading-font-row">
              <label className="reading-font-label" htmlFor="latin-font">
                英文字体
              </label>
              <input
                id="latin-font"
                list="reading-font-options"
                value={draft.latinFont}
                maxLength={MAX_FONT_FAMILY_LENGTH}
                spellCheck={false}
                placeholder="默认（Georgia）"
                aria-invalid={invalidLatinFont}
                aria-describedby={fontDescribedBy}
                onChange={(event) => update({ latinFont: event.target.value })}
              />
            </div>
            <div className="reading-font-row">
              <label className="reading-font-label" htmlFor="code-font">
                代码字体
              </label>
              <input
                id="code-font"
                list="reading-font-options"
                value={draft.codeFont}
                maxLength={MAX_FONT_FAMILY_LENGTH}
                spellCheck={false}
                placeholder="默认（Consolas 等）"
                aria-invalid={invalidCodeFont}
                aria-describedby={fontDescribedBy}
                onChange={(event) => update({ codeFont: event.target.value })}
              />
            </div>
          </div>
          <datalist id="reading-font-options">
            {localFontFamilies.map((family, index) => (
              <option key={`${family}-${index}`} value={family} />
            ))}
          </datalist>
          <p className="field-hint" id="reading-font-hint">
            留空用默认；英文会先用英文字体，汉字由中文字体补上（所选英文字体若自带汉字会一并显示这些汉字）；所选字体不存在时各自回退默认。中英文字体影响正文、预览、批注引文与 HTML 导出，不改侧栏标题等界面字体；代码字体作用于行内代码、代码块、源码模式等使用等宽字体的地方。
          </p>
          <p className="field-hint" id="reading-font-privacy">
            只读取字体名称，不上传字体文件，不联网；字体列表只在本次设置里，不保存。
          </p>
          <p className="field-hint reading-font-status" id="reading-font-status" role="status">
            {fontsStatus}
          </p>
          {invalidFonts && (
            <p className="field-hint reading-font-error" id="reading-font-error" role="alert">
              {`字体名不能含 <、> 或控制字符，最多 ${MAX_FONT_FAMILY_LENGTH} 个字符。`}
            </p>
          )}
          <div className="reading-font-samples">
            <p
              className="reading-font-preview"
              style={{ fontFamily: readingFontStack({ chineseFont: draft.chineseFont, latinFont: draft.latinFont }) }}
            >
              数据合成的方法 · Sidelight 123
            </p>
            <p
              className="reading-font-preview reading-font-code-preview"
              style={{ fontFamily: codeFontStack(draft.codeFont) }}
            >
              {'const light = "Sidelight 123"'}
            </p>
          </div>
          {hasCustomFonts && (
            <div className="dialog-inline reading-font-actions">
              <button type="button" onClick={clearFonts}>
                恢复默认字体
              </button>
            </div>
          )}
        </div>

        {/* issue #4：标题级别标记与自动编号（只是视图 / 输出装饰，不写进 Markdown）；默认闭合，沿用分节折叠 */}
        <details className="settings-group">
          <summary>标题与编号</summary>
          <label className="field field-check">
            <input
              type="checkbox"
              checked={draft.showHeadingLevels}
              onChange={(event) => update({ showHeadingLevels: event.target.checked })}
            />
            <span>在标题左侧显示 H1–H6 级别标记</span>
          </label>
          <p className="field-hint">
            标记只画在编辑视图标题左侧的页边空白，不占正文列、不写进 Markdown。窄窗、缩放后或页边空间不足时自动隐藏（不缩进正文），打印不显示。
          </p>

          <label className="field field-check">
            <input
              type="checkbox"
              checked={draft.headingNumbering}
              onChange={(event) => update({ headingNumbering: event.target.checked })}
            />
            <span>标题自动编号</span>
          </label>
          <p className="field-hint">
            按文档里的标题顺序计算，默认关。编号只出现在编辑视图、预览和 HTML 导出里，不改源 Markdown。
          </p>

          <div className="field heading-template-field">
            <span>各级编号格式（H1–H6 各自一条）</span>
            <div className="heading-template-rows">
              {[1, 2, 3, 4, 5, 6].map((level) => {
                const value = draft.headingNumberTemplates[level - 1] ?? ''
                const valid = isValidHeadingTemplate(value, { allowEmpty: true })
                const example = formatHeadingNumber(headingExampleCounters, level, headingTemplates)
                return (
                  <div className="heading-template-row" key={level}>
                    <label className="heading-template-label" htmlFor={`heading-template-${level}`}>
                      H{level}
                    </label>
                    <input
                      id={`heading-template-${level}`}
                      className="heading-template-input"
                      value={value}
                      maxLength={MAX_HEADING_TEMPLATE_LENGTH}
                      spellCheck={false}
                      placeholder={DEFAULT_HEADING_TEMPLATES[level - 1]}
                      aria-invalid={!valid}
                      aria-describedby={`heading-template-preview-${level}${valid ? '' : ` heading-template-error-${level}`}`}
                      onChange={(event) => setHeadingTemplate(level - 1, event.target.value)}
                    />
                    <span className="heading-template-preview" id={`heading-template-preview-${level}`}>
                      示例：{example.length > 0 ? example : '（该级不显示编号）'}
                    </span>
                    {!valid && (
                      <span className="heading-template-error" id={`heading-template-error-${level}`} role="alert">
                        {`H${level} 模板不合法：需至少一个 {1}–{6} 占位符、不能用其它花括号、最多 ${MAX_HEADING_TEMPLATE_LENGTH} 个字符；保存时回退 H${level} 默认格式。`}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
            <div className="dialog-inline">
              <button
                type="button"
                onClick={() =>
                  update({ headingNumberTemplates: [...DEFAULT_HEADING_TEMPLATES] as HeadingNumberTemplates })
                }
              >
                恢复默认格式
              </button>
            </div>
            <span className="field-hint" id="heading-template-hint" role="status">
              {'用 {1}–{6} 代表各级计数器；高于当前级别或值为 0 的占位符不输出，悬空分隔符自动清理。某级留空＝该级不显示编号，计数器仍递增（下级不跳号）。例如 H1 填「第{1}章」、H2 填「第{1}.{2}节」时显示「第1章」「第1.1节」。'}
            </span>
          </div>
          <p className="field-hint">
            想把编号永久写进文字，用「文件 → 把标题编号写入正文」；那是单独一步，可撤销。
          </p>
        </details>

        {/* 第 89 轮 B-107：8 条命令可改键；其余键位固定。默认闭合，不把面板撑长 */}
        <details className="settings-group">
          <summary>快捷键</summary>
          <p className="field-hint">点右侧键位再按新组合：Esc 取消，Backspace 恢复该条默认。带 Ctrl 或 Alt 的字母、数字、/ 才能改，其余键位固定。</p>
          {KEYBINDING_COMMANDS.map((command) => (
            <div key={command.id} className="field keybinding-row">
              <span>{command.label}</span>
              <button
                type="button"
                className={recording === command.id ? 'keybinding-key is-recording' : 'keybinding-key'}
                title="点击后按新键位"
                onClick={() => {
                  setRecording(command.id)
                  setKeyMessage('')
                }}
                onKeyDown={(event) => onRecordingKeyDown(event, command.id)}
              >
                {recording === command.id ? '按下新键位…' : draft.keybindings[command.id]}
              </button>
            </div>
          ))}
          <div className="dialog-inline">
            <button
              type="button"
              onClick={() => {
                setKeyMessage('已全部恢复默认')
                setRecording(null)
                update({ keybindings: { ...DEFAULT_KEYBINDINGS } })
              }}
            >
              全部恢复默认
            </button>
          </div>
          <p className="field-hint keybinding-status" role="status">
            {keyMessage}
          </p>
        </details>

        {/* 原生的非受控 details：不传 open，React 重渲染时不接管开合，用户展开的状态保留 */}
        <details className="settings-group">
          <summary>接口与模型</summary>
          <label className="field">
            <span>接口地址</span>
            <input
              value={draft.baseUrl}
              onChange={(event) => update({ baseUrl: event.target.value })}
              placeholder="https://api.deepseek.com/v1"
              spellCheck={false}
            />
            <span className="field-hint">协议按 OpenAI 兼容走，DeepSeek、Kimi、智谱、OpenAI、Ollama 都能填。</span>
          </label>

          <label className="field">
            <span>API Key</span>
            <input
              type="password"
              value={draft.apiKey}
              onChange={(event) => update({ apiKey: event.target.value })}
              placeholder="sk-..."
              spellCheck={false}
            />
            {draft.apiKey.trim().length === 0 && <span className="field-hint">填写后可分析、对话和追问。仅配置搜索也能查选中文字。</span>}
          </label>

          <label className="field">
            <span>模型</span>
            <input
              value={draft.model}
              onChange={(event) => update({ model: event.target.value })}
              placeholder="deepseek-chat"
              spellCheck={false}
            />
          </label>

          <label className="field">
            <span>联网核对（可选）</span>
            <span className="field-hint">分析会把选区及相关上下文发给模型，长文包含首尾摘录。开启搜索后，明确事实的关键词会自动发给搜索服务，模型会复核搜索摘要。手动搜索发送所选文字。请求可能计费。</span>
            <select
              value={draft.searchProvider}
              onChange={(event) => update({ searchProvider: event.target.value as Settings['searchProvider'] })}
            >
              <option value="off">不启用</option>
              <option value="tavily">Tavily</option>
              <option value="bocha">博查</option>
              <option value="deepseek">DeepSeek 搜索</option>
            </select>
          </label>

          {draft.searchProvider !== 'off' && (
            <label className="field">
              <span>搜索 API Key</span>
              <input
                type="password"
                value={draft.searchApiKey}
                onChange={(event) => update({ searchApiKey: event.target.value })}
                placeholder={draft.searchProvider === 'deepseek' ? 'sk-…（DeepSeek Key，可与模型 Key 相同）' : 'tvly-… 或博查 key'}
                spellCheck={false}
              />
            </label>
          )}

          {draft.searchProvider === 'deepseek' && (
            <p className="dialog-note">
              使用 DeepSeek 搜索接口，Key 可与模型 Key 相同（当前需单独填写）；按成功请求计费（5 元/1000 次）。
            </p>
          )}
        </details>

        <details className="settings-group">
          <summary>批注提示词</summary>
          <label className="field">
            <span>批注提示词（作者偏好）</span>
            <textarea
              className="dialog-textarea"
              value={draft.userPrompt}
              spellCheck={false}
              onChange={(event) => update({ userPrompt: event.target.value })}
            />
            <span className="field-hint">格式与安全规则内置、不可改；这里只写你自己的偏好与检查重点。</span>
          </label>
          <div className="dialog-inline">
            <button type="button" onClick={() => update({ userPrompt: DEFAULT_USER_PROMPT })}>
              恢复默认
            </button>
          </div>
        </details>

        {invalidEndpoint && <p className="rail-notice is-error" role="alert">请在「接口与模型」里填写有效的 HTTP 或 HTTPS 接口地址，不含账号、查询参数和锚点。</p>}
        <div className="dialog-actions">
          <button type="button" onClick={onShowShortcuts}>
            快捷键
          </button>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" disabled={invalidEndpoint || invalidFonts} onClick={() => onSave(draft)}>
            保存
          </button>
        </div>
      </div>
    </div>
  )
}

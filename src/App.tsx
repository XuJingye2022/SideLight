import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { Extension, type ChainedCommands, type Editor } from '@tiptap/core'
import { Markdown } from '@tiptap/markdown'
import { EditorContent, useEditor } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import { Strike } from '@tiptap/extension-strike'
import { Slice, type Node as PMNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { TextSelection } from '@tiptap/pm/state'
import { closeHistory } from '@tiptap/pm/history'
import { isHistoryTransaction } from 'prosemirror-history'
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table'
import { TaskItem } from '@tiptap/extension-task-item'
import { TaskList } from '@tiptap/extension-task-list'

import { FileMenu } from './components/FileMenu.tsx'
import { FileTree } from './components/FileTree.tsx'
import { InlinePopover } from './components/InlinePopover.tsx'
import { LinkEditor } from './components/LinkEditor.tsx'
const MarginRail = lazy(() =>
  import('./components/MarginRail.tsx').then((module) => ({ default: module.MarginRail })),
)
const PreviewPane = lazy(() =>
  import('./components/PreviewPane.tsx').then((module) => ({ default: module.PreviewPane })),
)
// 第 140 轮 A2：「与打开时相比」从右栏小窗改成顶栏切换的全宽模式。面板与 diffView 仍是懒 chunk，
// 只有点「对比」才下载；App 侧只出接线与按钮。
const RailDiffPanel = lazy(() => import('./components/RailDiffPanel.tsx'))
import { SaveDialog } from './components/SaveDialog.tsx'
import { CloseGuardDialog } from './components/CloseGuardDialog.tsx'

// 查找条与大纲面板只在打开时加载，不占首屏
const FindBar = lazy(() => import('./components/FindBar.tsx').then((module) => ({ default: module.FindBar })))
const Outline = lazy(() => import('./components/Outline.tsx').then((module) => ({ default: module.Outline })))
const QuickOpen = lazy(() => import('./components/QuickOpen.tsx').then((module) => ({ default: module.QuickOpen })))
// 全局搜索只在 Ctrl+Shift+F 打开时加载，不占首屏
const GlobalSearch = lazy(() =>
  import('./components/GlobalSearch.tsx').then((module) => ({ default: module.GlobalSearch })),
)
const SettingsDialog = lazy(() =>
  import('./components/SettingsDialog.tsx').then((module) => ({ default: module.SettingsDialog })),
)
const ShortcutsDialog = lazy(() =>
  import('./components/ShortcutsDialog.tsx').then((module) => ({ default: module.ShortcutsDialog })),
)
const GitDialog = lazy(() =>
  import('./components/GitDialog.tsx').then((module) => ({ default: module.GitDialog })),
)
// 字数明细面板只在点状态栏时加载
const StatsDetail = lazy(() =>
  import('./components/StatsDetail.tsx').then((module) => ({ default: module.StatsDetail })),
)
import { StatusBar } from './components/StatusBar.tsx'
import { StatusGit } from './components/StatusGit.tsx'
import { GitCommitBox, type GitCommitOutcome } from './components/GitCommitBox.tsx'
import { useDialogFocus } from './components/useDialogFocus.ts'
import { gitBranchLabel } from './lib/git.ts'
import { useGitController } from './lib/gitController.ts'
import { deriveGitUi, type GitUiAction, type GitWorkspaceKind } from './lib/gitState.ts'
import { articleExcerpt, checkEvidence, factQuery } from './lib/factCheck.ts'
import { errorCopy, messageOf, streamAnnotations, streamChat, type ChatMessage } from './lib/ai.ts'
import {
  autoVerifyTargets,
  runVerifyPool,
  VERIFY_CONCURRENCY,
  type VerifyState,
} from './lib/autoVerify.ts'
import {
  agentReply,
  buildTextIndex,
  collectDocNotes,
  safeQuoteRange,
  offsetForPosition,
  locateMarkdownLine,
  parseAnnotationStore,
  parseStream,
  readAnnotationStore,
  replaceInWindow,
  resolveAnnotations,
  reviewStatusOnReply,
  writeAnnotationStore,
  type Annotation,
  type AnnotationPriority,
  type AnnotationStore,
  type DocNote,
  type ParsedAnnotation,
  type ReviewStatus,
} from './lib/annotations.ts'
import { cacheKey, readCache, readCacheText, removeCache, writeCache } from './lib/cache.ts'
import { buildChunkContext, buildContext, splitSelection, type Block, type ContextPayload } from './lib/context.ts'
import { AnnotationDecorations, renderAnnotations, renderFind, renderFocus } from './lib/decorations.ts'
import { MathInputRules } from './lib/mathInput.ts'
import { normalizeForBaseline } from './lib/baseline.ts'
import { byRecency, clearHistory } from './lib/reading.ts'
import { useReading } from './lib/useReading.ts'
import { describeSaveFailure, isWriteDenied, writeReasonOf } from './lib/saveError.ts'
import { renameFile, validateDocName } from './lib/rename.ts'
import { inTableAncestry, typingBlockMarkerInCell } from './lib/tableScope.ts'
import { DISCUSS_SYSTEM_PROMPT } from './lib/prompt.ts'
import { activeLosses, baselineLosses, countReferenceDefinitions, hasReferenceDefinitions, lossLabels, type Loss } from './lib/risk.ts'
import { ensureKatex } from './lib/katexLazy.ts'
import { MermaidPreview } from './lib/mermaidPreview.ts'
import { createToc } from './lib/tocRender.ts'
import { migrateAnnotations, migrateRevisions, migrationOf, writeRevision } from './lib/revisions.ts'
import { mathReveal, removeSyntaxBoundaryMark, syntaxDelimiterReveal } from './lib/mathReveal.ts'
import { SidelightBlockMath, SidelightInlineMath, enterMathEdit } from './lib/mathNodeView.ts'
import { SidelightCodeBlock } from './lib/codeBlockLang.ts'
import { hasTocSource } from './lib/toc.ts'
import { createHeadingMarks, headingMarksKey, planHeadingNumberWrites } from './lib/headingMarks.ts'
import { normalizeHeadingNumberTemplates } from './lib/headingNumbers.ts'
import { headingGutterFits } from './lib/headingGutter.ts'
import { disjointMatches, findAll, findText, globalMatchIndex, type Match } from './lib/find.ts'
import { previewIndex, replaceSourceText, revealSource } from './lib/findView.ts'
import { replaceNoticeText } from './lib/findBarState.ts'
import type { SearchHit } from './lib/globalSearch.ts'
// 只借类型：diffView 本体仍只在懒 chunk 里
import type { DiffRow } from './lib/diffView.ts'
import { applyReplacements, type ReplaceRange } from './lib/replaceRanges.ts'
import { extractFootnotes } from './lib/footnotes.ts'
import { splitFrontmatter } from './lib/frontmatter.ts'
import { serializeDocument } from './lib/serializeDocument.ts'
import { escapeHtmlForParse } from './lib/html.ts'
import { inlineMarks } from './lib/inlineHtmlTags.ts'
import { inlineSyntaxMarks } from './lib/inlineSyntax.ts'
import { AdjacentInlineMarks } from './lib/adjacentInlineMarks.ts'
import { EmojiInput } from './lib/emoji.ts'
import { splitTableCellBreaks } from './lib/tableCellBreaks.ts'
import { tableTokenizer, taskListTokenizer, type BlockTokenizer } from './lib/markdownFastPath.ts'
import { pasteCandidate, pastePlan } from './lib/markdownPaste.ts'
import { TaskListInput } from './lib/taskListInput.ts'
import { LinkInput } from './lib/linkInput.ts'
import { DelimiterPair } from './lib/delimiterPair.ts'
import { protectMathPairs } from './lib/math.ts'
import { disableSingleTildeStrike } from './lib/tilde.ts'
import { activeOutlineId, extractOutline, type OutlineItem } from './lib/outline.ts'
import { observerCtor, OBSERVER_DEBOUNCE_MS, POLL_INTERVAL_MS, shouldAutoRefresh, treeSignature, type FileSystemObserverLike } from './lib/autoRefresh.ts'
import { clampFontSize, clampPageZoom, clampSidebarWidth, DEFAULT_SETTINGS, MAX_SIDEBAR_WIDTH, MIN_SIDEBAR_WIDTH, PAGE_ZOOM_STEP } from './lib/settings.ts'
import { matchKeybinding, resolveKeybindings, type Keybindings } from './lib/keybindings.ts'
import { hasKey, loadSettings, saveSettings, type Settings } from './lib/settings.ts'
import { codeFontStack, normalizeFontFamily, readingFontStack } from './lib/readingFont.ts'
import { createSmartTyping } from './lib/smartTyping.ts'
import { countParagraphs, countText, type TextStats } from './lib/wordcount.ts'
import {
  dropHandle,
  fallbackTargets,
  fileFromDrop,
  fileFromHandle,
  flattenFiles,
  freeRootName,
  parentDirectory,
  pickFile,
  pickWorkspace,
  readNode,
  refreshWorkspace,
  saveAsFile,
  workspaceFromHandle,
  writeNode,
  type FileWriteTarget,
  type Workspace,
  type WorkspaceFileNode,
} from './lib/workspace.ts'
import {
  clearAssetCache,
  hostAssetUrl,
  resolveAsset,
  resolveAssetSegments,
  setAssetDocPath,
  setAssetResolver,
  setHostAssetMode,
} from './lib/assetResolve.ts'
import { ResolvingImage } from './lib/assetImage.ts'
import { consumeOpenResult, onExternalOpenFailure } from './lib/externalLink.ts'
import { getHostTransport, type HostTransport } from './lib/hostBridge.ts'
import {
  createFreshFile, recycleWorkspaceFile,
  clearHostWorkspaceSession,
  hostDirectoryHandle,
  hostTokenOf,
  isHostBackedHandle,
  loadHostWorkspaceSession,
  markFsaWorkspace,
  prefersFsaWorkspace,
  restoreLastHostWorkspace,
  restoreHostWorkspace,
  saveHostWorkspaceSession,
  touchHostWorkspace,
} from './lib/hostWorkspace.ts'
import { loadSession, permissionOf, restorePlan, saveSession } from './lib/session.ts'

declare global {
  interface Window {
    /** 宿主与验收脚本读的脏标记与文档名；round-02 跨组契约，随 [dirty, docName] 更新 */
    __slState?: { dirty: boolean; name: string; readOnly?: boolean; viewMode?: 'edit' | 'source' | 'preview' }
  }
}

const DOC_KEY = 'sidelight.doc.v1'

/** 第一次打开时正文就是示例，文档名也说明这一点，别让三处说法互相矛盾 */
const DEMO_DOC_NAME = '示例 · 侧灯.md'

/**
 * 删除线只绑 Mod-Shift-x。Tiptap 自带的 Strike 用 Mod-Shift-s，
 * 和「保存」的 Ctrl+S 家族以及浏览器「另存网页」抢键，必须整条换掉而不是再补一条。
 */
const StrikeShortcut = Strike.extend({
  addKeyboardShortcuts() {
    return { 'Mod-Shift-x': () => this.editor.commands.toggleStrike() }
  },
})

/**
 * 表格序列化去掉首尾换行：Tiptap 的表格 renderMarkdown 自带前后 `\n`，
 * 和文档级 `\n\n` 叠加会每存一次多两行。实测 MarkdownManager 用的是这里注册的扩展。
 */
const ReusableTable = Table.extend({
  // 载入 1 MB 多节点文档时 marked 会在每个块位置调一次 block tokenizer：原实现的 start
  // 一进来就 split 剩下的整篇（实测占 23.8%）。这里换成只看前两行的同义守卫（第 52 轮 B-013）。
  markdownTokenizer: tableTokenizer(Table.config.markdownTokenizer as unknown as BlockTokenizer),
  renderMarkdown(node, helpers) {
    // 用运行时 parent 调原实现：Tiptap 的 this 类型带 name/options/storage，这里只取 parent
    const parent = (this as unknown as { parent: (node: unknown, helpers: unknown) => string }).parent
    return parent
      .call(this, node, helpers)
      .replace(/^\n+/, '')
      .replace(/\n+$/, '')
  },
})

/** 任务列表也按每个块位置被调用一次：原 tokenize 开头 split 全文（实测占 71.1%），套同义守卫 */
const FastTaskList = TaskList.extend({
  markdownTokenizer: taskListTokenizer(TaskList.config.markdownTokenizer as unknown as BlockTokenizer),
})

const SAMPLE = `# 侧灯

这是 Sidelight 的示例文档。左边写，右边批注。
选中一段文字，按 Ctrl + Enter。侧灯会在对应的句子旁边留一条边注。
## 为什么叫侧灯

主灯是人，侧灯只补光。工具不该替你写，只该在你写完一段之后，告诉你哪里还能更清楚。
写作是件要自己完成的事。有三成的人会在第一章放弃；原因往往不是不会写，是不知道自己在写什么。
## 快捷键
- Ctrl + Enter：对选区下批注
- Ctrl + F：查找替换
- Ctrl + B / I：粗体、斜体
- Ctrl + S：保存
`

function readBlocks(editor: Editor): Block[] {
  const blocks: Block[] = []
  editor.state.doc.forEach((node, offset) => {
    blocks.push({ from: offset, to: offset + node.nodeSize, text: node.textContent })
  })
  return blocks
}

function blockPosOf(editor: Editor): number {
  const from = editor.state.selection.$from
  return from.depth >= 1 ? from.before(1) : 0
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('图片读取失败'))
    reader.readAsDataURL(file)
  })
}

/** 失败原因：优先用错误自带的 message，没有就给一句通用的 */
function reasonOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message
  return '原因未知'
}

type SelectionState = {
  chars: number
  /** 选区的字数：中日韩字 + 拉丁词，与字数明细的选区行同口径 */
  words: number
  from: number
  to: number
  source: 'selection' | 'paragraph'
}

/** 全局提示：错误带原因与下一步，且不自动消失。保存成功只进状态栏，不再弹这里的 toast */
type Notice = {
  text: string
  kind: 'info' | 'error'
  action?: { label: string; onClick: () => void }
  /** 多个动作（例如「从列表移除」「重试」）；与 action 可同时存在 */
  actions?: Array<{ label: string; onClick: () => void }>
  /** true 时跳过 6 秒计时器：需要用户处理或常驻的提示一直留着 */
  persist?: boolean
  /** 自定义存活时长（毫秒），优先于默认 6 秒 */
  ttl?: number
}

/** 手动保存成功的状态栏反馈保留时长（毫秒）；自动保存沿用常驻的「已自动保存 HH:MM」 */
const MANUAL_SAVED_HOLD_MS = 3000

/** 宿主 `/__doc` 提供的信息：页面不拿完整路径，只认文件名与元数据 */
type HostDoc = {
  writable: boolean
  fileName: string
  mtime: number
  ready: boolean
}

/** 保存目标：四条路径共用同一个差异门 */
type SaveTarget = 'host' | 'file' | 'saveAs' | 'switch'

type PendingConfirm = {
  normalized: string
  withEol: string
  target: SaveTarget
  losses: Loss[]
  /** 保存成功后执行（例如打开最近项）；取消或失败不执行 */
  after?: () => void
  /** 保存被取消或失败（Git 提交前的保存用它中止提交） */
  onAbort?: () => void
}

/** 宿主文档的解析上限：marked 的行内正则对超长单行会在 8 MB 左右爆栈，这里留余量 */
const MAX_HOST_DOC_LENGTH = 6 * 1024 * 1024
type HostDocResponse = {
  docId?: string
  workspaceToken?: string
  workspacePath?: string
  v?: number
  ok?: boolean
  text?: string
  fileName?: string
  eol?: string
  readOnly?: boolean
  mtime?: number
  error?: string
}

/** 宿主 `/__recent` 的一条：页面只拿 id/seq/name/dir，没有完整路径 */
type RecentItem = { id: string; seq: number; name: string; dir: string }

type RecentState =
  | { kind: 'no-host' }
  | { kind: 'disabled'; reason: string }
  | { kind: 'volatile'; items: RecentItem[]; reason?: string }
  | { kind: 'ok'; items: RecentItem[]; reason?: string }
  | { kind: 'error'; message: string }

/** 宿主错误码 → 用户文案（只映射，不发明新码） */
function recentError(error: string | undefined): string {
  switch (error) {
    case 'STALE':
      return '最近记录已过期，正在刷新。'
    case 'FILE_GONE':
      return '文件不存在或已移动。'
    case 'READONLY':
      return '这个文件只能只读打开。'
    case 'ENCODING':
      return '文件编码无法识别。'
    case 'TOO_LARGE':
      return '文件超过 6 MB，暂不支持。'
    case 'BAD_REQUEST':
      return '请求被拒绝。'
    case 'IO':
      return '读取失败，可能是网络盘或权限问题。'
    case 'NO_STATE_DIR':
      return '最近记录功能不可用（没有可写状态目录）。'
    default:
      return '打开失败，请重试。'
  }
}

/** .NET ticks（100ns，0001 起）→ JS 毫秒；宿主 `/__doc`、`/__draft` 用 ticks */
function ticksToMillis(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return Date.now()
  return value > 1e15 ? Math.round((value - 621355968000000000) / 10000) : value
}

/** 宿主写回的错误码 → 用户能读懂的一句话 */
function hostErrorCopy(code: string): string {
  switch (code) {
    case 'READONLY':
      return '这个文件是只读的，宿主没有写盘。请把文件属性改成可写，或用「另存为」存到别处。'
    case 'FILE_LOCKED':
      return '文件正被别的程序占用，宿主没有写盘。关掉占用它的程序后再重试。'
    case 'PATH_CHANGED':
      return '文件在打开后被外部修改过，为了避免覆盖别人的改动，这次没有写盘。请确认后再重试或另存为。'
    case 'FILE_GONE':
      return '原文件不见了，宿主没有写盘。请用「另存为」保存到新位置。'
    case 'ENCODING':
      return '这个文件的编码没法安全写回（会改动原字节），这次没有写盘。请用「另存为」存成 UTF-8。'
    case 'TOO_LARGE':
      return '文件超过 32 MB，宿主拒绝写回。请用别的编辑器处理，或另存为。'
    case 'EOL_MISMATCH':
      return '换行结构与打开时不一致，宿主拒绝写回，避免整篇换行被改写。请用「另存为」。'
    case 'BAD_REQUEST':
      return '宿主拒绝了这次保存请求（请求格式不对），没有写盘。'
    default:
      return '宿主写回失败，没有写盘。改动还在，可以重试或另存为。'
  }
}


/**
 * 把焦点送回正文：关浮层/关查找后都用它，否则下一次击键掉在 body 上（第 34 轮）
 * 模块级常量：不进 useCallback 依赖数组，也省掉陈旧闭包
 */
const focusEditor = () => requestAnimationFrame(() => document.querySelector<HTMLElement>('.ProseMirror')?.focus())

/**
 * 把焦点送进源码框：进源码后不聚焦，之后打的字全掉在 body 上（第 36 轮）。
 * 选择器与关查找条的 `textarea.source-editor` 一致；rAF 等 setViewMode 挂载完再聚焦。
 * 第 37 轮：按比例落 caret——长文里 caret 停在 0 时，第一次击键会插到文首。
 * ratio 缺省/非法时只聚焦、不动选区（关查找条走这条，一次 Esc 不能丢写作位置）。
 */
const focusSourceEditor = (ratio?: number) =>
  requestAnimationFrame(() => {
    const box = document.querySelector<HTMLTextAreaElement>('textarea.source-editor')
    if (!box) return
    // 先落选区再 focus：这个顺序浏览器会把 caret 滚进视口（反序实测停在文首）
    if (ratio === undefined || !Number.isFinite(ratio)) {
      box.focus()
      return
    }
    const at = Math.round(box.value.length * Math.min(1, Math.max(0, ratio)))
    box.setSelectionRange(at, at)
    box.focus()
  })

/**
 * 焦点按「现在的 DOM」分派：源码框在就进源码框，否则回正文（正文选择器排除预览 pane，
 * 预览不是聚焦目标：它 `contentEditable=false` 且无 `tabindex`，`.focus()` 静默落空）。
 * 给 await 之后用（切视图是异步的，闭包里的 viewMode 已经过期），第 68 轮 B-146 的选文件出口。
 */
const focusCurrentView = () =>
  requestAnimationFrame(() => {
    const source = document.querySelector<HTMLTextAreaElement>('textarea.source-editor')
    if (source) {
      source.focus()
      return
    }
    document.querySelector<HTMLElement>('.ProseMirror:not(.preview-pane)')?.focus()
  })

/**
 * 打开文档之后把焦点送到「切换之后」的视图：载入与切视图都要再走一两次 commit，
 * `await` 之后只排一帧 rAF 会抢在 commit 前面打空（预览→编辑、编辑→源码都实测落空）。
 * 按帧盯到窗口结束：焦点掉回 body（旧视图被卸掉）或还在写作面上时，接回当前视图那一个；
 * 焦点去了别的控件（树行、按钮、对话框）说明用户自己走了，立刻放手。
 * 上限 20 帧（约 0.3 s），与切视图的 `focusWhenShown` 同一套路。
 */
const focusCurrentViewWhenReady = (attempt = 0) => {
  requestAnimationFrame(() => {
    const target =
      document.querySelector<HTMLTextAreaElement>('textarea.source-editor') ??
      document.querySelector<HTMLElement>('.ProseMirror:not(.preview-pane)')
    const active = document.activeElement
    if (active && active !== document.body && !active.closest('textarea.source-editor, .ProseMirror')) return
    if (target) target.focus()
    if (attempt < 20) focusCurrentViewWhenReady(attempt + 1)
  })
}

/** 富文本光标在正文里的相对位置：进源码时按同一比例落 caret（第 37 轮） */
const caretRatioOf = (editor: Editor | null) => {
  if (!editor) return undefined
  const total = Math.max(1, editor.state.doc.content.size)
  return Math.min(1, Math.max(0, editor.state.selection.from / total))
}

export default function App() {
  const [settings, setSettings] = useState<Settings>(() => loadSettings())
  /** 自定义快捷键（第 89 轮 B-107）：窗口 keydown 监听器常驻，键位表从这里读最新值 */
  const keybindingsRef = useRef<Keybindings>(settings.keybindings)
  keybindingsRef.current = settings.keybindings
  const modelReady = hasKey(settings)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  /** issue #5：独立的「文件 → Git…」对话框；不占右栏 tab，关闭即卸载 */
  const [gitOpen, setGitOpen] = useState(false)
  /** 第 143 轮 B1：Ctrl+Alt+E 请求文件菜单打开并聚焦导出组（token 变一次动作一次） */
  const [fileMenuRequest, setFileMenuRequest] = useState(0)
  const [workspace, setWorkspace] = useState<Workspace | null>(null)
  const [treeRefreshing, setTreeRefreshing] = useState(false)
  const [activeFile, setActiveFile] = useState<WorkspaceFileNode | null>(null)
  /** 宿主桥每次渲染取一次；Windows/WK 单例稳定，浏览器为 null */
  const host = getHostTransport()
  const [treeCollapsed, setTreeCollapsed] = useState(false)
  /** 文件侧栏：树形 / 平铺列表两态（第 59 轮 B-102），会话内有效，不落盘 */
  const [fileView, setFileView] = useState<'tree' | 'list'>('tree')
  const [quickOpen, setQuickOpen] = useState(false)
  /** Ctrl+Shift+F 全局搜索（工作区跨文件）：关闭时卸载 */
  const [globalSearch, setGlobalSearch] = useState(false)
  /** 窄窗时页边栏变抽屉：顶栏「批注」开关它 */
  const [railOpen, setRailOpen] = useState(false)
  /** 宽窗右栏宽度（280–520，网格轨的自定义属性）与折叠态（第 140 轮 A1） */
  const [railWidth, setRailWidth] = useState(320)
  const [railCollapsed, setRailCollapsed] = useState(false)
  /** 「与打开时相比」全宽模式（第 140 轮 A2）：只加表面板，diff 数据仍在懒 chunk 里算 */
  const [diffOpen, setDiffOpen] = useState(false)
  const [sidebarTab, setSidebarTab] = useState<'files' | 'outline'>('files')
  const [annotations, setAnnotations] = useState<Annotation[]>([])
  /** 渲染期同步的批注快照：重跑要拿「窗口开始前」那批当可复用池（第 95 轮 B-222） */
  const annotationsRef = useRef<Annotation[]>([])
  annotationsRef.current = annotations
  const [docNotes, setDocNotes] = useState<DocNote[]>([])
  /** 渲染期同步的未定位条目快照：保存时写快照要拿最新的一份（第 99 轮 B-226） */
  const docNotesRef = useRef<DocNote[]>([])
  docNotesRef.current = docNotes
  const [analyzing, setAnalyzing] = useState(false)
  const [discussingId, setDiscussingId] = useState<string | null>(null)
  /**
   * 联网核对状态（第 138 轮）：按批注 id 记「核对中 / 失败」。
   * 分析结束会自动核对（并发 2），卡片显示核对中→出处；成功不留记录，失败才留「重新核对」。
   */
  const [verifyStates, setVerifyStates] = useState<Record<string, VerifyState>>({})
  const [analysisGoal, setAnalysisGoal] = useState('')
  const [unresolved, setUnresolved] = useState(0)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [activeId, setActiveId] = useState<string | null>(null)
  const [selection, setSelection] = useState<SelectionState>({ chars: 0, words: 0, from: 0, to: 0, source: 'paragraph' })
  const [tops, setTops] = useState<Record<string, number>>({})
  /** 卡片区需要为「整体评价」面板让出的高度（栏内 px）：面板 sticky 时才不会压住最后一张卡 */
  const [railSpace, setRailSpace] = useState(0)
  /** 右侧页签：对话 / 批注（第 94 轮 B-221）。默认「批注」——批注是现成能力，先给用户看 */
  const [railTab, setRailTab] = useState<'chat' | 'notes'>('notes')
  /**
   * 修订快照的写入代际（第 124 轮 B-257）：保存成功写完快照就 +1，
   * 「在审」面板开着时据此重读清单——否则自动保存新写的快照要等下次开面板才出现。
   */
  const [revisionEpoch, setRevisionEpoch] = useState(0)
  /**
   * 文档实例计数（第 130 轮 B-261）：每换一篇 +1，对话清空按它判。
   * 不能按 `docName`（basename）判：新建恒 `未命名.md`、异目录同名文档 basename 也相同。
   */
  const [docInstance, setDocInstance] = useState(0)
  const [bubble, setBubble] = useState<{ top: number; left: number } | null>(null)
  const [tick, setTick] = useState(0)
  const [dirty, setDirty] = useState(false)

  /** 普通提示：6 秒后自动消失 */
  const show = useCallback((text: string) => setNotice({ text, kind: 'info' }), [])
  /** 错误提示：中文原因 + 下一步，不自动消失；401/断网给「打开设置」 */
  const fail = useCallback((error: unknown, retry?: () => void) => {
    const copy = errorCopy(error)
    let action: Notice['action']
    if (copy.action === 'settings') action = { label: '打开设置', onClick: () => setSettingsOpen(true) }
    else if (retry) action = { label: '重试', onClick: retry }
    setNotice({ text: copy.text, kind: 'error', action })
  }, [])
  const [outline, setOutline] = useState<OutlineItem[]>([])
  const [activeOutline, setActiveOutline] = useState<string | null>(null)
  const [viewMode, setViewMode] = useState<'edit' | 'source' | 'preview'>('edit')
  const [sourceConfirm, setSourceConfirm] = useState<'restore' | 'exit' | null>(null)
  const [sourceRefCount, setSourceRefCount] = useState(0)
  /** 源码改过字后离开：先绘「正在应用」遮罩，再整篇重解析（第 67 轮 B-144） */
  const [sourceApplying, setSourceApplying] = useState(false)
  const sourceApplyingRef = useRef(false)
  const sourceMode = viewMode === 'source'
  const previewMode = viewMode === 'preview'
  /** 第 140 轮 A2：全宽对比只在编辑视图里成立（源码/预览态切走时由 switchView 收掉） */
  const diffActive = diffOpen && viewMode === 'edit'
  const [sourceText, setSourceText] = useState('')
  const [focusMode, setFocusMode] = useState(false)
  const [typewriterMode, setTypewriterMode] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [risks, setRisks] = useState<string[]>([])
  const [findOpen, setFindOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [replacement, setReplacement] = useState('')
  const [requestedIndex, setMatchIndex] = useState(0)
  const [previewArticle, setPreviewArticle] = useState<HTMLElement | null>(null)
  const [jump, setJump] = useState<{ hit: SearchHit; term: string; snapshot: string } | null>(null)
  /** 查找条的两个开关：会话内有效，不落盘（与 Typora 一致） */
  const [findCaseSensitive, setFindCaseSensitive] = useState(false)
  const [findWholeWord, setFindWholeWord] = useState(false)
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null)
  const eolRef = useRef<'lf' | 'crlf'>('lf')
  const [pendingSwitch, setPendingSwitch] = useState<{
    text: string
    name: string
    file: WorkspaceFileNode | null
    /** 确认之后要做的事（例如「新建」还要先建文件）；没有就直接载入 text */
    after?: () => void
  } | null>(
    null,
  )
  const [linkEdit, setLinkEdit] = useState<{
    text: string
    href: string
    from: number
    to: number
    focus: 'text' | 'href'
    anchor: DOMRect
  } | null>(null)

  // 草稿、文档名、frontmatter 一起恢复，避免刷新后元数据与文件名丢失
  const [initial] = useState(() => {
    const fallback = {
      text: '',
      // 整串原文（含 frontmatter 与脚注定义）；空串表示没有可恢复的原文
      raw: '',
      frontmatter: '',
      footnotes: '',
      name: '未命名.md',
      savedAt: 0,
      readOnly: false,
    }
    try {
      const raw = localStorage.getItem(DOC_KEY)
      if (!raw) return fallback
      const parsed = JSON.parse(raw) as { text?: string; name?: string; savedAt?: number; readOnly?: boolean }
      if (parsed.name === DEMO_DOC_NAME) return fallback
      const text = typeof parsed.text === 'string' ? parsed.text : raw
      const split = splitFrontmatter(text)
      const footnoteSplit = extractFootnotes(split.body)
      return {
        text: footnoteSplit.body,
        // 恢复态也要留下「原文」：整串（不是上面那个 body），否则源码视图会丢 frontmatter（第 45 轮 F1）
        raw: text,
        frontmatter: split.frontmatter,
        footnotes: footnoteSplit.footnotes,
        name: parsed.name ?? '未命名.md',
        savedAt: typeof parsed.savedAt === 'number' ? parsed.savedAt : 0,
        // 宿主 argv 打开的文件是只读的：保存只能另存为，不能假装写回原文件
        readOnly: parsed.readOnly === true,
      }
    } catch {
      return fallback
    }
  })

  const [docName, setDocName] = useState(initial.name)
  /** 顶栏标题就地改名（第 144 轮 A3）：双击标题或「文件 → 重命名文档…」进入，Enter 提交、Esc/blur 取消 */
  const [nameEditing, setNameEditing] = useState(false)
  const [nameDraft, setNameDraft] = useState('')
  const nameInputRef = useRef<HTMLInputElement | null>(null)
  const [readOnly, setReadOnly] = useState(initial.readOnly)
  /** 宿主文档（`/__doc` 成功才有）；null 表示普通浏览器文档 */
  const [hostDoc, setHostDoc] = useState<HostDoc | null>(null)
  const [hostError, setHostError] = useState<string | null>(null)
  /** 宿主草稿比原文件新：先问恢复还是丢弃 */
  const [hostDraftPrompt, setHostDraftPrompt] = useState<{ text: string; mtime: number } | null>(null)
  const [draftRestored, setDraftRestored] = useState(false)
  /** 关窗三选一：宿主请求排队/显示中 */
  const [closeRequested, setCloseRequested] = useState(false)
  const [closeGuardOpen, setCloseGuardOpen] = useState(false)
  /** 自动保存排队与保存状态（状态栏 chip）：saved=自动保存成功，saved-manual=手动保存成功（短暂） */
  const [autoSaveScheduled, setAutoSaveScheduled] = useState(false)
  const [autoSaveState, setAutoSaveState] = useState<
    'idle' | 'saved' | 'saved-manual' | 'manual' | 'failed' | 'external'
  >('idle')
  const [autoSavedAt, setAutoSavedAt] = useState<number | null>(null)
  const manualSavedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 手动保存成功只在状态栏亮一会儿「已保存」，不弹底部 toast、不留常驻提示 */
  const flashManualSaved = useCallback(() => {
    if (manualSavedTimerRef.current) clearTimeout(manualSavedTimerRef.current)
    setAutoSaveState('saved-manual')
    setAutoSavedAt(Date.now())
    manualSavedTimerRef.current = setTimeout(() => {
      manualSavedTimerRef.current = null
      setAutoSaveState((current) => (current === 'saved-manual' ? 'idle' : current))
    }, MANUAL_SAVED_HOLD_MS)
  }, [])
  /** 最近打开：宿主才有的列表；浏览器里保持 no-host，整段不渲染 */
  const [recent, setRecent] = useState<RecentState>({ kind: 'no-host' })
  const [recentStaleId, setRecentStaleId] = useState<string | null>(null)
  /** 冷启动时发现未保存草稿：先问用户保留草稿还是继续打开宿主文件 */
  const [draftPrompt, setDraftPrompt] = useState<{ fileName: string; savedAt: number } | null>(null)
  const hostPayloadRef = useRef<HostDocResponse | null>(null)
  const draftDialogRef = useRef<HTMLDivElement | null>(null)
  /** 等宿主写回结束再切文档的排队（不复制 saving 状态机） */
  const hostSaveWaitersRef = useRef<Array<() => void>>([])
  /** 宿主写回进行中：按钮显示「保存中…」，再按一次只排队一次 */
  const [saving, setSaving] = useState(false)
  /** 宿主写回失败/超时的可见原因（带重试与另存为） */
  const [saveError, setSaveError] = useState<string | null>(null)
  /** 保存成功计数：Git 状态控制器只在保存成功后刷新一次，不随每次按键刷新 */
  const [saveTick, setSaveTick] = useState(0)
  /** 状态栏 Git 小提交框；打开时才挂载 GitCommitBox */
  const [gitCommitOpen, setGitCommitOpen] = useState(false)
  /** 旧 FSA「重新打开文件夹以启用 Git」提示被手动收起时记下的根句柄（换工作区后重新提示） */
  const [gitHintDismissedHandle, setGitHintDismissedHandle] = useState<FileSystemDirectoryHandle | null>(null)
  /** 唯一一套 Git 状态控制器（App 层）：状态栏与 Git 对话框共用，不各自轮询 */
  const gitController = useGitController({ host, token: workspace?.hostToken ?? null, saveTick })
  const { refresh: gitRefresh, init: gitInit, commit: gitCommit, pull: gitPull, push: gitPush } = gitController
  const gitWorkspaceKind: GitWorkspaceKind = workspace ? (workspace.hostToken ? 'host' : 'fsa') : 'none'
  const gitUi = deriveGitUi({
    workspace: gitWorkspaceKind,
    status: gitController.status,
    busy: gitController.busy,
    error: gitController.error,
    unsaved: dirty || saving,
    saving,
    checked: gitController.checked,
  })
  const [frontmatter, setFrontmatter] = useState(initial.frontmatter)
  const [footnotes, setFootnotes] = useState(initial.footnotes)
  const [originalText, setOriginalText] = useState<string | null>(null)
  const [saveWarned, setSaveWarned] = useState(false)
  const [stats, setStats] = useState<TextStats>(() => countText(initial.text))
  /** 源码态字数（第 81 轮 B-139）：逐键不再在渲染里扫全篇，停笔 300 ms 只算一次；null = 还没算过 */
  const [sourceStats, setSourceStats] = useState<TextStats | null>(null)
  // 字数明细面板：null = 关闭；打开时冻结当时的正文与选区文本
  // paragraphs 可选：源码模式解析失败时为 undefined，面板回退到「空行分段」的旧口径
  const [statsDetail, setStatsDetail] = useState<{ text: string; selection: string; paragraphs?: number; frontmatter?: boolean } | null>(null)

  const abortRef = useRef<AbortController | null>(null)
  const verifyControllers = useRef(new Map<string, AbortController>())
  const verifyBatch = useRef(0)
  const retryAnalysis = useRef<(() => void) | null>(null)
  const chatAbortRef = useRef<AbortController | null>(null)
  const railRef = useRef<HTMLDivElement | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const cardRefs = useRef(new Map<string, HTMLElement>())
  /** 第 140 轮 A1：拖宽时直接写这个布局节点的 `--rail-width`（不逐帧 setState） */
  const layoutRef = useRef<HTMLDivElement | null>(null)
  /** 第 146 轮 B1：左栏拖宽时直接写这个节点的 `--sidebar-width`（不逐帧 setState） */
  const sidebarRef = useRef<HTMLDivElement | null>(null)
  /** 折叠/展开后的焦点去向（在 effect 里消费，避免裸 rAF 抢焦点） */
  const pendingRailFocusRef = useRef<'reopen' | 'collapse' | null>(null)
  const railReopenRef = useRef<HTMLButtonElement | null>(null)
  /** 第 143 轮 B1：Esc/关闭对比后焦点回「文件 ▾」（对比已搬进文件菜单，原「对比」钮不再常驻） */
  const diffScrollRef = useRef(0)
  const analyzeRef = useRef<(instruction?: string, target?: {from: number; to: number}) => void>(() => {})
  /** 目录条目的跳转入口（第 58 轮 B-106）：jumpTo 声明在 useEditor 之后，用 ref 转一手 */
  const jumpToRef = useRef<(item: OutlineItem) => void>(() => {})
  const typewriterRef = useRef<() => void>(() => {})
  const sourceBaselineRef = useRef('')
  /** 源码态「现在算不算脏」的同步值：排自动保存的 effect 在 ref 赋值之后，读 state 会晚一拍（第 66 轮 B-143） */
  const sourceDirtyNowRef = useRef(false)
  /** 载入后直接进源码（原文件）：未编辑时不能被富文本序列化基线判成 dirty */
  const sourceOriginalEntryRef = useRef(false)
  /** 进源码前的阅读位置：源码态把编辑视图收成 0 尺寸后 scrollTop 会夹到 0，退出时还回去（第 64 轮 B-115） */
  const sourceScrollTopRef = useRef<number | null>(null)

  /** 进源码模式的唯一入口：seed 源码框与基线，再切视图（漏 seed 会让 Ctrl+S 写空文件） */
  const enterSourceFor = useCallback((text: string, fromLoad = false, caretRatio?: number) => {
    // 载入即源码不算「进源码」：那时 scrollTop 还是上一篇的，退出时还原会跳错位置
    if (!fromLoad && scrollRef.current) sourceScrollTopRef.current = scrollRef.current.scrollTop
    setSourceText(text)
    sourceBaselineRef.current = text
    sourceOriginalEntryRef.current = fromLoad
    setViewMode('source')
    setFocusMode(false)
    setTypewriterMode(false)
    // 载入即源码不抢焦点；用户主动进源码才聚焦，否则之后的击键掉在 body 上（第 36 轮）
    if (!fromLoad) focusSourceEditor(caretRatio)
  }, [])
  /** 保存基线：当前正文与它不等才算脏；载入、保存成功、草稿恢复时更新 */
  const baselineRef = useRef<string | null>(null)
  /**
   * 「与打开时相比」的基线（第 100 轮 B-227）：只在载入/新建时更新，保存与自动保存都不动它。
   * 面板按它算 diff；重新打开同一文件后清零，所以再开面板是空态。
   */
  const openedBaselineRef = useRef<string | null>(null)
  /** 另存为拿到的落点：第二次保存直接写它，不再弹选择器 */
  const saveTargetRef = useRef<FileWriteTarget | null>(null)
  /** 磁盘上现在是什么（第 51 轮 F1）：对得上就不整篇读回旧文件；null 表示不知道 */
  const diskRef = useRef<string | null>(null)
  /** 整页缩放（第 51 轮 B-001）：滚轮/键位连按时要读到刚算出的值，不能等重渲染 */
  const pageZoomRef = useRef(settings.pageZoom)
  /** 「另存为」的入口：提示条上的按钮与文件菜单都用它 */
  const saveAsCopyRef = useRef<() => void>(() => {})
  /**
   * 保存失败时的草稿兜底（第 141 轮）：`writeDraftFallback` 声明在 `performCommit` 之后，
   * 直接引用会 TDZ/闭包过期，按仓库既有写法用 ref 转手（在下面的 ref 赋值块里接上）。
   * 它自己会 catch，调用方不用 await。
   */
  const writeDraftFallbackRef = useRef<(text: string) => void>(() => {})
  /** 当前正文的序列化结果（onUpdate 里做基线比较用，避开 useCallback 的声明顺序） */
  const contentRef = useRef<() => string>(() => '')
  const acceptedRef = useRef<Array<{ annotation: Annotation; from: number }>>([])
  const fileRef = useRef<WorkspaceFileNode | null>(null)
  const workspaceRef = useRef<Workspace | null>(null)
  const openLinkRef = useRef<(anchor: HTMLAnchorElement, pos: number) => void>(() => {})
  const openLinkAtCursorRef = useRef<() => void>(() => {})
  const openMathAtCursorRef = useRef<(block: boolean) => void>(() => {})
  /** 公式插入/建块后立刻进就地编辑（位置 → 是否新建） */
  const enterMathAtRef = useRef<(position: number, isNew: boolean) => void>(() => {})
  const toggleSourceRef = useRef<() => void>(() => {})
  const togglePreviewRef = useRef<() => void>(() => {})
  const switchViewRef = useRef<(next: 'edit' | 'source' | 'preview') => void>(() => {})
  /** 退出源码时组合输入的收尾值：settleSourceComposition 等到 compositionend 之后才读（第 69 轮 B-149） */
  const pendingSourceLiveRef = useRef<string | null>(null)
  const draftTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 宿主草稿：generation 用过期的回包一律丢弃 */
  const draftGenerationRef = useRef(0)
  const draftQueue = useRef(Promise.resolve())
  const enqueueDraft = useCallback((task: () => Promise<void>) => {
    const next = draftQueue.current.then(task)
    draftQueue.current = next.catch(() => {})
    return next
  }, [])
  const draftPendingRef = useRef<{ id: number; generation: number; ack: Promise<void>; resolve: () => void } | null>(null)
  const nextDraftIdRef = useRef(0)
  const draftSuppressedRef = useRef(false)
  const scheduleHostDraftRef = useRef<(text: string) => void>(() => {})
  /** 停笔草稿三支的统一入口（第 66 轮 B-143）：编辑器与源码态共用 */
  const scheduleDraftRef = useRef<(text: string) => void>(() => {})
  /** 作废某篇的停笔草稿（第 81 轮 B-153）：onUpdate 声明处早于 useCallback，用 ref 转手 */
  const discardDraftRef = useRef<(name: string, oldName?: string) => void>(() => {})
  const scheduleAutoSaveRef = useRef<() => void>(() => {})
  const cancelAutoSaveRef = useRef<() => void>(() => {})
  const clearHostDraftRef = useRef<() => Promise<void>>(async () => {})
  /** 同步的「宿主写回在飞」标记：state 下一次渲染才更新，auto 判定要用它 */
  const savingRef = useRef(false)
  /** 删除/刷新期间禁止写盘：generation 在删除前递增，旧请求据此作废 */
  const deletingRef = useRef(false)
  const refreshingRef = useRef(false)
  const autoSaveGenerationRef = useRef(0)
  /** 切换文档请求的序号：等在飞保存期间又发生改名/再次切换时，旧请求作废 */
  const loadEpochRef = useRef(0)
  /** 文档身份代号：切文档/新建/另存为/改名/删除都递增，旧回包据此作废 */
  const activeDocIdRef = useRef(0)
  const pendingRefreshRef = useRef<{ mode?: 'adopt' | 'check' | 'background'; activePath?: string; announce?: boolean } | null>(null)
  const statsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 源码态字数的防抖计时器（第 81 轮 B-139） */
  const sourceStatsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 源码态首个值已经算过：只在进源码态时立即算，之后走防抖；退出源码复位 */
  const sourceStatsSeededRef = useRef(false)
  const deriveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const refreshTreeRef = useRef<
    (options?: { mode?: 'adopt' | 'check' | 'background'; activePath?: string; announce?: boolean }) => Promise<Workspace | null>
  >(async () => null)
  /** 新建空文档在首次手动保存前没有基线：不允许自动保存写盘 */
  const hasSavedBaselineRef = useRef(false)
  const performingCommitRef = useRef<Promise<unknown> | null>(null)
  /** 最近打开：请求 id → resolve；同一行在飞时忽略重复点击 */
  const recentRequestsRef = useRef(new Map<string, (data: { ok?: boolean; error?: string }) => void>())
  const nextRecentIdRef = useRef(0)
  const recentOpeningRef = useRef<string | null>(null)
  const lastClearIdRef = useRef<number | null>(null)
  /** 宿主文档「保存并切换」：save-result ok 后再执行切换/打开最近项 */
  const hostSwitchPendingRef = useRef(false)
  const hostDocRef = useRef<HostDoc | null>(null)
  /** 自动保存：2 秒防抖 + 输入法组合保护 */
  const autoSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** 状态栏「排队中」的同步值：只在 false↔true 时 setState，源码态逐键不再多一次 App 渲染 */
  const autoSaveScheduledRef = useRef(false)
  const composeUntilRef = useRef(0)
  /** 源码框是否正在组合输入：只挡源码态的草稿门，编辑器那条路仍靠 composeUntilRef（第 68 轮 B-145） */
  const sourceComposingRef = useRef(false)
  const autoFailCountRef = useRef(0)
  /** onUpdate 里同步维护，自动保存定时器不读可能过期的 state */
  const dirtyRef = useRef(false)
  /** 对话框/设置开着时自动保存不写盘；定时器拿的是调度那一刻的闭包，只能读 ref（第 41 轮） */
  const pendingSwitchRef = useRef<typeof pendingSwitch>(null)
  const pendingConfirmRef = useRef<typeof pendingConfirm>(null)
  const closeRequestedRef = useRef(false)
  const closeGuardOpenRef = useRef(false)
  const settingsOpenRef = useRef(false)
  const gitOpenRef = useRef(false)
  gitOpenRef.current = gitOpen
  /** Git 提交前保存的等待者：现有保存链成功/取消/失败时调用 finishGitSave */
  const gitSaveWaitRef = useRef<((ok: boolean) => void) | null>(null)
  const railToggleRef = useRef<HTMLButtonElement | null>(null)
  /** 宿主文档模式：onUpdate 不再往 localStorage 写整篇正文（大文件会撑爆配额） */
  const hostModeRef = useRef(false)
  /** 写回状态机：pendingIds + pendingHostSave + saving 是唯一一套 */
  const pendingIdsRef = useRef(new Set<number>())
  /** 宿主写回队列（保存中再按一次只留最新一份）；kind 区分手动保存与自动保存的状态栏反馈 */
  const pendingHostSave = useRef<{ text: string; kind: 'manual' | 'auto' } | null>(null)
  /** 载入时的结构损失基线：只有这些结构以后才可能被拦 */
  const baselineLossesRef = useRef<Loss[]>([])
  /** 文件原文：源码模式在「未编辑」时显示它，保存成功后更新为刚写入的文本 */
  const rawTextRef = useRef<string | null>(null)
  const sentTextRef = useRef<{ id: number; text: string; version?: number; kind: 'manual' | 'auto' } | null>(null)
  const contentVersionRef = useRef(0)
  const savedContentVersionRef = useRef(0)
  const lastResentVersionRef = useRef(-1)
  const readSequence = useRef(0)
  const hostFileId = useRef('')
  const [legacyHighlight, setLegacyHighlight] = useState<{ root: FileSystemDirectoryHandle; path: string } | null>(null)
  const [externalChange, setExternalChange] = useState(false)
  const conflictRef = useRef(false)
  const conflict = useCallback((active: boolean) => {
    conflictRef.current = active
    setExternalChange(active)
    if (active) {
      cancelAutoSaveRef.current()
      setPendingSwitch(null)
      setAutoSaveState('external')
    }
  }, [])
  const annotationsHydratedRef = useRef(false)
  /** 批注写盘防抖（第 129 轮 B-255）：待写的身份在调度那一刻就固定，切篇前 flush */
  const annotationsTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingAnnotationsRef = useRef<{
    host: HostTransport | null
    space: Workspace | null
    path: string | null
    name: string | null
    store: AnnotationStore
  } | null>(null)
  /** 在飞的批注写盘：restoreAnnotationsFor 读档前先等它落地 */
  const annotationsWriteRef = useRef<Promise<void> | null>(null)

  /**
   * 把待写的批注立刻写盘（第 129 轮 B-255）。
   * 旧的 600 ms 防抖靠 effect cleanup 取消：改档 600 ms 内切文档，旧篇的改动被静默丢掉。
   * 这里只读调度时捕获的 pending（host / 目录 / 文件名），失败吞掉（磁盘错不打断用户）。
   * 返回的 promise 在第一个 await 前同步登记进 annotationsWriteRef，切篇入口都看得见。
   */
  const flushAnnotationWrite = useCallback((): Promise<void> => {
    const pending = pendingAnnotationsRef.current
    pendingAnnotationsRef.current = null
    if (annotationsTimerRef.current) {
      clearTimeout(annotationsTimerRef.current)
      annotationsTimerRef.current = null
    }
    if (!pending) return Promise.resolve()
    const promise = (async () => {
      try {
        if (pending.host) {
          pending.host.postMessage({
            v: 1,
            type: 'annotations-save',
            id: `annotations-${Date.now()}`,
            text: JSON.stringify(pending.store),
          })
          return
        }
        if (!pending.space || !pending.path?.includes('/') || !pending.name) return
        const dir = await parentDirectory(pending.space, pending.path).catch(() => null)
        if (!dir) return
        const key = cacheKey(pending.name)
        if (pending.store.annotations.length === 0 && pending.store.notes.length === 0) {
          await removeCache(dir, 'annotations', key, pending.name)
          return
        }
        await writeAnnotationStore(dir, key, pending.store, false)
      } catch {
        // 写不进去只影响下次恢复，用户的正文与批注仍在内存里
      }
    })()
    annotationsWriteRef.current = promise
    return promise
  }, [])

  /** 关窗/卸载时把最后一份批注尽力写掉 */
  useEffect(() => () => void flushAnnotationWrite(), [flushAnnotationWrite])

  /** 所有写 DOC_KEY 的路径共用：宿主模式跳过、>256KiB 不写、配额错误吞掉 */
  const persistDocKey = useCallback((text: string) => {
    if (hostModeRef.current || text.length > 256 * 1024) return
    try {
      localStorage.setItem(DOC_KEY, JSON.stringify({ text, name: docNameRef.current, savedAt: Date.now() }))
    } catch {
      // 配额满/禁用：只保留内存
    }
  }, [])
  /**
   * 停笔草稿三支（第 66 轮 B-143）：localStorage（≤256 KiB）/ 宿主草稿 / `.sidelight/drafts` 2,500 ms。
   * 编辑器在 onUpdate 的 300 ms 回调里调用；源码态没有编辑器事务，由源码 effect 直接传原文。
   */
  const scheduleDraft = useCallback(
    (text: string) => {
      // 第 68 轮 B-145：源码框正在组合输入时不写草稿（那时 sourceText 里是未提交的拼音）。
      // 门只开在源码态：编辑器自己的组合保护在 composeUntilRef 那条路上，这里一起关会丢编辑器草稿。
      if (sourceMode && sourceComposingRef.current) return
      // 宿主文档不写 localStorage：大文件会撑爆配额，正文由宿主保管
      if (!hostModeRef.current && text.length <= 256 * 1024) {
        persistDocKey(text)
      }

      // 宿主文档：草稿交给宿主写到文档同目录的 .sidelight/drafts
      if (hostModeRef.current) {
        draftSuppressedRef.current = false
        scheduleHostDraftRef.current(text.replace(/\r\n/g, '\n'))
      }

      // 有磁盘目录时，再往 .sidelight/drafts 写一份。
      const file = fileRef.current
      const space = workspaceRef.current
      if (file?.path.includes('/') && space) {
        if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
        draftTimerRef.current = setTimeout(() => {
          void enqueueDraft(async () => {
            // 保存成功会清掉这个计时器并推进代际；已经在飞的一轮要在每个 await 后自己复查。
            const targetPath = file.path
            const generation = draftGenerationRef.current
            const stale = () =>
              !dirtyRef.current ||
              fileRef.current?.path !== targetPath ||
              deletingRef.current ||
              generation !== draftGenerationRef.current
            if (stale()) return
            const dir = await parentDirectory(space, file.path)
            if (!dir || stale()) return
            const key = cacheKey(file.name)
            await writeCache(dir, 'draft', key, text)
          }).catch(() => {})
          // 第 63 轮 B1（B-120）：2 s 自动保存先跑，成功会清掉这个计时器；这里只做兜底。
          // 原来 800 ms 会让每次停笔先写一份整篇草稿（kb100 实测两次整篇写盘共 72,057 B）。
        }, 2500)
      }
    },
    [persistDocKey, sourceMode],
  )
  // 写入前比较内容，时间戳和大小相同也不能证明文件没变。
  const rememberDisk = useCallback((text: string | null, handle?: FileSystemFileHandle | null) => {
    diskRef.current = handle ? text : null
  }, [])

  const saveTimersRef = useRef(new Map<number, ReturnType<typeof setTimeout>>())
  const nextSaveIdRef = useRef(0)
  const sendHostSaveRef = useRef<(text: string, kind?: 'manual' | 'auto') => void>(() => {})
  const hostSaveSuccessRef = useRef<(id: number, payload: { mtime?: number }) => void>(() => {})

  /** 写回还没结束就切文档：等回包或超时再放行，避免旧回包清掉新文档的 dirty */
  const waitForHostSave = useCallback(
    () =>
      new Promise<void>((resolve) => {
        if (pendingIdsRef.current.size === 0) {
          resolve()
          return
        }
        hostSaveWaitersRef.current.push(resolve)
      }),
    [],
  )

  const flushHostSaveWaiters = useCallback(() => {
    if (pendingIdsRef.current.size > 0) return
    const waiters = hostSaveWaitersRef.current.splice(0)
    for (const resolve of waiters) resolve()
  }, [])

  /** 删除前等在飞的手动/自动保存结束；最多 2 秒 */
  const waitForCommit = useCallback(async () => {
    const inFlight = performingCommitRef.current
    if (inFlight) {
      await Promise.race([inFlight.catch(() => undefined), new Promise<void>((resolve) => setTimeout(resolve, 2000))])
    }
    await Promise.race([waitForHostSave(), new Promise<void>((resolve) => setTimeout(resolve, 2000))])
  }, [waitForHostSave])

  useEffect(() => {
    fileRef.current = activeFile
  }, [activeFile])

  useEffect(() => {
    workspaceRef.current = workspace
  }, [workspace])

  /** 文档所在目录的句柄，用来在 .sidelight 里写缓存；示例与单文件打开时拿不到 */
  const cacheDirFor = useCallback(async (): Promise<FileSystemDirectoryHandle | null> => {
    const space = workspaceRef.current
    const file = fileRef.current
    if (!space || !file?.path.includes('/')) return null
    return parentDirectory(space, file.path)
  }, [])
  const insertImageRef = useRef<(file: File, pos?: number) => void>(() => {})
  const imageQueue = useRef(Promise.resolve())
  const imageInputRef = useRef<HTMLInputElement | null>(null)
  const frontmatterRef = useRef(initial.frontmatter)
  const footnotesRef = useRef(initial.footnotes)
  const docNameRef = useRef(initial.name)
  const switchDialogRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    frontmatterRef.current = frontmatter
  }, [frontmatter])

  useEffect(() => {
    footnotesRef.current = footnotes
  }, [footnotes])

  useEffect(() => {
    docNameRef.current = docName
  }, [docName])

  // 跨组契约：宿主与验收脚本从这里读脏标记，不看编辑器内部状态
  useEffect(() => {
    window.__slState = { dirty, name: docName, readOnly, viewMode }
  }, [dirty, docName, readOnly, viewMode])

  // 主题：设置变化时同步到 <html data-theme>；取消对话框也靠这里还原到已保存值
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme)
  }, [settings.theme, settingsOpen])

  // 标题只在这里写：宿主文档、切换、改名、另存为都改 docName，标题跟着它
  useEffect(() => {
    document.title = `${docName} — Sidelight`
  }, [docName])

  // 宿主文档：只留引用，标题由上面那个 effect 统一跟 docName
  useEffect(() => {
    hostDocRef.current = hostDoc
  }, [hostDoc])

  useEffect(() => {
    dirtyRef.current = dirty
  }, [dirty])

  // 切换文档的确认框与另外两个对话框共用一套焦点逻辑
  useDialogFocus(pendingSwitch !== null, switchDialogRef)

  /** 关上窄窗抽屉，并把焦点还给顶栏「批注」按钮 */
  const closeRail = useCallback(() => {
    setRailOpen(false)
    railToggleRef.current?.focus()
  }, [])

  const openRail = useCallback(() => {
    setRailOpen(true)
    // 第 126 轮 A2：字数明细（z 40）在抽屉背板（z 44）下面，两个永不同时在场
    setStatsDetail(null)
    // 抽屉渲染出来再把焦点送进去，键盘用户才不会掉在背景里
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.rail-close')?.focus())
  }, [])

  /* ---------- 第 140 轮 A1：宽窗右栏折叠 / 展开 ---------- */

  const collapseRail = useCallback(() => {
    pendingRailFocusRef.current = 'reopen'
    setRailCollapsed(true)
  }, [])

  const expandRail = useCallback(() => {
    pendingRailFocusRef.current = 'collapse'
    setRailCollapsed(false)
  }, [])

  // 折叠后焦点交给右缘的展开钮，展开后回到栏头折叠钮：等 DOM 落地再聚焦（不裸 rAF）
  useEffect(() => {
    const want = pendingRailFocusRef.current
    if (want === null) return
    pendingRailFocusRef.current = null
    if (want === 'reopen') railReopenRef.current?.focus()
    else document.querySelector<HTMLElement>('.rail-collapse')?.focus()
  }, [railCollapsed])

  /* ---------- 第 140 轮 A2：全宽「对比」 ---------- */

  const openDiff = useCallback(() => {
    // 进出面板会把编辑块收成 hidden（滚动高度归 0）：先记阅读位置，关掉时还原（P2-5）
    diffScrollRef.current = scrollRef.current?.scrollTop ?? 0
    setRailOpen(false)
    setDiffOpen(true)
  }, [])

  const closeDiff = useCallback(() => {
    setDiffOpen(false)
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = diffScrollRef.current
      document.querySelector<HTMLElement>('.file-menu-trigger')?.focus()
    })
  }, [])

  // 换篇就收掉：面板里是上一篇的行，点行会拿新正文选中错句（P1-1）
  useEffect(() => {
    setDiffOpen(false)
  }, [docInstance])

  /** 文件 → 视图五项（第 143 轮 B1）：与原工具栏四钮同一条实现，源码/预览仍走 switchView */
  const toggleViewFromMenu = useCallback(
    (id: 'diff' | 'focus' | 'typewriter' | 'source' | 'preview') => {
      if (id === 'diff') {
        if (diffOpen) closeDiff()
        else openDiff()
        return
      }
      if (id === 'focus') {
        setFocusMode((value) => !value)
        return
      }
      if (id === 'typewriter') {
        setTypewriterMode((value) => !value)
        requestAnimationFrame(() => typewriterRef.current())
        return
      }
      if (id === 'source') {
        const entering = !sourceMode
        toggleSourceRef.current()
        // 菜单项点完就卸载：键盘用户直接落进源码框，不然焦点回 body 打不了字
        if (entering) requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('textarea.source-editor')?.focus())
        return
      }
      togglePreviewRef.current()
    },
    [closeDiff, diffOpen, openDiff, sourceMode],
  )

  // 智能标点开关走 ref：把 settings 放进 useEditor 依赖会重建编辑器、丢撤销栈
  const smartPunctRef = useRef(true)
  useEffect(() => {
    smartPunctRef.current = settings.smartPunctuation
  }, [settings.smartPunctuation])
  const smartTypingExtension = useMemo(() => createSmartTyping({ isEnabled: () => smartPunctRef.current }), [])

  // 目录 `[TOC]`（第 58 轮 B-106）：widget 只挂渲染，不改正文；原文只有转义写法时不挂。
  // rawTextRef 是「文件原文」，打开时由载入链写入、保存成功后更新，转义判定用它。
  const tocExtension = useMemo(
    () => createToc({ onJump: (item) => jumpToRef.current(item), original: () => rawTextRef.current }),
    [],
  )

  // issue #4：标题级别标记与自动编号（只挂视图装饰，不改 schema / 序列化）。
  // 设置走 ref：改设置不重建编辑器（否则丢撤销栈），由下面的 effect 派 refresh meta 让插件重算装饰。
  const headingOptionsRef = useRef({
    showLevels: settings.showHeadingLevels,
    numbering: settings.headingNumbering,
    templates: settings.headingNumberTemplates,
  })
  const headingMarksExtension = useMemo(() => createHeadingMarks(() => headingOptionsRef.current), [])
  /** 标题级别药丸是否放在标题块左侧的页边（实测空间够 + 宽屏 + 非打印才显示；见下面的测量 effect） */
  const [headingGutter, setHeadingGutter] = useState(false)

  // 快捷行内语法（第 55 轮 B-101）同理：三个 mark 常驻 schema，开关只改解析与输入规则，不重建编辑器。
  // 已经打开的文档不重排；下一次解析（打开/拖入文档）或下一次手打（第 84 轮 B-214）才按当前开关决定认不认 `==a==`。
  const inlineSyntaxRef = useRef(settings.inlineSyntax)
  useEffect(() => {
    inlineSyntaxRef.current = settings.inlineSyntax
  }, [settings.inlineSyntax])
  const inlineSyntaxExtensions = useMemo(() => inlineSyntaxMarks(() => inlineSyntaxRef.current), [])

  const shortcutExtension = useMemo(
    () =>
      Extension.create({
        name: 'sidelightShortcut',
        priority: 1000,
        addKeyboardShortcuts: () => ({
          'Mod-Enter': () => {
            analyzeRef.current()
            return true
          },
        }),
      }),
    [],
  )

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ strike: false, codeBlock: false }),
      StrikeShortcut,
      // 中文紧贴 `**粗体**` / `*斜体*` / `~~删除线~~` 时补上 Tiptap 默认规则漏掉的前导边界
      AdjacentInlineMarks,
      // 代码块换 NodeView：右上角显示语言、点开可换（第 91 轮 B2）；schema 名与 Markdown 序列化不变
      SidelightCodeBlock,
      ResolvingImage.configure({ allowBase64: true }),
      // 行内公式就地编辑的 NodeView（第 90 轮 A1）；块级公式块内直接编辑 TeX + 实时预览（第 91 轮 B1）
      SidelightInlineMath,
      SidelightBlockMath,
      // 公式 atom 被选中时露出 `$…$` / `$$…$$` 源码（第 73 轮 B-156）：装饰只挂编辑视图
      mathReveal(),
      // `==高亮==` / `^上标^` / `~下标~` 的定界符随选区露出，贴边处可删掉对应格式
      syntaxDelimiterReveal(),
      // 表头边界可拖拽改列宽（第 37 轮）：columnResizing 插件已在静态依赖里，JS 增量 0
      ReusableTable.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      FastTaskList,
      // 去掉 TaskItem 自带的 `[ ] ` 输入规则：它在 listItem 里恒失败（没有 group），却会在
      // 普通段落里把字面 `[ ] ` 变成任务项（Typora 不会）。任务项改由 TaskListInput 在
      // 无序列表里建，单打 `[ ] ` 保持字面。
      TaskItem.extend({ addInputRules: () => [] }).configure({ nested: true }),
      TaskListInput,
      // 行内 HTML 白名单（第 47 轮）：kbd/mark/sub/sup 四种真成对标签在编辑视图与预览里成为真样式，
      // 保存仍写回原标签；其余标签照旧走实体与 repairHtml 的保真路径
      ...inlineMarks,
      // 快捷行内语法（第 55 轮 B-101，第 75 轮起默认开）：`==高亮==` / `^上标^` / `~下标~`，设置里可关
      ...inlineSyntaxExtensions,
      Markdown.configure({ indentation: { style: 'space', size: 2 } }),
      AnnotationDecorations,
      MermaidPreview,
      tocExtension,
      // issue #4：标题 H1–H6 标记 + 可选自动编号；纯装饰，不进 Markdown / 复制 / 序列化
      headingMarksExtension,
      shortcutExtension,
      smartTypingExtension,
      MathInputRules.configure({
        onBlockCreated: (position) => enterMathAtRef.current(position, true),
        onBlockedTable: () => show('表格单元格里不能放块级公式：Markdown 表格只装行内内容'),
      }),
      // emoji 短码（第 88 轮 B-106）：手打 `:smile:` 当场换成 😄（20 枚映射）。
      // 旧文档里的字面短码不转换；代码围栏与行内代码由输入规则插件的既有守卫挡住。
      EmojiInput,
      // 手打的行内链接（第 84 轮 B-124）：收尾 `)` 是被智能配对「越过」的，输入规则收不到，
      // 所以用 appendTransaction 判「光标刚跨过收尾 )」，命中就把定界符收成 link mark
      LinkInput,
      // 已存定界符对后填（第 93 轮 B1）：先打 `$$` 再回头填内容，输入规则的尾锚定永远收不到。
      // 插件记下「这一次打字碰过」的定界符对，光标离开 / 回车 / 失焦时收成公式或行内语法
      DelimiterPair.configure({ inlineSyntax: () => inlineSyntaxRef.current }),
    ],
    content: '',
    contentType: 'markdown',
    editorProps: {
      attributes: { class: 'editor doc-body', spellcheck: 'false', 'aria-label': '正文编辑器' },
      /**
       * 表格单元格里手打块级标记（`# 标题` / `> 引用` / `- 列表`）不造块（第 52 轮 B-007）。
       * 输入规则看到「块首标记 + 空格」会把段落换成 heading/blockquote/list，但 Markdown 表格
       * 只装行内内容，存盘时这些块会把表格结构写坏。这里只在「给标记补空格」这一下自己插字，
       * 其余输入一律返回 false 交回输入规则（正文里的 `# ` 照常变标题）。
       * editorProps 是 EditorView 的直连 props，优先于插件 props，所以能在 inputRules 之前拦下。
       */
      handleTextInput: (view, from, to, text) => {
        if (text !== ' ') return false
        const $from = view.state.selection.$from
        if (from < $from.start() || from > $from.end()) return false
        const names: string[] = []
        for (let depth = $from.depth; depth > 0; depth -= 1) names.push($from.node(depth).type.name)
        const before = $from.parent.textBetween(0, from - $from.start())
        if (!typingBlockMarkerInCell(names, before)) return false
        view.dispatch(view.state.tr.insertText(text, from, to))
        return true
      },
      handleKeyDown: (view, event) => {
        // 表格范围判据与 window 层、公式块守卫共用（第 48 轮）：这里只把祖先名收集起来
        const names: string[] = []
        for (let depth = view.state.selection.$from.depth; depth > 0; depth -= 1) {
          names.push(view.state.selection.$from.node(depth).type.name)
        }
        const inTable = inTableAncestry(names)
        const mod = event.ctrlKey || event.metaKey
        if (
          !event.isComposing &&
          !view.composing &&
          !mod &&
          !event.altKey &&
          !event.shiftKey &&
          (event.key === 'Backspace' || event.key === 'Delete')
        ) {
          const tr = removeSyntaxBoundaryMark(view.state, event.key)
          if (tr) {
            event.preventDefault()
            view.dispatch(tr)
            return true
          }
        }
        if (inTable && mod && event.key === 'Enter') {
          event.preventDefault()
          editor?.chain().focus().addRowAfter().run()
          return true
        }
        // 只认 Ctrl+L：Ctrl+Shift+L 是侧栏开关（window 层），不能顺手删一行（第 48 轮）
        if (inTable && mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === 'l') {
          event.preventDefault()
          editor?.chain().focus().deleteRow().run()
          return true
        }
        // 列表内 Tab / Shift+Tab：缩进 / 反缩进。表格优先（上面已返回），
        // 文档开头的 Tab 仍留给 skip link（那里不在列表项里）
        if (event.key === 'Tab' && !inTable && !event.isComposing) {
          let listKind: 'listItem' | 'taskItem' | null = null
          for (let depth = view.state.selection.$from.depth; depth > 0; depth -= 1) {
            const name = view.state.selection.$from.node(depth).type.name
            if (name === 'listItem' || name === 'taskItem') {
              listKind = name
              break
            }
          }
          if (listKind) {
            event.preventDefault()
            if (event.shiftKey) editor?.chain().focus().liftListItem(listKind).run()
            else editor?.chain().focus().sinkListItem(listKind).run()
            return true
          }
        }
        if (event.key !== 'Tab' || event.shiftKey || event.isComposing) return false
        // 表格里保留默认 Tab（跳格）
        if (inTable) return false
        event.preventDefault()
        const { from, to } = view.state.selection
        // 文档开头保留给 skip link：不清掉无障碍入口
        if (from === 1 && to === 1) return false
        view.dispatch(view.state.tr.insertText('  ', from, to))
        return true
      },
      handleDrop: (_view, event, _slice, moved) => {
        if (moved) return false
        const files = Array.from(event.dataTransfer?.files ?? []).filter((file) => file.type.startsWith('image/'))
        if (files.length === 0) return false
        event.preventDefault()
        const pos = _view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos
        for (const file of files) insertImageRef.current(file, pos)
        return true
      },
      /**
       * 粘贴（第 92 轮 A1，用户缺陷 1）：图片照旧插图；纯文本 Markdown 走打开文档那条解析链，
       * 把节点/标记插进光标处。判不了、解析异常、表格里要插块、代码里粘贴，一律返回 false
       * 交回 PM 自己的粘贴链——不抢它本来能做的富文本粘贴（含编辑器内部复制）。
       */
      handlePaste: (view, event) => {
        const data = event.clipboardData
        const files = Array.from(data?.files ?? []).filter((file) => file.type.startsWith('image/'))
        if (files.length > 0) {
          event.preventDefault()
          for (const file of files) insertImageRef.current(file)
          return true
        }
        const text = data?.getData('text/plain') ?? ''
        const html = data?.getData('text/html') ?? ''
        if (!pasteCandidate({ text, html, fileCount: data?.files?.length ?? 0 })) return false
        const state = view.state
        const { $from, from, to } = state.selection
        // 代码块（spec.code）与行内代码里保持字面：粘进围栏就是要粘代码，不能再解析
        const codeMark = state.schema.marks.code
        if ($from.parent.type.spec.code || (codeMark && codeMark.isInSet($from.marks()))) return false
        try {
          // 与 setMarkdown 同一条链：公式先预取 KaTeX，单波浪号不当删除线，标签形状的 < 先转实体
          if (/\$\$|\$[^$\n]+\$/.test(text)) void ensureKatex().catch(() => undefined)
          const manager = editor?.markdown ?? editor?.storage.markdown?.manager
          if (!manager) return false
          disableSingleTildeStrike(manager, () => inlineSyntaxRef.current)
          const parsed = splitTableCellBreaks(manager.parse(escapeHtmlForParse(protectMathPairs(text))))
          const names: string[] = []
          for (let depth = $from.depth; depth > 0; depth -= 1) names.push($from.node(depth).type.name)
          const plan = pastePlan(parsed, { inTextblock: $from.parent.isTextblock, inTable: inTableAncestry(names) })
          if (plan === 'literal') return false
          const node = state.schema.nodeFromJSON(parsed)
          const tr = state.tr
          let insertFrom = from
          let insertTo = to
          // 空段落里粘块级内容：连那个空段落一起换掉，别在开头留一个空行（与 insertContentAt 同口径）
          if (plan === 'blocks' && from === to && $from.parent.isTextblock && $from.parent.childCount === 0) {
            insertFrom -= 1
            insertTo += 1
          }
          let inserted = 0
          if (plan === 'inline') {
            const inline = node.firstChild?.content
            if (!inline) return false
            tr.replaceWith(insertFrom, insertTo, inline)
            inserted = inline.size
          } else {
            // 首块是段落、光标又在段落中间时开一个口：粘贴起点就地续写，段中粘两段 = 前文+第一段 / 第二段 / 后文。
            // 标题、段首、表格与空段落都不开口；尾块也不开口：光标后面那段原文另起一段，不让旧文字粘进粘贴内容
            const blocks = node.content
            const joinsBackward =
              $from.parent.type.name === 'paragraph' && $from.parentOffset > 0 && node.firstChild?.type.name === 'paragraph'
            tr.replaceRange(insertFrom, insertTo, new Slice(blocks, joinsBackward ? 1 : 0, 0))
            inserted = blocks.size
          }
          tr.setMeta('uiEvent', 'paste')
          // 一次粘贴单独成一步撤销：不并进前面的打字/智能标点历史（plan-review P2-3）
          closeHistory(tr)
          const caret = Math.min(insertFrom + inserted, tr.doc.content.size)
          tr.setSelection(TextSelection.near(tr.doc.resolve(caret), 1))
          view.dispatch(tr.scrollIntoView())
          event.preventDefault()
          return true
        } catch {
          return false
        }
      },
      handleClick: (_view, pos, event) => {
        const target = event.target as HTMLElement | null
        if (!target) return false
        const anchor = target.closest('a')
        if (anchor) {
          event.preventDefault()
          openLinkRef.current(anchor as HTMLAnchorElement, pos)
          return true
        }
        // 公式不再走这里：行内由 NodeView 的 mousedown 进就地编辑，
        // 块级由上游 NodeView 自己的 click 处理（第 90 轮 A1）
        return false
      },
    },
    onUpdate: ({ editor: current, transaction }) => {
      // 载入文档的那次替换带 addToHistory:false，不算用户改动。
      if (transaction?.getMeta('addToHistory') === false) return
      // 脏标记（第 56 轮 B-116）：同步路径只置脏，逐键不再做全文序列化（100 KB ~10 ms、1 MB ~51 ms）。
      // 与保存基线的比较挪进下面 300 ms 回调，由它双向纠正（撤销回原样还是自动变干净）。
      if (baselineRef.current !== null && !dirtyRef.current) {
        dirtyRef.current = true
        setDirty(true)
      }
      if (statsTimerRef.current) clearTimeout(statsTimerRef.current)
      statsTimerRef.current = setTimeout(() => {
        statsTimerRef.current = null
        setOutline(extractOutline(current.state.doc))
        setStats(countText(current.state.doc.textContent))
      }, 180)

      // 正文派生物（markdown/正则修复/draft）延后 300ms，避免每个键都做全文正则
      if (deriveTimerRef.current) clearTimeout(deriveTimerRef.current)
      deriveTimerRef.current = setTimeout(() => {
        deriveTimerRef.current = null
        // 脏 = 当前正文与保存基线不等：撤销回原样会自动变干净，不再要求必存一次
        const draft = contentRef.current()
        if (baselineRef.current !== null) {
          const dirtyNow = draft.replace(/\r\n/g, '\n') !== baselineRef.current
          if (dirtyNow !== dirtyRef.current) {
            dirtyRef.current = dirtyNow
            setDirty(dirtyNow)
            // 撤销回基线（第 81 轮 B-153）：翻转成「干净」之后 requestSave 与 runAutoSave 都在
            // 脏标记门早退，模态期间落下的残草稿只有这里能清掉。
            if (!dirtyNow) discardDraftRef.current(docNameRef.current)
          }
        }
        scheduleDraftRef.current(draft)
      }, 300)

      // 停笔 2 秒自动保存（默认开；有结构损失/输入法组合/模态时不动）
      scheduleAutoSaveRef.current()
    },
    onSelectionUpdate: ({ editor: current }) => {
      const { from, to } = current.state.selection
      const context = buildContext(readBlocks(current), from, to)
      const selected = from === to ? '' : current.state.doc.textBetween(from, to, '\n')
      // 只扫一遍：同一个字符串不能调两次 countText（全选 1 MB 时会白扫 1 MB）
      const selectedStats = selected.length > 0 ? countText(selected) : null
      setSelection({
        chars: context.selection.length,
        words: selectedStats ? selectedStats.cjk + selectedStats.words : 0,
        from,
        to,
        source: context.source,
      })
      setActiveOutline(activeOutlineId(extractOutline(current.state.doc), from))
      requestAnimationFrame(() => typewriterRef.current())
    },
  })
  const reading = useReading(editor, scrollRef, workspace?.rootHandle)
  const resumeView = useCallback((text: string) => (mode: 'source' | 'preview') => {
    if (dirtyRef.current || rawTextRef.current !== text) return
    if (mode === 'source') enterSourceFor(text, true)
    else if (!hasReferenceDefinitions(text)) {
      setSourceText(text)
      setViewMode('preview')
      setFocusMode(false)
      setTypewriterMode(false)
    }
  }, [enterSourceFor])
  // issue #4：设置里的标题显示改了 → 更新 ref（插件每次 apply 现读），再派一条 refresh meta 让插件重算装饰。
  // 不用 addToHistory / docChanged 的事务不置脏；签名没变时 apply 只回上一个 state，不白扫文档。
  useEffect(() => {
    headingOptionsRef.current = {
      showLevels: settings.showHeadingLevels,
      numbering: settings.headingNumbering,
      templates: settings.headingNumberTemplates,
    }
    if (!editor || editor.isDestroyed) return
    editor.view.dispatch(
      editor.state.tr.setMeta(headingMarksKey, { refresh: true }).setMeta('addToHistory', false),
    )
  }, [editor, settings.showHeadingLevels, settings.headingNumbering, settings.headingNumberTemplates])

  // 0.35.0 反馈①：标题级别药丸放在标题块左侧的页边空白（绝对定位），按实测的左侧可用空间决定显隐。
  // 可用空间 = 正文列左缘 − 编辑区可视左缘（main.doc-scroll），除以 html 上的 --page-zoom 抵消 #root 的整页 zoom，
  // 再与 headingGutterFits 的需求（药丸宽 2.15rem + gap 6px + 余量 2px）比较；只在布尔翻转时 setState。
  // ResizeObserver 盯 scroller（侧栏拖动 / 窗口 / 缩放改宽）、layout、column 与 margin-rail（右栏拖动改宽）；
  // 右栏在列已到顶宽时只让列平移、列自身尺寸不变，所以还要用 MutationObserver 盯 layout 的 style/class 变化
  // （MarginRail 拖拽期间只写 layout.style 的 --rail-width）。药丸是绝对定位，显隐不改变列宽，不会反馈循环。
  useEffect(() => {
    const layout = layoutRef.current
    const scroller = scrollRef.current
    if (!layout || !scroller) return
    const measure = () => {
      const column = layout.querySelector<HTMLElement>('.doc-column')
      if (!column) return
      const scrollerRect = scroller.getBoundingClientRect()
      const columnRect = column.getBoundingClientRect()
      // 整页缩放在 #root 上（--page-zoom），rect 是缩放后的视口像素；除回去换成布局 CSS px 再和 rem 药丸宽比
      const zoomValue = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-zoom'))
      const zoom = Number.isFinite(zoomValue) && zoomValue > 0 ? zoomValue : 1
      const available = (columnRect.left - scrollerRect.left) / zoom
      const rootFont = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
      const next = headingGutterFits(available, window.innerWidth, rootFont)
      setHeadingGutter((previous) => (previous === next ? previous : next))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    observer.observe(layout)
    const column = layout.querySelector<HTMLElement>('.doc-column')
    if (column) observer.observe(column)
    let rail: HTMLElement | null = null
    const attachRail = () => {
      const nextRail = layout.querySelector<HTMLElement>('.margin-rail')
      if (!nextRail || nextRail === rail) return
      if (rail) observer.unobserve(rail)
      rail = nextRail
      observer.observe(rail)
    }
    attachRail()
    const mutations = new MutationObserver(() => {
      attachRail()
      measure()
    })
    mutations.observe(layout, { attributes: true, attributeFilter: ['style', 'class'], childList: true })
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      mutations.disconnect()
      window.removeEventListener('resize', measure)
    }
  }, [
    editor,
    viewMode,
    railWidth,
    railCollapsed,
    settings.sidebarWidth,
    settings.pageZoom,
    settings.fontSize,
    treeCollapsed,
    diffActive,
  ])

  // setContent 走 markdown 时会先转 HTML，行内 HTML 标签会被吞掉；先自己解析成 JSON 再设置。
  // 载入文档不进撤销栈，否则 Ctrl+Z 会把上一篇的正文拉回来。
  const setMarkdown = useCallback(
    (body: string) => {
      if (!editor) return
      // 含公式：先非阻塞预取 KaTeX，再同步 parse；不 await，避免首屏被惰性 chunk 卡住
      if (/\$\$|\$[^$\n]+\$/.test(body)) void ensureKatex().catch(() => undefined)
      const manager = editor.markdown ?? editor.storage.markdown?.manager
      if (!manager) {
        editor.commands.setContent(body, { contentType: 'markdown' })
        return
      }
      // 必须在 parse 之前：GFM 默认把单个 ~ 当删除线（H~2~O → strike → 存成 ~~2~~）
      // 第 55 轮起同一处还注册快捷行内语法的三个 token；开关从 ref 现读，关着就退回字面
      disableSingleTildeStrike(manager, () => inlineSyntaxRef.current)
      const parsed = manager.parse(escapeHtmlForParse(protectMathPairs(body)))
      // 单元格里的 <br> 被 escapeHtmlForParse 转义成了文字：解析回 hardBreak，否则重开显示字面 <br>
      const node = editor.schema.nodeFromJSON(splitTableCellBreaks(parsed))
      if (import.meta.env.DEV) performance.mark('sl-parse-done')
      const transaction = editor.state.tr
        .replaceWith(0, editor.state.doc.content.size, node.content)
        .setMeta('addToHistory', false)
      editor.view.dispatch(transaction)
      editor.commands.setTextSelection(0)
      if (import.meta.env.DEV) performance.mark('sl-dispatch-done')
    },
    [editor],
  )

  /** 载入或整篇替换之后，字数、大纲、当前章节都要跟着刷新（这类替换不进 onUpdate） */
  const syncDocInfo = useCallback((current: Editor) => {
    if (statsTimerRef.current) {
      clearTimeout(statsTimerRef.current)
      statsTimerRef.current = null
    }
    const items = extractOutline(current.state.doc)
    setOutline(items)
    setStats(countText(current.state.doc.textContent))
    setActiveOutline(activeOutlineId(items, current.state.selection.from))
  }, [])

  /**
   * 宿主文档模式开关：一个地方同时写 ref 与资产模块的标志（第 82 轮 B-121）。
   * 两个值必须同进同退，否则相对图会在宿主流派漏掉「等 `/__asset` 再写 src」的保护。
   */
  const markHostMode = useCallback((next: boolean) => {
    hostModeRef.current = next
    setHostAssetMode(next)
  }, [])

  /**
   * 图片解析器：工作区文档走 FSA（第 38 轮），宿主单文件文档走 `/__asset`（第 57 轮 B-004）。
   * 抽成稳定回调，是为了让载入路径能在 setMarkdown 之前就把对应的解析器装上——
   * NodeView 是在 dispatch 里同步创建的，那时现读 resolver（第 82 轮 B-121）。
   */
  const hostResolver = useCallback(async (src: string) => hostAssetUrl(src), [])

  const workspaceResolver = useCallback(async (src: string, docPath: string) => {
    const space = workspaceRef.current
    if (!space?.rootHandle) return null
    // 来源校验：宿主（空串）与单文件打开的裸名（图.md）都不许按工作区根解析，
    // 否则会把别人的目录里的同名图显示成本篇的图
    if (!docPath || !docPath.startsWith(space.name + '/')) return null
    try {
      // 从工作区根走：../ 要先从文档目录弹一层，不能拿 parentDirectory 当起点
      const parts = resolveAssetSegments(docPath.split('/').slice(1, -1), src)
      if (!parts) return null
      let dir = space.rootHandle
      for (const segment of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(segment)
      const handle = await dir.getFileHandle(parts[parts.length - 1])
      return URL.createObjectURL(await handle.getFile())
    } catch {
      // 文件不存在/无权限：返回 null 且不缓存，补上文件后还能重试
      return null
    }
  }, [])

  useEffect(() => {
    if (!editor) return
    if (import.meta.env.DEV) performance.mark('sl-load-start')
    setMarkdown(initial.text)
    // 恢复出来的文档也要有「原文」：否则 baseline 用整串生成（带尾换行），而源码模式
    // 兜底的 serializeBodyNow() 拿不到 original，只差一个尾换行就被判成脏（第 45 轮 F1）
    const raw = initial.raw.length > 0 ? initial.raw : null
    setOriginalText(raw)
    rawTextRef.current = raw
    // 载入时还没有句柄：磁盘现状先记为未知，等真正拿到句柄的 loadIntoEditor 再记
    rememberDisk(initial.raw, null)
    // 保存基线取「序列化后的正文」而不是原始文本：撤销回初始内容时必须刚好等于基线
    baselineRef.current = serializeDocument(editor, {
      frontmatter: initial.frontmatter,
      footnotes: initial.footnotes,
      original: raw,
    }).replace(/\r\n/g, '\n')
    // 「与打开时相比」的基线同值：草稿恢复也算「打开时」
    openedBaselineRef.current = baselineRef.current
    if (import.meta.env.DEV) performance.mark('sl-serialize-done')
    saveTargetRef.current = null
    setDirty(false)
    const { from, to } = editor.state.selection
    const context = buildContext(readBlocks(editor), from, to)
    setSelection({ chars: context.selection.length, words: 0, from, to, source: context.source })
    syncDocInfo(editor)
    if (import.meta.env.DEV) performance.mark('sl-sync-done')
  }, [editor, initial.text, initial.raw, setMarkdown, setOriginalText, syncDocInfo, rememberDisk])

  useDialogFocus(draftPrompt !== null, draftDialogRef)

  /** 把 `/__doc` 的正文装进编辑器：宿主文档的唯一入口 */
  const applyHostPayload = useCallback(
    (data: HostDocResponse) => {
      // 第 129 轮 B-255：宿主换篇也是换文档，上一篇的批注改动先落盘
      void flushAnnotationWrite()
      if (!editor || typeof data.text !== 'string') return
      // 宿主只有 /__doc，没有目录句柄：清掉上一篇工作区文档的路径，图片一律不解析
      conflict(false)
      acceptedRef.current = []
      hostFileId.current = data.docId ?? ''
      setAssetDocPath('')
      reading.start(data.workspacePath ? fileRef.current : null, workspaceRef.current?.rootHandle, data.docId, resumeView(data.text))
      const writable = data.readOnly !== true
      // 早于下面的 setMarkdown：NodeView 在 dispatch 里同步创建，宿主流派要现成能拿到 /__asset
      markHostMode(true)
      setAssetResolver(hostResolver)
      setDocNotes([])
      const split = splitFrontmatter(data.text)
      const footnoteSplit = extractFootnotes(split.body)
      setFrontmatter(split.frontmatter)
      frontmatterRef.current = split.frontmatter
      setFootnotes(footnoteSplit.footnotes)
      footnotesRef.current = footnoteSplit.footnotes
      try {
        setMarkdown(footnoteSplit.body)
      } catch {
        // 结构异常（例如超深嵌套）也会在这里爆栈：给可见错误，不留一个空白页面
        setHostError('这个文件没法安全载入（解析失败，可能是结构异常或超过解析上限）。请用别的编辑器处理。')
        setMarkdown('')
        setDirty(false)
        return
      }
      baselineRef.current = data.text.replace(/\r\n/g, '\n')
      setOriginalText(data.text)
      rawTextRef.current = data.text
      // 宿主写回不走 FSA 句柄：磁盘现状由宿主保管，这里不需要猜
      rememberDisk(null)
      eolRef.current = data.eol === 'crlf' ? 'crlf' : 'lf'
      // 载入即存在的结构损失才算基线；之后只拦仍命中同一结构位置的
      // 「与打开时相比」的基线也要本轮序列化结果：宿主原文与序列化结果可能差几行（第 100 轮 P1-1）
      const hostSerialized = serializeDocument(editor, {
        frontmatter: split.frontmatter,
        footnotes: footnoteSplit.footnotes,
        original: data.text,
      })
      openedBaselineRef.current = hostSerialized.replace(/\r\n/g, '\n')
      baselineLossesRef.current = baselineLosses(data.text, hostSerialized)
      setRisks(lossLabels(baselineLossesRef.current))
      setDocName(data.fileName ?? docNameRef.current)
      docNameRef.current = data.fileName ?? docNameRef.current
      saveTargetRef.current = null
      setHostDoc({ writable, fileName: data.fileName ?? '未命名.md', mtime: Number(data.mtime ?? 0), ready: true })
      setReadOnly(!writable)
      setSaveWarned(false)
      cancelAutoSaveRef.current()
      setAutoSaveState('idle')
      setAutoSavedAt(null)
      setDraftRestored(false)
      setDirty(false)
      setSaveError(null)
      setHostError(null)
      // 旧版本把 readOnly 写进草稿；清掉这个字段，避免下次又当成只读
      try {
        const raw = localStorage.getItem(DOC_KEY)
        if (raw) {
          const parsed = JSON.parse(raw) as Record<string, unknown>
          if (parsed && 'readOnly' in parsed) {
            delete parsed.readOnly
            localStorage.setItem(DOC_KEY, JSON.stringify(parsed))
          }
        }
      } catch {
        // 草稿坏了不影响宿主正文
      }
      syncDocInfo(editor)
      setSourceRefCount(countReferenceDefinitions(data.text))
      if (hasReferenceDefinitions(data.text)) enterSourceFor(data.text, true)
      else setViewMode('edit')
      const { from, to } = editor.state.selection
      const context = buildContext(readBlocks(editor), from, to)
      setSelection({ chars: context.selection.length, words: 0, from, to, source: context.source })
    },
    [editor, enterSourceFor, flushAnnotationWrite, setMarkdown, syncDocInfo, rememberDisk, markHostMode, hostResolver],
  )

  /**
   * 宿主文档：只从 `/__doc` 取正文与元数据，绝不再回退到 localStorage 旧草稿。
   * 浏览器里 dev server 的 SPA fallback 会返回 HTML，按普通浏览器启动。
   */
  useEffect(() => {
    if (!editor) return
    let cancelled = false

    /** 宿主信息取不到：显示错误、清空正文，绝不回退到 localStorage 旧草稿 */
    const hostUnavailable = (message: string) => {
      if (cancelled) return
      // 宿主信息取不到也仍处在宿主页：相对图不许按裸路径请求（第 82 轮 B-121）
      markHostMode(true)
      setAssetDocPath('')
      setHostError(message)
      setHostDoc(null)
      setMarkdown('')
      baselineRef.current = ''
      // 没有正文就没有可比对的基线：diff 面板走「这篇还没有可对比的正文。」
      openedBaselineRef.current = ''
      setOriginalText('')
      // 宿主正文取不到：磁盘现状也一并作废
      rememberDisk(null)
      setDocName('未命名.md')
      docNameRef.current = '未命名.md'
      setFrontmatter('')
      frontmatterRef.current = ''
      setFootnotes('')
      footnotesRef.current = ''
      setRisks([])
      setDirty(false)
      setSaveError(null)
      // 正文接口不可用也恢复上次的工作区树（工作区恢复独立于 /__doc）；不打开正文、不覆盖已清空的页面状态。
      void hostWorkspacePromise.then((startup) => {
        if (cancelled || startup.kind !== 'host') return
        setWorkspace(startup.workspace)
        setSidebarTab('files')
      })
    }

    const applySession = async (session: import('./lib/session.ts').LastSession) => {
      if (cancelled) return
      try {
        if (session.kind === 'workspace') {
          const base: Workspace = { name: session.name, root: null, rootHandle: session.handle }
          const next = await refreshWorkspace(base)
          if (!next) {
            show('上次的文件夹已经不可用，已退回普通文档。')
            return
          }
          if (cancelled) return
          workspaceRef.current = next
          setWorkspace(next)
          setSidebarTab('files')
          if (!session.path) return
          const target = flattenFiles(next.root).find((file) => file.path === session.path)
          if (!target) {
            show('上次打开的文件不在了，已恢复文件夹但没有打开正文。')
            return
          }
          const text = await readNode(target)
          loadIntoEditor(text, target.name, target)
          saveTargetRef.current = target.handle ? { handle: target.handle, name: target.name } : null
        } else {
          const text = await (await session.handle.getFile()).text()
          const file: WorkspaceFileNode = {
            kind: 'file',
            name: session.name,
            path: session.name,
            handle: session.handle,
          }
          loadIntoEditor(text, session.name, file)
          saveTargetRef.current = { handle: session.handle, name: session.name }
        }
      } catch {
        show('上次的文档恢复失败，已退回普通文档。')
      }
    }

    type RestoredHostWorkspace = { workspace: Workspace; path: string; via: 'last' | 'token' }
    type HostWorkspaceStartup = ({ kind: 'host' } & RestoredHostWorkspace) | { kind: 'none'; notice: string | null }

    /**
     * 上次显式选择 FSA 目录时直接走句柄恢复。其余启动先于 /__doc 发出：宿主 last → localStorage 旧 token → （调用方再走 FSA 会话）。
     * 只恢复工作区树并 setWorkspace，不碰正文与 activeFile；失败原因留在 notice 里，等列表/正文就位后再提示。
     */
    const restoreHostWorkspaceTree = async (): Promise<HostWorkspaceStartup> => {
      if (!host || prefersFsaWorkspace()) return { kind: 'none', notice: null }
      let notice: string | null = null
      const saved = loadHostWorkspaceSession()
      let lastOk = false
      try {
        const last = await restoreLastHostWorkspace(host)
        if (last.ok) {
          lastOk = true
          try {
            const next = await workspaceFromHandle(hostDirectoryHandle(last, host))
            if (cancelled) return { kind: 'none', notice: null }
            // 同步给 ref：紧接着 openRestoredWorkspace 的 loadIntoEditor 会读 workspaceRef 决定会话镜像，
            // 不能等下一轮 effect 才同步（否则可能把宿主工作区误判成单文件并清掉 localStorage 镜像）。
            workspaceRef.current = next
            setWorkspace(next)
            setSidebarTab('files')
            // 页面 localStorage 只做旧版镜像/后备，真正独立的是宿主 workspaces.json 里的 last。
            // Windows 0.35.1 漏接 touch，宿主只记住目录。仅从同一 token 的镜像补回文件。
            const path = last.path || (saved?.token === last.token ? saved.path : '')
            saveHostWorkspaceSession({ token: last.token, name: last.name, path })
            return { kind: 'host', workspace: next, path, via: 'last' }
          } catch {
            notice = '上次的文件夹暂时读不到，请重新打开文件夹。'
          }
        } else if (last.reason === 'gone') {
          notice = '上次的文件夹已经不存在，请重新打开文件夹。'
        } else if (last.reason === 'failed') {
          notice = '没能恢复上次的文件夹，请重新打开文件夹。'
        }
      } catch {
        notice = '没能恢复上次的文件夹，请重新打开文件夹。'
      }
      // 后备一：旧版 localStorage 里的宿主 token（last 没有记录/读树失败/宿主是旧版时仍尽量恢复）。
      if (saved) {
        try {
          const restored = await restoreHostWorkspace(saved.token, host)
          if (restored) {
            try {
              const next = await workspaceFromHandle(hostDirectoryHandle(restored, host))
              if (cancelled) return { kind: 'none', notice: null }
              workspaceRef.current = next
              setWorkspace(next)
              setSidebarTab('files')
              return { kind: 'host', workspace: next, path: saved.path, via: 'token' }
            } catch {
              // 读树失败：保留记录，继续尝试 FSA 后备
            }
          }
          // token 失效/目录被移走：清掉页面侧旧 token 缓存，避免每次启动重复失败；宿主 last 由宿主自己维护。
          if (!lastOk) clearHostWorkspaceSession()
          if (!notice) notice = '上次的文件夹已经不可用，请重新打开文件夹。'
        } catch {
          // 宿主超时/异常：保留 localStorage token 供下次重试
          if (!notice) notice = '没能恢复上次的文件夹，请重新打开文件夹。'
        }
      }
      return { kind: 'none', notice }
    }

    /** 没有宿主文档：按恢复记录的树内 path 打开上次文件；不存在只留文件夹并提示。 */
    const openRestoredWorkspace = async (startup: RestoredHostWorkspace) => {
      if (!startup.path) return
      const target = flattenFiles(startup.workspace.root).find((file) => file.path === startup.path)
      if (!target) {
        if (!cancelled) show('上次打开的文件不在了，已恢复文件夹但没有打开正文。')
        return
      }
      try {
        const text = await readNode(target)
        if (cancelled) return
        loadIntoEditor(text, target.name, target)
        saveTargetRef.current = target.handle ? { handle: target.handle, name: target.name } : null
      } catch (error) {
        if (cancelled) return
        show(
          error instanceof Error && error.message.includes('文件太大')
            ? '上次打开的文件太大，已恢复文件夹但没有打开它。'
            : '上次打开的文件读取失败，已恢复文件夹。',
        )
      }
    }

    // 先发恢复消息：不等 /__doc；/__doc 的成败也不决定文件夹树是否恢复（独立于宿主文档）。
    const hostWorkspacePromise = restoreHostWorkspaceTree()

    const loadHostDoc = async () => {
      let response: Response
      try {
        response = await fetch('/__doc', { cache: 'no-store' })
      } catch {
        hostUnavailable('无法从宿主读取文档信息（网络异常）。这次没有载入任何正文，也没有回退到旧草稿。')
        return
      }
      const contentType = response.headers.get('content-type') ?? ''
      if (contentType.includes('text/html')) {
        await finishWithoutHostDoc()
        return
      }
      // 404 = 宿主没有当前文档（无 argv 启动）：按普通浏览器启动，恢复会话/草稿/示例
      if (response.status === 404) {
        await finishWithoutHostDoc()
        return
      }
      if (!response.ok) {
        hostUnavailable(`宿主返回 ${response.status}，这次没有载入正文，也没有回退到旧草稿。`)
        return
      }

      let data: HostDocResponse | null = null
      try {
        data = (await response.json()) as HostDocResponse
      } catch {
        hostUnavailable('宿主文档信息不是 JSON，这次没有载入正文，也没有回退到旧草稿。')
        return
      }
      if (cancelled) return
      if (!data || data.v !== 1 || data.ok === false || typeof data.text !== 'string') {
        hostUnavailable(
          `宿主没有提供可用的正文（${data?.error ?? (data?.v !== 1 ? '版本不符' : '格式不对')}），这次没有载入正文。`,
        )
        return
      }

      // 解析上限：marked 对超长单行会在 8 MB 左右爆栈，宁可明确报错也不留一个停在示例的页面
      if (data.text.length > MAX_HOST_DOC_LENGTH) {
        const megabytes = (data.text.length / (1024 * 1024)).toFixed(1)
        hostUnavailable(
          `文件过大，暂不支持（上限 ${MAX_HOST_DOC_LENGTH / (1024 * 1024)} MB）。这个文件约 ${megabytes} MB，这次没有载入正文；请用别的编辑器处理，或先用工具把它拆小。`,
        )
        return
      }

      // 宿主重开：正文走宿主，但上次的文件夹/树也要回来（先于草稿提示，且与 /__doc 成败无关）
      let workspaceReady: Workspace | null = null
      let hostFile: WorkspaceFileNode | null = null
      let hostDir: FileSystemDirectoryHandle | null = null
      let workspaceNotice: string | null = null
      try {
        // 宿主 last 工作区优先（独立于 /__doc 与 localStorage）；失败才用 FSA 工作区会话（仅已授权）
        const startup = await hostWorkspacePromise
        if (cancelled) return
        if (startup.kind === 'host') {
          workspaceReady = startup.workspace
        } else {
          workspaceNotice = startup.notice
          const session = await loadSession()
          if (session?.kind === 'workspace' && (await permissionOf(session.handle)) === 'granted') {
            const next = await refreshWorkspace({
              name: session.name,
              root: null,
              rootHandle: session.handle,
            })
            if (next && !cancelled) {
              setWorkspace(next)
              setSidebarTab('files')
              workspaceReady = next
            }
          }
        }
        if (workspaceReady && !cancelled) {
          // 旧宿主缺少文档标识。上次会话路径和正文都吻合时仅高亮，不绑定写入或删除句柄。
          if (!data.docId && !workspaceReady.hostToken && workspaceReady.rootHandle) {
            const session = await loadSession()
            if (session?.kind === 'workspace' && await session.handle.isSameEntry(workspaceReady.rootHandle)) {
              const candidate = flattenFiles(workspaceReady.root).find(file =>
                file.path === session.path && file.name === data.fileName)
              if (candidate && await readNode(candidate) === data.text && !cancelled) {
                setLegacyHighlight({ root: workspaceReady.rootHandle, path: candidate.path })
              }
            }
          }
          const matches = data.workspacePath && data.workspaceToken === workspaceReady.hostToken
              ? flattenFiles(workspaceReady.root).filter(file => file.path.split('/').slice(1).join('/') === data.workspacePath)
              : []
          if (matches.length === 1) {
            hostFile = matches[0]
            fileRef.current = hostFile
            setActiveFile(hostFile)
            hostDir = await parentDirectory(workspaceReady, hostFile.path)
            // 宿主文件在树内：last.path 跟着指向它（打开文件也算最近文件）；在树外则保持原 last.path 不动。
            if (workspaceReady.hostToken) void touchHostWorkspace(host, workspaceReady.hostToken, hostFile.path)
          }
        }
      } catch {
        // 文件夹恢复失败不影响宿主正文；下一轮启动再试（宿主 last 仍在）
      }
      // 有宿主正文时也保留文件夹树：恢复失败只给中文提示，不丢当前正文、不清工作区状态。
      if (workspaceNotice && !workspaceReady && !cancelled) show(workspaceNotice)

      // 批注只取一个来源：workspace 缓存优先，没有才读宿主；先于草稿提示
      annotationsHydratedRef.current = false
      try {
        let loaded = false
        if (hostDir && hostFile) {
          const store = await readAnnotationStore(hostDir, cacheKey(hostFile.name))
          if (store.annotations.length > 0 || store.notes.length > 0) {
            if (!cancelled) {
              setAnnotations(store.annotations)
              setDocNotes(store.notes)
            }
            loaded = true
          }
        }
        if (!loaded) {
          const response = await fetch('/__annotations', { cache: 'no-store' })
          if (response.ok) {
            const raw = await response.text()
            const envelope = JSON.parse(raw)
            const store = parseAnnotationStore(typeof envelope?.text === 'string' ? envelope.text : raw)
            if (!cancelled) {
              setAnnotations(store.annotations)
              setDocNotes(store.notes)
            }
          }
        }
      } catch {
        // 批注接口不可用就当没有
      } finally {
        annotationsHydratedRef.current = true
      }

      // 宿主草稿：比原文件新就先问恢复/丢弃（404 = 没有草稿）
      try {
        const draftResponse = await fetch('/__draft', { cache: 'no-store' })
        if (draftResponse.ok) {
          const draftData = (await draftResponse.json()) as {
            v?: number
            exists?: boolean
            text?: string
            mtime?: number
          }
          if (
            draftData?.v === 1 &&
            draftData.exists === true &&
            typeof draftData.text === 'string' &&
            Number(draftData.mtime ?? 0) > Number(data.mtime ?? 0) &&
            draftData.text !== data.text
          ) {
            hostPayloadRef.current = data
            setHostDraftPrompt({ text: draftData.text, mtime: Number(draftData.mtime ?? 0) })
            return
          }
        }
      } catch {
        // 草稿接口不可用就算了，正文优先
      }

      // 冷启动：localStorage 里有未保存草稿且与宿主正文不同，先问一句再覆盖
      try {
        const raw = localStorage.getItem(DOC_KEY)
        if (raw) {
          const draft = JSON.parse(raw) as { text?: string; savedAt?: number; name?: string }
          if (typeof draft.text === 'string' && typeof draft.savedAt === 'number' && draft.savedAt > 0 && draft.text !== data.text) {
            hostPayloadRef.current = data
            setDraftPrompt({ fileName: data.fileName ?? '未命名.md', savedAt: draft.savedAt })
            return
          }
        }
      } catch {
        // 草稿解析失败就当没有草稿，继续载入宿主正文
      }

      applyHostPayload(data)
    }

    /** 没有宿主文档（浏览器 / 404 / SPA fallback）：宿主 last 工作区 → 旧 token → FSA 会话。 */
    const finishWithoutHostDoc = async () => {
      const startup = await hostWorkspacePromise
      if (cancelled) return
      if (startup.kind === 'host') {
        await openRestoredWorkspace(startup)
        return
      }
      // 旧的 FSA 会话（IndexedDB）：宿主工作区没有恢复出来时走原路径；prompt 只提示「继续上次」。
      const session = await loadSession()
      if (session) {
        const permission = await permissionOf(session.handle)
        const plan = restorePlan(false, session, permission)
        if (plan.action === 'restore') {
          await applySession(plan.session)
          return
        }
        if (plan.action === 'confirm') {
          const label = plan.session.kind === 'workspace' ? plan.session.name : plan.session.name
          setNotice({
            text: `继续上次：${label}？`,
            kind: 'info',
            persist: true,
            action: {
              label: '继续上次',
              onClick: () => {
                void (async () => {
                  const handle = plan.session.handle as FileSystemHandle & {
                    requestPermission?: (descriptor: { mode: 'readwrite' }) => Promise<PermissionState>
                  }
                  const requested = handle.requestPermission
                    ? await handle.requestPermission({ mode: 'readwrite' })
                    : 'granted'
                  if (requested === 'granted') await applySession(plan.session)
                  else setNotice({ text: '没有获得文件夹权限，可以重新打开。', kind: 'error' })
                })()
              },
            },
          })
          return
        }
      }
      // 没有可恢复的后备时才提示上次工作区恢复失败（有 FSA 会话接上就不再打扰）
      if (startup.notice) show(startup.notice)
    }

    void loadHostDoc()
    return () => {
      cancelled = true
    }
  }, [editor, applyHostPayload, setMarkdown, syncDocInfo, markHostMode])

  /* ---------- 批注 ---------- */

  /**
   * 联网核对一条批注（第 138 轮）：手动按钮与「分析结束自动核对」共用。
   * 返回是否拿到出处；状态写进 verifyStates，卡片据此显示「核对中…」或「重新核对」。
   * `silent` 为自动核对的调用：成功不弹提示（一次分析可能出好几条，逐条弹会互相覆盖）。
   */
  const verifyOne = useCallback(
    async (annotation: Annotation, silent: boolean): Promise<boolean> => {
      const query = annotation.selectionQuery || factQuery(annotation) || (silent ? '' : annotation.quote.slice(0, 200))
      if (!query) return false
      const provider = settings.searchProvider
      const apiKey = settings.searchApiKey.trim()
      if (provider === 'off' || apiKey.length === 0) return false

      const controller = new AbortController()
      verifyControllers.current.get(annotation.id)?.abort()
      verifyControllers.current.set(annotation.id, controller)
      setVerifyStates((previous) => ({ ...previous, [annotation.id]: 'verifying' }))
      try {
        // 按需加载（第 136 轮体积）：三种搜索服务只在真的核对了才进来，不进首屏
        const { searchWeb } = await import('./lib/search.ts')
        const sources = await searchWeb({ provider, apiKey }, query, controller.signal)
        if (controller.signal.aborted) return false
        const found = sources.length > 0
        const verification = annotation.selectionQuery || !hasKey(settings)
          ? (found ? '搜索结果，尚未核实。' : '未核实。没有找到相关来源。')
          : await checkEvidence(settings, annotation.quote, sources, controller.signal)
        if (controller.signal.aborted) return false
        setAnnotations((previous) =>
          previous.map((item) => (item.id === annotation.id ? { ...item, sources, verification } : item)),
        )
        setVerifyStates((previous) => {
          const next = { ...previous }
          // 拿到出处的卡不再留按钮；没搜到按失败算，保留「重新核对」
          if (found) delete next[annotation.id]
          else next[annotation.id] = 'failed'
          return next
        })
        if (!silent) show(found ? `找到 ${sources.length} 条出处` : '没有找到可用的出处')
        return found
      } catch (error) {
        if (controller.signal.aborted) return false
        setAnnotations(previous => previous.map(item => item.id === annotation.id
          ? { ...item, sources: [], verification: '未核实。请求失败，请重新核对。' } : item))
        setVerifyStates((previous) => ({ ...previous, [annotation.id]: 'failed' }))
        setNotice({ text: messageOf(error), kind: 'error' })
        return false
      } finally {
        if (verifyControllers.current.get(annotation.id) === controller) verifyControllers.current.delete(annotation.id)
      }
    },
    [settings, show],
  )

  /**
   * 分析结束自动核对（第 138 轮）：有搜索 Key 才跑，最多 VERIFY_CONCURRENCY 条并发。
   * 不 await：批注先落地，出处回一条挂一条，正文与提示都不等搜索。
   */
  const autoVerify = useCallback(
    (fresh: readonly Annotation[]) => {
      if (settings.searchProvider === 'off' || settings.searchApiKey.trim().length === 0) return
      const batch = verifyBatch.current
      const targets = autoVerifyTargets(fresh).filter(item => factQuery(item))
      if (targets.length === 0) return
      // 排队中的卡也先显示「核对中…」：并发只有 2，轮不到的那几条别还写着「联网核对」被点第二次
      setVerifyStates((previous) => {
        const next = { ...previous }
        for (const target of targets) next[target.id] = 'verifying'
        return next
      })
      void runVerifyPool(targets, VERIFY_CONCURRENCY, async (annotation) => {
        if (batch === verifyBatch.current) await verifyOne(annotation, true)
      })
    },
    [settings.searchProvider, settings.searchApiKey, verifyOne],
  )

  const stopChecks = useCallback(() => {
    verifyBatch.current++
    for (const controller of verifyControllers.current.values()) controller.abort()
    verifyControllers.current.clear()
    setVerifyStates({})
  }, [])

  const searchSelection = () => {
    if (!editor || viewMode !== 'edit') return
    const { from, to } = editor.state.selection
    const selectionQuery = editor.state.doc.textBetween(from, to, ' ').trim().slice(0, 200)
    if (!selectionQuery) return
    const index = buildTextIndex(editor.state.doc)
    const start = offsetForPosition(index, from)
    const quote = editor.state.doc.textBetween(from, to, '\n').split('\n').find(line => line.trim())?.slice(0, 80)
    if (!quote) return
    const [hit] = resolveAnnotations([{kind: 'evaluation', quote, note: '选区搜索 · ' + selectionQuery}], index,
      {start, end: offsetForPosition(index, to)})
    if (!hit) { show('请选中一段连续的文字再搜索。'); return }
    const card = { ...hit, selectionQuery }
    setAnnotations(previous => [...previous, card])
    setRailTab('notes')
    setRailCollapsed(false)
    if (window.matchMedia('(max-width: 1119px)').matches) openRail()
    void verifyOne(card, false)
  }

  const runAnalysis = useCallback(async (instruction?: string, target?: {from: number; to: number}) => {
    if (!editor || abortRef.current || viewMode !== 'edit') return
    if (!hasKey(settings)) { setSettingsOpen(true); return }
    const { from, to } = target ?? editor.state.selection
    const original = editor.state.doc
    const docId = activeDocIdRef.current
    retryAnalysis.current = () => {
      if (docId !== activeDocIdRef.current || !editor.state.doc.eq(original)) {
        show('正文已变化，请重新选择要分析的内容。')
        return
      }
      void analyzeRef.current(instruction, {from, to})
    }
    const blocks = readBlocks(editor)
    const context = buildContext(blocks, from, to)
    if (!context.selection.trim()) {
      show('先写一句，或选中一段文字，再按 Ctrl + Enter。')
      return
    }

    setNotice(null)
    stopChecks()
    setAnalyzing(true)
    let nextGoal = ''
    let unresolvedCount = 0
    const windows: Array<{start: number; end: number; items: Annotation[]}> = []
    const overallItems: Annotation[] = []

    const index = buildTextIndex(editor.state.doc)

    // 选区超长时切段，逐段分析；否则只分析一次。
    // 以前超长选区会被截成前 1500 字，看起来就像「只有开头有批注」。
    const chunks = to > from ? splitSelection(blocks, from, to) : []

    let goalSeen = false
    let completed = 0
    let addedCount = 0
    /** 这一次分析新落下的批注：跑完按它自动核对出处（第 138 轮） */
    const freshTargets: Annotation[] = []
    const runNotes: DocNote[] = []
    const pushNotes = (notes: DocNote[]) => {
      if (notes.length === 0) return
      runNotes.push(...notes)

    }

    const controller = new AbortController()
    abortRef.current = controller

    /** 分析一段：送出去、收回来、落位置 */
    const runOne = async (payload: ContextPayload, rangeFrom: number, rangeTo: number, given?: string) => {
      if (controller.signal.aborted || !payload.selection.trim()) return
      const start = offsetForPosition(index, rangeFrom)
      const windowEnd = Math.max(offsetForPosition(index, rangeTo), start)
      let cursor = start
      let buffer = ''
      const windowFresh: Annotation[] = []

      const intake = (items: ParsedAnnotation[]) => {
        for (const item of items) {
          // 只认第一条意图说明；后面的忽略，也不阻塞批注
          if (item.kind === 'meta') {
            if (!goalSeen) {
              goalSeen = true
              nextGoal = item.note
            }
            continue
          }
          if (item.kind === 'overall') {
            pushNotes([{ id: crypto.randomUUID(), kind: 'overall', note: item.note, createdAt: Date.now() }])
            continue
          }
          const hit = resolveAnnotations([item], index, { start: cursor, end: windowEnd })
          if (hit.length === 0) {
            unresolvedCount++
            pushNotes(
              collectDocNotes([item], [], Date.now()).map((note) => ({
                ...note,
                kind: 'unresolved' as const,
                quote: item.quote,
              })),
            )
            continue
          }
          const [annotation] = hit
          cursor = Math.max(cursor, offsetForPosition(index, annotation.to))
          windowFresh.push(annotation)
          addedCount += 1
        }
      }

      await streamAnnotations({
        settings,
        context: payload,
        signal: controller.signal,
        // 对话页签「生成批注」带的那句：只替换作者偏好槽，全文总评那次不传
        instruction: given,
        onDelta: (delta) => {
          buffer += delta
          const parsed = parseStream(buffer)
          buffer = parsed.rest
          intake(parsed.items)
        },
      })
      if (buffer.trim()) intake(parseStream(`${buffer}\n`).items)
      if (windowFresh.length) windows.push({start: rangeFrom, end: rangeTo, items: windowFresh})
      completed += 1
    }

    try {
      if (chunks.length > 0) {
        for (const chunk of chunks) {
          if (controller.signal.aborted) break
          await runOne(buildChunkContext(blocks, chunk), chunk.from, chunk.to, instruction)
        }
      } else {
        // 没有选区：按光标所在段落分析
        const hostBlock = blocks.find((block) => from >= block.from && from <= block.to) ?? blocks[0]
        await runOne(context, hostBlock?.from ?? from, hostBlock?.to ?? to, instruction)
      }

      if (context.selection.length >= 3000 || chunks.length > 1) {
        try {
          const summary = '文章摘录（可能省略中间内容）：\n' + articleExcerpt(blocks)
          let fullBuffer = ''
          let fullEvaluations = 0
          await streamAnnotations({
            settings,
            context: {
              before: '',
              selection: summary,
              after: '',
              source: 'selection',
              truncated: true,
              charCount: summary.length,
            },
            mode: 'full',
            signal: controller.signal,
            onDelta: (delta) => {
              fullBuffer += delta
              const parsed = parseStream(fullBuffer)
              fullBuffer = parsed.rest
              for (const item of parsed.items) {
                if (item.kind === 'overall') {
                  pushNotes([{ id: crypto.randomUUID(), kind: 'overall', note: item.note, createdAt: Date.now() }])
                } else if (item.kind === 'evaluation' && fullEvaluations < 2) {
                  fullEvaluations += 1
                  const fullIndex = buildTextIndex(editor.state.doc)
                  const hit = resolveAnnotations([item], fullIndex, {
                    start: 0,
                    end: fullIndex.text.length - 1,
                  })
                  if (hit.length > 0) {
                    overallItems.push(hit[0])
                    addedCount += 1
                  } else {
                    unresolvedCount++
                    pushNotes([
                      {
                        id: crypto.randomUUID(),
                        kind: 'unresolved',
                        note: item.note,
                        quote: item.quote,
                        createdAt: Date.now(),
                      },
                    ])
                  }
                }
              }
            },
          })
        } catch {
          // 全文总评失败不影响分段结果
        }
      }

      if (controller.signal.aborted || activeDocIdRef.current !== docId) return
      if (!editor.state.doc.eq(original)) {
        show('分析期间正文已更改，保留原批注。请重新选择后分析。')
        return
      }
      if (!goalSeen && !addedCount && !runNotes.length) {
        show('模型没按约定格式回，保留原批注。请重试。')
        return
      }
      let merged = annotationsRef.current
      for (const span of windows) {
        const retained = merged.filter(item => item.selectionQuery)
        const existing = merged.filter(item => !item.selectionQuery)
        const reusable = existing.filter(item => item.to >= span.start && item.from <= span.end)
        const updated = replaceInWindow([], span.items, span, reusable)
        merged = [...replaceInWindow(existing, updated, span, reusable), ...retained]
        freshTargets.push(...updated)
      }
      freshTargets.push(...overallItems)
      setAnnotations([...merged, ...overallItems])
      setUnresolved(unresolvedCount)
      setDocNotes(runNotes)
      setAnalysisGoal(nextGoal)
      setRailCollapsed(false)
      setRailTab('notes')
      if (chunks.length > 1 && completed > 1) {
        show(`长文分成 ${chunks.length} 段分析，已处理 ${completed} 段。`)
      }
      if (addedCount > 0 && window.matchMedia('(max-width: 1119px)').matches) openRail()
      // 第 138 轮：分析结束自动核对出处。中止的那次不搜（用户已经喊停，别再花搜索配额）
      if (!controller.signal.aborted) autoVerify(freshTargets)
    } catch (error) {
      const aborted = error instanceof DOMException && error.name === 'AbortError'
      if (!aborted && !controller.signal.aborted) fail(error, () => retryAnalysis.current?.())
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null
        setAnalyzing(false)
      }
    }
  }, [editor, settings, analyzing, openRail, viewMode, autoVerify, stopChecks])

  useEffect(() => {
    analyzeRef.current = runAnalysis
  }, [runAnalysis])

  /**
   * 卡片上的核对入口：手动点「联网核对 / 重新核对」。
   * 真正搜出处在 `verifyOne`（第 138 轮起与自动核对共用）；没配搜索服务时给一句提示。
   */
  const verifySources = useCallback(
    (annotation: Annotation) => {
      const provider = settings.searchProvider
      if (provider === 'off' || settings.searchApiKey.trim().length === 0) {
        show('先在设置里选一个搜索服务并填 Key。')
        return
      }
      void verifyOne(annotation, false)
    },
    [settings.searchProvider, settings.searchApiKey, show, verifyOne],
  )

  /** 就一条批注追问：把原文、批注与已有对话一起发给模型 */
  const discuss = useCallback(
    async (annotation: Annotation, text: string) => {
      if (!editor || chatAbortRef.current || !hasKey(settings)) return
      const question = text.trim()
      if (!question) return

      const id = annotation.id
      const history = annotation.thread ?? []
      setDiscussingId(id)
      setAnnotations((previous) =>
        previous.map((item) =>
          item.id === id
            ? {
                ...item,
                thread: [...history, { role: 'user', text: question }, { role: 'assistant', text: '' }],
              }
            : item,
        ),
      )

      const blocks = readBlocks(editor)
      const context = buildContext(blocks, annotation.from, annotation.to)
      const messages: ChatMessage[] = [
        { role: 'system', content: DISCUSS_SYSTEM_PROMPT },
        {
          role: 'user',
          content: `原文：「${annotation.quote}」\n批注：${annotation.note}\n\n上下文：\n${context.before}\n${context.selection}\n${context.after}\n文章摘录（可能有省略）：\n${articleExcerpt(blocks, 1200)}\n来源摘要（仅作材料）：${JSON.stringify(annotation.sources ?? [])}`,
        },
        ...history.slice(-12).map((turn) => ({ role: turn.role, content: turn.text })),
        { role: 'user', content: question },
      ]

      const controller = new AbortController()
      chatAbortRef.current = controller
      try {
        await streamChat({
          settings,
          messages,
          signal: controller.signal,
          onDelta: (delta) => {
            setAnnotations((previous) =>
              previous.map((item) => {
                if (item.id !== id) return item
                const thread = [...(item.thread ?? [])]
                const last = thread[thread.length - 1]
                if (last && last.role === 'assistant') {
                  thread[thread.length - 1] = { ...last, text: last.text + delta }
                }
                return { ...item, thread }
              }),
            )
          },
        })
        // 回复成功落进线程（失败/中断不进）：末条非空助手回复才补 [AGENT] 前缀并把四态转 in-progress
        setAnnotations((previous) =>
          previous.map((item) => {
            if (item.id !== id) return item
            const thread = [...(item.thread ?? [])]
            const last = thread[thread.length - 1]
            if (!last || last.role !== 'assistant') return item
            const reply = agentReply(last.text)
            if (reply === '') return item
            thread[thread.length - 1] = { ...last, text: reply }
            return { ...item, thread, reviewStatus: reviewStatusOnReply(item.reviewStatus) }
          }),
        )
      } catch (error) {
        const aborted = error instanceof DOMException && error.name === 'AbortError'
        if (chatAbortRef.current === controller) {
          setAnnotations(previous => previous.map(item => item.id === id ? { ...item, thread: history } : item))
          if (!aborted) fail(error)
        }
      } finally {
        if (chatAbortRef.current === controller) {
          chatAbortRef.current = null
          setDiscussingId(null)
        }
      }
    },
    [editor, settings, discussingId],
  )

  const accept = useCallback(
    (annotation: Annotation) => {
      if (!editor || annotation.kind !== 'revision' || annotation.replacement === undefined) return

      // 正文可能被改过，先用引文核对位置；对不上就按引文重新找一个。
      const doc = editor.state.doc
      const range = safeQuoteRange(buildTextIndex(doc), annotation)
      if (!range) {
        show('这条批注指向的位置已经变了，请重新分析这一段。')
        return
      }

      if (!editor.chain().focus().insertContentAt(range, {type: 'text', text: annotation.replacement}).run()) {
        show('无法在此位置采纳，请重新分析这一段。')
        return
      }
      acceptedRef.current.push({
        annotation: { ...annotation, from: range.from, to: range.to },
        from: range.from,
      })
      setAnnotations((previous) => previous.filter((item) => item.id !== annotation.id))
    },
    [editor],
  )

  const dismiss = useCallback((annotation: Annotation) => {
    setAnnotations((previous) => previous.filter((item) => item.id !== annotation.id))
  }, [])

  /** 卡头五档紧急度（第 95 轮 B-222）：用户改过的档位打上 priorityManual，重跑时保留 */
  const setPriority = useCallback((annotation: Annotation, priority: AnnotationPriority) => {
    setAnnotations((previous) =>
      previous.map((item) =>
        item.id === annotation.id ? { ...item, priority, priorityManual: true } : item,
      ),
    )
  }, [])

  /** 卡头四态复核状态（第 97 轮 B-224）：只换标记，条目留在栏里、可随时改回 */
  const setReviewStatus = useCallback((annotation: Annotation, reviewStatus: ReviewStatus) => {
    setAnnotations((previous) =>
      previous.map((item) => (item.id === annotation.id ? { ...item, reviewStatus } : item)),
    )
  }, [])

  useEffect(() => {
    if (!editor) return
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (!transaction.docChanged) return
      contentVersionRef.current += 1
      // 整篇替换（载入文档、源码切回）会把所有位置映射到开头，别拿它平移批注；
      // 这类替换由调用方按引文重新定位。
      if (transaction.getMeta('addToHistory') === false) return

      // 先按事务映射平移现有批注
      setAnnotations((previous) => {
        if (previous.length === 0) return previous
        let changed = false
        const next: Annotation[] = []
        for (const annotation of previous) {
          const from = transaction.mapping.map(annotation.from, 1)
          const to = transaction.mapping.map(annotation.to, -1)
          if (to <= from) {
            changed = true
            continue
          }
          if (from !== annotation.from || to !== annotation.to) changed = true
          next.push(from === annotation.from && to === annotation.to ? annotation : { ...annotation, from, to })
        }
        return changed ? next : previous
      })

      // 采纳后其他编辑仍会平移锚点。只有历史事务在此处恢复原句时才放回批注。
      if (acceptedRef.current.length > 0) {
        const doc = transaction.doc
        const restored: Annotation[] = []
        acceptedRef.current = acceptedRef.current.filter((item) => {
          const original = item.from
          const mapped = transaction.mapping.mapResult(original, 1)
          item.from = mapped.pos
          if (!isHistoryTransaction(transaction) || !mapped.deleted) return true
          const from = transaction.mapping.map(original, -1)
          const to = from + item.annotation.quote.length
          if (to > doc.content.size || doc.textBetween(from, to, '\n') !== item.annotation.quote) return true
          restored.push({ ...item.annotation, from, to })
          return false
        })
        if (restored.length > 0) setAnnotations((previous) => [...previous, ...restored])
      }
    }
    editor.on('transaction', onTransaction)
    return () => {
      editor.off('transaction', onTransaction)
    }
  }, [editor])

  useEffect(() => {
    if (editor) renderAnnotations(editor, annotations, activeId)
  }, [editor, annotations, activeId])

  // 批注写进 .sidelight/annotations，换文档或刷新后还能回来。
  // 第 129 轮 B-255：调度时就把「写哪一篇」捕获进 pending；换文档由 loadIntoEditor 先 flush，
  // 不再靠 effect cleanup 取消计时器（那会丢掉改档 600 ms 内切篇的改动）。
  useEffect(() => {
    if (!annotationsHydratedRef.current) return
    const file = fileRef.current
    const space = workspaceRef.current
    const pending = {
      host: hostModeRef.current ? host : null,
      space,
      path: file?.path ?? null,
      name: file?.name ?? null,
      store: { v: 2, annotations, notes: docNotes } as AnnotationStore,
    }
    // 宿主只看 host；工作区要 space/path/name 齐全才写得进 .sidelight
    if (!pending.host && (!space || !pending.path || !pending.name)) return
    pendingAnnotationsRef.current = pending
    if (annotationsTimerRef.current) clearTimeout(annotationsTimerRef.current)
    annotationsTimerRef.current = setTimeout(() => {
      annotationsTimerRef.current = null
      void flushAnnotationWrite()
    }, 600)
  }, [annotations, docNotes, flushAnnotationWrite])

  useEffect(() => {
    if (editor) renderFocus(editor, focusMode ? blockPosOf(editor) : null)
  }, [editor, focusMode, tick])

  /* ---------- 字号与查找 ---------- */

  useEffect(() => {
    document.documentElement.style.setProperty('--editor-size', `${settings.fontSize}px`)
  }, [settings.fontSize])

  useEffect(() => {
    if (normalizeFontFamily(settings.chineseFont).length > 0 || normalizeFontFamily(settings.latinFont).length > 0) {
      document.documentElement.style.setProperty(
        '--font-read',
        readingFontStack({ chineseFont: settings.chineseFont, latinFont: settings.latinFont }),
      )
    } else {
      // 空 / 非法值不写内联变量，交给 styles.css 的 --font-read 默认栈
      document.documentElement.style.removeProperty('--font-read')
    }
  }, [settings.chineseFont, settings.latinFont])

  useEffect(() => {
    if (normalizeFontFamily(settings.codeFont).length > 0) {
      document.documentElement.style.setProperty('--font-mono', codeFontStack(settings.codeFont))
    } else {
      document.documentElement.style.removeProperty('--font-mono')
    }
  }, [settings.codeFont])

  const setFontSize = useCallback((value: number) => {
    setSettings((current) => {
      const next = { ...current, fontSize: clampFontSize(value) }
      saveSettings(next)
      return next
    })
  }, [])

  /* ---------- 整页缩放（第 51 轮 B-001） ---------- */

  useEffect(() => {
    // 无单位倍数：styles.css 里 #root 用它做 zoom，--editor-size 一点不动
    document.documentElement.style.setProperty('--page-zoom', `${settings.pageZoom / 100}`)
    pageZoomRef.current = settings.pageZoom
  }, [settings.pageZoom])

  const setPageZoom = useCallback((value: number) => {
    const next = clampPageZoom(value)
    pageZoomRef.current = next
    setSettings((current) => {
      if (current.pageZoom === next) return current
      const merged = { ...current, pageZoom: next }
      saveSettings(merged)
      return merged
    })
  }, [])

  // 状态栏「缩放 N%」点一下回到 100（第 54 轮 B-113）
  const resetPageZoom = useCallback(() => setPageZoom(100), [setPageZoom])

  /* ---------- 左栏拖宽（第 146 轮 B1） ---------- */

  /** 宽度落盘：拖拽抬手 / 键盘一次即写 localStorage，下次启动按这个值还原 */
  const setSidebarWidth = useCallback((value: number) => {
    const next = clampSidebarWidth(value)
    setSettings((current) => {
      if (current.sidebarWidth === next) return current
      const merged = { ...current, sidebarWidth: next }
      saveSettings(merged)
      return merged
    })
  }, [])

  /**
   * pointerdown 记起点；move 按「右移变宽」算（除以整页缩放），抬手才落盘。
   * 拖拽期间只改 `.sidebar` 上的 `--sidebar-width`，不逐帧 setState（与右栏同一写法）。
   */
  const startSidebarResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    const zoom = settings.pageZoom / 100 || 1
    const startX = event.clientX
    const startWidth = clampSidebarWidth(settings.sidebarWidth)
    const bar = event.currentTarget
    let latest = startWidth
    bar.classList.add('is-active')
    const move = (moveEvent: PointerEvent) => {
      latest = clampSidebarWidth(startWidth + (moveEvent.clientX - startX) / zoom)
      sidebarRef.current?.style.setProperty('--sidebar-width', `${latest}px`)
    }
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      bar.classList.remove('is-active')
      setSidebarWidth(latest)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  // Ctrl + 滚轮：接管浏览器自己的整页缩放（那条会把布局一起缩，滚动条与固定层都乱）
  useEffect(() => {
    let lastAt = 0
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return
      event.preventDefault()
      // 100 ms 节流：一次手势会连发几十个 wheel，不节流会一路冲到 200%
      const now = Date.now()
      if (now - lastAt < 100) return
      lastAt = now
      const next = clampPageZoom(pageZoomRef.current + (event.deltaY < 0 ? PAGE_ZOOM_STEP : -PAGE_ZOOM_STEP))
      setPageZoom(next)
      show(`页面缩放 ${next}%`)
    }
    window.addEventListener('wheel', onWheel, { passive: false })
    return () => window.removeEventListener('wheel', onWheel)
  }, [setPageZoom, show])

  const findDoc = editor?.state.doc
  const preview = useMemo(
    () => findOpen && previewMode && previewArticle ? previewIndex(previewArticle) : null,
    [findOpen, previewMode, previewArticle],
  )
  const sourceValue = useMemo(() => sourceMode && findOpen ? sourceText.replace(/\r\n?/g, '\n') : '', [sourceMode, findOpen, sourceText])
  const matches = useMemo(() => {
    if (!findOpen || !query.trim() || !findDoc) return []
    const options = { caseSensitive: findCaseSensitive, wholeWord: findWholeWord }
    if (sourceMode || previewMode) return findText(sourceMode ? sourceValue : preview?.text ?? '', query, options)
    return findAll(buildTextIndex(findDoc), query, options)
  }, [findOpen, query, findDoc, sourceMode, previewMode, sourceValue, preview, findCaseSensitive, findWholeWord])
  const matchIndex = Math.min(requestedIndex, Math.max(0, matches.length - 1))
  const currentMatch = matches[matchIndex]
  useEffect(() => {
    if (editor && !editor.isDestroyed) renderFind(editor, findOpen && viewMode === 'edit' ? matches : [], matchIndex)
  }, [editor, findOpen, viewMode, matches, matchIndex])

  useEffect(() => {
    if (!currentMatch) return
    if (preview) return preview.reveal(currentMatch)
    if (sourceMode && document.activeElement?.closest('.find-bar')) revealSource(currentMatch)
  }, [preview, sourceMode, currentMatch])

  const goToMatch = useCallback(
    (index: number) => {
      if (!editor || matches.length === 0) return
      const safe = Math.max(0, Math.min(index, matches.length - 1))
      const match = matches[safe]
      if (sourceMode) revealSource(match)
      else if (!previewMode) {
        editor.commands.setTextSelection(match)
        editor.commands.scrollIntoView()
      }
      setMatchIndex(safe)
    },
    [editor, matches, sourceMode, previewMode],
  )

  useEffect(() => {
    if (!jump || !editor || activeFile?.path !== jump.hit.path || (previewMode && !preview)) return
    setJump(null)
    const index = globalMatchIndex(jump.snapshot, jump.term, jump.hit, matches.length)
    if (index < 0) {
      if (!sourceMode && !dirty && rawTextRef.current === jump.snapshot) {
        enterSourceFor(jump.snapshot, true)
        setJump(jump)
        return
      }
      show('无法确认匹配位置，请重新搜索。')
      return
    }
    goToMatch(index)
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.find-input')?.focus())
  }, [jump, editor, activeFile, previewMode, preview, matches, sourceMode, dirty, enterSourceFor, goToMatch, show])

  const nextMatch = useCallback(() => {
    if (matches.length === 0) return
    goToMatch((matchIndex + 1) % matches.length)
  }, [goToMatch, matchIndex, matches.length])

  const prevMatch = useCallback(() => {
    if (matches.length === 0) return
    goToMatch((matchIndex - 1 + matches.length) % matches.length)
  }, [goToMatch, matchIndex, matches.length])

  const replaceSource = useCallback((ranges: Match[]) => {
    const next = applyReplacements(sourceValue, ranges, replacement)
    if (!replaceSourceText(sourceValue, next)) {
      show('未能替换，请重新查找后再试。')
      return
    }
    setSourceText(next)
    show(replaceNoticeText(ranges.length))
  }, [sourceValue, replacement, show])

  const replaceCurrent = useCallback(() => {
    if (previewMode) return
    if (!editor) return
    // 0 命中时「替换为」框的 Enter 照调这里（按钮 disabled 拦不住输入框的 Enter）：
    // 明确说没有可替换的，别让用户以为按钮坏了（第 85 轮 B-211）
    if (matches.length === 0) {
      show(replaceNoticeText(0))
      return
    }
    const match = matches[matchIndex]
    if (sourceMode) return replaceSource([match])
    // 批注位置由事务映射自动跟随；也不抢焦点，避免打断连续查找
    const tr = editor.state.tr.insertText(replacement, match.from, match.to)
    editor.view.dispatch(closeHistory(tr))
    editor.view.dispatch(closeHistory(editor.state.tr))
    editor.commands.focus()
    show(replaceNoticeText(1))
  }, [editor, matches, matchIndex, replacement, previewMode, sourceMode, replaceSource, show])

  const replaceEvery = useCallback(() => {
    if (previewMode) return
    if (!editor || matches.length === 0) return
    const ranges = disjointMatches(matches)
    if (sourceMode) return replaceSource(ranges)
    const doc = editor.state.doc
    const schema = editor.state.schema
    let fallback = false
    // 按文本节点分组：每个文本节点最多一步，1 MB / 39,936 命中从数万步降到约千步。
    // 被批注盖住的文本节点不能整节点换：那一步会把节点里的批注区间一起映射塌（第 36 轮
    // 「全部替换不清空页边批注」），这些节点里的命中退回逐条替换。
    const groups: { from: number; to: number; local: ReplaceRange[]; node: PMNode }[] = []
    const singles: { from: number; to: number }[] = []
    if (!fallback) {
      const annotatedNodes = annotations.length > 0
      let covered = 0
      let matchIndex = 0
      doc.descendants((node, pos) => {
        if (!node.isText) return
        const nodeFrom = pos
        const nodeTo = pos + node.nodeSize
        while (matchIndex < ranges.length && ranges[matchIndex].to <= nodeFrom) matchIndex += 1
        const local: ReplaceRange[] = []
        const nodeMatches: { from: number; to: number }[] = []
        for (let i = matchIndex; i < ranges.length && ranges[i].from < nodeTo; i += 1) {
          const match = ranges[i]
          if (match.from < nodeFrom || match.to > nodeTo) continue
          local.push({ from: match.from - nodeFrom, to: match.to - nodeFrom })
          nodeMatches.push({ from: match.from, to: match.to })
        }
        if (local.length === 0) return
        covered += local.length
        if (annotatedNodes && annotations.some((a) => a.from < nodeTo && a.to > nodeFrom)) {
          singles.push(...nodeMatches)
          return
        }
        groups.push({ from: nodeFrom, to: nodeTo, local, node: node })
      })
      // 有命中跨过文本节点：分区收不全，退回逐条路径
      if (covered !== ranges.length) {
        groups.length = 0
        singles.length = 0
      }
    }
    if (fallback || (groups.length === 0 && singles.length === 0)) {
      let transaction = editor.state.tr
      for (let index = ranges.length - 1; index >= 0; index -= 1) {
        const match = ranges[index]
        transaction =
          replacement.length > 0
            ? transaction.insertText(replacement, match.from, match.to)
            : transaction.delete(match.from, match.to)
      }
      editor.view.dispatch(closeHistory(transaction))
      editor.view.dispatch(closeHistory(editor.state.tr))
      editor.commands.focus()
      show(replaceNoticeText(ranges.length))
      return
    }
    const transaction = editor.state.tr
    // 反序应用：后面步骤的位置仍按原文档坐标算。整节点替换与逐条替换互不重叠（分属不同文本节点）
    const ops = [
      ...groups.map((group) => ({ from: group.from, to: group.to, group })),
      ...singles.map((match) => ({ from: match.from, to: match.to, group: null })),
    ].sort((left, right) => right.from - left.from)
    for (const op of ops) {
      if (!op.group) {
        if (replacement.length > 0) transaction.insertText(replacement, op.from, op.to)
        else transaction.delete(op.from, op.to)
        continue
      }
      const group = op.group
      // group.local 是节点内相对坐标，node.textContent 是替换前原文：一次算完新文本
      const nextText = applyReplacements(group.node.textContent, group.local, replacement)
      // 用原节点的 marks 重建文本节点，替换词继承原来的行内格式
      if (nextText.length === 0) transaction.delete(group.from, group.to)
      else transaction.replaceWith(group.from, group.to, schema.text(nextText, group.node.marks))
    }
    editor.view.dispatch(closeHistory(transaction))
    editor.view.dispatch(closeHistory(editor.state.tr))
    editor.commands.focus()
    show(replaceNoticeText(ranges.length))
  }, [annotations, editor, matches, replacement, previewMode, sourceMode, replaceSource, show])

  /* ---------- 滚动与页边定位 ---------- */

  const typewriterScroll = useCallback(() => {
    if (!editor || !typewriterMode) return
    const scroller = scrollRef.current
    if (!scroller) return
    try {
      const coords = editor.view.coordsAtPos(editor.state.selection.head)
      const rect = scroller.getBoundingClientRect()
      const delta = coords.top - (rect.top + rect.height * 0.45)
      if (Math.abs(delta) > 24) scroller.scrollTop += delta
    } catch {
      // 位置越界时不动
    }
  }, [editor, typewriterMode])

  // 普通提示六秒后自动消失；错误与 persist 提示留着，等用户处理
  useEffect(() => {
    if (!notice || notice.kind === 'error' || notice.persist) return
    const timer = setTimeout(() => setNotice(null), notice.ttl ?? 6000)
    return () => clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    typewriterRef.current = typewriterScroll
  }, [typewriterScroll])

  // 源码模式：脏按保存基线算（草稿/自动保存的排程在下面「ref 赋值之后」的 effect 里，第 66 轮 B-143）
  useEffect(() => {
    if (!sourceMode) return
    if (sourceText !== sourceBaselineRef.current) sourceOriginalEntryRef.current = false
    if (sourceOriginalEntryRef.current && sourceText === sourceBaselineRef.current) {
      sourceDirtyNowRef.current = false
      setDirty(false)
    } else if (baselineRef.current !== null) {
      // 与保存基线同一归一化（第 48 轮）：补末尾换行的那一步不能各算各的
      const dirtyNow = normalizeForBaseline(sourceText, originalText) !== baselineRef.current
      sourceDirtyNowRef.current = dirtyNow
      setDirty(dirtyNow)
    } else {
      // 新文档还没有保存基线：以进源码时 seed 的原文为准
      sourceDirtyNowRef.current = sourceText !== sourceBaselineRef.current
    }
  }, [sourceMode, sourceText, originalText])

  // 首屏把光标送进正文：对话框/查找/切换确认打开时不抢焦点
  useEffect(() => {
    if (!editor) return
    const frame = requestAnimationFrame(() => {
      if (settingsOpen || shortcutsOpen || findOpen || pendingConfirm || pendingSwitch) return
      if (document.activeElement && document.activeElement !== document.body) return
      document.querySelector<HTMLElement>('.ProseMirror')?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [editor])

  // 预览 / 源码不渲染页边栏：切过去时把抽屉状态收掉，避免只有遮罩没有内容（第 45 轮 ui F4）
  useEffect(() => {
    if (viewMode === 'edit') return
    setRailOpen(false)
  }, [viewMode])

  useEffect(() => {
    if (!editor) return
    let frame = 0
    const bump = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        setTick((value) => value + 1)
      })
    }
    editor.on('update', bump)
    editor.on('selectionUpdate', bump)
    const scroll = scrollRef.current
    scroll?.addEventListener('scroll', bump, { passive: true })
    window.addEventListener('resize', bump)
    return () => {
      editor.off('update', bump)
      editor.off('selectionUpdate', bump)
      scroll?.removeEventListener('scroll', bump)
      window.removeEventListener('resize', bump)
      if (frame) cancelAnimationFrame(frame)
    }
  }, [editor])

  useLayoutEffect(() => {
    if (!editor || sourceMode || diffActive || railCollapsed) return
    const rail = railRef.current
    if (!rail || !rail.offsetParent) return

    const railRect = rail.getBoundingClientRect()
    // 第 94 轮 B-221：批注卡都在 #rail-panel-notes 里；「对话」页签时那块是 hidden、矩形全 0，
    // 排布必须跳过，否则切回来卡片叠在栏顶。气泡段留在 guard 外面（换页签也要更新气泡）。
    const notesPanel = rail.querySelector<HTMLElement>('.rail-panel-notes')
    if (notesPanel && !notesPanel.hidden) {
      const docSize = editor.state.doc.content.size
      // 栏内流内内容的底边（相对栏顶）：卡片是绝对定位，页边栏自己的 chrome（head / 页签）与
      // 提示不参与 tops 计算，第一张卡会直接压在提示上（第 46 轮 T2）。从这里起算，并给面板让出高度。
      let flowBottom = 0
      // 先把 chrome 底算进来：批注为空时面板里没有任何提示，只有这部分兜底（第 94 轮 P1-1）
      // 第 143 轮 B2：栏头并进页签行，chrome 只剩 .rail-tabs 一块
      const chrome = rail.querySelector('.rail-tabs')
      if (chrome) {
        const bottom = chrome.getBoundingClientRect().bottom - railRect.top
        if (bottom > flowBottom) flowBottom = bottom
      }
      for (const child of Array.from(notesPanel.children)) {
        if (child.classList.contains('note')) continue
        if (child.classList.contains('rail-overall')) continue
        if (child.classList.contains('rail-cards-space')) continue
        const bottom = child.getBoundingClientRect().bottom - railRect.top
        if (bottom > flowBottom) flowBottom = bottom
      }
      let floor = flowBottom
      const next: Record<string, number> = {}
      // 第 140 轮 A1：卡片按正文位置升序排（分析流回来的顺序不保证），tops 才不会上下乱跳
      const sorted = annotations
        .filter((item) => item.status === 'pending')
        .sort((left, right) => left.from - right.from)

      for (const annotation of sorted) {
        const position = Math.min(Math.max(annotation.from, 0), Math.max(docSize - 1, 0))
        const height = cardRefs.current.get(annotation.id)?.offsetHeight ?? 96
        let natural = floor + 12
        try {
          natural = editor.view.coordsAtPos(position).top - railRect.top
        } catch {
          natural = floor + 12
        }
        const top = Math.max(natural, floor + 12)
        next[annotation.id] = Math.round(top)
        floor = top + height
      }

      // 最后一张卡的底 − 流内内容底 = 面板要占的高度（React 对相同值会 bail out）
      setRailSpace(sorted.length > 0 ? Math.max(0, Math.round(floor - flowBottom)) : 0)

      setTops((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next))
    }

    if (selection.to > selection.from) {
      try {
        const coords = editor.view.coordsAtPos(selection.to)
        setBubble({
          top: coords.bottom + 8,
          left: Math.min(coords.right + 8, window.innerWidth - 96),
        })
      } catch {
        setBubble(null)
      }
    } else {
      setBubble(null)
    }
  }, [annotations, editor, railTab, selection, sourceMode, tick, diffActive, railCollapsed, railWidth])

  /* ---------- 文件 ---------- */

  /** 打开文档时把上次的批注从 .sidelight/annotations 恢复回来 */
  const restoreAnnotationsFor = useCallback(
    async (file: WorkspaceFileNode | null) => {
      const opening = activeDocIdRef.current
      await annotationsWriteRef.current?.catch(() => undefined)
      if (!editor || !file?.path.includes('/')) return
      const space = workspaceRef.current
      if (!space || !space.rootHandle) return
      const dir = await parentDirectory(space, file.path)
      if (!dir) return
      const key = cacheKey(file.name)
      const store = await readAnnotationStore(dir, key)
      let saved = store.annotations
      let savedNotes = store.notes
      if (saved.length === 0 && savedNotes.length === 0) {
        const raw = await readCache(dir, 'annotations', key, file.name)
        if (raw) {
          const legacy = parseAnnotationStore(raw)
          saved = legacy.annotations
          savedNotes = legacy.notes
          await writeAnnotationStore(dir, key, { v: 2, annotations: saved, notes: savedNotes }, true)
        }
      }
      if (opening !== activeDocIdRef.current || (saved.length === 0 && savedNotes.length === 0)) return

      try {
        const index = buildTextIndex(editor.state.doc)
        const restored: Annotation[] = []
        const missing: DocNote[] = []
        for (const item of saved) {
          if (!item?.quote) continue
          const hit = safeQuoteRange(index, item)
          if (!hit) {
            missing.push({
              id: crypto.randomUUID(),
              kind: 'unresolved',
              note: item.note,
              quote: item.quote,
              createdAt: Date.now(),
            })
            continue
          }
          restored.push({ ...item, from: hit.from, to: hit.to })
        }
        setDocNotes([...savedNotes, ...missing])
        if (restored.length > 0) {
          setAnnotations(restored)
          show(`从 .sidelight 恢复了 ${restored.length} 条批注`)
        }
      } catch {
        // 缓存坏了就当没有
      }
    },
    [editor],
  )

  const loadIntoEditor = useCallback(
    (text: string, name: string, file: WorkspaceFileNode | null) => {
      // 第 129 轮 B-255：下一篇载入前先把上一篇的批注改动静默落盘（早于下面清空 annotations）
      void flushAnnotationWrite()
      if (!editor) return
      conflict(false)
      acceptedRef.current = []
      readSequence.current++
      if (deriveTimerRef.current) clearTimeout(deriveTimerRef.current)
      if (statsTimerRef.current) clearTimeout(statsTimerRef.current)
      reading.start(file, workspaceRef.current?.rootHandle, undefined, resumeView(text))
      // 读 workspaceRef 而不是 workspace：本函数的 deps 里没有 workspace，闭包会一直看到 null
      setAssetDocPath(file?.path ?? (workspaceRef.current ? `${workspaceRef.current.name}/${name}` : ''))
      // 换成普通文档：宿主流派结束，解析器与「等解析再写 src」的保护都切回工作区那套
      markHostMode(false)
      setAssetResolver(workspaceResolver)
      const split = splitFrontmatter(text)
      const footnoteSplit = extractFootnotes(split.body)
      eolRef.current = text.includes('\r\n') ? 'crlf' : 'lf'
      // 换了一篇文档：旧句柄不能跟过来
      saveTargetRef.current = null
      setFrontmatter(split.frontmatter)
      frontmatterRef.current = split.frontmatter
      setFootnotes(footnoteSplit.footnotes)
      footnotesRef.current = footnoteSplit.footnotes
      setOriginalText(text.length > 0 ? text : null)
      rawTextRef.current = text.length > 0 ? text : null
      // 刚读出来的就是磁盘现状：空文件也记 `''`（有效正文），mtime 在 setter 里异步补
      rememberDisk(text, file?.handle ?? null)
      hasSavedBaselineRef.current = false
      savedContentVersionRef.current = contentVersionRef.current
      loadEpochRef.current += 1
      activeDocIdRef.current += 1
      // 第 130 轮 B-261：换了一篇文档（打开 / 新建 / 草稿恢复都走这里），文档身份 +1
      setDocInstance((value) => value + 1)
      setSaveWarned(false)
      setAnalysisGoal('')
      // 切换文档时掐断正在跑的批注请求，结果不再落到新文档上
      abortRef.current?.abort()
      abortRef.current = null
      retryAnalysis.current = null
      chatAbortRef.current?.abort()
      chatAbortRef.current = null
      setDiscussingId(null)
      stopChecks()
      setAnalyzing(false)
      if (import.meta.env.DEV) performance.mark('sl-load-start')
      setMarkdown(footnoteSplit.body)
      // 载入即存在的结构损失才算基线；之后只拦仍命中同一结构位置的
      // 一次全文序列化同时给下面两处用：原来是两次入参逐字相同的调用（1 MB 文档纯浪费）
      const serialized = serializeDocument(editor, {
        frontmatter: split.frontmatter,
        footnotes: footnoteSplit.footnotes,
        original: text,
      })
      if (import.meta.env.DEV) performance.mark('sl-serialize-done')
      baselineLossesRef.current = text.length > 0 ? baselineLosses(text, serialized) : []
      setRisks(lossLabels(baselineLossesRef.current))
      // 基线用序列化结果：撤销回到载入态时应当刚好等于它
      baselineRef.current = serialized.replace(/\r\n/g, '\n')
      // 「与打开时相比」的基线同值：打开、新建、草稿恢复都走这个函数（第 100 轮 B-227）
      openedBaselineRef.current = baselineRef.current
      docNameRef.current = name
      fileRef.current = file
      setDocName(name)
      setActiveFile(file)
      // 打开/新建宿主工作区文件都走这里：把宿主 last.path 更新为树内路径（只带 token 与相对路径）。
      const openedHostToken = hostTokenOf(file?.handle)
      if (openedHostToken && file) void touchHostWorkspace(host, openedHostToken, file.path)
      cancelAutoSaveRef.current()
      setAutoSaveState('idle')
      setAutoSavedAt(null)
      setDraftRestored(false)
      draftGenerationRef.current += 1
      draftSuppressedRef.current = false
      if (draftTimerRef.current) {
        clearTimeout(draftTimerRef.current)
        draftTimerRef.current = null
      }
      // 换成普通文档：宿主模式结束，之后保存不再写回 argv 文件（模式标志已在本函数入口置 false）
      setHostDoc(null)
      setSaveError(null)
      setReadOnly(false)
      setAnnotations([])
      setDocNotes([])
      setUnresolved(0)
      setNotice(null)
      dirtyRef.current = false
      setDirty(false)
      setSourceRefCount(countReferenceDefinitions(text))
      if (text.length > 0 && hasReferenceDefinitions(text)) enterSourceFor(text, true)
      else setViewMode('edit')
      try {
        persistDocKey(text)
      } catch {
        // 大文件/配额满：内存里继续，别让载入失败
      }
      syncDocInfo(editor)
      if (import.meta.env.DEV) performance.mark('sl-sync-done')
      annotationsHydratedRef.current = false
      void restoreAnnotationsFor(file).finally(() => {
        annotationsHydratedRef.current = true
      })
      if (file?.handle) {
        const space = workspaceRef.current
        if (file.path.includes('/') && space?.rootHandle) {
          if (space.hostToken) {
            // 宿主工作区句柄不能进 IndexedDB（类实例不可结构化克隆）：只存 token + 显示名 + 树内路径
            saveHostWorkspaceSession({ token: space.hostToken, name: space.name, path: file.path })
          } else {
            markFsaWorkspace()
            void saveSession({
              kind: 'workspace',
              handle: space.rootHandle,
              name: space.name,
              path: file.path,
            })
          }
        } else {
          clearHostWorkspaceSession()
          void saveSession({ kind: 'file', handle: file.handle, name: file.name })
        }
      }
      if (file?.handle && workspaceRef.current && file.path.includes('/')) {
        const opening = activeDocIdRef.current
        const stillCurrent = () => opening === activeDocIdRef.current && !dirtyRef.current && !deletingRef.current
        void (async () => {
          try {
            const disk = await file.handle!.getFile()
            const dir = await parentDirectory(workspaceRef.current!, file.path)
            const cached = dir ? await readCacheText(dir, 'draft', cacheKey(file.name), file.name) : null
            if (!cached || cached.mtime <= disk.lastModified || cached.text === text) return
            if (!stillCurrent()) return
            const key = cacheKey(file.name)
            setNotice({
              text: '发现比磁盘新的草稿。恢复草稿，还是丢弃并保留磁盘正文？',
              kind: 'info',
              persist: true,
              actions: [
                {
                  label: '恢复草稿',
                  onClick: () => {
                    if (!stillCurrent()) return
                    enterSourceFor(cached.text)
                    sourceBaselineRef.current = text
                    sourceOriginalEntryRef.current = false
                    setDraftRestored(true)
                    setDirty(true)
                    dirtyRef.current = true
                    setNotice(null)
                  },
                },
                {
                  label: '丢弃',
                  onClick: () => {
                    if (!stillCurrent()) return
                    void (async () => {
                      if (dir) await removeCache(dir, 'draft', key, file.name)
                      setNotice(null)
                    })()
                  },
                },
              ],
            })
          } catch {
            // 草稿读不到就当没有
          }
        })()
      }
    },
    [editor, enterSourceFor, flushAnnotationWrite, setMarkdown, restoreAnnotationsFor, syncDocInfo, rememberDisk, markHostMode, workspaceResolver, host],
  )

  // 切换文档前先拦住未保存的改动。
  // 返回结局：loaded=已载入、confirm=弹了切换确认、same=就是当前这篇、stale=期间又换了别的文档。
  // 拖入成功提示要等 loaded（loadIntoEditor 会 setNotice(null)，先提示会被它清掉）。
  const requestLoad = useCallback(
    async (
      text: string,
      name: string,
      file: WorkspaceFileNode | null,
      onLoaded?: () => void,
    ): Promise<'loaded' | 'confirm' | 'same' | 'stale'> => {
      const request = ++readSequence.current
      // 宿主写回还在飞：先等它结束（或超时），别让旧回包改到新文档
      await Promise.all([waitForHostSave(), waitForCommit()])
      if (request !== readSequence.current || performingCommitRef.current || savingRef.current) return 'stale'
      if (dirtyRef.current) {
        // 选中的就是当前这篇（快速打开里回车、文件树上点自己）：没有切换可言，别弹「要保存吗」
        const same = file?.handle && activeFile?.handle ? await file.handle.isSameEntry(activeFile.handle).catch(() => false) : false
        if (request !== readSequence.current || performingCommitRef.current || savingRef.current) return 'stale'
        if (same) {
          focusEditor()
          return 'same'
        }
        setPendingSwitch({ text, name, file, after: onLoaded ? () => {
          reading.skipNext.current = true
          loadIntoEditor(text, name, file)
          onLoaded()
        } : undefined })
        return 'confirm'
      }
      reading.skipNext.current = !!onLoaded
      loadIntoEditor(text, name, file)
      onLoaded?.()
      return 'loaded'
    },
    [dirty, loadIntoEditor, waitForHostSave, activeFile],
  )

  const rememberWorkspace = useCallback((next: Workspace) => {
    const previous = fileRef.current
    if (previous?.path.includes('/') && workspaceRef.current?.rootHandle !== next.rootHandle) {
      // 保留原文档句柄，旧文件不能按相对路径绑定到新目录的同名稿。
      void flushAnnotationWrite()
      const detached = { ...previous, path: previous.name }
      fileRef.current = detached
      setActiveFile(detached)
      readSequence.current++
    }
    workspaceRef.current = next
    if (next.hostToken) {
      saveHostWorkspaceSession({ token: next.hostToken, name: next.name, path: '' })
      void touchHostWorkspace(host, next.hostToken, '')
    } else if (next.rootHandle) {
      markFsaWorkspace()
      void saveSession({ kind: 'workspace', handle: next.rootHandle, name: next.name, path: '' })
    }
  }, [host])

  const openFolder = useCallback(async () => {
    try {
      const next = await pickWorkspace()
      if (next) {
        setWorkspace(next)
        setSidebarTab('files')
        setNotice(null)
        rememberWorkspace(next)
      }
    } catch (error) {
      setNotice({ text: messageOf(error), kind: 'error' })
    }
  }, [rememberWorkspace])

  /** 超大文件被拒时说清正文仍是哪一篇：否则用户以为窗口里是刚点的大文件，Ctrl+S 会写错篇 */
  const tooLargeNote = useCallback(
    (name: string) => `「${name}」超过 5.5 MiB，仍在「${docNameRef.current}」`,
    [],
  )

  const openSingleFile = useCallback(async () => {
    try {
      const picked = await pickFile()
      if (!picked) return
      if ('tooLarge' in picked) {
        setNotice({ text: tooLargeNote(picked.name), kind: 'error' })
        return
      }
      requestLoad(picked.text, picked.name, {
        kind: 'file',
        name: picked.name,
        path: picked.name,
        handle: picked.handle,
      })
    } catch (error) {
      setNotice({ text: messageOf(error), kind: 'error' })
    }
  }, [requestLoad, tooLargeNote])

  const openWorkspaceFile = useCallback(
    async (file: WorkspaceFileNode) => {
      const request = ++readSequence.current
      const initial = activeDocIdRef.current
      try {
        const text = await readNode(file)
        if (request !== readSequence.current || initial !== activeDocIdRef.current || deletingRef.current) return
        return requestLoad(text, file.name, file)
      } catch (error) {
        if (request !== readSequence.current || initial !== activeDocIdRef.current) return
        setNotice({
          text: error instanceof Error && error.message.includes('文件太大') ? tooLargeNote(file.name) : messageOf(error),
          kind: 'error',
        })
      }
    },
    [requestLoad, tooLargeNote],
  )

  /** 关全局搜索：等对话框卸载后再把焦点送回正文，别落到 useDialogFocus 的顶栏兜底 */
  const closeGlobalSearch = useCallback(() => {
    setGlobalSearch(false)
    if (viewMode === 'source') focusSourceEditor()
    else if (viewMode !== 'preview') focusEditor()
  }, [viewMode])

  /** 关快速打开：同上按视图分派焦点。焦点还原交给这里，组件里的 useDialogFocus 不还原打开者（第 68 轮 B-146） */
  const closeQuickOpen = useCallback(() => {
    setQuickOpen(false)
    if (viewMode === 'source') focusSourceEditor()
    else if (viewMode !== 'preview') focusEditor()
  }, [viewMode])

  /** 点搜索结果：按路径找到节点打开文件，再把查找条打开并回填搜索词（第 59 轮 B-104） */
  const openGlobalSearchHit = useCallback(
    async (hit: SearchHit, term: string, snapshot: string) => {
      const node = flattenFiles(workspace?.root ?? null).find((file) => file.path === hit.path)
      setGlobalSearch(false)
      if (!node) {
        show('这个文件已经不在工作区里了，请重新搜索。')
        return
      }
      const locate = () => {
        setQuery(term)
        setFindCaseSensitive(false)
        setFindWholeWord(false)
        setFindOpen(true)
        setJump({ hit, term, snapshot })
      }
      const epoch = loadEpochRef.current
      try {
        const text = await readNode(node)
        if (epoch !== loadEpochRef.current || workspaceRef.current !== workspace) return
        const same = activeFile?.path === node.path
        if (text !== snapshot || (same && (dirtyRef.current || rawTextRef.current !== snapshot))) {
          show('文稿已变化，请保存后重新搜索。')
          return
        }
        if (same) locate()
        else await requestLoad(text, node.name, node, locate)
      } catch (error) {
        show(messageOf(error))
      }
    },
    [activeFile?.path, requestLoad, workspace, show],
  )

  /**
   * 拖入的第一项（第 54 轮 B-003）：文件夹开工作区，`.md` 直接打开，图片等仍给旧提示。
   * 句柄只用来决定保存落点；正文一律按 File 读，与「打开文件」同一道门槛。
   */
  const openDropped = useCallback(
    async (file: File, pending: Promise<FileSystemHandle | null> | null) => {
      // 用两个具体句柄组成的联合类型：`kind` 才能当判别式收窄（FileSystemHandle 本身收窄不了）
      let handle: FileSystemFileHandle | FileSystemDirectoryHandle | null = null
      try {
        handle = (pending ? await pending : null) as FileSystemFileHandle | FileSystemDirectoryHandle | null
      } catch {
        // 句柄拿不到就退回 File：能读正文，保存走另存为
        handle = null
      }

      if (handle?.kind === 'directory') {
        try {
          const next = await workspaceFromHandle(handle)
          setWorkspace(next)
          setSidebarTab('files')
          setNotice(null)
          rememberWorkspace(next)
          show(`已打开文件夹「${next.name}」`)
        } catch (error) {
          setNotice({ text: messageOf(error), kind: 'error' })
        }
        return
      }

      try {
        const picked =
          handle?.kind === 'file' ? await fileFromHandle(handle) : await fileFromDrop(file)
        if ('notMarkdown' in picked) {
          show('拖入的文件不会直接打开：请用「文件 → 打开文件」（Ctrl+Alt+O）')
          return
        }
        if ('tooLarge' in picked) {
          setNotice({ text: tooLargeNote(picked.name), kind: 'error' })
          return
        }
        const outcome = await requestLoad(picked.text, picked.name, {
          kind: 'file',
          name: picked.name,
          path: picked.name,
          handle: picked.handle,
        })
        // 弹了「切换文档」确认就不提示「已打开」：那一句会盖在确认框后面，还会说谎
        if (outcome === 'loaded') show(`已打开「${picked.name}」`)
      } catch (error) {
        setNotice({ text: messageOf(error), kind: 'error' })
      }
    },
    [requestLoad, show, tooLargeNote, rememberWorkspace],
  )

  /** 刷新文件树：adopt=按新路径重绑（新建/另存为/改名）；check=找不到就清成只能另存为；
      background=目录变化自动跟随（第 146 轮 B2）：不动身份/保存目标、不提示、不打断自动保存。
      announce:false 用于调用方自己会报结果的场景（改名），免得刷新计数提示顶掉专属提示 */
  const refreshTree = useCallback(
    async (options?: { mode?: 'adopt' | 'check' | 'background'; activePath?: string; announce?: boolean }): Promise<Workspace | null> => {
      const space = workspaceRef.current
      if (!space || !space.rootHandle) return null
      if (refreshingRef.current) {
        // 排队合并：当前刷新结束后用最新一次参数再跑一遍
        pendingRefreshRef.current = options ?? {}
        return null
      }
      const background = options?.mode === 'background'
      refreshingRef.current = true
      if (!background) {
        setTreeRefreshing(true)
        cancelAutoSaveRef.current()
      }
      try {
        const next = await refreshWorkspace(space)
        if (space.rootHandle !== workspaceRef.current?.rootHandle) return null
        if (!next) {
          // 后台刷新失败：静默留旧树，等下一次轮询/focus；手动刷新仍要报原因
          if (!background) setNotice({ text: '读不到文件夹了。请点「打开其他文件夹」重新授权。', kind: 'error' })
          return null
        }
        const before = flattenFiles(space.root)
        const after = flattenFiles(next.root)
        const treeChanged = treeSignature(space.root) !== treeSignature(next.root)
        const afterByPath = new Map(after.map((file) => [file.path, file]))
        // 结构没变就不 setWorkspace：后台轮询每 2.5 s 一次，整树重渲染没有意义
        if (!background || treeChanged) setWorkspace(next)
        const mode = options?.mode ?? 'check'
        const targetPath = options?.activePath ?? (deletingRef.current ? null : activeFile?.path)
        let missingName: string | null = null
        if (!background && targetPath) {
          const rebound = afterByPath.get(targetPath)
          if (rebound) {
            // 只有编辑器里载入的就是这个文件，才把身份与保存目标接过去。
            // 删除后撤销、改名「非当前」文件时，rebound 是别的文件：接过去会把当前正文写进它。
            if (fileRef.current?.path === rebound.path) {
              setActiveFile(rebound)
              saveTargetRef.current = rebound.handle ? { handle: rebound.handle, name: rebound.name } : null
            }
          } else if (mode === 'check') {
            setActiveFile(null)
            saveTargetRef.current = null
            missingName = activeFile?.name ?? targetPath.split('/').pop() ?? targetPath
          }
          // adopt 找不到时保留调用方刚设置的新值，不拿旧闭包清空
        }
        if (!background) {
          const added = after.filter((file) => !before.some((old) => old.path === file.path)).length
          const gone = before.filter((file) => !afterByPath.has(file.path)).length
          if ((added > 0 || gone > 0) && options?.announce !== false) show(`已刷新：新增 ${added} 个，消失 ${gone} 个`)
          if (missingName) {
            setNotice({
              text: `「${missingName}」已不在磁盘上（可能已删除、改名或移走），保存只能另存为。`,
              kind: 'error',
            })
          }
        }
        return next
      } finally {
        refreshingRef.current = false
        if (!background) setTreeRefreshing(false)
        const queued = pendingRefreshRef.current
        pendingRefreshRef.current = null
        if (queued) void refreshTreeRef.current(queued)
      }
    },
    [activeFile, show],
  )
  refreshTreeRef.current = refreshTree

  /** 上一次后台刷新的时刻（第 146 轮 B2）：focus 与轮询共用一条 MIN_GAP_MS 节流 */
  const autoRefreshAtRef = useRef(0)

  /**
   * 第 146 轮 B2：目录变化自动跟随。有 FileSystemObserver 就观察根目录（回调 300 ms 合并），
   * 没有就 2.5 s 轮询（只在页面可见时）；window.focus 与 visibilitychange→visible 立即补一次。
   * 只刷新树，不碰正文/选区/脏标记（refreshTree 的 background 分支）。
   */
  useEffect(() => {
    const root = workspace?.rootHandle ?? null
    if (!root) return
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let timerAt = 0
    let observer: FileSystemObserverLike | null = null
    const fire = () => {
      timer = null
      if (stopped) return
      const now = Date.now()
      const allowed = shouldAutoRefresh({
        hasRoot: true,
        visible: document.visibilityState === 'visible',
        refreshing: refreshingRef.current,
        lastAt: autoRefreshAtRef.current,
        now,
      })
      if (!allowed) return
      autoRefreshAtRef.current = now
      void refreshTreeRef.current({ mode: 'background' })
    }
    // 合并窗口内只保留最早的一次（轮询/focus 的延迟是 0，observer 是 300 ms）
    const schedule = (delay: number) => {
      if (stopped) return
      const at = Date.now() + delay
      if (timer !== null && timerAt <= at) return
      if (timer !== null) clearTimeout(timer)
      timerAt = at
      timer = setTimeout(fire, delay)
    }
    const onVisibleOrFocus = () => schedule(0)
    // 宿主适配器不是真 FSA 句柄：FileSystemObserver 观察不了它，直接走 2.5 s 轮询
    const Ctor = isHostBackedHandle(root) ? null : observerCtor(window)
    if (Ctor) {
      try {
        observer = new Ctor(() => schedule(OBSERVER_DEBOUNCE_MS))
        const result = observer.observe(root, { recursive: true }) as Promise<void> | void
        if (result && typeof result.catch === 'function') result.catch(() => {})
      } catch {
        // 合成句柄或不支持的实现：退回轮询
        observer = null
      }
    }
    const poll = observer
      ? null
      : setInterval(() => {
          if (document.visibilityState === 'visible') schedule(0)
        }, POLL_INTERVAL_MS)
    window.addEventListener('focus', onVisibleOrFocus)
    document.addEventListener('visibilitychange', onVisibleOrFocus)
    return () => {
      stopped = true
      if (timer !== null) clearTimeout(timer)
      if (poll !== null) clearInterval(poll)
      window.removeEventListener('focus', onVisibleOrFocus)
      document.removeEventListener('visibilitychange', onVisibleOrFocus)
      observer?.disconnect()
    }
  }, [workspace?.rootHandle])

  /** 重命名提交前：等在飞保存、停草稿计时、递增两套 generation */
  const prepareRename = useCallback(async () => {
    await waitForCommit()
    deletingRef.current = true
    autoSaveGenerationRef.current += 1
    draftGenerationRef.current += 1
    cancelAutoSaveRef.current()
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }
    deletingRef.current = false
  }, [waitForCommit])

  /** 改名成功后一次性同步身份、保存目标、标题、本地草稿名与缓存键 */
  const handleRenamedFile = useCallback(
    async (oldFile: WorkspaceFileNode, newName: string) => {
      const cut = oldFile.path.lastIndexOf('/')
      const newPath = cut >= 0 ? `${oldFile.path.slice(0, cut)}/${newName}` : newName
      // 重命名：树变了，旧的删除恢复入口不再可信（第 84 轮 B-142）
      const wasActive = activeFile?.path === oldFile.path
      loadEpochRef.current += 1
      activeDocIdRef.current += 1
      if (wasActive) {
        const renamed: WorkspaceFileNode = { ...oldFile, name: newName, path: newPath }
        setActiveFile(renamed)
        fileRef.current = renamed
        docNameRef.current = newName
        setDocName(newName)
        saveTargetRef.current = renamed.handle ? { handle: renamed.handle, name: newName } : null
        try {
          const raw = localStorage.getItem(DOC_KEY)
          if (raw) {
            const parsed = JSON.parse(raw) as Record<string, unknown>
            parsed.name = newName
            localStorage.setItem(DOC_KEY, JSON.stringify(parsed))
          }
        } catch {
          // 草稿名同步失败不影响磁盘改名
        }
      }
      if (wasActive) {
        // 当前文件改名/移动：宿主 last.path 跟着改成新树内路径
        const renamedHostToken = hostTokenOf(oldFile.handle)
        if (renamedHostToken) void touchHostWorkspace(host, renamedHostToken, newPath)
      }

      const space = workspaceRef.current
      if (space && oldFile.name !== newName && cacheKey(oldFile.name) !== cacheKey(newName)) {
        try {
          const dir = await parentDirectory(space, oldFile.path)
          if (dir) {
            for (const kind of ['draft', 'annotations'] as const) {
              const text = await readCache(dir, kind, cacheKey(oldFile.name))
              if (text === null) continue
              const written = await writeCache(dir, kind, cacheKey(newName), text)
              if (written) {
                await removeCache(dir, kind, cacheKey(oldFile.name))
              } else {
                setNotice({
                  text: '旧草稿/批注仍在，未自动迁移（可在 .sidelight 手动处理）。',
                  kind: 'error',
                })
              }
            }
            // 修订快照跟着改名：清单按文件名里的键哈希读，键不搬就一条都看不到（第 123 轮 B-254）
            await migrateRevisions(dir, cacheKey(oldFile.name), cacheKey(newName))
          }
        } catch {
          setNotice({ text: '缓存迁移失败，旧草稿/批注仍在。', kind: 'error' })
        }
      }

      // 改名的结果由本函数报，别让刷新文案（新增 1 个，消失 1 个）顶掉它
      await refreshTree({ mode: 'adopt', activePath: newPath, announce: false })
      show(`已重命名：${oldFile.name} → ${newName}`)
    },
    [activeFile, refreshTree, show, host],
  )

  /**
   * 顶栏标题改名（第 144 轮 A3）：双击标题或「文件 → 重命名文档…」进入。
   * 宿主单文件不给改（标题改了也写不回原文件，重开会变回旧名）；
   * 宿主请走「另存为」，只读文件夹里已有落点也别改（同样会变成假改名）。
   */
  const startRename = useCallback(() => {
    if (hostDoc?.ready) {
      setNotice({ text: '宿主文件请用「文件 → 另存为」换名字。', kind: 'info', persist: true })
      return
    }
    setNameDraft(docNameRef.current)
    setNameEditing(true)
  }, [hostDoc])

  const cancelRename = useCallback(() => setNameEditing(false), [])

  const commitDocName = useCallback(async () => {
    if (!nameEditing) return
    const parsed = validateDocName(nameDraft, docNameRef.current)
    if (!parsed.ok) {
      // 留在编辑态，让用户改；这条是真错误，不是「文件夹只读」那种安静状态
      setNotice({ text: parsed.error, kind: 'error' })
      return
    }
    setNameEditing(false)
    if (parsed.unchanged) return
    const file = activeFile
    if (file?.handle) {
      const space = workspaceRef.current
      const dir = space ? await parentDirectory(space, file.path) : null
      if (dir) {
        await prepareRename()
        const result = await renameFile(dir, file.handle, file.name, parsed.name)
        if (!result.ok) {
          setNotice({ text: result.error, kind: 'error' })
          return
        }
        await handleRenamedFile(file, result.name)
        return
      }
    }
    // 还没有落点（空白新文档 / 拖入的 File）：只改文档名，Ctrl+S 按新名字落盘
    docNameRef.current = parsed.name
    setDocName(parsed.name)
    setNotice({ text: `已改名为「${parsed.name}」，保存时会用这个名字。`, kind: 'info', ttl: 2000 })
  }, [activeFile, handleRenamedFile, nameDraft, nameEditing, prepareRename])

  // 进入编辑态就把输入框聚焦并全选：双击标题后可以直接打字
  useEffect(() => {
    if (!nameEditing) return
    const input = nameInputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [nameEditing])

  const createFolder = useCallback(async () => {
    const space = workspaceRef.current
    const root = space ? space.rootHandle : null
    if (!root) return
    const input = window.prompt('新建文件夹的名字')
    const name = (input ?? '').trim()
    if (!name) return
    try {
      try {
        await root.getDirectoryHandle(name, { create: false })
        setNotice({ text: '已存在同名文件夹。', kind: 'error' })
        return
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
      }
      await root.getDirectoryHandle(name, { create: true })
      await refreshTree()
      show(`已新建文件夹 ${name}`)
    } catch (error) {
      setNotice({ text: `新建文件夹失败：${writeReasonOf(error)}。`, kind: 'error' })
    }
  }, [refreshTree, show])



  /** 工作区根目录里已经占用的名字（新建与「无句柄保存」取不撞名的文件名时共用一个来源） */
  const rootNames = useCallback((space: Workspace): string[] => {
    const used: string[] = []
    if (space.root?.kind === 'dir') for (const child of space.root.children) used.push(child.name)
    return used
  }, [])

  const nextNewName = useCallback(
    (space: Workspace): string => freeRootName('未命名.md', rootNames(space)),
    [rootNames],
  )

  /** 新建：有真实文件夹就建空文件并刷新树快照；示例/空态只换内存文档 */
  const startNewDocument = useCallback(async () => {
    await waitForHostSave()
    // 新建文档：树里的恢复入口随之失效（第 84 轮 B-142）
    // 新建/关闭文档：始终从空白未命名文档开始，不替用户在文件夹里建文件
    loadIntoEditor('', '未命名.md', null)
    focusEditor()
  }, [loadIntoEditor, waitForHostSave])

  /**
   * 只读文件夹里新建（第 144 轮 A3）：不去撞墙试写，直接给一篇空白文档并打开改名输入框。
   * 顺序要紧：loadIntoEditor 会 setNotice(null)，提示必须等它跑完再出。
   */
  const newDocumentForNaming = useCallback(async () => {
    await startNewDocument()
    // startNewDocument 里的 focusEditor 是 rAF：等它先把焦点交给正文，再开输入框，
    // 否则焦点被抢走 → 输入框立刻 blur 自动取消（第 144 轮实测）。
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    )
    // loadIntoEditor 之后 docNameRef 要等一次渲染才同步：这里直接落定，输入框别带上一篇的名字
    docNameRef.current = '未命名.md'
    setNotice({ text: '这里写不进去：给它起个名字，保存时用「另存为」。', kind: 'info', persist: true })
    startRename()
  }, [startNewDocument, startRename])

  /** 新建前先走同一套未保存确认；取消则什么都不做 */
  const createWorkspaceFile = useCallback(async () => {
    await waitForHostSave()
    // 新建文件：树变了，旧的删除恢复入口不再可信（第 84 轮 B-142）
    const space = workspaceRef.current
    const root = space?.rootHandle
    if (!space || !root || space.root?.kind !== 'dir') {
      loadIntoEditor('', '未命名.md', null)
      focusEditor()
      return
    }
    // 第 145 轮：不再预探测文件夹能不能写——直接试建；失败才转「命名 + 另存为」。
    // 这样「能写」的文件夹不必先多一次 `.sidelight` 探测，只读的也不会被提前标成死路。
    try {
      const name = nextNewName(space)
      const handle = await createFreshFile(root, name)
      const path = `${space.name}/${name}`
      const file: WorkspaceFileNode = { kind: 'file', name, path, handle }
      loadIntoEditor('', name, file)
      setActiveFile(file)
      saveTargetRef.current = { handle, name }
      await refreshTree({ mode: 'adopt', activePath: path })
      show(`已新建 ${name}`)
      focusEditor()
    } catch (error) {
      // 试建失败：给一篇能起名字的空白稿，之后保存走「另存为」，不把用户留在死路里
      await newDocumentForNaming()
      setNotice({
        text: `新建失败：${writeReasonOf(error)}。已打开空白文档；按「另存为」选一个能写的位置。`,
        kind: 'error',
        persist: true,
      })
    }
  }, [loadIntoEditor, newDocumentForNaming, nextNewName, refreshTree, show, waitForHostSave])

  const newFileInWorkspace = useCallback(() => {
    if (dirty) {
      setPendingSwitch({ text: '', name: '未命名.md', file: null, after: () => void createWorkspaceFile() })
      return
    }
    void createWorkspaceFile()
  }, [createWorkspaceFile, dirty])

  /** 冷启动草稿确认：保留草稿 → 不载入宿主文件、之后保存走另存为 */
  const keepDraft = useCallback(() => {
    setDraftPrompt(null)
    hostPayloadRef.current = null
    // 不再代表宿主文件：相对图回到「浏览器里没有可解析的图」那套（第 82 轮 B-121）
    markHostMode(false)
    setHostDoc(null)
    setNotice({ text: '已保留本地草稿；宿主文件没有载入，保存会走「另存为」。', kind: 'info', persist: true })
  }, [markHostMode])

  /** 冷启动草稿确认：继续打开 → 载入宿主正文 */
  const openHostAnyway = useCallback(() => {
    const payload = hostPayloadRef.current
    hostPayloadRef.current = null
    setDraftPrompt(null)
    if (payload) applyHostPayload(payload)
  }, [applyHostPayload])

  /** Blob + a.download；失败就抛给调用方，让用户看到「保存 / 导出失败」 */
  const saveBlob = useCallback((name: string, content: string, type: string) => {
    const blob = new Blob([content], { type })
    const url = URL.createObjectURL(blob)
    try {
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = name
      anchor.click()
    } finally {
      URL.revokeObjectURL(url)
    }
  }, [])

  /**
   * 作废一篇文档的停笔草稿（第 81 轮 B-153）：保存成功、撤销回基线都走它。
   * 顺序照草稿计时器那条路（`:769-785`）：先停表、再推代际，在飞的一轮写完会自己复查代际并补删。
   * 另存为之后旧名字的草稿留着会误导恢复，新旧两个名字的主键都清一遍。
   */
  const discardDraftFor = useCallback(
    async (name: string, oldName?: string) => {
      if (draftTimerRef.current) {
        clearTimeout(draftTimerRef.current)
        draftTimerRef.current = null
      }
      draftGenerationRef.current += 1
      const directory = cacheDirFor()
      await enqueueDraft(async () => {
      const dir = await directory
      if (!dir) return
      const keys = new Set<string>()
      for (const entry of [oldName, name]) {
        if (!entry) continue
        keys.add(cacheKey(entry))
      }
      for (const key of keys) await removeCache(dir, 'draft', key)
      })
    },
    [cacheDirFor],
  )

  /** 保存成功后的统一收尾：新句柄就是文档身份，基线更新；成功反馈只进状态栏，不再弹 toast */
  const finishSaved = useCallback(
    (name: string, target: FileWriteTarget, normalized: string, withEol: string, keepLosses = false, expected?: { epoch: number; docId: number; path: string }, version = contentVersionRef.current, detached = false) => {
      if (
        expected &&
        (expected.epoch !== loadEpochRef.current ||
          expected.docId !== activeDocIdRef.current ||
          expected.path !== (fileRef.current?.path ?? expected.path))
      ) {
        // 写盘期间文档身份已变：只丢弃这次收尾，不改 activeFile/docName/baseline/dirty
        return false
      }
      const oldName = docNameRef.current
      if (detached) {
        activeDocIdRef.current++
        readSequence.current++
        reading.start({ kind: 'file', name, path: name, handle: target.handle })
        void saveSession({ kind: 'file', name, handle: target.handle })
      }
      saveTargetRef.current = target
      baselineRef.current = normalized
      docNameRef.current = name
      setDocName(name)
      setActiveFile((previous) => {
        const cut = !detached && previous?.path ? previous.path.lastIndexOf('/') : -1
        return {
          kind: 'file',
          name,
          path: cut >= 0 ? `${previous!.path.slice(0, cut)}/${name}` : name,
          handle: target.handle,
        }
      })
      setOriginalText(withEol)
      rawTextRef.current = withEol
      // 刚写进去的就是磁盘现状：下一次保存可以凭这份快照判断要不要读回，不用整篇读盘
      rememberDisk(withEol, target.handle)
      hasSavedBaselineRef.current = true
      savedContentVersionRef.current = version
      const newer = version !== contentVersionRef.current
      conflict(false)
      // 刚写入的内容就是新基线：不再有已知结构损失
      // 源码模式保存的是原文：保留载入时的结构损失基线，切回富文本后仍要拦
      if (!keepLosses) {
        baselineLossesRef.current = []
        setRisks([])
      }
      setDraftRestored(false)
      dirtyRef.current = newer
      setDirty(newer)
      // 保存成功：让 Git 状态控制器刷新一次（不随按键刷新）
      setSaveTick((value) => value + 1)
      // 另存为之后有了新落点，只读横幅可以撤掉
      setReadOnly(false)
      // 另存为成功：告诉宿主忘掉 argv 路径，之后 Ctrl+S 走句柄/另存为
      if (hostDoc) {
        void clearHostDraftRef.current()
        host?.postMessage({ v: 1, type: 'forget' })
        // 有了新落点就不再是宿主文档（相对图随之退出 /__asset 那套，第 82 轮 B-121）
        markHostMode(false)
        setHostDoc(null)
      }
      autoFailCountRef.current = 0
      setAutoSaveState('idle')
      if (newer) {
        scheduleDraftRef.current(contentRef.current())
        scheduleAutoSaveRef.current()
        return false
      }
      try {
        persistDocKey(withEol)
      } catch {
        // 配额满：磁盘已保存成功，本地兜底可失败
      }
      // 保存成功等于草稿作废：停表 + 推代际 + 删主键（第 81 轮 B-153 抽成 discardDraftFor）
      void discardDraftFor(detached ? oldName : name, oldName)
      return true
    },
    [discardDraftFor, hostDoc, rememberDisk, markHostMode],
  )

  /** 真正写盘：有句柄写句柄，没有就弹保存位置；调用前已经过差异门 */
  /** 有真实工作区时，无句柄保存落到根目录，不弹系统另存为 */
  const saveIntoWorkspace = useCallback(
    async (normalized: string, withEol: string): Promise<boolean> => {
      const version = contentVersionRef.current
      const space = workspaceRef.current
      const root = space?.rootHandle
      if (!space || !root || space.root?.kind !== 'dir') return false
      // 用当前文档名（改名后立刻 Ctrl+S 不能落回旧名）：重名才加 ` 2`
      const name = freeRootName(docNameRef.current, rootNames(space))
      const handle = await createFreshFile(root, name)
      const file: WorkspaceFileNode = { kind: 'file', name, path: `${space.name}/${name}`, handle }
      const created = await handle.getFile()
      if (created.size !== 0) throw new Error('已有同名文件，请另存为。')
      await writeNode(file, withEol, undefined, created.lastModified)
      const clean = finishSaved(name, { handle, name }, normalized, withEol, false, undefined, version)
      setActiveFile(file)
      // 保存成功只在状态栏反馈：不要把「已刷新：新增 1 个」当 toast 弹到页面底部
      await refreshTree({ mode: 'adopt', activePath: file.path, announce: false })
      // 新建/根目录保存成功：宿主 last.path 指向新文件
      const savedHostToken = hostTokenOf(handle)
      if (space.hostToken && savedHostToken === space.hostToken) void touchHostWorkspace(host, savedHostToken, file.path)
      return clean
    },
    [finishSaved, refreshTree, rootNames, host],
  )

  /**
   * 保存成功后留一份修订快照（第 99 轮 B-226）。正文不落盘，只留 digest、字节数与当时的批注；
   * 快照是后台附加物，任何失败都不影响保存结果，所以整条 fire-and-forget。
   */
  const recordRevision = useCallback(
    (key: string, text: string, bytesText: string) => {
      // 先同步拍批注快照：异步里再读 ref 会拿到后来重跑过的那批
      const annotations = annotationsRef.current
      const notes = docNotesRef.current
      void (async () => {
        const dir = await cacheDirFor()
        if (!dir) return
        // 第 124 轮 B-257：拿到 id（新写或同 id 已存在都算）才推代际——面板开着时据此重读清单
        const id = await writeRevision(dir, key, text, annotations, notes, bytesText)
        if (id) setRevisionEpoch((value) => value + 1)
      })()
    },
    [cacheDirFor],
  )

  /**
   * 另存为的实际写入（调用前已过差异门）。返回 true 表示真的写盘成功：
   * 只读文件夹里「保存」直接走它时，调用方要能区分「用户取消」与「写成功」（第 144 轮 A3）。
   */
  const performSaveAs = useCallback(
    async (normalized: string, withEol: string): Promise<boolean> => {
      const version = contentVersionRef.current
      const identity = activeDocIdRef.current
      try {
        // 读 ref 不读 state：改名后立刻另存为要落到新名字（第 144 轮）
        const result = await saveAsFile(docNameRef.current, withEol)
        if (result === null) {
          setNotice({ text: '已取消保存。', kind: 'info' })
          return false
        }
        if (result === 'unsupported') {
          saveBlob(docNameRef.current, withEol, 'text/markdown;charset=utf-8')
          setNotice({
            text: '无法确认落点：已交给浏览器下载。要写回文件，请换一个支持选择保存位置的浏览器。',
            kind: 'info',
            persist: true,
          })
          return false
        }
        if (identity !== activeDocIdRef.current) return false
        return finishSaved(result.name, result, normalized, withEol, false, undefined, version, true)
      } catch (error) {
        // 这里自己就是另存为，不再挂「另存为」按钮（点了只会再开一次选择器）
        const failure = describeSaveFailure(error, docNameRef.current)
        setNotice({ text: failure.text, kind: 'error', action: undefined })
        return false
      }
    },
    [finishSaved, saveBlob],
  )

  const performCommit = useCallback(
    async (normalized: string, withEol: string, keepLosses = false) => {
      if (conflictRef.current || performingCommitRef.current) return false
      const generation = autoSaveGenerationRef.current
      const version = contentVersionRef.current
      const currentHandle = activeFile?.handle ?? null
      const target =
        saveTargetRef.current ??
        (activeFile?.handle ? { handle: activeFile.handle, name: activeFile.name } : null)

      try {
        if (target) {
          // 删除开始后旧句柄不能再写；刷新只影响绑定，不阻止已开始的写盘
          if (
            deletingRef.current ||
            generation !== autoSaveGenerationRef.current ||
            (currentHandle !== null && target.handle !== currentHandle)
          ) {
            return false
          }
          const startedEpoch = loadEpochRef.current
          const startedDocId = activeDocIdRef.current
          const startedPath = fileRef.current?.path ?? ''
          // 正文没变就别写：磁盘上已经是这份内容（第 51 轮 F1）。不进 finishSaved，
          // 但要把脏标记同步清掉，否则状态栏会一直挂着「未保存」
          if (normalized === baselineRef.current) {
            dirtyRef.current = false
            setDirty(false)
            // 撤销后 300 ms 内按 Ctrl+S 落这条（第 81 轮 B-153）：脏标记还没翻转，
            // 上面 onUpdate 的翻转来不及清，模态期间留下的残草稿在这里作废。
            void discardDraftFor(docNameRef.current)
            return true
          }
          const diskFile = await target.handle.getFile()
          const snapshot = diskRef.current
          const previousText = await diskFile.text()
          if (startedDocId !== activeDocIdRef.current || startedEpoch !== loadEpochRef.current || performingCommitRef.current) return false
          if (snapshot === null || snapshot !== previousText) {
            conflict(true)
            scheduleDraftRef.current(contentRef.current())
            return false
          }
          const writing = writeNode(
            { kind: 'file', name: target.name, path: activeFile?.path ?? target.name, handle: target.handle },
            withEol,
            () =>
              startedEpoch === loadEpochRef.current &&
              startedDocId === activeDocIdRef.current &&
              startedPath === (fileRef.current?.path ?? '') &&
              !deletingRef.current,
            diskFile.lastModified,
          )
          performingCommitRef.current = writing
          try {
            if (!await writing) return false
          } finally {
            performingCommitRef.current = null
          }
          // 写后身份校验：不匹配就只清收尾，不回写身份状态
          if (deletingRef.current) return false
          const ok = finishSaved(target.name, target, normalized, withEol, keepLosses, {
            epoch: startedEpoch,
            docId: startedDocId,
            path: startedPath,
          }, version)
          // 保存成功：宿主工作区文件把宿主 last.path 更新为当前树内路径
          const savedHostToken = hostTokenOf(target.handle)
          if (ok && savedHostToken && startedPath) void touchHostWorkspace(host, savedHostToken, startedPath)
          // digest 用 LF 规范形、字节数用真正写盘的 withEol（CRLF 文件字节更长）
          if (ok) recordRevision(cacheKey(target.name), normalized, withEol)
          return ok
        }

        // 还没有落点：先试写当前文件夹；写类错误（没权限 / 不允许改写 / 位置不在了）直接转「另存为」，
        // 别让用户先看一句失败再自己找按钮（第 145 轮 A1，原先靠「只读」预探测跳过首写）。
        try {
          if (workspaceRef.current?.rootHandle && workspaceRef.current.root?.kind === 'dir') {
            return await saveIntoWorkspace(normalized, withEol)
          }
        } catch (error) {
          if (!isWriteDenied(error)) throw error
          return await performSaveAs(normalized, withEol)
        }
        const result = await saveAsFile(docNameRef.current, withEol)
        if (result === null) {
          // 用户取消：不留「已保存」的假象
          setNotice({ text: '已取消保存。', kind: 'info' })
          return false
        }
        if (result === 'unsupported') {
          saveBlob(docNameRef.current, withEol, 'text/markdown;charset=utf-8')
          setNotice({
            text: '无法确认落点：已交给浏览器下载。要写回文件，请用「另存为」选择位置。',
            kind: 'info',
            persist: true,
            action: { label: '另存为', onClick: () => saveAsCopyRef.current() },
          })
          return false
        }
        loadEpochRef.current += 1
        activeDocIdRef.current += 1
        return finishSaved(result.name, result, normalized, withEol, false, undefined, version, true)
      } catch (error) {
        // 手动保存失败也要留草稿：否则正文只剩内存一份（自动保存失败有 runAutoSave 那条兜底）。
        // writeDraftFallback 声明在下面，走 ref；它自己会 catch，不等它。
        if (error instanceof DOMException && error.name === 'InvalidModificationError') conflict(true)
        void writeDraftFallbackRef.current(contentRef.current())
        const failure = describeSaveFailure(error, target?.name ?? docNameRef.current)
        setNotice({
          text: failure.text,
          kind: 'error',
          action: failure.canSaveAs ? { label: '另存为', onClick: () => saveAsCopyRef.current() } : undefined,
        })
        return false
      }
    },
    [activeFile, discardDraftFor, finishSaved, performSaveAs, recordRevision, saveBlob, saveIntoWorkspace, host],
  )

  /**
   * 只看正文、不看视图的序列化。
   * 退出源码时要用它做判据：`currentMarkdown()` 在源码模式里直接返回 `sourceText`，
   * 拿它比「源码没改」会恒真，源码里的编辑就被静默丢掉了（第 42 轮）。
   */
  const serializeBodyNow = useCallback(() => {
    if (!editor) return ''
    const original = rawTextRef.current ?? originalText
    return serializeDocument(editor, {
      frontmatter: frontmatterRef.current,
      footnotes: footnotesRef.current,
      original,
    })
  }, [editor, originalText])

  const currentMarkdown = useCallback(
    () => (sourceMode ? sourceText : serializeBodyNow()),
    [sourceMode, sourceText, serializeBodyNow],
  )

  // onUpdate 里拿不到这个 useCallback（声明在后面），用 ref 转一手
  useEffect(() => {
    contentRef.current = currentMarkdown
  }, [currentMarkdown])

  /** 保存前统一准备：LF 给宿主，EOL 给文件；末尾换行跟随原文（保住字节） */
  const prepareSave = useCallback(() => {
    // 归一化与基线同源（第 48 轮）：补末尾换行的规则只写在一个函数里
    const normalized = normalizeForBaseline(currentMarkdown(), originalText)
    const withEol = eolRef.current === 'crlf' ? normalized.replace(/\n/g, '\r\n') : normalized
    return { normalized, withEol }
  }, [currentMarkdown, originalText])

  const performSwitch = useCallback(() => {
    const next = pendingSwitch
    setPendingSwitch(null)
    if (!next) return
    if (next.after) {
      next.after()
      return
    }
    loadIntoEditor(next.text, next.name, next.file)
  }, [pendingSwitch, loadIntoEditor])

  const runSave = useCallback(
    async (pending: PendingConfirm) => {
      if (pending.target === 'host') {
        // 宿主只收 LF 归一化文本
        sendHostSaveRef.current(pending.normalized)
        return
      }
      if (pending.target === 'saveAs') {
        if (await performSaveAs(pending.normalized, pending.withEol)) {
          flashManualSaved()
          pending.after?.()
        } else {
          pending.onAbort?.()
        }
        return
      }
      if (pending.target === 'switch' && hostDoc?.ready && hostDoc.writable) {
        // 宿主文档：先写回，save-result ok 后再切换/打开最近项
        hostSwitchPendingRef.current = true
        sendHostSaveRef.current(pending.normalized)
        return
      }
      const ok = await performCommit(pending.normalized, pending.withEol, sourceMode)
      if (!ok) {
        pending.onAbort?.()
        return
      }
      if (pending.target === 'switch') performSwitch()
      else {
        // 成功只在状态栏反馈；底部 toast 只留给失败、取消与无法确认落点
        flashManualSaved()
        pending.after?.()
      }
    },
    [flashManualSaved, hostDoc, performSaveAs, performCommit, performSwitch, sourceMode],
  )

  /** 保存路径的统一入口（导出不写盘，走同一判据但只提示）：先过差异门，确认后才真正写 */
  const requestSave = useCallback(
    (target: SaveTarget, after?: () => void, onAbort?: () => void): boolean => {
      if (!editor) return false
      // 源码框组合输入中按 Ctrl+S：sourceText 里还是未提交的拼音，不能写进盘（第 69 轮 B-149 第二出口）
      if (sourceMode && sourceComposingRef.current) {
        show('先完成候选字，再保存。')
        return false
      }
      if (target !== 'saveAs' && conflictRef.current) {
        setPendingSwitch(null)
        setAutoSaveState('external')
        return false
      }
      cancelAutoSaveRef.current()
      let goal = target
      if (goal === 'host' && (hostDoc === null || !hostDoc.ready)) return false
      if (goal === 'host' && hostDoc && !hostDoc.writable) goal = 'saveAs'
      if (goal === 'host' && !dirty) {
        setNotice({ text: '没有改动，未写入。', kind: 'info', ttl: 1500 })
        return false
      }
      // 普通文件保存也一样：没有改动就不写盘（第 51 轮 F1）。判据读同步的 dirtyRef，
      // 不读可能晚一拍的状态。落点未知的新文档不拦——空文档否则连文件都建不出来。
      // 「另存为」永远不走这条门：不动字也可能只是想复制一份到别处。
      if (goal === 'file' && !dirtyRef.current && (saveTargetRef.current || fileRef.current?.handle)) {
        setNotice({ text: '没有改动，未写入。', kind: 'info', ttl: 1500 })
        return false
      }
      if (goal === 'switch' && after) {
        // 脏文档点最近项：走统一的「保存并切换」确认，after 只挂在这条新目标上
        setPendingSwitch({ text: '', name: '最近打开', file: null, after })
        return true
      }
      if (goal === 'switch' && !dirty) {
        performSwitch()
        return true
      }

      const { normalized, withEol } = prepareSave()
      const losses = originalText !== null ? activeLosses(originalText, normalized, baselineLossesRef.current) : []
      if (losses.length > 0 && !saveWarned) {
        setPendingConfirm({ normalized, withEol, target: goal, losses, after, onAbort })
        return true
      }
      void runSave({ normalized, withEol, target: goal, losses: [], after, onAbort })
      return true
    },
    [editor, hostDoc, dirty, originalText, saveWarned, prepareSave, runSave, performSwitch, sourceMode, show],
  )

  /** 确认回调：唯一置 saveWarned 的地方 */
  const confirmSave = useCallback(() => {
    const pending = pendingConfirm
    if (!pending) return
    setSaveWarned(true)
    setPendingConfirm(null)
    void runSave(pending)
  }, [pendingConfirm, runSave])

  /** 取消：不写任何字节，也不动 dirty */
  const cancelConfirm = useCallback(() => {
    const pending = pendingConfirm
    setPendingConfirm(null)
    pending?.onAbort?.()
  }, [pendingConfirm])

  const finishGitSave = useCallback((ok: boolean) => {
    const resolve = gitSaveWaitRef.current
    gitSaveWaitRef.current = null
    resolve?.(ok)
  }, [])

  /**
   * Git 提交前保存：走现有保存链（含结构损失确认、另存为），成功返回 true；取消/失败返回 false（不提交）。
   * 宿主单文件文档走宿主写回并等落盘；工作区文档走 performCommit 链，由 after / onAbort 回报结果。
   */
  const saveForGitCommit = useCallback(async (): Promise<boolean> => {
    if (savingRef.current || pendingIdsRef.current.size > 0) await waitForHostSave()
    if (performingCommitRef.current) await waitForCommit()
    if (performingCommitRef.current) {
      setNotice({ text: '正在保存，请稍候再提交。', kind: 'info' })
      return false
    }
    if (!dirtyRef.current) return true
    if (conflictRef.current) return false
    if (hostDoc?.ready && hostDoc.writable) {
      if (sourceMode && sourceComposingRef.current) {
        setNotice({ text: '先完成候选字，再保存。', kind: 'info' })
        return false
      }
      const { normalized } = prepareSave()
      if (originalText !== null && !saveWarned && activeLosses(originalText, normalized, baselineLossesRef.current).length > 0) {
        show('保存可能改变原文格式，请先手动保存并确认。')
        return false
      }
      sendHostSaveRef.current(normalized, 'manual')
      await waitForHostSave()
      return !dirtyRef.current
    }
    return await new Promise<boolean>((resolve) => {
      gitSaveWaitRef.current = resolve
      const started = requestSave('file', () => finishGitSave(true), () => finishGitSave(false))
      if (!started && gitSaveWaitRef.current === resolve) finishGitSave(!dirtyRef.current)
    })
  }, [finishGitSave, hostDoc, originalText, saveWarned, prepareSave, requestSave, sourceMode, waitForCommit, waitForHostSave])

  const [recycling, setRecycling] = useState(false)
  const removeFile = useCallback(
    async (node: WorkspaceFileNode, choice: 'clean' | 'discard' | 'save') => {
      if (!node.handle || deletingRef.current) return
      const wasActive = fileRef.current?.path === node.path
      const initial = activeDocIdRef.current
      if (wasActive && dirtyRef.current && choice === 'clean') return
      if (wasActive && choice === 'save' && dirtyRef.current) {
        if (hostDoc && !hostDoc.writable) {
          show('原文件只读，请先另存为。未删除原文件。')
          return
        }
        if (conflictRef.current || pendingConfirmRef.current) return
        if (!await saveForGitCommit()) return
        if (!fileRef.current?.handle || !await node.handle.isSameEntry(fileRef.current.handle).catch(() => false)) return
      }
      if (deletingRef.current || initial !== activeDocIdRef.current) return
      if (wasActive && dirtyRef.current && choice !== 'discard') return
      deletingRef.current = true
      setRecycling(true)
      readSequence.current++
      try {
        await waitForCommit()
        if (performingCommitRef.current || savingRef.current || initial !== activeDocIdRef.current) return
        if (wasActive && dirtyRef.current && choice !== 'discard') return
        const candidates = fallbackTargets(flattenFiles(workspaceRef.current?.root ?? null), node.path)
        await recycleWorkspaceFile(node.handle)
        if (wasActive) {
          cancelAutoSaveRef.current()
          if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
          if (hostModeRef.current) {
            await clearHostDraftRef.current()
            host?.postMessage({ v: 1, type: 'forget' })
          } else {
            await discardDraftFor(node.name)
          }
        }
        const fresh = await refreshTree({ mode: 'background' })
        // 候选全部读不出才退回空白文档；blankFailure 记第一个读不出的名字，用来说明原因
        let blankFailure: string | null = null
        if (wasActive) {
          saveTargetRef.current = null
          setActiveFile(null)
          setDirty(false)
          const freshByPath = new Map(
            (fresh ? flattenFiles(fresh.root) : []).map((file) => [file.path, file]),
          )
          let opened = false
          let firstUnreadable: string | null = null
          for (const candidate of candidates) {
            // 刷新后命中就用新节点（句柄最新），刷新失败或刷新里没有它才用删除前的旧节点
            const target = freshByPath.get(candidate.path) ?? candidate
            let text: string
            try {
              text = await readNode(target)
            } catch {
              // 读不出（超大、权限失效、被移走）：跳过它继续试下一个，别让切换中断删除流程
              if (!firstUnreadable) firstUnreadable = candidate.name
              continue
            }
            loadIntoEditor(text, target.name, target)
            opened = true
            break
          }
          if (!opened) {
            loadIntoEditor('', '未命名.md', null)
            blankFailure = firstUnreadable
          }
        }
        const bin = navigator.platform.includes('Mac') ? '废纸篓' : '系统回收站'
        setNotice({
          text: `已将「${node.name}」移入${bin}，可从那里恢复。` +
            (blankFailure ? `「${blankFailure}」读不出，已打开空白文档。` : ''),
          kind: 'info',
        })
      } catch (error) {
        setNotice({ text: `无法移入系统回收站。${messageOf(error)}`, kind: 'error' })
      } finally {
        deletingRef.current = false
        setRecycling(false)
        if (dirtyRef.current) scheduleAutoSaveRef.current()
      }
    },
    [activeFile, loadIntoEditor, refreshTree, waitForCommit, saveForGitCommit, discardDraftFor, host],
  )

  /** 提交入口（状态栏小提交框与 Git 对话框共用）：先保存成功，再提交；保存取消/失败不提交。 */
  const gitCommitWithSave = useCallback(
    async (message: string): Promise<GitCommitOutcome> => {
      const saved = await saveForGitCommit()
      if (!saved) return { ok: false, error: '当前文档没有保存成功，已取消提交。' }
      const ok = await gitCommit(message)
      return ok ? { ok: true } : { ok: false }
    },
    [gitCommit, saveForGitCommit],
  )

  const submitGitCommit = useCallback(
    async (message: string): Promise<GitCommitOutcome> => {
      const outcome = await gitCommitWithSave(message)
      if (outcome.ok) setGitCommitOpen(false)
      return outcome
    },
    [gitCommitWithSave],
  )

  /** 状态栏主按钮与 Git 对话框「重试」共用同一个动作分派。 */
  const handleGitAction = useCallback(
    (action: GitUiAction) => {
      switch (action) {
        case 'install':
        case 'view':
          setGitCommitOpen(false)
          setGitOpen(true)
          break
        case 'init':
          void gitInit()
          break
        case 'commit':
        case 'save-and-commit':
          setGitCommitOpen(true)
          break
        case 'push':
        case 'publish':
          void gitPush()
          break
        case 'pull':
          void gitPull()
          break
        case 'refresh':
          void gitRefresh()
          break
        case 'retry': {
          const retry = gitUi.retry ?? 'inspect'
          if (retry === 'init') void gitInit()
          else if (retry === 'commit') setGitCommitOpen(true)
          else if (retry === 'pull') void gitPull()
          else if (retry === 'push') void gitPush()
          else void gitRefresh()
          break
        }
        case 'reopen':
          void openFolder()
          break
      }
    },
    [gitInit, gitPull, gitPush, gitRefresh, gitUi.retry, openFolder],
  )

  const gitTokenForUi = workspace?.hostToken ?? null
  // 换工作区时收起旧的小提交框；新工作区的状态从空开始，由控制器按新 token 重新检查。
  useEffect(() => {
    setGitCommitOpen(false)
  }, [gitTokenForUi])

  /* ---------- 最近打开（T1/T2） ---------- */

  const loadRecent = useCallback(async () => {
    if (!host) {
      setRecent({ kind: 'no-host' })
      return
    }
    try {
      const response = await fetch('/__recent', { cache: 'no-store' })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const data = (await response.json()) as {
        v?: number
        state?: string
        items?: RecentItem[]
        reason?: string
      }
      if (!data || data.v !== 1) throw new Error('BAD_RESPONSE')
      if (data.state === 'disabled') {
        setRecent({ kind: 'disabled', reason: data.reason || '最近记录功能不可用。' })
        return
      }
      const items = (data.items ?? []).filter(
        (item) => item && typeof item.id === 'string' && typeof item.seq === 'number' && typeof item.name === 'string',
      )
      setRecent({
        kind: data.state === 'volatile' ? 'volatile' : 'ok',
        items,
        reason: data.reason,
      })
    } catch {
      setRecent({ kind: 'error', message: '读不出来，重开应用再试。' })
    }
  }, [])

  useEffect(() => {
    void loadRecent()
  }, [loadRecent])

  /**
   * 最近记录协议：open/remove 的 id 是条目 id（字符串），回包按它匹配；
   * clear/restore 没有条目 id，用自增请求 id 匹配。
   */
  const sendRecent = useCallback(
    (type: string, payload: Record<string, unknown> = {}) =>
      new Promise<{ ok: boolean; error?: string; id: number }>((resolve) => {
        if (!host) {
          resolve({ ok: false, error: 'IO', id: 0 })
          return
        }
        const isItemScoped = type === 'open-recent' || type === 'recent-remove'
        const requestId = (nextRecentIdRef.current += 1)
        const key = isItemScoped ? `${type}:${String(payload.id)}` : `${type}:${requestId}`
        recentRequestsRef.current.set(key, (data) => resolve({ ok: data.ok === true, error: data.error, id: requestId }))
        const message = isItemScoped
          ? { v: 1, type, ...payload }
          : { v: 1, type, id: requestId }
        host.postMessage(message)
        setTimeout(() => {
          if (recentRequestsRef.current.delete(key)) resolve({ ok: false, error: 'IO', id: requestId })
        }, 10000)
      }),
    [],
  )

  const removeRecent = useCallback(
    async (item: RecentItem) => {
      const result = await sendRecent('recent-remove', { id: item.id, seq: item.seq })
      if (result.ok) {
        setNotice(null)
        await loadRecent()
        return
      }
      setNotice({ text: `移除失败：${recentError(result.error)}`, kind: 'error' })
    },
    [loadRecent, sendRecent],
  )

  const sendOpenRecent = useCallback(
    async (item: RecentItem) => {
      if (recentOpeningRef.current === item.id) return
      recentOpeningRef.current = item.id
      const result = await sendRecent('open-recent', { id: item.id, seq: item.seq })
      recentOpeningRef.current = null
      if (result.ok) return // 宿主会 reload，页面重新 /__doc
      if (result.error === 'STALE') {
        setRecentStaleId(item.id)
        await loadRecent()
        setRecentStaleId(null)
        setNotice({ text: '最近记录已更新，请按新列表重试。', kind: 'info', ttl: 4000 })
        return
      }
      setNotice({
        text: recentError(result.error),
        kind: 'error',
        actions: [
          { label: '从列表移除', onClick: () => void removeRecent(item) },
          { label: '重试', onClick: () => void sendOpenRecent(item) },
        ],
      })
    },
    [loadRecent, removeRecent, sendRecent],
  )

  const openRecentItem = useCallback(
    (item: RecentItem) => {
      if (dirty) {
        // 脏文档：先走「保存并切换」，after 只挂在这次点击上
        requestSave('switch', () => void sendOpenRecent(item))
        return
      }
      void sendOpenRecent(item)
    },
    [dirty, requestSave, sendOpenRecent],
  )

  const restoreRecent = useCallback(async () => {
    const result = await sendRecent('recent-restore')
    if (result.ok) {
      await loadRecent()
      return
    }
    setNotice({ text: `撤销失败：${recentError(result.error)}`, kind: 'error' })
  }, [loadRecent, sendRecent])

  const clearRecent = useCallback(async (): Promise<boolean> => {
    const result = await sendRecent('recent-clear')
    if (result.ok) {
      clearHistory()
      reading.active.current = ''
      setNotice({
        text: '已清除最近记录。',
        kind: 'info',
        ttl: 6000,
        actions: [{ label: '撤销', onClick: () => void restoreRecent() }],
      })
      await loadRecent()
      return true
    }
    setNotice({ text: `清除失败：${recentError(result.error)} 最近记录还在。`, kind: 'error' })
    return false
  }, [loadRecent, restoreRecent, sendRecent])


  /* ---------- 宿主草稿（T1） ---------- */

  const scheduleHostDraft = useCallback((text: string) => {
    if (!hostModeRef.current || draftSuppressedRef.current) return
    if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
    draftTimerRef.current = setTimeout(() => {
      if (!host || !hostModeRef.current || draftSuppressedRef.current) return
      const id = (nextDraftIdRef.current += 1)
      const generation = draftGenerationRef.current
      let resolveAck: () => void = () => {}
      const ack = new Promise<void>((resolve) => {
        resolveAck = resolve
      })
      draftPendingRef.current = { id, generation, ack, resolve: resolveAck }
      host.postMessage({ v: 1, type: 'draft-save', id, text })
      // 同上：宿主自动保存走 2 s 的回包（applyHostSaveSuccess → clearHostDraft 停表），
      // 2.5 s 只兜底「保存被结构损失/模态挡住」这一档。
    }, 2500)
  }, [])

  useEffect(() => {
    scheduleHostDraftRef.current = scheduleHostDraft
  }, [scheduleHostDraft])

  /** 保存成功后清宿主草稿：先停计时器、等当前 draft-save 回包（最多 1 s），再发 clear */
  const clearHostDraft = useCallback(async () => {
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }
    const pending = draftPendingRef.current
    if (pending) {
      await Promise.race([pending.ack, new Promise<void>((resolve) => setTimeout(resolve, 1000))])
    }
    draftGenerationRef.current += 1
    draftSuppressedRef.current = true
    draftPendingRef.current = null
    host?.postMessage({ v: 1, type: 'draft-clear', id: (nextDraftIdRef.current += 1) })
  }, [])

  const recoverHostDraft = useCallback(() => {
    const payload = hostPayloadRef.current
    const draft = hostDraftPrompt
    if (!payload || !draft) return
    // 基线仍取原文件：草稿不是原文
    applyHostPayload(payload)
    const split = splitFrontmatter(draft.text)
    const footnoteSplit = extractFootnotes(split.body)
    setFrontmatter(split.frontmatter)
    frontmatterRef.current = split.frontmatter
    setFootnotes(footnoteSplit.footnotes)
    footnotesRef.current = footnoteSplit.footnotes
    setMarkdown(footnoteSplit.body)
    setDirty(true)
    setDraftRestored(true)
    // 草稿恢复不进源码模式：用户要看到恢复的草稿正文
    setViewMode('edit')
    if (hasReferenceDefinitions(draft.text) || hasReferenceDefinitions(payload.text ?? '')) {
      enterSourceFor(draft.text)
      sourceBaselineRef.current = payload.text ?? ''
      sourceOriginalEntryRef.current = false
    }
    setHostDraftPrompt(null)
    hostPayloadRef.current = null
  }, [applyHostPayload, hostDraftPrompt, setMarkdown])

  const discardHostDraft = useCallback(() => {
    const payload = hostPayloadRef.current
    hostPayloadRef.current = null
    setHostDraftPrompt(null)
    void clearHostDraft()
    if (payload) applyHostPayload(payload)
  }, [applyHostPayload, clearHostDraft])

  /* ---------- 自动保存（T3） ---------- */

  const cancelAutoSave = useCallback(() => {
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    // 只在真的排着队时改状态：源码态逐键排程，多一次 setState 就多一次 App 渲染（第 66 轮 P1-5）
    if (autoSaveScheduledRef.current) {
      autoSaveScheduledRef.current = false
      setAutoSaveScheduled(false)
    }
  }, [])

  const writeDraftFallback = useCallback(async (text: string) => {
    if (hostModeRef.current) {
      scheduleHostDraftRef.current(text)
      return
    }
    const file = fileRef.current
    const space = workspaceRef.current
    if (file?.path.includes('/') && space) {
      const generation = draftGenerationRef.current
      await enqueueDraft(async () => {
        const dir = await parentDirectory(space, file.path)
        if (dir && generation === draftGenerationRef.current && dirtyRef.current) {
          await writeCache(dir, 'draft', cacheKey(file.name), text)
        }
      })
      return
    }
    // 单文件打开拿不到目录：退回 localStorage，至少关窗还能恢复
    persistDocKey(text)
  }, [])

  const runAutoSave = useCallback(async () => {
    if (autoSaveScheduledRef.current) {
      autoSaveScheduledRef.current = false
      setAutoSaveScheduled(false)
    }
    if (!settings.autoSave || !editor || conflictRef.current) return
    if (Date.now() < composeUntilRef.current) return
    if (autoFailCountRef.current >= 3) return
    if (saving || pendingIdsRef.current.size > 0 || savingRef.current) return
    if (deletingRef.current) return
    if (refreshingRef.current) {
      // 第 146 轮 B2：后台自动刷新在做（每 2.5 s 一次）时正好撞上停笔保存，就让这一次，
      // 但要重新排队——否则这次改动要等下一次打字才会再保存。
      scheduleAutoSaveRef.current()
      return
    }
    const generation = autoSaveGenerationRef.current
    if (pendingConfirmRef.current !== null || pendingSwitchRef.current !== null) return
    if (closeRequestedRef.current || closeGuardOpenRef.current || settingsOpenRef.current || gitOpenRef.current) return
    if (!dirtyRef.current) return
    // 新建后还没有任何基线（0 字节、没保存过）：首次手动保存前绝不自动写盘
    if (originalText === null && !hasSavedBaselineRef.current) return
    const hasFileTarget = Boolean(saveTargetRef.current ?? activeFile?.handle)
    if (!(hostDoc?.ready && hostDoc.writable) && !hasFileTarget) return

    const { normalized, withEol } = prepareSave()
    const losses = originalText !== null ? activeLosses(originalText, normalized, baselineLossesRef.current) : []
    if (losses.length > 0) {
      // 有结构损失：只提示「需手动保存」，绝不弹确认框
      setAutoSaveState('manual')
      return
    }

    if (hostDoc?.ready && hostDoc.writable) {
      // 宿主：先比 mtime，外部改过就不覆盖
      try {
        const response = await fetch('/__doc', { cache: 'no-store' })
        if (response.ok) {
          const fresh = (await response.json()) as HostDocResponse
          if (Number(fresh.mtime ?? 0) > hostDoc.mtime) {
            conflict(true)
            return
          }
        }
      } catch {
        // 取不到就按原 mtime 继续，写回失败还有草稿兜底
      }
      if (generation !== autoSaveGenerationRef.current || deletingRef.current || refreshingRef.current) return
      // 等宿主回包成功后再由 applyHostSaveSuccess 写「已自动保存」；失败不谎报成功
      sendHostSaveRef.current(normalized, 'auto')
      return
    }

    if (generation !== autoSaveGenerationRef.current || deletingRef.current || refreshingRef.current) return
    // 第 68 轮 B-148：写盘前先作废停笔草稿。performCommit 的第一个 await 会让出主线程，
    // 2,500 ms 草稿计时器若已过期就会先落地，把同一份全文再写一次（1 MB 档多写 ≈1 MB）。
    // 保存失败仍由 writeDraftFallback 兜底；成功路径 finishSaved 再清一次表、再推一次代际。
    if (draftTimerRef.current) {
      clearTimeout(draftTimerRef.current)
      draftTimerRef.current = null
    }
    draftGenerationRef.current += 1
    const version = contentVersionRef.current
    const identity = activeDocIdRef.current
    const ok = await performCommit(normalized, withEol)
    if (identity !== activeDocIdRef.current || version !== contentVersionRef.current || conflictRef.current) return
    if (ok) {
      setAutoSaveState('saved')
      setAutoSavedAt(Date.now())
      autoFailCountRef.current = 0
    } else {
      autoFailCountRef.current += 1
      setAutoSaveState('failed')
      void writeDraftFallback(normalized)
    }
  }, [
    activeFile,
    closeGuardOpen,
    closeRequested,
    editor,
    hostDoc,
    originalText,
    pendingConfirm,
    pendingSwitch,
    performCommit,
    prepareSave,
    saving,
    settings.autoSave,
    settingsOpen,
    writeDraftFallback,
  ])

  const scheduleAutoSave = useCallback(() => {
    if (!settings.autoSave) return
    // 只清表，不翻转状态：逐键重排时 state 已是「排队中」，再 set 一次会多渲染一帧
    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current)
      autoSaveTimerRef.current = null
    }
    if (!autoSaveScheduledRef.current) {
      autoSaveScheduledRef.current = true
      setAutoSaveScheduled(true)
    }
    autoSaveTimerRef.current = setTimeout(() => {
      void runAutoSave()
    }, 2000)
  }, [runAutoSave, settings.autoSave])

  useEffect(() => {
    scheduleAutoSaveRef.current = scheduleAutoSave
    cancelAutoSaveRef.current = cancelAutoSave
    scheduleDraftRef.current = scheduleDraft
    discardDraftRef.current = (name, oldName) => void discardDraftFor(name, oldName)
    clearHostDraftRef.current = clearHostDraft
    writeDraftFallbackRef.current = (text) => void writeDraftFallback(text)
  }, [scheduleAutoSave, cancelAutoSave, scheduleDraft, discardDraftFor, clearHostDraft, writeDraftFallback])

  // 源码态停笔也要排自动保存与停笔草稿（第 66 轮 B-143）：源码打字只走 setSourceText，编辑器没有事务。
  // 必须声明在上面的 ref 赋值之后：同一 commit 里按声明序跑，先换 ref 再排程，2 秒后 currentMarkdown()
  // 才读到本文最新的 sourceText（否则存下少最后一个字的旧串还报「已自动保存」）。
  useEffect(() => {
    if (!sourceMode) return
    if (sourceText === sourceBaselineRef.current) return
    if (!sourceDirtyNowRef.current) return
    scheduleAutoSaveRef.current()
    scheduleDraftRef.current(sourceText)
  }, [sourceMode, sourceText, originalText])

  // 源码态字数（第 81 轮 B-139）：原先在渲染里直接 countText 全篇（splitFrontmatter(sourceText).body），
  // 1 MB 文档逐键重扫全篇（每键约一条 ~120 ms 长任务）。改成进源码态先算 1 次、之后停笔 300 ms 再算；
  // ≤20 KB 的正文立即算（成本可忽略，也不必让状态栏等 300 ms）。
  useEffect(() => {
    if (sourceStatsTimerRef.current) {
      clearTimeout(sourceStatsTimerRef.current)
      sourceStatsTimerRef.current = null
    }
    if (!sourceMode) {
      if (sourceStatsSeededRef.current) {
        sourceStatsSeededRef.current = false
        setSourceStats(null)
      }
      return
    }
    const compute = () => {
      sourceStatsTimerRef.current = null
      // DEV 埋点：10 键期间应为 0 次，停笔后 +1（E2E 按 performance.mark 计数）
      if (import.meta.env.DEV) performance.mark('sl-source-stats')
      setSourceStats(countText(splitFrontmatter(sourceText).body))
    }
    if (!sourceStatsSeededRef.current || sourceText.length <= 20 * 1024) {
      sourceStatsSeededRef.current = true
      compute()
      return
    }
    sourceStatsTimerRef.current = setTimeout(compute, 300)
  }, [sourceMode, sourceText])

  // 退出源码态必须同时清组合标记与有界组合门（第 68 轮 B-145）：textarea 卸载不保证先派 blur，
  // 残留的 60 s 门会让「组合未提交时 Esc 退出」之后一直不写盘。
  useEffect(() => {
    if (sourceMode) return
    sourceComposingRef.current = false
    composeUntilRef.current = 0
  }, [sourceMode])

  // 五个开关先落进 ref：上面的定时器读 ref，不读可能过期的 state。一次赋完，少一个漏同步的口子
  useEffect(() => {
    pendingSwitchRef.current = pendingSwitch
    pendingConfirmRef.current = pendingConfirm
    closeRequestedRef.current = closeRequested
    closeGuardOpenRef.current = closeGuardOpen
    settingsOpenRef.current = settingsOpen
  }, [pendingSwitch, pendingConfirm, closeRequested, closeGuardOpen, settingsOpen])

  // 任一对开着：撤掉已排队的自动保存（用户正在做选择，别替他写盘）；全关掉还脏就重新排队
  const saveBlockedByDialog =
    pendingSwitch !== null || pendingConfirm !== null || closeRequested || closeGuardOpen || settingsOpen || gitOpen
  useEffect(() => {
    if (saveBlockedByDialog) {
      cancelAutoSaveRef.current()
      return
    }
    if (dirtyRef.current) scheduleAutoSaveRef.current()
  }, [saveBlockedByDialog])

  // 输入法组合：组合期间与结束后 400 ms 内都不写盘
  useEffect(() => {
    if (!editor) return
    const dom = editor.view.dom
    const onStart = () => {
      composeUntilRef.current = Number.POSITIVE_INFINITY
    }
    const onEnd = () => {
      composeUntilRef.current = Date.now() + 400
      // 组合结束后重新排一次自动保存：组合期间 onUpdate 被 400ms 门槛挡住
      scheduleAutoSaveRef.current()
    }
    dom.addEventListener('compositionstart', onStart)
    dom.addEventListener('compositionend', onEnd)
    return () => {
      dom.removeEventListener('compositionstart', onStart)
      dom.removeEventListener('compositionend', onEnd)
    }
  }, [editor])

  /* ---------- 关窗保护（T2） ---------- */

  const cancelCloseGuard = useCallback(() => {
    setCloseGuardOpen(false)
    host?.postMessage({ v: 1, type: 'close-answer', action: 'cancel' })
  }, [])

  const answeringClose = useRef(false)
  const answerClose = async (save: boolean) => {
    if (!host || answeringClose.current) return
    reading.capture()
    if (hostModeRef.current) {
      setCloseGuardOpen(false)
      host.postMessage(save
        ? { v: 1, type: 'close-answer', action: 'save-draft', text: prepareSave().normalized }
        : { v: 1, type: 'close-answer', action: 'discard' })
      return
    }
    answeringClose.current = true
    const id = activeDocIdRef.current
    const version = contentVersionRef.current
    try {
      const file = fileRef.current
      const space = workspaceRef.current
      if (draftTimerRef.current) clearTimeout(draftTimerRef.current)
      draftGenerationRef.current++
      await draftQueue.current
      const dir = file?.handle && space && file.path.startsWith(space.name + '/')
        ? await parentDirectory(space, file.path) : null
      if (save) {
        if (!dir || !file || !await writeCache(dir, 'draft', cacheKey(file.name), prepareSave().normalized)) {
          throw new Error('无法写入这篇文档的草稿。请先另存为，再关闭窗口。')
        }
      } else {
        if (dir && file) await removeCache(dir, 'draft', cacheKey(file.name), file.name)
        localStorage.removeItem(DOC_KEY)
      }
      if (id !== activeDocIdRef.current || version !== contentVersionRef.current) throw new Error('文档已变化，请重新关闭。')
      await flushAnnotationWrite()
      setCloseGuardOpen(false)
      host.postMessage({ v: 1, type: 'close-answer', action: 'workspace-close' })
    } catch (error) {
      cancelCloseGuard()
      setNotice({ text: messageOf(error), kind: 'error', persist: true, action: { label: '另存为', onClick: () => saveAsCopyRef.current() } })
    } finally {
      answeringClose.current = false
    }
  }
  const saveDraftAndClose = () => void answerClose(true)
  const discardAndClose = () => void answerClose(false)

  // close-request 排队：其它模态或写回还没结束就先记下，结束后再弹
  useEffect(() => {
    if (!closeRequested || closeGuardOpen) return
    if (pendingConfirm !== null || pendingSwitch !== null || saving || settingsOpen || shortcutsOpen || gitOpen) return
    setCloseRequested(false)
    setCloseGuardOpen(true)
  }, [closeRequested, closeGuardOpen, pendingConfirm, pendingSwitch, saving, settingsOpen, shortcutsOpen, gitOpen])

  // 浏览器关页：只在真的会丢改动时拦；自动保存排队/写回中不打扰
  useEffect(() => {
    if (!(dirty && !autoSaveScheduled && !saving)) {
      window.onbeforeunload = null
      return
    }
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.onbeforeunload = handler
    return () => {
      window.onbeforeunload = null
    }
  }, [dirty, autoSaveScheduled, saving])

  const saveFile = useCallback(() => {
    if (hostDoc?.ready) {
      requestSave(hostDoc.writable ? 'host' : 'saveAs')
      return
    }
    requestSave('file')
  }, [hostDoc, requestSave])

  const saveFileRef = useRef<() => void>(() => {})
  useEffect(() => {
    saveFileRef.current = saveFile
  }, [saveFile])

  // KaTeX 加载失败后点击公式占位：先重试加载，成功后重建公式 NodeView
  useEffect(() => {
    const root = scrollRef.current
    if (!root || !editor) return
    const handler = (event: MouseEvent) => {
      const target = (event.target as HTMLElement | null)?.closest?.('.math-fallback')
      if (!target) return
      event.preventDefault()
      event.stopPropagation()
      void ensureKatex()
        .then(() => {
          // 直接 reparse 当前 Markdown：替换掉失败态节点，让新 NodeView 用已加载的 KaTeX 排版
          setMarkdown(editor.getMarkdown())
        })
        .catch(() => undefined)
    }
    root.addEventListener('mousedown', handler, true)
    root.addEventListener('click', handler, true)
    return () => {
      root.removeEventListener('mousedown', handler, true)
      root.removeEventListener('click', handler, true)
    }
  }, [editor, setMarkdown])

  useEffect(() => {
    saveAsCopyRef.current = () => requestSave('saveAs')
  }, [requestSave])
  const resolveExternal = async (overwrite: boolean) => {
    if (!window.confirm(overwrite ? '确定用当前正文覆盖磁盘上的外部修改？' : '重新载入将放弃当前未保存的修改，确定继续？')) return
    const id = activeDocIdRef.current
    const version = contentVersionRef.current
    const current = () => id === activeDocIdRef.current && version === contentVersionRef.current && conflictRef.current
    try {
      if (host && hostModeRef.current) {
        const doc = await new Promise<HostDocResponse>((resolve, reject) => {
          const request = crypto.randomUUID()
          const off = host.addEventListener(value => {
            const reply = value as { type?: string; id?: string; ok?: boolean; doc?: HostDocResponse }
            if (reply?.type !== 'doc-reload-result' || reply.id !== request) return
            clearTimeout(timeout)
            off()
            if (reply.ok && typeof reply.doc?.text === 'string') resolve(reply.doc)
            else reject(new Error('无法读取当前文件，改动仍保留。'))
          })
          const timeout = setTimeout(() => { off(); reject(new Error('读取超时，请重试。')) }, 10000)
          host.postMessage({ v: 1, type: 'doc-reload', id: request, docId: hostFileId.current })
        })
        if (!current()) return
        if (!overwrite) {
          void clearHostDraft()
          applyHostPayload(doc)
          return
        }
        setHostDoc(prev => prev && { ...prev, mtime: Number(doc.mtime ?? prev.mtime) })
      } else {
        const file = fileRef.current
        if (!file?.handle) return
        const text = await readNode(file)
        if (!current()) return
        if (!overwrite) {
          void discardDraftFor(file.name)
          loadIntoEditor(text, file.name, file)
          return
        }
        rememberDisk(text, file.handle)
        baselineRef.current = text.replace(/\r\n/g, '\n')
      }
      conflict(false)
      setAutoSaveState('idle')
      requestSave(hostModeRef.current ? 'host' : 'file')
    } catch (error) {
      setNotice({ text: messageOf(error), kind: 'error' })
    }
  }
  /** 宿主文档：把一次写回发给宿主；同一时间只有一个 id 在飞 */
  const sendHostSave = useCallback(
    (text: string, kind: 'manual' | 'auto' = 'manual') => {
      if (!host || !hostDoc?.ready || !hostDoc.writable || conflictRef.current) return
      if (pendingIdsRef.current.size > 0) {
        // 保存中再按一次：只记最新一份，回包后补发
        pendingHostSave.current = { text, kind }
        return
      }
      const id = (nextSaveIdRef.current += 1)
      pendingIdsRef.current.add(id)
      savingRef.current = true
      sentTextRef.current = { id, text, version: contentVersionRef.current, kind }
      setSaving(true)
      setSaveError(null)
      // 只发正文，不带任何路径/文件名
      host.postMessage({ v: 1, type: 'save', id, text })
      const timer = setTimeout(() => {
        if (!pendingIdsRef.current.has(id)) return
        pendingIdsRef.current.delete(id)
        saveTimersRef.current.delete(id)
        savingRef.current = pendingIdsRef.current.size > 0
        setSaving(false)
        if (kind === 'auto') setAutoSaveState('failed')
        else {
          setAutoSaveState('idle')
          setAutoSavedAt(null)
        }
        hostSwitchPendingRef.current = false
        pendingHostSave.current = null
        setSaveError('保存超时：宿主 10 秒没有回应。改动还在，可以重试。')
        flushHostSaveWaiters()
      }, 10000)
      saveTimersRef.current.set(id, timer)
    },
    [hostDoc, flushHostSaveWaiters],
  )

  useEffect(() => {
    sendHostSaveRef.current = sendHostSave
  }, [sendHostSave])

  /** 宿主写回成功：基线、dirty、mtime 一起更新 */
  const applyHostSaveSuccess = useCallback(
    (id: number, payload: { mtime?: number }) => {
      const sent = sentTextRef.current
      if (!sent || sent.id !== id) return
      sentTextRef.current = null
      // 文档已经换走（宿主模式结束）：旧回包只丢掉，不动新文档的 dirty 与提示
      if (!hostDoc?.ready) {
        savingRef.current = false
        setSaving(false)
        setSaveError(null)
        return
      }
      // 回包前又打了字：保 dirty/旧基线/草稿，补发最新正文（同版本只补一次）
      if (typeof sent.version === 'number' && contentVersionRef.current !== sent.version) {
        setSaving(false)
        savingRef.current = false
        setSaveError(null)
        setHostDoc((previous) => (previous ? { ...previous, mtime: Number(payload.mtime ?? previous.mtime) } : previous))
        const version = contentVersionRef.current
        if (version !== lastResentVersionRef.current) {
          lastResentVersionRef.current = version
          pendingHostSave.current = { text: currentMarkdown(), kind: sent.kind }
        }
        if (hostSaveWaitersRef.current.length === 0) {
          setNotice({ text: '保存回包前有新改动，正在补发。', kind: 'info' })
        }
        return
      }
      baselineRef.current = sent.text
      setOriginalText(sent.text)
      rawTextRef.current = sent.text
      // 宿主写回不走句柄：磁盘现状交给宿主
      rememberDisk(null)
      baselineLossesRef.current = []
      setRisks([])
      dirtyRef.current = false
      setDirty(false)
      setSaveTick((value) => value + 1)
      setSaving(false)
      savingRef.current = false
      setSaveError(null)
      setHostDoc((previous) => (previous ? { ...previous, mtime: Number(payload.mtime ?? previous.mtime) } : previous))
      // 宿主文档在树内：保存成功把 last.path 指向它；树外（activeFile 为空或不是宿主句柄）保持原记录不动
      const treeHostToken = hostTokenOf(activeFile?.handle)
      if (treeHostToken && activeFile) void touchHostWorkspace(host, treeHostToken, activeFile.path)
      autoFailCountRef.current = 0
      setAutoSaveState('idle')
      setAutoSavedAt(null)
      setDraftRestored(false)
      // 走到这里说明回包版本 === 当前版本：保存期间没有新输入，可以清宿主草稿
      void clearHostDraft()
      if (hostSwitchPendingRef.current) {
        hostSwitchPendingRef.current = false
        performSwitch()
        return
      }
      // 正在等切文档：不把「已保存」留在旧文档或新文档上
      if (hostSaveWaitersRef.current.length === 0) {
        if (sent.kind === 'auto') {
          setAutoSaveState('saved')
          setAutoSavedAt(Date.now())
        } else {
          flashManualSaved()
        }
      }
    },
    [flashManualSaved, hostDoc, performSwitch, rememberDisk, activeFile, host],
  )

  useEffect(() => {
    hostSaveSuccessRef.current = applyHostSaveSuccess
  }, [applyHostSaveSuccess])

  // 来源链接打开失败（宿主 open-result 或浏览器环境）：用现有 toast 报中文；成功不提示
  useEffect(() => onExternalOpenFailure((text) => setNotice({ text, kind: 'error' })), [])

  // 宿主回包：只认 pendingIds 里的 id；失败保留 dirty，可重试
  useEffect(() => {
    if (!host) return
    const onMessage = (payload: unknown) => {
      const data = payload as
        | { v?: number; type?: string; id?: number; ok?: boolean; error?: string; mtime?: number }
        | null
      if (!data || data.v !== 1) return

      if (
        typeof data.type === 'string' &&
        data.type.endsWith('-result') &&
        (data.type === 'open-recent-result' ||
          data.type === 'recent-remove-result' ||
          data.type === 'recent-clear-result' ||
          data.type === 'recent-restore-result')
      ) {
        const sourceType = data.type.replace(/-result$/, '')
        const key = `${sourceType}:${String(data.id)}`
        const resolve = recentRequestsRef.current.get(key)
        if (resolve) {
          recentRequestsRef.current.delete(key)
          resolve({ ok: data.ok === true, error: data.error })
        }
        return
      }

      if (data.type === 'close-request') {
        reading.capture()
        setCloseRequested(true)
        return
      }

      if (data.type === 'open-result') {
        // 只认本次发出的请求 id；失败由 externalLink 的失败订阅转成中文 toast
        consumeOpenResult(data)
        return
      }

      if (data.type === 'draft-save-result') {
        const pending = draftPendingRef.current
        if (!pending || pending.id !== data.id) return
        pending.resolve()
        if (pending.generation === draftGenerationRef.current) draftPendingRef.current = null
        return
      }

      if (data.type !== 'save-result') return
      const id = Number(data.id)
      if (!pendingIdsRef.current.has(id)) return // 晚到/旧回包一律丢弃
      pendingIdsRef.current.delete(id)
      const timer = saveTimersRef.current.get(id)
      if (timer) {
        clearTimeout(timer)
        saveTimersRef.current.delete(id)
      }
      savingRef.current = pendingIdsRef.current.size > 0
      if (data.ok === true) {
        hostSaveSuccessRef.current(id, { mtime: data.mtime })
      } else {
        setSaving(false)
        const failed = sentTextRef.current
        if (failed?.id === id) {
          if (failed.kind === 'auto') setAutoSaveState('failed')
          else {
            setAutoSaveState('idle')
            setAutoSavedAt(null)
          }
        }
        hostSwitchPendingRef.current = false
        pendingHostSave.current = null
        if (data.error === 'PATH_CHANGED') {
          conflict(true)
        } else setSaveError(hostErrorCopy(String(data.error ?? 'IO')))
      }
      // 保存中按过的那一次：用最新正文补发
      const queued = pendingHostSave.current
      pendingHostSave.current = null
      if (queued) sendHostSaveRef.current(queued.text, queued.kind)
      flushHostSaveWaiters()
    }
    return host.addEventListener(onMessage)
  }, [flushHostSaveWaiters])

  const cancelSwitch = useCallback(() => setPendingSwitch(null), [])

  const discardAndSwitch = useCallback(() => {
    const next = pendingSwitch
    setPendingSwitch(null)
    if (!next) return
    if (next.after) {
      next.after()
      return
    }
    loadIntoEditor(next.text, next.name, next.file)
  }, [pendingSwitch, loadIntoEditor])

  const saveAndSwitch = useCallback(() => {
    requestSave('switch')
  }, [requestSave])

  /* ---------- 表格内的块级守卫（第 48 轮） ---------- */

  /** 选区祖先里有没有表格节点（与 handleKeyDown 同一份判据） */
  const selectionInTable = useCallback(() => {
    const $from = editor?.state.selection.$from
    if (!$from) return false
    const names: string[] = []
    for (let depth = $from.depth; depth > 0; depth -= 1) names.push($from.node(depth).type.name)
    return inTableAncestry(names)
  }, [editor])

  /** 命中表格就提示并返回 true（调用方直接 return，不执行命令） */
  const guardBlockInTable = useCallback(() => {
    if (!selectionInTable()) return false
    setMenuOpen(false)
    show('表格单元格里不能用命令插入标题或块级内容：Markdown 表格只装行内内容')
    return true
  }, [selectionInTable, show])

  // 全屏（F11，第 52 轮 B-002）：页面自己进出全屏；桌面宿主靠 ContainsFullScreenElementChanged
  // 跟着切窗口。dataset 给测试与排障一个可读状态，Esc 退出全屏时也会及时改回 false。
  useEffect(() => {
    const root = document.documentElement
    const sync = () => {
      root.dataset.fullscreen = document.fullscreenElement !== null ? 'true' : 'false'
    }
    sync()
    document.addEventListener('fullscreenchange', sync)
    return () => document.removeEventListener('fullscreenchange', sync)
  }, [])

  // 第 119 轮 B-249：App 级对话框开着时，右侧两个挂 body 的只读面板让位（关掉自动回来）
  const appDialogOpen =
    settingsOpen ||
    shortcutsOpen ||
    gitOpen ||
    globalSearch ||
    quickOpen ||
    pendingConfirm !== null ||
    pendingSwitch !== null ||
    sourceConfirm !== null ||
    draftPrompt !== null ||
    closeGuardOpen ||
    hostDraftPrompt !== null

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (deletingRef.current) return
      if ((event.isComposing || event.keyCode === 229) && (event.key === 'Escape' || event.key === 'Enter')) return
      const mod = event.ctrlKey || event.metaKey
      const key = event.key.toLowerCase()
      // 8 条可改命令先按当前键位表匹配（第 89 轮 B-107）：命中就由下面的 switch 分派
      const kb = keybindingsRef.current
      const customId = matchKeybinding(event, kb)
      const dialogOpen =
        settingsOpen ||
        shortcutsOpen ||
        gitOpen ||
        globalSearch ||
        quickOpen ||
        pendingConfirm !== null ||
        pendingSwitch !== null
      // 第 131 轮 B-262：右侧「对比 / 在审」两个只读面板挂 body、z 60，开着时按模态处理。
      // 产品键与撤销/重做只吞浏览器默认动作、不执行，口径同下面的 dialogOpen 分支。
      // 撤销只对只读面板吞：快速打开 / 全局搜索自带输入框，禁掉原生撤销是回归。
      const railModal = document.querySelector('.rail-diff-overlay, #diff-view') !== null
      const undoCombo = mod && !event.altKey && (key === 'z' || key === 'y')
      const productCombo =
        (mod && !event.shiftKey && !event.altKey && key === 's') ||
        (mod && event.altKey && !event.shiftKey && ['n', 'o', 's', 'e'].includes(key)) ||
        (mod && event.altKey && event.shiftKey && key === 'o') ||
        (mod && !event.altKey && (key === 'f' || key === 'h' || key === 'k' || key === 'm' || key === 'p')) ||
        (mod && !event.altKey && event.shiftKey && (key === 'p' || key === 'm' || key === 'f')) ||
        (mod && !event.altKey && /^[0-6]$/.test(key)) ||
        (mod && !event.altKey && key === '/') ||
        (mod && event.shiftKey && !event.altKey && (event.code === 'Digit1' || event.code === 'Digit3' || key === 'l')) ||
        (mod && event.shiftKey && !event.altKey && (event.code === 'Equal' || event.code === 'Minus' || event.code === 'Digit0')) ||
        (mod && (event.key === '=' || event.key === '+' || event.key === '-' || event.key === '0'))

      if (event.key === 'Escape') {
        // 放最上层浮层在最前：全局搜索是模态框，Esc 一次只关它（第 59 轮 B-104）
        if (globalSearch) {
          event.preventDefault()
          closeGlobalSearch()
          return
        }
        // 快速打开：焦点可能 Tab 到列表按钮甚至框外，Esc 只有一个出口（第 68 轮 B-146）。
        // 组合输入中按 Esc 是取消候选的常规动作，不拿去关面板。
        if (quickOpen) {
          if (event.isComposing || event.keyCode === 229) return
          event.preventDefault()
          closeQuickOpen()
          return
        }
        // 放在 Escape 判断之内：放外面会把所有按键都吃掉
        if (statsDetail !== null) {
          setStatsDetail(null)
          document.querySelector<HTMLElement>('.stats-trigger')?.focus()
          return
        }
        if (railOpen) {
          setRailOpen(false)
          railToggleRef.current?.focus()
          return
        }
        if (findOpen) {
          setFindOpen(false)
          if (viewMode === 'source') focusSourceEditor()
          else if (viewMode !== 'preview') focusEditor()
          return
        }
        if (settingsOpen) {
          setSettingsOpen(false)
          return
        }
        if (shortcutsOpen) {
          setShortcutsOpen(false)
          return
        }
        if (gitOpen) {
          setGitOpen(false)
          return
        }
        if (pendingConfirm !== null) {
          cancelConfirm()
          return
        }
        if (sourceConfirm !== null) {
          setSourceConfirm(null)
          return
        }
        if (pendingSwitch !== null) {
          cancelSwitch()
          return
        }
        if (menuOpen) {
          setMenuOpen(false)
          return
        }
        // 停在源码或预览里时，Esc 回到编辑；源码里改过的内容按「切回」规则落回正文
        if (sourceMode) {
          toggleSourceRef.current()
          focusEditor()
          return
        }
        if (previewMode) {
          togglePreviewRef.current()
          focusEditor()
          return
        }
        // 第 140 轮 A2：全宽对比开着时一个 Esc 退出，焦点回顶栏「对比」
        if (diffActive) {
          event.preventDefault()
          closeDiff()
          return
        }
        // 正文里 Tab 是缩进（第 24 轮）：Esc 是键盘用户按文档顺序的正向出口（WCAG 2.1.2）
        // 组合输入中按 Esc 是取消拼音候选的常规动作：不能抢焦点、不能丢正在组合的字
        if (event.isComposing || event.keyCode === 229) return
        const activeElement = document.activeElement
        if (activeElement instanceof HTMLElement && activeElement.closest('.ProseMirror')) {
          // 正向：正文之后第一个可聚焦控件 = 状态栏字数入口（只打开只读面板，无副作用）
          // 不优先页边批注卡片：卡片按钮是「采纳 / 忽略 / 联网核对」，Esc 后误按 Enter 会改正文或发请求
          const next = document.querySelector<HTMLElement>('.status-bar .stats-trigger')
          if (next) {
            event.preventDefault()
            next.focus()
            return
          }
        }
        return
      }

      // 全屏：F11 进出页面全屏。失败（宿主或浏览器不允许）时保持原状，
      // 状态只由 fullscreenchange 回写，不在按键里猜。
      if (event.key === 'F11' && !mod && !event.altKey && !event.shiftKey) {
        event.preventDefault()
        if (document.fullscreenElement !== null) void document.exitFullscreen().catch(() => undefined)
        else void document.documentElement.requestFullscreen().catch(() => undefined)
        return
      }

      // 专注模式：F8（第 143 轮 B1，格式栏删掉后它是唯一键位；菜单里也有同一项）
      if (event.key === 'F8' && !mod && !event.altKey && !event.shiftKey) {
        event.preventDefault()
        if (viewMode === 'edit') setFocusMode((value) => !value)
        return
      }

      // 对话框或右侧只读面板开着时，产品快捷键只吞掉浏览器默认动作，不执行
      if (dialogOpen || railModal) {
        if (productCombo || customId !== null || (railModal && undoCombo)) event.preventDefault()
        return
      }

      // `?` 只在非输入区打开快捷键一览；正文里打问号照常输入
      const target = event.target
      const typing =
        target instanceof HTMLElement &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      if (!typing && (event.key === '?' || (event.key === '/' && event.shiftKey))) {
        event.preventDefault()
        setShortcutsOpen(true)
        return
      }

      // 第 132 轮 B-263：产品键只在编辑器正文 / 源码框里放行。外置输入框（右侧对话、查找框、
      // 链接编辑等）里只吞浏览器默认动作，不执行命令、不抢焦点；保存例外，仍要写盘。
      const foreignTyping =
        typing && !(target instanceof HTMLElement && target.closest('.ProseMirror, textarea.source-editor'))
      if (foreignTyping && customId !== 'save') {
        if (productCombo || customId !== null) event.preventDefault()
        return
      }

      // 8 条可改命令按当前键位表分派（第 89 轮 B-107）：默认键与原来的硬分支一一对应
      if (customId !== null) {
        event.preventDefault()
        if (customId === 'save') {
          saveFile()
        } else if (customId === 'find') {
          setFindOpen(true)
        } else if (customId === 'globalSearch') {
          // 没有工作区时给可执行的下一步，而不是开一个搜不到东西的空框
          if (workspaceRef.current) setGlobalSearch(true)
          else show(`先打开文件夹，再全局搜索（${kb.globalSearch}）`)
        } else if (customId === 'quickOpen') {
          setQuickOpen(true)
        } else if (customId === 'toggleSource') {
          toggleSourceRef.current()
        } else if (customId === 'togglePreview') {
          togglePreviewRef.current()
        } else if (customId === 'newDocument') {
          newFileInWorkspace()
        } else {
          // 第 143 轮 B1：Ctrl+Alt+E 改成「开文件菜单并聚焦导出组首项」，导出项在菜单里
          setFileMenuRequest((value) => value + 1)
        }
        return
      }

      if (mod && event.altKey && !event.shiftKey && key === 'o') {
        event.preventDefault()
        void openSingleFile()
        return
      }
      if (mod && event.altKey && event.shiftKey && key === 'o') {
        event.preventDefault()
        void openFolder()
        return
      }
      if (mod && event.altKey && !event.shiftKey && key === 's') {
        event.preventDefault()
        saveAsCopyRef.current()
        return
      }

      // 查找的固定别名 Ctrl+H（不在 8 条可改键里）
      if (mod && !event.altKey && !event.shiftKey && key === 'h') {
        event.preventDefault()
        setFindOpen(true)
        return
      }
      if (mod && !event.altKey && !event.shiftKey && key === 'k') {
        event.preventDefault()
        if (viewMode !== 'edit') {
          show(`这个视图不能插入公式或链接：先按 ${kb.toggleSource} 或 ${kb.togglePreview} 回编辑`)
          return
        }
        openLinkAtCursorRef.current()
        return
      }
      if (mod && !event.altKey && key === 'm') {
        event.preventDefault()
        if (viewMode !== 'edit') {
          show(`这个视图不能插入公式或链接：先按 ${kb.toggleSource} 或 ${kb.togglePreview} 回编辑`)
          return
        }
        openMathAtCursorRef.current(event.shiftKey)
        return
      }
      if (mod && !event.altKey && !event.shiftKey && /^[1-6]$/.test(key)) {
        event.preventDefault()
        if (viewMode !== 'edit') return
        // 单元格里造标题存不进 Markdown 表格：拦在命令之前（第 48 轮）
        if (guardBlockInTable()) return
        editor?.chain().focus().setHeading({ level: Number(key) as 1 | 2 | 3 | 4 | 5 | 6 }).run()
        return
      }
      if (mod && !event.altKey && !event.shiftKey && key === '0') {
        event.preventDefault()
        if (viewMode !== 'edit') return
        editor?.chain().focus().setParagraph().run()
        return
      }
      if (mod && event.shiftKey && !event.altKey && event.code === 'Digit1') {
        event.preventDefault()
        setSidebarTab('outline')
        setTreeCollapsed(false)
        return
      }
      if (mod && event.shiftKey && !event.altKey && event.code === 'Digit3') {
        event.preventDefault()
        setSidebarTab('files')
        setTreeCollapsed(false)
        return
      }
      if (mod && event.shiftKey && !event.altKey && key === 'l') {
        event.preventDefault()
        setTreeCollapsed((value) => !value)
        return
      }
      // 整页缩放（第 51 轮 B-001/B-011）：Ctrl+Shift+= / Ctrl+Shift+- / Ctrl+Shift+0。
      // 必须排在字号两条之前：Ctrl+Shift+= 的 key 是 '+'、Ctrl+Shift+- 的 key 是 '_'，
      // 后面的分支接不住，B-011 就是这个键位空洞。用 event.code 判物理键。
      // 第 54 轮 B-113：键盘改档也要给提示，与 Ctrl+滚轮同一条文案（否则缩放只有看状态栏才知道）。
      if (mod && event.shiftKey && !event.altKey && (event.code === 'Equal' || event.code === 'Minus' || event.code === 'Digit0')) {
        event.preventDefault()
        const next =
          event.code === 'Digit0'
            ? 100
            : pageZoomRef.current + (event.code === 'Equal' ? PAGE_ZOOM_STEP : -PAGE_ZOOM_STEP)
        setPageZoom(next)
        show(`页面缩放 ${clampPageZoom(next)}%`)
        return
      }
      if (mod && (event.key === '=' || event.key === '+')) {
        event.preventDefault()
        setFontSize(settings.fontSize + 1)
        return
      }
      if (mod && event.key === '-') {
        event.preventDefault()
        setFontSize(settings.fontSize - 1)
        return
      }
      if (mod && event.altKey && event.key === '0') {
        event.preventDefault()
        setFontSize(DEFAULT_SETTINGS.fontSize)
      }
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [
    saveFile,
    findOpen,
    settingsOpen,
    shortcutsOpen,
    gitOpen,
    globalSearch,
    closeGlobalSearch,
    quickOpen,
    closeQuickOpen,
    pendingConfirm,
    pendingSwitch,
    cancelConfirm,
    menuOpen,
    cancelSwitch,
    settings.fontSize,
    setFontSize,
    setPageZoom,
    sourceMode,
    previewMode,
    viewMode,
    show,
    guardBlockInTable,
    railOpen,
    diffActive,
    closeDiff,
    newFileInWorkspace,
    openSingleFile,
    openFolder,
    statsDetail,
  ])

  // 拖入文件（第 43 轮）：不让窗口被导航走，也不静默失败。第 54 轮起 `.md` 与文件夹直接打开。
  // 正文里拖入图片由 ProseMirror 的 handleDrop 先接住并 preventDefault()，窗口这层必须让开，
  // 否则每次插图都会弹提示。
  useEffect(() => {
    const hasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')
    const onDragOver = (event: DragEvent) => {
      if (hasFiles(event)) event.preventDefault()
    }
    const onDrop = (event: DragEvent) => {
      if (!event.dataTransfer?.files?.length) return
      if (event.defaultPrevented) return
      event.preventDefault()
      // 句柄必须在这个同步段里取：drop 事件一返回，DataTransferItem 就清空了
      const items = Array.from(event.dataTransfer.items).filter((item) => item.kind === 'file')
      const pending = items.length > 0 ? dropHandle(items[0]) : null
      // 多文件只开首个（与「打开文件」单选一致）
      void openDropped(event.dataTransfer.files[0], pending)
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [openDropped])

  // 点菜单外面关掉「插入」菜单
  useEffect(() => {
    if (!menuOpen) return
    const onDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('.menu') || target?.closest('.menu-trigger') || target?.closest('.menu-wrap')) return
      setMenuOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [menuOpen])

  const commitSettings = useCallback((next: Settings) => {
    const safe = {
      ...next,
      fontSize: clampFontSize(next.fontSize),
      chineseFont: normalizeFontFamily(next.chineseFont),
      latinFont: normalizeFontFamily(next.latinFont),
      codeFont: normalizeFontFamily(next.codeFont),
      keybindings: resolveKeybindings(next.keybindings),
      // issue #4：六级模板逐级归一（空串 = 不显示编号，非法项回退该级默认）
      headingNumberTemplates: normalizeHeadingNumberTemplates(next.headingNumberTemplates),
    }
    if (safe.baseUrl !== settings.baseUrl || safe.apiKey !== settings.apiKey ||
        safe.searchProvider !== settings.searchProvider || safe.searchApiKey !== settings.searchApiKey) {
      stopChecks()
      abortRef.current?.abort()
      chatAbortRef.current?.abort()
    }
    setSettings(safe)
    saveSettings(safe)
    setSettingsOpen(false)
  }, [settings, stopChecks])

  /* ---------- 视图 ---------- */

  // 预览与源码都是只读副本：编辑命令一律从这里挡住（第 43 轮，与「专注 / 打字机」同一条口径）
  const run = useCallback(
    (command: (chain: ChainedCommands) => ChainedCommands) => {
      if (!editor || viewMode !== 'edit') return
      command(editor.chain().focus()).run()
      setMenuOpen(false)
    },
    [editor, viewMode],
  )

  /**
   * 把源码框里的内容写回编辑器：退出源码、切到预览、按 Esc 都走这一条路。
   * textOverride 给「遮罩先上屏、再重解析」那条异步路用：两帧里源码框还能收到键，
   * 用 textarea 的现值，别用点击那一刻的 state（否则最后一次击键会被静默丢掉）。
   */
  const applySource = useCallback((textOverride?: string) => {
    if (!editor) return
    const text = textOverride ?? sourceText
    const split = splitFrontmatter(text)
    const footnoteSplit = extractFootnotes(split.body)
    setFrontmatter(split.frontmatter)
    frontmatterRef.current = split.frontmatter
    setFootnotes(footnoteSplit.footnotes)
    footnotesRef.current = footnoteSplit.footnotes
    const normalizedSource = text.replace(/\r\n/g, '\n')
    // 源码框没动过，且正文现在序列化出来就是这段文本 → 不必整篇 parse（1 MB/4k 段曾要 5.5 s）
    // 不能用 currentMarkdown()：它在源码模式里返回 sourceText，判据恒真，源码编辑会被静默丢掉
    const skipReparse =
      text === sourceBaselineRef.current &&
      normalizedSource === serializeBodyNow().replace(/\r\n/g, '\n')
    if (!skipReparse) {
      // 整篇重解析前拍旧索引：引文失配时按这一次单点编辑平移批注（第 99 轮 B-226）
      const oldIndex = buildTextIndex(editor.state.doc)
      const oldSize = editor.state.doc.content.size
      acceptedRef.current = []
      setMarkdown(footnoteSplit.body)
      // 源码往返不清空批注：按引文在当前正文里重新定位，找不到的按编辑点平移，平不动才丢
      const index = buildTextIndex(editor.state.doc)
      const docSize = editor.state.doc.content.size
      const move = migrationOf(oldIndex, index, oldSize, docSize)
      setAnnotations((previous) =>
        previous.flatMap((item) => {
          const hit = safeQuoteRange(index, item)
          if (hit) return [{ ...item, from: hit.from, to: hit.to }]
          const moved = migrateAnnotations([item], move, docSize)[0]
          return moved ? [moved] : []
        }),
      )
      // 正文真的换了才重算大纲 / 字数 / 当前章节：跳过支里正文一字未变，重算是白算
      // （1 MB 文档约 24 ms）。setDirty 必须留在块外，脏按保存基线算。
      syncDocInfo(editor)
    }
    // 离开源码：脏按保存基线算，不能只看「源码里改没改」。
    // 基线是 prepareSave 归一化过的串（可能补了末尾换行），比较也必须走同一个函数（第 48 轮）
    if (baselineRef.current !== null) setDirty(normalizeForBaseline(text, originalText) !== baselineRef.current)
  }, [editor, sourceText, setMarkdown, syncDocInfo, serializeBodyNow, originalText])

  /**
   * 退出源码：把阅读位置还回去。
   * 源码态编辑视图只是收尺寸，`scrollTop` 会被夹到 0；`focus()` 引起的滚动又排在 rAF 之后，
   * 所以查两次 rAF（第 53 轮实测：只查一次时 100 KB 绿、1 MB 红）。
   */
  const restoreSourceScroll = useCallback(() => {
    const target = sourceScrollTopRef.current
    sourceScrollTopRef.current = null
    if (target === null) return
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const element = scrollRef.current
        if (element && Math.abs(Math.round(element.scrollTop) - target) > 1) element.scrollTop = target
      })
    })
  }, [])

  /**
   * 退出源码前收尾组合输入（第 69 轮 B-149 第三出口）：先 blur 逼输入法收尾，再等一次
   * compositionend（≤300 ms），之后才读 textarea 的现值——不能只 blur 就照旧读值，
   * 真输入法的候选字是 blur 之后才替换进 value 的。
   * 等不到事件时比对 blur 前后的 value：短了说明候选字已被丢掉，返回 null（拦退：不卸载、盘不变）；
   * 文本仍在就直接放行，A2 的「组合未提交也能退出」断言不会假红。
   */
  const settleSourceComposition = useCallback(
    (box: HTMLTextAreaElement): Promise<string | null> => {
      const before = box.value
      return new Promise<string | null>((resolve) => {
        let timer = 0
        const finish = (ended: boolean) => {
          window.clearTimeout(timer)
          box.removeEventListener('compositionend', onEnd)
          sourceComposingRef.current = false
          // 组合结束（或确认作废）后放行保存与草稿：与 onCompositionEnd 的 400 ms 有界门一致
          composeUntilRef.current = Date.now() + 400
          const live = document.querySelector<HTMLTextAreaElement>('textarea.source-editor')?.value ?? box.value
          if (!ended && live.length < before.length) {
            show('先完成候选字，再退出。')
            box.focus()
            resolve(null)
            return
          }
          resolve(live)
        }
        const onEnd = () => finish(true)
        box.addEventListener('compositionend', onEnd)
        timer = window.setTimeout(() => finish(false), 300)
        box.blur()
      })
    },
    [show],
  )

  /**
   * 三种视图统一在这里切：离开源码时先把源码写回正文，
   * 否则「源码 → 预览 / 源码 → 源码」会把刚改的字弄丢。
   */
  const switchView = useCallback(
    (next: 'edit' | 'source' | 'preview') => {
      if (!editor) return
      setDiffOpen(false)
      const leavingSource = viewMode === 'source' && next !== 'source'
      // 组合输入中退出源码（第 69 轮 B-149）：先收尾组合，拿收尾后的现值再走下面的退出逻辑。
      // 收尾失败（候选字被 blur 丢掉）就留在源码里，不卸载、盘不变。
      if (leavingSource && sourceComposingRef.current) {
        const box = document.querySelector<HTMLTextAreaElement>('textarea.source-editor')
        if (box) {
          void settleSourceComposition(box).then((live) => {
            if (live === null) return
            pendingSourceLiveRef.current = live
            switchViewRef.current(next)
          })
          return
        }
      }
      // 组合收尾交进来的现值只给这一次退出用，取完就清，别漏给下一次
      const sourceExitLive = pendingSourceLiveRef.current
      pendingSourceLiveRef.current = null
      // 源码里改过字再离开：applySource 的整篇重解析是同步长任务（1 MB 实测 4.3 s）。
      // 先把「正在应用」遮罩画上屏，再在绘制之后的任务里重解析；否则点击后界面像卡死。
      // 未改动的进出仍走 skipReparse，照旧 1.2 s / 0.3 s 级，不出遮罩（第 67 轮 B-144）。
      if (leavingSource && sourceText !== sourceBaselineRef.current) {
        if (sourceApplyingRef.current) return
        sourceApplyingRef.current = true
        setSourceApplying(true)
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            // 0 ms 定时器把重解析放到遮罩绘制之后：长任务的 startTime 必须晚于遮罩帧
            setTimeout(() => {
              // 两帧里源码框还能收到键：用现值，别用点击时闭包里的 state；
              // 组合收尾过的现值由 settleSourceComposition 交进来（第 69 轮 B-149）
              const liveSource =
                sourceExitLive ??
                document.querySelector<HTMLTextAreaElement>('textarea.source-editor')?.value
              try {
                applySource(liveSource)
              } finally {
                sourceApplyingRef.current = false
                setSourceApplying(false)
                if (next !== 'edit') {
                  setFocusMode(false)
                  setTypewriterMode(false)
                  setMenuOpen(false)
                }
                setViewMode(next)
                if (next === 'edit') {
                  // 1 MB 整篇重解析之后，编辑块重新显示还要约 400 ms（44,446 块重新布局）。
                  // 单次 rAF 会落在 hidden 还没摘掉时，focus() 静默失效；按帧重试到可见再聚焦，
                  // 再还原阅读位置（焦点引起的滚动排在 rAF 之后，见 restoreSourceScroll）。
                  const focusWhenShown = (attempt = 0) => {
                    requestAnimationFrame(() => {
                      const editorElement = document.querySelector<HTMLElement>('.ProseMirror:not(.preview-pane)')
                      const host = editorElement?.closest('.doc-layout')
                      if (!editorElement || !host || host.hasAttribute('hidden')) {
                        if (attempt < 60) focusWhenShown(attempt + 1)
                        return
                      }
                      editorElement.focus()
                      restoreSourceScroll()
                    })
                  }
                  focusWhenShown()
                }
              }
            }, 0)
          })
        })
        return
      }
      if (leavingSource) applySource()
      if (next === 'source') {
        // 进源码前记下阅读位置（退出时还原）；已在源码里再切源码不用重记
        if (viewMode !== 'source' && scrollRef.current) sourceScrollTopRef.current = scrollRef.current.scrollTop
        // 未编辑时显示文件原文（引用式链接定义还在）；编辑过才显示当前内容
        const text =
          viewMode === 'source'
            ? sourceText
            : (!dirty || draftRestored) && rawTextRef.current !== null
              ? rawTextRef.current
              : currentMarkdown()
        sourceBaselineRef.current = text
        setSourceText(text)
      }
      if (next !== 'edit') {
        // 源码与预览都会替换掉编辑器视图，专注与打字机在这里没有意义
        setFocusMode(false)
        setTypewriterMode(false)
        // 菜单开着时切视图：残留的菜单项不走 run()（图片 / 公式 / 链接三项），统一收起
        setMenuOpen(false)
      }
      setViewMode(next)
      // 两个方向都要聚焦，否则键盘用户进源码打的字全丢（第 36 轮）。
      // 预览不是聚焦目标：PreviewPane 是 contentEditable=false 且无 tabindex
      // 按富文本光标的比例落 caret：长文进源码不再把视野甩到文首或文末（第 37 轮）
      if (next === 'source') focusSourceEditor(caretRatioOf(editor))
      else if (leavingSource && next === 'edit') {
        focusEditor()
        restoreSourceScroll()
      }
    },
    [editor, viewMode, sourceText, dirty, draftRestored, currentMarkdown, applySource, restoreSourceScroll, settleSourceComposition],
  )

  const toggleSource = useCallback(() => {
    switchView(sourceMode ? 'edit' : 'source')
  }, [switchView, sourceMode])

  /** 源码里「回到富文本编辑」：dirty 时先确认，不静默覆盖 */
  const backToRich = useCallback(() => {
    if (!sourceMode) return
    if (dirty) {
      setSourceConfirm('exit')
      return
    }
    switchView('edit')
  }, [dirty, sourceMode, switchView])

  /** 从横幅/按钮进源码：编辑视图里按原文 seed；已在源码则等于「回到富文本编辑」 */
  const openSourceOriginal = useCallback(() => {
    if (!editor) return
    if (sourceMode) {
      backToRich()
      return
    }
    const text = rawTextRef.current ?? originalText
    if (text === null) return
    if (dirty) {
      setSourceConfirm('restore')
      return
    }
    enterSourceFor(text, false, caretRatioOf(editor))
  }, [editor, sourceMode, backToRich, dirty, originalText, enterSourceFor])

  const resolveSourceConfirm = useCallback(() => {
    const action = sourceConfirm
    setSourceConfirm(null)
    if (action === 'restore') {
      const text = rawTextRef.current ?? originalText
      if (text !== null) enterSourceFor(text, false, caretRatioOf(editor))
      return
    }
    if (action === 'exit') switchView('edit')
  }, [sourceConfirm, originalText, enterSourceFor, switchView, editor])

  const togglePreview = useCallback(() => {
    switchView(previewMode ? 'edit' : 'preview')
  }, [switchView, previewMode])

  useEffect(() => {
    toggleSourceRef.current = toggleSource
    togglePreviewRef.current = togglePreview
    switchViewRef.current = switchView
  }, [toggleSource, togglePreview, switchView])
  const jumpTo = useCallback(
    (item: OutlineItem) => {
      if (!editor) return
      editor.chain().focus().setTextSelection(item.pos + 1).scrollIntoView().run()
    },
    [editor],
  )

  // 目录 widget 里的按钮要能调到 jumpTo（扩展在编辑器之前创建）
  useEffect(() => {
    jumpToRef.current = jumpTo
  }, [jumpTo])

  /**
   * 第 140 轮 A2：点对比行 → 关面板、等编辑块摘掉 hidden，再选中正文里对应的句子。
   * 行文本是 Markdown（`## 标题`、`- 项`、`**粗**`），定位前先剥标记（P1-1）。
   */
  const jumpToDiffRow = useCallback(
    (row: DiffRow) => {
      if (!editor) return
      const hit = locateMarkdownLine(buildTextIndex(editor.state.doc), row.text)
      if (!hit) {
        show('这一行在正文里定位不到。')
        return
      }
      closeDiff()
      const focusWhenShown = (attempt = 0) => {
        requestAnimationFrame(() => {
          const element = document.querySelector<HTMLElement>('.ProseMirror:not(.preview-pane)')
          const host = element?.closest('.doc-layout')
          if (!element || !host || host.hasAttribute('hidden')) {
            if (attempt < 10) focusWhenShown(attempt + 1)
            return
          }
          editor.commands.focus()
          editor.commands.setTextSelection(hit)
          editor.commands.scrollIntoView()
        })
      }
      focusWhenShown()
    },
    [editor, closeDiff, show],
  )

  const openStatsDetail = useCallback(() => {
    // 第 126 轮 A2：面板与抽屉不同时在场（只关抽屉，不把焦点抢回 .rail-toggle）
    if (railOpen) setRailOpen(false)
    setStatsDetail((current) => {
      // 再点一次触发按钮就关掉
      if (current !== null) return null
      if (!editor) return null
      const body = sourceMode ? splitFrontmatter(sourceText).body : null
      const text = body ?? editor.state.doc.textContent
      const { from, to } = editor.state.selection
      // 点状态栏会把焦点移出正文，但 ProseMirror 的选区保留
      const selection = from === to ? '' : editor.state.doc.textBetween(from, to, '\n')
      // 段数按正文文本块算（与编辑模式同口径）；源码解析不了就传 undefined 让面板回退旧口径
      const countInSource = (): number | undefined => {
        const manager = editor.markdown ?? editor.storage.markdown?.manager
        if (!manager) return undefined
        try {
          const node = editor.schema.nodeFromJSON(manager.parse(escapeHtmlForParse(protectMathPairs(body ?? ''))))
          return countParagraphs(node)
        } catch {
          return undefined
        }
      }
      const paragraphs = body === null ? countParagraphs(editor.state.doc) : countInSource()
      // 第 143 轮 B2：状态栏不再单列「元数据」chip，改在明细面板报一行
      return { text, selection, paragraphs, frontmatter: frontmatter.length > 0 }
    })
  }, [editor, sourceMode, sourceText, frontmatter, railOpen])

  const exportAs = useCallback(
    async (kind: 'html' | 'markdown' | 'text') => {
      if (!editor) return
      try {
        // 导出只在用到时加载：首屏不背 fmt/导出模板的字节
        const { applyExportTocHtml, buildExportToc, buildHtmlDocument, buildPlainText, exportName } = await import(
          './lib/export.ts'
        )
        // 导出 HTML 需要 KaTeX 的 MathML；无条件等一下，已就绪时是一次微任务
        await ensureKatex().catch(() => undefined)
        // 源码里刚改的内容还没进编辑器；先写回，否则导出的 HTML / TXT 会丢最新改动
        if (sourceMode) applySource()
        if (kind === 'markdown') {
          const name = exportName(docName, 'md')
          const markdown = currentMarkdown()
          // 第 50 轮：导出与保存共用同一判据；导出不写盘，所以给可关闭的提示而不是模态确认
          const losses =
            originalText !== null
              ? activeLosses(originalText, normalizeForBaseline(markdown, originalText), baselineLossesRef.current)
              : []
          saveBlob(name, markdown, 'text/markdown;charset=utf-8')
          if (losses.length > 0) {
            setNotice({
              text: `已导出 ${name}。注意：导出的是改写后的正文——${lossLabels(losses, true).join('；')}`,
              kind: 'info',
              persist: true,
              action: { label: '知道了', onClick: () => setNotice(null) },
            })
          } else {
            show(`已导出 ${name}`)
          }
          return
        }
        if (kind === 'html') {
          const bodyHtml = editor.getHTML()
          // 第 76 轮 B-134：目录是 Decoration.widget，getHTML() 里没有；按文档重建目录与锚点
          // issue #4：编号开关打开时，正文标题、目录条目与 HTML 导出用同一套计数器与逐级模板；不改 Markdown
          const headingTemplates = settings.headingNumbering
            ? normalizeHeadingNumberTemplates(settings.headingNumberTemplates)
            : undefined
          const html = buildHtmlDocument({
            title: docName,
            bodyHtml: applyExportTocHtml(
              bodyHtml,
              buildExportToc(
                editor.state.doc,
                originalText,
                headingTemplates === undefined ? undefined : { headingTemplates },
              ),
            ),
            fontSize: settings.fontSize,
            fontFamily: readingFontStack({ chineseFont: settings.chineseFont, latinFont: settings.latinFont }),
            codeFontFamily: codeFontStack(settings.codeFont),
            frontmatter: frontmatterRef.current,
            footnotes: footnotesRef.current,
            headingTemplates,
          })
          const name = exportName(docName, 'html')
          saveBlob(name, html, 'text/html;charset=utf-8')
          const hadMath =
            bodyHtml.includes('data-type="inline-math"') || bodyHtml.includes('data-type="block-math"')
          if (html.includes('math-fallback') || (hadMath && !html.includes('<math'))) {
            setNotice({ text: '公式排版没加载成功，已按 LaTeX 原文导出。', kind: 'error' })
          } else {
            show(`已导出 ${name}`)
          }
          return
        }
        const name = exportName(docName, 'txt')
        // 纯文本从 HTML 转：公式要保留 $latex$，editor.getText() 会把公式整段吞掉
        saveBlob(name, buildPlainText(editor.getHTML()), 'text/plain;charset=utf-8')
        show(`已导出 ${name}`)
      } catch (error) {
        setNotice({ text: `导出失败：${reasonOf(error)}。改动还在，可以再试一次。`, kind: 'error' })
      }
    },
    [
      editor,
      docName,
      currentMarkdown,
      settings.fontSize,
      settings.chineseFont,
      settings.latinFont,
      settings.codeFont,
      settings.headingNumbering,
      settings.headingNumberTemplates,
      saveBlob,
      show,
      sourceMode,
      applySource,
      originalText,
    ],
  )

  /**
   * issue #4：显式「把标题编号写入正文」——用户从文件菜单主动执行，默认不自动跑。
   * 一个事务从后往前插入「编号 + 空格」，一次 Ctrl+Z 全撤；已经以同编号开头的标题跳过，
   * 重复执行不会叠加。写完把自动编号显示关掉，避免视图装饰与正文里的编号同时显示两遍。
   */
  const writeHeadingNumbers = useCallback(() => {
    if (!editor) return
    if (viewMode !== 'edit') {
      show('先回到编辑视图，再写入标题编号。')
      return
    }
    const plan = planHeadingNumberWrites(editor.state.doc, settings.headingNumberTemplates)
    if (plan.total === 0) {
      show('这篇没有标题，未写入编号。')
      return
    }
    if (plan.writes.length === 0) {
      show(
        plan.noNumber === plan.total
          ? '当前六级模板都没有算出编号（留空或没有可用占位符），未写入。'
          : '标题已经带编号，未重复写入。',
      )
      return
    }
    const transaction = editor.state.tr
    for (let index = plan.writes.length - 1; index >= 0; index -= 1) {
      const { pos, prefix } = plan.writes[index]
      // 插纯文字节点（不带标题开头已有的加粗等 marks）
      transaction.insert(pos, editor.schema.text(prefix))
    }
    // 单独一步撤销：不与之前的打字合并
    closeHistory(transaction)
    editor.view.dispatch(transaction)
    editor.commands.focus()
    if (settings.headingNumbering) {
      const next = { ...settings, headingNumbering: false }
      setSettings(next)
      saveSettings(next)
      show(`已把标题编号写入正文（${plan.writes.length} 处，可撤销）；已关闭自动编号显示，避免重复。`)
    } else {
      show(`已把标题编号写入正文（${plan.writes.length} 处，可撤销）。`)
    }
  }, [editor, viewMode, settings, show])

  const insertImageFile = useCallback(
    async (file: File, pos?: number) => {
      if (!editor || !file.type.startsWith('image/')) return
      const identity = activeDocIdRef.current
      let at = pos ?? editor.state.selection.from
      let valid = true
      const map = ({ transaction }: { transaction: Transaction }) => {
        if (!transaction.docChanged) return
        const mapped = transaction.mapping.mapResult(at, 1)
        if (mapped.deletedAcross || transaction.getMeta('addToHistory') === false) valid = false
        at = mapped.pos
      }
      editor.on('transaction', map)
      const current = () => valid && identity === activeDocIdRef.current && !editor.isDestroyed &&
        !deletingRef.current && !document.querySelector('textarea.source-editor')
      const insert = (src: string) => current() && editor.commands.insertContentAt(
        at, { type: 'image', attrs: { src, alt: file.name } }, { updateSelection: editor.state.selection.from === at })
      const job = imageQueue.current.then(async () => {
      if (!current()) return
      const docPath = activeFile?.path ?? (workspace ? `${workspace.name}/${docName}` : '')
      const dir = workspace && docPath.includes('/') ? await parentDirectory(workspace, docPath) : null

      if (dir) {
        try {
          // 按需加载（第 136 轮体积）：图片写盘只在有工作区且真拖入图片时才进来，不进首屏
          const { assetFileName, writeAsset } = await import('./lib/asset.ts')
          const name = assetFileName(file.name || 'image.png', Date.now())
          const relative = await writeAsset(dir, name, file)
          // 先解析一次再插节点：否则插入瞬间会闪一下破图（失败不影响插入）
          await resolveAsset(relative)
          insert(relative)
          return
        } catch (error) {
          if (current()) setNotice({ text: messageOf(error), kind: 'error' })
        }
      }

      try {
        const dataUrl = await fileToDataUrl(file)
        if (!insert(dataUrl)) return
        show('图片暂时内联在正文里；打开文件夹后再拖入，才会存成 assets 相对路径。')
      } catch (error) {
        if (current()) setNotice({ text: messageOf(error), kind: 'error' })
      }
      }).catch(error => {
        if (current()) setNotice({ text: messageOf(error), kind: 'error' })
      }).finally(() => { editor.off('transaction', map) })
      imageQueue.current = job
      await job
    },
    [editor, workspace, activeFile, docName],
  )

  useEffect(() => {
    insertImageRef.current = (file, pos) => void insertImageFile(file, pos)
  }, [insertImageFile])

  // 图片解析器：工作区文档走 FSA（第 38 轮），宿主单文件文档走 `/__asset`（第 57 轮 B-004）。
  // 两条互斥，写在同一个 effect 里：分开写会按声明顺序互相覆盖。
  // 解析器本体是两个稳定 useCallback，载入路径能在 setMarkdown 之前抢先装好（第 82 轮 B-121）。
  useEffect(() => {
    if (!editor) return
    setAssetResolver(hostDoc?.ready ? hostResolver : workspaceResolver)
    return () => {
      setAssetResolver(null)
      clearAssetCache()
    }
  }, [workspace, editor, hostDoc, hostResolver, workspaceResolver])

  // 预热本篇的相对路径图片：订阅者晚到或缓存被清后，NodeView 靠订阅把 src 换回来
  useEffect(() => {
    if (!editor) return
    // 宿主重开时 setWorkspace/setActiveFile 会让本 effect 先跑一轮，不能覆盖宿主设的空路径
    if (hostModeRef.current) {
      setAssetDocPath('')
      return
    }
    setAssetDocPath(activeFile?.path ?? (workspace ? `${workspace.name}/${docName}` : ''))
    // 只在编辑视图预热：源码/预览里没有 NodeView，抢着解析会让预览面板「看起来」不靠自己也能显示
    if (viewMode !== 'edit') return
    const sources = new Set<string>()
    editor.state.doc.descendants((node) => {
      if (node.type.name === 'image') {
        const src = String(node.attrs?.src ?? '')
        if (src) sources.add(src)
      }
      return true
    })
    for (const src of sources) void resolveAsset(src)
  }, [workspace, activeFile?.path, docName, editor, viewMode])

  // 点链接进入编辑：选中整段链接文字，弹出文字/地址框
  useEffect(() => {
    openLinkAtCursorRef.current = () => {
      // 只读视图不开弹层：预览 / 源码里没有可编辑的正文（手滑调用也挡住，第 43 轮）
      if (!editor || viewMode !== 'edit') return
      const { from, to, empty } = editor.state.selection
      if (editor.isActive('link')) {
        editor.chain().extendMarkRange('link').run()
        const range = editor.state.selection
        const coords = editor.view.coordsAtPos(range.from)
        setLinkEdit({
          text: editor.state.doc.textBetween(range.from, range.to, ' '),
          href: String(editor.getAttributes('link').href ?? ''),
          from: range.from,
          to: range.to,
          focus: 'text',
          anchor: new DOMRect(coords.left, coords.top, coords.right - coords.left, coords.bottom - coords.top),
        })
        return
      }
      const coords = editor.view.coordsAtPos(from)
      setLinkEdit({
        text: empty ? '' : editor.state.doc.textBetween(from, to, ' '),
        href: '',
        from,
        to,
        focus: empty ? 'href' : 'text',
        anchor: new DOMRect(coords.left, coords.top, coords.right - coords.left, coords.bottom - coords.top),
      })
    }
  }, [editor, viewMode])

  // 点正文里的链接：把选区扩到整个链接，再弹出同一个文字/地址浮层
  useEffect(() => {
    openLinkRef.current = (anchor: HTMLAnchorElement, pos: number) => {
      if (!editor) return
      const view = editor.view
      const size = view.state.doc.content.size
      const hasLink = (at: number) =>
        at >= 0 && at <= size && view.state.doc.resolve(at).marks().some((mark) => mark.type.name === 'link')
      // 点击位置在链接文字内部；落在内边距/空节点时按 DOM 位置兜底，再没有就静默返回
      let at = pos
      if (!hasLink(at)) {
        try {
          at = view.posAtDOM(anchor, 0)
        } catch {
          return
        }
      }
      if (!hasLink(at)) return
      editor.chain().setTextSelection(at).extendMarkRange('link').run()
      const range = editor.state.selection
      const coords = view.coordsAtPos(range.from)
      setLinkEdit({
        text: editor.state.doc.textBetween(range.from, range.to, ' '),
        href: String(editor.getAttributes('link').href ?? ''),
        from: range.from,
        to: range.to,
        focus: 'text',
        anchor: new DOMRect(coords.left, coords.top, coords.right - coords.left, coords.bottom - coords.top),
      })
    }
  }, [editor])

  // 公式建好后的就地编辑入口：位置可能差一格（块级节点前后边界），就近找那个数学节点
  useEffect(() => {
    if (!editor) return
    enterMathAtRef.current = (position, isNew) => {
      const view = editor.view
      const size = view.state.doc.content.size
      let hit: number | null = null
      for (const candidate of [position, position - 1, position + 1]) {
        if (candidate < 0 || candidate > size) continue
        const node = view.state.doc.nodeAt(candidate)
        if (node && node.type.name.toLowerCase().includes('math')) {
          hit = candidate
          break
        }
      }
      if (hit === null) return
      if (enterMathEdit(view, hit, { isNew })) return
      // NodeView 可能还没挂上（同一帧插入）：下一帧再试一次
      requestAnimationFrame(() => enterMathEdit(view, hit as number, { isNew }))
    }
  }, [editor])

  useEffect(() => {
    if (!editor) return
    openMathAtCursorRef.current = (block) => {
      // 只读视图不插入公式（插入空公式会把预览整块换成加载态，第 43 轮）
      if (viewMode !== 'edit') return
      const { from } = editor.state.selection
      const node = editor.state.doc.nodeAt(from)
      if (node && node.type.name.toLowerCase().includes('math')) {
        // 光标已在公式上：行内/块级都进就地编辑（第 90 轮 A1 / 第 91 轮 B1）
        enterMathEdit(editor.view, from, { isNew: false })
        return
      }
      // 块级公式（$$…$$）是块节点，Markdown 表格单元格装不进去：插入前就拦（第 48 轮）。
      // 位置在「光标落在已有公式上」的早返回之后：「插入 → 公式块」与 Ctrl+Shift+M 都走这里。
      if (block && selectionInTable()) {
        show('表格单元格里不能放块级公式：Markdown 表格只装行内内容')
        return
      }
      // 不要 `focus()`：Tiptap 的 focus 命令在正文没有焦点时会再排一帧 `view.focus()`，
      // 从工具栏点进来时它会把刚打开的就地输入框 blur 掉（空 atom 随即按取消被删）。
      // 行内与块级插入后都直接进就地编辑（块级不再需要浮层锚点）。
      editor
        .chain()
        .insertContent({ type: block ? 'blockMath' : 'inlineMath', attrs: { latex: '' } })
        .run()
      const after = editor.state.selection.from
      for (const candidate of [after - 1, after, after - 2]) {
        if (enterMathEdit(editor.view, candidate, { isNew: true })) return
      }
      requestAnimationFrame(() => enterMathAtRef.current(after, true))
    }
  }, [editor, viewMode, selectionInTable, show])

  const applyLink = useCallback(() => {
    if (!editor || !linkEdit) return
    const href = linkEdit.href.trim()
    const text = linkEdit.text.trim() || href
    const { from, to } = linkEdit
    if (href.length === 0) {
      if (to > from) editor.chain().focus().setTextSelection({ from, to }).extendMarkRange('link').unsetLink().run()
      setLinkEdit(null)
      return
    }
    const original = editor.state.doc.textBetween(from, to, ' ')
    if (from === to || text !== original) {
      editor
        .chain()
        .focus()
        .insertContentAt(
          { from, to },
          { type: 'text', text, marks: [{ type: 'link', attrs: { href } }] },
        )
        .setTextSelection(from + text.length)
        .run()
    } else {
      editor.chain().focus().setTextSelection({ from, to }).extendMarkRange('link').setLink({ href }).run()
    }
    setLinkEdit(null)
  }, [editor, linkEdit])

  // 宽度断点与抽屉共用一处口径（≤1119px 走抽屉，宽窗走可折叠的网格轨）
  const narrow = window.matchMedia('(max-width: 1119px)').matches

  return (
    <div inert={recycling} className={`app${focusMode ? ' focus-mode' : ''}${railOpen ? ' rail-open' : ''}`}>
      {/* 第一下 Tab 就到这里；Enter 直接把焦点送进正文 */}
      <a className="skip-link" href="#editor">
        跳到正文
      </a>
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          Sidelight
        </div>
        <FileMenu
          onNew={newFileInWorkspace}
          onRename={startRename}
          onSaveAs={() => saveAsCopyRef.current()}
          onOpenFile={() => void openSingleFile()}
          onOpenFolder={() => void openFolder()}
          onGit={() => {
            setGitCommitOpen(false)
            setGitOpen(true)
          }}
          onFind={() => setFindOpen(true)}
          onExport={(kind) => (kind === 'print' ? window.print() : exportAs(kind))}
          view={{ diff: diffActive, focus: focusMode, typewriter: typewriterMode, source: sourceMode, preview: previewMode }}
          editView={viewMode === 'edit'}
          onToggleView={toggleViewFromMenu}
          onShortcuts={() => setShortcutsOpen(true)}
          onSettings={() => setSettingsOpen(true)}
          onWriteHeadingNumbers={writeHeadingNumbers}
          keybindings={settings.keybindings}
          recent={recent.kind === 'no-host' ? null : recent}
          recentDisabledId={recentStaleId}
          onRefreshRecent={() => void loadRecent()}
          onOpenRecent={openRecentItem}
          onClearRecent={clearRecent}
          openGroup={fileMenuRequest > 0 ? { token: fileMenuRequest, group: 'export' } : null}
        />
        {nameEditing ? (
          <input
            ref={nameInputRef}
            className="doc-name-input"
            aria-label="文档名"
            value={nameDraft}
            spellCheck={false}
            onChange={(event) => setNameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                void commitDocName()
              } else if (event.key === 'Escape') {
                // 只关自己的输入框：别让窗口级的 Esc 顺手退出源码/预览
                event.preventDefault()
                event.stopPropagation()
                cancelRename()
              }
            }}
            onBlur={cancelRename}
          />
        ) : (
          <div
            className="doc-name"
            title={hostDoc?.ready ? '保存会写回这个文件' : '双击改名'}
            onDoubleClick={startRename}
          >
            {docName}
            {dirty && <span className="dirty" title="有未保存的改动" />}
          </div>
        )}
        <div className="spacer" />
        <button
          type="button"
          className="analyze-button"
          onClick={() => analyzing ? abortRef.current?.abort() : void runAnalysis()}
          disabled={!analyzing && (viewMode !== 'edit' || selection.chars === 0)}
          title={analyzing ? '停止分析，保留已有批注' : !modelReady ? '先在设置中配置模型' : '分析选区或光标所在段落'}
        >
          {analyzing ? '停止分析' : selection.to > selection.from ? '分析选中' : '分析本段'}
        </button>
        {settings.searchProvider !== 'off' && settings.searchApiKey.trim() && viewMode === 'edit' && selection.to > selection.from && (
          <button type="button" title="将选中文字的前 200 字发送给搜索服务，不调用模型" onClick={searchSelection}>
            搜索选区
          </button>
        )}
        <button type="button" onClick={saveFile} aria-busy={saving}>
          {saving ? '保存中…' : '保存'}
        </button>
        {/* 第 143 轮 B1：插入菜单从格式栏搬到顶栏（唯一块级插入入口，保留原位宽相对容器） */}
        <div className="menu-wrap">
          <button
            type="button"
            className={`menu-trigger${menuOpen ? ' is-open' : ''}`}
            disabled={viewMode !== 'edit' || diffActive}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title={
              viewMode === 'edit'
                ? '插入：表格 / 代码块 / 引用 / 任务列表 / 分割线 / 图片 / 公式 / 公式块 / 链接'
                : '只有编辑视图支持'
            }
            onClick={() => setMenuOpen((value) => !value)}
            onPointerDown={() => void ensureKatex().catch(() => undefined)}
          >
            插入 ▾
          </button>
          {menuOpen && (
            <div className="menu" role="menu" aria-label="插入">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (!guardBlockInTable()) run((chain) => chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true }))
                }}
              >
                表格
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (!guardBlockInTable()) run((chain) => chain.toggleCodeBlock())
                }}
              >
                代码块
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (!guardBlockInTable()) run((chain) => chain.toggleBlockquote())
                }}
              >
                引用
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (!guardBlockInTable()) run((chain) => chain.toggleTaskList())
                }}
              >
                任务列表
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  if (!guardBlockInTable()) run((chain) => chain.setHorizontalRule())
                }}
              >
                分割线
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  imageInputRef.current?.click()
                  setMenuOpen(false)
                }}
              >
                图片
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  openMathAtCursorRef.current(false)
                }}
              >
                公式
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  openMathAtCursorRef.current(true)
                }}
              >
                公式块
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false)
                  openLinkAtCursorRef.current()
                }}
              >
                链接
              </button>
            </div>
          )}
        </div>
        {/* 第 143 轮 B1：批注钮常驻（不随视图变），非编辑视图禁用；快捷键与设置进了文件菜单 */}
        <button
          ref={railToggleRef}
          type="button"
          className="rail-toggle"
          aria-expanded={narrow ? railOpen : !railCollapsed}
          aria-controls="margin-rail"
          aria-label={`批注（${annotations.length} 条）`}
          title={viewMode === 'edit' ? `批注（${annotations.length} 条）` : '只有编辑视图支持'}
          disabled={diffActive || viewMode !== 'edit'}
          onClick={() =>
            narrow ? (railOpen ? closeRail() : openRail()) : railCollapsed ? expandRail() : collapseRail()
          }
        >
          批注
          {railOpen && annotations.length > 0 && <span className="rail-count">{annotations.length}</span>}
        </button>
      </header>

      {findOpen && (
        <Suspense fallback={null}>
          <FindBar
            open
            query={query}
            replacement={replacement}
            matches={matches}
            activeIndex={matchIndex}
            onQueryChange={(value) => { setQuery(value); setMatchIndex(0) }}
            onReplacementChange={setReplacement}
            onPrev={prevMatch}
            onNext={nextMatch}
            onReplace={replaceCurrent}
            onReplaceAll={replaceEvery}
            caseSensitive={findCaseSensitive}
            wholeWord={findWholeWord}
            onToggleCaseSensitive={() => setFindCaseSensitive((on) => !on)}
            onToggleWholeWord={() => setFindWholeWord((on) => !on)}
            readOnly={previewMode}
            onClose={() => {
              setFindOpen(false)
              if (sourceMode) {
                // 源码模式里 .ProseMirror 不在 DOM：focusEditor() 是空操作，焦点会掉到 body，改回源码输入框。
                // 不传 ratio：关查找条不动 caret，否则一次 Esc 就丢写作位置（第 37 轮）
                focusSourceEditor()
              } else if (!previewMode) {
                focusEditor()
              }
              // 预览模式显式不聚焦：预览 pane 是 contentEditable=false 且无 tabindex，
              // focusEditor() 对它无效；预览只读、快捷键由 window 处理，不存在丢键
            }}
          />
        </Suspense>
      )}

      {globalSearch && (
        <Suspense fallback={null}>
          <GlobalSearch
            files={flattenFiles(workspace?.root ?? null)}
            onOpen={openGlobalSearchHit}
            onClose={closeGlobalSearch}
          />
        </Suspense>
      )}

      {viewMode === 'edit' && editor?.isActive('table') && (
        <div className="table-bar" inert={diffActive}>
          <span className="table-bar-label">表格</span>
          <button type="button" title="在当前行上方插入行" onClick={() => run((chain) => chain.addRowBefore())}>
            上插入
          </button>
          <button type="button" title="在当前行下方插入行" onClick={() => run((chain) => chain.addRowAfter())}>
            下插入
          </button>
          <button type="button" title="在当前列左侧插入列" onClick={() => run((chain) => chain.addColumnBefore())}>
            左插入
          </button>
          <button type="button" title="在当前列右侧插入列" onClick={() => run((chain) => chain.addColumnAfter())}>
            右插入
          </button>
          <span className="table-bar-sep" aria-hidden="true" />
          <button type="button" className="is-danger" title="删除当前行" onClick={() => run((chain) => chain.deleteRow())}>
            删行
          </button>
          <button type="button" className="is-danger" title="删除当前列" onClick={() => run((chain) => chain.deleteColumn())}>
            删列
          </button>
          <button type="button" className="is-danger" title="删除整张表格" onClick={() => run((chain) => chain.deleteTable())}>
            删表
          </button>
        </div>
      )}

      <div className="workbench">
        <div
          className={`sidebar${treeCollapsed ? ' is-collapsed' : ''}`}
          ref={sidebarRef}
          style={{ '--sidebar-width': `${settings.sidebarWidth}px` } as CSSProperties}
        >
          {!treeCollapsed && (
            <div className="sidebar-tabs" role="tablist" aria-label="侧栏">
              {(['files', 'outline'] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  id={`sidebar-tab-${tab}`}
                  aria-selected={sidebarTab === tab}
                  aria-controls={`sidebar-${tab}`}
                  tabIndex={sidebarTab === tab ? 0 : -1}
                  className={sidebarTab === tab ? 'is-active' : ''}
                  onClick={() => setSidebarTab(tab)}
                  onKeyDown={(event) => {
                    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
                    event.preventDefault()
                    const next =
                      event.key === 'Home'
                        ? 'files'
                        : event.key === 'End'
                          ? 'outline'
                          : tab === 'files'
                            ? 'outline'
                            : 'files'
                    setSidebarTab(next)
                    requestAnimationFrame(() => document.getElementById(`sidebar-tab-${next}`)?.focus())
                  }}
                >
                  {tab === 'files' ? '文件' : '大纲'}
                </button>
              ))}
            </div>
          )}

          <FileTree
            panelId="sidebar-files"
            hidden={sidebarTab !== 'files' && !treeCollapsed}
            inert={sidebarTab !== 'files' && !treeCollapsed}
            workspace={workspace}
            activePath={activeFile?.path ?? (hostDoc && legacyHighlight && workspace?.rootHandle === legacyHighlight.root
              ? legacyHighlight.path : null)}
            collapsed={treeCollapsed}
            view={fileView}
            onViewChange={setFileView}
            onToggle={() => setTreeCollapsed((value) => !value)}
            onOpenFolder={openFolder}
            onNewFile={newFileInWorkspace}
            onNewFolder={() => void createFolder()}
            onRefresh={() => void refreshTree()}
            onDeleteFile={(file, choice) => void removeFile(file, choice)}
            refreshing={treeRefreshing}
            onBeforeRename={prepareRename}
            onRenameFile={(file, newName) => void handleRenamedFile(file, newName)}
            dirtyPath={dirty ? (activeFile?.path ?? null) : null}
            onOpenFile={openWorkspaceFile}
          />

          {sidebarTab === 'outline' && !treeCollapsed && (
            <aside
              id="sidebar-outline"
              role="tabpanel"
              aria-labelledby="sidebar-tab-outline"
              className="file-tree outline-pane"
            >
              <div className="file-tree-list">
                <Suspense fallback={null}>
                  <Outline items={outline} activeId={activeOutline} onJump={jumpTo} />
                </Suspense>
              </div>
            </aside>
          )}

          {/* 第 146 轮 B1：左栏拖宽把手（宽窗、展开态）。role=separator + 键盘 ←/→ 各 16px */}
          {!treeCollapsed && (
            <div
              className="sidebar-resize"
              role="separator"
              aria-orientation="vertical"
              aria-label="调整文件侧栏宽度"
              aria-valuemin={MIN_SIDEBAR_WIDTH}
              aria-valuemax={MAX_SIDEBAR_WIDTH}
              aria-valuenow={settings.sidebarWidth}
              tabIndex={0}
              onPointerDown={startSidebarResize}
              onKeyDown={(event) => {
                const step = event.key === 'ArrowRight' ? 16 : event.key === 'ArrowLeft' ? -16 : 0
                if (step === 0) return
                event.preventDefault()
                setSidebarWidth(settings.sidebarWidth + step)
              }}
            />
          )}
        </div>

        <main
          id="editor"
          tabIndex={-1}
          className="doc-scroll"
          ref={scrollRef}
          onKeyDownCapture={(event) => {
            // 自动聚焦正文后仍保留「第一个 Tab 到 skip link」；只在文档开头劫持
            if (event.key !== 'Tab' || event.shiftKey || !editor || editor.isDestroyed) return
            // 第 115 轮 B-241：侧栏（对话/批注）也在 main 里，别把侧栏自己的 Tab 送回 skip link
            if (!editor.view.dom.contains(event.target as Node)) return
            const { from, to } = editor.state.selection
            if (from !== 1 || to !== 1) return
            event.preventDefault()
            document.querySelector<HTMLElement>('.skip-link')?.focus()
          }}
        >
          {hostError && (
            <div className="host-error-banner" role="alert">
              <span>{hostError}</span>
              <button type="button" onClick={() => window.location.reload()}>
                重新载入
              </button>
            </div>
          )}
          {externalChange && (
            <div className="save-error-banner" role="alert">
              <span>文件已在外部修改。已暂停自动保存，你可以继续编辑。</span>
              <button type="button" onClick={() => saveAsCopyRef.current()}>另存副本</button>
              <button type="button" onClick={() => void resolveExternal(false)}>重新载入</button>
              <button type="button" onClick={() => void resolveExternal(true)}>确认覆盖…</button>
            </div>
          )}
          {saveError && !externalChange && (
            <div className="save-error-banner" role="alert">
              <span>{saveError}</span>
              <button type="button" onClick={() => saveFileRef.current()}>
                重试
              </button>
              <button type="button" onClick={() => saveAsCopyRef.current()}>
                另存为
              </button>
            </div>
          )}
          {hostDoc && hostDoc.writable === false && (
            <div className="readonly-banner" role="region" aria-label="只读提示">
              <span>这个文件目前不能写回。保存会请你另选位置。</span>
              <button type="button" onClick={() => saveAsCopyRef.current()}>
                另存为
              </button>
            </div>
          )}
          {risks.length > 0 && (
            <div className="risk-banner" role="region" aria-label="结构风险提示">
              <span>
                这篇载入时就有会被改写的结构（{risks.length} 类）：{risks.join('；')}
              </span>
              <button type="button" onClick={openSourceOriginal}>
                {sourceMode ? '回到富文本编辑' : '在源码模式打开原文'}
              </button>
              <button type="button" className="risk-dismiss" onClick={() => setRisks([])}>
                知道了
              </button>
            </div>
          )}

          {sourceMode && (
            <div className="doc-layout source-layout">
              <div className="source-note" role="region" aria-label="源码模式说明">
                <span>
                  源码模式 · {dirty ? '你的改动 + 编辑器整理结果（不是文件原文）' : '文件原文'}
                </span>
                {sourceRefCount > 0 && (
                  <span>
                    这篇有 {sourceRefCount} 条引用式链接定义，富文本编辑保存时会删掉定义
                  </span>
                )}
                <button type="button" onClick={backToRich}>
                  回到富文本编辑
                </button>
              </div>
              <textarea
                className="source-editor"
                value={sourceText}
                spellCheck={false}
                onChange={(event) => {
                  contentVersionRef.current++
                  dirtyRef.current = true
                  setSourceText(event.target.value)
                }}
                onCompositionStart={() => {
                  // 有界窗口：真实输入法一定在 60 s 内结束或取消；用 Infinity 时一次取消就永久停写（第 68 轮 B-145）
                  sourceComposingRef.current = true
                  composeUntilRef.current = Date.now() + 60_000
                }}
                onCompositionEnd={(event) => {
                  sourceComposingRef.current = false
                  composeUntilRef.current = Date.now() + 400
                  // 组合期间的 onUpdate 都被挡住：结束后补排一次，否则提交的「中」要等下次击键才落盘
                  scheduleAutoSaveRef.current()
                  scheduleDraftRef.current(event.currentTarget.value)
                }}
                onBlur={() => {
                  // 卸载不保证派 blur；这里只清标记、留着有界门，宁可少写一次盘也不写未提交的拼音
                  sourceComposingRef.current = false
                }}
              />
            </div>
          )}
          {previewMode && (
            (() => {
              const bodyHtml = editor?.getHTML() ?? ''
              // 原文有 [TOC] 才在预览里挂目录；转义的 \[TOC\] 留字面（第 61 轮 B2）
              return (
                <PreviewPane
                  onRendered={setPreviewArticle}
                  bodyHtml={bodyHtml}
                  frontmatter={frontmatter}
                  footnotes={footnotes}
                  tocActive={editor ? hasTocSource(editor.state.doc, rawTextRef.current) : false}
                  headingNumbering={settings.headingNumbering}
                  headingTemplates={settings.headingNumberTemplates}
                />
              )
            })()
          )}
          {/* 第 140 轮 A2：全宽对比也是 main 的直系子节点（编辑块 hidden 让位），宽度天然等于 main */}
          {diffActive && (
            <Suspense fallback={null}>
              <RailDiffPanel
                getDiff={() => {
                  const before = openedBaselineRef.current
                  return before === null ? null : { before, after: contentRef.current() }
                }}
                onJump={jumpToDiffRow}
                onClose={closeDiff}
              />
            </Suspense>
          )}
          {!previewMode && (
            // 源码模式只收尺寸、不卸载：编辑器（含 44,446 块）重建一次要 300–400 ms，
            // 退出源码的卡顿就来自这里（第 53 轮实测，`.source-hidden` 见 styles.css）
            <div
              ref={layoutRef}
              className={`doc-layout${sourceMode || diffActive ? ' source-hidden' : ''}${
                railCollapsed ? ' is-rail-collapsed' : ''
              }${headingGutter ? ' sl-heading-gutter' : ''}`}
              hidden={sourceMode || diffActive}
              style={{ '--rail-width': `${railWidth}px` } as CSSProperties}
            >
              <div className="doc-column">
                {!sourceMode && !previewMode && stats.chars === 0 && (
                  <div className="editor-placeholder" aria-hidden="true">从这一句开始写</div>
                )}
                <EditorContent editor={editor} />
              </div>
              <Suspense fallback={null}>
              <MarginRail
                appDialogOpen={appDialogOpen}
                // 第 126 轮 A1：窄窗抽屉的模态语义与 Tab 环回；宽度变化靠 resize→setTick 重算（同背板）
                drawerOpen={railOpen && viewMode === 'edit' && window.matchMedia('(max-width: 1119px)').matches}
                annotations={annotations}
                tops={tops}
                railSpace={railSpace}
                railTab={railTab}
                onTabChange={setRailTab}
                settings={settings}
                docName={docName}
                // 第 130 轮 B-261：文档身份（实例计数）。换篇才变，保存 / 改名 / 另存为都不变
                docKey={docInstance}
                // 第 125 轮 A1：上下文跟选区/光标走（拼装与截断在 chat.ts，这里只给块与位置）
                getChatSource={() => {
                  if (!editor) return null
                  // 预览/源码态编辑器仍常驻、选区停在上次编辑处（第 64 轮）：非编辑视图一律按文首取
                  const live = viewMode === 'edit'
                  const { from, to } = editor.state.selection
                  return { blocks: readBlocks(editor), from: live ? from : 1, to: live ? to : 1 }
                }}
                // 第 140 轮 A1：宽窗网格轨的宽度与折叠（拖宽只写 CSS 变量，抬手才回传 state）
                railWidth={railWidth}
                onResize={setRailWidth}
                onCollapse={collapseRail}
                // 第 101 轮 B-228：在审文件列表按当前工作区现读批注档；null = 没打开文件夹
                getReviewWorkspace={() => workspaceRef.current}
                // 第 114 轮 B-247：修订快照清单的目录与键（文档同级 .sidelight）；null = 没有句柄
                getRevisionSource={async () => {
                  const dir = await cacheDirFor()
                  return dir ? { dir, key: cacheKey(docNameRef.current) } : null
                }}
                // 第 124 轮 B-257：保存写完快照后 +1，面板开着就重读清单
                revisionEpoch={revisionEpoch}
                activePath={activeFile?.path ?? null}
                onOpenReviewFile={(path) => {
                  const node = flattenFiles(workspaceRef.current?.root ?? null).find((file) => file.path === path)
                  if (!node) return
                  // 点的就是当前这篇：面板已经关了，不整篇重读重解析（第 60 轮 B-127 的同篇短路）
                  if (fileRef.current?.path === path) return
                  void openWorkspaceFile(node)
                }}
                canGenerate={viewMode === 'edit'}
                onGenerateNotes={(instruction) => {
                  // 先切回「批注」页签：批注卡落在那边，留在对话页会看不见结果
                  setRailTab('notes')
                  void runAnalysis(instruction)
                }}
                activeId={activeId}
                analyzing={analyzing}
                unresolved={unresolved}
                docNotes={docNotes}
                modelReady={modelReady}
                onConfigure={() => setSettingsOpen(true)}
                onStopDiscussion={() => chatAbortRef.current?.abort()}
                onStopChecks={stopChecks}
                onClose={closeRail}
                goal={analysisGoal}
                onGoalRetry={() => retryAnalysis.current?.()}
                discussingId={discussingId}
                verifyStates={verifyStates}
                searchReady={settings.searchProvider !== 'off' && settings.searchApiKey.trim().length > 0}
                onVerify={verifySources}
                onRefine={(annotation) => {
                  const list = (annotation.sources ?? [])
                    .map((source, index) => `${index + 1}. ${source.title} — ${source.url}`)
                    .join('\n')
                  void discuss(
                    annotation,
                    `请根据下面这些出处，重写这条批注的「核实」部分：逐条注明是第几号出处；出处不足以支撑的地方，直接说缺什么。\n${list}`,
                  )
                }}
                onRequestLayout={() => setTick((value) => value + 1)}
                onDiscuss={discuss}
                onHover={setActiveId}
                onFocusNote={(annotation) => {
                  if (!editor) return
                  // 点卡片就把正文里的对应句子选中并滚到眼前，专注模式下也顺带切到那一段。
                  // 第 140 轮 A1：先 focus——ProseMirror 只在有焦点时把选区同步到 DOM，
                  // 少了这一步看得见滚动、看不见选区（验收「点卡跳句」）。
                  editor.commands.focus()
                  editor.commands.setTextSelection({ from: annotation.from, to: annotation.to })
                  editor.commands.scrollIntoView()
                  setActiveId(annotation.id)
                }}
                onJumpToNote={(annotation) => {
                  // 第 86 轮 B-141：卡片上按 Enter 跳到正文那句。先 focus 再 setTextSelection——
                  // proseMirror 的 focus() 会把选区放回上次的落点，反序会把刚设的区间冲掉。
                  setActiveId(annotation.id)
                  // 源码/预览态不夺焦点（焦点在 textarea.source-editor 上时，Enter 仍是换行）
                  if (!editor || viewMode !== 'edit') return
                  editor.commands.focus()
                  editor.commands.setTextSelection({ from: annotation.from, to: annotation.to })
                  editor.commands.scrollIntoView()
                }}
                onAccept={accept}
                onDismiss={dismiss}
                onSetPriority={setPriority}
                onSetReviewStatus={setReviewStatus}
                registerRef={(id, node) => {
                  if (node) cardRefs.current.set(id, node)
                  else cardRefs.current.delete(id)
                }}
                railRef={railRef}
              />
              </Suspense>
            </div>
          )}
        </main>
      </div>

      {notice && (
        <div className={`toast${notice.kind === 'error' ? ' is-error' : ''}`}>
          <div
            className="toast-live"
            style={{ flex: 1, minWidth: 0 }}
            role={notice.kind === 'error' ? 'alert' : 'status'}
            aria-atomic="true"
          >
            <span className="toast-text">{notice.text}</span>
          </div>
          {(notice.action || notice.actions?.length || notice.kind === 'error') && (
            <div role="group" aria-label="提示操作" style={{ display: 'flex', gap: 6 }}>
              {notice.action && (
                <button type="button" className="toast-action" onClick={notice.action.onClick}>
                  {notice.action.label}
                </button>
              )}
              {notice.actions?.map((entry) => (
                <button key={entry.label} type="button" className="toast-action" onClick={entry.onClick}>
                  {entry.label}
                </button>
              ))}
              {notice.kind === 'error' && (
                <button type="button" className="toast-close" aria-label="关闭提示" onClick={() => setNotice(null)}>
                  ×
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {bubble && selection.to > selection.from && !analyzing && viewMode === 'edit' && !findOpen && !diffActive && (
        <button
          type="button"
          className="analyze-bubble"
          style={{ top: bubble.top, left: bubble.left }}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => void runAnalysis()}
        >
          分析
        </button>
      )}

      <StatusBar
        stats={sourceMode ? (sourceStats ?? stats) : stats}
        statsOpen={statsDetail !== null}
        onStatsClick={openStatsDetail}
        selectionWords={viewMode === 'edit' ? selection.words : 0}
        draftRestored={draftRestored}
        autoSaveLabel={
          autoSaveScheduled
            ? '自动保存排队中'
            : autoSaveState === 'saved'
              ? `已自动保存 ${new Date(autoSavedAt ?? Date.now()).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
              : autoSaveState === 'saved-manual'
                ? `已保存 ${new Date(autoSavedAt ?? Date.now()).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
                : autoSaveState === 'manual'
                  ? '需手动保存'
                  : autoSaveState === 'failed'
                    ? '自动保存失败'
                    : autoSaveState === 'external'
                      ? '文件已被外部修改'
                      : undefined
        }
        autoSaveTone={
          autoSaveState === 'failed' || autoSaveState === 'external'
            ? 'error'
            : autoSaveState === 'manual'
              ? 'warn'
              : 'ok'
        }
        pageZoom={settings.pageZoom}
        onZoomReset={resetPageZoom}
        git={
          <StatusGit
            ui={gitUi}
            hintDismissed={Boolean(workspace?.rootHandle && gitHintDismissedHandle === workspace.rootHandle)}
            onAction={handleGitAction}
            onOpenDialog={() => {
              setGitCommitOpen(false)
              setGitOpen(true)
            }}
            onDismissHint={() => {
              if (workspace?.rootHandle) setGitHintDismissedHandle(workspace.rootHandle)
            }}
          />
        }
      />

      {gitCommitOpen && gitWorkspaceKind === 'host' && (
        <GitCommitBox
          branchLabel={gitController.status?.isRepo ? gitBranchLabel(gitController.status) : '当前分支'}
          changed={gitController.status?.files.length ?? 0}
          needsSave={dirty || saving}
          error={gitController.error?.action === 'commit' ? gitController.error.message : null}
          onCancel={() => setGitCommitOpen(false)}
          onSubmit={submitGitCommit}
        />
      )}

      {/* 面板必须是 footer 的兄弟节点：8 个脚本用 .status-bar 整栏文本抓字数 */}
      {statsDetail !== null && (
        <Suspense fallback={null}>
          <StatsDetail
            text={statsDetail.text}
            selection={statsDetail.selection}
            paragraphs={statsDetail.paragraphs}
            frontmatter={statsDetail.frontmatter}
            onClose={() => setStatsDetail(null)}
          />
        </Suspense>
      )}

      {railOpen && viewMode === 'edit' && (
        <div className="rail-backdrop" role="presentation" onClick={closeRail} />
      )}

      {/* 第 140 轮 A1：折叠后的展开出口。固定在窗口右缘、只在宽窗显示（窄窗走顶栏「批注」抽屉） */}
      {railCollapsed && viewMode === 'edit' && (
        <button
          ref={railReopenRef}
          type="button"
          className="rail-reopen"
          aria-expanded="false"
          aria-controls="margin-rail"
          title="展开批注栏"
          onClick={expandRail}
        >
          ◂
        </button>
      )}

      <SaveDialog
        open={pendingConfirm !== null}
        losses={pendingConfirm?.losses ?? []}
        onConfirm={confirmSave}
        onCancel={cancelConfirm}
        onOpenSource={() => {
          cancelConfirm()
          openSourceOriginal()
        }}
      />

      {sourceConfirm && (
        <div className="overlay" role="presentation" onMouseDown={() => setSourceConfirm(null)}>
          <div
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label="源码与原文确认"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h2>{sourceConfirm === 'exit' ? '切回富文本编辑？' : '打开源码原文？'}</h2>
            <p className="dialog-note">
              {sourceConfirm === 'exit'
                ? '源码里有未保存的改动。切回富文本会把这些改动写进正文，确定继续？'
                : '当前有未保存的改动，打开源码原文会丢掉它们，确定继续？'}
            </p>
            <div className="dialog-actions">
              <button type="button" onClick={() => setSourceConfirm(null)}>
                取消
              </button>
              <button type="button" className="primary" onClick={resolveSourceConfirm}>
                继续
              </button>
            </div>
          </div>
        </div>
      )}

      {hostDraftPrompt && (
        <div className="overlay" role="presentation" onMouseDown={discardHostDraft}>
          <div
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label="恢复宿主草稿"
            aria-labelledby="host-draft-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h2 id="host-draft-title">有比原文件更新的草稿</h2>
            <p className="dialog-note">
              保存于{' '}
              {new Date(ticksToMillis(hostDraftPrompt.mtime)).toLocaleTimeString('zh-CN', {
                hour: '2-digit',
                minute: '2-digit',
              })}
              。恢复它，还是丢弃并打开原文件？
            </p>
            <div className="dialog-actions">
              <button type="button" onClick={discardHostDraft}>
                丢弃草稿
              </button>
              <button type="button" className="primary" onClick={recoverHostDraft}>
                恢复草稿
              </button>
            </div>
          </div>
        </div>
      )}

      <CloseGuardDialog
        open={closeGuardOpen}
        fileName={hostDoc?.fileName ?? docName}
        onCancel={cancelCloseGuard}
        onSaveDraft={saveDraftAndClose}
        onDiscard={discardAndClose}
      />

      {draftPrompt && (
        <div className="overlay" role="presentation" onMouseDown={keepDraft}>
          <div
            ref={draftDialogRef}
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label="未保存的草稿"
            aria-labelledby="draft-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h2 id="draft-title">有未保存的草稿</h2>
            <p className="dialog-note">
              有未保存的草稿（保存于{' '}
              {new Date(draftPrompt.savedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}）。打开{' '}
              {draftPrompt.fileName} 会替换它。
            </p>
            <div className="dialog-actions">
              <button type="button" onClick={keepDraft}>
                保留草稿
              </button>
              <button type="button" className="primary" onClick={openHostAnyway}>
                继续打开
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingSwitch && (
        <div className="overlay" role="presentation" onMouseDown={cancelSwitch}>
          <div
            ref={switchDialogRef}
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-label="切换文档"
            aria-labelledby="switch-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <h2 id="switch-title">这篇还有没保存的改动</h2>
            <p className="dialog-note">切到「{pendingSwitch.name}」之前，要先把当前这篇存下来吗？</p>
            <div className="dialog-actions">
              <button type="button" onClick={cancelSwitch}>
                取消
              </button>
              <button type="button" onClick={discardAndSwitch}>
                不保存
              </button>
              <button type="button" className="primary" onClick={saveAndSwitch}>
                保存并切换
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 遮罩先上屏，重解析在后面的任务里跑（第 67 轮 B-144）：1 MB 整篇 parse 约 4.3 s，
          没有这层提示，点了「源码」之后界面看起来像死住。 */}
      {sourceApplying && (
        <div className="source-applying" data-source-applying="" role="status" aria-live="polite">
          <div className="source-applying-note">
            <strong>正在应用源码改动…</strong>
            <span>长文要重新解析排版，可能要几秒。</span>
          </div>
        </div>
      )}

      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) void insertImageFile(file)
        }}
      />

      {quickOpen && (
        <Suspense fallback={null}>
          <QuickOpen
            files={byRecency(flattenFiles(workspace?.root ?? null), reading.rootId, activeFile?.path)}
            onSelect={(picked) => {
              const node = flattenFiles(workspace?.root ?? null).find((file) => file.path === picked.path)
              // 文件刚被删掉时列表可能过期：按关面板处理，别把焦点丢在 body 上
              if (!node) {
                closeQuickOpen()
                return
              }
              setQuickOpen(false)
              // 立刻把焦点送回当前视图：文件树的 activePath effect 会判「焦点已在 .ProseMirror」才不抢，
              // 等 await 之后再聚焦会被树行抢走（第 34 轮「选中之后回到正文」的既有行为，第 68 轮回归）
              focusCurrentView()
              // 打开的可能是源码态（含引用式链接定义的文档），也可能从预览切回编辑：焦点等切换落定后
              // 再按当时的 DOM 分派一次，闭包里的 viewMode 这时已经过期（第 68 轮 B-146）
              void openWorkspaceFile(node).then(() => focusCurrentViewWhenReady())
            }}
            onClose={closeQuickOpen}
          />
        </Suspense>
      )}

      {linkEdit && (
        <LinkEditor
          anchor={linkEdit.anchor}
          text={linkEdit.text}
          href={linkEdit.href}
          focus={linkEdit.focus}
          onTextChange={(text) => setLinkEdit({ ...linkEdit, text })}
          onHrefChange={(href) => setLinkEdit({ ...linkEdit, href })}
          onSave={applyLink}
          onCancel={() => {
            setLinkEdit(null)
            editor?.commands.focus()
          }}
        />
      )}

      {settingsOpen && (
        <Suspense
          fallback={
            <div className="overlay">
              <div className="dialog" aria-busy="true">
                <p>正在打开设置…</p>
              </div>
            </div>
          }
        >
          <SettingsDialog
            open
            settings={settings}
            onSave={commitSettings}
            onClose={() => setSettingsOpen(false)}
            onShowShortcuts={() => {
              setSettingsOpen(false)
              setShortcutsOpen(true)
            }}
          />
        </Suspense>
      )}

      {shortcutsOpen && (
        <Suspense
          fallback={
            <div className="overlay">
              <div className="dialog" aria-busy="true">
                <p>正在打开快捷键…</p>
              </div>
            </div>
          }
        >
          <ShortcutsDialog keybindings={settings.keybindings} open onClose={() => setShortcutsOpen(false)} />
        </Suspense>
      )}

      {gitOpen && (
        <Suspense
          fallback={
            <div className="overlay">
              <div className="dialog" aria-busy="true">
                <p>正在打开 Git…</p>
              </div>
            </div>
          }
        >
          <GitDialog
            open
            onClose={() => setGitOpen(false)}
            workspace={gitWorkspaceKind}
            workspaceName={workspace?.name ?? null}
            ui={gitUi}
            status={gitController.status}
            error={gitController.error}
            notice={gitController.notice}
            hasUnsavedChanges={dirty || saving}
            busy={gitController.busy}
            onRefresh={gitRefresh}
            onInit={gitInit}
            onPull={gitPull}
            onPush={gitPush}
            onRetry={() => handleGitAction('retry')}
            onCommit={gitCommitWithSave}
          />
        </Suspense>
      )}
    </div>
  )
}

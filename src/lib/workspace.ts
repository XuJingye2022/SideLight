import { getHostTransport } from './hostBridge.ts'
import { createWorkspaceWriter, hostDirectoryHandle, hostTokenOf, openHostWorkspace } from './hostWorkspace.ts'

export type WorkspaceFileNode = {
  kind: 'file'
  name: string
  /** 相对工作区根目录的路径，用 / 分隔 */
  path: string
  handle: FileSystemFileHandle | null
}

export type WorkspaceDirNode = {
  kind: 'dir'
  name: string
  /** 相对工作区根目录的路径，用 / 分隔 */
  path: string
  handle: FileSystemDirectoryHandle | null
  children: WorkspaceNode[]
}

export type WorkspaceNode = WorkspaceFileNode | WorkspaceDirNode

export type Workspace = {
  name: string
  root: WorkspaceNode | null
  /** 用户选中的文件夹句柄，示例工作区没有 */
  rootHandle: FileSystemDirectoryHandle | null
  /**
   * 桌面宿主工作区的 capability token（页面只拿 token，不拿宿主绝对路径）。
   * 浏览器 FSA 工作区没有 token，为 null/undefined；后续 Git 功能只认这个字段。
   */
  hostToken?: string | null
}

// TS 的 DOM 类型里没有这两个选择器函数，这里补本地声明，再用 typeof 收窄
type DirectoryPicker = (options?: { mode?: 'read' | 'readwrite' }) => Promise<FileSystemDirectoryHandle>

type FilePicker = (options?: {
  multiple?: boolean
  types?: Array<{ description?: string; accept: Record<string, string[]> }>
}) => Promise<FileSystemFileHandle[]>

type PickerWindow = Window & {
  showDirectoryPicker?: DirectoryPicker
  showOpenFilePicker?: FilePicker
  showSaveFilePicker?: SaveFilePicker
}

type SaveFilePicker = (options?: {
  suggestedName?: string
  types?: Array<{ description?: string; accept: Record<string, string[]> }>
}) => Promise<FileSystemFileHandle>

/** 保存落点：选中的文件句柄与文件名 */
export type FileWriteTarget = {
  handle: FileSystemFileHandle
  name: string
}

/** 另存为的结果：拿到落点 / 浏览器不支持 / 用户取消 */
export type SaveAsResult = FileWriteTarget | 'unsupported' | null

type PickedFile =
  | {
      name: string
      text: string
      handle: FileSystemFileHandle | null
    }
  | { tooLarge: true; size: number; name: string }

const MARKDOWN_SUFFIXES = ['.md', '.markdown']

// 目录与文件都按名字本地化排序，数字按数值比，第 2 章排在第 10 章前面
const collator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' })

// 示例文件没有句柄，正文放在这张表里，readNode 按 path 取回

function pickerWindow(): PickerWindow {
  return window
}

function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError'
}

function isMarkdown(name: string): boolean {
  const lower = name.toLowerCase()
  return MARKDOWN_SUFFIXES.some((suffix) => lower.endsWith(suffix))
}

function joinPath(parent: string, name: string): string {
  return parent ? `${parent}/${name}` : name
}

async function readDirectory(handle: FileSystemDirectoryHandle, parentPath: string): Promise<WorkspaceDirNode> {
  const path = joinPath(parentPath, handle.name)
  const dirs: WorkspaceDirNode[] = []
  const files: WorkspaceFileNode[] = []

  for await (const [name, entry] of handle.entries()) {
    // 跳过 .git、.obsidian 这类隐藏项
    if (name.startsWith('.')) continue
    try {
      if (entry.kind === 'directory') {
        dirs.push(await readDirectory(entry, path))
      } else if (isMarkdown(name)) {
        files.push({ kind: 'file', name, path: joinPath(path, name), handle: entry })
      }
    } catch {
      // 刷新时某个子项被删/改名/无权限：跳过这一项，不让整次读取失败
    }
  }

  dirs.sort((a, b) => collator.compare(a.name, b.name))
  files.sort((a, b) => collator.compare(a.name, b.name))

  return { kind: 'dir', name: handle.name, path, handle, children: [...dirs, ...files] }
}

/** 把一个目录句柄读成工作区：拖入文件夹与「打开文件夹」走同一条 */
export async function workspaceFromHandle(handle: FileSystemDirectoryHandle): Promise<Workspace> {
  const root = await readDirectory(handle, '')
  // 宿主适配器带 hostToken；FSA 句柄没有，hostToken 为 null
  return { name: handle.name, root, rootHandle: handle, hostToken: hostTokenOf(handle) }
}

/**
 * 让用户挑一个文件夹，递归读出其中的 Markdown 文件。
 * 桌面宿主（WebView2 / WKWebView）走宿主原生选择器 + 宿主工作区 API，页面只拿 token；
 * 浏览器没有宿主时保留 File System Access API 回退。
 * 用户取消时返回 null；浏览器不支持 File System Access API 时抛错。
 */
export async function pickWorkspace(): Promise<Workspace | null> {
  const transport = getHostTransport()
  if (transport) {
    const opened = await openHostWorkspace(transport)
    if (!opened) return null
    return workspaceFromHandle(hostDirectoryHandle(opened, transport))
  }

  const picker = pickerWindow().showDirectoryPicker
  if (typeof picker !== 'function') {
    throw new Error('当前浏览器不能读取文件夹，请改用 Chrome 或 Edge。')
  }

  let handle: FileSystemDirectoryHandle
  try {
    handle = await picker({ mode: 'readwrite' })
  } catch (error) {
    if (isAbortError(error)) return null
    throw error
  }

  return workspaceFromHandle(handle)
}

/**
 * 找文件所在的目录句柄，图片要存到它旁边的 assets/ 里。
 * 路径首段是工作区名，跳过；逐级 getDirectoryHandle，任一级不存在就返回 null。
 */
export async function parentDirectory(
  workspace: Workspace,
  filePath: string,
): Promise<FileSystemDirectoryHandle | null> {
  const root = workspace.rootHandle
  if (!root || !filePath.startsWith(workspace.name + '/')) return null

  // 末段是文件名，中间才是要逐级进入的目录
  let dir = root
  for (const name of filePath.split('/').slice(1, -1)) {
    try {
      dir = await dir.getDirectoryHandle(name)
    } catch {
      return null
    }
  }

  return dir
}

/** 重新读一次真实文件夹：失败返回 null，由调用方保留旧树并提示 */
export async function refreshWorkspace(workspace: Workspace): Promise<Workspace | null> {
  if (!workspace.rootHandle) return null
  try {
    const root = await readDirectory(workspace.rootHandle, '')
    return { ...workspace, name: workspace.rootHandle.name, root }
  } catch {
    return null
  }
}

/**
 * 让用户挑一个 Markdown 文件并读出正文。
 * 优先用 File System Access API；浏览器没有时退回隐藏的 input，此时拿不到句柄。
 */
export async function pickFile(): Promise<PickedFile | null> {
  const picker = pickerWindow().showOpenFilePicker
  if (typeof picker === 'function') {
    try {
      const [handle] = await picker({
        multiple: false,
        types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md', '.markdown'] } }],
      })
      if (!handle) return null
      const file = await handle.getFile()
      if (file.size > MAX_DOC_BYTES) return { tooLarge: true, size: file.size, name: file.name }
      return { name: file.name, text: await file.text(), handle }
    } catch (error) {
      if (isAbortError(error)) return null
      throw error
    }
  }

  return pickFileWithInput()
}

function pickFileWithInput(): Promise<PickedFile | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.md,.markdown,text/markdown'
    input.hidden = true

    const cleanup = () => {
      input.remove()
    }

    input.addEventListener(
      'change',
      () => {
        const file = input.files?.[0]
        cleanup()
        if (!file) {
          resolve(null)
          return
        }
        if (file.size > MAX_DOC_BYTES) {
          resolve({ tooLarge: true, size: file.size, name: file.name })
          return
        }
        file.text().then(
          (text) => resolve({ name: file.name, text, handle: null }),
          (error: unknown) => reject(error),
        )
      },
      { once: true },
    )

    // 有的浏览器在用户点「取消」时补发 cancel，避免 Promise 一直悬着
    input.addEventListener(
      'cancel',
      () => {
        cleanup()
        resolve(null)
      },
      { once: true },
    )

    document.body.append(input)
    input.click()
  })
}

export const MAX_DOC_BYTES = 5 * 1024 * 1024 + 512 * 1024

/** 拖入的单个文件：能开（带正文）、太大、不是 Markdown */
export type DroppedFile =
  | { name: string; text: string; handle: FileSystemFileHandle | null }
  | { tooLarge: true; size: number; name: string }
  | { notMarkdown: true; name: string }

/** 拖入读正文只需要这几个成员：真 File 满足它，单测的假对象也能传 */
export type DropSource = { name: string; size: number; text: () => Promise<string> }

/** 拖入的门槛与「打开文件」同一条：只收 .md/.markdown，超过上限就拒绝 */
async function inspectDropped(file: DropSource, handle: FileSystemFileHandle | null): Promise<DroppedFile> {
  if (!isMarkdown(file.name)) return { notMarkdown: true, name: file.name }
  if (file.size > MAX_DOC_BYTES) return { tooLarge: true, size: file.size, name: file.name }
  return { name: file.name, text: await file.text(), handle }
}

/** 有句柄的拖入：Ctrl+S 能写回原文件 */
export async function fileFromHandle(handle: FileSystemFileHandle): Promise<DroppedFile> {
  return inspectDropped(await handle.getFile(), handle)
}

/** 拿不到句柄的拖入（合成事件、非 Chromium）：正文能读，保存只能另存为 */
export async function fileFromDrop(file: DropSource): Promise<DroppedFile> {
  return inspectDropped(file, null)
}

/**
 * 取拖入项的句柄。必须在 drop 事件的同步阶段调用：等一个 await 之后 items 就空了。
 * 合成的 DataTransfer 上这个方法返回 undefined（不是 null），一律当「没有句柄」。
 */
export function dropHandle(item: DataTransferItem): Promise<FileSystemHandle | null> | null {
  const read = (item as DataTransferItem & { getAsFileSystemHandle?: () => unknown }).getAsFileSystemHandle
  if (typeof read !== 'function') return null
  try {
    const pending = read.call(item) as Promise<FileSystemHandle | null> | undefined
    return pending && typeof pending.then === 'function' ? pending : null
  } catch {
    return null
  }
}

/**
 * 读一个文件的正文。示例文件没有句柄，从内存表里取。
 */
export async function readNode(file: WorkspaceFileNode): Promise<string> {
  if (file.handle) {
    const blob = await file.handle.getFile()
    if (blob.size > MAX_DOC_BYTES) {
      throw new Error('文件太大，暂不支持（上限 5.5 MiB）。')
    }
    return blob.text()
  }

  throw new Error(`「${file.name}」没有可以读取的位置。`)
}

/**
 * 把正文写回磁盘。示例文件与兜底打开的文件没有句柄，写不了。
 */
export async function writeNode(
  file: WorkspaceFileNode,
  text: string,
  guard?: () => boolean,
  expectedMtime?: number,
): Promise<boolean> {
  if (!file.handle) {
    throw new Error(`「${file.name}」没有磁盘句柄，无法保存。请先用「打开文件夹」打开它所在的文件夹。`)
  }

  const writable = await createWorkspaceWriter(file.handle, expectedMtime)
  await writable.write(text)
  // 写到一半文档身份变了：abort 回滚，别把新正文留在旧文件里
  if (guard && !guard()) {
    await writable.abort()
    return false
  }
  await writable.close()
  return true
}

/**
 * 让用户选一个保存位置并立刻写入。
 * 取消（AbortError）返回 null；浏览器没有 showSaveFilePicker 返回 'unsupported'，由调用方降级。
 */
export async function saveAsFile(name: string, text: string): Promise<SaveAsResult> {
  const picker = pickerWindow().showSaveFilePicker
  if (typeof picker !== 'function') return 'unsupported'

  let handle: FileSystemFileHandle
  try {
    handle = await picker({
      suggestedName: name,
      types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md'] } }],
    })
  } catch (error) {
    if (isAbortError(error)) return null
    throw error
  }
  if (!handle) return null

  const writable = await handle.createWritable()
  await writable.write(text)
  await writable.close()
  return { handle, name: handle.name || name }
}

/**
 * 按树的显示顺序把文件拉平，「下一个文件」之类的顺序与左边看到的一致。
 */
export function flattenFiles(node: WorkspaceNode | null): WorkspaceFileNode[] {
  if (!node) return []
  if (node.kind === 'file') return [node]
  return node.children.flatMap((child) => flattenFiles(child))
}

/**
 * 删掉一个文件之后要试的替代文件：先按树的显示顺序往后找（index+1 到末尾），
 * 再从被删项前一个往前找（index-1 到开头）。不回绕到已删项之后重复扫，
 * 同一个 path 只出现一次，最多 max 个。被删项本身不在结果里。
 */
export function fallbackTargets(
  files: WorkspaceFileNode[],
  deletedPath: string,
  max = 3,
): WorkspaceFileNode[] {
  if (max <= 0) return []
  const index = files.findIndex((file) => file.path === deletedPath)
  if (index < 0) return []
  const ordered = [...files.slice(index + 1), ...files.slice(0, index).reverse()]
  const seen = new Set<string>([deletedPath])
  const targets: WorkspaceFileNode[] = []
  for (const file of ordered) {
    if (seen.has(file.path)) continue
    seen.add(file.path)
    targets.push(file)
    if (targets.length >= max) break
  }
  return targets
}

/**
 * 给「保存到工作区根目录」取一个不撞名的文件名（第 144 轮 A3）。
 * 先按用户起的名字原样用；重名就在扩展名前加 ` 2`、` 3`…（与「未命名.md」→「未命名 2.md」同一条规则）。
 * 没写 `.md` / `.markdown` 的补 `.md`：文档名没有扩展名时不该让文件从树里消失。
 */
export function freeRootName(desired: string, taken: Iterable<string>): string {
  const names = new Set(taken)
  const raw = desired.trim() || '未命名.md'
  const base = /\.(md|markdown)$/i.test(raw) ? raw : `${raw}.md`
  if (!names.has(base)) return base
  const cut = base.lastIndexOf('.')
  const stem = cut > 0 ? base.slice(0, cut) : base
  const ext = cut > 0 ? base.slice(cut) : ''
  let index = 2
  while (names.has(`${stem} ${index}${ext}`)) index += 1
  return `${stem} ${index}${ext}`
}

/**
 * 路径去掉首段（工作区名），给全局搜索结果行与列表态侧栏显示相对路径。
 * 不在工作区里的路径（只有文件名）原样返回。
 */
export function relativePath(path: string): string {
  const cut = path.indexOf('/')
  return cut >= 0 ? path.slice(cut + 1) : path
}

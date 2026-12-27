// 生成 Release 正文：六节固定结构 + 签名状态（HTML 注释，不出现在可见正文里）。
// 用法：
//   node scripts/release-notes.mjs [--dir out] [--out out/RELEASE_NOTES.md] [--dry-run]
// 资产名：Sidelight-<版本>-win-x64-setup.exe、-macos-universal.zip
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)
const readArg = (name, fallback) => {
  const at = args.indexOf(name)
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback
}
const dryRun = args.includes('--dry-run')
const root = resolve('.')
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version
const dir = resolve(readArg('--dir', 'out'))
const outFile = resolve(readArg('--out', join(dir, 'RELEASE_NOTES.md')))

function changelogSection() {
  const text = readFileSync(join(root, 'docs/CHANGELOG.md'), 'utf8')
  const start = text.indexOf('## ' + version + ' — ')
  if (start < 0) return []
  const rest = text.slice(start)
  const end = rest.indexOf('\n## ', 1)
  const section = end >= 0 ? rest.slice(0, end) : rest
  return section
    .split(/\r?\n/)
    .filter((line) => line.startsWith('- '))
    .slice(0, 6)
    .map((line) => line.replace(/^- /, '').replace(/\]\((?!https?:\/\/|#)([^)]+)\)/g,
      (_, path) => '](https://github.com/XuJingye2022/SideLight/blob/v' + version + '/docs/' + path + ')'))
}

const assets = [
  { platform: 'Windows 安装包', file: 'Sidelight-' + version + '-win-x64-setup.exe' },
  { platform: 'macOS Universal zip', file: 'Sidelight-' + version + '-macos-universal.zip' },
]

function assetInfo(asset) {
  const path = join(dir, asset.file)
  if (dryRun && !existsSync(path)) return { ...asset, bytes: '（待出包）', sha: '（待出包）' }
  const data = readFileSync(path)
  return { ...asset, bytes: String(data.length), sha: createHash('sha256').update(data).digest('hex') }
}

function signingStatus() {
  if (process.env.SIGNING) return process.env.SIGNING
  const file = join(dir, 'signing.txt')
  if (existsSync(file)) {
    const line = readFileSync(file, 'utf8').split(/\r?\n/).find((row) => row.startsWith('signing='))
    if (line) return line.slice('signing='.length).trim()
  }
  return 'adhoc'
}

const status = signingStatus()
const signed = status === 'developer-id-notarized'
const available = assets.filter((asset) => existsSync(join(dir, asset.file)))
if (!dryRun && !available.length) throw new Error('找不到当前版本的安装包，无法生成发布说明。')
const rows = (available.length ? available : assets).map(assetInfo)
const hasMac = rows.some((row) => row.file.endsWith('-macos-universal.zip'))
const hasWindows = rows.some((row) => row.file.endsWith('-win-x64-setup.exe'))
const updates = changelogSection()
const hashRows = rows.map((row) => '| ' + row.platform + ' | ' + row.file + ' | ' + row.bytes + ' | ' + row.sha + ' |')
const noteLine = signed
  ? 'macOS 安装包已使用 Developer ID 签名并公证。'
  : 'macOS 安装包采用临时签名（ad hoc），未经过 Apple 公证。'
const updateLines = updates.length > 0
  ? updates.map((line) => '- ' + line)
  : ['- 见 [CHANGELOG](https://github.com/XuJingye2022/SideLight/blob/main/docs/CHANGELOG.md) 的 ' + version + ' 一节。']

const lines = [
  ...(hasMac ? ['<!-- signing=' + status + ' -->'] : []),
  '# Sidelight ' + version,
  '',
  ...(hasMac ? [noteLine, ''] : []),
  '## 本次更新',
  '',
  ...updateLines,
  '',
  '## 下载',
  '',
  '| 平台 | 文件 | 字节 | SHA256 |',
  '| :--- | :--- | ---: | :--- |',
  ...hashRows,
  '',
  '## 安装',
  '',
  ...(hasWindows ? [
    '### Windows',
    '',
    '1. 下载 `Sidelight-' + version + '-win-x64-setup.exe`，核对校验和后双击安装。默认安装到 `%LOCALAPPDATA%\\Programs\\Sidelight`，仅供当前用户使用。',
    '2. 安装包未做代码签名，SmartScreen 可能提示风险。请确认文件来自本次发布。',
    '3. 安装需要 Microsoft WebView2 运行时。缺失时安装器会停止并提供下载指引。',
    '4. 卸载可在 Windows「设置 → 应用」中进行。',
    '',
  ] : []),
  ...(hasMac ? [
    '### macOS',
    '',
    '1. 下载 `Sidelight-' + version + '-macos-universal.zip`，核对校验和后解压，把 `Sidelight.app` 拖进「应用程序」。',
    '2. 需要 macOS 13 或更高版本，支持 Apple Silicon 和 Intel。',
    ...(!signed ? ['3. 如果首次打开受到系统限制，请核对下载来源和校验和，再查看压缩包中的 README.txt。'] : []),
    '',
  ] : []),
  '## 校验',
  '',
  '```bash',
  'shasum -a 256 Sidelight-' + version + '-*',
  '```',
  '',
  'Windows 可用 `Get-FileHash -Algorithm SHA256`。结果应与上面的 SHA256 一致。',
  '',
  '## 数据与卸载',
  '',
  '- Windows 的最近记录默认保存在 `%LOCALAPPDATA%\\Sidelight`，macOS 的最近记录保存在 `~/Library/Application Support/Sidelight`。',
  '- 文档旁的 `.sidelight/` 可包含草稿、批注和历史版本。卸载应用不会删除这些文档缓存。',
  '- 桌面工作区中删除的文件可从系统回收站或废纸篓找回。旧版 `.sidelight/trash/` 里的文件仍保留在原处。',
  '',
  '## 未验与已知限制',
  '',
  '- 暂无自动更新。升级请下载新版本。',
  '- Windows 安装时可选择将 Sidelight 加入「打开方式」，不会自动更改 Markdown 的默认应用。',
  '- 无法使用系统回收站时，应用会保留原文件。浏览器文件接口无法保证跨进程的原子写入。',
  '- AI 核查依据搜索结果摘要，仍需作者核对原文。真实模型和搜索服务的回答质量未验证。',
  '- 富文本保存可能调整 Markdown 格式。需要保留引用式链接定义时，请在源码模式下编辑。',
  '',
]

const notes = lines.join('\n')
if (!dryRun) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
  writeFileSync(outFile, notes)
  console.log('release notes: ' + outFile)
}
console.log(notes)

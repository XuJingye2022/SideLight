import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  MAX_COMMIT_MESSAGE_LENGTH,
  buildGitRequest,
  commitMessageProblem,
  gitBranchLabel,
  gitErrorCopy,
  gitFileStatusLabel,
  gitResultTypeFor,
  gitSyncLabel,
  normalizeCommitMessage,
  parseGitRepoResult,
  parseGitStatusResult,
  redactGitDetail,
} from './git.ts'

const read = (path: string): string => readFileSync(path, 'utf8')

function statusPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    v: 1,
    type: 'git-status-result',
    id: 'git-status-1',
    ok: true,
    repoName: '我的仓库',
    branch: 'main',
    branchState: 'branch',
    upstream: 'origin/main',
    ahead: 2,
    behind: 1,
    files: [
      { path: '笔记/新 文件.md', status: '??' },
      { path: 'renamed.md', status: 'R ', originalPath: 'old.md' },
      { path: 'a.md', status: ' M' },
    ],
    ...overrides,
  }
}

test('buildGitRequest：只构造五个白名单请求，不携带路径、命令、参数或远程地址', () => {
  assert.deepEqual(buildGitRequest('open', 'id-open'), { v: 1, type: 'git-open-repo', id: 'id-open' })
  assert.deepEqual(buildGitRequest('status', 'id-status'), { v: 1, type: 'git-status', id: 'id-status' })
  assert.deepEqual(buildGitRequest('pull', 'id-pull'), { v: 1, type: 'git-pull', id: 'id-pull' })
  assert.deepEqual(buildGitRequest('push', 'id-push'), { v: 1, type: 'git-push', id: 'id-push' })
  for (const action of ['open', 'status', 'pull', 'push'] as const) {
    const request = buildGitRequest(action, `id-${action}`, 'ignored')
    assert.ok(request)
    assert.deepEqual(Object.keys(request).sort(), ['id', 'type', 'v'], `${action} 不许夹带额外字段`)
  }
  const commitRequest = buildGitRequest('commit', 'id-commit', '  修复 “引号” 与 \\ 路径\r\n\r\n第二行  ')
  assert.deepEqual(commitRequest, {
    v: 1,
    type: 'git-commit',
    id: 'id-commit',
    message: '修复 “引号” 与 \\ 路径\n\n第二行',
  })
  assert.deepEqual(Object.keys(commitRequest ?? {}).sort(), ['id', 'message', 'type', 'v'])

  // 提交信息以 - 开头仍只是 -m 的值；宿主不拼 shell，页面也没有任何可变参数位。
  assert.deepEqual(buildGitRequest('commit', 'id-dash', '--amend'), {
    v: 1,
    type: 'git-commit',
    id: 'id-dash',
    message: '--amend',
  })
  assert.equal(buildGitRequest('commit', 'id-empty', '   \n\t'), null)
  assert.equal(buildGitRequest('commit', 'id-nul', 'abc\0def'), null)
  assert.equal(buildGitRequest('commit', 'id-long', 'a'.repeat(MAX_COMMIT_MESSAGE_LENGTH + 1)), null)
  assert.equal(buildGitRequest('commit', 'id-non-string', 42), null)
  assert.equal(buildGitRequest('status', ''), null)
  assert.equal(buildGitRequest('status', 'x'.repeat(129)), null)
  assert.equal(buildGitRequest('exec' as never, 'id-unknown'), null)
  assert.equal(buildGitRequest('reset' as never, 'id-unknown'), null)
  // push 只认动作白名单，第三个参数被忽略，不会变成额外字段。
  assert.deepEqual(buildGitRequest('push' as never, 'id-unknown', { force: true }), {
    v: 1,
    type: 'git-push',
    id: 'id-unknown',
  })
})

test('回包 type 映射与提交信息纯函数', () => {
  assert.equal(gitResultTypeFor('open'), 'git-repo-result')
  assert.equal(gitResultTypeFor('status'), 'git-status-result')
  assert.equal(gitResultTypeFor('commit'), 'git-commit-result')
  assert.equal(gitResultTypeFor('pull'), 'git-pull-result')
  assert.equal(gitResultTypeFor('push'), 'git-push-result')
  assert.equal(gitResultTypeFor('unknown' as never), '')

  assert.equal(normalizeCommitMessage('  a\r\nb\rc  '), 'a\nb\nc')
  assert.equal(normalizeCommitMessage(null), '')
  assert.equal(normalizeCommitMessage(['a']), '')
  assert.equal(commitMessageProblem('msg', true), 'UNSAVED')
  assert.equal(commitMessageProblem('msg', false), null)
  assert.equal(commitMessageProblem('   ', false), 'EMPTY_MESSAGE')
  assert.equal(commitMessageProblem('x'.repeat(MAX_COMMIT_MESSAGE_LENGTH + 1), false), 'MESSAGE_TOO_LONG')
  assert.equal(commitMessageProblem('x\0y', false), 'BAD_MESSAGE')
})

test('parseGitRepoResult / parseGitStatusResult：结构化状态、分支与文件列表', () => {
  assert.deepEqual(parseGitRepoResult({ ok: true, repoName: '笔记' }), { name: '笔记' })
  assert.equal(parseGitRepoResult({ ok: true, repoName: '   ' }), null)
  assert.equal(parseGitRepoResult({ ok: false, repoName: '笔记' }), null)
  assert.equal(parseGitRepoResult(null), null)

  const parsed = parseGitStatusResult(statusPayload())
  assert.deepEqual(parsed, {
    repoName: '我的仓库',
    branch: 'main',
    branchState: 'branch',
    upstream: 'origin/main',
    ahead: 2,
    behind: 1,
    files: [
      { path: '笔记/新 文件.md', status: '??' },
      { path: 'renamed.md', status: 'R ', originalPath: 'old.md' },
      { path: 'a.md', status: ' M' },
    ],
  })

  // 无 upstream / detached / 未出生分支：保留分支状态，不杜撰 0/0 为同步。
  const noUpstream = parseGitStatusResult(statusPayload({ upstream: null, ahead: undefined, behind: 'bad' }))
  assert.ok(noUpstream)
  assert.equal(noUpstream.upstream, null)
  assert.equal(noUpstream.ahead, 0)
  assert.equal(noUpstream.behind, 0)
  assert.equal(gitSyncLabel(noUpstream), '未设置上游')

  const detached = parseGitStatusResult(statusPayload({ branch: null, branchState: 'detached', upstream: null, ahead: 0, behind: 0 }))
  assert.ok(detached)
  assert.equal(detached.branch, null)
  assert.equal(gitBranchLabel(detached), '分离的 HEAD')
  assert.equal(gitSyncLabel(detached), '未关联远程')

  const unborn = parseGitStatusResult(statusPayload({ branch: 'main', branchState: 'unborn', upstream: null, ahead: 0, behind: 0 }))
  assert.ok(unborn)
  assert.equal(gitBranchLabel(unborn), 'main（尚无提交）')
  assert.equal(gitSyncLabel(unborn), '未关联远程')

  assert.equal(gitSyncLabel({ branchState: 'branch', upstream: 'origin/main', ahead: 0, behind: 0 }), '领先 0 · 落后 0（与 origin/main 同步）')
  assert.equal(gitSyncLabel({ branchState: 'branch', upstream: 'origin/main', ahead: 3, behind: 2 }), '领先 3 · 落后 2（origin/main）')
  assert.equal(gitBranchLabel({ branch: null, branchState: 'branch' }), '未知分支')
})

test('parseGitStatusResult：非 ok、缺仓库名、坏条目与坏计数', () => {
  assert.equal(parseGitStatusResult(null), null)
  assert.equal(parseGitStatusResult({ ok: false, repoName: 'x' }), null)
  assert.equal(parseGitStatusResult(statusPayload({ repoName: '' })), null)
  const dirty = parseGitStatusResult(
    statusPayload({
      branchState: 'weird',
      ahead: -5,
      behind: 2.9,
      files: [
        null,
        { path: '', status: 'M ' },
        { path: 'one-char.md', status: 'M' },
        { path: 'blank.md', status: '  ' },
        { path: 123, status: 'M ' },
        { path: 'ok.md', status: 'A ' },
      ],
    }),
  )
  assert.ok(dirty)
  assert.equal(dirty.branchState, 'unknown')
  assert.equal(dirty.ahead, 0)
  assert.equal(dirty.behind, 2)
  assert.deepEqual(dirty.files, [
    { path: 'one-char.md', status: 'M ' },
    { path: 'ok.md', status: 'A ' },
  ])
})

test('gitFileStatusLabel：未跟踪、冲突、重命名、复制、删除、新增、类型变更、修改', () => {
  assert.equal(gitFileStatusLabel('??'), '未跟踪')
  assert.equal(gitFileStatusLabel('UU'), '冲突')
  assert.equal(gitFileStatusLabel('AA'), '冲突')
  assert.equal(gitFileStatusLabel('DD'), '冲突')
  assert.equal(gitFileStatusLabel('R '), '重命名')
  assert.equal(gitFileStatusLabel('C '), '复制')
  assert.equal(gitFileStatusLabel(' D'), '已删除')
  assert.equal(gitFileStatusLabel('A '), '新增')
  assert.equal(gitFileStatusLabel('T '), '类型变更')
  assert.equal(gitFileStatusLabel(' M'), '已修改')
  assert.equal(gitFileStatusLabel('MM'), '已修改')
  assert.equal(gitFileStatusLabel(''), '有改动')
})

test('gitErrorCopy：缺 Git 的 PATH 指引、未知码不漏英文与破坏性操作拦截文案', () => {
  const missing = gitErrorCopy('GIT_NOT_FOUND')
  assert.ok(missing.includes('没有找到本机 Git'))
  assert.ok(missing.includes('安装 Git') && missing.includes('PATH'))
  assert.ok(missing.includes('git --version') && missing.includes('能看到版本号'))
  assert.ok(missing.includes('不打包') && missing.includes('不下载') && missing.includes('不安装'))

  const ff = gitErrorCopy('FF_ONLY_FAILED', undefined, 'pull')
  assert.ok(ff.includes('分叉') && ff.includes('快进'))
  assert.ok(ff.includes('不会自动合并'))
  const rejected = gitErrorCopy('PUSH_REJECTED', undefined, 'push')
  assert.ok(rejected.includes('不会强制推送'))
  assert.ok(gitErrorCopy('SIDELIGHT_TRACKED').includes('.sidelight'))
  assert.ok(gitErrorCopy('SIDELIGHT_TRACKED').includes('移出版本控制'))
  assert.ok(gitErrorCopy('EXCLUDE_FAILED').includes('.git/info/exclude'))
  assert.ok(gitErrorCopy('UNSAVED').includes('Ctrl+S'))
  assert.ok(gitErrorCopy('NOT_A_REPO').includes('不是 Git 仓库'))
  assert.ok(gitErrorCopy('NO_HOST').includes('桌面宿主才能使用 Git'))
  assert.ok(gitErrorCopy('CANCELLED').includes('取消'))
  assert.ok(gitErrorCopy('NO_UPSTREAM', undefined, 'push').includes('推送失败'))
  assert.ok(gitErrorCopy('NO_UPSTREAM', undefined, 'pull').includes('拉取失败'))
  assert.ok(gitErrorCopy('AUTH_FAILED').includes('凭据管理器'))
  assert.ok(gitErrorCopy('OUTPUT_TOO_LARGE').includes('输出过长'))
  assert.ok(gitErrorCopy('GIT_FAILED', undefined, 'status').includes('确认文件夹仍是 Git 仓库'))
  for (const code of ['FF_ONLY_FAILED', 'PUSH_REJECTED', 'AUTH_FAILED', 'COMMIT_FAILED', 'UNKNOWN_HOST_CODE', '', null, 500]) {
    const copy = gitErrorCopy(code)
    assert.ok(copy.length > 0)
    assert.ok(/[\u4e00-\u9fff]/.test(copy), '错误文案必须是中文')
    assert.ok(!copy.includes('UNKNOWN_HOST_CODE'), '未知错误码不能原样展示')
  }
})

test('redactGitDetail：遮蔽 URL 内嵌凭据、去掉 NUL、限制长度，不把 SSH 用户名误删', () => {
  const raw = 'fatal: unable to access https://alice:secret-token@example.com/repo.git\r\nnext\0line'
  const safe = redactGitDetail(raw)
  assert.ok(safe)
  assert.ok(!safe.includes('alice'))
  assert.ok(!safe.includes('secret-token'))
  assert.ok(safe.includes('https://***@example.com/repo.git'))
  assert.ok(!safe.includes('\0'))
  assert.ok(safe.includes('unable to access'))
  assert.ok(redactGitDetail('ssh://git@example.com/repo')?.includes('ssh://***@example.com/repo'))
  assert.equal(redactGitDetail(''), undefined)
  assert.equal(redactGitDetail(null), undefined)
  const long = redactGitDetail('a'.repeat(3000))
  assert.ok(long)
  assert.equal(long.length, 2402)
  assert.ok(long.endsWith('…'))
})

test('Windows 宿主：固定 Git 参数、无 shell、无 force/reset/merge、输出与时间上限', () => {
  const source = read('host/Program.cs')
  const start = source.indexOf('// ---------- 本地 Git（issue #5）----------')
  const end = source.indexOf('static string SaveDocument(', start)
  assert.ok(start >= 0 && end > start, '找不到 Git 宿主代码段')
  const git = source.slice(start, end)
  for (const command of [
    'new string[] { "rev-parse", "--show-toplevel" }',
    'new string[] { "rev-parse", "--git-path", "info/exclude" }',
    'new string[] { "ls-files", "--", ".sidelight" }',
    'new string[] { "add", "-A" }',
    'new string[] { "commit", "-m", message }',
    'new string[] { "pull", "--ff-only" }',
    'new string[] { "push" }',
  ]) {
    assert.ok(git.includes(command), `缺少固定命令：${command}`)
  }
  assert.ok(git.includes('"status", "--porcelain=v1", "-z", "--branch", "--untracked-files=all"'))
  assert.ok(source.includes('const int GitTimeoutMs = 30000;'))
  assert.ok(source.includes('const int MaxGitOutputBytes = 512 * 1024;'))
  assert.ok(git.includes('info.EnvironmentVariables["GIT_TERMINAL_PROMPT"] = "0";'))
  assert.ok(git.includes('info.UseShellExecute = false;'))
  assert.ok(git.includes('info.WorkingDirectory = workingDirectory;'))
  assert.ok(git.includes('info.RedirectStandardOutput = true;'))
  assert.ok(git.includes('info.RedirectStandardError = true;'))
  assert.ok(git.includes('KillGitProcessTree(process);'))
  assert.ok(!git.includes('UseShellExecute = true'), 'Git 子进程绝不能经过 shell')
  assert.ok(!/cmd\.exe|powershell|bash\s+-c/i.test(git), 'Git 子进程不能绕道命令解释器')
  assert.ok(!/"(?:--force|--force-with-lease|--hard|-f|reset|clean|rebase|merge|checkout|config)"/.test(git), 'Git 宿主不许出现强制/重置/自动合并参数')
  assert.ok(git.includes('".sidelight/"'))
  assert.ok(!/File\.(?:AppendAllText|WriteAllText|WriteAllBytes)\([^;]*gitignore/i.test(git), '不能写 .gitignore')
  assert.ok(git.includes('"EXCLUDE_FAILED"'))
  assert.ok(git.includes('"SIDELIGHT_TRACKED"'))
  assert.ok(git.includes('"OUTPUT_TOO_LARGE"'))
  assert.ok(git.includes('"rev-parse", "--git-path", "info/exclude"'))
  assert.ok(git.includes('<仓库>'), '诊断文本要遮蔽仓库根路径')
  assert.ok(git.includes('gitBusy'), '宿主需要并发闸门')
  assert.ok(git.includes('gitRepoRoot'), '仓库根只存在宿主内存中')
  assert.ok(!/HttpClient|WebClient|DownloadFile|Install|winget|choco|npm install/i.test(git), '宿主不下载或安装 Git')
})

test('macOS 宿主：静态核对 /usr/bin/env git + 参数数组、面板、超时与排除规则（未编译）', () => {
  const swift = read('host-mac/Sources/SidelightMac/App.swift')
  assert.ok(swift.includes('process.executableURL = URL(fileURLWithPath: "/usr/bin/env")'))
  assert.ok(swift.includes('process.arguments = ["git"] + arguments'))
  for (const command of [
    'runGit(root, ["status", "--porcelain=v1", "-z", "--branch", "--untracked-files=all"])',
    'runGit(root, ["ls-files", "--", ".sidelight"])',
    'runGit(root, ["add", "-A"])',
    'runGit(root, ["commit", "-m", message])',
    'arguments: ["pull", "--ff-only"]',
    'arguments: ["push"]',
  ]) {
    assert.ok(swift.includes(command), `macOS 缺少固定命令：${command}`)
  }
  assert.ok(swift.includes('panel.canChooseDirectories = true'))
  assert.ok(swift.includes('panel.canChooseFiles = false'))
  assert.ok(swift.includes('environment["GIT_TERMINAL_PROMPT"] = "0"'))
  assert.ok(swift.includes('environment["PATH"] = "/opt/homebrew/bin:/usr/local/bin:"'))
  assert.ok(swift.includes('probe.contains("command line developer tools")'))
  assert.ok(swift.includes('static let timeoutMs = 30_000'))
  assert.ok(swift.includes('static let maxOutputBytes = 512 * 1024'))
  assert.ok(swift.includes('process.terminate()'))
  assert.ok(!swift.includes('/bin/sh'), 'macOS Git 子进程不能经过 shell')
  assert.ok(!/"--force"|--force-with-lease|--hard|"reset"|"clean"|"rebase"|"merge"/.test(swift), 'macOS Git 宿主不许出现强制/重置/自动合并参数')
  assert.ok(swift.includes('".sidelight/"'))
  assert.ok(swift.includes('info/exclude'))
  assert.ok(swift.includes('"EXCLUDE_FAILED"'))
  assert.ok(swift.includes('"SIDELIGHT_TRACKED"'))
  assert.ok(swift.includes('"git-repo-result"'))
  assert.ok(swift.includes('case "git-open-repo", "git-status", "git-commit", "git-pull", "git-push":'))
})

test('页面接线：GitDialog 懒加载、有焦点陷阱，入口在文件菜单；无宿主与缺 Git 有中文提示', () => {
  const app = read('src/App.tsx')
  const menu = read('src/components/FileMenu.tsx')
  const dialog = read('src/components/GitDialog.tsx')
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string>; version: string; license: string }
  assert.ok(/const GitDialog = lazy\(\(\) =>\s*import\('\.\/components\/GitDialog\.tsx'\)/.test(app), 'GitDialog 必须懒加载')
  assert.ok(app.includes('<GitDialog open onClose={() => setGitOpen(false)} hasUnsavedChanges={dirty || saving} />'))
  assert.ok(app.includes('onGit={() => setGitOpen(true)}'))
  assert.ok(menu.includes("{ label: 'Git…', keys: '', action: 'git' }"))
  assert.ok(menu.includes("if (action === 'git')"))
  assert.ok(dialog.includes('useDialogFocus(open, dialogRef)'))
  assert.ok(dialog.includes('aria-modal="true"'))
  assert.ok(dialog.includes('桌面宿主才能使用 Git。'))
  assert.ok(dialog.includes('当前文档还有未保存的改动'))
  assert.ok(dialog.includes("commit(message, hasUnsavedChanges)"))
  assert.ok(dialog.includes('git add -A'))
  assert.ok(dialog.includes('不打包、不下载、不安装 Git'))
  assert.ok(dialog.includes('不保存凭据'))
  assert.ok(dialog.includes('不会自动同步'))
  assert.ok(pkg.scripts.test.endsWith('src/lib/git.test.ts'), 'git.test.ts 必须挂进 npm test 链尾')
  assert.ok(typeof pkg.version === 'string' && pkg.version.length > 0, 'package.json 仍保留合法版本号')
  assert.equal(pkg.license, 'SEE LICENSE IN LICENSE')
})

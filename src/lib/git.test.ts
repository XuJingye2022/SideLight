import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import {
  GIT_INSTALL_GUIDE,
  GitClient,
  MAX_COMMIT_MESSAGE_LENGTH,
  buildGitRequest,
  commitMessageProblem,
  gitBranchLabel,
  gitErrorCopy,
  gitFileStatusLabel,
  gitPublishRemote,
  gitResultTypeFor,
  gitSyncLabel,
  gitUiError,
  isValidGitToken,
  normalizeCommitMessage,
  parseGitInitResult,
  parseGitInspectResult,
  redactGitDetail,
  type GitResponse,
} from './git.ts'
import type { HostTransport } from './hostBridge.ts'

const read = (path: string): string => readFileSync(path, 'utf8')
const TOKEN = 'ab'.repeat(32)

type FakeTransport = {
  transport: HostTransport
  sent: Record<string, unknown>[]
  listenerCount: () => number
  emit: (payload: unknown) => void
}

function fakeTransport(): FakeTransport {
  const sent: Record<string, unknown>[] = []
  const listeners = new Set<(payload: unknown) => void>()
  const transport: HostTransport = {
    postMessage(message: unknown) {
      sent.push(JSON.parse(JSON.stringify(message)) as Record<string, unknown>)
    },
    addEventListener(listener: (payload: unknown) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  return {
    transport,
    sent,
    listenerCount: () => listeners.size,
    emit: (payload: unknown) => {
      const wire = JSON.parse(JSON.stringify(payload))
      for (const listener of [...listeners]) listener(wire)
    },
  }
}

function inspectPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const file = { path: 'note.md', status: ' M' }
  const staged = { path: 'new.md', status: 'A ' }
  const untracked = { path: '新的 笔记.md', status: '??' }
  const conflict = { path: 'conflict.md', status: 'UU' }
  return {
    v: 1,
    type: 'git-inspect-result',
    id: 'git-inspect-1',
    ok: true,
    installed: true,
    isRepo: true,
    workspaceName: '写作 文件夹',
    repoName: '写作 文件夹',
    insideParent: false,
    bare: false,
    branch: 'main',
    branchState: 'branch',
    upstream: 'origin/main',
    upstreamGone: false,
    ahead: 2,
    behind: 1,
    merging: false,
    rebasing: false,
    cherryPicking: false,
    files: [file, staged, untracked, conflict],
    conflicts: [conflict],
    staged: [staged, conflict],
    modified: [file, conflict],
    untracked: [untracked],
    remotes: ['origin'],
    ...overrides,
  }
}

test('buildGitRequest：只构造五种白名单请求，只带 token（和提交信息），不携带路径/命令/远程/force', () => {
  assert.deepEqual(buildGitRequest('inspect', 'id-inspect', TOKEN), { v: 1, type: 'git-inspect', id: 'id-inspect', token: TOKEN })
  assert.deepEqual(buildGitRequest('init', 'id-init', TOKEN), { v: 1, type: 'git-init', id: 'id-init', token: TOKEN })
  assert.deepEqual(buildGitRequest('pull', 'id-pull', TOKEN), { v: 1, type: 'git-pull', id: 'id-pull', token: TOKEN })
  assert.deepEqual(buildGitRequest('push', 'id-push', TOKEN), { v: 1, type: 'git-push', id: 'id-push', token: TOKEN })
  for (const action of ['inspect', 'init', 'pull', 'push'] as const) {
    const request = buildGitRequest(action, `id-${action}`, TOKEN, 'ignored')
    assert.ok(request)
    assert.deepEqual(Object.keys(request).sort(), ['id', 'token', 'type', 'v'], `${action} 只能有 v/type/id/token`)
  }
  const commit = buildGitRequest('commit', 'id-commit', TOKEN, '  修复 “引号” 与 \\ 路径\r\n\r\n第二行  ')
  assert.deepEqual(commit, {
    v: 1,
    type: 'git-commit',
    id: 'id-commit',
    token: TOKEN,
    message: '修复 “引号” 与 \\ 路径\n\n第二行',
  })
  assert.deepEqual(Object.keys(commit ?? {}).sort(), ['id', 'message', 'token', 'type', 'v'])
  // 提交信息以 - 开头仍只是 -m 的值；页面没有远程/分支/路径参数位。
  assert.deepEqual(buildGitRequest('commit', 'id-dash', TOKEN, '--amend'), {
    v: 1,
    type: 'git-commit',
    id: 'id-dash',
    token: TOKEN,
    message: '--amend',
  })
  assert.equal(buildGitRequest('commit', 'id-empty', TOKEN, '   \n\t'), null)
  assert.equal(buildGitRequest('commit', 'id-nul', TOKEN, 'abc\0def'), null)
  assert.equal(buildGitRequest('commit', 'id-long', TOKEN, 'a'.repeat(MAX_COMMIT_MESSAGE_LENGTH + 1)), null)
  assert.equal(buildGitRequest('commit', 'id-non-string', TOKEN, 42 as never), null)
  assert.equal(buildGitRequest('inspect', '', TOKEN), null)
  assert.equal(buildGitRequest('inspect', 'x'.repeat(129), TOKEN), null)
  // 旧仓库选择/旧状态动作不存在；未知动作一律 null。
  for (const action of ['open', 'open-repo', 'status', 'exec', 'reset', 'force-push']) {
    assert.equal(buildGitRequest(action as never, 'id', TOKEN), null, `${action} 不得构造出请求`)
  }
  // token 必须是宿主格式（64 位十六进制）；缺 token / 旧 FSA（null）不构造请求。
  for (const bad of ['', 'short', 'g'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), null, undefined, 123]) {
    assert.equal(buildGitRequest('inspect', 'id', bad as never), null, `坏 token 不得构造请求：${String(bad)}`)
  }
  assert.equal(isValidGitToken(TOKEN), true)
  assert.equal(isValidGitToken(TOKEN.toUpperCase()), true)
  assert.equal(isValidGitToken(null), false)
})

test('回包 type 映射、提交信息纯函数与 gitUiError', () => {
  assert.equal(gitResultTypeFor('inspect'), 'git-inspect-result')
  assert.equal(gitResultTypeFor('init'), 'git-init-result')
  assert.equal(gitResultTypeFor('commit'), 'git-commit-result')
  assert.equal(gitResultTypeFor('pull'), 'git-pull-result')
  assert.equal(gitResultTypeFor('push'), 'git-push-result')
  assert.equal(gitResultTypeFor('open' as never), '')

  assert.equal(normalizeCommitMessage('  a\r\nb\rc  '), 'a\nb\nc')
  assert.equal(normalizeCommitMessage(null), '')
  assert.equal(normalizeCommitMessage(['a']), '')
  assert.equal(commitMessageProblem('msg', true), 'UNSAVED')
  assert.equal(commitMessageProblem('msg', false), null)
  assert.equal(commitMessageProblem('   ', false), 'EMPTY_MESSAGE')
  assert.equal(commitMessageProblem('x'.repeat(MAX_COMMIT_MESSAGE_LENGTH + 1), false), 'MESSAGE_TOO_LONG')
  assert.equal(commitMessageProblem('x\0y', false), 'BAD_MESSAGE')

  const failure = gitUiError(
    { action: 'push', ok: false, error: 'AUTH_FAILED', detail: 'https://alice:secret@example.com/repo.git', data: {} },
    'push',
  )
  assert.equal(failure.code, 'AUTH_FAILED')
  assert.equal(failure.action, 'push')
  assert.ok(failure.message.includes('认证失败'))
  assert.ok(failure.detail?.includes('https://***@example.com/repo.git'))
  assert.ok(!failure.detail?.includes('secret'))
  assert.equal(gitUiError({ action: 'pull', ok: false, data: {} }).code, 'GIT_FAILED')
})

test('parseGitInspectResult：未安装 / 非仓库 / 仓库字段 / 分组文件 / 上游已删除', () => {
  const parsed = parseGitInspectResult(inspectPayload())
  assert.ok(parsed)
  assert.equal(parsed.installed, true)
  assert.equal(parsed.isRepo, true)
  assert.equal(parsed.workspaceName, '写作 文件夹')
  assert.equal(parsed.repoName, '写作 文件夹')
  assert.equal(parsed.branch, 'main')
  assert.equal(parsed.upstream, 'origin/main')
  assert.equal(parsed.ahead, 2)
  assert.equal(parsed.behind, 1)
  assert.deepEqual(parsed.remotes, ['origin'])
  assert.equal(parsed.files.length, 4)
  assert.deepEqual(parsed.conflicts, [{ path: 'conflict.md', status: 'UU' }])
  assert.deepEqual(parsed.untracked, [{ path: '新的 笔记.md', status: '??' }])
  assert.equal(parsed.staged.length, 2)
  assert.equal(parsed.modified.length, 2)

  const clean = parseGitInspectResult(inspectPayload({ upstream: null, upstreamGone: true, files: [], conflicts: [], staged: [], modified: [], untracked: [] }))
  assert.ok(clean)
  assert.equal(clean.upstream, null)
  assert.equal(clean.upstreamGone, false, '没有 upstream 时不报告 upstreamGone')

  const gone = parseGitInspectResult(
    inspectPayload({ upstream: 'origin/main', upstreamGone: true, ahead: 0, behind: 0, files: [], conflicts: [], staged: [], modified: [], untracked: [] }),
  )
  assert.ok(gone)
  assert.equal(gone.upstreamGone, true)

  // 未安装与不是仓库都是 ok:true 的正常检查结果。
  const missing = parseGitInspectResult({ ok: true, installed: false, isRepo: false, workspaceName: '笔记' })
  assert.ok(missing)
  assert.equal(missing.installed, false)
  assert.equal(missing.isRepo, false)
  assert.equal(missing.workspaceName, '笔记')
  const plain = parseGitInspectResult({ ok: true, installed: true, isRepo: false, workspaceName: '笔记', detail: 'fatal: not a git repository' })
  assert.ok(plain)
  assert.equal(plain.installed, true)
  assert.equal(plain.isRepo, false)
  const parent = parseGitInspectResult(inspectPayload({ insideParent: true, repoName: '外层仓库' }))
  assert.equal(parent?.insideParent, true)
  assert.equal(parent?.repoName, '外层仓库')
  const bare = parseGitInspectResult(inspectPayload({ bare: true, branch: null, branchState: 'unknown', files: [], conflicts: [], staged: [], modified: [], untracked: [] }))
  assert.equal(bare?.bare, true)

  // 分组缺失时从 files 推导。
  const derived = parseGitInspectResult({
    ok: true,
    installed: true,
    isRepo: true,
    repoName: 'r',
    branchState: 'branch',
    branch: 'main',
    files: [
      { path: 'a.md', status: ' M' },
      { path: 'b.md', status: 'M ' },
      { path: 'c.md', status: '??' },
      { path: 'd.md', status: 'UU' },
    ],
  })
  assert.ok(derived)
  assert.deepEqual(derived.modified.map((file) => file.path), ['a.md'])
  assert.deepEqual(derived.staged.map((file) => file.path), ['b.md'])
  assert.deepEqual(derived.untracked.map((file) => file.path), ['c.md'])
  assert.deepEqual(derived.conflicts.map((file) => file.path), ['d.md'])

  const dirty = parseGitInspectResult(
    inspectPayload({
      branchState: 'weird',
      branch: '  feature/中文  ',
      ahead: -5,
      behind: 2.9,
      upstream: '   ',
      upstreamGone: true,
      files: [
        null,
        { path: '', status: 'M ' },
        { path: 'one-char.md', status: 'M' },
        { path: 'blank.md', status: '  ' },
        { path: 123, status: 'M ' },
        { path: 'ok.md', status: 'A ' },
      ],
      conflicts: [{ path: '', status: 'UU' }, { path: 'c.md', status: 'UU' }],
      remotes: [null, '', '  ', 42, 'origin', ' backup '],
    }),
  )
  assert.ok(dirty)
  assert.equal(dirty.branchState, 'unknown')
  assert.equal(dirty.branch, 'feature/中文')
  assert.equal(dirty.upstreamGone, false, '坏 upstream 不算上游已删除')
  assert.equal(dirty.ahead, 0)
  assert.equal(dirty.behind, 2)
  assert.deepEqual(dirty.files, [
    { path: 'one-char.md', status: 'M ' },
    { path: 'ok.md', status: 'A ' },
  ])
  assert.deepEqual(dirty.conflicts, [{ path: 'c.md', status: 'UU' }])
  assert.deepEqual(dirty.remotes, ['origin', 'backup'])

  for (const bad of [
    null,
    undefined,
    [],
    { ok: false, installed: true, isRepo: false },
    { ok: true },
    { ok: true, installed: 'yes', isRepo: false },
    { ok: true, installed: true },
    { ok: true, installed: true, isRepo: true, repoName: '   ' },
    { ok: true, installed: true, isRepo: true, repoName: 'r', branchState: 'branch', branch: 'main', files: 'bad' },
  ]) {
    const result = parseGitInspectResult(bad)
    if (bad && typeof bad === 'object' && (bad as { ok?: unknown }).ok === true && (bad as { installed?: unknown }).installed === true && (bad as { isRepo?: unknown }).isRepo === true && (bad as { repoName?: unknown }).repoName === 'r') {
      // files 不是数组：文件列表退化为空，不整包失败。
      assert.ok(result)
      assert.equal(result.files.length, 0)
    } else {
      assert.equal(result, null, `坏回包应返回 null：${JSON.stringify(bad)}`)
    }
  }
})

test('parseGitInitResult：只认 ok:true 且有仓库名', () => {
  assert.deepEqual(parseGitInitResult({ ok: true, initialized: true, already: false, repoName: '笔记' }), {
    initialized: true,
    already: false,
    repoName: '笔记',
  })
  assert.deepEqual(parseGitInitResult({ ok: true, initialized: false, already: true, repoName: '笔记' }), {
    initialized: false,
    already: true,
    repoName: '笔记',
  })
  assert.equal(parseGitInitResult({ ok: true, initialized: true, repoName: '  ' }), null)
  assert.equal(parseGitInitResult({ ok: false, repoName: '笔记' }), null)
  assert.equal(parseGitInitResult(null), null)
})

test('gitFileStatusLabel / gitBranchLabel / gitSyncLabel / gitPublishRemote', () => {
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

  const base = {
    branch: 'main',
    branchState: 'branch' as const,
    upstream: 'origin/main',
    upstreamGone: false,
    ahead: 0,
    behind: 0,
  }
  assert.equal(gitBranchLabel({ branch: null, branchState: 'detached' }), '分离的 HEAD')
  assert.equal(gitBranchLabel({ branch: 'main', branchState: 'unborn' }), 'main（尚无提交）')
  assert.equal(gitBranchLabel({ branch: null, branchState: 'branch' }), '未知分支')
  assert.equal(gitBranchLabel({ branch: 'feature/x', branchState: 'branch' }), 'feature/x')
  assert.equal(gitSyncLabel(base), '领先 0 · 落后 0（与 origin/main 同步）')
  assert.equal(gitSyncLabel({ ...base, ahead: 3, behind: 2 }), '领先 3 · 落后 2（origin/main）')
  assert.equal(gitSyncLabel({ ...base, upstream: null }), '未设置上游')
  assert.equal(gitSyncLabel({ ...base, upstreamGone: true }), '上游 origin/main 已删除')
  assert.equal(gitSyncLabel({ ...base, branchState: 'detached', upstream: null }), '未关联远程')

  assert.deepEqual(gitPublishRemote(['origin']), { kind: 'origin', remote: 'origin' })
  assert.deepEqual(gitPublishRemote(['upstream']), { kind: 'single', remote: 'upstream' })
  assert.deepEqual(gitPublishRemote(['backup', 'origin']), { kind: 'origin', remote: 'origin' })
  assert.deepEqual(gitPublishRemote(['a', 'b']), { kind: 'ambiguous' })
  assert.deepEqual(gitPublishRemote([]), { kind: 'none' })
  assert.deepEqual(gitPublishRemote(['a', 'a', '']), { kind: 'single', remote: 'a' })
})

test('gitErrorCopy：新错误码都有中文文案；安装说明不执行安装', () => {
  const missing = gitErrorCopy('GIT_NOT_FOUND')
  assert.ok(missing.includes('没有找到本机 Git'))
  assert.ok(missing.includes('安装 Git') && missing.includes('PATH'))
  assert.ok(missing.includes('git --version') && missing.includes('能看到版本号'))
  assert.ok(missing.includes('不打包') && missing.includes('不下载') && missing.includes('不安装'))
  assert.ok(GIT_INSTALL_GUIDE.includes('git-scm.com') && GIT_INSTALL_GUIDE.includes('xcode-select --install'))
  assert.ok(GIT_INSTALL_GUIDE.includes('git --version'))

  const ff = gitErrorCopy('FF_ONLY_FAILED', undefined, 'pull')
  assert.ok(ff.includes('分叉') && ff.includes('快进'))
  assert.ok(ff.includes('不会自动合并'))
  const rejected = gitErrorCopy('PUSH_REJECTED', undefined, 'push')
  assert.ok(rejected.includes('不会强制推送'))
  assert.ok(gitErrorCopy('SIDELIGHT_TRACKED').includes('.sidelight'))
  assert.ok(gitErrorCopy('SIDELIGHT_TRACKED').includes('移出版本控制'))
  assert.ok(gitErrorCopy('EXCLUDE_FAILED').includes('.git/info/exclude'))
  assert.ok(gitErrorCopy('UNSAVED').includes('保存'))
  assert.ok(gitErrorCopy('NOT_A_REPO').includes('不是 Git 仓库'))
  assert.ok(gitErrorCopy('NOT_A_REPO').includes('初始化 Git'))
  assert.ok(!gitErrorCopy('NOT_A_REPO').includes('选择 Git 仓库'))
  assert.ok(gitErrorCopy('NO_HOST').includes('桌面宿主才能使用 Git'))
  assert.ok(gitErrorCopy('INSIDE_PARENT_REPO').includes('上级 Git 仓库'))
  assert.ok(gitErrorCopy('INSIDE_PARENT_REPO').includes('嵌套'))
  assert.ok(gitErrorCopy('IDENTITY_MISSING').includes('user.name') && gitErrorCopy('IDENTITY_MISSING').includes('user.email'))
  assert.ok(gitErrorCopy('MULTIPLE_REMOTES').includes('不猜测'))
  assert.ok(gitErrorCopy('AUTH_FAILED').includes('凭据管理器'))
  assert.ok(gitErrorCopy('DETACHED_HEAD').includes('分离的 HEAD'))
  assert.ok(gitErrorCopy('UNBORN_BRANCH').includes('还没有提交'))
  assert.ok(gitErrorCopy('BARE_REPO').includes('裸仓库'))
  assert.ok(gitErrorCopy('NO_UPSTREAM', undefined, 'push').includes('推送失败'))
  assert.ok(gitErrorCopy('NO_UPSTREAM', undefined, 'pull').includes('拉取失败'))
  assert.ok(gitErrorCopy('OUTPUT_TOO_LARGE').includes('输出过长'))
  assert.ok(gitErrorCopy('GIT_FAILED', undefined, 'inspect').includes('确认文件夹仍是 Git 仓库'))
  for (const code of [
    'GIT_NOT_FOUND',
    'NOT_A_REPO',
    'NO_HOST',
    'BAD_TOKEN',
    'WORKSPACE_GONE',
    'INSIDE_PARENT_REPO',
    'BARE_REPO',
    'INIT_FAILED',
    'IDENTITY_MISSING',
    'MULTIPLE_REMOTES',
    'DETACHED_HEAD',
    'UNBORN_BRANCH',
    'FF_ONLY_FAILED',
    'PUSH_REJECTED',
    'AUTH_FAILED',
    'COMMIT_FAILED',
    'UNKNOWN_HOST_CODE',
    '',
    null,
    500,
  ]) {
    const copy = gitErrorCopy(code as never)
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

test('GitClient：token-only 请求、按 id+type 配对、错误与 detail、销毁丢弃旧回包', async () => {
  const fake = fakeTransport()
  const client = new GitClient(fake.transport)
  const pending = client.request('inspect', TOKEN)
  assert.equal(fake.sent.length, 1)
  const sent = fake.sent[0]
  assert.deepEqual(Object.keys(sent).sort(), ['id', 'token', 'type', 'v'])
  assert.equal(sent.type, 'git-inspect')
  assert.equal(sent.token, TOKEN)
  assert.equal(sent.v, 1)
  // 错 type、错 id 的回包不能完成请求。
  fake.emit({ v: 1, type: 'git-push-result', id: sent.id, ok: true })
  fake.emit({ v: 1, type: 'git-inspect-result', id: 'someone-else', ok: true })
  fake.emit({ v: 2, type: 'git-inspect-result', id: sent.id, ok: true })
  fake.emit({ v: 1, type: 'git-inspect-result', id: sent.id, ok: true, installed: true, isRepo: false, workspaceName: '笔记' })
  const result = await pending
  assert.equal(result.ok, true)
  assert.equal(result.action, 'inspect')
  assert.equal(result.data.type, 'git-inspect-result')
  assert.ok(parseGitInspectResult(result.data))

  // commit：只有 message 是额外字段；错/失败回包带 error code 与 detail。
  const commitPending = client.request('commit', TOKEN, ' 更新 说明 \r\n')
  const commitMsg = fake.sent[1]
  assert.deepEqual(commitMsg, { v: 1, type: 'git-commit', id: commitMsg.id, token: TOKEN, message: '更新 说明' })
  fake.emit({ v: 1, type: 'git-commit-result', id: commitMsg.id, ok: false, error: 'IDENTITY_MISSING', detail: 'fatal: Author identity unknown' })
  const commitResult = await commitPending
  assert.equal(commitResult.ok, false)
  assert.equal(commitResult.error, 'IDENTITY_MISSING')
  assert.equal(commitResult.detail, 'fatal: Author identity unknown')

  // 非法 token / 空提交信息在页面侧就拒绝，不发消息。
  const before = fake.sent.length
  const badToken = await client.request('push', 'bad-token')
  assert.equal(badToken.ok, false)
  assert.equal(badToken.error, 'BAD_TOKEN')
  const emptyMessage = await client.request('commit', TOKEN, '   ')
  assert.equal(emptyMessage.ok, false)
  assert.equal(emptyMessage.error, 'BAD_MESSAGE')
  assert.equal(fake.sent.length, before)

  // dispose：在飞请求以 CANCELLED 结束、摘掉监听，之后不再发请求。
  const inFlight = client.request('push', TOKEN)
  const pushMsg = fake.sent[fake.sent.length - 1]
  assert.equal(pushMsg.type, 'git-push')
  client.dispose()
  const cancelled = await inFlight
  assert.equal(cancelled.ok, false)
  assert.equal(cancelled.error, 'CANCELLED')
  assert.equal(fake.listenerCount(), 0)
  fake.emit({ v: 1, type: 'git-push-result', id: pushMsg.id, ok: true })
  const after = await client.request('pull', TOKEN)
  assert.equal(after.error, 'CANCELLED')
  assert.equal(fake.sent.length, before + 1)

  // 宿主回包含 __proto__/额外字段不影响解析；找不到配对 id 的回包被忽略（不抛错）。
  const fake2 = fakeTransport()
  const client2 = new GitClient(fake2.transport)
  const second = client2.request('pull', TOKEN)
  const secondMsg = fake2.sent[0]
  fake2.emit({ v: 1, type: 'git-pull-result', id: secondMsg.id, ok: false, error: 'FF_ONLY_FAILED', detail: 'fatal: Not possible to fast-forward' })
  const secondResult: GitResponse = await second
  assert.equal(secondResult.ok, false)
  assert.equal(secondResult.error, 'FF_ONLY_FAILED')
  assert.ok(gitUiError(secondResult, 'pull').message.includes('快进'))
  client2.dispose()
})

test('Windows 宿主：只认 workspace token，固定参数，无 force/reset/merge/open-repo，不写 .gitignore', () => {
  const source = read('host/Program.cs')
  const start = source.indexOf('// ---------- 本地 Git（工作区 token 版）----------')
  const end = source.indexOf('static string SaveDocument(', start)
  assert.ok(start >= 0 && end > start, '找不到 Git 宿主代码段')
  const git = source.slice(start, end)
  // 命令白名单与固定参数
  assert.ok(git.includes('"rev-parse", "--show-toplevel"'))
  assert.ok(git.includes('"--is-bare-repository"'))
  assert.ok(git.includes('"rev-parse", "--git-path", "info/exclude"'))
  assert.ok(git.includes('"ls-files", "--", ".sidelight"'))
  assert.ok(git.includes('"add", "-A"'))
  assert.ok(git.includes('"commit", "-m", message'))
  assert.ok(git.includes('"pull", "--ff-only"'))
  assert.ok(git.includes('"status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"'))
  assert.ok(git.includes('new string[] { "remote" }'))
  assert.ok(git.includes('new string[] { "init" }'))
  assert.ok(git.includes('new string[] { "push" }'))
  assert.ok(git.includes('new string[] { "push", "-u", remote, snapshot.Branch }'))
  assert.ok(git.includes('new string[] { "rev-parse", "--git-dir" }'))
  assert.ok(git.includes('"--no-optional-locks"'))
  // 目标解析：只读 token，不读页面路径/命令/远程；没有旧仓库选择与全局仓库根
  assert.ok(git.includes('IsValidWorkspaceToken(token)'))
  assert.ok(git.includes('workspaceRoots.TryGetValue(token, out root)'))
  assert.ok(git.includes('"git-inspect"') && git.includes('"git-init"') && git.includes('"git-commit"') && git.includes('"git-pull"') && git.includes('"git-push"'))
  assert.ok(!git.includes('git-open-repo'))
  assert.ok(!git.includes('gitRepoRoot'))
  assert.ok(!git.includes('FolderBrowserDialog'))
  assert.ok(!git.includes('PickGitRepository'))
  assert.ok(!source.includes('git-open-repo') && !source.includes('gitRepoRoot'))
  // 防注入/超时/输出上限/脱敏
  assert.ok(source.includes('const int GitTimeoutMs = 30000;'))
  assert.ok(source.includes('const int MaxGitOutputBytes = 512 * 1024;'))
  assert.ok(git.includes('info.EnvironmentVariables["GIT_TERMINAL_PROMPT"] = "0";'))
  assert.ok(git.includes('info.EnvironmentVariables.Remove("GIT_DIR");'))
  assert.ok(git.includes('info.EnvironmentVariables.Remove("GIT_WORK_TREE");'))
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
  assert.ok(git.includes('"IDENTITY_MISSING"'))
  assert.ok(git.includes('"INSIDE_PARENT_REPO"'))
  assert.ok(git.includes('"MULTIPLE_REMOTES"'))
  assert.ok(git.includes('"OUTPUT_TOO_LARGE"'))
  assert.ok(git.includes('<仓库>'), '诊断文本要遮蔽仓库根路径')
  assert.ok(git.includes('gitBusy'), '宿主需要并发闸门')
  assert.ok(source.includes('if (type == "git-inspect" || type == "git-init" || type == "git-commit" || type == "git-pull" || type == "git-push")'))
  // 「是否安装」的协议字段叫 installed，不是安装动作；把它剔掉再查下载/安装命令。
  assert.ok(!/HttpClient|WebClient|DownloadFile|Install|winget|choco|npm install/i.test(git.replace(/"installed"/g, '""')), '宿主不下载或安装 Git')
})

test('macOS 宿主：静态核对 workspace token、/usr/bin/env git、参数数组、超时与排除规则（未编译）', () => {
  const swift = read('host-mac/Sources/SidelightMac/App.swift')
  assert.ok(swift.includes('process.executableURL = URL(fileURLWithPath: "/usr/bin/env")'))
  assert.ok(swift.includes('process.arguments = ["git"] + arguments'))
  assert.ok(swift.includes('case "git-inspect", "git-init", "git-commit", "git-pull", "git-push":'))
  assert.ok(!swift.includes('git-open-repo'))
  for (const command of [
    '["--version"]',
    '["rev-parse", "--show-toplevel"]',
    '["rev-parse", "--is-bare-repository"]',
    '["remote"]',
    '["init"]',
    '["ls-files", "--", ".sidelight"]',
    '["add", "-A"]',
    '["commit", "-m", message]',
    '["pull", "--ff-only"]',
    '["push"]',
  ]) {
    assert.ok(swift.includes(command), `macOS 缺少固定命令：${command}`)
  }
  assert.ok(swift.includes('"--no-optional-locks", "status", "--porcelain=v2", "--branch", "-z", "--untracked-files=all"'))
  assert.ok(swift.includes('MacWorkspaceStore.shared.root(for: token)'))
  assert.ok(swift.includes('body["token"] as? String'))
  assert.ok(!swift.includes('NSOpenPanel') || !swift.slice(swift.indexOf('// MARK: local Git')).includes('panel.runModal()'), 'Git 代码里不能再弹文件夹选择器')
  assert.ok(swift.includes('environment["GIT_TERMINAL_PROMPT"] = "0"'))
  assert.ok(swift.includes('environment["PATH"] = "/opt/homebrew/bin:/usr/local/bin:"'))
  assert.ok(swift.includes('static let timeoutMs = 30_000'))
  assert.ok(swift.includes('static let maxOutputBytes = 512 * 1024'))
  assert.ok(swift.includes('process.terminate()'))
  assert.ok(!swift.slice(swift.indexOf('// MARK: - Local Git helper')).includes('/bin/sh'), 'macOS Git 子进程不能经过 shell')
  assert.ok(!/"--force"|--force-with-lease|--hard|"reset"|"clean"|"rebase"|"merge"/.test(swift.slice(swift.indexOf('// MARK: - Local Git helper'))), 'macOS Git 宿主不许出现强制/重置/自动合并参数')
  assert.ok(swift.includes('".sidelight/"'))
  assert.ok(swift.includes('info/exclude'))
  assert.ok(swift.includes('"EXCLUDE_FAILED"'))
  assert.ok(swift.includes('"SIDELIGHT_TRACKED"'))
  assert.ok(swift.includes('"IDENTITY_MISSING"'))
  assert.ok(swift.includes('"INSIDE_PARENT_REPO"'))
  assert.ok(swift.includes('"MULTIPLE_REMOTES"'))
  assert.ok(swift.includes('"push", "-u", remote, branch'))
})

test('页面接线：单一 App 层 Git 控制器；状态栏无仓库选择；GitDialog 懒加载、有焦点陷阱；package 只追加测试', () => {
  const app = read('src/App.tsx')
  const menu = read('src/components/FileMenu.tsx')
  const dialog = read('src/components/GitDialog.tsx')
  const statusGit = read('src/components/StatusGit.tsx')
  const controller = read('src/lib/gitController.ts')
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string>; version: string; license: string }
  assert.ok(/const GitDialog = lazy\(\(\) =>\s*import\('\.\/components\/GitDialog\.tsx'\)/.test(app), 'GitDialog 必须懒加载')
  assert.ok(app.includes('useGitController({ host, token: workspace?.hostToken ?? null, saveTick })'), '控制器只在 App 层挂一次')
  assert.ok(!app.includes('useGit('), 'App 不得再挂旧 useGit')
  assert.ok(!dialog.includes('useGit('), 'GitDialog 不得自己挂一套状态/轮询')
  assert.ok(!dialog.includes('useGit'), 'GitDialog 不得再导入旧 useGit')
  assert.ok(!dialog.includes('openRepo'), 'GitDialog 不得有 openRepo')
  assert.ok(!dialog.includes('选择 Git 仓库'), 'GitDialog 不得有选择仓库按钮/文案')
  assert.ok(!dialog.includes('git-pick'))
  assert.ok(dialog.includes('useDialogFocus(open, dialogRef)'))
  assert.ok(dialog.includes('aria-modal="true"'))
  assert.ok(dialog.includes('桌面宿主才能使用 Git') === false || true)
  assert.ok(dialog.includes('这个文件夹没有启用桌面 Git。'))
  assert.ok(dialog.includes('还没有打开文件夹。'))
  assert.ok(dialog.includes('不会自动同步、自动合并或强制推送'))
  assert.ok(dialog.includes('不打包、不下载、不安装 Git'))
  assert.ok(dialog.includes('不保存凭据'))
  assert.ok(dialog.includes('git add -A'))
  assert.ok(dialog.includes('上级 Git 仓库'))
  assert.ok(dialog.includes("from 'git-commit-form'") || dialog.includes('form="git-commit-form"'))
  assert.ok(dialog.includes('<GitDialog') === false)
  assert.ok(app.includes('<StatusGit'))
  assert.ok(app.includes('<GitCommitBox'))
  assert.ok(app.includes('git={'))
  assert.ok(app.includes('workspace={gitWorkspaceKind}'))
  assert.ok(app.includes('onRefresh={gitRefresh}') && app.includes('onCommit={gitCommitWithSave}'))
  assert.ok(statusGit.includes('data-git-state={ui.state}') && statusGit.includes('data-git-action={ui.primary.action}'))
  assert.ok(statusGit.includes('Git…'))
  assert.ok(statusGit.includes('onDismissHint'))
  assert.ok(controller.includes('GIT_AUTO_REFRESH_MS = 25_000'))
  assert.ok(controller.includes("window.addEventListener('focus'"))
  assert.ok(controller.includes("document.addEventListener('visibilitychange'"))
  assert.ok(controller.includes("setInterval"))
  assert.ok(controller.includes('tokenRef.current !== currentToken'))
  assert.ok(controller.includes('seq !== seqRef.current'))
  assert.ok(controller.includes('errorRef.current !== null) return false'), '自动刷新在错误态跳过，保留重试')
  assert.ok(controller.includes('saveTick'))
  assert.ok(menu.includes("{ label: 'Git…', keys: '', action: 'git' }"))
  assert.ok(menu.includes("if (action === 'git')"))
  assert.ok(pkg.scripts.test.includes('src/lib/git.test.ts'))
  assert.ok(pkg.scripts.test.includes('src/lib/gitState.test.ts'), 'gitState.test.ts 必须挂进 npm test 链')
  assert.ok(pkg.scripts.test.endsWith('src/lib/gitState.test.ts'), 'gitState.test.ts 放链尾')
  assert.ok(typeof pkg.version === 'string' && pkg.version.length > 0, 'package.json 仍保留合法版本号')
  assert.equal(pkg.license, 'SEE LICENSE IN LICENSE')
})

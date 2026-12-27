import assert from 'node:assert/strict'
import test from 'node:test'

import type { GitInspect, GitUiError } from './git.ts'
import { deriveGitUi, type GitUiInput, type GitUiStateName } from './gitState.ts'

const FILE = { path: 'note.md', status: ' M' }

function status(overrides: Partial<GitInspect> = {}): GitInspect {
  return {
    installed: true,
    isRepo: true,
    workspaceName: '笔记',
    repoName: '笔记',
    insideParent: false,
    bare: false,
    branch: 'main',
    branchState: 'branch',
    upstream: 'origin/main',
    upstreamGone: false,
    ahead: 0,
    behind: 0,
    merging: false,
    rebasing: false,
    cherryPicking: false,
    files: [],
    conflicts: [],
    staged: [],
    modified: [],
    untracked: [],
    remotes: ['origin'],
    ...overrides,
  }
}

function input(overrides: Partial<GitUiInput> = {}): GitUiInput {
  return {
    workspace: 'host',
    status: status(),
    busy: null,
    error: null,
    unsaved: false,
    saving: false,
    checked: true,
    ...overrides,
  }
}

function expectState(value: GitUiInput, state: GitUiStateName): ReturnType<typeof deriveGitUi> {
  const ui = deriveGitUi(value)
  assert.equal(ui.state, state, `期望状态 ${state}，实际 ${ui.state}（${ui.label}）`)
  return ui
}

test('未打开文件夹：状态栏不显示 Git；旧 FSA 工作区：一次性「重新打开文件夹以启用 Git」提示', () => {
  const hidden = expectState(input({ workspace: 'none' }), 'hidden')
  assert.equal(hidden.visible, false)
  assert.equal(hidden.label, '')
  assert.equal(hidden.primary.disabled, true)

  const fsa = expectState(input({ workspace: 'fsa', status: null, checked: false }), 'missing-token')
  assert.equal(fsa.visible, true)
  assert.equal(fsa.label, '重新打开文件夹以启用 Git')
  assert.equal(fsa.primary.action, 'reopen')
  assert.equal(fsa.primary.disabled, false)
  assert.equal(fsa.dismissible, true)
  assert.equal(fsa.tone, 'info')
  // 旧 FSA 没有 hostToken：即使没有 status、也不是检查中；不显示「检查中」也不显示仓库选择。
  assert.equal(fsa.primary.label.includes('选择'), false)
})

test('检查中 / 没有刷新结果 / inspect 失败：检查中禁用；失败→重试；有旧状态时保留旧状态并标记陈旧', () => {
  const initial = expectState(input({ status: null, checked: false }), 'checking')
  assert.equal(initial.primary.disabled, true)
  assert.equal(initial.refreshing, true)
  assert.equal(initial.label, '正在检查 Git…')

  const busyChecking = expectState(input({ status: null, checked: false, busy: 'inspect' }), 'checking')
  assert.equal(busyChecking.primary.disabled, true)

  const noResult = expectState(input({ status: null, checked: true }), 'inspect-failed')
  assert.equal(noResult.primary.action, 'retry')
  assert.equal(noResult.primary.label, '重试')
  assert.equal(noResult.retry, 'inspect')
  assert.equal(noResult.tone, 'error')

  const error: GitUiError = { code: 'GIT_FAILED', message: '读取 Git 状态失败。', action: 'inspect' }
  const failed = expectState(input({ status: null, checked: true, error }), 'inspect-failed')
  assert.equal(failed.primary.action, 'retry')
  assert.equal(failed.retry, 'inspect')
  assert.equal(failed.hint, error.message)

  // 刷新失败保留旧状态：主按钮仍是旧状态的动作，只标记 stale，不把「领先」清成未知。
  const stale = expectState(input({ status: status({ ahead: 2 }), error }), 'ahead')
  assert.equal(stale.stale, true)
  assert.equal(stale.primary.action, 'push')
  assert.equal(stale.primary.label, '推送 2')
  assert.equal(stale.label, '领先 2')
  assert.equal(stale.error?.code, 'GIT_FAILED')
})

test('未找到 Git → 安装说明；非仓库 → 初始化 Git', () => {
  const missing = expectState(input({ status: status({ installed: false, isRepo: false }) }), 'not-installed')
  assert.equal(missing.label, '未找到 Git')
  assert.deepEqual(missing.primary, { action: 'install', label: '安装说明', disabled: false })
  assert.equal(missing.tone, 'error')

  const plain = expectState(input({ status: status({ isRepo: false, repoName: null }) }), 'not-repo')
  assert.equal(plain.label, '不是 Git 仓库')
  assert.deepEqual(plain.primary, { action: 'init', label: '初始化 Git', disabled: false })
  assert.equal(plain.tone, 'info')
  assert.ok(plain.hint?.includes('不会自动提交'))
})

test('上级仓库 / 裸仓库 → 查看；不提供初始化或提交', () => {
  const parent = expectState(input({ status: status({ insideParent: true, repoName: '外层仓库', files: [FILE] }) }), 'inside-parent')
  assert.equal(parent.label, '位于上级仓库')
  assert.equal(parent.primary.action, 'view')
  assert.equal(parent.primary.label, '查看')
  assert.equal(parent.primary.disabled, false)
  assert.equal(parent.tone, 'warn')
  assert.ok(parent.hint?.includes('外层仓库'))
  assert.ok(parent.hint?.includes('不会在这里初始化嵌套仓库'))

  const bare = expectState(input({ status: status({ bare: true, branch: null, branchState: 'unknown' }) }), 'bare')
  assert.equal(bare.primary.action, 'view')
  assert.equal(bare.primary.disabled, false)
  assert.equal(bare.tone, 'warn')
})

test('合并 / 变基 / 拣选 / 冲突 → 查看且禁用（不自动解决）；变基 > 合并 > 拣选 > 冲突', () => {
  const conflict = { path: 'a.md', status: 'UU' }
  const merging = expectState(
    input({ status: status({ merging: true, conflicts: [conflict], files: [conflict] }), unsaved: true }),
    'merge',
  )
  assert.equal(merging.primary.action, 'view')
  assert.equal(merging.primary.label, '查看')
  assert.equal(merging.primary.disabled, true)
  assert.equal(merging.tone, 'error')
  assert.ok(merging.label.includes('正在合并') && merging.label.includes('有冲突'))

  const rebasing = expectState(
    input({ status: status({ rebasing: true, merging: true, conflicts: [conflict] }) }),
    'rebase',
  )
  assert.equal(rebasing.primary.disabled, true)
  assert.equal(rebasing.primary.action, 'view')

  const picking = expectState(input({ status: status({ cherryPicking: true, conflicts: [conflict] }) }), 'cherry-pick')
  assert.equal(picking.primary.disabled, true)

  const onlyConflict = expectState(
    input({ status: status({ conflicts: [conflict], files: [conflict] }) }),
    'conflict',
  )
  assert.equal(onlyConflict.primary.action, 'view')
  assert.equal(onlyConflict.primary.disabled, true)
  assert.equal(onlyConflict.label, '有合并冲突')
  assert.equal(onlyConflict.tone, 'error')

  // 合并中但还没有冲突：同样只读禁用，色调 warn。
  const cleanMerge = expectState(input({ status: status({ merging: true }) }), 'merge')
  assert.equal(cleanMerge.primary.disabled, true)
  assert.equal(cleanMerge.label, '正在合并')
  assert.equal(cleanMerge.tone, 'warn')
})

test(' detached HEAD → 查看；不显示提交/推送', () => {
  const detached = expectState(
    input({ status: status({ branch: null, branchState: 'detached', upstream: null, files: [FILE] }), unsaved: true }),
    'detached',
  )
  assert.equal(detached.label, '分离的 HEAD')
  assert.equal(detached.primary.action, 'view')
  assert.equal(detached.primary.label, '查看')
  assert.equal(detached.primary.disabled, false)
  assert.equal(detached.tone, 'warn')
  assert.ok(detached.hint?.includes('分支'))
})

test('有未保存改动且仓库干净 → 保存并提交；脏文件 → 提交 N；脏文件优先于未保存', () => {
  const unsaved = expectState(input({ unsaved: true }), 'unsaved-clean')
  assert.equal(unsaved.label, '文档有未保存改动')
  assert.deepEqual(unsaved.primary, { action: 'save-and-commit', label: '保存并提交', disabled: false })
  assert.equal(unsaved.changed, 0)

  const saving = expectState(input({ saving: true }), 'unsaved-clean')
  assert.equal(saving.primary.action, 'save-and-commit')

  const dirty = expectState(input({ status: status({ files: [FILE, { path: 'b.md', status: '??' }, { path: 'c.md', status: 'A ' }] }) }), 'dirty')
  assert.equal(dirty.label, '有未提交的改动')
  assert.deepEqual(dirty.primary, { action: 'commit', label: '提交 3', disabled: false })
  assert.equal(dirty.changed, 3)
  assert.equal(dirty.tone, 'warn')

  // 计划顺序：仓库已经脏时主按钮是「提交 N」，不是「保存并提交」；提交框仍会先保存。
  const both = expectState(input({ status: status({ files: [FILE] }), unsaved: true }), 'dirty')
  assert.equal(both.primary.action, 'commit')
  assert.equal(both.primary.label, '提交 1')
  assert.ok(both.hint?.includes('先保存'))
})

test('干净 ahead → 推送 N；behind → 拉取 N；同时 ahead/behind → 查看（分叉，拉推禁用）；同步 → 刷新', () => {
  const ahead = expectState(input({ status: status({ ahead: 2 }) }), 'ahead')
  assert.equal(ahead.label, '领先 2')
  assert.deepEqual(ahead.primary, { action: 'push', label: '推送 2', disabled: false })
  assert.equal(ahead.tone, 'info')

  const behind = expectState(input({ status: status({ behind: 3 }) }), 'behind')
  assert.equal(behind.label, '落后 3')
  assert.deepEqual(behind.primary, { action: 'pull', label: '拉取 3', disabled: false })
  assert.equal(behind.tone, 'warn')

  const diverged = expectState(input({ status: status({ ahead: 2, behind: 1 }) }), 'diverged')
  assert.equal(diverged.label, '分叉 · 领先 2 · 落后 1')
  assert.deepEqual(diverged.primary, { action: 'view', label: '查看', disabled: false })
  assert.equal(diverged.tone, 'warn')
  assert.ok(diverged.hint?.includes('拉取和推送已停用'))
  // 分叉必须在 ahead/behind 之前判断，不能命中「推送」或「拉取」。
  assert.notEqual(diverged.primary.action, 'push')
  assert.notEqual(diverged.primary.action, 'pull')

  const synced = expectState(input(), 'synced')
  assert.equal(synced.label, '已同步')
  assert.deepEqual(synced.primary, { action: 'refresh', label: '刷新', disabled: false })
  assert.equal(synced.tone, 'ok')
})

test('无 upstream：有 origin 或多远程里有 origin / 唯一远程 → 发布分支；无远程 → 未配置远程；多远程无 origin → 未设置上游', () => {
  const origin = expectState(input({ status: status({ upstream: null, remotes: ['origin'] }) }), 'no-upstream-publish')
  assert.equal(origin.label, '分支尚未发布')
  assert.deepEqual(origin.primary, { action: 'publish', label: '发布分支', disabled: false })
  assert.ok(origin.hint?.includes('origin'))
  assert.equal(origin.tone, 'info')

  const single = expectState(input({ status: status({ upstream: null, remotes: ['upstream'] }) }), 'no-upstream-publish')
  assert.equal(single.primary.action, 'publish')
  assert.ok(single.hint?.includes('upstream'))

  const originAmongMany = expectState(input({ status: status({ upstream: null, remotes: ['backup', 'origin'] }) }), 'no-upstream-publish')
  assert.ok(originAmongMany.hint?.includes('origin'))

  const none = expectState(input({ status: status({ upstream: null, remotes: [] }) }), 'no-remote')
  assert.equal(none.label, '未配置远程')
  assert.equal(none.primary.action, 'view')
  assert.equal(none.primary.label, '查看')
  assert.equal(none.tone, 'warn')
  assert.notEqual(none.primary.action, 'publish')

  const ambiguous = expectState(input({ status: status({ upstream: null, remotes: ['a', 'b'] }) }), 'no-upstream-ambiguous')
  assert.equal(ambiguous.label, '未设置上游')
  assert.equal(ambiguous.primary.action, 'view')
  assert.equal(ambiguous.primary.disabled, false)
  assert.equal(ambiguous.tone, 'warn')
  assert.ok(ambiguous.hint?.includes('不会猜测'))
})

test('上游已删除 → 发布分支；已初始化无提交无改动 → 已初始化 · 无提交（刷新）', () => {
  const gone = expectState(input({ status: status({ upstream: 'origin/main', upstreamGone: true }) }), 'upstream-gone-publish')
  assert.equal(gone.label, '上游已删除')
  assert.deepEqual(gone.primary, { action: 'publish', label: '发布分支', disabled: false })
  assert.equal(gone.tone, 'warn')

  const emptyRepo = status({ branch: 'main', branchState: 'unborn', upstream: null, ahead: 0, behind: 0, remotes: [] })
  const unborn = expectState(input({ status: emptyRepo }), 'unborn-clean')
  assert.equal(unborn.label, '已初始化 · 无提交')
  assert.deepEqual(unborn.primary, { action: 'refresh', label: '刷新', disabled: false })
  assert.equal(unborn.tone, 'muted')

  // 未出生但已有改动 → 提交 N；未出生 + 未保存文档 → 保存并提交。
  const unbornDirty = expectState(input({ status: status({ branchState: 'unborn', upstream: null, files: [FILE] }) }), 'dirty')
  assert.equal(unbornDirty.primary.label, '提交 1')
  const unbornUnsaved = expectState(input({ status: status({ branchState: 'unborn', upstream: null }), unsaved: true }), 'unsaved-clean')
  assert.equal(unbornUnsaved.primary.action, 'save-and-commit')
})

test('busy 禁用：写操作显示进行中的标签且主按钮禁用；手动刷新保留旧状态只禁用、不显示「重试」', () => {
  const commitBusy = expectState(input({ busy: 'commit', status: status({ files: [FILE] }) }), 'busy')
  assert.equal(commitBusy.label, '正在提交…')
  assert.equal(commitBusy.primary.disabled, true)
  assert.equal(commitBusy.primary.label, '提交中…')
  assert.equal(commitBusy.tone, 'info')

  const initBusy = expectState(input({ busy: 'init', status: status({ isRepo: false, repoName: null }) }), 'busy')
  assert.equal(initBusy.label, '正在初始化 Git…')
  assert.equal(initBusy.primary.disabled, true)
  assert.equal(initBusy.primary.label, '初始化中…')

  const pullBusy = expectState(input({ busy: 'pull', status: status({ behind: 2 }) }), 'busy')
  assert.equal(pullBusy.label, '正在拉取…')
  assert.equal(pullBusy.primary.disabled, true)

  const pushBusy = expectState(input({ busy: 'push', status: status({ ahead: 1 }) }), 'busy')
  assert.equal(pushBusy.label, '正在推送…')
  assert.equal(pushBusy.primary.disabled, true)

  // 手动刷新/自动刷新：保留旧状态，主按钮文字和动作不变，只禁用 + refreshing。
  const refreshing = expectState(input({ busy: 'inspect', status: status({ ahead: 2 }) }), 'ahead')
  assert.equal(refreshing.label, '领先 2')
  assert.equal(refreshing.primary.label, '推送 2')
  assert.equal(refreshing.primary.action, 'push')
  assert.equal(refreshing.primary.disabled, true)
  assert.equal(refreshing.refreshing, true)

  const syncedRefreshing = expectState(input({ busy: 'inspect' }), 'synced')
  assert.equal(syncedRefreshing.label, '已同步')
  assert.equal(syncedRefreshing.primary.disabled, true)
  assert.equal(syncedRefreshing.refreshing, true)

  // busy 优先于失败状态（一次只跑一个操作；旧错误不会盖住进行中的提示）。
  const busyBeatsError = expectState(
    input({ busy: 'commit', error: { code: 'COMMIT_FAILED', message: '提交失败', action: 'commit' }, status: status({ files: [FILE] }) }),
    'busy',
  )
  assert.equal(busyBeatsError.primary.disabled, true)
})

test('失败 → 重试：初始化/提交/拉取/推送失败都保留失败动作；失败优先于旧状态直到重试或手动刷新', () => {
  const cases: Array<[GitUiError['action'], GitUiStateName, string, string]> = [
    ['init', 'not-repo', '初始化失败', 'init'],
    ['commit', 'dirty', '提交失败', 'commit'],
    ['pull', 'behind', '拉取失败', 'pull'],
    ['push', 'ahead', '推送失败', 'push'],
  ]
  for (const [action, baseState, label, retry] of cases) {
    const baseStatus =
      baseState === 'not-repo'
        ? status({ isRepo: false, repoName: null })
        : baseState === 'dirty'
          ? status({ files: [FILE] })
          : baseState === 'behind'
            ? status({ behind: 2 })
            : status({ ahead: 2 })
    const error: GitUiError = { code: 'GIT_FAILED', message: '中文错误说明', detail: 'secret', action }
    const ui = expectState(input({ status: baseStatus, error }), 'failed')
    assert.equal(ui.label, label)
    assert.equal(ui.tone, 'error')
    assert.deepEqual(ui.primary, { action: 'retry', label: '重试', disabled: false })
    assert.equal(ui.retry, retry)
    assert.equal(ui.error?.message, '中文错误说明')
    assert.equal(ui.hint, '中文错误说明')
    // 失败状态必须真的盖过旧的工作区状态（否则初始化失败后还会显示「初始化 Git」）。
    assert.notEqual(ui.state, baseState)
  }

  const inspectError: GitUiError = { code: 'TIMEOUT', message: '超时', action: 'inspect' }
  const withOld = expectState(input({ status: status({ behind: 2 }), error: inspectError }), 'behind')
  assert.equal(withOld.primary.action, 'pull')
  assert.equal(withOld.stale, true)
  assert.notEqual(withOld.primary.label, '重试')
})

test('优先顺序：未找到 Git > 非仓库 > 上级仓库 > 合并/变基/冲突 > detached > 未保存 > 脏文件 > 分叉 > ahead/behind > 同步 > 上游/未出生', () => {
  // 未找到 Git 盖过一切。
  expectState(input({ status: status({ installed: false, isRepo: false, insideParent: true, merging: true }), unsaved: true }), 'not-installed')

  // 上级仓库盖过合并、detached、脏文件与未保存。
  expectState(
    input({ status: status({ insideParent: true, merging: true, conflicts: [FILE], branchState: 'detached', branch: null, files: [FILE] }), unsaved: true }),
    'inside-parent',
  )

  // 合并盖过 detached、脏文件与未保存。
  expectState(
    input({ status: status({ merging: true, conflicts: [FILE], branchState: 'detached', branch: null, files: [FILE] }), unsaved: true }),
    'merge',
  )

  // detached 盖过脏文件与未保存。
  expectState(input({ status: status({ branchState: 'detached', branch: null, files: [FILE] }), unsaved: true }), 'detached')

  // 未保存 + 仓库干净盖过 ahead/behind（计划顺序里「保存并提交」在 ahead/behind 之前）。
  expectState(input({ status: status({ ahead: 2, behind: 1 }), unsaved: true }), 'unsaved-clean')

  // 脏文件盖过 ahead/behind/无 upstream/无远程。
  expectState(input({ status: status({ ahead: 3, behind: 2, upstream: null, remotes: [], files: [FILE] }) }), 'dirty')

  // 无 upstream 时先看脏文件和未保存，再看是否能发布。
  expectState(input({ status: status({ upstream: null, remotes: [], files: [FILE] }) }), 'dirty')
  expectState(input({ status: status({ upstream: null, remotes: [] }), unsaved: true }), 'unsaved-clean')

  // 上游已删除优先于无 upstream 的 remote 判断；即使上游名字还在。
  expectState(input({ status: status({ upstream: 'origin/main', upstreamGone: true, remotes: [] }) }), 'upstream-gone-publish')

  // 已初始化无提交：只有干净且文档已保存时才显示；空目录 + 未保存文档仍是「保存并提交」。
  expectState(input({ status: status({ branchState: 'unborn', upstream: null }) }), 'unborn-clean')
})

test('所有状态名与主按钮文案覆盖计划表（防漏状态回归）', () => {
  const table: Array<[GitUiInput, GitUiStateName, string, string]> = [
    [input({ status: status({ installed: false, isRepo: false }) }), 'not-installed', '安装说明', 'install'],
    [input({ status: status({ isRepo: false, repoName: null }) }), 'not-repo', '初始化 Git', 'init'],
    [input({ status: status({ insideParent: true }) }), 'inside-parent', '查看', 'view'],
    [input({ status: status({ merging: true }) }), 'merge', '查看', 'view'],
    [input({ status: status({ branchState: 'detached', branch: null }) }), 'detached', '查看', 'view'],
    [input({ unsaved: true }), 'unsaved-clean', '保存并提交', 'save-and-commit'],
    [input({ status: status({ files: [FILE] }) }), 'dirty', '提交 1', 'commit'],
    [input({ status: status({ ahead: 2 }) }), 'ahead', '推送 2', 'push'],
    [input({ status: status({ behind: 2 }) }), 'behind', '拉取 2', 'pull'],
    [input({ status: status({ ahead: 1, behind: 1 }) }), 'diverged', '查看', 'view'],
    [input(), 'synced', '刷新', 'refresh'],
    [input({ status: status({ upstream: null, remotes: ['origin'] }) }), 'no-upstream-publish', '发布分支', 'publish'],
    [input({ status: status({ upstream: null, remotes: [] }) }), 'no-remote', '查看', 'view'],
    [input({ status: status({ upstream: null, remotes: ['a', 'b'] }) }), 'no-upstream-ambiguous', '查看', 'view'],
    [input({ status: status({ upstream: 'origin/main', upstreamGone: true }) }), 'upstream-gone-publish', '发布分支', 'publish'],
    [input({ status: status({ branchState: 'unborn', upstream: null }) }), 'unborn-clean', '刷新', 'refresh'],
  ]
  for (const [value, state, label, action] of table) {
    const ui = deriveGitUi(value)
    assert.equal(ui.state, state)
    assert.equal(ui.primary.label, label)
    assert.equal(ui.primary.action, action)
    assert.ok(ui.label.length > 0)
    assert.ok(['ok', 'warn', 'error', 'info', 'muted'].includes(ui.tone))
  }
  // 禁用状态单独核对：合并/变基/冲突 的主按钮禁用；detached 与分叉的「查看」可用。
  assert.equal(deriveGitUi(input({ status: status({ cherryPicking: true }) })).primary.disabled, true)
  assert.equal(deriveGitUi(input({ status: status({ conflicts: [FILE] }) })).primary.disabled, true)
  assert.equal(deriveGitUi(input({ status: status({ branchState: 'detached', branch: null }) })).primary.disabled, false)
  assert.equal(deriveGitUi(input({ status: status({ ahead: 1, behind: 1 }) })).primary.disabled, false)
})

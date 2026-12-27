import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

import type { HostTransport } from './hostBridge.ts'
import {
  hostError,
  isValidHostRelativePath,
  restoreLastHostWorkspace,
  touchHostWorkspace,
} from './hostWorkspace.ts'

type FakeReply = { error?: string; extra?: Record<string, unknown> }

/** 最小假宿主：按 workspace-*-result 协议回包并记录每条页面消息（JSON 往返后）。 */
function fakeHost(replyTo: (message: Record<string, unknown>) => FakeReply) {
  const received: Array<Record<string, unknown>> = []
  const listeners = new Set<(payload: unknown) => void>()
  const transport: HostTransport = {
    postMessage: (message) => {
      const wire = JSON.parse(JSON.stringify(message)) as Record<string, unknown>
      received.push(wire)
      queueMicrotask(() => {
        const result = replyTo(wire)
        const reply: Record<string, unknown> = {
          v: 1,
          type: `${String(wire.type)}-result`,
          id: wire.id,
          ok: !result.error,
          ...(result.error ? { error: result.error } : {}),
          ...(result.extra ?? {}),
        }
        for (const listener of listeners) listener(JSON.parse(JSON.stringify(reply)))
      })
    },
    addEventListener: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
  return { transport, received }
}

const TOKEN = 'ab'.repeat(32)
const OTHER_TOKEN = 'cd'.repeat(32)
const TREE_PATH = '研究 项目/章节 一/笔记.md'

test('restoreLastHostWorkspace：无宿主返回 unavailable、不抛；请求只带 v/type/id', async () => {
  assert.deepEqual(await restoreLastHostWorkspace(null), { ok: false, reason: 'unavailable' })

  const fake = fakeHost(() => ({
    extra: { token: TOKEN, name: '研究 项目', path: TREE_PATH },
  }))
  const result = await restoreLastHostWorkspace(fake.transport)
  assert.deepEqual(result, { ok: true, token: TOKEN, name: '研究 项目', path: TREE_PATH })
  assert.equal(fake.received.length, 1)
  assert.deepEqual(Object.keys(fake.received[0]).sort(), ['id', 'type', 'v'])
  assert.equal(fake.received[0].type, 'workspace-restore-last')
  assert.equal(JSON.stringify(fake.received).includes('localStorage'), false)
})

test('restoreLastHostWorkspace：无记录 none、目录被移走 gone、其他失败 failed 均不抛且区分原因', async () => {
  const none = fakeHost(() => ({ error: 'NO_LAST_WORKSPACE' }))
  assert.deepEqual(await restoreLastHostWorkspace(none.transport), { ok: false, reason: 'none' })

  const gone = fakeHost(() => ({ error: 'WORKSPACE_GONE' }))
  assert.deepEqual(await restoreLastHostWorkspace(gone.transport), { ok: false, reason: 'gone' })

  const expired = fakeHost(() => ({ error: 'BAD_TOKEN' }))
  assert.deepEqual(await restoreLastHostWorkspace(expired.transport), { ok: false, reason: 'failed' })

  const io = fakeHost(() => ({ error: 'IO' }))
  assert.deepEqual(await restoreLastHostWorkspace(io.transport), { ok: false, reason: 'failed' })

  const broken = fakeHost(() => ({ extra: { token: 'too-short', name: 'x', path: '' } }))
  assert.deepEqual(await restoreLastHostWorkspace(broken.transport), { ok: false, reason: 'failed' })

  const noName = fakeHost(() => ({ extra: { token: TOKEN, name: '', path: 'a.md' } }))
  const fallbackName = await restoreLastHostWorkspace(noName.transport)
  assert.deepEqual(fallbackName, { ok: true, token: TOKEN, name: '工作区', path: 'a.md' })
})

test('restoreLastHostWorkspace：path 为空/缺省/非法时安全回落为空串，不采信越界路径', async () => {
  for (const replyPath of [undefined, '', '../escape.md', 'C:/Windows/x.md', '/abs/x.md', 'a\\b.md', 'a//b.md']) {
    const extra: Record<string, unknown> = { token: TOKEN, name: '工作区' }
    if (replyPath !== undefined) extra.path = replyPath
    const fake = fakeHost(() => ({ extra }))
    const result = await restoreLastHostWorkspace(fake.transport)
    assert.equal(result.ok, true)
    if (result.ok) assert.equal(result.path, '', `应拒绝 ${JSON.stringify(replyPath)}`)
  }
  const okFake = fakeHost(() => ({ extra: { token: TOKEN, name: '工作区', path: '工作区/子 目录/文件.md' } }))
  const ok = await restoreLastHostWorkspace(okFake.transport)
  assert.equal(ok.ok && ok.path, '工作区/子 目录/文件.md')
})

test('touchHostWorkspace：只发 token+path（加 v/type/id），成功 true、失败 false、非法 path 不发消息', async () => {
  const accepted: Array<Record<string, unknown>> = []
  const fake = fakeHost((message) => {
    accepted.push(message)
    if (message.type === 'workspace-touch') {
      if (message.token !== TOKEN) return { error: 'BAD_TOKEN' }
      if (message.path === 'BAD.md') return { error: 'INVALID_PATH' }
      return {}
    }
    return { error: 'BAD_REQUEST' }
  })

  assert.equal(await touchHostWorkspace(fake.transport, TOKEN, TREE_PATH), true)
  const touch = fake.received[0]
  assert.equal(touch.type, 'workspace-touch')
  assert.deepEqual(Object.keys(touch).sort(), ['id', 'path', 'token', 'type', 'v'])
  assert.equal(touch.token, TOKEN)
  assert.equal(touch.path, TREE_PATH)
  assert.equal(JSON.stringify(touch).includes(':\\'), false, '消息里不能有绝对路径')
  assert.equal(JSON.stringify(touch).includes('root'), false, '页面不能传 root')

  assert.equal(await touchHostWorkspace(fake.transport, TOKEN, ''), true, '空 path（工作区根）允许')
  assert.equal(accepted[accepted.length - 1].path, '')
  assert.equal(await touchHostWorkspace(fake.transport, TOKEN, '笔记.md'), true)

  // 假宿主回错：INVALID_PATH / BAD_TOKEN → false（不抛）
  assert.equal(await touchHostWorkspace(fake.transport, TOKEN, 'BAD.md'), false)
  assert.equal(await touchHostWorkspace(fake.transport, OTHER_TOKEN, 'a.md'), false)

  // 页面先挡：非法 path 与坏 token 不发任何消息
  const before = fake.received.length
  for (const badPath of ['../x.md', 'a/../../x.md', '/abs.md', 'C:/x.md', 'a\\b.md', 'a//b.md', 'a/', './x.md', 'a'.repeat(1100)]) {
    assert.equal(isValidHostRelativePath(badPath), false)
    assert.equal(await touchHostWorkspace(fake.transport, TOKEN, badPath), false, `应拒绝 ${badPath}`)
  }
  assert.equal(await touchHostWorkspace(fake.transport, 'short', 'a.md'), false)
  assert.equal(await touchHostWorkspace(null, TOKEN, 'a.md'), false)
  assert.equal(fake.received.length, before, '非法请求不应发出宿主消息')
})

test('hostError 保留原始宿主错误码 hostCode（name/message 仍与既有分支兼容）', () => {
  const gone = hostError('WORKSPACE_GONE') as Error & { hostCode?: string }
  assert.equal(gone.name, 'NotFoundError')
  assert.equal(gone.hostCode, 'WORKSPACE_GONE')
  const none = hostError('NO_LAST_WORKSPACE') as Error & { hostCode?: string }
  assert.equal(none.name, 'NotFoundError')
  assert.equal(none.hostCode, 'NO_LAST_WORKSPACE')
  const invalid = hostError('INVALID_PATH') as Error & { hostCode?: string }
  assert.equal(invalid instanceof TypeError, true)
  assert.equal(invalid.hostCode, 'INVALID_PATH')
  assert.equal((hostError('IO') as Error & { hostCode?: string }).hostCode, 'IO')
})

test('Windows WebView2 消息入口把恢复与更新上次工作区的请求交给 HandleWorkspaceMessage', () => {
  const cs = readFileSync('host/Program.cs', 'utf8')
  const guard = cs.match(/if\s*\(([^()]+)\)\s*\{\s*HandleWorkspaceMessage\(senderCore, type, msg\);/)?.[1]
  assert.ok(guard, '找不到 Windows 工作区消息分发条件')
  const allowed = [...guard.matchAll(/type\s*==\s*"([^"]+)"/g)].map((match) => match[1])
  const missing = ['workspace-restore-last', 'workspace-touch'].filter((type) => !allowed.includes(type))
  assert.deepEqual(missing, [], 'Windows 工作区消息分发入口缺少请求类型')
})

test('静态门：Windows / macOS 宿主都实现 last 独立记录、restore-last 与 touch（macOS 未编译）', () => {
  const cs = readFileSync('host/Program.cs', 'utf8')
  const swift = readFileSync('host-mac/Sources/SidelightMac/Workspace.swift', 'utf8')
  const appSwift = readFileSync('host-mac/Sources/SidelightMac/App.swift', 'utf8')
  for (const type of ['workspace-restore-last', 'workspace-touch']) {
    assert.ok(cs.includes(`"${type}"`), `Windows 缺 ${type}`)
    assert.ok(swift.includes(`"${type}"`), `macOS 缺 ${type}`)
    assert.ok(appSwift.includes(`"${type}"`), `macOS App.swift 没把 ${type} 接到 MacWorkspace.handle`)
  }
  for (const source of [cs, swift]) {
    assert.ok(source.includes('NO_LAST_WORKSPACE'))
    assert.ok(source.includes('WORKSPACE_GONE'))
  }
  // Windows：last 三字段、原子保存、8 项上限不淘汰 last、旧版 ArrayList 反序列化兼容
  assert.ok(cs.includes('last["root"]') && cs.includes('last["token"]') && cs.includes('last["path"]'))
  assert.ok(cs.includes('WorkspaceAtomicWrite(workspacesPath'))
  assert.ok(cs.includes('workspaceOrder[dropIndex] == lastWorkspace.Token'))
  assert.ok(cs.includes('System.Collections.IList items = itemsObj as System.Collections.IList'))
  assert.ok(cs.includes('if (type == "workspace-restore-last")') || cs.includes('else if (type == "workspace-restore-last")'))
  assert.ok(cs.includes('static Dictionary<string, object> RestoreLastWorkspace'))
  // macOS：last 记录结构、可选字段（兼容旧文件）、独立淘汰保护
  assert.ok(swift.includes('struct MacWorkspaceSavedLast: Codable'))
  assert.ok(swift.includes('var last: MacWorkspaceSavedLast?'))
  assert.ok(swift.includes('order[dropIndex] == last?.token'))
  assert.ok(swift.includes('func touch(token: String, root: String, path: String) -> Bool'))
})

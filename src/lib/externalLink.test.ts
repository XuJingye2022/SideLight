import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

import {
  MAX_EXTERNAL_URL_LENGTH,
  consumeOpenResult,
  externalDomain,
  externalOpenErrorCopy,
  normalizeExternalUrl,
  onExternalOpenFailure,
  openExternalUrl,
} from './externalLink.ts'
import type { HostTransport } from './hostBridge.ts'

const read = (file: string): string => readFileSync(file, 'utf8')
/** 先摘注释：注释里写标识符/选择器不算接线（与 railModalGate.test.ts 同一口径） */
const stripComments = (text: string): string =>
  text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ')

type FakeTransport = { messages: unknown[]; transport: HostTransport }

function makeTransport(): FakeTransport {
  const messages: unknown[] = []
  return {
    messages,
    transport: {
      postMessage: (message) => {
        messages.push(message)
      },
      addEventListener: () => () => {},
    },
  }
}

test('normalizeExternalUrl：只放行 http/https，并返回规范化 href', () => {
  assert.equal(normalizeExternalUrl('https://example.com/a?b=1#c'), 'https://example.com/a?b=1#c')
  assert.equal(normalizeExternalUrl('  http://example.com  '), 'http://example.com/')
  assert.equal(normalizeExternalUrl('HTTPS://Example.COM/Path'), 'https://example.com/Path')
  assert.equal(normalizeExternalUrl('https://example.com/a b'), 'https://example.com/a%20b')
  assert.equal(externalDomain('https://docs.example.com/a?b=1'), 'docs.example.com')
  assert.equal(externalDomain('not a url'), '')
})

test('normalizeExternalUrl：拒绝 javascript/file/data 等协议、空值、相对地址与控制字符', () => {
  const rejected: unknown[] = [
    '',
    '   ',
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    'javascript:alert(1)//https://example.com',
    'file:///C:/Windows/win.ini',
    'file://server/share/x',
    'data:text/html,<script>alert(1)</script>',
    'vbscript:msgbox(1)',
    'mailto:a@b.com',
    'blob:https://example.com/x',
    'about:blank',
    '//example.com/x',
    'example.com',
    '/relative',
    'https://',
    'http://',
    'https://exa mple.com',
    'https://example.com:bad',
    'https://example.com/a\nb',
    'https://example.com/a\tb',
    'https://example.com/a\u0000b',
    null,
    undefined,
    42,
    true,
    {},
    ['https://example.com'],
  ]
  for (const raw of rejected) assert.equal(normalizeExternalUrl(raw), null, `不应放行：${String(raw)}`)
  // 正向对照：同类函数放行 http/https，证明拒绝不是恒 null
  assert.equal(normalizeExternalUrl('https://example.com'), 'https://example.com/')
  assert.equal(normalizeExternalUrl('http://example.com/x'), 'http://example.com/x')
})

test('normalizeExternalUrl：4096 以内放行，超过上限拒绝', () => {
  const head = 'https://example.com/'
  const atLimit = head + 'a'.repeat(MAX_EXTERNAL_URL_LENGTH - head.length)
  assert.equal(atLimit.length, 4096)
  assert.equal(normalizeExternalUrl(atLimit), atLimit)
  assert.equal(normalizeExternalUrl(atLimit + 'a'), null)
  assert.equal(normalizeExternalUrl(`${head}${'a'.repeat(MAX_EXTERNAL_URL_LENGTH)}`), null)
})

test('openExternalUrl：有宿主时只发 {v:1,type:"openExternal",id,url}，不调用 window.open', () => {
  const fake = makeTransport()
  let browserCalls = 0
  const result = openExternalUrl('https://example.com/a?b=1#c', {
    transport: fake.transport,
    openWindow: () => {
      browserCalls += 1
      return null
    },
  })
  assert.equal(result.ok, true)
  assert.equal(browserCalls, 0)
  assert.equal(fake.messages.length, 1)
  const message = fake.messages[0] as Record<string, unknown>
  assert.deepEqual(Object.keys(message).sort(), ['id', 'type', 'url', 'v'])
  assert.equal(message.v, 1)
  assert.equal(message.type, 'openExternal')
  assert.equal(message.url, 'https://example.com/a?b=1#c')
  assert.equal(typeof message.id, 'string')
  assert.ok((message.id as string).length > 0)
  assert.equal(result.ok && result.via, 'host')
  assert.equal(result.ok && result.via === 'host' ? result.id : '', message.id)
})

test('openExternalUrl：浏览器环境用 window.open(url, "_blank", "noopener,noreferrer")', () => {
  const calls: Array<[string, string, string]> = []
  const result = openExternalUrl('https://example.com/a b', {
    transport: null,
    openWindow: (url, target, features) => {
      calls.push([url, target, features])
      return null
    },
  })
  assert.deepEqual(result, { ok: true, via: 'browser', url: 'https://example.com/a%20b' })
  assert.deepEqual(calls, [['https://example.com/a%20b', '_blank', 'noopener,noreferrer']])
})

test('非法地址：返回 INVALID_URL、不碰宿主也不开窗，并通知中文错误；取消订阅后不再通知', () => {
  const fake = makeTransport()
  let browserCalls = 0
  const failures: string[] = []
  const off = onExternalOpenFailure((text) => failures.push(text))
  try {
    const result = openExternalUrl('javascript:alert(1)', {
      transport: fake.transport,
      openWindow: () => {
        browserCalls += 1
        return null
      },
    })
    assert.deepEqual(result, { ok: false, error: 'INVALID_URL' })
    assert.equal(fake.messages.length, 0)
    assert.equal(browserCalls, 0)
    assert.equal(failures.length, 1)
    assert.ok(failures[0]?.startsWith('无法打开网页：'))
    assert.ok(failures[0]?.includes('http'))
    off()
    openExternalUrl('file:///C:/Windows/win.ini', { transport: fake.transport })
    assert.equal(failures.length, 1, '取消订阅后不应再收到错误')
  } finally {
    off()
  }
})

test('open-result 只认本次请求的 id：成功静默，失败通知中文错误，伪造/重复/旧版本忽略', () => {
  const failures: string[] = []
  const off = onExternalOpenFailure((text) => failures.push(text))
  try {
    const fake = makeTransport()
    const first = openExternalUrl('https://example.com/ok', { transport: fake.transport })
    const second = openExternalUrl('https://example.com/fail', { transport: fake.transport })
    const third = openExternalUrl('https://example.com/unknown', { transport: fake.transport })
    const fourth = openExternalUrl('https://example.com/no-error', { transport: fake.transport })
    assert.ok(first.ok && first.via === 'host')
    assert.ok(second.ok && second.via === 'host')
    assert.ok(third.ok && third.via === 'host')
    assert.ok(fourth.ok && fourth.via === 'host')
    if (!first.ok || first.via !== 'host' || !second.ok || second.via !== 'host' || !third.ok || third.via !== 'host' || !fourth.ok || fourth.via !== 'host') {
      return
    }
    assert.notEqual(first.id, second.id)

    // 不匹配：别的 id / 别的 type / 旧版本 / 非对象
    assert.equal(consumeOpenResult({ v: 1, type: 'open-result', id: 'not-pending', ok: false, error: 'OPEN_FAILED' }), null)
    assert.equal(consumeOpenResult({ v: 1, type: 'save-result', id: first.id, ok: false, error: 'OPEN_FAILED' }), null)
    assert.equal(consumeOpenResult({ v: 2, type: 'open-result', id: first.id, ok: false, error: 'OPEN_FAILED' }), null)
    assert.equal(consumeOpenResult(null), null)
    assert.equal(failures.length, 0)

    assert.deepEqual(consumeOpenResult({ v: 1, type: 'open-result', id: first.id, ok: true }), { ok: true })
    assert.equal(failures.length, 0, '成功不弹错')
    // 同一个 id 的重复回包/迟到失败不能再弹
    assert.equal(consumeOpenResult({ v: 1, type: 'open-result', id: first.id, ok: false, error: 'OPEN_FAILED' }), null)
    assert.equal(failures.length, 0)

    assert.deepEqual(consumeOpenResult({ v: 1, type: 'open-result', id: second.id, ok: false, error: 'OPEN_FAILED' }), {
      ok: false,
      error: 'OPEN_FAILED',
    })
    assert.equal(failures.length, 1)
    assert.ok(failures[0]?.startsWith('无法打开网页：'))
    assert.ok(!failures[0]?.includes('OPEN_FAILED'), '宿主错误码不能漏给用户')

    // 未知错误码只显示中文通用句，不拼英文码；缺 error 按 OPEN_FAILED
    assert.deepEqual(consumeOpenResult({ v: 1, type: 'open-result', id: third.id, ok: false, error: 'E_WEIRD' }), {
      ok: false,
      error: 'E_WEIRD',
    })
    assert.equal(failures.length, 2)
    assert.ok(failures[1]?.startsWith('无法打开网页：'))
    assert.ok(!failures[1]?.includes('E_WEIRD'))
    assert.deepEqual(consumeOpenResult({ v: 1, type: 'open-result', id: fourth.id, ok: false }), {
      ok: false,
      error: 'OPEN_FAILED',
    })
    assert.equal(failures.length, 3)
  } finally {
    off()
  }
})

test('宿主 postMessage 或 window.open 抛错：返回 OPEN_FAILED 并通知失败', () => {
  const failures: string[] = []
  const off = onExternalOpenFailure((text) => failures.push(text))
  try {
    const result = openExternalUrl('https://example.com/', {
      transport: {
        postMessage: () => {
          throw new Error('bridge gone')
        },
        addEventListener: () => () => {},
      },
    })
    assert.equal(result.ok, false)
    assert.equal(!result.ok && result.error, 'OPEN_FAILED')
    assert.equal(failures.length, 1)
    assert.ok(failures[0]?.startsWith('无法打开网页：'))

    const browser = openExternalUrl('https://example.com/', {
      transport: null,
      openWindow: () => {
        throw new Error('blocked')
      },
    })
    assert.equal(browser.ok, false)
    assert.equal(!browser.ok && browser.error, 'OPEN_FAILED')
    assert.equal(failures.length, 2)
  } finally {
    off()
  }
})

test('externalOpenErrorCopy：三种失败都是「无法打开网页：」开头的中文，不泄露错误码', () => {
  for (const code of ['INVALID_URL', 'OPEN_FAILED', 'POPUP_BLOCKED', 'SOMETHING_ELSE', '', undefined]) {
    const text = externalOpenErrorCopy(code)
    assert.ok(text.startsWith('无法打开网页：'), `${String(code)} → ${text}`)
    assert.ok(!/OPEN_FAILED|INVALID_URL|POPUP_BLOCKED|SOMETHING_ELSE/.test(text), `${String(code)} 泄露错误码：${text}`)
  }
})

/* ---------- 静态门：前端接线与两侧宿主 ---------- */

test('MarginRail：来源改走 openExternalUrl，不再裸用 target=_blank，且有带域名的「在浏览器打开」', () => {
  const rail = stripComments(read('src/components/MarginRail.tsx'))
  assert.ok(rail.includes("from '../lib/externalLink.ts'"), 'MarginRail 没有引入 externalLink')
  assert.ok(rail.includes('openExternalUrl(source.url)'), '来源没有调用 openExternalUrl')
  assert.ok(rail.includes('externalDomain(source.url)'), 'aria-label 没取来源域名')
  assert.ok(!rail.includes('target="_blank"'), 'MarginRail 仍裸用 target="_blank"')
  assert.ok(!rail.includes("target='_blank'"), 'MarginRail 仍裸用 target=_blank')
  assert.ok(!rail.includes('href={source.url}'), '来源仍是裸 href 链接')
  assert.ok(rail.includes('aria-label={`在浏览器打开 ${domain}`}'), '缺带域名的 aria-label')
  assert.ok(rail.includes('在浏览器打开'), '缺明确的「在浏览器打开」按钮')
  assert.ok(rail.includes('type="button"'), '入口必须是键盘可达的按钮')
})

test('来源列表只在 MarginRail 渲染，其它组件没有遗留的来源外链', () => {
  const files = [
    'src/App.tsx',
    ...readdirSync('src/components')
      .filter((name) => name.endsWith('.tsx'))
      .map((name) => `src/components/${name}`),
  ]
  const mounts = files.filter((file) => stripComments(read(file)).includes('className="sources"'))
  assert.deepEqual(mounts, ['src/components/MarginRail.tsx'])
})

test('Windows 宿主：OnWebMessageReceived 分派 openExternal，只允许绝对 http/https，并回 open-result', () => {
  const cs = stripComments(read('host/Program.cs'))
  assert.ok(cs.includes('using System.Diagnostics;'), '缺 Process 所在的命名空间（不引入新 C# 依赖）')
  assert.ok(cs.includes('if (type == "openExternal")'), 'OnWebMessageReceived 没有分派 openExternal')
  const uriStart = cs.indexOf('static bool TryGetExternalUri(')
  assert.ok(uriStart > 0, '缺 TryGetExternalUri')
  const uriNext = cs.indexOf('\n    static ', uriStart + 20)
  const guard = cs.slice(uriStart, uriNext > uriStart ? uriNext : uriStart + 1500)
  assert.ok(guard.includes('raw.Length > MaxExternalUrlLength'), '缺长度上限')
  assert.ok(guard.includes('Uri.TryCreate(raw, UriKind.Absolute, out parsed)'), '缺绝对 URI 校验')
  assert.ok(guard.includes('Uri.UriSchemeHttp') && guard.includes('Uri.UriSchemeHttps'), '缺 http/https 协议白名单')
  assert.ok(guard.includes('string.IsNullOrEmpty(parsed.Host)'), '缺主机名非空校验')
  const start = cs.indexOf('static void HandleOpenExternal(')
  assert.ok(start > 0, '缺 HandleOpenExternal')
  const next = cs.indexOf('\n    static ', start + 20)
  const handler = cs.slice(start, next > start ? next : start + 3000)
  assert.ok(handler.includes('if (!TryGetExternalUri(raw, out uri))'), 'openExternal 必须走 TryGetExternalUri 校验')
  assert.ok(
    handler.includes('Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true })'),
    '没有用规定的默认浏览器打开方式',
  )
  assert.ok(handler.includes('"INVALID_URL"') && handler.includes('"OPEN_FAILED"'), '缺失败回包错误码')
  assert.ok(!handler.includes('UseShellExecute = false'), '不得改成直接起进程')
  assert.ok(!/cmd\.exe|powershell|explorer\.exe/i.test(handler), '不得执行任意命令')
  const postStart = cs.indexOf('static void PostOpenResult(')
  assert.ok(postStart > 0, '缺 PostOpenResult')
  const post = cs.slice(postStart, cs.indexOf('static string SaveDocument(', postStart))
  for (const piece of ['msg["v"] = 1;', 'msg["type"] = "open-result";', 'msg["id"] = id;', 'msg["ok"] = ok;', 'if (!ok) msg["error"] = error']) {
    assert.ok(post.includes(piece), `PostOpenResult 缺 ${piece}`)
  }
})

test('macOS 宿主：didReceive 分派 openExternal，只允许 http/https，用 NSWorkspace.shared.open 并回 open-result', () => {
  const swift = stripComments(read('host-mac/Sources/SidelightMac/App.swift'))
  const start = swift.indexOf('case "openExternal":')
  assert.ok(start > 0, 'didReceive 的 switch 里缺 openExternal')
  const end = swift.indexOf('case "close-answer":', start)
  assert.ok(end > start, '找不到 openExternal 分支的收尾锚点')
  const handler = swift.slice(start, end)
  assert.ok(handler.includes('raw.utf8.count > 4096'), '缺长度上限')
  assert.ok(handler.includes('URL(string: raw)'), '缺 URL 解析')
  assert.ok(handler.includes('scheme == "http" || scheme == "https"'), '缺 http/https 协议白名单')
  assert.ok(handler.includes('NSWorkspace.shared.open(url)'), '没有用 NSWorkspace.shared.open')
  assert.ok(handler.includes('"type": "open-result"'), '缺 open-result 回包')
  assert.ok(handler.includes('"ok": true'), '缺成功回包')
  assert.ok(handler.includes('"error": "INVALID_URL"') && handler.includes('"error": "OPEN_FAILED"'), '缺失败回包')
  assert.ok(handler.includes('send(['), '必须用现有 send 机制回包')
  assert.ok(swift.includes('func send(_ object: [String: Any])'))
  assert.ok(swift.includes('webView.evaluateJavaScript("window.__sidelightReceive(\\(json))"'))
})

test('App.tsx：宿主 effect 处理 open-result，失败经 setNotice 弹中文；不抢 save-result / close-request 分支', () => {
  const app = stripComments(read('src/App.tsx'))
  const openBranch = app.indexOf("if (data.type === 'open-result')")
  assert.ok(openBranch > 0, '缺 open-result 分支')
  assert.ok(app.indexOf('consumeOpenResult(data)', openBranch) - openBranch < 250, 'open-result 分支没交给 consumeOpenResult')
  const saveBranch = app.indexOf("if (data.type !== 'save-result') return", openBranch)
  assert.ok(saveBranch > openBranch, 'open-result 必须在 save-result 的早退之前处理')
  assert.ok(app.indexOf("if (data.type === 'close-request')") < openBranch, 'close-request 分支不能被挤掉')
  assert.ok(
    app.includes("useEffect(() => onExternalOpenFailure((text) => setNotice({ text, kind: 'error' })), [])"),
    '失败没有接到现有 setNotice 的错误 toast',
  )
  assert.ok(app.includes('return host.addEventListener(onMessage)'), '宿主监听的卸载/返回不能丢')
})

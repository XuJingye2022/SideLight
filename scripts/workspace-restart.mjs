import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { preview } from 'vite'

// npm run build 后运行。旧宿主目录仍然有效，随后拖入的是另一份真实 OPFS 目录。
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } })
let browser
try {
  browser = await chromium.launch({ channel: 'msedge' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.setDefaultTimeout(5000)
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('sidelight.hostWorkspace.v1', JSON.stringify({
        v: 1, token: 'ab'.repeat(32), name: '旧目录', path: '旧目录/old.md',
      }))
      sessionStorage.setItem('seeded', '1')
    }
    const messages = new EventTarget()
    window.chrome.webview = {
      addEventListener: messages.addEventListener.bind(messages),
      removeEventListener: messages.removeEventListener.bind(messages),
      postMessage({ type, id }) {
        const data = { v: 1, type: type + '-result', id, ok: true }
        if (type === 'workspace-restore-last') Object.assign(data, { token: 'ab'.repeat(32), name: '旧目录', path: '' })
        else if (type === 'workspace-list') data.entries = [{ name: 'old.md', kind: 'file' }]
        else if (type === 'workspace-read') Object.assign(data, { data: btoa('old'), mtime: 1, size: 3 })
        else if (type === 'workspace-touch') data.ok = true
        else Object.assign(data, { ok: false, error: 'NOT_FOUND' })
        queueMicrotask(() => messages.dispatchEvent(new MessageEvent('message', { data })))
      },
    }
  })
  await page.route('**/__*', route => route.fulfill({ status: 404, body: '' }))
  await page.goto(server.resolvedUrls.local[0])
  const tree = page.locator('.file-tree-name')
  await tree.filter({ hasText: '旧目录' }).waitFor()
  await page.waitForLoadState('networkidle')
  assert.match(await page.title(), /old\.md/, '旧版宿主记录为空时从同一工作区的页面记录恢复文件')
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory()
    const dir = await root.getDirectoryHandle('新目录', { create: true })
    const file = await dir.getFileHandle('new.md', { create: true })
    const writer = await file.createWritable()
    await writer.write('新正文')
    await writer.close()
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File([], dir.name))
    Object.defineProperty(dataTransfer, 'items', { value: [{ kind: 'file', getAsFileSystemHandle: async () => dir }] })
    document.body.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
  })
  await page.locator('.tree-file', { hasText: 'new.md' }).click()
  const body = page.locator('.ProseMirror', { hasText: '新正文' })
  await body.waitFor()
  await page.route('**/__doc', route => route.fulfill({
    json: { v: 1, ok: true, fileName: 'new.md', text: '新正文', eol: 'lf', readOnly: false, mtime: 1700000000000 },
  }))
  for (let i = 0; i < 3; i++) {
    await page.reload({ waitUntil: 'networkidle' })
    await body.waitFor()
    assert.equal((await tree.innerText()).trim(), '新目录')
    assert.match(await page.locator('.tree-file.is-active').innerText(), /new\.md/)
    if (!i) await page.unroute('**/__doc')
  }
  console.log('PASS 传入正文及连续两次普通重启均恢复新目录和 new.md')
} finally {
  await browser?.close()
  await server.close()
}

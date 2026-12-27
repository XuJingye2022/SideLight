import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { preview } from 'vite'
const server = await preview({preview:{host:'127.0.0.1',port:0}})
let b
try {
 b=await chromium.launch({channel:'msedge',headless:true})
 const page=await b.newPage({viewport:{width:1440,height:900}})
 page.setDefaultTimeout(6000)
 const logs=[]
 page.on('pageerror',e=>logs.push(e.message))
 page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,200))})
 await page.goto(server.resolvedUrls.local[0],{waitUntil:'networkidle'})
 const key=k=>page.keyboard.press(k), wait=t=>page.waitForTimeout(t)
 const editor=page.locator('.ProseMirror[contenteditable=true]')
 const ev=(fn,arg)=>page.evaluate(fn,arg)
async function inject(entries, name) {
  await ev(
    (payload) => {
      const files = new Map(Object.entries(payload.entries))
      const ops = []
      const mkFile = (path) => {
        const fileName = path.split('/').pop()
        return {
          kind: 'file',
          name: fileName,
          async getFile() {
            if (path==='B.md' && window.__slow) await new Promise(r=>setTimeout(r,850)); const body = files.get(path) ?? ''
            return new File([body], fileName, { type: 'text/markdown', lastModified: 10000 })
          },
          async createWritable() {
            let buffer = ''
            return {
              async write(data) {
                const text = typeof data === 'string' ? data : await new Response(data).text()
                buffer += text
                ops.push({ op: 'write', path, bytes: text.length })
              },
              async close() { if (path==='A.md') await new Promise(r=>setTimeout(r,window.__delay??0)); files.set(path,buffer) },
              async abort() {},
            }
          },
          async isSameEntry(other) {
            return other === this
          },
        }
      }
      const mkDir = (dirPath) => {
        const prefixOf = () => (dirPath ? dirPath + '/' : '')
        return {
          kind: 'directory',
          name: dirPath ? dirPath.split('/').pop() : payload.name,
          async *entries() {
            const prefix = prefixOf()
            const seen = new Set()
            for (const key of [...files.keys()]) {
              if (!key.startsWith(prefix)) continue
              const rest = key.slice(prefix.length)
              if (!rest) continue
              const slash = rest.indexOf('/')
              const entryName = slash >= 0 ? rest.slice(0, slash) : rest
              if (!entryName || seen.has(entryName)) continue
              seen.add(entryName)
              yield [entryName, slash >= 0 ? mkDir(prefix + entryName) : mkFile(key)]
            }
          },
          async getFileHandle(fileName, opts = {}) {
            const path = prefixOf() + fileName
            if (!files.has(path)) {
              if (!opts.create) throw new DOMException('not found', 'NotFoundError')
              files.set(path, '')
              ops.push({ op: 'create', path, bytes: 0 })
            }
            return mkFile(path)
          },
          async getDirectoryHandle(dirName, opts = {}) {
            const path = prefixOf() + dirName
            const exists = [...files.keys()].some((key) => key.startsWith(path + '/'))
            if (!exists) {
              if (!opts.create) throw new DOMException('not found', 'NotFoundError')
              ops.push({ op: 'create', path, bytes: 0 })
            }
            return mkDir(path)
          },
          async removeEntry(fileName) {
            const path = prefixOf() + fileName
            ops.push({ op: 'remove', path, bytes: 0 })
            files.delete(path)
          },
          async queryPermission() {
            return 'granted'
          },
          async requestPermission() {
            return 'granted'
          },
        }
      }
      window.__vfs = { files, ops }
      Object.defineProperty(DataTransferItem.prototype, 'getAsFileSystemHandle', {
        configurable: true,
        writable: true,
        value: () => Promise.resolve(mkDir('')),
      })
      const dt = new DataTransfer()
      dt.items.add(new File([''], payload.name))
      window.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }))
    },
    { entries, name },
  )
  await wait(1800)
}

async function openFile(name) {
  await page.click(`[data-path$="${name}"]`)
  await page.waitForFunction(name=>document.title.includes(name), name)
  await wait(200)
}
await inject({'A.md':'hello world','B.md':'book','C.md':'story'},'测试写作')
await openFile('A.md')
await editor.click(); await key('End'); await page.keyboard.type('123'); await wait(100)
await ev(()=>{window.__delay=900})
await key('Control+s');await wait(150);await page.keyboard.type('456');await wait(1050)
assert.ok(await page.locator('.dirty').count())
await page.waitForFunction(()=>window.__vfs.files.get('A.md').includes('456'))
assert.match(await ev(()=>window.__vfs.files.get('A.md')),/456/)
console.log('PASS save in flight')
await ev(()=>{window.__delay=0;window.__vfs.files.set('A.md','changed on disk')})
await page.keyboard.type('789');await key('Control+s'); await wait(350)
assert.equal(await ev(()=>window.__vfs.files.get('A.md')),'changed on disk')
await page.getByText('确认覆盖…').waitFor()
await page.screenshot({path:'.tmp/shots/round-147/conflict.png'})
page.once('dialog',d=>d.accept())
await page.getByText('确认覆盖…').click(); await wait(550)
assert.match(await ev(()=>window.__vfs.files.get('A.md')),/789/)
console.log('PASS external conflict')
await ev(()=>{window.__slow=true})
await page.click('[data-path$="B.md"]')
await wait(90);await page.click('[data-path$="C.md"]');await wait(1200)
assert.match(await editor.innerText(),/story/)
await ev(()=>{window.__slow=false})
console.log('PASS stale open')
await editor.click();await key('Home');await key('ArrowRight');await wait(90)
await openFile('B.md');await key('Control+p');await wait(300)
await key('Enter');await wait(800)
assert.match(await editor.innerText(),/story/)
assert.equal(await ev(()=>window.getSelection().anchorOffset),1)
await page.keyboard.type('Z')
await page.locator('[data-path$="C.md"]').focus();await key('Delete');await wait(300)
await page.screenshot({path:'.tmp/shots/round-147/delete.png'})
await page.getByText('放弃改动并删除').click();await wait(300)
assert.equal(await ev(()=>window.__vfs.files.get('C.md')),'story')
assert.match(await editor.innerText(),/Z/)
console.log('PASS unavailable recycle retained content')

await page.evaluate(async () => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('长文', { create: true })
  for (const name of ['主稿.md','参考.md']) {
    const file = await dir.getFileHandle(name, { create: true })
    const writer = await file.createWritable()
    await writer.write(name+'正文'+Array.from({length:100},(_,i)=>'\n\n第'+i+'段').join(''))
    await writer.close()
  }
  const dataTransfer = new DataTransfer()
  dataTransfer.items.add(new File([], dir.name))
  Object.defineProperty(dataTransfer,'items',{value:[{kind:'file',getAsFileSystemHandle:async()=>dir}]})
  document.body.dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true,cancelable:true}))
})
await page.getByText('参考.md',{exact:true}).first().waitFor()
await page.locator('[data-path$="主稿.md"]').click()
await wait(400)

if (await page.getByRole('button',{name:'不保存',exact:true}).isVisible()) await page.getByRole('button',{name:'不保存',exact:true}).click()
await page.waitForFunction(()=>document.title.includes('主稿.md'))
await wait(350)
await editor.locator('p').first().click()
await key('Control+Home')
await key('ArrowRight')
await key('ArrowRight')
await wait(100)
assert.equal(await ev(()=>window.getSelection().anchorOffset),2)
await ev(()=>document.querySelector('.doc-scroll').scrollTop=1500)
await wait(500)
await openFile('参考.md')
await wait(450)
await page.reload({waitUntil:'networkidle'})
await page.waitForFunction(()=>document.title.includes('参考.md'))
await page.waitForSelector('.tree-file.is-active')
await key('Control+p')
await page.locator('.quick-open input, [role=dialog] input').first().waitFor()
await wait(200)

await key('Enter')
await wait(550)
assert.match(await page.title(),/主稿/)
const restored=await ev(()=>({scroll:document.querySelector('.doc-scroll').scrollTop,caret:window.getSelection().anchorOffset}))

assert.equal(restored.caret,2)
assert.ok(Math.abs(restored.scroll-1500)<5)
console.log('PASS OPFS restart with caret and independent reading position')
await key('Control+/')
const source=page.locator('textarea.source-editor')
await source.waitFor()
await wait(300)
await source.evaluate(box=>{box.setSelectionRange(350,350);box.scrollTop=600})
await wait(500)
await page.reload({waitUntil:'networkidle'})
await source.waitFor()
await wait(350)
assert.deepEqual(await source.evaluate(box=>[box.selectionStart,box.scrollTop]),[350,600])
await key('Escape')
await wait(350)
await key('Control+Shift+p')
await page.waitForSelector('.preview-pane')
await ev(()=>document.querySelector('.doc-scroll').scrollTop=900)
await wait(600)
await page.reload({waitUntil:'networkidle'})
await page.waitForSelector('.preview-pane')
await wait(350)
assert.equal(await ev(()=>document.querySelector('.doc-scroll').scrollTop),900)
console.log('PASS source and preview restart')
assert.deepEqual(logs,[])
}finally{ await b?.close(); await server.close() }

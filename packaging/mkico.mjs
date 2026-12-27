// node packaging/mkico.mjs — use Edge to rasterize the vector master.
// WinForms needs BGRA DIB entries for small sizes. Keep PNG for 256px.
import { chromium } from 'playwright-core'
import { readFile, writeFile } from 'node:fs/promises'

const asset = name => new URL(name, import.meta.url)
const svg = await readFile(asset('sidelight.svg'), 'base64')
const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256]
const dir = Buffer.alloc(6 + sizes.length * 16)
dir.writeUInt16LE(1, 2)
dir.writeUInt16LE(sizes.length, 4)
const images = []
const browser = await chromium.launch({channel: 'msedge'})
try {
  const page = await browser.newPage()
  let offset = dir.length
  for (const [index, size] of sizes.entries()) {
    const data = await page.evaluate(async ({svg, size}) => {
      const img = new Image()
      img.src = 'data:image/svg+xml;base64,' + svg
      await img.decode()
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      const ctx = canvas.getContext('2d')
      ctx.drawImage(img, 0, 0, size, size)
      return size === 256 ? canvas.toDataURL().split(',')[1] :
        Array.from(ctx.getImageData(0, 0, size, size).data)
    }, {svg, size})
    let bytes
    if (size === 256) {
      bytes = Buffer.from(data, 'base64')
      await writeFile(asset('icon-256.png'), bytes)
    } else {
      const stride = Math.ceil(size / 32) * 4
      bytes = Buffer.alloc(40 + data.length + stride * size)
      bytes.writeUInt32LE(40)
      bytes.writeUInt32LE(size, 4)
      bytes.writeUInt32LE(2 * size, 8)
      bytes.writeUInt16LE(1, 12)
      bytes.writeUInt16LE(32, 14)
      bytes.writeUInt32LE(bytes.length - 40, 20)
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const src = ((size - 1 - y) * size + x) * 4
        const dst = 40 + (y * size + x) * 4
        bytes[dst] = data[src + 2]
        bytes[dst + 1] = data[src + 1]
        bytes[dst + 2] = data[src]
        bytes[dst + 3] = data[src + 3]
        if (!data[src + 3]) bytes[40 + data.length + y * stride + (x >> 3)] |= 128 >> (x & 7)
      }
    }
    const entry = 6 + 16 * index
    dir[entry] = dir[entry + 1] = size & 255
    dir.writeUInt16LE(1, entry + 4)
    dir.writeUInt16LE(32, entry + 6)
    dir.writeUInt32LE(bytes.length, entry + 8)
    dir.writeUInt32LE(offset, entry + 12)
    images.push(bytes)
    offset += bytes.length
  }
  await writeFile(asset('sidelight.ico'), Buffer.concat([dir, ...images]))
} finally {
  await browser.close()
}

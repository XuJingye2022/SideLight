import assert from 'node:assert/strict'
import test from 'node:test'
import { deleteDialogText } from './deleteDialogText.ts'

for (const mac of [true, false]) {
  for (const dirty of [true, false]) {
    test(`系统恢复入口 mac=${mac}, dirty=${dirty}`, () => {
      const text = deleteDialogText(dirty, mac)
      assert.ok(text.includes(mac ? '废纸篓' : '系统回收站'))
      assert.equal(text.includes('上次保存'), dirty)
      assert.doesNotMatch(text, /撤销|sidelight/)
    })
  }
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { remember, byRecency, clearHistory, positionFor, readingKey } from './reading.ts'

test('跨目录、工作区和重启保持位置，后台记录位置不抢走最近顺序', () => {
  const storage = new Map<string, string>()
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (k: string) => storage.get(k),
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  } })
  try {
    const files = ['书/a/章.md', '书/b/章.md', '书/c.md'].map(path => ({ path }))
    const keys = files.map(file => readingKey('one', file.path))
    keys.forEach(key => remember(key))
    const pos = { source: false, caret: 72, top: 310 }
    remember(keys[0], pos)
    assert.deepEqual(byRecency(files, 'one', files[2].path), [files[1], files[0], files[2]])
    assert.equal(positionFor(keys[1]), undefined)
    assert.equal(positionFor(readingKey('two', files[0].path)), undefined)
    assert.deepEqual(positionFor(keys[0]), pos)
    clearHistory()
    assert.equal(positionFor(keys[0]), undefined)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})

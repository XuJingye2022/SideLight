import assert from 'node:assert/strict'
import test from 'node:test'

import { errorCopy, ModelRequestError } from './ai.ts'
import { DEFAULT_SETTINGS } from './settings.ts'
import { streamAnnotations } from './ai.ts'
import type { ContextPayload } from './context.ts'

const payload = (selection: string): ContextPayload => ({
  selection,
  source: 'paragraph',
  before: '',
  after: '',
  truncated: false,
  charCount: selection.length,
})

const NEXT_STEP = '下一步'

test('401 与 403 是 Key / 权限问题，给「打开设置」', () => {
  for (const status of [401, 403]) {
    const copy = errorCopy(new ModelRequestError('auth', `模型接口返回 ${status}`, status, '{"error":"bad key"}'))
    assert.match(copy.text, /API Key 无效/)
    assert.equal(copy.action, 'settings')
    assert.ok(copy.text.includes(NEXT_STEP))
  }
})

test('429 是限流，建议稍后重试', () => {
  const copy = errorCopy(new ModelRequestError('rate', '模型接口返回 429', 429))
  assert.match(copy.text, /限流/)
  assert.equal(copy.action, 'retry')
  assert.ok(copy.text.includes(NEXT_STEP))
})

test('TypeError / Failed to fetch 是连不上接口', () => {
  for (const error of [new TypeError('Failed to fetch'), new Error('NetworkError when attempting to fetch resource')]) {
    const copy = errorCopy(error)
    assert.match(copy.text, /连不上接口地址/)
    assert.equal(copy.action, 'settings')
    assert.ok(copy.text.includes(NEXT_STEP))
  }
})

test('500 是服务端错误，带状态码与重试', () => {
  const copy = errorCopy(new ModelRequestError('server', '模型接口返回 500', 500, '<html>500</html>'))
  assert.match(copy.text, /模型接口返回 500/)
  assert.equal(copy.action, 'retry')
  assert.ok(copy.text.includes(NEXT_STEP))
})

test('未知错误给统一话术，不铺原始响应', () => {
  const copy = errorCopy(new Error('{"secret":"raw response"}'))
  assert.match(copy.text, /操作没成功/)
  assert.ok(copy.text.includes(NEXT_STEP))
  assert.ok(!copy.text.includes('secret'))
  assert.equal(copy.action, 'retry')
})

test('原始响应只进 detail，不进文案', () => {
  const copy = errorCopy(new ModelRequestError('server', '模型接口返回 502', 502, 'upstream said no'))
  assert.ok(!copy.text.includes('upstream said no'))
})


test('短段落未配置密钥时引导设置，不返回假意图', async () => {
  await assert.rejects(streamAnnotations({
    settings: DEFAULT_SETTINGS, context: payload('这是一句短句。'), onDelta: () => assert.fail('不生成模拟内容')
  }), error => errorCopy(error).action === 'settings')
})

test('多句分析遇到服务器失败时可重试，不降级为模拟批注', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response('failed', {status: 502}))
  await assert.rejects(streamAnnotations({
    settings: {...DEFAULT_SETTINGS, apiKey: 'test-only'}, context: payload('第一句。第二句。'),
    onDelta: () => assert.fail('不生成模拟内容'),
  }), error => errorCopy(error).action === 'retry')
})

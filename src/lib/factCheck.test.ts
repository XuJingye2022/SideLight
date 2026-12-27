import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS, updateProviderSettings } from './settings.ts'
import { parseStream, resolveAnnotations, safeQuoteRange, replaceInWindow } from './annotations.ts'
import { streamAnnotations, streamChat } from './ai.ts'
import { articleExcerpt, checkEvidence, factQuery, verificationResult } from './factCheck.ts'
import { searchWeb } from './search.ts'

const settings = { ...DEFAULT_SETTINGS, apiKey: 'example', searchProvider: 'bocha' as const, searchApiKey: 'test-only' }
const indexOfText = (text: string) => ({text, positions: Array.from({length: text.length}, (_, i) => i + 1)})
const source = {title: '统计表', url: 'https://example.invalid/table', snippet: '甲市 2024 年人口 50 万。'}

test('换模型站点或搜索服务不沿用旧 Key，同源路径变化保留', () => {
  assert.equal(updateProviderSettings(settings, {baseUrl: settings.baseUrl + '/v2'}).apiKey, 'example')
  for (const baseUrl of ['https://example.invalid', '', 'http://api.deepseek.com/v1']) {
    const updated = updateProviderSettings(settings, {baseUrl})
    assert.equal(updated.apiKey, '')
    assert.equal(updated.searchApiKey, 'test-only')
  }
  const switched = updateProviderSettings(settings, {searchProvider: 'tavily'})
  assert.equal(switched.searchApiKey, '')
  assert.equal(switched.apiKey, 'example')
})

test('无 Key 的分析和追问没有模拟回复，也不会发请求', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('unexpected request') })
  const onDelta = t.mock.fn()
  const context = {selection: '原文', before: '', after: '', charCount: 2, source: 'selection' as const, truncated: false}
  await assert.rejects(streamAnnotations({settings: DEFAULT_SETTINGS, context, onDelta}), /密钥/)
  await assert.rejects(streamChat({settings: DEFAULT_SETTINGS, messages: [], onDelta}), /密钥/)
  assert.equal(fetch.mock.callCount(), 0)
  assert.equal(onDelta.mock.callCount(), 0)
})

test('重复引文保留第二处，位置失效拒绝盲选首处，唯一引文能重定位', () => {
  const index = indexOfText('甲乙丙甲乙')
  assert.deepEqual(safeQuoteRange(index, {quote: '甲乙', from: 4, to: 6}), {from: 4, to: 6})
  assert.equal(safeQuoteRange(index, {quote: '甲乙', from: 8, to: 10}), null)
  assert.deepEqual(safeQuoteRange(index, {quote: '乙丙', from: 8, to: 10}), {from: 2, to: 4})
  assert.equal(safeQuoteRange(indexOfText('哈哈哈'), {quote: '哈哈', from: 8, to: 10}), null)
})

test('文章节选保留首中尾，近端全文不重复拼接', () => {
  const text = '节省时间' + '甲'.repeat(5000) + '支配权' + '乙'.repeat(5000) + '越来越忙'
  const excerpt = articleExcerpt([{text}])
  assert.ok(excerpt.length <= 4000)
  assert.match(excerpt, /^节省时间[\s\S]+支配权[\s\S]+越来越忙$/)
  assert.equal(articleExcerpt([{text: '甲'}, {text: '乙'}]), '甲\n\n乙')
})

test('观点、逻辑、措辞、无效词和完整复述不产生自动查询', () => {
  for (const quote of ['我觉得这段更好', '这里前后矛盾', '建议删掉形容词']) assert.equal(factQuery({quote}), '')
  assert.equal(factQuery({quote: '北京奥运会',factTerms: ['北京','奥运会']}), '')
  assert.equal(factQuery({quote: '北京奥运会在2008年举办',factTerms: ['北京','作者地址']}), '')
  assert.equal(factQuery({quote: '作者电话为12345678901',factTerms: ['电话','12345678901']}), '')
})

test('混合段只发送事实词，重跑复用卡片和讨论，模型仅依据搜索摘要复核一次', async t => {
  const quote = '甲市2024年人口50万，治理很出色'
  const item = {kind: 'evaluation', quote, note: '判断需要依据', factTerms: ['甲市','2024年','人口']}
  const [card] = resolveAnnotations(parseStream(JSON.stringify(item) + '\n').items,indexOfText(quote))
  const old = {...card, id: 'same', thread: [{role: 'user' as const, text: '关注口径'}]}
  const [merged] = replaceInWindow([old],[card],{start: 1, end: 25})
  assert.equal(merged.id, old.id)
  assert.deepEqual(merged.thread, old.thread)
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (_: string, options: RequestInit) => {
    calls.push(String(options.body))
    if (calls.length === 1) return Response.json({results: [{title: source.title,url: source.url,content: source.snippet}]})
    const content = JSON.stringify({verdict:'supported',refs:[1],reason:'表中口径相符。'})
    return new Response('data: ' + JSON.stringify({choices:[{delta:{content}}]}) + '\n\ndata: [DONE]\n\n')
  })
  const sources = await searchWeb({provider:'tavily', apiKey:'test-only'},factQuery(merged))
  assert.equal(JSON.parse(calls[0]).query, '甲市 2024年 人口')
  assert.doesNotMatch(calls[0], /出色|判断需要依据|关注口径/)
  const result = await checkEvidence(settings, quote, sources, new AbortController().signal)
  assert.match(result, /摘要支持/)
  assert.match(calls[1], /统计表/)
  assert.equal(calls.length, 2)
})

test('缺摘要、来源矛盾、序号越界或模型格式错都不能作已核实判断', async () => {
  assert.match(await checkEvidence(settings,'原文',[],new AbortController().signal), /^未核实/)
  for (const reply of ['错误', '{"verdict":"unverified","reason":"两份资料冲突"}', '{"verdict":"supported","refs":[2],"reason":"空引"}']) {
    assert.match(verificationResult(reply,[source]), /^未核实/)
  }
})

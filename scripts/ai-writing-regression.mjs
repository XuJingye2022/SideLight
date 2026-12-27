import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { preview } from 'vite'
const out='.tmp/shots/round-ai'
mkdirSync(out,{recursive:true})
const browser=await chromium.launch({channel:'msedge',headless:true})
const server=await preview({preview:{host:'127.0.0.1',port:0}})
const page=await browser.newPage({viewport:{width:1500,height:980}})
page.setDefaultTimeout(4200)
const errors=[]
page.on('pageerror',e=>errors.push(String(e)))
page.on('console',m=>{if(m.type()==='error')console.log(m.text().slice(0,110))})
const quote='甲市2024年人口50万，治理很出色'
const point='但人口增长能说明治理水平吗'
const article=quote+'。'+point+'？'
let slow=false,seq=0, calls=[],queries=[],fail=false
await page.route('https://**/*',async route=>{
 const req=route.request()
 if(req.method()==='OPTIONS') return route.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*'}})
 if(!req.postData()) return route.abort()
 const body=req.postDataJSON()
 if(req.url().includes('tavily.com')){
   queries.push(body.query); seq++
   return route.fulfill({json:{results:[{url:'https://example.invalid/table/'+seq,title:'甲市人口统计表（测试来源 '+seq+'）',content:'甲市2024年人口50万。'}]}})
 }
 calls.push(body.messages)
 const system=body.messages[0].content
 if(slow) await new Promise(r=>setTimeout(r,750))
 if(fail) return route.fulfill({status:500,body:'failed mock'})
 let content
 if(system.includes('批注员')) content=[
 {kind:'meta',note:'我判断这段的意图是：讨论城市治理评价的依据。'},
 {kind:'evaluation',quote,note:'数据只能说明人口规模，评价治理还需要具体指标。',factTerms:['甲市','2024年','人口']},
 {kind:'evaluation',quote:point,note:'这个追问揭示了隐含前提。可以讨论人口增长的其他原因。'}
 ].map(o=>JSON.stringify(o)).join('\n')+'\n'
 else if(system.includes('只依据所附摘要')) content=JSON.stringify(seq===1?{verdict:'supported',refs:[1],reason:'统计表支持人口数据，不能据此判断治理。'}:{verdict:'unverified',refs:[1],reason:'资料不足。'})
 else { await new Promise(r=>setTimeout(r,450));content='你想比较的是人口结构，还是相同口径的治理指标？' }
 return route.fulfill({contentType:'text/event-stream',body:'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\ndata: [DONE]\n\n'})
})
async function open(apiKey) {
 await page.goto(server.resolvedUrls.local[0],{waitUntil:'networkidle'})
 await page.evaluate(apiKey=>{localStorage.clear(); localStorage.setItem('sidelight.settings.v1',JSON.stringify({apiKey,baseUrl:'https://model.invalid/v1',searchProvider:'tavily',searchApiKey:'test-only',autoSave:false}))},apiKey)
 await page.reload({waitUntil:'networkidle'})
 await page.locator('.doc-column .ProseMirror').click()
 await page.keyboard.insertText(article)
 await page.waitForTimeout(220)
}
const shot=async name=>{await page.waitForTimeout(350); await page.screenshot({path:out+'/'+name+'.png'})}
try {
 await open('test-only')
 await page.locator('.analyze-button').click()
 await page.getByText(/摘要支持（来源/).waitFor()
 assert.deepEqual(queries,['甲市 2024年 人口'])
 assert.equal(calls.length,2)
 assert.equal(await page.locator('.note').count(),2)
 await shot('fact')
 console.log('PASS fact-only query and single verification')
 await page.getByText('判错了，重来').click()
 await page.getByText(/未核实。资料不足/).waitFor()
 assert.ok((await page.locator('.source-title').innerText()).includes('2'))
 console.log('PASS rerun retained id updates source, unsupported evidence')
 fail=true
 await page.getByText('判错了，重来').click()
 await page.waitForTimeout(320)
 assert.equal(await page.locator('.note').count(),2)
 assert.ok((await page.locator('.source-title').innerText()).includes('2'))
 console.log('PASS failed retry preserves cards')
 fail=false
 await page.getByText('追问',{exact:true}).first().click()
 const input=page.locator('.thread-input input')
 await input.fill('判断标准呢')
 const n=calls.length
 await input.dispatchEvent('keydown',{key:'Enter',isComposing:true})
 await page.waitForTimeout(80)
 assert.equal(calls.length,n)
 await input.press('Enter')
 await page.getByText('追问',{exact:true}).last().click()
 await input.fill('下一条问题')
 await input.press('Enter')
 assert.equal(await input.inputValue(),'下一条问题')
 await page.waitForTimeout(600)
 assert.equal(calls.length,n+1)
 console.log('PASS composing Enter ignored, busy preserves question')
 slow=true
 await page.locator('.analyze-button').click()
 await page.getByText('停止分析',{exact:true}).click()
 await page.waitForTimeout(850)
 assert.equal(await page.locator('.note').count(),2)
 assert.equal(queries.length,2)
 slow=false
 console.log('PASS stop analysis leaves cards intact without extra searches')
 await page.locator('#rail-tab-chat').click()
 const chat=page.locator('.rail-chat-input')
 await chat.fill('我关注的是人口结构变化。')
 await chat.press('Enter')
 await page.locator('.rail-chat-turn.is-assistant').getByText(/人口结构/).first().waitFor()
 await chat.fill('你怎么看？')
 await chat.press('Enter')
 await page.waitForTimeout(700)
 assert.equal(calls.at(-1).some(m=>m.content==='我关注的是人口结构变化。'),true)
 assert.equal(calls.at(-1).at(-1).content,'你怎么看？')
 assert.equal(queries.length,2)
 console.log('PASS chat clarification retained without web calls')
 await open('')
 const prev=calls.length
 await page.keyboard.press('Control+a')
 await page.getByText('搜索选区',{exact:true}).click()
 await page.getByText(/搜索结果，尚未核实/).waitFor()
 assert.equal(calls.length,prev)
 assert.equal(queries.at(-1),article)
 await shot('search')
 console.log('PASS search-only no model')
 await page.locator('.analyze-button').click()
 await page.locator('input[type=password]').first().waitFor({state:'attached'})
 assert.equal(calls.length,prev)
 console.log('PASS no Key opens settings, no simulation')
 await page.getByText('接口与模型',{exact:true}).click()
 const settings=page.locator('details').filter({hasText:'接口与模型'})
 const keys=settings.locator('input[type=password]')
 await keys.first().fill('example-model-key')
 await settings.locator('input[placeholder="https://api.deepseek.com/v1"]').fill('https://new.invalid')
 assert.equal(await keys.first().inputValue(),'')
 assert.equal(await keys.last().inputValue(),'test-only')
 await settings.locator('select').selectOption('bocha')
 assert.equal(await keys.last().inputValue(),'')
 console.log('PASS credentials cleared only for changed provider')
 assert.deepEqual(errors,[])
} catch(e) { console.log('ERROR',String(e),errors,queries,calls.length, (await page.locator('body').innerText()).slice(-800));await shot('debug');process.exitCode=1 } finally {await browser.close(); await server.close()}

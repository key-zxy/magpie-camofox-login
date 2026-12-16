import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {start} from './index.mjs'
import {browserAdapter} from './browser-adapters.mjs'
import {renewBrowser} from './renew-client.mjs'

async function fixture(t,opts={}) {
  const seen=[]
  const mock=createServer((req,res)=>{
    seen.push([req.method,req.url])
    if(req.method==='PUT' && req.url.startsWith('/json/new?')) return res.end('{"id":"chrome_1"}')
    if(req.method==='GET' && req.url==='/json/close/chrome_1') return res.end('closed')
    res.writeHead(404).end()
  })
  await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve))
  t.after(()=>mock.close())
  const s=await start({port:0,browser:'chrome',chromeApi:'http://127.0.0.1:'+mock.address().port,...opts})
  t.after(()=>s.close())
  const port=s.address().port
  const origin='http://127.0.0.1:'+port
  const token=(await (await fetch(origin+'/')).text()).match(/data-token="([^"]+)"/)[1]
  const post=(path,body='',headers={})=>fetch(origin+path,{method:'POST',headers:{origin,'X-Magpie-Camofox-Token':token,...headers},body})
  return {seen,port,origin,post,debugPort:mock.address().port}
}
test('Chrome manual login uses an opaque ticket, preserves URL, closes only its tab',async t=>{
  const {seen,origin,post,debugPort}=await fixture(t)
  assert.equal((await post('/open','http://localhost:'+debugPort+'/json/list')).status,400)
  assert.equal(seen.length,0)
  const next='https://login.example.test/start?state=fixture%2Bvalue#step'
  assert.equal((await post('/open',next)).status,200)
  const [[method,endpoint]]=seen
  assert.equal(method,'PUT')
  assert(!endpoint.includes('fixture'))
  const url=new URL(decodeURIComponent(endpoint.split('?')[1]))
  assert.equal(url.origin,origin)
  const headers={'X-Ticket':url.hash.slice(1)}
  assert.equal(await (await post('/claim','',headers)).text(),next)
  assert.equal((await post('/claim','',headers)).status,410)
  assert.equal((await post('/close')).status,200)
  assert.deepEqual(seen.at(-1),['GET','/json/close/chrome_1'])
})
test('renewal opens once, reports no authorization result, authenticates and requires matching close',async t=>{
  const {seen,origin,port,post}=await fixture(t)
  const requestId='renew-local-case-12345', link='https://login.example.test/authorize'
  const request={action:'open',requestId,link,port}
  assert.equal((await post('/renew',link)).status,400)
  assert.equal((await fetch(origin+'/renew',{method:'POST',headers:{origin,'X-Renewal-Id':requestId},body:link})).status,403)
  const expected={status:'browser_opened',browser:'chrome',requestId}
  assert.deepEqual(await renewBrowser(request),expected)
  assert.deepEqual(await renewBrowser(request),expected)
  assert.equal(seen.length,1)
  assert.deepEqual(await renewBrowser({action:'status',port}),{browser:'chrome',open:true,mode:'renewal'})
  assert.equal((await post('/open',link)).status,409)
  assert.equal((await post('/close')).status,409)
  await assert.rejects(renewBrowser({action:'close',requestId:'renew-wrong-case-12345',port}),/409/)
  assert.deepEqual(await renewBrowser({action:'close',requestId,port}),{status:'closed'})
  assert.deepEqual(await renewBrowser({action:'status',port}),{browser:'chrome',open:false,mode:null})
})
test('Chrome control endpoints reject non-loopback, credentials and non-root configuration',()=>{
  for(const chromeApi of ['https://remote.example.test/','http://0.0.0.0:9222/',
    'http://user:pass@127.0.0.1:9222/','http://127.0.0.1:9222/foo','http://127.0.0.1:9222/?x'])
    assert.throws(()=>browserAdapter({browser:'chrome',chromeApi}))
})

const exec=promisify(execFile)
const launcher=fileURLToPath(new URL('./magpie-browser.mjs',import.meta.url))
const launch=(port,url)=>exec(process.execPath,[launcher,url],{
  env:{...process.env,MAGPIE_BROWSER_LOGIN_PORT:String(port)},timeout:5000
})
test('default switch opens via the BROWSER entrypoint without printing the login link',async t=>{
  const {seen,origin,port,post}=await fixture(t)
  assert.match(await (await fetch(origin+'/')).text(),/data-auto-open="true"/)
  assert.equal((await post('/auto-open','https://login.example.test/',{origin:'null'})).status,403)
  const link='https://login.example.test/auth?state=must-not-print'
  const result=await launch(port,link)
  assert.equal(result.stdout,'')
  assert.equal(result.stderr,'')
  assert.equal(seen.length,1)
  assert(!seen[0][1].includes('must-not-print'))
  const ticket=new URL(decodeURIComponent(seen[0][1].split('?')[1])).hash.slice(1)
  assert.equal(await (await post('/claim','',{'X-Ticket':ticket})).text(),link)
  assert.deepEqual(await renewBrowser({action:'status',port}),{browser:'chrome',open:true,mode:'auto'})
  assert.equal((await post('/close')).status,200)
})
test('turning off CLI opening leaves manual browsing and the separate renewal entry intact',async t=>{
  const {seen,origin,port,post}=await fixture(t,{autoOpen:false})
  const link='https://login.example.test/auth?state=must-not-print'
  assert.match(await (await fetch(origin+'/')).text(),/data-auto-open="false"/)
  await assert.rejects(launch(port,link),e=> e.code===1 && /disabled/.test(e.stderr) && !e.stderr.includes(link))
  assert.equal(seen.length,0)
  assert.equal((await post('/open',link)).status,200)
  assert.equal((await post('/close')).status,200)
  const requestId='renew-local-case-disabled'
  assert.equal((await renewBrowser({action:'open',requestId,link,port})).status,'browser_opened')
  assert.equal((await renewBrowser({action:'close',requestId,port})).status,'closed')
})

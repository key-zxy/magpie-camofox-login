import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import plugin,{start} from './index.mjs'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {setTimeout as sleep} from 'node:timers/promises'
async function fixture(t){
 let opened,deleted
 const mock=createServer(async(req,res)=>{
   if(req.method==='DELETE') deleted=req.url
   else {
     let data=''
     for await(const c of req) data+=c
     opened=JSON.parse(data)
   }
   res.end('{"tabId":"abc"}')
 })
 await new Promise(r=>mock.listen(0,'127.0.0.1',r))
 t.after(()=>mock.close())
 const s=await start({port:0,api:'http://127.0.0.1:'+mock.address().port})
 t.after(()=>s.close())
 const origin='http://127.0.0.1:'+s.address().port
 const html=await fetch(origin+'/')
 assert.equal(html.headers.get('access-control-allow-origin'),null)
 const token=(await html.text()).match(/data-token="([^"]+)"/)[1]
 const post=(path,headers={origin},body)=>fetch(origin+path,{method:'POST',headers:{'x-magpie-camofox-token':token,...headers},body})
 return {s,origin,post,get opened(){return opened},get deleted(){return deleted}}
}

test('loopback, mount, ticket and lifecycle',async t=>{
 const f=await fixture(t)
 const {s,origin,post}=f
 assert.equal((await (await fetch(origin+'/mount')).json()).url,origin+'/')
 for(const path of ['/open','/stop','/claim','/unknown'])
   for(const h of [{},{origin:'null','x-magpie-camofox-token':'wrong'},{origin:'https://example.com'},{origin:origin+'1'},{origin,'sec-fetch-site':'cross-site'}])
     assert.equal((await post(path,h)).status,403)
 for(const bad of ['javascript:void(0)','http://example.org/login','http://192.168.1.1/',
   'http://localhost.example.com/','http://127.0.0.1.example.com/','http://localhost@evil.example/',
   'http://user:pass@localhost:3000/login','https://user@example.org/','http://[::1]/',
   'http://127.1/','http://2130706433/','http://127.0.0.2/','http://localhost:65536/'])
   assert.equal((await post('/open',{origin},bad)).status,400,bad)
 assert.equal(f.opened,undefined)
 const link='https://example.org/login'
 assert.equal((await post('/open',{origin},link)).status,200)
 assert.ok(f.opened.url.startsWith(origin+'/#'))
 const headers={origin,'x-ticket':new URL(f.opened.url).hash.slice(1)}
 assert.equal(await (await post('/claim',headers)).text(),link)
 assert.equal((await post('/claim',headers)).status,410)
 assert.equal((await post('/open')).status,409)
 assert.equal((await post('/stop')).status,200)
 assert.equal(f.deleted,'/tabs/abc?userId=magpie')
 assert.equal(s.listening,false)
})

test('tokens are scoped to one listener and mandatory on every POST',async t=>{
 const a=await fixture(t)
 const b=await fixture(t)
 const token=(await (await fetch(a.origin+'/')).text()).match(/data-token="([^"]+)"/)[1]
 for(const path of ['/open','/stop','/close','/claim']){
   for(const origin of ['null',b.origin]){
     assert.equal((await fetch(b.origin+path,{method:'POST',headers:{origin}})).status,403)
     assert.equal((await b.post(path,{origin,'x-magpie-camofox-token':token})).status,403)
   }
 }
})

for(const host of ['127.0.0.1','localhost']){
 test('HTTP login on '+host+' preserves path, query and fragment',async t=>{
   const f=await fixture(t)
   const {origin,post}=f
   const link='http://'+host+':51632/login?state=a%2Bb&return=%2Fhub#step'
   assert.equal((await post('/open',{origin:'http://localhost:'+f.s.address().port},link)).status,403)
   assert.equal((await post('/open',{origin},link)).status,200)
   assert.ok(f.opened.url.startsWith(origin+'/#'))
   assert.ok(!f.opened.url.includes('state'))
   const headers={origin,'x-ticket':new URL(f.opened.url).hash.slice(1)}
   const claim=await post('/claim',headers)
   assert.equal(await claim.text(),origin+'/p/51632/login?state=a%2Bb&return=%2Fhub#step')
   const cookie=claim.headers.get('set-cookie').split(';')[0]
   const proxy=origin+'/p/51632/login'
   assert.equal((await fetch(proxy)).status,403)
   assert.equal((await fetch(origin+'/p/51633/login',{headers:{cookie}})).status,403)
   for(const source of [null,'null','http://evil.example']){
     const headers=source?{cookie,origin:source}:{cookie}
     assert.equal((await fetch(proxy,{method:'POST',headers})).status,403)
   }
   assert.equal((await post('/close')).status,200)
   assert.equal((await fetch(proxy,{headers:{cookie}})).status,403)
   assert.equal((await post('/claim',headers)).status,410)
 })
}

test('unclaimed loopback ticket expires at two minutes',async t=>{
 const f=await fixture(t)
 const {origin,post}=f
 const now=Date.now
 let clock=now()
 try{
   Date.now=()=>clock
   assert.equal((await post('/open',{origin},'http://localhost:5000/login')).status,200)
   clock+=120000
   const headers={origin,'x-ticket':new URL(f.opened.url).hash.slice(1)}
   assert.equal((await post('/claim',headers)).status,410)
 }finally{Date.now=now}
})

async function reserve(){
 const s=createServer((req,res)=>{res.writeHead(204);res.end()})
 await new Promise(r=>s.listen(0,'127.0.0.1',r))
 return s
}
async function release(s){
 if(s.listening) await new Promise(r=>s.close(r))
}
async function pageToken(port){
 const r=await fetch('http://127.0.0.1:'+port+'/')
 assert.equal(r.status,200)
 return (await r.text()).match(/data-token="([^"]+)"/)[1]
}
async function waitReady(port){
 const end=Date.now()+4000
 do{
   try{return await pageToken(port)}catch{await sleep(40)}
 }while(Date.now()<end)
 throw Error('No listener on '+port)
}
async function stop(port,token){
 const origin='http://127.0.0.1:'+port
 const r=await fetch(origin+'/stop',{method:'POST',headers:{origin,'x-magpie-camofox-token':token}})
 assert.equal(r.status,200)
 await r.text()
}

test('concurrent enable shares the listener, explicit stop persists until next enable',async()=>{
 const s=await reserve()
 const port=s.address().port
 await release(s)
 const enable=plugin.server
 await Promise.all(Array.from({length:24},()=>enable({},{port})))
 const first=await waitReady(port)
 const missing=await fetch('http://127.0.0.1:'+port+'/open',{method:'POST',headers:{origin:'http://127.0.0.1:'+port}})
 assert.equal(missing.status,403)
 assert.match(await missing.text(),/X-Magpie-Camofox-Token/)
 await stop(port,first)
 await assert.rejects(pageToken(port))
 await enable({},{port})
 const next=await waitReady(port)
 assert.notEqual(first,next)
 await stop(port,next)
})

test('enable returns immediately and waits out a long conflict without touching the owner',async()=>{
 const s=await reserve()
 const port=s.address().port
 const begin=Date.now()
 try{
   await plugin.server({},{port})
   assert.ok(Date.now()-begin<500)
   await sleep(2200)
   assert.ok(s.listening)
 }
 finally{await release(s)}
 await stop(port,await waitReady(port))
})

test('a transient port conflict clears without another enable',async()=>{
 const s=await reserve()
 const port=s.address().port
 await plugin.server({},{port})
 await sleep(95)
 await release(s)
 await stop(port,await waitReady(port))
})

test('three hosts: take over after 15s without another enable, respect explicit stop',{timeout:35000},async t=>{
 const s=await reserve()
 const port=s.address().port
 await release(s)
 async function host(){
   const child=spawn(process.execPath,['--input-type=module','-e',
     "import plugin from './index.mjs';setInterval(()=>{},60000);await plugin.server({},{port:"+port+"});console.log('ready')"],
     {cwd:fileURLToPath(new URL('.',import.meta.url)),windowsHide:true,stdio:['ignore','pipe','inherit']})
   t.after(()=>{if(child.exitCode===null && !child.killed) child.kill()})
   await once(child.stdout,'data',{signal:AbortSignal.timeout(6000)})
   return child
 }
 const child=await host()
 const before=await waitReady(port)
 const others=await Promise.all([host(),host()])
 await sleep(15000)
 assert.equal(await pageToken(port),before)
 const exited=once(child,'exit')
 child.kill()
 await exited
 const after=await waitReady(port)
 assert.notEqual(before,after)
 await stop(port,after)
 await sleep(2500)
 assert.ok(others.every(c=>c.exitCode===null))
 await assert.rejects(pageToken(port))
 await plugin.server({},{port})
 await stop(port,await waitReady(port))
})

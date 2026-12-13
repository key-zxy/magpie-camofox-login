import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {start} from './index.mjs'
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
 const post=(path,headers={origin},body)=>fetch(origin+path,{method:'POST',headers,body})
 return {s,origin,post,get opened(){return opened},get deleted(){return deleted}}
}

test('loopback, mount, ticket and lifecycle',async t=>{
 const f=await fixture(t)
 const {s,origin,post}=f
 assert.equal((await (await fetch(origin+'/mount')).json()).url,origin+'/')
 for(const path of ['/open','/stop','/claim','/unknown'])
   for(const h of [{},{origin:'null'},{origin:'https://example.com'},{origin:origin+'1'},{origin,'sec-fetch-site':'cross-site'}])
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
   assert.equal(await (await post('/claim',headers)).text(),link)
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

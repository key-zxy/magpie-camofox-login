import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {start} from './index.mjs'
test('loopback, mount, ticket and lifecycle',async t=>{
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
 assert.equal((await (await fetch(origin+'/mount')).json()).url,origin+'/')
 for(const path of ['/open','/stop','/claim','/unknown'])
   for(const h of [{},{origin:'null'},{origin:'https://example.com'},{origin:origin+'1'},{origin,'sec-fetch-site':'cross-site'}])
     assert.equal((await post(path,h)).status,403)
 assert.equal((await post('/open',{origin},'javascript:void(0)')).status,400)
 const link='https://example.org/login'
 assert.equal((await post('/open',{origin},link)).status,200)
 assert.ok(opened.url.startsWith(origin+'/#'))
 const headers={origin,'x-ticket':new URL(opened.url).hash.slice(1)}
 assert.equal(await (await post('/claim',headers)).text(),link)
 assert.equal((await post('/claim',headers)).status,410)
 assert.equal((await post('/open')).status,409)
 assert.equal((await post('/stop')).status,200)
 assert.equal(deleted,'/tabs/abc?userId=magpie')
 assert.equal(s.listening,false)
})

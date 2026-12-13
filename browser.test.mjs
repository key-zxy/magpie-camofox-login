import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer,request} from 'node:http'
import {readFileSync} from 'node:fs'
import {chromium,webkit} from 'playwright'
import {start} from './index.mjs'

const boot=readFileSync(new URL('./page/boot.js',import.meta.url),'utf8')
const root=s=>'http://127.0.0.1:'+s.address().port
async function listen(t,fn){
  const server=createServer(fn)
  await new Promise(r=>server.listen(0,'127.0.0.1',r))
  t.after(()=>server.close())
  return root(server)
}

for(const engine of [chromium,webkit]) test(engine.name()+' sandbox, Web proxy, top-level and hostile frame',async t=>{
  const calls=[]
  const logins=[]
  const channel=await listen(t,async(req,res)=>{
    res.setHeader('Content-Type','text/html; charset=utf-8')
    if(req.url==='/login?state=example'){
      res.setHeader('Set-Cookie','state=example; HttpOnly; Path=/')
      return res.end('<form method="post" action="/confirm"><button>Authorize</button></form>')
    }
    if(req.url==='/confirm' && req.method==='POST'){
      logins.push({origin:req.headers.origin,cookie:req.headers.cookie,token:req.headers['x-magpie-camofox-token']})
      res.writeHead(303,{location:'/done'})
      return res.end()
    }
    if(req.url==='/done') return res.end('<h1>Complete</h1>')
    res.writeHead(404);res.end()
  })
  const loginPort=new URL(channel).port
  const api=await listen(t,async(req,res)=>{
    let data=''
    for await(const c of req) data+=c
    calls.push([req.method,req.url,data && JSON.parse(data)])
    res.end('{"tabId":"test"}')
  })
  const service=await start({port:0,api})
  t.after(()=>service.close())
  const local=root(service)
  const posts=[]
  service.prependListener('request',(req,res)=>{
    if(req.method==='POST') res.on('finish',()=>posts.push([req.headers.origin,res.statusCode]))
  })
  const prefix='/magpie/service/test/'
  const host=await listen(t,(req,res)=>{
    if(req.url.startsWith(prefix)){
      const forward=request(local+'/'+req.url.slice(prefix.length),{
        method:req.method,headers:{...req.headers,host:new URL(local).host}
      },up=>{res.writeHead(up.statusCode,up.headers);up.pipe(res)})
      forward.on('error',()=>{res.writeHead(502);res.end()})
      req.pipe(forward)
      return
    }
    res.setHeader('Content-Type','text/html')
    if(req.url.startsWith('/boot')){
      const remote=req.url.endsWith('web')
      res.end('<p></p><script>window.magpie={ready:Promise.resolve(),service:'+
        JSON.stringify(remote?host+prefix:'')+',options:{get:async()=>({port:'+
        (remote?1:service.address().port)+'})}};'+boot+'</script>')
    } else if(req.url==='/evil'){
      res.end('<p>other site</p>')
    } else res.end('<iframe sandbox="allow-scripts" src="/boot'+req.url+'"></iframe>')
  })
  const browser=await engine.launch()
  t.after(()=>browser.close())
  const page=await browser.newPage()
  page.setDefaultTimeout(6500)
  page.on('pageerror',e=>console.error(e.message))
  page.on('console',m=>{if(m.type()==='error' && !page.url().endsWith('/evil')) console.error(m.text())})
  for(const mode of ['direct','desktop','web']){
    await page.goto(mode==='direct'?local:host+'/'+mode)
    const ui=mode==='direct'?page:page.frameLocator('iframe')
    await ui.locator('input').fill('http://localhost:'+loginPort+'/login?state=example')
    await ui.locator('#open').click()
    await ui.locator('#status').filter({hasText:'已创建标签页'}).waitFor()
    assert.deepEqual(posts.at(-1),[mode==='direct'?local:'null',200])
    assert.equal(calls.at(-1)[1],'/tabs')
    const url=calls.at(-1)[2].url
    assert.ok(url.startsWith(local+'/#'))
    const tab=await browser.newPage()
    await tab.goto(url,{waitUntil:'commit'})
    tab.setDefaultTimeout(5000)
    await tab.locator('form').waitFor()
    assert.equal(tab.url(),local+'/p/'+loginPort+'/login?state=example')
    await tab.locator('button').click()
    await tab.locator('h1').waitFor()
    assert.equal(tab.url(),local+'/p/'+loginPort+'/done')
    assert.deepEqual(logins.at(-1),{origin:channel,cookie:'state=example',token:undefined})
    await tab.close()
    await ui.locator('#close').click()
    await ui.locator('#status').filter({hasText:'已关闭标签页'}).waitFor()
    assert.equal(calls.at(-1)[0],'DELETE')
  }
  await page.goto(host+'/evil')
  await page.setContent('<iframe sandbox="allow-scripts" src="/evil"></iframe>')
  const frame=page.frames()[1]
  const outcome=await frame.evaluate(async u=>{
    const attempt=async (path,options)=>{
      try{return (await fetch(u+path,options)).status}catch{return 'blocked'}
    }
    return [await attempt('/'),await attempt('/open',{method:'POST',body:'bad'}),
      await attempt('/open',{method:'POST',headers:{'x-magpie-camofox-token':'bad'}})]
  },local)
  assert.deepEqual(outcome,['blocked','blocked','blocked'])
  assert.deepEqual(posts.at(-1),['null',403])
  assert.equal(calls.length,6)
})

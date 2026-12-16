import test from 'node:test'
import assert from 'node:assert/strict'
import {chromium} from 'playwright'
import {createServer,request} from 'node:http'
import {mkdtemp} from 'node:fs/promises'
import {readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {start,preferenceStorage} from './index.mjs'
import {renewBrowser} from './renew-client.mjs'

const boot=readFileSync(new URL('./page/boot.js',import.meta.url),'utf8')
const listen=async(t,fn)=>{
 const s=createServer(fn)
 await new Promise(resolve=>s.listen(0,'127.0.0.1',resolve))
 t.after(()=>s.close())
 return 'http://127.0.0.1:'+s.address().port
}

test('Magpie frame: select backend live, persist switch, close via original backend, and preserve manual login',
 {timeout:30000},async t=>{
  const calls=[]
  const api=await listen(t,(req,res)=>{
    calls.push(req.method+' '+req.url)
    if(req.method==='PUT') res.end('{"id":"chrome_tab"}')
    else if(req.method==='POST') res.end('{"tabId":"camo_tab"}')
    else res.end('closed')
  })
  const dir=await mkdtemp(join(tmpdir(),'magpie-ui-smoke-'))
  const prefs=preferenceStorage(dir,38476)
  const config={port:0,browser:'camofox',api,chromeApi:api}
  const service=await start(config,undefined,prefs)
  t.after(()=>service.close())
  const port=service.address().port, origin='http://127.0.0.1:'+port
  const frameHost=await listen(t,(req,res)=>{
    if(req.url.startsWith('/service/')){
      const upstream=request(origin+'/'+req.url.slice('/service/'.length),
        {method:req.method,headers:{...req.headers,host:new URL(origin).host}},up=>{
          res.writeHead(up.statusCode,up.headers);up.pipe(res)
        })
      upstream.on('error',()=>res.writeHead(502).end())
      req.pipe(upstream)
      return
    }
    res.setHeader('Content-Type','text/html; charset=utf-8')
    if(req.url==='/embed'){
      const serviceUrl='http://'+req.headers.host+'/service/'
      return res.end('<script>window.magpie={ready:Promise.resolve(),theme:{mode:"dark"},service:'+JSON.stringify(serviceUrl)+'}</script><script>'+boot+'</script>')
    }
    res.end('<iframe title="Plugin" sandbox="allow-scripts" src="/embed" style="display:block;border:0;width:100%;height:95vh"></iframe>')
  })
  const browser=await chromium.launch({executablePath:process.env.MAGPIE_TEST_CHROME||undefined})
  t.after(()=>browser.close())
  const page=await browser.newPage({viewport:{width:1280,height:760},colorScheme:'light'})
  page.setDefaultTimeout(7000)
  await page.goto(frameHost)
  const frame=page.frameLocator('iframe')
  await frame.getByRole('heading',{name:'远端登录'}).waitFor()
  assert.equal(await frame.locator('html').getAttribute('data-theme'),'dark')
  assert.equal(await frame.locator('body').evaluate(node=>getComputedStyle(node).backgroundColor),'rgb(26, 26, 28)')
  assert.equal(await frame.getByRole('button',{name:/停服务/}).count(),0)
  assert(await frame.getByRole('switch').isChecked())
  const waitStatus=()=>frame.getByText('设置已保存。',{exact:true}).waitFor()
  const openStatus=()=>frame.getByText('标签页已打开',{exact:true}).waitFor()
  await frame.getByRole('button',{name:'用 Camofox 打开'}).click()
  await openStatus()
  await frame.getByRole('radio',{name:/Chrome/}).check()
  await waitStatus()
  await frame.getByText(/新选择将在下次打开时生效/).waitFor()
  await frame.getByRole('button',{name:'关闭标签页'}).click()
  await frame.getByText('待打开',{exact:true}).waitFor()
  assert.match(calls[1],/^DELETE \/tabs\/camo_tab/)
  await frame.getByRole('switch').uncheck()
  await waitStatus()
  const token=(await (await fetch(origin+'/')).text()).match(/data-token="([^"]+)"/)[1]
  const post=(path,body,headers={})=>fetch(origin+path,{method:'POST',body,
    headers:{origin,'X-Magpie-Camofox-Token':token,...headers}})
  assert.equal((await post('/auto-open','https://example.test')).status,403)
  assert.equal((await post('/settings','{"browser":"chrome","autoOpen":true,"api":"http://localhost"}')).status,400)
  assert.equal((await post('/settings','{}',{origin:'https://example.test'})).status,403)
  await frame.getByRole('button',{name:'用 Chrome 打开'}).click()
  await openStatus()
  assert.match(calls[2],/^PUT \/json\/new/)
  await frame.getByRole('button',{name:'关闭标签页'}).click()
  await frame.getByText('待打开',{exact:true}).waitFor()
  assert.equal(calls[3],'GET /json/close/chrome_tab')
  await page.reload()
  await frame.getByRole('button',{name:'用 Chrome 打开'}).waitFor()
  assert.equal(await frame.getByRole('switch').isChecked(),false)
  if(process.env.MAGPIE_UI_PREVIEW) await frame.locator('main').screenshot({path:process.env.MAGPIE_UI_PREVIEW})
  await page.setViewportSize({width:390,height:760})
  assert(await frame.locator('html').evaluate(n=>n.scrollWidth<=n.clientWidth))
  await page.close()
  const restarted=await start(config,undefined,preferenceStorage(dir,38476))
  t.after(()=>restarted.close())
  assert.deepEqual(await renewBrowser({action:'status',port:restarted.address().port}),
    {browser:'chrome',open:false,mode:null})
})

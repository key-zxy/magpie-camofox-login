import test from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {execFile,spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {mkdtemp,readFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {start} from './index.mjs'
import {renewBrowser} from './renew-client.mjs'

async function until(fn){
 for(let i=0;i<100;i++){
  try{const result=await fn();if(result)return result}catch{}
  await sleep(80)
 }
 throw Error('Timed out waiting for the isolated browser or callback')
}

test('real Chrome claims local login pages and posts callbacks for manual and renewal flows',
 {skip:!process.env.MAGPIE_TEST_CHROME,timeout:30000},async t=>{
  // Isolated disposable profile under the Windows temporary directory. Never use the real profile.
  const profile=await mkdtemp(join(tmpdir(),'magpie-chrome-smoke-'))
  const proc=spawn(process.env.MAGPIE_TEST_CHROME,['--headless','--no-first-run','--no-default-browser-check',
    '--disable-background-networking','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
    {stdio:'ignore',windowsHide:true})
  proc.on('error',()=>{})
  t.after(()=>proc.kill())
  const cdpPort=await until(async()=>Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0]))
  const api='http://127.0.0.1:'+cdpPort
  const callbacks=[]
  const issuer=createServer((req,res)=>{
   if(req.method==='GET'){
    const step=new URL(req.url,'http://localhost').searchParams.get('flow')
    res.writeHead(200,{'Content-Type':'text/html'}).end('<form method="POST" action="callback"><input name="flow" value="'+step+'"><button id="continue">OK</button></form>')
   }else{
    let body=''
    req.on('data',c=>body+=c)
    req.on('end',()=>{callbacks.push(body);res.end('authorization completed')})
   }
  })
  await new Promise(resolve=>issuer.listen(0,'127.0.0.1',resolve))
  t.after(()=>issuer.close())
  const plugin=await start({port:0,browser:'chrome',chromeApi:api})
  t.after(()=>plugin.close())
  const port=plugin.address().port, origin='http://127.0.0.1:'+port
  const token=(await (await fetch(origin+'/')).text()).match(/data-token="([^"]+)"/)[1]
  const post=(route,body)=>fetch(origin+route,{method:'POST',headers:{origin,'X-Magpie-Camofox-Token':token},body})
  const target=mode=>'http://127.0.0.1:'+issuer.address().port+'/login?flow='+mode
  const list=async()=>await (await fetch(api+'/json/list')).json()
  async function approve(flow){
   const tab=await until(async()=>(await list()).find(i=>i.type==='page'&&i.url.includes('/p/')&&i.url.includes('flow='+flow)))
   const ws=new WebSocket(tab.webSocketDebuggerUrl)
   try{
    await new Promise((resolve,reject)=>{ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',reject,{once:true})})
    ws.send(JSON.stringify({id:1,method:'Runtime.evaluate',params:{expression:"document.querySelector('#continue')?.click()"}}))
    await until(()=>callbacks.includes('flow='+flow))
   }finally{ws.close()}
  }
  assert.equal((await post('/open',target('manual'))).status,200)
  await approve('manual')
  assert.equal((await post('/close','')).status,200)
  const requestId='chrome-smoke-renewal'
  assert.equal((await renewBrowser({action:'open',requestId,link:target('renewal'),port})).status,'browser_opened')
  await approve('renewal')
  assert.equal((await renewBrowser({action:'close',requestId,port})).status,'closed')
  const result=await promisify(execFile)(process.execPath,[
    fileURLToPath(new URL('./magpie-browser.mjs',import.meta.url)),target('auto')
  ],{env:{...process.env,MAGPIE_BROWSER_LOGIN_PORT:String(port)},timeout:5000})
  assert.equal(result.stdout,'')
  await approve('auto')
  assert.equal((await post('/close','')).status,200)
  assert.deepEqual(callbacks,['flow=manual','flow=renewal','flow=auto'])
})

import {createServer} from 'node:http'
import {randomUUID} from 'node:crypto'
import {readFileSync,writeFileSync,renameSync,mkdirSync,lstatSync,unlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {createLoginProxy} from './proxy.mjs'
import {browserAdapter} from './browser-adapters.mjs'

const page = readFileSync(new URL('./page/login.html',import.meta.url),'utf8')
const js = readFileSync(new URL('./page/login.js',import.meta.url),'utf8')
const tokenHeader='x-magpie-camofox-token'
const id='magpie-remote-browser-login'
const legacyId='magpie-camofox-login'
const healthHeader='x-magpie-page-service'
const routes=new Set(['/open','/claim','/close','/stop','/renew','/renew/close','/auto-open','/settings','/view'])

function allowedLoginTarget(target, raw){
  if(target.username || target.password) return false
  if(target.protocol==='https:') return true
  // Check the literal authority too. URL normalizes 127.1 and numeric IPs.
  return target.protocol==='http:' &&
    (target.hostname==='127.0.0.1' || target.hostname==='localhost') &&
    /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:[/?#]|$)/i.test(raw.trim())
}

export function isTrustedLoopbackRequest(req,port,token){
  const host='127.0.0.1:'+port
  if(req.socket.remoteAddress!=='127.0.0.1' || req.headers.host!==host) return false
  if(req.method!=='POST') return true
  if(!token || req.headers[tokenHeader]!==token) return false
  if(req.headers.origin==='null') return true // opaque frame, authenticated above
  return req.headers.origin==='http://'+host &&
    (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site']==='same-origin')
}

export async function start(options={},onStop=()=>{},storage){
  const sessionKey=randomUUID()
  const token=randomUUID()
  const defaults={browser:options.browser || 'camofox',
    autoOpen:options.autoOpen === undefined || options.autoOpen === true || options.autoOpen === 'true'}
  let settings=storage?.read() || defaults
  const adapter=name=>browserAdapter({...options,browser:name},sessionKey)
  adapter(settings.browser)
  let tab, tabBrowser, pending, proxy, renewal, launchMode, busy=false, stopping=false
  const state=()=>({...settings,open:!!tab,mode:tab?launchMode:null,
    activeBrowser:tab?tabBrowser.name:null})
  const server=createServer(async(req,res)=>{
    const port=req.socket.localPort
    const url='http://127.0.0.1:'+port+'/'
    const nonce=randomUUID()
    const [route,query]=req.url.split('?')
    const theme=new URLSearchParams(query).get('theme')
    const pageTheme=(theme==='light'||theme==='dark')?theme:'auto'
    function send(code,data='',type='text/plain'){
      res.writeHead(code,{'Content-Type':type+'; charset=utf-8','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer',
        // WebKit's opaque frame cannot use 'self'. login.js installs a second,
        // intersecting connect-src for the actual service origin before any fetch.
        'Content-Security-Policy':`default-src 'none'; script-src 'self' http://127.0.0.1:${port} 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self' http://127.0.0.1:${port} http: https:; base-uri 'none'; form-action 'none'`})
      res.end(data)
    }
    if(stopping){
      res.setHeader('Connection','close')
      return send(503,'服务已停止，请重新启用插件')
    }
    if(req.socket.remoteAddress!=='127.0.0.1' || req.headers.host!=='127.0.0.1:'+port)
      return send(403,'回环地址或 Host 无效')
    if(route.startsWith('/p/') || proxy?.fromLoginPage(req)){
      if(!proxy) return send(403,'没有已授权的本地登录页')
      return proxy.forward(req,res,send)
    }
    if(!isTrustedLoopbackRequest(req,port,token))
      return send(403,'请求被拒绝，请检查 Host、Origin 和 X-Magpie-Camofox-Token。服务重启后请刷新页面获取新令牌。')
    if(req.method==='HEAD' && route==='/health'){
      res.setHeader(healthHeader,legacyId+'/1:'+port)
      return send(204)
    }
    if(req.method==='GET'){
      // Never enable CORS on the HTML containing the per-start secret.
      if(route==='/') return send(200,page.replace('data-theme="auto"','data-theme="'+pageTheme+'"').replace('<!--APP-->',()=>`<script nonce="${nonce}" data-token="${token}" data-browser="${settings.browser}" data-auto-open="${settings.autoOpen}" data-mode="${launchMode||''}" data-active="${tabBrowser?.name||''}">${js}</script>`),'text/html')
      if(route==='/status') return send(200,JSON.stringify({browser:settings.browser,open:!!tab,mode:tab?launchMode:null}),'application/json')
      if(route==='/mount') return send(200,JSON.stringify({url,port,open:!!tab}),'application/json')
      return send(404)
    }
    if(req.method==='OPTIONS' || req.method==='POST'){
      if(!routes.has(route)) return send(404)
      if(req.headers.origin==='null'){
        res.setHeader('Access-Control-Allow-Origin','null')
        res.setHeader('Vary','Origin')
        if(req.method==='OPTIONS'){
          const headers=(req.headers['access-control-request-headers']||'').toLowerCase().split(',').map(h=>h.trim())
          if(req.headers['access-control-request-method']!=='POST' || !headers.includes(tokenHeader)) return send(403)
          res.setHeader('Access-Control-Allow-Methods','POST')
          res.setHeader('Access-Control-Allow-Headers',tokenHeader+', content-type, x-ticket, x-renewal-id')
          return send(204)
        }
      }
    }
    if(req.method!=='POST') return send(405)
    if(route==='/claim'){
      if(pending && Date.now()>=pending.until) pending=null
      if(!pending || req.headers['x-ticket']!==pending.id) return send(410)
      const target=pending.target
      pending=null
      if(target.protocol==='https:') return send(200,target.href)
      proxy=createLoginProxy(target,url,res)
      return send(200,proxy.href)
    }
    if(route==='/view') return send(200,JSON.stringify(state()),'application/json')
    if(route==='/auto-open'){
      if(req.headers.origin!=='http://127.0.0.1:'+port)
        return send(403,JSON.stringify({status:'untrusted_origin'}),'application/json')
      if(!settings.autoOpen) return send(403,JSON.stringify({status:'auto_open_disabled'}),'application/json')
    }
    if(busy) return send(409,'正在处理，请稍后重试')
    busy=true
    try{
      if(route==='/settings'){
        let raw=''
        req.setEncoding('utf8')
        for await(const chunk of req){ raw+=chunk; if(raw.length>512) return send(413) }
        let next
        try{
          next=JSON.parse(raw)
          if(!validPreferences(next)) return send(400,'仅支持选择 Chrome / Camofox 和开启 / 关闭接管')
          adapter(next.browser)
        }catch{return send(400,'浏览器设置无效，请检查插件连接选项')}
        try{storage?.write(next)}catch{return send(500,'无法保存偏好，请检查插件数据目录权限')}
        settings=next
        return send(200,JSON.stringify(state()),'application/json')
      }
      if(route==='/stop' || route==='/close' || route==='/renew/close'){
        if(route==='/renew/close' && (!renewal || renewal!==req.headers['x-renewal-id'])) return send(409,'没有匹配的续期任务')
        if(route==='/close' && renewal) return send(409,'自动续期正在使用标签页，请由续期程序结束任务')
        if(tab) await tabBrowser.close(tab)
        proxy?.close()
        proxy=pending=tab=tabBrowser=renewal=launchMode=null
        if(route==='/renew/close') return send(200,JSON.stringify({status:'closed'}),'application/json')
        if(route==='/close') return send(200,'已关闭标签页，可以再次打开')
        try{onStop()}catch{
          return send(500,'无法写入停服标记，请检查宿主临时目录权限。服务仍在运行。')
        }
        stopping=true
        res.setHeader('Connection','close')
        send(200,'已停止本地服务。再次使用请在 Magpie 中禁用并重新启用插件。')
        server.close()
        server.closeIdleConnections?.()
        return
      }
      const renew=route==='/renew', auto=route==='/auto-open'
      if(route!=='/open' && !renew && !auto) return send(404)
      const browser=tabBrowser || adapter(settings.browser)
      const requestId=req.headers['x-renewal-id']
      if(renew && (typeof requestId!=='string' || !/^[\w-]{16,128}$/.test(requestId))) return send(400,'续期请求缺少合法的 X-Renewal-Id')
      const opened=()=>send(202,JSON.stringify({status:'browser_opened',browser:browser.name,requestId}),'application/json')
      if(tab && renew && renewal===requestId) return opened()
      if(tab) return send(409,'已有登录或续期标签页，请勿并发打开')
      let link=''
      req.setEncoding('utf8')
      for await(const chunk of req){
        link+=chunk
        if(link.length>16384) return send(413)
      }
      if((renew || auto) && !link.trim()) return send(400,'缺少授权链接')
      let target
      try{if(link) target=new URL(link)}catch{return send(400,'链接格式错误')}
      if(target && !allowedLoginTarget(target,link))
        return send(400,'请使用 HTTPS，或使用主机为 127.0.0.1 或 localhost 的 HTTP 链接。链接不能含用户名或密码。')
      if(target?.protocol==='http:'){
        const dest=Number(target.port||80)
        const protectedPorts=[port,9222,9377]
        for(const address of [browser.api,options.api,options.chromeApi]){
          if(!address) continue
          try{
            const endpoint=new URL(address)
            if(['127.0.0.1','localhost'].includes(endpoint.hostname))
              protectedPorts.push(Number(endpoint.port||(endpoint.protocol==='https:'?443:80)))
          }catch{}
        }
        if(!dest || protectedPorts.includes(dest))
          return send(400,'不能反代插件自身或浏览器控制端口')
      }
      if(target) pending={id:randomUUID(),target,until:Date.now()+120000}
      tab=await browser.open(url+(target?'#'+pending.id:''))
      tabBrowser=browser
      renewal=renew?requestId:null
      launchMode=renew?'renewal':(auto?'auto':'manual')
      if(renew) return opened()
      if(auto) return send(202,JSON.stringify({status:'browser_opened',browser:browser.name}),'application/json')
      send(200,'已创建标签页，请在远端 '+(browser.name==='chrome'?'Chrome':'Camofox')+' 中继续登录')
    }catch{
      if(!tab){proxy?.close();proxy=pending=null}
      send(502,'请检查远端浏览器和私有连接。请求超时后请核对远端标签页。')
    }finally{busy=false}
  })
  server.requestTimeout=30000
  await new Promise((resolve,reject)=>{
    server.once('error',reject)
    server.listen(Number(options.port??38476),'127.0.0.1',()=>{
      server.off('error',reject)
      resolve()
    })
  })
  server.unref()
  return server
}

function validPreferences(value){
  return !!value && !Array.isArray(value) && Object.keys(value).length===2 &&
    ['chrome','camofox'].includes(value.browser) && typeof value.autoOpen==='boolean'
}

function stateDirectory(uid=process.getuid?.()){
  return process.env.MAGPIE_BROWSER_STATE_DIR || join(tmpdir(),id+'-'+(uid??'user'))
}

export function preferenceStorage(dir,port){
  const uid=process.getuid?.()
  mkdirSync(dir,{recursive:true,mode:0o700})
  const info=lstatSync(dir)
  if(!info.isDirectory() || (uid!==undefined && (info.uid!==uid || (info.mode&0o077))))
    throw Error('Unsafe browser preferences directory')
  const file=join(dir,'preferences-'+port+'.json')
  return {
    read(){
      let raw
      try{
        const st=lstatSync(file)
        if(!st.isFile() || st.size>512 || (uid!==undefined && st.uid!==uid)) throw Error('Unsafe preferences file')
        raw=readFileSync(file,'utf8')
      }catch(e){if(e.code==='ENOENT') return;throw e}
      const result=JSON.parse(raw)
      if(!validPreferences(result)) throw Error('Invalid browser preferences')
      return result
    },
    write(value){
      if(!validPreferences(value)) throw Error('Invalid browser preferences')
      const next=file+'.'+randomUUID()
      writeFileSync(next,JSON.stringify(value),{flag:'wx',mode:0o600})
      try{renameSync(next,file)}catch(e){unlinkSync(next);throw e}
    }
  }
}

// Each enable remembers the most recent explicit stop. A crash does not
// change this value. Replacing the file cancels all older standby processes.
function stopMarker(port){
  const uid=process.getuid?.()
  const dir=stateDirectory(uid)
  mkdirSync(dir,{recursive:true,mode:0o700})
  const info=lstatSync(dir)
  if(!info.isDirectory() || (uid!==undefined && (info.uid!==uid || (info.mode&0o077))))
    throw Error('Unsafe Camofox Login state directory')
  const file=join(dir,port+'.stop')
  function read(){
    try{return readFileSync(file,'utf8')}
    catch(e){if(e.code==='ENOENT') return ''; throw e}
  }
  const initial=read()
  return {
    current:()=>read()===initial,
    stop(){
      const next=file+'.'+randomUUID()
      writeFileSync(next,randomUUID(),{flag:'wx',mode:0o600})
      try{renameSync(next,file)}catch(e){unlinkSync(next);throw e}
    }
  }
}

const slot=Symbol.for('key-zxy.magpie-remote-browser-login.supervisors')
const listeners=globalThis[slot]??=new Map()

async function supervise(port,options,record){
  const active=()=>listeners.get(port)===record && record.marker.current()
  let wait=80
  while(active()){
    try{
      const server=await start(options,record.marker.stop,record.storage)
      // The previous owner may have stopped while listen() was in flight.
      try{if(!active()){server.close();return}}
      catch(e){server.close();throw e}
      await new Promise(resolve=>server.once('close',resolve))
      wait=80
    }catch(e){
      if(e.code!=='EADDRINUSE') throw e
    }
    if(!active()) return
    await delay(wait+Math.floor(Math.random()*60),undefined,{ref:false})
    wait=Math.min(1000,wait*2)
  }
}

export default {
  id,
  async server(input,options={}){
    const port=Number(options.port??38476)
    if(!Number.isInteger(port)||port<1||port>65535) throw Error('Invalid remote browser login port')
    browserAdapter(options)
    if(listeners.get(port)?.marker.current()) return {}
    const record={marker:stopMarker(port),storage:preferenceStorage(stateDirectory(),port)}
    listeners.set(port,record)
    supervise(port,{...options,port},record)
      .catch(e=>console.error('['+id+'] listener failed on '+port,e.code||e.message))
      .finally(()=>{if(listeners.get(port)===record) listeners.delete(port)})
    return {}
  }
}

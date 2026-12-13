import {createServer} from 'node:http'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'

const page = readFileSync(new URL('./page/login.html',import.meta.url),'utf8')
const js = readFileSync(new URL('./page/login.js',import.meta.url),'utf8')
const tokenHeader='x-magpie-camofox-token'
const id='magpie-camofox-login'
const healthHeader='x-magpie-page-service'
const routes=new Set(['/open','/claim','/close','/stop'])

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

export async function start(options={}){
  const api=new URL(options.api || 'http://127.0.0.1:9377')
  if(api.protocol!=='https:' && !(api.protocol==='http:' && api.hostname==='127.0.0.1'))
    throw Error('Use HTTPS or a loopback API tunnel')
  const userId=options.userId || 'magpie'
  const sessionKey=randomUUID()
  const token=randomUUID()
  let tab, pending, busy=false, stopping=false
  async function call(path,body){
    const key=process.env.MAGPIE_CAMOFOX_KEY
    const r=await fetch(new URL(path,api),{
      method:body?'POST':'DELETE', redirect:'error', signal:AbortSignal.timeout(20000),
      headers:{'Content-Type':'application/json',...(key?{Authorization:'Bearer '+key}:{})},
      body:JSON.stringify(body)
    })
    if(!r.ok && !(r.status===404 && !body)) throw Error('API')
    if(body) return (await r.json()).tabId
  }
  const server=createServer(async(req,res)=>{
    const port=req.socket.localPort
    const url='http://127.0.0.1:'+port+'/'
    const nonce=randomUUID()
    const route=req.url.split('?')[0]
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
    if(!isTrustedLoopbackRequest(req,port,token))
      return send(403,'请求被拒绝，请检查 Host、Origin 和 X-Magpie-Camofox-Token。服务重启后请刷新页面获取新令牌。')
    if(req.method==='HEAD' && route==='/health'){
      res.setHeader(healthHeader,id+'/1:'+port)
      return send(204)
    }
    if(req.method==='GET'){
      // Never enable CORS on the HTML containing the per-start secret.
      if(route==='/') return send(200,page.replace('<!--APP-->',()=>`<script nonce="${nonce}" data-token="${token}">${js}</script>`),'text/html')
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
          res.setHeader('Access-Control-Allow-Headers',tokenHeader+', content-type, x-ticket')
          return send(204)
        }
      }
    }
    if(req.method!=='POST') return send(405)
    if(route==='/claim'){
      if(pending && Date.now()>=pending.until) pending=null
      if(!pending || req.headers['x-ticket']!==pending.id) return send(410)
      const link=pending.link
      pending=null
      return send(200,link)
    }
    if(busy) return send(409,'正在处理，请稍后重试')
    busy=true
    try{
      if(route==='/stop' || route==='/close'){
        if(tab) await call('/tabs/'+encodeURIComponent(tab)+'?userId='+encodeURIComponent(userId))
        pending=tab=null
        if(route==='/close') return send(200,'已关闭标签页，可以再次打开')
        stopping=true
        res.setHeader('Connection','close')
        send(200,'已停止本地服务。再次使用请在 Magpie 中禁用并重新启用插件。')
        server.close()
        server.closeIdleConnections?.()
        return
      }
      if(route!=='/open') return send(404)
      if(tab) return send(409,'已有标签页，请先关闭标签页')
      let link=''
      req.setEncoding('utf8')
      for await(const chunk of req){
        link+=chunk
        if(link.length>16384) return send(413)
      }
      let target
      try{if(link) target=new URL(link)}catch{return send(400,'链接格式错误')}
      if(target && !allowedLoginTarget(target,link))
        return send(400,'请使用 HTTPS，或使用主机为 127.0.0.1 或 localhost 的 HTTP 链接。链接不能含用户名或密码。')
      if(target) pending={id:randomUUID(),link:target.href,until:Date.now()+120000}
      const id=await call('/tabs',{userId,sessionKey,url:url+(target?'#'+pending.id:'')})
      if(typeof id!=='string'|| !/^[\w-]+$/.test(id)) throw Error('tabId')
      tab=id
      send(200,'已创建标签页，请通过 VNC 在远端 Camofox 中继续登录')
    }catch{
      pending=null
      send(502,'请检查 Camofox API 和隧道。请求超时后请核对远端标签页。')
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

async function isPeer(port){
  try{
    const r=await fetch('http://127.0.0.1:'+port+'/health',{
      method:'HEAD',redirect:'error',signal:AbortSignal.timeout(250),
      headers:{connection:'close'}
    })
    return r.status===204 && r.headers.get(healthHeader)===id+'/1:'+port
  }catch{return false}
}

async function bindOrShare(options,port){
  // A host being disabled may still own the socket. Give it time to exit.
  // Never close a peer, forward secrets to it or silently choose another port.
  const waits=[50,100,200,350]
  for(let attempt=0;;attempt++){
    try{return await start(options)}
    catch(err){
      if(err.code!=='EADDRINUSE' || !port) throw err
      if(await isPeer(port)){
        await delay(75)
        if(await isPeer(port)) return null
      }
      if(attempt===waits.length)
        throw new Error('127.0.0.1:'+port+' 已被占用，无法确认是兼容的 Camofox Login 服务',{cause:err})
      await delay(waits[attempt])
    }
  }
}

const slot=Symbol.for('key-zxy.magpie-camofox-login.listeners')
const listeners=globalThis[slot]??=new Map()
export default {
  id,
  server:async function enable(input,options={}){
    const port=Number(options.port??38476)
    // Publish the in-flight promise before yielding, even on the first call.
    let task=listeners.get(port)
    if(!task){
      const forget=()=>{if(listeners.get(port)===task) listeners.delete(port)}
      task=bindOrShare(options,port).then(server=>{
        if(server?.listening) server.once('close',forget)
        else forget() // A peer may stop. Probe again on the next enable.
        return server
      },err=>{forget();throw err})
      listeners.set(port,task)
    }
    const owned=await task
    if(owned && !owned.listening && listeners.get(port)===task){
      listeners.delete(port)
      return enable(input,options)
    }
    return {}
  }
}

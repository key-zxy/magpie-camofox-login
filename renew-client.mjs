import {pathToFileURL} from 'node:url'

export async function renewBrowser({action, requestId, link, port=38476}) {
  port=Number(port)
  if (!Number.isInteger(port) || port<1 || port>65535) throw Error('Invalid loopback port')
  if (!['open','close','status'].includes(action)) throw Error('Expected open, close or status')
  if (action!=='status' && (typeof requestId!=='string' || !/^[\w-]{16,128}$/.test(requestId))) throw Error('Invalid renewal request ID')
  if (action==='open' && (typeof link!=='string' || !link.trim() || link.length>16384)) throw Error('Invalid login URL')
  const origin='http://127.0.0.1:'+port
  const init={redirect:'error',signal:AbortSignal.timeout(25000)}
  if (action==='status'){
    const r=await fetch(origin+'/status',init)
    if(!r.ok) throw Error('Bridge status returned HTTP '+r.status)
    return r.json()
  }
  const page=await fetch(origin+'/',init)
  const token=page.ok && (await page.text()).match(/data-token="([\w-]+)"/)?.[1]
  if(!token) throw Error('Bridge token unavailable')
  const r=await fetch(origin+(action==='open'?'/renew':'/renew/close'),{...init,method:'POST',
    headers:{Origin:origin,'X-Magpie-Camofox-Token':token,'X-Renewal-Id':requestId},body:action==='open'?link.trim():''})
  if (!r.ok) throw Error('Browser renewal bridge returned HTTP '+r.status)
  return r.json()
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    const [action,requestId]=process.argv.slice(2)
    let link=''
    if(action==='open'){
      process.stdin.setEncoding('utf8')
      for await(const chunk of process.stdin){
        link+=chunk
        if(link.length>16384) throw Error('Login URL too long')
      }
    }
    const result=await renewBrowser({action,requestId,link,port:process.env.MAGPIE_BROWSER_LOGIN_PORT})
    process.stdout.write(JSON.stringify(result)+'\n')
  }catch(e){
    process.stderr.write(e.message+'\n')
    process.exitCode=1
  }
}

#!/usr/bin/env node
// BROWSER entrypoint for Magpie. Do not log the URL or fall back to another browser.
const fail = message => { process.stderr.write(message+'\n'); process.exitCode=1 }
try {
  const port=Number(process.env.MAGPIE_BROWSER_LOGIN_PORT ?? 38476)
  const link=process.argv[2]?.trim()
  if (process.argv.length!==3 || !link || link.length>16384 ||
      !Number.isInteger(port) || port<1 || port>65535) throw Error('Invalid browser URL or bridge port')
  const origin='http://127.0.0.1:'+port
  const init={redirect:'error',signal:AbortSignal.timeout(25000)}
  const page=await fetch(origin+'/',init)
  const token=page.ok && (await page.text()).match(/data-token="([\w-]+)"/)?.[1]
  if(!token) throw Error('Browser bridge token unavailable')
  const r=await fetch(origin+'/auto-open',{...init,method:'POST',
    headers:{Origin:origin,'X-Magpie-Camofox-Token':token},body:link})
  if (r.status===403 && (await r.json().catch(()=>null))?.status==='auto_open_disabled'){
    throw Error('Automatic browser forwarding is disabled; use manual login or --no-open')
  }
  if(r.status!==202 || (await r.json().catch(()=>null))?.status!=='browser_opened')
    throw Error('Browser bridge returned HTTP '+r.status)
}catch(e){fail('Magpie remote browser: '+e.message)}

(async()=>{
  try{await window.magpie?.ready}catch{}
  const service=window.magpie?.service
  if(typeof service==='string' && /^https?:\/\//i.test(service)){
    location.replace(service)
    return
  }
  if(/^https?:$/.test(location.protocol) && !['localhost','127.0.0.1','[::1]'].includes(location.hostname)){
    document.querySelector('p').textContent='远端 Magpie 未提供页面转发地址，请检查版本和插件服务设置。'
    return
  }
  const options = await Promise.resolve().then(()=>window.magpie?.options?.get?.()).catch(()=>null)
  const port = Number(options?.port ?? 38476)
  if(Number.isInteger(port) && port>0 && port<=65535)
    location.replace('http://127.0.0.1:'+port+'/')
})()


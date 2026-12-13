(async()=>{
  const options = await Promise.resolve().then(()=>window.magpie?.options?.get?.()).catch(()=>null)
  const port = Number(options?.port ?? 3496)
  if(Number.isInteger(port) && port>0 && port<=65535)
    location.replace('http://127.0.0.1:'+port+'/')
})()


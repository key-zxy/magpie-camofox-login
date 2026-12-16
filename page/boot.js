(async()=>{
  try{await window.magpie?.ready}catch{}
  function themed(url){
    const target=new URL(url)
    const theme=window.magpie?.theme
    const explicit=typeof theme==='string'?theme:(theme?.mode||theme?.appearance||theme?.scheme)
    if(explicit==='dark'||explicit==='light') target.searchParams.set('theme',explicit)
    else if(typeof theme?.dark==='boolean') target.searchParams.set('theme',theme.dark?'dark':'light')
    else if(typeof matchMedia==='function') target.searchParams.set('theme',matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')
    return target.href
  }
  const service=window.magpie?.service
  if(typeof service==='string' && /^https?:\/\//i.test(service)){
    location.replace(themed(service))
    return
  }
  if(/^https?:$/.test(location.protocol) && !['localhost','127.0.0.1','[::1]'].includes(location.hostname)){
    document.querySelector('p').textContent='远端 Magpie 未提供页面转发地址，请检查版本和插件服务设置。'
    return
  }
  const options = await Promise.resolve().then(()=>window.magpie?.options?.get?.()).catch(()=>null)
  const port = Number(options?.port ?? 38476)
  if(Number.isInteger(port) && port>0 && port<=65535)
    location.replace(themed('http://127.0.0.1:'+port+'/'))
})()


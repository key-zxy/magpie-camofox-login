const $=s=>document.querySelector(s)
const statusLine=$('#status')
const buttons=document.querySelectorAll('button')
statusLine.textContent='转发地址 '+location.origin
async function action(path){
  buttons.forEach(b=>b.disabled=true)
  statusLine.textContent='正在处理…'
  try{
    const r=await fetch('/'+path,{method:'POST',body:path==='open'?$('input').value.trim():''})
    statusLine.textContent=await r.text() || '请求失败 '+r.status
    if(r.ok && path==='stop') return
    if(r.ok) $('input').value=''
  }catch{statusLine.textContent='服务不可达，请检查转发或重新启用插件'}
  buttons.forEach(b=>b.disabled=false)
}
$('#open').onclick=()=>action('open')
$('#stop').onclick=()=>action('stop')
if(location.hash){
  $('section').hidden=true
  const ticket=location.hash.slice(1)
  history.replaceState(null,'','/')
  fetch('/claim',{method:'POST',headers:{'X-Ticket':ticket}}).then(async r=>{
    if(!r.ok) throw Error()
    const a=$('a')
    a.href=await r.text()
    a.textContent='继续登录 · '+a.origin
    a.hidden=false
    statusLine.textContent=a.protocol==='http:'?'请确认登录端口已转发，并核对下方地址':'请核对授权域名后继续'
  }).catch(()=>statusLine.textContent='票据已使用或已过期，请重新打开')
}

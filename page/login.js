// Restrict the sandboxed page's fetches to the actual Magpie service origin.
const base=new URL(location.href)
const ticket=base.hash.slice(1)
base.hash=base.search=''
if(!base.pathname.endsWith('/')) base.pathname+='/'
const policy=document.createElement('meta')
policy.httpEquiv='Content-Security-Policy'
policy.content="connect-src "+base.origin
document.head.append(policy)

const {token,browser,autoOpen,mode,active}=document.currentScript.dataset
const $=s=>document.querySelector(s)
const names={chrome:'Chrome',camofox:'Camofox'}
const modes={auto:'CLI 转接',renewal:'自动续期',manual:'手动登录'}
const radios=[...document.querySelectorAll('input[name=browser]')]
const takeover=$('#takeover'), input=$('#input'), open=$('#open'), close=$('#close')
let state={browser,autoOpen:autoOpen==='true',open:!!active,mode,activeBrowser:active}
let acting=false, revision=0
function post(path,body='',headers={}){
  const target=new URL(base)
  target.pathname+=path
  return fetch(target,{method:'POST',body,redirect:'error',
    headers:{...headers,'x-magpie-camofox-token':token}})
}
function render(){
  for(const radio of radios){radio.checked=radio.value===state.browser;radio.disabled=acting}
  takeover.checked=state.autoOpen
  takeover.disabled=acting
  input.disabled=acting||state.open
  open.disabled=acting||state.open
  open.textContent='用 '+names[state.browser]+' 打开'
  close.disabled=acting||!state.open||state.mode==='renewal'
  const badge=$('#badge')
  badge.dataset.open=String(state.open)
  badge.textContent=state.open?'标签页已打开':'待打开'
  const detail=$('#active')
  detail.hidden=!state.open
  detail.textContent=state.open?('当前：'+names[state.activeBrowser]+' · '+modes[state.mode]+
    (state.mode==='renewal'?'。由续期程序关闭。':state.browser!==state.activeBrowser?'。新选择将在下次打开时生效。':'')):''
}
function message(text,error=false){
  const el=$('#status')
  el.textContent=text
  el.dataset.error=String(error)
}
async function refresh(){
  if(acting) return
  const observed=revision
  try{
    const r=await post('view')
    if(!r.ok) return
    const latest=await r.json()
    if(!acting && revision===observed){state=latest;render()}
  }catch{}
}
async function action(path,body){
  if(acting) return
  acting=true
  revision++
  for(const control of [...radios,takeover,input,open,close]) control.disabled=true
  message(path==='settings'?'正在保存…':'正在处理…')
  try{
    const r=await post(path,body)
    if(!r.ok){message(await r.text()||'请求失败 '+r.status,true);return}
    if(path==='settings'){state=await r.json();message('设置已保存。')}
    else{
      message(await r.text())
      if(path==='open') input.value=''
    }
  }catch{message('无法连接插件服务，请检查 Magpie 的页面转发。',true)}
  finally{acting=false;render(); if(path!=='settings') await refresh()}
}
function save(){
  const browser=radios.find(r=>r.checked)?.value
  if(browser) void action('settings',JSON.stringify({browser,autoOpen:takeover.checked}))
}
if(ticket){
  $('#wrap').hidden=true
  $('#handoff').hidden=false
  const clean=new URL(location.href)
  clean.hash=''
  try{history.replaceState(null,'',clean.href)}catch{}
  post('claim','',{'X-Ticket':ticket}).then(async r=>{
    if(!r.ok) throw Error()
    const a=$('#handoff a')
    a.href=await r.text()
    a.textContent='如果没有跳转，点此继续登录'
    a.hidden=false
    location.replace(a.href)
  }).catch(()=>$('#handoff-status').textContent='登录链接已使用或过期，请回到 Magpie 重新打开。')
}else{
  radios.forEach(r=>r.addEventListener('change',save))
  takeover.addEventListener('change',save)
  open.addEventListener('click',()=>void action('open',input.value.trim()))
  input.addEventListener('keydown',event=>{
    if(event.key==='Enter' && !event.isComposing){event.preventDefault();void action('open',input.value.trim())}
  })
  $('#login-form').addEventListener('submit',event=>event.preventDefault())
  close.addEventListener('click',()=>void action('close',''))
  render()
  window.addEventListener('focus',refresh)
  setInterval(()=>{if(!document.hidden) void refresh()},4000)
}

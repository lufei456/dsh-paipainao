/* 宿主适配层：默认走 DSH /paipainao/api 与 localStorage；Antigravity 下由 bridge 预挂载 window.__PPN_HOST__。 */
const ppnDefaultHost={
 hasRemoteStorage:false,
 hostLabel:'DeepSeek Harness',
 async getConfig(){
  const response=await fetch('api/config',{credentials:'same-origin',cache:'no-store'});
  let info={};try{info=await response.json()}catch{}
  if(!response.ok||!info.ready)throw Error(info.message||('HTTP '+response.status));
  return info;
 },
 async chat(payload,signal){
  const response=await fetch('api/chat',{method:'POST',redirect:'error',credentials:'same-origin',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
  let result={};try{result=await response.json()}catch{}
  if(!response.ok||!result.ok)throw Error(result.message||String(response.status));
  return result;
 },
 async loadState(){return null},
 async saveState(){},
 async clearState(){}
};
function ppnHost(){return window.__PPN_HOST__||ppnDefaultHost}
function ppnEnsureModal(){
 let dlg=document.getElementById('ppnModal');
 if(!dlg){
  dlg=document.createElement('dialog');
  dlg.id='ppnModal';
  dlg.style.cssText='max-width:min(420px,92vw);padding:22px 24px;border:2px solid #e7cfb1;border-radius:20px;background:linear-gradient(135deg,#fffdf6,#fff4e1);color:#563729;box-shadow:0 6px #cd9d6b,0 20px 60px #32170766';
  dlg.innerHTML='<form method="dialog" style="display:flex;flex-direction:column;gap:12px"><p id="ppnModalMsg" style="margin:0;min-height:0;font-size:16px;line-height:1.6;white-space:pre-line"></p><input id="ppnModalInput" class="form1" maxlength="240" hidden><div style="display:flex;justify-content:flex-end;gap:10px;margin-top:4px"><button type="button" id="ppnModalCancel" style="font:600 15px system-ui;padding:9px 16px;border-radius:14px;background:#f3e5cf;color:#563729">取消</button><button type="submit" id="ppnModalOk" style="font:600 15px system-ui;padding:9px 16px;border-radius:14px;background:#b6dbbf;color:#254737;box-shadow:0 2px #87b893">确定</button></div></form>';
  document.body.appendChild(dlg);
 }
 return dlg;
}
function ppnConfirm(message){
 return new Promise(resolve=>{
  const dlg=ppnEnsureModal();
  const msg=dlg.querySelector('#ppnModalMsg'),inp=dlg.querySelector('#ppnModalInput'),cancel=dlg.querySelector('#ppnModalCancel'),form=dlg.querySelector('form');
  msg.textContent=String(message||'');
  inp.hidden=true;inp.value='';
  let done=false;
  const finish=val=>{if(done)return;done=true;dlg.removeEventListener('cancel',onCancel);form.onsubmit=null;cancel.onclick=null;if(dlg.open)dlg.close();resolve(val)};
  const onCancel=e=>{e.preventDefault();finish(false)};
  cancel.onclick=()=>finish(false);
  form.onsubmit=e=>{e.preventDefault();finish(true)};
  dlg.addEventListener('cancel',onCancel);
  if(!dlg.open)dlg.showModal();
  dlg.querySelector('#ppnModalOk').focus();
 });
}
function ppnPrompt(message,initialValue=''){
 return new Promise(resolve=>{
  const dlg=ppnEnsureModal();
  const msg=dlg.querySelector('#ppnModalMsg'),inp=dlg.querySelector('#ppnModalInput'),cancel=dlg.querySelector('#ppnModalCancel'),form=dlg.querySelector('form');
  msg.textContent=String(message||'');
  inp.hidden=false;inp.value=String(initialValue||'');
  let done=false;
  const finish=val=>{if(done)return;done=true;dlg.removeEventListener('cancel',onCancel);form.onsubmit=null;cancel.onclick=null;if(dlg.open)dlg.close();resolve(val)};
  const onCancel=e=>{e.preventDefault();finish(null)};
  cancel.onclick=()=>finish(null);
  form.onsubmit=e=>{e.preventDefault();finish(inp.value)};
  dlg.addEventListener('cancel',onCancel);
  if(!dlg.open)dlg.showModal();
  inp.focus();inp.select();
 });
}
let dshAI={state:'loading',model:'',provider:'',hostLabel:ppnHost().hostLabel||'DeepSeek Harness',app:'',mode:'',hasApiKey:false,apiKeyMasked:'',restModel:'gemini-2.5-flash',message:''};
function ppnNormalizeChatList(list){
 if(!Array.isArray(list))return [];
 return list.filter(u=>u&&(u.role==='user'||u.role==='assistant')&&typeof u.content==='string'&&u.content.trim()).slice(-200).map(u=>({role:u.role,content:u.content.slice(0,4000)}));
}
function syncChatHistory(){
 if(typeof db==='undefined'||!db||!db.saveChat)return;
 db.chatHistory=ppnNormalizeChatList(chat);
 save();
}
function restoreChatHistory(){
 if(typeof db==='undefined'||!db||!db.saveChat||chat.length)return;
 const saved=ppnNormalizeChatList(db.chatHistory);
 if(saved.length)chat=saved;
}
let ppnHydrated=false;
async function hydrateHostState(){
 if(ppnHydrated)return;
 const host=ppnHost();
 if(!host.hasRemoteStorage)return;
 ppnHydrated=true;
 try{
  const remote=await host.loadState();
  if(remote&&typeof remote==='object'&&!Array.isArray(remote)){
   const base=fresh();
   db=Object.assign(base,remote);
   db.chatHistory=ppnNormalizeChatList(db.chatHistory);
   if(typeof task!=='undefined'&&task)task.value=db.task||'';
   if(typeof refreshNext==='function')refreshNext();
   if(typeof mode!=='undefined')mode=db.mode||base.mode;
   if(typeof goal!=='undefined')goal=db.goal||base.goal;
   if(typeof breakMs!=='undefined')breakMs=db.rest||base.rest;
   const setupBtn=document.querySelector('#setup');
   if(setupBtn&&typeof fmt==='function')setupBtn.textContent=(mode==='down'?fmt(goal):'正计时')+' ⌄';
   if(typeof player!=='undefined'&&player)player.volume=typeof db.volume==='number'?db.volume:base.volume;
   if(typeof song!=='undefined'&&typeof db.track==='number')song=db.track;
   if(db.saveChat&&!chat.length&&db.chatHistory.length)chat=db.chatHistory.map(u=>({...u}));
   if(typeof desk!=='undefined'&&desk.open){
    if(tab==='交流'&&typeof chatPage==='function')chatPage();
    else if(tab==='设置'&&typeof settings==='function')settings();
    else if(tab==='便条'&&typeof memoBoard==='function')memoBoard();
    else if(tab==='回顾'&&typeof review==='function')review();
   }
  }
 }catch(error){
  console.warn('hydrateHostState failed:',error);
 }
}
async function refreshDshAI(showLoading=true){
 const host=ppnHost();
 const fallbackLabel=host.hostLabel||'DeepSeek Harness';
 if(showLoading){
  dshAI={...dshAI,state:'loading',model:'',provider:'',hostLabel:fallbackLabel,message:''};
  if(typeof desk!=='undefined'&&desk.open){if(tab==='交流')chatPage();else if(tab==='设置')settings()}
 }
 try{
  const info=await host.getConfig();
  const meta={
   hostLabel:(info&&info.hostLabel)||fallbackLabel,
   app:(info&&info.app)||'',
   mode:(info&&info.mode)||'',
   hasApiKey:Boolean(info&&info.hasApiKey),
   apiKeyMasked:(info&&info.apiKeyMasked)||'',
   restModel:(info&&info.restModel)||dshAI.restModel||'gemini-2.5-flash'
  };
  if(!info||!info.ready){
   dshAI={...meta,state:'error',model:'',provider:'',message:(info&&info.message)||'模型服务暂未就绪'};
  }else{
   dshAI={...meta,state:'ready',model:info.model||'',provider:info.provider||'',message:''};
  }
 }catch(error){
  dshAI={...dshAI,state:'error',model:'',provider:'',hostLabel:fallbackLabel,message:error&&error.message?error.message:'连接失败'};
 }
 if(typeof desk!=='undefined'&&desk.open){if(tab==='交流')chatPage();else if(tab==='设置')settings()}
}

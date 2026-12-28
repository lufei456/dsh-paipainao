/* DSH 插件版：AI 走 /paipainao/api，模型与凭据由 DSH 提供。 */
let dshAI={state:'loading',model:'',provider:'',message:''};
async function refreshDshAI(showLoading=true){
 if(showLoading){
  dshAI={state:'loading',model:'',provider:'',message:''};
  if(desk.open){if(tab==='交流')chatPage();else if(tab==='设置')settings()}
 }
 try{
  const response=await fetch('api/config',{credentials:'same-origin',cache:'no-store'});
  let info={};try{info=await response.json()}catch{}
  if(!response.ok||!info.ready)throw Error(info.message||('HTTP '+response.status));
  dshAI={state:'ready',model:info.model||'',provider:info.provider||'',message:''};
 }catch(error){
  dshAI={state:'error',model:'',provider:'',message:error&&error.message?error.message:'连接失败'};
 }
 if(desk.open){if(tab==='交流')chatPage();else if(tab==='设置')settings()}
}

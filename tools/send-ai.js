async function sendAI(){
 if(busy||!draft.trim()||dshAI.state!=='ready')return
 const msg=draft.trim(),c=new AbortController();controller=c;busy=true
 const request={role:'user',content:msg};chat.push(request);draft='';chatPage()
 const timeout=setTimeout(()=>c.abort(),120000)
 try{
  const response=await fetch('api/chat',{method:'POST',redirect:'error',credentials:'same-origin',signal:c.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({intent,messages:chat.slice(-9)})})
  let result={};try{result=await response.json()}catch{}
  if(!response.ok||!result.ok)throw Error(result.message||String(response.status))
  const reply=result.reply
  if(typeof reply!=='string'||!reply.trim())throw Error('DSH 返回了空回复')
  if(controller===c)chat.push({role:'assistant',content:reply.slice(0,4000)})
 }catch(error){
  if(controller===c){chat.pop();draft=msg;notice((error.name==='AbortError'?'等待 DSH 超时':error.message||'连接失败')+'，已保留输入。')}
 }finally{clearTimeout(timeout);if(controller===c){busy=false;if(tab==='交流'&&desk.open)chatPage()}}
}

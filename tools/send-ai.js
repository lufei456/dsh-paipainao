async function sendAI(){
 if(busy||!draft.trim()||dshAI.state!=='ready')return
 const host=ppnHost(),hostName=dshAI.hostLabel||'DeepSeek Harness'
 const msg=draft.trim(),c=new AbortController();controller=c;busy=true
 const request={role:'user',content:msg};chat.push(request);syncChatHistory();draft='';chatPage()
 const timeout=setTimeout(()=>c.abort(),120000)
 try{
  const result=await host.chat({intent,messages:chat.slice(-9)},c.signal)
  const reply=result&&result.reply
  if(typeof reply!=='string'||!reply.trim())throw Error(hostName+' 返回了空回复')
  if(controller===c){chat.push({role:'assistant',content:reply.slice(0,4000)});syncChatHistory()}
 }catch(error){
  if(controller===c){chat.pop();syncChatHistory();draft=msg;notice((error.name==='AbortError'?'等待 '+hostName+' 超时':error.message||'连接失败')+'，已保留输入。')}
 }finally{clearTimeout(timeout);if(controller===c){busy=false;if(tab==='交流'&&desk.open)chatPage()}}
}

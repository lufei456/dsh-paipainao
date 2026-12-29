function chatPage(){
 restoreChatHistory()
 box.innerHTML='<div class="split"><div><div class="portrait"></div><div class="row" id="motive"></div></div><div><div id="bubbles" style="max-height:32vh;overflow:auto"></div><textarea id="message" maxlength="2200" rows="4" placeholder="想从哪里说起，都可以。"></textarea><small id="privacy"></small><div class="row" id="chatButtons"></div></div></div>'
 const t=$('#message'),b=$('#bubbles'),r=$('#chatButtons')
 for(const m of ['倾诉','调整','卡点','排序','目标'])add($('#motive'),m,()=>{intent=m;chatPage()},intent===m?'sel':'')
 t.value=draft;t.oninput=()=>draft=t.value
 el(b,'bubble text',({倾诉:'我在呢。你想让我听听今天的哪件事？',调整:'现在最让你分心的是什么？',卡点:'从哪一步开始看不懂了？',排序:'写下事情和期限，我们一起理一理。',目标:'这周你最想有哪一点变化？'})[intent])
 for(const u of chat)el(b,'bubble text '+(u.role==='user'?'mine':''),u.content)
 if(busy)el(b,'bubble','正在等回复…')
 b.scrollTop=b.scrollHeight
 const hostName=dshAI.hostLabel||'DeepSeek Harness'
 const configured=dshAI.state==='ready'
 const saveNote=db.saveChat?'已开启交流记录保存，对话会保存在本地，可在设置中关闭。':'关闭窗口后清除。'
 if(configured)$('#privacy').textContent='由 '+hostName+' 提供 · '+dshAI.model+'。这段对话会发送给当前模型，'+saveNote
 else if(dshAI.state==='loading')$('#privacy').textContent='正在连接 '+hostName+'…'
 else $('#privacy').textContent=hostName+' 暂不可用：'+dshAI.message
 if(configured)add(r,'发送给 AI',sendAI,'primary').disabled=busy
 else{
  const retry=add(r,dshAI.state==='loading'?'正在连接 '+hostName+'…':'重新连接 '+hostName,()=>refreshDshAI(true),'primary')
  retry.disabled=dshAI.state==='loading'
  if(dshAI.state==='error'&&ppnHost().supportsGeminiConfig)add(r,'去设置配置 Gemini',()=>openTool('设置'))
 }
 add(r,'存便条',()=>{if(addNote(t.value))notice('已保存')})
 if(chat.length||busy||db.chatHistory?.length)add(r,'清空对话',()=>{clearChat(true);chatPage()})
 if(chat.at(-1)?.role==='assistant')add(r,'把回复存进便条',()=>{addNote(chat.at(-1).content);notice('已保存')})
 t.onkeydown=e=>{if(e.ctrlKey&&e.key==='Enter'&&configured)sendAI()}
}

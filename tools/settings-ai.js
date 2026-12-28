 const ai=paper(box)
 ai.id='aiGuide'
 ai.innerHTML='<h4>AI 学习伙伴</h4><p>拍拍脑直接使用 DeepSeek Harness 当前接入的模型与账号，不需要在这里另填服务地址、模型或密钥。</p><small id="dshAIStatus"></small>'
 const dshStatus=$('#dshAIStatus')
 if(dshAI.state==='ready')dshStatus.textContent='当前模型：'+dshAI.model+'（'+dshAI.provider+'）'
 else if(dshAI.state==='loading')dshStatus.textContent='正在读取 DSH 当前模型…'
 else dshStatus.textContent='暂不可用：'+dshAI.message
 add(row(ai),dshAI.state==='ready'?'刷新状态':'重新连接',()=>refreshDshAI(true),'sub')

 const ai=paper(box)
 ai.id='aiGuide'
 const host=ppnHost()
 const hostName=dshAI.hostLabel||'DeepSeek Harness'
 const isAntigravity=Boolean(host.supportsGeminiConfig)||hostName.includes('Antigravity')||hostName.includes('Gemini')
 const aiDesc=isAntigravity?'拍拍脑优先通过 Antigravity 官方 Sidecar 通道复用本地 Gemini（免密钥）；也可以在下方填入自己的 Gemini API Key 直连加速。':'拍拍脑直接使用 DeepSeek Harness 当前接入的模型与账号，不需要在这里另填服务地址、模型或密钥。'
 ai.innerHTML='<h4>AI 学习伙伴</h4><p>'+aiDesc+'</p><small id="dshAIStatus"></small>'
 const dshStatus=$('#dshAIStatus')
 if(dshAI.state==='ready')dshStatus.textContent='当前模型：'+dshAI.model+'（'+(dshAI.provider||hostName)+'）'
 else if(dshAI.state==='loading')dshStatus.textContent='正在读取 '+hostName+' 当前模型…'
 else dshStatus.textContent='暂不可用：'+dshAI.message
 const aiRow=row(ai)
 add(aiRow,dshAI.state==='ready'?'刷新状态':'重新连接',()=>refreshDshAI(true),'sub')
 if(host.supportsGeminiConfig&&typeof host.saveGeminiConfig==='function'){
  const cfgBox=el(ai,'')
  cfgBox.style.cssText='margin-top:14px;padding-top:12px;border-top:1px dashed #d9c0a0'
  cfgBox.innerHTML='<label>直连模型（仅在填写 API Key 时使用）<select id="agGeminiModel"><option value="gemini-2.5-flash">gemini-2.5-flash</option><option value="gemini-2.5-pro">gemini-2.5-pro</option><option value="gemini-2.0-flash">gemini-2.0-flash</option></select></label><label style="display:block;margin-top:8px">可选 Gemini API Key<input type="password" id="agGeminiKey" class="long" autocomplete="off" placeholder=""></label><small>密钥仅保存在本机插件数据目录（权限 0600），留空保存将保留原有密钥。</small>'
  const modelSel=$('#agGeminiModel')
  const keyInput=$('#agGeminiKey')
  const wantedModel=dshAI.restModel||'gemini-2.5-flash'
  if(![...modelSel.options].some(o=>o.value===wantedModel)){
   const opt=document.createElement('option');opt.value=wantedModel;opt.textContent=wantedModel;modelSel.append(opt)
  }
  modelSel.value=wantedModel
  keyInput.placeholder=dshAI.hasApiKey?'已保存（'+dshAI.apiKeyMasked+'），留空保持不变':'输入 Gemini API Key（AIza...，可选）'
  const cfgActions=row(cfgBox)
  add(cfgActions,'保存 Gemini 配置',async()=>{
   try{
    const info=await host.saveGeminiConfig({apiKey:keyInput.value.trim(),model:modelSel.value})
    dshAI={...dshAI,hostLabel:(info&&info.hostLabel)||hostName,mode:(info&&info.mode)||'',hasApiKey:Boolean(info&&info.hasApiKey),apiKeyMasked:(info&&info.apiKeyMasked)||'',restModel:(info&&info.restModel)||modelSel.value,state:info&&info.ready?'ready':'error',model:(info&&info.model)||'',provider:(info&&info.provider)||'',message:(info&&info.message)||''}
    notice('已保存')
    settings()
   }catch(err){notice('保存失败：'+(err&&err.message?err.message:'未知错误'))}
  },'primary')
  if(dshAI.hasApiKey){
   add(cfgActions,'清除密钥',async()=>{
    try{
     await host.saveGeminiConfig({clearApiKey:true})
     notice('已清除密钥')
     await refreshDshAI(true)
    }catch(err){notice('清除失败：'+(err&&err.message?err.message:'未知错误'))}
   },'sub')
  }
 }

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const html = fs.readFileSync('deploy/index.html','utf8');
assert.equal(html.match(/id="gmHeyGrok"/g)?.length,1);
const fields = { gmHeyGrok:{ checked:false }, gmWakeState:{} };
const conf = {ok:true, mode:'gemini', hasKey:true, proxyStatus:{running:true,wake_state:'listening'}};
const env = {
  renderGmStats(){},window:{}, document:{getElementById:id=>fields[id]},renderVoiceModeUI(){},
  logAction(){},refreshStatus(){},toast(){},setSelectValue(){},
  api:async (route, payload)=>{
    assert.equal(route,'/api/voice/config');
    if(payload) conf.heyGrok=payload.heyGrok;
    return {...conf};
  }
};
const methods = ['loadVoiceConfig','saveVoiceConfig'].map(name=>{
 const start=html.indexOf('async function '+name+'()');
 assert.ok(start>0);
 return html.slice(start,html.indexOf('\n}',start)+2);
});
const api = vm.runInNewContext(methods.join('\n')+';({loadVoiceConfig,saveVoiceConfig})',env);
(async()=>{
 await api.loadVoiceConfig();
 assert.equal(fields.gmHeyGrok.checked,false);
 for (const on of [true,false]){
   fields.gmHeyGrok.checked=on;
   await api.saveVoiceConfig();
   assert.equal(conf.heyGrok,on);
   assert.equal(fields.gmHeyGrok.checked,on);
 }
 assert.match(fields.gmWakeState.textContent,/正在监听/);
 console.log('PASS legacy opt-in, wake checkbox save/reload and status');
})().catch(e=>{console.error(e);process.exitCode=1});

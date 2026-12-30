const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('vm');
const src=fs.readFileSync('deploy/root-cockpit.mjs','utf8');
const core=src.split('// BEGIN voice-lifecycle')[1].split('// END voice-lifecycle')[0];
const p=core.slice(0,core.indexOf('  const getGeminiProxyStatus'))+
core.slice(core.indexOf('  const matchesProxy'),core.indexOf('async function applyProvider'))+
core.slice(core.indexOf('async function changeVoice'));
async function scenario(mode,fail,missing=false,legacy=false){
 let log=[],reads=0,actual=mode;
 let status={running:true,version:'3.3.2',model:'m',voice:'v',system_prompt:'s',has_api_key:true};
 const cfg={mode,apiKey:'dummy',liveModel:'m',voiceName:'v',systemPrompt:'s'};
 const env={console,path:require('path'),TESLA_HOME:'/fixture',Buffer,TESLALAB_VERSION:'test',voiceBusy:false,
 getGeminiProxyStatus:async()=>({...status}),
 runSh:async cmd=>{
 if(cmd.startsWith('if [ -f')){reads++;return {ok:true,out:missing&&reads===1?'MISSING':JSON.stringify({...cfg,mode:reads===1?mode:legacy?'gemini':'doubao'})}}
 if(cmd.startsWith('sv status'))return {ok:true,out:actual};
 if(cmd.includes('voice_mode.tmp'))log.push('mode:'+cmd.split('echo ')[1].split(' ')[0]);
 if(cmd.startsWith('curl'))return {ok:fail!=='reload',out:'{"ok":true}'};
 if(cmd.includes('dest=')){log.push('save');return {ok:fail!=='write'}}
 return {ok:true,out:''}
 },applyProvider:async target=>{log.push(target);if(fail==='rollback'||(fail==='service'&&target!==mode))return {ok:false};actual=target;return {ok:true}}};
 const funcs=vm.runInNewContext(p+';({readVoiceCfg,changeVoice,autoRestoreVoiceMode})',env);
 if(!fail){await funcs.autoRestoreVoiceMode();assert.equal(reads,missing?2:1);assert.deepEqual(log,legacy?['gemini','mode:gemini']:['mode:'+mode]);return}
 const apply=()=>funcs.changeVoice(cfg,'gemini',false);
 if(fail==='success'){await apply();assert.deepEqual(log,['gemini','mode:gemini','save']);return}
 await assert.rejects(apply());
 if(fail==='rollback')assert.equal(log.at(-1),'mode:unknown');
 else if(fail==='reload')assert.deepEqual(log,[]);
 else assert.deepEqual(log.slice(-2),['doubao','mode:doubao']);
}
(async()=>{
 assert(core.includes('CAR_ASSIST') && core.includes('--dport 18113') && core.includes('--sport 18113'), 'missing CAR_ASSIST UDP 18113 iptables rules');
 assert(core.includes('^[[:space:]]*ENDPOINT=') && core.includes('^[[:space:]]*CA_PATH='), 'car-assist.vars sed must handle indented ENDPOINT/CA_PATH');
 assert(core.includes('/usr/bin/car-assist') && core.includes('/proc/mounts'), 'runtimeVoice doubao check must verify /usr/bin/car-assist mount');
 await scenario('doubao');await scenario('gemini');await scenario('doubao',null,true,true);
 for(const reason of ['reload','write','service','rollback','success'])await scenario('doubao',reason);
 console.log('PASS voice preference precedence, legacy fallback, explicit mode, failure rollback, CAR_ASSIST UDP 18113')
})()

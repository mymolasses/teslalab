const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const compiled=fs.readFileSync('deploy/root-cockpit.mjs','utf8').split('// BEGIN voice-lifecycle')[1].split('// END voice-lifecycle')[0];
const source=compiled.slice(compiled.indexOf('  const matchesProxy'),compiled.indexOf('async function applyProvider'));
let saved;
const api=vm.runInNewContext(source+';({syncGeminiProxyCfg,matchesProxy})',{
  Buffer,DEFAULT_VOICE_CFG:{},getGeminiProxyStatus:async()=>({running:false}),
  runSh:async script=>{
    const found=script.match(/printf '%s' '([^']+)'/);
    if(found)saved=JSON.parse(Buffer.from(found[1],'base64').toString());
    return {ok:true,out:''};
  }
});
(async()=>{
 for(const enabled of [true,false]){
  const cfg={heyGrok:enabled,captionOffset:enabled?-125:100};
  await api.syncGeminiProxyCfg(cfg);
  assert.equal(saved.hey_grok,enabled);
  assert.equal(saved.caption_offset_ms,cfg.captionOffset);
  const actual={...saved,api_version:1,running:true};
  assert.ok(api.matchesProxy(actual,cfg));
  assert.ok(!api.matchesProxy({...actual,hey_grok:!enabled},cfg));
 }
 console.log('PASS generated config, both toggle directions, timing offset and stale proxy rejection');
})().catch(e=>{console.error(e);process.exitCode=1});

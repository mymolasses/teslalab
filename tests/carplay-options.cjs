const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const main=fs.readFileSync('deploy/root-cockpit.mjs','utf8');
const start=fs.readFileSync('deploy/scripts/start_allplay.sh','utf8');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'tl-carplay-'));
const home=tmp+'/home',state=tmp+'/phone-state';
const run=code=>execFileSync('sh',['-eu','-c',code.replaceAll('/home/tesla/',home+'/').replaceAll('/tmp/allplay-tesla/phone-state',state)],{encoding:'utf8'});
const route=main.slice(main.indexOf("  if (p === '/api/carplay/preference'"),main.indexOf("  if (p === '/api/carplay/dpi'"));
const post=new Function('req','runSh','return (async()=>{const p="/api/carplay/preference",res={},sendJSON=(_,status,data)=>({status,...data}),readJSONBody=r=>r.body;'+route+'})()');
const send=body=>post({method:'POST',body},cmd=>({ok:true,out:run(cmd)}));
const project=()=>run(start.slice(start.indexOf('cp_pref()'),start.indexOf('/bin/sh /tmp/allplay-tesla/restart_media.sh',start.indexOf('cp_pref()')))+'\necho "$ALLPLAY_WIRED $ALLPLAY_MEDIA_CARD $ALLPLAY_CARPLAY_HFP $(cat "$hud")"').trim();
(async()=>{
 try {
  fs.mkdirSync(home);fs.mkdirSync(state);
  assert.equal(project(),'on on keep 1');
  const adapter=()=>run(start.slice(start.indexOf('ALLPLAY_BT_ADAPTER='),start.indexOf('ALLPLAY_WIRED=on'))+'echo "$ALLPLAY_BT_ADAPTER"').trim();
  assert.equal(adapter(),'auto');
  for(const value of ['front','rear','auto']){
   assert.equal((await send({key:'bt_adapter',value})).ok,true);
   assert.equal(adapter(),value);
  }
  for (const value of ['other',true,null,['front'],"rear'"]) assert.equal((await send({key:'bt_adapter',value})).status,400);
  fs.writeFileSync(home+'/teslalab-carplay-bt_adapter','invalid');
  assert.equal(adapter(),'auto');
  for(const body of [{key:'unknown',enabled:true},{key:'hfp',enabled:'false'},{key:'wired'},null]) assert.equal((await send(body)).status,400);
  for(const key of ['speed_hud','media_card','wired','hfp']){
   const r=await send({key,enabled:key==='hfp'});
   assert.equal(r.ok,true);assert.equal(r.live,key==='speed_hud');
  }
  assert.equal(fs.readFileSync(state+'/speed_hud','utf8'),'0');
  assert.equal(project(),'off off auto 0');
  await send({key:'speed_hud',enabled:true});
  assert.equal(fs.readFileSync(state+'/speed_hud','utf8'),'1');
  fs.writeFileSync(home+'/teslalab-carplay-hfp','invalid');
  assert.equal(project(),'off off keep 1');
  console.log('PASS CarPlay preference validation, live HUD, restart and fallback');
 } finally {fs.rmSync(tmp,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1});


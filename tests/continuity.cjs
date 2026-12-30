const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict');
const text=f=>fs.readFileSync(f,'utf8');
async function voice(){
 const v=text('src/components/voice-lifecycle.js');
 const src=v.slice(v.indexOf('const matchesProxy'),v.indexOf('async function recordMode'));
 let disk='',live='old',calls=0;
 const boot=()=>vm.runInNewContext(src+';syncGeminiProxyCfg',{Buffer,TESLALAB_VERSION:'test',getGeminiProxyStatus:async()=>({running:true,version:'test',model:'m',voice:'v',system_prompt:'p',has_api_key:!!live}),runSh:async cmd=>{
 if(cmd.startsWith('cat'))return {ok:true,out:disk};
 if(cmd.startsWith('set -e')){disk=Buffer.from(cmd.match(/'([a-zA-Z0-9+/=]{60,})'/)[1],'base64').toString();return {ok:true}}
 if(cmd.startsWith('curl')){if(++calls===1)return {ok:false};live=JSON.parse(disk).gemini_api_key;return {ok:true,out:'{"ok":true}'}}
 throw Error('unexpected mock call');
 }});
 const cfg={apiKey:'new',liveModel:'m',voiceName:'v',systemPrompt:'p'};
 await assert.rejects(boot()(cfg));
 const retry=boot();
 assert((await retry(cfg)).applied);
 assert.equal(live,'new');
 await retry(cfg);
 assert.equal(calls,2);
}
function leases(){
 const state={activeDeck:'a'},a={src:'first'},b={src:'second'};
 let active=[];
 const renew=vm.runInNewContext(text('src/components/retention-client.js')+';protectLocalTracks',{state,decks:{a,b},usbName:x=>x,retentionRequest:async r=>{active=[...r.active]}});
 renew();assert.deepEqual(active,['first']);
 state.crossfading=true;renew();assert.deepEqual(active,['first','second']);
 state.crossfading=false;state.activeDeck='b';renew();assert.deepEqual(active,['second']);
 b.paused=true;active=[];renew();assert.deepEqual(active,[]);
}
async function handover(){
 const s=text('remote-screen-rtc/index.html');
 const peers=[];
 class Peer{
  constructor(){peers.push(this);this.iceGatheringState='complete'}
  addTransceiver(){} createDataChannel(){return {}}
  async createOffer(){return {sdp:'mock'}}
  async setLocalDescription(o){this.localDescription=o}
  async setRemoteDescription(){this.ontrack({streams:[this]})}
  fire(state){this.connectionState=state;this.onconnectionstatechange?.()}
  close(){this.closed=true;this.fire('closed')}
 }
 const video={play:async()=>{}};
 const offers=[],profileSel={value:'native',options:['native','balanced','relay','fast'].map(value=>({value}))};
 let reply=JSON.stringify({sdp:'mock',sessionID:1});
 const app=vm.runInNewContext(s.slice(s.indexOf('let pc ='),s.indexOf('async function pollStats'))+';({connect,closeConn})',{
 RTCPeerConnection:Peer,AbortController,performance,video,fetch:async url=>{
   if(url==='/health')return Response.json({profile:'relay'});
   offers.push(url);return new Response(reply);
 },profileSel,
 setTimeout,clearTimeout,setInterval,clearInterval,pollStats(){},statsEl:{},dot:{},overlay:{classList:{remove(){},add(){}}},overlayMsg:{}});
 await app.connect();peers[0].fire('connected');
 assert.equal(offers[0],'/api/offer?profile=relay');
 await app.connect('fast',3);assert.equal(offers[1],'/api/offer?profile=fast&revision=3');
 peers[1].fire('failed');assert.equal(profileSel.value,'relay');
 assert.equal(video.srcObject,peers[0]);assert(!peers[0].closed);
 await app.connect();await app.connect();assert(peers[2].closed);
 peers[3].fire('connected');assert.equal(video.srcObject,peers[3]);assert(peers[0].closed);
 for(reply of ['', 'not-json','{}']){
   await app.connect('native');assert.equal(video.srcObject,peers[3]);assert(!peers[3].closed);
 }
 app.closeConn();
}
(async()=>{await voice();leases();await handover();console.log('PASS controller restart, active leases, aborted/replaced WebRTC peers')})().catch(e=>{console.error(e);process.exit(1)})

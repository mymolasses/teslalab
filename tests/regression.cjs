const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const read=f=>fs.readFileSync('deploy/'+f,'utf8');
function part(s,a,b){const i=s.indexOf(a),j=s.indexOf(b,i+1);assert(i>=0&&j>i,a);return s.slice(i,j)}
const main=read('root-cockpit.mjs'),music=read('am-lossless/webapp/apple-lossless-ui.js'),player=read('am-lossless/webapp/_am_wasm/am-wasm-player.js'),bridge=read('am-lossless/bridge/am-lossless-bridge.mjs');
(async()=>{
const sock=new EventEmitter();sock.destroy=()=>{};
const run=vm.runInNewContext(part(main,'function runSh','async function loadCfg')+'runSh',{Buffer,net:{createConnection:()=>sock},EXEC_PORT:0,setTimeout,clearTimeout});
const job=run('fixture');sock.emit('data',Buffer.from('partial'));sock.emit('end');assert.equal((await job).ok,false);
let count=0,fail=true;
const c=vm.runInNewContext(part(main,'const PORT','function runSh')+part(main,'let configWrites','function getDV') .split('async function getDV')[0].trimEnd().replace(/async$/,'')+part(main,'async function gatherFullStatus','function readJSONBody')+part(main,'const VALID_KEY','const server = http')+';({saveCfg,readStatus,get:()=>cockpitCfg})',{performance,process:{env:{}},Buffer,path:require('node:path'),os:require('node:os'),fs:{readFileSync:()=>''},runSh:async()=>{count++;return fail?{ok:false,out:''}:{ok:true,out:'===TIME===\nmock\n===CARPLAY===\n'}}});
await assert.rejects(c.saveCfg({stream_push:false}));assert.equal(c.get().stream_push,true);
await assert.rejects(c.readStatus());fail=false;
await Promise.all([c.saveCfg({stream_push:false}),c.saveCfg({router_url:'fixture'})]);assert.equal(c.get().stream_push,false);assert.equal(c.get().router_url,'fixture');
count=0;await Promise.all(Array.from({length:12},()=>c.readStatus()));assert.equal(count,1);
let now=1000;
const probe=vm.runInNewContext(part(bridge,'let wrapperCache','\nrefreshWrapperCache();')+'refreshWrapperCache',{Date:{now:()=>now},AbortController,setTimeout,clearTimeout,normalizeWrapperAuth:()=>({}),wrapperHeaders:()=>({}),settings:{},fetch:async()=>{if(now===1000)return {ok:true,json:async()=>({code:0})};throw Error('offline')}});
assert((await probe()).alive);for(let i=0;i<20;i++){now+=30000;await probe()}assert(!(await probe()).alive);
const other={muted:true,volume:0},audio={muted:false,volume:.4},mk={volume:.6,audioElement:audio};
const mute=vm.runInNewContext(part(music,'var audioState','function stopLosslessDecks')+'setMusicKitMuted',{mkFadeRaf:0,foreignMuteTimer:null,window:{MusicKit:{getInstance:()=>mk}},document:{querySelectorAll:()=>[audio,other]},isMusicKitAudioEl:x=>x===audio,setInterval:()=>1,clearInterval:()=>{}});
mute(true);mute(true);assert(audio.muted);mute(false);assert.equal(audio.volume,.4);assert.equal(mk.volume,.6);assert(other.muted&&other.volume===0);
let made=0,released=0;
const init=vm.runInNewContext('(async function(audioEl,opts){const ac=new AbortController(),signal=ac.signal,useFlac=false,useDolby=false,picked={};'+part(player,'    var mime = useDolby','  function buildFlacHeader')+')',{AbortController,DOMException,track:{load:async()=>{throw Error('failed init')}},MediaSource:class{addEventListener(e,f){f()}addSourceBuffer(){return {}}},URL:{createObjectURL:()=>++made,revokeObjectURL:()=>released++}});
for(let i=0;i<50;i++)await assert.rejects(init({},{}),/failed init/);assert.equal(made,50);assert.equal(released,50);
console.log('PASS incomplete EOF, config failure/queue, status failure/12:1, stale probe, mute, 50/50 URL cleanup');
})().catch(err=>{console.error(err);process.exitCode=1});

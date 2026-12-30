const {chromium}=require('playwright'),assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true});
 try{
 const p=await b.newPage({userAgent:'Tesla'});p.setDefaultTimeout(3600);
 const errors=[];p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
 p.on('console',m=>{if(true)console.log(m.text().slice(0,100))});
 await p.route('**/*',async r=>{
 let path=new URL(r.request().url()).pathname;
 const headers={'Access-Control-Allow-Origin':'*'};
 const q=new URL(r.request().url()).searchParams;
 if(path==='/api/apple-search')return r.fulfill({headers,json:q.get('title')==='One'?{ok:false}:{ok:true,adamId:123}});
 if(path==='/api/netease-lyrics'){
   assert.equal(q.get('artist'),'A');assert(['One','Two'].includes(q.get('title')));
   return r.fulfill({headers,json:{ok:true,synced:true,lrc:"[00:01.00]Test",tlyric:"[00:01.00]网易测试"}});
 }
 if(path==='/api/wrapper/lyrics'){
   await new Promise(ok=>setTimeout(ok,450));
   return r.fulfill({headers,json:{code:0,data:{lyrics:'<tt><head><text for="x">苹果测试</text></head><body><p begin="00:01.00" key="x">Test</p></body></tt>'}}});
 }
 if(path.startsWith('/__lyric_cache/'))return r.fulfill({headers,body:r.request().method()==='GET'?'[00:01.00]Test':''});
 if(path==='/spotify/home')return r.fulfill({contentType:'text/html',body:'<audio id="sp"></audio><script type="module" src="/_app/immutable/chunks/app-9bf1e40f.js"></script>'});
 if(path.endsWith('app-9bf1e40f.js'))return r.fulfill({contentType:'text/javascript',body:`
 window.msg=[];export const aV={Spotify:()=>({media:()=>window.sp})};window.badges=[];window.owner="AppleMusic";
 export const w={SendLyrics:(src,msg)=>{if(msg.startsWith('__AMB__:'))badges.push(+msg.slice(8));else window.msg.push(msg)}};
 export const ga={getFirmwarePlayingSource:()=>owner,getFirmwareBrowsingSource:()=>"Spotify"};
 export const Z={subscribe(fn){window.change=s=>{window.owner=s;fn(s)};fn(owner)}};
 `});
 if(path.includes('playbackStore'))return r.fulfill({contentType:'text/javascript',body:'export const nowPlayingMetadata={subscribe(fn){window.meta=fn}},nowPlayingState={subscribe(fn){window.playing=fn}}'});
 return r.fulfill({headers:{'Access-Control-Allow-Origin':'*'},json:{ok:true,tracks:[]}});
 });
 await p.goto('http://localhost/spotify/home');
 await p.evaluate(()=>{
 window.sp=document.getElementById('sp');sp.volume=.7;
 Object.defineProperty(HTMLMediaElement.prototype,"src",{get(){return this._src||""},set(s){this._src=s}}); HTMLMediaElement.prototype.load=function(){};
 HTMLMediaElement.prototype.play=function(){if(this===sp)return Promise.resolve();window.deck=this;return new Promise(ok=>window.ready=ok)};
 });
 let js=require('fs').readFileSync('deploy/am-lossless/webapp/apple-lossless-ui.js','utf8').replace('  function boot() {','  window.match=spotifyMatch;window.testState=state;state.settings.autoDownloadOnPlay=false;window.testTime=getCurrentPlaybackTimeSec;window.syncSp=syncSpotifyLosslessState;window.setUSB=list=>{state.offlineTracks=list}; function boot() {');
 await p.addScriptTag({content:js});
 const badge=n=>p.waitForFunction(v=>badges.at(-1)===v,n);
 await badge(1);await p.waitForFunction(()=>!!window.meta);
 await p.evaluate(()=>{Object.defineProperties(sp,{paused:{get:()=>false},readyState:{get:()=>4},currentTime:{value:12,writable:true}});change("Spotify");playing("playing");meta({source:"Spotify",id:"spotify:1",title:"One",artist:"A"})});
 await p.waitForFunction(()=>testState.lyricsLines.some(x=>x.trans==="网易测试"));
 await p.evaluate(()=>meta({source:"Spotify",id:"spotify:2",title:"Two",artist:"A"}));
 await p.waitForFunction(()=>testState.lyricsLines.some(x=>x.trans==="网易测试"));
 await p.waitForFunction(()=>testState.lyricsLines.some(x=>x.trans==="苹果测试"));
 const colors=await p.evaluate(()=>{
   let tag=document.createElement("span");tag.className="am-fmt-tag flac";document.body.appendChild(tag);
   let a=getComputedStyle(tag).backgroundColor;document.body.classList.add('night');
   return [a,getComputedStyle(tag).backgroundColor];
 });
 assert.deepEqual(colors,["rgb(255, 189, 38)","rgb(255, 212, 96)"]);
 assert(await p.evaluate(()=>{
   const t={title:"Two",artist:"A"},x={...t,format:"atmos",streamUrl:"file.atmos.m4a"};
   if(match([x],t))return false;
   testState.downloadHistory=[{...t,statusText:"该曲目未包含 ALAC 无损音轨"}];
   return match([x],t)===x && !match([{...x,artist:"B"}],t) && !match([],t)
      && match([x,{...t,format:"flac",streamUrl:"f.flac"}],t).format==="flac";
 }));
 assert.deepEqual(errors,[]);console.log('PASS NetEase fallback + Apple preference + FLAC day/night');
 }finally{await b.close()}
})();

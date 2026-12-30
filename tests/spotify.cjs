const {chromium}=require('playwright'),assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true});
 try{
 const p=await b.newPage({userAgent:'Tesla'});p.setDefaultTimeout(3600);
 const errors=[];p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
 p.on('console',m=>{if(m.text().includes('SPOTIFY_'))console.log(m.text().slice(0,100))});
 await p.route('**/*',async r=>{
 let path=new URL(r.request().url()).pathname;
 const headers={'Access-Control-Allow-Origin':'*'};
 if(path==='/api/apple-search' && new URL(r.request().url()).searchParams.get("title")==="Next"){
   await new Promise(ok=>setTimeout(ok,750));return r.fulfill({headers,json:{ok:true,adamId:123}});
 }
 if(path==='/api/apple-search')return r.fulfill({headers,json:{ok:true,adamId:123}});
 if(path.startsWith('/__lyric_cache/'))return r.fulfill({headers,body:path.endsWith('123.ttml')?'<tt><head><text for="x">测试</text></head><body><p begin="00:01.00" key="x">Test</p></body></tt>':''});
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
 const props=()=>({paused:{value:false,writable:true,configurable:true},readyState:{value:4,writable:true,configurable:true},currentTime:{value:0,writable:true,configurable:true}});
 Object.defineProperties(sp,props());
 HTMLMediaElement.prototype.play=function(){if(this===sp)return Promise.resolve();window.deck=this;Object.defineProperties(this,props());return new Promise(ok=>window.ready=ok)};
 window.tick=setInterval(()=>{if(!sp.paused)sp.currentTime+=.02;if(window.deck&&!deck.paused)deck.currentTime+=.02},20);
 });
 let js=require('fs').readFileSync('deploy/am-lossless/webapp/apple-lossless-ui.js','utf8').replace('  function boot() {','  window.testState=state;state.settings.autoDownloadOnPlay=false;window.testTime=getCurrentPlaybackTimeSec;window.syncSp=syncSpotifyLosslessState;window.refresh=refreshOfflineList;window.settings=state.settings;window.setUSB=list=>{state.offlineTracks=list}; function boot() {');
 await p.addScriptTag({content:js});
 const badge=n=>p.waitForFunction(v=>badges.at(-1)===v,n);
 await badge(1);await p.waitForFunction(()=>!!window.meta);
 await p.evaluate(()=>{settings.switchAfterDownload=true;sp.currentTime=0;change("Spotify");playing("playing");meta({source:"Spotify",id:"spotify:1",title:"One",artist:"A"})});
 await badge(5);await p.waitForTimeout(300);
 await p.evaluate(()=>{window.hit={streamUrl:'http://localhost/t.flac',title:"One",artist:"A",format:'flac'};setUSB([{...hit,artist:"B"}])});
 assert(!await p.evaluate(()=>!!window.ready));
 await p.evaluate(()=>{setUSB([hit]);meta({source:"Spotify",id:"spotify:1",title:"One",artist:"A",albumName:"new"})});
 await p.waitForTimeout(1150);
 assert(await p.evaluate(()=>!window.ready && !sp.muted && badges.at(-1)===5));
 await p.evaluate(()=>{meta({source:"Spotify",id:"spotify:9",title:"Other",artist:"B"});sp.currentTime=0;setUSB([hit]);meta({source:"Spotify",id:"spotify:1",title:"One",artist:"A"})});
 assert(await p.evaluate(()=>!!window.ready&&!sp.muted&&deck.muted));
 await p.evaluate(()=>ready());await badge(2);await p.waitForTimeout(120);
 assert(await p.evaluate(()=>sp.muted&&!deck.muted));
 await p.waitForFunction(()=>testState.lyricsLines.some(x=>x.trans==="测试"));
 await p.evaluate(()=>{clearInterval(tick);deck.currentTime=12;sp.currentTime=0;syncSp()});
 assert(await p.evaluate(()=>testTime()===0 && deck.currentTime===0 && !deck.muted));
 await p.evaluate(()=>deck.dispatchEvent(new Event("ended")));
 assert(await p.evaluate(()=>!sp.muted && sp.volume===.7));
 await p.evaluate(()=>{sp.currentTime=15;meta({source:"Spotify",id:"spotify:4",title:"Next",artist:"B"})});
 assert(await p.evaluate(()=>testTime()===15 && testState.lyricsLines.length===0 && testState.lyricsLoading && msg.at(-1).includes("正在获取")));
 await p.waitForTimeout(300);
 await p.evaluate(()=>change("Bluetooth"));
 await p.waitForTimeout(800);assert(await p.evaluate(()=>testState.lyricsLines.length===0));await badge(0);
 assert(await p.evaluate(()=>!sp.muted&&sp.volume===.7));
 await p.evaluate(()=>{change('Spotify');playing('playing');setUSB([{...hit,title:"Two"}]);meta({source:"Spotify",id:"spotify:2",title:"Two",artist:"A"});deck.dispatchEvent(new Event("error"))});
 await badge(5);await p.waitForTimeout(250);assert(await p.evaluate(()=>!sp.muted && badges.at(-1)===5));
 await p.evaluate(()=>{setUSB([{...hit,title:"Three"}]);meta({source:"Spotify",id:"spotify:3",title:"Three",artist:"A"});change('Bluetooth');ready()});
 await badge(0);await p.waitForTimeout(350);assert(await p.evaluate(()=>!sp.muted&&badges.at(-1)===0));
 assert.deepEqual(errors,[]);console.log("PASS",await p.evaluate(()=>badges));
 }finally{await b.close()}
})();

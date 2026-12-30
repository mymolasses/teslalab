const {chromium}=require('playwright'),assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true});
 try{
 const p=await b.newPage({userAgent:'Tesla'});p.setDefaultTimeout(3600);
 const errors=[];p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
 p.on('console',m=>{if(m.text().includes('SPOTIFY_'))console.log(m.text().slice(0,100))});
 const audio=fmt=>require('fs').readFileSync('tests/silence.'+fmt);
 const native=audio('ogg'),lossless=audio('flac');
 let tracks=[],delay=0;
 await p.route('**/*',async r=>{
 let path=new URL(r.request().url()).pathname;
 if(path==='/sp.ogg')return r.fulfill({contentType:'audio/ogg',body:native});
 if(path==='/cache.flac'){if(delay)await new Promise(done=>setTimeout(done,delay));return r.fulfill({contentType:'audio/flac',body:lossless});}
 if(path==='/__index.json')return r.fulfill({headers:{'Access-Control-Allow-Origin':'*'},json:{tracks,usbMounted:true}});
 if(path==='/spotify/home')return r.fulfill({contentType:'text/html',body:'<audio id="sp"></audio><script type="module" src="/_app/immutable/chunks/app-9bf1e40f.js"></script>'});
 if(path.endsWith('app-9bf1e40f.js'))return r.fulfill({contentType:'text/javascript',body:`
 window.badges=[];export const aV={Spotify:()=>({media:()=>window.sp})};window.owner="AppleMusic";
 export const w={SendLyrics:(src,msg)=>{if(msg.startsWith('__AMB__:'))badges.push(+msg.slice(8))}};
 export const ga={getFirmwarePlayingSource:()=>owner,getFirmwareBrowsingSource:()=>"Spotify"};
 export const Z={subscribe(fn){window.change=s=>{window.owner=s;fn(s)};fn(owner)}};
 `});
 if(path.includes('playbackStore'))return r.fulfill({contentType:'text/javascript',body:'export const nowPlayingMetadata={subscribe(fn){window.meta=fn}},nowPlayingState={subscribe(fn){window.playing=fn}}'});
 return r.fulfill({headers:{'Access-Control-Allow-Origin':'*'},json:{ok:true,tracks:[]}});
 });
 await p.goto('http://localhost/spotify/home');

 const js=require('fs').readFileSync('deploy/am-lossless/webapp/apple-lossless-ui.js','utf8').replace('  function boot() {','window.refresh=refreshOfflineList;window.testState=state;window.getDeck=activeEl; function boot() {');
 await p.addScriptTag({content:js});
 await p.waitForFunction(()=>window.meta && window.change);
 await p.evaluate(async()=>{
   testState.settings.autoDownloadOnPlay=false;testState.settings.switchAfterDownload=true;
   window.song=(id)=>meta({source:"Spotify",id:"spotify:"+id,title:id,artist:"Tester"});
   sp.volume=.68;sp.src='/sp.ogg';await sp.play();change('Spotify');playing('playing');song('First');
 });
 tracks=[{title:'First',artist:'Tester',format:'flac',streamUrl:'http://localhost/cache.flac'}];
 await p.evaluate(()=>refresh());await p.waitForTimeout(1250);
 assert(await p.evaluate(()=>!sp.muted && badges.at(-1)===5 && !getDeck().src));
 await p.evaluate(async()=>{song('Next');sp.currentTime=0;await new Promise(r=>sp.addEventListener('seeked',r,{once:true}));song('First')});
 await p.waitForFunction(()=>badges.at(-1)===2);
 assert(await p.evaluate(()=>sp.muted && !getDeck().muted && Math.abs(sp.currentTime-getDeck().currentTime)<.2 && getDeck().volume===.68));
 await p.evaluate(()=>song('Next'));
 assert(await p.evaluate(()=>!sp.muted && sp.volume===.68 && getDeck().paused));
 delay=2000;
 await p.evaluate(()=>{sp.currentTime=0;song('First')});
 await p.waitForTimeout(2300);
 assert(await p.evaluate(()=>!sp.muted && badges.at(-1)===5 && getDeck().paused));
 assert.deepEqual(errors,[]); console.log('PASS silent OGG + FLAC decoding, late cache, subsequent start, restore and timeout');
 }finally{await b.close()}
})();

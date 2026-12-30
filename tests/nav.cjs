const {chromium}=require('playwright'),assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true});
 try {
 const p=await b.newPage({viewport:{width:1500,height:900}});p.setDefaultTimeout(2500);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',r=>r.request().isNavigationRequest()?r.fulfill({contentType:'text/html',body:'<div class="container-nav"><div class="source-icon"><img src="/images/sources/AppleMusic.png"></div><div class="tabs"><div class="tab active">Home</div></div></div>'}):r.fulfill({json:{},headers:{'Access-Control-Allow-Origin':'*'}}));
 await p.goto('http://localhost/apple/listen_now');
 await p.addScriptTag({path:(process.env.BASELINE?'deploy':'deploy')+'/am-lossless/webapp/apple-lossless-ui.js'});
 const tabs=p.locator('#am-fallback-nav-tabs'),panel=p.locator('#am-settings-page');
 const go=path=>p.evaluate(path=>history.pushState({},'',path),path);
 const icon=name=>p.evaluate(n=>document.querySelector('img').src='/images/sources/'+n+'.png',name);
 await tabs.waitFor();assert.equal(await tabs.locator('div').count(),3);
 for(const id of ['lyrics','downloads','settings']){
 await p.locator('#am-native-'+id+'-tab').click();
 await p.evaluate(()=>history.replaceState({},'',location.pathname+'?q=1'));
 await p.waitForTimeout(420);
 assert(await (id==='lyrics'?p.locator('#am-lyrics-page'):panel).isVisible(),id);
 }
 for(const path of ['/apple/now_playing','/apple/library','/apple/browse','/apple/radio','/apple/artists/1','/apple/catalog/albums/1','/apple/catalog/playlists/1','/playlist']){await go(path);assert(await tabs.isVisible(),path)}
 await icon('QQMusic');assert(!await tabs.isVisible());await icon('AppleMusic');
 for(const path of ['/apple/login','/apple/login.html','/search#/apple','/apple_podcasts','/spotify/home']){await go(path);assert(!await tabs.isVisible(),path)}
 await icon('Spotify');await tabs.waitFor();
 for(const path of ['/spotify/browse','/spotify/library','/spotify/playlist/123','/spotify/playlists/daily-mix','/spotify/artists/42','/spotify/artists/42/shelf/top','/spotify/albums/1']){await go(path);assert(await tabs.isVisible(),path)}
 await go('/spotify/home.html');await tabs.waitFor();
 await icon('QQMusic');assert(!await tabs.isVisible());
 await icon('Spotify');await tabs.waitFor();
 await p.locator('.container-nav').evaluate(n=>n.remove());assert(!await tabs.isVisible());
 const v=await b.newPage({userAgent:'Tesla'});
 v.on('pageerror',e=>errors.push(e.message));
 await v.route('**/*',r=>r.request().isNavigationRequest()?r.fulfill({contentType:'text/html',body:'<body><script type="module" src="/_app/immutable/chunks/app-9bf1e40f.js"></script></body>'}):r.request().url().endsWith('app-9bf1e40f.js')?r.fulfill({contentType:'text/javascript',body:'let src="AppleMusic";window.changeSource=s=>{src=s};export const ga={getFirmwareBrowsingSource:()=>src,getBrowsingSource:()=>"AppleMusic"};export const _={subscribe(fn){fn("AppleMusic")}}'}):r.fulfill({json:{}}));
 await v.goto('http://localhost/apple/listen_now');
 await v.addScriptTag({path:'deploy/am-lossless/webapp/apple-lossless-ui.js'});
 await v.waitForFunction(()=>!!window.changeSource,null,{timeout:2500});
 const vt=v.locator('#am-fallback-nav-tabs');
 const visible=async yes=>vt.waitFor({state:yes?'visible':'hidden',timeout:1700});
 await visible(true);
 for(const path of ['/apple/listen_now','/apple/browse','/apple/radio','/apple/library','/apple/now_playing','/apple/curators/1','/apple/catalog/playlists/1','/apple/artists/1/shelf/latest','/queue']){
 await v.evaluate(x=>history.pushState({},'',x),path);await visible(true);
 }
 for(const name of ['lyrics','downloads','settings']){
 await v.locator('#am-native-'+name+'-tab').click({timeout:1800});
 await v.evaluate(()=>history.replaceState({},'',location.pathname+'?q=2'));
 await v.waitForTimeout(350);
 assert(await v.locator(name==='lyrics'?'#am-lyrics-page':'#am-settings-page').isVisible());
 }
 for(const src of ['QQMusic','AppleMusic','Spotify','ApplePodcasts','Netease',null,'Spotify']){
 await v.evaluate(x=>changeSource(x),src);await visible(['AppleMusic','Spotify'].includes(src));
 assert(!await v.locator('#am-settings-page').isVisible());
 }
 for(const path of ['/spotify/home','/spotify/browse','/spotify/library','/spotify/playlist/1','/spotify/playlists/daily-mix','/spotify/albums/1','/spotify/artists/3','/spotify/artists/3/shelf/top']){
 await v.evaluate(x=>history.pushState({},'',x),path);await visible(true);
 }
 for(const path of ['/spotify/login','/spotify/account','/spotify/tc','/apple/artists/3','/apple_podcasts/library','/search']){
   await v.evaluate(x=>history.pushState({},'',x),path);await visible(false);
 }
 await v.evaluate(()=>history.pushState({},'','/playlist'));await visible(true);
 await v.evaluate(()=>changeSource('QQMusic'));await visible(false);
 assert.deepEqual(errors,[]);console.log('PASS');
 }finally{await b.close()}
})();

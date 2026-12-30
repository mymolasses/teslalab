const {chromium}=require('playwright'),fs=require('fs'),assert=require('assert/strict');
fs.mkdirSync('previews',{recursive:true});
(async()=>{
 const b=await chromium.launch({channel:'chrome'});
 try{
 const p=await b.newPage({viewport:{width:1440,height:900}}),errors=[];
 p.setDefaultTimeout(5000);p.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
 const html=fs.readFileSync('deploy/index.html','utf8'),old=require('./baseline/controls.json');let n=0;
 for(const re of [/\bid="[^"]+"/g,/\bon(?:click|change|input|keydown)="[^"]+"/g]){
 const active=html.match(re);
 for(const m of old[n++]){const i=active.indexOf(m);assert(i>=0,m);active.splice(i,1)}
 }
 await p.route('**/*',r=>{
 const path=new URL(r.request().url()).pathname;
 if(path==='/')return r.fulfill({contentType:'text/html',body:html});
 const json=path==='/api/status'?{time:'2026-12-29 17:38:00',fc_proxy:{enabled:true,intercepts:17},sys:{hostname:'预览数据',cpu_temp:'43°C',mem_tot:8192,mem_used:3280,uptime:'2h 18m'},fsd:{active:true,dvs:{mock:'true'}},carplay:{running:true,injected:true,channels:{sta:149,frequency:5745,sap:44,state:'different'}},dashcam:{state:'recording',days:3,max_mins:4320},am_native:{configured:true,enabled:true,installed:true,media_runtime:'yes',bridge_up:true,usb_http_up:true}}:path==='/api/voice/config'?{ok:true,mode:'gemini',hasKey:true,voiceName:'Kore'}:{ok:true};
 return r.fulfill({json})
 });
 await p.goto('http://fixture.local/');await p.waitForSelector('.launch');await p.evaluate(()=>refreshStatus(false));
 assert.match(await p.locator('#kpi-fcp').textContent(),/17/);assert.match(await p.locator('#ov-fcp-badge').textContent(),/17/);
 assert.equal(await p.locator('#gmLiveModel option[value="relay"]').count(),0);
 assert.equal(await p.locator('#vncProfileSel option[value="relay"]').count(),1);
 assert.match(await p.locator('#vncProfileSel option[value="relay"]').textContent(),/15fps/);
 const click=s=>p.locator(s).first().click();
 for(const layout of ['hybrid','split']){
 await click('[data-view='+layout+']');
 for(const dark of [false,true]){
 if(await p.evaluate(()=>document.documentElement.classList.contains('dark'))!==dark)await click('#themeToggleBtn');
 const mode=layout+'-'+(dark?'night':'day');
 for(const tab of ['overview','fsd','patches','capture','terminal','services']){
 await click('[data-page='+tab+']');assert(await p.locator('#page-'+tab).isVisible());
 if(tab==='overview')await p.screenshot({animations:'disabled',path:'previews/'+mode+'.png'});
 if(process.env.ALL)await p.screenshot({animations:'disabled',path:'/tmp/tl-'+mode+'-'+tab+'.png'});
 }
 await click('[data-page=overview]');
 await click('.summary summary');assert(await p.locator('#kpi-ape').isVisible());await click('.summary summary');
 await click('#actionLogToggleBtn');assert(await p.locator('#actionLog').isVisible());await click('#actionLogToggleBtn');
 for(const key of ['cp','am','fsd','fcp','ru','dc','cap','qs','ssh','gd']){
 await click('.launch[data-key='+key+']');
 assert(await p.locator('#ov-'+key+'-badge').evaluate(n=>n.closest('.bento-card').getBoundingClientRect().height>0));
 if(key==='cp'){
 assert.equal(await p.locator('#cpDpiRange').getAttribute('max'),'180');
 assert(await p.locator('#cpChannels').isVisible());
 assert.match(await p.locator('#cpChannels').textContent(),/149.*5745.*44.*持续异信道/);
 await p.locator('#cpDpiRange').fill('164');assert.equal(await p.locator('#cpDpiVal').textContent(),'164 DPI')}
 if(key==='am'||key==='gd'){
 await click('.shown [onclick*="openSlideDrawer"]');assert(await p.locator(key==='gd'?'#drawerVoiceBody':'#drawerAmBody').isVisible());await p.keyboard.press('Escape');
 }
 if(layout==='hybrid')await click('#closeModule');
 }
 console.log('PASS',mode);
 }
 }
 await p.reload();assert.equal(await p.locator('html').getAttribute('data-layout'),'split');assert(await p.locator('html.dark').count());
 await click('.launch[data-key=qs]');await p.fill('#qsHost','form-state');await click('[data-view=hybrid]');await click('.launch[data-key=qs]');assert.equal(await p.inputValue('#qsHost'),'form-state');await click('#closeModule');
 for(let width of [390,768,900,1024,1280,1920]){
 await p.setViewportSize({width,height:width<900?840:800});
 for(const layout of ['hybrid','split']){
 await click('[data-view='+layout+']');
 for(const tab of ['overview','fsd','patches','capture','terminal','services']){
 await click('[data-page='+tab+']');
 let overflow=await p.evaluate(()=>['body','.topbar','.content','.status-footer'].filter(sel=>{let n=document.querySelector(sel);return n.scrollWidth>n.clientWidth+1}));
 assert.deepEqual(overflow,[],layout+' '+width+' '+tab);
 if(tab==='overview'){await click('.launch[data-key=gd]');if(layout==='hybrid'||width<=820)await click('#closeModule')}
 }
 await click('[data-page=overview]');
 }
 }
 assert.deepEqual(errors,[]);console.log('PASS IDs, original handlers, six pages, form, persistence, media and voice drawers');
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1})

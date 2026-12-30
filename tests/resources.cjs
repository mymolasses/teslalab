const fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm'),{chromium}=require('playwright');
(async()=>{
 let count=0;
 const sample=vm.runInNewContext(fs.readFileSync('src/components/resources.js','utf8')+';readResources',{
  performance,process,AbortSignal,runSh:async()=>{count++;return {ok:true,out:'10240 20480 4096 1024'}},
  fetch:async url=>Response.json(url.includes('18765')?{rss:39,active:1,waiting:3}:url.includes('18114')?{active_conns:2}:{active:true,fps:15,kbps:587,profile:'relay'})
 });
 const [data]=await Promise.all(Array.from({length:8},sample));
 assert.equal(count,1);assert.equal(data.chrome,10);assert.equal(data.bridge,39);assert.equal(data.connections,2);
 const browser=await chromium.launch({channel:'chrome'});
 try{
 const page=await browser.newPage({viewport:{width:1440,height:900}});
 page.setDefaultTimeout(4000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 let requests=0,pref={delaySec:60,pressure:true},fail=false;
 await page.route('**/*',route=>{
   const p=new URL(route.request().url()).pathname;
   if(p==='/')return route.fulfill({contentType:'text/html',body:fs.readFileSync('deploy/index.html','utf8')});
   if(p==='/api/bg_reclaim'){
     if(fail)return route.fulfill({status:500,json:{ok:false}});
     if(route.request().method()==='POST')pref=route.request().postDataJSON();
     return route.fulfill({json:{ok:true,...pref}});
   }
   if(p==='/api/resources'){requests++;return route.fulfill({json:data})}
   return route.fulfill({json:p==='/api/status'?{sys:{mem_tot:8192,mem_used:8000},capture:{files:[{name:'test',size:4096,mod_time:'today'}]}}:{ok:true}});
 });
 await page.goto('http://fixture.local/');
 const ready=()=>page.waitForSelector('#capFilesBody button',{state:'attached'});
 await ready();
 assert.equal(requests,0);
 await page.click('.summary summary');
 await page.waitForSelector('.resourceGrid strong');
 assert.match(await page.locator('.resourceGrid').textContent(),/587 kbps/);
 const hidden=state=>page.evaluate(state=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:state});
    document.dispatchEvent(new Event('visibilitychange'));
 },state);
 await hidden(true);assert.equal(await page.locator('#capFilesBody button').count(),0);
 await hidden(false);await ready();
 assert.match(await page.locator('#tlLastTrim').textContent(),/清理页面缓存/);
 fail=true; await page.selectOption('#tlDelay','30');
 await page.waitForFunction(()=>document.querySelector('#tlPrefMsg').textContent.includes('保存失败'));
 assert.equal(await page.inputValue('#tlDelay'),'60');fail=false;
 await page.uncheck('#tlPressure');
 await page.waitForFunction(()=>!document.querySelector('#tlDelay').disabled);
 await page.evaluate(()=>{
   const original=window.setTimeout;
   window.setTimeout=(f,delay,...args)=>original(f,delay===60000?100:delay,...args);
 });
 await hidden(true);await hidden(false);
 await page.waitForTimeout(150);
 assert.equal(await page.locator('#capFilesBody tr').count(),1);
 await hidden(true);await page.waitForTimeout(160);
 assert.equal(await page.locator('#capFilesBody tr').count(),0);
 await hidden(false);await ready();
 await page.selectOption('#tlDelay','0');await page.waitForFunction(()=>!document.querySelector('#tlDelay').disabled);
 await hidden(true);assert.equal(await page.locator('#capFilesBody tr').count(),1);
 await hidden(false);await page.reload();await ready();await page.click('.summary summary');
 assert.equal(await page.inputValue('#tlDelay'),'0');
 for (const mode of ['hybrid','split']){
  await page.click('[data-view='+mode+']');
  for(const width of [1440,820,390]){
   await page.setViewportSize({width,height:920});
   await page.evaluate(()=>{document.querySelector('.summary').open=true});
   assert(await page.evaluate(()=>{let e=document.querySelector('.resourcePanel');return e.clientWidth>0&&e.scrollWidth<=e.clientWidth+1}),mode+width);
   if(process.env.TL_PREVIEW && width===1440)await page.locator('.resourcePanel').screenshot({path:'../'+mode+'.png'});
  }
  await page.setViewportSize({width:1440,height:900});await page.click('#themeToggleBtn');
 }
 assert.deepEqual(errors,[]);
 console.log('PASS resource aggregation, lazy loading, pressure trim, restoration, disabled preference, both layouts');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});

// Exercise the packaged HTTP router with a fake local execution bridge.
const fs=require('node:fs'), assert=require('node:assert/strict'), path=require('node:path');
const {pathToFileURL}=require('node:url'), {chromium}=require('playwright');
(async()=>{
 const dir=process.argv[2], file=path.join(dir,'root-cockpit.mjs');
 const source=fs.readFileSync(file,'utf8');
 const harness=path.join(dir,'fixture.mjs');
 // No vehicle initialization or real execution proxy.
 fs.writeFileSync(harness,source.slice(0,source.indexOf('fcProxyServer.listen('))+
   '\nrunSh=globalThis.fakeShell; export {server};');
 let mode='timeout', writes=0, finish, phase='idle';
 global.fakeShell=async cmd=>{
   if(cmd.startsWith('for svc in service-shell')) return mode==='timeout'?{ok:false,out:''}:
     {ok:true,out:'service-shell=run\nodin-engine='+mode};
   if(cmd.startsWith('sv ')){writes++;return {ok:false,out:''}}
   if(cmd.startsWith('cat /home/tesla/tailscale-kit/run/install.status'))return {ok:true,out:phase};
   if(cmd.startsWith('sh /home/tesla/tailscale-kit/bin/install-kit.sh')){
     phase='downloading';return new Promise(r=>{finish=r});
   }
   throw Error('unexpected shell');
 };
 const {server}=await import(pathToFileURL(harness));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+server.address().port;
 const call=async(url,data)=>{const r=await fetch(base+url,data?{method:'POST',body:JSON.stringify(data)}:{});return [r.status,await r.json()]};
 let browser;
 try{
   const html=fs.readFileSync(path.join(dir,'index.html'),'utf8');
   for(const route of ['/','/index.html'])assert.equal(await (await fetch(base+route)).text(),html);
   const sync='/api/fsd/ape/sync',kit='/api/tailscale/install';
   assert.equal((await call(sync))[0],503);
   assert.equal((await call(sync,{action:'block'}))[0],503);
   assert.equal(writes,0);
   mode='down';assert.equal((await call(sync))[1].partial,true);
   mode='run';assert.equal((await call(sync,{action:'block'}))[1].ok,false);
   assert.equal(writes,1);
   assert.equal((await call(kit,{}))[0],202);
   assert.equal((await call(kit,{}))[0],409);
   assert.equal((await call(kit))[1].active,true);
   phase='login';finish({ok:true});assert.equal((await call(kit))[1].active,false);
   assert.equal((await call(kit,{}))[0],202);
   phase='failed';finish({ok:false,out:'启动失败'});
   assert.equal((await call(kit))[1].ok,false);
   mode='timeout';
   browser=await chromium.launch({channel:'chrome'});
   const page=await browser.newPage(), errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/*',r=>{
     const url=new URL(r.request().url());
     if(url.origin===base && ['/',sync].includes(url.pathname))return r.continue();
     return r.fulfill({json:{ok:false}});
   });
   await page.goto(base);
   await page.evaluate(()=>loadApeSyncStatus());
   assert.equal(await page.locator('#apeSyncBlockBtn').isDisabled(),true);
   assert.match(await page.locator('#apeSyncBadge').textContent(),/未知/);
   mode='run';
   await page.evaluate(()=>loadApeSyncStatus());
   assert.equal(await page.locator('#apeSyncBlockBtn').isDisabled(),false);
   assert.equal(await page.evaluate(()=>typeof installTailscale),'function');
   assert.deepEqual(errors,[]);
   console.log('PASS packaged HTTP page, missing status, actions, install dedup, browser controls');
 }finally{if(browser)await browser.close();server.closeAllConnections();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

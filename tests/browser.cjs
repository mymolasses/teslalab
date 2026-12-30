const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs');
(async()=>{
 const b=await chromium.launch({channel:'chrome',headless:true});
 try {
 const p=await b.newPage({viewport:{width:1400,height:900}});
 let calls=0,errors=[],fail=false;
 p.on('pageerror',err=>errors.push(err.message));
 const html=Buffer.from(fs.readFileSync('deploy/root-cockpit.mjs','utf8').match(/const UI_HTML_B64 = "([^"]+)"/)[1],'base64');
 await p.route('**/*',async route=>{
 const path=new URL(route.request().url()).pathname;
 if(path==='/')return route.fulfill({body:html,contentType:'text/html'});
 if(path==='/api/status'){
 calls++;
 await new Promise(resolve=>setTimeout(resolve,80));
 return route.fulfill({json:fail?{ok:false}:{time:'2026-12-28 12:00:00',sys:{},fsd:{dvs:{mock:'true'}},capture:{files:[{name:'fixture',size:calls*1024,mod_time:'mock'}]}}});
 }
 return route.fulfill({json:{ok:true}});
 });
 await p.goto('http://fixture.local/');
 await p.waitForSelector('#capFilesBody button',{state:'attached',timeout:3000});
 await p.evaluate(()=>{window.button=document.querySelector('#capFilesBody button');window.button2=document.querySelector('#fsdTableBody button')});
 await p.evaluate(()=>Promise.all(Array.from({length:10},()=>refreshStatus(false))));
 assert.equal(calls,2);
 assert(await p.evaluate(()=>window.button.isConnected&&window.button2.isConnected));
 fail=true;await p.evaluate(()=>refreshStatus());
 assert.match(await p.locator('#lastUpdate').innerText(),/保留/);
 assert.deepEqual(errors,[]);
 console.log('PASS embedded UI, 10 refreshes coalesced, stable buttons, stale state');
 }finally{await b.close()}
})().catch(err=>{console.error(err);process.exitCode=1})

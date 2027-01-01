const {chromium}=require('playwright'),fs=require('fs'),assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({channel:'chrome'});
 try{
  const p=await b.newPage({viewport:{width:390,height:790}});
  p.setDefaultTimeout(5000);
  const errors=[];
  p.on('pageerror',e=>errors.push(e.message));
  const html=fs.readFileSync(process.env.APE_PAGE||'deploy/index.html','utf8');
  const node=effective=>({online:true,effective,permanent:'self-driving'});
  const status=(a,b)=>({ok:true,nodes:{ape:node(a),apeb:node(b)}});
  let data=status('enhanced','enhanced'),reads=0,writes=0;
  await p.route('**/*',r=>{
   const url=new URL(r.request().url()).pathname;
   if(url==='/')return r.fulfill({contentType:'text/html',body:html});
   if(url==='/api/fsd/ape/status'){reads++;return r.fulfill({json:data})}
   if(url==='/api/fsd/ape/update')writes++;
   return r.fulfill({json:{ok:true,sys:{},fsd:{active:true,dvs:{}}}});
  });
  await p.goto('http://fixture.local/');
  await p.waitForFunction(()=>window._apeData && !apeReading);
  const first=reads;
  const press=id=>p.evaluate(k=>document.getElementById(k).click(),id);
  await press('ovApeRefresh');
  assert.match(await p.textContent('#tlConfirmText'),/9.99.*可跳过/);
  await p.click('#tlDismiss');
  await p.waitForFunction(()=>!apeReading);
  assert.equal(reads,first);
  await p.evaluate(()=>switchPage('fsd'));
  await p.click('#apeRefreshBtn');
  data=status('self-driving','self-driving');
  await p.click('#tlAccept');
  await p.waitForFunction(()=>document.querySelector('#tlConfirm[open] #tlConfirmTitle')?.textContent.includes('均为 self-driving'));
  assert.equal(reads,first+1);
  await p.click('#tlAccept');
  await p.waitForFunction(()=>!apeReading);
  await p.click('#apeRefreshBtn');
  assert.match(await p.textContent('#tlConfirmText'),/self-driving.*enhanced/);
  data=status('self-driving','enhanced');
  await p.click('#tlAccept');
  await p.waitForFunction(()=>document.querySelector('#tlConfirm[open] #tlConfirmTitle')?.textContent.includes('不一致'));
  await p.click('#tlAccept');
  await p.waitForFunction(()=>!apeReading);
  await p.evaluate(d=>renderApeStatusData(d),status('', 'self-driving'));
  assert.equal(await p.textContent('#ape-node-badge'),'未报告');
  assert.doesNotMatch(await p.getAttribute('#kpi-ape','class'),/ ok/);
  await p.evaluate(d=>renderApeStatusData(d),{ok:true,nodes:{ape:{online:false},apeb:node('enhanced')}});
  assert.match(await p.textContent('#apeVerdict'),/无法确认/);
  await p.click('#apeTriggerBtn');
  assert.match(await p.textContent('#apeConfirmDesc'),/9.99/);
  await p.click('#apeConfirmNextBtn');
  assert.match(await p.textContent('#apeConfirmDesc'),/降为 enhanced/);
  await p.keyboard.press('Escape');
  assert.equal(writes,0);assert.deepEqual(errors,[]);
  console.log('PASS APE preflight, cancel, enhanced, dual recovery, mixed, missing, offline and no update');
 } finally {await b.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

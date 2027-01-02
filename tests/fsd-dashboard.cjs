const {chromium}=require('playwright'),fs=require('fs'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const p=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[],writes=[];
  p.setDefaultTimeout(5000);
  p.on('pageerror',e=>errors.push(e.message));
  const html=fs.readFileSync('deploy/index.html','utf8');
  const node={online:true,effective:'self-driving'};
  const overview_dvs={FEATURE_fullSelfDriving:'true',GUI_fsdControlEnabled:'true',FEATURE_euFsdAllowRegionOverride:'true',FEATURE_euFsdAllowedCountryCodes:'[CHN]'};
  const status={sys:{hostname:'模拟数据'},fc_proxy:{enabled:false,navigation_defaults_match:true},fsd:{overview_dvs}};
  await p.route('**/*',r=>{
   const u=new URL(r.request().url()).pathname;
   if(r.request().method==='POST')writes.push(u);
   if(u==='/')return r.fulfill({contentType:'text/html',body:html});
   const json=u==='/api/status'?status:u==='/api/fsd/ape/status'?{ok:true,nodes:{ape:node,apeb:node},checked_at:'13:20:00'}:
    u==='/api/fsd/ape/sync'?{ok:true,blocked:false,services:{'service-shell':'run','odin-engine':'run'}}:{ok:true};
   return r.fulfill({json});
  });
  await p.goto('http://fixture.local/');
  await p.waitForFunction(()=>window._apeData&&!refreshing);
  assert.deepEqual(await p.locator('.launchers .groupRows').evaluateAll(rows=>rows.map(row=>row.children.length)),[4,4,4]);
  assert.equal(await p.locator('.launch.favorite').count(),4);
  assert.equal(await p.locator('.launch.favorite').first().getAttribute('data-key'),'fsd');
  assert.match(await p.innerText('.favorite[data-key=fsd]'),/self-driving[\s\S]+已下发/);
  assert.match(await p.textContent('#kpi-fsd'),/已开启/);
  if(process.env.PREVIEW)await p.screenshot({path:process.env.PREVIEW+'/overview.png'});
  await p.click('[data-page=fsd]');
  await p.waitForSelector('#apeSyncBlockBtn:enabled');
  assert.equal(await p.textContent('#apeSignal'),'self-driving');
  assert.match(await p.textContent('#navDefaults'),/一致/);
  if(process.env.PREVIEW)await p.screenshot({path:process.env.PREVIEW+'/detail.png'});
  await p.click('.signalPair button:has-text("FSD 拦截下发")');
  await p.waitForSelector('#fcpStartBtn');
  assert.deepEqual(writes,[]);
  status.fc_proxy.navigation_defaults_match=false;
  overview_dvs.FEATURE_fullSelfDriving='false';
  await p.evaluate(()=>refreshStatus(false));
  assert.match(await p.textContent('#navDefaults'),/不同/);
  assert.equal(await p.textContent('#fsdSignal'),'部分下发');
  assert.match(await p.textContent('#fsdSignalNote'),/3\/4.*FSD 开关/);
  Object.assign(overview_dvs,{GUI_fsdControlEnabled:'false',FEATURE_euFsdAllowRegionOverride:'false',FEATURE_euFsdAllowedCountryCodes:'USA'});
  await p.evaluate(()=>refreshStatus(false));
  assert.equal(await p.textContent('#fsdSignal'),'未下发');
  assert.match(await p.textContent('.favorite[data-key=fsd]'),/未下发/);
  await p.evaluate(()=>markStatusStale());
  assert.equal(await p.textContent('#fsdSignal'),'待核实');
  await p.click('#closeModule');
  await p.click('.launch[data-key=toolbox]');
  await p.waitForSelector('#page-toolbox.active');
  assert.deepEqual(errors,[]);
  console.log('PASS four cards, dual status, navigation drift, stale readback and read-only entry');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});

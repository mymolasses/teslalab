const {chromium}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const page=await browser.newPage(),offers=[],errors=[];
  let request='';
  page.on('pageerror',e=>errors.push(e.message));
  await page.addInitScript(()=>{
   localStorage.setItem('tesla_rtc_profile','native');
   window.RTCPeerConnection=class {
    iceGatheringState='complete'
    addTransceiver(){}
    createDataChannel(){return {readyState:'open',send(msg){if(msg==='first-frame')window.confirmed=(window.confirmed||0)+1}}}
    async getStats(){return [{type:'inbound-rtp',kind:'video',framesDecoded:1}]}
    createOffer(){return {type:'offer',sdp:'test'}}
    setLocalDescription(desc){this.localDescription=desc}
    setRemoteDescription(){
     this.connectionState='connected';
     this.ontrack({streams:[new MediaStream()]});
    }
    close(){this.connectionState='closed';this.onconnectionstatechange()}
   };
  });
  await page.route('**/*',route=>{
   const u=new URL(route.request().url());
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:fs.readFileSync('remote-screen-rtc/index.html','utf8')});
   if(u.pathname==='/health')return route.fulfill({json:{profile:'relay',requested:request,revision:2,activeID:7}});
   if(u.pathname==='/api/offer'){
    offers.push(u.search);
    if(offers.length===3)return route.fulfill({status:409,body:'superseded'});
    return route.fulfill({json:{sdp:'test',sessionID:7}});
   }
   return route.fulfill({status:404});
  });
  await page.goto('http://fixture.local/');
  await page.waitForFunction(()=>localStorage.tesla_rtc_profile==='relay');
  request='fast';
  await page.waitForFunction(()=>localStorage.tesla_rtc_profile==='fast',null,{timeout:6000});
  request='';
  await page.selectOption('#profileSel','native');
  await page.waitForFunction(()=>document.querySelector('#profileSel').value==='fast');
  await page.click('#reconnectBtn');
  await page.waitForFunction(()=>localStorage.tesla_rtc_profile==='relay');
  assert.equal(await page.evaluate(()=>window.confirmed),3);
  assert.deepEqual(offers,['?profile=relay&decode=1','?profile=fast&revision=2&decode=1','?profile=native&explicit=1&decode=1','?profile=relay&decode=1']);
  assert.deepEqual(errors,[]);
  console.log('PASS Chrome RTC saved preference, live request and rollback with simulated peer');
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exit(1)});

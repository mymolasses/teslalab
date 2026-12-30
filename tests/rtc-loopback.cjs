// Two local Chrome peers, real media transport and decoder, no car or external signaling.
const {chromium}=require('playwright'),fs=require('node:fs'),assert=require('node:assert/strict');
(async()=>{
 const b=await chromium.launch({channel:'chrome',args:['--allow-loopback-in-peer-connection','--use-fake-device-for-media-stream']});
 try {
  const page=await b.newPage({permissions:['microphone']}) // Fake device in a disposable context exposes loopback ICE candidates.;
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:fs.readFileSync('remote-screen-rtc/index.html','utf8')}));
  await page.addInitScript(()=>{
   let profile='relay',seq=0;
   window.received=0;
   const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
   setInterval(()=>{ctx.fillStyle='hsl('+Math.round(performance.now()/10)%360+',60%,50%)';ctx.fillRect(0,0,300,150)},60);
   const track=canvas.captureStream(15).getVideoTracks()[0];
   window.fetch=async(url,init)=>{
    if(url==='/health')return Response.json({profile,activeID:window.received});
    const id=++seq,pc=new RTCPeerConnection({iceServers:[]});
    pc.ondatachannel=e=>e.channel.onmessage=m=>{
     if(m.data==='first-frame'){
      window.received=id;
      profile=new URL(url,location.href).searchParams.get('profile');
     }
    };
    await pc.setRemoteDescription(JSON.parse(init.body));
    pc.addTrack(track);
    await pc.setLocalDescription(await pc.createAnswer());
    if(pc.iceGatheringState!=='complete')await new Promise(resolve=>{
     pc.onicecandidate=e=>{if(!e.candidate)resolve()};
     setTimeout(resolve,800);
    });
    return Response.json({type:'answer',sdp:pc.localDescription.sdp,sessionID:id});
   };
  });
  await page.goto('http://localhost/');
  for(const [idx,profile] of ['relay','fast','native'].entries()){
   if(idx)await page.selectOption('#profileSel',profile);
   await page.waitForFunction(([id,prof])=>window.received===id && localStorage.tesla_rtc_profile===prof && document.querySelector('video').videoWidth>0,[idx+1,profile],{timeout:12000});
  }
  assert.deepEqual(errors,[]);
  console.log('PASS Chrome loopback video decode, first-frame acknowledgement, relay → fast → native');
 }finally{await b.close()}
})().catch(e=>{console.error(e);process.exit(1)});

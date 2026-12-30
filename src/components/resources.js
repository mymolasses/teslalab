// Only sampled while the resource panel is open. One bounded snapshot for all tabs.
let resourceCache, resourceWork;
async function sampleResources(){
  const read=async(port,route='/health')=>{
    try{
      const r=await fetch('http://127.0.0.1:'+port+route,{signal:AbortSignal.timeout(1200)});
      if(r.ok)return await r.json();
    }catch{}
    return {};
  };
  const [procs,voice,bridge,rtc]=await Promise.all([
    runSh(`ps -eo rss,comm | awk '
      $1 ~ /^[0-9]+$/ {
        if ($2 ~ /^(tesla-chromium|chromium|chrome)/) chrome+=$1
        if ($2 ~ /^(carplay-|allplay|AllPlay)/) car+=$1
        if ($2 ~ /^(gemini-proxy)/) voice+=$1
        if ($2 ~ /^(remote-screen-r|gst-launch-1)/) video+=$1
      } END {print chrome+0, car+0, voice+0, video+0}'`,2200).catch(()=>({})),
    read(18114),read(18765,'/api/resources'),read(18890)
  ]);
  const [chrome,car,proxy,video]=(procs.ok?procs.out:'').trim().split(/\s+/).map(v=>Number(v)>0?Math.ceil(Number(v)/1024):null);
  const mem=process.memoryUsage();
  return {ok:true,node:Math.ceil(mem.rss/1048576),heap:Math.ceil(mem.heapUsed/1048576),
    chrome,car,proxy,video,connections:voice.active_conns,bridge:bridge.rss,active:bridge.active,waiting:bridge.waiting,
    profile:rtc.profile,streaming:rtc.active,fps:rtc.fps,kbps:rtc.kbps};
}
function readResources(){
  if(resourceCache && performance.now()-resourceCache.at<10000)return resourceCache.data;
  if(!resourceWork)resourceWork=sampleResources().then(data=>{
    resourceCache={at:performance.now(),data};return data;
  }).finally(()=>{resourceWork=null});
  return resourceWork;
}

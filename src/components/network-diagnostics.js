// UI samples only. Parse the source timestamp with its timezone, never the secondary clock.
function networkEvents(text,now=Date.now()){
  const day=ms=>new Date(ms+8*3600000).toISOString().slice(0,10);
  const today=day(now),rows=[];
  for(const line of text.split('\n')){
    const m=line.match(/^(\d{4}-\d\d-\d\d)_(\d\d:\d\d:\d\d)\.(\d{3})\d*([+-]\d{4})/);
    if(!m)continue;
    const at=Date.parse(m[1]+'T'+m[2]+'.'+m[3]+m[4]);
    if(!Number.isFinite(at)||at>now+3000)continue;
    const type=line.includes('Wi-Fi manually disabled')?'manual':
      line.includes('Vehicle is not parked. Disabling WiFi')?'policy':
      line.includes("because='link is bad'")?'bad':
      line.includes("because='link is ok")?'ok':null;
    if(type)rows.push({at,type});
  }
  const totals={bad:0,manual:0,policy:0},events=[];
  let pending=[],previous,lastCheck;
  for(const r of rows.sort((a,b)=>a.at-b.at)){
    if(previous?.type===r.type&&r.at-previous.at<1000)continue;
    previous=r;
    if(r.type==='ok'){
      lastCheck=r;
      for(const e of pending)e.recovery=Math.round((r.at-e.at)/1000);pending=[];
      continue;
    }
    if(day(r.at)!==today)continue;
    if(r.type==='bad')lastCheck=r;
    totals[r.type]++;
    pending.push(r);
    events.push(r);
  }
  return {totals,events:events.slice(-6).reverse(),lastCheck};
}
let netCache,netJob;
async function networkSnapshot(){
  if(netCache && performance.now()-netCache.at<15000)return netCache.value;
  if(!netJob)netJob=(async()=>{
    const result=await runSh(`for k in wifiEnabled wifiUserSelectedEnabled wifiState wifiSsid sapEnabled; do
      v=$(timeout 1 /usr/local/bin/lv "LINK_$k" 2>/dev/null || timeout 1 /usr/bin/lv "LINK_$k" 2>/dev/null)
      printf '%s=%s\\n' "$k" "$v"
    done
    for service in qtcar qtcar-connman; do
      dir=/var/log/$service
      last=$(ls -t "$dir"/@*.s 2>/dev/null | head -1)
      { if [ -n "$last" ]; then zcat "$last" 2>/dev/null; fi; cat "$dir/current" 2>/dev/null; } |
      grep -E 'Wi-Fi manually disabled|Vehicle is not parked. Disabling WiFi|WLChecking to=.*link is (bad|ok)' |tail -100
    done`,7500);
    if(!result.ok)throw Error('network sample unavailable');
    const data=Object.fromEntries(result.out.split('\n').filter(x=>/^(wifiEnabled|wifiUserSelectedEnabled|wifiState|wifiSsid|sapEnabled)=/.test(x)).map(x=>[x.split('=')[0],x.slice(x.indexOf('=')+1).trim().replace(/^"|"$/g,'')]));
    const value={...data,...networkEvents(result.out),radio:channelSnapshot()};
    netCache={at:performance.now(),value};return value;
  })().finally(()=>{netJob=null});
  return netJob;
}
